const express = require('express');
const { pool, getSetting, getLookupId } = require('../config/db');
const { sseHandler } = require('../services/sse');
const { isPushConfigured } = require('../services/push');
const { scrapeAllDueSources, assertPublicHttpUrl, sha256 } = require('../services/scraper');

const router = express.Router();

// Public app configuration & VAPID public key
router.get('/config', async (req, res) => {
  try {
    const appName = await getSetting('app_name', 'TechPulse Alerts');
    res.json({
      appName,
      pushEnabled: isPushConfigured(),
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Active categories (DB-driven, never hardcoded)
router.get('/categories', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, slug, label FROM categories WHERE is_active = 1 ORDER BY id ASC'
    );
    res.json({ categories: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Active sources list for filter badges
router.get('/sources', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, base_url FROM sources WHERE is_active = 1 ORDER BY name ASC'
    );
    res.json({ sources: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Public Esana-style live news feed
router.get('/articles', async (req, res) => {
  try {
    const publishedId = await getLookupId('article_statuses', 'published');
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const sourceId = req.query.source_id ? Number(req.query.source_id) : null;
    const breakingOnly = req.query.breaking === '1';
    const q = (req.query.q || '').trim();

    const where = ['a.status_id = ?'];
    const params = [publishedId];

    if (categoryId) {
      where.push('EXISTS (SELECT 1 FROM article_categories ac2 WHERE ac2.article_id = a.id AND ac2.category_id = ?)');
      params.push(categoryId);
    }
    if (sourceId) {
      where.push('a.source_id = ?');
      params.push(sourceId);
    }
    if (breakingOnly) {
      where.push('a.is_breaking = 1');
    }
    if (q) {
      where.push('(a.title LIKE ? OR a.summary LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }

    const [rows] = await pool.query(
      `SELECT a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking,
              a.published_at, a.scraped_at,
              s.id AS source_id, s.name AS source_name,
              MIN(c.id) AS category_id, MIN(c.slug) AS category_slug, MIN(c.label) AS category_label
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       LEFT JOIN article_categories ac ON ac.article_id = a.id
       LEFT JOIN categories c ON c.id = ac.category_id
       WHERE ${where.join(' AND ')}
       GROUP BY a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking, a.published_at, a.scraped_at, s.id, s.name
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json({ articles: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Live Server-Sent Events stream
router.get('/stream', sseHandler);

// Subscribe to instant Web Push notifications
router.post('/push/subscribe', async (req, res) => {
  try {
    const { subscription, categoryIds } = req.body || {};
    if (!subscription || !subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
      return res.status(400).json({ error: 'Invalid Web Push subscription payload' });
    }
    // Validate push endpoint is a public HTTPS URL (prevents SSRF via fake push endpoints)
    try {
      const epUrl = assertPublicHttpUrl(subscription.endpoint);
      if (epUrl.protocol !== 'https:') {
        return res.status(400).json({ error: 'Push endpoint must use HTTPS' });
      }
    } catch {
      return res.status(400).json({ error: 'Invalid push endpoint URL' });
    }

    const endpointHash = sha256(subscription.endpoint);
    await pool.query(
      `INSERT INTO push_subscriptions (endpoint_hash, endpoint, p256dh, auth, is_active)
       VALUES (?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE
         endpoint = VALUES(endpoint),
         p256dh = VALUES(p256dh),
         auth = VALUES(auth),
         is_active = 1`,
      [endpointHash, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
    );

    const [[subRow]] = await pool.query(
      'SELECT id FROM push_subscriptions WHERE endpoint_hash = ? LIMIT 1',
      [endpointHash]
    );

    // Replace category preferences in pure-numeric junction table
    await pool.query('DELETE FROM subscription_categories WHERE subscription_id = ?', [subRow.id]);
    if (Array.isArray(categoryIds) && categoryIds.length) {
      const cleanIds = categoryIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      for (const catId of cleanIds) {
        await pool.query(
          'INSERT IGNORE INTO subscription_categories (subscription_id, category_id) VALUES (?, ?)',
          [subRow.id, catId]
        );
      }
    }

    res.json({ ok: true, subscriptionId: subRow.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Unsubscribe from Web Push
router.post('/push/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body || {};
    if (!endpoint) return res.status(400).json({ error: 'endpoint required' });
    const endpointHash = sha256(endpoint);
    await pool.query('UPDATE push_subscriptions SET is_active = 0 WHERE endpoint_hash = ?', [endpointHash]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Protected cron endpoint for external free cron services (Cloudflare / cron-job.org)
async function handleCronScrape(req, res) {
  try {
    const secret = req.headers['x-cron-secret'] || req.query.secret;
    const expected = process.env.CRON_SECRET;
    if (!expected || secret !== expected) {
      return res.status(403).json({ error: 'Invalid cron secret' });
    }
    const forceAll = req.query.force === '1';
    const results = await scrapeAllDueSources({ forceAll, sendAlerts: true });
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

router.post('/cron/scrape', handleCronScrape);
router.get('/cron/scrape', handleCronScrape);

module.exports = router;
