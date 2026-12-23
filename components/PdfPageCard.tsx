"use client";

import { FirstPage } from "@/lib/song-opening";
import { useContext, useEffect, useState } from "react";

import Pdfjs from "@/app/home/pdfjs";
import { Card } from "@heroui/card";
import { Skeleton } from "@heroui/react";
import clsx from "clsx";

interface PdfPageCardProps {
  fileUrl: string | File;
  pageNum: number;
  setPdfDoc?: (doc: any) => void;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  cardClassName?: string;
  skeletonClassName?: string;
}

export const PdfPageCard = ({
  fileUrl,
  pageNum,
  setPdfDoc,
  onLoadStart,
  onLoadEnd,
  cardClassName,
  skeletonClassName,
}: PdfPageCardProps) => {
  const frame = useContext(FirstPage);
  const hasFrame = pageNum === 1 && frame?.url === fileUrl;
  const [isLoading, setIsLoading] = useState(true);
  const [showSkeleton, setShowSkeleton] = useState(false);
  useEffect(() => {
    if (!isLoading) { setShowSkeleton(false); return; }
    const timer = setTimeout(() => setShowSkeleton(true), 220);
    return () => clearTimeout(timer);
  }, [isLoading, fileUrl, pageNum]);

  useEffect(() => {
    setIsLoading(true);
  }, [fileUrl, pageNum]);

  return (
    <Card
      className={clsx(
        "relative flex items-center justify-center p-2 transition-colors duration-200",
        cardClassName,
      )}
    >
      {!hasFrame && isLoading && showSkeleton && (
        <Skeleton
          className={clsx(
            "absolute inset-0 z-10 rounded-xl",
            skeletonClassName,
          )}
        />
      )}
      <Pdfjs
        fileUrl={fileUrl}
        onLoadStart={() => {
          setIsLoading(true);
          onLoadStart?.();
        }}
        onLoadEnd={() => {
          setIsLoading(false);
          onLoadEnd?.();
        }}
        pageNum={pageNum}
        setPdfDoc={setPdfDoc}
      />
    </Card>
  );
};
