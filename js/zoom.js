// MusiMix — export pour le Zoom R20 : un WAV 44,1 kHz par piste (tous calés à 0:00,
// même durée), un fichier MIDI des accords et de la basse, et la marche à suivre.

import { isEmptyStem } from './levels.js';
import { db } from './db.js';
import { esc, dialog, toast } from './ui.js';
import { writeZip } from './zip.js';
import { decodeAt, encodeWav } from './wav.js';
import { writeChordMidi } from './midi.js';
import { chordTimeline } from './sheet.js';
import { parseChord, transposeChord } from './theory.js';
import { sortStems, download } from './songs.js';
import { songKey } from './render.js';
import { keyName } from './theory.js';
import { explain } from './audio-core.js';

const RATE = 44100;
// noms compatibles R20 : sans accents ni espaces (soulignés à la place)
const ascii = (s, max = 40) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(new RegExp(`^(.{1,${max}})(_|$).*`), '$1').slice(0, max) || 'piste';

/** Pistes à exporter : après une séparation, le morceau d'origine n'est pas une piste du R20 (option « mix » à part). */
function zoomStems(song) {
  const st = sortStems(song.stems).filter((s) => !isEmptyStem(s)); // pistes vides : inutiles sur le R20
  return song.separation ? st.filter((s) => s.kind !== 'mix') : st;
}

export async function zoomDialog(app, song) {
  const prefs = await app.prefs();
  const st = { bits: 24, stereo: !!prefs.zoomStereo, mix: false, project: true };
  const nStems = zoomStems(song).length;
  const d = dialog(`<form method="dialog">
    <h2>Exporter pour le Zoom R20</h2>
    <p>Un fichier WAV 44,1 kHz / 24 bits par piste (${nStems} piste${nStems > 1 ? 's' : ''}), au format du R20, tous calés au début du morceau, plus les accords en MIDI pour la piste synthé.</p>
    <div class="opt-row"><span>Pistes<br><small class="note">mono : une piste du R20 par instrument</small></span><span class="seg"><button type="button" data-st="0">Mono</button><button type="button" data-st="1">Stéréo</button></span></div>
    <div class="opt-row"><span>Ajouter le morceau complet (mix)</span><label class="switch"><input type="checkbox" data-mix><i></i></label></div>
    <div class="opt-row"><span>Projet R20 prêt à ouvrir <small class="tag">essai</small><br><small class="note">toutes les pistes déjà en place : tu ouvres le projet sur le R20, sans importer (mono)</small></span><label class="switch"><input type="checkbox" data-proj checked><i></i></label></div>
    <div class="callout" data-r="size"></div>
    <div class="progress" hidden><i></i></div>
    <p class="note" data-r="msg"></p>
    <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-go>Créer le fichier</button></div>
  </form>`);
  const el = d.el;
  const refresh = () => {
    el.querySelectorAll('[data-bits]').forEach((b) => b.classList.toggle('on', +b.dataset.bits === st.bits));
    el.querySelectorAll('[data-st]').forEach((b) => b.classList.toggle('on', !!+b.dataset.st === st.stereo));
    const n = nStems + (st.mix ? 1 : 0);
    const used = n * (st.stereo ? 2 : 1);
    const mb = Math.round(((song.duration || 240) * RATE * (st.bits / 8) * (st.stereo ? 2 : 1) * n) / 1e6);
    el.querySelector('[data-r="size"]').innerHTML = `Environ <b>${mb} Mo</b> · ${used} piste${used > 1 ? 's' : ''} du R20 sur 16${used > 16 ? ' : <b>trop de pistes</b>, passe en mono' : ''}.`;
    el.querySelector('[data-go]').disabled = used > 16;
    const pj = el.querySelector('[data-proj]'); pj.disabled = st.stereo; if (st.stereo) pj.checked = false;
  };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bits]');
    if (b) { st.bits = +b.dataset.bits; refresh(); }
    const s = e.target.closest('[data-st]');
    if (s) { st.stereo = !!+s.dataset.st; refresh(); }
  });
  el.querySelector('[data-mix]').addEventListener('change', (e) => { st.mix = e.target.checked; refresh(); });
  el.querySelector('[data-proj]').addEventListener('change', (e) => { st.project = e.target.checked; refresh(); });
  el.querySelector('[data-go]').addEventListener('click', async (e) => {
    e.preventDefault();
    app.setPref('zoomStereo', st.stereo);
    const go = el.querySelector('[data-go]');
    go.disabled = true;
    const bar = el.querySelector('.progress');
    bar.hidden = false;
    const msg = el.querySelector('[data-r="msg"]');
    try {
      const { blob, name } = await buildZoomPack(song, st, (m, p) => { msg.textContent = m; bar.firstElementChild.style.width = Math.round(p * 100) + '%'; });
      download(blob, name);
      msg.textContent = st.project && !st.stereo ? 'Fichier créé. Décompresse-le et copie le dossier .zprj à la racine de la carte SD du R20 (voir LISEZ-MOI.txt).' : 'Fichier créé. Décompresse-le à la racine de la carte SD du R20 (voir LISEZ-MOI.txt).';
      go.textContent = 'Terminé';
      el.querySelector('[data-close]').textContent = 'Fermer';
      toast('Export Zoom R20 prêt');
    } catch (err) {
      console.error(err);
      msg.textContent = 'Échec : ' + explain(err);
      go.disabled = false;
    }
  });
  refresh();
}

