// Only cache the application shell. Solid resources, OAuth redirects and graph data bypass this worker.
const files = ['./','./index.html','./style.css','./app.js','./app.webmanifest','./icon-192.png','./icon-512.png',
  './lib/graph.js','./lib/imports.js','./lib/storage.js','./lib/publisher.js','./lib/rdf.js','./lib/android.js',
  './vendor/n3.js','./vendor/solid-auth.js','./examples/people.vcf','./examples/workshops.ics','./examples/follow-up.eml'];
const scope = self.registration.scope;
const allowed = new Set(files.map(path => new URL(path,scope).href));
const prefix = 'personal-graph-shell:'+scope+':', cacheName = prefix+'v2';
self.addEventListener('install',event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([...allowed]))));
self.addEventListener('activate',event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(prefix) && name!==cacheName) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event => {
  if(event.request.method !== 'GET' || !allowed.has(event.request.url)) return;
  event.respondWith(caches.open(cacheName).then(async cache => await cache.match(event.request) || fetch(event.request)));
});
