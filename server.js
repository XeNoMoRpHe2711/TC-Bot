'use strict';

require('dotenv').config();
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit').rateLimit;
const Database = require('better-sqlite3');
const { EvrimaRconClient } = require('./lib/evrima-rcon');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = new URL(process.env.BASE_URL || `http://localhost:${PORT}`).origin;
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const DISCORD_REDIRECT_URI = process.env.DISCORD_REDIRECT_URI || `${BASE_URL}/auth/discord/callback`;
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ADMIN_DISCORD_IDS = new Set((process.env.ADMIN_DISCORD_IDS || '').split(',').map(x => x.trim()).filter(Boolean));
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const EVRIMA_RCON_HOST = (process.env.EVRIMA_RCON_HOST || '').trim();
const EVRIMA_RCON_PORT = Number(process.env.EVRIMA_RCON_PORT || 27395);
const EVRIMA_RCON_PASSWORD = process.env.EVRIMA_RCON_PASSWORD || '';
const EVRIMA_RCON_ALLOW_INSECURE_REMOTE = process.env.EVRIMA_RCON_ALLOW_INSECURE_REMOTE === '1';
const isLoopbackRconHost = ['localhost', '127.0.0.1', '::1'].includes(EVRIMA_RCON_HOST.toLowerCase());
const STEAM_OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login';
const WEB_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));

// Evrima RCON is a custom, unencrypted TCP protocol. Only loopback/tunnel
// endpoints are allowed by default. A remote endpoint requires an explicit
// acknowledgement in .env; use that only after restricting access to a trusted
// source IP or placing the connection inside a private VPN/tunnel.
const rconConfigured = Boolean(EVRIMA_RCON_HOST && EVRIMA_RCON_PASSWORD && Number.isInteger(EVRIMA_RCON_PORT) && EVRIMA_RCON_PORT > 0 && EVRIMA_RCON_PORT < 65536);
const rconRemoteTransportAllowed = isLoopbackRconHost || EVRIMA_RCON_ALLOW_INSECURE_REMOTE;
const rconClient = rconConfigured && rconRemoteTransportAllowed
  ? new EvrimaRconClient({ host: EVRIMA_RCON_HOST, port: EVRIMA_RCON_PORT, password: EVRIMA_RCON_PASSWORD })
  : null;