export async function buildZoomPack(song, { bits = 24, stereo = false, mix = false, project = false } = {}, onProgress = () => {}) {
  const files = [];
  const proj = project && !stereo ? `${ascii(song.title, 12).toUpperCase() || 'MUSIMIX'}.zprj` : null;
  const lens = [];
  const stems = zoomStems(song);
  const duration = song.duration || 0;
  const N = Math.ceil((duration + 0.5) * RATE);
  const decoded = [];
  const names = [];
  let num = 0;
  for (let i = 0; i < stems.length; i++) {
    const s = stems[i];
    onProgress(`Conversion : ${s.label}…`, (i / (stems.length + 1)) * 0.9);
    const blob = await db.getBlob(s.blobId);
    if (!blob) continue;
    const buf = await decodeAt(blob, RATE);
    const chans = fit(buf, N, stereo);
    if (mix) decoded.push({ chans, vol: song.mix?.[s.id], kind: s.kind });
    num++;
    const fname = `${String(num).padStart(2, '0')}_${ascii(s.label, 16)}_${ascii(song.title, 32)}.wav`;
    names.push([fname, s.label]);
    lens.push(N);
    files.push({ name: proj ? `${proj}/${fname.replace(/\.wav$/i, '.WAV')}` : `AUDIO/${fname}`, data: encodeWav(chans, RATE, bits) });
    await new Promise((r) => setTimeout(r, 0));
  }
  if (mix && decoded.length) {
    onProgress('Morceau complet…', 0.9);
    const out = Array.from({ length: stereo ? 2 : 1 }, () => new Float32Array(N));
    const anySolo = decoded.some((x) => x.vol?.solo);
    for (const x of decoded) {
      if (x.kind === 'instrumental' && decoded.length > 2) continue;
      const g = (x.vol?.mute || (anySolo && !x.vol?.solo)) ? 0 : Math.pow(x.vol?.vol ?? 1, 1.6);
      x.chans.forEach((c, k) => { const o = out[k]; for (let i = 0; i < N; i++) o[i] += c[i] * g; });
    }
    let peak = 0;
    for (const c of out) for (let i = 0; i < N; i += 3) peak = Math.max(peak, Math.abs(c[i]));
    if (peak > 0.98) for (const c of out) for (let i = 0; i < N; i++) c[i] *= 0.98 / peak;
    num++;
    const fname = `${String(num).padStart(2, '0')}_Mix_${ascii(song.title, 32)}.wav`;
    names.push([fname, 'Morceau complet']);
    lens.push(N);
    files.push({ name: proj ? `${proj}/${fname.replace(/\.wav$/i, '.WAV')}` : `AUDIO/${fname}`, data: encodeWav(out, RATE, bits) });
  }
  // accords + basse en MIDI (sonnent en tonalité d'origine)
  const tl = chordTimeline(song.doc, duration, song.detectedChords).filter((c) => c.t != null);
  const bpm = Math.round(song.bpm || 120);
  const title = ascii(song.title, 32);
  if (tl.length) {
    const capo = 0;
    const chords = tl.map((c) => ({ ...c, name: capo ? transposeChord(c.name, capo, null) : c.name }));
    files.push({ name: `MIDI/Accords_${title}.mid`, data: writeChordMidi(chords, { bpm, title: song.title, parseChord }) });
  }
  if (proj) {
    onProgress('Projet R20…', 0.93);
    const [prj, disp] = await Promise.all([fetch('assets/r20/template.r20prj'), fetch('assets/r20/DISPLAY.ZBM')].map((p) => p.then((r) => { if (!r.ok) throw new Error('modèle de projet R20 introuvable'); return r.arrayBuffer(); })));
    files.push({ name: `${proj}/R20PRJDATA.r20prj`, data: r20Project(new Uint8Array(prj), names.map(([f], i) => ({ file: f.replace(/\.wav$/i, '.WAV'), samples: lens[i] }))) });
    files.push({ name: `${proj}/DATA/DISPLAY.ZBM`, data: new Uint8Array(disp) });
  }
  const k = songKey(song);
  files.push({ name: 'LISEZ-MOI.txt', data: '﻿' + readme(song, { proj, bits, stereo, names, bpm, key: k ? keyName(k) : '', midi: tl.length ? `MIDI/Accords_${title}.mid` : null }) });
  onProgress('Assemblage du fichier…', 0.96);
  const zip = await writeZip(files);
  onProgress('Prêt', 1);
  return { blob: zip, name: `ZoomR20_${title}.zip` };
}

