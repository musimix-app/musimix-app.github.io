// MusiMix — le lecteur : paroles synchronisées, accords, mixage, options.

import { db } from '../db.js';
import { esc, icon, fmtTime, toast, openMenu, drag, debounce, dialog, confirmBox } from '../ui.js';
import { renderSheet, lyricLine, chordDisplay, songKey, uniqueChords } from '../render.js';
import { chordTimeline, sectionsOf, tokenize, repairChordLines, sectionLabelFr, fitToMarks } from '../sheet.js';
import { diagramSVG, voicings, chordFormula, loadChordDb, setSongShapes } from '../diagrams.js';
import { LyricsEditing } from './chord-edit.js';
import { ensureLevels, isEmptyStem } from '../levels.js';
import { prepStatus, STEM_KINDS, sortStems, exportPack, download, sepInfo, SEP_NAMES, useSeparation, deleteSeparation } from '../songs.js';
import { lowerBound } from '../engine.js';
import { keyName } from '../theory.js';
import { suggestCapo } from '../capo.js';
import { TakeRecorder } from '../take.js';
import { ScoreView, SCORE_EXT } from '../score.js';
import { AsciiTabView, isAsciiTab, applyRepeats } from '../asciitab.js';
import { pickFiles } from '../ui.js';
import { tip, qBtn, tour } from '../help.js';
import { improLayers, neckSvg, keysSvg, ALL_KEYS, keyLabelFr, SCALES } from '../impro.js';
import { parseKey, pcName } from '../theory.js';
import { encodeOpus, opusSupported } from '../opus.js';
import { encodeWav } from '../wav.js';
import { levelOf } from '../levels.js';
import { uid } from '../db.js';
import { surface, MCU } from '../surface.js';
import { midi, nameChord, matchesChord, noteName } from '../midi-input.js';
import { transposeChord } from '../theory.js';
import { SOUNDS, setSounds, playChord } from '../compose.js';
import { Learn } from '../learn.js';
import { PARTS, PART_STEMS, getPart, setPart, getPartMute, setPartMute, bassOf, bassSvg } from '../parts.js';
import { Concert } from '../concert.js';
import { openFxPanel, openFxPanelFor, autoAll } from './fx-panel.js';
import { fxActive, applyPresetFx } from '../fx.js';
import { explain } from '../audio-core.js';
import { ChordLive } from '../chordlive.js';
import { chordHitNotes, CHORD_STYLES } from '../accomp.js';
import { clickGrid } from '../drums.js';
import { RoadView, KitView, clickHtml } from './drums.js';

const INSTS = ['guitar', 'ukulele', 'bass', 'piano'];
const INST_NAMES = { guitar: 'Guitare', ukulele: 'Ukulélé', bass: 'Basse', piano: 'Piano' };
// sons proposés pour chaque instrument (banque MusiMix) ; ukulélé : la guitare nylon est la plus proche
const soundList = (inst) => (inst === 'piano' ? SOUNDS.piano : inst === 'bass' ? SOUNDS.bass : inst === 'ukulele' ? [...SOUNDS.guitar].sort((a) => (a[0] === 'nylon' ? -1 : 0)) : SOUNDS.guitar);

const MODE_NAMES = { lyrics: 'Paroles', stage: 'Scène', grid: 'Grille', score: 'Partition', road: 'Feuille de route', kit: 'Kit' };
const DRUM_MODES = ['road', 'kit']; // seulement dans la partie Batterie
const MODE_ICONS = { lyrics: 'lyrics', stage: 'stage', grid: 'grid', score: 'neck', road: 'list', kit: 'drum' };

export class PlayerView {
  constructor(app) {
    this.app = app;
    this.engine = app.engine;
    this.song = null;
    this.el = null;
    this.raf = 0;
    this.userScrollAt = 0;
    this.mode = 'lyrics';
    this.instrument = 'guitar';
    this.voicingIdx = {};
    // en direct, sur un appareil qui suit : son propre mixage, gardé sur cet appareil, sans toucher celui de la tablette
    this.saveSong = debounce(() => {
      if (!this.song) return;
      if (!this.ownMix) return db.putSong(this.song);
      try { localStorage.setItem('mm-mymix-' + this.song.id, JSON.stringify({ mix: this.song.mix, master: this.song.master })); } catch { /* */ }
      return db.putSong({ ...this.song, mix: this._sharedMix, master: this._sharedMaster });
    }, 600);
    this.editing = new LyricsEditing(this);
    if (window.Capacitor?.isNativePlatform?.()) import('../native-audio.js').then((m) => { this._na = m; }).catch(() => {});
    this._onTime = () => this.frame();
    this._onKey = (e) => this.onKey(e);
  }

  async open(song, ctx = {}) {
    this.song = song;
    this.ctx = ctx;
    this.ownMix = this.app.live?.role === 'follow';
    if (this.ownMix) {
      this._sharedMix = song.mix; this._sharedMaster = song.master;
      let mine = null;
      try { mine = JSON.parse(localStorage.getItem('mm-mymix-' + song.id) || 'null'); } catch { /* */ }
      // au départ, le mixage de la tablette ; ensuite le tien
      song.mix = mine?.mix || structuredClone(song.mix || {});
      song.master = mine?.master ?? song.master;
    }
    // lignes d'accords seules prises pour des paroles (« B /F# » mal reconnu avant) : réparées une fois
    if (song.doc && repairChordLines(song.doc)) db.putSong(song).catch(() => {});
    this._gsAuto = null; this._clock = null;
    const prefs = await this.app.prefs();
    this.prefsCache = prefs || {};
    this.prefsSnap = prefs;
    this.mode = prefs.viewMode === 'score' && !this.song?.score ? 'lyrics' : (prefs.viewMode || 'lyrics');
    this.fontSize = prefs.fontSize || null;
    this.showChords = prefs.showChords !== false;
    this.showBars = prefs.showBars === true; // désactivé par défaut (demande de Gabriel)
    this.midiOn = !!prefs.midi;
    this.r20On = prefs.r20 === true;
    this.r20Bank = 0;
    this.midiFollow = prefs.midiFollow !== false;
    midi.advanceNote = prefs.midiKey ?? null;
    song.prefs = { transpose: 0, audioPitch: false, rate: 1, offset: 0, capo: 0, ...(song.prefs || {}) };
    // instrument et son : retenus pour ce morceau ; sinon le dernier choisi ailleurs
    this.instrument = INSTS.includes(song.prefs.instrument) ? song.prefs.instrument : INSTS.includes(prefs.instrument) ? prefs.instrument : 'guitar';
    await loadChordDb();
    setSongShapes(song.doc?.meta?.shapes, song.doc?.meta?.piano);
    this.part = getPart();
    this.partMute = getPartMute();
    if (DRUM_MODES.includes(this.mode) && this.part !== 'drums') this.mode = 'lyrics';
    this.engine.setClick({ volume: 0.6, sub: 1, accent: true, pattern: 'all', ...(prefs.click || {}) });
    this.build();
    this.learn = this.app.isAdmin ? new Learn(this) : null;
    this.learn?.afterLyrics();
    this.concert = ctx.concert && ctx.setlist ? new Concert(this) : null;
    this.applyPartView(false);
    this.applyRail(); this.el.classList.toggle('hud-off', !this.hudOn());
    await this.loadAudio();
    if (!this.song) return; // quitté pendant le chargement
    song.playCount = (song.playCount || 0) + 1;
    song.lastPlayedAt = Date.now();
    // simple statistique d'écoute : ne rend pas cette copie « plus récente » pour la synchro
    // (sinon une copie ancienne pouvait écraser sur les autres appareils une séparation faite ailleurs)
    db.putSongRaw(this.ownMix ? { ...song, mix: this._sharedMix, master: this._sharedMaster } : song);
    document.addEventListener('keydown', this._onKey);
    this.setupMediaSession();
  }

  close() {
    this.engine.chordLive?.setOn(false);
    this.kit?.close(); this.kit = null; this.road = null;
    this.learn?.destroy(); this.learn = null;
    this.concert?.destroy(); this.concert = null;
    this.cancelDelay?.();
    if (this.take) { this.take.rec.cancel(); this.endTakeUi(); this.take = null; }
    this.stopMonitor();
    this.midiStop(false);
    this.scoreView?.destroy(); this.scoreView = null;
    this.r20Stop(false);
    this._barRO?.disconnect();
    this.exitFullStage();
    this.editing.on = false;
    document.querySelector('.drop-mark')?.remove();
    document.removeEventListener('keydown', this._onKey);
    this.engine.removeEventListener('time', this._onTime);
    for (const [ev, fn] of Object.entries({ ...(this._engineH || {}), ...(this._hints || {}) })) this.engine.removeEventListener(ev, fn);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('mmx-mic-free', this._onMicFree);
    clearTimeout(this.autoNext);
    cancelAnimationFrame(this.raf);
    clearInterval(this.meterTimer);
    this.engine.unload();
    this.releaseWake();
    this.el?.remove();
    this.el = null;
    this.song = null;
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  }

  // ─────────────────────────────────────────────────────── construction ──

  build() {
    const s = this.song;
    const el = document.createElement('section');
    el.className = 'view player' + (localStorage.getItem('mmx-work') === '1' ? ' work' : ' play-mode');
    el.innerHTML = `
      <header class="topbar">
        <button class="icon-btn" data-act="back" aria-label="Retour à la bibliothèque">${icon('back')}</button>
        <div class="song-title"><b>${esc(s.title || 'Sans titre')}</b><span>${esc(s.artist || '')}${this.ctx.setlist ? ` · ${this.ctx.index + 1}/${this.ctx.setlist.songs.length} · ${esc(this.ctx.setlist.name)}` : ''}</span></div>
        <div class="spacer"></div>
        <div class="top-tools">
          ${this.ctx.setlist ? `<button class="icon-btn" data-act="prev-song" aria-label="Morceau précédent">${icon('prev')}</button><button class="icon-btn" data-act="next-song" aria-label="Morceau suivant">${icon('next')}</button>` : ''}
          <button class="key-chip" data-act="key" aria-label="Tonalité et transposition"></button>
          <div class="seg hide-m" role="tablist" aria-label="Affichage">
            <button data-mode="road" class="drum-only" title="Batterie : parties, mesures restantes, arrêts et breaks">Feuille de route</button>
            <button data-mode="kit" class="drum-only" title="Batterie électronique ou pads à l’écran : notes qui tombent">Kit</button>
            <button data-mode="lyrics" title="Paroles et accords">Paroles</button>
            <button data-mode="stage" title="Mode scène : texte en très grand">Scène</button>
            <button data-mode="grid" title="Grille d’accords par mesure">Grille</button>
            <button data-mode="score" title="Partition / tablature (Guitar Pro, MusicXML)"${this.song.score ? '' : ' hidden'}>Partition</button>
          </div>
          ${this.app.isAdmin ? `<button class="icon-btn mel-btn" data-act="melody" aria-label="Mélodie du chant" title="Mélodie du chant : courbe de la voix, chanter avec le micro">♪</button>` : ''}
          <button class="icon-btn" data-act="impro" aria-label="Impro" title="Impro : notes qui vont avec le morceau (I)">${icon('impro')}</button>
          <button class="icon-btn" data-act="text" aria-label="Taille du texte">${icon('textsize')}</button>
          <button class="work-tg" data-act="work" title="Jouer : simple, avec la table de mixage · Travailler : tout le détail (accords joués, effets, réglages du morceau, enregistrement)"><span class="w-play">Jouer</span><span class="w-work">Travailler</span></button>
          <button class="icon-btn" data-act="menu" aria-label="Plus d’actions">${icon('more')}</button>
        </div>
      </header>
      <div class="mob-chord" aria-live="off">
        <div class="now-chord" data-r="now"></div>
        <div class="next-chord" data-r="next"></div>
        <div class="mini" data-r="mini"></div>
      </div>
      <div class="stage">
        <div class="lyrics" tabindex="-1"></div>
        <div class="big"></div>
        <div class="grid-view"></div>
        <div class="road-view"></div>
        <div class="kit-view"></div>
        <div class="score-view">
          <div class="score-bar">
            <select data-r="sc-track" aria-label="Piste de la partition"></select>
            <span class="seg"><button data-sc="layout:tab">Tab</button><button data-sc="layout:both">Les deux</button><button data-sc="layout:score">Portée</button></span>
            <span class="stepper" title="Taille"><button data-sc="zoom:-">−</button><output>A</output><button data-sc="zoom:+">+</button></span>
            <span class="sc-sync"><span class="note">Calage</span>
              <span class="stepper" title="Mesure de l’audio où commence la partition"><button data-sc="bar:-1">−</button><output data-r="sc-bar">mes. 1</output><button data-sc="bar:1">+</button></span>
              <span class="stepper" title="Décalage fin"><button data-sc="off:-0.05">−</button><output data-r="sc-off">0,00 s</output><button data-sc="off:0.05">+</button></span>
              <button class="btn small ghost" data-sc="auto:score" title="Écoute l’audio et pose la 1re note de la partition sur le début de la musique">Auto</button></span>
            <button class="btn small sc-hud-btn" data-sc="hud:1" title="Afficher l’accord en cours (et le suivant) au-dessus de la partition et en Scène">Accords</button>
            <button class="btn small sc-lyr-btn" data-sc="lyrics:1" aria-pressed="false" title="Afficher les paroles au-dessus de la partition">Paroles</button>
            <span class="sc-loff" hidden><span class="note">Décalage paroles</span>
              <span class="stepper" title="+ : les paroles s'allument plus tôt"><button data-sc="loff:-0.5" title="−0,5 s">«</button><button data-sc="loff:-0.05">−</button><output data-r="sc-loff">0 s</output><button data-sc="loff:0.05">+</button><button data-sc="loff:0.5" title="+0,5 s">»</button></span>
              <button class="btn small ghost" data-sc="auto:lyr" title="Écoute la voix et cale les paroles dessus">Auto</button>
              <button class="btn small ghost" data-sc="auto:words" title="Chaque mot prend le temps de sa note dans la partition (si elle contient les paroles)">Mot à mot</button></span>
            <button class="btn small sc-tabsync" data-sc="auto:tab" title="Écoute la guitare et pose chaque note de la tablature sur l’audio">Caler sur l’audio</button>
            <span class="note sc-status" data-r="sc-status"></span>
            <button class="btn small ghost sc-hide" data-sc="bar:toggle" title="Masquer / afficher les réglages de la partition"><span class="when-open">Masquer ▴</span><span class="when-min">Réglages de la partition ▾</span></button>
          </div>
          <div class="sc-lyrics" hidden aria-live="off"><div class="hud" data-r="hud"></div><div class="scl-body"></div><div class="sc-grip" title="Glisser vers le bas pour agrandir, vers le haut pour réduire" role="separator" aria-orientation="horizontal" aria-label="Taille du bandeau"></div></div>
          <div class="score-host"></div>
        </div>
        <div class="fs-chords" aria-live="off"><span class="fs-now" data-r="now"></span><span class="fs-dg" data-r="fs-dg"></span><span class="fs-next" data-r="next"></span></div>
        <div class="fs-hint">Toucher l’écran : lecture / pause · Pédale : partie suivante · Double-toucher ou Échap : quitter</div>
        <button class="btn small follow-btn" data-act="follow" hidden>${icon('sync')} Suivre la lecture</button>
        <div class="countdown" hidden></div>
        <div class="stage-hud"><div class="hud" data-r="hud"></div><span class="hud-size"><button data-act="hud-size" data-v="-1" title="Réduire l’accord" aria-label="Réduire l’accord">−</button><button data-act="hud-size" data-v="1" title="Agrandir l’accord" aria-label="Agrandir l’accord">+</button></span></div>
        <button class="rail-open" data-act="rail-toggle" title="Afficher le panneau Accords et mixage" hidden>◂ Accords et mixage</button>
      </div>
      <aside class="rail" aria-label="Accords et mixage">
        <button class="rail-close" data-act="rail-toggle" title="Masquer le panneau (plus de place pour les paroles ou la partition)">Masquer ▸</button>
        <div class="rail-resizer" role="separator" aria-orientation="vertical" aria-label="Largeur du panneau" tabindex="0" title="Glisser pour agrandir · double-clic : taille normale"></div>
        <div class="rail-sec" data-r="chords-sec">
          <h3><span>Accord</span>
            <span class="seg" role="tablist" aria-label="Instrument">
              <button data-inst="guitar">Guitare</button><button data-inst="ukulele">Ukulélé</button><button data-inst="bass">Basse</button><button data-inst="piano">Piano</button>
            </span></h3>
          <div class="now-next">
            <div class="now-chord" data-r="now"></div>
            <div class="next-chord" data-r="next"></div>
            <div class="chord-progress"><i></i></div>
          </div>
          <div class="diagram" data-r="diagram"></div>
          <div class="formula" data-r="formula"></div>
        </div>
        <div class="rail-sec" data-r="mix-sec">
          <h3><span>Mixage${this.ownMix ? ' <small class="own-mix" title="Tu suis un autre appareil : ce mixage ne change que ce que tu entends ici">perso · cet appareil</small>' : ''}</span><button class="btn ghost small" data-act="mix-reset">Tout remettre</button></h3>
          <div class="mixer"></div>
          <div class="presets"></div>
        </div>
        <div class="rail-sec" data-r="opts-sec"></div>
      </aside>
      <section class="impro-panel" hidden aria-label="Impro"></section>
      <footer class="transport">
        <div class="t-left">
          <button class="icon-btn" data-act="back5" aria-label="Reculer de 5 secondes">${icon('back5')}</button>
          <button class="play" data-act="play" aria-label="Lecture">${icon('play')}</button>
          <button class="icon-btn" data-act="fwd5" aria-label="Avancer de 5 secondes">${icon('fwd5')}</button>
        </div>
        <div class="timeline">
          <span class="time" data-r="cur">0:00</span>
          <div class="track" role="slider" tabindex="0" aria-label="Position dans le morceau" aria-valuemin="0">
            <div class="lane-sec"></div>
            <div class="rail-bar"><canvas></canvas></div>
            <div class="done"></div>
            <div class="lane-ch"></div>
            <div class="loop" hidden></div>
            <div class="head"></div>
          </div>
          <span class="time end" data-r="dur">0:00</span>
        </div>
        <div class="t-right">
          <div class="t-quick">
            <button class="icon-btn q-only" data-act="key" aria-label="Transposer" title="Transposer">${icon('sync')}<small class="ql" data-r="q-key">Transposer</small></button>
            <button class="rate-btn" data-act="rate" aria-label="Vitesse de lecture" title="Vitesse"><b class="rv">1×</b><small class="ql">Vitesse</small></button>
            <button class="icon-btn rec-btn" data-act="rec" aria-label="Enregistrer ma prise" title="Enregistrer ma prise au micro">${icon('rec')}<small class="ql">Prise</small></button>
            <button class="icon-btn mon-q" data-act="mon" aria-label="M’entendre avec effets" title="M’entendre au micro avec effets, sans enregistrer"><span class="mq-i">🎧</span><small class="ql">Effets</small></button>
            <button class="icon-btn" data-act="metro" aria-label="Métronome" title="Métronome (M)">${icon('metro')}<small class="ql">Métro</small></button>
            <button class="icon-btn" data-act="loop" aria-label="Boucle A-B" title="Boucle A-B (L)">${icon('loop')}<small class="ql">Boucle</small></button>
            <button class="icon-btn" data-act="tuner" aria-label="Accordeur" title="Accordeur (T)">${icon('tuner')}<small class="ql">Accordeur</small></button>
          </div>
          <div class="t-views">
            <button class="icon-btn only-m mode-btn" data-act="mode-menu" aria-label="Affichage : paroles, scène, grille, partition"></button>
            <span class="t-views-r"><button class="icon-btn only-m mix-btn" data-act="sheet-mix" aria-label="Mixage des pistes"><svg class="i mix-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3v18M12 3v18M18 3v18"/><circle cx="6" cy="14" r="3" fill="var(--pink)"/><circle cx="12" cy="8" r="3" fill="var(--amber)"/><circle cx="18" cy="16" r="3" fill="var(--cyan)"/></svg><small>Pistes</small></button>
            <button class="icon-btn only-m" data-act="sheet-opts" aria-label="Réglages du morceau">${icon('settings')}</button></span>
          </div>
        </div>
      </footer>
      <div class="scrim"></div>
      <div class="sheet-panel" data-sheet="mix" role="dialog" aria-label="Mixage"><div class="grip"></div><div class="rail-sec" style="border:0;padding:4px 0"><h3><span>Mixage${this.ownMix ? ' <small class="own-mix">perso · cet appareil</small>' : ''}</span><button class="btn ghost small" data-act="mix-reset">Tout remettre</button></h3><div class="mixer"></div><div class="presets"></div></div></div>
      <div class="sheet-panel" data-sheet="opts" role="dialog" aria-label="Réglages"><div class="grip"></div><div data-r="opts-m"></div></div>`;
    this.el = el;
    this.app.mount(el);
    this.$lyrics = el.querySelector('.lyrics');
    this.$big = el.querySelector('.big');
    this.$grid = el.querySelector('.grid-view');
    this.$track = el.querySelector('.track');
    this.renderLyrics();
    this.renderOptions();
    this.renderMixer();
    this.setMode(this.mode, false);
    this.setInstrument(this.instrument, false);
    if (this.midiOn) this.midiStart(false);
    if (this.r20On && this.app.isAdmin) this.r20Start(false);
    if (this.fontSize) this.el.style.setProperty('--lyrics-size', this.fontSize + 'px');
    this.railWidth = this.prefsSnap?.railWidth || null;
    if (this.railWidth) this.el.style.setProperty('--rail-w', this.railWidth + 'px');
    this.bind();
    this.bindResizer();
  }

  get display() {
    if (!this._display) {
      const d = chordDisplay(this.song, this.song.prefs.transpose, this.song.prefs.capo);
      // partie Basse : on montre la note de basse de chaque accord
      this._display = this.part === 'bass' ? Object.assign((n) => bassOf(d(n)), d) : d;
    }
    return this._display;
  }

  refreshChords() {
    this._display = null;
    this.renderLyrics();
    this.renderKeyChip();
    this.renderImpro?.();
    this.lastChordIdx = -2;
    this.frame(true);
  }

  /** « Capo 4 » en tête des paroles et de la grille (les accords affichés sont les formes à jouer avec le capo). */
  capoNote() {
    const c = this.song.prefs.capo;
    return c ? `<p class="capo-note" data-act="key">Capo ${c}<small> · formes à jouer capo sur la ${c}<sup>e</sup> case</small></p>` : '';
  }

  renderKeyChip() {
    const d = this.display;
    const p = this.song.prefs;
    const chip = this.el.querySelector('.key-chip');
    const label = d.keyLabel || '—';
    let extra = '';
    if (p.transpose) extra += ` <small>${p.transpose > 0 ? '+' : ''}${p.transpose}</small>`;
    if (p.capo) extra += ` <small>capo ${p.capo}</small>`;
    chip.innerHTML = `${esc(label)}${extra}`;
    const qk = this.el.querySelector('[data-r="q-key"]');
    if (qk) qk.textContent = `Ton : ${label}${p.transpose ? ` (${p.transpose > 0 ? '+' : ''}${p.transpose})` : ''}`;
    this.el.querySelector('.q-only[data-act="key"]')?.classList.toggle('changed', !!p.transpose);
  }

  renderLyrics() {
    const s = this.song;
    this._clock = null;
    const off = (s.prefs.offset || 0) / 1000; // temps des paroles = temps audio + décalage
    this.applyWrittenBars(off);
    this.vdoc = this.viewDoc(off);
    this.timeline = chordTimeline(this.vdoc, s.duration || this.engine.duration, s.detectedChords, this.marksDoc());
    if (this.vdocFromScore || this.vdocFromDetect) this.timeline.forEach((c) => { c.fixed = true; });
    // un accord écrit au-dessus d'un mot tombe sur le mot, pas forcément sur le changement joué :
    // s'il existe tout près le même accord entendu dans l'audio, on prend le moment entendu
    if (s.detectedChords?.length) {
      const det = s.detectedChords, win = Math.min(1.6, (this.masterClock().gap || 2) * 0.55);
      for (const c of this.timeline) {
        if (c.t == null || c.fixed || c.cal) continue;
        const a = c.t - off;
        let best = null;
        for (const d of det) {
          if (d.s > a + win) break;
          if (d.s < a - win || !sameChord(d.name, c.name)) continue;
          if (!best || Math.abs(d.s - a) < Math.abs(best.s - a)) best = d;
        }
        if (best) c.t = best.s + off;
      }
      for (let i = 1; i < this.timeline.length; i++) if (this.timeline[i].t != null && this.timeline[i - 1].t != null && this.timeline[i].t <= this.timeline[i - 1].t) this.timeline[i].t = this.timeline[i - 1].t + 0.05;
    }
    // horloge de l'audio : on cherche sur quel temps tombent la plupart des changements d'accords → c'est le 1er temps
    this._autoPhase = 0; this._clock = null;
    {
      const ck = this.masterClock();
      if (ck.src === 'audio' && ck.beats.length > 16 && !s.clock?.phaseOff) {
        const bpb = ck.bpb || 4, cnt = new Array(bpb).fill(0);
        let k = 0, n = 0;
        const evs = (s.score?.chords?.length && s.score.useChords !== false) ? s.score.chords.map((c) => ({ t: c.t + off })) : this.timeline;
        for (const c of evs) {
          if (c.t == null) continue;
          const a = c.t - off;
          while (k + 1 < ck.beats.length && ck.beats[k + 1] <= a) k++;
          const j = ck.beats[k + 1] != null && ck.beats[k + 1] - a < a - ck.beats[k] ? k + 1 : k;
          cnt[j % bpb]++; n++;
        }
        const best = cnt.indexOf(Math.max(...cnt));
        if (n >= 8 && best && cnt[best] >= 1.5 * cnt[0]) { this._autoPhase = best; this._clock = null; }
      }
    }
    if (this.masterClock().beats.length) this.applyBeats();
    // accords du texte : posés sur le temps le plus proche de l'horloge maître
    {
      const bt = this.masterClock().beats;
      if (bt.length > 4) {
        const beatLen = (this.masterClock().gap || 2) / (this.masterClock().bpb || 4);
        let k = 0;
        for (const c of this.timeline) {
          if (c.t == null || c.fixed || c.cal) continue;
          const a = c.t - off;
          while (k + 1 < bt.length && bt[k + 1] <= a) k++;
          const cand = [bt[k], bt[k + 1]].filter((x) => x != null);
          const near = cand.reduce((m, x) => (Math.abs(x - a) < Math.abs(m - a) ? x : m), cand[0]);
          if (Math.abs(near - a) < beatLen * 0.45) c.t = near + off;
        }
      }
    }
    // accords écrits dans la partition (calée) : prioritaires pour le temps ; on les relie aux accords du texte
    if (!this.vdocFromScore && !this.scoreChordsWeak && s.score?.chords?.length && s.score.useChords !== false) {
      const txt = this.timeline.filter((c) => c.t != null && c.li >= 0);
      const used = new Set();
      this.timeline = s.score.chords.map((c0) => {
        const c = { ...c0, t: c0.t + off }; // temps audio → temps des paroles
        let m = null;
        for (const x of txt) if (!used.has(x) && Math.abs(x.t - c.t) < 2.5 && sameChord(x.name, c.name) && (!m || Math.abs(x.t - c.t) < Math.abs(m.t - c.t))) m = x;
        if (m) used.add(m);
        return { name: m ? m.name : c.name, t: c.t, li: m ? m.li : -1, ci: m ? m.ci : -1, fixed: true };
      });
      this.timeline.forEach((c, i) => { c.e = this.timeline[i + 1]?.t ?? (s.duration || c.t + 4); });
    }
    this.timedLines = [];
    const tl0 = [];
    this.vdoc.lines.forEach((l, li) => { if (l.type === 'lyric' && l.s != null) tl0.push({ li, s: l.s, e: l.e }); });
    // une ligne dont le temps est en désordre (reste d'un ancien calage) ferait revenir le rose en arrière : on l'ignore
    this.timedLines = increasing(tl0);
    this.synced = this.timedLines.length > 0;
    this.chordLiveSync();
    this.hasTimedChords = this.timeline.some((c) => c.t != null);
    const hasLines = this.vdoc.lines.some((l) => l.type === 'lyric' || l.type === 'chords');
    if (hasLines) {
      this.$lyrics.innerHTML = this.capoNote() + renderSheet(this.vdoc, { display: this.display });
    } else if (this.timeline.length) {
      // pas de paroles : on affiche la suite d'accords détectés
      this.$lyrics.innerHTML = `<div class="sheet"><p class="ln section">Accords détectés</p>${chunk(this.timeline, 4).map((g) => `<p class="ln chords-only">${g.map((c) => `<span class="cbar" data-t="${c.t}">${esc(this.display(c.name))}</span>`).join('')}</p>`).join('')}
        <p class="note" style="font-size:15px;margin-top:2em">Ajoute les paroles avec <b>Éditer</b> : colle le texte ou une grille d’accords.</p></div>`;
    } else {
      this.$lyrics.innerHTML = `<div class="sheet"><p class="note" style="font-size:17px">Pas encore de paroles pour ce morceau.</p>
        <p><button class="btn" data-act="edit">${icon('edit')} Ajouter paroles et accords</button></p></div>`;
    }
    this.$lyrics.classList.toggle('no-sync', !this.synced);
    this.$lyrics.classList.toggle('hide-chords', !this.showChords || this.part === 'drums');
    this.lineEls = new Map();
    this.$lyrics.querySelectorAll('.ln[data-li]').forEach((p) => this.lineEls.set(+p.dataset.li, p));
    this.chordEls = new Map();
    this.$lyrics.querySelectorAll('[data-ci]').forEach((c) => this.chordEls.set(`${c.dataset.li}|${c.dataset.ci}`, c));
    this.sections = sectionsOf(this.vdoc, this.timeline, this.marksDoc());
    if (this.mode === 'road') this.road?.render(); // parties ou mesures changées
    this.curLine = -2;
    this.lastChordIdx = -2;
    this.renderLanes();
    this.renderGrid();
    this.renderKeyChip();
    this._bars = null;
    this.renderBarMarks();
    if (!this._barRO && window.ResizeObserver) {
      let w = 0;
      this._barRO = new ResizeObserver(() => { const nw = this.$lyrics.clientWidth; if (nw !== w) { w = nw; clearTimeout(this._barT); this._barT = setTimeout(() => this.renderBarMarks(), 120); } });
      this._barRO.observe(this.$lyrics);
    }
    this.learn?.afterLyrics();
  }

  /** Débuts de mesure (temps audio, secondes). */
  /**
   * Horloge maître : UNE grille de mesures et de temps (temps de l'audio) que tout suit —
   * grille d'accords, traits de mesure, métronome, accords calés sur les temps.
   * Source : la partition calée si elle existe, sinon les mesures détectées dans l'audio (corrigées ×2 / ½ / décalage).
   */
  masterClock() {
    if (this._clock) return this._clock;
    const s = this.song, c = s.clock || {};
    const dur = s.duration || this.engine.duration || 0;
    let bars = null, src = 'audio';
    if (s.score?.bars?.length > 4) { bars = s.score.bars.slice(); src = 'partition'; }
    else {
      let d = s.downbeats?.length ? s.downbeats.slice() : null;
      if (!d && s.beats?.length > 8) d = s.beats.filter((_, i) => i % 4 === 0);
      if (!d && s.bpm && dur) { const per = (60 / s.bpm) * (c.bpb || 4); d = []; for (let t = (c.start || 0); t < dur; t += per) d.push(t); }
      if (d?.length) {
        if (c.scale === 2) d = d.filter((_, i) => i % 2 === 0);
        else if (c.scale === 0.5) { const o = []; d.forEach((x, i) => { o.push(x); if (d[i + 1] != null) o.push((x + d[i + 1]) / 2); }); d = o; }
        bars = d.map((x) => x + (c.offset || 0));
        // phase trouvée d'après les changements d'accords (les mesures détectées sont souvent décalées de 1 ou 2 temps)
        if (this._autoPhase && bars.length > 2 && c.phase == null) {
          const gp = bars.slice(1).map((x, i) => x - bars[i]).sort((a, b) => a - b);
          const step = (gp[gp.length >> 1] / (c.bpb || 4)) * this._autoPhase;
          bars = bars.map((x) => x + step);
          if (bars[0] - gp[gp.length >> 1] > 0) bars.unshift(bars[0] - gp[gp.length >> 1]);
        }
      }
    }
    if (!bars?.length) return (this._clock = { bars: [], beats: [], bpb: 4, src: null });
    // prolonge jusqu'à la fin du morceau
    const gaps = bars.slice(1).map((x, i) => x - bars[i]).sort((a, b) => a - b);
    const g = gaps[gaps.length >> 1] || 2;
    while (dur && bars[bars.length - 1] + g < dur - 0.2 && bars.length < 2000) bars.push(bars[bars.length - 1] + g);
    const bpb = (src === 'partition' ? s.score.bpb : c.bpb) || 4;
    const beats = [];
    bars.forEach((a, i) => { const z = bars[i + 1] ?? a + g; for (let k = 0; k < bpb; k++) beats.push(a + (k * (z - a)) / bpb); });
    return (this._clock = { bars, beats, bpb, src, gap: g });
  }

  barTimes() { return this.masterClock().bars; }

  /** L'horloge a changé : tout se recale dessus. */
  applyClock() {
    this._clock = null; this._bars = null; this._gsAuto = null;
    this.applyBeats();
    this.renderLyrics();
    this.curBar = -2; this.frame(true);
  }

  /**
   * Temps du clic. Il suit de près le tempo réel du disque (temps repérés dans l'audio) ; en vue Grille,
   * il joue l'horloge maître telle quelle, puisqu'il sert justement à la vérifier.
   */
  applyBeats() {
    const s = this.song, ck = this.masterClock();
    const g = this.mode === 'grid' ? null : clickGrid(s, ck);
    this.clickLive = !!g?.live;
    if (g?.live) this.engine.setBeats(g.beats, g.downbeats, g.swing);
    else this.engine.setBeats(ck.beats.length ? ck.beats : (s.beats?.length ? s.beats : beatsFromBpm(s)), ck.bars.length ? ck.bars : s.downbeats);
  }

  /** Commandes du clic redessinées partout (réglages, feuille de route, kit). */
  refreshClick() { this.el?.querySelectorAll('.ck-box').forEach((b) => { b.outerHTML = clickHtml(this); }); }

  /** Réglage du clic, retenu sur l'appareil pour tous les morceaux. */
  setClick(patch, redraw = true) {
    this.engine.setClick(patch);
    const { volume, sub, accent, pattern } = this.engine.metronome;
    clearTimeout(this._ckT);
    this._ckT = setTimeout(() => this.app.setPref('click', { volume, sub, accent, pattern }), 300);
    if (redraw) this.refreshClick();
    else this.el.querySelectorAll('[data-ck="volume"]').forEach((i) => { if (document.activeElement !== i) i.value = volume; });
  }