let rconSnapshotCache = { value: null, expiresAt: 0 };
let rconSnapshotPending = null;

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
if (IS_PRODUCTION && !BASE_URL.startsWith('https://')) {
  console.error('FATAL: BASE_URL must use HTTPS in production.');
  process.exit(1);
}
if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error('FATAL: Set SESSION_SECRET to a random value of at least 32 characters in .env.');
  process.exit(1);
}
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'dinoworld.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    discord_id TEXT UNIQUE,
    discord_username TEXT,
    discord_global_name TEXT,
    discord_avatar_hash TEXT,
    steam_id TEXT UNIQUE,
    display_name TEXT NOT NULL,
    isle_coins INTEGER NOT NULL DEFAULT 0 CHECK (isle_coins >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS web_sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS steam_openid_nonces (
    nonce TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS coin_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    transaction_type TEXT NOT NULL,
    label TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    related_request_id INTEGER,
    actor_account_id TEXT REFERENCES accounts(id),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS daily_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    claim_date TEXT NOT NULL,
    reward INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(account_id, claim_date)
  );
  CREATE TABLE IF NOT EXISTS prime_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    steam_id TEXT NOT NULL,
    dinosaur TEXT NOT NULL,
    price INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','rejected')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_by TEXT REFERENCES accounts(id),
    resolution_note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_web_sessions_expires ON web_sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_coin_transactions_account ON coin_transactions(account_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_prime_requests_status ON prime_requests(status, id DESC);
`);

// Forward-compatible migrations for tiered Prime Grow orders. These ALTERs
// preserve existing account balances and existing request history.
const primeRequestColumns = new Set(db.prepare('PRAGMA table_info(prime_requests)').all().map(column => column.name));
if (!primeRequestColumns.has('tier')) db.exec("ALTER TABLE prime_requests ADD COLUMN tier TEXT NOT NULL DEFAULT 'Small'");
if (!primeRequestColumns.has('target_growth')) db.exec('ALTER TABLE prime_requests ADD COLUMN target_growth INTEGER NOT NULL DEFAULT 75');

// The shop catalog is validated server-side; the browser never chooses a price.
const GROW_TIERS = Object.freeze({
  small: { name: 'Small Dinos', price: 900, species: ['Dryosaurus', 'Hypsilophodon', 'Gallimimus', 'Pteranodon', 'Troodon', 'Herrerasaurus', 'Omniraptor', 'Beipiaosaurus', 'Oviraptor', 'Austroraptor'] },
  medium: { name: 'Medium Dinos', price: 2700, species: ['Diabloceratops', 'Dilophosaurus', 'Ceratosaurus', 'Carnotaurus', 'Baryonyx', 'Pachycephalosaurus', 'Tenontosaurus', 'Kentrosaurus'] },
  large: { name: 'Large Dinos', price: 5400, species: ['Stegosaurus', 'Allosaurus', 'Deinosuchus', 'Maiasaura'] },
  apex: { name: 'Apex Dinos', price: 9000, species: ['Tyrannosaurus', 'Triceratops'] }
});
const GROW_SPECIES = new Map(Object.entries(GROW_TIERS).flatMap(([key, tier]) => tier.species.map(species => [species.toLowerCase(), { key, name: tier.name, price: tier.price, species }])));

// A small SQLite-backed express-session store. This avoids Express's in-memory
// session store and keeps login sessions across process restarts.
class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.db = database;
    this.getStmt = database.prepare('SELECT sess, expires_at FROM web_sessions WHERE sid = ?');
    this.setStmt = database.prepare(`INSERT INTO web_sessions (sid, sess, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires_at = excluded.expires_at`);
    this.touchStmt = database.prepare('UPDATE web_sessions SET expires_at = ? WHERE sid = ?');
    this.destroyStmt = database.prepare('DELETE FROM web_sessions WHERE sid = ?');
    this.pruneStmt = database.prepare('DELETE FROM web_sessions WHERE expires_at <= ?');
  }
  get(sid, callback) {
    try {
      const row = this.getStmt.get(sid);
      if (!row) return callback(null, null);
      if (row.expires_at <= Date.now()) {
        this.destroyStmt.run(sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.sess));
    } catch (error) { return callback(error); }
  }
  set(sid, sess, callback = () => {}) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 7 * 86400000;
      this.setStmt.run(sid, JSON.stringify(sess), expiresAt);
      this.pruneStmt.run(Date.now());
      callback(null);
    } catch (error) { callback(error); }
  }
  touch(sid, sess, callback = () => {}) {
    try {
      const expiresAt = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 7 * 86400000;
      this.touchStmt.run(expiresAt, sid);
      callback(null);
    } catch (error) { callback(error); }
  }
  destroy(sid, callback = () => {}) {
    try { this.destroyStmt.run(sid); callback(null); } catch (error) { callback(error); }
  }
}

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(session({
  name: 'dinoworld.sid',
  secret: SESSION_SECRET,
  store: new SQLiteSessionStore(db),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });
const rconLimiter = rateLimit({ windowMs: 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });
app.use('/auth', authLimiter);
app.use('/api', apiLimiter);
app.use('/api/server', rconLimiter);

const getAccount = db.prepare('SELECT * FROM accounts WHERE id = ?');
const byDiscord = db.prepare('SELECT * FROM accounts WHERE discord_id = ?');
const bySteam = db.prepare('SELECT * FROM accounts WHERE steam_id = ?');
const insertAccount = db.prepare(`INSERT INTO accounts
  (id, discord_id, discord_username, discord_global_name, discord_avatar_hash, steam_id, display_name, isle_coins, created_at, updated_at)
  VALUES (@id, @discord_id, @discord_username, @discord_global_name, @discord_avatar_hash, @steam_id, @display_name, 0, @created_at, @updated_at)`);
const updateDiscord = db.prepare(`UPDATE accounts SET discord_id = ?, discord_username = ?, discord_global_name = ?, discord_avatar_hash = ?,
  display_name = CASE WHEN ? <> '' THEN ? ELSE display_name END, updated_at = ? WHERE id = ?`);
const updateSteam = db.prepare(`UPDATE accounts SET steam_id = ?, updated_at = ? WHERE id = ?`);
const listTransactions = db.prepare(`SELECT id, amount, transaction_type AS type, label, detail, created_at AS at
  FROM coin_transactions WHERE account_id = ? ORDER BY id DESC LIMIT 30`);
const listMyPrimeRequests = db.prepare(`SELECT id, dinosaur AS dino, tier, target_growth, price AS cost, status, created_at AS created, resolution_note AS note
  FROM prime_requests WHERE account_id = ? ORDER BY id DESC LIMIT 30`);
const listAdminPrimeRequests = db.prepare(`SELECT p.id, p.dinosaur AS dino, p.tier, p.target_growth, p.price AS cost, p.status, p.created_at AS created,
  p.resolution_note AS note, a.id AS account_id, a.display_name, a.discord_username, a.discord_global_name, a.discord_id, a.steam_id
  FROM prime_requests p JOIN accounts a ON a.id = p.account_id ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.id DESC LIMIT 100`);
const insertTransaction = db.prepare(`INSERT INTO coin_transactions
  (account_id, amount, transaction_type, label, detail, related_request_id, actor_account_id, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const insertPrimeRequest = db.prepare(`INSERT INTO prime_requests
  (account_id, steam_id, dinosaur, tier, target_growth, price, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`);
const findAccountByIdentifier = db.prepare('SELECT * FROM accounts WHERE discord_id = ? OR steam_id = ? LIMIT 1');

function nowIso() { return new Date().toISOString(); }
function randomState() { return crypto.randomBytes(32).toString('base64url'); }
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function authError(res, message, status = 400) {
  return res.status(status).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DinoWorld sign-in</title><body style="background:#0b1015;color:#eaf1f4;font:16px system-ui;padding:40px"><main style="max-width:620px;margin:10vh auto;background:#131b23;border:1px solid #26343e;border-radius:14px;padding:28px"><h1>DinoWorld sign-in could not be completed</h1><p>${escapeHtml(message)}</p><p><a style="color:#35d4d7" href="/">Return to DinoWorld</a></p></main></body></html>`);
}
function saveSession(req) {
  return new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
}
function regenerateSession(req) {
  return new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
}
function getCurrentAccount(req) {
  if (!req.session.accountId) return null;
  return getAccount.get(req.session.accountId) || null;
}

function requireAccount(req, res) {
  const account = getCurrentAccount(req);
  if (!account) {
    res.status(401).json({ error: 'Please sign in to your DinoWorld account.' });
    return null;
  }
  return account;
}
function requireAdmin(account, res) {
  if (!account || !account.discord_id || !ADMIN_DISCORD_IDS.has(account.discord_id)) {
    res.status(403).json({ error: 'Administrator access is required.' });
    return false;
  }
  return true;
}
function requireSameOrigin(req, res) {
  const origin = req.get('origin');
  if (!origin) return true;
  try { if (new URL(origin).origin === BASE_URL) return true; } catch {}
  res.status(403).json({ error: 'Request origin was not accepted.' });
  return false;
}
function walletPayload(account) {
  const today = new Date().toISOString().slice(0, 10);
  const claimed = Boolean(db.prepare('SELECT 1 FROM daily_claims WHERE account_id = ? AND claim_date = ?').get(account.id, today));
  return {
    balance: account.isle_coins,
    dailyClaimed: claimed,
    dailyReward: 250,
    primePrice: 900,
    growPrices: Object.fromEntries(Object.entries(GROW_TIERS).map(([key, tier]) => [key, tier.price])),
    transactions: listTransactions.all(account.id),
    requests: listMyPrimeRequests.all(account.id)
  };
}
function publicAccount(account) {
  const avatar = account.discord_id && account.discord_avatar_hash
    ? `https://cdn.discordapp.com/avatars/${account.discord_id}/${account.discord_avatar_hash}.${account.discord_avatar_hash.startsWith('a_') ? 'gif' : 'png'}?size=128`
    : null;
  const isAdmin = Boolean(account.discord_id && ADMIN_DISCORD_IDS.has(account.discord_id));
  return {
    id: account.id,
    displayName: account.discord_global_name || account.discord_username || account.display_name,
    isleCoins: account.isle_coins,
    role: isAdmin ? 'admin' : 'player',
    isAdmin,
    discord: account.discord_id ? { id: account.discord_id, username: account.discord_username, globalName: account.discord_global_name, avatarUrl: avatar } : null,
    steam: account.steam_id ? { id: account.steam_id, profileUrl: `https://steamcommunity.com/profiles/${account.steam_id}` } : null,
    createdAt: account.created_at
  };
}
function startFlow(req, provider, mode, returnTo, extra = {}) {
  req.session.authFlow = { provider, mode, state: randomState(), createdAt: Date.now(), returnTo, ...extra };
  return saveSession(req).then(() => req.session.authFlow);
}
function consumeFlow(req, provider, receivedState) {
  const flow = req.session.authFlow;
  delete req.session.authFlow;
  if (!flow || flow.provider !== provider || !safeEqual(flow.state, receivedState || '') || Date.now() - flow.createdAt > 10 * 60 * 1000) {
    throw new Error('The sign-in session expired or could not be verified. Please try again.');
  }
  return flow;
}
async function establishLogin(req, accountId) {
  await regenerateSession(req);
  req.session.accountId = accountId;
  await saveSession(req);
}

function attachDiscord(req, profile, mode) {
  const existing = byDiscord.get(profile.id);
  const current = getCurrentAccount(req);
  if (mode === 'link') {
    if (!current) throw new Error('Sign in to DinoWorld before linking a Discord account.');
    if (existing && existing.id !== current.id) throw new Error('That Discord account is already linked to a different DinoWorld account.');
    const display = profile.global_name || profile.username || '';
    updateDiscord.run(profile.id, profile.username || '', profile.global_name || '', profile.avatar || null, display, display, nowIso(), current.id);
    return { accountId: current.id, linked: true };
  }
  if (existing) {
    if (current && current.id !== existing.id) throw new Error('You are already signed in to a different DinoWorld account. Sign out first, or link Discord from your profile.');
    return { accountId: existing.id, linked: false };
  }
  if (current) throw new Error('You are already signed in with another identity. Use “Connect Discord” from your profile to link this account.');
  const id = crypto.randomUUID(); const stamp = nowIso();
  const display = profile.global_name || profile.username || 'DinoWorld Survivor';
  insertAccount.run({ id, discord_id: profile.id, discord_username: profile.username || '', discord_global_name: profile.global_name || '', discord_avatar_hash: profile.avatar || null, steam_id: null, display_name: display, created_at: stamp, updated_at: stamp });
  return { accountId: id, linked: false };
}
function attachSteam(req, steamId, mode) {
  const existing = bySteam.get(steamId);
  const current = getCurrentAccount(req);
  if (mode === 'link') {
    if (!current) throw new Error('Sign in to DinoWorld before linking a Steam account.');
    if (existing && existing.id !== current.id) throw new Error('That Steam account is already linked to a different DinoWorld account.');
    updateSteam.run(steamId, nowIso(), current.id);
    return { accountId: current.id, linked: true };
  }
  if (existing) {
    if (current && current.id !== existing.id) throw new Error('You are already signed in to a different DinoWorld account. Sign out first, or link Steam from your profile.');
    return { accountId: existing.id, linked: false };
  }
  if (current) throw new Error('You are already signed in with another identity. Use “Connect Steam” from your profile to link this account.');
  const id = crypto.randomUUID(); const stamp = nowIso();
  const display = `Survivor-${steamId.slice(-4)}`;
  insertAccount.run({ id, discord_id: null, discord_username: null, discord_global_name: null, discord_avatar_hash: null, steam_id: steamId, display_name: display, created_at: stamp, updated_at: stamp });
  return { accountId: id, linked: false };
}

async function getLiveRconSnapshot() {
  if (!rconConfigured) {
    const error = new Error('Evrima RCON is not configured. Add EVRIMA_RCON_HOST, EVRIMA_RCON_PORT and EVRIMA_RCON_PASSWORD to .env.');
    error.code = 'RCON_NOT_CONFIGURED';
    throw error;
  }
  if (!rconRemoteTransportAllowed) {
    const error = new Error('Remote RCON is blocked by default because Evrima RCON is unencrypted. Use a localhost VPN/tunnel endpoint, or explicitly acknowledge a trusted/restricted remote route in .env.');
    error.code = 'RCON_REMOTE_TRANSPORT_BLOCKED';
    throw error;
  }
  if (rconSnapshotCache.value && Date.now() < rconSnapshotCache.expiresAt) return rconSnapshotCache.value;
  if (rconSnapshotPending) return rconSnapshotPending;
  rconSnapshotPending = rconClient.snapshot()
    .then(snapshot => {
      rconSnapshotCache = { value: snapshot, expiresAt: Date.now() + 12000 };
      return snapshot;
    })
    .finally(() => { rconSnapshotPending = null; });
  return rconSnapshotPending;
}

function rconStatusError(res, error) {
  if (error.code === 'RCON_NOT_CONFIGURED') return res.status(503).json({ configured: false, connected: false, error: error.message });
  if (error.code === 'RCON_REMOTE_TRANSPORT_BLOCKED') return res.status(503).json({ configured: true, connected: false, securityBlocked: true, error: error.message });
  console.error('Evrima RCON request failed:', error.message);
  return res.status(502).json({ configured: true, connected: false, error: 'Could not read live data from the Evrima server. Check the RCON host, port, password and network route.' });
}

app.get('/health', (_req, res) => res.json({ ok: true, service: 'dinoworld-portal', version: '0.4.0' }));
app.get('/api/me', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const account = getCurrentAccount(req);
  if (!account) return res.json({ authenticated: false, user: null });
  return res.json({ authenticated: true, user: publicAccount(account) });
});

// Read-only live game data. The general player endpoint returns only the
// signed-in player's own dinosaur data; administrators may inspect the full
// player list through the separate admin endpoint.
app.get('/api/server/live', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const account = requireAccount(req, res);
  if (!account) return;
  try {
    const snapshot = await getLiveRconSnapshot();
    const ownPlayer = account.steam_id
      ? snapshot.players.find(player => player.playerId === account.steam_id) || null
      : null;
    return res.json({
      configured: true,
      connected: snapshot.connected,
      fetchedAt: snapshot.fetchedAt,
      server: {
        name: snapshot.server.name,
        map: snapshot.server.map,
        currentPlayers: snapshot.server.currentPlayers ?? snapshot.onlinePlayers,
        maxPlayers: snapshot.server.maxPlayers
      },
      onlinePlayers: snapshot.onlinePlayers,
      steamLinked: Boolean(account.steam_id),
      currentPlayer: ownPlayer
    });
  } catch (error) { return rconStatusError(res, error); }
});

app.get('/api/admin/server/live', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const account = requireAccount(req, res);
  if (!account || !requireAdmin(account, res)) return;
  try {
    const snapshot = await getLiveRconSnapshot();
    return res.json({
      configured: true,
      connected: snapshot.connected,
      fetchedAt: snapshot.fetchedAt,
      server: snapshot.server,
      players: snapshot.players
    });
  } catch (error) { return rconStatusError(res, error); }
});

// Persistent Isle Coins wallet. Balances and ledger entries are changed only
// on the server; browser-local demo credits are never used for signed-in users.
app.get('/api/wallet', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const account = requireAccount(req, res);
  if (!account) return;
  return res.json(walletPayload(account));
});

