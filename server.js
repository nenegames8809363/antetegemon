'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const helmet = require('helmet');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { Server } = require('socket.io');
const webPush = require('web-push');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const LOG_DIR = path.join(ROOT, 'logs');
const DB_FILE = path.join(DATA_DIR, 'database.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
const ADMIN_PASSWORD_FILE = path.join(DATA_DIR, 'admin-password.txt');
const LOG_FILE = path.join(LOG_DIR, 'antetegemon.log');
const MAX_UPLOAD = 20 * 1024 * 1024;

for (const dir of [DATA_DIR, UPLOAD_DIR, LOG_DIR]) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
}

if (!fs.existsSync(SECRET_FILE)) {
  fs.writeFileSync(SECRET_FILE, crypto.randomBytes(48), { mode: 0o600 });
}
try { fs.chmodSync(SECRET_FILE, 0o600); } catch {}
const SECRET = fs.readFileSync(SECRET_FILE);
const DB_KEY = crypto.createHash('sha256').update(SECRET).digest();
const DB_ENCRYPTED_PREFIX = 'ANTE-DB-ENC:v1:';
function decryptDatabaseText(value) {
  if (!value.startsWith(DB_ENCRYPTED_PREFIX)) return value;
  const parts = value.slice(DB_ENCRYPTED_PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Arquivo de banco criptografado inválido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', DB_KEY, Buffer.from(parts[0], 'hex'));
  decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
}
function encryptDatabaseText(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', DB_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return DB_ENCRYPTED_PREFIX + [iv.toString('hex'), cipher.getAuthTag().toString('hex'), encrypted.toString('base64')].join(':');
}

function encryptContentBuffer(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', DB_KEY, iv);
  const data = Buffer.concat([cipher.update(value), cipher.final()]);
  return { data, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
}
function decryptContentBuffer(value, ivHex, tagHex) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', DB_KEY, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(value), decipher.final()]);
}

let adminPassword;
if (!fs.existsSync(ADMIN_PASSWORD_FILE)) {
  adminPassword = crypto.randomBytes(27).toString('base64url');
  fs.writeFileSync(ADMIN_PASSWORD_FILE, adminPassword + '\n', { mode: 0o600 });
  try { fs.chmodSync(ADMIN_PASSWORD_FILE, 0o600); } catch {}
} else {
  adminPassword = fs.readFileSync(ADMIN_PASSWORD_FILE, 'utf8').trim();
}
if (adminPassword.length < 24) {
  throw new Error('A senha administrativa em data/admin-password.txt é inválida. Faça backup e gere uma nova senha forte.');
}

const PUSH_KEYS_FILE = path.join(DATA_DIR, 'vapid-keys.json');
let vapidKeys;
try {
  vapidKeys = JSON.parse(fs.readFileSync(PUSH_KEYS_FILE, 'utf8'));
} catch {
  vapidKeys = webPush.generateVAPIDKeys();
  fs.writeFileSync(PUSH_KEYS_FILE, JSON.stringify(vapidKeys), { mode: 0o600 });
}
try { fs.chmodSync(PUSH_KEYS_FILE, 0o600); } catch {}
webPush.setVapidDetails('mailto:antetegemon@localhost', vapidKeys.publicKey, vapidKeys.privateKey);

function writeLog(level, event, details = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(details)) {
    if (/password|token|cookie|secret|content|messageText/i.test(key)) continue;
    const text = String(value ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 180);
    safe[key] = text;
  }
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...safe });
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) {
      const previous = LOG_FILE + '.1';
      try { fs.rmSync(previous, { force: true }); } catch {}
      fs.renameSync(LOG_FILE, previous);
    }
    fs.appendFileSync(LOG_FILE, line + '\n', { mode: 0o600 });
  } catch (error) {
    console.error('Falha ao gravar log:', error.message);
  }
  console.log(`[${level}] ${event}`, safe);
}

const blankDb = { users: [], chats: [], messages: [] };
let db;
let migrateDatabaseEncryption = false;
try {
  const rawDatabase = fs.readFileSync(DB_FILE, 'utf8');
  migrateDatabaseEncryption = !rawDatabase.startsWith(DB_ENCRYPTED_PREFIX);
  db = JSON.parse(decryptDatabaseText(rawDatabase));
  if (!db || typeof db !== 'object') throw new Error('Formato inválido');
} catch (error) {
  if (fs.existsSync(DB_FILE)) {
    const backup = DB_FILE + '.corrupt-' + Date.now();
    try { fs.copyFileSync(DB_FILE, backup); } catch {}
    writeLog('ERROR', 'DATABASE_READ_FAILED', { error: error.message, backup: path.basename(backup) });
  }
  db = structuredClone(blankDb);
}
for (const key of Object.keys(blankDb)) if (!Array.isArray(db[key])) db[key] = [];
for (const user of db.users) if (typeof user.banned !== 'boolean') user.banned = false;
for (const message of db.messages) {
  if (!message.type) message.type = message.media?.kind || 'text';
  if (!Array.isArray(message.deliveredTo)) message.deliveredTo = [];
  if (!Array.isArray(message.readBy)) message.readBy = [];
  if (!Array.isArray(message.reactions)) message.reactions = [];
  for (const reaction of message.reactions) if (!Array.isArray(reaction.userIds)) reaction.userIds = [];
}

