const express = require('express');
const db = require('./db');
const app = express();

app.use(express.static('public'));

app.get('/api/desserts', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM dessert');
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

app.listen(3000, () => {
  console.log('Running on http://localhost:3000');
});