// MusiMix — page d'accueil : reprendre le dernier morceau + raccourcis vers les outils.

import { db } from '../db.js';
import { esc, icon, toast } from '../ui.js';

const TILES = [
  { act: 'library', icon: 'lyrics', t: 'Bibliothèque', d: 'Tes morceaux : paroles, accords et pistes séparées.', c: 'amber', big: true },
  { act: 'piano', icon: 'piano', t: 'Piano', d: 'Notes qui tombent, parcours et formation musicale.', c: 'piano', big: true },
  { act: 'looper', icon: 'infinity', t: 'Looper', d: 'Joue, superpose tes couches : MusiMix cale le tempo et t’accompagne.', c: 'looper', big: true },
  { act: 'compo', icon: 'sparkle', t: 'Composer', d: 'Une grille d’accords, avec suggestions et écoute.', c: 'blue' },
  { act: 'journal', icon: 'metro', t: 'Journal de pratique', d: 'Ton temps de jeu, tes progrès, les morceaux à revoir.', c: 'amber', admin: true },
  { act: 'setlists', icon: 'list', t: 'Setlists', d: 'Enchaîne tes morceaux pour un concert ou une répét.', c: 'pink' },
  { act: 'tuner', icon: 'tuner', t: 'Accordeur', d: 'Guitare, ukulélé ou tes propres accordages.', c: 'cyan' },
  { act: 'live', icon: 'wifi', t: 'En direct', d: 'Ton téléphone suit la tablette : même morceau, même endroit.', c: 'cyan' },
  { act: 'help', icon: 'info', t: 'Aide', d: 'Mode d’emploi. Un souci ? Écris à Gabriel en deux mots.', c: 'grey' },
  { act: 'settings', icon: 'settings', t: 'Réglages', d: 'Thème, son, Studio, synchro Google Drive.', c: 'grey' },
];

function hello() {
  const h = new Date().getHours();
  return h >= 18 || h < 5 ? 'Bonsoir' : 'Bonjour';
}

export class HomeView {
  constructor(app) { this.app = app; }

  async open() {
    this.songs = await db.allSongs();
    const el = document.createElement('section');
    el.className = 'view home-view';
    el.innerHTML = `
      <header class="topbar">
        <a class="brand" href="#/" aria-label="MusiMix, accueil"><img src="assets/icons/icon-192.png" alt=""><b>MusiMix</b></a>
        <div class="spacer"></div>
        <button class="icon-btn" data-act="refresh" aria-label="Actualiser" title="Actualiser (synchro et mise à jour)">${icon('sync')}</button>
        <button class="studio-pill sync-pill" data-act="sync" hidden>${icon('sync')}<span></span></button>
        <button class="studio-pill" data-act="studio"><i></i><span>Studio</span></button>
      </header>
      <main class="home">
        <div class="home-hero">
          <span class="home-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <h1>${hello()}<span>.</span></h1>
          <p>Qu’est-ce qu’on joue aujourd’hui ?</p>
        </div>
        <div data-r="resume"></div>
        <nav class="home-grid" aria-label="Raccourcis">
          ${TILES.filter((x) => (x.act !== 'piano' && !x.admin) || this.app.isAdmin).map((x) => `
            <button class="home-tile c-${x.c}${x.big ? ' big' : ''}" data-act="${x.act}">
              <span class="ht-ico">${icon(x.icon)}</span>
              <span class="ht-txt"><b>${x.t}</b><small>${x.d}</small>${x.act === 'library' ? '<em data-r="count"></em>' : ''}</span>
              <span class="ht-go" aria-hidden="true">${icon('chev')}</span>
            </button>`).join('')}
        </nav>
      </main>`;
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    this.renderStudio();
    this._st = () => this.renderStudio();
    this.app.studio.addEventListener('change', this._st);
    this.renderSync();
    this._sy = () => this.renderSync();
    this._pull = async () => { this.songs = await db.allSongs(); this.render(); };
    this.app.sync.addEventListener('change', this._sy);
    this.app.sync.addEventListener('pulled', this._pull);
    this.render();
  }

  close() {
    this.app.studio.removeEventListener('change', this._st);
    this.app.sync.removeEventListener('change', this._sy);
    this.app.sync.removeEventListener('pulled', this._pull);
    this.el?.remove();
  }

  render() {
    const n = this.songs.length;
    const c = this.el.querySelector('[data-r="count"]');
    if (c) c.textContent = n ? `${n} morceau${n > 1 ? 'x' : ''}` : 'Ajoute ton premier morceau';
    const recent = this.songs.filter((s) => s.lastPlayedAt).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt).slice(0, 3);
    const box = this.el.querySelector('[data-r="resume"]');
    if (!recent.length) { box.innerHTML = ''; return; }
    const [first, ...rest] = recent;
    box.innerHTML = `
      <section class="home-resume" aria-label="Reprendre">
        <button class="hr-main" data-play="${esc(first.id)}">
          <span class="hr-play">${icon('play')}</span>
          <span class="hr-txt"><small>Reprendre</small><b>${esc(first.title || 'Sans titre')}</b><span>${esc(first.artist || '')}</span></span>
        </button>
        ${rest.length ? `<div class="hr-more">${rest.map((s) => `
          <button class="hr-row" data-play="${esc(s.id)}"><b>${esc(s.title || 'Sans titre')}</b><span>${esc(s.artist || '')}</span></button>`).join('')}</div>` : ''}
      </section>`;
  }

  renderSync() {
    const p = this.el.querySelector('[data-act="sync"]');
    const sy = this.app.sync;
    p.hidden = !sy.enabled;
    p.className = 'studio-pill sync-pill ' + sy.state;
    p.querySelector('span').textContent = { syncing: 'Synchro…', reconnect: 'Synchro en pause', error: 'Synchro : problème' }[sy.state] || 'Synchronisé';
    p.title = sy.message || (sy.state === 'reconnect' ? 'Touche pour reprendre la synchro' : 'Synchronisation Google Drive');
  }

  renderStudio() {
    const p = this.el.querySelector('[data-act="studio"]');
    const st = this.app.studio.state;
    p.className = 'studio-pill ' + st;
    p.querySelector('span').textContent = st === 'online' ? 'Studio connecté' : st === 'offline' ? 'Studio éteint' : 'Studio';
    p.title = st === 'online' ? `Le Studio répond (${this.app.studio.url})` : 'Le Studio prépare automatiquement les morceaux. Clique pour le configurer.';
  }

  onClick(e) {
    const pl = e.target.closest('[data-play]');
    if (pl) { this.app.go(`#/play/${pl.dataset.play}`); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'library') this.app.go('#/biblio');
    else if (a === 'piano') location.href = 'piano.html';
    else if (a === 'compo') this.app.go('#/compo');
    else if (a === 'looper') this.app.go('#/looper');
    else if (a === 'setlists') this.app.go('#/setlists');
    else if (a === 'journal') this.app.go('#/journal');
    else if (a === 'tuner') import('../tuner.js').then((m) => m.tunerDialog(this.app));
    else if (a === 'live') this.app.liveDialog();
    else if (a === 'settings') this.app.go('#/settings');
    else if (a === 'help') this.app.go('#/aide');
    else if (a === 'studio') this.app.studioDialog();
    else if (a === 'refresh') this.app.refresh();
    else if (a === 'sync') { const sy = this.app.sync; if (sy.state === 'reconnect') sy.connect().catch((err) => toast(err.message, 6000)); else if (sy.state === 'error') this.app.go('#/settings'); else sy.run(); }
  }
}
