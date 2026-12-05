require('dotenv').config();
const session = require('express-session');
const bcrypt = require('bcryptjs');
const express = require('express');
const db = require('./db');
const MySQLStore = require('express-mysql-session')(session);
const sessionStore = new MySQLStore({
  clearExpiredSessions: true,
  checkExpirationInterval: 15 * 60 * 1000,
  expiration: 8 * 60 * 60 * 1000
}, db);
async function endSessionsFor(userId) {
  await db.query(
    'DELETE FROM sessions WHERE data LIKE ?',
    ['%"user_id":' + Number(userId) + ',%']
  );
}
const app = express();
app.use(express.json());
app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 }
}));

function requireAdmin(req, res, next) {
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admins only' });
  }
  next();
}

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  try {
    const [rows] = await db.query(
      'SELECT user_id, username, password_hash, role, is_active, must_change_password FROM user_account WHERE username = ?',
      [username]
    );
    const user = rows[0];

    let ok = false;
    try { ok = user && await bcrypt.compare(password, user.password_hash); } catch { ok = false; }

    if (!ok || !user.is_active) {
  return res.status(401).json({ error: 'Wrong username or password' });
}

    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Login failed' });
      req.session.user = {
        user_id: user.user_id,
        username: user.username,
        role: user.role,
        must_change_password: user.must_change_password
};
      res.json(req.session.user);
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ message: 'Logged out' });
  });
});

// The only routes a customer account may use. Anything else is refused.
const CUSTOMER_PATHS = ['/me', '/me/password', '/menu'];

