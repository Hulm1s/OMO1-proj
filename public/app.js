/* Prototyp: Digitální nástup zaměstnance – klientská aplikace (vanilla JS, hash router). */
'use strict';

const state = { me: null, meta: null, notifTimer: null };
const app = document.getElementById('app');

// ---------- pomocné ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
const fmtD = s => s ? new Date(s).toLocaleDateString('cs-CZ') : '–';
const fmtDT = s => s ? new Date(s).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
const pct = v => v == null ? '–' : Math.round(v * 100) + ' %';
function fmtHours(h) {
  if (h == null) return '–';
  if (h < 24) return h.toFixed(1).replace('.', ',') + ' h';
  const d = Math.floor(h / 24), r = Math.round(h - d * 24);
  return d + ' d' + (r ? ' ' + r + ' h' : '');
}
function localInput(d) {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 16);
}
const today = () => new Date().toISOString().slice(0, 10);

async function api(method, url, body) {
  const opt = { method, headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.error || 'Chyba ' + r.status);
    e.status = r.status; e.errors = data.errors || {};
    if (r.status === 401 && !/^\/api\/(q|i)\//.test(url)) { state.me = null; location.hash = '#/login'; }
    throw e;
  }
  return data;
}

function toast(msg, type) {
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'ok');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function act(fn) {
  return async (ev) => {
    if (ev) ev.preventDefault();
    const btn = ev && ev.currentTarget && ev.currentTarget.tagName === 'FORM' ? $('button[type=submit]', ev.currentTarget) : ev && ev.currentTarget;
    if (btn) btn.disabled = true;
    try { await fn(ev); } catch (e) { toast(e.message, 'err'); showErrors(e.errors); } finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
  };
}

function showErrors(errors) {
  $$('.field-error').forEach(x => x.remove());
  $$('.invalid').forEach(x => x.classList.remove('invalid'));
  Object.entries(errors || {}).forEach(([k, msg]) => {
    const input = document.querySelector(`[name="${k}"]`);
    if (!input) return;
    input.classList.add('invalid');
    const p = document.createElement('div');
    p.className = 'field-error'; p.textContent = msg;
    (input.closest('.field') || input.parentElement).appendChild(p);
  });
}

const badge = (text, kind) => `<span class="badge ${kind || ''}">${esc(text)}</span>`;
const PHASE_KIND = { check_failed: 'bad', invited: 'wait', submitted: 'todo', correction: 'wait', expired: 'bad', it_returned: 'bad', preparing: 'info', ready: 'info', handed_over: 'ok2', completed: 'ok' };

// ---------- layout ----------
const NAV = {
  hr: [['#/hr', 'Nástupy'], ['#/hr/new', 'Nový nástup'], ['#/audit', 'Audit']],
  it: [['#/it', 'Tickety']],
  coord: [['#/coord', 'Nástupy'], ['#/coord/calendar', 'Sdílený kalendář']],
  owner: [['#/owner', 'Metriky'], ['#/audit', 'Audit'], ['#/owner/integrations', 'Integrace'], ['#/owner/settings', 'Nastavení']]
};
const HOME = { hr: '#/hr', it: '#/it', coord: '#/coord', owner: '#/owner' };

function layout(html) {
  const me = state.me;
  const nav = (NAV[me.role] || []).map(([h, l]) => {
    const active = location.hash === h || (location.hash.startsWith(h + '/') && !NAV[me.role].some(([h2]) => h2 !== h && location.hash.startsWith(h2)));
    return `<a href="${h}" class="${active ? 'active' : ''}">${esc(l)}</a>`;
  }).join('');
  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="${HOME[me.role]}"><img src="/favicon.svg" alt=""> Nástup zaměstnance</a>
      <nav class="mainnav">${nav}<a href="#/mailbox" class="demo-link" title="Simulovaná pošta – jen pro demo">✉ Schránka (demo)</a></nav>
      <div class="userbox">
        <button class="bell" id="bell" aria-label="Upozornění">🔔<span id="bellCount" class="count hidden"></span></button>
        <div class="who"><strong>${esc(me.name)}</strong><small>${esc(me.roleLabel)}</small></div>
        <button class="btn ghost small" id="logout">Odhlásit</button>
      </div>
      <div id="notifPanel" class="notif-panel hidden"></div>
    </header>
    <main class="container">${html}</main>`;
  $('#logout').onclick = act(async () => { await api('POST', '/api/logout'); state.me = null; location.hash = '#/login'; });
  $('#bell').onclick = toggleNotifs;
  refreshNotifs();
}

async function refreshNotifs() {
  if (!state.me || !$('#bellCount')) return;
  try {
    const list = await api('GET', '/api/notifications');
    const unread = list.filter(n => !n.read).length;
    const c = $('#bellCount');
    if (!c) return;
    c.textContent = unread; c.classList.toggle('hidden', !unread);
    $('#notifPanel').innerHTML = `<h4>Upozornění</h4>` + (list.length ? list.map(n => `
      <a class="notif ${n.read ? '' : 'unread'}" href="${notifLink(n)}"><span>${esc(n.text)}</span><small>${fmtDT(n.at)}</small></a>`).join('') : '<p class="muted">Žádná upozornění.</p>');
  } catch (e) { /* ignore */ }
}
function notifLink(n) {
  if (state.me.role === 'hr') return '#/hr/case/' + n.caseId;
  if (state.me.role === 'coord') return '#/coord/case/' + n.caseId;
  if (state.me.role === 'it') { const m = /IT-\d+/.exec(n.text); return m ? '#/it/ticket/' + m[0] : '#/it'; }
  return '#/owner';
}
async function toggleNotifs() {
  const p = $('#notifPanel');
  p.classList.toggle('hidden');
  if (!p.classList.contains('hidden')) { await api('POST', '/api/notifications/read'); $('#bellCount').classList.add('hidden'); }
}
document.addEventListener('click', e => {
  const p = $('#notifPanel');
  if (p && !p.classList.contains('hidden') && !e.target.closest('#notifPanel') && !e.target.closest('#bell')) p.classList.add('hidden');
});

function card(title, body, extra) {
  return `<section class="card ${extra || ''}">${title ? `<h3>${title}</h3>` : ''}${body}</section>`;
}
function dl(rows) {
  return `<dl class="dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v == null || v === '' ? '<span class="muted">–</span>' : v}</dd>`).join('')}</dl>`;
}
function auditTable(rows) {
  if (!rows.length) return '<p class="muted">Žádné záznamy.</p>';
  return `<div class="table-wrap"><table class="table compact"><thead><tr><th>Čas</th><th>Kdo</th><th>Akce</th><th>Objekt</th><th>Změny (původní → nová hodnota)</th></tr></thead><tbody>
    ${rows.map(a => `<tr><td class="nowrap">${fmtDT(a.at)}</td><td>${esc(a.actor)}<br><small class="muted">${esc(state.meta.roles[a.role] || a.role)}</small></td><td>${esc(a.action)}${a.details ? `<br><small class="muted">${esc(a.details)}</small>` : ''}</td><td class="nowrap">${esc(a.entity)}</td>
      <td>${(a.changes || []).map(c => `<div class="chg"><span class="muted">${esc(c.label)}:</span> ${c.old ? `<del>${esc(c.old)}</del> → ` : ''}<ins>${esc(c.new)}</ins></div>`).join('')}</td></tr>`).join('')}
  </tbody></table></div>`;
}

// ---------- router ----------
const routes = [
  [/^\/login$/, loginPage, null],
  [/^\/q\/([^/]+)$/, questionnairePage, null],
  [/^\/mailbox$/, mailboxPage, null],
  [/^\/i\/([^/]+)$/, invitePage, null],
  [/^\/hr$/, hrListPage, ['hr']],
  [/^\/hr\/new$/, hrNewPage, ['hr']],
  [/^\/hr\/case\/([^/]+)$/, hrCasePage, ['hr']],
  [/^\/audit$/, auditPage, ['hr', 'owner']],
  [/^\/it$/, itListPage, ['it']],
  [/^\/it\/ticket\/([^/]+)$/, itTicketPage, ['it']],
  [/^\/coord$/, coordListPage, ['coord']],
  [/^\/coord\/calendar$/, coordCalendarPage, ['coord']],
  [/^\/coord\/case\/([^/]+)$/, coordCasePage, ['coord']],
  [/^\/owner$/, ownerMetricsPage, ['owner']],
  [/^\/owner\/integrations$/, ownerIntegrationsPage, ['owner']],
  [/^\/owner\/settings$/, ownerSettingsPage, ['owner']]
];

