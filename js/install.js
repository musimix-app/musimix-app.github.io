// MusiMix — « comment installer l'appli » : étapes exactes selon l'appareil et le navigateur, bouton direct quand il existe.
// L'événement d'installation de Chrome / Edge est gardé dès l'ouverture de la page (index.html → window.mmxInstall).

import { esc, toast } from './ui.js';
import { state } from './access.js';

export const installed = () => !!window.Capacitor?.isNativePlatform?.() || matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)').matches || navigator.standalone === true;

/** Où est-on ? { os: 'ios' | 'android' | 'pc', nav: 'safari' | 'chrome' | 'edge' | 'samsung' | 'firefox' | 'inapp' | 'other', ipad } */
export function where(ua = navigator.userAgent, touch = navigator.maxTouchPoints || 0) {
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1), os = ipad || /iPhone|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : 'pc';
  const inapp = /FBAN|FBAV|FB_IAB|Instagram|Messenger|WhatsApp|Snapchat|TikTok|musical_ly|Line\/|GSA\/|; wv\)/.test(ua);
  const nav = inapp ? 'inapp' : /SamsungBrowser/.test(ua) ? 'samsung' : /EdgA?\/|EdgiOS/.test(ua) ? 'edge' : /Firefox|FxiOS/.test(ua) ? 'firefox' : /CriOS|Chrome\//.test(ua) ? 'chrome' : /Safari/.test(ua) ? 'safari' : 'other';
  return { os, nav, ipad };
}

const svg = (d) => `<svg class="ins-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  share: svg('<path d="M8 9.5H6V21h12V9.5h-2M12 15V3M8.5 6.2 12 2.8l3.5 3.4"/>'),
  plus: svg('<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8v8M8 12h8"/>'),
  dots: svg('<g fill="currentColor" stroke="none"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></g>'),
  hdots: svg('<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></g>'),
  bars: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  down: svg('<rect x="3.5" y="4" width="17" height="12.5" rx="2"/><path d="M12 7v6M9.5 10.8 12 13.2l2.5-2.4M8 20h8"/>'),
  ok: svg('<path d="m4.5 12.5 5 5 10-11"/>'),
  app: '<img class="ins-i" src="assets/icons/app-192.png" alt="">',
};
const START = [I.app, 'Ouvre <b>MusiMix</b> avec sa nouvelle icône, puis touche « Se connecter avec Google ».'];

/** Étapes [[dessin, texte]…] pour un appareil et un navigateur. */
export function steps({ os, nav, ipad }) {
  if (os === 'ios') {
    const out = [];
    if (nav === 'inapp') out.push([I.hdots, 'Cette page est ouverte dans une autre appli : touche le menu <b>···</b>, puis « Ouvrir dans Safari ».']);
    if (nav === 'chrome' || nav === 'edge') out.push([I.share, 'Touche <b>Partager</b>, à côté de l’adresse (sinon, ouvre ton lien dans <b>Safari</b>).']);
    else out.push([I.share, `Dans <b>Safari</b>, touche <b>Partager</b> (le carré avec une flèche), ${ipad ? 'en haut' : 'en bas'} de l’écran. Tu ne le vois pas ? Touche d’abord <b>···</b>.`]);
    out.push([I.plus, 'Fais défiler la liste vers le bas (ou touche « Voir plus »), puis touche <b>Sur l’écran d’accueil</b>.']);
    out.push([I.ok, 'Touche <b>Ajouter</b>, en haut à droite. Si « Ouvrir comme app web » est proposé, laisse-le activé.']);
    return [...out, START];
  }
  if (os === 'android') {
    if (nav === 'samsung') return [[I.bars, 'Touche le menu <b>☰</b>, en bas à droite.'], [I.plus, 'Touche <b>Ajouter la page à</b>, puis <b>Écran d’accueil</b>.'], [I.ok, 'Confirme avec <b>Ajouter</b>.'], START];
    const out = [];
    if (nav === 'inapp') out.push([I.dots, 'Cette page est ouverte dans une autre appli : touche le menu <b>⋮</b>, puis « Ouvrir dans Chrome ».']);
    if (nav === 'firefox') out.push([I.app, 'Ouvre plutôt ton lien dans <b>Chrome</b> : MusiMix y marche mieux.']);
    out.push([I.dots, 'Dans <b>Chrome</b>, touche le menu <b>⋮</b>, en haut à droite.']);
    out.push([I.down, 'Touche <b>Ajouter à l’écran d’accueil</b> (ou « Installer l’application »).']);
    out.push([I.ok, 'Touche <b>Installer</b>, puis attends quelques secondes que l’icône apparaisse.']);
    return [...out, START];
  }
  if (nav === 'safari') return [[I.share, 'Dans Safari sur Mac : menu <b>Fichier</b> → <b>Ajouter au Dock</b>.'], [I.ok, 'Clique sur <b>Ajouter</b>.'], START];
  return [[I.app, nav === 'firefox' ? 'Firefox n’installe pas toujours les applis : ouvre ton lien dans <b>Chrome</b> ou <b>Edge</b>.' : 'Ouvre MusiMix dans <b>Chrome</b> ou <b>Edge</b>.'], [I.down, 'Clique sur la petite icône <b>Installer</b>, à droite dans la barre d’adresse.'], [I.ok, 'Clique sur <b>Installer</b>.'], START];
}

const TABS = [['ios', 'iPhone / iPad'], ['android', 'Android'], ['pc', 'Ordinateur']];

/** Mon lien d'invitation, gardé sur cet appareil. */
export function myInvite() { const s = state(); return s.invite ? `${location.origin}${location.pathname}#/invite/${s.invite}${s.sponsor ? `/${s.sponsor}` : ''}` : ''; }

