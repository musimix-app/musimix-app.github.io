// MusiMix Looper — entrée audio : entrées séparées de la R20 dans l'appli Android, micro / carte son ailleurs.
// Chaque morceau reçu est daté dans l'horloge de lecture : « ce que tu entendais au moment où tu jouais ».

import { nativeAudio, Inputs, inputNames } from '../native-audio.js';
import { openMic } from '../audio-core.js';

const WORKLET = `
class MmxCap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; this.t = 0; this.holes = 0; this.live = false; this.run = 0; }
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length) {
      const len = ch[0].length;
      if (this.n === 0) this.t = currentFrame;
      let any = false;
      for (let i = 0; i < len; i++) { let v = 0; for (let c = 0; c < ch.length; c++) v += ch[c][i]; if (v !== 0) any = true; this.buf[this.n++] = v / ch.length; }
      // un vrai micro n'est jamais à zéro pile : une courte coupure à zéro (moins de 0,4 s) au milieu du son
      // = son du micro arrivé en retard (trou). Les longs silences à zéro (micro qui coupe quand on se tait) ne comptent pas.
      if (any) { if (this.live && this.run > 0 && this.run < sampleRate * 0.4) this.holes += this.run; this.run = 0; this.live = true; }
      else if (this.live) this.run += len;
      if (this.n >= 2048) { this.port.postMessage({ data: this.buf.slice(0, this.n), frame: this.t, holes: this.holes }); this.n = 0; }
    } else if (this.live) this.run += 128;
    return true;
  }
}
registerProcessor('mmx-cap', MmxCap);`;

export const hasNativeInputs = () => nativeAudio();

// Micro d'écouteurs Bluetooth : le téléphone passe alors en mode « appel » (son étouffé, 8 à 16 kHz)
// et le son dans les écouteurs se dégrade aussi. On enregistre avec le micro du téléphone à la place.
const BT = /bluetooth|\bbt\b|hands.?free|mains libres|airpods|buds|\bsco\b|(?<!wired )headset(?! earpiece)/i;
export const isBluetooth = (label) => BT.test(label || '');
const BUILTIN = /speakerphone|built.?in|intégré|interne|\bphone\b|téléphone|tablette|bottom|internal/i;
function builtinMic(devs) {
  const ok = devs.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && !isBluetooth(d.label));
  return ok.find((d) => BUILTIN.test(d.label)) || ok[0] || null;
}

/** Entrées proposées : [{ id, label, channels }] (appli : entrées de la R20 ; sinon : micro par défaut). */
export async function listInputs({ fresh = false } = {}) {
  if (nativeAudio()) {
    let n = 2, usbSeen = false;
    try {
      const info = await Inputs.info();
      const usb = (info.devices || []).filter((d) => d.usb);
      usbSeen = usb.length > 0;
      const want = Math.max(0, ...usb.flatMap((d) => d.channelCounts || []));
      // R20 passée de Stereo Mix à Multitrack (ou rebranchée) : le flux ouvert avant n'a que 2 voies, voire est mort → on le rouvre
      if (fresh || (Inputs.state && want && want !== Inputs.state.channels)) await Inputs.stop(); // dans les deux sens : 8 voies lues sur une R20 en 2 voies = son haché, saturé
      const st = await Inputs.start({});
      n = Math.max(1, st.channels || 2);
    } catch { /* */ }
    // R20 en Stereo Mix : la tablette reçoit le mélange gauche/droite, pas les entrées 1 et 2
    const mix = n <= 2 && usbSeen;
    const names = mix ? ['Mix gauche', 'Mix droite'].slice(0, n) : inputNames(n);
    const out = names.map((nm, i) => ({ id: `in${i}`, label: nm, short: String(i + 1), channels: [i] }));
    // paires stéréo pratiques (piano 3-4…)
    for (let i = 0; i + 1 < n; i += 2) out.push({ id: `in${i}-${i + 1}`, label: mix ? 'Mix stéréo de la R20' : `${names[i]} + ${names[i + 1]}`, short: mix ? 'Mix' : `${i + 1}-${i + 2}`, channels: [i, i + 1], pair: true });
    return out;
  }
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* */ }
  const list = [{ id: 'default', label: devs.some((d) => isBluetooth(d.label)) ? 'Micro du téléphone' : 'Micro / carte son', short: 'Mic', deviceId: null }];
  devs.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').forEach((d, i) => list.push({ id: d.deviceId, label: isBluetooth(d.label) ? `${d.label} (mauvaise qualité)` : d.label || `Entrée ${i + 1}`, short: String(i + 1), deviceId: d.deviceId, bt: isBluetooth(d.label) }));
  return list;
}

/**
 * Ouvre une entrée. onChunk(samples Float32, rate, heardAt) : heardAt = temps (AudioContext) de ce que
 * tu entendais quand le 1er échantillon a été joué. onLevel(0…1) pour le vumètre.
 */
