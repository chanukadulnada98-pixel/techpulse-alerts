const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');

function resolveJwtSecret() {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (secret && secret !== 'change-this-to-a-long-random-secret-key') {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be set to a strong secret in production.');
  }
  console.warn('[Auth] JWT_SECRET not set — using a temporary random secret for this local dev session.');
  return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

async function requireAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    const [users] = await pool.query(
      `SELECT u.id, u.email, u.display_name, u.role_id, u.is_active,
              r.code AS role_code, r.label AS role_label
       FROM admin_users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ? AND u.is_active = 1
       LIMIT 1`,
      [decoded.sub]
    );

    if (!users.length) {
      return res.status(401).json({ error: 'Invalid or disabled admin account' });
    }

    const [screenRows] = await pool.query(
      `SELECT s.id, s.code, s.label
       FROM role_screen_permissions rsp
       JOIN screens s ON s.id = rsp.screen_id
       WHERE rsp.role_id = ?
       ORDER BY s.id ASC`,
      [users[0].role_id]
    );

    req.admin = {
      ...users[0],
      screens: screenRows.map((s) => s.code),
      screenDetails: screenRows,
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireScreen(screenCode) {
  return (req, res, next) => {
    if (!req.admin || !req.admin.screens.includes(screenCode)) {
      return res.status(403).json({ error: `Access denied for screen '${screenCode}'` });
    }
    next();
  };
}

module.exports = {
  JWT_SECRET,
  requireAdmin,
  requireScreen,
};
