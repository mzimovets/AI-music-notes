"use client";

import { Button } from "@heroui/react";
import type { CategoryView } from "./useCategoryView";

const choices = [
  { id: "pages", label: "По страницам", path: "M5 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM21 7v10M7 9h6M7 13h5" },
  { id: "list", label: "Списком", path: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1" },
] as const;

export function CategoryViewSwitch({ mode, select, loading }: {
  mode: CategoryView;
  select: (next: CategoryView) => void;
  loading: boolean;
}) {
  return (
    <div role="group" aria-label="Вид списка песен"
      className="inline-flex shrink-0 gap-1 rounded-full bg-default-100 p-1 input-header">
      {choices.map(({ id, label, path }) => (
        <Button key={id} disableRipple radius="full" variant="light" aria-pressed={mode === id} aria-label={label} title={label}
          isDisabled={loading} onPress={() => select(id)}
          className={`h-10 min-w-10 gap-2 px-2 xl:px-4 text-sm
            motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-[#996D48]
            ${mode === id ? "bg-gradient-to-r from-[#BD9673] to-[#7D5E42] text-white shadow-md" : "text-default-500 hover:text-[#7D5E42]"}`}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={path} />
          </svg>
          <span className="hidden xl:inline">{label}</span>
        </Button>
      ))}
    </div>
  );
}
