// src/lib/proposals/inputs.ts
// Open posten uit de database → MatchItem voor de (pure) matching.
// Enkel posten die nog open zijn en in euro: voor vreemde munt is nog niet duidelijk
// of totalAmount in euro of in de vreemde munt staat (open vraag in CLAUDE.md).

import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { openItems } from "@/db/schema";
import { toSignedCents, type MatchItem } from "@/src/lib/matching/candidates";

/** Zo komt euro binnen in `currency.nameNl`. Een lege munt geldt als onbekend en doet niet mee. */
const EURO = "Euro";

export async function loadOpenMatchItems(dossierId: number): Promise<MatchItem[]> {
  const rows = await db
    .select({
      id: openItems.id,
      sourceId: openItems.sourceId,
      identifier: openItems.identifier,
      partyKind: openItems.partyKind,
      partySourceId: openItems.partySourceId,
      documentType: openItems.documentType,
      documentNumber: openItems.documentNumber,
      documentDate: openItems.documentDate,
      ogm: openItems.ogm,
      description: openItems.description,
      direction: openItems.direction,
      amountCents: openItems.amountCents,
    })
    .from(openItems)
    .where(and(
      eq(openItems.dossierId, dossierId),
      isNull(openItems.closedAt),
      eq(openItems.currency, EURO),
    ))
    .orderBy(openItems.id);

  return rows.map(({ direction, amountCents, ...rest }) => ({
    ...rest,
    signedCents: toSignedCents(direction, amountCents),
  }));
}
