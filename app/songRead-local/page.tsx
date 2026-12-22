import { Suspense } from "react";
import { LocalSong } from "../song-local/LocalSong";
import SongReadPage from "../songRead/[id]/page";

export default function LocalReadPage() {
  return <Suspense fallback={null}><LocalSong reading><div><SongReadPage /></div></LocalSong></Suspense>;
}
