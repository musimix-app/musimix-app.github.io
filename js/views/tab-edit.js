// MusiMix — écran « Modifier la tablature » : manche (ou pavé de batterie) au doigt, clavier sur PC.
// Le modèle est dans tab-edit.js, alphaTab dessine, tabs-player.js joue. Enregistrement automatique en Guitar Pro (.gp).

import { db } from '../db.js';
import { esc, icon, toast, dialog, openMenu, confirmBox } from '../ui.js';
import { explain } from '../audio-core.js';
import { loadAlphaTab } from '../score.js';
import { TabPlayer, scoreEvents } from '../tabs-player.js';
import { AT_BASE, getTab, putTab, readTab } from '../tabs.js';
import { TabDoc, EditError, KINDS, TUNINGS, DRUMS, DURS, blankScore, familyOf, toData } from '../tab-edit.js';

const PREFS = 'mmx-tabedit';
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch { return {}; } };
const setPref = (p) => { try { localStorage.setItem(PREFS, JSON.stringify({ ...prefs(), ...p })); } catch { /* */ } };
const DUR = { 1: 'Ronde', 2: 'Blanche', 4: 'Noire', 8: 'Croche', 16: 'Double croche', 32: 'Triple croche' };
const NOTE = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
const MARK = { 3: 1, 5: 1, 7: 1, 9: 1, 12: 2, 15: 1, 17: 1, 19: 1, 21: 1, 24: 2 };
const FX = [['tie', 'Liée', 'Tenir la note précédente (L)'], ['hammer', 'H/P', 'Hammer-on ou pull-off vers la note suivante (H)'], ['slide', 'Slide', 'Glissé vers la note suivante (S)'], ['bend', 'Bend', 'Tirer la corde (B)'], ['vib', 'Vibrato', 'Vibrato (V)'],
  ['palm', 'P.M.', 'Palm mute : étouffé avec la paume (P)'], ['dead', 'Étouffée', 'Note morte, en X (X)'], ['ring', 'Laisser sonner', 'Laisser résonner'], ['harm', 'Harm.', 'Harmonique naturelle'], ['ghost', 'Fantôme', 'Note fantôme, entre parenthèses'], ['accent', 'Accent', 'Note accentuée'], ['stac', 'Staccato', 'Note courte'], ['down', 'Médiator ↓', 'Coup de médiator vers le bas'], ['up', 'Médiator ↑', 'Coup de médiator vers le haut'], ['text', 'Texte', 'Texte ou accord au-dessus']];
const DRUM_FX = new Set(['ghost', 'accent', 'text']);

/** Petit dessin de note : pas de police de musique à charger. */
function glyph(d) {
  const open = d <= 2, flags = { 8: 1, 16: 2, 32: 3 }[d] || 0;
  return `<svg viewBox="0 0 20 30" aria-hidden="true"><ellipse cx="7.5" cy="24" rx="5" ry="3.6" transform="rotate(-20 7.5 24)" ${open ? 'fill="none" stroke="currentColor" stroke-width="2"' : 'fill="currentColor"'}/>${d > 1 ? '<path d="M12 22.5V4" stroke="currentColor" stroke-width="1.7"/>' : ''}${Array.from({ length: flags }, (_, k) => `<path d="M12 ${4 + k * 5}c1 4 6 4 5 9" fill="none" stroke="currentColor" stroke-width="1.8"/>`).join('')}</svg>`;
}

/** Boîte « Nouvelle tablature » ; retourne la fiche créée, ou null. */
export async function newTab() {
  const { done } = dialog(`<form class="dlg te-new"><h2>Nouvelle tablature</h2><label class="field">Titre<input name="t" required placeholder="Mon riff"></label><label class="field">Artiste<input name="a"></label>
    <label class="field">Instrument<select name="k">${KINDS.map((k) => `<option value="${k.id}">${esc(k.name)}</option>`).join('')}</select></label>
    <div class="te-two"><label class="field">Tempo<input name="b" type="number" min="30" max="300" value="100" required></label><label class="field">Mesure<select name="s">${['4/4', '3/4', '2/4', '6/8', '12/8', '5/4', '7/8'].map((s) => `<option>${s}</option>`).join('')}</select></label></div>
    <p class="note">Tu pourras ajouter d’autres pistes ensuite.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Créer</button></div></form>`, {
    onOpen: (d, close) => d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; close({ title: f.t.value.trim(), artist: f.a.value.trim(), kind: f.k.value, tempo: +f.b.value, sig: f.s.value.split('/').map(Number) }); }) });
  const r = await done;
  if (!r?.title) return null;
  const AT = await loadAlphaTab(), doc = new TabDoc(blankScore(AT, r.kind, { title: r.title, artist: r.artist, tempo: r.tempo, num: r.sig[0], den: r.sig[1] }));
  doc.insertBars(1, 3);
  const { uid } = await import('../db.js');
  const tab = { id: uid(), title: r.title, artist: r.artist, tracks: doc.d.tracks.map((t) => t.name), fmt: 'Guitar Pro', name: `${r.title.replace(/[\\/:*?"<>|]/g, ' ')}.gp`, addedAt: Date.now(), made: true };
  tab.blobId = await db.putBlob(new Blob([doc.file(AT)], { type: 'application/octet-stream' }));
  await putTab(tab);
  return tab;
}

export class TabEditView {
  constructor(app) { this.app = app; }

