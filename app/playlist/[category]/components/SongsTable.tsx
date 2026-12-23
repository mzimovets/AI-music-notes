"use client";

import { songLink } from "@/lib/song-shell";
import { Pagination } from "@heroui/react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ServerSong } from "@/lib/types";
import { usePlaylistContext } from "../PlaylistContextProvider";
import { SongActions, useSongActions } from "./useTableCell";
import { createPortal } from "react-dom";
import { AddToStack, type AddedSong } from "./AddToStack";

const BATCH = 32;
const byName = new Intl.Collator("ru", { sensitivity: "base" });
const normalize = (value?: string | null) => (value ?? "").normalize("NFC").toLowerCase();

const SongRow = memo(function SongRow({ song, handlers }: {
  song: ServerSong;
  handlers?: ReturnType<typeof useSongActions>["handlers"];
}) {
  return (
    <tr className="flex flex-col gap-1 rounded-2xl bg-white px-4 py-3 shadow-sm md:table-row md:h-[52px] md:even:bg-default-100 md:shadow-none">
      <td className="md:pl-4 md:pr-2">
        <Link prefetch={false} href={songLink(song._id)}
          className="block break-words py-1 text-sm leading-5 text-foreground hover:underline">
          {song.name}
        </Link>
      </td>
      <td className="text-sm text-default-600 md:px-2 md:text-center">
        <Link prefetch={false} href={songLink(song._id)} className="block break-words py-1">
          {song.author || "—"}
        </Link>
      </td>
      {handlers && (
        <td className="mt-1 border-t border-default-100 pt-1 md:mt-0 md:border-0 md:pr-3 md:pt-0">
          <SongActions song={song} handlers={handlers} />
        </td>
      )}
    </tr>
  );
});

