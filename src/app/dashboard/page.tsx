// src/app/dashboard/page.tsx
// Minimaal dashboard voor de pilot (stap 5): dossiers → voorstellen → feedback op twijfel.
// Leest uitsluitend uit PostgreSQL. Toegang via basic auth (src/proxy.ts).

import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteHeader } from "../site-header";
import { DossierList, PageHeading } from "./dossier-list";

export const metadata: Metadata = {
  title: "Ditto — afpuntvoorstellen",
  robots: { index: false, follow: false },
};

export default function DashboardPage() {
  return (
    <div className="flex flex-1 flex-col bg-ditto-page font-sans">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl px-6 py-12 sm:px-10">
        <Suspense fallback={<PageHeading><p className="mt-10 text-slate-500">Voorstellen laden…</p></PageHeading>}>
          <DossierList />
        </Suspense>
      </main>
    </div>
  );
}
