// MusiMix — éditeur de tablatures : le modèle (aucun affichage ici).
// La partition est tenue comme de simples données (format JsonConverter d'alphaTab). Chaque modification copie
// seulement la mesure touchée : annuler / rétablir ne coûte presque rien. Règle d'or : une mesure modifiée est
// toujours juste (raccourcir ajoute un silence derrière, allonger prend la place de ce qui suit).

const Q = 960; // tics par noire (comme alphaTab)
export const DURS = [1, 2, 4, 8, 16, 32, 64];
/** Groupes irréguliers : [notes, à la place de]. */
export const TUPLETS = [[3, 2], [5, 4], [6, 4], [7, 4], [9, 8], [10, 8], [11, 8], [12, 8], [13, 8]];
const EPS = 0.5;

/** Accordages proposés, de la corde la plus aiguë à la plus grave (notes MIDI). */
export const TUNINGS = {
  guitar: [['Standard (Mi La Ré Sol Si Mi)', [64, 59, 55, 50, 45, 40]], ['Drop D (Ré grave)', [64, 59, 55, 50, 45, 38]], ['Un demi-ton plus bas', [63, 58, 54, 49, 44, 39]], ['Un ton plus bas', [62, 57, 53, 48, 43, 38]],
    ['DADGAD', [62, 57, 55, 50, 45, 38]], ['Open G (Sol)', [62, 59, 55, 50, 43, 38]], ['Open D (Ré)', [62, 57, 54, 50, 45, 38]], ['7 cordes', [64, 59, 55, 50, 45, 40, 35]]],
  bass: [['Standard (Mi La Ré Sol)', [43, 38, 33, 28]], ['Drop D (Ré grave)', [43, 38, 33, 26]], ['Un demi-ton plus bas', [42, 37, 32, 27]], ['5 cordes (Si grave)', [43, 38, 33, 28, 23]], ['6 cordes', [48, 43, 38, 33, 28, 23]]],
  uke: [['Standard (Sol Do Mi La)', [69, 64, 60, 67]], ['Sol grave', [69, 64, 60, 55]], ['Baryton (Ré Sol Si Mi)', [64, 59, 55, 50]]],
  banjo: [['Open G (Sol)', [62, 59, 55, 50, 67]]], mando: [['Standard (Sol Ré La Mi)', [76, 69, 62, 55]]],
};
export const familyOf = (tuning) => (tuning.join() === '62,59,55,50,67' ? 'banjo' : tuning.join() === '76,69,62,55' ? 'mando' : tuning.length === 4 && tuning[0] >= 60 ? 'uke' : tuning[0] <= 50 ? 'bass' : 'guitar');

/** Pistes que l'on peut créer. */
export const KINDS = [
  { id: 'steel', name: 'Guitare folk', prog: 25, tun: 'guitar' }, { id: 'nylon', name: 'Guitare classique', prog: 24, tun: 'guitar' },
  { id: 'clean', name: 'Guitare électrique', prog: 27, tun: 'guitar' }, { id: 'dist', name: 'Guitare saturée', prog: 30, tun: 'guitar' },
  { id: 'bass', name: 'Basse', prog: 33, tun: 'bass' }, { id: 'uke', name: 'Ukulélé', prog: 24, tun: 'uke' }, { id: 'drums', name: 'Batterie', drums: true },
  { id: 'piano', name: 'Piano', prog: 0, clefs: ['g2', 'f4'] }, { id: 'voice', name: 'Voix', prog: 52, clefs: ['g2'] }, { id: 'keys', name: 'Piano électrique', prog: 4, clefs: ['g2'] }, { id: 'organ', name: 'Orgue', prog: 16, clefs: ['g2'] },
  { id: 'violin', name: 'Violon', prog: 40, clefs: ['g2'] }, { id: 'cello', name: 'Violoncelle', prog: 42, clefs: ['f4'] }, { id: 'strings', name: 'Cordes (ensemble)', prog: 48, clefs: ['g2'] },
  { id: 'flute', name: 'Flûte', prog: 73, clefs: ['g2'] }, { id: 'sax', name: 'Saxophone', prog: 65, clefs: ['g2'] }, { id: 'trumpet', name: 'Trompette', prog: 56, clefs: ['g2'] }, { id: 'trombone', name: 'Trombone', prog: 57, clefs: ['f4'] },
  { id: 'banjo', name: 'Banjo', prog: 105, tun: 'banjo' }, { id: 'mando', name: 'Mandoline', prog: 25, tun: 'mando' },
];

/** Gammes affichables sur le manche et le clavier. */
export const SCALES = [
  { id: 'pmin', name: 'pentatonique mineure', iv: [0, 3, 5, 7, 10] }, { id: 'pmaj', name: 'pentatonique majeure', iv: [0, 2, 4, 7, 9] }, { id: 'blues', name: 'blues', iv: [0, 3, 5, 6, 7, 10] },
  { id: 'maj', name: 'majeure', iv: [0, 2, 4, 5, 7, 9, 11] }, { id: 'min', name: 'mineure naturelle', iv: [0, 2, 3, 5, 7, 8, 10] }, { id: 'harm', name: 'mineure harmonique', iv: [0, 2, 3, 5, 7, 8, 11] }, { id: 'mel', name: 'mineure mélodique', iv: [0, 2, 3, 5, 7, 9, 11] },
  { id: 'dor', name: 'dorienne', iv: [0, 2, 3, 5, 7, 9, 10] }, { id: 'phr', name: 'phrygienne', iv: [0, 1, 3, 5, 7, 8, 10] }, { id: 'lyd', name: 'lydienne', iv: [0, 2, 4, 6, 7, 9, 11] }, { id: 'mix', name: 'mixolydienne', iv: [0, 2, 4, 5, 7, 9, 10] }, { id: 'loc', name: 'locrienne', iv: [0, 1, 3, 5, 6, 8, 10] },
];

/** Éléments de batterie du pavé : [nom, numéro]. */
export const DRUMS = [['Grosse caisse', 36], ['Caisse claire', 38], ['Rimshot', 37], ['Charley fermé', 42], ['Charley ouvert', 46], ['Charley au pied', 44], ['Ride', 51], ['Cloche de ride', 53], ['Crash', 49], ['Crash 2', 57], ['Splash', 55], ['China', 52], ['Tom aigu', 48], ['Tom médium', 47], ['Tom grave', 45], ['Tom basse', 43]];

const NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const texNote = (m) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;

/** Partition vierge d'une piste (données), fabriquée par alphaTab pour avoir tous les champs attendus. */
export function blankScore(AT, kind, { title = '', artist = '', tempo = 120, num = 4, den = 4 } = {}) {
  const q = (s) => `"${String(s).replace(/["\\]/g, ' ')}"`, k = KINDS.find((x) => x.id === kind) || KINDS[0];
  const head = `\\title ${q(title)} \\artist ${q(artist)} \\tempo ${tempo} .\n\\track ${q(k.name)} `;
  const tex = k.drums
    // une mesure qui utilise chaque élément une fois : la piste garde ainsi la liste complète
    ? `${head}\\instrument percussion \\ts ${num} ${den} (${DRUMS.map((d) => d[1]).join(' ')}).4`
    : k.clefs ? `${head}\\instrument ${k.prog} ${k.clefs.map((c) => `\\staff{score} \\clef ${c} \\ts ${num} ${den} r.1`).join(' ')}`
    : `${head}\\staff{score tabs} \\tuning ${TUNINGS[k.tun][0][1].map(texNote).join(' ')} \\instrument ${k.prog} ${k.tun === 'bass' ? '\\clef f4 ' : ''}\\ts ${num} ${den} r.1`;
  const d = toData(AT, AT.importer.ScoreLoader.loadAlphaTex(tex, new AT.Settings()));
  const T = d.tracks[0], B = T.staves[0].bars[0];
  for (const st of T.staves) for (const b of st.bars) b.voices = [{ id: 0, beats: [rest(1)] }];
  T.shortname = short(k.name);
  if (k.drums) B.clef = 0; // clé de batterie
  return d;
}

/** Nom court, dans la marge de la partition. */
const short = (n) => { const w = n.trim().split(/\s+/); return n.length <= 8 ? n : w.length > 1 ? `${w[0][0]}. ${w.slice(1).join(' ')}`.slice(0, 9) : `${n.slice(0, 7)}.`; };

export const toData = (AT, score) => JSON.parse(AT.model.JsonConverter.scoreToJson(score));

const rest = (duration, dots = 0) => ({ notes: [], isempty: false, duration, dots, tupletnumerator: -1, tupletdenominator: -1, dynamics: 5, automations: [] });
const isRest = (b) => !b.notes?.length;
const EMPTY = () => ({ beats: [{ ...rest(1), isempty: true }] });
const used = (v) => v.beats.some((q) => !q.isempty);
const plainRest = (b) => isRest(b) && !b.isempty && !b.gracetype && !(b.tupletnumerator > 0 && b.tupletdenominator > 0) && !b.text && !b.chordid && !b.lyrics?.length;
const inTuplet = (b) => b.tupletnumerator > 0 && b.tupletdenominator > 0;
const isGrace = (b) => !!b.gracetype;
const rawTicks = (dur, dots) => { const t = dur > 0 ? (4 * Q) / dur : -dur * 4 * Q; return dots === 1 ? t * 1.5 : dots === 2 ? t * 1.75 : t; };

/** Durée d'un temps en tics ; un silence de ronde seul dans la mesure vaut toute la mesure. */
function ticks(b, voice, cap) {
  if (isGrace(b)) return 0;
  if (voice.beats.length === 1 && isRest(b) && (b.duration === 1 || b.isempty)) return cap;
  let t = rawTicks(b.duration, b.dots || 0);
  if (inTuplet(b)) t = (t * b.tupletdenominator) / b.tupletnumerator;
  return t;
}

/** Remplit `n` tics de silences, posés sur les temps forts. */
function fill(pos, n) {
  const out = [];
  while (n > 14) {
    const step = [3840, 1920, 960, 480, 240, 120, 60, 30, 15].find((s) => s <= n + EPS && Math.abs(pos / s - Math.round(pos / s)) < 0.01) || [3840, 1920, 960, 480, 240, 120, 60, 30, 15].find((s) => s <= n + EPS);
    out.push({ ...rest((4 * Q) / step), soft: true }); pos += step; n -= step; // soft : silence de remplissage, que l'on peut regrouper
  }
  return out;
}

/** La plus longue durée écrivable qui tient dans `n` tics. */
function longest(n) {
  for (const d of [1, 2, 4, 8, 16, 32, 64, 128, 256]) for (const p of [1, 0]) if (rawTicks(d, p) <= n + EPS) return [d, p];
  return [256, 0];
}

/** Groupe (triolet…) auquel appartient le temps i : [premier, dernier]. */
function group(beats, i) {
  const same = (a, b) => inTuplet(a) && a.tupletnumerator === b.tupletnumerator && a.tupletdenominator === b.tupletdenominator;
  let a = i; while (a > 0 && same(beats[a - 1], beats[i])) a--;
  for (let s = a; s <= i;) {
    let sum = 0, e = s, min = Infinity;
    for (; e < beats.length && same(beats[e], beats[i]); e++) {
      if (isGrace(beats[e])) continue;
      const one = (rawTicks(beats[e].duration, beats[e].dots || 0) * beats[e].tupletdenominator) / beats[e].tupletnumerator;
      sum += one; min = Math.min(min, one);
      const l = Math.log2(sum / 15); if (e > s && sum >= min * beats[i].tupletnumerator - 1 && Math.abs(l - Math.round(l)) < 0.001) break;
    }
    e = Math.min(e, beats.length - 1); while (e > s && !same(beats[e], beats[i])) e--;
    if (i <= e) return [s, e];
    s = e + 1;
  }
  return [i, i];
}

export class EditError extends Error {}

export class TabDoc {
  constructor(data) {
    this.d = data; this.cur = { t: 0, st: 0, v: 0, b: 0, i: 0, s: 1, p: 60 }; this.sel = null; this.past = []; this.next = []; this.rev = 0;
    let id = 0;
    for (const t of data.tracks) for (const s of t.staves) for (const b of s.bars) { id = Math.max(id, b.id || 0); for (const v of b.voices) { id = Math.max(id, v.id || 0); for (const x of v.beats) { id = Math.max(id, x.id || 0); for (const n of x.notes || []) id = Math.max(id, n.id || 0); } } }
    this.id = id + 1;
    for (const t of data.tracks) for (const st of t.staves) toPitched(t, st);
  }

  // ───────────────────────── lecture
  track(t = this.cur.t) { return this.d.tracks[t]; }
  sti(t = this.cur.t) { return Math.min(this.track(t).staves.length - 1, t === this.cur.t ? this.cur.st || 0 : 0); }
  staff(t = this.cur.t) { return this.track(t).staves[this.sti(t)]; }
  /** Ce qu'on écrit sur la piste : 'drums', 'strings' ou 'notes' (portée seule : piano, voix…). */
  kind(t = this.cur.t) { return this.isDrums(t) ? 'drums' : this.tuning(t).length ? 'strings' : 'notes'; }
  /** La voix choisie d'une mesure (vide si la mesure ne l'a pas). */
  voice(b = this.cur.b, t = this.cur.t) { return this.bar(t, b).voices[this.cur.v] || (this._empty ||= EMPTY()); }
  bar(t = this.cur.t, b = this.cur.b) { return this.staff(t).bars[b]; }
  get count() { return this.d.masterbars.length; }
  isDrums(t = this.cur.t) { return !!this.staff(t).ispercussion; }
  tuning(t = this.cur.t) { return this.staff(t).stringtuning?.tunings || []; }
  beats(b = this.cur.b, t = this.cur.t) { return this.voice(b, t).beats; }
  beat() { return this.beats()[this.cur.i]; }
  /** Note du curseur (corde s : 1 = la plus grave). */
  note() { const k = this.kind(), c = this.cur; return k === 'drums' ? null : this.beat()?.notes?.find((n) => (k === 'strings' ? n.string === c.s : this.pitch(n) === c.p)) || null; }
  /** Hauteur entendue (note MIDI). */
  pitch(n, t = this.cur.t) { const S = this.staff(t), T = this.tuning(t), tr = S.transpositionpitch || 0; return (n.string > 0 && T.length ? T[T.length - n.string] + n.fret + (S.capo || 0) : (n.octave || 0) * 12 + (n.tone || 0)) - tr; }

