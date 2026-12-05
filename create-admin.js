require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('./db');

(async () => {
  const [username, password, firstName, lastName, phone] = process.argv.slice(2);

  if (!username || !password || !firstName || !lastName || !phone || password.length < 8) {
    console.log('Usage: node create-admin.js <username> <password, 8+ chars> <first name> <last name> <phone>');
    console.log('Put names with spaces in quotes, e.g. "Maria Clara"');
    process.exit(1);
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hash = await bcrypt.hash(password, 12);

    const [existing] = await conn.query(
      'SELECT user_id, role FROM user_account WHERE username = ?', [username]
    );

    let userId;
    if (existing.length) {
      if (existing[0].role !== 'admin') {
        throw new Error('That username belongs to a non-admin account');
      }
      userId = existing[0].user_id;
      await conn.query(
        'UPDATE user_account SET password_hash = ?, is_active = 1, must_change_password = 0 WHERE user_id = ?',
        [hash, userId]
      );
      console.log('Updated the existing admin account');
    } else {
      const [r] = await conn.query(
        "INSERT INTO user_account (username, password_hash, role) VALUES (?, ?, 'admin')",
        [username, hash]
      );
      userId = r.insertId;
      console.log('Admin account created');
    }

    const [emp] = await conn.query(
      'SELECT employee_id FROM employee WHERE user_id = ?', [userId]
    );
    if (emp.length === 0) {
      await conn.query(
        "INSERT INTO employee (user_id, last_name, first_name, phone, job_title, hire_date) VALUES (?, ?, ?, ?, 'Owner', CURDATE())",
        [userId, lastName, firstName, phone]
      );
      console.log('Employee record created');
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } finally {
    conn.release();
    process.exit();
  }
})();