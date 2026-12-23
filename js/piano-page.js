// MusiMix Piano — page piano.html de MusiMix : notes qui tombent, école, morceaux de la bibliothèque.
// piano.html#song-<id> ouvre un morceau de la bibliothèque (audio, pistes, grille, paroles, MIDI d'origine).

import { mountKeys } from './keys/view.js';
import { loadFiles, demoSong, fromMusimixSong } from './keys/model.js';
import { db } from './db.js';
import { mountSchool } from './keys/school.js';
import { keepScreenOn } from './wakelock.js';
import { explain } from './audio-core.js';
// l'administrateur a tout ; un invité a la bibliothèque, le jeu libre et le clavier MIDI (sans le parcours, la formation musicale ni les progrès) ;
// une personne sans accès vérifié (ou un invité hors ligne depuis plus de 7 jours) repasse par l'accueil, qui vérifie
let st = {}; try { st = JSON.parse(localStorage.getItem('mmx-access') || '{}'); } catch { /* */ }
const guest = st.role !== 'admin';
if (st.role !== 'admin' && !(st.role === 'guest' && Date.now() - (st.checked || 0) < 7 * 24 * 3600 * 1000)) location.replace('./');
if (guest) {
  const $ = (id) => document.getElementById(id);
  $('btn-start').textContent = 'Choisir un morceau'; $('btn-lib').hidden = $('btn-fm').hidden = true;
  $('btn-school').title = 'Bibliothèque de morceaux'; $('btn-school').querySelector('span').textContent = 'Morceaux';
  document.querySelector('.hero p').textContent = 'Branche ton piano ou ton clavier en USB, ouvre un morceau et suis les notes lumineuses. MusiMix compte les notes justes et les fausses, affiche la grille d’accords et les paroles, et joue le reste avec un vrai piano à queue.';
}
keepScreenOn();

const app = mountKeys(document.getElementById('app'), { soundsBase: 'assets/sounds/' });
const input = document.getElementById('file');
window.mmxPiano = app; // pour les tests
// la page Piano vérifie aussi les mises à jour (sinon elle pouvait rester longtemps sur une ancienne version)
import('./swupdate.js').then(({ autoUpdate }) => autoUpdate({
  canReload: () => !app.isBusy?.(),
  notify: () => app.toast?.('Nouvelle version prête : elle s’installera à la prochaine pause.', 5000),
}));
const school = mountSchool(document.body, app, { guest });
window.mmxSchool = school;
document.getElementById('btn-school').addEventListener('click', () => school.show());
document.getElementById('btn-start').addEventListener('click', async () => { await app.audio(); school.show(guest ? 'lib' : 'path'); });
document.getElementById('btn-lib').addEventListener('click', () => school.show('lib'));
document.getElementById('btn-fm').addEventListener('click', () => school.show('fm'));

async function openFiles(files) {
  if (!files?.length) return;
  try {
    const song = await loadFiles([...files]);
    if (!song.tracks.some((t) => t.notes.length) && !song.stems.length) { app.toast('Rien à jouer dans ces fichiers : ajoute un .mid, un pack MusiMix ou un audio avec sa grille.', 6000); return; }
    if (!song.tracks.some((t) => t.notes.length)) app.toast('Pas de notes MIDI : la grille d’accords devient les notes à jouer.', 5000);
    await app.open(song);
  } catch (e) {
    console.error(e);
    app.toast('Impossible d’ouvrir : ' + explain(e), 6000);
  }
}

input.addEventListener('change', () => { openFiles(input.files); input.value = ''; });
for (const id of ['btn-open', 'btn-open2']) document.getElementById(id).addEventListener('click', () => input.click());
for (const id of ['btn-free', 'btn-free2']) document.getElementById(id).addEventListener('click', () => { school.hide?.(); app.startFree(); });
document.getElementById('btn-demo').addEventListener('click', async () => { await app.audio(); await app.open(demoSong()); });

let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); depth++; document.body.classList.add('drop-on'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('drop-on'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', () => { depth = 0; document.body.classList.remove('drop-on'); }, true);
addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('drop-on'); openFiles(e.dataTransfer.files); });

// morceau de la bibliothèque MusiMix (piano.html#song-<id>)
async function openFromHash() {
  // piano.html#my-<id> : un morceau de « Mes morceaux » (MIDI déposé dans la bibliothèque MusiMix)
  const my = /^#my-(.+)$/.exec(location.hash)?.[1];
  if (my) { history.replaceState(null, '', location.pathname); await school.openMine(decodeURIComponent(my)); return; }
  const id = /^#song-(.+)$/.exec(location.hash)?.[1];
  if (!id) return;
  const ms = await db.getSong(decodeURIComponent(id));
  if (!ms) { app.toast('Morceau introuvable dans la bibliothèque.'); return; }
  try { await app.open(await fromMusimixSong(ms, (b) => db.getBlob(b))); } catch (e) { app.toast('Impossible d’ouvrir : ' + explain(e), 6000); }
}
addEventListener('hashchange', openFromHash);
openFromHash();
