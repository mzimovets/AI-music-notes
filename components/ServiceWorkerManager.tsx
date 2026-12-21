"use client";
import { useEffect, useRef, useState } from "react";

import { useSession } from "next-auth/react";
import { addToast } from "@heroui/react";
import { processOfflineQueue } from "@/lib/offline-sync";
import { getQueue } from "@/lib/offline-queue";
import { getBackendBaseUrl } from "@/lib/client-url";
import { syncLibrary } from "@/lib/library-cache";
import { socket } from "@/lib/socket";
import { useLocalServer } from "@/hooks/useLocalServer";
import { SPLASH_FORCE_KEY } from "@/components/SplashScreen";



/** Проверяем доступность бэкенда напрямую (не navigator.onLine —
 *  тот возвращает false на мобильных даже при подключении к RPi-хотспоту) */
async function canReachBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${getBackendBaseUrl()}/api/ping`, {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface Progress {
  current: number;
  total: number;
  done: boolean;
  /**
   * Service worker скачивает свой набор файлов (193 штуки) до того, как
   * передаст управление нашему коду, и всё это время полосы не было видно
   * вовсе — со стороны выглядело, будто кэширование не начинается минутами.
   * На этой стадии считать проценты нечего, показываем только подпись.
   */
  preparing?: boolean;
}

const CACHE_LABELS = [
  "Проверяем ноты…",
  "Синхронизируем программы…",
  "Подготавливаем медиа…",
  "Обновляем библиотеку…",
  "Сверяем версии…",
  "Почти готово…",
];

export function ServiceWorkerManager() {
  const { status } = useSession();
  const syncing = useRef(false);
  const [progress, setProgress] = useState<Progress | null>(null);

  // Синхронизация офлайн-очереди при восстановлении сети
  useEffect(() => {
    const handleOnline = async () => {
      const queue = getQueue();
      if (queue.length === 0) return;

      console.log(`[OfflineSync] Сеть восстановлена, очередь: ${queue.length}`);
      addToast({
        title: <span className="font-bold">Синхронизация...</span>,
        description: <span>Отправляем {queue.length} офлайн-изменений</span>,
        timeout: 2000,
      });

      const { synced, failed } = await processOfflineQueue();

      if (synced > 0) {
        addToast({
          title: <span className="font-bold text-white">Синхронизировано ✓</span>,
          description: <span className="text-white">{synced} изменений отправлено на сервер</span>,
          timeout: 4000,
          classNames: { base: "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white" },
        });
      }
      // В любом случае обновляем кеш при восстановлении сети
      setTimeout(() => runSync(), 2000);
      if (failed > 0) {
        addToast({
          title: <span className="font-bold">Не удалось синхронизировать</span>,
          description: <span>{failed} операций не выполнено, попробуем позже</span>,
          timeout: 5000,
        });
      }
    };

    window.addEventListener("online", handleOnline);

    // Пробуем отправить и при обычном запуске. Раньше очередь ждала события
    // «сеть восстановилась», и запись, попавшая туда при живом интернете,
    // не уходила никогда: событие просто не наступало
    const flushOnStart = async () => {
      if (getQueue().length === 0) return;
      if (!(await canReachBackend())) return;
      handleOnline();
    };
    const startTimer = setTimeout(flushOnStart, 3000);

    return () => {
      window.removeEventListener("online", handleOnline);
      clearTimeout(startTimer);
    };
  }, []);

  /**
   * Переключились между платой и интернетом — открываемся заново.
   *
   * У платы и сайта могут быть разные сборки, и приложение, открытое с одной,
   * продолжало работать с другой: страницы и данные оказывались вперемешку, и
   * в какой-то момент переставали открываться разделы. Чистая перезагрузка
   * снимает это целиком, а заставка делает её понятной — видно, что приложение
   * переподключается, а не сломалось.
   *
   * Раньше это стояло только на странице программы, то есть почти никогда не
   * срабатывало: сеть чаще меняют, находясь в списках.
   */
  const localServer = useLocalServer();
  const knownIsLocal = useRef<boolean | null>(null);
  useEffect(() => {
    if (localServer.loading) return;

    if (knownIsLocal.current === null) {
      knownIsLocal.current = localServer.isLocal;
      return;
    }
    if (knownIsLocal.current === localServer.isLocal) return;

    knownIsLocal.current = localServer.isLocal;
    try { sessionStorage.setItem(SPLASH_FORCE_KEY, "1"); } catch {}
    window.location.reload();
  }, [localServer.isLocal, localServer.loading]);

  // SW регистрируется всегда
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => console.log("[SW] Зарегистрирован"))
      .catch((e) => console.error("[SW] Ошибка регистрации:", e));

    // При смене SW-контроллера (новая версия деплоя) — перезагружаем страницу
    // Это гарантирует что клиент и SW всегда одной версии, без "нескольких перезагрузок"
    let firstController = !!navigator.serviceWorker.controller;
    const onController = () => {
      if (firstController) {
        console.log("[SW] Новая версия SW — перезагрузка...");
        window.location.reload();
      } else {
        firstController = true; // первая активация SW, перезагрузка не нужна
      }
    };
    navigator.serviceWorker.addEventListener("controllerchange", onController);
    return () => navigator.serviceWorker.removeEventListener("controllerchange", onController);
  }, []);

  const repeat = useRef(false);
  const dismiss = useRef<ReturnType<typeof setTimeout>>();

  const pendingIds = useRef(new Set<string>());
  const runSync = async () => {
    if (syncing.current) { repeat.current = true; return; }
    const ids = Array.from(pendingIds.current);
    pendingIds.current.clear();
    syncing.current = true;
    clearTimeout(dismiss.current);
    const timer = setTimeout(() => {
      setProgress({ current: 0, total: 1, done: false, preparing: true });
    }, 1500);
    try {
      const ok = await syncLibrary((n, total) => {
        setProgress(prev => prev ? { current: n, total, done: false } : null);
      });
      setProgress(prev => ok && prev ? { current: 1, total: 1, done: true } : null);
      dismiss.current = setTimeout(() => setProgress(null), 2000);
    } catch {
      setProgress(null);
    } finally {
      clearTimeout(timer);
      syncing.current = false;
      if (!ids.length) window.dispatchEvent(new CustomEvent("sw-recache-done"));
      for (const id of ids) window.dispatchEvent(new CustomEvent("sw-recache-done", { detail: id }));
      if (repeat.current) {
        repeat.current = false;
        void runSync();
      }
    }
  };

  useEffect(() => {
    if (status !== "authenticated") return;
    // Отказ в постоянном хранилище не мешает обычной работе.
    navigator.storage?.persist?.().catch(() => {});
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(runSync, 350);
    };
    const visible = () => { if (!document.hidden) schedule(); };
    const recache = async (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      pendingIds.current.add(id);
      await runSync();
    };
    const events = ["sw-sync-needed", "sw-delete-song", "sw-delete-stack", "online", "db-sync-complete"];
    const messages = ["connect", "db-synced", "stack-visibility-changed", "library-changed"];
    events.forEach(key => window.addEventListener(key, schedule));
    messages.forEach(key => socket.on(key, schedule));
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("sw-recache-song", recache);
    window.addEventListener("sw-recache-stack", recache);
    window.addEventListener("pageshow", visible);
    window.navigator.serviceWorker?.addEventListener("controllerchange", schedule);
    const interval = setInterval(visible, 120000);
    schedule();
    return () => {
      clearInterval(interval);
      clearTimeout(timer);
      clearTimeout(dismiss.current);
      events.forEach(key => window.removeEventListener(key, schedule));
      messages.forEach(key => socket.off(key, schedule));
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("sw-recache-song", recache);
      window.removeEventListener("sw-recache-stack", recache);
      window.removeEventListener("pageshow", visible);
      window.navigator.serviceWorker?.removeEventListener("controllerchange", schedule);
    };
  }, [status, localServer.loading]);

  // Отъезд плашки в кружок готовности — включается с задержкой, чтобы
  // «Готово к офлайн-работе» успели прочитать
  const [collapse, setCollapse] = useState(false);

  // Первый кадр плашка проводит сжатой в кружок, со следующего разворачивается
  const [appeared, setAppeared] = useState(false);
  useEffect(() => {
    if (!progress) { setAppeared(false); return; }
    const frame = requestAnimationFrame(() => setAppeared(true));
    return () => cancelAnimationFrame(frame);
  }, [!!progress]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!progress?.done) { setCollapse(false); return; }
    // Успеть отыграть до того, как плашку уберут совсем: перекэширование одной
    // ноты держит её всего две секунды
    const timer = setTimeout(() => setCollapse(true), 1000);
    return () => clearTimeout(timer);
  }, [progress?.done]);

  // Typewriter states
  const [typeIndex, setTypeIndex] = useState(0);
  const [displayText, setDisplayText] = useState("");
  const [typePhase, setTypePhase] = useState<"typing" | "waiting" | "erasing">("typing");
  const [cursorOn, setCursorOn] = useState(true);

  // Сброс при появлении/исчезновении прогресса
  useEffect(() => {
    if (!progress) return;
    setTypeIndex(0);
    setDisplayText("");
    setTypePhase("typing");
    setCursorOn(true);
  }, [!!progress]); // eslint-disable-line react-hooks/exhaustive-deps

  // Машинописный эффект
  useEffect(() => {
    if (!progress || progress.done) return;
    const label = CACHE_LABELS[typeIndex];

    if (typePhase === "typing") {
      if (displayText.length >= label.length) {
        setTypePhase("waiting");
        return;
      }
      const t = setTimeout(() => setDisplayText(label.slice(0, displayText.length + 1)), 25);
      return () => clearTimeout(t);
    }

    if (typePhase === "waiting") {
      const t = setTimeout(() => setTypePhase("erasing"), 600);
      return () => clearTimeout(t);
    }

    if (typePhase === "erasing") {
      if (displayText.length === 0) {
        setTypeIndex((i) => (i + 1) % CACHE_LABELS.length);
        setTypePhase("typing");
        return;
      }
      const t = setTimeout(() => setDisplayText(displayText.slice(0, -1)), 12);
      return () => clearTimeout(t);
    }
  }, [progress, typePhase, displayText, typeIndex]);

  // Мигание курсора только в паузе (waiting)
  useEffect(() => {
    if (typePhase !== "waiting") { setCursorOn(true); return; }
    const iv = setInterval(() => setCursorOn((c) => !c), 500);
    return () => clearInterval(iv);
  }, [typePhase]);

  if (!progress || progress.total === 0) return null;

  const pct = Math.round((progress.current / progress.total) * 100);
  // Досчитав, плашка сжимается в кружок готовности в правом нижнем углу — так
  // видно, куда смотреть дальше, вместо того чтобы она просто пропала
  const collapsing = progress.done && collapse;
  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - pct / 100);

  return (
    <div
      style={{
        position: "fixed",
        bottom: 24,
        right: 20,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "rgba(255,255,255,0.97)",
        borderRadius: 40,
        padding: "10px 16px 10px 18px",
        boxShadow: "0 4px 20px rgba(125,94,66,0.18)",
        border: "1px solid rgba(189,150,115,0.25)",
        backdropFilter: "blur(8px)",
        /**
         * Появляется из кружка готовности и сворачивается обратно в него.
         *
         * Кружок стоит в том же правом нижнем углу, поэтому плашка растёт от
         * своего правого края — со стороны это читается как «раскрылась из
         * кнопки». Раньше она просто возникала и пропадала, и связь с кружком
         * была неочевидна.
         */
        transformOrigin: "right center",
        transform: collapsing || !appeared ? "translate(-26px, 0) scale(0.3)" : "none",
        opacity: collapsing || !appeared ? 0 : 1,
        transition: "transform 0.55s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.55s ease",
        pointerEvents: collapsing ? "none" : "auto",
      }}
    >
      {/* Текстовая подпись с typewriter */}
      <span
        style={{
          fontFamily: '"Roboto Slab", serif',
          fontSize: 12,
          fontWeight: 500,
          color: "#7D5E42",
          whiteSpace: "nowrap",
          minWidth: 160,
        }}
      >
        {progress.done
          ? "Готово к офлайн-работе"
          : progress.preparing
            ? "Подготовка приложения…"
            : <>{displayText}<span style={{ opacity: cursorOn ? 1 : 0, transition: "opacity 0.1s" }}>|</span></>
        }
      </span>

      {/* Круговой прогресс */}
      <svg width="44" height="44" viewBox="0 0 44 44" style={{ flexShrink: 0 }}>
        <defs>
          <linearGradient id="pg-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#BD9673" />
            <stop offset="100%" stopColor="#7D5E42" />
          </linearGradient>
          <linearGradient id="pg-done" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#6ab187" />
            <stop offset="100%" stopColor="#3d7a57" />
          </linearGradient>
        </defs>
        {/* Трек */}
        <circle
          cx="22" cy="22" r={radius}
          fill="none"
          stroke="rgba(189,150,115,0.18)"
          strokeWidth="3.5"
        />
        {/* Прогресс */}
        <circle
          cx="22" cy="22" r={radius}
          fill="none"
          stroke={progress.done ? "url(#pg-done)" : "url(#pg-grad)"}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          style={{
            transform: "rotate(-90deg)",
            transformOrigin: "22px 22px",
            transition: "stroke-dashoffset 0.4s cubic-bezier(0.4,0,0.2,1)",
          }}
        />
        {/* Процент или галочка */}
        {progress.done ? (
          <text
            x="22" y="22"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="11"
            fontWeight="700"
            fill="url(#pg-done)"
            style={{ fontFamily: '"Roboto Slab", serif' }}
          >
            ✓
          </text>
        ) : (
          <text
            x="22" y="22"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="9"
            fontWeight="600"
            fill="#7D5E42"
            style={{ fontFamily: '"Roboto Slab", serif' }}
          >
            {pct}%
          </text>
        )}
      </svg>
    </div>
  );
}
