// src/lib/matching/format.ts
// Opmaak voor instructies en het dashboard. Geen floats: bedragen blijven eurocent tot de laatste stap.

/** Eurocent → "€ 1.210,05". */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}€ ${euros},${String(abs % 100).padStart(2, "0")}`;
}

/** dd/mm/jjjj in UTC (datums zijn middernacht UTC). */
export function formatDate(d: Date): string {
  const iso = d.toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}