  /** Traits discrets au début de chaque mesure, posés sur les paroles sans décaler le texte. */
  renderBarMarks() {
    const L = this.$lyrics;
    if (!L) return;
    L.querySelectorAll('.bar-mk').forEach((m) => m.remove());
    L.classList.toggle('show-bars', !!this.showBars);
    if (!this.synced) return;
    const bars = this.barTimes();
    if (!bars.length) return;
    const off = (this.song.prefs.offset || 0) / 1000;
    const lt = bars.map((d) => d + off); // temps des paroles
    let bi = 0;
    for (const ln of L.querySelectorAll('.ln.lyric[data-s]')) {
      const ws = [...ln.querySelectorAll('.w[data-s]')];
      if (!ws.length) continue;
      const lr = ln.getBoundingClientRect();
      const t0 = +ws[0].dataset.s - 0.06, t1 = +ws[ws.length - 1].dataset.e + 0.06;
      while (bi > 0 && lt[bi - 1] >= t0) bi--;
      while (bi < lt.length && lt[bi] < t0) bi++;
      const frag = [];
      for (let k = bi; k < lt.length && lt[k] <= t1; k++) {
        const T = lt[k];
        let wi = ws.findIndex((w) => T <= +w.dataset.e);
        if (wi < 0) wi = ws.length - 1;
        const w = ws[wi];
        const txt = w.querySelector('.t') || w;
        const r = txt.getBoundingClientRect();
        const s = +w.dataset.s, e = +w.dataset.e;
        let x, pos;
        const n = (txt.textContent || '').replace(/\s+$/, '').length;
        if (T < s) { // dans le blanc avant le mot
          const prev = ws[wi - 1]?.querySelector('.t') || ws[wi - 1];
          const pr = prev?.getBoundingClientRect();
          x = pr && Math.abs(pr.top - r.top) < 4 ? (pr.right + r.left) / 2 : r.left - 3;
          pos = +w.dataset.a;
        } else {
          const f = e > s ? Math.min(1, (T - s) / (e - s)) : 0;
          const ci = Math.round(f * n);
          pos = +w.dataset.a + ci;
          x = r.left + (n ? (r.width * ci) / Math.max(n, 1) : 0);
          // position exacte du caractère si possible
          const tn = [...txt.childNodes].find((c) => c.nodeType === 3);
          if (tn && ci <= tn.length) { const rg = document.createRange(); rg.setStart(tn, ci); rg.collapse(true); const cr = rg.getClientRects()[0]; if (cr) x = cr.left; }
        }
        const top = w.getBoundingClientRect().top - lr.top;
        frag.push(`<i class="bar-mk" style="left:${(x - lr.left).toFixed(1)}px;top:${top.toFixed(1)}px;height:${w.getBoundingClientRect().height.toFixed(1)}px" data-pos="${pos}" data-t="${T.toFixed(3)}"></i>`);
      }
      if (frag.length) ln.insertAdjacentHTML('beforeend', frag.join(''));
    }
  }

  renderLanes() {
    const dur = this.song.duration || this.engine.duration || 1;
    const secs = this.sections;
    const tw = this.$track.clientWidth || 600;
    this.el.querySelector('.lane-sec').innerHTML = secs.map((sec, i) => {
      const end = secs[i + 1]?.t ?? dur;
      const w = (end - sec.t) / dur;
      const txt = w * tw > 7 * Math.min(sec.label.length, 9) + 8 ? esc(sec.label) : '';
      return `<span class="k-${sec.kind || 'verse'}" style="left:${(sec.t / dur) * 100}%;width:${w * 100}%" title="${esc(sec.label)}">${txt}</span>`;
    }).join('');
    this.el.querySelector('.lane-ch').innerHTML = this.hasTimedChords
      ? this.timeline.filter((c) => c.t != null).map((c) => `<i style="left:${(c.t / dur) * 100}%;width:${Math.max(0.2, ((c.e - c.t) / dur) * 100 - 0.15)}%"></i>`).join('')
      : '';
    this.drawPeaks();
  }

  drawPeaks() {
    const peaks = this.song.peaks;
    const cv = this.el.querySelector('.rail-bar canvas');
    if (!peaks?.length || !cv) return;
    const r = cv.getBoundingClientRect();
    cv.width = Math.max(1, r.width * devicePixelRatio);
    cv.height = Math.max(1, r.height * devicePixelRatio);
    const g = cv.getContext('2d');
    g.fillStyle = getComputedStyle(this.el).getPropertyValue('--line-2');
    const n = peaks.length;
    for (let i = 0; i < cv.width; i++) {
      const v = peaks[Math.floor((i / cv.width) * n)] || 0;
      const h = Math.max(1, v * cv.height);
      g.fillRect(i, (cv.height - h) / 2, 1, h);
    }
  }

