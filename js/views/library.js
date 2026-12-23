// MusiMix — bibliothèque des morceaux et setlists.

import { studioRelevant, studioInstallable } from '../studio.js';
import { db, uid } from '../db.js';
import { esc, icon, fmtTime, openMenu, toast, confirmBox, dialog } from '../ui.js';
import { exportPack, download, prepStatus, sepInfo, SEP_NAMES } from '../songs.js';
import { songKey } from '../render.js';
import { scanLibraryLevels } from '../levels.js';
import { keyName } from '../theory.js';
import { setlistDuration, fmtLong, GAPS } from '../concert.js';
import { explain } from '../audio-core.js';
import { Folders } from '../lib-folders.js';

export class LibraryView {
  constructor(app) { this.app = app; this.q = ''; this.sort = 'recent'; }

  async open() {
    this.songs = await db.allSongs();
    this.sort = (await this.app.prefs()).librarySort || 'recent';
    this.F = await Folders.load(); this.all = !!(await this.app.prefs()).libraryAll; this.picked = null;
    const asked = /[?&]d=([^&]+)/.exec(location.hash)?.[1]; this.folder = this.F.get(asked || this.app.libFolder)?.id || null; this.setFolder(this.folder, false);
    const el = document.createElement('section');
    el.className = 'view';
    el.innerHTML = `
      <header class="topbar">
        <button class="icon-btn lib-home" data-act="up" aria-label="Retour" title="Retour">${icon('back')}</button>
        <div class="spacer"></div>
        <button class="icon-btn" data-act="refresh" aria-label="Actualiser" title="Actualiser (synchro et mise à jour)">${icon('sync')}</button>
        <button class="studio-pill sync-pill" data-act="sync" hidden>${icon('sync')}<span></span></button>
        <button class="studio-pill" data-act="studio"><i></i><span>Studio</span></button>
      </header>
      <main class="library">
        <div class="lib-head">
          <div><nav class="crumbs" data-r="crumbs" aria-label="Dossiers" hidden></nav><h1 data-r="h1">Bibliothèque</h1><p data-r="count"></p></div>
          <div class="spacer"></div>
          <button class="btn primary" data-act="import">${icon('plus')} Ajouter un morceau</button>
        </div>
        <div data-r="jobs"></div>
        <div data-r="takes"></div>
        <div data-r="content"></div>
      </main>
      <div class="pickbar" data-r="pick" hidden></div>`;
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('input', (e) => { if (e.target.matches('[data-r="q"]')) { this.q = e.target.value; this.renderList(); } });
    this.wireDrag();
    this.renderStudio();
    this._st = () => this.renderStudio();
    this.app.studio.addEventListener('change', this._st);
    this.renderSync();
    this._sy = () => this.renderSync();
    this._pull = async () => { this.songs = await db.allSongs(); this.F = await Folders.load(); if (!this.F.get(this.folder)) this.setFolder(null, false); this.render(); };
    this.app.sync.addEventListener('change', this._sy);
    this.app.sync.addEventListener('pulled', this._pull);
    // partages suivis (liens d'amis) : nouveaux morceaux et mises à jour, tout seuls
    setTimeout(() => import('./shared.js').then((m) => m.checkShares()).then((n) => { if (n && this.el) { this._pull(); toast(`${n} morceau${n > 1 ? 'x' : ''} partagé${n > 1 ? 's' : ''} reçu${n > 1 ? 's' : ''}`); } }).catch(() => {}), 1500);
    setTimeout(() => scanLibraryLevels(), 3000); // repère les pistes vides de tous les morceaux, tranquillement
    this._tk = () => this.renderTakes();
    this.app.addEventListener('takes', this._tk);
    this.renderTakes();
    this._jobs = () => { this.renderJobs(); this.updatePastilles(); };
    this.app.addEventListener('jobs', this._jobs);
    this.render();
    this.renderJobs();
  }

  close() {
    this.app.studio.removeEventListener('change', this._st);
    this.app.removeEventListener('jobs', this._jobs);
    this.app.removeEventListener('takes', this._tk);
    this.app.sync.removeEventListener('change', this._sy);
    this.app.sync.removeEventListener('pulled', this._pull);
    this.el?.remove();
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
    // inutile d'afficher « Studio éteint » là où il ne peut pas s'installer et n'a jamais été réglé
    p.hidden = !studioRelevant(this.app.studio);
    p.className = 'studio-pill ' + st;
    p.querySelector('span').textContent = st === 'online' ? 'Studio connecté' : st === 'offline' ? 'Studio éteint' : 'Studio';
    p.title = st === 'online' ? `Le Studio répond (${this.app.studio.url})` : 'Le Studio prépare automatiquement les morceaux. Clique pour le configurer.';
  }

