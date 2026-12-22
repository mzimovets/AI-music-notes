import { getToken } from "next-auth/jwt";
import { NextRequest, NextResponse } from "next/server";
import { getBackendBaseUrl } from "@/lib/client-url";
import type { ServerSong } from "@/lib/types";

export const dynamic = "force-dynamic";

type Entry = ServerSong & { instanceId: string; isReserve: boolean };
type Program = {
  _id: string;
  docType: "stack";
  name: string;
  updatedAt?: number;
  isPublished?: boolean;
  songs?: Entry[];
};

function reply(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function isRegent(req: NextRequest) {
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  return token?.role === "регент";
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 160 &&
    id !== "." && id !== ".." && !/[/?#\\\s]/.test(id);
}

async function backend(path: string, init?: RequestInit) {
  return fetch(getBackendBaseUrl() + path, {
    ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
  });
}

async function read(path: string) {
  const response = await backend(path);
  if (!response.ok) throw Error("Сервер не вернул данные");
  const body = await response.json();
  if (body?.status !== "ok") throw Error("Некорректный ответ сервера");
  return body;
}

const denied = () => reply({ error: "Добавлять песни может только регент." }, 403);
const unavailable = () => reply({ error: "Нет ответа от сервера. Проверьте соединение и повторите." }, 503);

export async function GET(req: NextRequest) {
  if (!await isRegent(req)) return denied();
  const songId = req.nextUrl.searchParams.get("songId");
  if (!validId(songId)) return reply({ error: "Не выбрана песня." }, 400);
  try {
    const { docs } = await read("/stacks");
    if (!Array.isArray(docs)) return unavailable();
    const stacks = docs.map((stack: Program) => ({
      id: stack._id, name: stack.name || "Без названия", published: !!stack.isPublished,
      count: stack.songs?.length ?? 0, contains: !!stack.songs?.some(s => s._id === songId),
    })).sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }));
    return reply({ stacks });
  } catch { return unavailable(); }
}

export async function POST(req: NextRequest) {
  if (!await isRegent(req)) return denied();
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      req.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Недопустимый запрос." }, 403);
  const input = await req.json().catch(() => null);
  const { songId, instanceId, stackId, newName, allowRepeat, isReserve = false } = input ?? {};
  const create = newName !== undefined;
  const name = typeof newName === "string" ? newName.trim() : "";
  if (typeof isReserve !== "boolean" || !validId(songId) || typeof instanceId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(instanceId) ||
      (create ? !name || name.length > 120 || stackId !== undefined : !validId(stackId))) {
    return reply({ error: "Проверьте название и выбранную песню." }, 400);
  }

  // Повтор после обрыва использует тот же идентификатор и для новой стопки.
  const id = create ? instanceId : stackId;
  const path = "/stack/" + encodeURIComponent(id);
  try {
    const [existing, currentSong] = await Promise.all([
      read(path), read("/song/" + encodeURIComponent(songId)),
    ]);
    const stack: Program | null = existing.doc;
    const song: ServerSong | null = currentSong.doc;
    if (!song || song.docType !== "song" || song._id !== songId)
      return reply({ error: "Песня больше не доступна." }, 404);
    if (!create && (!stack || stack._id !== id || stack.docType !== "stack"))
      return reply({ error: "Стопка больше не доступна. Обновите список." }, 404);
    const entries = stack?.songs ?? [];
    const result = { id, published: !!stack?.isPublished, name: stack?.name || name || "Без названия" };
    const saved = entries.find(e => e.instanceId === instanceId);
    if (saved) {
      if (saved._id !== songId || !!saved.isReserve !== isReserve || (create && stack?.name !== name))
        return reply({ error: "Предыдущая операция уже сохранена. Проверьте состав стопки." }, 409);
      return reply({ ...result, isReserve });
    }
    if (create && stack) return reply({ error: "Стопка уже создана. Обновите список." }, 409);
    if (entries.some(e => e._id === songId) && allowRepeat !== true)
      return reply({ duplicate: true, name: result.name }, 409);

    // Карточку берём из текущей библиотеки, а не из кэша планшета.
    // Записываем только состав. Обложка, публикация и настройки остаются прежними.
    const songs = entries.slice();
    const boundary = songs.findIndex(entry => entry.isReserve);
    const at = isReserve || boundary < 0 ? songs.length : boundary;
    songs.splice(at, 0, { ...song, instanceId, isReserve });
    const body = create
      ? { docType: "stack", name, songs, isPublished: false, programSelected: isReserve ? ["reserved"] : [] }
      : { songs };
    const response = await backend(create ? path : path + "/update", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(!create && { "If-Match": `"${stack?.updatedAt ?? "initial"}"` }),
      },
      body: JSON.stringify(body),
    });
    if (response.status === 409 || response.status === 404)
      return reply({ error: "Стопка изменилась. Обновите список и выберите её ещё раз." }, 409);
    if (!response.ok || (await response.json()).status !== "ok")
      return reply({ error: "Не удалось сохранить песню. Повторите попытку." }, 502);
    return reply({ ...result, isReserve });
  } catch { return unavailable(); }
}
