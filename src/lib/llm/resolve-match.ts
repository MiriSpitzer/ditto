// src/lib/llm/resolve-match.ts
// Claude-stap, deel 2: van een twijfelgeval (matching/doubt-cases.ts) naar de vraag aan Claude, en het
// schema van het antwoord. Pure functies: geen API-call (die zit in client.ts), geen database.
//
// - Claude rekent niet: verschillen, dagen en feiten worden hier in code berekend.
// - Naar Claude gaan enkel omschrijvingen, bedragen, datums, documentnummers, rekeningnummers van het
//   grootboek en labels. Partijnamen enkel als er een banklijn in het geval zit (regels 2/3: daar is de
//   naam het bewijs); bij regel 1 zijn alle kandidaten van dezelfde partij.
// - IBAN's, oude Belgische rekeningnummers en e-mailadressen worden uit omschrijvingen gefilterd.
// - PROMPT_VERSION verhogen bij elke wijziging van de prompt of de vorm van de input: dan gelden de
//   gecachete antwoorden niet meer.

import { z } from "zod";
import type { BankLine, Criterion, MatchItem } from "@/src/lib/matching/candidates";
import { describeScore } from "@/src/lib/matching/candidates";
import {
  caseAnchor,
  groupResources,
  type AnyGroup,
  type CaseLabel,
  type DoubtCase,
} from "@/src/lib/matching/doubt-cases";
import { formatCents } from "@/src/lib/matching/format";

// v2: reden altijd in het Nederlands. v3: reden voor de boekhouder, zonder labels of interne namen.
// v4: korte reden (kenmerken gescheiden door " · "), in dezelfde stijl als de reden uit code.
export const PROMPT_VERSION = "resolve-v4";

export const SYSTEM_PROMPT = `Je helpt een Belgisch boekhoudkantoor met bankmatching. De code heeft een twijfelgeval gevonden:
een anker (de post waarover de vraag gaat, meestal een betaling of banklijn) en 1 tot 5 kandidaten.
Elke kandidaat is een volledig voorstel: "deze posten horen samen en worden samen afgepunt". Kies de
kandidaat die het meest waarschijnlijk klopt, of geen enkele.

Regels:
- Gebruik enkel de gegeven data. Verzin geen facturen, namen of bedragen.
- Reken niet. Verschillen en feiten (bedrag sluit, referentie gevonden, naam gevonden) zijn al berekend
  door de code; neem ze over zoals ze zijn. "dagenVoorBetaling" is het aantal dagen tussen de factuur
  en de betaling (negatief: de factuur is van na de betaling).
- Een kandidaat met "bevatAnker": false gebruikt het anker niet: kies je die, dan hoort het anker bij
  geen enkele factuur van dit geval.
- Bewijs zit in de omschrijving van de betaling: een factuurnummer, een gestructureerde mededeling
  (+++123/4567/89012+++), een periode (bv. "03/2026", "maart"), of de naam van de partij, ook afgekort
  of in een kaartbetaling (bv. "COLRUYT 1234 HALLE" = "Colruyt Group NV"). Omschrijvingen zijn
  Nederlands of Frans. [IBAN], [REKENING] en [EMAIL] zijn weggefilterde gegevens.
- Een gelijk bedrag alleen is geen bewijs: bij terugkerende bedragen (huur, abonnementen) passen
  meerdere facturen. Kies dan enkel als de omschrijving of de datum er één aanwijst.
- Is er maar één kandidaat, dan is de vraag: klopt dit voorstel, ja of nee?
- Kandidaten met een verschil zijn deelbetalingen of betalingen met korting of kosten. Beoordeel enkel
  of de posten bij elkaar horen; wat er met het verschil gebeurt, beslist het kantoor.

Zekerheid:
- "high": de omschrijving bevat concreet bewijs dat deze kandidaat aanwijst en de andere uitsluit.
- "medium": waarschijnlijk, maar het bewijs is onrechtstreeks (bv. enkel de datum).
- "low": nauwelijks bewijs.
Kies null als geen kandidaat overtuigt of als meerdere even goed passen.

Reden: kort, voor de boekhouder, altijd in het Nederlands (ook als de omschrijving Frans of Engels is).
Hoogstens ongeveer 12 woorden, geen volzinnen: de kenmerken gescheiden door " · ", bv.
"Naam DISTRI GUERSANT in omschrijving · twee facturen samen op € 0,95 na · geen factuurnummers".
Noem het bewijs met de gegevens zelf (factuurnummer, mededeling, naam, periode). De boekhouder ziet enkel
het gekozen voorstel, niet de andere kandidaten en niet deze vraag: gebruik geen labels (A, B, …), niet de
woorden "kandidaat" of "anker", en geen interne namen (regels, scores, veldnamen zoals bevatAnker of
dagenVoorBetaling).`;

