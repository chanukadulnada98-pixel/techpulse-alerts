const state = {
  config: null,
  categories: [],
  sources: [],
  articles: [],
  fallbackImages: [],
  fallbackImageMap: {},
  fallbackDeckIndex: 0,
  bookmarks: JSON.parse(localStorage.getItem('tp_bookmarks') || '[]'),
  selectedCategoryId: '',
  selectedSourceId: '',
  breakingOnly: false,
  bookmarksOnly: false,
  search: '',
  offset: 0,
  limit: 25,
  heroIndex: 0,
  activeDetailArticle: null,
  pushSubscribed: false,
};

const feedEl = document.getElementById('feed');
const ribbonEl = document.getElementById('categoryRibbon');
const heroSectionEl = document.getElementById('heroSection');
const heroCardWrap = document.getElementById('heroCardWrap');
const heroDotsEl = document.getElementById('heroDots');
const listHeadingEl = document.getElementById('listHeading');
const resetFilterBtn = document.getElementById('resetFilterBtn');
const loadMoreBtn = document.getElementById('loadMoreBtn');
const searchDrawer = document.getElementById('searchDrawer');
const searchInputEl = document.getElementById('searchInput');
const alertModal = document.getElementById('alertModal');
const alertCatList = document.getElementById('alertCatList');
const detailBackdrop = document.getElementById('detailBackdrop');
const detailBody = document.getElementById('detailBody');
const detailDate = document.getElementById('detailDate');
const detailBookmarkBtn = document.getElementById('detailBookmarkBtn');
const menuBackdrop = document.getElementById('menuBackdrop');
const channelsGrid = document.getElementById('channelsGrid');
const sourcesGrid = document.getElementById('sourcesGrid');
const bellActiveDot = document.getElementById('bellActiveDot');
const toastEl = document.getElementById('toast');

// ==================== THEME (LIGHT / DARK ICON TOGGLE) ====================
const MOON_SVG = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
const SUN_SVG =
  '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/><line x1="6.34" y1="17.66" x2="4.93" y2="19.07"/><line x1="19.07" y1="4.93" x2="17.66" y2="6.34"/>';

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('tp_theme', theme);
  document.getElementById('themeIcon').innerHTML = theme === 'dark' ? SUN_SVG : MOON_SVG;
  document.getElementById('menuThemeLabel').textContent = theme === 'dark' ? 'Dark' : 'Light';
  const meta = document.getElementById('themeColorMeta');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#090b10' : '#ffffff');
  if (typeof window.triggerCircuitPulse === 'function') {
    window.triggerCircuitPulse();
  }
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

// ==================== HELPERS ====================
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 3500);
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatEditorialDate(dateObj = new Date()) {
  return dateObj.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

function timeAgo(isoDate) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} mins ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function isBookmarked(articleId) {
  return state.bookmarks.some((b) => String(b.id) === String(articleId));
}

