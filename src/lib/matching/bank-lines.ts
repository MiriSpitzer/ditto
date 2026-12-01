// src/lib/matching/bank-lines.ts
// Gedeelde logica voor regels 2 en 3: een banklijn zonder partij (op klasse 6 of op wachtrekening 499)
// tegenover een open factuur of creditnota. De regels verschillen enkel in welke rekeningen en welke
// partijen meedoen; de rest (kandidaten, score, conflicten, instructie) is hier.
//
// - Enkel 1 banklijn ↔ 1 factuur (geen sommen: kandidaten komen van alle partijen).
// - Het teken regelt wat bij elkaar past: de som van lijn en factuur moet (bijna) 0 zijn.
// - Een verschil zonder naam of referentie is toeval en valt weg (scoreBankLine geeft null).
// - Een exact bedrag zonder naam of referentie is hoogstens twijfel (requiresReview).

import {
  inDateWindow,
  scoreBankLine,
  type BankLine,
  type MatchItem,
  type MatchScore,
  type MatchSettings,
} from "./candidates";
import { formatCents, formatDate } from "./format";

export type BankLineRule = "paymentInCosts" | "suspenseAccount";

export type BankLineGroup = {
  rule: BankLineRule;
  partyKind: MatchItem["partyKind"];
  partySourceId: string;
  bankLine: BankLine;
  invoices: MatchItem[]; // altijd precies 1 (factuur of creditnota)
  alternatives: number;
  score: MatchScore;
  tie: boolean;
  requiresReview: boolean;
  instruction: string;
};

export type BankLineStats = {
  lines: number;          // banklijnen die bekeken werden
  withCandidates: number; // waarvan met minstens één kandidaat-factuur (na het weglaten van toeval)
};

/**
 * `groups`: na de conflicten binnen de regel (een lijn en een factuur elk in één groep).
 * `candidates`: alle gescoorde groepen vóór die conflicten, ook de alternatieven die wegvielen.
 */
export function matchBankLines(
  rule: BankLineRule,
  lines: BankLine[],
  invoices: MatchItem[],
  partyName: (invoice: MatchItem) => string | null,
  settings: MatchSettings,
): { groups: BankLineGroup[]; candidates: BankLineGroup[]; stats: BankLineStats } {
  const sortedLines = [...lines].sort((a, b) => a.lineKey.localeCompare(b.lineKey));
  const sortedInvoices = invoices
    .filter((i) => i.documentType === "Invoice" || i.documentType === "CreditNote")
    .sort((a, b) => a.id - b.id);

  const stats: BankLineStats = { lines: sortedLines.length, withCandidates: 0 };
  const groups: BankLineGroup[] = [];

  for (const line of sortedLines) {
    // Bedrag eerst (goedkoop), dan het datumvenster, dan scoreBankLine (laat toeval vallen).
    // Pas daarna tellen de alternatieven, zodat een toevallige kandidaat een echte niet van "uniek" afhoudt.
    const candidates = sortedInvoices.filter((inv) =>
      Math.abs(line.signedCents + inv.signedCents) <= settings.maxDifferenceCents &&
      inDateWindow(line, inv, settings) &&
      scoreBankLine({ line, invoice: inv, partyName: partyName(inv), alternatives: 0 }, settings) !== null);
    if (candidates.length === 0) continue;
    stats.withCandidates++;

    for (const inv of candidates) {
      const score = scoreBankLine(
        { line, invoice: inv, partyName: partyName(inv), alternatives: candidates.length - 1 },
        settings,
      )!; // niet null: hierboven al gecontroleerd
      groups.push({
        rule,
        partyKind: inv.partyKind,
        partySourceId: inv.partySourceId,
        bankLine: line,
        invoices: [inv],
        alternatives: candidates.length - 1,
        score,
        tie: false,
        requiresReview: score.requiresReview,
        instruction: instruction(line, inv),
      });
    }
  }

  const candidates = groups.map((g) => ({ ...g })); // kopie: resolveConflicts zet `tie` op de gekozen groepen
  return { groups: resolveConflicts(groups), candidates, stats };
}

/**
 * Een banklijn en een factuur kunnen elk maar in één groep. Hoogste score wint
 * (bij gelijke score: kleinste verschil, dan vaste volgorde op lineKey en factuur-id).
 * Botst een groep met een gekozen groep met dezelfde score, dan wordt de gekozen groep `tie`.
 */
function resolveConflicts(groups: BankLineGroup[]): BankLineGroup[] {
  const sorted = [...groups].sort((a, b) =>
    b.score.score - a.score.score ||
    Math.abs(a.score.differenceCents) - Math.abs(b.score.differenceCents) ||
    a.bankLine.lineKey.localeCompare(b.bankLine.lineKey) ||
    a.invoices[0].id - b.invoices[0].id);

  const chosen: BankLineGroup[] = [];
  const byLine = new Map<string, BankLineGroup>();
  const byInvoice = new Map<number, BankLineGroup>();
  for (const g of sorted) {
    const clashes = [byLine.get(g.bankLine.lineKey), byInvoice.get(g.invoices[0].id)]
      .filter((c): c is BankLineGroup => c !== undefined);
    if (clashes.length === 0) {
      chosen.push(g);
      byLine.set(g.bankLine.lineKey, g);
      byInvoice.set(g.invoices[0].id, g);
      continue;
    }
    for (const c of clashes) if (c.score.score === g.score.score) c.tie = true;
  }
  return chosen;
}

function instruction(line: BankLine, inv: MatchItem): string {
  const statement = [line.journalCode, line.documentNumber].filter(Boolean).join(" ");
  const party = inv.partyKind === "customer" ? "klant" : "leverancier";
  const doc = inv.documentType === "CreditNote" ? "creditnota" : "factuur";
  const diff = line.signedCents + inv.signedCents;
  const rest = diff === 0 ? "" : ` Verschil van ${formatCents(Math.abs(diff))} blijft over.`;
  return (
    `Boek de banklijn van uittreksel ${statement} (${formatDate(line.documentDate)}, ` +
    `${formatCents(Math.abs(line.signedCents))}, nu op rekening ${line.ledgerNumber}) om naar deze ${party} ` +
    `en punt af met ${doc} ${inv.identifier} (${formatDate(inv.documentDate)}, ${formatCents(Math.abs(inv.signedCents))}).${rest}`
  );
}
