const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, getAllSettings, getLookupId } = require('../config/db');
const { JWT_SECRET, requireAdmin, requireScreen } = require('../middleware/auth');
const { scrapeSource, scrapeAllDueSources, testScrapeSource } = require('../services/scraper');
const { sendArticleAlert } = require('../services/push');
const { getConnectedCount, broadcastEvent } = require('../services/sse');

const router = express.Router();

// Admin Login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const [rows] = await pool.query(
      `SELECT u.id, u.email, u.display_name, u.password_hash, u.role_id, u.is_active,
              r.code AS role_code, r.label AS role_label
       FROM admin_users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.email = ? AND u.is_active = 1
       LIMIT 1`,
      [String(email).trim().toLowerCase()]
    );

    if (!rows.length) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ sub: user.id, roleId: user.role_id }, JWT_SECRET, { expiresIn: '12h' });
    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        roleCode: user.role_code,
        roleLabel: user.role_label,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// All routes below require Admin JWT
router.use(requireAdmin);

// Change current admin's own password
router.post('/change-password', async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }
    if (String(newPassword) === 'admin123') {
      return res.status(400).json({ error: 'Please choose a stronger password than admin123' });
    }

    const [[user]] = await pool.query(
      'SELECT id, password_hash FROM admin_users WHERE id = ? LIMIT 1',
      [req.admin.id]
    );
    const ok = user && (await bcrypt.compare(currentPassword, user.password_hash));
    if (!ok) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE admin_users SET password_hash = ? WHERE id = ?', [hash, req.admin.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Current admin session + reference lookup tables (no hardcoding in frontend!)
