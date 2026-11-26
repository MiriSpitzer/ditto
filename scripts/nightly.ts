// scripts/nightly.ts
// De nachtelijke job lokaal draaien, zonder route:
//   npx tsx --env-file=.env.local scripts/nightly.ts
// Exitcode 1 als de run faalt of minstens één dossier mislukt.

import { db } from "../db";
import { runNightly } from "../src/lib/jobs/nightly";

async function main(): Promise<number> {
  const report = await runNightly();
  const { dossiers, results } = report.sync;
  const seconds = ((report.finishedAt.getTime() - report.startedAt.getTime()) / 1000).toFixed(1);

  console.log(`Dossiers in Adsolut: ${dossiers.total}, nieuw: ${dossiers.created.length}` +
    (dossiers.created.length ? ` (id ${dossiers.created.map((d) => d.id).join(", ")}: nog niet toegewezen)` : ""));
  if (results.length === 0) console.log("Geen dossiers met syncEnabled = true.");

  for (const r of results) {
    if (!r.ok) {
      console.log(`✖ dossier ${r.dossierId}: ${r.error}`);
      continue;
    }
    const { customers, suppliers } = r.parties;
    const o = r.openItems;
    const mode = (full: boolean) => (full ? "volledig" : "incrementeel");
    console.log(
      `✔ dossier ${r.dossierId}: ` +
      `klanten ${customers.fetched} (${mode(customers.full)}), leveranciers ${suppliers.fetched} (${mode(suppliers.full)}), ` +
      `open posten ${o.fetched} op ${o.period} (nieuw ${o.created}, heropend ${o.reopened}, gesloten ${o.closed}` +
      `${o.closeSkipped ? ", sluiten overgeslagen: lege snapshot" : ""})`,
    );
  }
  console.log(`Klaar in ${seconds}s.`);

  return results.every((r) => r.ok) ? 0 : 1;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((e) => {
    console.error("✖ Run mislukt:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
