# CLAUDE.md

Context en regels voor Claude Code in deze repo. Houd dit bestand kort en actueel: pas het aan zodra een beslissing of open vraag verandert.

## Project

Maatwerk voor Calculare (boekhoud- en fiscaal kantoor): een dashboard dat alle dossiers in Adsolut nakijkt en toont welke dossiers aandacht nodig hebben, zodat niemand elk dossier manueel moet openen.

**Prioriteit nummer 1 is bankmatching:** betalingen en documenten/facturen opsporen die bij elkaar horen maar nog niet gekoppeld zijn. Dit zit al in de eerste oplevering, niet in een latere fase.

De volledige opdracht staat in `docs/opdracht.pdf` (indien toegevoegd). Lees die bij twijfel over scope.

## Stack

- **Next.js (App Router) + TypeScript** (strict) voor dashboard en API-routes
- **MongoDB** als eigen database (read-model + eigen state)
- **Node-script op een cron** voor de nachtelijke sync
- **Claude via de Messages API** voor de stappen waar oordeel nodig is (korte, stateless calls)

## Architectuur

```
Adsolut API ──┐
              ├─► nachtelijke sync ─► MongoDB ─► regelmotor ─► bevindingen ─► dashboard
                      (read-only)                    │
                                                    └─► Claude: fuzzy matching, uitleg, prioritering
```

- **Sync:** leest boekingen, openstaande posten, saldi per grootboekrekening en boekjaar, klanten, leveranciers en banktransacties uit Adsolut, plus documentdata uit Clearfacts. Idempotent: opnieuw draaien mag geen dubbels geven (upsert op bron-ID).
- **Regelmotor:** deterministische regels in code op de gesyncte snapshot. Elke bevinding is reproduceerbaar.
- **Claude:** alleen voor matching op benadering, uitleg per bevinding en prioritering. Krijgt kandidaten die de code al gefilterd heeft.
- **Dashboard:** leest uitsluitend uit MongoDB, nooit live uit Adsolut.
- **Ad-hocvragen in Claude (MCP-connector):** valt voorlopig buiten deze repo, zie open vragen.

## Harde regels

1. **Bedragen en drempels horen in code, niet in een prompt.** Vergelijkingen, sommen en drempelcontroles gebeuren in TypeScript. Claude rekent niet.
2. **Drempels zijn per dossier instelbaar** (bv. de 500 euro). Nooit hardcoden; ze komen uit de database met een default.
3. **Geen autonome schrijfacties naar Adsolut.** De eerste oplevering is read-only. Een aanvaard matchingvoorstel komt op een werklijst die het kantoor zelf in Adsolut afwerkt.
4. **Geld als integer in eurocent**, nooit als float. Datums als `Date` in UTC.
5. **Toegang filteren in code**, niet via een instructie aan het model. Elke query op dossierdata filtert op de dossiers van de ingelogde gebruiker.
6. **Logging:** elke Claude-call (input-referenties, output, model) en elke beslissing op een voorstel (wie, wanneer, aanvaard/verworpen) wordt opgeslagen.
7. **GDPR:** stuur zo weinig mogelijk persoonsgegevens naar Claude. Pseudonimiseer waar het kan (interne ID's in plaats van namen/IBAN's als de matching het toelaat).
8. **Geen secrets en geen echte klantdata in de repo.** Keys in `.env.local` (staat in `.gitignore`), testdata is verzonnen of geanonimiseerd.

## Wat de bronnen toelaten

**Adsolut** (Wolters Kluwer, draait on-premise bij Calculare, API leest live op hun server)
- Lezen: bijna alle entiteiten.
- Schrijven: alleen boekingsvoorstellen (verkoop en aankoop) met goedkeuringsstatus, klanten en leveranciers.
- Niet schrijfbaar: bankmatching, boekingen, openstaande posten. Dubbels samenvoegen of verwijderen kan niet.
- Bevat de documenten zelf niet.
- De server moet 's nachts aanstaan en bereikbaar zijn voor de sync.

**Clearfacts** (voorboekhouding, publieke GraphQL-API)
- Bekend risico: er lijkt geen query te bestaan die alle documenten van een dossier oplijst, alleen opvragen per document-ID. Dit bepaalt of matching tegen documenten haalbaar is. Eerst verifiëren voor je hierop bouwt.
De data van Clearfacts komt bij Adsolut binnen. Je moet nooit naar Clearfacts gaan kijken, enkel de data uit Adsolut gebruiken.