  async open(id) {
    const tab = this.tab = await getTab(id);
    if (!tab || tab.sharedFrom) { this.app.go('#/tabs' + (tab ? '/' + id : '')); return; }
    this.p = { dur: 8, dots: 0, layout: innerWidth < 700 ? 'tab' : 'both', scale: innerWidth < 700 ? 0.9 : 1.1, auto: false, ...prefs() };
    const el = this.el = document.createElement('section');
    el.className = 'view tabp te';
    el.innerHTML = `
      <header class="topbar">
        <button class="icon-btn" data-a="back" aria-label="Terminer">${icon('back')}</button>
        <div class="song-title"><b data-r="title">${esc(tab.title)}</b><span data-r="state">Ouverture…</span></div>
        <div class="spacer"></div>
        <button class="icon-btn" data-a="undo" aria-label="Annuler" title="Annuler (Ctrl+Z)" disabled>${icon('undo')}</button>
        <button class="icon-btn" data-a="redo" aria-label="Rétablir" title="Rétablir (Ctrl+Y)" disabled>${icon('redo')}</button>
        <span class="seg te-lay">${[['tab', 'Tab'], ['both', 'Les deux']].map(([k, l]) => `<button data-lay="${k}" class="${this.p.layout === k ? 'on' : ''}">${l}</button>`).join('')}</span>
        <span class="stepper te-zoom"><button data-a="z-" aria-label="Réduire">−</button><output data-r="zoom"></output><button data-a="z+" aria-label="Agrandir">+</button></span>
        <select class="sel-sm te-track" data-r="track" aria-label="Piste modifiée"></select>
        <button class="icon-btn" data-a="menu" aria-label="Pistes et réglages">${icon('more')}</button>
      </header>
      <div class="tabp-score score-host te-score"><p class="note" data-r="msg">Ouverture de la tablature…</p><div class="te-wrap"><div class="tabp-sheet"></div><div class="te-over" aria-hidden="true"></div></div></div>
      <div class="te-tools" hidden>
        <div class="te-row" data-r="durs"></div>
        <div class="te-row" data-r="fx"></div>
        <div class="te-pad"><button class="te-nav" data-a="left" aria-label="Temps précédent">${icon('chev', 'te-flip')}</button><div data-r="pad" class="te-surf"></div><button class="te-nav" data-a="right" aria-label="Temps suivant">${icon('chev')}</button></div>
      </div>`;
    this.app.mount(el);
    this.$ = (k) => el.querySelector(`[data-r="${k}"]`);
    el.addEventListener('click', (e) => this.onClick(e));
    this.$('track').addEventListener('change', (e) => { this.doc.cur.t = +e.target.value; this.doc.cur.i = 0; this.doc.clamp(); this.doc.cur.s = this.doc.tuning().length || 1; this.draw(true); });
    document.addEventListener('keydown', this._key = (e) => this.onKey(e));
    document.addEventListener('visibilitychange', this._vis = () => { if (document.hidden) this.save(); });
    try {
      const blob = await db.getBlob(tab.blobId);
      if (!blob) throw new Error('le fichier n’est pas encore arrivé sur cet appareil (synchro en cours ?)');
      const AT = this.AT = await loadAlphaTab(), score = await readTab(new Uint8Array(await blob.arrayBuffer()), tab.name, tab);
      if (this.closed) return;
      const d = toData(AT, score);
      Object.assign(d, { title: tab.title, artist: tab.artist || '', sounds: { ...(tab.sounds || {}) } });
      this.doc = new TabDoc(d); this.saved = this.doc.rev;
      const t = d.tracks.findIndex((_, k) => this.doc.canEdit(k)); this.doc.cur.t = Math.max(0, t); this.doc.clamp(); this.doc.cur.s = this.doc.tuning().length || 1;
      this.start(AT);
    } catch (err) { if (!this.closed) { this.$('msg').textContent = `Tablature impossible à ouvrir : ${explain(err)}`; this.$('state').textContent = ''; } }
  }

  start(AT) {
    const host = this.host = this.el.querySelector('.te-score');
    this.api = new AT.AlphaTabApi(this.el.querySelector('.tabp-sheet'), {
      core: { fontDirectory: AT_BASE + 'font/', scriptFile: AT_BASE + 'alphaTab.min.js', useWorkers: false, enableLazyLoading: false },
      display: { staveProfile: AT.StaveProfile[this.profile()], scale: this.p.scale, layoutMode: AT.LayoutMode.Page },
      notation: { rhythmMode: AT.TabRhythmMode.ShowWithBars },
      player: { playerMode: AT.PlayerMode.Disabled },
    });
    this.api.error.on((e) => { console.warn('[éditeur]', e); });
    this.api.postRenderFinished.on(() => { this.el.querySelector('.te-wrap').style.minHeight = ''; this.mark(this._follow); this._follow = false; });
    this.$('msg').hidden = true; this.el.querySelector('.te-tools').hidden = false; this.$('state').textContent = '';
    this.draw(true);
    this.makePlayer();
  }

  profile() { const d = this.doc; return d.isDrums() || !d.tuning().length ? 'Score' : this.p.layout === 'tab' ? 'Tab' : 'Default'; }

  // ───────────────────────── affichage
  /** Redessine la partition ; seulement à partir de la première mesure changée. */
  draw(full = false) {
    const d = this.doc, S = d.staff(), was = this._shown;
    let first = 0;
    if (!full && was && was.t === d.cur.t && was.tuning === S.stringtuning && was.bars.length === S.bars.length) { while (first < S.bars.length && was.bars[first] === S.bars[first] && was.mb[first] === d.d.masterbars[first]) first++; first = Math.max(0, first - 1); }
    this._shown = { t: d.cur.t, tuning: S.stringtuning, bars: S.bars, mb: d.d.masterbars };
    const prof = this.AT.StaveProfile[this.profile()], set = this.api.settings.display;
    if (set.staveProfile !== prof || set.scale !== this.p.scale) { set.staveProfile = prof; set.scale = this.p.scale; this.api.updateSettings(); first = 0; full = true; }
    const w = this.el.querySelector('.te-wrap'); w.style.minHeight = `${w.offsetHeight}px`; // pas de saut de page pendant le dessin
    this._follow = true;
    try { this.api.renderScore(d.score(this.AT, d.cur.t), [0], full || !first ? { reuseViewport: true } : { reuseViewport: true, firstChangedMasterBar: first }); } catch (e) { console.error(e); toast(explain(e), 5000); }
    this.tools();
  }

