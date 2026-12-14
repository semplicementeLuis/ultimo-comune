// Ultima provincia rimasta — server senza dipendenze (Node >= 18), dietro il tunnel Cloudflare di luis.al.
// Ogni giorno ognuno vota: eliminare una provincia, oppure fermare il gioco.
// A mezzanotte (ora italiana) si rivela il risultato:
//   - se i voti "fermiamoci" superano quelli per eliminare, il gioco finisce;
//   - altrimenti la provincia più votata sparisce dalla mappa (diventa mare);
//   - quando resta una sola provincia, il gioco finisce comunque.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const PORT = +process.env.PORT || 8447;
const HOST = process.env.HOST || '127.0.0.1';
const TZ = 'Europe/Rome';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const MAX_PER_IP = +process.env.MAX_PER_IP || 5;        // votanti distinti al giorno per connessione
const TRUST_PROXY = process.env.TRUST_PROXY === '1';    // dietro Cloudflare: IP da CF-Connecting-IP
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';      // abilita POST /api/admin/reveal
const SALT = process.env.IP_HASH_SALT || 'ultimo-comune';
// Indirizzo pubblico: gli altri sottodomini di luis.al che arrivano qui (il vecchio comuni.luis.al) ci rimandano.
const PUBLIC_URL = new URL(process.env.PUBLIC_URL || 'https://province.luis.al');

const NAMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'names.json'), 'utf8')); // id -> [nome, sigla]
const TOTAL = Object.keys(NAMES).length;
const SET = 'province-' + TOTAL; // insieme di territori in gioco

// ---------- tempo (ora italiana) ----------
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const romeDate = (t = Date.now()) => fmt.format(t); // "2026-12-14"
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function nextMidnight() {
  // primo istante in cui la data italiana cambia (gestisce l'ora legale)
  const today = romeDate();
  let lo = Date.now(), hi = lo + 26 * 3600e3;
  while (hi - lo > 500) { const mid = (lo + hi) / 2; if (romeDate(mid) === today) lo = mid; else hi = mid; }
  return Math.ceil(hi / 1000) * 1000;
}

// ---------- stato (un file JSON, scrittura atomica) ----------
function freshState() {
  const today = romeDate();
  return { set: SET, startsOn: today, date: today, day: 1, elim: [], ended: null, last: null, votes: {} };
}
let S;
try { S = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { S = null; }
if (!S || S.set !== SET) {
  if (S) { fs.renameSync(STATE_FILE, STATE_FILE + '.' + (S.set || 'old') + '.bak'); console.log('[stato] territori cambiati: nuova partita'); }
  S = freshState();
}
let gone = new Set(S.elim.map(e => e.id));

function writeNow() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(S));
  fs.renameSync(tmp, STATE_FILE);
}
let saveTimer = null;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(writeNow, 200); }

const name = id => NAMES[id] ? `${NAMES[id][0]} (${NAMES[id][1]})` : id;
const tieKey = (date, id) => crypto.createHash('sha256').update(date + id).digest('hex');

function resolveDay() {
  const date = S.date;
  const ballots = Object.values(S.votes);
  const stop = ballots.filter(b => b.s).length;
  const counts = {};
  for (const b of ballots) if (!b.s && b.c && !gone.has(b.c)) counts[b.c] = (counts[b.c] || 0) + 1;
  const go = Object.values(counts).reduce((a, b) => a + b, 0);
  const top = Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || (tieKey(date, a[0]) < tieKey(date, b[0]) ? -1 : 1))
    .slice(0, 5).map(([id, n]) => ({ id, n }));

  const rev = { day: S.day, date, total: ballots.length, go, stop, top, out: null, outcome: 'none' };
  if (ballots.length === 0) {
    rev.outcome = 'none';                        // nessuno ha votato: nessuno eliminato
  } else if (stop > go) {
    rev.outcome = 'stop';                        // la maggioranza vuole fermarsi
    S.ended = { reason: 'stop', day: S.day, date, left: TOTAL - gone.size };
  } else if (top.length) {
    rev.outcome = 'out';
    rev.out = top[0].id;
    S.elim.push({ id: rev.out, day: S.day, n: top[0].n, of: go });
    gone.add(rev.out);
    if (TOTAL - gone.size <= 1) {
      const winner = Object.keys(NAMES).find(id => !gone.has(id)) || null;
      S.ended = { reason: 'last', day: S.day, date, winner, left: TOTAL - gone.size };
    }
  }
  S.last = rev;
  S.votes = {};
  S.day += 1;
  S.date = addDays(date, 1);
  console.log(`[rivelazione] giorno ${rev.day}: ${rev.outcome} ${rev.out ? name(rev.out) : ''} (avanti ${go}, stop ${stop})`);
}

// ---------- live: Server-Sent Events ----------
// Ogni browser aperto tiene una connessione a /api/live e riceve {v: voti di oggi, d: giorno}
// a ogni nuovo votante e a ogni rivelazione. Solo il conteggio: i voti restano segreti.
const MAX_LIVE = +process.env.MAX_LIVE || 900;   // sotto il limite di file aperti del servizio
const live = new Set();
const liveMsg = () => `data: ${JSON.stringify({ v: Object.keys(S.votes).length, d: S.day })}\n\n`;
function broadcast() { const m = liveMsg(); for (const res of live) res.write(m); }
setInterval(() => { for (const res of live) res.write(': ping\n\n'); }, 25000); // tiene aperto il tunnel

