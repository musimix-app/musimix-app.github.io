// MusiMix — partie Batterie dans le lecteur : « Feuille de route » (parties, mesures restantes, arrêts, breaks,
// lisible de loin) et « Kit » (notes qui tombent, batterie électronique en MIDI ou pads à l'écran).

import { db } from '../db.js';
import { esc, icon, toast, dialog } from '../ui.js';
import { midi } from '../midi-input.js';
import { parseMidi } from '../midi.js';
import { sharedContext } from '../audio-core.js';
import { sharedBank } from '../keys/sounds.js';
import { ACC_STYLES } from '../accomp.js';
import { LANES, laneOf, kitMap, saveKitMap, clickGrid, roadmap, roadAt, roadAlert, analyzeDrumStem, notesFromGm, grooveNotes, Judge, medianOf } from '../drums.js';

const LS = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setLS = (k, v) => { try { localStorage.setItem(k, v); } catch { /* */ } };
const plural = (n) => (n > 1 ? 's' : '');

// ─────────────────────────────────────────────────────────── données communes ──

/** Feuille de route du morceau ouvert (recalculée quand les parties ou l'horloge changent). */
export function buildRoad(pl) {
  const s = pl.song, ck = pl.masterClock();
  const map = s.drumMap?.v === 1 && s.drumMap.sig === drumSig(pl) ? s.drumMap : null;
  const road = roadmap({ sections: pl.sections || [], off: (s.prefs.offset || 0) / 1000, bars: ck.bars, dur: s.duration || pl.engine.duration || 0, drums: map });
  road.bpb = ck.bpb || 4;
  road.drums = map ? { silent: map.silent, fills: map.fills } : null;
  return road;
}

const drumStem = (s) => (s.stems || []).find((x) => x.kind === 'drums' && x.sep && x.blobId) || (s.stems || []).find((x) => x.kind === 'drums' && !x.auto && x.blobId) || null;

function drumSig(pl) {
  const b = pl.masterClock().bars, st = drumStem(pl.song);
  return st && b.length ? `${st.blobId}|${b.length}|${b[0].toFixed(2)}|${b[b.length - 1].toFixed(2)}` : '';
}

/** Une fois par morceau : arrêts et breaks repérés dans la piste batterie. */
export async function ensureDrumMap(pl) {
  const s = pl.song, sig = drumSig(pl), st = drumStem(s);
  if (!st || !sig || (s.drumMap?.v === 1 && s.drumMap.sig === sig) || pl._drumBusy === sig) return false;
  pl._drumBusy = sig;
  try {
    const blob = await db.getBlob(st.blobId);
    if (!blob) return false;
    const r = await analyzeDrumStem(blob, pl.masterClock().bars, s.duration || pl.engine.duration || 0);
    if (pl.song !== s || drumSig(pl) !== sig) return false;
    s.drumMap = { v: 1, sig, ...r };
    pl.saveSong();
    return true;
  } catch (err) { console.warn('Analyse de la batterie', err); return false; } finally { if (pl._drumBusy === sig) pl._drumBusy = null; }
}

/** Réglages du clic (mêmes commandes dans les réglages du morceau, la feuille de route et le kit). */
export function clickHtml(pl) {
  const m = pl.engine.metronome;
  const seg = (k, list) => `<span class="seg">${list.map(([v, l, t]) => `<button type="button" data-act="ck-${k}" data-v="${v}" class="${String(m[k]) === String(v) ? 'on' : ''}" title="${t}" aria-label="${t}">${l}</button>`).join('')}</span>`;
  return `<div class="ck-box${m.on ? ' on' : ''}">
    <button type="button" class="ck-sw${m.on ? ' on' : ''}" data-act="metro" aria-pressed="${m.on}">${icon('metro')} Clic <b>${m.on ? 'oui' : 'non'}</b></button>
    <label class="ck-vol"><span>Volume</span><input type="range" data-ck="volume" min="0.05" max="1" step="0.01" value="${m.volume}" aria-label="Volume du clic"></label>
    ${seg('sub', [[1, '♩', 'À la noire'], [2, '♫', 'À la croche'], [3, '3', 'Au triolet'], [4, '4×', 'À la double-croche']])}
    ${seg('pattern', [['all', 'Tous', 'Clic sur tous les temps'], ['back', '2 et 4', 'Clic sur les temps 2 et 4'], ['one', '1', 'Clic sur le premier temps seulement']])}
    <button type="button" class="chip${m.accent ? ' on' : ''}" data-act="ck-accent" aria-pressed="${m.accent}" title="Le premier temps de chaque mesure sonne plus aigu">Accent sur le 1</button>
    <small class="ck-st">${pl.clickLive ? 'suit le tempo du disque' : pl._clBeatsBusy ? 'écoute du tempo du disque…' : 'suit les mesures du morceau'}</small>
  </div>`;
}

