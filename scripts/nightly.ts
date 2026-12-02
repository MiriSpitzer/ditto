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
      `voorstellen ${r.proposals} (via Claude ${r.viaClaude}), twijfel ${r.doubts}, afgewezen door Claude ${r.rejected} ` +
      `(nieuw ${r.created}), ` +
      `opgelost ${r.resolved}, niet meer actueel ${r.stale}`,
    );
    console.log(
      `  regel 1: ${r.perRule.openPayments} groepen [kandidatengrens ${s1.candidateCapHits}×, dubbelzinnig ${s1.ambiguousStops}×, deelbetalingen ${s1.partials}]; ` +
      `regel 2: ${r.perRule.paymentInCosts} groepen [${s2.lines} lijnen klasse 6, ${s2.withCandidates} met kandidaat]; ` +
      `regel 3: ${r.perRule.suspenseAccount} groepen [${s3.lines} lijnen op 499, ${s3.withCandidates} met kandidaat]; ` +
      `conflicten tussen regels: ${r.stats.conflicts.conflicts} (weggevallen ${r.stats.conflicts.dropped}, betwist ${r.stats.conflicts.contested}); ` +
      `weggelaten door ✗: ${r.stats.rejectedByFeedback}`,
    );
    const dist = Object.entries(r.doubtCases.byCandidateCount).map(([n, c]) => `${c}× ${n}`).join(", ");
    const c = r.doubtCases.claude;
    console.log(
      `  twijfelgevallen voor Claude: ${r.doubtCases.cases}${dist ? ` (kandidaten per geval: ${dist})` : ""}; ` +
      `beantwoord ${c.answered} (uit cache ${c.fromCache}), kandidaat gekozen ${c.chosen} (waarvan high ${c.high}), ` +
      `mislukt ${c.failed}, overgeslagen ${c.skipped}`,
    );
    const v = r.doubtCases.validation;
    const inv = Object.entries(v.invalid).map(([k, n]) => `${n}× ${k}`).join(", ");
    console.log(
      `  controle: via Claude ${v.promoted}, afgewezen ${v.rejected}, weggevallen ${v.dropped}, ` +
      `twijfel vervangen door Claude's alternatief ${v.swapped} (geblokkeerd ${v.swapBlocked})` +
      `${inv ? `, high-keuze niet aanvaard: ${inv}` : ""}`,
    );
  }
  const cl = report.claude;
  console.log(
    `Claude: ${cl.calls} calls, ${cl.cacheHits} uit cache, ${cl.skipped} overgeslagen; ` +
    `tokens in ${cl.inputTokens}, uit ${cl.outputTokens}, cache ${cl.cacheReadTokens}/${cl.cacheWriteTokens}; ` +
    `kost ± $${(cl.costMicroUsd / 1_000_000).toFixed(2)}${cl.message ? ` — ${cl.message}` : ""}`,
  );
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
