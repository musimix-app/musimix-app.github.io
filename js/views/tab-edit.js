// MusiMix — éditeur de tablatures, façon Guitar Pro : partition en haut, palettes et instrument à toucher en bas
// (manche, clavier de piano ou fûts), clavier d'ordinateur et clavier MIDI. Le modèle est dans tab-edit.js,
// alphaTab dessine, tabs-player.js joue. Enregistrement automatique en Guitar Pro (.gp).

import { db } from '../db.js';
import { esc, icon, toast, dialog, openMenu, confirmBox } from '../ui.js';
import { explain } from '../audio-core.js';
import { loadAlphaTab } from '../score.js';
import { TabPlayer, scoreEvents, soundChoices, satOf, satSlider, withSat } from '../tabs-player.js';
import { AT_BASE, getTab, putTab, readTab } from '../tabs.js';
import { INSTRUMENTS, instrumentForProgram } from '../keys/sounds.js';
import { TabDoc, EditError, KINDS, TUNINGS, DRUMS, DURS, TUPLETS, SCALES, blankScore, familyOf, toData } from '../tab-edit.js';

const PREFS = 'mmx-tabedit';
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch { return {}; } };
const setPref = (p) => { try { localStorage.setItem(PREFS, JSON.stringify({ ...prefs(), ...p })); } catch { /* */ } };
const DUR = { 1: 'Ronde', 2: 'Blanche', 4: 'Noire', 8: 'Croche', 16: 'Double croche', 32: 'Triple croche', 64: 'Quadruple croche' };
const NOTE = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
const MARK = { 3: 1, 5: 1, 7: 1, 9: 1, 12: 2, 15: 1, 17: 1, 19: 1, 21: 1, 24: 2 };
const DYN = [['ppp', 0], ['pp', 1], ['p', 2], ['mp', 3], ['mf', 4], ['f', 5], ['ff', 6], ['fff', 7]];
const KEYS = [[0, 'Do majeur, La mineur'], [1, 'Sol majeur, Mi mineur (1 ♯)'], [2, 'Ré majeur, Si mineur (2 ♯)'], [3, 'La majeur, Fa♯ mineur (3 ♯)'], [4, 'Mi majeur, Do♯ mineur (4 ♯)'], [5, 'Si majeur, Sol♯ mineur (5 ♯)'], [6, 'Fa♯ majeur, Ré♯ mineur (6 ♯)'], [-1, 'Fa majeur, Ré mineur (1 ♭)'], [-2, 'Si♭ majeur, Sol mineur (2 ♭)'], [-3, 'Mi♭ majeur, Do mineur (3 ♭)'], [-4, 'La♭ majeur, Fa mineur (4 ♭)'], [-5, 'Ré♭ majeur, Si♭ mineur (5 ♭)'], [-6, 'Sol♭ majeur, Mi♭ mineur (6 ♭)']];
const JUMPS = [[1, 'Segno'], [3, 'Coda'], [0, 'Fine'], [17, 'Da Coda (vers la coda)'], [5, 'D.C. (au début)'], [8, 'D.C. al Fine'], [6, 'D.C. al Coda'], [9, 'D.S. (au segno)'], [12, 'D.S. al Fine'], [10, 'D.S. al Coda']];
const SWING = [[0, 'Normal'], [2, 'Croches ternaires (swing)'], [1, 'Doubles croches ternaires'], [4, 'Croches pointées'], [3, 'Doubles croches pointées'], [6, 'Croches écossaises'], [5, 'Doubles croches écossaises']];
const AMOUNT = [[1, '¼ de ton'], [2, '½ ton'], [3, '¾ de ton'], [4, '1 ton'], [6, '1 ton ½'], [8, '2 tons'], [10, '2 tons ½'], [12, '3 tons'], [16, '4 tons'], [24, '6 tons (une octave)']];
const CURVES = {
  bend: [[2, 'Bend', (a) => [[0, 0], [60, a]]], [4, 'Bend et retour', (a) => [[0, 0], [30, a], [30, a], [60, 0]]], [6, 'Prébend (corde déjà tirée)', (a) => [[0, a], [60, a]]], [7, 'Prébend puis bend', (a) => [[0, a / 2], [60, a]]], [8, 'Prébend et retour', (a) => [[0, a], [60, 0]]]],
  whammy: [[2, 'Plongeon (dive)', (a) => [[0, 0], [60, a]]], [3, 'Aller-retour (dip)', (a) => [[0, 0], [30, a], [60, 0]]], [5, 'Barre déjà enfoncée', (a) => [[0, a], [60, a]]], [6, 'Retour au son normal', (a) => [[0, a], [60, 0]]]],
};
/** Palettes : [action, libellé, aide, types de piste (s cordes, n portée, d batterie)]. « ▾ » : ouvre un choix. */
const PAL = {
  fx: ['Effets', [['x-tie', 'Liée', 'Tenir la note précédente (L)', 'sn'], ['x-hammer', 'H/P', 'Hammer-on ou pull-off vers la note suivante (H)', 's'], ['slides', 'Slide ▾', 'Glissés (S)', 's'], ['bend', 'Bend…', 'Tirer la corde (B)', 's'], ['x-vib', 'Vibrato', 'Vibrato (V)', 'sn'], ['x-vibw', 'Vibrato large', 'Grand vibrato', 's'],
    ['x-palm', 'P.M.', 'Palm mute : étouffé avec la paume (P)', 's'], ['x-dead', 'Étouffée', 'Note morte, en X (X)', 's'], ['x-ring', 'Laisser sonner', 'Let ring', 'sn'], ['harms', 'Harmonique ▾', 'Naturelle, artificielle, pincée, tapée', 's'], ['grace', 'Ornement', 'Petite note avant celle-ci (G)', 'snd'], ['trills', 'Trille ▾', 'Alterner vite avec une note voisine', 'sn'], ['trems', 'Trémolo ▾', 'Répéter très vite la note (tremolo picking, roulement)', 'snd'], ['whammy', 'Vibrato mécanique…', 'Barre de vibrato (whammy)', 's'],
    ['x-tap', 'Tapping', 'Tapping main droite', 's'], ['x-ltap', 'Tapping gauche', 'Tapping main gauche', 's'], ['x-slap', 'Slap', 'Slap (basse)', 's'], ['x-pop', 'Pop', 'Pop (basse)', 's'], ['x-ghost', 'Fantôme', 'Note fantôme, entre parenthèses', 'sd'], ['turns', 'Agréments ▾', 'Mordant, gruppetto', 'n']]],
  play: ['Jeu', [['dyns', '', 'Nuance : du plus doux (ppp) au plus fort (fff)', 'snd'], ['x-cresc', 'Crescendo', 'De plus en plus fort (sélectionne le passage)', 'snd'], ['x-decresc', 'Decrescendo', 'De moins en moins fort', 'snd'], ['x-accent', 'Accent >', 'Accentuée', 'snd'], ['x-heavy', 'Accent fort ^', 'Très accentuée', 'snd'], ['x-stac', 'Staccato', 'Note courte', 'sn'], ['x-tenuto', 'Tenuto', 'Note bien tenue', 'sn'], ['x-down', 'Médiator ↓', 'Coup vers le bas', 's'], ['x-up', 'Médiator ↑', 'Coup vers le haut', 's'], ['brushes', 'Balayage ▾', 'Accord balayé ou arpégé', 'sn'], ['barres', 'Barré ▾', 'Barré ou demi-barré, trouvé tout seul ou choisi', 's'], ['fingers', 'Doigté ▾', 'Doigt main gauche ou droite', 'sn'], ['ferm', 'Point d’orgue', 'Note tenue librement', 'snd'], ['octs', '8va ▾', 'Écrire une octave plus haut ou plus bas', 'sn'], ['fades', 'Fondu ▾', 'Volume : entrée, sortie, swell', 's'], ['wahs', 'Wah ▾', 'Pédale wah ouverte ou fermée', 's'], ['x-golpe', 'Golpe', 'Frapper la caisse (flamenco)', 's'], ['x-deadslap', 'Frappe étouffée', 'Toutes les cordes étouffées', 's']]],
  bar: ['Mesure', [['bar+', '+ Mesure', 'Ajouter une mesure après', 'snd'], ['barm', '', 'Copier, répéter, vider, supprimer…', 'snd'], ['sigs', '', 'Signature', 'snd'], ['tempo', '', 'Tempo à partir d’ici', 'snd'], ['ramp', 'Tempo progressif…', 'Accélérer ou ralentir sur les mesures sélectionnées', 'snd'], ['keys', 'Armure ▾', 'Tonalité écrite à la clé', 'sn'], ['clefs', 'Clé ▾', 'Clé de cette portée', 'n'], ['reps', 'Reprise ▾', 'Barres de reprise', 'snd'], ['alts', 'Fins 1, 2 ▾', 'Fins différentes selon le passage', 'snd'], ['part', 'Partie…', 'Nom : Couplet, Refrain, Solo…', 'snd'], ['swings', 'Swing ▾', 'Croches ternaires, pointées…', 'snd'], ['jumps', 'Sauts ▾', 'Coda, segno, D.C., Fine', 'snd'], ['dbl', 'Double barre', 'Double barre à la fin de la mesure', 'snd'], ['pick', 'Levée', 'Mesure incomplète du début', 'snd'], ['free', 'Temps libre', 'Mesure sans pulsation', 'snd'], ['brk', 'Aller à la ligne', 'Passer à la ligne après cette mesure (ou recoller les deux lignes)', 'snd'], ['rows', 'Mise en page ▾', 'Nombre de mesures par ligne', 'snd'], ['wids', 'Largeurs ▾', 'Largeur de chaque mesure, à la main ou automatique', 'snd'], ['fix', 'Vérifier', 'Compléter les mesures qui ne font pas le compte', 'snd']]],
  edit: ['Édition', [['pickb', 'Sélection', 'Toucher la première puis la dernière note (ou glisser à la souris)', 'snd'], ['copy', 'Copier', 'Copier la sélection ou le temps (Ctrl+C)', 'snd'], ['cutb', 'Couper', 'Couper (Ctrl+X)', 'snd'], ['paste', 'Coller', 'Coller ici, même sur un autre instrument (Ctrl+V)', 'snd'], ['ins', 'Insérer', 'Insérer un silence, la suite se décale (Inser)', 'snd'], ['rem', 'Retirer', 'Retirer le temps, la suite avance (Ctrl+Suppr)', 'snd'], ['ext', 'Prolonger la note', 'La note remplit les silences qui la suivent', 'snd'], ['t+1', '+ ½ ton', 'Monter d’un demi-ton (Maj+↑)', 'sn'], ['t-1', '− ½ ton', 'Baisser d’un demi-ton (Maj+↓)', 'sn'], ['t+12', '+ octave', 'Monter d’une octave', 'sn'], ['t-12', '− octave', 'Baisser d’une octave', 'sn'], ['s+', 'Corde ↑', 'Même note, corde plus aiguë (Alt+↑)', 's'], ['s-', 'Corde ↓', 'Même note, corde plus grave (Alt+↓)', 's'], ['chord', 'Accord…', 'Nom et diagramme d’accord (A)', 'sn'], ['words', 'Paroles…', 'Une syllabe par note', 'snd'], ['scale', 'Gamme…', 'Afficher une gamme sur le manche, ou trouver celle du passage', 'sn'], ['x-text', 'Texte…', 'Texte au-dessus de la note', 'snd']]],
  track: ['Piste', [['tr+', '+ Piste ▾', 'Ajouter un instrument', 'snd'], ['mixer', 'Mixage…', 'Son, volume, panoramique, couper, seul', 'snd'], ['rew', 'Réécrire pour ▾', 'Copier cette piste pour un autre instrument (guitare → piano…)', 'sn'], ['tuning', 'Accordage…', 'Accordage et capo', 's'], ['trname', 'Renommer…', 'Nom de la piste', 'snd'], ['trcopy', 'Dupliquer', 'Copier la piste entière', 'snd'], ['trup', 'Monter', 'Déplacer la piste vers le haut', 'snd'], ['trdown', 'Descendre', 'Déplacer la piste vers le bas', 'snd'], ['trdel', 'Supprimer', 'Supprimer la piste', 'snd'], ['allt', 'Toutes les pistes', 'Afficher la partition complète', 'snd'], ['over', 'Vue d’ensemble', 'Toutes les mesures de toutes les pistes en miniature', 'snd']]],
  hear: ['Lecture', [['speeds', '', 'Vitesse d’écoute', 'snd'], ['metro', 'Métronome', 'Clic pendant l’écoute (M)', 'snd'], ['count', 'Décompte', 'Une mesure de clics avant de partir', 'snd'], ['loop', 'Boucle', 'Répéter la sélection, ou tout le morceau', 'snd'], ['midi', 'Clavier MIDI ▾', 'Écrire en jouant sur un piano ou une batterie branchés', 'snd'], ['exps', 'Exporter ▾', 'Guitar Pro, MIDI ou audio', 'snd']]],
};

/** Petit dessin de note : pas de police de musique à charger. */
function glyph(d) {
  const open = d <= 2, flags = { 8: 1, 16: 2, 32: 3, 64: 4 }[d] || 0;
  return `<svg viewBox="0 0 20 30" aria-hidden="true"><ellipse cx="7.5" cy="24" rx="5" ry="3.6" transform="rotate(-20 7.5 24)" ${open ? 'fill="none" stroke="currentColor" stroke-width="2"' : 'fill="currentColor"'}/>${d > 1 ? '<path d="M12 22.5V4" stroke="currentColor" stroke-width="1.7"/>' : ''}${Array.from({ length: flags }, (_, k) => `<path d="M12 ${4 + k * 4.2}c1 4 6 4 5 8" fill="none" stroke="currentColor" stroke-width="1.8"/>`).join('')}</svg>`;
}

/** Instruments proposés d'abord. */
const FIRST = ['steel', 'piano', 'bass', 'drums', 'voice', 'dist'];

