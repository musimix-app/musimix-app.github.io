// MusiMix — numéro de version de l'appli (le même que le cache du service worker, sw.js).
export const APP_VERSION = '5.10.3';

/** Affiche la version à côté du nom, dans la barre de titre (appli installée) et l'onglet. */
export function showVersionInTitle() {
  const tag = ` ${APP_VERSION}`;
  const fix = () => {
    const t = document.title || 'MusiMix';
    if (t.endsWith(tag)) return;
    document.title = t.replace(/ \d+\.\d+\.\d+$/, '') + tag;
  };
  fix();
  const el = document.querySelector('title');
  if (el) new MutationObserver(fix).observe(el, { childList: true, characterData: true, subtree: true });
}
