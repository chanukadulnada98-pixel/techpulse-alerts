const state = {
  config: null,
  categories: [],
  sources: [],
  articles: [],
  selectedCategoryId: '',
  breakingOnly: false,
  selectedSourceId: '',
  search: '',
  offset: 0,
  limit: 25,
  pushSubscribed: false,
};

const feedEl = document.getElementById('feed');
const chipsEl = document.getElementById('categoryChips');
const sourceSelectEl = document.getElementById('sourceSelect');
const searchInputEl = document.getElementById('searchInput');
const loadMoreBtn = document.getElementById('loadMoreBtn');
const alertsBtn = document.getElementById('alertsBtn');
const alertModal = document.getElementById('alertModal');
const alertCatList = document.getElementById('alertCatList');
const toastEl = document.getElementById('toast');

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 4000);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timeAgo(isoDate) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function renderCard(article, isFresh = false) {
  const breakingClass = article.is_breaking ? ' breaking' : '';
  const freshClass = isFresh ? ' fresh' : '';
  const thumbHtml = article.image_url
    ? `<img class="card-thumb" src="${escapeHtml(article.image_url)}" alt="" loading="lazy" onerror="this.style.display='none'" />`
    : '';

  return `
    <article class="card${breakingClass}${freshClass}" data-id="${article.id}">
      <div class="card-meta">
        ${article.is_breaking ? '<span class="badge badge-breaking">Breaking</span>' : ''}
        <span class="badge badge-source">${escapeHtml(article.source_name)}</span>
        ${article.category_label ? `<span class="badge badge-cat">${escapeHtml(article.category_label)}</span>` : ''}
        <span>&bull; ${timeAgo(article.published_at)}</span>
      </div>
      <div class="card-body">
        <div class="card-text">
          <h2 class="card-title">
            <a href="${escapeHtml(article.original_url)}" target="_blank" rel="noopener noreferrer">
              ${escapeHtml(article.title)}
            </a>
          </h2>
          <p class="card-summary">${escapeHtml(article.summary)}</p>
        </div>
        ${thumbHtml}
      </div>
      <div class="card-footer">
        <span style="color: var(--muted);">${new Date(article.published_at).toLocaleString()}</span>
        <a class="read-link" href="${escapeHtml(article.original_url)}" target="_blank" rel="noopener noreferrer">
          Read original &rarr;
        </a>
      </div>
    </article>
  `;
}

function renderFeed() {
  if (!state.articles.length) {
    feedEl.innerHTML = `<div class="empty-state">No articles found yet. Open the Admin Panel to run your first scrape!</div>`;
    return;
  }
  feedEl.innerHTML = state.articles.map((a) => renderCard(a)).join('');
}

async function loadArticles(append = false) {
  const params = new URLSearchParams({
    limit: String(state.limit),
    offset: String(append ? state.offset : 0),
  });
  if (state.selectedCategoryId) params.set('category_id', state.selectedCategoryId);
  if (state.selectedSourceId) params.set('source_id', state.selectedSourceId);
  if (state.breakingOnly) params.set('breaking', '1');
  if (state.search) params.set('q', state.search);

  const res = await fetch(`/api/articles?${params.toString()}`);
  const data = await res.json();
  const list = data.articles || [];

  if (append) {
    state.articles = [...state.articles, ...list];
  } else {
    state.articles = list;
  }
  state.offset = state.articles.length;
  loadMoreBtn.style.display = list.length >= state.limit ? 'inline-flex' : 'none';
  renderFeed();
}

async function initData() {
  const [cfgRes, catRes, srcRes] = await Promise.all([
    fetch('/api/config'),
    fetch('/api/categories'),
    fetch('/api/sources'),
  ]);
  state.config = await cfgRes.json();
  const catData = await catRes.json();
  const srcData = await srcRes.json();

  if (state.config.appName) {
    document.getElementById('appTitle').textContent = state.config.appName;
    document.title = `${state.config.appName} — Live Tech News`;
  }

  state.categories = catData.categories || [];
  state.sources = srcData.sources || [];

  // Render DB-driven category chips
  const catButtons = state.categories
    .map((c) => `<button class="chip" data-category="${c.id}">${escapeHtml(c.label)}</button>`)
    .join('');
  chipsEl.insertAdjacentHTML('beforeend', catButtons);

  // Render DB-driven sources dropdown
  sourceSelectEl.innerHTML =
    '<option value="">All Sources</option>' +
    state.sources.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');

  // Render alert modal categories
  alertCatList.innerHTML = state.categories
    .map(
      (c) => `
      <label class="cat-check-item">
        <input type="checkbox" value="${c.id}" />
        <span>${escapeHtml(c.label)}</span>
      </label>`
    )
    .join('');

  await loadArticles(false);
}

