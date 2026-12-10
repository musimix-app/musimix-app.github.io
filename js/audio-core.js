// MusiMix — noyau audio commun.
//
// 1. Le micro : tout MusiMix l'ouvre par ici (prise, écoute avec effets, accordeur, écoute des accords,
//    mélodie, piano, looper, diagnostic). Mêmes réglages partout (son brut : ni anti-écho, ni réduction de bruit,
//    ni volume automatique), le micro choisi dans les Réglages par défaut, et un message clair en cas d'échec.
//    Quand plus personne n'utilise le micro, on prévient l'appli (« mmx-mic-free ») : le lecteur rouvre alors
//    sa sortie son (écouteurs Bluetooth restés en mode « mains libres » sur Android).
//
// 2. Un contexte audio partagé pour les petits outils (accordeur, écoute des accords, mélodie, diagnostic,
//    sons d'accords) : un seul, jamais fermé, au lieu d'un par outil. Le lecteur, l'Omnichord, le Looper,
//    l'écoute avec effets et la prise gardent le leur : ils ont chacun besoin d'un réglage de latence précis.
//
// 3. explain(err) : une phrase compréhensible, avec quoi faire, pour les erreurs fréquentes.

const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
let open = 0;
let prefMic = null;
try { prefMic = localStorage.getItem('mmx-mic') || null; } catch { /* */ }

/** Micro choisi dans les Réglages (identifiant d'appareil), retenu pour tous les outils. */
export function setPreferredMic(id) { prefMic = id || null; try { if (id) localStorage.setItem('mmx-mic', id); else localStorage.removeItem('mmx-mic'); } catch { /* */ } }
export function preferredMic() { return prefMic; }

/**
 * Ouvre le micro. `audio` : contraintes en plus (channelCount, latency…) ; `deviceId` : un micro précis
 * (sinon celui des Réglages) ; `exact` : refuser un autre micro. Renvoie le flux ; le libérer en arrêtant
 * ses pistes, comme d'habitude (le noyau s'en aperçoit tout seul).
 */
export async function openMic({ deviceId, exact = false, audio = {} } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Ce navigateur ne donne pas accès au micro');
  const id = deviceId === undefined ? prefMic : deviceId;
  const c = { ...RAW, ...audio };
  if (id && id !== 'default') c.deviceId = exact ? { exact: id } : { ideal: id };
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: c }); } catch (err) {
    // le micro choisi a disparu (carte son débranchée) : on reprend le micro par défaut
    if (c.deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
      delete c.deviceId;
      stream = await navigator.mediaDevices.getUserMedia({ audio: c }).catch((e) => { throw explained(e); });
    } else throw explained(err);
  }
  track(stream);
  return stream;
}

function track(stream) {
  open++;
  let done = false;
  const free = () => {
    if (done) return; done = true; clearInterval(iv);
    open = Math.max(0, open - 1);
    if (!open) window.dispatchEvent(new Event('mmx-mic-free'));
  };
  // arrêt des pistes par l'outil (stop()) : pas d'événement, on regarde de temps en temps
  const iv = setInterval(() => { if (stream.getTracks().every((t) => t.readyState === 'ended')) free(); }, 1500);
  stream.getTracks().forEach((t) => t.addEventListener('ended', () => { if (stream.getTracks().every((x) => x.readyState === 'ended')) free(); }));
}

/** Nombre d'outils qui utilisent le micro en ce moment. */
export function micInUse() { return open; }

let shared = null;
/** Contexte audio commun des petits outils (créé au premier besoin, jamais fermé). */
export function sharedContext() {
  if (!shared || shared.state === 'closed') {
    const AC = window.AudioContext || window.webkitAudioContext;
    shared = new AC({ latencyHint: 'interactive' });
  }
  if (shared.state === 'suspended') shared.resume().catch(() => {});
  return shared;
}

function explained(err) {
  const e = new Error(explain(err));
  e.name = err?.name || 'Error';
  e.cause = err;
  return e;
}

/** Message clair (et quoi faire) pour une erreur courante : micro, réseau, stockage, carte son. */
export function explain(err) {
  const n = err?.name || '', m = String(err?.message || err || '');
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Micro refusé : autorise le micro pour MusiMix (icône à gauche de l’adresse, ou Réglages Android → Applis → MusiMix → Autorisations).';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Aucun micro trouvé : branche-le (ou la R20) et réessaie. Réglages → Tester mon matériel pour vérifier.';
  if (n === 'NotReadableError' || n === 'AbortError' && /audio|micro|device/i.test(m)) return 'Le micro est déjà pris par une autre appli (ReCord+, appel, dictaphone…) : ferme-la et réessaie.';
  if (n === 'QuotaExceededError' || /quota/i.test(m)) return 'Plus assez de place sur l’appareil : supprime des morceaux ou d’anciennes séparations (Réglages → Stockage).';
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(m) || n === 'TypeError' && /fetch/i.test(m)) return 'Pas de connexion internet (ou serveur injoignable) : réessaie une fois connecté.';
  if (/decode|EncodingError|Unable to decode/i.test(m) || n === 'EncodingError') return 'Fichier audio illisible : il est peut-être abîmé ou dans un format non pris en charge (essaie MP3, WAV ou M4A).';
  if (n === 'NotSupportedError') return 'Pas pris en charge par ce navigateur : essaie avec Chrome, ou avec l’appli Android.';
  return m || 'Erreur inconnue';
}

// Journal des dernières erreurs (y compris celles que l'appli avale sans rien dire) : joint au rapport
// de « Tester mon matériel », pour trouver vite la cause d'un souci.
const LOG = [];
export function logError(where, err) {
  LOG.push(`${new Date().toLocaleTimeString()} · ${where} · ${err?.name || ''} ${String(err?.message || err || '').slice(0, 200)}`);
  if (LOG.length > 30) LOG.shift();
}
export function recentErrors() { return LOG.slice(); }
if (typeof window !== 'undefined' && !window.__mmxErrLog) {
  window.__mmxErrLog = true;
  window.addEventListener('error', (e) => logError('page', e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => logError('promesse', e.reason));
}