app.post('/api/wallet/daily', (req, res) => {
  if (!requireSameOrigin(req, res)) return;
  const account = requireAccount(req, res);
  if (!account) return;
  const today = new Date().toISOString().slice(0, 10);
  const reward = 250;
  const stamp = nowIso();
  try {
    const claim = db.transaction(() => {
      const already = db.prepare('SELECT 1 FROM daily_claims WHERE account_id = ? AND claim_date = ?').get(account.id, today);
      if (already) return { claimed: false };
      db.prepare('INSERT INTO daily_claims (account_id, claim_date, reward, created_at) VALUES (?, ?, ?, ?)').run(account.id, today, reward, stamp);
      db.prepare('UPDATE accounts SET isle_coins = isle_coins + ?, updated_at = ? WHERE id = ?').run(reward, stamp, account.id);
      insertTransaction.run(account.id, reward, 'daily', 'Daily supply claimed', 'Daily community allowance', null, null, stamp);
      return { claimed: true };
    })();
    if (!claim.claimed) return res.status(409).json({ error: 'Your daily reward has already been claimed.' });
    return res.json({ ok: true, wallet: walletPayload(getAccount.get(account.id)) });
  } catch (error) {
    console.error('Daily claim failed:', error.message);
    return res.status(500).json({ error: 'Could not claim the daily reward.' });
  }
});

