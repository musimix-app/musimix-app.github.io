// MusiMix — page « Morceaux partagés » : ouverte depuis un lien #/partage/<dossier>,
// elle liste les morceaux qu'une autre personne partage et les ajoute à la bibliothèque (sans compte).

import { db } from '../db.js';
import { esc, icon, fmtTime, toast } from '../ui.js';
import { readShare, fetchShareFile, readShareFile } from '../sync.js';
import { explain } from '../audio-core.js';
import * as C from '../collab.js';

/** Partages suivis (liens ouverts) : leurs morceaux arrivent et se mettent à jour tout seuls dans la bibliothèque. */
export async function followedShares() { return (await db.get('shares', [])) || []; }
export async function followShare(folder, { managed = false, from = '' } = {}) {
  const list = await followedShares();
  const cur = list.find((x) => x.folder === folder);
  if (!cur) { list.push({ folder, at: Date.now(), managed, ...(from ? { from } : {}) }); await db.set('shares', list); }
  else if (managed && !cur.managed) { cur.managed = true; cur.checked = 0; await db.set('shares', list); }
}

export async function shareStatus(item) {
  const local = await db.getSong(item.id);
  if (!local) return 'new';
  if (!local.sharedFrom) return 'mine';
  return (local.sharedFrom.upd || 0) < item.upd ? 'update' : 'ok';
}

/** Ajoute (ou met à jour) un morceau d'un partage dans la bibliothèque de cet appareil.
 *  mode 'owner' : c'est mon morceau, modifié par quelqu'un à qui je l'ai partagé (mes réglages et mes partages restent). */
export async function addShared(folder, it, sh = { folder }, mode = null) {
  const song = await fetchShareFile(it.json);
  const files = new Map((it.stems || []).map((x) => [x.bid, x.file]));
  if (it.score) files.set(it.score.bid, it.score.file);
  const wanted = [...(song.stems || []), ...(song.score?.blobId ? [{ blobId: song.score.blobId, mime: song.score.mime }] : [])];
  for (const st of wanted) {
    if (!st.blobId || (await db.getBlob(st.blobId))) continue;
    const fid = files.get(st.blobId);
    if (!fid) continue;
    const blob = await fetchShareFile(fid, 'blob');
    await db.putBlob(st.mime && blob.type !== st.mime ? new Blob([blob], { type: st.mime }) : blob, st.blobId);
  }
  const local = await db.getSong(it.id);
  if (local && !local.sharedFrom && mode !== 'owner') throw new Error('Un morceau avec le même identifiant existe déjà');
  // une mise à jour garde les réglages de la personne (mixage, transposition…)
  if (local) { const off = song.prefs?.offset; song.mix = local.mix || song.mix; song.master = local.master ?? song.master; song.prefs = { ...(local.prefs || song.prefs || {}), offset: off }; song.playCount = local.playCount; song.lastPlayedAt = local.lastPlayedAt; } // le calage des paroles suit le partage
  if (mode !== 'owner') {
    for (const st of local?.stems || []) if (st.blobId && !st.take && !(song.stems || []).some((x) => x.blobId === st.blobId)) await db.deleteBlob(st.blobId);
    // mes prises (enregistrements) sur ce morceau restent à moi
    for (const st of local?.stems || []) if (st.take && !(song.stems || []).some((x) => x.id === st.id)) (song.stems ||= []).push(st);
    if (local?.score?.blobId && local.score.blobId !== song.score?.blobId) await db.deleteBlob(local.score.blobId);
  }
  if (song.score && !files.has(song.score.blobId) && !(await db.getBlob(song.score.blobId))) delete song.score; // partition pas encore partagée
  delete song.shared; delete song.sharedWith; delete song.sharedFrom;
  const sig = C.contentSig(song);
  if (mode === 'owner') {
    if (local.shared) song.shared = local.shared;
    if (local.sharedWith) song.sharedWith = local.sharedWith;
    if (local.sepVersions) song.sepVersions = local.sepVersions;
  } else {
    song.sharedFrom = C.receivedMeta(it, sh, local, sig, { bids: wanted.map((x) => x.blobId).filter(Boolean) });
  }
  const ct = await C.times(); C.setTime(it.id, sig, it.upd || Date.now(), ct); await C.saveTimes();
  await db.putSong(song);
  return song;
}

/** Compositions reçues : ajoutées ou mises à jour (y compris les miennes modifiées par d'autres) ;
 *  retirées si leur propriétaire ne les partage plus. */
