require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const MySQLStore = require('express-mysql-session')(session);
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
// A flat delivery fee, kept on the server so the browser cannot set it.
const DELIVERY_FEE = Number(process.env.DELIVERY_FEE ?? 50);
const PAYMENT_METHODS = ['cash', 'gcash', 'bank transfer'];

const app = express();

const sessionStore = new MySQLStore({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  clearExpired: true,
  checkExpirationInterval: 15 * 60 * 1000,
  expiration: 8 * 60 * 60 * 1000,
  createDatabaseTable: true
});

app.use(express.json());
app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 }
}));

function round2(n) {
  return Math.round(n * 100) / 100;
}

function parseDueDate(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

// The account and, for a customer, their profile row.
async function loadMe(userId) {
  const [rows] = await db.query(
    `SELECT u.user_id, u.username, u.role, u.must_change_password,
            c.customer_id, c.last_name, c.first_name, c.middle_initial,
            c.phone, c.address
     FROM user_account u
     LEFT JOIN customer c ON c.user_id = u.user_id
     WHERE u.user_id = ?`,
    [userId]
  );
  if (rows.length === 0) return null;

  const r = rows[0];
  return {
    user_id: r.user_id,
    username: r.username,
    role: r.role,
    must_change_password: !!r.must_change_password,
    delivery_fee: DELIVERY_FEE,
    customer: r.customer_id === null ? null : {
      customer_id: r.customer_id,
      first_name: r.first_name,
      last_name: r.last_name,
      middle_initial: r.middle_initial,
      phone: r.phone,
      address: r.address
    }
  };
}

async function myCustomerId(userId) {
  const [rows] = await db.query(
    'SELECT customer_id FROM customer WHERE user_id = ?', [userId]
  );
  return rows.length ? rows[0].customer_id : null;
}

// Payments need an employee as recorded_by. A customer paying online is
// recorded against this store-side employee, never against a fake number.
async function onlineRecorderId(conn) {
  const [rows] = await conn.query(
    `SELECT employee_id FROM employee
     WHERE job_title = 'System' AND first_name = 'Online' AND last_name = 'Checkout'
     LIMIT 1`
  );
  if (rows.length) return rows[0].employee_id;
  const [r] = await conn.query(
    `INSERT INTO employee (user_id, last_name, first_name, phone, job_title, hire_date)
     VALUES (NULL, 'Checkout', 'Online', 'N/A', 'System', CURDATE())`
  );
  return r.insertId;
}

// The employee row of a logged-in staff or admin account.
async function myEmployeeId(userId, conn = db) {
  const [rows] = await conn.query(
    'SELECT employee_id FROM employee WHERE user_id = ? AND is_active = 1',
    [userId]
  );
  return rows.length ? rows[0].employee_id : null;
}

// ---------------------------------------------------------------------
// Public routes: login, logout, register
// ---------------------------------------------------------------------

app.post('/api/login', async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  try {
    const [rows] = await db.query(
      'SELECT user_id, username, password_hash, role, is_active FROM user_account WHERE username = ?',
      [username]
    );
    const user = rows[0];

    let ok = false;
    if (user) {
      try { ok = await bcrypt.compare(password, user.password_hash); } catch { ok = false; }
    }
    if (!ok || !user.is_active) {
      return res.status(401).json({ error: 'Wrong username or password' });
    }

    req.session.regenerate(async (err) => {
      if (err) return res.status(500).json({ error: 'Login failed' });
      req.session.user = { user_id: user.user_id };
      try {
        const me = await loadMe(user.user_id);
        res.json(me);
      } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Database error' });
      }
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

// A customer makes their own account and profile in one transaction.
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

    req.session.regenerate(async (err) => {
      if (err) {
        return res.status(201).json({ message: 'Account created. Please log in.' });
      }
      req.session.user = { user_id: u.insertId };
      try {
        res.status(201).json(await loadMe(u.insertId));
      } catch (e) {
        res.status(201).json({ message: 'Account created. Please log in.' });
      }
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

// ---------------------------------------------------------------------
// Everything below needs a logged-in account
// ---------------------------------------------------------------------

// The only paths a customer account may call. Role checks are repeated on
// the staff and admin routes as well.
const CUSTOMER_PATHS = [
  /^\/me$/,
  /^\/me\/password$/,
  /^\/menu$/,
  /^\/my\/orders$/,
  /^\/my\/orders\/\d+$/,
  /^\/orders$/,
  /^\/orders\/\d+\/(cancel|payments|discount)$/
];

app.use('/api', async (req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ error: 'Please log in' });
  }

  try {
    const [rows] = await db.query(
      'SELECT user_id, role, is_active, must_change_password FROM user_account WHERE user_id = ?',
      [req.session.user.user_id]
    );
    if (rows.length === 0 || !rows[0].is_active) {
      return req.session.destroy(() => res.status(401).json({ error: 'Please log in' }));
    }

    const role = rows[0].role;
    const mustChange = !!rows[0].must_change_password;
    req.session.user = { user_id: rows[0].user_id, role, must_change_password: mustChange };

    // While a password change is pending, only these two routes work
    if (mustChange && !['/me', '/me/password'].includes(req.path)) {
      return res.status(403).json({
        error: 'You must change your password first',
        code: 'PASSWORD_CHANGE_REQUIRED'
      });
    }

    if (role === 'customer' && !CUSTOMER_PATHS.some(re => re.test(req.path))) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

function requireStaff(req, res, next) {
  if (!['admin', 'staff'].includes(req.session.user.role)) {
    return res.status(403).json({ error: 'Staff only' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admins only' });
  }
  next();
}

app.get('/api/me', async (req, res) => {
  try {
    const me = await loadMe(req.session.user.user_id);
    if (!me) return res.status(401).json({ error: 'Please log in' });
    res.json(me);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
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
    if (rows[0]) {
      try { ok = await bcrypt.compare(current_password, rows[0].password_hash); } catch { ok = false; }
    }
    if (!ok) {
      return res.status(400).json({ error: 'Current password is wrong' });
    }

    const hash = await bcrypt.hash(new_password, 12);
    await db.query(
      'UPDATE user_account SET password_hash = ?, must_change_password = 0 WHERE user_id = ?',
      [hash, req.session.user.user_id]
    );
    req.session.user.must_change_password = false;
    res.json({ message: 'Password changed' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// The menu, nested: categories > desserts > sizes.
// Customers see only what is active and available; staff and admin see all.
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
        cat = {
          category_id: r.category_id,
          name: r.category,
          is_active: !!r.category_active,
          desserts: []
        };
        catById[r.category_id] = cat;
        cats.push(cat);
      }
      if (r.dessert_id === null) continue;
      if (!isStaff && !r.is_available) continue;

      let d = dessertById[r.dessert_id];
      if (!d) {
        d = {
          dessert_id: r.dessert_id,
          name: r.name,
          description: r.description,
          lead_time_days: r.lead_time_days,
          is_available: !!r.is_available,
          allergens: { contains: [], may_contain: [] },
          sizes: []
        };
        dessertById[r.dessert_id] = d;
        cat.desserts.push(d);
      }
      if (r.size_id === null) continue;
      if (!isStaff && !r.size_available) continue;
      d.sizes.push({
        size_id: r.size_id,
        label: r.label,
        price: r.price,
        is_available: !!r.size_available
      });
    }

    // Allergens are never stored on a dessert: they come through the recipe.
    // One ingredient that contains an allergen wins over "may contain".
    const [allergenRows] = await db.query(
      `SELECT r.dessert_id, a.allergen_id, a.name,
              MAX(CASE WHEN ia.kind = 'contains' THEN 1 ELSE 0 END) AS contains_it
       FROM recipe_item r
       JOIN ingredient_allergen ia ON ia.ingredient_id = r.ingredient_id
       JOIN allergen a ON a.allergen_id = ia.allergen_id
       GROUP BY r.dessert_id, a.allergen_id, a.name
       ORDER BY a.name`
    );
    for (const a of allergenRows) {
      const d = dessertById[a.dessert_id];
      if (!d) continue;
      const bucket = a.contains_it ? d.allergens.contains : d.allergens.may_contain;
      bucket.push(a.name);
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

// ---------------------------------------------------------------------
// Customer orders
// ---------------------------------------------------------------------

const ORDER_SUMMARY = `
  SELECT o.order_id, o.created_at, o.due_date, o.status, o.fulfillment_type,
         o.delivery_address, o.delivery_fee, o.subtotal, o.discount_amount,
         o.discount_note, o.total,
         COALESCE((SELECT SUM(p.amount) FROM payment p
                   WHERE p.order_id = o.order_id), 0) AS paid
  FROM orders o`;

async function itemsForOrders(orderIds, conn = db) {
  if (orderIds.length === 0) return {};
  const [rows] = await conn.query(
    `SELECT oi.order_item_id, oi.order_id, oi.size_id, oi.quantity, oi.unit_price,
            oi.note, s.label, d.name AS dessert,
            (oi.quantity * oi.unit_price) AS line_total
     FROM order_item oi
     JOIN dessert_size s ON s.size_id = oi.size_id
     JOIN dessert d ON d.dessert_id = s.dessert_id
     WHERE oi.order_id IN (?)
     ORDER BY oi.order_item_id`,
    [orderIds]
  );
  const byOrder = {};
  for (const r of rows) {
    if (!byOrder[r.order_id]) byOrder[r.order_id] = [];
    byOrder[r.order_id].push(r);
  }
  return byOrder;
}

app.get('/api/my/orders', async (req, res) => {
  try {
    const customerId = await myCustomerId(req.session.user.user_id);
    if (!customerId) return res.status(404).json({ error: 'No customer profile for this account' });

    const [orders] = await db.query(
      ORDER_SUMMARY + ' WHERE o.customer_id = ? ORDER BY o.created_at DESC, o.order_id DESC',
      [customerId]
    );
    const items = await itemsForOrders(orders.map(o => o.order_id));
    res.json(orders.map(o => ({ ...o, items: items[o.order_id] || [] })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// One order of the logged-in customer, with items, payments and history.
async function sendOrderDetail(req, res) {
  try {
    const customerId = await myCustomerId(req.session.user.user_id);
    if (!customerId) return res.status(404).json({ error: 'No customer profile for this account' });

    const [orders] = await db.query(
      ORDER_SUMMARY + ' WHERE o.order_id = ? AND o.customer_id = ?',
      [req.params.id, customerId]
    );
    if (orders.length === 0) return res.status(404).json({ error: 'Order not found' });

    const order = orders[0];
    const items = await itemsForOrders([order.order_id]);

    const [payments] = await db.query(
      `SELECT payment_id, amount, payment_method AS method, paid_date
       FROM payment WHERE order_id = ? ORDER BY paid_date, payment_id`,
      [order.order_id]
    );
    const [history] = await db.query(
      `SELECT status, changed_at FROM order_status_history
       WHERE order_id = ? ORDER BY changed_at, history_id`,
      [order.order_id]
    );

    const paid = round2(Number(order.paid));
    res.json({
      ...order,
      items: items[order.order_id] || [],
      payments,
      history,
      balance: order.status === 'cancelled' ? 0 : round2(Number(order.total) - paid)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
}

app.get('/api/my/orders/:id', sendOrderDetail);

// A customer places an order from a cart. Prices, totals, the customer and
// the status all come from the server, never from the browser.
app.post('/api/orders', async (req, res) => {
  const { items, fulfillment_type = 'pickup' } = req.body;
  const dueDate = parseDueDate(req.body.due_date);

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Your cart is empty' });
  }
  if (items.length > 50) {
    return res.status(400).json({ error: 'Too many lines in one order (50 max)' });
  }
  for (const i of items) {
    if (!Number.isInteger(i.size_id) || i.size_id < 1) {
      return res.status(400).json({ error: 'Each line needs a valid size' });
    }
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 100) {
      return res.status(400).json({ error: 'Quantities must be whole numbers from 1 to 100' });
    }
    if (i.note !== undefined && i.note !== null && typeof i.note !== 'string') {
      return res.status(400).json({ error: 'A note must be text' });
    }
    if (typeof i.note === 'string' && i.note.trim().length > 255) {
      return res.status(400).json({ error: 'A note is too long (255 characters max)' });
    }
  }
  if (!['pickup', 'delivery'].includes(fulfillment_type)) {
    return res.status(400).json({ error: 'Fulfillment must be pickup or delivery' });
  }
  if (!dueDate) {
    return res.status(400).json({ error: 'Choose when you need the order' });
  }
  if (dueDate.getTime() <= Date.now()) {
    return res.status(400).json({ error: 'The date you need it must be in the future' });
  }

  const isDelivery = fulfillment_type === 'delivery';
  const fee = isDelivery ? round2(DELIVERY_FEE) : 0;
  const isCustomer = req.session.user.role === 'customer';

  const conn = await db.getConnection();
  try {
    // A customer orders for themselves. Staff and admin order for the customer
    // they name, and the order stores them as the handler.
    let customerId;
    let handledBy = null;

    if (isCustomer) {
      customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId) {
        return res.status(403).json({ error: 'Only a customer account can place an order' });
      }
    } else {
      const wanted = Number(req.body.customer_id);
      if (!Number.isInteger(wanted) || wanted < 1) {
        return res.status(400).json({ error: 'Choose the customer for this order' });
      }
      const [c] = await conn.query(
        'SELECT customer_id FROM customer WHERE customer_id = ?', [wanted]
      );
      if (c.length === 0) {
        return res.status(404).json({ error: 'Customer not found' });
      }
      customerId = wanted;
      handledBy = await myEmployeeId(req.session.user.user_id, conn);
      if (!handledBy) {
        return res.status(400).json({ error: 'This account has no active employee record' });
      }
    }

    let address = null;
    if (isDelivery) {
      address = (req.body.delivery_address || '').trim();
      if (!address) {
        const [c] = await conn.query(
          'SELECT address FROM customer WHERE customer_id = ?', [customerId]
        );
        address = (c.length && c[0].address) ? c[0].address.trim() : '';
      }
      if (!address) {
        return res.status(400).json({ error: 'A delivery address is required' });
      }
      if (address.length > 255) {
        return res.status(400).json({ error: 'The delivery address is too long (255 characters max)' });
      }
    }

    await conn.beginTransaction();

    const sizeIds = [...new Set(items.map(i => i.size_id))];
    const [sizes] = await conn.query(
      `SELECT s.size_id, s.price, s.is_available AS size_available,
              d.dessert_id, d.name, d.lead_time_days, d.is_available,
              c.is_active AS category_active
       FROM dessert_size s
       JOIN dessert d ON d.dessert_id = s.dessert_id
       JOIN category c ON c.category_id = d.category_id
       WHERE s.size_id IN (?)`,
      [sizeIds]
    );
    const byId = {};
    for (const s of sizes) byId[s.size_id] = s;

    let maxLead = 0;
    for (const i of items) {
      const s = byId[i.size_id];
      if (!s) throw new Error('One dessert on your cart no longer exists');
      if (!s.is_available || !s.size_available || !s.category_active) {
        throw new Error(s.name + ' is not available right now');
      }
      maxLead = Math.max(maxLead, Number(s.lead_time_days));
    }

    const earliest = Date.now() + maxLead * 24 * 60 * 60 * 1000;
    if (dueDate.getTime() < earliest) {
      throw new Error(maxLead + ' day(s) of notice are needed for this order');
    }

    let subtotal = 0;
    for (const i of items) {
      subtotal += Number(byId[i.size_id].price) * i.quantity;
    }
    subtotal = round2(subtotal);
    const total = round2(subtotal + fee);

    const [result] = await conn.query(
      `INSERT INTO orders
         (customer_id, handled_by, discount_id, due_date, status, fulfillment_type,
          delivery_address, delivery_fee, subtotal, discount_amount, total)
       VALUES (?, ?, NULL, ?, 'pending', ?, ?, ?, ?, 0, ?)`,
      [customerId, handledBy, dueDate, fulfillment_type, address, fee, subtotal, total]
    );

    const rows = items.map(i => [
      result.insertId,
      i.size_id,
      i.quantity,
      round2(Number(byId[i.size_id].price)),
      (typeof i.note === 'string' && i.note.trim()) ? i.note.trim() : null
    ]);
    await conn.query(
      'INSERT INTO order_item (order_id, size_id, quantity, unit_price, note) VALUES ?',
      [rows]
    );

    await conn.query(
      `INSERT INTO order_status_history (order_id, changed_by, status)
       VALUES (?, ?, 'pending')`,
      [result.insertId, req.session.user.user_id]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Order placed',
      order_id: result.insertId,
      status: 'pending',
      subtotal,
      delivery_fee: fee,
      total
    });
  } catch (err) {
    await conn.rollback();
    if (err.message && !err.sqlState) {
      return res.status(400).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// A customer cancels their own order, but only while it is still 'pending'.
app.post('/api/orders/:id/cancel', async (req, res) => {
  const isCustomer = req.session.user.role === 'customer';

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT order_id, customer_id, status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }

    const order = rows[0];
    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return res.status(404).json({ error: 'Order not found' });
      }
    }
    if (order.status === 'cancelled') {
      await conn.rollback();
      return res.status(400).json({ error: 'This order is already cancelled' });
    }
    if (order.status !== 'pending') {
      await conn.rollback();
      return res.status(400).json({
        error: 'Only a pending order can be cancelled. Please call the shop.'
      });
    }

    await conn.query("UPDATE orders SET status = 'cancelled' WHERE order_id = ?", [order.order_id]);
    await conn.query(
      `INSERT INTO order_status_history (order_id, changed_by, status)
       VALUES (?, ?, 'cancelled')`,
      [order.order_id, req.session.user.user_id]
    );

    await conn.commit();
    res.json({ message: 'Order cancelled' });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// Record money received. A customer may pay their own order; staff and admin
// may record a payment for any order.
app.post('/api/orders/:id/payments', async (req, res) => {
  const method = req.body.method || 'cash';
  const amount = round2(Number(req.body.amount));
  const isCustomer = req.session.user.role === 'customer';

  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Amount must be more than 0' });
  }
  if (!PAYMENT_METHODS.includes(method)) {
    return res.status(400).json({ error: 'Payment method must be cash, gcash or bank transfer' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT order_id, customer_id, status, total FROM orders
       WHERE order_id = ? FOR UPDATE`,
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }

    const order = rows[0];
    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return res.status(404).json({ error: 'Order not found' });
      }
    }
    if (order.status === 'cancelled') {
      await conn.rollback();
      return res.status(400).json({ error: 'This order is cancelled. No new payments.' });
    }

    const [paidRows] = await conn.query(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payment WHERE order_id = ?',
      [order.order_id]
    );
    const balance = round2(Number(order.total) - Number(paidRows[0].paid));
    if (balance <= 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'This order is already fully paid' });
    }
    if (amount > balance) {
      await conn.rollback();
      return res.status(400).json({ error: 'Payment is more than the balance (PHP ' + balance.toFixed(2) + ')' });
    }

    let recordedBy;
    if (isCustomer) {
      recordedBy = await onlineRecorderId(conn);
    } else {
      const [emp] = await conn.query(
        'SELECT employee_id FROM employee WHERE user_id = ? AND is_active = 1',
        [req.session.user.user_id]
      );
      if (emp.length === 0) {
        await conn.rollback();
        return res.status(400).json({ error: 'This account has no employee record' });
      }
      recordedBy = emp[0].employee_id;
    }

    await conn.query(
      `INSERT INTO payment (order_id, recorded_by, amount, payment_method, paid_date)
       VALUES (?, ?, ?, ?, CURDATE())`,
      [order.order_id, recordedBy, amount, method]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Payment recorded',
      amount,
      balance: round2(balance - amount)
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Staff and admin
// ---------------------------------------------------------------------

// Money is summed in one place so every screen and filter agrees.
const PAID_EXPR = `(SELECT COALESCE(SUM(p.amount), 0) FROM payment p
                    WHERE p.order_id = o.order_id)`;

// The schema's six statuses, and the only moves a staff member may make.
// A cancelled order (by a customer or by staff) stays cancelled.
const NEXT_STATUS = {
  draft: ['pending', 'cancelled'],
  pending: ['baking', 'cancelled'],
  baking: ['ready', 'cancelled'],
  ready: ['completed', 'cancelled'],
  completed: [],
  cancelled: []
};
const ALL_STATUSES = Object.keys(NEXT_STATUS);

// A short name for a customer row, with or without a login.
function fullName(r, mi) {
  return [r.first_name, mi ? mi + '.' : '', r.last_name].filter(Boolean).join(' ');
}

// The staff order list: one row per order, with the customer and the money.
app.get('/api/orders', requireStaff, async (req, res) => {
  const filter = typeof req.query.filter === 'string' ? req.query.filter : 'open';
  const filters = {
    open: "o.status IN ('pending', 'baking', 'ready')",
    today: "DATE(o.due_date) = CURDATE() AND o.status NOT IN ('completed', 'cancelled')",
    overdue: `o.due_date < NOW() AND o.status IN ('pending', 'baking', 'ready')`,
    unpaid: `o.status <> 'cancelled' AND o.total - ${PAID_EXPR} > 0.004`,
    refund: `o.total - ${PAID_EXPR} < -0.004`,
    all: '1 = 1'
  };
  if (!filters[filter]) {
    return res.status(400).json({ error: 'Unknown filter. Use open, today, overdue, unpaid, refund or all.' });
  }

  try {
    const [rows] = await db.query(
      `SELECT o.order_id, o.created_at, o.due_date, o.status, o.fulfillment_type,
              o.total, ${PAID_EXPR} AS paid,
              c.customer_id, c.first_name, c.last_name, c.middle_initial, c.phone
       FROM orders o
       JOIN customer c ON c.customer_id = o.customer_id
       WHERE ${filters[filter]}
       ORDER BY o.due_date, o.order_id`
    );
    res.json(rows.map(r => ({
      ...r,
      customer_name: fullName(r, r.middle_initial),
      balance: round2(Number(r.total) - Number(r.paid))
    })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// The staff view of one order: everything a customer sees, plus contact
// details and who recorded each payment.
app.get('/api/orders/:id', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT o.order_id, o.created_at, o.due_date, o.status, o.fulfillment_type,
              o.delivery_address, o.delivery_fee, o.subtotal, o.discount_amount,
              o.discount_note, o.total,
              COALESCE((SELECT SUM(p.amount) FROM payment p
                        WHERE p.order_id = o.order_id), 0) AS paid,
              c.customer_id, c.first_name, c.last_name, c.middle_initial,
              c.phone, c.address, c.user_id,
              e.employee_id AS handler_id, e.first_name AS handler_first,
              e.last_name AS handler_last
       FROM orders o
       JOIN customer c ON c.customer_id = o.customer_id
       LEFT JOIN employee e ON e.employee_id = o.handled_by
       WHERE o.order_id = ?`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    const order = rows[0];

    const items = await itemsForOrders([order.order_id]);

    const [payments] = await db.query(
      `SELECT p.payment_id, p.amount, p.payment_method AS method, p.paid_date,
              p.recorded_by, e.first_name, e.last_name
       FROM payment p
       LEFT JOIN employee e ON e.employee_id = p.recorded_by
       WHERE p.order_id = ? ORDER BY p.paid_date, p.payment_id`,
      [order.order_id]
    );
    const [history] = await db.query(
      `SELECT h.status, h.changed_at, h.changed_by, u.username AS changed_by_name
       FROM order_status_history h
       LEFT JOIN user_account u ON u.user_id = h.changed_by
       WHERE h.order_id = ? ORDER BY h.changed_at, h.history_id`,
      [order.order_id]
    );

    const paid = round2(Number(order.paid));
    res.json({
      ...order,
      customer_name: fullName(order, order.middle_initial),
      items: items[order.order_id] || [],
      payments,
      history,
      next_statuses: NEXT_STATUS[order.status] || [],
      balance: order.status === 'cancelled' ? 0 : round2(Number(order.total) - paid)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Move an order through the statuses. Every change goes in the history.
app.patch('/api/orders/:id/status', requireStaff, async (req, res) => {
  const wanted = req.body.status;
  if (!ALL_STATUSES.includes(wanted)) {
    return res.status(400).json({
      error: 'Status must be one of: ' + ALL_STATUSES.join(', ')
    });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT order_id, status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }

    const now = rows[0].status;
    if (now === wanted) {
      await conn.rollback();
      return res.status(400).json({ error: 'This order is already ' + now });
    }
    if (!(NEXT_STATUS[now] || []).includes(wanted)) {
      await conn.rollback();
      return res.status(400).json({
        error: now === 'cancelled'
          ? 'A cancelled order stays cancelled'
          : 'A ' + now + ' order cannot become ' + wanted
      });
    }

    await conn.query('UPDATE orders SET status = ? WHERE order_id = ?', [wanted, req.params.id]);
    await conn.query(
      `INSERT INTO order_status_history (order_id, changed_by, status)
       VALUES (?, ?, ?)`,
      [req.params.id, req.session.user.user_id, wanted]
    );

    await conn.commit();
    res.json({ message: 'Order is now ' + wanted, status: wanted });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// Give money back on a cancelled order. Stored as a negative payment.
app.post('/api/orders/:id/refunds', requireAdmin, async (req, res) => {
  const method = req.body.method || 'cash';
  const amount = round2(Number(req.body.amount));

  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Refund amount must be more than 0' });
  }
  if (!PAYMENT_METHODS.includes(method)) {
    return res.status(400).json({ error: 'Refund method must be cash, gcash or bank transfer' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT order_id, status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }
    if (rows[0].status !== 'cancelled') {
      await conn.rollback();
      return res.status(400).json({ error: 'Only a cancelled order can be refunded' });
    }

    const [paidRows] = await conn.query(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payment WHERE order_id = ?',
      [rows[0].order_id]
    );
    const paid = round2(Number(paidRows[0].paid));
    if (paid <= 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Nothing was paid on this order' });
    }
    if (amount > paid) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Refund is more than what was paid (PHP ' + paid.toFixed(2) + ')'
      });
    }

    const recordedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!recordedBy) {
      await conn.rollback();
      return res.status(400).json({ error: 'This account has no active employee record' });
    }

    await conn.query(
      `INSERT INTO payment (order_id, recorded_by, amount, payment_method, paid_date)
       VALUES (?, ?, ?, ?, CURDATE())`,
      [rows[0].order_id, recordedBy, -amount, method]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Refund recorded',
      amount,
      still_owed_back: round2(Math.max(0, paid - amount))
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Customers (including walk-ins and phone orders)
// ---------------------------------------------------------------------

app.get('/api/customers', requireStaff, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  try {
    const params = [];
    let where = '1 = 1';
    if (q) {
      where = '(c.first_name LIKE ? OR c.last_name LIKE ? OR c.phone LIKE ?)';
      params.push('%' + q + '%', '%' + q + '%', '%' + q + '%');
    }
    const [rows] = await db.query(
      `SELECT c.customer_id, c.user_id, c.first_name, c.last_name, c.middle_initial,
              c.phone, c.address, u.username
       FROM customer c
       LEFT JOIN user_account u ON u.user_id = c.user_id
       WHERE ${where}
       ORDER BY c.last_name, c.first_name, c.customer_id`,
      params
    );
    res.json(rows.map(r => ({ ...r, name: fullName(r, r.middle_initial) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// A counter or phone customer. No login is needed, so user_id stays NULL.
app.post('/api/customers', requireStaff, async (req, res) => {
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const address = (req.body.address || '').trim() || null;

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

  try {
    const [r] = await db.query(
      `INSERT INTO customer (user_id, last_name, first_name, middle_initial, phone, address)
       VALUES (NULL, ?, ?, ?, ?, ?)`,
      [last, first, mi || null, phone, address]
    );
    res.status(201).json({
      message: 'Customer added',
      customer_id: r.insertId,
      name: fullName({ first_name: first, last_name: last }, mi),
      first_name: first,
      last_name: last,
      middle_initial: mi || null,
      phone,
      address
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------
// Menu editing (admin only)
// ---------------------------------------------------------------------

const MAX_PRICE = 99999999.99;

function cleanName(value, max, label) {
  if (typeof value !== 'string') return { error: label + ' is required' };
  const s = value.trim();
  if (!s) return { error: label + ' is required' };
  if (s.length > max) return { error: label + ' is too long (' + max + ' characters max)' };
  return { value: s };
}

function cleanPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) {
    return { error: 'Price must be 0 or more' };
  }
  return { value: round2(n) };
}

function cleanMultiplier(value) {
  const n = value === undefined || value === null || value === '' ? 1 : Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 9999.99) {
    return { error: 'Recipe multiplier must be more than 0' };
  }
  return { value: Math.round(n * 100) / 100 };
}

app.post('/api/categories', requireAdmin, async (req, res) => {
  const name = cleanName(req.body.name, 50, 'Category name');
  if (name.error) return res.status(400).json({ error: name.error });

  try {
    const [r] = await db.query('INSERT INTO category (name) VALUES (?)', [name.value]);
    res.status(201).json({ message: 'Category added', category_id: r.insertId, name: name.value });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That category name is already used' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.patch('/api/categories/:id', requireAdmin, async (req, res) => {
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

// A new dessert comes with its first size, or several sizes at once.
app.post('/api/desserts', requireAdmin, async (req, res) => {
  const name = cleanName(req.body.name, 100, 'Dessert name');
  if (name.error) return res.status(400).json({ error: name.error });

  const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
  if (description.length > 500) {
    return res.status(400).json({ error: 'Description is too long (500 characters max)' });
  }
  const lead = req.body.lead_time_days === undefined ? 0 : Number(req.body.lead_time_days);
  if (!Number.isInteger(lead) || lead < 0 || lead > 32767) {
    return res.status(400).json({ error: 'Lead time must be a whole number of days, 0 or more' });
  }
  const categoryId = Number(req.body.category_id);
  if (!Number.isInteger(categoryId) || categoryId < 1) {
    return res.status(400).json({ error: 'Choose a category' });
  }

  const sizes = Array.isArray(req.body.sizes) ? req.body.sizes : [];
  if (sizes.length === 0) {
    return res.status(400).json({ error: 'Add at least one size' });
  }
  if (sizes.length > 20) {
    return res.status(400).json({ error: 'Too many sizes (20 max)' });
  }

  const labels = new Set();
  const cleanSizes = [];
  for (const s of sizes) {
    const label = cleanName(s.label, 30, 'Size label');
    if (label.error) return res.status(400).json({ error: label.error });
    const key = label.value.toLowerCase();
    if (labels.has(key)) {
      return res.status(400).json({ error: 'Size labels must be different on one dessert' });
    }
    labels.add(key);

    const price = cleanPrice(s.price);
    if (price.error) return res.status(400).json({ error: price.error });
    const mult = cleanMultiplier(s.recipe_multiplier);
    if (mult.error) return res.status(400).json({ error: mult.error });

    cleanSizes.push({ label: label.value, price: price.value, mult: mult.value });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [cat] = await conn.query(
      'SELECT category_id FROM category WHERE category_id = ?', [categoryId]
    );
    if (cat.length === 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Choose a category that exists' });
    }

    const [d] = await conn.query(
      `INSERT INTO dessert (category_id, name, description, lead_time_days)
       VALUES (?, ?, ?, ?)`,
      [categoryId, name.value, description || null, lead]
    );
    const rows = cleanSizes.map(s => [d.insertId, s.label, s.price, s.mult]);
    await conn.query(
      'INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier) VALUES ?',
      [rows]
    );

    await conn.commit();
    res.status(201).json({ message: 'Dessert added', dessert_id: d.insertId, name: name.value });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That dessert name or size label is already used' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

app.post('/api/desserts/:id/sizes', requireAdmin, async (req, res) => {
  const label = cleanName(req.body.label, 30, 'Size label');
  if (label.error) return res.status(400).json({ error: label.error });
  const price = cleanPrice(req.body.price);
  if (price.error) return res.status(400).json({ error: price.error });
  const mult = cleanMultiplier(req.body.recipe_multiplier);
  if (mult.error) return res.status(400).json({ error: mult.error });

  try {
    const [d] = await db.query(
      'SELECT dessert_id FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return res.status(404).json({ error: 'Dessert not found' });

    const [r] = await db.query(
      `INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier)
       VALUES (?, ?, ?, ?)`,
      [d[0].dessert_id, label.value, price.value, mult.value]
    );
    res.status(201).json({ message: 'Size added', size_id: r.insertId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That size label is already used on this dessert' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.patch('/api/sizes/:id', requireAdmin, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.price !== undefined) {
    const price = cleanPrice(req.body.price);
    if (price.error) return res.status(400).json({ error: price.error });
    sets.push('price = ?');
    params.push(price.value);
  }
  if (req.body.is_available !== undefined) {
    if (typeof req.body.is_available !== 'boolean') {
      return res.status(400).json({ error: 'is_available must be true or false' });
    }
    sets.push('is_available = ?');
    params.push(req.body.is_available ? 1 : 0);
  }
  if (sets.length === 0) {
    return res.status(400).json({ error: 'Send a price or is_available' });
  }

  params.push(req.params.id);
  try {
    const [r] = await db.query(
      `UPDATE dessert_size SET ${sets.join(', ')} WHERE size_id = ?`, params
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Size not found' });
    res.json({ message: 'Size updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------
// Staff accounts (admin only)
// ---------------------------------------------------------------------

app.get('/api/staff', requireAdmin, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT e.employee_id, e.first_name, e.last_name, e.middle_initial,
              e.phone, e.job_title, e.hire_date, e.is_active,
              u.user_id, u.username, u.role, u.is_active AS login_active,
              u.must_change_password
       FROM employee e
       LEFT JOIN user_account u ON u.user_id = e.user_id
       ORDER BY e.is_active DESC, e.last_name, e.first_name`
    );
    res.json(rows.map(r => ({ ...r, name: fullName(r, r.middle_initial) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Add an employee. With a username and password this also makes a staff login
// that must be changed at first use.
app.post('/api/staff', requireAdmin, async (req, res) => {
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const jobTitle = (req.body.job_title || '').trim();
  const hireDate = (req.body.hire_date || '').trim();
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';

  if (!first || !last || first.length > 50 || last.length > 50) {
    return res.status(400).json({ error: 'First and last name are required (50 characters max each)' });
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return res.status(400).json({ error: 'Middle initial must be a single letter' });
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid phone number' });
  }
  if (!jobTitle || jobTitle.length > 50) {
    return res.status(400).json({ error: 'Job title is required (50 characters max)' });
  }
  if (hireDate && !parseDueDate(hireDate)) {
    return res.status(400).json({ error: 'Hire date must be a date' });
  }
  if (!username && !password) {
    // An employee with no login at all. That is allowed by the schema.
  } else if (!username || !password) {
    return res.status(400).json({ error: 'A login needs both a username and a password' });
  } else {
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
    if (username) {
      const hash = await bcrypt.hash(password, 12);
      const [u] = await conn.query(
        `INSERT INTO user_account (username, password_hash, role, must_change_password)
         VALUES (?, ?, 'staff', 1)`,
        [username, hash]
      );
      userId = u.insertId;
    }

    const [e] = await conn.query(
      `INSERT INTO employee (user_id, last_name, first_name, middle_initial, phone,
                            job_title, hire_date)
       VALUES (?, ?, ?, ?, ?, ?, ${hireDate ? '?' : 'CURDATE()'})`,
      hireDate
        ? [userId, last, first, mi || null, phone, jobTitle, hireDate]
        : [userId, last, first, mi || null, phone, jobTitle]
    );

    await conn.commit();
    res.status(201).json({
      message: username ? 'Employee added with a login' : 'Employee added',
      employee_id: e.insertId,
      user_id: userId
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

// Disable or re-enable the employee and their login together.
app.patch('/api/staff/:id', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT e.employee_id, e.user_id, u.role FROM employee e
       LEFT JOIN user_account u ON u.user_id = e.user_id
       WHERE e.employee_id = ? FOR UPDATE`,
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Employee not found' });
    }

    const emp = rows[0];
    if (!req.body.is_active && emp.role === 'admin') {
      await conn.rollback();
      return res.status(400).json({ error: 'An admin account cannot be disabled here' });
    }

    await conn.query(
      'UPDATE employee SET is_active = ? WHERE employee_id = ?',
      [req.body.is_active ? 1 : 0, emp.employee_id]
    );
    if (emp.user_id) {
      await conn.query(
        'UPDATE user_account SET is_active = ? WHERE user_id = ?',
        [req.body.is_active ? 1 : 0, emp.user_id]
      );
    }

    await conn.commit();
    res.json({
      message: req.body.is_active ? 'Employee enabled' : 'Employee disabled',
      is_active: req.body.is_active
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// Set a temporary password. The holder must change it at the next login.
app.post('/api/staff/:id/password', requireAdmin, async (req, res) => {
  const password = req.body.password || '';
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  try {
    const [rows] = await db.query(
      'SELECT employee_id, user_id FROM employee WHERE employee_id = ?',
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Employee not found' });
    if (!rows[0].user_id) {
      return res.status(400).json({ error: 'This employee has no login' });
    }

    const hash = await bcrypt.hash(password, 12);
    await db.query(
      'UPDATE user_account SET password_hash = ?, must_change_password = 1 WHERE user_id = ?',
      [hash, rows[0].user_id]
    );
    res.json({ message: 'Temporary password set. They must change it at login.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------
// Ingredients, recipes and allergens (staff and admin)
// ---------------------------------------------------------------------

const UNITS = ['g', 'kg', 'ml', 'l', 'pc'];
const MOVE_REASONS = ['restock', 'waste', 'adjustment'];

function cleanUnit(value) {
  if (typeof value !== 'string' || !UNITS.includes(value.trim())) {
    return { error: 'Unit must be one of: ' + UNITS.join(', ') };
  }
  return { value: value.trim() };
}

// Amounts in the schema have 3 decimals.
function cleanAmount(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 9999999.999) {
    return { error: label + ' must be more than 0' };
  }
  return { value: Math.round(n * 1000) / 1000 };
}

function cleanReorder(value) {
  const n = value === undefined || value === null || value === '' ? 0 : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 9999999.999) {
    return { error: 'Reorder level must be 0 or more' };
  }
  return { value: Math.round(n * 1000) / 1000 };
}

// Money in the schema has 2 decimals. An ingredient's unit cost is it.
function cleanMoney(value, label) {
  const n = value === undefined || value === null || value === '' ? 0 : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 99999999.99) {
    return { error: label + ' must be 0 or more' };
  }
  return { value: Math.round(n * 100) / 100 };
}

// Current stock is always the sum of the log, never a stored number.
const STOCK_EXPR = `COALESCE((SELECT SUM(m.quantity_change)
  FROM stock_movement m WHERE m.ingredient_id = i.ingredient_id), 0)`;

app.get('/api/ingredients', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT i.ingredient_id, i.name, i.unit, i.reorder_level, i.unit_cost,
              i.is_active, ${STOCK_EXPR} AS stock
       FROM ingredient i
       ORDER BY i.is_active DESC, i.name`
    );
    const [alls] = await db.query(
      `SELECT ia.ingredient_id, ia.allergen_id, ia.kind, a.name
       FROM ingredient_allergen ia
       JOIN allergen a ON a.allergen_id = ia.allergen_id
       ORDER BY a.name`
    );
    const byIngredient = {};
    for (const a of alls) {
      if (!byIngredient[a.ingredient_id]) byIngredient[a.ingredient_id] = [];
      byIngredient[a.ingredient_id].push(a);
    }

    res.json(rows.map(r => {
      const stock = Number(r.stock);
      return {
        ...r,
        stock,
        low: stock <= Number(r.reorder_level),
        allergens: byIngredient[r.ingredient_id] || []
      };
    }));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/ingredients', requireStaff, async (req, res) => {
  const name = cleanName(req.body.name, 100, 'Ingredient name');
  if (name.error) return res.status(400).json({ error: name.error });
  const unit = cleanUnit(req.body.unit);
  if (unit.error) return res.status(400).json({ error: unit.error });
  const reorder = cleanReorder(req.body.reorder_level);
  if (reorder.error) return res.status(400).json({ error: reorder.error });
  const cost = cleanMoney(req.body.unit_cost, 'Unit cost');
  if (cost.error) return res.status(400).json({ error: cost.error });

  try {
    const [r] = await db.query(
      `INSERT INTO ingredient (name, unit, reorder_level, unit_cost)
       VALUES (?, ?, ?, ?)`,
      [name.value, unit.value, reorder.value, cost.value]
    );
    res.status(201).json({
      message: 'Ingredient added',
      ingredient_id: r.insertId,
      name: name.value
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That ingredient name is already used' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Edit the name, unit, reorder level or unit cost, or set it inactive.
// Ingredients are never deleted, because the stock log points at them.
app.patch('/api/ingredients/:id', requireStaff, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.name !== undefined) {
    const name = cleanName(req.body.name, 100, 'Ingredient name');
    if (name.error) return res.status(400).json({ error: name.error });
    sets.push('name = ?');
    params.push(name.value);
  }
  if (req.body.unit !== undefined) {
    const unit = cleanUnit(req.body.unit);
    if (unit.error) return res.status(400).json({ error: unit.error });
    sets.push('unit = ?');
    params.push(unit.value);
  }
  if (req.body.reorder_level !== undefined) {
    const reorder = cleanReorder(req.body.reorder_level);
    if (reorder.error) return res.status(400).json({ error: reorder.error });
    sets.push('reorder_level = ?');
    params.push(reorder.value);
  }
  if (req.body.unit_cost !== undefined) {
    const cost = cleanMoney(req.body.unit_cost, 'Unit cost');
    if (cost.error) return res.status(400).json({ error: cost.error });
    sets.push('unit_cost = ?');
    params.push(cost.value);
  }
  if (req.body.is_active !== undefined) {
    if (typeof req.body.is_active !== 'boolean') {
      return res.status(400).json({ error: 'is_active must be true or false' });
    }
    sets.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }
  if (sets.length === 0) {
    return res.status(400).json({
      error: 'Send a name, unit, reorder level, unit cost or is_active'
    });
  }

  params.push(req.params.id);
  try {
    const [r] = await db.query(
      `UPDATE ingredient SET ${sets.join(', ')} WHERE ingredient_id = ?`, params
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Ingredient not found' });
    res.json({ message: 'Ingredient updated' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That ingredient name is already used' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// The stock log of one ingredient, newest last.
app.get('/api/ingredients/:id/stock', requireStaff, async (req, res) => {
  try {
    const [ing] = await db.query(
      `SELECT i.ingredient_id, i.name, i.unit, i.reorder_level, i.is_active,
              ${STOCK_EXPR} AS stock
       FROM ingredient i WHERE i.ingredient_id = ?`,
      [req.params.id]
    );
    if (ing.length === 0) return res.status(404).json({ error: 'Ingredient not found' });

    const [moves] = await db.query(
      `SELECT m.movement_id, m.quantity_change, m.reason, m.note, m.created_at,
              m.order_id, e.first_name, e.last_name
       FROM stock_movement m
       LEFT JOIN employee e ON e.employee_id = m.logged_by
       WHERE m.ingredient_id = ?
       ORDER BY m.created_at, m.movement_id`,
      [req.params.id]
    );

    const stock = Number(ing[0].stock);
    res.json({
      ...ing[0],
      stock,
      low: stock <= Number(ing[0].reorder_level),
      movements: moves.map(m => ({
        ...m,
        logged_by_name: [m.first_name, m.last_name].filter(Boolean).join(' ')
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// A restock, waste or adjustment. An order use never comes from here:
// the schema ties order_id to that one reason, so it comes from the order.
app.post('/api/ingredients/:id/stock', requireStaff, async (req, res) => {
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  const amount = Number(req.body.quantity_change);
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';

  if (!MOVE_REASONS.includes(reason)) {
    return res.status(400).json({
      error: reason === 'order_use'
        ? 'Order use comes from the order: use "Draw stock for this order"'
        : 'Reason must be restock, waste or adjustment'
    });
  }
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 9999999.999) {
    return res.status(400).json({ error: 'Quantity change must not be 0' });
  }
  if (note.length > 255) {
    return res.status(400).json({ error: 'Note is too long (255 characters max)' });
  }

  const change = Math.round(amount * 1000) / 1000;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ing] = await conn.query(
      `SELECT i.ingredient_id FROM ingredient i WHERE i.ingredient_id = ? FOR UPDATE`,
      [req.params.id]
    );
    if (ing.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Ingredient not found' });
    }

    const loggedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!loggedBy) {
      await conn.rollback();
      return res.status(400).json({ error: 'This account has no active employee record' });
    }

    // Stock is never allowed to go below 0 through this log.
    const [beforeRows] = await conn.query(
      `SELECT COALESCE(SUM(quantity_change), 0) AS stock FROM stock_movement
       WHERE ingredient_id = ?`,
      [req.params.id]
    );
    if (Number(beforeRows[0].stock) + change < -0.0005) {
      await conn.rollback();
      return res.status(400).json({
        error: 'That would make the stock less than 0 (now ' +
          Number(beforeRows[0].stock) + ')'
      });
    }

    await conn.query(
      `INSERT INTO stock_movement (ingredient_id, order_id, logged_by,
                                   quantity_change, reason, note)
       VALUES (?, NULL, ?, ?, ?, ?)`,
      [req.params.id, loggedBy, change, reason, note || null]
    );

    const [sum] = await conn.query(
      `SELECT COALESCE(SUM(quantity_change), 0) AS stock FROM stock_movement
       WHERE ingredient_id = ?`,
      [req.params.id]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Stock movement saved',
      change,
      stock: Number(sum[0].stock)
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Allergens (staff and admin)
// ---------------------------------------------------------------------

app.get('/api/allergens', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT allergen_id, name FROM allergen ORDER BY name`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/allergens', requireStaff, async (req, res) => {
  const name = cleanName(req.body.name, 50, 'Allergen name');
  if (name.error) return res.status(400).json({ error: name.error });

  try {
    const [r] = await db.query('INSERT INTO allergen (name) VALUES (?)', [name.value]);
    res.status(201).json({
      message: 'Allergen added',
      allergen_id: r.insertId,
      name: name.value
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That allergen name is already used' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Set one allergen on one ingredient: contains or may contain.
app.post('/api/ingredients/:id/allergens', requireStaff, async (req, res) => {
  const allergenId = Number(req.body.allergen_id);
  const kind = req.body.kind === undefined ? 'contains' : req.body.kind;

  if (!Number.isInteger(allergenId) || allergenId < 1) {
    return res.status(400).json({ error: 'Choose an allergen' });
  }
  if (!['contains', 'may_contain'].includes(kind)) {
    return res.status(400).json({ error: 'kind must be contains or may_contain' });
  }

  try {
    const [ing] = await db.query(
      'SELECT ingredient_id FROM ingredient WHERE ingredient_id = ?', [req.params.id]
    );
    if (ing.length === 0) return res.status(404).json({ error: 'Ingredient not found' });
    const [all] = await db.query(
      'SELECT allergen_id FROM allergen WHERE allergen_id = ?', [allergenId]
    );
    if (all.length === 0) return res.status(404).json({ error: 'Allergen not found' });

    await db.query(
      `INSERT INTO ingredient_allergen (ingredient_id, allergen_id, kind)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE kind = VALUES(kind)`,
      [req.params.id, allergenId, kind]
    );
    res.json({ message: 'Allergen saved', kind });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.delete('/api/ingredients/:id/allergens/:allergenId', requireStaff, async (req, res) => {
  try {
    const [r] = await db.query(
      'DELETE FROM ingredient_allergen WHERE ingredient_id = ? AND allergen_id = ?',
      [req.params.id, req.params.allergenId]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'That allergen is not on this ingredient' });
    res.json({ message: 'Allergen removed' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------
// Recipes (staff and admin): the ingredient lines of one dessert
// ---------------------------------------------------------------------

// A dessert's allergens come through its recipe, never from a stored list.
async function dessertAllergens(dessertId, conn = db) {
  const [rows] = await conn.query(
    `SELECT a.allergen_id, a.name,
            MAX(CASE WHEN ia.kind = 'contains' THEN 1 ELSE 0 END) AS contains_it
     FROM recipe_item r
     JOIN ingredient_allergen ia ON ia.ingredient_id = r.ingredient_id
     JOIN allergen a ON a.allergen_id = ia.allergen_id
     WHERE r.dessert_id = ?
     GROUP BY a.allergen_id, a.name
     ORDER BY a.name`,
    [dessertId]
  );
  const out = { contains: [], may_contain: [] };
  for (const r of rows) {
    (r.contains_it ? out.contains : out.may_contain).push(r.name);
  }
  return out;
}

app.get('/api/desserts/:id/recipe', requireStaff, async (req, res) => {
  try {
    const [d] = await db.query(
      'SELECT dessert_id, name FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return res.status(404).json({ error: 'Dessert not found' });

    const [lines] = await db.query(
      `SELECT r.ingredient_id, r.quantity, i.name, i.unit, i.unit_cost, i.is_active
       FROM recipe_item r
       JOIN ingredient i ON i.ingredient_id = r.ingredient_id
       WHERE r.dessert_id = ?
       ORDER BY i.name`,
      [req.params.id]
    );

    // The cost is calculated here every time and never stored. It never
    // touches an order: an order total comes from dessert_size.price only.
    const items = lines.map(l => {
      const quantity = Number(l.quantity);
      const unitCost = Number(l.unit_cost);
      return {
        ingredient_id: l.ingredient_id,
        name: l.name,
        unit: l.unit,
        is_active: l.is_active,
        quantity,
        unit_cost: unitCost,
        has_cost: unitCost > 0,
        line_cost: round2(quantity * unitCost)
      };
    });
    const recipeCost = round2(items.reduce((sum, l) => sum + l.line_cost, 0));

    const [sizeRows] = await db.query(
      `SELECT size_id, label, price, recipe_multiplier, is_available
       FROM dessert_size WHERE dessert_id = ?
       ORDER BY recipe_multiplier, label`,
      [req.params.id]
    );
    const sizes = sizeRows.map(s => {
      const price = Number(s.price);
      const cost = round2(recipeCost * Number(s.recipe_multiplier));
      const margin = round2(price - cost);
      return {
        size_id: s.size_id,
        label: s.label,
        price,
        recipe_multiplier: Number(s.recipe_multiplier),
        is_available: s.is_available,
        cost,
        margin,
        margin_percent: price > 0 ? round2((margin / price) * 100) : null
      };
    });

    res.json({
      dessert_id: d[0].dessert_id,
      name: d[0].name,
      items,
      recipe_cost: recipeCost,
      cost_supported: true,
      sizes,
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/desserts/:id/recipe', requireStaff, async (req, res) => {
  const ingredientId = Number(req.body.ingredient_id);
  if (!Number.isInteger(ingredientId) || ingredientId < 1) {
    return res.status(400).json({ error: 'Choose an ingredient' });
  }
  const quantity = cleanAmount(req.body.quantity, 'Recipe quantity');
  if (quantity.error) return res.status(400).json({ error: quantity.error });

  try {
    const [d] = await db.query(
      'SELECT dessert_id FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return res.status(404).json({ error: 'Dessert not found' });
    const [ing] = await db.query(
      'SELECT ingredient_id FROM ingredient WHERE ingredient_id = ?', [ingredientId]
    );
    if (ing.length === 0) return res.status(404).json({ error: 'Ingredient not found' });

    await db.query(
      `INSERT INTO recipe_item (dessert_id, ingredient_id, quantity) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = VALUES(quantity)`,
      [req.params.id, ingredientId, quantity.value]
    );
    res.status(201).json({
      message: 'Recipe line saved',
      quantity: quantity.value,
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.patch('/api/desserts/:id/recipe/:ingredientId', requireStaff, async (req, res) => {
  const quantity = cleanAmount(req.body.quantity, 'Recipe quantity');
  if (quantity.error) return res.status(400).json({ error: quantity.error });

  try {
    const [r] = await db.query(
      'UPDATE recipe_item SET quantity = ? WHERE dessert_id = ? AND ingredient_id = ?',
      [quantity.value, req.params.id, req.params.ingredientId]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Recipe line not found' });
    res.json({
      message: 'Quantity changed',
      quantity: quantity.value,
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.delete('/api/desserts/:id/recipe/:ingredientId', requireStaff, async (req, res) => {
  try {
    const [r] = await db.query(
      'DELETE FROM recipe_item WHERE dessert_id = ? AND ingredient_id = ?',
      [req.params.id, req.params.ingredientId]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Recipe line not found' });
    res.json({
      message: 'Recipe line removed',
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ---------------------------------------------------------------------
// Drawing stock for an order (staff and admin)
// ---------------------------------------------------------------------

// One order may draw its stock once. Every line is the dessert's base recipe
// times the size multiplier times the ordered quantity, and it is negative.
app.post('/api/orders/:id/use-stock', requireStaff, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [orders] = await conn.query(
      'SELECT order_id, status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (orders.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }
    const order = orders[0];

    if (!['baking', 'ready', 'completed'].includes(order.status)) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Stock is drawn from the baking step on. This order is ' + order.status
      });
    }

    const [done] = await conn.query(
      `SELECT COUNT(*) AS n FROM stock_movement
       WHERE order_id = ? AND reason = 'order_use'`,
      [order.order_id]
    );
    if (Number(done[0].n) > 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Stock was already drawn for this order' });
    }

    const [items] = await conn.query(
      `SELECT oi.quantity, s.recipe_multiplier, s.dessert_id
       FROM order_item oi
       JOIN dessert_size s ON s.size_id = oi.size_id
       WHERE oi.order_id = ?`,
      [order.order_id]
    );
    if (items.length === 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'This order has no items' });
    }

    const dessertIds = [...new Set(items.map(i => i.dessert_id))];
    const [recipe] = await conn.query(
      `SELECT dessert_id, ingredient_id, quantity FROM recipe_item
       WHERE dessert_id IN (?)`,
      [dessertIds]
    );
    const byDessert = {};
    for (const r of recipe) {
      if (!byDessert[r.dessert_id]) byDessert[r.dessert_id] = [];
      byDessert[r.dessert_id].push(r);
    }

    const need = {};
    for (const item of items) {
      const lines = byDessert[item.dessert_id] || [];
      const factor = Number(item.quantity) * Number(item.recipe_multiplier);
      for (const line of lines) {
        need[line.ingredient_id] =
          (need[line.ingredient_id] || 0) + Number(line.quantity) * factor;
      }
    }

    const ingredientIds = Object.keys(need);
    if (ingredientIds.length === 0) {
      await conn.rollback();
      return res.status(400).json({
        error: 'No recipe is set for the desserts on this order'
      });
    }

    const [stockRows] = await conn.query(
      `SELECT i.ingredient_id, i.name, ${STOCK_EXPR} AS stock
       FROM ingredient i WHERE i.ingredient_id IN (?)`,
      [ingredientIds]
    );
    const stockByName = {};
    for (const s of stockRows) stockByName[s.ingredient_id] = s;

    for (const id of ingredientIds) {
      const draw = Math.round(need[id] * 1000) / 1000;
      const row = stockByName[id];
      if (!row) {
        await conn.rollback();
        return res.status(400).json({ error: 'An ingredient in the recipe is missing' });
      }
      const after = Number(row.stock) - draw;
      if (after < -0.0005) {
        await conn.rollback();
        return res.status(400).json({
          error: 'Not enough ' + row.name + ': need ' + draw +
            ', have ' + Number(row.stock)
        });
      }
    }

    const loggedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!loggedBy) {
      await conn.rollback();
      return res.status(400).json({ error: 'This account has no active employee record' });
    }

    const rows = ingredientIds.map(id => [
      id,
      order.order_id,
      loggedBy,
      -Math.round(need[id] * 1000) / 1000,
      'order_use',
      null
    ]);
    await conn.query(
      `INSERT INTO stock_movement (ingredient_id, order_id, logged_by,
                                   quantity_change, reason, note)
       VALUES ?`,
      [rows]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Stock drawn for this order',
      movements: rows.length
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Promo codes: admin keeps the list, staff and customers apply a code
// ---------------------------------------------------------------------

const DISCOUNT_TYPES = ['percent', 'fixed'];
const MAX_MONEY = 99999999.99;

// A used code counts once per order that carries it.
const USES_EXPR = `(SELECT COUNT(DISTINCT o2.order_id) FROM orders o2
                    WHERE o2.discount_id = d.discount_id)`;

app.get('/api/discounts', requireAdmin, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT d.discount_id, d.code, d.discount_type, d.value, d.valid_from,
              d.valid_until, d.max_uses, d.is_active, ${USES_EXPR} AS uses
       FROM discount d
       ORDER BY d.is_active DESC, d.valid_until DESC, d.code`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return null;
  }
  const d = new Date(value.trim() + 'T00:00:00Z');
  return isNaN(d.getTime()) ? null : value.trim();
}

app.post('/api/discounts', requireAdmin, async (req, res) => {
  const code = cleanName(req.body.code, 30, 'Code');
  if (code.error) return res.status(400).json({ error: code.error });

  const type = req.body.discount_type;
  if (!DISCOUNT_TYPES.includes(type)) {
    return res.status(400).json({ error: 'Type must be percent or fixed' });
  }

  const value = Number(req.body.value);
  if (!Number.isFinite(value) || value < 0 || value > MAX_MONEY) {
    return res.status(400).json({ error: 'Value must be 0 or more' });
  }
  if (type === 'percent' && value > 100) {
    return res.status(400).json({ error: 'A percent value cannot be more than 100' });
  }

  const from = parseDate(req.body.valid_from);
  const until = parseDate(req.body.valid_until);
  if (!from || !until) {
    return res.status(400).json({ error: 'Valid from and valid until must be dates' });
  }
  if (until < from) {
    return res.status(400).json({ error: 'The last valid day cannot be before the first' });
  }

  let maxUses = null;
  if (req.body.max_uses !== undefined && req.body.max_uses !== null && req.body.max_uses !== '') {
    const n = Number(req.body.max_uses);
    if (!Number.isInteger(n) || n < 1) {
      return res.status(400).json({ error: 'Max uses must be a whole number, 1 or more' });
    }
    maxUses = n;
  }

  if (req.body.is_active !== undefined && typeof req.body.is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }

  try {
    const [r] = await db.query(
      `INSERT INTO discount (code, discount_type, value, valid_from, valid_until,
                             max_uses, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [code.value, type, round2(value), from, until, maxUses,
        req.body.is_active === false ? 0 : 1]
    );
    res.status(201).json({
      message: 'Promo code added',
      discount_id: r.insertId,
      code: code.value
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'That code already exists' });
    }
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.patch('/api/discounts/:id', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return res.status(400).json({ error: 'is_active must be true or false' });
  }
  try {
    const [r] = await db.query(
      'UPDATE discount SET is_active = ? WHERE discount_id = ?',
      [req.body.is_active ? 1 : 0, req.params.id]
    );
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Promo code not found' });
    res.json({ message: req.body.is_active ? 'Promo code turned on' : 'Promo code turned off' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// Apply a code to one order. The server reads the price, the code and the
// dates; the browser only sends the code itself.
app.post('/api/orders/:id/discount', async (req, res) => {
  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
  if (!code) return res.status(400).json({ error: 'Type a promo code' });

  const isCustomer = req.session.user.role === 'customer';
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT order_id, customer_id, status, subtotal, delivery_fee, total, discount_id
       FROM orders WHERE order_id = ? FOR UPDATE`,
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Order not found' });
    }
    const order = rows[0];

    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return res.status(404).json({ error: 'Order not found' });
      }
    }
    if (['cancelled', 'completed'].includes(order.status)) {
      await conn.rollback();
      return res.status(400).json({ error: 'A closed order cannot take a promo code' });
    }

    const [found] = await conn.query(
      `SELECT d.discount_id, d.code, d.discount_type, d.value, d.valid_from,
              d.valid_until, d.max_uses, d.is_active, ${USES_EXPR} AS uses,
              (CURDATE() < d.valid_from) AS not_yet,
              (CURDATE() > d.valid_until) AS expired
       FROM discount d WHERE d.code = ?`,
      [code]
    );
    if (found.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'That promo code is not known' });
    }
    const d = found[0];

    if (!d.is_active) {
      await conn.rollback();
      return res.status(400).json({ error: 'That promo code is turned off' });
    }

    // The database compares the days, so the server time zone is not in play.
    if (Number(d.not_yet)) {
      await conn.rollback();
      return res.status(400).json({ error: 'That promo code is not valid yet' });
    }
    if (Number(d.expired)) {
      await conn.rollback();
      return res.status(400).json({ error: 'That promo code has expired' });
    }

    // This order may already hold the code, and that does not use it twice.
    const already = Number(d.uses) - (order.discount_id === d.discount_id ? 1 : 0);
    if (d.max_uses !== null && already >= Number(d.max_uses)) {
      await conn.rollback();
      return res.status(400).json({ error: 'That promo code has reached its limit' });
    }

    const subtotal = Number(order.subtotal);
    let amount = d.discount_type === 'percent'
      ? round2(subtotal * Number(d.value) / 100)
      : round2(Number(d.value));
    const total = round2(subtotal - amount + Number(order.delivery_fee));
    if (total < 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'That code makes the total less than 0' });
    }

    await conn.query(
      `UPDATE orders SET discount_id = ?, discount_amount = ?, discount_note = ?, total = ?
       WHERE order_id = ?`,
      [d.discount_id, amount, d.code, total, order.order_id]
    );

    await conn.commit();
    res.json({
      message: 'Promo code applied',
      code: d.code,
      discount_amount: amount,
      total
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  } finally {
    conn.release();
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log('Running on http://localhost:' + PORT);
});
