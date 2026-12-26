// APS Website – Cloudflare Worker
// Liefert die statischen Seiten aus (ASSETS) und nimmt das Tester-Formular (POST /api/tester) sowie eingefügte Material-Daten (POST /api/material) an.
// Tester-Angaben werden NICHT gespeichert, nur per Cloudflare Email Routing an die APS-Adresse geschickt.
// Material-Daten werden in der D1-Datenbank „aps-material“ (EU, Binding DB, Tabelle in schema.sql) gespeichert – Mail mit den Werten nur, wenn das Speichern
// fehlschlägt (Notfall-Kopie); sonst montags eine kurze Wochen-Mail ohne Werte (scheduled, Zeitplan in wrangler.jsonc).
// /admin = Verwaltung der Material-Daten: geschützt durch Cloudflare Access (Anwendung „archeryprecisionsuite.app/admin“);
// der Worker prüft zusätzlich das Access-Token (Signatur, Audience ACCESS_AUD, Team ACCESS_TEAM) – ohne gültiges Token kein Zugriff.
// Voraussetzung: Email Routing für archeryprecisionsuite.app aktiv, Zieladresse bestätigt.
import { EmailMessage } from 'cloudflare:email';
import ADMIN_HTML from './admin-src/admin.html';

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
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return admin(req, env, url);
    return env.ASSETS.fetch(req);
  },
  // Wochen-Mail: nur wenn es in den letzten 7 Tagen neue Einsendungen gab, ohne Werte
  async scheduled(ev, env) {
    if (!env.DB) return;
    const since = Date.now() - 7 * 86400000;
    const r = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM sub WHERE ts > ?) AS week, (SELECT COUNT(*) FROM sub WHERE status = 'neu') AS open, (SELECT COUNT(*) FROM sub) AS total").bind(since).first();
    if (!r || !r.week) return;
    await sendMail(env, 'APS Materialdaten: ' + r.week + ' neue Einsendung' + (r.week === 1 ? '' : 'en'), [
      'Material-Datenbank – Wochenübersicht', '',
      'Neu in den letzten 7 Tagen:  ' + r.week,
      'Noch nicht geprüft (Status „neu“):  ' + r.open,
      'Einsendungen insgesamt:  ' + r.total, '',
      'Ansehen und prüfen: https://archeryprecisionsuite.app/admin'
    ]);
  }
};
async function sendMail(env, subject, lines) {
  const raw = [
    'From: APS Website <' + FROM + '>', 'To: ' + TO, 'Subject: ' + encWord(subject), 'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomUUID() + '@archeryprecisionsuite.app>', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', b64(lines.join('\r\n')).replace(/.{76}/g, '$&\r\n')
  ].join('\r\n');
  await env.MAIL.send(new EmailMessage(FROM, TO, raw));
}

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
  arrowLength: 'Zoll', fletchLength: 'Zoll', sightUnitMm: 'mm', arrowGpi: 'gn/Zoll', pointWeight: 'gn', arrowExtra: 'gn', arrowWeight: 'gn', arrowBalance: 'Zoll', arrowFoc: '%',
  arrowSpeed: 'fps', stabLongLen: 'Zoll', stabLongWeight: 'oz', stabSideLen: 'Zoll', stabSideWeight: 'oz', vbarAngle: '°', vbarAngleV: '°',
  extender: 'Zoll', peepHeight: 'mm', clicksPerRev: '', clicksPerRevSide: '', eyeToSight: 'cm', eyeToArrow: 'cm',
  // Ergebnisse zum Setup (25.12.2026): Mikrofon-Messung, Bareshaft, Papiertest, Gruppenanalyse, Nullpunkt Zugkraftkurve
  speedN: '', speedSd: 'fps', bsDist: 'm', bsX: 'cm', bsY: 'cm', bsN: '', ppDist: 'm', ppX: 'cm', ppY: 'cm', ppN: '',
  gaDist: 'm', gaFace: 'cm', gaMr: 'cm', gaN: '', zkX0: 'Zoll',
  // Leistung mit diesem Setup (26.12.2026, Milestones der App): beste Kombination Entfernung + Auflage, Ø je Pfeil, Schwankung, Anzahl
  msDist: 'm', msFace: 'cm', msAvg: 'Ringe', msSd: 'Ringe', msN: '', msArrows: ''
};
const MD_TEXT = ['bowType', 'bow', 'riser', 'limbs', 'limbMaterial', 'cams', 'arrowRest', 'stringMaterial', 'serving', 'buttonModel', 'buttonSpring',
  'arrow', 'arrowSpine', 'fletchType', 'pointType', 'pointInsert', 'stabModel', 'riserWeights', 'dampers', 'sight', 'sightExtension', 'sightPin', 'peep', 'sightScale', 'tab', 'story'];
