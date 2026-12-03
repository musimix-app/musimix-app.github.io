// MusiMix — accès : toi (administrateur) et tes invités.
// Un invité se connecte avec son compte Google ; MusiMix vérifie sur la liste d'accès publiée par l'administrateur
// (fichier acces.json de son Drive, lisible par lien, où les adresses sont remplacées par une empreinte).
// Sans Internet, un invité déjà vérifié peut continuer 7 jours.

import { db, dbEvents } from './db.js';
import { fetchShareFile } from './sync.js';

export const ADMIN_EMAIL = 'kine.laveau@gmail.com';
const LS = 'mmx-access';
const GRACE = 7 * 24 * 3600 * 1000;

export function state() { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch { return {}; } }
function save(o) { try { localStorage.setItem(LS, JSON.stringify(o)); } catch { /* */ } }

export const isAdminEmail = (e) => !!e && e.trim().toLowerCase() === ADMIN_EMAIL;
export const role = () => state().role || null;
/** Administrateur ? (vrai aussi tant que l'appli n'est pas sur invitation : rôle inconnu = ancienne installation de l'admin) */
export const isAdmin = () => state().role === 'admin';
export const isGuest = () => state().role === 'guest';

export async function hashEmail(e) {
  const d = new TextEncoder().encode('musimix:' + String(e || '').trim().toLowerCase());
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', d));
  return [...h].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** Lien d'invitation ouvert : on garde l'identifiant de la liste d'accès sur cet appareil. */
export function rememberInvite(fileId) { const s = state(); s.invite = fileId; save(s); }

/**
 * Qui est là ? Rend { ok, role } ou { ok: false, why: 'login' | 'noinvite' | 'unknown' | 'suspended' | 'offline', email }.
 */
export async function resolve(app) {
  const sy = app.sync;
  let email = sy.conf.email;
  if (!email && sy.enabled && sy.tokenValid()) { await sy.fetchEmail(); email = sy.conf.email; }
  const st = state();
  if (!email) return { ok: false, why: 'login' };
  if (isAdminEmail(email)) { save({ ...st, role: 'admin', email, checked: Date.now() }); return { ok: true, role: 'admin' }; }
  if (!st.invite) return { ok: false, why: 'noinvite', email };
  try {
    const list = await fetchShareFile(st.invite);
    const me = list?.guests?.[await hashEmail(email)];
    if (!me) { save({ ...st, role: null, email }); return { ok: false, why: 'unknown', email }; }
    if (me.s !== 'active') { save({ ...st, role: null, email, status: me.s }); return { ok: false, why: 'suspended', email }; }
    save({ ...st, role: 'guest', email, share: me.f || null, checked: Date.now(), status: 'active' });
    if (me.f) {
      const S = await import('./views/shared.js');
      await S.followShare(me.f, { managed: true });
    }
    return { ok: true, role: 'guest' };
  } catch (e) {
    console.warn('[accès]', e);
    if (st.role === 'guest' && st.email === email && Date.now() - (st.checked || 0) < GRACE) return { ok: true, role: 'guest', offline: true };
    return { ok: false, why: 'offline', email };
  }
}

// ───────────────────────────────────────────── côté administrateur ──
// Liste privée (noms, adresses, groupes), synchronisée entre tes appareils par le Drive (invites.json).

export async function guestsDoc() { return (await db.get('guests', null)) || { updatedAt: 0, guests: [], groups: [] }; }
export async function saveGuestsDoc(doc) { doc.updatedAt = Date.now(); await db.set('guests', doc); dbEvents.dispatchEvent(new Event('change')); }

/** Invités qui reçoivent ce morceau (cochés eux-mêmes, ou par un de leurs groupes). */
export function recipients(song, doc) {
  const w = song.sharedWith || {};
  return doc.guests.filter((g) => (w.guests || []).includes(g.id) || (w.groups || []).some((x) => (g.groups || []).includes(x)));
}
