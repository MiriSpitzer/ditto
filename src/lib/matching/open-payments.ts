// src/lib/matching/open-payments.ts
// Regel 1: open betalingen tegenover open facturen/creditnota's van dezelfde partij.
// Pure functie: open posten + instellingen van één dossier in, gescoorde groepen uit.
// Triage (voorstel / twijfel / weg) en fingerprint gebeuren elders (triage.ts, proposals/).
//
// Zoekvormen (veel ↔ veel bewust niet: te veel toevallige sommen):
//   A. 1 betaling ↔ 1..MAX_GROUP facturen/creditnota's
//   B. 2..MAX_GROUP betalingen ↔ 1 factuur/creditnota (deelbetalingen die samen sluiten)
//   C. deelbetaling met bewijs: het bedrag sluit niet (rest open of te veel betaald), maar
//      elke factuur in de groep wordt vermeld (factuurnummer of ogm) in de omschrijving van de betaling(en).
//      Enkel voor posten die in A en B nergens in een groep zitten.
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
import { formatCents, formatDate } from "./format";

/** Maximaal aantal posten aan de "veel"-kant van een groep. */
export const MAX_GROUP = 5;
/** Maximaal aantal kandidaten per betaling/factuur (dichtstbij in datum; vermelde facturen altijd mee). */
export const MAX_CANDIDATES = 20;
/** Vanaf zoveel groepen voor dezelfde betaling/factuur stoppen we met zoeken. */
export const MAX_ALTERNATIVES = 3;
/**
 * Deelbetaling waarbij meer dan dit deel van de vermelde facturen te veel betaald is: de betaling
 * dekt dan vermoedelijk ook facturen die niet vermeld zijn. Hoogstens twijfel, geen "te veel betaald".
 */
export const MAX_OVERPAID_SHARE = 0.1;

export type MatchGroup = {
  rule: "openPayments";
  partyKind: MatchItem["partyKind"];
  partySourceId: string;
  payments: MatchItem[];
  invoices: MatchItem[]; // facturen en creditnota's
  alternatives: number;
  /** Deelbetaling met bewijs (zoekvorm C): het bedrag sluit niet. */
  partial: boolean;
  score: MatchScore;
  /** Conflict met een andere groep met dezelfde score: nooit een zeker voorstel. */
  tie: boolean;
  /** Deelbetaling met meer dan MAX_OVERPAID_SHARE te veel betaald: nooit een zeker voorstel. */
  requiresReview: boolean;
  instruction: string;
};

export type OpenPaymentsStats = {
  parties: number;
  /** Aantal keer dat er meer kandidaten waren dan MAX_CANDIDATES. */
  candidateCapHits: number;
  /** Aantal keer dat het zoeken stopte op MAX_ALTERNATIVES. */
  ambiguousStops: number;
  /** Aantal gevonden deelbetalingen met bewijs (vóór conflicten en triage). */
  partials: number;
};

/**
 * `groups`: na de conflicten binnen de regel (één post, één groep).
 * `candidates`: alle gescoorde groepen vóór die conflicten, ook de alternatieven die wegvielen.
 * De Claude-stap kiest bij twijfel tussen zulke alternatieven (zie doubt-cases.ts).
 */
export function matchOpenPayments(
  items: MatchItem[],
  settings: MatchSettings,
): { groups: MatchGroup[]; candidates: MatchGroup[]; stats: OpenPaymentsStats } {
  const stats: OpenPaymentsStats = { parties: 0, candidateCapHits: 0, ambiguousStops: 0, partials: 0 };

  const byParty = new Map<string, MatchItem[]>();
  for (const i of items) {
    if (i.documentType === "Miscellaneous") continue;
    const key = `${i.partyKind}:${i.partySourceId}`;
    byParty.set(key, [...(byParty.get(key) ?? []), i]);
  }

  const groups: MatchGroup[] = [];
  const candidates: MatchGroup[] = [];
  for (const key of [...byParty.keys()].sort()) {
    const partyItems = byParty.get(key)!.sort((a, b) => a.id - b.id);
    if (!partyItems.some((i) => i.documentType === "Payment")) continue;
    if (!partyItems.some((i) => i.documentType !== "Payment")) continue;
    stats.parties++;
    const found = findGroups(partyItems, settings, stats);
    candidates.push(...found.map((g) => ({ ...g }))); // kopie: resolveConflicts zet `tie` op de gekozen groepen
    groups.push(...resolveConflicts(found));
  }
  return { groups, candidates, stats };
}

// ---------- Zoeken ----------

type RawGroup = { payments: MatchItem[]; invoices: MatchItem[]; alternatives: number; partial: boolean };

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
      for (const c of combos) raw.push({ payments: [p], invoices: c, alternatives: combos.length - 1, partial: false });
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
      for (const c of combos) raw.push({ payments: c, invoices: [inv], alternatives: combos.length - 1, partial: false });
      break;
    }
  }

  // C. Deelbetalingen met bewijs, enkel voor posten die nog nergens in zitten.
  const partials = findPartials(payments, invoices, raw, settings);
  stats.partials += partials.length;
  raw.push(...partials);

  return raw.map((g) => {
    // Kan niet null zijn: A/B houden enkel groepen binnen maxDifferenceCents, C is `partial`.
    const score = scoreMatch(g, settings)!;
    const overpaid = g.partial && largelyOverpaid(g.invoices, score.differenceCents);
    return {
      rule: "openPayments",
      partyKind: partyItems[0].partyKind,
      partySourceId: partyItems[0].partySourceId,
      ...g,
      score,
      tie: false,
      requiresReview: overpaid,
      instruction: instruction(g, score.differenceCents, overpaid),
    };
  });
}