// Visiermarken: sm<Meter> / sy<Yards> = eigene Marke je Entfernung (Zahl, Skala des Schützen)
// Crawl cw<Meter> / cy<Yards> (mm), Zugkraftkurve zk<Zoll × 10> (lbs)
const MD_MARK = /^(s[my]\d{1,3}|c[wy]\d{1,3}|zk\d{1,4})$/;
// Textfelder mit festen Werten (alles andere wird abgelehnt)
const MD_ENUM = { arrowSpeedSrc: /^(mic|own)$/, bsHand: /^[rl]$/, sid: /^[a-f0-9]{12}$/, msConf: /^(pp|bs|ga|sl)(,(pp|bs|ga|sl)){0,3}$/ };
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
  const md = parseMd(ln[0], ln[1]);
  if (!md) return reply(false, 'fmt');
  const { fmt, keys, vals } = md;
  if (vals.some(mdJunk)) { console.log('material: verworfen (Link/Code)'); return reply(true, 'ok'); }
  // Freiwilliger Text „Stell uns dein Setup vor“ (26.12.2026): höchstens 600 Zeichen, mit Link/Code still weggelassen
  const story = get('story', 600).replace(/\s+/g, ' ').trim();
  if (story && !mdJunk(story) && !keys.includes('story')) { keys.push('story'); vals.push(story); }

  // speichern (Datenbank) – klappt das nicht, kommt die Mail trotzdem (Import im /admin möglich)
  let nr = 0;
  try { nr = await mdInsert(env, md, get('lang'), 'web', Date.now()); } catch (e) { console.log('db failed', e && e.message); }

  if (nr) return reply(true, 'ok');

  // Notfall-Kopie per Mail (Datenbank nicht erreichbar) – im /admin über „Import“ übernehmen
  const lines = ['Material-Daten über archeryprecisionsuite.app/materialdaten – NICHT in der Datenbank gespeichert.',
    'Bitte die CSV-Zeilen unten im /admin unter „Import & Export → Import aus Mails“ einfügen.', '',
    'Format:   ' + fmt, 'Sprache:  ' + (get('lang') === 'en' ? 'Englisch' : 'Deutsch'), 'Werte:    ' + keys.length, ''];
  keys.forEach((key, i) => {
    const u = MD_UNIT[key], known = key in MD_UNIT || MD_TEXT.includes(key) || MD_MARK.test(key) || key in MD_ENUM;
    lines.push((key + ':').padEnd(20) + vals[i] + (u ? ' ' + u : '') + (known ? '' : '   (unbekanntes Feld)'));
  });
  lines.push('', '--- CSV (zum Sammeln) ---', ln[0], ln[1]);
  const title = [vals[keys.indexOf('bowType')], vals[keys.indexOf('drawWeight')] && vals[keys.indexOf('drawWeight')] + ' lbs', vals[keys.indexOf('arrow')]].filter(Boolean).join(' · ');
  try {
    await sendMail(env, 'APS Materialdaten (Notfall-Kopie)' + (title ? ': ' + title : ''), lines);
  } catch (e) {
    console.log('send failed', e && e.message);
    return reply(false, 'send', 502);
  }
  return reply(true, 'ok');
}

