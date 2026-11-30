// scripts/nightly.ts
// De nachtelijke job lokaal draaien, zonder route:
//   npx tsx --env-file=.env.local scripts/nightly.ts
// Exitcode 1 als de run faalt of minstens één dossier mislukt.

import { db } from "../db";
import { runNightly } from "../src/lib/jobs/nightly";

async function main(): Promise<number> {
  const report = await runNightly("script");
  const { dossiers, results } = report.sync;
  const seconds = ((report.finishedAt.getTime() - report.startedAt.getTime()) / 1000).toFixed(1);

  console.log(`Dossiers in Adsolut: ${dossiers.total}, nieuw: ${dossiers.created.length}` +
    (dossiers.created.length ? ` (id ${dossiers.created.join(", ")}: nog niet toegewezen)` : ""));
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

  for (const m of report.matching) {
    if (!m.ok) {
      console.log(`✖ matching dossier ${m.dossierId}: ${m.error}`);
      continue;
    }
    const r = m.result;
    console.log(
      `✔ matching dossier ${m.dossierId}: ${r.openItems} open posten (EUR) → ` +
      `voorstellen ${r.proposals}, twijfel ${r.doubts} (nieuw ${r.created}), ` +
      `opgelost ${r.resolved}, niet meer actueel ${r.stale}` +
      ` [kandidatengrens ${r.stats.candidateCapHits}×, dubbelzinnig ${r.stats.ambiguousStops}×]`,
    );
  }
  console.log(`Run ${report.runId}: ${report.status}, klaar in ${seconds}s.`);

  return report.status === "succeeded" ? 0 : 1;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((e) => {
    console.error("✖ Run mislukt:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
