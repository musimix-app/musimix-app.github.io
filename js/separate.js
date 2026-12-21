// MusiMix — séparation des pistes directement dans le navigateur (sans le Studio).
// Moteur : unblend (MIT, js/vendor/unblend) + onnxruntime-web sur la carte graphique (WebGPU).
//   « Qualité max » : BS-RoFormer 6 pistes (voix, batterie, basse, guitare, piano, autres) — WebGPU obligatoire.
//   « Rapide »      : HTDemucs 6 pistes — marche aussi sans WebGPU (plus lent sur le processeur).
// Les modèles sont téléchargés une fois depuis Hugging Face puis gardés dans le navigateur.

import { db } from './db.js';
import { decodeAt, encodeWav } from './wav.js';
import { encodeOpus, opusSupported } from './opus.js';
import { addSeparatedStems } from './songs.js';
import { levelOf } from './levels.js';
import { readZip } from './zip.js';

const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';
const KIND = { vocals: 'vocals', drums: 'drums', bass: 'bass', guitar: 'guitar', piano: 'piano', other: 'other' };

export const QUALITIES = {
  best: { model: 'bs_roformer_sw', label: 'Qualité max (BS-RoFormer, 6 pistes)', webgpu: true, shifts: 1, bitrate: 192000 },
  // Expert : 4 passages décalés moyennés (moins d'artefacts aux coupures), puis la voix refaite par un 2e modèle
  // spécialisé (Mel-Band RoFormer de Kim) et moyennée avec la 1re ; pistes enregistrées en Opus 256 kb/s.
  expert: { model: 'bs_roformer_sw', label: 'Pro (2 modèles, 4 passages — très long)', webgpu: true, shifts: 4, vocal: { model: 'melband_roformer_kim', shifts: 2 }, bitrate: 256000 },
  fast: { model: 'htdemucs_6s', label: 'Rapide (Demucs, 6 pistes)', webgpu: false, shifts: 1, bitrate: 160000 },
};

let lib = null;
// réseau capricieux : un deuxième essai avant d'abandonner (et pas de promesse ratée gardée en mémoire)
const loadLib = () => (lib ||= import('./vendor/unblend/index.js')
  .catch(() => new Promise((r) => setTimeout(r, 1500)).then(() => import(`./vendor/unblend/index.js?r=${Date.now()}`)))
  .catch((e) => { lib = null; throw e; }));

/** Téléphone ou tablette : la puce graphique partagée ne tient pas les gros modèles (350 à 950 Mo).
 *  Sur ces appareils, WebGPU saturait la mémoire graphique au point de faire redémarrer le téléphone :
 *  on y sépare uniquement en « Rapide », sur le processeur (plus lent, mais sans risque). */
