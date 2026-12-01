'use strict';
/*
 * Úložiště prototypu: JSON soubor na disku.
 * Osobní údaje (dotazník, záznam v HRIS) se ukládají šifrovaně AES-256-GCM (NFR02).
 * Klíč je v proměnné DATA_KEY (base64, 32 B), jinak se vygeneruje do data/secret.key.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const KEY_FILE = path.join(DATA_DIR, 'secret.key');

let key = null;
let db = null;

function loadKey() {
  if (process.env.DATA_KEY) {
    key = Buffer.from(process.env.DATA_KEY, 'base64');
  } else if (fs.existsSync(KEY_FILE)) {
    key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  } else {
    key = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, key.toString('base64'), { mode: 0o600 });
  }
  if (key.length !== 32) throw new Error('Šifrovací klíč musí mít 32 bajtů (base64).');
}

function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return { alg: 'AES-256-GCM', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

function decrypt(enc) {
  if (!enc) return null;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
  const pt = Buffer.concat([decipher.update(Buffer.from(enc.ct, 'base64')), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}

function emptyDb() {
  return {
    version: 1,
    counters: { case: 0, ticket: 1000, hris: 5000, event: 0, mail: 0, audit: 0, notif: 0 },
    settings: { autoAccounts: false, integrationOutage: false },
    cases: [],      // onboardingové případy (vlastní data prototypu)
    hris: [],       // simulovaný HRIS – jediný zdroj údajů o zaměstnanci (FR05)
    tickets: [],    // simulovaný helpdesk (FR06)
    directory: [],  // simulovaná adresářová služba / doména (FR10)
    calendar: [],   // simulovaný sdílený kalendář (FR08)
    mail: [],       // simulovaná odchozí pošta
    notifications: [],
    audit: [],      // auditní záznamy (NFR05)
    integrationLog: []
  };
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  loadKey();
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return false;
  }
  db = emptyDb();
  return true;
}

function reset() {
  db = emptyDb();
  save();
}

function save() {
  const tmp = DB_FILE + '.tmp';
  const json = JSON.stringify(db, null, 1);
  try {
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    // Např. synchronizace OneDrive může dočasně zamknout soubor – zapíšeme přímo.
    fs.writeFileSync(DB_FILE, json);
  }
}

function nextId(counter) {
  db.counters[counter] += 1;
  return db.counters[counter];
}

module.exports = {
  load, save, reset, encrypt, decrypt, nextId,
  get db() { return db; }
};
