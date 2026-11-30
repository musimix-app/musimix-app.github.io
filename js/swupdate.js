// MusiMix — mises à jour : chaque page (appli et Piano) vérifie s'il y a une nouvelle version,
// et recharge toute seule dès qu'elle est installée, mais seulement quand rien n'est en cours
// (lecture, séparation, calage, enregistrement) : sinon elle attend le bon moment.

export function autoUpdate({ canReload = () => true, notify = () => {} } = {}) {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  let pending = false, reloading = false;
  const tryReload = () => {
    if (!pending || reloading) return;
    if (!canReload()) return;
    reloading = true;
    location.reload();
  };
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const check = () => reg.update().catch(() => {});
    // au retour sur l'appli, et toutes les 15 min
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 15 * 60 * 1000);
  }).catch(() => {});
  // la nouvelle version prend la main (elle s'active tout de suite) : on recharge pour l'utiliser en entier
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) { had = true; return; } // premier lancement : rien à recharger
    pending = true;
    if (canReload()) tryReload();
    else notify();
  });
  setInterval(tryReload, 5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') tryReload(); });
}
