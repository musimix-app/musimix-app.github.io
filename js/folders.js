// MusiMix — dossier « Mes enregistrements » sur l'ordinateur (comme dans ApiKiné) :
// choisi une fois dans les Réglages, les prises y sont ensuite copiées toutes seules (un dossier par morceau,
// des noms lisibles), y compris celles faites sur la tablette et arrivées par la synchro.
// Possible dans Chrome / Edge sur ordinateur (API « File System Access ») ; le choix est propre à cet appareil.

import { db } from './db.js';

// sur ordinateur seulement : l'appli Android et Chrome Android n'ont pas de vrai choix de dossier
export const supported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window && !window.Capacitor?.isNativePlatform?.() && !/Android|iPhone|iPad/i.test(navigator.userAgent);
const KEY = 'takesDir', DONE = 'takesExported';

export async function takesDir() { if (!supported()) return null; try { return (await db.get(KEY)) || null; } catch { return null; } }

/** Sélecteur de dossier (à appeler depuis un clic). */
export async function chooseTakesDir() {
  const cur = await takesDir();
  const h = await window.showDirectoryPicker({ id: 'musimix-prises', mode: 'readwrite', startIn: cur || 'music' });
  await db.set(KEY, h);
  return h;
}

export async function forgetTakesDir() { await db.set(KEY, null); }

/** Droit d'écrire : sans clic, seulement s'il est déjà accordé ; avec request, le demande (depuis un clic). */
export async function allowed({ request = false } = {}) {
  const h = await takesDir();
  if (!h) return null;
  try {
    const o = { mode: 'readwrite' };
    if ((await h.queryPermission(o)) === 'granted') return h;
    if (request && (await h.requestPermission(o)) === 'granted') return h;
  } catch { /* */ }
  return null;
}

const safe = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Sans titre';
const stamp = (t) => { if (!t) return ''; const d = new Date(t), p = (x) => String(x).padStart(2, '0'); return ` ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}`; };

/** Prises pas encore copiées sur cet ordinateur (et présentes ici). */
export async function pendingTakes() {
  const done = (await db.get(DONE, {})) || {};
  const out = [];
  for (const s of await db.allSongs()) for (const st of s.stems || []) if (st.kind === 'take' && st.blobId && !done[st.blobId]) out.push({ s, st });
  return out;
}

let busy = null;
/** Copie les nouvelles prises dans le dossier choisi. Rend { n, need } (need : il faut autoriser l'accès d'un clic). */
export function exportTakes({ request = false } = {}) {
  if (busy) return busy;
  busy = (async () => {
    if (!(await takesDir())) return { n: 0, none: true };
    const todo = await pendingTakes();
    if (!todo.length) return { n: 0 };
    const dir = await allowed({ request });
    if (!dir) return { n: 0, need: todo.length };
    const done = (await db.get(DONE, {})) || {};
    let n = 0;
    for (const { s, st } of todo) {
      const blob = await db.getBlob(st.blobId);
      if (!blob) continue; // pas encore reçue par la synchro
      const sub = await dir.getDirectoryHandle(safe(`${s.title || 'Sans titre'}${s.artist ? ' – ' + s.artist : ''}`), { create: true });
      const ext = /wav/i.test(st.mime || blob.type) ? 'wav' : /ogg|opus/i.test(st.mime || blob.type) ? 'ogg' : 'audio';
      const name = `${safe(st.label || 'Prise')}${stamp(st.take?.at)}.${ext}`;
      const fh = await sub.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
      done[st.blobId] = `${sub.name}/${name}`;
      await db.set(DONE, done);
      n++;
    }
    return { n };
  })().finally(() => { busy = null; });
  return busy;
}