function saveDb() {
  const temporary = DB_FILE + '.tmp';
  fs.writeFileSync(temporary, encryptDatabaseText(JSON.stringify(db)), { mode: 0o600 });
  try { fs.chmodSync(temporary, 0o600); } catch {}
  fs.renameSync(temporary, DB_FILE);
  try { fs.chmodSync(DB_FILE, 0o600); } catch {}
}
function id() { return crypto.randomUUID(); }
function cleanUser(user) {
  if (!user) return null;
  return { id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt, bio: user.bio || '', accentColor: user.accentColor || '#8a6cf0', avatarUrl: user.avatarFilename ? `/avatar/${encodeURIComponent(user.avatarFilename)}?v=${user.profileUpdatedAt || 0}` : null };
}
function adminUser(user) {
  return { ...cleanUser(user), banned: Boolean(user.banned), bannedAt: user.bannedAt || null, bannedReason: user.bannedReason || '' };
}
function hashPassword(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key.toString('hex'))));
}
async function passwordMatches(password, user) {
  const candidate = Buffer.from(await hashPassword(password, user.salt), 'hex');
  const original = Buffer.from(user.passwordHash, 'hex');
  return candidate.length === original.length && crypto.timingSafeEqual(candidate, original);
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function issueUserCookie(req, res, user) {
  const token = jwt.sign({ sub: user.id, scope: 'user' }, SECRET, { expiresIn: '14d' });
  res.cookie('antetegemon_session', token, {
    httpOnly: true, sameSite: 'lax', secure: Boolean(req.secure),
    maxAge: 14 * 24 * 60 * 60 * 1000, path: '/'
  });
}
function issueAdminCookie(req, res) {
  const token = jwt.sign({ scope: 'admin' }, SECRET, { expiresIn: '8h' });
  res.cookie('antetegemon_admin', token, {
    httpOnly: true, sameSite: 'strict', secure: Boolean(req.secure),
    maxAge: 8 * 60 * 60 * 1000, path: '/'
  });
}
function getUserFromToken(token) {
  try {
    const payload = jwt.verify(token, SECRET);
    const user = db.users.find(item => item.id === payload.sub) || null;
    return user && !user.banned ? user : null;
  } catch { return null; }
}
function auth(req, res, next) {
  const user = getUserFromToken(req.cookies.antetegemon_session || '');
  if (!user) return res.status(401).json({ error: 'Sessão inválida ou conta suspensa. Entre novamente.' });
  req.user = user;
  next();
}
function adminAuth(req, res, next) {
  try {
    const payload = jwt.verify(req.cookies.antetegemon_admin || '', SECRET);
    if (payload.scope === 'admin') { req.isAdmin = true; return next(); }
  } catch {}
  const headerPassword = req.get('x-admin-password');
  if (headerPassword && safeEqual(headerPassword, adminPassword)) {
    req.isAdmin = true;
    return next();
  }
  return res.status(401).json({ error: 'Acesso administrativo não autorizado.' });
}
function chatForUser(chatId, userId) {
  return db.chats.find(chat => chat.id === chatId && chat.members.includes(userId));
}
function messagePreview(message) {
  if (!message) return 'Comece uma conversa';
  if (message.text) return message.text;
  if (message.media?.kind === 'image') return '📷 Foto';
  if (message.media?.kind === 'audio') return '🎙️ Áudio';
  return 'Mensagem';
}
function chatSummary(chat, userId) {
  const last = db.messages.filter(message => message.chatId === chat.id).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
  const members = chat.members.map(uid => cleanUser(db.users.find(user => user.id === uid))).filter(Boolean);
  const other = members.find(member => member.id !== userId);
  return {
    id: chat.id,
    type: chat.type,
    title: chat.type === 'group' ? chat.title : (other?.displayName || other?.username || 'Conversa'),
    members,
    lastMessage: last ? { text: messagePreview(last), createdAt: last.createdAt, senderId: last.senderId, type: last.type || 'text', editedAt: last.editedAt || null } : null
  };
}
function serializeMessage(message, viewerId = '') {
  return {
    id: message.id,
    chatId: message.chatId,
    senderId: message.senderId,
    sender: cleanUser(db.users.find(user => user.id === message.senderId)),
    text: message.text || '',
    type: message.type || message.media?.kind || 'text',
    media: message.media ? {
      kind: message.media.kind,
      filename: message.media.filename,
      mimeType: message.media.mimeType,
      size: message.media.size,
      originalName: message.media.originalName
    } : null,
    createdAt: message.createdAt,
    editedAt: message.editedAt || null,
    replyTo: message.replyToId ? (() => {
      const original = db.messages.find(item => item.id === message.replyToId);
      return original ? { id: original.id, senderName: cleanUser(db.users.find(user => user.id === original.senderId))?.displayName || 'Mensagem', text: String(original.text || (original.media?.kind === 'image' ? '📷 Foto' : original.media?.kind === 'audio' ? '🎙️ Áudio' : '')).slice(0, 180) } : null;
    })() : null,
    reactions: (message.reactions || []).map(item => ({ emoji: item.emoji, count: item.userIds.length, mine: item.userIds.includes(viewerId), userIds: item.userIds })),
    deliveredTo: message.deliveredTo || [],
    readBy: message.readBy || []
  };
}
function deleteMediaFile(message) {
  const filename = message?.media?.filename;
  if (!filename || path.basename(filename) !== filename) return;
  try { fs.rmSync(path.join(UPLOAD_DIR, filename), { force: true }); } catch {}
}
const onlineUsers = new Map();
function markDeliveredIfOnline(message, chat) {
  for (const memberId of chat.members) {
    if (memberId !== message.senderId && (onlineUsers.get(memberId) || 0) > 0 && !message.deliveredTo.includes(memberId)) message.deliveredTo.push(memberId);
  }
}
function emitMessageStatus(message) {
  const payload = { messageId: message.id, chatId: message.chatId, deliveredTo: message.deliveredTo || [], readBy: message.readBy || [] };
  const chat = db.chats.find(item => item.id === message.chatId);
  if (chat) for (const member of chat.members) io.to(member).emit('message:status', payload);
}
function emitChatUpdated(chat) {
  for (const member of chat.members) io.to(member).emit('chat:updated', { chatId: chat.id });
}
function removeMessage(message) {
  deleteMediaFile(message);
  db.messages = db.messages.filter(item => item.id !== message.id);
}

const app = express();
const server = http.createServer(app);
app.set('trust proxy', 'loopback');
const io = new Server(server, {
  cors: { origin: false },
  maxHttpBufferSize: 2 * 1024 * 1024
});
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use(express.static(path.join(ROOT, 'public'), { fallthrough: true, etag: true, maxAge: '1h' }));

const authAttempts = new Map();
function authRateLimit(req, res, next) {
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  const record = authAttempts.get(key) || { count: 0, resetAt: now + 5 * 60 * 1000 };
  if (now > record.resetAt) { record.count = 0; record.resetAt = now + 5 * 60 * 1000; }
  record.count++;
  authAttempts.set(key, record);
  if (record.count > 20) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  next();
}

app.get('/api/health', (_req, res) => res.json({ name: 'antetegemon', version: '4.0.0', status: 'online', time: Date.now() }));

app.post('/api/register', authRateLimit, async (req, res) => {
  try {
    let { username, displayName, password } = req.body || {};
    username = String(username || '').trim().toLowerCase();
    displayName = String(displayName || username).trim().slice(0, 32);
    password = String(password || '');
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'Usuário: 3–20 caracteres, letras, números ou _.' });
    if (password.length < 8 || password.length > 100) return res.status(400).json({ error: 'A senha precisa ter entre 8 e 100 caracteres.' });
    if (db.users.some(user => user.username === username)) return res.status(409).json({ error: 'Esse nome de usuário já existe.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: id(), username, displayName: displayName || username, salt,
      passwordHash: await hashPassword(password, salt), createdAt: Date.now(), banned: false
    };
    db.users.push(user);
    saveDb();
    issueUserCookie(req, res, user);
    writeLog('INFO', 'USER_REGISTERED', { user: username, userId: user.id });
    res.json({ user: cleanUser(user) });
  } catch (error) {
    writeLog('ERROR', 'REGISTER_FAILED', { error: error.message });
    res.status(500).json({ error: 'Não foi possível criar a conta.' });
  }
});

