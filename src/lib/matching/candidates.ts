// src/lib/matching/candidates.ts
// Gedeelde bouwstenen voor de matching: kandidaatselectie, referenties in vrije tekst en scoring.
// Pure functies: geen database, API of Claude. Bedragen in eurocent, met teken (debet +, credit −).

const DAY_MS = 24 * 60 * 60 * 1000;

/** Een factuur die zo kort vóór de betaling ligt, krijgt extra punten. */
export const RECENT_DAYS = 90;

/** Kortere documentnummers ("12", "345") geven te veel toevallige treffers in vrije tekst. */
export const MIN_REFERENCE_LENGTH = 4;

/** Punten per criterium. Score = som, begrensd op 0–100. Wijzigingen hier zijn expliciet (harde regel 12). */
export const POINTS = {
  exactAmount: 50,     // som van de groep is exact 0
  smallDifference: 25, // punten bij een verschil gelijk aan maxDifferenceCents; kleiner verschil → glijdend tot exactAmount
  referenceAll: 30,    // elke factuur staat (ogm of documentnummer) in een omschrijving van de betaling(en)
  referenceSome: 15,   // een deel van de facturen
  unique: 20,          // geen andere groep voor dezelfde betaling
  recent: 10,          // alle facturen ten laatste op de betaaldatum en binnen RECENT_DAYS ervoor
  perExtraItem: -5,    // per post boven 1 betaling + 1 factuur
} as const;

export type Criterion = keyof typeof POINTS;

const LABELS: Record<Criterion, string> = {
  exactAmount: "bedrag sluit exact",
  smallDifference: "klein verschil",
  referenceAll: "factuurreferentie in omschrijving",
  referenceSome: "factuurreferentie gedeeltelijk in omschrijving",
  unique: "enige mogelijke combinatie",
  recent: "factuurdatum kort voor de betaling",
  perExtraItem: "meerdere posten",
};

/** Een open post zoals de matching hem nodig heeft (losgekoppeld van het databaseschema). */
export type MatchItem = {
  id: number; // openItems.id
  sourceId: string;
  identifier: string;
  partyKind: "customer" | "supplier";
  partySourceId: string;
  documentType: "Invoice" | "CreditNote" | "Payment" | "Miscellaneous";
  documentNumber: string;
  documentDate: Date;
  ogm: string | null;
  description: string | null;
  signedCents: number; // debet +, credit −
};

export type MatchSettings = {
  daysBefore: number;
  daysAfter: number;
  maxDifferenceCents: number;
  highThreshold: number;
  lowThreshold: number;
};

export function toSignedCents(direction: "debit" | "credit", amountCents: number): number {
  return direction === "debit" ? amountCents : -amountCents;
}

// ---------- Kandidaten ----------

/**
 * Facturen en creditnota's van dezelfde partij waarvan de documentdatum binnen het venster
 * rond de betaling valt. Het teken filteren we hier niet: een betaling kan een factuur
 * én een creditnota samen afdekken; of de som klopt, beslist de combinatiestap.
 */
export function invoiceCandidates(
  payment: MatchItem,
  items: MatchItem[],
  settings: Pick<MatchSettings, "daysBefore" | "daysAfter">,
): MatchItem[] {
  return items.filter(
    (i) =>
      (i.documentType === "Invoice" || i.documentType === "CreditNote") &&
      i.partyKind === payment.partyKind &&
      i.partySourceId === payment.partySourceId &&
      inDateWindow(payment, i, settings),
  );
}

/** Ligt de factuurdatum tussen `daysBefore` dagen vóór en `daysAfter` dagen ná de betaling (grenzen inbegrepen)? */
export function inDateWindow(
  payment: Pick<MatchItem, "documentDate">,
  invoice: Pick<MatchItem, "documentDate">,
  settings: Pick<MatchSettings, "daysBefore" | "daysAfter">,
): boolean {
  const offset = invoice.documentDate.getTime() - payment.documentDate.getTime();
  return offset >= -settings.daysBefore * DAY_MS && offset <= settings.daysAfter * DAY_MS;
}

/** Afstand in tijd tussen twee posten, om kandidaten op nabijheid te sorteren. */
export function dateDistance(a: Pick<MatchItem, "documentDate">, b: Pick<MatchItem, "documentDate">): number {
  return Math.abs(a.documentDate.getTime() - b.documentDate.getTime());
}

// ---------- Referenties in vrije tekst ----------

