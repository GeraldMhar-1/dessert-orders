// Accounts: sign in, register, own profile, addresses, staff logins.
const express = require('express');
const db = require('../db');
const { requireStaff, requireAdmin } = require('../middleware');
const {
  fail,
  round2,
  parseDueDate,
  loadMe,
  myCustomerId,
  onlineRecorderId,
  myEmployeeId,
  readAddressBody,
  saveCustomerAddress,
  customerOnly,
  ALLERGEN_GATE_MESSAGE,
  dessertAllergenState,
  canGoOnMenu,
  clearAllergenCheck,
  dessertsUsingIngredient,
  fullName,
  UNITS,
  MOVE_REASONS,
  cleanUnit,
  LATEST_PRICE_EXPR,
  round4,
  pricedRow,
  latestPurchaseSources,
  cleanAmount,
  cleanDate,
  cleanOptionalText,
  cleanReorder,
  cleanMoney,
  STOCK_EXPR,
  dessertAllergens,
  DISCOUNT_TYPES,
  MAX_MONEY,
  USES_EXPR,
  DELIVERY_FEE,
  PAYMENT_METHODS,
  MAX_PRICE,
  cleanName,
  cleanPrice,
  cleanMultiplier
} = require('../lib/helpers');
const bcrypt = require('bcryptjs');

const router = express.Router();

router.post('/api/login', async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  if (!username || !password) {
    return fail(res, 400, 'Username and password are required');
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
      return fail(res, 401, 'Wrong username or password');
    }

    req.session.regenerate(async (err) => {
      if (err) return fail(res, 500, 'Login failed');
      req.session.user = { user_id: user.user_id };
      try {
        const me = await loadMe(user.user_id);
        res.json(me);
      } catch (e) {
        console.error(e);
        fail(res, 500, 'Database error');
      }
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ message: 'Logged out' });
  });
});

