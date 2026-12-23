"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { FirstPage, preparedSong, consumeOpening } from "@/lib/song-opening";
import { useLayoutEffect, useEffect, useState, type ReactNode } from "react";
import { SongContextProvider } from "../song/[id]/SongContextProvider";
import { localSong } from "@/lib/score-vault";
import { legacySongLink } from "@/lib/song-shell";
import type { ServerSong } from "@/lib/types";

// Обе страницы не содержат записей при сборке. Идентификатор берётся из
// текущего адреса, документ — из последнего успешно записанного каталога.
export function LocalSong({ children, reading = false }: { children: ReactNode; reading?: boolean }) {
  const router = useRouter();
  const id = useSearchParams().get("id") || "";
  const [opening] = useState(() => preparedSong(id, reading));
  useLayoutEffect(() => { consumeOpening(opening); }, [opening]);
  const [doc, setDoc] = useState<ServerSong | null>(opening?.song ?? null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const fallback = legacySongLink(id, reading);
    setDoc(previous => previous?._id === id ? previous : null);
    setError(false);
    if (!fallback) { setError(true); return; }
    let request = 0;
    async function read() {
      const current = ++request;
      const song = await localSong(id);
      if (cancelled || current !== request) return;
      if (localStorage.getItem("notes-signed-out")) { setError(true); return; }
      if (!song) {
        // Первый запуск, переход по внешней ссылке или незаконченная миграция.
        router.replace(fallback!);
        return;
      }
      setDoc(previous => previous && JSON.stringify(previous) === JSON.stringify(song) ? previous : song);
    }
    const refresh = () => { void read().catch(() => { if (!cancelled) router.replace(fallback); }); };
    refresh();
    // Не сбрасываем открытую партитуру во время исполнения. Карточку
    // перечитываем после сохранения правок регентом.
    if (!reading) window.addEventListener("sw-recache-done", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("sw-recache-done", refresh);
    };
  }, [id, reading, router]);
  if (error) return <a href="/">Вернуться в библиотеку</a>;
  if (!doc || doc._id !== id) return null;
  const frame = opening?.song === doc ? opening.frame : null;
  return <FirstPage.Provider value={frame}><SongContextProvider key={id + "/" + doc.file?.filename} songResponse={{ status: "ok", doc }}>{children}</SongContextProvider></FirstPage.Provider>;
}
