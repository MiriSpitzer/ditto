// src/lib/matching/open-payments.ts
// Regel 1: open betalingen tegenover open facturen/creditnota's van dezelfde partij.
// Pure functie: open posten + instellingen van één dossier in, gescoorde groepen uit.
// Triage (voorstel / twijfel / weg) en fingerprint gebeuren elders (triage.ts, proposals/).
//
// Zoekvormen (veel ↔ veel bewust niet: te veel toevallige sommen):
//   A. 1 betaling ↔ 1..MAX_GROUP facturen/creditnota's
//   B. 2..MAX_GROUP betalingen ↔ 1 factuur/creditnota (deelbetalingen)
// Per betaling (A) of factuur (B): kleinste groep eerst; zodra een grootte iets oplevert,
// wordt niet groter gezocht. Na MAX_ALTERNATIVES gevonden groepen stopt het zoeken (dubbelzinnig).

import {
  dateDistance,
  inDateWindow,
  invoiceCandidates,
  mentionsInvoice,
  scoreMatch,
  type MatchItem,
  type MatchScore,
  type MatchSettings,
} from "./candidates";

/** Maximaal aantal posten aan de "veel"-kant van een groep. */
export const MAX_GROUP = 5;
/** Maximaal aantal kandidaten per betaling/factuur (dichtstbij in datum; vermelde facturen altijd mee). */
export const MAX_CANDIDATES = 20;
/** Vanaf zoveel groepen voor dezelfde betaling/factuur stoppen we met zoeken. */
export const MAX_ALTERNATIVES = 3;

export type MatchGroup = {
  rule: "openPayments";
  partyKind: MatchItem["partyKind"];
  partySourceId: string;
  payments: MatchItem[];
  invoices: MatchItem[]; // facturen en creditnota's
  alternatives: number;
  score: MatchScore;
  /** Conflict met een andere groep met dezelfde score: nooit een zeker voorstel. */
  tie: boolean;
  instruction: string;
};

export type OpenPaymentsStats = {
  parties: number;
  /** Aantal keer dat er meer kandidaten waren dan MAX_CANDIDATES. */
  candidateCapHits: number;
  /** Aantal keer dat het zoeken stopte op MAX_ALTERNATIVES. */
  ambiguousStops: number;
};

export function matchOpenPayments(
  items: MatchItem[],
  settings: MatchSettings,
): { groups: MatchGroup[]; stats: OpenPaymentsStats } {
  const stats: OpenPaymentsStats = { parties: 0, candidateCapHits: 0, ambiguousStops: 0 };

  const byParty = new Map<string, MatchItem[]>();
  for (const i of items) {
    if (i.documentType === "Miscellaneous") continue;
    const key = `${i.partyKind}:${i.partySourceId}`;
    byParty.set(key, [...(byParty.get(key) ?? []), i]);
  }

  const groups: MatchGroup[] = [];
  for (const key of [...byParty.keys()].sort()) {
    const partyItems = byParty.get(key)!.sort((a, b) => a.id - b.id);
    if (!partyItems.some((i) => i.documentType === "Payment")) continue;
    if (!partyItems.some((i) => i.documentType !== "Payment")) continue;
    stats.parties++;
    groups.push(...resolveConflicts(findGroups(partyItems, settings, stats)));
  }
  return { groups, stats };
}

// ---------- Zoeken ----------

type RawGroup = { payments: MatchItem[]; invoices: MatchItem[]; alternatives: number };

function findGroups(partyItems: MatchItem[], settings: MatchSettings, stats: OpenPaymentsStats): MatchGroup[] {
  const payments = partyItems.filter((i) => i.documentType === "Payment");
  const invoices = partyItems.filter((i) => i.documentType !== "Payment");
  const raw: RawGroup[] = [];

  // A. 1 betaling ↔ 1..MAX_GROUP facturen
  for (const p of payments) {
    const pool = capPool(invoiceCandidates(p, invoices, settings), p, (inv) => mentionsInvoice(p.description, inv) !== null, stats);
    for (let size = 1; size <= MAX_GROUP; size++) {
      const combos = findCombos(pool, size, p.signedCents, settings.maxDifferenceCents, stats);
      if (combos.length === 0) continue;
      for (const c of combos) raw.push({ payments: [p], invoices: c, alternatives: combos.length - 1 });
      break;
    }
  }

  // B. 2..MAX_GROUP betalingen ↔ 1 factuur (1 ↔ 1 zit al in A)
  for (const inv of invoices) {
    const inWindow = payments.filter((p) => inDateWindow(p, inv, settings));
    const pool = capPool(inWindow, inv, (p) => mentionsInvoice(p.description, inv) !== null, stats);
    for (let size = 2; size <= MAX_GROUP; size++) {
      const combos = findCombos(pool, size, inv.signedCents, settings.maxDifferenceCents, stats);
      if (combos.length === 0) continue;
      for (const c of combos) raw.push({ payments: c, invoices: [inv], alternatives: combos.length - 1 });
      break;
    }
  }

  return raw.map((g) => {
    // Kan niet null zijn: findCombos houdt enkel groepen binnen maxDifferenceCents.
    const score = scoreMatch(g, settings)!;
    return {
      rule: "openPayments",
      partyKind: partyItems[0].partyKind,
      partySourceId: partyItems[0].partySourceId,
      ...g,
      score,
      tie: false,
      instruction: instruction(g, score.differenceCents),
    };
  });
}

