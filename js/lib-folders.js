// MusiMix — dossiers de la bibliothèque. Rangés à part des morceaux (clé « folders ») : classer un morceau ne le modifie pas,
// et le classement reste personnel (jamais partagé avec les invités). Synchronisé dans dossiers.json, élément par élément.
//   { f: { id: { id, name, parent, t, del? } }, p: { morceau: { f: dossier ou null, t } } }

import { db, uid, dbEvents } from './db.js';

const KEY = 'folders', FILE = 'dossiers.json';
const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 80);
const same = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }) === 0;

export class Folders {
  constructor(d) { this.d = { f: { ...(d?.f || {}) }, p: { ...(d?.p || {}) } }; }
  static async load() { return new Folders(await db.get(KEY, null)); }
  async save() { await db.set(KEY, this.d); dbEvents.dispatchEvent(new Event('change')); }

  get(id) { const x = id && this.d.f[id]; return x && !x.del ? x : null; }
  all() { return Object.values(this.d.f).filter((x) => !x.del); }
  /** Dossier parent réel : un parent supprimé, ou une boucle (deux appareils), ramène à la racine. */
  parentOf(id) { const p = this.get(this.get(id)?.parent); if (!p) return null; const seen = new Set([id]); for (let q = p; q; q = this.get(q.parent)) { if (seen.has(q.id)) return null; seen.add(q.id); } return p.id; }
  children(id = null) { return this.all().filter((x) => this.parentOf(x.id) === (id || null)).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' })); }
  /** Chemin depuis la racine : [dossier, …]. */
  path(id) { const out = []; for (let q = this.get(id); q; q = this.get(this.parentOf(q.id))) out.unshift(q); return out; }
  label(id) { return this.path(id).map((x) => x.name).join(' › '); }
  /** Le dossier et tous ceux qu'il contient. */
  within(id) { const out = [id]; for (const c of this.children(id)) out.push(...this.within(c.id)); return out; }
  /** Tous les dossiers en ordre d'arbre : [{ id, name, depth }]. */
  tree(id = null, depth = 0) { return this.children(id).flatMap((c) => [{ ...c, depth }, ...this.tree(c.id, depth + 1)]); }

  folderOf(song) { return this.get(this.d.p[song]?.f)?.id || null; }
  songsIn(id, songs) { return songs.filter((s) => this.folderOf(s.id) === (id || null)); }
  count(id, songs) { const W = new Set(this.within(id)); return songs.filter((s) => W.has(this.folderOf(s.id))).length; }

  create(name, parent = null) {
    const n = clean(name); if (!n) return null;
    const old = this.children(parent).find((x) => same(x.name, n)); if (old) return old;
    const x = { id: uid(), name: n, parent: parent || null, t: Date.now() }; this.d.f[x.id] = x; return x;
  }
  rename(id, name) { const n = clean(name), x = this.get(id); if (!x || !n) return false; this.d.f[id] = { ...x, name: n, t: Date.now() }; return true; }
  move(id, parent) { if (!this.get(id) || (parent && this.within(id).includes(parent))) return false; this.d.f[id] = { ...this.get(id), parent: parent || null, t: Date.now() }; return true; }
  /** Supprime le dossier ; ce qu'il contient remonte d'un cran, aucun morceau n'est effacé. */
  remove(id, songs = []) {
    const x = this.get(id); if (!x) return; const up = this.parentOf(id), t = Date.now();
    for (const c of this.children(id)) this.d.f[c.id] = { ...c, parent: up, t };
    this.put(songs.filter((s) => this.folderOf(s.id) === id).map((s) => s.id), up);
    this.d.f[id] = { id, del: true, t };
  }
  put(ids, folder) { const t = Date.now(); for (const id of ids) this.d.p[id] = { f: folder || null, t }; }

  /** Un dossier par artiste, pour les morceaux pas encore rangés. Rend { songs, folders }. */
  plan(songs) { const M = new Map(); for (const s of this.songsIn(null, songs)) { const a = clean(s.artist); if (!a) continue; const k = [...M.keys()].find((q) => same(q, a)) || a; (M.get(k) || M.set(k, []).get(k)).push(s.id); } return M; }
}

/** Fusion : l'élément le plus récent gagne ; à égalité, la suppression. */
export function merge(a, b) {
  const one = (x = {}, y = {}) => { const o = {}; for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) { const p = x[k], q = y[k]; o[k] = !p ? q : !q ? p : (q.t || 0) > (p.t || 0) || ((q.t || 0) === (p.t || 0) && q.del) ? q : p; } return o; };
  return { f: one(a?.f, b?.f), p: one(a?.p, b?.p) };
}

/** Synchro Google Drive ; rend 1 si quelque chose a changé. */
export async function syncFolders(S, API, folder, files) {
  const r = files.find((f) => f.name === FILE), here = await db.get(KEY, null);
  if (!r && !here) return 0;
  // fichier présent mais illisible : l'erreur remonte, on ne l'écrase pas
  const far = r ? await S.api(`${API}/files/${r.id}?alt=media`) : null;
  // relu juste avant d'écrire : un rangement fait pendant le téléchargement n'est pas perdu
  const now = await db.get(KEY, null), m = merge(now, far), str = JSON.stringify(m), norm = (x) => JSON.stringify(merge(x, null)); let n = 0;
  if (norm(now) !== str) { await db.set(KEY, m); n = 1; }
  if (!far || norm(far) !== str) { await S.putSmall({ fileId: r?.id, name: FILE, folder, appProperties: { kind: 'dossiers' }, data: str }); n = 1; }
  return n;
}