// A customer makes their own account and profile in one transaction.
router.post('/api/register', async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const address = (req.body.address || '').trim() || null;

  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
    return fail(res, 400, 'Username must be 3-50 characters: letters, numbers, . _ -');
  }
  if (password.length < 8) {
    return fail(res, 400, 'Password must be at least 8 characters');
  }
  if (!first || !last || first.length > 50 || last.length > 50) {
    return fail(res, 400, 'First and last name are required (50 characters max each)');
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return fail(res, 400, 'Middle initial must be a single letter');
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return fail(res, 400, 'Enter a valid phone number');
  }
  if (address && address.length > 255) {
    return fail(res, 400, 'Address is too long (255 characters max)');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hash = await bcrypt.hash(password, 12);

    const [u] = await conn.query(
      "INSERT INTO user_account (username, password_hash, role) VALUES (?, ?, 'customer')",
      [username, hash]
    );

    // A walk-in customer may already have a shop record with this phone and
    // no login. Attach the new account to that record, so the orders the shop
    // took at the counter belong to the same person. No order is copied and no
    // order is lost.
    const [existing] = await conn.query(
      `SELECT customer_id FROM customer
       WHERE phone = ? AND user_id IS NULL
       ORDER BY customer_id LIMIT 1 FOR UPDATE`,
      [phone]
    );
    if (existing.length > 0) {
      await conn.query(
        `UPDATE customer SET user_id = ?, address = COALESCE(address, ?)
         WHERE customer_id = ?`,
        [u.insertId, address, existing[0].customer_id]
      );
    } else {
      await conn.query(
        `INSERT INTO customer (user_id, last_name, first_name, middle_initial, phone, address)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [u.insertId, last, first, mi || null, phone, address]
      );
    }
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
      return fail(res, 409, 'That username is already taken');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Is this phone already on another customer? Only a warning: it is not a
// unique column, and the account is still made. shop_record tells the page
// that the history of that walk-in record will carry over.
router.post('/api/check-phone', async (req, res) => {
  const phone = (typeof req.body.phone === 'string' ? req.body.phone.trim() : '');
  if (!phone) return fail(res, 400, 'Enter a phone number');
  try {
    const [rows] = await db.query(
      `SELECT COUNT(*) AS n,
              SUM(CASE WHEN user_id IS NULL THEN 1 ELSE 0 END) AS walk_ins
       FROM customer WHERE phone = ?`, [phone]
    );
    res.json({
      in_use: Number(rows[0].n) > 0,
      shop_record: Number(rows[0].walk_ins) > 0
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.get('/api/me', async (req, res) => {
  try {
    const me = await loadMe(req.session.user.user_id);
    if (!me) return fail(res, 401, 'Please log in');
    res.json(me);
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Everyone: change your own password
router.post('/api/me/password', async (req, res) => {
  const { current_password, new_password } = req.body;

  if (!current_password || !new_password) {
    return fail(res, 400, 'Both passwords are required');
  }
  if (new_password.length < 8) {
    return fail(res, 400, 'New password must be at least 8 characters');
  }
  if (new_password === current_password) {
    return fail(res, 400, 'New password must be different');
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
      return fail(res, 400, 'Current password is wrong');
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
    fail(res, 500, 'Database error');
  }
});

router.get('/api/my/addresses', async (req, res) => {
  try {
    const customerId = await customerOnly(req, res);
    if (!customerId) return;
    const [rows] = await db.query(
      `SELECT address_id, label, line, is_default FROM address
       WHERE customer_id = ? ORDER BY is_default DESC, label, address_id`,
      [customerId]
    );
    res.json(rows.map(r => ({ ...r, is_default: !!r.is_default })));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/my/addresses', async (req, res) => {
  const body = readAddressBody(req.body);
  if (body.error) return fail(res, 400, body.error);

  const conn = await db.getConnection();
  try {
    const customerId = await customerOnly(req, res);
    if (!customerId) return;
    await conn.beginTransaction();
    const id = await saveCustomerAddress(
      conn, customerId, body.label, body.line, body.isDefault
    );
    await conn.commit();
    res.status(201).json({ message: 'Address saved', address_id: id });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'Another address is already the default');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.put('/api/my/addresses/:id', async (req, res) => {
  const body = readAddressBody(req.body);
  if (body.error) return fail(res, 400, body.error);

  const conn = await db.getConnection();
  try {
    const customerId = await customerOnly(req, res);
    if (!customerId) return;
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT address_id FROM address WHERE address_id = ? AND customer_id = ? FOR UPDATE',
      [req.params.id, customerId]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Address not found');
    }
    if (body.isDefault) {
      await conn.query('UPDATE address SET is_default = 0 WHERE customer_id = ?', [customerId]);
    }
    await conn.query(
      'UPDATE address SET label = ?, line = ?, is_default = ? WHERE address_id = ?',
      [body.label, body.line, body.isDefault ? 1 : 0, rows[0].address_id]
    );
    await conn.commit();
    res.json({ message: 'Address saved' });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'Another address is already the default');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.delete('/api/my/addresses/:id', async (req, res) => {
  try {
    const customerId = await customerOnly(req, res);
    if (!customerId) return;
    const [r] = await db.query(
      'DELETE FROM address WHERE address_id = ? AND customer_id = ?',
      [req.params.id, customerId]
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Address not found');
    res.json({ message: 'Address removed' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// ---------------------------------------------------------------------
// Customers (including walk-ins and phone orders)
// ---------------------------------------------------------------------

router.get('/api/customers', requireStaff, async (req, res) => {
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
    fail(res, 500, 'Database error');
  }
});

// A counter or phone customer. No login is needed, so user_id stays NULL.
router.post('/api/customers', requireStaff, async (req, res) => {
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const address = (req.body.address || '').trim() || null;

  if (!first || !last || first.length > 50 || last.length > 50) {
    return fail(res, 400, 'First and last name are required (50 characters max each)');
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return fail(res, 400, 'Middle initial must be a single letter');
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return fail(res, 400, 'Enter a valid phone number');
  }
  if (address && address.length > 255) {
    return fail(res, 400, 'Address is too long (255 characters max)');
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
    fail(res, 500, 'Database error');
  }
});

// ---------------------------------------------------------------------
// Staff accounts (admin only)
// ---------------------------------------------------------------------

router.get('/api/staff', requireAdmin, async (req, res) => {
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
    fail(res, 500, 'Database error');
  }
});

// Add an employee. With a username and password this also makes a staff login
// that must be changed at first use.
router.post('/api/staff', requireAdmin, async (req, res) => {
  const first = (req.body.first_name || '').trim();
  const last = (req.body.last_name || '').trim();
  const mi = (req.body.middle_initial || '').trim().toUpperCase();
  const phone = (req.body.phone || '').trim();
  const jobTitle = (req.body.job_title || '').trim();
  const hireDate = (req.body.hire_date || '').trim();
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';

  if (!first || !last || first.length > 50 || last.length > 50) {
    return fail(res, 400, 'First and last name are required (50 characters max each)');
  }
  if (mi && !/^[A-Z]$/.test(mi)) {
    return fail(res, 400, 'Middle initial must be a single letter');
  }
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) {
    return fail(res, 400, 'Enter a valid phone number');
  }
  if (!jobTitle || jobTitle.length > 50) {
    return fail(res, 400, 'Job title is required (50 characters max)');
  }
  if (hireDate && !parseDueDate(hireDate)) {
    return fail(res, 400, 'Hire date must be a date');
  }
  if (!username && !password) {
    // An employee with no login at all. That is allowed by the schema.
  } else if (!username || !password) {
    return fail(res, 400, 'A login needs both a username and a password');
  } else {
    if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
      return fail(res, 400, 'Username must be 3-50 characters: letters, numbers, . _ -');
    }
    if (password.length < 8) {
      return fail(res, 400, 'Password must be at least 8 characters');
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
      return fail(res, 409, 'That username is already taken');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Give a login to a person who already works here without one. The pay and
// history stay on the same employee row, so a promotion keeps everything.
router.post('/api/staff/:id/login', requireAdmin, async (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';

  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) {
    return fail(res, 400, 'Username must be 3-50 characters: letters, numbers, . _ -');
  }
  if (password.length < 8) {
    return fail(res, 400, 'Password must be at least 8 characters');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT employee_id, user_id, is_active FROM employee WHERE employee_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Employee not found');
    }
    if (rows[0].user_id) {
      await conn.rollback();
      return fail(res, 400, 'This employee already has a login');
    }
    if (!rows[0].is_active) {
      await conn.rollback();
      return fail(res, 400, 'Enable this employee before you give them a login');
    }

    const hash = await bcrypt.hash(password, 12);
    const [u] = await conn.query(
      `INSERT INTO user_account (username, password_hash, role, must_change_password)
       VALUES (?, ?, 'staff', 1)`,
      [username, hash]
    );
    await conn.query(
      'UPDATE employee SET user_id = ? WHERE employee_id = ?',
      [u.insertId, rows[0].employee_id]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Login added. The person must change the password at the first login.',
      user_id: u.insertId
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That username is already taken');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Disable or re-enable the employee and their login together.
router.patch('/api/staff/:id', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return fail(res, 400, 'is_active must be true or false');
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
      return fail(res, 404, 'Employee not found');
    }

    const emp = rows[0];
    if (!req.body.is_active && emp.role === 'admin') {
      await conn.rollback();
      return fail(res, 400, 'An admin account cannot be disabled here');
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
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Set a temporary password. The holder must change it at the next login.
router.post('/api/staff/:id/password', requireAdmin, async (req, res) => {
  const password = req.body.password || '';
  if (password.length < 8) {
    return fail(res, 400, 'Password must be at least 8 characters');
  }

  try {
    const [rows] = await db.query(
      'SELECT employee_id, user_id FROM employee WHERE employee_id = ?',
      [req.params.id]
    );
    if (rows.length === 0) return fail(res, 404, 'Employee not found');
    if (!rows[0].user_id) {
      return fail(res, 400, 'This employee has no login');
    }

    const hash = await bcrypt.hash(password, 12);
    await db.query(
      'UPDATE user_account SET password_hash = ?, must_change_password = 1 WHERE user_id = ?',
      [hash, rows[0].user_id]
    );
    res.json({ message: 'Temporary password set. They must change it at login.' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});
module.exports = router;
