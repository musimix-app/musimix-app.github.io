// MusiMix — atelier de composition : grille vierge par parties, suggestions (suite, transitions,
// variantes, doigtés enchaînés), écoute des accords et de la grille dans le style choisi.
import { db, uid } from '../db.js';
import { esc, icon, toast, confirmBox, openMenu, debounce } from '../ui.js';
import { parseChord, FLAT, SHARP } from '../theory.js';
import { diagramSVG, allVoicings, voicings as vList, TUNINGS } from '../diagrams.js';
import { STYLES, nextChords, transitions, variations, chainVoicings, voicingOptions, voicingOf, playChord, GridPlayer, guessKey, roman, degree, pianoOptions, nameChord, chordMidi, PATTERNS, DRUM_STYLES, SOUNDS, setSounds, prepareSounds, setVolume, noteOn, noteOff, sustainPedal, allNotesOff, prepareLive, getVolume } from '../compose.js';
import { newSong } from '../songs.js';
import { autofill, slotAlternatives } from '../autofill.js';
import { improLayers, neckSvg, keysSvg, SCALES } from '../impro.js';
import { midi } from '../midi-input.js';
import { ChordListener, recognize, judge, CHROMA_NAMES } from '../chordlisten.js';
import { parseChord as pc2 } from '../theory.js';
import { parseSheet } from '../sheet.js';

const KINDS = [['intro', 'Intro'], ['verse', 'Couplet'], ['prechorus', 'Pré-refrain'], ['chorus', 'Refrain'], ['bridge', 'Pont'], ['solo', 'Solo'], ['outro', 'Final']];
const QUAL = [['', 'maj'], ['m', 'm'], ['7', '7'], ['maj7', 'maj7'], ['m7', 'm7'], ['sus2', 'sus2'], ['sus4', 'sus4'], ['add9', 'add9'], ['6', '6'], ['9', '9'], ['m9', 'm9'], ['dim', 'dim'], ['m7b5', 'ø'], ['aug', 'aug'], ['5', '5']];
const KEYS = [];
for (let pc = 0; pc < 12; pc++) { KEYS.push({ pc, minor: false }); KEYS.push({ pc, minor: true }); }
const keyLabel = (k) => (k ? (k.minor ? (k.pc === 3 || k.pc === 10 ? FLAT : SHARP)[k.pc] + 'm' : ([1, 3, 8, 10].includes(k.pc) ? FLAT : SHARP)[k.pc]) : 'Auto');

// presse-papiers de mesures (partagé entre compositions, gardé pendant la session)
let CLIP = null;
try { CLIP = JSON.parse(sessionStorage.getItem('mm-compo-clip') || 'null'); } catch { /* */ }
const setClip = (bars) => { CLIP = bars; try { sessionStorage.setItem('mm-compo-clip', JSON.stringify(bars)); } catch { /* */ } };

