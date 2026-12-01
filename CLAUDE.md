# CLAUDE.md

Context en regels voor Claude Code in deze repo. Houd dit bestand kort en actueel: pas het aan zodra een beslissing of open vraag verandert.

## Project

**Ditto**: maatwerk voor Calculare (boekhoud- en fiscaal kantoor). De naam `ditto` wordt ook gebruikt voor de database en de container.

**Scope (bijgesteld nov 2026):** Calculare wil enkel wat nu meerwaarde levert, eenvoudig blijft en **geen extra werk of login** vraagt. Ditto doet daarom één ding: **bankmatching**. Het vangt de matches op die de matching in Adsolut zelf mist: betalingen en facturen die bij elkaar horen maar nog niet afgepunt zijn. Het resultaat is een lijst met concrete afpuntvoorstellen, die het kantoor zelf in Adsolut verwerkt.

**Levering (gewijzigd 24 nov 2026):** geen Excel meer, maar een mail met een **persoonlijke link naar een zeer eenvoudig dashboard**, zonder login. Het dashboard toont enkel de dossiers van die verantwoordelijke en per dossier de matchvoorstellen. Wie het nakijkt, duidt per voorstel aan of het klopte. Die feedback maakt de matching beter. Verantwoordelijken zijn hoofdaccountants en sturen de mail waarschijnlijk door naar een medewerker: de link moet dan gewoon blijven werken.

Alles wat hier niet onder valt, is buiten scope tot Calculare er expliciet om vraagt (zie "Buiten scope"). Bouw niets "voor later".

## Stack

- **Next.js (App Router) + TypeScript** (strict). Next.js levert: de route die de nachtelijke job start, het dashboard via persoonlijke link (`/r/[token]`), een klein beheerscherm voor de ontwikkelaar, en later eventueel een MCP-route (optie "pull via Claude").
- **Hosting:** app, database en scheduler draaien op een remote server (Next.js als gewone Node-server, niet serverless).
- **Scheduler:** een crontab-regel op die server roept 's nachts met `curl` `POST /api/jobs/nightly` aan.
- **PostgreSQL** (17, lokaal via `docker-compose.yml`) als eigen read-model, met **Drizzle ORM**; schema in `db/schema.ts`, migraties in `drizzle/`
- **Output:** per verantwoordelijke een mail met een persoonlijke link naar het dashboard (frequentie wekelijks of maandelijks, nog te beslissen). Vervangt de eerder afgesproken Excel per mail.
- **Claude via de Messages API** voor de twijfelgevallen in de matching (fuzzy matching). Korte, stateless calls met gestructureerde JSON-output.

## Architectuur

```
Scheduler ─► POST /api/jobs/nightly ─► lib/jobs/nightly.ts
                                         │
                                         ├─ sync      Adsolut API ─► PostgreSQL
                                         ├─ matching  PostgreSQL ─► kandidaten ─► score ─► triage
                                         │                                           └─ twijfel ─► Claude ─► validatie
                                         ├─ proposals voorstellen ─► PostgreSQL (met vaste fingerprint)
                                         └─ mail      link per verantwoordelijke (periodiek, niet elke nacht)

Mail ─► /r/[token] ─► dashboard (eigen dossiers + voorstellen) ─► feedback ✓/✗/twijfel ─► PostgreSQL
Sync ─► impliciete feedback: is het voorstel intussen in Adsolut afgepunt?
```

