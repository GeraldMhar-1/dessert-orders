// Small helpers shared by more than one route file.
//
// Every route file destructures what it needs from here, so the body of a
// route reads the same as it did when all of this lived in server.js.
const db = require('../db');

// A flat delivery fee, kept on the server so the browser cannot set it.
const DELIVERY_FEE = Number(process.env.DELIVERY_FEE ?? 50);
const PAYMENT_METHODS = ['cash', 'gcash', 'bank transfer'];

// The one shape for every API error: { error: "message" }.
// `extra` may add fields (for example a code), but the text stays in `error`.
function fail(res, status, message, extra) {
  return res.status(status).json({ error: message, ...(extra || {}) });
}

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

function readAddressBody(body) {
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const line = typeof body.line === 'string' ? body.line.trim() : '';
  if (!label) return { error: 'Give this address a label, for example Home or Work' };
  if (label.length > 30) return { error: 'The label is too long (30 characters max)' };
  if (!line) return { error: 'Type the address' };
  if (line.length > 255) return { error: 'The address is too long (255 characters max)' };
  return { label, line, isDefault: body.is_default === true };
}

// One default per customer. The unique key on default_owner enforces it, so
// the old default is cleared before the new one is written.
async function saveCustomerAddress(conn, customerId, label, line, makeDefault) {
  const [count] = await conn.query(
    'SELECT COUNT(*) AS n FROM address WHERE customer_id = ?', [customerId]
  );
  const isDefault = makeDefault || Number(count[0].n) === 0;
  if (isDefault) {
    await conn.query('UPDATE address SET is_default = 0 WHERE customer_id = ?', [customerId]);
  }
  const [r] = await conn.query(
    'INSERT INTO address (customer_id, label, line, is_default) VALUES (?, ?, ?, ?)',
    [customerId, label, line, isDefault ? 1 : 0]
  );
  return r.insertId;
}

// A customer account and its customer row, or a plain refusal.
async function customerOnly(req, res) {
  if (req.session.user.role !== 'customer') {
    fail(res, 403, 'Only a customer account has saved addresses');
    return null;
  }
  const customerId = await myCustomerId(req.session.user.user_id);
  if (!customerId) {
    fail(res, 404, 'No customer profile for this account');
    return null;
  }
  return customerId;
}

const ALLERGEN_GATE_MESSAGE =
  'Confirm the allergen list before this dessert goes on the menu.';

