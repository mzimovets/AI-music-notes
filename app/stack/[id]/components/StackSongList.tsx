"use client";

import { useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useSession } from "next-auth/react";
import { ScrollShadow } from "@heroui/react";
import {
  closestCenter, DndContext, MouseSensor, TouchSensor, useSensor, useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis, restrictToWindowEdges } from "@dnd-kit/modifiers";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { SortableSong } from "./SortableSong";

type Entry = { _id: string; instanceId: string; isReserve?: boolean };
type Props = {
  songs: Entry[];
  setSongs: Dispatch<SetStateAction<Entry[]>>;
  setProgramSelected: Dispatch<SetStateAction<string[]>>;
  onPreview: (song: any) => void;
  onNavigate: (anchor: string, page?: number) => void;
  mealStart?: ReactNode;
  mealEnd?: ReactNode;
  mainPages?: number[];
  reservePages?: number[];
  isActiveRow?: (kind: string, index: number) => boolean;
};

// Единственная граница двух разделов. Это элемент сортировки, но не песня:
// он сдвигается с соседними строками и никогда не попадает в базу или сокет.
const DIVIDER = "stack:reserve-divider";

function Title({ children, onClick }: { children: string; onClick?: () => void }) {
  return (
    <div className="flex items-center py-3 select-none">
      <div className="flex-1 h-px bg-gradient-to-l from-[#7D5E42]/50 to-transparent" />
      <button type="button" disabled={!onClick} onClick={onClick}
        className="enabled:cursor-pointer px-3 py-1 text-xs lg:text-sm input-header uppercase tracking-wider font-bold text-[#7D5E42] bg-white/20 rounded-md">
        {children}
      </button>
      <div className="flex-1 h-px bg-gradient-to-r from-[#7D5E42]/50 to-transparent" />
    </div>
  );
}

function ReserveDivider({ children, empty, onNavigate }: {
  children?: ReactNode;
  empty: boolean;
  onNavigate: Props["onNavigate"];
}) {
  const { setNodeRef, transform, transition, isOver, active } = useSortable({
    id: DIVIDER, disabled: { draggable: true },
  });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}>
      {children}
      <div className={isOver ? "rounded-xl bg-[#BD9673]/15" : ""}
        style={{ scrollSnapAlign: "start", scrollSnapStop: "always" }}>
        <Title onClick={empty ? undefined : () => onNavigate("reserve")}>Резерв</Title>
        {empty && (
          <div className={`input-header rounded-xl border border-dashed py-3 text-center text-sm transition-colors
            ${active ? "border-[#BD9673] bg-[#FFFAF5] text-[#7D5E42]" : "border-default-300 text-default-500"}`}>
            {isOver ? "Отпустите, чтобы добавить в резерв" : "Перетащите сюда песню"}
          </div>
        )}
      </div>
    </div>
  );
}

export function StackSongList({
  songs, setSongs, setProgramSelected, onPreview, onNavigate, mealStart, mealEnd,
  mainPages, reservePages, isActiveRow,
}: Props) {
  const { data: session } = useSession();
  const canEdit = (session?.user as { role?: string })?.role === "регент";
  const [dragging, setDragging] = useState(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  );
  const rows = useMemo(() => {
    const main = songs.filter(s => !s.isReserve);
    const reserve = songs.filter(s => s.isReserve);
    return [...main, DIVIDER, ...reserve] as (Entry | typeof DIVIDER)[];
  }, [songs]);
  const ids = useMemo(() => rows.map(row => row === DIVIDER ? row : row.instanceId), [rows]);
  const split = ids.indexOf(DIVIDER);
  const emptyReserve = split === rows.length - 1;

  function finish({ active, over }: DragEndEvent) {
    setDragging(false);
    if (!canEdit || !over || active.id === over.id || active.id === DIVIDER) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;

    // Пока палец движется, dnd-kit только анимирует перестановку. Меняем
    // настоящую программу ровно один раз после отпускания, включая флаг резерва.
    const moved = arrayMove(rows, from, to);
    const boundary = moved.indexOf(DIVIDER);
    const next: Entry[] = [];
    moved.forEach((row, i) => {
      if (row === DIVIDER) return;
      next.push(row.instanceId === active.id ? { ...row, isReserve: i > boundary } : row);
    });
    setSongs(next);
    if (split === boundary) return;
    const hasReserve = boundary < next.length;
    setProgramSelected(prev => {
      if (hasReserve && (prev.includes("reserved") || prev.includes("Резерв"))) return prev;
      const flags = prev.filter(s => s !== "reserved" && s !== "Резерв");
      return hasReserve ? [...flags, "reserved"] : flags;
    });
  }

  return (
    <div className="flex-1 relative min-h-0 mt-2">
      <ScrollShadow hideScrollBar className="absolute inset-0 px-1" size={40}
        style={{ scrollSnapType: dragging ? "none" : "y proximity", scrollPaddingTop: 8 }}>
        <Title onClick={() => onNavigate("program")}>Программа</Title>
        {mealStart}
        {canEdit && split === 0 && (
          <div className="input-header rounded-xl border border-dashed border-default-300 py-3 text-center text-sm text-default-500">
            Перетащите песню из резерва
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis, restrictToWindowEdges]}
          onDragStart={() => setDragging(true)} onDragCancel={() => setDragging(false)} onDragEnd={finish}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <div className="flex flex-col pb-4">
              {rows.map((row, position) => {
                if (row === DIVIDER) {
                  return canEdit || !emptyReserve ? (
                    <ReserveDivider key={DIVIDER} empty={emptyReserve} onNavigate={onNavigate}>
                      {mealEnd}
                    </ReserveDivider>
                  ) : <div key={DIVIDER}>{mealEnd}</div>;
                }
                const reserve = position > split;
                const index = reserve ? position - split - 1 : position;
                return (
                  <SortableSong key={row.instanceId} song={row} index={index} onPreview={onPreview}
                    isActive={isActiveRow?.(reserve ? "reserve" : "main", index)}
                    onClick={() => onNavigate(
                      `${row._id}_${index}${reserve ? "_reserved" : ""}`,
                      (reserve ? reservePages : mainPages)?.[index],
                    )}
                    onRemove={id => setSongs(prev => prev.filter(s => s.instanceId !== id))} />
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      </ScrollShadow>
    </div>
  );
}
