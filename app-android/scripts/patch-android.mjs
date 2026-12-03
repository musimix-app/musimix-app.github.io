// Ajustements du projet Android généré par Capacitor : autorisations (micro, USB, MIDI),
// icône MusiMix, numéro de version. Lancé par la fabrication automatique (GitHub Actions).
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'android');
const site = path.resolve(process.argv[3] || '..');
const run = process.env.GITHUB_RUN_NUMBER || '1';

// ── autorisations
const mf = path.join(root, 'app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(mf, 'utf8');
const perms = [
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.WAKE_LOCK',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.POST_NOTIFICATIONS',
];
const feats = ['android.hardware.usb.host', 'android.software.midi', 'android.hardware.microphone'];
let add = '';
for (const p of perms) if (!m.includes(`"${p}"`)) add += `    <uses-permission android:name="${p}" />\n`;
for (const f of feats) if (!m.includes(`"${f}"`)) add += `    <uses-feature android:name="${f}" android:required="false" />\n`;
m = m.replace('<application', add + '\n    <application');
// écran : la tablette garde l'orientation choisie ; clavier sans redimensionnement brutal
m = m.replace('android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"');
fs.writeFileSync(mf, m);

// ── icône
const res = path.join(root, 'app/src/main/res');
const icon = path.join(site, 'assets/icons/app-512.png');
const fg = path.join(path.dirname(new URL(import.meta.url).pathname), '../icon-foreground.png'); // logo réduit : il tient dans le cercle d'Android
for (const d of fs.readdirSync(res).filter((x) => x.startsWith('mipmap-') && !x.includes('anydpi'))) {
  for (const n of ['ic_launcher.png', 'ic_launcher_round.png']) fs.copyFileSync(icon, path.join(res, d, n));
  fs.copyFileSync(fg, path.join(res, d, 'ic_launcher_foreground.png'));
}
const bg = path.join(res, 'values/ic_launcher_background.xml');
if (fs.existsSync(bg)) fs.writeFileSync(bg, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#F9F3ED</color>\n</resources>\n');

// ── code Android de MusiMix (MIDI…) : copié dans le projet
const javaDir = path.join(root, 'app/src/main/java/io/github/musimixapp');
fs.mkdirSync(javaDir, { recursive: true });
for (const f of fs.readdirSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../native'))) {
  if (f.endsWith('.java')) fs.copyFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../native', f), path.join(javaDir, f));
}

// ── version : chaque fabrication a un numéro plus grand (les mises à jour s'installent par-dessus)
const bgf = path.join(root, 'app/build.gradle');
let g = fs.readFileSync(bgf, 'utf8');
g = g.replace(/versionCode \d+/, `versionCode ${run}`).replace(/versionName "[^"]*"/, `versionName "1.0.${run}"`);
fs.writeFileSync(bgf, g);
console.log('Projet Android ajusté : version 1.0.' + run);
