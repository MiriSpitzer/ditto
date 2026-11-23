# CLAUDE.md

Context en regels voor Claude Code in deze repo. Houd dit bestand kort en actueel: pas het aan zodra een beslissing of open vraag verandert.

## Project

**Ditto**: maatwerk voor Calculare (boekhoud- en fiscaal kantoor). De naam `ditto` wordt ook gebruikt voor de database en de container.

**Scope (bijgesteld nov 2026):** Calculare wil enkel wat nu meerwaarde levert en **geen extra dashboard of tool waarop ze moeten inloggen**. Ditto doet daarom één ding: **bankmatching**. Het vangt de matches op die de matching in Adsolut zelf mist: betalingen en facturen die bij elkaar horen maar nog niet afgepunt zijn. Het resultaat is een lijst met concrete afpuntvoorstellen, die het kantoor zelf in Adsolut verwerkt.

Alles wat hier niet onder valt, is buiten scope tot Calculare er expliciet om vraagt (zie "Buiten scope"). Bouw niets "voor later".

## Stack

- **Next.js (App Router) + TypeScript** (strict). Geen UI voor het kantoor. Next.js levert: de route die de nachtelijke job start, een klein beheerscherm voor de ontwikkelaar, en later eventueel een MCP-route (optie "pull via Claude").
- **Hosting:** app, database en scheduler draaien op een remote server (Next.js als gewone Node-server, niet serverless).
- **Scheduler:** een crontab-regel op die server roept 's nachts met `curl` `POST /api/jobs/nightly` aan.
- **PostgreSQL** (17, lokaal via `docker-compose.yml`) als eigen read-model, met **Drizzle ORM**; schema in `db/schema.ts`, migraties in `drizzle/`
- **Output:** een Excel per accountant, per mail (bevestigd door Calculare, nov 2026).
- **Claude via de Messages API** voor de twijfelgevallen in de matching (fuzzy matching). Korte, stateless calls met gestructureerde JSON-output.

## Architectuur

```
Scheduler ─► POST /api/jobs/nightly ─► lib/jobs/nightly.ts
                                         │
                                         ├─ sync      Adsolut API ─► PostgreSQL
                                         ├─ matching  PostgreSQL ─► kandidaten ─► score ─► triage
                                         │                                           └─ twijfel ─► Claude ─► validatie
                                         ├─ report    voorstellen ─► Excel per ontvanger
                                         └─ mail      Excel ─► accountants
```

- **Job:** alle logica zit in `src/lib/jobs/nightly.ts`. De route (`src/app/api/jobs/nightly/route.ts`) en het script (`scripts/nightly.ts`) zijn dunne wrappers rond die functie. De route controleert een secret (`Authorization: Bearer ${CRON_SECRET}`).
- **Looptijd:** op de remote server is er geen limiet zoals bij serverless, dus de job hoeft niet opgeknipt te worden. Zorg wel dat twee runs nooit tegelijk lopen (lock, bv. een rij in `runs` met status `running`).
- **Sync:** alleen wat de matching nodig heeft (zie "Sync-scope"). Idempotent: opnieuw draaien mag geen dubbels geven (upsert op bron-ID). Incrementeel via `ModifiedSince`.
- **Matching:** zoveel mogelijk deterministisch in code, Claude alleen voor twijfelgevallen (zie "Matching in vijf stappen"). Elk voorstel is reproduceerbaar.
- **Beheerscherm (`/admin`):** alleen voor de ontwikkelaar: dossiers toewijzen aan medewerkers, drempels instellen, negeerlijst. In het begin volstaat `db:studio`.
- **Stateless voorstellen:** voorstellen worden bij elke run opnieuw berekend uit de data. Is een voorstel in Adsolut verwerkt, dan verdwijnt het na de volgende sync vanzelf. Er is dus geen goedkeuringsflow en geen statusbeheer (aanvaard/verworpen/opgelost). De enige eigen state is een **negeerlijst** voor onterechte voorstellen, plus de toewijzing van dossiers aan accountants.
- **Rapport:** leest uitsluitend uit PostgreSQL, nooit live uit Adsolut.

## Harde regels

