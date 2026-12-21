"use client";

import { useEffect, useRef, useState } from "react";
import { addToast, Button, Input, Modal, ModalBody, ModalContent, ModalHeader, Spinner } from "@heroui/react";
import { StackIcon } from "@/components/icons/StackIcon";
import { Pattern } from "@/components/pattern";
import StackAddModal from "@/components/modalAddStack";
import type { ServerSong } from "@/lib/types";
import { recacheStack } from "@/lib/recache";

type Choice = { id: string; name: string; count: number; published: boolean; contains: boolean };
type Target = { stackId: string; allowRepeat?: boolean } | { newName: string };
const endpoint = "/api/stack-song";

// На локальной плате без HTTPS браузер может не предоставлять randomUUID.
function operationId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function AddToStack({ song, onClose }: { song: ServerSong; onClose: () => void }) {
  const [choices, setChoices] = useState<Choice[]>();
  const [filter, setFilter] = useState("");
  const [repeat, setRepeat] = useState<Choice>();
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<string>();
  const [problem, setProblem] = useState("");
  const [reload, setReload] = useState(0);
  const busy = useRef(false);
  const request = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let active = true;
    setChoices(undefined);
    setProblem("");
    setRepeat(undefined);
    setFilter("");
    fetch(endpoint + "?songId=" + encodeURIComponent(song._id), {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.stacks)) {
        if (active) setProblem(result.error || "Не удалось получить список стопок.");
        return;
      }
      if (active) setChoices(result.stacks);
    }).catch(() => {
      if (active) setProblem("Не удалось получить стопки. Проверьте подключение к сайту или плате.");
    }).finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [song._id, reload]);

  async function save(target: Target) {
    if (busy.current) return;
    busy.current = true;
    setPending("stackId" in target ? target.stackId : "create");
    setProblem("");
    try {
      if (!request.current) request.current = operationId();
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(24000),
        body: JSON.stringify({ ...target, songId: song._id, instanceId: request.current }),
      });
      const result = await response.json();
      if (result.duplicate && "stackId" in target) {
        const choice = choices?.find(item => item.id === target.stackId);
        if (choice) setRepeat({ ...choice, name: result.name });
        return;
      }
      if (!response.ok || !result.id) {
        setProblem(result.error || "Не удалось добавить песню.");
        return;
      }
      void recacheStack(result.id);
      addToast({
        title: "newName" in target ? "Стопка создана" : "Песня добавлена",
        description: `«${song.name}» в стопке «${result.name}»`,
        timeout: 3500,
        classNames: { base: "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white",
          title: "text-white font-semibold", description: "text-white" },
      });
      onClose();
    } catch {
      setProblem("Сервер не подтвердил сохранение. Проверьте соединение и повторите попытку.");
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  if (creating) return (
    <StackAddModal isOpen onClose={onClose}
      firstSong={{ name: song.name, onCreate: newName => save({ newName }), error: problem, busy: !!pending }} />
  );

  const visible = choices?.filter(item => item.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <Modal isOpen onClose={onClose} isDismissable={!pending} isKeyboardDismissDisabled={!!pending}
      hideCloseButton={!!pending} placement="center" backdrop="blur" size="md" scrollBehavior="inside">
      <ModalContent className="rounded-3xl border border-white/60 bg-[#FFFDFA] shadow-2xl">
        <div className="pointer-events-none absolute left-2 top-2 opacity-70">
          <Pattern width={68} height={64} />
        </div>
        <ModalHeader className="flex flex-col items-center gap-2 px-7 pt-7 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-gradient-to-br from-[#BD9673] to-[#7D5E42] text-white shadow-md">
            <StackIcon />
          </span>
          <span className="font-header text-[#513927]">{repeat ? "Добавить ещё раз?" : "Добавить в стопку"}</span>
          <span className="input-header text-sm text-[#86674D] break-words max-w-full">«{song.name}»</span>
        </ModalHeader>
        <ModalBody className="input-header gap-3 px-5 pb-6">
          {!choices && !problem && <Spinner label="Получаем стопки…" color="default" className="py-5" />}
          {problem && (
            <div className="rounded-xl bg-[#FBEEE7] p-3 text-center text-sm text-[#8D3927]">
              <p role="alert">{problem}</p>
              <Button variant="light" onPress={() => setReload(n => n + 1)} isDisabled={!!pending}>
                Обновить список
              </Button>
            </div>
          )}
          {repeat ? (
            <>
              <p className="text-center text-sm">В стопке «{repeat.name}» эта песня уже есть.</p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <Button variant="light" isDisabled={!!pending} onPress={() => setRepeat(undefined)}>Назад</Button>
                <Button className="bg-[#805A3A] text-white" isLoading={!!pending}
                  onPress={() => void save({ stackId: repeat.id, allowRepeat: true })}>Добавить ещё раз</Button>
              </div>
            </>
          ) : choices?.length === 0 ? (
            <>
              <p className="text-center text-sm text-[#745F50]">Стопок пока нет. Эта песня станет первой.</p>
              <Button className="h-auto min-h-12 whitespace-normal bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white"
                onPress={() => setCreating(true)}>Создать стопку и добавить песню</Button>
            </>
          ) : choices ? (
            <>
              {choices.length > 6 && <Input type="search" aria-label="Поиск стопки" placeholder="Поиск стопки"
                value={filter} onValueChange={setFilter} isClearable onClear={() => setFilter("")} />}
              <div className="divide-y divide-[#EEE5DB]">
                {visible?.map(item => (
                  <button type="button" key={item.id} disabled={!!pending}
                    onClick={() => item.contains ? setRepeat(item) : void save({ stackId: item.id })}
                    className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-[#F7F1EB] focus-visible:outline-[#996D48]">
                    <span className="flex h-12 w-10 shrink-0 items-center justify-center rounded-lg border-l-4 border-black/10 text-white"
                      style={{ backgroundColor: item.published ? "#778577" : "#B49374" }}>
                      <StackIcon size={20} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words font-medium text-[#493525]">{item.name}</span>
                      <span className="text-xs text-[#806B58]">
                        {item.published ? "Опубликована" : "Черновик"} · Песен {item.count}{item.contains && " · Уже есть"}
                      </span>
                    </span>
                    {pending === item.id ? <Spinner size="sm" color="default" /> : (
                      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#996D48"
                        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
                    )}
                  </button>
                ))}
                {!visible?.length && <p className="py-5 text-center text-sm">Стопок с таким названием нет</p>}
              </div>
            </>
          ) : null}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
