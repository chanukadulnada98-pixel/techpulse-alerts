const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { getSslConfig } = require('./db');

const rootDir = path.join(__dirname, '..', '..');

/**
 * Ensures the normalized database, tables, seed lookup rows, initial sources,
 * and default Super Admin exist. Safe to run repeatedly on every boot.
 */
async function ensureDatabaseReady() {
  const dbName = (process.env.DB_NAME || 'techpulse_news').replace(/[^a-zA-Z0-9_]/g, '');
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    ssl: getSslConfig(),
    multipleStatements: true,
    charset: 'utf8mb4',
  });

  try {
    const schemaSql = fs
      .readFileSync(path.join(rootDir, 'sql', 'schema.sql'), 'utf8')
      .replace(/techpulse_news/g, dbName);
    const seedSql = fs
      .readFileSync(path.join(rootDir, 'sql', 'seed.sql'), 'utf8')
      .replace(/techpulse_news/g, dbName);

    await connection.query(schemaSql);
    await connection.query(seedSql);

    const adminEmail = (process.env.ADMIN_EMAIL || 'admin@techpulse.local').trim().toLowerCase();
    const adminPass = process.env.ADMIN_PASSWORD || 'admin123';

    const [existing] = await connection.query(
      `SELECT id FROM \`${dbName}\`.admin_users WHERE email = ? LIMIT 1`,
      [adminEmail]
    );

    if (!existing.length) {
      const hash = await bcrypt.hash(adminPass, 10);
      await connection.query(
        `INSERT INTO \`${dbName}\`.admin_users (email, display_name, password_hash, role_id, is_active) VALUES (?, ?, ?, 1, 1)`,
        [adminEmail, 'Super Admin', hash]
      );
      console.log(`[DB] Created Super Admin: ${adminEmail}`);
    }
  } finally {
    await connection.end();
  }
}

module.exports = { ensureDatabaseReady };
