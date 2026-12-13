import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import SQLiteStoreFactory from 'connect-sqlite3';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const dbDir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dbDir, { recursive: true });
const db = new Database(path.join(dbDir, 'fabs.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
 CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, admin INTEGER DEFAULT 0, permissions TEXT DEFAULT '[]', active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS app_state(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
`);
const SQLiteStore = SQLiteStoreFactory(session);

/* ------------------------------------------------------------------
   Démarrage « zéro configuration » :
   - SESSION_SECRET : pris dans l'environnement si valide (>= 32 caractères),
     sinon réutilisé depuis data/instance.json, sinon généré et mémorisé.
   - Compte administrateur : créé automatiquement au premier démarrage
     (mot de passe aléatoire si ADMIN_PASSWORD est absent).
   L'application ne s'arrête donc JAMAIS pour cause de variable manquante.
------------------------------------------------------------------- */
const instanceFile = path.join(dbDir, 'instance.json');
function resolveSessionSecret() {
  const fromEnv = process.env.SESSION_SECRET;
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  try {
    const stored = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
    if (typeof stored.sessionSecret === 'string' && stored.sessionSecret.length >= 32) return stored.sessionSecret;
  } catch { /* premier démarrage : fichier absent ou illisible */ }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(instanceFile, JSON.stringify({ sessionSecret: generated, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  console.log('SESSION_SECRET absent ou trop court : une clé aléatoire a été générée et enregistrée dans ' + instanceFile);
  return generated;
}
const sessionSecret = resolveSessionSecret();

const appOrigin = process.env.APP_ORIGIN || '';
app.set('trust proxy', Number(process.env.TRUST_PROXY || 0));
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: process.env.JSON_LIMIT || '15mb' }));
app.use(session({
  store: new SQLiteStore({ db: 'sessions.sqlite', dir: dbDir }),
  secret: sessionSecret, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: 8 * 60 * 60 * 1000 }
}));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false });
const allowedModules = ['dashboard','proformas','arrivals','reports','containers','suppliers','settings','assistant'];

function generatePassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#%*?';
  const all = upper + lower + digits + special;
  const pick = set => set[crypto.randomInt(set.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(special)];
  for (let i = 0; i < 12; i++) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

async function seedAdmin() {
  const count = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (count > 0) return;
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  let password = process.env.ADMIN_PASSWORD || '';
  if (password && password.length < 12) console.warn('ADMIN_PASSWORD fourni mais inférieur à 12 caractères : compte créé malgré tout, pensez à le renforcer.');
  if (!password) password = generatePassword();
  const hash = await bcrypt.hash(password, 12);
  db.prepare('INSERT INTO users(username,password_hash,admin,permissions) VALUES(?,?,1,?)')
    .run(username, hash, JSON.stringify(allowedModules));
  const credFile = path.join(dbDir, 'admin-credentials.txt');
  fs.writeFileSync(credFile,
    'Compte administrateur FABS Import Manager\nIdentifiant : ' + username + '\nMot de passe : ' + password + '\nCréé le : ' + new Date().toISOString() + '\nNotez ces identifiants puis supprimez ce fichier.\n',
    { mode: 0o600 });
  console.log('Compte administrateur initial créé : ' + username);
  console.log('Mot de passe : ' + password);
  console.log('Identifiants également enregistrés dans : ' + credFile);
}
await seedAdmin();

function auth(req,res,next) {
  if (!req.session.userId) return res.status(401).json({error:'Authentification requise.'});
  const user = db.prepare('SELECT id,username,admin,permissions,active FROM users WHERE id=?').get(req.session.userId);
  if (!user || !user.active) { req.session.destroy(()=>{}); return res.status(401).json({error:'Session invalide.'}); }
  req.user = {...user, admin: !!user.admin, permissions: JSON.parse(user.permissions || '[]')};
  next();
}
function adminOnly(req,res,next) { if (!req.user?.admin) return res.status(403).json({error:'Accès administrateur requis.'}); next(); }
app.get('/api/health', (_req,res) => res.json({ok:true, uptime: Math.round(process.uptime())}));
app.get('/config.js', (_req,res) => {
  res.type('application/javascript').send(`window.FABS_CONFIG=${JSON.stringify({librechatUrl: process.env.LIBRECHAT_URL || ''})};`);
});
app.post('/api/login', loginLimiter, async (req,res) => {
  const {username,password} = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') return res.status(400).json({error:'Identifiants invalides.'});
  const user = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(username.trim());
  if (!user || !(await bcrypt.compare(password,user.password_hash))) return res.status(401).json({error:'Identifiant ou mot de passe incorrect.'});
  req.session.regenerate(err => {
    if (err) return res.status(500).json({error:'Impossible de créer la session.'});
    req.session.userId = user.id;
    req.session.save(e => e ? res.status(500).json({error:'Erreur de session.'}) : res.json({ok:true}));
  });
});
app.post('/api/logout', (req,res) => req.session.destroy(() => {res.clearCookie('connect.sid');res.json({ok:true});}));
app.get('/api/me', auth, (req,res) => res.json({user:{username:req.user.username,admin:req.user.admin,permissions:req.user.permissions}}));
app.get('/api/state', auth, (_req,res) => {
  const row = db.prepare('SELECT payload FROM app_state WHERE id=1').get();
  res.json(row ? JSON.parse(row.payload) : {proformas:[],suppliers:[],containers:[],algex:[]});
});
app.put('/api/state', auth, (req,res) => {
  if (!req.user.admin && !req.user.permissions.some(p => ['proformas','arrivals','containers','suppliers','settings'].includes(p)))
    return res.status(403).json({error:'Vous ne disposez pas des droits de modification.'});
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.proformas))
    return res.status(400).json({error:'Format de données invalide.'});
  db.prepare(`INSERT INTO app_state(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`)
    .run(JSON.stringify(payload));
  res.json({ok:true});
});
app.get('/api/users', auth, adminOnly, (_req,res) => {
  const users = db.prepare('SELECT id,username,admin,permissions,active,created_at FROM users ORDER BY id').all()
    .map(u => ({...u,admin:!!u.admin,active:!!u.active,permissions:JSON.parse(u.permissions||'[]')}));
  res.json({users});
});
app.post('/api/users', auth, adminOnly, async (req,res) => {
  const {username,password,permissions=[]} = req.body || {};
  if (typeof username !== 'string' || username.trim().length < 3 || username.length > 60)
    return res.status(400).json({error:'Identifiant : 3 à 60 caractères.'});
  if (typeof password !== 'string' || password.length < 10)
    return res.status(400).json({error:'Le mot de passe doit contenir au moins 10 caractères.'});
  if (!Array.isArray(permissions) || permissions.some(p => !allowedModules.includes(p)))
    return res.status(400).json({error:'Liste de permissions invalide.'});
  try {
    const hash = await bcrypt.hash(password,12);
    const result = db.prepare('INSERT INTO users(username,password_hash,permissions) VALUES(?,?,?)')
      .run(username.trim(),hash,JSON.stringify([...new Set(permissions)]));
    res.status(201).json({id:result.lastInsertRowid,ok:true});
  } catch { res.status(409).json({error:'Cet identifiant existe déjà.'}); }
});
app.delete('/api/users/:id', auth, adminOnly, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id === req.user.id) return res.status(400).json({error:'Action non autorisée.'});
  db.prepare('UPDATE users SET active=0 WHERE id=? AND admin=0').run(id);
  res.json({ok:true});
});
app.post('/api/n8n/:webhook', auth, async (req,res) => {
  const base = process.env.N8N_WEBHOOK_BASE_URL;
  if (!base) return res.status(503).json({error:'N8N_WEBHOOK_BASE_URL non configuré.'});
  const hook = String(req.params.webhook).replace(/[^a-zA-Z0-9_-]/g,'');
  if (!hook) return res.status(400).json({error:'Nom de webhook invalide.'});
  try {
    const headers = {'Content-Type':'application/json'};
    if (process.env.N8N_WEBHOOK_TOKEN) headers['X-FABS-TOKEN'] = process.env.N8N_WEBHOOK_TOKEN;
    const upstream = await fetch(`${base.replace(/\/$/,'')}/${encodeURIComponent(hook)}`, {
      method:'POST',headers,body:JSON.stringify({...req.body,fabsUser:req.user.username})
    });
    const body = await upstream.text();
    res.status(upstream.status).type(upstream.headers.get('content-type') || 'text/plain').send(body);
  } catch (e) { res.status(502).json({error:'Connexion à n8n impossible.'}); }
});
app.use(express.static(__dirname, { extensions:['html'] }));
app.get('*', (_req,res) => res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,'0.0.0.0',()=>console.log(`FABS Import Manager démarré sur le port ${PORT}`));
