// Brings an older dessert_order database up to what this app needs.
//
// It reads schema.sql and compares it with the database:
//   - a table that is missing is created,
//   - a table that is there gets the columns it is missing.
// It never deletes a row and never changes a row it has, so it is safe to run
// more than once.
//
//   npm install
//   node scripts/upgrade-db.js
//
// Add --print to see the statements it would run, and touch nothing.
// It uses the DB_* values in .env. The server can stay off.

const fs = require('fs');
const path = require('path');

// A folder that was unzipped fresh has no packages yet. Say so in plain words
// instead of showing Node's long stack trace.
try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
  require('mysql2/promise');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    console.error('The packages this folder needs are not installed yet.');
    console.error('Open the dessert-orders folder in the terminal and run:  npm install');
    console.error('Then run:  node scripts/upgrade-db.js');
    process.exit(1);
  }
  throw err;
}

const mysql = require('mysql2/promise');

const DB_NAME = process.env.DB_NAME || 'dessert_order';
const SCHEMA_PATH = path.join(__dirname, '..', 'schema.sql');
const PRINT_ONLY = process.argv.includes('--print');

// Lines inside a table that are not a column. A foreign key or a check rule can
// run over more than one line, and those later lines start with ON or AND.
const NOT_A_COLUMN = /^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FOREIGN|CHECK|ON|AND|OR|REFERENCES)\b/i;

// A column line has a type from this list after its name. Anything else is a
// later line of a rule, not a column.
const A_TYPE = /^(INT|TINYINT|SMALLINT|MEDIUMINT|BIGINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|VARCHAR|CHAR|TEXT|TINYTEXT|MEDIUMTEXT|LONGTEXT|DATE|DATETIME|TIMESTAMP|TIME|YEAR|BOOLEAN|BOOL|ENUM|JSON)\b/i;

// Reads schema.sql and gives, for each table: its full CREATE statement and
// its column lines, in the order the file has them. The file is written so
// that a table comes after the tables it points at.
function readSchema() {
  const text = fs
    .readFileSync(SCHEMA_PATH, 'utf8')
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');

  const tables = [];
  const re = /CREATE TABLE\s+(\w+)\s*\(([\s\S]*?)\n\)\s*ENGINE=[^;]*;/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const name = match[1];
    const columns = [];
    for (const raw of match[2].split('\n')) {
      const line = raw.trim().replace(/,$/, '');
      if (!line || NOT_A_COLUMN.test(line)) continue;
      const parts = /^(\w+)\s+(\S.*)$/.exec(line);
      if (!parts || !A_TYPE.test(parts[2])) continue;
      columns.push({ name: parts[1], definition: `${parts[1]} ${parts[2]}` });
    }
    tables.push({ name, statement: match[0], columns });
  }
  return tables;
}

async function main() {
  const tables = readSchema();
  if (tables.length === 0) {
    console.error('schema.sql was not found next to this folder, or it has no CREATE TABLE.');
    process.exit(1);
  }

  if (PRINT_ONLY) {
    for (const t of tables) {
      console.log(`${t.name}: ${t.columns.map((c) => c.name).join(', ')}`);
    }
    return;
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: DB_NAME
  });

  let changed = 0;
  const problems = [];
  try {
    for (const table of tables) {
      const [found] = await conn.query(
        `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [DB_NAME, table.name]
      );

      if (found.length === 0) {
        console.log(`adding  the ${table.name} table ...`);
        try {
          await conn.query(table.statement);
          console.log(`added   the ${table.name} table`);
          changed += 1;
        } catch (err) {
          problems.push(`the ${table.name} table: ${err.message}`);
        }
        continue;
      }

      const have = new Set(found.map((r) => r.name));
      for (const column of table.columns) {
        if (have.has(column.name)) continue;
        try {
          await conn.query(`ALTER TABLE ${table.name} ADD COLUMN ${column.definition}`);
          console.log(`added   ${table.name}.${column.name}`);
          changed += 1;
        } catch (err) {
          problems.push(`${table.name}.${column.name}: ${err.message}`);
        }
      }
    }
  } finally {
    await conn.end();
  }

  console.log('');
  if (problems.length > 0) {
    console.log('These parts could not be added:');
    for (const p of problems) console.log(`  ${p}`);
    console.log('A clean start is simpler: drop the database and load schema.sql again.');
  }
  if (changed === 0) {
    console.log('The database already has everything this app needs.');
  } else {
    console.log(`${changed} ${changed === 1 ? 'thing' : 'things'} added. Your data is untouched.`);
    console.log('Now start the server with: npm start');
  }
}

main().catch((err) => {
  console.error('');
  console.error('The database could not be changed:', err && err.message ? err.message : err);
  console.error('Check DB_HOST, DB_USER, DB_PASSWORD and DB_NAME in .env, and that MySQL is running.');
  process.exit(1);
});