export function isMobileDevice() {
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || !!window.Capacitor?.isNativePlatform?.()
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
export const isPhone = () => isMobileDevice() && !(/iPad|Tablet/i.test(navigator.userAgent) || (/Android/i.test(navigator.userAgent) && !/Mobile/i.test(navigator.userAgent)) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export async function gpuInfo() {
  if (isMobileDevice()) return { webgpu: false, f16: false, mobile: true };
  try {
    if (!navigator.gpu) return { webgpu: false, f16: false };
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return { webgpu: false, f16: false };
    return { webgpu: true, f16: a.features.has('shader-f16') };
  } catch { return { webgpu: false, f16: false }; }
}

/** Taille du téléchargement (Mo) et état du cache, pour l'afficher avant de lancer. */
export async function modelInfo(quality) {
  const { MODEL_ARTIFACTS } = await loadLib();
  const g = await gpuInfo();
  const q = QUALITIES[quality] || QUALITIES.best;
  const precision = q.webgpu && !g.f16 ? 'fp32' : 'fp16';
  const arts = [MODEL_ARTIFACTS[q.model][precision], ...(q.vocal ? [MODEL_ARTIFACTS[q.vocal.model][precision]] : [])];
  let cached = true;
  try { const c = await caches.open('unblend-models'); for (const a of arts) if (!(await c.match(a.url))) cached = false; } catch { cached = false; }
  return { ...g, precision, mb: Math.round(arts.reduce((x, a) => x + a.sizeBytes, 0) / 1e6), cached, usable: !q.webgpu || g.webgpu };
}

/**
 * Sépare la piste « Morceau » d'un morceau et l'enregistre avec ses nouvelles pistes.
 * onProgress({ progress 0..1, message })
 */
export async function separateSong(songId, { quality = 'best', keep = true, onProgress = () => {}, signal, studio = null } = {}) {
  const song = await db.getSong(songId);
  if (!song) throw new Error('Morceau introuvable');
  const src = song.stems.find((s) => s.kind === 'mix') || song.stems[0];
  const blob = src && (await db.getBlob(src.blobId));
  if (!blob) throw new Error('Pas de fichier audio à séparer');

  // Studio joignable (PC) : c'est lui qui sépare, quelle que soit la qualité demandée (plus rapide et plus propre).
  // Pro : seulement si le Studio a les mêmes modèles (version 1.1+), sinon il reste dans l'appli (la qualité d'abord)
  if (studio && (quality !== 'expert' || studio.info?.pro) && studioReady(studio)) {
    const r = await separateWithStudio(studio, song, src, blob, { quality, keep, onProgress, signal });
    if (r) return r;
    onProgress({ progress: 0, message: 'Studio injoignable : séparation dans l’appli' });
  }

  const { Separator } = await loadLib();
  let q = QUALITIES[quality] || QUALITIES.best;
  const g = await gpuInfo();
  if (q.webgpu && !g.webgpu) {
    q = QUALITIES.fast;
    onProgress({ progress: 0, message: g.mobile ? 'Sur téléphone ou tablette : mode rapide, sur le processeur' : 'Pas de carte graphique utilisable ici : mode rapide' });
  }
  const precision = q.webgpu && !g.f16 ? 'fp32' : 'fp16';

  // 0 → 0,15 : téléchargement du modèle (une seule fois) ; 0,15 → 0,9 : séparation (Expert : 2 modèles) ; 0,9 → 1 : enregistrement
  onProgress({ progress: 0, message: 'Chargement du moteur…' });
  onProgress({ progress: 0.02, message: 'Décodage de l’audio…' });
  const audio = await decodeAt(blob, 44100);
  const run = async (model, shifts, p0, p1, label) => {
    const sep = await Separator.load(model, {
      backend: g.webgpu ? 'webgpu' : 'wasm', precision, wasmPaths: ORT_WASM, numThreads: 1, signal,
      onProgress: (phase, loaded, total, source) => {
        if (phase === 'download') {
          const mb = (x) => Math.round(x / 1e6);
          onProgress({ progress: p0 + 0.1 * (p1 - p0) * (total ? loaded / total : 0), message: source === 'cache' ? 'Lecture du modèle enregistré…' : `Téléchargement du modèle${label ? ` (${label})` : ''}, une seule fois : ${mb(loaded)} / ${mb(total)} Mo` });
        } else onProgress({ progress: p0 + 0.1 * (p1 - p0), message: g.webgpu ? 'Préparation du modèle sur la carte graphique…' : 'Préparation du modèle…' });
      },
    });
    try {
      const t0 = performance.now();
      const a = p0 + 0.1 * (p1 - p0);
      return await sep.separate(audio, {
        signal, shifts,
        onProgress: (pp) => {
          const f = pp.fraction || 0;
          const el = (performance.now() - t0) / 1000;
          const left = f > 0.03 ? Math.max(0, el / f - el) : 0;
          const tl = left > 5400 ? ` · encore ~${Math.round(left / 3600)} h` : left ? ` · encore ~${Math.ceil(left / 60)} min` : '';
          onProgress({ progress: a + (p1 - a) * f, message: `Séparation${label ? ` (${label})` : ''}… ${Math.round(f * 100)} %${tl}` });
        },
      });
    } finally { sep.unload().catch(() => {}); }
  };
  let result;
  if (q.vocal) {
    result = await run(q.model, q.shifts, 0.03, 0.62, '1/2 : toutes les pistes, 4 passages');
    const v2 = await run(q.vocal.model, q.vocal.shifts, 0.62, 0.9, '2/2 : voix, modèle spécialisé');
    // voix : moyenne des deux modèles (l'ensemble enlève une partie des défauts propres à chacun)
    const a = result.stems.vocals, b = v2.stems.vocals;
    if (a && b && a.length === b.length) for (let k = 0; k < a.length; k++) a[k] = 0.5 * (a[k] + b[k]);
  } else result = await run(q.model, q.shifts ?? 1, 0.03, 0.9, '');

  // ── enregistrement des pistes (Opus si possible, sinon WAV)
  const names = Object.keys(result.stems).filter((n) => KIND[n]);
  const out = [];
  let i = 0;
  for (const name of names) {
    onProgress({ progress: 0.9 + 0.1 * (i++ / names.length), message: 'Enregistrement des pistes…' });
    const inter = result.stems[name];
    const n = inter.length / 2;
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let k = 0; k < n; k++) { L[k] = inter[2 * k]; R[k] = inter[2 * k + 1]; }
    delete result.stems[name];
    let file;
    if (opusSupported()) {
      try { file = { blob: await encodeOpus([L, R], 44100, { bitrate: q.bitrate || 192000 }), ext: 'opus' }; } catch (e) { console.warn('[séparation] Opus indisponible, WAV', e); }
    }
    if (!file) file = { blob: encodeWav([L, R], 44100, 16), ext: 'wav' };
    out.push({ kind: KIND[name], blob: file.blob, name: `${name}.${file.ext}`, level: levelOf([L, R]) });
  }
  const fresh = await db.getSong(songId);  // l'utilisateur a pu modifier le morceau pendant ce temps
  const qKey = Object.keys(QUALITIES).find((k) => QUALITIES[k] === q);
  await addSeparatedStems(fresh, out, src.id, q.vocal ? `${q.model} + ${q.vocal.model} (expert)` : q.model, { keep, quality: qKey });
  await db.putSong(fresh);
  return fresh;
}

/** Le Studio peut-il travailler maintenant ? (direct : il a répondu ; téléphone : fenêtre-passerelle ouverte) */
export function studioReady(studio) {
  if (!studio) return false;
  if (studio.mode === 'bridge') return !!studio.bridge && !studio.bridge.win?.closed && studio.info?.device !== 'Processeur';
  return studio.state === 'online' && studio.info?.device !== 'Processeur';
}

const STUDIO_KINDS = { vocals: 'vocals', drums: 'drums', bass: 'bass', guitar: 'guitar', piano: 'piano', other: 'other', instrumental: 'instrumental' };

/**
 * Séparation faite par MusiMix Studio sur le PC : l'audio y part, les pistes reviennent et s'ajoutent
 * comme une nouvelle version (paroles, accords et réglages du morceau ne bougent pas).
 * Renvoie null si le Studio n'a pas pu être joint avant l'envoi (l'appli sépare alors elle-même).
 */
async function separateWithStudio(studio, song, src, blob, { quality, keep, onProgress, signal }) {
  onProgress({ progress: 0.01, message: 'Envoi au Studio (PC)…' });
  const file = new File([blob], src.name || 'morceau', { type: blob.type || 'audio/mpeg' });
  const pro = !!studio.info?.pro;
  const fields = { title: song.title || '', artist: song.artist || '', quality: quality === 'fast' ? 'fast' : quality === 'expert' && pro ? 'pro' : 'best', only: 'stems' };
  const qName = { fast: 'Rapide', pro: 'Pro', best: 'Max' }[fields.quality]; // affiché du début à la fin
  let zip;
  try {
    if (studio.mode === 'bridge') await studio.openBridge();
    else if ((await studio.check()) !== 'online') return null;
  } catch { return null; }
  // Studio sans carte graphique (PC AMD, Intel…) : l'appli sépare mieux elle-même, sur la carte, par le navigateur
  if (studio.info?.device === 'Processeur') return null;
  zip = await studio.prepare(file, fields, (st) => {
    onProgress({ progress: 0.02 + 0.88 * Math.min(1, st.progress || 0), message: `Studio (PC) · ${qName} : ${st.message || (st.status === 'queued' ? 'en attente…' : 'préparation…')}` });
  }, { signal, ctx: { kind: 'sep', songId: song.id, srcId: src.id, pro, fq: fields.quality, keep } });
  onProgress({ progress: 0.92, message: 'Réception des pistes…' });
  return applyStudioStems(song.id, src.id, zip, { pro, fq: fields.quality, keep });
}

/** Pistes renvoyées par le Studio : ajoutées au morceau comme nouvelle version séparée (avec sa qualité). */
export async function applyStudioStems(songId, srcId, zip, { pro = true, fq = null, keep = true } = {}) {
  const files = await readZip(zip);
  const byName = new Map(files.map((f) => [f.name.split('/').pop(), f]));
  let meta = {};
  try { meta = JSON.parse(await byName.get('song.json').text()); } catch { /* */ }
  const out = [];
  for (const [k, name] of Object.entries(meta.stems || {})) {
    const kind = STUDIO_KINDS[k];
    const f = byName.get(name);
    if (!kind || !f) continue;
    const b = await f.blob();
    const ext = (name.split('.').pop() || 'mp3').toLowerCase();
    const type = { opus: 'audio/ogg; codecs=opus', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' }[ext] || 'audio/mpeg';
    out.push({ kind, blob: new Blob([b], { type }), name: `${k}.${ext}` });
  }
  if (!out.length) throw new Error('Le Studio n’a renvoyé aucune piste séparée.');
  const fresh = await db.getSong(songId);
  if (!fresh) throw new Error('Le morceau a été supprimé entre-temps.');
  const desc = meta.analysis?.notes?.match(/Séparation : ([^·]+)/)?.[1]?.trim() || '';
  if (!fq) fq = studioQualityOf(desc); // reprise d'une ancienne tâche : la qualité se lit dans le compte rendu du Studio
  if (/passages\)/.test(desc)) pro = true; // moteur Roformer du Studio : vraie qualité Max / Pro
  await addSeparatedStems(fresh, out, srcId || fresh.stems.find((x) => !x.sep && x.blobId)?.id, `studio${pro && fq !== 'fast' ? ' roformer' : ''}: ${desc || 'Roformer + Demucs'}`, { keep, quality: !pro ? 'other' : fq === 'pro' ? 'expert' : fq });
  await db.putSong(fresh);
  return fresh;
}

/** Qualité d'une séparation Studio d'après son compte rendu (« … (4+2 passages) » = Pro). */
export function studioQualityOf(desc = '') {
  const m = desc.match(/\((\d+)\+(\d+) passages\)/);
  if (m) return +m[1] >= 4 ? 'pro' : 'best';
  if (/htdemucs_6s|RoFormer|Roformer/.test(desc)) return 'best';
  return desc ? 'fast' : 'best';
}

/**
 * Réparation (une fois) : avant la 5.22.1, une séparation du Studio terminée pendant que l'appli était fermée
 * arrivait comme un NOUVEAU morceau (sans qualité affichée). On rattache ces pistes à leur morceau d'origine,
 * comme une version séparée avec sa qualité (lue dans le compte rendu du Studio), puis on retire le doublon.
 */
export async function repairStudioDuplicates() {
  const all = await db.allSongs();
  const norm = (t) => (t || '').trim().toLowerCase();
  const dups = all.filter((d) => d.source === 'studio' && !d.sharedFrom && /Séparation : /.test(d.analysis?.notes || '') && d.stems?.length && !d.stems.some((x) => x.sep || x.kind === 'mix'))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  let n = 0;
  for (const d of dups) {
    const o = all.find((x) => x.id !== d.id && x.source !== 'studio' && !x.sharedFrom && norm(x.title) === norm(d.title)
      && (x.stems || []).some((y) => y.blobId && !y.sep) && (!x.duration || !d.duration || Math.abs(x.duration - d.duration) < 2.5));
    if (!o) continue;
    try {
      const fresh = await db.getSong(o.id);
      const desc = d.analysis.notes.match(/Séparation : ([^·]+)/)?.[1]?.trim() || '';
      const q = studioQualityOf(desc);
      const out = [];
      for (const st of d.stems) { const b = st.blobId && (await db.getBlob(st.blobId)); if (b) out.push({ kind: st.kind, blob: b, name: st.name }); }
      if (!out.length) continue;
      const src = fresh.stems.find((y) => !y.sep && y.blobId && y.kind === 'mix') || fresh.stems.find((y) => !y.sep && y.blobId);
      await addSeparatedStems(fresh, out, src.id, `studio roformer: ${desc}`, { keep: true, quality: q === 'pro' ? 'expert' : q });
      // l'analyse du Studio (accords, tempo, tonalité) si le morceau d'origine n'en avait pas encore
      if (!fresh.doc?.lines?.some((l) => l.chords?.length) && d.doc?.lines?.length) fresh.doc = d.doc;
      for (const k of ['key', 'bpm', 'beats', 'downbeats', 'detectedChords', 'analysis', 'peaks', 'lang']) {
        const v = fresh[k];
        if ((v == null || v === '' || (Array.isArray(v) && !v.length)) && d[k] != null) fresh[k] = d[k];
      }
      if (d.shared && !fresh.shared) fresh.shared = d.shared;
      if (d.sharedWith) {
        const w = fresh.sharedWith || {};
        const u = (k) => [...new Set([...(w[k] || []), ...(d.sharedWith[k] || [])])];
        fresh.sharedWith = { guests: u('guests'), people: u('people'), groups: u('groups') };
      }
      await db.putSong(fresh);
      await db.deleteSong(d.id);
      o.stems = fresh.stems; // pour un 2e doublon du même morceau
      n++;
    } catch (e) { console.warn('[réparation studio]', d.title, e); }
  }
  return n;
}

// ───────────────────────────── nettoyage de la voix (enregistrements live) ──
// Par le Studio (carte graphique du PC) : trois modèles Roformer à la suite sur la piste de voix —
// public et bruit de salle, bruit de fond, réverbération de la salle — en qualité maximale.

/** La piste de voix à nettoyer (la voix séparée d'origine, pas une voix déjà nettoyée). */
export function voiceStem(song) {
  const v = (song.stems || []).filter((x) => x.kind === 'vocals' && !x.auto && !x.cleanOf && x.blobId);
  return v.find((x) => x.sep && !song.mix?.[x.id]?.mute) || v.find((x) => x.sep) || v[0] || null;
}

/**
 * La voix a-t-elle un fond permanent (public, salle) ? On compare le niveau des passages les plus calmes
 * (entre les phrases) à celui du chant : sur une voix studio, les silences sont 35 à 60 dB plus bas.
 */
export async function voiceNoisy(blob) {
  try {
    const buf = await decodeAt(blob, 8000);
    const x = buf.getChannelData(0), F = 400, rms = [];
    for (let i = 0; i + F <= x.length; i += F) { let e = 0; for (let k = i; k < i + F; k++) e += x[k] * x[k]; rms.push(Math.sqrt(e / F)); }
    const s = rms.filter((v) => v > 1e-6).sort((a, b) => a - b);
    if (s.length < 50) return { noisy: false };
    const lo = s[Math.floor(s.length * 0.1)], hi = s[Math.floor(s.length * 0.95)];
    const db_ = 20 * Math.log10(lo / hi);
    return { noisy: db_ > -32, floorDb: Math.round(db_) };
  } catch { return { noisy: false }; }
}

/** Le Studio sait-il nettoyer ? S'il est sur ce PC mais trop ancien, il se met à jour tout seul. */
export async function studioCanClean(studio, onProgress = () => {}) {
  if (!studioReady(studio)) return false;
  if (studio.info?.clean) return true;
  if (!studio.canControl) return false;
  onProgress({ progress: 0.01, message: 'Mise à jour du Studio (nettoyage de la voix)…' });
  try { await studio.update(); } catch { return false; }
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try { if ((await studio.check()) === 'online' && studio.info?.clean) return true; } catch { /* redémarre */ }
  }
  return false;
}