// ─────────────────────────────────────────────────────────── feuille de route ──

export class RoadView {
  constructor(pl, host) {
    this.pl = pl; this.host = host;
    host.addEventListener('click', (e) => this.onClick(e));
  }

  render() {
    const pl = this.pl, road = this.road = buildRoad(pl), s = pl.song;
    this.key = null;
    if (road.blocks.length === 0) {
      this.host.innerHTML = `<div class="road-empty"><p>Il manque le tempo et les mesures de ce morceau.</p><button class="btn primary" data-act="prep">${icon('tap')} Préparer le morceau</button></div>`;
      return;
    }
    const sil = new Set(road.drums?.silent || []), fil = new Set(road.drums?.fills || []);
    const notes = s.drumNotes || {};
    this.host.innerHTML = `
      <div class="road-now">
        <div class="road-sec" data-r="sec"></div>
        <div class="road-count"><b data-r="left"></b><span data-r="leftl"></span></div>
        <div class="road-beats" aria-hidden="true">${Array.from({ length: road.bpb }, () => '<i></i>').join('')}</div>
        <div class="road-alert" data-r="alert" role="status"></div>
        <div class="road-note" data-r="note"></div>
        <div class="road-next" data-r="next"></div>
      </div>
      <div class="road-click">${clickHtml(pl)}</div>
      <div class="road-list">${road.blocks.map((b, i) => `
        <div class="road-row k-${esc(b.kind || 'verse')}" data-b="${i}">
          <button type="button" class="road-lab" data-bar="${b.a}"><b>${esc(b.label)}</b><small>${b.n} mes.</small></button>
          <div class="road-bars">${Array.from({ length: b.n }, (_, k) => { const n = b.a + k; return `<button type="button" data-bar="${n}" class="${sil.has(n) ? 'sil' : fil.has(n) ? 'fil' : ''}" aria-label="Mesure ${n + 1}${sil.has(n) ? ', silence' : fil.has(n) ? ', break' : ''}" title="Mesure ${n + 1}${sil.has(n) ? ' : silence' : fil.has(n) ? ' : break probable' : ''}"></button>`; }).join('')}</div>
          <button type="button" class="road-memo${notes[noteKey(b, road)] ? ' has' : ''}" data-memo="${i}">${notes[noteKey(b, road)] ? esc(notes[noteKey(b, road)]) : '+ note'}</button>
        </div>`).join('')}
        <p class="road-leg">${road.drums ? '<i class="sil"></i> silence de la batterie <i class="fil"></i> break probable · touche une mesure pour y aller' : drumStem(s) ? 'Je cherche les arrêts et les breaks dans la piste batterie…' : 'Sépare les pistes du morceau (Préparation) pour voir aussi les arrêts et les breaks.'}</p>
      </div>`;
    this.cells = [...this.host.querySelectorAll('.road-bars button')];
    this.rows = [...this.host.querySelectorAll('.road-row')];
    this.r = Object.fromEntries([...this.host.querySelectorAll('[data-r]')].map((x) => [x.dataset.r, x]));
    this.dots = [...this.host.querySelectorAll('.road-beats i')];
    this.frame();
    ensureDrumMap(pl).then((ch) => { if (ch && pl.el && pl.mode === 'road') this.render(); });
  }