  /** Zones de la mesure b à l'écran : { tab, all } (portée et tablature d'une même mesure). */
  boxes(b) {
    const m = this.api.boundsLookup?.findMasterBarByIndex(b); if (!m) return null;
    return { all: m.visualBounds, real: m.realBounds, bars: m.bars, tab: m.bars[m.bars.length - 1] };
  }

  /** Curseur, sélection, mesures qui ne font pas le compte. */
  mark(follow = false) {
    const o = this.el.querySelector('.te-over'), d = this.doc, c = d.cur, out = [];
    const box = (x, y, w, h, k) => out.push(`<i class="${k}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px"></i>`);
    const B = this.boxes(c.b); this.curBox = null;
    if (this.sel) for (let b = this.sel.a; b <= this.sel.b; b++) { const q = this.boxes(b); if (q) box(q.all.x, q.all.y, q.all.w, q.all.h, 'te-sel'); }
    for (let b = 0; b < d.count; b++) if (d.isOff(b)) { const q = this.boxes(b); if (q) box(q.all.x, q.all.y + q.all.h + 2, q.all.w, 3, 'te-off'); }
    if (B) {
      const bt = B.tab.beats.find((x) => x.beat.index === c.i && x.beat.voice.index === 0) || B.tab.beats[c.i];
      if (bt) {
        const n = d.isDrums() ? 0 : d.tuning().length, v = B.tab.visualBounds, x = bt.onNotesX || bt.visualBounds.x + bt.visualBounds.w / 2, sc = this.p.scale;
        box(x - 11 * sc, B.all.y - 4, 22 * sc, B.all.h + 8, 'te-beat');
        if (n) { const y = v.y + (v.h * (n - c.s)) / Math.max(1, n - 1); box(x - 9 * sc, y - 8 * sc, 18 * sc, 16 * sc, 'te-cur'); }
        this.curBox = { x, y: B.all.y, h: B.all.h };
      }
    }
    o.innerHTML = out.join('');
    if (follow && this.curBox) {
      const h = this.host, y = this.curBox.y;
      if (y < h.scrollTop + 10) h.scrollTo({ top: y - 30 }); else if (y + this.curBox.h > h.scrollTop + h.clientHeight - 10) h.scrollTo({ top: Math.min(y - 30, y + this.curBox.h - h.clientHeight + 40) });
    }
  }

  tools() {
    const d = this.doc, x = d.beat(), rest = !x?.notes?.length, drums = d.isDrums(), ed = d.canEdit(), p = this.p, n = d.note() || (x?.notes || [])[0];
    const T = this.$('track');
    T.innerHTML = d.d.tracks.map((t, i) => `<option value="${i}"${i === d.cur.t ? ' selected' : ''}>${esc(t.name?.trim() || `Piste ${i + 1}`)}</option>`).join('');
    this.el.querySelector('[data-a="undo"]').disabled = !d.past.length; this.el.querySelector('[data-a="redo"]').disabled = !d.next.length;
    this.$('zoom').textContent = `${Math.round(p.scale * 100)} %`;
    const cd = x && !rest ? x.duration : p.dur, dots = x && !rest ? x.dots || 0 : p.dots, tup = x?.tupletnumerator > 0;
    const bt = (a, html, on, title, cls = '') => `<button type="button" class="te-b ${cls}${on ? ' on' : ''}" data-a="${a}" aria-pressed="${!!on}" title="${esc(title)}" aria-label="${esc(title)}">${html}</button>`;
    this.$('durs').innerHTML = `<button type="button" class="te-b te-play" data-a="play" aria-label="Écouter à partir d’ici" title="Écouter à partir d’ici (Espace)">${icon(this.pl?.playing ? 'pause' : 'play')}</button><span class="te-sep"></span>`
      + (ed ? DURS.map((k) => bt('d' + k, glyph(k), cd === k, DUR[k])).join('') + bt('dot', '<b class="te-dot">•</b>', dots > 0, 'Pointée : une fois et demie la durée (.)') + bt('tup', '3', tup, 'Triolet (T)') + bt('rest', 'Silence', false, 'Silence, et passer à la suite (R)', 'te-w') + bt('del', icon('trash'), false, 'Effacer la note (Suppr)')
        + `<span class="te-sep"></span>${bt('bars', `Mesure ${d.cur.b + 1}`, false, 'Ajouter, copier, coller, supprimer des mesures', 'te-w')}${this.sel ? bt('unsel', `${this.sel.b - this.sel.a + 1} sélectionnée${this.sel.b > this.sel.a ? 's' : ''} ✕`, true, 'Quitter la sélection', 'te-w') : ''}${bt('auto', 'Avance auto', p.auto, 'Passer au temps suivant après chaque note posée', 'te-w')}` : '');
    const F = { tie: 'istiedestination', hammer: 'ishammerpullorigin', slide: 'slideouttype', bend: 'bendtype', vib: 'vibrato', palm: 'ispalmmute', dead: 'isdead', ring: 'isletring', harm: 'harmonictype', ghost: 'isghost', accent: 'accentuated', stac: 'isstaccato' };
    this.$('fx').hidden = !ed;
    this.$('fx').innerHTML = FX.filter(([k]) => !drums || DRUM_FX.has(k)).map(([k, l, t]) => bt('x-' + k, l, k === 'up' ? x?.pickstroke === 1 : k === 'down' ? x?.pickstroke === 2 : k === 'text' ? !!x?.text : !rest && !!n?.[F[k]], t, 'te-w')).join('');
    const pad = this.$('pad'), key = `${d.cur.t}:${drums}:${d.tuning().join()}`;
    this.el.querySelector('.te-pad').classList.toggle('drums', drums);
    if (!ed) { pad.innerHTML = '<p class="note">Cette piste n’a qu’une portée (ni cordes ni batterie) : l’éditeur ne la modifie pas encore. Choisis une autre piste en haut.</p>'; this._pad = null; return; }
    if (this._pad !== key) { this._pad = key; pad.innerHTML = drums ? this.pads() : this.neck(); pad.scrollLeft = 0; }
    if (drums) { const on = new Set((x?.notes || []).map((q) => d.drumOf(q))); pad.querySelectorAll('[data-n]').forEach((b) => b.classList.toggle('on', on.has(+b.dataset.n))); } else {
      pad.querySelectorAll('.te-f.on').forEach((b) => b.classList.remove('on'));
      pad.querySelectorAll('.te-str').forEach((r) => r.classList.toggle('cur', +r.dataset.s === d.cur.s));
      for (const q of x?.notes || []) pad.querySelector(`[data-s="${q.string}"] [data-f="${q.fret}"]`)?.classList.add('on');
    }
  }

