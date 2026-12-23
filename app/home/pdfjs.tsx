"use client";

import { FirstPage } from "@/lib/song-opening";
import React, { useContext, useLayoutEffect, useEffect, useRef, useState } from "react";
import { getPdfDocument, getPdfDocumentFromData } from "@/lib/pdf-doc-cache";
import { queuePageRender, isBottomDrawn } from "@/lib/pdf-render-queue";
import { watchResume } from "@/lib/measure-on-resume";


interface PdfViewerProps {
  fileUrl: string | File;
  pageNum: number;
  setPdfDoc?: (doc: any) => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
}

export default function Pdfjs({ fileUrl, pageNum, setPdfDoc, onLoadStart, onLoadEnd }: PdfViewerProps) {
  const frame = useContext(FirstPage);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const setPdfDocRef = useRef(setPdfDoc);
  const onLoadStartRef = useRef(onLoadStart);
  const onLoadEndRef = useRef(onLoadEnd);
  const [pdfDoc, setPdfDocState] = useState<any>(frame?.url === fileUrl ? frame.pdf : null);
  const prepared = frame && frame.url === fileUrl && frame.pdf === pdfDoc && pageNum === 1 ? frame.canvas : null;
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!prepared || !canvas) return;
    canvas.width = prepared.width;
    canvas.height = prepared.height;
    canvas.getContext("2d")?.drawImage(prepared, 0, 0);
  }, [prepared]);
  const [scale] = useState(1);
  const [containerWidth, setContainerWidth] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [docFailed, setDocFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPdfDocRef.current = setPdfDoc;
    onLoadStartRef.current = onLoadStart;
    onLoadEndRef.current = onLoadEnd;
  }, [onLoadEnd, onLoadStart, setPdfDoc]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    let isMounted = true;
    setDocFailed(false);

    const loadPdf = async () => {
      try {
        // Документ берётся из общего кэша: один файл разбирается один раз,
        // сколько бы карточек страниц его ни показывали
        const pdf =
          typeof fileUrl === "string"
            ? await getPdfDocument(fileUrl)
            : await getPdfDocumentFromData(
                `file:${fileUrl.name}:${fileUrl.size}:${fileUrl.lastModified}`,
                await fileUrl.arrayBuffer(),
              );

        if (!isMounted) return;

        setPdfDocState(pdf);
        setPdfDocRef.current?.(pdf);
      } catch (err) {
        console.error("Ошибка при загрузке PDF:", err);
        if (isMounted) setDocFailed(true);
      }
    };

    loadPdf();

    return () => {
      isMounted = false;
      // Документ живёт в общем кэше и переиспользуется — не сбрасываем его,
      // иначе возврат к той же песне заставит ждать заново
    };
  }, [fileUrl]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    /**
     * Ширину применяем не сразу, а когда она перестала меняться.
     *
     * При возврате из свёрнутого состояния на iPad подряд может прилететь
     * несколько разных значений: сначала то, что было в момент сворачивания
     * (уменьшенная карточка в переключателе задач), затем настоящее. Без
     * задержки каждое такое значение перерисовывало canvas — на глаз это
     * видно как дёрганье страницы, для нот на пульте недопустимое.
     *
     * Отдельно — та же причина, по которой размер иногда застревал неверным
     * до следующего реального изменения (и чинилось только повторным
     * сворачиванием): ResizeObserver один раз промахивался мимо настоящего
     * значения, и обновить было уже нечем. Слушаем ещё и возврат видимости
     * напрямую через layout — не полагаясь только на ResizeObserver.
     */
    let settleTimer: number | null = null;
    let lastWidth = 0;
    // Применённое значение — отдельно от lastWidth (последнее УВИДЕННОЕ):
    // по нему решаем, растёт ширина или падает
    let applied = 0;
    const commit = (w: number) => {
      if (w <= 0 || Math.abs(w - lastWidth) < 1) return;
      lastWidth = w;
      if (settleTimer) window.clearTimeout(settleTimer);
      /**
       * Уменьшение ждёт дольше, чем увеличение.
       *
       * Подтверждено телеметрией: жест "подсмотреть" Dock/переключатель
       * приложений на iPad на мгновение реально сжимает окно — но
       * visibilitychange при этом не срабатывает, приложение всё это время
       * считается видимым. Провал держался 578мс, чего хватало, чтобы
       * пройти прежний порог в 120мс и попасть на экран. Даём подозрительному
       * уменьшению больше времени на то, чтобы само себя отменить —
       * настоящее изменение (поворот экрана, реальный сплит-вью) от этого
       * не потеряется, просто применится на три четверти секунды позже.
       * Увеличение неопасно показать сразу: мелким от него ничего не станет
       */
      if (!applied) {
        applied = w;
        setContainerWidth(w);
        return;
      }
      const delay = w < applied ? 900 : 120;
      settleTimer = window.setTimeout(() => {
        applied = w;
        setContainerWidth(w);
      }, delay);
    };

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w) commit(w);
    });
    ro.observe(el);

    const remeasure = () => commit(el.getBoundingClientRect().width);
    // Один замер после возврата не гарантирует настоящую раскладку — редко,
    // но промахивается. watchResume повторяет его ещё несколько раз в
    // течение секунды, а не один
    const stopWatching = watchResume(remeasure);

    return () => {
      ro.disconnect();
      if (settleTimer) window.clearTimeout(settleTimer);
      stopWatching();
    };
  }, []);

  useEffect(() => {
    // Ни один выход отсюда не должен оставить скелетон висеть: документ мог не
    // открыться, а контейнер — ещё не измериться. Раньше загрузка снималась
    // только при удачной отрисовке, и страница с непрочитанным файлом
    // оставалась под серым прямоугольником навсегда
    if (!pdfDoc || !canvasRef.current || containerWidth === 0) {
      // Пока документ ещё грузится, скелетон нужен — иначе будет пустая карточка
      if (docFailed) onLoadEndRef.current?.();
      return;
    }

    if (prepared && prepared.width >= Math.floor(containerWidth * Math.min(window.devicePixelRatio || 1, 2))) {
      onLoadEndRef.current?.();
      return;
    }
    let cancelled = false;
    let renderTask: any = null;

    const renderPage = async (num: number, userScale: number) => {
      try {
        setRenderError(null);
        onLoadStartRef.current?.();

        if (num < 1 || num > pdfDoc.numPages) {
          console.warn(`[Pdfjs] pageNum ${num} out of range [1, ${pdfDoc.numPages}] — skipping render`);
          return;
        }

        const page = await pdfDoc.getPage(num);
        const rotation = page.rotate || 0;
        const base = page.getViewport({ scale: 1, rotation });
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const baseScale = (containerWidth / base.width) * userScale;

        if (cancelled || !canvasRef.current) return;
        const canvas = frame ? document.createElement("canvas") : canvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) return;

        canvas.width = Math.floor(containerWidth * outputScale);
        canvas.height = Math.floor(base.height * baseScale * outputScale);
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        context.setTransform(1, 0, 0, 1, 0, 0);
        context.scale(outputScale, outputScale);

        await queuePageRender(`${typeof fileUrl === "string" ? fileUrl : pdfDoc.fingerprints?.[0] ?? "doc"}#${num}`, async () => {
          if (cancelled) return;
          // Заливка белым и проверка нижней строки: страница, нарисованная
          // наполовину, не должна остаться на экране. Подробности — в
          // pdf-render-queue.ts
          for (let attempt = 0; attempt < 3; attempt++) {
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.setTransform(outputScale, 0, 0, outputScale, 0, 0);

            renderTask = page.render({
              canvasContext: context,
              viewport: page.getViewport({ scale: baseScale, rotation }),
            });
            await renderTask.promise;

            if (cancelled || isBottomDrawn(canvas)) break;

            // Список команд рисования, разобранный с обрывом, остаётся в
            // объекте страницы и проигрывается снова при каждой следующей
            // отрисовке — потому обрезанная страница и держалась до перезапуска
            // приложения. cleanup() выбрасывает его, и разбор идёт заново
            try { page.cleanup(); } catch {}
          }
        });
        const visible = canvasRef.current;
        if (cancelled || !visible || visible === canvas) return;
        visible.width = canvas.width;
        visible.height = canvas.height;
        visible.getContext("2d")?.drawImage(canvas, 0, 0);
        canvas.width = canvas.height = 0;
      } catch (err: any) {
        if (!cancelled && err?.name !== "RenderingCancelledException") {
          console.error("Ошибка при рендеринге страницы PDF:", err);
          setRenderError(`${err?.name}: ${err?.message}`);
        }
      } finally {
        if (!cancelled) onLoadEndRef.current?.();
      }
    };

    renderPage(pageNum, scale);

    return () => {
      cancelled = true;
      try { renderTask?.cancel(); } catch {}
    };
  }, [containerWidth, pageNum, pdfDoc, scale, docFailed, prepared, frame]);

  return (
    <div
      ref={containerRef}
      style={{
        borderRadius: "8px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        height: "100%",
        width: "100%",
        boxSizing: "border-box",
        overflow: "hidden",
        position: "relative",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          height: "auto",
          display: "block",
        }}
      />
      {renderError && (
        <div style={{
          position: "absolute", top: 8, left: 8, right: 8,
          background: "rgba(200,0,0,0.85)", color: "#fff",
          borderRadius: 8, padding: "8px 12px", fontSize: 12,
          wordBreak: "break-all", zIndex: 10,
        }}>
          {renderError}
        </div>
      )}
    </div>
  );
}
