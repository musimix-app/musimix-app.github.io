// MusiMix — l'écran reste allumé tant que MusiMix est ouvert et visible
// (lecture, calage, séparation, piano…). Le verrou est repris à chaque retour sur l'appli,
// car le navigateur le lâche dès qu'on change d'appli ou que l'écran s'éteint.

let lock = null, pending = false;

async function grab() {
  if (lock || pending || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  pending = true;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { lock = null; if (document.visibilityState === 'visible') setTimeout(grab, 1000); });
  } catch { /* refusé (économie de batterie, aperçu) : on réessaie au prochain geste */ } finally { pending = false; }
}

export function keepScreenOn() {
  grab();
  document.addEventListener('visibilitychange', grab);
  // certains navigateurs n'accordent le verrou qu'après un geste : on retente à chaque toucher
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { if (!lock) grab(); }, { passive: true, capture: true });
  // filet de sécurité pendant les longs calculs
  setInterval(() => { if (!lock) grab(); }, 30000);
}

export const screenKeptOn = () => !!lock;
