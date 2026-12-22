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
export function rememberInvite(fileId, sponsor = null) { const s = state(); s.invite = fileId; if (sponsor) s.sponsor = sponsor; save(s); }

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
    if (!me) {
      // arrivé avec le lien d'un invité : accepté d'office (si l'administrateur le permet), il est prévenu
      const sp = st.sponsor && list?.guests?.[st.sponsor];
      if (sp?.s === 'active' && list.invites !== false) {
        save({ ...st, role: list.auto === false ? null : 'guest', email, share: null, checked: Date.now(), status: list.auto === false ? 'pending' : 'active' });
        sendReport({ force: true, list });
        if (list.auto === false) return { ok: false, why: 'pending', email };
        return { ok: true, role: 'guest', provisional: true };
      }
      save({ ...st, role: null, email }); return { ok: false, why: 'unknown', email };
    }
    if (me.s !== 'active') { save({ ...st, role: null, email, status: me.s }); if (me.s === 'pending') sendReport({ list }); return { ok: false, why: me.s === 'pending' ? 'pending' : 'suspended', email }; }
    save({ ...st, role: 'guest', email, share: me.f || null, checked: Date.now(), status: 'active', dir: list.dir || [], groups: list.groups || [] });
    sendReport({ list });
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

// ───────────────────────────────────────────── invitations entre invités, rapports ──
// Un invité peut inviter quelqu'un : un lien d'invitation qui porte son empreinte (« parrain »).
// Chaque invité envoie à l'ouverture un petit rapport CHIFFRÉ pour l'administrateur (seul à pouvoir le lire) :
// son adresse, sa dernière utilisation, son appareil, les personnes qu'il a invitées. Le canal : ntfy.sh
// (comme le mode « En direct »), sur un sujet publié dans la liste d'accès. L'administrateur relève les
// rapports à chaque synchro : les personnes invitées sont ajoutées (acceptées d'office, ou en attente).

const NTFY = 'https://ntfy.sh';
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function makeAdminKeys() {
  const k = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  return { pub: await crypto.subtle.exportKey('jwk', k.publicKey), priv: await crypto.subtle.exportKey('jwk', k.privateKey) };
}

async function seal(obj, pubJwk) {
  const pub = await crypto.subtle.importKey('jwk', pubJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, eph.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, e: await crypto.subtle.exportKey('jwk', eph.publicKey), iv: b64(iv), ct: b64(ct) });
}