function toggleBookmark(article) {
  if (isBookmarked(article.id)) {
    state.bookmarks = state.bookmarks.filter((b) => String(b.id) !== String(article.id));
    showToast('Removed from Bookmarks');
  } else {
    state.bookmarks.unshift(article);
    state.bookmarks = state.bookmarks.slice(0, 100);
    showToast('Saved to Bookmarks');
  }
  localStorage.setItem('tp_bookmarks', JSON.stringify(state.bookmarks));
  renderFeed();
  if (state.activeDetailArticle && String(state.activeDetailArticle.id) === String(article.id)) {
    updateDetailBookmarkIcon(article.id);
  }
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickFallbackImage(article) {
  if (!state.fallbackImages.length) return null;
  const key = String(article.id);
  if (state.fallbackImageMap[key]) return state.fallbackImageMap[key];

  // Deal from a shuffled deck so all 15 photos appear before any repeats (never adjacent duplicates!)
  const img = state.fallbackImages[state.fallbackDeckIndex % state.fallbackImages.length];
  state.fallbackDeckIndex += 1;
  state.fallbackImageMap[key] = img;
  return img;
}

function getArticleImage(article) {
  return article.image_url || pickFallbackImage(article);
}

function buildFallbackCover(article) {
  const cat = esc(article.category_label || 'TECH ALERT');
  const src = esc(article.source_name || 'TechPulse');
  return `<div class="editorial-fallback"><span class="editorial-fallback-cat">${cat}</span><span class="editorial-fallback-src">${src}</span></div>`;
}

// ==================== HERO CAROUSEL (SMOOTH SLIDE + SWIPE) ====================
let heroScrollTimer = null;
let heroPaused = false;

function updateHeroDots() {
  heroDotsEl.querySelectorAll('.hero-dot').forEach((btn, idx) => {
    btn.classList.toggle('active', idx === state.heroIndex);
  });
}

function goToHeroSlide(index) {
  const track = heroCardWrap.querySelector('.hero-track');
  if (!track) return;
  const count = track.children.length;
  if (!count) return;
  state.heroIndex = ((index % count) + count) % count;
  track.scrollTo({
    left: state.heroIndex * track.clientWidth,
    behavior: 'smooth',
  });
  updateHeroDots();
}

function renderHero() {
  const showHero = !state.bookmarksOnly && !state.search && state.articles.length > 0;
  heroSectionEl.style.display = showHero ? 'block' : 'none';
  if (!showHero) return;

  const heroItems = state.articles.slice(0, 4);
  if (state.heroIndex >= heroItems.length) state.heroIndex = 0;

  heroCardWrap.innerHTML = `
    <div class="hero-slider-wrap">
      ${heroItems.length > 1 ? '<button class="hero-arrow hero-arrow-prev" type="button" aria-label="Previous slide">&lsaquo;</button>' : ''}
      <div class="hero-track">
        ${heroItems
          .map((a) => {
            const imgSrc = getArticleImage(a);
            const fallbackSrc = pickFallbackImage(a);
            const thumb = imgSrc
              ? `<img class="hero-thumb" src="${esc(imgSrc)}" alt="" draggable="false" onerror="if(this.dataset.fbimg && !this.dataset.tried){this.dataset.tried='1';this.src=this.dataset.fbimg;}else{this.parentElement.innerHTML=this.dataset.fb;}" data-fbimg="${esc(fallbackSrc || '')}" data-fb="${esc(buildFallbackCover(a))}" />`
              : buildFallbackCover(a);
            return `
              <div class="hero-slide">
                <article class="hero-card" data-open-id="${a.id}">
                  <div class="hero-thumb-wrap">${thumb}</div>
                  <div class="hero-content">
                    <div>
                      <h2 class="hero-title">${esc(a.title)}</h2>
                      <div class="hero-meta">
                        ${a.is_breaking ? '<span class="breaking-tag">Breaking</span> &bull; ' : ''}
                        ${esc(a.source_name)} &bull; ${timeAgo(a.published_at)}
                      </div>
                      <p class="hero-summary">${esc(a.summary)} <span class="hero-readmore">Read More</span></p>
                    </div>
                  </div>
                </article>
              </div>`;
          })
          .join('')}
      </div>
      ${heroItems.length > 1 ? '<button class="hero-arrow hero-arrow-next" type="button" aria-label="Next slide">&rsaquo;</button>' : ''}
    </div>
  `;

  heroDotsEl.innerHTML = heroItems
    .map(
      (_, i) =>
        `<button class="hero-dot ${i === state.heroIndex ? 'active' : ''}" data-dot="${i}" aria-label="Slide ${i + 1}"></button>`
    )
    .join('');

  const track = heroCardWrap.querySelector('.hero-track');
  const prevBtn = heroCardWrap.querySelector('.hero-arrow-prev');
  const nextBtn = heroCardWrap.querySelector('.hero-arrow-next');
  if (prevBtn) prevBtn.addEventListener('click', (e) => { e.stopPropagation(); goToHeroSlide(state.heroIndex - 1); });
  if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); goToHeroSlide(state.heroIndex + 1); });

  // Mouse click-and-drag sliding on PC
  let isDown = false;
  let startX = 0;
  let startScrollLeft = 0;
  let draggedDistance = 0;

  track.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    isDown = true;
    heroPaused = true;
    draggedDistance = 0;
    startX = e.pageX;
    startScrollLeft = track.scrollLeft;
    track.classList.add('dragging');
  });

  const endMouseDrag = () => {
    if (!isDown) return;
    isDown = false;
    track.classList.remove('dragging');
    const threshold = 45;
    if (draggedDistance > threshold) {
      goToHeroSlide(state.heroIndex + 1);
    } else if (draggedDistance < -threshold) {
      goToHeroSlide(state.heroIndex - 1);
    } else {
      goToHeroSlide(state.heroIndex);
    }
    setTimeout(() => { heroPaused = false; }, 1200);
  };

  track.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    e.preventDefault();
    const dx = startX - e.pageX;
    draggedDistance = dx;
    track.scrollLeft = startScrollLeft + dx;
  });
  track.addEventListener('mouseup', endMouseDrag);
  track.addEventListener('mouseleave', () => {
    if (isDown) endMouseDrag();
    else heroPaused = false;
  });

  // Sync active dot smoothly when user swipes horizontally
  track.addEventListener(
    'scroll',
    () => {
      if (isDown) return;
      clearTimeout(heroScrollTimer);
      heroScrollTimer = setTimeout(() => {
        if (!track.clientWidth) return;
        const idx = Math.round(track.scrollLeft / track.clientWidth);
        if (idx !== state.heroIndex && idx >= 0 && idx < heroItems.length) {
          state.heroIndex = idx;
          updateHeroDots();
        }
      }, 60);
    },
    { passive: true }
  );

  // Pause auto-slide while user is touching or hovering the carousel
  track.addEventListener('touchstart', () => (heroPaused = true), { passive: true });
  track.addEventListener('touchend', () => setTimeout(() => (heroPaused = false), 3000), { passive: true });
  track.addEventListener('mouseenter', () => (heroPaused = true));

  heroCardWrap.querySelectorAll('.hero-card').forEach((card, i) => {
    card.addEventListener('click', () => {
      if (Math.abs(draggedDistance) > 10) {
        draggedDistance = 0;
        return;
      }
      openDetail(heroItems[i]);
    });
  });

  heroDotsEl.querySelectorAll('.hero-dot').forEach((btn) => {
    btn.addEventListener('click', () => goToHeroSlide(Number(btn.dataset.dot)));
  });

  if (state.heroIndex > 0) {
    track.scrollTo({ left: state.heroIndex * track.clientWidth, behavior: 'auto' });
  }
}

