# TechPulse Alerts — Esana-Style Instant Tech News PWA

An Esana-style instant tech news system with a normalized MySQL database, RSS & HTML scraper engine, real-time SSE live feed, Web Push notifications (PWA), and a dedicated Admin Panel.

## Quick Start (XAMPP / WAMP)

1. **Start MySQL** in your XAMPP or WAMP Control Panel.
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Setup database & generate keys:**
   ```bash
   npm run setup-db
   ```
   This automatically creates `.env` (with fresh JWT, Cron, and Web Push VAPID keys), creates the `techpulse_news` database, seeds lookup tables, adds **The Hacker News** and **BleepingComputer**, and creates the default Super Admin (`admin@techpulse.local` / `admin123`).
4. **Run your first scrape:**
   ```bash
   npm run scrape-once
   ```
5. **Start the server:**
   ```bash
   npm start
   ```
   - **Reader Web App / PWA:** `http://localhost:3050`
   - **Dedicated Admin Panel:** `http://localhost:3050/admin`

## Free Production Hosting Tips
- Set `ENABLE_INTERNAL_CRON=false` on serverless hosts and trigger `POST /api/cron/scrape` every 1–3 minutes with header `x-cron-secret: <CRON_SECRET>` using Cloudflare Cron Triggers or `cron-job.org`.
- Use any MySQL-compatible free database (e.g. TiDB Cloud Serverless or Aiven Free MySQL).
