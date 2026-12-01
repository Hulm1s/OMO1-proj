'use strict';
/* Doménová logika procesu nástupu zaměstnance (TO-BE z Ú4, use case UC01–UC03 z Ú5). */
const crypto = require('crypto');
const store = require('./store');
const clock = require('./clock');
const V = require('../public/shared/validation');
const { hris, helpdesk, calendar, mail, directory, IntegrationError } = require('./integrations');
const { POSITIONS, DEPARTMENTS, ROLE_LABELS, USERS, COMPANY_DOMAIN, packageForPosition } = require('./catalog');

const LINK_VALIDITY_MS = 7 * 24 * 3600 * 1000; // NFR04
const BASE_URL = process.env.BASE_URL || '';
const SYSTEM = { id: 'system', name: 'Systém', role: 'system' };

class AppError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

const PHASES = {
  invited: 'Čeká na vyplnění dotazníku',
  check_failed: 'Neprošel automatickou kontrolou – vyžádejte opravu',
  submitted: 'Ke kontrole HR',
  correction: 'Čeká na opravu údajů zaměstnancem',
  expired: 'Odkaz vypršel',
  it_returned: 'IT vrátilo údaje k opravě v HRIS',
  preparing: 'Příprava techniky a účtů (IT)',
  ready: 'Technika připravena, čeká na předání',
  handed_over: 'Technika předána, probíhá adaptace',
  completed: 'Nástup dokončen'
};

// Stav e-dotazníku podle datového modelu (rozpracovaný / odeslaný / k opravě / schválený)
const Q_STATES = { invited: 'rozpracovaný', expired: 'rozpracovaný (odkaz vypršel)', check_failed: 'k opravě', correction: 'k opravě', submitted: 'odeslaný', in_hris: 'schválený' };
// Stav IT ticketu podle datového modelu
const TICKET_STATES = { new: 'Nový', waiting_delivery: 'Čeká na dodání', ready: 'Připraveno', handed_over: 'Předáno (uzavřen)' };
const INVITE_STATES = { sent: 'Odesláno, čeká na potvrzení', accepted: 'Potvrzeno zaměstnancem', declined: 'Odmítnuto zaměstnancem', postponed: 'Přeplánováno' };

const HRIS_EDITABLE = { firstName: 'Jméno', lastName: 'Příjmení', position: 'Pozice', department: 'Oddělení', startDate: 'Datum nástupu' };
const PII_BASIC = new Set(['firstName', 'lastName']);
const EQUIPMENT_LABELS = { reserved: 'Rezervováno ze skladu', to_order: 'Nutná objednávka', ordered: 'Objednáno, čeká na dodání', ready: 'Připraveno k předání' };

// ---------- pomocné ----------
const db = () => store.db;
const iso = () => clock.iso();

/* NFR05: kdo, kdy, co + původní a nová hodnota. Hodnoty se ukládají šifrovaně. */
function audit(actor, action, entity, details, changes) {
  const d = db();
  const entry = { id: store.nextId('audit'), at: iso(), actor: actor.name, role: actor.role, action, entity, details: details || '' };
  if (changes && changes.length) {
    entry.changeFields = changes.map(c => c.label);
    entry.changesEnc = store.encrypt(changes);
  }
  d.audit.push(entry);
}

function auditView(a, role) {
  const out = { id: a.id, at: a.at, actor: a.actor, role: a.role, action: a.action, entity: a.entity, details: a.details };
  if (a.changesEnc) {
    const ch = store.decrypt(a.changesEnc);
    // HR vidí všechny hodnoty; ostatní role jen hodnoty, které nejsou osobními údaji (NFR03).
    out.changes = ch.map(c => (role === 'hr' || !c.pii) ? c : { ...c, old: c.old ? '•••' : '', new: c.new ? '•••' : '' });
  }
  return out;
}

function notify(role, caseId, text, userId) {
  db().notifications.push({ id: store.nextId('notif'), at: iso(), role, userId: userId || null, caseId, text, read: false });
}

function ticketLog(t, actor, text, changes) {
  t.history.push({ at: iso(), by: actor.name, role: actor.role, text });
  audit(actor, text, t.id, '', changes);
}

function getCase(id) {
  const c = db().cases.find(x => x.id === id);
  if (!c) throw new AppError(404, 'Nástup nebyl nalezen.');
  return c;
}

function getTicket(id) {
  const t = helpdesk.get(id);
  if (!t) throw new AppError(404, 'Ticket nebyl nalezen.');
  return t;
}

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');
const fullName = x => x.firstName + ' ' + x.lastName;
const contact = c => store.decrypt(c.contactEnc) || {};
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
const fmtCz = s => new Date(s).toLocaleDateString('cs-CZ');

function phaseOf(c) {
  if (c.onboarding.completedAt) return 'completed';
  if (c.status !== 'in_hris') return c.status;
  const t = helpdesk.get(c.ticketId);
  if (!t) return 'preparing';
  if (t.accountData.status === 'returned') return 'it_returned';
  if (t.status === 'closed') return 'handed_over';
  if (t.readyAt) return 'ready';
  return 'preparing';
}

// ---------- FR01: zadání nástupu, záznam v HRIS, odeslání odkazu ----------
function validateBasic(input, { requireEmail }) {
  const errors = {};
  const s = k => String(input[k] == null ? '' : input[k]).trim();
  if (!s('firstName')) errors.firstName = 'Vyplňte jméno.';
  if (!s('lastName')) errors.lastName = 'Vyplňte příjmení.';
  if (requireEmail) { const e = V.checks.email(s('personalEmail')); if (e) errors.personalEmail = e; }
  if (!POSITIONS.some(p => p.name === s('position'))) errors.position = 'Vyberte pozici ze seznamu.';
  if (!DEPARTMENTS.includes(s('department'))) errors.department = 'Vyberte oddělení ze seznamu.';
  if (!isDate(s('startDate'))) errors.startDate = 'Zadejte datum nástupu.';
  return errors;
}