router.get('/me', async (req, res) => {
  try {
    const [[scrapeMethods], [articleStatuses], [roles], [screens]] = await Promise.all([
      pool.query('SELECT id, code, label FROM scrape_methods ORDER BY id ASC'),
      pool.query('SELECT id, code, label FROM article_statuses ORDER BY id ASC'),
      pool.query('SELECT id, code, label FROM roles ORDER BY id ASC'),
      pool.query('SELECT id, code, label FROM screens ORDER BY id ASC'),
    ]);

    res.json({
      admin: {
        id: req.admin.id,
        email: req.admin.email,
        displayName: req.admin.display_name,
        roleId: req.admin.role_id,
        roleCode: req.admin.role_code,
        roleLabel: req.admin.role_label,
        screens: req.admin.screens,
        screenDetails: req.admin.screenDetails,
      },
      lookups: { scrapeMethods, articleStatuses, roles, screens },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dashboard stats & recent scrape health logs
router.get('/dashboard', requireScreen('dashboard'), async (req, res) => {
  try {
    const publishedId = await getLookupId('article_statuses', 'published');
    const [[[articlesCount]], [[breakingCount]], [[sourcesCount]], [[subsCount]], [recentRuns]] =
      await Promise.all([
        pool.query('SELECT COUNT(*) AS count FROM articles WHERE status_id = ?', [publishedId]),
        pool.query('SELECT COUNT(*) AS count FROM articles WHERE status_id = ? AND is_breaking = 1', [publishedId]),
        pool.query('SELECT COUNT(*) AS count FROM sources WHERE is_active = 1'),
        pool.query('SELECT COUNT(*) AS count FROM push_subscriptions WHERE is_active = 1'),
        pool.query(
          `SELECT sr.id, sr.items_found, sr.items_new, sr.error_message, sr.started_at, sr.finished_at,
                  s.name AS source_name, srs.code AS status_code, srs.label AS status_label
           FROM scrape_runs sr
           JOIN sources s ON s.id = sr.source_id
           JOIN scrape_run_statuses srs ON srs.id = sr.status_id
           ORDER BY sr.id DESC
           LIMIT 20`
        ),
      ]);

    res.json({
      stats: {
        publishedArticles: articlesCount.count,
        breakingArticles: breakingCount.count,
        activeSources: sourcesCount.count,
        activeSubscribers: subsCount.count,
        liveViewers: getConnectedCount(),
      },
      recentRuns,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== SOURCES ====================
router.get('/sources', requireScreen('sources'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT s.*, sm.code AS method_code, sm.label AS method_label,
              c.label AS default_category_label
       FROM sources s
       JOIN scrape_methods sm ON sm.id = s.scrape_method_id
       JOIN categories c ON c.id = s.default_category_id
       ORDER BY s.id ASC`
    );
    res.json({ sources: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sources/test', requireScreen('sources'), async (req, res) => {
  try {
    const { feed_url, base_url, scrape_method_id, selector_config } = req.body || {};
    if (!feed_url) return res.status(400).json({ error: 'feed_url is required' });

    const [[method]] = await pool.query('SELECT code FROM scrape_methods WHERE id = ? LIMIT 1', [
      Number(scrape_method_id || 1),
    ]);
    const items = await testScrapeSource({
      feed_url,
      base_url,
      method_code: method ? method.code : 'rss',
      selector_config,
    });
    res.json({ ok: true, items });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/sources/scrape-all', requireScreen('sources'), async (req, res) => {
  try {
    const results = await scrapeAllDueSources({ forceAll: true, sendAlerts: true });
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sources/:id/scrape', requireScreen('sources'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT s.*, sm.code AS method_code
       FROM sources s
       JOIN scrape_methods sm ON sm.id = s.scrape_method_id
       WHERE s.id = ? LIMIT 1`,
      [Number(req.params.id)]
    );
    if (!rows.length) return res.status(404).json({ error: 'Source not found' });
    const result = await scrapeSource(rows[0], { sendAlerts: true });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sources', requireScreen('sources'), async (req, res) => {
  try {
    const {
      name,
      base_url,
      feed_url,
      scrape_method_id,
      default_category_id,
      poll_interval_sec,
      selector_config,
      auto_publish,
      auto_alert,
      is_active,
    } = req.body || {};

    if (!name || !base_url || !feed_url || !scrape_method_id || !default_category_id) {
      return res.status(400).json({ error: 'Missing required source fields' });
    }

    const [result] = await pool.query(
      `INSERT INTO sources
        (name, base_url, feed_url, scrape_method_id, default_category_id, poll_interval_sec, selector_config, auto_publish, auto_alert, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        base_url.trim(),
        feed_url.trim(),
        Number(scrape_method_id),
        Number(default_category_id),
        Math.max(Number(poll_interval_sec) || 180, 30),
        selector_config ? JSON.stringify(selector_config) : null,
        auto_publish ? 1 : 0,
        auto_alert ? 1 : 0,
        is_active === false ? 0 : 1,
      ]
    );
    res.status(201).json({ ok: true, id: result.insertId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sources/:id', requireScreen('sources'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const {
      name,
      base_url,
      feed_url,
      scrape_method_id,
      default_category_id,
      poll_interval_sec,
      selector_config,
      auto_publish,
      auto_alert,
      is_active,
    } = req.body || {};

    await pool.query(
      `UPDATE sources
       SET name = ?, base_url = ?, feed_url = ?, scrape_method_id = ?, default_category_id = ?,
           poll_interval_sec = ?, selector_config = ?, auto_publish = ?, auto_alert = ?, is_active = ?
       WHERE id = ?`,
      [
        name.trim(),
        base_url.trim(),
        feed_url.trim(),
        Number(scrape_method_id),
        Number(default_category_id),
        Math.max(Number(poll_interval_sec) || 180, 30),
        selector_config ? JSON.stringify(selector_config) : null,
        auto_publish ? 1 : 0,
        auto_alert ? 1 : 0,
        is_active ? 1 : 0,
        id,
      ]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sources/:id', requireScreen('sources'), async (req, res) => {
  try {
    await pool.query('DELETE FROM sources WHERE id = ?', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: 'Cannot delete source with existing articles; pause it instead.' });
  }
});

// ==================== CATEGORIES ====================
router.get('/categories', requireScreen('categories'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, slug, label, is_active FROM categories ORDER BY id ASC');
    res.json({ categories: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/categories', requireScreen('categories'), async (req, res) => {
  try {
    const { label, slug } = req.body || {};
    if (!label) return res.status(400).json({ error: 'label is required' });
    const cleanSlug = (slug || label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const [result] = await pool.query(
      'INSERT INTO categories (slug, label, is_active) VALUES (?, ?, 1)',
      [cleanSlug, label.trim()]
    );
    res.status(201).json({ ok: true, id: result.insertId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/categories/:id', requireScreen('categories'), async (req, res) => {
  try {
    const { label, slug, is_active } = req.body || {};
    await pool.query(
      'UPDATE categories SET label = ?, slug = ?, is_active = ? WHERE id = ?',
      [label.trim(), slug.trim(), is_active ? 1 : 0, Number(req.params.id)]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==================== ARTICLES & BREAKING NEWS ====================
router.get('/articles', requireScreen('articles'), async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 40, 100);
    const [rows] = await pool.query(
      `SELECT a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking,
              a.status_id, a.published_at, a.scraped_at,
              s.name AS source_name, st.code AS status_code, st.label AS status_label,
              MIN(c.id) AS category_id, MIN(c.label) AS category_label
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       JOIN article_statuses st ON st.id = a.status_id
       LEFT JOIN article_categories ac ON ac.article_id = a.id
       LEFT JOIN categories c ON c.id = ac.category_id
       GROUP BY a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking, a.status_id, a.published_at, a.scraped_at, s.name, st.code, st.label
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ?`,
      [limit]
    );
    res.json({ articles: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/articles/:id', requireScreen('articles'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { title, summary, status_id, is_breaking, category_id } = req.body || {};

    await pool.query(
      'UPDATE articles SET title = ?, summary = ?, status_id = ?, is_breaking = ? WHERE id = ?',
      [title.trim(), summary.trim(), Number(status_id), is_breaking ? 1 : 0, id]
    );

    if (category_id) {
      await pool.query('DELETE FROM article_categories WHERE article_id = ?', [id]);
      await pool.query('INSERT INTO article_categories (article_id, category_id) VALUES (?, ?)', [
        id,
        Number(category_id),
      ]);
    }

    broadcastEvent('refresh_feed', { articleId: id });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/articles/:id/alert', requireScreen('articles'), async (req, res) => {
  try {
    const result = await sendArticleAlert(Number(req.params.id));
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/articles/:id', requireScreen('articles'), async (req, res) => {
  try {
    await pool.query('DELETE FROM articles WHERE id = ?', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== ALERT LOGS & PUSH SUBSCRIBERS ====================
router.get('/alerts', requireScreen('alerts'), async (req, res) => {
  try {
    const [[rows], [subscribers]] = await Promise.all([
      pool.query(
        `SELECT al.id, al.article_id, al.sent_count, al.failed_count, al.error_message, al.sent_at,
                a.title AS article_title, ast.code AS status_code, ast.label AS status_label
         FROM alert_logs al
         JOIN articles a ON a.id = al.article_id
         JOIN alert_statuses ast ON ast.id = al.status_id
         ORDER BY al.id DESC
         LIMIT 50`
      ),
      pool.query(
        `SELECT id, LEFT(endpoint, 65) AS endpoint_preview, is_active, created_at
         FROM push_subscriptions
         WHERE is_active = 1
         ORDER BY id DESC`
      ),
    ]);
    res.json({ alerts: rows, subscribers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/subscriptions/:id', requireScreen('alerts'), async (req, res) => {
  try {
    await pool.query('UPDATE push_subscriptions SET is_active = 0 WHERE id = ?', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== ADMIN USERS ====================
router.get('/users', requireScreen('users'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT u.id, u.email, u.display_name, u.role_id, u.is_active, u.created_at,
              r.label AS role_label
       FROM admin_users u
       JOIN roles r ON r.id = u.role_id
       ORDER BY u.id ASC`
    );
    res.json({ users: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/users', requireScreen('users'), async (req, res) => {
  try {
    const { email, display_name, password, role_id } = req.body || {};
    if (!email || !display_name || !password || !role_id) {
      return res.status(400).json({ error: 'All user fields are required' });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    const hash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      'INSERT INTO admin_users (email, display_name, password_hash, role_id, is_active) VALUES (?, ?, ?, ?, 1)',
      [email.trim().toLowerCase(), display_name.trim(), hash, Number(role_id)]
    );
    res.status(201).json({ ok: true, id: result.insertId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/users/:id', requireScreen('users'), async (req, res) => {
  try {
    const { display_name, role_id, is_active, password } = req.body || {};
    const id = Number(req.params.id);

    // Prevent disabling or demoting the last active Super Admin
    const [[targetUser]] = await pool.query('SELECT id, role_id, is_active FROM admin_users WHERE id = ? LIMIT 1', [id]);
    if (targetUser && targetUser.role_id === 1 && targetUser.is_active === 1 && (!is_active || Number(role_id) !== 1)) {
      const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM admin_users WHERE role_id = 1 AND is_active = 1');
      if (count <= 1) {
        return res.status(400).json({ error: 'Cannot disable or demote the last active Super Admin' });
      }
    }

    if (password) {
      if (String(password).length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      const hash = await bcrypt.hash(password, 10);
      await pool.query(
        'UPDATE admin_users SET display_name = ?, role_id = ?, is_active = ?, password_hash = ? WHERE id = ?',
        [display_name.trim(), Number(role_id), is_active ? 1 : 0, hash, id]
      );
    } else {
      await pool.query(
        'UPDATE admin_users SET display_name = ?, role_id = ?, is_active = ? WHERE id = ?',
        [display_name.trim(), Number(role_id), is_active ? 1 : 0, id]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==================== SYSTEM SETTINGS ====================
router.get('/settings', requireScreen('settings'), async (req, res) => {
  try {
    const settings = await getAllSettings();
    res.json({ settings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/settings', requireScreen('settings'), async (req, res) => {
  try {
    const { settings } = req.body || {};
    if (!Array.isArray(settings)) return res.status(400).json({ error: 'settings array required' });
    for (const item of settings) {
      await pool.query('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
        String(item.setting_value ?? ''),
        String(item.setting_key),
      ]);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