**Rechten**
- Adsolut kent geen verantwoordelijke/inputter per dossier. Die toewijzing leeft in onze eigen database.

## Domeinbegrippen

Gebruik de Nederlandse domeintermen in UI en documentatie; code (identifiers, commits) in het Engels.

| Term | Code | Betekenis |
| --- | --- | --- |
| Dossier | `dossier` | Eén klant van het kantoor = één boekhouding in Adsolut |
| Verantwoordelijke | `responsible` | Accountant die het dossier beheert, ziet het hele dossier |
| Inputter | `inputter` | Medewerker die boekt, ziet alleen eigen dossiers |
| Openstaande post | `openItem` | Niet-afgepunte klant- of leveranciersfactuur |
| Bevinding | `finding` | Resultaat van een regel op een dossier |
| Matchingvoorstel | `matchProposal` | Voorstel "betaling X hoort bij document/factuur Y" met betrouwbaarheidsscore |
| Gezondheidsscore | `healthStatus` | `ok` / `attention` / `problem` per dossier |
| Werklijst | `worklist` | Aanvaarde voorstellen die manueel in Adsolut uitgevoerd worden |

## Controles (volgorde van bouwen)

1. **Bankmatching:** betalingen tegenover openstaande facturen, met betrouwbaarheidsscore (Adsolut)
2. **Bankmatching:** banktransactie rechtstreeks op een kostenrekening terwijl er een document met hetzelfde bedrag bestaat (Adsolut + Clearfacts, afhankelijk van het Clearfacts-risico hierboven)
3. Groot saldo op bepaalde rekeningen (wachtrekeningen, kas, 499...)
4. Aantal en ouderdom van openstaande klanten en leveranciers
5. Omzet (klasse 70) tegenover vorig boekjaar
6. Dubbele facturen: zelfde leverancier, bedrag, datum, factuurnummer
7. Dubbele klanten/leveranciers: btw-nummer, IBAN, genormaliseerde naam

Matching in twee stappen: eerst exacte en bijna-exacte kandidaten in code (bedrag, datum-venster, IBAN, gestructureerde mededeling), daarna pas Claude voor de twijfelgevallen.

## Voorgestelde mappenstructuur

```
src/
  app/              Next.js routes (dashboard, API-routes)
  lib/
    adsolut/        API-client + types
    clearfacts/     GraphQL-client + types
    db/             MongoDB-connectie, collecties, indexen
    sync/           nachtelijke sync per entiteit
    rules/          één bestand per regel, pure functies
    matching/       kandidaatselectie + Claude-stap
    llm/            Messages API-wrapper, prompts, logging
scripts/            cron-entrypoints (sync, regels draaien)
docs/               opdracht, API-notities, beslissingen
```

## Conventies

- Regels en matching zijn **pure functies** (data in, bevindingen uit) met unit tests. Geen database- of API-calls in `rules/`.
- Externe API-responses valideren aan de rand (bv. met zod) voor ze de database in gaan.
- Eén MongoDB-client hergebruiken (singleton), geen nieuwe connectie per request.
- Elk gesynct document bewaart `sourceId`, `dossierId` en `syncedAt`.
- Kleine, gerichte commits. Vraag bevestiging voor je dependencies toevoegt of het datamodel wijzigt.

## Commando's

Nog in te vullen na het scaffolden (dev, build, lint, test, sync).

## Open vragen

Niet op gokken; vraag het na of markeer met `TODO(open vraag)`.

- Wie bouwt de MCP-connector tussen de Adsolut-API en Claude: Wolters Kluwer of wij?
- Authenticatie en rate limits van de Adsolut-API; REST of GraphQL voor de sync?
- Kan Clearfacts documenten per dossier oplijsten (zie risico)?
- Welke rekeningen tellen voor "groot bedrag", en geldt de drempel per dossier of per rekening?
- Wat is "veel" openstaande posten: aantal, bedrag of ouderdom?
- Hoe strikt moet de afscherming per verantwoordelijke/inputter zijn? Vandaag kan iedereen in alle dossiers behalve het eigen dossier van het kantoor.
- Hosting: waar draaien app, database en cron?
- Login voor het dashboard: welke identity provider?
