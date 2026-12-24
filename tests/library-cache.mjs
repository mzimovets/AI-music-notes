import "../server/nedb-compat.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileDigest, libraryList } from "../server/library-cache.js";
import { runCleanup } from "../server/cleanup-core.js";

// Выполняем те же модули, что и приложение, с изолированной сетью и CacheStorage.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const Datastore = require("../server/node_modules/nedb");
require.extensions[".ts"] = (mod, filename) => {
  const source = fs.readFileSync(filename, "utf8").replace("@/components/constants", "../components/constants");
  mod._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};
const location = new URL("https://choir.test/");
const storage = new Map();
const buckets = new Map();
const pdf = "%PDF-1.7\nA";
const digest = value => createHash("sha256").update(value).digest("hex");
const requestPath = key => new URL(key.url ?? key, location).pathname;
let blocked;
class Bucket extends Map {
  async match(key) { return this.get(requestPath(key))?.clone(); }
  async put(key, response) {
    if (blocked === requestPath(key)) throw Error("Нет места");
    this.set(requestPath(key), response.clone());
  }
  async keys(key) {
    return Array.from(super.keys()).filter(p => !key || p === requestPath(key))
      .map(p => new Request(new URL(p, location)));
  }
  async delete(key) { return super.delete(requestPath(key)); }
}
Object.defineProperty(globalThis, "navigator", { value: {serviceWorker: {controller: {}}}, configurable: true });
Object.assign(globalThis, {
  location, window: Object.assign(new EventTarget(), {location}),
  localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, data) => storage.set(key, data),
    removeItem: key => storage.delete(key),
  },
  caches: { async open(name) {
    if (!buckets.has(name)) buckets.set(name, new Bucket());
    return buckets.get(name);
  }},
});
const { syncLibrary, cachedLists, snapshot } = require("../lib/library-cache.ts");
const { checkReadiness } = require("../lib/cache-readiness.ts");

function song(id, filename = id + ".pdf", updatedAt = 1, bytes = pdf) {
  return { _id: id, docType: "song", name: id, category: "other", updatedAt,
    file: { filename }, fileHash: digest(bytes), cacheRevision: id + updatedAt };
}
function fixture() {
  buckets.clear();
  storage.clear();
  blocked = null;
  const a = song("a");
  const env = {
    requests: [], local: false, bytes: pdf, errors: new Set(), deleted: [], deletedStacks: [],
    songs: [a], stacks: [{ _id: "s", docType: "stack", songs: [a], updatedAt: 1 }],
  };
  globalThis.fetch = async (url, opts = {}) => {
    const p = requestPath(url);
    env.requests.push(p);
    if (env.errors.has(p)) return new Response("error", {status: 503});
    if (p === "/songs" || p === "/stacks") {
      const songs = p === "/songs";
      return Response.json({status: "ok", local: env.local, docs: songs ? env.songs : env.stacks,
        deleted: songs ? env.deleted : env.deletedStacks});
    }
    if (p === "/categories") return Response.json({status:"ok", items:[{key:"other",name:"Другое",image:"/songs/image.jpg"}]});
    if (p === "/api/auth/session") return Response.json({});
    assert.equal(opts.headers["X-Notes-Refresh"], "1");
    if (p.startsWith("/uploads/")) return new Response(env.bytes);
    return new Response("test " + p, {headers: {"content-type":opts.headers.RSC ? "text/x-component" : "text/html"}});
  };
  return env;
}
const bytesAt = async (name = "a.pdf") => (await (await caches.open("uploads-cache")).match("/uploads/" + name))?.text();
const downloads = e => e.requests.filter(p => p.startsWith("/uploads/"));

test("Миграция, повторный запуск и переименование не перекачивают PDF", async () => {
  const e = fixture();
  await (await caches.open("uploads-cache")).put("/uploads/a.pdf", new Response(pdf));
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(downloads(e), []);
  const r = await checkReadiness();
  assert.equal(r.ready, r.total);
  e.requests.length = 0;
  await Promise.all([syncLibrary(), syncLibrary()]);
  assert.deepEqual(e.requests.sort(), ["/api/auth/session","/categories","/songs","/stacks"]);
  e.songs[0] = {...song("a", "a.pdf", 2), name:"Новое название"};
  await syncLibrary();
  assert.equal(cachedLists().songs[0].name, "Новое название");
  assert.ok(e.requests.includes("/songRead/a") && e.requests.includes("/playlist/other"));
  assert.deepEqual(downloads(e), []);
});

