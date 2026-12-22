import { Suspense } from "react";
import { LocalSong } from "./LocalSong";
import { SongCard } from "../song/[id]/SongCard";

export default function LocalCardPage() {
  return <Suspense fallback={null}><LocalSong>
    <section className="flex flex-col gap-4 w-full"><SongCard /></section>
  </LocalSong></Suspense>;
}
