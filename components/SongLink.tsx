"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { songLink } from "@/lib/song-shell";
import { openSong } from "@/lib/song-opening";
import type { ReactNode } from "react";

export function SongLink({ id, children, className }: { id: string; children: ReactNode; className: string }) {
  const router = useRouter();
  return <Link href={songLink(id)} prefetch={false} className={className}
    onNavigate={event => {
      event.preventDefault();
      void openSong(router, id);
    }}>{children}</Link>;
}