  frame() {
    const road = this.road, pl = this.pl;
    if (!road?.blocks.length || !this.r) return;
    const p = roadAt(road, pl.engine.displayTime, road.bpb);
    const key = `${p.bar}|${p.beat}`;
    if (key === this.key) return;
    const newBar = p.bar !== this.bar; this.key = key; this.bar = p.bar;
    this.dots.forEach((d, i) => d.classList.toggle('on', i === p.beat));
    if (!newBar && this.painted === road) return;
    this.painted = road;
    const b = road.blocks[Math.max(0, p.block)], nx = road.blocks[Math.max(0, p.block) + 1];
    const { sec, left, leftl, next, alert, note } = this.r;
    if (p.bar < 0) { sec.textContent = 'Départ'; left.textContent = ''; leftl.textContent = 'le morceau commence'; next.innerHTML = `d’abord <b>${esc(b.label)}</b> · ${b.n} mes.`; }
    else {
      sec.textContent = b.label;
      left.textContent = p.left;
      leftl.textContent = p.left === 1 ? 'dernière mesure' : 'mesures restantes';
      next.innerHTML = nx ? `ensuite <b>${esc(nx.label)}</b> · ${nx.n} mes.` : 'puis <b>fin</b>';
    }
    this.host.classList.toggle('last', p.left === 1);
    const a = roadAlert(road.drums, p.bar, road.bars.length);
    alert.textContent = a?.text || ''; alert.className = 'road-alert' + (a ? ' k-' + a.kind : '');
    note.textContent = pl.song.drumNotes?.[noteKey(b, road)] || '';
    this.cells.forEach((c, i) => { c.classList.toggle('done', i < p.bar); c.classList.toggle('now', i === p.bar); });
    this.rows.forEach((r, i) => {
      const on = i === p.block;
      if (on && !r.classList.contains('on')) { const L = r.parentNode; L.scrollTo({ top: r.offsetTop - L.offsetTop - L.clientHeight * 0.25, behavior: 'smooth' }); }
      r.classList.toggle('on', on);
    });
  }

  async onClick(e) {
    const bar = e.target.closest('[data-bar]');
    if (bar) { this.pl.engine.seek(Math.max(0, this.road.bars[+bar.dataset.bar] + 0.005)); this.key = null; this.frame(); return; }
    const m = e.target.closest('[data-memo]');
    if (!m) return;
    const b = this.road.blocks[+m.dataset.memo], s = this.pl.song, k = noteKey(b, this.road);
    const d = dialog(`<form class="dlg"><h2>${esc(b.label)}</h2><label class="field"><span>Ta note pour cette partie</span><input name="n" maxlength="60" value="${esc(s.drumNotes?.[k] || '')}" placeholder="ex. ride, toms, doux…" autocomplete="off"></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Enregistrer</button></div></form>`, {
      onOpen: (el, close) => { el.querySelector('input').focus(); el.querySelector('form').addEventListener('submit', (ev) => { ev.preventDefault(); close({ v: el.querySelector('input').value.trim() }); }); },
    });
    const r = await d.done;
    if (!r || this.pl.song !== s) return;
    s.drumNotes = { ...(s.drumNotes || {}) };
    if (r.v) s.drumNotes[k] = r.v; else delete s.drumNotes[k];
    this.pl.saveSong(); this.render();
  }
}

/** Une note suit sa partie même si le début bouge un peu : libellé + rang parmi les parties du même nom. */
function noteKey(b, road) { return `${b.label}#${road.blocks.filter((x) => x.label === b.label && x.a < b.a).length + 1}`; }

// ─────────────────────────────────────────────────────────── sons du kit ──

let noise = null;
function noiseOf(ctx) {
  if (noise) return noise;
  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noise;
}

/** Joue un élément. Peaux et charleston fermé : banque MusiMix ; cymbales et charleston ouvert : synthèse. */
export function playPad(ctx, dest, lane, vel, when, open = false) {
  const def = LANES.find((l) => l.id === lane);
  const cym = lane === 'crash' || lane === 'ride' || (lane === 'hihat' && open);
  if (!cym) {
    const inst = sharedBank().get('drums');
    return inst?.zones?.length ? inst.noteOn(ctx, dest, def.gm, vel, when) : null;
  }
  const dur = lane === 'crash' ? 1.6 : lane === 'ride' ? 0.9 : 0.35, lv = vel * (lane === 'crash' ? 0.4 : lane === 'ride' ? 0.2 : 0.28);
  const g = ctx.createGain(), hp = ctx.createBiquadFilter(), n = ctx.createBufferSource();
  hp.type = 'highpass'; hp.frequency.value = lane === 'crash' ? 4200 : 6500;
  g.gain.setValueAtTime(lv, when); g.gain.exponentialRampToValueAtTime(0.0005, when + dur);
  n.buffer = noiseOf(ctx); n.connect(hp); hp.connect(g); g.connect(dest);
  n.start(when, Math.random()); n.stop(when + dur);
  const oscs = [];
  // partiels inharmoniques : le « métal » de la cymbale
  for (const f of lane === 'ride' ? [3140, 4210, 5230, 6870] : [2510, 3460, 4370, 5790]) {
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = 'square'; o.frequency.value = f; og.gain.value = lane === 'ride' ? 0.16 : 0.07;
    o.connect(og).connect(hp); o.start(when); o.stop(when + dur); oscs.push(o);
  }
  n.onended = () => { try { g.disconnect(); hp.disconnect(); } catch { /* */ } };
  return { src: n, g, oscs };
}

