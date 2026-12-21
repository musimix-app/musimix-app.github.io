// MusiMix — morceaux : import (audio, pistes, ZIP, grilles, LRC), export, pistes.

import { db, uid } from './db.js';
import { readZip, writeZip } from './zip.js';
import { parseSheet, parseLRC, attachTimings, docFromSongJson, docToSongJson, toChordPro, toLRC, fillLineEnds, placeChords, looksLikeLRC } from './sheet.js';
import { parseMidi, familyOf, karaokeLines, chordsFromNotes, keyNameOf } from './midi.js';
import { renderFamily, renderFamilyHQ, SYNTH_RATE } from './synth.js';
import { encodeOpus, opusSupported } from './opus.js';
import { encodeWav, decodeAt } from './wav.js';

export const STEM_KINDS = {
  take: { label: 'Ma prise', color: '#e5484d', order: -1 },
  vocals: { label: 'Voix', color: 'var(--c-voice)', order: 0 },
  backing: { label: 'Chœurs', color: 'var(--c-voice-2)', order: 1 },
  drums: { label: 'Batterie', color: 'var(--c-rhythm)', order: 2 },
  bass: { label: 'Basse', color: 'var(--c-rhythm-2)', order: 3 },
  guitar: { label: 'Guitare', color: 'var(--c-harmony)', order: 4 },
  piano: { label: 'Piano', color: 'var(--c-harmony-2)', order: 5 },
  other: { label: 'Autres', color: 'var(--c-other)', order: 6 },
  instrumental: { label: 'Instrumental', color: 'var(--c-harmony)', order: 7 },
  mix: { label: 'Morceau', color: 'var(--c-other)', order: 8 },
};

const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|webm|aif|aiff|mp4)$/i;
/** Vidéos : on n'en garde que le son (extrait à l'import), la vidéo elle-même n'est pas stockée. */
export const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|avi|3gp|3g2|mts|wmv)$/i;
export const isVideoFile = (f) => VIDEO_EXT.test(f.name) || /^video\//.test(f.type || '');

/** Le son d'une vidéo, en fichier audio (Opus haute qualité, sinon WAV), au même nom. */
export async function videoToAudio(file) {
  const tryDecode = (blob) => Promise.race([decodeAt(blob, 48000), new Promise((_, rej) => setTimeout(() => rej(new Error('délai')), 60000))]);
  let buf = null;
  try { buf = await tryDecode(file); } catch { /* essai suivant */ }
  if (!buf) {
    // vidéo QuickTime (.mov, iPhone…) : même format de boîte que le MP4, on la présente comme un MP4
    try {
      const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (String.fromCharCode(...head.slice(4, 8)) === 'ftyp') {
        const patched = new Uint8Array(await file.arrayBuffer());
        patched.set([105, 115, 111, 109], 8); // marque « isom »
        buf = await tryDecode(new Blob([patched], { type: 'video/mp4' }));
      }
    } catch { /* */ }
  }
  if (!buf) throw new Error(`Pas de son lisible dans la vidéo « ${file.name} » (format non pris en charge par le navigateur)`);
  const ch = [...Array(Math.min(2, buf.numberOfChannels))].map((_, i) => buf.getChannelData(i));
  const base = file.name.replace(/\.[^.]+$/, '');
  if (opusSupported()) {
    const blob = await encodeOpus(ch, buf.sampleRate, { bitrate: 192000 });
    return new File([blob], `${base}.opus`, { type: 'audio/ogg' });
  }
  const w = encodeWav(ch, buf.sampleRate, 16);
  return new File([w], `${base}.wav`, { type: 'audio/wav' });
}
const MIDI_EXT = /\.(mid|midi|kar|rmi)$/i;
const SHEET_EXT = /\.(cho|chopro|chordpro|crd|pro|txt)$/i;

export function stemKind(filename) {
  const n = filename.toLowerCase().replace(/\.[^.]+$/, '');
  if (/(instrumental|no[ _-]?vocals?|karaoke|accompan|backing[ _-]?track|\binst\b|minus[ _-]?one)/.test(n)) return 'instrumental';
  if (/(backing[ _-]?vocals?|back[ _-]?vocals?|ch(oe|œ)urs?|choir|\bbv\b|harmon(y|ies)\b)/.test(n)) return 'backing';
  if (/(vocals?|voix|voice|chant|lead|acapella|a[ _-]?cappella)/.test(n)) return 'vocals';
  if (/(drums?|batterie|percu)/.test(n)) return 'drums';
  if (/(bass|basse)/.test(n)) return 'bass';
  if (/(guitars?|guitare|gtr)/.test(n)) return 'guitar';
  if (/(piano|keys|keyboard|clavier|synth)/.test(n)) return 'piano';
  if (/(other|autres?|rest)/.test(n)) return 'other';
  return null;
}