test("Добавление, перестановка и удаление стопки сохраняют ноты", async () => {
  const e = fixture();
  await syncLibrary();
  e.requests.length = 0;
  e.songs.push(song("b"));
  e.stacks[0].songs = e.songs;
  e.stacks[0].updatedAt++;
  await syncLibrary();
  assert.deepEqual(downloads(e), ["/uploads/b.pdf"]);
  e.requests.length = 0;
  e.stacks[0].songs.reverse();
  e.stacks[0].updatedAt++;
  await syncLibrary();
  assert.ok(e.requests.includes("/stack/s") && e.requests.includes("/stackView/s"));
  assert.deepEqual(downloads(e), []);
  e.deletedStacks = [{id:"s",deletedAt:4}];
  e.stacks = [];
  await syncLibrary();
  for (const name of ["pages","pages-rsc-app"]) {
    assert.equal(buckets.get(name).has("/stack/s"), false);
    assert.equal(buckets.get(name).has("/stackView/s"), false);
  }
  assert.equal(cachedLists().stacks.length, 0);
  assert.equal(await bytesAt(), pdf);
});

test("Замена с тем же именем и размером, повреждение ответа и нехватка памяти", async () => {
  const e = fixture();
  await syncLibrary();
  const next = pdf.replace("A", "B");
  e.songs = [song("a","a.pdf",2,next)];
  assert.equal(await syncLibrary(), false);
  assert.equal(await bytesAt(), pdf);
  assert.equal((await checkReadiness()).songs[0].state, "stale");
  e.bytes = next;
  blocked = "/uploads/a.pdf";
  assert.equal(await syncLibrary(), false);
  assert.equal(await bytesAt(), pdf);
  blocked = null;
  assert.equal(await syncLibrary(), true);
  assert.equal(await bytesAt(), next);
});

test("Смена адреса и прерванная загрузка, восстановление отдельного файла и RSC", async () => {
  const e = fixture();
  await syncLibrary();
  e.songs = [song("a", "new.pdf", 2)];
  e.stacks = [{ ...e.stacks[0], songs:e.songs, updatedAt:2 }];
  e.errors.add("/uploads/new.pdf");
  assert.equal(await syncLibrary(), false);
  assert.equal(await bytesAt(), pdf);
  e.errors.clear();
  await syncLibrary();
  assert.equal(await bytesAt(), undefined);
  assert.equal(await bytesAt("new.pdf"), pdf);
  buckets.get("pages-rsc-app").delete("/song/a");
  e.requests.length = 0;
  await syncLibrary();
  assert.ok(e.requests.includes("/song/a"));
  assert.deepEqual(downloads(e), []);
  buckets.get("uploads-cache").delete("/uploads/new.pdf");
  await syncLibrary();
  assert.deepEqual(downloads(e), ["/uploads/new.pdf"]);
});

test("Ошибка, пустой ответ и отстающая плата не стирают библиотеку и не отменяют удаление", async () => {
  const e = fixture();
  e.songs = [song("a","a.pdf",3)];
  await syncLibrary();
  e.errors.add("/stacks");
  e.deleted = [{id:"a",deletedAt:5}];
  assert.equal(await syncLibrary(), false);
  assert.equal(await bytesAt(), pdf);
  e.errors.clear();
  e.local = true;
  e.deleted = [];
  e.songs = [];
  await syncLibrary();
  assert.equal(snapshot().songs.length, 1);
  e.songs = [song("a")];
  await syncLibrary();
  assert.equal(snapshot().songs[0].updatedAt, 3);
  e.local = false;
  e.deleted = [{id:"a",deletedAt:5}];
  e.songs = [];
  e.stacks[0].songs = [];
  e.stacks[0].updatedAt++;
  await syncLibrary();
  assert.equal(await bytesAt(), undefined);
  assert.equal(buckets.get("pages").has("/song/a"), false);
  e.local = true;
  e.deleted = [];
  e.songs = [song("a")];
  await syncLibrary();
  assert.equal(cachedLists().songs.length, 0);
  assert.equal(await bytesAt(), undefined);
});

test("Общий PDF удаляется только после удаления последней ссылки", async () => {
  const e = fixture();
  e.stacks = [];
  e.songs.push(song("b","a.pdf"));
  await syncLibrary();
  assert.deepEqual(downloads(e), ["/uploads/a.pdf"]);
  e.songs.shift();
  e.deleted.push({id:"a",deletedAt:2});
  await syncLibrary();
  assert.equal(await bytesAt(), pdf);
  e.songs = [];
  e.deleted.push({id:"b",deletedAt:3});
  await syncLibrary();
  assert.equal(await bytesAt(), undefined);
});

