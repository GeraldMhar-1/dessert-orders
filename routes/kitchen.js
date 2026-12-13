// The kitchen: ingredients, stock, allergens, recipes, suppliers, purchases.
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

// ---------------------------------------------------------------------
// Suppliers (staff and admin)
// ---------------------------------------------------------------------

// A supplier is never deleted: it is switched off, so its purchases stay.
router.get('/api/suppliers', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT s.supplier_id, s.name, s.phone, s.notes, s.is_active,
              (SELECT COUNT(*) FROM purchase p
                WHERE p.supplier_id = s.supplier_id) AS purchases
       FROM supplier s
       ORDER BY s.is_active DESC, s.name`
    );
    res.json(rows.map(r => ({ ...r, purchases: Number(r.purchases) })));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/suppliers', requireStaff, async (req, res) => {
  const name = cleanName(req.body.name, 100, 'Supplier name');
  if (name.error) return fail(res, 400, name.error);
  const phone = cleanOptionalText(req.body.phone, 30, 'Phone');
  if (phone.error) return fail(res, 400, phone.error);
  const notes = cleanOptionalText(req.body.notes, 255, 'Notes');
  if (notes.error) return fail(res, 400, notes.error);

  try {
    const [r] = await db.query(
      'INSERT INTO supplier (name, phone, notes) VALUES (?, ?, ?)',
      [name.value, phone.value, notes.value]
    );
    res.status(201).json({
      message: 'Supplier added',
      supplier_id: r.insertId,
      name: name.value
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 400, 'That supplier name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Edit a supplier. Only an admin may switch one off or on.
router.put('/api/suppliers/:id', requireStaff, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.name !== undefined) {
    const name = cleanName(req.body.name, 100, 'Supplier name');
    if (name.error) return fail(res, 400, name.error);
    sets.push('name = ?');
    params.push(name.value);
  }
  if (req.body.phone !== undefined) {
    const phone = cleanOptionalText(req.body.phone, 30, 'Phone');
    if (phone.error) return fail(res, 400, phone.error);
    sets.push('phone = ?');
    params.push(phone.value);
  }
  if (req.body.notes !== undefined) {
    const notes = cleanOptionalText(req.body.notes, 255, 'Notes');
    if (notes.error) return fail(res, 400, notes.error);
    sets.push('notes = ?');
    params.push(notes.value);
  }
  if (req.body.is_active !== undefined) {
    if (typeof req.body.is_active !== 'boolean') {
      return fail(res, 400, 'is_active must be true or false');
    }
    if (req.session.user.role !== 'admin') {
      return fail(res, 403, 'Only an admin can switch a supplier on or off');
    }
    sets.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }
  if (sets.length === 0) {
    return fail(res, 400, 'Send a name, phone, notes or is_active');
  }

  params.push(req.params.id);
  try {
    const [r] = await db.query(
      `UPDATE supplier SET ${sets.join(', ')} WHERE supplier_id = ?`, params
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Supplier not found');
    res.json({ message: 'Supplier updated' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 400, 'That supplier name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// ---------------------------------------------------------------------
// Purchases (staff and admin): the real price of an ingredient
// ---------------------------------------------------------------------

// A purchase adds its stock at once, with reason 'restock', and its items are
// the only place the money paid is kept. The price per use unit is always
// computed from them, never stored.
router.get('/api/purchases', requireStaff, async (req, res) => {
  const where = [];
  const params = [];

  if (req.query.from !== undefined && req.query.from !== '') {
    const from = cleanDate(req.query.from, 'From date');
    if (from.error) return fail(res, 400, from.error);
    where.push('p.purchased_on >= ?');
    params.push(from.value);
  }
  if (req.query.to !== undefined && req.query.to !== '') {
    const to = cleanDate(req.query.to, 'To date');
    if (to.error) return fail(res, 400, to.error);
    where.push('p.purchased_on <= ?');
    params.push(to.value);
  }
  if (req.query.supplier_id !== undefined && req.query.supplier_id !== '') {
    const supplierId = Number(req.query.supplier_id);
    if (!Number.isInteger(supplierId) || supplierId < 1) {
      return fail(res, 400, 'supplier_id must be a whole number');
    }
    where.push('p.supplier_id = ?');
    params.push(supplierId);
  }

  try {
    const [rows] = await db.query(
      `SELECT p.purchase_id, p.supplier_id, p.note, p.created_at,
              DATE_FORMAT(p.purchased_on, '%Y-%m-%d') AS purchased_on,
              s.name AS supplier_name,
              (SELECT COUNT(*) FROM purchase_item pi
                WHERE pi.purchase_id = p.purchase_id) AS item_count,
              (SELECT COALESCE(SUM(pi.total_cost), 0) FROM purchase_item pi
                WHERE pi.purchase_id = p.purchase_id) AS total
       FROM purchase p
       LEFT JOIN supplier s ON s.supplier_id = p.supplier_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.purchased_on DESC, p.purchase_id DESC`,
      params
    );

    const ids = rows.map(r => r.purchase_id);
    let itemRows = [];
    if (ids.length > 0) {
      [itemRows] = await db.query(
        `SELECT pi.purchase_item_id, pi.purchase_id, pi.ingredient_id,
                i.name, i.unit, pi.quantity, pi.total_cost
         FROM purchase_item pi
         JOIN ingredient i ON i.ingredient_id = pi.ingredient_id
         WHERE pi.purchase_id IN (?)
         ORDER BY pi.purchase_item_id`,
        [ids]
      );
    }
    const byPurchase = {};
    for (const it of itemRows) {
      const quantity = Number(it.quantity);
      const totalCost = Number(it.total_cost);
      if (!byPurchase[it.purchase_id]) byPurchase[it.purchase_id] = [];
      byPurchase[it.purchase_id].push({
        ...it,
        quantity,
        total_cost: totalCost,
        price_per_unit: quantity > 0 ? round4(totalCost / quantity) : null
      });
    }

    res.json(rows.map(r => ({
      ...r,
      total: round2(Number(r.total)),
      item_count: Number(r.item_count),
      items: byPurchase[r.purchase_id] || []
    })));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// One purchase, its items and its stock, all in one transaction.
router.post('/api/purchases', requireStaff, async (req, res) => {
  const items = req.body.items;
  if (!Array.isArray(items) || items.length === 0) {
    return fail(res, 400, 'Add at least one ingredient to the purchase');
  }
  if (items.length > 100) {
    return fail(res, 400, 'Too many lines in one purchase (100 max)');
  }

  let purchasedOn;
  if (req.body.purchased_on === undefined || req.body.purchased_on === null ||
      req.body.purchased_on === '') {
    purchasedOn = new Date().toISOString().slice(0, 10);
  } else {
    const d = cleanDate(req.body.purchased_on, 'Purchase date');
    if (d.error) return fail(res, 400, d.error);
    purchasedOn = d.value;
  }

  const note = cleanOptionalText(req.body.note, 255, 'Note');
  if (note.error) return fail(res, 400, note.error);

  let supplierId = null;
  if (req.body.supplier_id !== undefined && req.body.supplier_id !== null &&
      req.body.supplier_id !== '') {
    const n = Number(req.body.supplier_id);
    if (!Number.isInteger(n) || n < 1) {
      return fail(res, 400, 'Choose a supplier or leave it unknown');
    }
    supplierId = n;
  }

  const cleanItems = [];
  const seen = new Set();
  for (const it of items) {
    const ingredientId = Number(it.ingredient_id);
    if (!Number.isInteger(ingredientId) || ingredientId < 1) {
      return fail(res, 400, 'Each line needs an ingredient');
    }
    if (seen.has(ingredientId)) {
      return fail(res, 400, 'An ingredient can appear only once on a purchase');
    }
    seen.add(ingredientId);

    const quantity = cleanAmount(it.quantity, 'Quantity');
    if (quantity.error) return fail(res, 400, quantity.error);
    const cost = cleanMoney(it.total_cost, 'Money paid');
    if (cost.error) return fail(res, 400, cost.error);

    cleanItems.push({ ingredientId, quantity: quantity.value, totalCost: cost.value });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    if (supplierId !== null) {
      const [sup] = await conn.query(
        'SELECT supplier_id FROM supplier WHERE supplier_id = ?', [supplierId]
      );
      if (sup.length === 0) {
        await conn.rollback();
        return fail(res, 400, 'That supplier does not exist');
      }
    }

    const [ings] = await conn.query(
      'SELECT ingredient_id, name, is_active FROM ingredient WHERE ingredient_id IN (?)',
      [cleanItems.map(i => i.ingredientId)]
    );
    const byId = {};
    for (const i of ings) byId[i.ingredient_id] = i;
    for (const i of cleanItems) {
      const ing = byId[i.ingredientId];
      if (!ing) {
        await conn.rollback();
        return fail(res, 400, 'An ingredient on this purchase does not exist');
      }
      if (!ing.is_active) {
        await conn.rollback();
        return fail(res, 400, ing.name + ' is not active');
      }
    }

    const createdBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!createdBy) {
      await conn.rollback();
      return fail(res, 400, 'This account has no active employee record');
    }

    const [p] = await conn.query(
      `INSERT INTO purchase (supplier_id, purchased_on, note, created_by)
       VALUES (?, ?, ?, ?)`,
      [supplierId, purchasedOn, note.value, createdBy]
    );
    const purchaseId = p.insertId;

    await conn.query(
      `INSERT INTO purchase_item (purchase_id, ingredient_id, quantity, total_cost)
       VALUES ?`,
      [cleanItems.map(i => [purchaseId, i.ingredientId, i.quantity, i.totalCost])]
    );

    // The stock comes in with the purchase and is tied to it, so deleting
    // the purchase takes the same stock back out.
    await conn.query(
      `INSERT INTO stock_movement
         (ingredient_id, order_id, purchase_id, logged_by, quantity_change, reason, note)
       VALUES ?`,
      [cleanItems.map(i => [
        i.ingredientId, null, purchaseId, createdBy, i.quantity, 'restock',
        'Purchase #' + purchaseId
      ])]
    );

    const total = round2(cleanItems.reduce((s, i) => s + i.totalCost, 0));
    await conn.commit();
    res.status(201).json({
      message: 'Purchase recorded',
      purchase_id: purchaseId,
      purchased_on: purchasedOn,
      supplier_id: supplierId,
      item_count: cleanItems.length,
      total
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Deleting a purchase also deletes its items and the stock it added.
// For an admin only.
router.delete('/api/purchases/:id', requireAdmin, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT purchase_id FROM purchase WHERE purchase_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Purchase not found');
    }

    // Delete the pieces here and do not rely on the foreign keys: an older
    // database may have the columns but not the ON DELETE CASCADE rules.
    await conn.query(
      'DELETE FROM stock_movement WHERE purchase_id = ?', [rows[0].purchase_id]
    );
    await conn.query(
      'DELETE FROM purchase_item WHERE purchase_id = ?', [rows[0].purchase_id]
    );
    await conn.query('DELETE FROM purchase WHERE purchase_id = ?', [rows[0].purchase_id]);
    await conn.commit();
    res.json({ message: 'Purchase deleted, and the stock it added is removed' });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Ingredients (staff and admin)
// ---------------------------------------------------------------------

router.get('/api/ingredients', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT i.ingredient_id, i.name, i.unit, i.reorder_level, i.unit_cost,
              i.is_active, ${STOCK_EXPR} AS stock,
              ${LATEST_PRICE_EXPR} AS latest_price
       FROM ingredient i
       ORDER BY i.is_active DESC, i.name`
    );
    // Where each price came from, in one more query.
    const sourceByIngredient = await latestPurchaseSources(rows.map(r => r.ingredient_id));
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
      const price = pricedRow(r.latest_price, r.unit_cost);
      return {
        ...r,
        stock,
        low: stock <= Number(r.reorder_level),
        price_per_unit: price.price_per_unit,
        no_purchase: price.no_purchase,
        price_source: price.no_purchase
          ? null
          : (sourceByIngredient[r.ingredient_id] || null),
        allergens: byIngredient[r.ingredient_id] || []
      };
    }));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/ingredients', requireStaff, async (req, res) => {
  const name = cleanName(req.body.name, 100, 'Ingredient name');
  if (name.error) return fail(res, 400, name.error);
  const unit = cleanUnit(req.body.unit);
  if (unit.error) return fail(res, 400, unit.error);
  const reorder = cleanReorder(req.body.reorder_level);
  if (reorder.error) return fail(res, 400, reorder.error);
  const cost = cleanMoney(req.body.unit_cost, 'Unit cost');
  if (cost.error) return fail(res, 400, cost.error);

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
      return fail(res, 409, 'That ingredient name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Edit the name, unit, reorder level or unit cost, or set it inactive.
// Ingredients are never deleted, because the stock log points at them.
router.patch('/api/ingredients/:id', requireStaff, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.name !== undefined) {
    const name = cleanName(req.body.name, 100, 'Ingredient name');
    if (name.error) return fail(res, 400, name.error);
    sets.push('name = ?');
    params.push(name.value);
  }
  if (req.body.unit !== undefined) {
    const unit = cleanUnit(req.body.unit);
    if (unit.error) return fail(res, 400, unit.error);
    sets.push('unit = ?');
    params.push(unit.value);
  }
  if (req.body.reorder_level !== undefined) {
    const reorder = cleanReorder(req.body.reorder_level);
    if (reorder.error) return fail(res, 400, reorder.error);
    sets.push('reorder_level = ?');
    params.push(reorder.value);
  }
  if (req.body.unit_cost !== undefined) {
    const cost = cleanMoney(req.body.unit_cost, 'Unit cost');
    if (cost.error) return fail(res, 400, cost.error);
    sets.push('unit_cost = ?');
    params.push(cost.value);
  }
  if (req.body.is_active !== undefined) {
    if (typeof req.body.is_active !== 'boolean') {
      return fail(res, 400, 'is_active must be true or false');
    }
    sets.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }
  if (sets.length === 0) {
    return fail(res, 400, 'Send a name, unit, reorder level, unit cost or is_active');
  }

  params.push(req.params.id);
  try {
    const [r] = await db.query(
      `UPDATE ingredient SET ${sets.join(', ')} WHERE ingredient_id = ?`, params
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Ingredient not found');
    res.json({ message: 'Ingredient updated' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That ingredient name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// The stock log of one ingredient, newest last.
router.get('/api/ingredients/:id/stock', requireStaff, async (req, res) => {
  try {
    const [ing] = await db.query(
      `SELECT i.ingredient_id, i.name, i.unit, i.reorder_level, i.is_active,
              ${STOCK_EXPR} AS stock
       FROM ingredient i WHERE i.ingredient_id = ?`,
      [req.params.id]
    );
    if (ing.length === 0) return fail(res, 404, 'Ingredient not found');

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
    fail(res, 500, 'Database error');
  }
});

// A restock, waste or adjustment. An order use never comes from here:
// the schema ties order_id to that one reason, so it comes from the order.
router.post('/api/ingredients/:id/stock', requireStaff, async (req, res) => {
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  const amount = Number(req.body.quantity_change);
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';

  if (!MOVE_REASONS.includes(reason)) {
    return fail(res, 400, reason === 'order_use'
        ? 'Order use comes from the order: use "Draw stock for this order"'
        : 'Reason must be restock, waste or adjustment');
  }
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 9999999.999) {
    return fail(res, 400, 'Quantity change must not be 0');
  }
  if (note.length > 255) {
    return fail(res, 400, 'Note is too long (255 characters max)');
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
      return fail(res, 404, 'Ingredient not found');
    }

    const loggedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!loggedBy) {
      await conn.rollback();
      return fail(res, 400, 'This account has no active employee record');
    }

    // Stock is never allowed to go below 0 through this log.
    const [beforeRows] = await conn.query(
      `SELECT COALESCE(SUM(quantity_change), 0) AS stock FROM stock_movement
       WHERE ingredient_id = ?`,
      [req.params.id]
    );
    if (Number(beforeRows[0].stock) + change < -0.0005) {
      await conn.rollback();
      return fail(res, 400, 'That would make the stock less than 0 (now ' +
          Number(beforeRows[0].stock) + ')');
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
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Allergens (staff and admin)
// ---------------------------------------------------------------------

router.get('/api/allergens', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT allergen_id, name FROM allergen ORDER BY name`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/allergens', requireStaff, async (req, res) => {
  const name = cleanName(req.body.name, 50, 'Allergen name');
  if (name.error) return fail(res, 400, name.error);

  try {
    const [r] = await db.query('INSERT INTO allergen (name) VALUES (?)', [name.value]);
    res.status(201).json({
      message: 'Allergen added',
      allergen_id: r.insertId,
      name: name.value
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That allergen name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Set one allergen on one ingredient: contains or may contain.
router.post('/api/ingredients/:id/allergens', requireStaff, async (req, res) => {
  const allergenId = Number(req.body.allergen_id);
  const kind = req.body.kind === undefined ? 'contains' : req.body.kind;

  if (!Number.isInteger(allergenId) || allergenId < 1) {
    return fail(res, 400, 'Choose an allergen');
  }
  if (!['contains', 'may_contain'].includes(kind)) {
    return fail(res, 400, 'kind must be contains or may_contain');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ing] = await conn.query(
      'SELECT ingredient_id FROM ingredient WHERE ingredient_id = ?', [req.params.id]
    );
    if (ing.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Ingredient not found');
    }
    const [all] = await conn.query(
      'SELECT allergen_id FROM allergen WHERE allergen_id = ?', [allergenId]
    );
    if (all.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Allergen not found');
    }

    await conn.query(
      `INSERT INTO ingredient_allergen (ingredient_id, allergen_id, kind)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE kind = VALUES(kind)`,
      [req.params.id, allergenId, kind]
    );
    // Every dessert that uses this ingredient may now list another allergen.
    const cleared = await clearAllergenCheck(
      await dessertsUsingIngredient(req.params.id, conn), conn
    );

    await conn.commit();
    res.json({
      message: 'Allergen saved',
      kind,
      cleared_desserts: cleared
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.delete('/api/ingredients/:id/allergens/:allergenId', requireStaff, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      'DELETE FROM ingredient_allergen WHERE ingredient_id = ? AND allergen_id = ?',
      [req.params.id, req.params.allergenId]
    );
    if (r.affectedRows === 0) {
      await conn.rollback();
      return fail(res, 404, 'That allergen is not on this ingredient');
    }
    const cleared = await clearAllergenCheck(
      await dessertsUsingIngredient(req.params.id, conn), conn
    );

    await conn.commit();
    res.json({
      message: 'Allergen removed',
      cleared_desserts: cleared
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Recipes (staff and admin): the ingredient lines of one dessert
// ---------------------------------------------------------------------

// A dessert's allergens come through its recipe, never from a stored list.

router.get('/api/desserts/:id/recipe', requireStaff, async (req, res) => {
  try {
    const [d] = await db.query(
      'SELECT dessert_id, name FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return fail(res, 404, 'Dessert not found');

    const [lines] = await db.query(
      `SELECT r.ingredient_id, r.quantity, i.name, i.unit, i.unit_cost, i.is_active,
              ${LATEST_PRICE_EXPR} AS latest_price
       FROM recipe_item r
       JOIN ingredient i ON i.ingredient_id = r.ingredient_id
       WHERE r.dessert_id = ?
       ORDER BY i.name`,
      [req.params.id]
    );
    const sources = await latestPurchaseSources(lines.map(l => l.ingredient_id));

    // The cost is calculated here every time and never stored. It never
    // touches an order: an order total comes from dessert_size.price only.
    // The price per use unit is the latest purchase price, or the manual
    // unit_cost until the ingredient has a purchase.
    const items = lines.map(l => {
      const quantity = Number(l.quantity);
      const priced = pricedRow(l.latest_price, l.unit_cost);
      return {
        ingredient_id: l.ingredient_id,
        name: l.name,
        unit: l.unit,
        is_active: l.is_active,
        quantity,
        unit_cost: priced.price_per_unit,
        manual_unit_cost: Number(l.unit_cost),
        no_purchase: priced.no_purchase,
        price_source: priced.no_purchase ? null : (sources[l.ingredient_id] || null),
        has_cost: priced.price_per_unit > 0,
        line_cost: round2(quantity * priced.price_per_unit)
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
    fail(res, 500, 'Database error');
  }
});

router.post('/api/desserts/:id/recipe', requireStaff, async (req, res) => {
  const ingredientId = Number(req.body.ingredient_id);
  if (!Number.isInteger(ingredientId) || ingredientId < 1) {
    return fail(res, 400, 'Choose an ingredient');
  }
  const quantity = cleanAmount(req.body.quantity, 'Recipe quantity');
  if (quantity.error) return fail(res, 400, quantity.error);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [d] = await conn.query(
      'SELECT dessert_id FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Dessert not found');
    }
    const [ing] = await conn.query(
      'SELECT ingredient_id FROM ingredient WHERE ingredient_id = ?', [ingredientId]
    );
    if (ing.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Ingredient not found');
    }

    await conn.query(
      `INSERT INTO recipe_item (dessert_id, ingredient_id, quantity) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = VALUES(quantity)`,
      [d[0].dessert_id, ingredientId, quantity.value]
    );
    // The list could have changed, so the owner's check no longer stands.
    await clearAllergenCheck([d[0].dessert_id], conn);

    await conn.commit();
    res.status(201).json({
      message: 'Recipe line saved. Confirm the allergen list again before this dessert goes on the menu.',
      quantity: quantity.value,
      allergen_confirmed: false,
      allergens: await dessertAllergens(d[0].dessert_id)
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.patch('/api/desserts/:id/recipe/:ingredientId', requireStaff, async (req, res) => {
  const quantity = cleanAmount(req.body.quantity, 'Recipe quantity');
  if (quantity.error) return fail(res, 400, quantity.error);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      'UPDATE recipe_item SET quantity = ? WHERE dessert_id = ? AND ingredient_id = ?',
      [quantity.value, req.params.id, req.params.ingredientId]
    );
    if (r.affectedRows === 0) {
      await conn.rollback();
      return fail(res, 404, 'Recipe line not found');
    }
    await clearAllergenCheck([req.params.id], conn);

    await conn.commit();
    res.json({
      message: 'Quantity changed. Confirm the allergen list again.',
      quantity: quantity.value,
      allergen_confirmed: false,
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.delete('/api/desserts/:id/recipe/:ingredientId', requireStaff, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      'DELETE FROM recipe_item WHERE dessert_id = ? AND ingredient_id = ?',
      [req.params.id, req.params.ingredientId]
    );
    if (r.affectedRows === 0) {
      await conn.rollback();
      return fail(res, 404, 'Recipe line not found');
    }
    await clearAllergenCheck([req.params.id], conn);

    await conn.commit();
    res.json({
      message: 'Recipe line removed. Confirm the allergen list again.',
      allergen_confirmed: false,
      allergens: await dessertAllergens(req.params.id)
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Base recipes: a saved starting list of ingredients for a category
// ---------------------------------------------------------------------

// A base is a short list of ingredients with amounts, made by staff or the
// owner. A new dessert of that category copies it in one click, so the usual
// lines are typed once. The copy is real: changing a base later never
// rewrites a dessert that already used it.

// The tables come from schema.sql. A database that has not been upgraded yet
// says so in plain words instead of showing a database error.
function baseTablesMissing(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

const BASE_UPGRADE_MESSAGE =
  'The base recipe tables are not in the database yet. Run  node scripts/upgrade-db.js  once, then try again.';

// Reads the form of a base: its name, its category and its ingredient lines.
// Every amount is saved in the ingredient's own unit (g, ml or pc).
function readBaseBody(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const categoryId = Number(body.category_id);

  if (!name) return { error: 'Give the base a name, for example Cake base' };
  if (name.length > 100) return { error: 'The name is too long (100 characters max)' };
  if (note.length > 255) return { error: 'The note is too long (255 characters max)' };
  if (!Number.isInteger(categoryId) || categoryId < 1) return { error: 'Choose a category' };

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { error: 'Add at least one ingredient to the base' };
  }
  if (body.items.length > 50) {
    return { error: 'A base can have 50 ingredients at most' };
  }

  const items = [];
  const seen = new Set();
  for (const raw of body.items) {
    const ingredientId = Number(raw && raw.ingredient_id);
    if (!Number.isInteger(ingredientId) || ingredientId < 1) {
      return { error: 'Choose an ingredient for every line' };
    }
    if (seen.has(ingredientId)) {
      return { error: 'The same ingredient is in the base twice. Remove one line.' };
    }
    seen.add(ingredientId);
    const quantity = cleanAmount(raw.quantity, 'The amount of each ingredient');
    if (quantity.error) return { error: quantity.error };
    items.push({ ingredient_id: ingredientId, quantity: quantity.value });
  }

  return { name, note: note || null, categoryId, items };
}

// Every base with its lines, grouped by category name on the page.
async function baseList(conn = db) {
  const [rows] = await conn.query(
    `SELECT b.base_id, b.category_id, b.name, b.note, b.is_active, b.created_at,
            c.name AS category
     FROM base_recipe b
     JOIN category c ON c.category_id = b.category_id
     ORDER BY c.name, b.name`
  );
  if (rows.length === 0) return [];

  const [lines] = await conn.query(
    `SELECT bi.base_id, bi.ingredient_id, bi.quantity,
            i.name, i.unit, i.is_active
     FROM base_recipe_item bi
     JOIN ingredient i ON i.ingredient_id = bi.ingredient_id
     ORDER BY i.name`
  );

  return rows.map(base => ({
    ...base,
    items: lines
      .filter(line => line.base_id === base.base_id)
      .map(line => ({
        ingredient_id: line.ingredient_id,
        name: line.name,
        unit: line.unit,
        is_active: line.is_active,
        quantity: Number(line.quantity)
      }))
  }));
}

router.get('/api/base-recipes', requireStaff, async (req, res) => {
  try {
    res.json(await baseList());
  } catch (err) {
    if (baseTablesMissing(err)) return fail(res, 500, BASE_UPGRADE_MESSAGE);
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.post('/api/base-recipes', requireStaff, async (req, res) => {
  const body = readBaseBody(req.body);
  if (body.error) return fail(res, 400, body.error);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [cat] = await conn.query(
      'SELECT category_id, name FROM category WHERE category_id = ?', [body.categoryId]
    );
    if (cat.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Category not found');
    }

    const [dup] = await conn.query(
      'SELECT base_id FROM base_recipe WHERE category_id = ? AND name = ?',
      [body.categoryId, body.name]
    );
    if (dup.length > 0) {
      await conn.rollback();
      return fail(res, 409, 'A base with this name is already in ' + cat[0].name);
    }

    // Only ingredients that exist may be saved.
    const [found] = await conn.query(
      'SELECT ingredient_id FROM ingredient WHERE ingredient_id IN (?)',
      [body.items.map(i => i.ingredient_id)]
    );
    if (found.length !== body.items.length) {
      await conn.rollback();
      return fail(res, 400, 'One of the ingredients no longer exists. Reload the page.');
    }

    const [r] = await conn.query(
      `INSERT INTO base_recipe (category_id, name, note, created_by)
       VALUES (?, ?, ?, ?)`,
      [body.categoryId, body.name, body.note, req.session.user.user_id]
    );
    await conn.query(
      'INSERT INTO base_recipe_item (base_id, ingredient_id, quantity) VALUES ?',
      [body.items.map(i => [r.insertId, i.ingredient_id, i.quantity])]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Base saved. It can now fill the recipe of any dessert in ' + cat[0].name + '.',
      base_id: r.insertId,
      bases: await baseList()
    });
  } catch (err) {
    await conn.rollback();
    if (baseTablesMissing(err)) return fail(res, 500, BASE_UPGRADE_MESSAGE);
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.put('/api/base-recipes/:id', requireStaff, async (req, res) => {
  const body = readBaseBody(req.body);
  if (body.error) return fail(res, 400, body.error);
  const baseId = Number(req.params.id);
  if (!Number.isInteger(baseId) || baseId < 1) return fail(res, 400, 'Choose a base');

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [base] = await conn.query(
      'SELECT base_id FROM base_recipe WHERE base_id = ?', [baseId]
    );
    if (base.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Base not found');
    }

    const [cat] = await conn.query(
      'SELECT name FROM category WHERE category_id = ?', [body.categoryId]
    );
    if (cat.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Category not found');
    }

    const [dup] = await conn.query(
      'SELECT base_id FROM base_recipe WHERE category_id = ? AND name = ? AND base_id <> ?',
      [body.categoryId, body.name, baseId]
    );
    if (dup.length > 0) {
      await conn.rollback();
      return fail(res, 409, 'A base with this name is already in ' + cat[0].name);
    }

    await conn.query(
      'UPDATE base_recipe SET category_id = ?, name = ?, note = ? WHERE base_id = ?',
      [body.categoryId, body.name, body.note, baseId]
    );
    await conn.query('DELETE FROM base_recipe_item WHERE base_id = ?', [baseId]);
    await conn.query(
      'INSERT INTO base_recipe_item (base_id, ingredient_id, quantity) VALUES ?',
      [body.items.map(i => [baseId, i.ingredient_id, i.quantity])]
    );

    await conn.commit();
    res.json({
      message: 'Base saved. Desserts that already copied it are not changed.',
      base_id: baseId,
      bases: await baseList()
    });
  } catch (err) {
    await conn.rollback();
    if (baseTablesMissing(err)) return fail(res, 500, BASE_UPGRADE_MESSAGE);
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.delete('/api/base-recipes/:id', requireStaff, async (req, res) => {
  try {
    const [r] = await db.query(
      'DELETE FROM base_recipe WHERE base_id = ?', [req.params.id]
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Base not found');
    res.json({
      message: 'Base removed. Recipes that already used it keep their ingredients.',
      bases: await baseList()
    });
  } catch (err) {
    if (baseTablesMissing(err)) return fail(res, 500, BASE_UPGRADE_MESSAGE);
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Copy a saved base into a dessert. A line that is already in the recipe
// keeps its own amount, so a second click changes nothing.
router.post('/api/desserts/:id/base-recipe', requireStaff, async (req, res) => {
  const baseId = Number(req.body.base_id);
  if (!Number.isInteger(baseId) || baseId < 1) {
    return fail(res, 400, 'Choose a base to copy');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [d] = await conn.query(
      `SELECT d.dessert_id, d.name, d.category_id, c.name AS category
       FROM dessert d JOIN category c ON c.category_id = d.category_id
       WHERE d.dessert_id = ?`, [req.params.id]
    );
    if (d.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Dessert not found');
    }

    const [base] = await conn.query(
      'SELECT base_id, name, category_id FROM base_recipe WHERE base_id = ?', [baseId]
    );
    if (base.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Base not found');
    }
    if (base[0].category_id !== d[0].category_id) {
      await conn.rollback();
      return fail(res, 400,
        'The base ' + base[0].name + ' is for another category. Choose a base of ' +
        d[0].category + '.');
    }

    const [lines] = await conn.query(
      'SELECT ingredient_id, quantity FROM base_recipe_item WHERE base_id = ?',
      [baseId]
    );
    if (lines.length === 0) {
      await conn.rollback();
      return fail(res, 400, 'This base has no ingredients yet. Edit the base and add some.');
    }

    // Count what is new before the write. A line already on the recipe keeps
    // its own amount.
    const [have] = await conn.query(
      'SELECT ingredient_id FROM recipe_item WHERE dessert_id = ?',
      [d[0].dessert_id]
    );
    const already = new Set(have.map(row => row.ingredient_id));
    const added = lines.filter(l => !already.has(l.ingredient_id)).length;

    await conn.query(
      `INSERT INTO recipe_item (dessert_id, ingredient_id, quantity) VALUES ?
       ON DUPLICATE KEY UPDATE quantity = recipe_item.quantity`,
      [lines.map(l => [d[0].dessert_id, l.ingredient_id, l.quantity])]
    );

    if (added > 0) await clearAllergenCheck([d[0].dessert_id], conn);
    await conn.commit();

    let message;
    if (added === 0) {
      message = 'Every ingredient of ' + base[0].name + ' is already in this recipe. Nothing changed.';
    } else {
      message = 'Added ' + added + ' ingredient' + (added === 1 ? '' : 's') +
        ' from ' + base[0].name + '.';
      const kept = lines.length - added;
      if (kept > 0) {
        message += ' ' + kept + ' line' + (kept === 1 ? ' was' : 's were') +
          ' already there and kept its own amount.';
      }
      message += ' Set the amounts, then confirm the allergen list again.';
    }

    res.json({
      message,
      base_id: baseId,
      added,
      kept: lines.length - added,
      allergen_confirmed: false,
      allergens: await dessertAllergens(d[0].dessert_id)
    });
  } catch (err) {
    await conn.rollback();
    if (baseTablesMissing(err)) return fail(res, 500, BASE_UPGRADE_MESSAGE);
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// ---------------------------------------------------------------------
// Allergen questions: a customer asks, staff answer
// ---------------------------------------------------------------------

// A customer asks about one dessert. The question is kept until staff answer.
router.post('/api/allergen-questions', async (req, res) => {
  const dessertId = Number(req.body.dessert_id);
  const text = typeof req.body.question === 'string' ? req.body.question.trim() : '';

  if (!Number.isInteger(dessertId) || dessertId < 1) {
    return fail(res, 400, 'Choose a dessert');
  }
  if (text.length < 5 || text.length > 500) {
    return fail(res, 400, 'Write the question (5 to 500 characters)');
  }

  try {
    const customerId = await myCustomerId(req.session.user.user_id);
    if (!customerId) return fail(res, 400, 'Only a customer account can ask');

    const [d] = await db.query('SELECT dessert_id FROM dessert WHERE dessert_id = ?', [dessertId]);
    if (d.length === 0) return fail(res, 404, 'Dessert not found');

    await db.query(
      `INSERT INTO allergen_question (customer_id, dessert_id, question)
       VALUES (?, ?, ?)`,
      [customerId, dessertId, text]
    );
    res.status(201).json({
      message: 'Question sent. Staff will answer it, and the answer stays on this dessert for the next customer.'
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Every question, unanswered first. Staff and admin only.
router.get('/api/allergen-questions', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT q.question_id, q.question, q.answer, q.created_at, q.answered_at,
              d.name AS dessert_name,
              c.first_name, c.last_name, c.middle_initial, c.phone,
              a.username AS answered_by_name
       FROM allergen_question q
       JOIN dessert d ON d.dessert_id = q.dessert_id
       JOIN customer c ON c.customer_id = q.customer_id
       LEFT JOIN user_account a ON a.user_id = q.answered_by
       ORDER BY (q.answer IS NULL) DESC, q.created_at DESC`
    );
    res.json(rows.map(r => ({
      ...r,
      customer_name: fullName(r, r.middle_initial)
    })));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Staff write the answer. It is kept, not sent away, so anyone can read it.
router.post('/api/allergen-questions/:id/answer', requireStaff, async (req, res) => {
  const text = typeof req.body.answer === 'string' ? req.body.answer.trim() : '';
  if (text.length < 2 || text.length > 1000) {
    return fail(res, 400, 'Write the answer (2 to 1000 characters)');
  }

  try {
    const [r] = await db.query(
      `UPDATE allergen_question
       SET answer = ?, answered_by = ?, answered_at = NOW()
       WHERE question_id = ?`,
      [text, req.session.user.user_id, req.params.id]
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Question not found');
    res.json({ message: 'Answer saved. Customers see it on the dessert.' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

module.exports = router;
