"use client";

import { songShells } from "./song-shell";
import { reconcileBook } from "./offline-book";
import { rememberReaderSession, hasScore, readScore, removeScore, saveScore, digestScore as sha256 } from "./score-vault";
import { getBackendBaseUrl, getUploadPath } from "./client-url";
import { fetchCategories, getCategories, type SongCategory } from "./categories-store";
import { forgetPdf } from "./pdf-doc-cache";
import { MEAL_FILES_MAP } from "./stack-page-plan";

const SNAPSHOT = "cache-readiness-snapshot-v1";
const INDEX = "offline-library-index-v1";
const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || "dev";
const assetHashes: Record<string, string> = JSON.parse(process.env.NEXT_PUBLIC_OFFLINE_ASSETS || "{}");
export const assetVersion = (url: string) =>
  assetHashes[url] || (url.startsWith("/uploads/") ? "image" : BUILD);
const STAMP = "x-notes-revision";
const options = { ignoreSearch: true, ignoreVary: true };
const engine = [
  "/api/pdf-worker", "/api/pdf-wasm/openjpeg.wasm", "/api/pdf-wasm/jbig2.wasm",
  "/api/pdf-wasm/openjpeg_nowasm_fallback.js", "/api/pdf-wasm/qcms_bg.wasm",
];

interface Item {
  id: string;
  title: string;
  updatedAt: number;
  filename?: string;
  fileHash?: string | null;
  category?: string;
  revision?: string;
  meals?: string[];
  files?: string[];
}
interface Snapshot { songs: Item[]; stacks: Item[]; localLists?: string[] }
interface Index {
  sharedPages?: boolean;
  removed: string[];
  deletedAt?: Record<string, number>;
  garbage: string[];
  categories: SongCategory[];
  // Файл на устройстве до успешной замены. Новый адрес может ещё не работать.
  filenames: Record<string, string>;
  stackFiles: Record<string, string[]>;
}
type Row = { _id: string; updatedAt?: number; [field: string]: any };
interface Catalog {
  docs: Row[];
  deleted: {id: string; deletedAt: number}[];
  local: boolean;
  legacy?: boolean;
}
type Progress = (done: number, total: number) => void;

