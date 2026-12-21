"use client";

import { Pagination } from "@heroui/react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ServerSong } from "@/lib/types";
import { usePlaylistContext } from "../PlaylistContextProvider";
import { SongActions, useSongActions } from "./useTableCell";
import { AddToStack } from "./AddToStack";

const BATCH = 32;
const byName = new Intl.Collator("ru", { sensitivity: "base" });
const normalize = (value?: string | null) => (value ?? "").normalize("NFC").toLowerCase();

const SongRow = memo(function SongRow({ song, handlers }: {
  song: ServerSong;
  handlers?: ReturnType<typeof useSongActions>["handlers"];
}) {
  return (
    <tr className="flex flex-col gap-1 rounded-2xl bg-white px-4 py-3 shadow-sm md:table-row md:h-[52px] md:even:bg-[#FBF8F5] md:shadow-none">
      <td className="md:pl-4 md:pr-2">
        <Link prefetch={false} href={`/song/${song._id}`}
          className="block break-words py-1 text-[15px] leading-5 text-[#433328] hover:underline">
          {song.name}
        </Link>
      </td>
      <td className="text-sm text-[#786657] md:px-2 md:text-center">
        <Link prefetch={false} href={`/song/${song._id}`} className="block break-words py-1">
          {song.author || "—"}
        </Link>
      </td>
      {handlers && (
        <td className="mt-1 border-t border-[#EEE6DE] pt-1 md:mt-0 md:border-0 md:pr-3 md:pt-0">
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
  const { PrintElement, handlers } = useSongActions(setSelected);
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
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const top = container.getBoundingClientRect().top + window.scrollY;
      const available = window.innerHeight - top - 80;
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
      <div className="md:overflow-hidden md:rounded-2xl md:bg-white md:shadow-sm">
        <table aria-label="Песни категории" className="input-header block w-full table-fixed md:table">
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr className="h-11 bg-[#F0EAE4] text-xs font-semibold tracking-wide text-[#765B44]">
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
      {isRegent && selected && <AddToStack song={selected} onClose={() => setSelected(null)} />}
    </div>
  );
};
