// MusiMix — messagerie entre invités (et avec l'administrateur).
//
// Pas de serveur : chaque personne range ses messages dans SON Google Drive, dans son dossier « partagé »
// (lisible par lien, comme les morceaux) : un fichier chat.json + les pièces jointes. Les autres le lisent.
// Tout est CHIFFRÉ de bout en bout : chaque message a sa clé, « emballée » pour chaque destinataire avec sa clé
// publique (ECDH P-256 → AES-GCM). Seuls les membres de la discussion peuvent lire le texte et les pièces jointes.
// La clé privée de chacun est gardée sur l'appareil et dans le dossier privé MusiMix de son Drive (pour ses
// autres appareils). Le message lui-même (toujours chiffré) part aussi tout de suite par ntfy.sh, avant même
// d'être rangé dans le Drive : il arrive en une seconde, même si le Drive de l'envoyeur doit être reconnecté.
// À l'ouverture de l'appli, les messages arrivés pendant qu'elle était fermée sont rattrapés (ntfy les garde 12 h) ;
// le Drive reste la copie de sûreté (vérification régulière tant que l'appli est ouverte).
//
// Discussions : « d:<a>:<b> » (deux personnes, empreintes triées) ou « g:<id du groupe> ».

import { db } from './db.js';
import * as A from './access.js';
import { SHARE_API_KEY } from './sync.js';

const API = 'https://www.googleapis.com/drive/v3';
const NTFY = 'https://ntfy.sh';
const MAX_FILE = 200 * 1024 * 1024;
const KEEP = 4000;
const pubURL = (path) => `${API}/${path}${path.includes('?') ? '&' : '?'}key=${SHARE_API_KEY}`;