/** Nettoie la voix du morceau par le Studio ; ajoute « Voix nettoyée » au mixage (l'ancienne est coupée, pas effacée). */
export async function cleanVoice(songId, { studio, onProgress = () => {}, signal } = {}) {
  const song = await db.getSong(songId);
  const src = song && voiceStem(song);
  if (!src) throw new Error('Pas de piste de voix à nettoyer : sépare d’abord le morceau.');
  if (!(await studioCanClean(studio, onProgress))) throw new Error('Le nettoyage de la voix passe par MusiMix Studio sur ton PC (avec carte graphique) : lance-le, puis réessaie.');
  const blob = await db.getBlob(src.blobId);
  const file = new File([blob], src.name || 'voix.opus', { type: blob.type || 'audio/ogg' });
  const zip = await studio.prepare(file, { title: song.title || '', mode: 'clean', only: 'clean' }, (st) => {
    onProgress({ progress: 0.02 + 0.93 * Math.min(1, st.progress || 0), message: `Studio (PC) : ${st.message || 'nettoyage de la voix…'}` });
  }, { signal, ctx: { kind: 'clean', songId, srcId: src.id } });
  const fresh = await applyCleanVoice(songId, src.id, zip);
  onProgress({ progress: 1, message: 'Voix nettoyée' });
  return fresh;
}

