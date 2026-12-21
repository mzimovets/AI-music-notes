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
