// MusiMix — effets par piste, façon tranche de console de studio.
// Ordre de la chaîne (comme sur une vraie console) :
//   autotune → porte de bruit / dé-esseur → égaliseur → compresseur → saturation → modulation → largeur
//   puis, en parallèle du son direct : écho (delay) → réverbération.
// Les réverbérations sont des réponses impulsionnelles calculées dans l'appli (réflexions premières +
// queue diffuse dont chaque bande de fréquences s'éteint à sa vitesse, comme dans une vraie salle),
// puis jouées par convolution : c'est la méthode des réverbes « à convolution » de studio.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dbToGain = (db) => Math.pow(10, db / 20);
const clone = (o) => JSON.parse(JSON.stringify(o));

// ───────────────────────────────────────────────────────────── réglages ──

export const DEFAULT_FX = {
  on: true,
  preset: '',
  tune: { on: false, strength: 0.85, speed: 40, scale: 'auto', shift: 0, harm: 0, harmMix: 0.5, mix: 1, hum: 0 },
  gate: { on: false, thr: -50 },
  deess: { on: false, amount: 0.45, freq: 6500 },
  eq: { on: false, lowcut: 0, low: 0, mid: 0, midF: 1000, high: 0, air: 0, highcut: 0 },
  comp: { on: false, thr: -18, ratio: 3, attack: 8, release: 140, makeup: null },
  sat: { on: false, type: 'tape', drive: 6, tone: 9000, mix: 1 },
  mod: { on: false, type: 'chorus', rate: 0.8, depth: 0.5, mix: 0.45 },
  width: { on: false, amount: 1.4 },
  delay: { on: false, type: 'pingpong', sync: '1/8.', time: 350, fb: 0.3, tone: 0.55, mix: 0.18 },
  reverb: { on: false, type: 'hall', size: 1, pre: null, damp: 0.5, lowcut: 180, bright: 0.65, width: 1, mix: 0.25 },
};

/** Réglages complets (valeurs par défaut + ce qui est enregistré). */
export function normFx(fx) {
  const out = clone(DEFAULT_FX);
  if (!fx) { out.on = true; return out; }
  for (const k of Object.keys(out)) {
    if (fx[k] == null) continue;
    if (typeof out[k] === 'object') Object.assign(out[k], fx[k]);
    else out[k] = fx[k];
  }
  return out;
}

/** Durée de traîne (réverbe + écho) à ajouter en fin d'export, en secondes. */
export function fxTail(fx) {
  const f = normFx(fx);
  if (f.on === false) return 0;
  let t = 0;
  if (f.reverb.on) t = Math.max(t, (REVERBS[f.reverb.type]?.rt || 2) * f.reverb.size * 1.1);
  if (f.delay.on) t = Math.max(t, 0.6 + f.delay.fb * 6);
  return Math.min(t, 14);
}

/** Au moins un effet allumé ? */
export function fxActive(fx) {
  if (!fx || fx.on === false) return false;
  return ['tune', 'gate', 'deess', 'eq', 'comp', 'sat', 'mod', 'width', 'delay', 'reverb'].some((k) => fx[k]?.on);
}

export const REVERBS = {
  ambience: { label: 'Ambiance', note: 'très courte : épaissit sans qu’on entende de queue', rt: 0.45, pre: 0, spread: 0.022, er: 0.55, bass: 1, damp: 0.6, att: 0.004 },
  room: { label: 'Pièce', note: 'petite pièce boisée, naturelle', rt: 0.75, pre: 4, spread: 0.032, er: 0.5, bass: 1.1, damp: 0.55, att: 0.008 },
  studio: { label: 'Studio', note: 'cabine de prise de son, discrète', rt: 1.05, pre: 8, spread: 0.042, er: 0.35, bass: 1, damp: 0.62, att: 0.012 },
  chamber: { label: 'Chambre d’écho', note: 'les chambres des studios des années 60, brillante', rt: 1.55, pre: 14, spread: 0.05, er: 0.3, bass: 0.9, damp: 0.8, att: 0.016 },
  plate: { label: 'Plaque', note: 'la réverbe des voix pop : dense, lisse, brillante', rt: 1.9, pre: 10, spread: 0, er: 0, bass: 0.62, damp: 0.86, att: 0.0015 },
  hall: { label: 'Salle de concert', note: 'grande salle, chaude et ample', rt: 2.4, pre: 22, spread: 0.085, er: 0.3, bass: 1.35, damp: 0.6, att: 0.03 },
  church: { label: 'Église', note: 'pierre, longue, un peu sombre', rt: 4.3, pre: 30, spread: 0.13, er: 0.26, bass: 1.4, damp: 0.5, att: 0.05 },
  cathedral: { label: 'Cathédrale', note: 'immense, majestueuse', rt: 7.5, pre: 42, spread: 0.2, er: 0.2, bass: 1.5, damp: 0.45, att: 0.08 },
  spring: { label: 'Ressort', note: 'la réverbe des amplis guitare, « boing » vintage', rt: 1.7, pre: 0, special: 'spring' },
  reverse: { label: 'Inversée', note: 'le son monte au lieu de s’éteindre (effet)', rt: 2, pre: 0, spread: 0, er: 0, bass: 1.1, damp: 0.6, att: 0.01, special: 'reverse' },
  nappe: { label: 'Nappe infinie', note: 'traîne très longue, ambiance planante', rt: 13, pre: 20, spread: 0.1, er: 0.1, bass: 1.2, damp: 0.5, att: 0.35 },
};

export const SAT_TYPES = {
  tape: { label: 'Bande', note: 'chaleur de magnéto, très douce' },
  tube: { label: 'Lampe', note: 'harmoniques paires, son rond' },
  overdrive: { label: 'Overdrive', note: 'ampli poussé, crunch' },
  dist: { label: 'Distorsion', note: 'rock, saturé' },
  fuzz: { label: 'Fuzz', note: 'années 60, très saturé' },
  lofi: { label: 'Lo-fi', note: 'son abîmé, vieux disque' },
};

