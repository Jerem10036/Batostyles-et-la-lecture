'use strict';
/*
 * Les Batostyles et la lecture — version publique autonome.
 * Serveur Node.js sans aucune dépendance externe.
 * Variables d'environnement :
 *   PORT                      port d'écoute (fourni par l'hébergeur, défaut 3000)
 *   ADMIN_PASSWORD            mot de passe administrateur (obligatoire en production)
 *   SUPABASE_URL              adresse du projet Supabase (ex. https://xxxx.supabase.co)
 *   SUPABASE_SERVICE_ROLE_KEY clé « service_role » Supabase (secrète, serveur uniquement)
 *   DATA_FILE                 repli local uniquement : fichier JSON (défaut ./data.json)
 *
 * Si SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont définies, les comptes, points,
 * collections, validations et sessions (joueur, admin et Quiz) vivent dans Supabase
 * PostgreSQL : les redéploiements Render n'effacent rien. Sans ces deux variables,
 * le serveur retombe sur le fichier local (tests sur ordinateur).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data.json');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
if (Boolean(SUPABASE_URL) !== Boolean(SUPABASE_SERVICE_ROLE_KEY)) {
  console.error('ERREUR : SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définies ensemble. ' +
    'Le serveur refuse de démarrer pour ne pas enregistrer les comptes dans le fichier éphémère.');
  process.exit(1);
}
const USE_SUPABASE = Boolean(SUPABASE_URL);
const PUBLIC_DIR = path.join(__dirname, 'public');
const CARDS = JSON.parse(fs.readFileSync(path.join(__dirname, 'cards.json'), 'utf8'));
// Banque de questions Quiz : lue côté serveur uniquement, jamais servie au navigateur
// (les bonnes réponses ne doivent pas être lisibles avant de répondre).
let QUIZ_QUESTIONS = {};
try {
  QUIZ_QUESTIONS = JSON.parse(fs.readFileSync(path.join(__dirname, 'quiz-questions.json'), 'utf8'));
} catch (err) {
  console.error('Banque de questions Quiz illisible :', err.message);
}
const quizSessions = new Map(); // id -> session de quiz en cours (persistée, anti double validation)
const CARD_BY_KEY = new Map(CARDS.map((c) => [c.key, c]));
// La carte Banco 1 fait partie du catalogue (même modèle que Batostyles),
// mais elle seule ne compte pas dans les cartes différentes collectionnées :
// 20 Lecture basique + 20 Lecture spéciale + 5 Obstacle + 20 Quiz + la carte
// Hasard = 66 cartes à collectionner.
const COLLECTIBLE_CARDS = CARDS.filter((c) => c.mode !== 'banco1');
const COLLECTIBLE_KEYS = new Set(COLLECTIBLE_CARDS.map((c) => c.key));
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 jours
const MAX_BODY = 64 * 1024;

/* ---------------- Persistance ----------------
 * Deux modes, même comportement joueur :
 *  - Supabase (production) : PostgreSQL via l'API REST, clé service_role côté
 *    serveur uniquement. Chaque écriture est confirmée par Supabase AVANT la
 *    réponse au joueur ; en cas d'échec, rien n'est ajouté en mémoire et le
 *    joueur reçoit une erreur claire plutôt qu'une validation fantôme.
 *  - Fichier local (tests) : data.json, écritures atomiques.
 * L'état est chargé en mémoire au démarrage (une seule instance Render).
 */
let db = { players: [], plays: [], sessions: [], quizSessions: [] };

function loadLocalDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = {
      players: Array.isArray(parsed.players) ? parsed.players : [],
      plays: Array.isArray(parsed.plays) ? parsed.plays : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      quizSessions: Array.isArray(parsed.quizSessions) ? parsed.quizSessions : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Lecture des données impossible :', err.message);
    db = { players: [], plays: [], sessions: [], quizSessions: [] };
  }
}
let saveQueue = Promise.resolve();
function saveLocalDb() {
  const snapshot = JSON.stringify(db, null, 2);
  saveQueue = saveQueue.then(() => new Promise((resolve) => {
    const dir = path.dirname(DATA_FILE);
    fs.mkdir(dir, { recursive: true }, () => {
      const tmp = DATA_FILE + '.tmp-' + crypto.randomBytes(6).toString('hex');
      fs.writeFile(tmp, snapshot, 'utf8', (err) => {
        if (err) { console.error('Écriture des données impossible :', err.message); return resolve(); }
        fs.rename(tmp, DATA_FILE, (err2) => {
          if (err2) console.error('Remplacement des données impossible :', err2.message);
          resolve();
        });
      });
    });
  }));
  return saveQueue;
}

