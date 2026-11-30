// MusiMix — « En direct » : un appareil diffuse (la tablette branchée au matériel),
// un ou plusieurs autres le suivent (le téléphone) : même morceau, même endroit, et télécommande.
//
// Liaison directe entre navigateurs (WebRTC, canal de données). Pour se trouver, les deux appareils
// échangent 2 ou 3 petits messages par ntfy.sh (service public gratuit, sans compte), sur un sujet
// tiré du code d'appairage. Ensuite tout passe en direct, sans serveur.
// Il faut que les deux appareils puissent se joindre : même Wi-Fi le plus souvent.

import { db } from './db.js';

const NTFY = 'https://ntfy.sh';
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALPHA[b % ALPHA.length]).join('');
export const fmtCode = (c) => (c || '').replace(/(.{4})(?=.)/, '$1-');
export const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
export const followUrl = (code) => `${location.origin}${location.pathname}#/suivre/${code}`;

export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'Tablette';
  if (/Mobile|iPhone|Android/i.test(ua)) return 'Téléphone';
  return 'PC';
}

// ── messages de rendez-vous (compressés, pour rester sous la limite de taille de ntfy)
async function pack(obj) {
  const data = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream === 'undefined') return 'mmj:' + btoa(String.fromCharCode(...data));
  const z = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let s = ''; for (const b of z) s += String.fromCharCode(b);
  return 'mmz:' + btoa(s);
}
async function unpack(text) {
  const raw = Uint8Array.from(atob(text.slice(4)), (c) => c.charCodeAt(0));
  if (text.startsWith('mmj:')) return JSON.parse(new TextDecoder().decode(raw));
  if (!text.startsWith('mmz:')) return null;
  const out = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  return JSON.parse(new TextDecoder().decode(out));
}

class Rendezvous {
  constructor(code, onMsg) {
    this.topic = `musimix-live-${code.toLowerCase()}`;
    this.onMsg = onMsg;
    this.open();
  }
  open() {
    this.es?.close();
    this.es = new EventSource(`${NTFY}/${this.topic}/sse`);
    this.es.onmessage = async (e) => {
      try { const m = JSON.parse(e.data); if (m.event === 'message' && m.message) { const v = await unpack(m.message); if (v) this.onMsg(v); } } catch { /* message étranger */ }
    };
  }
  async send(obj) {
    try { await fetch(`${NTFY}/${this.topic}`, { method: 'POST', body: await pack(obj) }); return true; } catch { return false; }
  }
  close() { this.es?.close(); this.es = null; }
}

/** Attend la fin de la collecte des adresses réseau (offre / réponse complète en un seul message). */
function gathered(pc, ms = 2500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}