  // grille d'accords, posée sur l'horloge maître
  renderGrid() {
    const s = this.song, ck = this.masterClock(), off = (s.prefs.offset || 0) / 1000;
    this.bars = [];
    const G = this.$grid;
    const lyrMode = this.prefsCache?.gridLyrics || 'off';
    const tools = this.gridTools(ck);
    if (!ck.bars.length || !this.hasTimedChords) {
      G.innerHTML = `${tools}<p class="note" style="font-size:16px;max-width:44ch">${this.writtenGrid && !ck.bars.length
        ? 'Ta grille est écrite en mesures, mais le tempo du morceau est inconnu : lance « Tout préparer » (étape Tempo et accords), ou indique le tempo dans <b>Éditer → Infos</b>.'
        : 'La grille par mesure a besoin du tempo et des accords datés. Prépare le morceau avec « Tout préparer », ou indique le tempo dans <b>Éditer → Infos</b>.'}</p>`;
      return;
    }
    const bars = ck.bars, bpb = ck.bpb || 4, n = bars.length;
    const end = (k) => bars[k + 1] ?? bars[k] + (ck.gap || 2);
    const barOf = (ta, tol) => { let lo = 0, hi = n - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (bars[m] <= ta + tol) { r = m; lo = m + 1; } else hi = m - 1; } return r; };
    const cells = Array.from({ length: n }, () => ({ ch: [], sec: null, ly: [] }));
    // accords → mesure + temps (un accord joué un demi-temps en avance appartient à la mesure suivante)
    for (const c of this.timeline) {
      if (c.t == null) continue;
      const ta = c.t - off, k = barOf(ta, (end(barOf(ta, 0)) - bars[barOf(ta, 0)]) / bpb * 0.5);
      const bl = (end(k) - bars[k]) / bpb;
      const slot = Math.max(0, Math.min(bpb - 1, Math.round((ta - bars[k]) / bl)));
      const cell = cells[k].ch;
      const same = cell.findIndex((x) => x.slot === slot);
      if (same >= 0) cell[same] = { name: c.name, slot, t: c.t }; else cell.push({ name: c.name, slot, t: c.t });
    }
    // parties (intro, couplet, refrain…)
    for (const sec of this.sections) {
      if (sec.t == null) continue;
      const ta = sec.t - off, k = barOf(ta, (ck.gap || 2) / bpb);
      if (!cells[k].sec) cells[k].sec = { label: sec.label, kind: sec.kind };
    }
    // paroles de chaque mesure (mot par mot si possible)
    (this.vdoc || s.doc).lines.forEach((l) => {
      if (l.type !== 'lyric' || l.s == null) return;
      const toks = tokenize(l.text);
      if (l.words?.length === toks.length) toks.forEach((tk, i) => cells[barOf(l.words[i].s - off, 0.15)].ly.push(tk.w));
      else cells[barOf(l.s - off, 0.15)].ly.push(l.text);
    });
    const used = cells.map((c) => c.ch.length || c.sec);
    const first = used.findIndex(Boolean);
    let last = n - 1; while (last > 0 && !cells[last].ch.length) last--;
    if (first < 0) { G.innerHTML = tools; return; }
    const perRow = this.prefsCache?.gridPerRow || 4;
    let html = '', row = [], prev = null, sec = null, secOpen = false;
    const flush = () => { if (row.length) html += `<div class="g-row">${row.join('')}</div>`; row = []; };
    for (let k = first; k <= last + 0; k++) {
      const c = cells[k];
      if (c.sec) {
        flush(); if (secOpen) html += '</section>';
        html += `<section class="g-sec k-${esc(c.sec.kind || 'verse')}"><h4 class="g-sec-h">${esc(c.sec.label)}</h4>`;
        secOpen = true; sec = c.sec;
      } else if (row.length >= perRow) flush();
      if (!secOpen) { html += '<section class="g-sec">'; secOpen = true; }
      const ch = c.ch.sort((x, y) => x.slot - y.slot);
      let inner;
      if (!ch.length) inner = prev ? `<b class="cont" title="${esc(this.display(prev))} (continue)">${esc(this.display(prev))}</b>` : '<b class="cont">–</b>';
      else if (ch.length === 1 && ch[0].slot === 0) inner = `<b>${esc(this.display(ch[0].name))}</b>`;
      else if (ch.length === 1 && (!prev || sameName(prev, ch[0].name))) inner = `<b>${esc(this.display(ch[0].name))}</b>`;
      else if (ch.length === 1) inner = `<span class="split" data-c1="${bars[k].toFixed(3)}" data-c2="${(ch[0].t - off).toFixed(3)}"><b class="c1 cont">${esc(this.display(prev))}</b><b class="c2">${esc(this.display(ch[0].name))}</b></span>`;
      else if (ch.length === 2) inner = `<span class="split" data-c1="${(ch[0].t - off).toFixed(3)}" data-c2="${(ch[1].t - off).toFixed(3)}"><b class="c1">${esc(this.display(ch[0].name))}</b><b class="c2">${esc(this.display(ch[1].name))}</b></span>`;
      else inner = `<span class="many">${ch.map((x) => `<b data-ct="${(x.t - off).toFixed(3)}">${esc(this.display(x.name))}</b>`).join('')}</span>`;
      if (ch.length) prev = ch[ch.length - 1].name;
      const ly = c.ly.join(' ');
      this.bars.push({ a: bars[k] + off, z: end(k) + off, k });
      // data-t, data-c1/c2/ct : temps de LECTURE (la grille affiche en temps décalé : + décalage du morceau)
      row.push(`<div class="mbar${ch.length ? '' : ' nochg'}" data-t="${bars[k].toFixed(3)}" data-i="${this.bars.length - 1}">${lyrMode !== 'off' ? `<span class="ly">${esc(ly)}</span>` : ''}<span class="chs">${inner}</span><span class="n">${k + 1}</span></div>`);
    }
    flush(); if (secOpen) html += '</section>';
    G.innerHTML = `${tools}${this.capoNote()}<div class="gridx ly-${lyrMode}">${html}</div>`;
    this.barEls = [...G.querySelectorAll('.mbar')];
    this.curBar = -2;
  }

  /** Grille par mesure prête à imprimer (paroles dans les cases, 4 mesures par ligne), ou null sans tempo. */
  printGridHtml() {
    if (!this.$grid) return null;
    const real = this.$grid, pc = (this.prefsCache ||= {}), keep = [pc.gridLyrics, pc.gridPerRow, this.bars, this.barEls, this.curBar];
    const tmp = document.createElement('div');
    try {
      pc.gridLyrics = 'all'; pc.gridPerRow = 4; this.$grid = tmp;
      this.renderGrid();
    } catch { return null; } finally {
      this.$grid = real; [pc.gridLyrics, pc.gridPerRow, this.bars, this.barEls, this.curBar] = keep;
    }
    const g = tmp.querySelector('.gridx');
    if (!g) return null;
    g.querySelectorAll('.cur,.now,.past').forEach((x) => x.classList.remove('cur', 'now', 'past'));
    return g.outerHTML;
  }

  /** Barre d'outils de la grille : paroles, horloge maître (mesures, calage), métronome. */
  gridTools(ck) {
    const lyr = this.prefsCache?.gridLyrics || 'off', c = this.song.clock || {};
    const bpm = ck.gap ? Math.round((60 * (ck.bpb || 4)) / ck.gap) : null;
    const seg = (k, v, label) => `<button data-g="${k}:${v}" class="${String((k === 'ly' ? lyr : k === 'scale' ? (c.scale || 1) : k === 'row' ? (this.prefsCache?.gridPerRow || 4) : '')) === String(v) ? 'on' : ''}">${label}</button>`;
    const open = this._gToolsOpen ?? (window.innerWidth > 700);
    return `<details class="g-tools-d"${open ? ' open' : ''}><summary>Réglages de la grille</summary><div class="g-tools">
      <span class="g-grp"><span class="note">Paroles</span><span class="seg">${seg('ly', 'off', 'Non')}${seg('ly', 'cur', 'Ligne en cours')}${seg('ly', 'all', 'Toutes')}</span></span>
      <span class="g-grp"><span class="note">Par ligne</span><span class="seg">${seg('row', 4, '4')}${seg('row', 8, '8')}</span></span>
      <span class="g-grp" title="Horloge maître : la grille, le métronome et les accords se calent dessus"><span class="note">Horloge ${ck.src === 'partition' ? '(partition)' : ck.src ? '(audio)' : ''}${bpm ? ` · ${bpm} bpm` : ''}</span>
        ${ck.src === 'audio' ? `<span class="seg" title="Si une case dure une demi-mesure ou deux mesures">${seg('scale', 0.5, '×2')}${seg('scale', 1, 'normal')}${seg('scale', 2, '÷2')}</span>` : ''}
        <span class="seg" title="Décaler la grille d’un temps"><button data-g="shift:-1">◀ 1 temps</button><button data-g="shift:1">1 temps ▶</button></span>
        <button class="btn small ghost${this.engine.metronome.on ? ' on' : ''}" data-act="metro" title="Entendre l'horloge pour vérifier qu'elle tombe sur la musique">Métronome</button></span>
      ${this.writtenGrid ? `<span class="g-grp"><span class="note">Ta grille démarre à la mesure</span><span class="stepper"><button data-g="start:-1">−</button><output>${(c.gridStart ?? this._gsAuto ?? 0) + 1}</output><button data-g="start:1">+</button></span></span>` : ''}
    </div></details>`;
  }

  gridAction(k, v) {
    const s = this.song, c = (s.clock ||= {}), ck = this.masterClock();
    if (k === 'ly') { this.app.setPref('gridLyrics', v); (this.prefsCache ||= {}).gridLyrics = v; this.renderGrid(); return; }
    if (k === 'row') { this.app.setPref('gridPerRow', +v); (this.prefsCache ||= {}).gridPerRow = +v; this.renderGrid(); return; }
    if (k === 'scale') c.scale = +v === 1 ? undefined : +v;
    if (k === 'start') c.gridStart = Math.max(0, (c.gridStart ?? this._gsAuto ?? 0) + +v);
    if (k === 'shift') {
      const beat = (ck.gap || 2) / (ck.bpb || 4), d = +v * beat;
      if (ck.src === 'partition') {
        s.score.bars = s.score.bars.map((x) => Math.round((x + d) * 1000) / 1000);
        s.score.sync = { ...(s.score.sync || {}), offset: Math.round(((s.score.sync?.offset || 0) + d) * 100) / 100 };
        if (this.scoreView) { this.scoreView.cfg.sync.offset = s.score.sync.offset; this.scoreView.applySync(); }
      } else c.offset = Math.round(((c.offset || 0) + d) * 1000) / 1000;
      toast(`Grille décalée d'un temps ${+v > 0 ? 'plus tard' : 'plus tôt'}`);
    }
    this.saveSong();
    this.applyClock();
  }


  renderOptions() {
    const p = this.song.prefs;
    const audioOk = true;
    const hd = (t) => `<h4 class="opt-h">${t}</h4>`;
    const html = `
      <h3><span>Réglages du morceau</span></h3>
      ${hd('Instrument')}
      <div class="opt-row opt-inst"><span>Instrument<br><small class="note">retenu pour ce morceau</small></span><span class="seg">${INSTS.map((i) => `<button data-inst="${i}">${INST_NAMES[i]}</button>`).join('')}</span></div>
      <div class="opt-row"><span>Son<br><small class="note">pour « Écouter » un accord</small></span><span class="row-r"><select data-act="chord-sound" class="sel-sm" aria-label="Son">${this.soundOptions()}</select> <button class="icon-btn" data-act="hear-sound" aria-label="Écouter ce son" title="Écouter">${icon('play')}</button></span></div>
      <div class="opt-row"><span>Capo</span><span class="stepper"><button data-act="capo-">−</button><output data-r="capo">${p.capo ? p.capo : 'aucun'}</output><button data-act="capo+">+</button></span></div>
      <div class="capo-sug" data-r="capo-sug" hidden></div>
      ${hd('Travail')}
      <div class="opt-row"><span>Boucle progressive<br><small class="note">à chaque tour de boucle, la vitesse monte de ${Math.round((p.progStep ?? 0.05) * 100)} % jusqu’à 100 %</small></span><label class="switch"><input type="checkbox" data-act="prog" ${p.progressive ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row prog-opts"${p.progressive ? '' : ' hidden'}><span>Départ</span><span class="stepper"><button data-act="prog-">−</button><output data-r="prog">${Math.round((p.progStart ?? 0.7) * 100)} %</output><button data-act="prog+">+</button></span></div>
      <div class="opt-row"><span>Décompte avant lecture</span><label class="switch"><input type="checkbox" data-act="countin" ${p.countIn ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Départ différé<br><small class="note">le temps de lancer REC sur la Zoom (tous les morceaux)</small></span><select data-act="start-delay" class="sel-sm">${[0, 3, 5, 10, 15, 20].map((v) => `<option value="${v}" ${+(this.prefsCache?.startDelay || 0) === v ? 'selected' : ''}>${v ? `${v} s` : 'Non'}</option>`).join('')}</select></div>
      ${hd('Clic (métronome)')}
      ${clickHtml(this)}
      ${hd('Affichage')}
      <div class="opt-row opt-part"><span>Ma partie<br><small class="note">ce que tu vois sur cet appareil (pratique en direct)</small></span><span class="seg">${PARTS.map(([k, l]) => `<button data-act="part" data-v="${k}" class="${this.part === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>
      <div class="opt-row"${this.part === 'all' ? ' hidden' : ''} data-r="part-mute-row"><span>Couper ma partie<br><small class="note">dans ce que tu entends : tu joues à la place</small></span><label class="switch"><input type="checkbox" data-act="part-mute" ${this.partMute ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Afficher les accords</span><label class="switch"><input type="checkbox" data-act="show-chords" ${this.showChords ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Afficher les mesures<br><small class="note">petits traits au début de chaque mesure</small></span><label class="switch"><input type="checkbox" data-act="show-bars" ${this.showBars ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Accord en cours en Partition et Scène</span><label class="switch"><input type="checkbox" data-act="hud-switch" ${this.hudOn() ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"${this.song.score ? '' : ' hidden'}><span>Accords de la partition<br><small class="note">leur moment suit la tablature calée</small></span><label class="switch"><input type="checkbox" data-act="sc-chords" ${this.song.score?.useChords !== false ? 'checked' : ''}><i></i></label></div>
      ${hd('Matériel')}
      <div class="opt-row"><span>Clavier MIDI<br><small class="note" data-r="midi-st"></small></span><label class="switch"><input type="checkbox" data-act="midi" ${this.midiOn ? 'checked' : ''}><i></i></label></div>
      <div class="midi-opts"${this.midiOn ? '' : ' hidden'}>
        <div class="opt-row"><span>Suivi d’accords<br><small class="note">à l’arrêt, joue l’accord suivant : la lecture avance d’un accord</small></span><label class="switch"><input type="checkbox" data-act="midi-follow" ${this.midiFollow ? 'checked' : ''}><i></i></label></div>
        <div class="opt-row"><span>Avancer d’un accord<br><small class="note" data-r="midi-key"></small></span><button class="btn small ghost" data-act="midi-learn">Choisir une touche</button></div>
      </div>
      <div class="opt-row"><span>Zoom R20 en USB<br><small class="note" data-r="r20-st"></small> <button type="button" class="linklike" data-act="diag">Tester</button></span><label class="switch"><input type="checkbox" data-act="r20" ${this.r20On ? 'checked' : ''}><i></i></label></div>
      <button class="btn ghost prep-link" data-act="prep">${icon('tap')} Préparation du morceau</button>`;
    this.el.querySelector('[data-r="opts-sec"]').innerHTML = html;
    this.el.querySelector('[data-r="opts-m"]').innerHTML = html;
    this.syncModeButtons();
    this.updateMidiUi();
    this.updateR20Ui();
    // interrupteurs : nom lisible par les lecteurs d'écran (texte de la ligne)
    this.el.querySelectorAll('.opt-row .switch input:not([aria-label])').forEach((i) => {
      const t = i.closest('.opt-row')?.querySelector('span')?.firstChild?.textContent?.trim();
      if (t) i.setAttribute('aria-label', t);
    });
  }

  renderCapoSug() {
    const boxes = this.el.querySelectorAll('[data-r="capo-sug"]');
    if (!boxes.length) return;
    const sug = this.instrument === 'piano' || this.instrument === 'bass' ? null : suggestCapo(this.song, { instrument: this.instrument });
    boxes.forEach((b) => {
      b.hidden = !sug;
      if (!sug) return;
      const shapes = sug.shapes.slice(0, 6).map((n) => `<b>${esc(n)}</b>`).join(' ');
      b.innerHTML = `<span>💡 ${sug.capo ? `Capo <b>${sug.capo}</b>` : '<b>Sans capo</b>'} : formes plus faciles<br><small>${shapes}${sug.shapes.length > 6 ? ' …' : ''}</small></span>
        <button class="btn small" data-act="capo-apply" data-capo="${sug.capo}">Appliquer</button>`;
    });
  }

  updateOptionOutputs() {
    const p = this.song.prefs;
    this.el.querySelectorAll('[data-r="tr"]').forEach((o) => { o.textContent = fmtSemi(p.transpose); });
    this.el.querySelectorAll('[data-r="capo"]').forEach((o) => { o.textContent = p.capo ? p.capo : 'aucun'; });
    this.renderCapoSug();
    this.updateMidiUi?.();
    this.updateR20Ui?.();
    this.el.querySelectorAll('[data-r="rate"]').forEach((o) => { o.textContent = Math.round(p.rate * 100) + ' %'; });
    this.el.querySelectorAll('[data-r="off"]').forEach((o) => { o.textContent = fmtOffset(p.offset); });
    this.el.querySelectorAll('[data-act="audio-pitch"]').forEach((i) => { i.checked = !!p.audioPitch; });
    this.el.querySelectorAll('[data-act="countin"]').forEach((i) => { i.checked = !!p.countIn; });
    this.el.querySelectorAll('[data-act="show-chords"]').forEach((i) => { i.checked = this.showChords; });
    const rb = this.el.querySelector('.rate-btn');
    rb.querySelector('.rv').textContent = (Math.round(p.rate * 100) / 100).toString().replace('.', ',') + '×';
    rb.classList.toggle('changed', p.rate !== 1);
  }

  renderMixer() {
    const s = this.song;
    const all = sortStems(s.stems);
    // pistes vides (silence) : pas de bouton dans le mixage, sauf si on demande à les voir
    const hidden = this.showEmpty ? [] : all.filter(isEmptyStem);
    // morceau original quand les pistes séparées existent : doublon (effet « chorus » s'il joue avec elles).
    // Coupé et rangé à part ; le bouton « Morceau original » permet de l'écouter seul pour comparer.
    const sepd = all.some((st) => st.sep);
    const origs = sepd ? all.filter((st) => this.isOrigDup(st)) : [];
    if (origs.length && this._origFix !== s.id) {
      this._origFix = s.id;
      const others = all.filter((st) => !origs.includes(st));
      if (origs.some((o) => !s.mix[o.id]?.mute) && others.some((o) => !s.mix[o.id]?.mute)) {
        for (const o of origs) { s.mix[o.id] = { ...(s.mix[o.id] || {}), mute: true, solo: false }; this.engine.setTrack(o.id, { mute: true, solo: false }); }
        this.saveSong();
      }
    }
    const hidOrig = this.showEmpty ? [] : origs.filter((st) => !hidden.includes(st));
    const stems = all.filter((st) => !hidden.includes(st) && !hidOrig.includes(st));
    this._mixStems = stems;
    const strips = stems.map((st) => {
      const m = s.mix[st.id] || { vol: 1 };
      const color = STEM_KINDS[st.kind]?.color || 'var(--c-other)';
      return `<div class="strip${m.mute ? ' muted' : ''}" data-id="${st.id}" style="--k:${color}">
        <div class="fader" tabindex="0" role="slider" aria-label="Volume ${esc(st.label)}" aria-valuemin="0" aria-valuemax="150">
          <div class="stem"></div><div class="level"></div><div class="unity"></div><div class="kn"></div>
        </div>
        <span class="pct"></span>
        <div class="ms"><button class="m${m.mute ? ' on' : ''}" data-act="mute" title="Couper">M</button><button class="s${m.solo ? ' on' : ''}" data-act="solo" title="Seul">S</button></div>
        <button class="fx-b${fxActive(m.fx) ? ' on' : ''}" data-act="fx" title="Effets : égaliseur, réverbe, autotune…" aria-label="Effets ${esc(st.label)}">FX</button>
        ${st.kind === 'take' ? `<button class="lbl lbl-take" data-act="take-menu" title="Renommer, déplacer, refaire un passage, supprimer">${esc(st.label)} ${icon('edit')}</button>` : `<button class="lbl lbl-stem" data-act="stem-menu" title="${esc(st.label)} — toucher pour renommer ou déplacer (ou glisser le nom)">${esc(st.label)}</button>`}
      </div>`;
    }).join('');
    const master = `<div class="strip master" data-id="master" style="--k:var(--chord)">
        <div class="fader" tabindex="0" role="slider" aria-label="Volume général" aria-valuemin="0" aria-valuemax="150"><div class="stem"></div><div class="unity"></div><div class="kn"></div></div>
        <span class="pct"></span><div class="ms" style="visibility:hidden"><button>M</button></div><span class="fx-b" style="visibility:hidden">FX</span><span class="lbl">Général</span></div>`;
    const kinds = new Set(stems.map((x) => x.kind));
    const presets = [];
    if (kinds.has('vocals')) presets.push(['karaoke', 'Sans la voix'], ['voice', 'Voix seule']);
    for (const k of ['guitar', 'piano', 'bass', 'drums']) if (kinds.has(k)) presets.push(['no-' + k, 'Sans ' + STEM_KINDS[k].label.toLowerCase()]);
    if (origs.length) presets.push(['orig', 'Morceau original']);
    const presetHtml = presets.map(([k, l]) => `<button class="chip" data-preset="${k}">${esc(l)}</button>`).join('');
    const bits = [];
    if (hidOrig.length) bits.push('morceau original rangé (il ferait doublon)');
    if (hidden.length) bits.push(`${hidden.length} piste${hidden.length > 1 ? 's' : ''} vide${hidden.length > 1 ? 's' : ''} masquée${hidden.length > 1 ? 's' : ''}`);
    const emptyNote = bits.length ? `<p class="note empty-note">${bits.join(' · ')} · <button class="linklike" data-act="show-empty">afficher</button></p>`
      : this.showEmpty && (origs.length || all.some(isEmptyStem)) ? '<p class="note empty-note"><button class="linklike" data-act="hide-empty">ranger les pistes en trop</button></p>' : '';
    this.el.querySelectorAll('.mixer').forEach((m) => {
      m.innerHTML = stems.length ? strips + (stems.length > 1 ? master : '') : '<p class="note">Aucune piste audio.</p>';
      let n = m.nextElementSibling;
      if (!n?.classList.contains('mixer-note')) { n = document.createElement('div'); n.className = 'mixer-note'; m.after(n); }
      n.innerHTML = emptyNote + this.chordLiveHtml() + (stems.length ? `<div class="mix-export"><button class="btn small ghost" data-act="fx-auto-all" title="Écoute chaque piste et règle ses effets (prises : réglage studio ; pistes du morceau : retouches légères)">${icon('sparkle')} Son auto</button><button class="btn small" data-act="export-song">${icon('download')} Enregistrer le morceau…</button></div>` : '');
    });
    this.el.querySelectorAll('.presets').forEach((p) => { p.innerHTML = presetHtml; });
    this.el.querySelectorAll('.strip').forEach((strip) => this.bindStrip(strip));
    this.updateStrips();
  }

  /** Piste qui contient tout le morceau (original importé, ou instrumental complet) alors que des pistes séparées existent. */
  isOrigDup(st) {
    if (st.sep) return false;
    if (st.kind === 'mix') return true;
    return st.kind === 'instrumental' && this.song.stems.some((x) => x.sep && ['drums', 'bass', 'guitar', 'piano', 'other'].includes(x.kind));
  }

  updateStrips() {
    const s = this.song;
    this.el.querySelectorAll('.strip').forEach((strip) => {
      const id = strip.dataset.id;
      const v = id === 'master' ? s.master ?? 1 : s.mix[id]?.vol ?? 1;
      const kn = strip.querySelector('.kn');
      const f = strip.querySelector('.fader');
      const h = f.clientHeight || 150;
      const usable = h - 20;
      kn.style.top = `${10 + usable * (1 - v / 1.5)}px`;
      strip.querySelector('.unity').style.top = `${10 + usable * (1 - 1 / 1.5)}px`;
      strip.querySelector('.pct').textContent = Math.round(v * 100) + ' %';
      f.setAttribute('aria-valuenow', Math.round(v * 100));
      if (id !== 'master') {
        const m = s.mix[id] || {};
        strip.classList.toggle('muted', !!m.mute);
        strip.querySelector('.m').classList.toggle('on', !!m.mute);
        strip.querySelector('.s').classList.toggle('on', !!m.solo);
      }
    });
  }

  bindStrip(strip) {
    const id = strip.dataset.id;
    const fader = strip.querySelector('.fader');
    const set = (v) => {
      v = Math.max(0, Math.min(1.5, v));
      if (Math.abs(v - 1) < 0.04) v = 1; // aimant sur 100 %
      if (id === 'master') { this.song.master = v; this.engine.setMaster(v); }
      else { this.song.mix[id] = { ...(this.song.mix[id] || {}), vol: v }; this.engine.setTrack(id, { vol: v }); }
      this.ownMixHint();
      this.updateStrips();
      this.saveSong();
    };
    const fromY = (e) => {
      const r = fader.getBoundingClientRect();
      return 1.5 * (1 - (e.clientY - r.top - 10) / (r.height - 20));
    };
    drag(fader, { onStart: (e) => set(fromY(e)), onMove: (e) => set(fromY(e)) });
    fader.addEventListener('dblclick', () => set(1));
    fader.addEventListener('keydown', (e) => {
      const cur = id === 'master' ? this.song.master ?? 1 : this.song.mix[id]?.vol ?? 1;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); set(cur + 0.05); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); set(cur - 0.05); }
      if (e.key === 'Home') set(1);
    });
    strip.querySelector('[data-act="mute"]')?.addEventListener('click', () => this.toggleMix(id, 'mute'));
    strip.querySelector('[data-act="solo"]')?.addEventListener('click', () => this.toggleMix(id, 'solo'));
    strip.querySelector('[data-act="take-menu"]')?.addEventListener('click', (e) => { e.stopPropagation(); this.takeMenu(e.currentTarget, id); });
    strip.querySelector('[data-act="stem-menu"]')?.addEventListener('click', (e) => { e.stopPropagation(); if (this._stemDragged) { this._stemDragged = false; return; } this.stemMenu(e.currentTarget, id); });
    // glisser le nom d'une piste sur une autre : elle prend sa place
    const lb = strip.querySelector('.lbl');
    lb?.addEventListener('pointerdown', (e) => {
      const x0 = e.clientX; let drag = false;
      const mv = (ev) => {
        if (!drag && Math.abs(ev.clientX - x0) > 14) { drag = true; strip.classList.add('dragging'); }
        if (drag) { strip.style.transform = `translateX(${ev.clientX - x0}px)`; ev.preventDefault(); }
      };
      const up = (ev) => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        strip.classList.remove('dragging'); strip.style.transform = '';
        if (!drag) return;
        this._stemDragged = true; setTimeout(() => { this._stemDragged = false; }, 300);
        const strips = [...strip.parentElement.querySelectorAll('.strip[data-id]:not(.master)')];
        let to = strips.findIndex((x) => { const r = x.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2; });
        if (to < 0) to = strips.length;
        const from = strips.indexOf(strip);
        if (to > from) to--;
        if (to !== from) this.moveStem(id, to - from);
      };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
    strip.querySelector('[data-act="fx"]')?.addEventListener('click', (e) => { e.stopPropagation(); this.closeSheets?.(); openFxPanel(this, id); });
  }

  /** Allume le bouton FX des pistes qui ont des effets. */
  updateFxButtons() {
    this.el?.querySelectorAll('.strip[data-id]').forEach((strip) => {
      strip.querySelector('.fx-b[data-act="fx"]')?.classList.toggle('on', fxActive(this.song.mix[strip.dataset.id]?.fx));
    });
  }

  /** Tonalité (de l'audio, avant transposition) et tempo, pour l'autotune et l'écho. */
  fxInfo() {
    const s = this.song;
    let bpm = s.bpm || null;
    if (!bpm) { try { const ck = this.masterClock(); if (ck.gap) bpm = (60 * (ck.bpb || 4)) / ck.gap; } catch { /* */ } }
    return { key: songKey(s), bpm };
  }

  toggleMix(id, field) {
    const m = { vol: 1, ...(this.song.mix[id] || {}) };
    m[field] = !m[field];
    this.song.mix[id] = m;
    this.engine.setTrack(id, { [field]: m[field] });
    if (this.partMute) this.applyPartMute();
    this.ownMixHint();
    this.updateStrips();
    if (this.r20On) this.r20Leds();
    this.saveSong();
  }

  applyPreset(k) {
    const s = this.song;
    for (const st of s.stems) {
      const orig = s.stems.some((x) => x.sep) && this.isOrigDup(st);
      const m = (s.mix[st.id] = { ...(s.mix[st.id] || {}), vol: 1, mute: k === 'orig' ? !orig : orig || (st.kind === 'instrumental' && s.stems.length > 2), solo: false });
      if (k === 'karaoke' && (st.kind === 'vocals' || st.kind === 'backing')) m.mute = true;
      if (k === 'voice') m.solo = st.kind === 'vocals';
      if (k.startsWith('no-') && st.kind === k.slice(3)) m.mute = true;
      this.engine.setTrack(st.id, { vol: m.vol, mute: m.mute, solo: m.solo });
    }
    this.applyPartMute();
    this.updateStrips();
    this.saveSong();
  }

  // ─────────────────────────────────────────────────────────── audio ──

  /** Ce que le lecteur dit quand il ne peut pas jouer tout de suite. */
  audioHints() {
    if (this._hints) return; const e = this.engine;
    this._hints = { waiting: () => toast('Le son se prépare, la lecture part dès qu’il est prêt…', 4000), noaudio: () => { if (this.song.stems.length) toast('L’audio de ce morceau n’est pas encore sur cet appareil. Reste connecté à Internet, puis touche « Actualiser » sur l’accueil.', 8000); } };
    for (const k in this._hints) e.addEventListener(k, this._hints[k]);
  }

  async loadAudio() {
    const s = this.song;
    let stems = [], missing = 0;
    this.engine.loading = true; // « lecture » touchée pendant le chargement : partira dès que c'est prêt
    this.audioHints();
    for (const st of s.stems) {
      const blob = st.url ? null : await db.getBlob(st.blobId).catch(() => null);
      if (!blob && !st.url) { missing++; continue; }
      const m = s.mix[st.id] || {};
      stems.push({ id: st.id, blobId: st.blobId, kind: st.kind, label: st.label, blob, url: st.url, vol: m.vol ?? 1, mute: !!m.mute, solo: !!m.solo, pan: m.pan || 0, fx: m.fx || null });
    }
    this.engine.missing = missing;
    const dur0 = this.el.querySelector('[data-r="dur"]'); if (dur0 && s.duration) dur0.textContent = fmtTime(s.duration);
    try { const { appleEngine, playable } = await import('../apple-audio.js'); if (appleEngine()) stems = await playable(s.id, stems, (i, n) => toast(i < n ? `Préparation du son pour cet appareil : piste ${i + 1} sur ${n}… (la première fois seulement)` : 'Le son est prêt', i < n ? 60000 : 2000)); } catch (e) { console.warn('[iPhone]', e); }
    if (this.song !== s) { this.engine.loading = false; return; } // morceau quitté pendant le chargement
    this.engine.setFxInfo({ key: songKey(s), bpm: s.bpm || null });
    await this.engine.load(stems, { duration: s.duration });
    if (this.song !== s) return;
    this.engine.setFxInfo(this.fxInfo());
    // mesure des pistes encore inconnues (une fois), puis mixage sans les pistes vides
    ensureLevels(s).then((ch) => { if (ch && this.song === s) { db.putSong(s); this.renderMixer(); } }).catch(() => {});
    if (!s.duration && this.engine.duration) { s.duration = this.engine.duration; this.renderLyrics(); }
    this.engine.setMaster(s.master ?? 1);
    this.engine.setRate(s.prefs.rate || 1);
    this.engine.setSemitones(s.prefs.audioPitch ? s.prefs.transpose : 0);
    this.applyBeats();
    this.engine.setMetronome(false);
    this.engine.addEventListener('time', this._onTime);
    this._engineH = {};
    for (const ev of ['play', 'pause', 'seek', 'loop', 'rate', 'ended', 'looped']) {
      this._engineH[ev] = () => this.onEngine(ev);
      this.engine.addEventListener(ev, this._engineH[ev]);
    }
    this._engineH.blocked = () => toast('Touche lecture pour démarrer le son');
    this.engine.addEventListener('blocked', this._engineH.blocked);
    this._engineH.unplayable = () => toast('Cet appareil ne sait pas lire ce format audio. Mets le téléphone et le navigateur à jour, ou essaie avec Chrome.', 9000);
    this.engine.addEventListener('unplayable', this._engineH.unplayable);
    this.el.querySelector('[data-r="dur"]').textContent = fmtTime(s.duration || this.engine.duration);
    this.updateOptionOutputs();
    this.applyPartMute();
    this._clSolo = false; this.chordLiveSolo(); // pistes rechargées : le solo des accords joués est remis
    this.frame(true);
    this.startMeters();
  }

  onEngine(ev) {
    const playBtn = this.el?.querySelector('.play');
    if (!playBtn) return;
    if (ev === 'play' || ev === 'pause' || ev === 'ended') {
      playBtn.innerHTML = icon(this.engine.playing ? 'pause' : 'play');
      playBtn.setAttribute('aria-label', this.engine.playing ? 'Pause' : 'Lecture');
      if (this.engine.playing) this.requestWake(); else this.releaseWake();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = this.engine.playing ? 'playing' : 'paused';
    }
    if (ev === 'seek') { this.userScrollAt = 0; this.frame(true); }
    if (ev === 'loop') { this.renderLoop(); this.progressStart(); }
    if (ev === 'looped') this.progressStep();
    if (ev === 'ended') this.onEnded();
    if ((ev === 'play' || ev === 'pause') && this.r20On) this.r20Leds();
    if (ev === 'play') this.scoreView?.userPlay();
    if (this.take?.live && (ev === 'pause' || ev === 'ended' || ev === 'seek' || ev === 'loop')) this.stopTake();
  }

  onEnded() {
    if (this.take) return;
    this.learn?.onEnded();
    if (this.concert) { this.concert.ended(); return; }
    if (this.ctx.setlist && this.ctx.index < this.ctx.setlist.songs.length - 1) {
      toast('Morceau suivant dans 3 secondes…');
      this.autoNext = setTimeout(() => this.app.playFromSetlist(this.ctx.setlist, this.ctx.index + 1), 3000);
    }
  }

  async togglePlay() {
    if (this._delay) { this.cancelDelay(); return; } // 2e appui pendant l'attente : on annule
    if (this.engine.playing) { this.engine.pause(); return; }
    const d = +(this.prefsCache?.startDelay || 0);
    if (d > 0 && !this._delaySkip) { this.startDelay(d); return; }
    this._delaySkip = false;
    const p = this.song.prefs;
    if (p.countIn) {
      const bpm = this.song.bpm || 100;
      this.showCountdown(bpm);
      await this.engine.countIn(bpm * 1, 4);
    } else {
      await this.engine.play();
    }
  }

  /** Départ différé : laisse le temps de lancer l'enregistrement de la Zoom et de se placer. */
  startDelay(sec) {
    const ov = document.createElement('div');
    ov.className = 'delay-ov';
    ov.innerHTML = `<div class="delay-n"></div><p>Départ dans…</p><div class="delay-acts"><button class="btn primary" data-d="now">Démarrer maintenant</button><button class="btn" data-d="stop">Annuler</button></div>`;
    this.el.querySelector('.player-main, main, .lyrics-wrap')?.appendChild(ov) || this.el.appendChild(ov);
    const end = performance.now() + sec * 1000;
    const tick = () => {
      const left = Math.ceil((end - performance.now()) / 1000);
      if (left <= 0) { this.cancelDelay(); this._delaySkip = true; this.togglePlay(); return; }
      ov.querySelector('.delay-n').textContent = left;
      this._delay.raf = setTimeout(tick, 100);
    };
    this._delay = { ov };
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('[data-d]');
      if (!b) return;
      this.cancelDelay();
      if (b.dataset.d === 'now') { this._delaySkip = true; this.togglePlay(); }
    });
    tick();
  }

  cancelDelay() {
    if (!this._delay) return;
    clearTimeout(this._delay.raf);
    this._delay.ov.remove();
    this._delay = null;
  }

  showCountdown(bpm) {
    const el = this.el.querySelector('.countdown');
    const period = 60 / bpm / this.engine.rate;
    el.hidden = false;
    let n = 4;
    el.textContent = n;
    const iv = setInterval(() => {
      n--;
      if (n <= 0) { clearInterval(iv); el.hidden = true; return; }
      el.textContent = n;
    }, period * 1000);
  }

  startMeters() {
    clearInterval(this.meterTimer);
    this.meterTimer = setInterval(() => {
      if (!this.el || !this.engine.playing) return;
      const lv = this.engine.levels();
      this.el.querySelectorAll('.strip[data-id]').forEach((strip) => {
        const l = strip.querySelector('.level');
        if (!l) return;
        const v = lv[strip.dataset.id] || 0;
        l.style.height = `${Math.round(v * ((strip.querySelector('.fader').clientHeight || 150) - 20))}px`;
      });
    }, 60);
  }

  async requestWake() {
    try { if ('wakeLock' in navigator && !this.wake) { this.wake = await navigator.wakeLock.request('screen'); this.wake.addEventListener('release', () => { this.wake = null; }); } } catch { /* */ }
  }

  /** Appareil qui suit, son coupé : on rappelle comment entendre son mixage. */
  ownMixHint() {
    const L = this.app.live;
    if (!this.ownMix || L?.role !== 'follow' || L.sound || this._hinted) return;
    this._hinted = true;
    toast('Le son est coupé sur cet appareil : touche 🔇 dans le bandeau « Suit… » pour entendre ton mixage', 5000);
  }

  releaseWake() { try { this.wake?.release(); } catch { /* */ } this.wake = null; }

  setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const s = this.song;
    navigator.mediaSession.metadata = new MediaMetadata({ title: s.title || 'MusiMix', artist: s.artist || '', artwork: [{ src: new URL('assets/icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
    const h = {
      play: () => this.engine.play(), pause: () => this.engine.pause(),
      seekbackward: () => this.engine.skip(-5), seekforward: () => this.engine.skip(5),
      seekto: (d) => this.engine.seek(d.seekTime),
      previoustrack: this.ctx.setlist ? () => this.app.playFromSetlist(this.ctx.setlist, this.ctx.index - 1) : null,
      nexttrack: this.ctx.setlist ? () => this.app.playFromSetlist(this.ctx.setlist, this.ctx.index + 1) : null,
    };
    for (const [k, fn] of Object.entries(h)) { try { navigator.mediaSession.setActionHandler(k, fn); } catch { /* */ } }
  }

  // ───────────────────────────────────────────────────── synchronisation ──

  get t() { return this.engine.displayTime + (this.song.prefs.offset || 0) / 1000; }

  frame(force = false) {
    if (!this.el) return;
    const t = this.t;
    if (this.mode === 'score') this.scoreView?.update(this.engine.displayTime ?? this.engine.currentTime, force);
    const dur = this.song.duration || this.engine.duration || 0;
    // barre de lecture
    const pct = dur ? Math.min(100, (this.engine.currentTime / dur) * 100) : 0;
    this.$track.querySelector('.done').style.width = pct + '%';
    this.$track.querySelector('.head').style.left = pct + '%';
    this.$track.setAttribute('aria-valuenow', Math.round(this.engine.currentTime));
    this.$track.setAttribute('aria-valuetext', fmtTime(this.engine.currentTime));
    this.el.querySelector('[data-r="cur"]').textContent = fmtTime(this.engine.currentTime);
    if (dur && !this.$track.getAttribute('aria-valuemax')) this.$track.setAttribute('aria-valuemax', Math.round(dur));

    this.syncLines(t, force);
    this.syncChords(t, force);
    if (this.mode === 'grid') this.syncGrid(t, force);
    if (this.mode === 'road') this.road?.frame();
    this.learn?.frame(t);
  }

  syncLines(t, force) {
    if (this.synced) {
      const tl = this.timedLines;
      let i = -1;
      let lo = 0, hi = tl.length - 1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (tl[mid].s <= t + 0.05) { i = mid; lo = mid + 1; } else hi = mid - 1; }
      const li = i >= 0 ? tl[i].li : -1;
      if (li !== this.curLine || force) {
        const prev = this.lineEls.get(this.curLine);
        prev?.classList.remove('cur');
        prev?.querySelectorAll('.w').forEach((w) => { w.classList.remove('sung', 'singing'); w.style.removeProperty('--p'); });
        this.lineEls.forEach((p, k) => p.classList.toggle('past', k < li && p.classList.contains('lyric')));
        const cur = this.lineEls.get(li);
        cur?.classList.add('cur');
        this.curLine = li;
        this.curWords = cur ? [...cur.querySelectorAll('.w[data-s]')].map((w) => ({ w, s: +w.dataset.s, e: +w.dataset.e })) : [];
        if (this.mode === 'stage') this.renderBig(i);
        if (this.mode === 'score') this.renderScoreLyrics(false, i);
      }
      // karaoké mot à mot
      for (const x of this.curWords || []) {
        if (t >= x.e) { if (!x.done) { x.w.classList.add('sung'); x.w.classList.remove('singing'); x.done = true; } }
        else if (t >= x.s) { x.done = false; x.w.classList.remove('sung'); x.w.classList.add('singing'); x.w.style.setProperty('--p', `${((t - x.s) / Math.max(0.05, x.e - x.s)) * 100}%`); }
        else if (x.done !== null) { x.w.classList.remove('sung', 'singing'); x.done = null; }
      }
      if (this.mode === 'stage') this.syncBigWords(t);
      this.autoScroll(this.lineEls.get(this.curLine), force);
    } else if (this.mode === 'lyrics') {
      // sans synchro : défilement proportionnel à la durée, en pause si on fait défiler à la main
      const dur = this.song.duration || this.engine.duration;
      if (!dur || !this.engine.playing || performance.now() - this.userScrollAt < 4000) return;
      const L = this.$lyrics;
      const max = L.scrollHeight - L.clientHeight;
      const target = (t / dur) * max;
      this.smoothScrollTo(target);
    }
  }

  autoScroll(lineEl, force) {
    if (this.mode !== 'lyrics' || !lineEl || this.editing.on) return;
    if (!force && performance.now() - this.userScrollAt < 4000) return;
    this.el.querySelector('.follow-btn').hidden = true;
    const L = this.$lyrics;
    const target = lineEl.offsetTop - L.clientHeight * 0.32;
    if (force) { this._scrolling = true; L.scrollTop = target; setTimeout(() => { this._scrolling = false; }, 50); }
    else this.smoothScrollTo(target);
  }

  smoothScrollTo(target) {
    const L = this.$lyrics;
    const cur = L.scrollTop;
    const d = target - cur;
    if (Math.abs(d) < 1) return;
    this._scrolling = true;
    L.scrollTop = cur + d * 0.14;
    clearTimeout(this._scrollT);
    this._scrollT = setTimeout(() => { this._scrolling = false; }, 80);
  }

  renderBig(i) {
    const tl = this.timedLines;
    const doc = this.vdoc || this.song.doc;
    const cur = i >= 0 ? doc.lines[tl[i].li] : null;
    const nxt = doc.lines[tl[i + 1]?.li];
    let tag = '';
    if (i >= 0) {
      for (let k = tl[i].li; k >= 0; k--) if (doc.lines[k].type === 'section') { tag = doc.lines[k].label; break; }
    }
    const curHtml = cur ? lyricLine(cur, tl[i].li, this.display, 'cur now-line') : '<p class="ln now-line" style="color:var(--ink-3)">…</p>';
    const nextHtml = nxt ? `<div class="next-line">${esc(nxt.text)}</div>` : '';
    this.$big.innerHTML = `${tag ? `<div class="tag">${esc(tag)}</div>` : ''}${curHtml}${nextHtml}`;
    this.bigWords = [...this.$big.querySelectorAll('.now-line .w[data-s]')].map((w) => ({ w, s: +w.dataset.s, e: +w.dataset.e }));
    this.layoutStageHud();
  }

  /** Accord en Scène : déplaçable partout sur la page, sans jamais recouvrir les paroles. */
  layoutStageHud(drag) {
    const stage = this.el.querySelector('.stage'), hud = stage?.querySelector('.stage-hud');
    if (!hud || this.mode !== 'stage' || !hud.offsetWidth) return;
    if (!hud.dataset.drag) {
      hud.dataset.drag = '1';
      hud.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.hud-size')) return;
        e.preventDefault(); e.stopPropagation(); hud.setPointerCapture(e.pointerId); hud.classList.add('drag');
        const r = hud.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        const mv = (ev) => { const sr = stage.getBoundingClientRect(); this.layoutStageHud({ x: ev.clientX - sr.left - dx, y: ev.clientY - sr.top - dy, live: true }); };
        const up = (ev) => { hud.classList.remove('drag'); hud.removeEventListener('pointermove', mv); hud.removeEventListener('pointerup', up); hud.removeEventListener('pointercancel', up); const sr = stage.getBoundingClientRect(); this.layoutStageHud({ x: ev.clientX - sr.left - dx, y: ev.clientY - sr.top - dy }); this.app.setPref('stageHudPos', this.prefsCache.stageHudPos); };
        hud.addEventListener('pointermove', mv); hud.addEventListener('pointerup', up); hud.addEventListener('pointercancel', up);
      });
      if (window.ResizeObserver) new ResizeObserver(() => this.layoutStageHud()).observe(stage);
    }
    const z = this.prefsCache?.stageHudZoom || 1;
    hud.style.zoom = z;
    const W = stage.clientWidth, H = stage.clientHeight, w = hud.offsetWidth * z, h = hud.offsetHeight * z, m = 10;
    const P = (this.prefsCache ||= {}).stageHudPos || { fx: 0.5, fy: 0 };
    let x, y;
    if (drag) { x = drag.x; y = drag.y; } else { x = P.fx * (W - w); y = P.fy * (H - h); }
    x = Math.max(m, Math.min(W - w - m, x)); y = Math.max(m, Math.min(H - h - m, y));
    if (!drag?.live) {
      // zone des paroles (agrandie un peu) : on en sort par le côté le plus proche
      const sr = stage.getBoundingClientRect();
      let T = null;
      this.$big.querySelectorAll('.tag, .ln, .next-line, .big-chord').forEach((el) => {
        const r = el.getBoundingClientRect(); if (!r.width) return;
        const q = { l: r.left - sr.left - 14, t: r.top - sr.top - 14, r: r.right - sr.left + 14, b: r.bottom - sr.top + 14 };
        T = T ? { l: Math.min(T.l, q.l), t: Math.min(T.t, q.t), r: Math.max(T.r, q.r), b: Math.max(T.b, q.b) } : q;
      });
      if (T && x < T.r && x + w > T.l && y < T.b && y + h > T.t) {
        const c = [
          { x: T.l - w, y }, { x: T.r, y }, { x, y: T.t - h }, { x, y: T.b },
        ].filter((p) => p.x >= m - 0.5 && p.x <= W - w - m + 0.5 && p.y >= m - 0.5 && p.y <= H - h - m + 0.5);
        if (c.length) { const best = c.reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a)); x = best.x; y = best.y; }
      }
      if (drag) this.prefsCache.stageHudPos = { fx: W > w ? x / (W - w) : 0, fy: H > h ? y / (H - h) : 0 };
    }
    hud.style.left = `${Math.round(x / z)}px`; hud.style.top = `${Math.round(y / z)}px`; hud.style.transform = 'none';
  }

  syncBigWords(t) {
    for (const x of this.bigWords || []) {
      if (t >= x.e) { x.w.classList.add('sung'); x.w.classList.remove('singing'); }
      else if (t >= x.s) { x.w.classList.add('singing'); x.w.style.setProperty('--p', `${((t - x.s) / Math.max(0.05, x.e - x.s)) * 100}%`); }
      else x.w.classList.remove('sung', 'singing');
    }
  }

  syncChords(t, force) {
    const tl = this.timeline;
    if (!tl.length || !this.hasTimedChords) {
      if (force) this.showAllChords();
      return;
    }
    const times = this._chordTimes || (this._chordTimes = tl.map((c) => c.t ?? Infinity));
    if (this._chordTimesFor !== tl) { this._chordTimes = tl.map((c) => c.t ?? Infinity); this._chordTimesFor = tl; }
    const idx = lowerBound(this._chordTimes, t + 0.06) - 1;
    if (idx !== this.lastChordIdx || force) {
      const prevC = tl[this.lastChordIdx];
      if (prevC) this.chordEls.get(`${prevC.li}|${prevC.ci}`)?.classList.remove('now');
      this.lastChordIdx = idx;
      const c = tl[idx];
      if (c) this.chordEls.get(`${c.li}|${c.ci}`)?.classList.add('now');
      if (this.mode === 'score' && this.song.score?.showLyrics) this.markScoreChord(c);
      let n = idx + 1;
      while (tl[n] && c && tl[n].name === c.name) n++;
      this.showChord(c ? c.name : null, tl[n]?.name || null);
    }
    const c = tl[idx];
    if (c) {
      const p = Math.min(1, Math.max(0, (t - c.t) / Math.max(0.1, (c.e - c.t))));
      this.el.querySelector('.chord-progress i').style.width = (p * 100) + '%';
    }
  }

  showChord(name, next) {
    const d = this.display;
    const shown = name ? d(name) : '';
    const nextShown = next ? d(next) : '';
    this.el.querySelectorAll('[data-r="now"]').forEach((e) => { e.textContent = shown || '–'; });
    if (this.improOn && name !== this._improChord) { this._improChord = name; this.renderImpro(); }
    if (this.mode === 'stage' && !this.synced) {
      this.$big.innerHTML = `<div class="tag">Accord</div><div class="now-line big-chord">${esc(shown || '–')}</div>${nextShown ? `<div class="next-line">ensuite ${esc(nextShown)}</div>` : ''}`;
    }
    this.el.querySelectorAll('[data-r="next"]').forEach((e) => { e.innerHTML = nextShown ? `<small>ensuite</small>${esc(nextShown)}` : ''; });
    if (this.hudOn()) {
      const hk = shown + '|' + nextShown + '|' + this.instrument + '|' + (this.voicingIdx[shown] || 0);
      if (hk !== this._hudKey) {
        this._hudKey = hk;
        const dg = shown ? (this.part === 'bass' ? bassSvg(shown) : diagramSVG(shown, this.instrument, { index: this.voicingIdx[shown] || 0 })) : '';
        this.el.querySelectorAll('[data-r="hud"]').forEach((e) => { e.innerHTML = shown ? `<div class="hud-txt"><b>${esc(shown)}</b>${nextShown ? `<small>ensuite <i>${esc(nextShown)}</i></small>` : ''}</div><div class="hud-dg">${dg}</div>` : ''; });
        if (this.mode === 'score') this.layoutHud();
        if (this.mode === 'stage') this.layoutStageHud();
      }
    }
    const key = shown + '|' + this.instrument + '|' + (this.voicingIdx[shown] || 0) + '|' + nextShown;
    if (key === this._diagKey) return;
    this._diagKey = key;
    const dg = this.el.querySelector('[data-r="diagram"]');
    const fm = this.el.querySelector('[data-r="formula"]');
    const mini = this.el.querySelector('[data-r="mini"]');
    const fsd = this.el.querySelector('[data-r="fs-dg"]');
    if (!shown) { dg.innerHTML = ''; fm.textContent = ''; mini.innerHTML = ''; if (fsd) fsd.innerHTML = ''; return; }
    if (this.part === 'bass') {
      const b = bassSvg(shown);
      dg.innerHTML = `<div>${b}<div class="alt">Note de basse · quinte en pâle</div></div>`;
      fm.textContent = nextShown ? `ensuite ${nextShown}` : '';
      mini.innerHTML = b; if (fsd) fsd.innerHTML = b;
      return;
    }
    const idx = this.voicingIdx[shown] || 0;
    const nv = this.instrument === 'piano' ? 0 : voicings(shown, this.instrument).length;
    const main = diagramSVG(shown, this.instrument, { index: idx });
    const nextD = nextShown && this.instrument !== 'piano' ? diagramSVG(nextShown, this.instrument, { index: this.voicingIdx[nextShown] || 0 }).replace('class="fretboard"', 'class="fretboard next"') : '';
    dg.innerHTML = `<div>${main}${nv > 1 ? `<div class="alt">Doigté ${idx % nv + 1}/${nv} · touche pour changer</div>` : ''}</div>${nextD}`;
    const f = chordFormula(shown);
    fm.textContent = f ? f.notes.join(' · ') + (f.bass ? ` / basse ${f.bass}` : '') : '';
    mini.innerHTML = diagramSVG(shown, this.instrument, { index: idx });
    if (fsd) fsd.innerHTML = main;
  }

  /** Va au début d'un accord : juste après son temps, pour que ce soit bien lui qui s'affiche
   *  (avant, on se plaçait 50 ms plus tôt et c'était l'accord précédent qui apparaissait). */
  // ---------- Partition (Guitar Pro / MusicXML) ----------
  scoreDialog() {
    const has = !!this.song.score;
    const d = dialog(`<form method="dialog">
      <h2>Partition</h2>
      <p>Fichier <b>Guitar Pro</b> (.gp, .gpx, .gp5, .gp4, .gp3) ou <b>MusicXML</b> (.musicxml, .mxl, .xml, export de MuseScore). Elle s’affiche dans la vue « Partition », calée sur l’audio du morceau.</p>
      ${has ? `<p class="note">Actuelle : <b>${esc(this.song.score.name || 'partition')}</b></p>` : ''}
      <p class="note">Une <b>tablature texte</b> (.txt copiée d’un site de tabs, lignes « e|---3--- ») marche aussi : elle s’affiche dessinée comme une vraie tablature.</p>
      <label class="field">Ou un lien direct vers le fichier<input type="url" name="url" placeholder="https://…/morceau.gp5"></label>
      <label class="field">Ou colle une tablature texte<textarea name="tab" rows="4" placeholder="e|-----3---|&#10;B|---3-----|&#10;…" style="font-family:ui-monospace,monospace;font-size:12px"></textarea></label>
      <div class="actions">${has ? '<button type="button" class="btn ghost danger" data-v="del">Retirer</button>' : ''}<button class="btn ghost" value="">Annuler</button><button type="button" class="btn" data-v="tab">Utiliser la tablature collée</button><button type="button" class="btn" data-v="url">Depuis le lien</button><button type="button" class="btn primary" data-v="file">Ouvrir un fichier</button></div></form>`);
    const form = d.el.querySelector('form');
    d.el.addEventListener('click', (e) => {
      const v = e.target.closest('[data-v]')?.dataset.v;
      if (!v) return;
      // le sélecteur de fichier doit s'ouvrir dans le clic même (sinon le navigateur le bloque)
      const picked = v === 'file' ? pickFiles({ accept: '.gp,.gpx,.gp3,.gp4,.gp5,.musicxml,.mxl,.xml,.txt,text/plain', multiple: false }) : null;
      d.close(v);
      run(v, picked);
    });
    const run = async (v, picked) => {
      try {
        if (v === 'del') { this.scoreView?.destroy(); this.scoreView = null; delete this.song.score; await db.putSong(this.song); this.refreshScoreButtons(); if (this.mode === 'score') this.setMode('lyrics'); toast('Partition retirée'); return; }
        let blob, name;
        if (v === 'file') {
          const [f] = (await picked) || [];
          if (!f) return;
          blob = f; name = f.name;
        } else if (v === 'url') {
          const url = new FormData(form).get('url')?.toString().trim();
          if (!url) { toast('Colle d’abord le lien du fichier'); return; }
          toast('Téléchargement de la partition…');
          const r = await fetch(url);
          if (!r.ok) throw new Error(`le lien répond ${r.status}`);
          blob = await r.blob(); name = decodeURIComponent(url.split('/').pop().split('?')[0]) || 'partition';
        } else if (v === 'tab') {
          const txt = new FormData(form).get('tab')?.toString() || '';
          if (!isAsciiTab(txt)) { toast('Je ne reconnais pas de tablature (lignes e|--- B|--- …) dans ce texte'); return; }
          blob = new Blob([txt], { type: 'text/plain' }); name = 'tablature.txt';
        } else return;
        await this.setScoreBlob(blob, name);
      } catch (err) { toast(`Partition impossible : ${explain(err)}`, 6000); }
    };
  }

  async setScoreBlob(blob, name) {
    // tablature texte (.txt) : dessinée par MusiMix
    let fmt;
    if (/\.txt$/i.test(name) || /^text\//.test(blob.type || '')) {
      const txt = await blob.text();
      if (!isAsciiTab(txt)) { toast('Ce fichier texte ne contient pas de tablature reconnue (lignes e|--- B|--- …)', 6000); return; }
      fmt = 'asciitab';
    } else if (!SCORE_EXT.test(name)) toast('Ce n’est peut-être pas une partition : essai quand même…');
    const blobId = await db.putBlob(blob);
    this.song.score = { blobId, name, mime: blob.type || 'application/octet-stream', track: 0, layout: 'both', sync: { firstBar: 0, offset: 0, auto: true }, ...(fmt ? { fmt } : {}) };
    await db.putSong(this.song);
    this.scoreView?.destroy(); this.scoreView = null;
    this.refreshScoreButtons();
    this.setMode('score');
    toast(`Partition ajoutée : ${name}`);
  }

  refreshScoreButtons() { this.el.querySelectorAll('[data-mode="score"]').forEach((b) => { b.hidden = !this.song.score; }); }

  async mountScore() {
    const sc = this.song.score;
    const view = this.el.querySelector('.score-view');
    const status = (txt) => { const o = view.querySelector('[data-r="sc-status"]'); if (o) o.textContent = txt; };
    view.classList.toggle('atab-mode', sc?.fmt === 'asciitab');
    if (!sc) { view.querySelector('.score-host').innerHTML = '<p class="note" style="padding:20px">Pas de partition pour ce morceau : menu ⋯ → Ajouter une partition.</p>'; return; }
    this.updateScoreBar();
    if (this.scoreView) return;
    const host = view.querySelector('.score-host');
    host.innerHTML = '<p class="note" style="padding:20px">Chargement de la partition…</p>';
    if (!this._scBound) {
      this._scBound = true;
      view.querySelector('.score-bar').addEventListener('click', (e) => {
        const b = e.target.closest('[data-sc]');
        if (b?.dataset.sc === 'bar:toggle') {
          const min = !this.prefsCache?.scoreBarMin;
          (this.prefsCache ||= {}).scoreBarMin = min; this.app.setPref('scoreBarMin', min);
          this.el.querySelector('.score-bar').classList.toggle('min', min);
          return;
        }
        if (!b || (!this.scoreView && !b.dataset.sc.startsWith('lyrics'))) return;
        const [k, v] = b.dataset.sc.split(':');
        if (k === 'layout') this.scoreView.setLayout(v);
        if (k === 'zoom') this.scoreView.setScale((this.song.score.scale || 1) + (v === '+' ? 0.1 : -0.1));
        if (k === 'bar') this.scoreView.nudge({ firstBar: +v });
        if (k === 'off') this.scoreView.nudge({ offset: +v });
        if (k === 'hud') { const on = !this.hudOn(); (this.prefsCache ||= {}).hud = on; this.app.setPref('hud', on); this.applyHud(); this.renderScoreLyrics(true); this.updateScoreBar(); return; }
        if (k === 'auto') { v === 'tab' ? this.calibrateTab() : v === 'lyr' ? this.autoLyrics() : v === 'words' ? this.autoWords() : this.autoScore(); return; }
        if (k === 'loff') {
          const p = this.song.prefs;
          p.offset = Math.round((p.offset || 0) + +v * 1000);
          this.updateOptionOutputs(); this.renderBarMarks(); this.saveSong(); this.curLine = -2; this.frame(true); this.renderScoreLyrics(true);
          toast(`Paroles décalées de ${fmtOffset(p.offset)}`);
        }
        if (k === 'lyrics') { this.song.score.showLyrics = !this.song.score.showLyrics; this.saveSong(); this.renderScoreLyrics(true); }
        this.updateScoreBar();
      });
      view.querySelector('[data-r="sc-track"]').addEventListener('change', (e) => this.scoreView?.setTrack(+e.target.value));
    }
    try {
      const blob = await db.getBlob(sc.blobId);
      if (!blob) throw new Error('fichier absent sur cet appareil (synchro en cours ?)');
      this.scoreView = new (sc.fmt === 'asciitab' ? AsciiTabView : ScoreView)(host, {
        engine: this.engine,
        song: this.song,
        onStatus: status,
        drums: () => this.part === 'drums',
        getDownbeats: () => this.song.downbeats?.length ? this.song.downbeats : (this.barTimes?.() || []),
        save: () => this.saveSong(),
        onRepeat: (si, anchor) => this.tabRepeatMenu(si, anchor),
        onSynced: () => this.takeScoreChords(),
        onTracks: (tracks, cur) => {
          const sel = view.querySelector('[data-r="sc-track"]');
          sel.innerHTML = tracks.map((t) => `<option value="${t.i}" ${t.i === cur ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
          sel.hidden = tracks.length < 2;
        },
      });
      await this.scoreView.mount(new Uint8Array(await blob.arrayBuffer()));
    } catch (err) {
      this.scoreView = null;
      host.innerHTML = `<p class="note" style="padding:20px">Partition impossible à afficher : ${esc(err.message || String(err))}</p>`;
    }
  }

  /**
   * Calage complet sur l'audio : chaque mot posé sur la voix (reconnaissance vocale), chaque accord de la grille
   * posé sur le temps où l'harmonie change, puis rattaché au mot chanté à ce moment. Aperçu avant d'appliquer.
   */
  /** Tablature texte : combien de fois une partie est jouée (choisi à la main), puis proposition de recaler. */
  tabRepeatMenu(si, anchor) {
    const sc = this.song.score;
    if (!sc) return;
    const cur = sc.repeats?.[si] ?? 'auto';
    const set = (v) => {
      sc.repeats = { ...(sc.repeats || {}) };
      if (v === 'auto') delete sc.repeats[si]; else sc.repeats[si] = v;
      this.saveSong();
      this.scoreView?.reparse?.();
      toast('Recale la tablature pour que ce soit pris en compte', 3500);
      setTimeout(() => this.calibrateTab(), 400);
    };
    const it = (v, label) => ({ label: (String(cur) === String(v) ? '✓ ' : '') + label, action: () => set(v) });
    openMenu(anchor, [
      { head: `Partie ${si + 1} : combien de fois ?` },
      it('auto', 'Automatique (MusiMix écoute)'),
      it(1, 'Une seule fois'), it(2, '2 fois'), it(3, '3 fois'), it(4, '4 fois'), it(8, '8 fois'),
      it('loop', 'En boucle : tout au long de la chanson'),
    ]);
  }

  /** Tablature texte : écoute la guitare et pose chaque note sur l'audio. */
  async calibrateTab() {
    const fmtT = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    const s = this.song, sc = s.score;
    if (sc?.fmt !== 'asciitab') return;
    if (this._autoBusy) { toast('Un calage est déjà en cours, patiente…'); return; }
    const gtr = s.stems.find((x) => x.kind === 'guitar' && x.sep);
    const d = dialog(`<div class="dlg cal-dlg">
      <h2>Caler la tablature sur l’audio</h2>
      <p>MusiMix écoute la guitare et pose <b>chaque note de la tablature</b> sur le moment où elle est jouée. Ensuite, la tablature défile avec la musique, et toucher une note y fait sauter la lecture.</p>
      ${gtr ? '' : '<p class="callout">Pas de piste Guitare séparée : le calage écoutera le morceau entier et sera bien moins précis. Pour le meilleur résultat : « Tout préparer » (séparer les pistes) d’abord.</p>'}
      <p class="note">La tablature doit correspondre à cet enregistrement (même version, mêmes parties). Une partie notée « x4 » est jouée 4 fois ; une partie « à répéter tout au long de la chanson » (ou « repeat », « en boucle ») est rejouée autant de fois que dans le morceau, même entre les autres parties. Quelques secondes à une minute selon l’appareil.</p>
      <label class="field">Début du vrai morceau (facultatif, en secondes)
        <span class="row" style="display:flex;gap:8px;align-items:center"><input type="number" name="start" min="0" step="0.5" placeholder="automatique" value="${sc.tabStart ?? ''}" style="flex:1"><button type="button" class="btn small ghost" data-here>Position actuelle (${fmtT(this.engine.currentTime)})</button></span>
        <small class="note">Utile si l’enregistrement commence par autre chose (guitariste qui s’accorde, bruits, parlé) : rien de la tab ne sera posé avant.</small></label>
      <div class="cal-prog" hidden><div class="bar"><i></i></div><p class="note" data-r="msg">Démarrage…</p></div>
      <div class="cal-res" hidden></div>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button><button class="btn primary" data-go>Caler</button></div></div>`, { dismissable: false, cls: 'cal-d' });
    const el = d.el, go = el.querySelector('[data-go]');
    const inp = el.querySelector('[name="start"]');
    el.querySelector('[data-here]').addEventListener('click', () => { inp.value = Math.max(0, Math.round(this.engine.currentTime * 2) / 2); });
    go.addEventListener('click', async () => {
      const st = inp.value === '' ? null : Math.max(0, +inp.value);
      sc.tabStart = st;
      go.disabled = true; el.querySelector('.cal-prog').hidden = false;
      const bar = el.querySelector('.bar i'), msg = el.querySelector('[data-r="msg"]');
      const prog = (p) => { bar.style.width = Math.round(p.progress * 100) + '%'; msg.textContent = p.message; };
      this._autoBusy = true;
      try {
        const [{ parseAsciiTab }, TS, { decodeAt }] = await Promise.all([import('../asciitab.js'), import('../tabsync.js'), import('../wav.js')]);
        prog({ progress: 0.01, message: gtr ? 'Lecture de la piste Guitare…' : 'Lecture du morceau…' });
        const src = gtr || s.stems.find((x) => x.kind === 'mix') || s.stems[0];
        if (!src) throw new Error('pas d’audio dans ce morceau');
        const buf = await decodeAt(await db.getBlob(src.blobId), TS.TS_SR);
        const x = new Float32Array(buf.length);
        for (let c = 0; c < buf.numberOfChannels; c++) { const ch = buf.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += ch[i] / buf.numberOfChannels; }
        const parsed = applyRepeats(parseAsciiTab(await (await db.getBlob(sc.blobId)).text()), sc.repeats);
        const r = await TS.alignTab(parsed, x, { onProgress: prog, startAt: st });
        sc.tabSync = { v: 1, ev: r.events, conf: r.conf, src: gtr ? 'guitar' : 'mix', at: Date.now() };
        await db.putSong(s);
        this.scoreView?.setSync?.(sc.tabSync);
        el.querySelector('.cal-prog').hidden = true;
        const box = el.querySelector('.cal-res'); box.hidden = false;
        const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
        box.innerHTML = `<p><b>${r.events.length}</b> notes posées, de ${fmt(r.start)} à ${fmt(r.end)}.${r.repeated?.length ? ` Parties reprises : ${r.repeated.map(([k, n]) => `<b>${esc(parsed.systems[k]?.label || `partie ${k + 1}`)}</b> × ${n}`).join(', ')}.` : ''}</p>
          <p class="note">${r.conf >= 0.6 ? 'Bonne correspondance entre la tab et l’audio.' : r.conf >= 0.45 ? 'Correspondance moyenne : vérifie en écoutant, certains passages peuvent être décalés.' : 'Correspondance faible : la tab ne semble pas suivre cet enregistrement (autre version ?), ou la guitare est mal isolée.'}</p>
          <p class="note">Lance la lecture : un curseur suit les notes. Touche une note pour y aller.</p>`;
        go.hidden = true;
      } catch (err) {
        console.error(err);
        msg.textContent = 'Calage impossible : ' + (err.message || err);
        go.disabled = false;
      } finally { this._autoBusy = false; }
    });
  }

  /** Repères des parties ramenés au temps des paroles (temps audio + décalage). */
  marksDoc() {
    const m = this.song.sectionMarks, off = (this.song.prefs?.offset || 0) / 1000;
    return m?.length ? (off ? m.map((x) => ({ ...x, t: x.t + off })) : m) : null;
  }

  /** Repères des parties : le début de chaque partie (intro, couplet, refrain…), pour aider le calage mot à mot. */
  marksDialog() {
    const s = this.song;
    const secs = [];
    s.doc.lines.forEach((l, li) => { if (l.type === 'section') secs.push({ n: secs.length, li, label: l.label || sectionLabelFr(l.kind) }); });
    if (!secs.length) { toast('Pas de parties dans ce morceau : ajoute [Intro], [Couplet], [Refrain]… dans l’éditeur'); return; }
    const marks = new Map((s.sectionMarks || []).filter((m) => m.t != null).map((m) => [m.n, m]));
    const cur = (x) => { const m = marks.get(x.n); return m && (!m.label || m.label === x.label) ? m.t : null; };
    const shown = (x) => this.sections.find((y) => y.li === x.li)?.t ?? null;
    const f = (t) => (t == null ? '' : `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`);
    const parse = (v) => { v = String(v).trim().replace(',', '.'); if (!v) return null; const m = v.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/); return m ? (+(m[1] || 0)) * 60 + +m[2] : NaN; };
    const d = dialog(`<div class="dlg marks-d">
      <h2>Repères des parties</h2>
      <p class="note">Indique quand commence chaque partie. Ce n’est qu’une aide : le calage reste fait sur la voix, mot à mot, mais il ne pourra plus mettre les paroles d’une partie avant son début ou dans la suivante. Le plus simple : lance la lecture et touche <b>Maintenant</b> au début de chaque partie. Laisse vide si tu ne sais pas.</p>
      <ul class="marks-list">${secs.map((x) => `<li data-n="${x.n}"><b>${esc(x.label)}</b>
        <input type="text" inputmode="decimal" class="mk-t" value="${f(cur(x))}" placeholder="${shown(x) != null ? f(shown(x)) : 'm:ss'}" aria-label="Début de ${esc(x.label)}">
        <button type="button" class="btn small" data-m="now">Maintenant</button>
        <button type="button" class="icon-btn" data-m="go" aria-label="Écouter à partir de là">${icon('play')}</button></li>`).join('')}</ul>
      <div class="marks-play"><button type="button" class="btn" data-m="pp">${icon('play')} Lecture / pause</button><span class="note" data-r="mk-now">0:00.0</span></div>
      <div class="actions"><button type="button" class="btn ghost danger" data-m="clear">Tout effacer</button><span style="flex:1"></span><button class="btn ghost" data-close="">Fermer</button><button type="button" class="btn primary" data-m="cal">Enregistrer et recaler</button></div></div>`, { cls: 'marks-dlg' });
    const el = d.el;
    const tick = () => { if (!el.isConnected) return; el.querySelector('[data-r="mk-now"]').textContent = f(this.engine.currentTime); this._mkRaf = requestAnimationFrame(tick); };
    tick();
    const save = async () => {
      const out = [];
      let bad = false;
      el.querySelectorAll('.marks-list li').forEach((li) => {
        const n = +li.dataset.n, t = parse(li.querySelector('.mk-t').value);
        if (Number.isNaN(t)) { bad = true; li.querySelector('.mk-t').classList.add('bad'); return; }
        li.querySelector('.mk-t').classList.remove('bad');
        if (t != null) out.push({ n, label: secs[n].label, t: Math.max(0, +t.toFixed(2)) });
      });
      if (bad) { toast('Un temps n’est pas lisible : écris-le comme 1:23.5'); return false; }
      if (out.length) s.sectionMarks = out; else delete s.sectionMarks;
      // effet immédiat : une ligne qui sort de sa partie y est remise tout de suite (le calage affinera ensuite)
      const moved = out.length ? fitToMarks(s.doc, this.marksDoc(), (s.duration || this.engine.duration) + (s.prefs.offset || 0) / 1000) : 0;
      await db.putSong(s);
      this.afterDocChange();
      if (moved) toast(`${moved} ligne${moved > 1 ? 's' : ''} remise${moved > 1 ? 's' : ''} dans sa partie`, 2500);
      return true;
    };
    el.addEventListener('change', (e) => { if (e.target.matches('.mk-t')) save(); });
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      const li = b.closest('li[data-n]');
      const m = b.dataset.m;
      if (m === 'now') { li.querySelector('.mk-t').value = f(this.engine.currentTime); await save(); toast(`${secs[+li.dataset.n].label} : ${f(this.engine.currentTime)}`, 1500); }
      else if (m === 'go') { const t = parse(li.querySelector('.mk-t').value) ?? shown(secs[+li.dataset.n]); if (t != null && !Number.isNaN(t)) { await this.engine.seek(Math.max(0, t - 1)); if (!this.engine.playing) this.engine.play(); } }
      else if (m === 'pp') this.togglePlay();
      else if (m === 'clear') { el.querySelectorAll('.mk-t').forEach((x) => { x.value = ''; }); await save(); toast('Repères effacés'); }
      else if (m === 'cal') { if (await save()) { d.close(); this.calibrateAudio(); } }
    });
  }

  async calibrateAudio() {
    if (this._autoBusy) { toast('Un calage est déjà en cours, patiente…'); return; }
    const s = this.song;
    const hasVoice = s.stems.some((x) => x.kind === 'vocals');
    const d = dialog(`<div class="dlg cal-dlg">
      <h2>Caler paroles et accords sur l’audio</h2>
      <p>MusiMix écoute la voix pour poser <b>chaque mot</b>, puis l’harmonie pour poser <b>chaque accord de ta grille</b> sur le bon mot. Tes accords et leur ordre sont gardés.</p>
      ${hasVoice ? '' : '<p class="callout">Pas de piste Voix séparée : le calage écoutera le morceau entier, il sera moins précis. Pour le meilleur résultat : « Tout préparer » (séparer les pistes) d’abord.</p>'}
      <p class="note">Premier usage : téléchargement du modèle d’écoute (132 Mo, une seule fois). Ensuite 1 à 5 minutes selon l’appareil.</p>
      <div class="cal-prog" hidden><div class="bar"><i></i></div><p class="note" data-r="msg">Démarrage…</p></div>
      <div class="cal-res" hidden></div>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button><button class="btn primary" data-go>Caler</button></div></div>`, { dismissable: false, cls: 'cal-d' });
    const el = d.el;
    const go = el.querySelector('[data-go]');
    go.addEventListener('click', async () => {
      if (go.dataset.apply) return;
      go.disabled = true; el.querySelector('.cal-prog').hidden = false;
      const bar = el.querySelector('.bar i'), msg = el.querySelector('[data-r="msg"]');
      this._autoBusy = true;
      let res;
      try {
        const { calibrate } = await import('../lyricsync.js');
        res = await calibrate(s, (id) => db.getBlob(id), { onProgress: (p) => { bar.style.width = Math.round(p.progress * 100) + '%'; msg.textContent = p.message; } });
      } catch (err) {
        console.error(err);
        msg.textContent = 'Calage impossible : ' + (err.message || err);
        go.disabled = false; this._autoBusy = false;
        return;
      }
      this._autoBusy = false;
      el.querySelector('.cal-prog').hidden = true;
      const r = res.report;
      const box = el.querySelector('.cal-res');
      box.hidden = false;
      const ch = res.changes;
      box.innerHTML = `<p><b>${r.words}</b> mots posés sur la voix (${r.lines} lignes)${r.chords ? `, <b>${r.chords}</b> accords posés sur l’audio` : ''}.${r.shift ? ` Grille et audio décalés de ${r.shift} demi-ton${r.shift > 1 ? 's' : ''} (capo ou accordage) : pris en compte.` : ''}</p>
        ${ch.length ? `<p>${ch.length} accord${ch.length > 1 ? 's changent' : ' change'} de mot :</p><ul class="cal-list">${ch.slice(0, 80).map((c) => `<li><b class="ch">${esc(c.name)}</b> <s>${esc(c.from)}</s> → <b>${esc(c.to)}</b><small>${esc(c.line)}</small></li>`).join('')}</ul>` : '<p>Aucun accord ne change de mot : ta grille était déjà bien placée.</p>'}
        ${r.introAt ? `<p class="note">Intro instrumentale prise en compte : les paroles ne commencent pas avant ${fmtTime(r.introAt)}. Si ce n’est pas juste, pose les <b>Repères des parties</b> (Préparation).</p>` : ''}
        ${s.sectionMarks?.length ? `<p class="note">${s.sectionMarks.length} repère${s.sectionMarks.length > 1 ? 's' : ''} de partie pris en compte.</p>` : ''}
        ${r.lowConf ? `<p class="note">${r.lowConf} ligne${r.lowConf > 1 ? 's' : ''} à vérifier (vocalises, chœurs, ou texte un peu différent de ce qui est chanté).</p>` : ''}
        ${r.keptLrc ? `<p class="note">${r.keptLrc} ligne${r.keptLrc > 1 ? 's gardent' : ' garde'} le minutage du LRC (la voix n’y était pas assez claire).</p>` : ''}
        <p class="note">Tu pourras revenir en arrière : menu ⋯ → « Annuler le calage ».</p>`;
      go.disabled = false; go.textContent = 'Appliquer'; go.dataset.apply = '1';
      go.onclick = async () => {
        s.calUndo = { lines: JSON.stringify(s.doc.lines), offset: s.prefs.offset || 0, at: Date.now() };
        s.doc.lines = res.lines;
        s.prefs.offset = 0;
        await db.putSong(s);
        d.close();
        this.afterDocChange();
        toast(`Calé sur l’audio : ${r.words} mots${ch.length ? `, ${ch.length} accords déplacés` : ''}`, 6000);
      };
    });
  }

  undoCalibration() {
    const s = this.song, u = s.calUndo;
    if (!u) return;
    s.doc.lines = JSON.parse(u.lines);
    s.prefs.offset = u.offset;
    delete s.calUndo;
    db.putSong(s);
    this.afterDocChange();
    toast('Calage annulé : paroles et accords comme avant');
  }

  /** Après un changement des lignes (calage, annulation) : tout est redessiné. */
  afterDocChange() {
    this._display = null;
    this.renderLyrics(); this.renderKeyChip(); this.renderImpro?.(); this.renderBarMarks?.();
    this.renderOptions(); this.updateOptionOutputs(); this.curLine = -2; this.lastChordIdx = -2;
    this.frame(true); this.renderScoreLyrics?.(true);
  }

  /** Écoute la piste Voix et règle le décalage des paroles. */
  async autoLyrics() {
    if (this._autoBusy) { toast('Un calage est déjà en cours, patiente quelques secondes…'); return; }
    this._autoBusy = true;
    toast('Calage des paroles : écoute de la voix…', 20000);
    try {
      const { alignLyrics, alignFromScore } = await import('../autoalign.js?v=4.28.4');
      // 1) la partition contient les paroles et elle est calée : c'est la référence la plus sûre
      let r = null;
      if (this.song.score) {
        if (!this.scoreView) { const m = this.mode; this.setMode('score', false); await new Promise((ok) => setTimeout(ok, 2500)); if (m !== 'score') this.setMode(m, false); }
        let syl = [];
        try { syl = this.scoreView?.scoreLyrics?.() || []; } catch (e) { console.error(e); }
        const fs = typeof alignFromScore === 'function' && alignFromScore(this.song, syl);
        window.__mmAuto = { syl: syl.slice(0, 40), nSyl: syl.length, fs, downs: this.scoreView?._downs?.length };
        if (fs && fs.n >= 3 && fs.conf >= 0.4) r = { ...fs, src: 'partition' };
        else this._autoWhy = `partition : ${syl.length} syllabes lues, ${fs ? `${fs.n} lignes d'accord sur ${fs.of}` : 'aucune ligne reconnue'}`;
      }
      else this._autoWhy = '';
      // 2) sinon, on écoute la piste Voix
      if (!r) r = await alignLyrics(this.song);
      if (r.src !== 'partition' && r.conf < 0.12) { toast(`Calage automatique pas assez sûr : règle le décalage à l’oreille${this._autoWhy ? ` (${this._autoWhy})` : ''}`, 9000); return; }
      const p = this.song.prefs, before = p.offset || 0;
      p.offset = Math.round(-r.shift * 1000);
      this.updateOptionOutputs(); this.renderBarMarks(); this.saveSong(); this.curLine = -2; this.frame(true); this.renderScoreLyrics(true); this.updateScoreBar?.();
      toast(`Paroles calées sur la ${r.src}${r.n ? ` (${r.n} lignes reconnues)` : ''} : décalage ${fmtOffset(p.offset)}${before && before !== p.offset ? ` (avant : ${fmtOffset(before)})` : ''}${r.conf < 0.3 ? ' · à vérifier' : ''}`, 7000);
    } catch (err) { console.error(err); toast(explain(err), 6000); }
    finally { this._autoBusy = false; }
  }

  /** Minutage mot à mot pris dans les paroles écrites sous les notes de la partition. */
  async autoWords() {
    if (this._autoBusy) { toast('Un calage est déjà en cours, patiente quelques secondes…'); return; }
    if (!this.scoreView) { toast('Ouvre la vue Partition d’abord'); return; }
    toast('Mot à mot : lecture des paroles de la partition…', 8000);
    this._autoBusy = true;
    try {
      const syl = this.scoreView.scoreLyrics?.() || [];
      if (!syl.length) { toast('Cette partition ne contient pas de paroles (ni sous les notes, ni en texte au-dessus)', 6000); return; }
      const { wordsFromScore } = await import('../autoalign.js?v=4.28.4');
      const s = this.song, p = s.prefs;
      const backup = JSON.stringify(s.doc.lines), offBefore = p.offset || 0;
      // le décalage actuel est intégré aux temps (les lignes absentes de la partition restent en place)
      const off = offBefore / 1000;
      if (off) for (const l of s.doc.lines) if (l.type === 'lyric' && l.s != null) { l.s -= off; if (l.e != null) l.e -= off; l.words?.forEach((w) => { w.s -= off; if (w.e != null) w.e -= off; }); }
      const r = await wordsFromScore(s, syl);
      if (!r) { s.doc.lines = JSON.parse(backup); toast(`Trop peu de mots retrouvés dans la partition (${syl.length} syllabes lues) : rien n’a été changé`, 7000); return; }
      p.offset = 0;
      await db.putSong(s);
      this._undoWords = { lines: backup, offset: offBefore };
      this.renderLyrics(); this.curLine = -2; this.frame(true); this.updateOptionOutputs(); this.renderScoreLyrics(true);
      toast(`Mot à mot : ${r.lines} lignes calées d’après la partition (${r.words} mots sur ${r.total})`, 7000);
    } catch (err) { console.error(err); toast(explain(err), 6000); }
    finally { this._autoBusy = false; }
  }

  /** Écoute le début du morceau et y pose la 1re note de la partition. */
  async autoScore() {
    if (this._autoBusy) { toast('Un calage est déjà en cours, patiente quelques secondes…'); return; }
    if (!this.scoreView) return;
    this._autoBusy = true;
    toast('Calage de la partition : écoute du début du morceau…', 4000);
    try {
      const { musicStart } = await import('../autoalign.js?v=4.28.4');
      const onset = await musicStart(this.song);
      const r = this.scoreView.autoStart(onset);
      if (!r) toast('Pas de note trouvée dans la partition', 5000);
      else { this.updateScoreBar(); toast(`Partition calée : la musique démarre à ${onset.toFixed(1).replace('.', ',')} s → mes. ${r.firstBar + 1}, ${fmtOffset(r.offset * 1000)}. Ajuste à l’oreille si besoin.`, 8000); }
    } catch (err) { console.error(err); toast(explain(err), 6000); }
    finally { this._autoBusy = false; }
  }

  /**
   * Grilles écrites en mesures (« | Am | F G | % | ») sans minutage : chaque mesure écrite prend,
   * dans l'ordre, une mesure de l'horloge maître à partir de la mesure de départ (réglable).
   */
  applyWrittenBars(off) {
    const s = this.song, lines = s.doc.lines.filter((l) => l.bars?.length);
    if (!lines.length) { this.writtenGrid = false; return; }
    const timed = lines.some((l) => l.chords.some((c) => c.t != null && !c.auto));
    this.writtenGrid = !timed;
    if (timed) return;
    const bars = this.masterClock().bars;
    if (!bars.length) return;
    const bpb = this.masterClock().bpb || 4;
    let k = s.clock?.gridStart ?? this.autoGridStart(lines, bars);
    for (const l of lines) {
      let ci = 0;
      l.bars.forEach((names) => {
        const a = bars[k], z = bars[k + 1] ?? (a + (this.masterClock().gap || 2));
        names.forEach((n, j) => {
          const slot = names.length === 1 ? 0 : Math.round((j * bpb) / names.length);
          const c = l.chords[ci++];
          if (c && a != null) { c.t = a + (slot * (z - a)) / bpb + off; c.auto = true; }
        });
        k++;
      });
    }
  }

  /** Mesure de départ d'une grille écrite : celle où ses accords collent le mieux aux accords entendus dans l'audio. */
  autoGridStart(lines, bars) {
    const det = this.song.detectedChords;
    if (this._gsAuto != null) return this._gsAuto;
    if (!det?.length) return (this._gsAuto = 0);
    const seq = lines.flatMap((l) => l.bars.map((b) => b[0])).slice(0, 48);
    const at = (t) => { for (const d of det) if (d.s <= t + 0.05 && t < d.e) return d.name; return null; };
    let best = 0, bestScore = -1;
    for (let st = 0; st < Math.min(40, bars.length - seq.length); st++) {
      let sc = 0;
      seq.forEach((n, i) => { const d = at(bars[st + i] + 0.1); if (d && sameChord(d, n)) sc += /m(?!aj)/.test(d) === /m(?!aj)/.test(n) ? 1 : 0.5; });
      if (sc > bestScore) { bestScore = sc; best = st; }
    }
    return (this._gsAuto = best);
  }

  /**
   * Vue des paroles avec les accords de la PARTITION (si elle en a, qu'elle est calée et que les paroles le sont) :
   * chaque accord est posé sur le mot chanté à ce moment-là ; les accords entre deux phrases forment une ligne d'accords.
   * Rien n'est enregistré : la grille d'origine reste intacte (et revient en mode Modifier).
   */
  viewDoc(off) {
    const s = this.song, sc = s.score;
    this.vdocFromScore = false; this.scoreChordsWeak = false; this.vdocFromDetect = false;
    if (this.editing?.on) return s.doc;
    let src = null;
    if (sc?.chords?.length && sc.useChords !== false) src = sc.chords;
    else {
      // pas de grille écrite sur les paroles : on y pose les accords trouvés à l'écoute (ceux de la vue Grille)
      const nTxt = s.doc.lines.reduce((n, l) => n + (l.type === 'lyric' ? (l.chords?.length || 0) : 0), 0);
      const det = (s.detectedChords || []).filter((d) => d.name && d.name !== 'N' && d.e - d.s >= 0.35);
      if (nTxt || det.length < 2) return s.doc;
      src = []; for (const d of det) { if (src.length && src[src.length - 1].name === d.name) continue; src.push({ t: d.s, name: d.name }); }
      this.vdocFromDetect = true;
    }
    const lines = s.doc.lines.map((l) => ({ ...l, chords: l.type === 'lyric' ? [] : l.chords }));
    const lyr = []; lines.forEach((l, i) => { if (l.type === 'lyric' && l.s != null) lyr.push(i); });
    if (lyr.length < 2) { this.vdocFromDetect = false; return s.doc; }
    // les lignes d'accords seules (intro, solo) sont remplacées par celles de la partition
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].type === 'chords') lines.splice(i, 1);
    const L = []; lines.forEach((l, i) => { if (l.type === 'lyric' && l.s != null) L.push(i); });
    const endOf = (k) => { const l = lines[L[k]]; const we = l.words?.length ? (l.words[l.words.length - 1].e ?? l.words[l.words.length - 1].s + 0.5) : (l.e ?? l.s + 3); return Math.min(we + 0.6, lines[L[k + 1]]?.s ?? Infinity); };
    const gaps = new Map(); // index de ligne de paroles → accords joués juste avant
    for (const c0 of src) {
      const t = c0.t + off;
      let k = -1; for (let j = 0; j < L.length; j++) if (lines[L[j]].s - 0.35 <= t) k = j; else break;
      if (k < 0 || t > endOf(k)) { const nk = k + 1; if (!gaps.has(nk)) gaps.set(nk, []); gaps.get(nk).push({ name: c0.name, t, fixed: true }); continue; }
      const l = lines[L[k]], toks = tokenize(l.text);
      let pos = 0;
      if (l.words?.length === toks.length) {
        // mot dont le début est le plus proche du changement d'accord (un accord joué un peu avant la syllabe va sur elle)
        let w = 0, best = Infinity;
        for (let i = 0; i < toks.length; i++) {
          const d = l.words[i].s - t; // > 0 : le mot commence après l'accord
          const cost = d >= 0 ? d * 1.6 : -d; // on préfère un peu le mot qui suit (anticipation), sans aller trop loin
          if (d <= 0.6 && cost < best) { best = cost; w = i; }
        }
        pos = toks[w].start;
      }
      else { const f = Math.max(0, Math.min(1, (t - l.s) / Math.max(0.5, (l.e ?? l.s + 3) - l.s))); pos = Math.round(f * l.text.length); }
      const ch = l.chords, last = ch[ch.length - 1];
      if (last && last.pos >= pos) { if (last.t + 0.25 > t) { last.name = c0.name; continue; } pos = Math.min(l.text.length, last.pos + 1); }
      ch.push({ pos, name: c0.name, t, fixed: true });
    }
    // garde-fou : si la partition pose bien moins d'accords sur les paroles que le texte n'en a
    // (partition sans grille, mal calée, ou seulement quelques accords), on garde les accords du texte
    const nText = s.doc.lines.reduce((n, l) => n + (l.type === 'lyric' ? (l.chords?.length || 0) : 0), 0);
    const nPlaced = L.reduce((n, i) => n + lines[i].chords.length, 0);
    if (!this.vdocFromDetect && nText >= 4 && nPlaced < nText * 0.6) { this.scoreChordsWeak = true; return s.doc; }
    this.scoreChordsWeak = false;
    // accord joué juste avant une phrase (jusqu'à 1,5 s avant le premier mot) : posé sur le premier mot,
    // pas sur une ligne d'accords à part au-dessus (il paraissait « trop haut »)
    for (const [nk, cs] of gaps) {
      const l = lines[L[nk]];
      const c = cs[cs.length - 1];
      if (!l || !c) continue;
      const s0 = l.words?.[0]?.s ?? l.s;
      if (s0 - c.t > 1.5) continue;
      const p0 = tokenize(l.text)[0]?.start ?? 0;
      if (l.chords.length && l.chords[0].pos <= p0) continue; // le premier mot a déjà son accord
      l.chords.unshift({ ...c, pos: p0 });
      cs.pop();
      if (!cs.length) gaps.delete(nk);
    }
    // lignes d'accords entre les phrases (après le titre de partie s'il y en a un)
    [...gaps.keys()].sort((a, b) => b - a).forEach((k) => {
      const cs = gaps.get(k);
      let at = k < L.length ? L[k] : lines.length;
      // partie restée vide (ex. « Intro » dont on a retiré les accords écrits) juste avant : les accords y vont
      let j = at - 1; while (j >= 0 && lines[j].type === 'blank') j--;
      if (j >= 0 && lines[j].type === 'section') {
        let h = j - 1; while (h >= 0 && lines[h].type === 'blank') h--;
        if (h >= 0 && lines[h].type === 'section') at = h + 1;
      }
      lines.splice(at, 0, { type: 'chords', text: '', chords: cs.map((c, i) => ({ ...c, pos: i })) });
    });
    this.vdocFromScore = !this.vdocFromDetect;
    return { ...s.doc, lines };
  }

  /** Relève les accords de la partition (après chaque calage) et les garde avec le morceau. */
  takeScoreChords() {
    const sc = this.song.score;
    if (!sc || !this.scoreView) return;
    const ch = this.scoreView.scoreChords?.() || [];
    const bars = (this.scoreView._downs || []).map((d) => Math.round((d + (this.scoreView._off || 0)) * 1000) / 1000);
    const bpb = this.scoreView.score?.masterBars?.[0]?.timeSignatureNumerator || 4;
    const dr = (this.scoreView.scoreDrums?.() || []).map((n) => [n.t, n.pitch, n.vel]);
    const sig = JSON.stringify([ch, bars, bpb, dr]);
    if (sig === JSON.stringify([sc.chords || [], sc.bars || [], sc.bpb || 4, sc.drums || []])) return;
    if (dr.length) sc.drums = dr; else delete sc.drums;
    sc.chords = ch; sc.bars = bars; sc.bpb = bpb;
    this.applyClock();
    this.saveSong();
    if (sc.useChords !== false) { this.renderLyrics(); this.lastChordIdx = -2; this.frame(true); }
    if (ch.length && !this._scChordToast) { this._scChordToast = true; toast(`Accords pris dans la partition (${ch.length} changements) : leur moment suit la tablature`, 5000); }
  }

  /** Bandeau de paroles (ligne en cours + suivante, avec accords) au-dessus de la partition. */
  renderScoreLyrics(force = false, idx) {
    const wrap = this.el.querySelector('.sc-lyrics');
    if (!wrap) return;
    this.initBandGrip();
    const on = !!this.song.score?.showLyrics, hud = this.hudOn();
    wrap.hidden = !on && !hud;
    const box = wrap.querySelector('.scl-body');
    box.hidden = !on;
    if (!on) return;
    if (!this.synced) { box.innerHTML = '<p class="note">Paroles non calées sur l’audio : lance « Tout préparer » ou importe un .lrc pour les voir défiler ici.</p>'; return; }
    const tl = this.timedLines || [];
    let i = idx;
    if (i == null || force) {
      const t = this.t; i = -1;
      for (let k = 0; k < tl.length; k++) { if (tl[k].s <= t + 0.05) i = k; else break; }
    }
    const pick = (k) => { const ln = tl[k] && this.lineEls.get(tl[k].li); return ln ? ln.outerHTML : ''; };
    const cur = i >= 0 ? pick(i) : '';
    const next = pick(i + 1);
    box.innerHTML = `<div class="scl-cur">${cur || '<p class="ln note">…</p>'}</div><div class="scl-next">${next}</div>`;
    box.querySelectorAll('.cur,.past,.sung,.singing,.now').forEach((e) => e.classList.remove('cur', 'past', 'sung', 'singing', 'now'));
    this.markScoreChord(this.timeline?.[this.lastChordIdx]);
    this.layoutHud();
  }

  /** Poignée du bas du bandeau : glisser vers le bas / le haut agrandit / réduit accord et paroles. */
  initBandGrip() {
    const band = this.el.querySelector('.sc-lyrics');
    if (!band) return;
    const grip = band.querySelector('.sc-grip');
    if (grip && !grip.dataset.on) {
      grip.dataset.on = '1';
      band.style.setProperty('--bz', this.prefsCache?.scBandZoom || 1);
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId); grip.classList.add('on'); document.body.classList.add('noselect');
        const y0 = e.clientY, z0 = this.prefsCache?.scBandZoom || 1;
        const mv = (ev) => {
          const z = Math.max(0.6, Math.min(3, Math.round(z0 * (1 + (ev.clientY - y0) / 160) * 100) / 100));
          (this.prefsCache ||= {}).scBandZoom = z; band.style.setProperty('--bz', z); this.layoutHud();
        };
        const up = () => { grip.classList.remove('on'); document.body.classList.remove('noselect'); grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); this.app.setPref('scBandZoom', this.prefsCache.scBandZoom); };
        grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
      });
      grip.addEventListener('dblclick', () => { (this.prefsCache ||= {}).scBandZoom = 1; band.style.setProperty('--bz', 1); this.app.setPref('scBandZoom', 1); this.layoutHud(); });
    }
  }

  /** Accord du bandeau : déplaçable à gauche ou à droite des paroles, sans jamais les recouvrir. */
  layoutHud(dragX) {
    const band = this.el.querySelector('.sc-lyrics'), hud = band?.querySelector('.hud');
    if (!hud || band.hidden || !hud.offsetWidth) return;
    if (!hud.dataset.drag) {
      hud.dataset.drag = '1';
      hud.addEventListener('pointerdown', (e) => {
        e.preventDefault(); hud.setPointerCapture(e.pointerId); hud.classList.add('drag');
        const dx = e.clientX - hud.getBoundingClientRect().left;
        const mv = (ev) => this.layoutHud(ev.clientX - band.getBoundingClientRect().left - dx);
        const up = () => { hud.classList.remove('drag'); hud.removeEventListener('pointermove', mv); hud.removeEventListener('pointerup', up); hud.removeEventListener('pointercancel', up); this.app.setPref('hudPos', this.prefsCache.hudPos); };
        hud.addEventListener('pointermove', mv); hud.addEventListener('pointerup', up); hud.addEventListener('pointercancel', up);
      });
      if (window.ResizeObserver) new ResizeObserver(() => this.layoutHud()).observe(band);
    }
    const W = band.clientWidth, w = hud.offsetWidth, br = band.getBoundingClientRect();
    let L = W / 2, R = W / 2;
    band.querySelectorAll('.scl-body .ln').forEach((ln) => { const r = ln.getBoundingClientRect(); if (r.width) { L = Math.min(L, r.left - br.left); R = Math.max(R, r.right - br.left); } });
    const zones = { left: [8, L - w - 16], right: [R + 16, W - w - 8] };
    const pos = (this.prefsCache ||= {}).hudPos || { side: 'left', f: 0 };
    if (dragX != null) {
      const side = dragX + w / 2 < W / 2 ? 'left' : 'right', [a, b] = zones[side];
      pos.side = side; pos.f = b > a ? Math.max(0, Math.min(1, (dragX - a) / (b - a))) : side === 'left' ? 0 : 1;
      this.prefsCache.hudPos = pos;
    }
    const [a, b] = zones[pos.side] || zones.left;
    const x = b >= a ? a + pos.f * (b - a) : (pos.side === 'right' ? W - w - 8 : 8);
    hud.style.left = `${Math.round(x)}px`;
  }

  applyHud() {
    this._hudKey = null;
    this.el.classList.toggle('hud-off', !this.hudOn());
    const c = this.timeline?.[this.lastChordIdx];
    this.lastChordIdx = -2; this.frame(true);
  }

  applyRail() {
    const off = !!this.prefsCache?.railOff;
    this.el.classList.toggle('rail-off', off);
    this.el.querySelector('.rail-open').hidden = !off;
  }

  hudOn() { return this.prefsCache?.hud !== false; }

  markScoreChord(c) {
    const box = this.el.querySelector('.sc-lyrics');
    if (!box || box.hidden) return;
    box.querySelectorAll('.now').forEach((e) => e.classList.remove('now'));
    if (!c) return;
    const src = this.chordEls.get(`${c.li}|${c.ci}`);
    const line = src?.closest('.ln[data-li]');
    if (!line) return;
    const all = [...line.querySelectorAll('.c')], k = all.indexOf(src);
    const copy = box.querySelector(`.scl-cur .ln[data-li="${line.dataset.li}"]`);
    copy?.querySelectorAll('.c')[k]?.classList.add('now');
  }

  updateScoreBar() {
    const sc = this.song.score;
    if (!sc) return;
    const v = this.el.querySelector('.score-view');
    v.querySelectorAll('[data-sc^="layout:"]').forEach((b) => b.classList.toggle('on', b.dataset.sc === `layout:${sc.layout || 'both'}`));
    const s = sc.sync || {};
    v.querySelector('.score-bar').classList.toggle('min', !!this.prefsCache?.scoreBarMin);
    const hb = v.querySelector('.sc-hud-btn'); hb.classList.toggle('on', this.hudOn()); hb.setAttribute('aria-pressed', String(this.hudOn()));
    const lb = v.querySelector('.sc-lyr-btn');
    lb.classList.toggle('on', !!sc.showLyrics); lb.setAttribute('aria-pressed', String(!!sc.showLyrics));
    v.querySelector('.sc-loff').hidden = !sc.showLyrics;
    v.querySelector('[data-r="sc-loff"]').textContent = fmtOffset(this.song.prefs.offset);
    v.querySelector('[data-r="sc-bar"]').textContent = `mes. ${(s.firstBar || 0) + 1}`;
    v.querySelector('[data-r="sc-off"]').textContent = `${(s.offset || 0) >= 0 ? '+' : '−'}${Math.abs(s.offset || 0).toFixed(2).replace('.', ',')} s`;
  }

  // ---------- Impro : notes qui vont avec le morceau ----------
  improKey() {
    const p = this.song.prefs;
    const own = parseKey(p.improKey);
    if (own) return own;
    return this.display.soundingKey || songKey(this.song) || { pc: 0, minor: false };
  }

  toggleImpro(force) {
    this.improOn = force ?? !this.improOn;
    const panel = this.el.querySelector('.impro-panel');
    panel.hidden = !this.improOn;
    this.el.classList.toggle('has-impro', this.improOn);
    this.el.querySelectorAll('[data-act="impro"]').forEach((b) => b.classList.toggle('on', this.improOn));
    if (this.improOn) {
      if (!this._improBound) {
        this._improBound = true;
        panel.addEventListener('click', (e) => {
          const t = e.target.closest('[data-im]');
          if (!t) return;
          const k = t.dataset.im;
          const o = this.improOpts;
          if (k === 'close') { this.toggleImpro(false); return; }
          if (k in o && typeof o[k] === 'boolean') o[k] = !o[k];
          if (k === 'names') o.names = o.names === 'notes' ? 'degrees' : 'notes';
          if (k.startsWith('inst:')) { this.setInstrument(k.slice(5)); }
          this.app.setPref('impro', o);
          this.renderImpro();
        });
        panel.addEventListener('change', (e) => {
          if (e.target.matches('[data-im-key]')) {
            this.song.prefs.improKey = e.target.value || null;
            this.saveSong();
            this.renderImpro();
          }
        });
      }
      this._improChord = this.timeline?.[this.lastChordIdx]?.name ?? null;
      this.renderImpro();
    }
  }

  get improOpts() {
    if (!this._improOpts) this._improOpts = { penta: true, scale: true, current: true, blues: false, names: 'notes', ...(this.prefsSnap?.impro || {}) };
    return this._improOpts;
  }

  renderImpro() {
    const panel = this.el?.querySelector('.impro-panel');
    if (!panel || panel.hidden) return;
    const o = this.improOpts;
    const key = this.improKey();
    const p = this.song.prefs;
    const chord = this._improChord ? this.soundingName(this._improChord) : null;
    const L = improLayers(key, chord, o);
    const inst = this.instrument;
    const S = SCALES[key.minor ? 'minor' : 'major'];
    const auto = !parseKey(p.improKey);
    const keyOpts = ALL_KEYS.map((k) => { const v = pcName(k.pc, k) + (k.minor ? 'm' : ''); return `<option value="${v}" ${!auto && k.pc === key.pc && k.minor === key.minor ? 'selected' : ''}>${keyLabelFr(k)}</option>`; }).join('');
    const chip = (k, label, on, cls = '') => `<button type="button" class="im-chip ${cls} ${on ? 'on' : ''}" data-im="${k}">${label}</button>`;
    const board = inst === 'piano' ? keysSvg(L, key, { names: o.names }) : neckSvg(L, key, { instrument: inst, capo: p.capo || 0, names: o.names });
    panel.innerHTML = `
      <div class="im-head">
        <b>Impro</b>
        <label class="im-key">Tonalité <select data-im-key><option value="" ${auto ? 'selected' : ''}>${esc(keyLabelFr(this.display.soundingKey || songKey(this.song) || key))} (auto)</option>${keyOpts}</select></label>
        <span class="im-now">${chord ? `Accord : <b>${esc(this.display(this._improChord))}</b>` : ''}</span>
        <span class="im-sp"></span>
        <span class="seg im-inst">${['guitar', 'ukulele', 'bass', 'piano'].map((i) => `<button type="button" data-im="inst:${i}" class="${inst === i ? 'on' : ''}">${INST_NAMES[i]}</button>`).join('')}</span>
        <button type="button" class="icon-btn im-x" data-im="close" aria-label="Fermer l’impro">✕</button>
      </div>
      <div class="im-legend">
        ${chip('current', '<i class="sw chord"></i>Accord en cours', o.current)}
        ${chip('penta', '<i class="sw penta"></i>Toujours bonnes <small>(pentatonique)</small>', o.penta)}
        ${chip('scale', `<i class="sw scale"></i>Reste de la gamme ${S.label}`, o.scale)}
        ${chip('blues', '<i class="sw blues"></i>Note blues', o.blues)}
        ${chip('names', o.names === 'notes' ? 'Noms : notes' : 'Noms : degrés', true, 'plain')}
      </div>
      <div class="im-board">${board}</div>`;
  }

  // ---------- Enregistrer sa prise ----------
  takeDialog(preset = {}) {
    if (this.el.classList.contains('play-mode')) { this.el.classList.remove('play-mode'); this.el.classList.add('work'); } // enregistrer = travailler (bouton REC visible pour arrêter)
    if (!this.engine.tracks?.length) { toast('Ajoute d’abord l’audio du morceau'); return; }
    const NA = this._na; // module des entrées séparées (appli Android), chargé à l'avance
    const multi = !!NA?.nativeAudio() && this.app.isAdmin;
    if (!multi && (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined')) { toast('Enregistrement impossible dans ce navigateur', 5000); return; }
    const s = this.song;
    let chosen = [];
    try { chosen = JSON.parse(localStorage.getItem('mmx-take-inputs') || '[]'); } catch { /* */ }
    const names = multi ? NA.inputNames(8) : [];
    const hasVoice = s.stems.some((st) => st.kind === 'vocals' || st.kind === 'backing');
    const pos = this.engine.currentTime;
    const takes = s.stems.filter((st) => st.kind === 'take');
    const single = takes.filter((st) => !st.take?.group); // les prises multipistes (R20) se refont en entier
    const d = dialog(`<form method="dialog" class="take-dlg">
      <h2>Enregistrer ma prise</h2>
      <p>Chante ou joue par-dessus le morceau : ta prise devient une piste du mixage, calée sur la chanson.</p>
      <p class="take-tip">🎧 Mets un <b>casque</b> : sans casque, le micro reprend aussi le morceau.</p>
      ${multi ? `<div class="take-ins"><b>Entrées à enregistrer</b> <small class="note">une piste par entrée, en WAV 24 bits (R20 en Multitrack)</small>
        <div class="take-ins-l">${names.map((n, i) => `<label class="check"><input type="checkbox" name="in" value="${i}" ${chosen.includes(i) ? 'checked' : ''}> ${i + 1} · ${esc(n)}</label>`).join('')}</div>
        <small class="note">Aucune cochée : une seule piste, comme avant. Les noms se règlent dans Réglages → Entrées de la R20.</small></div>` : ''}
      ${this.monitorBlock(multi, names)}
      ${hasVoice ? `<label class="check"><input type="checkbox" name="novoice" checked> Couper la voix d’origine pendant la prise</label>` : ''}
      ${single.length && !multi ? `<div class="take-target"><b>Où va la prise ?</b>
        <label><input type="radio" name="target" value="" ${preset.target ? '' : 'checked'}> Nouvelle piste, à côté des autres</label>
        ${single.map((st) => `<label><input type="radio" name="target" value="${st.id}" ${preset.target === st.id ? 'checked' : ''}> Refaire un passage de « ${esc(st.label)} » <small class="note">seul ce que tu rejoues est remplacé</small></label>`).join('')}</div>` : ''}
      ${takes.length ? `<label class="check"><input type="checkbox" name="mutetakes"> Couper mes autres prises pendant l’enregistrement</label>` : ''}
      <div class="take-from"><label><input type="radio" name="from" value="start" ${pos < 2 ? 'checked' : ''}> Depuis le début</label><label><input type="radio" name="from" value="here" ${pos >= 2 ? 'checked' : ''}> Depuis ${fmtTime(pos)}</label></div>
      <p class="note">Pause, ou le bouton ● rouge, pour arrêter.</p>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary rec-go" data-close="go">● Enregistrer</button></div></form>`);
    const form = d.el.querySelector('form');
    this.bindMonitorBlock(d.el, multi);
    d.done.then((v) => {
      if (v !== 'go') return;
      const fd = new FormData(form);
      const inputs = fd.getAll('in').map(Number);
      if (multi) try { localStorage.setItem('mmx-take-inputs', JSON.stringify(inputs)); } catch { /* */ }
      this.startTake({ noVoice: !!fd.get('novoice'), muteTakes: !!fd.get('mutetakes'), from: fd.get('from') || 'here', inputs, names, target: fd.get('target') || null });
    });
  }

  // ---------- Écoute en direct avec effets ----------
  monitorBlock(multi, names) {
    const mode = this.monitor?.mode || 'off';
    let ch = +(localStorage.getItem('mmx-mon-ch') ?? -1);
    if (multi && !(ch >= 0)) { ch = names.findIndex((n) => /voix|micro|chant|mic/i.test(n)); if (ch < 0) ch = 4; }
    return `<div class="take-mon"><div class="tm-h"><b>🎧 Écoute avec effets</b><span class="rec-meter tm-lv"><span data-r="mon-lv"></span></span></div>
      <span class="seg" data-r="mon-seg"><button type="button" data-mon="off">Non</button><button type="button" data-mon="wet">Belle voix · sans retard</button><button type="button" data-mon="full">Studio · avec retard</button></span>
      <small class="note" data-r="mon-note"></small>
      <div class="tm-row">${multi ? `<label>Entrée écoutée <select class="sel-sm" data-r="mon-ch">${names.map((n, i) => `<option value="${i}" ${i === ch ? 'selected' : ''}>${i + 1} · ${esc(n)}</option>`).join('')}</select></label>` : ''}
        <button type="button" class="btn small" data-r="mon-fx">${icon('sparkle')} Régler les effets…</button><button type="button" class="btn small ghost" data-r="mon-beep">🔊 Bip test</button>${multi ? '<button type="button" class="btn small ghost" data-r="mon-fix">🔄 Retrouver le son de la R20</button>' : ''}</div>
      <small class="note mon-diag" data-r="mon-diag"></small>
      <small class="note">Pour t’entendre sans aucun retard, avec les effets de la R20 : <a href="guide-r20.html">guide des réglages son de la R20</a> · Réglages → Ma Zoom R20.</small></div>`;
  }

  bindMonitorBlock(root, multi) {
    const seg = root.querySelector('[data-r="mon-seg"]');
    if (!seg) return;
    const note = root.querySelector('[data-r="mon-note"]');
    const paint = () => {
      const m = this.monitor?.mode || 'off';
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mon === m));
      const lat = this.monitor ? ` Retard estimé : <b>${this.monitor.latencyMs} ms</b>.` : '';
      note.innerHTML = m === 'wet' ? `<b>Belle voix :</b> pour chanter. Ta voix directe passe par la R20 sans retard (laisse son « Direct Monitor » sur On) ; MusiMix ajoute réverbe, écho, doubleur, harmonie. L’égaliseur, le compresseur et l’autotune ne s’entendent pas ici, mais ils seront sur ta prise si tu enregistres.${lat}`
        : m === 'full' ? `<b>Studio :</b> pour régler et tester tous les effets (autotune, égaliseur, nettoyage…) avec un petit retard. Coupe le « Direct Monitor » de la R20 pour ne pas t’entendre deux fois. Les réglages s’appliquent à ta prise, modifiables après.${lat}`
          : 'Entends ton micro avec les effets, même avant d’enregistrer. La prise est gardée sans effets : ils sont rejoués à la lecture, modifiables après coup.';
    };
    seg.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
      const m = b.dataset.mon;
      if (m === 'off') this.stopMonitor(); else await this.startMonitor(m, { multi, channel: +(root.querySelector('[data-r="mon-ch"]')?.value ?? 0) });
      paint();
    }));
    root.querySelector('[data-r="mon-ch"]')?.addEventListener('change', async (e) => {
      try { localStorage.setItem('mmx-mon-ch', e.target.value); } catch { /* */ }
      if (this.monitor) { const m = this.monitor.mode; this.stopMonitor(); await this.startMonitor(m, { multi, channel: +e.target.value }); paint(); }
    });
    root.querySelector('[data-r="mon-fx"]').addEventListener('click', async () => {
      // pour régler, on entend tout (autotune, égaliseur, compresseur…), même avec un petit retard
      if (!this.monitor) await this.startMonitor('full', { multi, channel: +(root.querySelector('[data-r="mon-ch"]')?.value ?? 0) });
      paint(); this.monitorBadge();
      this.liveFxPanel(paint);
    });
    root.querySelector('[data-r="mon-beep"]')?.addEventListener('click', async () => {
      if (!this.monitor) { await this.startMonitor('full', { multi, channel: +(root.querySelector('[data-r="mon-ch"]')?.value ?? 0) }); paint(); }
      this.monitor?.beep();
    });
    // la R20 envoie du silence (réglage d'ouverture qui ne laisse rien passer) : on la rouvre en essayant
    // chaque réglage pendant que l'on chante, et on garde le premier où il y a du son
    root.querySelector('[data-r="mon-fix"]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      const mode = this.monitor?.mode === 'wet' ? 'wet' : 'full';
      toast('Chante ou joue sans t’arrêter quelques secondes…', 6000);
      this.stopMonitor();
      try {
        await this._na.Inputs.stop();
        const st = await this._na.Inputs.start();
        toast(st.silent ? 'Toujours aucun son de la R20 : débranche le câble USB, éteins et rallume la R20 (déjà en Multitrack), rebranche-la' : `Son retrouvé : ${st.channels} entrées à ${Math.round(st.rate / 100) / 10} kHz`, 7000);
      } catch (err) { toast(`R20 : ${explain(err)}`, 6000); }
      await this.startMonitor(mode, { multi, channel: +(root.querySelector('[data-r="mon-ch"]')?.value ?? 0) });
      paint(); btn.disabled = false;
    });
    const lv = root.querySelector('[data-r="mon-lv"]');
    const dg = root.querySelector('[data-r="mon-diag"]');
    let lastDg = 0;
    const tick = () => {
      if (!root.isConnected) return;
      if (dg && performance.now() - lastDg > 500) { lastDg = performance.now(); dg.textContent = this.monitor ? `État : ${this.monitor.diag()}` : ''; }
      lv.style.width = `${Math.min(100, (this.monitor?.inputLevel || 0) * 140)}%`;
      if (this.monitor && (this._latShown !== this.monitor.latencyMs)) { this._latShown = this.monitor.latencyMs; paint(); }
      requestAnimationFrame(tick);
    };
    paint(); tick();
  }

  async startMonitor(mode, { multi = false, channel = 0 } = {}) {
    const s = this.song;
    if (!s.liveFx) s.liveFx = applyPresetFx('v-pop');
    if (this.monitor) { this.monitor.setMode(mode); this.monitorBadge(); return; }
    const { Monitor } = await import('../monitor.js');
    const native = !!(multi && this._na?.nativeAudio());
    const mon = new Monitor({ native, channel, micId: (await this.app.prefs())?.micId || null, mode, fx: s.liveFx, info: () => this.fxInfo() });
    try { await mon.start(); } catch (err) {
      mon.stop();
      toast(err.name === 'NotAllowedError' ? 'Micro refusé : autorise-le pour MusiMix' : `Écoute impossible : ${explain(err)}`, 6000);
      return;
    }
    this.monitor = mon;
    this.monitorBadge();
  }

  stopMonitor() {
    const had = !!this.monitor;
    this.el?.querySelector('.mon-q')?.classList.remove('on');
    this.monitor?.stop();
    this.monitor = null;
    if (had) this.engine?.refreshOutput();
    this.el?.querySelector('.mon-badge')?.remove();
  }

  /** Petit bandeau tant que l'écoute avec effets est allumée. */
  monitorBadge() {
    if (!this.el) return;
    let b = this.el.querySelector('.mon-badge');
    if (!b) {
      b = document.createElement('div');
      b.className = 'mon-badge';
      b.innerHTML = `<button data-mb="fx">🎧 <b>Effets en direct</b></button><button data-mb="mode" title="Changer de mode"><small data-r="mb-mode"></small> ⇄</button><button data-mb="off" aria-label="Arrêter l’écoute avec effets">${icon('close')}</button>`;
      b.querySelector('[data-mb="fx"]').addEventListener('click', () => this.liveFxPanel());
      b.querySelector('[data-mb="mode"]').addEventListener('click', () => {
        if (!this.monitor) return;
        const m = this.monitor.mode === 'full' ? 'wet' : 'full';
        this.monitor.setMode(m); this.monitorBadge();
        toast(m === 'full' ? 'Studio : tous les effets, avec un petit retard (coupe le Direct Monitor de la R20)' : 'Belle voix : sans retard, réverbe et écho par-dessus ta voix directe (Direct Monitor de la R20 sur On)', 5000);
      });
      b.querySelector('[data-mb="off"]').addEventListener('click', () => this.stopMonitor());
      this.el.appendChild(b);
    }
    b.querySelector('[data-r="mb-mode"]').textContent = this.monitor?.mode === 'full' ? 'studio' : 'belle voix';
    this.el.querySelector('.mon-q')?.classList.toggle('on', !!this.monitor);
  }

  /** Bouton 🎧 de la barre : s'entendre avec effets « Belle voix » en un toucher, sans enregistrer (99 % du temps). */
  /** Le micro n'est plus utilisé nulle part (noyau audio) : on rouvre la sortie son (Bluetooth « mains libres »). */
  onMicFree() { if (!this.monitor && !this.take) this.engine?.refreshOutput(); }

  async quickMonitor() {
    if (this.monitor) { this.liveFxPanel(); return; }
    const multi = !!this._na?.nativeAudio();
    let ch = +(localStorage.getItem('mmx-mon-ch') ?? -1);
    if (multi && !(ch >= 0)) { const names = this._na.inputNames(8); ch = names.findIndex((n) => /voix|micro|chant|mic/i.test(n)); if (ch < 0) ch = 4; }
    await this.startMonitor('wet', { multi, channel: Math.max(0, ch) });
    if (this.monitor) toast('🎧 Belle voix : tu t’entends avec réverbe, sans retard. Touche « Effets en direct » pour changer d’effet ou passer en Studio.', 5000);
  }

  /** Des effets qu'on n'entend pas en « Effets seulement » (autotune, égaliseur, compresseur, saturation…) ? */
  needsFull(fx) {
    if (!fx || fx.on === false) return false;
    const on = (k) => fx[k] && fx[k].on;
    return ['tune', 'gate', 'deess', 'eq', 'comp', 'sat', 'width'].some(on);
  }

  liveFxPanel(paint) {
    const mon = this.monitor;
    if (!mon) return;
    const s = this.song;
    openFxPanelFor(this, {
      label: 'Micro', kind: 'take', color: '#e5484d', live: { latency: () => this.monitor?.latencyMs ?? 0 },
      fx: s.liveFx,
      apply: (fx) => {
        s.liveFx = JSON.parse(JSON.stringify(fx));
        // un préréglage avec autotune, égaliseur… ne s'entend qu'en « Voix traitée » : on y passe tout seul
        if (this.monitor?.mode === 'wet' && this.needsFull(fx) && !this._hintFull) { this._hintFull = true; toast('En « Belle voix », autotune, égaliseur et compresseur ne s’entendent pas (ils seront sur ta prise). Pour les tester : mode « Studio ».', 6000); }
        this.monitor?.setFx(fx); this.saveSong();
      },
      chain: () => this.monitor?.chain,
    });
  }

  async startTake(opts) {
    let multi = opts.inputs?.length && this._na?.nativeAudio();
    const pr = await this.app.prefs();
    let rec = multi ? new this._na.NativeTake(this.engine, opts.inputs) : new TakeRecorder(this.engine, { micId: pr?.micId || null, lagMs: pr?.takeLagMs || 0 });
    try { await rec.open(); } catch (err) {
      rec.cancel();
      // R20 en « Stereo Mix » (2 entrées) : au lieu de refuser, on enregistre le mélange stéréo en une seule piste
      if (multi && /n’a que/.test(err.message || '')) {
        rec = new TakeRecorder(this.engine, { micId: pr?.micId || null, lagMs: pr?.takeLagMs || 0 });
        try {
          await rec.open();
          multi = false; opts = { ...opts, inputs: [] };
          toast('R20 en Stereo Mix : prise en une seule piste (mélange de la R20). Pour une piste par entrée, passe-la en Multitrack.', 6000);
        } catch (e2) { rec.cancel(); toast(`Micro inaccessible : ${e2.message}`, 6000); return; }
      } else {
        toast(multi ? `Entrées de la carte son : ${explain(err)}` : err.name === 'NotAllowedError' ? 'Micro refusé : autorise-le pour MusiMix (icône à gauche de l’adresse)' : `Micro inaccessible : ${explain(err)}`, 6000);
        return;
      }
    }
    // les entrées ont pu être rouvertes (R20 repassée en Multitrack) : l'écoute avec effets se rebranche
    if (multi && this.monitor?.o.native) await this.monitor.restart();
    const s = this.song;
    const restore = { rate: s.prefs.rate || 1 };
    for (const st of s.stems) {
      if ((opts.noVoice && (st.kind === 'vocals' || st.kind === 'backing')) || (opts.muteTakes && st.kind === 'take') || st.id === opts.target) this.engine.setTrack(st.id, { mute: true });
    }
    if (this.engine.loop) { this.engine.setLoop(null, null); this.loopA = null; this.renderLoop?.(); }
    if (restore.rate !== 1) { this.engine.setRate(1); toast('Vitesse remise à 100 % pour la prise'); }
    if (opts.from === 'start') this.engine.seek(0);
    this.take = { rec, restore, live: false, multi, names: opts.names, target: opts.target };
    this.el.classList.add('recording');
    const badge = document.createElement('div');
    badge.className = 'rec-badge';
    badge.innerHTML = '<i></i><b>REC</b><span data-r="rec-t">0:00</span><span class="rec-meter"><span></span></span>';
    this.el.appendChild(badge);
    this.take.timer = setInterval(() => {
      badge.querySelector('[data-r="rec-t"]').textContent = fmtTime(rec.elapsed);
      badge.querySelector('.rec-meter span').style.width = `${Math.min(100, rec.level * 140)}%`;
    }, 80);
    await rec.start();
    await this.engine.play();
    if (this.take) this.take.live = true;
  }

  endTakeUi() {
    clearInterval(this.take?.timer);
    this.el?.classList.remove('recording');
    this.el?.querySelector('.rec-badge')?.remove();
  }

  async stopTake() {
    const t = this.take;
    if (!t || t.stopping) return;
    t.stopping = true;
    t.live = false;
    if (this.engine.playing) this.engine.pause();
    this.endTakeUi();
    const s = this.song;
    const res = await t.rec.stop(s.duration || this.engine.duration, t.multi ? (x) => toast(`Récupération des pistes… ${Math.round(x * 100)} %`, 30000) : undefined);
    if (!t.multi && !this.monitor) this.engine.refreshOutput();
    // remet le mixage et la vitesse
    for (const st of s.stems) { const m = s.mix[st.id] || {}; this.engine.setTrack(st.id, { mute: !!m.mute, solo: !!m.solo, vol: m.vol ?? 1 }); }
    if (t.restore.rate !== 1) this.engine.setRate(t.restore.rate);
    this.take = null;
    if (t.multi) { this.monitor?.restart(); await this.keepMultiTake(res, t.names); return; }
    if (!res || res.end - res.start < 1) { toast('Prise trop courte : rien n’a été gardé'); return; }
    const lv = levelOf([res.channel]);
    // directement dans le mixage (touche son nom dans le mixage pour la renommer, refaire un passage ou la supprimer)
    try {
      if (t.target) await this.punchTake(t.target, res);
      else await this.saveTake(res, lv);
      if (lv.peak < 0.02) toast('Prise ajoutée, mais le niveau est très faible : vérifie le micro ou rapproche-toi', 7000);
    } catch (err) { toast(`Échec : ${explain(err)}`, 6000); }
  }

  async saveTake(res, level) {
    const s = this.song;
    let blob, name;
    if (opusSupported()) { blob = await encodeOpus([res.channel], res.sampleRate, { bitrate: 96000 }); name = 'ma-prise.ogg'; }
    else { blob = encodeWav([res.channel], res.sampleRate, 16); blob = blob instanceof Blob ? blob : new Blob([blob], { type: 'audio/wav' }); name = 'ma-prise.wav'; }
    const blobId = await db.putBlob(blob);
    const n = s.stems.filter((st) => st.kind === 'take').length;
    const id = uid();
    s.stems.push({ id, kind: 'take', label: n ? `Ma prise ${n + 1}` : 'Ma prise', blobId, name, mime: blob.type, size: blob.size, level, take: { at: Date.now(), from: res.start, to: res.end } });
    s.stems = sortStems(s.stems);
    s.mix[id] = { vol: 1, mute: false, solo: false, pan: 0 };
    if (this.monitor && s.liveFx) s.mix[id].fx = JSON.parse(JSON.stringify(s.liveFx)); // les effets entendus pendant la prise
    await db.putSong(s);
    const pos = this.engine.currentTime;
    await this.loadAudio();
    this.engine.seek(pos);
    this.renderMixer();
    toast(`« ${s.stems.find((x) => x.id === id).label} » ajoutée au mixage · touche son nom pour la renommer ou refaire un passage`, 6000);
  }

  /**
   * Retour des prises de la R20 : on choisit les fichiers WAV du projet (dossier .zprj de la carte SD) ;
   * chacun devient une prise du morceau, calée à 0:00 (les projets exportés par MusiMix commencent au début du morceau).
   * Les pistes exportées par MusiMix lui-même (01_Voix_…) sont ignorées : elles sont déjà dans le morceau.
   */
  async importR20Takes() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.accept = '.wav,.WAV,audio/wav,audio/x-wav';
    const files = await new Promise((ok) => { inp.onchange = () => ok([...inp.files]); inp.click(); });
    if (!files.length) return;
    const s = this.song;
    const mine = (f) => /^\d{2}_.+\.wav$/i.test(f.name) && !/^REC/i.test(f.name);
    const todo = files.filter((f) => !mine(f));
    const skipped = files.length - todo.length;
    if (!todo.length) { toast('Ces fichiers sont les pistes exportées par MusiMix : rien de nouveau à importer. Choisis les fichiers REC… de la R20.', 7000); return; }
    let ok = 0;
    for (const f of todo) {
      try {
        toast(`Import de ${f.name}… (${ok + 1}/${todo.length})`, 20000);
        const ac = new OfflineAudioContext(1, 1, 44100);
        const buf = await ac.decodeAudioData(await f.arrayBuffer());
        const ch = buf.getChannelData(0);
        let blob, name;
        if (opusSupported()) { blob = await encodeOpus([ch], buf.sampleRate, { bitrate: 128000 }); name = f.name.replace(/\.wav$/i, '.ogg'); }
        else { blob = encodeWav([ch], buf.sampleRate, 16); blob = blob instanceof Blob ? blob : new Blob([blob], { type: 'audio/wav' }); name = f.name; }
        const blobId = await db.putBlob(blob);
        const id = uid();
        const label = `R20 · ${f.name.replace(/\.wav$/i, '')}`;
        s.stems.push({ id, kind: 'take', label, blobId, name, mime: blob.type, size: blob.size, level: levelOf([ch]), take: { at: Date.now(), from: 0, to: buf.duration, r20: true } });
        s.mix[id] = { vol: 1, mute: false, solo: false, pan: 0 };
        ok++;
      } catch (err) { console.error(err); toast(`${f.name} : lecture impossible (${explain(err)})`, 6000); }
    }
    if (!ok) return;
    s.stems = sortStems(s.stems);
    await db.putSong(s);
    const pos = this.engine.currentTime;
    await this.loadAudio();
    this.engine.seek(pos);
    this.renderMixer();
    toast(`${ok} prise${ok > 1 ? 's' : ''} de la R20 ajoutée${ok > 1 ? 's' : ''} au mixage, calée${ok > 1 ? 's' : ''} au début du morceau${skipped ? ` (${skipped} piste${skipped > 1 ? 's' : ''} de MusiMix ignorée${skipped > 1 ? 's' : ''})` : ''}. Touche le nom d’une prise pour la renommer.`, 8000);
  }

  /** Refaire un passage d'une prise : seul ce qui vient d'être enregistré remplace l'ancien, avec des fondus de raccord. */
  async punchTake(id, res) {
    const s = this.song, st = s.stems.find((x) => x.id === id);
    if (!st) return this.saveTake(res, levelOf([res.channel]));
    toast('Raccord du passage…', 20000);
    const old = await db.getBlob(st.blobId);
    const sr = res.sampleRate;
    const ac = new OfflineAudioContext(1, 1, sr);
    const buf = await ac.decodeAudioData(await old.arrayBuffer());
    // ancienne prise → même fréquence que la nouvelle, sur toute la durée
    const n = Math.max(res.channel.length, Math.ceil(buf.duration * sr));
    const oc = new OfflineAudioContext(1, n, sr);
    const src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start();
    const prev = (await oc.startRendering()).getChannelData(0);
    const out = new Float32Array(n); out.set(prev.subarray(0, n));
    let a = Math.max(0, Math.round(res.start * sr)), b = Math.min(n, Math.round(res.end * sr));
    // seul ce que tu as vraiment rejoué remplace l'ancien : le silence avant (le temps de te lancer) et après est ignoré
    { const H = Math.round(0.01 * sr), e = [];
      for (let i = a; i + H <= b; i += H) { let q = 0; for (let j = i; j < i + H; j++) q += res.channel[j] * res.channel[j]; e.push(Math.sqrt(q / H)); }
      const mx = Math.max(0, ...e), thr = Math.max(0.006, mx * 0.08);
      const fi = e.findIndex((v) => v > thr); let li = e.length - 1; while (li > 0 && e[li] <= thr) li--;
      if (fi >= 0 && li > fi) { a = Math.max(a, a + fi * H - Math.round(0.15 * sr)); b = Math.min(b, a + (li - fi) * H + Math.round(0.5 * sr)); } }
    const f = Math.round(0.03 * sr);
    for (let i = a; i < b; i++) {
      const nw = res.channel[i] || 0;
      const g = Math.min(1, (i - a) / f, (b - 1 - i) / f); // fondu enchaîné aux deux bouts
      out[i] = nw * g + out[i] * (1 - g);
    }
    let blob, name;
    if (opusSupported()) { blob = await encodeOpus([out], sr, { bitrate: 96000 }); name = 'ma-prise.ogg'; }
    else { blob = encodeWav([out], sr, 16); blob = blob instanceof Blob ? blob : new Blob([blob], { type: 'audio/wav' }); name = 'ma-prise.wav'; }
    const blobId = await db.putBlob(blob);
    const oldId = st.blobId;
    Object.assign(st, { blobId, name, mime: blob.type, size: blob.size, level: levelOf([out]), take: { ...(st.take || {}), at: Date.now(), from: Math.min(st.take?.from ?? res.start, res.start), to: Math.max(st.take?.to ?? res.end, res.end) } });
    s.mix[id] = { ...(s.mix[id] || {}), mute: false };
    await db.putSong(s);
    db.deleteBlob(oldId).catch(() => {});
    const pos = this.engine.currentTime;
    await this.loadAudio();
    this.engine.seek(pos);
    this.renderMixer();
    toast(`Passage de ${fmtTime(a / sr)} à ${fmtTime(b / sr)} refait dans « ${st.label} »`, 5000);
  }

  /** Renommer une piste du mixage. */
  async renameStem(id) {
    const s = this.song, st = s.stems.find((x) => x.id === id);
    if (!st) return;
    const d = dialog(`<form method="dialog" class="dlg"><h2>Nom de la piste</h2><input name="n" value="${esc(st.label)}" maxlength="40" style="width:100%"><div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">OK</button></div></form>`);
    const inp = d.el.querySelector('input'); setTimeout(() => { inp.focus(); inp.select(); }, 50);
    if ((await d.done) !== 'ok') return;
    const v = inp.value.trim(); if (!v) return;
    st.label = v; this.saveSong(); this.renderMixer();
  }

  /** Déplacer une piste dans le mixage (by : −1 à gauche, +1 à droite…) ; l'ordre est gardé avec le morceau. */
  moveStem(id, by) {
    const s = this.song;
    const order = (this._mixStems || sortStems(s.stems)).map((x) => x.id);
    const i = order.indexOf(id);
    if (i < 0) return;
    const j = Math.max(0, Math.min(order.length - 1, i + by));
    if (j === i) return;
    order.splice(i, 1); order.splice(j, 0, id);
    // les pistes cachées (vides, morceau original) gardent leur place relative à la fin
    const rest = sortStems(s.stems).map((x) => x.id).filter((x) => !order.includes(x));
    [...order, ...rest].forEach((sid, k) => { const st = s.stems.find((x) => x.id === sid); if (st) st.ord = k * 10; });
    this.saveSong(); this.renderMixer();
  }

  /** Menu d'une piste (toucher son nom dans le mixage). */
  stemMenu(anchor, id) {
    const order = (this._mixStems || []).map((x) => x.id), i = order.indexOf(id);
    openMenu(anchor, [
      { icon: 'edit', label: 'Renommer', action: () => this.renameStem(id) },
      ...(i > 0 ? [{ icon: 'back', label: 'Déplacer à gauche', action: () => this.moveStem(id, -1) }] : []),
      ...(i >= 0 && i < order.length - 1 ? [{ icon: 'play', label: 'Déplacer à droite', action: () => this.moveStem(id, 1) }] : []),
      ...(this.song.stems.some((x) => x.ord != null) ? ['-', { icon: 'undo', label: 'Remettre l’ordre habituel', action: () => { this.song.stems.forEach((x) => { delete x.ord; }); this.saveSong(); this.renderMixer(); } }] : []),
    ]);
  }

  /** Menu d'une prise (toucher son nom dans le mixage). */
  takeMenu(anchor, id) {
    const s = this.song, st = s.stems.find((x) => x.id === id);
    if (!st) return;
    openMenu(anchor, [
      { icon: 'edit', label: 'Renommer', action: async () => {
        const d = dialog(`<form method="dialog" class="dlg"><h2>Nom de la piste</h2><input name="n" value="${esc(st.label)}" maxlength="40" style="width:100%"><div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">OK</button></div></form>`);
        const inp = d.el.querySelector('input'); setTimeout(() => { inp.focus(); inp.select(); }, 50);
        if ((await d.done) !== 'ok') return;
        const v = inp.value.trim(); if (!v) return;
        st.label = v; await db.putSong(s); this.renderMixer();
      } },
      { icon: 'back', label: 'Déplacer à gauche', action: () => this.moveStem(id, -1) },
      { icon: 'play', label: 'Déplacer à droite', action: () => this.moveStem(id, 1) },
      { icon: 'sync', label: 'Recaler (avancer / retarder)', action: () => this.nudgeTake(id) },
      ...(!st.take?.group ? [{ icon: 'rec', label: 'Refaire un passage', action: () => this.takeDialog({ target: id }) }] : []),
      { icon: 'rec', label: 'Nouvelle prise (piste en plus)', action: () => this.takeDialog() },
      '-',
      { icon: 'trash', label: 'Supprimer cette prise', danger: true, action: async () => {
        if (!(await confirmBox(`Supprimer « ${st.label} » ?`, 'La piste enregistrée sera effacée de ce morceau.', { ok: 'Supprimer', danger: true }))) return;
        s.stems = s.stems.filter((x) => x.id !== id); delete s.mix[id];
        await db.putSong(s); db.deleteBlob(st.blobId).catch(() => {});
        const pos = this.engine.currentTime; await this.loadAudio(); this.engine.seek(pos); this.renderMixer();
        toast('Prise supprimée');
      } },
    ]);
  }

  /** « Enregistrer le morceau » : on choisit les pistes, puis un fichier audio mélangé, un pack MusiMix ou un nouveau morceau. */
  async exportDialog() {
    const s = this.song;
    const all = sortStems(s.stems).filter((st) => !isEmptyStem(st));
    if (!all.length) { toast('Aucune piste audio dans ce morceau'); return; }
    const solo = all.some((st) => s.mix[st.id]?.solo);
    const heard = (st) => { const m = s.mix[st.id] || {}; return solo ? !!m.solo : !m.mute; };
    const hasTake = all.some((st) => st.kind === 'take');
    const d = dialog(`<form method="dialog" class="dlg export-dlg"><h2>Enregistrer le morceau</h2>
      <p class="note">Coche les pistes à garder. Elles sont prises avec leur volume du mixage et leurs effets (FX).</p>
      <div class="exp-tracks">${all.map((st) => `<label><input type="checkbox" name="t" value="${st.id}" ${heard(st) ? 'checked' : ''}> <i style="background:${STEM_KINDS[st.kind]?.color || 'var(--c-other)'}"></i> ${esc(st.label)}</label>`).join('')}</div>
      <h3>Ce que tu veux obtenir</h3>
      <div class="exp-out">
        <label><input type="radio" name="out" value="audio" checked> <span><b>Un fichier audio</b><br><small class="note">toutes les pistes cochées mélangées, à écouter ou envoyer</small></span></label>
        <label><input type="radio" name="out" value="pack"> <span><b>Un pack MusiMix (ZIP)</b><br><small class="note">pistes séparées + paroles et accords, à rouvrir dans MusiMix (« Importer »)</small></span></label>
        <label><input type="radio" name="out" value="copy"> <span><b>Un nouveau morceau dans ma bibliothèque</b><br><small class="note">copie avec seulement ces pistes, séparées, retouchables</small></span></label>
      </div>
      <div class="exp-fmt"><span class="note">Format :</span> <label><input type="radio" name="fmt" value="wav" checked> WAV (meilleure qualité)</label>${opusSupported() ? ' <label><input type="radio" name="fmt" value="ogg"> Léger (.ogg, 10× plus petit)</label>' : ''}</div>
      <label class="field">Nom<input name="nm" value="${esc(`${s.title || 'Morceau'}${hasTake ? ' (ma version)' : ''}`)}" maxlength="80"></label>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Enregistrer</button></div></form>`);
    const f = d.el.querySelector('form');
    const sync = () => { d.el.querySelector('.exp-fmt').style.display = f.out.value === 'audio' ? '' : 'none'; };
    f.querySelectorAll('[name="out"]').forEach((r) => r.addEventListener('change', sync)); sync();
    if ((await d.done) !== 'ok') return;
    const ids = [...f.querySelectorAll('[name="t"]:checked')].map((x) => x.value);
    if (!ids.length) { toast('Coche au moins une piste'); return; }
    const out = f.out.value, nm = f.nm.value.trim() || s.title || 'Morceau';
    const safe = nm.replace(/[\\/:*?"<>|]+/g, '_');
    try {
      if (out === 'audio') {
        const t = toast('Mélange des pistes…', 120000);
        const { mixdown } = await import('../mixdown.js');
        const r = await mixdown(s, ids, (x) => toast(`Mélange des pistes… ${Math.round(x * 100)} %`, 120000), this.fxInfo());
        void t;
        let blob, ext;
        if (f.fmt?.value === 'ogg') { toast('Compression…', 120000); blob = await encodeOpus(r.channels, r.sampleRate, { bitrate: 192000 }); ext = 'ogg'; }
        else { blob = encodeWav(r.channels, r.sampleRate, 16); blob = blob instanceof Blob ? blob : new Blob([blob], { type: 'audio/wav' }); ext = 'wav'; }
        await download(blob, `${safe}.${ext}`);
        toast(`Fichier prêt : ${safe}.${ext}`, 5000);
      } else if (out === 'pack') {
        toast('Préparation du pack…', 60000);
        const { blob, name } = await exportPack(s, { ids, name: nm });
        await download(blob, name);
        toast(`Pack prêt : ${name}`, 5000);
      } else {
        toast('Copie du morceau…', 60000);
        const { duplicateSong } = await import('../songs.js');
        const copy = await duplicateSong(s, nm);
        // les ids sont gardés par la copie : on retire les pistes non cochées (et les pistes vides)
        const keep = new Set(ids);
        for (const st of copy.stems) if (!keep.has(st.id)) { if (st.blobId) await db.deleteBlob(st.blobId).catch(() => {}); delete copy.mix[st.id]; }
        copy.stems = copy.stems.filter((st) => keep.has(st.id));
        for (const id of ids) copy.mix[id] = { ...(copy.mix[id] || { vol: 1, pan: 0 }), mute: false, solo: false };
        await db.putSong(copy);
        toast(`« ${copy.title} » ajouté à ta bibliothèque`, 6000);
      }
    } catch (err) { toast(`Échec : ${explain(err)}`, 7000); }
  }

  /** Recaler une prise : la décaler de quelques millisecondes (et, au choix, les prochaines prises aussi). */
  async nudgeTake(id) {
    const s = this.song, st = s.stems.find((x) => x.id === id);
    if (!st) return;
    let ms = 0;
    const d = dialog(`<form method="dialog" class="dlg"><h2>Recaler « ${esc(st.label)} »</h2>
      <p class="note">Si ta prise arrive après la musique, avance-la. Si elle arrive avant, retarde-la. Valide, écoute, et recommence si besoin.</p>
      <div style="display:flex;align-items:center;justify-content:center;gap:8px;margin:14px 0;flex-wrap:wrap">
        <button type="button" class="btn ghost" data-ms="20">Avancer 20</button><button type="button" class="btn ghost" data-ms="5">5</button>
        <output data-r="v" style="min-width:110px;text-align:center;font-weight:600">0 ms</output>
        <button type="button" class="btn ghost" data-ms="-5">5</button><button type="button" class="btn ghost" data-ms="-20">Retarder 20</button>
      </div>
      <label><input type="checkbox" name="next" checked> Recaler pareil mes prochaines prises</label>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Valider</button></div></form>`);
    const out = d.el.querySelector('[data-r="v"]');
    d.el.querySelectorAll('[data-ms]').forEach((b) => b.addEventListener('click', () => {
      ms = Math.max(-500, Math.min(500, ms + +b.dataset.ms));
      out.textContent = ms === 0 ? '0 ms' : ms > 0 ? `avancée de ${ms} ms` : `retardée de ${-ms} ms`;
    }));
    if ((await d.done) !== 'ok' || !ms) return;
    const next = d.el.querySelector('[name="next"]').checked;
    toast('Recalage…', 20000);
    try {
      const group = st.take?.group;
      const list = group ? s.stems.filter((x) => x.take?.group === group) : [st];
      for (const x of list) {
        const old = await db.getBlob(x.blobId);
        const buf = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await old.arrayBuffer());
        const sr = buf.sampleRate, k = Math.round(ms / 1000 * sr);
        const chs = [];
        for (let c = 0; c < buf.numberOfChannels; c++) {
          const src = buf.getChannelData(c), o = new Float32Array(src.length);
          if (k > 0) o.set(src.subarray(k)); else o.set(src.subarray(0, src.length + k), -k);
          chs.push(o);
        }
        let blob, name = x.name;
        if (/wav/.test(x.mime || '') || !opusSupported()) { blob = encodeWav(chs, sr, group ? 24 : 16); blob = blob instanceof Blob ? blob : new Blob([blob], { type: 'audio/wav' }); if (!/\.wav$/.test(name || '')) name = 'ma-prise.wav'; }
        else { blob = await encodeOpus(chs, sr, { bitrate: 96000 }); name = 'ma-prise.ogg'; }
        const blobId = await db.putBlob(blob), oldId = x.blobId;
        const tk = x.take || {};
        Object.assign(x, { blobId, name, mime: blob.type, size: blob.size, take: { ...tk, from: tk.from != null ? Math.max(0, tk.from - ms / 1000) : tk.from, to: tk.to != null ? tk.to - ms / 1000 : tk.to, nudged: (tk.nudged || 0) + ms } });
        db.deleteBlob(oldId).catch(() => {});
      }
      await db.putSong(s);
      if (next) { const p = await this.app.prefs(); await this.app.setPref('takeLagMs', (p?.takeLagMs || 0) + ms); }
      const pos = this.engine.currentTime;
      await this.loadAudio();
      this.engine.seek(Math.max(0, pos - 2));
      this.renderMixer();
      toast(`« ${st.label} » ${ms > 0 ? `avancée de ${ms}` : `retardée de ${-ms}`} ms${next ? ' · les prochaines prises aussi' : ''}`, 5000);
    } catch (err) { toast(`Échec du recalage : ${explain(err)}`, 6000); }
  }

  /** Prise sur plusieurs entrées : une piste par entrée (WAV 24 bits), nommée comme l'entrée. */
  async keepMultiTake(res, names = []) {
    if (!res?.length) { toast('Prise trop courte ou sans son : rien n’a été gardé'); return; }
    const s = this.song;
    const a = Math.min(...res.map((r) => r.start)), b = Math.max(...res.map((r) => r.end));
    void a; void b;
    toast('Enregistrement des pistes…');
    const n = new Set(s.stems.filter((st) => st.kind === 'take').map((st) => st.take?.group || st.id)).size;
    const group = uid(), ids = [];
    for (const r of res) {
      const blobId = await db.putBlob(r.blob);
      const id = uid();
      ids.push(id);
      const nm = names[r.channel] || `Entrée ${r.channel + 1}`;
      s.stems.push({ id, kind: 'take', label: `${nm}${n ? ` (prise ${n + 1})` : ''}`, blobId, name: `prise-${nm}.wav`.replace(/[^\w.\-]+/g, '-'), mime: 'audio/wav', size: r.blob.size, level: { peak: r.peak }, take: { at: Date.now(), from: r.start, to: r.end, group, input: r.channel + 1 } });
      s.mix[id] = { vol: 1, mute: false, solo: false, pan: 0 };
      if (this.monitor && s.liveFx && this.monitor.o.native && r.channel === this.monitor.o.channel) s.mix[id].fx = JSON.parse(JSON.stringify(s.liveFx));
    }
    s.stems = sortStems(s.stems);
    await db.putSong(s);
    const pos = this.engine.currentTime;
    await this.loadAudio();
    this.engine.seek(pos);
    this.renderMixer();
    toast(`${res.length} piste${res.length > 1 ? 's' : ''} ajoutée${res.length > 1 ? 's' : ''} au mixage`, 5000);
  }

  // ---------- Zoom R20 (surface Mackie Control) ----------
  async r20Start(user = false) {
    surface.port = (await this.app.prefs())?.r20Port || null;
    try { await surface.enable(); } catch (err) {
      if (user) toast(err.message || 'Accès MIDI refusé', 6000);
      this.r20On = false; if (user) this.app.setPref('r20', false); this.updateR20Ui(); return;
    }
    midi.skipSurface = true;
    midi.surfacePort = surface.port;
    if (midi.access) midi._bind();
    if (!this._r20H) {
      this._r20H = {
        fader: (e) => this.r20Fader(e.detail.ch, e.detail.v),
        button: (e) => this.r20Button(e.detail.note),
        devices: () => { this.updateR20Ui(); this.r20Leds(); },
      };
      for (const [k, f] of Object.entries(this._r20H)) surface.addEventListener(k, f);
    }
    this.updateR20Ui();
    this.r20Leds();
    if (user) toast(surface.devices.length ? `Zoom R20 relié : faders 1 à 8 = pistes du mixage, dernier = Général` : 'R20 non détecté : branche-le en USB, mode interface audio + Control Surface (Mackie)', 6000);
  }

  r20Stop(ui = true) {
    if (this._r20H) for (const [k, f] of Object.entries(this._r20H)) surface.removeEventListener(k, f);
    this._r20H = null;
    surface.disable();
    midi.skipSurface = false;
    if (midi.access) midi._bind();
    if (ui) this.updateR20Ui();
  }

  updateR20Ui() {
    if (!this.el) return;
    const st = !surface.supported ? 'pas disponible sur ce navigateur (Chrome ou Edge sur le PC)'
      : !this.r20On ? 'lecture, arrêt et volumes des pistes depuis le R20'
      : surface.devices.length ? `🎚️ ${surface.devices.join(', ')}` : 'R20 non détecté : USB + mode Control Surface';
    this.el.querySelectorAll('[data-r="r20-st"]').forEach((x) => { x.textContent = st; });
    this.el.querySelectorAll('[data-act="r20"]').forEach((x) => { x.checked = this.r20On; });
  }

  /** Pistes pilotées par les faders 1–8 (pistes visibles du mixage, par banque de 8). */
  r20Strips() { return (this._mixStems || this.song.stems).slice(this.r20Bank * 8, this.r20Bank * 8 + 8); }

  r20Fader(ch, x) {
    let v = Math.max(0, Math.min(1.5, x * 1.5));
    if (Math.abs(v - 1) < 0.04) v = 1;
    if (ch === 8) { this.song.master = v; this.engine.setMaster(v); }
    else {
      const st = this.r20Strips()[ch];
      if (!st) return;
      this.song.mix[st.id] = { ...(this.song.mix[st.id] || {}), vol: v };
      this.engine.setTrack(st.id, { vol: v });
    }
    if (!this._r20Raf) this._r20Raf = requestAnimationFrame(() => { this._r20Raf = 0; this.updateStrips(); });
    this.saveSong();
  }

  r20Button(n) {
    const e = this.engine;
    if (n === MCU.PLAY) { if (!e.playing) e.play(); }
    else if (n === MCU.STOP) { if (e.playing) e.pause(); else e.seek(0); }
    else if (n === MCU.REW) e.seek(Math.max(0, e.currentTime - 5));
    else if (n === MCU.FF) e.seek(Math.min(e.duration || 1e9, e.currentTime + 5));
    else if (n === MCU.REC) { if (this.take) this.stopTake(); else this.startTake({ noVoice: true, muteTakes: true, from: 'here' }); }
    else if (n === MCU.BANK_L || n === MCU.BANK_R) {
      const max = Math.max(0, Math.ceil((this._mixStems || []).length / 8) - 1);
      this.r20Bank = Math.max(0, Math.min(max, this.r20Bank + (n === MCU.BANK_R ? 1 : -1)));
      toast(`R20 : pistes ${this.r20Bank * 8 + 1} à ${this.r20Bank * 8 + 8}`);
    } else if (n >= MCU.MUTE && n < MCU.MUTE + 8) { const st = this.r20Strips()[n - MCU.MUTE]; if (st) this.toggleMix(st.id, 'mute'); }
    else if (n >= MCU.SOLO && n < MCU.SOLO + 8) { const st = this.r20Strips()[n - MCU.SOLO]; if (st) this.toggleMix(st.id, 'solo'); }
    this.r20Leds();
  }

  r20Leds() {
    if (!this.r20On || !surface.outs.length) return;
    surface.led(MCU.PLAY, this.engine.playing);
    surface.led(MCU.STOP, !this.engine.playing);
    surface.led(MCU.REC, !!this.take);
    this.r20Strips().forEach((st, i) => { const m = this.song.mix[st.id] || {}; surface.led(MCU.MUTE + i, !!m.mute); surface.led(MCU.SOLO + i, !!m.solo); });
  }

  // ---------- Clavier MIDI ----------
  async midiStart(user = false) {
    try { await midi.enable(); } catch (err) {
      if (user) toast(err.message || 'Accès MIDI refusé', 6000);
      this.midiOn = false; if (user) this.app.setPref('midi', false); this.updateMidiUi(); return;
    }
    if (!this._midiH) {
      this._midiH = {
        notes: (e) => this.onMidiNotes(e.detail.notes),
        advance: () => this.midiAdvance(),
        devices: () => this.updateMidiUi(),
        learned: (e) => { this.app.setPref('midiKey', e.detail); toast(`Touche ${noteName(e.detail)} : avance d’un accord`); this.updateMidiUi(); },
      };
      for (const [k, f] of Object.entries(this._midiH)) midi.addEventListener(k, f);
    }
    this.updateMidiUi();
    if (user) toast(midi.devices.length ? `Clavier détecté : ${midi.devices.join(', ')}` : 'Branche ton clavier en USB : il sera détecté tout seul', 4000);
  }

  midiStop(ui = true) {
    if (this._midiH) for (const [k, f] of Object.entries(this._midiH)) midi.removeEventListener(k, f);
    this._midiH = null;
    midi.disable();
    this.el?.querySelector('.midi-chip')?.remove();
    if (ui) this.updateMidiUi();
  }

  updateMidiUi() {
    if (!this.el) return;
    const st = !midi.supported ? 'pas disponible sur ce navigateur (Chrome ou Edge requis)'
      : !this.midiOn ? 'suivre les accords et avancer à la pédale'
      : midi.devices.length ? `🎹 ${midi.devices.join(', ')}` : 'aucun clavier détecté : branche-le en USB';
    this.el.querySelectorAll('[data-r="midi-st"]').forEach((x) => { x.textContent = st; });
    const key = midi.advanceNote != null ? ` ou la touche ${noteName(midi.advanceNote)}` : '';
    this.el.querySelectorAll('[data-r="midi-key"]').forEach((x) => { x.textContent = `pédale de sustain${key}`; });
    this.el.querySelectorAll('[data-act="midi-learn"]').forEach((x) => {
      x.textContent = midi.advanceNote != null ? 'Retirer la touche' : 'Choisir une touche';
      if (midi.advanceNote != null) x.dataset.clear = '1'; else delete x.dataset.clear;
    });
    this.el.querySelectorAll('[data-act="midi"]').forEach((x) => { x.checked = this.midiOn; });
    this.el.querySelectorAll('.midi-opts').forEach((x) => { x.hidden = !this.midiOn; });
  }

  /** Accord suivant (ayant un temps) après l'accord courant. */
  nextTimedChord() {
    const tl = this.timeline || [];
    for (let j = Math.max(0, this.lastChordIdx + 1); j < tl.length; j++) if (tl[j].t != null && tl[j].t > this.engine.currentTime + 0.05) return tl[j];
    return null;
  }

  soundingName(name) {
    const tr = this.song.prefs.transpose || 0;
    return tr ? transposeChord(name, tr) : name;
  }

  onMidiNotes(notes) {
    if (this.mode === 'kit') return; // batterie électronique : ses notes ne sont pas des accords
    if (this.learn?.onMidi(notes)) return;
    let chip = this.el.querySelector('.midi-chip');
    if (!notes.length) { chip?.classList.add('fade'); return; }
    if (!chip) { chip = document.createElement('div'); chip.className = 'midi-chip'; this.el.appendChild(chip); }
    chip.classList.remove('fade', 'ok');
    const name = nameChord(notes);
    chip.innerHTML = `<span>🎹</span><b>${esc(name || notes.map(noteName).join(' '))}</b>`;
    if (!this.midiFollow || notes.length < 2 || !this.hasTimedChords) return;
    const tl = this.timeline;
    if (this.engine.playing) {
      const cur = tl[this.lastChordIdx];
      if (cur && matchesChord(notes, this.soundingName(cur.name))) chip.classList.add('ok');
      return;
    }
    const cur = tl[this.lastChordIdx];
    if (cur && matchesChord(notes, this.soundingName(cur.name))) { chip.classList.add('ok'); return; }
    const nx = this.nextTimedChord();
    if (nx && matchesChord(notes, this.soundingName(nx.name))) {
      chip.classList.add('ok');
      this.seekChord(nx.t);
    }
  }

  midiAdvance() {
    if (this.mode === 'kit') return;
    if (!this.hasTimedChords) { toast('Synchronise d’abord les accords (Tout préparer ou Studio)'); return; }
    const nx = this.nextTimedChord();
    if (nx) this.seekChord(nx.t);
  }

  seekChord(t) {
    this.engine.seek(Math.max(0, t + 0.02));
    this.lastChordIdx = -2;
    this.frame(true);
  }

  isNarrow() {
    return window.matchMedia('(max-width: 860px)').matches;
  }

  /** Fiche d'un accord : diagramme guitare / ukulélé / piano, positions, notes, tous les accords du morceau. */
  openChordSheet(name, t = null, at = null) {
    if (!name) return;
    const all = uniqueChords(this.vdoc || this.song.doc, this.display, this.song.detectedChords);
    let cur = name;
    const d = dialog(`<div class="dlg chord-sheet">
      <div class="cs-head"><b class="cs-name"></b>
        <span class="seg" role="tablist" aria-label="Instrument"><button data-i="guitar">Guitare</button><button data-i="ukulele">Ukulélé</button><button data-i="bass">Basse</button><button data-i="piano">Piano</button></span></div>
      <div class="cs-diag" role="button" tabindex="0"></div>
      <div class="cs-alt"></div>
      <div class="cs-notes"></div>
      ${all.length > 1 ? `<div class="cs-all" aria-label="Accords du morceau">${all.map((n) => `<button data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
      <div class="actions"><button class="btn" data-hear>${icon('play')} Écouter</button>${at ? `<button class="btn ghost" data-edit>${icon('edit')} Modifier</button>` : ''}${t != null ? `<button class="btn" data-go>${icon('play')} Jouer d’ici</button>` : ''}<button class="btn primary" data-close="">Fermer</button></div></div>`);
    const el = d.el;
    const draw = () => {
      const inst = this.instrument;
      const nv = inst === 'piano' ? 0 : voicings(cur, inst).length;
      const idx = this.voicingIdx[cur] || 0;
      el.querySelector('.cs-name').textContent = cur;
      el.querySelectorAll('[data-i]').forEach((b) => b.classList.toggle('on', b.dataset.i === inst));
      el.querySelector('.cs-diag').innerHTML = diagramSVG(cur, inst, { index: idx }) || '<p class="note">Pas de diagramme pour cet accord.</p>';
      el.querySelector('.cs-alt').textContent = nv > 1 ? `Position ${idx % nv + 1}/${nv} · touche le diagramme pour changer` : '';
      const f = chordFormula(cur);
      el.querySelector('.cs-notes').textContent = f ? 'Notes : ' + f.notes.join(' · ') + (f.bass ? ` · basse ${f.bass}` : '') : '';
      el.querySelectorAll('[data-n]').forEach((b) => b.classList.toggle('on', b.dataset.n === cur));
    };
    el.addEventListener('click', (e) => {
      const ib = e.target.closest('[data-i]');
      if (ib) { this.setInstrument(ib.dataset.i); draw(); return; }
      if (e.target.closest('[data-hear]')) { this.hearChord(cur); return; }
      const nb = e.target.closest('[data-n]');
      if (nb) { cur = nb.dataset.n; draw(); return; }
      if (e.target.closest('.cs-diag')) { this.voicingIdx[cur] = (this.voicingIdx[cur] || 0) + 1; this._diagKey = null; draw(); return; }
      if (e.target.closest('[data-go]')) { this.seekChord(t); d.close(); }
      if (e.target.closest('[data-edit]')) { d.close(); this.editing.chordDialog(at.li, at.ci); }
    });
    loadChordDb().then(draw, draw);
    draw();
  }

  /** Sans accords datés : tous les accords du morceau, en diagrammes. */
  showAllChords() {
    const names = uniqueChords(this.vdoc || this.song.doc, this.display, this.song.detectedChords);
    const sec = this.el.querySelector('[data-r="chords-sec"]');
    sec.querySelector('.now-next').hidden = true;
    this.el.querySelector('[data-r="formula"]').textContent = names.length ? 'Les accords se suivront en direct une fois le morceau synchronisé (Studio ou Éditer → Synchro).' : '';
    const dg = this.el.querySelector('[data-r="diagram"]');
    dg.style.flexWrap = 'wrap';
    dg.innerHTML = names.map((n) => `<figure style="margin:0;display:grid;justify-items:center;gap:2px"><figcaption style="font-weight:800;color:var(--chord)">${esc(n)}</figcaption>${diagramSVG(n, this.instrument).replace('class="fretboard"', 'class="fretboard" style="width:78px"').replace('class="piano"', 'class="piano" style="width:130px"')}</figure>`).join('');
    this.el.querySelector('.mob-chord').hidden = true;
  }

  syncGrid(t) {
    if (!this.bars?.length) return;
    let lo = 0, hi = this.bars.length - 1, i = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (this.bars[m].a <= t + 0.03) { i = m; lo = m + 1; } else hi = m - 1; }
    if (i >= 0 && t > this.bars[i].z + 0.05) i = -1; // trou (mesures vides non affichées)
    if (i === this.curBar) return;
    const old = this.barEls?.[this.curBar];
    old?.classList.remove('cur'); old?.parentElement?.classList.remove('cur');
    this.curBar = i;
    const b = this.barEls?.[i];
    if (b) {
      b.classList.add('cur'); b.parentElement.classList.add('cur');
      const G = this.$grid;
      const target = b.offsetTop - G.clientHeight * 0.3;
      if (Math.abs(G.scrollTop - target) > 40) G.scrollTo({ top: target, behavior: 'smooth' });
    }
  }

  renderLoop() {
    const L = this.engine.loop;
    const el = this.$track.querySelector('.loop');
    const btn = this.el.querySelector('[data-act="loop"]');
    const dur = this.song.duration || this.engine.duration || 1;
    if (L) {
      el.hidden = false;
      el.style.left = (L.a / dur) * 100 + '%';
      el.style.width = ((L.b - L.a) / dur) * 100 + '%';
      btn.classList.add('changed');
      btn.title = `Boucle ${fmtTime(L.a)} → ${fmtTime(L.b)} (L pour arrêter)`;
    } else if (this.loopA != null) {
      el.hidden = false;
      el.style.left = (this.loopA / dur) * 100 + '%';
      el.style.width = '2px';
      btn.classList.add('changed');
    } else {
      el.hidden = true;
      btn.classList.remove('changed');
      btn.title = 'Boucle A-B (L)';
    }
  }

  toggleLoop() {
    const t = this.engine.currentTime;
    if (this.engine.loop) { this.engine.setLoop(null, null); this.loopA = null; toast('Boucle arrêtée'); }
    else if (this.loopA == null) { this.loopA = t; this.renderLoop(); toast('Début de boucle posé. Appuie encore pour la fin.'); }
    else {
      const a = Math.min(this.loopA, t), b = Math.max(this.loopA, t);
      this.loopA = null;
      if (b - a < 0.5) { toast('Boucle trop courte'); this.renderLoop(); return; }
      this.engine.setLoop(a, b);
      toast(`Boucle ${fmtTime(a)} → ${fmtTime(b)}`);
      if (!this.engine.playing) this.engine.seek(a);
    }
    this.renderLoop();
  }

  loopSection(sec) {
    const i = this.sections.indexOf(sec);
    const end = this.sections[i + 1]?.t ?? (this.song.duration || this.engine.duration);
    this.loopA = null;
    this.engine.setLoop(sec.t, end);
    this.engine.seek(sec.t);
    toast(`Boucle : ${sec.label}`);
  }

  // ─────────────────────────────────────────────────────────── actions ──

  setMode(mode, save = true) {
    this.mode = mode;
    const stage = this.el.querySelector('.stage');
    stage.classList.toggle('stage-mode', mode === 'stage');
    if (mode === 'stage') requestAnimationFrame(() => this.layoutStageHud());
    stage.classList.toggle('grid-mode', mode === 'grid');
    stage.classList.toggle('score-mode', mode === 'score');
    stage.classList.toggle('road-mode', mode === 'road');
    stage.classList.toggle('kit-mode', mode === 'kit');
    if (mode === 'road') { this.road ||= new RoadView(this, this.el.querySelector('.road-view')); this.road.render(); }
    if (mode === 'kit') { this.kit ||= new KitView(this, this.el.querySelector('.kit-view')); this.kit.open(); } else this.kit?.close();
    if (this.engine.tracks.length) this.applyBeats();
    if (DRUM_MODES.includes(mode)) this.refreshClick();
    if (mode === 'score') { this.mountScore(); this.renderScoreLyrics(true); }
    this.syncModeButtons();
    this.curLine = -2;
    this.curBar = -2;
    this.lastChordIdx = -2;
    this.frame(true);
    if (mode === 'stage' && !this.synced && !this.hasTimedChords) this.$big.innerHTML = '<div class="next-line">Le mode scène suit les paroles synchronisées ou les accords datés. Prépare le morceau avec le Studio, ou synchronise-le dans Éditer.</div>';
    if (save) this.app.setPref('viewMode', mode);
  }

  syncModeButtons() {
    this.el.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === this.mode));
    this.el.querySelectorAll('[data-inst]').forEach((b) => b.classList.toggle('on', b.dataset.inst === this.instrument));
    this.el.querySelectorAll('[data-act="chord-sound"]').forEach((x) => { x.innerHTML = this.soundOptions(); });
    const mb = this.el.querySelector('.mode-btn');
    if (mb) {
      // bouton « Affichage » bien visible : on voit ce qui est affiché, et la flèche montre qu'on peut changer
      mb.innerHTML = `<span class="mb-ico">${icon(MODE_ICONS[this.mode] || 'lyrics')}</span><span class="mb-txt"><small>Affichage</small><b>${MODE_NAMES[this.mode] || ''}</b></span><span class="mb-chev" aria-hidden="true">${icon('chev')}</span>`;
      // les premières fois, il « respire » un peu pour se faire remarquer
      let seen = 0; try { seen = +localStorage.getItem('mmx-modebtn-seen') || 0; } catch { /* */ }
      if (seen < 3 && !this._mbHinted) { this._mbHinted = true; mb.classList.add('hint'); try { localStorage.setItem('mmx-modebtn-seen', String(seen + 1)); } catch { /* */ } setTimeout(() => mb.classList.remove('hint'), 4200); }
    }
  }

  setInstrument(inst, save = true) {
    this.instrument = inst;
    this.chordLiveSync();
    this.renderCapoSug?.();
    this.renderImpro?.();
    this._diagKey = null;
    this.syncModeButtons();
    this.lastChordIdx = -2;
    this.frame(true);
    if (!this.hasTimedChords) this.showAllChords();
    if (save) {
      this.app.setPref('instrument', inst); // par défaut pour les nouveaux morceaux
      if (this.song.prefs.instrument !== inst) { this.song.prefs.instrument = inst; this.saveSong(); }
    }
  }

  /** Son choisi pour l'instrument en cours (mémorisé par morceau). */
  chordSound() {
    const list = soundList(this.instrument);
    const fam = this.instrument === 'piano' ? 'piano' : this.instrument === 'bass' ? 'bass' : 'guitar';
    const v = this.song.prefs.sounds?.[this.instrument] || this.prefsCache?.sounds?.[this.instrument];
    return list.some(([k]) => k === v) ? v : (fam === 'piano' ? 'grand' : fam === 'bass' ? 'ebass' : list[0][0]);
  }

  soundOptions() {
    const cur = this.chordSound();
    return soundList(this.instrument).map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  }

  setChordSound(v) {
    this.song.prefs.sounds = { ...(this.song.prefs.sounds || {}), [this.instrument]: v };
    this.saveSong();
    const g = { ...(this.prefsCache?.sounds || {}), [this.instrument]: v };
    (this.prefsCache ||= {}).sounds = g; this.app.setPref('sounds', g);
    this.el.querySelectorAll('[data-act="chord-sound"]').forEach((x) => { x.value = v; });
  }

  /** Séparation des pistes : version actuelle (Rapide / Max / Pro), versions gardées, refaire. */
  sepDialog() {
    const s = this.song;
    const day = (t) => (t ? new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
    const mb = (n) => (n ? `${Math.max(1, Math.round(n / 1e6))} Mo` : '');
    const size = (v) => (v.stems || []).reduce((n, x) => n + (x.size || 0), 0);
    const cur = sepInfo(s), kept = s.sepVersions || [];
    const tag = (q) => `<i class="sep-q sep-${q || 'other'}">${esc(SEP_NAMES[q] || 'Studio')}</i>`;
    const d = dialog(`<div class="dlg sep-d">
      <h2>Séparation des pistes</h2>
      ${cur ? `<p class="note">Toutes les versions sont gardées dans le morceau. Passe de l’une à l’autre pour comparer, puis supprime celles qui ne servent pas.</p>
      <ul class="sep-list">
        <li class="on">${tag(cur.quality)}<span><b>Utilisée maintenant</b><small>${[day(cur.at), mb(cur.size)].filter(Boolean).join(' · ')}</small></span></li>
        ${kept.map((v) => `<li data-v="${v.id}">${tag(v.quality)}<span><b>Gardée</b><small>${[day(v.at), mb(size(v))].filter(Boolean).join(' · ')}</small></span>
          <span class="row-r"><button type="button" class="btn small" data-sv="use">Écouter celle-ci</button><button type="button" class="icon-btn" data-sv="del" aria-label="Supprimer cette version">${icon('trash')}</button></span></li>`).join('')}
      </ul>` : '<p class="note">Les pistes de ce morceau ne sont pas encore séparées.</p>'}
      <h3 class="prep-h">${cur ? 'Refaire une séparation' : 'Séparer'}</h3>
      ${(this.app.studio?.state === 'online' || this.app.studio?.mode === 'bridge') && this.app.studio?.info?.device !== 'Processeur' ? `<p class="note"><b>Studio connecté :</b> ${this.app.studio?.info?.pro ? 'la séparation (Pro compris) est faite par ton PC, avec les mêmes modèles.' : 'Rapide et Max sont faits par ton PC ; Pro reste ici (mets à jour le Studio pour qu’il le fasse aussi).'}</p>` : ''}
      <div class="sep-redo">
        <button type="button" class="prep-act" data-q="fast">${tag('fast')}<span><b>Rapide</b><small>quelques minutes</small></span></button>
        <button type="button" class="prep-act" data-q="best">${tag('best')}<span><b>Max</b><small>carte graphique (PC)</small></span></button>
        <button type="button" class="prep-act" data-q="expert">${tag('expert')}<span><b>Pro</b><small>très long, le plus propre</small></span></button>
      </div>
      <p class="note">${cur ? 'La version actuelle est gardée : la nouvelle s’ajoute à la liste.' : ''} Fais-le plutôt sur le PC : le résultat arrive ensuite sur tes autres appareils par la synchro.</p>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`, { cls: 'prep-dlg' });
    d.el.addEventListener('click', async (e) => {
      const q = e.target.closest('[data-q]')?.dataset.q;
      if (q) { d.close(); this.app.separateDialog(s, { sepOnly: true, quality: q }); return; }
      const b = e.target.closest('[data-sv]');
      if (!b) return;
      const id = b.closest('[data-v]').dataset.v;
      const v = kept.find((x) => x.id === id);
      if (b.dataset.sv === 'del') {
        if (!(await confirmBox('Supprimer cette version ?', `La séparation ${SEP_NAMES[v.quality] || 'Studio'} du ${day(v.at)} sera effacée${this.app.sync?.enabled ? ' de tous tes appareils' : ''}. Les autres versions ne bougent pas.`, { ok: 'Supprimer', danger: true }))) return;
        await deleteSeparation(s, id);
        await db.putSong(s);
        d.close(); toast('Version supprimée'); this.sepDialog();
        return;
      }
      // version pas encore reçue sur cet appareil : on la télécharge maintenant
      try {
        await this.app.sync?.ensureBlobs?.(v.stems || [], (p) => { if (p < 1) toast(`Téléchargement de la version ${SEP_NAMES[v.quality] || 'Studio'}… ${Math.round(p * 100)} %`, 60000); });
      } catch (err) { toast(`Version ${SEP_NAMES[v.quality] || 'Studio'} pas disponible ici : ${explain(err)}`, 6000); return; }
      const t = this.engine.currentTime, was = this.engine.playing;
      if (!useSeparation(s, id)) return;
      await db.putSong(s);
      d.close();
      await this.loadAudio();
      this.renderMixer();
      if (t) await this.engine.seek(t);
      if (was) this.engine.play();
      toast(`Séparation ${SEP_NAMES[v.quality] || 'Studio'} en place : écoute-la dans le mixage`);
    });
  }

  /** Écran « Préparation » : à faire une fois à l'ajout du morceau, puis retouches si besoin. */
  prepDialog() {
    if (this.song.sharedFrom) { this.app.guardReceived(this.song).then((c) => c && this.app.go(`#/play/${c.id}?prep=1`)); return; }
    const s = this.song, p = s.prefs;
    const st = prepStatus(s);
    const job = [...this.app.jobs.values()].find((j) => j.songId === s.id);
    const act = (k, ic, t, sub) => `<button type="button" class="prep-act" data-p="${k}">${icon(ic)}<span><b>${t}</b>${sub ? `<small>${sub}</small>` : ''}</span></button>`;
    const noLyr = !st.lyrics && !s.prepared?.instrumental;
    // 3 étapes : fini (✓), en cours (◐ avec %), à faire (○)
    const stepState = (k, done) => {
      if (job && !job.error && !job.queued) {
        const order = ['sep', 'chords', 'lyrics'];
        const cur = order.indexOf(job.step || 'sep'), me = order.indexOf(k);
        if (job.steps && job.steps[k] === false) return done ? 'ok' : 'skip';
        return me < cur ? 'ok' : me === cur ? 'run' : 'todo';
      }
      return done ? 'ok' : 'todo';
    };
    const steps = [
      ['sep', 'Pistes', st.stems, st.stems ? (sepInfo(s) ? `qualité ${sepInfo(s).name}` : 'séparées') : 'voix et instruments séparés'],
      ['lyrics', 'Paroles', st.words || (st.synced && st.lyrics) || s.prepared?.instrumental, s.prepared?.instrumental ? 'morceau instrumental' : st.words ? 'calées mot à mot' : st.synced ? 'calées ligne par ligne' : noLyr ? 'introuvables : colle-les' : 'pas encore calées'],
      ['chords', 'Accords', st.chords > 0, st.chords ? `${st.chords} accord${st.chords > 1 ? 's' : ''}${st.bpm ? ` · ${Math.round(st.bpm)} BPM` : ''}` : 'trouvés à l’écoute'],
    ];
    const pct = job ? Math.round((job.progress || 0) * 100) : 0;
    const left = job && !job.queued && job.t0 && job.progress > 0.04 ? Math.max(1, Math.round(((Date.now() - job.t0) / job.progress) * (1 - job.progress) / 60000)) : null;
    const ready = st.ready && !job;
    const main = job ? (job.queued ? '<p class="prep-run">En attente : un autre morceau se prépare d’abord.</p>' : `<p class="prep-run"><b>${pct} %</b>${left ? ` · encore ${left} min environ` : ''} · tu peux fermer et jouer autre chose : tu seras prévenu.</p>`)
      : noLyr && st.stems ? `<button type="button" class="btn primary prep-main" data-p="paste">${icon('edit')} Coller les paroles<small>MusiMix les cale tout seul sur la voix</small></button>`
      : ready ? `<button type="button" class="btn primary prep-main" data-p="verify">${icon('play')} ${s.verify ? 'Vérifier en 1 minute' : 'Revérifier'}<small>10 secondes de chaque partie</small></button>`
      : `<button type="button" class="btn primary prep-main" data-p="auto">${icon('mix')} Tout préparer<small>pistes, paroles, accords : tout seul</small></button>`;
    const d = dialog(`<div class="dlg prep-d">
      <h2>Préparation</h2>
      <ul class="prep-steps" data-r="prep-steps">${steps.map(([k, t, done, sub]) => { const x = stepState(k, done); return `<li class="${x}"><i>${x === 'ok' ? '✓' : x === 'run' ? '◐' : x === 'skip' ? '–' : '○'}</i><span><b>${t}</b><small>${x === 'run' ? esc(job.message || 'en cours…') : sub}</small></span>${qBtn(k)}</li>`; }).join('')}</ul>
      ${job ? `<div class="bar prep-bar"><i style="width:${pct}%"></i></div>` : ''}
      ${main}
      ${ready ? `<p class="note prep-v">${s.verify ? 'Prêt ! Écoute 1 minute pour confirmer que les paroles tombent juste.' : '✓ Vérifié.'} ${qBtn('verify')}</p>` : ''}
      <details class="prep-more"><summary>Plus d’options</summary>
      ${act('all', 'mix', 'Préparer avec mes réglages', 'qualité, grille collée, .lrc, partition…')}
      ${act('paste', 'edit', 'Coller les paroles ou une grille', 'remplace les paroles, puis recale sur la voix')}
      <div class="prep-acts">
        ${act('sep', 'mix', 'Séparation des pistes', sepInfo(s) ? `actuelle : ${sepInfo(s).name}${s.sepVersions?.length ? ` · ${s.sepVersions.length} autre${s.sepVersions.length > 1 ? 's' : ''} gardée${s.sepVersions.length > 1 ? 's' : ''}` : ''} · refaire, comparer` : 'pas encore faite')}
        ${act('cal', 'tap', 'Caler paroles et accords sur l’audio', 'chaque mot sur la voix, chaque accord sur le bon mot')}
        ${act('marks', 'list', 'Repères des parties', s.sectionMarks?.length ? `${s.sectionMarks.length} posé${s.sectionMarks.length > 1 ? 's' : ''} · aident le calage` : 'début de l’intro, du couplet, du refrain… : aide le calage')}
        ${s.calUndo ? act('cal-undo', 'undo', 'Annuler le dernier calage', '') : ''}
        <div class="prep-off"><span><b>Décalage des paroles</b><small>+ : plus tôt · « Auto » écoute la voix</small></span><span class="row-r"><span class="stepper"><button type="button" data-p="off-">−</button><output data-r="poff">${fmtOffset(p.offset)}</output><button type="button" data-p="off+">+</button></span> <button type="button" class="btn small ghost" data-p="off-auto">Auto</button></span></div>
        ${act('sync', 'tap', 'Synchroniser à la main', 'tape le rythme ligne par ligne')}
        ${act('here', 'edit', 'Modifier ici', 'accords, doigtés et texte, directement sur les paroles')}
        ${act('editor', 'edit', 'Éditeur paroles et accords', '')}
        ${act('score', 'upload', st.score ? 'Partition : changer ou retirer' : 'Ajouter une partition ou une tab', 'Guitar Pro, MusicXML, tab texte')}
        ${st.tab ? act('tabcal', 'tap', 'Caler la tablature sur l’audio', 'chaque note posée sur la guitare') : ''}
        ${act('info', 'info', 'Infos et pistes', 'titre, tonalité, tempo, fichiers audio')}
      </div></details>
      <div class="actions"><a class="btn ghost" href="#/aide" data-close="">Aide</a><span style="flex:1"></span><button class="btn ghost" data-close="">Fermer</button></div></div>`, { cls: 'prep-dlg' });
    if (job) { const upd = () => { if (!d.el.isConnected) { this.app.removeEventListener('jobs', upd); return; } if (!this.app.jobs.size || ![...this.app.jobs.values()].some((j) => j.songId === s.id)) { this.app.removeEventListener('jobs', upd); return; } const j = [...this.app.jobs.values()].find((x) => x.songId === s.id); const b = d.el.querySelector('.prep-bar i'); if (b) b.style.width = Math.round((j.progress || 0) * 100) + '%'; const r = d.el.querySelector('.prep-run b'); if (r) r.textContent = Math.round((j.progress || 0) * 100) + ' %'; }; this.app.addEventListener('jobs', upd); }
    tour(d.el);
    d.el.addEventListener('click', (e) => {
      const tp = e.target.closest('[data-tip]');
      if (tp) { e.preventDefault(); e.stopPropagation(); tip(tp.dataset.tip); return; }
      if (e.target.closest('.tour-bub')) return;
      const k = e.target.closest('[data-p]')?.dataset.p;
      if (!k) return;
      if (k === 'off-' || k === 'off+') {
        p.offset = (p.offset || 0) + (k === 'off+' ? 50 : -50);
        d.el.querySelector('[data-r="poff"]').textContent = fmtOffset(p.offset);
        this.updateOptionOutputs(); this.frame(true); this.renderBarMarks(); this.saveSong();
        return;
      }
      d.close();
      const id = encodeURIComponent(s.id);
      ({
        all: () => this.app.separateDialog(s),
        auto: () => { this.app.autoPrepare(s); toast('Préparation lancée : tu peux jouer pendant ce temps'); },
        verify: () => this.verifyDialog(),
        paste: () => this.app.lyricsDialog(s.id),
        sep: () => this.sepDialog(),
        cal: () => this.calibrateAudio(),
        marks: () => this.marksDialog(),
        'cal-undo': () => this.undoCalibration(),
        'off-auto': () => this.autoLyrics(),
        sync: () => this.app.go(`#/edit/${id}/sync`),
        here: () => { if (this.mode !== 'lyrics') this.setMode('lyrics'); this.editing.toggle(true); },
        editor: () => this.app.go(`#/edit/${id}`),
        score: () => this.scoreDialog(),
        tabcal: () => { if (this.mode !== 'score') this.setMode('score'); setTimeout(() => this.calibrateTab(), 300); },
        info: () => this.app.go(`#/edit/${id}/info`),
      })[k]?.();
    });
  }

  /** Vérification guidée : 10 s de chaque partie, « C'est bon » ou « C'est décalé » puis « Ici » pour recaler la partie d'un coup. */
  verifyDialog() {
    const s = this.song;
    const off = (s.prefs?.offset || 0) / 1000;
    // parties : les titres [Couplet]… sinon des blocs de 4 lignes
    const lines = s.doc.lines;
    let parts = [];
    const secLines = [];
    lines.forEach((l, li) => { if (l.type === 'section') secLines.push(li); });
    const firstT = (a, b) => { for (let i = a; i < b; i++) { const l = lines[i]; if (l.type === 'lyric' && l.s != null) return l.s; if (l.type === 'chords') { const c = l.chords?.find((x) => x.t != null); if (c) return c.t; } } return null; };
    if (secLines.length) secLines.forEach((li, k) => { const end = secLines[k + 1] ?? lines.length; const t = firstT(li + 1, end); if (t != null) parts.push({ li, end, label: lines[li].label || sectionLabelFr(lines[li].kind), t, n: k }); });
    if (!parts.length) {
      const ly = lines.map((l, li) => ({ l, li })).filter((x) => x.l.type === 'lyric' && x.l.s != null);
      for (let k = 0; k < ly.length; k += 4) parts.push({ li: ly[k].li, end: ly[k + 4]?.li ?? lines.length, label: `« ${(ly[k].l.text || '').split(/\s+/).slice(0, 4).join(' ')}… »`, t: ly[k].l.s });
    }
    if (!parts.length) { toast('Rien à vérifier : pas encore de paroles calées'); return; }
    parts = parts.slice(0, 12);
    const res = new Map();
    let cur = 0, stopAt = null, shifting = false;
    const f = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    const d = dialog(`<div class="dlg verify-d">
      <div class="vf-head"><b>Vérifier le calage</b><span class="note" data-r="vf-n"></span>${qBtn('verify')}<button type="button" class="icon-btn" data-close="" aria-label="Fermer">${icon('close')}</button></div>
      <div class="vf-part"><b data-r="vf-label"></b><span class="note" data-r="vf-t"></span></div>
      <p class="note" data-r="vf-help">Écoute : les paroles s’allument-elles au bon moment ?</p>
      <div class="vf-btns vf-main">
        <button type="button" class="btn" data-v="play">${icon('play')} Réécouter</button>
        <button type="button" class="btn vf-bad" data-v="bad">C’est décalé</button>
        <button type="button" class="btn primary" data-v="ok">✓ C’est bon</button>
      </div>
      <div class="vf-here" hidden><p class="note">Relance et touche <b>Ici</b> au moment où <b data-r="vf-l2"></b> commence vraiment (le premier mot chanté).</p>
        <div class="vf-btns"><button type="button" class="btn" data-v="replay">${icon('play')} Relancer</button><button type="button" class="btn primary vf-ici" data-v="here">Ici</button></div></div>
    </div>`, { cls: 'verify-dlg', dismissable: true });
    const el = d.el;
    const playPart = async (pre = 1) => {
      const p = parts[cur];
      await this.engine.seek(Math.max(0, p.t + off - pre));
      stopAt = p.t + off + 10;
      if (!this.engine.playing) this.engine.play();
    };
    const show = () => {
      const p = parts[cur];
      el.querySelector('[data-r="vf-n"]').textContent = `partie ${cur + 1} sur ${parts.length}`;
      el.querySelector('[data-r="vf-label"]').textContent = p.label;
      el.querySelector('[data-r="vf-l2"]').textContent = p.label;
      el.querySelector('[data-r="vf-t"]').textContent = f(p.t + off);
      el.querySelector('.vf-here').hidden = true;
      el.querySelector('.vf-main').hidden = false;
      el.querySelector('[data-r="vf-help"]').hidden = false;
      shifting = false;
      playPart();
    };
    const finish = async () => {
      if (this.engine.playing) this.engine.pause();
      const bad = [...res.values()].filter((x) => x === 'bad').length;
      delete s.verify;
      s.verified = Date.now();
      await db.putSong(s);
      d.close();
      toast(bad ? `Merci : ${bad} partie${bad > 1 ? 's' : ''} recalée${bad > 1 ? 's' : ''}. Le morceau est prêt.` : 'Parfait : le morceau est prêt !', 4000);
      this.app.dispatchEvent(new Event('jobs'));
    };
    const next = () => { cur++; if (cur >= parts.length) finish(); else show(); };
    /** Décale toute la partie (lignes, mots, accords) pour qu'elle commence à t (temps affiché). */
    const shiftTo = async (tShown) => {
      const p = parts[cur];
      const delta = tShown - off - p.t;
      if (Math.abs(delta) < 0.05) return 0;
      for (let i = p.li; i < p.end; i++) {
        const l = lines[i];
        if (l.s != null) l.s = Math.max(0, l.s + delta);
        if (l.e != null) l.e = Math.max(0, l.e + delta);
        l.words?.forEach((w) => { if (w.s != null) w.s = Math.max(0, w.s + delta); if (w.e != null) w.e = Math.max(0, w.e + delta); });
        l.chords?.forEach((c) => { if (c.t != null) c.t = Math.max(0, c.t + delta); });
      }
      p.t += delta;
      if (p.n != null) {
        const m = (s.sectionMarks || []).filter((x) => x.n !== p.n);
        m.push({ n: p.n, label: p.label, t: +p.t.toFixed(2) });
        s.sectionMarks = m.sort((a, b) => a.t - b.t);
      }
      await db.putSong(s);
      this.afterDocChange();
      return delta;
    };
    const tick = () => {
      if (!el.isConnected) { if (this.engine.playing && stopAt != null) this.engine.pause(); return; }
      if (!shifting && stopAt != null && this.engine.playing && this.engine.currentTime >= stopAt) { this.engine.pause(); stopAt = null; }
      requestAnimationFrame(tick);
    };
    el.addEventListener('click', async (e) => {
      const tp = e.target.closest('[data-tip]');
      if (tp) { e.stopPropagation(); tip(tp.dataset.tip); return; }
      const v = e.target.closest('[data-v]')?.dataset.v;
      if (!v) return;
      if (v === 'play') playPart();
      else if (v === 'ok') { res.set(cur, 'ok'); next(); }
      else if (v === 'bad') { el.querySelector('.vf-here').hidden = false; el.querySelector('.vf-main').hidden = true; el.querySelector('[data-r="vf-help"]').hidden = true; shifting = true; playPart(4); stopAt = parts[cur].t + off + 12; }
      else if (v === 'replay') { playPart(4); stopAt = parts[cur].t + off + 12; }
      else if (v === 'here') {
        const dl = await shiftTo(this.engine.currentTime);
        res.set(cur, 'bad');
        toast(Math.abs(dl) < 0.05 ? 'Déjà calé à cet endroit' : `${parts[cur].label} : ${dl > 0 ? 'plus tard' : 'plus tôt'} de ${Math.abs(dl).toFixed(1)} s`, 2000);
        shifting = false;
        el.querySelector('.vf-here').hidden = true;
        el.querySelector('.vf-main').hidden = false;
        el.querySelector('[data-r="vf-help"]').hidden = false;
        el.querySelector('[data-r="vf-help"]').textContent = 'Réécoute pour contrôler, puis « C’est bon ».';
        playPart(1);
      }
    });
    d.done.then(() => { if (this.engine.playing) this.engine.pause(); });
    if (this.mode !== 'lyrics') this.setMode?.('lyrics');
    show();
    tick();
  }

  /** Fait entendre un accord avec l'instrument et le son choisis. */
  hearChord(name) {
    if (!name || name === '–') return;
    const fam = this.instrument === 'piano' ? 'piano' : this.instrument === 'bass' ? 'bass' : 'guitar';
    setSounds({ real: true, [fam]: this.chordSound() });
    playChord(name, this.instrument, this.voicingIdx[name] || 0).catch(() => toast('Son indisponible pour le moment'));
  }

  async setTranspose(n) {
    const p = this.song.prefs;
    p.transpose = Math.max(-11, Math.min(11, n));
    if (p.audioPitch) await this.engine.setSemitones(p.transpose);
    this.updateOptionOutputs();
    this.refreshChords();
    this.saveSong();
  }

  bind() {
    const el = this.el;
    el.addEventListener('click', (e) => {
      if (this.fullStage && e.target.closest('.stage') && !e.target.closest('.stage-hud, .kit-view, .road-view button, .road-view input')) {
        // plein écran : un toucher = lecture / pause (un double-toucher quitte)
        clearTimeout(this._fsTap);
        if (this._fsLast && performance.now() - this._fsLast < 320) { this._fsLast = 0; this.exitFullStage(); return; }
        this._fsLast = performance.now();
        // prompteur : toucher une ligne = s'y recaler (et lancer) ; ailleurs = lecture / pause, sans attente
        const ln = this.prompter && e.target.closest('.ln[data-s]');
        if (ln) { const t = +ln.dataset.s; this._fsTap = setTimeout(() => { if (!this.fullStage) return; this.engine.seek(Math.max(0, t - 0.3)); if (!this.engine.playing) this.engine.play(); }, 330); return; }
        if (this.prompter) { this._fsTap = setTimeout(() => { if (!this.fullStage) return; if (this.engine.playing) this.engine.pause(); else this.engine.play(); }, 330); return; }
        this._fsTap = setTimeout(() => { if (this.fullStage) this.togglePlay(); }, 330);
        return;
      }
      if (this.editing.onClick(e)) return;
      const modeB = e.target.closest('[data-mode]');
      if (modeB) { this.setMode(modeB.dataset.mode); return; }
      const instB = e.target.closest('[data-inst]');
      if (instB) { this.setInstrument(instB.dataset.inst); return; }
      const pre = e.target.closest('[data-preset]');
      if (pre) { this.applyPreset(pre.dataset.preset); return; }
      const chordEl = e.target.closest('.c:not(.e), .cbar');
      if (chordEl && chordEl.closest('.lyrics')) {
        const li = +chordEl.dataset.li, ci = +chordEl.dataset.ci;
        const lineS = chordEl.closest('.ln')?.dataset.s;
        const c = this.timeline.find((x) => x.li === li && x.ci === ci && x.t != null) || (chordEl.dataset.t ? { t: +chordEl.dataset.t } : lineS ? { t: +lineS } : null);
        // petit écran (pas de panneau de droite) ou accord sans temps : on montre le diagramme
        if (this.isNarrow() || c?.t == null) { this.openChordSheet(chordEl.textContent.trim(), c?.t ?? null, Number.isFinite(li) && Number.isFinite(ci) ? { li, ci } : null); return; }
        this.seekChord(c.t); return;
      }
      const mobNow = e.target.closest('.mob-chord .now-chord, .mob-chord .next-chord');
      if (mobNow && mobNow.textContent.trim()) {
        const n = mobNow.classList.contains('next-chord') ? this.display(this.timeline[this.lastChordIdx + 1]?.name || '') : mobNow.textContent.trim();
        if (n) { this.openChordSheet(n, null); return; }
      }
      const line = e.target.closest('.lyrics .ln.lyric');
      if (line && line.dataset.s) { this.engine.seek(Math.max(0, +line.dataset.s - 0.25)); this.userScrollAt = 0; return; }
      if (e.target.closest('.g-tools-d > summary')) { setTimeout(() => { this._gToolsOpen = this.$grid.querySelector('.g-tools-d')?.open; }, 0); return; }
      const gb = e.target.closest('[data-g]');
      if (gb) { const [k, v] = gb.dataset.g.split(':'); this.gridAction(k, v); return; }
      const bar = e.target.closest('.mbar[data-t]');
      if (bar) {
        // mesure coupée en deux : moitié gauche = 1er accord, moitié droite = 2e (plus simple au doigt que la diagonale)
        let t = +bar.dataset.t;
        const sp = bar.querySelector('.split');
        const ct = e.target.closest('[data-ct]');
        if (ct) t = +ct.dataset.ct;
        else if (sp) {
          const r = bar.getBoundingClientRect();
          const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
          t = +(fx + fy * 0.25 > 0.62 ? sp.dataset.c2 : sp.dataset.c1);
        }
        // un poil APRÈS le début de l'accord : sinon c'est encore l'accord d'avant qui s'affiche (surtout en pause)
        t = Math.max(0, t + 0.02);
        this.engine.seek(t);
        // réponse immédiate à l'écran (case allumée + accord affiché), sans attendre la prochaine image
        this.syncGrid(t + (this.song.prefs.offset || 0) / 1000);
        this.lastChordIdx = -2; this.frame(true);
        this.userScrollAt = 0;
        return;
      }
      const dg = e.target.closest('[data-r="diagram"], [data-r="mini"]');
      if (dg) {
        const name = this.el.querySelector('[data-r="now"]').textContent;
        this.voicingIdx[name] = (this.voicingIdx[name] || 0) + 1;
        this._diagKey = null;
        this.showChord(this.timeline[this.lastChordIdx]?.name, this.timeline[this.lastChordIdx + 1]?.name);
        return;
      }
      const secSpan = e.target.closest('.lane-sec span');
      if (secSpan) {
        const i = [...secSpan.parentNode.children].indexOf(secSpan);
        const sec = this.sections[i];
        if (sec) openMenu(secSpan, [
          { icon: 'play', label: `Aller à « ${sec.label} »`, action: () => this.engine.seek(sec.t) },
          { icon: 'loop', label: 'Boucler cette partie', action: () => this.loopSection(sec) },
        ]);
        return;
      }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      this.action(b.dataset.act, b, e);
    });
    el.addEventListener('input', (e) => {
      if (e.target.dataset.ck === 'volume') this.setClick({ volume: +e.target.value }, false);
      if (e.target.dataset.cl === 'vol') { const v = +e.target.value; this.engine.chordLive?.setVolume(v); this.song.prefs.chordLive = { ...this.chordLiveCfg(), vol: v }; this.saveSong(); }
    });
    el.addEventListener('change', (e) => {
      const a = e.target.dataset.act;
      if (a === 'audio-pitch') {
        this.song.prefs.audioPitch = e.target.checked;
        this.engine.setSemitones(e.target.checked ? this.song.prefs.transpose : 0);
        if (e.target.checked && !this.engine.pitchAvailable) toast('Transposition audio indisponible sur ce navigateur');
        this.updateOptionOutputs();
        this.saveSong();
      }
      if (a === 'metro-switch') { this.el.querySelector('.t-right [data-act="metro"]').click(); }
      if (a === 'prog') {
        this.song.prefs.progressive = e.target.checked; this.saveSong();
        this.el.querySelectorAll('.prog-opts').forEach((x) => { x.hidden = !e.target.checked; });
        this.el.querySelectorAll('[data-act="prog"]').forEach((x) => { x.checked = e.target.checked; });
        if (e.target.checked) { if (this.engine.loop) this.progressStart(true); else toast('Pose une boucle sur le passage à travailler : bouton boucle (ou L), ou touche une partie sur la barre de lecture', 6000); }
        else this.progressStop();
      }
      if (a === 'midi') { this.midiOn = e.target.checked; this.app.setPref('midi', this.midiOn); if (this.midiOn) this.midiStart(true); else this.midiStop(); }
      if (a === 'r20') { this.r20On = e.target.checked; this.app.setPref('r20', this.r20On); if (this.r20On) this.r20Start(true); else this.r20Stop(); }
      if (a === 'midi-follow') { this.midiFollow = e.target.checked; this.app.setPref('midiFollow', this.midiFollow); this.updateMidiUi(); }
      if (a === 'hud-switch') { (this.prefsCache ||= {}).hud = e.target.checked; this.app.setPref('hud', e.target.checked); this.applyHud(); this.renderScoreLyrics(true); this.updateScoreBar?.(); }
      if (a === 'chord-sound') { this.setChordSound(e.target.value); this.hearChord(this.el.querySelector('[data-r="now"]')?.textContent.trim() || 'C'); }
      if (a === 'start-delay') { this.app.setPref('startDelay', +e.target.value); (this.prefsCache ||= {}).startDelay = +e.target.value; this.el.querySelectorAll('[data-act="start-delay"]').forEach((x) => { x.value = e.target.value; }); toast(+e.target.value ? `Play attendra ${e.target.value} s avant de démarrer` : 'Départ immédiat'); }
      if (a === 'part-mute') { this.partMute = e.target.checked; setPartMute(this.partMute); this.el.querySelectorAll('[data-act="part-mute"]').forEach((x) => { x.checked = this.partMute; }); this.applyPartMute(true); }
      if (a === 'countin') { this.song.prefs.countIn = e.target.checked; this.updateOptionOutputs(); this.saveSong(); }
      if (a === 'show-bars') {
        this.showBars = e.target.checked;
        this.app.setPref('showBars', this.showBars);
        this.el.querySelectorAll('[data-act="show-bars"]').forEach((x) => { x.checked = this.showBars; });
        this.renderBarMarks();
        if (this.showBars && !this.barTimes().length) toast('Pas de tempo pour ce morceau : lance « Tout préparer » (étape Tempo et accords)', 6000);
      }
      if (a === 'sc-chords' && this.song.score) {
        this.song.score.useChords = e.target.checked;
        this.saveSong(); this.renderLyrics(); this.lastChordIdx = -2; this.frame(true);
        if (e.target.checked && !this.song.score.chords?.length) toast('Ouvre la vue Partition une fois pour relever ses accords', 5000);
      }
      if (a === 'show-chords') {
        this.showChords = e.target.checked;
        this.$lyrics.classList.toggle('hide-chords', !this.showChords || this.part === 'drums');
        this.app.setPref('showChords', this.showChords);
        this.updateOptionOutputs();
      }
    });
    // défilement manuel → on arrête de suivre quelques secondes
    const markUser = () => { if (!this._scrolling) { this.userScrollAt = performance.now(); if (this.engine.playing && this.mode === 'lyrics') el.querySelector('.follow-btn').hidden = false; } };
    this.$lyrics.addEventListener('wheel', markUser, { passive: true });
    this.$lyrics.addEventListener('touchmove', markUser, { passive: true });
    this.$lyrics.addEventListener('keydown', (e) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) markUser(); });
    // barre de progression
    const tr = this.$track;
    const posT = (e) => {
      const r = tr.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (this.song.duration || this.engine.duration || 0);
    };
    let wasPlaying = false;
    drag(tr, {
      onStart: (e) => { if (e.target.closest('.lane-sec span')) return; wasPlaying = this.engine.playing; this.scrubT = posT(e); this.showScrub(this.scrubT); },
      onMove: (e) => { if (this.scrubT == null) return; this.scrubT = posT(e); this.showScrub(this.scrubT); },
      onEnd: () => { if (this.scrubT == null) return; this.engine.seek(this.scrubT); this.scrubT = null; this.showScrub(null); if (wasPlaying && !this.engine.playing) this.engine.play(); },
    });
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); this.engine.skip(-5); }
      if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); this.engine.skip(5); }
    });
    el.querySelector('.scrim').addEventListener('click', () => this.closeSheets());
    window.addEventListener('resize', this._onResize = debounce(() => { this.updateStrips(); this.renderLanes(); }, 150));
    this._onMicFree = () => this.onMicFree();
    window.addEventListener('mmx-mic-free', this._onMicFree);
  }

  /** Poignée pour élargir / réduire le panneau de droite (accords + mixage). */
  bindResizer() {
    const h = this.el.querySelector('.rail-resizer');
    if (!h) return;
    const apply = (px, save) => {
      if (px == null) { this.el.style.removeProperty('--rail-w'); this.railWidth = null; }
      else {
        px = Math.round(Math.max(280, Math.min(px, Math.min(760, window.innerWidth * 0.62))));
        this.el.style.setProperty('--rail-w', px + 'px');
        this.railWidth = px;
      }
      this.updateStrips();
      if (save) { this.app.setPref('railWidth', this.railWidth); this.renderLanes(); this._diagKey = null; this.frame(true); }
    };
    drag(h, {
      onStart: () => h.classList.add('on'),
      onMove: (e) => apply(window.innerWidth - e.clientX, false),
      onEnd: () => { h.classList.remove('on'); apply(this.railWidth, true); },
    });
    h.addEventListener('dblclick', () => apply(null, true));
    h.addEventListener('keydown', (e) => {
      const cur = this.el.querySelector('.rail').getBoundingClientRect().width;
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); apply(cur + 30, true); }
      if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); apply(cur - 30, true); }
    });
  }

  showScrub(t) {
    let tip = this.$track.querySelector('.hover-t');
    if (t == null) { tip?.remove(); return; }
    if (!tip) { tip = document.createElement('div'); tip.className = 'hover-t'; this.$track.appendChild(tip); }
    const dur = this.song.duration || this.engine.duration || 1;
    tip.style.left = (t / dur) * 100 + '%';
    tip.textContent = fmtTime(t);
    this.$track.querySelector('.head').style.left = (t / dur) * 100 + '%';
  }

  openSheet(name) {
    this.el.querySelectorAll('.sheet-panel').forEach((p) => p.classList.toggle('open', p.dataset.sheet === name));
    this.el.querySelector('.scrim').classList.add('on');
    setTimeout(() => this.updateStrips(), 30);
  }

  closeSheets() {
    this.el.querySelectorAll('.sheet-panel').forEach((p) => p.classList.remove('open'));
    this.el.querySelector('.scrim').classList.remove('on');
  }

  async action(a, b) {
    const p = this.song.prefs;
    switch (a) {
      case 'back': this.app.go('#/biblio'); break;
      case 'play': this.togglePlay(); break;
      case 'back5': this.engine.skip(-5); break;
      case 'fwd5': this.engine.skip(5); break;
      case 'loop': this.toggleLoop(); break;
      case 'follow': this.userScrollAt = 0; b.hidden = true; this.frame(true); break;
      case 'edit': this.app.go(`#/edit/${this.song.id}`); break;
      case 'tr-': this.setTranspose(p.transpose - 1); break;
      case 'tr+': this.setTranspose(p.transpose + 1); break;
      case 'capo-': p.capo = Math.max(0, (p.capo || 0) - 1); this.updateOptionOutputs(); this.refreshChords(); this.saveSong(); break;
      case 'capo-apply': p.capo = +b.dataset.capo; this.updateOptionOutputs(); this.refreshChords(); this.saveSong(); toast(p.capo ? `Capo ${p.capo} : le son ne change pas, seules les formes changent` : 'Capo retiré'); break;
      case 'midi-learn':
        if (!this.midiOn) { toast('Active d’abord « Clavier MIDI »'); break; }
        if (midi.advanceNote != null && b.dataset.clear) { midi.advanceNote = null; this.app.setPref('midiKey', null); this.updateMidiUi(); break; }
        midi.learn(); b.textContent = 'Appuie sur une touche…'; toast('Appuie sur la touche du clavier qui servira à avancer', 5000); break;
      case 'impro': this.toggleImpro(); break;
      case 'melody': this.learn?.toggleBand(); break;
      case 'part': this.setPartView(b.dataset.v); break;
      case 'part-menu': openMenu(b, PARTS.map(([k, l]) => ({ label: (this.part === k ? '✓ ' : '') + l, action: () => this.setPartView(k) }))); break;
      case 'ck-sub': this.setClick({ sub: +b.dataset.v }); break;
      case 'ck-pattern': this.setClick({ pattern: b.dataset.v }); break;
      case 'ck-accent': this.setClick({ accent: !this.engine.metronome.accent }); break;
      case 'diag': import('../diag.js').then((m) => m.diagDialog(this.app)); break;
      case 'rec': if (this.take) this.stopTake(); else this.takeDialog(); break;
      case 'mon': this.quickMonitor(); break;
      case 'work': {
        const w = !this.el.classList.contains('work');
        this.el.classList.toggle('work', w); this.el.classList.toggle('play-mode', !w);
        try { localStorage.setItem('mmx-work', w ? '1' : '0'); } catch { /* */ }
        toast(w ? 'Travailler : tout le détail (accords joués, effets, réglages, enregistrement)' : 'Jouer : simple, avec la table de mixage', 3000);
        break;
      }
      case 'capo+': p.capo = Math.min(11, (p.capo || 0) + 1); this.updateOptionOutputs(); this.refreshChords(); this.saveSong(); break;
      case 'rate-': case 'rate+': {
        p.rate = Math.round(Math.max(0.5, Math.min(1.5, p.rate + (a === 'rate+' ? 0.05 : -0.05))) * 100) / 100;
        this.engine.setRate(p.rate); this.updateOptionOutputs(); this.saveSong(); break;
      }
      case 'off-auto': this.autoLyrics(); break;
      case 'cal-audio': this.calibrateAudio(); break;
      case 'cal-undo': this.undoCalibration(); this.renderOptions?.(); break;
      case 'hud-size': {
        const z0 = this.prefsCache?.stageHudZoom || 1, z = Math.max(0.5, Math.min(2.5, Math.round((z0 + (+b.dataset.v) * 0.15) * 100) / 100));
        (this.prefsCache ||= {}).stageHudZoom = z; this.app.setPref('stageHudZoom', z); this.layoutStageHud();
        break;
      }
      case 'rail-toggle': { const off = !this.prefsCache?.railOff; (this.prefsCache ||= {}).railOff = off; this.app.setPref('railOff', off); this.applyRail(); break; }
      case 'hud-toggle': { const on = !this.hudOn(); (this.prefsCache ||= {}).hud = on; this.app.setPref('hud', on); this.applyHud(); this.renderScoreLyrics(true); this.updateScoreBar?.(); break; }
      case 'off-': case 'off+': p.offset = (p.offset || 0) + (a === 'off+' ? 50 : -50); this.updateOptionOutputs(); this.frame(true); this.renderBarMarks(); this.saveSong(); break;
      case 'rate':
        openMenu(b, [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 1, 1.1, 1.25].map((r) => ({
          label: `${Math.round(r * 100)} %${r === 1 ? ' (normal)' : ''}${Math.abs(r - p.rate) < 0.001 ? '  ✓' : ''}`,
          action: () => { p.rate = r; this.engine.setRate(r); this.updateOptionOutputs(); this.saveSong(); },
        })));
        break;
      case 'metro': {
        const on = !this.engine.metronome.on;
        if (on && !this.engine.metronome.beats.length) { toast('Pas de tempo connu pour ce morceau (Éditer → Infos)'); return; }
        await this.engine.ensureContext();
        this.engine.setMetronome(on);
        this.el.querySelector('.t-right [data-act="metro"]').classList.toggle('changed', on);
        this.$grid?.querySelector('[data-act="metro"]')?.classList.toggle('on', on);
        this.el.querySelectorAll('[data-act="metro-switch"]').forEach((i) => { i.checked = on; });
        this.refreshClick();
        toast(on ? 'Métronome activé' : 'Métronome coupé');
        if (on && this.mode !== 'grid') this.chordLiveBeats(); // une fois par morceau : le tempo suivi de près dans l'audio
        break;
      }
      case 'key':
        openMenu(b, [
          { label: 'Monter d’un demi-ton', icon: 'plus', action: () => this.setTranspose(p.transpose + 1) },
          { label: 'Descendre d’un demi-ton', icon: 'back', action: () => this.setTranspose(p.transpose - 1) },
          { label: p.audioPitch ? 'Ne transposer que les accords' : 'Transposer aussi l’audio', icon: 'sync', action: () => { p.audioPitch = !p.audioPitch; this.engine.setSemitones(p.audioPitch ? p.transpose : 0); this.updateOptionOutputs(); this.saveSong(); toast(p.audioPitch ? 'L’audio suit la transposition' : 'Seuls les accords sont transposés'); } },
          '-',
          { label: 'Tonalité d’origine', icon: 'undo', action: () => this.setTranspose(0) },
          this.learn && '-',
          this.learn && { label: 'Ma tonalité de voix…', icon: 'sparkle', action: () => this.learn.voiceDialog() },
        ]);
        break;
      case 'text': {
        const cur = parseFloat(getComputedStyle(this.el).getPropertyValue('--lyrics-size')) || 26;
        openMenu(b, [
          { label: 'Plus grand', icon: 'plus', action: () => this.setFont(cur + 2) },
          { label: 'Plus petit', icon: 'textsize', action: () => this.setFont(cur - 2) },
          { label: 'Taille normale', icon: 'undo', action: () => this.setFont(null) },
        ]);
        break;
      }
      case 'menu': {
        const st = prepStatus(this.song);
        openMenu(b, [
          { head: 'Préparer', note: st.ready ? 'morceau prêt' : 'à faire une fois' },
          { icon: 'tap', label: 'Préparation du morceau…', strong: !st.ready, action: () => this.prepDialog() },
          { head: 'Jouer et apprendre' },
          { icon: 'users', label: `Ma partie : ${PARTS.find((x) => x[0] === this.part)?.[1] || 'Tout'}…`, action: () => this.action('part-menu', this.el.querySelector('[data-act="menu"]')) },
          { icon: 'textsize', label: 'Taille du texte…', action: () => this.action('text', this.el.querySelector('[data-act="menu"]')) },
          { icon: 'impro', label: this.improOn ? '✓ Impro : notes qui vont avec' : 'Impro : notes qui vont avec le morceau', action: () => this.toggleImpro() },
          { icon: 'stage', label: 'Scène plein écran', action: () => this.enterFullStage() },
          { icon: 'rec', label: 'Prompteur pour la R20 (son coupé)', action: () => this.enterFullStage({ prompter: true }) },
          { icon: 'piano', label: 'Jouer au piano (notes qui tombent)', action: () => { location.href = `piano.html#song-${encodeURIComponent(this.song.id)}`; } },
          this.learn && { icon: 'lyrics', label: this.learn.bandOn ? '✓ Mélodie du chant' : 'Mélodie du chant', action: () => this.learn.toggleBand() },
          this.learn && { icon: 'sparkle', label: 'Ma tonalité de voix…', action: () => this.learn.voiceDialog() },
          this.learn && { icon: 'impro', label: this.learn.quiz?.on ? '✓ Quiz d’oreille (arrêter)' : 'Quiz d’oreille : deviner l’accord suivant', action: () => this.learn.toggleQuiz() },
          // Journal de pratique mis de côté (04/12/2026) : page toujours là (#/journal), juste plus de bouton
          { icon: 'drum', label: 'Accompagnement auto (batterie, basse)…', action: () => this.accompDialog() },
          { icon: 'piano', label: 'Graver les accords joués dans une piste (pour l’export)…', action: () => this.chordTrack() },
          { icon: 'sparkle', label: 'Nettoyer la voix (live : public, bruit, réverbe)…', action: () => this.cleanVoiceNow() },
          { icon: 'tuner', label: 'Accordeur', action: () => import('../tuner.js').then((m) => m.tunerDialog(this.app)) },
          { icon: 'layers', label: 'Looper', action: () => this.app.go('#/looper') },
          { icon: 'sync', label: 'Actualiser (synchro et mise à jour)', action: () => this.app.refresh() },
          this.app.isAdmin && { icon: 'mix', label: this.r20On ? '✓ Zoom R20 : potards et lecture (activé)' : 'Zoom R20 : piloter avec ses potards', action: () => {
            this.r20On = !this.r20On; this.app.setPref('r20', this.r20On);
            if (this.r20On) this.r20Start(true); else { this.r20Stop(); toast('R20 : pilotage coupé'); }
          } },
          { head: 'Finaliser et partager' },
          { icon: 'download', label: 'Enregistrer le morceau (choisir les pistes)…', action: () => this.exportDialog() },
          { icon: 'pdf', label: 'PDF / Imprimer (paroles, grille, partition)', action: () => this.app.printSong(this.song, { transpose: p.transpose - p.capo, instrument: this.instrument, mode: this.mode === 'grid' ? 'grid' : this.mode === 'score' ? 'score' : 'lyrics', gridHtml: () => this.printGridHtml() }) },
          this.app.isAdmin && { icon: 'mix', label: 'Exporter pour Zoom R20', action: () => this.app.zoomExport(this.song) },
          this.app.isAdmin && { icon: 'upload', label: 'Importer mes prises de la R20…', action: () => this.importR20Takes() },
          { icon: 'list', label: 'Ajouter à une setlist', action: () => this.app.addToSetlist(this.song) },
          { icon: 'plus', label: 'Faire une copie (ma version)…', action: async () => { const c = await this.app.copySong(this.song); if (c && await confirmBox('Copie prête', `Ouvrir « ${c.title} » ?`, { ok: 'Ouvrir' })) this.app.go(`#/play/${c.id}`); } },
          { icon: 'users', label: 'Partager avec…', action: () => this.app.shareWithDialog(this.song) },
          { icon: 'upload', label: this.song.shared ? 'Ne plus partager par lien' : 'Partager par lien', action: () => this.app.toggleShare(this.song) },
          { icon: 'download', label: 'Télécharger le pack (ZIP)', action: async () => { toast('Préparation du pack…'); const { blob, name } = await exportPack(this.song); download(blob, name); } },
        ]);
        break;
      }
      case 'prep': this.closeSheets?.(); this.prepDialog(); break;
      case 'sheet-mix': this.openSheet('mix'); break;
      case 'hear-sound': this.hearChord(this.el.querySelector('[data-r="now"]')?.textContent.trim() || 'C'); break;
      case 'mode-menu': {
        const modes = [...(this.part === 'drums' ? DRUM_MODES : []), 'lyrics', 'stage', 'grid', ...(this.song.score ? ['score'] : [])];
        openMenu(b, modes.map((m) => ({ icon: MODE_ICONS[m], label: (m === this.mode ? '✓ ' : '') + MODE_NAMES[m], action: () => this.setMode(m) })));
        break;
      }
      case 'sheet-opts': this.openSheet('opts'); break;
      case 'mix-reset': this.applyPreset('all'); break;
      case 'fullstage': this.enterFullStage(); break;
      case 'tuner': import('../tuner.js').then((m) => m.tunerDialog(this.app)); break;
      case 'prog-': case 'prog+': {
        p.progStart = Math.min(0.95, Math.max(0.5, Math.round(((p.progStart ?? 0.7) + (a === 'prog+' ? 0.05 : -0.05)) * 100) / 100));
        this.el.querySelectorAll('[data-r="prog"]').forEach((o) => { o.textContent = Math.round(p.progStart * 100) + ' %'; });
        this.saveSong();
        if (this.prog) this.progressStart(true);
        break;
      }
      case 'export-song': this.closeSheets?.(); this.exportDialog(); break;
      case 'fx-auto-all': autoAll(this); break;
      case 'chord-track': this.chordTrack(); break;
      case 'cl-on': this.chordLiveSet({ on: !this.chordLiveCfg().on }); break;
      case 'cl-off': this.chordLiveSet({ offset: (this.chordLiveCfg().offset || 0) + +b.dataset.v }); break;
      case 'cl-solo': this.chordLiveSet({ on: true, solo: !this.chordLiveCfg().solo }); break;
      case 'cl-style': {
        // retoucher le style choisi l'enlève : on revient aux accords plaqués
        const c = this.chordLiveCfg();
        this.chordLiveSet({ on: true, style: c.on && c.style === b.dataset.v && b.dataset.v !== 'block' ? 'block' : b.dataset.v });
        break;
      }
      case 'show-empty': this.showEmpty = true; this.renderMixer(); break;
      case 'hide-empty': this.showEmpty = false; this.renderMixer(); break;
      case 'prev-song': if (this.ctx.index > 0) this.app.playFromSetlist(this.ctx.setlist, this.ctx.index - 1); break;
      case 'next-song': if (this.ctx.index < this.ctx.setlist.songs.length - 1) this.app.playFromSetlist(this.ctx.setlist, this.ctx.index + 1); break;
      default: break;
    }
  }

  // ---------- Ma partie (vue par musicien) ----------
  setPartView(part) {
    const was = this.part;
    this.part = part;
    setPart(part);
    // batteur : sa piste est coupée d'office, il joue à la place ; on remet le choix d'avant en quittant
    if ((part === 'drums') !== (was === 'drums')) {
      if (part === 'drums') { this._muteBefore = this.partMute; this.partMute = true; } else this.partMute = !!this._muteBefore;
      setPartMute(this.partMute);
      this.el.querySelectorAll('[data-act="part-mute"]').forEach((x) => { x.checked = this.partMute; });
    }
    this.el.querySelectorAll('[data-act="part"]').forEach((b) => b.classList.toggle('on', b.dataset.v === part));
    this.el.querySelectorAll('[data-r="part-mute-row"]').forEach((r) => { r.hidden = part === 'all'; });
    this.applyPartView(true);
    this.applyPartMute(true);
    if ((part === 'drums') !== (was === 'drums') && this.scoreView && this.song.score?.fmt !== 'asciitab') { this.scoreView.destroy(); this.scoreView = null; } // autre piste à montrer
    if (part === 'drums') this.setMode('road'); else if (DRUM_MODES.includes(this.mode)) this.setMode('lyrics'); else if (this.mode === 'score') this.mountScore();
    this.syncModeButtons();
    const lbl = PARTS.find((x) => x[0] === part)?.[1];
    toast(part === 'all' ? 'Vue complète' : `Ma partie : ${lbl}`);
  }

  applyPartView(user = false) {
    const part = this.part || 'all';
    this.el.dataset.part = part;
    this.$lyrics.classList.toggle('part-voice', part === 'voice');
    if (part === 'guitar' && this.instrument !== 'guitar' && this.instrument !== 'ukulele') this.setInstrument('guitar', false);
    if (part === 'piano' && this.instrument !== 'piano') this.setInstrument('piano', false);
    if (part === 'bass' && this.instrument !== 'bass') this.setInstrument('bass', false);
    this._display = null; this._diagKey = null; this._hudKey = null;
    if (user || part === 'bass') { this.renderLyrics(); this.lastChordIdx = -2; this.frame(true); }
    if (part === 'voice' && user && this.learn && this.song.melody && !this.learn.bandOn) this.learn.toggleBand(true);
  }

  /** « Couper ma partie » : seulement dans ce qu'on entend (le mixage enregistré ne change pas). */
  applyPartMute(user = false) {
    const kinds = this.partMute ? PART_STEMS[this.part] || [] : [];
    let n = 0;
    for (const st of this.song.stems || []) {
      const m = this.song.mix[st.id] || {};
      const off = kinds.includes(st.kind);
      if (off) n++;
      this.engine.setTrack(st.id, { mute: !!m.mute || off });
    }
    if (user && this.partMute && this.part !== 'all') toast(n ? 'Ta partie est coupée : à toi de jouer !' : 'Pas de piste séparée pour ta partie dans ce morceau (Préparation → Pistes)', 4000);
  }

  // ---------- Nettoyage de la voix (enregistrement live) ----------
  async cleanVoiceNow() {
    const s = this.song;
    const { cleanVoice, voiceStem } = await import('../separate.js');
    if (!voiceStem(s)) { toast('Pas de piste de voix à nettoyer : sépare d’abord le morceau (Tout préparer)', 5000); return; }
    if (this._cleaning) { toast('Nettoyage déjà en cours…'); return; }
    this._cleaning = true;
    let t = toast('Nettoyage de la voix : envoi au Studio…', 600000);
    try {
      await cleanVoice(s.id, { studio: this.app.studio, onProgress: (p) => { t?.remove?.(); t = toast(`${p.message} (${Math.round((p.progress || 0) * 100)} %)`, 600000); } });
      t?.remove?.();
      if (this.song?.id !== s.id) return;
      const { db } = await import('../db.js');
      this.song = await db.getSong(s.id);
      const pos = this.engine.currentTime;
      await this.loadAudio();
      this.engine.seek(pos);
      this.renderMixer();
      toast('Voix nettoyée ajoutée au mixage (l’ancienne voix est coupée, tu peux comparer avec M)', 6000);
    } catch (err) {
      t?.remove?.();
      toast(`Nettoyage impossible : ${explain(err)}`, 8000);
    } finally { this._cleaning = false; }
  }

  // ---------- Accords joués en direct (calés sur la lecture, style changeable sans pause) ----------
  chordLiveCfg() { return { on: false, style: 'block', vol: 0.8, ...(this.song?.prefs?.chordLive || {}) }; }

  chordLiveHtml() {
    const c = this.chordLiveCfg();
    const groups = [...new Set(CHORD_STYLES.map((x) => x.group))];
    return `<div class="cl-box${c.on ? ' on' : ''}">
      <div class="cl-head"><button class="cl-sw${c.on ? ' on' : ''}" data-act="cl-on" aria-pressed="${c.on}">${icon('piano')} Accords joués <b>${c.on ? 'oui' : 'non'}</b></button>
        <button class="cl-solo${c.on && c.solo ? ' on' : ''}" data-act="cl-solo" title="N’entendre que les accords joués (les autres pistes sont coupées, ton mixage est gardé)" ${c.on ? '' : 'disabled'}>Solo</button>
        <span class="cl-off" title="Si les accords joués sont en avance ou en retard sur la musique : − = plus tôt, + = plus tard"><button data-act="cl-off" data-v="-100" ${c.on ? '' : 'disabled'} aria-label="Accords 100 ms plus tôt">«</button><button data-act="cl-off" data-v="-10" ${c.on ? '' : 'disabled'} aria-label="Accords 10 ms plus tôt">−</button><small>${this.clOffLabel()}</small><button data-act="cl-off" data-v="10" ${c.on ? '' : 'disabled'} aria-label="Accords 10 ms plus tard">+</button><button data-act="cl-off" data-v="100" ${c.on ? '' : 'disabled'} aria-label="Accords 100 ms plus tard">»</button></span>
        <input type="range" class="cl-vol" data-cl="vol" min="0" max="1.2" step="0.02" value="${c.vol}" aria-label="Volume des accords joués" ${c.on ? '' : 'disabled'}></div>
      ${groups.map((g) => `<div class="cl-row"><span>${g === 'Plaqués' ? '' : esc(g)}</span>${CHORD_STYLES.filter((x) => x.group === g).map((x) => `<button class="chip${c.on && c.style === x.id ? ' on' : ''}" data-act="cl-style" data-v="${x.id}">${esc(x.label)}</button>`).join('')}</div>`).join('')}
    </div>`;
  }

  clOffLabel() {
    const c = this.chordLiveCfg(), lag = Math.round((this.engine.chordLive?.autoLag || 0) * 1000);
    const o = c.offset ? `${c.offset > 0 ? '+' : ''}${Math.abs(c.offset) >= 1000 ? (c.offset / 1000).toFixed(2).replace('.', ',') + ' s' : c.offset + ' ms'}` : 'calés';
    const cl = this.engine.chordLive;
    if (cl?.locked) return `${o} · auto ${lag > 0 ? '+' : ''}${lag} ms`;
    return c.on ? `${o} · mesure…` : o;
  }

  chordLiveSet(patch) {
    const s = this.song;
    s.prefs.chordLive = { ...this.chordLiveCfg(), ...patch };
    // une ancienne piste d'accords « gravée » ferait doublon avec les accords joués : on la coupe
    if (s.prefs.chordLive.on) {
      let n = 0;
      for (const st of s.stems.filter((x) => x.auto?.fam === 'chords')) {
        const m = (s.mix[st.id] ||= { vol: 0.8 });
        if (!m.mute) { m.mute = true; m.solo = false; n++; this.engine.setTrack(st.id, { vol: m.vol ?? 0.8, mute: true, solo: false }); }
      }
      if (n) { this.updateStrips(); toast('L’ancienne piste « Accords » du mixage est coupée (doublon)', 4000); }
    }
    this.saveSong();
    this.chordLiveSync();
    this.el.querySelectorAll('.mixer-note .cl-box').forEach((b) => { b.outerHTML = this.chordLiveHtml(); });
  }

  chordSig(chords) {
    let h = 0;
    for (const c of chords) { const k = `${c.name}@${Math.round(c.s * 20)}|`; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; }
    return `${chords.length}:${h}`;
  }

  /** Une fois par grille d'accords : chaque changement d'accord placé sur le temps où on l'entend changer. */
  async chordLiveAlign(chords, sig) {
    const s = this.song;
    if (this._clAlignBusy === sig) return;
    this._clAlignBusy = sig;
    try {
      const real = s.stems.filter((x) => x.blobId && !x.auto && !x.lead && x.kind !== 'take');
      let use = real.filter((x) => x.sep && ['guitar', 'piano', 'bass', 'other'].includes(x.kind));
      if (!use.length) use = real.filter((x) => x.kind === 'instrumental').slice(0, 1);
      if (!use.length) use = real.filter((x) => x.kind === 'mix').slice(0, 1);
      if (!use.length) return;
      const { alignChords } = await import('../analyze.js');
      const blobs = (await Promise.all(use.map((x) => db.getBlob(x.blobId)))).filter(Boolean);
      const times = await alignChords(blobs, s.liveBeats.beats, chords, { duration: s.duration || this.engine.duration, free: s.liveBeats.free || [] });
      if (this.song !== s || !s.liveBeats) return;
      const moved = times.filter((t, i) => Math.abs(t - chords[i].s) > 0.12).length;
      s.liveBeats.align = { sig, s: times.map((t) => Math.round(t * 1000) / 1000) };
      this.saveSong();
      this._clKey = null;
      this.chordLiveSync();
      if (moved) toast(`Accords joués : ${moved} changement${moved > 1 ? 's' : ''} d’accord recalé${moved > 1 ? 's' : ''} sur ce qu’on entend`, 4000);
    } catch (err) {
      console.warn('Recalage des accords joués', err);
    } finally { if (this._clAlignBusy === sig) this._clAlignBusy = null; }
  }

  /** Enveloppe d'attaques du morceau (en mémoire) : sert à mesurer le retard réel de la sortie son. */
  async chordLiveRef() {
    const s = this.song, cl = this.engine.chordLive;
    if (!cl || this._clRefBusy) return;
    this._clRefBusy = true;
    try {
      const real = s.stems.filter((x) => x.blobId && !x.auto && !x.lead && x.kind !== 'take');
      let use = real.filter((x) => x.sep);
      if (!use.length) use = real.filter((x) => x.kind === 'mix').slice(0, 1);
      if (!use.length) use = real.slice(0, 1);
      if (!use.length) return;
      const { refEnvelope } = await import('../analyze.js');
      const blobs = (await Promise.all(use.map((x) => db.getBlob(x.blobId)))).filter(Boolean);
      const ref = await refEnvelope(blobs);
      if (this.song !== s || !ref) return;
      cl.ref = ref; cl.refId = s.id; cl.locked = false; cl.lags = [];
    } catch (err) {
      console.warn('Référence des accords joués', err);
    } finally { this._clRefBusy = false; }
  }

  /** Une seule fois par morceau : la grille des temps suivie de près dans l'audio (tempo qui bouge compris). */
  async chordLiveBeats(force = false) {
    const s = this.song;
    if (this._clBeatsBusy || (!force && s.liveBeats?.v === 4)) return;
    // toutes les pistes instrumentales séparées (batterie, basse, guitare…) : le rythme est souvent porté
    // par la guitare quand la batterie est discrète ; sinon l'instrumental ou le morceau
    const real = s.stems.filter((x) => x.blobId && !x.auto && !x.lead && x.kind !== 'take');
    const drumSt = real.find((x) => x.sep && x.kind === 'drums') || null;
    let use = real.filter((x) => x.sep && ['bass', 'guitar', 'piano', 'other'].includes(x.kind));
    if (!use.length && !drumSt) use = real.filter((x) => x.kind === 'instrumental').slice(0, 1);
    if (!use.length && !drumSt) use = real.filter((x) => x.kind === 'mix').slice(0, 1);
    if (!use.length && !drumSt) use = real.filter((x) => x.kind !== 'vocals' && x.kind !== 'backing').slice(0, 1);
    if (!use.length && !drumSt) return;
    this._clBeatsBusy = true;
    const t0 = toast('J’écoute le tempo réel du morceau…', 30000);
    try {
      const { followBeats } = await import('../analyze.js');
      const blobs = (await Promise.all(use.map((x) => db.getBlob(x.blobId)))).filter(Boolean);
      const ck = this.masterClock();
      const g = ck.beats?.length > 8 ? ck.beats.slice(1).map((x, i) => x - ck.beats[i]).sort((a, b) => a - b) : null;
      const bpm = g ? 60 / g[g.length >> 1] : s.bpm;
      const drums = drumSt ? await db.getBlob(drumSt.blobId) : null;
      const { beats, swing, free } = await followBeats(blobs, { bpm, drums });
      if (this.song !== s) return;
      if (beats.length > 8) {
        s.liveBeats = { v: 4, at: Date.now(), swing, free, beats: beats.map((x) => Math.round(x * 1000) / 1000) };
        // l'ancien réglage à la main corrigeait l'ancienne grille : on repart de zéro
        if (s.prefs.chordLive?.offset) { s.prefs.chordLive.offset = 0; this.el.querySelectorAll('.mixer-note .cl-box').forEach((bx) => { bx.outerHTML = this.chordLiveHtml(); }); }
        this.saveSong();
        this._clKey = null;
        this.chordLiveSync();
        this.applyBeats(); if (this.kit?.on) this.kit.load();
        toast(`Clic et accords joués calés sur le rythme du disque${swing > 0.56 ? ' (croches ternaires, façon shuffle)' : ''}`, 4000);
      }
    } catch (err) {
      console.warn('Grille des accords joués', err);
    } finally {
      this._clBeatsBusy = false;
      this.refreshClick();
      void t0;
    }
  }

  /** Solo des accords joués : toutes les pistes se taisent (sans toucher au mixage enregistré). */
  chordLiveSolo() {
    const c = this.chordLiveCfg(), s = this.song, solo = !!(c.on && c.solo);
    if (solo === !!this._clSolo && !this._clSoloForce) return;
    this._clSolo = solo; this._clSoloForce = false;
    for (const st of s.stems) {
      const m = s.mix[st.id] || {};
      this.engine.setTrack(st.id, solo ? { vol: m.vol ?? 1, mute: true, solo: false } : { vol: m.vol ?? 1, mute: !!m.mute, solo: !!m.solo });
    }
    if (!solo) this.applyPartMute?.();
  }

  /** Met à jour les notes jouées (accords, instrument ou style changés) — sans arrêter la lecture. */
  chordLiveSync() {
    const e = this.engine, s = this.song;
    if (!e || !s) return;
    const c = this.chordLiveCfg();
    if (!c.on && !e.chordLive) return;
    if (!e.chordLive) {
      e.chordLive = new ChordLive(e);
      // retard mesuré tout seul pendant la lecture ; gardé pour cet appareil (casque filaire ou Bluetooth…)
      try { e.chordLive.autoLag = +localStorage.getItem('mmx-cl-lag3') || 0; } catch { /* */ }
    }
    const cl = e.chordLive;
    cl.onLag = (v) => {
      try { localStorage.setItem('mmx-cl-lag3', String(v)); } catch { /* */ }
      this.el?.querySelectorAll('.cl-off small').forEach((x) => { x.textContent = this.clOffLabel(); });
    };
    cl.setVolume(c.vol);
    cl.offset = (c.offset || 0) / 1000;
    const off = (s.prefs.offset || 0) / 1000;
    const tl = (this.timeline || []).filter((x) => x.t != null && x.name);
    const dur = s.duration || e.duration || (tl.length ? tl[tl.length - 1].t + 4 : 0);
    let ck = { bars: [] }; try { ck = this.masterClock() || ck; } catch { /* pas encore prêt */ }
    const key = [c.style, this.instrument, off, ck.beats?.length, ck.beats?.[0], s.liveBeats?.at, s.liveBeats?.align?.sig, tl.length, tl[0]?.t, tl[tl.length - 1]?.t, tl.map((x) => x.name).join(), ck.bars?.length].join('|');
    if (key !== this._clKey) {
      this._clKey = key;
      let chords = tl.map((x, i) => ({ name: x.name, s: x.t - off, e: Math.min(dur, (tl[i + 1]?.t ?? (x.e || x.t + 4)) - off) }));
      // changements d'accords replacés là où on les entend dans l'audio (calculé une fois, gardé avec le morceau)
      const sig = this.chordSig(chords), al = s.liveBeats?.align;
      if (al?.sig === sig && al.s?.length === chords.length) {
        chords = chords.map((x, i) => ({ ...x, s: al.s[i] }));
        chords.forEach((x, i) => { x.e = chords[i + 1]?.s ?? x.e; });
      } else if (s.liveBeats?.v === 4 && c.on) this.chordLiveAlign(chords, sig);
      // grille : temps suivis de près dans l'audio (calculés une fois), sinon temps détectés, sinon la grille des mesures
      const fb = s.liveBeats?.v === 4 && s.liveBeats.beats?.length > 8 ? s.liveBeats.beats : null;
      const beats = fb || (s.beats?.length > 8 && ck.src !== 'partition' ? s.beats : ck.beats || []);
      cl.setNotes(chordHitNotes({ chords, bars: ck.bars?.length > 1 ? ck.bars : [], beats, bpb: ck.bpb || 4, instrument: this.instrument, style: c.style, swing: fb ? s.liveBeats.swing : 0.5, free: fb ? s.liveBeats.free || [] : [] }));
      cl.refBeats = beats;
    }
    if (cl.on !== c.on) cl.setOn(c.on);
    this.chordLiveSolo();
    if (c.on && tl.length && !(s.liveBeats?.v === 4)) this.chordLiveBeats();
    if (c.on && cl.refId !== s.id) this.chordLiveRef();
    if (c.on && !tl.length && !this._clWarned) { this._clWarned = true; toast('Pas encore d’accords calés sur la musique : menu ⋯ → Caler paroles et accords sur l’audio', 6000); }
  }

  // ---------- Accords en son : une piste qui joue les accords calés sur la musique ----------
  async chordTrack() {
    const s = this.song;
    const off = (s.prefs.offset || 0) / 1000;
    const tl = (this.timeline || []).filter((c) => c.t != null && c.name);
    if (!tl.length) { toast('Il faut d’abord des accords calés sur la musique (menu ⋯ → Caler paroles et accords sur l’audio)', 6000); return; }
    const { addChordTrack, CHORD_STYLES } = await import('../accomp.js');
    const cur = s.chordSound?.style || 'block', has = s.stems.some((x) => x.auto?.fam === 'chords');
    const d = dialog(`<form method="dialog" class="dlg"><h2>Accords en son</h2>
      <p class="note">Une piste qui joue les accords calés sur la musique, avec le son ${({ guitar: 'de la guitare', ukulele: 'du ukulélé', piano: 'du piano' })[this.instrument] || 'de l’instrument'} choisi pour ce morceau. Préparée une fois : ensuite elle est prête à chaque fois que tu ouvres le morceau.</p>
      ${CHORD_STYLES.map(([k, l, w]) => `<label class="check"><input type="radio" name="st" value="${k}" ${k === cur ? 'checked' : ''}> <b>${l}</b> — ${w}</label>`).join('')}
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="go">${has ? 'Refaire la piste' : 'Créer la piste'}</button></div></form>`);
    const form = d.el.querySelector('form');
    if ((await d.done) !== 'go') return;
    const style = new FormData(form).get('st') || 'block';
    s.chordSound = { style };
    const t0 = toast('Accords en son : préparation…', 60000);
    try {
      const ck = this.masterClock();
      const dur = s.duration || this.engine.duration || tl[tl.length - 1].t + 4;
      const chords = tl.map((c, i) => ({ name: c.name, s: c.t - off, e: Math.min(dur, (tl[i + 1]?.t ?? (c.e || c.t + 4)) - off) }));
      const id = await addChordTrack(s, { chords, bars: ck.bars?.length > 1 ? ck.bars : [], duration: dur, instrument: this.instrument, style });
      const pos = this.engine.currentTime;
      await this.loadAudio();
      this.engine.seek(pos);
      this.renderMixer();
      toast('Piste des accords prête dans le mixage (gardée avec le morceau) : touche S pour n’entendre qu’elle', 5000);
      void id;
    } catch (err) {
      console.error(err);
      toast(`Accords en son impossible : ${explain(err)}`, 6000);
    }
    void t0;
  }

  // ---------- Accompagnement auto ----------
  async accompDialog() {
    const s = this.song;
    const { ACC_STYLES, ACC_KEYS, timeGrid, addAccompaniment, styleBeats } = await import('../accomp.js');
    const timed = this.hasTimedChords && this.masterClock().bars.length > 1;
    const hasChords = (this.timeline || []).length > 0;
    if (!hasChords) { toast('Ajoute d’abord une grille d’accords (Éditer)', 5000); return; }
    const a = s.accomp || {};
    const d = dialog(`<form method="dialog" class="acc-dlg"><h2>Accompagnement auto</h2>
      <p>MusiMix joue la batterie et la basse${s.stems?.some((x) => !x.auto) ? '' : ', et si tu veux les accords,'} d’après ta grille. Elles s’ajoutent au mixage comme des pistes.</p>
      <label class="field">Style<select name="style">${ACC_STYLES.map(([k, l]) => `<option value="${k}" ${(a.style || 'pop') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="acc-parts"><label class="check"><input type="checkbox" name="drums" ${a.drums !== false ? 'checked' : ''}> Batterie</label>
        <label class="check"><input type="checkbox" name="bass" ${a.bass !== false ? 'checked' : ''}> Basse</label>
        <label class="check"><input type="checkbox" name="keys" ${a.keys ?? !s.stems?.some((x) => !x.auto) ? 'checked' : ''}> Accords</label>
        <select name="kp" class="sel-sm">${ACC_KEYS.map(([k, l, pr]) => `<option value="${pr}" ${(a.keysProgram ?? 0) === pr ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${timed ? `<p class="note">Calé sur le tempo et les mesures du morceau${s.bpm ? ` (${Math.round(s.bpm)} BPM)` : ''}.</p>` : `
        <p class="note">Ce morceau n’a pas encore de minutage : MusiMix pose la grille sur un tempo (et cale les paroles ligne par ligne).</p>
        <div class="acc-time"><label class="field">Tempo (BPM)<input type="number" name="bpm" min="40" max="220" value="${Math.round(s.bpm || 90)}"></label>
        <label class="field">Un accord dure<select name="bpc"><option value="2">2 temps</option><option value="4" selected>1 mesure</option><option value="8">2 mesures</option></select></label></div>`}
      ${s.stems?.some((x) => x.auto) ? '<p class="note">L’accompagnement précédent sera remplacé.</p>' : ''}
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="go">Créer l’accompagnement</button></div></form>`);
    const form = d.el.querySelector('form');
    if ((await d.done) !== 'go') return;
    const fd = new FormData(form);
    const style = fd.get('style') || 'pop';
    const opts = { style, drums: !!fd.get('drums'), bass: !!fd.get('bass'), keys: !!fd.get('keys'), keysProgram: +fd.get('kp') || 0 };
    if (!opts.drums && !opts.bass && !opts.keys) { toast('Coche au moins un instrument'); return; }
    const t0 = toast('Accompagnement : préparation…', 60000);
    try {
      if (!timed) {
        const bpb = styleBeats(style);
        const bpc = +fd.get('bpc') || 4;
        timeGrid(s, { bpm: Math.max(40, Math.min(220, +fd.get('bpm') || 90)), beatsPerChord: bpc === 4 ? bpb : bpc === 8 ? bpb * 2 : 2, bpb });
        await db.putSong(s);
        this.renderLyrics();
      }
      const off = (s.prefs.offset || 0) / 1000;
      const tl = this.timeline.filter((c) => c.t != null);
      const chords = tl.map((c, i) => ({ name: c.name, s: c.t - off, e: (tl[i + 1]?.t ?? c.e ?? c.t + 2) - off }));
      const ck = this.masterClock();
      const dur = s.duration || this.engine.duration || (chords[chords.length - 1]?.e ?? 0) + 2;
      if (chords.length) chords[chords.length - 1].e = Math.min(dur, Math.max(chords[chords.length - 1].e, chords[chords.length - 1].s + ck.gap));
      const n = await addAccompaniment(s, { ...opts, chords, bars: ck.bars, bpb: ck.bpb || 4, duration: dur, onStep: (l) => toast(`Accompagnement : ${l}…`, 60000) });
      const pos = this.engine.currentTime;
      await this.loadAudio();
      this.engine.seek(pos);
      this.renderMixer();
      toast(`${n} piste${n > 1 ? 's' : ''} d’accompagnement ajoutée${n > 1 ? 's' : ''} au mixage`, 5000);
    } catch (err) {
      console.error(err);
      toast(`Accompagnement impossible : ${explain(err)}`, 6000);
    }
    void t0;
  }

  setFont(px) {
    if (px) px = Math.max(14, Math.min(48, px));
    if (px) this.el.style.setProperty('--lyrics-size', px + 'px'); else this.el.style.removeProperty('--lyrics-size');
    this.app.setPref('fontSize', px);
    clearTimeout(this._barT); this._barT = setTimeout(() => this.renderBarMarks(), 60);
    this.curLine = -2;
    this.frame(true);
  }

  onKey(e) {
    // Ctrl+Z / Ctrl+Y en mode modification des accords
    if ((e.ctrlKey || e.metaKey) && this.editing?.on && !e.target.closest('input, textarea, [contenteditable]') && /^[zy]$/i.test(e.key)) {
      e.preventDefault();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) this.editing.redoLast(); else this.editing.undoLast();
      return;
    }
    if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('dialog[open], .menu')) return;
    const k = e.key;
    if (k === ' ' || k === 'k') { e.preventDefault(); this.togglePlay(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); this.engine.skip(-5); }
    else if (k === 'ArrowRight') { e.preventDefault(); this.engine.skip(5); }
    else if (k === 'l' || k === 'L') this.toggleLoop();
    else if (k === 'm' || k === 'M') this.el.querySelector('[data-act="metro"]').click();
    else if (k === '+' || k === '=') this.setTranspose(this.song.prefs.transpose + 1);
    else if (k === '-' || k === '_') this.setTranspose(this.song.prefs.transpose - 1);
    else if (k === '[') this.action('rate-');
    else if (k === ']') this.action('rate+');
    else if (k === 'f' || k === 'F') this.setMode(this.mode === 'stage' ? 'lyrics' : 'stage');
    else if (k === 'g' || k === 'G') this.setMode(this.mode === 'grid' ? 'lyrics' : 'grid');
    else if (k === 'p' || k === 'P') { if (this.fullStage) this.exitFullStage(); else this.enterFullStage(); }
    else if ((k === 'i' || k === 'I') && !document.querySelector('dialog[open]')) this.toggleImpro();
    else if ((k === 't' || k === 'T') && !document.querySelector('dialog[open]')) import('../tuner.js').then((m) => m.tunerDialog(this.app));
    else if (k === 'Escape') { if (this.fullStage) { this.exitFullStage(); return; } this.closeSheets(); if (this.mode === 'stage') this.setMode('lyrics'); }
    else if (k === 'PageDown' || k === 'ArrowDown' && this.mode === 'stage') { e.preventDefault(); this.pedal(1); }
    else if (k === 'PageUp' || k === 'ArrowUp' && this.mode === 'stage') { e.preventDefault(); this.pedal(-1); }
  }

  /** Pédale Bluetooth (PageDown / PageUp) : morceau suivant en setlist, sinon partie suivante. */
  // ── boucle progressive : la vitesse monte à chaque tour jusqu'à 100 %
  progressStart(force = false) {
    const p = this.song.prefs;
    if (!p.progressive || !this.engine.loop) { if (!this.engine.loop) this.progressStop(); return; }
    const key = `${this.engine.loop.a}|${this.engine.loop.b}`;
    if (this.prog && this.prog.key === key && !force) return;
    if (!this.prog) this.prog = { before: p.rate || 1 };
    this.prog.key = key; this.prog.lap = 1;
    this.setRateLive(p.progStart ?? 0.7);
    toast(`Boucle progressive : départ à ${Math.round((p.progStart ?? 0.7) * 100)} %`);
  }

  progressStep() {
    const p = this.song.prefs;
    if (!this.prog || !p.progressive) return;
    this.prog.lap++;
    const target = 1, step = p.progStep ?? 0.05;
    const r = Math.min(target, Math.round(((p.rate || 1) + step) * 100) / 100);
    if (r !== p.rate) { this.learn?.noteRate(r); this.setRateLive(r); toast(r >= target ? `Tour ${this.prog.lap} · 100 % : à toi de jouer !` : `Tour ${this.prog.lap} · ${Math.round(r * 100)} %`, 2200); }
  }

  progressStop() {
    if (!this.prog) return;
    this.setRateLive(this.prog.before || 1);
    this.prog = null;
  }

  setRateLive(r) {
    this.song.prefs.rate = r;
    this.engine.setRate(r);
    this.updateOptionOutputs();
    this.saveSong();
  }

  /** Scène plein écran : paroles et accords en très grand, sans aucun bouton. */
  enterFullStage({ prompter = false } = {}) {
    if (this.editing.on) this.editing.toggle(false);
    // Prompteur : tu chantes sur la R20, la tablette ou le téléphone affiche seulement (son coupé)
    this.prompter = prompter;
    this.el.classList.toggle('prompter', prompter);
    if (prompter) {
      this._prMaster = this.engine.master ?? 1;
      this.engine.setMaster(0);
      toast('Prompteur : son coupé. Touche l’écran en même temps que PLAY / REC de la R20. Touche une ligne pour t’y recaler ; double-toucher pour sortir.', 7000);
    }
    this._modeBeforeFs = this.mode;
    this.setMode(this.prompter ? 'lyrics' : this.part === 'drums' ? (this.mode === 'kit' ? 'kit' : 'road') : 'stage', false); // prompteur : toutes les lignes qui défilent, touchables
    this.fullStage = true;
    this.el.classList.add('fullstage');
    this.el.requestFullscreen?.().catch(() => {});
    this.requestWake();
    this._onFs = () => { if (!document.fullscreenElement && this.fullStage) this.exitFullStage(); };
    document.addEventListener('fullscreenchange', this._onFs);
    this.lastChordIdx = -2;
    this.frame(true);
  }

  exitFullStage() {
    if (!this.fullStage) return;
    this.fullStage = false;
    if (this.prompter) { this.prompter = false; this.el?.classList.remove('prompter'); this.engine.setMaster(this._prMaster ?? 1); }
    this.el?.classList.remove('fullstage');
    document.removeEventListener('fullscreenchange', this._onFs);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    if (this._modeBeforeFs && this._modeBeforeFs !== this.mode) this.setMode(this._modeBeforeFs, false);
    if (!this.engine.playing) this.releaseWake();
  }

  pedal(dir) {
    if (this.ctx.setlist) {
      const i = this.ctx.index + dir;
      if (i >= 0 && i < this.ctx.setlist.songs.length) this.app.playFromSetlist(this.ctx.setlist, i);
      return;
    }
    const t = this.engine.currentTime;
    const secs = this.sections;
    if (!secs.length) { this.engine.skip(dir * 10); return; }
    if (dir > 0) { const s = secs.find((x) => x.t > t + 0.5); if (s) this.engine.seek(s.t); }
    else { const s = [...secs].reverse().find((x) => x.t < t - 2); this.engine.seek(s ? s.t : 0); }
  }
}

