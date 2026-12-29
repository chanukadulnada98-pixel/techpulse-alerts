const crypto = require('crypto');
const http = require('http');
const https = require('https');
const Parser = require('rss-parser');
const cheerio = require('cheerio');
const { pool, getSetting, getLookupId } = require('../config/db');
const { broadcastEvent } = require('./sse');
const { sendArticleAlert } = require('./push');

const USER_AGENT = 'TechPulseBot/1.0 (+https://localhost; Esana-style Tech News Aggregator)';

const rssParser = new Parser({
  timeout: 15000,
  headers: {
    'User-Agent': USER_AGENT,
    Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  },
  customFields: {
    item: [
      ['media:content', 'mediaContent'],
      ['media:thumbnail', 'mediaThumbnail'],
      ['content:encoded', 'contentEncoded'],
    ],
  },
});

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^0\.0\.0\.0$/,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?f[cd][0-9a-f]{2}:/i,
];

function isPrivateHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  if (!h) return true;
  return PRIVATE_HOST_PATTERNS.some((rx) => rx.test(h));
}

function sanitizeHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function assertPublicHttpUrl(rawUrl, baseUrl) {
  let parsed;
  try {
    parsed = baseUrl ? new URL(String(rawUrl || ''), baseUrl) : new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked unsupported protocol: ${parsed.protocol}`);
  }
  if (process.env.ALLOW_PRIVATE_FETCH !== '1' && isPrivateHostname(parsed.hostname)) {
    throw new Error(`Blocked private/internal host: ${parsed.hostname}`);
  }
  return parsed;
}

const TRACKING_PARAM_PREFIXES = ['utm_', 'mc_', 'fbclid', 'gclid', 'yclid', 'ref', 'source'];

function normalizeUrlForHash(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (TRACKING_PARAM_PREFIXES.some((p) => lower === p || lower.startsWith(p))) {
        u.searchParams.delete(key);
      }
    }
    u.searchParams.sort();
    return u.toString();
  } catch {
    return String(rawUrl || '').trim();
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || '').trim()).digest('hex');
}

function stripHtml(html) {
  if (!html) return '';
  const $ = cheerio.load(String(html));
  $('script, style').remove();
  return $.text().replace(/\s+/g, ' ').trim();
}

/**
 * Split text into true sentences without breaking on version numbers (126.0.1),
 * decimals ($1.5M), domains (google.com), or common abbreviations (U.S., Dr., Inc.).
 */
function splitSentences(text) {
  const DOT_TOKEN = '\u0000';
  const protectedText = text
    // Protect version numbers & decimals (e.g. 126.0.1, 1.2.3.4, $1.5M) using lookahead so consecutive dots all match
    .replace(/(\d)\.(?=\d)/g, `$1${DOT_TOKEN}`)
    // Protect dotted initialisms (e.g. U.S., U.K., e.g., i.e.)
    .replace(/\b([A-Za-z])\.(?=[A-Za-z]\.)/g, `$1${DOT_TOKEN}`)
    // Protect common domains / file extensions (e.g. google.com, sub.domain.org, file.exe)
    .replace(/([a-zA-Z0-9-])\.(?=[a-zA-Z]{2,6}\b)/g, `$1${DOT_TOKEN}`)
    // Protect common abbreviations
    .replace(/\b(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|Inc|Ltd|Corp|Co|vs|etc|e\u0000g|i\u0000e|U\u0000S|U\u0000K|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\./gi, `$1${DOT_TOKEN}`);

  const rawParts = protectedText.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [protectedText];
  return rawParts
    .map((s) => s.replace(/\u0000/g, '.').trim())
    .filter(Boolean);
}

/**
 * Produce an Esana-style concise 2-sentence summary (max ~260 chars).
 */
function buildEsanaSummary(rawText, fallbackTitle = '') {
  const clean = stripHtml(rawText);
  if (!clean) return fallbackTitle;

  const sentences = splitSentences(clean);
  let summary = sentences.length ? sentences.slice(0, 2).join(' ').trim() : clean;

  if (summary.length > 260) {
    summary = summary.slice(0, 257).replace(/\s+\S*$/, '') + '...';
  }
  return summary;
}

function extractImageFromRssItem(item) {
  if (item.enclosure && item.enclosure.url) return item.enclosure.url;
  if (item.mediaContent && item.mediaContent.$ && item.mediaContent.$.url) {
    return item.mediaContent.$.url;
  }
  if (item.mediaThumbnail && item.mediaThumbnail.$ && item.mediaThumbnail.$.url) {
    return item.mediaThumbnail.$.url;
  }
  const html = item.contentEncoded || item.content || item.summary || '';
  if (html) {
    const $ = cheerio.load(String(html));
    const src = $('img').first().attr('src');
    if (src && /^https?:\/\//i.test(src)) return src;
  }
  return null;
}

/**
 * Fallback: quickly fetch the article page's OpenGraph / Twitter image when RSS omits thumbnails.
 */
async function fetchOgImage(articleUrl) {
  try {
    const html = await fetchUrlText(articleUrl, 2, 4500);
    const $ = cheerio.load(html);
    const og =
      $('meta[property="og:image"]').attr('content') ||
      $('meta[name="twitter:image"]').attr('content') ||
      $('meta[property="og:image:secure_url"]').attr('content');
    if (og && /^https?:\/\//i.test(og.trim())) {
      return og.trim().slice(0, 1000);
    }
  } catch {
    // Ignore blocks/timeouts so scraping stays fast
  }
  return null;
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM

function fetchUrlText(targetUrl, redirectsLeft = 3, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = assertPublicHttpUrl(targetUrl);
    } catch (err) {
      return reject(err);
    }

    const client = parsedUrl.protocol === 'https:' ? https : http;
    let req;
    try {
      req = client.get(
        parsedUrl.toString(),
        {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,*/*' },
          timeout: timeoutMs,
        },
        (res) => {
          try {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
              let nextUrl;
              try {
                nextUrl = assertPublicHttpUrl(res.headers.location, parsedUrl);
              } catch (err) {
                res.resume();
                return reject(new Error(`Blocked redirect: ${err.message}`));
              }
              res.resume();
              return resolve(fetchUrlText(nextUrl.toString(), redirectsLeft - 1, timeoutMs));
            }

            if (res.statusCode < 200 || res.statusCode >= 300) {
              res.resume();
              return reject(new Error(`HTTP ${res.statusCode} fetching ${parsedUrl.toString()}`));
            }

            let body = '';
            let bytes = 0;
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              bytes += Buffer.byteLength(chunk, 'utf8');
              if (bytes > MAX_RESPONSE_BYTES) {
                res.destroy();
                return reject(new Error('Response exceeded maximum allowed size'));
              }
              body += chunk;
            });
            res.on('error', reject);
            res.on('end', () => resolve(body));
          } catch (err) {
            res.resume();
            reject(err);
          }
        }
      );
    } catch (err) {
      return reject(err);
    }

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}

async function fetchItemsRss(feedUrl) {
  const safeFeed = assertPublicHttpUrl(feedUrl).toString();
  const feed = await rssParser.parseURL(safeFeed);
  const items = [];
  for (const entry of (feed.items || []).slice(0, 20)) {
    const link = sanitizeHttpUrl(entry.link || entry.guid || '');
    const title = (entry.title || '').replace(/\s+/g, ' ').trim();
    if (!link || !title) continue;

    const rawSummary = entry.contentSnippet || entry.summary || entry.content || entry.contentEncoded || '';
    const publishedDate = entry.isoDate || entry.pubDate ? new Date(entry.isoDate || entry.pubDate) : new Date();

    items.push({
      title: title.slice(0, 500),
      summary: buildEsanaSummary(rawSummary, title),
      original_url: link.slice(0, 1000),
      image_url: sanitizeHttpUrl(extractImageFromRssItem(entry)),
      published_at: Number.isNaN(publishedDate.getTime()) ? new Date() : publishedDate,
    });
  }
  return items;
}

async function fetchItemsHtmlStatic(source) {
  const html = await fetchUrlText(source.feed_url);
  const $ = cheerio.load(html);

  let cfg = source.selector_config || {};
  if (typeof cfg === 'string') {
    try {
      cfg = JSON.parse(cfg);
    } catch {
      cfg = {};
    }
  }

  const itemSel = cfg.item || 'article';
  const titleSel = cfg.title || 'h2 a, h3 a, h2, h3';
  const linkSel = cfg.link || 'a';
  const summarySel = cfg.summary || 'p';
  const imageSel = cfg.image || 'img';

  const items = [];
  $(itemSel)
    .slice(0, 20)
    .each((_, el) => {
      const node = $(el);
      const title = node.find(titleSel).first().text().replace(/\s+/g, ' ').trim();
      const rawHref = node.find(linkSel).first().attr('href') || node.attr('href');
      if (!title || !rawHref) return;

      let fullUrl;
      try {
        fullUrl = sanitizeHttpUrl(new URL(rawHref, source.base_url).toString());
      } catch {
        return;
      }
      if (!fullUrl) return;

      const rawSummary = node.find(summarySel).first().text().trim();
      const rawImg = node.find(imageSel).first().attr('src') || node.find(imageSel).first().attr('data-src');
      let imageUrl = null;
      if (rawImg) {
        try {
          imageUrl = new URL(rawImg, source.base_url).toString();
        } catch {
          imageUrl = null;
        }
      }

      items.push({
        title: title.slice(0, 500),
        summary: buildEsanaSummary(rawSummary, title),
        original_url: fullUrl.slice(0, 1000),
        image_url: imageUrl,
        published_at: new Date(),
      });
    });

  return items;
}

async function fetchSourceItems(source) {
  if (source.method_code === 'html_static') {
    return fetchItemsHtmlStatic(source);
  }
  return fetchItemsRss(source.feed_url);
}

/**
 * Preview scrape for the Admin Panel "Test Scrape" button (does not write to DB).
 */
async function testScrapeSource({ feed_url, base_url, method_code, selector_config }) {
  const items = await fetchSourceItems({
    feed_url,
    base_url: base_url || feed_url,
    method_code: method_code || 'rss',
    selector_config,
  });
  return items.slice(0, 5);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesBreakingKeywords(text, rawKeywords) {
  const keywords = String(rawKeywords || '')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  if (!keywords.length) return false;
  const haystack = String(text || '').toLowerCase();
  return keywords.some((kw) => {
    const rx = new RegExp(`(?<![a-z0-9])${escapeRegExp(kw)}(?![a-z0-9])`, 'i');
    return rx.test(haystack);
  });
}

async function detectBreaking(title, summary) {
  const rawKeywords = await getSetting('breaking_keywords', '');
  return matchesBreakingKeywords(`${title} ${summary}`, rawKeywords);
}

async function scrapeSource(source, { sendAlerts = true } = {}) {
  const startedAt = new Date();
  let itemsFound = 0;
  let itemsNew = 0;

  try {
    const items = await fetchSourceItems(source);
    itemsFound = items.length;

    const publishedStatusId = await getLookupId('article_statuses', 'published');
    const pendingStatusId = await getLookupId('article_statuses', 'pending');
    const rawMaxAlerts = Number(await getSetting('max_alerts_per_run', '3'));
    const maxAlerts = Number.isFinite(rawMaxAlerts) && rawMaxAlerts >= 0 ? Math.floor(rawMaxAlerts) : 3;

    // Check if this source has never been scraped before (first seed run: don't flood alerts)
    const isInitialRun = !source.last_scraped_at;
    const newlyPublishedForAlerts = [];

    // Process oldest-to-newest so latest appears at the top of the feed
    const ordered = [...items].reverse();

    for (const item of ordered) {
      const safeUrl = sanitizeHttpUrl(item.original_url);
      if (!safeUrl) continue;

      const urlHash = sha256(normalizeUrlForHash(safeUrl));
      const [existing] = await pool.query(
        'SELECT id FROM articles WHERE url_hash = ? LIMIT 1',
        [urlHash]
      );
      if (existing.length) continue;

      const isBreaking = await detectBreaking(item.title, item.summary);
      const statusId = source.auto_publish ? publishedStatusId : pendingStatusId;

      // Try OpenGraph image fallback only for brand-new articles missing an RSS image
      let imageUrl = sanitizeHttpUrl(item.image_url);
      if (!imageUrl) {
        imageUrl = sanitizeHttpUrl(await fetchOgImage(safeUrl));
      }

      // INSERT IGNORE prevents duplicate-key failure if manual + cron scrapes overlap
      const [result] = await pool.query(
        `INSERT IGNORE INTO articles
          (source_id, status_id, url_hash, title, summary, original_url, image_url, is_breaking, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          source.id,
          statusId,
          urlHash,
          item.title,
          item.summary,
          safeUrl,
          imageUrl,
          isBreaking ? 1 : 0,
          item.published_at,
        ]
      );

      if (!result.affectedRows) continue;

      const articleId = result.insertId;
      await pool.query(
        'INSERT IGNORE INTO article_categories (article_id, category_id) VALUES (?, ?)',
        [articleId, source.default_category_id]
      );

      itemsNew += 1;

      if (source.auto_publish) {
        const [fullRows] = await pool.query(
          `SELECT a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking,
                  a.published_at, a.scraped_at, s.id AS source_id, s.name AS source_name,
                  c.id AS category_id, c.slug AS category_slug, c.label AS category_label
           FROM articles a
           JOIN sources s ON s.id = a.source_id
           LEFT JOIN article_categories ac ON ac.article_id = a.id
           LEFT JOIN categories c ON c.id = ac.category_id
           WHERE a.id = ?
           LIMIT 1`,
          [articleId]
        );
        if (fullRows.length) {
          broadcastEvent('new_article', fullRows[0]);
        }

        newlyPublishedForAlerts.push({
          id: articleId,
          isBreaking,
          publishedAt: item.published_at ? new Date(item.published_at).getTime() : Date.now(),
        });
      }
    }

    // Send alerts for Breaking & Newest stories first, respecting maxAlerts (0 = alerts off)
    if (sendAlerts && source.auto_alert && !isInitialRun && maxAlerts > 0 && newlyPublishedForAlerts.length) {
      newlyPublishedForAlerts.sort((a, b) => {
        if (a.isBreaking !== b.isBreaking) return b.isBreaking ? 1 : -1;
        return b.publishedAt - a.publishedAt;
      });
      for (const art of newlyPublishedForAlerts.slice(0, maxAlerts)) {
        await sendArticleAlert(art.id);
      }
    }

    await pool.query('UPDATE sources SET last_scraped_at = NOW() WHERE id = ?', [source.id]);
    const successId = await getLookupId('scrape_run_statuses', 'success');
    await pool.query(
      `INSERT INTO scrape_runs (source_id, status_id, items_found, items_new, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [source.id, successId, itemsFound, itemsNew, startedAt]
    );

    return { sourceId: source.id, name: source.name, ok: true, itemsFound, itemsNew };
  } catch (err) {
    const failedId = await getLookupId('scrape_run_statuses', 'failed');
    await pool.query(
      `INSERT INTO scrape_runs (source_id, status_id, items_found, items_new, error_message, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [source.id, failedId, itemsFound, itemsNew, String(err.message || err).slice(0, 1000), startedAt]
    );
    return { sourceId: source.id, name: source.name, ok: false, error: err.message };
  }
}

