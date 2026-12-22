// MusiMix — moteur audio : pistes synchronisées, mixage, vitesse, transposition,
// boucle, métronome. Chaque piste est un <audio> (léger en mémoire, même sur
// téléphone) branché dans la Web Audio API pour régler son volume partout (iPhone compris).

import { FxChain } from './fx.js';

const PITCH_LATENCY = 0.07; // s, retard ajouté par la transposition audio

export class Engine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.tracks = [];
    this.duration = 0;
    this.rate = 1;
    this.semitones = 0;
    this.playing = false;
    this.loop = null;          // { a, b }
    this.userLatency = 0;      // s (réglage : casque Bluetooth…)
    this._raw = 0; this._rawAt = 0; this._est = 0;
    this._seekToken = 0;
    this._tick = this._tick.bind(this);
    this._lastDrift = 0;
    // clic : sub = coups par temps (1, 2, 3, 4) ; pattern = 'all' (tous les temps), 'back' (2 et 4), 'one' (1er temps)
    this.metronome = { on: false, beats: [], downbeats: null, swing: 0.5, volume: 0.6, sub: 1, accent: true, pattern: 'all', next: 0 };
    this._sync = [];           // écart lecteur ↔ horloge audio, mesuré à chaque image (voir audioTimeOf)
    this.master = 1;
    this.chordLive = null; // accords joués en direct (chordlive.js)
    this.pitchLatency = PITCH_LATENCY;
  }

  async ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: this.latencyHint || 'playback' }); // MusiMix Piano : 'interactive' (jeu en direct)
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* Safari seulement */ }
      this.masterGain = this.ctx.createGain();
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -3; this.limiter.knee.value = 6; this.limiter.ratio.value = 8;
      this.limiter.attack.value = 0.003; this.limiter.release.value = 0.15;
      this.clickGain = this.ctx.createGain();
      this.clickGain.connect(this.ctx.destination);
      this.masterGain.connect(this.limiter).connect(this.ctx.destination);
      this.pitchNode = null;
      this._pitchReady = this._initPitch();
      // effets par piste (autotune, porte de bruit, dé-esseur)
      this._fxReady = this.ctx.audioWorklet
        ? this.ctx.audioWorklet.addModule(new URL('./fx-worklet.js', import.meta.url)).then(() => true, (e) => { console.warn('Effets avancés indisponibles', e); return false; })
        : Promise.resolve(false);
    }
    // iPhone : hors d'un toucher, resume() ne répond jamais. On n'attend donc pas plus d'un instant, et le prochain toucher ouvre le son.
    if (this.ctx.state !== 'running') { this._openOnTouch(); await soon(this.ctx.resume(), 300); }
    return this.ctx;
  }

  /** Ouvre la sortie audio au prochain toucher de l'écran (ou à la prochaine touche). */
  _openOnTouch() {
    if (this._touchOn) return; this._touchOn = true;
    const EV = ['pointerup', 'touchend', 'click', 'keydown'], go = () => { if (this.ctx?.state !== 'running') this.ctx?.resume().catch(() => {}); if (this.ctx?.state === 'running') off(); };
    const off = () => { this._touchOn = false; for (const k of EV) document.removeEventListener(k, go, true); };
    for (const k of EV) document.addEventListener(k, go, true);
  }

  async _initPitch() {
    try {
      await this.ctx.audioWorklet.addModule(new URL('./pitch-worklet.js', import.meta.url));
      this.pitchNode = new AudioWorkletNode(this.ctx, 'musimix-pitch', { outputChannelCount: [2] });
      this.pitchNode.port.postMessage({ semitones: this.semitones });
      // bus : pistes → masterGain → [pitch] → limiter
      this.masterGain.disconnect();
      this.masterGain.connect(this.pitchNode).connect(this.limiter);
      return true;
    } catch (e) {
      console.warn('Transposition audio indisponible', e);
      return false;
    }
  }

  get pitchAvailable() { return !!this.pitchNode; }

  /** stems : [{ id, kind, label, url | blob }] */
  async load(stems, { duration = 0 } = {}) {
    this.unload();
    this._wantPlay = false; this.loading = true;
    await this.ensureContext();
    this.duration = duration || 0;
    const fxWorklet = (await soon(this._fxReady, 4000)) === true;
    const loads = stems.map((st) => new Promise((resolve) => {
      const el = new Audio();
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      setPreservesPitch(el);
      const url = st.url || URL.createObjectURL(st.blob);
      const tr = { ...st, el, url, owned: !st.url, vol: st.vol ?? 1, mute: !!st.mute, solo: !!st.solo, pan: st.pan ?? 0 };
      tr.node = this.ctx.createMediaElementSource(el);
      tr.lead = 0; // avance de lecture (s) qui compense le retard de l'autotune
      tr.fx = new FxChain(this.ctx, { worklet: fxWorklet, info: () => this.fxInfo || {}, onLatency: (l) => this._setLead(tr, l), onMeter: (k, d) => { tr.meter = d; } });
      if (st.fx) tr.fx.set(st.fx);
      tr.node.connect(tr.fx.input);
      tr.gain = this.ctx.createGain();
      tr.panner = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
      tr.analyser = this.ctx.createAnalyser();
      tr.analyser.fftSize = 512;
      tr.fx.output.connect(tr.gain);
      (tr.panner ? tr.gain.connect(tr.panner) : tr.gain).connect(tr.analyser);
      tr.analyser.connect(this.masterGain);
      if (tr.panner) tr.panner.pan.value = tr.pan;
      this.tracks.push(tr);
      const done = () => { resolve(); };
      el.addEventListener('loadedmetadata', () => { if (isFinite(el.duration)) this.duration = Math.max(this.duration, el.duration); done(); }, { once: true });
      el.addEventListener('error', done, { once: true });
      setTimeout(done, 4000);
      el.addEventListener('ended', () => this._onEnded(tr));
      el.src = url;
      el.load();
    }));
    await Promise.all(loads);
    this._applyGains();
    this._raw = 0; this._est = 0; this.loading = false;
    this.dispatchEvent(new Event('loaded'));
    if (this._wantPlay) { this._wantPlay = false; this.play(); }
  }

  unload() {
    this.pause();
    this._unlocked = false;
    for (const t of this.tracks) {
      try { t.el.pause(); t.el.removeAttribute('src'); t.el.load(); } catch { /* */ }
      try { t.node.disconnect(); t.analyser.disconnect(); } catch { /* */ }
      try { t.fx?.destroy(); } catch { /* */ }
      if (t.owned) URL.revokeObjectURL(t.url);
    }
    this.tracks = [];
    this.loop = null;
    this.duration = 0;
  }

  get masterTr() {
    // la piste la plus longue sert de référence, sauf si elle est bloquée (l'appareil n'arrive pas à la lire)
    let best = null;
    const len = (t) => (isFinite(t.el.duration) ? t.el.duration || 0 : 0) - (t.stuck ? 1e6 : 0);
    for (const t of this.tracks) if (!best || len(t) > len(best)) best = t;
    return best;
  }

  get masterEl() { return this.masterTr?.el || null; }

  /** Position du morceau d'après la piste de référence (sans son avance). */
  _pos(m = this.masterTr) { return m ? m.el.currentTime - (m.lead || 0) : 0; }

  _setLead(tr, lead) {
    const d = lead - (tr.lead || 0);
    tr.lead = lead;
    if (!this.playing && Math.abs(d) > 0.001) { try { tr.el.currentTime = Math.max(0, this._est + lead); } catch { /* */ } }
  }

  /**
   * Rouvre la sortie audio après une utilisation du micro : sur Android, des écouteurs Bluetooth
   * passent en mode « mains libres » (son mono, étouffé) pendant l'enregistrement et la sortie
   * déjà ouverte peut y rester. On la referme puis la rouvre, une fois le micro libéré.
   */
  async refreshOutput() {
    const c = this.ctx;
    if (!c || c.state === 'closed') return;
    if (this.playing) { this._refreshOnPause = true; return; }
    this._refreshOnPause = false;
    if (this._lastRefresh && performance.now() - this._lastRefresh < 2500) return; // déjà fait à l'instant
    this._lastRefresh = performance.now();
    await new Promise((r) => setTimeout(r, 400)); // laisse Android quitter le mode « appel »
    if (this.playing) { this._refreshOnPause = true; return; }
    try {
      if (typeof c.setSinkId === 'function') { await c.setSinkId({ type: 'none' }); await c.setSinkId(''); }
      else { await c.suspend(); await new Promise((r) => setTimeout(r, 200)); await c.resume(); }
    } catch {
      try { await c.suspend(); await c.resume(); } catch { /* */ }
    }
    if (c.state === 'suspended') { try { await c.resume(); } catch { /* */ } }
  }

  /** Change les effets d'une piste. */
  setTrackFx(id, fx) {
    const t = this.tracks.find((x) => x.id === id);
    if (t?.fx) t.fx.set(fx);
  }

  /** Tonalité et tempo du morceau, pour l'autotune et l'écho calé sur le tempo. */
  setFxInfo(info) {
    this.fxInfo = info;
    for (const t of this.tracks) if (t.fx?._sig) t.fx._params();
  }

  // ─────────────────────────────────────────────────────── transport ──

  /** Lance la lecture. Les play() partent tout de suite (dans le geste de l'utilisateur : obligatoire sur iPhone). */
  async play() {
    if (this.loading) { this._wantPlay = true; if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); this.dispatchEvent(new Event('waiting')); return; }
    if (!this.tracks.length) { this.dispatchEvent(new Event('noaudio')); return; }
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    const t = this.currentTime;
    if (this.duration && t >= this.duration - 0.05) this._setAll(0);
    this.playing = true;
    const run = this._run = (this._run || 0) + 1;
    this._watchReset();
    const ps = this.tracks.map((tr) => tr.el.play().catch((e) => { if (run === this._run && e?.name === 'NotSupportedError') tr.stuck = true; return e; }));
    this._rawAt = performance.now();
    this._resetMetronome();
    this.chordLive?.reset();
    requestAnimationFrame(this._tick);
    this.dispatchEvent(new Event('play'));
    const res = await Promise.all(ps);
    const err = res.find((r) => r instanceof Error && r.name === 'NotAllowedError');
    if (err) { this.pause(); this.dispatchEvent(new CustomEvent('blocked')); return; }
    if (run === this._run && this.playing && res.every((r) => r instanceof Error && r.name === 'NotSupportedError')) { this.pause(); this.dispatchEvent(new CustomEvent('unplayable')); }
  }

  /**
   * Heure audio (ctx.currentTime) à laquelle on entendra le temps t du morceau. L'horloge du lecteur avance par
   * petits à-coups : on prend la médiane des dernières images, pour un clic parfaitement régulier.
   */
  _syncSample(raw) {
    const c = this.ctx.currentTime;
    this._sync.push(c - raw / this.rate);
    if (this._sync.length > 40) this._sync.shift();
    const s = [...this._sync].sort((a, b) => a - b);
    this._syncOff = s[s.length >> 1];
  }

  audioTimeOf(t) {
    // changement de ton : le son du morceau sort un peu plus tard (retard mesuré si les accords joués l'ont fait)
    const cl = this.chordLive;
    const lag = cl?.locked ? cl.autoLag : this.semitones ? PITCH_LATENCY : 0;
    return (this._syncOff ?? this.ctx.currentTime - this._est / this.rate) + t / this.rate + lag;
  }

  /** Débloque la lecture différée (iPhone) : un play/pause silencieux pendant le geste. */
  unlock() {
    if (this._unlocked || !this.tracks.length) return;
    this._unlocked = true;
    const t = this.currentTime;
    const g = this.masterGain?.gain;
    if (g) g.value = 0;
    for (const tr of this.tracks) tr.el.play().then(() => { tr.el.pause(); tr.el.currentTime = t + (tr.lead || 0); }).catch(() => {});
    setTimeout(() => { if (g) this._applyGains(); }, 120);
  }

  pause() {
    if (!this.playing && this.tracks.every((t) => t.el.paused)) return;
    this.playing = false;
    for (const t of this.tracks) t.el.pause();
    this.chordLive?.cut(0.08);
    const m = this.masterTr;
    if (m) { this._raw = this._pos(m); this._est = this._raw; }
    this.dispatchEvent(new Event('pause'));
    if (this._refreshOnPause) this.refreshOutput();
  }

  toggle() { return this.playing ? this.pause() : this.play(); }

  _setAll(t) {
    for (const tr of this.tracks) { try { tr.el.currentTime = Math.min(t + (tr.lead || 0), (tr.el.duration || Infinity) - 0.01); } catch { /* */ } }
    this._raw = t; this._est = t; this._rawAt = performance.now();
  }

  async seek(t) {
    t = Math.max(0, Math.min(t, (this.duration || t) - 0.05));
    const token = ++this._seekToken;
    const wasPlaying = this.playing;
    if (wasPlaying) for (const tr of this.tracks) tr.el.pause();
    this._setAll(t);
    this._resetMetronome();
    this.chordLive?.reset();
    if (this.pitchNode) this.pitchNode.port.postMessage({ reset: true });
    this.dispatchEvent(new CustomEvent('seek', { detail: t }));
    if (!wasPlaying) return;
    await Promise.all(this.tracks.map((tr) => waitReady(tr.el)));
    if (token !== this._seekToken || !this.playing) return;
    this._watchReset();
    for (const tr of this.tracks) tr.el.play().catch(() => {});
    this._rawAt = performance.now();
  }

  skip(d) { return this.seek(this.currentTime + d); }

  /** Temps courant lissé (60 i/s), avec compensation des latences. */
  get currentTime() { return this._est; }

  get displayTime() {
    // en pause, rien ne sort des haut-parleurs : pas de retard à compenser, on affiche la position exacte
    // (sinon, après un toucher sur la grille, c'est la case d'à côté qui s'allumait)
    if (!this.playing) return this._est;
    const lat = (this.ctx?.outputLatency || this.ctx?.baseLatency || 0) + (this.semitones ? PITCH_LATENCY : 0) + this.userLatency;
    return Math.max(0, this._est - lat * this.rate);
  }

  _tick(now) {
    const mt = this.masterTr;
    const m = mt?.el;
    if (m) {
      const raw = this._pos(mt);
      if (raw !== this._raw) { this._raw = raw; this._rawAt = now; if (this.playing && !m.paused && this.ctx) this._syncSample(raw); }
      if (this.playing && !m.paused) {
        const extrap = this._raw + ((now - this._rawAt) / 1000) * this.rate;
        // ne recule jamais à cause du lissage (sauf saut)
        this._est = Math.abs(extrap - this._est) > 0.3 ? extrap : Math.max(this._est, extrap);
        if (Math.abs(this._est - raw) > 0.25) this._est = raw;
      } else {
        this._est = raw;
      }
      if (this.playing && now - this._lastDrift > 300) { this._lastDrift = now; this._watch(now); this._fixDrift(this.masterTr, now); }
      if (this.loop && this.playing && this._est >= this.loop.b) { this.seek(this.loop.a); this.dispatchEvent(new Event('looped')); }
      if (this.metronome.on && this.playing) this._scheduleClicks();
      if (this.playing) this.chordLive?.schedule();
    }
    this.dispatchEvent(new CustomEvent('time', { detail: this._est }));
    if (this.playing) requestAnimationFrame(this._tick);
  }

  /** Nouveau départ : on oublie ce qu'on savait de l'avancée des pistes. */
  _watchReset() { const now = performance.now(); for (const t of this.tracks) { t.seen = t.el.currentTime; t.movedAt = now; t.moves = 0; t.jumps = 0; t.jumpAt = 0; } }

  /**
   * Repère les pistes qui n'avancent pas (fichier que l'appareil lit mal, téléphone trop lent). Une piste bloquée ne doit
   * jamais servir de référence : toutes les autres reviendraient sans cesse en arrière (« disque rayé »).
   */
  _watch(now) {
    for (const t of this.tracks) { const c = t.el.currentTime; if (Math.abs(c - (t.seen ?? c)) > 0.02) { t.movedAt = now; t.moves = (t.moves || 0) + 1; } t.seen = c; }
    const alive = (t) => !t.el.paused && t.moves > 0 && now - t.movedAt < 700;
    if (!this.tracks.some(alive)) return;
    for (const t of this.tracks) {
      if (t.stuck) { if (alive(t) && Math.abs(this._pos(t) - this._est) < 0.25) t.stuck = false; } // repartie et recalée
      else if (!t.el.ended && now - (t.movedAt || 0) > 700) t.stuck = true;
    }
  }

  _fixDrift(mt, now = performance.now()) {
    // la référence n'a pas encore démarré, ou marque un arrêt : on la laisse arriver, sans faire reculer les autres
    if (!mt || mt.el.paused || !mt.moves || now - mt.movedAt > 450) return;
    const ref = this._pos(mt);
    for (const t of this.tracks) {
      const el = t.el;
      if (t === mt || el.ended) continue;
      const want = ref + (t.lead || 0);
      if (el.paused) { // arrêtée par l'appareil : on la relance de temps en temps
        if (t.stuck && !el.error && now - (t.jumpAt || 0) > 4000) { t.jumpAt = now; try { el.currentTime = want + 0.1; } catch { /* */ } el.play().catch(() => {}); }
        continue;
      }
      if (el.duration && want > el.duration - 0.2) continue;
      const d = el.currentTime - want;
      if (Math.abs(d) > 0.25) {
        // sauts de plus en plus espacés si l'appareil ne suit pas : un appareil lent ne doit pas passer son temps à sauter
        if (now - (t.jumpAt || 0) < Math.min(8000, 300 * 2 ** (t.jumps || 0))) continue;
        t.jumpAt = now; t.jumps = Math.min(6, (t.jumps || 0) + 1);
        try { el.currentTime = want + 0.02 + 0.05 * (t.jumps - 1); } catch { /* */ } el.playbackRate = this.rate;
      }
      else if (now - (t.jumpAt || 0) > 5000 && t.jumps) t.jumps = 0;
      else if (Math.abs(d) > 0.012) el.playbackRate = this.rate * (1 - Math.max(-0.04, Math.min(0.04, d * 1.5)));
      else if (el.playbackRate !== this.rate) el.playbackRate = this.rate;
    }
  }

  _onEnded(tr) {
    if (tr.el !== this.masterEl) return;
    if (this.loop) { this.seek(this.loop.a); this.dispatchEvent(new Event('looped')); return; }
    this.playing = false;
    for (const t of this.tracks) t.el.pause();
    this.dispatchEvent(new Event('ended'));
    this.dispatchEvent(new Event('pause'));
  }

  // ─────────────────────────────────────────────────────────── réglages ──

  setRate(r) {
    this.rate = Math.max(0.5, Math.min(1.5, r));
    for (const t of this.tracks) { t.el.playbackRate = this.rate; setPreservesPitch(t.el); }
    this._resetMetronome();
    this.dispatchEvent(new Event('rate'));
  }

  async setSemitones(n) {
    this.semitones = Math.max(-12, Math.min(12, Math.round(n)));
    if (this.ctx && this._pitchReady) await this._pitchReady;
    if (this.pitchNode) this.pitchNode.port.postMessage({ semitones: this.semitones });
    this.dispatchEvent(new Event('pitch'));
  }

  setTrack(id, patch) {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return;
    Object.assign(t, patch);
    if (t.panner && 'pan' in patch) t.panner.pan.setTargetAtTime(t.pan, this.ctx.currentTime, 0.02);
    this._applyGains();
  }

  setMaster(v) { this.master = v; this._applyGains(); }

  _applyGains() {
    if (!this.ctx) return;
    const anySolo = this.tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;
    for (const t of this.tracks) {
      const audible = !t.mute && (!anySolo || t.solo);
      const g = audible ? curve(t.vol) : 0;
      t.gain.gain.setTargetAtTime(g, now, 0.015);
    }
    this.masterGain.gain.setTargetAtTime(curve(this.master), now, 0.015);
  }

  /** Niveau (0..1) de chaque piste, pour les vumètres. */
  levels() {
    const out = {};
    const buf = this._lvlBuf || (this._lvlBuf = new Float32Array(512));
    for (const t of this.tracks) {
      t.analyser.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      out[t.id] = Math.min(1, Math.sqrt(s / buf.length) * 3.2);
    }
    return out;
  }

  setLoop(a, b) {
    this.loop = a != null && b != null && b - a > 0.3 ? { a, b } : null;
    this.dispatchEvent(new Event('loop'));
  }

  // ───────────────────────────────────────────────────────── métronome ──

  setBeats(beats, downbeats, swing = 0.5) {
    const m = this.metronome;
    m.beats = beats || [];
    m.downbeats = downbeats ? new Set(downbeats.map((d) => Math.round(d * 100))) : null;
    m.swing = swing || 0.5;
    this._buildClicks();
  }

  setMetronome(on, volume) {
    this.metronome.on = on;
    if (volume != null) this.metronome.volume = volume;
    this._resetMetronome();
  }

  /** Réglages du clic : { volume, sub, accent, pattern } (seulement ce qui change). */
  setClick(patch) {
    Object.assign(this.metronome, patch);
    this._buildClicks();
  }

  /** Liste des coups [{ t, lv }] : lv 2 = 1er temps, 1 = temps, 0 = subdivision. */
  _buildClicks() {
    const m = this.metronome, out = [], B = m.beats;
    let pos = 0;
    B.forEach((b, i) => {
      const one = m.downbeats ? m.downbeats.has(Math.round(b * 100)) : i % 4 === 0;
      pos = one ? 0 : pos + 1;
      if (m.pattern === 'back' ? pos % 2 === 1 : m.pattern === 'one' ? one : true) out.push({ t: b, lv: one && m.accent ? 2 : 1 });
      const nx = B[i + 1];
      if (m.sub > 1 && nx != null) for (let k = 1; k < m.sub; k++) {
        // croches d'un morceau ternaire : la 2e tombe où le disque la joue
        const f = m.sub === 2 && m.swing > 0.56 ? m.swing : k / m.sub;
        out.push({ t: b + f * (nx - b), lv: 0 });
      }
    });
    m.clicks = out;
    this._resetMetronome();
  }

  _resetMetronome() {
    const m = this.metronome;
    this._sync = []; this._syncOff = null;
    m.next = lowerBound((m.clicks || []).map((c) => c.t), this.currentTime - 0.005);
  }

  _scheduleClicks() {
    const m = this.metronome, cl = m.clicks;
    if (!cl?.length || !this.ctx) return;
    const horizon = this.currentTime + 0.25 * this.rate, now = this.ctx.currentTime;
    while (m.next < cl.length && cl[m.next].t < horizon) {
      const c = cl[m.next++], when = this.audioTimeOf(c.t);
      if (when < now - 0.03) continue; // trop tard (onglet en arrière-plan)
      this.click(Math.max(now, when), c.lv === 2, m.volume * (c.lv ? 1 : 0.45), c.lv === 0);
    }
  }

  click(when, accent = false, vol = this.metronome.volume, sub = false) {
    const ctx = this.ctx;
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.value = accent ? 1760 : sub ? 880 : 1175;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vol * (accent ? 0.9 : 0.55), when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    o.connect(g).connect(this.clickGain);
    o.start(when);
    o.stop(when + 0.08);
  }

  /** Décompte d'une mesure puis lecture. */
  async countIn(bpm, beatsPerBar = 4) {
    this.unlock();
    await this.ensureContext();
    const period = 60 / (bpm || 100) / this.rate;
    const t0 = this.ctx.currentTime + 0.08;
    for (let k = 0; k < beatsPerBar; k++) this.click(t0 + k * period, k === 0, Math.max(0.5, this.metronome.volume));
    this.dispatchEvent(new CustomEvent('countin', { detail: { period, beats: beatsPerBar, start: performance.now() + 80 } }));
    await new Promise((r) => setTimeout(r, (0.08 + beatsPerBar * period) * 1000 - 40));
    return this.play();
  }
}

/** Attend p, mais pas plus de ms. */
function soon(p, ms) { return Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]); }

function setPreservesPitch(el) {
  el.preservesPitch = true;
  el.mozPreservesPitch = true;
  el.webkitPreservesPitch = true;
}

// courbe de volume perceptive : 0..1.5 → gain
function curve(v) { return v <= 0 ? 0 : Math.pow(v, 1.6); }

function waitReady(el) {
  if (el.readyState >= 3 && !el.seeking) return Promise.resolve();
  return new Promise((res) => {
    const done = () => { el.removeEventListener('canplay', done); el.removeEventListener('seeked', done); res(); };
    el.addEventListener('canplay', done);
    el.addEventListener('seeked', done);
    setTimeout(done, 1500);
  });
}

function lowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

export { lowerBound };