export const MOD_TYPES = {
  chorus: { label: 'Chorus', note: 'plusieurs voix légèrement décalées' },
  double: { label: 'Doubleur', note: 'comme deux prises en même temps, élargit la voix' },
  flanger: { label: 'Flanger', note: 'effet « avion » qui tourne' },
  phaser: { label: 'Phaser', note: 'balayage tourbillonnant' },
  tremolo: { label: 'Trémolo', note: 'le volume ondule' },
  vibrato: { label: 'Vibrato', note: 'la hauteur ondule (effet bande qui pleure)' },
};

export const DELAY_TYPES = {
  pingpong: { label: 'Ping-pong', note: 'rebondit gauche / droite' },
  stereo: { label: 'Écho', note: 'écho classique au centre' },
  slap: { label: 'Slapback', note: 'un seul écho court, rockabilly' },
  tape: { label: 'Écho à bande', note: 'chaque répétition plus sombre et qui vacille' },
};

export const DELAY_SYNC = { '1/2': 2, '1/4.': 1.5, '1/4': 1, '1/4T': 2 / 3, '1/8.': 0.75, '1/8': 0.5, '1/16': 0.25, ms: 0 };

export const SCALE_NAMES = { auto: 'Gamme du morceau', major: 'Majeure', minor: 'Mineure', penta: 'Pentatonique majeure', pentam: 'Pentatonique mineure', chrom: 'Chromatique (toutes les notes)' };

// ──────────────────────────────────────────────────────────── préréglages ──

const V = 'vocals', G = 'guitar', P = 'piano', B = 'bass', D = 'drums';
export const PRESETS = [
  // voix
  { id: 'v-pop', label: 'Voix pop', for: [V, 'take', 'backing'], fx: { gate: { on: true, thr: -55 }, deess: { on: true, amount: 0.45 }, eq: { on: true, lowcut: 90, low: -1, mid: -2, midF: 350, high: 2.5, air: 3 }, comp: { on: true, thr: -20, ratio: 3.5, attack: 6, release: 120 }, sat: { on: true, type: 'tape', drive: 4, mix: 0.5 }, delay: { on: true, type: 'pingpong', sync: '1/8.', fb: 0.25, mix: 0.1 }, reverb: { on: true, type: 'plate', mix: 0.2 } } },
  { id: 'v-warm', label: 'Voix chaude (folk, chanson)', for: [V, 'take'], fx: { gate: { on: true, thr: -55 }, deess: { on: true, amount: 0.35 }, eq: { on: true, lowcut: 75, low: 1.5, mid: -1.5, midF: 500, high: 1, air: 1.5 }, comp: { on: true, thr: -18, ratio: 2.5, attack: 10, release: 160 }, sat: { on: true, type: 'tube', drive: 6, mix: 0.4 }, reverb: { on: true, type: 'studio', mix: 0.18 } } },
  { id: 'v-rock', label: 'Voix rock', for: [V, 'take'], fx: { gate: { on: true, thr: -50 }, deess: { on: true, amount: 0.4 }, eq: { on: true, lowcut: 110, mid: 3, midF: 2000, high: 2 }, comp: { on: true, thr: -24, ratio: 6, attack: 3, release: 90, makeup: 4 }, sat: { on: true, type: 'overdrive', drive: 8, tone: 7000, mix: 0.35 }, delay: { on: true, type: 'slap', fb: 0.1, mix: 0.16 }, reverb: { on: true, type: 'room', mix: 0.14 } } },
  { id: 'v-air', label: 'Voix aérienne (ballade)', for: [V, 'take'], fx: { gate: { on: true, thr: -58 }, deess: { on: true, amount: 0.5 }, eq: { on: true, lowcut: 90, mid: -1.5, midF: 400, high: 1.5, air: 4.5 }, comp: { on: true, thr: -20, ratio: 3, attack: 8, release: 150 }, mod: { on: true, type: 'double', mix: 0.3 }, delay: { on: true, type: 'pingpong', sync: '1/4', fb: 0.35, mix: 0.13 }, reverb: { on: true, type: 'hall', size: 1.2, mix: 0.32 } } },
  { id: 'v-church', label: 'Chorale à l’église', for: [V, 'take', 'backing'], fx: { eq: { on: true, lowcut: 120, air: 2 }, comp: { on: true, thr: -18, ratio: 2 }, reverb: { on: true, type: 'church', mix: 0.42 } } },
  { id: 'v-radio', label: 'Voix radio / téléphone', for: [V, 'take'], fx: { eq: { on: true, lowcut: 450, mid: 6, midF: 1600, highcut: 3600 }, comp: { on: true, thr: -26, ratio: 8, attack: 2, release: 60, makeup: 6 }, sat: { on: true, type: 'dist', drive: 6, tone: 4000, mix: 0.4 } } },
  // autotune
  { id: 't-pop', label: 'Autotune pop (discret)', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 0.8, speed: 45 }, gate: { on: true, thr: -55 }, deess: { on: true, amount: 0.45 }, eq: { on: true, lowcut: 90, mid: -2, midF: 350, high: 2, air: 3 }, comp: { on: true, thr: -20, ratio: 3.5, attack: 6, release: 120 }, reverb: { on: true, type: 'plate', mix: 0.18 } } },
  { id: 't-robot', label: 'Autotune robot (effet T-Pain)', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 1, speed: 0 }, gate: { on: true, thr: -50 }, eq: { on: true, lowcut: 100, high: 2, air: 3 }, comp: { on: true, thr: -22, ratio: 4 }, delay: { on: true, type: 'pingpong', sync: '1/8', fb: 0.2, mix: 0.1 }, reverb: { on: true, type: 'plate', mix: 0.2 } } },
  { id: 't-harm', label: 'Autotune + harmonie (tierce)', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 0.9, speed: 25, harm: 3, harmMix: 0.55 }, gate: { on: true, thr: -52 }, eq: { on: true, lowcut: 90, air: 3 }, comp: { on: true, thr: -20, ratio: 3 }, mod: { on: true, type: 'double', mix: 0.25 }, reverb: { on: true, type: 'hall', mix: 0.25 } } },
  { id: 't-octave', label: 'Voix doublée à l’octave', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 0.6, speed: 40, harm: -12, harmMix: 0.45 }, comp: { on: true, thr: -20, ratio: 3 }, reverb: { on: true, type: 'plate', mix: 0.2 } } },
  { id: 't-giant', label: 'Voix de géant', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 0, speed: 0, shift: -7 }, eq: { on: true, low: 3 }, reverb: { on: true, type: 'church', mix: 0.25 } } },
  { id: 't-elf', label: 'Voix de lutin', for: [V, 'take'], tune: true, fx: { tune: { on: true, strength: 0, speed: 0, shift: 7 }, reverb: { on: true, type: 'room', mix: 0.15 } } },
  // guitares
  { id: 'g-acou', label: 'Guitare acoustique', for: [G, 'take'], fx: { eq: { on: true, lowcut: 80, low: -2, mid: -2.5, midF: 280, high: 2, air: 2.5 }, comp: { on: true, thr: -18, ratio: 3, attack: 12, release: 160 }, width: { on: true, amount: 1.3 }, reverb: { on: true, type: 'studio', mix: 0.18 } } },
  { id: 'g-clean', label: 'Guitare électrique claire', for: [G, 'take'], fx: { eq: { on: true, lowcut: 90, mid: 1.5, midF: 900, high: 1.5 }, comp: { on: true, thr: -20, ratio: 3, attack: 5 }, mod: { on: true, type: 'chorus', rate: 0.7, depth: 0.45, mix: 0.35 }, delay: { on: true, type: 'stereo', sync: '1/8.', fb: 0.25, mix: 0.12 }, reverb: { on: true, type: 'spring', mix: 0.25 } } },
  { id: 'g-crunch', label: 'Guitare crunch', for: [G, 'take'], fx: { eq: { on: true, lowcut: 100, mid: 2, midF: 800 }, sat: { on: true, type: 'overdrive', drive: 14, tone: 4800, mix: 1 }, delay: { on: true, type: 'slap', mix: 0.12 }, reverb: { on: true, type: 'room', mix: 0.15 } } },
  { id: 'g-lead', label: 'Guitare solo', for: [G, 'take'], fx: { eq: { on: true, lowcut: 110, mid: 2.5, midF: 1200 }, sat: { on: true, type: 'dist', drive: 20, tone: 5200, mix: 1 }, delay: { on: true, type: 'pingpong', sync: '1/4', fb: 0.38, mix: 0.2 }, reverb: { on: true, type: 'hall', mix: 0.2 } } },
  // piano
  { id: 'p-concert', label: 'Piano de concert', for: [P, 'take'], fx: { eq: { on: true, lowcut: 35, mid: -1.5, midF: 300, high: 1.5, air: 1 }, comp: { on: true, thr: -16, ratio: 2, attack: 15, release: 200 }, width: { on: true, amount: 1.2 }, reverb: { on: true, type: 'hall', mix: 0.22 } } },
  { id: 'p-pop', label: 'Piano pop brillant', for: [P, 'take'], fx: { eq: { on: true, lowcut: 60, low: -1, mid: -2, midF: 400, high: 3, air: 2 }, comp: { on: true, thr: -20, ratio: 3.5, attack: 8 }, reverb: { on: true, type: 'plate', mix: 0.16 } } },
  // basse, batterie
  { id: 'b-round', label: 'Basse ronde', for: [B], fx: { eq: { on: true, lowcut: 35, low: 2, mid: -2, midF: 400, high: 1 }, comp: { on: true, thr: -22, ratio: 4, attack: 12, release: 180 }, sat: { on: true, type: 'tube', drive: 5, mix: 0.3 } } },
  { id: 'd-punch', label: 'Batterie punchy', for: [D], fx: { eq: { on: true, low: 2, mid: -3, midF: 420, high: 2.5 }, comp: { on: true, thr: -20, ratio: 4, attack: 15, release: 100 }, sat: { on: true, type: 'tape', drive: 5, mix: 0.4 }, reverb: { on: true, type: 'room', mix: 0.12 } } },
  // pour tout
  { id: 'x-lofi', label: 'Lo-fi (vieux disque)', for: [], fx: { eq: { on: true, lowcut: 150, highcut: 6000 }, sat: { on: true, type: 'lofi', drive: 10, tone: 3600, mix: 1 }, mod: { on: true, type: 'vibrato', rate: 0.08, depth: 0.35, mix: 1 }, comp: { on: true, thr: -22, ratio: 4 } } },
  { id: 'x-space', label: 'Espace (nappe planante)', for: [], fx: { eq: { on: true, lowcut: 120 }, delay: { on: true, type: 'pingpong', sync: '1/4.', fb: 0.45, mix: 0.2 }, reverb: { on: true, type: 'nappe', mix: 0.4 } } },
];