  cap(b, t = this.cur.t) {
    const m = this.d.masterbars[b], full = (m.timesignaturenumerator * 4 * Q) / m.timesignaturedenominator;
    if (!m.isanacrusis) return full;
    const v = this.staff(t).bars[b].voices[0], s = v.beats.reduce((n, x) => n + ticks(x, { beats: [0, 0] }, full), 0);
    return s || full;
  }
  startOf(i = this.cur.i, b = this.cur.b, t = this.cur.t) { const v = this.voice(b, t), c = this.cap(b, t); let p = 0; for (let k = 0; k < i; k++) p += ticks(v.beats[k], v, c); return p; }
  /** Temps présent à la fraction x (0 à 1) de la mesure : pour suivre la lecture. */
  beatAt(b, x, t = this.cur.t) {
    if (!this.bar(t, b)) return 0;
    const v = this.voice(b, t);
    const c = this.cap(b, t); let p = 0, r = 0;
    v.beats.forEach((q, k) => { if (p <= x * c + 1) r = k; p += ticks(q, v, c); });
    return r;
  }
  /** Mesures dont les temps ne font pas le compte (fichiers importés). */
  isOff(b, t = this.cur.t) { const c = this.cap(b, t); return this.staff(t).bars[b].voices.some((v, k) => (k === 0 || used(v)) && Math.abs(v.beats.reduce((n, x) => n + ticks(x, v, c), 0) - c) > 15); }

  // ───────────────────────── modification
  /** Une modification annulable. fn peut lever EditError : rien ne change alors. */
  edit(fn) {
    if (this._in) return fn() !== false; // action faite de plusieurs autres : une seule étape à annuler
    const d = this.d, cur = { ...this.cur }, sel = this.sel;
    this.d = { ...d, masterbars: [...d.masterbars], tracks: [...d.tracks] };
    let r;
    this._in = true;
    try { r = fn(); } catch (e) { this.d = d; this.cur = cur; this.sel = sel; throw e; } finally { this._in = false; }
    if (r === false) { this.d = d; this.cur = cur; return false; }
    this.clamp(); this.regroup();
    this.past.push({ d, cur }); if (this.past.length > 300) this.past.shift();
    this.next = []; this.rev++; this.clamp(); return true;
  }
  undo() { return this.swap(this.past, this.next); }
  redo() { return this.swap(this.next, this.past); }
  swap(a, b) { const x = a.pop(); if (!x) return false; b.push({ d: this.d, cur: { ...this.cur } }); this.d = x.d; this.cur = { ...x.cur }; this.rev++; this.clamp(); return true; }
  clamp() {
    const c = this.cur;
    c.t = Math.max(0, Math.min(c.t, this.d.tracks.length - 1)); c.b = Math.max(0, Math.min(c.b, this.count - 1));
    c.st = this.sti(); c.i = Math.max(0, Math.min(c.i, this.beats().length - 1));
    if (this.sel && this.sel.z[0] >= this.count) this.sel = null;
    c.s = Math.max(1, Math.min(c.s, this.tuning().length || 1));
  }

  ownTrack(t) { const T = this.d.tracks[t] = { ...this.d.tracks[t] }; T.staves = T.staves.map((s) => ({ ...s, bars: [...s.bars] })); return T; }
  /** Mesure prête à être modifiée : copiée, et juste. */
  ownBar(t = this.cur.t, b = this.cur.b) {
    const S = this.ownTrack(t).staves[this.sti(t)], k = this.cur.v, c = this.cap(b, t);
    // une deuxième voix : toutes les mesures de la portée en ont une (vide)
    while (S.bars.some((q) => q.voices.length <= k)) S.bars = S.bars.map((q) => (q.voices.length <= k ? { ...q, voices: [...q.voices, { id: this.uid(), beats: [{ ...rest(1), id: this.uid(), isempty: true }] }] } : q));
    const x = S.bars[b] = structuredClone(S.bars[b]), v = x.voices[k];
    if (!v.beats.length || !used(v)) v.beats = [{ ...rest(1), automations: v.beats[0]?.automations || [] }];
    for (const q of v.beats) q.isempty = false;
    const sum = v.beats.reduce((n, q) => n + ticks(q, v, c), 0);
    if (sum < c - 2 && !this.d.masterbars[b].isanacrusis) v.beats.push(...fill(sum, c - sum));
    return x;
  }
  ownVoice(b = this.cur.b) { return this.ownBar(this.cur.t, b).voices[this.cur.v]; }
  uid() { return this.id++; }
  /** Nuance courante : celle de la dernière note écrite avant le curseur. */
  dyn(x) { if (x.notes.length) return x.dynamics ?? 5; let p = this.prevOf(), k = 0; while (p && k++ < 64) { const q = this.beats(p[0])[p[1]]; if (q?.notes?.length) return q.dynamics ?? 5; p = this.prevOf(p[0], p[1]); } return 5; }

  /** Donne la durée voulue au temps i. max : ne prend pas plus que ces tics (sinon toute la fin de la mesure). */
  resize(v, i, cap, dur, dots, max = Infinity) {
    const B = v.beats, x = B[i];
    if (isGrace(x)) return;
    if (inTuplet(x)) {
      if (x.duration === dur && (x.dots || 0) === dots) return;
      throw new EditError('Cette note est dans un triolet : retire d’abord le triolet');
    }
    const have = ticks(x, v, cap), total = Math.max(cap, B.reduce((n, q) => n + ticks(q, v, cap), 0));
    let pos = 0; for (let k = 0; k < i; k++) pos += ticks(B[k], v, cap);
    const want = rawTicks(dur, dots);
    if (want > Math.min(max, total - pos) + EPS) throw new EditError('Pas la place : la mesure est trop courte pour cette durée ici');
    Object.assign(x, { duration: dur, dots }); delete x.soft;
    if (want < have - EPS) { B.splice(i + 1, 0, ...fill(pos + want, have - want)); return; }
    let need = want - have;
    while (need > EPS && B[i + 1]) {
      let e = i + 1; while (e < B.length - 1 && isGrace(B[e])) e++;
      const [, z] = inTuplet(B[e]) ? group(B, e) : [e, e];
      const got = B.slice(i + 1, z + 1).reduce((n, q) => n + ticks(q, v, cap), 0);
      const gone = B.splice(i + 1, z - i);
      // un changement d'instrument posé sur un temps avalé ne se perd pas
      for (const g of gone) if (g.automations?.length) x.automations = [...(x.automations || []), ...g.automations];
      if (got > need + EPS) B.splice(i + 1, 0, ...fill(pos + want, got - need));
      need -= got;
    }
  }

  /** Change la durée du temps du curseur. */
  setDuration(dur, dots = 0) {
    return this.edit(() => { const v = this.ownVoice(); this.resize(v, this.cur.i, this.cap(this.cur.b), dur, dots); });
  }

  /** Un silence devient un temps à la durée d'écriture, s'il y a la place (sinon il garde la sienne). */
  shape(v, dur, dots) {
    const i = this.cur.i, x = v.beats[i], cap = this.cap(this.cur.b);
    if (!isRest(x) || inTuplet(x) || isGrace(x)) return;
    let room = 0; for (let k = i; k < v.beats.length && isRest(v.beats[k]) && !inTuplet(v.beats[k]); k++) room += ticks(v.beats[k], v, cap);
    if (rawTicks(dur, dots) > room + EPS) [dur, dots] = longest(Math.min(room, ticks(x, v, cap)));
    this.resize(v, i, cap, dur, dots, room);
  }

  /** Pose une case sur une corde (la même case une deuxième fois l'enlève). */
  putFret(s, fret, dur, dots = 0, toggle = true) {
    return this.edit(() => {
      const v = this.ownVoice(), old = v.beats[this.cur.i].notes.find((n) => n.string === s);
      this.cur.s = s;
      const x = v.beats[this.cur.i];
      if (old && toggle && old.fret === fret && !old.istiedestination) { x.notes = x.notes.filter((n) => n !== old); return; }
      if (old) { Object.assign(old, { fret, istiedestination: false, isdead: false }); if (old.harmonictype === 1) old.harmonicvalue = fret; return; }
      this.shape(v, dur, dots); x.dynamics = this.dyn(x);
      x.notes = [...x.notes, { id: this.uid(), string: s, fret, dynamics: x.dynamics }];
    });
  }

  /** Numéro d'élément d'une note de batterie. */
  drumOf(n, t = this.cur.t) { const A = this.track(t).percussionarticulations || [], a = A.length ? A[n.percussionarticulation] : null; return a ? a.outputmidinumber : n.percussionarticulation; }

  toggleDrum(num, dur, dots, articulations) {
    return this.edit(() => {
      const v = this.ownVoice(), x = v.beats[this.cur.i], old = x.notes.find((n) => this.drumOf(n) === num);
      if (old) { x.notes = x.notes.filter((n) => n !== old); return; }
      this.shape(v, dur, dots);
      const T = this.track(); let A = T.percussionarticulations || [], k = num;
      if (A.length) {
        k = A.findIndex((a) => a.outputmidinumber === num);
        if (k < 0) { const a = articulations.find((q) => q.outputmidinumber === num); if (!a) throw new EditError('Élément inconnu'); k = A.length; T.percussionarticulations = A = [...A, a]; }
      }
      const taken = new Set(x.notes.map((n) => n.string)); let s = 1; while (taken.has(s)) s++;
      x.dynamics = this.dyn(x); x.notes = [...x.notes, { id: this.uid(), string: s, percussionarticulation: k, dynamics: x.dynamics }];
    });
  }

  /** Pose une note de portée (hauteur entendue) ; la même une deuxième fois l'enlève. */
  putPitch(m, dur, dots = 0, toggle = true) {
    return this.edit(() => {
      const v = this.ownVoice(), x = v.beats[this.cur.i], old = x.notes.find((n) => this.pitch(n) === m), w = m + (this.staff().transpositionpitch || 0);
      this.cur.p = m;
      if (old) { if (!toggle) return false; x.notes = x.notes.filter((n) => n !== old); return true; }
      if (w < 0 || w > 127) throw new EditError('Note hors de portée');
      this.shape(v, dur, dots); x.dynamics = this.dyn(x);
      x.notes = [...x.notes, { id: this.uid(), octave: Math.floor(w / 12), tone: w % 12, dynamics: x.dynamics }];
      return true;
    });
  }

