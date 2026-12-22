import { SongCard } from "./SongCard";
import { notFound } from "next/navigation";
import { getSongById } from "@/lib/utils";
import { SongContextProvider } from "./SongContextProvider";

export default async function PricingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const song = await getSongById(id);

  // На удалённую партитуру бэкенд отвечает {status:"ok", doc:null}, а не
  // 404 — без проверки song.doc.name ниже падал во весь экран "Something
  // went wrong": ссылка на неё живёт дольше самой записи (протухший кеш
  // поиска, старая вкладка, избранное) и рано или поздно по ней кликают
  if (!song?.doc) notFound();

  return (
    <SongContextProvider songResponse={song}>
      <SongCard />
    </SongContextProvider>
  );
}