export const SongsTable = () => {
  const { data: session } = useSession();
  const isRegent = (session?.user as { role?: string } | undefined)?.role === "регент";
  const { songsResponse, searchValue, view } = usePlaylistContext();
  const list = view.mode === "list";
  const [selected, setSelected] = useState<ServerSong | null>(null);
  const reduceMotion = useReducedMotion();
  const [notice, setNotice] = useState<AddedSong | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const openPicker = useCallback((song: ServerSong) => {
    setNotice(null);
    setSelected(song);
  }, []);
  const { PrintElement, handlers } = useSongActions(openPicker);
  const sorted = useMemo(() => [...songsResponse.docs].sort((a, b) =>
    byName.compare(a.name || "", b.name || "")), [songsResponse.docs]);
  const query = normalize(searchValue).trim();
  const filtered = useMemo(() => !query ? sorted : sorted.filter(song =>
    normalize(song.name).includes(query) || normalize(song.author).includes(query)), [sorted, query]);

  const containerRef = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLButtonElement>(null);
  const [rowsPerPage, setRowsPerPage] = useState(6);
  const [requested, setPage] = useState(1);
  const [limit, setLimit] = useState(BATCH);

  // Размер считаем от начала документа, чтобы прокрутка списка не меняла пагинацию.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const top = container.getBoundingClientRect().top + window.scrollY;
      const available = window.innerHeight - top - 96;
      const rows = window.innerWidth < 768
        ? Math.max(4, Math.floor(available / (isRegent ? 140 : 90)))
        : Math.max(1, Math.floor((available - 44) / 52));
      setRowsPerPage(rows);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (container.previousElementSibling) observer?.observe(container.previousElementSibling);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [isRegent]);

  useEffect(() => { setPage(1); }, [query, rowsPerPage]);
  useEffect(() => { setLimit(BATCH); }, [query, list]);
  const pages = Math.ceil(filtered.length / rowsPerPage);
  const page = Math.min(requested, Math.max(1, pages));
  const start = (page - 1) * rowsPerPage;
  const items = list ? filtered.slice(0, limit) : filtered.slice(start, start + rowsPerPage);
  const more = list && limit < filtered.length;

  // Все данные уже получены. Монтируем строки порциями до подхода к концу экрана.
  useEffect(() => {
    if (!more || !sentinel.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit(n => n + BATCH);
    }, { rootMargin: "700px 0px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [more, limit, query]);

  const pagination =
    pages > 1 && !list ? (
      <Pagination
        page={page}
        total={pages}
        onChange={setPage}
        siblings={0}
        className="max-w-full overflow-x-auto py-2"
        classNames={{
          wrapper: "font-header",
          item: [
            "font-pagination",
            "text-gray-700",
            "data-[hover=true]:text-white",
            "data-[hover=true]:bg-gradient-to-r",
            "data-[hover=true]:from-[#BD9673]",
            "data-[hover=true]:to-[#7D5E42]",
          ].join(" "),
          cursor: [
            "font-pagination",
            "bg-gradient-to-r from-[#BD9673] to-[#7D5E42]",
            "text-white",
            "font-bold",
          ].join(" "),
        }}
      />
    ) : null;

  return (
    <div ref={containerRef} className="w-full min-w-0">
      <div className="md:overflow-hidden md:rounded-large md:bg-content1 md:p-3 md:shadow-small">
        <table aria-label="Песни категории" className="input-header block w-full table-fixed md:table md:[&_tr>*:first-child]:rounded-l-lg md:[&_tr>*:last-child]:rounded-r-lg md:border-separate md:border-spacing-0">
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr className="h-10 bg-default-100 card-header text-tiny text-default-500">
              <th scope="col" className="pl-4 text-left">НАЗВАНИЕ</th>
              <th scope="col" className="w-[30%] text-center">АВТОР</th>
              {isRegent && <th scope="col" className="w-[200px] text-center">ДЕЙСТВИЯ</th>}
            </tr>
          </thead>
          <tbody className="flex flex-col gap-3 md:table-row-group">
            {items.map(song => (
              <SongRow key={song._id} song={song} handlers={isRegent ? handlers : undefined} />
            ))}
          </tbody>
        </table>
        {!items.length && (
          <p role="status" className="input-header py-10 text-center text-default-500">
            {query ? "Ничего не найдено. Попробуйте изменить запрос." : "В этой категории пока нет песен."}
          </p>
        )}
      </div>
      {more && <button type="button" ref={sentinel} className="input-header w-full py-4 text-[#7D5E42]"
        onClick={() => setLimit(n => n + BATCH)}>Показать ещё</button>}
      {pagination && <div className="mt-2 flex justify-center">{pagination}</div>}
      {isRegent && PrintElement}
      {isRegent && selected && <AddToStack song={selected} onClose={() => setSelected(null)} onAdded={setNotice} />}
      {isRegent && typeof document !== "undefined" && createPortal(
        <div className="pointer-events-none fixed inset-x-0 top-[max(5rem,env(safe-area-inset-top))] z-[10000] flex justify-center px-4">
          <AnimatePresence mode="wait">
            {notice && !selected && (
              <motion.div key={notice.id} role="status" aria-live="polite"
                initial={{ opacity: 0, y: reduceMotion ? 0 : -14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduceMotion ? 0 : -10 }}
                transition={{ duration: reduceMotion ? 0 : 0.26, ease: "easeOut" }}
                className="input-header pointer-events-auto flex w-full max-w-md items-center overflow-hidden rounded-2xl border border-[#BD9673]/40 bg-white shadow-xl">
                <Link prefetch={false} href={(notice.published ? "/stackView/" : "/stack/") + encodeURIComponent(notice.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 transition-colors hover:bg-[#FFFAF5]">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-md">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="card-header block text-[#7D5E42]">{notice.created ? "Стопка создана" : "Песня добавлена"}</span>
                    <span className="block break-words text-sm text-default-600">
                      «{notice.name}» · {notice.isReserve ? "Резерв" : "Основной список"}
                    </span>
                    <span className="block break-words text-sm font-medium text-[#7D5E42]">Открыть «{notice.stack}» →</span>
                  </span>
                </Link>
                <button type="button" className="mr-1 size-11 shrink-0 rounded-full text-xl text-default-500 hover:bg-default-100"
                  aria-label="Закрыть уведомление" onClick={() => setNotice(null)}>×</button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>, document.body
      )}
    </div>
  );
};
