"use client";
import React, { useState, useEffect } from "react";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Input,
  addToast,
} from "@heroui/react";
import { Pattern } from "@/components/pattern";
import { useRouter } from "next/navigation";
import { saveStack } from "@/actions/actions";
import { StackIcon } from "./icons/StackIcon";
import { enqueue } from "@/lib/offline-queue";
import { isBackendReachable } from "@/lib/backend-reachable";

interface StackAddModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm?: (stackName: string) => void;
  firstSong?: {
    name: string;
    destination?: React.ReactNode;
    onCreate: (name: string) => Promise<void>;
    busy: boolean;
    error: string;
  };
}

const StackAddModal: React.FC<StackAddModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  firstSong,
}) => {
  const [stackName, setStackName] = useState("");
  const [validationError, setValidationError] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const router = useRouter();

  useEffect(() => {
    if (!isOpen && !isSaved) {
      setStackName("");
      setValidationError(false);
    }
    if (!isOpen) setIsSaved(false);
  }, [isOpen, isSaved]);

  const handleSave = async () => {
    if (!stackName.trim()) {
      setValidationError(true);
      return;
    }

    if (firstSong) {
      // Создать сразу с песней. При ошибке оставляем название и окно открытыми.
      if (!firstSong.busy) await firstSong.onCreate(stackName.trim());
      return;
    }

    const id = Math.random().toString();
    setIsSaved(true);

    if (!navigator.onLine) {
      // Новая стопка офлайн — страница не закэширована, идём на главную
      enqueue({ type: "stack.create", id, name: stackName });
      addToast({
        title: <span className="font-bold text-white">Сохранено офлайн</span>,
        description: (
          <span className="text-white">
            «{stackName}» добавится на сервер при восстановлении соединения
          </span>
        ),
        timeout: 4000,
        classNames: { base: "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white" },
      });
      onConfirm?.(stackName);
      onClose();
      router.push("/");
      return;
    }

    try {
      await saveStack(stackName, id, window.location.pathname);
      onConfirm?.(stackName);
      router.push(`/stack/${id}`);
    } catch (e) {
      // Отличаем обрыв связи от ошибки сервера: иначе человек видит обещание
      // отправить позже, хотя запись просто не прошла
      if (await isBackendReachable()) {
        console.error("[Stack] Сервер ответил ошибкой:", e);
        setIsSaved(false);
        addToast({
          title: <span className="font-bold text-white">Не удалось создать</span>,
          description: (
            <span className="text-white">
              Сервер доступен, но программа не создалась. Обновите страницу и
              попробуйте ещё раз
            </span>
          ),
          timeout: 6000,
          classNames: { base: "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white" },
        });
        return;
      }

      console.warn("[Stack] Связи нет, сохраняем офлайн:", e);
      enqueue({ type: "stack.create", id, name: stackName });
      onConfirm?.(stackName);
      router.push("/");
    }
    onClose();
  };

  return (
    <Modal
      isDismissable={false}
      isKeyboardDismissDisabled={firstSong?.busy}
      hideCloseButton={firstSong?.busy}
      size="lg"
      isOpen={isOpen}
      backdrop="blur"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      classNames={{
        wrapper: "flex items-center justify-center",
        base: "shadow-[0_20px_60px_rgba(0,0,0,0.25)] rounded-2xl",
      }}
    >
      <ModalContent className="px-3 py-7 sm:p-10 bg-white/90 backdrop-blur-xl border border-white/40 rounded-2xl">
        <div className="absolute top-0 left-0 pt-2 pl-2 z-0 pointer-events-none">
          <Pattern width={86} height={80} className="opacity-80" />
        </div>

        <ModalHeader className="pt-0 w-full flex flex-col items-center text-center gap-4 justify-center font-header text-lg font-bold">
          <div className="w-16 h-16 rounded-full bg-gradient-to-br from-[#BD9673] to-[#7D5E42] flex items-center justify-center shadow-lg">
            <StackIcon className="w-7 h-7 text-white" />
          </div>
          Создать новую программу
        </ModalHeader>
        <ModalBody>
          {firstSong && <p className="text-center input-header text-sm text-[#7D5E42] break-words">
            Первая песня — «{firstSong.name}»
          </p>}
          {firstSong?.destination}
          <Input
            type="text"
            value={stackName}
            maxLength={firstSong ? 120 : undefined}
            isDisabled={firstSong?.busy}
            onKeyDown={event => {
              if (firstSong && event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void handleSave();
              }
            }}
            onChange={(e) => {
              setStackName(e.target.value);
              if (validationError) setValidationError(false);
            }}
            placeholder="Введите название программы"
            label="Название программы"
            labelPlacement="outside"
            isRequired
            isInvalid={validationError}
            errorMessage={validationError ? "Введите название!" : ""}
            className="w-full input-header"
          />
          {firstSong?.error && <p role="alert" className="text-sm text-red-700">{firstSong.error}</p>}
        </ModalBody>
        <ModalFooter className="flex flex-wrap justify-center gap-2 mt-4">
          <Button
            type="submit"
            isDisabled={firstSong?.busy}
            onPress={onClose}
            className="input-header bg-white/70 "
          >
            Отмена
          </Button>
          <Button
            type="submit"
            className="bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-lg input-header"
            isLoading={firstSong?.busy}
            onPress={handleSave}
          >
            {firstSong ? "Создать и добавить" : "Создать"}
          </Button>
        </ModalFooter>
        <div className="pointer-events-none absolute bottom-3 right-2 z-50">
          <Pattern
            width={86}
            height={76}
            className="scale-y-[-1] scale-x-[-1] opacity-80"
          />
        </div>
      </ModalContent>
    </Modal>
  );
};

export default StackAddModal;