  neck() {
    const T = this.doc.tuning(), n = T.length, fr = [...Array(25).keys()];
    return `<div class="te-neck" style="--n:${n}"><div class="te-nums"><span></span>${fr.map((f) => `<span>${f}</span>`).join('')}</div>${T.map((m, k) => `<div class="te-str" data-s="${n - k}"><em>${NOTE[m % 12]}</em>${fr.map((f) => `<button type="button" class="te-f${f ? '' : ' open'}${MARK[f] === 1 && k === Math.floor((n - 1) / 2) ? ' m1' : ''}${MARK[f] === 2 && (k === 1 || k === n - 2) ? ' m1' : ''}" data-f="${f}" aria-label="Corde de ${NOTE[m % 12]}, case ${f}"><i>${f}</i></button>`).join('')}</div>`).join('')}</div>`;
  }

  pads() { return `<div class="te-drums">${DRUMS.map(([l, n]) => `<button type="button" class="te-d" data-n="${n}">${esc(l)}</button>`).join('')}</div>`; }

  // ───────────────────────── son
  async makePlayer() {
    this.pl?.destroy(); this.plRev = -1;
    const d = this.doc, sc = d.score(this.AT);
    const pl = this.pl = new TabPlayer(scoreEvents(this.AT, sc), sc, d.d.sounds || {}); this.plRev = d.rev; this.plTracks = d.d.tracks.length;
    pl.addEventListener('state', () => { if (this.pl === pl) { this.tools(); if (!pl.playing) this.mark(); } });
    pl.addEventListener('pos', () => this.onPos());
    // les sons de toutes les pistes, même encore vides : la première note posée doit sonner
    const { instrumentForProgram } = await import('../keys/sounds.js');
    pl.fetchSounds([...new Set([...pl.ids, ...d.d.tracks.map((_, i) => (pl.mix[i].pick || pl.fileSound(i) || instrumentForProgram(0)).split(':')[0])])]).catch(() => {});
  }

  /** Fait entendre le temps du curseur. */
  hear(only = null) {
    const d = this.doc, pl = this.pl, x = d.beat(); if (!pl || pl.playing || !x) return;
    pl.ctx.resume(); const T = d.tuning(), t = d.cur.t; if (!pl.mix[t]) return;
    for (const n of x.notes || []) {
      if (only !== null && (d.isDrums() ? d.drumOf(n) : n.string) !== only) continue;
      const drum = d.isDrums(), pitch = drum ? d.drumOf(n) : T[T.length - n.string] + n.fret + (d.staff().capo || 0);
      pl.note({ t: 0, d: 0.7, pitch, vel: 0.72, tr: t, prog: d.track().playbackinfo.program, drum, bends: [] }, pl.ctx.currentTime + 0.01, 10);
    }
  }

  async play() {
    const d = this.doc;
    if (this.pl?.playing) { this.pl.pause(); return; }
    if (!this.pl || this.plTracks !== d.d.tracks.length) await this.makePlayer();
    const pl = this.pl;
    if (this.plRev !== d.rev) { pl.data = scoreEvents(this.AT, d.score(this.AT)); this.plRev = d.rev; }
    const B = pl.data.bars, k = Math.max(0, B.findIndex((m) => m.index === (this.sel?.a ?? d.cur.b))), e = this.sel ? B.findIndex((m, j) => j >= k && m.index === this.sel.b) : -1;
    pl.loop = !!this.sel; pl.range = this.sel && e >= 0 ? { a: B[k].t, b: B[e].e } : null;
    if (pl.ids.some((id) => !id)) return;
    toast('Chargement des sons…', 8000);
    try { await pl.load(); } catch (err) { toast(explain(err), 5000); return; }
    document.querySelector('.toast')?.classList.remove('on');
    if (this.closed) return;
    pl.pos = B[k].t; pl.play();
  }