async function syncSharedCompos(sh, index) {
  const got = index.compos || [];
  if (!got.length && !sh.managed) return 0;
  let list = (await db.allCompos()) || [];
  const ct = await C.times();
  let n = 0;
  const ids = new Set(got.map((x) => x.id));
  if (sh.managed) {
    const gone = list.filter((x) => x.sharedFrom && C.originOf(x.sharedFrom) === sh.folder && !ids.has(x.id));
    for (const x of gone) { await db.tombCompo(x.id); n++; }
    if (gone.length) list = list.filter((x) => !gone.includes(x));
  }
  for (const it of got) {
    const i = list.findIndex((x) => x.id === it.id);
    const loc = list[i];
    const what = C.decide(it, loc, ct);
    if (!what) continue;
    const data = { ...it.data }; delete data.sharedFrom; delete data.sharedWith;
    const sig = C.contentSig(data);
    let c;
    if (what === 'touch') c = { ...loc, sharedFrom: C.receivedMeta(it, sh, loc, sig) };
    else if (what === 'owner') c = { ...data, ...(loc.sharedWith ? { sharedWith: loc.sharedWith } : {}) };
    else c = { ...data, sharedFrom: C.receivedMeta(it, sh, loc, sig) };
    if (what !== 'touch') C.setTime(it.id, sig, it.upd, ct);
    c.updatedAt = Math.max(it.upd || 0, Date.now());
    if (i >= 0) list[i] = c; else list.unshift(c);
    n++;
  }
  if (n) { await db.putCompos(list); await C.saveTimes(); }
  return n;
}

let checking = null;
/** Va voir les partages suivis : nouveaux morceaux ajoutés, morceaux modifiés mis à jour. Renvoie le nombre de changements. */
let inboxAt = 0;
/** Invité : lit les boîtes des autres invités (annuaire de la liste d'accès) et suit ce qu'ils lui envoient. */
async function checkInbox(force) {
  if (!force && Date.now() - inboxAt < 15 * 60 * 1000) return;
  inboxAt = Date.now();
  const A = await import('../access.js');
  if (A.state().role !== 'guest') return;
  const dir = await A.directory();
  if (!dir.me) return;
  const ppl = dir.people.filter((p) => p.o && p.h !== dir.me);
  const boxes = await Promise.all(ppl.map((p) => readShareFile(p.o, 'boite.json').catch(() => null)));
  for (let i = 0; i < ppl.length; i++) if (boxes[i]?.sends?.[dir.me]) await followShare(boxes[i].sends[dir.me], { managed: true, from: ppl[i].n });
}

export function checkShares({ force = false, onItem } = {}) {
  if (checking) return checking;
  checking = (async () => {
    await checkInbox(force).catch((e) => console.warn('[boîtes]', e));
    const list = await followedShares();
    let n = 0;
    for (const sh of list) {
      if (!force && Date.now() - (sh.checked || 0) < 20 * 60 * 1000) continue;
      try {
        const index = await readShare(sh.folder);
        // partage choisi par l'administrateur : un morceau qu'il ne te partage plus disparaît de chez toi
        if (sh.managed) {
          const ids = new Set((index.songs || []).map((x) => x.id));
          for (const loc of await db.allSongs()) if (loc.sharedFrom && C.originOf(loc.sharedFrom) === sh.folder && !ids.has(loc.id)) { await db.deleteSong(loc.id); n++; }
        }
        n += await syncSharedCompos(sh, index);
        n += await (await import('../tabs.js')).receiveTabs(sh, index, (id) => fetchShareFile(id, 'blob'));
        const ct = await C.times();
        for (const it of index.songs || []) {
          const local = await db.getSong(it.id);
          const what = C.decide(it, local, ct);
          if (!what) continue;
          if (what === 'touch') { local.sharedFrom = C.receivedMeta(it, sh, local, C.contentSig(local), { bids: local.sharedFrom?.bids || (local.stems || []).map((x) => x.blobId).filter(Boolean) }); await db.putSongRaw(local); continue; }
          onItem?.(it);
          try { await addShared(sh.folder, it, sh, what === 'owner' ? 'owner' : null); n++; } catch (e) { console.warn('[partage suivi]', it.title, e); }
        }
        sh.checked = Date.now();
        await C.saveTimes();
      } catch (e) { console.warn('[partage suivi]', e); }
    }
    if (list.length) await db.set('shares', list);
    return n;
  })().finally(() => { checking = null; });
  return checking;
}

export class SharedView {
  constructor(app) { this.app = app; this.busy = new Set(); }

  async open(folderId) {
    this.folder = folderId;
    const el = document.createElement('section');
    el.className = 'view';
    el.innerHTML = `
      <header class="topbar"><button class="icon-btn" data-act="back" aria-label="Retour">${icon('back')}</button><div class="song-title"><b>Morceaux partagés</b></div></header>
      <main class="settings shared-view"><div data-r="body"><p class="note">Lecture du partage…</p></div></main>`;
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    await this.load();
  }