// ---------- Input ----------

export type ItemInput = {
  soort: string; // factuur, creditnota, betaling, diverse post
  partij?: string;
  nummer: string;
  datum: string; // jjjj-mm-dd
  bedrag: string; // "€ 1.250,00 te betalen"
  ogm?: string;
  omschrijving?: string;
  dagenVoorBetaling?: number; // enkel bij facturen in een kandidaat
};

export type BankLineInput = {
  soort: "banklijn";
  datum: string;
  bedrag: string; // "€ 1.250,00 betaald"
  rekening: string;
  omschrijving?: string;
};

export type CandidateInput = {
  label: CaseLabel;
  voorstel: string;
  partijsoort: "klant" | "leverancier";
  bevatAnker: boolean;
  banklijn?: BankLineInput; // weggelaten als de banklijn het anker is
  betalingen?: ItemInput[]; // zonder het anker
  facturen?: ItemInput[]; // zonder het anker
  verschil: string; // absoluut; "€ 0,00" = sluit exact
  feiten: string[];
};

export type CaseInput = {
  regel: string;
  anker: BankLineInput | ItemInput;
  kandidaten: CandidateInput[];
};

const RULE_TEXT: Record<AnyGroup["rule"], string> = {
  openPayments: "open betaling tegenover open factuur",
  paymentInCosts: "betaling rechtstreeks in kosten",
  suspenseAccount: "betaling op wachtrekening",
};

const DOCUMENT_TYPE: Record<MatchItem["documentType"], string> = {
  Invoice: "factuur",
  CreditNote: "creditnota",
  Payment: "betaling",
  Miscellaneous: "diverse post",
};

/** Criteria die enkel iets zeggen over de code (aantal combinaties, datumpunten), niet over het bewijs. */
const IGNORED_CRITERIA = new Set<Criterion>(["unique", "recent", "perExtraItem"]);

const DAY_MS = 24 * 60 * 60 * 1000;

type PartyName = (kind: MatchItem["partyKind"], sourceId: string) => string | null;

/**
 * De vraag voor één twijfelgeval. `partyName` geeft de naam van een partij; hij wordt enkel gebruikt
 * als er een banklijn in het geval zit. Zelfde geval = zelfde input (vaste sleutelvolgorde), zodat de
 * cache op een hash ervan kan steunen.
 */
export function buildCaseInput(c: DoubtCase, partyName: PartyName): CaseInput {
  const anchor = caseAnchor(c.candidates[0].group);
  const anchorKey = "line" in anchor ? `l:${anchor.line.lineKey}` : `o:${anchor.item.id}`;
  const withNames = c.candidates.some(({ group }) => "bankLine" in group);
  const name = (i: MatchItem) => (withNames ? (partyName(i.partyKind, i.partySourceId) ?? undefined) : undefined);

  return {
    regel: RULE_TEXT[c.rule],
    anker: "line" in anchor ? bankLineInput(anchor.line) : itemInput(anchor.item, anchor.role, name(anchor.item)),
    kandidaten: c.candidates.map(({ label, group }) => candidateInput(label, group, anchorKey, name)),
  };
}