app.post('/api/login', authRateLimit, async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = db.users.find(item => item.username === username);
  if (!user || user.banned || !(await passwordMatches(password, user).catch(() => false))) {
    writeLog('WARN', 'USER_LOGIN_FAILED', { username });
    return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  }
  issueUserCookie(req, res, user);
  writeLog('INFO', 'USER_LOGIN', { user: username, userId: user.id });
  res.json({ user: cleanUser(user) });
});
app.post('/api/logout', (req, res) => {
  if (req.cookies.antetegemon_session) {
    const user = getUserFromToken(req.cookies.antetegemon_session);
    if (user) writeLog('INFO', 'USER_LOGOUT', { user: user.username, userId: user.id });
  }
  res.clearCookie('antetegemon_session', { path: '/' });
  res.json({ ok: true });
});
app.get('/api/me', auth, (req, res) => res.json({ user: cleanUser(req.user) }));

app.get('/api/rtc-config', auth, (_req, res) => {
  const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const turnUrl = process.env.TURN_URL || '';
  if (turnUrl) iceServers.push({ urls: turnUrl.split(',').map(value => value.trim()).filter(Boolean), username: process.env.TURN_USERNAME || '', credential: process.env.TURN_CREDENTIAL || '' });
  res.json({ iceServers });
});

app.get('/api/push/vapid-key', auth, (_req, res) => res.json({ publicKey: vapidKeys.publicKey }));
app.post('/api/push/subscribe', auth, (req, res) => {
  const subscription = req.body?.subscription;
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return res.status(400).json({ error: 'Inscrição de notificação inválida.' });
  if (String(subscription.endpoint).length > 3000) return res.status(400).json({ error: 'Endpoint muito longo.' });
  let pushHost = '';
  try {
    const endpoint = new URL(subscription.endpoint);
    pushHost = endpoint.hostname.toLowerCase();
    const supportedPushHost = pushHost === 'fcm.googleapis.com' || pushHost.endsWith('.push.services.mozilla.com') || pushHost === 'web.push.apple.com' || pushHost.endsWith('.notify.windows.com');
    if (endpoint.protocol !== 'https:' || !supportedPushHost || endpoint.username || endpoint.password) throw new Error('invalid endpoint');
  } catch {
    return res.status(400).json({ error: 'Provedor de notificações não reconhecido.' });
  }
  req.user.pushSubscriptions = Array.isArray(req.user.pushSubscriptions) ? req.user.pushSubscriptions : [];
  req.user.pushSubscriptions = req.user.pushSubscriptions.filter(item => item.endpoint !== subscription.endpoint);
  req.user.pushSubscriptions.push(subscription);
  req.user.pushSubscriptions = req.user.pushSubscriptions.slice(-8);
  saveDb();
  res.json({ ok: true });
});