// ───────────────────────────────────────────── petits outils ──
const te = new TextEncoder(), td = new TextDecoder();
export function b64(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const EC = { name: 'ECDH', namedCurve: 'P-256' };

export const directConv = (a, b) => 'd:' + [a, b].sort().join(':');
export const isGroupConv = (c) => c.startsWith('g:');
const topicFor = (h) => 'mmx-chat-' + String(h).slice(0, 32);

// ───────────────────────────────────────────── moteur ──
export class ChatHub extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.remote = new Map();   // h → { pub, recs, mod, fileId }
    this.pairKeys = new Map(); // h → CryptoKey (clé partagée avec cette personne)
    this.msgs = new Map();     // id → message déchiffré
    this.keys = null;
    this.me = null;
    this.dir = null;
    this.typing = new Map();   // conv → Map(h → jusqu'à quand)
    this.live = new Map();     // h → Map(id → rec) : messages reçus en direct, pas encore lus dans son Drive
    this.ready = false;
    this._busy = null;
  }

  get sync() { return this.app.sync; }

  /** Démarre (une fois) : annuaire, clés, messages gardés, écoute en direct, vérification régulière. */
  async start() {
    if (this._start) return this._start;
    this._start = (async () => {
      await this.loadDir();
      if (!this.me) return false;
      const cache = await db.get('chatRemote', null);
      if (cache) for (const [h, v] of Object.entries(cache)) this.remote.set(h, v);
      this.out = (await db.get('chatOut', [])) || [];
      this.seen = (await db.get('chatSeen', {})) || {};
      await this.loadKeys().catch((e) => console.warn('[messages] clés', e));
      await this.rebuild();
      this.ready = true;
      this.listen();
      this.refresh().catch(() => {});
      this._poll = setInterval(() => { if (document.visibilityState === 'visible') this.refresh().catch(() => {}); }, 40000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.refresh().catch(() => {}); });
      this.sync.addEventListener('change', () => { if (this.pendingOut()) this.publish().catch(() => {}); });
      return true;
    })();
    return this._start;
  }

  /** Personnes (avec moi) et groupes. */
  async loadDir() {
    const d = await A.directory();
    const isAdmin = !A.isGuest();
    let people = (d.people || []).map((p) => ({ h: p.h, n: p.n, c: p.c || p.o || null, admin: !!p.admin }));
    if (isAdmin) people = [{ h: d.me, n: 'Gabriel', c: this.sync.conf.shareFolder || null, admin: true }, ...people];
    else if (!people.some((p) => p.h === d.me)) people.push({ h: d.me, n: 'Moi', c: this.sync.conf.shareFolder || null });
    const meP = people.find((p) => p.h === d.me);
    if (meP && this.sync.conf.shareFolder) meP.c = this.sync.conf.shareFolder;
    this.me = d.me;
    this.dir = { people, groups: (d.groups || []).map((g) => ({ id: g.id, n: g.n, m: g.m || [], mine: !!g.mine, o: g.o || null })) };
    return this.dir;
  }

  person(h) { return this.dir?.people.find((p) => p.h === h) || null; }
  name(h) { return h === this.me ? 'Moi' : this.person(h)?.n || 'Quelqu’un'; }
  contacts() { return (this.dir?.people || []).filter((p) => p.h !== this.me); }

  /** Membres d'une discussion (empreintes). */
  members(conv) {
    if (isGroupConv(conv)) {
      const g = this.dir.groups.find((x) => 'g:' + x.id === conv);
      if (!g) return [];
      const s = new Set(g.m || []);
      // groupe fait par l'administrateur : il en fait partie
      if (!g.o) { const ad = this.dir.people.find((p) => p.admin)?.h; if (ad) s.add(ad); }
      return [...s];
    }
    return conv.slice(2).split(':');
  }
  convName(conv) {
    if (isGroupConv(conv)) return this.dir.groups.find((g) => 'g:' + g.id === conv)?.n || 'Groupe';
    const o = this.members(conv).find((h) => h !== this.me) || this.me;
    return this.name(o);
  }
  convOther(conv) { return isGroupConv(conv) ? null : this.members(conv).find((h) => h !== this.me) || this.me; }
  inConv(conv) { return this.members(conv).includes(this.me); }

  // ───────────────────────────── clés ──
  async loadKeys() {
    const LSK = 'mmx-chat-keys-' + this.me;
    try { const k = JSON.parse(localStorage.getItem(LSK) || 'null'); if (k?.pub && k?.priv) return this.setKeys(k); } catch { /* */ }
    if (!this.sync.enabled || !this.sync.tokenValid()) return null;
    const s = this.sync;
    const folder = await s.folder();
    const q = encodeURIComponent(`'${folder}' in parents and name='cle-messages.json' and trashed=false`);
    const r = await s.api(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
    let k = null;
    if (r.files[0]) k = await s.api(`${API}/files/${r.files[0].id}?alt=media`).catch(() => null);
    if (!k?.pub) {
      const g = await crypto.subtle.generateKey(EC, true, ['deriveKey']);
      k = { pub: await crypto.subtle.exportKey('jwk', g.publicKey), priv: await crypto.subtle.exportKey('jwk', g.privateKey) };
      await s.putSmall({ name: 'cle-messages.json', folder, appProperties: { kind: 'chatkey' }, data: JSON.stringify(k) });
    }
    try { localStorage.setItem(LSK, JSON.stringify(k)); } catch { /* */ }
    return this.setKeys(k);
  }
  async setKeys(k) {
    this.keys = { pub: k.pub, privKey: await crypto.subtle.importKey('jwk', k.priv, EC, false, ['deriveKey']) };
    this.pairKeys.clear();
    return this.keys;
  }
  async pairKey(h) {
    if (this.pairKeys.has(h)) return this.pairKeys.get(h);
    const pub = h === this.me ? this.keys?.pub : this.remote.get(h)?.pub;
    if (!pub || !this.keys) return null;
    const p = (async () => {
      const k = await crypto.subtle.importKey('jwk', pub, EC, false, []);
      return crypto.subtle.deriveKey({ name: 'ECDH', public: k }, this.keys.privKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
    this.pairKeys.set(h, p);
    return p;
  }
  canWrite() { return !!this.keys; }
  /** Personnes de la discussion qui n'ont pas encore ouvert les messages (pas de clé connue). */
  missingKeys(conv) { return this.members(conv).filter((h) => h !== this.me && !this.remote.get(h)?.pub); }

  // ───────────────────────────── lecture ──
  /** Relit les boîtes qui ont changé (toutes, ou une seule personne). */
  async refresh(only = null) {
    if (this._busy) { this._again = true; return this._busy; }
    this._busy = (async () => {
      await this.loadDir();
      const ppl = this.dir.people.filter((p) => p.c && (!only || p.h === only));
      let changed = false;
      await Promise.all(ppl.map(async (p) => {
        try {
          const q = encodeURIComponent(`'${p.c}' in parents and name='chat.json' and trashed=false`);
          const r = await fetch(pubURL(`files?q=${q}&fields=files(id,modifiedTime)&supportsAllDrives=true`));
          if (!r.ok) return;
          const f = (await r.json()).files?.[0];
          if (!f) return;
          const old = this.remote.get(p.h);
          if (old && old.mod === f.modifiedTime && old.fileId === f.id) return;
          const j = await fetch(pubURL(`files/${f.id}?alt=media`)).then((x) => (x.ok ? x.json() : null));
          if (!j || j.format !== 'musimix-chat-1') return;
          if (old?.pub && JSON.stringify(old.pub) !== JSON.stringify(j.pub)) this.pairKeys.delete(p.h);
          this.remote.set(p.h, { pub: j.pub, recs: j.msgs || [], mod: f.modifiedTime, fileId: f.id });
          const lv = this.live.get(p.h);
          if (lv) for (const x of j.msgs || []) if ((x.ed || x.at) >= (lv.get(x.id)?.ed || lv.get(x.id)?.at || Infinity)) lv.delete(x.id);
          changed = true;
        } catch (e) { console.warn('[messages] lecture', p.n, e); }
      }));
      if (changed) {
        await db.set('chatRemote', Object.fromEntries(this.remote));
        await this.rebuild();
        // une personne vient d'ouvrir les messages : on lui « emballe » les clés des messages qu'elle n'avait pas
        if (this.out.some((o) => o.kraw && o.to?.some((h) => !o.rec.k[h] && this.remote.get(h)?.pub))) this.publish().catch(() => {});
      }
    })();
    try { await this._busy; } finally { this._busy = null; }
    if (this._again) { this._again = false; return this.refresh(); }
  }

  /** Déchiffre tout ce qui est lisible et refait la liste des messages. */
  async rebuild() {
    if (!this.keys) { this.msgs.clear(); this.emit(); return; }
    const all = [];
    const mine = new Map(this.out.map((o) => [o.rec.id, o]));
    // mes messages : ceux de cet appareil d'abord (même pas encore envoyés), puis ceux de mes autres appareils
    const sources = [[this.me, this.out.map((o) => o.rec)], ...[...this.remote.entries()].map(([h, v]) => [h, v.recs])];
    for (const [h, l] of this.live) if (l.size) sources.push([h, [...l.values()]]);
    const seenIds = new Set();
    for (const [h, recs] of sources) {
      for (const rec of recs || []) {
        if (seenIds.has(rec.id)) continue;
        if (!rec.k?.[this.me]) continue;
        seenIds.add(rec.id);
        const cached = this._dec?.get(rec.id);
        if (cached && cached.sig === (rec.ed || rec.at)) { cached.m.pending = (!!mine.get(rec.id)?.pending && !mine.get(rec.id)?.live); all.push(cached.m); continue; }
        try {
          let kraw = mine.get(rec.id)?.kraw ? unb64(mine.get(rec.id).kraw) : null;
          if (!kraw) {
            const pk = await this.pairKey(h);
            if (!pk) continue;
            const w = rec.k[this.me];
            kraw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv) }, pk, unb64(w.c)));
          }
          const ck = await crypto.subtle.importKey('raw', kraw, 'AES-GCM', false, ['decrypt']);
          const body = JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, ck, unb64(rec.d))));
          const m = { ...body, id: rec.id, at: rec.at, from: h, ck, kraw: b64(kraw), pending: (!!mine.get(rec.id)?.pending && !mine.get(rec.id)?.live) };
          (this._dec ||= new Map()).set(rec.id, { sig: rec.ed || rec.at, m });
          all.push(m);
        } catch { /* pas pour moi, ou abîmé */ }
      }
    }
    // marques : modifications, suppressions, réactions, lu
    const msgs = new Map(), edits = new Map(), dels = new Set(), rx = new Map(), reads = new Map();
    for (const m of all.sort((a, b) => a.at - b.at)) {
      if (m.del) { dels.add(m.del + '|' + m.from); continue; }
      if (m.edit) { edits.set(m.edit + '|' + m.from, m); continue; }
      if (m.rx) { const k = m.rx; if (!rx.has(k)) rx.set(k, new Map()); if (m.e) rx.get(k).set(m.from, m.e); else rx.get(k).delete(m.from); continue; }
      if (m.read) { const k = m.conv; if (!reads.has(k)) reads.set(k, new Map()); const r = reads.get(k); if ((r.get(m.from) || 0) < m.read) r.set(m.from, m.read); continue; }
      if (m.conv) msgs.set(m.id, { ...m });
    }
    for (const [id, m] of msgs) {
      if (dels.has(id + '|' + m.from)) { msgs.delete(id); continue; }
      const e = edits.get(id + '|' + m.from);
      if (e) { m.text = e.text; m.edited = e.at; }
      m.rx = rx.get(id) ? Object.fromEntries(rx.get(id)) : null;
    }
    this.msgs = msgs;
    this.reads = reads;
    // mes lectures faites sur un autre appareil
    for (const [conv, r] of reads) { const t = r.get(this.me) || 0; if (t > (this.seen[conv] || 0)) this.seen[conv] = t; }
    this.emit();
  }

  emit() { this.dispatchEvent(new Event('change')); }

  /** Messages d'une discussion, du plus ancien au plus récent. */
  thread(conv) { return [...this.msgs.values()].filter((m) => m.conv === conv).sort((a, b) => a.at - b.at); }

  /** Discussions : toutes celles où il y a des messages, plus les groupes dont je fais partie. */
  convs() {
    const map = new Map();
    for (const m of this.msgs.values()) {
      const c = map.get(m.conv) || { conv: m.conv, last: null, unread: 0 };
      if (!c.last || m.at > c.last.at) c.last = m;
      if (m.from !== this.me && m.at > (this.seen[m.conv] || 0)) c.unread++;
      map.set(m.conv, c);
    }
    for (const g of this.dir?.groups || []) if (this.inConv('g:' + g.id) && !map.has('g:' + g.id)) map.set('g:' + g.id, { conv: 'g:' + g.id, last: null, unread: 0 });
    return [...map.values()].filter((c) => this.inConv(c.conv)).sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0) || this.convName(a.conv).localeCompare(this.convName(b.conv), 'fr'));
  }
  unreadTotal() { return this.convs().reduce((s, c) => s + c.unread, 0); }

  /** Qui a lu jusqu'où (pour « Vu »). */
  readBy(conv, at) {
    const r = this.reads?.get(conv);
    if (!r) return [];
    return [...r.entries()].filter(([h, t]) => h !== this.me && t >= at).map(([h]) => h);
  }

  async markRead(conv) {
    const last = this.thread(conv).filter((m) => m.from !== this.me).pop();
    const t = last?.at || 0;
    if (!t || t <= (this.seen[conv] || 0)) return;
    this.seen[conv] = t;
    await db.set('chatSeen', this.seen);
    this.emit();
    clearTimeout(this._readT);
    this._readT = setTimeout(() => this.send(conv, { read: t }, { quiet: true }).catch(() => {}), 1500);
  }

  // ───────────────────────────── envoi ──
  /**
   * Nouveau message (texte, pièces jointes, réponse) ou marque (edit, del, rx, read).
   * Les pièces jointes sont préparées et chiffrées ici, puis envoyées avec la boîte.
   */
  async send(conv, body, { files = [], quiet = false, onProgress } = {}) {
    if (!this.keys) await this.loadKeys();
    if (!this.keys) throw new Error('Connecte Google Drive pour envoyer des messages.');
    const kraw = crypto.getRandomValues(new Uint8Array(32));
    const ck = await crypto.subtle.importKey('raw', kraw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const att = [];
    for (const [i, f] of files.entries()) {
      onProgress?.(`Préparation ${i + 1}/${files.length}…`);
      const p = await prepareFile(f);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const enc = new Blob([await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, ck, await p.blob.arrayBuffer())], { type: 'application/octet-stream' });
      const bid = await db.putBlob(enc);
      att.push({ n: p.name, t: p.type, s: p.blob.size, iv: b64(iv), th: p.thumb || null, w: p.w || 0, h: p.h || 0, dur: p.dur || 0, local: bid });
    }
    const payload = { ...body, conv, ...(att.length ? { att } : {}) };
    const id = rid();
    const at = Date.now();
    const to = this.members(conv);
    const rec = { id, at, k: {}, iv: '', d: '' };
    const o = { rec, kraw: b64(kraw), to, payload, pending: true, conv };
    // une seule marque « lu » par discussion, une seule réaction par message
    if (body.read) this.out = this.out.filter((x) => !(x.payload?.read && x.conv === conv));
    if (body.rx) this.out = this.out.filter((x) => !(x.payload?.rx === body.rx));
    this.out.push(o);
    await this.seal(o);
    await this.saveOut();
    await this.rebuild();
    if (!quiet) this.emit();
    const live = !att.length && this.pingRec(o); // tout de suite, sans attendre le Drive
    if (live) { o.live = true; await this.saveOut(); await this.rebuild(); }
    // parti en direct chez tout le monde : le Drive (copie de sûreté) suivra dès qu'il sera reconnecté
    await this.publish({ onProgress }).catch((e) => { console.warn('[messages] envoi', e); if (!quiet && !live) throw e; });
    return id;
  }

  /** Chiffre le contenu et emballe la clé pour chaque membre dont la clé est connue. */
  async seal(o) {
    const kraw = unb64(o.kraw);
    const ck = await crypto.subtle.importKey('raw', kraw, 'AES-GCM', false, ['encrypt']);
    if (!o.rec.d) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      o.rec.iv = b64(iv);
      o.rec.d = b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, ck, te.encode(JSON.stringify(o.payload))));
    }
    for (const h of o.to) {
      if (o.rec.k[h]) continue;
      const pk = await this.pairKey(h);
      if (!pk) continue;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      o.rec.k[h] = { iv: b64(iv), c: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, pk, kraw)) };
    }
  }

  pendingOut() { return this.out?.some((o) => o.pending); }
  async saveOut() {
    if (this.out.length > KEEP) this.out = this.out.slice(-KEEP);
    await db.set('chatOut', this.out);
  }

  /** Envoie ma boîte : pièces jointes en attente, puis chat.json (fusionné avec mes autres appareils), puis le signal. */
  async publish({ onProgress } = {}) {
    if (this._pub) { this._pubAgain = true; return this._pub; }
    this._pub = (async () => {
      const s = this.sync;
      if (!s.enabled || !s.tokenValid()) throw new Error('Google Drive n’est pas connecté : le message partira dès qu’il le sera.');
      const folder = await s.shareFolder(true);
      if (A.setOut(folder)) A.sendReport({ force: true });
      // pièces jointes
      let changedPayload = false;
      for (const o of this.out) {
        for (const a of o.payload?.att || []) {
          if (a.f || !a.local) continue;
          const blob = await db.getBlob(a.local);
          if (!blob) continue;
          onProgress?.(`Envoi de « ${a.n} »…`);
          const f = await s.putAudio({ name: `pj-${o.rec.id}-${Math.random().toString(36).slice(2, 6)}`, folder, appProperties: { kind: 'chatfile', mid: o.rec.id }, blob });
          a.f = f.id;
          await db.deleteBlob(a.local).catch(() => {});
          delete a.local;
          changedPayload = true;
          o.rec.d = ''; // à rechiffrer avec l'identifiant du fichier
          o.rec.k = {};
          o.rec.ed = Date.now();
          o._liveAtt = true;
        }
      }
      for (const o of this.out) await this.seal(o);
      if (changedPayload) await this.saveOut();
      // fusion avec ce que mes autres appareils ont publié
      const q = encodeURIComponent(`'${folder}' in parents and name='chat.json' and trashed=false`);
      const r = await s.api(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
      const fileId = r.files[0]?.id || null;
      let others = [];
      if (fileId) {
        const cur = await s.api(`${API}/files/${fileId}?alt=media`).catch(() => null);
        const mineIds = new Set(this.out.map((o) => o.rec.id));
        const gone = new Set(this._gone || []);
        others = (cur?.msgs || []).filter((x) => !mineIds.has(x.id) && !gone.has(x.id));
      }
      const msgs = [...others, ...this.out.filter((o) => o.rec.d).map((o) => o.rec)].sort((a, b) => a.at - b.at).slice(-KEEP);
      const data = JSON.stringify({ format: 'musimix-chat-1', from: this.me, pub: this.keys.pub, at: Date.now(), msgs });
      await s.putSmall({ fileId, name: 'chat.json', folder, appProperties: { kind: 'chat' }, data });
      const to = new Set();
      for (const o of this.out) if (o.pending) { o.pending = false; for (const h of o.to) to.add(h); }
      await this.saveOut();
      onProgress?.('');
      await this.rebuild();
      for (const h of to) this.ping(h, { f: this.me });
      for (const o of this.out) if (o._liveAtt) { delete o._liveAtt; this.pingRec(o); }
    })();
    try { await this._pub; } finally { this._pub = null; }
    if (this._pubAgain) { this._pubAgain = false; return this.publish({ onProgress }); }
  }

  async edit(m, text) { if (m.from !== this.me) return; await this.send(m.conv, { edit: m.id, text: String(text).slice(0, 8000) }); }
  async react(m, e) { await this.send(m.conv, { rx: m.id, e: e || '' }, { quiet: true }); }
  async remove(m) {
    if (m.from !== this.me) return;
    const o = this.out.find((x) => x.rec.id === m.id);
    // pièces jointes : supprimées du Drive
    for (const a of m.att || []) if (a.f) await this.sync.api(`${API}/files/${a.f}`, { method: 'DELETE' }, 'none').catch(() => {});
    if (o) this.out = this.out.filter((x) => x !== o);
    (this._gone ||= []).push(m.id);
    await this.send(m.conv, { del: m.id });
  }

  // ───────────────────────────── pièces jointes ──
  /** Fichier d'une pièce jointe, déchiffré (gardé pour la session). */
  async attachment(m, a) {
    this._files ||= new Map();
    const key = a.f || a.local;
    if (this._files.has(key)) return this._files.get(key);
    const p = (async () => {
      let enc;
      if (a.local) enc = await db.getBlob(a.local);
      else {
        const r = await fetch(pubURL(`files/${a.f}?alt=media`));
        if (!r.ok) throw new Error('Pièce jointe introuvable');
        enc = await r.blob();
      }
      const ck = m.ck || await crypto.subtle.importKey('raw', unb64(m.kraw), 'AES-GCM', false, ['decrypt']);
      const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(a.iv) }, ck, await enc.arrayBuffer());
      return new Blob([buf], { type: a.t || 'application/octet-stream' });
    })();
    this._files.set(key, p);
    p.catch(() => this._files.delete(key));
    return p;
  }

  // ───────────────────────────── en direct ──
  listen() {
    if (this.es || !this.me) return;
    try {
      const LSE = 'mmx-chat-since-' + this.me;
      let since = '12h';
      try { const v = localStorage.getItem(LSE); if (v) since = v; } catch { /* */ }
      this.es = new EventSource(`${NTFY}/${topicFor(this.me)}/sse?since=${encodeURIComponent(since)}`);
      this.es.onmessage = (ev) => {
        let d = null, e = null;
        try { e = JSON.parse(ev.data); d = JSON.parse(e.message || '{}'); } catch { return; }
        if (e?.id) try { localStorage.setItem(LSE, e.id); } catch { /* */ }
        if (!d?.f) return;
        const old = e?.time && Date.now() / 1000 - e.time > 20; // rattrapé à l'ouverture
        if (d.r) { this.takeLive(d.f, d.r); return; }
        if (old) { this.refresh(d.f).catch(() => {}); return; }
        if (d.t) {
          if (d.f === this.me) return;
          if (!this.typing.has(d.t)) this.typing.set(d.t, new Map());
          this.typing.get(d.t).set(d.f, Date.now() + 6000);
          this.dispatchEvent(new CustomEvent('typing', { detail: d.t }));
          return;
        }
        if (d.f === this.me && !this.pendingOut()) { this.refresh(this.me).catch(() => {}); return; }
        setTimeout(() => this.refresh(d.f).catch(() => {}), 600);
      };
    } catch (e) { console.warn('[messages] direct', e); }
  }
  ping(h, obj) { fetch(`${NTFY}/${topicFor(h)}`, { method: 'POST', body: JSON.stringify(obj) }).catch(() => {}); }
  /** Envoie le message chiffré directement à chaque membre dont la clé est connue (le Drive suit). */
  pingRec(o) {
    let all = true;
    for (const h of o.to) {
      if (h === this.me) continue;
      if (!o.rec.k[h] || !o.rec.d) { all = false; continue; }
      const rec = { ...o.rec, k: { [h]: o.rec.k[h] } };
      const body = JSON.stringify({ f: this.me, r: rec });
      if (body.length < 3800) this.ping(h, JSON.parse(body)); else { all = false; this.ping(h, { f: this.me }); }
    }
    // mes autres appareils
    if (o.rec.k[this.me] && o.rec.d) { const b = JSON.stringify({ f: this.me, r: { ...o.rec, k: { [this.me]: o.rec.k[this.me] } } }); if (b.length < 3800) this.ping(this.me, JSON.parse(b)); }
    return all;
  }
  /** Message reçu en direct : déchiffrable seulement avec la clé partagée avec l'envoyeur (impossible à imiter). */
  async takeLive(h, rec) {
    if (!rec?.id || !rec.d || !rec.k?.[this.me]) return;
    if (h === this.me && this.out.some((o) => o.rec.id === rec.id)) return; // envoyé d'ici
    if (h !== this.me && !this.remote.get(h)?.pub) { this.refresh(h).catch(() => {}); return; } // clé pas encore connue : on lit son Drive
    const known = h === this.me ? null : this.remote.get(h)?.recs?.find((x) => x.id === rec.id);
    if (known && (known.ed || known.at) >= (rec.ed || rec.at)) return;
    if (!this.live.has(h)) this.live.set(h, new Map());
    const l = this.live.get(h), cur = l.get(rec.id);
    if (cur && (cur.ed || cur.at) >= (rec.ed || rec.at)) return;
    l.set(rec.id, rec);
    clearTimeout(this._liveT);
    this._liveT = setTimeout(() => this.rebuild().catch(() => {}), 50);
  }
  /** « … écrit » : signalé au plus toutes les 4 s. */
  typingNow(conv) {
    if (Date.now() - (this._typAt || 0) < 4000) return;
    this._typAt = Date.now();
    for (const h of this.members(conv)) if (h !== this.me) this.ping(h, { f: this.me, t: conv });
  }
  whoTypes(conv) {
    const m = this.typing.get(conv);
    if (!m) return [];
    const now = Date.now();
    return [...m.entries()].filter(([, t]) => t > now).map(([h]) => h);
  }
}