export function guessTitleArtist(filename) {
  let n = filename.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
  n = n.replace(/\s*[([](official.*?|lyrics?.*?|audio|video|clip.*?|hd|hq|\d{3,4}p)[)\]]/gi, '');
  n = n.replace(/\((vocals|instrumental|drums|bass|guitar|piano|other|no vocals)\)/gi, '').replace(/^\d+[ .-]+/, '').trim();
  const m = n.split(/\s+[-–—]\s+/);
  if (m.length >= 2) return { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() };
  return { artist: '', title: n.trim() };
}

export function audioDuration(blob) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = (d) => { URL.revokeObjectURL(url); resolve(isFinite(d) ? d : 0); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(a.duration);
    a.onerror = () => done(0);
    setTimeout(() => done(a.duration || 0), 6000);
    a.src = url;
  });
}

export function newSong(fields = {}) {
  return {
    id: uid(),
    title: '', artist: '', duration: 0, key: '', capo: 0, bpm: null,
    beats: [], downbeats: [], detectedChords: [],
    doc: { meta: {}, lines: [] },
    stems: [], mix: {}, master: 1,
    prefs: { transpose: 0, audioPitch: false, rate: 1, offset: 0 },
    source: 'manuel', createdAt: Date.now(), playCount: 0, lastPlayedAt: 0,
    ...fields,
  };
}

async function addStem(song, blob, name, kind, { multi = false } = {}) {
  const blobId = await db.putBlob(blob);
  let k = kind || stemKind(name), label = STEM_KINDS[k]?.label;
  // plusieurs pistes d'un même enregistrement (TRACK01.WAV…) : chacune garde le nom de son fichier
  if (!k) { if (multi) { k = 'other'; label = labelFromName(name); } else k = 'mix'; }
  const st = { id: uid(), kind: k, label: label || STEM_KINDS[k]?.label || k, blobId, name, mime: blob.type || mimeOf(name), size: blob.size };
  song.stems.push(st);
  return st;
}

/** Deux pistes du même type (deux guitares…) : chacune prend le nom de son fichier pour qu'on s'y retrouve. */
function nameTwins(song) {
  const n = {};
  for (const st of song.stems) n[st.kind] = (n[st.kind] || 0) + 1;
  for (const st of song.stems) if (n[st.kind] > 1 && st.name && !st.sep) st.label = labelFromName(st.name);
}

/** « 03_Guitare lead.WAV » → « 03 Guitare lead » ; « Titre (TRACK01).wav » → « TRACK01 » (export MusiMix). */
function labelFromName(name) {
  let n = String(name).split('/').pop().replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const par = /\(([^()]+)\)\s*$/.exec(n);
  if (par) n = par[1];
  return n.slice(0, 40) || 'Piste';
}

