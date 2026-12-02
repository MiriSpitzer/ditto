// src/lib/dashboard/visible.ts
// Welke dossiers het dashboard mag tonen. Eén plaats, zodat de afscherming per verantwoordelijke
// (harde regels 5 en 10, vanaf stap 7) hier in één keer bij komt: dan filtert deze functie op de
// dossiers van de token. Tijdens de pilot (stap 5): alle dossiers die gesynct worden.

import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { dossiers } from "@/db/schema";

export type VisibleDossier = { id: number; name: string };

export async function getVisibleDossiers(): Promise<VisibleDossier[]> {
  return db
    .select({ id: dossiers.id, name: dossiers.name })
    .from(dossiers)
    .where(eq(dossiers.syncEnabled, true))
    .orderBy(asc(dossiers.name));
}