- **Job:** alle logica zit in `src/lib/jobs/nightly.ts`. De route (`src/app/api/jobs/nightly/route.ts`) en het script (`scripts/nightly.ts`) zijn dunne wrappers rond die functie. De route controleert een secret (`Authorization: Bearer ${CRON_SECRET}`).
- **Looptijd:** op de remote server is er geen limiet zoals bij serverless, dus de job hoeft niet opgeknipt te worden. Zorg wel dat twee runs nooit tegelijk lopen (lock: een rij in `runs` met status `running`, afgedwongen met een partial unique index; een `running`-rij ouder dan 6 uur geldt als afgebroken).
- **Sync:** alleen wat de matching nodig heeft (zie "Sync-scope"). Idempotent: opnieuw draaien mag geen dubbels geven (upsert op bron-ID). Incrementeel via `ModifiedSince`.
- **Matching:** zoveel mogelijk deterministisch in code, Claude alleen voor twijfelgevallen (zie "Matching in vijf stappen"). Elk voorstel is reproduceerbaar.
- **Beheerscherm (`/admin`):** alleen voor de ontwikkelaar: dossiers toewijzen, drempels instellen, links intrekken, feedback bekijken. In het begin volstaat `db:studio`.
- **Voorstellen met vaste identiteit:** voorstellen worden bij elke run opnieuw berekend uit de data, maar krijgen een **fingerprint** (hash van regel + betrokken `sourceId`'s). Zo blijft feedback aan hetzelfde voorstel hangen over runs heen. Is een voorstel in Adsolut verwerkt, dan verdwijnt het na de volgende sync van het dashboard (of verschijnt het als "opgelost"). Het dashboard toont altijd de stand van de laatste sync.
- **Feedback:** per voorstel ✓ klopt / ✗ klopt niet / twijfel, met een optionele reden en tijdstip. ✗ werkt ook als negeerlijst: dat voorstel komt niet meer terug. Feedback is anoniem per link (we weten welke link, niet welke persoon).
- **Impliciete feedback:** de sync controleert of de posten van een voorstel intussen in Adsolut zijn afgepunt, en of dat op de voorgestelde manier gebeurde. Dit is de betrouwbaarste bron, want het werkt ook als niemand op het dashboard klikt. Expliciete feedback is een bonus.
- **Nieuwe dossiers:** de sync van `administrations` detecteert dossiers zonder toewijzing. Die gaan naar één **beheerder** (niet naar alle boekhouders), die per mail een link krijgt om ze toe te wijzen. Een niet-toegewezen dossier draait wel mee in de matching, maar verschijnt bij niemand tot het toegewezen is. Kijk eerst of Adsolut zelf een veld voor de verantwoordelijke heeft: dan is toewijzen automatisch.
- **Dashboard:** leest uitsluitend uit PostgreSQL, nooit live uit Adsolut.

## Harde regels

1. **Bedragen en drempels horen in code, niet in een prompt.** Vergelijkingen, sommen en drempelcontroles gebeuren in TypeScript. Claude rekent niet.
2. **Drempels zijn per dossier instelbaar** (bv. datumvenster, maximaal verschil). Nooit hardcoden; ze komen uit de database met een default.
3. **Geen schrijfacties naar Adsolut.** Ditto is read-only. Elk voorstel bevat een concrete instructie die de inputter zelf in Adsolut uitvoert.
4. **Geld als integer in eurocent**, nooit als float. Datums als `Date` in UTC.
5. **Afscherming in code:** een link toont alleen de dossiers die aan die verantwoordelijke zijn toegewezen. Elke query op dossierdata filtert op de dossiers van de token. Nooit een mail naar een adres dat niet in de configuratie staat.
6. **Elk voorstel toont zijn bron:** boekingsnummers, bedragen, datums en welke regel(s) matchten. Bij twijfel "onzeker", nooit verzonnen data.
7. **Logging:** elke run (wat gesynct, hoeveel voorstellen), elk gebruik van een link (wanneer, user agent), elke feedback en elke Claude-call (input-referenties, output, model) worden opgeslagen.
8. **GDPR:** stuur zo weinig mogelijk persoonsgegevens naar Claude. Pseudonimiseer waar het kan (interne ID's in plaats van namen). Het dashboard toont klantdata, dus mails alleen naar interne adressen van het kantoor en hosting in de EU.
9. **Geen secrets en geen echte klantdata in de repo.** Keys in `.env.local` (staat in `.gitignore`), testdata is verzonnen of geanonimiseerd.
10. **De link is een sleutel.** Wie de link heeft, ziet de dossiers (ook na doorsturen, en dat is gewenst). Daarom:
    - token: minstens 32 bytes cryptografisch willekeurig (`crypto.randomBytes`), base64url. Nooit een id, naam of iets raadbaars. In de database alleen een **hash** van de token bewaren.
    - geldig tot de volgende mail (plus een korte overlap), niet korter: een doorgestuurde oude mail moet nog even werken.
    - intrekbaar per link vanuit `/admin`.
    - HTTPS, `noindex`/`X-Robots-Tag`, geen token in logs of analytics, `Referrer-Policy: no-referrer`, rate limiting op `/r/*`.
11. **Feedback alleen via POST.** Nooit een actie achter een link in de mail of een GET-request: mailscanners (bv. Microsoft Safe Links) openen elke link automatisch. De mail bevat alleen de link naar het dashboard; feedback is altijd een bewuste klik op de pagina.
12. **Claude leert niet vanzelf.** Feedback wordt gebruikt via code: (a) terugkerende patronen worden regels of scorepunten, (b) bevestigde en afgewezen voorbeelden per dossier gaan als few-shot mee in de prompt bij twijfelgevallen, (c) `highThreshold`/`lowThreshold` worden bijgesteld op basis van het percentage terechte voorstellen. Elke aanpassing is expliciet en controleerbaar.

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
| `opentransactions/accountingperiods` → `opentransactions/page?Period={id}` | Openstaande posten = kern van bankmatching. Werkt zonder de POST "on demand snapshot". Per partij één item met `balanceAmount` (= debet − credit, met teken) en `openTransactions[]` met `documentType` (Invoice/CreditNote/Payment/Miscellaneous), `movementType` `Debet`/`Credit` (let op spelling, ≠ `Debit`), `ogm` (12 cijfers, soms), `dueDate`, `matchReference`. `totalItems` telt geen partijen en geen posten (601 bij 317 partijen / 1422 posten): niet gebruiken. Pagina's bevatten vaak veel minder dan `Limit` items (bv. 28 bij `Limit=100`): altijd `links[rel=next]` volgen, nooit stoppen op een korte pagina. De `next`-link laat `Scope` weg, maar geeft hetzelfde resultaat als expliciet `Scope=All`. `Scope` = Customers/Suppliers/All. `identifier` = `jaar_dagboek_docnr_volgnr` → koppeling met bookingtransaction via jaar + dagboekcode + `documentNumber` (de `id`'s verschillen). `ogm` komt in de testdata enkel voor bij aankoopfacturen, nooit bij verkoopfacturen. Periodevorm verschilt per dossier (maand of kwartaal). |

Niet nodig: BookingProposals (schrijven), AnalyticalPlans, CivilYears, Countries, Currencies, PostalCodes, Vat*, Health, Internal, Aggregations.

## Sync-scope

Alleen wat de matching nodig heeft, voor de geactiveerde dossiers:

- `administrations`, `accountingperiods`, `journals`, `ledgers`
- `bookingtransactions` van de **Financial**-dagboeken (bank/kas, inclusief lijnen op 499 en klasse 6)
- `opentransactions` (Customers + Suppliers)
- `customers`, `suppliers` (id, naam, `vatNumber`)

Historiek: 12–18 maanden is genoeg voor matching (exacte termijn instelbaar). Geen volledige boekjaren voor analyses.

## Controles (volgorde van bouwen)

### Matching in vijf stappen (voor elke regel hetzelfde)

1. **candidates** (code): per betaling de mogelijke facturen: bedrag, datumvenster, partij.
2. **score** (code): punten voor exact bedrag, `ogm`-match, factuurnummer in de mededeling, naamovereenkomst (genormaliseerd).
3. **triage** (code): score ≥ `highThreshold` → meteen voorstel; score < `lowThreshold` → weg; daartussen → Claude. Beide drempels in `settings`, per dossier instelbaar.
4. **resolve** (Claude): krijgt per twijfelgeval een anker (banklijn, betaling of factuur) + 1–5 kandidaten (labels A–E; A = de twijfelgroep, de rest zijn groepen uit eender welke regel die er een post mee delen) en kiest `choice` (label of `null`) met `confidence` en `reason`. Claude zoekt nooit zelf en rekent niet: verschillen, dagen en feiten berekent de code.
5. **validate** (code, `matching/validate.ts`): bij `high` moet de keuze een bestaande kandidaat zijn, het verschil binnen `maxDifferenceCents` liggen (of een deelbetaling met bewijs zijn), en mag ze niet botsen met een voorstel van de code of met een andere keuze van Claude (dan blijven beide twijfel). Anders blijft het twijfel. Het antwoord wordt ook met zod gecontroleerd.

**Uitkomst per twijfelgeval (beslist 1 dec 2026):**
- `high` + geslaagde controle → voorstel "via Claude" (`decidedBy = "claude"`); andere twijfel die een post deelt, valt weg.
- kandidaat met `medium`/`low` → blijft twijfel, met `llmCallId`. Het dashboard toont Claude's suggestie en reden; de boekhouder bevestigt met ✓/✗. Of `medium` automatisch een voorstel mag worden, beslist de feedback later (harde regel 12). Meting dossier 1: geen enkele nagaanbare `medium`/`low`-keuze was fout, maar de steekproef is klein.
- geen kandidaat (`null`) → `kind = "rejected"`: bewaard, niet op het dashboard.
- mislukt of overgeslagen → blijft twijfel zonder `llmCallId`; een volgende run probeert opnieuw.

Claude-calls: één voor één, om beurten per dossier; antwoorden cachen op een hash van prompt, model en input (dezelfde twijfelgevallen komen elke nacht terug), elke call loggen in `llmCalls`. Naar Claude gaan alleen omschrijvingen, bedragen, datums, kandidaatnamen en interne ID's. Geen IBAN, adres of btw-nummer; bij natuurlijke personen zoveel mogelijk enkel ID's.

### Claude-stap: kosten en beschikbaarheid (beslist 30 nov 2026)

Calculare mag niet onverwacht moeten bijbetalen, en Ditto mag niet vastlopen als de API niet beschikbaar is.

**Account en betaling (bij Calculare in te stellen):**
- Het API-gebruik loopt via een **Console-organisatie** (platform.claude.com) **op naam van Calculare**, niet op naam van de ontwikkelaar (hun klantdata, hun tegoed, hun afspraken met Anthropic). De ontwikkelaar is lid met een beperkte rol (bv. Developer).
- Het Team-plan dekt de API niet, maar bevat een **maandelijks API-tegoed** ($20 per Standard-seat, $100 per Premium-seat, samen max. $500/maand, vervalt maandelijks). De eigenaar van het Team-plan koppelt het in claude.ai (Organization settings → Billing → API credits → Link organization) aan de Console-organisatie.
- **Geen gekochte tegoeden en geen auto-reload** (zeker in het begin): dan is het maandelijkse tegoed een harde grens. Is het op, dan stoppen de API-calls tot volgende maand; er wordt nooit iets op het Team-plan aangerekend.
- Een **aparte workspace "Ditto"** met een eigen API-key en een eigen **bestedingslimiet** (bv. $50/maand), zodat Ditto en ander API-gebruik elkaars tegoed niet opgebruiken.

**In de code:**
1. **De Claude-stap houdt de run nooit tegen.** Is het tegoed op of een limiet bereikt (400 "You have reached your specified API usage limits", 429 met `enforced_spend_limit_reached`, of een andere fout die op het tegoed wijst), dan stopt Ditto voor die nacht met Claude-calls (niet elk geval opnieuw proberen). Twijfelgevallen blijven twijfel, alle voorstellen van de code worden gewoon opgeslagen, en `runs.report` meldt "Claude niet beschikbaar". De volgende run probeert het opnieuw.
2. **Budget per run in dollar** (`CLAUDE_MAX_USD_PER_RUN` in `.env.local`, standaard 5): na elke call wordt de geschatte kost opgeteld; is de grens bereikt, dan stopt Claude voor die nacht. Gevallen gaan om beurten per dossier en binnen een dossier in vaste volgorde, zodat een laag budget niet telkens door de eerste dossiers opgebruikt wordt. De eerste run over alle dossiers wordt zo over enkele nachten gespreid; wachtende gevallen blijven twijfel tot ze aan de beurt zijn. Wat uit de cache komt, telt niet mee. Het bedrag wordt na de testrun samen met Calculare gekozen, op basis van hun maandelijkse tegoed.
3. **Verbruik meten:** tokens (input, output, cache) en de geschatte kost per call in `llmCalls`, en het totaal per run in `runs.report`.

**Beslist (30 nov 2026):**
- Model: **Claude Opus 5.5** (`claude-opus-5-5`), via `@anthropic-ai/sdk`. Eerst meten tegen de referentie; een goedkoper model pas als het even goed scoort.
- **Gewone calls**, niet de Batch API (synchroon, en de server-side fallback bij weigeringen werkt daar niet).
- Claude **mag een twijfel tot voorstel maken**, enkel bij `confidence = "high"` en een geslaagde validatie in code; zo'n voorstel is gemarkeerd als "via Claude".
- **Één call per twijfelgeval**, om beurten per dossier verwerkt: goedkoper dankzij de cache per geval, en een vergissing raakt maar één geval. Gemeten (run 29–30, dossiers 1 en 4): ±$0,016 en ±4 s per geval.
- **Velden naar Claude:** de partijnaam enkel bij regels 2/3 (bij regel 1 zijn alle kandidaten van dezelfde partij); IBAN's, rekeningnummers en e-mailadressen worden uit omschrijvingen gefilterd. Dit kost geen voorstellen: wat bepaalt hoeveel Claude kan vinden, is welke gevallen het te zien krijgt (enkel de twijfelgevallen van de code).

**Mogelijk later experiment:** Claude ook onverklaarde betalingen tonen met de open facturen van die partij (zoals de referentie in de desktop-app), met controle in code. Gaat in tegen "Claude zoekt nooit zelf"; pas na meting van de gewone Claude-stap, en enkel als het tegen de referentie meer terechte voorstellen oplevert.

### De drie regels

Belangrijk: bankboekingen hebben **geen IBAN van de tegenpartij en geen gestructureerde mededeling**. Matchen gebeurt dus op bedrag, `ogm` van de open post, documentnummer of naam in de vrije `description` en een datumvenster.

1. **Open betalingen tegenover open facturen:** een open `Payment`-post en een open `Invoice`/`CreditNote`-post van dezelfde partij, met hetzelfde bedrag (of een som van facturen), `ogm` of documentnummer in de mededeling, binnen het datumvenster. *Claude bij twijfel:* deelbetalingen, één betaling voor meerdere facturen, kleine verschillen (korting, bankkosten).
2. **Betaling rechtstreeks in kosten:** een banklijn op klasse 6 (zonder partij) terwijl er een open aankoopfactuur is met hetzelfde bedrag, bij een leverancier waarvan de naam in de `description` voorkomt. Voorstel: via de leverancier boeken + afpunten. (Het restaurantvoorbeeld moet hier gevonden worden.) *Claude bij twijfel:* de leverancier herkennen uit vrije tekst (bv. `COLRUYT 1234 HALLE` ↔ "Colruyt Group NV").
3. **Wachtrekening (499):** per lijn op 499 een open factuur (klant of leverancier) zoeken op bedrag, `ogm`/documentnummer in de mededeling en naam. Geen match → geen voorstel: Ditto stelt geen "vraag aan de klant" (beslist 30 nov 2026; het kantoor merkt zelf wanneer te veel posten openstaan). *Claude bij twijfel:* vrije tekst zonder duidelijke referentie, meerdere kandidaten met hetzelfde bedrag.

Elk voorstel op het dashboard: dossier, partij, bedrag, betrokken boekingen/posten, score, reden en een exacte boekingsinstructie voor de inputter. Verschillen onder de drempel (default €1) worden verborgen.

**Deelbetalingen (regel 1, beslist 30 nov 2026):** een betaling die elke betrokken factuur vermeldt (factuurnummer of `ogm` in de omschrijving) maar waarvan het bedrag niet sluit, wordt een voorstel met de instructie "er blijft € … open" of "er is € … te veel betaald". Zonder vermelding geen voorstel (dan is het raden). Op het dashboard worden deelbetalingen **duidelijk anders getoond** (bv. andere kleur): herkenbaar aan het criterium `partialPayment` in `proposals.scoreDetails`. De boekhouder beslist zelf wat er met het verschil gebeurt; Ditto verzint geen reden.

**Pilot:** 2 testdossiers, aangeleverd door Calculare. Meet het percentage terechte voorstellen: vóór de eerste aflevering tegen de referentiesets, daarna via de feedback van het kantoor. Dossiernamen en `admId`'s horen niet in de repo (zie harde regel 9).

**De testdossiers zijn ex-klanten** (het kantoor voert hun boekhouding niet meer): de data stopt (laatste uittreksels sep/okt 2026) en er wordt niets meer geboekt of afgepunt. Goed voor sync, matching en vergelijking met referentiesets; niet bruikbaar om impliciete feedback, de stabiliteit van open-post-id's over dagen of de werkwijze van het kantoor te testen. Openstaande posten en 499-lijnen kunnen gewoon onafgewerkt zijn omdat het werk stopte, niet omdat de matching van Adsolut ze miste.

## Buiten scope (tot Calculare erom vraagt)

Een uitgebreider dashboard dan "dossiers + voorstellen + feedback", login voor medewerkers, gezondheidsscore per dossier, saldo- en omzetcontroles, ouderdom openstaande posten, dubbele facturen, dubbele klanten/leveranciers, achterstandssignalen, tussentijdse cijfers (project B), schrijfacties naar Adsolut, MCP-connector (levering gebeurt via mail met link), Clearfacts en CodaBox.

## Domeinbegrippen

Gebruik de Nederlandse domeintermen op het dashboard en in de documentatie; code (identifiers, commits) in het Engels.

| Term | Code | Betekenis |
| --- | --- | --- |
| Dossier | `dossier` | Eén klant van het kantoor = één boekhouding in Adsolut |
| Verantwoordelijke | `responsible` | Hoofdaccountant die het dossier beheert en de mail met de link krijgt |
| Inputter | `inputter` | Medewerker die boekt en de voorstellen in Adsolut verwerkt |
| Openstaande post | `openItem` | Niet-afgepunte klant- of leverancierspost (factuur, creditnota, betaling) |
| Matchingvoorstel | `matchProposal` | Voorstel "betaling X hoort bij factuur Y" met betrouwbaarheidsscore en reden |
| Fingerprint | `fingerprint` | Vaste sleutel van een voorstel (hash van regel + betrokken posten), stabiel over runs |
| Feedback | `proposalFeedback` | ✓ / ✗ / twijfel op een voorstel; ✗ = niet meer tonen |
| Impliciete feedback | `proposalOutcome` | Wat er na het voorstel in Adsolut gebeurde (afgepunt zoals voorgesteld, anders, of niet) |
| Toegangslink | `accessLink` | Persoonlijke, intrekbare link per verantwoordelijke (token gehasht opgeslagen) |
| Beheerder | `admin` | Eén persoon bij het kantoor die nieuwe dossiers toewijst |

## Voorgestelde mappenstructuur

```
db/
  schema.ts                       Drizzle-tabellen
  index.ts                        één gedeelde pg-pool
drizzle/                          gegenereerde migraties
src/
  app/
    api/jobs/nightly/route.ts     start de nachtelijke job (secret-check), dunne wrapper
    r/[token]/                    dashboard via persoonlijke link (server components, geen login)
      actions.ts                  feedback (server action = POST)
    assign/[token]/               toewijzen van nieuwe dossiers door de beheerder
    admin/                        beheerscherm, alleen voor de ontwikkelaar
  lib/
    adsolut/                      API-client, OAuth, zod-schema's, paginering
    sync/                         één bestand per entiteit + syncAll()
    matching/                     pure functies + unit tests, geen netwerk
      candidates.ts               gedeelde kandidaatselectie, referenties, naamherkenning + scoring
      open-payments.ts            regel 1 (incl. deelbetalingen met bewijs)
      bank-lines.ts               gedeelde logica regels 2 en 3 (banklijn ↔ factuur)
      payment-in-costs.ts         regel 2
      suspense-account.ts         regel 3
      triage.ts                   hoog / twijfel / laag
      conflicts.ts                conflicten tussen regels (één post, één voorstel)
      format.ts                   bedragen en datums voor instructies
      doubt-cases.ts              twijfelgevallen met kandidaten A–E voor Claude
      validate.ts                 Claude-antwoord controleren en toepassen
    llm/
      client.ts                   calls naar Opus 5.5, foutherkenning, budget per run, om beurten per dossier
      resolve-match.ts            prompt, input per geval (gefilterd), schema van het antwoord
      cache.ts                    hash van input → eerder antwoord; log van elke call in llmCalls
    settings/                     matching-instellingen per dossier (default-rij + eigen rij)
    proposals/                    inputs voor de matching, fingerprint, opslaan, impliciete feedback (outcomes)
    links/                        tokens maken, hashen, valideren, intrekken
    feedback/                     feedback opslaan en omzetten naar voorbeelden/drempels
    mail/                         versturen (link per verantwoordelijke, toewijsmail beheerder)
    jobs/nightly.ts               sync → matching → proposals → (periodiek) mail (de echte logica)
scripts/
  nightly.ts                      dezelfde job lokaal draaien, zonder route
  adsolut-auth.ts
  adsolut-probe.ts
docs/                             opdracht, API-notities, beslissingen
```

**Tabellen (grote lijnen):**
- Gesynct (read-model): `dossiers`, `journals`, `ledgers`, `parties` (klanten + leveranciers), `bookingTransactions` + `bookingLines` (alleen financiële dagboeken, 12 maanden; lijnen worden bij elke wijziging vervangen en herkend aan `lineKey`, een sleutel op inhoud), `openItems`
- Sync-status: `syncState` (per dossier en entiteit de `ModifiedSince`-cursor; `null` = volledig ophalen). Open posten zijn een volledige snapshot per run: wat niet meer terugkomt krijgt `closedAt`.
- Eigen: `responsibles` (naam, e-mail = de configuratie van toegelaten adressen) + `dossiers.responsibleId` (nullable, één verantwoordelijke per dossier, de sync raakt het niet aan), `settings` (drempels per dossier, met default), `proposals` (voorstellen van de laatste run, op `fingerprint`; `kind` = proposal / doubt / rejected, `decidedBy` = code / claude, `llmCallId`) + `proposalItems` (per voorstel de open posten, of een banklijn via `bookingLineKey`), `proposalFeedback`, `proposalOutcomes`, `accessLinks` (hash van token, verantwoordelijke, geldig tot, ingetrokken), `linkAccessLog`, `llmCalls` (log + cache), `runs` (log van elke run + lock; verzonden mails worden niet gelogd)

## Volgorde van bouwen

1. Sync van `opentransactions` + `parties` + `dossiers` (klaar)
2. Regel 1 (eerst zonder Claude) + `scripts/nightly.ts` + `proposals` met fingerprint (klaar)
3. Sync van `journals`, `ledgers` en `bookingtransactions` (financiële dagboeken) → regels 2 en 3 (zonder Claude) + conflicten tussen regels (klaar)
4. Claude-stap (`llm/`, validatie) op de twijfelgevallen van alle drie de regels (klaar)
5. Impliciete feedback (outcomes) in de sync
6. Minimaal dashboard `/r/[token]` + feedback + `accessLinks` → **eerste link manueel naar het kantoor (pilot)**
7. Mail + route + scheduler; detectie van nieuwe dossiers + toewijsmail naar de beheerder
8. Feedback benutten (voorbeelden in de prompt, drempels bijstellen)
9. Beheerscherm (tot dan via `db:studio`)

**Eerste aflevering (beslist 26 nov 2026, volgorde bijgesteld 30 nov 2026):** Calculare krijgt pas een link als alle drie de regels werken. Ze hebben weinig tijd: de eerste aflevering moet meteen tonen dat Ditto veel tijd bespaart, en dat doet regel 1 alleen niet. Het dashboard wordt pas gebouwd als de drie regels en de Claude-stap klaar zijn. Gevolg: tot dan is er geen feedback van het kantoor en geen dashboard om voorstellen te bekijken. De kwaliteit meten we intussen tegen de referentiesets (`.api-samples/testsets/*-resultaat.md`, gitignored), en de Claude-stap start zonder few-shot voorbeelden uit feedback (harde regel 12b komt pas na de pilot).

## Conventies

- Matching is **pure functies** (data in, voorstellen uit) met unit tests. Geen database-, API- of Claude-calls in `matching/`; de Claude-stap wordt vanuit `jobs/nightly.ts` aangeroepen.
- Route handlers bevatten geen logica: ze roepen functies uit `src/lib/` aan.
- Externe API-responses valideren aan de rand (bv. met zod) voor ze de database in gaan.
- Eén Drizzle/pg-pool hergebruiken (`db/index.ts`), geen nieuwe connectie per run.
- Geld als `bigint`/`integer` in eurocent, datums als `timestamp with time zone`. Upsert op (`dossierId`, `sourceId`) met een unique index.
- Schemawijzigingen via `npm run db:generate` + `npm run db:migrate`, nooit handmatig in de database.
- Elke gesyncte rij bewaart `sourceId`, `dossierId` en `syncedAt`.
- Kleine, gerichte commits. Vraag bevestiging voor je dependencies toevoegt (bv. een mailbibliotheek) of het datamodel wijzigt.

## Commando's

Nog in te vullen na het scaffolden (dev, build, lint, test).

- Nachtelijke job lokaal: `npx tsx --env-file=.env.local scripts/nightly.ts`
- Tests: `npm test` (eenmalig) of `npm run test:watch`. Unit tests staan naast de code (`*.test.ts`), met verzonnen testdata.

- Database lokaal: `docker compose up -d`; migraties: `npm run db:generate` / `npm run db:migrate`; bekijken: `npm run db:studio`
- Adsolut-login: `npx tsx --env-file=.env.local scripts/adsolut-auth.ts` (`refresh` als argument om te verversen)
- Endpoint verkennen: `npx tsx --env-file=.env.local scripts/adsolut-probe.ts /acc/v1/adm/{admId}/journals [--examples]`. Toont veldpaden + types; ruwe response in `.api-samples/` (gitignored, echte klantdata). In Git Bash eerst `export MSYS_NO_PATHCONV=1`.

## Open vragen

Niet op gokken; vraag het na of markeer met `TODO(open vraag)`.

- Mail met link: wekelijks of maandelijks? Hoe wordt gemaild (SMTP, Microsoft 365)?
- Calculare akkoord met het dashboard via link in plaats van de Excel?
- Heeft Adsolut een veld voor de verantwoordelijke per dossier? Zo niet: waar houdt het kantoor de huidige toewijzing bij (voor de eerste vulling)?
- Wie is de beheerder die nieuwe dossiers toewijst?
- Kan de sync zien met welke post een betaling in Adsolut is afgepunt? Nodig om te weten of een voorstel "zoals voorgesteld" verwerkt werd. `matchReference` lijkt het niet te zijn: in de testdata maar 23 keer ingevuld op 2057 open posten (enkel bij betalingen en diverse). Impliciete feedback steunt dan vooral op `closedAt`.
- Domein voor de links (nog niet gekozen).
- Rate limits van de Adsolut-API (auth en REST zijn opgehelderd, zie boven).
- Hoe actueel is de open-postensnapshot zonder de POST "on demand snapshot"? Moet de sync die eerst aanvragen?
- Niet-toegewezen CODA-bankregels komen op wachtrekening 499010 ("Wachtrekening coda", gekoppeld aan de bankdagboeken): gezien in testdossier 4 (8 lijnen). Maar ook 499000 ("Wachtrekening", niet gekoppeld) wordt gebruikt, wellicht als een inputter met de hand parkeert. Regel 3 neemt daarom alle `499*`, enkel banklijnen zonder partij (technische 499-rekeningen zoals heropening of valutasaldo komen niet in bankdagboeken).
- Hoe werkt het kantoor een lijn op 499 weg: door de banklijn zelf om te boeken, of (ook) via een diverse boeking? Ditto synct enkel financiële dagboeken: een lijn die via een diverse boeking is weggewerkt, lijkt nog open. Niet te zien in de testdossiers.
- Wat is rekening 498 die in veel aankoopboekingen (CFAK) voorkomt?
- Blijft `openTransactions[].id` stabiel tussen twee snapshots? Twee runs kort na elkaar: ja (0 nieuw, 0 gesloten). Over dagen nog te bevestigen via de nachtelijke runs; veel "nieuw" én "gesloten" tegelijk = id niet stabiel → upserten op `identifier`.
- Open posten in vreemde munt (USD, GBP, DKK, … in de testdata): staat `totalAmount` dan in euro of in de vreemde munt? Tot dan negeert de matching ze.
- Twee dossiers in `administrations` geven op elke `/acc/v1`-call 404 "Failed to retrieve harbour source for administration (MasterAdministrations)". Welke dossiers zijn dat, en horen ze bij de pilot?
- Verwijderingen in Adsolut (bv. geschrapte bankboeking) zijn niet zichtbaar via `ModifiedSince`. Periodieke volledige sync die verdwenen rijen opruimt?
- Deelbetalingen in regel 1: gebouwd (met bewijs, zie hierboven). Bij de eerste aflevering bevestigen dat Calculare zulke voorstellen nuttig vindt, en niet bewust wacht met afpunten tot alles betaald is.
- Betaling bij een andere partij dan de factuur (klant betaalt via een ander bedrijf, of verkeerd geboekt): 5 rijen in de referentie van testdossier 1, waarvan 3 "hoog". Valt buiten regel 1 (enkel binnen één partij). Eigen regel met eigen risico's (koppelen over partijen heen op bedrag): pas bouwen als Calculare erom vraagt.
- Startwaarden voor `highThreshold` en `lowThreshold` in de triage: bepalen tijdens de pilot.
- Welke 1–2 **actieve** dossiers voor de pilot? Enkel daarmee ziet Calculare de tijdwinst en werkt (impliciete) feedback; de testdossiers zijn ex-klanten.
- Mag Calculare de data van ex-klanten gebruiken voor de ontwikkeling van Ditto (GDPR: ander doel dan waarvoor ze bewaard wordt)? Te beantwoorden door het kantoor.
- Claude-stap, bij Calculare: hoeveel seats (Standard/Premium) heeft hun Team-plan (= maandelijks API-tegoed)? Wie is eigenaar en kan een Console-organisatie aanmaken en koppelen? Over hoeveel actieve dossiers gaat het (kostenraming eerste run)?
- Mogen omschrijvingen met klantnamen van **actieve** dossiers naar de API van Anthropic (verwerkersovereenkomst, plaats van verwerking)? Te beslissen door het kantoor, vóór de pilot. Voor de testdossiers 1 en 4 is dat beslist (30 nov 2026): hun data mag naar de API om de Claude-stap te testen en te meten.

## Persoonlijke voorkeuren
- Schrijf geen code in bestanden voordat je me daar geen expliciete toestemming voor vraagt. Ik wil alle code die je schrijft nakijken. Je mag het in het bestand zetten maar ik moet bevestigen met een klik.