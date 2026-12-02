"use client";
// src/app/dashboard/sync-state.tsx
// Gedeelde toestand "sync bezig": de feedbackknoppen staan dan uit. Server actions worden per browser
// één voor één uitgevoerd, dus een klik tijdens de sync zou toch moeten wachten tot de sync klaar is.

import { createContext, useContext, useState, type ReactNode } from "react";

const SyncState = createContext<{ syncing: boolean; setSyncing: (v: boolean) => void }>({
  syncing: false,
  setSyncing: () => {},
});

export function SyncStateProvider({ children }: { children: ReactNode }) {
  const [syncing, setSyncing] = useState(false);
  return <SyncState.Provider value={{ syncing, setSyncing }}>{children}</SyncState.Provider>;
}

export function useSyncState() {
  return useContext(SyncState);
}