/** Applique un préréglage (les effets absents du préréglage sont éteints). Garde l'état général. */
export function applyPresetFx(id) {
  const p = PRESETS.find((x) => x.id === id);
  const fx = clone(DEFAULT_FX);
  fx.preset = id || '';
  if (p) for (const [k, v] of Object.entries(p.fx)) Object.assign(fx[k], v);
  return fx;
}

// ───────────────────────────────────────────────── réverbérations calculées ──

const irCache = new Map();

/** Réponse impulsionnelle stéréo (AudioBuffer). size : 0,3..3 (longueur), damp : 0..1, width : 0..1,5 */
export function reverbIR(type, { size = 1, damp = 0.5, width = 1 } = {}, sr = 48000) {
  const key = [type, size.toFixed(2), damp.toFixed(2), width.toFixed(2), sr].join('|');
  if (irCache.has(key)) return irCache.get(key);
  const pr = buildIR(type, size, damp, width, sr).catch((e) => { irCache.delete(key); throw e; });
  irCache.set(key, pr);
  if (irCache.size > 24) irCache.delete(irCache.keys().next().value);
  return pr;
}

function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296); }; }

async function buildIR(type, size, damp, width, sr) {
  const T = REVERBS[type] || REVERBS.hall;
  let L, R;
  if (T.special === 'spring') [L, R] = springIR(size, damp, sr);
  else {
    [L, R] = await diffuseIR(T, size, damp, sr);
    if (T.special === 'reverse') {
      // on garde ~1,6 s, on inverse, et on adoucit le début
      const n = Math.min(L.length, Math.round(sr * 1.6 * clamp(size, 0.5, 2)));
      L = L.slice(0, n).reverse(); R = R.slice(0, n).reverse();
      const f = Math.round(sr * 0.25);
      for (let i = 0; i < f; i++) { const g = (i / f) ** 2; L[i] *= g; R[i] *= g; }
      const e = Math.round(sr * 0.01);
      for (let i = 0; i < e; i++) { const g = i / e; L[n - 1 - i] *= g; R[n - 1 - i] *= g; }
    }
  }
  // largeur stéréo (milieu / côtés)
  for (let i = 0; i < L.length; i++) {
    const m = (L[i] + R[i]) * 0.5, s = (L[i] - R[i]) * 0.5 * width;
    L[i] = m + s; R[i] = m - s;
  }
  // même niveau perçu quelle que soit la réverbe : énergie normalisée
  let e = 0;
  for (let i = 0; i < L.length; i++) e += L[i] * L[i] + R[i] * R[i];
  const k = e > 0 ? Math.sqrt(2 / e) * 0.62 : 1;
  const buf = new AudioBuffer({ length: L.length, numberOfChannels: 2, sampleRate: sr });
  for (let i = 0; i < L.length; i++) { L[i] *= k; R[i] *= k; }
  buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  return buf;
}