/**
 * Hoogstens MAX_CANDIDATES kandidaten: eerst de vermelde (referentie in de omschrijving),
 * dan de dichtstbij in datum. Vaste volgorde, zodat elke run hetzelfde resultaat geeft.
 */
function capPool(
  candidates: MatchItem[],
  anchor: MatchItem,
  isReferenced: (i: MatchItem) => boolean,
  stats: OpenPaymentsStats,
): MatchItem[] {
  if (candidates.length > MAX_CANDIDATES) stats.candidateCapHits++;
  return [...candidates]
    .sort((a, b) =>
      Number(isReferenced(b)) - Number(isReferenced(a)) ||
      dateDistance(a, anchor) - dateDistance(b, anchor) ||
      a.id - b.id)
    .slice(0, MAX_CANDIDATES)
    .sort((a, b) => a.id - b.id);
}

/** Alle combinaties van `size` posten uit `pool` waarvoor |anchorCents + som| ≤ tolerance, tot MAX_ALTERNATIVES. */
function findCombos(
  pool: MatchItem[],
  size: number,
  anchorCents: number,
  tolerance: number,
  stats: OpenPaymentsStats,
): MatchItem[][] {
  const found: MatchItem[][] = [];
  const pick: MatchItem[] = [];

  const walk = (start: number, sum: number): void => {
    if (pick.length === size) {
      if (Math.abs(sum) <= tolerance) found.push([...pick]);
      return;
    }
    for (let i = start; i <= pool.length - (size - pick.length); i++) {
      if (found.length >= MAX_ALTERNATIVES) return;
      pick.push(pool[i]);
      walk(i + 1, sum + pool[i].signedCents);
      pick.pop();
    }
  };

  walk(0, anchorCents);
  if (found.length >= MAX_ALTERNATIVES) stats.ambiguousStops++;
  return found;
}

// ---------- Conflicten ----------

/**
 * Een post kan maar in één groep. Hoogste score wint (bij gelijke score: minder posten, dan laagste id).
 * Botst een groep met een gekozen groep met dezelfde score, dan wordt de gekozen groep `tie`.
 */
function resolveConflicts(groups: MatchGroup[]): MatchGroup[] {
  const size = (g: MatchGroup) => g.payments.length + g.invoices.length;
  const firstId = (g: MatchGroup) => Math.min(...[...g.payments, ...g.invoices].map((i) => i.id));
  const sorted = [...groups].sort((a, b) =>
    b.score.score - a.score.score || size(a) - size(b) || firstId(a) - firstId(b));

  const chosen: MatchGroup[] = [];
  const owner = new Map<number, MatchGroup>(); // item-id → gekozen groep
  for (const g of sorted) {
    const ids = [...g.payments, ...g.invoices].map((i) => i.id);
    const clashes = ids.map((id) => owner.get(id)).filter((o): o is MatchGroup => o !== undefined);
    if (clashes.length === 0) {
      chosen.push(g);
      ids.forEach((id) => owner.set(id, g));
      continue;
    }
    for (const c of clashes) if (c.score.score === g.score.score) c.tie = true;
  }
  return chosen;
}

// ---------- Instructie ----------

function instruction(g: RawGroup, differenceCents: number): string {
  const party = g.payments[0].partyKind === "customer" ? "klant" : "leverancier";
  const list = (items: MatchItem[]) =>
    items.map((i) => `${label(i)} ${i.identifier} (${formatDate(i.documentDate)}, ${formatCents(Math.abs(i.signedCents))})`).join(" + ");
  const diff = differenceCents === 0 ? "" : ` Verschil van ${formatCents(Math.abs(differenceCents))} blijft over.`;
  return `Punt af bij deze ${party}: ${list(g.payments)} met ${list(g.invoices)}.${diff}`;
}

function label(i: MatchItem): string {
  return i.documentType === "Payment" ? "betaling" : i.documentType === "CreditNote" ? "creditnota" : "factuur";
}

/** dd/mm/jjjj in UTC (datums zijn middernacht UTC). */
function formatDate(d: Date): string {
  const iso = d.toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** Eurocent → "€ 1.210,05", zonder floats. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}€ ${euros},${String(abs % 100).padStart(2, "0")}`;
}
