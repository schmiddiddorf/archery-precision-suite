// APS Website – Cloudflare Worker
// Liefert die statischen Seiten aus (ASSETS) und nimmt das Tester-Formular (POST /api/tester) sowie eingefügte Material-Daten (POST /api/material) an.
// Die Angaben werden NICHT gespeichert, sondern nur per Cloudflare Email Routing an die APS-Adresse geschickt.
// Voraussetzung: Email Routing für archeryprecisionsuite.app aktiv, Zieladresse bestätigt.
import { EmailMessage } from 'cloudflare:email';

const FROM = 'formular@archeryprecisionsuite.app';
const TO = 'archeryprecisionsuite@gmail.com';

const BOWS = { r: 'Recurve', b: 'Blankbogen', c: 'Compound', t: 'Traditionell' };
const LEVEL = { start: 'Einsteiger', adv: 'Fortgeschritten', comp: 'Wettkampf' };
const COACH = { no: 'Nein', lic: 'Ja, mit Lizenz', nolic: 'Ja, ohne Lizenz' };
const WATCH = { yes: 'Ja', no: 'Nein' };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/tester') {
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return tester(req, env);
    }
    if (url.pathname === '/api/material') {
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return material(req, env);
    }
    return env.ASSETS.fetch(req);
  }
};

async function tester(req, env) {
  const wantsJson = (req.headers.get('accept') || '').includes('application/json');
  const reply = (ok, msg, status) => wantsJson
    ? Response.json({ ok, msg }, { status: status || (ok ? 200 : 400) })
    : new Response(page(ok, msg), { status: status || (ok ? 200 : 400), headers: { 'content-type': 'text/html; charset=utf-8' } });

  let f;
  try { f = await req.formData(); } catch { return reply(false, 'form'); }
  const get = (k, max = 200) => String(f.get(k) || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);

  // Spam-Schutz (Bots bekommen „ok“, es wird aber nichts verschickt):
  // 1. verstecktes Feld muss leer sein
  if (get('website')) return reply(true, 'ok');
  // 2. Zeitstempel + Sprache setzt nur das Skript der Seite – fehlen sie, wurde das Formular nicht über die Seite abgeschickt
  const t = Number(get('t')), age = Date.now() - t;
  if (!t || !['de', 'en'].includes(get('lang'))) return reply(false, 'js');
  // 3. frühestens 3 s nach dem Laden, höchstens 1 Tag alt
  if (age < 3000 || age > 86400000) return reply(true, 'ok');
  // 4. Links in Name, Telefon oder Handymodell schreibt kein Mensch
  const name = get('name', 80), tel = get('tel', 40), phone = get('phone', 80);
  if ([name, tel, phone].some(hasLink)) return reply(true, 'ok');
  // 5. Telefonnummer gleich Handymodell = Bot füllt alle Felder gleich
  if (tel && tel === phone) return reply(true, 'ok');

  const email = get('email', 120);
  if (!/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(email)) return reply(false, 'email');
  if (tel && !telOk(tel)) return reply(false, 'tel');
  const msg = get('msg', 3000);
  if (hasLink(msg)) return reply(false, 'link');
  if (f.get('consent') !== 'yes') return reply(false, 'consent');

  const pick = (map, v) => map[v] || '–';
  const bows = f.getAll('bow').map(v => BOWS[v]).filter(Boolean);
  const lines = [
    'Neue Tester-Anmeldung über archeryprecisionsuite.app',
    '',
    'Google-Konto:   ' + email,
    'Name:           ' + (name || '–'),
    'Telefon:        ' + (tel || '–') + (tel ? '  (nach dem Eintragen in die Tester-Liste löschen)' : ''),
    'Bogenart(en):   ' + (bows.join(', ') || '–'),
    'Erfahrung:      ' + pick(LEVEL, get('level')),
    'Trainer/in:     ' + pick(COACH, get('coach')),
    'Gegenlesen:     ' + (f.get('review') === 'yes' ? 'Ja, hilft gern beim fachlichen Gegenlesen' : 'Nein'),
    'Handy:          ' + (phone || '–'),
    'Wear-OS-Uhr:    ' + pick(WATCH, get('watch')),
    'Sprache:        ' + (get('lang') === 'en' ? 'Englisch' : 'Deutsch'),
    '',
    'Nachricht:',
    msg || '–',
    '',
    '---',
    'Antworten geht direkt an den Tester. Nächster Schritt: Adresse in der Play Console in die Tester-Liste „APS Tester“ eintragen.'
  ];

  const raw = [
    'From: APS Website <' + FROM + '>',
    'To: ' + TO,
    'Reply-To: ' + email,
    'Subject: ' + encWord('APS Tester: ' + (name || email)),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@archeryprecisionsuite.app>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(lines.join('\r\n')).replace(/.{76}/g, '$&\r\n')
  ].join('\r\n');

  try {
    await env.MAIL.send(new EmailMessage(FROM, TO, raw));
  } catch (e) {
    console.log('send failed', e && e.message);
    return reply(false, 'send', 502);
  }
  return reply(true, 'ok');
}