  /** Efface la note du curseur, tout le temps, ou la sélection. Une note d'ornement vidée disparaît. */
  erase(all = false) {
    const x = this.beat(), n = this.note();
    if (this.sel) return this.edit(() => { this.eachBeat((q) => { q.notes = []; q.soft = true; }); this.tidy(); for (let b = this.sel.a[0], z = this.sel.z[0]; b <= z; b++) this.regroupBar(b, true); this.cur.b = this.sel.a[0]; this.cur.i = Math.min(this.sel.a[1], this.beats(this.cur.b).length - 1); this.sel = null; });
    if (!x) return false;
    // sur un silence : le regroupe avec ses voisins
    if (isRest(x) && !isGrace(x)) { const B = this.beats(); let i = this.cur.i; while (i > 0 && plainRest(B[i - 1]) && plainRest(B[i])) i--; return this.edit(() => { this.cur.i = i; return this.regroupBar(this.cur.b, true); }); }
    return this.edit(() => {
      const v = this.ownVoice(), q = v.beats[this.cur.i];
      q.notes = all || !n || this.isDrums() ? [] : q.notes.filter((m) => m.id !== n.id); if (!q.notes.length) q.soft = true;
      if (isGrace(q) && !q.notes.length) v.beats.splice(this.cur.i, 1);
      this.tidy();
    });
  }
  /** Regroupe les silences de remplissage voisins (jamais ceux écrits exprès) ; hard : tous. Une coupure reste au curseur. */
  regroupBar(b, hard = false, at = this.cur) {
    const { t, st, v: k } = at, S = this.d.tracks[t]?.staves[st], V = S?.bars[b]?.voices[k]; if (!V || V.beats.length < 2) return false;
    const cap = this.cap(b, t), ok = (x) => plainRest(x) && (hard || x.soft), here = t === this.cur.t && st === this.cur.st && k === this.cur.v && b === this.cur.b; let p = 0, i = 0, hit = false, B = V.beats;
    while (i < B.length) {
      if (!ok(B[i])) { p += ticks(B[i], V, cap); i++; continue; }
      let z = i, n = 0, c = null; for (; z < B.length && ok(B[z]); z++) { if (here && z === this.cur.i) c = n; n += ticks(B[z], V, cap); }
      if (z - i > 1 && n > 14) {
        const A = c ? fill(p, c) : [], N = [...A, ...fill(p + (c || 0), n - (c || 0))], one = i === 0 && z === B.length && N.length === 1;
        if (N.length < z - i) {
          N[0].automations = B[i].automations || []; N.forEach((x) => { x.id = this.uid(); if (hard) delete x.soft; }); if (one) N[0].duration = 1;
          B = [...B.slice(0, i), ...N, ...B.slice(z)];
          if (here) { if (c !== null) this.cur.i = i + A.length; else if (this.cur.i >= z) this.cur.i += N.length - (z - i); }
          z = i + N.length; hit = true;
        }
      }
      p += n; i = z;
    }
    if (!hit) return false;
    const keep = this.cur.st; this.cur.st = st; const W = this.ownBar(t, b); this.cur.st = keep; W.voices[k].beats = B; return true;
  }
  /** Après chaque action : la mesure du curseur, et celle d'où il vient. */
  regroup() { const c = this.cur, o = this._was; if (this.sel) return; if (o && (o.b !== c.b || o.t !== c.t || o.st !== c.st || o.v !== c.v) && o.b < this.count) this.regroupBar(o.b, false, o); this.regroupBar(c.b); this._was = { t: c.t, st: c.st, v: c.v, b: c.b }; }
  /** Prolonge la note du curseur (ou la dernière avant lui) sur les silences qui la suivent. */
  extend() {
    const B = this.beats(); let i = this.cur.i; while (i >= 0 && isRest(B[i])) i--; if (i < 0 || inTuplet(B[i])) return false;
    let z = i + 1; while (z < B.length && plainRest(B[z])) z++; if (z === i + 1) return false;
    return this.edit(() => {
      const v = this.ownVoice(), cap = this.cap(this.cur.b); let p = 0; for (let k = 0; k < i; k++) p += ticks(v.beats[k], v, cap);
      let n = 0; for (let k = i; k < z; k++) n += ticks(v.beats[k], v, cap);
      const x = v.beats[i], [d, o] = longest(n), L = Math.abs(rawTicks(d, o) - n) < 1 ? [rest(d, o)] : fill(p, n);
      const out = L.map((r, k) => (k ? { ...rest(r.duration, r.dots), id: this.uid(), dynamics: x.dynamics, notes: this.isDrums() ? [] : x.notes.map((m) => ({ ...unlink(structuredClone(m)), id: this.uid(), istiedestination: true })) } : { ...x, duration: r.duration, dots: r.dots }));
      v.beats.splice(i, z - i, ...out); this.cur.i = i; return true;
    });
  }
  /** Une deuxième voix sans note redevient vide. */
  tidy() { const k = this.cur.v; if (!k) return; const S = this.staff(); for (let b = this.sel?.a[0] ?? this.cur.b, z = this.sel?.z[0] ?? this.cur.b; b <= z; b++) { const v = S.bars[b].voices[k]; if (v && v.beats.every(isRest)) v.beats = [{ ...rest(1), id: this.uid(), isempty: true }]; } }

  // ───────────────────────── sélection de temps : { a: [mesure, rang], z: [mesure, rang] }
  select(b1, i1, b2, i2) { let a = [b1, i1], z = [b2, i2]; if (z[0] < a[0] || (z[0] === a[0] && z[1] < a[1])) [a, z] = [z, a]; this.sel = { a, z }; }
  selBars(a, z) { this.sel = { a: [a, 0], z: [z, this.beats(z).length - 1] }; }
  inSel(b, i) { const s = this.sel; return !!s && (b > s.a[0] || (b === s.a[0] && i >= s.a[1])) && (b < s.z[0] || (b === s.z[0] && i <= s.z[1])); }
  /** La sélection couvre-t-elle des mesures entières ? */
  whole() { const s = this.sel; return !!s && s.a[1] === 0 && s.z[1] >= this.beats(s.z[0]).length - 1; }
  /** Applique fn(temps, mesure, rang) à la sélection, ou au temps du curseur. */
  eachBeat(fn) {
    const s = this.sel, c = this.cur;
    for (let b = s ? s.a[0] : c.b, z = s ? s.z[0] : c.b; b <= z; b++) this.ownVoice(b).beats.forEach((x, i) => { if (s ? this.inSel(b, i) : i === c.i) fn(x, b, i); });
  }
  picked() { const s = this.sel, out = []; if (!s) return [this.beat()]; for (let b = s.a[0]; b <= s.z[0]; b++) this.beats(b).forEach((x, i) => { if (this.inSel(b, i)) out.push(x); }); return out; }

  toRest(dur, dots) {
    return this.edit(() => { const v = this.ownVoice(), x = v.beats[this.cur.i]; if (isRest(x)) this.shape(v, dur, dots); else x.notes = []; });
  }

  /** Coupe le temps en n notes égales (triolet par défaut), ou rassemble le groupe en un seul temps. */
  tuplet(n = 3, m = 2) {
    return this.edit(() => {
      const v = this.ownVoice(), B = v.beats, i = this.cur.i, x = B[i], cap = this.cap(this.cur.b);
      if (isGrace(x)) return false;
      if (inTuplet(x)) { this.ungroup(v, i, cap); return true; }
      const have = ticks(x, v, cap), d = (4 * Q) / have;
      if (Math.log2(d) % 1 || d * m > 256) throw new EditError('Un groupe irrégulier se fait sur une durée simple (blanche, noire, croche…), sans point');
      const p = { duration: d * m, dots: 0, tupletnumerator: n, tupletdenominator: m };
      B.splice(i, 1, { ...x, ...p }, ...Array.from({ length: n - 1 }, () => ({ ...rest(4), ...p })));
      return true;
    });
  }
  ungroup(v, i, cap) {
    const B = v.beats, [a, z] = group(B, i), n = B.slice(a, z + 1).reduce((q, y) => q + ticks(y, v, cap), 0), d = (4 * Q) / n;
    if (Math.abs(d - Math.round(d)) > 0.01 || Math.log2(Math.round(d)) % 1) throw new EditError('Ce groupe ne peut pas être rassemblé');
    const keep = B.slice(a, z + 1).find((y) => !isRest(y)) || B[a];
    B.splice(a, z - a + 1, { ...keep, automations: B[a].automations || [], duration: Math.round(d), dots: 0, tupletnumerator: -1, tupletdenominator: -1 });
    this.cur.i = a; return a;
  }

  /** Temps précédent : [mesure, rang] ou null. */
  prevOf(b = this.cur.b, i = this.cur.i) { return i > 0 ? [b, i - 1] : b > 0 ? [b - 1, this.beats(b - 1).length - 1] : null; }

  /** Notes visées dans un temps : celle du curseur, sinon toutes (toujours toutes dans une sélection). */
  aim(x) { const one = this.sel ? null : this.note(); return one ? x.notes.filter((n) => n.id === one.id) : x.notes; }

  /** Effet simple (table FX) : posé, ou enlevé s'il y est déjà partout. */
  effect(k, dur = 4, dots = 0) {
    if (k === 'tie') return this.tie(dur, dots);
    const F = FX[k]; if (!F) return false;
    const P = this.picked().filter((x) => !isRest(x));
    if (!P.length) throw new EditError('Pose d’abord une note');
    const same = (o) => JSON.stringify(o[F.k] ?? F.off) === JSON.stringify(F.on);
    const all = F.beat ? P.every(same) : P.every((x) => this.aim(x).every(same));
    return this.edit(() => this.eachBeat((x) => {
      if (isRest(x)) return;
      for (const o of F.beat ? [x] : this.aim(x)) { o[F.k] = all ? F.off : structuredClone(F.on); if (!all) F.set?.(o, x); }
    }));
  }
  /** L'effet est-il actif au curseur ? */
  has(k) {
    const F = FX[k], x = this.beat(); if (!x || isRest(x)) return false;
    if (k === 'tie') return !!(this.note() || x.notes[0])?.istiedestination;
    const o = F.beat ? x : this.note() || x.notes[0]; return JSON.stringify(o[F.k] ?? F.off) === JSON.stringify(F.on);
  }

  /** Courbe de bend (notes) ou de vibrato (temps) : points [position 0-60, quarts de ton]. type 0 : enlever. */
  curve(what, type, pts) {
    if (!this.picked().some((x) => !isRest(x))) throw new EditError('Pose d’abord une note');
    const P = pts.map(([offset, value]) => ({ offset, value }));
    return this.edit(() => this.eachBeat((x) => {
      if (isRest(x)) return;
      if (what === 'bend') for (const n of this.aim(x)) { n.bendtype = type; if (type) n.bendpoints = structuredClone(P); else delete n.bendpoints; }
      else { x.whammybartype = type; if (type) x.whammybarpoints = structuredClone(P); else delete x.whammybarpoints; }
    }));
  }
  trill(semi, speed = 32) {
    return this.edit(() => this.eachBeat((x) => { for (const n of this.aim(x)) { n.trillvalue = semi ? this.pitch(n) + (this.staff().transpositionpitch || 0) - (n.string > 0 ? this.staff().capo || 0 : 0) + semi : -1; n.trillspeed = speed; } }));
  }
  finger(hand, f) { return this.edit(() => this.eachBeat((x) => { for (const n of this.aim(x)) n[hand === 'left' ? 'lefthandfinger' : 'righthandfinger'] = f; })); }
  dynamics(d) { return this.edit(() => this.eachBeat((x) => { x.dynamics = d; for (const n of x.notes) n.dynamics = d; })); }
  fermata() {
    return this.edit(() => { const c = this.cur, m = { ...this.d.masterbars[c.b] }, F = { ...(m.fermata || {}) }, k = String(Math.round(this.startOf())); if (F[k]) delete F[k]; else F[k] = { type: 1, length: 1 }; if (Object.keys(F).length) m.fermata = F; else delete m.fermata; this.d.masterbars[c.b] = m; });
  }

  /** Note d'ornement avant le temps du curseur (sur : jouée sur le temps) ; sur un ornement : l'enlève. */
  grace(on = false) {
    const x = this.beat(); if (isGrace(x)) return this.edit(() => { this.ownVoice().beats.splice(this.cur.i, 1); });
    if (isRest(x)) throw new EditError('Pose d’abord la note, puis ajoute son ornement');
    return this.edit(() => {
      const v = this.ownVoice(), q = v.beats[this.cur.i], n = this.note() || q.notes[0], { id: _i, bendpoints: _b, ...c } = n;
      v.beats.splice(this.cur.i, 0, { ...rest(16), gracetype: on ? 1 : 2, dynamics: q.dynamics, notes: [{ id: this.uid(), string: c.string, fret: c.fret, octave: c.octave, tone: c.tone, percussionarticulation: c.percussionarticulation, dynamics: q.dynamics ?? 5 }].map((o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; }) });
    });
  }

  /** Décale les notes de n demi-tons (même corde si possible, sinon la voisine). */
  transpose(n) {
    return this.edit(() => {
      const T = this.tuning(), kind = this.kind(); if (kind === 'drums') throw new EditError('Une batterie ne se transpose pas');
      this.eachBeat((x) => {
        const N = this.aim(x), busy = new Set(x.notes.filter((m) => !N.includes(m)).map((m) => m.string));
        for (const m of [...N].sort((a, b) => (n > 0 ? b.string - a.string : a.string - b.string))) {
          if (kind === 'notes') { const w = m.octave * 12 + m.tone + n; if (w < 0 || w > 127) throw new EditError('Trop loin : une note sortirait du clavier'); m.octave = Math.floor(w / 12); m.tone = w % 12; continue; }
          const h = T[T.length - m.string] + m.fret + n;
          const o = [m.string, ...T.map((_, k) => T.length - k).filter((q) => q !== m.string).sort((a, b) => Math.abs(a - m.string) - Math.abs(b - m.string))].find((q) => !busy.has(q) && h - T[T.length - q] >= 0 && h - T[T.length - q] <= 24);
          if (!o) throw new EditError('Impossible ici : une note sortirait du manche');
          if (this.cur.s === m.string && !this.sel) this.cur.s = o;
          m.string = o; m.fret = h - T[T.length - o]; busy.add(o); if (m.harmonictype === 1) m.harmonicvalue = m.fret;
        }
        if (N.length && !this.sel && kind === 'notes') this.cur.p = this.pitch(N[0]);
      });
    });
  }
  /** Même hauteur, corde voisine (dir +1 : plus aiguë). */
  moveString(dir) {
    if (this.kind() !== 'strings') return false;
    return this.edit(() => {
      const T = this.tuning();
      this.eachBeat((x) => {
        const N = this.aim(x), rest_ = new Set(x.notes.filter((m) => !N.includes(m)).map((m) => m.string));
        for (const m of N) { const o = m.string + dir, f = T[T.length - m.string] + m.fret - (T[T.length - o] ?? 999); if (o < 1 || o > T.length || f < 0 || f > 24 || rest_.has(o)) throw new EditError('Cette note n’existe pas sur la corde voisine (ou la corde est prise)'); if (!this.sel) this.cur.s = o; m.string = o; m.fret = f; }
      });
    });
  }