export class Live extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.role = null; // 'host' | 'follow' | null
    this.id = rid(10);
    this.name = deviceName();
    this.peers = new Map(); // hôte : id du suiveur → { pc, dc, name }
    this.status = '';
    this.sound = false; // suiveur : son coupé par défaut (la tablette joue déjà)
  }

  emit() { this.dispatchEvent(new Event('change')); }
  get engine() { return this.app.engine; }
  get followers() { return [...this.peers.values()].filter((p) => p.dc?.readyState === 'open'); }

  async boot() {
    const p = await this.app.prefs();
    if (p.liveHost && !this.role) this.host(); // déjà en train de suivre (lien du code QR) : on ne diffuse pas
  }

  // ═════════════════════════════════════════════ DIFFUSER (la tablette)
  async code() {
    const p = await this.app.prefs();
    if (!p.liveCode) await this.app.setPref('liveCode', rid(8));
    return (await this.app.prefs()).liveCode;
  }

  async newCode() {
    await this.app.setPref('liveCode', rid(8));
    if (this.role === 'host') { this.stop(); await this.host(); }
  }

  async host() {
    if (this.role === 'follow') this.stop();
    if (this.role === 'host') return;
    this.role = 'host';
    await this.app.setPref('liveHost', true);
    const code = await this.code();
    this.rv = new Rendezvous(code, (m) => this.hostMsg(m));
    this.status = 'En attente d’un appareil…';
    this.watchEngine();
    this.emit();
  }

  async hostMsg(m) {
    if (m.t === 'hello' && m.from && m.from !== this.id) {
      const old = this.peers.get(m.from);
      if (old?.dc?.readyState === 'open') return;
      old?.pc?.close();
      const pc = new RTCPeerConnection({ iceServers: ICE });
      const dc = pc.createDataChannel('musimix', { ordered: true });
      const peer = { pc, dc, name: m.name || 'Appareil' };
      this.peers.set(m.from, peer);
      dc.onopen = () => { this.status = ''; this.emit(); this.sendState(true); };
      dc.onclose = () => { if (this.peers.get(m.from) === peer) this.peers.delete(m.from); this.emit(); };
      dc.onmessage = (e) => this.hostCmd(JSON.parse(e.data), peer);
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) { if (this.peers.get(m.from) === peer) this.peers.delete(m.from); this.emit(); } };
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      this.rv.send({ t: 'offer', to: m.from, from: this.id, name: this.name, sdp: pc.localDescription.sdp });
    } else if (m.t === 'answer' && m.to === this.id) {
      const peer = this.peers.get(m.from);
      if (peer && peer.pc.signalingState === 'have-local-offer') await peer.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => {});
    }
  }

  currentSong() {
    const v = this.app.view;
    return v?.song && v.engine ? v.song : null;
  }

  state() {
    const s = this.currentSong(), e = this.engine;
    return { t: 'state', song: s?.id || null, title: s?.title || '', artist: s?.artist || '', pos: s ? e.currentTime : 0, playing: !!(s && e.playing), rate: e.rate || 1, at: Date.now(), name: this.name };
  }

  sendState(force = false) {
    if (this.role !== 'host' || !this.peers.size) return;
    const st = this.state(), key = `${st.song}|${st.playing}|${st.rate}`;
    // en lecture : 4 fois par seconde ; à l'arrêt : seulement quand ça change (et toutes les 3 s)
    const now = performance.now();
    if (!force && st.playing && now - (this._lastSent || 0) < 250) return;
    if (!force && !st.playing && key === this._lastKey && now - (this._lastSent || 0) < 3000) return;
    this._lastSent = now; this._lastKey = key;
    const msg = JSON.stringify(st);
    for (const p of this.peers.values()) if (p.dc.readyState === 'open') p.dc.send(msg);
  }

  async hostCmd(m, peer) {
    const e = this.engine, s = this.currentSong();
    if (m.t === 'ping') { peer.dc.send(JSON.stringify({ t: 'pong', a: m.a, h: Date.now() })); return; }
    if (m.t !== 'cmd') return;
    if (m.c === 'open' && m.song && m.song !== s?.id) { if (await db.getSong(m.song)) this.app.go(`#/play/${m.song}`); return; }
    if (!s || (m.song && m.song !== s.id)) return;
    if (m.c === 'play') { if (m.pos != null) await e.seek(m.pos); if (!e.playing) await e.play(); }
    else if (m.c === 'pause') { if (e.playing) e.pause(); if (m.pos != null) await e.seek(m.pos); }
    else if (m.c === 'seek') await e.seek(m.v);
    else if (m.c === 'rate' && m.v) e.setRate(m.v);
    this.sendState(true);
  }

  // ═════════════════════════════════════════════ SUIVRE (le téléphone)
  async follow(code) {
    code = cleanCode(code);
    if (code.length < 6) throw new Error('Code trop court');
    this.stop();
    this.role = 'follow';
    this.followCode = code;
    await this.app.setPref('liveFollow', code);
    this.status = 'Recherche de l’appareil…';
    this.rv = new Rendezvous(code, (m) => this.followMsg(m));
    this.engine.unlock?.();
    this.watchEngine();
    this.hello();
    this.emit();
  }

  hello() {
    clearTimeout(this._helloT);
    if (this.role !== 'follow' || this.dc?.readyState === 'open') return;
    this.rv.send({ t: 'hello', from: this.id, name: this.name });
    this._tries = (this._tries || 0) + 1;
    if (this._tries === 5) { this.status = 'Pas de réponse : ouvre MusiMix sur l’autre appareil (En direct → Diffuser), sur le même Wi-Fi'; this.emit(); }
    this._helloT = setTimeout(() => this.hello(), this._tries < 5 ? 3000 : 8000);
  }

  async followMsg(m) {
    if (m.t !== 'offer' || m.to !== this.id) return;
    this.pc?.close();
    const pc = this.pc = new RTCPeerConnection({ iceServers: ICE });
    this.hostName = m.name || 'Appareil';
    pc.ondatachannel = (e) => {
      const dc = this.dc = e.channel;
      dc.onopen = () => { this._tries = 0; this.status = ''; this.emit(); this.ping(); };
      dc.onclose = () => { if (this.role === 'follow') { this.status = 'Connexion perdue, reconnexion…'; this.emit(); this.hello(); } };
      dc.onmessage = (ev) => this.onState(JSON.parse(ev.data));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && this.role === 'follow') { this.status = 'Connexion directe impossible : mets les deux appareils sur le même Wi-Fi'; this.emit(); setTimeout(() => this.hello(), 4000); }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    this.rv.send({ t: 'answer', to: m.from, from: this.id, sdp: pc.localDescription.sdp });
    this._connT = setTimeout(() => { if (this.dc?.readyState !== 'open' && this.role === 'follow') { this.status = 'Connexion directe impossible : mets les deux appareils sur le même Wi-Fi'; this.emit(); this.hello(); } }, 15000);
  }

  ping() {
    clearTimeout(this._pingT);
    if (this.dc?.readyState !== 'open') return;
    this.dc.send(JSON.stringify({ t: 'ping', a: Date.now() }));
    this._pingT = setTimeout(() => this.ping(), 10000);
  }

  send(obj) { if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(obj)); }

  /** Heure de la tablette vue d'ici (décalage d'horloge mesuré par ping). */
  hostNow() { return Date.now() + (this.offset || 0); }

  async onState(m) {
    if (m.t === 'pong') {
      const rtt = Date.now() - m.a;
      if (rtt < (this.bestRtt ?? Infinity) || !this._offT || Date.now() - this._offT > 60000) { this.bestRtt = rtt; this.offset = m.h - (m.a + rtt / 2); this._offT = Date.now(); }
      return;
    }
    if (m.t !== 'state') return;
    this.last = m;
    this.hostName = m.name || this.hostName;
    if (!m.song) { this.status = `${this.hostName} : aucun morceau ouvert`; this.emit(); return; }
    const v = this.app.view;
    if (!(v?.song?.id === m.song && v.engine)) {
      if (this._opening === m.song) return;
      if (await db.getSong(m.song)) {
        this._opening = m.song; this.status = ''; this.emit();
        this.own(); this.app.go(`#/play/${m.song}`);
        setTimeout(() => { this._opening = null; }, 4000);
      } else {
        this.status = `« ${m.title} » n’est pas encore sur cet appareil : synchro Google Drive…`; this.emit();
        if (!this._syncAsked || Date.now() - this._syncAsked > 30000) { this._syncAsked = Date.now(); this.app.sync?.run?.(); }
      }
      return;
    }
    if (this.status) { this.status = ''; this.emit(); }
    this.applyMaster();
    const e = this.engine;
    if (!e.duration && !e.tracks?.length) return;
    const lag = m.playing ? Math.max(0, (this.hostNow() - m.at) / 1000) * (m.rate || 1) : 0;
    const want = m.pos + lag;
    if (Math.abs((e.rate || 1) - (m.rate || 1)) > 0.001) { this.own(); e.setRate(m.rate || 1); }
    if (m.playing) {
      if (!e.playing) { this.own(); await e.seek(want); this.own(); await e.play(); }
      else if (Math.abs(e.currentTime - want) > 0.3) { this.own(); await e.seek(want); }
    } else {
      if (e.playing) { this.own(); e.pause(); }
      if (Math.abs(e.currentTime - want) > 0.05) { this.own(); await e.seek(want); }
    }
  }

  // ce qui vient de nous (suivi) ne doit pas repartir comme une commande
  own() { this._ownUntil = performance.now() + 600; }
  isOwn() { return performance.now() < (this._ownUntil || 0); }

  setSound(on) { this.sound = on; this.applyMaster(); this.emit(); }

  applyMaster() {
    const e = this.engine;
    if (this.role === 'follow' && !this.sound) { if (this._master == null) this._master = e.master ?? 1; if (e.master !== 0) e.setMaster(0); }
    else if (this._master != null) { e.setMaster(this._master); this._master = null; }
  }

  // ═════════════════════════════════════════════ écoute du lecteur (les deux rôles)
  watchEngine() {
    if (this._watch) return;
    const e = this.engine;
    const fire = (c) => () => {
      if (this.role === 'host') { this.sendState(true); return; }
      if (this.role !== 'follow' || this.isOwn() || !this.last?.song) return;
      const v = this.app.view;
      if (v?.song?.id !== this.last.song) return;
      // le téléphone sert de télécommande : ce que tu fais ici, la tablette le fait
      if (c === 'play') this.send({ t: 'cmd', c: 'play', song: this.last.song, pos: e.currentTime });
      else if (c === 'pause') this.send({ t: 'cmd', c: 'pause', song: this.last.song, pos: e.currentTime });
      else if (c === 'seek') this.send({ t: 'cmd', c: 'seek', song: this.last.song, v: e.currentTime });
      else if (c === 'rate') this.send({ t: 'cmd', c: 'rate', song: this.last.song, v: e.rate });
    };
    this._watch = { play: fire('play'), pause: fire('pause'), seek: fire('seek'), rate: fire('rate'), time: () => this.role === 'host' && this.sendState() };
    for (const [k, f] of Object.entries(this._watch)) e.addEventListener(k, f);
    this._route = () => {
      if (this.role === 'host') setTimeout(() => this.sendState(true), 800);
      if (this.role !== 'follow') return;
      // un autre morceau choisi sur le téléphone : la tablette l'ouvre aussi
      const id = /^#\/play\/([^/?]+)/.exec(location.hash)?.[1];
      if (id && this.last?.song && id !== this.last.song && this._opening !== id && !this.isOwn()) this.send({ t: 'cmd', c: 'open', song: id });
      setTimeout(() => this.applyMaster(), 900);
    };
    addEventListener('hashchange', this._route);
  }

  stop(forget = false) {
    clearTimeout(this._helloT); clearTimeout(this._pingT); clearTimeout(this._connT);
    this.rv?.close(); this.rv = null;
    for (const p of this.peers.values()) p.pc.close();
    this.peers.clear();
    this.pc?.close(); this.pc = null; this.dc = null;
    const was = this.role;
    this.role = null; this.status = ''; this._tries = 0; this.last = null;
    this.applyMaster();
    if (was === 'host' && forget !== 'keep') this.app.setPref('liveHost', false);
    this.emit();
  }
}