function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }
function fmtSemi(n) { return n ? (n > 0 ? '+' : '−') + Math.abs(n) : '0'; }
/** Plus longue suite de lignes aux temps croissants (dans l'ordre du texte). */
function increasing(a) {
  const n = a.length, len = new Array(n).fill(1), prev = new Array(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i++) {
    for (let j = Math.max(0, i - 200); j < i; j++) if (a[j].s < a[i].s && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    if (best < 0 || len[i] >= len[best]) best = i;
  }
  const out = [];
  for (let i = best; i >= 0; i = prev[i]) out.push(a[i]);
  return out.reverse();
}

function sameName(a, b) { return String(a).replace(/\*$/, '') === String(b).replace(/\*$/, ''); }

function sameChord(a, b) {
  const r = (x) => (x || '').replace(/^([A-G][#b]?).*$/, '$1').replace('Db', 'C#').replace('Eb', 'D#').replace('Gb', 'F#').replace('Ab', 'G#').replace('Bb', 'A#');
  return r(a) === r(b);
}

function fmtOffset(ms) { return ms ? `${ms > 0 ? '+' : '−'}${Math.abs(ms / 1000).toFixed(2).replace('.', ',')} s` : '0 s'; }

function beatsFromBpm(song) {
  if (!song.bpm || !song.duration) return [];
  const p = 60 / song.bpm;
  const out = [];
  const t0 = song.downbeats?.[0] ?? 0;
  for (let t = t0 % p; t < song.duration; t += p) out.push(t);
  return out;
}

export { keyName, songKey };