async function render() {
  const path = location.hash.replace(/^#/, '') || '/';
  if (!state.meta) state.meta = await api('GET', '/api/meta');
  if (state.me === null && !/^\/(q|i)\//.test(path)) state.me = await api('GET', '/api/me').catch(() => null);
  for (const [re, fn, roles] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    if (roles && (!state.me || !roles.includes(state.me.role))) { location.hash = state.me ? HOME[state.me.role] : '#/login'; return; }
    try { await fn(...m.slice(1)); } catch (e) {
      if (e.status === 401) return;
      app.innerHTML = `<main class="container narrow">${card('Chyba', `<p>${esc(e.message)}</p><p><a href="#/">Zpět</a></p>`)}</main>`;
    }
    window.scrollTo(0, 0);
    return;
  }
  location.hash = state.me ? HOME[state.me.role] : '#/login';
}
window.addEventListener('hashchange', render);
setInterval(refreshNotifs, 20000);

// ---------- přihlášení (simulace firemního SSO) ----------
async function loginPage() {
  if (state.me) { location.hash = HOME[state.me.role]; return; }
  const users = await api('GET', '/api/users');
  const desc = { hr: 'Zakládá nástupy, kontroluje dotazníky, spravuje HRIS', it: 'Tickety, účty, technika a její předání', coord: 'Pozvánky na BOZP a orientaci, adaptace', owner: 'Metriky procesu, audit, nastavení' };
  app.innerHTML = `
    <main class="login">
      <div class="login-box">
        <div class="brand big"><img src="/favicon.svg" alt=""> Nástup zaměstnance</div>
        <p class="muted">Prototyp digitalizovaného procesu nástupu (TO-BE). Přihlaste se firemním účtem – v prototypu je jednotné přihlášení (SSO) simulováno výběrem účtu.</p>
        <div class="user-grid">
          ${users.map(u => `<button class="user-card" data-id="${esc(u.id)}"><span class="avatar r-${esc(u.role)}">${esc(u.name.split(' ').map(x => x[0]).join(''))}</span>
            <span><strong>${esc(u.name)}</strong><small>${esc(u.roleLabel)}</small><em>${esc(desc[u.role])}</em></span></button>`).join('')}
        </div>
        <p class="center"><a href="#/mailbox">✉ Simulovaná e-mailová schránka nových zaměstnanců (demo)</a></p>
      </div>
    </main>`;
  $$('.user-card').forEach(b => b.onclick = act(async () => {
    await api('POST', '/api/login', { userId: b.dataset.id });
    state.me = await api('GET', '/api/me');
    location.hash = HOME[state.me.role];
  }));
}

// ---------- simulovaná schránka ----------
async function mailboxPage() {
  const mails = await api('GET', '/api/demo/mailbox');
  const html = `
    <div class="page-head"><h2>Simulovaná e-mailová schránka</h2><p class="muted">Jen pro demo: zprávy, které systém odeslal novým zaměstnancům. V ostrém provozu odcházejí přes firemní e-mailový server.</p></div>
    ${mails.length ? mails.map(m => `
      <article class="mail">
        <header><strong>${esc(m.subject)}</strong><small>${fmtDT(m.at)}</small></header>
        <div class="muted small">Komu: ${esc(m.to)}</div>
        <pre>${esc(m.body)}</pre>
        ${m.link ? `<a class="btn primary small" href="${esc(m.link.replace(/^.*#/, '#'))}">Otevřít odkaz z e-mailu</a>` : ''}
      </article>`).join('') : '<p class="muted">Schránka je prázdná.</p>'}`;
  if (state.me) layout(html);
  else app.innerHTML = `<header class="topbar simple"><a class="brand" href="#/login"><img src="/favicon.svg" alt=""> Nástup zaměstnance</a><a href="#/login">Přihlášení</a></header><main class="container narrow">${html}</main>`;
}

// ---------- e-dotazník (FR02–FR04, NFR07) ----------
async function questionnairePage(token) {
  const shell = inner => { app.innerHTML = `<header class="topbar simple"><span class="brand"><img src="/favicon.svg" alt=""> Vstupní dotazník</span></header><main class="container narrow q">${inner}</main>`; };
  let q;
  try { q = await api('GET', '/api/q/' + encodeURIComponent(token)); } catch (e) {
    const expired = /vypršela/.test(e.message);
    shell(card('Odkaz nelze použít', `<p>${esc(e.message)}</p>${expired ? '<button class="btn primary" id="reqnew">Požádat HR o nový odkaz</button>' : ''}`, 'center'));
    if (expired) $('#reqnew').onclick = act(async () => { await api('POST', `/api/q/${encodeURIComponent(token)}/request-new`); $('#reqnew').outerHTML = '<p class="ok-text">✓ Žádost odeslána. Nový odkaz vám přijde e-mailem.</p>'; });
    return;
  }
  const V = window.Validation;
  const corr = q.mode === 'correction';
  const editable = k => !corr || q.fields.includes(k);
  let lastGroup = null;
  const fieldsHtml = V.FIELDS.map(f => {
    let out = '';
    if (f.group && f.group !== lastGroup) { out += `${lastGroup ? '</fieldset>' : ''}<fieldset><legend>${esc(f.group)}</legend>`; lastGroup = f.group; }
    const val = q.data[f.key];
    const dis = editable(f.key) ? '' : 'disabled';
    const hl = corr && q.fields.includes(f.key) ? ' highlight' : '';
    const req = f.required ? ' <span class="req" aria-hidden="true">*</span>' : '';
    if (f.type === 'checkbox') {
      out += `<div class="field check${hl}"><label><input type="checkbox" name="${f.key}" ${val ? 'checked' : ''} ${dis}> <span>${esc(f.label)}${req}</span></label></div>`;
    } else if (f.type === 'select') {
      out += `<div class="field${hl}"><label for="f-${f.key}">${esc(f.label)}${req}</label><select id="f-${f.key}" name="${f.key}" ${dis}><option value="">– vyberte –</option>${f.options.map(o => `<option value="${esc(o.value)}" ${o.value === val ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`;
    } else {
      out += `<div class="field${hl}"><label for="f-${f.key}">${esc(f.label)}${req}</label><input id="f-${f.key}" name="${f.key}" type="${f.type === 'email' ? 'email' : f.type === 'tel' ? 'tel' : 'text'}" value="${esc(val)}" placeholder="${esc(f.placeholder || '')}" ${dis} autocomplete="off">${f.help ? `<small class="help">${esc(f.help)}</small>` : ''}</div>`;
    }
    return out;
  }).join('') + '</fieldset>';

  shell(`
    <div class="page-head"><h2>${corr ? 'Oprava údajů ve vstupním dotazníku' : 'Vítejte! Vyplňte prosím vstupní dotazník'}</h2>
      <p class="muted">Vyplnění trvá přibližně 10–15 minut. Odkaz je určen jen Vám, lze jej odeslat jednou a platí do <strong>${fmtDT(q.expiresAt)}</strong>. Rozpracované údaje se průběžně ukládají.</p></div>
    ${corr ? `<div class="alert warn"><strong>Personální oddělení žádá o opravu označených polí.</strong>${q.note ? `<p>${esc(q.note)}</p>` : ''}<p class="small">Upravit můžete jen zvýrazněná pole, ostatní údaje zůstávají beze změny.</p></div>` : ''}
    ${card('Údaje od personálního oddělení', dl([['Jméno a příjmení', esc(q.prefill.firstName + ' ' + q.prefill.lastName)], ['Pozice', esc(q.prefill.position)], ['Datum nástupu', fmtD(q.prefill.startDate)]]) + '<p class="small muted">Pokud je některý z těchto údajů chybný, kontaktujte personální oddělení.</p>', 'prefill')}
    <form id="qform" novalidate class="card">
      ${fieldsHtml}
      <div class="form-foot"><span id="draftState" class="muted small">${q.draftSaved ? 'Rozpracovaný dotazník načten.' : ''}</span>
      <button type="submit" class="btn primary">${corr ? 'Odeslat opravu' : 'Odeslat dotazník'}</button></div>
      <p class="small muted">Pole označená * jsou povinná. Údaje jsou přenášeny šifrovaně a zpracovávány v souladu s GDPR výhradně pro účely pracovního poměru.</p>
    </form>`);

  const form = $('#qform');
  const collect = () => {
    const d = {};
    V.FIELDS.forEach(f => { const el = form.elements[f.key]; d[f.key] = f.type === 'checkbox' ? el.checked : el.value; });
    return d;
  };
  const setFieldError = (key, msg) => {
    const el = form.elements[key];
    const box = el.closest('.field');
    const old = $('.field-error', box); if (old) old.remove();
    el.classList.toggle('invalid', !!msg);
    el.classList.toggle('valid', !msg && (el.type === 'checkbox' ? el.checked : !!el.value));
    if (msg) { const p = document.createElement('div'); p.className = 'field-error'; p.textContent = msg; box.appendChild(p); }
  };
  Object.entries(q.errors || {}).forEach(([k, m]) => setFieldError(k, m));
  V.FIELDS.forEach(f => {
    const el = form.elements[f.key];
    if (el.disabled) return;
    el.addEventListener('blur', () => setFieldError(f.key, V.validateField(f.key, f.type === 'checkbox' ? el.checked : el.value)));
    el.addEventListener('change', () => { if (el.classList.contains('invalid')) setFieldError(f.key, V.validateField(f.key, f.type === 'checkbox' ? el.checked : el.value)); scheduleDraft(); });
    el.addEventListener('input', scheduleDraft);
  });
  let draftT = null;
  function scheduleDraft() {
    clearTimeout(draftT);
    $('#draftState').textContent = 'Neuložené změny…';
    draftT = setTimeout(async () => {
      try { const r = await api('PUT', `/api/q/${encodeURIComponent(token)}/draft`, { data: collect() }); $('#draftState').textContent = 'Rozpracováno uloženo ' + new Date(r.savedAt).toLocaleTimeString('cs-CZ'); } catch (e) { $('#draftState').textContent = 'Uložení se nezdařilo.'; }
    }, 1200);
  }
  form.onsubmit = act(async () => {
    clearTimeout(draftT);
    const data = collect();
    const local = V.validateQuestionnaire(data);
    // FR02 / UC01 4a: prázdné povinné pole – dotazník nelze odeslat
    const missing = local.missing.filter(editable);
    if (missing.length) {
      missing.forEach(k => setFieldError(k, local.errors[k]));
      form.elements[missing[0]].focus();
      toast('Vyplňte prosím všechna povinná pole – jsou zvýrazněná.', 'err');
      return;
    }
    const invalid = Object.keys(local.errors).filter(editable);
    if (invalid.length) {
      invalid.forEach(k => setFieldError(k, local.errors[k]));
      if (!confirm('Některé údaje mají neplatný formát (' + invalid.map(k => V.FIELD_LABELS[k]).join(', ') + '). Doporučujeme je nejprve opravit. Odeslat přesto? Personální oddělení vás pak požádá o opravu.')) { form.elements[invalid[0]].focus(); return; }
    }
    let r;
    try {
      r = await api('POST', `/api/q/${encodeURIComponent(token)}/submit`, { data });
    } catch (e) {
      if (e.errors) Object.entries(e.errors).forEach(([k, m]) => setFieldError(k, m));
      throw e;
    }
    if (r.valid) shell(card('Děkujeme, dotazník byl přijat', `<div class="success-ico">✓</div><p>Údaje prošly automatickou kontrolou a byly předány personálnímu oddělení ke schválení. Do HRIS je nikdo nemusí ručně přepisovat.</p><p class="muted">Toto okno můžete zavřít.</p>`, 'center'));
    else shell(card('Dotazník byl odeslán, ale některé údaje neprošly kontrolou', `<div class="alert warn"><ul>${Object.entries(r.errors).map(([k, m]) => `<li><strong>${esc(V.FIELD_LABELS[k])}:</strong> ${esc(m)}</li>`).join('')}</ul></div><p>Personální oddělení vám pošle e-mail s odkazem, ve kterém tato pole opravíte.</p>`));
  });
}

// ---------- HR ----------
async function hrListPage() {
  const list = await api('GET', '/api/hr/cases');
  const todo = list.filter(c => ['submitted', 'check_failed', 'it_returned'].includes(c.phase) || (c.phase === 'expired' && c.newLinkRequested)).length;
  layout(`
    <div class="page-head row"><div><h2>Nástupy</h2><p class="muted">${list.length} nástupů · <strong>${todo}</strong> vyžaduje akci HR</p></div>
      <a class="btn primary" href="#/hr/new">+ Nový nástup</a></div>
    <div class="toolbar"><input id="search" placeholder="Hledat jméno, pozici…" class="search"></div>
    <div class="table-wrap card flush"><table class="table clickable" id="tbl"><thead><tr><th>ID</th><th>Jméno</th><th>Pozice</th><th>Nástup</th><th>Stav</th></tr></thead><tbody>
    ${list.map(c => `<tr data-href="#/hr/case/${esc(c.id)}" data-s="${esc((c.name + ' ' + c.position + ' ' + c.id).toLowerCase())}">
      <td class="mono">${esc(c.id)}</td><td><strong>${esc(c.name)}</strong></td><td>${esc(c.position)}<br><small class="muted">${esc(c.department)}</small></td><td class="nowrap">${fmtD(c.startDate)}</td><td>${badge(c.phaseLabel, PHASE_KIND[c.phase])}${c.newLinkRequested && c.phase === 'expired' ? ' ' + badge('žádá nový odkaz', 'todo') : ''}</td></tr>`).join('')}
    </tbody></table></div>`);
  bindRows();
  $('#search').oninput = e => { const q = e.target.value.toLowerCase(); $$('#tbl tbody tr').forEach(r => { r.hidden = !r.dataset.s.includes(q); }); };
}
function bindRows() { $$('tr[data-href]').forEach(r => r.onclick = () => { location.hash = r.dataset.href; }); }

function positionOptions(sel) {
  return state.meta.positions.map(p => `<option value="${esc(p.name)}" ${p.name === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}
function deptOptions(sel) {
  return state.meta.departments.map(d => `<option ${d === sel ? 'selected' : ''}>${esc(d)}</option>`).join('');
}

async function hrNewPage() {
  layout(`
    <div class="page-head"><h2>Nový nástup</h2><p class="muted">Po ověření totožnosti zadejte základní údaje. Systém zaměstnanci odešle jednorázový odkaz na e-dotazník platný 7 dní.</p></div>
    <form id="newform" class="card narrow-form" novalidate>
      <div class="field check"><label><input type="checkbox" name="identityVerified"> <span>Ověřil/a jsem totožnost nového zaměstnance (doklad totožnosti) <span class="req">*</span></span></label></div>
      <div class="grid2">
        <div class="field"><label>Jméno <span class="req">*</span></label><input name="firstName"></div>
        <div class="field"><label>Příjmení <span class="req">*</span></label><input name="lastName"></div>
      </div>
      <div class="field"><label>Osobní e-mail <span class="req">*</span></label><input name="personalEmail" type="email" placeholder="jmeno@domena.cz"><small class="help">Na tento e-mail přijde odkaz na dotazník.</small></div>
      <div class="grid2">
        <div class="field"><label>Pozice <span class="req">*</span></label><select name="position"><option value="">– vyberte –</option>${positionOptions()}</select></div>
        <div class="field"><label>Oddělení <span class="req">*</span></label><select name="department"><option value="">– vyberte –</option>${deptOptions()}</select></div>
      </div>
      <div class="field"><label>Datum nástupu <span class="req">*</span></label><input name="startDate" type="date" min="${today()}"></div>
      <div class="form-foot"><a href="#/hr" class="btn ghost">Zrušit</a><button class="btn primary" type="submit">Odeslat odkaz na e-dotazník</button></div>
    </form>`);
  const f = $('#newform');
  f.elements.position.onchange = () => { const p = state.meta.positions.find(x => x.name === f.elements.position.value); if (p) f.elements.department.value = p.department; };
  f.onsubmit = act(async () => {
    const body = { identityVerified: f.elements.identityVerified.checked };
    ['firstName', 'lastName', 'personalEmail', 'position', 'department', 'startDate'].forEach(k => { body[k] = f.elements[k].value; });
    const r = await api('POST', '/api/hr/cases', body);
    toast('Nástup založen, odkaz na e-dotazník odeslán.');
    location.hash = '#/hr/case/' + r.id;
  });
}

function stepper(phase) {
  const steps = [['Dotazník', ['invited', 'correction', 'expired']], ['Kontrola', ['submitted', 'check_failed']], ['HRIS + IT příprava', ['it_returned', 'preparing']], ['Technika připravena', ['ready']], ['Předání', ['handed_over']], ['Dokončeno', ['completed']]];
  const idx = steps.findIndex(s => s[1].includes(phase));
  return `<ol class="stepper">${steps.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? 'current' : ''}">${esc(s[0])}</li>`).join('')}</ol>`;
}

async function hrCasePage(id) {
  const c = await api('GET', '/api/hr/cases/' + encodeURIComponent(id));
  const V = window.Validation;
  const L = V.FIELD_LABELS;
  const fmtVal = (k, v) => k === 'souhlas' ? (v ? 'Ano' : 'Ne') : k === 'pojistovna' ? esc((V.INSURANCE.find(i => i.value === v) || {}).label || v) : esc(v);
  let actions = '';

  if (['invited', 'correction', 'expired'].includes(c.status)) {
    actions = card('Odkaz na e-dotazník', dl([
      ['Režim', c.link.mode === 'correction' ? 'Oprava vybraných polí: ' + esc(c.link.fields.map(f => L[f]).join(', ')) : 'Vyplnění celého dotazníku'],
      ['Odesláno', fmtDT(c.link.issuedAt)], ['Platí do', fmtDT(c.link.expiresAt) + (c.status === 'expired' ? ' ' + badge('vypršel', 'bad') : '')],
      ['Rozpracováno', c.hasDraft ? 'Ano (uloženo šifrovaně)' : 'Ne'], ['Počet odeslaných odkazů', c.linksIssued]
    ]) + (c.newLinkRequestedAt ? `<div class="alert warn small">Zaměstnanec ${fmtDT(c.newLinkRequestedAt)} požádal o nový odkaz.</div>` : '') + `<div class="actions"><button class="btn" id="resend">Odeslat nový odkaz</button><span class="small muted">Původní odkaz tím přestane platit.</span></div>`);
  }
  if (['submitted', 'check_failed'].includes(c.status) && c.submission) {
    const ce = c.checkErrors || {};
    const failed = c.status === 'check_failed';
    actions = card(failed ? 'Úkol: vyžádat opravu údajů' : 'Schválení dotazníku', `
      ${failed ? `<div class="alert bad small">✗ Automatická kontrola (${fmtDT(c.submittedAt)}) našla chyby – dotazník je ve stavu <strong>k opravě</strong>. Chybná pole jsou předvyplněná, doplňte poznámku a odešlete žádost o opravu.</div>`
        : `<div class="alert ok small">✓ Automatická kontrola proběhla úspěšně (${fmtDT(c.submittedAt)}). Schválením se údaje uloží do HRIS bez ručního přepisu. Pokud najdete věcnou chybu, označte pole a vyžádejte opravu.</div>`}
      <form id="reviewform"><div class="table-wrap"><table class="table review"><thead><tr><th>Údaj</th><th>Hodnota</th><th class="center">Chybné</th></tr></thead><tbody>
        ${V.FIELDS.filter(f => f.key !== 'souhlas').map(f => `<tr class="${ce[f.key] ? 'err-row' : ''}"><td>${esc(f.label)}</td><td>${fmtVal(f.key, c.submission[f.key]) || '<span class="muted">–</span>'}${ce[f.key] ? `<div class="field-error">${esc(ce[f.key])}</div>` : ''}</td><td class="center"><input type="checkbox" name="fix" value="${f.key}" ${ce[f.key] ? 'checked' : ''} aria-label="Označit ${esc(f.label)} jako chybné"></td></tr>`).join('')}
        <tr><td>Souhlas / prohlášení</td><td>${fmtVal('souhlas', c.submission.souhlas)}</td><td></td></tr>
      </tbody></table></div>
      <div class="field"><label>Poznámka pro zaměstnance (u žádosti o opravu)</label><textarea name="note" rows="2" placeholder="Např. Doplňte prosím číslo popisné."></textarea></div>
      <div class="actions">${failed ? '' : '<button type="button" class="btn primary" id="approve">✓ Schválit a uložit do HRIS</button>'}<button type="button" class="btn ${failed ? 'primary' : 'warn'}" id="reqfix">Odeslat žádost o opravu označených polí</button></div></form>`, 'accent');
  }
  if (c.ticket && c.ticket.accountStatus === 'returned') {
    actions += card('IT vrátilo údaje k opravě', `<div class="alert bad"><strong>${esc(c.ticket.id)}:</strong> ${esc(c.ticket.returnNote)}<br><small>Chybné údaje: ${esc((c.ticket.returnFields || []).map(f => state.meta.hrisEditable[f]).join(', '))}</small></div>` + hrisForm(c, true), 'accent');
  }

  const hr = c.hris;
  layout(`
    <div class="page-head row"><div><a href="#/hr" class="back">← Nástupy</a><h2>${esc(c.name)} <span class="mono muted">${esc(c.id)}</span></h2><p>${badge(c.phaseLabel, PHASE_KIND[c.phase])}</p></div></div>
    ${stepper(c.phase)}
    <div class="grid-main">
      <div>${actions}
        ${hr ? card('Zaměstnanec v HRIS <span class="mono muted">' + esc(hr.id) + '</span>', dl([
          ['Stav nástupu', badge(hr.status, hr.status === 'dokončen' ? 'ok' : 'info')], ['Jméno a příjmení', esc(hr.firstName + ' ' + hr.lastName)], ['Pozice', esc(hr.position)], ['Oddělení', esc(hr.department)], ['Datum nástupu', fmtD(hr.startDate)],
          ...(hr.personal && hr.personal.rodneCislo ? [['Datum narození', fmtD(hr.personal.datumNarozeni)], ...V.FIELDS.filter(f => f.key !== 'souhlas').map(f => [f.label, fmtVal(f.key, hr.personal[f.key])])] : [['Osobní údaje', '<span class="muted">doplní se po schválení e-dotazníku</span>']])
        ]) + `<p class="small muted">🔒 Osobní údaje jsou v HRIS uložené šifrovaně (AES-256-GCM). Aktualizováno ${fmtDT(hr.updatedAt)}.</p>` +
          (c.ticket && c.ticket.accountStatus !== 'returned' && c.ticket.status === 'open' ? `<details><summary>Upravit základní údaje v HRIS</summary>${hrisForm(c, false)}</details>` : '')) : ''}
        ${card('Auditní stopa', auditTable(c.audit.slice().reverse()))}
      </div>
      <aside>
        ${card('Základní údaje', dl([['Pozice', esc(c.position)], ['Oddělení', esc(c.department)], ['Nástup', fmtD(c.startDate)], ['Osobní e-mail', esc(c.personalEmail)], ['Stav e-dotazníku', esc(c.qState)], ['Totožnost ověřil/a', esc(c.identityVerified.by) + '<br><small class="muted">' + fmtDT(c.identityVerified.at) + '</small>'], ['Založeno', fmtDT(c.createdAt)]]))}
        ${c.ticket ? card('IT ticket ' + esc(c.ticket.id), dl([['Stav', badge(c.ticket.state, c.ticket.status === 'closed' ? 'ok' : 'info')], ['Řešitel', esc(c.ticket.assignee)], ['Údaje pro účty', { pending: 'Čeká na kontrolu IT', confirmed: 'Potvrzeno', returned: 'Vráceno HR' }[c.ticket.accountStatus]], ['Balíček', esc(c.ticket.packageName)], ['Technika', esc(c.ticket.equipment)], ['Účet', c.ticket.accounts ? esc(c.ticket.accounts.login) : null], ['Připraveno', fmtDT(c.ticket.readyAt)], ['Uzavřen', fmtDT(c.ticket.closedAt)]])) : ''}
        ${c.ticket ? card('Adaptace', dl([['Pozvánka', c.onboarding.invites.filter(i => ['sent', 'accepted'].includes(i.status)).map(i => fmtDT(i.start) + (i.status === 'accepted' ? ' ✓' : '')).join('') || null], ['Přeplánování', c.onboarding.invites.filter(i => ['postponed', 'declined'].includes(i.status)).length], ['BOZP', fmtD(c.onboarding.ohsAt)], ['Seznámení s pracovištěm', fmtD(c.onboarding.orientationAt)], ['Školení k systémům', fmtD(c.onboarding.trainingAt)], ['Dokončeno', fmtDT(c.onboarding.completedAt)]])) : ''}
        ${card('Kontroly a opravy', `
          <h4>Automatické kontroly (${c.autoChecks.length})</h4>
          ${c.autoChecks.length ? '<ul class="plain">' + c.autoChecks.map(a => `<li>${a.ok ? '✅' : '❌'} ${fmtDT(a.at)} <small class="muted">${a.ms} ms</small>${a.errorFields.length ? '<br><small>' + esc(a.errorFields.map(f => L[f]).join(', ')) + '</small>' : ''}</li>`).join('') + '</ul>' : '<p class="muted small">Zatím žádné.</p>'}
          <h4>Žádosti o opravu (${c.correctionRequests.length})</h4>
          ${c.correctionRequests.length ? '<ul class="plain">' + c.correctionRequests.map(r => `<li>${fmtDT(r.at)} – ${esc(r.fields.map(f => L[f]).join(', '))}<br><small class="muted">${r.resolvedAt ? 'opraveno ' + fmtDT(r.resolvedAt) : 'čeká na opravu'}</small></li>`).join('') + '</ul>' : '<p class="muted small">Žádné.</p>'}
          <h4>Vrácení z IT (${c.itReturns.length})</h4>
          ${c.itReturns.length ? '<ul class="plain">' + c.itReturns.map(r => `<li>${fmtDT(r.at)} – ${esc(r.note)}<br><small class="muted">${r.resolvedAt ? 'opraveno v HRIS ' + fmtDT(r.resolvedAt) : 'čeká na opravu'}</small></li>`).join('') + '</ul>' : '<p class="muted small">Žádné.</p>'}`)}
      </aside>
    </div>`);

  const reload = () => hrCasePage(id);
  if ($('#resend')) $('#resend').onclick = act(async () => { await api('POST', `/api/hr/cases/${id}/resend`); toast('Nový odkaz odeslán.'); reload(); });
  if ($('#approve')) $('#approve').onclick = act(async () => {
    if ($$('input[name=fix]:checked').length && !confirm('Máte označená chybná pole. Opravdu schválit bez opravy?')) return;
    const r = await api('POST', `/api/hr/cases/${id}/approve`);
    toast(`Uloženo do HRIS (${r.hrisId}), automaticky vytvořen IT ticket ${r.ticketId}.`); reload();
  });
  if ($('#reqfix')) $('#reqfix').onclick = act(async () => {
    const fields = $$('input[name=fix]:checked').map(x => x.value);
    await api('POST', `/api/hr/cases/${id}/correction`, { fields, note: $('#reviewform').elements.note.value });
    toast('Žádost o opravu odeslána zaměstnanci.'); reload();
  });
  $$('form.hrisform').forEach(f => f.onsubmit = act(async () => {
    const body = {}; ['firstName', 'lastName', 'position', 'department', 'startDate'].forEach(k => { body[k] = f.elements[k].value; });
    await api('POST', `/api/hr/cases/${id}/hris`, body);
    toast('Údaje v HRIS opraveny, ticket aktualizován.'); reload();
  }));
}

function hrisForm(c, highlight) {
  const hr = c.hris; const ret = highlight ? (c.ticket.returnFields || []) : [];
  const h = k => ret.includes(k) ? ' highlight' : '';
  return `<form class="hrisform" novalidate>
    <div class="grid2"><div class="field${h('firstName')}"><label>Jméno</label><input name="firstName" value="${esc(hr.firstName)}"></div>
    <div class="field${h('lastName')}"><label>Příjmení</label><input name="lastName" value="${esc(hr.lastName)}"></div></div>
    <div class="grid2"><div class="field${h('position')}"><label>Pozice</label><select name="position">${positionOptions(hr.position)}</select></div>
    <div class="field${h('department')}"><label>Oddělení</label><select name="department">${deptOptions(hr.department)}</select></div></div>
    <div class="field${h('startDate')}"><label>Datum nástupu</label><input type="date" name="startDate" value="${esc(hr.startDate)}"></div>
    <div class="actions"><button class="btn primary" type="submit">Uložit opravu do HRIS${highlight ? ' a vrátit IT' : ''}</button></div></form>`;
}

async function auditPage() {
  const rows = await api('GET', '/api/owner/audit');
  layout(`<div class="page-head"><h2>Auditní záznamy</h2><p class="muted">Každá změna údajů a stavu ticketu – kdo, kdy, co (NFR05). Záznamy neobsahují hodnoty osobních údajů, jen názvy polí.</p></div>
    <div class="toolbar"><input id="search" class="search" placeholder="Filtrovat…"></div>
    <div class="card flush" id="auditBox">${auditTable(rows)}</div>`);
  $('#search').oninput = e => { const q = e.target.value.toLowerCase(); $$('#auditBox tbody tr').forEach(r => { r.hidden = !r.textContent.toLowerCase().includes(q); }); };
}

// ---------- IT (UC02) ----------
const TSTATE_KIND = { new: 'todo', waiting_delivery: 'wait', ready: 'info', handed_over: 'ok' };

async function itListPage() {
  const list = await api('GET', '/api/it/tickets');
  const ACC = { pending: badge('Ke kontrole', 'todo'), confirmed: badge('Potvrzeno', 'ok2'), returned: badge('Vráceno HR', 'bad') };
  const rows = l => l.map(t => `<tr data-href="#/it/ticket/${esc(t.id)}"><td class="mono">${esc(t.id)}</td><td><strong>${esc(t.name)}</strong><br><small class="muted">${esc(t.position)}</small></td><td class="nowrap">${fmtD(t.startDate)}</td>
    <td>${ACC[t.accountStatus]}${t.accounts ? ' ' + badge('Účty', 'ok') : ''}</td><td>${esc(t.equipment)}<br>${t.standard ? badge('standard', '') : badge('objednávka', 'wait')}</td><td>${badge(t.stateLabel, TSTATE_KIND[t.state])}${t.assignee ? `<br><small class="muted">${esc(t.assignee)}</small>` : ''}</td></tr>`).join('');
  const open = list.filter(t => t.status === 'open'), closed = list.filter(t => t.status !== 'open');
  const head = '<thead><tr><th>Ticket</th><th>Zaměstnanec</th><th>Nástup</th><th>Účty</th><th>Technika</th><th>Stav / řešitel</th></tr></thead>';
  layout(`<div class="page-head"><h2>IT tickety – nástupy</h2><p class="muted">Tickety vznikají automaticky z HRIS. IT vidí jen údaje potřebné pro účty a techniku (bez rodného čísla a čísla účtu).</p></div>
    <h3 class="section">Otevřené (${open.length})</h3>
    <div class="card flush table-wrap"><table class="table clickable">${head}<tbody>${rows(open) || '<tr><td colspan="6" class="muted">Žádné otevřené tickety.</td></tr>'}</tbody></table></div>
    <h3 class="section">Předané (${closed.length})</h3>
    <div class="card flush table-wrap"><table class="table clickable">${head}<tbody>${rows(closed) || '<tr><td colspan="6" class="muted">Žádné.</td></tr>'}</tbody></table></div>`);
  bindRows();
}

async function itTicketPage(id) {
  const t = await api('GET', '/api/it/tickets/' + encodeURIComponent(id));
  const open = t.status === 'open';
  const ad = t.accountData;
  const E = state.meta.hrisEditable;

  let verify = `<p class="small muted">Údaje převzaté z HRIS. V ticketu je nelze přepsat – při chybě je vraťte HR k opravě v HRIS.</p>` +
    dl([['Jméno', esc(t.firstName)], ['Příjmení', esc(t.lastName)], ['Pozice', esc(t.position)], ['Oddělení', esc(t.department)], ['Datum nástupu', fmtD(t.startDate)], ['Přihlašovací jméno (konvence)', `<span class="mono">${esc(ad.suggestedLogin)}</span>`], ['Firemní e-mail', `<span class="mono">${esc(ad.suggestedEmail)}</span>`]]);
  if (ad.status === 'pending' && open) {
    verify += `<div class="actions"><button class="btn primary" id="confirm">✓ Potvrdit údaje</button><button class="btn warn" id="showReturn">Vrátit HR k opravě</button></div>
      <form id="returnform" class="hidden subform" novalidate>
        <div class="checks">${Object.entries(E).map(([k, l]) => `<label><input type="checkbox" name="rf" value="${k}"> ${esc(l)}</label>`).join('')}</div>
        <div class="field"><label>Poznámka pro HR – co je špatně</label><textarea name="note" rows="2"></textarea></div>
        <button class="btn warn" type="submit">Vrátit ticket HR</button></form>`;
  } else if (ad.status === 'returned') {
    verify = `<div class="alert bad">Vráceno HR k opravě v HRIS: ${esc(ad.returnNote)}</div>` + verify;
  } else if (ad.status === 'confirmed') {
    verify += `<p class="small ok-text">✓ Potvrdil/a ${esc(ad.confirmedBy)} ${fmtDT(ad.confirmedAt)}</p>`;
  }

  let accounts;
  if (t.accounts) accounts = `<div class="table-wrap"><table class="table compact"><thead><tr><th>Systém</th><th>Účet</th><th>Způsob založení</th><th>Stav</th></tr></thead><tbody>
      ${t.accounts.list.map(a => `<tr><td>${esc(a.system)}</td><td class="mono">${esc(a.name)}</td><td>${badge(a.method, a.method === 'automaticky' ? 'ok2' : '')}</td><td>${esc(a.state)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">Založeno ${fmtDT(t.accounts.createdAt)}, přihlašovací jméno zapsáno do ticketu.</p>`;
  else if (ad.status !== 'confirmed') accounts = '<p class="muted">Účty lze založit po potvrzení předvyplněných údajů.</p>';
  else accounts = `${t.autoAccounts ? '<div class="alert warn small">Automatické zakládání účtů je zapnuté, ale selhalo (výpadek integrace). Použijte záložní postup – ruční založení podle ticketu.</div>' : '<p class="small muted">Pilotní provoz: automatické zakládání účtů (FR10) je vypnuté. Založte účty ručně podle údajů v ticketu.</p>'}
    <form id="accform" class="inline-form" novalidate><div class="field"><label>Přihlašovací jméno</label><input name="login" value="${esc(ad.suggestedLogin)}" class="mono" readonly></div><button class="btn primary" type="submit">Založit účty ručně (doména + e-mail)</button></form>`;

  const eq = t.equipment;
  let equip = `<p><strong>${esc(t.package.name)}</strong> <span class="mono muted">${esc(t.package.code)}</span> ${t.package.standard ? badge('standardní – sklad', 'ok2') : badge('nestandardní – objednávka', 'wait')}</p>
    <ul class="items">${t.package.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
    <p>Stav: ${badge(eq.label, eq.status === 'ready' ? 'ok' : eq.status === 'reserved' ? 'info' : 'wait')} ${eq.orderNo ? `<small class="muted">obj. č. ${esc(eq.orderNo)}, objednáno ${fmtDT(eq.orderedAt)}</small>` : ''}</p>`;
  if (open && eq.status === 'to_order') equip += `<form id="orderform" class="inline-form" novalidate><div class="field"><label>Číslo objednávky</label><input name="orderNo" placeholder="OBJ-2026-…"></div><button class="btn" type="submit">Zaznamenat objednávku</button></form>`;
  if (open && eq.status === 'reserved') equip += `<div class="actions"><button class="btn primary" id="eqready">Technika ze skladu je připravena</button></div>`;
  if (open && eq.status === 'ordered') equip += `<div class="actions"><button class="btn primary" id="eqready">Technika dodána a připravena</button></div>`;

  let handover;
  if (t.handover) handover = `<div class="table-wrap"><table class="table compact"><thead><tr><th>Zařízení</th><th>Inventární č.</th><th>Sériové č.</th><th>Stav</th></tr></thead><tbody>
      ${t.handover.items.map(i => `<tr><td>${esc(i.item)}</td><td class="mono">${esc(i.inventoryNo)}</td><td class="mono">${esc(i.serialNo) || '–'}</td><td>${badge(i.state, 'ok')}</td></tr>`).join('')}</tbody></table></div>
      <p class="small">Předáno ${fmtDT(t.handover.at)} (${esc(t.handover.by)}) včetně přístupů. Ticket je ve stavu „předáno“ a uzavřen.</p>`;
  else if (t.state !== 'ready') handover = '<p class="muted">Předání bude možné, až bude ticket ve stavu „připraveno“ (technika i účty).</p>';
  else handover = `<form id="handform" novalidate><div class="table-wrap"><table class="table compact"><thead><tr><th>Zařízení</th><th>Inventární číslo *</th><th>Sériové číslo</th></tr></thead><tbody>
      ${t.package.items.map((i, n) => `<tr><td>${esc(i)}</td><td class="field"><input name="inv${n}" class="mono" placeholder="INV-…"></td><td><input name="ser${n}" class="mono" placeholder="volitelné"></td></tr>`).join('')}</tbody></table></div>
    <div class="field" style="max-width:260px"><label>Čas předání</label><input type="datetime-local" name="at" value="${localInput(new Date())}"></div>
    <button class="btn primary" type="submit">Zaznamenat předání techniky a přístupů</button></form>`;

  layout(`
    <div class="page-head"><a href="#/it" class="back">← Tickety</a><h2>${esc(t.id)} · ${esc(t.name)}</h2><p>${badge(t.stateLabel, TSTATE_KIND[t.state])} ${t.assignee ? `<small class="muted">řešitel: ${esc(t.assignee)}</small>` : ''}</p></div>
    <div class="grid-main">
      <div>
        ${card('1. Kontrola předvyplněných údajů pro účty', verify)}
        ${card('2. Uživatelské účty', accounts)}
        ${card('3. Technika', equip)}
        ${card('4. Předání techniky a přístupů', handover)}
      </div>
      <aside>
        ${card('Časy ticketu', dl([['Vytvořen (z HRIS)', fmtDT(t.createdAt)], ['Připraveno', fmtDT(t.readyAt)], ['Předáno', t.handover ? fmtDT(t.handover.at) : null]]))}
        ${card('Oznámení zaměstnanci', t.readinessNotifiedAt ? `<p>✉ Oznámení o připravenosti odesláno automaticky<br><small class="muted">${fmtDT(t.readinessNotifiedAt)}</small></p>` : '<p class="muted small">Odešle se automaticky, až bude ticket ve stavu „připraveno“ (technika i účty).</p>')}
        ${card('Historie ticketu', `<ul class="timeline">${t.history.slice().reverse().map(h => `<li><small class="muted">${fmtDT(h.at)} · ${esc(h.by)}</small><div>${esc(h.text)}</div></li>`).join('')}</ul>`)}
      </aside>
    </div>`);

  const reload = () => itTicketPage(id);
  const base = `/api/it/tickets/${encodeURIComponent(id)}`;
  if ($('#confirm')) $('#confirm').onclick = act(async () => {
    const r = await api('POST', base + '/confirm');
    if (r.autoError) toast(r.autoError, 'err'); else toast('Údaje potvrzeny.');
    reload();
  });
  if ($('#showReturn')) $('#showReturn').onclick = () => $('#returnform').classList.toggle('hidden');
  if ($('#returnform')) $('#returnform').onsubmit = act(async () => {
    await api('POST', base + '/return', { fields: $$('input[name=rf]:checked').map(x => x.value), note: $('#returnform').elements.note.value });
    toast('Ticket vrácen HR k opravě v HRIS.'); reload();
  });
  if ($('#accform')) $('#accform').onsubmit = act(async () => { await api('POST', base + '/accounts', { login: $('#accform').elements.login.value }); toast('Účty založeny.'); reload(); });
  if ($('#orderform')) $('#orderform').onsubmit = act(async () => { await api('POST', base + '/equipment', { action: 'order', orderNo: $('#orderform').elements.orderNo.value }); toast('Objednávka zaznamenána – ticket čeká na dodání.'); reload(); });
  if ($('#eqready')) $('#eqready').onclick = act(async () => { await api('POST', base + '/equipment', { action: 'ready' }); toast('Technika připravena.'); reload(); });
  if ($('#handform')) $('#handform').onsubmit = act(async () => {
    const f = $('#handform'); const inventory = {}, serial = {};
    t.package.items.forEach((_, n) => { inventory[n] = f.elements['inv' + n].value; serial[n] = f.elements['ser' + n].value; });
    await api('POST', base + '/handover', { inventory, serial, at: new Date(f.elements.at.value).toISOString() });
    toast('Předání zaznamenáno, ticket uzavřen.'); reload();
  });
}

// ---------- koordinátor (UC03) ----------
const INV_KIND = { sent: 'wait', accepted: 'ok2', declined: 'bad', postponed: '' };
function currentInvite(o) { return o.invites.find(i => ['sent', 'accepted', 'declined'].includes(i.status)); }
function inviteState(o) {
  if (o.completedAt) return badge('Dokončeno', 'ok');
  const a = currentInvite(o);
  if (!a) return badge('Pozvánka nezaslána', 'todo');
  const p = o.invites.filter(i => ['postponed', 'declined'].includes(i.status) && i !== a).length;
  return badge(a.status === 'declined' ? 'Termín odmítnut – navrhněte jiný' : 'Orientace ' + fmtDT(a.start), INV_KIND[a.status]) + (a.status === 'accepted' ? ' ✓' : '') + (p ? ' ' + badge('přeplánováno ' + p + '×', 'wait') : '');
}

async function coordListPage() {
  const list = await api('GET', '/api/coord/cases');
  const fresh = list.filter(c => !c.onboarding.invites.length && !c.onboarding.completedAt).length;
  layout(`<div class="page-head"><h2>Nástupy</h2><p class="muted">${fresh ? `<strong>${fresh}</strong> nových nástupů čeká na pozvánku na BOZP a orientaci.` : 'Všechny nástupy mají pozvánku.'} Koordinátor vidí jen jméno, pozici a termíny.</p></div>
    <div class="card flush table-wrap"><table class="table clickable"><thead><tr><th>Zaměstnanec</th><th>Pozice</th><th>Nástup</th><th>BOZP a orientace</th><th>Technika</th><th>BOZP · seznámení · školení</th></tr></thead><tbody>
    ${list.map(c => `<tr data-href="#/coord/case/${esc(c.id)}"><td><strong>${esc(c.name)}</strong></td><td>${esc(c.position)}</td><td class="nowrap">${fmtD(c.startDate)}</td><td>${inviteState(c.onboarding)}</td>
      <td>${c.handedOver ? badge('předána', 'ok') : badge('nepředána', '')}</td>
      <td class="nowrap">${['ohsAt', 'orientationAt', 'trainingAt'].map(k => c.onboarding[k] ? '✅' : '⬜').join(' ')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Zatím žádné nástupy.</td></tr>'}
    </tbody></table></div>`);
  bindRows();
}

async function coordCasePage(id) {
  const c = await api('GET', '/api/coord/cases/' + encodeURIComponent(id));
  const o = c.onboarding;
  const cur = currentInvite(o);
  const def = new Date(c.startDate + 'T08:00:00');
  const hostSel = sel => `<select name="hostId">${state.meta.coordinators.map(u => `<option value="${esc(u.id)}" ${u.name === sel || (!sel && u.id === state.me.id) ? 'selected' : ''}>${esc(u.name)}${u.id === state.me.id ? ' (já)' : ' (zástupce)'}</option>`).join('')}</select>`;
  let invite;
  if (o.completedAt) invite = '<p class="muted">Nástup je dokončen.</p>';
  else if (!cur) invite = `<p class="small muted">Doporučený termín: první den nástupu – BOZP a orientace proběhnou bez ohledu na stav IT ticketu.</p>
      <form id="invform" class="grid2" novalidate><div class="field"><label>Termín</label><input type="datetime-local" name="start" value="${localInput(def)}"></div>
      <div class="field"><label>Místo</label><input name="location" value="Zasedací místnost 2.07"></div>
      <div class="field"><label>Vede</label>${hostSel()}</div>
      <div class="actions span2"><button class="btn primary" type="submit">Odeslat pozvánku a zapsat do sdíleného kalendáře</button></div></form>`;
  else invite = `<p>${badge(cur.statusLabel, INV_KIND[cur.status])}</p>
      ${dl([['Termín', fmtDT(cur.start)], ['Místo', esc(cur.location)], ['Vede', esc(cur.host)], ['Odpověď zaměstnance', cur.respondedAt ? fmtDT(cur.respondedAt) + (cur.status === 'declined' ? ' – ' + esc(cur.reason) : '') : 'zatím neodpověděl/a']])}
      <details ${cur.status === 'declined' ? 'open' : ''}><summary>${cur.status === 'declined' ? 'Navrhnout jiný termín' : 'Přeplánovat termín'}</summary><form id="postform" class="grid2" novalidate>
      <div class="field"><label>Nový termín</label><input type="datetime-local" name="start" value="${localInput(new Date(Date.parse(cur.start) + 86400000))}"></div>
      <div class="field"><label>Místo</label><input name="location" value="${esc(cur.location)}"></div>
      <div class="field"><label>Vede</label>${hostSel(cur.host)}</div>
      ${cur.status === 'declined' ? '' : '<div class="field"><label>Důvod přeplánování</label><input name="reason" placeholder="Např. nemoc, kolize termínů"></div>'}
      <div class="actions span2"><button class="btn warn" type="submit">Odeslat nový termín</button></div></form></details>`;
  const S = state.meta.steps;
  const steps = Object.entries(S).map(([k, l]) => {
    const gated = k === 'training' && !c.handedOver;
    const right = o[k + 'At'] ? `<span class="muted">${fmtD(o[k + 'At'])}</span>` : o.completedAt ? '' : gated ? '<span class="small muted">čeká na předání techniky</span>'
      : `<span class="inline-form"><input type="date" data-step="${k}" value="${today()}"><button class="btn small" data-rec="${k}">Zaznamenat</button></span>`;
    return `<div class="steprow"><span>${o[k + 'At'] ? '✅' : '⬜'} ${esc(l)}</span>${right}</div>`;
  }).join('');
  const trainingHint = !c.handedOver && !o.completedAt ? '<div class="alert warn small">Technika zatím není předaná – školení k systémům počká. BOZP a seznámení s pracovištěm mohou proběhnout.</div>'
    : c.handedOver && !o.trainingAt ? '<div class="alert ok small">Technika je předaná – můžete začít školení k systémům.</div>' : '';

  layout(`<div class="page-head"><a href="#/coord" class="back">← Nástupy</a><h2>${esc(c.name)}</h2><p>${esc(c.position)} · nástup ${fmtD(c.startDate)} · ${inviteState(o)}</p></div>
    <div class="grid-main"><div>
      ${card('Pozvánka na BOZP a seznámení s pracovištěm', invite)}
      ${card('Absolvování', trainingHint + steps + (o.completedAt ? `<p class="ok-text">✓ Nástup dokončen ${fmtDT(o.completedAt)} (${esc(o.completedBy)})</p>` : `<div class="actions"><button class="btn primary" id="complete" ${o.ohsAt && o.orientationAt && o.trainingAt ? '' : 'disabled'}>Označit nástup jako dokončený</button></div>`))}
    </div><aside>
      ${card('Termíny', dl([['Nástup', fmtD(c.startDate)], ['Technika připravena', fmtDT(c.equipmentReadyAt)], ['Technika předána', fmtDT(c.handoverAt)]]))}
      ${card('Historie pozvánek', o.invites.length ? `<ul class="plain">${o.invites.slice().reverse().map(i => `<li>${fmtDT(i.start)} – ${esc(i.location)} <br>${badge(i.statusLabel, INV_KIND[i.status])} <small class="muted">vede ${esc(i.host)}</small>${i.reason ? `<br><small class="muted">${esc(i.reason)}</small>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">Zatím žádné.</p>')}
    </aside></div>`);
  const base = `/api/coord/cases/${encodeURIComponent(id)}`;
  const reload = () => coordCasePage(id);
  const formBody = f => ({ start: f.elements.start.value ? new Date(f.elements.start.value).toISOString() : '', location: f.elements.location.value, hostId: f.elements.hostId.value, reason: f.elements.reason ? f.elements.reason.value : '' });
  if ($('#invform')) $('#invform').onsubmit = act(async () => { await api('POST', base + '/invite', formBody($('#invform'))); toast('Pozvánka odeslána a zapsána do sdíleného kalendáře.'); reload(); });
  if ($('#postform')) $('#postform').onsubmit = act(async () => { await api('POST', base + '/reschedule', formBody($('#postform'))); toast('Nový termín odeslán zaměstnanci.'); reload(); });
  $$('[data-rec]').forEach(b => b.onclick = act(async () => { await api('POST', base + '/record', { step: b.dataset.rec, date: $(`[data-step="${b.dataset.rec}"]`).value }); toast('Zaznamenáno.'); reload(); }));
  if ($('#complete')) $('#complete').onclick = act(async () => { await api('POST', base + '/complete'); toast('Nástup dokončen.'); reload(); });
}

async function coordCalendarPage() {
  const ev = await api('GET', '/api/coord/calendar');
  const groups = {};
  ev.forEach(e => { const d = e.start.slice(0, 10); (groups[d] = groups[d] || []).push(e); });
  const hm = s => new Date(s).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
  layout(`<div class="page-head"><h2>Sdílený kalendář</h2><p class="muted">Události zapsané přes rozhraní sdíleného kalendáře – jsou v kalendáři koordinátora i nového zaměstnance.</p></div>
    ${Object.keys(groups).length ? Object.entries(groups).map(([d, list]) => `<div class="cal-day"><h4>${new Date(d).toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h4>
      ${list.map(e => `<div class="cal-ev ${e.status}"><span class="time">${hm(e.start)}–${hm(e.end)}</span><span><strong>${esc(e.title)}</strong><br><small class="muted">${esc(e.location)} · účastníci: ${esc(e.attendees.join(', '))}${e.status === 'cancelled' ? ' · zrušeno (přeplánováno)' : ''}</small></span></div>`).join('')}</div>`).join('') : '<p class="muted">Kalendář je prázdný.</p>'}`);
}

// pozvánka z pohledu nového zaměstnance (UC03 krok 3, 3a)
async function invitePage(token) {
  const shell = inner => { app.innerHTML = `<header class="topbar simple"><span class="brand"><img src="/favicon.svg" alt=""> Pozvánka</span></header><main class="container narrow">${inner}</main>`; };
  let inv;
  try { inv = await api('GET', '/api/i/' + encodeURIComponent(token)); } catch (e) { shell(card('Pozvánku nelze otevřít', `<p>${esc(e.message)}</p>`, 'center')); return; }
  const body = dl([['Událost', esc(inv.type)], ['Termín', fmtDT(inv.start)], ['Místo', esc(inv.location)], ['Vede', esc(inv.host)], ['Stav', badge(inv.statusLabel, INV_KIND[inv.status])]]);
  shell(card(`Dobrý den, ${esc(inv.name)}`, `<p>zveme Vás na školení BOZP a seznámení s pracovištěm.</p>${body}` + (inv.status === 'sent' ? `
    <div class="actions"><button class="btn primary" id="acc">✓ Potvrdit účast</button><button class="btn warn" id="dec">Termín mi nevyhovuje</button></div>
    <form id="decform" class="hidden subform" novalidate><div class="field"><label>Důvod (koordinátor vám navrhne jiný termín)</label><input name="reason"></div><button class="btn warn" type="submit">Odmítnout termín</button></form>` : '')));
  if (inv.status !== 'sent') return;
  const respond = (accept, reason) => act(async () => { await api('POST', `/api/i/${encodeURIComponent(token)}/respond`, { accept, reason }); toast(accept ? 'Účast potvrzena.' : 'Termín odmítnut, koordinátor navrhne jiný.'); invitePage(token); });
  $('#acc').onclick = respond(true);
  $('#dec').onclick = () => $('#decform').classList.toggle('hidden');
  $('#decform').onsubmit = ev => respond(false, $('#decform').elements.reason.value)(ev);
}

// ---------- vlastník procesu (FR14) ----------
async function ownerMetricsPage() {
  const m = await api('GET', '/api/owner/metrics');
  const T = m.targets;
  const kpi = (label, value, sub, note, ok) => `<div class="kpi">${ok == null ? '' : `<span class="kpi-flag ${ok ? 'ok' : 'bad'}">${ok ? 'v cíli' : 'mimo cíl'}</span>`}<span class="kpi-label">${esc(label)}</span><span class="kpi-value">${value}</span><span class="kpi-sub">${sub}</span>${note ? `<span class="kpi-note">${note}</span>` : ''}</div>`;
  const maxF = Math.max(1, ...m.funnel.map(f => f.count));
  const nfr = (ok, text) => `<span class="nfr ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'} ${esc(text)}</span>`;
  const q = m.questionnaires;
  layout(`<div class="page-head"><h2>Metriky procesu nástupu</h2><p class="muted">Vypočteno z auditních záznamů a dat procesu · ${m.totalCases} nástupů · ${fmtDT(m.generatedAt)}</p></div>
    <div class="kpis">
      ${kpi('Doba vyřízení IT ticketu', fmtHours(m.ticket.avg), `průměr z ${m.ticket.count} předaných · medián ${fmtHours(m.ticket.median)}`, `${m.ticket.open} otevřených`)}
      ${kpi('Odložené orientace', pct(m.orientation.share), `${m.orientation.postponed} z ${m.orientation.invited} pozvaných`, 'cíl ≤ ' + pct(T.postponedMax), m.orientation.share == null ? null : m.orientation.share <= T.postponedMax)}
      ${kpi('Vrácené dotazníky', pct(q.share), `${q.returned} z ${q.submitted} odeslaných · ${q.correctionRequests} žádostí o opravu`, `First-Time-Right ${pct(q.ftrShare)} (cíl ≥ ${pct(T.firstTimeRight)})`, q.ftrShare == null ? null : q.ftrShare >= T.firstTimeRight)}
      ${kpi('Opravy údajů', String(q.correctedFields + m.hrisCorrections.fields), `${q.correctedFields} v dotazníku · ${m.hrisCorrections.fields} v HRIS`, `${m.hrisCorrections.itReturns}× vráceno z IT`)}
    </div>
    <div class="grid2 wide">
      ${card('Rozpracovanost procesu', `<div class="bars">${m.funnel.map(f => `<div class="bar-row"><span class="bar-label">${esc(f.label)}</span><span class="bar"><span style="width:${(f.count / maxF) * 100}%"></span></span><span class="bar-val">${f.count}</span></div>`).join('')}</div>`)}
      ${card('Automatizace a cílové hodnoty', dl([
        ['Automatické kontroly', `${m.autoCheck.total} (neprošlo ${m.autoCheck.rejected})`],
        ['Doba kontroly (max.)', `${m.autoCheck.maxMs == null ? '–' : m.autoCheck.maxMs.toFixed(2).replace('.', ',') + ' ms'} ${m.autoCheck.maxMs == null ? '' : nfr(m.autoCheck.maxMs <= T.checkMs, 'NFR01 ≤ 5 s')}`],
        ['Vznik ticketu po uložení do HRIS', `${m.ticket.creationLatencyMsAvg == null ? '–' : Math.round(m.ticket.creationLatencyMsAvg) + ' ms'} ${m.ticket.creationLatencyMsAvg == null ? '' : nfr(m.ticket.creationLatencyMsAvg <= T.ticketCreationMs, 'NFR01 ≤ 1 min')}`],
        ['Ticket – standardní balíček', fmtHours(m.ticket.standardAvg)],
        ['Ticket – nestandardní technika', fmtHours(m.ticket.nonStandardAvg)],
        ['Účty založené automaticky', `${m.accounts.automatic} z ${m.accounts.total}`],
        ['Dokončené nástupy', `${m.completion.completed} · průměrně ${m.completion.leadDays.avg == null ? '–' : m.completion.leadDays.avg.toFixed(1).replace('.', ',') + ' dne'} od založení`]
      ]))}
    </div>
    ${card('Přehled nástupů', `<div class="table-wrap"><table class="table compact"><thead><tr><th>ID</th><th>Pozice</th><th>Nástup</th><th>Stav</th><th class="center">FTR</th><th class="num">Opravy dotazníku</th><th class="num">Vráceno z IT</th><th>Ticket</th><th class="num">Do připravenosti</th><th class="num">Doba ticketu</th><th class="num">Přeplánování</th></tr></thead><tbody>
      ${m.rows.map(r => `<tr><td class="mono">${esc(r.id)}</td><td>${esc(r.position)}${r.standard === false ? ' ' + badge('nestand.', 'wait') : ''}</td><td class="nowrap">${fmtD(r.startDate)}</td><td>${esc(r.phaseLabel)}</td><td class="center">${r.firstTimeRight == null ? '–' : r.firstTimeRight ? '✓' : '✗'}</td><td class="num">${r.corrections}</td><td class="num">${r.itReturns}</td><td>${esc(r.ticketState || '–')}${r.accountsMethod ? `<br><small class="muted">účty ${esc(r.accountsMethod)}</small>` : ''}</td><td class="num">${fmtHours(r.readyHours)}</td><td class="num">${fmtHours(r.ticketHours)}</td><td class="num">${r.postponed}</td></tr>`).join('')}
    </tbody></table></div><p class="small muted">Vlastník procesu vidí jen anonymizovaný přehled (bez jmen a osobních údajů).</p>`)}`);
}

async function ownerIntegrationsPage() {
  const log = await api('GET', '/api/owner/integrations');
  layout(`<div class="page-head"><h2>Integrace</h2><p class="muted">Volání stávajících systémů přes jejich API (NFR09). V prototypu jsou HRIS, helpdesk, kalendář, e-mail a adresářová služba simulované.</p></div>
    <div class="card flush table-wrap"><table class="table compact"><thead><tr><th>Čas</th><th>Systém</th><th>Operace</th><th>Výsledek</th></tr></thead><tbody>
    ${log.map(l => `<tr><td class="nowrap">${fmtDT(l.at)}</td><td>${esc(l.system)}</td><td>${esc(l.operation)}${l.detail ? `<br><small class="muted">${esc(l.detail)}</small>` : ''}</td><td>${l.ok ? badge('OK', 'ok') : badge('Chyba', 'bad')}</td></tr>`).join('')}
    </tbody></table></div>`);
}

async function ownerSettingsPage() {
  const s = await api('GET', '/api/owner/settings');
  layout(`<div class="page-head"><h2>Nastavení</h2></div>
    ${card('Automatické zakládání účtů (FR10)', `<label class="switch"><input type="checkbox" id="autoAccounts" ${s.autoAccounts ? 'checked' : ''}><span>Po potvrzení údajů IT systém automaticky založí účty (doména, e-mail) a zapíše login do ticketu.</span></label><p class="small muted">Priorita C – podle plánu změny se zapíná až po pilotním provozu.</p>`)}
    ${card('Simulace výpadku integrace (NFR06)', `<label class="switch"><input type="checkbox" id="integrationOutage" ${s.integrationOutage ? 'checked' : ''}><span>Adresářová služba je nedostupná – IT použije záložní postup a založí účty ručně podle ticketu.</span></label>`)}
    ${card('Uchování dat (NFR10)', `<p>Rozpracované a neodeslané dotazníky se po vypršení odkazu automaticky mažou (kontrola běží každou minutu).</p><div class="actions"><button class="btn" id="cleanup">Spustit úklid nyní</button></div>`)}
    ${card('Ukázková data', `<p>Smaže všechna data a vytvoří znovu ukázkové nástupy v různých fázích procesu.</p><div class="actions"><button class="btn warn" id="reset">Obnovit ukázková data</button></div>`)}`);
  ['autoAccounts', 'integrationOutage'].forEach(k => {
    $('#' + k).onchange = e => api('POST', '/api/owner/settings', { [k]: e.target.checked }).then(() => toast('Nastavení uloženo.'), err => toast(err.message, 'err'));
  });
  $('#cleanup').onclick = act(async () => { const r = await api('POST', '/api/owner/cleanup'); toast(`Úklid dokončen. Smazáno rozpracovaných dotazníků: ${r.deletedDrafts}.`); });
  $('#reset').onclick = act(async () => { if (!confirm('Opravdu smazat všechna data a obnovit ukázková?')) return; await api('POST', '/api/owner/reset-demo'); toast('Ukázková data obnovena.'); });
}

render();
