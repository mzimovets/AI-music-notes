// app/components/NavbarWrapper.tsx
"use client";

import { NavbarNoteLib } from "@/components/navbar"; // твой существующий Navbar
import { usePathname } from "next/navigation";

export function NavbarWrapper() {
  const pathname = usePathname();
  if (
    pathname.startsWith("/stackView") ||
    pathname.startsWith("/authPage") ||
    pathname.startsWith("/songRead")
  )
    return null; // скрываем на /stackView
  return <NavbarNoteLib inStack={pathname.startsWith("/stack")} />;
}
