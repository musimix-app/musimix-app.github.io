// MusiMix — Looper : un appui pour commencer, un pour finir ; MusiMix coupe, cale et fait tourner.
// Couches qui s'ajoutent, réglables en direct, accompagnement intelligent, pédale MIDI ou clavier.

import { LoopEngine, DRUM_STYLES, BASS_STYLES, PAD_SOUNDS, KITS, measureLatency } from '../looper/engine.js';
import { listInputs, hasNativeInputs } from '../looper/capture.js';
import { Inputs } from '../native-audio.js';
import { esc, icon, toast, dialog, openMenu, confirmBox } from '../ui.js';
import { midi } from '../midi-input.js';
import { db } from '../db.js';
import { download } from '../songs.js';
import { explain } from '../audio-core.js';

const PREFS_KEY = 'mmx-looper-prefs', CTL_KEY = 'mmx-looper-ctl', INPUT_KEY = 'mmx-looper-input';
const ACTIONS = [
  ['main', 'Enregistrer / superposer / valider'],
  ['play', 'Lecture / arrêt'],
  ['undo', 'Annuler la dernière couche'],
  ['redo', 'Rétablir'],
  ['clear', 'Tout effacer'],
  ['mute1', 'Couper / remettre la couche 1'],
  ['mute2', 'Couper / remettre la couche 2'],
  ['mute3', 'Couper / remettre la couche 3'],
];
const DEFAULT_CTL = { main: [{ type: 'key', code: 'Space' }, { type: 'key', code: 'PageDown' }], play: [{ type: 'key', code: 'Enter' }], undo: [{ type: 'key', code: 'KeyZ', ctrl: true }, { type: 'key', code: 'PageUp' }], redo: [{ type: 'key', code: 'KeyY', ctrl: true }] };
const load = (k, d) => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) || '{}') }; } catch { return { ...d }; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } };
const KEY_NAMES = { Space: 'Espace', Enter: 'Entrée', PageDown: 'Page suivante', PageUp: 'Page précédente', ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓' };
const bindLabel = (b) => (b.type === 'key' ? `${b.ctrl ? 'Ctrl+' : ''}${KEY_NAMES[b.code] || b.code.replace(/^Key|^Digit/, '')}` : b.type === 'cc' ? `MIDI CC ${b.num}${b.ch ? ` (canal ${b.ch + 1})` : ''}` : b.type === 'note' ? `MIDI note ${b.num}` : b.type === 'pc' ? `MIDI programme ${b.num + 1}` : '?');
const fmtSec = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const FR_NOTES = { C: 'Do', D: 'Ré', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const keyFr = (k) => { if (!k) return ''; const m = /^([A-G])([#b]?)(m?)/.exec(k); if (!m) return k; return `${FR_NOTES[m[1]]}${m[2] === '#' ? '♯' : m[2] === 'b' ? '♭' : ''} ${m[3] ? 'mineur' : 'majeur'}`; };

export class LooperView {
  constructor(app) { this.app = app; this.eng = new LoopEngine(); }

  async open() {
    const e = this.eng;
    Object.assign(e.prefs, load(PREFS_KEY, {}));
    // le métronome devient le mode par défaut (réglages enregistrés avant la 4.80 : en « libre »)
    if (e.prefs.mode === 'fixed' || !e.prefs.v) { e.prefs.mode = 'metro'; e.prefs.v = 2; store(PREFS_KEY, e.prefs); }
    window.__mmxLooper = e; // pour le diagnostic
    this.ctl = load(CTL_KEY, DEFAULT_CTL);
    const el = document.createElement('section');
    el.className = 'view looper-view';
    el.innerHTML = `
      <header class="topbar lp-top">
        <a class="icon-btn" href="#/" aria-label="Accueil">${icon('back')}</a>
        <div class="lp-title"><b>Looper</b><button class="lp-sess" data-a="sessions"><span data-r="sname"></span>${icon('chev')}</button></div>
        <div class="spacer"></div>
        <span class="lp-saved" data-r="saved" hidden>${icon('check')} enregistré</span>
        <button class="icon-btn" data-a="export" aria-label="Exporter en WAV" title="Exporter (WAV)">${icon('download')}</button>
        <button class="icon-btn" data-a="settings" aria-label="Réglages du looper" title="Réglages, pédale et MIDI">${icon('settings')}</button>
      </header>
      <main class="lp">
        <section class="lp-stage">
          <div class="lp-ring" data-r="ring">
            <svg viewBox="0 0 200 200" aria-hidden="true">
              <circle class="lp-track" cx="100" cy="100" r="88"/>
              <circle class="lp-prog" data-r="prog" cx="100" cy="100" r="88" pathLength="1000"/>
              <g data-r="ticks"></g>
              <circle class="lp-head" data-r="head" cx="100" cy="12" r="5"/>
            </svg>
            <div class="lp-chords" data-r="chords"></div>
            <button class="lp-main" data-a="main"><span class="lp-main-i" data-r="mi"></span><b data-r="ml"></b><small data-r="ms"></small></button>
            <div class="lp-beats" data-r="beats"></div>
            <div class="lp-count" data-r="count" aria-live="assertive"></div>
          </div>
          <div class="lp-status" data-r="status"></div>
          <div class="lp-tr">
            <button class="lp-btn" data-a="play"><span data-r="pi"></span><small data-r="pl">Lecture</small></button>
            <button class="lp-btn" data-a="undo">${icon('undo')}<small>Annuler</small></button>
            <button class="lp-btn" data-a="redo">${icon('redo')}<small>Rétablir</small></button>
            <button class="lp-btn" data-a="metro">${icon('metro')}<small>Métronome</small></button>
            <button class="lp-btn danger" data-a="clear">${icon('trash')}<small>Tout effacer</small></button>
          </div>
          <div class="lp-card lp-input">
            <div class="lp-in-h"><b>Entrée</b><span class="lp-meter"><i data-r="meter"></i></span><button class="linklike" data-a="calib">Latence : <span data-r="lat"></span></button><button class="icon-btn small" data-a="rescan" title="Chercher à nouveau les entrées (après avoir branché ou changé le mode de la carte son)" aria-label="Chercher les entrées">${icon('sync')}</button></div>
            <div class="lp-chips" data-r="inputs"><span class="note">Recherche des entrées…</span></div>
            <label class="lp-sl lp-ig"><span>Volume micro</span><input type="range" min="-24" max="24" step="1" data-ig value="0"><output data-r="igv">normal</output></label>
          </div>
          <div class="lp-card lp-setup" data-r="setup"></div>
        </section>
        <section class="lp-mix">
          <div class="lp-mix-h"><h2>Pistes</h2><span class="note" data-r="sum"></span></div>
          <div class="lp-tracks" data-r="tracks"></div>
          <div class="lp-card lp-smart" data-r="smart"></div>
        </section>
      </main>`;
    this.el = el;
    this.app.mount(el);
    this.$ = (r) => el.querySelector(`[data-r="${r}"]`);
    el.addEventListener('click', (ev) => this.onClick(ev));
    el.addEventListener('input', (ev) => this.onInput(ev));
    el.addEventListener('change', (ev) => this.onChange(ev));
    this._key = (ev) => this.onKey(ev);
    window.addEventListener('keydown', this._key);
    e.addEventListener('change', () => this.render());
    e.addEventListener('error', (ev) => toast(ev.detail, 4500));
    e.addEventListener('saved', () => { const s = this.$('saved'); s.hidden = false; clearTimeout(this._sv); this._sv = setTimeout(() => { s.hidden = true; }, 1600); });
    e.addEventListener('latency', (ev) => { this.savePrefs(); this.renderInputs(); toast(`Retard du son mesuré et corrigé (${ev.detail.by > 0 ? '+' : ''}${ev.detail.by} ms) : il est retenu pour la suite`, 3500); });
    e.addEventListener('aligned', (ev) => {
      const { sec, sure } = ev.detail || {};
      if (sec) toast(`Couche recalée sur le temps (${sec > 0 ? '+' : '−'}${Math.round(Math.abs(sec) * 1000)} ms)`, 2500);
      else if (sure === false) toast('Couche gardée telle quelle : si elle est décalée, menu ⋯ de la couche → Caler', 4000);
    });
    e.addEventListener('analyzed', (ev) => {
      const a = ev.detail;
      const cy = e.first?.cycle && a.cycle;
      const nb = cy ? a.cycle.bars : a.bars;
      toast(`Boucle calée : ${nb} mesure${nb > 1 ? 's' : ''} à ${Math.round(e.bpm)} BPM${a.key ? ` · ${keyFr(a.key)}` : ''}${cy ? ` · tour ${a.cycle.index + 1} sur ${a.cycle.count} gardé` : ''}`, 4000);
    });
    await e.init();
    // reprend la dernière session si elle existe
    const list = (await db.get('looper-sessions', [])) || [];
    if (list[0] && Date.now() - list[0].updatedAt < 12 * 3600e3) await e.load(list[0].id);
    this.drawTicks();
    this.render();
    this.loadInputs();
    // les sons d'accompagnement les plus utilisés, chargés en avance (vrais enregistrements)
    setTimeout(() => e.loadBanks({ kind: 'bass' }).catch(() => {}), 1500);
    this.bindMidi();
    this.loop();
    // garde l'écran allumé
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* */ }
  }

  async close() {
    cancelAnimationFrame(this._raf);
    window.removeEventListener('keydown', this._key);
    this.unbindMidi();
    this.clock?.stop();
    try { this.wake?.release(); } catch { /* */ }
    await this.eng.dispose();
    this.el?.remove();
  }

  // ── entrées
  async loadInputs() {
    try { this.inputs = await listInputs(); } catch { this.inputs = []; }
    this.watchChannels();
    this.eng.btSeen = this.inputs.some((i) => i.bt);
    const saved = localStorage.getItem(INPUT_KEY);
    const native = hasNativeInputs();
    this.renderInputs();
    const pick = this.inputs.find((i) => i.id === saved) || (native ? this.inputs.find((i) => i.id === 'in2-3') || this.inputs[0] : null);
    // écouteurs Bluetooth : on retient l'entrée sans ouvrir le micro (il s'ouvrira à l'enregistrement)
    if (pick && saved && this.eng.releaseMic) { this.eng.input = pick; this.renderInputs(); return; }
    if (pick && (native || saved)) this.chooseInput(pick.id, true);
  }

  /** Appli + carte son : chaque pastille d'entrée s'allume quand elle reçoit du son (on voit où est branché le micro). */
  watchChannels() {
    if (!hasNativeInputs() || this._offCh) return;
    let last = 0;
    this._offCh = Inputs.onLevels((lv) => {
      const now = performance.now(); if (now - last < 80) return; last = now;
      this.el.querySelectorAll('.lp-chip[data-ch]').forEach((b) => {
        let p = 0; for (const c of b.dataset.ch.split(',')) p = Math.max(p, lv.peak[+c] || 0);
        const db = p > 0 ? 20 * Math.log10(p) : -90;
        b.style.setProperty('--lv', Math.max(0, Math.min(1, (db + 50) / 50)).toFixed(2));
        b.classList.toggle('hot', p >= 0.98);
      });
    });
  }

  async rescan() {
    toast('Recherche des entrées…', 1200);
    const keep = this.eng.input?.id;
    await this.eng.closeInput?.();
    try { this.inputs = await listInputs({ fresh: true }); } catch { this.inputs = []; }
    this.eng.btSeen = this.inputs.some((i) => i.bt);
    this.renderInputs();
    const n = this.inputs.filter((i) => !i.pair).length;
    toast(hasNativeInputs() ? `${n} entrée${n > 1 ? 's' : ''} trouvée${n > 1 ? 's' : ''}${n <= 2 ? ' : pour les 8 entrées de la R20, mets-la en Multitrack puis touche à nouveau ⟳' : ''}` : 'Entrées mises à jour', 4500);
    const pick = this.inputs.find((i) => i.id === keep);
    if (pick) this.chooseInput(pick.id, true);
  }

  renderInputs() {
    const box = this.$('inputs');
    if (!this.inputs?.length) { box.innerHTML = '<span class="note">Aucune entrée trouvée.</span>'; return; }
    const cur = this.eng.input?.id;
    const singles = this.inputs.filter((i) => !i.pair), pairs = this.inputs.filter((i) => i.pair);
    box.innerHTML = singles.map((i) => `<button class="lp-chip ${i.id === cur ? 'on' : ''}" data-in="${esc(i.id)}" ${i.channels ? `data-ch="${i.channels.join(',')}"` : ''} title="${esc(i.label)}"><b>${esc(i.short)}</b><span>${esc(i.label)}</span></button>`).join('')
      + (pairs.length ? `<span class="lp-chip-sep"></span>${pairs.map((i) => `<button class="lp-chip pair ${i.id === cur ? 'on' : ''}" data-in="${esc(i.id)}" title="${esc(i.label)} (stéréo)"><b>${esc(i.short)}</b></button>`).join('')}` : '')
      + (!hasNativeInputs() && !cur ? '<span class="note lp-in-hint">Touche une entrée pour autoriser le micro.</span>' : '');
    const ig = this.el.querySelector('[data-ig]');
    if (ig && document.activeElement !== ig) { const db = Math.round(20 * Math.log10(+this.eng.prefs.inputGain || 1)); ig.value = db; this.$('igv').textContent = db ? `${db > 0 ? '+' : ''}${db} dB` : 'normal'; }
    this.$('lat').textContent = `${this.eng.prefs.latencyMs > 0 ? '+' : ''}${this.eng.prefs.latencyMs} ms`;
  }

  async chooseInput(id, silent = false) {
    const inp = this.inputs.find((i) => i.id === id);
    if (!inp) return;
    try {
      await this.eng.setInput(inp);
      localStorage.setItem(INPUT_KEY, id);
      const note = this.eng.inputHandle?.note;
      if (note) toast(note, 7000);
      else if (!silent) toast(`Entrée : ${inp.label}`, 1500);
      // les noms réels des micros n'apparaissent qu'après l'autorisation
      if (!hasNativeInputs() && !this._relisted) { this._relisted = true; this.inputs = await listInputs(); }
      this.eng.btSeen = this.inputs.some((i) => i.bt) || !!this.eng.inputHandle?.bt || !!this.eng.inputHandle?.note;
      if (this.eng.releaseMic && !this.eng.recording) {
        this.eng.idleMic(1500);
        // navigateur Android + écouteurs Bluetooth : le micro met les écouteurs en mode « appel » (clic irrégulier,
        // son haché). L'appli Android enregistre sans ce mode : on la propose (une fois par session)
        const andWeb = /Android/i.test(navigator.userAgent) && !hasNativeInputs();
        let shown = false; try { shown = !!sessionStorage.getItem('mmx-bt-app'); } catch { /* */ }
        if (andWeb && !shown) {
          try { sessionStorage.setItem('mmx-bt-app', '1'); } catch { /* */ }
          const inApp = !!window.Capacitor?.isNativePlatform?.();
          if (inApp) setTimeout(() => dialog(`<div class="dlg"><h2>Écouteurs Bluetooth</h2><p>Cette version de l’appli n’a pas encore le module d’enregistrement direct : Android met tes écouteurs en mode « appel » dès que le micro s’ouvre (métronome irrégulier, son haché dans les écouteurs).</p><p><b>Mets l’appli à jour</b> : elle enregistrera alors le micro du téléphone sans ce mode.</p><div class="actions"><button class="btn ghost" data-close="">Plus tard</button><a class="btn primary" href="https://github.com/musimix-app/musimix-app.github.io/releases/download/android/MusiMix.apk" target="_blank" rel="noopener">Mettre à jour l’appli</a></div></div>`), 1600);
          else setTimeout(() => dialog(`<div class="dlg"><h2>Écouteurs Bluetooth</h2><p>Dans le navigateur, Android met tes écouteurs en mode « appel » dès que le micro s’ouvre : le métronome devient irrégulier et le son est haché dans les écouteurs. Tes prises, elles, restent propres.</p><p><b>L’appli MusiMix pour Android</b> enregistre avec le micro du téléphone sans ce mode : clic régulier et bon son dans les écouteurs.</p><div class="actions"><button class="btn ghost" data-close="">Plus tard</button><a class="btn primary" href="https://github.com/musimix-app/musimix-app.github.io/releases/download/android/MusiMix.apk" target="_blank" rel="noopener">Télécharger l’appli</a></div></div>`), 1600);
        } else if (!silent) setTimeout(() => toast('Écouteurs Bluetooth : le micro ne s’ouvre que pendant l’enregistrement, pour garder un bon son', 5000), 1600);
      }
    } catch (err) { console.warn('[looper] entrée', err); toast(/permission|NotAllowed/i.test(err?.name + err?.message) ? 'Le micro n’est pas autorisé : autorise-le dans les réglages du navigateur' : 'Entrée impossible à ouvrir : touche-la à nouveau', 5000); }
    this.renderInputs();
  }

  // ── rendu
  drawTicks() {
    const e = this.eng, g = this.$('ticks');
    const n = e.hasLoop ? e.bars * e.beatsPerBar : 16, bpb = e.hasLoop ? e.beatsPerBar : 4;
    let h = '';
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2, bar = i % bpb === 0;
      const r1 = bar ? 76 : 80, r2 = 84;
      h += `<line class="${bar ? 'bar' : ''}" x1="${100 + r1 * Math.cos(a)}" y1="${100 + r1 * Math.sin(a)}" x2="${100 + r2 * Math.cos(a)}" y2="${100 + r2 * Math.sin(a)}"/>`;
    }
    g.innerHTML = h;
    // accords autour de l'anneau
    const box = this.$('chords');
    if (!e.hasLoop || !e.chords.length) { box.innerHTML = ''; return; }
    box.innerHTML = e.chords.map((c, b) => {
      const a = ((b + 0.5) / e.bars) * Math.PI * 2 - Math.PI / 2;
      const label = c.filter(Boolean).join(' · ') || '–';
      return `<span style="left:${50 + 35.5 * Math.cos(a)}%;top:${50 + 35.5 * Math.sin(a)}%" data-bar="${b}">${esc(label)}</span>`;
    }).join('');
    this._ticksFor = `${e.bars}/${e.beatsPerBar}/${e.chords.map((c) => c.join(',')).join('|')}`;
  }

  render() {
    const e = this.eng, rec = e.recording;
    this.el.classList.toggle('is-rec', !!rec && rec.kind !== 'calib');
    this.el.classList.toggle('is-play', e.playing);
    this.el.classList.toggle('has-loop', e.hasLoop);
    this.$('sname').textContent = e.session.name;
    const key = `${e.bars}/${e.beatsPerBar}/${e.chords.map((c) => c.join(',')).join('|')}`;
    if (key !== this._ticksFor) this.drawTicks();
    // bouton principal
    let ic = 'rec', label = 'Enregistrer', sub = e.prefs.mode === 'metro' ? `décompte à ${e.prefs.fixedBpm} BPM${+e.prefs.fixedBars ? ` · ${e.prefs.fixedBars} mesures` : ''}` : 'appuie, joue, rappuie';
    if (e.state === 'analyzing') { ic = 'sparkle'; label = 'Calage…'; sub = 'tempo, mesures, accords'; }
    else if (e.state === 'opening') { ic = 'rec'; label = 'Micro…'; sub = e.btSeen ? 'les écouteurs se préparent' : 'ouverture'; }
    else if (e.state === 'countin') { ic = 'metro'; label = 'Décompte'; sub = 'appuie pour annuler'; }
    else if (rec?.kind === 'first' && e.countIn?.free && e.heardNow() < rec.from) { ic = 'close'; label = 'Prépare-toi'; sub = 'touche pour annuler'; }
    else if (rec?.kind === 'first') { ic = 'stop'; label = 'Terminer'; sub = 'rappuie quand tu as fini'; }
    else if (rec?.kind === 'fixed') { ic = 'rec'; label = 'Enregistre'; sub = 's’arrête au bout du tour'; }
    else if (rec?.kind === 'metro') { ic = 'stop'; label = 'Terminer'; sub = 'rappuie quand tu as fini : la fin se cale sur la mesure'; }
    else if (rec?.kind === 'layer') { ic = 'check'; label = 'Valider la couche'; sub = e.prefs.layerEnd === 'cycle' ? 's’arrête au bout du tour' : 'appuie à la fin'; }
    else if (e.hasLoop) { ic = 'layers'; label = 'Superposer'; sub = e.playing ? 'ajoute une couche' : 'relance et enregistre'; }
    this.$('mi').innerHTML = icon(ic);
    this.$('ml').textContent = label;
    this.$('ms').textContent = sub;
    this.el.querySelector('.lp-main').dataset.st = rec ? (rec.kind === 'layer' ? 'dub' : 'rec') : e.state;
    this.$('pi').innerHTML = icon(e.playing ? 'stop' : 'play');
    this.$('pl').textContent = e.playing ? 'Arrêt' : 'Lecture';
    this.el.querySelector('[data-a="play"]').disabled = !e.hasLoop;
    this.el.querySelector('[data-a="undo"]').disabled = !e.undoStack.length && !rec;
    this.el.querySelector('[data-a="redo"]').disabled = !e.redoStack.length;
    this.el.querySelector('[data-a="clear"]').disabled = !e.tracks.length;
    this.el.querySelector('[data-a="metro"]').classList.toggle('on', !!e.prefs.metro);
    this.el.querySelector('[data-a="export"]').disabled = !e.hasLoop;
    // état
    const st = this.$('status');
    st.innerHTML = e.hasLoop
      ? `<span><b>${e.bars}</b> mesure${e.bars > 1 ? 's' : ''}</span><span><b>${Math.round(e.bpm)}</b> BPM</span><span><b>${e.beatsPerBar}</b>/4</span>${e.key ? `<span><b>${esc(keyFr(e.key))}</b></span>` : ''}<span>${fmtSec(e.L)} le tour</span>`
      : `<span>${e.prefs.mode === 'metro' ? `Métronome à <b>${e.prefs.fixedBpm}</b> BPM · décompte ${e.prefs.countBars > 1 ? 'de 2 mesures' : 'd’une mesure'} · casque conseillé` : 'Mode libre : MusiMix trouve le début, le tempo et la fin'}</span>`;
    this.renderSetup();
    this.renderTracks();
    this.renderSmart();
  }

  renderSetup() {
    const e = this.eng, box = this.$('setup');
    if (!e.hasLoop) {
      const p = e.prefs;
      box.innerHTML = `
        <div class="lp-row"><b>Première boucle</b><span class="seg"><button data-mode="metro" class="${p.mode === 'metro' ? 'on' : ''}">Métronome</button><button data-mode="free" class="${p.mode === 'free' ? 'on' : ''}">Libre</button></span></div>
        ${p.mode === 'metro' ? `
        <div class="lp-tempo">
          <div class="lp-bpm"><button data-a="fbpm-" aria-label="Moins vite">−</button><label><input type="number" inputmode="numeric" min="40" max="240" step="1" value="${p.fixedBpm}" data-k="fbpm" aria-label="Tempo"><small>BPM</small></label><button data-a="fbpm+" aria-label="Plus vite">+</button></div>
          <button class="lp-tap" data-a="tap"><b>Tap</b><small data-r="tapinfo">tape 4 fois en rythme</small></button>
          <button class="lp-listen ${e.previewing ? 'on' : ''}" data-a="preview">${icon(e.previewing ? 'stop' : 'metro')}<small>${e.previewing ? 'Arrêter' : 'Écouter'}</small></button>
        </div>
        <div class="lp-row"><span>Longueur</span><span class="seg">${[[0, 'Auto'], [2, '2'], [4, '4'], [8, '8'], [16, '16']].map(([v, l]) => `<button data-fbars="${v}" class="${+p.fixedBars === v ? 'on' : ''}">${l}</button>`).join('')}</span></div>
        <div class="lp-row"><span>Décompte</span><span class="seg"><button data-cbars="1" class="${(+p.countBars || 1) === 1 ? 'on' : ''}">1 mesure</button><button data-cbars="2" class="${+p.countBars === 2 ? 'on' : ''}">2 mesures</button></span></div>
        <p class="note">${+p.fixedBars ? `Après le décompte (3, 2, 1, Go), tu joues ${p.fixedBars} mesures : la boucle se ferme toute seule.` : 'Après le décompte (3, 2, 1, Go), tu joues, puis tu rappuies quand tu as fini : MusiMix arrondit à la mesure.'} Mets ton casque pour que le clic ne s’enregistre pas.</p>`
        : '<p class="note">Sans métronome : appuie sur Enregistrer, joue ta suite d’accords (une ou deux fois), puis rappuie. MusiMix retire les silences, trouve ton tempo et ferme la boucle pile sur la mesure.</p>'}
        <div class="lp-row"><span>Mesure</span><span class="seg"><button data-bpb="4" class="${e.beatsPerBar === 4 ? 'on' : ''}">4 temps</button><button data-bpb="3" class="${e.beatsPerBar === 3 ? 'on' : ''}">3 temps</button></span></div>`;
      return;
    }
    if (!e.first) { box.innerHTML = `<div class="lp-row"><b>Tour</b><span class="note">${e.bars} mesures · ${Math.round(e.bpm)} BPM</span></div><p class="note">Le réglage fin du tour n’est possible que juste après la première boucle.</p>`; return; }
    box.innerHTML = `
      <div class="lp-row"><b>Réglage du tour</b><span class="note">si la boucle ne tombe pas juste</span></div>
      <div class="lp-row"><span>Mesures</span><span class="stepper"><button data-a="bars-">−</button><output>${e.bars}</output><button data-a="bars+">+</button></span></div>
      <div class="lp-row"><span>Tempo</span><span class="stepper"><button data-a="bpm-">−</button><output>${e.bpm.toFixed(1).replace('.', ',')}</output><button data-a="bpm+">+</button></span></div>
      <div class="lp-row"><span>Début</span><span class="stepper"><button data-a="shift-" aria-label="10 ms plus tôt">‹</button><output>${Math.round((e.first.start - (e.first.base ?? e.first.a.start)) * 1000)} ms</output><button data-a="shift+" aria-label="10 ms plus tard">›</button></span></div>
      <div class="lp-row"><span>Raccord<br><small class="note">fin du tour, à l’oreille</small></span><span class="stepper"><button data-a="len-" aria-label="Tour 10 ms plus court">‹</button><output>${(e.L).toFixed(2).replace('.', ',')} s</output><button data-a="len+" aria-label="Tour 10 ms plus long">›</button></span></div>
      <div class="lp-quick">
        <button class="btn small ghost" data-a="half">Tempo ÷ 2</button><button class="btn small ghost" data-a="double">Tempo × 2</button>${e.first?.cycle ? '<button class="btn small" data-a="whole">Garder toute la prise</button>' : ''}
        ${e.suggest?.twice && e.bars % 2 === 0 ? '<button class="btn small" data-a="once">Un seul tour (suite jouée deux fois)</button>' : ''}
      </div>`;
  }

  renderTracks() {
    const e = this.eng, box = this.$('tracks');
    const audio = e.tracks.filter((t) => t.kind === 'audio').length;
    this.$('sum').textContent = e.tracks.length ? `${audio} couche${audio > 1 ? 's' : ''}${e.tracks.length > audio ? ` + ${e.tracks.length - audio} accompagnement${e.tracks.length - audio > 1 ? 's' : ''}` : ''}` : '';
    if (!e.tracks.length) {
      box.innerHTML = `<div class="lp-empty">${icon('layers')}<b>Pas encore de piste</b><span>Ta première boucle fixe le tempo et la longueur. Les couches suivantes se calent dessus, même si tu appuies un peu tôt ou un peu tard.</span></div>`;
      this._trackSig = '';
      return;
    }
    const sig = e.tracks.map((t) => `${t.id}:${t.name}:${t.mult}:${t.style}:${t.sound}:${t.kit}:${t.ver || ''}:${t.hq ? 1 : 0}`).join('|');
    if (sig === this._trackSig) { this.syncTrackControls(); return; }
    this._trackSig = sig;
    const sel = (k, list, v) => `<select data-k="${k}" class="sel-sm">${list.map(([id, l]) => `<option value="${id}" ${id === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    let na = 0;
    // couches dans l'ordre (1, 2, 3…), puis l'accompagnement
    const shown = [...e.tracks.filter((t) => t.kind === 'audio'), ...e.tracks.filter((t) => t.kind !== 'audio')];
    box.innerHTML = shown.map((t) => `
      <article class="lp-tk k-${t.kind}" data-t="${t.id}" style="--tc:${t.color}">
        <div class="lp-tk-h">
          <span class="lp-tk-ic">${t.kind === 'audio' ? `<b>${++na}</b>` : icon(t.kind === 'drums' ? 'drum' : t.kind === 'bass' ? 'bass' : 'pad')}</span>
          <button class="lp-tk-name" data-a="rename"><b>${esc(t.name)}</b><small>${t.kind === 'audio' ? `${esc(t.input || 'entrée')}${t.mult > 1 ? ` · ${t.mult} tours` : ''}${t.hq ? ' · 24 bits' : ''}` : t.kind === 'drums' ? 'suit le tempo et la mesure' : 'suit les accords repérés'}</small></button>
          <button class="lp-ms" data-a="mute" aria-label="Couper">M</button>
          <button class="lp-ms s" data-a="solo" aria-label="Solo">S</button>
          <button class="icon-btn" data-a="tmenu" aria-label="Plus">${icon('more')}</button>
        </div>
        ${t.kind === 'audio' ? `<div class="lp-wave"><canvas data-w="${t.id}"></canvas><i class="lp-ph"></i></div>` : `<div class="lp-tk-opts">${t.kind === 'drums' ? sel('style', DRUM_STYLES, t.style) + sel('kit', KITS, t.kit || 'drums') : t.kind === 'bass' ? sel('style', BASS_STYLES, t.style) : sel('sound', PAD_SOUNDS, t.sound)}</div>`}
        <div class="lp-tk-c">
          <label class="lp-sl"><span>Vol.</span><input type="range" min="0" max="${t.kind === 'audio' ? 2 : 1.2}" step="0.01" value="${t.gain}" data-k="gain"><output>${Math.round(t.gain * 100)}</output></label>
          <label class="lp-sl pan"><span>Pan</span><input type="range" min="-1" max="1" step="0.05" value="${t.pan}" data-k="pan"><output>${panLabel(t.pan)}</output></label>
        </div>
      </article>`).join('');
    for (const t of e.tracks) if (t.kind === 'audio') this.drawWave(t);
    this.syncTrackControls();
  }

  syncTrackControls() {
    const anySolo = this.eng.tracks.some((t) => t.solo);
    for (const t of this.eng.tracks) {
      const c = this.el.querySelector(`[data-t="${t.id}"]`); if (!c) continue;
      c.querySelector('[data-a="mute"]').classList.toggle('on', !!t.mute);
      c.querySelector('[data-a="solo"]').classList.toggle('on', !!t.solo);
      c.classList.toggle('silent', !!t.mute || (anySolo && !t.solo));
    }
  }

  drawWave(t) {
    const cv = this.el.querySelector(`canvas[data-w="${t.id}"]`);
    if (!cv) return;
    const w = cv.clientWidth || 300, h = cv.clientHeight || 40, dpr = devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    g.fillStyle = t.color;
    const n = t.peaks.length, bw = w / n;
    for (let i = 0; i < n; i++) { const v = Math.max(0.03, t.peaks[i]) * (h / 2 - 2); g.globalAlpha = 0.85; g.fillRect(i * bw + 0.5, h / 2 - v, Math.max(1, bw - 1), v * 2); }
    // séparations des tours
    if (t.mult > 1) { g.globalAlpha = 0.35; g.fillStyle = getComputedStyle(this.el).getPropertyValue('--ink-3') || '#888'; for (let k = 1; k < t.mult; k++) g.fillRect((k / t.mult) * w, 0, 1, h); }
  }

  renderSmart() {
    const e = this.eng, box = this.$('smart');
    const has = (k) => e.tracks.some((t) => t.kind === k);
    const chordsTxt = e.chords.length ? e.chords.map((c) => c.filter(Boolean).join(' ') || '–').join('  |  ') : '';
    box.innerHTML = `
      <div class="lp-smart-h">${icon('sparkle')}<div><b>Accompagnement intelligent</b><small>${e.hasLoop ? (chordsTxt ? 'd’après les accords de ta boucle' : 'je n’ai pas reconnu d’accords nets : batterie seulement') : 'disponible après ta première boucle'}</small></div></div>
      ${e.hasLoop && chordsTxt ? `<div class="lp-chordline"><span>${esc(chordsTxt)}</span>${e.key ? `<em>${esc(keyFr(e.key))}</em>` : ''}</div>` : ''}
      <div class="lp-smart-b">
        <button class="lp-add" data-add="drums" ${!e.hasLoop || has('drums') ? 'disabled' : ''}>${icon('drum')}<span><b>Batterie</b><small>${e.suggest?.drums ? esc((DRUM_STYLES.find((d) => d[0] === e.suggest.drums) || [])[1] || '') : 'style au choix'}</small></span>${has('drums') ? icon('check') : icon('plus')}</button>
        <button class="lp-add" data-add="bass" ${!e.hasLoop || !chordsTxt || has('bass') ? 'disabled' : ''}>${icon('bass')}<span><b>Basse</b><small>suit les accords</small></span>${has('bass') ? icon('check') : icon('plus')}</button>
        <button class="lp-add" data-add="pad" ${!e.hasLoop || !chordsTxt || has('pad') ? 'disabled' : ''}>${icon('pad')}<span><b>Nappe</b><small>cordes, chœur, orgue…</small></span>${has('pad') ? icon('check') : icon('plus')}</button>
      </div>`;
  }

  // ── animation : anneau, temps, tête de lecture, vumètre
  loop() {
    const e = this.eng;
    const prog = this.$('prog'), head = this.$('head'), meter = this.$('meter');
    let lastBeat = -1;
    const f = () => {
      this._raf = requestAnimationFrame(f);
      meter.style.transform = `scaleX(${Math.min(1, Math.sqrt(e.level) * 1.2)})`;
      meter.classList.toggle('hot', e.level > 0.9);
      if (!e.ctx) return;
      const cnt = this.$('count');
      const ci = e.countIn;
      if (ci) {
        const now = e.heardNow(), left = Math.ceil((ci.origin - now) / ci.period - 1e-3);
        let txt = '';
        if (now < ci.t0) txt = '';
        else if (left > 0) txt = String(left);
        else if (now - ci.origin < 0.7) txt = 'Go';
        if (cnt.textContent !== txt) { cnt.textContent = txt; cnt.className = 'lp-count' + (txt ? ' on' : '') + (txt === 'Go' ? ' go' : ''); if (txt) { void cnt.offsetWidth; cnt.classList.add('pop'); } }
      } else if (cnt.textContent) { cnt.textContent = ''; cnt.className = 'lp-count'; }
      let frac = 0, beat = -1;
      if (e.recording?.kind === 'metro' && e.heardNow() >= e.recording.from) {
        const d = e.heardNow() - e.recording.from, bd = e.barDur;
        frac = (d % bd) / bd;
        beat = Math.floor(d / e.period);
        this.$('ms').textContent = `mesure ${Math.floor(d / bd) + 1} · rappuie quand tu as fini`;
      } else if (e.recording?.kind === 'first') {
        // jeu libre : la durée n'est pas connue → pas de tour qui tourne (ça laissait croire à une mesure imposée),
        // juste le temps écoulé et l'anneau qui « respire »
        const d = e.heardNow() - e.recording.from;
        frac = 0;
        this.$('ms').textContent = d < 0 ? 'joue au « Go »' : `${fmtSec(d)} · rappuie quand tu as fini`;
        if (d >= 0 && d < 0.1) this.render?.();
      } else if (e.hasLoop && e.playing) {
        const p = e.position();
        frac = p.frac; beat = p.bar * e.beatsPerBar + p.beat;
        for (const t of e.tracks) {
          if (t.kind !== 'audio') continue;
          const ph = this.el.querySelector(`[data-t="${t.id}"] .lp-ph`);
          if (ph) ph.style.left = `${(mod1((e.heardNow() - e.origin) / (t.mult * e.L))) * 100}%`;
        }
      }
      const free = e.recording?.kind === 'first';
      this.$('ring').classList.toggle('lp-free', free);
      prog.style.strokeDashoffset = String(1000 - frac * 1000);
      const a = frac * Math.PI * 2 - Math.PI / 2;
      head.setAttribute('cx', 100 + 88 * Math.cos(a)); head.setAttribute('cy', 100 + 88 * Math.sin(a));
      if (beat !== lastBeat) {
        lastBeat = beat;
        if (beat >= 0) {
          const ring = this.$('ring'); ring.classList.remove('pulse', 'pulse-bar'); void ring.offsetWidth; ring.classList.add(beat % e.beatsPerBar === 0 ? 'pulse-bar' : 'pulse');
          const bar = Math.floor(beat / e.beatsPerBar);
          this.$('chords').querySelectorAll('span').forEach((s) => s.classList.toggle('on', +s.dataset.bar === bar));
          this.$('beats').innerHTML = Array.from({ length: e.beatsPerBar }, (_, i) => `<i class="${i === beat % e.beatsPerBar ? 'on' : ''}"></i>`).join('');
        } else this.$('beats').innerHTML = '';
      }
    };
    f();
  }

  // ── actions
  async act(a, t) {
    const e = this.eng;
    await e.init(); e.resume();
    switch (a) {
      case 'main':
        if (!e.inputHandle && !e.recording && e.state !== 'analyzing') {
          const first = this.inputs?.find((i) => i.id === localStorage.getItem(INPUT_KEY)) || this.inputs?.[0];
          if (first) await this.chooseInput(first.id, true);
          if (!e.inputHandle) { toast('Choisis l’entrée sur laquelle tu joues'); return; }
        }
        await e.main(); break;
      case 'play': e.toggle(); break;
      case 'undo': e.undo(); break;
      case 'redo': e.redo(); break;
      case 'metro': e.prefs.metro = !e.prefs.metro; this.savePrefs(); this.render(); break;
      case 'clear':
        if (await confirmBox('Tout effacer ?', 'Toutes les couches de cette session seront retirées. Tu peux encore annuler juste après.', { ok: 'Tout effacer', danger: true })) e.clearAll();
        break;
      case 'mute1': case 'mute2': case 'mute3': {
        const tr = e.tracks.filter((x) => x.kind === 'audio')[+a.slice(4) - 1];
        if (tr) { e.setProp(tr, 'mute', !tr.mute); this.syncTrackControls(); }
        break;
      }
      case 'bars-': case 'bars+': await e.adjustFirst({ bars: e.bars + (a === 'bars+' ? 1 : -1) }); break;
      case 'bpm-': case 'bpm+': await e.adjustFirst({ bpm: e.bpm + (a === 'bpm+' ? 0.5 : -0.5) }); break;
      case 'shift-': case 'shift+': await e.adjustFirst({ shift: a === 'shift+' ? 0.01 : -0.01 }); break;
      case 'len-': case 'len+': { const nl = e.L + (a === 'len+' ? 0.01 : -0.01); if (nl > 0.3) await e.adjustFirst({ bpm: (60 * e.bars * e.beatsPerBar) / nl }); break; }
      case 'half': await e.adjustFirst({ bpm: e.bpm / 2, bars: Math.max(1, Math.round(e.bars / 2)) }); break;
      case 'double': await e.adjustFirst({ bpm: e.bpm * 2, bars: e.bars * 2 }); break;
      case 'whole': await e.keepWhole(); this.render(); toast('Toute la prise est gardée', 2000); break;
      case 'once': await e.adjustFirst({ bars: e.bars / 2 }); e.suggest.twice = false; this.render(); break;
      case 'fbpm-': case 'fbpm+': this.setBpm(e.prefs.fixedBpm + (a === 'fbpm+' ? 1 : -1)); break;
      case 'tap': this.tap(); break;
      case 'preview': await e.preview(!e.previewing); break;
      case 'settings': this.settingsDialog(); break;
      case 'sessions': this.sessionsDialog(); break;
      case 'export': this.exportDialog(); break;
      case 'calib': this.calibDialog(); break;
      case 'rescan': this.rescan(); break;
      case 'mute': e.setProp(t, 'mute', !t.mute, true); this.syncTrackControls(); break;
      case 'solo': e.setProp(t, 'solo', !t.solo, true); this.syncTrackControls(); break;
      case 'rename': {
        const v = prompt('Nom de la piste', t.name);
        if (v && v.trim()) { t.name = v.trim().slice(0, 40); this._trackSig = ''; e.changed(); }
        break;
      }
      default: break;
    }
  }

  onClick(ev) {
    const e = this.eng;
    const inB = ev.target.closest('[data-in]'); if (inB) { this.chooseInput(inB.dataset.in); return; }
    const md = ev.target.closest('[data-mode]'); if (md) { if (md.dataset.mode !== 'metro' && e.previewing) e.preview(false); e.prefs.mode = md.dataset.mode; this.savePrefs(); this.render(); return; }
    const bp = ev.target.closest('[data-bpb]'); if (bp) { e.beatsPerBar = +bp.dataset.bpb; this.render(); return; }
    const fb = ev.target.closest('[data-fbars]'); if (fb) { e.prefs.fixedBars = +fb.dataset.fbars; this.savePrefs(); this.render(); return; }
    const cb = ev.target.closest('[data-cbars]'); if (cb) { e.prefs.countBars = +cb.dataset.cbars; this.savePrefs(); this.render(); return; }
    const add = ev.target.closest('[data-add]');
    if (add) {
      if (add.classList.contains('busy')) return;
      add.classList.add('busy'); add.querySelector('small').textContent = 'Chargement des sons…';
      e.addSmart(add.dataset.add).catch((err) => toast('Sons indisponibles : ' + explain(err), 5000)).finally(() => this.render());
      return;
    }
    const b = ev.target.closest('[data-a]'); if (!b) return;
    const tEl = b.closest('[data-t]');
    const t = tEl ? e.tracks.find((x) => x.id === tEl.dataset.t) : null;
    if (b.dataset.a === 'tmenu' && t) {
      openMenu(b, [
        { icon: 'edit', label: 'Renommer', action: () => this.act('rename', t) },
        ...(t.kind === 'audio' && !t.first ? [{ icon: 'metro', label: 'Caler sur le temps', action: () => this.alignDialog(t) }] : []),
        ...(t.kind === 'audio' ? [{ icon: 'grid', label: t.orig ? 'Remettre en rythme (réglage)' : 'Remettre en rythme', action: () => this.quantizeDialog(t) }] : []),
        ...(t.kind === 'audio' ? [{ icon: 'download', label: 'Exporter cette couche (WAV)', action: async () => { const { encodeWav } = await import('../wav.js'); download(encodeWav([t.data], e.ctx.sampleRate, 24), `${t.name}.wav`); } }] : []),
        '-',
        { icon: 'trash', label: 'Supprimer', danger: true, action: () => e.removeTrack(t) },
      ]);
      return;
    }
    this.act(b.dataset.a, t);
  }

  onInput(ev) {
    if (ev.target.matches('[data-ig]')) {
      const db = +ev.target.value;
      this.eng.prefs.inputGain = 10 ** (db / 20);
      this.$('igv').textContent = db ? `${db > 0 ? '+' : ''}${db} dB` : 'normal';
      this.savePrefs();
      return;
    }
    const k = ev.target.dataset.k; if (!k || (k !== 'gain' && k !== 'pan')) return;
    const t = this.eng.tracks.find((x) => x.id === ev.target.closest('[data-t]')?.dataset.t); if (!t) return;
    const v = +ev.target.value;
    this.eng.setProp(t, k, v);
    ev.target.nextElementSibling.textContent = k === 'gain' ? Math.round(v * 100) : panLabel(v);
  }

  onChange(ev) {
    const e = this.eng;
    const p = ev.target.dataset.p;
    if (p) { e.prefs[p] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value; this.savePrefs(); this.render(); return; }
    const k = ev.target.dataset.k;
    if (k === 'fbpm') { const v = +ev.target.value; if (v >= 30) this.setBpm(v); return; }
    if (k && (k === 'style' || k === 'sound' || k === 'kit')) {
      const t = e.tracks.find((x) => x.id === ev.target.closest('[data-t]')?.dataset.t);
      if (!t) return;
      if (k === 'style') e.setProp(t, k, ev.target.value, true);
      else { ev.target.disabled = true; e.setSound(t, k, ev.target.value).finally(() => { ev.target.disabled = false; }); }
    }
  }

  savePrefs() { store(PREFS_KEY, this.eng.prefs); }

  setBpm(v) {
    const e = this.eng;
    e.prefs.fixedBpm = Math.max(40, Math.min(240, Math.round(v)));
    this.savePrefs();
    if (e.previewing) e.metroTicker(e.ctx.currentTime + 0.05);
    this.render();
  }

  /** Tempo au tap : moyenne des derniers intervalles (on recommence après 2 s sans taper). */
  tap() {
    const e = this.eng, now = performance.now();
    if (!this.taps || now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(now);
    if (this.taps.length > 9) this.taps.shift();
    // un petit clic pour sentir le tap
    try { e.click(e.ctx.currentTime + 0.005, this.taps.length === 1); } catch { /* */ }
    const info = this.$('tapinfo');
    if (this.taps.length < 2) { if (info) info.textContent = 'encore…'; return; }
    const iv = []; for (let i = 1; i < this.taps.length; i++) iv.push(this.taps[i] - this.taps[i - 1]);
    // écarte un tap raté (intervalle très différent de la médiane)
    const med = [...iv].sort((x, y) => x - y)[iv.length >> 1];
    const ok = iv.filter((x) => Math.abs(x - med) < med * 0.25);
    const bpm = 60000 / (ok.reduce((a, b) => a + b, 0) / ok.length);
    this.setBpm(bpm);
    const inf = this.$('tapinfo'); if (inf) inf.textContent = `${this.taps.length} taps · ${Math.round(bpm)} BPM`;
  }

  // ── commandes : clavier, pédale MIDI, vraie pédale de loop
  match(bind) {
    for (const [a] of ACTIONS) for (const b of this.ctl[a] || []) if (bind(b)) return a;
    return null;
  }

  onKey(ev) {
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) {
      if (this._learn && !/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) { ev.preventDefault(); this._learn({ type: 'key', code: ev.code, ctrl: ev.ctrlKey || ev.metaKey }); }
      return;
    }
    const a = this.match((b) => b.type === 'key' && b.code === ev.code && !!b.ctrl === (ev.ctrlKey || ev.metaKey));
    if (a) { ev.preventDefault(); if (!ev.repeat) this.act(a); }
  }

  async bindMidi() {
    try { await midi.enable({ retries: 1 }); } catch { return; }
    this._prevRaw = midi.raw;
    midi.raw = 'only';
    this._midi = (ev) => {
      const { st, d1, d2 } = ev.detail;
      const cmd = st & 0xf0, ch = st & 0x0f;
      // vraie pédale de loop / séquenceur : départ et arrêt
      if (st === 0xfa || st === 0xfb) { if (this.eng.prefs.followStart !== false && this.eng.hasLoop && !this.eng.playing) this.eng.play(); return; }
      if (st === 0xfc) { if (this.eng.prefs.followStart !== false && this.eng.playing) this.eng.stop(); return; }
      if (st >= 0xf8) return;
      let b = null;
      if (cmd === 0xb0 && d2 >= 64) b = { type: 'cc', num: d1, ch };
      else if (cmd === 0x90 && d2 > 0) b = { type: 'note', num: d1, ch };
      else if (cmd === 0xc0) b = { type: 'pc', num: d1, ch };
      if (!b) return;
      if (this._learn) { this._learn(b); return; }
      // pédale à « appui maintenu » : on ne réagit qu'à l'enfoncement (CC ≥ 64), une fois
      const a = this.match((x) => x.type === b.type && x.num === b.num && (x.ch == null || x.ch === b.ch));
      if (a) this.act(a);
    };
    midi.addEventListener('raw', this._midi);
    this.setupClock();
  }

  unbindMidi() { if (this._midi) midi.removeEventListener('raw', this._midi); midi.raw = this._prevRaw || false; }

  /** Horloge MIDI envoyée à une pédale de loop externe (Boss RC…), calée sur ce que tu entends. */
  setupClock() {
    const e = this.eng;
    this.clock?.stop();
    const id = e.prefs.clockOut;
    const out = id && midi.access ? [...midi.access.outputs.values()].find((o) => o.id === id) : null;
    if (!out) { e.midiClock = null; return; }
    const perfOf = (t) => { const ts = e.ctx.getOutputTimestamp?.(); return ts && ts.performanceTime > 0 ? ts.performanceTime + (t - ts.contextTime) * 1000 : performance.now() + (t - e.ctx.currentTime) * 1000; };
    let timer = null, next = 0, origin = 0;
    const clock = {
      start(o) {
        clearInterval(timer); origin = o; next = 0;
        try { out.send([0xfa], perfOf(o)); } catch { /* */ }
        timer = setInterval(() => {
          const tick = (60 / e.bpm) / 24, horizon = e.ctx.currentTime + 0.1;
          while (origin + next * tick < horizon) { const t = origin + next * tick; if (t > e.ctx.currentTime - 0.01) { try { out.send([0xf8], perfOf(t)); } catch { /* */ } } next++; }
        }, 20);
      },
      stop() { clearInterval(timer); timer = null; try { out.send([0xfc]); } catch { /* */ } },
    };
    e.midiClock = clock;
    this.clock = clock;
    if (e.playing) clock.start(e.origin);
  }

  // ── fenêtres
  settingsDialog() {
    const e = this.eng, p = e.prefs;
    const outs = midi.access ? [...midi.access.outputs.values()] : [];
    const ins = midi.access ? [...midi.access.inputs.values()].map((i) => i.name).filter(Boolean) : [];
    const d = dialog(`<div class="dlg lp-set">
      <h2>Réglages du looper</h2>
      <h4 class="opt-h">Couches</h4>
      <div class="opt-row"><span>Départ d’une couche</span><select data-p="layerStart" class="sel-sm"><option value="now" ${p.layerStart === 'now' ? 'selected' : ''}>Tout de suite</option><option value="bar" ${p.layerStart === 'bar' ? 'selected' : ''}>À la mesure suivante</option><option value="cycle" ${p.layerStart === 'cycle' ? 'selected' : ''}>Au début du tour</option></select></div>
      <div class="opt-row"><span>Fin d’une couche</span><select data-p="layerEnd" class="sel-sm"><option value="press" ${p.layerEnd === 'press' ? 'selected' : ''}>À mon appui</option><option value="cycle" ${p.layerEnd === 'cycle' ? 'selected' : ''}>Après un tour</option></select></div>
      <div class="opt-row"><span>Micro ouvert seulement pendant l’enregistrement<br><small class="note">avec des écouteurs Bluetooth, garde un son clair à l’écoute</small></span><select data-p="micRelease" class="sel-sm"><option value="auto" ${(p.micRelease || 'auto') === 'auto' ? 'selected' : ''}>Automatique</option><option value="on" ${p.micRelease === 'on' ? 'selected' : ''}>Toujours</option><option value="off" ${p.micRelease === 'off' ? 'selected' : ''}>Jamais</option></select></div>
      <div class="opt-row"><span>Couper les graves parasites (sous 70 Hz)<br><small class="note">enlève les « pops » du micro et les chocs qui saturent ; à couper pour une basse</small></span><label class="switch"><input type="checkbox" data-p="lowCut" ${p.lowCut !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>« 3, 2, 1, Go » en jeu libre<br><small class="note">compte à rebours avant la première boucle (sans tempo imposé)</small></span><label class="switch"><input type="checkbox" data-p="freeCount" ${p.freeCount !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Caler les couches sur le temps<br><small class="note">corrige tout seul le retard des écouteurs, de la carte son…</small></span><label class="switch"><input type="checkbox" data-p="autoAlign" ${p.autoAlign !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Suite jouée plusieurs fois au départ<br><small class="note">garder un tour joué « en route » : le raccord s’entend moins</small></span><label class="switch"><input type="checkbox" data-p="keepLater" ${p.keepLater !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Marquer le 1er temps de chaque mesure<br><small class="note">clic plus aigu sur le 1er temps ; sinon tous les temps sonnent pareil</small></span><label class="switch"><input type="checkbox" data-p="metroAccent" ${p.metroAccent !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Métronome pendant l’enregistrement<br><small class="note">tant qu’il n’y a pas de batterie</small></span><label class="switch"><input type="checkbox" data-p="metroRec" ${p.metroRec ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Relances de batterie<br><small class="note">à la dernière mesure du tour</small></span><label class="switch"><input type="checkbox" data-p="fills" ${p.fills ? 'checked' : ''}><i></i></label></div>
      <h4 class="opt-h">Pédale, contrôleur MIDI, clavier</h4>
      <p class="note">${ins.length ? `Appareils MIDI vus : ${esc(ins.join(', '))}.` : 'Branche une pédale MIDI (USB ou Bluetooth, ex. M-VAVE Chocolate), un contrôleur ou un tourne-page Bluetooth.'} Touche « Apprendre », puis appuie sur la pédale ou la touche.</p>
      <div class="lp-ctl">${ACTIONS.map(([a, l]) => `<div class="lp-ctl-r" data-ctl="${a}"><span>${esc(l)}</span><span class="lp-ctl-b">${(this.ctl[a] || []).map((b, i) => `<button class="lp-bind" data-unbind="${i}" title="Retirer">${esc(bindLabel(b))} ×</button>`).join('') || '<em class="note">—</em>'}</span><button class="btn small ghost" data-learn>Apprendre</button></div>`).join('')}</div>
      <div class="opt-row"><span>Suivre Start / Stop d’une pédale de loop<br><small class="note">Boss RC, séquenceur… (messages MIDI Start / Stop)</small></span><label class="switch"><input type="checkbox" data-p="followStart" ${p.followStart !== false ? 'checked' : ''}><i></i></label></div>
      <div class="opt-row"><span>Envoyer l’horloge MIDI à<br><small class="note">ta pédale de loop suit le tempo de MusiMix</small></span><select data-p="clockOut" class="sel-sm"><option value="">Non</option>${outs.map((o) => `<option value="${esc(o.id)}" ${p.clockOut === o.id ? 'selected' : ''}>${esc(o.name || 'Sortie MIDI')}</option>`).join('')}</select></div>
      <div class="actions"><button class="btn ghost" data-reset>Commandes par défaut</button><button class="btn primary" data-close>Fermer</button></div>
    </div>`, { cls: 'lp-dlg' });
    const redraw = () => { d.close(); this.settingsDialog(); };
    d.el.addEventListener('change', (ev) => {
      const k = ev.target.dataset.p; if (!k) return;
      p[k] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value;
      this.savePrefs();
      if (k === 'clockOut') this.setupClock();
    });
    d.el.addEventListener('click', (ev) => {
      const row = ev.target.closest('[data-ctl]');
      if (ev.target.closest('[data-reset]')) { this.ctl = { ...DEFAULT_CTL }; store(CTL_KEY, this.ctl); redraw(); return; }
      if (!row) return;
      const a = row.dataset.ctl;
      const ub = ev.target.closest('[data-unbind]');
      if (ub) { this.ctl[a] = (this.ctl[a] || []).filter((_, i) => i !== +ub.dataset.unbind); store(CTL_KEY, this.ctl); redraw(); return; }
      if (ev.target.closest('[data-learn]')) {
        const btn = ev.target.closest('[data-learn]');
        btn.textContent = 'Appuie…'; btn.classList.add('on');
        this._learn = (b) => {
          this._learn = null;
          // une commande ne sert qu'à une action
          for (const k of Object.keys(this.ctl)) this.ctl[k] = (this.ctl[k] || []).filter((x) => !(x.type === b.type && (b.type === 'key' ? x.code === b.code && !!x.ctrl === !!b.ctrl : x.num === b.num)));
          (this.ctl[a] ||= []).push(b);
          store(CTL_KEY, this.ctl);
          toast(`${bindLabel(b)} → ${ACTIONS.find((x) => x[0] === a)[1]}`, 2200);
          redraw();
        };
      }
    });
    d.done.then(() => { this._learn = null; });
  }

  /** Remettre en rythme : chaque attaque rapprochée du temps le plus proche, sans toucher au son. */
  quantizeDialog(t) {
    const e = this.eng;
    const st = { grid: t.qGrid || 8, force: t.qForce ?? 70 };
    const d = dialog(`<div class="dlg lp-cal">
      <h2>Remettre en rythme</h2>
      <p class="note">Chaque attaque (« toum », coup de médiator, syllabe…) est rapprochée du temps le plus proche. Le son lui-même n’est pas modifié.</p>
      <div class="opt-row"><span>Grille</span><span class="seg"><button data-g="4">Noires</button><button data-g="8">Croches</button><button data-g="16">Doubles</button></span></div>
      <label class="lp-sl"><span>Force</span><input type="range" min="0" max="100" step="5" data-f value="${st.force}"><output data-r="fv">${st.force} %</output></label>
      <p class="note" data-r="qi"></p>
      <div class="actions"><button class="btn ghost" data-orig ${t.orig ? '' : 'disabled'}>Son d’origine</button><button class="btn primary" data-apply>${icon('check')} Appliquer</button><button class="btn ghost" data-close>Fermer</button></div>
    </div>`, { cls: 'lp-dlg' });
    const el = d.el;
    const paint = () => el.querySelectorAll('[data-g]').forEach((b) => b.classList.toggle('on', +b.dataset.g === st.grid));
    paint();
    if (!e.playing && e.hasLoop) e.play();
    el.addEventListener('input', (ev) => { if (ev.target.matches('[data-f]')) { st.force = +ev.target.value; el.querySelector('[data-r="fv"]').textContent = `${st.force} %`; } });
    el.addEventListener('click', (ev) => {
      const g = ev.target.closest('[data-g]'); if (g) { st.grid = +g.dataset.g; paint(); return; }
      if (ev.target.closest('[data-apply]')) {
        const r = e.quantizeTrack(t, { grid: st.grid, force: st.force / 100 });
        el.querySelector('[data-r="qi"]').textContent = r ? `${r.moved} attaque${r.moved > 1 ? 's' : ''} recalée${r.moved > 1 ? 's' : ''} sur ${r.total} (écart moyen avant : ${r.before} ms, après : ${r.after} ms)` : 'Pas assez d’attaques nettes pour recaler.';
        el.querySelector('[data-orig]').disabled = !t.orig;
        return;
      }
      if (ev.target.closest('[data-orig]')) { e.unquantizeTrack(t); el.querySelector('[data-r="qi"]').textContent = 'Son d’origine remis.'; el.querySelector('[data-orig]').disabled = true; }
    });
  }

  /** Décaler une couche à la main (ou la recaler toute seule). */
  alignDialog(t) {
    const e = this.eng;
    const d = dialog(`<div class="dlg lp-cal">
      <h2>Caler « ${esc(t.name)} »</h2>
      <p class="note">Écoute en boucle et déplace la couche jusqu’à ce qu’elle tombe pile avec le reste.</p>
      <div class="opt-row"><span>Décalage</span><output data-r="sv"></output></div>
      <div class="lp-quick"><button class="btn small ghost" data-s="-0.05">−50 ms</button><button class="btn small ghost" data-s="-0.01">−10 ms</button><button class="btn small ghost" data-s="0.01">+10 ms</button><button class="btn small ghost" data-s="0.05">+50 ms</button></div>
      <p class="note">− : plus tôt (la couche traînait) · + : plus tard.</p>
      <div class="actions"><button class="btn" data-auto>${icon('sparkle')} Automatique</button><button class="btn ghost" data-zero>Comme enregistrée</button><button class="btn primary" data-close>OK</button></div>
    </div>`, { cls: 'lp-dlg' });
    const out = d.el.querySelector('[data-r="sv"]');
    const show = () => { const ms = Math.round((t.shift || 0) * 1000); out.textContent = ms ? `${ms > 0 ? '+' : '−'}${Math.abs(ms)} ms` : '0 ms'; };
    show();
    if (!e.playing && e.hasLoop) e.play();
    d.el.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-s]'); if (b) { e.shiftTrack(t, +b.dataset.s); show(); return; }
      if (ev.target.closest('[data-zero]')) { e.shiftTrack(t, -(t.shift || 0)); show(); return; }
      if (ev.target.closest('[data-auto]')) {
        // repart de la prise d'origine, puis cherche
        e.shiftTrack(t, -(t.shift || 0));
        const sec = e.autoAlign(t, { apply: false });
        if (sec) { e.shiftTrack(t, sec); toast('Couche recalée', 1500); } else toast(e.lastAlign?.sure === false ? 'Pas sûr de moi ici : règle à l’oreille avec les boutons' : 'Elle semble déjà calée', 3000);
        show(); return;
      }
    });
  }

  async calibDialog() {
    const e = this.eng;
    const d = dialog(`<div class="dlg lp-cal">
      <h2>Latence</h2>
      <p class="note">Si tes couches tombent un peu en retard, compense ici. Le plus simple : « Mesurer », puis joue une note bien nette sur chacun des 8 clics (après les 2 clics d’annonce).</p>
      <div class="opt-row"><span>Compensation</span><span class="stepper"><button data-l="-5">−</button><output data-r="lv">${e.prefs.latencyMs} ms</output><button data-l="5">+</button></span></div>
      <p class="note">+ : tes couches sont avancées (tu étais en retard) · − : retardées.</p>
      <div class="actions"><button class="btn" data-measure>${icon('metro')} Mesurer</button><button class="btn primary" data-close>OK</button></div>
    </div>`, { cls: 'lp-dlg' });
    const out = d.el.querySelector('[data-r="lv"]');
    const set = (v) => { e.prefs.latencyMs = Math.max(-300, Math.min(300, Math.round(v))); out.textContent = `${e.prefs.latencyMs} ms`; this.savePrefs(); this.renderInputs(); };
    d.el.addEventListener('click', async (ev) => {
      const l = ev.target.closest('[data-l]'); if (l) { set(e.prefs.latencyMs + +l.dataset.l); return; }
      const m = ev.target.closest('[data-measure]');
      if (m) {
        if (!e.inputHandle) { toast('Choisis d’abord une entrée'); return; }
        if (e.playing) e.stop();
        m.disabled = true; m.textContent = 'Joue sur les clics…';
        const r = await measureLatency(e).catch(() => null);
        m.disabled = false; m.innerHTML = `${icon('metro')} Mesurer`;
        if (r == null) { toast('Pas assez de notes entendues : recommence, avec des notes bien nettes', 5000); return; }
        set(r);
        toast(`Latence mesurée : ${r} ms`, 3000);
      }
    });
  }

  async sessionsDialog() {
    const e = this.eng;
    const list = (await db.get('looper-sessions', [])) || [];
    const d = dialog(`<div class="dlg lp-sessions">
      <h2>Sessions</h2>
      <p class="note">Chaque session est gardée sur cet appareil, avec toutes ses pistes.</p>
      <div class="lp-sl-list">${list.map((s) => `<div class="lp-srow ${s.id === e.session.id ? 'cur' : ''}" data-s="${s.id}">
        <button class="lp-sopen" data-open><b>${esc(s.name)}</b><small>${new Date(s.updatedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${s.tracks.length} piste${s.tracks.length > 1 ? 's' : ''} · ${s.bars} mes. à ${Math.round(s.bpm)} BPM</small></button>
        <button class="icon-btn" data-ren aria-label="Renommer">${icon('edit')}</button><button class="icon-btn" data-del aria-label="Supprimer">${icon('trash')}</button></div>`).join('') || '<p class="note">Pas encore de session enregistrée.</p>'}</div>
      <div class="actions"><button class="btn" data-new>${icon('plus')} Nouvelle session</button><button class="btn primary" data-close>Fermer</button></div>
    </div>`, { cls: 'lp-dlg' });
    d.el.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-new]')) { await e.save().catch(() => {}); e.newSession(); d.close(); toast('Nouvelle session'); return; }
      const row = ev.target.closest('[data-s]'); if (!row) return;
      const id = row.dataset.s, s = list.find((x) => x.id === id);
      if (ev.target.closest('[data-open]')) { if (id !== e.session.id) { await e.save().catch(() => {}); await e.load(id); this.drawTicks(); this.render(); } d.close(); return; }
      if (ev.target.closest('[data-ren]')) {
        const v = prompt('Nom de la session', s.name);
        if (v && v.trim()) { s.name = v.trim().slice(0, 60); await db.set('looper-sessions', list); if (id === e.session.id) { e.session.name = s.name; this.render(); } row.querySelector('b').textContent = s.name; }
        return;
      }
      if (ev.target.closest('[data-del]')) {
        if (!(await confirmBox('Supprimer cette session ?', s.name, { ok: 'Supprimer', danger: true }))) return;
        for (const t of s.tracks) if (t.blobId) db.deleteBlob(t.blobId).catch(() => {});
        list.splice(list.indexOf(s), 1);
        await db.set('looper-sessions', list);
        if (id === e.session.id) e.newSession();
        row.remove();
      }
    });
  }

  async exportDialog() {
    const e = this.eng;
    if (!e.hasLoop) return;
    const d = dialog(`<div class="dlg">
      <h2>Exporter</h2>
      <p class="note">Un fichier WAV 24 bits par couche (calées sur le tour, prêtes pour Cubase ou Audition), et le mix complet, accompagnement compris.</p>
      <div class="opt-row"><span>Longueur du mix</span><span class="seg" data-r="cy">${[1, 2, 4, 8].map((n) => `<button data-c="${n}" class="${n === 4 ? 'on' : ''}">${n} tour${n > 1 ? 's' : ''}</button>`).join('')}</span></div>
      <div class="actions"><button class="btn ghost" data-close>Annuler</button><button class="btn primary" data-go>${icon('download')} Exporter (ZIP)</button></div>
    </div>`);
    let cycles = 4;
    d.el.addEventListener('click', async (ev) => {
      const c = ev.target.closest('[data-c]'); if (c) { cycles = +c.dataset.c; d.el.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b === c)); return; }
      if (ev.target.closest('[data-go]')) {
        const b = ev.target.closest('[data-go]'); b.disabled = true; b.textContent = 'Préparation…';
        try {
          const files = await e.exportFiles(cycles);
          const { writeZip } = await import('../zip.js');
          const zip = await writeZip(files.map((f) => ({ name: f.name, data: f.blob })));
          download(zip, `${e.session.name.replace(/[\\/:*?"<>|]+/g, '-')}.zip`);
          d.close();
        } catch (err) { console.error(err); toast('Export impossible : ' + explain(err), 5000); b.disabled = false; b.textContent = 'Réessayer'; }
      }
    });
  }
}

const mod1 = (x) => x - Math.floor(x);
const panLabel = (v) => (Math.abs(v) < 0.03 ? 'C' : v < 0 ? `G${Math.round(-v * 100)}` : `D${Math.round(v * 100)}`);
