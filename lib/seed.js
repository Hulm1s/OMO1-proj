'use strict';
/* Ukázková data – projdou stejnou logikou jako ostrý provoz, jen s posunutými hodinami. */
const store = require('./store');
const clock = require('./clock');
const S = require('./service');
const { USERS } = require('./catalog');

const [HR, IT, COORD] = USERS;
const H = 3600 * 1000, D = 24 * H;

function rc(yymmdd, three) {
  const n9 = parseInt(yymmdd + three, 10);
  const mod = n9 % 11;
  return yymmdd + '/' + three + (mod === 10 ? 0 : mod);
}

function account(nine) {
  const w = [6, 3, 7, 9, 10, 5, 8, 4, 2];
  let base = nine;
  for (;;) {
    const digits = ('000000000' + base).slice(-9);
    const sum = w.reduce((s, x, i) => s + x * +digits[i], 0);
    const d = (11 - (sum % 11)) % 11;
    if (d < 10) return digits.replace(/^0+/, '') + d + '/0800';
    base++;
  }
}

function dateIn(days) {
  return new Date(Date.now() + days * D).toISOString().slice(0, 10);
}

function person(extra) {
  return {
    titul: '', statniObcanstvi: 'Česká republika', pojistovna: '111', souhlas: true,
    nouzovyKontakt: 'Marie Ukázková', nouzovyTelefon: '+420 603 111 222', ...extra
  };
}

function at(ms, fn) { clock.set(ms); try { return fn(); } finally { clock.reset(); } }