  render() {
    const n = this.songs.length, F = this.F, cur = F.get(this.folder), here = cur ? F.count(cur.id, this.songs) : n;
    this.el.querySelector('[data-r="count"]').textContent = n ? `${here} morceau${here > 1 ? 'x' : ''}` : '';
    this.el.querySelector('[data-r="h1"]').textContent = cur?.name || 'Bibliothèque';
    const cr = this.el.querySelector('[data-r="crumbs"]'); cr.hidden = !cur;
    cr.innerHTML = cur ? [`<button data-dir="">Bibliothèque</button>`, ...F.path(cur.id).slice(0, -1).map((x) => `<button data-dir="${x.id}">${esc(x.name)}</button>`)].join('<i>›</i>') : '';
    const c = this.el.querySelector('[data-r="content"]');
    if (!n) {
      c.innerHTML = `<div class="empty">
        <span class="faders" aria-hidden="true"><i></i><i></i><i></i></span>
        <h2>Ajoute ton premier morceau</h2>
        <p>Glisse un fichier audio ou MIDI ici. Le Studio sépare la voix et les instruments, synchronise les paroles et trouve les accords.</p>
        <div class="row"><button class="btn primary" data-act="import">${icon('upload')} Choisir un fichier</button><button class="btn" data-act="demo">Essayer la démo</button></div>
      </div>`;
      return;
    }
    c.innerHTML = `
      <div class="lib-tools">
        <label class="search">${icon('search')}<span class="sr">Rechercher</span><input type="search" data-r="q" placeholder="Titre, artiste, paroles…" value="${esc(this.q)}"></label>
        <div class="seg" role="tablist" aria-label="Trier">
          <button data-sort="recent" class="${this.sort === 'recent' ? 'on' : ''}">Récents</button>
          <button data-sort="title" class="${this.sort === 'title' ? 'on' : ''}">Titre</button>
          <button data-sort="artist" class="${this.sort === 'artist' ? 'on' : ''}">Artiste</button>
        </div>
        ${F.all().length && !cur ? `<div class="seg" role="tablist" aria-label="Afficher"><button data-all="" class="${this.all ? '' : 'on'}">Dossiers</button><button data-all="1" class="${this.all ? 'on' : ''}">Tout</button></div>` : ''}
        <span class="dir-acts"><button class="btn" data-act="new-dir">${icon('folder')} Nouveau dossier</button><button class="icon-btn" data-act="dir-tools" aria-label="Ranger" title="Ranger les morceaux">${icon('more')}</button></span>
      </div>
      <div class="legend" aria-hidden="true">
        <span><span class="knobs"><i class="knob voice on"></i></span>paroles synchronisées</span>
        <span><span class="knobs"><i class="knob harmony on"></i></span>accords</span>
        <span><span class="knobs"><i class="knob rhythm on"></i></span>pistes séparées</span>
      </div>
      <ul class="songs" data-r="list"></ul>`;
    this.renderList();
  }

