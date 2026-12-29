const adminState = {
  token: localStorage.getItem('tp_admin_token') || '',
  me: null,
  lookups: null,
  categories: [],
  activeScreen: 'dashboard',
};

const loginView = document.getElementById('loginView');
const adminShell = document.getElementById('adminShell');
const adminNav = document.getElementById('adminNav');
const adminMain = document.getElementById('adminMain');
const toastEl = document.getElementById('toast');

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 3500);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(adminState.token ? { Authorization: `Bearer ${adminState.token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/admin/login' && path !== '/api/admin/change-password') {
    logout();
    throw new Error('Session expired — please sign in again');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function logout() {
  adminState.token = '';
  localStorage.removeItem('tp_admin_token');
  adminShell.style.display = 'none';
  loginView.style.display = 'flex';
}

document.getElementById('logoutBtn').addEventListener('click', logout);

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('loginErr');
  errEl.style.display = 'none';
  try {
    const data = await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('loginEmail').value,
        password: document.getElementById('loginPass').value,
      }),
    });
    adminState.token = data.token;
    localStorage.setItem('tp_admin_token', data.token);
    await bootAdmin();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  }
});

async function bootAdmin() {
  if (!adminState.token) return;
  try {
    const meData = await api('/api/admin/me');
    adminState.me = meData.admin;
    adminState.lookups = meData.lookups;

    const catRes = await fetch('/api/categories');
    const catData = await catRes.json();
    adminState.categories = catData.categories || [];

    document.getElementById('adminRoleLabel').textContent = `${adminState.me.displayName} (${adminState.me.roleLabel})`;
    loginView.style.display = 'none';
    adminShell.style.display = 'grid';

    renderNav();
    const firstScreen = adminState.me.screens[0] || 'dashboard';
    await openScreen(firstScreen);
  } catch {
    logout();
  }
}

function renderNav() {
  adminNav.innerHTML = adminState.me.screenDetails
    .map(
      (s) => `
      <button class="nav-btn ${s.code === adminState.activeScreen ? 'active' : ''}" data-screen="${s.code}">
        ${esc(s.label)}
      </button>`
    )
    .join('');

  adminNav.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => openScreen(btn.dataset.screen));
  });
}

async function openScreen(code) {
  adminState.activeScreen = code;
  renderNav();
  adminMain.innerHTML = '<div class="panel">Loading...</div>';

  try {
    if (code === 'dashboard') await renderDashboard();
    else if (code === 'sources') await renderSources();
    else if (code === 'categories') await renderCategories();
    else if (code === 'articles') await renderArticles();
    else if (code === 'alerts') await renderAlerts();
    else if (code === 'users') await renderUsers();
    else if (code === 'settings') await renderSettings();
  } catch (err) {
    adminMain.innerHTML = `<div class="panel" style="color:#f87171;">Error: ${esc(err.message)}</div>`;
  }
}

// ==================== 1. DASHBOARD ====================
async function renderDashboard() {
  const data = await api('/api/admin/dashboard');
  const s = data.stats;
  adminMain.innerHTML = `
    <div class="page-header">
      <h2>Dashboard &amp; Scraper Health</h2>
      ${adminState.me.screens.includes('sources') ? '<button id="scrapeAllBtn" class="btn btn-primary">Scrape All Sources Now</button>' : ''}
    </div>
    <div class="stats-grid">
      <div class="stat-card"><div class="stat-label">Published Articles</div><div class="stat-value">${s.publishedArticles}</div></div>
      <div class="stat-card"><div class="stat-label">Breaking News</div><div class="stat-value" style="color:#fb7185;">${s.breakingArticles}</div></div>
      <div class="stat-card"><div class="stat-label">Active Sources</div><div class="stat-value">${s.activeSources}</div></div>
      <div class="stat-card"><div class="stat-label">Push Subscribers</div><div class="stat-value" style="color:#4ade80;">${s.activeSubscribers}</div></div>
      <div class="stat-card"><div class="stat-label">Live Viewers (SSE)</div><div class="stat-value">${s.liveViewers}</div></div>
    </div>
    <div class="panel">
      <h3>Recent Scrape Runs</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Source</th><th>Status</th><th>Found</th><th>New</th><th>Error</th><th>Started</th></tr></thead>
          <tbody>
            ${
              data.recentRuns.length
                ? data.recentRuns
                    .map(
                      (r) => `
                <tr>
                  <td><strong>${esc(r.source_name)}</strong></td>
                  <td><span class="pill ${r.status_code === 'success' ? 'pill-ok' : 'pill-err'}">${esc(r.status_label)}</span></td>
                  <td>${r.items_found}</td>
                  <td>${r.items_new}</td>
                  <td style="color:#f87171; max-width:260px;">${esc(r.error_message || '-')}</td>
                  <td>${new Date(r.started_at).toLocaleString()}</td>
                </tr>`
                    )
                    .join('')
                : '<tr><td colspan="6" style="color:var(--muted);">No scrape runs yet. Click "Scrape All Sources Now"!</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  const btn = document.getElementById('scrapeAllBtn');
  if (btn) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Scraping...';
      try {
        const res = await api('/api/admin/sources/scrape-all', { method: 'POST' });
        const added = (res.results || []).reduce((sum, r) => sum + (r.itemsNew || 0), 0);
        showToast(`Scrape complete! ${added} new article(s) added.`);
        await renderDashboard();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
        btn.textContent = 'Scrape All Sources Now';
      }
    });
  }
}