app.post('/api/register', async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const address = (req.body.address || '').trim() || null;

  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-50 characters: letters, numbers, . _ -'
    });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (!first || !last || first.length > 50 || last.length > 50) {
    return res.status(400).json({ error: 'First and last name are required (50 characters max each)' });
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return res.status(400).json({ error: 'Middle initial must be a single letter' });
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid phone number' });
  }
  if (address && address.length > 255) {
    return res.status(400).json({ error: 'Address is too long (255 characters max)' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hash = await bcrypt.hash(password, 12);

    const [u] = await conn.query(
      "INSERT INTO user_account (username, password_hash, role) VALUES (?, ?, 'customer')",
      [username, hash]
    );
    await conn.query(
      `INSERT INTO customer (user_id, last_name, first_name, middle_initial, phone, address)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [u.insertId, last, first, mi || null, phone, address]
    );
    await conn.commit();

    // Log them in right away
    req.session.regenerate((err) => {
      if (err) {
        return res.status(201).json({ message: 'Account created. Please log in.' });
      }
      req.session.user = {
        user_id: u.insertId, username, role: 'customer', must_change_password: false
      };
      res.status(201).json(req.session.user);
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That username is already taken' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// Everything below this line needs a logged-in user
app.use('/api', async (req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ error: 'Please log in' });
  }

  try {
    const [rows] = await db.query(
      'SELECT role, is_active, must_change_password FROM user_account WHERE user_id = ?',
      [req.session.user.user_id]
    );
    if (rows.length === 0 || !rows[0].is_active) {
      return req.session.destroy(() => {
        res.status(401).json({ error: 'Please log in' });
      });
    }
    if (rows[0].role === 'customer' &&
    !CUSTOMER_PATHS.includes(req.path) &&
    !req.path.startsWith('/my/')) {
    return res.status(403).json({ error: 'Not allowed' });
}
    req.session.user.role = rows[0].role;
    req.session.user.must_change_password = !!rows[0].must_change_password;

    // While a password change is pending, only these two routes work
    const allowed = ['/me', '/me/password'];
    if (rows[0].must_change_password && !allowed.includes(req.path)) {
      return res.status(403).json({
        error: 'You must change your password first',
        code: 'PASSWORD_CHANGE_REQUIRED'
      });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/register', async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const address = (req.body.address || '').trim() || null;

  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-50 characters: letters, numbers, . _ -'
    });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (!first || !last || first.length > 50 || last.length > 50) {
    return res.status(400).json({ error: 'First and last name are required (50 characters max each)' });
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return res.status(400).json({ error: 'Middle initial must be a single letter' });
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid phone number' });
  }
  if (address && address.length > 255) {
    return res.status(400).json({ error: 'Address is too long (255 characters max)' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hash = await bcrypt.hash(password, 12);

    const [u] = await conn.query(
      "INSERT INTO user_account (username, password_hash, role) VALUES (?, ?, 'customer')",
      [username, hash]
    );
    await conn.query(
      `INSERT INTO customer (user_id, last_name, first_name, middle_initial, phone, address)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [u.insertId, last, first, mi || null, phone, address]
    );
    await conn.commit();

    // Log them in right away
    req.session.regenerate((err) => {
      if (err) {
        return res.status(201).json({ message: 'Account created. Please log in.' });
      }
      req.session.user = {
        user_id: u.insertId, username, role: 'customer', must_change_password: false
      };
      res.status(201).json(req.session.user);
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That username is already taken' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

app.get('/api/me', (req, res) => res.json(req.session.user));
app.use(express.static('public'));

const METHODS = ['cash', 'gcash', 'bank transfer', 'other'];

app.post('/api/orders/:id/payments', async (req, res) => {
  const { method = 'cash', paid_date = null } = req.body;
  const amount = Math.round(Number(req.body.amount) * 100) / 100;

  if (!(amount > 0)) {
    return res.status(400).json({ error: 'Amount must be more than 0' });
  }
  if (!METHODS.includes(method)) {
    return res.status(400).json({ error: 'Invalid payment method' });
  }

  try {
    const [orders] = await db.query(
  'SELECT total, status FROM orders WHERE order_id = ?', [req.params.id]
);
if (orders.length === 0) {
  return res.status(404).json({ error: 'Order not found' });
}
if (orders[0].status === 'cancelled') {
  return res.status(400).json({ error: 'This order is cancelled. No new payments.' });
}

    const [paid] = await db.query(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payment WHERE order_id = ?',
      [req.params.id]
    );
    const balance = Math.round((Number(orders[0].total) - Number(paid[0].paid)) * 100) / 100;

    if (amount > balance) {
      return res.status(400).json({ error: 'Payment is more than the balance (₱' + balance + ')' });
    }

    await db.query(
    'INSERT INTO payment (order_id, amount, payment_method, paid_date) VALUES (?, ?, ?, COALESCE(?, CURDATE()))',
    [req.params.id, amount, method, paid_date]
  );
    res.status(201).json({ message: 'Payment recorded' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/orders/:id/refunds', requireAdmin, async (req, res) => {
  const { method = 'cash' } = req.body;
  const amount = Math.round(Number(req.body.amount) * 100) / 100;

  if (!(amount > 0)) {
    return res.status(400).json({ error: 'Amount must be more than 0' });
  }
  if (!METHODS.includes(method)) {
    return res.status(400).json({ error: 'Invalid payment method' });
  }

  try {
    const [orders] = await db.query(
      'SELECT status FROM orders WHERE order_id = ?', [req.params.id]
    );
    if (orders.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    if (orders[0].status !== 'cancelled') {
      return res.status(400).json({ error: 'Refunds are only for cancelled orders' });
    }

    const [paid] = await db.query(
      'SELECT COALESCE(SUM(amount), 0) AS net FROM payment WHERE order_id = ?',
      [req.params.id]
    );
    const net = Math.round(Number(paid[0].net) * 100) / 100;

    if (amount > net) {
      return res.status(400).json({ error: 'Refund is more than what was paid (₱' + net + ')' });
    }

    await db.query(
      'INSERT INTO payment (order_id, amount, payment_method, paid_date) VALUES (?, ?, ?, CURDATE())',
      [req.params.id, -amount, method]
    );
    res.status(201).json({ message: 'Refund recorded' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

const STATUSES = ['pending', 'baking', 'ready', 'completed', 'cancelled'];

app.patch('/api/orders/:id/status', async (req, res) => {
  const { status } = req.body;

  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  try {
    const [result] = await db.query(
      'UPDATE orders SET status = ? WHERE order_id = ?',
      [status, req.params.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    res.json({ message: 'Status updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/orders/:id', async (req, res) => {
  try {
    const [orders] = await db.query(
      `SELECT o.*, c.name AS customer, c.phone
       FROM orders o
       JOIN customer c ON o.customer_id = c.customer_id
       WHERE o.order_id = ?`,
      [req.params.id]
    );
    if (orders.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const [items] = await db.query(
      `SELECT d.name, oi.quantity, oi.unit_price,
              oi.quantity * oi.unit_price AS line_total
       FROM order_item oi
       JOIN dessert d ON oi.dessert_id = d.dessert_id
       WHERE oi.order_id = ?`,
      [req.params.id]
    );

    const [payments] = await db.query(
  'SELECT amount, payment_method AS method, paid_date FROM payment WHERE order_id = ? ORDER BY paid_date, payment_id',
  [req.params.id]
);
    const paid = Math.round(payments.reduce((s, p) => s + Number(p.amount), 0) * 100) / 100;
    const cancelled = orders[0].status === 'cancelled';
    const balance = cancelled ? 0 : Math.round((Number(orders[0].total) - paid) * 100) / 100;
    const refund_due = cancelled ? Math.max(paid, 0) : 0;

    res.json({ ...orders[0], items, payments, paid, balance, refund_due });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// The full menu, nested: categories > desserts > sizes.
// Customers only see what's available; staff and admin see everything.
app.get('/api/menu', async (req, res) => {
  const isStaff = ['admin', 'staff'].includes(req.session.user.role);

  try {
    const [rows] = await db.query(
      `SELECT c.category_id, c.name AS category, c.is_active AS category_active,
              d.dessert_id, d.name, d.description, d.lead_time_days, d.is_available,
              s.size_id, s.label, s.price, s.is_available AS size_available
       FROM category c
       LEFT JOIN dessert d ON d.category_id = c.category_id
       LEFT JOIN dessert_size s ON s.dessert_id = d.dessert_id
       ORDER BY c.name, d.name, s.price`
    );

    const cats = [];
    const catById = {};
    const dessertById = {};

    for (const r of rows) {
      if (!isStaff && !r.category_active) continue;

      let cat = catById[r.category_id];
      if (!cat) {
        cat = { category_id: r.category_id, name: r.category,
                is_active: !!r.category_active, desserts: [] };
        catById[r.category_id] = cat;
        cats.push(cat);
      }
      if (r.dessert_id === null) continue;
      if (!isStaff && !r.is_available) continue;

      let d = dessertById[r.dessert_id];
      if (!d) {
        d = { dessert_id: r.dessert_id, name: r.name, description: r.description,
              lead_time_days: r.lead_time_days, is_available: !!r.is_available, sizes: [] };
        dessertById[r.dessert_id] = d;
        cat.desserts.push(d);
      }
      if (r.size_id === null) continue;
      if (!isStaff && !r.size_available) continue;
      d.sizes.push({ size_id: r.size_id, label: r.label, price: r.price,
                     is_available: !!r.size_available });
    }

    if (isStaff) return res.json(cats);

    // Customers: drop desserts with no sizes left, then empty categories
    const visible = cats
      .map(c => ({ ...c, desserts: c.desserts.filter(d => d.sizes.length > 0) }))
      .filter(c => c.desserts.length > 0);
    res.json(visible);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/categories', requireAdmin, async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name || name.length > 50) {
    return res.status(400).json({ error: 'Category name is required (50 characters max)' });
  }
  try {
    await db.query('INSERT INTO category (name) VALUES (?)', [name]);
    res.status(201).json({ message: 'Category added' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That category already exists' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.patch('/api/categories/:id/active', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }
  try {
    const [r] = await db.query(
      'UPDATE category SET is_active = ? WHERE category_id = ?',
      [req.body.is_active ? 1 : 0, req.params.id]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Category not found' });
    res.json({ message: req.body.is_active ? 'Category shown' : 'Category hidden' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// A dessert is saved together with its first size(s), or not at all
app.post('/api/desserts', requireAdmin, async (req, res) => {
  const name = (req.body.name || '').trim();
  const description = (req.body.description || '').trim() || null;
  const { category_id, lead_time_days = 0, sizes } = req.body;

  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Dessert name is required (100 characters max)' });
  }
  if (!Number.isInteger(category_id)) {
    return res.status(400).json({ error: 'Pick a category' });
  }
  if (!Number.isInteger(lead_time_days) || lead_time_days < 0 || lead_time_days > 365) {
    return res.status(400).json({ error: 'Lead time must be a whole number of days (0 to 365)' });
  }
  if (!Array.isArray(sizes) || sizes.length === 0) {
    return res.status(400).json({ error: 'A dessert needs at least one size' });
  }

  const labels = new Set();
  for (const s of sizes) {
    const label = (s.label || '').trim();
    if (!label || label.length > 30 || labels.has(label.toLowerCase())) {
      return res.status(400).json({ error: 'Each size needs a unique name (30 characters max)' });
    }
    labels.add(label.toLowerCase());
    if (typeof s.price !== 'number' || !(s.price >= 0)) {
      return res.status(400).json({ error: 'Each size needs a price of 0 or more' });
    }
    if (typeof s.recipe_multiplier !== 'number' || !(s.recipe_multiplier > 0)) {
      return res.status(400).json({ error: 'Recipe multiplier must be more than 0' });
    }
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [d] = await conn.query(
      'INSERT INTO dessert (category_id, name, description, lead_time_days) VALUES (?, ?, ?, ?)',
      [category_id, name, description, lead_time_days]
    );

    const rows = sizes.map(s => [
      d.insertId, s.label.trim(), Math.round(s.price * 100) / 100, s.recipe_multiplier
    ]);
    await conn.query(
      'INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier) VALUES ?',
      [rows]
    );

    await conn.commit();
    res.status(201).json({ message: 'Dessert added', dessert_id: d.insertId });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'A dessert with that name already exists' });
    }
    if (err.code === 'ER_NO_REFERENCED_ROW_2') {
      return res.status(400).json({ error: 'That category does not exist' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

app.patch('/api/desserts/:id/available', requireAdmin, async (req, res) => {
  if (typeof req.body.is_available !== 'boolean') {
    return res.status(400).json({ error: 'is_available must be true or false' });
  }
  try {
    const [r] = await db.query(
      'UPDATE dessert SET is_available = ? WHERE dessert_id = ?',
      [req.body.is_available ? 1 : 0, req.params.id]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Dessert not found' });
    res.json({ message: req.body.is_available ? 'Dessert available' : 'Dessert hidden from customers' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/desserts/:id/sizes', requireAdmin, async (req, res) => {
  const label = (req.body.label || '').trim();
  const { price, recipe_multiplier } = req.body;

  if (!label || label.length > 30) {
    return res.status(400).json({ error: 'Size name is required (30 characters max)' });
  }
  if (typeof price !== 'number' || !(price >= 0)) {
    return res.status(400).json({ error: 'Price must be 0 or more' });
  }
  if (typeof recipe_multiplier !== 'number' || !(recipe_multiplier > 0)) {
    return res.status(400).json({ error: 'Recipe multiplier must be more than 0' });
  }

  try {
    await db.query(
      'INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier) VALUES (?, ?, ?, ?)',
      [req.params.id, label, Math.round(price * 100) / 100, recipe_multiplier]
    );
    res.status(201).json({ message: 'Size added' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That dessert already has a size with that name' });
    }
    if (err.code === 'ER_NO_REFERENCED_ROW_2') {
      return res.status(404).json({ error: 'Dessert not found' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Change a size's price and/or availability
app.patch('/api/sizes/:id', requireAdmin, async (req, res) => {
  const sets = [];
  const vals = [];

  if (req.body.price !== undefined) {
    if (typeof req.body.price !== 'number' || !(req.body.price >= 0)) {
      return res.status(400).json({ error: 'Price must be 0 or more' });
    }
    sets.push('price = ?');
    vals.push(Math.round(req.body.price * 100) / 100);
  }
  if (req.body.is_available !== undefined) {
    if (typeof req.body.is_available !== 'boolean') {
      return res.status(400).json({ error: 'is_available must be true or false' });
    }
    sets.push('is_available = ?');
    vals.push(req.body.is_available ? 1 : 0);
  }
  if (sets.length === 0) {
    return res.status(400).json({ error: 'Nothing to change' });
  } 

  try {
    const [r] = await db.query(
      'UPDATE dessert_size SET ' + sets.join(', ') + ' WHERE size_id = ?',
      [...vals, req.params.id]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Size not found' });
    res.json({ message: 'Size updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/customers', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM customer ORDER BY name');
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

const FILTERS = {
  open:    "status IN ('pending','baking','ready')",
  today:   "DATE(due_date) = CURDATE() AND status <> 'cancelled'",
  overdue: "due_date < NOW() AND status IN ('pending','baking','ready')",
  unpaid:  "status <> 'cancelled' AND balance > 0",
  refund:  "refund_due > 0",
  all:     "1 = 1"
};

app.get('/api/orders', async (req, res) => {
  const where = FILTERS[req.query.filter] || FILTERS.all;

  try {
    const [rows] = await db.query(
      `SELECT * FROM (
         SELECT o.order_id, c.name AS customer, o.due_date, o.status, o.total,
           CASE WHEN o.status = 'cancelled' THEN 0
                ELSE o.total - COALESCE(
                  (SELECT SUM(p.amount) FROM payment p WHERE p.order_id = o.order_id), 0)
           END AS balance,
           CASE WHEN o.status = 'cancelled'
                THEN GREATEST(COALESCE(
                  (SELECT SUM(p.amount) FROM payment p WHERE p.order_id = o.order_id), 0), 0)
                ELSE 0
           END AS refund_due
         FROM orders o
         JOIN customer c ON o.customer_id = c.customer_id
       ) AS t
       WHERE ${where}
       ORDER BY due_date`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/customers', async (req, res) => {
  const { name, phone = null, address = null } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }

  try {
    const [result] = await db.query(
      'INSERT INTO customer (name, phone, address) VALUES (?, ?, ?)',
      [name.trim(), phone, address]
    );
    res.status(201).json({ message: 'Customer added', customer_id: result.insertId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not add customer' });
  }
});

app.post('/api/orders', async (req, res) => {
  const {
  customer_id, due_date, fulfillment_type = 'pickup',
  discount_amount = 0, discount_note = null, items,
  delivery_address = null, delivery_fee = null
} = req.body;

  if (!customer_id || !due_date || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Customer, due date, and at least one dessert are required' });
  }
  if (items.some(i => !Number.isInteger(i.quantity) || i.quantity < 1)) {
    return res.status(400).json({ error: 'Quantities must be whole numbers of 1 or more' });
  }
  if (!['pickup', 'delivery'].includes(fulfillment_type)) {
  return res.status(400).json({ error: 'Fulfillment must be pickup or delivery' });
}

const isDelivery = fulfillment_type === 'delivery';
const fee = isDelivery ? Number(delivery_fee) : 0;
const address = isDelivery ? (delivery_address || '').trim() : null;

if (isDelivery && (delivery_fee === null || delivery_fee === '' || isNaN(fee) || fee < 0)) {
  return res.status(400).json({ error: 'A delivery fee is required for deliveries' });
}
if (isDelivery && !address) {
  return res.status(400).json({ error: 'A delivery address is required for deliveries' });
}

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const ids = items.map(i => i.dessert_id);
    const [desserts] = await conn.query(
      'SELECT dessert_id, price FROM dessert WHERE dessert_id IN (?)', [ids]
    );
    const prices = {};
    desserts.forEach(d => { prices[d.dessert_id] = Number(d.price); });

    if (items.some(i => prices[i.dessert_id] === undefined)) {
      throw new Error('Unknown dessert');
    }

    const subtotal = Math.round(
      items.reduce((sum, i) => sum + prices[i.dessert_id] * i.quantity, 0) * 100
    ) / 100;
    const total = Math.round((subtotal - discount_amount + fee) * 100) / 100;
    if (total < 0) throw new Error('Discount is larger than the subtotal');

    const [result] = await conn.query(
      `INSERT INTO orders
        (customer_id, user_id, due_date, fulfillment_type, delivery_address,
          delivery_fee, subtotal, discount_amount, discount_note, total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [customer_id, req.session.user.user_id, due_date, fulfillment_type, address, fee,
      subtotal, discount_amount, discount_note, total]
    );
    const rows = items.map(i => [result.insertId, i.dessert_id, i.quantity, prices[i.dessert_id]]);
    await conn.query(
      'INSERT INTO order_item (order_id, dessert_id, quantity, unit_price) VALUES ?', [rows]
    );

    await conn.commit();
    res.status(201).json({ message: 'Order saved', order_id: result.insertId });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(400).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// Everyone: change your own password
app.post('/api/me/password', async (req, res) => {
  const { current_password, new_password } = req.body;

  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Both passwords are required' });
  }
  if (new_password.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  if (new_password === current_password) {
    return res.status(400).json({ error: 'New password must be different' });
  }

  try {
    const [rows] = await db.query(
      'SELECT password_hash FROM user_account WHERE user_id = ?',
      [req.session.user.user_id]
    );

    let ok = false;
    try { ok = rows[0] && await bcrypt.compare(current_password, rows[0].password_hash); } catch { ok = false; }
    if (!ok) {
      return res.status(400).json({ error: 'Current password is wrong' });
    }

    const hash = await bcrypt.hash(new_password, 12);
    await db.query(
      'UPDATE user_account SET password_hash = ?, must_change_password = 0 WHERE user_id = ?',
      [hash, req.session.user.user_id]
    );
    req.session.user.must_change_password = false;
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// List all employees, with their login details if they have one
app.get('/api/staff', requireAdmin, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT e.employee_id, e.first_name, e.last_name, e.middle_initial,
              e.phone, e.job_title, e.hire_date, e.is_active,
              u.username, u.role
       FROM employee e
       LEFT JOIN user_account u ON u.user_id = e.user_id
       ORDER BY e.is_active DESC, e.last_name, e.first_name`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Add an employee, optionally with a login
app.post('/api/staff', requireAdmin, async (req, res) => {
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const jobTitle = (req.body.job_title || '').trim() || 'Staff';
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const wantsLogin = username !== '' || password !== '';

  if (!first || !last || !phone) {
    return res.status(400).json({ error: 'First name, last name, and phone are required' });
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return res.status(400).json({ error: 'Middle initial must be a single letter' });
  }
  if (wantsLogin) {
    if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
      return res.status(400).json({
        error: 'Username must be 3-50 characters: letters, numbers, . _ -'
      });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    let userId = null;
    if (wantsLogin) {
      const hash = await bcrypt.hash(password, 12);
      const [u] = await conn.query(
        "INSERT INTO user_account (username, password_hash, role, must_change_password) VALUES (?, ?, 'staff', 1)",
        [username, hash]
      );
      userId = u.insertId;
    }

    await conn.query(
      `INSERT INTO employee
         (user_id, last_name, first_name, middle_initial, phone, job_title, hire_date)
       VALUES (?, ?, ?, ?, ?, ?, CURDATE())`,
      [userId, last, first, mi || null, phone, jobTitle]
    );

    await conn.commit();
    res.status(201).json({
      message: wantsLogin
        ? 'Employee and login created. They must change the password at first login.'
        : 'Employee added (no login)'
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That username is already taken' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// Disable or re-enable an employee (and their login, if any)
app.patch('/api/staff/:id/active', requireAdmin, async (req, res) => {
  const { is_active } = req.body;
  if (typeof is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }

  try {
    const [rows] = await db.query(
      `SELECT e.user_id, u.role
       FROM employee e
       LEFT JOIN user_account u ON u.user_id = e.user_id
       WHERE e.employee_id = ?`,
      [req.params.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found' });
    }
    if (rows[0].role === 'admin') {
      return res.status(400).json({ error: 'Admin accounts cannot be disabled here' });
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        'UPDATE employee SET is_active = ? WHERE employee_id = ?',
        [is_active ? 1 : 0, req.params.id]
      );
      if (rows[0].user_id) {
        await conn.query(
          'UPDATE user_account SET is_active = ? WHERE user_id = ?',
          [is_active ? 1 : 0, rows[0].user_id]
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    res.json({ message: is_active ? 'Employee enabled' : 'Employee disabled' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Set a temporary password (they must change it at next login)
app.patch('/api/staff/:id/password', requireAdmin, async (req, res) => {
  const password = req.body.password || '';
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const [result] = await db.query(
      `UPDATE user_account u
       JOIN employee e ON e.user_id = u.user_id
       SET u.password_hash = ?, u.must_change_password = 1
       WHERE e.employee_id = ? AND u.role = 'staff'`,
      [hash, req.params.id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'No staff login found for that employee' });
    }
    res.json({ message: 'Temporary password set. They must change it at next login.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.listen(3000, () => {
  console.log('Running on http://localhost:3000');
});