  renderList() {
    const ul = this.el.querySelector('[data-r="list"]');
    if (!ul) return;
    const q = norm(this.q);
    // une recherche regarde partout ; sinon, le contenu du dossier ouvert (à la racine : les morceaux pas rangés)
    const F = this.F, flat = q || (this.all && !this.folder), dirs = flat ? (q ? F.all().filter((x) => norm(x.name).includes(q)) : []) : F.children(this.folder);
    let list = (flat ? this.songs : F.songsIn(this.folder, this.songs)).filter((s) => !q || norm(`${s.title} ${s.artist} ${s.doc?.lines?.map((l) => l.text || '').join(' ')}`).includes(q));
    const cmp = { recent: (a, b) => (b.lastPlayedAt || b.createdAt) - (a.lastPlayedAt || a.createdAt), title: (a, b) => (a.title || '').localeCompare(b.title || '', 'fr'), artist: (a, b) => (a.artist || '').localeCompare(b.artist || '', 'fr') || (a.title || '').localeCompare(b.title || '', 'fr') }[this.sort];
    list.sort(cmp);
    const dirRow = (x) => { const k = F.count(x.id, this.songs), sub = F.children(x.id).length; return `<li class="song-row dir-row" data-dir="${x.id}" tabindex="0" ${this.picked ? '' : 'draggable="true"'} aria-label="Dossier ${esc(x.name)}"><div class="t"><span class="dir-i">${icon('folder')}</span><div><b>${esc(x.name)}</b><span>${k ? `${k} morceau${k > 1 ? 'x' : ''}` : 'vide'}${sub ? ` · ${sub} dossier${sub > 1 ? 's' : ''}` : ''}${q && F.parentOf(x.id) ? ` · dans ${esc(F.label(F.parentOf(x.id)))}` : ''}</span></div></div><div class="meta"></div><button class="icon-btn more" data-act="dir-menu" aria-label="Actions pour le dossier ${esc(x.name)}">${icon('more')}</button></li>`; };
    if (!list.length && !dirs.length) { ul.innerHTML = `<li class="note" style="padding:20px 4px">${q ? `Aucun morceau ne correspond à « ${esc(this.q)} ».` : 'Ce dossier est vide. Touche « Ajouter un morceau », ou range ici des morceaux de ta bibliothèque.'}${!q && this.folder ? '<br><button class="btn small" data-act="fill" style="margin-top:12px">Choisir des morceaux à ranger ici</button>' : ''}</li>`; return; }
    ul.innerHTML = dirs.map(dirRow).join('') + list.map((s) => {
      const synced = s.doc?.lines?.some((l) => l.s != null && l.words?.length && !l.words[0].est) || s.doc?.lines?.some((l) => l.s != null);
      const chords = s.doc?.lines?.some((l) => l.chords?.length) || s.detectedChords?.length;
      const stems = s.stems.length > 1;
      const pst = this.pastille(s);
      const k = songKey(s);
      const sep = sepInfo(s), nv = (s.sepVersions || []).length;
      const sepTag = sep ? ` <i class="sep-q sep-${sep.quality}" title="Séparation ${esc(sep.name)}${nv ? ` · ${nv} autre${nv > 1 ? 's' : ''} version${nv > 1 ? 's' : ''} gardée${nv > 1 ? 's' : ''} : ${(s.sepVersions || []).map((v) => SEP_NAMES[v.quality] || 'Studio').join(', ')}` : ''}">${esc(sep.name)}${nv ? ` +${nv}` : ''}</i>` : '';
      const pk = this.picked?.has(s.id), where = flat && F.folderOf(s.id);
      return `<li class="song-row${this.picked ? ' picking' : ''}${pk ? ' picked' : ''}" data-id="${s.id}" tabindex="0" ${this.picked ? `role="checkbox" aria-checked="${!!pk}"` : 'draggable="true"'} aria-label="${esc(s.title)}${s.artist ? ', ' + esc(s.artist) : ''}">
        <div class="t"><b>${esc(s.title || 'Sans titre')}</b><div class="tl"><span class="ar">${esc(s.artist || '—')}${where ? ` · <span class="dir-tag">${icon('folder')}${esc(F.get(where).name)}</span>` : ''}</span><span class="tags">${s.shared ? ` <i class="shared-tag" title="Partagé par lien">partagé</i>` : s.sharedFrom ? ` <i class="shared-tag" title="Reçu d’un partage : se met à jour tout seul">reçu</i>` : ''}${sepTag}${pst}</span></div></div>
        <div class="meta">
          <span class="knobs" title="${[synced && 'Paroles synchronisées', chords && 'Accords', stems && 'Pistes séparées'].filter(Boolean).join(' · ') || 'Audio seul'}"><i class="knob voice ${synced ? 'on' : ''}"></i><i class="knob harmony ${chords ? 'on' : ''}"></i><i class="knob rhythm ${stems ? 'on' : ''}"></i></span>
          <span class="bpm">${s.bpm ? Math.round(s.bpm) + ' bpm' : ''}</span>
          <span class="dur">${s.duration ? fmtTime(s.duration) : ''}</span>
          <span class="key">${k ? esc(keyName(k)) : ''}</span>
        </div>
        <button class="icon-btn more" data-act="song-menu" aria-label="Actions pour ${esc(s.title)}">${icon('more')}</button>
      </li>`;
    }).join('');
  }

  renderTakes() {
    const box = this.el?.querySelector('[data-r="takes"]');
    if (!box) return;
    const n = this.app.takesNeed || 0;
    box.innerHTML = n ? `<div class="callout" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span>${n} prise${n > 1 ? 's' : ''} à copier dans ton dossier « Mes enregistrements ».</span><button class="btn small primary" data-act="takes-allow">Copier</button></div>` : '';
  }

  /** Pastille d'un morceau : En cours x % / En attente / À vérifier / À préparer (rien quand il est prêt). */
  pastille(s) {
    const j = [...this.app.jobs.values()].find((x) => x.songId === s.id);
    let c, t;
    if (j && j.error) { c = 'err'; t = 'Échec'; }
    else if (j && j.queued) { c = 'wait'; t = 'En attente'; }
    else if (j) { c = 'run'; t = `En cours ${Math.round((j.progress || 0) * 100)} %`; }
    else {
      const st = prepStatus(s);
      const noLyr = s.prepared && !st.lyrics && !s.prepared.instrumental;
      if (!st.ready || noLyr) { c = 'todo'; t = noLyr ? 'Paroles ?' : 'À préparer'; }
      else if (s.verify && !s.sharedFrom) { c = 'check'; t = 'À vérifier'; }
      // prêt : pas de pastille (seuls les morceaux qui demandent quelque chose en ont une) ; repère invisible gardé pour les mises à jour
      else return ` <span class="pst-none" data-pst="${s.id}" hidden></span>`;
    }
    return ` <button class="pst ${c}" data-prep="${s.id}" data-pst="${s.id}" title="Ouvrir la préparation">${t}</button>`;
  }

