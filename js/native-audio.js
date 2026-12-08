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

// Réglage qui marche (fréquence, nombre de voies), retenu sur l'appareil
const CFG_KEY = 'mmx-in-cfg2'; // v2 : l'ancien réglage retenu pouvait être une source avec volume automatique (saturation)
const peekLevels = (ms) => new Promise((res) => {
  let mx = 0, got = 0;
  const f = (lv) => { got++; for (const v of lv.peak || []) mx = Math.max(mx, v); };
  listeners.levels.add(f);
  setTimeout(() => { listeners.levels.delete(f); res({ mx, got }); }, ms);
});
/**
 * Certaines tablettes ouvrent la carte son mais ne livrent que des zéros (fréquence différente de celle de la R20,
 * trop de voies…). Un vrai préampli a toujours un petit souffle : « exactement 0 partout » = mauvais réglage.
 * On essaie 44,1 / 48 kHz, 8 puis 2 voies, et on garde le premier qui laisse passer du son.
 */
async function startSmart() {
  let saved = null; try { saved = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); } catch { /* */ }
  let usb = null;
  try { const info = await call('info'); usb = (info.devices || []).find((d) => d.usb) || null; } catch { /* */ }
  if (!usb) return call('start', {});
  const rates = (usb.rates || []).filter(Boolean);
  const rs = [...new Set([...(rates.length ? rates : [44100, 48000]).sort((a, b) => (a === 44100 ? -1 : b === 44100 ? 1 : a - b)), 44100, 48000])];
  const maxCh = Math.max(2, ...(usb.channelCounts || []));
  const tries = [];
  // un réglage retenu en Stereo Mix (2 voies) ne doit pas brider la R20 repassée en Multitrack (8 voies)
  if (saved && saved.dev === usb.name && (saved.channels || 2) >= maxCh) tries.push({ rate: saved.rate, channels: saved.channels, ...(saved.source != null ? { source: saved.source } : {}) });
  // d'abord toujours le son brut (aucun traitement), à toutes les fréquences et voies
  for (const ch of [...new Set([maxCh, 2])]) for (const r of rs) tries.push({ rate: r, channels: ch });
  // autres sources (6 = reconnaissance vocale, 1 = micro) : seulement pour les 8 voies du Multitrack, en dernier recours
  if (maxCh > 2) for (const src of [6, 1]) for (const r of rs) tries.push({ rate: r, channels: maxCh, source: src });
  let first = null;
  for (const t of tries) {
    // ancienne appli (sans choix de source) : inutile d'essayer les sources
    if (t.source != null && first && first.st.source === undefined) continue;
    let st;
    try { st = await call('start', { deviceId: usb.id, ...t }); } catch { continue; }
    if (!first) first = { st, t };
    const { mx, got } = await peekLevels(700);
    if (mx > 0 || !got) {
      if (!mx) return { ...st, tried: t }; // rien entendu (tu ne jouais pas) : on ne retient rien
      try { localStorage.setItem(CFG_KEY, JSON.stringify({ dev: usb.name, rate: t.rate, channels: t.channels, source: st.source ?? t.source })); } catch { /* */ }
      return { ...st, tried: t };
    }
    await call('stop').catch(() => {});
  }
  // rien ne passe : on rouvre le premier réglage et on le dit
  const st = await call('start', first ? { deviceId: usb.id, ...first.t } : {});
  return { ...st, silent: true, rates };
}

