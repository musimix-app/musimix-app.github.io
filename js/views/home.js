// MusiMix — page d'accueil : reprendre le dernier morceau + raccourcis vers les outils.

import { studioRelevant, studioInstallable } from '../studio.js';
import { db } from '../db.js';
import { esc, icon, toast } from '../ui.js';
import { explain } from '../audio-core.js';

const TILES = [
  { act: 'library', icon: 'lyrics', t: 'Bibliothèque', d: 'Tes morceaux : paroles, accords et pistes séparées.', c: 'amber', big: true },
  { act: 'piano', icon: 'piano', t: 'Piano', d: 'Notes qui tombent, parcours et formation musicale.', dg: 'Notes qui tombent, clavier MIDI, morceaux prêts à jouer.', c: 'piano', big: true }, // ouvert aux invités sans l'école (23/12/2026),
  { act: 'looper', icon: 'infinity', t: 'Looper', d: 'Joue, superpose tes couches : MusiMix cale le tempo et t’accompagne.', c: 'looper', big: true },
  { act: 'harpe', icon: 'omnichord', t: 'Omnichord', d: 'Boutons d’accords, plaque à gratter, rythmes.', c: 'pink', big: true }, // ouvert à tous (07/12/2026)
  { act: 'tabs', icon: 'neck', t: 'Tablatures', d: 'Tes fichiers Guitar Pro, affichés et joués avec tous les instruments.', c: 'tabs' },
  { act: 'compo', icon: 'sparkle', t: 'Composer', d: 'Une grille d’accords, avec suggestions et écoute.', c: 'blue' },
  { act: 'journal', icon: 'metro', t: 'Journal de pratique', d: 'Ton temps de jeu, tes progrès, les morceaux à revoir.', c: 'amber', admin: true, off: true }, // mis de côté (04/12/2026) : enlever « off: true » pour le remettre
  { act: 'setlists', icon: 'list', t: 'Setlists', d: 'Enchaîne tes morceaux pour un concert ou une répét.', c: 'pink' },
  { act: 'tuner', icon: 'tuner', t: 'Accordeur', d: 'Guitare, ukulélé ou tes propres accordages.', c: 'cyan' },
  { act: 'live', icon: 'wifi', t: 'En direct', d: 'Ton téléphone suit la tablette : même morceau, même endroit.', c: 'cyan' },
  { act: 'help', icon: 'info', t: 'Aide', d: 'Mode d’emploi. Un souci ? Écris à Gabriel en deux mots.', c: 'grey' },
  { act: 'settings', icon: 'settings', t: 'Réglages', d: 'Thème, son, Studio, synchro Google Drive.', c: 'grey' },
];