/**
 * Auto-prune old articles, scrape logs, and inactive push subscriptions
 * using DB-driven retention settings from `app_settings` (never hardcoded).
 */
async function pruneOldData() {
  const articleDays = Number(await getSetting('article_retention_days', '150'));
  const logDays = Number(await getSetting('log_retention_days', '14'));
  const summary = { articlesDeleted: 0, logsDeleted: 0, inactiveSubsDeleted: 0 };

  if (Number.isFinite(articleDays) && articleDays > 0) {
    const [res] = await pool.query(
      'DELETE FROM articles WHERE scraped_at < DATE_SUB(NOW(), INTERVAL ? DAY) LIMIT 500',
      [Math.floor(articleDays)]
    );
    summary.articlesDeleted = res.affectedRows || 0;
  }

  if (Number.isFinite(logDays) && logDays > 0) {
    const [logRes] = await pool.query(
      'DELETE FROM scrape_runs WHERE started_at < DATE_SUB(NOW(), INTERVAL ? DAY) LIMIT 1000',
      [Math.floor(logDays)]
    );
    summary.logsDeleted = logRes.affectedRows || 0;

    const [subRes] = await pool.query(
      'DELETE FROM push_subscriptions WHERE is_active = 0 AND created_at < DATE_SUB(NOW(), INTERVAL ? DAY) LIMIT 500',
      [Math.floor(logDays)]
    );
    summary.inactiveSubsDeleted = subRes.affectedRows || 0;
  }

  return summary;
}

async function scrapeAllDueSources({ forceAll = false, sendAlerts = true } = {}) {
  const [sources] = await pool.query(
    `SELECT s.*, sm.code AS method_code
     FROM sources s
     JOIN scrape_methods sm ON sm.id = s.scrape_method_id
     WHERE s.is_active = 1
       AND (
         ? = 1
         OR s.last_scraped_at IS NULL
         OR TIMESTAMPDIFF(SECOND, s.last_scraped_at, NOW()) >= s.poll_interval_sec
       )
     ORDER BY s.id ASC`,
    [forceAll ? 1 : 0]
  );

  const results = [];
  for (const src of sources) {
    const res = await scrapeSource(src, { sendAlerts });
    results.push(res);
  }

  // Run lightweight retention cleanup automatically
  try {
    await pruneOldData();
  } catch (err) {
    console.error('[Prune] Warning:', err.message);
  }

  return results;
}

module.exports = {
  scrapeSource,
  scrapeAllDueSources,
  testScrapeSource,
  pruneOldData,
  buildEsanaSummary,
  fetchUrlText,
  assertPublicHttpUrl,
  sanitizeHttpUrl,
  normalizeUrlForHash,
  matchesBreakingKeywords,
  sha256,
};
