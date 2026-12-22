import { readScore, readerResponse, rememberReaderSession } from "../lib/score-vault";
import { songShells } from "../lib/song-shell";
import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import {
  CacheFirst,
  CacheableResponsePlugin,
  NetworkFirst,
  NetworkOnly,
  Serwist,
} from "serwist";

declare global {
  interface ServiceWorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    {
      matcher: ({url,request}) => url.origin === self.location.origin &&
        url.pathname === "/offline-notes" && request.mode === "navigate",
      handler: async () => (await readerResponse().catch(() => null)) ??
        Response.redirect(new URL("/", self.location.origin).href, 302),
    },
    // Живое состояние платы кэшировать нельзя по смыслу. Общее правило Serwist
    // для /api/* отдавало вчерашний ответ, когда плата выключена, — приложение
    // показывало её в сети, а индикатор мигал на чередовании удачных и
    // неудачных попыток
    {
      matcher: ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        return (
          request.headers.get("X-Notes-Refresh") === "1" ||
          ["/songs", "/stacks", "/categories"].includes(path) ||
          path === "/api/stack-song" ||
          path === "/api/build-id" ||
          path === "/api/local-server" ||
          path === "/api/system-status" ||
          path === "/api/git-update" ||
          path === "/api/ping" ||
          path.startsWith("/api/device-battery") ||
          // Соединение реального времени. Socket.IO держит запрос открытым,
          // пока не придёт событие; проходя через service worker, запрос
          // завершался сразу, соединение тут же переустанавливалось — и так
          // тысячи раз подряд (замерено: 2826 запросов за 50 секунд).
          // Заодно события приходили по нескольким соединениям сразу, из-за
          // чего порядок песен дёргался туда-сюда после перестановки
          path.startsWith("/socket.io") ||
          path === "/ws-clicker"
        );
      },
      handler: new NetworkOnly(),
    },
    // Кэшируем сессию NextAuth — без этого оффлайн видно "не авторизован"
    // (defaultCache ставит /api/auth/* как NetworkOnly — переопределяем ДО него)
    {
      matcher: ({url}) => url.origin === self.location.origin && url.pathname === "/api/auth/session",
      handler: new NetworkFirst({
        cacheName: "auth-session",
        networkTimeoutSeconds: 3,
        plugins: [
          {
            cacheKeyWillBeUsed: async () => new URL("/api/auth/session", self.location.origin).href,
            async fetchDidSucceed({response}) {
              if (response.status === 401 || response.status === 403) {
                await caches.delete("auth-session").catch(() => {});
              }
              await rememberReaderSession(response.clone()).catch(() => {});
              return response;
            },
          },
          // Единственный адрес без таймера. Ошибки доступа снимают
          // сохранённые права, недоступность сервера их не меняет.
          new CacheableResponsePlugin({ statuses: [200] }),
        ],
      }),
    },
    {
      matcher: ({ url }) => url.pathname.startsWith("/meals-pdf/"),
      handler: new CacheFirst({ cacheName: "meal-assets" }),
    },
    // Кэшируем PDF и картинки с бэкенда (через rewrite /uploads/*)
    {
      matcher: ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        return path.startsWith("/uploads/");
      },
      handler: new CacheFirst({
        cacheName: "uploads-cache",
        plugins: [
          {
            async cachedResponseWillBeUsed({ request, cachedResponse }) {
              if (cachedResponse || request.headers.has("Range")) return cachedResponse ?? null;
              const bytes = await readScore(request.url).catch(() => null);
              return bytes ? new Response(bytes, { headers: { "Content-Type": "application/pdf" } }) : null;
            },
          },
          new CacheableResponsePlugin({ statuses: [200] }),
        ],
      }),
    },
    // Движок pdf.js и его декодеры. Лежат за API-маршрутами, поэтому под
    // общее правило для статики не попадают, а без них без интернета не
    // открывается ни одна нота
    {
      matcher: ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        return path === "/api/pdf-worker" || path.startsWith("/api/pdf-wasm/");
      },
      handler: new CacheFirst({
        cacheName: "pdfjs-assets",
        plugins: [
          new CacheableResponsePlugin({ statuses: [200] }),
        ],
      }),
    },
    // Кэшируем статические картинки категорий из public/songs/
    {
      matcher: ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        return path.startsWith("/songs/") && /\.(jpg|jpeg|png|webp)$/i.test(path);
      },
      handler: new CacheFirst({
        cacheName: "category-images",
        plugins: [
          new CacheableResponsePlugin({ statuses: [200] }),
        ],
      }),
    },
    // HTML страниц — только не-RSC запросы
    {
      matcher: ({ request }: { request: Request }) => {
        if (request.method !== "GET") return false;
        // Пропускаем RSC-запросы в отдельный кэш
        if (request.headers.get("RSC") === "1") return false;
        if (request.headers.get("Next-Router-State-Tree")) return false;
        const path = new URL(request.url).pathname;
        return (
          path === "/" || songShells.includes(path) ||
          // $ в конце обязателен: без него "/songs" и "/stacks" (списочные
          // API-маршруты, не страницы) тоже совпадали по префиксу "song"/
          // "stack" — и список нот кэшировался этим правилом с таймаутом
          // 0.5с, из-за чего при заминке сети отдавался протухший JSON со
          // уже удалёнными на сервере нотами, а readiness честно докачивал
          // их файлы обратно (файл на диске ещё жив до плановой уборки)
          /^\/(playlist|song|stack|stackView|songRead)(\/[^/]+)?$/.test(path)
        );
      },
      handler: new NetworkFirst({
        cacheName: "pages",
        // 0.5s — быстрее переходим к кешу при офлайне или медленной сети
        networkTimeoutSeconds: 0.5,
        // Единая запись через syncLibrary: фоновый ответ Next, страница
        // входа или заглушка платы не перетрут рабочую офлайн-страницу.
        matchOptions: { ignoreVary: true, ignoreSearch: true },
        plugins: [{
          cacheWillUpdate: async () => null,
          async cachedResponseWillBeUsed({request, cachedResponse}) {
            if (request.mode !== "navigate") return cachedResponse ?? null;
            const url = new URL(request.url);
            // Не подменяем HTML пакетами RSC. При пропаже сети можно
            // открыть книгу, даже если новая сборка загрузилась частично.
            if ((!cachedResponse && !songShells.includes(url.pathname)) || (!self.navigator.onLine && url.pathname === "/" &&
                !url.searchParams.has("full"))) {
              const reader = await readerResponse().catch(() => null);
              if (reader) return reader;
            }
            return cachedResponse ?? null;
          },
        }],
      }),
    },
    // RSC-пейлоады — клиентская навигация Next.js App Router (отдельный кэш)
    // Next.js 15 шлёт RSC: 1 И/ИЛИ Next-Router-State-Tree заголовок
    {
      matcher: ({ request }: { request: Request }) => {
        if (request.method !== "GET") return false;
        const isRsc =
          request.headers.get("RSC") === "1" ||
          !!request.headers.get("Next-Router-State-Tree");
        if (!isRsc) return false;
        const path = new URL(request.url).pathname;
        return (
          path === "/" || songShells.includes(path) ||
          /^\/(playlist|song|stack|stackView|songRead)(\/[^/]+)?$/.test(path)
        );
      },
      handler: new NetworkFirst({
        cacheName: "pages-rsc-app",
        networkTimeoutSeconds: 0.5,
        // Единая запись через syncLibrary: фоновый ответ Next, страница
        // входа или заглушка платы не перетрут рабочую офлайн-страницу.
        matchOptions: { ignoreVary: true, ignoreSearch: true },
        plugins: [{ cacheWillUpdate: async () => null }],
      }),
    },
    // defaultCache покрывает: Next.js static, images, Google Fonts, RSC payloads
    ...defaultCache,
  ],
});

