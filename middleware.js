// The API gate: a session is needed, some paths are open to visitors, and a
// customer may only reach a few of them. The role guards live here too.
const db = require('./db');
const { fail } = require('./lib/helpers');

const CUSTOMER_PATHS = [
  /^\/me$/,
  /^\/me\/password$/,
  /^\/menu$/,
  /^\/my\/addresses$/,
  /^\/my\/addresses\/\d+$/,
  /^\/my\/orders$/,
  /^\/my\/orders\/\d+$/,
  /^\/orders$/,
  /^\/orders\/\d+\/(cancel|payments|discount)$/
];

async function sessionGate(req, res, next) {
  if (!req.session.user) {
    return fail(res, 401, 'Please log in');
  }

  try {
    const [rows] = await db.query(
      'SELECT user_id, role, is_active, must_change_password FROM user_account WHERE user_id = ?',
      [req.session.user.user_id]
    );
    if (rows.length === 0 || !rows[0].is_active) {
      return req.session.destroy(() => fail(res, 401, 'Please log in'));
    }

    const role = rows[0].role;
    const mustChange = !!rows[0].must_change_password;
    req.session.user = { user_id: rows[0].user_id, role, must_change_password: mustChange };

    // While a password change is pending, only these two routes work
    if (mustChange && !['/me', '/me/password'].includes(req.path)) {
      return fail(res, 403, 'You must change your password first', { code: 'PASSWORD_CHANGE_REQUIRED' });
    }

    if (role === 'customer' && !CUSTOMER_PATHS.some(re => re.test(req.path))) {
      return fail(res, 403, 'Not allowed');
    }

    next();
  } catch (err) {
    console.error(err);
    fail(res, 500, 'Database error');
  }
}

// The paths that work without a session.
const PUBLIC_API_PATHS = [/^\/login$/, /^\/register$/, /^\/check-phone$/, /^\/logout$/];

async function apiGate(req, res, next) {
  if (PUBLIC_API_PATHS.some(re => re.test(req.path))) return next();
  return sessionGate(req, res, next);
}

function requireStaff(req, res, next) {
  if (!['admin', 'staff'].includes(req.session.user.role)) {
    return fail(res, 403, 'Staff only');
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.user.role !== 'admin') {
    return fail(res, 403, 'Admins only');
  }
  next();
}

module.exports = { apiGate, requireStaff, requireAdmin };