// ordre des tuiles choisi par l'utilisateur (sur cet appareil)
const ORDER_KEY = 'mmx-home-order';
function ordered(list) {
  let ord = []; try { ord = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]'); } catch { /* */ }
  if (!ord.length) return list;
  const pos = (a) => { const i = ord.indexOf(a); return i < 0 ? 1000 + list.findIndex((x) => x.act === a) : i; };
  return [...list].sort((a, b) => pos(a.act) - pos(b.act));
}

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
        <a class="brand" href="#/" aria-label="MusiMix, accueil"><svg class="brand-logo" viewBox="0 0 192 192" aria-hidden="true"><rect width="192" height="192" rx="44" fill="#f7f2ea"/><g stroke="#121216" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M32 180V66M96 180V96M160 180V66" stroke-width="15"/><path d="M32 70V50Q32 22 56 42L96 94L136 42Q160 22 160 50V70M96 92V100" stroke-width="26"/><line x1="32" y1="66" x2="32" y2="128" stroke-width="26"><animate attributeName="y2" values="128;112;146;128" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="7s" begin="-1s" repeatCount="indefinite"/></line><line x1="96" y1="96" x2="96" y2="142" stroke-width="26"><animate attributeName="y2" values="142;158;122;142" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="6.2s" begin="-3s" repeatCount="indefinite"/></line><line x1="160" y1="66" x2="160" y2="126" stroke-width="26"><animate attributeName="y2" values="126;146;110;126" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="7.6s" begin="-5s" repeatCount="indefinite"/></line></g><circle cx="32" cy="128" r="17" fill="#ff3d8b" stroke="#121216" stroke-width="6"><animate attributeName="cy" values="128;112;146;128" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="7s" begin="-1s" repeatCount="indefinite"/></circle><circle cx="96" cy="142" r="17" fill="#ffaf1b" stroke="#121216" stroke-width="6"><animate attributeName="cy" values="142;158;122;142" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="6.2s" begin="-3s" repeatCount="indefinite"/></circle><circle cx="160" cy="126" r="17" fill="#18c3cf" stroke="#121216" stroke-width="6"><animate attributeName="cy" values="126;146;110;126" keyTimes="0;0.333;0.667;1" calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" dur="7.6s" begin="-5s" repeatCount="indefinite"/></circle></svg><b>MusiMix</b></a>
        <div class="spacer"></div>
        <button class="icon-btn chat-btn" data-act="messages" aria-label="Messages" title="Messages"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z"/><path d="M8 8.5h8M8 11.5h5"/></svg><em data-r="chat-badge" hidden></em></button>
        <button class="icon-btn" data-act="refresh" aria-label="Actualiser" title="Actualiser (synchro et mise à jour)">${icon('sync')}</button>
        <button class="studio-pill sync-pill" data-act="sync" hidden>${icon('sync')}<span></span></button>
        <button class="studio-pill" data-act="studio"><i></i><span>Studio</span></button>
      </header>
      <main class="home">
        <div class="home-hero">
          
          <h1>${hello()}<span>.</span></h1>
          <p>Qu’est-ce qu’on joue aujourd’hui ?</p>
        </div>
        <div data-r="resume"></div>
        <div data-r="studio-offer"></div>
        <nav class="home-grid" aria-label="Raccourcis">
          ${ordered(TILES.filter((x) => !x.off && (!x.admin || this.app.isAdmin))).map((x) => `
            <button class="home-tile c-${x.c}${x.big ? ' big' : ''}" data-act="${x.act}">
              <span class="ht-ico">${icon(x.icon)}</span>
              <span class="ht-txt"><b>${x.t}</b><small>${(!this.app.isAdmin && x.dg) || x.d}</small>${x.act === 'library' ? '<em data-r="count"></em>' : ''}</span>
              <span class="ht-go" aria-hidden="true">${icon('chev')}</span>
            </button>`).join('')}
        </nav>
        <div class="home-reorder-bar"><button class="linklike" data-act="reorder">${icon('grid')} Déplacer les tuiles</button><button class="btn primary small" data-act="reorder-done" hidden>${icon('check')} Terminé</button><button class="linklike" data-act="reorder-reset" hidden>Ordre d’origine</button></div>
      </main>`;
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e), true);
    this.setupReorder();
    // logo : petits boutons qui bougent, sauf si l'appareil demande moins d'animations
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) el.querySelector('.brand-logo')?.pauseAnimations?.();
    this.renderStudio();
    if (this.app.chat?.ready) { const n = this.app.chat.unreadTotal(), b = el.querySelector('[data-r="chat-badge"]'); b.textContent = n > 99 ? '99+' : n; b.hidden = !n; }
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
    if (this._end) { window.removeEventListener('pointerup', this._end); window.removeEventListener('pointercancel', this._end); window.removeEventListener('pointermove', this._move); }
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

  // Sur un PC Windows où le Studio n'a jamais répondu : proposer de l'installer (une carte discrète).
  renderStudioOffer() {
    const box = this.el.querySelector('[data-r="studio-offer"]');
    if (!box) return;
    const ua = navigator.userAgent;
    const pc = studioInstallable() && !!ua;
    const st = this.app.studio.state;
    let later = 0; try { if (st === 'online') localStorage.setItem('mmx-studio-seen', '1'); later = +(localStorage.getItem('mmx-studio-offer') || 0); } catch { /* */ }
    let seen = false; try { seen = !!localStorage.getItem('mmx-studio-seen'); } catch { /* */ }
    const show = pc && st === 'offline' && !seen && Date.now() > later;
    if (!show) { box.innerHTML = ''; return; }
    if (box.firstChild) return;
    box.innerHTML = `<div class="studio-offer">
      <span class="so-ico">${icon('download')}</span>
      <div class="so-txt"><b>Tu es sur un PC : installe MusiMix Studio</b><small>Séparation voix / instruments de meilleure qualité, paroles calées mot à mot, accords et tempo, préparés automatiquement par ton PC.</small></div>
      <div class="so-act"><button class="btn primary small" data-so="install">Installer</button><button class="linklike" data-so="later">Plus tard</button><button class="linklike" data-so="never">Ne plus proposer</button></div>
    </div>`;
    box.addEventListener('click', (e) => {
      const a = e.target.closest('[data-so]')?.dataset.so;
      if (!a) return;
      e.stopPropagation();
      if (a === 'install') { this.app.studioDialog({ install: true }); return; }
      try { localStorage.setItem('mmx-studio-offer', String(a === 'never' ? 8.64e15 : Date.now() + 14 * 86400_000)); } catch { /* */ }
      box.innerHTML = '';
    });
  }

  renderStudio() {
    this.renderStudioOffer();
    const p = this.el.querySelector('[data-act="studio"]');
    const st = this.app.studio.state;
    // inutile d'afficher « Studio éteint » là où il ne peut pas s'installer et n'a jamais été réglé
    p.hidden = !studioRelevant(this.app.studio);
    p.className = 'studio-pill ' + st;
    p.querySelector('span').textContent = st === 'online' ? 'Studio connecté' : st === 'offline' ? 'Studio éteint' : 'Studio';
    p.title = st === 'online' ? `Le Studio répond (${this.app.studio.url})` : 'Le Studio prépare automatiquement les morceaux. Clique pour le configurer.';
  }

  // ---------- Déplacer les tuiles (appui long, glisser, animation douce) ----------
  setupReorder() {
    const grid = this.el.querySelector('.home-grid');
    this.grid = grid;
    let press = null, drag = null;
    const tiles = () => [...grid.querySelectorAll('.home-tile')];
    // animation « FLIP » : chaque tuile part de son ancienne place et glisse vers la nouvelle
    const flip = (mutate, skip) => {
      const before = new Map(tiles().map((t) => [t, t.getBoundingClientRect()]));
      mutate();
      for (const t of tiles()) {
        if (t === skip) continue;
        const a = before.get(t), b = t.getBoundingClientRect();
        const dx = a.left - b.left, dy = a.top - b.top;
        if (!dx && !dy) continue;
        t.style.transition = 'none';
        t.style.transform = `translate(${dx}px, ${dy}px)`;
        requestAnimationFrame(() => requestAnimationFrame(() => { t.style.transition = 'transform .3s cubic-bezier(.2,0,0,1), scale .3s cubic-bezier(.2,0,0,1)'; t.style.transform = ''; }));
      }
    };
    this._flip = flip;
    grid.addEventListener('contextmenu', (e) => { if (press || this.reordering) e.preventDefault(); });
    grid.addEventListener('pointerdown', (e) => {
      const t = e.target.closest('.home-tile'); if (!t || e.button > 0) return;
      press = { t, x: e.clientX, y: e.clientY, id: e.pointerId };
      if (this.reordering) { startDrag(e); return; }
      press.timer = setTimeout(() => { if (!press) return; navigator.vibrate?.(15); this.setReorder(true); startDrag(e); }, 480);
    });
    const startDrag = (e) => {
      const t = press.t;
      t.style.transition = 'scale .22s cubic-bezier(.2,0,0,1), box-shadow .22s';
      const p = (t.offsetParent || document.body).getBoundingClientRect();
      drag = { t, ox: press.x, oy: press.y, rx: p.left + t.offsetLeft, ry: p.top + t.offsetTop };
      t.classList.add('dragging');
      try { t.setPointerCapture(press.id); } catch { /* */ }
    };
    const onMove = (e) => {
      if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; return; }
      if (!drag) return;
      e.preventDefault();
      const t = drag.t;
      // place de la tuile dans la grille, sans son déplacement en cours (offset : insensible aux transformations)
      const place = () => { const p = (t.offsetParent || document.body).getBoundingClientRect(); return { x: p.left + t.offsetLeft, y: p.top + t.offsetTop }; };
      // la tuile suit le doigt
      let base = place();
      t.style.transform = `translate(${e.clientX - drag.ox + drag.rx - base.x}px, ${e.clientY - drag.oy + drag.ry - base.y}px)`;
      // où est le doigt ? On regarde les places « au repos » des tuiles (sans leur animation en cours) :
      // avant, on regardait leur position animée, et deux tuiles s'échangeaient sans arrêt (scintillement)
      const P = (t.offsetParent || document.body).getBoundingClientRect();
      const box = (o) => ({ l: P.left + o.offsetLeft, t: P.top + o.offsetTop, r: P.left + o.offsetLeft + o.offsetWidth, b: P.top + o.offsetTop + o.offsetHeight });
      const x = e.clientX, y = e.clientY;
      const others = tiles().filter((o) => o !== t);
      // tant que le doigt reste sur la tuile qu'on vient d'échanger, on ne refait rien
      if (drag.lock) { const k = box(drag.lock); if (x > k.l && x < k.r && y > k.t && y < k.b) return; drag.lock = null; }
      if (Date.now() - (drag.at || 0) < 180) return;
      const mine = box(t);
      if (x > mine.l && x < mine.r && y > mine.t && y < mine.b) return;
      let over = others.find((o) => { const k = box(o); return x > k.l && x < k.r && y > k.t && y < k.b; });
      let after = null;
      if (!over) {
        // case vide à côté d'une petite tuile seule sur sa ligne : on se met juste après elle
        const row = others.filter((o) => { const k = box(o); return y > k.t && y < k.b && k.r <= x; });
        if (row.length) after = row.reduce((a, o) => (box(o).r > box(a).r ? o : a));
        if (!after) return;
      }
      const list = tiles(), from = list.indexOf(t);
      flip(() => {
        if (after) after.after(t);
        else if (from < list.indexOf(over)) over.after(t); else over.before(t);
      }, t);
      drag.lock = over || null; drag.at = Date.now();
      navigator.vibrate?.(6); // petit « tic » comme sur Android
      this.saveOrder();
      base = place();
      t.style.transform = `translate(${e.clientX - drag.ox + drag.rx - base.x}px, ${e.clientY - drag.oy + drag.ry - base.y}px)`;
    };
    this._move = onMove;
    window.addEventListener('pointermove', onMove, { passive: false });
    const end = () => {
      if (press) clearTimeout(press.timer);
      press = null;
      if (!drag) return;
      const t = drag.t; drag = null;
      t.classList.remove('dragging');
      t.classList.add('settling');
      // la tuile lâchée se pose en douceur dans sa case
      t.style.transition = 'transform .28s cubic-bezier(.2,0,0,1), scale .28s cubic-bezier(.2,0,0,1), box-shadow .28s';
      t.style.transform = '';
      setTimeout(() => { t.classList.remove('settling'); t.style.transition = ''; }, 320);
      this.saveOrder();
      this._justDragged = Date.now();
    };
    // sur toute la page : la tuile déplacée dans la grille perd parfois la « capture » du doigt
    this._end = end;
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  setReorder(on) {
    this.reordering = on;
    this.grid.classList.toggle('reorder', on);
    this.el.querySelector('[data-act="reorder"]').hidden = on;
    this.el.querySelector('[data-act="reorder-done"]').hidden = !on;
    this.el.querySelector('[data-act="reorder-reset"]').hidden = !on;
  }

  saveOrder() {
    const ord = [...this.grid.querySelectorAll('.home-tile')].map((t) => t.dataset.act);
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(ord)); } catch { /* */ }
  }

  onClick(e) {
    // en mode « déplacer », toucher une tuile ne l'ouvre pas
    const tile = e.target.closest('.home-tile');
    if (tile && (this.reordering || Date.now() - (this._justDragged || 0) < 400)) { e.stopPropagation(); e.preventDefault(); return; }
    const ra = e.target.closest('[data-act]')?.dataset.act;
    if (ra === 'reorder') { this.setReorder(true); return; }
    if (ra === 'reorder-done') { this.saveOrder(); this.setReorder(false); toast('Ordre des tuiles enregistré', 1500); return; }
    if (ra === 'reorder-reset') {
      try { localStorage.removeItem(ORDER_KEY); } catch { /* */ }
      const byAct = new Map([...this.grid.querySelectorAll('.home-tile')].map((t) => [t.dataset.act, t]));
      this._flip(() => { for (const x of TILES) { const t = byAct.get(x.act); if (t) this.grid.appendChild(t); } });
      return;
    }
    const pl = e.target.closest('[data-play]');
    if (pl) { this.app.go(`#/play/${pl.dataset.play}`); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'library') { this.app.libFolder = null; this.app.go('#/biblio'); }
    else if (a === 'piano') location.href = 'piano.html';
    else if (a === 'compo') this.app.go('#/compo');
    else if (a === 'looper') this.app.go('#/looper');
    else if (a === 'harpe') this.app.go('#/harpe');
    else if (a === 'tabs') this.app.go('#/tabs');
    else if (a === 'setlists') this.app.go('#/setlists');
    else if (a === 'journal') this.app.go('#/journal');
    else if (a === 'tuner') import('../tuner.js').then((m) => m.tunerDialog(this.app));
    else if (a === 'live') this.app.liveDialog();
    else if (a === 'settings') this.app.go('#/settings');
    else if (a === 'help') this.app.go('#/aide');
    else if (a === 'studio') this.app.studioDialog();
    else if (a === 'refresh') this.app.refresh();
    else if (a === 'messages') this.app.go('#/messages');
    else if (a === 'sync') { const sy = this.app.sync; if (sy.state === 'reconnect') sy.connect().catch((err) => toast(explain(err), 6000)); else if (sy.state === 'error') this.app.go('#/settings'); else sy.run(); }
  }
}
