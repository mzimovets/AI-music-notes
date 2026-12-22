"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, ModalBody, ModalContent, ModalHeader } from "@heroui/modal";
import {
  checkReadiness, offlineReady, readinessPercent, type Readiness, type ReadinessItem,
} from "@/lib/cache-readiness";
import { libraryStatus, serverStatus, subscribeLibrary } from "@/lib/library-cache";

const RING_LENGTH = 2 * Math.PI * 20;

function stateLabel(item: ReadinessItem) {
  if (item.state === "ok") return "Готово";
  if (item.state === "stale") return item.file === "stale" ? "Проверить PDF" : "Обновить страницу";
  return item.kind === "song" ? "Нет PDF" : item.kind === "category" ? "Нет обложки" : "Нет файлов";
}

export function CacheReadiness() {
  const sync = useSyncExternalStore(subscribeLibrary, libraryStatus, serverStatus);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [checkedCycle, setCheckedCycle] = useState(-1);
  const checking = useRef(false);
  const repeat = useRef(false);

  const refresh = useCallback(async () => {
    // Если синхронизация завершилась во время проверки, перечитываем снимок.
    if (checking.current) { repeat.current = true; return; }
    checking.current = true;
    try {
      do {
        repeat.current = false;
        const cycle = libraryStatus().cycle;
        try {
          const value = await checkReadiness();
          if (repeat.current || cycle !== libraryStatus().cycle) continue;
          setReadiness(value);
          setError(false);
        } catch {
          setError(true);
        }
        setCheckedCycle(cycle);
      } while (repeat.current);
    } finally {
      checking.current = false;
    }
  }, []);

  // Сверку при возврате и раз в две минуты запускает ServiceWorkerManager.
  useEffect(() => { void refresh(); }, [sync.cycle, refresh]);
  const loading = sync.phase === "downloading";
  const updating = sync.phase === "updating";
  const settling = checkedCycle !== sync.cycle;
  const live = (loading || updating || settling) && sync.total > 0;
  const total = live ? sync.files : readiness?.pdfTotal ?? 0;
  const saved = live ? sync.present + sync.done : readiness?.pdfReady ?? 0;
  const percent = readinessPercent(readiness, live ? sync : undefined);
  const known = !!readiness?.known || live;
  const storageError = sync.result === "storage";
  const complete = offlineReady(readiness) && !storageError && !error && !loading && !updating
    && sync.result !== "incomplete" && !live && !(settling && sync.changed);
  const pending = !error && !storageError && (updating || loading ||
    (settling && (!readiness || sync.changed)) || (!known && (!sync.result || sync.phase === "checking")));
  const color = complete ? "#258157" : pending ? "#99704B" : "#B45309";
  const summary = total ? `PDF на устройстве · ${saved} из ${total}` : known ? "В списке нет PDF" : "Проверка библиотеки";
  const detail = error ? "Не удалось проверить память устройства. Повторим автоматически."
    : storageError ? "Не удалось записать данные. Проверьте свободное место на устройстве."
    : loading ? `Сохраняем новые и изменённые PDF · ${sync.done} из ${sync.total}`
    : updating ? "Обновляем страницы приложения в фоне. Дождитесь галочки перед отключением сети."
    : settling || sync.phase === "checking" ? "Проверяем сохранённые данные…"
    : !known ? "Ждём подключения к сайту или плате. Каталог загрузится автоматически."
    : complete ? "Всё готово для работы без связи."
    : sync.result === "unavailable" ? "Сервер недоступен. Продолжим автоматически, когда появится связь."
    : readiness?.filesOk ? "Файлы нот на месте. Страницы обновятся автоматически."
    : "Часть нот ещё не сохранена. Догрузим их автоматически.";
  const showNumber = total > 0 && saved < total && !error && !storageError;
  const symbol = complete ? "✓" : showNumber ? `${percent}%` : pending ? "↻" : "!";
  const length = complete ? 100 : percent;

  return (
    <>
      <button type="button" onClick={() => { setOpen(true); void refresh(); }}
        aria-label="Готовность к работе без связи" aria-haspopup="dialog"
        title={summary + ". " + detail}
        className="fixed bottom-6 right-6 z-40 grid size-12 place-items-center rounded-full bg-white/95 shadow-md">
        <svg width="48" height="48" viewBox="0 0 48 48" className="-rotate-90" aria-hidden="true">
          <circle cx="24" cy="24" r="20" fill="none" stroke="#EDE7E0" strokeWidth="3.5" />
          <circle cx="24" cy="24" r="20" fill="none" stroke={color} strokeWidth="3.5" strokeLinecap="round"
            strokeDasharray={RING_LENGTH} strokeDashoffset={RING_LENGTH * (1 - length / 100)}
            style={{ transition: "stroke-dashoffset 0.35s ease, stroke 0.2s ease" }} />
        </svg>
        <span className="absolute card-header" style={{ color, fontSize: showNumber ? 10 : 18 }}>{symbol}</span>
      </button>
      <Modal isOpen={open} onOpenChange={setOpen} placement="center" backdrop="blur"
        scrollBehavior="inside" classNames={{ base: "max-w-[520px] w-[calc(100vw-16px)]" }}>
        <ModalContent>
          <ModalHeader className="font-header pb-1">Готовность без связи</ModalHeader>
          <ModalBody className="input-header gap-3 pb-5 text-sm">
            <div className="rounded-2xl bg-[#FAF7F3] p-4">
              <div className="flex items-center justify-between gap-2 card-header text-[#523C2A]">
                <span>{summary}</span>
                {total > 0 && <span>{percent}%</span>}
              </div>
              {total > 0 && (
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/5">
                  <div className="h-full rounded-full transition-[width]" style={{ width: percent + "%", background: color }} />
                </div>
              )}
              <p role="status" className="mt-3 text-sm" style={{ color: complete ? "#166534" : "#745032" }}>{detail}</p>
            </div>
            <p className="text-xs text-default-500">
              {readiness?.fresh && sync.result !== "unavailable" ? "Каталог недавно сверен с сервером."
                : known ? "По сохранённому каталогу. На сервере могут быть изменения." : "Каталог ещё не получен."}
            </p>
            {readiness?.known && (
              <>
                <div className="flex flex-wrap gap-2">
                  <Feature ok={readiness.engineOk} label="Просмотр PDF" />
                  <Feature ok={readiness.homeOk} label="Главная" />
                  <Feature ok={readiness.categories.every(c => c.state === "ok")} label="Разделы" />
                </div>
                <div>
                  <Section title="Ноты" items={readiness.songs} />
                  <Section title="Программы" items={readiness.stacks} />
                  <Section title="Разделы" items={readiness.categories} />
                </div>
              </>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}

function Feature({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`rounded-lg px-2 py-1 text-xs ${ok ? "bg-[#E2F6E9] text-[#166534]" : "bg-[#FEF3D9] text-[#92400E]"}`}>
      {ok ? "✓" : "…"} {label}
    </span>
  );
}

function Section({ title, items }: { title: string; items: ReadinessItem[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const ready = items.filter(item => item.state === "ok").length;
  return (
    <div className="border-b border-default-100">
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
        className="flex w-full items-center justify-between py-3 text-left card-header text-[#76583D]">
        <span>{title} · {ready} из {items.length}</span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && [...items].sort((a,b) => Number(a.state === "ok") - Number(b.state === "ok")).map(item => (
        <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-xs even:bg-default-100">
          <span className="min-w-0 break-words">{item.title}</span>
          <span className={`shrink-0 ${item.state === "ok" ? "text-green-800" : "text-amber-800"}`}>{stateLabel(item)}</span>
        </div>
      ))}
    </div>
  );
}