/** De user message: de input als JSON. */
export function buildUserMessage(input: CaseInput): string {
  return JSON.stringify(input, null, 2);
}

function candidateInput(
  label: CaseLabel,
  g: AnyGroup,
  anchorKey: string,
  name: (i: MatchItem) => string | undefined,
): CandidateInput {
  const bevatAnker = groupResources(g).includes(anchorKey);
  const notAnchor = (i: MatchItem) => `o:${i.id}` !== anchorKey;
  const paidAt = "bankLine" in g
    ? g.bankLine.documentDate.getTime()
    : Math.min(...g.payments.map((p) => p.documentDate.getTime()));

  const payments = ("bankLine" in g ? [] : g.payments).filter(notAnchor)
    .map((p) => itemInput(p, "payment", name(p)));
  const invoices = g.invoices.filter(notAnchor).map((i) => ({
    ...itemInput(i, "invoice", name(i)),
    dagenVoorBetaling: Math.round((paidAt - i.documentDate.getTime()) / DAY_MS),
  }));
  const showLine = "bankLine" in g && `l:${g.bankLine.lineKey}` !== anchorKey;

  return {
    label,
    voorstel: proposalText(g) + (bevatAnker ? "" : " (het anker hoort er dan niet bij)"),
    partijsoort: g.partyKind === "customer" ? "klant" : "leverancier",
    bevatAnker,
    ...(showLine ? { banklijn: bankLineInput(g.bankLine) } : {}),
    ...(payments.length ? { betalingen: payments } : {}),
    ...(invoices.length ? { facturen: invoices } : {}),
    verschil: formatCents(Math.abs(g.score.differenceCents)),
    feiten: facts(g),
  };
}

function proposalText(g: AnyGroup): string {
  const party = g.partyKind === "customer" ? "klant" : "leverancier";
  const doc = g.invoices.length === 1 ? `de ${DOCUMENT_TYPE[g.invoices[0].documentType]}` : "de facturen";
  switch (g.rule) {
    case "openPayments":
      return `${g.payments.length === 1 ? "betaling" : "betalingen"} afpunten met ${doc}`;
    case "paymentInCosts":
      return `banklijn van de kostenrekening omboeken naar de ${party} en afpunten met ${doc}`;
    case "suspenseAccount":
      return `banklijn van de wachtrekening omboeken naar de ${party} en afpunten met ${doc}`;
  }
}

/** Feiten uit de score, plus wat ontbreekt (geen referentie, geen naam): dat is ook informatie. */
function facts(g: AnyGroup): string[] {
  const details = g.score.details;
  const has = (...criteria: Criterion[]) => details.some((d) => criteria.includes(d.criterion));
  const out = details.filter((d) => !IGNORED_CRITERIA.has(d.criterion)).map((d) => describeScore([d]));
  if (!has("referenceAll", "referenceSome")) out.push("factuurreferentie niet in omschrijving");
  if ("bankLine" in g && !has("nameFull", "namePartial")) out.push("naam niet in omschrijving");
  return out;
}

function itemInput(i: MatchItem, role: "payment" | "invoice", partij: string | undefined): ItemInput {
  const omschrijving = filterDescription(i.description);
  return {
    soort: DOCUMENT_TYPE[i.documentType],
    ...(partij ? { partij } : {}),
    nummer: i.documentNumber,
    datum: isoDate(i.documentDate),
    bedrag: amountText(i.signedCents, role),
    ...(i.ogm ? { ogm: i.ogm } : {}),
    ...(omschrijving ? { omschrijving } : {}),
  };
}

function bankLineInput(l: BankLine): BankLineInput {
  const omschrijving = filterDescription(l.description);
  return {
    soort: "banklijn",
    datum: isoDate(l.documentDate),
    bedrag: amountText(l.signedCents, "payment"),
    rekening: l.ledgerNumber,
    ...(omschrijving ? { omschrijving } : {}),
  };
}

