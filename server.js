'use strict';
/*
 * Prototyp: Digitální nástup zaměstnance – HTTP server bez externích závislostí.
 * Spuštění: node server.js  (volitelně PORT, TLS_CERT + TLS_KEY pro HTTPS, DATA_KEY, BASE_URL)
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const S = require('./lib/service');
const { USERS, ROLE_LABELS } = require('./lib/catalog');
const { seed } = require('./lib/seed');

const PORT = +process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_TTL_MS = 8 * 3600 * 1000;
const sessions = new Map(); // sid -> { userId, expires }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

// NFR02: v režimu HTTPS (npm run start:https) server nepřijme data přes nešifrované HTTP – jen přesměruje.
const DEFAULT_CERT = path.join(__dirname, 'data', 'tls', 'cert.pem');
const DEFAULT_KEY = path.join(__dirname, 'data', 'tls', 'key.pem');
const WANT_TLS = process.argv.includes('--https') || process.env.HTTPS === '1';
const TLS_CERT = process.env.TLS_CERT || (WANT_TLS ? DEFAULT_CERT : null);
const TLS_KEY = process.env.TLS_KEY || (WANT_TLS ? DEFAULT_KEY : null);
const TLS = !!(TLS_CERT && TLS_KEY);
const HTTP_REDIRECT_PORT = +process.env.HTTP_PORT || 3080;

function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (TLS) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body === undefined ? { ok: true } : body));
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function currentUser(req) {
  const sid = parseCookies(req).sid;
  const s = sid && sessions.get(sid);
  if (!s || s.expires < Date.now()) { if (sid) sessions.delete(sid); return null; }
  s.expires = Date.now() + SESSION_TTL_MS;
  return USERS.find(u => u.id === s.userId) || null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 100 * 1024) { reject(new S.AppError(413, 'Požadavek je příliš velký.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new S.AppError(400, 'Neplatný formát požadavku.')); }
    });
    req.on('error', reject);
  });
}

// ---------- API: [metoda, cesta, povolené role | null = veřejné, handler] ----------
const routes = [];
const route = (method, pattern, roles, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, roles, handler });
};

// Přihlášení firemním účtem (simulace SSO)
route('GET', '/api/users', null, () => USERS.map(u => ({ id: u.id, name: u.name, role: u.role, roleLabel: ROLE_LABELS[u.role], email: u.email })));
route('POST', '/api/login', null, (ctx) => {
  const u = USERS.find(x => x.id === ctx.body.userId);
  if (!u) throw new S.AppError(401, 'Neznámý firemní účet.');
  const sid = crypto.randomBytes(32).toString('base64url');
  sessions.set(sid, { userId: u.id, expires: Date.now() + SESSION_TTL_MS });
  ctx.res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/${TLS ? '; Secure' : ''}`);
  return { id: u.id, name: u.name, role: u.role };
});
route('POST', '/api/logout', null, (ctx) => {
  const sid = parseCookies(ctx.req).sid;
  if (sid) sessions.delete(sid);
  ctx.res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
});
route('GET', '/api/me', null, (ctx) => ctx.user ? { ...ctx.user, roleLabel: ROLE_LABELS[ctx.user.role] } : null);
route('GET', '/api/meta', null, () => S.meta());

// Notifikace
route('GET', '/api/notifications', ['hr', 'it', 'coord', 'owner'], ctx => S.notificationsFor(ctx.user));
route('POST', '/api/notifications/read', ['hr', 'it', 'coord', 'owner'], ctx => S.markNotificationsRead(ctx.user));

// E-dotazník – veřejný, chráněný jednorázovým tokenem (NFR04, NFR07)
route('GET', '/api/q/:token', null, ctx => S.getQuestionnaire(ctx.params.token));
route('PUT', '/api/q/:token/draft', null, ctx => S.saveDraft(ctx.params.token, ctx.body.data || {}));
route('POST', '/api/q/:token/submit', null, ctx => S.submitQuestionnaire(ctx.params.token, ctx.body.data || {}));
route('POST', '/api/q/:token/request-new', null, ctx => S.requestNewLink(ctx.params.token));

// Pozvánka na orientaci – potvrzení / odmítnutí novým zaměstnancem (UC03 krok 3, 3a)
route('GET', '/api/i/:token', null, ctx => S.getInvite(ctx.params.token));
route('POST', '/api/i/:token/respond', null, ctx => S.respondInvite(ctx.params.token, ctx.body.accept === true, ctx.body.reason));

// 5.1 návrh rozhraní kontroly dotazníku
route('POST', '/api/questionnaires/:id/validate', ['hr'], ctx => S.validateStored(ctx.params.id));

// HR
route('GET', '/api/hr/cases', ['hr'], () => S.hrList());
route('POST', '/api/hr/cases', ['hr'], ctx => { const r = S.createCase(ctx.user, ctx.body); return { id: r.id }; });
route('GET', '/api/hr/cases/:id', ['hr'], ctx => S.hrDetail(ctx.params.id));
route('POST', '/api/hr/cases/:id/resend', ['hr'], ctx => { S.resendLink(ctx.user, ctx.params.id); });
route('POST', '/api/hr/cases/:id/correction', ['hr'], ctx => { S.requestCorrection(ctx.user, ctx.params.id, ctx.body.fields, ctx.body.note); });
route('POST', '/api/hr/cases/:id/approve', ['hr'], ctx => S.approve(ctx.user, ctx.params.id));
route('POST', '/api/hr/cases/:id/hris', ['hr'], ctx => { S.hrFixHris(ctx.user, ctx.params.id, ctx.body); });

// IT
route('GET', '/api/it/tickets', ['it'], () => S.itList());
route('GET', '/api/it/tickets/:id', ['it'], ctx => S.itView(ctx.params.id));
route('POST', '/api/it/tickets/:id/confirm', ['it'], ctx => S.itConfirm(ctx.user, ctx.params.id));
route('POST', '/api/it/tickets/:id/return', ['it'], ctx => { S.itReturn(ctx.user, ctx.params.id, ctx.body.fields, ctx.body.note); });
route('POST', '/api/it/tickets/:id/accounts', ['it'], ctx => { S.itCreateAccounts(ctx.user, ctx.params.id, ctx.body.login); });
route('POST', '/api/it/tickets/:id/equipment', ['it'], ctx => { S.itEquipment(ctx.user, ctx.params.id, ctx.body.action, ctx.body.orderNo); });
route('POST', '/api/it/tickets/:id/handover', ['it'], ctx => { S.itHandover(ctx.user, ctx.params.id, ctx.body); });

// Koordinátor
route('GET', '/api/coord/cases', ['coord'], () => S.coordList());
route('GET', '/api/coord/cases/:id', ['coord'], ctx => S.coordView(ctx.params.id));
route('GET', '/api/coord/calendar', ['coord'], () => S.coordCalendar());
route('POST', '/api/coord/cases/:id/invite', ['coord'], ctx => { S.coordInvite(ctx.user, ctx.params.id, ctx.body, false); });
route('POST', '/api/coord/cases/:id/reschedule', ['coord'], ctx => { S.coordInvite(ctx.user, ctx.params.id, ctx.body, true); });
route('POST', '/api/coord/cases/:id/record', ['coord'], ctx => { S.coordRecord(ctx.user, ctx.params.id, ctx.body.step, ctx.body.date); });
route('POST', '/api/coord/cases/:id/complete', ['coord'], ctx => { S.coordComplete(ctx.user, ctx.params.id); });

// Vlastník procesu
route('GET', '/api/owner/metrics', ['owner'], () => S.metrics());
route('GET', '/api/owner/audit', ['owner', 'hr'], ctx => S.auditList(ctx.user.role));
route('GET', '/api/owner/integrations', ['owner'], () => store.db.integrationLog.slice(-200).reverse());
route('GET', '/api/owner/settings', ['owner'], () => store.db.settings);
route('POST', '/api/owner/settings', ['owner'], ctx => S.setSettings(ctx.user, ctx.body));
route('POST', '/api/owner/cleanup', ['owner'], () => ({ deletedDrafts: S.cleanup() }));
route('POST', '/api/owner/reset-demo', ['owner'], () => { seed(); });

// Simulovaná e-mailová schránka – jen pro demo (v ostrém provozu odchází e-maily přes SMTP)
route('GET', '/api/demo/mailbox', null, () => store.db.mail.slice().reverse());

async function handleApi(req, res, url) {
  const r = routes.find(x => x.method === req.method && x.re.test(url.pathname));
  if (!r) return send(res, 404, { error: 'Nenalezeno.' });
  const m = r.re.exec(url.pathname);
  const params = {};
  r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
  const user = currentUser(req);
  if (r.roles) {
    if (!user) return send(res, 401, { error: 'Přihlaste se firemním účtem.' });
    if (!r.roles.includes(user.role)) return send(res, 403, { error: 'K této části nemáte oprávnění.' });
  }
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') {
    return send(res, 403, { error: 'Neplatný požadavek.' }); // jednoduchá ochrana proti CSRF
  }
  const body = req.method === 'GET' ? {} : await readBody(req);
  const result = await r.handler({ req, res, params, body, user, query: url.searchParams });
  send(res, 200, result);
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Nenalezeno'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

async function onRequest(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    if (e instanceof S.AppError) return send(res, e.status, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    send(res, 500, { error: 'Interní chyba serveru.' });
  }
}

// ---------- start ----------
const fresh = store.load();
if (fresh || process.argv.includes('--seed')) {
  seed();
  console.log('Vytvořena ukázková data.');
}
S.cleanup();
setInterval(() => { try { S.cleanup(); } catch (e) { console.error(e); } }, 60 * 1000).unref();

if (TLS && !(fs.existsSync(TLS_CERT) && fs.existsSync(TLS_KEY))) {
  console.error('Chybí TLS certifikát. Vygenerujte jej příkazem: npm run cert');
  process.exit(1);
}

const server = TLS
  ? https.createServer({ cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) }, onRequest)
  : http.createServer(onRequest);

server.listen(PORT, () => {
  console.log(`Nástup zaměstnance – prototyp běží na ${TLS ? 'https' : 'http'}://localhost:${PORT}`);
  if (!TLS) console.log('Vývojový režim bez TLS. Pro HTTPS (NFR02): npm run cert && npm run start:https');
});

if (TLS) {
  // Nešifrované spojení se nepřijímá – pouze trvalé přesměrování na HTTPS.
  http.createServer((req, res) => {
    const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
    res.writeHead(308, { Location: `https://${host}:${PORT}${req.url}` });
    res.end();
  }).listen(HTTP_REDIRECT_PORT, () => console.log(`HTTP :${HTTP_REDIRECT_PORT} pouze přesměrovává na HTTPS.`));
}
