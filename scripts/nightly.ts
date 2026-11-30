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
    const b = r.bookings;
    console.log(
      `  dagboeken ${r.journals.fetched} (${mode(r.journals.full)}), rekeningen ${r.ledgers.fetched} (${mode(r.ledgers.full)}), ` +
      `bankboekingen: ${b.journals} financiële dagboeken (${b.fullJournals} volledig), ` +
      `${b.fetched} uittreksels, ${b.lines} lijnen, ${b.deleted} verwijderd`,
    );
  }

  for (const m of report.matching) {
    if (!m.ok) {
      console.log(`✖ matching dossier ${m.dossierId}: ${m.error}`);
      continue;
    }
    const r = m.result;
    const s1 = r.stats.openPayments;
    const s2 = r.stats.paymentInCosts;
    const s3 = r.stats.suspenseAccount;
    console.log(
      `✔ matching dossier ${m.dossierId}: ${r.openItems} open posten (EUR) → ` +
      `voorstellen ${r.proposals}, twijfel ${r.doubts} (nieuw ${r.created}), ` +
      `opgelost ${r.resolved}, niet meer actueel ${r.stale}`,
    );
    console.log(
      `  regel 1: ${r.perRule.openPayments} groepen [kandidatengrens ${s1.candidateCapHits}×, dubbelzinnig ${s1.ambiguousStops}×, deelbetalingen ${s1.partials}]; ` +
      `regel 2: ${r.perRule.paymentInCosts} groepen [${s2.lines} lijnen klasse 6, ${s2.withCandidates} met kandidaat]; ` +
      `regel 3: ${r.perRule.suspenseAccount} groepen [${s3.lines} lijnen op 499, ${s3.withCandidates} met kandidaat]; ` +
      `conflicten tussen regels: ${r.stats.conflicts.conflicts} (weggevallen ${r.stats.conflicts.dropped}, betwist ${r.stats.conflicts.contested})`,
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