  updatePastilles() {
    const byId = new Map((this.songs || []).map((s) => [s.id, s]));
    this.el?.querySelectorAll('[data-pst]').forEach((b) => {
      const s = byId.get(b.dataset.pst);
      if (!s) return;
      const was = b.className;
      b.outerHTML = this.pastille(s).trim();
      // fin de préparation : on relit le morceau (pastille et pictos à jour)
      if (/\b(run|wait)\b/.test(was) && ![...this.app.jobs.values()].some((j) => j.songId === s.id)) db.getSong(s.id).then((x) => { if (x) { Object.assign(s, x); this.render(); } });
    });
  }

  renderJobs() {
    const box = this.el?.querySelector('[data-r="jobs"]');
    if (!box) return;
    // les morceaux déjà dans la bibliothèque ont leur pastille : ici seulement le Studio et les échecs
    const jobs = [...this.app.jobs.entries()].filter(([, j]) => !j.songId || j.error);
    if (!jobs.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<p class="section-title">En préparation</p><ul class="songs">${jobs.map(([k, j]) => `
      <li class="song-row job">
        <div class="t"><b>${esc(j.title)}</b><span>${esc(j.message || 'En attente du Studio…')}</span><div class="bar"><i style="width:${Math.round((j.progress || 0) * 100)}%"></i></div></div>
        <div class="meta">${j.error ? `<span style="color:#c42b2b">Échec</span>` : `${Math.round((j.progress || 0) * 100)} %`}</div>
        ${j.abort && !j.error ? `<button class="icon-btn" data-act="job-cancel" data-k="${esc(k)}" title="Annuler" aria-label="Annuler">${icon('close')}</button>`
          : j.error ? `<span class="job-acts">${j.retry ? `<button class="btn small" data-act="job-retry" data-k="${esc(k)}">Réessayer</button>` : ''}<button class="icon-btn" data-act="job-dismiss" data-k="${esc(k)}" title="Fermer" aria-label="Fermer">${icon('close')}</button></span>` : '<span></span>'}
      </li>`).join('')}</ul><p class="section-title">Morceaux</p>`;
  }

  onClick(e) {
    const pb = e.target.closest('[data-prep]');
    if (pb) { e.stopPropagation(); this.app.go(`#/play/${pb.dataset.prep}?prep=1`); return; }
    const allB = e.target.closest('[data-all]');
    if (allB) { this.all = !!allB.dataset.all; this.app.setPref('libraryAll', this.all); this.render(); return; }
    const sortB = e.target.closest('[data-sort]');
    if (sortB) { this.sort = sortB.dataset.sort; this.app.setPref('librarySort', this.sort); this.render(); return; }
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'up') { if (this.picked) this.pick(null); else if (this.folder) this.setFolder(this.F.parentOf(this.folder)); else this.app.go('#/'); }
      else if (a === 'new-dir') this.newFolder();
      else if (a === 'dir-menu') { e.stopPropagation(); this.dirMenu(act, act.closest('[data-dir]').dataset.dir); }
      else if (a === 'dir-tools') this.dirTools(act);
      else if (a === 'fill') { const to = this.folder; this.pick(new Set(), to); }
      else if (a === 'pick-ok') this.placePicked();
      else if (a === 'pick-no') this.pick(null);
      else if (a === 'pick-all') { this.el.querySelectorAll('.song-row[data-id]').forEach((r) => this.picked.add(r.dataset.id)); this.renderList(); this.renderPick(); }
      else if (a === 'import') this.app.importDialog();
      else if (a === 'demo') this.app.loadDemo();
      else if (a === 'settings') this.app.go('#/settings');
      else if (a === 'tuner') import('../tuner.js').then((m) => m.tunerDialog(this.app));
      else if (a === 'job-retry') this.app.jobs.get(act.dataset.k)?.retry?.();
      else if (a === 'job-dismiss') this.app.jobs.get(act.dataset.k)?.dismiss?.();
      else if (a === 'setlists') this.app.go('#/setlists');
      else if (a === 'compo') this.app.go('#/compo');
      else if (a === 'studio') this.app.studioDialog();
      else if (a === 'refresh') this.app.refresh();
      else if (a === 'takes-allow') this.app.autoExportTakes({ request: true });
      else if (a === 'sync') { const sy = this.app.sync; if (sy.state === 'reconnect') sy.connect().catch((err) => toast(explain(err), 6000)); else if (sy.state === 'error') this.app.go('#/settings'); else sy.run(); }
      else if (a === 'job-cancel') { this.app.jobs.get(act.dataset.k)?.abort?.(); }
      else if (a === 'song-menu') { e.stopPropagation(); this.songMenu(act, act.closest('[data-id]').dataset.id); }
      return;
    }
    const dir = e.target.closest('[data-dir]');
    if (dir) { this.setFolder(dir.dataset.dir || null); return; }
    const row = e.target.closest('.song-row[data-id]');
    if (row && this.picked) { const id = row.dataset.id; if (!this.picked.delete(id)) this.picked.add(id); const on = this.picked.has(id); row.classList.toggle('picked', on); row.setAttribute('aria-checked', String(on)); this.renderPick(); return; }
    if (row) this.app.go(`#/play/${row.dataset.id}`);
  }

  // ───────────────────────── dossiers
  /** Ouvre un dossier (null : la bibliothèque). Gardé dans l'adresse, et au retour d'un morceau. */
  setFolder(id, show = true) {
    this.folder = this.app.libFolder = id || null; const h = id ? `#/biblio?d=${id}` : '#/biblio';
    if (/^#\/biblio/.test(location.hash) && location.hash !== h) history.replaceState(history.state, '', h);
    if (show) { this.q = ''; this.render(); window.scrollTo(0, 0); }
  }
  async keep(msg) { await this.F.save(); this.render(); this.renderPick(); if (msg) toast(msg, 3000); }
  async newFolder(parent = this.folder) {
    const name = await askName('Nouveau dossier', '', { label: parent ? `Nom (dans « ${this.F.get(parent).name} »)` : 'Nom' }); if (!name) return null;
    this.F = await Folders.load(); const x = this.F.create(name, parent); if (!x) return null;
    if (this.all && !this.folder) { this.all = false; this.app.setPref('libraryAll', false); }
    await this.keep(`Dossier « ${x.name} » créé`); return x;
  }
  dirMenu(anchor, id) {
    const F = this.F, x = F.get(id); if (!x) return;
    openMenu(anchor, [
      { icon: 'plus', label: 'Y ranger des morceaux…', action: () => { this.setFolder(null, false); this.pick(new Set(), id); } },
      { icon: 'folder', label: 'Nouveau dossier à l’intérieur…', action: () => this.newFolder(id) },
      { icon: 'edit', label: 'Renommer…', action: async () => { const n = await askName('Renommer le dossier', x.name); if (n && F.rename(id, n)) this.keep(); } },
      F.all().length > 1 && { icon: 'next', label: 'Déplacer dans…', action: async () => { const to = await this.chooseFolder('Déplacer le dossier', { not: F.within(id), now: F.parentOf(id) }); if (to !== undefined && F.move(id, to)) this.keep('Dossier déplacé'); } },
      { icon: 'list', label: 'En faire une setlist', action: async () => { const L = F.within(id).flatMap((k) => F.songsIn(k, this.songs)).map((s) => s.id); if (!L.length) { toast('Ce dossier est vide'); return; } const l = { id: uid(), name: x.name, songs: L, createdAt: Date.now() }; await db.putSetlist(l); this.app.go(`#/setlists/${l.id}`); } },
      '-',
      { icon: 'trash', label: 'Supprimer le dossier', danger: true, action: async () => { const k = F.count(id, this.songs); if (k && !(await confirmBox('Supprimer ce dossier ?', `« ${x.name} » disparaît, mais ses ${k > 1 ? `${k} morceaux restent` : 'morceaux restent'} dans ta bibliothèque.`, { ok: 'Supprimer le dossier', danger: true }))) return; const up = F.parentOf(id); F.remove(id, this.songs); if (this.folder === id) this.setFolder(up, false); this.keep('Dossier supprimé, morceaux gardés'); } },
    ]);
  }
  dirTools(anchor) {
    openMenu(anchor, [
      { icon: 'check', label: 'Sélectionner plusieurs morceaux…', action: () => this.pick(new Set()) },
      { icon: 'sparkle', label: 'Ranger tout seul par artiste…', action: () => this.byArtist() },
    ]);
  }
  async byArtist() {
    const M = this.F.plan(this.songs), n = [...M.values()].reduce((a, x) => a + x.length, 0), alone = this.F.songsIn(null, this.songs).length - n;
    if (!n) { toast('Rien à ranger : tous les morceaux avec un artiste ont déjà un dossier', 4000); return; }
    if (!(await confirmBox('Ranger par artiste ?', `${n} morceau${n > 1 ? 'x' : ''} pas encore rangé${n > 1 ? 's' : ''} ${n > 1 ? 'vont' : 'va'} dans ${M.size} dossier${M.size > 1 ? 's' : ''}, un par artiste. Ceux qui ont déjà un dossier ne bougent pas.${alone ? ` ${alone} sans artiste ${alone > 1 ? 'restent' : 'reste'} dans la bibliothèque.` : ''}`, { ok: 'Ranger' }))) return;
    this.F = await Folders.load(); for (const [a, ids] of M) this.F.put(ids, this.F.create(a, null).id);
    this.all = false; this.app.setPref('libraryAll', false); this.setFolder(null, false); this.keep(`${n} morceau${n > 1 ? 'x' : ''} rangé${n > 1 ? 's' : ''} par artiste`);
  }
  /** Choisit un dossier : identifiant, null (aucun) ou undefined (annulé). */
  async chooseFolder(title, { not = [], now } = {}) {
    const row = (id, name, depth, i) => `<button type="button" class="dir-pick${id === (now || '') ? ' on' : ''}" data-close="${id || 'root'}" style="padding-left:${14 + depth * 22}px">${icon(i)}<span>${esc(name)}</span>${id === (now || '') ? icon('check') : ''}</button>`;
    const { done } = dialog(`<div class="dlg"><h2>${esc(title)}</h2><div class="dir-list">${row('', 'Aucun dossier (bibliothèque)', 0, 'list')}${this.F.tree().filter((x) => !not.includes(x.id)).map((x) => row(x.id, x.name, x.depth, 'folder')).join('')}</div><div class="actions"><button class="btn" data-close="new">${icon('plus')} Nouveau dossier</button><button class="btn ghost" data-close="">Annuler</button></div></div>`);
    const r = await done; if (!r) return undefined; if (r === 'root') return null;
    if (r === 'new') { const n = await askName('Nouveau dossier'); if (!n) return undefined; const x = this.F.create(n, null); return x ? x.id : undefined; }
    return r;
  }
  async place(ids, to) {
    if (to === undefined) to = await this.chooseFolder(ids.length > 1 ? `Ranger ${ids.length} morceaux dans…` : 'Ranger dans…', { now: ids.length === 1 ? this.F.folderOf(ids[0]) : undefined });
    if (to === undefined) return false;
    this.F.put(ids, to); this.picked = null; await this.keep(to ? `Rangé${ids.length > 1 ? 's' : ''} dans « ${this.F.get(to).name} »` : `Sorti${ids.length > 1 ? 's' : ''} du dossier`); return true;
  }
  /** Sélection de plusieurs morceaux ; to : dossier déjà choisi (on montre alors toute la bibliothèque). */
  pick(set, to) {
    if (!set && this._back) { this.all = this._back.all; this.setFolder(this._back.folder, false); this._back = null; }
    this.picked = set; this.pickTo = set ? to : undefined;
    if (set && to) { this._back = { all: this.all, folder: to }; this.folder = null; this.all = true; }
    this.render(); this.renderPick();
  }
  async placePicked() { const ids = [...this.picked], to = this.pickTo; if (!ids.length) return; const back = this._back; if (await this.place(ids, to)) { this.pickTo = undefined; this._back = null; if (back) { this.all = back.all; this.setFolder(to); } this.renderPick(); } }
  renderPick() {
    const b = this.el.querySelector('[data-r="pick"]'), n = this.picked?.size || 0; b.hidden = !this.picked; this.el.classList.toggle('is-picking', !!this.picked); if (!this.picked) return;
    b.innerHTML = `<span>${n ? `${n} choisi${n > 1 ? 's' : ''}` : 'Touche les morceaux'}</span><button class="btn small ghost" data-act="pick-all">Tous</button><button class="btn small ghost" data-act="pick-no">Annuler</button><button class="btn small primary" data-act="pick-ok" ${n ? '' : 'disabled'}>${this.pickTo ? `Ranger dans « ${esc(this.F.get(this.pickTo).name)} »` : 'Ranger dans…'}</button>`;
  }
  /** À la souris : glisser un morceau ou un dossier sur un dossier (ou sur le chemin, en haut). */
  wireDrag() {
    const T = 'application/x-musimix', el = this.el, over = (e) => e.dataTransfer?.types?.includes(T) && e.target.closest?.('[data-dir]');
    el.addEventListener('dragstart', (e) => { const r = e.target.closest?.('.song-row'); if (!r) return; this._drag = r.dataset.id ? { song: r.dataset.id } : { dir: r.dataset.dir }; e.dataTransfer.setData(T, '1'); e.dataTransfer.effectAllowed = 'move'; r.classList.add('dragging'); });
    el.addEventListener('dragend', () => { this._drag = null; el.querySelectorAll('.dragging, .over').forEach((x) => x.classList.remove('dragging', 'over')); });
    el.addEventListener('dragover', (e) => { const d = over(e); el.querySelectorAll('.over').forEach((x) => x !== d && x.classList.remove('over')); if (d && d.dataset.dir !== this._drag?.dir) { e.preventDefault(); d.classList.add('over'); } });
    el.addEventListener('drop', (e) => { const d = over(e), g = this._drag; if (!d || !g) return; e.preventDefault(); e.stopPropagation(); const to = d.dataset.dir || null; if (g.song) this.place([g.song], to); else if (g.dir !== to && this.F.move(g.dir, to)) this.keep('Dossier déplacé'); });
  }

  songMenu(anchor, id) {
    const s = this.songs.find((x) => x.id === id);
    const st = prepStatus(s);
    openMenu(anchor, [
      { head: 'Préparer', note: st.ready ? 'morceau prêt' : 'à faire une fois' },
      { icon: 'tap', label: 'Préparation du morceau…', strong: !st.ready, action: () => this.app.go(`#/play/${id}?prep=1`) },
      { icon: 'mix', label: sepInfo(s) ? `Refaire la séparation (actuelle : ${sepInfo(s).name}${s.sepVersions?.length ? ` +${s.sepVersions.length}` : ''})…` : 'Séparer les pistes…', action: () => this.app.separateDialog(s, { sepOnly: true }) },
      { head: 'Finaliser et partager' },
      { icon: 'pdf', label: 'PDF / Imprimer', action: () => this.app.printSong(s) },
      this.app.isAdmin && { icon: 'mix', label: 'Exporter pour Zoom R20', action: () => this.app.zoomExport(s) },
      { icon: 'folder', label: this.F.folderOf(id) ? `Changer de dossier (${this.F.get(this.F.folderOf(id)).name})…` : 'Ranger dans un dossier…', action: () => this.place([id]) },
      { icon: 'list', label: 'Ajouter à une setlist', action: () => this.app.addToSetlist(s) },
      { icon: 'plus', label: 'Faire une copie (ma version)…', action: () => this.app.copySong(s) },
      { icon: 'users', label: `Partager avec…${s.sharedWith && ((s.sharedWith.guests || s.sharedWith.people || []).length + (s.sharedWith.groups || []).length) ? ' (partagé)' : ''}`, action: () => this.app.shareWithDialog(s) },
      { icon: 'upload', label: s.shared ? 'Ne plus partager par lien' : 'Partager par lien', action: () => this.app.toggleShare(s) },
      { icon: 'download', label: 'Télécharger le pack (ZIP)', action: async () => { toast('Préparation du pack…'); const { blob, name } = await exportPack(s); download(blob, name); } },
      '-',
      { icon: 'trash', label: 'Supprimer', danger: true, action: async () => {
        if (!(await confirmBox('Supprimer ce morceau ?', `« ${s.title} » et ses pistes seront effacés${this.app.sync.enabled ? ' de tous tes appareils (synchro Google Drive)' : ' de cet appareil'}.`, { ok: 'Supprimer', danger: true }))) return;
        await db.deleteSong(id);
        this.songs = this.songs.filter((x) => x.id !== id);
        this.render();
        toast('Morceau supprimé');
      } },
    ]);
  }
}

