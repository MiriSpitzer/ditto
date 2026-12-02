// src/app/dashboard/proposal-card.tsx
// Eén vak, rustig opgebouwd met witruimte in plaats van kaders:
//   naam + labels (soort voorstel klein rechts)
//   wat ↔ wat (twee kolommen)
//   reden (gewone tekst onder een dunne lijn), en bij twijfel ✓/✗

import type { Entry, ReasonChip } from "@/src/lib/dashboard/describe";
import type { CardWithFeedback } from "@/src/lib/dashboard/load";
import type { Badge } from "@/src/lib/matching/labels";
import { FeedbackButtons } from "./feedback-buttons";

export function ProposalCard({ card }: { card: CardWithFeedback }) {
  return (
    <article className="rounded-xl border border-ditto-line bg-white px-6 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {card.party && <span className="text-base font-semibold text-ditto-navy">{card.party}</span>}
        {card.badges.map((b) => <BadgeLabel key={b} badge={b} />)}
        <span className="ml-auto text-sm text-slate-400">{card.label}</span>
      </div>

      <div className="mt-3 grid items-start gap-y-3 sm:grid-cols-[1fr_3rem_1fr] sm:gap-x-6">
        <Side entries={card.left} />
        <span aria-hidden className="hidden pt-5 text-center text-xl text-slate-300 sm:block">↔</span>
        <Side entries={card.right} note={card.note} />
      </div>

      <div className="mt-3 flex items-center gap-4 border-t border-slate-100 pt-3">
        <ul className="flex flex-1 flex-wrap gap-x-6 gap-y-1.5 text-sm">
          {card.reasons.map((r, i) => <Reason key={i} chip={r} />)}
        </ul>
        {card.kind === "doubt" && <FeedbackButtons fingerprint={card.fingerprint} initial={card.feedback} />}
      </div>
    </article>
  );
}

function BadgeLabel({ badge }: { badge: Badge }) {
  const style = badge === "deelbetaling" ? "bg-orange-50 text-orange-600" : "bg-ditto-blue-soft text-ditto-blue";
  return <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${style}`}>{capitalize(badge)}</span>;
}

function Reason({ chip }: { chip: ReasonChip }) {
  if (chip.kind === "missing") return <li className="text-slate-400">{chip.text}</li>;
  return (
    <li className="text-slate-600">
      {chip.kind === "match" && <span aria-hidden className="mr-1.5 font-semibold text-emerald-600">✓</span>}
      {chip.text}
    </li>
  );
}

const PLURAL: Record<string, string> = {
  Factuur: "facturen",
  Creditnota: "creditnota's",
  Betaling: "betalingen",
  Banklijn: "banklijnen",
  "Diverse post": "diverse posten",
};

/** Eén kant: soort bovenaan, dan per post referentie + bedrag en eronder de datum. */
function Side({ entries, note }: { entries: Entry[]; note?: string | null }) {
  const sameKind = entries.every((e) => e.what === entries[0]?.what);
  const title = entries.length === 1
    ? entries[0].what
    : `${entries.length} ${sameKind ? (PLURAL[entries[0].what] ?? "posten") : "posten"}`;

  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wider text-slate-400">{title}</div>
      <div className="mt-1.5 space-y-2">
        {entries.map((e, i) => (
          <div key={i}>
            <div className="flex items-baseline justify-between gap-4">
              <span className="font-semibold text-ditto-navy">{sameKind ? "" : `${e.what} `}{e.ref}</span>
              <span className="font-semibold tabular-nums text-ditto-navy">{e.amount}</span>
            </div>
            <div className="mt-0.5 text-sm text-slate-500">{e.date}{e.extra && ` · ${e.extra}`}</div>
          </div>
        ))}
      </div>
      {note && <div className="mt-1 text-right text-sm font-medium text-orange-600">{note}</div>}
    </div>
  );
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