/**
 * Zoekvorm C: deelbetalingen waarvan elke factuur vermeld wordt in de omschrijving van de betaling(en).
 * Eerst per factuur (2..MAX_GROUP betalingen die haar vermelden, samen één groep), daarna per
 * betaling (1..MAX_GROUP vermelde facturen). Zo wordt een factuur die door meerdere betalingen
 * vermeld wordt niet in losse, botsende groepen opgesplitst.
 * Voorwaarden: het verschil is groter dan maxDifferenceCents (anders is het een gewone match),
 * en betalingen en facturen hebben een tegengesteld teken (een terugbetaling betaalt geen factuur).
 * Per factuur tellen enkel betalingen in de juiste richting: een terugboeking of kost die de factuur
 * vermeldt (zelfde teken als de factuur), hoort niet bij de deelbetaling.
 */
function findPartials(
  payments: MatchItem[],
  invoices: MatchItem[],
  regular: RawGroup[],
  settings: MatchSettings,
): RawGroup[] {
  const used = new Set(regular.flatMap((g) => [...g.payments, ...g.invoices]).map((i) => i.id));
  const free = (i: MatchItem) => !used.has(i.id);
  const mentions = (p: MatchItem, inv: MatchItem) => inDateWindow(p, inv, settings) && mentionsInvoice(p.description, inv) !== null;
  const sum = (items: MatchItem[]) => items.reduce((s, i) => s + i.signedCents, 0);
  const valid = (ps: MatchItem[], invs: MatchItem[]) => {
    const paid = sum(ps);
    const billed = sum(invs);
    return Math.sign(paid) === -Math.sign(billed) && paid !== 0 &&
      Math.abs(paid + billed) > settings.maxDifferenceCents;
  };

  const found: RawGroup[] = [];
  const take = (ps: MatchItem[], invs: MatchItem[]) => {
    found.push({ payments: ps, invoices: invs, alternatives: 0, partial: true });
    [...ps, ...invs].forEach((i) => used.add(i.id));
  };

  for (const inv of invoices.filter(free)) {
    const payers = payments.filter((p) =>
      free(p) && Math.sign(p.signedCents) === -Math.sign(inv.signedCents) && mentions(p, inv));
    if (payers.length >= 2 && payers.length <= MAX_GROUP && valid(payers, [inv])) take(payers, [inv]);
  }
  for (const p of payments.filter(free)) {
    const invs = invoices.filter((inv) => free(inv) && mentions(p, inv));
    if (invs.length >= 1 && invs.length <= MAX_GROUP && valid([p], invs)) take([p], invs);
  }
  return found;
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

function instruction(g: RawGroup, differenceCents: number, overpaid: boolean): string {
  const party = g.payments[0].partyKind === "customer" ? "klant" : "leverancier";
  const list = (items: MatchItem[]) =>
    items.map((i) => `${label(i)} ${i.identifier} (${formatDate(i.documentDate)}, ${formatCents(Math.abs(i.signedCents))})`).join(" + ");
  const base = `Punt af bij deze ${party}: ${list(g.payments)} met ${list(g.invoices)}.`;
  if (overpaid) {
    return `${base} Er is ${formatCents(Math.abs(differenceCents))} meer betaald dan de vermelde ` +
      `${g.invoices.length > 1 ? "facturen" : "factuur"}: de betaling dekt vermoedelijk ook facturen die niet vermeld zijn.`;
  }
  return `${base}${differenceText(g.invoices, differenceCents)}`;
}

/** Te veel betaald, en meer dan MAX_OVERPAID_SHARE van het totaal van de facturen. */
function largelyOverpaid(invoices: MatchItem[], differenceCents: number): boolean {
  const billed = invoices.reduce((s, i) => s + i.signedCents, 0);
  const tooMuch = differenceCents !== 0 && Math.sign(differenceCents) !== Math.sign(billed);
  return tooMuch && Math.abs(differenceCents) > MAX_OVERPAID_SHARE * Math.abs(billed);
}

/**
 * Wat er met het verschil gebeurt, zonder een reden te verzinnen (korting, kosten, …): dat beslist de boekhouder.
 * Heeft het verschil hetzelfde teken als de facturen, dan is er te weinig betaald (rest open).
 */
function differenceText(invoices: MatchItem[], differenceCents: number): string {
  if (differenceCents === 0) return "";
  const amount = formatCents(Math.abs(differenceCents));
  const billed = invoices.reduce((s, i) => s + i.signedCents, 0);
  if (Math.sign(differenceCents) === Math.sign(billed)) {
    return ` Er blijft ${amount} open op ${invoices.length > 1 ? "de facturen" : "de factuur"}.`;
  }
  return ` Er is ${amount} te veel betaald.`;
}

function label(i: MatchItem): string {
  return i.documentType === "Payment" ? "betaling" : i.documentType === "CreditNote" ? "creditnota" : "factuur";
}