export class SetlistsView {
  constructor(app) { this.app = app; }

  async open(id) {
    this.lists = await db.allSetlists();
    this.songs = await db.allSongs();
    this.current = id ? this.lists.find((l) => l.id === id) : null;
    const el = document.createElement('section');
    el.className = 'view';
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    el.addEventListener('change', (e) => this.onChange(e));
    this.render();
  }

  close() { this.el?.remove(); }

  render() {
    const sl = this.current;
    const byId = new Map(this.songs.map((s) => [s.id, s]));
    const head = `<header class="topbar">
        <button class="icon-btn" data-act="back" aria-label="Retour">${icon('back')}</button>
        <div class="song-title"><b>${sl ? esc(sl.name) : 'Setlists'}</b><span>${sl ? `${sl.songs.length} morceau${sl.songs.length > 1 ? 'x' : ''}` : 'Enchaîne tes morceaux pour une répétition ou un concert'}</span></div>
        <div class="spacer"></div>
        ${sl ? `<button class="icon-btn" data-act="rename" aria-label="Renommer">${icon('edit')}</button><button class="icon-btn" data-act="delete" aria-label="Supprimer la setlist">${icon('trash')}</button>` : ''}
      </header>`;
    let body;
    if (!sl) {
      body = `<main class="library">
        <div class="lib-head"><div><h1>Setlists</h1></div><div class="spacer"></div><button class="btn primary" data-act="new">${icon('plus')} Nouvelle setlist</button></div>
        ${this.lists.length ? `<ul class="songs">${this.lists.map((l) => `<li class="song-row" data-open="${l.id}"><div class="t"><b>${esc(l.name)}</b><span>${l.songs.map((id) => byId.get(id)?.title).filter(Boolean).slice(0, 4).map(esc).join(', ')}${l.songs.length > 4 ? '…' : ''}</span></div><div class="meta">${l.songs.length} titre${l.songs.length > 1 ? 's' : ''}</div><span></span></li>`).join('')}</ul>`
          : `<div class="empty"><h2>Aucune setlist</h2><p>Une setlist enchaîne les morceaux dans l’ordre. Une pédale Bluetooth peut passer au suivant (Page suivante).</p><div class="row"><button class="btn primary" data-act="new">Créer une setlist</button></div></div>`}
      </main>`;
    } else {
      const items = sl.songs.map((id, i) => {
        const s = byId.get(id);
        if (!s) return '';
        const k = songKey(s);
        return `<li class="set-item" data-i="${i}">
          <span class="num">${i + 1}</span>
          <div class="t" style="min-width:0"><b style="display:block;font:600 18px var(--font-display)">${esc(s.title)}</b><span class="note">${esc(s.artist || '')}${k ? ' · ' + esc(keyName(k)) : ''}${s.duration ? ' · ' + fmtTime(s.duration) : ''}</span>
            <button class="linklike set-note" data-act="note">${sl.notes?.[id] ? `📝 ${esc(sl.notes[id])}` : '＋ note de scène'}</button></div>
          <span><button class="icon-btn" data-act="up" aria-label="Monter">↑</button><button class="icon-btn" data-act="down" aria-label="Descendre">↓</button></span>
          <span><button class="icon-btn" data-act="play-i" aria-label="Jouer">${icon('play')}</button><button class="icon-btn" data-act="remove" aria-label="Retirer">${icon('close')}</button></span>
        </li>`;
      }).join('');
      const others = this.songs.filter((s) => !sl.songs.includes(s.id)).sort((a, b) => (a.title || '').localeCompare(b.title || '', 'fr'));
      body = `<main class="library">
        <div class="lib-tools" style="margin:16px 0"><button class="btn primary" data-act="concert" ${sl.songs.length ? '' : 'disabled'}>🎤 Mode concert</button><button class="btn" data-act="start" ${sl.songs.length ? '' : 'disabled'}>${icon('play')} Lancer la setlist</button><button class="btn" data-act="pdf" ${sl.songs.length ? '' : 'disabled'}>${icon('pdf')} PDF de la setlist</button></div>
        <p class="note set-sum">Durée : <b>${fmtLong(setlistDuration(sl, this.songs))}</b> avec les pauses · Pause entre les morceaux (mode concert) : <select data-act="gap" class="sel-sm">${GAPS.map((g) => `<option value="${g}" ${(sl.gap ?? 10) === g ? 'selected' : ''}>${g ? `${g} s` : 'aucune'}</option>`).join('')}</select></p>
        <ol class="set-list">${items || '<li class="note" style="padding:16px 4px">Ajoute des morceaux ci-dessous.</li>'}</ol>
        ${others.length ? `<p class="section-title">Ajouter</p><ul class="songs">${others.map((s) => `<li class="song-row" data-add="${s.id}"><div class="t"><b>${esc(s.title)}</b><span>${esc(s.artist || '')}</span></div><div class="meta"></div><span class="icon-btn">${icon('plus')}</span></li>`).join('')}</ul>` : ''}
      </main>`;
    }
    this.el.innerHTML = head + body;
  }