app.post('/api/prime-requests', (req, res) => {
  if (!requireSameOrigin(req, res)) return;
  const account = requireAccount(req, res);
  if (!account) return;
  if (!account.steam_id) return res.status(409).json({ error: 'Connect your Steam account before submitting a Prime request.' });

  const dinosaur = String(req.body?.dinosaur || '').trim();
  const speciesEntry = GROW_SPECIES.get(dinosaur.toLowerCase());
  const targetGrowth = Number(req.body?.targetGrowth);
  if (!speciesEntry) return res.status(400).json({ error: 'Choose a dinosaur from the Prime Grow catalogue.' });
  if (![75, 100].includes(targetGrowth)) return res.status(400).json({ error: 'Choose a Prime Grow target of 75% or 100%.' });

  // Prices are derived only from the trusted server-side catalogue.
  const { name: tier, price } = speciesEntry;
  const stamp = nowIso();
  try {
    const result = db.transaction(() => {
      const debit = db.prepare('UPDATE accounts SET isle_coins = isle_coins - ?, updated_at = ? WHERE id = ? AND isle_coins >= ?').run(price, stamp, account.id, price);
      if (debit.changes !== 1) return { insufficient: true };
      const created = insertPrimeRequest.run(account.id, account.steam_id, speciesEntry.species, tier, targetGrowth, price, stamp, stamp);
      const requestId = Number(created.lastInsertRowid);
      insertTransaction.run(account.id, -price, 'prime_request', 'Prime Grow order submitted', `${speciesEntry.species} · ${tier} · ${targetGrowth}% Prime · Coins reserved`, requestId, null, stamp);
      return { requestId };
    })();
    if (result.insufficient) return res.status(409).json({ error: `You need ${price.toLocaleString('en-US')} Isle Coins for this ${tier} Prime Grow.` });
    return res.status(201).json({ ok: true, requestId: result.requestId, tier, price, targetGrowth, wallet: walletPayload(getAccount.get(account.id)) });
  } catch (error) {
    console.error('Prime Grow order failed:', error.message);
    return res.status(500).json({ error: 'Could not submit the Prime Grow order.' });
  }
});

