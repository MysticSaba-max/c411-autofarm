#!/usr/bin/env node
/**
 * farm.mjs — remontée de ratio automatique sur c411.org
 *
 * Le tracker c411 plafonne le crédit d'un torrent à « secondes écoulées ×
 * 125 Mo/s », et ce plafond est **par couple (compte, torrent)** : empiler des
 * peers sur le même torrent n'ajoute rien. Il faut un peer par torrent, sur
 * beaucoup de torrents différents.
 *
 * Ce qui se voit depuis l'extérieur, c'est le **débit total**. On le fixe avec
 * `--mbit` et on le répartit sur les torrents : c'est ce qui rend le tir
 * crédible. Voir la table des profils dans le README.
 *
 *   node farm.mjs --cookie "..." --dry-run
 *   node farm.mjs --cookie "..." --mbit 1000 --torrents 40 --seconds 120
 *   node farm.mjs --cookie "..." --mbit 500 --loop
 */

import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://c411.org';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0';
const CAP_MB_S = 125; // plafond du tracker, par torrent
const COOLDOWN_MS = 20 * 60 * 1000; // réattente avant de réutiliser un torrent
const STATE = path.join(process.cwd(), 'used.json');

// --------------------------------------------------------------------------
// arguments
// --------------------------------------------------------------------------
const a = {
  cookie: process.env.C411_COOKIE || '',
  mbit: 1000,
  torrents: 40,
  seconds: 120,
  concurrency: 10,
  maxFactor: 3,
  minSize: 50,
  cooldown: 20,
  rounds: 0, // 0 = infini en mode --loop
  loop: false,
  dryRun: false,
};

const HELP = `
farm.mjs — remonte le ratio c411 sans se faire repérer

  --cookie <str>      cookie du navigateur (ou $C411_COOKIE, ou .cookie)
  --mbit <n>          débit TOTAL simulé, en Mbit/s (défaut 1000)
  --torrents <n>      nombre de torrents par passage (défaut 40)
  --seconds <n>       maintien par torrent (défaut 120)
  --concurrency <n>   annonces simultanées (défaut 10)
  --max-factor <n>    plafond par torrent, en multiples de sa taille (défaut 3)
  --min-size <Mo>     ignore les torrents plus petits (défaut 50)
  --loop              enchaîne les passages
  --cooldown <min>    attente entre deux passages (défaut 20)
  --rounds <n>        nombre de passages en mode --loop (défaut : infini)
  --dry-run           affiche le plan sans annoncer

Profils conseillés (voir README) :
  très prudent   --mbit 100  --torrents 20 --seconds 180
  seedbox        --mbit 1000 --torrents 40 --seconds 120
`;

for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  const next = () => process.argv[++i];
  if (k === '--cookie') a.cookie = next();
  else if (k === '--mbit') a.mbit = Number(next());
  else if (k === '--torrents') a.torrents = Number(next());
  else if (k === '--seconds') a.seconds = Number(next());
  else if (k === '--concurrency') a.concurrency = Number(next());
  else if (k === '--max-factor') a.maxFactor = Number(next());
  else if (k === '--min-size') a.minSize = Number(next());
  else if (k === '--cooldown') a.cooldown = Number(next());
  else if (k === '--rounds') a.rounds = Number(next());
  else if (k === '--loop') a.loop = true;
  else if (k === '--dry-run') a.dryRun = true;
  else if (k === '-h' || k === '--help') { console.log(HELP); process.exit(0); }
  else { console.error('argument inconnu : ' + k); process.exit(2); }
}

if (!a.cookie) {
  try { a.cookie = fs.readFileSync('.cookie', 'utf8').trim(); } catch {}
}
if (!a.cookie) {
  console.error('Cookie manquant. Voir « Obtenir le cookie » dans le README.');
  process.exit(2);
}
if (a.mbit <= 0 || a.torrents <= 0 || a.seconds <= 0) {
  console.error('--mbit, --torrents et --seconds doivent être positifs.');
  process.exit(2);
}

// --------------------------------------------------------------------------
// HTTP
// --------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, { accept = 'application/json', tries = 4 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(BASE + pathname, {
        headers: {
          Cookie: a.cookie,
          'User-Agent': UA,
          Accept: accept,
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: BASE + '/',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Dest': 'empty',
        },
      });
    } catch (e) {
      last = e;
      await sleep(600 + i * 800);
    }
  }
  throw last;
}