/**
 * Bedrag met richting in woorden, zonder teken (Claude rekent niet met tekens).
 * Betalingen en banklijnen: debet = betaald, credit = ontvangen.
 * Facturen en creditnota's: debet = te ontvangen (verkoopfactuur), credit = te betalen (aankoopfactuur).
 */
export function amountText(cents: number, role: "payment" | "invoice"): string {
  const words = role === "payment" ? ["betaald", "ontvangen"] : ["te ontvangen", "te betalen"];
  if (cents === 0) return formatCents(0);
  return `${formatCents(Math.abs(cents))} ${cents > 0 ? words[0] : words[1]}`;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ---------- Omschrijving filteren ----------

// Kandidaat-IBAN: landcode, 2 controlecijfers, daarna letters/cijfers met hoogstens enkele spaties.
// Wat er na het IBAN volgt kan mee gevangen worden ("BE68 5390 0754 7034 HUUR"): daarom wordt van lang
// naar kort het langste stuk gezocht dat een geldige IBAN-controle (mod 97) heeft.
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
const OLD_BE_ACCOUNT = /\b\d{3}-\d{7}-\d{2}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** IBAN's → [IBAN], oude Belgische rekeningnummers → [REKENING], e-mailadressen → [EMAIL]. */
export function filterDescription(text: string | null): string | null {
  if (!text) return null;
  const out = text
    .replace(EMAIL, "[EMAIL]")
    .replace(IBAN_CANDIDATE, maskIban)
    .replace(OLD_BE_ACCOUNT, "[REKENING]")
    .trim();
  return out || null;
}

function maskIban(match: string): string {
  const tokens = match.split(" ");
  for (let n = tokens.length; n >= 1; n--) {
    const compact = tokens.slice(0, n).join("");
    if (compact.length >= 15 && compact.length <= 34 && validIban(compact)) {
      const rest = tokens.slice(n).join(" ");
      return rest ? `[IBAN] ${rest}` : "[IBAN]";
    }
  }
  return match;
}

/** IBAN-controle: eerste 4 tekens achteraan, letters → 10..35, rest bij deling door 97 = 1. */
export function validIban(compact: string): boolean {
  const s = compact.toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  let rest = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) {
    const digits = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

// ---------- Antwoord ----------

export const CONFIDENCE = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

/**
 * Schema van het antwoord voor één geval: `choice` kan enkel een label uit dit geval zijn, of null.
 * Wordt gebruikt voor structured outputs (client.ts) en om het antwoord te controleren.
 */
export function answerSchema(c: DoubtCase) {
  const labels = c.candidates.map((x) => x.label) as [CaseLabel, ...CaseLabel[]];
  return z.object({
    choice: z.enum(labels).nullable(),
    confidence: z.enum(CONFIDENCE),
    reason: z.string(),
  });
}

export type Answer = { choice: CaseLabel | null; confidence: Confidence; reason: string };

// ---------- Reden controleren ----------

/** Woorden en patronen die de boekhouder niet mag zien: ze verwijzen naar de vraag of naar de code. */
const REASON_FORBIDDEN: { name: string; pattern: RegExp }[] = [
  { name: "regel + cijfer", pattern: /\bregel\s*\d/i },
  { name: "kandidaat", pattern: /\bkandida(at|ten)\b/i },
  { name: "anker", pattern: /\banker\b/i },
  { name: "labels", pattern: /\b[A-E]\s*(en|of|,|\/)\s*[A-E]\b/ }, // "A en D", "B of C"
  { name: "veldnaam", pattern: /\b(bevatAnker|dagenVoorBetaling|partijsoort|feiten|choice|confidence|score)\b/i },
  { name: "lege reden", pattern: /^\s*$/ },
];

/** Problemen in een reden van Claude; leeg = bruikbaar op het dashboard. */
export function reasonProblems(reason: string): string[] {
  return REASON_FORBIDDEN.filter((f) => f.pattern.test(reason)).map((f) => f.name);
}
