// MusiMix — Tablatures : bibliothèque de fichiers de tablature, indépendante des morceaux avec audio.
// Lus tels quels par alphaTab : Guitar Pro 3 à 8 (.gp3 .gp4 .gp5 .gpx .gp), MusicXML (.musicxml .xml .mxl),
// Capella (.capx), alphaTex. Convertis à l'ouverture : MIDI et tablatures en texte (tabs-convert.js).
// Fiche : { id, title, artist, tracks: [noms], fmt, name (fichier), blobId, addedAt, updatedAt,
//   sounds: { piste: son choisi }, sharedWith (mes destinataires ; absent = privée), sharedFrom (reçue), hidden (reçue, retirée de ma liste) }.

import { db, dbEvents, uid } from './db.js';
import { loadAlphaTab, AT_BASE } from './score.js';

export { AT_BASE };
export const TAB_ACCEPT = '.gp,.gp3,.gp4,.gp5,.gpx,.musicxml,.xml,.mxl,.capx,.mid,.midi,.kar,.tab,.txt,.atex,.alphatex,.zip';
const EXT = /\.(gp|gp3|gp4|gp5|gpx|musicxml|xml|mxl|capx|mid|midi|kar|tab|txt|atex|alphatex)$/i;
const MIDI = /\.(midi?|kar)$/i, TEXT = /\.(tab|txt)$/i, TEX = /\.(atex|alphatex)$/i;
const FMT = { gp: 'Guitar Pro', gp3: 'Guitar Pro 3', gp4: 'Guitar Pro 4', gp5: 'Guitar Pro 5', gpx: 'Guitar Pro 6', musicxml: 'MusicXML', xml: 'MusicXML', mxl: 'MusicXML', capx: 'Capella', mid: 'MIDI', midi: 'MIDI', kar: 'MIDI', tab: 'Texte', txt: 'Texte', atex: 'alphaTex', alphatex: 'alphaTex' };

const KEY = 'tabs';
export const allTabs = async () => (await db.get(KEY, [])) || [];
export const getTab = async (id) => (await allTabs()).find((t) => t.id === id) || null;
const changed = () => dbEvents.dispatchEvent(new Event('change'));

export async function putTab(tab) {
  tab.updatedAt = Date.now();
  const list = await allTabs(), i = list.findIndex((t) => t.id === tab.id);
  if (i >= 0) list[i] = tab; else list.unshift(tab);
  await db.set(KEY, list); changed();
}

/** Une copie à moi d'une tablature reçue : indépendante, modifiable, privée. */
export async function copyTab(t) {
  const blob = await db.getBlob(t.blobId);
  if (!blob) throw new Error('le fichier n’est pas encore arrivé sur cet appareil');
  const { sharedFrom: _f, sharedWith: _w, hidden: _h, ...c } = t;
  Object.assign(c, { id: uid(), title: `${t.title} (ma version)`, addedAt: Date.now(), blobId: await db.putBlob(new Blob([blob], { type: blob.type })) });
  await putTab(c); return c;
}

export const isShared = (t) => !t.sharedFrom && ['guests', 'people', 'groups'].some((k) => t.sharedWith?.[k]?.length);

/** Tablatures reçues d'un partage suivi : ajoutées, mises à jour, ou retirées si leur propriétaire ne les partage plus.
 *  getFile(id) : télécharge un fichier du partage. */
export async function receiveTabs(sh, index, getFile) {
  if (!Array.isArray(index.tabs)) return 0; // l'autre personne a une version de MusiMix qui ne partage pas encore les tablatures
  const ids = new Set(index.tabs.map((x) => x.id));
  let n = 0;
  if (sh.managed) for (const t of await allTabs()) if (t.sharedFrom?.folder === sh.folder && !ids.has(t.id)) { await deleteTab(t.id); n++; }
  for (const it of index.tabs) {
    const loc = await getTab(it.id);
    if (loc && (!loc.sharedFrom || (loc.sharedFrom.upd || 0) >= it.upd)) continue; // la mienne, ou déjà à jour
    try {
      if (!(await db.getBlob(it.bid))) await db.putBlob(await getFile(it.file), it.bid);
      const { id, title, artist, tracks, fmt, name, sounds, page } = it;
      const mine = loc && JSON.stringify(loc.sounds || {}) !== JSON.stringify(loc.sharedFrom.sounds || {}); // sons que j'ai choisis moi-même : gardés
      await putTab({ id, title, artist, tracks, fmt, name, ...(page ? { page } : {}), blobId: it.bid, addedAt: loc?.addedAt || Date.now(), ...(loc?.hidden ? { hidden: true } : {}),
        sounds: mine ? loc.sounds : sounds || {}, sharedFrom: { folder: sh.folder, from: loc?.sharedFrom.from || sh.from || '', upd: it.upd, sounds: sounds || {} } });
      if (loc && loc.blobId !== it.bid) await db.deleteBlob(loc.blobId).catch(() => {});
      n++;
    } catch (e) { console.warn('[tablature reçue]', it.title, e); }
  }
  return n;
}