/**
 * Fichier de projet du R20 (R20PRJDATA.r20prj), fabriqué à partir d'un vrai projet du R20 pris comme modèle
 * (format Zoom non documenté, déchiffré sur des projets de Gabriel) :
 *  - table des fichiers (SEQD, à partir de l'octet 7348, 104 octets par fichier) : nom (64 o.), longueur en
 *    échantillons (+72), longueur en 1/240 s (+84), piste d'origine (+96) ;
 *  - zones des pistes (SEQE, à partir de 21612, 20 octets chacune) : suivant (u16, ffff), occupé (1),
 *    piste (u8), fichier (u8), 0x64, début 0, fin en 1/240 s.
 */
export function r20Project(tpl, tracks) {
  const d = tpl.slice();
  const v = new DataView(d.buffer);
  const FT = 7348, FE = 104, SQ = 21612, RE = 20;
  if (String.fromCharCode(...d.subarray(0, 8)) !== 'ZOOM R20' || String.fromCharCode(...d.subarray(21588, 21592)) !== 'SEQE') throw new Error('modèle de projet R20 inattendu');
  d.fill(0, FT, FT + FE * 32);
  d.fill(0, SQ, SQ + RE * 64);
  v.setUint32(2796, 0, true); v.setUint32(2812, 0, true); // repères remis au début
  tracks.forEach((t, k) => {
    const o = FT + FE * k;
    const name = t.file.slice(0, 60);
    for (let i = 0; i < name.length; i++) d[o + i] = name.charCodeAt(i) & 0x7f;
    const len = Math.floor((t.samples * 240) / RATE); // comme le R20 (arrondi vers le bas)
    v.setUint32(o + 72, t.samples, true);
    v.setUint32(o + 84, len, true);
    v.setUint32(o + 96, k, true);
    const r = SQ + RE * k;
    v.setUint16(r, 0xffff, true);
    v.setUint32(r + 4, 1, true);
    d[r + 8] = k; d[r + 9] = k; v.setUint16(r + 10, 0x64, true);
    v.setUint32(r + 12, 0, true);
    v.setUint32(r + 16, len, true);
  });
  v.setUint32(6404, tracks.length, true); // prochaine zone libre
  v.setUint32(6408, 0xffffffff, true);
  return d;
}