/** Queue diffuse : bruit décorrélé G/D découpé en 8 bandes, chacune avec son temps d'extinction. */
async function diffuseIR(T, size, damp, sr) {
  const rt = T.rt * clamp(size, 0.25, 3);
  const dampK = Math.pow(T.damp, damp * 2);        // 0 → brillant ; 1 → très amorti
  const att = T.att * Math.sqrt(clamp(size, 0.3, 3));
  const onset = (T.spread || 0) * 0.45;
  const len = Math.min(Math.round(sr * (onset + att + rt * 1.25 * Math.max(1, T.bass || 1) + 0.05)), sr * 16);
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const oc = new OAC(2, len, sr);
  const edges = [150, 400, 900, 1900, 3800, 7000, 12000].filter((f) => f < sr * 0.45);
  const merger = oc.createChannelMerger(2);
  merger.connect(oc.destination);
  const R1 = rng(0x9e3779b9 ^ Math.round(rt * 1000));
  for (let c = 0; c < 2; c++) {
    const nb = oc.createBuffer(1, len, sr);
    const d = nb.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = R1() * 2 - 1;
    const src = oc.createBufferSource(); src.buffer = nb;
    for (let b = 0; b <= edges.length; b++) {
      const lo = b ? edges[b - 1] : 0, hi = b < edges.length ? edges[b] : 0;
      const fc = lo && hi ? Math.sqrt(lo * hi) : lo ? Math.min(lo * 1.8, sr * 0.45) : 70;
      let node = src;
      const filt = (t, f) => { for (let k = 0; k < 2; k++) { const q = oc.createBiquadFilter(); q.type = t; q.frequency.value = f; q.Q.value = Math.SQRT1_2; node.connect(q); node = q; } };
      if (lo) filt('highpass', lo);
      if (hi) filt('lowpass', hi);
      // temps d'extinction de la bande
      let m = 1;
      if (fc < 500) m = 1 + ((T.bass || 1) - 1) * clamp(Math.log2(500 / fc) / 2.3, 0, 1);
      if (fc > 1000) m = Math.pow(dampK, Math.log2(fc / 1000));
      const rtb = Math.max(0.06, rt * m);
      // les toutes premières bandes aiguës des grandes salles sont un peu plus faibles (absorption de l'air)
      const lvl = fc > 8000 ? 0.75 : 1;
      const g = oc.createGain();
      g.gain.setValueAtTime(0, 0);
      if (onset > 0) g.gain.setValueAtTime(0, onset);
      g.gain.linearRampToValueAtTime(lvl, onset + att);
      g.gain.exponentialRampToValueAtTime(lvl * 0.001, onset + att + rtb);
      g.gain.exponentialRampToValueAtTime(lvl * 0.000001, onset + att + rtb * 2);
      node.connect(g).connect(merger, 0, c);
    }
    src.start(0);
  }
  const out = await oc.startRendering();
  const L = out.getChannelData(0).slice(), R = out.getChannelData(1).slice();
  // réflexions premières : échos discrets sur les murs, de plus en plus serrés et sombres
  if (T.er > 0 && T.spread > 0) {
    const R2 = rng(0x1234567 ^ Math.round(T.spread * 1e5));
    const n = Math.round(10 + T.spread * 140);
    const spread = T.spread * Math.sqrt(clamp(size, 0.3, 3));
    for (let k = 0; k < n; k++) {
      const t = 0.0025 + spread * Math.pow((k + R2()) / n, 0.75);
      const i0 = Math.round(t * sr);
      if (i0 >= len - 8) continue;
      const g = T.er * Math.pow(0.9, k * 12 / n) * (0.55 + 0.45 * R2()) * (R2() < 0.5 ? -1 : 1);
      const pan = R2();
      const gl = g * Math.cos(pan * Math.PI / 2) * 1.2, gr = g * Math.sin(pan * Math.PI / 2) * 1.2;
      // petit noyau passe-bas, plus large pour les réflexions tardives (murs qui absorbent l'aigu)
      const w = 1 + Math.round((k / n) * 4);
      for (let j = -w; j <= w; j++) {
        const kk = (w + 1 - Math.abs(j)) / ((w + 1) * (w + 1));
        L[i0 + j] += gl * kk; R[i0 + j] += gr * kk;
      }
    }
  }
  // une pointe de modulation lente sur la queue : évite le côté « métallique » des longues réverbes
  if (T.rt > 1.2) {
    const R3 = rng(77);
    let ph = R3() * 6.28, ph2 = R3() * 6.28;
    const w1 = (2 * Math.PI * 0.7) / sr, w2 = (2 * Math.PI * 0.53) / sr;
    for (let i = 0; i < len; i++) { L[i] *= 1 + 0.04 * Math.sin(ph + i * w1); R[i] *= 1 + 0.04 * Math.sin(ph2 + i * w2); }
  }
  return [L, R];
}