function createCase(actor, input) {
  if (input.identityVerified !== true) {
    throw new AppError(400, 'Před odesláním odkazu je nutné ověřit totožnost nového zaměstnance.', { errors: { identityVerified: 'Potvrďte ověření totožnosti.' } });
  }
  const errors = validateBasic(input, { requireEmail: true });
  if (Object.keys(errors).length) throw new AppError(400, 'Formulář obsahuje chyby.', { errors });
  const basic = {
    firstName: input.firstName.trim(), lastName: input.lastName.trim(),
    position: input.position, department: input.department, startDate: input.startDate
  };
  const personalEmail = input.personalEmail.trim();
  // 5.2: záznam Zaměstnanec v HRIS vzniká už při odeslání odkazu, stav „odkaz odeslán“.
  const rec = hris.createEmployee(basic, { personalEmail }, 'odkaz odeslán');
  const c = {
    id: 'N-' + String(store.nextId('case')).padStart(3, '0'),
    createdAt: iso(),
    createdBy: actor.name,
    ...basic,
    hrisId: rec.id,
    contactEnc: store.encrypt({ personalEmail }),
    identityVerified: { by: actor.name, at: iso() },
    status: 'invited',
    link: null,
    linksIssued: 0,
    draftEnc: null,
    submissionEnc: null,
    submissions: 0,
    autoChecks: [],
    lastCheckErrors: null,
    correctionRequests: [],
    itReturns: [],
    hrisCorrections: 0,
    onboarding: { invites: [], ohsAt: null, orientationAt: null, trainingAt: null, completedAt: null }
  };
  db().cases.push(c);
  audit(actor, 'Ověřena totožnost a založen nástup', c.id, 'záznam HRIS ' + rec.id,
    Object.keys(HRIS_EDITABLE).map(k => ({ field: k, label: HRIS_EDITABLE[k], old: '', new: basic[k], pii: PII_BASIC.has(k) }))
      .concat([{ field: 'personalEmail', label: 'Osobní e-mail', old: '', new: personalEmail, pii: true }]));
  const token = issueLink(actor, c, 'full', [], '');
  store.save();
  return { id: c.id, token };
}

function issueLink(actor, c, mode, fields, note) {
  const token = newToken();
  c.link = { tokenHash: hashToken(token), issuedAt: iso(), expiresAt: new Date(clock.now() + LINK_VALIDITY_MS).toISOString(), usedAt: null, mode, fields, note };
  c.linksIssued += 1;
  c.newLinkRequestedAt = null;
  const url = BASE_URL + '/#/q/' + token;
  const expires = fmtCz(c.link.expiresAt);
  if (mode === 'full') {
    mail.send({
      to: contact(c).personalEmail,
      subject: 'Vítejte – vyplňte prosím vstupní e-dotazník',
      body: `Dobrý den, ${c.firstName},\n\ntěšíme se na Váš nástup na pozici ${c.position} dne ${fmtCz(c.startDate)}. ` +
        `Prosíme o vyplnění vstupního dotazníku. Odkaz je určen jen Vám, lze jej použít jednou a platí do ${expires}.\n\nPersonální oddělení`,
      link: url
    });
  } else {
    mail.send({
      to: contact(c).personalEmail,
      subject: 'Prosíme o opravu údajů ve vstupním dotazníku',
      body: `Dobrý den, ${c.firstName},\n\nv dotazníku je potřeba opravit tyto údaje: ${fields.map(f => V.FIELD_LABELS[f]).join(', ')}.` +
        (note ? `\nPoznámka HR: ${note}` : '') + `\nOdkaz platí do ${expires}.\n\nPersonální oddělení`,
      link: url
    });
  }
  audit(actor, mode === 'full' ? 'Odeslán odkaz na e-dotazník' : 'Odeslán odkaz na opravu údajů', c.id, 'platnost do ' + c.link.expiresAt);
  return token;
}

function resendLink(actor, caseId) {
  const c = getCase(caseId);
  if (!['invited', 'expired', 'correction'].includes(c.status)) throw new AppError(409, 'Odkaz lze znovu odeslat jen u nevyplněného nebo vypršelého dotazníku.');
  const wasCorrection = c.link && c.link.mode === 'correction';
  const token = issueLink(actor, c, wasCorrection ? 'correction' : 'full', wasCorrection ? c.link.fields : [], wasCorrection ? c.link.note : '');
  c.status = wasCorrection ? 'correction' : 'invited';
  store.save();
  return { token };
}

// ---------- UC01 / FR02–FR04: e-dotazník ----------
function caseByToken(token) {
  const h = hashToken(token);
  const c = db().cases.find(x => x.link && x.link.tokenHash === h);
  if (!c) throw new AppError(404, 'Odkaz je neplatný. Zkontrolujte, zda jste otevřeli nejnovější odkaz z e-mailu.');
  if (c.link.usedAt) throw new AppError(410, 'Tento odkaz už byl použit – dotazník byl odeslán. Pokud potřebujete údaje změnit, kontaktujte personální oddělení.');
  if (Date.parse(c.link.expiresAt) < clock.now()) throw new AppError(410, 'Platnost odkazu vypršela. Požádejte personální oddělení o zaslání nového odkazu.', { expired: true });
  return c;
}

// UC01 alternativa 1a: zaměstnanec požádá HR o nový odkaz
function requestNewLink(token) {
  const h = hashToken(token);
  const c = db().cases.find(x => x.link && x.link.tokenHash === h);
  if (!c || c.link.usedAt || Date.parse(c.link.expiresAt) >= clock.now()) throw new AppError(400, 'O nový odkaz lze požádat jen u vypršelého odkazu.');
  if (!c.newLinkRequestedAt) {
    c.newLinkRequestedAt = iso();
    notify('hr', c.id, `${fullName(c)} žádá o nový odkaz na e-dotazník (původní vypršel).`);
    audit({ name: fullName(c), role: 'employee' }, 'Žádost o nový odkaz na e-dotazník', c.id);
    store.save();
  }
  return { requestedAt: c.newLinkRequestedAt };
}

function getQuestionnaire(token) {
  const c = caseByToken(token);
  const prev = store.decrypt(c.submissionEnc);
  const draft = store.decrypt(c.draftEnc);
  let data = draft || prev || { email: contact(c).personalEmail, statniObcanstvi: 'Česká republika' };
  const errors = {};
  if (c.link.mode === 'correction' && prev) {
    data = { ...prev, ...(draft || {}) };
    (c.link.fields || []).forEach(f => { if (c.lastCheckErrors && c.lastCheckErrors[f]) errors[f] = c.lastCheckErrors[f]; });
  }
  return {
    prefill: { firstName: c.firstName, lastName: c.lastName, position: c.position, startDate: c.startDate },
    mode: c.link.mode, fields: c.link.fields, note: c.link.note, expiresAt: c.link.expiresAt,
    data, errors, draftSaved: !!draft
  };
}

function mergeForMode(c, input) {
  const clean = V.normalize(input);
  if (c.link.mode !== 'correction') return clean;
  const prev = store.decrypt(c.submissionEnc) || {};
  const merged = { ...prev };
  c.link.fields.forEach(f => { merged[f] = clean[f]; }); // FR04: měnit lze jen označená pole
  return merged;
}