// ==================== 2. SOURCES ====================
async function renderSources() {
  const [srcData, catData] = await Promise.all([api('/api/admin/sources'), api('/api/admin/categories')]);
  const sources = srcData.sources;
  const cats = catData.categories;
  const methods = adminState.lookups.scrapeMethods;

  adminMain.innerHTML = `
    <div class="page-header">
      <h2>News Sources</h2>
      <button id="scrapeAllSrcBtn" class="btn btn-primary">Scrape All Now</button>
    </div>

    <div class="panel">
      <h3>Add New Tech News Source</h3>
      <form id="addSourceForm" class="form-grid">
        <div class="field"><label>Source Name</label><input name="name" class="input" placeholder="e.g. TechCrunch" required /></div>
        <div class="field"><label>Website URL</label><input name="base_url" class="input" placeholder="https://example.com/" required /></div>
        <div class="field"><label>RSS Feed URL or Page URL</label><input name="feed_url" class="input" placeholder="https://example.com/feed/" required /></div>
        <div class="field">
          <label>Scrape Method</label>
          <select name="scrape_method_id">
            ${methods.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Default Category</label>
          <select name="default_category_id">
            ${cats.map((c) => `<option value="${c.id}">${esc(c.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Poll Interval (seconds)</label><input name="poll_interval_sec" type="number" min="30" value="180" class="input" /></div>
        <div class="field" style="grid-column: 1 / -1;">
          <label>Optional CSS Selector JSON (only for HTML Static Scraper)</label>
          <input name="selector_config" class="input" placeholder='{"item":"article","title":"h2 a","link":"h2 a","summary":"p","image":"img"}' />
        </div>
        <div style="grid-column: 1 / -1; display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
          <label><input type="checkbox" name="auto_publish" checked /> Auto-Publish</label>
          <label><input type="checkbox" name="auto_alert" checked /> Auto Push Alert</label>
          <button type="button" id="testScrapeBtn" class="btn">Test Scrape</button>
          <button type="submit" class="btn btn-primary">Save Source</button>
        </div>
      </form>
      <div id="testScrapeResult" style="margin-top:12px;"></div>
    </div>

    <div class="panel">
      <h3>Configured Sources</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Method</th><th>Category</th><th>Interval</th><th>Status</th><th>Last Scraped</th><th>Actions</th></tr></thead>
          <tbody>
            ${sources
              .map(
                (s) => `
              <tr>
                <td><strong>${esc(s.name)}</strong><div style="font-size:0.76rem;color:var(--muted);">${esc(s.feed_url)}</div></td>
                <td>${esc(s.method_label)}</td>
                <td>${esc(s.default_category_label)}</td>
                <td>${s.poll_interval_sec}s</td>
                <td><span class="pill ${s.is_active ? 'pill-ok' : 'pill-warn'}">${s.is_active ? 'Active' : 'Paused'}</span></td>
                <td>${s.last_scraped_at ? new Date(s.last_scraped_at).toLocaleString() : 'Never'}</td>
                <td style="display:flex; gap:6px; flex-wrap:wrap;">
                  <button class="btn btn-sm scrape-one" data-id="${s.id}">Scrape</button>
                  <button class="btn btn-sm toggle-src" data-id="${s.id}">${s.is_active ? 'Pause' : 'Enable'}</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const form = document.getElementById('addSourceForm');
  document.getElementById('testScrapeBtn').addEventListener('click', async () => {
    const fd = new FormData(form);
    const out = document.getElementById('testScrapeResult');
    out.innerHTML = '<span style="color:var(--muted);">Testing feed...</span>';
    try {
      let selectorCfg = null;
      if (fd.get('selector_config')) selectorCfg = JSON.parse(fd.get('selector_config'));
      const res = await api('/api/admin/sources/test', {
        method: 'POST',
        body: JSON.stringify({
          feed_url: fd.get('feed_url'),
          base_url: fd.get('base_url'),
          scrape_method_id: Number(fd.get('scrape_method_id')),
          selector_config: selectorCfg,
        }),
      });
      out.innerHTML = `
        <div style="font-size:0.84rem; color:#4ade80; margin-bottom:6px;">Success! Found ${res.items.length} sample item(s):</div>
        <ul style="padding-left:18px; font-size:0.82rem; color:#cbd5e1;">
          ${res.items.map((i) => `<li><strong>${esc(i.title)}</strong> — ${esc(i.summary.slice(0, 120))}</li>`).join('')}
        </ul>`;
    } catch (err) {
      out.innerHTML = `<div style="color:#f87171; font-size:0.84rem;">Test failed: ${esc(err.message)}</div>`;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    let selectorCfg = null;
    if (fd.get('selector_config')) {
      try {
        selectorCfg = JSON.parse(fd.get('selector_config'));
      } catch {
        return showToast('Invalid JSON in CSS Selector Config');
      }
    }
    await api('/api/admin/sources', {
      method: 'POST',
      body: JSON.stringify({
        name: fd.get('name'),
        base_url: fd.get('base_url'),
        feed_url: fd.get('feed_url'),
        scrape_method_id: Number(fd.get('scrape_method_id')),
        default_category_id: Number(fd.get('default_category_id')),
        poll_interval_sec: Number(fd.get('poll_interval_sec')),
        selector_config: selectorCfg,
        auto_publish: fd.get('auto_publish') === 'on',
        auto_alert: fd.get('auto_alert') === 'on',
        is_active: true,
      }),
    });
    showToast('Source added!');
    await renderSources();
  });

  document.getElementById('scrapeAllSrcBtn').addEventListener('click', async () => {
    const res = await api('/api/admin/sources/scrape-all', { method: 'POST' });
    const added = (res.results || []).reduce((sum, r) => sum + (r.itemsNew || 0), 0);
    showToast(`Scraped all sources — ${added} new article(s).`);
    await renderSources();
  });

  adminMain.querySelectorAll('.scrape-one').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.textContent = '...';
      const res = await api(`/api/admin/sources/${btn.dataset.id}/scrape`, { method: 'POST' });
      showToast(`${res.result.name}: ${res.result.ok ? `${res.result.itemsNew} new` : res.result.error}`);
      await renderSources();
    });
  });

  adminMain.querySelectorAll('.toggle-src').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const src = sources.find((x) => String(x.id) === btn.dataset.id);
      await api(`/api/admin/sources/${src.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...src, is_active: !src.is_active }),
      });
      showToast('Source updated.');
      await renderSources();
    });
  });
}