/** Réverbe à ressort : échos répétés et dispersifs (« chirp » qui descend), bande passante d'ampli. */
function springIR(size, damp, sr) {
  const rt = 1.7 * clamp(size, 0.3, 2.5);
  const len = Math.round(sr * (rt * 1.2 + 0.1));
  const L = new Float32Array(len), R = new Float32Array(len);
  const rnd = rng(4242);
  // un « chirp » dispersif (les aigus arrivent avant les graves dans un ressort)
  const cl = Math.round(sr * 0.028);
  const chirp = new Float32Array(cl);
  let ph = 0;
  for (let i = 0; i < cl; i++) {
    const x = i / cl;
    const f = 4200 * Math.pow(220 / 4200, x);
    ph += (2 * Math.PI * f) / sr;
    chirp[i] = Math.sin(ph) * Math.sin(Math.PI * x) * (1 - 0.6 * x);
  }
  for (const [out, T0] of [[L, 0.0335], [R, 0.0371]]) {
    for (let k = 0; ; k++) {
      const t = 0.004 + k * T0 * (1 + 0.02 * (rnd() - 0.5));
      const i0 = Math.round(t * sr);
      if (i0 + cl >= len) break;
      const g = Math.pow(10, (-3 * t) / rt) * (k % 2 ? -0.85 : 1);
      const blur = 1 + Math.floor(k * (0.4 + damp * 0.8));
      for (let i = 0; i < cl; i++) {
        let v = 0;
        for (let j = 0; j < blur && i - j >= 0; j++) v += chirp[i - j];
        out[i0 + i] += (g * v) / blur;
      }
    }
    // une queue de diffusion légère
    for (let i = 0; i < len; i++) out[i] += (rnd() * 2 - 1) * 0.08 * Math.pow(10, (-3 * (i / sr)) / (rt * 0.8));
  }
  // bande passante d'un ampli (≈ 100 Hz – 5 kHz)
  for (const a of [L, R]) {
    let lp = 0, hp = 0, prev = 0;
    const al = 1 - Math.exp((-2 * Math.PI * 4500) / sr), ah = Math.exp((-2 * Math.PI * 110) / sr);
    for (let i = 0; i < len; i++) {
      lp += al * (a[i] - lp);
      hp = ah * (hp + lp - prev); prev = lp;
      a[i] = hp;
    }
  }
  return [L, R];
}

// ─────────────────────────────────────────────────────────── saturation ──

const curveCache = new Map();
function satCurve(type, drive) {
  const bits = type === 'lofi' ? Math.round(clamp(14 - drive / 2.5, 4, 14)) : 0;
  const key = type + bits;
  if (curveCache.has(key)) return curveCache.get(key);
  const n = 8192, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    let y;
    switch (type) {
      case 'tube': y = x >= 0 ? Math.tanh(2.4 * x) / Math.tanh(2.4) : -(1 - Math.exp(3.2 * x)) / (1 - Math.exp(-3.2)) * 0.92; break;
      case 'overdrive': y = Math.atan(5 * x) / Math.atan(5); break;
      case 'dist': y = Math.sign(x) * (1 - Math.exp(-7 * Math.abs(x))) / (1 - Math.exp(-7)); break;
      case 'fuzz': y = Math.tanh(18 * (x + 0.04)) * 0.98; break;
      case 'lofi': { const s = 2 ** bits / 2; y = Math.round(x * s) / s; break; }
      default: y = Math.tanh(1.8 * x) / Math.tanh(1.8);
    }
    c[i] = y;
  }
  curveCache.set(key, c);
  return c;
}
const SAT_SLOPE = { tape: 1.9, tube: 2.4, overdrive: 3.6, dist: 7, fuzz: 18, lofi: 1 };

// ─────────────────────────────────────────────────────────────── chaîne ──

/**
 * Chaîne d'effets d'une piste. ctx : AudioContext ou OfflineAudioContext.
 * opts.worklet : le module fx-worklet.js est chargé dans ce contexte.
 * opts.info() → { key: {pc, minor} | null, bpm }
 */
export class FxChain {
  constructor(ctx, { worklet = false, info = () => ({}), onLatency = null, onMeter = null, wetOnly = false } = {}) {
    this.ctx = ctx;
    // écoute en direct « effets seulement » : la voix directe passe par la carte son (sans retard),
    // on ne renvoie que ce qui s'ajoute (réverbe, écho, harmonie, doubleur)
    this.wetOnly = wetOnly;
    this.worklet = worklet;
    this.info = info;
    this.onLatency = onLatency;
    this.onMeter = onMeter;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.fx = normFx(null);
    this.u = {};           // unités construites
    this._sig = '';
    this.latency = 0;
    this.compRed = 0;
    this.input.connect(this.output);
  }

  /** Applique des réglages (complets ou partiels). */
  set(fx) {
    this.fx = normFx(fx);
    const f = this.fx;
    const on = (k) => f.on !== false && f[k].on;
    const sig = [
      this.wetOnly, on('tune') && this.worklet && (this.wetOnly ? +f.tune.harm || 0 : 1), (on('gate') || on('deess')) && this.worklet, on('eq'), on('comp'),
      on('sat') && f.sat.type, on('mod') && f.mod.type, on('width'), on('delay') && f.delay.type, on('reverb'),
    ].join(',');
    if (sig !== this._sig) { this._sig = sig; this._wire(); }
    this._params();
    return this;
  }

