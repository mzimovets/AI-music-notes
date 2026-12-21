"use client";

import AddSongStackIcon from "@/app/stack/[id]/components/icons/AddSongStackIcon";
import { memo, useMemo } from "react";
import type { ServerSong } from "@/lib/types";
import { useShareSong } from "@/components/ShareSong";
import { useDownloadSong } from "@/components/DownloadSong";
import { usePrintSong } from "@/components/PrintSong";

const icons = [
  ["Добавить в стопку", ""],
  ["Поделиться", "M8 11l8-5M8 13l8 5M8 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  ["Скачать", "M3 16v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3M12 3v13m-5-5 5 5 5-5"],
  ["Распечатать", "M6 8V3h12v5M6 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6zM17 11h1"],
] as const;

export function useSongActions(onAdd: (song: ServerSong) => void) {
  const { handleShare } = useShareSong();
  const { handleDownload } = useDownloadSong();
  const { handlePrint, PrintElement } = usePrintSong();
  const handlers = useMemo(() => [onAdd, handleShare, handleDownload, handlePrint],
    [onAdd, handleShare, handleDownload, handlePrint]);
  return { PrintElement, handlers };
}

export const SongActions = memo(function SongActions({ song, handlers }: {
  song: ServerSong;
  handlers: Array<(song: ServerSong) => void>;
}) {
  return (
    <div className="flex items-center justify-end">
      {icons.map(([title, path], index) => (
        <button key={title} type="button" title={title} aria-label={title + " — " + song.name}
          onClick={() => handlers[index](song)}
          className={`inline-flex h-11 w-11 items-center justify-center rounded-full cursor-pointer transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-[#996D48]
            ${index === 0 ? "text-white hover:opacity-90" : "text-default-400 hover:bg-default-100 hover:text-default-600"}`}>
          {index === 0 ? (
            <span className="flex size-9 items-center justify-center rounded-full bg-gradient-to-r from-[#BD9673] to-[#7D5E42] shadow-md">
              <AddSongStackIcon />
            </span>
          ) : (
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={path} />
            </svg>
          )}
        </button>
      ))}
    </div>
  );
});