// Один источник состояния для фоновой синхронизации, индикатора и плашки.
// Счётчик загрузки относится только к PDF, которые действительно нужны из сети.
export type LibraryStatus = {
  phase: "idle" | "checking" | "downloading" | "updating";
  done: number;
  total: number;
  present: number;
  files: number;
  // Обновление страниц и ресурсов — отдельный этап после PDF.
  updated: number;
  updates: number;
  assets: number;
  savedAssets: number;
  cycle: number;
  changed?: boolean;
  retained?: boolean;
  result?: "ok" | "unavailable" | "incomplete" | "storage";
};
const initialStatus: LibraryStatus = { retained: false, phase: "idle", done: 0, total: 0, present: 0, files: 0, updated: 0, updates: 0, assets: 0, savedAssets: 0, cycle: 0 };
let status = initialStatus;
const listeners = new Set<() => void>();
export const libraryStatus = () => status;
export const serverStatus = () => initialStatus;
export function subscribeLibrary(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(changes: Partial<LibraryStatus>) {
  status = { ...status, ...changes };
  listeners.forEach(listener => listener());
}
function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; }
  catch { return fallback; }
}
function write(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function snapshot(): Snapshot & { known: boolean } {
  const data = read<Snapshot | null>(SNAPSHOT, null);
  return data && Array.isArray(data.songs) && Array.isArray(data.stacks)
    ? { ...data, known: true } : { songs: [], stacks: [], known: false };
}
function loadIndex(): Index {
  const legacy = read<{songs: Item[]}>("sw-cached-state-v5", { songs: [] });
  return read(INDEX, {
    removed: [], garbage: [], categories: [], stackFiles: {},
    filenames: Object.fromEntries(legacy.songs.filter(s => s.filename).map(s => [s.id, s.filename!])),
  });
}

function validId(id: unknown): id is string {
  return typeof id === "string" && !!id && !/[/?#\\]/.test(id) && id !== "." && id !== "..";
}
async function catalog(base: string, kind: "song" | "stack"): Promise<Catalog> {
  const response = await fetch(`${base}/${kind}s?offline=1`, {
    cache: "no-store", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok || response.redirected) throw Error("Нет достоверного списка " + kind);
  const data = await response.json();
  // При поэтапном обновлении приложения плата может ещё отдавать старый
  // формат. Показываем список, но не удаляем и не заменяем файлы по нему.
  if (data?.status === "ok" && data.deleted === undefined && data.local === undefined)
    Object.assign(data, { deleted: [], local: true, legacy: true });
  if (data?.status !== "ok" || !Array.isArray(data.docs) ||
      !data.docs.every((d: Row) => validId(d?._id) && d.docType === kind && !d.deletedAt) ||
      !Array.isArray(data.deleted) || !data.deleted.every((d: any) => validId(d?.id) && d.deletedAt > 0) ||
      typeof data.local !== "boolean") throw Error("Некорректный ответ " + kind);
  return data;
}

function describe(row: Row): Item {
  const meal = row.programSelected?.includes("Трапеза") && MEAL_FILES_MAP[row.mealType];
  return {
    id: row._id, title: row.name || row.title || row._id, updatedAt: Number(row.updatedAt) || 0,
    revision: row.cacheRevision, category: row.category,
    filename: row.file?.filename, fileHash: row.fileHash,
    files: row.songs?.map((s: any) => s?.file?.filename).filter(Boolean),
    meals: meal ? [meal.start, meal.end].map(f => "/meals-pdf/" + f) : undefined,
  };
}

// Отсутствие в списке не доказывает удаление. При переходе между сайтом и
// платой сохраняем неизвестные серверу записи и подтверждённые удаления.
function merge(rows: Catalog, previous: Item[], kind: string, removed: Set<string>, dates: Record<string, number>) {
  const items = new Map(previous.map(item => [item.id, item]));
  const accepted: Row[] = [];
  for (const { id, deletedAt } of rows.deleted) {
    const key = kind + "/" + id;
    if ((items.get(id)?.updatedAt || 0) > deletedAt) continue;
    dates[key] = Math.max(dates[key] || 0, deletedAt);
    removed.add(key);
  }
  for (const id of Array.from(items.keys())) if (removed.has(kind + "/" + id)) items.delete(id);
  for (const row of rows.docs) {
    const key = kind + "/" + row._id;
    if (removed.has(key)) {
      // Только мастер вправе восстановить запись. У старых клиентов нет даты удаления.
      if (rows.local || (dates[key] && (row.updatedAt || 0) <= dates[key])) continue;
      removed.delete(key);
      delete dates[key];
    }
    const prev = items.get(row._id);
    if (prev && prev.updatedAt > (row.updatedAt || 0)) continue;
    if (rows.local && prev && rows.legacy) continue;
    // Одинаковая дата при разных байтах — плата ещё не получила новый
    // файл или на ней нет файла. Не откатываем проверенную копию с сайта.
    if (rows.local && prev?.fileHash && prev.updatedAt === row.updatedAt &&
        prev.fileHash !== row.fileHash) continue;
    items.set(row._id, describe(row));
    accepted.push(row);
  }
  return { items: Array.from(items.values()), accepted };
}

let volatileLists: { songs: Row[]; stacks: Row[] } | undefined;
export function cachedLists() {
  return volatileLists ?? {
    songs: read<Row[]>("offline-songs-v1", read<Row[]>("offline-songs-raw-v1", [])),
    stacks: read<Row[]>("offline-stacks-v1", []),
  };
}
// Не выдаём неполный или устаревший список за готовый раздел.
export function categoryRows(key: string) {
  const data = snapshot();
  if (!data.localLists?.includes(key)) return null;
  const rows = cachedLists().songs.filter(row => row.category === key);
  const byId = new Map(rows.map(row => [row._id, row]));
  const expected = data.songs.filter(item => item.category === key);
  if (rows.length !== expected.length || !expected.every(item => {
    const row = byId.get(item.id);
    return row && (row.updatedAt || 0) === item.updatedAt && row.file?.filename === item.filename;
  })) return null;
  return rows;
}
function saveLists(songs: Row[], stacks: Row[], removed: Set<string>) {
  const old = cachedLists();
  function combine(before: Row[], incoming: Row[], kind: string) {
    const byId = new Map(before.map(row => [row._id, row]));
    for (const row of incoming) byId.set(row._id, row);
    return Array.from(byId.values()).filter(row => !removed.has(kind + "/" + row._id));
  }
  const scores = combine(old.songs, songs, "song").sort((a, b) => (a.name || "").localeCompare(b.name || "", "ru"));
  // Главной нужны только карточки. Полный состав хранится в HTML/RSC.
  const programs = combine(old.stacks, stacks, "stack").map(({ songs, ...card }) => card);
  const compact = scores.map(({ _id, name, author, authorLyrics, authorArrange, category, file, updatedAt, reprises }) =>
    ({ _id, name, author, authorLyrics, authorArrange, category, file, updatedAt, reprises, docType: "song" }));
  try {
    write("offline-songs-v1", compact);
    localStorage.removeItem("offline-songs-raw-v1");
    write("offline-stacks-v1", programs);
    volatileLists = undefined;
  } catch {
    // Даже при исчерпанной квоте онлайн-каталог остаётся доступен.
    volatileLists = { songs: compact, stacks: programs };
  }
  return !volatileLists;
}

const pageBuckets = ["pages", "pages-rsc-app"];
function pageVersion(item: Item) { return BUILD + "/" + (item.revision || item.updatedAt); }
export function routes(item: Item, kind: "song" | "stack") {
  return kind === "song" ? ["/song/" + item.id, "/songRead/" + item.id] :
    ["/stack/" + item.id, "/stackView/" + item.id];
}
function bucket(url: string) {
  if (url.startsWith("/uploads/")) return "uploads-cache";
  if (url.startsWith("/songs/")) return "category-images";
  if (url.startsWith("/meals-pdf/")) return "meal-assets";
  return "pdfjs-assets";
}
async function lookup(name: string, url: string) {
  if (typeof caches === "undefined") return undefined;
  return (await caches.open(name)).match(url, options);
}
export async function fileState(filename: string, hash?: string | null) {
  const hit = await lookup("uploads-cache", getUploadPath(filename));
  if (!hit) return "missing";
  return hash && hit.headers.get(STAMP) === hash ? "ok" : "stale";
}
export async function assetReady(url: string, revision?: string) {
  const hit = await lookup(bucket(url), url);
  return !!hit && (!revision || hit.headers.get(STAMP) === revision);
}
export async function pageReady(url: string, version?: string) {
  for (const name of pageBuckets) {
    const hit = await lookup(name, url);
    if (!hit || (version && hit.headers.get(STAMP) !== version)) return false;
  }
  return true;
}
export const sharedSongPages = () =>
  typeof indexedDB !== "undefined";

export async function songPagesReady() {
  return (await Promise.all(songShells.map(url => pageReady(url, BUILD)))).every(Boolean);
}
export async function itemReady(item: Item, kind: "song" | "stack") {
  if (kind === "song" && sharedSongPages()) return songPagesReady();
  for (const url of routes(item, kind)) if (!await pageReady(url, pageVersion(item))) return false;
  return true;
}
export async function engineReady() {
  return (await Promise.all(engine.map(url => assetReady(url, assetVersion(url))))).every(Boolean);
}
export const homeReady = () => pageReady("/", BUILD);
export const categoryVersion = (c: SongCategory, songs: Item[], local = false) =>
  sha256(new TextEncoder().encode(JSON.stringify([local ? BUILD + "/local" : BUILD, c.name, songs.filter(s => s.category === c.key)
    .map(s => [s.id, s.revision || s.updatedAt]).sort()])).buffer as ArrayBuffer);

async function network(url: string, rsc = false) {
  const res = await fetch(url, {
    headers: { "X-Notes-Refresh": "1", ...(rsc ? { RSC: "1" } : {}) },
    cache: "no-store", redirect: "error", priority: "low", signal: AbortSignal.timeout(30000),
  });
  if (res.status !== 200 || res.redirected) throw Error("Не удалось обновить " + url);
  return res;
}
function stamped(bytes: ArrayBuffer, res: Response, version: string) {
  const headers = new Headers(res.headers);
  for (const key of ["vary", "content-encoding", "content-length"]) headers.delete(key);
  headers.set(STAMP, version);
  return new Response(bytes, { headers });
}

// Ошибка дополнительного хранилища не должна лишать певчих основной копии.
async function backup(url: string, hash: string, bytes: ArrayBuffer) {
  try { await saveScore(url, hash, bytes); }
  catch (error) {
    if ((error as Error)?.name === "QuotaExceededError") quotaFailed = true;
    console.warn("[Ноты] Не удалось сохранить вторую копию", error);
  }
}

async function alreadyStored(url: string, version: string, hash?: string) {
  const name = bucket(url);
  const cache = await caches.open(name);
  const hit = await cache.match(url, options);
  if (!hash || name !== "uploads-cache" || assetHashes[url] || typeof indexedDB === "undefined") {
    if (hit && hit.headers.get(STAMP) === version) return true;
    if (hit && hash && (!hit.headers.has(STAMP) || assetHashes[url])) {
      const bytes = await hit.arrayBuffer();
      if (await sha256(bytes) === hash) {
        await cache.put(url, stamped(bytes, hit, version));
        return true;
      }
    }
    return false;
  }
  if (hit?.headers.get(STAMP) === version) {
    if (await hasScore(url, hash).catch(() => false)) return true;
    const bytes = await hit.arrayBuffer();
    if (await sha256(bytes) !== hash) return false;
    await backup(url, hash, bytes);
    return true;
  }
  // Пустой кэш после обновления восстанавливаем без обращения к серверу.
  const local = await readScore(url, hash).catch(() => null);
  if (local) {
    const pdf = new Response(null, { headers: { "Content-Type": "application/pdf" } });
    await cache.put(url, stamped(local, pdf, version));
    forgetPdf(url);
    return true;
  }
  if (hit) {
    const bytes = await hit.arrayBuffer();
    if (await sha256(bytes) === hash) {
      await backup(url, hash, bytes);
      await cache.put(url, stamped(bytes, hit, version));
      return true;
    }
  }
  return false;
}

async function downloadAsset(url: string, version: string, hash?: string) {
  const name = bucket(url);
  const cache = await caches.open(name);
  const res = await network(url);
  const bytes = await res.arrayBuffer();
  const head = new TextDecoder().decode(bytes.slice(0, 1024));
  if (!bytes.byteLength || /^\s*<(?:html|!doctype)/i.test(head) ||
      (/\.pdf$/i.test(url) && !head.includes("%PDF-")) ||
      (hash && await sha256(bytes) !== hash)) throw Error("Файл не прошёл проверку " + url);
  // Cache.put заменяет запись только после чтения всего тела. Никакого
  // delete перед fetch: обрыв сети или нехватка памяти оставит старую копию.
  if (hash && name === "uploads-cache" && !assetHashes[url] && typeof indexedDB !== "undefined") await backup(url, hash, bytes);
  await cache.put(url, stamped(bytes, res, version));
  if (name === "uploads-cache") forgetPdf(url);
}

async function downloadPage(url: string, version: string) {
  const responses = await Promise.all(pageBuckets.map(async (name, i) => {
    const res = await network(url, i === 1);
    const type = res.headers.get("content-type") || "";
    const bytes = await res.arrayBuffer();
    if (!bytes.byteLength || !type.includes(i ? "text/x-component" : "text/html"))
      throw Error("Неверный формат страницы " + url);
    return { name, response: stamped(bytes, res, version) };
  }));
  for (const { name, response } of responses) {
    const cache = await caches.open(name);
    // Повторяем заголовки старого ключа (Vary: RSC и т.п.), чтобы put
    // заменил его, а не оставил перед новой версией вторую запись.
    const [existing] = await cache.keys(url, { ignoreVary: true });
    await cache.put(existing || url, response);
    // Удаляем устаревшие варианты Next с ?_rsc, сохраняя канонический URL.
    const keys = await cache.keys(url, options);
    for (const req of keys) if (new URL(req.url).search) await cache.delete(req, { ignoreVary: true });
  }
}

async function batched<T>(items: T[], work: (item: T) => Promise<void>, limit = 3) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}
export async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>) {
  const result = new Array<R>(items.length);
  await batched(items.map((_, i) => i), async i => { result[i] = await fn(items[i]); }, 6);
  return result;
}

let lastSuccess = 0;
export const recentlySynced = () => Date.now() - lastSuccess < 150000;
async function sync() {
  const base = getBackendBaseUrl();
  const [scores, programs, categoriesOk] = await Promise.all([
    catalog(base, "song"), catalog(base, "stack"), fetchCategories(),
  ]);
  if (base !== getBackendBaseUrl() || scores.local !== programs.local) throw Error("Смена сервера");
  const prior = snapshot();
  const index = loadIndex();
  const removed = new Set(index.removed);
  const dates = index.deletedAt ??= {};
  for (const stack of prior.stacks) index.stackFiles[stack.id] ??= stack.files || [];
  const songs = merge(scores, prior.songs, "song", removed, dates);
  // Отставшая плата может вернуть старый состав с уже удалённой нотой.
  programs.docs = programs.docs.filter(row =>
    !row.songs?.some((entry: Row) => removed.has("song/" + entry?._id)));
  const stacks = merge(programs, prior.stacks, "stack", removed, dates);
  const categories = getCategories();
  index.removed = Array.from(removed);
  for (const s of prior.songs) if (s.filename && !index.filenames[s.id]) index.filenames[s.id] = s.filename;
  const garbage = new Set(index.garbage);
  for (const key of Array.from(removed)) {
    const [kind, id] = key.split("/");
    if (kind === "stack") delete index.stackFiles[id];
    if (kind === "song" && index.filenames[id]) {
      garbage.add(getUploadPath(index.filenames[id]));
      delete index.filenames[id];
    }
  }
  if (categoriesOk && !scores.local) {
    for (const c of index.categories) {
      if (!categories.some(n => n.key === c.key)) garbage.add("/playlist/" + c.key);
      if (c.image && !categories.some(n => n.image === c.image)) garbage.add(c.image);
    }
    index.categories = categories;
  }
  // Для разделов, где источник отстаёт, показываем объединённый список
  // с устройства. Серверный HTML сам по себе может содержать старые песни.
  const liveSongs = new Set(songs.accepted.map(r => r._id));
  const liveStacks = new Set(stacks.accepted.map(r => r._id));
  const localLists = categories.filter(c =>
    songs.items.some(s => s.category === c.key && !liveSongs.has(s.id)) ||
    scores.docs.some(s => s.category === c.key && !liveSongs.has(s._id))
  ).map(c => c.key);
  const stored = saveLists(songs.accepted, stacks.accepted, removed);
  if (!stored) quotaFailed = true;
  if (scores.legacy || programs.legacy || typeof caches === "undefined" ||
      !navigator.serviceWorker?.controller) {
    window.dispatchEvent(new CustomEvent("library-lists"));
    return false;
  }
  index.garbage = Array.from(garbage);
  write(INDEX, index);
  write(SNAPSHOT, { songs: songs.items, stacks: stacks.items, localLists });
  // Список публикуется вместе с решением о том, какие разделы брать с устройства.
  window.dispatchEvent(new CustomEvent("library-lists"));
  lastSuccess = categoriesOk && stored ? Date.now() : 0;

  const kept = localLists.length > 0 || liveSongs.size !== songs.items.length ||
    liveStacks.size !== stacks.items.length;
  if (kept) publish({ retained: true });
  let failed = !stored || !categoriesOk;
  // После первой установки запрос сессии часто проходит до активации SW.
  // Обновление выполняется обычным маршрутом NextAuth с его сроком действия.
  // Записываем подтверждение и из окна. При обновлении страницы её
  // запрос ещё может проходить через предыдущую версию service worker.
  const sessionRefresh = fetch("/api/auth/session", {
    cache: "no-store", signal: AbortSignal.timeout(8000),
  }).then(async response => {
    if (sharedSongPages()) await rememberReaderSession(response);
  }).catch(() => null);
  const jobs: (() => Promise<void>)[] = [];
  const files = new Map<string, string>();
  const pdfs = new Map<string, string>();
  const unavailable = new Set<string>();
  const retained = new Map<string, string>();
  for (const song of songs.items) {
    if (!liveSongs.has(song.id)) {
      if (song.filename && song.fileHash) retained.set(song.filename, song.fileHash);
      continue;
    }
    const { filename, fileHash } = song;
    if (!filename || !fileHash) {
      if (filename) unavailable.add(filename);
      failed = true;
      continue;
    }
    pdfs.set(filename, fileHash);
  }
  for (const url of engine) files.set(url, assetVersion(url));
  for (const item of stacks.items) for (const url of item.meals || [])
    files.set(url, assetVersion(url));
  const pdfPaths = new Set(Array.from(pdfs.keys(), getUploadPath));
  for (const {image} of categories) if (image && /^\/(uploads|songs)\//.test(image) && !files.has(image) && !pdfPaths.has(image))
    files.set(image, assetVersion(image));

  // Удаление выполняем только по серверной отметке, в том числе после
  // переподключения или долгого отсутствия. Изменения из очереди ждут сервера.
  const deletedPaths = new Set<string>();
  for (const key of Array.from(removed)) {
    const [kind, id] = key.split("/");
    for (const url of routes({ id, title: "", updatedAt: 0 }, kind as "song" | "stack")) deletedPaths.add(url);
  }
  if (deletedPaths.size) for (const name of pageBuckets) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      if (deletedPaths.has(new URL(req.url).pathname)) await cache.delete(req, options);
    }
  }

  // Сначала проверяем метки, чтобы заранее знать точное число обновлений.
  // Страница засчитывается один раз после записи обеих частей (HTML и RSC).
  const assets: (() => Promise<void>)[] = [];
  const pages: (() => Promise<void>)[] = [];
  let updates = 0;
  const savedUpdate = () => publish({ updated: status.updated + 1 });
  async function planPages(urls: string[], version: string, onReady?: () => void) {
    const missing: string[] = [];
    for (const url of urls) if (!await pageReady(url, version)) missing.push(url);
    if (!missing.length) { onReady?.(); return; }
    updates += missing.length;
    pages.push(async () => {
      for (const url of missing) {
        await downloadPage(url, version);
        savedUpdate();
      }
      // Старый PDF нужен до успешной замены всех страниц записи.
      onReady?.();
    });
  }

  jobs.push(() => planPages(["/"], BUILD));
  const useShells = sharedSongPages();
  let templatesReady = false;
  const commitSong = (song: Item, filename: string) => {
    const old = index.filenames[song.id];
    if (old && old !== filename) garbage.add(getUploadPath(old));
    index.filenames[song.id] = filename;
  };
  // Одна пара HTML/RSC на вид. Старая версия файлов нужна до тех пор,
  // пока и данные, и обе общие страницы не записаны.
  jobs.push(async () => {
    if (!useShells || !songs.items.length) return;
    await planPages(songShells, BUILD, () => {
      if (protectOldFiles) return;
      templatesReady = true;
      for (const song of songs.items) {
        if (liveSongs.has(song.id) && song.filename && !unavailable.has(song.filename))
          commitSong(song, song.filename);
      }
    });
  });
  if (!useShells) for (const song of songs.items) {
    if (!liveSongs.has(song.id)) continue;
    jobs.push(async () => {
      const filename = song.filename;
      if (!filename || unavailable.has(filename)) return;
      await planPages(routes(song, "song"), pageVersion(song),
        () => commitSong(song, filename));
    });
  }
  for (const stack of stacks.items) if (liveStacks.has(stack.id)) jobs.push(async () => {
    if (stack.files?.some(f => unavailable.has(f))) return;
    await planPages(routes(stack, "stack"), pageVersion(stack), () => {
      index.stackFiles[stack.id] = stack.files || [];
    });
  });
  for (const c of categories) if (categoriesOk) jobs.push(async () => {
    if (localLists.includes(c.key) && (!stored || !categoryRows(c.key))) {
      failed = true;
      return;
    }
    await planPages(["/playlist/" + c.key], await categoryVersion(c, songs.items, localLists.includes(c.key)));
  });

  const execute = async (job: () => Promise<void>) => {
    try { await job(); } catch (e) {
      failed = true;
      if ((e as Error)?.name === "QuotaExceededError") quotaFailed = true;
      console.warn("[Кэш]", e);
    }
  };

  // Сначала проверяем метки, в том числе старые копии без метки.
  // Уже скачанные ноты, HTML, RSC и локальные проверки не входят в прогресс.
  const downloads: (() => Promise<void>)[] = [];
  let present = 0;
  await batched(Array.from(pdfs), async ([filename, hash]) => {
    const url = getUploadPath(filename);
    await execute(async () => {
      try {
        if (await alreadyStored(url, hash, hash)) { present++; return; }
      } catch (error) {
        unavailable.add(filename);
        throw error;
      }
      downloads.push(async () => {
        try {
          await downloadAsset(url, hash, hash);
          // Только после проверки хеша и успешной записи на устройство.
          publish({ done: status.done + 1 });
        } catch (error) {
          unavailable.add(filename);
          throw error;
        }
      });
    });
  });
  if (retained.size) {
    // Плата может знать лишь часть каталога. Пока загружаем новые ноты,
    // учитываем и файлы, сохранённые при подключении к основному серверу.
    await batched(Array.from(retained), async ([filename, hash]) => {
      if (!pdfs.has(filename) && await alreadyStored(getUploadPath(filename), hash, hash)) present++;
    });
  }
  const bookPaths = new Set<string>();
  let protectOldFiles = false;
  const filesCount = new Set(songs.items.map(s => s.filename).filter(Boolean)).size;
  if (downloads.length) {
    publish({ phase: "downloading", done: 0, total: downloads.length, present, files: filesCount });
    await batched(downloads, execute);
    publish({ phase: "checking", changed: true });
  }
  if (sharedSongPages()) {
    protectOldFiles = true;
    await execute(async () => {
      const book = await reconcileBook(songs.accepted, stacks.accepted, categories,
        removed, unavailable, scores.local || !categoriesOk);
      book.songs.forEach(song => bookPaths.add(song.path));
      protectOldFiles = false;
    });
  }
  await batched(Array.from(files), ([url, version]) => execute(async () => {
    const hash = assetHashes[url];
    if (await alreadyStored(url, version, hash)) return;
    assets.push(async () => {
      await downloadAsset(url, version, hash);
      publish({ updated: status.updated + 1, savedAssets: status.savedAssets + 1 });
    });
  }));
  await batched(jobs, execute);
  updates += assets.length;
  if (updates) {
    publish({ phase: "updating", updated: 0, updates, changed: true,
      assets: assets.length, savedAssets: 0, present, files: filesCount });
    await batched(assets, execute);
    await batched(pages, execute);
    publish({ phase: "checking" });
  }

  if (templatesReady && !failed && !kept && !index.sharedPages) {
    // Только после успешной миграции. Не затрагиваем ноты, стопки и разделы.
    for (const name of pageBuckets) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (/^\/(song|songRead)\/[^/]+$/.test(new URL(request.url).pathname))
          await cache.delete(request, options);
      }
    }
    index.sharedPages = true;
  }
  const keep = new Set(Object.values(index.filenames).map(getUploadPath));
  bookPaths.forEach(url => keep.add(url));
  pdfPaths.forEach(url => keep.add(url));
  retained.forEach((_, filename) => keep.add(getUploadPath(filename)));
  for (const c of categories) { keep.add(c.image); keep.add("/playlist/" + c.key); }
  for (const stack of stacks.items) for (const file of stack.files || []) keep.add(getUploadPath(file));
  for (const list of Object.values(index.stackFiles)) for (const file of list) keep.add(getUploadPath(file));
  for (const url of Array.from(files.keys())) keep.add(url);
  index.garbage = Array.from(garbage);
  write(INDEX, index);
  for (const url of Array.from(garbage)) {
    if (protectOldFiles && url.startsWith("/uploads/")) continue;
    if (keep.has(url) || !/^\/(playlist|songs|uploads)\//.test(url)) continue;
    if (url.startsWith("/playlist/")) {
      for (const name of pageBuckets) await (await caches.open(name)).delete(url, options);
    } else {
      if (url.startsWith("/uploads/") && typeof indexedDB !== "undefined") await removeScore(url);
      await (await caches.open(bucket(url))).delete(url, options);
      forgetPdf(url);
    }
    garbage.delete(url);
  }
  index.garbage = Array.from(garbage);
  write(INDEX, index);
  await sessionRefresh;
  return !failed && !quotaFailed;
}

