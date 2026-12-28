const webpush = require('web-push');
const { pool, getLookupId } = require('../config/db');

let pushConfigured = false;

function initPush() {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@techpulse.local';

  if (pub && priv) {
    webpush.setVapidDetails(subject, pub, priv);
    pushConfigured = true;
    return true;
  }
  pushConfigured = false;
  return false;
}

function isPushConfigured() {
  return pushConfigured;
}

/**
 * Send instant Web Push notifications for a published article.
 * Targets active subscribers who either:
 *  - subscribed to any of the article's categories, OR
 *  - have no category filter set (meaning "All Tech News").
 */
async function sendArticleAlert(articleId) {
  const [articleRows] = await pool.query(
    `SELECT a.id, a.title, a.summary, a.original_url, a.image_url, a.is_breaking,
            s.name AS source_name
     FROM articles a
     JOIN sources s ON s.id = a.source_id
     WHERE a.id = ?
     LIMIT 1`,
    [articleId]
  );

  if (!articleRows.length) return { sent: 0, failed: 0, skipped: true };
  const article = articleRows[0];

  if (!pushConfigured) {
    const skippedStatusId = await getLookupId('alert_statuses', 'skipped');
    await pool.query(
      'INSERT INTO alert_logs (article_id, status_id, sent_count, failed_count, error_message) VALUES (?, ?, 0, 0, ?)',
      [articleId, skippedStatusId, 'VAPID keys not configured in .env']
    );
    return { sent: 0, failed: 0, skipped: true };
  }

  const [subs] = await pool.query(
    `SELECT DISTINCT ps.id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     WHERE ps.is_active = 1
       AND (
         NOT EXISTS (SELECT 1 FROM subscription_categories sc WHERE sc.subscription_id = ps.id)
         OR EXISTS (
           SELECT 1
           FROM subscription_categories sc
           JOIN article_categories ac ON ac.category_id = sc.category_id
           WHERE sc.subscription_id = ps.id AND ac.article_id = ?
         )
       )`,
    [articleId]
  );

  if (!subs.length) {
    const skippedStatusId = await getLookupId('alert_statuses', 'skipped');
    await pool.query(
      'INSERT INTO alert_logs (article_id, status_id, sent_count, failed_count, error_message) VALUES (?, ?, 0, 0, ?)',
      [articleId, skippedStatusId, 'No active push subscribers']
    );
    return { sent: 0, failed: 0, skipped: true };
  }

  const prefix = article.is_breaking ? '🚨 BREAKING: ' : '';
  const cleanSummary = String(article.summary || '').replace(/\s+/g, ' ').trim();
  const briefSummary =
    cleanSummary.length > 220
      ? cleanSummary.slice(0, 217).replace(/\s+\S*$/, '') + '...'
      : cleanSummary;

  const payload = JSON.stringify({
    articleId: article.id,
    title: `${prefix}${article.title}`,
    body: `${briefSummary}\n\nSource: ${article.source_name}`,
    url: `/?article=${article.id}`,
    originalUrl: article.original_url,
    image: article.image_url || undefined,
    isBreaking: Boolean(article.is_breaking),
  });

  let sent = 0;
  let failed = 0;
  const expiredIds = [];

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          { TTL: 3600 }
        );
        sent += 1;
      } catch (err) {
        failed += 1;
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          expiredIds.push(sub.id);
        }
      }
    })
  );

  if (expiredIds.length) {
    await pool.query(
      `UPDATE push_subscriptions SET is_active = 0 WHERE id IN (${expiredIds.map(() => '?').join(',')})`,
      expiredIds
    );
  }

  const statusCode = sent > 0 ? 'sent' : 'failed';
  const statusId = await getLookupId('alert_statuses', statusCode);
  await pool.query(
    'INSERT INTO alert_logs (article_id, status_id, sent_count, failed_count, error_message) VALUES (?, ?, ?, ?, ?)',
    [articleId, statusId, sent, failed, failed > 0 ? `${failed} delivery failure(s)` : null]
  );

  return { sent, failed, skipped: false };
}

module.exports = {
  initPush,
  isPushConfigured,
  sendArticleAlert,
};