function seed() {
  store.reset();
  const now = Date.now();

  // 1) Dokončený nástup – vývojář (nestandardní technika, oprava údajů, odložená orientace)
  let t0 = now - 24 * D;
  const a = at(t0, () => S.createCase(HR, { firstName: 'Tomáš', lastName: 'Marek', personalEmail: 'tomas.marek@example.com', position: 'Vývojář', department: 'IT vývoj', startDate: dateIn(-10), identityVerified: true }));
  const aData = person({ rodneCislo: rc('880412', '123'), telefon: '+420 777 100 200', email: 'tomas.marek@example.com', ulice: 'Gočárova 1', obec: 'Hradec Králové', psc: '500 02', cisloUctu: account(123456780) });
  at(t0 + 20 * H, () => S.submitQuestionnaire(a.token, { ...aData, cisloUctu: '123456789/0800' })); // neprojde kontrolou → „k opravě“
  const aCorr = at(t0 + 22 * H, () => S.requestCorrection(HR, a.id, ['cisloUctu'], 'Číslo účtu nemá platný kontrolní součet, zkontrolujte jej prosím.'));
  at(t0 + 30 * H, () => S.submitQuestionnaire(aCorr.token, aData));
  const aRes = at(t0 + 32 * H, () => S.approve(HR, a.id));
  const aInv = at(t0 + 34 * H, () => S.coordInvite(COORD, a.id, { start: new Date(now - 11 * D).toISOString(), location: 'Zasedací místnost 2.07' }));
  at(t0 + 36 * H, () => S.respondInvite(aInv.token, false, 'V tento den ještě nemohu, nastupuji o den později.'));
  at(t0 + 40 * H, () => S.itConfirm(IT, aRes.ticketId));
  at(t0 + 41 * H, () => S.itCreateAccounts(IT, aRes.ticketId, 'tomas.marek'));
  at(t0 + 42 * H, () => S.itEquipment(IT, aRes.ticketId, 'order', 'OBJ-2026-0418'));
  at(t0 + 4 * D, () => S.respondInvite(S.coordInvite(COORD, a.id, { start: new Date(now - 10 * D).toISOString(), location: 'Zasedací místnost 2.07' }, true).token, true));
  at(t0 + 9 * D, () => S.itEquipment(IT, aRes.ticketId, 'ready'));
  at(t0 + 14 * D, () => S.itHandover(IT, aRes.ticketId, { inventory: { 0: 'INV-24011', 1: 'INV-24012', 2: 'INV-24013' }, at: new Date(t0 + 14 * D).toISOString() }));
  at(t0 + 14 * D + 4 * H, () => { S.coordRecord(COORD, a.id, 'ohs', dateIn(-10)); S.coordRecord(COORD, a.id, 'orientation', dateIn(-10)); });
  at(t0 + 16 * D, () => { S.coordRecord(COORD, a.id, 'training', dateIn(-8)); S.coordComplete(COORD, a.id); });

  // 2) Dokončený nástup – účetní (standardní balíček, rychlý průběh)
  t0 = now - 18 * D;
  const b = at(t0, () => S.createCase(HR, { firstName: 'Eva', lastName: 'Horáková', personalEmail: 'eva.horakova@example.com', position: 'Účetní', department: 'Ekonomické oddělení', startDate: dateIn(-7), identityVerified: true }));
  at(t0 + 5 * H, () => S.submitQuestionnaire(b.token, person({ rodneCislo: rc('925315', '014'), telefon: '+420 728 555 010', email: 'eva.horakova@example.com', ulice: 'Pražská 88', obec: 'Pardubice', psc: '530 02', cisloUctu: account(200014539), pojistovna: '207' })));
  const bRes = at(t0 + 7 * H, () => S.approve(HR, b.id));
  const bInv = at(t0 + 8 * H, () => S.coordInvite(COORD, b.id, { start: new Date(now - 7 * D).toISOString(), location: 'Zasedací místnost 1.02', hostId: 'u-coord2' }));
  at(t0 + 12 * H, () => S.respondInvite(bInv.token, true));
  at(t0 + 24 * H, () => { S.itConfirm(IT, bRes.ticketId); S.itCreateAccounts(IT, bRes.ticketId, 'eva.horakova'); });
  at(t0 + 30 * H, () => S.itEquipment(IT, bRes.ticketId, 'ready'));
  at(t0 + 11 * D, () => S.itHandover(IT, bRes.ticketId, { inventory: { 0: 'INV-23101', 1: 'INV-23102', 2: 'INV-23103', 3: 'INV-23104', 4: 'INV-23105' } }));
  at(t0 + 11 * D + 3 * H, () => { S.coordRecord(COORD, b.id, 'ohs', dateIn(-7)); S.coordRecord(COORD, b.id, 'orientation', dateIn(-7)); S.coordRecord(COORD, b.id, 'training', dateIn(-6)); S.coordComplete(COORD, b.id); });

  // 3) Probíhá příprava IT – IT vrátilo údaje, HR opravilo v HRIS
  t0 = now - 6 * D;
  const c = at(t0, () => S.createCase(HR, { firstName: 'Jakub', lastName: 'Procházka', personalEmail: 'jakub.prochazka@example.com', position: 'Obchodní zástupce', department: 'Administrativa', startDate: dateIn(5), identityVerified: true }));
  at(t0 + 10 * H, () => S.submitQuestionnaire(c.token, person({ rodneCislo: rc('950723', '456'), telefon: '+420 605 300 400', email: 'jakub.prochazka@example.com', ulice: 'Masarykova 15', obec: 'Hradec Králové', psc: '500 12', cisloUctu: account(670100223), pojistovna: '211' })));
  const cRes = at(t0 + 26 * H, () => S.approve(HR, c.id));
  at(t0 + 30 * H, () => S.itReturn(IT, cRes.ticketId, ['department'], 'Obchodní zástupce má v HRIS oddělení Administrativa – podle organizační struktury patří pod Obchod. Prosím opravit.'));
  at(t0 + 33 * H, () => S.hrFixHris(HR, c.id, { department: 'Obchod' }));
  at(t0 + 2 * D, () => S.coordInvite(COORD, c.id, { start: new Date(new Date(now + 5 * D).setHours(9, 0, 0, 0)).toISOString(), location: 'Zasedací místnost 2.07' }));
  at(t0 + 3 * D, () => S.itConfirm(IT, cRes.ticketId));

  // 4) Dotazník odeslán, čeká na kontrolu HR
  t0 = now - 2 * D;
  const d = at(t0, () => S.createCase(HR, { firstName: 'Kateřina', lastName: 'Veselá', personalEmail: 'katerina.vesela@example.com', position: 'HR specialista', department: 'Personální oddělení', startDate: dateIn(12), identityVerified: true }));
  at(t0 + 20 * H, () => S.submitQuestionnaire(d.token, person({ rodneCislo: rc('016108', '532'), telefon: '+420 736 222 333', email: 'katerina.vesela@example.com', ulice: 'Komenského 7', obec: 'Jaroměř', psc: '551 01', cisloUctu: account(550044001), pojistovna: '205' })));

  // 4b) Dotazník neprošel automatickou kontrolou – úkol pro HR „Request data correction“
  t0 = now - 3 * D;
  const f = at(t0, () => S.createCase(HR, { firstName: 'Lenka', lastName: 'Malá', personalEmail: 'lenka.mala@example.com', position: 'Asistent/ka', department: 'Administrativa', startDate: dateIn(9), identityVerified: true }));
  at(t0 + 30 * H, () => S.submitQuestionnaire(f.token, person({ rodneCislo: rc('975807', '118'), telefon: '+420 731 456 789', email: 'lenka.mala@example.com', ulice: 'Dlouhá 3', obec: 'Náchod', psc: '5470', cisloUctu: account(330012345), pojistovna: '111' })));

  // 5) Vypršelý odkaz – rozpracovaný dotazník se smaže (NFR10)
  t0 = now - 9 * D;
  const e = at(t0, () => S.createCase(HR, { firstName: 'Ondřej', lastName: 'Kučera', personalEmail: 'ondrej.kucera@example.com', position: 'Skladník', department: 'Logistika', startDate: dateIn(3), identityVerified: true }));
  at(t0 + 2 * D, () => S.saveDraft(e.token, { telefon: '+420 777 888 999' }));

  // 6) Čerstvě odeslaný odkaz – lze vyplnit ze simulované schránky
  S.createCase(HR, { firstName: 'Petra', lastName: 'Králová', personalEmail: 'petra.kralova@example.com', position: 'Grafik', department: 'Marketing', startDate: dateIn(14), identityVerified: true });

  S.cleanup();
  store.db.notifications.forEach(n => { n.read = true; });
  store.save();
}

module.exports = { seed };