// ---------- Material-Datenbank (App-Modul md, Format APS-MD-1) ----------
// Der Schütze kopiert in der App seine Werte und fügt sie auf /materialdaten ein. Hier: Format prüfen, ohne IP/Name/E-Mail
// als E-Mail ans APS-Postfach (nichts auf der Website gespeichert). Unbekannte Feldnamen (neue App-Felder) werden angenommen und markiert.
// Einheiten wie im APS-Schützenprofil; Durchmesser in mm.
const MD_UNIT = {
  riserLength: 'Zoll', drawWeight: 'lbs', letOff: '%', limbLength: 'Zoll', bowLength: 'Zoll', drawWeightFingers: 'lbs', drawLength: 'Zoll',
  restHeight: 'mm', restSide: 'mm', limbBoltTop: 'Umdr.', limbBoltBottom: 'Umdr.', tiller: 'mm', clicker: 'mm', braceHeight: 'cm', nockPoint: 'mm',
  dLoop: 'mm', stringStrands: '', stringLength: 'Zoll', buttonTension: 'Umdr.', buttonPosition: 'mm', arrowOd: 'mm', arrowId: 'mm',
  arrowLength: 'Zoll', arrowGpi: 'gn/Zoll', pointWeight: 'gn', arrowExtra: 'gn', arrowWeight: 'gn', arrowBalance: 'Zoll', arrowFoc: '%',
  arrowSpeed: 'fps', stabLongLen: 'Zoll', stabLongWeight: 'oz', stabSideLen: 'Zoll', stabSideWeight: 'oz', vbarAngle: '°', vbarAngleV: '°',
  extender: 'Zoll', peepHeight: 'mm', clicksPerRev: '', clicksPerRevSide: '', eyeToSight: 'cm', eyeToArrow: 'cm'
};
const MD_TEXT = ['bowType', 'bow', 'riser', 'limbs', 'limbMaterial', 'cams', 'arrowRest', 'stringMaterial', 'serving', 'buttonModel', 'buttonSpring',
  'arrow', 'arrowSpine', 'pointType', 'pointInsert', 'stabModel', 'riserWeights', 'dampers', 'sight', 'sightExtension', 'sightPin', 'peep', 'sightScale', 'tab'];
const MD_NEVER = ['name', 'notes', 'email', 'mail', 'tel', 'phone'];

