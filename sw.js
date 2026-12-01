/* Unrequited · 恋恋不忘 —— Service Worker
 *
 * 策略：
 *   install   一次性把 PRECACHE 全量塞进缓存。清单是写死的显式列表，不做运行时通配：
 *             这里漏一个文件不是 404，是整页白屏（12 条路由全是按需 import()）。
 *             所以 addAll 失败不吞异常 —— 让注册失败可观测。
 *   activate  删掉 unrequited-shell- 前缀下所有非当前缓存。
 *   fetch     导航请求 → 回落 ./index.html（哈希路由，所有页面共用这一个文档）；
 *             同源 GET → cache-first，未命中走网络并回填缓存；
 *             跨域（占卜 AI / 音乐搜索 / 网易云 / GitHub API）一律放行，不碰缓存。
 *
 * 刻意不做 skipWaiting() / clients.claim()：正在聊天、正在等回讯的人不该被换掉资源，
 * 新版本交给下一次冷启动。所以发布新版本要「改缓存名 → 部署 → 冷启动两次」。
 *
 * 清单由 tools/check-precache.js 校验（node tools/check-precache.js）。
 */
const CACHE = 'unrequited-shell-v23-20261201';

const PRECACHE = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png',
  './icons/icon.svg',
  './css/global.css',
  './css/themes.css',
  './css/components.css',
  './css/sticker.css',
  './css/animations.css',
  './css/music-player.css',
  './css/skins/gloomy-rain.css',
  './js/vendor/dexie.mjs',
  './js/main.js',
  './js/router.js',
  './js/db.js',
  './js/themeManager.js',
  './js/utils.js',
  './js/cardEngine.js',
  './js/components/MusicPlayer.js',
  './js/components/MusicPlaylistPage.js',
  './js/lib/keepAlive.js',
  './js/lib/sound.js',
  './js/lib/callManager.js',
  './js/lib/scheduler.js',
  './js/lib/groupChat.js',
  './js/lib/gifts.js',
  './js/lib/musicBarRenderer.js',
  './js/lib/shufflingRenderer.js',
  './js/lib/githubBackup.js',
  './js/lib/missManager.js',
  './js/lib/stickerData.js',
  './js/lib/stickers.js',
  './js/pages/launch.js',
  './js/pages/home.js',
  './js/pages/cards.js',
  './js/pages/chat.js',
  './js/pages/groupNew.js',
  './js/pages/characters.js',
  './js/pages/decks.js',
  './js/pages/moment.js',
  './js/pages/settings/index.js',
  './js/pages/divination/index.js',
  './js/pages/drift.js',
  './js/pages/tutorial.js',
  './data/healingQuotes.json',
  './data/tarot.json',
  './data/lenormand.json',
  './data/astroDice.json',
  './data/spreads.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('unrequited-shell-') && key !== CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 跨域直接放行：这些是「必然要靠网络」的功能，缓存它们只会制造假成功
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => cached || fetch(request))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch((error) => {
            console.warn('[sw] 回填缓存失败：', request.url, error);
          });
        }
        return response;
      });
    })
  );
});