app.get('/api/prime-requests', (req, res) => {
  const account = requireAccount(req, res);
  if (!account) return;
  return res.json({ requests: listMyPrimeRequests.all(account.id) });
});

app.get('/api/admin/prime-requests', (req, res) => {
  const account = requireAccount(req, res);
  if (!account || !requireAdmin(account, res)) return;
  return res.json({ requests: listAdminPrimeRequests.all().map(row => ({
    ...row,
    player: row.discord_global_name || row.discord_username || row.display_name,
    steamLabel: row.steam_id ? `Steam …${row.steam_id.slice(-4)}` : 'Steam not linked'
  })) });
});

app.post('/api/admin/prime-requests/:id/decision', (req, res) => {
  if (!requireSameOrigin(req, res)) return;
  const admin = requireAccount(req, res);
  if (!admin || !requireAdmin(admin, res)) return;
  const id = Number(req.params.id);
  const decision = String(req.body?.decision || '');
  if (!Number.isSafeInteger(id) || id < 1 || !['complete', 'reject'].includes(decision)) return res.status(400).json({ error: 'Invalid Prime request decision.' });
  const stamp = nowIso();
  try {
    const result = db.transaction(() => {
      const request = db.prepare('SELECT * FROM prime_requests WHERE id = ?').get(id);
      if (!request) return { missing: true };
      if (request.status !== 'pending') return { alreadyResolved: true };
      if (decision === 'reject') {
        db.prepare("UPDATE prime_requests SET status = 'rejected', updated_at = ?, resolved_by = ?, resolution_note = 'Declined by administrator; reserved Coins refunded' WHERE id = ?").run(stamp, admin.id, id);
        db.prepare('UPDATE accounts SET isle_coins = isle_coins + ?, updated_at = ? WHERE id = ?').run(request.price, stamp, request.account_id);
        insertTransaction.run(request.account_id, request.price, 'prime_refund', 'Prime Grow refunded', `${request.dinosaur} · ${request.target_growth}% Prime · Request declined`, id, admin.id, stamp);
      } else {
        db.prepare("UPDATE prime_requests SET status = 'completed', updated_at = ?, resolved_by = ?, resolution_note = 'Marked delivered after manual in-game verification' WHERE id = ?").run(stamp, admin.id, id);
        insertTransaction.run(request.account_id, 0, 'prime_completed', 'Prime Grow delivered', `${request.dinosaur} · ${request.target_growth}% Prime · Admin verified in-game action`, id, admin.id, stamp);
      }
      return { ok: true };
    })();
    if (result.missing) return res.status(404).json({ error: 'Prime request not found.' });
    if (result.alreadyResolved) return res.status(409).json({ error: 'This Prime request has already been resolved.' });
    return res.json({ ok: true, requests: listAdminPrimeRequests.all() });
  } catch (error) {
    console.error('Prime decision failed:', error.message);
    return res.status(500).json({ error: 'Could not update the Prime request.' });
  }
});