/** Boîte « Nouvelle tablature » ; retourne la fiche créée, ou null. */
export async function newTab() {
  const { done } = dialog(`<form class="dlg te-new"><h2>Nouvelle tablature</h2><label class="field">Titre<input type="text" name="t" required placeholder="Mon riff"></label><label class="field">Artiste<input type="text" name="a"></label>
    <div class="field"><span>Instrument</span><div class="te-kinds" role="radiogroup" aria-label="Instrument">${[...FIRST.map((id) => KINDS.find((k) => k.id === id)), ...KINDS.filter((k) => !FIRST.includes(k.id))].map((k, i) => `<label${i >= FIRST.length ? ' class="more"' : ''}><input type="radio" name="k" value="${k.id}"${i ? '' : ' checked'}><span>${esc(k.name)}</span></label>`).join('')}<button type="button" class="btn small ghost" data-more>Autres instruments…</button></div></div>
    <div class="te-two"><label class="field">Tempo<input name="b" type="number" min="30" max="300" value="100" required></label><label class="field">Mesure<select name="s">${['4/4', '3/4', '2/4', '6/8', '12/8', '5/4', '7/8'].map((s) => `<option>${s}</option>`).join('')}</select></label></div>
    <p class="note">Tu pourras ajouter d’autres pistes ensuite.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Créer</button></div></form>`, {
    onOpen: (d, close) => { d.querySelector('[data-more]').addEventListener('click', (e) => { e.target.parentElement.classList.add('all'); e.target.remove(); }); d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; close({ title: f.t.value.trim(), artist: f.a.value.trim(), kind: f.k.value, tempo: +f.b.value, sig: f.s.value.split('/').map(Number) }); }); } });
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
    this.p = { dur: 8, dots: 0, layout: innerWidth < 700 ? 'tab' : 'both', scale: innerWidth < 700 ? 0.9 : 1.1, auto: false, pal: 'fx', over: false, ...prefs() };
    if (!PAL[this.p.pal]) this.p.pal = 'fx';
    this.hp = { speed: 1, metro: false, count: false, loop: false };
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
        <button class="icon-btn" data-a="menu" aria-label="Plus d’actions">${icon('more')}</button>
      </header>
      <div class="tabp-score score-host te-score"><p class="note" data-r="msg">Ouverture de la tablature…</p><div class="te-wrap"><div class="tabp-sheet"></div><div class="te-over" aria-hidden="true"></div></div></div>
      <div class="te-ov" data-r="ov" hidden><canvas></canvas></div>
      <div class="te-tools" hidden>
        <div class="te-row" data-r="durs"></div>
        <div class="te-two-rows"><div class="te-tabs" role="tablist" data-r="tabs"></div><div class="te-row te-pal" data-r="pal"></div></div>
        <div class="te-pad"><button class="te-nav" data-a="left" aria-label="Temps précédent">${icon('chev', 'te-flip')}</button><div data-r="pad" class="te-surf"></div><button class="te-nav" data-a="right" aria-label="Temps suivant">${icon('chev')}</button></div>
      </div>`;
    this.app.mount(el);
    this.$ = (k) => el.querySelector(`[data-r="${k}"]`);
    el.addEventListener('click', (e) => this.onClick(e));
    this.$('track').addEventListener('change', (e) => { const v = e.target.value; if (v.startsWith('new:')) { this.newTrack(v.slice(4)); return; } this.setTrack(+v); });
    this.$('ov').addEventListener('click', (e) => this.tapOver(e));
    document.addEventListener('keydown', this._key = (e) => this.onKey(e));
    document.addEventListener('visibilitychange', this._vis = () => { if (document.hidden) this.save(); });
    try {
      const blob = await db.getBlob(tab.blobId);
      if (!blob) throw new Error('le fichier n’est pas encore arrivé sur cet appareil (synchro en cours ?)');
      const AT = this.AT = await loadAlphaTab(), score = await readTab(new Uint8Array(await blob.arrayBuffer()), tab.name, tab);
      if (this.closed) return;
      const d = toData(AT, score);
      Object.assign(d, { title: tab.title, artist: tab.artist || '', sounds: { ...(tab.sounds || {}) }, page: !!tab.page });
      this.first = d; // pour la vérification de l'enregistrement
      this.doc = new TabDoc(d); this.saved = this.doc.rev;
      const g = d.tracks.findIndex((_, k) => this.doc.kind(k) === 'strings'); this.doc.cur.t = Math.max(0, g); this.doc.clamp(); this.doc.cur.s = this.doc.tuning().length || 1;
      this.start(AT);
    } catch (err) { if (!this.closed) { console.error(err); this.$('msg').textContent = `Tablature impossible à ouvrir : ${explain(err)}`; this.$('state').textContent = ''; } }
  }

  start(AT) {
    const host = this.host = this.el.querySelector('.te-score');
    this.api = new AT.AlphaTabApi(this.el.querySelector('.tabp-sheet'), {
      core: { fontDirectory: AT_BASE + 'font/', scriptFile: AT_BASE + 'alphaTab.min.js', useWorkers: false, enableLazyLoading: false },
      display: { staveProfile: AT.StaveProfile[this.profile()], scale: this.p.scale, layoutMode: AT.LayoutMode.Page, systemsLayoutMode: this.doc.d.page ? 1 : 0 },
      notation: { rhythmMode: AT.TabRhythmMode.ShowWithBars },
      player: { playerMode: AT.PlayerMode.Disabled },
    });
    this.autoMidi();
    this.api.error.on((e) => { console.warn('[éditeur]', e); });
    this.api.postRenderFinished.on(() => { this.el.querySelector('.te-wrap').style.minHeight = ''; this.mark(this._follow); this._follow = false; });
    this.$('msg').hidden = true; this.el.querySelector('.te-tools').hidden = false; this.$('state').textContent = '';
    this.draw(true);
    this.makePlayer();
    // souris : glisser sélectionne ; au doigt, glisser fait défiler
    host.addEventListener('pointerdown', (e) => { const h = e.target.closest?.('.te-wh'); if (h) { this.dragWidth(e, h); return; } if (e.pointerType === 'mouse' && e.button === 0) this._dr = { x: e.clientX, y: e.clientY }; });
    host.addEventListener('pointermove', (e) => {
      const r = this._dr; if (!r || !(e.buttons & 1)) return;
      if (!r.on && Math.hypot(e.clientX - r.x, e.clientY - r.y) < 10) return;
      if (!r.on) { r.on = this.hit(r.x, r.y); if (!r.on) { this._dr = null; return; } }
      const h = this.hit(e.clientX, e.clientY); if (h) { this.doc.cur.t = r.on.t; this.doc.cur.st = r.on.st; this.doc.select(r.on.b, r.on.i, h.b, h.i); this.mark(); }
    });
    window.addEventListener('pointerup', this._up = () => { const r = this._dr; this._dr = null; if (r?.on) { this._skip = performance.now(); const a = this.doc.sel?.a; if (a) this.doc.go(a[0], a[1]); this.tools(); this.mark(); } });
  }

  get showAll() { return !!this._all; }
  profile() { const d = this.doc; return this.showAll ? 'Default' : d.kind() !== 'strings' ? 'Score' : this.p.layout === 'tab' ? 'Tab' : 'Default'; }

  /** Nouvel instrument ; il remplace la piste de départ si rien n'y est encore écrit. */
  newTrack(kind) {
    const d = this.doc, k = KINDS.find((q) => q.id === kind), blank = d.d.tracks.length === 1 && d.d.tracks[0].staves.every((s) => s.bars.every((b) => b.voices.every((v) => v.beats.every((x) => !x.notes?.length)))); d.sel = null;
    this.do((q) => q.edit(() => { q.addTrack(this.AT, kind, this.freeName(k.name)); if (blank) q.deleteTrack(0); return true; }));
    toast(blank ? `Instrument : ${k.name}` : `${k.name} ajouté. Change d’instrument avec ce même menu.`, 3500);
  }

  setTrack(t) {
    const d = this.doc; if (this.pl?.playing) this.pl.pause();
    d.sel = null; Object.assign(d.cur, { t, st: 0, v: 0, i: 0 }); d.clamp(); d.cur.s = d.tuning().length || 1;
    if (this.showAll) { this.tools(); this.mark(true); } else this.draw(true);
  }

  // ───────────────────────── affichage
  /** Redessine la partition ; seulement à partir de la première mesure changée. */
  draw(full = false) {
    const d = this.doc, T = this.showAll ? d.d.tracks.map((_, i) => i) : [d.cur.t], was = this._shown;
    const now = { key: T.join() + '|' + this.profile() + this.p.scale + JSON.stringify(d.d.page ? [d.d.systemslayout, d.track().systemslayout, d.track().defaultsystemslayout] : 0), mb: d.d.masterbars, bars: T.flatMap((t) => d.d.tracks[t].staves.map((s) => s.bars)), meta: T.flatMap((t) => [d.d.tracks[t].name, ...d.d.tracks[t].staves.flatMap((s) => [s.stringtuning, s.chords, s.capo])]) };
    let first = 0;
    if (!full && was && was.key === now.key && was.mb.length === now.mb.length && was.bars.length === now.bars.length && was.meta.every((x, k) => x === now.meta[k])) {
      while (first < now.mb.length && was.mb[first] === now.mb[first] && now.bars.every((b, k) => b[first] === was.bars[k][first])) first++;
      first = Math.max(0, first - 1);
    }
    this._shown = now;
    const prof = this.AT.StaveProfile[this.profile()], set = this.api.settings.display;
    if (set.staveProfile !== prof || set.scale !== this.p.scale || set.systemsLayoutMode !== (d.d.page ? 1 : 0)) { set.systemsLayoutMode = d.d.page ? 1 : 0; set.staveProfile = prof; set.scale = this.p.scale; this.api.updateSettings(); first = 0; }
    const w = this.el.querySelector('.te-wrap'); w.style.minHeight = `${w.offsetHeight}px`; // pas de saut de page pendant le dessin
    this._follow = true;
    try { this.api.renderScore(d.score(this.AT, this.showAll ? null : d.cur.t), T.map((_, i) => i), first ? { reuseViewport: true, firstChangedMasterBar: first } : { reuseViewport: true }); } catch (e) { console.error(e); toast(explain(e), 5000); }
    this.tools();
  }

  /** Zones de la mesure b à l'écran ; tab : la portée où l'on écrit (la tablature si elle est affichée). */
  boxes(b) {
    const m = this.api.boundsLookup?.findMasterBarByIndex(b); if (!m) return null;
    const c = this.doc.cur, L = m.bars.filter((x) => x.bar.staff.index === c.st && (!this.showAll || x.bar.staff.track.index === c.t));
    return { all: m.visualBounds, real: m.realBounds, bars: m.bars, tab: L[L.length - 1] || m.bars[m.bars.length - 1], top: L[0] || m.bars[0] };
  }
  /** Position horizontale d'un temps (voix choisie, sinon la première). */
  beatX(q, i) {
    const v = this.doc.cur.v, B = q.tab.beats, x = B.find((k) => k.beat.index === i && k.beat.voice.index === v && !(v && k.beat.isEmpty)) || B.find((k) => k.beat.index === 0 && k.beat.voice.index === 0) || B[0];
    return x ? x.onNotesX || x.visualBounds.x + x.visualBounds.w / 2 : null;
  }

  /** Curseur, sélection, mesures qui ne font pas le compte. */
  mark(follow = false) {
    const o = this.el.querySelector('.te-over'), d = this.doc, c = d.cur, out = [], sc = this.p.scale, S = d.sel;
    const box = (x, y, w, h, k) => out.push(`<i class="${k}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px"></i>`);
    const span = (q) => { const y = q.top.visualBounds.y - 6, z = q.tab.visualBounds.y + q.tab.visualBounds.h + 6; return [y, z - y]; };
    if (S) for (let b = S.a[0]; b <= S.z[0]; b++) {
      const q = this.boxes(b); if (!q) continue;
      const [y, h] = span(q), l = b === S.a[0] && S.a[1] > 0 ? this.beatX(q, S.a[1]) - 11 * sc : q.all.x, r = b === S.z[0] && S.z[1] < d.beats(b).length - 1 ? this.beatX(q, S.z[1]) + 11 * sc : q.all.x + q.all.w;
      box(l, y, Math.max(8, r - l), h, 'te-sel');
    }
    for (let b = 0; b < d.count; b++) if (d.isOff(b)) { const q = this.boxes(b); if (q) { const [y, h] = span(q); box(q.all.x, y + h + 2, q.all.w, 3, 'te-off'); } }
    const B = this.boxes(c.b); this.curBox = null;
    if (B) {
      const x = this.beatX(B, c.i), [y, h] = span(B);
      if (x !== null) {
        box(x - 11 * sc, y, 22 * sc, h, 'te-beat');
        const n = d.kind() === 'strings' && this.profile() !== 'Score' ? d.tuning().length : 0, v = B.tab.visualBounds;
        if (n) box(x - 9 * sc, v.y + (v.h * (n - c.s)) / Math.max(1, n - 1) - 8 * sc, 18 * sc, 16 * sc, 'te-cur');
        this.curBox = { x, y, h };
      }
    }
    if (this.wid) for (let b = 0; b + 1 < d.count; b++) { const q = this.boxes(b), n = this.boxes(b + 1); if (q && n && Math.abs(q.real.y - n.real.y) < 2) out.push(`<b class="te-wh" data-w="${b}" role="separator" aria-label="Largeur entre les mesures ${b + 1} et ${b + 2}" style="left:${n.real.x.toFixed(1)}px;top:${(q.all.y - 8).toFixed(1)}px;height:${(q.all.h + 16).toFixed(1)}px"></b>`); }
    o.innerHTML = out.join('');
    if (follow && this.curBox) {
      const h = this.host, y = this.curBox.y;
      if (y < h.scrollTop + 10) h.scrollTo({ top: y - 30 }); else if (y + this.curBox.h > h.scrollTop + h.clientHeight - 10) h.scrollTo({ top: Math.min(y - 30, y + this.curBox.h - h.clientHeight + 40) });
    }
    if (this.p.over) this.overview();
  }

  /** Vue d'ensemble : une ligne par piste, une case par mesure. */
  overview() {
    const box = this.$('ov'), cv = box.firstElementChild, d = this.doc; box.hidden = !this.p.over; if (box.hidden) return;
    const n = d.count, rows = d.d.tracks.length, H = 15, top = 15, left = 92, cw = Math.max(11, Math.min(34, (box.clientWidth - left - 4) / n)), W = left + cw * n + 4, dpr = devicePixelRatio || 1, css = getComputedStyle(this.el), C = (k) => css.getPropertyValue(k).trim();
    cv.width = W * dpr; cv.height = (top + rows * H) * dpr; cv.style.width = `${W}px`; cv.style.height = `${top + rows * H}px`;
    const g = cv.getContext('2d'); g.scale(dpr, dpr); g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
    this._cells ||= new WeakMap();
    const has = (b) => { let v = this._cells.get(b); if (v === undefined) this._cells.set(b, v = b.voices.some((q) => q.beats.some((x) => x.notes?.length))); return v; };
    d.d.masterbars.forEach((m, b) => { if (m.section?.text) { g.fillStyle = C('--ink'); g.fillText(m.section.text, left + b * cw + 1, 7); } });
    d.d.tracks.forEach((t, k) => {
      const y = top + k * H, hue = (k * 67 + 30) % 360;
      g.fillStyle = C(k === d.cur.t ? '--ink' : '--ink-3'); g.fillText((t.name || `Piste ${k + 1}`).slice(0, 14), 6, y + H / 2);
      for (let b = 0; b < n; b++) { const f = t.staves.some((s) => has(s.bars[b])); g.fillStyle = f ? `hsl(${hue} 62% 52%)` : C('--line'); g.globalAlpha = f ? (k === d.cur.t ? 1 : 0.6) : 0.55; g.fillRect(left + b * cw + 0.5, y + 1.5, cw - 1.5, H - 3); }
      g.globalAlpha = 1;
    });
    g.strokeStyle = C('--ink'); g.lineWidth = 2; g.strokeRect(left + d.cur.b * cw, top + d.cur.t * H + 0.5, cw - 0.5, H - 1);
    this._ov = { left, cw, top, H };
    const x = left + d.cur.b * cw; if (x < box.scrollLeft + left || x > box.scrollLeft + box.clientWidth - 30) box.scrollLeft = x - box.clientWidth / 2;
  }
  tapOver(e) {
    const o = this._ov, r = this.$('ov').firstElementChild.getBoundingClientRect(), d = this.doc; if (!o) return;
    const b = Math.floor((e.clientX - r.left - o.left) / o.cw), t = Math.floor((e.clientY - r.top - o.top) / o.H);
    if (this.pl?.playing) this.pl.pause();
    d.sel = null; if (b >= 0) d.go(Math.min(b, d.count - 1), 0);
    if (t >= 0 && t < d.d.tracks.length && t !== d.cur.t) this.setTrack(t); else { this.tools(); this.mark(true); }
  }

  tools() {
    const d = this.doc, x = d.beat(), rest = !x?.notes?.length, kind = d.kind(), K = { strings: 's', notes: 'n', drums: 'd' }[kind], p = this.p, m = d.d.masterbars[d.cur.b];
    this.$('track').innerHTML = d.d.tracks.map((t, i) => `<option value="${i}"${i === d.cur.t ? ' selected' : ''}>${esc(t.name?.trim() || `Piste ${i + 1}`)}</option>`).join('') + `<optgroup label="Ajouter un instrument">${[...FIRST.slice(1, 2), 'steel', ...FIRST.slice(2), ...KINDS.map((k) => k.id).filter((k) => !FIRST.includes(k))].map((k) => `<option value="new:${k}">+ ${esc(KINDS.find((q) => q.id === k).name)}</option>`).join('')}</optgroup>`;
    this.el.querySelector('[data-a="undo"]').disabled = !d.past.length; this.el.querySelector('[data-a="redo"]').disabled = !d.next.length;
    this.$('zoom').textContent = `${Math.round(p.scale * 100)} %`;
    const cd = x && !rest && !x.gracetype ? x.duration : p.dur, dots = x && !rest ? x.dots || 0 : p.dots, tup = x?.tupletnumerator > 0;
    const bt = (a, html, on, title, cls = '') => `<button type="button" class="te-b ${cls}${on ? ' on' : ''}" data-a="${a}" aria-pressed="${!!on}" title="${esc(title)}" aria-label="${esc(title)}">${html}</button>`;
    const n = d.sel ? d.picked().length : 0;
    this.$('durs').innerHTML = `<button type="button" class="te-b te-play" data-a="play" aria-label="Écouter à partir d’ici" title="Écouter à partir d’ici (Espace)">${icon(this.pl?.playing ? 'pause' : 'play')}</button>`
      + (n ? bt('unsel', `${n} temps sélectionné${n > 1 ? 's' : ''} ✕`, true, 'Quitter la sélection (Échap)', 'te-w') : '') + '<span class="te-sep"></span>'
      + DURS.map((k) => bt('d' + k, glyph(k), cd === k, DUR[k])).join('') + bt('dot', `<b class="te-dot">${dots === 2 ? '••' : '•'}</b>`, dots > 0, 'Pointée, puis doublement pointée (.)') + bt('tup', tup ? String(x.tupletnumerator) : '3', tup, 'Triolet (T)') + bt('tups', 'n ▾', false, 'Quintolet, sextolet…') + bt('rest', 'Silence', false, 'Silence, et passer à la suite (R)', 'te-w') + bt('del', icon('trash'), false, 'Effacer (Suppr)')
      + `<span class="te-sep"></span>${bt('auto', 'Avance auto', p.auto, 'Passer au temps suivant après chaque note posée', 'te-w')}${bt('midib', `${this._midi?.midi.devices.length ? '<i class="te-led"></i>' : ''}Clavier MIDI ▾`, false, 'Écrire en jouant sur un clavier branché', 'te-w')}${this._midi ? bt('rec', this.rec ? '■ Terminer' : '● Jouer en rythme', !!this.rec, 'Jouer au métronome, MusiMix écrit la partition', 'te-w te-recb') : ''}<span class="te-vx">Voix</span>${[1, 2, 3, 4].map((k) => bt('v' + k, String(k), d.cur.v === k - 1, k === 1 ? 'Première voix (mélodie)' : `Voix ${k}, indépendante`)).join('')}`
      + (kind === 'strings' ? `<span class="te-sep"></span>${bt('board', p.keys ? 'Manche' : 'Clavier de piano', false, p.keys ? 'Écrire avec le manche' : 'Écrire avec un clavier de piano', 'te-w')}` : '')
      + (d.track().staves.length > 1 ? d.track().staves.map((_, k) => bt('st' + k, k ? 'Main gauche' : 'Main droite', d.cur.st === k, k ? 'Portée du bas' : 'Portée du haut', 'te-w')).join('') : '');
    this.$('tabs').innerHTML = Object.entries(PAL).map(([k, [l]]) => `<button type="button" role="tab" aria-selected="${p.pal === k}" class="${p.pal === k ? 'on' : ''}" data-pal="${k}">${l}</button>`).join('');
    const dyn = DYN.find((q) => q[1] === (x?.dynamics ?? 5)), L = { dyns: `Nuance ${dyn ? dyn[0] : ''} ▾`, barm: `Mesure ${d.cur.b + 1} ▾`, sigs: `${m.timesignaturenumerator}/${m.timesignaturedenominator} ▾`, tempo: `♩ = ${d.tempoAt()}…`, speeds: `Vitesse ${Math.round(this.hp.speed * 100)} % ▾` };
    const grp = (list) => !rest && list.some((k) => d.has(k));
    const ON = { dbl: m.isdoublebar, pick: m.isanacrusis, free: m.isfreetime, reps: m.isrepeatstart || m.repeatcount > 1, alts: m.alternateendings > 0, swings: m.tripletfeel > 0, jumps: m.directions?.length, part: m.section, rows: d.d.page, wids: !!this.wid, barres: x?.barreshape > 0, scale: !!this.scale, allt: this.showAll, over: p.over, metro: this.hp.metro, count: this.hp.count, loop: this.hp.loop, midi: this._midi, grace: x?.gracetype > 0, bend: !rest && (d.note() || x.notes[0]).bendtype > 0, whammy: x?.whammybartype > 0, trills: !rest && (d.note() || x.notes[0]).trillvalue >= 0, chord: !!x?.chordid, words: !!x?.lyrics, 'x-text': !!x?.text, ferm: !!m.fermata?.[String(Math.round(d.startOf()))], pickb: !!this.pick,
      slides: grp(['slide', 'slideleg', 'slideup', 'slidedown', 'pickdown', 'pickup', 'slidefrom', 'slideover']), harms: grp(['harm', 'harmart', 'harmpinch', 'harmtap', 'harmsemi']), trems: grp(['trem8', 'trem16', 'trem32']), brushes: grp(['brushup', 'brushdown', 'arpup', 'arpdown']), fades: grp(['fadein', 'fadeout', 'swell']), wahs: grp(['wahopen', 'wahclose']), octs: grp(['oct8', 'oct8b']), turns: grp(['turn', 'iturn', 'mordent', 'umordent']) };
    this.$('pal').innerHTML = PAL[p.pal][1].filter((q) => q[3].includes(K)).map(([a, l, t]) => bt(a, esc(L[a] || l), a in ON ? ON[a] : a.startsWith('x-') ? d.has(a.slice(2)) : false, t, 'te-w')).join('');
    this.surface(kind, x);
  }

  /** Manche, clavier ou fûts, avec les notes du temps. */
  surface(kind, x) {
    const d = this.doc, pad = this.$('pad'), guitar = kind === 'strings'; if (guitar && this.p.keys) kind = 'notes'; // clavier de piano pour un instrument à cordes
    const key = `${kind}:${d.tuning().join()}:${kind === 'notes' ? d.cur.st : ''}`;
    if (this._pad !== key) {
      this._pad = key; pad.innerHTML = kind === 'drums' ? this.pads() : kind === 'strings' ? this.neck() : this.piano(); pad.scrollLeft = 0;
      if (kind === 'notes') { const k = pad.querySelector(`[data-p="${guitar ? Math.min(...d.tuning()) + 12 : d.staff().bars[0].clef === 3 ? 43 : 67}"]`); pad.scrollLeft = Math.max(0, k.offsetLeft - pad.clientWidth / 2); }
    }
    if (kind === 'drums') { const on = new Set((x?.notes || []).map((q) => d.drumOf(q))); pad.querySelectorAll('[data-n]').forEach((b) => b.classList.toggle('on', on.has(+b.dataset.n))); return; }
    if (kind === 'notes') { const on = new Set((x?.notes || []).map((q) => d.pitch(q))); pad.querySelectorAll('[data-p]').forEach((b) => { b.classList.toggle('on', on.has(+b.dataset.p)); b.classList.toggle('cur', on.has(+b.dataset.p) && +b.dataset.p === d.cur.p); }); this.paintScale(); return; }
    pad.querySelectorAll('.te-f.on').forEach((b) => b.classList.remove('on'));
    pad.querySelectorAll('.te-str').forEach((r) => r.classList.toggle('cur', +r.dataset.s === d.cur.s));
    for (const q of x?.notes || []) pad.querySelector(`[data-s="${q.string}"] [data-f="${q.fret}"]`)?.classList.add('on');
    this.paintScale();
  }

  /** Notes de la gamme choisie, sur le manche ou le clavier (la tonique plus marquée). */
  paintScale() {
    const d = this.doc, s = this.scale, k = `${this._pad}|${s ? s.root + s.id : ''}|${d.staff().capo || 0}`; if (this._sk === k) return; this._sk = k;
    const iv = s && SCALES.find((q) => q.id === s.id).iv, T = d.tuning(), set = (el, m) => { const r = iv ? iv.indexOf((((m - s.root) % 12) + 12) % 12) : -1; el.classList.toggle('sc', r >= 0); el.classList.toggle('rt', r === 0); };
    this.$('pad').querySelectorAll('.te-f').forEach((el) => set(el, T[T.length - +el.parentElement.dataset.s] + (d.staff().capo || 0) + +el.dataset.f));
    this.$('pad').querySelectorAll('.te-k').forEach((el) => set(el, +el.dataset.p));
  }

  neck() {
    const T = this.doc.tuning(), n = T.length, fr = [...Array(25).keys()];
    return `<div class="te-neck" style="--n:${n}"><div class="te-nums"><span></span>${fr.map((f) => `<span>${f}</span>`).join('')}</div>${T.map((m, k) => `<div class="te-str" data-s="${n - k}"><em>${NOTE[m % 12]}</em>${fr.map((f) => `<button type="button" class="te-f${f ? '' : ' open'}${MARK[f] === 1 && k === Math.floor((n - 1) / 2) ? ' m1' : ''}${MARK[f] === 2 && (k === 1 || k === n - 2) ? ' m1' : ''}" data-f="${f}" aria-label="Corde de ${NOTE[m % 12]}, case ${f}"><i>${f}</i></button>`).join('')}</div>`).join('')}</div>`;
  }

  pads() { return `<div class="te-drums">${DRUMS.map(([l, n]) => `<button type="button" class="te-d" data-n="${n}">${esc(l)}</button>`).join('')}</div>`; }

  piano() {
    const W = innerWidth < 700 ? 38 : 44, white = [0, 2, 4, 5, 7, 9, 11]; let x = 0; const A = [], N = [];
    for (let m = 24; m <= 108; m++) { const w = white.includes(m % 12); if (w) { A.push(`<button type="button" class="te-k" data-p="${m}" style="left:${x}px;width:${W}px" aria-label="${NOTE[m % 12]} ${Math.floor(m / 12) - 2}">${m % 12 ? '' : `Do${Math.floor(m / 12) - 2}`}</button>`); x += W; } else N.push(`<button type="button" class="te-k blk" data-p="${m}" style="left:${x - W * 0.31}px;width:${W * 0.62}px" aria-label="${NOTE[m % 12]} ${Math.floor(m / 12) - 2}"></button>`); }
    return `<div class="te-piano" style="width:${x}px">${A.join('')}${N.join('')}</div>`;
  }

  // ───────────────────────── son
  async makePlayer() {
    this.pl?.destroy();
    const d = this.doc, sc = d.score(this.AT);
    const pl = this.pl = new TabPlayer(scoreEvents(this.AT, sc), sc, d.d.sounds || {}); this.plRev = d.rev; this.plKey = this.soundKey();
    Object.assign(pl, { speed: this.hp.speed, metro: this.hp.metro, count: this.hp.count });
    pl.addEventListener('state', () => { if (this.pl === pl && !this.closed) { this.tools(); if (!pl.playing) this.mark(); } });
    pl.addEventListener('pos', () => this.onPos());
    // les sons de toutes les pistes, même encore vides : la première note posée doit sonner
    pl.fetchSounds([...new Set([...pl.ids, ...d.d.tracks.map((_, i) => (pl.mix[i].pick || pl.fileSound(i)).split(':')[0])])]).catch(() => {});
  }
  /** Change quand il faut refaire le lecteur : pistes, sons, mixage. */
  soundKey() { const d = this.doc.d; return JSON.stringify([d.sounds || {}, d.tracks.map((t) => [t.playbackinfo, !!t.staves[0].ispercussion])]); }

  /** Fait entendre le temps du curseur. */
  hear(only = null) {
    const d = this.doc, pl = this.pl, x = d.beat(); if (!pl || pl.playing || !x) return;
    pl.ctx.resume(); const t = d.cur.t, drum = d.isDrums(); if (!pl.mix[t]) return;
    for (const n of x.notes || []) {
      const k = drum ? d.drumOf(n) : d.kind() === 'strings' ? n.string : d.pitch(n); if (only !== null && k !== only) continue;
      pl.note({ t: 0, d: 0.7, pitch: drum ? k : d.pitch(n), vel: 0.35 + 0.07 * (x.dynamics <= 7 ? x.dynamics ?? 5 : 5), tr: t, prog: d.track().playbackinfo.program, drum, bends: [] }, pl.ctx.currentTime + 0.01, 10);
    }
  }

  async play() {
    const d = this.doc, S = d.sel;
    if (this.pl?.playing) { this.pl.pause(); return; }
    if (!this.pl || this.plKey !== this.soundKey()) await this.makePlayer();
    const pl = this.pl;
    if (this.plRev !== d.rev) { pl.data = scoreEvents(this.AT, d.score(this.AT)); this.plRev = d.rev; }
    const B = pl.data.bars, a = S ? S.a : [d.cur.b, d.cur.i], k = Math.max(0, B.findIndex((m) => m.index === a[0])), at = (m, b, i) => m.t + ((m.e - m.t) * d.startOf(i, b)) / d.cap(b);
    const from = B[k].index === a[0] ? at(B[k], a[0], a[1]) : B[k].t; let range = null;
    if (S) { const e = B.findIndex((m, j) => j >= k && m.index === S.z[0]); if (e >= 0) range = { a: from, b: S.z[1] < d.beats(S.z[0]).length - 1 ? at(B[e], S.z[0], S.z[1] + 1) : B[e].e }; }
    pl.loop = this.hp.loop || !!range; pl.range = range;
    toast('Chargement des sons…', 8000);
    try { await pl.load(); } catch (err) { toast(explain(err), 5000); return; }
    document.querySelector('.toast')?.classList.remove('on');
    if (this.closed) return;
    pl.pos = from; pl.play();
  }

  onPos() {
    const pl = this.pl, now = performance.now(); if (!pl?.playing || this.closed || now - (this._pt || 0) < 40) return; this._pt = now;
    const t = pl.position; let m = pl.data.bars[0]; for (const x of pl.data.bars) { if (x.t > t + 0.005) break; m = x; }
    const d = this.doc, i = d.beatAt(m.index, (t - m.t) / Math.max(0.01, m.e - m.t)), key = `${m.index}:${i}`;
    if (key === this._pk) return; this._pk = key;
    const c = { ...d.cur }; Object.assign(d.cur, { b: m.index, i }); this.mark(true); d.cur = c;
  }

  // ───────────────────────── actions
  /** Exécute une modification, l'affiche, la fait entendre et prévoit l'enregistrement. */
  do(fn, { hear = false, next = false } = {}) {
    if (this.pl?.playing) this.pl.pause();
    const d = this.doc, rev = d.rev, t = d.cur.t; let r;
    try { r = fn(d); } catch (e) { if (e instanceof EditError) toast(e.message, 3500); else { console.error(e); toast(explain(e), 5000); } this.tools(); return false; }
    if (d.rev !== rev) {
      if (hear !== false) this.hear(hear === true ? null : hear);
      if (next) d.right(this.p.dur, this.p.dots);
      this.draw(t !== d.cur.t && !this.showAll); this.later();
      if (this.plKey !== this.soundKey()) this.makePlayer();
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
        const same = (x, y) => JSON.stringify(x.print()) === JSON.stringify(new TabDoc(toData(this.AT, y)).print());
        if (!same(d, chk)) {
          // le fichier d'origine contient-il déjà quelque chose que le format .gp ne garde pas (rare, surtout MusicXML) ?
          const o = new TabDoc(this.first), lim = this.limits ??= !same(o, this.AT.importer.ScoreLoader.loadScoreFromBytes(o.file(this.AT), new this.AT.Settings()));
          if (!lim) throw new Error('le fichier relu n’est pas identique : rien n’a été remplacé');
          if (!this._warned) { this._warned = true; toast('Ce fichier contient des notations que le format Guitar Pro ne garde pas toutes : l’enregistrement en perd quelques-unes', 7000); }
        }
        const tab = (await getTab(this.tab.id)); if (!tab) return; // supprimée ailleurs
        const old = tab.blobId, blobId = await db.putBlob(new Blob([bytes], { type: 'application/octet-stream' }));
        Object.assign(tab, { blobId, made: true, fmt: 'Guitar Pro', name: tab.name.replace(/\.[^.]+$/, '') + '.gp', title: d.d.title || tab.title, artist: d.d.artist || '', tracks: d.d.tracks.map((t, k) => t.name?.trim() || `Piste ${k + 1}`), sounds: d.d.sounds || {}, page: !!d.d.page });
        await putTab(tab); if (old !== blobId) await db.deleteBlob(old).catch(() => {});
        this.tab = tab; this.saved = rev; this.cost = performance.now() - t0;
        if (!this.closed && d.rev === rev) this.$('state').textContent = 'Enregistré';
      } catch (e) { console.error('[éditeur] enregistrement', e); if (!this.closed) this.$('state').textContent = 'Non enregistré'; toast(`Enregistrement impossible : ${explain(e)}`, 6000); } finally { this._saving = null; }
    })();
  }

  fret(s, f) {
    const d = this.doc; d.sel = null; const had = d.beat()?.notes.some((n) => n.string === s && n.fret === f);
    this.do((q) => q.putFret(s, f, this.p.dur, this.p.dots), { hear: had ? false : s, next: !had && this.p.auto && !d.beat().gracetype });
  }

  drum(n, toggle = true) {
    const d = this.doc; d.sel = null; const had = d.beat()?.notes.some((q) => d.drumOf(q) === n); if (had && !toggle) return;
    this.arts ||= blankScore(this.AT, 'drums').tracks[0].percussionarticulations;
    this.do((q) => q.toggleDrum(n, this.p.dur, this.p.dots, this.arts), { hear: had ? false : n, next: toggle && !had && this.p.auto });
  }

  async onClick(e) {
    if (!this.doc) { if (e.target.closest('[data-a="back"]')) this.app.go('#/tabs'); return; }
    const f = e.target.closest('.te-f'); if (f) { this.fret(+f.closest('[data-s]').dataset.s, +f.dataset.f); return; }
    const k = e.target.closest('.te-k');
    if (k) { const d = this.doc, m = +k.dataset.p; d.sel = null; const had = d.beat()?.notes.some((n) => d.pitch(n) === m); this.do((q) => q.putKey(m, this.p.dur, this.p.dots), { hear: had ? false : d.kind() === 'strings' ? true : m, next: !had && this.p.auto }); return; }
    const dr = e.target.closest('.te-d'); if (dr) { this.drum(+dr.dataset.n); return; }
    const pl = e.target.closest('[data-pal]'); if (pl) { this.p.pal = pl.dataset.pal; setPref({ pal: this.p.pal }); this.$('pal').scrollLeft = 0; this.tools(); return; }
    const l = e.target.closest('[data-lay]');
    if (l) { this.p.layout = l.dataset.lay; setPref({ layout: this.p.layout }); this.el.querySelectorAll('[data-lay]').forEach((b) => b.classList.toggle('on', b === l)); this.draw(true); return; }
    const b = e.target.closest('[data-a]'); if (b) { this.act(b.dataset.a, b); return; }
    if (e.target.closest('.te-wrap') && performance.now() - (this._skip || 0) > 250) this.tap(e);
  }

  /** Ce qui se trouve sous le doigt : { t, st, b, i, s }. */
  hit(cx, cy) {
    const r = this.el.querySelector('.te-over').getBoundingClientRect(), x = cx - r.left, y = cy - r.top, d = this.doc; let best = null;
    for (let b = 0; b < d.count; b++) {
      const q = this.boxes(b); if (!q) continue;
      const dx = Math.max(q.real.x - x, 0, x - q.real.x - q.real.w), dy = Math.max(q.all.y - 14 - y, 0, y - q.all.y - q.all.h - 14), k = dy * 4 + dx;
      if (!best || k < best.k) best = { k, b, q };
    }
    if (!best || best.k > 200) return null;
    // la portée touchée (partition complète, piano)
    let bar = null, bk = Infinity; for (const z of best.q.bars) { const v = z.visualBounds, k = Math.max(v.y - y, 0, y - v.y - v.h); if (k < bk) { bk = k; bar = z; } }
    const t = this.showAll ? bar.bar.staff.track.index : d.cur.t, st = bar.bar.staff.index, same = best.q.bars.filter((z) => z.bar.staff === bar.bar.staff), tab = same[same.length - 1], v0 = t === d.cur.t && st === d.cur.st ? d.cur.v : 0;
    const pickB = (v) => { let bi = -1, bd = Infinity; for (const z of tab.beats) { if (z.beat.voice.index !== v || (v && z.beat.isEmpty)) continue; const k = Math.abs((z.onNotesX || z.visualBounds.x) - x); if (k < bd) { bd = k; bi = z.beat.index; } } return bi; };
    const i = pickB(v0), n = d.kind(t) === 'strings' && this.profile() !== 'Score' ? d.tuning(t).length : 0, v = tab.visualBounds;
    return { t, st, b: best.b, i: Math.max(0, i), s: n && y > v.y - 12 && y < v.y + v.h + 12 ? n - Math.max(0, Math.min(n - 1, Math.round(((y - v.y) / v.h) * (n - 1)))) : null };
  }

  /** Toucher la partition : place le curseur (temps et corde), ou marque la sélection. */
  tap(e) {
    const h = this.hit(e.clientX, e.clientY), d = this.doc; if (!h) return;
    if (this.pl?.playing) this.pl.pause();
    this._mdone = false;
    const moved = h.t !== d.cur.t || h.st !== d.cur.st;
    if (this.pick === 2 || (e.shiftKey && !moved)) { const a = this.pick === 2 ? this._from : d.sel ? d.sel.a : [d.cur.b, d.cur.i]; this.pick = 0; d.select(a[0], a[1], h.b, h.i); d.go(d.sel.a[0], d.sel.a[1]); this.tools(); this.mark(); return; }
    d.sel = null; if (moved) { d.cur.t = h.t; d.cur.st = h.st; d.clamp(); }
    d.go(h.b, h.i, h.s);
    if (this.pick === 1) { this._from = [h.b, d.cur.i]; this.pick = 2; d.select(h.b, d.cur.i, h.b, d.cur.i); toast('Touche maintenant la dernière note', 8000); this.tools(); this.mark(); return; }
    this.tools(); this.mark(); this.hear();
  }

  move(a, ext = false) {
    const d = this.doc, c = d.cur, rev = d.rev, N = d.tuning().length || 1, was = [c.b, c.i], anchor = ext ? (d.sel ? this._anchor || d.sel.a : was) : null;
    if (this.pl?.playing) this.pl.pause();
    this._mdone = false;
    if (a === 'left') d.left(); if (a === 'right') { if (ext) { if (c.i < d.beats().length - 1) c.i++; else if (c.b < d.count - 1) { c.b++; c.i = 0; } } else d.right(this.p.dur, this.p.dots); }
    if (d.kind() === 'notes' && (a === 'up' || a === 'down')) { const L = (d.beat()?.notes || []).map((n) => d.pitch(n)).sort((x, y) => x - y), k = L.indexOf(c.p); if (L.length) c.p = L[Math.max(0, Math.min(L.length - 1, k < 0 ? 0 : k + (a === 'up' ? 1 : -1)))]; } else { if (a === 'up') c.s = Math.min(N, c.s + 1); if (a === 'down') c.s = Math.max(1, c.s - 1); }
    if (a === 'home') d.go(0, 0); if (a === 'end') d.go(d.count - 1, 0); if (a === 'pgup') d.go(Math.max(0, c.b - 1), 0); if (a === 'pgdn') d.go(Math.min(d.count - 1, c.b + 1), 0);
    if (ext) { this._anchor = anchor; d.select(anchor[0], anchor[1], c.b, c.i); } else d.sel = null;
    if (d.rev !== rev) { this.draw(); this.later(); } else { this.tools(); this.mark(true); }
  }

  /** Mesures visées : la sélection, sinon celle du curseur. */
  span() { const s = this.doc.sel, b = this.doc.cur.b; return s ? [s.a[0], s.z[0]] : [b, b]; }

  menu(btn, head, items, note) { openMenu(btn, [{ head, note }, ...items]); }
  /** Menu d'effets simples : une case par effet, cochée s'il est posé. */
  fxMenu(btn, head, list) { this.menu(btn, head, list.map(([k, label]) => ({ icon: this.doc.has(k) ? 'check' : undefined, label, action: () => this.do((q) => q.effect(k), { hear: true }) }))); }

  async act(a, b) {
    if (a === 'back') { await this.leave(); this.app.go('#/tabs/' + this.tab.id); return; }
    const d = this.doc, p = this.p, hp = this.hp; if (!d) return;
    const [a0, a1] = this.span(), m = d.d.masterbars[a0], dur = p.dur, dots = p.dots;
    if (/^d\d/.test(a)) { const v = +a.slice(1); p.dur = v; p.dots = 0; setPref({ dur: v, dots: 0 }); d.sel = null; if (d.beat().tupletnumerator > 0 || d.beat().gracetype) { if (d.beat().gracetype) this.do((q) => q.edit(() => { q.ownVoice().beats[q.cur.i].duration = Math.max(8, v); })); else this.tools(); return; } this.do((q) => (q.beat().notes.length ? q.setDuration(v, 0) : false)); return; }
    if (a.startsWith('x-') && a !== 'x-text') { this.do((q) => q.effect(a.slice(2), dur, dots), { hear: a !== 'x-tie' }); return; }
    if (/^t[+-]\d+$/.test(a)) { this.do((q) => q.transpose(+a.slice(1)), { hear: !d.sel }); return; }
    if (/^st\d$/.test(a)) { d.sel = null; d.cur.st = +a.slice(2); d.clamp(); this.tools(); this.mark(true); return; }
    const A = {
      undo: () => this.step('undo'), redo: () => this.step('redo'), play: () => this.play(),
      left: () => this.move('left'), right: () => this.move('right'), up: () => this.move('up'), down: () => this.move('down'),
      ...Object.fromEntries([0, 1, 2, 3].map((k) => [`v${k + 1}`, () => { d.sel = null; d.cur.v = k; d.clamp(); this.tools(); this.mark(); }])),
      dot: () => { const x = d.beat(), has = x.notes.length > 0, n = ((has ? x.dots || 0 : p.dots) + 1) % 3; d.sel = null; if (has) { if (this.do((q) => q.setDuration(x.duration, n)) === false && n === 2) this.do((q) => q.setDuration(x.duration, 0)); } p.dots = n; setPref({ dots: n }); this.tools(); },
      tup: () => { d.sel = null; this.tuplet(3, 2); },
      tups: () => this.menu(b, 'Groupe irrégulier', TUPLETS.map(([n, k]) => ({ label: `${n} notes à la place de ${k}`, action: () => this.tuplet(n, k) }))),
      rest: () => { d.sel = null; this.do((q) => { q.toRest(dur, dots); q.right(dur, dots); }); }, del: () => { const rest = !d.sel && !d.beat()?.notes.length; if (this.do((q) => q.erase()) === false && rest) toast('Ce silence complète la mesure. Pour l’enlever : Édition → Prolonger la note, ou écris une note dessus.', 5000); }, ext: () => { d.sel = null; if (this.do((q) => q.extend(), { hear: true }) === false) toast('Place-toi sur une note suivie d’un silence, ou sur ce silence', 3500); },
      auto: () => { p.auto = !p.auto; setPref({ auto: p.auto }); this.tools(); }, unsel: () => { d.sel = null; this.pick = 0; this.tools(); this.mark(); },
      'z-': () => this.zoom(-0.1), 'z+': () => this.zoom(0.1), menu: () => this.mainMenu(b),
      // effets
      slides: () => this.fxMenu(b, 'Glissé', [['slide', 'Vers la note suivante, rejouée (shift)'], ['slideleg', 'Vers la note suivante, liée (legato)'], ['slidefrom', 'Arriver par en dessous'], ['slideover', 'Arriver par au-dessus'], ['slideup', 'Partir vers l’aigu'], ['slidedown', 'Partir vers le grave'], ['pickdown', 'Médiator raclé vers le bas'], ['pickup', 'Médiator raclé vers le haut']]),
      harms: () => this.fxMenu(b, 'Harmonique', [['harm', 'Naturelle (cases 12, 7, 5…)'], ['harmart', 'Artificielle (une octave au-dessus)'], ['harmpinch', 'Pincée (pinch)'], ['harmtap', 'Tapée'], ['harmsemi', 'Semi-harmonique']]),
      trems: () => this.fxMenu(b, 'Trémolo', [['trem8', 'En croches'], ['trem16', 'En doubles croches'], ['trem32', 'En triples croches']]),
      brushes: () => this.fxMenu(b, 'Balayage', [['brushdown', 'Balayé vers le bas'], ['brushup', 'Balayé vers le haut'], ['arpdown', 'Arpégé vers le bas'], ['arpup', 'Arpégé vers le haut']]),
      fades: () => this.fxMenu(b, 'Volume', [['fadein', 'Entrée en fondu'], ['fadeout', 'Sortie en fondu'], ['swell', 'Gonflé (volume swell)']]), wahs: () => this.fxMenu(b, 'Pédale wah', [['wahopen', 'Ouverte'], ['wahclose', 'Fermée']]),
      octs: () => this.fxMenu(b, 'Octave écrite', [['oct8', '8va : sonne une octave plus haut'], ['oct8b', '8vb : sonne une octave plus bas']]), turns: () => this.fxMenu(b, 'Agréments', [['mordent', 'Mordant inférieur'], ['umordent', 'Mordant supérieur'], ['turn', 'Gruppetto'], ['iturn', 'Gruppetto inversé']]),
      trills: () => this.menu(b, 'Trille', [...[[1, 'Avec le demi-ton au-dessus'], [2, 'Avec le ton au-dessus'], [3, 'Avec un ton et demi au-dessus'], [4, 'Avec deux tons au-dessus']].map(([n, label]) => ({ label, action: () => this.do((q) => q.trill(n, 32)) })), '-', { label: 'Sans trille', action: () => this.do((q) => q.trill(0)) }]),
      barres: () => {
        const f = d.lowFret(), say = (n) => toast(n ? `${n} barré${n > 1 ? 's' : ''} trouvé${n > 1 ? 's' : ''}` : 'Aucun barré trouvé'), put = (s) => { if (!f) toast('Pose d’abord une note appuyée, ou choisis la case'); else this.do((q) => q.barre(s, f)); };
        this.menu(b, 'Barré', [{ label: d.sel ? 'Trouver tout seul dans la sélection' : 'Trouver tout seul dans la mesure', action: () => { let n = 0; this.do((q) => { n = q.findBarres(); }); say(n); } }, { label: 'Trouver tout seul dans toute la piste', action: () => { let n = 0; this.do((q) => { n = q.findBarres(true); }); say(n); } }, '-',
          { label: `Grand barré${f ? `, case ${f}` : ''}`, action: () => put(1) }, { label: `Demi-barré${f ? `, case ${f}` : ''}`, action: () => put(2) }, { label: 'Choisir la case…', action: () => this.barreDialog(f || 1) }, '-', { label: 'Enlever', action: () => this.do((q) => q.barre(0)) }], 'Sur le temps du curseur, ou sur tout le passage sélectionné');
      },
      wids: () => this.menu(b, 'Largeur des mesures', [{ icon: this.wid ? 'check' : undefined, label: this.wid ? 'Terminer le réglage à la main' : 'Régler à la main', action: () => { this.wid = !this.wid; this.tools(); this.mark(); if (this.wid) toast('Fais glisser les poignées bleues entre les mesures', 4000); } }, '-',
        { label: 'Élargir cette mesure', action: () => this.do((q) => q.scaleWidths(a0, a1, 1.25, this.shown())) }, { label: 'Rétrécir cette mesure', action: () => this.do((q) => q.scaleWidths(a0, a1, 0.8, this.shown())) }, '-',
        { label: 'Adapter au nombre de notes', action: () => this.do((q) => q.autoWidths(false, this.shown())) }, { label: 'Toutes pareilles', action: () => this.do((q) => q.autoWidths(true, this.shown())) }], 'Pour revenir à l’automatique : Mise en page'),
      fingers: () => this.menu(b, 'Doigté', [...['Pouce', 'Index', 'Majeur', 'Annulaire', 'Auriculaire'].flatMap((l, k) => [{ label: `Main gauche : ${l.toLowerCase()}`, action: () => this.do((q) => q.finger('left', k)) }]), '-', ...['Pouce (p)', 'Index (i)', 'Majeur (m)', 'Annulaire (a)', 'Auriculaire (c)'].map((l, k) => ({ label: `Main droite : ${l.toLowerCase()}`, action: () => this.do((q) => q.finger('right', k)) })), '-', { label: 'Sans doigté', action: () => this.do((q) => { q.finger('left', -2); q.finger('right', -2); }) }]),
      bend: () => this.curveDialog('bend'), whammy: () => this.curveDialog('whammy'), grace: () => this.do((q) => q.grace(), { hear: false }), ferm: () => this.do((q) => q.fermata()),
      dyns: () => this.menu(b, 'Nuance', DYN.map(([l, v]) => ({ label: l, action: () => this.do((q) => q.dynamics(v), { hear: true }) })), 'Sélectionne un passage pour le changer d’un coup. Les notes suivantes gardent la même nuance.'),
      // mesures
      'bar+': () => { d.sel = null; this.do((q) => { q.insertBars(a1 + 1, 1); q.go(a1 + 1, 0); }); }, barm: () => this.barMenu(b), sigs: () => this.sigMenu(b, a0),
      tempo: async () => { const v = await this.ask('Tempo', 'Noires par minute', d.tempoAt(a0), { num: [20, 400] }); if (v) this.do((q) => q.tempo(a0, +v)); },
      keys: () => this.menu(b, 'Armure', KEYS.map(([k, label]) => ({ icon: (d.bar(d.cur.t, a0).keysignature || 0) === k ? 'check' : undefined, label, action: () => this.do((q) => q.keySignature(a0, k)) })), 'À partir d’ici, jusqu’au prochain changement'),
      clefs: () => this.menu(b, 'Clé', [[4, 'Sol'], [3, 'Fa'], [1, 'Ut 3e ligne (alto)'], [2, 'Ut 4e ligne (ténor)']].map(([k, label]) => ({ icon: d.bar(d.cur.t, a0).clef === k ? 'check' : undefined, label, action: () => this.do((q) => q.clef(a0, k)) }))),
      reps: () => { const w = a0 === a1 ? `la mesure ${a0 + 1}` : `les mesures ${a0 + 1} à ${a1 + 1}`; this.menu(b, 'Reprise', [...[2, 3, 4, 8].map((n) => ({ label: `Jouer ${n} fois ${w}`, action: () => this.do((q) => q.repeat(a0, a1, n)) })), '-', { label: 'Début de reprise seulement', action: () => this.do((q) => q.master(a0, a0, { isrepeatstart: true })) }, { label: 'Fin de reprise seulement (2 fois)', action: () => this.do((q) => q.master(a1, a1, { repeatcount: 2 })) }, { label: 'Enlever', action: () => this.do((q) => q.repeat(a0, a1, 0)) }]); },
      alts: () => this.menu(b, 'Fins différentes', [[1, 'Fin 1 : au premier passage'], [2, 'Fin 2 : au deuxième passage'], [4, 'Fin 3'], [8, 'Fin 4'], [3, 'Fins 1 et 2'], [0, 'Enlever']].map(([k, label]) => ({ icon: k && m.alternateendings === k ? 'check' : undefined, label, action: () => this.do((q) => q.master(a0, a1, { alternateendings: k })) })), 'À poser à la fin d’un passage entre barres de reprise'),
      part: async () => { const s = await this.ask('Nom de partie', `Au début de la mesure ${a0 + 1}`, m.section?.text || '', { max: 40, empty: true }); if (s !== null) this.do((q) => q.section(a0, s)); },
      swings: () => this.menu(b, 'Swing', SWING.map(([k, label]) => ({ icon: (m.tripletfeel || 0) === k ? 'check' : undefined, label, action: () => this.do((q) => q.swing(a0, k)) })), 'À partir d’ici, jusqu’au prochain changement'),
      jumps: () => this.menu(b, 'Sauts', JUMPS.map(([k, label]) => ({ icon: m.directions?.includes(k) ? 'check' : undefined, label, action: () => this.do((q) => q.direction(a0, k)) }))),
      dbl: () => this.do((q) => q.master(a1, a1, { isdoublebar: !d.d.masterbars[a1].isdoublebar })), free: () => this.do((q) => q.master(a0, a1, { isfreetime: !m.isfreetime })), pick: () => this.do((q) => q.pickup(a0)),
      ramp: () => this.rampDialog(a0, a1), scale: () => this.scaleDialog(),
      brk: () => { if (this.do((q) => q.lineBreak(a1, this.shown())) === false) toast('C’est déjà la dernière ligne'); },
      rows: () => this.menu(b, 'Mise en page', [{ icon: d.d.page ? undefined : 'check', label: 'Automatique, selon l’écran', action: () => this.do((q) => q.perRow(0)) }, ...[1, 2, 3, 4, 5, 6, 8].map((n) => ({ label: `${n} mesure${n > 1 ? 's' : ''} par ligne`, action: () => this.do((q) => q.perRow(n)) }))], 'Gardée dans le fichier, et à l’impression'),
      fix: () => { const r = this.do((q) => q.fixBars()); toast(r ? `${d.fixed} mesure${d.fixed > 1 ? 's' : ''} corrigée${d.fixed > 1 ? 's' : ''}` : 'Toutes les mesures font le compte', 3000); },
      // édition
      pickb: () => { this.pick = this.pick ? 0 : 1; d.sel = null; if (this.pick) toast('Touche la première note', 8000); this.tools(); this.mark(); },
      copy: () => this.copy(), cutb: () => { this.copy(true); this.do((q) => q.erase(true)); }, paste: () => this.paste(),
      ins: () => { d.sel = null; this.do((q) => q.insertBeat(dur, dots)); }, rem: () => { d.sel = null; this.do((q) => q.removeBeat()); },
      's+': () => this.do((q) => q.moveString(1)), 's-': () => this.do((q) => q.moveString(-1)), chord: () => this.chordDialog(), words: () => this.lyricsDialog(),
      'x-text': async () => { const s = await this.ask('Texte', 'Au-dessus de la note', d.beat().text || '', { max: 60, empty: true }); if (s !== null) this.do((q) => q.text(s)); },
      // pistes
      'tr+': () => this.menu(b, 'Nouvelle piste', KINDS.map((k) => ({ label: k.name, action: () => this.newTrack(k.id) }))),
      rew: () => this.menu(b, 'Réécrire pour…', KINDS.filter((k) => !k.drums).map((k) => ({ label: k.name, action: () => { d.sel = null; if (this.do((q) => q.rewriteAs(this.AT, k.id, this.freeName(k.name)))) toast(`Copié sur une nouvelle piste : ${k.name}`, 3000); } })), 'Copie toute cette piste pour un autre instrument'),
      board: () => { this.p.keys = !this.p.keys; setPref({ keys: this.p.keys }); this.tools(); },
      mixer: () => this.mixer(), tuning: () => this.tuningDialog(d.cur.t), trcopy: () => this.do((q) => q.copyTrack(q.cur.t)), trup: () => this.do((q) => q.moveTrack(q.cur.t, -1)), trdown: () => this.do((q) => q.moveTrack(q.cur.t, 1)),
      trname: async () => { const s = await this.ask('Nom de la piste', '', d.track().name?.trim() || '', { max: 40 }); if (s) this.do((q) => q.renameTrack(q.cur.t, s)); },
      trdel: async () => { if (d.d.tracks.length < 2) { toast('Il faut garder au moins une piste'); return; } if (await confirmBox('Supprimer cette piste ?', `« ${d.track().name?.trim() || 'Piste'} » et toutes ses notes. Le bouton Annuler la remet.`, { ok: 'Supprimer', danger: true })) { d.sel = null; this.do((q) => q.deleteTrack(q.cur.t)); } },
      allt: () => { this._all = !this._all; this.draw(true); }, over: () => { p.over = !p.over; setPref({ over: p.over }); this.$('ov').hidden = !p.over; this.tools(); this.mark(); },
      // lecture
      speeds: () => this.menu(b, 'Vitesse d’écoute', [25, 50, 60, 70, 80, 90, 100, 110, 125, 150].map((v) => ({ icon: Math.round(hp.speed * 100) === v ? 'check' : undefined, label: `${v} %`, action: () => { hp.speed = v / 100; this.pl?.setSpeed(hp.speed); this.tools(); } }))),
      metro: () => { hp.metro = !hp.metro; if (this.pl) this.pl.metro = hp.metro; this.tools(); }, count: () => { hp.count = !hp.count; if (this.pl) this.pl.count = hp.count; this.tools(); }, loop: () => { hp.loop = !hp.loop; if (this.pl) this.pl.loop = hp.loop || !!this.pl.range; this.tools(); },
      midi: () => this.midiMenu(b), midib: () => this.midiMenu(b), rec: () => this.startRec(), exps: () => this.menu(b, 'Exporter', [{ icon: 'download', label: 'Guitar Pro (.gp)', action: () => this.export('gp') }, { icon: 'download', label: 'MIDI (.mid)', action: () => this.export('mid') }, { icon: 'download', label: 'Audio (.wav), avec les sons de MusiMix', action: () => this.export('wav') }], 'Pour imprimer ou faire un PDF : flèche retour, puis menu « … »'),
    };
    A[a]?.();
  }

  zoom(k) { this.p.scale = Math.max(0.6, Math.min(2, Math.round((this.p.scale + k) * 10) / 10)); setPref({ scale: this.p.scale }); this.draw(true); }
  step(a) { const d = this.doc, t = d.cur.t; if (this.pl?.playing) this.pl.pause(); d.sel = null; if (!d[a]()) return; this.draw(t !== d.cur.t); this.later(); if (this.plKey !== this.soundKey()) this.makePlayer(); }
  tuplet(n, k) { this.do((q) => { if (!q.beat().notes.length && !(q.beat().tupletnumerator > 0)) q.toRest(this.p.dur, 0); return q.tuplet(n, k); }); }

  copy(quiet = false) {
    const d = this.doc, whole = d.whole();
    this.clip = { beats: d.copyBeats(), bars: whole ? d.copyBars(d.sel.a[0], d.sel.z[0]) : null };
    if (!quiet) toast(whole ? `${this.clip.bars.bars.length} mesure${this.clip.bars.bars.length > 1 ? 's' : ''} copiée${this.clip.bars.bars.length > 1 ? 's' : ''}` : d.sel ? 'Sélection copiée' : 'Temps copié');
  }
  paste() {
    const d = this.doc, c = this.clip; if (!c) { toast('Rien à coller : copie d’abord une sélection'); return; }
    if (d.sel) { d.go(d.sel.a[0], d.sel.a[1]); d.sel = null; }
    // mesures entières au début d'une mesure, même genre de piste : tel quel ; sinon par la hauteur des notes
    if (c.bars && d.cur.i === 0 && c.bars.kind === d.kind() && (c.bars.drums || c.bars.strings <= d.tuning().length || !c.bars.strings)) this.do((q) => q.paste(c.bars)); else this.do((q) => q.pasteBeats(c.beats));
  }

  barMenu(btn) {
    const d = this.doc, [a, z] = this.span(), one = a === z, w = one ? `la mesure ${a + 1}` : `les mesures ${a + 1} à ${z + 1}`, c = this.clip?.bars;
    openMenu(btn, [
      { head: one ? `Mesure ${a + 1}` : `Mesures ${a + 1} à ${z + 1}` },
      { icon: 'plus', label: 'Ajouter une mesure avant', action: () => { d.sel = null; this.do((q) => { q.insertBars(a, 1); q.go(a, 0); }); } },
      { icon: 'plus', label: 'Ajouter 4 mesures après', action: () => { d.sel = null; this.do((q) => { q.insertBars(z + 1, 4); q.go(z + 1, 0); }); } },
      '-',
      { icon: 'grid', label: `Sélectionner ${w}`, action: () => { d.selBars(a, z); this.tools(); this.mark(); } },
      { icon: 'layers', label: `Copier ${w} (cette piste)`, action: () => { const s = d.sel; d.selBars(a, z); this.copy(); d.sel = s; } },
      c && { icon: 'download', label: `Coller ici (${c.bars.length} mesure${c.bars.length > 1 ? 's' : ''}, remplace)`, action: () => { d.sel = null; d.go(a, 0); this.paste(); } },
      { icon: 'loop', label: `Répéter ${w} juste après (toutes les pistes)`, action: () => { d.sel = null; this.do((q) => q.duplicate(a, z)); } },
      '-',
      { icon: 'close', label: `Vider ${w} (cette piste)`, action: () => { d.sel = null; this.do((q) => q.clearBars(a, z)); } },
      { icon: 'trash', danger: true, label: `Supprimer ${w} (toutes les pistes)`, action: () => { d.sel = null; this.do((q) => q.deleteBars(a, z)); } },
    ]);
  }

  sigMenu(btn, a) { this.menu(btn, 'Signature', ['4/4', '3/4', '2/4', '6/8', '12/8', '5/4', '7/8', '9/8', '6/4', '3/8', '5/8', '2/2'].map((s) => ({ label: s, action: () => { const [n, k] = s.split('/').map(Number); this.do((q) => q.signature(a, n, k)); } })), 'Jusqu’au prochain changement. Une mesure plus courte coupe ce qui dépasse.'); }

  mainMenu(btn) {
    const d = this.doc;
    openMenu(btn, [
      { icon: 'edit', label: 'Titre et artiste…', action: async () => {
        const { done } = dialog(`<form class="dlg"><h2>Titre et artiste</h2><label class="field">Titre<input type="text" name="t" value="${esc(d.d.title)}" required></label><label class="field">Artiste<input type="text" name="a" value="${esc(d.d.artist)}"></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Enregistrer</button></div></form>`, { onOpen: (x, close) => x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ title: e.target.t.value.trim(), artist: e.target.a.value.trim() }); }) });
        const r = await done; if (r?.title) { this.do((q) => q.edit(() => { Object.assign(q.d, r); })); this.$('title').textContent = r.title; this.draw(true); }
      } },
      innerWidth <= 960 && { icon: 'textsize', label: this.p.layout === 'tab' ? 'Afficher aussi la portée' : 'Tablature seule', action: () => this.el.querySelector(`[data-lay="${this.p.layout === 'tab' ? 'both' : 'tab'}"]`).click() },
      { icon: 'plus', label: 'Agrandir', action: () => this.zoom(0.1) }, { icon: 'search', label: 'Réduire', action: () => this.zoom(-0.1) },
      { icon: 'list', label: this.showAll ? 'Une seule piste à l’écran' : 'Afficher toutes les pistes', action: () => this.act('allt') },
      { icon: 'download', label: 'Exporter…', action: () => this.act('exps', btn) },
      { icon: 'info', label: 'Raccourcis du clavier', action: () => dialog(`<div class="dlg"><h2>Raccourcis du clavier</h2><ul class="te-keys">${[['Flèches', 'temps et corde (Maj : sélectionner)'], ['0 à 9', 'case (1 puis 2 = case 12)'], ['+ et −', 'plus court, plus long'], ['. T R', 'pointée, triolet, silence'], ['Suppr', 'effacer'], ['Inser', 'insérer un temps'], ['Ctrl+Suppr', 'retirer le temps'], ['L H S B V P X', 'liée, hammer, slide, bend, vibrato, palm mute, étouffée'], ['G A', 'ornement, accord'], ['Maj+↑ ↓', 'transposer d’un demi-ton'], ['Alt+↑ ↓', 'changer de corde'], ['W', 'voix suivante'], ['Espace', 'écouter ou arrêter'], ['M', 'métronome'], ['Ctrl+Z Y', 'annuler, rétablir'], ['Ctrl+C X V A', 'copier, couper, coller, tout'], ['Page ↑ ↓', 'mesure précédente, suivante']].map(([k, v]) => `<li><kbd>${k}</kbd> ${v}</li>`).join('')}</ul><div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`) },
    ]);
  }

  // ───────────────────────── boîtes
  /** Bend ou barre de vibrato : forme, hauteur, dessin. */
  async curveDialog(what) {
    const d = this.doc, L = CURVES[what]; if (!d.picked().some((x) => x.notes?.length)) { toast('Pose d’abord une note'); return; }
    const x = d.beat(), cur = what === 'bend' ? (d.note() || x.notes?.[0])?.bendtype : x.whammybartype, pts = what === 'bend' ? (d.note() || x.notes?.[0])?.bendpoints : x.whammybarpoints, big = pts?.length ? Math.max(...pts.map((q) => Math.abs(q.value))) : 4;
    const { done } = dialog(`<form class="dlg te-curve"><h2>${what === 'bend' ? 'Bend' : 'Vibrato mécanique'}</h2><svg viewBox="0 0 240 110" aria-hidden="true"></svg><label class="field">Forme<select name="t">${L.map((q) => `<option value="${q[0]}"${q[0] === cur ? ' selected' : ''}>${q[1]}</option>`).join('')}</select></label><label class="field">Hauteur<select name="a">${AMOUNT.filter((q) => what === 'whammy' || q[0] <= 12).map((q) => `<option value="${q[0]}"${q[0] === big ? ' selected' : ''}>${q[1]}</option>`).join('')}</select></label>${what === 'whammy' ? `<label class="field">Sens<select name="s"><option value="-1">Vers le grave</option><option value="1"${pts?.some((q) => q.value > 0) ? ' selected' : ''}>Vers l’aigu</option></select></label>` : ''}<div class="actions">${cur ? '<button type="button" class="btn ghost" data-close="off">Enlever</button>' : ''}<button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, {
      onOpen: (q, close) => {
        const f = q.querySelector('form'), get = () => { const t = L.find((z) => z[0] === +f.t.value), a = +f.a.value * (f.s ? +f.s.value : 1); return { type: t[0], pts: t[2](a) }; };
        const show = () => { const P = get().pts, mx = Math.max(4, ...P.map((z) => Math.abs(z[1]))), neg = P.some((z) => z[1] < 0), y = (v) => (neg ? 20 - (v / mx) * 70 : 90 - (v / mx) * 70); q.querySelector('svg').innerHTML = `<path d="M10 ${y(0)}H230" stroke="currentColor" opacity=".25"/><path d="M${P.map((z) => `${10 + (z[0] / 60) * 220} ${y(z[1])}`).join('L')}" fill="none" stroke="var(--playhead)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`; };
        f.addEventListener('input', show); show(); f.addEventListener('submit', (e) => { e.preventDefault(); close(get()); });
      } });
    const r = await done; if (r === 'off') this.do((q) => q.curve(what, 0, [])); else if (r) this.do((q) => q.curve(what, r.type, r.pts));
  }

  /** Accord : nom, diagrammes proposés, et au besoin les notes écrites. */
  async chordDialog() {
    const D = await import('../diagrams.js'), { nameChord } = await import('../midi-input.js'); await D.loadChordDb();
    const d = this.doc, T = d.tuning().join(), inst = { '64,59,55,50,45,40': 'guitar', '69,64,60,67': 'ukulele', '43,38,33,28': 'bass' }[T] || null;
    const guess = d.chordName() || nameChord((d.beat()?.notes || []).map((n) => d.pitch(n))) || '';
    const { done } = dialog(`<form class="dlg te-chord"><h2>Accord</h2><label class="field">Nom<input type="text" name="n" value="${esc(guess)}" placeholder="Am7, D/F#, Gsus4…" autocomplete="off" autocapitalize="characters" spellcheck="false"></label><div class="te-vs" data-r="vs"></div>${inst ? '<label class="check"><input type="checkbox" name="w"> Écrire aussi les notes de l’accord</label>' : '<p class="note">Avec cet instrument ou cet accordage : le nom seul, sans diagramme.</p>'}<div class="actions">${d.chordName() ? '<button type="button" class="btn ghost" data-close="off">Enlever</button>' : ''}<button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, {
      onOpen: (q, close) => {
        const f = q.querySelector('form'), box = q.querySelector('[data-r="vs"]'); let k = 0, V = [];
        const show = () => { const n = f.n.value.trim(); V = inst && n ? D.voicings(n, inst) : []; k = Math.min(k, Math.max(0, V.length - 1)); box.innerHTML = V.map((_, i) => `<button type="button" class="te-v${i === k ? ' on' : ''}" data-v="${i}">${D.fretboardSVG(n, inst, i)}</button>`).join(''); };
        f.n.addEventListener('input', () => { k = 0; show(); }); box.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { k = +b.dataset.v; show(); } }); show();
        f.addEventListener('submit', (e) => { e.preventDefault(); const n = f.n.value.trim(); close(n ? { n, v: V[k] || null, w: !!f.w?.checked } : 'off'); });
      } });
    const r = await done; if (r === 'off') this.do((q) => q.setChord('')); else if (r) { d.sel = null; this.do((q) => q.setChord(r.n, r.v, r.w, this.p.dur, this.p.dots), { hear: r.w }); }
  }

  /** Barré à une case choisie. */
  async barreDialog(f) {
    const { done } = dialog(`<form class="dlg"><h2>Barré</h2><div class="te-two"><label class="field">Case<input name="f" type="number" min="1" max="24" value="${f}" required></label><label class="field">Sorte<select name="s"><option value="1">Grand barré</option><option value="2">Demi-barré</option></select></label></div><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Écrire</button></div></form>`, { onOpen: (q, close) => q.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ f: +e.target.f.value, s: +e.target.s.value }); }) });
    const r = await done; if (r) this.do((q) => q.barre(r.s, r.f));
  }

  // ───────────────────────── largeur des mesures
  /** Lignes et largeurs telles qu'affichées ; rien si une mesure n'est pas dessinée. */
  shown() {
    const rows = [], widths = []; let y = null;
    for (let b = 0; b < this.doc.count; b++) { const q = this.boxes(b); if (!q) return null; if (y === null || Math.abs(q.real.y - y) > 2) { rows.push(0); y = q.real.y; } const first = !rows[rows.length - 1]; rows[rows.length - 1]++; widths.push(q.real.w - (first ? this.headW(q) : 0)); }
    return { rows, widths };
  }
  /** Place prise par la clé, l'armure et la signature en début de ligne : elle ne s'étire pas avec la mesure. */
  headW(q) {
    const B = q.tab.beats[0]; if (!B) return 0; const off = (B.onNotesX || B.visualBounds.x + B.visualBounds.w / 2) - q.real.x, whole = q.tab.beats.length === 1 && !B.beat.notes.length;
    return Math.max(0, Math.min(q.real.w * 0.7, whole ? 2 * off - q.real.w : off - 18 * this.p.scale));
  }
  /** Poignée entre deux mesures : l'une prend la place de l'autre. */
  dragWidth(e, el) {
    e.preventDefault(); e.stopPropagation(); if (this.pl?.playing) this.pl.pause();
    const b = +el.dataset.w, sh = this.shown(), qa = this.boxes(b), qp = b && this.boxes(b - 1), A = { w: qa.real.w - (!qp || Math.abs(qp.real.y - qa.real.y) > 2 ? this.headW(qa) : 0) }, B = this.boxes(b + 1).real, all = A.w + B.w, min = Math.min(28, all / 4), x0 = e.clientX, l0 = parseFloat(el.style.left); let dx = 0;
    el.setPointerCapture(e.pointerId); el.classList.add('on');
    const move = (v) => { dx = Math.max(min - A.w, Math.min(B.w - min, v.clientX - x0)); el.style.left = `${l0 + dx}px`; };
    const end = (v) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); this._skip = performance.now();
      if (v.type === 'pointercancel' || Math.abs(dx) < 2) { this.mark(); return; }
      this.do((q) => { let wa = q.width(b), wb = q.width(b + 1); if (!q.d.page && sh) { let k = 0, r = 0; while (k + sh.rows[r] <= b) k += sh.rows[r++]; const m = sh.widths.slice(k, k + sh.rows[r]).reduce((s, w) => s + w, 0) / sh.rows[r]; wa = sh.widths[b] / m; wb = sh.widths[b + 1] / m; } const s = wa + wb; q.setWidths([[b, (s * (A.w + dx)) / all], [b + 1, (s * (B.w - dx)) / all]], sh); }, { hear: false });
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }

  /** Accélérer ou ralentir. */
  async rampDialog(a, z) {
    const d = this.doc, now = d.tempoAt(a), opt = (k) => d.d.masterbars.map((_, i) => `<option value="${i}"${i === k ? ' selected' : ''}>${i + 1}</option>`).join('');
    const { done } = dialog(`<form class="dlg"><h2>Tempo progressif</h2><div class="te-two"><label class="field">De la mesure<select name="a">${opt(a)}</select></label><label class="field">À la fin de la mesure<select name="z">${opt(z > a ? z : Math.min(d.count - 1, a + 1))}</select></label><label class="field">Tempo de départ<input name="f" type="number" min="20" max="400" step="any" value="${now}" required></label><label class="field">Tempo d’arrivée<input name="t" type="number" min="20" max="400" step="any" value="${Math.round(now * 0.75)}" required></label></div><p class="note">Le tempo change un peu à chaque temps, puis garde le tempo d’arrivée.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, { onOpen: (q, close) => q.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; close({ a: Math.min(+f.a.value, +f.z.value), z: Math.max(+f.a.value, +f.z.value), f: +f.f.value, t: +f.t.value }); }) });
    const r = await done; if (r) this.do((q) => q.ramp(r.a, r.z, r.f, r.t));
  }

  /** Gamme : trouvée d'après les notes, ou choisie. */
  async scaleDialog() {
    const d = this.doc, L = d.findScales(), s = this.scale || L[0] || { root: 0, id: 'maj' }, nm = (q) => `${NOTE[q.root]} ${SCALES.find((x) => x.id === q.id).name}`;
    const { done } = dialog(`<form class="dlg"><h2>Gamme</h2>${L.length ? `<p class="note">D’après les notes ${d.sel ? 'sélectionnées' : 'de la piste'} :</p><div class="te-sg">${L.map((q, i) => `<button type="button" class="btn small" data-g="${i}">${nm(q)} <small>${Math.round(q.ratio * 100)} %</small></button>`).join('')}</div>` : ''}<div class="te-two"><label class="field">Tonique<select name="r">${NOTE.map((n, i) => `<option value="${i}"${i === s.root ? ' selected' : ''}>${n}</option>`).join('')}</select></label><label class="field">Gamme<select name="g">${SCALES.map((q) => `<option value="${q.id}"${q.id === s.id ? ' selected' : ''}>${q.name}</option>`).join('')}</select></label></div><p class="note">Ses notes s’affichent sur ${d.kind() === 'strings' ? 'le manche' : 'le clavier'}, la tonique en plus foncé.</p><div class="actions">${this.scale ? '<button type="button" class="btn ghost" data-close="off">Masquer</button>' : ''}<button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Afficher</button></div></form>`, { onOpen: (q, close) => { q.querySelector('.te-sg')?.addEventListener('click', (e) => { const b = e.target.closest('[data-g]'); if (b) close(L[+b.dataset.g]); }); q.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ root: +e.target.r.value, id: e.target.g.value }); }); } });
    const r = await done; if (!r) return; this.scale = r === 'off' ? null : { root: r.root, id: r.id }; this.tools();
  }

  async lyricsDialog() {
    const d = this.doc, was = d.lyricsFrom();
    const { done } = dialog(`<form class="dlg"><h2>Paroles à partir d’ici</h2><label class="field">Couplet<select name="l">${[1, 2, 3, 4, 5].map((k) => `<option value="${k - 1}">Ligne ${k}</option>`).join('')}</select></label><label class="field">Une syllabe par note<textarea name="x" rows="5" placeholder="Dans- le port d’Am- ster- dam">${esc(was)}</textarea></label><p class="note">Un espace ou un tiret passe à la note suivante ; « _ » laisse une note sans syllabe.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, { onOpen: (q, close) => { const f = q.querySelector('form'); f.l.addEventListener('change', () => { f.x.value = d.lyricsFrom(+f.l.value); }); f.addEventListener('submit', (e) => { e.preventDefault(); close({ x: f.x.value, l: +f.l.value }); }); } });
    const r = await done; if (r) this.do((q) => q.lyrics(r.x, r.l));
  }

  /** Mixage : son, volume, panoramique, couper et seul, enregistrés dans le fichier. */
  mixer() {
    const d = this.doc;
    const row = (t, i) => {
      const I = t.playbackinfo, drum = !!t.staves[0].ispercussion, G = soundChoices(drum), cur = d.d.sounds?.[i] || (drum ? this.pl?.kit || 'drums' : instrumentForProgram(I.program)), base = cur.split('@')[0];
      return `<div class="te-mx" data-i="${i}"><b>${esc(t.name?.trim() || `Piste ${i + 1}`)}</b><button type="button" class="tabp-ms${I.ismute ? ' on' : ''}" data-m="ismute" aria-pressed="${!!I.ismute}" aria-label="Couper">M</button><button type="button" class="tabp-ms${I.issolo ? ' on' : ''}" data-m="issolo" aria-pressed="${!!I.issolo}" aria-label="Seul">S</button>
        <select class="sel-sm" data-m="snd" aria-label="Son">${G.map((g) => `<optgroup label="${esc(g.group)}">${g.items.map((x) => `<option value="${esc(x.id)}"${x.id === base ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>`).join('')}</select>${satSlider(cur, 'data-m="sat"')}
        <label>Volume<input type="range" min="0" max="16" step="1" value="${I.volume ?? 13}" data-m="volume"></label><label>Gauche / droite<input type="range" min="0" max="16" step="1" value="${I.balance ?? 8}" data-m="balance"></label></div>`;
    };
    dialog(`<div class="dlg te-mixer"><h2>Mixage</h2><div data-r="rows">${d.d.tracks.map(row).join('')}</div><div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`, {
      onOpen: (q) => {
        const box = q.querySelector('[data-r="rows"]'), at = (e) => +e.target.closest('[data-i]').dataset.i, again = () => { box.innerHTML = d.d.tracks.map(row).join(''); };
        box.addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.m; if (!k) return; const i = at(e); this.do((x) => x.setMix(i, { [k]: !d.d.tracks[i].playbackinfo[k] })); again(); });
        box.addEventListener('input', (e) => { if (e.target.dataset.m === 'sat') e.target.closest('label').querySelector('output').textContent = e.target.value; });
        box.addEventListener('change', (e) => {
          const k = e.target.dataset.m, i = at(e);
          if (k === 'snd') { const id = e.target.value, gm = INSTRUMENTS.find((x) => x.id === id)?.gm?.[0]; this.do((x) => (gm !== undefined && instrumentForProgram(gm) === id ? x.setSound(i, gm, null) : x.setSound(i, null, id))); again(); }
          else if (k === 'sat') { const I = d.d.tracks[i].playbackinfo, own = instrumentForProgram(I.program), s = satOf(d.d.sounds?.[i] || own), id = withSat(s.base, e.target.value); this.do((x) => x.setSound(i, null, id === own ? null : id), { hear: true }); } else if (k) this.do((x) => x.setMix(i, { [k]: +e.target.value }));
        });
      } });
  }

  freeName(n) { const L = this.doc.d.tracks.map((t) => t.name); if (!L.includes(n)) return n; let k = 2; while (L.includes(`${n} ${k}`)) k++; return `${n} ${k}`; }

  async tuningDialog(t) {
    const d = this.doc, T = d.tuning(t), L = TUNINGS[familyOf(T)], cur = L.findIndex((x) => x[1].join() === T.join());
    const { done } = dialog(`<form class="dlg"><h2>Accordage et capo</h2><label class="field">Accordage<select name="k">${cur < 0 ? '<option value="-1" selected>Celui du fichier</option>' : ''}${L.map((x, i) => `<option value="${i}"${i === cur ? ' selected' : ''}>${esc(x[0])}</option>`).join('')}</select></label><label class="field">Capo (case, 0 = sans)<input name="c" type="number" min="0" max="12" value="${d.staff(t).capo || 0}"></label><p class="note">Les numéros de case ne changent pas : c’est la hauteur des notes qui change.</p><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Appliquer</button></div></form>`, { onOpen: (x, close) => x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ k: +e.target.k.value, c: Math.max(0, Math.min(12, +e.target.c.value || 0)) }); }) });
    const r = await done; if (r) this.do((q) => q.setTuning(t, r.k < 0 ? T : L[r.k][1], r.c));
  }

  /** Petite question ; null si annulé. */
  async ask(title, label, val, { num = null, max = 80, empty = false } = {}) {
    const { done } = dialog(`<form class="dlg"><h2>${esc(title)}</h2><label class="field">${esc(label || title)}<input name="v" value="${esc(val)}" ${num ? `type="number" min="${num[0]}" max="${num[1]}" step="any"` : `type="text" maxlength="${max}"`} ${empty ? '' : 'required'}></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Valider</button></div></form>`, {
      onOpen: (x, close) => { x.querySelector('input').select(); x.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); close({ v: e.target.v.value.trim() }); }); } });
    const r = await done; return r ? r.v : null;
  }

  // ───────────────────────── clavier MIDI
  /** Déjà autorisé une fois : le clavier se connecte tout seul à l'ouverture, et dès qu'on le branche. */
  async autoMidi() {
    try {
      if (!navigator.requestMIDIAccess || this.p.midiOff || (await navigator.permissions?.query({ name: 'midi' }))?.state !== 'granted') return;
      const { midi } = await import('../midi-input.js'); await midi.enable(); if (this.closed || this._midi) return;
      const go = () => { if (this.closed) { midi.removeEventListener('devices', go); return; } if (midi.devices.length && !this._midi && !this.p.midiOff) this.toggleMidi(true); };
      this._plug = () => midi.removeEventListener('devices', go); midi.addEventListener('devices', go); go();
    } catch { /* pas de MIDI ici */ }
  }
  async toggleMidi(auto = false) {
    if (this._midi) { this.midiOff(); this.p.midiOff = true; setPref({ midiOff: true }); this.tools(); toast('Clavier MIDI coupé'); return; }
    try {
      const { midi } = await import('../midi-input.js'); await midi.enable(); if (this.closed || this._midi) return;
      const held = new Set(), on = (e) => this.midiNote(e.detail.note, held, e.detail), off = (e) => { held.delete(e.detail.note); if (this.rec) this.rec.up(this.recKey(e.detail.note), performance.now()); if (!held.size) this._mdone = true; };
      // pédale : un silence (pas à pas)
      const ped = (e) => { if (e.detail.down && !held.size && !this.rec && !document.querySelector('dialog[open], .menu')) { if (this._mdone && !this.doc.isDrums()) this.stepOn(); this._mdone = false; this.act('rest'); } };
      const dev = () => this.tools();
      midi.addEventListener('noteon', on); midi.addEventListener('noteoff', off); midi.addEventListener('sustain', ped); midi.addEventListener('devices', dev);
      this._midi = { midi, on, off, ped, dev }; this._mdone = false; if (this.p.midiOff) { this.p.midiOff = false; setPref({ midiOff: false }); } this.tools();
      toast(midi.devices.length ? `${midi.devices.join(', ')} connecté : joue, les notes s’écrivent. Bouton « Jouer en rythme » pour jouer au métronome.` : 'MIDI prêt : branche le clavier en USB', auto ? 3500 : 6000);
    } catch (e) { toast(explain(e), 6000); }
  }
  midiOff() { this.stopRec(false); const m = this._midi; if (!m) return; for (const [k, f] of [['noteon', m.on], ['noteoff', m.off], ['sustain', m.ped], ['devices', m.dev]]) m.midi.removeEventListener(k, f); this._midi = null; }
  /** Éléments de batterie électronique ramenés à ceux du pavé. */
  drumKey(n) { const k = { 40: 38, 35: 36, 26: 46, 22: 42, 59: 51, 50: 48, 58: 43, 41: 43 }[n] || n; return DRUMS.some((x) => x[1] === k) ? k : null; }
  recKey(n) { return this.doc.isDrums() ? this.drumKey(n) : n; }
  /** Fait entendre une note jouée. */
  monitor(n, vel) {
    const d = this.doc, pl = this.pl; if (this.p.mute || !pl?.mix[d.cur.t]) return;
    pl.note({ t: 0, d: 0.8, pitch: n, vel: 0.3 + 0.6 * (vel ?? 0.6), tr: d.cur.t, prog: d.track().playbackinfo.program, drum: d.isDrums(), bends: [] }, pl.ctx.currentTime, 10);
  }
  /** Pas à pas : avance de la durée écrite, avec une nouvelle mesure à la fin. */
  stepOn() { const d = this.doc, p = this.p; if (d.cur.b === d.count - 1 && d.cur.i === d.beats().length - 1) d.edit(() => { d.addBarsRaw(1); return true; }); d.right(p.dur, p.dots); }
  midiNote(n, held, { vel, ts } = {}) {
    if (this.closed || document.querySelector('dialog[open], .menu')) return;
    if (this.rec) { const k = this.recKey(n); if (k != null) { this.rec.down(k, ts); this.monitor(k, vel); this.lit(k); } return; }
    const d = this.doc, p = this.p; d.sel = null;
    if (!held.size && this._mdone) this.stepOn();
    this._mdone = false; const first = !held.size; held.add(n);
    if (d.isDrums()) { const k = this.drumKey(n); if (k != null) this.drum(k, false); return; }
    if (!first && this._mrev === d.rev) d.undo();
    if (d.kind() === 'notes' && d.track().staves.length > 1 && p.split !== false) {
      if (first) { const x = d.beat(); this._mt = [d.cur.b, d.startOf(), x?.duration, x?.dots]; this._H0 = { ...(this._H ||= { r: 67, l: 48 }) }; }
      this._H = { ...this._H0 }; const L = d.constructor.hands([...held].map((q) => ({ p: q })), this._H);
      this.do((q) => q.playHands(L, this._mt[0], this._mt[1], p.dur, p.dots));
    } else this.do((q) => q.playIn([...held], p.dur, p.dots));
    this._mrev = d.rev; this.monitor(n, vel);
  }
  lit(n) { const k = this.$('pad').querySelector(`.te-k[data-p="${n}"], .te-d[data-n="${n}"]`); if (!k) return; k.classList.add('hit'); setTimeout(() => k.classList.remove('hit'), 180); }

  /** Jouer en rythme : décompte, métronome, puis écriture. */
  async startRec() {
    if (this.rec) { this.stopRec(); return; }
    if (!this._midi) { await this.toggleMidi(); if (!this._midi) return; }
    if (!this._midi.midi.devices.length) { toast('Branche d’abord ton clavier en USB', 4000); return; }
    const d = this.doc; if (this.pl?.playing) this.pl.pause(); d.sel = null; d.go(d.cur.b, 0);
    if (!this.pl || this.plKey !== this.soundKey()) await this.makePlayer();
    try { await this.pl.load(); } catch (e) { toast(explain(e), 4000); return; } if (this.closed) return;
    const { MidiTake } = await import('../midi-take.js'), r = this.rec = new MidiTake(this.pl, d, d.cur.b, this.hp.speed), b0 = d.cur.b;
    let box = this.el.querySelector('.te-rec'); if (!box) { box = document.createElement('div'); box.className = 'te-rec'; box.innerHTML = '<b></b><span></span><button type="button" class="btn small" data-a="rec">Terminer</button>'; this.el.append(box); }
    box.hidden = false; const say = (x, y, c) => { box.querySelector('b').textContent = x; box.querySelector('span').textContent = y; box.classList.toggle('go', c); };
    r.addEventListener('step', ({ detail: e }) => { if (e.count) say(e.count, 'Prépare-toi…', false); else { say('●', `Mesure ${b0 + e.bar + 1}, temps ${e.beat}`, true); if (b0 + e.bar < d.count && d.cur.b !== b0 + e.bar) { d.go(b0 + e.bar, 0); this.mark(true); } } });
    this.tools(); await r.start();
  }
  /** Fin de la prise. write : l'écrit sur la partition. */
  stopRec(write = true) {
    const r = this.rec; if (!r) return; const N = r.stop(); this.rec = null; const box = this.el.querySelector('.te-rec'); if (box) box.hidden = true;
    if (this.closed) return; this.doc.go(r.b0, 0); this._mdone = false;
    if (!write || !N.length) { this.tools(); this.mark(true); if (write) toast('Aucune note reçue du clavier', 3500); return; }
    this.take = { N, b0: r.b0, t: this.doc.cur.t, st: this.doc.cur.st, v: this.doc.cur.v }; this.writeTake();
  }
  writeTake() { const k = this.take; let n = 0; this.do((q) => { n = q.writeTake(k.N, k.b0, { grid: this.p.grid || 'auto', split: this.p.split !== false }); return n > 0; }); k.rev = this.doc.rev; if (n) toast(`${n} note${n > 1 ? 's' : ''} écrite${n > 1 ? 's' : ''}. Rythme pas juste ? Clavier MIDI → Rythme écrit`, 5000); }
  /** Change la finesse du rythme ; la dernière prise est réécrite si rien n'a bougé depuis. */
  setGrid(g) {
    this.p.grid = g; setPref({ grid: g }); const k = this.take, d = this.doc;
    if (k && k.rev === d.rev && d.past.length) { d.undo(); Object.assign(d.cur, { t: k.t, st: k.st, v: k.v }); d.go(k.b0, 0); this.writeTake(); } else this.tools();
  }
  midiMenu(b) {
    const p = this.p, on = !!this._midi, L = this._midi?.midi.devices || [], two = this.doc.track().staves.length > 1, ck = (c) => (c ? 'check' : undefined);
    this.menu(b, on ? (L.length ? L.join(', ') : 'Aucun clavier branché') : 'Clavier MIDI', [
      ...(on ? [{ icon: 'rec', label: 'Jouer en rythme (métronome)', action: () => this.startRec() }, '-'] : [{ icon: 'check', label: 'Connecter le clavier', action: () => this.toggleMidi() }]),
      ...(on ? [...[['auto', 'Rythme écrit : automatique'], ['8', 'Rythme écrit : noires et croches'], ['16', 'Rythme écrit : jusqu’aux doubles'], ['3', 'Rythme écrit : triolets']].map(([g, l]) => ({ icon: ck((p.grid || 'auto') === g), label: l, action: () => this.setGrid(g) })), '-',
        ...(two ? [{ icon: ck(p.split !== false), label: 'Répartir entre les deux mains', action: () => { p.split = p.split === false; setPref({ split: p.split }); } }] : []),
        { icon: ck(!p.mute), label: 'Entendre les notes dans MusiMix', action: () => { p.mute = !p.mute; setPref({ mute: p.mute }); } }, { label: 'Couper le clavier', action: () => this.toggleMidi() }] : []),
    ], on ? 'Pas à pas : choisis la durée, puis joue. La pédale écrit un silence.' : 'Branche ton piano, ton clavier ou ta batterie en USB');
  }

  // ───────────────────────── exports
  async export(kind) {
    const d = this.doc, AT = this.AT, name = (d.d.title || 'tablature').replace(/[\\/:*?"<>|]/g, ' ');
    try {
      let blob;
      if (kind === 'gp') blob = new Blob([d.file(AT)], { type: 'application/octet-stream' });
      if (kind === 'mid') { const f = new AT.midi.MidiFile(); new AT.midi.MidiFileGenerator(d.score(AT), new AT.Settings(), new AT.midi.AlphaSynthMidiFileHandler(f, true)).generate(); blob = new Blob([f.toBinary()], { type: 'audio/midi' }); }
      if (kind === 'wav') { toast('Calcul de l’audio…', 120000); const { renderWav } = await import('../tabs-player.js'), sc = d.score(AT); blob = await renderWav(scoreEvents(AT, sc), sc, d.d.sounds || {}); }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${name}.${kind}`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
      toast(`${name}.${kind} exporté`, 3000);
    } catch (e) { console.error(e); toast(`Export impossible : ${explain(e)}`, 6000); }
  }

  onKey(e) {
    if (!this.doc || e.target.closest?.('input, select, textarea') || document.querySelector('dialog[open], .menu')) return;
    if (this.rec) { if (e.key === ' ' || e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); this.stopRec(e.key !== 'Escape'); } return; }
    const k = e.key, l = k.toLowerCase(), d = this.doc, ctrl = e.ctrlKey || e.metaKey, kind = d.kind(); let a = null;
    if (ctrl) { a = { z: e.shiftKey ? 'redo' : 'undo', y: 'redo', c: 'copy', x: 'cutb', v: 'paste', delete: 'rem' }[l]; if (l === 'a') { e.preventDefault(); d.selBars(0, d.count - 1); this.tools(); this.mark(); return; } if (!a) return; } else if (e.altKey) { a = { ArrowUp: 's+', ArrowDown: 's-' }[k]; if (!a) return; } else if (e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown') && kind !== 'drums') a = k === 'ArrowUp' ? 't+1' : 't-1';
    else if (/^\d$/.test(k) || /^(Digit|Numpad)\d$/.test(e.code)) { // rangée du haut d'un clavier français comprise
      if (kind !== 'strings') return;
      const n = /^\d$/.test(k) ? +k : +e.code.slice(-1);
      e.preventDefault(); d.sel = null; const now = performance.now(), L = this._dig, f = L && now - L.t < 800 && L.rev === d.rev && L.n > 0 && L.n * 10 + n <= 29 ? L.n * 10 + n : n;
      if (f !== n) d.undo();
      this.do((q) => q.putFret(q.cur.s, f, this.p.dur, this.p.dots, false), { hear: d.cur.s }); this._dig = f !== n ? null : { n, t: now, rev: d.rev };
      return;
    } else {
      const M = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', PageUp: 'pgup', PageDown: 'pgdn' }[k];
      if (M) { e.preventDefault(); this.move(M, e.shiftKey && (M === 'left' || M === 'right')); return; }
      if (k === '+' || k === '-' || k === '=') { e.preventDefault(); const c = d.beat().notes.length ? d.beat().duration : this.p.dur, i = DURS.indexOf(c); this.act('d' + DURS[Math.max(0, Math.min(DURS.length - 1, (i < 0 ? 2 : i) + (k === '-' ? -1 : 1)))]); return; }
      a = { ' ': 'play', '.': 'dot', ';': 'dot', t: 'tup', r: 'rest', Delete: 'del', Backspace: 'del', Insert: 'ins', l: 'x-tie', h: 'x-hammer', s: 'x-slide', b: 'bend', v: 'x-vib', p: 'x-palm', x: 'x-dead', g: 'grace', a: 'chord', m: 'metro', w: `v${((d.cur.v + 1) % 4) + 1}`, Escape: 'unsel' }[k.length === 1 ? l : k];
      if (a && kind !== 'strings' && ['x-hammer', 'x-slide', 'bend', 'x-palm', 'x-dead'].includes(a)) return;
    }
    if (a) { e.preventDefault(); this.act(a, this.el.querySelector(`[data-a="${a}"]`) || this.$('pal')); }
  }

  async leave() { this.pl?.pause(); await this.save(); }

  close() {
    this.closed = true; this.save(); clearTimeout(this._sv); this.midiOff(); this._plug?.();
    document.removeEventListener('keydown', this._key); document.removeEventListener('visibilitychange', this._vis); if (this._up) window.removeEventListener('pointerup', this._up);
    this.pl?.destroy(); this.pl = null;
    try { this.api?.destroy(); } catch { /* */ }
    this.el?.remove();
  }
}