// ───────────────────────────────────────────── préparation des fichiers ──
/** Photos : réduites (2560 px) ; vignette pour toutes les images et vidéos. */
async function prepareFile(file) {
  if (file.size > MAX_FILE) throw new Error(`« ${file.name} » est trop lourd (200 Mo au plus).`);
  const type = file.type || guessType(file.name);
  const out = { blob: file, name: file.name || 'fichier', type };
  try {
    if (/^image\/(jpeg|png|webp|heic|heif|bmp)$/.test(type)) {
      const bmp = await createImageBitmap(file);
      const big = Math.max(bmp.width, bmp.height);
      out.w = bmp.width; out.h = bmp.height;
      if (big > 2560 || (file.size > 1.5e6 && type !== 'image/png')) {
        const k = Math.min(1, 2560 / big);
        out.blob = await toBlob(bmp, Math.round(bmp.width * k), Math.round(bmp.height * k), 'image/jpeg', 0.86);
        out.type = 'image/jpeg'; out.w = Math.round(bmp.width * k); out.h = Math.round(bmp.height * k);
        out.name = out.name.replace(/\.\w+$/, '') + '.jpg';
      }
      out.thumb = await thumbOf(bmp);
      bmp.close?.();
    } else if (type === 'image/gif') {
      const bmp = await createImageBitmap(file); out.w = bmp.width; out.h = bmp.height; out.thumb = await thumbOf(bmp);
    } else if (type.startsWith('video/')) {
      const v = await videoFrame(file);
      if (v) { out.thumb = v.thumb; out.w = v.w; out.h = v.h; out.dur = v.dur; }
    } else if (type.startsWith('audio/')) {
      out.dur = await mediaDuration(file);
    }
  } catch (e) { console.warn('[messages] aperçu', e); }
  return out;
}
function guessType(n = '') {
  const e = n.toLowerCase().split('.').pop();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', pdf: 'application/pdf', txt: 'text/plain', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip' }[e] || 'application/octet-stream';
}
async function toBlob(src, w, h, type, q) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, 0, 0, w, h);
  return new Promise((res) => c.toBlob(res, type, q));
}
async function thumbOf(src) {
  const W = src.width || src.videoWidth, H = src.height || src.videoHeight;
  const k = Math.min(1, 420 / Math.max(W, H));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.62);
}
function videoFrame(file) {
  return new Promise((res) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    let done = false;
    const end = (x) => { if (done) return; done = true; URL.revokeObjectURL(url); res(x); };
    v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = url;
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); };
    v.onseeked = async () => { try { end({ thumb: await thumbOf(v), w: v.videoWidth, h: v.videoHeight, dur: v.duration || 0 }); } catch { end(null); } };
    v.onerror = () => end(null);
    setTimeout(() => end(null), 8000);
  });
}
function mediaDuration(file) {
  return new Promise((res) => {
    const a = document.createElement('audio'); const url = URL.createObjectURL(file);
    a.preload = 'metadata'; a.src = url;
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); res(a.duration || 0); };
    a.onerror = () => { URL.revokeObjectURL(url); res(0); };
    setTimeout(() => res(0), 5000);
  });
}