  /** Insère un silence au curseur : la suite se décale, ce qui dépasse de la mesure est coupé. */
  insertBeat(dur, dots = 0) {
    return this.edit(() => { const x = this.ownBar(), v = x.voices[this.cur.v], i = inTuplet(v.beats[this.cur.i]) ? group(v.beats, this.cur.i)[0] : this.cur.i; if (v.beats.length === 1 && isRest(v.beats[0])) return false; v.beats.splice(i, 0, rest(dur, dots)); this.cur.i = i; this.refitVoice(v, this.cap(this.cur.b)); return true; });
  }
  /** Retire le temps : la suite avance, la mesure se complète à la fin. */
  removeBeat() {
    return this.edit(() => { const v = this.ownVoice(), i = this.cur.i, c = this.cap(this.cur.b), [a, z] = inTuplet(v.beats[i]) ? group(v.beats, i) : [i, i], au = v.beats[0].automations; v.beats.splice(a, z - a + 1); if (!v.beats.length) v.beats = [rest(1)]; else this.refitVoice(v, c); if (au?.length && !v.beats[0].automations?.length) v.beats[0].automations = au; this.cur.i = Math.min(a, v.beats.length - 1); this.tidy(); });
  }

  // ───────────────────────── copier et coller des temps
  copyBeats() { return { beats: structuredClone(this.picked().map((x) => ({ ...x, automations: [], pitches: this.kind() === 'drums' ? null : (x.notes || []).map((n) => this.pitch(n)) }))), kind: this.kind(), strings: this.tuning().length, arts: this.track().percussionarticulations || [] }; }
  /** Colle à partir du curseur, en remplaçant ; continue dans les mesures suivantes. Entre instruments : par la hauteur. */
  pasteBeats(clip) {
    const kind = this.kind();
    if ((clip.kind === 'drums') !== (kind === 'drums')) throw new EditError('On ne peut pas coller une batterie sur un autre instrument (ni l’inverse)');
    this.sel = null;
    return this.edit(() => {
      const c = this.cur, T = this.d.tracks[c.t] = { ...this.track() }, conv = (q) => {
        const { pitches, ...x } = structuredClone(q);
        x.notes = (x.notes || []).flatMap((n, k) => {
          const m = { ...unlink(n), id: this.uid() };
          if (kind === 'drums') { m.percussionarticulation = this.mapArt(T, clip.arts, n.percussionarticulation); return [m]; }
          if (kind === clip.kind && (kind === 'notes' || clip.strings === this.tuning().length)) return [m];
          return this.renote(m, pitches[k]) ? [m] : [];
        });
        if (kind === 'strings' && !(clip.kind === 'strings' && clip.strings === this.tuning().length)) { const F = fingering(pitches, this.tuning().map((q2) => q2 + (this.staff().capo || 0)), 3); if (F) x.notes = F.map(([s, f], k) => ({ ...x.notes[k], id: this.uid(), string: s, fret: f, dynamics: x.dynamics ?? 5 })); }
        x.id = this.uid(); return x;
      };
      let v = this.ownVoice();
      const forward = () => { if (c.i < v.beats.length - 1) { c.i++; return; } if (c.b === this.count - 1) this.addBarsRaw(1); c.b++; c.i = 0; v = this.ownVoice(); };
      for (let k = 0; k < clip.beats.length;) {
        const [, z] = inTuplet(clip.beats[k]) ? group(clip.beats, k) : [k, k], U = clip.beats.slice(k, z + 1).map(conv), last = z >= clip.beats.length - 1, cap = this.cap(c.b);
        if (isGrace(U[0])) { v.beats.splice(c.i, 0, U[0]); c.i++; k = z + 1; continue; }
        while (isGrace(v.beats[c.i])) v.beats.splice(c.i, 1);
        if (inTuplet(v.beats[c.i])) this.ungroup(v, c.i, cap);
        const au = v.beats[c.i].automations || [], room = cap - this.startOf(), n = U.reduce((q, y) => q + ticks(y, { beats: [0, 0] }, cap), 0);
        if (U.length > 1) { const d = Math.round((4 * Q) / n); if (n > room + EPS || Math.log2(d) % 1) { k = z + 1; if (!last) forward(); continue; } this.resize(v, c.i, cap, d, 0); v.beats.splice(c.i, 1, ...U); U[0].automations = au; c.i += U.length - 1; } else {
          const [d, o] = n > room + EPS ? longest(room) : [U[0].duration, U[0].dots || 0];
          this.resize(v, c.i, cap, d, o); v.beats[c.i] = { ...U[0], duration: d, dots: o, automations: [...au] };
        }
        k = z + 1; if (!last) forward();
      }
    });
  }
  renote(m, p) { delete m.string; delete m.fret; const w = p + (this.staff().transpositionpitch || 0); m.octave = Math.floor(w / 12); m.tone = w % 12; return w >= 0; }
  /** Pose des hauteurs jouées au clavier MIDI (accord compris) sur le temps du curseur. */
  playIn(pitches, dur, dots) {
    const kind = this.kind();
    if (kind === 'drums') return false;
    if (kind === 'notes') return this.edit(() => { const v = this.ownVoice(), x = v.beats[this.cur.i]; this.shape(v, dur, dots); x.dynamics = this.dyn(x); x.notes = pitches.map((p) => { const m = { id: this.uid(), dynamics: x.dynamics }; this.renote(m, p); return m; }); this.cur.p = pitches[pitches.length - 1]; });
    const T = this.tuning().map((q) => q + (this.staff().capo || 0)), F = fingering(pitches, T, this.hand());
    if (!F) throw new EditError('Cette note ou cet accord ne se joue pas sur ce manche');
    return this.edit(() => { const v = this.ownVoice(), x = v.beats[this.cur.i]; this.shape(v, dur, dots); x.dynamics = this.dyn(x); x.notes = F.map(([s, f]) => ({ id: this.uid(), string: s, fret: f, dynamics: x.dynamics })); this.cur.s = F[F.length - 1][0]; });
  }
  // ───────────────────────── clavier MIDI
  /** Notes de { p, … } réparties entre les deux mains (0 : droite, 1 : gauche) ; H garde la place des mains d'un accord au suivant. */
  static hands(L, H = { r: 67, l: 48 }) {
    const S = [...L].sort((a, b) => a.p - b.p); let best = null;
    for (let k = 0; k <= S.length; k++) { // k notes à gauche
      const lo = S.slice(0, k), hi = S.slice(k), m = (A) => A.reduce((q, x) => q + x.p, 0) / A.length;
      let c = 0; if (lo.length) c += Math.abs(m(lo) - H.l) + Math.max(0, lo[k - 1].p - lo[0].p - 14) * 4 + Math.max(0, lo[k - 1].p - 62) * 1.5; if (hi.length) c += Math.abs(m(hi) - H.r) + Math.max(0, hi[hi.length - 1].p - hi[0].p - 14) * 4 + Math.max(0, 57 - hi[0].p) * 1.5;
      if (lo.length && hi.length) c /= 2;
      if (!best || c < best.c) best = { c, lo, hi, ml: lo.length ? m(lo) : null, mr: hi.length ? m(hi) : null };
    }
    if (best.ml != null) H.l = Math.max(36, Math.min(57, H.l * 0.6 + best.ml * 0.4)); if (best.mr != null) H.r = Math.max(60, Math.min(84, H.r * 0.6 + best.mr * 0.4));
    return [best.hi, best.lo];
  }
  /** Place le curseur de la portée st à un endroit précis de la mesure (coupe un silence s'il le faut). */
  seek(st, b, tick) {
    this.cur.st = st; this.cur.b = b; const v = this.ownVoice(b), cap = this.cap(b); let p = 0;
    for (let i = 0; i < v.beats.length; i++) {
      const n = ticks(v.beats[i], v, cap);
      if (tick < p + n - EPS) {
        if (tick - p > EPS && isRest(v.beats[i]) && !inTuplet(v.beats[i])) { const au = v.beats[i].automations, A = [...fill(p, tick - p), ...fill(tick, p + n - tick)]; A.forEach((x) => { x.id = this.uid(); }); A[0].automations = au || []; v.beats.splice(i, 1, ...A); this.cur.i = i; let q = p; while (q < tick - EPS) q += ticks(v.beats[this.cur.i++], v, cap); return; }
        this.cur.i = i; return;
      }
      p += n;
    }
    this.cur.i = v.beats.length - 1;
  }
  /** Pas à pas, à deux mains : écrit L = [notes de la main droite, de la gauche] au même endroit. */
  playHands(L, b, tick, dur, dots) {
    return this.edit(() => {
      if (b >= this.count) this.addBarsRaw(b - this.count + 1);
      let main = null;
      for (const st of [1, 0]) { if (!L[st].length) continue; this.seek(st, b, tick); this.playIn(L[st].map((x) => x.p).sort((x, y) => x - y), dur, dots); main = [st, this.cur.i]; }
      if (!main) return false; this.cur.st = main[0]; this.cur.i = main[1]; return true;
    });
  }
  /**
   * Écrit ce qui a été joué en rythme. notes : [{ p (hauteur ou élément de batterie), t, e }] en tics depuis le début de la mesure b0.
   * grid : 'auto', '8', '16' ou '3' (triolets). Remplace la voix du curseur sur les mesures jouées. Rend le nombre de notes écrites.
   */
  writeTake(notes, b0, { grid = 'auto', split = true } = {}) {
    const N = notes.filter((n) => n.t > -Q / 2).map((n) => ({ ...n, t: Math.max(0, n.t) })).sort((a, b) => a.t - b.t); if (!N.length) return 0;
    const kind = this.kind(), two = split && kind === 'notes' && this.track().staves.length > 1; let done = 0;
    this.edit(() => {
      // temps de chaque mesure
      const U = [], B = []; let abs = 0; const last = N[N.length - 1].t;
      for (let b = b0; ; b++) {
        if (b >= this.count) this.addBarsRaw(1);
        const m = this.d.masterbars[b], cap = this.cap(b), den = m.timesignaturedenominator, ter = den === 8 && m.timesignaturenumerator % 3 === 0, u = ter ? 1440 : den >= 4 ? (4 * Q) / den : Q; B.push({ b, abs, cap });
        for (let p = 0; p < cap - EPS; p += u) U.push({ abs: abs + p, len: Math.min(u, cap - p), ter, u, div: 1, on: [] });
        abs += cap; if (abs > last + 720 || b - b0 > 2000) break;
      }
      const end = abs, unit = (t) => { let a = 0, z = U.length - 1; while (a < z) { const m = (a + z + 1) >> 1; if (U[m].abs <= t) a = m; else z = m - 1; } return U[a]; };
      for (const n of N) unit(n.t).on.push(n.t - unit(n.t).abs);
      // découpage le plus simple qui explique ce qui a été joué
      for (const x of U) {
        if (!x.on.length) continue;
        const all = x.ter ? [1, 3, 6] : x.u < Q ? [1, 2] : [1, 2, 4, 3], ok = grid === '8' ? (x.ter ? [1, 3] : [1, 2]) : grid === '16' ? (x.ter ? [1, 3, 6] : [1, 2, 4]) : grid === '3' ? (x.ter ? [1, 3] : [1, 3]) : all; let best = null;
        for (const d of all.filter((k) => ok.includes(k))) {
          const s = x.len / d; let c = 0; const seen = new Map();
          for (const o of x.on) { const k = Math.round(o / s); c += Math.abs(o - k * s) / x.on.length; if (seen.has(k) && o - seen.get(k) > 110) c += 120; if (!seen.has(k)) seen.set(k, o); }
          c += { 1: 0, 2: 22, 4: 55, 3: x.ter ? 22 : seen.size > 1 && [...seen.keys()].some((k) => k > 0 && k < 3) && x.on.length > 1 && seen.size < 3 ? 62 : 50, 6: 55 }[d]; if (!best || c < best.c) best = { c, d };
        }
        x.div = best.d;
      }
      const slot = (t) => { const x = unit(Math.min(t, end - 1)), s = x.len / x.div; return Math.min(end, Math.round(x.abs + Math.round((t - x.abs) / s) * s)); };
      const EV = new Map(); for (const n of N) { const s = slot(n.t); if (!EV.has(s)) EV.set(s, []); if (!EV.get(s).some((x) => x.p === n.p)) EV.get(s).push(n); }
      const H = { r: 67, l: 48 }, keys = [...EV.keys()].sort((a, b) => a - b), parts = two ? [[], []] : [[]];
      for (const k of keys) { const L = two ? TabDoc.hands(EV.get(k), H) : [EV.get(k)]; L.forEach((x, st) => { if (x.length) parts[st].push({ a: k, L: x }); }); }
      const T = this.ownTrack(this.cur.t), st0 = this.cur.st, vi = this.cur.v; let lastBar = b0;
      const stop = Math.max(...keys); // les mesures après la dernière note ne sont pas touchées
      parts.forEach((P, k) => {
        const st = two ? k : st0; this.cur.st = st;
        P.forEach((x, i) => {
          const nx = P[i + 1]?.a ?? end, off = Math.max(...x.L.map((n) => n.e ?? n.t + 240)), un = unit(x.a), step = un.len / Math.max(un.div, un.u < Q ? 1 : 2);
          if (kind === 'drums') x.z = Math.min(nx, unit(x.a).abs + unit(x.a).len);
          else x.z = nx - off < Math.max(240, 0.4 * (nx - x.a)) && (P[i + 1] || off >= end - 240) ? nx : Math.max(Math.min(nx, x.a + Math.round(step)), Math.min(nx, slot(off)));
          if (x.z <= x.a) x.z = nx;
          // la fin tombe sur une case de triolet, ou sur une double croche
          const uz = unit(x.z - 1), tr = uz.div === 3 && !uz.ter && uz.u === Q, g = tr ? 320 : 120, base = tr ? uz.abs : 0;
          let z = base + Math.round((x.z - base) / g) * g; while (z <= x.a + 14) z += g; if (tr) z = Math.min(z, uz.abs + uz.len);
          x.z = nx - z < 60 ? nx : z;
        });
        for (const m of B) {
          if (m.abs > stop && !P.some((x) => x.z > m.abs)) continue;
          const bar = this.ownBar(this.cur.t, m.b), v = bar.voices[vi], au = v.beats[0]?.automations || [], out = []; let any = false;
          // morceaux [début, fin, notes, suite ?] de la mesure, silences compris
          const segs = []; let p = m.abs; const zb = m.abs + m.cap;
          for (const x of P) { if (x.z <= m.abs || x.a >= zb) continue; const a = Math.max(x.a, m.abs), z = Math.min(x.z, zb); if (a > p) segs.push([p, a, null, false]); segs.push([a, z, x, a > x.a]); p = z; any = true; }
          if (!any) { bar.voices[vi] = { id: this.uid(), beats: [{ ...rest(1), id: this.uid(), isempty: vi > 0, automations: au }] }; continue; }
          if (p < zb) segs.push([p, zb, null, false]);
          const tri = U.filter((x) => x.div === 3 && !x.ter && x.u === Q && x.abs >= m.abs && x.abs < zb && segs.some(([a]) => a > x.abs + 1 && a < x.abs + x.len - 1 && (a - x.abs) % 240 !== 0));
          let F = null, fx = null;
          const beat = (dur, dots, x, cont, t3) => {
            const y = { ...rest(dur, dots), id: this.uid(), dynamics: 5 }; if (t3) { y.tupletnumerator = 3; y.tupletdenominator = 2; }
            if (x) {
              if (kind === 'drums') y.notes = cont ? [] : x.L.map((n) => ({ id: this.uid(), percussionarticulation: this.mapArt(T, [], n.p), dynamics: 5 }));
              else if (kind === 'strings') {
                if (fx !== x) { fx = x; const tn = this.tuning().map((q) => q + (this.staff().capo || 0)), ps = x.L.map((n) => n.p).sort((a, b) => a - b); x.F ||= fingering(ps, tn, this._hd ?? 3) || ps.map((q) => fingering([q], tn, 3)?.[0]).filter((q, i, A) => q && A.findIndex((w) => w && w[0] === q[0]) === i); const fr = x.F.map((q) => q[1]).filter(Boolean); if (fr.length) this._hd = fr.reduce((a, b) => a + b, 0) / fr.length; }
                y.notes = x.F.map(([s, f]) => ({ id: this.uid(), string: s, fret: f, dynamics: 5, istiedestination: cont }));
              } else y.notes = x.L.map((n) => { const w = { id: this.uid(), dynamics: 5, istiedestination: cont }; this.renote(w, n.p); return w; });
              if (!cont) done += y.notes.length;
            }
            out.push(y);
          };
          const plain = (a, z, x, cont) => { // hors triolet : la valeur exacte si elle se lit bien, sinon des morceaux liés
            let q = a - m.abs, n = z - a; if (n < 15) return cont; const [d, o] = longest(n), one = Math.abs(rawTicks(d, o) - n) < 1;
            const good = one && x && (q % 960 === 0 || n <= 480 && q % 240 === 0 || (q % 480 === 0 && n <= 1440) || (o === 0 && n <= 240));
            if (good) { beat(d, o, x, cont, false); return true; }
            for (const r of fill(q, n)) { beat(r.duration, r.dots, x, cont, false); cont = true; } return true;
          };
          for (const [a, z, x, c0] of segs) {
            let cont = c0, q = a;
            for (const t of tri) {
              const ta = t.abs, tz = t.abs + t.len; if (tz <= q || ta >= z) continue;
              if (ta > q) { cont = plain(q, ta, x, cont); q = ta; }
              const e = Math.min(z, tz), k3 = Math.max(1, Math.round((e - q) / 320));
              if (k3 >= 3) beat(4, 0, x, cont, false); else if (k3 === 2) beat(4, 0, x, cont, true); else beat(8, 0, x, cont, true);
              cont = true; q = e;
            }
            if (q < z) plain(q, z, x, cont);
          }
          out[0].automations = au; bar.voices[vi] = { id: this.uid(), beats: out }; lastBar = Math.max(lastBar, m.b);
        }
      });
      delete this._hd; this.cur.st = st0; if (lastBar + 1 >= this.count) this.addBarsRaw(1); this.cur.b = lastBar + 1; this.cur.i = 0; this.sel = null;
      return true;
    });
    return done;
  }

