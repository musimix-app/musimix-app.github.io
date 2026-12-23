// MusiMix — service worker : l'appli fonctionne hors ligne une fois ouverte.
// Les morceaux sont stockés dans l'appareil (IndexedDB), pas dans ce cache.
const VERSION = 'musimix-5.38.0';
const SHELL = [
  './',
  'assets/fonts/Atkinson.ttf',
  'assets/fonts/Fraunces.ttf',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/app-192.png',
  'assets/icons/app-512.png',
  'assets/icons/app-maskable-192.png',
  'assets/icons/app-maskable-512.png',
  'css/app.css',
  'data/guitar.json',
  'index.html',
  'js/db.js',
  'js/diagrams.js',
  'js/engine.js',
  'js/chordlive.js',
  'js/version.js',
  'js/main.js',
  'js/wakelock.js',
  'js/swupdate.js',
  'js/live.js',
  'js/vendor/qrcode/qr.js',
  'js/midi.js',
  'js/synth.js',
  'js/wav.js',
  'js/zoom.js',
  'js/audio-core.js',
  'js/pitch-worklet.js',
  'js/print.js',
  'js/render.js',
  'js/sheet.js',
  'js/songs.js',
  'js/studio.js',
  'js/sync.js',
  'js/collab.js',
  'js/levels.js',
  'js/tuner.js',
  'js/capo.js',
  'js/midi-input.js',
  'js/surface.js',
  'js/diag.js',
  'js/score.js',
  'js/asciitab.js',
  'js/tabsync.js',
  'js/take.js',
  'js/mixdown.js',
  'js/fx.js', 'js/fx-worklet.js', 'js/fx-auto.js', 'js/views/fx-panel.js', 'js/monitor.js', 'js/omni/engine.js', 'js/omni/view.js', 'js/omni/om84.js',
  'js/opus.js',
  'js/impro.js',
  'js/analyze.js',
  'js/prepare.js',
  'js/lyricsync.js',
  'js/native-midi.js',
  'js/native-audio.js',
  'js/folders.js',
  'js/access.js', 'js/install.js', 'js/apple-audio.js', 'js/midi-take.js', 'js/lib-folders.js', 'js/help.js',
  'js/melody.js', 'js/learn.js', 'js/parts.js', 'js/tabs.js', 'js/tabs-convert.js', 'js/tabs-player.js', 'js/views/tabs.js', 'js/tab-edit.js', 'js/views/tab-edit.js', 'js/drums.js', 'js/views/drums.js', 'js/concert.js', 'js/accomp.js', 'js/views/journal.js',
  'js/ctc-core.js',
  'js/workers/ctc-worker.js',
  'js/separate.js',
  'js/vendor/unblend/audio-processor.js',
  'js/vendor/unblend/constants.js',
  'js/vendor/unblend/index.js',
  'js/vendor/unblend/istft-client.js',
  'js/vendor/unblend/model-artifacts.js',
  'js/vendor/unblend/model-fetch.js',
  'js/vendor/unblend/model-metadata.js',
  'js/vendor/unblend/onnx-client.js',
  'js/vendor/unblend/overlap-accumulator.js',
  'js/vendor/unblend/pipeline.js',
  'js/vendor/unblend/separator.js',
  'js/vendor/unblend/stft-client.js',
  'js/vendor/unblend/vendor/fft.js',
  'js/vendor/unblend/webgpu-checks.js',
  'js/vendor/unblend/workers/istft-worker.js',
  'js/vendor/unblend/workers/onnx-worker.js',
  'js/vendor/unblend/workers/stft-worker.js',
  'js/theory.js',
  'js/ui.js',
  'js/views/editor.js',
  'js/views/library.js',
  'js/views/home.js',
  'js/views/looper.js',
  'js/looper/engine.js',
  'js/looper/analysis.js',
  'js/looper/capture.js',
  'js/views/player.js',
  'js/views/compose.js',
  'js/compose.js',
  'js/autofill.js',
  'js/chordlisten.js',
  'js/autoalign.js',
  'js/views/chord-edit.js',
  'js/views/shared.js',
  'js/views/chat.js',
  'js/chat.js',
  'js/zip.js',
  'manifest.webmanifest',
  'piano.html',
  'guide-r20.html',
  'js/piano-page.js',
  'js/keys/drills.js',
  'js/keys/lessons.js',
  'js/keys/model.js',
  'js/keys/mylib.js',
  'js/keys/practice.js',
  'js/keys/roll.js',
  'js/keys/school.js',
  'js/keys/stats.js',
  'js/keys/score-clair-de-lune.js',
  'js/keys/scores.js',
  'js/keys/staff.js',
  'js/keys/fingering.js',
  'js/keys/recorder.js',
  'js/keys/audioin.js',
  'js/keys/audionotes.js',
  'js/keys/sounds.js',
  'js/keys/synth.js',
  'js/keys/synthesia.js',
  'js/keys/view.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'alphatab' && k !== 'sounds').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // lecteur de partitions alphaTab (CDN) : gardé après le premier usage, pour marcher hors ligne
  if (url.hostname === 'gleitz.github.io' && url.pathname.includes('/midi-js-soundfonts/')) {
    e.respondWith(caches.open('sounds').then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  // banque de sons MusiMix (piano à queue, guitares…) : gardée une fois téléchargée, même après une mise à jour
  if (url.origin === location.origin && url.pathname.includes('/assets/sounds/')) {
    e.respondWith(caches.open('sounds').then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/@coderline/alphatab@')) {
    e.respondWith(caches.open('alphatab').then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.origin !== location.origin) return;                 // Studio, LRCLIB : jamais en cache
  if (url.pathname.includes('/assets/models/')) return;       // modèle d'écoute : gardé par le calcul lui-même (cache « musimix-models »)
  if (/\.(mp3|wav|flac|m4a|ogg)$/i.test(url.pathname) && !url.pathname.includes('/assets/sounds/')) return; // audio de démo : réseau
  if (url.pathname.includes('/api/') || url.pathname.endsWith('/bridge')) return;
  // réseau d'abord (mises à jour immédiates), cache si hors ligne
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())))
  );
});
