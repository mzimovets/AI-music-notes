"use client";

import { FirstPage } from "@/lib/song-opening";
import { useContext, useEffect, useRef, useState, useCallback } from "react";
import { CloseReadButton } from "./components/CloseReadButton";
import { StackViewer } from "@/app/stackView/[id]/components/StackViewer";
import { ScrollToTop } from "@/app/stack/[id]/components/ScrollToTopButton";
import { useClicker } from "@/components/useClicker";
import { ClickerIndicator, CLICKER_INDICATOR_ENABLED } from "@/components/ClickerIndicator";
import { useSongContext } from "@/app/song/[id]/SongContextProvider";
import { getUploadPath } from "@/lib/client-url";
import { smoothScrollTo } from "@/lib/smooth-scroll";
import { useSession } from "next-auth/react";
import {
  SwipeBookViewer,
  SwipeBookViewerHandle,
} from "@/app/stackView/[id]/components/SwipeBookViewer";
import { getPdfDocument } from "@/lib/pdf-doc-cache";
import type { PlanPage } from "@/lib/stack-page-plan";

export default function SongReadPage() {
  const { songResponse } = useSongContext();
  const { data: session, status: sessionStatus } = useSession();
  const isSinger =
    sessionStatus === "loading" ? true : (session?.user as {role?: string} | undefined)?.role !== "регент";

  const [showButton, setShowButton] = useState(true);
  const [lastScrollY, setLastScrollY] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const viewerContainerRef = useRef<HTMLDivElement | null>(null);
  const flipViewerRef = useRef<SwipeBookViewerHandle>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  // Режим листания убран — остался только книжный. Код не удалён, чтобы
  // при необходимости вернуть: ниже закомментированы переключатель режимов
  // и разметка листания, а сам режим жёстко зафиксирован на "book"
  const viewModeRef = useRef<"scroll" | "book">("book");

  // Режим просмотра — общий с /stackView через localStorage
  const [viewMode] = useState<"scroll" | "book">("book");
  const [viewerHeight, setViewerHeight] = useState(() =>
    typeof window !== "undefined" ? Math.max(400, window.innerHeight) : 600,
  );
  const frame = useContext(FirstPage);
  const [plan, setPlan] = useState<PlanPage[]>(() => frame ?
    Array.from({ length: frame.pdf.numPages }, (_, i) => ({
      kind: "doc" as const, url: frame.url, pageInDoc: i + 1,
    })) : []);

  const startHideTimer = useCallback(() => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setShowButton(false), 3000);
  }, []);

  // Режим всегда книжный, читать сохранённый из localStorage больше незачем —
  // остался только запуск таймера скрытия кнопок
  useEffect(() => {
    startHideTimer();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Сохраняем режим при изменении
  useEffect(() => {
    viewModeRef.current = viewMode;
    localStorage.setItem("stackViewMode", viewMode);
    if (viewMode === "book") {
      setShowButton(true);
      startHideTimer();
    } else {
      clearTimeout(hideTimer.current);
      setShowButton(true);
    }
  }, [viewMode, startHideTimer]);

  // Высота контейнера для книги
  useEffect(() => {
    const update = () => setViewerHeight(window.innerHeight);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // Блокируем скролл страницы в режиме книги.
  // scrollbarGutter: stable — резервируем место под скроллбар всегда,
  // чтобы переключатель внизу не сдвигался при его появлении/скрытии.
  // overscrollBehavior: none — блокирует навигацию по краю экрана на iOS Safari.
  useEffect(() => {
    const inBook = viewMode === "book";
    document.body.style.overflow = inBook ? "hidden" : "";
    document.documentElement.style.scrollbarGutter = "stable";
    document.documentElement.style.overscrollBehavior = inBook ? "none" : "";
    return () => {
      document.body.style.overflow = "";
      document.documentElement.style.scrollbarGutter = "";
      document.documentElement.style.overscrollBehavior = "";
    };
  }, [viewMode]);

  // Загружаем байты PDF один раз
  const fileUrl = songResponse?.doc?.file?.filename
    ? getUploadPath(songResponse.doc.file.filename)
    : null;

  // План для одной ноты — просто её страницы подряд. Документ берётся из
  // общего кэша, поэтому отдельной загрузки файла здесь больше нет
  useEffect(() => {
    if (!fileUrl || frame?.url === fileUrl) return;
    let cancelled = false;

    (async () => {
      try {
        const doc = await getPdfDocument(fileUrl);
        if (cancelled) return;
        setPlan(
          Array.from({ length: doc.numPages }, (_, i) => ({
            kind: "doc" as const,
            url: fileUrl,
            pageInDoc: i + 1,
          })),
        );
      } catch {}
    })();

    return () => {
      cancelled = true;
    };
  }, [fileUrl, frame]);

  // Тап в режиме книги — показать/скрыть с таймером
  const handleBookTap = useCallback(() => {
    setShowButton((v) => {
      const next = !v;
      clearTimeout(hideTimer.current);
      if (next) startHideTimer();
      return next;
    });
  }, [startHideTimer]);

  // Обновляем currentPage по скроллу (только в режиме scroll)
  const updateCurrentPageFromScroll = useCallback(() => {
    if (viewModeRef.current === "book") return;
    const scope = viewerContainerRef.current;
    if (!scope) return;
    const pages = Array.from(
      scope.querySelectorAll<HTMLElement>("[data-page-number]"),
    );
    if (pages.length === 0) return;
    let activeIndex = 0;
    let minDistance = Number.POSITIVE_INFINITY;
    pages.forEach((page, index) => {
      const distance = Math.abs(page.getBoundingClientRect().top);
      if (distance < minDistance) {
        minDistance = distance;
        activeIndex = index;
      }
    });
    const el = pages[activeIndex];
    if (el) setCurrentPage(parseInt(el.dataset.pageNumber || "1", 10));
  }, []);

  // Прыжок на страницу репризы (работает в обоих режимах)
  const goToReprisePage = useCallback((toPage: number) => {
    if (viewModeRef.current === "book") {
      flipViewerRef.current?.goToPage(toPage);
      return;
    }
    const scope = viewerContainerRef.current;
    if (!scope) return;
    const target = scope.querySelector<HTMLElement>(
      `[data-page-number="${toPage}"]`,
    );
    if (target) {
      const y = target.getBoundingClientRect().top + window.scrollY;
      smoothScrollTo(y);
    }
  }, []);

  /**
   * Средняя кнопка кликера — реприза, если она сейчас есть на странице (см.
   * stackView/[id]/page.tsx — тот же приём). Рефы вместо стейта в
   * зависимостях: событие приходит от глобального слушателя, а не из React,
   * и должно видеть самую свежую страницу без пересоздания подписки
   */
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const songResponseRef = useRef(songResponse);
  songResponseRef.current = songResponse;
  useEffect(() => {
    const handleReprise = () => {
      const reprises = (songResponseRef.current?.doc as any)?.reprises as
        | Array<{ fromPage: number; toPage: number }>
        | undefined;
      const entry = reprises?.find((r) => r.fromPage === currentPageRef.current);
      if (entry) goToReprisePage(entry.toPage);
    };
    window.addEventListener("clicker:reprise", handleReprise);
    return () => window.removeEventListener("clicker:reprise", handleReprise);
  }, [goToReprisePage]);

  // Скролл — показываем кнопки только в режиме пролистывания
  useEffect(() => {
    const onScroll = () => {
      if (viewModeRef.current === "book") return;
      const currentY = window.scrollY;
      if (currentY <= 60) {
        setShowButton(true);
      } else if (currentY < lastScrollY) {
        setShowButton(true);
      } else if (currentY > lastScrollY) {
        setShowButton(false);
      }
      setLastScrollY(currentY);
      updateCurrentPageFromScroll();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [lastScrollY, updateCurrentPageFromScroll]);

  const scrollToPageByStep = useCallback((step: -1 | 1) => {
    if (viewModeRef.current === "book") {
      flipViewerRef.current?.navigateStep(step);
      return;
    }
    const scope = viewerContainerRef.current;
    if (!scope) return;
    const pages = Array.from(
      scope.querySelectorAll<HTMLElement>("[data-page-number]"),
    );
    if (pages.length === 0) return;
    let activeIndex = 0;
    let minDistance = Number.POSITIVE_INFINITY;
    pages.forEach((page, index) => {
      const distance = Math.abs(page.getBoundingClientRect().top);
      if (distance < minDistance) {
        minDistance = distance;
        activeIndex = index;
      }
    });
    const targetIndex = Math.max(
      0,
      Math.min(pages.length - 1, activeIndex + step),
    );
    const targetEl = pages[targetIndex];
    if (targetEl) {
      const y = targetEl.getBoundingClientRect().top + window.scrollY;
      smoothScrollTo(y);
    }
  }, []);

  // Клавиатура
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || target.isContentEditable;
    };
    // Набор клавиш тот же, что в stackView/[id]/page.tsx — пульты шлют кто
    // стрелки, кто пробел, кто Enter, и гадать по одному коду за подход долго
    const isPageDown = (e: KeyboardEvent) =>
      e.key === "PageDown" || e.code === "PageDown" ||
      e.key === "ArrowDown" || e.key === "ArrowRight" ||
      e.key === " " || e.code === "Space" ||
      e.key === "Enter" || e.code === "Enter" ||
      e.key === "MediaTrackNext" || e.key === "AudioVolumeUp";
    const isPageUp = (e: KeyboardEvent) =>
      e.key === "PageUp" || e.code === "PageUp" ||
      e.key === "ArrowUp" || e.key === "ArrowLeft" ||
      e.key === "Backspace" || e.code === "Backspace" ||
      e.key === "MediaTrackPrevious" || e.key === "AudioVolumeDown";
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (isPageDown(e) || isPageUp(e)) e.preventDefault();
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.shiftKey && (e.key === " " || e.code === "Space")) scrollToPageByStep(-1);
      else if (isPageDown(e)) scrollToPageByStep(1);
      else if (isPageUp(e)) scrollToPageByStep(-1);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [scrollToPageByStep]);

  // Кликер
  const { isConnected: clickerConnected } = useClicker(
    useCallback(
      (direction) => {
        if (direction === "down") scrollToPageByStep(1);
        if (direction === "up") scrollToPageByStep(-1);
      },
      [scrollToPageByStep],
    ),
  );

  if (!songResponse?.doc?.file?.filename) return null;

  const reprises = (songResponse.doc as any).reprises as
    | Array<{ fromPage: number; toPage: number }>
    | undefined;
  const activeReprise = reprises?.find((r) => r.fromPage === currentPage);

  const visible = showButton ? "scale-100 opacity-100" : "scale-0 opacity-0";

  return (
    <div>
      {/* Режим книги */}
      {viewMode === "book" && fileUrl && (
        <div className="fixed inset-0 z-20 bg-[#F7F4F1] flex flex-col">
          <div className="flex-1 overflow-hidden">
            <SwipeBookViewer
              ref={flipViewerRef}
              plan={plan}
              height={viewerHeight}
              onTap={handleBookTap}
              onPageChange={setCurrentPage}
            />
          </div>
        </div>
      )}

      {/* Кнопка «наверх» нужна была только в режиме листания:
      {viewMode === "scroll" && <ScrollToTop />} */}

      {!isSinger && (
        <ClickerIndicator isConnected={clickerConnected} hidden={!showButton} />
      )}

      {/* Кнопка репризы — левый нижний угол; у регента поднимается над индикатором кликера.
          Подсветка — кнопка сама чуть дышит масштабом и тенью, и по ней пробегает блик
          (см. тот же приём в stackView/[id]/page.tsx) */}
      {activeReprise && (
        <div className={`fixed left-3 z-50 transition-all duration-200 ${CLICKER_INDICATOR_ENABLED && !isSinger && showButton ? "bottom-14" : "bottom-3"}`}>
          <div className="rounded-full" style={{ animation: "reprise-breathe 2.2s ease-in-out infinite" }}>
            <style jsx>{`
              @keyframes reprise-breathe {
                0%, 100% { transform: scale(1); box-shadow: 0 4px 14px rgba(125,94,66,0.35); }
                50% { transform: scale(1.045); box-shadow: 0 6px 22px rgba(125,94,66,0.55); }
              }
              @keyframes reprise-sweep {
                0% { transform: translateX(-120%) skewX(-20deg); }
                100% { transform: translateX(220%) skewX(-20deg); }
              }
            `}</style>
            <button
              onClick={() => goToReprisePage(activeReprise.toPage)}
              className="relative overflow-hidden flex items-center gap-1.5 bg-[#7D5E42] text-white text-sm font-medium px-4 py-2 rounded-full active:scale-95 transition-transform"
              title={`Реприза: перейти на стр. ${activeReprise.toPage}`}
            >
              <span
                aria-hidden
                className="absolute -inset-y-2 left-0 w-2/5 pointer-events-none"
                style={{
                  animation: "reprise-sweep 2.8s ease-in-out infinite",
                  background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.55), transparent)",
                }}
              />
              <svg className="relative" width="13" height="18" viewBox="0 0 13 18" fill="currentColor">
                <rect x="0" y="0" width="4" height="18" rx="0.5" />
                <rect x="5.5" y="0" width="2" height="18" rx="0.5" />
                <circle cx="10.5" cy="6" r="2" />
                <circle cx="10.5" cy="12" r="2" />
              </svg>
              <span className="relative">стр. {activeReprise.toPage}</span>
            </button>
          </div>
        </div>
      )}

      {/* Кнопка закрытия — справа сверху */}
      <div
        className={`fixed right-3 top-2 z-50 transform-gpu transition-all duration-200 ${visible}`}
      >
        <CloseReadButton />
      </div>

      {/* Переключатель режимов — по центру снизу */}
      <div
        className={`fixed bottom-6 left-0 right-0 z-50 flex justify-center pointer-events-none transition-all duration-200 ${visible}`}
      >
        <div className="flex gap-1 items-center px-1.5 py-1.5 bg-default-100 rounded-xl shadow-md pointer-events-auto">
          {/* Переключатель режимов убран — остался только книжный режим.
              Сохранён на случай возврата:
          <button
            title="Листание"
            onClick={() => setViewMode("scroll")}
            className={`px-5 py-1.5 rounded-lg transition-colors ${
              viewMode === "scroll"
                ? "bg-white text-[#7D5E42] shadow-sm"
                : "text-default-400 hover:text-default-600"
            }`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>
          <button
            title="Книга"
            onClick={() => setViewMode("book")}
            className={`px-5 py-1.5 rounded-lg transition-colors ${
              viewMode === "book"
                ? "bg-white text-[#7D5E42] shadow-sm"
                : "text-default-400 hover:text-default-600"
            }`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
          </button>
          */}
          {viewMode === "book" && (
            <button
              title="На первую страницу"
              onClick={() => flipViewerRef.current?.goToPage(1)}
              className="px-3 py-1.5 rounded-lg transition-colors text-default-400 hover:text-[#7D5E42]"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="11 17 6 12 11 7" />
                <polyline points="18 17 13 12 18 7" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Режим пролистывания убран, разметка сохранена на случай возврата:
      {viewMode === "scroll" && (
        <div ref={viewerContainerRef} className="flex justify-center mb-2">
          <StackViewer
            fileUrl={getUploadPath(songResponse.doc.file.filename)}
          />
        </div>
      )}
      */}
    </div>
  );
}