  _wire() {
    const f = this.fx, ctx = this.ctx;
    const on = (k) => f.on !== false && f[k].on;
    // tout débrancher
    try { this.input.disconnect(); } catch { /* */ }
    for (const u of Object.values(this.u)) { try { u.out.disconnect(); } catch { /* */ } }
    if (this.u.post) { try { this.u.post.disconnect(); } catch { /* */ } }
    // série
    const chain = [];
    const wet = this.wetOnly;
    if (on('tune') && this.worklet && !wet) chain.push(this._unit('tune'));
    if ((on('gate') || on('deess')) && this.worklet) chain.push(this._unit('dyn'));
    if (on('eq')) chain.push(this._unit('eq'));
    if (on('comp')) chain.push(this._unit('comp'));
    if (on('sat')) chain.push(this._unit('sat', f.sat.type));
    if (on('mod')) chain.push(this._unit('mod', f.mod.type));
    if (on('width')) chain.push(this._unit('width'));
    let node = this.input;
    for (const u of chain) { node.connect(u.in); node = u.out; }
    // parallèle : direct + écho + réverbe
    if (!this.u.post) this.u.post = ctx.createGain();
    const post = this.u.post;
    node.connect(post);
    if (!wet) post.connect(this.output);
    else {
      // harmonie seule (la voix corrigée arriverait en retard), et la part « mouillée » de la modulation
      if (on('tune') && this.worklet && +f.tune.harm) { const t = this._unit('tune'); this.input.connect(t.in); t.out.connect(this.output); }
      if (this.u.mod && on('mod') && ['chorus', 'double', 'flanger'].includes(f.mod.type)) this.u.mod.out.connect(this.output);
    }
    if (on('delay')) {
      const d = this._unit('delay', f.delay.type);
      post.connect(d.in);
      d.out.connect(this.output);
      if (on('reverb')) d.out.connect(this._unit('reverb').in);
    }
    if (on('reverb')) {
      const r = this._unit('reverb');
      post.connect(r.in);
      r.out.connect(this.output);
    }
    const lat = on('tune') && this.worklet && !wet ? this.u.tune?.latency || 0.04 : 0;
    if (lat !== this.latency) { this.latency = lat; this.onLatency?.(lat); }
  }

  _unit(name, variant = '') {
    const id = name;
    const have = this.u[id];
    if (have && have.variant === variant) return have;
    if (have) this._kill(have);
    const u = this['_mk_' + name](variant);
    this._fresh = true;
    u.variant = variant;
    this.u[id] = u;
    return u;
  }

  _kill(u) {
    for (const o of u.lfos || []) { try { o.stop(); } catch { /* */ } }
    for (const n of u.nodes || []) { try { n.disconnect(); } catch { /* */ } }
    try { u.out.disconnect(); } catch { /* */ }
    try { u.in.disconnect(); } catch { /* */ }
  }

  destroy() {
    for (const u of Object.values(this.u)) if (u.in) this._kill(u);
    this.u = {};
    try { this.input.disconnect(); this.output.disconnect(); } catch { /* */ }
  }

  _lfo(freq, amount, target, nodes, lfos, type = 'sine') {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.value = amount;
    o.connect(g).connect(target);
    o.start();
    nodes.push(o, g); lfos.push(o);
    return { o, g };
  }

  // ── unités
  _tuneMsg() {
    const t = this.fx.tune, key = (this.info() || {}).key;
    let scale = t.scale;
    if (scale === 'auto') scale = key ? (key.minor ? 'minor' : 'major') : 'chrom';
    return { key: key?.pc ?? 0, scale, strength: t.strength, speed: t.speed / 1000, shift: t.shift, harm: +t.harm || 0, harmMix: t.harmMix, mix: t.mix, hum: t.hum, harmOnly: !!this.wetOnly };
  }

  _dynMsg() {
    const f = this.fx;
    return { gate: !!f.gate.on, gateThr: f.gate.thr, gateRange: -45, deess: f.deess.on ? f.deess.amount : 0, deessF: f.deess.freq };
  }

  _mk_tune() {
    // réglages passés à la création : en export (rendu hors temps réel), les messages arriveraient trop tard
    const n = new AudioWorkletNode(this.ctx, 'mmx-tune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { init: this._tuneMsg() } });
    const u = { in: n, out: n, node: n, latency: 0.04 };
    n.port.onmessage = (e) => { if (e.data?.dbg) (window.DBG ||= []).push(e.data.dbg); if (e.data?.latency) { u.latency = e.data.latency; if (this.latency) { this.latency = u.latency; this.onLatency?.(u.latency); } } };
    return u;
  }

  _mk_dyn() {
    const n = new AudioWorkletNode(this.ctx, 'mmx-dyn', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { init: this._dynMsg() } });
    n.port.onmessage = (e) => { this.meter = e.data; this.onMeter?.('dyn', e.data); };
    return { in: n, out: n, node: n };
  }

  _mk_eq() {
    const c = this.ctx;
    const bq = (type, f, q = Math.SQRT1_2) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const hp1 = bq('highpass', 10), hp2 = bq('highpass', 10);
    const low = bq('lowshelf', 110), mid = bq('peaking', 1000, 0.9), high = bq('highshelf', 6000), air = bq('highshelf', 14000);
    const ny = c.sampleRate / 2 - 200;
    const lp1 = bq('lowpass', Math.min(22000, ny)), lp2 = bq('lowpass', Math.min(22000, ny));
    const nodes = [hp1, hp2, low, mid, high, air, lp1, lp2];
    nodes.reduce((a, b) => a.connect(b));
    return { in: hp1, out: lp2, nodes, hp: [hp1, hp2], lp: [lp1, lp2], low, mid, high, air };
  }

  _mk_comp() {
    const c = this.ctx;
    const comp = c.createDynamicsCompressor();
    comp.knee.value = 8;
    const mk = c.createGain();
    comp.connect(mk);
    return { in: comp, out: mk, comp, mk, nodes: [comp, mk] };
  }

  _mk_sat(type) {
    const c = this.ctx;
    const inp = c.createGain(), out = c.createGain();
    const dry = c.createGain(), pre = c.createBiquadFilter(), drive = c.createGain(), sh = c.createWaveShaper(),
      dc = c.createBiquadFilter(), tone = c.createBiquadFilter(), wet = c.createGain();
    pre.type = 'highpass'; pre.frequency.value = { overdrive: 110, dist: 180, fuzz: 150 }[type] || 20;
    sh.curve = satCurve(type, this.fx.sat.drive);
    sh.oversample = '4x';
    dc.type = 'highpass'; dc.frequency.value = 18;
    tone.type = 'lowpass'; tone.Q.value = 0.5;
    inp.connect(dry).connect(out);
    inp.connect(pre).connect(drive).connect(sh).connect(dc).connect(tone).connect(wet).connect(out);
    return { in: inp, out, dry, drive, sh, tone, wet, type, nodes: [inp, dry, pre, drive, sh, dc, tone, wet] };
  }