1. **Bedragen en drempels horen in code, niet in een prompt.** Vergelijkingen, sommen en drempelcontroles gebeuren in TypeScript. Claude rekent niet.
2. **Drempels zijn per dossier instelbaar** (bv. datumvenster, maximaal verschil). Nooit hardcoden; ze komen uit de database met een default.
3. **Geen schrijfacties naar Adsolut.** Ditto is read-only. Elk voorstel bevat een concrete instructie die de inputter zelf in Adsolut uitvoert.
4. **Geld als integer in eurocent**, nooit als float. Datums als `Date` in UTC.
5. **Afscherming in code:** een rapport bevat alleen de dossiers die aan de ontvanger zijn toegewezen. Nooit een rapport naar een adres dat niet in de configuratie staat.
6. **Elk voorstel toont zijn bron:** boekingsnummers, bedragen, datums en welke regel(s) matchten. Bij twijfel "onzeker", nooit verzonnen data.
7. **Logging:** elke run (wat gesynct, hoeveel voorstellen), elk verzonden rapport (aan wie, wanneer) en elke Claude-call (input-referenties, output, model) worden opgeslagen.
8. **GDPR:** stuur zo weinig mogelijk persoonsgegevens naar Claude. Pseudonimiseer waar het kan (interne ID's in plaats van namen). Rapporten bevatten klantdata, dus versturen alleen naar interne adressen van het kantoor.
9. **Geen secrets en geen echte klantdata in de repo.** Keys in `.env.local` (staat in `.gitignore`), testdata is verzonnen of geanonimiseerd.

## Wat de bronnen toelaten

**Adsolut** (Wolters Kluwer, draait on-premise bij Calculare, API leest live op hun server)
- Lezen: bijna alle entiteiten.
- Schrijven: alleen boekingsvoorstellen (verkoop en aankoop) met goedkeuringsstatus, klanten en leveranciers.
- Niet schrijfbaar: bankmatching, boekingen, openstaande posten. Dubbels samenvoegen of verwijderen kan niet.
- Bevat de documenten zelf niet.
- De server moet 's nachts aanstaan en bereikbaar zijn voor de sync.

**Clearfacts:** de data van Clearfacts komt bij Adsolut binnen. Kijk nooit naar Clearfacts, gebruik enkel de data uit Adsolut.

## Adsolut API (geverifieerd op testdata, nov 2026)

- REST, base `https://api.adsolut.com`. OAuth2 authorization code (geen PKCE) via `lib/adsolut/oauth.ts`; access token 60 min, refresh token 1 maand sliding. Tokens lokaal in `.tokens.json` (gitignored).
- Paginering: `Limit` (max 100) + `Page`; volg `links[rel=next]` tot die ontbreekt. Bijna alles ondersteunt `ModifiedSince` (incrementele sync) en heeft `id` + `lastModified`.
- Bedragen komen als positieve double in hele centen; richting via een apart veld. Omzetten met `Math.round(x * 100)`.
- Koppel altijd op `id` (uuid), nooit op `code`/`number`/naam: `code` kan `null` zijn, `number` is onbruikbaar bij ExpertM-bron, vertaalde namen zijn vaak `null`.

| Endpoint (`/acc/v1/adm/{admId}/…` tenzij anders) | Gebruik en valkuilen |
| --- | --- |
| `/adm/v1/administrations` | Lijst dossiers; `id` = `admId` voor alle andere calls. Geen paginering (array). |
| `accountingperiods`, `financialyears` | Periodes; vorm verschilt per dossier (maand/kwartaal + 98/99 voor jaareinde). |
| `journals` | `type`: Sales/Purchases/Financial/Divers. Financial = bank én kas. Elk Financial-dagboek heeft 2 `generalLedgers` (bank/kas + wachtrekening 499000/499010), volgorde niet vast. `iban` niet altijd ingevuld. |
| `ledgers` | 600–900 per dossier. `generalLedgerType` is onbetrouwbaar: herken bank/kas/wachtrekening aan `ledgerNumber`-prefix (55/53 bank, 57 kas, 499 wacht). `ledgerNumber` is een string. |
| `invoicestates` | Opzoektabel per dossier (OK, BV, KA, DO, BT, …). Niet volledig: `ON` kwam voor in open posten zonder in de lijst te staan. |
| `customers`, `suppliers` | Naam, `vatNumber`, `bankAccounts[].iban` (vaak leeg), adres. Nodig voor partijnamen in het rapport. Veel persoonsgegevens: niet naar Claude. |
| `bookingtransactions` | Filters `Journal` (id), `FromDate`, `ToDate`, `ModifiedSince`. Bedrag op lijnniveau, richting in `lineType` `Debit`/`Credit`. Bankboeking = één uittreksel (`documentNumber`): totaallijn op 55x, een 0-lijn (negeren) en één lijn per betaling met `customer`/`supplier` + vrije `description`. Geen IBAN tegenpartij, geen gestructureerde mededeling. `matched` = factuur afgepunt (zinloos op bankboekingen); `matchIdentifier` altijd leeg. |
| `opentransactions/accountingperiods` → `opentransactions/page?Period={id}` | Openstaande posten = kern van bankmatching. Werkt zonder de POST "on demand snapshot". Per partij één item met `balanceAmount` (= debet − credit, met teken) en `openTransactions[]` met `documentType` (Invoice/CreditNote/Payment/Miscellaneous), `movementType` `Debet`/`Credit` (let op spelling, ≠ `Debit`), `ogm` (12 cijfers, soms), `dueDate`, `matchReference`. `totalItems` telt partijen, niet posten. `Scope` = Customers/Suppliers/All. `identifier` = `jaar_dagboek_docnr_volgnr` → koppeling met bookingtransaction via jaar + dagboekcode + `documentNumber` (de `id`'s verschillen). |

Niet nodig: BookingProposals (schrijven), AnalyticalPlans, CivilYears, Countries, Currencies, PostalCodes, Vat*, Health, Internal, Aggregations.

## Sync-scope

Alleen wat de matching nodig heeft, voor de geactiveerde dossiers:

- `administrations`, `accountingperiods`, `financialyears`, `journals`, `ledgers`
- `bookingtransactions` van de **Financial**-dagboeken (bank/kas, inclusief lijnen op 499 en klasse 6)
- `opentransactions` (Customers + Suppliers)
- `customers`, `suppliers` (id, naam, `vatNumber`)

Historiek: 12–18 maanden is genoeg voor matching (exacte termijn instelbaar). Geen volledige boekjaren voor analyses.

## Controles (volgorde van bouwen)

### Matching in vijf stappen (voor elke regel hetzelfde)

1. **candidates** (code): per betaling de mogelijke facturen: bedrag, datumvenster, partij.
2. **score** (code): punten voor exact bedrag, `ogm`-match, factuurnummer in de mededeling, naamovereenkomst (genormaliseerd).
3. **triage** (code): score ≥ `highThreshold` → meteen voorstel; score < `lowThreshold` → weg; daartussen → Claude. Beide drempels in `settings`, per dossier instelbaar.
4. **resolve** (Claude): krijgt één betaling + 2–5 kandidaten en kiest `candidateId | null` met `confidence` en `reason`. Claude zoekt nooit zelf en rekent niet.
5. **validate** (code): Claude's keuze moet een bestaande kandidaat zijn en het bedrag moet binnen de drempel liggen; anders "onzeker". Antwoord valideren met zod.

Claude-calls: per dossier batchen, antwoorden cachen op een hash van de input (dezelfde twijfelgevallen komen elke nacht terug), elke call loggen in `llmCalls`. Naar Claude gaan alleen omschrijvingen, bedragen, datums, kandidaatnamen en interne ID's. Geen IBAN, adres of btw-nummer; bij natuurlijke personen zoveel mogelijk enkel ID's.

### De drie regels

Belangrijk: bankboekingen hebben **geen IBAN van de tegenpartij en geen gestructureerde mededeling**. Matchen gebeurt dus op bedrag, `ogm` van de open post, documentnummer of naam in de vrije `description` en een datumvenster.

1. **Open betalingen tegenover open facturen:** een open `Payment`-post en een open `Invoice`/`CreditNote`-post van dezelfde partij, met hetzelfde bedrag (of een som van facturen), `ogm` of documentnummer in de mededeling, binnen het datumvenster. *Claude bij twijfel:* deelbetalingen, één betaling voor meerdere facturen, kleine verschillen (korting, bankkosten).
2. **Betaling rechtstreeks in kosten:** een banklijn op klasse 6 (zonder partij) terwijl er een open aankoopfactuur is met hetzelfde bedrag, bij een leverancier waarvan de naam in de `description` voorkomt. Voorstel: via de leverancier boeken + afpunten. (Het restaurantvoorbeeld moet hier gevonden worden.) *Claude bij twijfel:* de leverancier herkennen uit vrije tekst (bv. `COLRUYT 1234 HALLE` ↔ "Colruyt Group NV").
3. **Wachtrekening (499):** per lijn op 499 een open factuur zoeken op bedrag, `ogm`/documentnummer in de mededeling en naam. Geen match → "vragen aan klant". *Claude bij twijfel:* vrije tekst zonder duidelijke referentie, meerdere kandidaten met hetzelfde bedrag.

Elk voorstel in het rapport: dossier, partij, bedrag, betrokken boekingen/posten, score, reden en een exacte boekingsinstructie voor de inputter. Verschillen onder de drempel (default €1) worden verborgen.

**Pilot:** 2 testdossiers, aangeleverd door Calculare. Meet het percentage terechte voorstellen. Dossiernamen en `admId`'s horen niet in de repo (zie harde regel 9).

## Buiten scope (tot Calculare erom vraagt)

Dashboard of UI voor het kantoor, login voor medewerkers, gezondheidsscore per dossier, saldo- en omzetcontroles, ouderdom openstaande posten, dubbele facturen, dubbele klanten/leveranciers, achterstandssignalen, tussentijdse cijfers (project B), schrijfacties naar Adsolut, MCP-connector (Calculare koos voor Excel per mail), Clearfacts en CodaBox.

## Domeinbegrippen

Gebruik de Nederlandse domeintermen in het rapport en de documentatie; code (identifiers, commits) in het Engels.

| Term | Code | Betekenis |
| --- | --- | --- |
| Dossier | `dossier` | Eén klant van het kantoor = één boekhouding in Adsolut |
| Verantwoordelijke | `responsible` | Accountant die het dossier beheert |
| Inputter | `inputter` | Medewerker die boekt en de voorstellen in Adsolut verwerkt |
| Openstaande post | `openItem` | Niet-afgepunte klant- of leverancierspost (factuur, creditnota, betaling) |
| Matchingvoorstel | `matchProposal` | Voorstel "betaling X hoort bij factuur Y" met betrouwbaarheidsscore en reden |
| Negeerlijst | `ignoredProposal` | Voorstellen die als onterecht gemarkeerd zijn en niet meer terugkomen |
| Rapport | `report` | Periodieke lijst met voorstellen per ontvanger |

## Voorgestelde mappenstructuur

```
db/
  schema.ts                       Drizzle-tabellen
  index.ts                        één gedeelde pg-pool
drizzle/                          gegenereerde migraties
src/
  app/
    api/jobs/nightly/route.ts     start de nachtelijke job (secret-check), dunne wrapper
    admin/                        beheerscherm, alleen voor de ontwikkelaar
  lib/
    adsolut/                      API-client, OAuth, zod-schema's, paginering
    sync/                         één bestand per entiteit + syncAll()
    matching/                     pure functies + unit tests, geen netwerk
      candidates.ts               gedeelde kandidaatselectie + scoring
      open-payments.ts            regel 1
      payment-in-costs.ts         regel 2
      suspense-account.ts         regel 3
      triage.ts                   hoog / twijfel / laag
      validate.ts                 Claude-antwoord controleren
    llm/
      client.ts                   Messages API-wrapper + logging naar llmCalls
      resolve-match.ts            prompt, JSON-schema, batching
      cache.ts                    hash van input → eerder antwoord
    report/                       Excel opbouwen per ontvanger
    mail/                         versturen
    jobs/nightly.ts               sync → matching → report → mail (de echte logica)
scripts/
  nightly.ts                      dezelfde job lokaal draaien, zonder route
  adsolut-auth.ts
  adsolut-probe.ts
docs/                             opdracht, API-notities, beslissingen
```

**Tabellen (grote lijnen):**
- Gesynct (read-model): `dossiers`, `journals`, `ledgers`, `parties` (klanten + leveranciers), `bookingLines` (alleen financiële dagboeken), `openItems`
- Eigen: `assignments` (wie krijgt welk dossier), `settings` (drempels per dossier, met default), `ignoredProposals`, `llmCalls` (log + cache), `runs` (log van elke run en elk verzonden rapport)
- Voorstellen worden niet als state bewaard; hooguit een kopie in `runs` voor de logging.

## Volgorde van bouwen

1. Sync van `opentransactions` + `parties` + `dossiers`
2. Regel 1 (eerst zonder Claude) + `scripts/nightly.ts` → eerste Excel manueel naar het kantoor
3. Claude-stap (`llm/`, triage, validatie) op regel 1
4. Sync van `bookingtransactions` (financiële dagboeken) → regels 2 en 3
5. Mail + route + scheduler
6. Beheerscherm (tot dan via `db:studio`)

## Conventies

- Matching is **pure functies** (data in, voorstellen uit) met unit tests. Geen database-, API- of Claude-calls in `matching/`; de Claude-stap wordt vanuit `jobs/nightly.ts` aangeroepen.
- Route handlers bevatten geen logica: ze roepen functies uit `src/lib/` aan.
- Externe API-responses valideren aan de rand (bv. met zod) voor ze de database in gaan.
- Eén Drizzle/pg-pool hergebruiken (`db/index.ts`), geen nieuwe connectie per run.
- Geld als `bigint`/`integer` in eurocent, datums als `timestamp with time zone`. Upsert op (`dossierId`, `sourceId`) met een unique index.
- Schemawijzigingen via `npm run db:generate` + `npm run db:migrate`, nooit handmatig in de database.
- Elke gesyncte rij bewaart `sourceId`, `dossierId` en `syncedAt`.
- Kleine, gerichte commits. Vraag bevestiging voor je dependencies toevoegt (bv. een Excel- of mailbibliotheek) of het datamodel wijzigt.

## Commando's

Nog in te vullen na het scaffolden (dev, build, lint, test).

- Nachtelijke job lokaal: `npx tsx --env-file=.env.local scripts/nightly.ts`

- Database lokaal: `docker compose up -d`; migraties: `npm run db:generate` / `npm run db:migrate`; bekijken: `npm run db:studio`
- Adsolut-login: `npx tsx --env-file=.env.local scripts/adsolut-auth.ts` (`refresh` als argument om te verversen)
- Endpoint verkennen: `npx tsx --env-file=.env.local scripts/adsolut-probe.ts /acc/v1/adm/{admId}/journals [--examples]`. Toont veldpaden + types; ruwe response in `.api-samples/` (gitignored, echte klantdata). In Git Bash eerst `export MSYS_NO_PATHCONV=1`.

## Open vragen

Niet op gokken; vraag het na of markeer met `TODO(open vraag)`.

- Excel per mail: hoe vaak (dagelijks, wekelijks)? Hoe wordt gemaild (SMTP, Microsoft 365)?
- Wie krijgt welk dossier in zijn rapport (verantwoordelijke, inputter of beide)? Waar houdt het kantoor die toewijzing bij?
- Hoe markeert een medewerker een voorstel als onterecht zonder login (bv. een kolom in de Excel die teruggestuurd wordt, of een mail)?
- Rate limits van de Adsolut-API (auth en REST zijn opgehelderd, zie boven).
- Hoe actueel is de open-postensnapshot zonder de POST "on demand snapshot"? Moet de sync die eerst aanvragen?
- Klopt het dat niet-toegewezen CODA-bankregels op wachtrekening 499010 komen? Nog niet gezien in de testdata.
- Wat is rekening 498 die in veel aankoopboekingen (CFAK) voorkomt?
- Startwaarden voor `highThreshold` en `lowThreshold` in de triage: bepalen tijdens de pilot.

## Persoonlijke voorkeuren
- Schrijf geen code in bestanden voordat je me daar geen expliciete toestemming voor vraagt. Ik wil alle code die je schrijft nakijken. Je mag het in het bestand zetten maar ik moet bevestigen met een klik.