async function notifyUser(userId, title, body, url = '/') {
  const user = db.users.find(item => item.id === userId);
  if (!user?.pushSubscriptions?.length) return;
  const payload = JSON.stringify({ title: String(title).slice(0, 80), body: String(body).slice(0, 160), url });
  const kept = [];
  for (const subscription of user.pushSubscriptions) {
    try { await webPush.sendNotification(subscription, payload, { TTL: 60 * 60 }); kept.push(subscription); }
    catch (error) { if (error.statusCode !== 404 && error.statusCode !== 410) kept.push(subscription); }
  }
  user.pushSubscriptions = kept;
  saveDb();
}

app.patch('/api/profile', auth, (req, res) => {
  const displayName = String(req.body?.displayName ?? req.user.displayName).trim().slice(0, 32);
  const bio = String(req.body?.bio ?? req.user.bio ?? '').trim().slice(0, 120);
  const accentColor = String(req.body?.accentColor ?? req.user.accentColor ?? '#8a6cf0');
  if (!displayName) return res.status(400).json({ error: 'O nome de exibição não pode ficar vazio.' });
  if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) return res.status(400).json({ error: 'Cor de destaque inválida.' });
  req.user.displayName = displayName;
  req.user.bio = bio;
  req.user.accentColor = accentColor;
  req.user.profileUpdatedAt = Date.now();
  saveDb();
  const user = cleanUser(req.user);
  for (const member of db.chats.filter(chat => chat.members.includes(req.user.id)).flatMap(chat => chat.members)) io.to(member).emit('profile:updated', user);
  res.json({ user });
});

const avatarStorage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, UPLOAD_DIR),
  filename: (_req, file, callback) => {
    const ext = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' })[String(file.mimetype).split(';')[0].toLowerCase()] || '.img';
    callback(null, 'avatar-' + crypto.randomUUID() + ext);
  }
});
const avatarUpload = multer({ storage: avatarStorage, limits: { fileSize: 5 * 1024 * 1024, files: 1 }, fileFilter: (_req, file, callback) => {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(String(file.mimetype).split(';')[0].toLowerCase())) return callback(new Error('Use JPG, PNG, WEBP ou GIF.'));
  callback(null, true);
} });
app.post('/api/profile/avatar', auth, (req, res) => {
  avatarUpload.single('avatar')(req, res, error => {
    if (error) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 415).json({ error: error.message || 'Não foi possível enviar a foto.' });
    if (!req.file) return res.status(400).json({ error: 'Selecione uma imagem.' });
    const previous = req.user.avatarFilename;
    try {
      const encrypted = encryptContentBuffer(fs.readFileSync(req.file.path));
      fs.writeFileSync(req.file.path, encrypted.data, { mode: 0o600 });
      req.user.avatarEncrypted = true;
      req.user.avatarIv = encrypted.iv;
      req.user.avatarTag = encrypted.tag;
      req.user.avatarMime = String(req.file.mimetype || 'image/jpeg').split(';')[0];
    } catch (error) {
      try { fs.rmSync(req.file.path, { force: true }); } catch {}
      return res.status(500).json({ error: 'Não foi possível criptografar a foto de perfil.' });
    }
    req.user.avatarFilename = req.file.filename;
    req.user.profileUpdatedAt = Date.now();
    try { fs.chmodSync(req.file.path, 0o600); } catch {}
    saveDb();
    if (previous && previous !== req.user.avatarFilename && /^avatar-[a-f0-9-]+\./.test(previous)) { try { fs.rmSync(path.join(UPLOAD_DIR, previous), { force: true }); } catch {} }
    const user = cleanUser(req.user);
    for (const member of db.chats.filter(chat => chat.members.includes(req.user.id)).flatMap(chat => chat.members)) io.to(member).emit('profile:updated', user);
    res.json({ user });
  });
});
app.get('/avatar/:filename', auth, (req, res) => {
  const filename = path.basename(req.params.filename);
  const owner = db.users.find(user => user.avatarFilename === filename);
  const file = path.join(UPLOAD_DIR, filename);
  if (!owner || !fs.existsSync(file) || !filename.startsWith('avatar-')) return res.sendStatus(404);
  try {
    const stored = fs.readFileSync(file);
    const image = owner.avatarEncrypted ? decryptContentBuffer(stored, owner.avatarIv, owner.avatarTag) : stored;
    res.set({ 'Content-Type': owner.avatarMime || 'image/jpeg', 'Content-Length': String(image.length), 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    res.end(image);
  } catch {
    res.sendStatus(404);
  }
});

app.get('/api/search', auth, (req, res) => {
  const query = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  if (query.length < 2) return res.json({ chats: [], messages: [] });
  const allowed = db.chats.filter(chat => chat.members.includes(req.user.id));
  const chatMatches = allowed.map(chat => chatSummary(chat, req.user.id)).filter(chat => chat.title.toLowerCase().includes(query));
  const ids = new Set(allowed.map(chat => chat.id));
  const messageMatches = db.messages.filter(message => ids.has(message.chatId) && (String(message.text || '').toLowerCase().includes(query)))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 60)
    .map(message => ({ ...serializeMessage(message, req.user.id), chatTitle: chatSummary(allowed.find(chat => chat.id === message.chatId), req.user.id).title }));
  res.json({ chats: chatMatches, messages: messageMatches });
});

app.get('/api/users', auth, (req, res) => {
  const query = String(req.query.q || '').trim().toLowerCase();
  if (query.length < 2) return res.json({ users: [] });
  res.json({ users: db.users.filter(user => !user.banned && user.id !== req.user.id && (user.username.includes(query) || user.displayName.toLowerCase().includes(query))).slice(0, 20).map(cleanUser) });
});

app.get('/api/chats', auth, (req, res) => {
  const chats = db.chats.filter(chat => chat.members.includes(req.user.id))
    .map(chat => chatSummary(chat, req.user.id))
    .sort((a, b) => (b.lastMessage?.createdAt || 0) - (a.lastMessage?.createdAt || 0));
  res.json({ chats });
});

app.post('/api/chats/direct', auth, (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const target = db.users.find(user => user.username === username && !user.banned);
  if (!target || target.id === req.user.id) return res.status(404).json({ error: 'Usuário não encontrado.' });
  let chat = db.chats.find(item => item.type === 'direct' && item.members.length === 2 && item.members.includes(req.user.id) && item.members.includes(target.id));
  if (!chat) {
    chat = { id: id(), type: 'direct', members: [req.user.id, target.id], createdAt: Date.now() };
    db.chats.push(chat);
    saveDb();
    writeLog('INFO', 'DIRECT_CHAT_CREATED', { chatId: chat.id, by: req.user.username, with: target.username });
  }
  res.json({ chat: chatSummary(chat, req.user.id) });
});

app.post('/api/chats/group', auth, (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 48);
  const usernames = Array.isArray(req.body?.usernames) ? req.body.usernames : [];
  if (title.length < 2) return res.status(400).json({ error: 'Dê um nome ao grupo.' });
  const found = usernames.map(value => db.users.find(user => user.username === String(value).toLowerCase() && !user.banned)).filter(Boolean);
  const members = [...new Set([req.user.id, ...found.map(user => user.id)])];
  if (members.length < 2) return res.status(400).json({ error: 'Adicione pelo menos outra pessoa pelo nome de usuário.' });
  if (members.length > 100) return res.status(400).json({ error: 'O grupo pode ter no máximo 100 participantes.' });
  const chat = { id: id(), type: 'group', title, members, createdAt: Date.now() };
  db.chats.push(chat);
  saveDb();
  writeLog('INFO', 'GROUP_CREATED', { chatId: chat.id, title, by: req.user.username, members: members.length });
  res.json({ chat: chatSummary(chat, req.user.id) });
});

