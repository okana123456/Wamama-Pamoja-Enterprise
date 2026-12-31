/* Network only. Never store pages, API responses, customer data or documents. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Supabase requests (including writes and document downloads) go directly to it.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // This file is public, versioned code. Let the normal HTTP cache reuse it;
  // page/configuration requests below still check the network on every open.
  if (url.pathname === '/vendor/supabase-2.119.0.js') return;
  event.respondWith(fetch(event.request, { cache: 'no-store' }));
});