  _mk_mod(type) {
    const c = this.ctx;
    const f = this.fx.mod;
    const inp = c.createGain(), out = c.createGain(), dry = c.createGain(), wet = c.createGain();
    const nodes = [inp, dry, wet], lfos = [];
    const u = { in: inp, out, dry, wet, nodes, lfos, type, lfoG: [] };
    inp.connect(dry).connect(out);
    if (type === 'tremolo') {
      const g = c.createGain(); g.gain.value = 1;
      inp.connect(g).connect(wet).connect(out);
      const l = this._lfo(f.rate * 6, 0.5, g.gain, nodes, lfos);
      u.lfoG.push([l, 'trem']); u.trem = g; nodes.push(g);
    } else if (type === 'phaser') {
      let n = inp;
      for (let k = 0; k < 6; k++) {
        const ap = c.createBiquadFilter(); ap.type = 'allpass'; ap.frequency.value = 800; ap.Q.value = 0.6;
        n.connect(ap); n = ap; nodes.push(ap); (u.aps ||= []).push(ap);
        const l = this._lfo(f.rate * 0.6, 600, ap.frequency, nodes, lfos, 'triangle');
        u.lfoG.push([l, 'ph']);
      }
      n.connect(wet).connect(out);
    } else {
      // lignes à retard modulées : chorus, doubleur, flanger, vibrato
      const m = c.createChannelMerger(2);
      const cfg = {
        chorus: [[0.018, 0.0035, 1], [0.023, 0.0035, 1.13]],
        double: [[0.024, 0.0016, 0.13], [0.037, 0.0016, 0.097]],
        flanger: [[0.005, 0.0028, 1], [0.0055, 0.0028, 1]],
        vibrato: [[0.008, 0.003, 1]],
      }[type] || [[0.02, 0.003, 1]];
      cfg.forEach(([base, depth, rmul], i) => {
        const dl = c.createDelay(0.1); dl.delayTime.value = base;
        inp.connect(dl);
        const l = this._lfo((type === 'double' ? 1 : f.rate) * rmul * (type === 'vibrato' ? 7 : 1), depth, dl.delayTime, nodes, lfos);
        u.lfoG.push([l, type, depth, rmul]);
        nodes.push(dl);
        if (type === 'flanger') {
          const fb = c.createGain(); fb.gain.value = 0.55; dl.connect(fb).connect(dl); nodes.push(fb);
        }
        if (cfg.length === 1) { dl.connect(m, 0, 0); dl.connect(m, 0, 1); } else dl.connect(m, 0, i);
      });
      m.connect(wet).connect(out);
      nodes.push(m);
    }
    return u;
  }

  _mk_width() {
    const c = this.ctx;
    const inp = c.createGain();
    inp.channelCount = 2; inp.channelCountMode = 'explicit'; inp.channelInterpretation = 'speakers';
    const sp = c.createChannelSplitter(2), mg = c.createChannelMerger(2);
    const mid = c.createGain(), side = c.createGain(), sideAmt = c.createGain();
    const lM = c.createGain(), rM = c.createGain(), lS = c.createGain(), rS = c.createGain(), sideNeg = c.createGain();
    lM.gain.value = 0.5; rM.gain.value = 0.5; lS.gain.value = 0.5; rS.gain.value = -0.5; sideNeg.gain.value = -1;
    inp.connect(sp);
    sp.connect(lM, 0); sp.connect(rM, 1); sp.connect(lS, 0); sp.connect(rS, 1);
    lM.connect(mid); rM.connect(mid); lS.connect(side); rS.connect(side);
    side.connect(sideAmt);
    mid.connect(mg, 0, 0); mid.connect(mg, 0, 1);
    sideAmt.connect(mg, 0, 0); sideAmt.connect(sideNeg).connect(mg, 0, 1);
    return { in: inp, out: mg, sideAmt, nodes: [inp, sp, mg, mid, side, sideAmt, lM, rM, lS, rS, sideNeg] };
  }

  _mk_delay(type) {
    const c = this.ctx;
    const inp = c.createGain(), out = c.createGain();
    const send = c.createGain();
    const hp = c.createBiquadFilter(), lp = c.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 250; lp.type = 'lowpass';
    const fb = c.createGain();
    const m = c.createChannelMerger(2);
    const nodes = [inp, send, hp, lp, fb, m], lfos = [];
    inp.connect(send);
    const dl = c.createDelay(4), dr = c.createDelay(4);
    nodes.push(dl, dr);
    const u = { in: inp, out, send, dl, dr, fb, lp, hp, nodes, lfos, type };
    if (type === 'pingpong') {
      const mono = c.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit'; nodes.push(mono);
      send.connect(mono).connect(dl);
      dl.connect(dr);
      dr.connect(hp).connect(lp).connect(fb).connect(dl);
      dl.connect(m, 0, 0); dr.connect(m, 0, 1);
    } else {
      send.connect(dl);
      dl.connect(hp).connect(lp).connect(fb).connect(dl);
      dl.connect(m, 0, 0); dl.connect(m, 0, 1);
      if (type === 'tape') this._lfo(0.9, 0.0012, dl.delayTime, nodes, lfos);
    }
    m.connect(out);
    return u;
  }

  _mk_reverb() {
    const c = this.ctx;
    const inp = c.createGain(), send = c.createGain(), pre = c.createDelay(0.5), conv = c.createConvolver(),
      hp = c.createBiquadFilter(), lp = c.createBiquadFilter(), out = c.createGain();
    conv.normalize = false;
    hp.type = 'highpass'; lp.type = 'lowpass';
    inp.connect(send).connect(pre).connect(conv).connect(hp).connect(lp).connect(out);
    return { in: inp, out, send, pre, conv, hp, lp, nodes: [inp, send, pre, conv, hp, lp], irKey: '' };
  }