function saveDraft(token, input) {
  const c = caseByToken(token);
  c.draftEnc = store.encrypt(mergeForMode(c, input));
  c.draftSavedAt = iso();
  store.save();
  return { savedAt: c.draftSavedAt };
}

function submitQuestionnaire(token, input) {
  const c = caseByToken(token);
  const data = mergeForMode(c, input);
  const employee = { name: fullName(c), role: 'employee' };

  // FR02 / UC01 4a: neúplný dotazník nelze odeslat
  const pre = V.validateQuestionnaire(data);
  if (pre.missing.length) {
    const errors = {};
    pre.missing.forEach(k => { errors[k] = pre.errors[k]; });
    throw new AppError(422, 'Vyplňte prosím všechna povinná pole – jsou zvýrazněná.', { errors });
  }

  // 5.1 Check data automatically (Business Rule Task)
  const t0 = process.hrtime.bigint();
  const result = V.validateQuestionnaire(data);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  c.autoChecks.push({ at: iso(), ok: result.ok, errorFields: Object.keys(result.errors), ms: Math.round(ms * 1000) / 1000 });

  const prev = store.decrypt(c.submissionEnc) || {};
  if (c.link.mode === 'correction') {
    const changes = c.link.fields.map(f => ({ field: f, label: V.FIELD_LABELS[f], old: prev[f], new: data[f], pii: true })).filter(x => x.old !== x.new);
    const req = c.correctionRequests[c.correctionRequests.length - 1];
    if (req) { req.resolvedAt = iso(); req.changedFields = changes.map(x => x.field); }
    audit(employee, 'Odeslány opravené údaje', c.id, changes.length ? '' : 'beze změny', changes);
  } else {
    audit(employee, 'Odeslán e-dotazník', c.id, '', V.FIELDS.filter(f => f.type !== 'checkbox').map(f => ({ field: f.key, label: f.label, old: '', new: data[f.key], pii: true })));
  }
  c.submissionEnc = store.encrypt(data);
  c.draftEnc = null;
  c.submissions += 1;
  c.submittedAt = iso();
  c.link.usedAt = iso(); // NFR04 – jednorázový odkaz

  if (!result.ok) {
    c.status = 'check_failed'; // stav „k opravě“
    c.lastCheckErrors = result.errors;
    audit(SYSTEM, 'Automatická kontrola: údaje neprošly, stav „k opravě“', c.id, 'trvání ' + ms.toFixed(2) + ' ms',
      [{ field: 'stav', label: 'Stav dotazníku', old: 'odeslaný', new: 'k opravě', pii: false }]);
    notify('hr', c.id, `${fullName(c)}: dotazník neprošel automatickou kontrolou (${Object.keys(result.errors).map(f => V.FIELD_LABELS[f]).join(', ')}). Odešlete žádost o opravu.`);
  } else {
    c.status = 'submitted';
    c.lastCheckErrors = null;
    audit(SYSTEM, 'Automatická kontrola: údaje platné', c.id, 'trvání ' + ms.toFixed(2) + ' ms');
    notify('hr', c.id, `${fullName(c)}: dotazník odeslán a prošel automatickou kontrolou, čeká na schválení.`);
  }
  store.save();
  return { ok: true, valid: result.ok, errors: result.errors, checkMs: ms };
}

// 5.1 návrh rozhraní: POST /questionnaires/{id}/validate → {valid, errors: [{field, message}]}
function validateStored(caseId) {
  const c = getCase(caseId);
  const data = store.decrypt(c.submissionEnc);
  if (!data) throw new AppError(409, 'Dotazník zatím nebyl odeslán nebo už je uložen v HRIS.');
  const r = V.validateQuestionnaire(data);
  return { valid: r.ok, errors: Object.entries(r.errors).map(([field, message]) => ({ field, message })) };
}

function requestCorrection(actor, caseId, fields, note) {
  const c = getCase(caseId);
  if (!['submitted', 'check_failed'].includes(c.status)) throw new AppError(409, 'Opravu lze vyžádat jen u odeslaného dotazníku.');
  const valid = (fields || []).filter(f => V.FIELD_LABELS[f] && f !== 'souhlas');
  if (!valid.length) throw new AppError(400, 'Označte alespoň jedno pole, které má zaměstnanec opravit.');
  const n = String(note || '').trim().slice(0, 500);
  c.correctionRequests.push({ id: c.correctionRequests.length + 1, at: iso(), by: actor.name, fields: valid, note: n, resolvedAt: null });
  c.status = 'correction';
  audit(actor, 'Vyžádána oprava údajů', c.id, n, valid.map(f => ({ field: f, label: V.FIELD_LABELS[f], old: '', new: 'k opravě', pii: false })));
  const token = issueLink(actor, c, 'correction', valid, n);
  store.save();
  return { token };
}

// ---------- 5.2 Import data to HRIS, 5.3 Create IT ticket ----------
function approve(actor, caseId) {
  const c = getCase(caseId);
  if (c.status !== 'submitted') throw new AppError(409, 'Schválit lze jen dotazník, který prošel automatickou kontrolou.');
  const data = store.decrypt(c.submissionEnc);
  const rec = hris.get(c.hrisId);
  const old = store.decrypt(rec.personalEnc) || {};
  const personal = { ...data, personalEmail: data.email, datumNarozeni: V.birthDateFromRc(data.rodneCislo) };
  hris.update(rec.id, { personalEnc: store.encrypt(personal), status: 'údaje uloženy', savedAt: iso() });
  c.approvedAt = iso();
  c.status = 'in_hris';
  c.submissionEnc = null; // HRIS je jediný zdroj údajů – kopie dotazníku se nedrží (FR05, GDPR)
  audit(actor, 'Dotazník schválen, údaje uloženy do HRIS', c.id, 'záznam ' + rec.id,
    V.FIELDS.filter(f => f.type !== 'checkbox').map(f => ({ field: f.key, label: f.label, old: old[f.key] || '', new: personal[f.key], pii: true }))
      .concat([{ field: 'stav', label: 'Stav nástupu (HRIS)', old: 'odkaz odeslán', new: 'údaje uloženy', pii: false }]));
  createTicketFromHris(c, hris.get(rec.id));
  store.save();
  return { hrisId: rec.id, ticketId: c.ticketId };
}

function ticketDataFromHris(rec) {
  return { firstName: rec.firstName, lastName: rec.lastName, name: fullName(rec), position: rec.position, department: rec.department, startDate: rec.startDate };
}