// ==================== 3. CATEGORIES ====================
async function renderCategories() {
  const data = await api('/api/admin/categories');
  adminMain.innerHTML = `
    <div class="page-header"><h2>Tech Categories (Database-Driven)</h2></div>
    <div class="panel">
      <h3>Add Category</h3>
      <form id="addCatForm" style="display:flex; gap:10px; flex-wrap:wrap;">
        <input name="label" class="input" style="max-width:260px;" placeholder="e.g. Smartphones & Mobile" required />
        <button type="submit" class="btn btn-primary">Add Category</button>
      </form>
    </div>
    <div class="panel">
      <table>
        <thead><tr><th>ID</th><th>Label</th><th>Slug</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          ${data.categories
            .map(
              (c) => `
            <tr>
              <td>${c.id}</td>
              <td><strong>${esc(c.label)}</strong></td>
              <td><code>${esc(c.slug)}</code></td>
              <td><span class="pill ${c.is_active ? 'pill-ok' : 'pill-warn'}">${c.is_active ? 'Active' : 'Inactive'}</span></td>
              <td><button class="btn btn-sm toggle-cat" data-id="${c.id}">${c.is_active ? 'Disable' : 'Enable'}</button></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('addCatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/admin/categories', { method: 'POST', body: JSON.stringify({ label: fd.get('label') }) });
    showToast('Category added!');
    await renderCategories();
  });

  adminMain.querySelectorAll('.toggle-cat').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cat = data.categories.find((c) => String(c.id) === btn.dataset.id);
      await api(`/api/admin/categories/${cat.id}`, {
        method: 'PUT',
        body: JSON.stringify({ label: cat.label, slug: cat.slug, is_active: !cat.is_active }),
      });
      showToast('Category updated.');
      await renderCategories();
    });
  });
}

