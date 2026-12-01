# Nástup zaměstnance – prototyp (Ú5)

Prototyp webové aplikace pro elektronický onboarding podle TO-BE modelu z Ú4 a požadavků z `instructions.txt` (FR01–FR14, NFR01–NFR10, UC01–UC03).
Bez externích závislostí – stačí Node.js 18+.

## Spuštění

```
npm start            # http://localhost:3000 (vývojový režim)
npm test             # automatické ověření akceptačních kritérií (kap. 6)
npm run cert         # vygeneruje self-signed certifikát (OpenSSL)
npm run start:https  # https://localhost:3000, HTTP :3080 jen přesměrovává (NFR02)
npm run seed         # smaže data a vytvoří znovu ukázková
```

Při prvním spuštění se vytvoří ukázkové nástupy ve všech fázích procesu.

## Role (přihlášení firemním účtem – SSO je simulováno výběrem účtu)

| Role | Co dělá |
|---|---|
| HR – Jana Nováková | zakládá nástupy (FR01), řeší dotazníky „k opravě“ (FR04), schvaluje do HRIS (FR05), opravuje údaje vrácené z IT (FR09) |
| IT – Petr Svoboda | tickety z HRIS (FR06), balíček techniky (FR07), potvrzení údajů, účty, technika, předání (FR09–FR12) |
| Koordinátor – Lucie Dvořáková / Tomáš Beneš (zástupce) | pozvánky přes sdílený kalendář, přeplánování, BOZP, orientace, školení, dokončení (FR08, FR13) |
| Vlastník procesu – Martin Černý | metriky (FR14), audit, log integrací, nastavení (FR10, simulace výpadku) |

Nový zaměstnanec se nepřihlašuje – e-maily s odkazy (dotazník, pozvánka) najdete v **Simulované e-mailové schránce** (odkaz na přihlašovací stránce).

## Architektura

- `server.js` – HTTP(S) server a REST API, řízení přístupu podle rolí (NFR03), bezpečnostní hlavičky.
- `lib/service.js` – doménová logika procesu včetně automatických kroků 5.1–5.5.
- `lib/integrations.js` – adaptéry na HRIS, helpdesk, kalendář, e-mail a adresářovou službu (NFR09). V prototypu jsou simulované; pro ostrý provoz se nahradí voláním API těchto systémů.
- `lib/store.js` – úložiště (JSON); osobní údaje a hodnoty v auditu jsou šifrované AES-256-GCM (NFR02).
- `public/shared/validation.js` – kontrola dotazníku (RČ, číslo účtu, e-mail, PSČ), sdílená serverem i prohlížečem.
- `public/` – jednostránková aplikace v češtině, responzivní (dotazník funguje i na mobilu).

## Zjednodušení prototypu

- Přihlášení firemním účtem je simulace; v ostrém provozu by šlo o SSO (např. Entra ID).
- Integrace jsou simulované nad lokálním úložištěm; v logu integrací je vidět, jaké volání API by proběhlo.
- Dostupnost 99 % (NFR06) a délku zaškolení (NFR08) prototyp neověřuje.