export const Inputs = {
  state: null, // { channels, rate, float, device }
  async info() { return call('info'); },
  async start(opts = {}) {
    bind();
    if (this.state) {
      // flux ouvert quand la R20 était en Stereo Mix, puis passée en Multitrack : on le rouvre avec toutes ses voies
      try {
        const info = await call('info');
        const want = Math.max(0, ...(info.devices || []).filter((d) => d.usb).flatMap((d) => d.channelCounts || []));
        // dans les deux sens : 8 voies lues sur une R20 en Stereo Mix (2 voies) = silence ; 2 voies sur une R20 en Multitrack = entrées 1-2 seulement
        if (want && want !== (this.state.channels || 0)) { await this.stop(); return this.start(opts); }
      } catch { /* */ }
      return this.state;
    }
    if (Object.keys(opts).length) { this.state = await call('start', opts); return this.state; }
    this.state = await startSmart();
    return this.state;
  },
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
    // Lecture en UNE fois : l'appli Android ignorait la position demandée au-delà du 1er Mo (elle relisait
    // le début du fichier) → tout ce qui dépassait ~8 s de prise devenait du bruit numérique, saturé.
    const toBytes = (b64) => { const bin = atob(b64), b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; };
    let r = await call('read', { path, offset: 0, length: 1 << 20 });
    if (r.size > (1 << 20)) r = await call('read', { path, offset: 0, length: r.size });
    const b = toBytes(r.data);
    onProgress?.(1);
    return new Blob([b], { type: 'audio/wav' });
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
  if (!nativeAudio()) { toast(window.Capacitor?.isNativePlatform?.() ? 'Mets l’appli à jour (nouveau MusiMix.apk) pour avoir les entrées séparées' : 'Les entrées séparées marchent dans l’appli Android MusiMix', 6000); return; }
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
    await Inputs.stop();
    const st = await Inputs.start();
    const names = inputNames(st.channels);
    el.querySelector('[data-r="st"]').innerHTML = `<b>${st.channels} entrée${st.channels > 1 ? 's' : ''}</b> · ${Math.round(st.rate / 100) / 10} kHz${st.float ? ' · 24 bits' : ' · 16 bits'}${st.device ? ` · ${esc(st.device)}` : ''}${!usb.length ? ' · <b>aucune carte son USB vue</b> : c’est le micro de la tablette' : ''}${usb.length && st.channels <= 2 ? ' · la R20 est sans doute en Stereo Mix : passe-la en Multitrack pour les 8 entrées' : ''}${st.source != null ? ` · source ${({ 9: 'son brut', 6: 'sans traitement', 1: 'micro', 5: 'caméscope', 0: 'par défaut' })[st.source] || st.source}` : ''}${st.silent ? '<span class="in-silent"><br><b>La tablette ne reçoit que du silence de la carte son</b>'+(st.source == null ? ' (mets l’appli à jour : nouveau MusiMix.apk, page Réglages)' : '')+', quel que soit le réglage essayé. Débranche le câble USB, éteins et rallume la R20, rebranche-la (déjà en Multitrack), puis rouvre cet écran.</span>' : ''}`;
    el.querySelector('[data-r="grid"]').innerHTML = names.map((n, i) => `<div class="in-ch" data-c="${i}"><span class="in-n">${i + 1}</span><input class="in-name" value="${esc(n)}" aria-label="Nom de l’entrée ${i + 1}"><span class="in-m"><i class="rms"></i><i class="pk"></i></span><span class="in-db">−∞</span></div>`).join('');
    el.addEventListener('change', (e) => {
      if (!e.target.matches('.in-name')) return;
      const all = [...el.querySelectorAll('.in-name')].map((x, i) => x.value.trim() || `Entrée ${i + 1}`);
      setInputNames(all);
    });
    const rows = [...el.querySelectorAll('.in-ch')];
    off = Inputs.onLevels((lv) => {
      if ((lv.peak || []).some((v) => v > 0)) el.querySelector('.in-silent')?.remove();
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

// ───────────────────────────────────────────── prises séparées ──

function wav24Header(frames, rate) {
  const b = new ArrayBuffer(44), v = new DataView(b), data = frames * 3;
  const s = (o, t) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true); s(36, 'data'); v.setUint32(40, data, true);
  return b;
}

/**
 * Prise sur plusieurs entrées à la fois (une piste par entrée), calée sur le morceau :
 * horloge des entrées → horloge de la page (au plus juste) → temps du morceau entendu.
 */
export class NativeTake {
  constructor(engine, channels) { this.engine = engine; this.channels = channels; this.pairs = []; this.base = null; this.peakV = 0; }

  async open() {
    this.st = await Inputs.start({});
    this.channels = this.channels.filter((c) => c < this.st.channels);
    if (!this.channels.length) throw new Error(`la carte son n’a que ${this.st.channels} entrée${this.st.channels > 1 ? 's' : ''} : passe la R20 en Multitrack`);
    this.offLv = Inputs.onLevels((lv) => {
      if (lv.capMs != null && lv.capFrame != null) {
        // heure de capture donnée par Android : la plus juste (médiane des dernières mesures)
        (this.caps ||= []).push(lv.capMs - performance.timeOrigin - (lv.capFrame / lv.rate) * 1000);
        if (this.caps.length > 400) this.caps.shift();
        const c = [...this.caps].sort((x, y) => x - y);
        this.base = c[c.length >> 1];
      } else {
        const b = performance.now() - (lv.frame / lv.rate) * 1000; // sinon : arrivée la plus rapide
        if (this.base == null || b < this.base) this.base = b;
      }
      let p = 0; for (const c of this.channels) p = Math.max(p, lv.peak[c] || 0);
      this.peakV = Math.max(this.peakV * 0.85, p);
      this.maxPeak = Math.max(this.maxPeak || 0, p);
    });
    // quelques mesures avant de commencer, pour l'horloge
    await new Promise((r) => setTimeout(r, 400));
  }

  async start() {
    await Inputs.record(this.channels);
    this.armed = true;
    this.t0 = performance.now();
    const tick = () => {
      if (!this.armed) return;
      this._raf = requestAnimationFrame(tick);
      if (this.engine.playing) this.pairs.push({ p: performance.now(), s: this.engine.displayTime });
    };
    tick();
  }

  get elapsed() { return this.armed ? (performance.now() - this.t0) / 1000 : 0; }
  get level() { return this.peakV; }

  /** Arrête ; rend [{ channel, blob, start, end, peak }] (temps du morceau) ou null. */
  async stop(duration, onProgress) {
    this.armed = false;
    cancelAnimationFrame(this._raf);
    const r = await Inputs.stopRecord();
    this.offLv?.();
    await Inputs.stop();
    if (this.pairs.length < 5 || this.base == null || !r.files?.length) { for (const f of r.files || []) Inputs.remove(f.path); return null; }
    const rate = r.rate;
    const ds = this.pairs.map((x) => x.s - x.p / 1000).sort((a, b) => a - b);
    const offSong = ds[ds.length >> 1];
    const perfOf = (f) => this.base + (f / rate) * 1000;
    const pA = this.pairs[0].p, pB = this.pairs[this.pairs.length - 1].p;
    const out = [];
    let k = 0;
    for (const f of r.files) {
      const blob = await Inputs.fileBlob(f.path, (x) => onProgress?.((k + x) / r.files.length));
      k++;
      Inputs.remove(f.path);
      const bytes = new Uint8Array(await blob.arrayBuffer()).subarray(44);
      const n = Math.floor(bytes.length / 3), f0 = r.startFrame;
      // seulement ce qui a été joué pendant la lecture du morceau
      const fa = Math.max(f0, Math.ceil(((pA - this.base) / 1000) * rate));
      const fb = Math.min(f0 + n, Math.floor(((pB - this.base) / 1000) * rate));
      if (fb - fa < rate) continue;
      let songA = perfOf(fa) / 1000 + offSong;
      let skip = 0;
      if (songA < 0) { skip = Math.ceil(-songA * rate); songA = 0; }
      const body = bytes.subarray((fa - f0 + skip) * 3, (fb - f0) * 3);
      const pre = Math.round(songA * rate);
      const total = pre + body.length / 3;
      // fondu de 10 ms aux bords (24 bits signés)
      const fade = Math.min(Math.round(0.01 * rate), Math.floor(body.length / 6));
      const sample = (i) => { let v = body[i * 3] | (body[i * 3 + 1] << 8) | (body[i * 3 + 2] << 16); return v & 0x800000 ? v - 0x1000000 : v; };
      const setS = (i, v) => { body[i * 3] = v & 0xff; body[i * 3 + 1] = (v >> 8) & 0xff; body[i * 3 + 2] = (v >> 16) & 0xff; };
      const m = body.length / 3;
      let peak = 0;
      for (let i = 0; i < m; i += 7) peak = Math.max(peak, Math.abs(sample(i)) / 8388607);
      for (let i = 0; i < fade; i++) { const g = i / fade; setS(i, Math.round(sample(i) * g)); setS(m - 1 - i, Math.round(sample(m - 1 - i) * g)); }
      out.push({ channel: f.channel, blob: new Blob([wav24Header(total, rate), new Uint8Array(pre * 3), body], { type: 'audio/wav' }), start: songA, end: songA + m / rate, peak, rate });
    }
    return out.length ? out : null;
  }

  cancel() {
    this.armed = false;
    cancelAnimationFrame(this._raf);
    this.offLv?.();
    Inputs.stopRecord().then((r) => { for (const f of r.files || []) Inputs.remove(f.path); }).catch(() => {}).finally(() => Inputs.stop());
  }
}

/** Appli Android : enregistre un fichier dans « Téléchargements/MusiMix » (rend l'endroit, ou null si impossible). */
export async function saveNative(blob, name) {
  const c = C();
  if (!(c && c.isNativePlatform?.() && c.isPluginAvailable?.(P))) return null;
  const buf = new Uint8Array(await blob.arrayBuffer());
  const CH = 512 * 1024;
  for (let o = 0; o < buf.length || o === 0; o += CH) {
    const part = buf.subarray(o, o + CH);
    let bin = ''; for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    await call('saveChunk', { name, data: btoa(bin), first: o === 0 });
    if (!buf.length) break;
  }
  const r = await call('saveDone', { name, mime: blob.type || 'application/octet-stream' });
  return r?.where || 'Téléchargements';
}