function createTicketFromHris(c, rec) {
  const t0 = clock.now();
  const pkg = packageForPosition(rec.position); // 5.4 Determine equipment package
  const login = directory.suggestLogin(rec.firstName, rec.lastName);
  const t = helpdesk.createTicket({
    caseId: c.id,
    hrisId: rec.id,
    ...ticketDataFromHris(rec),
    package: pkg,
    state: null,
    assignee: null,
    equipment: { status: pkg.standard ? 'reserved' : 'to_order', orderNo: null, orderedAt: null, deliveredAt: null },
    accountData: { status: 'pending', suggestedLogin: login, suggestedEmail: login + '@' + COMPANY_DOMAIN },
    accounts: null,
    readyAt: null,
    readinessNotifiedAt: null,
    handover: null,
    closedAt: null
  });
  c.ticketId = t.id;
  c.ticketLatencyMs = clock.now() - t0;
  ticketLog(t, SYSTEM, `Ticket vytvořen automaticky z HRIS (${rec.id}); balíček ${pkg.code} – ${pkg.standard ? 'standardní, sklad' : 'nestandardní, nutná objednávka'}`);
  refreshTicketState(t, SYSTEM);
  notify('it', c.id, `Nový ticket ${t.id}: ${t.name}, ${t.position}, nástup ${fmtCz(t.startDate)}.`);
  notify('coord', c.id, `Nový nástup: ${t.name} (${t.position}) dne ${fmtCz(t.startDate)}. Pošlete pozvánku na BOZP a orientaci.`);
  return t;
}

function refreshTicketState(t, actor) {
  const s = t.handover ? 'handed_over' : t.readyAt ? 'ready' : ['to_order', 'ordered'].includes(t.equipment.status) ? 'waiting_delivery' : 'new';
  if (s === t.state) return;
  const old = t.state;
  t.state = s;
  ticketLog(t, actor, 'Stav ticketu: ' + TICKET_STATES[s], [{ field: 'stav', label: 'Stav ticketu', old: old ? TICKET_STATES[old] : '', new: TICKET_STATES[s], pii: false }]);
}

// ---------- UC02 / FR09–FR12: IT ----------
function itConfirm(actor, ticketId) {
  const t = getTicket(ticketId);
  if (t.status !== 'open') throw new AppError(409, 'Ticket je uzavřený.');
  if (t.accountData.status !== 'pending') throw new AppError(409, t.accountData.status === 'returned' ? 'Údaje jsou vrácené HR k opravě – počkejte na opravu v HRIS.' : 'Údaje už jsou potvrzené.');
  t.accountData.status = 'confirmed';
  t.accountData.confirmedAt = iso();
  t.accountData.confirmedBy = actor.name;
  const oldAssignee = t.assignee;
  t.assignee = actor.name;
  ticketLog(t, actor, 'Předvyplněné údaje pro účty potvrzeny', [
    { field: 'accountData', label: 'Údaje pro účty', old: 'ke kontrole', new: 'potvrzeno', pii: false },
    { field: 'assignee', label: 'Řešitel', old: oldAssignee || '', new: actor.name, pii: false }
  ]);
  let autoError = null;
  if (db().settings.autoAccounts && !t.accounts) {
    try {
      createAccounts(SYSTEM, t, t.accountData.suggestedLogin, true); // 5.5 Create user accounts (FR10)
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      autoError = e.message;
      ticketLog(t, SYSTEM, 'Automatické založení účtů selhalo – záložní postup: ruční založení (NFR06)');
      notify('it', t.caseId, `${t.id}: automatické založení účtů selhalo, založte účty ručně podle ticketu.`);
    }
  }
  store.save();
  return { autoError };
}

function itReturn(actor, ticketId, fields, note) {
  const t = getTicket(ticketId);
  if (t.status !== 'open' || t.accounts) throw new AppError(409, 'Údaje lze vrátit jen před založením účtů.');
  const valid = (fields || []).filter(f => HRIS_EDITABLE[f]);
  const n = String(note || '').trim().slice(0, 500);
  if (!valid.length || !n) throw new AppError(400, 'Označte chybné údaje a popište, co je špatně.');
  t.accountData.status = 'returned';
  t.accountData.returnFields = valid;
  t.accountData.returnNote = n;
  const c = getCase(t.caseId);
  c.itReturns.push({ at: iso(), by: actor.name, fields: valid, note: n, resolvedAt: null });
  ticketLog(t, actor, 'Ticket vrácen HR k opravě údajů v HRIS: ' + valid.map(f => HRIS_EDITABLE[f]).join(', '),
    [{ field: 'accountData', label: 'Údaje pro účty', old: 'ke kontrole', new: 'vráceno HR', pii: false }]);
  notify('hr', c.id, `IT vrátilo údaje k opravě (${t.id}): ${n}`);
  store.save();
}

function hrFixHris(actor, caseId, input) {
  const c = getCase(caseId);
  if (c.status !== 'in_hris') throw new AppError(409, 'Údaje zatím nejsou schválené a uložené v HRIS.');
  const rec = hris.get(c.hrisId);
  const t = helpdesk.get(c.ticketId);
  const merged = { ...rec, ...pick(input, Object.keys(HRIS_EDITABLE)) };
  const errors = validateBasic(merged, { requireEmail: false });
  if (Object.keys(errors).length) throw new AppError(400, 'Formulář obsahuje chyby.', { errors });
  const changes = {};
  Object.keys(HRIS_EDITABLE).forEach(k => { if (String(merged[k]).trim() !== rec[k]) changes[k] = String(merged[k]).trim(); });
  if (!Object.keys(changes).length && !(t && t.accountData.status === 'returned')) throw new AppError(400, 'Nebyla provedena žádná změna.');
  const auditChanges = Object.keys(changes).map(k => ({ field: k, label: HRIS_EDITABLE[k], old: rec[k], new: changes[k], pii: PII_BASIC.has(k) }));
  if (Object.keys(changes).length) hris.update(rec.id, changes);
  c.hrisCorrections += Object.keys(changes).length;
  Object.assign(c, changes);
  audit(actor, 'Opraveny údaje v HRIS', c.id, 'záznam ' + rec.id, auditChanges);
  if (t && t.status === 'open') {
    Object.assign(t, ticketDataFromHris(rec));
    if (!t.accounts) {
      const login = directory.suggestLogin(rec.firstName, rec.lastName);
      t.accountData.suggestedLogin = login;
      t.accountData.suggestedEmail = login + '@' + COMPANY_DOMAIN;
    }
    if (changes.position && t.equipment.status !== 'ready') {
      t.package = packageForPosition(rec.position);
      t.equipment = { status: t.package.standard ? 'reserved' : 'to_order', orderNo: null, orderedAt: null, deliveredAt: null };
    }
    const wasReturned = t.accountData.status === 'returned';
    if (wasReturned) {
      t.accountData.status = 'pending';
      const r = c.itReturns[c.itReturns.length - 1];
      if (r) r.resolvedAt = iso();
      notify('it', c.id, `HR opravilo údaje v HRIS pro ${t.id} – zkontrolujte je znovu.`);
    }
    ticketLog(t, SYSTEM, 'Ticket aktualizován z HRIS', auditChanges.concat(wasReturned ? [{ field: 'accountData', label: 'Údaje pro účty', old: 'vráceno HR', new: 'ke kontrole', pii: false }] : []));
    refreshTicketState(t, SYSTEM);
  }
  store.save();
}