function mimeOf(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return { mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', mp4: 'audio/mp4' }[ext] || '';
}

export function sortStems(stems) {
  // ordre choisi dans le mixage (st.ord) s'il y en a un, sinon l'ordre habituel des instruments
  const key = (x) => (x.ord != null ? x.ord : (STEM_KINDS[x.kind]?.order ?? 9) * 100 + 50);
  return stems.map((x, i) => [x, i]).sort((a, b) => key(a[0]) - key(b[0]) || a[1] - b[1]).map((a) => a[0]);
}

/** Applique une partition texte (ChordPro / grille / paroles) à un morceau. */
export function applySheetText(song, text) {
  const doc = parseSheet(text);
  const old = song.doc;
  if (old?.lines?.some((l) => l.s != null)) {
    attachTimings(doc.lines, old.lines.filter((l) => l.type === 'lyric' && l.s != null).map((l) => ({ text: l.text, s: l.s, e: l.e, words: null })));
  }
  song.doc = doc;
  if (doc.meta.title && !song.title) song.title = doc.meta.title;
  if (doc.meta.artist && !song.artist) song.artist = doc.meta.artist;
  if (doc.meta.key) song.key = doc.meta.key;
  if (doc.meta.capo) song.capo = doc.meta.capo;
  if (doc.meta.bpm && !song.bpm) song.bpm = doc.meta.bpm;
}

export function applyLRC(song, text) {
  const lrc = parseLRC(text);
  if (!song.doc.lines.some((l) => l.type === 'lyric')) {
    song.doc.lines = lrc.lines.map((l) => ({ type: 'lyric', text: l.text, chords: [] }));
  }
  for (const l of song.doc.lines) if (l.type === 'lyric') { delete l.s; delete l.e; l.words = null; }
  attachTimings(song.doc.lines, lrc.lines.map((l) => ({ text: l.text, s: l.s, words: l.words })));
  if (lrc.meta.title && !song.title) song.title = lrc.meta.title;
  if (lrc.meta.artist && !song.artist) song.artist = lrc.meta.artist;
}

function applySongJson(song, json, choText) {
  song.doc = docFromSongJson(json, choText);
  song.title = json.title || song.doc.meta.title || song.title;
  song.artist = json.artist || song.doc.meta.artist || song.artist;
  song.key = json.key || song.doc.meta.key || song.key;
  song.capo = +(json.capo || song.doc.meta.capo || 0);
  song.bpm = json.bpm || song.bpm;
  song.beats = json.beats || [];
  song.downbeats = json.downbeats || [];
  song.detectedChords = json.chordsDetected || (json.format !== 'musimix-3' ? json.chords : null) || [];
  song.duration = json.duration || song.duration;
  song.lang = json.lang;
  song.analysis = json.analysis || null;
  song.peaks = json.peaks || null;
  if (json.mix) song.mixHint = json.mix;
}

/**
 * Crée un morceau à partir de fichiers déposés (pistes, ZIP, partition, LRC, song.json).
 * Retourne { songs: [...], audioOnly: [fichiers audio non reconnus comme pistes] }.
 */
export async function importFiles(fileList, onProgress) {
  const files = [...fileList];
  const songs = [];
  for (const m of files.filter((f) => MIDI_EXT.test(f.name))) songs.push(await importMidi(m, onProgress));
  files.splice(0, files.length, ...files.filter((f) => !MIDI_EXT.test(f.name)));
  if (!files.length) return { songs, audioOnly: [] };
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  for (const z of zips) songs.push(await importPack(z));
  const rest = files.filter((f) => !/\.zip$/i.test(f.name));
  if (!rest.length) return { songs, audioOnly: [] };
  const audio = rest.filter((f) => AUDIO_EXT.test(f.name));
  const stems = audio.filter((f) => stemKind(f.name));
  const plain = audio.filter((f) => !stemKind(f.name));
  // plusieurs fichiers de même durée : les pistes d'un même enregistrement (export multipiste) → un seul morceau
  let sameRec = false;
  if (plain.length >= 2 && !stems.length) {
    const durs = await Promise.all(plain.map((f) => audioDuration(f)));
    sameRec = durs.every((d) => d > 0) && Math.max(...durs) - Math.min(...durs) <= 1;
  }
  // un seul fichier audio « normal » (ou plusieurs morceaux différents) → à préparer (séparation) : on le renvoie
  if (plain.length && !stems.length && !sameRec && !rest.some((f) => /song\.json$/i.test(f.name))) {
    return { songs, audioOnly: plain, extras: rest.filter((f) => !AUDIO_EXT.test(f.name)) };
  }
  const song = await songFromLooseFiles(rest);
  if (song) songs.push(song);
  return { songs, audioOnly: [] };
}

async function songFromLooseFiles(files) {
  const song = newSong({ source: 'fichiers' });
  const json = files.find((f) => /song\.json$/i.test(f.name) || /\.musimix\.json$/i.test(f.name));
  // la grille et le .lrc se reconnaissent aussi à leur contenu (un .lrc enregistré en .txt, par exemple)
  let cho = null, lrc = null, choText = null, lrcText = null;
  for (const f of files.filter((x) => SHEET_EXT.test(x.name) || /\.lrc$/i.test(x.name))) {
    const t = await f.text();
    if (/\.lrc$/i.test(f.name) || looksLikeLRC(t)) { if (!lrc) { lrc = f; lrcText = t; } }
    else if (!cho) { cho = f; choText = t; }
  }
  if (json) applySongJson(song, JSON.parse(await json.text()), choText);
  else if (choText) applySheetText(song, choText);
  if (lrc && !json) applyLRC(song, lrcText);
  const audio = files.filter((x) => AUDIO_EXT.test(x.name));
  for (const f of audio) await addStem(song, f, f.name, null, { multi: audio.length > 1 });
  if (!song.stems.length && !song.doc.lines.length) return null;
  nameTwins(song);
  const first = files.find((f) => AUDIO_EXT.test(f.name)) || cho || lrc;
  if (!song.title && first) Object.assign(song, guessTitleArtist(first.name));
  if (!song.duration && song.stems.length) song.duration = await audioDuration(await db.getBlob(song.stems[0].blobId));
  finalize(song);
  await db.putSong(song);
  return song;
}

export async function importPack(zipFile) {
  const entries = await readZip(zipFile);
  const song = newSong({ source: 'pack' });
  const json = entries.find((e) => /(^|\/)song\.json$/i.test(e.name));
  const cho = entries.find((e) => SHEET_EXT.test(e.name) && !/readme/i.test(e.base));
  const lrc = entries.find((e) => /\.lrc$/i.test(e.name));
  const choText = cho ? await cho.text() : null;
  let meta = null;
  if (json) {
    meta = JSON.parse(await json.text());
    applySongJson(song, meta, choText);
  } else if (choText) applySheetText(song, choText);
  if (lrc && (!json || !song.doc.lines.some((l) => l.s != null))) applyLRC(song, await lrc.text());
  const stemMap = meta?.stems || {};
  const audio = entries.filter((x) => AUDIO_EXT.test(x.name) && !/(^|\/)(__MACOSX\/|\._)/.test(x.name));
  const tracks = Array.isArray(meta?.tracks) ? meta.tracks : null;
  const mixOf = {};
  for (const e of audio) {
    const tr = tracks?.find((t) => t.file === e.base || t.file === e.name);
    const declared = tr?.kind || Object.entries(stemMap).find(([, f]) => f === e.base || f === e.name)?.[0];
    const blob = await e.blob(mimeOf(e.name));
    const st = await addStem(song, blob, e.base, declared || stemKind(e.base), { multi: audio.length > 1 });
    if (tr) {
      if (tr.label) st.label = tr.label;
      if (tr.take) st.take = tr.take;
      if (tr.sep) st.sep = tr.sep;
      mixOf[st.id] = { vol: tr.vol ?? 1, mute: !!tr.mute, solo: false, pan: tr.pan ?? 0 };
    }
  }
  if (!tracks) nameTwins(song);
  if (!song.title) Object.assign(song, guessTitleArtist(zipFile.name));
  if (!song.duration && song.stems.length) song.duration = await audioDuration(await db.getBlob(song.stems[0].blobId));
  finalize(song);
  if (tracks) Object.assign(song.mix, mixOf);
  await db.putSong(song);
  return song;
}

/** Morceau à partir d'un seul fichier audio, sans séparation. */
export async function importSingleAudio(file, { sheetText, title, artist } = {}) {
  const song = newSong({ source: 'audio' });
  Object.assign(song, guessTitleArtist(file.name));
  if (title) song.title = title;
  if (artist) song.artist = artist;
  await addStem(song, file, file.name, 'mix');
  if (sheetText) applySheetText(song, sheetText);
  song.duration = await audioDuration(file);
  finalize(song);
  await db.putSong(song);
  return song;
}

/**
 * Pistes produites par la séparation dans le navigateur : remplace une séparation précédente,
 * garde le morceau d'origine (coupé dans le mixage, réactivable), libère les anciens fichiers.
 */
/** Copie complète d'un morceau (pistes recopiées : supprimer l'un ne touche pas l'autre). */
export async function duplicateSong(song, title) {
  const copy = JSON.parse(JSON.stringify(song));
  copy.id = uid();
  copy.title = title || `${song.title} (copie)`;
  delete copy.shared; delete copy.calUndo; delete copy.sepVersions; // les versions gardées restent dans l'original
  // une copie est à moi, indépendante : ni partagée, ni reçue (l'original reçu continue, lui, de se mettre à jour)
  delete copy.sharedWith; delete copy.sharedFrom; copy.playCount = 0; delete copy.lastPlayedAt;
  const ids = new Map();
  for (const st of copy.stems) {
    if (!st.blobId) continue;
    const b = await db.getBlob(st.blobId);
    if (b) { const nid = await db.putBlob(b); ids.set(st.blobId, nid); st.blobId = nid; }
  }
  if (copy.midi?.blobId) { const b = await db.getBlob(copy.midi.blobId); if (b) copy.midi.blobId = await db.putBlob(b); }
  if (copy.score?.blobId) { const b = await db.getBlob(copy.score.blobId); if (b) copy.score.blobId = await db.putBlob(b); }
  copy.createdAt = Date.now();
  copy.doc.meta = { ...(copy.doc.meta || {}), title: copy.title };
  await db.putSong(copy);
  return copy;
}

export async function addSeparatedStems(song, list, sourceStemId, model, { keep = true, quality } = {}) {
  if (keep) archiveSeparation(song);
  else {
    for (const st of song.stems.filter((x) => x.sep)) { if (st.blobId) await db.deleteBlob(st.blobId); delete song.mix[st.id]; }
    song.stems = song.stems.filter((st) => !st.sep);
  }
  for (const it of list) {
    const blobId = await db.putBlob(it.blob);
    song.stems.push({ id: uid(), kind: it.kind, label: STEM_KINDS[it.kind]?.label || it.kind, blobId, name: it.name, mime: it.blob.type || mimeOf(it.name), size: it.blob.size, sep: model, ...(it.level ? { level: it.level } : {}) });
  }
  const orig = song.stems.find((st) => st.id === sourceStemId);
  if (orig) { orig.label = 'Morceau original'; }
  finalize(song);
  if (orig && song.mix[orig.id]) song.mix[orig.id].mute = true;
  song.separation = { model, at: Date.now(), chosenAt: Date.now(), quality: quality || sepQualityOf(model) };
}

// ── versions de la séparation : on garde les anciennes pour comparer (Rapide, Max, Pro)
export const SEP_NAMES = { fast: 'Rapide', best: 'Max', expert: 'Pro', other: 'Studio' };
/** Qualité d'une séparation d'après le modèle utilisé. */
export function sepQualityOf(model = '') {
  if (/expert/i.test(model)) return 'expert';
  if (/roformer/i.test(model)) return 'best';
  if (/demucs/i.test(model)) return 'fast';
  return 'other';
}
/** Séparation active du morceau : { quality, name, at, model } ou null. */
export function sepInfo(song) {
  const sepStems = (song?.stems || []).filter((x) => x.sep);
  if (!sepStems.length) return null;
  const model = song.separation?.model || sepStems[0].sep || '';
  const quality = song.separation?.quality || sepQualityOf(typeof sepStems[0].sep === 'string' ? model : '');
  return { quality, name: SEP_NAMES[quality] || 'Studio', at: song.separation?.at || null, model, size: sepStems.reduce((n, x) => n + (x.size || 0), 0) };
}
/** Range la séparation active dans song.sepVersions (pistes et réglages du mixage gardés). */
export function archiveSeparation(song) {
  const old = song.stems.filter((st) => st.sep);
  if (!old.length) return null;
  const info = sepInfo(song);
  const mix = {};
  for (const st of old) { if (song.mix[st.id]) mix[st.id] = song.mix[st.id]; delete song.mix[st.id]; }
  const v = { id: uid(), quality: info.quality, model: info.model, at: info.at || song.createdAt || Date.now(), stems: old, mix };
  (song.sepVersions ||= []).push(v);
  song.stems = song.stems.filter((st) => !st.sep);
  delete song.separation;
  return v;
}
/** Remet une version gardée comme séparation active (l'active actuelle est rangée à sa place). */
export function useSeparation(song, versionId) {
  const v = (song.sepVersions || []).find((x) => x.id === versionId);
  if (!v) return false;
  song.sepVersions = song.sepVersions.filter((x) => x !== v);
  archiveSeparation(song);
  // libellés d'origine (« Autres 2 » → « Autres ») : finalize les redédoublonne
  for (const st of v.stems) { st.label = STEM_KINDS[st.kind]?.label || st.label; song.stems.push(st); }
  Object.assign(song.mix, v.mix || {});
  song.separation = { model: v.model, at: v.at, quality: v.quality, chosenAt: Date.now() };
  finalize(song);
  return true;
}
/** Supprime définitivement une version gardée (libère la place). */
export async function deleteSeparation(song, versionId) {
  const v = (song.sepVersions || []).find((x) => x.id === versionId);
  if (!v) return;
  for (const st of v.stems) if (st.blobId) await db.deleteBlob(st.blobId);
  song.sepVersions = song.sepVersions.filter((x) => x !== v);
  // pour que la synchro ne la fasse pas revenir depuis un autre appareil
  song.sepGone = [...new Set([...(song.sepGone || []), ...v.stems.map((x) => x.blobId).filter(Boolean)])].slice(-300);
}

/**
 * Synchro : réunit les séparations de deux copies d'un même morceau (Rapide, Max, Pro faites sur des appareils
 * différents). `win` (la copie gardée) reçoit les versions qui n'existent que dans `other` ; la séparation
 * utilisée est celle choisie le plus récemment. Les versions supprimées (sepGone) ne reviennent pas.
 * Renvoie true si `win` a changé.
 */
export function mergeSeparations(win, other) {
  if (!win || !other) return false;
  const gone = new Set([...(win.sepGone || []), ...(other.sepGone || [])]);
  const key = (stems) => stems.map((x) => x.blobId).sort().join('|');
  const setsOf = (s) => {
    const out = [];
    const act = (s.stems || []).filter((x) => x.sep);
    if (act.length) {
      const mix = {}; for (const st of act) if (s.mix?.[st.id]) mix[st.id] = s.mix[st.id];
      const i = sepInfo(s);
      out.push({ active: true, stems: act, mix, quality: i.quality, model: i.model, at: s.separation?.at || i.at || 0, chosen: s.separation?.chosenAt ?? s.separation?.at ?? 0 });
    }
    for (const v of s.sepVersions || []) out.push({ active: false, stems: v.stems || [], mix: v.mix || {}, quality: v.quality, model: v.model, at: v.at || 0, chosen: v.chosenAt ?? 0, id: v.id });
    return out;
  };
  const before = JSON.stringify([setsOf(win).map((x) => [key(x.stems), x.active]), win.sepGone || []]);
  const all = new Map();
  for (const x of [...setsOf(win), ...setsOf(other)]) {
    if (!x.stems.length || x.stems.some((st) => gone.has(st.blobId))) continue;
    const k = key(x.stems);
    if (!all.has(k)) all.set(k, x);
    else if (x.active) { const y = all.get(k); y.chosen = Math.max(y.chosen, x.chosen); y.wasActive = true; }
  }
  // la séparation utilisée : la plus récemment choisie (création ou « Écouter celle-ci »), parmi les actives des deux côtés
  let act = null;
  for (const x of all.values()) if ((x.active || x.wasActive) && (!act || x.chosen > act.chosen)) act = x;
  const after = JSON.stringify([[...all.values()].map((x) => [key(x.stems), x === act]), [...gone]]);
  if (before === after) return false;
  win.stems = [...(win.stems || []).filter((x) => !x.sep), ...(act ? act.stems : [])];
  win.mix = { ...(win.mix || {}) };
  for (const x of all.values()) for (const st of x.stems) delete win.mix[st.id];
  if (act) { Object.assign(win.mix, act.mix); win.separation = { model: act.model, at: act.at, quality: act.quality, chosenAt: act.chosen }; }
  else delete win.separation;
  win.sepVersions = [...all.values()].filter((x) => x !== act).map((x) => ({ id: x.id || uid(), quality: x.quality, model: x.model, at: x.at, chosenAt: x.chosen, stems: x.stems, mix: x.mix }));
  if (gone.size) win.sepGone = [...gone].slice(-300);
  win.stems = sortStems(win.stems);
  for (const st of win.stems) if (!win.mix[st.id]) win.mix[st.id] = { vol: 1, mute: false, solo: false, pan: 0 };
  return true;
}

function finalize(song) {
  song.stems = sortStems(song.stems);
  // dédoublonne les libellés (deux pistes « Autres »…)
  const seen = {};
  for (const st of song.stems) { seen[st.label] = (seen[st.label] || 0) + 1; if (seen[st.label] > 1) st.label += ' ' + seen[st.label]; }
  for (const st of song.stems) {
    if (!song.mix[st.id]) song.mix[st.id] = { vol: 1, mute: false, solo: false, pan: 0 };
  }
  // si on a voix + instrumental + pistes détaillées, l'instrumental fait doublon : coupé par défaut
  const kinds = new Set(song.stems.map((s) => s.kind));
  if (kinds.has('instrumental') && ['drums', 'bass', 'guitar', 'piano', 'other'].some((k) => kinds.has(k))) {
    for (const st of song.stems) if (st.kind === 'instrumental') song.mix[st.id].mute = true;
  }
  song.doc.meta = { ...song.doc.meta, title: song.title, artist: song.artist, key: song.key, capo: song.capo, bpm: song.bpm };
  fillLineEnds(song.doc.lines);
}

export async function exportPack(song, { ids = null, name: packName = null } = {}) {
  const files = [];
  const safe = (s) => (s || 'morceau').replace(/[\\/:*?"<>|]+/g, '_').trim();
  const title = safe(song.title);
  const stems = {}, tracks = [], used = new Set();
  for (const st of song.stems) {
    if (ids && !ids.includes(st.id)) continue;
    const blob = await db.getBlob(st.blobId);
    if (!blob) continue;
    const ext = (st.name?.split('.').pop() || 'mp3').toLowerCase();
    let name = `${title} (${safe(st.label)}).${ext}`;
    for (let i = 2; used.has(name); i++) name = `${title} (${safe(st.label)} ${i}).${ext}`;
    used.add(name);
    if (!stems[st.kind]) stems[st.kind === 'mix' ? 'mix' : st.kind] = name;
    // chaque piste avec son nom et son réglage de mixage (rouvert tel quel dans MusiMix)
    const m = song.mix?.[st.id] || {};
    tracks.push({ file: name, kind: st.kind, label: st.label, vol: m.vol ?? 1, mute: !!m.mute, pan: m.pan ?? 0, ...(st.take ? { take: st.take } : {}), ...(st.sep ? { sep: st.sep } : {}) });
    files.push({ name, data: blob });
  }
  const doc = { ...song.doc, meta: { ...song.doc.meta, title: song.title, artist: song.artist, key: song.key, capo: song.capo, bpm: song.bpm } };
  const json = docToSongJson(doc, {
    duration: song.duration, beats: song.beats, downbeats: song.downbeats, chordsDetected: song.detectedChords, stems, lang: song.lang,
    peaks: song.peaks || undefined, analysis: song.analysis || undefined, tracks,
  });
  files.push({ name: 'song.json', data: JSON.stringify(json) });
  files.push({ name: `${title}.cho`, data: toChordPro(doc) });
  if (doc.lines.some((l) => l.s != null)) files.push({ name: `${title}.lrc`, data: toLRC(doc) });
  const zip = await writeZip(files);
  return { blob: zip, name: packName ? `${safe(packName)}.zip` : `${song.artist ? safe(song.artist) + ' - ' : ''}${title}.zip` };
}

export async function download(blob, name) {
  // appli Android : les téléchargements de la page ne font rien → enregistrement direct dans Téléchargements/MusiMix
  if (window.Capacitor?.isNativePlatform?.()) {
    try {
      const { saveNative } = await import('./native-audio.js');
      const where = await saveNative(blob, name);
      if (where) { const { toast } = await import('./ui.js'); toast(`Enregistré dans ${where} : ${name}`, 5000); return; }
    } catch (e) {
      const { toast } = await import('./ui.js');
      toast(/not implemented|saveChunk/i.test(e?.message || '') ? 'Mets l’appli à jour (Réglages → Mettre à jour l’appli) pour enregistrer des fichiers' : 'Enregistrement impossible : ' + (e?.message || e), 6000);
      return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

/** Recherche de paroles synchronisées sur LRCLIB (base libre). */
export async function lrclibSearch({ title, artist, duration }) {
  const tries = [];
  if (title && artist) {
    const q = new URLSearchParams({ track_name: title, artist_name: artist });
    if (duration) q.set('duration', Math.round(duration));
    tries.push(`https://lrclib.net/api/get?${q}`);
  }
  const results = [];
  for (const url of tries) {
    try { const r = await fetch(url); if (r.ok) results.push(await r.json()); } catch { /* hors ligne */ }
  }
  try {
    const q = new URLSearchParams({ q: [artist, title].filter(Boolean).join(' ') });
    const r = await fetch(`https://lrclib.net/api/search?${q}`);
    if (r.ok) for (const x of await r.json()) if (!results.some((y) => y.id === x.id)) results.push(x);
  } catch { /* */ }
  const found = results.filter((r) => r.syncedLyrics || r.plainLyrics);
  // « Titre (Acoustic Performance) », « Titre - Live », « Titre feat. X » : on réessaie avec le titre seul
  const bare = cleanTitle(title);
  if (!found.length && bare && bare !== title) return lrclibSearch({ title: bare, artist, duration });
  return found.slice(0, 12);
}

/** Titre sans les mentions de version : (Acoustic Performance), [Live], - Remastered 2011, feat. X… */
export function cleanTitle(t) {
  return String(t || '')
    .replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .replace(/\s+/g, ' ').trim();
}

/**
 * Fichier MIDI (.mid, .kar) → morceau : une piste audio par famille d'instruments
 * (synthétisée ici), paroles karaoké synchronisées, accords et tempo tirés des notes.
 */
export async function importMidi(file, onProgress = () => {}) {
  onProgress('Lecture du fichier MIDI…', 0.02);
  const mid = parseMidi(await file.arrayBuffer());
  if (!mid.tracks.length) throw new Error('Ce fichier MIDI ne contient pas de notes.');
  const lyricTracks = new Set(mid.lyrics.map((x) => x.track));
  const families = new Map();
  for (const t of mid.tracks) families.set(t, familyOf(t, lyricTracks));
  // s'il n'y a pas de piste « mélodie » mais des paroles : la piste aiguë la plus monophonique
  if (![...families.values()].includes('vocals') && (mid.lyrics.length || mid.texts.length > 20)) {
    const cand = mid.tracks.filter((t) => families.get(t) !== 'drums' && families.get(t) !== 'bass')
      .map((t) => ({ t, mono: monophony(t.notes), pitch: t.notes.reduce((a, n) => a + n.pitch, 0) / t.notes.length }))
      .sort((a, b) => (b.mono + b.pitch / 100) - (a.mono + a.pitch / 100))[0];
    if (cand && cand.mono > 0.8) families.set(cand.t, 'vocals');
  }
  const groups = {};
  for (const t of mid.tracks) (groups[families.get(t)] ||= []).push(...t.notes);
  // pédale de sustain du fichier : la note sonne jusqu'au relâchement (rendu réaliste)
  const pedByCh = {};
  for (const t of mid.tracks) for (const p of t.pedal || []) (pedByCh[p.ch] ||= []).push(p);
  for (const list of Object.values(pedByCh)) list.sort((a, b) => a.t - b.t);
  for (const t of mid.tracks) for (const n of t.notes) {
    const ps = pedByCh[n.ch];
    if (!ps) continue;
    let down = false, k = 0;
    while (k < ps.length && ps[k].t <= n.t + n.d + 0.001) { down = ps[k].down; k++; }
    if (!down) continue;
    while (k < ps.length && ps[k].down) k++;
    n.ring = Math.min(14, (ps[k]?.t ?? n.t + n.d + 4) - n.t);
  }
  const order = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const kinds = order.filter((k) => groups[k]?.length);
  const song = newSong({ source: 'midi' });
  Object.assign(song, guessTitleArtist(file.name));
  song.duration = mid.duration + 1;
  song.bpm = mid.bpm;
  song.beats = mid.beats;
  song.downbeats = mid.downbeats;
  // le fichier MIDI d'origine est gardé : la vue Piano (notes qui tombent) s'en sert
  song.midi = { blobId: await db.putBlob(file), name: file.name };
  // 1. sons réels de la banque MusiMix (stéréo 48 kHz, Opus 192 kb/s)
  let hq = true;
  for (let i = 0; i < kinds.length && hq; i++) {
    const k = kinds[i];
    onProgress(`Rendu (sons réels) : ${STEM_KINDS[k].label.toLowerCase()}…`, 0.05 + 0.8 * (i / kinds.length));
    const r = await renderFamilyHQ(groups[k], k, mid.duration).catch(() => null);
    if (!r) { hq = false; break; }
    const label = k === 'vocals' ? 'Mélodie' : STEM_KINDS[k].label;
    let blob = null, ext = 'wav';
    if (opusSupported()) { try { blob = await encodeOpus(r.channels, r.rate, { bitrate: 192000 }); ext = 'opus'; } catch { blob = null; } }
    if (!blob) blob = encodeWav(r.channels, r.rate, 16);
    await addStem(song, blob, `${label}.${ext}`, k);
    song.stems[song.stems.length - 1].label = label;
  }
  // 2. repli : synthèse simple (sons indisponibles, hors ligne sans les sons…)
  if (!hq) {
    for (const st of song.stems) await db.deleteBlob(st.blobId);
    song.stems = []; song.mix = {};
    const rendered = [];
    for (let i = 0; i < kinds.length; i++) {
      const k = kinds[i];
      onProgress(`Synthèse : ${STEM_KINDS[k].label.toLowerCase()}…`, 0.05 + 0.8 * (i / kinds.length));
      rendered.push([k, await renderFamily(groups[k], k, mid.duration)]);
    }
    // même gain pour toutes les pistes (garde l'équilibre du fichier)
    let peak = 0;
    for (const [, d] of rendered) for (let i = 0; i < d.length; i += 7) peak = Math.max(peak, Math.abs(d[i]));
    const gain = peak > 0 ? 0.89 / peak : 1;
    for (const [k, d] of rendered) {
      for (let i = 0; i < d.length; i++) d[i] *= gain;
      const label = k === 'vocals' ? 'Mélodie' : STEM_KINDS[k].label;
      await addStem(song, encodeWav([d], SYNTH_RATE, 16), `${label}.wav`, k);
      song.stems[song.stems.length - 1].label = label;
    }
  }
  onProgress('Paroles et accords…', 0.9);
  song.detectedChords = chordsFromNotes(mid, families);
  song.key = keyNameOf(mid, families);
  const lines = karaokeLines(mid);
  song.doc = { meta: {}, lines: lines.length ? placeChords(lines, song.detectedChords, 60 / (mid.bpm || 120)) : placeChords([], song.detectedChords) };
  song.analysis = { notes: `Importé depuis un fichier MIDI (${mid.tracks.length} pistes)${lines.length ? ' · paroles karaoké' : ''} · accords lus dans les notes` };
  finalize(song);
  await db.putSong(song);
  onProgress('Prêt', 1);
  return song;
}

function monophony(notes) {
  let overl = 0;
  for (let i = 1; i < notes.length; i++) if (notes[i].t < notes[i - 1].t + notes[i - 1].d - 0.05) overl++;
  return 1 - overl / Math.max(1, notes.length);
}

/** Où en est la préparation d'un morceau (pour l'écran Préparation et la bibliothèque). */
export function prepStatus(s) {
  const lines = s.doc?.lines || [];
  const lyric = lines.filter((l) => l.type === 'lyric' && l.text?.trim());
  const synced = lines.some((l) => l.s != null);
  const words = lines.some((l) => l.s != null && l.words?.length && !l.words[0].est);
  const chords = lines.reduce((n, l) => n + (l.chords?.length || 0), 0);
  const stems = (s.stems || []).some((x) => x.sep) || (s.stems || []).filter((x) => x.kind !== 'mix').length > 1;
  const score = !!s.score;
  const tab = s.score?.fmt === 'asciitab';
  return {
    stems, lyrics: lyric.length, synced, words, chords, bpm: s.bpm || null, score, tab, tabSynced: tab && !!s.score?.tabSync,
    ready: stems && (synced || !lyric.length) && (chords > 0 || !!s.detectedChords?.length),
  };
}