app.post('/api/admin/coins/grant', (req, res) => {
  if (!requireSameOrigin(req, res)) return;
  const admin = requireAccount(req, res);
  if (!admin || !requireAdmin(admin, res)) return;
  const identifier = String(req.body?.playerIdentifier || '').trim();
  const amount = Number(req.body?.amount);
  const reason = String(req.body?.reason || 'admin');
  if (!/^\d{17,20}$/.test(identifier)) return res.status(400).json({ error: 'Enter the player SteamID64 or Discord user ID.' });
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000) return res.status(400).json({ error: 'Coin amount must be between 1 and 100,000.' });
  if (!['event', 'kill', 'admin'].includes(reason)) return res.status(400).json({ error: 'Invalid reward reason.' });
  const target = findAccountByIdentifier.get(identifier, identifier);
  if (!target) return res.status(404).json({ error: 'No DinoWorld account was found for that ID.' });
  const stamp = nowIso();
  db.transaction(() => {
    db.prepare('UPDATE accounts SET isle_coins = isle_coins + ?, updated_at = ? WHERE id = ?').run(amount, stamp, target.id);
    const label = reason === 'event' ? 'Event reward' : reason === 'kill' ? 'Kill reward' : 'Admin bonus';
    insertTransaction.run(target.id, amount, reason, label, `Granted by ${admin.discord_global_name || admin.discord_username || 'DinoWorld admin'}`, null, admin.id, stamp);
  })();
  return res.json({ ok: true, player: publicAccount(getAccount.get(target.id)), wallet: walletPayload(getAccount.get(target.id)) });
});