// ==================== 4. ARTICLES & BREAKING NEWS ====================
async function renderArticles() {
  const data = await api('/api/admin/articles');
  const statuses = adminState.lookups.articleStatuses;

  adminMain.innerHTML = `
    <div class="page-header"><h2>Articles &amp; Breaking News Control</h2></div>
    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Headline &amp; Summary</th><th>Source</th><th>Status</th><th>Breaking</th><th>Actions</th></tr></thead>
          <tbody>
            ${
              data.articles.length
                ? data.articles
                    .map(
                      (a) => `
                <tr>
                  <td style="max-width:380px;">
                    <strong>${esc(a.title)}</strong>
                    <div style="font-size:0.78rem; color:var(--muted); margin-top:4px;">${esc(a.summary.slice(0, 140))}</div>
                  </td>
                  <td>${esc(a.source_name)}</td>
                  <td><span class="pill ${a.status_code === 'published' ? 'pill-ok' : 'pill-warn'}">${esc(a.status_label)}</span></td>
                  <td>${a.is_breaking ? '<span class="pill pill-err">BREAKING</span>' : '-'}</td>
                  <td style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button class="btn btn-sm toggle-break" data-id="${a.id}">${a.is_breaking ? 'Unmark Breaking' : 'Mark Breaking'}</button>
                    <button class="btn btn-sm btn-primary push-now" data-id="${a.id}">Push Alert</button>
                    <button class="btn btn-sm toggle-hide" data-id="${a.id}">${a.status_code === 'published' ? 'Hide' : 'Publish'}</button>
                  </td>
                </tr>`
                    )
                    .join('')
                : '<tr><td colspan="5" style="color:var(--muted);">No articles scraped yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  const pubStatus = statuses.find((s) => s.code === 'published')?.id || 2;
  const hidStatus = statuses.find((s) => s.code === 'hidden')?.id || 3;

  adminMain.querySelectorAll('.toggle-break').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const a = data.articles.find((x) => String(x.id) === btn.dataset.id);
      await api(`/api/admin/articles/${a.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: a.title,
          summary: a.summary,
          status_id: a.status_id,
          is_breaking: !a.is_breaking,
        }),
      });
      showToast('Updated breaking status.');
      await renderArticles();
    });
  });

  adminMain.querySelectorAll('.toggle-hide').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const a = data.articles.find((x) => String(x.id) === btn.dataset.id);
      await api(`/api/admin/articles/${a.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: a.title,
          summary: a.summary,
          status_id: a.status_code === 'published' ? hidStatus : pubStatus,
          is_breaking: a.is_breaking,
        }),
      });
      showToast('Article visibility updated.');
      await renderArticles();
    });
  });

  adminMain.querySelectorAll('.push-now').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await api(`/api/admin/articles/${btn.dataset.id}/alert`, { method: 'POST' });
      const r = res.result;
      showToast(r.skipped ? 'Alert skipped (no active subscribers or VAPID not set).' : `Sent to ${r.sent} subscriber(s)!`);
    });
  });
}

// ==================== 5. ALERT LOGS & SUBSCRIBERS ====================
async function renderAlerts() {
  const data = await api('/api/admin/alerts');
  const subs = data.subscribers || [];
  adminMain.innerHTML = `
    <div class="page-header"><h2>Instant Alert Delivery Logs &amp; Subscribers</h2></div>
    <div class="panel">
      <h3>Active Push Subscribers (${subs.length})</h3>
      <p style="font-size:0.8rem; color:var(--muted); margin-bottom:10px;">
        If you tested on multiple temporary tunnel URLs, remove older entries here to avoid duplicate notifications on the same device.
      </p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>ID</th><th>Endpoint Preview</th><th>Subscribed At</th><th>Action</th></tr></thead>
          <tbody>
            ${
              subs.length
                ? subs
                    .map(
                      (s) => `
                <tr>
                  <td>#${s.id}</td>
                  <td style="font-size:0.78rem; color:var(--muted);"><code>${esc(s.endpoint_preview)}...</code></td>
                  <td>${new Date(s.created_at).toLocaleString()}</td>
                  <td><button class="btn btn-sm remove-sub" data-id="${s.id}">Remove</button></td>
                </tr>`
                    )
                    .join('')
                : '<tr><td colspan="4" style="color:var(--muted);">No active subscribers.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
    <div class="panel">
      <h3>Delivery History</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Article</th><th>Status</th><th>Sent</th><th>Failed</th><th>Note</th><th>Time</th></tr></thead>
          <tbody>
            ${
              data.alerts.length
                ? data.alerts
                    .map(
                      (al) => `
                <tr>
                  <td>${esc(al.article_title)}</td>
                  <td><span class="pill ${al.status_code === 'sent' ? 'pill-ok' : al.status_code === 'failed' ? 'pill-err' : 'pill-warn'}">${esc(al.status_label)}</span></td>
                  <td>${al.sent_count}</td>
                  <td>${al.failed_count}</td>
                  <td style="color:var(--muted);">${esc(al.error_message || '-')}</td>
                  <td>${new Date(al.sent_at).toLocaleString()}</td>
                </tr>`
                    )
                    .join('')
                : '<tr><td colspan="6" style="color:var(--muted);">No alert logs yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  adminMain.querySelectorAll('.remove-sub').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/subscriptions/${btn.dataset.id}`, { method: 'DELETE' });
      showToast(`Removed subscriber #${btn.dataset.id}`);
      await renderAlerts();
    });
  });
}