test("Сервер сверяет содержимое, сохраняет отметки после уборки и скрывает удалённые копии в программах", async t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "notes-cache-"));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir, "a.pdf");
  fs.writeFileSync(file, pdf);
  assert.equal(await fileDigest("a.pdf", dir), digest(pdf));
  fs.writeFileSync(file + ".tmp", pdf.replace("A","B"));
  fs.renameSync(file + ".tmp", file);
  assert.notEqual(await fileDigest("a.pdf", dir), digest(pdf));
  const database = new Datastore({inMemoryOnly:true});
  const old = Date.now() - 180 * 86400000;
  await new Promise((resolve,reject) => database.insert([
    {...song("a"), deletedAt:old}, song("b"),
    {_id:"s",docType:"stack",songs:[song("a"),song("b")]},
  ], err => err ? reject(err) : resolve()));
  assert.equal((await runCleanup({database, uploadsDir:dir})).purgedCount, 1);
  assert.equal((await runCleanup({database, uploadsDir:dir})).purgedCount, 0);
  const list = kind => new Promise((resolve,reject) => libraryList(database, kind)(
    {query:{offline:"1"}}, {set(){},json:resolve,sendStatus:reject}));
  assert.deepEqual((await list("song")).deleted, [{id:"a",deletedAt:old}]);
  assert.deepEqual((await list("stack")).docs[0].songs.map(s => s._id), ["b"]);
});

test("Индикатор считает уникальные записанные PDF. При проверке, миграции и правке стопки загрузки нет", async () => {
  const { readinessPercent, offlineReady } = require("../lib/cache-readiness.ts");
  const e = fixture();
  const updates = [];
  const report = (...values) => updates.push(values);
  assert.equal(offlineReady(await checkReadiness()), false);
  await (await caches.open("uploads-cache")).put("/uploads/a.pdf", new Response(pdf));
  await syncLibrary(report);
  await syncLibrary(report);
  e.stacks[0].updatedAt++;
  await syncLibrary(report);
  assert.deepEqual(updates, []);
  e.songs.push(song("b"), song("copy", "b.pdf"));
  const joined = [];
  await Promise.all([syncLibrary(report), syncLibrary((...values) => joined.push(values))]);
  assert.deepEqual(updates, [[0, 1], [1, 1]]);
  assert.deepEqual(joined, updates);
  assert.deepEqual(downloads(e), ["/uploads/b.pdf"]);
  const r = await checkReadiness();
  assert.equal(r.pdfTotal, 2);
  assert.equal(r.pdfReady, 2);
  assert.equal(readinessPercent(r), 100);
  assert.equal(offlineReady(r), true);
  assert.equal(readinessPercent({ ...r, pdfTotal: 500, pdfReady: 499 }), 99);
});

test("Ошибка записи и повреждённый PDF не засчитываются, повтор скачивает только недостающее", async () => {
  const { readinessPercent, offlineReady } = require("../lib/cache-readiness.ts");
  const e = fixture();
  await syncLibrary();
  e.songs.push(song("b"));
  blocked = "/uploads/b.pdf";
  const progress = [];
  const report = (...values) => progress.push(values);
  assert.equal(await syncLibrary(report), false);
  assert.deepEqual(progress, [[0,1]]);
  const r = await checkReadiness();
  assert.equal(readinessPercent(r), 50);
  assert.equal(offlineReady(r), false);
  assert.equal(r.filesOk, false);
  blocked = null;
  e.bytes = "broken";
  assert.equal(await syncLibrary(report), false);
  assert.deepEqual(progress, [[0,1],[0,1]]);
  e.bytes = pdf;
  e.requests.length = 0;
  assert.equal(await syncLibrary(report), true);
  assert.deepEqual(downloads(e), ["/uploads/b.pdf"]);
  assert.equal(offlineReady(await checkReadiness()), true);
});

test("Новая сборка и сбой обновления страницы сохраняют 100 PDF, но не дают ложной галочки", async t => {
  const old = process.env.NEXT_PUBLIC_BUILD_ID;
  const modules = ["../lib/library-cache.ts","../lib/cache-readiness.ts"].map(p => require.resolve(p));
  const originals = modules.map(p => require.cache[p]);
  t.after(() => {
    if (old === undefined) delete process.env.NEXT_PUBLIC_BUILD_ID;
    else process.env.NEXT_PUBLIC_BUILD_ID = old;
    modules.forEach((p,i) => { require.cache[p] = originals[i]; });
  });
  const e = fixture();
  e.songs = Array.from({length:100}, (_,i) => song("score" + i));
  e.stacks[0].songs = e.songs.slice(0, 5);
  assert.equal(await syncLibrary(), true);
  e.requests.length = 0;
  process.env.NEXT_PUBLIC_BUILD_ID = "new-build";
  modules.forEach(p => { delete require.cache[p]; });
  const lib = require(modules[0]);
  const { checkReadiness: read, readinessPercent, offlineReady } = require(modules[1]);
  const before = await read();
  assert.equal(readinessPercent(before), 100);
  assert.equal(before.pdfReady, 100);
  assert.equal(offlineReady(before), false);
  const progress = [];
  const phases = new Set();
  const stop = lib.subscribeLibrary(() => phases.add(lib.libraryStatus().phase));
  t.after(stop);
  e.errors.add("/songRead/score5");
  assert.equal(await lib.syncLibrary((...values) => progress.push(values)), false);
  const partial = await read();
  assert.equal(readinessPercent(partial), 100);
  assert.equal(offlineReady(partial), false);
  assert.equal(partial.songs.filter(s => s.state !== "ok").length, 1);
  assert.equal(await bytesAt("score5.pdf"), pdf);
  assert.equal(buckets.get("pages").has("/songRead/score5"), true);
  assert.equal(phases.has("updating"), true);
  assert.equal(phases.has("downloading"), false);
  assert.deepEqual(downloads(e), []);
  e.errors.clear();
  e.requests.length = 0;
  assert.equal(await lib.syncLibrary((...values) => progress.push(values)), true);
  assert.equal(offlineReady(await read()), true);
  assert.deepEqual(downloads(e), []);
  assert.deepEqual(progress, []);
  assert.deepEqual(e.requests.filter(path => path.startsWith("/songRead/")), ["/songRead/score5","/songRead/score5"]);
});

