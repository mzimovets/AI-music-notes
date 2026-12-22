"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from "@heroui/react";
import { SearchIcon } from "@/components/icons";
import AddSongStackIcon from "@/app/stack/[id]/components/icons/AddSongStackIcon";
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

export type AddedSong = { id: string; published: boolean; isReserve: boolean; name: string; stack: string; created: boolean };

export function AddToStack({ song, onClose, onAdded }: {
  song: ServerSong;
  onClose: () => void;
  onAdded: (value: AddedSong) => void;
}) {
  const [isReserve, setReserve] = useState(false);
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
        body: JSON.stringify({ ...target, isReserve, songId: song._id, instanceId: request.current }),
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
      if (!!result.isReserve !== isReserve) {
        setProblem("Версия сервера изменилась. Проверьте раздел в стопке и обновите приложение.");
        return;
      }
      void recacheStack(result.id);
      onAdded({ id: result.id, published: !!result.published, isReserve, name: song.name, stack: result.name, created: "newName" in target });
      onClose();
    } catch {
      setProblem("Сервер не подтвердил сохранение. Проверьте соединение и повторите попытку.");
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  const destination = (
    <div role="group" aria-label="Куда добавить песню"
      className="input-header grid w-full grid-cols-2 gap-1 rounded-full bg-[#F0E7DE] p-1 text-sm">
      {["Основной список", "Резерв"].map((label, index) => {
        const selected = isReserve === (index === 1);
        return (
          <button type="button" key={label} aria-pressed={selected} disabled={!!pending}
            className={`min-h-10 rounded-full px-1 text-[13px] font-medium transition-colors sm:text-sm ${selected
              ? "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-sm"
              : "text-[#795A40] hover:bg-white/50"}`}
            onClick={() => setReserve(index === 1)}>{label}</button>
        );
      })}
    </div>
  );

  if (creating) return (
    <StackAddModal isOpen onClose={() => {
      if (busy.current) return;
      setProblem("");
      setCreating(false);
    }}
      firstSong={{ name: song.name, destination, onCreate: newName => save({ newName }), error: problem, busy: !!pending }} />
  );

  const visible = choices?.filter(item => item.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <Modal isOpen onClose={onClose} isDismissable={!pending} isKeyboardDismissDisabled={!!pending}
      hideCloseButton={!!pending} placement="center" backdrop="blur" size="md" scrollBehavior="inside">
      <ModalContent className="rounded-2xl border border-white/40 bg-white/90 backdrop-blur-xl shadow-2xl">
        <div className="pointer-events-none absolute left-2 top-2 opacity-70">
          <Pattern width={68} height={64} />
        </div>
        <ModalHeader className="flex flex-col items-center gap-2 px-7 pt-7 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-gradient-to-br from-[#BD9673] to-[#7D5E42] text-white shadow-md">
            <StackIcon />
          </span>
          <span className="font-header">{repeat ? "Добавить ещё раз?" : "Добавить в стопку"}</span>
          <span className="input-header text-sm text-default-500 break-words max-w-full">«{song.name}»</span>
          {choices && destination}
        </ModalHeader>
        <ModalBody className="input-header gap-3 px-5 pb-4">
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
                <Button radius="full" className="bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-md" isLoading={!!pending}
                  onPress={() => void save({ stackId: repeat.id, allowRepeat: true })}>Добавить ещё раз</Button>
              </div>
            </>
          ) : choices?.length === 0 ? (
            <p className="text-center text-sm text-default-500">Стопок пока нет. Эта песня станет первой.</p>
          ) : choices ? (
            <>
              {choices.length > 6 && <Input type="search" aria-label="Поиск стопки" placeholder="Поиск стопки"
                value={filter} onValueChange={setFilter} isClearable onClear={() => setFilter("")}
                startContent={<SearchIcon className="text-default-400 mr-2" />}
                classNames={{ inputWrapper: "bg-[#FFFAF5] shadow-sm", clearButton: "text-[#BD9673]" }} />}
              <div className="flex flex-col gap-2">
                {visible?.map(item => (
                  <Button key={item.id} isDisabled={!!pending} radius="lg" variant="bordered"
                    onPress={() => item.contains ? setRepeat(item) : void save({ stackId: item.id })}
                    className="h-auto min-h-16 w-full justify-start gap-3 whitespace-normal border border-default-200 bg-white px-3 py-2 text-left shadow-sm data-[hover=true]:border-[#BD9673] data-[hover=true]:bg-[#FFFAF5]">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-sm">
                      <StackIcon size={21} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words card-header text-base">{item.name}</span>
                      <span className="text-xs text-default-500">
                        {item.published ? "Опубликована" : "Черновик"} · Песен {item.count}{item.contains && " · Уже есть"}
                      </span>
                    </span>
                    {pending === item.id ? <Spinner size="sm" color="default" /> : (
                      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#996D48"
                        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
                    )}
                  </Button>
                ))}
                {!visible?.length && <p className="py-5 text-center text-sm">Стопок с таким названием нет</p>}
              </div>
            </>
          ) : null}
        </ModalBody>
        {choices && !repeat && (
          <ModalFooter className="input-header justify-center px-5 pb-5 pt-1">
            <Button radius="full" isDisabled={!!pending}
              className="h-auto min-h-12 w-full whitespace-normal bg-gradient-to-r from-[#BD9673] to-[#7D5E42] py-2 text-white shadow-md"
              startContent={<AddSongStackIcon className="size-5 shrink-0" />}
              onPress={() => { setProblem(""); setCreating(true); }}>
              {choices.length ? "Создать новую стопку" : "Создать стопку и добавить песню"}
            </Button>
          </ModalFooter>
        )}
      </ModalContent>
    </Modal>
  );
}
