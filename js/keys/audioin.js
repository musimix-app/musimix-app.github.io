// MusiMix Piano — entrée audio (sortie casque / ligne du piano, carte son, Zoom R20, micro).
// Le son entre par getUserMedia, sans traitement (pas d'anti-écho, pas de réduction de bruit,
// pas de gain automatique) pour garder le vrai son du piano, puis passe par un volume réglable.

import { openMic } from '../audio-core.js';
export class AudioIn {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.gain = ctx.createGain();
    this.gain.gain.value = 1;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.gain.connect(destination);
    this.gain.connect(this.analyser);
    this._buf = new Float32Array(this.analyser.fftSize);
    this.stream = null;
    this.src = null;
    this.label = '';
    this.deviceId = '';
  }

  get on() { return !!this.stream; }

  static supported() { return !!navigator.mediaDevices?.getUserMedia; }

  /** Entrées audio de l'appareil (les noms n'apparaissent qu'après une première autorisation). */
  static async devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    return list.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Entrée ${i + 1}` }));
  }

  async start(deviceId = '') {
    this.stop();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, latency: 0, channelCount: { ideal: 2 } };
    if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
    let stream;
    try { stream = await openMic({ deviceId: audio.deviceId ? deviceId : null, exact: !!audio.deviceId, audio: { latency: 0, channelCount: { ideal: 2 } } }); } catch (err) {
      // l'entrée choisie a disparu (carte son débranchée) : on reprend l'entrée par défaut
      if (audio.deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        delete audio.deviceId;
        stream = await openMic({ deviceId: null, audio: { latency: 0, channelCount: { ideal: 2 } } });
      } else throw err;
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    this.label = track?.label || 'Entrée audio';
    this.deviceId = track?.getSettings?.().deviceId || deviceId || '';
    track?.addEventListener('ended', () => { this.stop(); this.onended?.(); });
    this.src = this.ctx.createMediaStreamSource(stream);
    this.src.connect(this.gain);
    return this.label;
  }

  stop() {
    try { this.src?.disconnect(); } catch { /* */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.src = null;
  }

  setVol(v) { this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03); }

  /** Niveau 0..1 (après le volume), pour le vumètre. */
  level() {
    if (!this.stream) return 0;
    this.analyser.getFloatTimeDomainData(this._buf);
    let peak = 0;
    for (const x of this._buf) { const a = Math.abs(x); if (a > peak) peak = a; }
    return Math.min(1, peak * 1.25);
  }
}
