"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import { setResolvedBackendOverride } from "@/lib/resolved-backend";

export interface LocalServerInfo {
  isLocal: boolean;
  hostname: string | null;
  loading: boolean;
  /**
   * Base URL for RPi-specific API calls.
   * "" — same-origin (DNS intercepts correctly).
   * "https://local.nevsky-sobor.ru" — direct subdomain, bypasses iCloud Private Relay.
   */
  rpiBaseUrl: string;
}

const RECHECK_INTERVAL_MS = 10_000;
const RPI_LOCAL_DOMAIN = "https://local.nevsky-sobor.ru";
const RPI_DYNAMIC_DOMAIN = "https://rpi.nevsky-sobor.ru";
/**
 * mDNS-имя платы. На её собственной точке доступа плата подменяет DNS-ответ
 * для songs.nevsky-sobor.ru на себя же — поэтому same-origin находит её сама.
 * Через сторонний роутер (тестировали на Keenetic) подмены нет: DNS-запросы
 * идут через роутер как обычно, а mDNS при этом работает нормально — значит
 * плату можно найти напрямую по этому имени.
 */
const RPI_MDNS_DOMAIN = "https://raspberrypi-songs.local";

async function fetchLocalServerInfo(): Promise<LocalServerInfo> {
  const probe = async (url: string, ms = 4000) => {
    const response = await fetch(url + "/api/local-server", {cache:"no-store", signal:AbortSignal.timeout(ms)});
    if (!response.ok || response.redirected) throw Error("Нет ответа");
    return response.json() as Promise<{isLocal:boolean;hostname:string|null}>;
  };
  // Используем имя из сертификата платы и отдельный порт Express.
  const here = await probe("").catch(() => null);
  if (here?.isLocal) {
    setResolvedBackendOverride(location.hostname === "songs.nevsky-sobor.ru"
      ? "https://songs.nevsky-sobor.ru:4443" : null);
    return {isLocal:true, hostname:here.hostname, rpiBaseUrl:"", loading:false};
  }
  const [localDomain,dynamicDomain,mdnsDomain] = await Promise.allSettled([
    probe(RPI_LOCAL_DOMAIN), probe(RPI_DYNAMIC_DOMAIN), probe(RPI_MDNS_DOMAIN,5000),
  ]);
  if (localDomain.status === "fulfilled" && localDomain.value.isLocal) {
    setResolvedBackendOverride(null);
    return { isLocal: true, hostname: localDomain.value.hostname, rpiBaseUrl: RPI_LOCAL_DOMAIN, loading: false };
  }
  if (dynamicDomain.status === "fulfilled" && dynamicDomain.value.isLocal) {
    setResolvedBackendOverride(null);
    return { isLocal: true, hostname: dynamicDomain.value.hostname, rpiBaseUrl: RPI_DYNAMIC_DOMAIN, loading: false };
  }
  if (mdnsDomain.status === "fulfilled" && mdnsDomain.value.isLocal) {
    setResolvedBackendOverride(`${RPI_MDNS_DOMAIN}:4443`);
    return { isLocal: true, hostname: mdnsDomain.value.hostname, rpiBaseUrl: RPI_MDNS_DOMAIN, loading: false };
  }
  return { isLocal: false, hostname: null, rpiBaseUrl: "", loading: false };
}

/**
 * Последний известный результат, общий для всех вызовов хука.
 *
 * Навбар пересоздаётся при переходах между экранами, а состояние внутри
 * компонента при этом начинается заново с "платы нет" — значок пропадал и
 * возвращался лишь через несколько секунд, когда доходила очередная проверка.
 * Плата за это время никуда не девается, поэтому новый навбар начинает с уже
 * известного ответа, а проверка идёт своим чередом и уточняет его.
 */
let lastKnown: LocalServerInfo | null = null;

let pending: Promise<LocalServerInfo> | undefined;
function detect() {
  return pending ??= fetchLocalServerInfo().finally(() => { pending = undefined; });
}

export function useLocalServer(): LocalServerInfo {
  const [state, setState] = useState<LocalServerInfo>(
    () => lastKnown ?? { isLocal: false, hostname: null, rpiBaseUrl: "", loading: true },
  );
  // Гасим только "мигание" уже найденной платы: если её теряем один раз
  // подряд (см. комментарий в fetchLocalServerInfo про заминки роутера),
  // не сбрасываем статус сразу, а ждём повторного подтверждения потери.
  // Для тех, кто вообще не на локальной сети, статус (и loading) выставляется
  // сразу же — иначе спиннер завис бы на лишние 10с у всех остальных.
  const wasLocal = useRef(lastKnown?.isLocal ?? false);
  const consecutiveFailures = useRef(0);

  const check = useCallback(async () => {
    const info = await detect();
    if (info.isLocal) {
      consecutiveFailures.current = 0;
      wasLocal.current = true;
      lastKnown = info;
      setState(info);
      return;
    }
    consecutiveFailures.current += 1;
    if (!wasLocal.current || consecutiveFailures.current >= 2) {
      setResolvedBackendOverride(null);
      wasLocal.current = false;
      lastKnown = info;
      setState(info);
    }
  }, []);

  useEffect(() => {
    check();
    const interval = setInterval(check, RECHECK_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [check]);

  return state;
}
