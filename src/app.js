require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const { ensureDatabaseReady } = require('./config/bootstrap');
const { initPush } = require('./services/push');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');

const app = express();
app.set('trust proxy', 1);

// Basic security headers (zero extra dependencies)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Lightweight in-memory rate limiter for sensitive endpoints
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ error: 'Too many requests — please wait a few minutes and try again.' });
    }
    if (hits.size > 2000) hits.clear();
    next();
  };
}

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Rate limit admin login & public push subscribe
app.use('/api/admin/login', createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15 }));
app.use('/api/push/subscribe', createRateLimiter({ windowMs: 10 * 60 * 1000, max: 25 }));

// Initialize Web Push once
initPush();

// Lazy one-time DB bootstrap (great for both local and Vercel serverless cold starts)
let bootstrapPromise = null;
app.use(async (req, res, next) => {
  if (process.env.AUTO_SETUP_DB !== 'false' && req.path.startsWith('/api')) {
    if (!bootstrapPromise) {
      bootstrapPromise = ensureDatabaseReady().catch((err) => {
        console.error('[DB] Bootstrap warning:', err.message);
        bootstrapPromise = null;
      });
    }
    await bootstrapPromise;
  }
  next();
});

// Static PWA & Admin frontend (used when running locally with `npm start`)
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

// API routes
app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

// Dedicated Admin Panel entry route
app.get('/admin', (req, res) => {
  res.sendFile(path.join(publicDir, 'admin.html'));
});

// Health endpoint
app.get('/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

module.exports = app;