/** Voix nettoyée renvoyée par le Studio : ajoutée au mixage, l'ancienne voix coupée (pas effacée). */
export async function applyCleanVoice(songId, srcId, zip) {
  const files = await readZip(zip);
  const byName = new Map(files.map((f) => [f.name.split('/').pop(), f]));
  let meta = {};
  try { meta = JSON.parse(await byName.get('song.json').text()); } catch { /* */ }
  const name = meta.stems?.vocals, f = name && byName.get(name);
  if (!f) throw new Error('Le Studio n’a pas renvoyé de voix nettoyée.');
  const ext = (name.split('.').pop() || 'opus').toLowerCase();
  const out = new Blob([await f.blob()], { type: { opus: 'audio/ogg; codecs=opus', flac: 'audio/flac', wav: 'audio/wav' }[ext] || 'audio/ogg' });
  const fresh = await db.getSong(songId);
  const src = fresh?.stems.find((x) => x.id === srcId);
  if (!src) throw new Error('Le morceau ou sa voix a été supprimé entre-temps.');
  // une voix nettoyée précédente (de la même voix) est remplacée
  for (const old of fresh.stems.filter((x) => x.cleanOf === src.id)) { if (old.blobId) await db.deleteBlob(old.blobId).catch(() => {}); delete fresh.mix?.[old.id]; }
  fresh.stems = fresh.stems.filter((x) => x.cleanOf !== src.id);
  const blobId = await db.putBlob(out), id = 'cv' + Date.now().toString(36);
  const st = { id, kind: 'vocals', label: 'Voix nettoyée', blobId, name, mime: out.type, size: out.size, sep: src.sep, cleanOf: src.id, cleanNotes: meta.analysis?.notes || '' };
  const at = fresh.stems.findIndex((x) => x.id === src.id);
  fresh.stems.splice(at + 1, 0, st);
  fresh.mix ||= {};
  fresh.mix[id] = { vol: 1, pan: 0, solo: false, ...(fresh.mix[src.id] || {}), mute: false };
  fresh.mix[src.id] = { ...(fresh.mix[src.id] || { vol: 1, pan: 0 }), mute: true, solo: false };
  await db.putSong(fresh);
  return fresh;
}