let current: Promise<boolean> | undefined;
let quotaFailed = false;
export function syncLibrary(report?: Progress) {
  if (!current) {
    // Отложенный старт даёт всем одновременным вызовам одну очередь.
    current = Promise.resolve().then(async () => {
      quotaFailed = false;
      // Во время очередной сверки не забываем об ошибке предыдущего прохода.
      publish({ ...initialStatus, phase: "checking", changed: false, cycle: status.cycle, result: status.result });
      let result: LibraryStatus["result"];
      try {
        const ok = await (navigator.locks ? navigator.locks.request("notes-library", sync) : sync());
        result = ok ? "ok" : quotaFailed ? "storage" : "incomplete";
        if (!ok) lastSuccess = 0;
        return ok;
      } catch (e) {
        lastSuccess = 0;
        result = (e as Error)?.name === "QuotaExceededError" ? "storage" : "unavailable";
        console.warn("[Кэш] Проверка не завершена", e);
        return false;
      } finally {
        current = undefined;
        publish({ phase: "idle", result, cycle: status.cycle + 1 });
      }
    });
  }
  if (!report) return current;
  const notify = () => {
    if (status.phase === "downloading") report(status.done, status.total);
  };
  const unsubscribe = subscribeLibrary(notify);
  notify();
  return current.finally(unsubscribe);
}