// ==================== TRENDING / LATEST LIST ====================
function renderFeed() {
  const list = state.bookmarksOnly ? state.bookmarks : state.articles;
  const hasFilter = Boolean(state.selectedCategoryId || state.selectedSourceId || state.breakingOnly || state.search || state.bookmarksOnly);
  resetFilterBtn.style.display = hasFilter ? 'inline-block' : 'none';

  if (state.bookmarksOnly) listHeadingEl.textContent = 'My Bookmarks';
  else if (state.breakingOnly) listHeadingEl.textContent = 'Breaking News';
  else if (state.search) listHeadingEl.textContent = `Results for "${state.search}"`;
  else listHeadingEl.textContent = 'Trending';

  renderHero();

  if (!list.length) {
    feedEl.innerHTML = `<div class="empty-state">${
      state.bookmarksOnly ? 'No saved bookmarks yet. Tap the bookmark icon on any story!' : 'No articles found.'
    }</div>`;
    return;
  }

  // Skip first hero item in list when showing full default feed so there's no duplicate right below hero
  const displayList = !state.bookmarksOnly && !state.search && list.length > 1 ? list.slice(1) : list;

  feedEl.innerHTML = displayList
    .map((a) => {
      const saved = isBookmarked(a.id);
      const imgSrc = getArticleImage(a);
      const fallbackSrc = pickFallbackImage(a);
      const thumb = imgSrc
        ? `<img src="${esc(imgSrc)}" alt="" loading="lazy" onerror="if(this.dataset.fbimg && !this.dataset.tried){this.dataset.tried='1';this.src=this.dataset.fbimg;}else{this.parentElement.innerHTML=this.dataset.fb;}" data-fbimg="${esc(fallbackSrc || '')}" data-fb="${esc(buildFallbackCover(a))}" />`
        : buildFallbackCover(a);

      return `
        <article class="news-row" data-id="${a.id}">
          <div class="news-row-thumb">${thumb}</div>
          <div class="news-row-body">
            <div class="news-row-top">
              <div class="news-row-meta">
                ${a.is_breaking ? '<span class="breaking-tag">Breaking</span>' : ''}
                ${esc(a.source_name)}${a.category_label ? ` &bull; ${esc(a.category_label)}` : ''}
              </div>
              <button class="bookmark-btn ${saved ? 'saved' : ''}" data-bm="${a.id}" aria-label="Bookmark">
                <svg viewBox="0 0 24 24"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
              </button>
            </div>
            <h3 class="news-row-title">${esc(a.title)}</h3>
            <div class="news-row-time">${timeAgo(a.published_at)}</div>
          </div>
        </article>
      `;
    })
    .join('');

  feedEl.querySelectorAll('.news-row').forEach((row) => {
    const art = list.find((x) => String(x.id) === row.dataset.id);
    if (!art) return;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.bookmark-btn')) return;
      openDetail(art);
    });
    const bmBtn = row.querySelector('.bookmark-btn');
    bmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBookmark(art);
    });
  });
}