/** Ramène un AudioBuffer à N échantillons, en mono (moyenne) ou stéréo. */
function fit(buf, N, stereo) {
  const L = buf.getChannelData(0);
  const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const n = Math.min(N, buf.length);
  if (stereo) {
    const a = new Float32Array(N), b = new Float32Array(N);
    a.set(L.subarray(0, n)); b.set(R.subarray(0, n));
    return [a, b];
  }
  const m = new Float32Array(N);
  for (let i = 0; i < n; i++) m[i] = (L[i] + R[i]) * 0.5;
  return [m];
}

function readme(song, { proj, bits, stereo, names, bpm, key, midi }) {
  const L = [];
  L.push(`${song.title || 'Morceau'}${song.artist ? ' - ' + song.artist : ''}`);
  L.push(`Export MusiMix pour Zoom R20 : WAV 44,1 kHz / ${bits} bits, ${stereo ? 'stéréo' : 'mono'}.`);
  L.push(`Tempo : ${bpm} BPM${key ? ' · Tonalité : ' + key : ''}`);
  L.push('');
  if (proj) {
    L.push(`1. Copie le dossier ${proj} (et le dossier MIDI) à la racine de la carte SD du R20,`);
    L.push('   à côté de tes autres projets (dossiers .zprj).');
    L.push(`2. Sur le R20 : PROJECT → choisis ${proj.replace('.zprj', '')} → ouvre-le. Toutes les pistes sont déjà en place, calées à 0:00.`);
    L.push('');
    L.push('C\'est un essai : si le R20 refuse d\'ouvrir le projet, copie les fichiers .WAV du dossier');
    L.push(`${proj} dans le dossier AUDIO de la carte, puis importe-les comme ci-dessous.`);
    L.push('');
  }
  L.push(`${proj ? 'Méthode manuelle — ' : ''}1. Copie les dossiers AUDIO et MIDI à la racine de la carte SD du R20`);
  L.push('   (s\'ils existent déjà, ajoute simplement ces fichiers dedans).');
  L.push('2. Sur le R20, crée un nouveau projet en 24 bits (Bit Depth 24-bit).');
  L.push(`3. Règle le tempo du projet sur ${bpm}.`);
  if (stereo) L.push('4. Couple les pistes par deux en stéréo (1-2, 3-4...) AVANT d\'importer.');
  L.push(`${stereo ? '5' : '4'}. Mets la tête de lecture tout au début du morceau.`);
  L.push(`${stereo ? '6' : '5'}. Pour chaque piste : touche deux fois une zone vide de la piste → Add Audio File → SD Card,`);
  L.push('   puis choisis le fichier. Tous les fichiers commencent à 0:00 et ont la même durée : ils restent calés.');
  if (midi) L.push(`${stereo ? '7' : '6'}. Accords : sur la piste synthé, charge ${midi.replace('MIDI/', '')} (dossier MIDI) avec « Ch All » : accords (piano) + basse.`);
  L.push('');
  L.push('Pistes :');
  names.forEach(([f, label], i) => {
    const track = stereo ? `${i * 2 + 1}-${i * 2 + 2}` : `${i + 1}`;
    L.push(`  Piste ${track.padEnd(5)} ← ${f}   (${label})`);
  });
  L.push('');
  L.push('Ensuite, tu mixes sur les faders du R20 : volume, panoramique, effets, et tu peux enregistrer');
  L.push('ta voix ou ta guitare sur les pistes libres par-dessus.');
  return L.join('\r\n') + '\r\n';
}

export { esc };