// Whether a dessert's allergen list is confirmed by the owner, whether it has
// a recipe at all, and who checked it. One query for a list of desserts.
// A list without a recipe cannot be trusted: there is nothing to derive it
// from.
async function dessertAllergenState(dessertIds, conn = db) {
  const out = {};
  const ids = [...new Set(dessertIds.map(Number))]
    .filter(n => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return out;

  const [rows] = await conn.query(
    `SELECT d.dessert_id,
            d.allergen_checked_at IS NOT NULL AS confirmed,
            DATE_FORMAT(d.allergen_checked_at, '%Y-%m-%d %H:%i') AS checked_at,
            u.username AS checked_by,
            (SELECT COUNT(*) FROM recipe_item r
              WHERE r.dessert_id = d.dessert_id) AS recipe_lines
     FROM dessert d
     LEFT JOIN user_account u ON u.user_id = d.allergen_checked_by
     WHERE d.dessert_id IN (?)`,
    [ids]
  );
  for (const r of rows) {
    out[r.dessert_id] = {
      allergen_confirmed: !!r.confirmed,
      allergen_checked_at: r.checked_at || null,
      allergen_checked_by: r.checked_by || null,
      recipe_lines: Number(r.recipe_lines),
      has_recipe: Number(r.recipe_lines) > 0
    };
  }
  return out;
}

// A dessert may be on the menu only when it has a recipe and a confirmed
// allergen list. The owner reads the message, so keep it plain.
async function canGoOnMenu(dessertId, conn = db) {
  const state = (await dessertAllergenState([dessertId], conn))[Number(dessertId)];
  return !!(state && state.has_recipe && state.allergen_confirmed);
}

// A change that could alter a dessert's allergens clears the owner's check.
// Returns the names of the desserts that really had a check to clear.
async function clearAllergenCheck(dessertIds, conn) {
  const ids = [...new Set(dessertIds.map(Number))]
    .filter(n => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return [];

  const [before] = await conn.query(
    `SELECT dessert_id, name FROM dessert
     WHERE dessert_id IN (?) AND allergen_checked_at IS NOT NULL`,
    [ids]
  );
  if (before.length === 0) return [];

  await conn.query(
    `UPDATE dessert SET allergen_checked_at = NULL, allergen_checked_by = NULL
     WHERE dessert_id IN (?)`,
    [ids]
  );
  return before.map(r => r.name);
}

// Every dessert whose recipe uses this ingredient.
async function dessertsUsingIngredient(ingredientId, conn) {
  const [rows] = await conn.query(
    'SELECT DISTINCT dessert_id FROM recipe_item WHERE ingredient_id = ?',
    [ingredientId]
  );
  return rows.map(r => r.dessert_id);
}

// The menu, nested: categories > desserts > sizes.
// Customers see only what is active and available; staff and admin see all.

// A short name for a customer row, with or without a login.
function fullName(r, mi) {
  return [r.first_name, mi ? mi + '.' : '', r.last_name].filter(Boolean).join(' ');
}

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

const UNITS = ['g', 'ml', 'pc'];
const MOVE_REASONS = ['restock', 'waste', 'adjustment'];

function cleanUnit(value) {
  if (typeof value !== 'string' || !UNITS.includes(value.trim())) {
    return { error: 'Unit must be one of: ' + UNITS.join(', ') };
  }
  return { value: value.trim() };
}

// The price per use unit from the latest purchase of a row of `ingredient i`.
// NULL when the ingredient has no purchase yet. It is computed, never stored,
// so a 1 kg bag and a 500 g bag of the same thing both give the same unit
// price. The one SQL expression keeps every screen in step.
const LATEST_PRICE_EXPR = `(SELECT pi.total_cost / pi.quantity
  FROM purchase_item pi
  JOIN purchase p ON p.purchase_id = pi.purchase_id
  WHERE pi.ingredient_id = i.ingredient_id
  ORDER BY p.purchased_on DESC, p.purchase_id DESC
  LIMIT 1)`;

// Prices per use unit are small (a g of sugar is a fraction of a peso), so
// they keep 4 decimals instead of 2.
function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// The price per use unit of one row: the latest purchase, else the manual
// unit_cost, which is only a fallback.
function pricedRow(latestPrice, manualCost) {
  const noPurchase = latestPrice === null || latestPrice === undefined;
  const price = noPurchase ? Number(manualCost || 0) : Number(latestPrice);
  return { price_per_unit: round4(price), no_purchase: noPurchase };
}

// The purchase a price came from, for a list of ingredients. One query, not
// one per ingredient. Newest first, so the first row of each wins.
async function latestPurchaseSources(ingredientIds, conn = db) {
  if (ingredientIds.length === 0) return {};
  const [rows] = await conn.query(
    `SELECT pi.ingredient_id, p.purchase_id,
            DATE_FORMAT(p.purchased_on, '%Y-%m-%d') AS purchased_on,
            s.name AS supplier_name
     FROM purchase_item pi
     JOIN purchase p ON p.purchase_id = pi.purchase_id
     LEFT JOIN supplier s ON s.supplier_id = p.supplier_id
     WHERE pi.ingredient_id IN (?)
     ORDER BY p.purchased_on DESC, p.purchase_id DESC`,
    [ingredientIds]
  );
  const out = {};
  for (const r of rows) {
    if (!out[r.ingredient_id]) out[r.ingredient_id] = r;
  }
  return out;
}

// Amounts in the schema have 3 decimals.
function cleanAmount(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 9999999.999) {
    return { error: label + ' must be more than 0' };
  }
  return { value: Math.round(n * 1000) / 1000 };
}

// A DATE in the schema: YYYY-MM-DD only, and it must be a real day.
function cleanDate(value, label) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { error: label + ' must be a date (YYYY-MM-DD)' };
  }
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    return { error: label + ' is not a real day' };
  }
  return { value: s };
}

// Text that may be left out. An empty value becomes NULL.
function cleanOptionalText(value, max, label) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string') return { error: label + ' must be text' };
  const s = value.trim();
  if (s.length > max) return { error: label + ' is too long (' + max + ' characters max)' };
  return { value: s || null };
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

const DISCOUNT_TYPES = ['percent', 'fixed'];
const MAX_MONEY = 99999999.99;

// A used code counts once per order that carries it.
const USES_EXPR = `(SELECT COUNT(DISTINCT o2.order_id) FROM orders o2
                    WHERE o2.discount_id = d.discount_id)`;

module.exports = {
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
};