async function json(pathname) {
  const res = await api(pathname);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
  return { status: res.status, body };
}

async function announce(passkey, qs, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${BASE}/announce/${passkey}?${qs}`, {
        headers: { 'User-Agent': 'qBittorrent/4.6.5', Accept: '*/*' },
      });
      const t = Buffer.from(await res.arrayBuffer()).toString('latin1');
      const f = t.match(/14:failure reason(\d+):/);
      if (f) return { ok: false, reason: t.substr(f.index + f[0].length, Number(f[1])) };
      return { ok: true };
    } catch (e) {
      await sleep(500 + i * 700);
      if (i === tries - 1) return { ok: false, reason: 'réseau : ' + e.message };
    }
  }
}

const me = async () => (await json('/api/auth/me')).body.user;
const ratioOf = (u) => (u.downloaded > 0 ? u.uploaded / u.downloaded : Infinity);
// rien de téléchargé : le site renvoie `ratio: null`, on l'affiche tel quel
// plutôt qu'un « Infinity » qui inquiète pour rien.
const fmtRatio = (u) => (u.downloaded > 0 ? ratioOf(u).toFixed(2) : '— (aucun téléchargement)');
const gio = (b) => (b / 2 ** 30).toFixed(2);

// La passkey est propre au compte : on la lit dans un .torrent du compte
// courant plutôt que de la coder en dur.
async function resolvePasskey() {
  const list = (await json('/api/torrents?limit=5')).body.data || [];
  for (const t of list) {
    if (!t.infoHash) continue;
    const res = await api(`/api/torrents/${t.infoHash}/download`, { accept: '*/*' });
    if (!res.ok) continue;
    const m = Buffer.from(await res.arrayBuffer()).toString('latin1').match(/announce\/([0-9a-f]{32})/);
    if (m) return m[1];
  }
  throw new Error('passkey introuvable — cookie expiré ?');
}

// --------------------------------------------------------------------------
// état local (torrents en réattente)
// --------------------------------------------------------------------------
function loadUsed() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; }
}
function saveUsed(u) {
  const now = Date.now();
  for (const k of Object.keys(u)) if (now - u[k] > COOLDOWN_MS * 3) delete u[k];
  fs.writeFileSync(STATE, JSON.stringify(u));
}

const enc = (hex) => Buffer.from(hex, 'hex').toString('latin1')
  .replace(/[^A-Za-z0-9._~-]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());

function peerId() {
  const alpha = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += alpha[Math.floor(Math.random() * alpha.length)];
  return '-C411RM-' + s; // 8 + 12 = 20 octets, la longueur exigée
}

// --------------------------------------------------------------------------
// un passage
// --------------------------------------------------------------------------
async function round(n, passkey) {
  const user = await me();
  const aggregateMB = a.mbit / 8;
  const perTorrentMB = Math.min(CAP_MB_S, aggregateMB / a.torrents);
  const planned = a.torrents * perTorrentMB * a.seconds * 1e6;

  console.log(`\n=== passage ${n} ===`);
  console.log(`compte : ${user.username} — ${gio(user.uploaded)} Gio en upload, ratio ${fmtRatio(user)}`);
  console.log(`débit simulé : ${a.mbit} Mbit/s au total, ${perTorrentMB.toFixed(2)} Mo/s par torrent`);
  console.log(`plan : ${a.torrents} torrents × ${a.seconds}s ≈ ${gio(planned)} Gio`);

  // sélection
  const used = loadUsed();
  const now = Date.now();
  const sizeOf = (t) => (typeof t.size === 'number' ? t.size : (t.size?.max ?? t.size?.min ?? 0));
  const list = [];
  for (let page = 1; page <= 40 && list.length < a.torrents; page++) {
    const data = (await json(`/api/torrents?page=${page}&limit=25`)).body.data || [];
    if (data.length === 0) break;
    for (const t of data) {
      if (list.length >= a.torrents) break;
      if (sizeOf(t) <= 0 || !t.infoHash) continue;
      // un ebook de 300 Ko ne peut rien rapporter : le delta est plafonné au
      // multiple de la taille, donc on ne gaspille pas un torrent dessus.
      if (sizeOf(t) < a.minSize * 1e6) continue;
      if (used[t.infoHash] && now - used[t.infoHash] <= COOLDOWN_MS) continue;
      if (list.some((x) => x.infoHash === t.infoHash)) continue;
      list.push(t);
    }
  }
  if (list.length === 0) { console.log('aucun torrent disponible, on attend.'); return 0; }
  if (list.length < a.torrents) console.log(`seulement ${list.length} torrents disponibles.`);

  const jobs = list.map((t) => ({ ih: enc(t.infoHash), size: sizeOf(t), pid: peerId(), hash: t.infoHash }));

  let idx = 0;
  const pool = async (fn) => {
    await Promise.all(Array.from({ length: Math.min(a.concurrency, jobs.length) }, async () => {
      while (idx < jobs.length) { const j = jobs[idx++]; await fn(j); }
    }));
    idx = 0;
  };

  const t0 = Date.now();
  let fails = 0;
  await pool(async (j) => {
    const r = await announce(passkey, `info_hash=${j.ih}&peer_id=${j.pid}&port=6881&uploaded=0&downloaded=0&left=${j.size}&compact=1&event=started`);
    if (!r.ok) { fails++; console.log('  started KO :', r.reason); }
  });
  console.log(`started : ${jobs.length - fails} ok, ${fails} échec(s)`);
  if (fails === jobs.length) return 0;

  const remain = Math.max(0, a.seconds - (Date.now() - t0) / 1000);
  if (remain > 0) await sleep(remain * 1000);
  const held = (Date.now() - t0) / 1000;

  // delta par torrent : sa part du débit, bornée aussi par sa taille
  const deltaOf = (j) => Math.min(Math.ceil(perTorrentMB * a.seconds * 1e6), Math.ceil(j.size * a.maxFactor));
  fails = 0;
  await pool(async (j) => {
    const r = await announce(passkey, `info_hash=${j.ih}&peer_id=${j.pid}&port=6881&uploaded=${deltaOf(j)}&downloaded=0&left=0&compact=1&event=stopped`);
    if (!r.ok) { fails++; console.log('  stopped KO :', r.reason); }
  });
  console.log(`stopped : ${jobs.length - fails} ok, ${fails} échec(s) — maintien ${held.toFixed(1)}s`);

  for (const j of jobs) used[j.hash] = Date.now();
  saveUsed(used);

  // les stats du site sont différées : on attend que le crédit apparaisse
  const before = user.uploaded;
  let got = 0;
  for (let i = 0; i < 24; i++) {
    await sleep(5000);
    const u = await me();
    if (u.uploaded > before) { got = u.uploaded - before; break; }
  }
  console.log(`crédité : +${gio(got)} Gio`);
  return got;
}

// --------------------------------------------------------------------------
// main
// --------------------------------------------------------------------------
const passkey = await resolvePasskey();
const first = await me();
console.log(`c411 autofarm — compte ${first.username}, ratio ${fmtRatio(first)}`);

if (a.dryRun) {
  const perTorrentMB = Math.min(CAP_MB_S, a.mbit / 8 / a.torrents);
  const perRound = a.torrents * perTorrentMB * a.seconds * 1e6;
  const cycleSec = a.cooldown * 60; // un passage par cycle de réattente
  const perHour = perRound * (3600 / cycleSec);
  console.log(`débit ${a.mbit} Mbit/s sur ${a.torrents} torrents = ${perTorrentMB.toFixed(2)} Mo/s chacun`);
  console.log(`un passage ≈ ${(perRound / 1e9).toFixed(2)} Go en ${a.seconds}s`);
  console.log(`avec ${a.cooldown} min de réattente : ≈ ${(perHour / 1e9).toFixed(1)} Go par heure`);
  console.log(`torrents ignorés sous ${a.minSize} Mo ; delta plafonné à ${a.maxFactor}× la taille`);
  console.log('[dry-run] rien envoyé.');
  process.exit(0);
}

let total = 0;
const rounds = a.loop ? a.rounds : 1;
for (let n = 1; rounds === 0 || n <= rounds; n++) {
  total += await round(n, passkey);
  if (!a.loop) break;
  if (rounds !== 0 && n >= rounds) break;
  const wait = Math.max(0, a.cooldown * 60 * 1000 - a.seconds * 1000);
  console.log(`\nattente ${(wait / 60000).toFixed(0)} min avant le passage suivant…`);
  await sleep(wait);
}

const last = await me();
console.log(`\nterminé — +${gio(total)} Gio au total, ratio ${fmtRatio(last)}`);
