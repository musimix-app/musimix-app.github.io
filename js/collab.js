// MusiMix — édition partagée : tout le monde peut modifier un morceau ou une composition partagés,
// la modification repart vers le propriétaire et toutes les personnes qui l'ont (la plus récente gagne).
// On compare le CONTENU (paroles, accords, pistes, calage…), pas les réglages personnels (mixage, transposition…).

import { db } from './db.js';

const PERSONAL = new Set(['mix', 'master', 'playCount', 'lastPlayedAt', 'shared', 'sharedWith', 'sharedFrom', 'sepVersions', 'updatedAt', 'verify']);

function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + '.' + s.length.toString(36); }

/** Empreinte du contenu partagé (les réglages de chacun n'y sont pas ; le calage des paroles, si). */
export function contentSig(x) {
  const o = {};
  for (const k of Object.keys(x).sort()) {
    if (PERSONAL.has(k)) continue;
    o[k] = k === 'prefs' ? { offset: x.prefs?.offset || 0 } : x[k];
  }
  return fnv(JSON.stringify(o));
}

/** Copie reçue que j'ai modifiée (et pas encore reçue en retour). */
export const editedCopy = (x) => !!x.sharedFrom?.sig && contentSig(x) !== x.sharedFrom.sig;

let cache = null;
/** Heure de la dernière modification du contenu, par élément (gardée sur l'appareil). */
export async function times() { return (cache ||= (await db.get('ctimes', {})) || {}); }
export async function saveTimes() { if (cache) await db.set('ctimes', cache); }
export function ctime(x, ct) {
  const s = contentSig(x), e = ct[x.id];
  if (!e) ct[x.id] = { sig: s, at: x.sharedFrom && !editedCopy(x) ? (x.sharedFrom.upd || 0) : (x.updatedAt || 0) };
  else if (e.sig !== s) ct[x.id] = { sig: s, at: Math.max(x.updatedAt || Date.now(), e.at + 1) };
  return ct[x.id].at;
}
export function setTime(id, sig, at, ct) { ct[id] = { sig, at }; }

/**
 * Que faire d'un élément reçu ? 'new' | 'update' | 'owner' (c'est le mien, modifié par quelqu'un) | 'touch' (même contenu) | null.
 */
export function decide(it, local, ct) {
  if (!local) return 'new';
  const own = it.own ?? true; // ancienne version de l'appli : seul le propriétaire publiait
  const mine = contentSig(local);
  if (!local.sharedFrom) {
    if (own || !it.sig || it.sig === mine) return null;
    return it.upd > ctime(local, ct) ? 'owner' : null;
  }
  // même contenu : on met juste à jour la fiche (dont la liste des personnes : nouveaux membres d'un groupe)
  const audCh = own && it.aud && [...it.aud].sort().join() !== [...(local.sharedFrom.aud || [])].sort().join();
  if (it.sig && it.sig === mine) return !local.sharedFrom.sig || it.upd > (local.sharedFrom.upd || 0) || (own && local.sharedFrom.origin == null) || audCh ? 'touch' : null;
  if (it.upd <= (local.sharedFrom.upd || 0)) return null;
  if (editedCopy(local) && ctime(local, ct) >= it.upd) return null; // ma modification est plus récente : elle part chez les autres
  return 'update';
}

/** Dossier d'origine (celui du propriétaire) d'une copie reçue ; anciennes copies : le dossier d'où elle vient. */
export const originOf = (sf) => (sf && 'origin' in sf ? sf.origin : sf?.folder);

/** Nouvelle fiche « reçue de » après application. */
export function receivedMeta(it, sh, local, sig, extra = {}) {
  const prev = local?.sharedFrom;
  return {
    folder: sh.folder, origin: (it.own ?? true) ? sh.folder : (prev ? originOf(prev) ?? null : null),
    upd: Math.max(it.upd || 0, prev?.upd || 0), at: Date.now(), sig, aud: ((it.own ?? true) && it.aud) || [...new Set([...(prev?.aud || []), ...(it.aud || [])])], from: prev?.from || sh.from || '', ...extra,
  };
}
