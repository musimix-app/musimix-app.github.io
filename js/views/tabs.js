// MusiMix — écran « Tablatures » : liste des fichiers (Guitar Pro et autres) et lecteur avec son propre son.
// Rien à voir avec la bibliothèque audio : aucune piste, aucun calage. alphaTab dessine, MusiMix joue (tabs-player.js).

import { db } from '../db.js';
import { esc, icon, toast, dialog, openMenu, confirmBox, pickFiles, fmtTime } from '../ui.js';
import { explain } from '../audio-core.js';
import { loadAlphaTab } from '../score.js';
import { getPart } from '../parts.js';
import { TabPlayer, scoreEvents, soundChoices, satOf, satSlider, withSat } from '../tabs-player.js';
import { AT_BASE, TAB_ACCEPT, allTabs, getTab, putTab, deleteTab, addTabs, readTab, copyTab, isShared } from '../tabs.js';

const PROFILES = { tab: 'Tab', both: 'Default', score: 'Score' };
const PREFS = 'mmx-tabs';
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || '{}') || {}; } catch { return {}; } };
const setPref = (patch) => { try { localStorage.setItem(PREFS, JSON.stringify({ ...prefs(), ...patch })); } catch { /* */ } };
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export class TabsView {
  constructor(app) { this.app = app; this.q = ''; }

  async open(id) {
    const tab = id ? await getTab(id) : null;
    if (id && !tab) { this.app.go('#/tabs'); return; }
    this.el = document.createElement('section');
    this.app.mount(this.el);
    this._pull = () => { if (!this.tab) this.reload(); };
    this.app.sync.addEventListener('pulled', this._pull);
    if (tab) await this.openPlayer(tab); else await this.openList();
  }

  close() {
    this.closed = true;
    this.app.sync.removeEventListener('pulled', this._pull);
    if (this._key) document.removeEventListener('keydown', this._key);
    this.pl?.destroy(); this.pl = null;
    try { this.api?.destroy(); } catch { /* */ }
    this.api = null; this.el?.remove();
  }

  // ─────────────────────────────────────────────────────── liste ──

  async openList() {
    this.el.className = 'view tabs-view';
    this.el.innerHTML = `<header class="topbar"><button class="icon-btn" data-a="home" aria-label="Retour à l’accueil">${icon('back')}</button><div class="song-title"><b>Tablatures</b><span>Guitar Pro et autres formats</span></div><div class="spacer"></div></header>
      <main class="library">
        <div class="lib-head"><div><h1>Tablatures</h1><p data-r="n"></p></div><div class="spacer"></div><button class="btn" data-a="new">${icon('edit')} Créer</button><button class="btn primary" data-a="add">${icon('plus')} Ajouter des fichiers</button></div>
        <div class="lib-tools" data-r="tools" hidden><label class="search">${icon('search')}<span class="sr">Rechercher</span><input type="search" data-r="q" placeholder="Titre, artiste, instrument"></label></div>
        <div data-r="list"></div>
      </main>`;
    this.el.querySelector('[data-r="q"]').addEventListener('input', (e) => { this.q = e.target.value; this.renderList(); });
    this.el.addEventListener('click', (e) => this.onList(e));
    await this.reload();
    import('./shared.js').then((m) => m.checkShares()).then((n) => { if (n && !this.closed && !this.tab) this.reload(); }).catch(() => {}); // tablatures que d'autres me partagent
  }

  async reload() { this.tabs = (await allTabs()).filter((t) => !t.hidden); if (this.el && !this.closed) this.renderList(); }

  renderList() {
    const box = this.el.querySelector('[data-r="list"]');
    if (!box) return;
    const n = this.tabs.length, words = norm(this.q).split(/\s+/).filter(Boolean);
    this.el.querySelector('[data-r="n"]').textContent = n ? `${n} tablature${n > 1 ? 's' : ''}` : '';
    this.el.querySelector('[data-r="tools"]').hidden = n < 6;
    if (!n) {
      box.innerHTML = `<div class="empty"><h2>Aucune tablature</h2><p>Ajoute tes fichiers : MusiMix les affiche et les joue avec tous leurs instruments, sans audio.</p>
        <p class="note">Guitar Pro (.gp, .gpx, .gp5, .gp4, .gp3), MusicXML, MIDI, Capella (.capx), tablatures en texte (guitare, basse, batterie), ou un ZIP qui en contient.</p>
        <div class="row"><button class="btn primary" data-a="add">${icon('plus')} Ajouter des fichiers</button><button class="btn" data-a="new">${icon('edit')} Créer une tablature</button><button class="btn ghost" data-a="paste">Coller une tablature en texte</button></div></div>`;
      return;
    }
    const list = this.tabs.filter((t) => words.every((w) => norm(`${t.title} ${t.artist} ${t.tracks?.join(' ')} ${t.fmt}`).includes(w)));
    box.innerHTML = list.length ? `<ul class="songs">${list.map((t) => `<li class="song-row tab-row" data-id="${esc(t.id)}">
        <button type="button" class="t tab-open" data-a="open"><b>${esc(t.title)}${t.sharedFrom ? ' <i class="shared-tag">reçue</i>' : isShared(t) ? ' <i class="shared-tag">partagée</i>' : ''}</b><span>${esc([t.sharedFrom?.from && `De ${t.sharedFrom.from}`, t.artist, (t.tracks || []).slice(0, 4).join(', ') + (t.tracks?.length > 4 ? `… (${t.tracks.length} pistes)` : '')].filter(Boolean).join(' · '))}</span></button>
        <span class="tab-fmt">${esc(t.fmt || '')}</span>
        ${t.sharedFrom ? '<span></span>' : `<button class="icon-btn" data-a="share" title="Choisir avec qui partager" aria-label="Partager ${esc(t.title)} avec…">${icon('users')}</button>`}
        <button class="icon-btn" data-a="more" aria-label="Actions pour ${esc(t.title)}">${icon('more')}</button></li>`).join('')}</ul>
      <p class="tab-paste"><button class="linklike" data-a="paste">Coller une tablature en texte</button></p>` : '<div class="empty"><p>Rien ne correspond à cette recherche.</p></div>';
  }

  async onList(e) {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = b.closest('[data-id]')?.dataset.id, a = b.dataset.a;
    if (a === 'home') this.app.go('#/');
    if (a === 'open') this.app.go('#/tabs/' + id);
    if (a === 'add') this.handleFiles(await pickFiles({ accept: this.anyFile() ? '' : TAB_ACCEPT }));
    if (a === 'paste') this.paste();
    if (a === 'new') { try { const { newTab } = await import('./tab-edit.js'); const t = await newTab(); if (t) this.app.go(`#/tabs/${t.id}/edit`); } catch (err) { toast(explain(err), 6000); } }
    if (a === 'share') this.share(this.tabs.find((x) => x.id === id), () => this.reload());
    if (a === 'more') { const t = this.tabs.find((x) => x.id === id); openMenu(b, this.actions(t, () => this.reload())); }
  }

  /** Téléphones et tablettes : ils ne connaissent pas « .gp5 » et grisent ces fichiers ; on laisse tout choisir. */
  anyFile() { return /Android|iPhone|iPad|Macintosh.*Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)); }

  /** Privée, ou partagée avec des invités et des groupes (mêmes cases que pour les morceaux). */
  async share(t, after) {
    await this.app.shareWithDialog(t, { title: t.title, what: 'La tablature', load: async () => ({ ...((await getTab(t.id)) || t) }), store: putTab });
    if (!this.closed) after?.();
  }

  /** Modifier les notes. Un fichier importé : l'original ou une copie, au choix. Reçu : toujours une copie. */
  async edit(t) {
    let id = t.id;
    if (t.sharedFrom || !t.made) {
      const r = t.sharedFrom ? 'copy' : await dialog(`<div class="dlg"><h2>Modifier « ${esc(t.title)} »</h2><p>Ce fichier vient d’ailleurs. Tu peux garder l’original intact et travailler sur une copie.</p><p class="note">L’enregistrement se fait au format Guitar Pro récent (.gp).</p><div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn" data-close="same">Modifier l’original</button><button class="btn primary" data-close="copy">Travailler sur une copie</button></div></div>`).done;
      if (!r) return;
      if (r === 'copy') { try { const c = await copyTab((await getTab(t.id)) || t); id = c.id; toast(`Copie créée : « ${c.title} »`, 4000); } catch (e) { toast(explain(e), 5000); return; } }
    }
    this.app.go(`#/tabs/${id}/edit`);
  }

  actions(t, after) {
    const mine = !t.sharedFrom;
    return [
      { icon: 'tuner', label: mine ? 'Modifier les notes' : 'Modifier les notes (sur une copie)', action: () => this.edit(t) },
      mine && { icon: 'users', label: `Partager avec…${isShared(t) ? ' (partagée)' : ''}`, action: () => this.share(t, after) },
      !mine && { icon: 'edit', label: 'En faire ma version', action: async () => { try { const c = await copyTab(t); toast(`« ${c.title} » : à toi, privée`, 4000); this.app.go('#/tabs/' + c.id); } catch (e) { toast(explain(e), 5000); } } },
      mine && { icon: 'edit', label: 'Titre et artiste…', action: async () => {
        const { done } = dialog(`<form class="dlg"><h2>Titre et artiste</h2><label class="field">Titre<input name="t" value="${esc(t.title)}" required></label><label class="field">Artiste<input name="a" value="${esc(t.artist)}"></label><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Enregistrer</button></div></form>`, {
          onOpen: (d, close) => d.querySelector('form').addEventListener('submit', (ev) => { ev.preventDefault(); close({ title: ev.target.t.value.trim(), artist: ev.target.a.value.trim() }); }) });
        const r = await done;
        if (r?.title) { Object.assign(t, r); await putTab(t); after?.(); }
      } },
      { icon: 'download', label: 'Télécharger le fichier', action: async () => {
        const blob = await db.getBlob(t.blobId);
        if (!blob) { toast('Fichier pas encore reçu sur cet appareil'); return; }
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = t.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      } },
      !mine && { icon: 'trash', label: 'Retirer de ma liste', danger: true, action: async () => {
        await putTab({ ...((await getTab(t.id)) || t), hidden: true }); toast('Retirée de ta liste'); if (this.tab) this.app.go('#/tabs'); else after?.();
      } },
      mine && { icon: 'trash', label: 'Supprimer', danger: true, action: async () => {
        if (!(await confirmBox('Supprimer cette tablature ?', `« ${t.title} » sera supprimée de tous tes appareils${isShared(t) ? ' et de chez les personnes à qui tu l’as partagée' : ''}.`, { ok: 'Supprimer', danger: true }))) return;
        await deleteTab(t.id); toast('Tablature supprimée'); if (this.tab) this.app.go('#/tabs'); else after?.();
      } },
    ].filter(Boolean);
  }

  /** Fichiers choisis ou déposés sur l'écran. */
  async handleFiles(files) {
    if (!files?.length || this._adding) return;
    this._adding = true;
    toast('Lecture des tablatures…', 60000);
    try {
      const { added, errors } = await addTabs(files, (i, n) => { if (n > 1) toast(`Lecture des tablatures : ${i} sur ${n}`, 60000); });
      if (errors.length) {
        toast(added.length ? `${added.length} ajoutée${added.length > 1 ? 's' : ''}` : 'Rien n’a été ajouté');
        dialog(`<div class="dlg"><h2>${errors.length > 1 ? `${errors.length} fichiers non ajoutés` : 'Fichier non ajouté'}</h2><ul class="tab-errs">${errors.slice(0, 30).map((x) => `<li><b>${esc(x.name)}</b><br>${esc(x.msg)}</li>`).join('')}</ul><div class="actions"><button class="btn primary" data-close="">Compris</button></div></div>`);
      } else toast(added.length > 1 ? `${added.length} tablatures ajoutées` : added.length ? 'Tablature ajoutée' : 'Aucune tablature dans ce ZIP');
      if (added.length === 1 && !errors.length) this.app.go('#/tabs/' + added[0].id);
      else if (!this.tab) this.reload(); else this.app.go('#/tabs');
    } catch (err) { toast(explain(err), 6000); } finally { this._adding = false; }
  }

  async paste() {
    const { done } = dialog(`<form class="dlg tab-paste-d"><h2>Coller une tablature en texte</h2><label class="field">Titre<input name="t" required></label><label class="field">Artiste<input name="a"></label>
      <label class="field">Tablature<textarea name="x" rows="10" required spellcheck="false" placeholder="e|-----0---|&#10;B|---1---1-|&#10;…&#10;&#10;ou HH|x-x-x-x-| pour la batterie"></textarea></label><p class="note">Le texte n’écrit pas le rythme : MusiMix le déduit de l’espacement.</p>
      <div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Ajouter</button></div></form>`, {
      onOpen: (d, close) => d.querySelector('form').addEventListener('submit', (ev) => { ev.preventDefault(); const f = ev.target; close({ t: f.t.value.trim(), a: f.a.value.trim(), x: f.x.value }); }) });
    const r = await done;
    if (r) this.handleFiles([new File([r.x], `${r.a ? r.a + ' - ' : ''}${r.t}.txt`.replace(/[\\/:*?"<>|]/g, ' '), { type: 'text/plain' })]);
  }

  // ─────────────────────────────────────────────────────── lecteur ──

  async openPlayer(tab) {
    this.tab = tab;
    const p = this.p = { layout: 'both', scale: innerWidth < 700 ? 0.8 : 1, ...prefs() };
    this.mix = {};
    this.el.className = 'view tabp';
    this.el.innerHTML = `
      <header class="topbar">
        <button class="icon-btn" data-a="back" aria-label="Retour aux tablatures">${icon('back')}</button>
        <div class="song-title"><b>${esc(tab.title)}</b><span>${esc(tab.artist || tab.fmt || '')}</span></div>
        <div class="spacer"></div>
        <span class="seg tabp-lay">${[['tab', 'Tab'], ['both', 'Les deux'], ['score', 'Portée']].map(([k, l]) => `<button data-lay="${k}" class="${p.layout === k ? 'on' : ''}">${l}</button>`).join('')}</span>
        <span class="stepper tabp-zoom"><button data-a="z-" aria-label="Réduire">−</button><output data-r="zoom"></output><button data-a="z+" aria-label="Agrandir">+</button></span>
        <button class="btn small ghost tabp-tb" data-a="tracks">${icon('mix')} Pistes</button>
        <button class="btn small ghost tabp-ed" data-a="edit">${icon('edit')} <span>Modifier</span></button>
        <button class="icon-btn" data-a="menu" aria-label="Plus d’actions">${icon('more')}</button>
      </header>
      <div class="tabp-main"><div class="tabp-score score-host"><p class="note" data-r="msg">Ouverture de la tablature…</p><div class="tabp-sheet"></div></div>
        <aside class="tabp-rail" aria-label="Pistes"><h3>Pistes</h3><div data-r="tracks"></div></aside></div>
      <footer class="tabp-bar">
        <button class="icon-btn" data-a="start" aria-label="Revenir au début">${icon('prev')}</button>
        <button class="play" data-a="play" aria-label="Lecture" disabled>${icon('play')}</button>
        <div class="tabp-pos"><input type="range" min="0" max="1000" value="0" data-r="pos" aria-label="Position"><span><output data-r="bar">Mesure –</output><output data-r="time"></output></span></div>
        <label class="tabp-speed"><span>Vitesse</span><select class="sel-sm" data-r="speed">${[25, 40, 50, 60, 70, 75, 80, 90, 100, 110, 125, 150].map((v) => `<option value="${v / 100}"${v === 100 ? ' selected' : ''}>${v} %</option>`).join('')}</select></label>
        <button class="icon-btn" data-a="count" aria-pressed="false" aria-label="Décompte avant de jouer" title="Décompte avant de jouer"><b class="tabp-ct">3·2·1</b></button>
        <button class="icon-btn" data-a="metro" aria-pressed="false" aria-label="Métronome" title="Métronome (M)">${icon('metro')}</button>
        <button class="icon-btn" data-a="loop" aria-pressed="false" aria-label="Boucle" title="Boucle : touche la première puis la dernière mesure (L)">${icon('loop')}</button>
      </footer>`;
    this.$ = (k) => this.el.querySelector(`[data-r="${k}"]`);
    this.$('zoom').textContent = `${Math.round(p.scale * 100)} %`;
    this.el.addEventListener('click', (e) => this.onPlayer(e));
    this.el.addEventListener('input', (e) => this.onInput(e));
    this._key = (e) => {
      if (e.target.closest('input, select, textarea') || document.querySelector('dialog[open], .menu') || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase(), a = k === ' ' ? 'play' : k === 'm' ? 'metro' : k === 'l' ? 'loop' : k === 'home' ? 'start' : null;
      if (a) { e.preventDefault(); this.act(a); }
    };
    document.addEventListener('keydown', this._key);
    try {
      const blob = await db.getBlob(tab.blobId);
      if (!blob) throw new Error('le fichier n’est pas encore arrivé sur cet appareil (synchro en cours ?)');
      const AT = await loadAlphaTab(), score = await readTab(new Uint8Array(await blob.arrayBuffer()), tab.name, tab);
      if (this.closed) return;
      this.mountScore(AT, score);
    } catch (err) { if (!this.closed) this.$('msg').textContent = `Tablature impossible à ouvrir : ${explain(err)}`; }
  }

  /** Piste montrée au départ : celle de « Ma partie » si le morceau l'a, sinon la première guitare. */
  firstTrack(score) {
    const kind = (t) => { const s = t.staves[0], g = t.playbackInfo.program; return s?.isPercussion ? 'drums' : g >= 32 && g <= 39 ? 'bass' : g >= 24 && g <= 31 ? 'guitar' : g < 8 ? 'piano' : g >= 52 && g <= 54 ? 'voice' : ''; };
    this.kinds = score.tracks.map(kind);
    const a = this.kinds.indexOf(getPart()), g = this.kinds.indexOf('guitar');
    return a >= 0 ? a : g >= 0 ? g : 0;
  }

  mountScore(AT, score) {
    this.AT = AT; this.score = score; this.cur = this.firstTrack(score);
    const host = this.el.querySelector('.tabp-score');
    const api = this.api = new AT.AlphaTabApi(this.el.querySelector('.tabp-sheet'), {
      core: { fontDirectory: AT_BASE + 'font/', scriptFile: AT_BASE + 'alphaTab.min.js', useWorkers: false },
      display: { staveProfile: AT.StaveProfile[PROFILES[this.profile()]], scale: this.p.scale, layoutMode: AT.LayoutMode.Page, systemsLayoutMode: this.tab.page ? 1 : 0 },
      // c'est MusiMix qui joue (tabs-player.js) ; alphaTab dessine et suit
      player: { playerMode: AT.PlayerMode.EnabledExternalMedia, enableCursor: true, enableAnimatedBeatCursor: true, enableUserInteraction: true, scrollElement: host, scrollMode: AT.ScrollMode.Continuous, scrollOffsetY: -30 },
    });
    const data = scoreEvents(AT, score), pl = this.pl = new TabPlayer(data, score, this.tab.sounds);
    api.error.on((e) => { console.warn('[tablature]', e); if (!this.ready) this.$('msg').textContent = `Tablature impossible à afficher : ${explain(e)}`; });
    api.renderFinished.on(() => { if (this.ready) this.$('msg').hidden = true; });
    api.playerReady.on(() => this.attach());
    api.midiLoaded.on(() => { this.syncBars(); this.onPos(); });
    pl.addEventListener('state', () => {
      const on = pl.playing, b = this.el.querySelector('[data-a="play"]');
      b.innerHTML = icon(on ? 'pause' : 'play'); b.setAttribute('aria-label', on ? 'Pause' : 'Lecture');
    });
    pl.addEventListener('pos', () => this.onPos());
    pl.load((n, N) => { if (!this.closed && !this.ready) { this.$('msg').hidden = false; this.$('msg').textContent = `Chargement des sons : ${n} sur ${N}`; } })
      .then(() => { if (this.closed) return; this.ready = true; this.$('msg').hidden = true; this.el.querySelector('[data-a="play"]').disabled = false; })
      .catch((err) => { if (!this.closed) { this.$('msg').hidden = false; this.$('msg').textContent = explain(err); } });
    // boucle : deux touchers (première puis dernière mesure) ; glisser ferait défiler la page sur une tablette
    host.addEventListener('pointerdown', () => { this._ptr = performance.now(); }, { capture: true, passive: true });
    api.beatMouseDown.on((bt) => { if (this.pick) setTimeout(() => this.pickBar(bt)); });
    api.renderScore(score, [this.cur]);
    this.renderTracks();
  }

  /** Une batterie n'a pas de tablature : toujours en portée. */
  profile() { return this.kinds[this.cur] === 'drums' || !this.score.tracks[this.cur].staves.some((s) => s.isStringed) ? 'score' : this.p.layout; }

  /** alphaTab suit notre horloge ; un toucher sur une note fait sauter la lecture. */
  attach() {
    const out = this.api.player?.output, pl = this.pl;
    if (!out) return;
    out.handler = {
      get backingTrackDuration() { return pl.end * 1000; }, get playbackRate() { return 1; }, set playbackRate(v) { /* */ }, get masterVolume() { return 1; }, set masterVolume(v) { /* */ },
      seekTo: (ms) => { if (performance.now() - (this._ptr || 0) < 800 && !this.pick) pl.seek(ms / 1000); }, play: () => {}, pause: () => {},
    };
    this.atOut = out; this.syncBars(); this.onPos();
  }

  /** Chaque mesure jouée (reprises comprises) posée sur son temps exact. */
  syncBars() {
    const AT = this.AT, M = AT.model, seen = new Map();
    for (const mb of this.score.masterBars) mb.syncPoints = undefined;
    for (const b of this.pl.data.bars) {
      const a = new M.Automation(), d = new M.SyncPointData(), occ = seen.get(b.index) || 0;
      seen.set(b.index, occ + 1);
      a.type = M.AutomationType.SyncPoint; a.ratioPosition = 0; d.barOccurence = occ; d.millisecondOffset = b.t * 1000; a.syncPointValue = d; b.mb.addSyncPoint(a);
    }
    try { this.api.updateSyncPoints(); } catch (e) { console.warn('[tablature] suivi', e); }
  }

  onPos() {
    const pl = this.pl, t = pl.position, now = performance.now();
    try { this.atOut?.updatePosition(t * 1000); } catch { /* */ }
    if (now - (this._pt || 0) < 80 && pl.playing) return;
    this._pt = now;
    if (!this._drag) this.$('pos').value = Math.round((1000 * t) / pl.end);
    this.$('time').textContent = `${fmtTime(t / pl.speed)} / ${fmtTime(pl.end / pl.speed)}`;
    const B = pl.data.bars; let b = B[0];
    for (const x of B) { if (x.t > t + 0.01) break; b = x; }
    if (b) this.$('bar').textContent = `Mesure ${b.index + 1} / ${this.score.masterBars.length}`;
  }

  // ── pistes
  renderTracks() {
    const T = this.score.tracks, M = (i) => (this.mix[i] ||= { v: 1, m: this.pl.mix[i].m, s: this.pl.mix[i].s });
    this.$('tracks').innerHTML = T.map((t, i) => { const m = M(i); return `<div class="tabp-tr${i === this.cur ? ' on' : ''}" data-i="${i}">
        <button type="button" class="tabp-show" data-t="show" aria-pressed="${i === this.cur}"><b>${esc(t.name?.trim() || `Piste ${i + 1}`)}</b><small>${i === this.cur ? 'affichée' : 'afficher'}</small></button>
        <button type="button" class="tabp-ms${m.m ? ' on' : ''}" data-t="m" aria-pressed="${m.m}" aria-label="Couper" title="Couper">M</button><button type="button" class="tabp-ms${m.s ? ' on' : ''}" data-t="s" aria-pressed="${m.s}" aria-label="Seul" title="Seul">S</button>
        ${this.soundSelect(i, t)}<div class="tabp-satbox">${satSlider(this.soundId(i), 'data-t="sat"')}</div>
        <input type="range" min="0" max="1.5" step="0.05" value="${m.v}" data-t="v" aria-label="Volume de ${esc(t.name || `la piste ${i + 1}`)}"></div>`; }).join('');
  }

  /** Choix du son d'une piste : celui du fichier, ou n'importe quel son de la banque. */
  soundSelect(i, t) {
    const groups = soundChoices(this.pl.mix[i].drum), all = groups.flatMap((g) => g.items), cur = this.tab.sounds?.[i]?.split('@')[0], own = all.find((x) => x.id === this.pl.fileSound(i));
    const opt = (x) => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.name)}</option>`;
    return `<select class="sel-sm tabp-snd" data-t="snd" aria-label="Son de ${esc(t.name?.trim() || `la piste ${i + 1}`)}"><option value="">D’origine : ${esc(own?.name || 'son du fichier')}</option>${groups.map((g) => `<optgroup label="${esc(g.group)}">${g.items.map(opt).join('')}</optgroup>`).join('')}</select>`;
  }

  /** Son joué par la piste, réglage compris. */
  soundId(i) { return this.pl.mix[i].pick || this.pl.fileSound(i); }

  async setSound(i, id, sel, sat = false) {
    const before = this.pl.mix[i].pick || '', slow = setTimeout(() => toast('Chargement du son…', 10000), 400);
    try {
      if (!(await this.pl.setSound(i, id || null)) || this.closed) return;
      clearTimeout(slow); if (!sat) { toast(`Son changé : ${sel.selectedOptions[0].textContent}`, 1800); sel.closest('[data-i]').querySelector('.tabp-satbox').innerHTML = satSlider(this.soundId(i), 'data-t="sat"'); }
      // gardé avec la tablature, donc aussi sur les autres appareils
      const tab = (await getTab(this.tab.id)) || this.tab, s = { ...tab.sounds };
      if (id) s[i] = id; else delete s[i];
      tab.sounds = s; this.tab = tab; await putTab(tab);
    } catch (err) { if (!this.closed) { if (sat) this.renderTracks(); else sel.value = before.split('@')[0]; toast(explain(err), 5000); } } finally { clearTimeout(slow); }
  }

  show(i) {
    if (i === this.cur) return;
    this.cur = i; this.renderTracks(); this.applyDisplay(false);
    this.api.renderTracks([this.score.tracks[i]]);
    this.el.classList.remove('rail-on');
  }

  applyDisplay(render = true) {
    const s = this.api.settings.display;
    s.staveProfile = this.AT.StaveProfile[PROFILES[this.profile()]]; s.scale = this.p.scale;
    this.api.updateSettings();
    if (render) this.api.render();
  }

  // ── commandes
  onPlayer(e) {
    const t = e.target.closest('[data-t]');
    if (t && t.tagName === 'BUTTON') {
      const i = +t.closest('[data-i]').dataset.i, m = this.mix[i];
      if (t.dataset.t === 'show') { this.show(i); return; }
      if (t.dataset.t === 'm') { m.m = !m.m; this.pl.setTrack(i, { m: m.m }); }
      if (t.dataset.t === 's') { m.s = !m.s; this.pl.setTrack(i, { s: m.s }); }
      this.renderTracks(); return;
    }
    const l = e.target.closest('[data-lay]');
    if (l) {
      this.p.layout = l.dataset.lay; setPref({ layout: this.p.layout });
      this.el.querySelectorAll('[data-lay]').forEach((b) => b.classList.toggle('on', b === l));
      if (this.api) { if (this.profile() !== this.p.layout) toast('Cette piste n’a pas de tablature : elle reste en portée'); else this.applyDisplay(); }
      return;
    }
    const b = e.target.closest('[data-a]');
    if (b) this.act(b.dataset.a, b);
    else if (this.el.classList.contains('rail-on') && !e.target.closest('.tabp-rail')) this.el.classList.remove('rail-on');
  }

  onInput(e) {
    const x = e.target;
    if (x.dataset.t === 'v') { const i = +x.closest('[data-i]').dataset.i; this.mix[i].v = +x.value; this.pl.setTrack(i, { v: +x.value }); }
    if (x.dataset.t === 'sat') {
      const i = +x.closest('[data-i]').dataset.i, s = satOf(this.soundId(i)); if (!s) return;
      x.closest('label').querySelector('output').textContent = x.value;
      clearTimeout(this._sat); this._sat = setTimeout(() => { if (this.closed) return; const id = withSat(s.base, x.value); this.setSound(i, id === this.pl.fileSound(i) ? '' : id, x, true); }, 150);
      return;
    }
    if (x.dataset.t === 'snd') this.setSound(+x.closest('[data-i]').dataset.i, x.value, x);
    if (x.dataset.r === 'speed' && this.pl) this.pl.setSpeed(+x.value);
    if (x.dataset.r === 'pos' && this.pl) { this._drag = true; clearTimeout(this._dt); this._dt = setTimeout(() => { this._drag = false; this.pl?.seek((+x.value / 1000) * this.pl.end); }, 120); }
  }

  pickBar(beat) {
    const i = beat.voice.bar.index;
    if (this.pick === 1) { this.from = { i, beat }; this.pick = 2; toast(`Boucle : de la mesure ${i + 1} à… touche la dernière mesure`, 8000); return; }
    let a = this.from, z = { i, beat };
    if (z.i < a.i) [a, z] = [z, a];
    // reprises : le premier passage de la mesure de départ, puis la première fin qui suit
    const M = this.pl.data.bars, k = M.findIndex((m) => m.index === a.i), e = M.findIndex((m, j) => j >= k && m.index === z.i);
    if (k < 0 || e < 0) return;
    const first = (b) => b.voice.beats[0], last = (b) => b.voice.beats[b.voice.beats.length - 1];
    this.pick = 0; this.range = true;
    this.pl.setRange({ a: M[k].t, b: M[e].e });
    this.api.highlightPlaybackRange(first(a.beat), last(z.beat));
    toast(a.i === z.i ? `Mesure ${a.i + 1} en boucle` : `Mesures ${a.i + 1} à ${z.i + 1} en boucle`);
  }

  setLoop(on) { this.pl.loop = on; this.press('loop', on); }
  press(a, on) { const b = this.el.querySelector(`[data-a="${a}"]`); b.classList.toggle('changed', on); b.setAttribute('aria-pressed', on); }

  act(a, b) {
    if (a === 'back') { this.app.go('#/tabs'); return; }
    if (a === 'edit') { this.edit(this.tab); return; }
    if (a === 'menu') { openMenu(b, [this.api && { icon: 'pdf', label: 'Imprimer ou enregistrer en PDF', action: () => this.api.print() }, ...this.actions(this.tab, async () => { const s = this.el.querySelector('.song-title'); s.innerHTML = `<b>${esc(this.tab.title)}</b><span>${esc(this.tab.artist || '')}</span>`; })]); return; }
    if (!this.api) return;
    if (a === 'play' && this.ready) this.pl.toggle();
    if (a === 'start') { this.pl.pause(); this.pl.seek(this.pl.startAt()); this.el.querySelector('.tabp-score').scrollTo({ top: 0 }); }
    if (a === 'metro') { const on = this.pl.metro = !this.pl.metro; this.press('metro', on); }
    if (a === 'count') { const on = this.pl.count = !this.pl.count; this.press('count', on); }
    if (a === 'loop') {
      const on = !this.pl.loop; this.setLoop(on);
      this.pick = on ? 1 : 0;
      if (!on && this.range) { this.range = false; this.pl.setRange(null); this.api.clearPlaybackRangeHighlight(); }
      toast(on ? 'Boucle : touche la première mesure du passage (sinon tout le morceau se répète)' : 'Boucle coupée', on ? 8000 : 2000);
    }
    if (a === 'tracks') this.el.classList.toggle('rail-on');
    if (a === 'z-' || a === 'z+') { this.p.scale = Math.max(0.5, Math.min(2, Math.round((this.p.scale + (a === 'z+' ? 0.1 : -0.1)) * 10) / 10)); setPref({ scale: this.p.scale }); this.$('zoom').textContent = `${Math.round(this.p.scale * 100)} %`; this.applyDisplay(); }
  }
}
