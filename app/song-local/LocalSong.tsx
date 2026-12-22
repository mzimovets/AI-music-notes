"use client";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { SongContextProvider } from "../song/[id]/SongContextProvider";
import { localSong } from "@/lib/score-vault";
import { legacySongLink } from "@/lib/song-shell";
import type { ServerSong } from "@/lib/types";

// Обе страницы не содержат записей при сборке. Идентификатор берётся из
// текущего адреса, документ — из последнего успешно записанного каталога.
export function LocalSong({ children, reading = false }: { children: ReactNode; reading?: boolean }) {
  const id = useSearchParams().get("id") || "";
  const [doc, setDoc] = useState<ServerSong | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const fallback = legacySongLink(id, reading);
    setDoc(null);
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
        window.location.replace(fallback!);
        return;
      }
      setDoc(song);
    }
    const refresh = () => { void read().catch(() => { if (!cancelled) window.location.replace(fallback); }); };
    refresh();
    // Не сбрасываем открытую партитуру во время исполнения. Карточку
    // перечитываем после сохранения правок регентом.
    if (!reading) window.addEventListener("sw-recache-done", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("sw-recache-done", refresh);
    };
  }, [id, reading]);
  if (error) return <a href="/">Вернуться в библиотеку</a>;
  if (!doc || doc._id !== id) return <p role="status">Открываем ноты…</p>;
  return <SongContextProvider key={id + "/" + doc.file?.filename} songResponse={{ status: "ok", doc }}>{children}</SongContextProvider>;
}