/**
 * Запасной ответ, когда отдать нечего.
 *
 * Страницы обслуживаются стратегией «сначала сеть». Без связи она берёт ответ
 * из кеша, но если этой страницы там нет — не открывали ни разу, — наружу
 * летела ошибка «FetchEvent.respondWith received an error: no-response».
 *
 * Отдаём отдельную простую страницу, и только её. Подставлять сюда главную
 * нельзя: браузер получал разметку одной страницы по адресу другой, приложение
 * оживало наполовину — переставали работать кнопка закрытия и боковое меню, —
 * а поиск по всем хранилищам вдобавок мог вернуть служебный пакет данных
 * вместо HTML, и на экране оказывался текст из символов.
 */
serwist.setCatchHandler(async ({ request }) => {
  const isPage =
    request.mode === "navigate" || request.destination === "document";
  if (!isPage) return Response.error();

  const url = new URL(request.url);
  if (url.origin === self.location.origin && songShells.includes(url.pathname)) {
    const reader = await readerResponse().catch(() => null);
    if (reader) return reader;
  }
  if (url.origin === self.location.origin &&
      /^\/(?:$|(?:playlist|song|songRead|stack|stackView)\/[^/]+$)/.test(url.pathname)) {
    const reader = await readerResponse().catch(() => null);
    if (reader) return reader;
  }
  const offline = await caches.match("/offline.html", {
    ignoreSearch: true,
    ignoreVary: true,
  });
  return offline ?? Response.error();
});

serwist.addEventListeners();

