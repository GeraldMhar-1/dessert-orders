// The menu: what customers see, and what the admin edits.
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

router.get('/api/menu', async (req, res) => {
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
          allergen_confirmed: false,
          allergen_checked_at: null,
          allergen_checked_by: null,
          has_recipe: false,
          questions: [],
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

    // Is the list confirmed by the owner, and is there a recipe at all?
    const state = await dessertAllergenState(Object.keys(dessertById));
    for (const id of Object.keys(dessertById)) {
      const s = state[id] || {};
      dessertById[id].allergen_confirmed = !!s.allergen_confirmed;
      dessertById[id].allergen_checked_at = s.allergen_checked_at || null;
      dessertById[id].allergen_checked_by = s.allergen_checked_by || null;
      dessertById[id].has_recipe = !!s.has_recipe;
    }

    // A question the shop already answered belongs on the menu: the next
    // customer with the same worry reads it before ordering.
    const ids = Object.keys(dessertById);
    if (ids.length > 0) {
      try {
        const [answered] = await db.query(
          `SELECT dessert_id, question, answer, answered_at FROM allergen_question
           WHERE answer IS NOT NULL AND dessert_id IN (?)
           ORDER BY answered_at DESC`,
          [ids]
        );
        for (const q of answered) {
          if (dessertById[q.dessert_id]) dessertById[q.dessert_id].questions.push(q);
        }
      } catch (err) {
        // An older database may not have the table yet. The menu still works;
        // run node scripts/upgrade-db.js to add it.
        if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
      }
    }

    if (isStaff) return res.json(cats);

    // Customers: drop desserts with no sizes left, then empty categories
    const visible = cats
      .map(c => ({ ...c, desserts: c.desserts.filter(d => d.sizes.length > 0) }))
      .filter(c => c.desserts.length > 0);
    res.json(visible);
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// ---------------------------------------------------------------------
// Menu editing (admin only)
// ---------------------------------------------------------------------

router.post('/api/categories', requireAdmin, async (req, res) => {
  const name = cleanName(req.body.name, 50, 'Category name');
  if (name.error) return fail(res, 400, name.error);

  try {
    const [r] = await db.query('INSERT INTO category (name) VALUES (?)', [name.value]);
    res.status(201).json({ message: 'Category added', category_id: r.insertId, name: name.value });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That category name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.patch('/api/categories/:id', requireAdmin, async (req, res) => {
  if (typeof req.body.is_active !== 'boolean') {
    return fail(res, 400, 'is_active must be true or false');
  }
  try {
    const [r] = await db.query(
      'UPDATE category SET is_active = ? WHERE category_id = ?',
      [req.body.is_active ? 1 : 0, req.params.id]
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Category not found');
    res.json({ message: req.body.is_active ? 'Category shown' : 'Category hidden' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// A new dessert comes with its first size, or several sizes at once.
router.post('/api/desserts', requireAdmin, async (req, res) => {
  const name = cleanName(req.body.name, 100, 'Dessert name');
  if (name.error) return fail(res, 400, name.error);

  const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
  if (description.length > 500) {
    return fail(res, 400, 'Description is too long (500 characters max)');
  }
  const lead = req.body.lead_time_days === undefined ? 0 : Number(req.body.lead_time_days);
  if (!Number.isInteger(lead) || lead < 0 || lead > 32767) {
    return fail(res, 400, 'Lead time must be a whole number of days, 0 or more');
  }
  const categoryId = Number(req.body.category_id);
  if (!Number.isInteger(categoryId) || categoryId < 1) {
    return fail(res, 400, 'Choose a category');
  }
  // A brand new dessert has no recipe and no confirmation, so it starts off
  // the menu. Asking for it on the menu is refused in plain words.
  if (req.body.is_available !== undefined) {
    if (typeof req.body.is_available !== 'boolean') {
      return fail(res, 400, 'is_available must be true or false');
    }
    if (req.body.is_available) {
      return fail(res, 400, ALLERGEN_GATE_MESSAGE);
    }
  }

  const sizes = Array.isArray(req.body.sizes) ? req.body.sizes : [];
  if (sizes.length === 0) {
    return fail(res, 400, 'Add at least one size');
  }
  if (sizes.length > 20) {
    return fail(res, 400, 'Too many sizes (20 max)');
  }

  const labels = new Set();
  const cleanSizes = [];
  for (const s of sizes) {
    const label = cleanName(s.label, 30, 'Size label');
    if (label.error) return fail(res, 400, label.error);
    const key = label.value.toLowerCase();
    if (labels.has(key)) {
      return fail(res, 400, 'Size labels must be different on one dessert');
    }
    labels.add(key);

    const price = cleanPrice(s.price);
    if (price.error) return fail(res, 400, price.error);
    const mult = cleanMultiplier(s.recipe_multiplier);
    if (mult.error) return fail(res, 400, mult.error);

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
      return fail(res, 400, 'Choose a category that exists');
    }

    const [d] = await conn.query(
      `INSERT INTO dessert (category_id, name, description, lead_time_days, is_available)
       VALUES (?, ?, ?, ?, 0)`,
      [categoryId, name.value, description || null, lead]
    );
    const rows = cleanSizes.map(s => [d.insertId, s.label, s.price, s.mult]);
    await conn.query(
      'INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier) VALUES ?',
      [rows]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Dessert added. Add its ingredients, confirm the allergens, then put it on the menu.',
      dessert_id: d.insertId,
      name: name.value,
      is_available: false,
      allergen_confirmed: false
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That dessert name or size label is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.post('/api/desserts/:id/sizes', requireAdmin, async (req, res) => {
  const label = cleanName(req.body.label, 30, 'Size label');
  if (label.error) return fail(res, 400, label.error);
  const price = cleanPrice(req.body.price);
  if (price.error) return fail(res, 400, price.error);
  const mult = cleanMultiplier(req.body.recipe_multiplier);
  if (mult.error) return fail(res, 400, mult.error);

  try {
    const [d] = await db.query(
      'SELECT dessert_id FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return fail(res, 404, 'Dessert not found');

    const [r] = await db.query(
      `INSERT INTO dessert_size (dessert_id, label, price, recipe_multiplier)
       VALUES (?, ?, ?, ?)`,
      [d[0].dessert_id, label.value, price.value, mult.value]
    );
    res.status(201).json({ message: 'Size added', size_id: r.insertId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That size label is already used on this dessert');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

router.patch('/api/sizes/:id', requireAdmin, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.price !== undefined) {
    const price = cleanPrice(req.body.price);
    if (price.error) return fail(res, 400, price.error);
    sets.push('price = ?');
    params.push(price.value);
  }
  if (req.body.is_available !== undefined) {
    if (typeof req.body.is_available !== 'boolean') {
      return fail(res, 400, 'is_available must be true or false');
    }
    sets.push('is_available = ?');
    params.push(req.body.is_available ? 1 : 0);
  }
  if (sets.length === 0) {
    return fail(res, 400, 'Send a price or is_available');
  }

  params.push(req.params.id);
  try {
    // A size cannot go on the menu before its dessert has a recipe and a
    // confirmed allergen list. Turning it off is always allowed.
    if (req.body.is_available === true) {
      const [size] = await db.query(
        'SELECT dessert_id FROM dessert_size WHERE size_id = ?', [req.params.id]
      );
      if (size.length === 0) return fail(res, 404, 'Size not found');
      if (!(await canGoOnMenu(size[0].dessert_id))) {
        return fail(res, 400, ALLERGEN_GATE_MESSAGE);
      }
    }

    const [r] = await db.query(
      `UPDATE dessert_size SET ${sets.join(', ')} WHERE size_id = ?`, params
    );
    if (r.affectedRows === 0) return fail(res, 404, 'Size not found');
    res.json({ message: 'Size updated' });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Every dessert with its allergen state, for the staff and admin screens.
router.get('/api/desserts', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT d.dessert_id, d.category_id, c.name AS category, d.name,
              d.description, d.lead_time_days, d.is_available
       FROM dessert d
       JOIN category c ON c.category_id = d.category_id
       ORDER BY c.name, d.name`
    );
    const [sizeRows] = await db.query(
      `SELECT size_id, dessert_id, label, price, recipe_multiplier, is_available
       FROM dessert_size
       ORDER BY recipe_multiplier, label`
    );
    const [allergenRows] = await db.query(
      `SELECT r.dessert_id, a.allergen_id, a.name,
              MAX(CASE WHEN ia.kind = 'contains' THEN 1 ELSE 0 END) AS contains_it
       FROM recipe_item r
       JOIN ingredient_allergen ia ON ia.ingredient_id = r.ingredient_id
       JOIN allergen a ON a.allergen_id = ia.allergen_id
       GROUP BY r.dessert_id, a.allergen_id, a.name
       ORDER BY a.name`
    );
    const state = await dessertAllergenState(rows.map(r => r.dessert_id));

    const sizesBy = {};
    for (const s of sizeRows) {
      if (!sizesBy[s.dessert_id]) sizesBy[s.dessert_id] = [];
      sizesBy[s.dessert_id].push(s);
    }
    const allergensBy = {};
    for (const a of allergenRows) {
      if (!allergensBy[a.dessert_id]) {
        allergensBy[a.dessert_id] = { contains: [], may_contain: [] };
      }
      const bucket = a.contains_it
        ? allergensBy[a.dessert_id].contains
        : allergensBy[a.dessert_id].may_contain;
      bucket.push(a.name);
    }

    res.json(rows.map(r => {
      const s = state[r.dessert_id] || {};
      return {
        ...r,
        is_available: !!r.is_available,
        allergens: allergensBy[r.dessert_id] || { contains: [], may_contain: [] },
        allergen_confirmed: !!s.allergen_confirmed,
        allergen_checked_at: s.allergen_checked_at || null,
        allergen_checked_by: s.allergen_checked_by || null,
        has_recipe: !!s.has_recipe,
        sizes: sizesBy[r.dessert_id] || []
      };
    }));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Edit a dessert. It may go on the menu only with a recipe and a confirmed
// allergen list; it may always be taken off.
router.put('/api/desserts/:id', requireAdmin, async (req, res) => {
  const sets = [];
  const params = [];

  if (req.body.name !== undefined) {
    const name = cleanName(req.body.name, 100, 'Dessert name');
    if (name.error) return fail(res, 400, name.error);
    sets.push('name = ?');
    params.push(name.value);
  }
  if (req.body.description !== undefined) {
    const description = typeof req.body.description === 'string'
      ? req.body.description.trim() : '';
    if (description.length > 500) {
      return fail(res, 400, 'Description is too long (500 characters max)');
    }
    sets.push('description = ?');
    params.push(description || null);
  }
  if (req.body.lead_time_days !== undefined) {
    const lead = Number(req.body.lead_time_days);
    if (!Number.isInteger(lead) || lead < 0 || lead > 32767) {
      return fail(res, 400, 'Lead time must be a whole number of days, 0 or more');
    }
    sets.push('lead_time_days = ?');
    params.push(lead);
  }
  if (req.body.is_available !== undefined) {
    if (typeof req.body.is_available !== 'boolean') {
      return fail(res, 400, 'is_available must be true or false');
    }
    sets.push('is_available = ?');
    params.push(req.body.is_available ? 1 : 0);
  }
  if (sets.length === 0) {
    return fail(res, 400, 'Send a name, description, lead time or is_available');
  }

  try {
    const [d] = await db.query(
      'SELECT dessert_id FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return fail(res, 404, 'Dessert not found');

    if (req.body.is_available === true && !(await canGoOnMenu(d[0].dessert_id))) {
      return fail(res, 400, ALLERGEN_GATE_MESSAGE);
    }

    params.push(d[0].dessert_id);
    await db.query(`UPDATE dessert SET ${sets.join(', ')} WHERE dessert_id = ?`, params);
    res.json({ message: 'Dessert updated' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return fail(res, 409, 'That dessert name is already used');
    }
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// The owner says the allergen list of this dessert is right. Refused until
// the dessert has ingredients to derive the list from.
router.post('/api/desserts/:id/allergen-check', requireAdmin, async (req, res) => {
  try {
    const [d] = await db.query(
      'SELECT dessert_id, name FROM dessert WHERE dessert_id = ?', [req.params.id]
    );
    if (d.length === 0) return fail(res, 404, 'Dessert not found');

    const [lines] = await db.query(
      'SELECT COUNT(*) AS n FROM recipe_item WHERE dessert_id = ?', [d[0].dessert_id]
    );
    if (Number(lines[0].n) === 0) {
      return fail(res, 400, 'Add the ingredients first, then confirm the allergens.');
    }

    await db.query(
      `UPDATE dessert SET allergen_checked_at = NOW(), allergen_checked_by = ?
       WHERE dessert_id = ?`,
      [req.session.user.user_id, d[0].dessert_id]
    );

    const state = (await dessertAllergenState([d[0].dessert_id]))[d[0].dessert_id];
    res.json({
      message: 'Allergen list confirmed',
      dessert_id: d[0].dessert_id,
      allergens: await dessertAllergens(d[0].dessert_id),
      ...state
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

module.exports = router;