app.get('/api/chats/:id/messages', auth, (req, res) => {
  const chat = chatForUser(req.params.id, req.user.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const messages = db.messages.filter(message => message.chatId === chat.id)
    .sort((a, b) => a.createdAt - b.createdAt).slice(-300).map(message => serializeMessage(message, req.user.id));
  res.json({ messages });
});

function createTextMessage(chat, user, text, replyToId = null) {
  const reply = replyToId ? db.messages.find(item => item.id === replyToId && item.chatId === chat.id) : null;
  if (replyToId && !reply) throw new Error('A mensagem respondida não existe nesta conversa.');
  const message = { id: id(), chatId: chat.id, senderId: user.id, text, type: 'text', createdAt: Date.now(), replyToId: reply?.id || null, deliveredTo: [], readBy: [], reactions: [] };
  markDeliveredIfOnline(message, chat);
  db.messages.push(message);
  saveDb();
  const outgoing = serializeMessage(message);
  for (const member of chat.members) io.to(member).emit('message:new', outgoing);
  emitMessageStatus(message);
  emitChatUpdated(chat);
  for (const member of chat.members) if (member !== user.id) notifyUser(member, user.displayName || user.username, text || 'Nova mensagem', '/');
  writeLog('INFO', 'MESSAGE_CREATED', { messageId: message.id, chatId: chat.id, sender: user.username, type: 'text', chars: text.length });
  return outgoing;
}
app.post('/api/chats/:id/messages', auth, (req, res) => {
  const chat = chatForUser(req.params.id, req.user.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const text = String(req.body?.text || '').trim();
  if (!text || text.length > 4000) return res.status(400).json({ error: 'A mensagem deve ter entre 1 e 4000 caracteres.' });
  try { res.json({ message: createTextMessage(chat, req.user, text, req.body?.replyToId || null) }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.post('/api/chats/:id/read', auth, (req, res) => {
  const chat = chatForUser(req.params.id, req.user.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  let changed = false;
  for (const message of db.messages) {
    if (message.chatId !== chat.id || message.senderId === req.user.id) continue;
    message.deliveredTo = Array.isArray(message.deliveredTo) ? message.deliveredTo : [];
    message.readBy = Array.isArray(message.readBy) ? message.readBy : [];
    if (!message.deliveredTo.includes(req.user.id)) { message.deliveredTo.push(req.user.id); changed = true; }
    if (!message.readBy.includes(req.user.id)) { message.readBy.push(req.user.id); changed = true; }
    emitMessageStatus(message);
  }
  if (changed) saveDb();
  res.json({ ok: true });
});

app.patch('/api/messages/:id', auth, (req, res) => {
  const message = db.messages.find(item => item.id === req.params.id);
  if (!message || message.senderId !== req.user.id || !chatForUser(message.chatId, req.user.id)) return res.status(404).json({ error: 'Mensagem não encontrada ou não pertence a você.' });
  const text = String(req.body?.text || '').trim();
  if (!text || text.length > 4000 || message.media) return res.status(400).json({ error: 'Só é possível editar mensagens de texto com até 4000 caracteres.' });
  message.text = text;
  message.editedAt = Date.now();
  saveDb();
  const outgoing = serializeMessage(message);
  const chat = db.chats.find(item => item.id === message.chatId);
  for (const member of chat.members) io.to(member).emit('message:updated', outgoing);
  emitChatUpdated(chat);
  res.json({ message: outgoing });
});

app.delete('/api/messages/:id', auth, (req, res) => {
  const message = db.messages.find(item => item.id === req.params.id);
  if (!message || message.senderId !== req.user.id || !chatForUser(message.chatId, req.user.id)) return res.status(404).json({ error: 'Mensagem não encontrada ou não pertence a você.' });
  const chat = db.chats.find(item => item.id === message.chatId);
  removeMessage(message);
  saveDb();
  for (const member of chat.members) io.to(member).emit('message:deleted', { messageId: message.id, chatId: chat.id, by: req.user.id });
  emitChatUpdated(chat);
  res.json({ ok: true });
});

app.post('/api/messages/:id/reactions', auth, (req, res) => {
  const message = db.messages.find(item => item.id === req.params.id);
  if (!message || !chatForUser(message.chatId, req.user.id)) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  const emoji = String(req.body?.emoji || '').trim();
  if (!emoji || emoji.length > 12) return res.status(400).json({ error: 'Emoji inválido.' });
  message.reactions = Array.isArray(message.reactions) ? message.reactions : [];
  let reaction = message.reactions.find(item => item.emoji === emoji);
  if (!reaction) { reaction = { emoji, userIds: [] }; message.reactions.push(reaction); }
  if (reaction.userIds.includes(req.user.id)) reaction.userIds = reaction.userIds.filter(uid => uid !== req.user.id);
  else reaction.userIds.push(req.user.id);
  message.reactions = message.reactions.filter(item => item.userIds.length > 0);
  saveDb();
  const payload = serializeMessage(message);
  const chat = db.chats.find(item => item.id === message.chatId);
  for (const member of chat.members) io.to(member).emit('message:updated', payload);
  res.json({ message: payload });
});

const mimeExtensions = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/avif': '.avif', 'image/heic': '.heic', 'image/heif': '.heif',
  'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/aac': '.aac', 'audio/3gpp': '.3gp',
  'audio/x-m4a': '.m4a', 'audio/flac': '.flac', 'audio/x-flac': '.flac', 'audio/opus': '.opus', 'audio/amr': '.amr'
};
const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, UPLOAD_DIR),
  filename: (_req, file, callback) => {
    const mime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    callback(null, crypto.randomUUID() + (mimeExtensions[mime] || '.bin'));
  }
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD, files: 1 },
  fileFilter: (_req, file, callback) => {
    const mime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (!mimeExtensions[mime]) return callback(new Error('Tipo de arquivo não permitido. Envie somente imagem ou áudio compatível.'));
    callback(null, true);
  }
});

app.post('/api/chats/:id/upload', auth, (req, res) => {
  const chat = chatForUser(req.params.id, req.user.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  upload.single('file')(req, res, error => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'O arquivo ultrapassa o limite de 20 MB.' });
      }
      writeLog('WARN', 'MEDIA_UPLOAD_REJECTED', { user: req.user.username, reason: error.message });
      return res.status(415).json({ error: error.message || 'Não foi possível receber esse arquivo.' });
    }
    if (!req.file) return res.status(400).json({ error: 'Selecione uma imagem ou áudio.' });
    try { fs.chmodSync(req.file.path, 0o600); } catch {}
    const mime = String(req.file.mimetype || '').split(';')[0].trim().toLowerCase();
    const kind = mime.startsWith('image/') ? 'image' : 'audio';
    let encryptedMedia;
    try {
      encryptedMedia = encryptContentBuffer(fs.readFileSync(req.file.path));
      fs.writeFileSync(req.file.path, encryptedMedia.data, { mode: 0o600 });
    } catch (error) {
      try { fs.rmSync(req.file.path, { force: true }); } catch {}
      writeLog('ERROR', 'MEDIA_ENCRYPTION_FAILED', { error: error.message });
      return res.status(500).json({ error: 'Não foi possível criptografar o arquivo.' });
    }
    const caption = String(req.body?.caption || '').trim().slice(0, 500);
    const originalName = path.basename(String(req.file.originalname || (kind === 'image' ? 'imagem' : 'audio'))).replace(/[\r\n\0]/g, '').slice(0, 100);
    const message = {
      id: id(), chatId: chat.id, senderId: req.user.id, text: caption, type: kind,
      media: { kind, filename: req.file.filename, mimeType: mime, size: req.file.size, originalName, encryptedAtRest: true, iv: encryptedMedia.iv, tag: encryptedMedia.tag },
      createdAt: Date.now(), replyToId: req.body?.replyToId || null, deliveredTo: [], readBy: [], reactions: []
    };
    if (message.replyToId && !db.messages.some(item => item.id === message.replyToId && item.chatId === chat.id)) {
      try { fs.rmSync(req.file.path, { force: true }); } catch {}
      return res.status(400).json({ error: 'A mensagem respondida não existe nesta conversa.' });
    }
    markDeliveredIfOnline(message, chat);
    db.messages.push(message);
    try { saveDb(); }
    catch (saveError) {
      try { fs.rmSync(req.file.path, { force: true }); } catch {}
      writeLog('ERROR', 'MEDIA_DATABASE_SAVE_FAILED', { error: saveError.message });
      return res.status(500).json({ error: 'O arquivo chegou, mas não foi possível salvar a mensagem.' });
    }
    const outgoing = serializeMessage(message);
    for (const member of chat.members) io.to(member).emit('message:new', outgoing);
    emitMessageStatus(message);
    for (const member of chat.members) if (member !== req.user.id) notifyUser(member, req.user.displayName || req.user.username, kind === 'image' ? 'Enviou uma foto' : 'Enviou um áudio', '/');
    emitChatUpdated(chat);
    writeLog('INFO', 'MEDIA_MESSAGE_CREATED', { messageId: message.id, chatId: chat.id, sender: req.user.username, type: kind, bytes: req.file.size, filename: req.file.filename });
    res.json({ message: outgoing });
  });
});

