// src/app/site-header.tsx
// Header met het logo van Ditto, gedeeld door de startpagina en het dashboard.
// `right`: optionele inhoud rechts (bv. de status van de verbinding met Adsolut).

import Image from "next/image";
import type { ReactNode } from "react";

export function SiteHeader({ right }: { right?: ReactNode }) {
  return (
    <header className="border-b border-ditto-line bg-white">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-6 sm:px-10">
        <Image src="/Logo.png" alt="Ditto" width={1080} height={368} priority className="h-7 w-auto" />
        <span aria-hidden className="h-4 w-px bg-ditto-line" />
        <span className="text-sm text-slate-500">Calculare</span>
        {right && <div className="ml-auto">{right}</div>}
      </div>
    </header>
  );
}