// Live updates: SSE on localhost/VPS, gentle visibility-aware polling on serverless hosts (e.g. Vercel)
function connectLiveStream() {
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isLocal) {
    setInterval(() => {
      if (!document.hidden && !state.search) {
        loadArticles(false).catch(() => {});
      }
    }, 60000);
    return;
  }

  const evtSource = new EventSource('/api/stream');
  evtSource.addEventListener('new_article', (e) => {
    try {
      const article = JSON.parse(e.data);
      const matchesCat = !state.selectedCategoryId || String(article.category_id) === String(state.selectedCategoryId);
      const matchesSrc = !state.selectedSourceId || String(article.source_id) === String(state.selectedSourceId);
      const matchesBreaking = !state.breakingOnly || Boolean(article.is_breaking);

      if (matchesCat && matchesSrc && matchesBreaking && !state.search) {
        if (!state.articles.some((a) => a.id === article.id)) {
          state.articles.unshift(article);
          feedEl.insertAdjacentHTML('afterbegin', renderCard(article, true));
        }
      }
      showToast(`${article.is_breaking ? 'BREAKING: ' : 'New: '}${article.title}`);
    } catch {}
  });

  evtSource.addEventListener('refresh_feed', () => {
    loadArticles(false);
  });
}

// Web Push helpers
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.register('/sw.js');
  if ('PushManager' in window) {
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      state.pushSubscribed = true;
      alertsBtn.textContent = 'Alerts Active';
      document.getElementById('disableAlertsBtn').style.display = 'inline-flex';
    }
  }
  return reg;
}

async function subscribePush() {
  const saveBtn = document.getElementById('saveAlertsBtn');
  if (saveBtn.disabled) return;
  saveBtn.disabled = true;
  try {
    if (!state.config?.pushEnabled || !state.config?.vapidPublicKey) {
      showToast('Push keys are not configured on the server yet.');
      return;
    }
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      showToast('Push notifications are not supported in this browser.');
      return;
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast('Notification permission was denied.');
      return;
    }

    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.config.vapidPublicKey),
      });
    }

    const checkedIds = [...alertCatList.querySelectorAll('input:checked')].map((i) => Number(i.value));
    const res = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON(), categoryIds: checkedIds }),
    });

    if (res.ok) {
      state.pushSubscribed = true;
      alertsBtn.textContent = 'Alerts Active';
      document.getElementById('disableAlertsBtn').style.display = 'inline-flex';
      alertModal.classList.remove('open');
      showToast('Instant tech alerts enabled!');
    } else {
      showToast('Could not save push subscription.');
    }
  } finally {
    saveBtn.disabled = false;
  }
}

async function unsubscribePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    await sub.unsubscribe();
  }
  state.pushSubscribed = false;
  alertsBtn.textContent = 'Enable Alerts';
  document.getElementById('disableAlertsBtn').style.display = 'none';
  alertModal.classList.remove('open');
  showToast('Push alerts turned off.');
}

// Event listeners
chipsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn) return;
  chipsEl.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
  btn.classList.add('active');

  if (btn.dataset.breaking === '1') {
    state.breakingOnly = true;
    state.selectedCategoryId = '';
  } else {
    state.breakingOnly = false;
    state.selectedCategoryId = btn.dataset.category || '';
  }
  loadArticles(false);
});

sourceSelectEl.addEventListener('change', () => {
  state.selectedSourceId = sourceSelectEl.value;
  loadArticles(false);
});

let searchTimer;
searchInputEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = searchInputEl.value.trim();
    loadArticles(false);
  }, 300);
});

loadMoreBtn.addEventListener('click', () => loadArticles(true));
alertsBtn.addEventListener('click', () => alertModal.classList.add('open'));
document.getElementById('closeAlertModal').addEventListener('click', () => alertModal.classList.remove('open'));
document.getElementById('saveAlertsBtn').addEventListener('click', subscribePush);
document.getElementById('disableAlertsBtn').addEventListener('click', unsubscribePush);

// Boot
initData().then(() => {
  connectLiveStream();
  registerServiceWorker().catch(() => {});
});
