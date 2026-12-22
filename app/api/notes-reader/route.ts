import { makeReader } from "@/config/reader.mjs";

// Генерируется один раз при сборке, не содержит пользовательских данных.
export const dynamic = "force-static";
export function GET() {
  return new Response(makeReader(), { headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
  } });
}