function pick(obj, keys) {
  const o = {};
  keys.forEach(k => { if (obj && obj[k] !== undefined) o[k] = obj[k]; });
  return o;
}

function createAccounts(actor, t, login, automatic) {
  const acc = directory.createAccounts(login, t.name, { automatic });
  const method = automatic ? 'automaticky' : 'ručně';
  t.accounts = {
    login: acc.login, email: acc.email, createdAt: acc.createdAt, method, activeFrom: t.startDate,
    list: [
      { system: 'Doménový účet', name: acc.login, method, state: 'aktivní od ' + fmtCz(t.startDate) },
      { system: 'E-mail', name: acc.email, method, state: 'aktivní od ' + fmtCz(t.startDate) }
    ]
  };
  ticketLog(t, actor, `Založeny účty (doména, e-mail) – ${method}`, [{ field: 'login', label: 'Přihlašovací jméno', old: '', new: acc.login, pii: false }]);
  maybeReady(t, actor);
}

function itCreateAccounts(actor, ticketId, login) {
  const t = getTicket(ticketId);
  if (t.status !== 'open') throw new AppError(409, 'Ticket je uzavřený.');
  if (t.accountData.status !== 'confirmed') throw new AppError(409, 'Nejprve potvrďte předvyplněné údaje pro účty.');
  if (t.accounts) throw new AppError(409, 'Účty už jsou založené.');
  const l = String(login || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.\-]{1,40}$/.test(l)) throw new AppError(400, 'Přihlašovací jméno smí obsahovat jen malá písmena bez diakritiky, číslice, tečku a pomlčku.');
  try {
    createAccounts(actor, t, l, false);
  } catch (e) {
    if (e instanceof IntegrationError) throw new AppError(409, e.message);
    throw e;
  }
  store.save();
}

function itEquipment(actor, ticketId, action, orderNo) {
  const t = getTicket(ticketId);
  if (t.status !== 'open') throw new AppError(409, 'Ticket je uzavřený.');
  const eq = t.equipment;
  const old = EQUIPMENT_LABELS[eq.status];
  if (action === 'order') {
    if (eq.status !== 'to_order') throw new AppError(409, 'Objednávka není potřeba.');
    const no = String(orderNo || '').trim();
    if (!no) throw new AppError(400, 'Zadejte číslo objednávky.');
    eq.status = 'ordered';
    eq.orderNo = no.slice(0, 40);
    eq.orderedAt = iso();
    ticketLog(t, actor, 'Nestandardní technika objednána, obj. č. ' + eq.orderNo, [{ field: 'equipment', label: 'Technika', old, new: EQUIPMENT_LABELS.ordered, pii: false }]);
  } else if (action === 'ready') {
    if (!['reserved', 'ordered'].includes(eq.status)) throw new AppError(409, eq.status === 'to_order' ? 'Nestandardní techniku je nejprve nutné objednat.' : 'Technika už je připravena.');
    if (eq.status === 'ordered') eq.deliveredAt = iso();
    eq.status = 'ready';
    eq.readyAt = iso();
    ticketLog(t, actor, 'Technika připravena k předání', [{ field: 'equipment', label: 'Technika', old, new: EQUIPMENT_LABELS.ready, pii: false }]);
    maybeReady(t, actor);
  } else {
    throw new AppError(400, 'Neznámá akce.');
  }
  refreshTicketState(t, actor);
  store.save();
}

// FR11: oznámení odejde až když je ticket „připraveno“ (technika i účty)
function maybeReady(t, actor) {
  if (t.readyAt || !t.accounts || t.equipment.status !== 'ready') return;
  t.readyAt = iso();
  refreshTicketState(t, actor);
  const rec = hris.get(t.hrisId);
  const personal = store.decrypt(rec.personalEnc) || {};
  mail.send({
    to: personal.personalEmail,
    subject: 'Vaše technika a přístupy jsou připravené',
    body: `Dobrý den, ${rec.firstName},\n\nvaše pracovní technika (${t.package.name}) a přístupy jsou připravené. ` +
      `V den nástupu ${fmtCz(t.startDate)} si je vyzvednete na IT podpoře. Přihlašovací jméno: ${t.accounts.login}.\n\nIT podpora`
  });
  t.readinessNotifiedAt = iso();
  ticketLog(t, SYSTEM, 'Zaměstnanci automaticky odesláno oznámení o připravenosti techniky');
}

function itHandover(actor, ticketId, input) {
  const t = getTicket(ticketId);
  if (t.status !== 'open') throw new AppError(409, 'Ticket je už uzavřený.');
  if (t.state !== 'ready') throw new AppError(409, 'Předat lze až ticket ve stavu „připraveno“ (technika i účty).');
  const inv = input.inventory || {};
  const ser = input.serial || {};
  const errors = {};
  const seen = new Set();
  const items = t.package.items.map((item, i) => {
    const no = String(inv[i] || '').trim().slice(0, 40);
    if (!no) errors['inv' + i] = 'Zadejte inventární číslo.';
    else if (seen.has(no)) errors['inv' + i] = 'Inventární číslo se opakuje.';
    seen.add(no);
    return { item, inventoryNo: no, serialNo: String(ser[i] || '').trim().slice(0, 60), state: 'vydáno' };
  });
  const at = input.at ? Date.parse(input.at) : clock.now();
  if (isNaN(at)) errors.at = 'Zadejte čas předání.';
  if (Object.keys(errors).length) throw new AppError(400, 'Doplňte údaje o předání.', { errors });
  t.handover = { items, at: new Date(at).toISOString(), by: actor.name, accessHandedOver: true };
  t.status = 'closed';
  t.closedAt = iso();
  ticketLog(t, actor, 'Technika a přístupy předány (' + items.map(x => x.inventoryNo).join(', ') + ')',
    items.map(x => ({ field: 'device', label: x.item, old: '', new: x.inventoryNo + ' – vydáno', pii: false })));
  refreshTicketState(t, actor);
  notify('coord', t.caseId, `${t.name}: technika předána – můžete začít školení k systémům.`);
  store.save();
}

