'use strict';
/*
 * Automatické ověření akceptačních kritérií (kap. 6 Ú5) nad doménovou logikou.
 * Spuštění: npm test  (používá dočasný adresář s daty, nesahá na data/)
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nastup-test-'));
const store = require('../lib/store');
const clock = require('../lib/clock');
const S = require('../lib/service');
const { USERS } = require('../lib/catalog');
const [HR, IT, COORD] = USERS;

store.load();
store.reset();

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}
const throwsStatus = (fn, status) => { try { fn(); } catch (e) { assert.strictEqual(e.status, status, e.message); return e; } throw new Error('Očekávána chyba ' + status); };

const valid = {
  titul: '', rodneCislo: '900101/0007', statniObcanstvi: 'Česká republika', telefon: '+420 777 123 456', email: 'jan@example.com',
  ulice: 'Hlavní 1', obec: 'Hradec Králové', psc: '500 03', cisloUctu: '19-2000145399/0800', pojistovna: '111',
  nouzovyKontakt: 'Eva Nová', nouzovyTelefon: '777 111 222', souhlas: true
};
const newCase = (extra) => S.createCase(HR, { identityVerified: true, firstName: 'Jan', lastName: 'Nový', personalEmail: 'jan@example.com', position: 'Účetní', department: 'Ekonomické oddělení', startDate: '2027-01-04', ...extra });

console.log('Akceptační kritéria:');

check('FR01 – odkaz se odešle e-mailem a otevře dotazník právě tohoto zaměstnance', () => {
  throwsStatus(() => newCase({ identityVerified: false }), 400);
  const r = newCase();
  const m = store.db.mail[store.db.mail.length - 1];
  assert.ok(m.link.endsWith(r.token));
  assert.strictEqual(S.getQuestionnaire(r.token).prefill.lastName, 'Nový');
});

check('FR02 – předvyplnění a nemožnost odeslat neúplný dotazník', () => {
  const r = newCase();
  const q = S.getQuestionnaire(r.token);
  assert.deepStrictEqual(Object.keys(q.prefill).sort(), ['firstName', 'lastName', 'position', 'startDate']);
  const e = throwsStatus(() => S.submitQuestionnaire(r.token, { ...valid, obec: '' }), 422);
  assert.ok(e.extra.errors.obec);
});

check('FR03 – neplatné RČ / účet / e-mail / PSČ → stav „k opravě“ s výpisem chybných polí', () => {
  const r = newCase();
  const res = S.submitQuestionnaire(r.token, { ...valid, rodneCislo: '900101/0008', cisloUctu: '124/0800', email: 'x@', psc: '0000' });
  assert.strictEqual(res.valid, false);
  assert.deepStrictEqual(Object.keys(res.errors).sort(), ['cisloUctu', 'email', 'psc', 'rodneCislo']);
  const d = S.hrDetail(r.id);
  assert.strictEqual(d.qState, 'k opravě');
});

check('FR04 – zaměstnanec mění jen označená pole, kontrola proběhne znovu', () => {
  const r = newCase();
  S.submitQuestionnaire(r.token, { ...valid, psc: '0000' });
  const { token } = S.requestCorrection(HR, r.id, ['psc'], 'Opravte PSČ');
  const before = S.hrDetail(r.id).autoChecks.length;
  S.submitQuestionnaire(token, { ...valid, psc: '500 02', obec: 'Jiná obec' });
  const d = S.hrDetail(r.id);
  assert.strictEqual(d.submission.obec, 'Hradec Králové'); // neoznačené pole se nezměnilo
  assert.strictEqual(d.submission.psc, '500 02');
  assert.strictEqual(d.autoChecks.length, before + 1);
  assert.strictEqual(d.status, 'submitted');
});

let flow;
check('FR05 – údaje v HRIS shodné s dotazníkem bez ručního přepisu', () => {
  flow = newCase({ firstName: 'Petr', lastName: 'Tok', position: 'Vývojář', department: 'IT vývoj' });
  S.submitQuestionnaire(flow.token, valid);
  const r = S.approve(HR, flow.id);
  flow.ticketId = r.ticketId;
  const h = S.hrDetail(flow.id).hris;
  Object.keys(valid).filter(k => k !== 'souhlas').forEach(k => assert.strictEqual(h.personal[k], valid[k], k));
  assert.strictEqual(h.status, 'údaje uloženy');
  assert.strictEqual(h.personal.datumNarozeni, '1990-01-01');
});

check('FR06 / NFR01 – ticket vznikne do 1 min a obsahuje jméno, pozici, oddělení, nástup a čas', () => {
  const t = S.itView(flow.ticketId);
  ['name', 'position', 'department', 'startDate', 'createdAt'].forEach(k => assert.ok(t[k], k));
  const c = store.db.cases.find(x => x.id === flow.id);
  assert.ok(c.ticketLatencyMs < 60000);
  assert.strictEqual(t.state, 'waiting_delivery'); // nestandardní balíček
});

check('NFR03 – IT nevidí rodné číslo ani číslo účtu, koordinátor jen jméno, pozici a termíny', () => {
  const it = JSON.stringify(S.itView(flow.ticketId));
  assert.ok(!it.includes('900101') && !it.includes('2000145399'));
  const co = JSON.stringify(S.coordView(flow.id));
  assert.ok(!co.includes('900101') && !co.includes('2000145399') && !co.includes('jan@example.com'));
});

check('FR08 – upozornění koordinátora, pozvánka v kalendáři koordinátora i zaměstnance', () => {
  assert.ok(store.db.notifications.some(n => n.role === 'coord' && n.caseId === flow.id));
  S.coordInvite(COORD, flow.id, { start: '2027-01-04T08:00:00Z', location: 'Zasedačka' });
  const ev = store.db.calendar[store.db.calendar.length - 1];
  assert.strictEqual(ev.attendees.length, 2);
});

check('FR09 – IT potvrdí jedním krokem; vrácení HR a oprava v HRIS aktualizuje ticket', () => {
  S.itReturn(IT, flow.ticketId, ['lastName'], 'Překlep v příjmení');
  throwsStatus(() => S.itConfirm(IT, flow.ticketId), 409);
  S.hrFixHris(HR, flow.id, { lastName: 'Toků' });
  assert.strictEqual(S.itView(flow.ticketId).lastName, 'Toků');
  S.itConfirm(IT, flow.ticketId);
  assert.strictEqual(S.itView(flow.ticketId).accountData.status, 'confirmed');
});

check('FR11 – oznámení odejde až ve stavu „připraveno“ (technika i účty)', () => {
  S.itCreateAccounts(IT, flow.ticketId, 'petr.toku');
  assert.strictEqual(S.itView(flow.ticketId).readinessNotifiedAt, null);
  S.itEquipment(IT, flow.ticketId, 'order', 'OBJ-1');
  S.itEquipment(IT, flow.ticketId, 'ready');
  const t = S.itView(flow.ticketId);
  assert.strictEqual(t.state, 'ready');
  assert.ok(t.readinessNotifiedAt);
});

check('UC03 5a – školení k systémům až po předání techniky', () => {
  S.coordRecord(COORD, flow.id, 'ohs', '2027-01-04');
  throwsStatus(() => S.coordRecord(COORD, flow.id, 'training', '2027-01-04'), 409);
});

check('FR12 – předání: inventární čísla, čas, stav „předáno“ = uzavřený', () => {
  S.itHandover(IT, flow.ticketId, { inventory: { 0: 'INV-1', 1: 'INV-2', 2: 'INV-3' } });
  const t = S.itView(flow.ticketId);
  assert.strictEqual(t.state, 'handed_over');
  assert.strictEqual(t.status, 'closed');
  assert.ok(t.handover.at && t.handover.items.every(i => i.inventoryNo));
});

check('FR13 – záznam BOZP, orientace, školení a dokončení nástupu', () => {
  S.coordRecord(COORD, flow.id, 'orientation', '2027-01-04');
  S.coordRecord(COORD, flow.id, 'training', '2027-01-05');
  S.coordComplete(COORD, flow.id);
  assert.strictEqual(S.hrDetail(flow.id).hris.status, 'dokončen');
});

check('NFR04 – odkaz po odeslání ani po 7 dnech nefunguje', () => {
  throwsStatus(() => S.getQuestionnaire(flow.token), 410);
  const r = newCase();
  clock.set(Date.now() + 8 * 24 * 3600 * 1000);
  try { throwsStatus(() => S.getQuestionnaire(r.token), 410); } finally { clock.reset(); }
  throwsStatus(() => S.getQuestionnaire('cizi-token'), 404);
});

check('NFR05 – audit obsahuje uživatele, čas a původní i novou hodnotu', () => {
  const a = S.auditList('hr').find(x => x.action === 'Opraveny údaje v HRIS');
  assert.ok(a.actor && a.at);
  assert.deepStrictEqual([a.changes[0].old, a.changes[0].new], ['Tok', 'Toků']);
  const owner = S.auditList('owner').find(x => x.action === 'Opraveny údaje v HRIS');
  assert.strictEqual(owner.changes[0].new, '•••');
});

check('NFR02 – rodné číslo, číslo účtu a adresa jsou v úložišti šifrované', () => {
  const raw = fs.readFileSync(path.join(process.env.DATA_DIR, 'db.json'), 'utf8');
  ['900101/0007', '2000145399', 'Hlavní 1'].forEach(v => assert.ok(!raw.includes(v), v));
});

check('NFR10 – rozpracovaný dotazník se po vypršení odkazu smaže', () => {
  const r = newCase();
  S.saveDraft(r.token, { telefon: '777000111' });
  clock.set(Date.now() + 8 * 24 * 3600 * 1000);
  try { assert.strictEqual(S.cleanup(), 1); } finally { clock.reset(); }
  assert.strictEqual(S.hrDetail(r.id).hasDraft, false);
});

check('FR14 – metriky: doba ticketu, odložené orientace, vrácené dotazníky, opravy', () => {
  const m = S.metrics();
  assert.ok(m.ticket.count >= 1 && m.questionnaires.returned >= 1 && m.hrisCorrections.fields >= 1);
  assert.ok('share' in m.orientation && 'ftrShare' in m.questionnaires);
});

console.log(`\n${passed} kritérií splněno${process.exitCode ? ', některá selhala' : ''}.`);
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
