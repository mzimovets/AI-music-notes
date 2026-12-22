"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, ModalBody, ModalContent, ModalHeader } from "@heroui/modal";
import {
  checkReadiness, readinessMode, readinessPercent, stageProgress, type Readiness, type ReadinessItem,
} from "@/lib/cache-readiness";
import { libraryStatus, serverStatus, subscribeLibrary } from "@/lib/library-cache";
import { deviceStorage, type DeviceStorage } from "@/lib/device-storage";
import { readerStatus } from "@/lib/score-vault";
import styles from "./CacheReadiness.module.css";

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
  const [storage, setStorage] = useState<DeviceStorage | null>(null);
  const [book, setBook] = useState<Awaited<ReturnType<typeof readerStatus>> | null>(null);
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
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void deviceStorage(navigator.storage).then(value => {
      if (!cancelled) setStorage(value);
    });
    readerStatus().then(status => {
      if (!cancelled) setBook(status);
    }).catch(() => { if (!cancelled) setBook(null); });
    return () => { cancelled = true; };
  }, [open, sync.cycle]);
  const mode = readinessMode(readiness, sync, checkedCycle, error);
  const complete = mode === "ready";
  const progress = stageProgress(sync);
  const settling = checkedCycle !== sync.cycle;
  const live = (sync.phase !== "idle" || settling) && sync.files > 0;
  // Подробный перечень — снимок последней проверки. Не смешиваем его
  // с живыми счётчиками, пока пишутся новые страницы.
  const showSnapshot = readiness?.known && !error && !progress && !settling &&
    !(sync.changed && sync.phase === "checking");
  const updating = sync.phase === "updating";
  const pageCount = sync.updates - sync.assets;
  const pagesSaved = sync.updated - sync.savedAssets;
  const total = live ? sync.files : readiness?.pdfTotal ?? 0;
  const saved = live ? sync.present + sync.done : readiness?.pdfReady ?? 0;
  const percent = readinessPercent(readiness, live ? sync : undefined);
  const known = !!readiness?.known || live;
  const color = complete ? "#258157" : mode === "error" || mode === "partial" ? "#B45309" : "#99704B";
  const filesComplete = total > 0 && saved === total;
  const summary = total ? `PDF на устройстве · ${saved} из ${total}` : known ? "В списке нет PDF" : "Библиотека нот";
  const caption = progress?.title ?? (
    complete ? ""
    : mode === "error" ? sync.result === "storage" ? "Не хватает места" : "Ошибка обновления"
    : mode === "check" ? "Проверяем данные…"
    : mode === "wait" ? "Ждём подключения"
    : "Сохранено не всё"
  );
  const counter = progress && `${progress.done} из ${progress.total} · осталось ${progress.remaining}`;
  const detail = progress ? `${progress.title} · ${progress.percent}% · ${counter}`
    : error ? "Не удалось проверить память устройства. Повторим автоматически."
    : sync.result === "storage" ? "Не удалось записать данные. Проверьте свободное место на устройстве."
    : sync.phase === "checking" || settling ? "Проверяем сохранённые данные…"
    : sync.result === "unavailable" ? "Сервер недоступен. Продолжим автоматически, когда появится связь."
    : sync.result === "incomplete" ? "Часть библиотеки не удалось обновить. Повторим автоматически."
    : !known ? "Ждём подключения к сайту или плате. Каталог загрузится автоматически."
    : complete ? ""
    : readiness?.readerOk === false ? "Проверьте доступ к автономной библиотеке перед отключением сети."
    : readiness?.filesOk ? "Файлы нот на месте. Страницы обновятся автоматически."
    : "Часть нот ещё не сохранена. Догрузим их автоматически.";
  const showNumber = !!progress || (mode === "partial" && total > 0 && saved < total);
  const length = complete ? 100 : progress?.percent ?? (showNumber ? percent : 0);

  return (
    <>
      <button type="button" onClick={() => { setOpen(true); void refresh(); }}
        aria-label={caption || "Готовность к работе без связи"} aria-haspopup="dialog"
        aria-description={detail || summary}
        title={detail ? summary + ". " + detail : summary}
        className="fixed bottom-6 right-6 z-40 grid size-12 place-items-center rounded-full bg-white/95 shadow-md">
        {mode === "check" ? (
          <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true" className={styles.spinner}>
            <path d="M6.68 14a20 20 0 0 1 34.64 0" fill="none" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          </svg>
        ) : (
          <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
            <circle cx="24" cy="24" r="20" fill="none" stroke="#EDE7E0" strokeWidth="3.5" />
            <circle key={mode} cx="24" cy="24" r="20" fill="none"
              transform="rotate(-90 24 24)" stroke={color} strokeWidth="3.5" strokeLinecap="round"
              opacity={length ? 1 : 0} strokeDasharray={RING_LENGTH}
              strokeDashoffset={RING_LENGTH * (1 - length / 100)} className={progress ? styles.progress : undefined} />
          </svg>
        )}
        {complete ? (
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="absolute">
            <path d="m4.5 12.5 5 5 10-11" stroke={color} strokeWidth="2.6" strokeLinecap="round"
              strokeLinejoin="round" className={styles.check} />
          </svg>
        ) : mode === "wait" ? (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"
            className="absolute" stroke={color} strokeWidth="1.8" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
        ) : mode !== "check" && (
          <span className="absolute card-header tabular-nums" style={{ color, fontSize: showNumber ? 11 : 18 }}>
            {showNumber ? length + "%" : "!"}
          </span>
        )}
        {caption && (
          <span className={`${styles.caption} input-header`} aria-hidden="true">
            <span className="font-bold">{caption}</span>
            {counter && <span className={styles.counter}>{counter}</span>}
          </span>
        )}
      </button>
      <Modal isOpen={open} onOpenChange={setOpen} placement="center" backdrop="blur"
        scrollBehavior="inside" classNames={{ base: "max-w-[520px] w-[calc(100vw-16px)]" }}>
        <ModalContent>
          <ModalHeader className="font-header pb-1">Ноты на устройстве</ModalHeader>
          <ModalBody className="input-header gap-3 pb-5 text-sm">
            {book?.installed && book.count > 0 && (book.authorized ? (
              <div className="flex flex-col gap-2">
              <a href="/offline-notes" className="rounded-2xl bg-[#7D5E42] px-4 py-3 text-center font-bold text-white">
                Открыть автономную библиотеку · {book.count}
              </a>
              <p className="text-xs text-[#725339]">
                Ноты доступны без сети до выхода из аккаунта.
              </p>
              </div>
            ) : (
              <p className="text-[#92520E]">Файлы сохранены. Для доступа к библиотеке подключитесь к сети и проверьте вход.</p>
            ))}
            {storage && (
              <p className="text-xs text-[#725339]">
                {storage === "persistent" ? "Устройство подтвердило постоянное хранение."
                  : storage === "standard" ? "Обычное хранение. Устройство пока не подтвердило постоянный режим."
                  : "Устройство не сообщает режим хранения."}
              </p>
            )}
            <div className="rounded-2xl bg-[#FAF7F3] p-4">
              <div className="flex items-center justify-between gap-2 card-header text-[#523C2A]">
                <span>{summary}</span>
                {total > 0 && <span>{percent}%</span>}
              </div>
              {total > 0 && (
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/5">
                  <div className="h-full rounded-full transition-[width]" style={{ width: percent + "%", background: filesComplete ? "#258157" : color }} />
                </div>
              )}
              {sync.files > 0 && (
                <p className="mt-2 text-xs tabular-nums text-[#60432D]">
                  До сверки на устройстве — {sync.present}. Скачано при сверке — {sync.done}.
                </p>
              )}
              {progress ? (
                <div className="mt-3 border-t border-black/5 pt-3 text-[#745032]">
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>{progress.title}</span><span>{progress.percent}%</span>
                  </div>
                  <span className="text-xs tabular-nums">{counter}</span>
                  {updating && (
                    <div className="mt-2 space-y-1 text-xs tabular-nums">
                      {pageCount > 0 && sync.assets > 0 && <>
                        <p>Страницы · {pagesSaved} из {pageCount}</p>
                        <p>Служебные файлы · {sync.savedAssets} из {sync.assets}</p>
                      </>}
                      <p className="pt-1 leading-relaxed">
                        {pageCount > 0
                          ? "Для каждой песни сохраняем две страницы — карточку и просмотр нот. В этот счётчик PDF песен не входят."
                          : "Обновляем файлы для работы приложения без сети. PDF песен в этот счётчик не входят."}
                      </p>
                      <p>Перед отключением сети дождитесь зелёной галочки.</p>
                    </div>
                  )}
                </div>
              ) : detail && <p role="status" className="mt-3 text-sm text-[#745032]">{detail}</p>}
            </div>
            <p className="text-xs text-default-500">
              {readiness?.fresh && sync.result !== "unavailable" ? "Каталог недавно сверен с сервером."
                : known ? "По сохранённому каталогу. На сервере могут быть изменения." : "Каталог ещё не получен."}
            </p>
            {showSnapshot && readiness && (
              <>
                <div className="flex flex-wrap gap-2">
                  <Feature ok={readiness.engineOk} label="Просмотр PDF" />
                  <Feature ok={readiness.homeOk} label="Главная" />
                  <Feature ok={readiness.categories.every(c => c.state === "ok")} label="Разделы" />
                </div>
                <div>
                  <Section title="Карточка и просмотр нот" items={readiness.songs} />
                  <Section title="Страницы стопок" items={readiness.stacks} />
                  <Section title="Страницы разделов" items={readiness.categories} />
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
