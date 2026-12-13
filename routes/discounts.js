// Promo codes: the admin list. Applying a code lives in orders.js.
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

const router = express.Router();

router.get('/api/discounts', requireAdmin, async (req, res) => {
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
    fail(res, 500, 'Database error');
  }
});

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return null;
  }
  const d = new Date(value.trim() + 'T00:00:00Z');
  return isNaN(d.getTime()) ? null : value.trim();
}

router.post('/api/discounts', requireAdmin, async (req, res) => {
  const code = cleanName(req.body.code, 30, 'Code');
  if (code.error) return fail(res, 400, code.error);

  const type = req.body.discount_type;
  if (!DISCOUNT_TYPES.includes(type)) {
    return fail(res, 400, 'Type must be percent or fixed');
  }

  const value = Number(req.body.value);
  if (!Number.isFinite(value) || value < 0 || value > MAX_MONEY) {
    return fail(res, 400, 'Value must be 0 or more');
  }
  if (type === 'percent' && value > 100) {
    return fail(res, 400, 'A percent value cannot be more than 100');
  }

  const from = parseDate(req.body.valid_from);
  const until = parseDate(req.body.valid_until);
  if (!from || !until) {
    return fail(res, 400, 'Valid from and valid until must be dates');
  }
  if (until < from) {
    return fail(res, 400, 'The last valid day cannot be before the first');
  }

  let maxUses = null;
  if (req.body.max_uses !== undefined && req.body.max_uses !== null && req.body.max_uses !== '') {
    const n = Number(req.body.max_uses);
    if (!Number.isInteger(n) || n < 1) {
      return fail(res, 400, 'Max uses must be a whole number, 1 or more');
    }
    maxUses = n;
  }

  if (req.body.is_active !== undefined && typeof req.body.is_active !== 'boolean') {
    return fail(res, 400, 'is_active must be true or false');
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
      return fail(res, 409, 'That code already exists');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.patch('/api/discounts/:id', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return fail(res, 400, 'is_active must be true or false');
  }
  try {
    const [r] = await db.query(
      'UPDATE discount SET is_active = ? WHERE discount_id = ?',
      [req.body.is_active ? 1 : 0, req.params.id]
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Promo code not found');
    res.json({ message: req.body.is_active ? 'Promo code turned on' : 'Promo code turned off' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Apply a code to one order. The server reads the price, the code and the
// dates; the browser only sends the code itself.
module.exports = router;