/* ----- Client Supabase REST (PostgREST), sans dépendance ----- */
const T = {
  players: 'lecture_players',
  plays: 'lecture_plays',
  sessions: 'lecture_sessions',
  quizSessions: 'lecture_quiz_sessions',
};
function dbError(message) {
  const err = new Error(message);
  err.statusCode = 503;
  return err;
}
async function sbRequest(pathname, options) {
  const opts = options || {};
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(SUPABASE_URL + '/rest/v1/' + pathname, {
        method: opts.method || 'GET',
        headers: Object.assign({
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          'Content-Type': 'application/json',
          Prefer: opts.prefer || 'return=representation',
        // Ancienne clé service_role (JWT) : aussi en Authorization.
        // Nouvelle clé secrète sb_secret_… : en-tête apikey uniquement.
        }, SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_')
          ? {}
          : { Authorization: 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY }),
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      const text = await res.text();
      let data = null;
      if (text) { try { data = JSON.parse(text); } catch { data = text; } }
      if (res.ok) return data;
      console.error('Supabase a refusé une requête :', res.status, String(text).slice(0, 300));
      if (res.status < 500) throw dbError('La base de données a refusé l\'enregistrement. Réessaie dans un instant.');
      lastErr = dbError('La base de données est momentanément indisponible. Réessaie dans un instant.');
    } catch (err) {
      if (err.statusCode) throw err;
      console.error('Supabase injoignable :', err.message);
      lastErr = dbError('La base de données est momentanément indisponible. Réessaie dans un instant.');
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  throw lastErr;
}
const sbInsert = (table, rows) => sbRequest(table, { method: 'POST', body: rows });
const sbDelete = (table, filter) => sbRequest(table + '?' + filter, { method: 'DELETE', prefer: 'return=minimal' });

/* ----- Correspondance lignes Supabase <-> objets du jeu ----- */
const playerToRow = (p) => ({
  id: p.id, first_name: p.firstName, last_name: p.lastName,
  name_key: nameKey(p.firstName, p.lastName), code_hash: p.codeHash, created_at: p.createdAt,
});
const rowToPlayer = (r) => ({
  id: r.id, firstName: r.first_name, lastName: r.last_name,
  codeHash: r.code_hash, createdAt: r.created_at,
});
const playToRow = (p) => ({
  id: p.id, player_id: p.playerId, card_key: p.cardKey, result: p.result,
  linked_card_key: p.linkedCardKey || null, detail: p.detail || null,
  points: p.points, created_at: p.createdAt,
});
const rowToPlay = (r) => ({
  id: r.id, playerId: r.player_id, cardKey: r.card_key, result: r.result,
  linkedCardKey: r.linked_card_key || null, detail: r.detail || null,
  points: Number(r.points), createdAt: r.created_at,
});
const sessionToRow = (s) => ({
  token_hash: s.tokenHash, kind: s.kind, player_id: s.playerId || null,
  expires_at: new Date(s.expiresAt).toISOString(),
});
const rowToSession = (r) => ({
  tokenHash: r.token_hash, kind: r.kind, playerId: r.player_id || null,
  expiresAt: new Date(r.expires_at).getTime(),
});
const quizToRow = (id, q) => ({
  id, player_id: q.playerId, card_key: q.cardKey, via_hasard: q.viaHasard,
  questions: q.questions, used: q.used, expires_at: new Date(q.expiresAt).toISOString(),
});
const rowToQuiz = (r) => ({
  playerId: r.player_id, cardKey: r.card_key, viaHasard: Boolean(r.via_hasard),
  questions: r.questions, used: Boolean(r.used),
  expiresAt: new Date(r.expires_at).getTime(),
});

async function loadSupabaseDb() {
  const nowIso = new Date().toISOString();
  const [players, plays, sessions, quiz] = await Promise.all([
    sbRequest(T.players + '?select=*&order=seq.asc'),
    sbRequest(T.plays + '?select=*&order=seq.asc'),
    sbRequest(T.sessions + '?select=*&expires_at=gt.' + encodeURIComponent(nowIso)),
    sbRequest(T.quizSessions + '?select=*&used=eq.false&expires_at=gt.' + encodeURIComponent(nowIso)),
  ]);
  db = {
    players: players.map(rowToPlayer),
    plays: plays.map(rowToPlay),
    sessions: sessions.map(rowToSession),
    quizSessions: quiz.map((r) => Object.assign({ id: r.id }, rowToQuiz(r))),
  };
  // Migration douce : base Supabase vide + ancien fichier local présent
  // (par exemple un data.json exporté) -> import automatique, une seule fois.
  if (!db.players.length && fs.existsSync(DATA_FILE)) {
    loadLocalDb();
    if (db.players.length) {
      console.log('Migration : import de ' + db.players.length + ' joueur(s) depuis ' + DATA_FILE + ' vers Supabase…');
      await sbInsert(T.players, db.players.map(playerToRow));
      if (db.plays.length) await sbInsert(T.plays, db.plays.map(playToRow));
      const validSessions = db.sessions.filter((s) => s.expiresAt > Date.now());
      if (validSessions.length) await sbInsert(T.sessions, validSessions.map(sessionToRow));
      db.sessions = validSessions;
      db.quizSessions = []; // les quiz en cours de l'ancien fichier ne sont pas migrés
      console.log('Migration terminée : comptes et points conservés dans Supabase.');
    } else {
      db = { players: [], plays: [], sessions: [], quizSessions: [] };
    }
  }
  quizSessions.clear();
  for (const q of db.quizSessions) {
    const { id, ...sess } = q;
    quizSessions.set(id, sess);
  }
}

/* ----- Écritures : Supabase d'abord, mémoire ensuite ----- */
async function persistNewPlayer(player, session) {
  if (!USE_SUPABASE) { db.players.push(player); db.sessions.push(session); return saveLocalDb(); }
  await sbInsert(T.players, playerToRow(player));
  try { await sbInsert(T.sessions, sessionToRow(session)); }
  catch (err) { await sbDelete(T.players, 'id=eq.' + player.id).catch(() => {}); throw err; }
  db.players.push(player); db.sessions.push(session);
}
async function persistNewSession(session) {
  if (!USE_SUPABASE) { db.sessions.push(session); return saveLocalDb(); }
  await sbInsert(T.sessions, sessionToRow(session));
  db.sessions.push(session);
}
async function persistDeleteSession(tokenHash, kind) {
  if (USE_SUPABASE) {
    await sbDelete(T.sessions, 'token_hash=eq.' + encodeURIComponent(tokenHash) + '&kind=eq.' + kind);
  }
  db.sessions = db.sessions.filter((s) => !(s.kind === kind && s.tokenHash === tokenHash));
  if (!USE_SUPABASE) await saveLocalDb();
}
async function persistNewPlay(play) {
  if (!USE_SUPABASE) { db.plays.push(play); return saveLocalDb(); }
  await sbInsert(T.plays, playToRow(play));
  db.plays.push(play);
}
async function persistDeletePlay(playId) {
  if (USE_SUPABASE) await sbDelete(T.plays, 'id=eq.' + encodeURIComponent(playId));
  db.plays = db.plays.filter((p) => p.id !== playId);
  if (!USE_SUPABASE) await saveLocalDb();
}
async function persistDeletePlayer(playerId) {
  // ON DELETE CASCADE supprime aussi validations et sessions du joueur.
  if (USE_SUPABASE) await sbDelete(T.players, 'id=eq.' + encodeURIComponent(playerId));
  db.players = db.players.filter((p) => p.id !== playerId);
  db.plays = db.plays.filter((p) => p.playerId !== playerId);
  db.sessions = db.sessions.filter((s) => s.playerId !== playerId);
  for (const [id, sess] of quizSessions) if (sess.playerId === playerId) quizSessions.delete(id);
  if (!USE_SUPABASE) { syncLocalQuizSessions(); await saveLocalDb(); }
}
function syncLocalQuizSessions() {
  db.quizSessions = Array.from(quizSessions.entries()).map(([id, q]) => Object.assign({ id }, q));
}
async function persistNewQuizSession(id, sess) {
  if (!USE_SUPABASE) { quizSessions.set(id, sess); syncLocalQuizSessions(); return saveLocalDb(); }
  await sbInsert(T.quizSessions, quizToRow(id, sess));
  quizSessions.set(id, sess);
}
async function persistQuizUsed(id) {
  // Mise à jour conditionnelle : une seule validation possible, même après redémarrage.
  if (!USE_SUPABASE) { syncLocalQuizSessions(); return saveLocalDb(); }
  const rows = await sbRequest(T.quizSessions + '?id=eq.' + encodeURIComponent(id) + '&used=eq.false',
    { method: 'PATCH', body: { used: true } });
  if (!Array.isArray(rows) || !rows.length) {
    throw dbError('Cette partie de quiz est déjà validée. Relance un quiz !');
  }
}
async function persistQuizUnused(id) {
  if (USE_SUPABASE) {
    await sbRequest(T.quizSessions + '?id=eq.' + encodeURIComponent(id),
      { method: 'PATCH', body: { used: false } }).catch(() => {});
  }
}
async function cleanupExpired() {
  const now = Date.now();
  const beforeSessions = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.expiresAt > now);
  let quizChanged = false;
  for (const [id, sess] of quizSessions) {
    if (sess.used || sess.expiresAt < now) { quizSessions.delete(id); quizChanged = true; }
  }
  if (USE_SUPABASE) {
    const nowIso = encodeURIComponent(new Date(now).toISOString());
    sbDelete(T.sessions, 'expires_at=lt.' + nowIso).catch(() => {});
    sbDelete(T.quizSessions, 'or=(used.eq.true,expires_at.lt.' + nowIso + ')').catch(() => {});
  } else if (db.sessions.length !== beforeSessions || quizChanged) {
    syncLocalQuizSessions();
    await saveLocalDb();
  }
}

/* ---------------- Sécurité : hachage, sessions, limitation ---------------- */
function hashCode(code) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(code, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyCode(code, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(code, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}
function sha256(text) { return crypto.createHash('sha256').update(String(text)).digest(); }
function adminPasswordOk(candidate) {
  if (!ADMIN_PASSWORD) return false;
  return crypto.timingSafeEqual(sha256(candidate), sha256(ADMIN_PASSWORD));
}
function makeSession(kind, playerId) {
  const token = crypto.randomBytes(32).toString('hex');
  return {
    token,
    session: {
      tokenHash: sha256(token).toString('hex'),
      kind, // 'player' | 'admin'
      playerId: playerId || null,
      expiresAt: Date.now() + SESSION_TTL_MS,
    },
  };
}
function sessionFromRequest(req, kind) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[kind === 'admin' ? 'bato_lecture_admin' : 'bato_lecture_player'];
  if (!token) return null;
  const hash = sha256(token).toString('hex');
  const session = db.sessions.find((s) => s.kind === kind && s.tokenHash === hash && s.expiresAt > Date.now());
  return session || null;
}
async function destroySession(req, kind) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[kind === 'admin' ? 'bato_lecture_admin' : 'bato_lecture_player'];
  if (!token) return;
  await persistDeleteSession(sha256(token).toString('hex'), kind);
}
const loginAttempts = new Map(); // clé -> [horodatages]
function rateLimited(key) {
  const now = Date.now();
  const list = (loginAttempts.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  loginAttempts.set(key, list);
  return list.length >= 10;
}
function recordFailedLogin(key) {
  const list = loginAttempts.get(key) || [];
  list.push(Date.now());
  loginAttempts.set(key, list);
}

/* ---------------- Utilitaires HTTP ---------------- */
function parseCookies(header) {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
}
function sessionCookie(req, name, token) {
  const secure = isHttps(req) ? '; Secure' : '';
  return `${name}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secure}`;
}
function clearCookie(name) {
  return `${name}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}
function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  }, extraHeaders || {}));
  res.end(body);
}
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (limit || MAX_BODY)) { reject(new Error('Corps trop volumineux')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('JSON invalide')); }
    });
    req.on('error', reject);
  });
}
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'");
}
function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 50);
}
function nameKey(firstName, lastName) {
  return (firstName + ' ' + lastName).toLocaleLowerCase('fr-FR')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
const SUCCESS_RESULTS = new Set(['reussite', 'banco-reussi', 'hasard-reussi', 'quiz-reussi', 'hasard-quiz-reussi']);
function collectedCardKeys(plays) {
  const keys = new Set();
  for (const play of plays) {
    if ((play.result === 'reussite' || play.result === 'quiz-reussi') && COLLECTIBLE_KEYS.has(play.cardKey)) keys.add(play.cardKey);
    // Un Banco 1 réussi collectionne la carte lecture choisie, pas la carte Banco elle-même.
    if ((play.result === 'banco-reussi' || play.result === 'hasard-reussi' || play.result === 'hasard-quiz-reussi') && COLLECTIBLE_KEYS.has(play.linkedCardKey)) keys.add(play.linkedCardKey);
    // Un Hasard réussi collectionne aussi la carte Hasard elle-même, pour inciter à la jouer.
    if (play.result === 'hasard-reussi' || play.result === 'hasard-quiz-reussi') keys.add('hasard-1');
  }
  return keys;
}
function publicPlayer(player) {
  const plays = db.plays.filter((p) => p.playerId === player.id);
  const collected = collectedCardKeys(plays);
  return {
    id: player.id,
    firstName: player.firstName,
    lastName: player.lastName,
    createdAt: player.createdAt,
    points: plays.reduce((sum, p) => sum + p.points, 0),
    reussites: plays.filter((p) => SUCCESS_RESULTS.has(p.result)).length,
    tentatives: plays.filter((p) => !SUCCESS_RESULTS.has(p.result)).length,
    distinctCards: collected.size,
    totalCollectibleCards: COLLECTIBLE_CARDS.length,
    collectedCardKeys: Array.from(collected),
    lastPlayedAt: plays.length ? plays[plays.length - 1].createdAt : null,
  };
}
function publicPlay(play) {
  const card = CARD_BY_KEY.get(play.cardKey);
  return {
    id: play.id,
    playerId: play.playerId,
    cardKey: play.cardKey,
    cardName: card ? card.name : play.cardKey,
    category: card ? card.category : '',
    number: card ? card.number : null,
    image: card ? card.image : null,
    result: play.result,
    linkedCardKey: play.linkedCardKey || null,
    detail: play.detail || null,
    points: play.points,
    createdAt: play.createdAt,
  };
}
function currentPlayer(req) {
  const session = sessionFromRequest(req, 'player');
  if (!session) return null;
  return db.players.find((p) => p.id === session.playerId) || null;
}
function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

/* ---------------- Routes API ---------------- */
async function handleApi(req, res, url) {
  const route = url.pathname;
  const method = req.method;

  if (route === '/api/cards' && method === 'GET') {
    return sendJson(res, 200, { cards: CARDS });
  }

  if (route === '/api/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      storage: USE_SUPABASE ? 'supabase' : 'local',
      cards: CARDS.length,
      players: db.players.length,
    });
  }

  if (route === '/api/register' && method === 'POST') {
    const body = await readJsonBody(req);
    const firstName = cleanName(body.firstName);
    const lastName = cleanName(body.lastName);
    const code = typeof body.code === 'string' ? body.code : '';
    if (!firstName || !lastName) return sendJson(res, 400, { error: 'Indique ton prénom et ton nom.' });
    if (code.length < 4 || code.length > 64) {
      return sendJson(res, 400, { error: 'Choisis un code personnel de 4 caractères minimum (garde-le en tête, il servira à te reconnecter).' });
    }
    const key = nameKey(firstName, lastName);
    if (db.players.some((p) => nameKey(p.firstName, p.lastName) === key)) {
      return sendJson(res, 409, { error: 'Un joueur avec ce prénom et ce nom existe déjà. Connecte-toi avec ton code personnel.' });
    }
    const player = {
      id: crypto.randomUUID(),
      firstName, lastName,
      codeHash: hashCode(code),
      createdAt: new Date().toISOString(),
    };
    await cleanupExpired();
    const { token, session } = makeSession('player', player.id);
    await persistNewPlayer(player, session);
    return sendJson(res, 201, { player: publicPlayer(player) },
      { 'Set-Cookie': sessionCookie(req, 'bato_lecture_player', token) });
  }

  if (route === '/api/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const firstName = cleanName(body.firstName);
    const lastName = cleanName(body.lastName);
    const code = typeof body.code === 'string' ? body.code : '';
    const limitKey = 'player:' + clientIp(req) + ':' + nameKey(firstName, lastName);
    if (rateLimited(limitKey)) {
      return sendJson(res, 429, { error: 'Trop de tentatives. Réessaie dans quelques minutes.' });
    }
    const key = nameKey(firstName, lastName);
    const player = db.players.find((p) => nameKey(p.firstName, p.lastName) === key);
    if (!player || !verifyCode(code, player.codeHash)) {
      recordFailedLogin(limitKey);
      return sendJson(res, 401, { error: 'Prénom, nom ou code personnel incorrect.' });
    }
    await cleanupExpired();
    const { token, session } = makeSession('player', player.id);
    await persistNewSession(session);
    return sendJson(res, 200, { player: publicPlayer(player) },
      { 'Set-Cookie': sessionCookie(req, 'bato_lecture_player', token) });
  }

  if (route === '/api/logout' && method === 'POST') {
    await destroySession(req, 'player');
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie('bato_lecture_player') });
  }

  if (route === '/api/me' && method === 'GET') {
    const player = currentPlayer(req);
    if (!player) return sendJson(res, 401, { error: 'Non connecté.' });
    const plays = db.plays.filter((p) => p.playerId === player.id).map(publicPlay);
    return sendJson(res, 200, { player: publicPlayer(player), plays });
  }

  if (route === '/api/ranking' && method === 'GET') {
    if (!currentPlayer(req)) return sendJson(res, 401, { error: 'Connecte-toi pour voir le classement.' });
    const players = db.players.map(publicPlayer)
      .sort((a, b) => b.points - a.points || b.distinctCards - a.distinctCards ||
        b.reussites - a.reussites ||
        (a.firstName + ' ' + a.lastName).localeCompare(b.firstName + ' ' + b.lastName, 'fr-FR'));
    return sendJson(res, 200, { players, totalCollectibleCards: COLLECTIBLE_CARDS.length });
  }


  /* ----- Quiz : tirage et correction côté serveur ----- */
  if (route === '/api/quiz/start' && method === 'POST') {
    const player = currentPlayer(req);
    if (!player) return sendJson(res, 401, { error: 'Connecte-toi pour jouer.' });
    const body = await readJsonBody(req);
    let card;
    const viaHasard = body.hasard === true;
    if (viaHasard) {
      const pool = CARDS.filter((c) => c.mode === 'quiz');
      card = pool[Math.floor(Math.random() * pool.length)];
    } else {
      card = CARD_BY_KEY.get(body.cardKey);
      if (!card || card.mode !== 'quiz') {
        return sendJson(res, 400, { error: 'Choisis une carte Quiz.' });
      }
    }
    const bank = QUIZ_QUESTIONS[String(card.number)] || [];
    if (bank.length < 10) {
      return sendJson(res, 503, { error: 'Les questions de ce quiz ne sont pas encore disponibles.' });
    }
    const shuffle = (arr) => {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const picked = shuffle(bank).slice(0, 10).map((item) => {
      const order = shuffle(item.choices.map((_, i) => i));
      return {
        q: item.q,
        choices: order.map((i) => item.choices[i]),
        correct: item.correct.map((i) => order.indexOf(i)).sort((a, b) => a - b),
        multi: item.correct.length > 1,
      };
    });
    await cleanupExpired();
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    await persistNewQuizSession(sessionId, {
      playerId: player.id,
      cardKey: card.key,
      viaHasard,
      questions: picked,
      used: false,
      expiresAt: now + 2 * 60 * 60 * 1000,
    });
    return sendJson(res, 201, {
      sessionId,
      viaHasard,
      card: { key: card.key, number: card.number, name: card.name, typeLabel: card.typeLabel, image: card.image },
      // Énoncés et choix uniquement : aucune bonne réponse dans ce payload.
      questions: picked.map((item) => ({ q: item.q, choices: item.choices, multi: item.multi })),
    });
  }

  if (route === '/api/quiz/submit' && method === 'POST') {
    const player = currentPlayer(req);
    if (!player) return sendJson(res, 401, { error: 'Connecte-toi pour jouer.' });
    const body = await readJsonBody(req);
    const sess = quizSessions.get(body.sessionId);
    if (!sess || sess.playerId !== player.id || sess.used || sess.expiresAt < Date.now()) {
      return sendJson(res, 400, { error: 'Cette partie de quiz est terminée ou introuvable. Relance un quiz !' });
    }
    const answers = Array.isArray(body.answers) ? body.answers : [];
    if (answers.length !== sess.questions.length) {
      return sendJson(res, 400, { error: 'Réponds à toutes les questions avant de valider.' });
    }
    sess.used = true; // anti double validation, avant même la correction
    await persistQuizUsed(body.sessionId);
    let correctCount = 0;
    const corrections = sess.questions.map((item, i) => {
      const chosen = Array.isArray(answers[i])
        ? [...new Set(answers[i].filter((v) => Number.isInteger(v) && v >= 0 && v < item.choices.length))].sort((a, b) => a - b)
        : [];
      const ok = chosen.length === item.correct.length && chosen.every((v, k) => v === item.correct[k]);
      if (ok) correctCount++;
      return { q: item.q, choices: item.choices, correct: item.correct, chosen, ok, multi: item.multi };
    });
    const quizPoints = correctCount === 10 ? 1000 : correctCount * 10;
    const success = correctCount >= 5;
    const card = CARD_BY_KEY.get(sess.cardKey);
    let points;
    let result;
    let cardKey;
    let linkedCardKey = null;
    let detail;
    const quizLabel = 'Quiz n°' + card.number + ' ' + card.name + ' (' + card.typeLabel + ') : ' +
      correctCount + '/10 bonnes réponses';
    if (sess.viaHasard) {
      points = success ? quizPoints * 100 : quizPoints / 100;
      result = success ? 'hasard-quiz-reussi' : 'hasard-quiz-rate';
      cardKey = 'hasard-1';
      linkedCardKey = card.key;
      detail = 'Carte Quiz désignée par le hasard : ' + quizLabel + ' (' + quizPoints +
        (success ? ' points × 100)' : ' points ÷ 100)');
    } else {
      points = quizPoints;
      result = success ? 'quiz-reussi' : 'quiz-tentative';
      cardKey = card.key;
      detail = quizLabel + (correctCount === 10 ? ' — sans faute, 1000 points !' : '');
    }
    const play = {
      id: crypto.randomUUID(),
      playerId: player.id,
      cardKey,
      result,
      linkedCardKey,
      detail,
      points,
      createdAt: new Date().toISOString(),
    };
    try { await persistNewPlay(play); }
    catch (err) { sess.used = false; await persistQuizUnused(body.sessionId); throw err; }
    return sendJson(res, 201, {
      correctCount,
      quizPoints,
      success,
      viaHasard: sess.viaHasard,
      corrections,
      play: publicPlay(play),
      player: publicPlayer(player),
    });
  }

  if (route === '/api/plays' && method === 'POST') {
    const player = currentPlayer(req);
    if (!player) return sendJson(res, 401, { error: 'Connecte-toi pour jouer.' });
    const body = await readJsonBody(req);
    const card = CARD_BY_KEY.get(body.cardKey);
    if (!card) return sendJson(res, 400, { error: 'Carte inconnue.' });
    let points;
    let detail = null;
    let linkedCardKey = null;
    const result = body.result;
    if (card.mode === 'quiz') {
      return sendJson(res, 400, { error: 'Lance le quiz depuis la carte pour répondre aux questions.' });
    }
    if (card.mode === 'banco1') {
      if (result !== 'banco-reussi' && result !== 'banco-rate') {
        return sendJson(res, 400, { error: 'Résultat invalide pour la carte Banco Lecteur.' });
      }
      const linked = CARD_BY_KEY.get(body.linkedCardKey);
      if (!linked || (linked.category !== 'Lecture basique' && linked.category !== 'Lecture spéciale')) {
        return sendJson(res, 400, { error: 'Choisis une carte lecture pour ton Banco.' });
      }
      linkedCardKey = linked.key;
      const base = linked.points;
      points = result === 'banco-reussi' ? base * 10 : -base;
      const label = linked.category + (linked.number != null ? ' n°' + linked.number + ' ' : ' ') + linked.name;
      detail = result === 'banco-reussi'
        ? 'Carte lecture : ' + label + ' (' + base + ' points × 10)'
        : 'Carte lecture : ' + label + ' (−' + base + ' points)';
    } else if (card.mode === 'hasard') {
      if (result !== 'hasard-reussi' && result !== 'hasard-rate') {
        return sendJson(res, 400, { error: 'Résultat invalide pour la carte Hasard.' });
      }
      const linked = CARD_BY_KEY.get(body.linkedCardKey);
      if (!linked || linked.category !== 'Lecture basique') {
        return sendJson(res, 400, { error: 'Tire d\'abord une carte au hasard.' });
      }
      linkedCardKey = linked.key;
      const base = linked.points != null ? linked.points : linked.tl;
      points = result === 'hasard-reussi' ? base * 100 : base / 100;
      const label = linked.category + (linked.number != null ? ' n°' + linked.number + ' ' : ' ') + linked.name;
      detail = result === 'hasard-reussi'
        ? 'Carte désignée par le hasard : ' + label + ' (' + base + ' points × 100)'
        : 'Carte désignée par le hasard : ' + label + ' (' + base + ' points ÷ 100)';
    } else {
      if (result !== 'reussite' && result !== 'tentative') {
        return sendJson(res, 400, { error: 'Résultat invalide.' });
      }
      points = result === 'tentative' ? 1 : (card.points != null ? card.points : card.tl);
    }
    const play = {
      id: crypto.randomUUID(),
      playerId: player.id,
      cardKey: card.key,
      result,
      linkedCardKey,
      detail,
      points,
      createdAt: new Date().toISOString(),
    };
    await persistNewPlay(play);
    return sendJson(res, 201, { play: publicPlay(play), player: publicPlayer(player) });
  }

  /* ----- Administration (protégée par ADMIN_PASSWORD) ----- */
  if (route === '/api/admin/login' && method === 'POST') {
    if (!ADMIN_PASSWORD) {
      return sendJson(res, 503, { error: "L'accès administrateur n'est pas configuré (variable ADMIN_PASSWORD absente)." });
    }
    const body = await readJsonBody(req);
    const limitKey = 'admin:' + clientIp(req);
    if (rateLimited(limitKey)) {
      return sendJson(res, 429, { error: 'Trop de tentatives. Réessaie dans quelques minutes.' });
    }
    if (!adminPasswordOk(typeof body.password === 'string' ? body.password : '')) {
      recordFailedLogin(limitKey);
      return sendJson(res, 401, { error: 'Mot de passe administrateur incorrect.' });
    }
    await cleanupExpired();
    const { token, session } = makeSession('admin', null);
    await persistNewSession(session);
    return sendJson(res, 200, { ok: true },
      { 'Set-Cookie': sessionCookie(req, 'bato_lecture_admin', token) });
  }

  if (route.startsWith('/api/admin/')) {
    if (!sessionFromRequest(req, 'admin')) {
      return sendJson(res, 401, { error: 'Accès administrateur requis.' });
    }
    if (route === '/api/admin/logout' && method === 'POST') {
      await destroySession(req, 'admin');
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie('bato_lecture_admin') });
    }
    if (route === '/api/admin/state' && method === 'GET') {
      const players = db.players.map(publicPlayer)
        .sort((a, b) => b.points - a.points || b.distinctCards - a.distinctCards || b.reussites - a.reussites);
      const plays = db.plays.map(publicPlay).slice().reverse();
      return sendJson(res, 200, { players, plays });
    }
    if (route === '/api/admin/export' && method === 'GET') {
      // Sauvegarde complète (codes hachés, jamais en clair) pour migration.
      return sendJson(res, 200, {
        exportedAt: new Date().toISOString(),
        players: db.players,
        plays: db.plays,
      }, { 'Content-Disposition': 'attachment; filename="batostyles-lecture-sauvegarde.json"' });
    }
    if (route === '/api/admin/import' && method === 'POST') {
      // Import d'une sauvegarde exportée, ou de l'état admin d'une ancienne
      // version (joueurs sans codeHash : fournir alors temporaryCode par joueur).
      const body = await readJsonBody(req, 5 * 1024 * 1024);
      const inPlayers = Array.isArray(body.players) ? body.players : [];
      const inPlays = Array.isArray(body.plays) ? body.plays : [];
      const knownIds = new Set(db.players.map((p) => p.id));
      const knownNames = new Set(db.players.map((p) => nameKey(p.firstName, p.lastName)));
      const newPlayers = [];
      const skippedPlayers = [];
      for (const raw of inPlayers) {
        const firstName = cleanName(raw && raw.firstName);
        const lastName = cleanName(raw && raw.lastName);
        const id = raw && typeof raw.id === 'string' && /^[\w-]+$/.test(raw.id) ? raw.id : crypto.randomUUID();
        let codeHash = raw && typeof raw.codeHash === 'string' && raw.codeHash.includes(':') ? raw.codeHash : null;
        if (!codeHash && raw && typeof raw.temporaryCode === 'string' && raw.temporaryCode.length >= 4) {
          codeHash = hashCode(raw.temporaryCode);
        }
        if (!firstName || !lastName || !codeHash || knownIds.has(id) ||
            knownNames.has(nameKey(firstName, lastName))) {
          skippedPlayers.push((firstName + ' ' + lastName).trim() || id);
          continue;
        }
        knownIds.add(id); knownNames.add(nameKey(firstName, lastName));
        newPlayers.push({
          id, firstName, lastName, codeHash,
          createdAt: raw.createdAt && !Number.isNaN(Date.parse(raw.createdAt))
            ? new Date(raw.createdAt).toISOString() : new Date().toISOString(),
        });
      }
      const knownPlayIds = new Set(db.plays.map((p) => p.id));
      const newPlays = [];
      for (const raw of inPlays) {
        if (!raw || typeof raw.id !== 'string' || knownPlayIds.has(raw.id)) continue;
        if (!knownIds.has(raw.playerId) || !CARD_BY_KEY.has(raw.cardKey)) continue;
        if (typeof raw.result !== 'string' || !Number.isFinite(Number(raw.points))) continue;
        knownPlayIds.add(raw.id);
        newPlays.push({
          id: raw.id, playerId: raw.playerId, cardKey: raw.cardKey, result: raw.result,
          linkedCardKey: raw.linkedCardKey || null,
          detail: typeof raw.detail === 'string' ? raw.detail.slice(0, 500) : null,
          points: Number(raw.points),
          createdAt: raw.createdAt && !Number.isNaN(Date.parse(raw.createdAt))
            ? new Date(raw.createdAt).toISOString() : new Date().toISOString(),
        });
      }
      if (USE_SUPABASE) {
        if (newPlayers.length) await sbInsert(T.players, newPlayers.map(playerToRow));
        if (newPlays.length) await sbInsert(T.plays, newPlays.map(playToRow));
      }
      db.players.push(...newPlayers);
      db.plays.push(...newPlays);
      if (!USE_SUPABASE) await saveLocalDb();
      return sendJson(res, 200, {
        importedPlayers: newPlayers.length,
        importedPlays: newPlays.length,
        skippedPlayers,
      });
    }
    const playMatch = route.match(/^\/api\/admin\/plays\/([\w-]+)$/);
    if (playMatch && method === 'DELETE') {
      if (!db.plays.some((p) => p.id === playMatch[1])) {
        return sendJson(res, 404, { error: 'Validation introuvable.' });
      }
      await persistDeletePlay(playMatch[1]);
      return sendJson(res, 200, { ok: true });
    }
    const playerMatch = route.match(/^\/api\/admin\/players\/([\w-]+)$/);
    if (playerMatch && method === 'DELETE') {
      if (!db.players.some((p) => p.id === playerMatch[1])) {
        return sendJson(res, 404, { error: 'Joueur introuvable.' });
      }
      await persistDeletePlayer(playerMatch[1]);
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Route inconnue.' });
}

/* ---------------- Fichiers statiques ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  // Fichiers serveur jamais servis : banque de questions (bonnes réponses),
  // données des joueurs et code du serveur.
  if (['quiz-questions.json', 'data.json', 'server.js', 'cards.json', 'supabase-schema.sql', 'GUIDE-SUPABASE.md', '.env', '.env.example'].includes(path.basename(pathname))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Page introuvable');
  }
  const candidates = [
    path.normalize(path.join(PUBLIC_DIR, pathname)),
    path.normalize(path.join(__dirname, pathname)),
    path.normalize(path.join(__dirname, path.basename(pathname))),
  ].filter((candidate, index, list) => list.indexOf(candidate) === index);
  if (candidates.some((candidate) => !candidate.startsWith(__dirname))) { res.writeHead(403); return res.end('Interdit'); }
  const tryRead = (index) => {
    if (index >= candidates.length) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Page introuvable');
    }
    const filePath = candidates[index];
    fs.readFile(filePath, (err, data) => {
    if (err) return tryRead(index + 1);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.jpg' ? 'public, max-age=604800' : 'no-cache',
    });
    res.end(data);
    });
  };
  tryRead(0);
}

const server = http.createServer((req, res) => {
  securityHeaders(res);
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { res.writeHead(400); return res.end('Requête invalide'); }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendJson(res, err.statusCode || 400, { error: err.message || 'Erreur.' });
    });
  } else if (req.method === 'GET') {
    serveStatic(req, res, url);
  } else {
    res.writeHead(405); res.end('Méthode non autorisée');
  }
});

async function start() {
  if (USE_SUPABASE) {
    await loadSupabaseDb();
    console.log('Données : Supabase (' + db.players.length + ' joueur(s), ' + db.plays.length + ' validation(s))');
  } else {
    loadLocalDb();
    quizSessions.clear();
    for (const q of db.quizSessions) {
      if (!q.used && q.expiresAt > Date.now()) {
        const { id, ...sess } = q;
        quizSessions.set(id, sess);
      }
    }
    console.log('Données : fichier local ' + DATA_FILE + ' (repli tests, éphémère chez l\'hébergeur)');
  }
  server.listen(PORT, () => {
    console.log(`Les Batostyles et la lecture en écoute sur le port ${PORT}`);
    if (!ADMIN_PASSWORD) {
      console.warn('ATTENTION : ADMIN_PASSWORD non défini, la partie administrateur est désactivée.');
    }
  });
}
start().catch((err) => {
  console.error('Démarrage impossible :', err.message);
  console.error('Vérifie SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY et que le script supabase-schema.sql a bien été exécuté dans Supabase.');
  process.exit(1);
});