  /** Touche du piano à l'écran, sur un instrument à cordes : ajoute la note là où la main est, ou l'enlève si elle y est. */
  putKey(m, dur, dots = 0) {
    if (this.kind() === 'notes') return this.putPitch(m, dur, dots);
    const N = this.beat()?.notes || [], old = N.find((n) => this.pitch(n) === m);
    if (old) return this.putFret(old.string, old.fret, dur, dots);
    const T = this.tuning(), cap = this.staff().capo || 0, h = this.hand(), used = new Set(N.map((n) => n.string)), F = N.map((n) => n.fret).filter((f) => f > 0);
    const L = T.map((q, k) => ({ s: T.length - k, f: m - q - cap })).filter((x) => x.f >= 0 && x.f <= 24);
    if (!L.length) throw new EditError('Cette note n’existe pas sur ce manche');
    // une corde libre à portée de main ; sinon tout l'accord est redoigté
    const ok = L.filter((x) => !used.has(x.s) && (!x.f || !F.length || Math.max(x.f, ...F) - Math.min(x.f, ...F) <= 4)).sort((a, b) => (a.f ? Math.abs(a.f - h) : 1) - (b.f ? Math.abs(b.f - h) : 1))[0];
    if (ok) return this.putFret(ok.s, ok.f, dur, dots);
    return this.playIn([...N.map((n) => this.pitch(n)), m].sort((a, b) => a - b), dur, dots);
  }
  pitchOn(n, t, st) { const S = this.track(t).staves[st], T = S.stringtuning?.tunings || []; return (n.string > 0 && T.length ? T[T.length - n.string] + n.fret + (S.capo || 0) : (n.octave || 0) * 12 + (n.tone || 0)) - (S.transpositionpitch || 0); }
  /** Copie toute la piste du curseur sur une nouvelle piste d'un autre instrument, par la hauteur ; piano : partagé entre les deux mains. */
  rewriteAs(AT, kind, name) {
    const src = this.cur.t, k = KINDS.find((x) => x.id === kind);
    if (this.isDrums(src) || k.drums) throw new EditError('Une batterie ne peut pas être réécrite pour un autre instrument (ni l’inverse)');
    const from = this.track(src).staves.map((s, st) => s.bars.map((b) => b.voices.map((v) => v.beats.map((x) => ({ x, P: (x.notes || []).map((n) => this.pitchOn(n, src, st)) })))));
    return this.edit(() => {
      this.addTrack(AT, kind, name);
      const t = this.cur.t, T = this.d.tracks[t], two = T.staves.length > 1, strings = this.kind(t) === 'strings', tun = strings ? this.tuning(t) : null;
      T.staves.forEach((S, st) => {
        const use = two && from.length > 1 ? [from[st]] : from; // piano vers piano : chaque main reste à sa place
        S.bars = S.bars.map((bar, b) => {
          const all = use.flatMap((stf) => stf[b]).filter((v, i) => i === 0 || v.some((q) => !q.x.isempty)).slice(0, 4);
          const V = all.map((v) => ({ id: this.uid(), beats: v.map(({ x, P }) => {
            const y = structuredClone({ ...x, notes: [], automations: [], chordid: null }); y.id = this.uid();
            let L = P.map((p, i) => ({ p, n: x.notes[i] })); if (two && from.length === 1) L = L.filter((q) => (st ? q.p < 60 : q.p >= 60));
            const F = strings && L.length ? fingering(L.map((q) => q.p), tun, 3) : null;
            y.notes = L.flatMap(({ p, n }) => { const m = { ...unlink(structuredClone(n)), id: this.uid(), istiedestination: !!n.istiedestination }; for (const f of ['bendtype', 'slideintype', 'slideouttype', 'harmonictype']) if (!strings) delete m[f]; if (!strings) { delete m.bendpoints; delete m.string; delete m.fret; const w = p + (S.transpositionpitch || 0); m.octave = Math.floor(w / 12); m.tone = w % 12; return w >= 0 && w < 128 ? [m] : []; } const f = F?.find(([s, q]) => tun[tun.length - s] + q === p); if (!f) return []; delete m.octave; delete m.tone; return [{ ...m, string: f[0], fret: f[1] }]; });
            return y;
          }) }));
          const keep = bar.voices[0].beats[0].automations; V[0].beats[0].automations = keep; V[0].beats[0].isempty = false;
          return { ...bar, voices: V };
        });
        const N = Math.max(...S.bars.map((x) => x.voices.length));
        S.bars = S.bars.map((y) => (y.voices.length < N ? { ...y, voices: [...y.voices, ...Array.from({ length: N - y.voices.length }, () => ({ id: this.uid(), beats: [{ ...rest(1), id: this.uid(), isempty: true }] }))] } : y));
      });
      return true;
    });
  }
  /** Case autour de laquelle la main se trouve (dernières notes frettées). */
  hand() { const L = []; let p = [this.cur.b, this.cur.i], k = 0; while (p && L.length < 4 && k++ < 24) { for (const n of this.beats(p[0])[p[1]]?.notes || []) if (n.fret > 0) L.push(n.fret); p = this.prevOf(p[0], p[1]); } return L.length ? L.reduce((a, b) => a + b, 0) / L.length : 2; }

  // ───────────────────────── accords et paroles
  /** voicing : { frets (grave → aigu), base, barre } ou null (nom seul) ; write : écrit aussi les notes. */
  setChord(name, voicing, write, dur = 4, dots = 0) {
    return this.edit(() => {
      const c = this.cur, T = this.ownTrack(c.t), S = T.staves[this.sti()];
      if (!name) { this.ownVoice().beats[c.i].chordid = null; return; }
      const n = this.tuning().length, F = voicing && voicing.frets.length === n ? [...voicing.frets].reverse() : null, id = `${name}|${F ? F.join() : ''}`;
      S.chords = { ...(S.chords || {}), [id]: { name, firstfret: F ? voicing.base || 1 : 1, strings: F || Array(n || 6).fill(-1), barrefrets: F && voicing.barre ? [voicing.barre] : [], showname: true, showdiagram: !!F, showfingering: false } };
      const v = this.ownVoice(), x = v.beats[c.i];
      if (write && F) { this.shape(v, dur, dots); x.dynamics = this.dyn(x); x.notes = F.flatMap((f, k) => (f >= 0 ? [{ id: this.uid(), string: n - k, fret: f, dynamics: x.dynamics }] : [])); }
      x.chordid = id;
    });
  }
  chordName() { const id = this.beat()?.chordid; return id ? this.staff().chords?.[id]?.name || '' : ''; }
  /** Paroles à partir du curseur, une syllabe par note (espace ou tiret : note suivante ; « _ » : rien sur cette note). */
  lyrics(text, line = 0) {
    const W = text.trim().replace(/-\s*(?=\S)/g, '- ').split(/\s+/).filter(Boolean);
    const put = (x, w) => { const L = [...(x.lyrics || [])]; while (L.length <= line) L.push(''); L[line] = w; while (L.length && !L[L.length - 1]) L.pop(); x.lyrics = L.length ? L : null; };
    return this.edit(() => { let k = 0; for (let b = this.cur.b; b < this.count && k <= W.length; b++) { if (!this.beats(b).some((x) => x.notes?.length || x.lyrics)) continue; this.ownVoice(b).beats.forEach((x, i) => { if ((b === this.cur.b && i < this.cur.i) || isGrace(x)) return; if (isRest(x) || x.notes.every((n) => n.istiedestination)) return; const w = W[k++]; if (w === undefined) { if (!W.length) put(x, ''); return; } put(x, w === '_' ? '' : w); }); } });
  }
  lyricsFrom(line = 0) { const out = []; for (let b = this.cur.b; b < this.count; b++) this.beats(b).forEach((x, i) => { if ((b === this.cur.b && i < this.cur.i) || isGrace(x) || isRest(x) || x.notes.every((n) => n.istiedestination)) return; out.push(x.lyrics?.[line] || '_'); }); while (out[out.length - 1] === '_') out.pop(); return out.join(' '); }

  /** Liaison : la note tient depuis le temps précédent (qui doit avoir la même corde). */
  tie(dur, dots) {
    const x = this.beat(), on = this.note(), p = this.prevOf();
    if (this.isDrums()) throw new EditError('Pas de liaison à la batterie');
    if (on?.istiedestination) return this.edit(() => { for (const n of this.ownVoice().beats[this.cur.i].notes) if (n.id === on.id) n.istiedestination = false; });
    const from = p ? this.beats(p[0])[p[1]].notes || [] : [];
    const str = this.kind() === 'strings', key = (n) => (str ? n.string : this.pitch(n)), src = isRest(x) ? from : from.filter((n) => (str ? n.string === this.cur.s : x.notes.some((q) => key(q) === key(n))));
    if (!src.length) throw new EditError('Rien à tenir : le temps juste avant n’a pas la même note');
    return this.edit(() => {
      const v = this.ownVoice(), y = v.beats[this.cur.i];
      if (isRest(y)) this.shape(v, dur, dots);
      for (const n of src) { let m = y.notes.find((q) => key(q) === key(n)); if (!m) y.notes = [...y.notes, m = { id: this.uid(), dynamics: n.dynamics ?? 5 }]; Object.assign(m, str ? { string: n.string, fret: n.fret } : { octave: n.octave, tone: n.tone }, { istiedestination: true }); }
    });
  }

