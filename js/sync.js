// MusiMix — synchronisation automatique par Google Drive.
//
// Dans le Drive : un dossier « MusiMix » créé par l'appli (droit drive.file : l'appli ne voit
// que ce qu'elle a créé elle-même), avec :
//   morceau-<id>.json   la fiche d'un morceau (paroles, accords, mixage…), appProperties {sid, upd, del}
//   audio-<blobId>      une piste audio (jamais modifiée : téléversée une seule fois), appProperties {bid}
//   setlists.json       toutes les setlists + les setlists supprimées
// Règle : pour chaque morceau, la version la plus récente gagne (updatedAt, ou date de suppression).
//
// Connexion : OAuth Google « implicite » par redirection (pas de serveur). Le jeton dure 1 h ;
// quand il a expiré, un aller-retour éclair chez Google le renouvelle sans rien demander : à
// l'ouverture de l'appli, et aussi quand on revient dessus ou qu'une synchro attend, à condition
// de ne rien interrompre (pas de lecture, pas d'écran de travail ouvert). Au plus une fois par 10 min.

import { db, dbEvents } from './db.js';
import { mergeSeparations } from './songs.js';

// Identifiant client OAuth (Google Cloud → Identifiants). Peut aussi être collé dans Réglages.
// Clé de lecture publique (restreinte à ce site et à l'API Drive) : lire un dossier partagé sans connexion.
// fichiers d'un morceau à faire voyager : pistes audio + partition (Guitar Pro / MusicXML)
const blobsOf = (s) => [...(s?.stems || []), ...(s?.score?.blobId ? [{ blobId: s.score.blobId, mime: s.score.mime }] : []), ...(s?.midi?.blobId ? [{ blobId: s.midi.blobId, mime: 'audio/midi' }] : [])];

// synchro privée : aussi les versions gardées de la séparation (Rapide / Max / Pro)
const allBlobsOf = (s) => [...blobsOf(s), ...(s?.sepVersions || []).flatMap((v) => v.stems || [])];
const usesBlob = (s, id) => allBlobsOf(s).some((x) => x.blobId === id);

export const SHARE_API_KEY = 'AIzaSyDbsxDD9xwbEAi6WMmRBzEu4nWWuGbab80';

export const DEFAULT_CLIENT_ID = '408370398326-3l1jrt7rhtd1sp3isfe55br0t1shp6am.apps.googleusercontent.com';

const SCOPE = 'https://www.googleapis.com/auth/drive.file email';
const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
const LS = 'musimix-gdrive';
const NOSCOPE = 'L’accès à Google Drive n’a pas été coché : reconnecte-toi et coche la case « Google Drive » sur l’écran de Google.';

const lsGet = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } };
const lsSet = (o) => { try { localStorage.setItem(LS, JSON.stringify(o)); } catch { /* */ } };