  onPos() {
    const pl = this.pl, now = performance.now(); if (!pl?.playing || now - (this._pt || 0) < 40) return; this._pt = now;
    const t = pl.position; let m = pl.data.bars[0]; for (const x of pl.data.bars) { if (x.t > t + 0.005) break; m = x; }
    const i = this.doc.beatAt(m.index, (t - m.t) / Math.max(0.01, m.e - m.t)), key = `${m.index}:${i}`;
    if (key === this._pk) return; this._pk = key;
    const save = { ...this.doc.cur }, s = this.sel; Object.assign(this.doc.cur, { b: m.index, i }); this.mark(true); this.doc.cur = save; this.sel = s;
  }

  // ───────────────────────── actions
  /** Exécute une modification, l'affiche, la fait entendre et prévoit l'enregistrement. */
  do(fn, { hear = false, next = false } = {}) {
    if (this.pl?.playing) this.pl.pause();
    const d = this.doc, rev = d.rev, tr = d.d.tracks.length;
    let r;
    try { r = fn(d); } catch (e) { if (e instanceof EditError) toast(e.message, 3500); else { console.error(e); toast(explain(e), 5000); } this.tools(); return false; }
    if (d.rev !== rev) {
      if (d.count <= (this.sel?.b ?? -1)) this.sel = null;
      if (hear !== false) this.hear(hear === true ? null : hear);
      if (next) { d.right(this.p.dur, this.p.dots); }
      this.draw(d.d.tracks.length !== tr); this.later();
      if (d.d.tracks.length !== tr) this.makePlayer();
    } else { this.tools(); this.mark(true); }
    return r;
  }

  later() {
    this.$('state').textContent = 'Modifié…'; clearTimeout(this._sv);
    this._sv = setTimeout(() => this.save(), Math.max(2500, (this.cost || 0) * 12)); // un gros fichier s'enregistre moins souvent
  }

  /** Enregistre en .gp, après avoir vérifié que le fichier se relit. */
  async save() {
    clearTimeout(this._sv);
    const d = this.doc; if (!d || this.saved === d.rev) return this._saving;
    if (this._saving) { await this._saving; if (this.saved === d.rev) return; }
    return this._saving = (async () => {
      const rev = d.rev, t0 = performance.now();
      try {
        const bytes = d.file(this.AT), chk = this.AT.importer.ScoreLoader.loadScoreFromBytes(bytes, new this.AT.Settings());
        if (chk.masterBars.length !== d.count || chk.tracks.length !== d.d.tracks.length) throw new Error('le fichier relu ne correspond pas');
        const tab = (await getTab(this.tab.id)); if (!tab) return; // supprimée ailleurs
        const old = tab.blobId, blobId = await db.putBlob(new Blob([bytes], { type: 'application/octet-stream' }));
        Object.assign(tab, { blobId, made: true, fmt: 'Guitar Pro', name: tab.name.replace(/\.[^.]+$/, '') + '.gp', title: d.d.title || tab.title, artist: d.d.artist || '', tracks: d.d.tracks.map((t, k) => t.name?.trim() || `Piste ${k + 1}`), sounds: d.d.sounds || {} });
        await putTab(tab); if (old !== blobId) await db.deleteBlob(old).catch(() => {});
        this.tab = tab; this.saved = rev; this.cost = performance.now() - t0;
        if (!this.closed && d.rev === rev) this.$('state').textContent = 'Enregistré';
      } catch (e) { console.error('[éditeur] enregistrement', e); if (!this.closed) this.$('state').textContent = 'Non enregistré'; toast(`Enregistrement impossible : ${explain(e)}`, 6000); } finally { this._saving = null; }
    })();
  }

  fret(s, f, key = false) {
    const had = this.doc.beat()?.notes.some((n) => n.string === s && n.fret === f);
    this.do((d) => d.putFret(s, f, this.p.dur, this.p.dots), { hear: had ? false : s, next: !had && this.p.auto && !key });
  }

  async onClick(e) {
    const f = e.target.closest('.te-f');
    if (f) { this.fret(+f.closest('[data-s]').dataset.s, +f.dataset.f); return; }
    const dr = e.target.closest('.te-d');
    if (dr) { const n = +dr.dataset.n, had = dr.classList.contains('on'); this.arts ||= blankScore(this.AT, 'drums').tracks[0].percussionarticulations; this.do((d) => d.toggleDrum(n, this.p.dur, this.p.dots, this.arts), { hear: had ? false : n, next: !had && this.p.auto }); return; }
    const l = e.target.closest('[data-lay]');
    if (l) { this.p.layout = l.dataset.lay; setPref({ layout: this.p.layout }); this.el.querySelectorAll('[data-lay]').forEach((b) => b.classList.toggle('on', b === l)); if (this.doc) this.draw(true); return; }
    const b = e.target.closest('[data-a]');
    if (b) { this.act(b.dataset.a, b); return; }
    if (this.doc && e.target.closest('.te-wrap')) this.tap(e);
  }

  /** Toucher la partition : place le curseur (temps et corde). */
  tap(e) {
    const r = this.el.querySelector('.te-over').getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, d = this.doc;
    let best = null;
    for (let b = 0; b < d.count; b++) {
      const q = this.boxes(b); if (!q) continue;
      const dx = Math.max(q.real.x - x, 0, x - q.real.x - q.real.w), dy = Math.max(q.all.y - 14 - y, 0, y - q.all.y - q.all.h - 14), k = dy * 4 + dx;
      if (!best || k < best.k) best = { k, b, q };
    }
    if (!best || best.k > 200) return;
    if (this.pick) { this.pickBar(best.b); return; }
    if (this.pl?.playing) this.pl.pause();
    let bi = 0, bd = Infinity;
    for (const bt of best.q.tab.beats) { if (bt.beat.voice.index) continue; const k = Math.abs((bt.onNotesX || bt.visualBounds.x) - x); if (k < bd) { bd = k; bi = bt.beat.index; } }
    const n = d.isDrums() ? 0 : d.tuning().length, v = best.q.tab.visualBounds;
    const s = n && y > v.y - 12 && y < v.y + v.h + 12 ? n - Math.max(0, Math.min(n - 1, Math.round(((y - v.y) / v.h) * (n - 1)))) : d.cur.s;
    d.go(best.b, bi, s); this.tools(); this.mark(); this.hear();
  }