test("Репертуар сохраняет порядок категорий, объединяет одинаковых авторов и не теряет записи без раздела", () => {
  const { groupRepertoire, repertoireText, creditTags, songCredits } = require("../lib/repertoire.ts");
  const a = { ...song("Яблоня"), author: "А", authorLyrics: "А", authorArrange: "В" };
  const b = { ...song("Берёза"), author: "Б", authorLyrics: "Г" };
  const list = [a, { ...song("Песня"), category: "old" }, b, { ...song("Кант"), category: "kant" }];
  const groups = groupRepertoire(list, [
    { key: "kant", name: "Канты" }, { key: "empty", name: "Пустая" }, { key: "other", name: "Другое" },
  ]);
  assert.equal(list[0], a);
  assert.equal(repertoireText(groups, []), "Канты\n1. Кант\n\nДругое\n1. Берёза\n2. Яблоня\n\nБез категории\n1. Песня");
  assert.deepEqual(songCredits(a, ["Слова"]), ["сл. А"]);
  assert.deepEqual(songCredits(a, ["Музыка"]), ["муз. А"]);
  assert.deepEqual(songCredits(a, ["Аранжировка"]), ["аранж. В"]);
  assert.deepEqual(songCredits(a, creditTags), ["сл. и муз. А", "аранж. В"]);
  assert.deepEqual(songCredits(b, creditTags), ["муз. Б", "сл. Г"]);
  assert.equal(repertoireText([], creditTags), "");
  assert.match(repertoireText(groups, creditTags), /2\. Яблоня\n   сл\. и муз\. А\n   аранж\. В/);
});

function clockForLibrary(t) {
  const timers = new Map();
  let n = 0;
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    timers.set(++n, { fn, delay });
    return n;
  });
  t.mock.method(globalThis, "clearTimeout", key => timers.delete(key));
  return {
    next(delay) {
      assert.equal(timers.size, 1);
      const [key, timer] = timers.entries().next().value;
      assert.equal(timer.delay, delay);
      timers.delete(key);
      return timer.fn();
    },
    count: () => timers.size,
  };
}

test("После обрыва самостоятельно догружается только нужный PDF, без кнопки и повторной загрузки остальных", async t => {
  const { libraryScheduler } = require("../lib/library-scheduler.ts");
  const e = fixture();
  e.songs.push(song("b"));
  e.errors.add("/uploads/b.pdf");
  const clock = clockForLibrary(t);
  const scheduler = libraryScheduler(() => syncLibrary(), () => {}, () => false, () => false);
  scheduler.resume();
  await clock.next(350);
  assert.deepEqual(downloads(e).sort(), ["/uploads/a.pdf", "/uploads/b.pdf"]);
  e.requests.length = 0;
  e.errors.clear();
  await clock.next(5000);
  assert.deepEqual(downloads(e), ["/uploads/b.pdf"]);
  assert.equal((await checkReadiness()).filesOk, true);
  e.requests.length = 0;
  await clock.next(120000);
  assert.deepEqual(downloads(e), []);
  scheduler.stop();
  assert.equal(clock.count(), 0);
});

test("Повторы замедляются, возврат ускоряет проверку, нет параллельных очередей и таймеров после выхода", async t => {
  const { libraryScheduler } = require("../lib/library-scheduler.ts");
  const clock = clockForLibrary(t);
  let hidden = false;
  let storage = false;
  let calls = 0;
  const batches = [];
  const scheduler = libraryScheduler(async () => { calls++; return false; },
    ids => batches.push(ids), () => hidden, () => storage);
  scheduler.resume();
  for (const delay of [350, 5000, 15000, 45000, 120000]) await clock.next(delay);
  hidden = true;
  await clock.next(120000);
  assert.equal(calls, 5);
  hidden = false;
  scheduler.resume();
  const active = clock.next(350);
  scheduler.recache("a");
  scheduler.recache("b");
  scheduler.change();
  assert.equal(calls, 6);
  await active;
  storage = true;
  await clock.next(0);
  assert.deepEqual(batches.at(-1), ["a", "b"]);
  await clock.next(120000);
  scheduler.stop();
  assert.equal(clock.count(), 0);
});

