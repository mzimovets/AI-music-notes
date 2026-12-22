"use client";

import { activeBook, readerStatus } from "./score-vault";
import { getCategories } from "./categories-store";
import {
  sharedSongPages, songPagesReady, assetReady, assetVersion, pageReady, itemReady, engineReady, homeReady, categoryVersion,
  snapshot, recentlySynced, mapLimited, fileState, type LibraryStatus,
} from "./library-cache";

export type ItemState = "ok" | "missing" | "stale";

export interface ReadinessItem {
  id: string;
  title: string;
  kind: "stack" | "song" | "category";
  state: ItemState;
  fileMissing?: boolean;
  file?: ItemState;
}

export interface Readiness {
  known: boolean;
  fresh: boolean;
  readerOk?: boolean;
  stacks: ReadinessItem[];
  songs: ReadinessItem[];
  categories: ReadinessItem[];
  engineOk: boolean;
  homeOk: boolean;
  filesOk: boolean;
  pdfReady: number;
  pdfTotal: number;
  ready: number;
  total: number;
}

export async function checkReadiness(): Promise<Readiness> {
  const data = snapshot();
  // Один PDF может входить в несколько записей. Смотрим метку один раз,
  // отдельно от HTML и RSC. Новая сборка меняет страницы, но не метку PDF.
  const files = new Map<string, Promise<ItemState>>();
  const shared = sharedSongPages();
  const templatesReady = shared && await songPagesReady();
  const docs = shared ? await activeBook().catch(() => undefined) : undefined;
  const available = new Map(docs?.songs.map(s => [s.id, s.doc?.file?.filename]));
  const songs = await mapLimited(data.songs, async (s): Promise<ReadinessItem> => {
    let file: ItemState = "missing";
    if (s.filename) {
      const check = files.get(s.filename) ?? fileState(s.filename, s.fileHash);
      files.set(s.filename, check);
      file = await check;
    }
    const pageOk = shared ? templatesReady && available.get(s.id) === s.filename : await itemReady(s, "song");
    const state = file === "ok" && !pageOk ? "stale" : file;
    return { id: s.id, title: s.title, kind: "song", state, file, fileMissing: file === "missing" };
  });
  const readyFiles = new Set<string>();
  data.songs.forEach((s, i) => {
    if (s.filename && songs[i].file === "ok") readyFiles.add(s.filename);
  });
  const stacks = await mapLimited(data.stacks, async (s): Promise<ReadinessItem> => {
    const hasFiles = (s.files || []).every(filename => readyFiles.has(filename));
    const meals = await Promise.all((s.meals || []).map(url => assetReady(url, assetVersion(url))));
    const complete = hasFiles && meals.every(Boolean);
    return { id: s.id, title: s.title, kind: "stack",
      state: !complete ? "missing" : await itemReady(s, "stack") ? "ok" : "stale" };
  });
  const categories = await mapLimited(getCategories(), async (c): Promise<ReadinessItem> => {
    const missing = !!c.image && !await assetReady(c.image, assetVersion(c.image));
    const ok = !!globalThis.crypto?.subtle && !missing && await pageReady("/playlist/" + c.key, await categoryVersion(c, data.songs));
    return { id: c.key, title: c.name, kind: "category", state: ok ? "ok" : missing ? "missing" : "stale", fileMissing: missing };
  });
  const engineOk = await engineReady();
  const homeOk = await homeReady();
  const items = [...songs, ...stacks, ...categories];
  let readerOk = true;
  if (process.env.NEXT_PUBLIC_READER_SHA && data.songs.length && typeof indexedDB !== "undefined") {
    const saved = await readerStatus().catch(() => null);
    readerOk = !!saved?.installed && saved.authorized && saved.count === data.songs.length;
  }
  return { known: data.known, readerOk, fresh: recentlySynced(), stacks, songs, categories, engineOk, homeOk,
    filesOk: data.known && songs.every(s => s.file === "ok"),
    pdfReady: readyFiles.size, pdfTotal: files.size,
    ready: items.filter(i => i.state === "ok").length + Number(engineOk) + Number(homeOk),
    total: items.length + 2 };
}

// В подробностях сохраняем долю всех PDF, доступных на устройстве.
// Готовность всего приложения обозначаем только галочкой.
export function readinessPercent(r: Readiness | null, sync?: LibraryStatus): number {
  const live = sync && sync.files > 0;
  const total = live ? sync.files : r?.pdfTotal ?? 0;
  const done = live ? sync.present + sync.done : r?.pdfReady ?? 0;
  if (!total) return 0;
  return done >= total ? 100 : Math.min(99, Math.round(100 * done / total));
}

export function offlineReady(r: Readiness | null) {
  return !!r?.known && r.readerOk !== false && r.filesOk && r.ready === r.total;
}

// Режим кольца зависит от работы очереди. Наличие 100% PDF само по себе
// не подтверждает, что доступны страницы и просмотрщик текущей сборки.
export function readinessMode(r: Readiness | null, sync: LibraryStatus, checkedCycle: number, readError: boolean) {
  if (sync.phase === "downloading") return "download";
  if (sync.phase === "updating") return "update";
  if (readError || sync.result === "storage" || sync.result === "incomplete") return "error";

  const verifying = sync.phase === "checking" || checkedCycle !== sync.cycle;
  if (verifying && (sync.changed || !r)) return "check";
  if (offlineReady(r)) return "ready";
  if (!r?.known || sync.result === "unavailable") return "wait";
  return "partial";
}

// Знаменатель этапа фиксируется до первой загрузки. У проверки каталога
// и финальной сверки нет измеримого процента и нет расчётного таймера.
export function stageProgress(sync: LibraryStatus) {
  const pdf = sync.phase === "downloading";
  if (!pdf && sync.phase !== "updating") return null;
  const total = pdf ? sync.total : sync.updates;
  const done = pdf ? sync.done : sync.updated;
  if (!total) return null;
  return {
    title: pdf ? "Сохраняем ноты" : !sync.assets ? "Обновляем страницы"
      : sync.assets === total ? "Служебные файлы" : "Страницы и файлы",
    done, total, remaining: total - done,
    percent: Math.floor(100 * done / total),
  };
}