  pickBar(b) {
    if (this.pick === 1) { this._from = b; this.pick = 2; this.sel = { a: b, b }; this.mark(); toast('Touche maintenant la dernière mesure', 8000); return; }
    this.pick = 0; this.sel = { a: Math.min(this._from, b), b: Math.max(this._from, b) }; this.doc.go(this.sel.a, 0); this.tools(); this.mark();
    toast('Sélection faite : bouton « Mesure » pour copier, répéter ou supprimer. La lecture tourne en boucle dessus.', 5000);
  }

  move(a) {
    const d = this.doc, c = d.cur, rev = d.rev, N = d.tuning().length || 1;
    if (this.pl?.playing) this.pl.pause();
    if (a === 'left') d.left(); if (a === 'right') d.right(this.p.dur, this.p.dots);
    if (a === 'up') c.s = Math.min(N, c.s + 1); if (a === 'down') c.s = Math.max(1, c.s - 1);
    if (a === 'home') d.go(0, 0); if (a === 'pgup') d.go(Math.max(0, c.b - 1), 0); if (a === 'pgdn') d.go(Math.min(d.count - 1, c.b + 1), 0);
    if (d.rev !== rev) { this.draw(); this.later(); } else { this.tools(); this.mark(true); }
  }

  async act(a, b) {
    if (a === 'back') { await this.leave(); this.app.go('#/tabs/' + this.tab.id); return; }
    const d = this.doc, p = this.p; if (!d) return;
    if (a === 'undo' || a === 'redo') { const n = d.d.tracks.length; if (this.pl?.playing) this.pl.pause(); if (d[a]()) { if (this.sel && this.sel.b >= d.count) this.sel = null; this.draw(n !== d.d.tracks.length); this.later(); if (n !== d.d.tracks.length) this.makePlayer(); } return; }
    if (a === 'play') { this.play(); return; }
    if (['left', 'right', 'up', 'down'].includes(a)) { this.move(a); return; }
    if (/^d\d/.test(a)) { const v = +a.slice(1); p.dur = v; p.dots = 0; setPref({ dur: v, dots: 0 }); if (d.beat().tupletnumerator > 0) { this.tools(); return; } this.do((x) => (x.beat().notes.length ? x.setDuration(v, 0) : false)); return; }
    if (a === 'dot') { const x = d.beat(), has = x.notes.length > 0, on = has ? !x.dots : !p.dots; p.dots = on ? 1 : 0; setPref({ dots: p.dots }); this.do((q) => (has ? q.setDuration(x.duration, p.dots) : false)); return; }
    if (a === 'tup') { this.do((q) => { if (!q.beat().notes.length && !(q.beat().tupletnumerator > 0)) q.toRest(p.dur, 0); return q.tuplet(); }); return; }
    if (a === 'rest') { this.do((q) => { q.toRest(p.dur, p.dots); q.right(p.dur, p.dots); }); return; }
    if (a === 'del') { this.do((q) => q.erase()); return; }
    if (a === 'auto') { p.auto = !p.auto; setPref({ auto: p.auto }); this.tools(); return; }
    if (a === 'unsel') { this.sel = null; this.pick = 0; this.tools(); this.mark(); return; }
    if (a === 'z-' || a === 'z+') { p.scale = Math.max(0.6, Math.min(2, Math.round((p.scale + (a === 'z+' ? 0.1 : -0.1)) * 10) / 10)); setPref({ scale: p.scale }); this.draw(true); return; }
    if (a === 'x-bend') { this.bendMenu(b); return; }
    if (a === 'x-text') { this.ask('Texte ou accord', 'Au-dessus de la note', d.beat().text || '', { max: 60, empty: true }).then((s) => { if (s !== null) this.do((q) => q.text(s)); }); return; }
    if (a.startsWith('x-')) { this.do((q) => q.effect(a.slice(2), null, p.dur, p.dots), { hear: a === 'x-tie' ? false : true }); return; }
    if (a === 'bars') { this.barMenu(b); return; }
    if (a === 'menu') this.mainMenu(b);
  }

  bendMenu(b) {
    if (!this.doc.beat().notes.length) { toast('Pose d’abord une note'); return; }
    const it = (k, label) => ({ label, action: () => this.do((q) => q.effect('bend', k), { hear: false }) });
    openMenu(b || this.el.querySelector('[data-a="x-bend"]'), [{ head: 'Bend' }, it('half', 'Un demi-ton'), it('full', 'Un ton'), it('onehalf', 'Un ton et demi'), it('two', 'Deux tons'), it('release', 'Un ton, puis relâché'), '-', it('', 'Sans bend')]);
  }

