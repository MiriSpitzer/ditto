// src/lib/dashboard/describe.ts
// Inhoud van een vak op het dashboard: eerst "wat tegenover wat", dan de reden. Kort: de boekhouder weet
// dat het om afpunten gaat en moet in één oogopslag zien welke posten samenhoren.
// Pure functies: data in (uit load.ts), weergave uit. Geen interne termen (regels, scores, id's, GUID's);
// referenties zoals in Adsolut (dagboek + stuknummer). Ontbreekt iets, dan laten we het weg.
//
// Reden: bij "via Claude" en "suggestie Claude" de reden van Claude; anders korte kenmerken uit code.

import { mentionsInvoice, nameMatch, type BankLine, type MatchItem, type ScoreDetail } from "@/src/lib/matching/candidates";
import { formatCents, formatDate } from "@/src/lib/matching/format";
import { BADGE_ORDER, RULE_LABELS, type Badge, type RuleId } from "@/src/lib/matching/labels";

export type ViewItem = Pick<
  MatchItem,
  "identifier" | "documentType" | "documentNumber" | "documentDate" | "ogm" | "description" | "signedCents"
>;

export type ViewBankLine = Pick<
  BankLine,
  "journalCode" | "documentNumber" | "documentDate" | "ledgerNumber" | "description" | "signedCents"
>;

/** Eén voorstel zoals load.ts het aanlevert. */
export type ViewProposal = {
  fingerprint: string;
  rule: RuleId;
  kind: "proposal" | "doubt";
  decidedBy: "code" | "claude";
  partyKind: "customer" | "supplier";
  partyName: string | null;
  score: number;
  differenceCents: number;
  scoreDetails: ScoreDetail[];
  payments: ViewItem[]; // regel 1
  invoices: ViewItem[]; // facturen en creditnota's
  bankLine: ViewBankLine | null; // regels 2 en 3
  claude: { choice: string | null; confidence: "high" | "medium" | "low"; reason: string } | null; // gekoppelde call
};

/**
 * Toont het vak de mening van Claude? Bij een voorstel via Claude altijd; bij twijfel enkel als Claude een
 * kandidaat koos met minstens "medium". Bij "low" is het eerder een twijfel van Claude dan een suggestie:
 * dan de reden uit code.
 */
function claudeSpeaks(p: ViewProposal): boolean {
  if (!p.claude?.choice) return false;
  if (p.decidedBy === "claude") return true;
  return p.kind === "doubt" && p.claude.confidence !== "low";
}

/** Eén post in het vak, bv. { what: "Factuur", ref: "VF 20260008", date: "03/01/2026", amount: "€ 151,92" }. */
export type Entry = { what: string; ref: string; date: string; amount: string; extra?: string };

export type ProposalCard = {
  fingerprint: string;
  kind: "proposal" | "doubt";
  label: string;          // naam van het soort voorstel (klein tonen)
  badges: Badge[];
  party: string | null;   // naam van de klant of leverancier
  left: Entry[];          // betaling(en) of banklijn
  right: Entry[];         // factuur/facturen
  note: string | null;    // bv. "Rest € 51,92 open", "Verschil € 0,08"
  reasons: ReasonChip[];
};

/**
 * Eén kenmerk van de reden, als los label op het dashboard.
 * match = komt overeen (✓), info = gegeven zonder oordeel, missing = ontbreekt (enkel bij twijfel).
 */
export type ReasonChip = { text: string; kind: "match" | "info" | "missing" };

export function describeProposal(p: ViewProposal): ProposalCard {
  return {
    fingerprint: p.fingerprint,
    kind: p.kind,
    label: RULE_LABELS[p.rule],
    badges: badges(p),
    party: p.partyName,
    left: p.bankLine ? [bankLineEntry(p.bankLine)] : p.payments.map(itemEntry),
    right: p.invoices.map(itemEntry),
    note: noteText(p),
    reasons: reasonChips(p),
  };
}

/** Eerst zekere voorstellen (score hoog → laag, bij gelijke score nieuwste betaling eerst), dan twijfel (score). */
export function sortForDossier(list: ViewProposal[]): ViewProposal[] {
  const kindOrder = (p: ViewProposal) => (p.kind === "proposal" ? 0 : 1);
  return [...list].sort((a, b) =>
    kindOrder(a) - kindOrder(b) ||
    b.score - a.score ||
    paidAt(b).getTime() - paidAt(a).getTime() ||
    a.fingerprint.localeCompare(b.fingerprint),
  );
}

export function badges(p: ViewProposal): Badge[] {
  const out = new Set<Badge>();
  if (p.kind === "doubt") out.add("twijfel");
  if (has(p, "partialPayment")) out.add("deelbetaling");
  if (p.decidedBy === "claude") out.add("via Claude");
  else if (claudeSpeaks(p)) out.add("suggestie Claude");
  return BADGE_ORDER.filter((b) => out.has(b));
}

