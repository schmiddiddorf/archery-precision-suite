// APS Website – Cloudflare Worker
// Liefert die statischen Seiten aus (ASSETS) und nimmt das Tester-Formular an (POST /api/tester).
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
    return env.ASSETS.fetch(req);
  }
};

async function tester(req, env) {
  const wantsJson = (req.headers.get('accept') || '').includes('application/json');
  const reply = (ok, msg, status) => wantsJson
    ? Response.json({ ok, msg }, { status: status || (ok ? 200 : 400) })
    : new Response(page(ok), { status: status || (ok ? 200 : 400), headers: { 'content-type': 'text/html; charset=utf-8' } });

  let f;
  try { f = await req.formData(); } catch { return reply(false, 'form'); }
  const get = (k, max = 200) => String(f.get(k) || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);

  // Spam-Schutz: verstecktes Feld muss leer sein, Absenden frühestens 3 s nach dem Laden
  if (get('website')) return reply(true, 'ok');
  const t = Number(get('t'));
  if (t && Date.now() - t < 3000) return reply(true, 'ok');

  const email = get('email', 120);
  if (!/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(email)) return reply(false, 'email');
  if (f.get('consent') !== 'yes') return reply(false, 'consent');

  const pick = (map, v) => map[v] || '–';
  const bows = f.getAll('bow').map(v => BOWS[v]).filter(Boolean);
  const name = get('name', 80);
  const lines = [
    'Neue Tester-Anmeldung über archeryprecisionsuite.app',
    '',
    'Google-Konto:   ' + email,
    'Name:           ' + (name || '–'),
    'Telefon:        ' + (get('tel', 40) || '–'),
    'Bogenart(en):   ' + (bows.join(', ') || '–'),
    'Erfahrung:      ' + pick(LEVEL, get('level')),
    'Trainer/in:     ' + pick(COACH, get('coach')),
    'Gegenlesen:     ' + (f.get('review') === 'yes' ? 'Ja, hilft gern beim fachlichen Gegenlesen' : 'Nein'),
    'Handy:          ' + (get('phone', 80) || '–'),
    'Wear-OS-Uhr:    ' + pick(WATCH, get('watch')),
    'Sprache:        ' + (get('lang') === 'en' ? 'Englisch' : 'Deutsch'),
    '',
    'Nachricht:',
    get('msg', 3000) || '–',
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

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function encWord(s) { return '=?UTF-8?B?' + b64(s) + '?='; }

// Antwortseite, falls jemand ohne JavaScript absendet
function page(ok) {
  return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>APS</title><style>body{margin:0;background:#0c161b;color:#e7eff1;font:17px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;text-align:center;padding:20px}a{color:#67c9db}</style></head><body><div>' +
    (ok ? '<h1>Danke!</h1><p>Deine Anmeldung ist angekommen. Die Einladung kommt per E-Mail.</p>'
        : '<h1>Das hat nicht geklappt</h1><p>Bitte prüfe die E-Mail-Adresse und das Häkchen zum Datenschutz – oder schreib an support@archeryprecisionsuite.app.</p>') +
    '<p><a href="/">Zurück zur Startseite</a></p></div></body></html>';
}