app.get('/api/leaderboard', (_req, res) => {
  const rows = db.prepare(`SELECT display_name, discord_global_name, discord_username, isle_coins
    FROM accounts ORDER BY isle_coins DESC, created_at ASC LIMIT 25`).all();
  return res.json({ leaderboard: rows.map((row, index) => ({
    rank: index + 1,
    name: row.discord_global_name || row.discord_username || row.display_name,
    isleCoins: row.isle_coins
  })) });
});

app.get('/auth/discord', async (req, res, next) => {
  try {
    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) return authError(res, 'Discord OAuth is not configured yet. Add DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to the server environment.', 503);
    const mode = req.query.mode === 'link' ? 'link' : 'login';
    if (mode === 'link' && !getCurrentAccount(req)) return authError(res, 'Sign in first, then link Discord from your profile.', 401);
    // PKCE binds the authorization code to this browser session and keeps
    // the verifier server-side. Discord recommends the authorization-code
    // flow with PKCE for production applications.
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const flow = await startFlow(req, 'discord', mode, null, { codeVerifier });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      response_type: 'code', client_id: DISCORD_CLIENT_ID,
      scope: 'identify', state: flow.state, redirect_uri: DISCORD_REDIRECT_URI,
      code_challenge: codeChallenge, code_challenge_method: 'S256'
    }).toString();
    res.redirect(url.toString());
  } catch (error) { next(error); }
});

app.get('/auth/discord/callback', async (req, res) => {
  try {
    if (req.query.iss !== 'https://discord.com') return authError(res, 'Unexpected identity provider response.', 400);
    const flow = consumeFlow(req, 'discord', String(req.query.state || ''));
    if (req.query.error) return authError(res, `Discord authorization was not completed (${String(req.query.error)}).`);
    const code = String(req.query.code || '');
    if (!code) return authError(res, 'Discord did not return an authorization code.');
    const body = new URLSearchParams({
      client_id: DISCORD_CLIENT_ID,
      client_secret: DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: DISCORD_REDIRECT_URI,
      code_verifier: flow.codeVerifier
    });
    const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.access_token) return authError(res, 'Discord could not verify this sign-in. Please try again.', 401);
    const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await userResponse.json().catch(() => ({}));
    if (!userResponse.ok || !/^\d{17,20}$/.test(String(profile.id || ''))) return authError(res, 'Could not retrieve your Discord identity.', 401);
    const result = attachDiscord(req, profile, flow.mode);
    if (result.linked) return res.redirect('/?linked=discord');
    await establishLogin(req, result.accountId);
    return res.redirect('/?login=discord');
  } catch (error) {
    console.error('Discord callback failed:', error.message);
    return authError(res, error.message || 'Discord sign-in failed.', 400);
  }
});

app.get('/auth/steam', async (req, res, next) => {
  try {
    const mode = req.query.mode === 'link' ? 'link' : 'login';
    if (mode === 'link' && !getCurrentAccount(req)) return authError(res, 'Sign in first, then link Steam from your profile.', 401);
    const returnTo = `${BASE_URL}/auth/steam/callback`;
    const flow = await startFlow(req, 'steam', mode, returnTo);
    const callbackWithState = `${returnTo}?state=${encodeURIComponent(flow.state)}`;
    req.session.authFlow.returnTo = callbackWithState;
    req.session.authFlow.realm = `${BASE_URL}/`;
    await saveSession(req);
    const params = new URLSearchParams({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'checkid_setup',
      'openid.return_to': callbackWithState,
      'openid.realm': `${BASE_URL}/`,
      'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
      'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select'
    });
    res.redirect(`${STEAM_OPENID_ENDPOINT}?${params.toString()}`);
  } catch (error) { next(error); }
});