// ---------- UC03 / FR08, FR13: koordinátor ----------
function activeInvite(c) {
  return c.onboarding.invites.find(i => ['sent', 'accepted', 'declined'].includes(i.status));
}

function coordInvite(actor, caseId, input, reschedule) {
  const c = getCase(caseId);
  if (c.status !== 'in_hris') throw new AppError(409, 'Pozvánku lze poslat až po uložení zaměstnance do HRIS.');
  if (c.onboarding.completedAt) throw new AppError(409, 'Nástup je už dokončen.');
  const start = Date.parse(input.start);
  const errors = {};
  if (isNaN(start)) errors.start = 'Zadejte datum a čas.';
  const location = String(input.location || '').trim().slice(0, 120);
  if (!location) errors.location = 'Zadejte místo konání.';
  const reason = String(input.reason || '').trim().slice(0, 300);
  const current = activeInvite(c);
  if (reschedule && current && current.status !== 'declined' && !reason) errors.reason = 'Uveďte důvod odložení.';
  if (Object.keys(errors).length) throw new AppError(400, 'Formulář obsahuje chyby.', { errors });
  // UC03 2a: vedením může koordinátor pověřit zástupce
  const host = USERS.find(u => u.id === input.hostId && u.role === 'coord') || actor;
  if (reschedule) {
    if (!current) throw new AppError(409, 'Není co přeplánovat – zatím nebyla poslána pozvánka.');
    if (current.status !== 'declined') current.reason = reason;
    current.status = current.status === 'declined' ? 'declined' : 'postponed';
    current.closedAt = iso();
    current.tokenHash = null;
    calendar.cancelEvent(current.eventId);
  } else if (current) {
    throw new AppError(409, 'Pozvánka už byla odeslána. Pro změnu termínu použijte „Přeplánovat“.');
  }
  const name = fullName(c);
  const ev = calendar.createEvent({
    title: 'BOZP a seznámení s pracovištěm – ' + name,
    type: 'BOZP a orientace',
    start: new Date(start).toISOString(),
    end: new Date(start + 2 * 3600 * 1000).toISOString(),
    location,
    organizer: host.name,
    attendees: [host.name, name + ' (nový zaměstnanec)'],
    caseId: c.id
  });
  const token = newToken();
  const inv = { id: c.onboarding.invites.length + 1, eventId: ev.id, type: 'BOZP a orientace', start: ev.start, location, host: host.name, createdAt: iso(), createdBy: actor.name, status: 'sent', tokenHash: hashToken(token) };
  c.onboarding.invites.push(inv);
  mail.send({
    to: contact(c).personalEmail,
    subject: reschedule ? 'Nový termín: BOZP a seznámení s pracovištěm' : 'Pozvánka: BOZP a seznámení s pracovištěm',
    body: `Dobrý den, ${c.firstName},\n\n${reschedule ? 'posíláme nový termín školení BOZP a seznámení s pracovištěm' : 'zveme Vás na školení BOZP a seznámení s pracovištěm'}: ` +
      `${new Date(start).toLocaleString('cs-CZ')}, ${location}. Povede ${host.name}.\nUdálost je ve sdíleném kalendáři. Prosíme o potvrzení termínu přes odkaz níže.\n\n${actor.name}, koordinátor nástupu`,
    link: BASE_URL + '/#/i/' + token
  });
  if (host.id !== actor.id) notify('coord', c.id, `${actor.name} vám přeposlal/a vedení BOZP a orientace: ${name}, ${new Date(start).toLocaleString('cs-CZ')}.`, host.id);
  audit(actor, reschedule ? 'Orientace přeplánována' : 'Odeslána pozvánka na BOZP a orientaci', c.id, reason ? 'důvod: ' + reason : '',
    [{ field: 'termin', label: 'Termín orientace', old: current ? new Date(current.start).toLocaleString('cs-CZ') : '', new: new Date(start).toLocaleString('cs-CZ'), pii: false },
      { field: 'host', label: 'Vede', old: current ? current.host : '', new: host.name, pii: false }]);
  store.save();
  return { token };
}

function inviteByToken(token) {
  const h = hashToken(token);
  for (const c of db().cases) {
    const inv = c.onboarding.invites.find(i => i.tokenHash === h);
    if (inv) return { c, inv };
  }
  throw new AppError(404, 'Pozvánka je neplatná nebo už byla nahrazena novým termínem.');
}

function getInvite(token) {
  const { c, inv } = inviteByToken(token);
  return { name: c.firstName, type: inv.type, start: inv.start, location: inv.location, host: inv.host, status: inv.status, statusLabel: INVITE_STATES[inv.status] };
}

// UC03 krok 3 / alternativa 3a
function respondInvite(token, accept, reason) {
  const { c, inv } = inviteByToken(token);
  if (inv.status !== 'sent') throw new AppError(409, 'Na tuto pozvánku jste už odpověděl/a.');
  const employee = { name: fullName(c), role: 'employee' };
  const r = String(reason || '').trim().slice(0, 300);
  inv.status = accept ? 'accepted' : 'declined';
  inv.respondedAt = iso();
  if (!accept) inv.reason = r || 'bez udání důvodu';
  audit(employee, accept ? 'Pozvánka na orientaci potvrzena' : 'Termín orientace odmítnut', c.id, r,
    [{ field: 'invite', label: 'Pozvánka', old: INVITE_STATES.sent, new: INVITE_STATES[inv.status], pii: false }]);
  notify('coord', c.id, accept ? `${fullName(c)} potvrdil/a termín orientace.` : `${fullName(c)} odmítl/a termín orientace (${inv.reason}). Navrhněte jiný termín.`);
  store.save();
  return getInvite(token);
}

const STEPS = { ohs: 'Školení BOZP', orientation: 'Seznámení s pracovištěm', training: 'Školení k systémům' };

function coordRecord(actor, caseId, step, date) {
  const c = getCase(caseId);
  if (!STEPS[step]) throw new AppError(400, 'Neznámý krok.');
  if (c.status !== 'in_hris' || c.onboarding.completedAt) throw new AppError(409, 'Krok nelze zaznamenat.');
  if (!isDate(date)) throw new AppError(400, 'Zadejte datum absolvování.');
  if (step === 'training') {
    const t = helpdesk.get(c.ticketId);
    if (!t || t.status !== 'closed') throw new AppError(409, 'Školení k systémům může začít až po předání techniky (ticket ve stavu „předáno“).');
  }
  c.onboarding[step + 'At'] = date;
  if (step !== 'training') {
    const inv = activeInvite(c);
    if (inv) inv.attended = true;
  }
  audit(actor, 'Zaznamenáno absolvování: ' + STEPS[step], c.id, '', [{ field: step, label: STEPS[step], old: '', new: date, pii: false }]);
  store.save();
}

