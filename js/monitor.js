// MusiMix — écoute en direct avec effets : on entend le micro passé dans les effets, même avant d'enregistrer.
// Deux modes :
//  • « wet »  (effets seulement) : la voix directe arrive sans retard par la carte son (retour direct de la R20) ;
//             MusiMix n'ajoute que réverbe, écho, harmonie, doubleur — un léger retard ne s'y entend pas ;
//  • « full » (voix traitée) : toute la voix passe par les effets (autotune compris), avec le retard de la tablette.
// Le son vient soit de l'appli Android (entrées séparées de la R20), soit du micro du navigateur.

import { FxChain } from './fx.js';

export class Monitor {
  /** opts : { native: bool, channel: n° d'entrée (0…7), micId, mode: 'wet'|'full', fx, info: () => {key,bpm} } */
  constructor(opts) {
    this.o = opts;
    this.mode = opts.mode || 'wet';
    this.fx = opts.fx;
    this.jit = 0.03;     // marge contre les à-coups d'arrivée du son (appli Android)
    this.under = 0;
    this.level = 0;
  }

  async start() {
    const o = this.o;
    let rate;
    if (o.native) {
      this.na = await import('./native-audio.js');
      const st = await this.na.Inputs.start({});
      rate = st?.rate;
      this.channels = st?.channels || 2;
      this.st = st;
      this.na.Inputs.info().then((i) => { this.ver = i.ver; this.devs = (i.devices || []).filter((d) => d.usb).map((d) => `${d.name} ${Math.max(0, ...(d.channelCounts || []))}v`).join(', '); }).catch(() => {});
      // niveaux de toutes les entrées : pour dire où arrive vraiment la voix si l'entrée écoutée est muette
      this.offLv = this.na.Inputs.onLevels((lv) => { const p = lv.peak || []; this.lvAll = p.map((v, i) => Math.max(v || 0, (this.lvAll?.[i] || 0) * 0.9)); });
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    // même fréquence que la carte son : pas de rééchantillonnage, son intact
    try { this.ctx = new AC({ latencyHint: 'interactive', ...(rate ? { sampleRate: rate } : {}) }); } catch { this.ctx = new AC({ latencyHint: 'interactive' }); }
    await this.ctx.resume().catch(() => {});
    let worklet = false;
    try { await this.ctx.audioWorklet.addModule(new URL('./fx-worklet.js', import.meta.url)); worklet = true; } catch { /* sans autotune */ }
    this.out = this.ctx.createGain();
    this.an = this.ctx.createAnalyser(); this.an.fftSize = 512;
    this.out.connect(this.ctx.destination);
    this.anOut = this.ctx.createAnalyser(); this.anOut.fftSize = 512; this.out.connect(this.anOut);
    this.chain = new FxChain(this.ctx, { worklet, info: o.info, wetOnly: this.mode === 'wet', onLatency: (l) => { this.fxLat = l; } }).set(this.fx);
    this.chain.output.connect(this.out);
    // gain d'entrée automatique : une voix qui arrive faible (R20 en Stereo Mix, curseurs bas) est remontée
    // vers un niveau de travail (crêtes vers −12 dB), pour que les effets s'entendent
    this.pre = this.ctx.createGain(); this.pre.connect(this.chain.input); this.autoG = 1;
    if (o.native) await this._listen();
    else {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: o.micId ? { ideal: o.micId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, latency: 0 } });
      this.src = this.ctx.createMediaStreamSource(this.stream);
      this.src.connect(this.pre);
      this.src.connect(this.an);
      const ts = this.stream.getAudioTracks()[0]?.getSettings?.() || {};
      this.inLat = typeof ts.latency === 'number' && ts.latency > 0 && ts.latency < 0.3 ? ts.latency : 0.012;
    }
    this.on = true;
    this._ag = setInterval(() => {
      const pk = this.o.native ? (this.inPk || 0) : this.inputLevel;
      if (pk < 0.004) return; // silence : on ne touche à rien
      const want = Math.max(1, Math.min(24, 0.25 / pk));
      // monte doucement, redescend vite (pas de larsen ni de saturation)
      this.autoG = want < this.autoG ? want : this.autoG + (want - this.autoG) * 0.15;
      try { this.pre.gain.setTargetAtTime(this.autoG, this.ctx.currentTime, 0.08); } catch { /* */ }
    }, 200);
  }

  async _listen() {
    // R20 en Stereo Mix (2 voies) : on écoute le mélange gauche + droite, où se trouve la voix
    const ch = Math.min(this.o.channel ?? 0, (this.channels || 8) - 1);
    const chs = (this.channels || 8) <= 2 ? [0, 1].slice(0, this.channels || 2) : [ch];
    this.off = await this.na.Inputs.listen(chs, (x, rate) => this._push(x, rate));
    this.inLat = 0.025;
  }

  /** Après une prise multipiste, l'appli Android ferme les entrées : on les rouvre. */
  async restart() {
    if (!this.on || !this.o.native) return;
    try { this.off?.(); } catch { /* */ }
    await this.na.Inputs.start({}).catch(() => {});
    this.next = 0;
    await this._listen().catch(() => {});
  }

  _push(x, rate) {
    const c = this.ctx;
    if (!c || !this.on) return;
    this.pkts = (this.pkts || 0) + 1;
    let pk = 0; for (let i = 0; i < x.length; i += 4) { const v = Math.abs(x[i]); if (v > pk) pk = v; }
    this.inPk = Math.max(pk, (this.inPk || 0) * 0.97);
    const b = c.createBuffer(1, x.length, rate || c.sampleRate);
    b.copyToChannel(x, 0);
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(this.pre);
    s.connect(this.an);
    const t = c.currentTime;
    if (!this.next || this.next < t + 0.004) {
      // trou : le son est arrivé en retard → on garde un peu plus de marge (jusqu'à 120 ms)
      if (this.next) { this.under++; if (this.under > 2) { this.jit = Math.min(0.12, this.jit + 0.01); this.under = 0; } }
      this.next = t + this.jit;
    } else if (this.next > t + this.jit + 0.08) this.next = t + this.jit; // trop d'avance accumulée : on rattrape
    s.start(this.next);
    this.next += x.length / b.sampleRate;
  }

  /** État pour le dépannage : d'où vient le son, combien de voies, s'il arrive. */
  diag() {
    const o = this.o;
    const ch = Math.min(o.channel ?? 0, (this.channels || 8) - 1);
    const src = o.native ? `carte son : entrée ${ch + 1} sur ${this.channels || '?'}` : 'micro du navigateur';
    const got = o.native ? (this.pkts ? 'son reçu' : 'AUCUN son reçu de la carte') : (this.stream?.active ? 'micro ouvert' : 'micro fermé');
    const db = (v) => (v > 0.00003 ? `${Math.round(20 * Math.log10(v))} dB` : 'silence');
    const pkOf = (an) => { if (!an) return 0; const b = new Float32Array(512); an.getFloatTimeDomainData(b); let p = 0; for (const v of b) p = Math.max(p, Math.abs(v)); return p; };
    const inLv = o.native ? (this.inPk || 0) : pkOf(this.an);
    this.outPk = Math.max(pkOf(this.anOut), (this.outPk || 0) * 0.9);
    let hint = '';
    if (o.native && this.lvAll) {
      const lv = this.lvAll.map((v, i) => [v, i]).filter(([v]) => v > 0.003).sort((a, b) => b[0] - a[0]);
      hint = lv.length ? ` · signal sur ${lv.slice(0, 3).map(([v, i]) => `entrée ${i + 1} (${db(v)})`).join(', ')}` : ' · aucune entrée ne reçoit de son';
    }
    const st = this.st || {};
    const tech = o.native ? ` · [${st.rate || '?'} Hz, ${st.float ? 'float' : '16 bits'}, source ${st.source ?? 'défaut'}${st.silent ? ', aucun réglage n’a donné de son' : ''}${st.tried ? `, essai ${st.tried.channels}v/${st.tried.rate}` : ''}, appareil ${st.device || '?'}, USB : ${this.devs || 'aucune'}, module v${this.ver ?? '?'}]` : '';
    return `${src} · ${got} (niveau ${db(inLv)})${hint}${tech} · gain auto +${Math.round(20 * Math.log10(this.autoG || 1))} dB · sortie effets ${db(this.outPk)} · effets ${this.chain?.worklet ? 'complets' : 'sans autotune'} · ${this.ctx?.state || '?'}`;
  }

  /** Petit bip par la sortie de l'écoute : pour vérifier qu'on l'entend bien là où on écoute. */
  beep() {
    const c = this.ctx; if (!c) return;
    const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.3, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.4);
    o.connect(g); g.connect(this.out); o.start(); o.stop(c.currentTime + 0.45);
  }

  setMode(mode) {
    this.mode = mode;
    if (!this.chain) return;
    this.chain.wetOnly = mode === 'wet';
    this.chain._sig = '';
    this.chain.set(this.fx);
  }

  setFx(fx) { this.fx = fx; this.chain?.set(fx); }

  /** Retard estimé de ce qu'on entend, en ms. */
  get latencyMs() {
    const c = this.ctx;
    if (!c) return 0;
    let l = (c.baseLatency || 0.01) + (c.outputLatency || 0) + (this.inLat || 0.012);
    if (this.o.native) l += this.jit;
    if (this.mode === 'full') l += this.chain?.latency || 0;
    return Math.round(l * 1000);
  }

  /** Niveau du micro (0…1), pour le vumètre. */
  get inputLevel() {
    if (!this.an) return 0;
    const buf = this._b || (this._b = new Float32Array(512));
    this.an.getFloatTimeDomainData(buf);
    let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v));
    return p;
  }

  async stop() {
    this.on = false;
    try { this.off?.(); } catch { /* */ }
    try { this.offLv?.(); } catch { /* */ }
    clearInterval(this._ag);
    try { this.src?.disconnect(); } catch { /* */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.chain?.destroy(); } catch { /* */ }
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
