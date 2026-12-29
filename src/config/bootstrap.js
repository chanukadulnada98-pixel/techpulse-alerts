const crypto = require('crypto');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { getSslConfig } = require('./db');

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS scrape_methods (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS categories (
    id SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(64) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS article_statuses (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS alert_statuses (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS scrape_run_statuses (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS roles (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS screens (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    label VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS app_settings (
    id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    setting_key VARCHAR(64) NOT NULL UNIQUE,
    setting_value VARCHAR(500) NOT NULL,
    label VARCHAR(120) NOT NULL
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS sources (
    id SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    base_url VARCHAR(255) NOT NULL,
    feed_url VARCHAR(500) NOT NULL,
    scrape_method_id TINYINT UNSIGNED NOT NULL,
    default_category_id SMALLINT UNSIGNED NOT NULL,
    poll_interval_sec SMALLINT UNSIGNED NOT NULL DEFAULT 180,
    selector_config JSON NULL,
    auto_publish TINYINT(1) NOT NULL DEFAULT 1,
    auto_alert TINYINT(1) NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    last_scraped_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_sources_method FOREIGN KEY (scrape_method_id) REFERENCES scrape_methods(id),
    CONSTRAINT fk_sources_category FOREIGN KEY (default_category_id) REFERENCES categories(id)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS articles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_id SMALLINT UNSIGNED NOT NULL,
    status_id TINYINT UNSIGNED NOT NULL,
    url_hash CHAR(64) NOT NULL UNIQUE,
    title VARCHAR(500) NOT NULL,
    summary TEXT NOT NULL,
    original_url VARCHAR(1000) NOT NULL,
    image_url VARCHAR(1000) NULL,
    is_breaking TINYINT(1) NOT NULL DEFAULT 0,
    published_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    scraped_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_articles_status_pub (status_id, published_at DESC),
    INDEX idx_articles_source (source_id),
    INDEX idx_articles_breaking (is_breaking, published_at DESC),
    CONSTRAINT fk_articles_source FOREIGN KEY (source_id) REFERENCES sources(id),
    CONSTRAINT fk_articles_status FOREIGN KEY (status_id) REFERENCES article_statuses(id)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    endpoint_hash CHAR(64) NOT NULL UNIQUE,
    endpoint TEXT NOT NULL,
    p256dh VARCHAR(255) NOT NULL,
    auth VARCHAR(255) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS alert_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    article_id BIGINT UNSIGNED NOT NULL,
    status_id TINYINT UNSIGNED NOT NULL,
    sent_count INT UNSIGNED NOT NULL DEFAULT 0,
    failed_count INT UNSIGNED NOT NULL DEFAULT 0,
    error_message TEXT NULL,
    sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_alert_logs_article (article_id),
    CONSTRAINT fk_alert_logs_article FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
    CONSTRAINT fk_alert_logs_status FOREIGN KEY (status_id) REFERENCES alert_statuses(id)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS scrape_runs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source_id SMALLINT UNSIGNED NOT NULL,
    status_id TINYINT UNSIGNED NOT NULL,
    items_found SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    items_new SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    error_message TEXT NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP NULL,
    INDEX idx_scrape_runs_source (source_id, started_at DESC),
    CONSTRAINT fk_scrape_runs_source FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE,
    CONSTRAINT fk_scrape_runs_status FOREIGN KEY (status_id) REFERENCES scrape_run_statuses(id)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS admin_users (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(191) NOT NULL UNIQUE,
    display_name VARCHAR(120) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role_id TINYINT UNSIGNED NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_admin_users_role FOREIGN KEY (role_id) REFERENCES roles(id)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS article_categories (
    article_id BIGINT UNSIGNED NOT NULL,
    category_id SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (article_id, category_id),
    CONSTRAINT fk_ac_article FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
    CONSTRAINT fk_ac_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS subscription_categories (
    subscription_id BIGINT UNSIGNED NOT NULL,
    category_id SMALLINT UNSIGNED NOT NULL,
    PRIMARY KEY (subscription_id, category_id),
    CONSTRAINT fk_sc_sub FOREIGN KEY (subscription_id) REFERENCES push_subscriptions(id) ON DELETE CASCADE,
    CONSTRAINT fk_sc_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS role_screen_permissions (
    role_id TINYINT UNSIGNED NOT NULL,
    screen_id TINYINT UNSIGNED NOT NULL,
    PRIMARY KEY (role_id, screen_id),
    CONSTRAINT fk_rsp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    CONSTRAINT fk_rsp_screen FOREIGN KEY (screen_id) REFERENCES screens(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`,
];

const SEED_STATEMENTS = [
  `INSERT IGNORE INTO scrape_methods (id, code, label) VALUES (1, 'rss', 'RSS / Atom Feed'), (2, 'html_static', 'HTML Static Scraper')`,
  `INSERT IGNORE INTO article_statuses (id, code, label) VALUES (1, 'pending', 'Pending Review'), (2, 'published', 'Published'), (3, 'hidden', 'Hidden')`,
  `INSERT IGNORE INTO alert_statuses (id, code, label) VALUES (1, 'sent', 'Sent'), (2, 'failed', 'Failed'), (3, 'skipped', 'Skipped')`,
  `INSERT IGNORE INTO scrape_run_statuses (id, code, label) VALUES (1, 'success', 'Success'), (2, 'failed', 'Failed')`,
  `INSERT IGNORE INTO roles (id, code, label) VALUES (1, 'super_admin', 'Super Admin'), (2, 'editor', 'News Editor')`,
  `INSERT IGNORE INTO screens (id, code, label) VALUES
    (1, 'dashboard', 'Dashboard & Health'),
    (2, 'sources', 'News Sources'),
    (3, 'categories', 'Categories'),
    (4, 'articles', 'Articles & Breaking News'),
    (5, 'alerts', 'Alert Logs'),
    (6, 'users', 'Admin Users & Permissions'),
    (7, 'settings', 'System Settings')`,
  `INSERT IGNORE INTO role_screen_permissions (role_id, screen_id) VALUES
    (1, 1), (1, 2), (1, 3), (1, 4), (1, 5), (1, 6), (1, 7),
    (2, 1), (2, 4), (2, 5)`,
  `INSERT IGNORE INTO categories (id, slug, label, is_active) VALUES
    (1, 'cybersecurity', 'Cybersecurity', 1),
    (2, 'ai-ml', 'AI & Machine Learning', 1),
    (3, 'software', 'Software & OS', 1),
    (4, 'hardware', 'Hardware & Gadgets', 1),
    (5, 'cloud', 'Cloud & DevOps', 1)`,
  `INSERT IGNORE INTO app_settings (setting_key, setting_value, label) VALUES
    ('app_name', 'TechPulse Alerts', 'Application Name'),
    ('max_alerts_per_run', '3', 'Max Instant Push Alerts Per Scrape Run'),
    ('breaking_keywords', 'zero-day,0-day,critical,ransomware,breach,emergency,actively exploited,urgent', 'Auto-Breaking Keywords (comma-separated)'),
    ('article_retention_days', '150', 'Auto-Delete Articles Older Than (days, 0 = keep forever)'),
    ('log_retention_days', '14', 'Auto-Delete Scrape Logs Older Than (days, 0 = keep forever)')`,
  `INSERT INTO sources (name, base_url, feed_url, scrape_method_id, default_category_id, poll_interval_sec, auto_publish, auto_alert, is_active)
   SELECT 'The Hacker News', 'https://thehackernews.com/', 'https://feeds.feedburner.com/TheHackersNews', 1, 1, 180, 1, 1, 1
   WHERE NOT EXISTS (SELECT 1 FROM sources WHERE base_url = 'https://thehackernews.com/')`,
  `INSERT INTO sources (name, base_url, feed_url, scrape_method_id, default_category_id, poll_interval_sec, auto_publish, auto_alert, is_active)
   SELECT 'BleepingComputer', 'https://www.bleepingcomputer.com/', 'https://www.bleepingcomputer.com/feed/', 1, 1, 180, 1, 1, 1
   WHERE NOT EXISTS (SELECT 1 FROM sources WHERE base_url = 'https://www.bleepingcomputer.com/')`,
];

/**
 * Ensures the normalized database, tables, seed lookup rows, initial sources,
 * and default Super Admin exist. Bundled in JS so Vercel serverless always includes it.
 */
async function ensureDatabaseReady() {
  const dbName = (process.env.DB_NAME || 'techpulse_news').replace(/[^a-zA-Z0-9_]/g, '');
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    ssl: getSslConfig(),
    charset: 'utf8mb4',
  });

  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await connection.query(`USE \`${dbName}\``);

    for (const stmt of SCHEMA_STATEMENTS) {
      await connection.query(stmt);
    }
    for (const stmt of SEED_STATEMENTS) {
      await connection.query(stmt);
    }

    const adminEmail = (process.env.ADMIN_EMAIL || 'admin@techpulse.local').trim().toLowerCase();

    const [existing] = await connection.query(
      'SELECT id FROM admin_users WHERE email = ? LIMIT 1',
      [adminEmail]
    );

    if (!existing.length) {
      const configuredPass = (process.env.ADMIN_PASSWORD || '').trim();
      const isWeak = !configuredPass || configuredPass === 'admin123' || configuredPass === 'CHANGE_ME_STRONG_PASSWORD';
      const adminPass = isWeak ? crypto.randomBytes(12).toString('base64url') : configuredPass;
      const hash = await bcrypt.hash(adminPass, 10);
      await connection.query(
        'INSERT INTO admin_users (email, display_name, password_hash, role_id, is_active) VALUES (?, ?, ?, 1, 1)',
        [adminEmail, 'Super Admin', hash]
      );
      if (isWeak) {
        console.warn(`[DB] ADMIN_PASSWORD was missing/weak. Generated strong one-time Super Admin password for ${adminEmail}: ${adminPass}`);
      } else {
        console.log(`[DB] Created Super Admin: ${adminEmail}`);
      }
    }
  } finally {
    await connection.end();
  }
}

module.exports = { ensureDatabaseReady };