export async function unseal(text, privJwk) {
  try {
    const m = JSON.parse(text);
    if (m.v !== 1) return null;
    const priv = await crypto.subtle.importKey('jwk', privJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
    const eph = await crypto.subtle.importKey('jwk', m.e, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const key = await crypto.subtle.deriveKey({ name: 'ECDH', public: eph }, priv, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv) }, key, unb64(m.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch { return null; }
}

const STEPS = `*Sur iPhone / iPad*
1. Ouvre le lien dans *Safari*
2. Touche *Partager* (le carré avec une flèche ; s’il n’est pas visible, touche d’abord ···)
3. Descends et touche *Sur l’écran d’accueil*, puis *Ajouter*

*Sur Android*
1. Ouvre le lien dans *Chrome*
2. Touche *Installer MusiMix* (ou le menu ⋮ → *Ajouter à l’écran d’accueil* → *Installer*)

*Sur ordinateur*
1. Ouvre le lien dans *Chrome* ou *Edge*
2. Clique sur *Installer MusiMix*`;

/** Message d'invitation avec les étapes d'installation. bold : *gras* de WhatsApp ; to : son adresse Google. */
export function inviteText(to, link, from = 'Gabriel', { bold = true } = {}) {
  const t = `🎶 ${from} t’invite sur *MusiMix* : tes morceaux avec les paroles, les accords et le volume de chaque instrument.

*Ton lien :*
${link}

📲 *INSTALLER L’APPLI (1 minute)*

${STEPS}

🔑 *TE CONNECTER*
Ouvre MusiMix avec sa nouvelle icône, touche *Se connecter avec Google* et choisis ${to ? `l’adresse *${to}*` : 'l’adresse Google que tu m’as donnée'}. Laisse la case Google Drive cochée : tes morceaux y seront rangés.
Si Google affiche « application non validée » : Paramètres avancés → Accéder à MusiMix.

Le lien te montre aussi ces étapes. Un souci ? Dis-moi quel téléphone tu as 🙂`;
  return bold ? t : t.replace(/\*/g, '');
}

/** Version courte (SMS) : la page du lien montre les étapes. */
export function inviteShort(to, link, from = 'Gabriel') {
  return `${from} t’invite sur MusiMix. 1) Ouvre ce lien dans Safari (iPhone) ou Chrome (Android) : ${link} 2) Suis les étapes affichées pour installer l’appli. 3) Connecte-toi avec Google, adresse ${to}`;
}

/** Personnes que j'ai invitées (invité), gardées sur cet appareil. */
export function myInvites() { try { return JSON.parse(localStorage.getItem('mmx-my-invites') || '[]'); } catch { return []; } }
export function addMyInvite(email, name, groups = []) {
  const l = myInvites().filter((x) => x.email !== email);
  l.push({ email, name, at: Date.now(), ...(groups.length ? { groups } : {}) });
  try { localStorage.setItem('mmx-my-invites', JSON.stringify(l)); } catch { /* */ }
}

/** Groupes créés par cet invité : [{ id, n, m: [empreintes] }], gardés sur l'appareil et envoyés dans le rapport. */
export function ownGroups() { try { return JSON.parse(localStorage.getItem('mmx-own-groups') || '[]'); } catch { return []; } }
export function saveOwnGroups(l) { try { localStorage.setItem('mmx-own-groups', JSON.stringify(l)); } catch { /* */ } }

/** Invité : crée, renomme ou change les membres d'un de ses groupes (id absent = nouveau). */
export async function putOwnGroup({ id, n, m }) {
  const st = state(), me = st.email ? await hashEmail(st.email) : null;
  const l = ownGroups();
  const g = { id: id || 'u' + Math.random().toString(36).slice(2, 10), n: String(n).trim().slice(0, 40), m: [...new Set([me, ...(m || [])].filter(Boolean))] };
  const i = l.findIndex((x) => x.id === g.id);
  if (i >= 0) l[i] = g; else l.push(g);
  saveOwnGroups(l);
  return g;
}
export function deleteOwnGroup(id) {
  saveOwnGroups(ownGroups().filter((x) => x.id !== id));
  const st = state(); save({ ...st, dropG: [...new Set([...(st.dropG || []), id])] });
}
/** Invité : ajoute une personne (par son adresse) à ceux de mes groupes qui sont cochés. */
export async function addToOwnGroups(email, ids) {
  const h = await hashEmail(email);
  const l = ownGroups();
  for (const g of l) if (ids.includes(g.id) && !g.m.includes(h)) g.m.push(h);
  saveOwnGroups(l);
}

/** Invité : ajoute quelqu'un (déjà sur MusiMix) à un groupe dont il fait partie, même créé par un autre.
 *  Envoyé dans le rapport ; l'administrateur l'applique une seule fois (s'il retire ensuite la personne, elle n'y revient pas). */
export function groupAdds() { return state().gAdds || []; }
export function addToGroup(gid, h) {
  const st = state(), l = st.gAdds || [];
  if (!l.some((x) => x.g === gid && x.h === h)) save({ ...st, gAdds: [...l, { g: gid, h, at: Date.now() }].slice(-200) });
}

/** Invité : les groupes dont il fait partie (pour y mettre directement les personnes qu'il invite). */
export async function myGroups() {
  const st = state();
  if (st.role !== 'guest' || !st.email) return [];
  const dir = await directory();
  return dir.groups.filter((g) => (g.m || []).includes(dir.me)).map((g) => ({ id: g.id, n: g.n }));
}

/** Lien d'invitation fait par un invité (porte son empreinte). */
export async function guestInviteLink() {
  const st = state();
  if (!st.invite || !st.email) return '';
  return `${location.origin}${location.pathname}#/invite/${st.invite}/${await hashEmail(st.email)}`;
}

/** Rapport chiffré pour l'administrateur (au plus toutes les 6 h, ou tout de suite si force). */
export async function sendReport({ force = false, list = null } = {}) {
  const st = state();
  if (!st.invite || !st.email || st.role === 'admin') return;
  if (!force && Date.now() - (st.reported || 0) < 6 * 3600 * 1000) return;
  try {
    list ||= await fetchShareFile(st.invite);
    if (!list?.topic || !list?.key) return;
    const body = await seal({
      email: st.email, by: st.sponsor || null, seen: Date.now(), o: st.out || null, msgs: (await db.get('outMsgs', [])).slice(-10),
      app: window.Capacitor?.isNativePlatform?.() ? 'android' : /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'ordinateur',
      invites: myInvites(), groups: ownGroups(), adds: groupAdds(),
    }, list.key);
    await fetch(`${NTFY}/${list.topic}`, { method: 'POST', body });
    save({ ...state(), reported: Date.now() });
  } catch (e) { console.warn('[rapport]', e); }
}

/** Administrateur : relève les rapports des invités et met la liste à jour. Rend true si elle a changé. */
export async function readReports(doc) {
  if (!doc.topic || !doc.keys?.priv) return false;
  let txt = '';
  try { const r = await fetch(`${NTFY}/${doc.topic}/json?poll=1&since=all`); if (!r.ok) return false; txt = await r.text(); } catch { return false; }
  const removed = new Set(doc.removed || []);
  let changed = false;
  const byEmail = new Map(doc.guests.map((g) => [g.email, g]));
  const uidS = () => Math.random().toString(36).slice(2, 10);
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev.event !== 'message' || !ev.message) continue;
    const r = await unseal(ev.message, doc.keys.priv);
    if (!r?.email) continue;
    const email = String(r.email).toLowerCase();
    let g = byEmail.get(email);
    const sponsor = r.by ? doc.guests.find((x) => x.hash === r.by) : null;
    // quelqu'un qui est entré avec le lien d'un invité, et pas encore dans la liste
    if (!g && sponsor && !removed.has(await hashEmail(email)) && !isAdminEmail(email)) {
      g = { id: uidS(), name: email.split('@')[0], email, groups: [], status: doc.autoAccept === false ? 'pending' : 'active', at: Date.now(), by: sponsor.id };
      doc.guests.push(g); byEmail.set(email, g); changed = true;
    }
    if (g && (r.seen || 0) > (g.seen || 0)) { g.seen = r.seen; g.app = r.app; changed = true; }
    if (g && r.o && g.out !== r.o) { g.out = r.o; changed = true; }
    if (g && addMessages(doc, g, r.msgs)) changed = true;
    // les personnes que cet invité a invitées
    if (g && g.status === 'active' && Array.isArray(r.groups) && await applyGuestGroups(doc, g, r.groups)) changed = true;
    if (g && g.status === 'active') for (const inv of r.invites || []) {
      const e2 = String(inv.email || '').toLowerCase();
      // groupes choisis par l'invité : seulement ceux dont il fait lui-même partie, et une seule fois
      // (si tu retires ensuite la personne d'un groupe, le rapport suivant ne l'y remet pas)
      const gs = (inv.groups || []).filter((id) => (g.groups || []).includes(id) && doc.groups.some((x) => x.id === id));
      const old = byEmail.get(e2);
      if (old && old.by === g.id && !old.invGroups && gs.length) {
        old.groups = [...new Set([...(old.groups || []), ...gs])]; old.invGroups = true; changed = true;
      }
      if (!e2 || byEmail.has(e2) || isAdminEmail(e2) || removed.has(await hashEmail(e2))) continue;
      const n = { id: uidS(), name: inv.name || e2.split('@')[0], email: e2, groups: gs, ...(gs.length ? { invGroups: true } : {}), status: doc.autoAccept === false ? 'pending' : 'active', at: inv.at || Date.now(), by: g.id };
      doc.guests.push(n); byEmail.set(e2, n); changed = true;
    }
    // les groupes créés par cet invité : il en choisit le nom et les membres (n'importe qui peut être dans plusieurs groupes)
    if (g && g.status === 'active' && Array.isArray(r.groups) && await applyGuestGroups(doc, g, r.groups)) changed = true;
    // personnes qu'un membre ajoute à un groupe dont il fait partie (même créé par quelqu'un d'autre) : une seule fois chacune
    if (g && g.status === 'active' && Array.isArray(r.adds)) {
      const done = new Set(doc.groupAddsDone || []);
      for (const a of r.adds.slice(-200)) {
        const key = `${g.id}:${a.g}:${a.h}`;
        if (done.has(key) || !(g.groups || []).includes(a.g) || !doc.groups.some((x) => x.id === a.g)) continue;
        const who = doc.guests.find((x) => x.hash === a.h);
        if (!who) continue; // pas encore sur MusiMix : on réessaiera au prochain rapport
        done.add(key);
        if (!(who.groups || []).includes(a.g)) who.groups = [...(who.groups || []), a.g];
        changed = true;
      }
      doc.groupAddsDone = [...done].slice(-2000);
    }
  }
  return changed;
}

async function applyGuestGroups(doc, g, list) {
  let changed = false;
  const dropped = new Set(doc.removedGroups || []);
  const byHash = new Map();
  for (const x of doc.guests) if (x.email) byHash.set(x.hash || await hashEmail(x.email), x);
  const keep = new Set();
  for (const gr of list.slice(0, 30)) {
    const id = String(gr.id || ''), name = String(gr.n || '').trim().slice(0, 40);
    if (!id || !name || dropped.has(id)) continue;
    let mine = doc.groups.find((x) => x.id === id);
    if (mine && mine.owner !== g.id) continue; // groupe de quelqu'un d'autre : on n'y touche pas
    if (!mine) { mine = { id, name, owner: g.id }; doc.groups.push(mine); changed = true; }
    if (mine.name !== name) { mine.name = name; changed = true; }
    keep.add(id);
    const want = new Set((gr.m || []).map((h) => byHash.get(h)?.id).filter(Boolean));
    want.add(g.id); // le créateur en fait partie
    for (const x of doc.guests) {
      const has = (x.groups || []).includes(id);
      if (want.has(x.id) && !has) { x.groups = [...(x.groups || []), id]; changed = true; }
      if (!want.has(x.id) && has) { x.groups = x.groups.filter((y) => y !== id); changed = true; }
    }
  }
  // groupes que l'invité a supprimés
  for (const gr of doc.groups.filter((x) => x.owner === g.id && !keep.has(x.id))) {
    doc.groups = doc.groups.filter((x) => x.id !== gr.id);
    for (const x of doc.guests) x.groups = (x.groups || []).filter((y) => y !== gr.id);
    changed = true;
  }
  return changed;
}

// ───────────────────────────────────────────── partage entre invités, messages ──
// L'administrateur publie dans la liste d'accès un annuaire : prénom + empreinte de chaque invité actif,
// sa « boîte » (dossier public de son Drive) et les groupes. Chaque personne range dans sa boîte (boite.json)
// les dossiers qu'elle a préparés pour chaque destinataire, et ses messages pour l'administrateur.
// Le destinataire lit les boîtes de l'annuaire et suit les dossiers qui lui sont destinés.

/** Annuaire : [{ h, n, o }] et groupes [{ id, n, m: [h] }] (invité : celui de la liste d'accès ; admin : sa liste). */
export async function directory() {
  const st = state();
  if (st.role === 'guest') {
    const me = st.email ? await hashEmail(st.email) : null;
    // mes groupes : ceux de l'appareil font foi (tout de suite, avant que l'administrateur les publie) ;
    // ceux publiés à mon nom et absents d'ici (créés sur un autre appareil) sont repris
    let own = ownGroups();
    const pub = st.groups || [];
    const add = pub.filter((g) => g.o && g.o === me && !own.some((x) => x.id === g.id) && !(st.dropG || []).includes(g.id));
    if (add.length) { own = [...own, ...add.map(({ id, n, m }) => ({ id, n, m }))]; saveOwnGroups(own); }
    const groups = [...pub.filter((g) => !own.some((x) => x.id === g.id) && !(g.o === me)), ...own.map((g) => ({ ...g, o: me, mine: true }))];
    return { people: st.dir || [], groups, me };
  }
  const doc = await guestsDoc();
  const people = [];
  for (const g of doc.guests) if (g.status === 'active' && g.email) people.push({ h: g.hash || await hashEmail(g.email), n: g.name || g.email.split('@')[0], o: g.out || null, id: g.id });
  const owner = (gr) => { const o = gr.owner && people.find((p) => p.id === gr.owner); return o ? o.h : null; };
  const groups = doc.groups.map((gr) => ({ id: gr.id, n: gr.name, o: owner(gr), m: people.filter((p) => (doc.guests.find((g) => g.id === p.id)?.groups || []).includes(gr.id)).map((p) => p.h) }));
  return { people, groups, me: await hashEmail(ADMIN_EMAIL) };
}

/** Destinataires (empreintes) d'un morceau partagé par un invité : sharedWith = { people: [h], groups: [id] }. */
export function recipientHashes(song, dir) {
  const w = song.sharedWith || {};
  const out = new Set(w.people || []);
  for (const gid of w.groups || []) for (const h of dir.groups.find((g) => g.id === gid)?.m || []) out.add(h);
  if (dir.me) out.delete(dir.me);
  return [...out];
}

export function setOut(folder) { const st = state(); if (st.out !== folder) { save({ ...st, out: folder, reported: 0 }); return true; } return false; }

/** Message d'un invité pour l'administrateur : gardé (boîte + rapport chiffré), envoyé tout de suite. */
export async function sendMessage(text, kind = 'probleme') {
  const st = state();
  const m = { id: Math.random().toString(36).slice(2, 10), at: Date.now(), text: String(text).slice(0, 4000), kind, page: location.hash, app: navigator.userAgent.slice(0, 160), v: document.documentElement.dataset.version || '' };
  const l = await db.get('outMsgs', []);
  l.push(m);
  await db.set('outMsgs', l.slice(-30));
  if (st.role === 'guest') await sendReport({ force: true });
  return m;
}

function addMessages(doc, g, msgs) {
  if (!msgs?.length) return false;
  doc.messages ||= [];
  const have = new Set(doc.messages.map((m) => m.id));
  let ch = false;
  for (const m of msgs) if (m?.id && !have.has(m.id)) { doc.messages.push({ ...m, from: g.id, name: g.name || g.email, email: g.email, unread: true }); have.add(m.id); ch = true; }
  if (ch) doc.messages.sort((a, b) => b.at - a.at);
  return ch;
}

/** Administrateur : messages trouvés dans la boîte d'un invité. */
export function addBoxMessages(doc, g, box) { return addMessages(doc, g, box?.messages); }