// ---------- Wat tegenover wat ----------

/** "FO001-65 164" uit identifier "2026_FO001-65_164_14" (jaar_dagboek_stuknr_volgnr); anders null. */
export function formatBookingRef(identifier: string): string | null {
  const parts = identifier.split("_");
  if (parts.length < 4) return null;
  const year = parts[0];
  const documentNumber = parts[parts.length - 2];
  const journal = parts.slice(1, -2).join("_");
  if (!/^\d{4}$/.test(year) || !journal || !documentNumber) return null;
  return `${journal} ${documentNumber}`;
}

const DOCUMENT_WORD: Record<ViewItem["documentType"], string> = {
  Invoice: "Factuur",
  CreditNote: "Creditnota",
  Payment: "Betaling",
  Miscellaneous: "Diverse post",
};

function itemEntry(i: ViewItem): Entry {
  return {
    what: DOCUMENT_WORD[i.documentType],
    ref: formatBookingRef(i.identifier) ?? i.documentNumber,
    date: formatDate(i.documentDate),
    amount: formatCents(Math.abs(i.signedCents)),
  };
}

function bankLineEntry(l: ViewBankLine): Entry {
  return {
    what: "Banklijn",
    ref: l.journalCode ? `${l.journalCode} ${l.documentNumber}` : l.documentNumber,
    date: formatDate(l.documentDate),
    amount: formatCents(Math.abs(l.signedCents)),
    extra: `rek. ${l.ledgerNumber}`,
  };
}

function noteText(p: ViewProposal): string | null {
  if (p.differenceCents === 0) return null;
  const amount = formatCents(Math.abs(p.differenceCents));
  if (has(p, "partialPayment")) {
    // Zelfde teken als de facturen = er staat nog iets open (zoals differenceText in open-payments.ts).
    const billed = p.invoices.reduce((s, i) => s + i.signedCents, 0);
    return Math.sign(p.differenceCents) === Math.sign(billed) ? `Rest ${amount} open` : `${amount} te veel betaald`;
  }
  return `Verschil ${amount}`;
}

// ---------- Reden ----------

export function reasonChips(p: ViewProposal): ReasonChip[] {
  // Claude schrijft zijn reden in dezelfde stijl: kenmerken gescheiden door " · ".
  if (claudeSpeaks(p)) {
    return p.claude!.reason.split("·").map((s) => s.trim()).filter(Boolean)
      .map((text) => ({ text: capitalize(text), kind: "info" as const }));
  }

  const chips: ReasonChip[] = [];
  const missing: ReasonChip[] = [];
  const add = (text: string, kind: ReasonChip["kind"]) => (kind === "missing" ? missing : chips).push({ text: capitalize(text), kind });

  if (has(p, "exactAmount")) add("zelfde bedrag", "match");
  else if (has(p, "smallDifference")) add("klein verschil", "info");
  else if (has(p, "partialPayment")) add("deelbetaling", "info");

  const descriptions = p.bankLine ? [p.bankLine.description] : p.payments.map((x) => x.description);
  const refs = p.invoices.map((inv) => descriptions.map((d) => mentionsInvoice(d, inv)).find((x) => x !== null) ?? null);
  if (refs.includes("ogm")) add("mededeling in omschrijving", "match");
  if (refs.includes("documentNumber")) add("factuurnummer in omschrijving", "match");
  if (refs.every((r) => r === null)) add("geen factuurnummer in omschrijving", "missing");

  if (p.bankLine) {
    const name = nameMatch(p.bankLine.description, p.partyName);
    if (name === "full") add("naam in omschrijving", "match");
    else if (name === "partial") add("naam deels in omschrijving", "match");
    else add("naam niet in omschrijving", "missing");
  }

  const days = p.invoices.map((inv) => Math.round((paidAt(p).getTime() - inv.documentDate.getTime()) / DAY_MS));
  if (days.length === 1) add(daysText(days[0]), "info");

  // Wat ontbreekt, enkel bij twijfel en achteraan.
  return p.kind === "doubt" ? [...chips, ...missing] : chips;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function daysText(d: number): string {
  if (d === 0) return "zelfde dag";
  const n = Math.abs(d);
  return `factuur ${n} ${n === 1 ? "dag" : "dagen"} ${d > 0 ? "vóór" : "na"} betaling`;
}

// ---------- Hulpjes ----------

function has(p: ViewProposal, criterion: ScoreDetail["criterion"]): boolean {
  return p.scoreDetails.some((d) => d.criterion === criterion);
}

/** Datum van de betaling: de banklijn, of de vroegste betaling. */
function paidAt(p: ViewProposal): Date {
  if (p.bankLine) return p.bankLine.documentDate;
  if (p.payments.length === 0) return new Date(0);
  return new Date(Math.min(...p.payments.map((x) => x.documentDate.getTime())));
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