test("Облако появляется при обновлении материалов, но не при сверке и не после восстановления одного PDF", async t => {
  const { libraryStatus, subscribeLibrary } = require("../lib/library-cache.ts");
  const { readinessMode } = require("../lib/cache-readiness.ts");
  const e = fixture();
  assert.equal(await syncLibrary(), true);
  const local = await checkReadiness();
  const cycle = libraryStatus().cycle;
  const states = [];
  t.after(subscribeLibrary(() => {
    const s = libraryStatus();
    states.push(readinessMode(local, s, cycle, false));
  }));
  assert.equal(await syncLibrary(), true);
  assert.deepEqual([...new Set(states)], ["ready"]);
  states.length = 0;
  await buckets.get("uploads-cache").delete("/uploads/a.pdf");
  e.requests.length = 0;
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(downloads(e), ["/uploads/a.pdf"]);
  assert.ok(states.includes("download"));
  assert.equal(states.includes("update"), false);
  assert.equal(states.at(-1), "check");
  assert.equal(readinessMode(await checkReadiness(), libraryStatus(), libraryStatus().cycle, false), "ready");
  states.length = 0;
  e.stacks[0].updatedAt++;
  e.requests.length = 0;
  assert.equal(await syncLibrary(), true);
  assert.ok(states.includes("update"));
  assert.equal(states.includes("download"), false);
  assert.deepEqual(downloads(e), []);
});

test("Проверка, ожидание, ошибка и работа без сети не изображают загрузку", async () => {
  const { readinessMode } = require("../lib/cache-readiness.ts");
  const empty = {known:false, filesOk:false, ready:0, total:2};
  const full = {known:true, filesOk:true, ready:2, total:2};
  const idle = {phase:"idle", cycle:1};
  const mode = (r, s = {}, checked = 1, error = false) => readinessMode(r, {...idle, ...s}, checked, error);
  assert.equal(mode(null, {}, -1), "check");
  assert.equal(mode(empty), "wait");
  assert.equal(mode(empty, {result:"unavailable"}), "wait");
  assert.equal(mode(full, {result:"unavailable"}), "ready");
  assert.equal(mode(full, {phase:"checking"}), "ready");
  assert.equal(mode(full, {result:"storage"}), "error");
  assert.equal(mode(full, {result:"incomplete"}), "error");
  assert.equal(mode(full, {}, 1, true), "error");
  assert.equal(mode(full, {changed:true}, 0), "check");
  assert.equal(mode({...full, ready:1}), "partial");
  assert.equal(mode(full, {phase:"downloading"}), "download");
  assert.equal(mode(full, {phase:"updating"}), "update");
});

test("Индикатор считает только текущую догрузку и отдельно проверенные страницы", async t => {
  const { libraryStatus, subscribeLibrary } = require("../lib/library-cache.ts");
  const { stageProgress, readinessPercent } = require("../lib/cache-readiness.ts");
  const e = fixture();
  e.songs = Array.from({length:158}, (_, i) => song("score" + i));
  e.stacks = [];
  assert.equal(await syncLibrary(), true);
  const seen = [];
  t.after(subscribeLibrary(() => {
    const s = libraryStatus();
    const p = stageProgress(s);
    if (p) seen.push([s.phase,p.done,p.total,p.percent,p.remaining,readinessPercent(null,s)]);
  }));
  await buckets.get("uploads-cache").delete("/uploads/score7.pdf");
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(seen, [
    ["downloading",0,1,0,1,99],
    ["downloading",1,1,100,0,100],
  ]);
  assert.equal(stageProgress(libraryStatus()), null);
  seen.length = 0;
  e.stacks.push({_id:"s",docType:"stack",songs:[e.songs[0]],updatedAt:2});
  e.requests.length = 0;
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(downloads(e), []);
  assert.deepEqual(seen.map(a=>a.slice(0,5)), [
    ["updating",0,2,0,2], ["updating",1,2,50,1], ["updating",2,2,100,0],
  ]);
  seen.length = 0;
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(seen, []);
});

test("Ошибка записи RSC не добавляет процент. При повторе остаётся только пропущенная страница", async t => {
  const { libraryStatus, subscribeLibrary } = require("../lib/library-cache.ts");
  const { stageProgress } = require("../lib/cache-readiness.ts");
  const e = fixture();
  await syncLibrary();
  const updates = [];
  t.after(subscribeLibrary(() => {
    const s = libraryStatus();
    if (s.phase !== "updating") return;
    const p = stageProgress(s);
    updates.push([p.done,p.total,p.percent]);
  }));
  const rsc = buckets.get("pages-rsc-app");
  const put = rsc.put.bind(rsc);
  rsc.put = async (key, response) => {
    if (requestPath(key) === "/stackView/s") throw Error("Нет места для RSC");
    await put(key,response);
  };
  e.stacks[0].updatedAt++;
  assert.equal(await syncLibrary(), false);
  assert.deepEqual(updates, [[0,2,0],[1,2,50]]);
  assert.equal(stageProgress(libraryStatus()), null);
  rsc.put = put;
  updates.length = 0;
  assert.equal(await syncLibrary(), true);
  assert.deepEqual(updates, [[0,1,0],[1,1,100]]);
});