async function material(req, env) {
  const reply = (ok, msg, status) => Response.json({ ok, msg }, { status: status || (ok ? 200 : 400) });
  let f;
  try { f = await req.formData(); } catch { return reply(false, 'form'); }
  const get = (k, max = 200) => String(f.get(k) || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
  if (get('website')) return reply(true, 'ok');                       // verstecktes Feld
  const t = Number(get('t')), age = Date.now() - t;
  if (!t || !['de', 'en'].includes(get('lang'))) return reply(false, 'js');
  if (age < 3000 || age > 86400000) return reply(true, 'ok');
  if (f.get('consent') !== 'yes') return reply(false, 'consent');

  const ln = get('data', 4000).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (ln.length !== 2) return reply(false, 'fmt');
  const k = ln[0].split(';'), v = ln[1].split(';');
  if (k[0] !== 'fmt' || !/^APS-MD-\d+$/.test(v[0]) || k.length !== v.length || k.length < 2 || k.length > 120) return reply(false, 'fmt');
  const fmt = v[0], keys = k.slice(1), vals = v.slice(1).map(x => x.slice(0, 80));
  const seen = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i], val = vals[i];
    if (!/^[a-zA-Z][a-zA-Z0-9]{1,30}$/.test(key) || seen[key] || MD_NEVER.includes(key)) return reply(false, 'fmt');
    seen[key] = 1;
    if (key in MD_UNIT && !/^[+-]?\d+(\.\d+)?$/.test(val)) return reply(false, 'fmt');
    if (hasLink(val)) return reply(false, 'fmt');
  }

  const lines = ['Neue Material-Daten über archeryprecisionsuite.app/materialdaten', '',
    'Format:   ' + fmt, 'Sprache:  ' + (get('lang') === 'en' ? 'Englisch' : 'Deutsch'), 'Werte:    ' + keys.length, ''];
  keys.forEach((key, i) => {
    const u = MD_UNIT[key], known = key in MD_UNIT || MD_TEXT.includes(key);
    lines.push((key + ':').padEnd(20) + vals[i] + (u ? ' ' + u : '') + (known ? '' : '   (unbekanntes Feld)'));
  });
  lines.push('', '--- CSV (zum Sammeln) ---', ln[0], ln[1]);
  const title = [vals[keys.indexOf('bowType')], vals[keys.indexOf('drawWeight')] && vals[keys.indexOf('drawWeight')] + ' lbs', vals[keys.indexOf('arrow')]].filter(Boolean).join(' · ');

  const raw = [
    'From: APS Website <' + FROM + '>',
    'To: ' + TO,
    'Subject: ' + encWord('APS Materialdaten' + (title ? ': ' + title : '')),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@archeryprecisionsuite.app>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(lines.join('\r\n')).replace(/.{76}/g, '$&\r\n')
  ].join('\r\n');
  try {
    await env.MAIL.send(new EmailMessage(FROM, TO, raw));
  } catch (e) {
    console.log('send failed', e && e.message);
    return reply(false, 'send', 502);
  }
  return reply(true, 'ok');
}

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
// Link im Text? (http://, www., <a …>, [url], oder „irgendwas.com/…“)
function hasLink(s) {
  return /https?:|www\.|<a[\s>]|\[url|\b[a-z0-9-]+\.(com|net|org|ru|info|xyz|top|biz|io|app|de|site|online|shop|click)\b/i.test(s || '');
}
// Telefonnummer mit Vorwahl: beginnt mit +, 00 oder 0, 7–15 Ziffern, erlaubt Leerzeichen / - ( ) .
function telOk(s) {
  const d = s.replace(/\D/g, '');
  return /^(\+|0)[\d\s\/().-]+$/.test(s) && d.length >= 7 && d.length <= 15;
}
function encWord(s) { return '=?UTF-8?B?' + b64(s) + '?='; }

// Antwortseite, falls jemand ohne JavaScript absendet
function page(ok, msg) {
  return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>APS</title><style>body{margin:0;background:#0c161b;color:#e7eff1;font:17px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;text-align:center;padding:20px}a{color:#67c9db}</style></head><body><div>' +
    (ok ? '<h1>Danke!</h1><p>Deine Anmeldung ist angekommen. Die Einladung kommt per E-Mail.</p>'
        : msg === 'js'
          ? '<h1>Bitte JavaScript einschalten</h1><p>Das Formular funktioniert nur mit eingeschaltetem JavaScript – oder schreib an support@archeryprecisionsuite.app.</p>'
          : '<h1>Das hat nicht geklappt</h1><p>Bitte prüfe deine Angaben (E-Mail-Adresse, Telefonnummer mit Vorwahl, keine Links, Häkchen zum Datenschutz) – oder schreib an support@archeryprecisionsuite.app.</p>') +
    '<p><a href="/">Zurück zur Startseite</a></p></div></body></html>';
}
