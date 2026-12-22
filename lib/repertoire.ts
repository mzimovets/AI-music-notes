import type { ServerSong } from "./types";
import type { SongCategory } from "./categories-store";

export const creditTags = ["Музыка", "Слова", "Аранжировка"] as const;
type Credits = Pick<ServerSong, "author" | "authorLyrics" | "authorArrange">;

export function songCredits(song: Credits, selected: readonly string[]) {
  const music = selected.includes("Музыка") && song.author;
  const lyrics = selected.includes("Слова") && song.authorLyrics;
  const arrange = selected.includes("Аранжировка") && song.authorArrange;
  const lines: string[] = [];
  if (music && lyrics && music === lyrics) {
    lines.push(`сл. и муз. ${music}`);
  } else {
    if (music) lines.push(`муз. ${music}`);
    if (lyrics) lines.push(`сл. ${lyrics}`);
  }
  if (arrange) lines.push(`аранж. ${arrange}`);
  return lines;
}

export function groupRepertoire(songs: ServerSong[], categories: SongCategory[]) {
  const groups = new Map(categories.map(c => [c.key, { name: c.name, songs: [] as ServerSong[] }]));
  const other = { name: "Без категории", songs: [] as ServerSong[] };
  for (const song of songs) {
    (groups.get(song.category ?? "") ?? other).songs.push(song);
  }
  const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
  const result = [...Array.from(groups.values()), other].filter(group => group.songs.length);
  for (const group of result) group.songs.sort((a, b) => collator.compare(a.name, b.name));
  return result;
}

export function repertoireText(groups: ReturnType<typeof groupRepertoire>, selected: readonly string[]) {
  return groups.map(group => [
    group.name,
    ...group.songs.map((song, i) => [
      `${i + 1}. ${song.name}`,
      ...songCredits(song, selected).map(line => "   " + line),
    ].join("\n")),
  ].join("\n")).join("\n\n");
}