export async function openInput(ctx, input, { onChunk, onLevel } = {}) {
  if (nativeAudio() && input.channels) return openNative(ctx, input, onChunk, onLevel);
  return openWeb(ctx, input, onChunk, onLevel);
}

function heardFromPerf(ctx, perfMs) {
  const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime - (performance.now() - perfMs) / 1000 - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
}

async function openNative(ctx, input, onChunk, onLevel) {
  await Inputs.start({});
  // Horloges lissées : sinon chaque morceau de son est daté avec une erreur de plusieurs centièmes
  // (la tablette donne l'heure « par paquets ») → morceaux posés avec des trous ou des chevauchements,
  // prise étirée et hachée, boucle trop longue avec du blanc.
  let base = null; const caps = [];
  const med = (a) => { const c = [...a].sort((x, y) => x - y); return c[c.length >> 1]; };
  const offLv = Inputs.onLevels((lv) => {
    let b;
    if (lv.capMs != null && lv.capFrame != null) b = lv.capMs - performance.timeOrigin - (lv.capFrame / lv.rate) * 1000;
    else b = performance.now() - (lv.frame / lv.rate) * 1000;
    caps.push(b); if (caps.length > 300) caps.shift();
    const m = med(caps);
    // on fige l'origine une fois stable ; on ne la recale que si elle dérive vraiment (> 40 ms)
    if (base == null ? caps.length >= 8 : Math.abs(m - base) > 40) base = m;
    let p = 0; for (const c of input.channels) p = Math.max(p, lv.peak[c] || 0);
    onLevel?.(p);
  });
  // passage « heure de la page » → « temps du son entendu », lissé lui aussi
  const offs = [];
  let off = null;
  const heard = (perfMs) => {
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    const o = ts && ts.performanceTime > 0 ? ts.contextTime - ts.performanceTime / 1000
      : ctx.currentTime - performance.now() / 1000 - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
    offs.push(o); if (offs.length > 200) offs.shift();
    const m = med(offs);
    if (off == null || Math.abs(m - off) > 0.03) off = m;
    return perfMs / 1000 + off;
  };
  const stopListen = await Inputs.listen(input.channels, (samples, rate, frame) => {
    if (base == null) return;
    // l'appli fait déjà la moyenne des voies (depuis la 1.0.10)
    onChunk?.(samples, rate, heard(base + (frame / rate) * 1000));
  });
  await new Promise((r) => setTimeout(r, 300));
  let chain = Promise.resolve();
  return {
    kind: 'native', rate: Inputs.state?.rate || 44100, hq: true,
    /** En parallèle du flux 16 bits : chaque entrée en WAV 24 bits (pistes de l'appli). */
    hqStart() { chain = chain.then(() => Inputs.record(input.channels)).catch(() => {}); return chain; },
    /** Arrête et rend { data (mono, Float32), rate, t } : t = temps d'écoute du 1er échantillon. */
    async hqStop() {
      await chain;
      let r;
      chain = (async () => { r = await Inputs.stopRecord(); })().catch(() => {});
      await chain;
      if (!r?.files?.length || base == null) { for (const f of r?.files || []) Inputs.remove(f.path); return null; }
      let mix = null;
      const g = 1 / r.files.length; // moyenne des voies (somme = niveau doublé, écrêté)
      for (const f of r.files) {
        const blob = await Inputs.fileBlob(f.path);
        Inputs.remove(f.path);
        const b = new Uint8Array(await blob.arrayBuffer()).subarray(44);
        const n = Math.floor(b.length / 3);
        if (!mix) mix = new Float32Array(n);
        for (let i = 0; i < Math.min(n, mix.length); i++) { let v = b[i * 3] | (b[i * 3 + 1] << 8) | (b[i * 3 + 2] << 16); if (v & 0x800000) v -= 0x1000000; mix[i] += (v / 8388608) * g; }
      }
      if (!mix || r.startFrame < 0) return null;
      return { data: mix, rate: r.rate, t: heard(base + (r.startFrame / r.rate) * 1000) };
    },
    async close() { offLv(); await stopListen(); try { await Inputs.stopRecord(); } catch { /* */ } await Inputs.stop(); },
  };
}

