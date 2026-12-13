// Orders: placing, moving, paying, refunding and promo codes.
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
// Customer orders
// ---------------------------------------------------------------------

const ORDER_SUMMARY = `
  SELECT o.order_id, o.created_at, o.due_date, o.status, o.fulfillment_type,
         o.delivery_address, o.delivery_fee, o.subtotal, o.discount_amount,
         o.discount_note, o.total, o.version,
         COALESCE((SELECT SUM(p.amount) FROM payment p
                   WHERE p.order_id = o.order_id), 0) AS paid
  FROM orders o`;

// The allergen list saved on an order line, as [{ name, kind }].
function parseAllergenSnapshot(text) {
  if (!text) return [];
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// The allergen list of each dessert right now, ready to be copied onto an
// order line. One ingredient that contains an allergen wins over "may contain".
async function allergenSnapshotsFor(dessertIds, conn = db) {
  if (dessertIds.length === 0) return {};
  const [rows] = await conn.query(
    `SELECT r.dessert_id, a.name,
            MAX(CASE WHEN ia.kind = 'contains' THEN 1 ELSE 0 END) AS contains_it
     FROM recipe_item r
     JOIN ingredient_allergen ia ON ia.ingredient_id = r.ingredient_id
     JOIN allergen a ON a.allergen_id = ia.allergen_id
     WHERE r.dessert_id IN (?)
     GROUP BY r.dessert_id, a.name
     ORDER BY a.name`,
    [dessertIds]
  );
  const out = {};
  for (const r of rows) {
    if (!out[r.dessert_id]) out[r.dessert_id] = [];
    out[r.dessert_id].push({
      name: r.name,
      kind: Number(r.contains_it) ? 'contains' : 'may_contain'
    });
  }
  return out;
}

// Add the refund that gave each payment back, if there is one.
function withReversals(payments, reversals) {
  return payments.map(p => ({
    ...p,
    reversed_by: reversals.filter(r => r.reversal_of === p.payment_id)
  }));
}

// Every status change writes one history row: who (account and employee),
// from which status, to which status, and what the person typed.
async function addStatusHistory(conn, orderId, userId, employeeId,
                                fromStatus, toStatus, note) {
  await conn.query(
    `INSERT INTO order_status_history
       (order_id, changed_by, employee_id, status, from_status, to_status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [orderId, userId, employeeId || null, toStatus, fromStatus || null,
     toStatus, note || null]
  );
}

// Stock that was drawn for an order goes back when the order is cancelled.
// One adjustment per ingredient, with the order number in the note, so the
// log explains itself. An order that never drew stock has nothing to return.
async function returnOrderStock(conn, orderId, employeeId) {
  const [drawn] = await conn.query(
    `SELECT ingredient_id, SUM(quantity_change) AS drawn
     FROM stock_movement
     WHERE order_id = ? AND reason = 'order_use'
     GROUP BY ingredient_id`,
    [orderId]
  );

  const rows = drawn
    .filter(d => Number(d.drawn) !== 0)
    .map(d => [
      d.ingredient_id,
      employeeId || null,
      -Number(d.drawn),
      'adjustment',
      'Order #' + orderId + ' cancelled: stock put back'
    ]);
  if (rows.length === 0) return 0;

  // A customer cancel has no employee behind it, so the store-side recorder
  // is used, the same one that records a customer's payment.
  const loggedBy = await onlineRecorderId(conn);
  for (const row of rows) row[1] = employeeId || loggedBy;

  // reason is 'adjustment', so the order link stays empty by design;
  // the note names the order it belongs to.
  await conn.query(
    `INSERT INTO stock_movement (ingredient_id, logged_by, quantity_change, reason, note)
     VALUES ?`,
    [rows]
  );
  return rows.length;
}

// A status note from the browser: text, trimmed, short, or nothing.
// Returns { note } or { error }.
function readStatusNote(value) {
  if (value === undefined || value === null) return { note: null };
  if (typeof value !== 'string') return { error: 'A note must be text' };
  const note = value.trim();
  if (note.length > 255) return { error: 'A note is too long (255 characters max)' };
  return { note: note || null };
}

async function itemsForOrders(orderIds, conn = db) {
  if (orderIds.length === 0) return {};
  const [rows] = await conn.query(
    `SELECT oi.order_item_id, oi.order_id, oi.size_id, oi.quantity, oi.unit_price,
            oi.note, oi.allergen_snapshot, s.label, d.name AS dessert,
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
    byOrder[r.order_id].push({
      ...r,
      allergens: parseAllergenSnapshot(r.allergen_snapshot),
      allergen_snapshot: undefined
    });
  }
  return byOrder;
}

router.get('/api/my/orders', async (req, res) => {
  try {
    const customerId = await myCustomerId(req.session.user.user_id);
    if (!customerId) return fail(res, 404, 'No customer profile for this account');

    const [orders] = await db.query(
      ORDER_SUMMARY + ' WHERE o.customer_id = ? ORDER BY o.created_at DESC, o.order_id DESC',
      [customerId]
    );
    const items = await itemsForOrders(orders.map(o => o.order_id));
    res.json(orders.map(o => ({ ...o, items: items[o.order_id] || [] })));
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// One order of the logged-in customer, with items, payments and history.
async function sendOrderDetail(req, res) {
  try {
    const customerId = await myCustomerId(req.session.user.user_id);
    if (!customerId) return fail(res, 404, 'No customer profile for this account');

    const [orders] = await db.query(
      ORDER_SUMMARY + ' WHERE o.order_id = ? AND o.customer_id = ?',
      [req.params.id, customerId]
    );
    if (orders.length === 0) return fail(res, 404, 'Order not found');

    const order = orders[0];
    const items = await itemsForOrders([order.order_id]);

    const [payments] = await db.query(
      `SELECT payment_id, amount, payment_method AS method, paid_date
       FROM payment WHERE order_id = ? ORDER BY paid_date, payment_id`,
      [order.order_id]
    );
    const [history] = await db.query(
      `SELECT h.status, h.from_status, h.to_status, h.note, h.changed_at,
              h.changed_by, u.username AS changed_by_name,
              e.first_name AS employee_first, e.last_name AS employee_last
       FROM order_status_history h
       LEFT JOIN user_account u ON u.user_id = h.changed_by
       LEFT JOIN employee e ON e.employee_id = h.employee_id
       WHERE h.order_id = ? ORDER BY h.changed_at, h.history_id`,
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
    fail(res, 500, 'Database error');
  }
}

router.get('/api/my/orders/:id', sendOrderDetail);

// A customer places an order from a cart. Prices, totals, the customer and
// the status all come from the server, never from the browser.
router.post('/api/orders', async (req, res) => {
  const { items, fulfillment_type = 'pickup' } = req.body;
  const dueDate = parseDueDate(req.body.due_date);

  if (!Array.isArray(items) || items.length === 0) {
    return fail(res, 400, 'Your cart is empty');
  }
  if (items.length > 50) {
    return fail(res, 400, 'Too many lines in one order (50 max)');
  }
  for (const i of items) {
    if (!Number.isInteger(i.size_id) || i.size_id < 1) {
      return fail(res, 400, 'Each line needs a valid size');
    }
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 100) {
      return fail(res, 400, 'Quantities must be whole numbers from 1 to 100');
    }
    if (i.note !== undefined && i.note !== null && typeof i.note !== 'string') {
      return fail(res, 400, 'A note must be text');
    }
    if (typeof i.note === 'string' && i.note.trim().length > 255) {
      return fail(res, 400, 'A note is too long (255 characters max)');
    }
  }
  if (!['pickup', 'delivery'].includes(fulfillment_type)) {
    return fail(res, 400, 'Fulfillment must be pickup or delivery');
  }
  if (!dueDate) {
    return fail(res, 400, 'Choose when you need the order');
  }
  if (dueDate.getTime() <= Date.now()) {
    return fail(res, 400, 'The date you need it must be in the future');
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
        return fail(res, 403, 'Only a customer account can place an order');
      }
    } else {
      const wanted = Number(req.body.customer_id);
      if (!Number.isInteger(wanted) || wanted < 1) {
        return fail(res, 400, 'Choose the customer for this order');
      }
      const [c] = await conn.query(
        'SELECT customer_id FROM customer WHERE customer_id = ?', [wanted]
      );
      if (c.length === 0) {
        return fail(res, 404, 'Customer not found');
      }
      customerId = wanted;
      handledBy = await myEmployeeId(req.session.user.user_id, conn);
      if (!handledBy) {
        return fail(res, 400, 'This account has no active employee record');
      }
    }

    // The order keeps its own copy of the text (orders.delivery_address).
    // A saved address only supplies the text for this order.
    let address = null;
    let newAddress = null;
    let usedSavedAddress = false;
    if (isDelivery) {
      const typed = (req.body.delivery_address || '').trim();
      const savedId = Number(req.body.address_id);

      if (isCustomer && Number.isInteger(savedId) && savedId > 0) {
        const [a] = await conn.query(
          'SELECT line FROM address WHERE address_id = ? AND customer_id = ?',
          [savedId, customerId]
        );
        if (a.length === 0) {
          return fail(res, 404, 'That address is not on your list');
        }
        address = a[0].line;
        usedSavedAddress = true;
      } else if (typed) {
        address = typed;
      } else {
        const [c] = await conn.query(
          'SELECT address FROM customer WHERE customer_id = ?', [customerId]
        );
        address = (c.length && c[0].address) ? c[0].address.trim() : '';
      }
      if (!address) {
        return fail(res, 400, 'A delivery address is required');
      }
      if (address.length > 255) {
        return fail(res, 400, 'The delivery address is too long (255 characters max)');
      }

      // A new address typed by a customer is saved to their list unless they
      // untick the box. It becomes the default only when they tick that.
      if (isCustomer && !usedSavedAddress && typed && req.body.save_address !== false) {
        const label = (typeof req.body.address_label === 'string'
          ? req.body.address_label.trim() : '') || 'Home';
        if (label.length > 30) {
          return fail(res, 400, 'The address label is too long (30 characters max)');
        }
        newAddress = { label, line: address, isDefault: req.body.make_default === true };
      }
    }

    await conn.beginTransaction();

    if (newAddress) {
      await saveCustomerAddress(
        conn, customerId, newAddress.label, newAddress.line, newAddress.isDefault
      );
    }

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

    // The check works in whole minutes, the same as the date box on the
    // page. Seconds are dropped, and one minute is allowed for the time it
    // takes to press the order button. So the earliest time the page shows
    // is a time the server accepts.
    const nowMinute = Math.floor(Date.now() / 60000) * 60000;
    const earliest = nowMinute + maxLead * 24 * 60 * 60 * 1000 - 60000;
    const dueMinute = Math.floor(dueDate.getTime() / 60000) * 60000;
    if (dueMinute < earliest) {
      throw new Error(maxLead + (maxLead === 1
        ? ' day of notice is needed for this order'
        : ' days of notice are needed for this order'));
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

    // Copy every allergen list onto its line now. Later recipe edits must
    // never change what the customer saw when they ordered.
    const snapshots = await allergenSnapshotsFor(
      [...new Set(items.map(i => byId[i.size_id].dessert_id))], conn
    );

    const rows = items.map(i => {
      const list = snapshots[byId[i.size_id].dessert_id] || [];
      return [
        result.insertId,
        i.size_id,
        i.quantity,
        round2(Number(byId[i.size_id].price)),
        (typeof i.note === 'string' && i.note.trim()) ? i.note.trim() : null,
        JSON.stringify(list)
      ];
    });
    await conn.query(
      `INSERT INTO order_item
         (order_id, size_id, quantity, unit_price, note, allergen_snapshot)
       VALUES ?`,
      [rows]
    );

    await addStatusHistory(
      conn, result.insertId, req.session.user.user_id, handledBy,
      null, 'pending', null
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
      return fail(res, 400, err.message);
    }
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// A customer cancels their own order, but only while it is still 'pending'.
router.post('/api/orders/:id/cancel', async (req, res) => {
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
      return fail(res, 404, 'Order not found');
    }

    const order = rows[0];
    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return fail(res, 404, 'Order not found');
      }
    }
    if (order.status === 'cancelled') {
      await conn.rollback();
      return fail(res, 400, 'This order is already cancelled');
    }
    if (order.status !== 'pending') {
      await conn.rollback();
      return fail(res, 400, 'Only a pending order can be cancelled. Please call the shop.');
    }

    const employeeId = await myEmployeeId(req.session.user.user_id, conn);
    await conn.query(
      "UPDATE orders SET status = 'cancelled', version = version + 1 WHERE order_id = ?",
      [order.order_id]
    );
    await addStatusHistory(
      conn, order.order_id, req.session.user.user_id, employeeId,
      order.status, 'cancelled', null
    );

    // A customer cancels while the order is pending, so no stock was drawn.
    // This is here so the rule holds if that ever changes.
    const putBack = await returnOrderStock(conn, order.order_id, employeeId);

    await conn.commit();
    res.json({ message: 'Order cancelled', stock_returned: putBack });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Record money received. A customer may pay their own order; staff and admin
// may record a payment for any order.
router.post('/api/orders/:id/payments', async (req, res) => {
  const method = req.body.method || 'cash';
  const amount = round2(Number(req.body.amount));
  const isCustomer = req.session.user.role === 'customer';

  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(res, 400, 'Amount must be more than 0');
  }
  if (!PAYMENT_METHODS.includes(method)) {
    return fail(res, 400, 'Payment method must be cash, gcash or bank transfer');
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
      return fail(res, 404, 'Order not found');
    }

    const order = rows[0];
    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return fail(res, 404, 'Order not found');
      }
    }
    if (order.status === 'cancelled') {
      await conn.rollback();
      return fail(res, 400, 'This order is cancelled. No new payments.');
    }

    const [paidRows] = await conn.query(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payment WHERE order_id = ?',
      [order.order_id]
    );
    const balance = round2(Number(order.total) - Number(paidRows[0].paid));
    if (balance <= 0) {
      await conn.rollback();
      return fail(res, 400, 'This order is already fully paid');
    }
    if (amount > balance) {
      await conn.rollback();
      return fail(res, 400, 'Payment is more than the balance (PHP ' + balance.toFixed(2) + ')');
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
        return fail(res, 400, 'This account has no employee record');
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
    fail(res, 500, 'Database error');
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

// The staff order list: one row per order, with the customer and the money.
router.get('/api/orders', requireStaff, async (req, res) => {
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
    return fail(res, 400, 'Unknown filter. Use open, today, overdue, unpaid, refund or all.');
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
    fail(res, 500, 'Database error');
  }
});

// How many orders sit in each tab. One query, so the tabs and the list
// always agree with the same rules.
router.get('/api/orders/counts', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT
         COALESCE(SUM(o.status IN ('pending', 'baking', 'ready')), 0) AS open_count,
         COALESCE(SUM(DATE(o.due_date) = CURDATE()
           AND o.status NOT IN ('completed', 'cancelled')), 0) AS today_count,
         COALESCE(SUM(o.due_date < NOW()
           AND o.status IN ('pending', 'baking', 'ready')), 0) AS overdue_count,
         COALESCE(SUM(o.status <> 'cancelled'
           AND o.total - ${PAID_EXPR} > 0.004), 0) AS unpaid_count,
         COALESCE(SUM(o.total - ${PAID_EXPR} < -0.004), 0) AS refund_count,
         COUNT(*) AS all_count
       FROM orders o`
    );
    const r = rows[0];
    res.json({
      open: Number(r.open_count),
      today: Number(r.today_count),
      overdue: Number(r.overdue_count),
      unpaid: Number(r.unpaid_count),
      refund: Number(r.refund_count),
      all: Number(r.all_count)
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// The staff view of one order: everything a customer sees, plus contact
// details and who recorded each payment.
router.get('/api/orders/:id', requireStaff, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT o.order_id, o.created_at, o.due_date, o.status, o.fulfillment_type,
              o.delivery_address, o.delivery_fee, o.subtotal, o.discount_amount,
              o.discount_note, o.total, o.version,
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
    if (rows.length === 0) return fail(res, 404, 'Order not found');
    const order = rows[0];

    const items = await itemsForOrders([order.order_id]);

    const [payments] = await db.query(
      `SELECT p.payment_id, p.amount, p.payment_method AS method, p.paid_date,
              p.recorded_by, p.reversal_of, e.first_name, e.last_name
       FROM payment p
       LEFT JOIN employee e ON e.employee_id = p.recorded_by
       WHERE p.order_id = ? ORDER BY p.paid_date, p.payment_id`,
      [order.order_id]
    );
    const [reversals] = await db.query(
      `SELECT payment_id, reversal_of, amount, paid_date FROM payment
       WHERE order_id = ? AND reversal_of IS NOT NULL`,
      [order.order_id]
    );
    const [history] = await db.query(
      `SELECT h.status, h.from_status, h.to_status, h.note, h.changed_at,
              h.changed_by, u.username AS changed_by_name,
              e.first_name AS employee_first, e.last_name AS employee_last
       FROM order_status_history h
       LEFT JOIN user_account u ON u.user_id = h.changed_by
       LEFT JOIN employee e ON e.employee_id = h.employee_id
       WHERE h.order_id = ? ORDER BY h.changed_at, h.history_id`,
      [order.order_id]
    );

    // Stock is drawn once. The page must know, so it stops offering the
    // button and says the stock is already out.
    const [drawn] = await db.query(
      `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM stock_movement
       WHERE order_id = ? AND reason = 'order_use'`,
      [order.order_id]
    );

    const paid = round2(Number(order.paid));
    res.json({
      ...order,
      customer_name: fullName(order, order.middle_initial),
      items: items[order.order_id] || [],
      payments: withReversals(payments, reversals),
      history,
      next_statuses: NEXT_STATUS[order.status] || [],
      stock_drawn: Number(drawn[0].n) > 0,
      stock_drawn_at: drawn[0].at || null,
      balance: order.status === 'cancelled' ? 0 : round2(Number(order.total) - paid)
    });
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
});

// Move an order through the statuses. Every change goes in the history.
router.patch('/api/orders/:id/status', requireStaff, async (req, res) => {
  const wanted = req.body.status;
  if (!ALL_STATUSES.includes(wanted)) {
    return fail(res, 400, 'Status must be one of: ' + ALL_STATUSES.join(', '));
  }

  // The page sends the version it loaded. Without it the server cannot tell
  // a fresh page from a stale one, so it refuses the change.
  const version = Number(req.body.version);
  if (!Number.isInteger(version) || version < 0) {
    return fail(res, 400, 'Send the version of the order you loaded');
  }

  const noteResult = readStatusNote(req.body.note);
  if (noteResult.error) return fail(res, 400, noteResult.error);
  // A cancel is the one move a panel will ask about later, so the reason is
  // required. It goes into the history with the employee who did it.
  if (wanted === 'cancelled' && !noteResult.note) {
    return fail(res, 400, 'Give a reason for cancelling this order');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT order_id, status, version FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Order not found');
    }

    // Someone changed the order after this page loaded it.
    if (Number(rows[0].version) !== version) {
      await conn.rollback();
      return fail(res, 409, 'Someone else changed this order. Reload the page and try again.', { version: rows[0].version });
    }

    const now = rows[0].status;
    if (now === wanted) {
      await conn.rollback();
      return fail(res, 400, 'This order is already ' + now);
    }
    if (!(NEXT_STATUS[now] || []).includes(wanted)) {
      await conn.rollback();
      return fail(res, 400, now === 'cancelled'
          ? 'A cancelled order stays cancelled'
          : 'A ' + now + ' order cannot become ' + wanted);
    }

    const employeeId = await myEmployeeId(req.session.user.user_id, conn);
    await conn.query(
      'UPDATE orders SET status = ?, version = version + 1 WHERE order_id = ?',
      [wanted, req.params.id]
    );
    await addStatusHistory(
      conn, req.params.id, req.session.user.user_id, employeeId,
      now, wanted, noteResult.note
    );

    // Stock that was already drawn for this order goes back on the log.
    const putBack = wanted === 'cancelled'
      ? await returnOrderStock(conn, req.params.id, employeeId)
      : 0;

    await conn.commit();
    res.json({
      message: wanted === 'cancelled' && putBack > 0
        ? 'Order is cancelled. Stock put back for ' + putBack + (putBack === 1 ? ' ingredient.' : ' ingredients.')
        : 'Order is now ' + wanted,
      status: wanted,
      version: version + 1,
      stock_returned: putBack
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

// Give money back on a cancelled order. Stored as a negative payment.
router.post('/api/orders/:id/refunds', requireAdmin, async (req, res) => {
  const method = req.body.method || 'cash';
  const amount = round2(Number(req.body.amount));

  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(res, 400, 'Refund amount must be more than 0');
  }
  if (!PAYMENT_METHODS.includes(method)) {
    return fail(res, 400, 'Refund method must be cash, gcash or bank transfer');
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
      return fail(res, 404, 'Order not found');
    }
    if (rows[0].status !== 'cancelled') {
      await conn.rollback();
      return fail(res, 400, 'Only a cancelled order can be refunded');
    }

    const [paidRows] = await conn.query(
      'SELECT COALESCE(SUM(amount), 0) AS paid FROM payment WHERE order_id = ?',
      [rows[0].order_id]
    );
    const paid = round2(Number(paidRows[0].paid));
    if (paid <= 0) {
      await conn.rollback();
      return fail(res, 400, 'Nothing was paid on this order');
    }
    if (amount > paid) {
      await conn.rollback();
      return fail(res, 400, 'Refund is more than what was paid (PHP ' + paid.toFixed(2) + ')');
    }

    // Which payment does this refund give back? The page picks one; without
    // a choice the latest payment that nothing has given back yet is used.
    let reversalOf = null;
    if (req.body.reversal_of !== undefined && req.body.reversal_of !== null) {
      const wanted = Number(req.body.reversal_of);
      if (!Number.isInteger(wanted) || wanted < 1) {
        await conn.rollback();
        return fail(res, 400, 'Choose the payment this refund gives back');
      }
      const [t] = await conn.query(
        'SELECT payment_id, amount FROM payment WHERE payment_id = ? AND order_id = ? AND amount > 0',
        [wanted, rows[0].order_id]
      );
      if (t.length === 0) {
        await conn.rollback();
        return fail(res, 400, 'That payment is not on this order');
      }
      if (amount > Number(t[0].amount)) {
        await conn.rollback();
        return fail(res, 400, 'Refund is more than that payment (PHP ' + Number(t[0].amount).toFixed(2) + ')');
      }
      const [used] = await conn.query(
        'SELECT payment_id FROM payment WHERE reversal_of = ? LIMIT 1', [wanted]
      );
      if (used.length) {
        await conn.rollback();
        return fail(res, 400, 'That payment was already given back');
      }
      reversalOf = wanted;
    } else {
      const [t] = await conn.query(
        `SELECT p.payment_id FROM payment p
         WHERE p.order_id = ? AND p.amount > 0
           AND NOT EXISTS (SELECT 1 FROM payment r WHERE r.reversal_of = p.payment_id)
         ORDER BY p.paid_date DESC, p.payment_id DESC LIMIT 1`,
        [rows[0].order_id]
      );
      if (t.length) reversalOf = t[0].payment_id;
    }

    const recordedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!recordedBy) {
      await conn.rollback();
      return fail(res, 400, 'This account has no active employee record');
    }

    const [refund] = await conn.query(
      `INSERT INTO payment (order_id, recorded_by, amount, payment_method, paid_date, reversal_of)
       VALUES (?, ?, ?, ?, CURDATE(), ?)`,
      [rows[0].order_id, recordedBy, -amount, method, reversalOf]
    );

    await conn.commit();
    res.status(201).json({
      message: 'Refund recorded',
      amount,
      payment_id: refund.insertId,
      reversal_of: reversalOf,
      still_owed_back: round2(Math.max(0, paid - amount))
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
// Drawing stock for an order (staff and admin)
// ---------------------------------------------------------------------

// One order may draw its stock once. Every line is the dessert's base recipe
// times the size multiplier times the ordered quantity, and it is negative.
router.post('/api/orders/:id/use-stock', requireStaff, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [orders] = await conn.query(
      'SELECT order_id, status FROM orders WHERE order_id = ? FOR UPDATE',
      [req.params.id]
    );
    if (orders.length === 0) {
      await conn.rollback();
      return fail(res, 404, 'Order not found');
    }
    const order = orders[0];

    if (!['baking', 'ready', 'completed'].includes(order.status)) {
      await conn.rollback();
      return fail(res, 400, 'Stock is drawn from the baking step on. This order is ' + order.status);
    }

    const [done] = await conn.query(
      `SELECT COUNT(*) AS n FROM stock_movement
       WHERE order_id = ? AND reason = 'order_use'`,
      [order.order_id]
    );
    if (Number(done[0].n) > 0) {
      await conn.rollback();
      return fail(res, 400, 'Stock was already drawn for this order');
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
      return fail(res, 400, 'This order has no items');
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
      return fail(res, 400, 'No recipe is set for the desserts on this order');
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
        return fail(res, 400, 'An ingredient in the recipe is missing');
      }
      const after = Number(row.stock) - draw;
      if (after < -0.0005) {
        await conn.rollback();
        return fail(res, 400, 'Not enough ' + row.name + ': need ' + draw +
            ', have ' + Number(row.stock));
      }
    }

    const loggedBy = await myEmployeeId(req.session.user.user_id, conn);
    if (!loggedBy) {
      await conn.rollback();
      return fail(res, 400, 'This account has no active employee record');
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
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});

router.post('/api/orders/:id/discount', async (req, res) => {
  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
  if (!code) return fail(res, 400, 'Type a promo code');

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
      return fail(res, 404, 'Order not found');
    }
    const order = rows[0];

    if (isCustomer) {
      const customerId = await myCustomerId(req.session.user.user_id);
      if (!customerId || order.customer_id !== customerId) {
        await conn.rollback();
        return fail(res, 404, 'Order not found');
      }
    }
    if (['cancelled', 'completed'].includes(order.status)) {
      await conn.rollback();
      return fail(res, 400, 'A closed order cannot take a promo code');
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
      return fail(res, 404, 'That promo code is not known');
    }
    const d = found[0];

    if (!d.is_active) {
      await conn.rollback();
      return fail(res, 400, 'That promo code is turned off');
    }

    // The database compares the days, so the server time zone is not in play.
    if (Number(d.not_yet)) {
      await conn.rollback();
      return fail(res, 400, 'That promo code is not valid yet');
    }
    if (Number(d.expired)) {
      await conn.rollback();
      return fail(res, 400, 'That promo code has expired');
    }

    // This order may already hold the code, and that does not use it twice.
    const already = Number(d.uses) - (order.discount_id === d.discount_id ? 1 : 0);
    if (d.max_uses !== null && already >= Number(d.max_uses)) {
      await conn.rollback();
      return fail(res, 400, 'That promo code has reached its limit');
    }

    const subtotal = Number(order.subtotal);
    let amount = d.discount_type === 'percent'
      ? round2(subtotal * Number(d.value) / 100)
      : round2(Number(d.value));
    const total = round2(subtotal - amount + Number(order.delivery_fee));
    if (total < 0) {
      await conn.rollback();
      return fail(res, 400, 'That code makes the total less than 0');
    }

    await conn.query(
      `UPDATE orders SET discount_id = ?, discount_amount = ?, discount_note = ?,
              total = ?, version = version + 1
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
    fail(res, 500, 'Database error');
  } finally {
    conn.release();
  }
});
module.exports = router;