// ==================== DETAIL NEWS SHEET ====================
function updateDetailBookmarkIcon(articleId) {
  const saved = isBookmarked(articleId);
  detailBookmarkBtn.style.color = saved ? 'var(--ink)' : 'var(--muted)';
  detailBookmarkBtn.querySelector('svg').style.fill = saved ? 'currentColor' : 'none';
}

function openDetail(article) {
  state.activeDetailArticle = article;
  detailDate.textContent = formatEditorialDate(new Date(article.published_at));
  updateDetailBookmarkIcon(article.id);

  const initials = (article.source_name || 'TP')
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const detailImgSrc = getArticleImage(article);
  const detailFbSrc = pickFallbackImage(article);
  const detailHero = detailImgSrc
    ? `<div class="detail-image-wrap"><img class="detail-image" src="${esc(detailImgSrc)}" alt="" onerror="if(this.dataset.fbimg && !this.dataset.tried){this.dataset.tried='1';this.src=this.dataset.fbimg;}else{this.parentElement.innerHTML=this.dataset.fb;}" data-fbimg="${esc(detailFbSrc || '')}" data-fb="${esc(buildFallbackCover(article))}" /></div>`
    : `<div class="detail-image-wrap">${buildFallbackCover(article)}</div>`;

  detailBody.innerHTML = `
    ${detailHero}
    <div class="detail-headline-box">${esc(article.title)}</div>
    <div class="detail-byline">
      <div class="detail-source-wrap">
        <div class="source-avatar">${esc(initials)}</div>
        <div>
          <div style="font-weight:700; font-size:0.88rem;">${esc(article.source_name)}</div>
          <div style="font-size:0.74rem; color:var(--muted);">Updated ${timeAgo(article.published_at)}</div>
        </div>
      </div>
      <button id="shareDetailBtn" class="icon-circle" aria-label="Share">
        <svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
      </button>
    </div>
    <p class="detail-summary">${esc(article.summary)}</p>
    <a class="editorial-btn" href="${esc(article.original_url)}" target="_blank" rel="noopener noreferrer">
      Read Full Original Article &rarr;
    </a>
  `;

  document.getElementById('shareDetailBtn').addEventListener('click', async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: article.title, text: article.summary, url: article.original_url });
      } catch {}
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(article.original_url);
      showToast('Article link copied!');
    }
  });

  detailBackdrop.classList.add('open');
}

// ==================== API LOADING ====================
async function loadArticles(append = false) {
  if (state.bookmarksOnly) {
    loadMoreBtn.style.display = 'none';
    renderFeed();
    return;
  }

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

  state.articles = append ? [...state.articles, ...list] : list;
  state.offset = state.articles.length;
  loadMoreBtn.style.display = list.length >= state.limit ? 'inline-flex' : 'none';
  renderFeed();

  // If opened from a push notification (`/?article=123`), open that story automatically!
  const urlArticleId = new URLSearchParams(location.search).get('article');
  if (urlArticleId && !append && !state.activeDetailArticle) {
    const match = state.articles.find((a) => String(a.id) === String(urlArticleId));
    if (match) openDetail(match);
  }
}

