// The Express app: it wires the middleware and the route files together and
// serves the pages in public/. The work itself lives in routes/.
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const { apiGate } = require('./middleware');
const { fail } = require('./lib/helpers');

const PORT = Number(process.env.PORT) || 3000;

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

// Data can change between two visits to a page, so a browser must never show
// a saved copy of an answer. Every API reply is fresh.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Every API call goes through this one gate.
app.use('/api', apiGate);

app.use(require('./routes/accounts'));
app.use(require('./routes/menu'));
app.use(require('./routes/orders'));
app.use(require('./routes/kitchen'));
app.use(require('./routes/discounts'));

// Any other API path gets the same error shape, not an HTML page.
app.use('/api', (req, res) => fail(res, 404, 'Not found'));

// Bad JSON and any error a route passes on also use the same shape.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.parse.failed') {
    return fail(res, 400, 'The request body is not valid JSON');
  }
  console.error(err);
  return fail(res, 500, 'Database error');
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log('Running on http://localhost:' + PORT);
});
