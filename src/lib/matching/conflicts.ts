// src/lib/matching/conflicts.ts
// Conflicten tussen regels: na de triage mag geen enkele open post in meer dan één voorstel zitten.
// Binnen een regel lost elke regel dat zelf op; dit is de ronde over alle regels samen, vóór Claude.
//
// Scores van verschillende regels zijn niet echt vergelijkbaar (regel 1: zelfde partij; regels 2/3:
// bewijs via naam in vrije tekst), en twee uitleggen kunnen allebei waar zijn (dubbel betaald).
// Daarom:
//   gekozen voorstel  + botsend voorstel → gekozen wordt twijfel ("betwist"), botsend valt weg
//   gekozen voorstel  + botsende twijfel → voorstel blijft, twijfel valt weg
//   gekozen twijfel   + botsende twijfel → gekozen blijft, de andere valt weg
// Volgorde: voorstellen vóór twijfel, dan hoogste score, dan regel 1 → 2 → 3, dan vaste volgorde.
// Pure functie.

import type { TriageKind } from "./triage";

type Rule = "openPayments" | "paymentInCosts" | "suspenseAccount";

type Conflictable = {
  rule: Rule;
  kind: TriageKind;
  score: { score: number };
  invoices: { id: number }[];
  payments?: { id: number }[];
};

const RULE_ORDER: Record<Rule, number> = { openPayments: 0, paymentInCosts: 1, suspenseAccount: 2 };

export type ConflictStats = {
  conflicts: number; // aantal botsingen tussen groepen van verschillende regels
  dropped: number;   // groepen die daardoor wegvielen
  contested: number; // voorstellen die daardoor twijfel werden
};

/** Open posten van een groep. Banklijnen tellen niet: die kunnen tussen regels niet botsen (6 vs 499). */
function openItemIds(g: Conflictable): number[] {
  return [...(g.payments ?? []), ...g.invoices].map((i) => i.id);
}

export function resolveAcrossRules<G extends Conflictable>(
  groups: G[],
): { groups: (G & { contested: boolean })[]; stats: ConflictStats } {
  const firstId = (g: G) => Math.min(...openItemIds(g));
  const order = [...groups.keys()].sort((ia, ib) => {
    const a = groups[ia];
    const b = groups[ib];
    return (
      Number(a.kind === "doubt") - Number(b.kind === "doubt") ||
      b.score.score - a.score.score ||
      RULE_ORDER[a.rule] - RULE_ORDER[b.rule] ||
      firstId(a) - firstId(b) ||
      ia - ib
    );
  });

  const stats: ConflictStats = { conflicts: 0, dropped: 0, contested: 0 };
  const chosen = new Map<number, G & { contested: boolean }>(); // index in `groups` → resultaat
  const owner = new Map<number, number>(); // open post → index van de gekozen groep

  for (const i of order) {
    const g = groups[i];
    const ids = openItemIds(g);
    const clashes = [...new Set(ids.map((id) => owner.get(id)).filter((o): o is number => o !== undefined))];

    if (clashes.length === 0) {
      chosen.set(i, { ...g, contested: false });
      ids.forEach((id) => owner.set(id, i));
      continue;
    }

    stats.conflicts += clashes.length;
    stats.dropped++;
    if (g.kind !== "proposal") continue; // een twijfel haalt niets onderuit
    for (const c of clashes) {
      const winner = chosen.get(c)!;
      if (winner.kind === "proposal") {
        chosen.set(c, { ...winner, kind: "doubt", contested: true });
        stats.contested++;
      }
    }
  }

  // Uitvoer in de oorspronkelijke volgorde, zodat ze per regel leesbaar blijft.
  return {
    groups: [...groups.keys()].filter((i) => chosen.has(i)).map((i) => chosen.get(i)!),
    stats,
  };
}