  close() { this.el?.remove(); this.el = null; }

  async load() {
    const body = this.el.querySelector('[data-r="body"]');
    try {
      this.index = await readShare(this.folder);
      await followShare(this.folder);
    } catch (e) {
      body.innerHTML = `<div class="callout"><b>Partage indisponible.</b> ${esc(e.message)}</div>`;
      return;
    }
    await this.render();
    // premier passage sur le lien : tout arrive dans la bibliothèque, sans avoir à toucher « Ajouter »
    const todo = [];
    for (const it of this.index.songs || []) { const s = await this.status(it); if (s === 'new' || s === 'update') todo.push(it); }
    if (todo.length) {
      toast(`Ajout de ${todo.length} morceau${todo.length > 1 ? 'x' : ''} à ta bibliothèque…`, 4000);
      for (const it of todo) await this.add(it.id, true);
      toast('C’est dans ta bibliothèque : les mises à jour arriveront toutes seules', 5000);
    }
  }

  status(item) { return shareStatus(item); }

  async render() {
    if (!this.el) return;
    const body = this.el.querySelector('[data-r="body"]');
    const items = this.index.songs || [];
    if (!items.length) { body.innerHTML = '<div class="callout">Ce partage ne contient aucun morceau pour l’instant.</div>'; return; }
    const st = await Promise.all(items.map((it) => this.status(it)));
    const todo = items.filter((_, i) => st[i] === 'new' || st[i] === 'update').length;
    body.innerHTML = `
      <div class="group">
        <p class="note">${items.length} morceau${items.length > 1 ? 'x' : ''} partagé${items.length > 1 ? 's' : ''} avec toi : paroles, accords, minutage et pistes. Ils s’ajoutent tout seuls à ta bibliothèque (même hors ligne ensuite), et les nouveautés de ce partage arriveront aussi toutes seules.</p>
        <p><button class="btn" data-act="biblio">${icon('back')} Aller à ma bibliothèque</button></p>
        ${todo > 1 ? `<p><button class="btn primary" data-act="all">${icon('download')} Tout ajouter (${todo})</button></p>` : ''}
        <ul class="songs">${items.map((it, i) => {
          const s = st[i];
          const mb = Math.round(it.stems.reduce((n, x) => n + (x.size || 0), 0) / 1e6);
          const btn = this.busy.has(it.id) ? '<span class="note">Ajout…</span>'
            : s === 'new' ? `<button class="btn small primary" data-add="${esc(it.id)}">${icon('plus')} Ajouter</button>`
            : s === 'update' ? `<button class="btn small" data-add="${esc(it.id)}">${icon('sync')} Mettre à jour</button>`
            : s === 'mine' ? '<span class="note">C’est ton morceau</span>'
            : `<button class="btn small ghost" data-open="${esc(it.id)}">${icon('play')} Ouvrir</button>`;
          return `<li class="song-row"><div class="t"><b>${esc(it.title || 'Sans titre')}</b><span>${esc(it.artist || '—')}</span></div>
            <div class="meta"><span class="dur">${it.duration ? fmtTime(it.duration) : ''}</span><span class="note">${it.stems.length > 1 ? it.stems.length + ' pistes' : ''}${mb ? ' · ' + mb + ' Mo' : ''}</span></div>${btn}</li>`;
        }).join('')}</ul>
      </div>`;
  }

  async onClick(e) {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'back' || a === 'biblio') { this.app.go('#/biblio'); return; }
    const add = e.target.closest('[data-add]');
    if (add) { await this.add(add.dataset.add); return; }
    const op = e.target.closest('[data-open]');
    if (op) { this.app.go(`#/play/${op.dataset.open}`); return; }
    if (a === 'all') {
      for (const it of this.index.songs) { const s = await this.status(it); if (s === 'new' || s === 'update') await this.add(it.id, true); }
      toast('Morceaux ajoutés à ta bibliothèque');
    }
  }

  async add(id, quiet = false) {
    const it = this.index.songs.find((x) => x.id === id);
    if (!it || this.busy.has(id)) return;
    this.busy.add(id);
    this.render();
    try {
      const song = await addShared(this.folder, it);
      if (!quiet) toast(`Ajouté : ${song.title}`);
    } catch (err) {
      console.error(err);
      toast(`« ${it.title} » : ${explain(err)}`, 6000);
    } finally {
      this.busy.delete(id);
      this.render();
    }
  }
}