const FR_ROOT = { C: 'Do', D: 'Ré', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const FR_QUAL = { '': 'majeur', m: 'mineur', 7: 'septième', maj7: 'majeur 7', m7: 'mineur 7', 6: 'sixte', m6: 'mineur 6', 9: 'neuvième', m9: 'mineur 9', maj9: 'majeur 9', add9: 'add 9', madd9: 'mineur add 9', sus2: 'sus 2', sus4: 'sus 4', '7sus4': '7 sus 4', dim: 'diminué', dim7: 'diminué 7', aug: 'augmenté', m7b5: 'demi-diminué', 5: 'power chord', 11: 'onzième', m11: 'mineur 11', 13: 'treizième', '7b9': '7 ♭9', '7#9': '7 ♯9', 69: '6/9' };
function frNote(n) { return (FR_ROOT[n[0]] || n[0]) + (n.slice(1) === '#' ? ' dièse' : n.slice(1) === 'b' ? ' bémol' : ''); }
/** « F#m7/A » → « Fa dièse mineur 7, basse La » */
function frChord(name) {
  const ch = parseChord(name);
  if (!ch) return '';
  return `${frNote(ch.rootName)} ${FR_QUAL[ch.suffix] ?? ch.suffix}${ch.bassName ? `, basse ${frNote(ch.bassName)}` : ''}`;
}
const fmtT = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function blank(name = 'Ma composition') {
  return {
    id: uid(), name, style: 'pop', key: null, bpm: 100, instrument: 'guitar', zone: null, drums: true,
    sections: [
      { id: uid(), kind: 'intro', label: 'Intro', repeat: 1, bars: Array.from({ length: 4 }, () => ({ c: [] })) },
      { id: uid(), kind: 'verse', label: 'Couplet', repeat: 1, bars: Array.from({ length: 8 }, () => ({ c: [] })) },
      { id: uid(), kind: 'chorus', label: 'Refrain', repeat: 1, bars: Array.from({ length: 8 }, () => ({ c: [] })) },
    ],
    createdAt: Date.now(), updatedAt: Date.now(),
  };
}

export class ComposeView {
  constructor(app) { this.app = app; this.player = new GridPlayer(); this.undo = []; this.tab = 'next'; }

  async open(id) {
    this.list = await db.allCompos();
    // compositions reçues d'un autre appareil : liste à jour (la composition ouverte n'est pas touchée)
    this._pull = async () => { const cur = this.c; this.list = await db.allCompos(); if (cur) { const i = this.list.findIndex((x) => x.id === cur.id); if (i >= 0) this.list[i] = cur; } else this.render?.(); };
    this.app.sync?.addEventListener('pulled', this._pull);
    this.c = id ? this.list.find((x) => x.id === id) : null;
    const el = document.createElement('section');
    el.className = 'view compose';
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('change', (e) => this.onChange(e));
    el.addEventListener('input', (e) => this.onInput(e));
    this.keyH = (e) => this.onKey(e);
    document.addEventListener('keydown', this.keyH);
    const deb = debounce(() => this.persist(), 400);
    this.save = () => { if (this.c?.sharedFrom) { this.toMyVersion(); return; } this.setSaved(false); deb(); };
    this.redo = [];
    this.view2 = this.c?.impro?.on ? 'impro' : 'compose';
    try { const vv = localStorage.getItem('mm-compo-vol'); if (vv != null) setVolume(+vv); } catch { /* */ }
    this.render();
    this.bindDrag();

  }

  /** Composition reçue : seul son propriétaire la modifie. Ma modification part dans ma version (copie). */
  async toMyVersion() {
    if (this._toMine) return;
    this._toMine = true;
    try {
      const mod = JSON.parse(JSON.stringify(this.c));
      const orig = ((await db.allCompos()) || []).find((x) => x.id === this.c.id);
      const i = this.list.findIndex((x) => x.id === this.c.id);
      if (orig && i >= 0) this.list[i] = orig; // l'original ne bouge pas
      const name = await this.app.myFirstName();
      const from = mod.sharedFrom?.from ? ` de ${mod.sharedFrom.from}` : '';
      if (!(await confirmBox('Composition partagée', `« ${mod.name} » est la composition${from} : seul son propriétaire la modifie. Faire ta copie « ${mod.name} (version ${name}) » avec ta modification ? Elle reste à toi seul, sauf si tu la partages.`, { ok: 'Faire ma copie' }))) {
        this.c = orig || this.c; this.undo = []; this.render(); return;
      }
      delete mod.sharedFrom; delete mod.sharedWith;
      mod.id = uid(); mod.name = `${mod.name} (version ${name})`; mod.updatedAt = Date.now();
      this.list.unshift(mod);
      await db.putCompos(this.list);
      toast(`« ${mod.name} » : ta version, à modifier librement`, 5000);
      this.app.go(`#/compo/${mod.id}`);
    } finally { this._toMine = false; }
  }

  close() { this.app.sync?.removeEventListener('pulled', this._pull); cancelAnimationFrame(this._raf); this.player.stop(); document.removeEventListener('keydown', this.keyH); this.capStop(); this.midiOff(true); this.listener?.stop(); this.el?.remove(); }

  async persist() {
    if (this.c) { this.c.updatedAt = Date.now(); const i = this.list.findIndex((x) => x.id === this.c.id); if (i >= 0) this.list[i] = this.c; else this.list.unshift(this.c); }
    await db.putCompos(this.list);
    this.setSaved(true);
  }

  setSaved(ok) {
    this._saved = ok;
    const el = this.el?.querySelector('.cp-saved');
    if (el) { el.classList.toggle('busy', !ok); el.innerHTML = ok ? `${icon('check')}<span>Enregistré</span>` : '<span>Enregistrement…</span>'; }
  }

  snap() { this.undo.push(JSON.stringify(this.c)); if (this.undo.length > 80) this.undo.shift(); this.redo = []; }
  changed({ snap = true } = {}) { if (snap) this.snap(); this.save(); this.render(); }

  // ───────────────────────────────────────────────── données dérivées ──
  key() {
    if (this.c.key) return this.c.key;
    const own = this.flat().filter((x) => !this.c.sections[x.si].bars[x.bi].s?.[x.h]).map((x) => x.name);
    return own.length ? guessKey(own) : { pc: 0, minor: false };
  }

  sugCount() { let n = 0; for (const s of this.c.sections) for (const b of s.bars) b.c.forEach((nm, h) => { if (nm && b.s?.[h]) n++; }); return n; }

  /** Suite des accords, dans l'ordre : [{ si, bi, h, name }] (h = moitié 0/1). */
  flat() {
    const out = [];
    this.c.sections.forEach((s, si) => s.bars.forEach((b, bi) => b.c.forEach((nm, h) => { if (nm) out.push({ si, bi, h, name: nm }); })));
    return out;
  }

  voicingsAuto() {
    const f = this.flat(), locked = {}, custom = {};
    f.forEach((x, i) => { const b = this.c.sections[x.si].bars[x.bi]; const v = b.v?.[x.h]; if (v != null) locked[i] = v; if (b.g?.[x.h]) custom[i] = b.g[x.h]; });
    const idx = chainVoicings(f.map((x) => x.name), this.c.instrument === 'piano' ? 'guitar' : this.c.instrument, { locked, zone: this.c.zone, custom });
    const map = new Map();
    f.forEach((x, i) => map.set(`${x.si}.${x.bi}.${x.h}`, idx[i]));
    this._vmap = map; this._flat = f;
    return map;
  }

  // ───────────────────────────────────────── sélection de plusieurs mesures ──
  order(x) { let n = 0; for (let i = 0; i < x.si; i++) n += this.c.sections[i].bars.length; return n + x.bi; }

  rangeBars() {
    if (!this.range) return [];
    let [a, b] = [this.range.a, this.range.b];
    if (this.order(a) > this.order(b)) [a, b] = [b, a];
    const out = [];
    this.c.sections.forEach((s, si) => s.bars.forEach((_, bi) => { const o = this.order({ si, bi }); if (o >= this.order(a) && o <= this.order(b)) out.push({ si, bi }); }));
    return out;
  }

  inRange(si, bi) {
    if (!this.range) return false;
    const o = this.order({ si, bi }), x = this.order(this.range.a), y = this.order(this.range.b);
    return o >= Math.min(x, y) && o <= Math.max(x, y);
  }

  copyRange(cut = false) {
    const rb = this.rangeBars().length ? this.rangeBars() : this.sel ? [{ si: this.sel.si, bi: this.sel.bi }] : [];
    if (!rb.length) return;
    setClip(rb.map(({ si, bi }) => JSON.parse(JSON.stringify(this.c.sections[si].bars[bi]))));
    if (cut) { this.snap(); rb.forEach(({ si, bi }) => { this.c.sections[si].bars[bi] = { c: [] }; }); this.save(); }
    toast(`${rb.length} mesure${rb.length > 1 ? 's' : ''} ${cut ? 'coupée' : 'copiée'}${rb.length > 1 ? 's' : ''}`);
    this.render();
  }

  paste(insert = false) {
    if (!CLIP?.length || !this.sel) { toast('Rien à coller : sélectionne des mesures puis « Copier »'); return; }
    const s = this.c.sections[this.sel.si], at = this.sel.bi, bars = CLIP.map((b) => JSON.parse(JSON.stringify(b)));
    this.snap();
    if (insert) s.bars.splice(at, 0, ...bars);
    else bars.forEach((b, i) => { if (at + i < s.bars.length) s.bars[at + i] = b; else s.bars.push(b); });
    this.range = bars.length > 1 ? { a: { si: this.sel.si, bi: at }, b: { si: this.sel.si, bi: at + bars.length - 1 } } : null;
    this.save(); this.render();
    toast(`${bars.length} mesure${bars.length > 1 ? 's' : ''} ${insert ? 'insérée' : 'collée'}${bars.length > 1 ? 's' : ''}`);
  }

  /** Glisser sur plusieurs cases (souris) pour les sélectionner. */
  bindDrag() {
    if (this._dragBound) return;
    this._dragBound = true;
    // poignée ⠿ d'une partie : glisser pour changer l'ordre (souris et tactile)
    this.el.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('[data-grip]');
      if (!g || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      this.secDrag(e, g);
    });
    this.el.addEventListener('pointerdown', (e) => {
      const bar = e.target.closest('.cp-bar');
      if (!bar || e.pointerType !== 'mouse' || e.button !== 0 || e.shiftKey) return;
      this._dragFrom = { si: +bar.dataset.si, bi: +bar.dataset.bi };
    });
    this.el.addEventListener('pointerover', (e) => {
      if (!this._dragFrom || !(e.buttons & 1)) return;
      const bar = e.target.closest('.cp-bar');
      if (!bar) return;
      const to = { si: +bar.dataset.si, bi: +bar.dataset.bi };
      if (to.si === this._dragFrom.si && to.bi === this._dragFrom.bi) return;
      this.sel = { ...this._dragFrom, h: 0 };
      this.range = { a: this._dragFrom, b: to };
      this._dragged = true;
      document.getSelection()?.removeAllRanges();
      this.el.querySelectorAll('.cp-bar').forEach((x) => x.classList.toggle('cp-rng', this.inRange(+x.dataset.si, +x.dataset.bi)));
    });
    document.addEventListener('pointerup', () => { if (this._dragFrom && this._dragged) { this._noClickUntil = performance.now() + 120; this.render(); } this._dragFrom = null; this._dragged = false; });
  }

  /**
   * Glisser une partie (couplet, refrain…) à une autre place.
   * Les parties se replient en douceur, celle qu'on tient suit le doigt, les autres s'écartent (animations FLIP),
   * puis tout se redéplie à la nouvelle place.
   */
  secDrag(e, grip) {
    const secEl = grip.closest('.cp-sec'), wrap = secEl?.parentElement;
    if (!wrap) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const EASE = 'cubic-bezier(.2,.8,.2,1)';
    const scroller = (() => { for (let n = wrap.parentElement; n; n = n.parentElement) { const o = getComputedStyle(n).overflowY; if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n; } return document.scrollingElement; })();
    const view = () => (scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect());
    const secs = () => [...wrap.querySelectorAll(':scope > .cp-sec')];
    const tops = () => new Map(secs().map((x) => [x, x.getBoundingClientRect().top]));
    // FLIP : chaque partie (sauf celle qu'on tient) glisse de son ancienne place à la nouvelle
    const flip = (before, ms = 220) => {
      if (calm) return;
      for (const x of secs()) {
        if (x === secEl || !before.has(x)) continue;
        const d = before.get(x) - x.getBoundingClientRect().top;
        if (!d) continue;
        x.style.transition = 'none'; x.style.transform = `translateY(${d}px)`;
        x.getBoundingClientRect();
        x.style.transition = `transform ${ms}ms ${EASE}`; x.style.transform = '';
      }
    };
    const y0 = e.clientY;
    let started = false, lastY = y0, grab = 0, raf = 0;
    // place « au repos » de la partie tenue (sans son décalage)
    const restTop = () => secEl.getBoundingClientRect().top - (parseFloat(secEl.dataset.dy) || 0);
    const follow = () => { const dy = lastY - grab - restTop(); secEl.dataset.dy = dy; secEl.style.transform = `translateY(${dy}px) scale(1.02)`; };
    const place = () => {
      const r = secEl.getBoundingClientRect(), mid = r.top + r.height / 2;
      const list = secs(), at = list.indexOf(secEl);
      const prev = list[at - 1], next = list[at + 1];
      const before = tops();
      if (prev && mid < prev.getBoundingClientRect().top + prev.getBoundingClientRect().height / 2) wrap.insertBefore(secEl, prev);
      else if (next && mid > next.getBoundingClientRect().top + next.getBoundingClientRect().height / 2) next.after(secEl);
      else return;
      flip(before, 200);
      follow();
    };
    const loop = () => {
      raf = 0;
      if (!started) return;
      const v = view(), d = lastY < v.top + 70 ? -(v.top + 70 - lastY) / 5 : lastY > v.bottom - 70 ? (lastY - (v.bottom - 70)) / 5 : 0;
      if (d) scroller.scrollBy(0, Math.max(-18, Math.min(18, d)));
      follow(); place();
      if (d) raf = requestAnimationFrame(loop);
    };
    const begin = () => {
      started = true;
      const before = tops();
      const grabIn = y0 - secEl.getBoundingClientRect().top;
      wrap.classList.add('cp-reorder');
      secEl.classList.add('cp-dragging');
      secEl.style.transition = 'none';
      // la partie tenue reste sous le doigt : on fait défiler pour compenser le repli
      const r = secEl.getBoundingClientRect();
      grab = Math.min(grabIn, r.height / 2);
      scroller.scrollBy(0, r.top - (y0 - grab));
      flip(before, 260);
      follow();
    };
    const move = (ev) => {
      lastY = ev.clientY;
      if (!started) { if (Math.abs(lastY - y0) < 5) return; begin(); }
      if (!raf) raf = requestAnimationFrame(loop);
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      cancelAnimationFrame(raf); raf = 0;
      if (!started) return;
      const order = secs().map((x) => +x.dataset.si);
      const ids = this.c.sections.map((x) => x.id);
      const finish = () => {
        // place de chaque partie (repliée) juste avant de tout redéplier
        const before = new Map(secs().map((x) => [ids[+x.dataset.si], x.getBoundingClientRect().top]));
        const changed = !order.every((v, k) => v === k);
        if (changed) {
          this.snap();
          const old = this.c.sections;
          this.c.sections = order.map((k) => old[k]);
          this.sel = null; this.range = null;
          this.changed({ snap: false });
        } else this.render();
        // redéplier en douceur : chaque partie part de sa place repliée
        if (!calm) for (const x of this.el.querySelectorAll('.cp-sec')) {
          const id = this.c.sections[+x.dataset.si]?.id;
          const d = before.has(id) ? before.get(id) - x.getBoundingClientRect().top : 0;
          x.style.transition = 'none'; x.style.transform = d ? `translateY(${d}px)` : ''; x.style.opacity = '.6';
          x.getBoundingClientRect();
          x.style.transition = `transform 320ms ${EASE}, opacity 320ms ease`; x.style.transform = ''; x.style.opacity = '';
        }
        const moved = this.el.querySelectorAll('.cp-sec')[order.indexOf(+secEl.dataset.si)];
        if (moved && changed) { moved.classList.add('cp-dropped'); setTimeout(() => moved.classList.remove('cp-dropped'), 900); moved.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }); }
        if (changed) toast('Ordre des parties changé (Annuler pour revenir)');
      };
      // la partie tenue se pose à sa place, puis tout se redéplie
      if (calm) { finish(); return; }
      secEl.style.transition = `transform 180ms ${EASE}`;
      secEl.style.transform = 'translateY(0) scale(1)';
      secEl.dataset.dy = 0;
      setTimeout(finish, 170);
    };
    // écoute sur la fenêtre : la partie change de place dans la page pendant le glisser (une capture du pointeur serait perdue)
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }

  /** Forme imposée pour une case (dessinée ou position choisie) : { frets } guitare, { notes } piano. */
  own(si, bi, h) {
    const b = this.c.sections[si]?.bars[bi];
    return { frets: b?.g?.[h] || null, notes: b?.p?.[h] || null };
  }

  hearSlot(si, bi, h, extra = {}) {
    const b = this.c.sections[si].bars[bi], nm = b.c[h];
    if (nm) playChord(nm, this.c.instrument, this.vAt(si, bi, h), { ...this.own(si, bi, h), ...extra });
  }

  vAt(si, bi, h) { return this._vmap?.get(`${si}.${bi}.${h}`) ?? 0; }

  neighbors(si, bi, h) {
    const f = this._flat || this.flat();
    const i = f.findIndex((x) => x.si === si && x.bi === bi && x.h === h);
    // place dans la suite même si la case est vide
    let prev = null, next = null;
    if (i >= 0) { prev = f[i - 1] || null; next = f[i + 1] || null; } else {
      const ord = (x) => x.si * 1e4 + x.bi * 10 + x.h, me = si * 1e4 + bi * 10 + h;
      prev = [...f].reverse().find((x) => ord(x) < me) || null; next = f.find((x) => ord(x) > me) || null;
    }
    return { prev, next };
  }

  // ─────────────────────────────────────────────────────────── rendu ──
  applySound() {
    const c = this.c, inst = c.instrument === 'piano' ? 'piano' : 'guitar';
    const ok = SOUNDS[inst].some(([k]) => k === c.sound);
    setSounds({ real: c.sound !== 'synth', [inst]: ok ? c.sound : SOUNDS[inst][0][0] });
  }

  render() {
    if (!this.c) return this.renderList();
    this.applySound();
    const c = this.c, key = this.key();
    this.voicingsAuto();
    const sel = this.sel;
    const inst = c.instrument === 'piano' ? 'piano' : 'guitar';
    const head = `<header class="topbar cp-top">
      <button class="icon-btn" data-a="back" aria-label="Retour à mes compositions" title="Mes compositions">${icon('back')}</button>
      <a class="brand cp-brand" href="#/" aria-label="MusiMix, accueil"><img src="assets/icons/icon-192.png" alt=""><b>MusiMix</b></a>
      <span class="cp-hsep"></span>
      <span class="cp-title">${icon('folder')}<input class="cp-name" data-f="name" value="${esc(c.name)}" aria-label="Nom de la composition"></span>
      <div class="spacer"></div>
      <span class="cp-saved${this._saved === false ? ' busy' : ''}">${this._saved === false ? '<span>Enregistrement…</span>' : `${icon('check')}<span>Enregistré</span>`}</span>
      <span class="cp-hsep"></span>
      <button class="icon-btn" data-a="undo" aria-label="Annuler" title="Annuler (Ctrl+Z)" ${this.undo.length ? '' : 'disabled'}>${icon('undo')}</button>
      <button class="icon-btn cp-redo" data-a="redo" aria-label="Rétablir" title="Rétablir (Ctrl+Y)" ${this.redo?.length ? '' : 'disabled'}>${icon('undo')}</button>
      <button class="icon-btn" data-a="more" aria-label="Plus">${icon('more')}</button>
    </header>`;
    // réglages : cartes (icône, étiquette, valeur ▾) — le menu natif couvre toute la carte
    const card = (ic, label, value, ctrl, cls = '') => `<label class="cp-card ${cls}">${icon(ic)}<span class="cp-card-t"><small>${label}</small><b>${value}</b></span><i class="cp-chev">▾</i>${ctrl}</label>`;
    const optSel = (f, list, cur) => `<select data-f="${f}" aria-label="${f}">${list.map(([k, l]) => `<option value="${k}" ${String(cur) === String(k) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const soundList = [['synth', 'Synthé (léger)'], ...SOUNDS[inst]];
    const curSound = c.sound === 'synth' ? 'synth' : SOUNDS[inst].some(([k]) => k === c.sound) ? c.sound : SOUNDS[inst][0][0];
    const keyList = [['', `Auto (${keyLabel(key)})`], ...KEYS.map((k) => [`${k.pc}${k.minor ? 'm' : ''}`, keyLabel(k)])];
    const keyCur = c.key ? `${c.key.pc}${c.key.minor ? 'm' : ''}` : '';
    const drumCur = c.drumStyle ?? (c.drums === false ? 'off' : '');
    const lbl = (list, cur) => (list.find(([k]) => String(k) === String(cur)) || list[0])[1];
    const opts = `<div class="cp-cards">
      ${card('stage', 'Style', esc(STYLES[c.style].label), optSel('style', Object.entries(STYLES).map(([k, v]) => [k, v.label]), c.style))}
      ${card('tuner', 'Tonalité', esc(c.key ? keyLabel(c.key) : `Auto · ${keyLabel(key)}`), optSel('key', keyList, keyCur))}
      <label class="cp-card cp-card-tempo">${icon('metro')}<span class="cp-card-t"><small>Tempo</small><b><input type="number" min="40" max="240" data-f="bpm" value="${c.bpm}" aria-label="Tempo"> BPM</b></span></label>
      ${card(inst === 'piano' ? 'piano' : 'guitar', 'Instrument', esc(lbl(soundList, curSound).replace(/\s*\(.*\)$/, '')), `<select data-f="instsound" aria-label="Instrument et son"><optgroup label="Guitare">${[['synth', 'Synthé (léger)'], ...SOUNDS.guitar].map(([k, l]) => `<option value="guitar|${k}" ${inst === 'guitar' && curSound === k ? 'selected' : ''}>${l}</option>`).join('')}</optgroup><optgroup label="Piano">${[['synth', 'Synthé (léger)'], ...SOUNDS.piano].map(([k, l]) => `<option value="piano|${k}" ${inst === 'piano' && curSound === k ? 'selected' : ''}>${l}</option>`).join('')}</optgroup></select>`)}
      ${card('grid', 'Jeu', esc(lbl(PATTERNS, c.pattern || '')), optSel('pattern', PATTERNS, c.pattern || ''))}
      ${card('tap', 'Batterie', esc(lbl(DRUM_STYLES, drumCur)), optSel('drumStyle', DRUM_STYLES, drumCur))}
      ${inst === 'guitar' ? card('neck', 'Manche', esc({ '': 'Libre', low: 'En bas', mid: 'Au milieu', high: 'En haut' }[c.zone || '']), optSel('zone', [['', 'Libre'], ['low', 'En bas (cordes à vide)'], ['mid', 'Au milieu'], ['high', 'En haut']], c.zone || ''), 'sm') : ''}
      ${card('list', 'Grille', `${c.cols || 4} col.`, optSel('cols', [2, 3, 4, 5, 6, 8].map((n) => [n, `${n} colonnes`]), c.cols || 4), 'sm')}
    </div>`;
    // onglets de travail
    const v2 = this.view2 || 'compose';
    const tab = (k, ic, l) => `<button class="${v2 === k ? 'on' : ''}" data-a="view" data-v="${k}">${icon(ic)}<span>${l}</span></button>`;
    const tabs = `<div class="cp-tabsbar"><div class="cp-vtabs">${tab('compose', 'grid', 'Composition')}${tab('impro', 'impro', 'Improvisation')}${tab('midi', 'piano', 'Clavier MIDI')}${tab('mic', 'rec', 'Micro')}</div>
      <button class="cp-fill-btn" data-a="fill" title="Compléter les cases vides selon tes accords, la tonalité et le style">${icon('sparkle')}<span>Remplir<em> les cases vides</em></span></button></div>`;
    const toolPanel = v2 === 'impro' ? this.improPanel() : v2 === 'midi' ? this.midiPanel() : v2 === 'mic' ? this.micPanel() : '';
    const narrow = (c.cols || 4) >= 5;
    const secs = c.sections.map((s, si) => {
      const bars = s.collapsed ? '' : s.bars.map((b, bi) => {
        const isSel = sel && sel.si === si && sel.bi === bi;
        const cs = b.c.filter(Boolean);
        let inner;
        const sg = (h) => (b.s?.[h] && b.c[h] ? ' sug' : '');
        if (!b.c.length || !cs.length) inner = '<span class="cp-empty">+</span>';
        else if (b.c.length === 1) inner = `<b class="cp-ch${sg(0)}">${esc(b.c[0])}</b>`;
        else inner = `<span class="cp-split"><b class="c1${sg(0)}${(b.c[0] || '').length > 4 ? ' lg' : ''}${sel && isSel && sel.h === 0 ? ' hsel' : ''}">${esc(b.c[0] || '·')}</b><b class="c2${sg(1)}${(b.c[1] || '').length > 4 ? ' lg' : ''}${sel && isSel && sel.h === 1 ? ' hsel' : ''}">${esc(b.c[1] || '·')}</b></span>`;
        const hasSug = b.c.some((nm, h) => nm && b.s?.[h]);
        if (hasSug) inner += `<button class="cp-ok" data-a="ok" data-si="${si}" data-bi="${bi}" title="Valider ${b.c.length > 1 ? 'ces accords' : 'cet accord'}" aria-label="Valider">${icon('check')}</button>`;
        const dg = cs.length ? `<span class="cp-dg">${b.c.map((nm, h) => (nm ? diagramSVG(nm, inst, { index: this.vAt(si, bi, h), ...this.own(si, bi, h) }) : '')).join('')}</span>` : '';
        const rm = cs.length && b.c.length === 1 ? `<i class="cp-rn">${esc(roman(b.c[0], key))}</i>` : '';
        return `<div class="cp-bar${cs.length ? '' : ' cp-void'}${hasSug ? ' has-sug' : ''}${isSel ? ' cp-sel' : ''}${this.inRange(si, bi) ? ' cp-rng' : ''}${this.playing === `${si}.${bi}` ? ' cp-now' : ''}" data-si="${si}" data-bi="${bi}">${inner}${rm}${dg}<span class="n">${bi + 1}</span></div>`;
      }).join('');
      return `<section class="cp-sec k-${s.kind}${s.collapsed ? ' closed' : ''}" data-si="${si}">
        <div class="cp-sec-h">
          <button class="cp-grip" data-grip="${si}" title="Glisser pour changer l’ordre des parties" aria-label="Déplacer « ${esc(s.label)} »"><svg viewBox="0 0 12 18" fill="currentColor"><circle cx="3" cy="3" r="1.6"/><circle cx="9" cy="3" r="1.6"/><circle cx="3" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="3" cy="15" r="1.6"/><circle cx="9" cy="15" r="1.6"/></svg></button>
          <button class="cp-fold" data-a="fold" data-si="${si}" aria-label="${s.collapsed ? 'Déplier' : 'Replier'}">▾</button>
          <i class="cp-kbar"></i>
          <input class="cp-sec-name" data-f="label" data-si="${si}" value="${esc(s.label)}" aria-label="Nom de la partie" size="${Math.max(4, s.label.length + 1)}">
          <label class="cp-pill" title="Nombre de fois que la partie est jouée">×${s.repeat}<i class="cp-chev">▾</i><select data-f="rep" data-si="${si}">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option value="${n}" ${s.repeat === n ? 'selected' : ''}>× ${n}</option>`).join('')}</select></label>
          <span class="cp-sec-acc" title="Jeu et batterie de cette partie">
            <select data-f="sec-pattern" data-si="${si}" class="${s.pattern ? 'set' : ''}"><option value="">Jeu général</option>${PATTERNS.slice(1).map(([k, l]) => `<option value="${k}" ${s.pattern === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <select data-f="sec-drums" data-si="${si}" class="${s.drumStyle ? 'set' : ''}"><option value="">Batterie générale</option>${DRUM_STYLES.slice(1).map(([k, l]) => `<option value="${k}" ${s.drumStyle === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          </span>
          <span class="cp-sec-tools">
            <button data-a="sec-play" data-si="${si}" title="Écouter cette partie" aria-label="Écouter cette partie">${icon('play')}</button>
            <span class="cp-nb">${s.bars.length} mesure${s.bars.length > 1 ? 's' : ''}</span>
            <button class="cp-plus" data-a="bars" data-si="${si}" data-v="1" title="Ajouter une mesure" aria-label="Ajouter une mesure">+</button>
            <button data-a="sec-menu" data-si="${si}" aria-label="Plus d’options">${icon('more')}</button>
          </span>
        </div>
        ${s.collapsed ? '' : `<div class="cp-bars${narrow ? ' narrow' : ''}" style="--cols:${c.cols || 4}">${bars}</div>`}
      </section>`;
    }).join('');
    const addSec = `<div class="cp-add"><span class="note">Ajouter une partie</span>${KINDS.map(([k, l]) => `<button class="cp-addk k-${k}" data-a="add-sec" data-v="${k}"><i class="cp-dot"></i>${l}</button>`).join('')}</div>`;
    this.el.innerHTML = `${head}<div class="cp-wrap${this.panelHidden ? ' no-panel' : ''}"><main class="cp-main">${opts}${tabs}${this.fillBar()}${toolPanel}<div class="cp-grid">${secs}</div>${addSec}
      <p class="note cp-help">Touche une case pour y mettre un accord · Maj+clic ou glisser pour sélectionner plusieurs mesures · Espace : écouter · sons réalistes : FluidR3 GM (Frank Wen, CC BY 3.0).</p></main>
      ${this.panelHidden ? '<button class="cp-panel-open" data-a="panel" title="Afficher le panneau de l’accord">«</button>' : this.panel(key)}</div>
      ${this.transport()}`;
    this.tickTransport();
    if (sel && this._scrollSel !== `${sel.si}.${sel.bi}`) {
      this._scrollSel = `${sel.si}.${sel.bi}`;
      requestAnimationFrame(() => {
        const bar = this.el.querySelector('.cp-bar.cp-sel'), pnl = this.el.querySelector('.cp-panel');
        if (!bar || !pnl || getComputedStyle(pnl).position !== 'fixed') return;
        const r = bar.getBoundingClientRect(), limit = innerHeight - pnl.offsetHeight - 12;
        if (r.bottom > limit || r.top < 60) bar.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    }
  }

  // ──────────────────────────────────────────────── écoute au micro ──
  async micStart() {
    try {
      const prefs = (await this.app.prefs?.()) || {};
      this.listener ||= new ChordListener();
      await this.listener.start(prefs.micId);
      this.listener.onFrame = () => { const now = performance.now(); if (now - (this._micT || 0) > 140) { this._micT = now; this.updateMic(); } };
      this.micActive = true; this.view2 = 'mic';
      toast('Micro ouvert : joue l’accord demandé' + (this.player.on ? ' (mets un casque pour que le micro n’entende pas MusiMix)' : ''), 4000);
    } catch (err) {
      this.micActive = false; this.view2 = 'compose';
      toast(err?.name === 'NotAllowedError' ? 'Accès au micro refusé : autorise-le dans le navigateur' : err?.name === 'NotFoundError' ? 'Aucun micro trouvé' : 'Micro indisponible', 6000);
    }
    this.render();
  }

  micStop() { this.listener?.stop(); this.micActive = false; }

  micPanel() {
    if (!this.micActive) return '';
    const L = this.listener, target = this.improChord();
    const chroma = L?.chroma || new Array(12).fill(0), active = L?.active && Math.max(...chroma) > 0.05;
    const j = judge(chroma, target);
    const rec = active ? recognize(chroma) : null;
    const lvl = !active ? 'idle' : j.level;
    const fr = (p) => CHROMA_NAMES[p];
    let st;
    if (!active) st = target ? `<span class="mk-target">Accord demandé : <b>${esc(target)}</b></span> <span class="note">· joue-le, j’écoute…</span>` : '<span class="note">Choisis une case (ou lance l’écoute) puis joue l’accord. J’écoute…</span>';
    else if (!target) st = `J’entends <b>${esc(rec?.name || '…')}</b> <span class="note">· choisis une case pour comparer</span>`;
    else st = `<span class="mk-target">Accord demandé : <b>${esc(target)}</b></span> · J’entends <b>${esc(rec?.name || '…')}</b> · ${{
      ok: '<b class="mk-ok">✓ Juste !</b>',
      partial: `<b class="mk-warn">Il manque ${j.missing.map(fr).join(', ')}</b>`,
      bad: j.wrong.length ? `<b class="mk-bad">${j.wrong.map(fr).join(', ')} ${j.wrong.length > 1 ? 'ne sont pas' : 'n’est pas'} dans l’accord</b>` : '<b class="mk-bad">Ce n’est pas cet accord</b>',
    }[j.level] || ''}`;
    const bars = CHROMA_NAMES.map((n, p) => {
      const v = active ? j.heard[p] : 0, inT = j.set?.has(p);
      const cls = v > 0.35 ? (j.set ? (inT ? 'ok' : 'bad') : 'on') : inT ? 'tgt' : '';
      return `<div class="ch-col ${cls}"><div class="ch-bar"><i style="height:${Math.round(Math.min(1, v) * 100)}%"></i></div><span>${n}</span></div>`;
    }).join('');
    const meter = Math.min(100, Math.round((L?.rms || 0) * 900));
    return `<div class="cp-tool cp-midi cp-mic lv-${lvl}">
      <div class="im-head"><b>Micro</b><span class="mk-st">${st}</span><span class="im-sp"></span>
        <span class="mic-meter" title="Niveau du micro"><i style="width:${meter}%"></i></span>
        ${rec && active && this.sel && !this.player.on && rec.score > 0.82 ? `<button class="btn small" data-a="mic-put" data-v="${esc(rec.name)}">Mettre ${esc(rec.name)} dans la case</button>` : ''}
        <button type="button" class="icon-btn im-x" data-a="view" data-v="compose" aria-label="Fermer">✕</button></div>
      <div class="ch-cols">${bars}</div>
      <div class="mk-leg"><span><i class="sw tgt"></i>notes de l’accord demandé</span><span><i class="sw ok"></i>entendue, juste</span><span><i class="sw bad"></i>entendue, hors accord</span><span class="note">· le micro entend les notes, pas l’octave</span></div></div>`;
  }

  updateMic() {
    const el = this.el?.querySelector('.cp-mic');
    if (!el) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = this.micPanel();
    el.replaceWith(tmp.firstElementChild);
  }

  // ─────────────────────────────────────────────────── clavier MIDI ──
  async midiOnStart(user) {
    try {
      await midi.enable();
      midi.skipSurface = true; midi._bind?.();
      if (!this._midiH) {
        this._midiH = (e) => { this.midiNotes = e.detail.notes; this.updateMidi(); };
        this._midiD = () => this.updateMidi(true);
        midi.addEventListener('notes', this._midiH);
        midi.addEventListener('devices', this._midiD);
        this._midiOn = (e) => { const tone = this.liveTone(); if (tone) noteOn(e.detail.note, e.detail.vel, tone); };
        this._midiOffH = (e) => noteOff(e.detail.note);
        this._midiSus = (e) => sustainPedal(e.detail.down);
        midi.addEventListener('noteon', this._midiOn);
        midi.addEventListener('noteoff', this._midiOffH);
        midi.addEventListener('sustain', this._midiSus);
      }
      const lt = this.liveTone(); if (lt) prepareLive(lt);
      this.midiActive = true; this.midiNotes = [...midi.held]; this.view2 = 'midi';
      localStorage.setItem('mm-compo-midi', '1');
      if (user) toast(midi.devices.length ? `Clavier connecté : ${midi.devices[0]}` : 'Aucun clavier MIDI détecté : branche-le (USB), il apparaîtra tout seul');
    } catch (err) { if (user) toast(err.message || 'MIDI indisponible', 6000); this.midiActive = false; this.view2 = 'compose'; }
    this.render();
  }

  midiOff(keepPref = false) {
    if (this._midiH) {
      midi.removeEventListener('notes', this._midiH); midi.removeEventListener('devices', this._midiD);
      midi.removeEventListener('noteon', this._midiOn); midi.removeEventListener('noteoff', this._midiOffH); midi.removeEventListener('sustain', this._midiSus);
      this._midiH = null; allNotesOff();
    }
    this.midiActive = false;
    if (!keepPref) localStorage.setItem('mm-compo-midi', '0');
  }

  /** Compare les notes jouées à l'accord demandé. */
  midiCheck(notes, target) {
    const ch = target ? pc2(target) : null;
    if (!ch) return { want: new Set(), level: notes.length ? 'free' : 'idle' };
    const want = new Set(ch.intervals.map((i) => (ch.root + i) % 12));
    if (ch.bass != null) want.add(ch.bass);
    const fifth = (ch.root + 7) % 12;
    const have = new Set(notes.map((n) => n % 12));
    const missing = [...want].filter((p) => !have.has(p) && !(p === fifth && want.size >= 3));
    const wrong = notes.filter((n) => !want.has(n % 12));
    const bassOk = ch.bass == null || !notes.length || Math.min(...notes) % 12 === ch.bass;
    const level = !notes.length ? 'idle' : wrong.length ? 'bad' : missing.length ? 'partial' : bassOk ? 'ok' : 'bass';
    return { want, missing, wrong, level, ch };
  }

  midiKeys(notes, want) {
    const held = new Set(notes);
    const lo = 36, hi = 84, wW = 20, wH = 84, bW = 13, bH = 52;
    let whites = '', blacks = '', x = 0;
    const cls = (m) => (held.has(m) ? (want.size ? (want.has(m % 12) ? ' ok' : ' bad') : ' on') : want.has(m % 12) ? ' tgt' : '');
    for (let m = lo; m <= hi; m++) {
      const pc = m % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) continue;
      whites += `<rect class="mk-w${cls(m)}" x="${x}" y="0" width="${wW}" height="${wH}" rx="3"/>${pc === 0 ? `<text x="${x + wW / 2}" y="${wH - 6}" class="mk-t">Do${Math.floor(m / 12) - 1}</text>` : ''}`;
      if ([0, 2, 5, 7, 9].includes(pc) && m + 1 <= hi) blacks += `<rect class="mk-b${cls(m + 1)}" x="${x + wW - bW / 2}" y="0" width="${bW}" height="${bH}" rx="2"/>`;
      x += wW;
    }
    return `<svg class="mk" viewBox="-1 -1 ${x + 2} ${wH + 2}">${whites}${blacks}</svg>`;
  }

  midiStatus(notes, target, chk) {
    const nm = (p) => ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][p % 12];
    const played = notes.length >= 2 ? nameChord(notes) : notes.length ? nm(notes[0]) : '';
    if (!midi.devices.length) return '<span class="note">Aucun clavier détecté : branche-le en USB (Chrome ou Edge).</span>';
    if (!target) return notes.length ? `Tu joues <b>${esc(played || notes.map(nm).join(' '))}</b> <span class="note">· choisis une case pour comparer</span>` : '<span class="note">Choisis une case (ou lance l’écoute) puis joue l’accord.</span>';
    const t = `<span class="mk-target">Accord demandé : <b>${esc(target)}</b></span>`;
    if (chk.level === 'idle') return `${t} <span class="note">· joue-le !</span>`;
    const msg = {
      ok: `<b class="mk-ok">✓ Juste !${(() => { const f = (chk.ch.root + 7) % 12; return chk.want.has(f) && !notes.some((n) => n % 12 === f) ? ` <small>(sans la quinte ${nm(f)})</small>` : ''; })()}</b>`,
      bass: `<b class="mk-warn">Presque : mets ${nm(chk.ch.bass)} à la basse</b>`,
      partial: `<b class="mk-warn">Il manque ${chk.missing.map(nm).join(', ')}</b>`,
      bad: `<b class="mk-bad">${[...new Set(chk.wrong.map((n) => nm(n)))].join(', ')} ${chk.wrong.length > 1 ? 'ne sont pas' : 'n’est pas'} dans l’accord</b>`,
    }[chk.level];
    return `${t} · Tu joues <b>${esc(played || '…')}</b> · ${msg}`;
  }

  /** Son des touches du clavier MIDI : 'piano', 'inst' (instrument de la compo) ou 'off'. */
  liveSound() { try { return localStorage.getItem('mm-midi-sound') || 'piano'; } catch { return 'piano'; } }
  liveTone() { const v = this.liveSound(); return v === 'off' ? null : v === 'inst' ? (this.c?.instrument === 'piano' ? 'piano' : 'guitar') : 'piano'; }

  midiPanel() {
    if (!this.midiActive) return '';
    const ls = this.liveSound();
    const target = this.improChord(), notes = this.midiNotes || [];
    const chk = this.midiCheck(notes, target);
    const sel = this.sel, b = sel && this.c.sections[sel.si].bars[sel.bi];
    const canPut = notes.length >= 2 && nameChord(notes) && sel && !this.player.on;
    return `<div class="cp-tool cp-midi lv-${chk.level}">
      <div class="im-head"><b>Clavier MIDI</b><span class="mk-st">${this.midiStatus(notes, target, chk)}</span><span class="im-sp"></span>
        ${canPut ? `<button class="btn small" data-a="midi-put" title="Mettre l’accord joué dans la case choisie">Mettre ${esc(nameChord(notes))} dans la case</button>` : ''}
        <label class="mk-snd" title="Son des touches de ton clavier">🔊 <select data-f="midisound"><option value="piano" ${ls === 'piano' ? 'selected' : ''}>Piano</option><option value="inst" ${ls === 'inst' ? 'selected' : ''}>Instrument de la compo</option><option value="off" ${ls === 'off' ? 'selected' : ''}>Sans son</option></select></label>
        <button type="button" class="icon-btn im-x" data-a="view" data-v="compose" aria-label="Fermer">✕</button></div>
      <div class="mk-wrap">${this.midiKeys(notes, chk.want)}</div>
      <div class="mk-leg"><span><i class="sw tgt"></i>notes de l’accord demandé</span><span><i class="sw ok"></i>juste</span><span><i class="sw bad"></i>hors accord</span></div></div>`;
  }

  updateMidi(full = false) {
    const el = this.el?.querySelector('.cp-midi');
    if (!el || full) { if (this.c) this.render(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = this.midiPanel();
    el.replaceWith(tmp.firstElementChild);
  }

  // ─────────────────────────────────────────────── notes justes (impro) ──
  improChord() {
    if (this.player.on && this._playChord) return this._playChord;
    const sel = this.sel;
    return sel ? this.c.sections[sel.si]?.bars[sel.bi]?.c[sel.h] || null : null;
  }

  improBoard() {
    const o = this.c.impro, key = this.key(), chord = o.mode === 'chord' ? this.improChord() : null;
    const L = improLayers(key, chord, { current: o.mode === 'chord', penta: o.penta !== false, scale: o.scale !== false, blues: !!o.blues });
    const inst = this.improInst();
    const board = inst === 'piano' ? keysSvg(L, key, { names: o.names || 'notes' }) : neckSvg(L, key, { instrument: inst, names: o.names || 'notes', frets: inst === 'ukulele' ? 12 : 15 });
    const now = o.mode === 'chord' ? (chord ? `Accord : <b>${esc(chord)}</b>${this.player.on ? ' <small>(suit la lecture)</small>' : ''}` : '<span class="note">Touche une case (ou lance l’écoute) pour voir ses notes</span>') : `Tonalité : <b>${esc(keyLabel(key))}</b>`;
    return { board, now };
  }

  /** Réglage d'affichage (impro…) : enregistré, sauf sur une composition reçue (rien à copier pour ça). */
  savePref() { if (this.c?.sharedFrom) return; this.save(); }

  /** Instrument affiché pour l'impro : choisi à part (pas forcément celui qui joue les accords). */
  improInst() {
    const v = this.c.impro?.inst;
    if (['guitar', 'bass', 'ukulele', 'piano'].includes(v)) return v;
    return this.c.instrument === 'piano' ? 'piano' : 'guitar';
  }

  improPanel() {
    const o = this.c.impro;
    if (!o?.on) return '';
    const key = this.key(), S = SCALES[key.minor ? 'minor' : 'major'];
    const { board, now } = this.improBoard();
    const chip = (k, label, on) => `<button type="button" class="im-chip ${on ? 'on' : ''}" data-a="im" data-v="${k}">${label}</button>`;
    return `<div class="cp-tool cp-impro">
      <div class="im-head"><b>Impro</b>
        <span class="seg"><button data-a="im-mode" data-v="song" class="${o.mode !== 'chord' ? 'on' : ''}">Tout le morceau</button><button data-a="im-mode" data-v="chord" class="${o.mode === 'chord' ? 'on' : ''}">Accord choisi</button></span>
        <span class="seg im-inst" title="Instrument affiché pour improviser">${[['guitar', 'Guitare'], ['bass', 'Basse'], ['ukulele', 'Ukulélé'], ['piano', 'Piano']].map(([k, n]) => `<button data-a="im-inst" data-v="${k}" class="${this.improInst() === k ? 'on' : ''}">${n}</button>`).join('')}</span>
        <span class="im-now">${now}</span><span class="im-sp"></span>
        <button type="button" class="icon-btn im-x" data-a="view" data-v="compose" aria-label="Fermer">✕</button></div>
      <div class="im-legend">
        ${o.mode === 'chord' ? '<span class="im-chip on plain"><i class="sw chord"></i>Notes de l’accord</span>' : ''}
        ${chip('penta', '<i class="sw penta"></i>Toujours bonnes <small>(pentatonique)</small>', o.penta !== false)}
        ${chip('scale', `<i class="sw scale"></i>Reste de la gamme ${S.label}`, o.scale !== false)}
        ${chip('blues', '<i class="sw blues"></i>Note blues', !!o.blues)}
        ${chip('names', o.names === 'degrees' ? 'Noms : degrés' : 'Noms : notes', true)}
      </div>
      <div class="im-board">${board}</div></div>`;
  }

  updateImpro() {
    const el = this.el.querySelector('.cp-impro');
    if (!el || this.c.impro?.mode !== 'chord') return;
    const { board, now } = this.improBoard();
    el.querySelector('.im-board').innerHTML = board;
    el.querySelector('.im-now').innerHTML = now;
  }

  // ───────────────────────────────────────────── remplissage intelligent ──
  fillBar() {
    const n = this.sugCount();
    if (!n) { this.fill = null; return ''; }
    const f = this.fill;
    return `<div class="cp-fillbar"><span class="cp-fb-t">${icon('sparkle')} <b>${n} accord${n > 1 ? 's' : ''} proposé${n > 1 ? 's' : ''}</b> <span class="note">en violet</span></span>
      ${f?.sets.length > 1 ? `<span class="seg cp-fb-nav"><button data-a="fill-prev" aria-label="Proposition précédente">◀</button><output>Proposition ${f.idx + 1} / ${f.sets.length}</output><button data-a="fill-next" aria-label="Proposition suivante">▶</button></span>` : ''}
      <button class="btn small" data-a="fill-again" title="Tirer de nouvelles propositions">Autres idées</button>
      <button class="btn small primary" data-a="fill-ok">${icon('check')} Tout valider</button>
      <button class="btn small ghost" data-a="fill-no">Tout retirer</button></div>`;
  }

  /** Lance le remplissage sur la portée choisie : 'all', 'section' ou 'range'. */
  runFill(scope, seed = Date.now()) {
    const c = this.c, key = this.key();
    const rk = scope === 'range' ? new Set(this.rangeBars().map(({ si, bi }) => `${si}.${bi}`)) : null;
    const sec = scope === 'section' ? this.sel?.si : null;
    const inScope = (si, bi) => (scope === 'all' ? true : scope === 'section' ? si === sec : rk.has(`${si}.${bi}`));
    const res = autofill(c, key, { inScope, count: 3, seed });
    if (!res.sets.length) { toast('Aucune case vide à remplir ici'); return; }
    if (!this.fill || this.fill.scope !== scope) this.snap();
    this.fill = { scope, sets: res.sets, idx: 0, seed };
    this.applyFillSet();
    const n = res.sets[0].length;
    toast(`${n} accord${n > 1 ? 's' : ''} proposé${n > 1 ? 's' : ''} en ${keyLabel(key)} · ${res.sets.length} proposition${res.sets.length > 1 ? 's' : ''}`);
  }

  applyFillSet() {
    const f = this.fill;
    if (!f) return;
    for (const x of f.sets[f.idx]) {
      const b = this.c.sections[x.si]?.bars[x.bi];
      if (!b) continue;
      const cur = b.c[x.h] || '';
      if (cur && (!b.s?.[x.h] || b.s[x.h] === 2)) continue; // case remplie ou choisie à la main entre-temps
      if (!b.c.length) b.c = [''];
      b.c[x.h] = x.name;
      (b.s ||= [])[x.h] = true;
      if (b.v) b.v[x.h] = null; if (b.g) b.g[x.h] = null; if (b.p) b.p[x.h] = null;
    }
    this.save(); this.render();
    if (this.player.on) this.restartIfPlaying();
  }

  validate(pred) {
    this.snap();
    for (const [si, s] of this.c.sections.entries()) s.bars.forEach((b, bi) => b.c.forEach((nm, h) => { if (nm && b.s?.[h] && pred(si, bi, h)) b.s[h] = false; }));
    this.save(); this.render();
  }

  panel(key) {
    const sel = this.sel, c = this.c;
    if (!sel) return `<aside class="cp-panel empty-p"><div class="cp-p-head"><button class="cp-pbtn" data-a="panel" title="Masquer le panneau" aria-label="Masquer le panneau">»</button><b>Accord</b></div><h3>Composer</h3><p class="note">Touche une case de la grille pour choisir un accord. MusiMix te proposera :</p>
      <ul class="note"><li><b>Suite</b> : les accords qui vont bien après le précédent</li><li><b>Transitions</b> : des accords de passage vers le suivant</li><li><b>Variantes</b> : couleurs, renversements, substitutions</li><li><b>Doigtés</b> : les formes les plus proches sur le manche</li></ul>
      <p class="note">Le style (${esc(STYLES[c.style].label)}) oriente les propositions et le rythme d’écoute.</p></aside>`;
    const s = c.sections[sel.si], b = s.bars[sel.bi], cur = b.c[sel.h] || '';
    const rb = this.rangeBars();
    if (rb.length > 1) {
      const names = rb.map(({ si, bi }) => c.sections[si].bars[bi].c.filter(Boolean).join(' ') || '–');
      return `<aside class="cp-panel"><div class="cp-p-head"><b>${rb.length} mesures sélectionnées</b><button class="icon-btn sm" data-a="unsel" aria-label="Fermer">${icon('close')}</button></div>
        <p class="cp-rng-list">${names.map((x) => `<span>${esc(x)}</span>`).join('')}</p>
        <div class="cp-row"><button class="btn primary small" data-a="copy">Copier</button><button class="btn small" data-a="cut">Couper</button><button class="btn small" data-a="clear-rng">Effacer</button><button class="btn small" data-a="dup-rng">Dupliquer à la suite</button><button class="btn small ghost" data-a="hear-rng">${icon('play')} Écouter</button></div>
        <p class="note">Ensuite, touche la case où coller, puis « Coller ». Raccourcis : Ctrl+C, Ctrl+X, Ctrl+V. Maj+clic ou glisser pour sélectionner.</p></aside>`;
    }
    const { prev, next } = this.neighbors(sel.si, sel.bi, sel.h);
    const inst = c.instrument === 'piano' ? 'piano' : 'guitar';
    const chip = (nm, why, extra = '') => `<span class="cp-chip"><button class="cp-use" data-a="use" data-v="${esc(nm)}" ${extra} title="${esc(why || '')}"><b>${esc(nm)}</b>${why ? `<small>${esc(why)}</small>` : ''}</button><button class="cp-hear" data-a="hear" data-v="${esc(nm)}" aria-label="Écouter ${esc(nm)}">${icon('play')}</button></span>`;
    // contenus
    const sugg = nextChords(prev?.name || '', key, c.style).slice(0, 6);
    const transBody = (() => {
      const a = cur || prev?.name, nb = next?.name;
      if (!a || !nb) return '<p class="note">Il faut un accord ici et un accord après pour proposer des transitions.</p>';
      return `<p class="note">De <b>${esc(a)}</b> vers <b>${esc(nb)}</b>, joués sur la 2<sup>e</sup> moitié de la mesure :</p><div class="cp-chips">${transitions(a, nb, key, c.style).map((x) => `<span class="cp-chip"><button class="cp-use" data-a="trans" data-v="${esc(x.names.join(' '))}" title="${esc(x.why)}"><b>${esc(x.names.join(' → '))}</b><small>${esc(x.why)}</small></button><button class="cp-hear" data-a="hear-seq" data-v="${esc([a, ...x.names, nb].join(' '))}" aria-label="Écouter">${icon('play')}</button></span>`).join('')}</div>`;
    })();
    const varBody = cur ? `<div class="cp-chips">${variations(cur, key, c.style).map((x) => chip(x.name, x.why)).join('')}</div>` : '<p class="note">Choisis d’abord un accord.</p>';
    let voBody;
    if (!cur) voBody = '<p class="note">Choisis d’abord un accord.</p>';
    else if (this.drawInst() === 'bass' || this.drawInst() === 'ukulele') {
      const di = this.drawInst();
      voBody = `<p class="note">${di === 'bass' ? 'Formes de bassiste : fondamentale, quinte, octave, dixième (jouées l’une après l’autre)' : 'Doigtés au ukulélé (G C E A)'} · touche pour écouter</p>
        <div class="cp-vos">${allVoicings(cur, di).slice(0, 8).map((v) => `<button class="cp-vo" data-a="vo-hear" data-v="${v.frets.join(',')}">${diagramSVG(cur, di, { frets: v.frets })}<small>${v.pos ? `case ${v.pos}` : 'cordes à vide'}</small></button>`).join('')}</div>`;
    } else if (this.drawInst() === 'piano') {
      const own = b.p?.[sel.h];
      voBody = `<div class="cp-vos piano">${pianoOptions(cur).map((o) => `<button class="cp-vo${own && own.join() === o.notes.join() ? ' on' : ''}" data-a="pno" data-v="${o.notes.join(',')}">${diagramSVG(cur, 'piano', { notes: o.notes })}<small>${esc(o.label)}</small></button>`).join('')}</div>${own ? '<button class="btn small" data-a="vo-auto">Position normale</button>' : ''}`;
    } else {
      const pv = prev ? this.vObj(prev) : null, nv = next ? this.vObj(next) : null;
      const all = allVoicings(cur, 'guitar'), curF = this.vObj({ si: sel.si, bi: sel.bi, h: sel.h, name: cur })?.frets?.join();
      const close = voicingOptions(cur, pv, nv, 'guitar')[0];
      const closeF = close ? vList(cur, 'guitar')[close.index]?.frets.join() : null;
      const lockd = b.v?.[sel.h] != null || b.g?.[sel.h];
      voBody = `<p class="note">${prev || next ? '★ = la plus proche des accords voisins' : 'De la tête vers le corps du manche'}</p>
        <div class="cp-vos">${all.map((v) => `<button class="cp-vo${v.frets.join() === curF ? ' on' : ''}" data-a="vof" data-v="${v.frets.join(',')}">${diagramSVG(cur, 'guitar', { frets: v.frets })}<small>${v.frets.join() === closeF ? '★ ' : ''}${v.pos ? `case ${v.pos}` : 'cordes à vide'}</small></button>`).join('')}</div>
        ${lockd ? '<button class="btn small" data-a="vo-auto">Revenir au choix automatique</button>' : ''}`;
    }
    const keyBody = `<div class="cp-chips small">${[0, 1, 2, 3, 4, 5, 6].map((d) => { const nm = degree(key, d, c.style); return chip(nm, roman(nm, key)); }).join('')}</div>`;
    const actsBody = `<div class="cp-btns">
        <button data-a="split" title="${b.c.length > 1 ? 'Un seul accord dans la mesure' : 'Deux accords dans la mesure'}">${b.c.length > 1 ? '1 accord' : '2 accords'}</button>
        ${b.c.length > 1 ? `<button data-a="half" data-v="0" class="${sel.h === 0 ? 'on' : ''}">1re moitié</button><button data-a="half" data-v="1" class="${sel.h === 1 ? 'on' : ''}">2e moitié</button>` : ''}
        <button data-a="copy-prev" title="Reprendre l’accord d’avant">= précédent</button>
        <button data-a="clear">Effacer</button></div>
      <div class="cp-btns" style="margin-top:6px">
        <button data-a="multi" class="${this.multi ? 'on' : ''}" title="Puis touche la dernière case à prendre">Sélectionner plusieurs</button>
        <button data-a="copy">Copier</button>
        ${CLIP?.length ? `<button data-a="paste" title="Coller ${CLIP.length} mesure(s) ici">Coller</button><button data-a="paste-ins" title="Insérer ici sans rien écraser">Insérer</button>` : ''}</div>`;
    const rn = cur ? roman(cur, key) : '';
    const tabs = [['acts', 'grid', 'Mesure'], ['trans', 'next', 'Transitions'], ['var', 'sparkle', 'Variantes'], ['vo', inst === 'piano' ? 'piano' : 'neck', inst === 'piano' ? 'Positions' : 'Doigtés'], ['key', 'tuner', 'Tonalité']];
    return `<aside class="cp-panel">
      <div class="cp-p-head">
        <button class="cp-pbtn" data-a="panel" title="Masquer le panneau" aria-label="Masquer le panneau">»</button>
        <button class="cp-pbtn" data-a="nav" data-v="-1" aria-label="Case précédente">‹</button>
        <b>${esc(s.label)} · mesure ${sel.bi + 1}${b.c.length > 1 ? ` · ${sel.h ? '2e' : '1re'} moitié` : ''}</b>
        <button class="cp-pbtn" data-a="nav" data-v="1" aria-label="Case suivante">›</button>
        <button class="cp-pbtn" data-a="unsel" aria-label="Fermer">${icon('close')}</button>
      </div>
      ${cur && b.s?.[sel.h] ? `<div class="cp-sugbox"><div class="cp-sug-h">${icon('sparkle')} <b>Proposé par MusiMix</b>
          <button class="btn small primary" data-a="ok-slot">${icon('check')} Valider</button><button class="btn small ghost" data-a="ok-sec" title="Valider tous les accords proposés de cette partie">Toute la partie</button></div>
          <div class="cp-sug-alts"><span class="note">Ou plutôt :</span>${slotAlternatives(c, key, sel.si, sel.bi, sel.h, cur).map((nm) => `<button class="cp-alt" data-a="alt" data-v="${esc(nm)}" title="Essayer ${esc(nm)} (reste proposé)">${esc(nm)}</button>`).join('')}</div></div>` : ''}
      <div class="cp-entry">
        <input class="cp-in${b.s?.[sel.h] ? ' sug' : ''}" data-f="chord" value="${esc(cur)}" placeholder="Accord (ex. Am7, F/A, G)" autocomplete="off" spellcheck="false">
        <button class="cp-in-play" data-a="${cur ? 'hear-slot' : 'noop'}" aria-label="Écouter" ${cur ? '' : 'disabled'}>${icon('play')}</button>
      </div>
      ${this.capHtml()}
      <div class="cp-dcard">
        <span class="seg cp-drinst" title="Instrument pour construire l’accord et voir ses doigtés (la grille garde son propre son)">${[['guitar', 'Guitare'], ['bass', 'Basse'], ['ukulele', 'Ukulélé'], ['piano', 'Piano']].map(([k, n]) => `<button data-a="dr-inst" data-v="${k}" class="${this.drawInst() === k ? 'on' : ''}">${n}</button>`).join('')}</span>
        ${(() => { const lab = cur ? `<span class="cp-dname"><small>${esc(frChord(cur))}</small>${rn ? `<i class="cp-rnb">${esc(rn)}</i>` : ''}</span>` : ''; const di = this.drawInst(); return di === 'piano' ? this.drawPiano(cur, b, lab) : this.drawNeck(cur, b, lab); })()}
      </div>
      <div class="cp-lbl">Construire un accord</div>
      <div class="cp-roots">${(([1, 3, 5, 8, 10].includes(key.pc) && !key.minor) || [0, 2, 5, 7, 10].includes(key.pc) && key.minor ? FLAT : ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']).map((n) => `<button data-a="root" data-v="${n}" class="${(this.root || parseChord(cur)?.rootName) === n ? 'on' : ''}">${n}</button>`).join('')}</div>
      <div class="cp-quals">${QUAL.map(([q, l]) => `<button data-a="qual" data-v="${q}" class="${cur && parseChord(cur)?.suffix === q && !parseChord(cur)?.bassName ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="cp-lbl">Suggérés ${prev ? `<span>après ${esc(prev.name)}</span>` : `<span>(${esc(keyLabel(key))})</span>`}</div>
      <div class="cp-sugg">${sugg.map((x) => `<button data-a="use" data-v="${esc(x.name)}" title="${esc(x.why)}">${esc(x.name)}</button>`).join('')}</div>
      <div class="cp-ptabs">${tabs.map(([k, ic, l]) => `<button data-a="ptab" data-v="${k}" class="${this.ptab === k ? 'on' : ''}">${icon(ic)}<span>${l}</span></button>`).join('')}</div>
      ${this.ptab ? `<div class="cp-pvolet">${({ acts: actsBody, trans: transBody, var: varBody, vo: voBody, key: keyBody })[this.ptab]}</div>` : ''}
    </aside>`;
  }

  /** Doigté effectivement affiché pour une case de la suite. */
  vObj(x) {
    const b = this.c.sections[x.si].bars[x.bi];
    if (b.g?.[x.h]) return { frets: b.g[x.h] };
    return voicingOf(x.name, this.vAt(x.si, x.bi, x.h));
  }

  slotKey() { const s = this.sel; return s ? `${s.si}.${s.bi}.${s.h}` : ''; }

  /** Instrument du manche « construire un accord » et des doigtés (à part du son de la grille). */
  drawInst() {
    const v = this.c?.drawInst;
    if (['guitar', 'bass', 'ukulele', 'piano'].includes(v)) return v;
    return this.c?.instrument === 'piano' ? 'piano' : 'guitar';
  }

  shownFrets(cur, b) {
    const di = this.drawInst() === 'piano' ? 'guitar' : this.drawInst();
    if (this.draft?.kind === 'g' && this.draft.key === this.slotKey() && (this.draft.inst || 'guitar') === di) return this.draft.frets;
    if (di !== 'guitar') {
      const n = TUNINGS[di].strings.length;
      if (this._shape && this._shape.key === this.slotKey() && this._shape.inst === di && this._shape.name === cur) return this._shape.frets.slice();
      return ((cur && vList(cur, di)[0]?.frets) || Array(n).fill(-1)).slice();
    }
    return (b.g?.[this.sel.h] || (cur && this.vObj({ ...this.sel, name: cur })?.frets) || [-1, -1, -1, -1, -1, -1]).slice();
  }

  shownNotes(cur, b) {
    if (this.draft?.kind === 'p' && this.draft.key === this.slotKey()) return this.draft.notes;
    return (b.p?.[this.sel.h] || (cur ? chordMidi(cur, 'piano') : [])).slice();
  }

  /** Forme modifiée au manche / au clavier : si c'est un accord reconnu, il va directement dans la case. */
  applyShape(kind, shape) {
    const di = kind === 'g' ? this.drawInst() : 'piano';
    const midi = kind === 'g' ? chordMidi('', di, 0, { frets: shape }) : [...shape].sort((x, y) => x - y);
    const nm = midi.length >= 2 ? nameChord(midi) : null;
    if (nm && kind === 'g' && di !== 'guitar') { // basse / ukulélé : le nom de l'accord va dans la case (la grille garde ses doigtés)
      this.draft = null; this._shape = { key: this.slotKey(), inst: di, name: nm, frets: shape.slice() };
      this.setChord(nm, { play: false });
      if (this._shape) this._shape.name = this.c.sections[this.sel.si].bars[this.sel.bi].c[this.sel.h] || nm;
      return;
    }
    if (nm) { this.draft = null; this.setChord(nm, { play: false, keep: kind === 'g' ? { frets: shape.slice() } : { notes: midi } }); }
    else { this.draft = { kind, inst: di, key: this.slotKey(), [kind === 'g' ? 'frets' : 'notes']: shape }; this.render(); }
  }

  drawNeck(cur, b, label = '') {
    const sel = this.sel;
    const di = this.drawInst() === 'piano' ? 'guitar' : this.drawInst();
    const FR = ['Do', 'Do#', 'Ré', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
    const fr = this.shownFrets(cur, b), names = TUNINGS[di].strings.map((m) => FR[m % 12]);
    const midi = chordMidi('', di, 0, { frets: fr });
    const nm = midi.length >= 2 ? nameChord(midi) : null;
    let rows = '';
    for (let st = names.length - 1; st >= 0; st--) {
      let cells = `<button class="nk-open ${fr[st] === 0 ? 'on' : fr[st] < 0 ? 'mute' : ''}" data-a="nk" data-s="${st}" data-f="0" title="Corde à vide / étouffée">${fr[st] === 0 ? 'o' : fr[st] < 0 ? '×' : ''}</button>`;
      for (let f = 1; f <= 12; f++) cells += `<button class="nk-c${fr[st] === f ? ' on' : ''}" data-a="nk" data-s="${st}" data-f="${f}" aria-label="${names[st]} case ${f}"></button>`;
      rows += `<div class="nk-row"><span class="nk-l">${names[st]}</span>${cells}</div>`;
    }
    const marks = Array.from({ length: 13 }, (_, f) => `<span>${[3, 5, 7, 9, 12].includes(f) ? f : ''}</span>`).join('');
    const pending = this.draft?.key === this.slotKey();
    return `<div class="cp-draw">
      <div class="nk"><div class="nk-rows">${rows}<div class="nk-row nk-m"><span class="nk-l"></span>${marks}</div></div></div>
      <div class="cp-draw-res" title="Touche une case par corde · o / × : corde à vide / étouffée">${!pending && cur && label ? label : `<span class="note">${pending ? (midi.length >= 2 ? 'Non reconnu : ajoute ou enlève une note' : 'Pose au moins deux notes') : 'Pose tes doigts pour créer un accord'}</span>`}
        ${pending && midi.length ? `<button class="cp-mini" data-a="nk-hear" aria-label="Écouter">${icon('play')}</button>` : ''}
        <button class="cp-mini" data-a="nk-clear" title="Vider le manche" aria-label="Vider">${icon('close')}</button></div></div>`;
  }

  drawPiano(cur, b, label = '') {
    const set = new Set(this.shownNotes(cur, b));
    const nm = set.size >= 2 ? nameChord([...set]) : null;
    const lo = 36, hi = 72, wW = 22, wH = 92, bW = 14, bH = 58;
    let whites = '', blacks = '', x = 0;
    for (let m = lo; m < hi; m++) {
      const pc = m % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) continue;
      whites += `<rect class="pk-w${set.has(m) ? ' on' : ''}" data-a="pk" data-m="${m}" x="${x}" y="0" width="${wW}" height="${wH}" rx="3"/>${pc === 0 ? `<text x="${x + wW / 2}" y="${wH - 6}" text-anchor="middle" class="pk-t">Do${Math.floor(m / 12) - 1}</text>` : ''}`;
      if ([0, 2, 5, 7, 9].includes(pc) && m + 1 < hi) blacks += `<rect class="pk-b${set.has(m + 1) ? ' on' : ''}" data-a="pk" data-m="${m + 1}" x="${x + wW - bW / 2}" y="0" width="${bW}" height="${bH}" rx="2"/>`;
      x += wW;
    }
    const pending = this.draft?.key === this.slotKey();
    return `<div class="cp-draw">
      <div class="pk"><svg viewBox="-1 -1 ${x + 2} ${wH + 2}">${whites}${blacks}</svg></div>
      <div class="cp-draw-res" title="Touche les notes · la plus grave est la basse">${!pending && cur && label ? label : `<span class="note">${pending ? (set.size >= 2 ? 'Non reconnu : ajoute ou enlève une note' : 'Choisis au moins deux notes') : 'Touche les notes pour créer un accord'}</span>`}
        ${pending && set.size ? `<button class="cp-mini" data-a="pk-hear" aria-label="Écouter">${icon('play')}</button>` : ''}
        <button class="cp-mini" data-a="nk-clear" title="Vider le clavier" aria-label="Vider">${icon('close')}</button></div></div>`;
  }

  renderList() {
    const items = [...this.list].sort((a, b) => b.updatedAt - a.updatedAt);
    this.el.innerHTML = `<header class="topbar"><button class="icon-btn" data-a="home" aria-label="Retour">${icon('back')}</button>
      <div class="song-title"><b>Composer</b><span>Grilles d’accords avec suggestions et écoute</span></div><div class="spacer"></div></header>
      <main class="library"><div class="lib-head"><div><h1>Mes compositions</h1></div><div class="spacer"></div><button class="btn primary" data-a="new">${icon('plus')} Nouvelle composition</button></div>
      ${items.length ? `<ul class="songs">${items.map((x) => { const n = x.sections.reduce((a, s) => a + s.bars.filter((b) => b.c.some(Boolean)).length, 0); return `<li class="song-row" data-open="${x.id}"><div class="t"><b>${esc(x.name)}</b><span>${x.sharedFrom ? `Partagée${x.sharedFrom.from ? ` par ${esc(x.sharedFrom.from)}` : ''} · ` : x.sharedWith ? 'Partagée · ' : ''}${esc(STYLES[x.style]?.label || '')} · ${esc(x.sections.map((s) => s.label).join(', '))}</span></div><div class="meta">${n} mesure${n > 1 ? 's' : ''}</div><button class="icon-btn" data-a="del" data-v="${x.id}" aria-label="Supprimer">${icon('trash')}</button></li>`; }).join('')}</ul>`
        : `<div class="empty"><h2>Aucune composition</h2><p>Pars d’une grille vierge (intro, couplet, refrain…), mets quelques accords, et laisse MusiMix te proposer la suite, des transitions, des variantes et les doigtés les plus pratiques.</p><div class="row"><button class="btn primary" data-a="new">Commencer</button></div></div>`}
      </main>`;
  }

  // ───────────────────────────────────────────────────────── actions ──
  setChord(nm, { play = true, keep = null } = {}) {
    const sel = this.sel;
    this.draft = null;
    if (!sel) return;
    const b = this.c.sections[sel.si].bars[sel.bi];
    this.snap();
    if (!b.c.length) b.c = [''];
    b.c[sel.h] = nm;
    if (b.v) b.v[sel.h] = null;
    if (b.g) b.g[sel.h] = null;
    if (b.p) b.p[sel.h] = null;
    if (b.s || keep?.suggested) (b.s ||= [])[sel.h] = keep?.suggested ? 2 : false; // 2 = proposition choisie à la main (pas remplacée)
    if (keep?.frets) { (b.g ||= [])[sel.h] = keep.frets; }
    if (keep?.notes) { (b.p ||= [])[sel.h] = keep.notes; }
    // le son ne doit jamais empêcher l'accord d'aller dans la case
    if (play && nm) { try { this.voicingsAuto(); this.hearSlot(sel.si, sel.bi, sel.h); } catch (e) { console.error('Composer : écoute de l’accord', e); } }
    this.save(); this.render();
  }

  // ─────────────────────────────── enregistrer l'accord joué (piano MIDI ou micro) ──
  capHtml() {
    const cp = this.cap;
    if (!cp) return `<button class="cp-rec-btn" data-a="cap" title="Joue l’accord au piano (MIDI) ou à la guitare (micro) : il est reconnu et mis dans la case">${icon('rec')}<span><b>Jouer l’accord pour remplir</b><small>piano MIDI ou guitare au micro, case après case</small></span></button>`;
    const src = (k, l) => `<button data-a="cap-src" data-v="${k}" class="${cp.src === k ? 'on' : ''}">${l}</button>`;
    const st = cp.err ? `<span class="bad">${esc(cp.err)}</span> <button class="btn small" data-a="cap-src" data-v="${cp.src}">Réessayer</button>`
      : cp.heard ? `J’entends <b>${esc(cp.heard)}</b>${cp.src === 'mic' ? ' <span class="note">· garde-le une demi-seconde</span>' : ''}`
      : cp.src === 'midi' ? (midi.devices.length ? `Joue l’accord sur <b>${esc(midi.devices[0])}</b>…` : '<span class="note">Branche ton clavier (USB-MIDI), Chrome ou Edge</span>') : 'Joue l’accord, j’écoute…';
    return `<div class="cp-rec on">
      <div class="cp-rec-h"><i class="rec-dot"></i><b>J’enregistre</b><span class="seg">${src('midi', 'Piano MIDI')}${src('mic', 'Micro')}</span><button class="btn small ghost" data-a="cap">Arrêter</button></div>
      <div class="cp-rec-st" data-r="cap-st">${st}</div>
      <label class="cp-rec-opt"><input type="checkbox" data-f="cap-next" ${cp.next ? 'checked' : ''}> Passer à la case suivante après chaque accord</label>
      ${cp.src === 'mic' ? '<p class="note">Pour remettre le même accord dans la case suivante : étouffe les cordes, puis rejoue-le.</p>' : '<p class="note">Relâche les touches entre deux accords. La position jouée est gardée pour le piano.</p>'}
    </div>`;
  }

  async capStart(src = localStorage.getItem('mm-compo-cap') || 'midi') {
    this.capStop(false);
    const cp = this.cap = { src, next: this.cap?.next ?? localStorage.getItem('mm-compo-cap-next') !== '0', armed: true, last: null, heard: '', err: '' };
    localStorage.setItem('mm-compo-cap', src);
    if (!this.sel) this.sel = { si: 0, bi: 0, h: 0 };
    if (src === 'midi') {
      try {
        await midi.enable();
        midi.skipSurface = true; midi._bind?.();
        cp.onNotes = (e) => this.capMidi(e.detail.notes);
        cp.onDev = () => this.capPaint();
        // le son des touches (si la vue « Clavier MIDI » ne le fait pas déjà)
        cp.on = (e) => { if (this._midiH) return; const tone = this.liveTone(); if (tone) noteOn(e.detail.note, e.detail.vel, tone); };
        cp.off = (e) => { if (!this._midiH) noteOff(e.detail.note); };
        cp.sus = (e) => { if (!this._midiH) sustainPedal(e.detail.down); };
        midi.addEventListener('notes', cp.onNotes); midi.addEventListener('devices', cp.onDev);
        midi.addEventListener('noteon', cp.on); midi.addEventListener('noteoff', cp.off); midi.addEventListener('sustain', cp.sus);
        const lt = this.liveTone(); if (lt) prepareLive(lt);
        if (!midi.devices.length) toast('Aucun clavier MIDI détecté : branche-le, ou choisis « Micro »', 5000);
      } catch (err) { cp.err = err.message || 'MIDI indisponible'; }
    } else {
      try {
        const prefs = (await this.app.prefs?.()) || {};
        cp.L = new ChordListener();
        await cp.L.start(prefs.micId);
        cp.cand = null; cp.n = 0; cp.quiet = 0;
        cp.L.onFrame = (L) => this.capMic(L);
        if (this.player.on) toast('Mets un casque : sinon le micro entend aussi MusiMix', 4000);
      } catch (err) { cp.err = err?.name === 'NotAllowedError' ? 'Accès au micro refusé : autorise-le dans le navigateur' : err?.name === 'NotFoundError' ? 'Aucun micro trouvé' : 'Micro indisponible'; }
    }
    this.render();
  }

  capStop(render = true) {
    const cp = this.cap;
    if (!cp) return;
    if (cp.onNotes) {
      midi.removeEventListener('notes', cp.onNotes); midi.removeEventListener('devices', cp.onDev);
      midi.removeEventListener('noteon', cp.on); midi.removeEventListener('noteoff', cp.off); midi.removeEventListener('sustain', cp.sus);
      if (!this._midiH) allNotesOff();
    }
    clearTimeout(cp.t);
    cp.L?.stop();
    this.cap = null;
    if (render) this.render();
  }

  capPaint() {
    const box = this.el?.querySelector('[data-r="cap-st"]');
    if (!box || !this.cap) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = this.capHtml();
    box.replaceWith(tmp.querySelector('[data-r="cap-st"]'));
  }

  capMidi(notes) {
    const cp = this.cap;
    if (!cp) return;
    clearTimeout(cp.t);
    if (notes.length < 2) { if (!notes.length) cp.armed = true; cp.heard = notes.length ? '' : cp.heard; this.capPaint(); return; }
    const nm = nameChord(notes);
    cp.heard = nm || 'accord non reconnu';
    this.capPaint();
    if (!nm || !cp.armed) return;
    // l'accord doit rester posé un instant (pas les notes de passage)
    cp.t = setTimeout(() => {
      const now = [...midi.held].sort((a, b) => a - b);
      if (now.join() !== notes.join()) return;
      cp.armed = false;
      this.capPut(nm, this.c.instrument === 'piano' ? { notes } : null);
    }, 280);
  }

  capMic(L) {
    const cp = this.cap;
    if (!cp) return;
    const active = L.active && Math.max(...L.chroma) > 0.05;
    if (!active) { if (++cp.quiet >= 3) { cp.armed = true; cp.cand = null; cp.n = 0; if (cp.heard) { cp.heard = ''; this.capPaint(); } } return; }
    cp.quiet = 0;
    const r = recognize(L.chroma);
    if (!r || r.score < 0.86) { cp.cand = null; cp.n = 0; return; }
    if (r.name === cp.cand) cp.n++; else { cp.cand = r.name; cp.n = 1; }
    if (cp.heard !== r.name) { cp.heard = r.name; this.capPaint(); }
    // ~0,4 s stable ; le même accord qui sonne encore n'est pas remis dans la case suivante
    if (cp.n >= 4 && (cp.armed || r.name !== cp.last)) { cp.armed = false; cp.last = r.name; this.capPut(r.name); }
  }

  capPut(nm, keep = null) {
    const cp = this.cap;
    if (!cp || !this.sel) return;
    const s0 = this.sel, sec = this.c.sections[s0.si];
    const where = `${sec.label} · mesure ${s0.bi + 1}${sec.bars[s0.bi].c.length > 1 ? (s0.h ? ' (2e moitié)' : ' (1re moitié)') : ''}`;
    if (cp.src === 'mic') cp.last = nm;
    this.setChord(nm, { play: false, keep });
    if (cp.next) { this.advance(); this.render(); }
    toast(`${nm} → ${where}`, 1800);
    this.el?.querySelector('.cp-bar.cp-sel')?.classList.add('cp-flash');
  }

  advance() {
    const sel = this.sel, s = this.c.sections[sel.si], b = s.bars[sel.bi];
    if (b.c.length > 1 && sel.h === 0) { this.sel = { ...sel, h: 1 }; return; }
    if (sel.bi + 1 < s.bars.length) this.sel = { si: sel.si, bi: sel.bi + 1, h: 0 };
    else if (sel.si + 1 < this.c.sections.length) this.sel = { si: sel.si + 1, bi: 0, h: 0 };
  }

  events(onlySi = null, keys = null) {
    // événements pour le lecteur (en noires), parties répétées (sauf pour une sélection de mesures)
    const ev = [];
    let beat = 0;
    this.c.sections.forEach((s, si) => {
      if (onlySi != null && si !== onlySi) return;
      for (let r = 0; r < (onlySi != null || keys ? 1 : s.repeat); r++) {
        s.bars.forEach((b, bi) => {
          if (keys && !keys.has(`${si}.${bi}`)) return;
          const cs = b.c.length ? b.c : [''];
          let last = null;
          cs.forEach((nm, h) => {
            const dur = 4 / cs.length;
            let name = nm;
            if (!name) { const prev = ev[ev.length - 1]; name = prev ? prev.name : ''; }
            if (name) ev.push({ name, v: this.vAt(si, bi, h), ...(nm ? this.own(si, bi, h) : {}), pattern: s.pattern || '', drumStyle: s.drumStyle || '', beat0: beat + h * dur, dur, barBeat0: beat, firstOfBar: h === 0, key: `${si}.${bi}` });
            last = name;
          });
          if (!cs.some(Boolean) && !ev.length) ev.push({ name: '', v: 0, beat0: beat, dur: 4, barBeat0: beat, firstOfBar: true, key: `${si}.${bi}`, rest: true });
          beat += 4;
        });
      }
    });
    return ev.filter((e) => e.name || e.rest).map((e) => (e.rest ? { ...e, name: 'C', silent: true } : e)).filter((e) => !e.silent);
  }

  /** Ce que joue le bouton ▶ : la sélection de mesures, sinon la partie choisie en bas, sinon tout. */
  playSet() {
    const rb = this.rangeBars();
    if (rb.length > 1) return { ev: this.events(null, new Set(rb.map(({ si, bi }) => `${si}.${bi}`))), range: rb.length };
    return { ev: this.events(this.scopeSi ?? null), range: 0 };
  }

  /** Indice de départ : l'accord sélectionné s'il est dans ce qui est joué, sinon 0. */
  startIndex(ev) {
    const sel = this.sel;
    if (!sel || this.rangeBars().length > 1) return 0;
    const k = `${sel.si}.${sel.bi}`, hits = ev.map((e, i) => [e, i]).filter(([e]) => e.key === k);
    if (!hits.length) return 0;
    const first = hits.filter(([e]) => e.barBeat0 === hits[0][0].barBeat0);
    return (first[sel.h] || first[0])[1];
  }

  async play(onlySi = null, from = null) {
    if (this.player.on) { this.player.stop(); this.playing = null; this._posBeat = 0; this.render(); return; }
    this._only = onlySi;
    if (this.c.sound !== 'synth' && !this._soundReady) {
      const btn = this.el.querySelector('.cp-tplay'); if (btn) btn.classList.add('loading');
      this._soundReady = await Promise.race([prepareSounds(this.c.instrument), new Promise((r) => setTimeout(() => r(false), 8000))]);
      if (!this._soundReady) toast('Sons réalistes indisponibles pour l’instant : synthé utilisé');
    }
    const ev = onlySi != null ? this.events(onlySi) : this.playSet().ev;
    if (!ev.length) { toast('Mets au moins un accord dans la grille'); this.render(); return; }
    this._evs = ev;
    if (from == null) from = onlySi != null ? 0 : this.startIndex(ev);
    from = Math.max(0, Math.min(ev.length - 1, from));
    this._posBeat = ev[from].beat0; this._posAt = performance.now();
    this.player.start(ev, {
      bpm: this.c.bpm, style: this.c.style, instrument: this.c.instrument, drums: true, pattern: this.c.pattern || '', drumStyle: this.c.drumStyle ?? (this.c.drums === false ? 'off' : ''), loop: this.c.loop !== false, from,
      onPos: (i) => {
        if (i < 0) { this.playing = null; this._playChord = null; if (!this.player.on) { this._posBeat = 0; this.render(); } return; }
        this.playing = ev[i].key;
        this._posBeat = ev[i].beat0; this._posAt = performance.now();
        const pc = ev[i].name;
        if (pc !== this._playChord) { this._playChord = pc; this.updateImpro(); if (this.midiActive) this.updateMidi(); }
        this.el.querySelectorAll('.cp-bar.cp-now').forEach((x) => x.classList.remove('cp-now'));
        const [si, bi] = this.playing.split('.'); this.el.querySelector(`.cp-bar[data-si="${si}"][data-bi="${bi}"]`)?.classList.add('cp-now');
      },
    });
    this.render();
  }

  /** Barre de lecture (en bas). */
  transport() {
    const c = this.c, { ev, range } = this.playSet();
    const total = ev.length ? Math.max(...ev.map((e) => e.beat0 + e.dur)) * 60 / c.bpm : 0;
    this._total = total;
    const on = this.player.on, loop = c.loop !== false;
    const spk = '<svg class="i" viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
    return `<div class="cp-transport">
      <span class="cp-time"><b data-r="tcur">${fmtT(on ? 0 : 0)}</b><span> / ${fmtT(total)}</span></span>
      <span class="cp-tsep"></span>
      <button class="cp-tbtn" data-a="t-start" title="Revenir au début" aria-label="Revenir au début">${icon('prev')}</button>
      <button class="cp-tplay${on ? ' on' : ''}" data-a="play" title="${on ? 'Pause' : 'Écouter (Espace)'}" aria-label="${on ? 'Pause' : 'Écouter'}">${icon(on ? 'pause' : 'play')}</button>
      <button class="cp-tbtn" data-a="t-stop" title="Arrêter" aria-label="Arrêter"><i class="cp-sq"></i></button>
      <button class="cp-tbtn${loop ? ' on' : ''}" data-a="t-loop" title="Boucle ${loop ? 'activée' : 'désactivée'}" aria-label="Boucle">${icon('loop')}</button>
      ${range ? `<span class="cp-tsel" title="Seules les mesures sélectionnées sont jouées">Sélection · ${range} mesures<button data-a="unsel" aria-label="Tout rejouer">✕</button></span>` : ''}
      <label class="cp-tscope${range ? ' off' : ''}" title="Ce qui est joué"><select data-f="scope"><option value="">Tout le morceau</option>${c.sections.map((x, i) => `<option value="${i}" ${this.scopeSi === i ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      <div class="cp-prog" data-a="seek" title="Aller à…"><i data-r="tbar"></i><b data-r="tknob"></b></div>
      <span class="cp-tsep"></span>
      <label class="cp-tbpm" title="Tempo">♩<input type="number" min="40" max="240" data-f="bpm" value="${c.bpm}"></label>
      <span class="cp-tsep"></span>
      <label class="cp-tvol" title="Volume">${spk}<input type="range" min="0" max="1" step="0.01" value="${getVolume()}" data-f="vol"></label>
    </div>`;
  }

  tickTransport() {
    cancelAnimationFrame(this._raf);
    const upd = () => {
      const el = this.el?.querySelector('.cp-transport');
      if (!el) return;
      let beat = this._posBeat || 0;
      if (this.player.on) beat += ((performance.now() - (this._posAt || 0)) / 1000) * (this.c.bpm / 60);
      const tot = this._total || 0, t = Math.min(tot, (beat * 60) / this.c.bpm), f = tot ? t / tot : 0;
      el.querySelector('[data-r="tcur"]').textContent = fmtT(t);
      el.querySelector('[data-r="tbar"]').style.width = `${f * 100}%`;
      el.querySelector('[data-r="tknob"]').style.left = `${f * 100}%`;
      if (this.player.on) this._raf = requestAnimationFrame(upd);
    };
    upd();
  }

  seekTo(frac) {
    const { ev } = this.playSet();
    if (!ev.length) return;
    const tot = Math.max(...ev.map((e) => e.beat0 + e.dur)), target = frac * tot;
    let i = 0; ev.forEach((e, k) => { if (e.beat0 <= target + 1e-6) i = k; });
    if (this.player.on) this.player.stop();
    this.play(null, i);
  }

  restartIfPlaying() {
    if (!this.player.on) return;
    const only = this._only ?? null, pos = this._posBeat || 0;
    const ev = only != null ? this.events(only) : this.playSet().ev;
    let i = 0; ev.forEach((e, k) => { if (e.beat0 <= pos + 1e-6) i = k; });
    this.player.stop(); this.play(only, i);
  }

  /** Change d'onglet de travail : Composition, Improvisation, Clavier MIDI, Micro. */
  setView(v) {
    const c = this.c;
    if (v !== 'midi' && this.midiActive) this.midiOff(true);
    if (v !== 'mic' && this.micActive) this.micStop();
    c.impro = { mode: 'chord', ...(c.impro || {}), on: v === 'impro' };
    this.view2 = v;
    if (v === 'midi' && !this.midiActive) { this.midiOnStart(true); return; }
    if (v === 'mic' && !this.micActive) { this.micStart(); return; }
    this.savePref(); this.render();
  }

  exportText() {
    const c = this.c;
    const lines = [`{title: ${c.name}}`, `{tempo: ${c.bpm}}`, ''];
    for (const s of c.sections) {
      lines.push(`[${s.label}${s.repeat > 1 ? ` x${s.repeat}` : ''}]`);
      for (let i = 0; i < s.bars.length; i += 4) {
        const row = s.bars.slice(i, i + 4).map((b) => (b.c.filter(Boolean).length ? b.c.map((x) => x || '%').join(' ') : '%'));
        lines.push(`| ${row.join(' | ')} |`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  async onClick(e) {
    const dsum = e.target.closest('.cp-det > summary');
    if (dsum) { const d = dsum.parentElement; setTimeout(() => { (this.openD ||= new Set())[d.open ? 'add' : 'delete'](d.dataset.d); }, 0); return; }
    if (e.target.closest('.cp-setd > summary')) { setTimeout(() => { this._setOpen = this.el.querySelector('.cp-setd')?.open; }, 0); return; }
    const t = e.target.closest('[data-a], [data-open], .cp-bar');
    if (!t) return;
    if (t.dataset.open && !e.target.closest('[data-a]')) { this.app.go(`#/compo/${t.dataset.open}`); return; }
    if (t.classList.contains('cp-bar') && !t.dataset.a) {
      const si = +t.dataset.si, bi = +t.dataset.bi, b = this.c.sections[si].bars[bi];
      if (performance.now() < (this._noClickUntil || 0)) return;
      if ((e.shiftKey || this.multi) && this.sel) {
        this.range = { a: { si: this.sel.si, bi: this.sel.bi }, b: { si, bi } };
        if (this.rangeBars().length < 2) this.range = null;
        this.render(); return;
      }
      this.range = null;
      let h = 0;
      if (b.c.length > 1) { const r = t.getBoundingClientRect(); h = (e.clientX - r.left) / r.width + (e.clientY - r.top) / r.height > 1 ? 1 : 0; }
      this.sel = { si, bi, h };
      if (b.c[h]) this.hearSlot(si, bi, h);
      this.draft = null;
      this.render();
      setTimeout(() => { const inp = this.el.querySelector('.cp-in'); if (inp && matchMedia('(pointer: fine)').matches) inp.focus(); }, 0);
      return;
    }
    const a = t.dataset.a, v = t.dataset.v;
    const c = this.c;
    switch (a) {
      case 'home': this.app.go('#/'); break;
      case 'back': this.player.stop(); this.app.go('#/compo'); break;
      case 'new': {
        const x = blank(`Composition ${this.list.length + 1}`);
        this.list.unshift(x); await db.putCompos(this.list);
        this.app.go(`#/compo/${x.id}`); break;
      }
      case 'del': {
        e.stopPropagation();
        const x = this.list.find((y) => y.id === v);
        if (x && await confirmBox('Supprimer la composition ?', `« ${x.name} » sera supprimée.`, { ok: 'Supprimer', danger: true })) { this.list = this.list.filter((y) => y.id !== v); await db.tombCompo(v); await db.putCompos(this.list); this.render(); }
        break;
      }
      case 'undo': if (this.undo.length) { const id = c.id; this.redo.push(JSON.stringify(c)); this.c = JSON.parse(this.undo.pop()); this.c.id = id; this.save(); this.render(); } break;
      case 'redo': if (this.redo.length) { const id = c.id; this.undo.push(JSON.stringify(c)); this.c = JSON.parse(this.redo.pop()); this.c.id = id; this.save(); this.render(); } break;
      case 'more': openMenu(t, [
        { icon: 'list', label: 'Copier la grille (texte)', action: async () => { try { await navigator.clipboard.writeText(this.exportText()); toast('Grille copiée : colle-la dans l’éditeur d’un morceau'); } catch { toast('Copie impossible'); } } },
        { icon: 'plus', label: 'Créer un morceau avec cette grille', action: () => this.toSong() },
        ...[{ icon: 'users', label: `Partager avec…${c.sharedWith && ((c.sharedWith.guests || c.sharedWith.people || []).length + (c.sharedWith.groups || []).length) ? ' (partagé)' : ''}`, action: async () => { await this.persist(); await this.app.shareWithDialog(c, { compo: true }); } }],
        { icon: 'edit', label: 'Dupliquer la composition', action: async () => { const x = JSON.parse(JSON.stringify(c)); x.id = uid(); x.name += ' (copie)'; x.updatedAt = Date.now(); this.list.unshift(x); await db.putCompos(this.list); this.app.go(`#/compo/${x.id}`); } },
      ]); break;
      case 'inst': this._soundReady = false; c.instrument = v; if (c.sound !== 'synth') c.sound = undefined; this.changed(); break;
      case 'play': this.play(); break;
      case 't-start': if (this.player.on) { this.player.stop(); this.play(null, 0); } else { this._posBeat = 0; this.tickTransport(); } break;
      case 't-stop': this.player.stop(); this.playing = null; this._posBeat = 0; this.render(); break;
      case 't-loop': c.loop = c.loop === false; this.save(); this.render(); this.restartIfPlaying(); break;
      case 'seek': { const r = t.getBoundingClientRect(); this.seekTo(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))); break; }
      case 'view': this.setView(v); break;
      case 'fold': { const sct = c.sections[+t.dataset.si]; sct.collapsed = !sct.collapsed; this.save(); this.render(); break; }
      case 'panel': this.panelHidden = !this.panelHidden; this.render(); break;
      case 'nav': { if (!this.sel) break; if (+v > 0) this.advance(); else { const s0 = this.sel; if (s0.h === 1) s0.h = 0; else if (s0.bi > 0) { s0.bi--; s0.h = c.sections[s0.si].bars[s0.bi].c.length > 1 ? 1 : 0; } else if (s0.si > 0) { s0.si--; s0.bi = c.sections[s0.si].bars.length - 1; s0.h = 0; } } this.draft = null; this.render(); this.hearSlot(this.sel.si, this.sel.bi, this.sel.h); break; }
      case 'sec-less': { const sct = c.sections[+t.dataset.si]; if (sct.bars.length > 1) { this.snap(); sct.bars.pop(); this.save(); this.render(); } break; }
      case 'play-sec': case 'sec-play': this.player.stop(); this.play(a === 'sec-play' ? +t.dataset.si : this.sel.si); break;
      case 'rep': { const s = c.sections[+t.dataset.si]; s.repeat = Math.max(1, Math.min(8, s.repeat + +v)); this.changed(); break; }
      case 'bars': {
        const s = c.sections[+t.dataset.si];
        this.snap();
        if (+v > 0) s.bars.push({ c: [] }); else if (s.bars.length > 1) { s.bars.pop(); if (this.sel?.si === +t.dataset.si && this.sel.bi >= s.bars.length) this.sel = null; }
        this.changed({ snap: false }); break;
      }
      case 'sec-menu': {
        const si = +t.dataset.si;
        openMenu(t, [
          { label: 'Retirer la dernière mesure', action: () => { const sct = c.sections[si]; if (sct.bars.length > 1) { this.snap(); sct.bars.pop(); this.save(); this.render(); } } },
          { label: 'Monter', action: () => { if (si > 0) { this.snap(); const [x] = c.sections.splice(si, 1); c.sections.splice(si - 1, 0, x); this.sel = null; this.changed({ snap: false }); } } },
          { label: 'Descendre', action: () => { if (si < c.sections.length - 1) { this.snap(); const [x] = c.sections.splice(si, 1); c.sections.splice(si + 1, 0, x); this.sel = null; this.changed({ snap: false }); } } },
          { label: 'Dupliquer la partie', action: () => { this.snap(); const x = JSON.parse(JSON.stringify(c.sections[si])); x.id = uid(); c.sections.splice(si + 1, 0, x); this.changed({ snap: false }); } },
          { icon: 'trash', label: 'Supprimer la partie', action: () => { this.snap(); c.sections.splice(si, 1); this.sel = null; this.changed({ snap: false }); } },
        ]);
        break;
      }
      case 'add-sec': { const [k, l] = KINDS.find((x) => x[0] === v); this.snap(); c.sections.push({ id: uid(), kind: k, label: l, repeat: 1, bars: Array.from({ length: k === 'intro' || k === 'outro' ? 4 : 8 }, () => ({ c: [] })) }); this.changed({ snap: false }); break; }
      case 'mic': this.setView(this.view2 === 'mic' ? 'compose' : 'mic'); break;
      case 'mic-put': this.setChord(v, { play: false }); toast(`${v} mis dans la case`); break;
      case 'midi': if (this.view2 === 'midi') { this.midiOff(); this.setView('compose'); } else this.setView('midi'); break;
      case 'midi-put': { const notes = [...(this.midiNotes || [])].sort((x, y) => x - y), nm = nameChord(notes); if (nm) { this.setChord(nm, { play: false, keep: { notes } }); toast(`${nm} mis dans la case`); } break; }
      case 'impro': this.setView(this.view2 === 'impro' ? 'compose' : 'impro'); break;
      case 'im-mode': c.impro.mode = v; this.savePref(); this.render(); break;
      case 'im-inst': c.impro.inst = v; this.savePref(); this.render(); break;
      case 'im': { const o = c.impro; if (v === 'names') o.names = o.names === 'degrees' ? 'notes' : 'degrees'; else o[v] = v === 'blues' ? !o.blues : o[v] === false; this.savePref(); this.render(); break; }
      case 'fill': {
        const items = [{ icon: 'sparkle', label: 'Toute la grille', action: () => this.runFill('all') }];
        if (this.sel) items.push({ label: `Seulement « ${c.sections[this.sel.si].label} »`, action: () => this.runFill('section') });
        if (this.rangeBars().length > 1) items.push({ label: `Seulement la sélection (${this.rangeBars().length} mesures)`, action: () => this.runFill('range') });
        if (items.length === 1) this.runFill('all'); else openMenu(t, items);
        break;
      }
      case 'fill-next': case 'fill-prev': { const f = this.fill; if (!f) break; f.idx = (f.idx + (a === 'fill-next' ? 1 : f.sets.length - 1)) % f.sets.length; this.applyFillSet(); break; }
      case 'fill-again': {
        // retire les propositions puis en tire de nouvelles sur la même portée
        const scope = this.fill?.scope || 'all';
        for (const sct of c.sections) for (const b of sct.bars) b.c.forEach((nm, h) => { if (b.s?.[h]) { b.c[h] = ''; b.s[h] = false; } });
        for (const sct of c.sections) for (const b of sct.bars) if (b.c.length && !b.c.some(Boolean)) b.c = [];
        this.fill = { scope, sets: [], idx: 0 };
        this.runFill(scope, Date.now());
        break;
      }
      case 'fill-ok': this.validate(() => true); this.fill = null; toast('Accords validés'); break;
      case 'fill-no': {
        this.snap();
        for (const sct of c.sections) for (const b of sct.bars) { b.c.forEach((nm, h) => { if (b.s?.[h]) { b.c[h] = ''; b.s[h] = false; } }); if (b.c.length && !b.c.some(Boolean)) b.c = []; }
        this.fill = null; this.save(); this.render(); break;
      }
      case 'ok': { e.stopPropagation(); const si = +t.dataset.si, bi = +t.dataset.bi; this.validate((x, y) => x === si && y === bi); break; }
      case 'ok-slot': { const { si, bi, h } = this.sel; this.validate((x, y, z) => x === si && y === bi && z === h); break; }
      case 'ok-sec': { const si = this.sel.si; this.validate((x) => x === si); break; }
      case 'alt': this.setChord(v, { keep: { suggested: true } }); break;
      case 'unsel': this.sel = null; this.range = null; this.multi = false; this.render(); break;
      case 'multi': this.multi = !this.multi; if (this.multi) toast('Touche la dernière case à sélectionner'); this.render(); break;
      case 'copy': this.copyRange(false); this.multi = false; break;
      case 'cut': this.copyRange(true); this.multi = false; break;
      case 'paste': this.paste(false); break;
      case 'paste-ins': this.paste(true); break;
      case 'clear-rng': this.snap(); this.rangeBars().forEach(({ si, bi }) => { c.sections[si].bars[bi] = { c: [] }; }); this.save(); this.render(); break;
      case 'dup-rng': {
        const rb = this.rangeBars(), last = rb[rb.length - 1];
        this.snap();
        const copy = rb.map(({ si, bi }) => JSON.parse(JSON.stringify(c.sections[si].bars[bi])));
        c.sections[last.si].bars.splice(last.bi + 1, 0, ...copy);
        this.range = { a: { si: last.si, bi: last.bi + 1 }, b: { si: last.si, bi: last.bi + copy.length } };
        this.sel = { si: last.si, bi: last.bi + 1, h: 0 };
        this.save(); this.render(); break;
      }
      case 'hear-rng': if (this.player.on) this.player.stop(); this.play(null, 0); break;
      case 'root': {
        // toucher une note met tout de suite l'accord dans la case (majeur, ou avec la couleur de l'accord déjà là)
        this.root = v;
        const pc0 = parseChord(this.c.sections[this.sel.si].bars[this.sel.bi].c[this.sel.h] || '');
        this.setChord(v + (pc0 && !pc0.bassName ? pc0.suffix || '' : ''));
        break;
      }
      case 'qual': { const r = this.root || parseChord(this.c.sections[this.sel.si].bars[this.sel.bi].c[this.sel.h])?.rootName || 'C'; this.setChord(r + v); break; }
      case 'use': this.setChord(v); break;
      case 'cap': if (this.cap) this.capStop(); else this.capStart(); break;
      case 'cap-src': this.capStart(v); break;
      case 'hear': playChord(v, c.instrument); break;
      case 'ptab': this.ptab = this.ptab === v ? null : v; this.render(); break;
      case 'hear-slot': this.hearSlot(this.sel.si, this.sel.bi, this.sel.h); break;
      case 'noop': break;
      case 'hear-seq': { const ns = v.split(' '); ns.forEach((nm, i) => setTimeout(() => playChord(nm, c.instrument, 0, { dur: 0.9 }), i * 700)); break; }
      case 'trans': {
        const ns = v.split(' '), sel = this.sel, s = c.sections[sel.si], b = s.bars[sel.bi];
        this.snap();
        const a0 = b.c[sel.h] || this.neighbors(sel.si, sel.bi, sel.h).prev?.name || '';
        if (ns.length === 1) { b.c = [a0, ns[0]]; b.v = []; this.sel = { ...sel, h: 1 }; }
        else { b.c = [a0, ns[0]]; b.v = []; s.bars.splice(sel.bi + 1, 0, { c: [ns[1]] }); }
        this.save(); this.render();
        const seq = [a0, ...ns, this.neighbors(sel.si, sel.bi, 1).next?.name].filter(Boolean);
        seq.forEach((nm, i) => setTimeout(() => playChord(nm, c.instrument, 0, { dur: 0.9 }), i * 650));
        break;
      }
      case 'split': {
        const b = c.sections[this.sel.si].bars[this.sel.bi];
        this.snap();
        if (b.c.length > 1) { const k = b.c[0] ? 0 : 1; b.c = [b.c[k]]; b.s = [!!b.s?.[k]]; b.v = []; b.g = []; b.p = []; this.sel.h = 0; } else { b.c = [b.c[0] || '', '']; b.s = [!!b.s?.[0], false]; this.sel.h = 1; }
        this.save(); this.render(); break;
      }
      case 'half': this.sel.h = +v; this.draft = null; this.render(); break;
      case 'clear': { const b = c.sections[this.sel.si].bars[this.sel.bi]; this.snap(); b.c = []; b.v = []; b.s = []; b.g = []; b.p = []; this.sel.h = 0; this.save(); this.render(); break; }
      case 'copy-prev': { const p = this.neighbors(this.sel.si, this.sel.bi, this.sel.h).prev; if (p) this.setChord(p.name); break; }
      case 'tab': this.tab = v; this.draft = null; this.render(); break;
      case 'vof': { const b = c.sections[this.sel.si].bars[this.sel.bi], fr = v.split(',').map(Number); this.snap(); (b.g ||= [])[this.sel.h] = fr; if (b.v) b.v[this.sel.h] = null; this.save(); this.render(); this.hearSlot(this.sel.si, this.sel.bi, this.sel.h); break; }
      case 'pno': { const b = c.sections[this.sel.si].bars[this.sel.bi], ns = v.split(',').map(Number); this.snap(); (b.p ||= [])[this.sel.h] = ns; this.save(); this.render(); this.hearSlot(this.sel.si, this.sel.bi, this.sel.h); break; }
      case 'nk': {
        const b = c.sections[this.sel.si].bars[this.sel.bi], cur = b.c[this.sel.h] || '';
        const st = +t.dataset.s, f = +t.dataset.f, fr = this.shownFrets(cur, b).slice();
        fr[st] = f === 0 ? (fr[st] === 0 ? -1 : 0) : (fr[st] === f ? -1 : f);
        if (fr[st] >= 0) playChord('', this.drawInst(), 0, { frets: fr.map((x, i) => (i === st ? x : -1)), dur: 1.2 });
        this.applyShape('g', fr);
        break;
      }
      case 'nk-hear': { const b = c.sections[this.sel.si].bars[this.sel.bi]; playChord('', this.drawInst(), 0, { frets: this.shownFrets(b.c[this.sel.h] || '', b) }); break; }
      case 'dr-inst': c.drawInst = v; this.draft = null; this.savePref(); this.render(); break;
      case 'vo-hear': playChord('', this.drawInst(), 0, { frets: v.split(',').map(Number) }); break;
      case 'pk': {
        const b = c.sections[this.sel.si].bars[this.sel.bi], m = +t.dataset.m, ns = this.shownNotes(b.c[this.sel.h] || '', b).slice(), i = ns.indexOf(m);
        if (i >= 0) ns.splice(i, 1); else { ns.push(m); playChord('', 'piano', 0, { notes: [m], dur: 1.2 }); }
        this.applyShape('p', ns);
        break;
      }
      case 'pk-hear': { const b = c.sections[this.sel.si].bars[this.sel.bi]; playChord('', 'piano', 0, { notes: this.shownNotes(b.c[this.sel.h] || '', b) }); break; }
      case 'nk-clear': { const b = c.sections[this.sel.si].bars[this.sel.bi]; this.snap(); b.c[this.sel.h] = ''; if (b.g) b.g[this.sel.h] = null; if (b.p) b.p[this.sel.h] = null; if (!b.c.some(Boolean)) b.c = []; this.draft = null; this.save(); this.render(); break; }
      case 'vo': { const b = c.sections[this.sel.si].bars[this.sel.bi]; this.snap(); b.v = b.v || []; b.v[this.sel.h] = +v; this.save(); this.render(); playChord(b.c[this.sel.h], c.instrument, +v); break; }
      case 'vo-auto': { const b = c.sections[this.sel.si].bars[this.sel.bi]; this.snap(); if (b.v) b.v[this.sel.h] = null; if (b.g) b.g[this.sel.h] = null; if (b.p) b.p[this.sel.h] = null; this.changed({ snap: false }); break; }
      default:
    }
  }

  onChange(e) {
    const f = e.target.dataset.f, c = this.c;
    if (!f || !c) return;
    if (f === 'style') { c.style = e.target.value; if (!this._bpmTouched) c.bpm = STYLES[c.style].bpm; this.changed(); this.restartIfPlaying(); }
    else if (f === 'key') { const v = e.target.value; c.key = v ? { pc: parseInt(v, 10), minor: v.endsWith('m') } : null; this.changed(); }
    else if (f === 'bpm') { c.bpm = Math.max(40, Math.min(240, +e.target.value || 100)); this._bpmTouched = true; this.save(); this.el.querySelectorAll('[data-f="bpm"]').forEach((x) => { if (x !== e.target) x.value = c.bpm; }); this.restartIfPlaying(); }
    else if (f === 'zone') { c.zone = e.target.value || null; this.changed(); }
    else if (f === 'sound') { this._soundReady = false; c.sound = e.target.value; this.applySound(); this.save(); if (c.sound !== 'synth') { toast('Chargement du son…'); prepareSounds(c.instrument).then((ok) => { if (!ok) toast('Son réaliste indisponible (pas de connexion ?) : synthé utilisé'); else playChord('C', c.instrument); this.restartIfPlaying(); }); } else this.restartIfPlaying(); }
    else if (f === 'instsound') { const [ins, snd] = e.target.value.split('|'); this._soundReady = false; c.instrument = ins; c.sound = snd; this.applySound(); this.save(); this.render(); if (snd !== 'synth') prepareSounds(ins).then((ok) => { if (ok) playChord('C', ins); this.restartIfPlaying(); }); else this.restartIfPlaying(); }
    else if (f === 'rep') { const sct = c.sections[+e.target.dataset.si]; this.snap(); sct.repeat = +e.target.value; this.save(); this.render(); }
    else if (f === 'scope') { this.scopeSi = e.target.value === '' ? null : +e.target.value; this.render(); if (this.player.on) { this.player.stop(); this.play(null, 0); } }
    else if (f === 'midisound') { try { localStorage.setItem('mm-midi-sound', e.target.value); } catch { /* */ } allNotesOff(); const lt = this.liveTone(); if (lt) prepareLive(lt); }
    else if (f === 'vol') { setVolume(+e.target.value); try { localStorage.setItem('mm-compo-vol', e.target.value); } catch { /* */ } }
    else if (f === 'cols') { c.cols = +e.target.value; this.save(); this.render(); }
    else if (f === 'pattern' || f === 'drumStyle') { c[f] = e.target.value; this.save(); this.restartIfPlaying(); }
    else if (f === 'sec-pattern' || f === 'sec-drums') { const sct = c.sections[+e.target.dataset.si]; sct[f === 'sec-pattern' ? 'pattern' : 'drumStyle'] = e.target.value || undefined; this.save(); this.restartIfPlaying(); }
    else if (f === 'label') { const s = c.sections[+e.target.dataset.si]; s.label = e.target.value.trim() || s.label; this.save(); }
    else if (f === 'name') { c.name = e.target.value.trim() || c.name; this.save(); }
    else if (f === 'chord') this.commitInput(e.target);
    else if (f === 'cap-next' && this.cap) { this.cap.next = e.target.checked; try { localStorage.setItem('mm-compo-cap-next', e.target.checked ? '1' : '0'); } catch { /* */ } }
  }

  onInput(e) {
    if (e.target.dataset.f === 'vol') { setVolume(+e.target.value); return; }
    if (e.target.dataset.f === 'chord') e.target.classList.toggle('bad', !!e.target.value.trim() && !e.target.value.trim().split(/\s+/).every((x) => parseChord(x)));
  }

  commitInput(inp, adv = false) {
    const raw = inp.value.trim();
    if (!this.sel) return;
    const parts = raw ? raw.split(/\s+/) : [];
    if (parts.some((x) => !parseChord(x))) { toast('Accord non reconnu'); return; }
    const b = this.c.sections[this.sel.si].bars[this.sel.bi];
    if (parts.length >= 2) { this.snap(); b.c = parts.slice(0, 2); b.v = []; this.save(); if (adv) { this.sel.h = 1; this.advance(); } this.render(); playChord(parts[0], this.c.instrument); return; }
    if ((b.c[this.sel.h] || '') === (parts[0] || '')) { if (adv) { this.advance(); this.render(); } return; }
    this.setChord(parts[0] || '', { play: true });
    if (adv) { this.advance(); this.render(); }
  }

  onKey(e) {
    if (!this.c) return;
    const inInput = e.target.matches?.('input, select, textarea');
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); this.el.querySelector('[data-a="redo"]')?.click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); this.el.querySelector('[data-a="undo"]')?.click(); return; }
    if (e.target.classList?.contains('cp-in')) {
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this.commitInput(e.target, true); setTimeout(() => this.el.querySelector('.cp-in')?.focus(), 0); }
      if (e.key === 'Escape') { this.sel = null; this.render(); }
      return;
    }
    if (inInput) return;
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') { e.preventDefault(); this.copyRange(false); return; }
      if (k === 'x') { e.preventDefault(); this.copyRange(true); return; }
      if (k === 'v') { e.preventDefault(); this.paste(e.shiftKey); return; }
    }
    if (e.key === 'Escape' && this.range) { this.range = null; this.render(); return; }
    if (e.key === ' ') { e.preventDefault(); this.play(); }
    if (!this.sel) return;
    if (e.key === 'ArrowRight') { this.advance(); this.render(); }
    if (e.key === 'ArrowLeft') { const s = this.sel; if (s.h === 1) s.h = 0; else if (s.bi > 0) { s.bi--; s.h = 0; } else if (s.si > 0) { s.si--; s.bi = this.c.sections[s.si].bars.length - 1; s.h = 0; } this.render(); }
    if (e.key === 'Delete' || e.key === 'Backspace') this.el.querySelector(this.range ? '[data-a="clear-rng"]' : '[data-a="clear"]')?.click();
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) return;
  }

  async toSong() {
    const text = this.exportText().replace(/\[([^\]]+?) x\d+\]/g, '[$1]');
    const song = newSong({ title: this.c.name, artist: '', bpm: this.c.bpm, source: 'composition' });
    song.doc = parseSheet(text);
    const k = this.key();
    song.key = keyLabel(k);
    await db.putSong(song);
    toast('Morceau créé : ajoute ton enregistrement pour l’écouter avec la grille');
    this.app.go(`#/edit/${song.id}`);
  }
}