  barMenu(btn) {
    const d = this.doc, a = this.sel?.a ?? d.cur.b, z = this.sel?.b ?? d.cur.b, one = a === z, w = one ? `la mesure ${a + 1}` : `les mesures ${a + 1} à ${z + 1}`, m = d.d.masterbars[a];
    const rep = d.d.masterbars.slice(a, z + 1).some((x) => x.isrepeatstart || x.repeatcount > 1);
    openMenu(btn, [
      { head: one ? `Mesure ${a + 1}` : `Mesures ${a + 1} à ${z + 1}` },
      { icon: 'plus', label: 'Ajouter une mesure après', action: () => { this.do((q) => { q.insertBars(z + 1, 1); q.go(z + 1, 0); }); } },
      { icon: 'plus', label: 'Ajouter une mesure avant', action: () => { this.do((q) => { q.insertBars(a, 1); q.go(a, 0); }); } },
      { icon: 'grid', label: this.sel ? 'Changer la sélection' : 'Sélectionner plusieurs mesures', action: () => { this.pick = 1; toast('Touche la première mesure', 8000); } },
      '-',
      { icon: 'layers', label: `Copier ${w} (cette piste)`, action: () => { this.clip = d.copyBars(a, z); toast(one ? 'Mesure copiée' : `${z - a + 1} mesures copiées`); } },
      this.clip && { icon: 'download', label: `Coller ici (${this.clip.bars.length} mesure${this.clip.bars.length > 1 ? 's' : ''}, remplace)`, action: () => this.do((q) => q.paste(this.clip)) },
      { icon: 'loop', label: `Répéter ${w} juste après (toutes les pistes)`, action: () => { this.do((q) => q.duplicate(a, z)); this.sel = null; this.tools(); this.mark(); } },
      '-',
      { icon: 'metro', label: `Tempo à partir d’ici (${d.tempoAt(a)})…`, action: async () => { const v = await this.ask('Tempo', 'Noires par minute', d.tempoAt(a), { num: [20, 400] }); if (v) this.do((q) => q.tempo(a, +v)); } },
      { icon: 'list', label: `Signature (${m.timesignaturenumerator}/${m.timesignaturedenominator})…`, action: () => this.sigMenu(btn, a) },
      { icon: 'edit', label: 'Nom de partie (Couplet, Refrain…)', action: async () => { const s = await this.ask('Nom de partie', `Au début de la mesure ${a + 1}`, m.section?.text || '', { max: 40, empty: true }); if (s !== null) this.do((q) => q.section(a, s)); } },
      { icon: 'loop', label: rep ? 'Enlever les barres de reprise' : `Barres de reprise autour de ${w}`, action: () => this.do((q) => q.repeat(a, z, rep ? 0 : 2)) },
      '-',
      { icon: 'close', label: `Vider ${w} (cette piste)`, action: () => this.do((q) => q.clearBars(a, z)) },
      { icon: 'trash', danger: true, label: `Supprimer ${w} (toutes les pistes)`, action: () => { if (this.do((q) => q.deleteBars(a, z))) { this.sel = null; this.tools(); this.mark(); } } },
    ]);
  }

  sigMenu(btn, a) {
    openMenu(btn, [{ head: 'Signature', note: 'Jusqu’au prochain changement. Une mesure plus courte coupe ce qui dépasse.' }, ...['4/4', '3/4', '2/4', '6/8', '12/8', '5/4', '7/8', '9/8', '6/4'].map((s) => ({ label: s, action: () => { const [n, k] = s.split('/').map(Number); this.do((q) => q.signature(a, n, k)); } }))]);
  }

