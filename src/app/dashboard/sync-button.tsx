"use client";
// src/app/dashboard/sync-button.tsx
// TIJDELIJK: verwijderen na pilot (vervangen door scheduler, stap 7)

import { useState } from "react";
import { runSync, type SyncResult } from "./actions";
import { useSyncState } from "./sync-state";

export function SyncButton({ lastSync }: { lastSync: string | null }) {
  const { syncing, setSyncing } = useSyncState();
  const [result, setResult] = useState<SyncResult | null>(null);

  async function onClick() {
    setSyncing(true);
    setResult(null);
    try {
      setResult(await runSync());
    } catch {
      setResult({ ok: false, message: "Synchronisatie mislukt. De gegevens van de vorige sync blijven staan." });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-4">
        <span className="text-sm text-slate-500">
          Laatste sync: <span className="font-semibold text-ditto-navy">{lastSync ?? "nog geen"}</span>
        </span>
        <button
          type="button"
          onClick={onClick}
          disabled={syncing}
          className="inline-flex items-center gap-2 rounded-md bg-ditto-blue px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-ditto-blue-dark disabled:cursor-wait disabled:bg-ditto-blue/60"
        >
          <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10a6.5 6.5 0 0 1-11.6 4M3.5 10a6.5 6.5 0 0 1 11.6-4M15.1 2.8V6h-3.2M4.9 17.2V14h3.2" />
          </svg>
          {syncing ? "Bezig met synchroniseren…" : "Nu synchroniseren"}
        </button>
      </div>
      {result && (
        <span role="status" className={`text-sm ${result.ok ? "text-ditto-navy" : "text-red-700"}`}>
          {result.message}
        </span>
      )}
    </div>
  );
}
