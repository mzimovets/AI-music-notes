"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@heroui/button";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { CopyIcon } from "@/app/stack/[id]/components/icons/CopyIcon";
import DownloadIcon from "@/components/DownloadIcon";
import { getCategories, getServerCategories, subscribeToCategories } from "@/lib/categories-store";
import { libraryStatus, subscribeLibrary } from "@/lib/library-cache";
import { creditTags, groupRepertoire, repertoireText, songCredits } from "@/lib/repertoire";
import type { ServerSong } from "@/lib/types";

export function CacheStats({ songs, stacksCount }: { songs: ServerSong[]; stacksCount: number }) {
  const [usage, setUsage] = useState<number>();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setMounted(true);
    let active = true;
    const measure = async () => {
      if (document.hidden) return;
      try {
        const estimate = await navigator.storage?.estimate?.();
        if (active && typeof estimate?.usage === "number") setUsage(estimate.usage);
      } catch { /* Оставляем предыдущую оценку. */ }
    };
    void measure();
    const unsubscribe = subscribeLibrary(() => {
      if (libraryStatus().phase === "idle") void measure();
    });
    document.addEventListener("visibilitychange", measure);
    return () => {
      active = false;
      unsubscribe();
      document.removeEventListener("visibilitychange", measure);
    };
  }, []);

  if (!mounted) return null;
  return (
    <div className="mt-6 flex justify-center pb-20">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="input-header inline-flex min-h-11 items-center gap-2 rounded-full border border-[#BD9673]/25 bg-white/70 px-4 py-2 text-xs text-[#795A40] shadow-sm transition-colors hover:bg-white sm:text-sm">
        <span className="flex flex-wrap justify-center gap-x-3 gap-y-1">
          <span>Программы <b>{stacksCount}</b></span>
          <span>Ноты <b>{songs.length}</b></span>
          {usage !== undefined && <span>Занято <b>{Math.ceil(usage / 1048576)} МБ</b></span>}
        </span>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" className="shrink-0">
          <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="sr-only">Открыть репертуар</span>
      </button>
      {open && <Repertoire songs={songs} onClose={() => setOpen(false)} />}
    </div>
  );
}

function preferenceKey() {
  return "repertoire-credits-v1:" + (localStorage.getItem("cachedUsername") ?? "");
}

function readTags() {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey()) || "[]");
    if (Array.isArray(saved)) return creditTags.filter(tag => saved.includes(tag));
  } catch { /* Хранилище недоступно. */ }
  return [];
}

function Repertoire({ songs, onClose }: { songs: ServerSong[]; onClose: () => void }) {
  const categories = useSyncExternalStore(subscribeToCategories, getCategories, getServerCategories);
  const groups = useMemo(() => groupRepertoire(songs, categories), [songs, categories]);
  const [tags, setTags] = useState(readTags);
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const notify = (message: string) => {
    clearTimeout(timer.current);
    setNotice(message);
    timer.current = setTimeout(() => setNotice(""), 3200);
  };
  const copy = async () => {
    const text = repertoireText(groups, tags);
    try {
      await navigator.clipboard.writeText(text);
      notify("Список скопирован");
    } catch {
      // На точке доступа платы Clipboard API может быть недоступен.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
      area.readOnly = true;
      const focus = document.activeElement as HTMLElement | null;
      (focus?.closest('[role="dialog"]') ?? document.body).appendChild(area);
      try {
        area.focus();
        area.select();
        area.setSelectionRange(0, text.length);
        if (!document.execCommand("copy")) throw Error();
        notify("Список скопирован");
      } catch {
        notify("Копирование недоступно. Скачайте TXT.");
      } finally {
        area.remove();
        focus?.focus({ preventScroll: true });
      }
    }
  };
  const download = () => {
    const blob = new Blob([repertoireText(groups, tags)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Репертуар.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };

  return (
    <Modal isOpen onClose={onClose} placement="center" backdrop="blur" scrollBehavior="inside"
      classNames={{ base: "mx-3 max-w-[600px] max-h-[86dvh] rounded-3xl bg-[#FFFDFA]" }}>
      <ModalContent>
        <ModalHeader className="flex-col gap-3 px-4 pb-4 sm:px-6">
          <div className="font-header flex items-center gap-3 text-xl text-[#523C2A]">
            Репертуар
            <span className="input-header rounded-full bg-[#F3E9DF] px-2.5 py-1 text-xs text-[#7D5E42]">{songs.length}</span>
          </div>
          <div role="group" aria-label="Сведения об авторах" className="flex flex-wrap gap-1.5">
            {creditTags.map(tag => {
              const selected = tags.includes(tag);
              return (
                <button key={tag} type="button" aria-pressed={selected} onClick={() => {
                  const next = selected ? tags.filter(t => t !== tag) : [...tags, tag];
                  setTags(next);
                  setNotice("");
                  try { localStorage.setItem(preferenceKey(), JSON.stringify(next)); } catch {}
                }} className={`input-header min-h-9 rounded-full border px-3 text-xs font-medium transition-colors sm:text-sm ${selected
                  ? "border-transparent bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white"
                  : "border-default-300 bg-transparent text-default-600 hover:bg-[#F6EFE8]"}`}>
                  {tag}
                </button>
              );
            })}
          </div>
        </ModalHeader>
        <ModalBody className="input-header block min-h-0 overflow-y-auto overscroll-contain border-y border-[#EBDFD2] px-4 py-0 sm:px-6">
          {!songs.length && <p className="py-10 text-center text-sm text-default-500">В каталоге пока нет нот</p>}
          {groups.map((group, i) => (
            <section key={i} className="pb-3">
              <h3 className="card-header sticky top-0 z-10 flex items-center justify-between gap-3 bg-[#FFFDFA] py-3 text-[#7D5E42]">
                {group.name}
                <span className="input-header text-xs text-default-500">{group.songs.length}</span>
              </h3>
              <ol className="divide-y divide-[#EEE6DE] rounded-2xl bg-[#F8F3ED] px-3">
                {group.songs.map((song, index) => {
                  const credits = songCredits(song, tags);
                  return (
                    <li key={song._id} className="flex gap-2 py-2.5 text-sm sm:text-base">
                      <span className="min-w-6 text-right tabular-nums text-[#A88461]">{index + 1}.</span>
                      <div className="min-w-0 break-words text-[#493525]">
                        {song.name}
                        {!!credits.length && <p className="mt-0.5 text-xs text-default-600 sm:text-sm">{credits.join(", ")}</p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </ModalBody>
        <ModalFooter className="input-header flex-col gap-2 px-4 sm:px-6">
          <p role="status" className="text-center text-xs text-[#7D5E42] empty:hidden">{notice}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button radius="full" isDisabled={!songs.length} onPress={copy}
              startContent={<CopyIcon size={18} color="currentColor" />}
              className="min-h-11 gap-1.5 bg-gradient-to-r from-[#BD9673] to-[#7D5E42] px-2 text-white">
              Копировать
            </Button>
            <Button radius="full" isDisabled={!songs.length} onPress={download}
              startContent={<DownloadIcon width={17} height={17} />}
              className="min-h-11 gap-1.5 bg-[#F1E7DD] px-2 text-[#76583D]">
              Скачать TXT
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
