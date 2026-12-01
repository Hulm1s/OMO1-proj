'use strict';
/* Číselníky prototypu: uživatelé (firemní účty), pozice, oddělení a balíčky techniky (FR07). */

const COMPANY_DOMAIN = 'firma.test';

const USERS = [
  { id: 'u-hr', name: 'Jana Nováková', role: 'hr', email: 'jana.novakova@' + COMPANY_DOMAIN },
  { id: 'u-it', name: 'Petr Svoboda', role: 'it', email: 'petr.svoboda@' + COMPANY_DOMAIN },
  { id: 'u-coord', name: 'Lucie Dvořáková', role: 'coord', email: 'lucie.dvorakova@' + COMPANY_DOMAIN },
  { id: 'u-coord2', name: 'Tomáš Beneš', role: 'coord', email: 'tomas.benes@' + COMPANY_DOMAIN },
  { id: 'u-owner', name: 'Martin Černý', role: 'owner', email: 'martin.cerny@' + COMPANY_DOMAIN }
];

const ROLE_LABELS = {
  hr: 'HR',
  it: 'IT podpora',
  coord: 'Koordinátor nástupu',
  owner: 'Vlastník procesu',
  system: 'Systém',
  employee: 'Nový zaměstnanec'
};

const PACKAGES = {
  'STD-OFFICE': { name: 'Standardní kancelářský balíček', standard: true, items: ['Notebook 14"', 'Dokovací stanice', 'Monitor 24"', 'Klávesnice a myš', 'Headset'] },
  'STD-MOBILE': { name: 'Standardní mobilní balíček', standard: true, items: ['Notebook 14"', 'Služební mobilní telefon', 'Batoh na notebook'] },
  'STD-BASIC': { name: 'Základní provozní balíček', standard: true, items: ['Průmyslový tablet', 'Čtečka čárových kódů'] },
  'DEV-WS': { name: 'Vývojářská pracovní stanice', standard: false, items: ['Notebook 16" (32 GB RAM)', '2× monitor 27"', 'Klávesnice a myš'] },
  'DESIGN-WS': { name: 'Grafická pracovní stanice', standard: false, items: ['Grafický notebook 16"', 'Kalibrovaný monitor 27"', 'Grafický tablet'] }
};

const POSITIONS = [
  { name: 'Účetní', department: 'Ekonomické oddělení', package: 'STD-OFFICE' },
  { name: 'HR specialista', department: 'Personální oddělení', package: 'STD-OFFICE' },
  { name: 'Asistent/ka', department: 'Administrativa', package: 'STD-OFFICE' },
  { name: 'Obchodní zástupce', department: 'Obchod', package: 'STD-MOBILE' },
  { name: 'Skladník', department: 'Logistika', package: 'STD-BASIC' },
  { name: 'Vývojář', department: 'IT vývoj', package: 'DEV-WS' },
  { name: 'Grafik', department: 'Marketing', package: 'DESIGN-WS' }
];

const DEPARTMENTS = [...new Set(POSITIONS.map(p => p.department))];

function packageForPosition(position) {
  const p = POSITIONS.find(x => x.name === position);
  const code = p ? p.package : 'STD-OFFICE';
  return { code, ...PACKAGES[code] };
}

module.exports = { COMPANY_DOMAIN, USERS, ROLE_LABELS, PACKAGES, POSITIONS, DEPARTMENTS, packageForPosition };