  mainMenu(btn) {
    const d = this.doc, t = d.cur.t, name = d.track().name?.trim() || `Piste ${t + 1}`;
    openMenu(btn, [
      { icon: 'plus', label: 'Ajouter une piste…', action: () => openMenu(btn, [{ head: 'Nouvelle piste' }, ...KINDS.map((k) => ({ label: k.name, action: () => this.do((q) => q.addTrack(this.AT, k.id, this.freeName(k.name))) }))]) },
      { head: name },
      { icon: 'edit', label: 'Renommer la piste…', action: async () => { const s = await this.ask('Nom de la piste', '', name, { max: 40 }); if (s) this.do((q) => q.renameTrack(t, s)); } },
      !d.isDrums() && d.canEdit() && { icon: 'tuner', label: 'Accordage et capo…', action: () => this.tuningDialog(t) },
      { icon: 'trash', danger: true, label: 'Supprimer la piste', action: async () => { if (d.d.tracks.length < 2) { toast('Il faut garder au moins une piste'); return; } if (await confirmBox('Supprimer cette piste ?', `« ${name} » et toutes ses notes. Le bouton Annuler la remet.`, { ok: 'Supprimer', danger: true })) this.do((q) => q.deleteTrack(t)); } },
      '-',
      { icon: 'edit', label: 'Titre et artiste…', action: async () => {
        const { done } = dialog(`<form class="dlg"><h2>Titre et artiste</h2><label class="field">Titre<input name="t" value="${esc(d.d.title)}" required></label><label class="field">Artiste<input name="a" value="${esc(d.d.artist)}"></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Enregistrer</button></div></form>`, { onOpen: (x, close) => x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ title: e.target.t.value.trim(), artist: e.target.a.value.trim() }); }) });
        const r = await done; if (r?.title) { this.do((q) => q.edit(() => { Object.assign(q.d, r); })); this.$('title').textContent = r.title; this.draw(true); }
      } },
      innerWidth <= 960 && { icon: 'textsize', label: this.p.layout === 'tab' ? 'Afficher aussi la portée' : 'Tablature seule', action: () => this.el.querySelector(`[data-lay="${this.p.layout === 'tab' ? 'both' : 'tab'}"]`).click() },
      { icon: 'info', label: 'Raccourcis du clavier', action: () => dialog(`<div class="dlg"><h2>Raccourcis du clavier</h2><ul class="te-keys">${[['Flèches', 'temps et corde'], ['0 à 9', 'case (1 puis 2 = case 12)'], ['+ et −', 'plus court, plus long'], ['.', 'pointée'], ['T', 'triolet'], ['R', 'silence'], ['Suppr', 'effacer la note'], ['L H S B V P X', 'liée, hammer, slide, bend, vibrato, palm mute, étouffée'], ['Espace', 'écouter ou arrêter'], ['Ctrl+Z, Ctrl+Y', 'annuler, rétablir'], ['Ctrl+C, Ctrl+V', 'copier, coller la mesure'], ['Page ↑ ↓', 'mesure précédente, suivante']].map(([k, v]) => `<li><kbd>${k}</kbd> ${v}</li>`).join('')}</ul><div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`) },
    ]);
  }

  freeName(n) { const L = this.doc.d.tracks.map((t) => t.name); if (!L.includes(n)) return n; let k = 2; while (L.includes(`${n} ${k}`)) k++; return `${n} ${k}`; }

  async tuningDialog(t) {
    const d = this.doc, T = d.tuning(t), L = TUNINGS[familyOf(T)], cur = L.findIndex((x) => x[1].join() === T.join());
    const { done } = dialog(`<form class="dlg"><h2>Accordage et capo</h2><label class="field">Accordage<select name="k">${cur < 0 ? '<option value="-1" selected>Celui du fichier</option>' : ''}${L.map((x, i) => `<option value="${i}"${i === cur ? ' selected' : ''}>${esc(x[0])}</option>`).join('')}</select></label><label class="field">Capo (case, 0 = sans)<input name="c" type="number" min="0" max="12" value="${d.staff(t).capo || 0}"></label><p class="note">Les numéros de case ne changent pas : c’est la hauteur des notes qui change.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, { onOpen: (x, close) => x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ k: +e.target.k.value, c: Math.max(0, Math.min(12, +e.target.c.value || 0)) }); }) });
    const r = await done; if (r) this.do((q) => q.setTuning(t, r.k < 0 ? T : L[r.k][1], r.c));
  }

  /** Petite question ; null si annulé. */
  async ask(title, label, val, { num = null, max = 80, empty = false } = {}) {
    const { done } = dialog(`<form class="dlg"><h2>${esc(title)}</h2><label class="field">${esc(label || title)}<input name="v" value="${esc(val)}" ${num ? `type="number" min="${num[0]}" max="${num[1]}" step="any"` : `maxlength="${max}"`} ${empty ? '' : 'required'}></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Valider</button></div></form>`, {
      onOpen: (x, close) => { x.querySelector('input').select(); x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ v: e.target.v.value.trim() }); }); } });
    const r = await done; return r ? r.v : null;
  }

  onKey(e) {
    if (!this.doc || e.target.closest('input, select, textarea') || document.querySelector('dialog[open], .menu')) return;
    const k = e.key, l = k.toLowerCase(), d = this.doc, ctrl = e.ctrlKey || e.metaKey; let a = null;
    if (ctrl) {
      if (l === 'z') a = e.shiftKey ? 'redo' : 'undo'; else if (l === 'y') a = 'redo';
      else if (l === 'c') { e.preventDefault(); this.clip = d.copyBars(this.sel?.a ?? d.cur.b, this.sel?.b ?? d.cur.b); toast('Copié'); return; } else if (l === 'v') { e.preventDefault(); if (this.clip) this.do((q) => q.paste(this.clip)); return; } else return;
    } else if (e.altKey) return;
    else if (/^\d$/.test(k) || /^(Digit|Numpad)\d$/.test(e.code)) { // rangée du haut d'un clavier français comprise
      const n = /^\d$/.test(k) ? +k : +e.code.slice(-1);
      if (!d.canEdit() || d.isDrums()) return;
      e.preventDefault(); const now = performance.now(), L = this._dig, f = L && now - L.t < 800 && L.rev === d.rev && L.n * 10 + n <= 29 && L.n > 0 ? L.n * 10 + n : n;
      if (f !== n) { d.undo(); this.do((q) => q.putFret(q.cur.s, f, this.p.dur, this.p.dots, false), { hear: d.cur.s }); this._dig = null; } else { this.do((q) => q.putFret(q.cur.s, n, this.p.dur, this.p.dots, false), { hear: d.cur.s }); this._dig = { n, t: now, rev: d.rev }; }
      return;
    } else {
      const M = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', PageUp: 'pgup', PageDown: 'pgdn' }[k];
      if (M) { e.preventDefault(); this.move(M); return; }
      if ((k === '+' || k === '-' || k === '=') && d.canEdit()) { e.preventDefault(); const c = d.beat().notes.length ? d.beat().duration : this.p.dur, i = DURS.indexOf(c), v = DURS[Math.max(0, Math.min(DURS.length - 1, (i < 0 ? 2 : i) + (k === '-' ? -1 : 1)))]; this.act('d' + v); return; }
      a = { ' ': 'play', '.': 'dot', ';': 'dot', t: 'tup', r: 'rest', Delete: 'del', Backspace: 'del', l: 'x-tie', h: 'x-hammer', s: 'x-slide', b: 'x-bend', v: 'x-vib', p: 'x-palm', x: 'x-dead', Escape: 'unsel' }[k.length === 1 ? l : k];
      if (a && a !== 'play' && a !== 'unsel' && !d.canEdit()) return;
      if (a?.startsWith('x-') && d.isDrums()) return;
    }
    if (a) { e.preventDefault(); this.act(a); }
  }

  async leave() { this.pl?.pause(); await this.save(); }

  close() {
    this.closed = true; this.save(); clearTimeout(this._sv);
    document.removeEventListener('keydown', this._key); document.removeEventListener('visibilitychange', this._vis);
    this.pl?.destroy(); this.pl = null;
    try { this.api?.destroy(); } catch { /* */ }
    this.el?.remove();
  }
}