function renderMenuChannels() {
  channelsGrid.innerHTML =
    `<button class="channel-tile ${!state.selectedCategoryId && !state.breakingOnly ? 'active' : ''}" data-cat="">All</button>` +
    state.categories
      .map(
        (c) =>
          `<button class="channel-tile ${String(state.selectedCategoryId) === String(c.id) ? 'active' : ''}" data-cat="${c.id}">${esc(c.label)}</button>`
      )
      .join('');

  channelsGrid.querySelectorAll('.channel-tile').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCategoryId = btn.dataset.cat || '';
      state.breakingOnly = false;
      state.bookmarksOnly = false;
      syncRibbonActive();
      renderMenuChannels();
      menuBackdrop.classList.remove('open');
      loadArticles(false);
    });
  });

  sourcesGrid.innerHTML =
    `<button class="channel-tile ${!state.selectedSourceId ? 'active' : ''}" data-src="">All</button>` +
    state.sources
      .map(
        (s) =>
          `<button class="channel-tile ${String(state.selectedSourceId) === String(s.id) ? 'active' : ''}" data-src="${s.id}">${esc(s.name)}</button>`
      )
      .join('');

  sourcesGrid.querySelectorAll('.channel-tile').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSourceId = btn.dataset.src || '';
      state.bookmarksOnly = false;
      renderMenuChannels();
      menuBackdrop.classList.remove('open');
      loadArticles(false);
    });
  });
}

function syncRibbonActive() {
  ribbonEl.querySelectorAll('.cat-tab').forEach((t) => {
    const isBreak = t.dataset.breaking === '1';
    const isActive =
      (isBreak && state.breakingOnly) ||
      (!isBreak && !state.breakingOnly && String(t.dataset.category || '') === String(state.selectedCategoryId || ''));
    t.classList.toggle('active', isActive);
  });
}

function setBottomNavActive(navName) {
  document.querySelectorAll('.bnav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === navName);
  });
}

async function initData() {
  document.getElementById('todayDate').textContent = formatEditorialDate(new Date());
  applyTheme(document.documentElement.getAttribute('data-theme') || 'light');

  const [cfgRes, catRes, srcRes] = await Promise.all([
    fetch('/api/config'),
    fetch('/api/categories'),
    fetch('/api/sources'),
  ]);
  state.config = await cfgRes.json();
  const catData = await catRes.json();
  const srcData = await srcRes.json();

  // Support fallback images placed in either `/img/` or root `public/`
  try {
    let imgRes = await fetch('/img/images.json');
    let fromRoot = false;
    if (!imgRes.ok) {
      imgRes = await fetch('/images.json');
      fromRoot = true;
    }
    if (imgRes.ok) {
      const imgs = await imgRes.json();
      if (Array.isArray(imgs)) {
        const normalized = fromRoot ? imgs.map((p) => p.replace(/^\/img\//, '/')) : imgs;
        state.fallbackImages = shuffleArray(normalized);
      }
    }
  } catch {}

  if (state.config.appName) {
    document.title = `Today's News — ${state.config.appName}`;
  }

  state.categories = catData.categories || [];
  state.sources = srcData.sources || [];

  // Populate black category ribbon from DB
  ribbonEl.insertAdjacentHTML(
    'beforeend',
    state.categories.map((c) => `<button class="cat-tab" data-category="${c.id}">${esc(c.label)}</button>`).join('')
  );

  // Populate push alert category checkboxes
  alertCatList.innerHTML = state.categories
    .map(
      (c) => `
      <label class="cat-check-item">
        <input type="checkbox" value="${c.id}" />
        <span>${esc(c.label)}</span>
      </label>`
    )
    .join('');

  renderMenuChannels();
  await loadArticles(false);
}

// ==================== LIVE STREAM / POLLING ====================
function connectLiveStream() {
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isLocal) {
    setInterval(() => {
      if (!document.hidden && !state.search && !state.bookmarksOnly) {
        loadArticles(false).catch(() => {});
      }
    }, 60000);
    return;
  }

  const evtSource = new EventSource('/api/stream');
  evtSource.addEventListener('new_article', (e) => {
    try {
      const article = JSON.parse(e.data);
      if (!state.articles.some((a) => a.id === article.id)) {
        state.articles.unshift(article);
        renderFeed();
      }
      showToast(`${article.is_breaking ? 'BREAKING: ' : 'New: '}${article.title}`);
    } catch {}
  });
  evtSource.addEventListener('refresh_feed', () => loadArticles(false));
}

// ==================== WEB PUSH ====================
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function updatePushUI(active) {
  state.pushSubscribed = active;
  bellActiveDot.classList.toggle('on', active);
  document.getElementById('menuAlertStatus').textContent = active ? 'Active' : 'Off';
  document.getElementById('disableAlertsBtn').style.display = active ? 'inline-flex' : 'none';
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.register('/sw.js');
  if ('PushManager' in window) {
    const existing = await reg.pushManager.getSubscription();
    updatePushUI(Boolean(existing));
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
      updatePushUI(true);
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
  updatePushUI(false);
  alertModal.classList.remove('open');
  showToast('Push alerts turned off.');
}

// ==================== EVENT LISTENERS ====================
document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);
document.getElementById('menuThemeBtn').addEventListener('click', toggleTheme);

document.getElementById('searchToggleBtn').addEventListener('click', () => {
  searchDrawer.classList.toggle('open');
  if (searchDrawer.classList.contains('open')) searchInputEl.focus();
});

document.getElementById('clearSearchBtn').addEventListener('click', () => {
  searchInputEl.value = '';
  state.search = '';
  searchDrawer.classList.remove('open');
  loadArticles(false);
});

let searchTimer;
searchInputEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = searchInputEl.value.trim();
    state.bookmarksOnly = false;
    loadArticles(false);
  }, 300);
});

