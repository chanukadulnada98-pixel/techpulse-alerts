require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const { ensureDatabaseReady } = require('./config/bootstrap');
const { initPush } = require('./services/push');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');

const app = express();

app.use(cors());
app.use(express.json({ limit: '1mb' }));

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
