require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('./db');

(async () => {
  const [username, password] = process.argv.slice(2);
  if (!username || !password || password.length < 8) {
    console.log('Usage: node create-admin.js <username> <password, 8+ characters>');
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  const [existing] = await db.query(
    'SELECT user_id FROM user_account WHERE username = ?', [username]
  );

  if (existing.length) {
    await db.query(
      'UPDATE user_account SET password_hash = ?, role = ? WHERE user_id = ?',
      [hash, 'admin', existing[0].user_id]
    );
    console.log('Updated existing account');
  } else {
    await db.query(
      'INSERT INTO user_account (username, password_hash, role) VALUES (?, ?, ?)',
      [username, hash, 'admin']
    );
    console.log('Admin created');
  }
  process.exit(0);
})();