function coordComplete(actor, caseId) {
  const c = getCase(caseId);
  const o = c.onboarding;
  if (o.completedAt) throw new AppError(409, 'Nástup je už dokončen.');
  if (!o.ohsAt || !o.orientationAt || !o.trainingAt) throw new AppError(409, 'Nejprve zaznamenejte BOZP, seznámení s pracovištěm i školení k systémům.');
  o.completedAt = iso();
  o.completedBy = actor.name;
  hris.update(c.hrisId, { status: 'dokončen' });
  audit(actor, 'Nástup označen jako dokončený', c.id, '', [{ field: 'stav', label: 'Stav nástupu (HRIS)', old: 'údaje uloženy', new: 'dokončen', pii: false }]);
  store.save();
}

// ---------- NFR10: úklid ----------
function cleanup() {
  let n = 0, changed = false;
  db().cases.forEach(c => {
    if (c.link && !c.link.usedAt && !c.link.expired && Date.parse(c.link.expiresAt) < clock.now()) {
      changed = true;
      c.link.expired = true;
      if (c.draftEnc) n++;
      c.draftEnc = null;
      if (c.status === 'invited' || c.status === 'correction') {
        c.status = 'expired';
        c.expiredAt = iso();
      }
      audit(SYSTEM, 'Odkaz vypršel – rozpracovaná data smazána', c.id);
    }
  });
  if (changed) store.save();
  return n;
}

// ---------- pohledy podle rolí (NFR03) ----------
function caseAudit(c, role) {
  const ids = new Set([c.id, c.ticketId].filter(Boolean));
  return db().audit.filter(a => ids.has(a.entity)).map(a => auditView(a, role));
}

function hrList() {
  return db().cases.slice().reverse().map(c => ({
    id: c.id, name: fullName(c), position: c.position, department: c.department, startDate: c.startDate,
    createdAt: c.createdAt, phase: phaseOf(c), phaseLabel: PHASES[phaseOf(c)], newLinkRequested: !!c.newLinkRequestedAt
  }));
}

function hrDetail(caseId) {
  const c = getCase(caseId);
  const rec = hris.get(c.hrisId);
  const t = c.ticketId ? helpdesk.get(c.ticketId) : null;
  return {
    id: c.id, firstName: c.firstName, lastName: c.lastName, name: fullName(c), position: c.position, department: c.department,
    startDate: c.startDate, createdAt: c.createdAt, createdBy: c.createdBy, identityVerified: c.identityVerified,
    personalEmail: contact(c).personalEmail,
    status: c.status, phase: phaseOf(c), phaseLabel: PHASES[phaseOf(c)], qState: Q_STATES[c.status],
    newLinkRequestedAt: c.newLinkRequestedAt || null,
    link: c.link ? { mode: c.link.mode, issuedAt: c.link.issuedAt, expiresAt: c.link.expiresAt, usedAt: c.link.usedAt, fields: c.link.fields, expired: !!c.link.expired } : null,
    linksIssued: c.linksIssued,
    hasDraft: !!c.draftEnc,
    submission: store.decrypt(c.submissionEnc),
    submittedAt: c.submittedAt,
    checkErrors: c.lastCheckErrors,
    autoChecks: c.autoChecks,
    correctionRequests: c.correctionRequests,
    itReturns: c.itReturns,
    hris: rec ? { id: rec.id, status: rec.status, createdAt: rec.createdAt, updatedAt: rec.updatedAt, savedAt: rec.savedAt, firstName: rec.firstName, lastName: rec.lastName, position: rec.position, department: rec.department, startDate: rec.startDate, personal: store.decrypt(rec.personalEnc) } : null,
    ticket: t ? { id: t.id, status: t.status, state: TICKET_STATES[t.state], assignee: t.assignee, accountStatus: t.accountData.status, returnNote: t.accountData.returnNote, returnFields: t.accountData.returnFields, equipment: EQUIPMENT_LABELS[t.equipment.status], packageName: t.package.name, accounts: t.accounts, readyAt: t.readyAt, closedAt: t.closedAt } : null,
    onboarding: c.onboarding,
    audit: caseAudit(c, 'hr')
  };
}

function itView(t) {
  return {
    id: t.id, caseId: t.caseId, createdAt: t.createdAt, status: t.status, state: t.state, stateLabel: TICKET_STATES[t.state], assignee: t.assignee,
    readyAt: t.readyAt, closedAt: t.closedAt,
    name: t.name, firstName: t.firstName, lastName: t.lastName, position: t.position, department: t.department, startDate: t.startDate,
    package: t.package, equipment: { ...t.equipment, label: EQUIPMENT_LABELS[t.equipment.status] },
    accountData: t.accountData, accounts: t.accounts, readinessNotifiedAt: t.readinessNotifiedAt, handover: t.handover,
    history: t.history, autoAccounts: db().settings.autoAccounts
  };
}

function itList() {
  return db().tickets.slice().reverse().map(t => ({
    id: t.id, name: t.name, position: t.position, startDate: t.startDate, createdAt: t.createdAt, status: t.status, state: t.state, stateLabel: TICKET_STATES[t.state],
    accountStatus: t.accountData.status, equipment: EQUIPMENT_LABELS[t.equipment.status], standard: t.package.standard, accounts: !!t.accounts, assignee: t.assignee
  }));
}

function coordView(c) {
  const t = c.ticketId ? helpdesk.get(c.ticketId) : null;
  return {
    id: c.id, name: fullName(c), position: c.position, startDate: c.startDate,
    equipmentReadyAt: t ? t.readyAt : null, handoverAt: t && t.handover ? t.handover.at : null, handedOver: !!(t && t.status === 'closed'),
    onboarding: { ...c.onboarding, invites: c.onboarding.invites.map(i => ({ ...i, tokenHash: undefined, statusLabel: INVITE_STATES[i.status] })) },
    phaseLabel: PHASES[phaseOf(c)]
  };
}

function coordList() {
  return db().cases.filter(c => c.status === 'in_hris').slice().reverse().map(coordView);
}

function coordCalendar() {
  return db().calendar.slice().sort((a, b) => a.start.localeCompare(b.start)).map(e => ({ id: e.id, title: e.title, start: e.start, end: e.end, location: e.location, status: e.status, organizer: e.organizer, attendees: e.attendees || [] }));
}