  // ── réglages des paramètres
  _params() {
    const f = this.fx, c = this.ctx, now = c.currentTime;
    const instant = this._fresh || !(c instanceof AudioContext);
    this._fresh = false;
    const set = (p, v, tc = 0.03) => { if (!p || !isFinite(v)) return; if (instant) { p.cancelScheduledValues(0); p.value = v; } else p.setTargetAtTime(v, now, tc); };
    const info = this.info() || {};
    const u = this.u;
    if (u.tune) u.tune.node.port.postMessage(this._tuneMsg());
    if (u.dyn) u.dyn.node.port.postMessage(this._dynMsg());
    if (u.eq) {
      const e = f.eq, ny = c.sampleRate / 2 - 200;
      u.eq.hp.forEach((b) => set(b.frequency, e.lowcut > 0 ? e.lowcut : 10));
      u.eq.lp.forEach((b) => set(b.frequency, e.highcut > 0 ? Math.min(e.highcut, ny) : Math.min(22000, ny)));
      set(u.eq.low.gain, e.low); set(u.eq.mid.gain, e.mid); set(u.eq.mid.frequency, e.midF);
      set(u.eq.high.gain, e.high); set(u.eq.air.gain, e.air);
    }
    if (u.comp) {
      const k = f.comp;
      set(u.comp.comp.threshold, k.thr, 0.01); set(u.comp.comp.ratio, k.ratio, 0.01);
      set(u.comp.comp.attack, k.attack / 1000, 0.01); set(u.comp.comp.release, k.release / 1000, 0.01);
      // le compresseur du navigateur compense déjà le volume perdu : « makeup » = correction en plus
      set(u.comp.mk.gain, dbToGain(k.makeup ?? 0));
    }
    if (u.sat) {
      const s = f.sat;
      const g = dbToGain(s.drive);
      u.sat.sh.curve = satCurve(s.type, s.drive);
      set(u.sat.drive.gain, g);
      set(u.sat.tone.frequency, clamp(s.tone, 800, c.sampleRate / 2 - 200));
      const comp = 1 / Math.min(SAT_SLOPE[s.type] * g * 0.9, 4.5);
      set(u.sat.wet.gain, s.mix * Math.max(comp, 0.12) * (s.type === 'lofi' ? 1 : 1.15));
      set(u.sat.dry.gain, 1 - s.mix);
    }
    if (u.mod) {
      const m = f.mod, t = u.mod.type;
      const wetOnly = t === 'vibrato' || t === 'tremolo';
      set(u.mod.dry.gain, wetOnly || this.wetOnly ? 0 : 1 - m.mix * 0.5);
      set(u.mod.wet.gain, wetOnly ? 1 : m.mix);
      for (const [l, kind, depth, rmul] of u.mod.lfoG) {
        if (kind === 'trem') { set(l.o.frequency, m.rate * 6); set(l.g.gain, m.depth * 0.5); set(u.mod.trem.gain, 1 - m.depth * 0.5); }
        else if (kind === 'ph') { const a = 150 + m.depth * 900; set(l.o.frequency, m.rate * 0.6); set(l.g.gain, a); for (const ap of u.mod.aps) set(ap.frequency, a + 180); }
        else if (kind === 'double') set(l.g.gain, depth * (0.4 + m.depth));
        else { set(l.o.frequency, m.rate * rmul * (kind === 'vibrato' ? 7 : 1)); set(l.g.gain, depth * clamp(m.depth * 2, 0.05, 2)); }
      }
    }
    if (u.width) set(u.width.sideAmt.gain, f.width.amount);
    if (u.delay) {
      const d = f.delay, t = u.delay.type;
      let sec = d.time / 1000;
      const div = DELAY_SYNC[d.sync];
      if (t === 'slap') sec = 0.095;
      else if (div && info.bpm) sec = (60 / info.bpm) * div;
      sec = clamp(sec, 0.02, 2);
      set(u.delay.dl.delayTime, sec, 0.08);
      set(u.delay.dr.delayTime, sec, 0.08);
      set(u.delay.fb.gain, t === 'slap' ? Math.min(d.fb, 0.15) : clamp(d.fb, 0, 0.9));
      set(u.delay.lp.frequency, 1500 + d.tone * (t === 'tape' ? 4500 : 12000));
      set(u.delay.hp.frequency, t === 'tape' ? 300 : 180);
      set(u.delay.send.gain, d.mix * 1.4);
    }
    if (u.reverb) {
      const r = f.reverb, T = REVERBS[r.type] || REVERBS.hall;
      set(u.reverb.pre.delayTime, clamp((r.pre ?? T.pre) / 1000, 0, 0.45));
      set(u.reverb.hp.frequency, clamp(r.lowcut, 20, 1200));
      set(u.reverb.lp.frequency, clamp(1800 * Math.pow(10, r.bright * 1.05), 1500, c.sampleRate / 2 - 200));
      set(u.reverb.send.gain, r.mix * 1.15);
      const key = [r.type, r.size, r.damp, r.width].join('|');
      if (key !== u.reverb.irKey) {
        u.reverb.irKey = key;
        const rv = u.reverb;
        this._irReady = reverbIR(r.type, { size: r.size, damp: r.damp, width: r.width }, c.sampleRate)
          .then((buf) => { if (rv.irKey === key && this.u.reverb === rv) rv.conv.buffer = buf; })
          .catch((e) => console.warn('Réverbe', e));
      }
    }
  }

  /** Pour l'export : attend que la réverbe soit prête. */
  ready() { return this._irReady || Promise.resolve(); }

  /** Durée de traîne (réverbe + écho) à ajouter en fin d'export, en secondes. */
  tail() { return fxTail(this.fx); }

  /** Réduction de gain du compresseur (dB, négatif). */
  get reduction() { return this.u.comp?.comp.reduction ?? 0; }

  /** Courbe de l'égaliseur (dB) aux fréquences données, pour l'affichage. */
  eqResponse(freqs) {
    const out = new Float32Array(freqs.length);
    const e = this.u.eq;
    if (!e) return out;
    const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
    for (const b of e.nodes) {
      b.getFrequencyResponse(freqs, mag, ph);
      for (let i = 0; i < freqs.length; i++) out[i] += 20 * Math.log10(Math.max(mag[i], 1e-6));
    }
    return out;
  }
}