// Zwei CSV-Zeilen (fmt;… / APS-MD-n;…) prüfen → {fmt, keys, vals} oder null
function parseMd(l1, l2) {
  const k = String(l1).trim().split(';'), v = String(l2).trim().split(';');
  if (k[0] !== 'fmt' || !/^APS-MD-\d+$/.test(v[0]) || k.length !== v.length || k.length < 2 || k.length > 120) return null;
  const fmt = v[0], keys = k.slice(1), vals = v.slice(1).map(x => x.trim().slice(0, 80));
  const seen = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i], val = vals[i];
    if (!/^[a-zA-Z][a-zA-Z0-9]{1,30}$/.test(key) || seen[key] || MD_NEVER.includes(key)) return null;
    seen[key] = 1;
    if ((key in MD_UNIT || MD_MARK.test(key)) && !/^[+-]?\d+(\.\d+)?$/.test(val)) return null;
    if (MD_ENUM[key] && !MD_ENUM[key].test(val)) return null;
  }
  return { fmt, keys, vals };
}
// Link oder Code in einem Wert? Solche Einsendungen werden still verworfen (Absender sieht „Danke“, gespeichert wird nichts).
// Echte Material-Werte (z. B. „Formula Xi 25'“, „Velos 38#“, „X10 / 500“) bestehen den Test – Test: node scripts/test/mdjunktest.mjs website/worker.js (im App-Repo).
const MD_JUNK = [
  /<\s*[a-z!\/?%]/i,                                       // HTML-Tags, <!--, <?php, <%
  /&(#x?[0-9a-f]+|[a-z]{2,8});/i,                            // HTML-Zeichencodes &#60; &lt;
  /%[0-9a-f]{2}/i,                                           // URL-verschlüsselt %3C %27
  /\\(x[0-9a-f]{2}|u[0-9a-f]{4}|[0-7]{3})/i,                 // \x3c \u003c
  /\b(javascript|vbscript)\s*:|\bdata\s*:\s*[a-z]+\//i,      // javascript:  data:text/html
  /\bon[a-z]{3,}\s*=/i,                                      // onerror= onload=
  /\$\{|\{\{|\}\}|<%|%>|`/,                                  // ${…} {{…}} Vorlagen, Backticks
  /\b(eval|alert|prompt|confirm|fetch|require|exec|system|passthru|base64_decode)\s*\(/i,
  /\b(document|window|process)\s*\.\s*[a-z]/i,
  /\bselect\b[\s\S]*\bfrom\b|\bunion\b[\s\S]*\bselect\b|\binsert\s+into\b|\bdelete\s+from\b|\b(drop|alter|truncate)\s+(table|database)\b|\bupdate\s+\w+\s+set\b/i,
  /\b(or|and)\s+['"]?\w+['"]?\s*=\s*['"]?\w+/i,              // or 1=1, or 'a'='a'
  /'\s*(or|and)\b|;\s*--|--\s*$|\/\*|\*\//i,                 // ' or …  -- Kommentar  /* */
  /\.\.[\/\\]|etc\/passwd|cmd\.exe|powershell|\/bin\/(ba)?sh\b/i,
  /\|\s*(sh|bash|cmd|nc|curl|wget|php|python|perl)\b|&&|\$\(/i   // Shell: | sh  &&  $(…)
];
function mdJunk(v) { return hasLink(v) || MD_JUNK.some(rx => rx.test(v)); }
async function mdHash(o) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]))));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function mdInsert(env, md, lang, src, ts) {
  if (!env.DB) return 0;
  const o = {};
  md.keys.forEach((k, i) => { o[k] = md.vals[i]; });
  const r = await env.DB.prepare('INSERT INTO sub (ts, fmt, lang, src, orig, hash) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ts, md.fmt, lang === 'en' ? 'en' : 'de', src, JSON.stringify(o), await mdHash(o)).run();
  return (r.meta && r.meta.last_row_id) || 0;
}

// ---------- Verwaltung /admin ----------
async function admin(req, env, url) {
  const dev = env.DEV_NOAUTH === '1' && ['localhost', '127.0.0.1'].includes(url.hostname);   // nur lokaler Test (wrangler dev --var DEV_NOAUTH:1)
  if (!dev && !(await accessOk(req, env))) return new Response('Kein Zugriff.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  const sec = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
  if ((url.pathname === '/admin' || url.pathname === '/admin/') && req.method === 'GET')
    return new Response(ADMIN_HTML, { headers: Object.assign({ 'content-type': 'text/html; charset=utf-8' }, sec) });
  const json = (o, status) => Response.json(o, { status: status || 200, headers: sec });
  if (!env.DB) return json({ ok: false, msg: 'Datenbank fehlt' }, 500);
  const api = url.pathname.slice('/admin/api/'.length);
  if (!url.pathname.startsWith('/admin/api/')) return new Response('Nicht gefunden', { status: 404 });
  if (api === 'list' && req.method === 'GET') {
    const r = await env.DB.prepare('SELECT id, ts, fmt, lang, src, orig, edit, status, note, hash FROM sub ORDER BY id DESC').all();
    return json({ ok: true, rows: (r.results || []).map(x => Object.assign(x, { orig: jp(x.orig), edit: jp(x.edit) })) });
  }
  // Schreiben nur per POST mit JSON + eigenem Kopf (andere Seiten können das im Browser nicht nachmachen)
  if (req.method !== 'POST' || req.headers.get('x-aps') !== '1') return json({ ok: false, msg: 'Anfrage abgelehnt' }, 400);
  let b;
  try { b = await req.json(); } catch { return json({ ok: false, msg: 'JSON' }, 400); }
  const id = Math.floor(Number(b.id)) || 0;
  if (api === 'save') {
    const st = ['neu', 'ok', 'ex'].includes(b.status) ? b.status : 'neu';
    const ed = {};
    if (b.edit && typeof b.edit === 'object') for (const [k, v] of Object.entries(b.edit)) if (/^[a-zA-Z][a-zA-Z0-9]{1,30}$/.test(k)) ed[k] = String(v == null ? '' : v).slice(0, 120);
    await env.DB.prepare('UPDATE sub SET edit = ?, status = ?, note = ? WHERE id = ?').bind(JSON.stringify(ed), st, String(b.note || '').slice(0, 1000), id).run();
    return json({ ok: true });
  }
  if (api === 'delete') {
    await env.DB.prepare('DELETE FROM sub WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }
  if (api === 'rename') {   // Schreibweisen vereinheitlichen: alle Einsendungen, deren (bearbeiteter) Wert in from steht, bekommen to
    const key = String(b.key || ''), from = Array.isArray(b.from) ? b.from.map(String) : [], to = String(b.to == null ? '' : b.to).trim().slice(0, 120);
    if (!/^[a-zA-Z][a-zA-Z0-9]{1,30}$/.test(key) || !from.length) return json({ ok: false, msg: 'Angaben fehlen' }, 400);
    const r = await env.DB.prepare('SELECT id, orig, edit FROM sub').all();
    const upd = [];
    for (const x of r.results || []) {
      const o = jp(x.orig), e = jp(x.edit), cur = key in e ? e[key] : o[key];
      if (cur == null || cur === '' || cur === to || !from.includes(cur)) continue;
      if (o[key] === to) delete e[key]; else e[key] = to;
      upd.push(env.DB.prepare('UPDATE sub SET edit = ? WHERE id = ?').bind(JSON.stringify(e), x.id));
    }
    if (upd.length) await env.DB.batch(upd);
    return json({ ok: true, n: upd.length });
  }
  if (api === 'import') {   // CSV-Paare (z. B. aus den Benachrichtigungs-Mails) übernehmen
    const ln = String(b.text || '').slice(0, 400000).split(/\r?\n/).map(x => x.trim());
    let n = 0, bad = 0, dup = 0;
    const ts = Number(b.ts) > 0 ? Number(b.ts) : Date.now();
    for (let i = 0; i < ln.length - 1; i++) {
      if (!ln[i].startsWith('fmt;')) continue;
      const md = parseMd(ln[i], ln[i + 1]);
      if (!md || md.vals.some(mdJunk)) { bad++; continue; }
      i++;
      const o = {}; md.keys.forEach((k, j) => { o[k] = md.vals[j]; });
      if (await env.DB.prepare('SELECT 1 FROM sub WHERE hash = ? LIMIT 1').bind(await mdHash(o)).first()) { dup++; continue; }
      await mdInsert(env, md, 'de', 'import', ts); n++;
    }
    return json({ ok: true, n, bad, dup });
  }
  return json({ ok: false, msg: 'Unbekannt' }, 404);
}
function jp(s) { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }

// Cloudflare-Access-Token prüfen (RS256, Schlüssel von https://<Team>/cdn-cgi/access/certs, 1 h zwischengespeichert)
let CERTS = null, CERTS_AT = 0;
async function accessOk(req, env) {
  try {
    const tok = req.headers.get('cf-access-jwt-assertion') || '';
    if (!tok || !env.ACCESS_TEAM || !env.ACCESS_AUD) return false;
    const [h, p, s] = tok.split('.');
    if (!h || !p || !s) return false;
    const hd = JSON.parse(b64uText(h)), pl = JSON.parse(b64uText(p));
    if (hd.alg !== 'RS256') return false;
    const aud = Array.isArray(pl.aud) ? pl.aud : [pl.aud];
    const now = Date.now() / 1000;
    if (!aud.includes(env.ACCESS_AUD) || pl.iss !== 'https://' + env.ACCESS_TEAM || !(pl.exp > now) || (pl.nbf && pl.nbf > now + 60)) return false;
    if (!CERTS || Date.now() - CERTS_AT > 3600000) {
      const r = await fetch('https://' + env.ACCESS_TEAM + '/cdn-cgi/access/certs');
      CERTS = (await r.json()).keys || []; CERTS_AT = Date.now();
    }
    let jwk = CERTS.find(k => k.kid === hd.kid);
    if (!jwk) { CERTS = null; return false; }
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64uBytes(s), new TextEncoder().encode(h + '.' + p));
  } catch (e) { console.log('access check', e && e.message); return false; }
}
function b64uBytes(s) { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); }
function b64uText(s) { return new TextDecoder().decode(b64uBytes(s)); }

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