// ---------- FR14: metriky ----------
function stats(arr) {
  if (!arr.length) return { count: 0, avg: null, median: null, max: null };
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { count: s.length, avg: s.reduce((a, b) => a + b, 0) / s.length, median: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, max: s[s.length - 1] };
}

function metrics() {
  const d = db();
  const H = 3600 * 1000;
  const hours = t => (Date.parse(t.closedAt) - Date.parse(t.createdAt)) / H;
  const closed = d.tickets.filter(t => t.closedAt);
  const ticketHours = stats(closed.map(hours));
  const invited = d.cases.filter(c => c.onboarding.invites.length);
  const postponed = invited.filter(c => c.onboarding.invites.some(i => ['postponed', 'declined'].includes(i.status)));
  const checked = d.cases.filter(c => c.autoChecks.length);
  const ftr = checked.filter(c => c.autoChecks[0].ok && !c.correctionRequests.length);
  const returned = checked.filter(c => c.correctionRequests.length);
  const checks = d.cases.flatMap(c => c.autoChecks);
  const correctedFields = d.cases.reduce((s, c) => s + c.correctionRequests.reduce((x, r) => x + (r.changedFields ? r.changedFields.length : 0), 0), 0);
  const completed = d.cases.filter(c => c.onboarding.completedAt);
  const leadDays = stats(completed.map(c => (Date.parse(c.onboarding.completedAt) - Date.parse(c.createdAt)) / (24 * H)));
  const accountsAll = d.tickets.filter(t => t.accounts);
  const funnel = {};
  Object.keys(PHASES).forEach(p => { funnel[p] = { label: PHASES[p], count: 0 }; });
  d.cases.forEach(c => { funnel[phaseOf(c)].count++; });
  const rows = d.cases.map(c => {
    const t = c.ticketId ? helpdesk.get(c.ticketId) : null;
    return {
      id: c.id, position: c.position, department: c.department, startDate: c.startDate, phaseLabel: PHASES[phaseOf(c)],
      firstTimeRight: c.autoChecks.length ? (c.autoChecks[0].ok && !c.correctionRequests.length) : null,
      corrections: c.correctionRequests.length, itReturns: c.itReturns.length, autoRejects: c.autoChecks.filter(x => !x.ok).length,
      ticketState: t ? TICKET_STATES[t.state] : null,
      ticketHours: t && t.closedAt ? hours(t) : null,
      readyHours: t && t.readyAt ? (Date.parse(t.readyAt) - Date.parse(t.createdAt)) / H : null,
      postponed: c.onboarding.invites.filter(i => ['postponed', 'declined'].includes(i.status)).length,
      standard: t ? t.package.standard : null,
      accountsMethod: t && t.accounts ? t.accounts.method : null
    };
  });
  return {
    generatedAt: iso(),
    totalCases: d.cases.length,
    targets: { firstTimeRight: 0.95, postponedMax: 0.05, ticketCreationMs: 60000, checkMs: 5000 },
    ticket: { ...ticketHours, open: d.tickets.filter(t => t.status === 'open').length, total: d.tickets.length,
      standardAvg: stats(closed.filter(t => t.package.standard).map(hours)).avg,
      nonStandardAvg: stats(closed.filter(t => !t.package.standard).map(hours)).avg,
      creationLatencyMsAvg: stats(d.cases.filter(c => c.ticketLatencyMs != null).map(c => c.ticketLatencyMs)).avg },
    orientation: { invited: invited.length, postponed: postponed.length, share: invited.length ? postponed.length / invited.length : null },
    questionnaires: { submitted: checked.length, firstTimeRight: ftr.length, ftrShare: checked.length ? ftr.length / checked.length : null,
      returned: returned.length, share: checked.length ? returned.length / checked.length : null,
      correctionRequests: d.cases.reduce((s, c) => s + c.correctionRequests.length, 0), correctedFields },
    autoCheck: { total: checks.length, rejected: checks.filter(c => !c.ok).length, avgMs: stats(checks.map(c => c.ms)).avg, maxMs: stats(checks.map(c => c.ms)).max },
    hrisCorrections: { itReturns: d.cases.reduce((s, c) => s + c.itReturns.length, 0), fields: d.cases.reduce((s, c) => s + c.hrisCorrections, 0) },
    accounts: { total: accountsAll.length, automatic: accountsAll.filter(t => t.accounts.method === 'automaticky').length },
    completion: { completed: completed.length, leadDays },
    funnel: Object.values(funnel),
    rows
  };
}

function notificationsFor(user) {
  return db().notifications.filter(n => n.role === user.role && (!n.userId || n.userId === user.id)).slice(-30).reverse();
}

function markNotificationsRead(user) {
  db().notifications.forEach(n => { if (n.role === user.role && (!n.userId || n.userId === user.id)) n.read = true; });
  store.save();
}

function auditList(role) {
  return db().audit.slice(-300).reverse().map(a => auditView(a, role));
}

function setSettings(actor, input) {
  const s = db().settings;
  const changes = [];
  const labels = { autoAccounts: 'Automatické zakládání účtů (FR10)', integrationOutage: 'Simulace výpadku integrace' };
  Object.keys(labels).forEach(k => {
    if (typeof input[k] === 'boolean' && input[k] !== s[k]) { changes.push({ field: k, label: labels[k], old: s[k] ? 'zapnuto' : 'vypnuto', new: input[k] ? 'zapnuto' : 'vypnuto', pii: false }); s[k] = input[k]; }
  });
  if (changes.length) audit(actor, 'Změna nastavení', 'nastavení', '', changes);
  store.save();
  return s;
}

function meta() {
  return {
    positions: POSITIONS, departments: DEPARTMENTS, fields: V.FIELDS, hrisEditable: HRIS_EDITABLE, phases: PHASES,
    roles: ROLE_LABELS, steps: STEPS, linkValidityDays: 7, ticketStates: TICKET_STATES,
    coordinators: USERS.filter(u => u.role === 'coord').map(u => ({ id: u.id, name: u.name }))
  };
}

module.exports = {
  AppError, SYSTEM,
  createCase, resendLink, getQuestionnaire, saveDraft, submitQuestionnaire, requestNewLink, validateStored, requestCorrection, approve,
  itConfirm, itReturn, hrFixHris, itCreateAccounts, itEquipment, itHandover,
  coordInvite, getInvite, respondInvite, coordRecord, coordComplete, cleanup,
  hrList, hrDetail, itList, itView: id => itView(getTicket(id)), coordList, coordView: id => {
    const c = getCase(id); if (c.status !== 'in_hris') throw new AppError(404, 'Nástup nebyl nalezen.'); return coordView(c);
  }, coordCalendar,
  metrics, notificationsFor, markNotificationsRead, auditList, setSettings, meta
};
