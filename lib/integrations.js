'use strict';
/*
 * Adaptéry na stávající systémy (NFR09): HRIS, helpdesk, sdílený kalendář, e-mail a adresářová služba.
 * V prototypu jsou to simulace nad lokálním úložištěm. V ostrém provozu se tělo každé funkce
 * nahradí voláním API daného systému – zbytek aplikace se nemění.
 */
const store = require('./store');
const clock = require('./clock');
const { COMPANY_DOMAIN } = require('./catalog');

function log(system, operation, ok, detail) {
  const db = store.db;
  db.integrationLog.push({ at: clock.iso(), system, operation, ok, detail: detail || '' });
  if (db.integrationLog.length > 500) db.integrationLog.splice(0, db.integrationLog.length - 500);
}

class IntegrationError extends Error {}

const hris = {
  createEmployee(basic, personalData, status) {
    const db = store.db;
    const rec = {
      id: 'HR-' + store.nextId('hris'),
      createdAt: clock.iso(),
      updatedAt: clock.iso(),
      firstName: basic.firstName,
      lastName: basic.lastName,
      position: basic.position,
      department: basic.department,
      startDate: basic.startDate,
      status: status || 'odkaz odeslán', // stav nástupu: odkaz odeslán / údaje uloženy / dokončen
      personalEnc: store.encrypt(personalData) // rodné číslo, účet, adresa… šifrovaně
    };
    db.hris.push(rec);
    log('HRIS', 'POST /employees → ' + rec.id, true);
    return rec;
  },
  get(id) {
    return store.db.hris.find(r => r.id === id) || null;
  },
  update(id, changes) {
    const rec = hris.get(id);
    Object.assign(rec, changes, { updatedAt: clock.iso() });
    log('HRIS', 'PUT /employees/' + id, true, Object.keys(changes).map(k => k === 'personalEnc' ? 'osobní údaje (šifrovaně)' : k).join(', '));
    return rec;
  }
};

const helpdesk = {
  createTicket(data) {
    const t = { id: 'IT-' + store.nextId('ticket'), createdAt: clock.iso(), status: 'open', history: [], ...data };
    store.db.tickets.push(t);
    log('Helpdesk', 'POST /tickets → ' + t.id, true);
    return t;
  },
  get(id) {
    return store.db.tickets.find(t => t.id === id) || null;
  }
};

const calendar = {
  createEvent(ev) {
    const e = { id: 'EV-' + store.nextId('event'), createdAt: clock.iso(), status: 'confirmed', ...ev };
    store.db.calendar.push(e);
    log('Kalendář', 'Nová událost ' + e.id + ' (' + e.title + ')', true);
    return e;
  },
  cancelEvent(id) {
    const e = store.db.calendar.find(x => x.id === id);
    if (e) e.status = 'cancelled';
    log('Kalendář', 'Zrušení události ' + id, true);
  }
};

const mail = {
  send({ to, subject, body, link }) {
    const m = { id: 'M-' + store.nextId('mail'), at: clock.iso(), to, subject, body, link: link || null };
    store.db.mail.push(m);
    log('E-mail', 'Odeslán e-mail „' + subject + '“', true);
    return m;
  }
};

function slug(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const directory = {
  suggestLogin(firstName, lastName) {
    const base = slug(firstName) + '.' + slug(lastName);
    let login = base, i = 2;
    while (store.db.directory.some(a => a.login === login)) login = base + i++;
    return login;
  },
  createAccounts(login, displayName, { automatic }) {
    if (automatic && store.db.settings.integrationOutage) {
      log('Adresářová služba', 'Založení účtu ' + login, false, 'Integrace nedostupná');
      throw new IntegrationError('Integrace s adresářovou službou je nedostupná. Použijte záložní postup – ruční založení účtů podle ticketu (NFR06).');
    }
    if (store.db.directory.some(a => a.login === login)) {
      throw new IntegrationError('Přihlašovací jméno ' + login + ' už existuje.');
    }
    const acc = { login, email: login + '@' + COMPANY_DOMAIN, displayName, createdAt: clock.iso(), automatic: !!automatic };
    store.db.directory.push(acc);
    log('Adresářová služba', 'Založení účtu ' + login + (automatic ? ' (automaticky)' : ' (ručně)'), true);
    return acc;
  }
};

module.exports = { hris, helpdesk, calendar, mail, directory, IntegrationError };
