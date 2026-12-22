"use client";
import React from "react";
import { Monogram } from "@/components/monogram";
import { InfoCard } from "./components/InfoCard";
import { NavBackButton } from "./components/NavBackButton";
import { SongActionsSticker } from "./components/SongActionsSticker";
import { DocViewerSection } from "./components/DocViewerSection";
import { useSongContext } from "./SongContextProvider";
import { getUploadPath } from "@/lib/client-url";

export function SongCard() {
  const { songResponse: song } = useSongContext();
  const id = song.doc._id;
  return (
    <>
      <NavBackButton />
      <div className="w-full">
        <div>
          <p className="flex flex-col text-center justify-center font-header gap-4">
            {song.doc.name}
          </p>
          <p className="font-pheader text-center">{song.doc.author}</p>
          {song.doc.file?.filename && (
            <DocViewerSection
              fileUrl={getUploadPath(song.doc.file.filename)}
              songId={id}
            >
              <SongActionsSticker />
            </DocViewerSection>
          )}
        </div>
        <div className="pt-4 flex justify-center">
          <div className="w-full">
            <InfoCard />
          </div>
        </div>
        <div className="flex justify-center">
          <Monogram className="mt-10 h-7" />
        </div>
      </div>
    </>
  );
}