/** Kleine letters, zonder accenten, alles behalve letters/cijfers → één spatie, met spatie rond. */
export function normalizeText(s: string): string {
  const t = s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return ` ${t} `;
}

/**
 * Komt de factuur voor in de omschrijving van een betaling?
 * - ogm: de 12 cijfers, ongeacht opmaak ("+++123/4567/89012+++" of los).
 * - documentnummer: als heel woord (of reeks woorden), ook zonder voorloopnullen of scheidingstekens.
 */
export function mentionsInvoice(
  description: string | null,
  invoice: Pick<MatchItem, "documentNumber" | "ogm">,
): "ogm" | "documentNumber" | null {
  if (!description) return null;

  const ogm = invoice.ogm?.replace(/\D/g, "");
  if (ogm && ogm.length === 12 && description.replace(/\D/g, "").includes(ogm)) return "ogm";

  const text = normalizeText(description);
  for (const v of documentNumberVariants(invoice.documentNumber)) {
    if (text.includes(` ${v} `)) return "documentNumber";
  }
  return null;
}

function documentNumberVariants(documentNumber: string): string[] {
  const norm = normalizeText(documentNumber).trim();
  const variants = new Set([
    norm, // "2026 0123"
    norm.split(" ").map((p) => (/^\d+$/.test(p) ? p.replace(/^0+(?=\d)/, "") : p)).join(" "), // "2026 123"
    norm.replace(/ /g, ""), // "20260123"
  ]);
  return [...variants].filter((v) => v.replace(/ /g, "").length >= MIN_REFERENCE_LENGTH);
}

// ---------- Score ----------

export type ScoreDetail = { criterion: Criterion; points: number };

export type MatchScore = {
  score: number;
  differenceCents: number; // som met teken; 0 = sluit exact
  details: ScoreDetail[];
};

/**
 * Score voor een groep (betalingen + facturen/creditnota's) van één partij.
 * `alternatives` = aantal andere groepen die voor dezelfde betaling(en) gevonden werden.
 * `null` als het verschil groter is dan maxDifferenceCents: dan is het geen kandidaat.
 */
export function scoreMatch(
  group: { payments: MatchItem[]; invoices: MatchItem[]; alternatives: number },
  settings: Pick<MatchSettings, "maxDifferenceCents">,
): MatchScore | null {
  const { payments, invoices, alternatives } = group;
  if (payments.length === 0 || invoices.length === 0) return null;

  const differenceCents = [...payments, ...invoices].reduce((sum, i) => sum + i.signedCents, 0);
  if (Math.abs(differenceCents) > settings.maxDifferenceCents) return null;

  const details: ScoreDetail[] = [];
  const add = (criterion: Criterion, points: number = POINTS[criterion]) => details.push({ criterion, points });

  if (differenceCents === 0) add("exactAmount");
  else add("smallDifference", differencePoints(differenceCents, settings.maxDifferenceCents));

  const referenced = invoices.filter((inv) => payments.some((p) => mentionsInvoice(p.description, inv)));
  if (referenced.length === invoices.length) add("referenceAll");
  else if (referenced.length > 0) add("referenceSome");

  if (alternatives === 0) add("unique");

  const firstPayment = Math.min(...payments.map((p) => p.documentDate.getTime()));
  if (invoices.every((inv) => {
    const before = firstPayment - inv.documentDate.getTime();
    return before >= 0 && before <= RECENT_DAYS * DAY_MS;
  })) add("recent");

  const extra = payments.length + invoices.length - 2;
  if (extra > 0) add("perExtraItem", POINTS.perExtraItem * extra);

  const total = details.reduce((sum, d) => sum + d.points, 0);
  return { score: Math.max(0, Math.min(100, total)), differenceCents, details };
}

/**
 * Glijdende schaal: een verschil van enkele centen (afronding) telt bijna als exact,
 * een verschil gelijk aan maxDifferenceCents krijgt POINTS.smallDifference.
 * Voorbeeld met max €1: 1 cent → 50, 48 cent → 38, 100 cent → 25.
 */
function differencePoints(differenceCents: number, maxDifferenceCents: number): number {
  const share = Math.abs(differenceCents) / maxDifferenceCents; // 0 < share ≤ 1 (scoreMatch filtert groter)
  return Math.round(POINTS.exactAmount - (POINTS.exactAmount - POINTS.smallDifference) * share);
}

/** Leesbare reden voor het dashboard, bv. "bedrag sluit exact, enige mogelijke combinatie". */
export function describeScore(details: ScoreDetail[]): string {
  return details.map((d) => LABELS[d.criterion]).join(", ");
}
