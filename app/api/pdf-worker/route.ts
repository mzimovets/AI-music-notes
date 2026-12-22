import { readFile } from "fs/promises";
import path from "path";
import { POLYFILL } from "@/config/pdf-worker-prefix.mjs";

let workerCache: string | null = null;

export async function GET() {
  if (!workerCache) {
    const workerPath = path.resolve(
      "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"
    );
    workerCache = POLYFILL + (await readFile(workerPath, "utf8"));
  }
  return new Response(workerCache, {
    headers: {
      "Content-Type": "application/javascript",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