// ─────────────────────────────────────────────────────────── kit ──

const GRADES = { perfect: 'Parfait', good: 'Bien', early: 'En avance', late: 'En retard', extra: 'En trop', free: '' };
const GCOL = { perfect: '#3ddc97', good: '#a8dc3d', early: '#58b8ff', late: '#ffb52e', extra: '#9aa0ab', miss: '#ff5a5f' };

export class KitView {
  constructor(pl, host) {
    this.pl = pl; this.host = host;
    this.on = false;
    this.offset = +LS('mmx-kit-offset', 0) || 0;        // ms : retard de la chaîne batterie → MusiMix
    this.sound = LS('mmx-kit-sound', '0') === '1';       // MusiMix joue le son des frappes MIDI
    this.demo = false;                                   // entendre le rythme à jouer
    this.map = kitMap();
    this.flash = {}; this.last = {}; this.recent = []; this.voices = [];
    this.host.innerHTML = `
      <div class="kit-bar">
        <label class="kit-src"><span>À jouer</span><select class="sel-sm" data-k="src"></select></label>
        <button type="button" class="chip" data-k="demo" title="MusiMix joue le rythme avec le morceau">Entendre le rythme</button>
        <button type="button" class="chip" data-k="sound" title="Si ta batterie n’a pas son propre son">Son des frappes</button>
        <button type="button" class="chip" data-k="setup">Mon kit</button>
        <span class="kit-midi" data-r="midi"></span>
      </div>
      <div class="kit-click"></div>
      <div class="kit-stage"><canvas></canvas><div class="kit-res" hidden></div></div>
      <div class="kit-foot"><div class="kit-gauge" title="Tes dernières frappes : à gauche en avance, à droite en retard"><span>avance</span><div><i class="mid"></i></div><span>retard</span></div><output data-r="live"></output></div>`;
    this.cv = host.querySelector('canvas');
    this.g = this.cv.getContext('2d');
    this.res = host.querySelector('.kit-res');
    this.gauge = host.querySelector('.kit-gauge div');
    host.addEventListener('click', (e) => this.onClick(e));
    host.querySelector('[data-k="src"]').addEventListener('change', (e) => { pl.song.prefs.kit = { ...(pl.song.prefs.kit || {}), src: e.target.value }; pl.saveSong(); this.load(); });
    this.cv.addEventListener('pointerdown', (e) => this.onPad(e));
    this._raw = (e) => this.onMidi(e.detail);
    this._dev = () => this.midiState();
    this._ev = {
      seek: () => this.restart(), play: () => { this.clock = []; this.restart(); },
      pause: () => { this.cut(); this.summary(); }, looped: () => { this.summary(true); this.judge?.clear(); this.restart(); },
      rate: () => { this.clock = []; },
    };
  }

  async open() {
    if (this.on) return;
    this.on = true; this.clock = [];
    for (const [k, f] of Object.entries(this._ev)) this.pl.engine.addEventListener(k, f);
    this.ro = new ResizeObserver(() => this.size()); this.ro.observe(this.cv.parentNode);
    this.size(); this.paintBar(); this.renderClick();
    sharedBank().load('drums').catch(() => {});
    midi.addEventListener('raw', this._raw); midi.addEventListener('devices', this._dev);
    midi.raw = true;
    this.loop();
    await this.load();
    if (midi.supported) { try { await midi.enable(); } catch (err) { this.midiErr = err.message; } }
    if (!this.on) return;
    this.midiState();
  }

  close() {
    if (!this.on) return;
    this.on = false; this.cut(); cancelAnimationFrame(this.raf); this.ro?.disconnect();
    for (const [k, f] of Object.entries(this._ev)) this.pl.engine.removeEventListener(k, f);
    midi.removeEventListener('raw', this._raw); midi.removeEventListener('devices', this._dev);
    midi.raw = false;
    if (!this.pl.midiOn) midi.disable();
  }

