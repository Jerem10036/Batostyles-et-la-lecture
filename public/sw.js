'use strict';
/*
 * Service worker des Batostyles et la lecture (version installable).
 *
 * Prudence avant tout :
 * - L'API (/api/...) n'est JAMAIS mise en cache : comptes, points,
 *   collections, classement et validations viennent toujours du réseau.
 * - Les pages et les fichiers du site (index, app.js, style.css) sont
 *   demandés au réseau d'abord, pour que les mises à jour arrivent tout
 *   de suite ; le cache ne sert que de secours hors connexion.
 * - Seules les images (cartes et icônes) sont servies depuis le cache
 *   pour aller vite, avec mise à jour en arrière-plan : si une carte est
 *   remplacée, la nouvelle image remplace l'ancienne au chargement suivant.
 */

const CACHE_NAME = 'batostyles-lecture-v1';
const PRECACHE = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isImageRequest(url, request) {
  return request.destination === 'image'
    || url.pathname.startsWith('/cards/')
    || /\.(png|jpe?g|svg|ico|webp)$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Données du jeu : réseau uniquement, jamais de cache.
  if (url.pathname.startsWith('/api/')) return;

  if (isImageRequest(url, request)) {
    // Images : cache d'abord, rafraîchi en arrière-plan.
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => null);
        return cached || (await network) || Response.error();
      })
    );
    return;
  }

  // Pages et fichiers du site : réseau d'abord, cache en secours.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const home = await caches.match('/index.html');
          if (home) return home;
        }
        return Response.error();
      })
  );
});
