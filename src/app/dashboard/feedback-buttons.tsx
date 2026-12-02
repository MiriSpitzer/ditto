"use client";
// src/app/dashboard/feedback-buttons.tsx
// ✓/✗ bij een twijfelgeval. De keuze is meteen zichtbaar; mislukt het opslaan, dan springt ze terug
// en verschijnt een melding. Tweede klik op dezelfde knop = leegmaken (de server beslist).

import { useOptimistic, useState, useTransition } from "react";
import type { Verdict } from "@/src/lib/dashboard/feedback";
import { giveFeedback } from "./actions";
import { useSyncState } from "./sync-state";

export function FeedbackButtons({ fingerprint, initial }: { fingerprint: string; initial: Verdict | null }) {
  const [saved, setSaved] = useState<Verdict | null>(initial);
  const [shown, setShown] = useOptimistic(saved);
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { syncing } = useSyncState();

  function click(verdict: Verdict) {
    setError(null);
    startTransition(async () => {
      setShown(shown === verdict ? null : verdict);
      const result = await giveFeedback(fingerprint, verdict);
      if (result.ok) setSaved(result.feedback);
      else setError(result.error);
    });
  }

  const button = (verdict: Verdict, symbol: string, label: string, active: string) => (
    <button
      type="button"
      onClick={() => click(verdict)}
      disabled={syncing}
      aria-pressed={shown === verdict}
      aria-label={label}
      title={label}
      className={`h-8 w-8 rounded-md border text-base leading-none disabled:cursor-not-allowed disabled:opacity-40 ${
        shown === verdict ? active : "border-ditto-line bg-white text-slate-500 hover:border-ditto-blue/50 hover:text-ditto-blue"
      }`}
    >
      {symbol}
    </button>
  );

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex gap-1.5">
        {button("correct", "✓", "Juist", "border-ditto-blue bg-ditto-blue text-white")}
        {button("incorrect", "✗", "Fout", "border-ditto-navy bg-ditto-navy text-white")}
      </div>
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