app.get('/media/:filename', auth, (req, res) => {
  const filename = path.basename(req.params.filename);
  if (filename !== req.params.filename) return res.sendStatus(404);
  const message = db.messages.find(item => item.media?.filename === filename);
  if (!message || !chatForUser(message.chatId, req.user.id)) return res.sendStatus(404);
  const file = path.join(UPLOAD_DIR, filename);
  if (!fs.existsSync(file)) return res.sendStatus(404);
  try {
    const stored = fs.readFileSync(file);
    const media = message.media.encryptedAtRest ? decryptContentBuffer(stored, message.media.iv, message.media.tag) : stored;
    res.set({
      'Content-Type': message.media.mimeType,
      'Content-Length': String(media.length),
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(media);
  } catch {
    res.status(500).json({ error: 'Não foi possível descriptografar a mídia. Verifique data/secret.key.' });
  }
});

app.post('/api/admin/login', authRateLimit, (req, res) => {
  if (!safeEqual(String(req.body?.password || ''), adminPassword)) {
    writeLog('WARN', 'ADMIN_LOGIN_FAILED', {});
    return res.status(401).json({ error: 'Senha administrativa incorreta.' });
  }
  issueAdminCookie(req, res);
  writeLog('INFO', 'ADMIN_LOGIN', {});
  res.json({ ok: true });
});
app.post('/api/admin/logout', (_req, res) => {
  res.clearCookie('antetegemon_admin', { path: '/' });
  res.json({ ok: true });
});
app.get('/api/admin/me', adminAuth, (_req, res) => res.json({ ok: true, role: 'admin' }));
app.get('/api/admin/stats', adminAuth, (_req, res) => {
  const media = db.messages.filter(message => message.media);
  res.json({
    stats: {
      users: db.users.length,
      banned: db.users.filter(user => user.banned).length,
      chats: db.chats.length,
      messages: db.messages.length,
      images: media.filter(message => message.media.kind === 'image').length,
      audios: media.filter(message => message.media.kind === 'audio').length,
      uptimeSeconds: Math.floor(process.uptime())
    }
  });
});
app.get('/api/admin/users', adminAuth, (_req, res) => {
  res.json({ users: db.users.slice().sort((a, b) => b.createdAt - a.createdAt).map(adminUser) });
});
app.get('/api/admin/chats', adminAuth, (_req, res) => {
  const chats = db.chats.map(chat => {
    const messages = db.messages.filter(message => message.chatId === chat.id);
    const last = messages.sort((a, b) => b.createdAt - a.createdAt)[0];
    return {
      id: chat.id, type: chat.type, title: chat.title || 'Conversa privada',
      memberCount: chat.members.length,
      members: chat.members.map(uid => db.users.find(user => user.id === uid)?.username || '(conta removida)'),
      messageCount: messages.length, lastMessageAt: last?.createdAt || chat.createdAt
    };
  }).sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  res.json({ chats });
});
app.get('/api/admin/chats/:id/messages', adminAuth, (req, res) => {
  const chat = db.chats.find(item => item.id === req.params.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const messages = db.messages.filter(item => item.chatId === chat.id)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(message => ({
      id: message.id,
      sender: db.users.find(user => user.id === message.senderId)?.username || '(conta removida)',
      type: message.type || message.media?.kind || 'text',
      preview: message.text || (message.media?.kind === 'image' ? '[foto]' : message.media?.kind === 'audio' ? '[áudio]' : ''),
      createdAt: message.createdAt
    }));
  res.json({ messages });
});

app.get('/api/admin/logs', adminAuth, (req, res) => {
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));
  let lines = [];
  try { lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean).slice(-limit); } catch {}
  res.json({ lines });
});

