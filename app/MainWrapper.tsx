"use client";

import { useLayoutEffect, useRef } from "react";
import { usePathname } from "next/navigation";

export function MainWrapper({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const previous = useRef("");
  useLayoutEffect(() => {
    // При возврате из карточки сохраняем восстановленное место в списке.
    if (pathname.startsWith("/playlist/") && !/^\/song(?:-local|\/)/.test(previous.current)) {
      window.scrollTo({top: 0, left: 0, behavior: "instant"});
    }
    previous.current = pathname;
  }, [pathname]);
  const isStackView = pathname.startsWith("/stackView");
  const isSongRead = pathname.startsWith("/songRead");
  const isAuthPage = pathname.startsWith("/authPage");
  const isSongPage = pathname.startsWith("/song/") || pathname === "/song-local";
  const isStackPage = pathname.startsWith("/stack/");

  return (
    <>
      <main
        className={
          isStackView || isSongRead || isAuthPage
            ? "flex-grow"
            : isSongPage
              ? "md:w-[85%] xl:w-[65%] md:mx-auto max-w-[1200px] pt-4 px-6 flex-grow"
              : isStackPage
                ? "md:w-[85%] xl:w-[70%] md:mx-auto max-w-[1400px] pt-4 px-6 flex-grow"
                : "md:container md:w-[85%] lg:w-[80%] md:mx-auto max-w-[1600px] pt-4 px-6 flex-grow"
        }
      >
        {children}
      </main>
      {!isSongRead && (
        <footer className="w-full flex items-center justify-center py-3"></footer>
      )}
    </>
  );
}