  async save() { await db.putSetlist(this.current); }

  async onChange(e) {
    if (e.target.dataset.act === 'gap' && this.current) { this.current.gap = +e.target.value; await this.save(); this.render(); }
  }

  async onClick(e) {
    const open = e.target.closest('[data-open]');
    if (open) { this.app.go(`#/setlists/${open.dataset.open}`); return; }
    const add = e.target.closest('[data-add]');
    if (add) { this.current.songs.push(add.dataset.add); await this.save(); this.render(); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    const i = +b.closest('[data-i]')?.dataset.i;
    const sl = this.current;
    if (a === 'back') this.app.go(sl ? '#/setlists' : '#/');
    else if (a === 'new') {
      const name = await askName('Nouvelle setlist', 'Répétition du samedi');
      if (!name) return;
      const l = { id: uid(), name, songs: [], createdAt: Date.now() };
      await db.putSetlist(l);
      this.app.go(`#/setlists/${l.id}`);
    } else if (a === 'rename') {
      const name = await askName('Renommer la setlist', sl.name);
      if (name) { sl.name = name; await this.save(); this.render(); }
    } else if (a === 'delete') {
      if (await confirmBox('Supprimer la setlist ?', 'Les morceaux restent dans ta bibliothèque.', { ok: 'Supprimer', danger: true })) { await db.deleteSetlist(sl.id); this.app.go('#/setlists'); }
    } else if (a === 'up' && i > 0) { [sl.songs[i - 1], sl.songs[i]] = [sl.songs[i], sl.songs[i - 1]]; await this.save(); this.render(); }
    else if (a === 'down' && i < sl.songs.length - 1) { [sl.songs[i + 1], sl.songs[i]] = [sl.songs[i], sl.songs[i + 1]]; await this.save(); this.render(); }
    else if (a === 'remove') { sl.songs.splice(i, 1); await this.save(); this.render(); }
    else if (a === 'play-i') this.app.playFromSetlist(sl, i);
    else if (a === 'start') this.app.playFromSetlist(sl, 0);
    else if (a === 'concert') this.app.playFromSetlist(sl, 0, { concert: true });
    else if (a === 'note') {
      const id = sl.songs[i];
      const v = await askName('Note de scène', sl.notes?.[id] || '', { optional: true, label: 'Ce qu’il faut te rappeler (capo 2, intro seul…)' });
      if (v == null) return;
      sl.notes = { ...(sl.notes || {}) };
      if (v) sl.notes[id] = v; else delete sl.notes[id];
      await this.save(); this.render();
    }
    else if (a === 'pdf') this.app.printSetlist(sl);
  }
}

export async function askName(title, value = '', { optional = false, label = 'Nom' } = {}) {
  const { done } = dialog(`<form method="dialog"><h2>${esc(title)}</h2><label class="field">${esc(label)}<input type="text" name="n" value="${esc(value)}" ${optional ? '' : 'required'} autofocus></label>
    <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" value="ok">Valider</button></div></form>`, {
    onOpen: (d, close) => {
      const f = d.querySelector('form');
      const inp = f.querySelector('input');
      inp.select();
      f.addEventListener('submit', (e) => { e.preventDefault(); close(inp.value.trim()); });
    },
  });
  return done;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