  text(s) { return this.edit(() => { this.ownVoice().beats[this.cur.i].text = s || null; }); }

  // ───────────────────────── déplacement
  go(b, i, s) { Object.assign(this.cur, { b, i, ...(s ? { s } : {}) }); this.clamp(); }
  /** Avance d'un temps ; au bout de la dernière mesure, en ajoute une. */
  right(dur, dots) {
    const c = this.cur, was = { ...c }; this.sel = null;
    // sur un long silence, avancer d'une durée d'écriture (comme si on posait un silence)
    if (dur && isRest(this.beat()) && !inTuplet(this.beat())) {
      const v = this.voice(), have = ticks(this.beat(), v, this.cap(c.b)), want = rawTicks(dur, dots);
      if (want < have - EPS && v.beats.some((x) => !isRest(x)) ) { this.edit(() => { const w = this.ownVoice(); this.shape(w, dur, dots); w.beats[c.i].soft = true; if (c.i < w.beats.length - 1) c.i++; return true; }); return; }
    }
    if (c.i < this.beats().length - 1) { c.i++; this.left_(was); }
    else if (c.b < this.count - 1) { c.b++; c.i = 0; this.left_(was); }
    else { this.insertBars(this.count, 1); c.b = this.count - 1; c.i = 0; }
  }
  left() { const p = this.prevOf(), was = { ...this.cur }; if (p) { [this.cur.b, this.cur.i] = p; this.left_(was); } }
  /** Le curseur quitte un endroit : les silences de remplissage qu'il coupait se regroupent. */
  left_(was) { this.edit(() => this.regroupBar(was.b, false, was)); }

  // ───────────────────────── mesures
  blankBar(like) {
    const { id: _i, sustainpedals: _s, similemark: _m, ...x } = structuredClone({ ...like, voices: [] });
    return { ...x, displayscale: 1, id: this.uid(), similemark: 0, sustainpedals: [], barlineleft: 0, barlineright: 0, voices: like.voices.map((_, k) => ({ id: this.uid(), beats: [k ? { ...rest(1), isempty: true } : rest(1)] })) };
  }
  blankMaster(like) { const { section: _s, fermata: _f, directions: _d, ...m } = structuredClone(like); return { ...m, displayscale: 1, tempoautomations: [], isrepeatstart: false, repeatcount: 0, alternateendings: 0, isanacrusis: false, isdoublebar: false }; }
  /** Applique aux mesures de toutes les pistes (chaque portée). */
  everyStaff(fn) { this.d.tracks.forEach((_, t) => { for (const s of this.ownTrack(t).staves) fn(s, t); }); }

  insertBars(at, n = 1) {
    return this.edit(() => {
      const like = Math.max(0, Math.min(at, this.count) - 1), m = this.d.masterbars[like];
      this.d.masterbars.splice(at, 0, ...Array.from({ length: n }, () => this.blankMaster(m)));
      this.everyStaff((s) => s.bars.splice(at, 0, ...Array.from({ length: n }, () => this.blankBar(s.bars[like]))));
      if (at === 0) this.moveHead(n, 0);
    });
  }
  /** Tempo et instruments de départ : toujours sur la première mesure. */
  moveHead(from, to) {
    const M = this.d.masterbars, a = M[from]; if (!a) return;
    if (!M[to].tempoautomations?.length && a.tempoautomations?.length) { M[to] = { ...M[to], tempoautomations: a.tempoautomations }; if (to < from) M[from] = { ...a, tempoautomations: [] }; }
  }
  deleteBars(a, b) {
    if (b - a + 1 >= this.count) throw new EditError('Il faut garder au moins une mesure');
    return this.edit(() => {
      const M = this.d.masterbars;
      if (a === 0) {
        if (!M[b + 1].tempoautomations?.length) this.moveHead(0, b + 1);
        this.everyStaff((s) => {
          const au = s.bars[0].voices[0]?.beats[0]?.automations; if (!au?.length) return;
          const y = s.bars[b + 1] = structuredClone(s.bars[b + 1]), q = y.voices[0]?.beats[0];
          if (q && !q.automations?.length) q.automations = au;
        });
      }
      M.splice(a, b - a + 1); this.everyStaff((s) => s.bars.splice(a, b - a + 1));
      this.cur.b = Math.min(a, this.count - 1); this.cur.i = 0;
    });
  }
  /** Copie d'une mesure avec de nouveaux numéros. */
  fresh(bar) { const x = structuredClone(bar); x.id = this.uid(); for (const v of x.voices) { v.id = this.uid(); for (const q of v.beats) { q.id = this.uid(); for (const n of q.notes || []) { n.id = this.uid(); unlink(n); } } } return x; }
  /** Répète le passage juste après, sur toutes les pistes. */
  duplicate(a, b) {
    return this.edit(() => {
      const M = this.d.masterbars; M.splice(b + 1, 0, ...M.slice(a, b + 1).map((m) => { const { section: _s, ...x } = structuredClone(m); return { ...x, tempoautomations: a === 0 ? [] : x.tempoautomations }; }));
      this.everyStaff((s) => s.bars.splice(b + 1, 0, ...s.bars.slice(a, b + 1).map((x) => this.fresh(x))));
      this.cur.b = b + 1; this.cur.i = 0;
    });
  }
  copyBars(a, b, t = this.cur.t) { return { drums: this.isDrums(t), kind: this.kind(t), strings: this.tuning(t).length, arts: this.track(t).percussionarticulations || [], staves: structuredClone(this.track(t).staves.map((s) => s.bars.slice(a, b + 1).map((x) => x.voices))), bars: { length: b - a + 1 } }; }
  /** Colle sur la piste du curseur, en remplaçant ; ajoute des mesures s'il en manque. */
  paste(clip) {
    if (clip.drums !== this.isDrums()) throw new EditError(clip.drums ? 'Ces mesures viennent d’une batterie : colle-les sur une batterie' : 'Ces mesures viennent d’un instrument à cordes');
    if (clip.kind !== this.kind()) throw new EditError('Ces mesures viennent d’un autre type de piste : sélectionne les notes et copie-les plutôt (elles se collent par leur hauteur)');
    if (!clip.drums && clip.strings > this.tuning().length) throw new EditError(`Ces mesures utilisent ${clip.strings} cordes, cette piste en a ${this.tuning().length}`);
    return this.edit(() => {
      const c = this.cur, need = c.b + clip.bars.length - this.count;
      if (need > 0) this.addBarsRaw(need);
      const T = this.ownTrack(c.t);
      T.staves.slice(0, clip.staves.length).forEach((S, q0) => clip.staves[q0].forEach((voices, k) => {
        const old = S.bars[c.b + k], x = this.fresh({ ...old, voices }), keep = old.voices[0]?.beats[0]?.automations, N = Math.max(S.bars[0].voices.length, x.voices.length);
        while (x.voices.length < N) x.voices.push({ id: this.uid(), beats: [{ ...rest(1), id: this.uid(), isempty: true }] });
        if (S.bars[0].voices.length < N) S.bars = S.bars.map((y) => (y.voices.length < N ? { ...y, voices: [...y.voices, ...Array.from({ length: N - y.voices.length }, () => ({ id: this.uid(), beats: [{ ...rest(1), id: this.uid(), isempty: true }] }))] } : y));
        if (clip.drums) for (const v of x.voices) for (const q of v.beats) for (const n of q.notes || []) n.percussionarticulation = this.mapArt(T, clip.arts, n.percussionarticulation);
        for (const v of x.voices) for (const q of v.beats) q.automations = [];
        if (keep?.length && x.voices[0].beats[0]) x.voices[0].beats[0].automations = keep;
        S.bars[c.b + k] = x; this.refit(x, this.cap(c.b + k));
      }));
    });
  }
  addBarsRaw(n) {
    const m = this.d.masterbars[this.count - 1];
    this.d.masterbars.push(...Array.from({ length: n }, () => this.blankMaster(m)));
    this.everyStaff((s) => s.bars.push(...Array.from({ length: n }, () => this.blankBar(s.bars[s.bars.length - 1]))));
  }
  mapArt(T, arts, k) {
    const num = arts.length ? arts[k]?.outputmidinumber : k, A = T.percussionarticulations || [];
    if (!A.length) return num;
    const j = A.findIndex((a) => a.outputmidinumber === num); if (j >= 0) return j;
    T.percussionarticulations = [...A, arts[k] || A[0]]; return A.length;
  }
  clearBars(a, b) {
    return this.edit(() => {
      for (const S of this.ownTrack(this.cur.t).staves) for (let k = a; k <= b; k++) { const au = S.bars[k].voices[0]?.beats[0]?.automations, w = S.bars[k].displayscale, x = S.bars[k] = this.blankBar(S.bars[k]); x.displayscale = w ?? 1; if (au?.length) x.voices[0].beats[0].automations = au; }
      this.cur.b = a; this.cur.i = 0;
    });
  }
  /** Met les voix d'une mesure à la bonne longueur : coupe ce qui dépasse, complète en silences. */
  refit(x, cap) { x.voices.forEach((v, k) => { if (!k || used(v)) this.refitVoice(v, cap); }); }
  refitVoice(v, cap) {
    if (v.beats.length === 1 && isRest(v.beats[0]) && v.beats[0].duration === 1) return;
    const out = []; let p = 0;
    for (let i = 0; i < v.beats.length && p < cap - EPS;) {
      const [, z] = inTuplet(v.beats[i]) ? group(v.beats, i) : [i, i], U = v.beats.slice(i, z + 1), n = U.reduce((q, y) => q + ticks(y, { beats: [0, 0] }, cap), 0);
      if (p + n <= cap + EPS) { out.push(...U); p += n; } else { if (U.length === 1 && !isRest(U[0]) && cap - p > 14) { const [d, o] = longest(cap - p); out.push({ ...U[0], duration: d, dots: o }); p += rawTicks(d, o); } break; }
      i = z + 1;
    }
    while (out.length && isGrace(out[out.length - 1])) out.pop();
    if (p < cap - 2) out.push(...fill(p, cap - p));
    v.beats = out;
  }
  /** Rend justes toutes les mesures de toutes les pistes. */
  fixBars() { return this.edit(() => { let n = 0; this.everyStaff((s, t) => { s.bars = s.bars.map((b, i) => { const c = this.cap(i, t), bad = b.voices.some((v, k) => (k === 0 || used(v)) && Math.abs(v.beats.reduce((q, x) => q + ticks(x, v, c), 0) - c) > 15); if (!bad) return b; n++; const x = structuredClone(b); this.refit(x, c); return x; }); }); this.fixed = n; return n > 0; }); }
  /** Signature à partir de la mesure a, jusqu'au prochain changement. */
  signature(a, num, den) {
    return this.edit(() => {
      const M = this.d.masterbars, o = M[a]; let z = a;
      if (o.timesignaturenumerator === num && o.timesignaturedenominator === den) return false;
      while (z + 1 < M.length && M[z + 1].timesignaturenumerator === o.timesignaturenumerator && M[z + 1].timesignaturedenominator === o.timesignaturedenominator) z++;
      for (let k = a; k <= z; k++) M[k] = { ...M[k], timesignaturenumerator: num, timesignaturedenominator: den, timesignaturecommon: false, isanacrusis: false };
      this.everyStaff((s) => { for (let k = a; k <= z; k++) { s.bars[k] = structuredClone(s.bars[k]); this.refit(s.bars[k], (num * 4 * Q) / den); } });
      return true;
    });
  }
  tempoAt(b = this.cur.b) { for (let k = b; k >= 0; k--) { const a = this.d.masterbars[k].tempoautomations; if (a?.length) return Math.round(a[a.length - 1].value * 100) / 100; } return this.d.tempo || 120; }
  tempo(b, bpm) { return this.edit(() => { this.d.masterbars[b] = { ...this.d.masterbars[b], tempoautomations: [{ islinear: false, type: 0, value: bpm, ratioposition: 0, text: '', isvisible: true }] }; }); }
  /** Tempo progressif de la mesure a à la fin de z : un palier par temps (joué partout, seuls les deux bouts sont écrits). */
  ramp(a, z, from, to) {
    return this.edit(() => {
      const M = this.d.masterbars, at = (v, r, vis) => ({ islinear: false, type: 0, value: Math.round(v * 10) / 10, ratioposition: r, text: '', isvisible: vis });
      let n = 0, k = 0; for (let b = a; b <= z; b++) n += M[b].timesignaturenumerator;
      for (let b = a; b <= z; b++) { const c = M[b].timesignaturenumerator; M[b] = { ...M[b], tempoautomations: Array.from({ length: c }, (_, i) => at(from + ((to - from) * k++) / n, i / c, b === a && i === 0)) }; }
      if (z + 1 < M.length) M[z + 1] = { ...M[z + 1], tempoautomations: [at(to, 0, true)] };
    });
  }
  // ───────────────────────── mise en page
  /** Lignes de la partition : [mesures par ligne…], pour la piste du curseur. */
  rows() { const t = this.track(), L = t.systemslayout || [], n = Math.max(1, t.defaultsystemslayout || 3), out = []; let k = 0; for (let i = 0; k < this.count; i++) { const c = Math.min(this.count - k, L[i] || n); out.push(c); k += c; } return out; }
  setRows(R, n) { this.d.page = true; this.d.defaultsystemslayout = n; this.d.systemslayout = [...R]; this.d.tracks = this.d.tracks.map((t) => ({ ...t, defaultsystemslayout: n, systemslayout: [...R] })); }
  /** Largeur (relative aux autres mesures de la ligne) d'une mesure, sur toutes les pistes. */
  widen(b, w) {
    const k = Math.round(Math.max(0.15, Math.min(8, w)) * 1000) / 1000;
    this.d.masterbars[b] = { ...this.d.masterbars[b], displayscale: k }; this.everyStaff((s) => { s.bars[b] = { ...s.bars[b], displayscale: k }; });
  }
  width(b) { const w = this.d.masterbars[b].displayscale, x = this.bar(this.cur.t, b).displayscale; return (w && w !== 1 ? w : x) || 1; }
  /** Garde la mise en page automatique telle qu'elle est à l'écran : shown = { rows: [mesures par ligne], widths: [largeur de chaque mesure] }. */
  freeze(shown) {
    if (this.d.page || !shown) return;
    this.setRows(shown.rows, this.track().defaultsystemslayout || 3); let b = 0;
    for (const n of shown.rows) { const mean = shown.widths.slice(b, b + n).reduce((a, x) => a + x, 0) / n; for (let k = 0; k < n; k++, b++) this.widen(b, shown.widths[b] / mean); }
  }
  /** Largeurs réglées à la main : L = [[mesure, largeur], …]. */
  setWidths(L, shown = null) { return this.edit(() => { this.freeze(shown); for (const [b, w] of L) this.widen(b, w); }); }
  scaleWidths(a, z, f, shown = null) { return this.edit(() => { this.freeze(shown); for (let b = a; b <= z; b++) this.widen(b, this.width(b) * f); }); }
  /** Toutes les mesures : égales, ou plus larges quand elles ont plus de notes. */
  autoWidths(even, shown = null) {
    return this.edit(() => {
      this.freeze(shown);
      for (let b = 0; b < this.count; b++) { let n = 1; if (!even) for (const t of this.d.tracks) for (const s of t.staves) for (const v of s.bars[b].voices) n = Math.max(n, v.beats.length); this.widen(b, even ? 1 : (3 + n) / 7); }
    });
  }
  // ───────────────────────── barrés
  /** Barré sur les temps choisis. shape 0 : aucun, 1 : grand barré, 2 : demi-barré. */
  barre(shape, fret = 1) { return this.edit(() => this.eachBeat((x) => { if (shape && isRest(x) && !this.sel) return; x.barreshape = shape; x.barrefret = shape ? fret : -1; })); }
  /** Case la plus basse des temps choisis (0 : aucune note appuyée). */
  lowFret() { const F = this.picked().flatMap((x) => (x.notes || []).map((n) => n.fret)).filter((f) => f > 0); return F.length ? Math.min(...F) : 0; }
  /** Trouve les barrés d'après les notes : accords plaqués ou arpégés tenus par le même doigt. Rend le nombre trouvé. */
  findBarres(all = false) {
    const c = this.cur, s = this.sel, L = [], S = this.tuning().length;
    for (let b = all ? 0 : s ? s.a[0] : c.b, z = all ? this.count - 1 : s ? s.z[0] : c.b; b <= z; b++) this.beats(b).forEach((x, i) => { if (all || !s || this.inSel(b, i)) L.push([b, i, x]); });
    // une position : une seule case par corde, pas de corde à vide, quatre cases au plus
    const add = (P, x) => { const Q = new Map(P); for (const n of x.notes || []) { if (n.isdead) continue; if (!n.fret || (Q.has(n.string) && Q.get(n.string) !== n.fret)) return null; Q.set(n.string, n.fret); } const F = [...Q.values()]; return F.length && Math.max(...F) - Math.min(...F) > 3 ? null : Q; };
    const judge = (P, one) => { const F = [...P.values()], f = Math.min(...F), on = [...P].filter(([, v]) => v === f).map(([k]) => k); if (P.size < (one ? 3 : 4) || on.length < 2) return null; return { fret: f, shape: Math.max(...on) - Math.min(...on) >= S - 2 ? 1 : 2 }; };
    const found = []; let n = 0;
    for (let i = 0; i < L.length;) {
      let P = new Map(), j = i, last = i - 1, chord = false;
      for (; j < L.length; j++) { const x = L[j][2]; if (isRest(x)) { if (last >= i) break; continue; } const Q = add(P, x); if (!Q) break; if (x.notes.length > 2) chord = true; P = Q; last = j; }
      const r = last >= i ? judge(P, chord) : null;
      if (r) { let a = i; while (isRest(L[a][2])) a++; for (let k = a; k <= last; k++) found.push([L[k][0], L[k][1], r]); n++; i = last + 1; } else i++;
    }
    if (n) this.edit(() => { for (const [b, i, r] of found) { const x = this.ownVoice(b).beats[i]; x.barreshape = r.shape; x.barrefret = r.fret; } });
    return n;
  }
  /** n mesures par ligne ; 0 : automatique, selon la largeur de l'écran. */
  perRow(n) { return this.edit(() => { if (!n) { this.d.page = false; return; } this.setRows([], n); }); }
  /** Passe à la ligne après la mesure b, ou recolle les deux lignes si la ligne finit déjà là. */
  lineBreak(b, shown = null) {
    return this.edit(() => {
      this.freeze(shown);
      const R = this.d.page ? this.rows() : [this.count], n = this.d.page ? this.track().defaultsystemslayout || 4 : 4; let k = 0, i = 0;
      if (!this.d.page) { R.length = 0; for (let c = this.count; c > 0; c -= 4) R.push(Math.min(4, c)); }
      while (k + R[i] <= b) k += R[i++];
      const p = b - k + 1;
      if (p === R[i]) { if (i + 1 >= R.length) return false; R.splice(i, 2, R[i] + R[i + 1]); } else R.splice(i, 1, p, R[i] - p);
      this.setRows(R, n); return true;
    });
  }
  /** Gammes qui vont avec les notes de la sélection (sinon de toute la piste) : [{ root, id, ratio }], les meilleures d'abord. */
  findScales() {
    const W = Array(12).fill(0); if (this.isDrums()) return [];
    const add = (x) => { for (const n of x.notes || []) W[((this.pitch(n) % 12) + 12) % 12] += 1; };
    if (this.sel) this.picked().forEach(add); else this.staff().bars.forEach((b) => b.voices.forEach((v) => v.beats.forEach(add)));
    const all = W.reduce((a, b) => a + b, 0); if (!all) return [];
    const out = []; for (let root = 0; root < 12; root++) for (const s of SCALES) { const inn = s.iv.reduce((a, i) => a + W[(root + i) % 12], 0) / all; out.push({ root, id: s.id, ratio: inn, score: inn - s.iv.length * 0.012 + (W[root] / all) * 0.25 }); }
    return out.sort((a, b) => b.score - a.score).slice(0, 5);
  }
  section(b, name) { return this.edit(() => { const m = { ...this.d.masterbars[b] }; if (name) m.section = { marker: '', text: name }; else delete m.section; this.d.masterbars[b] = m; }); }
  /** Change des champs d'une ou plusieurs mesures (double barre, temps libre, swing, sauts, fins de reprise…). */
  master(a, b, patch) { return this.edit(() => { for (let k = a; k <= b; k++) { const m = { ...this.d.masterbars[k] }, p = typeof patch === 'function' ? patch(m) : patch; for (const [q, v] of Object.entries(p)) if (v === undefined) delete m[q]; else m[q] = v; this.d.masterbars[k] = m; } }); }
  /** Swing à partir de a, jusqu'au prochain changement. */
  swing(a, type) { const M = this.d.masterbars, o = M[a].tripletfeel || 0; let z = a; while (z + 1 < M.length && (M[z + 1].tripletfeel || 0) === o) z++; return this.master(a, z, { tripletfeel: type }); }
  direction(b, d) { return this.master(b, b, (m) => { const L = m.directions || []; const N = L.includes(d) ? L.filter((x) => x !== d) : [...L, d]; return { directions: N.length ? N : undefined }; }); }
  /** Armure (dièses > 0, bémols < 0) à partir de a, jusqu'au prochain changement, sur toutes les portées. */
  keySignature(a, k) {
    return this.edit(() => this.everyStaff((s) => { if (s.ispercussion) return; const o = s.bars[a].keysignature || 0; for (let i = a; i < s.bars.length && (s.bars[i].keysignature || 0) === o; i++) s.bars[i] = { ...s.bars[i], keysignature: k }; }));
  }
  clef(a, c) { return this.edit(() => { const s = this.ownTrack(this.cur.t).staves[this.sti()], o = s.bars[a].clef; for (let i = a; i < s.bars.length && s.bars[i].clef === o; i++) s.bars[i] = { ...s.bars[i], clef: c }; }); }
  /** Levée : la mesure s'arrête après sa dernière note (toutes pistes) ; une deuxième fois, elle redevient entière. */
  pickup(b) {
    return this.edit(() => {
      const m = this.d.masterbars[b], full = (m.timesignaturenumerator * 4 * Q) / m.timesignaturedenominator;
      if (m.isanacrusis) { this.d.masterbars[b] = { ...m, isanacrusis: false }; this.everyStaff((s) => { s.bars[b] = structuredClone(s.bars[b]); this.refit(s.bars[b], full); }); return true; }
      let end = 0;
      for (const t of this.d.tracks) for (const s of t.staves) for (const v of s.bars[b].voices) { let p = 0; for (const x of v.beats) { p += ticks(x, v, full); if (!isRest(x)) end = Math.max(end, p); } }
      if (!end || end >= full - 2) throw new EditError('Écris d’abord les notes de la levée au début de la mesure, le reste en silences');
      this.d.masterbars[b] = { ...m, isanacrusis: true };
      this.everyStaff((s) => { const x = s.bars[b] = structuredClone(s.bars[b]); x.voices.forEach((v, k) => { if (k && !used(v)) return; if (v.beats.length === 1 && isRest(v.beats[0])) { v.beats = fill(0, end).map((q, j) => (j ? q : { ...q, automations: v.beats[0].automations || [] })); return; } this.refitVoice(v, end); }); });
      return true;
    });
  }
  repeat(a, b, times) {
    return this.edit(() => { const M = this.d.masterbars; if (times > 1) { M[a] = { ...M[a], isrepeatstart: true }; M[b] = { ...M[b], repeatcount: times }; } else for (let k = a; k <= b; k++) M[k] = { ...M[k], isrepeatstart: false, repeatcount: 0, alternateendings: 0 }; });
  }