function tick(force = false) {
  let changed = false;
  if (force && !S.ended) { resolveDay(); S.date = romeDate(); changed = true; }
  while (!S.ended && S.date < romeDate()) { resolveDay(); changed = true; }
  if (S.ended && S.date < romeDate()) { S.date = romeDate(); changed = true; }
  if (changed) { save(); broadcast(); }
}
setInterval(tick, 5000);
tick();

// ---------- HTTP ----------
const SECURITY = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000',
};

function voter(req, res) {
  const m = /(?:^|;\s*)vid=([a-f0-9]{32})/.exec(req.headers.cookie || '');
  if (m) return m[1];
  const vid = crypto.randomBytes(16).toString('hex');
  res.setHeader('Set-Cookie', `vid=${vid}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${TRUST_PROXY ? '; Secure' : ''}`);
  return vid;
}
function ipHash(req) {
  const ip = (TRUST_PROXY && (req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress || '';
  return crypto.createHash('sha256').update(SALT + S.date + ip).digest('hex').slice(0, 16);
}
function send(res, code, body) {
  res.writeHead(code, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((ok, ko) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 2048) { ko(new Error('Richiesta troppo grande')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { ko(new Error('Voto non valido.')); } });
  });
}

function publicState(vid) {
  const me = S.votes[vid] || null;
  return {
    day: S.day, date: S.date, startsOn: S.startsOn,
    total: TOTAL, left: TOTAL - gone.size,
    elim: S.elim, ended: S.ended, last: S.last,
    votesToday: Object.keys(S.votes).length,
    nextReveal: nextMidnight(), now: Date.now(),
    me: me ? (me.s ? { s: true } : { c: me.c }) : null,
  };
}

// ---------- file statici (in memoria, ricaricati se cambiano su disco) ----------
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const cache = new Map();
function serveStatic(req, res, pathname) {
  let p;
  try { p = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUB, p));
  let st;
  try { st = file.startsWith(PUB + path.sep) && fs.statSync(file); } catch { st = null; }
  if (!st || !st.isFile()) { res.writeHead(404, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Non trovato'); }
  let e = cache.get(file);
  if (!e || e.mtime !== st.mtimeMs) {
    const raw = fs.readFileSync(file);
    e = { mtime: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }), type: TYPES[path.extname(file)] || 'application/octet-stream', etag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"' };
    cache.set(file, e);
  }
  const html = e.type.startsWith('text/html');
  const headers = { ...SECURITY, 'Content-Type': e.type, ETag: e.etag, Vary: 'Accept-Encoding', 'Cache-Control': html ? 'public, max-age=0, must-revalidate' : 'public, max-age=3600' };
  if (req.headers['if-none-match'] === e.etag) { res.writeHead(304, headers); return res.end(); }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gz ? e.gz : e.raw;
  res.writeHead(200, { ...headers, 'Content-Length': body.length, ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const host = (req.headers.host || '').toLowerCase();
    if (host.endsWith('.luis.al') && host !== PUBLIC_URL.host) {
      res.writeHead(301, { location: PUBLIC_URL.origin + url.pathname + url.search, 'cache-control': 'public, max-age=86400' });
      return res.end();
    }
    if (url.pathname === '/api/live' && req.method === 'GET') {
      if (live.size >= MAX_LIVE) return send(res, 503, { error: 'Troppe connessioni live' }); // la pagina ripiega sull'aggiornamento periodico
      tick();
      res.writeHead(200, { ...SECURITY, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 5000\n' + liveMsg());
      live.add(res);
      req.on('close', () => live.delete(res));
      return;
    }
    if (url.pathname === '/api/state' && req.method === 'GET') {
      tick();
      return send(res, 200, publicState(voter(req, res)));
    }
    if (url.pathname === '/api/vote' && req.method === 'POST') {
      tick();
      const vid = voter(req, res);
      if (S.ended) return send(res, 409, { error: 'Il gioco è finito.' });
      const body = await readBody(req);
      let ballot;
      if (body && body.s === true) ballot = { s: true };
      else if (body && typeof body.c === 'string' && Object.hasOwn(NAMES, body.c)) {
        if (gone.has(body.c)) return send(res, 400, { error: 'Questa provincia è già finita in mare.' });
        ballot = { c: body.c };
      } else return send(res, 400, { error: 'Voto non valido.' });

      const ip = ipHash(req);
      if (!S.votes[vid]) {
        const sameIp = Object.values(S.votes).filter(v => v.ip === ip).length;
        if (sameIp >= MAX_PER_IP) return send(res, 429, { error: 'Troppi voti da questa connessione oggi.' });
      }
      const isNew = !S.votes[vid];
      S.votes[vid] = { ...ballot, ip, t: Date.now() }; // si può cambiare idea fino a mezzanotte
      save();
      if (isNew) broadcast();
      return send(res, 200, publicState(vid));
    }
    if (url.pathname === '/api/admin/reveal' && req.method === 'POST') {
      if (!ADMIN_TOKEN || req.headers.authorization !== 'Bearer ' + ADMIN_TOKEN) return send(res, 403, { error: 'no' });
      tick(true);
      return send(res, 200, publicState(voter(req, res)));
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Non trovato' });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }); return res.end(); }
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    send(res, 400, { error: e.message || 'Errore' });
  }
}).listen(PORT, HOST, () => console.log(`Ultima provincia su http://${HOST}:${PORT} — ${TOTAL} province, giorno ${S.day}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearTimeout(saveTimer); writeNow(); process.exit(0); });
