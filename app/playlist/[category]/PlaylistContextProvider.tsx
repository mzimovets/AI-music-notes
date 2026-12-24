"use client";
import { useCategoryView } from "./components/useCategoryView";
import { categoryRows } from "@/lib/library-cache";
import { useParams } from "next/navigation";
import { ServerSong } from "@/lib/types";
import {
  createContext,
  Dispatch,
  SetStateAction,
  useContext,
  useState, useLayoutEffect,
} from "react";

export const PlaylistContext = createContext<{
  songsResponse: { status: string; docs: ServerSong[] };
  view: ReturnType<typeof useCategoryView>;
  searchValue: string;
  setSearchValue: Dispatch<SetStateAction<string>>;
} | null>(null);

export function PlaylistContextProvider({
  children,
  songsResponse,
}: {
  children: React.ReactNode;
  songsResponse: { status: string; docs: ServerSong[] };
}) {
  const view = useCategoryView();
  const { category } = useParams<{ category: string }>();
  const [saved, setSaved] = useState<ServerSong[] | null>(null);
  useLayoutEffect(() => {
    const refresh = () => setSaved(categoryRows(category) as ServerSong[] | null);
    refresh();
    window.addEventListener("library-lists", refresh);
    return () => window.removeEventListener("library-lists", refresh);
  }, [category, songsResponse]);
  const [searchValue, setSearchValue] = useState("");
  return (
    <PlaylistContext.Provider
      value={{ songsResponse: saved ? { status: "ok", docs: saved } : songsResponse, searchValue, setSearchValue, view }}
    >
      {children}
    </PlaylistContext.Provider>
  );
}

export function usePlaylistContext() {
  const context = useContext(PlaylistContext);
  if (!context) {
    throw new Error("component must be in SongsLibraryContext");
  }
  return context;
}
