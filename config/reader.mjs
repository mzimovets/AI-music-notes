import fs from "node:fs";
import { POLYFILL } from "./pdf-worker-prefix.mjs";

// Один ответ со своей парой PDF.js + worker. При прерывании запроса
// не возникает сочетания старого просмотрщика и нового рабочего потока.
export function makeReader() {
  const bundle = name => Buffer.concat([Buffer.from(POLYFILL),
    fs.readFileSync("node_modules/pdfjs-dist/legacy/build/" + name + ".min.mjs")
  ]).toString("base64");
  return fs.readFileSync("config/reader.html", "utf8")
    .replace("__PDF_MODULE__", bundle("pdf"))
    .replace("__PDF_WORKER__", bundle("pdf.worker"));
}