ribbonEl.addEventListener('click', (e) => {
  const tab = e.target.closest('.cat-tab');
  if (!tab) return;
  state.bookmarksOnly = false;
  if (tab.dataset.breaking === '1') {
    state.breakingOnly = true;
    state.selectedCategoryId = '';
    setBottomNavActive('breaking');
  } else {
    state.breakingOnly = false;
    state.selectedCategoryId = tab.dataset.category || '';
    setBottomNavActive('home');
  }
  syncRibbonActive();
  renderMenuChannels();
  loadArticles(false);
});

resetFilterBtn.addEventListener('click', () => {
  state.selectedCategoryId = '';
  state.selectedSourceId = '';
  state.breakingOnly = false;
  state.bookmarksOnly = false;
  state.search = '';
  searchInputEl.value = '';
  setBottomNavActive('home');
  syncRibbonActive();
  renderMenuChannels();
  loadArticles(false);
});

document.querySelectorAll('.bnav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nav = btn.dataset.nav;
    if (nav === 'alerts') {
      alertModal.classList.add('open');
      return;
    }
    setBottomNavActive(nav);
    if (nav === 'home') {
      state.breakingOnly = false;
      state.bookmarksOnly = false;
      syncRibbonActive();
      loadArticles(false);
    } else if (nav === 'breaking') {
      state.breakingOnly = true;
      state.bookmarksOnly = false;
      state.selectedCategoryId = '';
      syncRibbonActive();
      loadArticles(false);
    } else if (nav === 'bookmarks') {
      state.bookmarksOnly = true;
      loadArticles(false);
    }
  });
});

// Menu drawer
document.getElementById('menuBtn').addEventListener('click', () => menuBackdrop.classList.add('open'));
document.getElementById('closeMenuBtn').addEventListener('click', () => menuBackdrop.classList.remove('open'));
document.getElementById('menuBookmarksBtn').addEventListener('click', () => {
  menuBackdrop.classList.remove('open');
  state.bookmarksOnly = true;
  setBottomNavActive('bookmarks');
  loadArticles(false);
});
document.getElementById('menuAlertsBtn').addEventListener('click', () => {
  menuBackdrop.classList.remove('open');
  alertModal.classList.add('open');
});

// Detail sheet
document.getElementById('closeDetailBtn').addEventListener('click', () => {
  detailBackdrop.classList.remove('open');
  state.activeDetailArticle = null;
});
detailBookmarkBtn.addEventListener('click', () => {
  if (state.activeDetailArticle) toggleBookmark(state.activeDetailArticle);
});

// Push modal
document.getElementById('closeAlertModal').addEventListener('click', () => alertModal.classList.remove('open'));
document.getElementById('saveAlertsBtn').addEventListener('click', subscribePush);
document.getElementById('disableAlertsBtn').addEventListener('click', unsubscribePush);

loadMoreBtn.addEventListener('click', () => loadArticles(true));

// Auto-advance hero carousel smoothly every 5.5 seconds (pauses on touch/hover)
setInterval(() => {
  if (!document.hidden && !heroPaused && !state.bookmarksOnly && !state.search && state.articles.length > 1) {
    goToHeroSlide(state.heroIndex + 1);
  }
}, 5500);

// Boot
initData().then(() => {
  connectLiveStream();
  registerServiceWorker().catch(() => {});
});