  // ───────────────────────── pistes
  addTrack(AT, kind, name) {
    const src = blankScore(AT, kind), T = src.tracks[0], B = T.staves[0].bars[0];
    return this.edit(() => {
      const taken = new Set(this.d.tracks.flatMap((t) => [t.playbackinfo.primarychannel, t.playbackinfo.secondarychannel]));
      if (!T.staves[0].ispercussion) { const free = [...Array(16).keys()].filter((c) => c !== 9 && !taken.has(c)); T.playbackinfo.primarychannel = free[0] ?? 14; T.playbackinfo.secondarychannel = free[1] ?? free[0] ?? 15; }
      T.name = name || T.name; T.shortname = short(T.name);
      const k = KINDS.find((x) => x.id === kind);
      const bars = this.d.masterbars.map((_, i) => { const x = this.blankBar(B); if (i === 0 && k?.prog != null) x.voices[0].beats[0].automations = [{ islinear: false, type: 2, value: k.prog, ratioposition: 0, text: '', isvisible: true }]; return x; });
      T.staves[0].bars = bars; T.staves.slice(1).forEach((s) => { const L = s.bars[0]; s.bars = this.d.masterbars.map(() => this.blankBar(L)); });
      const like = this.d.tracks.find((t) => !t.staves[0].ispercussion)?.staves[0].bars;
      if (like && !T.staves[0].ispercussion) for (const s of T.staves) s.bars.forEach((x, i) => { x.keysignature = like[i].keysignature || 0; x.keysignaturetype = like[i].keysignaturetype || 0; });
      this.d.tracks.push(T);
      Object.assign(this.cur, { t: this.d.tracks.length - 1, st: 0, v: 0, i: 0, s: 1 });
    });
  }
  /** Les sons choisis (par rang de piste) suivent quand une piste disparaît. */
  deleteTrack(t) {
    if (this.d.tracks.length < 2) throw new EditError('Il faut garder au moins une piste');
    return this.edit(() => { this.d.tracks.splice(t, 1); this.d.sounds = Object.fromEntries(Object.entries(this.d.sounds || {}).filter(([k]) => +k !== t).map(([k, v]) => [+k > t ? k - 1 : k, v])); this.cur.t = Math.min(this.cur.t > t ? this.cur.t - 1 : this.cur.t, this.d.tracks.length - 1); this.cur.i = 0; });
  }
  /** Échange de place avec la voisine ; les sons choisis suivent. */
  moveTrack(t, dir) {
    const o = t + dir; if (o < 0 || o >= this.d.tracks.length) return false;
    return this.edit(() => { const L = this.d.tracks; [L[t], L[o]] = [L[o], L[t]]; const S = { ...(this.d.sounds || {}) }, a = S[t], b = S[o]; delete S[t]; delete S[o]; if (a) S[o] = a; if (b) S[t] = b; this.d.sounds = S; this.cur.t = o; });
  }
  copyTrack(t) {
    return this.edit(() => {
      const T = structuredClone(this.d.tracks[t]); T.name = `${T.name} (2)`; T.staves.forEach((s) => { s.bars = s.bars.map((b) => this.fresh(b)); });
      const taken = new Set(this.d.tracks.flatMap((x) => [x.playbackinfo.primarychannel, x.playbackinfo.secondarychannel]));
      if (!T.staves[0].ispercussion) { const free = [...Array(16).keys()].filter((c) => c !== 9 && !taken.has(c)); if (free.length) { T.playbackinfo.primarychannel = free[0]; T.playbackinfo.secondarychannel = free[1] ?? free[0]; } }
      this.d.tracks.push(T); if (this.d.sounds?.[t]) this.d.sounds = { ...this.d.sounds, [this.d.tracks.length - 1]: this.d.sounds[t] }; this.cur.t = this.d.tracks.length - 1;
    });
  }
  /** Instrument de la piste : programme General MIDI (lisible par tous les logiciels) et son choisi dans MusiMix. */
  setSound(t, prog, sound) {
    return this.edit(() => {
      const S = { ...(this.d.sounds || {}) }; if (sound) S[t] = sound; else delete S[t]; this.d.sounds = S;
      if (prog == null || this.d.tracks[t].staves[0].ispercussion) return;
      const T = this.ownTrack(t); T.playbackinfo = { ...T.playbackinfo, program: prog };
      const b = T.staves[0].bars[0] = structuredClone(T.staves[0].bars[0]), q = b.voices[0].beats[0]; q.automations = [...(q.automations || []).filter((a) => a.type !== 2), { islinear: false, type: 2, value: prog, ratioposition: 0, text: '', isvisible: true }];
    });
  }
  /** Volume et panoramique de 0 à 16, gardés dans le fichier. */
  setMix(t, patch) { return this.edit(() => { this.d.tracks[t] = { ...this.d.tracks[t], playbackinfo: { ...this.d.tracks[t].playbackinfo, ...patch } }; }); }
  renameTrack(t, name) { return this.edit(() => { this.d.tracks[t] = { ...this.d.tracks[t], name, shortname: short(name) }; }); }
  setTuning(t, tunings, capo) {
    const lost = this.tuning(t).length - tunings.length;
    return this.edit(() => {
      const S = this.ownTrack(t).staves[0]; S.stringtuning = { isstandard: false, name: '', tunings }; S.capo = capo;
      // cordes ajoutées ou retirées du côté grave : les cases restent sur les mêmes cordes
      if (lost) S.bars = S.bars.map((b) => { const x = structuredClone(b); for (const v of x.voices) for (const q of v.beats) q.notes = (q.notes || []).map((n) => ({ ...n, string: n.string - lost })).filter((n) => n.string > 0); return x; });
    });
  }

