// Runs one SQL statement for the smoke test, using the app's own packages and
// the DB_* values in .env. It prints SELECT rows tab separated, the same way
// "mysql -N -B -e" does, so the smoke test reads the same output on any machine.
//
// The test uses this instead of the mysql program, because that program is
// often not on the path on Windows even when MySQL itself is installed.
// Like the mysql program, it accepts more than one statement in one call
// ("INSERT ...; SELECT LAST_INSERT_ID();") and prints the rows of the last
// result that has rows.
//
//   node scripts/sql-runner.js "SELECT COUNT(*) FROM orders"

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mysql = require('mysql2/promise');

function cell(value) {
  if (value === null || value === undefined) return 'NULL';
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

async function main() {
  const sqlText = process.argv.slice(2).join(' ').trim();
  if (!sqlText) return;

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'dessert_order',
    multipleStatements: true
  });

  try {
    const [result] = await conn.query(sqlText);
    // One SELECT gives an array of row objects. More than one statement gives
    // an array of results, where the SELECT result is the only array.
    const isList = Array.isArray(result) && result.some(
      (r) => Array.isArray(r) || (r && typeof r === 'object' && 'affectedRows' in r)
    );
    let rows = [];
    if (isList) {
      for (const r of result) if (Array.isArray(r)) rows = r;
    } else if (Array.isArray(result)) {
      rows = result;
    }
    for (const row of rows) {
      console.log(Object.values(row).map(cell).join('\t'));
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