export class Sync extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.state = 'off';        // off | idle | syncing | error | reconnect | noconfig
    this.message = '';
    this.running = null;
    this.again = false;
    this.timer = null;
  }

  get conf() { return lsGet(); }
  get enabled() { return !!this.conf.enabled; }
  get email() { return this.conf.email || ''; }
  get lastSync() { return this.conf.last || 0; }

  async clientId() { return ((await this.app.prefs()).gdriveClientId || DEFAULT_CLIENT_ID || '').trim(); }

  set(state, message = '') { this.state = state; this.message = message; this.dispatchEvent(new Event('change')); }

  tokenValid() { const c = this.conf; return !!c.token && c.exp > Date.now() + 60_000; }

  /**
   * À appeler au tout début du démarrage, avant la navigation : récupère le jeton renvoyé par
   * Google dans l'adresse (#access_token=…) et remet l'adresse de départ. Renvoie true si
   * l'appli part chez Google pour renouveler le jeton (ne rien afficher dans ce cas).
   */
  async boot() {
    const h = location.hash;
    if (/[#&](access_token|error)=/.test(h) && /state=/.test(h)) {
      const p = new URLSearchParams(h.slice(1));
      let st = {};
      try { st = JSON.parse(p.get('state') || '{}'); } catch { /* */ }
      const c = this.conf;
      if (st.n && st.n === c.nonce) {
        if (p.get('access_token') && !/drive\.file/.test(p.get('scope') || '')) {
          // case « Google Drive » décochée sur l'écran de Google
          c.token = ''; c.exp = 0; c.enabled = true; c.reconnect = true; c.noscope = true;
          lsSet(c);
        } else if (p.get('access_token')) {
          c.noscope = false;
          c.token = p.get('access_token');
          c.exp = Date.now() + (+p.get('expires_in') || 3600) * 1000;
          c.enabled = true;
          c.reconnect = false;
          lsSet(c);
          if (!c.email) this.fetchEmail();
        } else {
          c.reconnect = true;  // prompt=none refusé : il faudra toucher « Reconnecter »
          lsSet(c);
        }
      }
      history.replaceState(null, '', location.pathname + (st.r || '#/'));
    }
    dbEvents.addEventListener('change', () => this.schedule());
    window.addEventListener('online', () => this.schedule(500));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (this.enabled && !this.tokenValid() && this.renewSilently()) return;
      this.schedule(1500);
    });
    if (!this.enabled) { this.set('off'); return false; }
    if (!(await this.clientId())) { this.set('noconfig'); return false; }
    if (this.tokenValid()) { this.schedule(800); return false; }
    // jeton expiré : renouvellement silencieux (au démarrage, rien ne peut être interrompu)
    if (this.renewSilently({ atBoot: true })) return true;
    this.set('reconnect', this.conf.noscope ? NOSCOPE : 'Touche pour reprendre la synchro');
    return false;
  }

  /**
   * Renouvelle le jeton sans rien demander (aller-retour éclair chez Google), si c'est sans risque :
   * en ligne, appli visible, rien en lecture, sur un écran sans travail en cours, et pas déjà tenté
   * dans les 10 dernières minutes (évite une boucle si Google refuse). Renvoie true si on part.
   */
  renewSilently({ atBoot = false } = {}) {
    const c = this.conf;
    if (!this.enabled || c.reconnect || !navigator.onLine) return false;
    if (Date.now() - (c.tryAt || 0) < 10 * 60_000) return false;
    if (!atBoot) {
      if (document.visibilityState !== 'visible') return false;
      if (this.app.engine?.playing) return false;
      // seulement depuis l'accueil, la bibliothèque, les setlists ou les réglages
      const h = (location.hash || '#/').split('?')[0];
      if (!/^#\/?(library|setlists|settings)?$/.test(h)) return false;
      if (document.querySelector('dialog[open]')) return false;
    }
    c.tryAt = Date.now(); lsSet(c);
    this.connect({ silent: true }).catch(() => {});
    return true;
  }

  /** Part chez Google (page entière) ; revient sur l'appli avec le jeton. */
  async connect({ silent = false } = {}) {
    const id = await this.clientId();
    if (!id) { this.set('noconfig'); throw new Error('Identifiant Google manquant (Réglages → Synchronisation).'); }
    const c = this.conf;
    c.nonce = Math.random().toString(36).slice(2);
    lsSet(c);
    const q = new URLSearchParams({
      client_id: id,
      redirect_uri: location.origin + location.pathname,
      response_type: 'token',
      scope: SCOPE,
      include_granted_scopes: 'true',
      state: JSON.stringify({ n: c.nonce, r: location.hash && !/access_token|error=/.test(location.hash) ? location.hash : '#/' }),
    });
    // Écran d'accord de Google seulement la toute première fois (ou si la case Drive avait été
    // décochée) ; sinon Google reconnaît le compte et revient tout seul, sans « Continuer ».
    if (silent) q.set('prompt', 'none');
    else if (!c.email || c.noscope) q.set('prompt', 'consent');
    if (c.email) q.set('login_hint', c.email);
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  }

  disconnect() {
    const c = this.conf;
    if (c.token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(c.token), { method: 'POST' }).catch(() => {});
    lsSet({});
    this.set('off');
  }

  async fetchEmail() {
    try {
      const r = await this.api('https://www.googleapis.com/oauth2/v3/userinfo');
      const c = this.conf; c.email = r.email || ''; lsSet(c); this.dispatchEvent(new Event('change'));
    } catch { /* */ }
  }

  schedule(ms = 4000) {
    if (!this.enabled) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), ms);
  }

  /** Lance une synchro (ou en programme une autre si une est en cours). */
  async run() {
    if (!this.enabled) return;
    if (this.running) { this.again = true; return this.running; }
    if (!navigator.onLine) { this.set('idle', 'Hors ligne : synchro à la reconnexion'); return; }
    if (!this.tokenValid()) {
      if (this.renewSilently()) return;
      this.set('reconnect', this.conf.noscope ? NOSCOPE : 'Touche pour reprendre la synchro'); return;
    }
    this.running = this.pass().then(
      (n) => {
        const c = this.conf; c.last = Date.now(); lsSet(c);
        const f = this.failed || [];
        if (f.length) {
          const quota = f.some((x) => x.quota);
          this.set('error', quota ? `Plus assez de place sur cet appareil : ${f.length} morceau${f.length > 1 ? 'x' : ''} pas reçu${f.length > 1 ? 's' : ''}` : `${f.length} morceau${f.length > 1 ? 'x' : ''} pas encore synchronisé${f.length > 1 ? 's' : ''} (${f[0].msg}) : nouvel essai dans 2 min`);
          this.schedule(120_000);
        } else this.set('idle', n ? `${n} changement${n > 1 ? 's' : ''} synchronisé${n > 1 ? 's' : ''}` : '');
        if (n) this.dispatchEvent(new Event('pulled'));
      },
      (e) => {
        console.warn('[sync]', e);
        if (e.status === 401 || /insufficient/i.test(e.message)) {
          const c = this.conf; c.exp = 0; c.noscope = e.status !== 401; c.reconnect = c.noscope; lsSet(c);
          if (!c.noscope && this.renewSilently()) return;
          this.set('reconnect', c.noscope ? NOSCOPE : 'Touche pour reprendre la synchro');
        }
        else this.set('error', e.message || 'Erreur de synchro');
      },
    ).finally(() => {
      this.running = null;
      if (this.again) { this.again = false; this.schedule(1000); } else if (this.deferred) this.schedule(30_000);
    });
    return this.running;
  }

  // ───────────────────────────────────────────── Drive ──

  async api(url, opts = {}, kind = 'json') {
    const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + this.conf.token, ...(opts.headers || {}) } });
    if (!r.ok) {
      let msg = `Google Drive : erreur ${r.status}`;
      try { const j = await r.json(); if (j.error?.message) msg += ' – ' + j.error.message; } catch { /* */ }
      const err = new Error(msg); err.status = r.status; throw err;
    }
    if (kind === 'none' || r.status === 204) return null;
    return kind === 'blob' ? r.blob() : r.json();
  }

  async folder() {
    const c = this.conf;
    if (c.folder) {
      try { const f = await this.api(`${API}/files/${c.folder}?fields=id,trashed`); if (!f.trashed) return c.folder; } catch (e) { if (e.status !== 404) throw e; }
    }
    const q = encodeURIComponent("name='MusiMix' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const r = await this.api(`${API}/files?q=${q}&fields=files(id)&spaces=drive&orderBy=createdTime`);
    const id = r.files[0]?.id || (await this.api(`${API}/files?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'MusiMix', mimeType: 'application/vnd.google-apps.folder' }),
    })).id;
    const c2 = this.conf; c2.folder = id; lsSet(c2);
    return id;
  }

  async listAll(folder) {
    const out = [];
    let page = '';
    do {
      const q = encodeURIComponent(`'${folder}' in parents and trashed=false`);
      const r = await this.api(`${API}/files?q=${q}&fields=nextPageToken,files(id,name,appProperties)&pageSize=1000&spaces=drive${page ? '&pageToken=' + page : ''}`);
      out.push(...r.files);
      page = r.nextPageToken || '';
    } while (page);
    return out;
  }

  /** Crée (fileId absent) ou remplace un fichier ; petits fichiers : envoi en une fois. */
  async putSmall({ fileId, name, folder, appProperties, data }) {
    const meta = fileId ? { appProperties } : { name, parents: [folder], appProperties, mimeType: 'application/json' };
    const b = 'musimix' + Math.random().toString(36).slice(2);
    const body = new Blob([
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${b}\r\nContent-Type: application/json\r\n\r\n`, data, `\r\n--${b}--`,
    ]);
    return this.api(`${UP}/files${fileId ? '/' + fileId : ''}?uploadType=multipart&fields=id`, {
      method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body,
    });
  }

  /** Téléversement d'un fichier audio (envoi « reprenable », pour les gros fichiers). */
  async putAudio({ name, folder, appProperties, blob }) {
    const r = await fetch(`${UP}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this.conf.token, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' },
      body: JSON.stringify({ name, parents: [folder], appProperties, mimeType: blob.type || 'application/octet-stream' }),
    });
    if (!r.ok) { const e = new Error(`Google Drive : envoi refusé (${r.status})`); e.status = r.status; throw e; }
    const loc = r.headers.get('Location');
    const up = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    if (!up.ok) { const e = new Error(`Google Drive : envoi audio interrompu (${up.status})`); e.status = up.status; throw e; }
    return up.json();
  }

  /** Télécharge les pistes d'un morceau qui manquent ici. */
  async fetchBlobs(S, rAudio) {
    // les pistes utilisées d'abord (obligatoires) ; les versions gardées ensuite, au mieux :
    // si elles ne passent pas (place, réseau), le morceau arrive quand même et elles se téléchargent au moment de les écouter
    const need = new Set(blobsOf(S).map((x) => x.blobId));
    for (const st of allBlobsOf(S)) {
      if (!st.blobId || (await db.getBlob(st.blobId))) continue;
      const fid = rAudio.get(st.blobId);
      if (!fid) continue;
      this.set('syncing', `Réception de « ${S.title || 'morceau'} »…`);
      try { await this.getAudio(fid, st); }
      catch (e) { if (need.has(st.blobId) || e.status === 401) throw e; console.warn('[sync] version gardée remise à plus tard', e); }
    }
  }

  async getAudio(fid, st) {
    const blob = await this.api(`${API}/files/${fid}?alt=media`, {}, 'blob');
    try { await db.putBlob(st.mime && blob.type !== st.mime ? new Blob([blob], { type: st.mime }) : blob, st.blobId); }
    catch (e) { const err = new Error(/quota/i.test(e?.name + e?.message) ? 'plus assez de place sur cet appareil' : (e?.message || 'enregistrement impossible')); err.quota = /quota/i.test(e?.name + e?.message); throw err; }
  }

  /** Pistes absentes de l'appareil (version gardée pas encore reçue) : téléchargées du Drive. true si tout est là. */
  async ensureBlobs(stems, onProgress) {
    const miss = [];
    for (const st of stems) if (st.blobId && !(await db.getBlob(st.blobId))) miss.push(st);
    if (!miss.length) return true;
    if (!this.enabled || !this.tokenValid()) throw new Error('connecte la synchro Google Drive pour télécharger cette version');
    let i = 0;
    for (const st of miss) {
      onProgress?.(i++ / miss.length);
      const q = encodeURIComponent(`appProperties has { key='bid' and value='${st.blobId}' } and trashed=false`);
      const r = await this.api(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
      const fid = r.files?.[0]?.id;
      if (!fid) throw new Error('cette version n’est pas (encore) sur le Drive');
      await this.getAudio(fid, st);
    }
    onProgress?.(1);
    return true;
  }

  // ───────────────────────────────────────────── une passe ──

  async pass() {
    this.set('syncing', 'Synchronisation…');
    const folder = await this.folder();
    const files = await this.listAll(folder);
    const rSongs = new Map(), rAudio = new Map();
    let rSets = null, rPiano = null;
    for (const f of files) {
      const ap = f.appProperties || {};
      if (ap.sid) rSongs.set(ap.sid, { id: f.id, upd: +ap.upd || 0, del: ap.del === '1' });
      else if (ap.bid) rAudio.set(ap.bid, f.id);
      else if (f.name === 'setlists.json') rSets = f;
      else if (f.name === 'piano.json') rPiano = f;
    }
    const local = new Map((await db.allSongs()).map((s) => [s.id, s]));
    const tombs = await db.get('syncTombs', {});
    const openId = this.app.view?.song?.id;  // morceau ouvert : on ne le remplace pas sous les pieds
    let n = 0;
    this.deferred = false;

    const ids = new Set([...local.keys(), ...Object.keys(tombs.songs || {}), ...rSongs.keys()]);
    this.failed = [];
    for (const id of ids) try {
      const L = local.get(id);
      const lt = L ? L.updatedAt || 0 : tombs.songs?.[id] || 0;
      const R = rSongs.get(id);
      const rt = R?.upd || 0;
      if (lt > rt) {
        // ── envoi
        if (!L) {
          if (!R || R.del) continue;
          const old = await this.api(`${API}/files/${R.id}?alt=media`).catch(() => null);
          for (const st of allBlobsOf(old)) {
            const fid = rAudio.get(st.blobId);
            if (fid && ![...local.values()].some((s) => usesBlob(s, st.blobId))) { await this.api(`${API}/files/${fid}`, { method: 'DELETE' }, 'none').catch(() => {}); rAudio.delete(st.blobId); }
          }
          await this.putSmall({ fileId: R.id, appProperties: { sid: id, upd: String(lt), del: '1' }, data: JSON.stringify({ id, deleted: true, updatedAt: lt }) });
        } else {
          // avant d'écraser la copie du Drive : on récupère les séparations faites sur un autre appareil
          if (R && !R.del) {
            const prevR = await this.api(`${API}/files/${R.id}?alt=media`).catch(() => null);
            if (prevR?.id && mergeSeparations(L, prevR)) {
              await this.fetchBlobs(L, rAudio);
              await db.putSongRaw(L);
            }
          }
          for (const st of allBlobsOf(L)) {
            if (!st.blobId || rAudio.has(st.blobId)) continue;
            const blob = await db.getBlob(st.blobId);
            if (!blob) continue;
            this.set('syncing', `Envoi de « ${L.title || 'morceau'} »…`);
            const f = await this.putAudio({ name: `audio-${st.blobId}`, folder, appProperties: { bid: st.blobId }, blob });
            rAudio.set(st.blobId, f.id);
          }
          await this.putSmall({ fileId: R?.id, name: `morceau-${id}.json`, folder, appProperties: { sid: id, upd: String(lt), del: '0' }, data: JSON.stringify(L) });
        }
        n++;
      } else if (rt > lt) {
        // ── réception
        if (id === openId) { this.deferred = true; continue; }
        if (R.del) {
          if (L) { await db.deleteSongRaw(id); n++; }
          tombs.songs = { ...(tombs.songs || {}), [id]: rt };
          continue;
        }
        const S = await this.api(`${API}/files/${R.id}?alt=media`);
        if (!S?.id) continue;
        // une séparation qui n'existe qu'ici (faite sur cet appareil) est gardée et renvoyée au Drive
        const pushBack = L ? mergeSeparations(S, L) : false;
        await this.fetchBlobs(S, rAudio);
        // pistes retirées ailleurs : on libère la place ici
        for (const st of allBlobsOf(L)) if (st.blobId && !usesBlob(S, st.blobId)) await db.deleteBlob(st.blobId);
        S.updatedAt = pushBack ? Date.now() : rt;
        if (pushBack) this.again = true;
        await db.putSongRaw(S);
        if (tombs.songs?.[id]) delete tombs.songs[id];
        n++;
      }
    } catch (e) {
      // un morceau qui coince (réseau, place) ne bloque plus tous les autres : on continue, nouvel essai plus tard
      if (e.status === 401 || /insufficient/i.test(e.message)) throw e;
      console.warn('[sync] morceau', id, e);
      this.failed.push({ title: local.get(id)?.title || 'un morceau', msg: e.message, quota: e.quota });
    }

    // ── setlists : fusion élément par élément
    const remote = rSets ? await this.api(`${API}/files/${rSets.id}?alt=media`).catch(() => null) : null;
    const rItems = remote?.items || {}, rTombs = remote?.tombs || {};
    const lItems = Object.fromEntries((await db.allSetlists()).map((s) => [s.id, s]));
    const lTombs = tombs.setlists || {};
    const mItems = {}, mTombs = {};
    let changedLocal = false, changedRemote = !rSets;
    for (const id of new Set([...Object.keys(rItems), ...Object.keys(rTombs), ...Object.keys(lItems), ...Object.keys(lTombs)])) {
      const cands = [
        lItems[id] && { t: lItems[id].updatedAt || 0, v: lItems[id], src: 'l' },
        lTombs[id] && { t: lTombs[id], del: true, src: 'l' },
        rItems[id] && { t: rItems[id].updatedAt || 0, v: rItems[id], src: 'r' },
        rTombs[id] && { t: rTombs[id], del: true, src: 'r' },
      ].filter(Boolean).sort((a, b) => b.t - a.t || (a.del ? -1 : 1));
      const w = cands[0];
      if (w.del) mTombs[id] = w.t; else mItems[id] = w.v;
      const lNow = lItems[id] ? (lItems[id].updatedAt || 0) : lTombs[id] ? -lTombs[id] : null;
      const lWant = w.del ? -w.t : w.t;
      if (lNow !== lWant) {
        changedLocal = true;
        if (w.del) { if (lItems[id]) await db.deleteSetlistRaw(id); } else await db.putSetlistRaw(w.v);
      }
      const rNow = rItems[id] ? (rItems[id].updatedAt || 0) : rTombs[id] ? -rTombs[id] : null;
      if (rNow !== lWant) changedRemote = true;
    }
    tombs.setlists = mTombs;
    await db.set('syncTombs', tombs);
    if (changedRemote) await this.putSmall({ fileId: rSets?.id, name: 'setlists.json', folder, appProperties: { kind: 'setlists' }, data: JSON.stringify({ items: mItems, tombs: mTombs }) });
    if (changedLocal || changedRemote) n++;
    // ── compositions (atelier Composer) : même fusion, élément par élément (la plus récente gagne)
    try {
      const rComp = files.find((f) => f.name === 'compos.json');
      const rc = rComp ? await this.api(`${API}/files/${rComp.id}?alt=media`).catch(() => null) : null;
      const rI = rc?.items || {}, rT = rc?.tombs || {};
      const lList = await db.allCompos();
      const lI = Object.fromEntries(lList.map((c) => [c.id, c]));
      const lT = tombs.compos || {};
      const mI = {}, mT = {};
      let chL = false, chR = !rComp;
      for (const id of new Set([...Object.keys(rI), ...Object.keys(rT), ...Object.keys(lI), ...Object.keys(lT)])) {
        const c = [
          lI[id] && { t: lI[id].updatedAt || 0, v: lI[id] }, lT[id] && { t: lT[id], del: true },
          rI[id] && { t: rI[id].updatedAt || 0, v: rI[id] }, rT[id] && { t: rT[id], del: true },
        ].filter(Boolean).sort((a, b) => b.t - a.t || (a.del ? -1 : 1));
        const w = c[0];
        if (w.del) mT[id] = w.t; else mI[id] = w.v;
        const want = w.del ? -w.t : w.t;
        const lNow = lI[id] ? (lI[id].updatedAt || 0) : lT[id] ? -lT[id] : null;
        const rNow = rI[id] ? (rI[id].updatedAt || 0) : rT[id] ? -rT[id] : null;
        if (lNow !== want || (lI[id] && !w.del && JSON.stringify(lI[id]) !== JSON.stringify(w.v))) chL = true;
        if (rNow !== want) chR = true;
      }
      if (chL) {
        // ordre gardé pour celles déjà là, les nouvelles (des autres appareils) en tête, les plus récentes d'abord
        const known = lList.filter((c) => mI[c.id]).map((c) => mI[c.id]);
        const fresh = Object.values(mI).filter((c) => !lI[c.id]).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        await db.set('compos', [...fresh, ...known]);
        n++;
      }
      tombs.compos = mT;
      await db.set('syncTombs', tombs);
      if (chR) { await this.putSmall({ fileId: rComp?.id, name: 'compos.json', folder, appProperties: { kind: 'compos' }, data: JSON.stringify({ items: mI, tombs: mT }) }); n++; }
    } catch (e) { console.warn('[compos]', e); }
    // ── dossiers de la bibliothèque
    try { const { syncFolders } = await import('./lib-folders.js'); n += await syncFolders(this, API, folder, files); } catch (e) { if (e.status === 401) throw e; console.warn('[dossiers]', e); }
    // ── tablatures (fichiers Guitar Pro et autres)
    try { const { syncTabs } = await import('./tabs.js'); n += await syncTabs(this, API, folder, files); } catch (e) { if (e.status === 401) throw e; console.warn('[tablatures]', e); }
    // ── MusiMix Piano : progression, temps de pratique, essais (fusion entre appareils)
    try {
      const { mergeRemote, snapshot } = await import('./keys/stats.js');
      const rp = rPiano ? await this.api(`${API}/files/${rPiano.id}?alt=media`).catch(() => null) : null;
      const merged = rp ? mergeRemote(rp) : null;
      const str = JSON.stringify(snapshot());
      const h = String(str.length) + ':' + [...str].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7);
      if (!rPiano || merged?.changed || localStorage.getItem('mmx-piano:synced') !== h || (rp && JSON.stringify(rp).length !== str.length)) {
        await this.putSmall({ fileId: rPiano?.id, name: 'piano.json', folder, appProperties: { kind: 'piano' }, data: str });
        localStorage.setItem('mmx-piano:synced', h);
      }
    } catch (e) { console.warn('[piano]', e); }
    try { n += await this.sharePass(); } catch (e) { console.warn('[partage]', e); this.shareError = e.message; }
    return n;
  }

  // ───────────────────────────────────────────── prises lisibles sur le PC ──
  // Copie des prises (pistes enregistrées) dans « Mon Drive › MusiMix – Enregistrements › <morceau> »,
  // avec des noms lisibles : sur le PC (Google Drive pour ordinateur), Cubase ou Audition les ouvrent directement.
  // Une prise supprimée dans MusiMix reste dans ce dossier (ce sont tes enregistrements).

  async listQ(q) {
    const out = [];
    let page = '';
    do {
      const r = await this.api(`${API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,appProperties)&pageSize=1000&spaces=drive${page ? '&pageToken=' + page : ''}`);
      out.push(...r.files);
      page = r.nextPageToken || '';
    } while (page);
    return out;
  }

  async makeFolder(name, parent, appProperties = {}) {
    return (await this.api(`${API}/files?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent], appProperties }),
    })).id;
  }

  async takesPass() {
    const songs = (await db.allSongs()).filter((x) => x.stems?.some((st) => st.kind === 'take' && st.blobId));
    if (!songs.length) return 0;
    const c = this.conf;
    let root = c.takesFolder;
    if (root) { try { const f = await this.api(`${API}/files/${root}?fields=id,trashed`); if (f.trashed) root = null; } catch (e) { if (e.status === 404) root = null; else throw e; } }
    if (!root) {
      const found = await this.listQ("name='MusiMix – Enregistrements' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents");
      root = found[0]?.id || await this.makeFolder('MusiMix – Enregistrements', 'root', { mmx: 'takesroot' });
      const c2 = this.conf; c2.takesFolder = root; lsSet(c2);
    }
    const have = new Set((await this.listQ("appProperties has { key='mmx' and value='take' } and trashed=false")).map((f) => f.appProperties?.tbid));
    const dirs = new Map((await this.listQ("appProperties has { key='mmx' and value='takedir' } and trashed=false")).map((f) => [f.appProperties?.sid, f.id]));
    const safe = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Sans titre';
    let n = 0;
    for (const song of songs) {
      for (const st of song.stems.filter((x) => x.kind === 'take' && x.blobId && !have.has(x.blobId))) {
        const blob = await db.getBlob(st.blobId);
        if (!blob) continue; // la prise n'est pas sur cet appareil : un autre la copiera
        let dir = dirs.get(song.id);
        if (!dir) { dir = await this.makeFolder(safe(`${song.title || 'Sans titre'}${song.artist ? ' – ' + song.artist : ''}`), root, { mmx: 'takedir', sid: song.id }); dirs.set(song.id, dir); }
        const ext = /wav/i.test(st.mime || blob.type) ? 'wav' : /ogg|opus/i.test(st.mime || blob.type) ? 'ogg' : 'audio';
        const at = st.take?.at ? new Date(st.take.at) : null;
        const when = at ? ` ${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}h${String(at.getMinutes()).padStart(2, '0')}` : '';
        this.set('syncing', `Copie de ta prise « ${st.label || 'prise'} » (Enregistrements)…`);
        await this.putAudio({ name: `${safe(st.label || 'Prise')}${when}.${ext}`, folder: dir, appProperties: { mmx: 'take', tbid: st.blobId, sid: song.id }, blob });
        have.add(st.blobId);
        n++;
      }
    }
    return n;
  }

  // ───────────────────────────────────────────── partage par lien ──
  // Dossier « MusiMix – partagé » lisible par toute personne qui a le lien (et seulement elle) :
  //   index.json (liste), morceau-<id>.json (fiche), audio-<blobId> (pistes). Mis à jour à chaque synchro.

  get shareFolderId() { return this.conf.shareFolder || null; }
  shareLink(id = this.shareFolderId) { return id ? `${location.origin}${location.pathname}#/partage/${id}` : ''; }

  async shareFolder(create) {
    const c = this.conf;
    if (c.shareFolder) {
      try { const f = await this.api(`${API}/files/${c.shareFolder}?fields=id,trashed`); if (!f.trashed) return c.shareFolder; } catch (e) { if (e.status !== 404) throw e; }
    }
    const q = encodeURIComponent("appProperties has { key='musimixShare' and value='1' } and trashed=false");
    const r = await this.api(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
    let id = r.files[0]?.id;
    if (!id && !create) return null;
    if (!id) {
      id = (await this.api(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'MusiMix – partagé', mimeType: 'application/vnd.google-apps.folder', appProperties: { musimixShare: '1' } }),
      })).id;
      // lisible par qui a le lien (pas listé publiquement)
      await this.api(`${API}/files/${id}/permissions?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false }) });
    }
    const c2 = this.conf; c2.shareFolder = id; lsSet(c2);
    this.dispatchEvent(new Event('change'));
    return id;
  }

  /** Dossier lisible par qui a le lien (pas listé publiquement). */
  async makePublicFolder(name, appProperties) {
    const id = (await this.api(`${API}/files?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', appProperties }),
    })).id;
    await this.api(`${API}/files/${id}/permissions?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false }) });
    return id;
  }

  async folderOk(id) {
    if (!id) return false;
    try { const f = await this.api(`${API}/files/${id}?fields=id,trashed`); return !f.trashed; } catch (e) { if (e.status === 404) return false; throw e; }
  }

  /**
   * Partages : le lien public (morceaux « partagés par lien ») et, pour l'administrateur, un dossier par invité
   * (les morceaux cochés pour lui ou pour un de ses groupes). Les pistes audio ne sont rangées qu'une fois,
   * dans le dossier principal ; chaque dossier n'a que sa liste (index.json) et ses fiches.
   * L'administrateur publie aussi la liste d'accès (acces.json : empreinte de l'adresse → actif / suspendu, dossier).
   */
  async sharePass() {
    const songs = await db.allSongs();
    // compositions (atelier Composer) partagées : petites, envoyées dans la liste (index.json) de chaque dossier
    const allCompos = (await db.allCompos()) || [];
    const compos = allCompos.filter((x) => !x.sharedFrom && (x.sharedWith?.guests?.length || x.sharedWith?.people?.length || x.sharedWith?.groups?.length));
    // tablatures partagées : la fiche dans la liste, le fichier rangé avec les pistes
    const T = await import('./tabs.js');
    const tabs = (await T.allTabs()).filter(T.isShared);
    const { isAdminEmail, hashEmail, recipients } = await import('./access.js');
    const admin = isAdminEmail(this.conf.email);
    // édition partagée : les copies reçues que j'ai modifiées repartent vers le propriétaire et tous ceux qui les ont
    const C = await import('./collab.js');
    const ct = await C.times();
    // (désactivé : seul le propriétaire modifie un morceau partagé ; les autres font leur version)
    const fwdSongs = [], fwdCompos = [];
    const meH = this.conf.email ? await hashEmail(this.conf.email) : null;
    let n = 0;
    // liste privée des invités, synchronisée entre les appareils de l'administrateur
    let gdoc = null;
    if (admin) {
      const folderMain = await this.folder();
      const q = await this.listQ(`'${folderMain}' in parents and name='invites.json' and trashed=false`);
      const remote = q[0] ? await this.api(`${API}/files/${q[0].id}?alt=media`).catch(() => null) : null;
      const local = await db.get('guests', null);
      if (remote && (!local || (remote.updatedAt || 0) > (local.updatedAt || 0))) { gdoc = remote; await db.set('guests', remote); n++; }
      else gdoc = local;
      // première fois : clés du canal chiffré des rapports, sujet ntfy
      const A = await import('./access.js');
      gdoc ||= { updatedAt: 0, guests: [], groups: [] };
      let ch = false;
      if (!gdoc.keys) { gdoc.keys = await A.makeAdminKeys(); ch = true; }
      if (!gdoc.topic) { gdoc.topic = 'mmx-' + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join(''); ch = true; }
      for (const g of gdoc.guests) if (g.email && !g.hash) { g.hash = await A.hashEmail(g.email); ch = true; }
      // rapports des invités : dernière utilisation, personnes qu'ils ont invitées
      if (await A.readReports(gdoc)) ch = true;
      for (const g of gdoc.guests) if (g.email && !g.hash) g.hash = await A.hashEmail(g.email);
      if (ch) { gdoc.updatedAt = Date.now(); await db.set('guests', gdoc); n++; }
      if (gdoc && (!remote || (gdoc.updatedAt || 0) > (remote.updatedAt || 0))) await this.putSmall({ fileId: q[0]?.id, name: 'invites.json', folder: folderMain, appProperties: { kind: 'invites' }, data: JSON.stringify(gdoc) });
    }
    const guests = gdoc?.guests || [];
    const pub = songs.filter((s) => s.shared);
    // invité : ses morceaux partagés avec d'autres invités (un dossier par destinataire) et ses messages
    const A = await import('./access.js');
    const dir = admin ? null : await A.directory();
    const outMsgs = admin ? [] : await db.get('outMsgs', []);
    const outF = { ...(this.conf.outF || {}) };
    const byH = new Map();
    if (!admin) for (const x of songs) if (x.sharedWith?.people || x.sharedWith?.groups) for (const h of A.recipientHashes(x, dir)) { if (!byH.has(h)) byH.set(h, []); byH.get(h).push(x); }
    const byHc = new Map();
    if (!admin) for (const x of compos) for (const h of A.recipientHashes(x, dir)) { if (!byHc.has(h)) byHc.set(h, []); byHc.get(h).push(x); if (!byH.has(h)) byH.set(h, []); }
    if (!admin) {
      for (const x of fwdSongs) for (const h of x.sharedFrom.aud || []) if (h !== dir.me) { if (!byH.has(h)) byH.set(h, []); byH.get(h).push(x); }
      for (const x of fwdCompos) for (const h of x.sharedFrom.aud || []) if (h !== dir.me) { if (!byHc.has(h)) byHc.set(h, []); byHc.get(h).push(x); if (!byH.has(h)) byH.set(h, []); }
    }
    const byHt = new Map();
    if (!admin) for (const x of tabs) for (const h of A.recipientHashes(x, dir)) { if (!byHt.has(h)) byHt.set(h, []); byHt.get(h).push(x); if (!byH.has(h)) byH.set(h, []); }
    // qui a chaque élément (pour que chacun sache à qui renvoyer ses modifications)
    const audOf = (x) => {
      if (x.sharedFrom) return x.sharedFrom.aud || [];
      if (admin) return [...new Set([...recipients(x, gdoc).map((g) => g.hash).filter(Boolean), meH].filter(Boolean))];
      return [...new Set([...A.recipientHashes(x, dir), dir.me].filter(Boolean))];
    };
    const folder = await this.shareFolder(pub.length > 0 || guests.length > 0 || byH.size > 0 || outMsgs.length > 0 || Object.keys(outF).length > 0);
    if (!folder) return n;
    const outTargets = [];
    if (!admin) {
      for (const h of new Set([...byH.keys(), ...Object.keys(outF)])) {
        if (!(await this.folderOk(outF[h]))) {
          if (!byH.has(h)) { delete outF[h]; continue; }
          const found = (await this.listQ(`appProperties has { key='musimixTo' and value='${h}' } and trashed=false`))[0]?.id;
          const who = dir.people.find((x) => x.h === h)?.n || 'un invité';
          outF[h] = found || await this.makePublicFolder(`MusiMix – pour ${who}`, { musimixTo: h });
        }
        outTargets.push({ folder: outF[h], list: byH.get(h) || [], compos: byHc.get(h) || [], tabs: byHt.get(h) || [] });
      }
      const c0 = this.conf; c0.outF = outF; lsSet(c0);
      if (A.setOut(folder)) A.sendReport({ force: true });
    }
    // un dossier par invité (créé une fois, gardé dans la liste privée)
    let docChanged = false;
    for (const g of guests) {
      if (g.status === 'pending') continue; // en attente : pas encore de dossier
      if (!(await this.folderOk(g.share))) { g.share = await this.makePublicFolder(`MusiMix – pour ${g.name || g.email}`, { musimixGuest: g.id }); docChanged = true; }
    }
    if (docChanged) { gdoc.updatedAt = Date.now(); await db.set('guests', gdoc); this.again = true; }
    const targets = [{ folder, list: pub, main: true }];
    const toG = (x, g) => (x.sharedFrom ? (x.sharedFrom.aud || []).includes(g.hash) : recipients(x, gdoc).some((r) => r.id === g.id));
    for (const g of guests) if (g.share) targets.push({ folder: g.share, list: [...songs.filter((x) => !x.sharedFrom), ...fwdSongs].filter((x) => toG(x, g)), compos: [...compos, ...fwdCompos].filter((x) => toG(x, g)), tabs: tabs.filter((x) => toG(x, g)) });
    targets.push(...outTargets);
    const all = new Map();
    for (const t of targets) { for (const x of t.list) all.set(x.id, x); for (const x of t.tabs || []) all.set('tab:' + x.id, { title: x.title, stems: [{ blobId: x.blobId }] }); }

    const files = await this.listAll(folder);
    const rAudio = new Map();
    let rAccess = null;
    let rBox = null;
    for (const f of files) { const ap = f.appProperties || {}; if (ap.bid) rAudio.set(ap.bid, f.id); else if (f.name === 'acces.json') rAccess = f; else if (f.name === 'boite.json') rBox = f; }
    // pistes : une seule fois, dans le dossier principal
    const keep = new Set();
    for (const x of all.values()) {
      const had = new Set(x.sharedFrom?.bids || []);
      for (const st of blobsOf(x).filter((y) => y.blobId && !had.has(y.blobId))) {
        keep.add(st.blobId);
        if (rAudio.has(st.blobId)) continue;
        const blob = await db.getBlob(st.blobId);
        if (!blob) continue;
        this.set('syncing', `Partage de « ${x.title || 'morceau'} »…`);
        const f = await this.putAudio({ name: `audio-${st.blobId}`, folder, appProperties: { bid: st.blobId }, blob });
        rAudio.set(st.blobId, f.id);
      }
    }
    // fiches et liste de chaque dossier
    const sigs = { ...(this.conf.shareSigs || {}) };
    for (const t of targets) {
      const tf = t.main ? files : await this.listAll(t.folder);
      const rJson = new Map();
      let rIndex = null;
      for (const f of tf) { const ap = f.appProperties || {}; if (ap.sid) rJson.set(ap.sid, { id: f.id, upd: +ap.upd || 0 }); else if (f.name === 'index.json') rIndex = f; }
      for (const x of t.list) {
        const R = rJson.get(x.id);
        if (!R || R.upd < (x.updatedAt || 0)) {
          const { shared: _s, playCount, lastPlayedAt, sharedFrom, sharedWith: _w, sepVersions: _v, ...pubSong } = x; // seulement la séparation utilisée
          const f = await this.putSmall({ fileId: R?.id, name: `morceau-${x.id}.json`, folder: t.folder, appProperties: { sid: x.id, upd: String(x.updatedAt || 0) }, data: JSON.stringify(pubSong) });
          rJson.set(x.id, { id: f.id, upd: x.updatedAt || 0 });
          n++;
        }
      }
      const ids = new Set(t.list.map((x) => x.id));
      for (const [sid, R] of rJson) if (!ids.has(sid)) { await this.api(`${API}/files/${R.id}`, { method: 'DELETE' }, 'none').catch(() => {}); rJson.delete(sid); n++; }
      const index = {
        format: 'musimix-partage-1',
        songs: t.list.map((x) => ({ id: x.id, title: x.title, artist: x.artist, duration: x.duration, key: x.key, bpm: x.bpm, upd: C.ctime(x, ct), sig: C.contentSig(x), own: !x.sharedFrom, ...(t.main ? {} : { aud: audOf(x) }), json: rJson.get(x.id)?.id, stems: (x.stems || []).filter((st) => st.blobId && rAudio.has(st.blobId)).map((st) => ({ bid: st.blobId, file: rAudio.get(st.blobId), size: st.size || 0 })),
          ...(x.score?.blobId && rAudio.has(x.score.blobId) ? { score: { bid: x.score.blobId, file: rAudio.get(x.score.blobId) } } : {}) }))
          .sort((a, b) => (a.title || '').localeCompare(b.title || '', 'fr')),
        compos: (t.compos || []).map((x) => { const { sharedWith: _w, sharedFrom: _f, ...data } = x; return { id: x.id, name: x.name, upd: C.ctime(x, ct), sig: C.contentSig(x), own: !x.sharedFrom, aud: audOf(x), data }; }),
        tabs: (t.tabs || []).filter((x) => rAudio.has(x.blobId)).map((x) => ({ id: x.id, title: x.title, artist: x.artist, tracks: x.tracks, fmt: x.fmt, name: x.name, sounds: x.sounds || {}, ...(x.page ? { page: true } : {}), upd: x.updatedAt || 0, bid: x.blobId, file: rAudio.get(x.blobId) })),
      };
      const sig = JSON.stringify([index.songs.map((x) => [x.id, x.upd, x.sig, x.title, x.artist, x.stems.length, x.score?.bid || '', (x.aud || []).join()]), index.compos.map((x) => [x.id, x.upd, x.sig, x.aud.join()]), index.tabs.map((x) => [x.id, x.upd, x.file])]);
      if (!rIndex || sigs[t.folder] !== sig) {
        await this.putSmall({ fileId: rIndex?.id, name: 'index.json', folder: t.folder, appProperties: { kind: 'index' }, data: JSON.stringify({ ...index, at: Date.now() }) });
        sigs[t.folder] = sig;
        n++;
      }
    }
    for (const [bid, fid] of rAudio) if (!keep.has(bid)) { await this.api(`${API}/files/${fid}`, { method: 'DELETE' }, 'none').catch(() => {}); rAudio.delete(bid); }
    // boîte de l'invité : dossiers préparés pour chaque destinataire, messages pour l'administrateur
    if (!admin) {
      const box = { format: 'musimix-boite-1', from: dir.me, sends: outF, messages: outMsgs.slice(-30) };
      const sig = JSON.stringify(box);
      if (!rBox || this.conf.boxSig !== sig) { await this.putSmall({ fileId: rBox?.id, name: 'boite.json', folder, appProperties: { kind: 'box' }, data: sig }); const c = this.conf; c.boxSig = sig; lsSet(c); n++; }
    }
    // administrateur : boîtes des invités (messages, morceaux qu'ils m'envoient), au plus toutes les 10 min
    if (admin && Date.now() - (this.conf.boxesAt || 0) > 10 * 60000) {
      const me = await hashEmail(this.conf.email);
      const S = await import('./views/shared.js');
      let ch = false;
      for (const g of guests) {
        if (!g.out || g.status !== 'active') continue;
        const box = await readShareFile(g.out, 'boite.json').catch(() => null);
        if (!box) continue;
        if (A.addBoxMessages(gdoc, g, box)) ch = true;
        if (box.sends?.[me]) await S.followShare(box.sends[me], { managed: true, from: g.name });
      }
      if (ch) { gdoc.updatedAt = Date.now(); await db.set('guests', gdoc); this.dispatchEvent(new Event('messages')); this.again = true; }
      const c = this.conf; c.boxesAt = Date.now(); lsSet(c);
    }
    if (admin && gdoc?.messages?.some((m) => m.unread)) this.dispatchEvent(new Event('messages'));
    // liste d'accès publique (les adresses n'y figurent pas : seulement leur empreinte)
    if (admin) {
      const dirA = await A.directory();
      const acc = { format: 'musimix-acces-1', topic: gdoc.topic, key: gdoc.keys?.pub, invites: gdoc.guestInvites !== false, auto: gdoc.autoAccept !== false, guests: {},
        dir: [{ h: dirA.me, n: 'Gabriel', o: null, c: folder, admin: true }, ...dirA.people.map(({ h, n, o }) => ({ h, n, o }))], groups: dirA.groups };
      for (const h of gdoc.removed || []) acc.guests[h] = { s: 'removed' };
      for (const g of guests) if (g.email) acc.guests[await hashEmail(g.email)] = { s: ['suspended', 'pending'].includes(g.status) ? g.status : 'active', f: g.status === 'pending' ? null : g.share };
      const sig = JSON.stringify(acc);
      if (!rAccess || this.conf.accessSig !== sig) {
        const f = await this.putSmall({ fileId: rAccess?.id, name: 'acces.json', folder, appProperties: { kind: 'access' }, data: sig });
        const c = this.conf; c.accessSig = sig; c.accessFile = rAccess?.id || f.id; lsSet(c);
        n++;
      } else if (this.conf.accessFile !== rAccess.id) { const c = this.conf; c.accessFile = rAccess.id; lsSet(c); }
    }
    const c = this.conf; c.shareSigs = sigs; lsSet(c);
    await C.saveTimes();
    return n;
  }

  /** Lien d'invitation (le même pour tous les invités) : il mène à la liste d'accès. */
  inviteLink() { const id = this.conf.accessFile; return id ? `${location.origin}${location.pathname}#/invite/${id}` : ''; }
}