test("В прогрессе не смешиваются скачанные PDF и материалы приложения", async t => {
  const { libraryStatus, subscribeLibrary } = require("../lib/library-cache.ts");
  const { stageProgress } = require("../lib/cache-readiness.ts");
  const e = fixture();
  const stages = {downloading:[],updating:[]};
  t.after(subscribeLibrary(() => {
    const s = libraryStatus();
    const p = stageProgress(s);
    if (p) stages[s.phase].push(p);
  }));
  assert.equal(await syncLibrary(), true);
  const paths = new Set(e.requests.filter(url => !["/songs","/stacks","/categories","/api/auth/session","/uploads/a.pdf"].includes(url)));
  assert.equal(stages.downloading[0].total, 1);
  assert.equal(stages.updating.length, paths.size+1);
  stages.updating.forEach((p,i) => {
    assert.equal(p.total, paths.size);
    assert.equal(p.done, i);
    assert.equal(p.percent, Math.floor(100*i/paths.size));
  });
  assert.equal(stageProgress({phase:"updating",updated:499,updates:500}).percent,99);
  assert.equal(stageProgress({phase:"checking"}), null);
  assert.equal(stageProgress({phase:"idle"}), null);
});

test("Обновление на 166 песнях сохраняет PDF, обложки, трапезу и движок, меняет только страницы", async t => {
  const keys = ["NEXT_PUBLIC_BUILD_ID","NEXT_PUBLIC_OFFLINE_ASSETS"];
  const values = keys.map(k => process.env[k]);
  const ids = ["../lib/library-cache.ts","../lib/cache-readiness.ts"].map(k => require.resolve(k));
  const originals = ids.map(k => require.cache[k]);
  t.after(() => {
    keys.forEach((k,i) => { if (values[i] === undefined) delete process.env[k]; else process.env[k] = values[i]; });
    ids.forEach((k,i) => { require.cache[k] = originals[i]; });
  });
  const e = fixture();
  const baseFetch = globalThis.fetch;
  const items = Array.from({length:10}, (_,i) => ({
    key:i === 0 ? "other" : "c" + i, name:"Раздел " + i, image:"/songs/" + i + ".jpg",
  }));
  const files = new Map(items.map(item => [item.image,"img " + item.key]));
  files.set("/meals-pdf/daily-per.pdf",pdf);
  files.set("/meals-pdf/daily-pos.pdf",pdf);
  globalThis.fetch = async (url, opts) => {
    const path = requestPath(url);
    if (path === "/categories") return Response.json({status:"ok",items});
    if (files.has(path)) { e.requests.push(path); return new Response(files.get(path)); }
    return baseFetch(url,opts);
  };
  e.songs = Array.from({length:166},(_,i) => song("score" + i));
  Object.assign(e.stacks[0],{songs:e.songs.slice(0,8),mealType:"daily",programSelected:["Трапеза"]});
  assert.equal(await syncLibrary(),true);
  const versions = Object.fromEntries(e.requests.filter(url => files.has(url) || url.startsWith("/api/pdf"))
    .map(url => [url,digest(files.get(url) || "test " + url)]));
  assert.equal(Object.keys(versions).length,17);
  function rebuild(build) {
    process.env.NEXT_PUBLIC_BUILD_ID = build;
    process.env.NEXT_PUBLIC_OFFLINE_ASSETS = JSON.stringify(versions);
    ids.forEach(k => { delete require.cache[k]; });
    e.requests.length = 0;
    return [require(ids[0]),require(ids[1])];
  }
  const [lib,ready] = rebuild("new-build");
  const before = await ready.checkReadiness();
  assert.equal(before.pdfReady,166);
  assert.equal(before.songs.filter(item=>item.state==="ok").length,0);
  assert.equal(ready.offlineReady(before),false);
  let sample;
  const stop = lib.subscribeLibrary(() => {
    const s = lib.libraryStatus();
    if (s.phase === "updating" && s.updated === 76) sample = s;
  });
  assert.equal(await lib.syncLibrary(),true);
  stop();
  assert.equal(sample.updates,345);
  assert.equal(sample.assets,0);
  assert.equal(sample.present,166);
  assert.equal(sample.done,0);
  assert.equal(ready.readinessPercent(null,sample),100);
  assert.equal(ready.stageProgress(sample).remaining,269);
  assert.equal(ready.offlineReady(await ready.checkReadiness()),true);
  assert.deepEqual(downloads(e),[]);
  assert.deepEqual(e.requests.filter(p=>versions[p]),[]);
  assert.equal(e.requests.filter(p=>/^\/(songRead|song|stack|stackView|playlist)\//.test(p) || p==="/").length,690);
  e.requests.length = 0;
  assert.equal(await lib.syncLibrary(),true);
  assert.deepEqual(e.requests.sort(),["/api/auth/session","/songs","/stacks"]);
  const changed = items[0].image;
  files.set(changed,"replacement");
  versions[changed] = digest("replacement");
  const [next] = rebuild("next-version");
  assert.equal(await next.syncLibrary(),true);
  assert.equal(next.libraryStatus().savedAssets,1);
  assert.deepEqual(e.requests.filter(p=>versions[p]),[changed]);
  assert.deepEqual(downloads(e),[]);
});

test("Общие страницы на 166 песнях. Обрыв при миграции, повтор, обновление и переименование",async t=>{
  const e=fixture();
  const baseFetch=globalThis.fetch;
  const keys=["NEXT_PUBLIC_BUILD_ID","NEXT_PUBLIC_OFFLINE_ASSETS"];
  const before=keys.map(k=>process.env[k]);
  const ids=["../lib/library-cache.ts","../lib/cache-readiness.ts"].map(k=>require.resolve(k));
  const originals=ids.map(k=>require.cache[k]);
  t.after(()=>{
    globalThis.fetch=baseFetch;
    delete globalThis.indexedDB;
    keys.forEach((k,i)=>{if(before[i]===undefined)delete process.env[k];else process.env[k]=before[i]});
    ids.forEach((k,i)=>require.cache[k]=originals[i]);
  });
  const categories=Array.from({length:10},(_,i)=>({key:i?"c"+i:"other",name:"Раздел "+i,image:"/songs/"+i+".jpg"}));
  globalThis.fetch=async (url,opts)=>{
    if(requestPath(url)==="/categories")return Response.json({status:"ok",items:categories});
    if(requestPath(url)==="/api/auth/session")return Response.json({user:{username:"Хор",role:"певчий"}});
    return baseFetch(url,opts);
  };
  e.songs=Array.from({length:166},(_,i)=>song("n"+i));
  e.songs[0].reprises=[{fromPage:2,toPage:1}];
  e.songs[0].authorLyrics="Автор";
  e.stacks[0].songs=e.songs.slice(0,4);
  const pages=()=>e.requests.filter(p=>/^\/(songRead|song|stack|stackView|playlist)\//.test(p)||["/","/song-local","/songRead-local"].includes(p));
  assert(await syncLibrary());
  assert.equal(pages().length,690);
  const versions=Object.fromEntries(e.requests.filter(p=>p.startsWith("/api/pdf")||p.startsWith("/songs/")).map(p=>[p,digest("test "+p)]));
  globalThis.indexedDB=require("fake-indexeddb").indexedDB;
  const vault=require("../lib/score-vault.ts");
  process.env.NEXT_PUBLIC_OFFLINE_ASSETS=JSON.stringify(versions);
  function upgrade(build) {
    process.env.NEXT_PUBLIC_BUILD_ID=build;
    ids.forEach(k=>delete require.cache[k]);
    e.requests.length=0;
    return [require(ids[0]),require(ids[1])];
  }
  const [lib,ready]=upgrade("first");
  e.errors.add("/songRead-local");
  assert.equal(await lib.syncLibrary(),false);
  assert.equal(ready.offlineReady(await ready.checkReadiness()),false);
  assert(buckets.get("pages").has("/song/n0"));
  assert.deepEqual(downloads(e),[]);
  e.errors.clear();
  e.requests.length=0;
  assert(await lib.syncLibrary());
  assert.deepEqual(pages(),["/songRead-local","/songRead-local"]);
  assert(!buckets.get("pages").has("/song/n0"));
  assert(ready.offlineReady(await ready.checkReadiness()));
  const [next,nextReady]=upgrade("second");
  assert(await next.syncLibrary());
  assert.equal(pages().length,30);
  assert.deepEqual(downloads(e),[]);
  assert.equal(next.libraryStatus().updates,15);
  assert(nextReady.offlineReady(await nextReady.checkReadiness()));
  const doc=(await vault.activeBook()).songs[0].doc;
  assert.equal(doc.authorLyrics,"Автор");
  assert.deepEqual(doc.reprises,e.songs[0].reprises);
  e.requests.length=0;
  Object.assign(e.songs[0],{name:"Новое название",updatedAt:2,cacheRevision:"new"});
  assert(await next.syncLibrary());
  assert.equal((await vault.activeBook()).songs[0].doc.name,"Новое название");
  assert.deepEqual(downloads(e),[]);
  assert.deepEqual(pages(),["/playlist/other","/playlist/other"]);
  e.requests.length=0;
  assert(await next.syncLibrary());
  assert.deepEqual(pages(),[]);
  assert.equal((await vault.localSong("n0")).name,"Новое название");
  assert.equal((await vault.localSong("n1")).name,"n1");
  const old=e.songs[2];
  e.songs[2]=song("n2","changed.pdf",3);
  e.errors.add("/uploads/changed.pdf");
  const [third]=upgrade("third");
  assert.equal(await third.syncLibrary(),false);
  assert.equal((await vault.localSong("n2")).file.filename,old.file.filename);
  assert.equal(pages().length,30);
  e.errors.clear();
  e.requests.length=0;
  assert(await third.syncLibrary());
  assert.deepEqual(downloads(e),["/uploads/changed.pdf"]);
  assert.equal((await vault.localSong("n2")).file.filename,"changed.pdf");
  // Программа всё ещё ссылается на прежний файл до обновления её состава.
  assert(await vault.readScore("/uploads/n2.pdf"));
  e.stacks[0].songs=e.songs.slice(0,4);
  e.stacks[0].updatedAt++;
  e.requests.length=0;
  assert(await third.syncLibrary());
  assert.deepEqual(downloads(e),[]);
  assert.equal(await vault.readScore("/uploads/n2.pdf"),null);
  await vault.revokeReader();
  assert.equal(await vault.localSong("n1"),null);
  const locked=await nextReady.checkReadiness();
  assert.equal(locked.pdfReady,166);
  assert.equal(locked.accessOk,false);
  e.requests.length=0;
  assert(await third.syncLibrary());
  assert.equal((await vault.localSong("n1")).name,"n1");
  assert.deepEqual(downloads(e),[]);
  assert(!e.requests.includes("/api/notes-reader"));
});

test("После простоя плата не откатывает обложки, ноты и стопки. Новые изменения проходят", async () => {
  const e = fixture();
  const api = fetch;
  const {getCategories} = require("../lib/categories-store.ts");
  let date = 20;
  globalThis.fetch = async (url, opts) => requestPath(url) === "/categories"
    ? Response.json({status:"ok", local:e.local, updatedAt:date,
        items:[{key:"other",name:"Другое",image:"/uploads/"+date+".jpg"}]})
    : api(url, opts);
  e.songs = [song("a","a.pdf",20)];
  e.stacks[0].updatedAt = 20;
  await syncLibrary();
  e.requests.length = 0;
  e.local = true;
  date = 10;
  e.songs = e.stacks = [];
  e.deleted = [{id:"a",deletedAt:11}];
  e.deletedStacks = [{id:"s",deletedAt:11}];
  await syncLibrary();
  assert.equal(getCategories()[0].image,"/uploads/20.jpg");
  assert.equal(snapshot().songs[0].updatedAt,20);
  assert.equal(snapshot().stacks[0].updatedAt,20);
  assert.equal(await bytesAt(),pdf);
  assert.deepEqual(downloads(e),[]);
  date = 30;
  e.deleted = [];
  e.songs = [song("a","a.pdf",30)];
  e.deletedStacks = [{id:"s",deletedAt:30}];
  await syncLibrary();
  assert.equal(getCategories()[0].image,"/uploads/30.jpg");
  assert.equal(snapshot().stacks.length,0);
  e.local = false;
  e.stacks = [{_id:"s",docType:"stack",updatedAt:20,songs:[]}];
  e.deletedStacks = [];
  await syncLibrary();
  assert.equal(snapshot().stacks.length,0);
  e.stacks[0].updatedAt = 40;
  await syncLibrary();
  assert.equal(snapshot().stacks.length,1);
});

test("Сайт → старая плата → сайт: раздел доступен, PDF остаётся без повторной загрузки", async () => {
  const e = fixture();
  const {categoryRows,libraryStatus} = require("../lib/library-cache.ts");
  e.stacks = [];
  const fresh = {...song("a","a.pdf",21),name:"Новая"};
  e.songs = [fresh];
  assert.equal(await syncLibrary(),true);
  e.requests.length = 0;
  e.local = true;
  e.songs = [song("a","old.pdf",1)];
  assert.equal(await syncLibrary(),true);
  assert.equal(libraryStatus().retained,true);
  assert.equal(categoryRows("other")[0].name,"Новая");
  assert.equal((await checkReadiness()).categories[0].state,"ok");
  e.local = false;
  e.songs = [fresh];
  assert.equal(await syncLibrary(),true);
  assert.equal(categoryRows("other"),null);
  assert.equal(await bytesAt(),pdf);
  assert.deepEqual(downloads(e),[]);
});

test("Отсутствие обложки не означает потерю страницы раздела", async () => {
  const e = fixture();
  e.errors.add("/songs/image.jpg");
  assert.equal(await syncLibrary(),false);
  const c = (await checkReadiness()).categories[0];
  assert.equal(c.fileMissing,true);
  assert.equal(c.pageMissing,false);
  e.errors.clear();
  assert.equal(await syncLibrary(),true);
  assert.equal((await checkReadiness()).categories[0].state,"ok");
});
