// MusiMix — iPhone, iPad et Safari : ils ne lisent pas (avant iOS 18.4) ou lisent mal les pistes Ogg Opus.
// On les décode donc avec libopus (vendor/opus) et on les donne au lecteur en WAV, exactes à l'échantillon près.
// Le WAV est gardé sur l'appareil pour les derniers morceaux ouverts (les pistes d'origine ne changent pas).

import { db } from './db.js';

const KEY = 'wavCache', KEEP = 2;

/** Moteur d'Apple ? (Safari, et tous les navigateurs de l'iPhone et de l'iPad) */
export function appleEngine(ua = navigator.userAgent, touch = navigator.maxTouchPoints || 0) {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1) || (/Safari\//.test(ua) && !/Chrom(e|ium)\/|Android|Edg/.test(ua));
}

async function isOgg(blob) { const b = new Uint8Array(await blob.slice(0, 4).arrayBuffer()); return b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53; }

let lib = null;
function decoderLib() {
  return (lib ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = new URL('./vendor/opus/ogg-opus-decoder.min.js', import.meta.url).href;
    s.onload = () => res(window['ogg-opus-decoder']); s.onerror = () => { lib = null; rej(new Error('Décodeur audio non chargé : vérifie la connexion (première fois seulement).')); };
    document.head.append(s);
  }));
}

/** Ogg Opus → WAV 16 bits, 48 kHz ; par morceaux, pour ménager la mémoire du téléphone. */
export async function oggToWav(blob) {
  const { OggOpusDecoderWebWorker: D } = await decoderLib(), dec = new D(), parts = [], STEP = 1 << 18; let n = 0, ch = 2;
  try {
    await dec.ready;
    const push = (r) => {
      if (!r?.samplesDecoded) return; const C = r.channelData; if (!n) ch = Math.min(2, C.length);
      const out = new Int16Array(r.samplesDecoded * ch);
      for (let c = 0; c < ch; c++) { const x = C[c]; for (let i = 0, k = c; i < r.samplesDecoded; i++, k += ch) { const v = x[i]; out[k] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767); } }
      parts.push(new Blob([out])); n += r.samplesDecoded;
    };
    for (let o = 0; o < blob.size; o += STEP) push(await dec.decode(new Uint8Array(await blob.slice(o, o + STEP).arrayBuffer())));
    push(await dec.flush());
  } finally { try { await dec.free(); } catch { /* */ } }
  if (!n) throw new Error('Piste audio illisible');
  const h = new DataView(new ArrayBuffer(44)), t = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0))), len = n * ch * 2;
  t(0, 'RIFF'); h.setUint32(4, 36 + len, true); t(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, ch, true);
  h.setUint32(24, 48000, true); h.setUint32(28, 48000 * ch * 2, true); h.setUint16(32, ch * 2, true); h.setUint16(34, 16, true); t(36, 'data'); h.setUint32(40, len, true);
  return new Blob([h.buffer, ...parts], { type: 'audio/wav' });
}

let one = null, line = Promise.resolve();
/** Petit son Ogg Opus → AudioBuffer, sans l'aide du navigateur (un seul décodeur, chacun son tour). */
export function oggBuffer(ctx, bytes) {
  const job = line.then(async () => {
    if (!one) { const { OggOpusDecoder } = await decoderLib(); one = new OggOpusDecoder(); }
    await one.ready; const r = await one.decodeFile(new Uint8Array(bytes)); await one.reset();
    if (!r.samplesDecoded) throw new Error('Son illisible');
    const n = Math.min(2, r.channelData.length), b = ctx.createBuffer(n, r.samplesDecoded, 48000); for (let c = 0; c < n; c++) b.getChannelData(c).set(r.channelData[c].subarray(0, r.samplesDecoded)); return b;
  });
  line = job.catch(() => {}); return job;
}

/**
 * Pistes prêtes à lire sur cet appareil : [{ blob, … }] → mêmes pistes, Ogg remplacé par du WAV si besoin.
 * onStep(fait, total) : avancement. keys : identifiants des fichiers d'origine, pour les garder d'une fois sur l'autre.
 */
export async function playable(songId, stems, onStep = () => {}, { force = false } = {}) {
  if (!force && !appleEngine()) return stems;
  const todo = []; for (const st of stems) if (st.blob && await isOgg(st.blob).catch(() => false)) todo.push(st);
  if (!todo.length) return stems;
  // place : seulement les derniers morceaux ouverts
  let list = (await db.get(KEY, [])) || []; const mine = `wav-${songId}`, old = list.filter((x) => x.id !== songId);
  for (const x of old.splice(KEEP - 1)) for (const k of x.keys) await db.deleteBlob(k).catch(() => {});
  const keys = [], out = new Map(); let done = 0, shown = false;
  for (const st of todo) {
    const k = `${mine}-${st.blobId || st.id}`; let w = await db.getBlob(k).catch(() => null);
    if (!w) {
      if (!shown) { shown = true; onStep(done, todo.length); }
      try { w = await oggToWav(st.blob); } catch (e) { console.warn('[iPhone] piste', st.label, e); w = null; }
      // relu depuis le stockage : le téléphone n'a pas à garder tout le son en mémoire
      if (w) { try { await db.putBlob(w, k); w = (await db.getBlob(k)) || w; } catch { /* pas assez de place : en mémoire */ } }
    }
    if (w) { out.set(st, w); keys.push(k); }
    done++; if (shown) onStep(done, todo.length);
  }
  const prev = list.find((x) => x.id === songId); for (const k of prev?.keys || []) if (!keys.includes(k)) await db.deleteBlob(k).catch(() => {});
  await db.set(KEY, [{ id: songId, keys }, ...old]);
  return stems.map((st) => (out.has(st) ? { ...st, blob: out.get(st) } : st));
}