  renderClick() { const b = this.host.querySelector('.kit-click'); if (b) b.innerHTML = clickHtml(this.pl); }

  // ── ce qu'il y a à jouer
  async load() {
    const pl = this.pl, s = pl.song, tok = this._tok = {};
    this.grid = clickGrid(s, pl.masterClock());
    if (!this.midiNotes && s.midi?.blobId) {
      try {
        const b = await db.getBlob(s.midi.blobId);
        if (b) this.midiNotes = parseMidi(await b.arrayBuffer()).tracks.filter((t) => t.channels.includes(9)).flatMap((t) => t.notes);
      } catch (err) { console.warn('Batterie du MIDI', err); }
    }
    await ensureDrumMap(pl);
    if (this._tok !== tok || !this.on) return;
    const road = buildRoad(pl), opts = [];
    if (this.midiNotes?.length) opts.push(['midi', 'La batterie du fichier MIDI']);
    if (s.score?.drums?.length) opts.push(['score', 'La batterie de la partition']);
    else if (s.score && s.score.fmt !== 'asciitab') opts.push(['score?', 'Partition : ouvre d’abord la vue Partition']);
    if (this.grid.beats.length > 4) for (const [k, l] of ACC_STYLES) opts.push(['g:' + k, `Rythme simple : ${l}`]);
    opts.push(['free', 'Jeu libre (justesse seulement)']);
    const ok = opts.filter((o) => o[0] !== 'score?'), want = s.prefs.kit?.src, src = this.src = ok.some((o) => o[0] === want) ? want : ok[0][0];
    this.host.querySelector('[data-k="src"]').innerHTML = opts.map(([v, l]) => `<option value="${v}"${v === 'score?' ? ' disabled' : ''}${v === src ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const notes = src === 'midi' ? notesFromGm(this.midiNotes) : src === 'score' ? notesFromGm(s.score.drums.map(([t, pitch, vel]) => ({ t, pitch, vel })))
      : src.startsWith('g:') ? grooveNotes({ style: src.slice(2), grid: this.grid, bpb: road.bpb, road, drums: road.drums }) : [];
    this.judge = new Judge({ notes, grid: this.grid, swap: src.startsWith('g:') });
    this.host.querySelector('[data-k="demo"]').disabled = !notes.length;
    this.recent = []; this.res.hidden = true;
    this.restart();
  }

  restart() {
    const t = this.pl.engine.currentTime;
    this.judge?.rewind(t); this.cut();
    this.next = this.judge ? this.judge.lower(t) : 0;
    if (!this.pl.engine.playing) this.judge?.clear();
  }

  // ── frappes
  /** Temps du morceau entendu à l'instant ts (performance.now) : médiane des dernières images, sans à-coups. */
  songTime(ts) {
    const e = this.pl.engine;
    if (!e.playing || !this.clock.length) return e.displayTime;
    return medianOf(this.clock) + (ts / 1000) * e.rate;
  }

  onMidi({ st, d1, d2, ts }) {
    if ((st & 0xf0) !== 0x90 || !d2 || !this.on) return;
    if (this.learn) { this.learn(d1); return; }
    const lane = laneOf(d1, this.map);
    if (!lane) { this.host.querySelector('[data-r="live"]').textContent = `Frappe inconnue (note ${d1}) : « Mon kit » pour l’apprendre`; return; }
    if (this.sound) this.hear(lane, d2 / 127, d1 === 46 || d1 === 26);
    this.strike(lane, (ts || performance.now()) - this.offset);
  }

  onPad(e) {
    const r = this.cv.getBoundingClientRect(), i = Math.floor(((e.clientX - r.left) / r.width) * LANES.length);
    const l = LANES[Math.max(0, Math.min(LANES.length - 1, i))];
    if (e.clientY - r.top < r.height * 0.45) return; // on ne joue que dans la moitié basse
    e.preventDefault();
    this.hear(l.id, 0.85); this.strike(l.id, e.timeStamp || performance.now());
  }

  hear(lane, vel, open) { const c = sharedContext(); playPad(c, c.destination, lane, vel, c.currentTime, open); }

  strike(lane, ts) {
    const now = performance.now();
    if (now - (this.last[lane] || 0) < 30) return; // double déclenchement d'un pad
    this.last[lane] = now;
    const e = this.pl.engine;
    let r = { grade: 'free', dt: null };
    if (e.playing && this.judge) {
      r = this.judge.hit(lane, this.songTime(ts), e.rate);
      if (r.dt != null) {
        this.recent.push(r.dt); if (this.recent.length > 24) this.recent.shift();
        this.res.hidden = true;
        this.paintLive(r);
      }
    }
    this.flash[lane] = { at: now, grade: r.grade };
  }

  paintLive(r) {
    const n = this.recent.length;
    this.gauge.innerHTML = '<i class="mid"></i>' + this.recent.map((d, i) => `<i style="left:${50 + Math.max(-1, Math.min(1, d / 0.1)) * 48}%;opacity:${(0.2 + 0.8 * ((i + 1) / n)).toFixed(2)};background:${GCOL[r.grade] && i === n - 1 ? GCOL[r.grade] : 'var(--ink-2)'}"></i>`).join('');
    const ms = Math.round(r.dt * 1000);
    this.host.querySelector('[data-r="live"]').textContent = `${GRADES[r.grade]}${Math.abs(ms) > 3 ? ` (${ms > 0 ? '+' : '−'}${Math.abs(ms)} ms)` : ''}`;
  }

  // ── bilan
  summary(lap = false) {
    if (!this.judge) return;
    const s = this.judge.stats();
    if (s.n < 8) return;
    const free = this.judge.free, m = s.mean;
    const lanes = Object.entries(this.judge.byLane).filter(([, l]) => l.ok + l.miss >= 4).map(([id, l]) => ({ name: LANES.find((x) => x.id === id).name, pct: Math.round((100 * l.ok) / (l.ok + l.miss)), mean: l.dts.length ? Math.round((l.dts.reduce((a, b) => a + b, 0) / l.dts.length) * 1000) : 0 }));
    this.res.hidden = false;
    this.res.innerHTML = `<h3>${lap ? 'Tour terminé' : 'Ton passage'}</h3>
      <div class="kit-figs">${free ? `<div><b>${s.n}</b><small>frappes</small></div>` : `<div><b>${s.pct} %</b><small>notes jouées</small></div>`}
        <div><b>${Math.abs(m) < 5 ? 'calé' : `${Math.abs(m)} ms`}</b><small>${Math.abs(m) < 5 ? 'sur le temps' : m < 0 ? 'en avance en moyenne' : 'en retard en moyenne'}</small></div>
        <div><b>±${s.sd} ms</b><small>${s.sd <= 15 ? 'très régulier' : s.sd <= 28 ? 'régulier' : s.sd <= 42 ? 'à resserrer' : 'irrégulier'}</small></div></div>
      ${free ? '' : `<ul>${lanes.map((l) => `<li><span>${esc(l.name)}</span><b>${l.pct} %</b><small>${Math.abs(l.mean) < 5 ? 'calé' : `${l.mean > 0 ? '+' : '−'}${Math.abs(l.mean)} ms`}</small></li>`).join('')}</ul>`}
      ${s.extra && !free ? `<p class="note">${s.extra} frappe${plural(s.extra)} en plus du rythme</p>` : ''}
      <button type="button" class="btn small ghost" data-k="res-x">Fermer</button>`;
    this._lastDts = this.judge.dts.slice();
  }

  // ── commandes
  onClick(e) {
    const b = e.target.closest('[data-k]');
    if (!b || b.tagName === 'SELECT') return;
    const k = b.dataset.k;
    if (k === 'res-x') this.res.hidden = true;
    if (k === 'demo') { this.demo = !this.demo; if (!this.demo) this.cut(); else this.next = this.judge?.lower(this.pl.engine.currentTime) || 0; this.paintBar(); }
    if (k === 'sound') { this.sound = !this.sound; setLS('mmx-kit-sound', this.sound ? '1' : '0'); sharedContext(); this.paintBar(); }
    if (k === 'setup') this.setup();
  }

  paintBar() {
    this.host.querySelector('[data-k="demo"]').classList.toggle('on', this.demo);
    this.host.querySelector('[data-k="sound"]').classList.toggle('on', this.sound);
  }

  midiState() {
    const o = this.host.querySelector('[data-r="midi"]'), d = midi.devices;
    o.textContent = !midi.supported ? 'Pas de MIDI sur ce navigateur (Chrome ou Edge) : joue sur l’écran' : d.length ? d.join(', ') : this.midiErr ? 'MIDI non autorisé : joue sur l’écran' : 'Branche ta batterie en USB, ou joue sur l’écran';
    o.classList.toggle('ok', d.length > 0);
  }

  /** Apprendre les pads un par un + décalage. */
  setup() {
    let i = -1;
    const map = { ...this.map };
    const d = dialog(`<div class="dlg kit-setup"><h2>Mon kit</h2>
      <p>Les batteries courantes sont reconnues toutes seules. Si un élément tombe dans la mauvaise colonne, apprends-le à MusiMix.</p>
      <div class="kit-learn"><b data-r="ask">Frappe chaque élément quand son nom s’affiche.</b><div class="kit-learn-b"><button type="button" class="btn small" data-s="go">Apprendre mon kit</button><button type="button" class="btn small ghost" data-s="skip" hidden>Passer</button><button type="button" class="btn small ghost" data-s="std">Réglage standard</button></div></div>
      <div class="opt-row"><span>Décalage des frappes<br><small class="note">si MusiMix te voit toujours en retard ou en avance</small></span><span class="stepper"><button type="button" data-s="-">−</button><output data-r="off"></output><button type="button" data-s="+">+</button></span></div>
      <button type="button" class="btn small ghost" data-s="auto"${this._lastDts?.length >= 16 ? '' : ' disabled'}>Caler d’après mon dernier passage</button>
      <p class="note">${this._lastDts?.length >= 16 ? 'Joue bien au clic avant de t’en servir : l’écart moyen de tes frappes devient le zéro.' : 'Pour caler tout seul : joue d’abord au moins 16 frappes bien sur le clic.'}</p>
      <div class="actions"><button type="button" class="btn primary" data-close="">Terminé</button></div></div>`);
    const q = (x) => d.el.querySelector(x);
    const off = () => { q('[data-r="off"]').textContent = `${this.offset} ms`; };
    const setOff = (v) => { this.offset = Math.max(-200, Math.min(300, Math.round(v))); setLS('mmx-kit-offset', String(this.offset)); off(); };
    const step = () => {
      i++;
      const l = LANES[i];
      q('[data-s="skip"]').hidden = !l; q('[data-s="go"]').hidden = !!l;
      q('[data-r="ask"]').textContent = l ? `Frappe : ${l.name}` : 'C’est noté !';
      if (!l) { this.learn = null; this.map = map; saveKitMap(map); i = -1; }
    };
    off();
    d.el.addEventListener('click', (e) => {
      const k = e.target.closest('[data-s]')?.dataset.s;
      if (k === '-' || k === '+') setOff(this.offset + (k === '+' ? 5 : -5));
      if (k === 'std') { this.map = {}; for (const x of Object.keys(map)) delete map[x]; saveKitMap(null); q('[data-r="ask"]').textContent = 'Réglage standard remis.'; }
      if (k === 'auto') { setOff(this.offset + medianOf(this._lastDts) * 1000); this._lastDts = null; e.target.disabled = true; }
      if (k === 'skip') step();
      if (k === 'go') {
        if (!midi.devices.length) { q('[data-r="ask"]').textContent = 'Aucune batterie détectée : branche-la en USB.'; return; }
        i = -1; let lastAt = 0;
        this.learn = (n) => { const t = performance.now(); if (t - lastAt < 350) return; lastAt = t; map[n] = LANES[i].id; step(); };
        step();
      }
    });
    d.done.then(() => { this.learn = null; });
  }

  // ── dessin
  size() {
    const p = this.cv.parentNode, k = Math.min(2, devicePixelRatio || 1);
    this.W = p.clientWidth; this.H = p.clientHeight;
    this.cv.width = Math.max(1, this.W * k); this.cv.height = Math.max(1, this.H * k);
    this.g.setTransform(k, 0, 0, k, 0, 0);
    this.css = getComputedStyle(this.host);
  }

  cut() { const c = this.pl.engine.ctx; for (const v of this.voices) { try { v.g.gain.cancelScheduledValues(c.currentTime); v.g.gain.setTargetAtTime(0, c.currentTime, 0.02); } catch { /* */ } } this.voices = []; }

  loop() {
    if (!this.on) return;
    this.raf = requestAnimationFrame(() => this.loop());
    const e = this.pl.engine;
    if (e.playing) {
      this.clock.push(e.displayTime - (performance.now() / 1000) * e.rate); if (this.clock.length > 40) this.clock.shift();
      // une frappe jouée à temps peut arriver après le décalage de la chaîne : on attend avant de compter « manquée »
      this.judge?.advance(e.displayTime - (Math.max(0, this.offset) / 1000) * e.rate, e.rate);
      if (this.demo) this.scheduleDemo();
    }
    this.draw(e.displayTime);
  }

  scheduleDemo() {
    const e = this.pl.engine, N = this.judge?.notes || [], c = e.ctx;
    if (!this.out || this.out.context !== c) { this.out = c.createGain(); this.out.gain.value = 0.8; this.out.connect(e.limiter || c.destination); }
    while (this.next < N.length && N[this.next].t < e.currentTime + 0.25 * e.rate) {
      const n = N[this.next++], when = e.audioTimeOf(n.t);
      if (when < c.currentTime - 0.03) continue;
      const v = playPad(c, this.out, n.lane, n.vel, Math.max(c.currentTime, when), n.open);
      if (v) this.voices.push(v);
    }
    if (this.voices.length > 60) this.voices.splice(0, 30);
  }

  draw(t) {
    const { g, W, H } = this;
    if (!W || !H) return;
    const n = LANES.length, lw = W / n, now = performance.now(), e = this.pl.engine;
    const padH = Math.min(96, H * 0.2), hitY = H - padH - 10, ahead = 2.4 * e.rate, py = (x) => hitY - ((x - t) / ahead) * hitY;
    const ink = this.css.getPropertyValue('--ink').trim(), line = this.css.getPropertyValue('--line-2').trim();
    g.clearRect(0, 0, W, H);
    g.lineWidth = 1; g.strokeStyle = line; g.globalAlpha = 0.6;
    for (let i = 1; i < n; i++) { g.beginPath(); g.moveTo(i * lw, 0); g.lineTo(i * lw, H); g.stroke(); }
    // temps et mesures
    const G = this.grid;
    if (G?.beats.length) {
      const down = G._d || (G._d = new Set(G.downbeats.map((x) => Math.round(x * 100))));
      for (const b of G.beats) {
        if (b < t - 0.05) continue; if (b > t + ahead) break;
        const one = down.has(Math.round(b * 100));
        g.globalAlpha = one ? 0.9 : 0.35; g.lineWidth = one ? 2 : 1; g.strokeStyle = one ? ink : line;
        g.beginPath(); g.moveTo(0, py(b)); g.lineTo(W, py(b)); g.stroke();
      }
    }
    // notes
    const J = this.judge;
    if (J?.notes.length) for (let i = J.lower(t - 0.5 * e.rate); i < J.notes.length; i++) {
      const x = J.notes[i];
      if (x.t > t + ahead) break;
      const li = LANES.findIndex((l) => l.id === x.lane), hitOk = x.st && x.st !== 'miss';
      if (hitOk) continue;
      if (x.t < t && x.st !== 'miss' && x.t < t - 0.16) continue;
      const w = lw * 0.74, h = 10 + 10 * x.vel, y = py(x.t);
      if (y > hitY + padH) continue;
      g.globalAlpha = x.st === 'miss' ? 0.35 : 1; g.fillStyle = x.st === 'miss' ? GCOL.miss : LANES[li].color; g.strokeStyle = LANES[li].color; g.lineWidth = 3;
      g.beginPath(); g.roundRect(li * lw + (lw - w) / 2, y - h / 2, w, h, h / 2);
      if (x.open) g.stroke(); else g.fill();
    }
    // ligne de jeu et pads
    g.globalAlpha = 1; g.fillStyle = ink; g.fillRect(0, hitY - 1.5, W, 3);
    LANES.forEach((l, i) => {
      const f = this.flash[l.id], k = f ? Math.max(0, 1 - (now - f.at) / 260) : 0;
      const x = i * lw + 5, y = hitY + 9, w = lw - 10, h = H - y - 5;
      g.globalAlpha = 0.16 + 0.75 * k; g.fillStyle = k && GCOL[f.grade] ? GCOL[f.grade] : l.color;
      g.beginPath(); g.roundRect(x, y, w, h, 12); g.fill();
      g.globalAlpha = 1; g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
      const full = w > 92; g.font = `700 ${full ? 14 : 11}px Atkinson, sans-serif`;
      g.fillText(full ? l.name : l.short, x + w / 2, y + h / 2, w - 4);
    });
  }
}
