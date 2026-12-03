// MusiMix — entrées séparées de la carte son (Zoom R20 en Multitrack : 8 entrées), dans l'appli Android.
// Vumètres, noms des entrées, pistes WAV 24 bits par entrée, et mélange de quelques entrées pour l'écoute.

import { esc, icon, toast, dialog } from './ui.js';

const P = 'MusiMixAudioIn';
const C = () => window.Capacitor;
export const nativeAudio = () => {
  const c = C();
  return !!(c && (c.isNativePlatform ? c.isNativePlatform() : false) && (c.isPluginAvailable ? c.isPluginAvailable(P) : c.Plugins?.[P]));
};
const call = (m, o = {}) => (C().Plugins?.[P]?.[m] ? C().Plugins[P][m](o) : C().nativePromise(P, m, o));
const listeners = { levels: new Set(), pcm: new Set() };
let bound = false;
function bind() {
  if (bound) return;
  bound = true;
  const add = (ev) => {
    const cb = (d) => { for (const f of listeners[ev]) { try { f(d); } catch (e) { console.error(e); } } };
    if (C().Plugins?.[P]?.addListener) C().Plugins[P].addListener(ev, cb); else C().nativeCallback(P, 'addListener', { eventName: ev }, cb);
  };
  add('levels'); add('pcm');
}

export const Inputs = {
  state: null, // { channels, rate, float, device }
  async info() { return call('info'); },
  async start(opts = {}) { bind(); if (!this.state) this.state = await call('start', opts); return this.state; },
  async stop() { await call('stop').catch(() => {}); this.state = null; },
  onLevels(f) { bind(); listeners.levels.add(f); return () => listeners.levels.delete(f); },
  /** Mélange des entrées choisies (indices 0…7), reçu en morceaux Float32 : f(samples, rate, frame). */
  async listen(channels, f) {
    bind();
    const h = (d) => {
      const bin = atob(d.data), n = bin.length >> 1, out = new Float32Array(n);
      for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v > 32767) v -= 65536; out[i] = v / 32768; }
      f(out, d.rate, d.frame);
    };
    listeners.pcm.add(h);
    await call('stream', { channels });
    return async () => { listeners.pcm.delete(h); if (!listeners.pcm.size) await call('stream', { channels: [] }).catch(() => {}); };
  },
  async record(channels) { return call('record', { channels }); },
  async stopRecord() { return call('stopRecord'); },
  /** Fichier WAV enregistré → Blob (lu par morceaux de 1 Mo). */
  async fileBlob(path, onProgress) {
    const parts = [];
    let off = 0, size = Infinity;
    while (off < size) {
      const r = await call('read', { path, offset: off, length: 1 << 20 });
      size = r.size;
      const bin = atob(r.data), b = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
      parts.push(b);
      off += b.length;
      onProgress?.(Math.min(1, off / size));
      if (!b.length) break;
    }
    return new Blob(parts, { type: 'audio/wav' });
  },
  async remove(path) { return call('remove', { path }).catch(() => {}); },
};

// noms des entrées (gardés sur l'appareil)
const NAMES_KEY = 'mmx-input-names';
export function inputNames(n = 8) {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(NAMES_KEY) || '[]'); } catch { /* */ }
  return Array.from({ length: n }, (_, i) => saved[i] || `Entrée ${i + 1}`);
}
export function setInputNames(names) { try { localStorage.setItem(NAMES_KEY, JSON.stringify(names)); } catch { /* */ } }

const db20 = (x) => (x > 0 ? 20 * Math.log10(x) : -90);
const meterPct = (x) => Math.max(0, Math.min(100, ((db20(x) + 60) / 60) * 100));

/** Écran « Entrées de la carte son » : vumètres des 8 entrées, nom de chacune. */
export async function inputsDialog() {
  if (!nativeAudio()) { toast('Les entrées séparées marchent dans l’appli Android MusiMix'); return; }
  const d = dialog(`<div class="dlg inputs-d">
    <h2>Entrées de la carte son</h2>
    <p class="note" data-r="st">Ouverture des entrées…</p>
    <div class="in-grid" data-r="grid"></div>
    <p class="note">Donne un nom à chaque entrée (Voix, Piano G, Piano D, Guitare…) : il servira pour les prises séparées. Pour avoir les 8 entrées, mets la R20 en mode carte son <b>Multitrack</b>.</p>
    <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`, { cls: 'inputs-dlg' });
  const el = d.el;
  let off = null;
  try {
    const info = await Inputs.info();
    const usb = (info.devices || []).filter((x) => x.usb);
    const st = await Inputs.start({});
    const names = inputNames(st.channels);
    el.querySelector('[data-r="st"]').innerHTML = `<b>${st.channels} entrée${st.channels > 1 ? 's' : ''}</b> · ${Math.round(st.rate / 100) / 10} kHz${st.float ? ' · 24 bits' : ' · 16 bits'}${st.device ? ` · ${esc(st.device)}` : ''}${!usb.length ? ' · <b>aucune carte son USB vue</b> : c’est le micro de la tablette' : ''}${usb.length && st.channels <= 2 ? ' · la R20 est sans doute en Stereo Mix : passe-la en Multitrack pour les 8 entrées' : ''}`;
    el.querySelector('[data-r="grid"]').innerHTML = names.map((n, i) => `<div class="in-ch" data-c="${i}"><span class="in-n">${i + 1}</span><input class="in-name" value="${esc(n)}" aria-label="Nom de l’entrée ${i + 1}"><span class="in-m"><i class="rms"></i><i class="pk"></i></span><span class="in-db">−∞</span></div>`).join('');
    el.addEventListener('change', (e) => {
      if (!e.target.matches('.in-name')) return;
      const all = [...el.querySelectorAll('.in-name')].map((x, i) => x.value.trim() || `Entrée ${i + 1}`);
      setInputNames(all);
    });
    const rows = [...el.querySelectorAll('.in-ch')];
    off = Inputs.onLevels((lv) => {
      rows.forEach((r, i) => {
        const pk = lv.peak[i] || 0, rm = lv.rms[i] || 0;
        r.querySelector('.rms').style.width = meterPct(rm) + '%';
        r.querySelector('.pk').style.left = meterPct(pk) + '%';
        r.classList.toggle('clip', pk >= 0.99);
        r.querySelector('.in-db').textContent = pk > 0.0005 ? `${Math.round(db20(pk))} dB` : '−∞';
      });
    });
  } catch (e) {
    el.querySelector('[data-r="st"]').innerHTML = `<b>Entrées impossibles à ouvrir :</b> ${esc(e.message || e)}`;
  }
  await d.done;
  off?.();
  await Inputs.stop();
}