/**
 * iPhone : l'appli de l'écran d'accueil a sa propre mémoire, elle ne connaît pas l'invitation ouverte dans Safari.
 * On remet donc le lien dans l'adresse, et on retire le manifeste (qui ferait démarrer l'appli sans ce lien).
 */
export function keepInviteForIos() {
  if (where().os !== 'ios' || installed() || !myInvite()) return;
  document.querySelector('link[rel="manifest"]')?.remove();
  history.replaceState(null, '', myInvite());
}

/** Bloc « Installer » (onglets + étapes) ; à brancher avec wireInstall. */
export function installHtml() {
  const w = where();
  return `<div class="ins" data-ins><button type="button" class="btn primary ins-now" data-in="now" hidden>Installer MusiMix</button>
    <div class="ins-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-in="tab" data-os="${k}" aria-selected="${k === w.os}">${l}</button>`).join('')}</div>
    <ol class="ins-steps" data-r="ins"></ol>
    <p class="note" data-r="ins-n"></p></div>`;
}

export function wireInstall(root, onInstalled = () => {}) {
  const box = root.querySelector('[data-ins]'), w = where(); if (!box) return;
  const now = box.querySelector('[data-in="now"]');
  const show = (os) => {
    box.querySelectorAll('[data-in="tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.os === os)));
    box.querySelector('[data-r="ins"]').innerHTML = steps(os === w.os ? w : { os, nav: os === 'ios' ? 'safari' : 'chrome' }).map(([i, t]) => `<li>${i}<span>${t}</span></li>`).join('');
    const link = os === 'ios' && w.os === 'ios' ? myInvite() : '';
    box.querySelector('[data-r="ins-n"]').innerHTML = link ? 'Si MusiMix te demande ton lien d’invitation à la première ouverture, colle-le : <button type="button" class="linklike" data-in="copy">copier mon lien</button>' : os !== w.os ? 'Ouvre ton lien d’invitation sur cet autre appareil, puis suis ces étapes.' : '';
  };
  const ready = () => { now.hidden = !window.mmxInstall; };
  show(w.os); ready();
  window.addEventListener('mmx-install', ready);
  window.addEventListener('appinstalled', () => { window.mmxInstall = null; ready(); onInstalled(); }, { once: true });
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-in]'); if (!b) return;
    if (b.dataset.in === 'tab') show(b.dataset.os);
    if (b.dataset.in === 'copy') { try { await navigator.clipboard.writeText(myInvite()); toast('Lien copié'); } catch { prompt('Copie ce lien :', myInvite()); } }
    if (b.dataset.in === 'now' && window.mmxInstall) { const ev = window.mmxInstall; window.mmxInstall = null; ready(); try { await ev.prompt(); await ev.userChoice; } catch { /* étapes à la main */ } }
  });
}

/** Page « Installer MusiMix » (#/installer), ouverte à tous. */
export function installView() {
  const el = document.createElement('section'); el.className = 'view gate-view';
  el.innerHTML = `<main class="gate"><img src="assets/icons/icon-192.png" alt="" class="gate-logo"><h1>Installer MusiMix</h1><p>${installed() ? 'MusiMix est déjà installé sur cet appareil. Voici comment faire sur un autre.' : 'Une minute, et MusiMix s’ouvre comme une vraie appli, en plein écran.'}</p>${installHtml()}<div class="gate-acts"><a class="btn ghost" href="#/" data-g="open">Ouvrir MusiMix</a></div></main>`;
  keepInviteForIos(); wireInstall(el, () => toast('MusiMix est installé', 5000));
  return el;
}
