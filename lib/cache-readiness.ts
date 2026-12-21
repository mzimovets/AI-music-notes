"use client";

import { getCategories } from "./categories-store";
import { getUploadPath } from "./client-url";
import {
  assetReady, pageReady, itemReady, engineReady, homeReady, categoryVersion,
  snapshot, syncLibrary, recentlySynced, mapLimited,
} from "./library-cache";

export type ItemState = "ok" | "missing" | "stale";

export interface ReadinessItem {
  id: string;
  title: string;
  kind: "stack" | "song" | "category";
  state: ItemState;
  /** Ноты без файла — отдельный случай: страница есть, а листа нет */
  fileMissing?: boolean;
}

export interface Readiness {
  checkedAt: number;
  /** Удалось ли спросить сервер. Без связи сверяем с последним известным списком */
  fresh: boolean;
  stacks: ReadinessItem[];
  songs: ReadinessItem[];
  /** Разделы с картинками — их листают, чтобы найти ноту */
  categories: ReadinessItem[];
  /** Движок pdf.js и его декодеры — без них не откроется ни одна нота */
  engineOk: boolean;
  homeOk: boolean;
  /**
   * Печать, скачивание и отправка берут тот же файл ноты, что и просмотр,
   * поэтому работают ровно тогда, когда скачаны все листы
   */
  filesOk: boolean;
  ready: number;
  total: number;
}

// Индикатор проверяет те же версии и те же хранилища, что и загрузчик.
// В частности, HTML и RSC не подменяют друг друга.
export async function checkReadiness(): Promise<Readiness> {
  const data = snapshot();
  const songs = await mapLimited(data.songs, async (s): Promise<ReadinessItem> => {
    const fileMissing = !s.filename || !await assetReady(getUploadPath(s.filename));
    const valid = !fileMissing && s.fileHash !== null &&
      await assetReady(getUploadPath(s.filename!), s.fileHash);
    const ok = valid && await itemReady(s, "song");
    return { id: s.id, title: s.title, kind: "song", fileMissing,
      state: ok ? "ok" : fileMissing ? "missing" : "stale" };
  });
  const readyFiles = new Set(data.songs.filter((_, i) => songs[i].state === "ok").map(s => s.filename));
  const stacks = await mapLimited(data.stacks, async (s): Promise<ReadinessItem> => {
    const files = (s.files || []).every(filename => readyFiles.has(filename));
    const meals = await Promise.all((s.meals || []).map(url => assetReady(url, process.env.NEXT_PUBLIC_BUILD_ID || "dev")));
    const ok = files && meals.every(Boolean) && await itemReady(s, "stack");
    return { id: s.id, title: s.title, kind: "stack", state: ok ? "ok" : "missing" };
  });
  const categories = await mapLimited(getCategories(), async (c): Promise<ReadinessItem> => {
    const missing = !!c.image && !await assetReady(c.image);
    const ok = !!globalThis.crypto?.subtle && !missing && await pageReady("/playlist/" + c.key, await categoryVersion(c, data.songs));
    return { id: c.key, title: c.name, kind: "category", state: ok ? "ok" : "missing", fileMissing: missing };
  });
  const engineOk = await engineReady();
  const homeOk = await homeReady();
  const items = [...songs, ...stacks, ...categories];
  return { checkedAt: Date.now(), fresh: recentlySynced(), stacks, songs, categories, engineOk, homeOk,
    filesOk: songs.every(s => !s.fileMissing),
    ready: items.filter(i => i.state === "ok").length + Number(engineOk) + Number(homeOk),
    total: items.length + 2 };
}

export async function repairReadiness(_r: Readiness, progress?: (done: number, total: number) => void) {
  return syncLibrary(progress);
}

/** Всё ли на месте — коротко, для маленькой полосы на главной */
export function readinessPercent(r: Readiness | null): number {
  if (!r || r.total === 0) return 0;
  return Math.round((r.ready / r.total) * 100);
}