  // ───────────────────────── vers alphaTab
  /** Contenu mesure par mesure, pour vérifier qu'un fichier relu est bien le même. */
  print() { const T = (st) => st.stringtuning?.tunings || []; return this.d.tracks.map((t) => t.staves.map((st) => st.bars.map((b) => b.voices.map((v) => (v.beats.every((q) => q.isempty) ? '' : v.beats.map((q) => `${q.gracetype ? 'o' : `${q.duration}.${q.dots || 0}.${Math.max(1, q.tupletnumerator || 1)}`}:${(q.notes || []).map((n) => (st.ispercussion ? 'd' : n.string > 0 && T(st).length ? T(st)[T(st).length - n.string] + n.fret + (st.capo || 0) : (n.octave || 0) * 12 + (n.tone || 0))).sort().join('+')}`).join(' '))).filter(Boolean).join('|')))); }

  /** Partition alphaTab ; only : une seule piste (affichage, bien plus rapide). */
  score(AT, only = null) {
    const { sounds: _s, page: _p, ...d } = this.d, T = only === null ? d.tracks : [d.tracks[only]];
    // les liens par numéro (liaisons, coulés) ne sont gardés que si les deux notes existent encore
    const tracks = T.map((t) => {
      const ids = new Set(); for (const s of t.staves) for (const b of s.bars) for (const v of b.voices) for (const q of v.beats) for (const n of q.notes || []) ids.add(n.id);
      const bad = (n) => 'tieoriginnoteid' in n || 'tiedestinationnoteid' in n || LINKS.some((k) => k in n && !ids.has(n[k]));
      return { ...t, staves: t.staves.map((s) => ({ ...s, bars: s.bars.map((b, i) => ({ ...b, index: i, voices: b.voices.map((v) => (v.beats.some((q) => q.notes?.some(bad)) ? { ...v, beats: v.beats.map((q) => (q.notes?.some(bad) ? { ...q, notes: q.notes.map((n) => (bad(n) ? unlink({ ...n }, ids) : n)) } : q)) } : v)) })) })) };
    });
    // numéros uniques pour chaque mesure, voix et temps : le format Guitar Pro s'en sert pour retrouver chaque élément
    let u = 0;
    for (const t of tracks) for (const s of t.staves) s.bars = s.bars.map((b) => ({ ...b, id: u++, voices: b.voices.map((v) => ({ ...v, id: u++, beats: v.beats.map((q) => ({ ...q, id: u++ })) })) }));
    const sc = AT.model.JsonConverter.jsObjectToScore({ ...d, tracks }, new AT.Settings());
    return sc;
  }
  /** Fichier Guitar Pro (.gp). Ce format n'a que 4 points par bend : une courbe plus compliquée est ramenée à son dessin principal. */
  file(AT) {
    const sc = this.score(AT);
    for (const t of sc.tracks) for (const st of t.staves) for (const b of st.bars) for (const v of b.voices) for (const q of v.beats) {
      if (q.whammyBarPoints?.length > 4) q.whammyBarPoints = four(q.whammyBarPoints);
      for (const n of q.notes) if (n.bendPoints?.length > 4) n.bendPoints = four(n.bendPoints);
    }
    return withWidths(sc, () => new AT.exporter.Gp7Exporter().export(sc, new AT.Settings()));
  }
}

/**
 * alphaTab relit la largeur des mesures d'un fichier Guitar Pro mais ne l'écrit pas : on l'ajoute au texte de la partition
 * au moment où il le convertit en octets (l'export se fait d'un seul coup, rien d'autre ne passe pendant ce temps).
 */
function withWidths(sc, run) {
  const W = new Map(), M = sc.masterBars.map((m) => m.displayScale ?? 1);
  for (const t of sc.tracks) for (const st of t.staves) for (const b of st.bars) if ((b.displayScale ?? 1) !== 1) W.set(String(b.id), b.displayScale);
  if (!W.size && M.every((w) => w === 1)) return run();
  const prop = (id, w) => `<XProperty id="${id}"><Double>${w}</Double></XProperty>`, P = TextEncoder.prototype, enc = P.encode;
  P.encode = function (s) {
    if (typeof s === 'string' && s.includes('<GPIF')) {
      let k = 0;
      s = s.replace(/(<Bar id="(\d+)">[\s\S]*?)(<\/Bar>)/g, (all, head, id, end) => (W.has(id) ? `${head}<XProperties>${prop('1124139520', W.get(id))}</XProperties>${end}` : all))
        .replace(/<MasterBar>[\s\S]*?<\/MasterBar>/g, (m) => { const w = M[k++]; return w === 1 ? m : m.includes('</XProperties>') ? m.replace('</XProperties>', `${prop('1124073984', w)}</XProperties>`) : m.replace('</MasterBar>', `<XProperties>${prop('1124073984', w)}</XProperties></MasterBar>`); });
    }
    return enc.call(this, s);
  };
  try { return run(); } finally { P.encode = enc; }
}

/** Départ, sommet (début et fin du palier), arrivée. */
function four(P) {
  const z = P.length - 1; let a = 1; for (let k = 1; k < z; k++) if (Math.abs(P[k].value - P[0].value) > Math.abs(P[a].value - P[0].value)) a = k;
  let b = a; while (b + 1 < z && P[b + 1].value === P[a].value) b++;
  return [P[0], P[a], P[b], P[z]];
}

const LINKS = ['slurdestinationnoteid', 'slideoriginnoteid', 'slidetargetnoteid', 'hammerpulloriginnoteid', 'hammerpulldestinationnoteid', 'slurorigindnoteid', 'sluroriginnoteid'];
/** Les liaisons se retrouvent par corde ; les coulés écrits entre deux notes disparaissent si l'une a disparu. */
function unlink(n, ids = null) { delete n.tieoriginnoteid; delete n.tiedestinationnoteid; for (const k of LINKS) if (k in n && !ids?.has(n[k])) { delete n[k]; if (k.startsWith('slur')) n.isslurdestination = false; } return n; }

/** Effets simples : champ, valeur, valeur neutre ; beat : porté par le temps, sinon par la note. */
const n1 = (k, on = true, off = false, set) => ({ k, on, off, set }), b1 = (k, on = true, off = false, set) => ({ k, on, off, set, beat: true });
export const FX = {
  tie: n1('istiedestination'), hammer: n1('ishammerpullorigin'), palm: n1('ispalmmute'), dead: n1('isdead'), ghost: n1('isghost'), ring: n1('isletring'), stac: n1('isstaccato'), ltap: n1('islefthandtapped'),
  vib: n1('vibrato', 1, 0), vibw: n1('vibrato', 2, 0), accent: n1('accentuated', 1, 0), heavy: n1('accentuated', 2, 0), tenuto: n1('accentuated', 3, 0),
  slide: n1('slideouttype', 1, 0), slideleg: n1('slideouttype', 2, 0), slideup: n1('slideouttype', 3, 0), slidedown: n1('slideouttype', 4, 0), pickdown: n1('slideouttype', 5, 0), pickup: n1('slideouttype', 6, 0), slidefrom: n1('slideintype', 1, 0), slideover: n1('slideintype', 2, 0),
  harm: n1('harmonictype', 1, 0, (n) => { n.harmonicvalue = n.fret; }), harmart: n1('harmonictype', 2, 0, (n) => { n.harmonicvalue = 12; }), harmpinch: n1('harmonictype', 3, 0, (n) => { n.harmonicvalue = 12; }), harmtap: n1('harmonictype', 4, 0, (n) => { n.harmonicvalue = 12; }), harmsemi: n1('harmonictype', 5, 0, (n) => { n.harmonicvalue = 12; }),
  turn: n1('ornament', 2, 0), iturn: n1('ornament', 1, 0), mordent: n1('ornament', 4, 0), umordent: n1('ornament', 3, 0),
  up: b1('pickstroke', 1, 0), down: b1('pickstroke', 2, 0), tap: b1('tap'), slap: b1('slap'), pop: b1('pop'),
  brushup: b1('brushtype', 1, 0, (x) => { x.brushduration = 60; }), brushdown: b1('brushtype', 2, 0, (x) => { x.brushduration = 60; }), arpup: b1('brushtype', 3, 0, (x) => { x.brushduration = 240; }), arpdown: b1('brushtype', 4, 0, (x) => { x.brushduration = 240; }),
  trem8: b1('tremolopicking', { marks: 1, style: 0 }, null), trem16: b1('tremolopicking', { marks: 2, style: 0 }, null), trem32: b1('tremolopicking', { marks: 3, style: 0 }, null),
  fadein: b1('fade', 1, 0), fadeout: b1('fade', 2, 0), swell: b1('fade', 3, 0), cresc: b1('crescendo', 1, 0), decresc: b1('crescendo', 2, 0), wahopen: b1('wahpedal', 1, 0), wahclose: b1('wahpedal', 2, 0),
  oct8: b1('ottava', 1, 2), oct8b: b1('ottava', 3, 2), deadslap: b1('deadslapped'), golpe: b1('golpe', 2, 0),
};

/** Doigté d'un accord ou d'une note près de la main : [[corde, case], …] du grave à l'aigu, ou null. */
export function fingering(pitches, tuning, hand = 2) {
  const P = [...new Set(pitches)].sort((a, b) => a - b), n = tuning.length; let best = null;
  const go = (k, busy, F) => {
    if (k === P.length) {
      const fr = F.map((x) => x[1]).filter((f) => f > 0), span = fr.length ? Math.max(...fr) - Math.min(...fr) : 0;
      const c = F.reduce((q, [, f]) => q + (f ? Math.abs(f - hand) : 0.8), 0) + (span > 4 ? 40 + span * 5 : span * 0.5);
      if (!best || c < best.c) best = { c, F: [...F] };
      return;
    }
    for (let s = 1; s <= n; s++) { const f = P[k] - tuning[n - s]; if (busy & (1 << s) || f < 0 || f > 24) continue; F.push([s, f]); go(k + 1, busy | (1 << s), F); F.pop(); }
  };
  if (P.length && P.length <= n) go(0, 0, []);
  return best?.F || null;
}

/** Piano, voix, vents… : Guitar Pro les range sur des cordes fictives ; ici, de vraies notes de portée. */
function toPitched(t, st) {
  const T = st.stringtuning?.tunings || [], p = t.playbackinfo.program;
  if (st.ispercussion || st.showtablature || !T.length || (p >= 24 && p <= 39) || (p >= 104 && p <= 107)) return;
  if (st.bars.some((b) => b.voices.some((v) => v.beats.some((q) => q.notes?.some((n) => n.slideouttype || n.slideintype || n.bendtype || n.ishammerpullorigin))))) return; // écrit comme une guitare : on garde les cordes
  for (const b of st.bars) for (const v of b.voices) for (const q of v.beats) for (const n of q.notes || []) if (n.string > 0) { const m = T[T.length - n.string] + n.fret + (st.capo || 0); delete n.string; delete n.fret; n.octave = Math.floor(m / 12); n.tone = m % 12; }
  st.stringtuning = { isstandard: false, name: '', tunings: [] }; st.capo = 0;
}