// ==================== 6. USERS ====================
async function renderUsers() {
  const data = await api('/api/admin/users');
  const roles = adminState.lookups.roles;

  adminMain.innerHTML = `
    <div class="page-header"><h2>Admin Users &amp; Roles</h2></div>
    <div class="panel">
      <h3>Create Admin / Editor User</h3>
      <form id="addUserForm" class="form-grid">
        <div class="field"><label>Display Name</label><input name="display_name" class="input" required /></div>
        <div class="field"><label>Email</label><input name="email" type="email" class="input" required /></div>
        <div class="field"><label>Password</label><input name="password" type="password" class="input" required /></div>
        <div class="field">
          <label>Role</label>
          <select name="role_id">
            ${roles.map((r) => `<option value="${r.id}">${esc(r.label)}</option>`).join('')}
          </select>
        </div>
        <div style="grid-column: 1 / -1;"><button type="submit" class="btn btn-primary">Create User</button></div>
      </form>
    </div>
    <div class="panel">
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          ${data.users
            .map(
              (u) => `
            <tr>
              <td><strong>${esc(u.display_name)}</strong></td>
              <td>${esc(u.email)}</td>
              <td>${esc(u.role_label)}</td>
              <td><span class="pill ${u.is_active ? 'pill-ok' : 'pill-warn'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
              <td><button class="btn btn-sm toggle-user" data-id="${u.id}">${u.is_active ? 'Disable' : 'Enable'}</button></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('addUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        display_name: fd.get('display_name'),
        email: fd.get('email'),
        password: fd.get('password'),
        role_id: Number(fd.get('role_id')),
      }),
    });
    showToast('User created!');
    await renderUsers();
  });

  adminMain.querySelectorAll('.toggle-user').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const u = data.users.find((x) => String(x.id) === btn.dataset.id);
      await api(`/api/admin/users/${u.id}`, {
        method: 'PUT',
        body: JSON.stringify({ display_name: u.display_name, role_id: u.role_id, is_active: !u.is_active }),
      });
      showToast('User status updated.');
      await renderUsers();
    });
  });
}

// ==================== 7. SETTINGS ====================
async function renderSettings() {
  const data = await api('/api/admin/settings');
  adminMain.innerHTML = `
    <div class="page-header"><h2>System Settings &amp; Security</h2></div>
    <div class="panel">
      <h3>Change My Admin Password</h3>
      <form id="changePassForm" style="display:flex; flex-direction:column; gap:12px; max-width:420px;">
        <div class="field">
          <label>Current Password</label>
          <input name="currentPassword" type="password" class="input" required />
        </div>
        <div class="field">
          <label>New Password (min 8 characters)</label>
          <input name="newPassword" type="password" minlength="8" class="input" required />
        </div>
        <div><button type="submit" class="btn btn-primary">Update Password</button></div>
      </form>
    </div>
    <div class="panel">
      <h3>Application Settings</h3>
      <form id="settingsForm" style="display:flex; flex-direction:column; gap:14px; max-width:600px;">
        ${data.settings
          .map(
            (st) => `
          <div class="field">
            <label>${esc(st.label)} (<code>${esc(st.setting_key)}</code>)</label>
            <input name="${esc(st.setting_key)}" class="input" value="${esc(st.setting_value)}" />
          </div>`
          )
          .join('')}
        <div><button type="submit" class="btn btn-primary">Save Settings</button></div>
      </form>
    </div>
  `;

  document.getElementById('changePassForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: fd.get('currentPassword'),
          newPassword: fd.get('newPassword'),
        }),
      });
      e.target.reset();
      showToast('Admin password updated!');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const settings = data.settings.map((st) => ({
      setting_key: st.setting_key,
      setting_value: fd.get(st.setting_key),
    }));
    await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ settings }) });
    showToast('Settings saved!');
  });
}

bootAdmin();
