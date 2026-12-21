require('dotenv').config();

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const QRCode = require('qrcode');
const { promisify } = require('node:util');
const { pool, databaseReady, transaction } = require('./db');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const COOKIE_NAME = 'cc_session';
const OWNER_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DUMMY_LOGIN_SALT = Buffer.alloc(16, 0x5a);
const scryptAsync = promisify(crypto.scrypt);
const publicDirectory = path.join(__dirname, 'public');

app.disable('x-powered-by');
app.set('trust proxy', NODE_ENV === 'production' ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: NODE_ENV === 'production' ? ["'self'"] : ['https:'],
      upgradeInsecureRequests: NODE_ENV === 'production' ? [] : null
    }
  },
  frameguard: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false
}));
app.use(express.json({ limit: '256kb', strict: true }));
app.use((req, res, next) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {};
  next();
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Please wait a little and try again.' } });
const publicActionLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please try again later.' } });
const qrLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many QR code requests. Please try again later.' } });

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function asyncRoute(handler) {
  return function routeHandler(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function isWriteMethod(method) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

app.use('/api', asyncRoute(async (req, res, next) => {
  await databaseReady;
  res.set('Cache-Control', 'no-store');
  if (!isWriteMethod(req.method)) return next();

  const origin = req.get('origin');
  if (!origin) return next();
  const forwardedHost = req.get('x-forwarded-host');
  const host = (forwardedHost || req.get('host') || '').split(',')[0].trim();
  const forwardedProto = req.get('x-forwarded-proto');
  const protocol = (forwardedProto || req.protocol || 'http').split(',')[0].trim();
  try {
    if (new URL(origin).origin !== `${protocol}://${host}`) {
      return res.status(403).json({ error: 'Cross-origin request blocked.' });
    }
  } catch {
    return res.status(403).json({ error: 'Invalid request origin.' });
  }
  return next();
}));

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').trim().slice(0, max) : '';
}

function normalizeEmail(value) {
  return text(value, 254).toLowerCase();
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 15);
}

function safeEqualString(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${Buffer.from(derived).toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  if (typeof encoded !== 'string') return false;
  const [scheme, saltHex, hashHex] = encoded.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = Buffer.from(await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function safeImageUrl(value) {
  const candidate = text(value, 1000);
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function slugify(value) {
  return text(value, 100).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'cafe';
}

function isoNow() {
  return new Date().toISOString();
}

function cookieToken(req) {
  const raw = req.headers.cookie || '';
  const pair = raw.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`));
  if (!pair) return '';
  try {
    const token = decodeURIComponent(pair.slice(COOKIE_NAME.length + 1));
    return /^[a-f0-9]{64}$/.test(token) ? token : '';
  } catch {
    return '';
  }
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function setSessionCookie(res, token, ttlMs) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: ttlMs
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/'
  });
}

async function createSession(role, userId, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const ttlMs = role === 'admin' ? ADMIN_SESSION_TTL_MS : OWNER_SESSION_TTL_MS;
  await pool.query('INSERT INTO auth_sessions (token_hash, role, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)',
    [tokenDigest(token), role, userId || null, isoNow(), Date.now() + ttlMs]);
  setSessionCookie(res, token, ttlMs);
}

function purgeExpiredSessions() {
  return pool.query('DELETE FROM auth_sessions WHERE expires_at <= $1', [Date.now()]);
}

async function loadSession(req) {
  if (req.authSession !== undefined) return req.authSession;
  const token = cookieToken(req);
  if (!token) {
    req.authSession = null;
    return null;
  }
  const digest = tokenDigest(token);
  const result = await pool.query(`SELECT s.role, s.user_id, s.expires_at, u.name, u.email, u.phone
    FROM auth_sessions s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1`, [digest]);
  const row = result.rows[0];
  if (!row || Number(row.expires_at) <= Date.now()) {
    if (row) await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [digest]);
    req.authSession = null;
    return null;
  }
  if (row.role === 'owner' && !row.user_id) {
    req.authSession = null;
    return null;
  }
  req.authSession = { role: row.role, userId: row.user_id, name: row.name || '', email: row.email || '', phone: row.phone || '' };
  return req.authSession;
}

const requireOwner = asyncRoute(async (req, res, next) => {
  const session = await loadSession(req);
  if (!session || session.role !== 'owner') return res.status(401).json({ error: 'Please sign in with a shop owner account.' });
  const result = await pool.query('SELECT * FROM cafes WHERE owner_id = $1', [session.userId]);
  const cafe = result.rows[0];
  if (!cafe) return res.status(403).json({ error: 'No cafe is connected to this owner account.' });
  req.owner = { session, cafe };
  return next();
});

const requireAdmin = asyncRoute(async (req, res, next) => {
  const session = await loadSession(req);
  if (!session || session.role !== 'admin') return res.status(401).json({ error: 'Administrator sign-in required.' });
  return next();
});

function ownerCafeSummary(cafe) {
  return {
    id: cafe.id,
    name: cafe.name,
    city: cafe.city,
    address: cafe.address,
    phone: cafe.phone,
    description: cafe.description,
    coverUrl: cafe.cover_url,
    hours: cafe.hours,
    serviceChargePct: Number(cafe.service_charge_pct),
    isOpen: Boolean(cafe.is_open),
    status: cafe.status,
    reviewNote: cafe.review_note || '',
    isDemo: Boolean(cafe.is_demo),
    createdAt: cafe.created_at,
    updatedAt: cafe.updated_at
  };
}

function publicCafeSummary(cafe, rating, reviewCount) {
  return {
    id: cafe.id,
    name: cafe.name,
    city: cafe.city,
    address: cafe.address,
    phone: cafe.phone,
    description: cafe.description,
    coverUrl: cafe.cover_url,
    hours: cafe.hours,
    serviceChargePct: Number(cafe.service_charge_pct),
    isOpen: Boolean(cafe.is_open),
    isDemo: Boolean(cafe.is_demo),
    rating: Number(rating || 0),
    reviewCount: Number(reviewCount || 0)
  };
}

async function getPublicCafeById(id) {
  const result = await pool.query("SELECT * FROM cafes WHERE id = $1 AND status = 'approved'", [id]);
  return result.rows[0] || null;
}

async function getMenu(cafeId) {
  const result = await pool.query(`SELECT id, cafe_id, name, category, description, price, photo_url, in_stock, created_at, updated_at
    FROM menu_items WHERE cafe_id = $1 ORDER BY sort_order ASC, created_at DESC`, [cafeId]);
  return result.rows.map(item => ({
    id: item.id,
    cafeId: item.cafe_id,
    name: item.name,
    category: item.category,
    description: item.description,
    price: Number(item.price),
    photoUrl: item.photo_url,
    inStock: Boolean(item.in_stock),
    createdAt: item.created_at,
    updatedAt: item.updated_at
  }));
}

async function getTables(cafeId) {
  const result = await pool.query('SELECT id, cafe_id, code, zone, note, created_at FROM cafe_tables WHERE cafe_id = $1 ORDER BY code ASC', [cafeId]);
  return result.rows.map(table => ({
    id: table.id,
    cafeId: table.cafe_id,
    code: table.code,
    zone: table.zone,
    note: table.note,
    createdAt: table.created_at
  }));
}

async function getReviews(cafeId) {
  const result = await pool.query(`SELECT id, author, rating, highlight, comment, created_at
    FROM reviews WHERE cafe_id = $1 ORDER BY created_at DESC LIMIT 100`, [cafeId]);
  return result.rows.map(review => ({
    id: review.id,
    author: review.author,
    rating: Number(review.rating),
    highlight: review.highlight,
    comment: review.comment,
    createdAt: review.created_at
  }));
}

async function getReviewStats(cafeId) {
  const result = await pool.query(`SELECT COALESCE(AVG(rating), 0)::numeric AS rating, COUNT(*) AS review_count
    FROM reviews WHERE cafe_id = $1`, [cafeId]);
  return result.rows[0] || { rating: 0, review_count: 0 };
}

async function getOrders(cafeId) {
  const result = await pool.query(`SELECT o.id, o.order_number, o.table_code, o.customer_name, o.customer_phone,
      o.notes, o.subtotal, o.service_charge_pct, o.service_charge, o.total, o.channel, o.status, o.created_at,
      oi.id AS order_item_id, oi.item_name, oi.unit_price, oi.quantity
    FROM (
      SELECT * FROM orders WHERE cafe_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200
    ) o
    LEFT JOIN order_items oi ON oi.order_id = o.id
    ORDER BY o.created_at DESC, o.id DESC, oi.id ASC`, [cafeId]);
  const orders = new Map();
  for (const row of result.rows) {
    if (!orders.has(row.id)) {
      orders.set(row.id, {
        id: row.id,
        orderNumber: row.order_number,
        tableCode: row.table_code,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        notes: row.notes,
        items: [],
        subtotal: Number(row.subtotal),
        serviceChargePct: Number(row.service_charge_pct),
        serviceCharge: Number(row.service_charge),
        total: Number(row.total),
        channel: row.channel,
        status: row.status,
        createdAt: row.created_at
      });
    }
    if (row.order_item_id) orders.get(row.id).items.push({
      name: row.item_name,
      price: Number(row.unit_price),
      quantity: Number(row.quantity)
    });
  }
  return [...orders.values()].slice(0, 200);
}

async function getCustomers(cafeId) {
  const result = await pool.query(`SELECT customer_phone AS phone, MAX(customer_name) AS name,
      COUNT(*)::INTEGER AS orders_count, SUM(total)::BIGINT AS total_spend, MAX(created_at) AS last_order_at
    FROM orders WHERE cafe_id = $1 AND customer_phone <> ''
    GROUP BY customer_phone ORDER BY MAX(created_at) DESC LIMIT 500`, [cafeId]);
  return result.rows.map(customer => ({
    name: customer.name,
    phone: customer.phone,
    ordersCount: Number(customer.orders_count),
    totalSpend: Number(customer.total_spend),
    lastOrderAt: customer.last_order_at
  }));
}

async function getOwnerPortal(owner) {
  const [menu, tables, orders, reviews, customers] = await Promise.all([
    getMenu(owner.cafe.id), getTables(owner.cafe.id), getOrders(owner.cafe.id),
    getReviews(owner.cafe.id), getCustomers(owner.cafe.id)
  ]);
  return {
    user: { id: owner.session.userId, name: owner.session.name, email: owner.session.email, phone: owner.session.phone },
    cafe: ownerCafeSummary(owner.cafe), menu, tables, orders, reviews, customers
  };
}

function validateMenuInput(body) {
  const name = text(body.name, 100);
  const category = text(body.category, 50) || 'Menu';
  const description = text(body.description, 600);
  const price = Number(body.price);
  const photoUrl = safeImageUrl(body.photoUrl);
  if (name.length < 2) return { error: 'Item name must be at least 2 characters.' };
  if (!Number.isInteger(price) || price < 0 || price > 1000000) return { error: 'Enter a valid price in LKR.' };
  if (body.photoUrl && !photoUrl) return { error: 'Photo must be a valid HTTPS image URL.' };
  return { value: { name, category, description, price, photoUrl } };
}

async function createCafeSlug(name) {
  const base = slugify(name);
  let slug;
  do {
    slug = `${base}-${crypto.randomBytes(4).toString('hex')}`;
  } while ((await pool.query('SELECT 1 FROM cafes WHERE id = $1', [slug])).rowCount);
  return slug;
}

app.get('/healthz', asyncRoute(async (req, res) => {
  await databaseReady;
  await pool.query('SELECT 1');
  res.json({ ok: true, service: 'ceyloncafe-lk', database: 'postgresql' });
}));

app.get('/api/cafes', asyncRoute(async (req, res) => {
  const q = text(req.query.q, 100).toLowerCase();
  const city = text(req.query.city, 80);
  const result = await pool.query(`SELECT c.*, COALESCE(r.rating, 0) AS guest_rating,
      COALESCE(r.review_count, 0) AS review_count
    FROM cafes c
    LEFT JOIN (
      SELECT cafe_id, AVG(rating)::numeric AS rating, COUNT(*) AS review_count
      FROM reviews GROUP BY cafe_id
    ) r ON r.cafe_id = c.id
    WHERE c.status = 'approved'
      AND ($1 = '' OR lower(c.city) = lower($1))
      AND ($2 = '' OR POSITION($2 IN lower(c.name || ' ' || c.city || ' ' || c.address || ' ' || c.description)) > 0)
    ORDER BY c.is_demo DESC, c.name ASC`, [city, q]);
  const cafes = result.rows.map(row => publicCafeSummary(row, row.guest_rating, row.review_count));
  res.json({ cafes });
}));

app.get('/api/cafes/:id', asyncRoute(async (req, res) => {
  const cafe = await getPublicCafeById(text(req.params.id, 100));
  if (!cafe) return res.status(404).json({ error: 'Cafe not found or not yet approved.' });
  const [menu, tables, reviews, reviewStats] = await Promise.all([
    getMenu(cafe.id), getTables(cafe.id), getReviews(cafe.id), getReviewStats(cafe.id)
  ]);
  res.json({ cafe: publicCafeSummary(cafe, reviewStats.rating, reviewStats.review_count), menu, tables, reviews });
}));

app.post('/api/cafes/:id/orders', publicActionLimiter, asyncRoute(async (req, res) => {
  const cafeId = text(req.params.id, 100);
  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (rawItems.length < 1 || rawItems.length > 30) return res.status(400).json({ error: 'Your cart is empty or contains too many lines.' });

  const quantities = new Map();
  for (const line of rawItems) {
    const menuItemId = text(line && line.menuItemId, 80);
    const quantity = Number(line && line.quantity);
    if (!menuItemId || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      return res.status(400).json({ error: 'Check the quantities in your cart and try again.' });
    }
    quantities.set(menuItemId, (quantities.get(menuItemId) || 0) + quantity);
  }
  if ([...quantities.values()].some(quantity => quantity > 20)) return res.status(400).json({ error: 'A maximum of 20 of each item can be ordered at once.' });

  const tableCode = text(req.body.tableCode, 16);
  const customerName = text(req.body.customerName, 80) || 'Guest';
  const customerPhone = normalizePhone(req.body.customerPhone);
  const notes = text(req.body.notes, 400);
  const channel = req.body.channel === 'whatsapp' ? 'whatsapp' : 'web';

  const id = crypto.randomUUID();
  const orderNumber = `CC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const createdAt = isoNow();

  const order = await transaction(async client => {
    const cafeResult = await client.query("SELECT * FROM cafes WHERE id = $1 AND status = 'approved' FOR SHARE", [cafeId]);
    const cafe = cafeResult.rows[0];
    if (!cafe) throw new HttpError(404, 'Cafe not found or not available.');
    if (!cafe.is_open) throw new HttpError(409, 'This cafe is currently marked as closed.');
    if (tableCode) {
      const tableResult = await client.query('SELECT 1 FROM cafe_tables WHERE cafe_id = $1 AND code = $2 FOR KEY SHARE', [cafeId, tableCode]);
      if (!tableResult.rowCount) throw new HttpError(400, 'Please choose a valid table for this cafe.');
    }

    const orderLines = [];
    const orderedItems = [...quantities.entries()].sort(([left], [right]) => left.localeCompare(right));
    for (const [menuItemId, quantity] of orderedItems) {
      const itemResult = await client.query('SELECT id, name, price, in_stock FROM menu_items WHERE id = $1 AND cafe_id = $2 FOR SHARE', [menuItemId, cafeId]);
      const item = itemResult.rows[0];
      if (!item) throw new HttpError(400, 'One of the selected menu items is no longer available.');
      if (!item.in_stock) throw new HttpError(409, `${item.name} is currently sold out.`);
      orderLines.push({ id: item.id, name: item.name, price: Number(item.price), quantity });
    }

    const subtotal = orderLines.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const serviceChargePct = Number(cafe.service_charge_pct);
    const serviceCharge = Math.round(subtotal * serviceChargePct / 100);
    const total = subtotal + serviceCharge;
    if (!Number.isSafeInteger(total) || total > 10000000) throw new HttpError(400, 'The order total is too high.');

    await client.query(`INSERT INTO orders
      (id, cafe_id, order_number, table_code, customer_name, customer_phone, notes, subtotal, service_charge_pct, service_charge, total, channel, status, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'new', $13)`,
    [id, cafeId, orderNumber, tableCode, customerName, customerPhone, notes, subtotal, serviceChargePct, serviceCharge, total, channel, createdAt]);

    for (const item of orderLines) {
      await client.query(`INSERT INTO order_items (id, order_id, menu_item_id, item_name, unit_price, quantity)
        VALUES ($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), id, item.id, item.name, item.price, item.quantity]);
    }
    return { id, orderNumber, cafeId, cafeName: cafe.name, tableCode, customerName, customerPhone, notes, items: orderLines, subtotal, serviceChargePct, serviceCharge, total, channel, status: 'new', createdAt };
  });

  res.status(201).json({ order });
}));

app.post('/api/cafes/:id/reviews', publicActionLimiter, asyncRoute(async (req, res) => {
  const cafeId = text(req.params.id, 100);
  const cafe = await pool.query("SELECT 1 FROM cafes WHERE id = $1 AND status = 'approved'", [cafeId]);
  if (!cafe.rowCount) return res.status(404).json({ error: 'Cafe not found.' });
  const author = text(req.body.author, 60);
  const rating = Number(req.body.rating);
  const highlight = text(req.body.highlight, 50);
  const comment = text(req.body.comment, 1000);
  if (author.length < 2) return res.status(400).json({ error: 'Please add a name or nickname (at least 2 characters).' });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Please choose a rating from 1 to 5.' });
  if (comment.length < 8) return res.status(400).json({ error: 'Please write a short review (at least 8 characters).' });
  const id = crypto.randomUUID();
  await pool.query('INSERT INTO reviews (id, cafe_id, author, rating, highlight, comment, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, cafeId, author, rating, highlight, comment, isoNow()]);
  res.status(201).json({ review: { id, author, rating, highlight, comment } });
}));

app.post('/api/auth/signup', authLimiter, asyncRoute(async (req, res) => {
  const ownerName = text(req.body.ownerName, 80);
  const cafeName = text(req.body.cafeName, 100);
  const city = text(req.body.city, 80);
  const address = text(req.body.address, 180);
  const cafePhone = text(req.body.cafePhone, 30);
  const email = normalizeEmail(req.body.email);
  const ownerPhone = normalizePhone(req.body.ownerPhone);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const description = text(req.body.description, 700);
  const coverUrl = safeImageUrl(req.body.coverUrl);

  if (ownerName.length < 2 || cafeName.length < 2 || city.length < 2 || address.length < 5 || description.length < 10) {
    return res.status(400).json({ error: 'Please complete the owner and cafe details.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (ownerPhone.length < 7) return res.status(400).json({ error: 'Enter a valid owner phone number.' });
  if (password.length < 10 || password.length > 128) return res.status(400).json({ error: 'Password must be between 10 and 128 characters.' });
  if (req.body.coverUrl && !coverUrl) return res.status(400).json({ error: 'Cover image must use a valid HTTPS URL.' });

  const userId = crypto.randomUUID();
  const cafeId = await createCafeSlug(cafeName);
  const now = isoNow();
  const passwordHash = await hashPassword(password);

  try {
    await transaction(async client => {
      await client.query('INSERT INTO users (id, name, email, phone, password_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [userId, ownerName, email, ownerPhone, passwordHash, now]);
      await client.query(`INSERT INTO cafes
        (id, owner_id, name, city, address, phone, description, cover_url, hours, service_charge_pct, is_open, status, is_demo, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '8:00 AM – 10:00 PM', 0, TRUE, 'pending', FALSE, $9, $9)`,
      [cafeId, userId, cafeName, city, address, cafePhone, description, coverUrl, now]);
      await client.query(`INSERT INTO cafe_tables (id, cafe_id, code, zone, note, created_at)
        VALUES ($1, $2, 'T-01', 'Main area', 'Scan the QR to view the menu and order.', $3)`, [crypto.randomUUID(), cafeId, now]);
      await client.query(`INSERT INTO cafe_tables (id, cafe_id, code, zone, note, created_at)
        VALUES ($1, $2, 'T-02', 'Additional seating', 'Edit this table or create more in your portal.', $3)`, [crypto.randomUUID(), cafeId, now]);
    });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That email address or phone number is already registered.' });
    throw error;
  }

  await createSession('owner', userId, res);
  const cafeResult = await pool.query('SELECT * FROM cafes WHERE id = $1', [cafeId]);
  res.status(201).json({
    user: { id: userId, name: ownerName, email, phone: ownerPhone },
    cafe: ownerCafeSummary(cafeResult.rows[0]),
    message: 'Account created. Your cafe is pending platform approval.'
  });
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const identifier = text(req.body.identifier, 254);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!identifier || !password || password.length > 128) return res.status(400).json({ error: 'Enter your email or phone and a password of up to 128 characters.' });
  const userResult = identifier.includes('@')
    ? await pool.query('SELECT * FROM users WHERE email = $1', [normalizeEmail(identifier)])
    : await pool.query("SELECT * FROM users WHERE phone = $1 AND phone <> ''", [normalizePhone(identifier)]);
  const user = userResult.rows[0];
  let matches = false;
  if (user) matches = await verifyPassword(password, user.password_hash);
  else await scryptAsync(password, DUMMY_LOGIN_SALT, 64);
  if (!user || !matches) return res.status(401).json({ error: 'The email/phone or password is incorrect.' });
  await createSession('owner', user.id, res);
  const cafeResult = await pool.query('SELECT * FROM cafes WHERE owner_id = $1', [user.id]);
  res.json({
    user: { id: user.id, name: user.name, email: user.email, phone: user.phone },
    cafe: cafeResult.rows[0] ? ownerCafeSummary(cafeResult.rows[0]) : null
  });
}));

app.get('/api/auth/me', asyncRoute(async (req, res) => {
  const session = await loadSession(req);
  if (!session || session.role !== 'owner') return res.json({ user: null, cafe: null });
  const cafeResult = await pool.query('SELECT * FROM cafes WHERE owner_id = $1', [session.userId]);
  res.json({
    user: { id: session.userId, name: session.name, email: session.email, phone: session.phone },
    cafe: cafeResult.rows[0] ? ownerCafeSummary(cafeResult.rows[0]) : null
  });
}));

app.post('/api/auth/logout', asyncRoute(async (req, res) => {
  const token = cookieToken(req);
  if (token) await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenDigest(token)]);
  clearSessionCookie(res);
  res.json({ ok: true });
}));

app.get('/api/owner/portal', requireOwner, asyncRoute(async (req, res) => {
  res.json(await getOwnerPortal(req.owner));
}));

app.patch('/api/owner/cafe', requireOwner, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const fields = {};
  if (body.name !== undefined) {
    const name = text(body.name, 100);
    if (name.length < 2) return res.status(400).json({ error: 'Cafe name must be at least 2 characters.' });
    fields.name = name;
  }
  if (body.city !== undefined) {
    const city = text(body.city, 80);
    if (city.length < 2) return res.status(400).json({ error: 'Enter a valid city or town.' });
    fields.city = city;
  }
  if (body.address !== undefined) {
    const address = text(body.address, 180);
    if (address.length < 5) return res.status(400).json({ error: 'Enter a fuller cafe address.' });
    fields.address = address;
  }
  if (body.phone !== undefined) fields.phone = text(body.phone, 30);
  if (body.description !== undefined) {
    const description = text(body.description, 700);
    if (description.length < 10) return res.status(400).json({ error: 'Description must be at least 10 characters.' });
    fields.description = description;
  }
  if (body.coverUrl !== undefined) {
    const coverUrl = safeImageUrl(body.coverUrl);
    if (body.coverUrl && !coverUrl) return res.status(400).json({ error: 'Cover image must use a valid HTTPS URL.' });
    fields.cover_url = coverUrl;
  }
  if (body.hours !== undefined) fields.hours = text(body.hours, 80) || 'Hours not set';
  if (body.serviceChargePct !== undefined) {
    const pct = Number(body.serviceChargePct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 35) return res.status(400).json({ error: 'Service charge must be between 0 and 35 percent.' });
    fields.service_charge_pct = Math.round(pct * 10) / 10;
  }
  if (body.isOpen !== undefined) {
    if (typeof body.isOpen !== 'boolean') return res.status(400).json({ error: 'Open status must be true or false.' });
    fields.is_open = body.isOpen;
  }
  if (!Object.keys(fields).length) return res.status(400).json({ error: 'No cafe settings were provided.' });
  fields.updated_at = isoNow();
  const names = Object.keys(fields);
  const assignments = names.map((key, index) => `${key} = $${index + 1}`).join(', ');
  const values = names.map(key => fields[key]);
  values.push(req.owner.cafe.id, req.owner.session.userId);
  await pool.query(`UPDATE cafes SET ${assignments} WHERE id = $${names.length + 1} AND owner_id = $${names.length + 2}`, values);
  const cafeResult = await pool.query('SELECT * FROM cafes WHERE id = $1', [req.owner.cafe.id]);
  res.json({ cafe: ownerCafeSummary(cafeResult.rows[0]) });
}));

app.post('/api/owner/cafe/review-request', requireOwner, asyncRoute(async (req, res) => {
  if (req.owner.cafe.status !== 'rejected') {
    return res.status(409).json({ error: 'Only a rejected listing can be submitted for another review.' });
  }
  const result = await pool.query(`UPDATE cafes
    SET status = 'pending', review_note = '', reviewed_at = NULL, updated_at = $1
    WHERE id = $2 AND owner_id = $3 AND status = 'rejected'`,
  [isoNow(), req.owner.cafe.id, req.owner.session.userId]);
  if (!result.rowCount) return res.status(409).json({ error: 'The listing status changed. Refresh the owner portal and try again.' });
  const cafeResult = await pool.query('SELECT * FROM cafes WHERE id = $1', [req.owner.cafe.id]);
  res.json({ cafe: ownerCafeSummary(cafeResult.rows[0]), message: 'Your cafe has been returned to the admin review queue.' });
}));

app.post('/api/owner/menu', requireOwner, asyncRoute(async (req, res) => {
  const validated = validateMenuInput(req.body || {});
  if (validated.error) return res.status(400).json({ error: validated.error });
  const item = validated.value;
  const id = crypto.randomUUID();
  const now = isoNow();
  await pool.query(`INSERT INTO menu_items (id, cafe_id, name, category, description, price, photo_url, in_stock, sort_order, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, 0, $8, $8)`,
  [id, req.owner.cafe.id, item.name, item.category, item.description, item.price, item.photoUrl, now]);
  res.status(201).json({ item: (await getMenu(req.owner.cafe.id)).find(entry => entry.id === id) });
}));

app.put('/api/owner/menu/:itemId', requireOwner, asyncRoute(async (req, res) => {
  const validated = validateMenuInput(req.body || {});
  if (validated.error) return res.status(400).json({ error: validated.error });
  const item = validated.value;
  const result = await pool.query(`UPDATE menu_items SET name = $1, category = $2, description = $3, price = $4, photo_url = $5, updated_at = $6
    WHERE id = $7 AND cafe_id = $8`, [item.name, item.category, item.description, item.price, item.photoUrl, isoNow(), text(req.params.itemId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Menu item not found.' });
  res.json({ item: (await getMenu(req.owner.cafe.id)).find(entry => entry.id === req.params.itemId) });
}));

app.patch('/api/owner/menu/:itemId/stock', requireOwner, asyncRoute(async (req, res) => {
  if (typeof req.body.inStock !== 'boolean') return res.status(400).json({ error: 'Stock state must be true or false.' });
  const result = await pool.query('UPDATE menu_items SET in_stock = $1, updated_at = $2 WHERE id = $3 AND cafe_id = $4',
    [req.body.inStock, isoNow(), text(req.params.itemId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Menu item not found.' });
  res.json({ ok: true });
}));

app.delete('/api/owner/menu/:itemId', requireOwner, asyncRoute(async (req, res) => {
  const result = await pool.query('DELETE FROM menu_items WHERE id = $1 AND cafe_id = $2', [text(req.params.itemId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Menu item not found.' });
  res.json({ ok: true });
}));

app.post('/api/owner/tables', requireOwner, asyncRoute(async (req, res) => {
  const code = text(req.body.code, 16).toUpperCase();
  const zone = text(req.body.zone, 60);
  const note = text(req.body.note, 160);
  if (!/^[A-Z0-9_-]{1,16}$/.test(code)) return res.status(400).json({ error: 'Table code may only use letters, numbers, hyphens or underscores.' });
  const id = crypto.randomUUID();
  try {
    await pool.query('INSERT INTO cafe_tables (id, cafe_id, code, zone, note, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, req.owner.cafe.id, code, zone, note, isoNow()]);
    res.status(201).json({ table: (await getTables(req.owner.cafe.id)).find(table => table.id === id) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That table code already exists for this cafe.' });
    throw error;
  }
}));

app.put('/api/owner/tables/:tableId', requireOwner, asyncRoute(async (req, res) => {
  const code = text(req.body.code, 16).toUpperCase();
  const zone = text(req.body.zone, 60);
  const note = text(req.body.note, 160);
  if (!/^[A-Z0-9_-]{1,16}$/.test(code)) return res.status(400).json({ error: 'Enter a valid table code.' });
  try {
    const result = await pool.query('UPDATE cafe_tables SET code = $1, zone = $2, note = $3 WHERE id = $4 AND cafe_id = $5',
      [code, zone, note, text(req.params.tableId, 80), req.owner.cafe.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Table not found.' });
    res.json({ tables: await getTables(req.owner.cafe.id) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That table code already exists for this cafe.' });
    throw error;
  }
}));

app.delete('/api/owner/tables/:tableId', requireOwner, asyncRoute(async (req, res) => {
  const result = await pool.query('DELETE FROM cafe_tables WHERE id = $1 AND cafe_id = $2', [text(req.params.tableId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Table not found.' });
  res.json({ ok: true });
}));

app.patch('/api/owner/orders/:orderId/status', requireOwner, asyncRoute(async (req, res) => {
  const allowed = new Set(['preparing', 'ready', 'completed', 'cancelled']);
  const status = text(req.body.status, 20);
  if (!allowed.has(status)) return res.status(400).json({ error: 'Choose a valid order status.' });
  const result = await pool.query('UPDATE orders SET status = $1 WHERE id = $2 AND cafe_id = $3',
    [status, text(req.params.orderId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Order not found.' });
  res.json({ ok: true });
}));

app.delete('/api/owner/reviews/:reviewId', requireOwner, asyncRoute(async (req, res) => {
  const result = await pool.query('DELETE FROM reviews WHERE id = $1 AND cafe_id = $2', [text(req.params.reviewId, 80), req.owner.cafe.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Review not found.' });
  res.json({ ok: true });
}));

app.post('/api/admin/login', authLimiter, asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const expectedEmail = normalizeEmail(process.env.ADMIN_EMAIL);
  const expectedPassword = process.env.ADMIN_PASSWORD || '';
  if (!expectedEmail || expectedPassword.length < 16 || expectedPassword.length > 256) {
    return res.status(503).json({ error: 'Admin credentials are not configured on this server.' });
  }
  if (password.length > 256 || !safeEqualString(email, expectedEmail) || !safeEqualString(password, expectedPassword)) {
    return res.status(401).json({ error: 'Administrator email or password is incorrect.' });
  }
  await createSession('admin', null, res);
  res.json({ ok: true, email: expectedEmail });
}));

app.get('/api/admin/me', asyncRoute(async (req, res) => {
  const session = await loadSession(req);
  if (!session || session.role !== 'admin') return res.json({ admin: false });
  res.json({ admin: true, email: normalizeEmail(process.env.ADMIN_EMAIL) });
}));

app.post('/api/admin/logout', requireAdmin, asyncRoute(async (req, res) => {
  const token = cookieToken(req);
  if (token) await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenDigest(token)]);
  clearSessionCookie(res);
  res.json({ ok: true });
}));

app.get('/api/admin/overview', requireAdmin, asyncRoute(async (req, res) => {
  const countResult = await pool.query(`SELECT
    COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0)::INTEGER AS pending,
    COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0)::INTEGER AS approved,
    COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0)::INTEGER AS rejected,
    COALESCE(SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END), 0)::INTEGER AS suspended
    FROM cafes`);
  const cafeResult = await pool.query(`SELECT c.id, c.name, c.city, c.address, c.phone, c.description, c.cover_url,
      c.status, c.review_note, c.is_open, c.is_demo, c.created_at, c.reviewed_at,
      u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone
    FROM cafes c LEFT JOIN users u ON u.id = c.owner_id
    ORDER BY CASE c.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'rejected' THEN 2 ELSE 3 END,
      c.created_at DESC`);
  const menuCountsResult = await pool.query('SELECT cafe_id, COUNT(*)::INTEGER AS menu_count FROM menu_items GROUP BY cafe_id');
  const menuCounts = new Map(menuCountsResult.rows.map(row => [row.cafe_id, Number(row.menu_count)]));
  const countsRow = countResult.rows[0] || {};
  const cafes = cafeResult.rows.map(cafe => ({
    id: cafe.id,
    name: cafe.name,
    city: cafe.city,
    address: cafe.address,
    phone: cafe.phone,
    description: cafe.description,
    coverUrl: cafe.cover_url,
    status: cafe.status,
    reviewNote: cafe.review_note,
    isOpen: Boolean(cafe.is_open),
    isDemo: Boolean(cafe.is_demo),
    createdAt: cafe.created_at,
    reviewedAt: cafe.reviewed_at,
    menuCount: menuCounts.get(cafe.id) || 0,
    owner: cafe.owner_name ? { name: cafe.owner_name, email: cafe.owner_email, phone: cafe.owner_phone } : null
  }));
  res.json({
    counts: { pending: Number(countsRow.pending), approved: Number(countsRow.approved), rejected: Number(countsRow.rejected), suspended: Number(countsRow.suspended) },
    cafes
  });
}));

app.patch('/api/admin/cafes/:id/status', requireAdmin, asyncRoute(async (req, res) => {
  const status = text(req.body.status, 20);
  const allowed = new Set(['pending', 'approved', 'rejected', 'suspended']);
  if (!allowed.has(status)) return res.status(400).json({ error: 'Choose a valid approval status.' });
  const reviewNote = text(req.body.reviewNote, 400);
  const reviewedAt = status === 'pending' ? null : isoNow();
  const result = await pool.query('UPDATE cafes SET status = $1, review_note = $2, reviewed_at = $3, updated_at = $4 WHERE id = $5',
    [status, reviewNote, reviewedAt, isoNow(), text(req.params.id, 100)]);
  if (!result.rowCount) return res.status(404).json({ error: 'Cafe listing not found.' });
  res.json({ ok: true });
}));

app.get('/api/qr.svg', qrLimiter, asyncRoute(async (req, res) => {
  const value = text(req.query.text, 800);
  if (!value || !/^https?:\/\//i.test(value)) return res.status(400).type('text/plain').send('Provide a valid HTTP(S) URL.');
  const svg = await QRCode.toString(value, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, width: 240, color: { dark: '#111827', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'private, max-age=3600').send(svg);
}));

app.use(express.static(publicDirectory, { index: false, maxAge: NODE_ENV === 'production' ? '5m' : 0 }));
app.get('/', (req, res) => res.sendFile(path.join(publicDirectory, 'index.html')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API route not found.' });
  res.sendFile(path.join(publicDirectory, 'index.html'), err => err && next(err));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.code === '23505') return res.status(409).json({ error: 'That value already exists.' });
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) console.error('Request failed:', err && err.message ? err.message : err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : (err.message || 'Request failed.') });
});

if (NODE_ENV === 'production') {
  const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  const validAdminEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail);
  if (!validAdminEmail || adminPassword.length < 16 || adminPassword.length > 256) {
    console.error('Production requires a valid ADMIN_EMAIL and an ADMIN_PASSWORD between 16 and 256 characters.');
    process.exit(1);
  }
}

if (require.main === module) {
  databaseReady.then(async () => {
    await purgeExpiredSessions().catch(error => console.error('Expired-session cleanup failed:', error.message));
    const sessionCleanupTimer = setInterval(() => {
      purgeExpiredSessions().catch(error => console.error('Expired-session cleanup failed:', error.message));
    }, 12 * 60 * 60 * 1000);
    sessionCleanupTimer.unref();

    const server = app.listen(PORT, '0.0.0.0', () => {
      console.log(`CeylonCafe LK (PostgreSQL) listening on 0.0.0.0:${PORT} (${NODE_ENV})`);
      console.log('Database connection established.');
    });
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      clearInterval(sessionCleanupTimer);
      server.close(async () => {
        await pool.end().catch(() => {});
        process.exit(0);
      });
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }).catch(error => {
    console.error('Could not initialize PostgreSQL:', error.message);
    process.exit(1);
  });
}

module.exports = { app, pool, databaseReady };