export async function deleteTab(id) {
  const list = await allTabs(), t = list.find((x) => x.id === id);
  await db.set(KEY, list.filter((x) => x.id !== id));
  if (t?.blobId) await db.deleteBlob(t.blobId).catch(() => {});
  const tombs = (await db.get('syncTombs', {})) || {};
  tombs.tabs = { ...(tombs.tabs || {}), [id]: Date.now() };
  await db.set('syncTombs', tombs); changed();
}

function textOf(bytes) { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); } }

/** Fichier → partition alphaTab. Lève une erreur compréhensible si le fichier n'est pas lisible. */
export async function readTab(bytes, name, meta = {}) {
  const AT = await loadAlphaTab(), S = AT.importer.ScoreLoader, set = new AT.Settings();
  const tex = async () => {
    const m = await import('./tabs-convert.js');
    if (MIDI.test(name)) {
      const { parseMidi } = await import('./midi.js');
      return m.midiToTex(parseMidi(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), meta);
    }
    const t = m.asciiToTex(textOf(bytes), meta);
    if (!t) throw new Error('aucune tablature reconnue dans ce texte');
    return t;
  };
  if (MIDI.test(name) || TEXT.test(name)) return S.loadAlphaTex(await tex(), set);
  if (TEX.test(name)) return S.loadAlphaTex(textOf(bytes), set);
  try { return S.loadScoreFromBytes(bytes, set); } catch { throw new Error('fichier illisible ou abîmé'); }
}

const guess = (name) => {
  const n = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s*\(?\bver(?:sion)?\.? ?\d+.*$/i, '').trim();
  const m = n.split(/\s+[-–—]\s+/);
  return m.length > 1 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { artist: '', title: n };
};

/** Ajoute des fichiers (ZIP dépliés). Retourne { added: [fiches], errors: [{ name, msg }] }. */
export async function addTabs(files, onProgress = () => {}) {
  const list = [], errors = [], added = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      try {
        const { readZip } = await import('./zip.js');
        for (const e of await readZip(f)) { const base = e.name.split('/').pop(); if (EXT.test(base) && !base.startsWith('.')) list.push({ name: base, get: () => e.blob() }); }
      } catch { errors.push({ name: f.name, msg: 'ZIP illisible' }); }
    } else list.push({ name: f.name, get: async () => f });
  }
  await loadAlphaTab(); // pas de connexion la première fois : une seule erreur claire, pas une par fichier
  let i = 0;
  for (const f of list) {
    onProgress(++i, list.length, f.name);
    if (/\.(ptb|tef)$/i.test(f.name)) { errors.push({ name: f.name, msg: 'format Power Tab ou TablEdit : ouvre-le dans Guitar Pro ou TuxGuitar et enregistre-le en .gp5' }); continue; }
    if (!EXT.test(f.name)) { errors.push({ name: f.name, msg: 'ce n’est pas une tablature' }); continue; }
    try {
      const blob = await f.get(), bytes = new Uint8Array(await blob.arrayBuffer()), g = guess(f.name);
      const score = await readTab(bytes, f.name, g), ext = f.name.split('.').pop().toLowerCase();
      const tab = {
        id: uid(), title: score.title?.trim() || g.title || 'Sans titre', artist: score.artist?.trim() || g.artist || '',
        tracks: score.tracks.map((t, k) => t.name?.trim() || `Piste ${k + 1}`), fmt: FMT[ext] || ext, name: f.name, addedAt: Date.now(),
      };
      tab.blobId = await db.putBlob(new Blob([bytes], { type: 'application/octet-stream' }));
      await putTab(tab); added.push(tab);
    } catch (err) { errors.push({ name: f.name, msg: err.message || String(err) }); }
    await new Promise((r) => setTimeout(r));
  }
  return { added, errors };
}