// ───────────────────────────────────────────── lecture d'un partage (sans compte) ──

const pub = (path) => `${API}/${path}${path.includes('?') ? '&' : '?'}key=${SHARE_API_KEY}`;

export async function readShare(folderId) {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false and name='index.json'`);
  const r = await fetch(pub(`files?q=${q}&fields=files(id)&supportsAllDrives=true`));
  if (!r.ok) throw new Error(r.status === 404 || r.status === 403 ? 'Ce lien de partage n’existe plus, ou n’est pas encore prêt.' : `Lecture du partage impossible (${r.status})`);
  const id = (await r.json()).files?.[0]?.id;
  if (!id) throw new Error('Ce partage est vide pour l’instant.');
  const ix = await fetch(pub(`files/${id}?alt=media`));
  if (!ix.ok) throw new Error(`Lecture du partage impossible (${ix.status})`);
  return ix.json();
}

/** Un fichier précis d'un dossier public (lecture par lien). */
export async function readShareFile(folderId, name) {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false and name='${name}'`);
  const r = await fetch(pub(`files?q=${q}&fields=files(id)&supportsAllDrives=true`));
  if (!r.ok) return null;
  const id = (await r.json()).files?.[0]?.id;
  if (!id) return null;
  const f = await fetch(pub(`files/${id}?alt=media`));
  return f.ok ? f.json() : null;
}

export async function fetchShareFile(fileId, kind = 'json') {
  const r = await fetch(pub(`files/${fileId}?alt=media`));
  if (!r.ok) throw new Error(`Téléchargement impossible (${r.status})`);
  return kind === 'blob' ? r.blob() : r.json();
}