// le module se charge une fois PAR contexte audio (un nouveau contexte en a besoin à son tour)
const workletReady = new WeakMap();
async function openWeb(ctx, input, onChunk, onLevel) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Ce navigateur ne donne pas accès au micro');
  // Android : demander la latence minimale au micro le fait « décrocher » (trous de 0,1 à 0,2 s dans les prises),
  // surtout avec des écouteurs Bluetooth ; le retard normal est mesuré et compensé de toute façon
  const android0 = /Android/i.test(navigator.userAgent);
  const ask = (deviceId) => openMic({ deviceId: deviceId || null, exact: !!deviceId, audio: android0 ? { channelCount: 1 } : { channelCount: 2, latency: 0 } });
  let stream = await ask(input.deviceId);
  let note = null;
  // « Micro » par défaut : sur Android il prend les écouteurs Bluetooth s'il y en a (même quand leur nom ne le dit pas) :
  // on choisit nous-mêmes le micro du téléphone
  const android = /Android/i.test(navigator.userAgent);
  if (!input.deviceId && (android || isBluetooth(stream.getAudioTracks()[0]?.label))) {
    let devs = [];
    try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* */ }
    const cur = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
    const mic = builtinMic(devs);
    if (mic && mic.deviceId === cur) { /* c'est déjà lui */ }
    // carte son USB branchée (la R20…) : c'est elle qu'on veut, on n'y touche pas
    else if (mic && !devs.some((d) => /usb/i.test(d.label)) && (android ? BUILTIN.test(mic.label) : true)) {
      stream.getTracks().forEach((t) => t.stop());
      try { stream = await ask(mic.deviceId); if (devs.some((d) => isBluetooth(d.label))) note = 'Écouteurs Bluetooth : j’enregistre avec le micro du téléphone (bien meilleur son)'; }
      catch { stream = await ask(null); note = 'Attention : c’est peut-être le micro des écouteurs Bluetooth qui enregistre (son médiocre). Mieux : enlève-les ou prends des écouteurs à fil'; }
    } else if (isBluetooth(stream.getAudioTracks()[0]?.label)) note = 'Attention : c’est le micro des écouteurs Bluetooth qui enregistre (son médiocre). Mieux : enlève-les ou prends des écouteurs à fil';
  } else if (input.bt) note = 'Micro Bluetooth : son médiocre (qualité téléphone). Choisis plutôt « Micro du téléphone »';
  if (!workletReady.has(ctx)) workletReady.set(ctx, ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))).catch((e) => { workletReady.delete(ctx); throw e; }));
  await workletReady.get(ctx);
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'mmx-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(node).connect(mute).connect(ctx.destination);
  const tr = stream.getAudioTracks()[0];
  const inLat = Math.min(0.08, tr?.getSettings?.().latency || 0.01);
  const outLat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
  let lv = 0;
  const handle = { holes: 0 };
  node.port.onmessage = (e) => {
    const { data, frame } = e.data;
    handle.holes = e.data.holes || 0;
    let p = 0; for (let i = 0; i < data.length; i += 4) p = Math.max(p, Math.abs(data[i]));
    lv = Math.max(p, lv * 0.8); onLevel?.(lv);
    onChunk?.(data, ctx.sampleRate, frame / ctx.sampleRate - inLat - outLat);
  };
  // Prise « directe » en parallèle (enregistreur du navigateur, branché sur le micro lui-même) : elle ne passe pas
  // par le moteur audio, où le son du micro peut prendre du retard et laisser des trous (Android + écouteurs
  // Bluetooth : un trou de 0,1 s toutes les 0,8 s). Le Looper la cale ensuite sur la prise analysée et la garde.
  const recMime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder?.isTypeSupported?.(m));
  let mr = null, parts = [], mrStart = 0;
  const startRec = () => {
    if (!recMime || stream.getAudioTracks()[0]?.readyState !== 'live') return;
    try {
      parts = [];
      mr = new MediaRecorder(stream, { mimeType: recMime, audioBitsPerSecond: 256000 });
      mr.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
      mr.onstart = () => { mrStart = performance.now(); };
      mrStart = performance.now();
      mr.start();
    } catch (e) { console.warn('[looper] enregistreur', e); mr = null; }
  };
  startRec();
  return Object.assign(handle, {
    kind: 'web', rate: ctx.sampleRate, label: tr?.label, note, bt: isBluetooth(tr?.label),
    hq: !!recMime,
    hqStart() { if (!mr || mr.state !== 'recording') startRec(); },
    /** Arrête l'enregistreur et rend { data (mono), rate, t } ; t approximatif, recalé ensuite par le Looper. */
    async hqStop() {
      const r = mr; mr = null;
      if (!r || r.state === 'inactive') return null;
      const t0 = mrStart;
      const done = new Promise((res) => { r.onstop = res; });
      r.stop(); await done;
      const blob = new Blob(parts, { type: recMime }); parts = [];
      startRec(); // prêt pour la prise suivante
      if (!blob.size) return null;
      const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
      const n = buf.length, data = new Float32Array(n);
      for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) data[i] += d[i] / buf.numberOfChannels; }
      return { data, rate: buf.sampleRate, t: heardFromPerf(ctx, t0) - inLat - outLat, direct: true };
    },
    async close() { try { if (mr && mr.state !== 'inactive') mr.stop(); } catch { /* */ } mr = null; node.port.onmessage = null; try { src.disconnect(); node.disconnect(); mute.disconnect(); } catch { /* */ } stream.getTracks().forEach((t) => t.stop()); },
  });
}
