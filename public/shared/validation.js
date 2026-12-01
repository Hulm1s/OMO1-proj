/*
 * Sdílená definice e-dotazníku a automatické kontroly údajů (FR02, FR03, NFR07).
 * Stejný kód běží na serveru (autoritativní kontrola) i v prohlížeči (okamžitá zpětná vazba).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Validation = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var INSURANCE = [
    { value: '111', label: '111 – Všeobecná zdravotní pojišťovna' },
    { value: '201', label: '201 – Vojenská zdravotní pojišťovna' },
    { value: '205', label: '205 – Česká průmyslová zdravotní pojišťovna' },
    { value: '207', label: '207 – Oborová zdravotní pojišťovna' },
    { value: '209', label: '209 – Zaměstnanecká pojišťovna Škoda' },
    { value: '211', label: '211 – Zdravotní pojišťovna ministerstva vnitra' },
    { value: '213', label: '213 – Revírní bratrská pokladna' }
  ];

  // Pole, která vyplňuje zaměstnanec. Údaje známé z HR (jméno, pozice, nástup) jsou předvyplněné zvlášť.
  var FIELDS = [
    { key: 'titul', label: 'Titul', required: false, group: 'Osobní údaje', placeholder: 'např. Ing.' },
    { key: 'rodneCislo', label: 'Rodné číslo', required: true, placeholder: 'RRMMDD/XXXX', help: 'Ve formátu RRMMDD/XXXX, např. 900101/0007.' },
    { key: 'statniObcanstvi', label: 'Státní občanství', required: true, placeholder: 'Česká republika' },
    { key: 'telefon', label: 'Telefon', required: true, type: 'tel', placeholder: '+420 777 123 456' },
    { key: 'email', label: 'Osobní e-mail', required: true, type: 'email', placeholder: 'jmeno@domena.cz' },
    { key: 'ulice', label: 'Ulice a číslo popisné', required: true, group: 'Adresa trvalého bydliště', placeholder: 'Náměstí Svobody 12' },
    { key: 'obec', label: 'Obec', required: true, placeholder: 'Hradec Králové' },
    { key: 'psc', label: 'PSČ', required: true, placeholder: '500 03' },
    { key: 'cisloUctu', label: 'Číslo bankovního účtu', required: true, group: 'Mzda a pojištění', placeholder: 'předčíslí-číslo/kód banky', help: 'Např. 19-2000145399/0800 nebo 2000145399/0800.' },
    { key: 'pojistovna', label: 'Zdravotní pojišťovna', required: true, type: 'select', options: INSURANCE },
    { key: 'nouzovyKontakt', label: 'Jméno a příjmení kontaktní osoby', required: true, group: 'Kontakt pro případ nouze', placeholder: 'Jan Novák' },
    { key: 'nouzovyTelefon', label: 'Telefon kontaktní osoby', required: true, type: 'tel', placeholder: '+420 777 123 456' },
    { key: 'souhlas', label: 'Potvrzuji, že jsem se seznámil/a s informacemi o zpracování osobních údajů (GDPR) a že uvedené údaje jsou pravdivé.', required: true, type: 'checkbox', group: 'Prohlášení' }
  ];

  var FIELD_LABELS = {};
  FIELDS.forEach(function (f) { FIELD_LABELS[f.key] = f.label; });

  function str(v) { return v == null ? '' : String(v).trim(); }

  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  function checkRodneCislo(value) {
    var v = str(value).replace(/\s/g, '');
    var m = /^(\d{2})(\d{2})(\d{2})\/?(\d{3,4})$/.exec(v);
    if (!m) return 'Zadejte rodné číslo ve formátu RRMMDD/XXXX (např. 900101/0007).';
    var yy = +m[1], mm = +m[2], dd = +m[3], suffix = m[4];
    var year;
    if (suffix.length === 3) {
      if (yy >= 54) return 'Rodné číslo s trojmístnou koncovkou je platné jen pro narozené před rokem 1954 – zkontrolujte koncovku (má mít 4 číslice).';
      year = 1900 + yy;
    } else {
      year = yy < 54 ? 2000 + yy : 1900 + yy;
    }
    if (mm > 70 && year >= 2004) mm -= 70;
    else if (mm > 50) mm -= 50;
    else if (mm > 20 && year >= 2004) mm -= 20;
    if (mm < 1 || mm > 12 || dd < 1 || dd > daysInMonth(year, mm)) {
      return 'Prvních 6 číslic rodného čísla neodpovídá platnému datu narození – zkontrolujte je.';
    }
    var birth = Date.UTC(year, mm - 1, dd);
    if (birth > Date.now()) return 'Datum narození v rodném čísle je v budoucnosti – zkontrolujte rok.';
    if (suffix.length === 4) {
      var digits = m[1] + m[2] + m[3] + suffix;
      var first9 = parseInt(digits.slice(0, 9), 10);
      var check = +digits[9];
      var mod = first9 % 11;
      var ok = (mod === 10 ? 0 : mod) === check;
      if (!ok) return 'Rodné číslo nemá platný kontrolní součet – zkontrolujte, zda jste se nepřepsal/a v číslicích.';
    }
    return null;
  }

  function weightedMod11(digits, weights) {
    var sum = 0;
    for (var i = 0; i < weights.length; i++) sum += (+digits[i]) * weights[i];
    return sum % 11;
  }

  function checkCisloUctu(value) {
    var v = str(value).replace(/\s/g, '');
    var m = /^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/.exec(v);
    if (!m) return 'Zadejte číslo účtu ve tvaru [předčíslí-]číslo/kód banky, např. 19-2000145399/0800.';
    if (m[1] && weightedMod11(('000000' + m[1]).slice(-6), [10, 5, 8, 4, 2, 1]) !== 0) {
      return 'Předčíslí účtu nemá platný kontrolní součet – zkontrolujte číslice před pomlčkou.';
    }
    var num = ('0000000000' + m[2]).slice(-10);
    if (/^0+$/.test(num)) return 'Číslo účtu nesmí být nulové.';
    if (weightedMod11(num, [6, 3, 7, 9, 10, 5, 8, 4, 2, 1]) !== 0) {
      return 'Číslo účtu nemá platný kontrolní součet – zkontrolujte číslice mezi pomlčkou a lomítkem.';
    }
    return null;
  }

  function checkEmail(value) {
    var v = str(value);
    if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) return 'Zadejte platný e-mail ve tvaru jmeno@domena.cz.';
    return null;
  }

  function checkPsc(value) {
    var v = str(value).replace(/\s/g, '');
    if (!/^[1-7]\d{4}$/.test(v)) return 'PSČ musí mít 5 číslic a začínat číslicí 1–7, např. 500 03.';
    return null;
  }

  function checkTelefon(value) {
    var v = str(value).replace(/[\s-]/g, '');
    if (!/^(\+\d{3})?\d{9}$/.test(v)) return 'Zadejte telefon s 9 číslicemi, případně s předvolbou (např. +420 777 123 456).';
    return null;
  }

  var FORMAT_CHECKS = {
    rodneCislo: checkRodneCislo,
    cisloUctu: checkCisloUctu,
    email: checkEmail,
    psc: checkPsc,
    telefon: checkTelefon,
    nouzovyTelefon: checkTelefon,
    pojistovna: function (v) {
      return INSURANCE.some(function (i) { return i.value === str(v); }) ? null : 'Vyberte zdravotní pojišťovnu ze seznamu.';
    }
  };

  function validateField(key, value) {
    var f = FIELDS.filter(function (x) { return x.key === key; })[0];
    if (!f) return null;
    if (f.type === 'checkbox') {
      return f.required && value !== true ? 'Pro odeslání je nutné toto prohlášení potvrdit.' : null;
    }
    var v = str(value);
    if (!v) return f.required ? 'Vyplňte toto pole – je povinné.' : null;
    if (v.length > 200) return 'Text je příliš dlouhý (max. 200 znaků).';
    var fn = FORMAT_CHECKS[key];
    return fn ? fn(v) : null;
  }

  function isMissing(f, value) {
    if (!f.required) return false;
    return f.type === 'checkbox' ? value !== true : !str(value);
  }

  // ok = vše platné; missing = prázdná povinná pole (dotazník nelze odeslat, FR02);
  // errors = všechna chybná pole včetně formátu (dotazník dostane stav „k opravě“, FR03).
  function validateQuestionnaire(data) {
    var errors = {}, missing = [];
    FIELDS.forEach(function (f) {
      var v = data ? data[f.key] : undefined;
      if (isMissing(f, v)) missing.push(f.key);
      var e = validateField(f.key, v);
      if (e) errors[f.key] = e;
    });
    return { ok: Object.keys(errors).length === 0, errors: errors, missing: missing };
  }

  function birthDateFromRc(value) {
    var m = /^(\d{2})(\d{2})(\d{2})\/?(\d{3,4})$/.exec(str(value).replace(/\s/g, ''));
    if (!m) return null;
    var yy = +m[1], mm = +m[2], dd = +m[3];
    var year = m[4].length === 3 || yy >= 54 ? 1900 + yy : 2000 + yy;
    if (mm > 70) mm -= 70; else if (mm > 50) mm -= 50; else if (mm > 20) mm -= 20;
    return year + '-' + ('0' + mm).slice(-2) + '-' + ('0' + dd).slice(-2);
  }

  function normalize(data) {
    var out = {};
    FIELDS.forEach(function (f) {
      if (f.type === 'checkbox') out[f.key] = data && data[f.key] === true;
      else out[f.key] = str(data && data[f.key]).slice(0, 200);
    });
    return out;
  }

  return {
    FIELDS: FIELDS,
    FIELD_LABELS: FIELD_LABELS,
    INSURANCE: INSURANCE,
    validateField: validateField,
    validateQuestionnaire: validateQuestionnaire,
    normalize: normalize,
    birthDateFromRc: birthDateFromRc,
    checks: { rodneCislo: checkRodneCislo, cisloUctu: checkCisloUctu, email: checkEmail, psc: checkPsc, telefon: checkTelefon }
  };
});
