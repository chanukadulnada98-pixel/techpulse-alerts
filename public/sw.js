// Service Worker for TechPulse PWA & Instant Web Push Alerts
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {
    title: 'TechPulse Alert',
    body: 'New tech news update available.',
    url: '/',
    isBreaking: false,
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    // Monochrome white badge for the Android status bar
    badge: '/badge-96.png',
    // Only show a right-side thumbnail when the article has a real news photo (avoids duplicate app icon)
    icon: data.image || undefined,
    // Expanded big-picture preview on Android
    image: data.image || undefined,
    tag: data.articleId ? `article-${data.articleId}` : 'techpulse-alert',
    renotify: true,
    requireInteraction: Boolean(data.isBreaking),
    actions: [{ action: 'open', title: 'Read Full News' }],
    data: {
      url: data.url || '/',
      originalUrl: data.originalUrl || null,
    },
  };

  event.waitUntil(self.registration.showNotification(data.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