/**
 * Synchro Google Drive : index tabs.json (le plus récent gagne, fiche par fiche) + un fichier « tab-<blobId> » par tablature.
 * S : l'objet Sync ; files : contenu du dossier MusiMix. Retourne le nombre de changements.
 */
export async function syncTabs(S, API, folder, files) {
  const rIdx = files.find((f) => f.name === 'tabs.json'), rBlob = new Map();
  for (const f of files) if (f.appProperties?.tab) rBlob.set(f.appProperties.tab, f.id);
  let list = await allTabs();
  const tombs = (await db.get('syncTombs', {})) || {}, lT = tombs.tabs || {};
  if (!rIdx && !list.length && !Object.keys(lT).length) return 0;
  // index présent mais illisible : on n'y touche pas (sinon les tablatures des autres appareils seraient perdues)
  const rc = rIdx ? await S.api(`${API}/files/${rIdx.id}?alt=media`) : null;
  const rI = rc?.items || {}, rT = rc?.tombs || {}, lI = Object.fromEntries(list.map((t) => [t.id, t]));
  const mI = {}, mT = {}, stale = [];
  let n = 0, push = !rIdx;
  for (const id of new Set([...Object.keys(rI), ...Object.keys(rT), ...Object.keys(lI), ...Object.keys(lT)])) {
    const w = [
      lI[id] && { t: lI[id].updatedAt || 0, v: lI[id], l: true }, lT[id] && { t: lT[id], l: true },
      rI[id] && { t: rI[id].updatedAt || 0, v: rI[id] }, rT[id] && { t: rT[id] },
    ].filter(Boolean).sort((a, b) => b.t - a.t || (a.v ? 1 : -1))[0];
    const rNow = rI[id] ? rI[id].updatedAt || 0 : rT[id] ? -rT[id] : null;
    if (!w.v) {
      mT[id] = w.t;
      const bid = (lI[id] || rI[id])?.blobId;
      if (lI[id]) { await db.deleteBlob(bid).catch(() => {}); n++; }
      if (bid && rBlob.has(bid)) await S.api(`${API}/files/${rBlob.get(bid)}`, { method: 'DELETE' }, 'none').catch(() => {});
      if (rNow !== -w.t) push = true;
      continue;
    }
    const bid = w.v.blobId, here = await db.getBlob(bid);
    if (!here && rBlob.has(bid)) { await db.putBlob(await S.api(`${API}/files/${rBlob.get(bid)}?alt=media`, {}, 'blob'), bid); n++; }
    else if (here && !rBlob.has(bid)) { await S.putAudio({ name: `tab-${bid}`, folder, appProperties: { tab: bid }, blob: here }); n++; }
    mI[id] = w.v;
    // tablature modifiée : l'ancien fichier ne sert plus
    if (lI[id] && lI[id].blobId !== bid && (here || rBlob.has(bid))) await db.deleteBlob(lI[id].blobId).catch(() => {});
    if (rI[id] && rI[id].blobId !== bid && rBlob.has(rI[id].blobId) && (here || rBlob.has(bid))) stale.push(rBlob.get(rI[id].blobId));
    if (rNow !== w.t) push = true;
    if (!lI[id] || (lI[id].updatedAt || 0) !== w.t) n++;
  }
  // ce qui a changé ici pendant la passe (ajout, titre, suppression) reste ; ce sera envoyé à la prochaine
  list = await allTabs();
  const t2 = (await db.get('syncTombs', {})) || {}, late = Object.entries(t2.tabs || {}).filter(([k, v]) => lT[k] !== v && !(mT[k] >= v));
  const out = { ...mI };
  for (const t of list) if (!mT[t.id] && (t.updatedAt || 0) > (out[t.id]?.updatedAt || 0)) out[t.id] = t;
  for (const [k] of late) delete out[k];
  await db.set(KEY, Object.values(out).sort((x, y) => (y.addedAt || 0) - (x.addedAt || 0)));
  t2.tabs = { ...mT, ...Object.fromEntries(late) };
  await db.set('syncTombs', t2);
  if (push) { await S.putSmall({ fileId: rIdx?.id, name: 'tabs.json', folder, appProperties: { kind: 'tabs' }, data: JSON.stringify({ items: mI, tombs: mT }) }); n++; }
  for (const f of stale) await S.api(`${API}/files/${f}`, { method: 'DELETE' }, 'none').catch(() => {});
  return n;
}
