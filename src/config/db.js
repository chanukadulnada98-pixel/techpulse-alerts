const mysql = require('mysql2/promise');
require('dotenv').config();

function getSslConfig() {
  if (String(process.env.DB_SSL || '').toLowerCase() === 'true') {
    return { minVersion: 'TLSv1.2', rejectUnauthorized: true };
  }
  return undefined;
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'techpulse_news',
  ssl: getSslConfig(),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4',
});

async function getSetting(key, fallback = '') {
  const [rows] = await pool.query(
    'SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1',
    [key]
  );
  return rows.length ? rows[0].setting_value : fallback;
}

async function getAllSettings() {
  const [rows] = await pool.query(
    'SELECT id, setting_key, setting_value, label FROM app_settings ORDER BY id ASC'
  );
  return rows;
}

async function getLookupId(table, code) {
  const allowedTables = new Set([
    'scrape_methods',
    'article_statuses',
    'alert_statuses',
    'scrape_run_statuses',
    'roles',
    'screens',
  ]);
  if (!allowedTables.has(table)) {
    throw new Error(`Invalid lookup table: ${table}`);
  }
  const [rows] = await pool.query(
    `SELECT id FROM ${table} WHERE code = ? LIMIT 1`,
    [code]
  );
  if (!rows.length) {
    throw new Error(`Lookup code '${code}' not found in ${table}`);
  }
  return rows[0].id;
}

module.exports = {
  pool,
  getSslConfig,
  getSetting,
  getAllSettings,
  getLookupId,
};
