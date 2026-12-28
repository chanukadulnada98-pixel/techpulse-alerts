require('dotenv').config();
const cron = require('node-cron');
const app = require('./app');
const { ensureDatabaseReady } = require('./config/bootstrap');
const { isPushConfigured } = require('./services/push');
const { scrapeAllDueSources } = require('./services/scraper');

const PORT = Number(process.env.PORT || 3050);

async function start() {
  if (process.env.AUTO_SETUP_DB !== 'false') {
    try {
      await ensureDatabaseReady();
      console.log('[DB] Schema & seed verified.');
    } catch (err) {
      console.error('[DB] Bootstrap warning:', err.message);
    }
  }

  console.log(
    isPushConfigured()
      ? '[Push] Web Push VAPID keys loaded — instant alerts enabled.'
      : '[Push] VAPID keys not set in .env — run `npm run generate-vapid` to enable push alerts.'
  );

  // Internal scheduler for local / VPS hosting
  let isScraping = false;
  if (process.env.ENABLE_INTERNAL_CRON !== 'false') {
    cron.schedule('* * * * *', async () => {
      if (isScraping) return;
      isScraping = true;
      try {
        const results = await scrapeAllDueSources({ forceAll: false, sendAlerts: true });
        const added = results.reduce((sum, r) => sum + (r.itemsNew || 0), 0);
        if (added > 0) {
          console.log(`[Cron] Scraped ${results.length} source(s), added ${added} new article(s).`);
        }
      } catch (err) {
        console.error('[Cron] Scrape error:', err.message);
      } finally {
        isScraping = false;
      }
    });
    console.log('[Cron] Internal 1-minute scheduler active.');
  }

  app.listen(PORT, () => {
    console.log(`TechPulse News running at http://localhost:${PORT}`);
    console.log(`Admin Panel available at  http://localhost:${PORT}/admin`);
  });
}

start();
