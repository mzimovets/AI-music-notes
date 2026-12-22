export const songShells = ["/song-local", "/songRead-local"];
export function songLink(id: string, reading = false) {
  return songShells[reading ? 1 : 0] + "?id=" + encodeURIComponent(id);
}
export function legacySongLink(id: string, reading: boolean) {
  if (!id || id === "." || id === ".." || /[/?#\\]/.test(id)) return null;
  return (reading ? "/songRead/" : "/song/") + encodeURIComponent(id);
}
