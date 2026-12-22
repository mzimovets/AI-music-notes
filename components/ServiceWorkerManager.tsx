"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { addToast } from "@heroui/react";
import { processOfflineQueue } from "@/lib/offline-sync";
import { getQueue } from "@/lib/offline-queue";
import { getBackendBaseUrl } from "@/lib/client-url";
import { libraryScheduler } from "@/lib/library-scheduler";
import { syncLibrary, subscribeLibrary, libraryStatus, serverStatus } from "@/lib/library-cache";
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

export function ServiceWorkerManager() {
  const { status } = useSession();
  const registrationFailed = useRef(false);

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
      window.dispatchEvent(new Event("sw-sync-needed"));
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
      .catch((e) => {
        registrationFailed.current = true;
        console.error("[SW] Ошибка регистрации:", e);
      });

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

  useEffect(() => {
    if (status !== "authenticated") return;
    try { localStorage.removeItem("notes-signed-out"); } catch {}
    navigator.storage?.persist?.().catch(() => {});
    const scheduler = libraryScheduler(
      async () => {
        if (registrationFailed.current && navigator.serviceWorker) {
          registrationFailed.current = false;
          void navigator.serviceWorker.register("/sw.js").catch(() => {
            registrationFailed.current = true;
          });
        }
        return syncLibrary();
      },
      ids => {
        if (!ids.length) window.dispatchEvent(new CustomEvent("sw-recache-done"));
        for (const id of ids) window.dispatchEvent(new CustomEvent("sw-recache-done", { detail: id }));
      },
      () => document.hidden,
      () => libraryStatus().result === "storage",
    );
    const { change: schedule, resume: visible } = scheduler;
    const recache = (e: Event) => scheduler.recache((e as CustomEvent<string>).detail);
    const events = ["sw-sync-needed", "sw-delete-song", "sw-delete-stack", "online", "db-sync-complete"];
    const messages = ["connect", "db-synced", "stack-visibility-changed", "library-changed"];
    events.forEach(key => window.addEventListener(key, schedule));
    messages.forEach(key => socket.on(key, schedule));
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("sw-recache-song", recache);
    window.addEventListener("sw-recache-stack", recache);
    window.addEventListener("pageshow", visible);
    window.navigator.serviceWorker?.addEventListener("controllerchange", schedule);
    visible();
    return () => {
      scheduler.stop();
      events.forEach(key => window.removeEventListener(key, schedule));
      messages.forEach(key => socket.off(key, schedule));
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("sw-recache-song", recache);
      window.removeEventListener("sw-recache-stack", recache);
      window.removeEventListener("pageshow", visible);
      window.navigator.serviceWorker?.removeEventListener("controllerchange", schedule);
    };
  }, [status]);

  return status === "authenticated" ? <DownloadStatus /> : null;
}

// Никакой плашки для сверки каталога или обновления страниц. При короткой
// догрузке не мелькаем, при долгой оставляем доступ к кнопке подробностей.
function DownloadStatus() {
  const pathname = usePathname();
  const state = useSyncExternalStore(subscribeLibrary, libraryStatus, serverStatus);
  const [visible, setVisible] = useState(false);
  const loading = state.phase === "downloading";
  useEffect(() => {
    if (!loading) { setVisible(false); return; }
    const timer = setTimeout(() => setVisible(true), 700);
    return () => clearTimeout(timer);
  }, [loading]);
  // На главной прогресс уже показан рядом с кольцом.
  if (pathname === "/" || !loading || !visible) return null;
  return (
    <div role="status" className="input-header pointer-events-none fixed bottom-7 right-20 z-40 rounded-2xl bg-white/95 px-4 py-2 text-xs text-[#7D5E42] shadow-lg">
      Сохраняем PDF · {state.done} из {state.total}
      <progress className="mt-1 block h-1 w-full accent-[#7D5E42]" value={state.done} max={state.total} />
    </div>
  );
}