app.get('/auth/steam/callback', async (req, res) => {
  try {
    const flow = req.session.authFlow;
    const receivedState = String(req.query.state || '');
    const consumed = consumeFlow(req, 'steam', receivedState);
    const fields = {};
    for (const [key, value] of Object.entries(req.query)) {
      if (key.startsWith('openid.') && typeof value === 'string') fields[key] = value;
    }
    if (fields['openid.mode'] !== 'id_res') return authError(res, 'Steam did not complete OpenID authentication.');
    if (fields['openid.ns'] !== 'http://specs.openid.net/auth/2.0') return authError(res, 'Unexpected Steam OpenID namespace.');
    if (fields['openid.op_endpoint'] !== STEAM_OPENID_ENDPOINT) return authError(res, 'Unexpected OpenID provider endpoint.');
    if (!fields['openid.return_to'] || fields['openid.return_to'] !== flow.returnTo) return authError(res, 'Steam returned to an unexpected callback URL.');
    const signedFields = new Set(String(fields['openid.signed'] || '').split(','));
    for (const required of ['op_endpoint', 'return_to', 'claimed_id', 'identity', 'response_nonce']) {
      if (!signedFields.has(required)) return authError(res, 'Steam response is missing a required signed field.');
    }
    const claimed = fields['openid.claimed_id'] || '';
    const identity = fields['openid.identity'] || '';
    if (claimed !== identity) return authError(res, 'Steam identity fields do not match.');
    const match = claimed.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);
    if (!match) return authError(res, 'Steam returned an invalid SteamID64.');

    const responseNonce = fields['openid.response_nonce'] || '';
    const nonceTime = responseNonce.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)/);
    if (!nonceTime) return authError(res, 'Steam returned an invalid OpenID nonce.');
    const nonceMs = Date.parse(nonceTime[1]);
    const now = Date.now();
    if (!Number.isFinite(nonceMs) || nonceMs > now + 60_000 || now - nonceMs > 10 * 60_000) return authError(res, 'Steam sign-in expired. Please try again.');

    const verifyParams = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) verifyParams.set(key, value);
    verifyParams.set('openid.mode', 'check_authentication');
    const verifyResponse = await fetch(STEAM_OPENID_ENDPOINT, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: verifyParams
    });
    const verifyText = await verifyResponse.text();
    if (!verifyResponse.ok || !/\bis_valid:true\b/i.test(verifyText)) return authError(res, 'Steam could not validate the OpenID signature.', 401);

    const nonceInsert = db.prepare('INSERT OR IGNORE INTO steam_openid_nonces (nonce, created_at) VALUES (?, ?)').run(responseNonce, now);
    if (nonceInsert.changes !== 1) return authError(res, 'This Steam sign-in response has already been used.', 401);
    db.prepare('DELETE FROM steam_openid_nonces WHERE created_at < ?').run(now - 24 * 60 * 60 * 1000);

    const result = attachSteam(req, match[1], consumed.mode);
    if (result.linked) return res.redirect('/?linked=steam');
    await establishLogin(req, result.accountId);
    return res.redirect('/?login=steam');
  } catch (error) {
    console.error('Steam callback failed:', error.message);
    return authError(res, error.message || 'Steam sign-in failed.', 400);
  }
});

app.post('/api/auth/logout', (req, res) => {
  const origin = req.get('origin');
  if (origin) {
    let originUrl;
    try { originUrl = new URL(origin); } catch { return res.status(403).json({ error: 'Invalid request origin.' }); }
    if (originUrl.origin !== BASE_URL) return res.status(403).json({ error: 'Invalid request origin.' });
  }
  req.session.destroy(error => {
    if (error) return res.status(500).json({ error: 'Could not end the session.' });
    res.clearCookie('dinoworld.sid', { httpOnly: true, secure: IS_PRODUCTION, sameSite: 'lax' });
    return res.json({ ok: true });
  });
});

app.use(express.static(WEB_DIR, {
  index: 'index.html',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
  }
}));
app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((error, _req, res, _next) => {
  console.error('Unhandled server error:', error);
  res.status(500).json({ error: 'An internal error occurred.' });
});

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  console.log(`DinoWorld portal listening on ${BASE_URL} (port ${PORT})`);
  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) console.warn('Discord OAuth is not configured. Add Discord credentials to .env.');
  if (!rconConfigured) console.warn('Evrima RCON is not configured. Live server endpoints will remain offline.');
  else if (!rconRemoteTransportAllowed) console.warn('Evrima RCON remote connection is blocked because the protocol is unencrypted. Configure a trusted private tunnel/loopback route.');
  else if (!isLoopbackRconHost) console.warn('WARNING: Evrima RCON remote plaintext transport explicitly enabled. Ensure source-IP restrictions or a private tunnel are in place.');
  if (!IS_PRODUCTION) console.warn('Development mode: do not use this deployment for a public community until HTTPS, secrets and hosting are configured.');
});

function shutdown() {
  try { rconClient?.close(); } catch {}
  db.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
