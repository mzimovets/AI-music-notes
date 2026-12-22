import { NextRequest, NextResponse } from "next/server";

// Совместимость с ранее установленными клиентами. Этот URL больше не выдаёт
// сессию. При переходе на главную middleware платы проверяет обычную cookie
// NextAuth и при необходимости открывает форму входа.
export function GET(req: NextRequest) {
  if (process.env.IS_LOCAL_SERVER !== "true") {
    return NextResponse.json({ error: "Not available" }, { status: 403 });
  }
  return NextResponse.redirect(new URL("/", req.url), {
    status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