app.post('/api/admin/users/:id/ban', adminAuth, (req, res) => {
  const user = db.users.find(item => item.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'Conta não encontrada.' });
  user.banned = true;
  user.bannedAt = Date.now();
  user.bannedReason = String(req.body?.reason || 'Banido pela administração').trim().slice(0, 180);
  saveDb();
  io.in(user.id).disconnectSockets(true);
  writeLog('WARN', 'ADMIN_USER_BANNED', { user: user.username, userId: user.id, reason: user.bannedReason });
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/unban', adminAuth, (req, res) => {
  const user = db.users.find(item => item.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'Conta não encontrada.' });
  user.banned = false;
  delete user.bannedAt;
  delete user.bannedReason;
  saveDb();
  writeLog('INFO', 'ADMIN_USER_UNBANNED', { user: user.username, userId: user.id });
  res.json({ ok: true });
});
app.delete('/api/admin/users/:id', adminAuth, (req, res) => {
  const user = db.users.find(item => item.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'Conta não encontrada.' });
  io.in(user.id).disconnectSockets(true);
  for (const message of db.messages.filter(item => item.senderId === user.id)) removeMessage(message);
  db.chats = db.chats.filter(chat => {
    if (!chat.members.includes(user.id)) return true;
    chat.members = chat.members.filter(uid => uid !== user.id);
    if (chat.members.length < 2) {
      for (const message of db.messages.filter(item => item.chatId === chat.id)) removeMessage(message);
      return false;
    }
    emitChatUpdated(chat);
    return true;
  });
  db.users = db.users.filter(item => item.id !== user.id);
  saveDb();
  writeLog('WARN', 'ADMIN_USER_DELETED', { username: user.username, userId: user.id });
  res.json({ ok: true });
});
app.delete('/api/admin/messages/:id', adminAuth, (req, res) => {
  const message = db.messages.find(item => item.id === req.params.id);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  const chat = db.chats.find(item => item.id === message.chatId);
  removeMessage(message);
  saveDb();
  if (chat) {
    for (const member of chat.members) io.to(member).emit('message:deleted', { messageId: message.id, chatId: chat.id });
    emitChatUpdated(chat);
  }
  writeLog('WARN', 'ADMIN_MESSAGE_DELETED', { messageId: message.id, chatId: message.chatId });
  res.json({ ok: true });
});
app.delete('/api/admin/chats/:id/messages', adminAuth, (req, res) => {
  const chat = db.chats.find(item => item.id === req.params.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const messages = db.messages.filter(item => item.chatId === chat.id);
  messages.forEach(removeMessage);
  saveDb();
  for (const member of chat.members) io.to(member).emit('chat:cleared', { chatId: chat.id });
  emitChatUpdated(chat);
  writeLog('WARN', 'ADMIN_CHAT_CLEARED', { chatId: chat.id, deletedMessages: messages.length });
  res.json({ ok: true, deleted: messages.length });
});
app.delete('/api/admin/chats/:id', adminAuth, (req, res) => {
  const chat = db.chats.find(item => item.id === req.params.id);
  if (!chat) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const messages = db.messages.filter(item => item.chatId === chat.id);
  messages.forEach(removeMessage);
  db.chats = db.chats.filter(item => item.id !== chat.id);
  saveDb();
  for (const member of chat.members) io.to(member).emit('chat:deleted', { chatId: chat.id });
  writeLog('WARN', 'ADMIN_CHAT_DELETED', { chatId: chat.id, deletedMessages: messages.length });
  res.json({ ok: true });
});

io.use((socket, next) => {
  const rawCookie = socket.handshake.headers.cookie || '';
  const token = rawCookie.split(';').map(part => part.trim()).find(part => part.startsWith('antetegemon_session='))?.slice('antetegemon_session='.length);
  const user = getUserFromToken(decodeURIComponent(token || ''));
  if (!user) return next(new Error('unauthorized'));
  socket.user = user;
  next();
});
io.on('connection', socket => {
  const userId = socket.user.id;
  onlineUsers.set(userId, (onlineUsers.get(userId) || 0) + 1);
  socket.join(userId);
  for (const chat of db.chats.filter(item => item.members.includes(userId))) {
    let changed = false;
    for (const message of db.messages) {
      if (message.chatId !== chat.id || message.senderId === userId) continue;
      message.deliveredTo = Array.isArray(message.deliveredTo) ? message.deliveredTo : [];
      if (!message.deliveredTo.includes(userId)) { message.deliveredTo.push(userId); changed = true; emitMessageStatus(message); }
    }
    if (changed) saveDb();
  }
  socket.on('typing', chatId => {
    const chat = chatForUser(String(chatId || ''), userId);
    if (!chat) return;
    for (const member of chat.members) if (member !== userId) io.to(member).emit('typing', { chatId: chat.id, user: cleanUser(socket.user) });
  });
  socket.on('call:invite', payload => {
    const chat = chatForUser(String(payload?.chatId || ''), userId);
    const targetId = String(payload?.targetId || '');
    if (!chat || chat.type !== 'direct' || !chat.members.includes(targetId) || targetId === userId || !payload?.offer || typeof payload.offer !== 'object') return;
    io.to(targetId).emit('call:incoming', { chatId: chat.id, callId: String(payload.callId || id()), caller: cleanUser(socket.user), offer: payload.offer });
  });
  socket.on('call:accept', payload => {
    const chat = chatForUser(String(payload?.chatId || ''), userId);
    const targetId = String(payload?.targetId || '');
    if (!chat || chat.type !== 'direct' || !chat.members.includes(targetId) || !payload?.answer) return;
    io.to(targetId).emit('call:accepted', { chatId: chat.id, callId: String(payload.callId || ''), from: userId, answer: payload.answer });
  });
  socket.on('call:signal', payload => {
    const chat = chatForUser(String(payload?.chatId || ''), userId);
    const targetId = String(payload?.targetId || '');
    if (!chat || chat.type !== 'direct' || !chat.members.includes(targetId) || !payload?.signal) return;
    io.to(targetId).emit('call:signal', { chatId: chat.id, callId: String(payload.callId || ''), from: userId, signal: payload.signal });
  });
  socket.on('call:end', payload => {
    const chat = chatForUser(String(payload?.chatId || ''), userId);
    const targetId = String(payload?.targetId || '');
    if (!chat || !chat.members.includes(targetId)) return;
    io.to(targetId).emit('call:ended', { chatId: chat.id, callId: String(payload.callId || ''), from: userId });
  });
  socket.on('disconnect', () => {
    const count = Math.max(0, (onlineUsers.get(userId) || 1) - 1);
    if (count) onlineUsers.set(userId, count); else onlineUsers.delete(userId);
  });
});

app.get('/admin', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'admin.html')));
app.get('*', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

if (migrateDatabaseEncryption || !fs.existsSync(DB_FILE)) saveDb();

server.listen(PORT, HOST, () => {
  try { fs.chmodSync(ADMIN_PASSWORD_FILE, 0o600); } catch {}
  writeLog('INFO', 'SERVER_STARTED', { version: '4.0.0', host: HOST, port: PORT, maxUploadBytes: MAX_UPLOAD });
});

process.on('SIGINT', () => { writeLog('INFO', 'SERVER_STOPPING', {}); server.close(() => process.exit(0)); });
process.on('SIGTERM', () => { writeLog('INFO', 'SERVER_STOPPING', {}); server.close(() => process.exit(0)); });
