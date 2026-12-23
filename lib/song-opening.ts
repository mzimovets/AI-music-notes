"use client";
import { createContext } from "react";
import { localSong } from "./score-vault";
import { getUploadPath } from "./client-url";
import { getPdfDocument, isCurrentPdf } from "./pdf-doc-cache";
import { queuePageRender, isBottomDrawn } from "./pdf-render-queue";
import { songLink } from "./song-shell";
import type { ServerSong } from "./types";

type Router = { push: (url: string) => void; prefetch: (url: string) => void };
type Frame = { url: string; pdf: any; canvas: HTMLCanvasElement };
type Opening = { song: ServerSong; reading: boolean; frame: Frame };
export const FirstPage = createContext<Frame | null>(null);

// Один лист для текущего перехода. Повторно используем его только для
// того же объекта PDF, даже если новый файл получил прежнее имя.
let last: Frame | undefined;
let pending: Opening | undefined;
let serial = 0;

export function preparedSong(id: string, reading: boolean) {
  if (pending?.song._id !== id || pending.reading !== reading ||
      !isCurrentPdf(pending.frame.url, pending.frame.pdf) ||
      localStorage.getItem("notes-signed-out")) return null;
  return pending;
}
export function consumeOpening(opening: Opening | null) {
  if (pending === opening) pending = undefined;
}

async function prepare(id: string, reading: boolean, ticket: number) {
  const song = await localSong(id);
  if (!song?.file?.filename || serial !== ticket) return;
  const url = getUploadPath(song.file.filename);
  const pdf = await getPdfDocument(url);
  if (serial !== ticket) return;
  if (last && last.pdf === pdf && last.url === url) return { song, reading, frame: last };
  const page = await pdf.getPage(1);
  if (serial !== ticket) return;
  const base = page.getViewport({ scale: 1 });
  const width = window.innerWidth;
  const card = Math.min(1200, width * (width >= 1280 ? .65 : width >= 768 ? .85 : 1)) - 64;
  const book = Math.min(width - 12, window.innerHeight * .98 * base.width / base.height);
  // Ограничиваем один дополнительный холст ~16 МБ на планшете.
  const scale = Math.min(Math.max(1, card, book) * Math.min(devicePixelRatio || 1, 2) / base.width,
    Math.sqrt(4000000 / (base.width * base.height)));
  const viewport = page.getViewport({ scale });
  return queuePageRender(url + "#1", async () => {
    if (serial !== ticket) return;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const canvasContext = canvas.getContext("2d");
    if (!canvasContext) return;
    await page.render({ canvasContext, viewport }).promise;
    if (serial !== ticket || !isBottomDrawn(canvas) || !isCurrentPdf(url, pdf)) return;
    last = { url, pdf, canvas };
    return { song, reading, frame: last };
  });
}

// Пока готовится первый кадр, прежняя страница остаётся на экране.
// Медленный или повреждённый файл не должен блокировать обычную навигацию.
export async function openSong(router: Router, id: string, reading = false) {
  const ticket = ++serial;
  pending = undefined;
  const from = location.href;
  const href = songLink(id, reading);
  router.prefetch(href);
  let timer: number | undefined;
  const cancel = () => { if (serial === ticket) serial++; };
  window.addEventListener("popstate", cancel);
  try {
    const opening = await Promise.race([
      prepare(id, reading, ticket).catch(() => undefined),
      new Promise<undefined>(resolve => { timer = window.setTimeout(() => resolve(undefined), 1200); }),
    ]);
    if (ticket !== serial || location.href !== from || localStorage.getItem("notes-signed-out")) return;
    serial++;
    pending = opening;
    if (opening) setTimeout(() => consumeOpening(opening), 5000);
    router.push(href);
  } finally {
    clearTimeout(timer);
    window.removeEventListener("popstate", cancel);
  }
}
