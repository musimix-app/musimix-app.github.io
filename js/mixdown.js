// MusiMix — « Enregistrer le morceau » : mélange les pistes choisies (avec leur volume et leur position
// gauche/droite du mixage) en un seul son stéréo, comme on l'entend dans l'appli.
import { db } from './db.js';

const SR = 44100;

/** Rend { channels: [L, R], sampleRate, peak }. onProgress(0..1). */
export async function mixdown(song, ids, onProgress = () => {}) {
  const stems = song.stems.filter((st) => ids.includes(st.id));
  const master = song.master ?? 1;
  let n = Math.ceil((song.duration || 0) * SR);
  let L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < stems.length; i++) {
    const st = stems[i];
    onProgress(i / stems.length);
    const blob = await db.getBlob(st.blobId);
    if (!blob) continue;
    const buf = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await blob.arrayBuffer());
    const m = song.mix?.[st.id] || {};
    const len = buf.length;
    const oc = new OfflineAudioContext(2, len, SR);
    const src = oc.createBufferSource(); src.buffer = buf;
    const g = oc.createGain(); g.gain.value = (m.vol ?? 1) * master;
    const p = oc.createStereoPanner(); p.pan.value = m.pan ?? 0;
    src.connect(g).connect(p).connect(oc.destination); src.start();
    const r = await oc.startRendering();
    if (len > n) { // piste plus longue que prévu : on agrandit
      const L2 = new Float32Array(len), R2 = new Float32Array(len); L2.set(L); R2.set(R); L = L2; R = R2; n = len;
    }
    const a = r.getChannelData(0), b = r.getChannelData(1);
    for (let j = 0; j < len; j++) { L[j] += a[j]; R[j] += b[j]; }
  }
  // fin : on coupe le silence final (au-delà d'une demi-seconde)
  let end = n;
  while (end > 0 && Math.abs(L[end - 1]) < 1e-4 && Math.abs(R[end - 1]) < 1e-4) end--;
  end = Math.min(n, end + Math.round(0.5 * SR));
  L = L.subarray(0, end); R = R.subarray(0, end);
  // pas de saturation : si l'addition des pistes dépasse, on baisse l'ensemble
  let peak = 0;
  for (let j = 0; j < end; j++) { const v = Math.max(Math.abs(L[j]), Math.abs(R[j])); if (v > peak) peak = v; }
  if (peak > 0.98) { const k = 0.98 / peak; for (let j = 0; j < end; j++) { L[j] *= k; R[j] *= k; } }
  onProgress(1);
  return { channels: [L, R], sampleRate: SR, peak };
}
