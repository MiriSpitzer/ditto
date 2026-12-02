// src/app/dashboard/dossier-list.tsx
// Leest alles uit PostgreSQL bij elke request (connection(): niet vooraf opbouwen bij de build).
// Bovenaan de titel met de sync-knop; daaronder per dossier een inklapbaar vak, standaard dicht,
// met enkel de naam en het aantal voorstellen.

import type { ReactNode } from "react";
import { connection } from "next/server";
import { loadDashboard } from "@/src/lib/dashboard/load";
import { ProposalCard } from "./proposal-card";
import { SyncButton } from "./sync-button";
import { SyncStateProvider } from "./sync-state";

const DATE_TIME = new Intl.DateTimeFormat("nl-BE", {
  timeZone: "Europe/Brussels",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Titel van de pagina, met rechts eventuele acties (de sync-knop). */
export function PageHeading({ actions, children }: { actions?: ReactNode; children?: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-ditto-blue">Afpunten</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-ditto-navy">Afpuntvoorstellen</h1>
        </div>
        {actions}
      </div>
      {children}
    </>
  );
}

export async function DossierList() {
  await connection();
  const data = await loadDashboard();

  return (
    <SyncStateProvider>
      <PageHeading actions={<SyncButton lastSync={data.lastSync ? DATE_TIME.format(data.lastSync) : null} />}>
        <div className="mt-8 space-y-4">
          {data.dossiers.length === 0 && <p className="text-slate-500">Er zijn geen voorstellen.</p>}
          {data.dossiers.map((d) => (
            <details key={d.dossierId} className="group overflow-hidden rounded-xl border border-ditto-line bg-white shadow-sm">
              <summary className="flex cursor-pointer select-none list-none items-center gap-4 px-6 py-4 [&::-webkit-details-marker]:hidden">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-ditto-blue-soft text-sm font-semibold text-ditto-blue">
                  {initials(d.name)}
                </span>
                <span className="text-lg font-semibold text-ditto-navy">{d.name}</span>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-sm text-slate-600">
                  {d.cards.length} {d.cards.length === 1 ? "voorstel" : "voorstellen"}
                </span>
                <svg aria-hidden viewBox="0 0 20 20" fill="currentColor" className="ml-auto h-5 w-5 text-slate-400 transition-transform group-open:rotate-180">
                  <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z" clipRule="evenodd" />
                </svg>
              </summary>
              <div className="space-y-3 border-t border-ditto-line bg-ditto-page/50 p-5">
                {d.cards.map((c) => <ProposalCard key={c.fingerprint} card={c} />)}
              </div>
            </details>
          ))}
        </div>
      </PageHeading>
    </SyncStateProvider>
  );
}

/** "Bakker Aldo" → "BA"; één woord → de eerste twee letters. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w));
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
}
