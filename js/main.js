// MusiMix — application : navigation, import, Studio, réglages.

import { db, persistStorage, storageEstimate } from './db.js';
import { Engine } from './engine.js';
import { APP_VERSION, showVersionInTitle } from './version.js';
import { Studio , studioInstallable, STUDIO_LATEST, newer } from './studio.js';
import { Sync, DEFAULT_CLIENT_ID } from './sync.js';
import { QUALITIES, modelInfo, isMobileDevice, isPhone } from './separate.js';
import { prepareSong } from './prepare.js';
import { SharedView } from './views/shared.js';
import { esc, icon, toast, dialog, pickFiles, confirmBox } from './ui.js';
import { setPreferredMic, explain } from './audio-core.js';

const APK_URL = 'https://github.com/musimix-app/musimix-app.github.io/releases/download/android/MusiMix.apk';
import { importFiles, importPack, importSingleAudio, guessTitleArtist, newSong, STEM_KINDS, applyLRC, sepInfo, SEP_NAMES, isVideoFile, videoToAudio } from './songs.js';
import { parseSheet, docFromSongJson, fillLineEnds, looksLikeLRC } from './sheet.js';
import { LibraryView, SetlistsView, askName } from './views/library.js';
import { ComposeView } from './views/compose.js';
import { HomeView } from './views/home.js';
import { PlayerView } from './views/player.js';
import { EditorView } from './views/editor.js';
import { printDialog } from './print.js';
import { isAsciiTab } from './asciitab.js';
import { SCORE_EXT } from './score.js';
import { zoomDialog } from './zoom.js';
import { keepScreenOn } from './wakelock.js';
import { Live, fmtCode, cleanCode, followUrl } from './live.js';
keepScreenOn();

class App extends EventTarget {
  constructor() {
    super();
    this.root = document.getElementById('app');
    this.engine = new Engine();
    this.studio = new Studio();
    this.sync = new Sync(this);
    this.live = new Live(this);
    this.view = null;
    this.jobs = new Map();
    this._prefs = null;
  }

  async start() {
    await this.applyTheme();
    const p0 = await this.prefs();
    this.engine.userLatency = (p0.latency || 0) / 1000;
    setPreferredMic(p0.micId || null); // le micro choisi vaut pour tous les outils
    // lien d'invitation : on retient la liste d'accès de l'administrateur
    const inv = location.hash.match(/^#\/invite\/([\w-]+)(?:\/([0-9a-f]{32}))?/);
    const A = await import('./access.js');
    if (inv) { A.rememberInvite(inv[1], inv[2] || null); history.replaceState(null, '', location.pathname + '#/'); }
    // page « Installer MusiMix » : ouverte à tous, avant toute connexion
    if (/^#\/installer/.test(location.hash)) { const m = await import('./install.js'); const v = m.installView(); this.mount(v); v.querySelector('[data-g="open"]').addEventListener('click', (e) => { e.preventDefault(); location.replace(location.pathname + '#/'); location.reload(); }); return; }
    if (await this.sync.boot()) return;  // part chez Google renouveler la connexion, revient aussitôt
    // accès : toi (administrateur) ou un invité de ta liste ; « suivre en direct » reste ouvert à tous
    if (!/^#\/suivre\//.test(location.hash)) {
      const acc = await A.resolve(this);
      if (!acc.ok) { this.gate(acc); return; }
      this.role = acc.role;
      document.documentElement.dataset.role = acc.role;
      if (acc.role === 'admin') this.sync.addEventListener('messages', async () => {
        const A2 = await import('./access.js');
        const n = ((await A2.guestsDoc()).messages || []).filter((m) => m.unread).length;
        if (n && n !== this._msgN) toast(`${n} message${n > 1 ? 's' : ''} d’invité${n > 1 ? 's' : ''} : Aide → Messages`, 6000);
        this._msgN = n; this.msgBadge(n);
      });
      if (acc.role === 'admin') this.listenReports();
      import('./views/shared.js').then((m) => m.checkShares({ force: true })).then((k) => { if (k) this.sync.dispatchEvent(new Event('pulled')); }).catch(() => {});
      this.startChat();
    }
    await this.studio.init();
    persistStorage();
    window.addEventListener('hashchange', () => this.route());
    this.setupDrop();
    this.route();
    this.resumeJobs();
    // doublons laissés par l'ancienne reprise des séparations du Studio : rattachés à leur morceau (une fois)
    db.get('fix-studio-dups', 0).then(async (done) => {
      if (done) return;
      const n = await (await import('./separate.js')).repairStudioDuplicates();
      await db.set('fix-studio-dups', 1);
      if (n) { toast(`${n} séparation${n > 1 ? 's' : ''} du Studio rattachée${n > 1 ? 's' : ''} à ${n > 1 ? 'leurs morceaux' : 'son morceau'}`, 6000); if (this.view instanceof LibraryView) this.route(); }
    }).catch((e) => console.warn('[réparation studio]', e));
    try {
      const rt = JSON.parse(sessionStorage.getItem('mm-retry') || 'null');
      sessionStorage.removeItem('mm-retry');
      if (rt?.id) db.getSong(rt.id).then((song) => song && this.runSeparation(song, rt.opts));
    } catch { /* */ }
    this.registerSW();
    this.live.addEventListener('change', () => this.livePill());
    this.live.boot();
    // prises copiées dans le dossier « Mes enregistrements » de l'ordinateur (comme ApiKiné)
    this.sync.addEventListener('pulled', () => this.autoExportTakes());
    setTimeout(() => this.autoExportTakes(), 4000);
    // l'appli peut recevoir des fichiers partagés (PWA installée, Android)
    if ('launchQueue' in window) window.launchQueue.setConsumer(async (p) => { if (p.files?.length) this.handleFiles(await Promise.all(p.files.map((h) => h.getFile()))); });
  }

  // ─────────────────────────────────────────────────────── en direct ──

  /** Petit bandeau en bas à gauche : ce que fait le lien en direct (touche pour ouvrir la fenêtre). */
  livePill() {
    const L = this.live;
    let el = document.getElementById('live-pill');
    // seulement sur l'appareil qui suit (son coupé / remis) ; la tablette qui diffuse n'en a pas besoin
    if (L.role !== 'follow') { el?.remove(); return; }
    if (!el) {
      el = document.createElement('button');
      el.id = 'live-pill';
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-snd]')) { L.setSound(!L.sound); return; }
        this.liveDialog();
      });
      document.body.appendChild(el);
    }
    const n = L.followers.length, on = L.role === 'host' ? n > 0 : L.dc?.readyState === 'open';
    el.className = on ? 'on' : '';
    el.innerHTML = L.role === 'host'
      ? `${icon('wifi')}<span>${n ? `En direct · ${n} appareil${n > 1 ? 's' : ''}` : 'Diffusion prête'}</span>`
      : `${icon('wifi')}<span>${on ? `Suit ${esc(L.hostName || 'l’appareil')}` : 'Recherche…'}</span>${on ? `<i data-snd title="${L.sound ? 'Couper le son ici' : 'Mettre le son ici'}">${L.sound ? '🔊' : '🔇'}</i>` : ''}`;
  }

  async liveDialog() {
    const L = this.live, p = await this.prefs();
    const code = await L.code();
    const { qrSvg } = await import('./vendor/qrcode/qr.js');
    const { el, close } = dialog(`<div class="dlg live-dlg">
      <h2>${icon('wifi')} En direct</h2>
      <p class="note">Un appareil <b>diffuse</b> (la tablette branchée), un autre le <b>suit</b> (ton téléphone) : même morceau, même endroit. Lecture, pause et déplacements faits sur le téléphone pilotent la tablette. Les deux appareils doivent être sur le <b>même Wi-Fi</b>, et le morceau sur les deux (synchro Google Drive).</p>
      <div class="live-cols">
        <section class="live-col" data-r="host">
          <h3>Diffuser cet appareil <small>(${esc(L.name)})</small></h3>
          <div data-r="hostbody"></div>
        </section>
        <section class="live-col" data-r="follow">
          <h3>Suivre un autre appareil</h3>
          <div data-r="followbody"></div>
        </section>
      </div>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`, { cls: 'live-modal' });
    // sur un téléphone, « Suivre » d'abord
    if (L.name === 'Téléphone') el.querySelector('.live-cols').classList.add('phone-first');
    const paint = () => {
      const hb = el.querySelector('[data-r="hostbody"]'), fb = el.querySelector('[data-r="followbody"]');
      if (!hb) return;
      // une seule colonne utile quand un rôle est en cours
      el.querySelector('[data-r="host"]').hidden = L.role === 'follow';
      el.querySelector('[data-r="follow"]').hidden = L.role === 'host';
      el.querySelector('.live-cols').classList.toggle('one', !!L.role);
      if (L.role === 'host') {
        const fl = L.followers;
        hb.innerHTML = `<div class="live-qr">${qrSvg(followUrl(code), { size: 180 })}</div>
          <p class="live-code">${fmtCode(code)}</p>
          <p class="note">Sur le téléphone : scanne ce code avec l’appareil photo, ou ouvre MusiMix → En direct → tape ce code. Il est gardé : la prochaine fois, le téléphone se reconnecte d’un geste.</p>
          <p class="live-st">${fl.length ? `✅ ${fl.map((f) => esc(f.name)).join(', ')} suit cet appareil` : esc(L.status || 'En attente d’un appareil…')}</p>
          <div class="row"><button class="btn ghost small" data-l="newcode">Nouveau code</button><button class="btn small" data-l="stop">Arrêter la diffusion</button></div>`;
      } else {
        hb.innerHTML = `<p class="note">À faire sur la tablette ou le PC qui joue.</p><button class="btn primary" data-l="host">${icon('wifi')} Diffuser</button>`;
      }
      if (L.role === 'follow') {
        const on = L.dc?.readyState === 'open';
        fb.innerHTML = `<p class="live-st">${on ? `✅ Suit <b>${esc(L.hostName || 'l’appareil')}</b>${L.last?.title ? ` · ${esc(L.last.title)}` : ''}` : esc(L.status || 'Recherche…')}</p>
          ${L.status && on ? `<p class="note">${esc(L.status)}</p>` : ''}
          <label class="opt-row"><span>Son sur cet appareil<br><small class="note">coupé par défaut : la tablette joue déjà</small></span><label class="switch"><input type="checkbox" data-l="sound" ${L.sound ? 'checked' : ''}><i></i></label></label>
          <div class="row"><button class="btn small" data-l="unfollow">Arrêter de suivre</button></div>`;
      } else {
        const last = p.liveFollow;
        fb.innerHTML = `${last && last !== code ? `<button class="btn primary" data-l="again">${icon('wifi')} Suivre ${fmtCode(last)}</button><p class="note">ou un autre code :</p>` : ''}
          <div class="live-in"><input data-l="code" placeholder="Code (ex. K7QM-4P2X)" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="12"><button class="btn ${last && last !== code ? '' : 'primary'}" data-l="go">Suivre</button></div>`;
      }
    };
    paint();
    const onChange = () => paint();
    L.addEventListener('change', onChange);
    const mo = new MutationObserver(() => { if (!el.isConnected) { L.removeEventListener('change', onChange); mo.disconnect(); } });
    mo.observe(document.body, { childList: true, subtree: true });
    el.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-l]')?.dataset.l;
      if (a === 'host') await L.host();
      else if (a === 'stop') L.stop();
      else if (a === 'newcode') { if (await confirmBox('Nouveau code ?', 'Les téléphones déjà appairés devront scanner le nouveau code.', { ok: 'Changer' })) { await L.newCode(); close(); this.liveDialog(); } }
      else if (a === 'unfollow') L.stop();
      else if (a === 'again') L.follow(p.liveFollow).catch((err) => toast(explain(err)));
      else if (a === 'go') {
        const v = cleanCode(el.querySelector('[data-l="code"]').value);
        if (v === code) { toast('C’est le code de cet appareil : tape celui de l’autre'); return; }
        L.follow(v).catch((err) => toast(explain(err)));
      }
    });
    el.addEventListener('change', (e) => { if (e.target.dataset.l === 'sound') L.setSound(e.target.checked); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.l === 'code') el.querySelector('[data-l="go"]').click(); });
  }

  // ─────────────────────────────────────────────────────── réglages ──

  async prefs() {
    if (!this._prefs) this._prefs = await db.get('prefs', {});
    return this._prefs;
  }

  async setPref(k, v) {
    const p = await this.prefs();
    p[k] = v;
    await db.set('prefs', p);
  }

  async applyTheme(theme) {
    theme = theme ?? (await this.prefs()).theme ?? 'auto';
    try { localStorage.setItem('musimix-theme', JSON.stringify(theme)); } catch { /* */ }
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset.theme = theme;
    const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#14161b' : '#f9f3ed');
  }

  // ─────────────────────────────────────────────────────── messages ──

  /** Messagerie : démarrée en fond (pastille des non-lus, petite alerte quand un message arrive). */
  async startChat() {
    const { ChatHub } = await import('./chat.js');
    this.chat = new ChatHub(this);
    let last = -1;
    const known = new Set();
    this.chat.addEventListener('change', () => {
      const n = this.chat.unreadTotal();
      document.querySelectorAll('[data-r="chat-badge"]').forEach((b) => { b.textContent = n > 99 ? '99+' : n; b.hidden = !n; });
      // nouveau message reçu, hors de sa discussion : petite alerte
      const fresh = [...this.chat.msgs.values()].filter((m) => m.from !== this.chat.me && !known.has(m.id));
      for (const m of this.chat.msgs.values()) known.add(m.id);
      if (last >= 0 && fresh.length) {
        const m = fresh.sort((a, b) => b.at - a.at)[0];
        const here = this.view?.conv === m.conv && document.visibilityState === 'visible';
        if (!here && m.at > (this.chat.seen[m.conv] || 0)) {
          const who = this.chat.name(m.from), where = m.conv.startsWith('g:') ? ` (${this.chat.convName(m.conv)})` : '';
          const txt = m.text ? m.text.slice(0, 80) : '📎 Pièce jointe';
          if (document.visibilityState === 'visible') this.chatToast(`${who}${where}`, txt, m.conv);
          else if (window.Notification?.permission === 'granted') { try { const nt = new Notification(`${who}${where}`, { body: txt, tag: m.conv, icon: 'assets/icons/app-192.png' }); nt.onclick = () => { window.focus(); this.go('#/messages/' + encodeURIComponent(m.conv)); }; } catch { /* */ } }
        }
      }
      last = n;
    });
    setTimeout(() => this.chat.start().catch((e) => console.warn('[messages]', e)), 1500);
  }

  chatToast(title, text, conv) {
    document.querySelector('.chat-toast')?.remove();
    const t = document.createElement('button');
    t.className = 'chat-toast';
    t.innerHTML = `<span>💬</span><span><b>${esc(title)}</b><small>${esc(text)}</small></span>`;
    t.onclick = () => { t.remove(); this.go('#/messages/' + encodeURIComponent(conv)); };
    document.body.appendChild(t);
    setTimeout(() => t.classList.add('out'), 5200);
    setTimeout(() => t.remove(), 5800);
  }

  // ─────────────────────────────────────────────────────── navigation ──

  go(hash) { if (location.hash === hash) this.route(); else location.hash = hash; }

  mount(el) { this.root.innerHTML = ''; this.root.appendChild(el); window.scrollTo(0, 0); }

  async route() {
    const h = location.hash.replace(/^#\/?/, '').split('?')[0];
    const [name, id, extra] = h.split('/');
    if (this.view instanceof EditorView && this.view.dirty) {
      if (!(await this.view.leave())) { history.replaceState(null, '', this._lastHash); return; }
    }
    this._lastHash = location.hash || '#/';
    this.view?.close?.();
    this.view = null;
    document.title = 'MusiMix';
    if (name === 'play' && id) {
      const song = await db.getSong(id);
      if (!song) { this.go('#/biblio'); return; }
      const params = new URLSearchParams(location.hash.split('?')[1] || '');
      let ctx = {};
      if (params.get('set')) {
        const sl = (await db.allSetlists()).find((x) => x.id === params.get('set'));
        if (sl) ctx = { setlist: sl, index: +params.get('i') || 0, concert: params.get('concert') === '1', auto: params.get('auto') === '1' };
      }
      this.view = new PlayerView(this);
      document.title = `${song.title} · MusiMix`;
      await this.view.open(song, ctx);
      if (params.get('prep')) { history.replaceState(history.state, '', location.hash.replace(/[?&]prep=1/, '')); this.view.prepDialog(); }
    } else if (name === 'edit' && id) {
      const song = await db.getSong(id);
      if (!song) { this.go('#/biblio'); return; }
      if (song.sharedFrom) { // morceau reçu : on modifie sa propre version
        const c = await this.guardReceived(song);
        this.go(c ? `#/edit/${c.id}${extra ? '/' + extra : ''}` : `#/play/${id}`);
        return;
      }
      this.view = new EditorView(this);
      await this.view.open(song, extra || 'text');
    } else if (name === 'looper') {
      const { LooperView } = await import('./views/looper.js');
      this.view = new LooperView(this);
      document.title = 'Looper · MusiMix';
      await this.view.open();
    } else if (name === 'harpe') { // ouvert à tous depuis le 07/12/2026
      const { OmniView } = await import('./omni/view.js');
      this.view = new OmniView(this);
      document.title = 'Omnichord · MusiMix';
      await this.view.open();
    } else if (name === 'tabs' && extra === 'edit') {
      const { TabEditView } = await import('./views/tab-edit.js');
      this.view = new TabEditView(this);
      document.title = 'Modifier une tablature · MusiMix';
      await this.view.open(id);
    } else if (name === 'tabs') {
      const { TabsView } = await import('./views/tabs.js');
      this.view = new TabsView(this);
      document.title = 'Tablatures · MusiMix';
      await this.view.open(id);
    } else if (name === 'compo') {
      this.view = new ComposeView(this);
      document.title = 'Composer · MusiMix';
      await this.view.open(id);
    } else if (name === 'setlists') {
      this.view = new SetlistsView(this);
      await this.view.open(id);
    } else if (name === 'messages') {
      if (!this.chat) await this.startChat();
      const { ChatView } = await import('./views/chat.js');
      this.view = new ChatView(this);
      document.title = 'Messages · MusiMix';
      await this.view.open(id ? decodeURIComponent(id) : null);
      if (window.Notification?.permission === 'default' && !this._askedNotif) { this._askedNotif = true; setTimeout(() => Notification.requestPermission().catch(() => {}), 4000); }
    } else if (name === 'partage' && id) {
      this.view = new SharedView(this);
      document.title = 'Morceaux partagés · MusiMix';
      await this.view.open(id);
    } else if (name === 'suivre' && id) {
      // lien du code QR : ce téléphone suit l'appareil qui diffuse
      history.replaceState(null, '', '#/');
      this.live.follow(id).catch((e) => toast(explain(e)));
      this.go('#/');
      this.liveDialog();
      return;
    } else if (name === 'settings') {
      this.view = { close: () => this.settingsEl?.remove() };
      await this.renderSettings();
    } else if (name === 'aide') {
      const { helpPage } = await import('./help.js');
      const el = helpPage();
      this.view = { close: () => el.remove() };
      document.title = 'Aide · MusiMix';
      if (this.isAdmin) { el.querySelector('[data-r="contact-l"]').textContent = 'Messages des invités'; el.querySelector('.help-contact p').textContent = 'Les messages que tes invités t’envoient depuis cette page.'; this.msgBadge(this._msgN || 0); setTimeout(() => this.msgBadge(this._msgN || 0)); }
      el.addEventListener('click', (e) => {
        const a = e.target.closest('[data-act]')?.dataset.act;
        if (a === 'back') history.length > 1 ? history.back() : this.go('#/biblio');
        if (a === 'contact') this.contactDialog();
        if (a === 'tour') { try { localStorage.removeItem('mmx-tour'); } catch { /* */ } toast('La visite se lancera à la prochaine ouverture de la préparation'); }
      });
      this.mount(el);
    } else if (name === 'journal' && this.isAdmin) {
      const { JournalView } = await import('./views/journal.js');
      this.view = new JournalView(this);
      document.title = 'Journal de pratique · MusiMix';
      await this.view.open();
    } else if (name === 'biblio') {
      this.view = new LibraryView(this);
      document.title = 'Bibliothèque · MusiMix';
      await this.view.open();
    } else {
      this.view = new HomeView(this);
      await this.view.open();
    }
  }

  playFromSetlist(sl, i, { concert = false, auto = false } = {}) {
    if (i < 0 || i >= sl.songs.length) return;
    // en concert, on reste en concert d'un morceau à l'autre (y compris avec la pédale)
    if (!concert && this.view?.concert && this.view.ctx?.setlist?.id === sl.id) { concert = true; auto = true; }
    this.go(`#/play/${sl.songs[i]}?set=${sl.id}&i=${i}${concert ? '&concert=1' : ''}${auto ? '&auto=1' : ''}`);
  }

  // ─────────────────────────────────────────────────────── import ──

  setupDrop() {
    let depth = 0;
    window.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { depth++; document.body.classList.add('dropping'); } });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dropping'); });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      document.body.classList.remove('dropping');
      const files = await filesFromDrop(e.dataTransfer);
      // écran Tablatures : les fichiers y restent, ils ne vont pas dans la bibliothèque audio
      if (files.length) (/^#\/tabs/.test(location.hash) && this.view?.handleFiles ? this.view : this).handleFiles(files);
    });
  }

  async importDialog() {
    const files = await pickFiles({ accept: 'audio/*,video/*,.mp3,.wav,.flac,.m4a,.ogg,.opus,.mp4,.mov,.mkv,.webm,.m4v,.avi,.zip,.cho,.chopro,.txt,.lrc,.json,.mid,.midi,.kar', multiple: true });
    if (files.length) this.handleFiles(files);
  }

  /** Fenêtre d'attente pendant un import long (la page ne paraît plus figée). on : true / false / null = mise à jour */
  busy(on, msg, frac) {
    let el = document.getElementById('busy');
    if (on === false) { el?.remove(); return; }
    if (!el) {
      if (on !== true) return;
      el = document.createElement('div');
      el.id = 'busy';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:color-mix(in srgb,var(--bg,#f7f3ee) 82%,transparent);backdrop-filter:blur(2px)';
      el.innerHTML = '<div style="width:min(420px,86vw);padding:22px 24px;border-radius:18px;background:var(--surface,#fff);box-shadow:0 10px 40px rgba(0,0,0,.18);font:600 15px/1.4 var(--font-ui,system-ui)"><div data-m></div><div style="margin-top:14px;height:6px;border-radius:6px;background:rgba(0,0,0,.08);overflow:hidden"><i data-b style="display:block;height:100%;width:3%;background:var(--chord,#e8902a);transition:width .3s"></i></div><p style="margin:10px 0 0;font-weight:500;font-size:13px;opacity:.7">Laisse MusiMix ouvert, ça peut prendre une à deux minutes.</p></div>';
      document.body.appendChild(el);
    }
    if (msg) el.querySelector('[data-m]').textContent = msg;
    if (frac != null) el.querySelector('[data-b]').style.width = Math.max(3, Math.min(100, frac * 100)) + '%';
  }

  /** Un MIDI déposé dans la bibliothèque : le jouer au piano (immédiat) ou en faire un morceau (son calculé, long). */
  async midiChoice(midis) {
    const one = midis.length === 1;
    const { done } = dialog(`<div class="dlg"><h2>${one ? `« ${esc(midis[0].name)} »` : `${midis.length} fichiers MIDI`}</h2>
      <p>Pour jouer au piano avec les notes qui tombent, mets ${one ? 'ce MIDI' : 'ces MIDI'} dans <b>Mes morceaux</b> du Piano : ça s’ouvre tout de suite.</p>
      <p class="note">« Bibliothèque » en fait un morceau MusiMix (paroles, accords, mixage) : le son est calculé avec les vrais instruments, compte une à deux minutes pour un long morceau.</p>
      <div class="actions"><button class="btn ghost" data-close="lib">Bibliothèque</button><button class="btn primary" data-close="piano">${icon('piano')} Jouer au piano</button></div></div>`);
    return done;
  }

  async handleFiles(files) {
    const dossier = this.view instanceof LibraryView ? this.view.folder : null; // ajouté depuis un dossier : y reste
    const ranger = async (L) => { if (!dossier || !L.length) return; const { Folders } = await import('./lib-folders.js'), F = await Folders.load(); if (F.get(dossier)) { F.put(L.map((x) => x.id), dossier); await F.save(); } };
    files = [...files];
    // une vidéo : on en extrait le son, qui se prépare ensuite comme n'importe quel morceau (séparation, accords, paroles)
    const vids = files.filter((f) => isVideoFile(f) && !/^audio\//.test(f.type || ''));
    if (vids.length) {
      const out = [];
      try {
        for (let i = 0; i < vids.length; i++) {
          this.busy(true, `Extraction du son de la vidéo${vids.length > 1 ? ` (${i + 1}/${vids.length})` : ''} : ${vids[i].name}`, (i + 0.3) / vids.length);
          out.push(await videoToAudio(vids[i]));
        }
      } catch (e) { console.error(e); this.busy(false); toast(explain(e), 7000); return; }
      this.busy(false);
      files = files.map((f) => (vids.includes(f) ? out[vids.indexOf(f)] : f));
    }
    const isMid = (f) => /\.(mid|midi|kar|rmi)$/i.test(f.name);
    const midis = files.filter(isMid);
    if (midis.length) {
      const choice = await this.midiChoice(midis);
      if (!choice) { files = files.filter((f) => !isMid(f)); if (!files.length) return; }
      else if (choice === 'piano') {
        try {
          const [{ addFiles }, { loadFiles }] = await Promise.all([import('./keys/mylib.js'), import('./keys/model.js')]);
          const syn = files.filter((f) => /\.synthesia$/i.test(f.name));
          const added = await addFiles([...midis, ...syn], async (group) => {
            const song = await loadFiles(group);
            const n = song.tracks.reduce((a, t) => a + t.notes.length, 0);
            if (!n) throw new Error(`Pas de notes dans « ${group[0].name} »`);
            return { title: song.synthesia?.title || '', composer: song.artist || '', notes: n, duration: song.duration };
          });
          const rest = files.filter((f) => !isMid(f) && !/\.synthesia$/i.test(f.name));
          if (!rest.length) { location.href = `piano.html#my-${encodeURIComponent(added[0].id)}`; return; }
          toast(`Dans « Mes morceaux » du Piano : ${added.map((r) => r.title).join(', ')}`, 5000);
          files = rest;
        } catch (e) { console.error(e); toast(explain(e), 6000); return; }
      } else if (choice === 'lib') this.busy(true, 'Calcul du son du morceau (vrais instruments)…');
    }
    try {
      let lastMsg = 0;
      const { songs, audioOnly, extras } = await importFiles(files, (m, f) => { this.busy(null, m, f); if (Date.now() - lastMsg > 400) { lastMsg = Date.now(); toast(m, 4000); } }).finally(() => this.busy(false));
      await ranger(songs);
      if (songs.length) {
        toast(songs.length === 1 ? `Ajouté : ${songs[0].title}` : `${songs.length} morceaux ajoutés`);
        if (songs.length === 1 && !audioOnly.length) { this.go(`#/play/${songs[0].id}`); return; }
        if (this.view instanceof LibraryView) this.route();
      }
      // un fichier audio seul : il se prépare tout seul (pistes, accords, paroles), en file d'attente
      if (audioOnly.length) {
        const sheets = await this.extrasText(extras);
        const added = [];
        for (const f of audioOnly) {
          const g = guessTitleArtist(f.name);
          let song = await importSingleAudio(f, { sheetText: audioOnly.length === 1 ? sheets.sheet : '', title: g.title, artist: g.artist });
          added.push(song); await ranger([song]);
          this.autoPrepare(song, { lrc: audioOnly.length === 1 ? sheets.lrc : '' });
        }
        toast(added.length === 1 ? `« ${added[0].title} » se prépare tout seul : tu peux faire autre chose en attendant` : `${added.length} morceaux ajoutés : ils se préparent l’un après l’autre`, 6000);
        if (!(this.view instanceof LibraryView)) this.go('#/biblio'); else this.route();
      }
    } catch (e) {
      console.error(e);
      toast(explain(e));
    }
  }

  /** Grille et .lrc joints à l'audio (copiés d'un site, ou fichiers). */
  async extrasText(extras = []) {
    let sheet = '', lrc = '';
    for (const x of extras || []) {
      if (!/\.(cho|chopro|chordpro|txt|crd|pro|lrc|html?)$/i.test(x.name)) continue;
      let t = await x.text();
      if (/\.html?$/i.test(x.name)) { const dd = new DOMParser().parseFromString(t, 'text/html'); t = dd.body?.innerText || dd.body?.textContent || ''; }
      if (/\.lrc$/i.test(x.name) || looksLikeLRC(t)) { if (!lrc) lrc = t; } else if (!sheet) sheet = t;
    }
    return { sheet, lrc };
  }

  /** Qualité de séparation selon l'appareil : Max sur ordinateur (avec carte graphique), Rapide sur tablette ou téléphone. */
  /**
   * Qualité de la séparation lancée à l'ajout d'un morceau (réglage « Séparation à l'ajout »).
   * Auto : Pro par MusiMix Studio dès que le PC est joignable (la meilleure qualité), sinon Max sur cet appareil.
   */
  async autoQuality() {
    const pref = (await this.prefs())?.sepq || 'auto';
    let studio = false;
    try {
      const { studioReady } = await import('./separate.js');
      if (this.studio && !this.studio.needsBridge && this.studio.state !== 'online') await this.studio.check();
      studio = studioReady(this.studio);
    } catch { /* */ }
    if (studio) {
      if (pref === 'auto' || pref === 'expert') return this.studio.info?.pro ? 'expert' : 'best';
      return pref;
    }
    if (pref === 'fast') return 'fast';
    if (isMobileDevice()) return 'fast';
    try { const m = await modelInfo('best'); return m.usable ? 'best' : 'fast'; } catch { return 'fast'; }
  }

  /** Appareil peu puissant : on demande avant de lancer une séparation (longue). Rend true = séparer. */
  async askSlowDevice(title) {
    const slow = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 3;
    if (!slow) return true;
    if (this._slowChoice) return this._slowChoice === 'sep';
    const d = dialog(`<div class="dlg"><h2>Appareil peu puissant</h2>
      <p>Séparer les pistes de « ${esc(title)} » ici peut être <b>très long</b> (et chauffer l’appareil).</p>
      <p class="note">Sans séparer, les paroles et les accords sont quand même préparés. Tu pourras séparer plus tard sur un ordinateur : le résultat arrivera ici par la synchro.</p>
      <label class="check"><input type="checkbox" data-r="same" checked> Même choix pour les autres morceaux de cet import</label>
      <div class="actions"><button class="btn ghost" data-close="sep">Séparer quand même</button><button class="btn primary" data-close="nosep">Préparer sans séparer</button></div></div>`);
    const v = (await d.done) || 'nosep';
    if (d.el.querySelector('[data-r="same"]')?.checked) { this._slowChoice = v; setTimeout(() => { this._slowChoice = null; }, 10 * 60000); }
    return v === 'sep';
  }

  /** Préparation automatique (avec les réglages par défaut), en file d'attente : un morceau à la fois. */
  async autoPrepare(song, { lrc = '', separate } = {}) {
    if ([...this.jobs.values()].some((j) => j.songId === song.id)) return;
    const key = 'sep-' + song.id;
    const job = { title: song.title || 'Morceau', songId: song.id, progress: 0, message: 'En attente', queued: true, step: null };
    this.jobs.set(key, job);
    this.dispatchEvent(new Event('jobs'));
    this._prepChain = (this._prepChain || Promise.resolve()).then(async () => {
      if (!this.jobs.has(key)) return; // annulé en attendant
      job.queued = false;
      const sep = separate ?? (song.stems.some((x) => x.sep) ? false : await this.askSlowDevice(song.title || 'ce morceau'));
      const quality = await this.autoQuality();
      this.jobs.delete(key);
      await this.runSeparation(song, { separate: sep, quality, keepSep: true, lyrics: true, chords: true, calibrate: true, lrc, auto: true });
    }).catch((e) => console.warn('[préparation]', e));
  }

  /** Paroles introuvables : on les colle (ou une page de grille), MusiMix les cale sur la voix. */
  async lyricsDialog(songId) {
    if (document.querySelector('dialog[open]')) { setTimeout(() => this.lyricsDialog(songId), 4000); return; }
    const song = await db.getSong(songId);
    if (!song) return;
    const det = song.detectedChords?.length || 0;
    const d = dialog(`<form method="dialog" class="dlg lyr-d">
      <h2>Je n’ai pas trouvé les paroles de « ${esc(song.title || 'ce morceau')} »</h2>
      <p class="note">Colle-les ici : MusiMix les calera tout seul sur la voix. Une page entière d’un site de tablatures convient aussi, avec ses accords.</p>
      <label class="field">Paroles (ou paroles avec accords)<textarea name="t" rows="9" placeholder="[Couplet 1]&#10;Première ligne…&#10;Deuxième ligne…"></textarea></label>
      <p class="note">${det ? `✓ <b>${det} accords</b> trouvés sur l’audio : ils seront placés sur tes paroles (une grille collée passe avant).` : 'Les accords seront cherchés sur l’audio.'} Les titres de parties ([Intro], Couplet, Refrain…) aident le calage.</p>
      <div class="actions"><button class="btn ghost" data-close="later">Plus tard</button><button class="btn" data-close="none">Pas de paroles</button><button class="btn primary" data-close="go">Caler ces paroles</button></div></form>`);
    const v = await d.done;
    const txt = d.el.querySelector('textarea').value.trim();
    if (v === 'none') { song.prepared = { ...(song.prepared || {}), instrumental: true, noLyrics: false }; await db.putSong(song); toast('Morceau instrumental : seuls les accords sont gardés'); this.route(); return; }
    if (v !== 'go' || !txt) return;
    // texte posé dans le morceau, accords trouvés placés dessus si le texte n'en a pas, puis calage sur la voix
    const { parseSheet, placeChords, fillLineEnds } = await import('./sheet.js');
    const doc = parseSheet(txt);
    const fresh = await db.getSong(songId);
    fresh.doc = { meta: { ...(fresh.doc?.meta || {}), ...doc.meta }, lines: doc.lines };
    fresh.prepared = { ...(fresh.prepared || {}), noLyrics: false };
    await db.putSong(fresh);
    await this.runSeparation(fresh, { separate: false, lyrics: false, chords: !doc.lines.some((l) => l.chords?.length) && !fresh.detectedChords?.length, calibrate: true, auto: true, title: fresh.title });
    if (fresh.detectedChords?.length && !doc.lines.some((l) => l.chords?.length)) {
      const s2 = await db.getSong(songId);
      if (!s2.doc.lines.some((l) => l.chords?.length)) { s2.doc.lines = placeChords(s2.doc.lines, s2.detectedChords, 60 / (s2.bpm || 100)); fillLineEnds(s2.doc.lines); await db.putSong(s2); }
    }
  }

  /** Un fichier audio : on propose la préparation automatique par le Studio. */
  async prepareDialog(file, extras = []) {
    const guess = guessTitleArtist(file.name);
    // deux fichiers possibles avec l'audio : la grille (même en vrac, copiée d'un site) et un .lrc pour le calage
    let sheetText = '', lrcText = '', lrcName = '';
    for (const x of extras || []) {
      if (!/\.(cho|chopro|chordpro|txt|crd|pro|lrc|html?)$/i.test(x.name)) continue;
      let t = await x.text();
      if (/\.html?$/i.test(x.name)) { const dd = new DOMParser().parseFromString(t, 'text/html'); t = dd.body?.innerText || dd.body?.textContent || ''; }
      if (/\.lrc$/i.test(x.name) || looksLikeLRC(t)) { if (!lrcText) { lrcText = t; lrcName = x.name; } }
      else if (!sheetText) sheetText = t;
    }
    await this.studio.check();
    const st = this.studio;
    const online = st.state === 'online' || st.mode === 'bridge';
    const d = dialog(`<form method="dialog">
      <h2>Préparer « ${esc(guess.title || file.name)} »</h2>
      ${online
        ? `<p>Le Studio va séparer la voix et les instruments, synchroniser les paroles mot à mot et trouver les accords. Compte 3 à 7 minutes ; tu peux continuer à utiliser l’appli pendant ce temps.</p>`
        : `<div class="callout"><b>Le Studio ne répond pas.</b> Il fait la séparation et la synchro sur ton PC. Lance « MusiMix Studio » sur le PC, ou vérifie son adresse dans les réglages. Tu peux aussi ajouter le morceau tel quel.</div>`}
      <div class="two">
        <label class="field">Titre<input type="text" name="title" value="${esc(guess.title)}"></label>
        <label class="field">Artiste<input type="text" name="artist" value="${esc(guess.artist)}"></label>
      </div>
      <label class="field">Paroles ou grille d’accords <span class="hint">facultatif : copiée d’un site, c’est encore plus précis</span>
        <textarea name="sheet" rows="5" placeholder="Laisse vide : les paroles sont cherchées en ligne, sinon transcrites.">${esc(sheetText)}</textarea></label>
      ${lrcText ? `<p class="note">✓ <b>${esc(lrcName)}</b> : servira à caler les paroles sur l’audio (accords gardés).</p>` : ''}
      <div class="two">
        <label class="field">Langue<select name="lang"><option value="">Détection auto</option><option value="fr">Français</option><option value="en">Anglais</option><option value="pt">Portugais</option><option value="es">Espagnol</option><option value="it">Italien</option><option value="de">Allemand</option></select></label>
        <label class="field">Séparation<select name="quality">${st.info?.pro ? '<option value="pro" selected>6 pistes, Pro (le plus propre)</option>' : ''}<option value="best">6 pistes, qualité max</option><option value="fast">4 pistes, plus rapide</option><option value="voice">Voix + instrumental</option></select></label>
      </div>
      <div class="actions">
        <button class="btn ghost" value="raw" data-raw>Ajouter sans préparer</button>
        <button class="btn${online ? '' : ' primary'}" value="browser" data-browser>${icon('mix')} Tout préparer ici</button>
        ${online ? '<button class="btn primary" value="studio" data-studio>Préparer avec le Studio</button>' : '<button class="btn" type="button" data-retry>Réessayer</button>'}
      </div></form>`, {
      onOpen: (dlg, close) => {
        const f = dlg.querySelector('form');
        const vals = () => Object.fromEntries(new FormData(f).entries());
        f.addEventListener('submit', (e) => e.preventDefault());
        dlg.querySelector('[data-raw]').addEventListener('click', async (e) => {
          e.preventDefault();
          const v = vals();
          close();
          let song = await importSingleAudio(file, { sheetText: v.sheet, title: v.title, artist: v.artist });
          if (lrcText) { song = await db.getSong(song.id); applyLRC(song, lrcText); fillLineEnds(song.doc.lines); await db.putSong(song); }
          this.go(`#/play/${song.id}`);
        });
        dlg.querySelector('[data-browser]').addEventListener('click', async (e) => {
          e.preventDefault();
          const v = vals();
          close();
          const song = await importSingleAudio(file, { sheetText: v.sheet, title: v.title, artist: v.artist });
          this.separateDialog(song, { lrc: lrcText, lrcName });
        });
        dlg.querySelector('[data-studio]')?.addEventListener('click', (e) => {
          e.preventDefault();
          const v = vals();
          if (st.mode === 'bridge') st.openBridge().catch((err) => toast(explain(err), 6000)); // pendant le clic
          close();
          this.runJob(file, v);
        });
        dlg.querySelector('[data-retry]')?.addEventListener('click', async () => {
          close();
          await this.studio.check();
          this.prepareDialog(file, extras);
        });
      },
    });
    return d.done;
  }

  async runJob(file, fields) {
    const key = 'local-' + Date.now();
    const job = { title: fields.title || file.name, progress: 0, message: 'Envoi au Studio…' };
    this.jobs.set(key, job);
    this.dispatchEvent(new Event('jobs'));
    if (!(this.view instanceof LibraryView)) this.go('#/biblio');
    try {
      const zip = await this.studio.prepare(file, fields, (s) => {
        job.progress = s.progress ?? job.progress;
        job.message = s.message || stepLabel(s.step) || job.message;
        this.dispatchEvent(new Event('jobs'));
      }, { ctx: { kind: 'import' } });
      job.message = 'Import dans la bibliothèque…';
      this.dispatchEvent(new Event('jobs'));
      const song = await importPack(zip);
      song.source = 'studio';
      await db.putSong(song);
      this.jobs.delete(key);
      this.dispatchEvent(new Event('jobs'));
      toast(`Prêt : ${song.title}`, 4000);
      if (this.view instanceof LibraryView) this.route();
    } catch (e) {
      console.error(e);
      job.error = e.message;
      job.message = e.message;
      this.dispatchEvent(new Event('jobs'));
      setTimeout(() => { this.jobs.delete(key); this.dispatchEvent(new Event('jobs')); }, 15000);
    }
  }

  /** Partager / ne plus partager un morceau (dossier Drive lisible par lien). */
  async toggleShare(song) {
    const sy = this.sync;
    if (!sy.enabled) {
      if (await confirmBox('Partager par lien', 'Le partage passe par ton Google Drive : connecte d’abord la synchronisation (Réglages → Synchronisation Google Drive).', { ok: 'Ouvrir les réglages' })) this.go('#/settings');
      return;
    }
    const fresh = await db.getSong(song.id);
    fresh.shared = !fresh.shared;
    await db.putSong(fresh);
    Object.assign(song, { shared: fresh.shared, updatedAt: fresh.updatedAt });
    if (this.view instanceof LibraryView) this.view.render?.();
    if (fresh.shared) {
      toast(`« ${fresh.title} » sera partagé à la prochaine synchro (quelques secondes)`, 5000);
      await sy.run();
      this.shareDialog();
    } else {
      toast(`« ${fresh.title} » n’est plus partagé`);
      sy.run();
    }
  }

  async shareDialog() {
    const sy = this.sync;
    const link = sy.shareLink();
    const n = (await db.allSongs()).filter((x) => x.shared).length;
    const d = dialog(`<form method="dialog"><h2>Ton lien de partage</h2>
      ${link ? `<p>Envoie ce lien aux personnes avec qui tu joues : elles verront tes <b>${n} morceau${n > 1 ? 'x' : ''} partagé${n > 1 ? 's' : ''}</b> et pourront les ajouter à leur MusiMix, sans compte. Les autres morceaux restent privés.</p>
      <label class="field"><input type="text" readonly value="${esc(link)}" data-r="link"></label>
      <p class="note">C’est le même lien pour tous tes morceaux partagés. Il marche tant que le partage existe ; un morceau que tu ne partages plus en disparaît. Garde-le pour ton cercle (les enregistrements sont protégés par le droit d’auteur).</p>`
      : '<p>Le dossier de partage se crée à la prochaine synchro. Réessaie dans quelques secondes.</p>'}
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button>${link ? `${navigator.share ? `<button class="btn" type="button" data-share>${icon('upload')} Envoyer…</button>` : ''}<button class="btn primary" type="button" data-copy>Copier le lien</button>` : ''}</div></form>`);
    d.el.querySelector('[data-copy]')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(link); toast('Lien copié'); } catch { d.el.querySelector('[data-r="link"]').select(); toast('Sélectionné : fais Copier'); } });
    d.el.querySelector('[data-share]')?.addEventListener('click', () => navigator.share({ title: 'Mes morceaux MusiMix', text: 'Mes morceaux partagés dans MusiMix (paroles, accords, pistes) :', url: link }).catch(() => {}));
  }

  /** « Tout préparer » dans le navigateur (sans le Studio) : pistes, paroles synchronisées, accords. */
  async separateDialog(song, pre = {}) {
    if (song?.sharedFrom) { const c = await this.guardReceived(song); if (c) this.go(`#/play/${c.id}?prep=1`); return; }
    if ([...this.jobs.values()].some((j) => j.songId === song.id)) { toast('Préparation déjà en cours pour ce morceau'); return; }
    const cur = sepInfo(song);
    const already = !!cur || !!song.separation;
    const kept = song.sepVersions || [];
    // « Refaire la séparation » : on propose d'emblée la qualité au-dessus de l'actuelle
    let quality = isMobileDevice() ? 'fast' : pre.quality || (pre.sepOnly && cur ? ({ fast: 'best', best: 'expert' }[cur.quality] || 'best') : 'best');
    const phone = isPhone();
    const sepOnly = !!pre.sepOnly;
    const hasChords = song.doc?.lines?.some((l) => l.chords?.length);
    const d = dialog(`<form method="dialog">
      <h2>${sepOnly ? 'Refaire la séparation' : 'Tout préparer'}</h2>
      <p data-r="where">Directement dans ce navigateur. Le morceau d’origine reste disponible dans le mixage.</p>
      <div class="two">
        <label class="field">Titre<input type="text" name="title" value="${esc(song.title || '')}"></label>
        <label class="field">Artiste<input type="text" name="artist" value="${esc(song.artist || '')}"></label>
      </div>
      <p class="note">Titre et artiste exacts = paroles trouvées plus sûrement.</p>
      <label class="field">Ta grille (facultatif) <span class="hint">colle toute la page copiée d’un site de grilles : le tri est fait tout seul</span>
        <textarea name="sheet" rows="4" placeholder="Accords au-dessus des paroles… Laisse vide pour garder la grille actuelle ou détecter les accords."></textarea></label>
      <div class="file-line"><button type="button" class="btn small ghost" data-pick="sheet">${icon('upload')} Ouvrir un fichier de grille</button><span class="note" data-r="sheet-f"></span></div>
      <label class="field">Fichier .lrc (facultatif) <span class="hint">s’il est calé sur ta version : il remplace la recherche sur LRCLIB ; tes paroles et tes accords sont gardés</span>
        <textarea name="lrc" rows="2" placeholder="[00:12.34] première ligne…">${esc(pre.lrc || '')}</textarea></label>
      <div class="file-line"><button type="button" class="btn small ghost" data-pick="lrc">${icon('upload')} Ouvrir un .lrc</button><span class="note" data-r="lrc-f">${esc(pre.lrcName || '')}</span></div>
      <label class="field">Partition ou tablature (facultatif) <span class="hint">Guitar Pro, MusicXML ou tab texte copiée d’un site : affichée dans la vue Partition. Une tab texte est en plus calée note par note sur l’audio.${song.score ? ` Actuelle : <b>${esc(song.score.name || 'partition')}</b>, gardée si tu laisses vide.` : ''}</span>
        <textarea name="tab" rows="4" wrap="off" placeholder="e|-----3---|&#10;B|---3-----|&#10;… ou ouvre un fichier" style="font-family:ui-monospace,monospace;font-size:12px"></textarea></label>
      <div class="file-line"><button type="button" class="btn small ghost" data-pick="score">${icon('upload')} Ouvrir une partition ou une tab</button><span class="note" data-r="score-f"></span></div>
      <div class="opt-row"><span>Séparer les pistes<br><small class="note">voix, batterie, basse, guitare, piano, autres${cur ? ` · actuelle : <b>${cur.name}</b>${kept.length ? ` (+ ${kept.length} gardée${kept.length > 1 ? 's' : ''} : ${kept.map((v) => SEP_NAMES[v.quality] || 'Studio').join(', ')})` : ''}` : already ? ' · déjà fait : refaire ?' : ''}</small></span><label class="switch"><input type="checkbox" name="separate" ${(!already && !phone) || sepOnly ? 'checked' : ''}><i></i></label></div>
      ${cur ? `<div class="opt-row" data-r="keeprow"><span>Garder la séparation actuelle (${cur.name})<br><small class="note">rangée dans le morceau : tu passes de l’une à l’autre dans Préparation → Séparation des pistes</small></span><label class="switch"><input type="checkbox" name="keep" checked><i></i></label></div>` : ''}
      <div class="opt-row" data-r="qrow"><span>Qualité</span><span class="seg"><button type="button" data-q="fast">Rapide</button><button type="button" data-q="best">Max</button><button type="button" data-q="expert">Pro</button></span></div>
      <div class="callout" data-r="info">Vérification de la carte graphique…</div>
      <div class="opt-row"><span>Paroles synchronisées<br><small class="note">trouvées sur LRCLIB${song.doc?.lines?.some((l) => l.type === 'lyric') ? ' · tes paroles sont gardées, seul le minutage est ajouté' : ''}</small></span><label class="switch"><input type="checkbox" name="lyrics" ${sepOnly ? '' : 'checked'}><i></i></label></div>
      <div class="opt-row"><span>Caler mot à mot sur l’audio<br><small class="note">chaque mot posé sur la voix, chaque accord sur le bon mot (sans LRC si besoin)</small></span><label class="switch"><input type="checkbox" name="calibrate" ${sepOnly ? '' : 'checked'}><i></i></label></div>
      <div class="opt-row"><span>Tempo et accords<br><small class="note">${hasChords ? 'ta grille est gardée ; tempo et mesures ajoutés' : 'détectés à l’écoute : une bonne base, à vérifier'}</small></span><label class="switch"><input type="checkbox" name="chords" ${sepOnly ? '' : 'checked'}><i></i></label></div>
      ${song.doc?.lines?.length ? `<div class="opt-row"><span>Repartir de zéro<br><small class="note">remplace les paroles et les accords actuels par ceux trouvés</small></span><label class="switch"><input type="checkbox" name="restart" ${song.prepared && !sepOnly ? 'checked' : ''}><i></i></label></div>` : ''}
      <p class="note">La séparation est longue : de quelques minutes à une demi-heure selon l’ordinateur. Laisse MusiMix ouvert (tu peux l’utiliser). Fais-le plutôt sur le PC : le résultat arrive ensuite sur le téléphone par la synchro.</p>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-go>Préparer</button></div></form>`);
    const el = d.el;
    const f = el.querySelector('form');
    // Studio joignable : c'est lui qui sépare (sur téléphone, par la petite fenêtre-passerelle)
    const st = this.studio;
    const viaStudio = () => (st.state === 'online' || st.mode === 'bridge') && st.info?.device !== 'Processeur';
    st.check().then(() => info()).catch(() => {});
    const info = async () => {
      el.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('on', b.dataset.q === quality));
      const on = f.separate.checked;
      const box = el.querySelector('[data-r="info"]');
      const studioOn = on && (quality !== 'expert' || !!st.info?.pro) && viaStudio();
      el.querySelector('[data-r="where"]').innerHTML = studioOn
        ? 'La séparation est faite par <b>MusiMix Studio</b> sur ton PC ; le reste ici. Le morceau d’origine reste disponible dans le mixage.'
        : 'Directement dans ce navigateur. Le morceau d’origine reste disponible dans le mixage.';
      el.querySelector('[data-r="qrow"]').hidden = !on;
      const kr = el.querySelector('[data-r="keeprow"]'); if (kr) kr.hidden = !on;
      box.hidden = !on;
      if (!on) return;
      if (studioOn) {
        const how = !st.info?.pro ? 'voix séparée par Roformer, puis 6 pistes avec Demucs'
          : quality === 'expert' ? 'mêmes modèles que le Pro (Roformer 6 pistes + 2e modèle pour la voix, 4 passages), pistes en Opus 256 kb/s'
          : quality === 'fast' ? 'Demucs, rapide' : 'Roformer 6 pistes + 2e modèle pour la voix, 1 passage';
        box.innerHTML = `<b>Par le Studio de ton PC</b>${st.info?.gpu ? ` (carte graphique ${esc(st.info.gpu)})` : ''} : ${how}. La nouvelle version s’ajoute, rien n’est effacé.${st.mode === 'bridge' ? ' Une petite fenêtre du Studio va s’ouvrir : laisse-la ouverte.' : ''}`;
        return;
      }
      try {
        const m = await modelInfo(quality);
        if (!m.usable) { box.innerHTML = m.mobile ? '<b>« Max » et « Pro » : sur le PC seulement.</b> Sur téléphone ou tablette, ces gros modèles saturent la puce graphique (jusqu’à faire redémarrer l’appareil). Ici, mode Rapide sur le processeur ; ou sépare sur le PC, le résultat arrive par la synchro.' : '<b>Qualité « Max » et « Pro » indisponibles ici :</b> ce navigateur n’a pas accès à la carte graphique (WebGPU). Utilise Chrome sur le PC, ou le mode Rapide.'; return; }
        const same = [cur, ...kept].filter(Boolean).some((v) => v.quality === quality) ? ` Tu as déjà une version ${SEP_NAMES[quality]} : la nouvelle s’ajoute, rien n’est effacé.` : '';
        const time = (quality === 'expert' ? ' <b>Très long</b> (5 à 10 fois « Max », parfois plus d’une heure) : pour les morceaux que tu travailles vraiment. Voix plus propre, moins d’artefacts, pistes en meilleure qualité.' : quality === 'fast' ? ' Le plus rapide, qualité correcte.' : '') + same;
        box.innerHTML = `${QUALITIES[quality].label}.${time} ${m.mobile ? 'Sur cet appareil : calcul sur le processeur (lent, souvent 20 à 40 min ; le PC fait beaucoup mieux)' : m.webgpu ? 'Carte graphique : <b>oui</b>' : 'Carte graphique : <b>non</b> (calcul sur le processeur, plus lent)'}. ${m.cached ? 'Modèle <b>déjà téléchargé</b>.' : `Premier usage : téléchargement du modèle, <b>${m.mb} Mo</b>, une seule fois.`}`;
      } catch (e) { box.textContent = 'Moteur de séparation indisponible : ' + e.message; }
    };
    let scoreFile = null;
    f.separate.addEventListener('change', info);
    el.addEventListener('click', async (e) => {
      const q = e.target.closest('[data-q]');
      if (q) { quality = q.dataset.q; info(); return; }
      const pk = e.target.closest('[data-pick]');
      if (pk) {
        const which = pk.dataset.pick;
        if (which === 'score') {
          pickFiles({ accept: '.gp,.gpx,.gp3,.gp4,.gp5,.musicxml,.mxl,.xml,.txt,text/plain', multiple: false }).then(async ([file]) => {
            if (!file) return;
            const label = el.querySelector('[data-r="score-f"]');
            if (/\.txt$/i.test(file.name) || /^text\//.test(file.type)) {
              const t = await file.text();
              if (!isAsciiTab(t)) { toast('Ce fichier texte ne contient pas de tablature reconnue (lignes e|--- B|--- …)', 6000); return; }
              f.tab.value = t; scoreFile = null;
            } else { scoreFile = file; f.tab.value = ''; }
            label.textContent = file.name;
          });
          return;
        }
        pickFiles({ accept: which === 'lrc' ? '.lrc,.txt' : '.txt,.cho,.chopro,.chordpro,.crd,.pro,.html,.htm', multiple: false }).then(async ([file]) => {
          if (!file) return;
          let t = await file.text();
          if (/\.html?$/i.test(file.name)) { const dd = new DOMParser().parseFromString(t, 'text/html'); t = dd.body?.innerText || dd.body?.textContent || ''; }
          f[which].value = t;
          el.querySelector(`[data-r="${which}-f"]`).textContent = file.name;
        });
        return;
      }
      if (e.target.closest('[data-go]')) {
        e.preventDefault();
        // sur téléphone, la fenêtre du Studio doit s'ouvrir pendant le clic (sinon le navigateur la bloque)
        if (f.separate.checked && (quality !== 'expert' || st.info?.pro) && st.mode === 'bridge') st.openBridge().catch(() => {});
        let sheet = f.sheet.value, lrc = f.lrc.value;
        // un LRC collé par erreur dans « Ta grille » est reconnu
        if (!lrc.trim() && looksLikeLRC(sheet)) { lrc = sheet; sheet = ''; }
        const opts = { quality, keepSep: f.keep ? f.keep.checked : true, separate: f.separate.checked, lyrics: f.lyrics.checked || !!lrc.trim(), chords: f.chords.checked, calibrate: f.calibrate.checked, restart: !!f.restart?.checked, sheet, lrc, title: f.title.value.trim(), artist: f.artist.value.trim() };
        // partition / tablature jointe : enregistrée dans le morceau avant la préparation
        const tabTxt = f.tab.value;
        let newScore = null;
        if (scoreFile) newScore = { blob: scoreFile, name: scoreFile.name };
        else if (tabTxt.trim()) {
          if (!isAsciiTab(tabTxt)) { toast('Je ne reconnais pas de tablature (lignes e|--- B|--- …) dans ce texte'); return; }
          newScore = { blob: new Blob([tabTxt], { type: 'text/plain' }), name: 'tablature.txt', fmt: 'asciitab' };
        }
        if (!opts.separate && !opts.lyrics && !opts.chords && !opts.calibrate && !newScore) { toast('Coche au moins une étape'); return; }
        d.close();
        if (newScore) {
          if (!newScore.fmt && !SCORE_EXT.test(newScore.name)) toast('Ce n’est peut-être pas une partition : essai quand même…');
          const blobId = await db.putBlob(newScore.blob);
          song.score = { blobId, name: newScore.name, mime: newScore.blob.type || 'application/octet-stream', track: 0, layout: 'both', sync: { firstBar: 0, offset: 0, auto: true }, ...(newScore.fmt ? { fmt: newScore.fmt } : {}) };
          await db.putSong(song);
          toast(`Partition ajoutée : ${newScore.name}`);
        }
        // une tab texte (nouvelle ou pas encore calée) est calée sur l'audio à la fin
        opts.tabsync = song.score?.fmt === 'asciitab' && (!!newScore || !song.score.tabSync);
        if (!opts.separate && !opts.lyrics && !opts.chords && !opts.calibrate) {
          if (!opts.tabsync) return;
        }
        this.runSeparation(song, opts);
      }
    });
    info();
  }

  async runSeparation(song, opts) {
    const key = 'sep-' + song.id;
    const ctrl = new AbortController();
    const job = { title: opts.title || song.title || 'Morceau', songId: song.id, progress: 0, message: 'Démarrage…', abort: () => ctrl.abort(), t0: Date.now(), steps: { sep: opts.separate !== false, chords: opts.chords !== false, lyrics: opts.lyrics !== false }, step: null };
    this.jobs.set(key, job);
    this.dispatchEvent(new Event('jobs'));
    if (!opts.auto && !(this.view instanceof LibraryView)) this.go('#/biblio');
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* */ }
    try {
      const { report } = await prepareSong(song.id, {
        ...opts, signal: ctrl.signal, studio: this.studio,
        onProgress: (s) => { job.progress = s.progress ?? job.progress; job.message = s.message || job.message; if (s.step) job.step = s.step; this.dispatchEvent(new Event('jobs')); },
      });
      this.jobs.delete(key);
      this.dispatchEvent(new Event('jobs'));
      const bits = [];
      if (report.separated) bits.push(`pistes séparées (${SEP_NAMES[report.sepQuality || opts.quality] || 'Max'})${opts.keepSep !== false && report.kept ? ', ancienne version gardée' : ''}`);
      if (report.cleaned) bits.push('voix live nettoyée (public, bruit, réverbe)');
      else if (report.cleanError) toast(`Voix live non nettoyée : ${report.cleanError}`, 7000);
      if (opts.lyrics) bits.push(report.lyrics ? (report.lyrics.source === 'fichier' ? 'paroles calées sur ton .lrc' : 'paroles synchronisées') : 'paroles introuvables sur LRCLIB');
      if (opts.chords) bits.push(report.keptChords ? `tempo ${report.bpm}` : `${report.chords} accords · ${report.key} · ${report.bpm} BPM`);
      if (report.tab) bits.push(`tablature calée (${report.tab.notes} notes)`);
      if (report.cal) bits.push(`calé mot à mot (${report.cal.words} mots${report.cal.changes ? `, ${report.cal.changes} accords replacés` : ''})`);
      if (opts.auto) {
        if (report.noLyrics) { toast(`« ${job.title} » : je n’ai pas trouvé les paroles. Ajoute-les quand tu veux.`, 7000); this.lyricsDialog(song.id); }
        else toast(`« ${job.title} » est prêt : vérifie le calage en 1 minute`, 7000);
      } else toast(`Prêt : ${job.title} — ${bits.join(', ')}`, 7000);
      if (this.view instanceof LibraryView) this.route();
      if (this.view?.song?.id === song.id) { const fresh = await db.getSong(song.id); if (fresh) { this.view.song = fresh; this.view.afterDocChange?.(); } }
    } catch (e) {
      console.error(e);
      const net = /Failed to fetch|NetworkError|Load failed|dynamically imported module|importing a module/i.test(e.message || '');
      job.error = e.name === 'AbortError' ? 'Annulé'
        : net ? 'Connexion interrompue pendant le chargement. Vérifie le réseau puis touche Réessayer.'
        : (e.message || 'Échec');
      job.message = job.error;
      job.abort = null;
      if (e.name !== 'AbortError') job.retry = () => {
        this.jobs.delete(key);
        // un module raté reste raté jusqu'au rechargement : on recharge la page et on relance tout seul
        if (net) { try { sessionStorage.setItem('mm-retry', JSON.stringify({ id: song.id, opts })); } catch { /* */ } location.reload(); return; }
        this.runSeparation(song, opts);
      };
      job.dismiss = () => { this.jobs.delete(key); this.dispatchEvent(new Event('jobs')); };
      this.dispatchEvent(new Event('jobs'));
      if (e.name === 'AbortError') setTimeout(() => job.dismiss(), 4000);
    } finally {
      lock?.release?.().catch(() => {});
    }
  }

  async resumeJobs() {
    let pending = await db.get('jobs', []);
    if (!pending.length || this.studio.mode === 'bridge') return;
    // tâches trop vieilles ou d'un autre Studio : oubliées
    const fresh = pending.filter((j) => j.url === this.studio.url && Date.now() - (j.at || 0) < 4 * 86400000);
    if (fresh.length !== pending.length) { await db.set('jobs', fresh); pending = fresh; }
    if (!pending.length) return;
    // PC éteint : rien à afficher ; on réessaie discrètement plus tard
    if ((await this.studio.check().catch(() => 'offline')) !== 'online') {
      clearTimeout(this._resumeT);
      this._resumeT = setTimeout(() => this.resumeJobs(), 120000);
      return;
    }
    for (const j of pending) {
      const key = j.id;
      if (this.jobs.has(key) || [...this.jobs.values()].some((x) => x.studioId === j.id)) continue;
      // déjà connue du Studio ? (sinon : finie et récupérée, ou perdue → oubliée sans rien afficher)
      let st;
      try { st = await this.studio.status(j.id); } catch (e) { if (e.gone) { const { forgetJob } = await import('./studio.js'); await forgetJob(j.id); } continue; }
      const job = { title: j.title, progress: st.progress ?? 0, message: st.message || (st.status === 'queued' ? 'Studio (PC) : en attente…' : 'Studio (PC) : préparation…'), studioId: j.id };
      this.jobs.set(key, job);
      this.dispatchEvent(new Event('jobs'));
      this.studio.follow(j.id, (s) => { job.progress = s.progress ?? 0; job.message = s.message || stepLabel(s.step); this.dispatchEvent(new Event('jobs')); })
        .then((zip) => this.finishStudioJob(j, zip))
        .catch((e) => console.warn('[studio] reprise', e))
        .finally(() => { this.jobs.delete(key); this.dispatchEvent(new Event('jobs')); if (this.view instanceof LibraryView) this.route(); });
    }
  }

  /**
   * Résultat d'une tâche du Studio terminée pendant que l'appli était fermée : rendu au bon morceau
   * (séparation → nouvelle version de ses pistes, avec sa qualité ; voix nettoyée), ou nouveau morceau pour un import.
   */
  async finishStudioJob(j, zip) {
    const S = await import('./separate.js');
    let ctx = j.ctx;
    if (!ctx) { // tâche lancée avant cette version : on retrouve le morceau par son titre
      const t = (j.title || '').trim().toLowerCase();
      const cand = (await db.allSongs()).filter((x) => (x.title || '').trim().toLowerCase() === t && x.source !== 'studio' && (x.stems || []).some((s) => s.blobId));
      cand.sort((a, b) => (a.stems.some((s) => s.sep) ? 1 : 0) - (b.stems.some((s) => s.sep) ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0));
      if (cand[0]) ctx = { kind: 'sep', songId: cand[0].id };
    }
    if (ctx?.kind === 'sep') {
      const s = await S.applyStudioStems(ctx.songId, ctx.srcId, zip, { pro: ctx.pro ?? !!this.studio.info?.pro, fq: ctx.fq || null, keep: ctx.keep !== false });
      const q = s.stems.find((x) => x.sep)?.sep?.quality;
      toast(`Pistes séparées${q ? ` (${SEP_NAMES[q] || q})` : ''} : ${s.title}`, 5000);
    } else if (ctx?.kind === 'clean') {
      const s = await S.applyCleanVoice(ctx.songId, ctx.srcId, zip);
      toast(`Voix nettoyée : ${s.title}`, 5000);
    } else {
      const song = await importPack(zip); song.source = 'studio'; await db.putSong(song); toast(`Prêt : ${song.title}`);
    }
  }

  /** Mon prénom (pour nommer mes versions : « Titre (version Luzyan) »). */
  async myFirstName() {
    try {
      const A = await import('./access.js');
      const dir = await A.directory();
      const n = dir?.people?.find((p) => p.h === dir.me)?.n;
      if (n) return n.split(/\s+/)[0];
    } catch { /* */ }
    if (this.isAdmin) return 'Gabriel';
    const e = this.sync?.conf?.email || '';
    return e ? e.split('@')[0] : 'moi';
  }

  /**
   * Morceau reçu d'un partage : seul son propriétaire le modifie (ses changements arrivent chez tous).
   * Pour le changer, on fait sa copie « Titre (version Prénom) » (non partagée par défaut).
   * Rend le morceau à modifier (le mien, ou la copie), ou null si on renonce.
   */
  async guardReceived(song) {
    if (!song?.sharedFrom) return song;
    const name = await this.myFirstName();
    const title = `${song.title || 'Morceau'} (version ${name})`;
    const mine = (await db.allSongs()).find((x) => !x.sharedFrom && x.title === title);
    const from = song.sharedFrom.from ? `de ${song.sharedFrom.from}` : 'partagé avec toi';
    const ok = await confirmBox('Morceau partagé', mine
      ? `« ${song.title} » est le morceau ${from} : seul son propriétaire le modifie. Tu as déjà ta version « ${title} » : l’ouvrir pour la modifier ?`
      : `« ${song.title} » est le morceau ${from} : seul son propriétaire le modifie (tu gardes tes réglages : mixage, transposition…). Faire ta copie « ${title} » pour la modifier ? Elle reste à toi seul, sauf si tu la partages.`,
    { ok: mine ? 'Ouvrir ma version' : 'Faire ma copie' });
    if (!ok) return null;
    if (mine) return mine;
    toast('Copie du morceau…', 60000);
    const { duplicateSong } = await import('./songs.js');
    const copy = await duplicateSong((await db.getSong(song.id)) || song, title);
    toast(`« ${copy.title} » : ta version, à modifier librement`, 5000);
    return copy;
  }

  /** Copie personnelle d'un morceau : même contenu, pistes recopiées, pas partagée (pour garder ma version). */
  async copySong(song) {
    const d = dialog(`<form class="dlg" data-r="cp"><h2>Faire une copie</h2>
      <p class="note">La copie est indépendante${song.sharedFrom || song.sharedWith || song.shared ? ' : elle ne bouge plus quand les autres modifient l’original' : ''}. Tu peux la modifier librement ; l’original ne change pas.</p>
      <label class="field">Nom de la copie<input name="t" value="${esc(`${song.title || 'Morceau'} (ma version)`)}" required></label>
      <label class="check"><input type="checkbox" name="sh"> Partager cette copie <small class="note">(choix des invités et/ou des groupes juste après ; sinon elle reste à toi seul)</small></label>
      <div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Copier</button></div></form>`);
    const form = d.el.querySelector('form');
    form.addEventListener('submit', (ev) => { ev.preventDefault(); d.close('ok'); });
    form.t.select();
    if ((await d.done) !== 'ok') return null;
    toast('Copie du morceau…', 60000);
    try {
      const { duplicateSong } = await import('./songs.js');
      const fresh = (await db.getSong(song.id)) || song;
      const copy = await duplicateSong(fresh, form.t.value.trim() || `${fresh.title} (ma version)`);
      toast(`« ${copy.title} » ajouté à ta bibliothèque`, 5000);
      if (this.view instanceof LibraryView) this.route();
      if (form.sh.checked) await this.shareWithDialog(copy);
      return copy;
    } catch (e) { toast(`Échec de la copie : ${e.message || e}`, 6000); return null; }
  }

  /** Tout ce qui concerne la Zoom R20, au même endroit, dans l'ordre de la méthode conseillée. */
  r20Dialog() {
    const native = window.Capacitor?.isNativePlatform?.() && this.isAdmin;
    const d = dialog(`<div class="dlg r20-d"><h2>Ma Zoom R20</h2>
      <h3 class="prep-h">Chanter et enregistrer sur la R20 (conseillé)</h3>
      <ol class="r20-steps">
        <li><b>Exporter le morceau :</b> dans le morceau, menu ⋯ → <i>Exporter pour Zoom R20</i>, option « Projet R20 prêt à ouvrir ». Copie le dossier .zprj sur la carte SD.</li>
        <li><b>Chanter :</b> la R20 joue le morceau et enregistre ; la tablette ou le téléphone affiche les paroles avec menu ⋯ → <i>Prompteur pour la R20</i> (son coupé, touche une ligne pour t’y recaler).</li>
        <li><b>Récupérer tes prises :</b> menu ⋯ → <i>Importer mes prises de la R20</i>, choisis les fichiers REC… du projet : elles arrivent dans le mixage, calées au début.</li>
      </ol>
      <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="guide-r20.html">${icon('info')} Guide des réglages son (voix, guitare, piano)</a></div>
      <h3 class="prep-h">R20 branchée en USB à la tablette</h3>
      <p class="note">Pour écouter et piloter : Stereo Mix pour que la tablette entende ton micro ; Direct Monitor sur On pour t’entendre sans retard. En Multitrack, ta tablette ne reçoit pas les entrées séparées.</p>
      <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-x="diag">${icon('tuner')} Tester mon matériel</button>${native ? `<button class="btn" data-x="inputs">${icon('mix')} Entrées de la R20 (vumètres)</button>` : ''}</div>
      <div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`);
    d.el.addEventListener('click', (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'diag') import('./diag.js').then((m) => m.diagDialog(this));
      if (x === 'inputs') import('./native-audio.js').then((m) => m.inputsDialog());
    });
  }

  async loadDemo() {
    toast('Chargement de la démo…');
    try {
      const base = new URL('./', location.href);
      const [voc, inst] = await Promise.all(['vocals.mp3', 'instrumental.mp3'].map(async (n) => {
        const r = await fetch(new URL('demo/' + n, base));
        if (!r.ok) throw new Error('Fichiers de démo introuvables');
        return new File([await r.blob()], n, { type: 'audio/mpeg' });
      }));
      let json = null;
      try { const r = await fetch(new URL('demo/eu.json', base)); if (r.ok) json = await r.json(); } catch { /* */ }
      const cho = await (await fetch(new URL('demo/eu.cho', base))).text();
      const files = [voc, inst, new File([cho], 'eu.cho')];
      if (json) files.push(new File([JSON.stringify(json)], 'song.json'));
      const { songs } = await importFiles(files);
      if (songs[0]) this.go(`#/play/${songs[0].id}`);
    } catch (e) { toast(explain(e)); }
  }

  // ─────────────────────────────────────────────────────── divers ──

  async printSong(song, opts) { printDialog(this, [song], opts); }

  zoomExport(song) { zoomDialog(this, song); }

  async printSetlist(sl) {
    const songs = (await Promise.all(sl.songs.map((id) => db.getSong(id)))).filter(Boolean);
    printDialog(this, songs);
  }

  async addToSetlist(song) {
    const lists = await db.allSetlists();
    const d = dialog(`<div class="dlg"><h2>Ajouter à une setlist</h2>
      <div class="lrclib-results">${lists.map((l) => `<button data-id="${l.id}"><b>${esc(l.name)}</b><small>${l.songs.length} titre${l.songs.length > 1 ? 's' : ''}${l.songs.includes(song.id) ? ' · déjà dedans' : ''}</small></button>`).join('')}</div>
      <div class="actions"><button class="btn" data-new>${icon('plus')} Nouvelle setlist</button><button class="btn ghost" data-close="">Fermer</button></div></div>`);
    d.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-id]');
      if (b) {
        const l = lists.find((x) => x.id === b.dataset.id);
        if (!l.songs.includes(song.id)) l.songs.push(song.id);
        await db.putSetlist(l);
        d.close();
        toast(`Ajouté à « ${l.name} »`);
      }
      if (e.target.closest('[data-new]')) {
        d.close();
        const name = await askName('Nouvelle setlist', '');
        if (!name) return;
        const { uid } = await import('./db.js');
        await db.putSetlist({ id: uid(), name, songs: [song.id], createdAt: Date.now() });
        toast(`Ajouté à « ${name} »`);
      }
    });
  }

  studioDialog({ install = false } = {}) {
    const st = this.studio;
    const winPc = studioInstallable();
    const onHttps = location.protocol === 'https:';
    const d = dialog(`<div class="dlg">
      <h2>MusiMix Studio</h2>
      <p>Le Studio est un petit programme pour ton PC. Il prépare chaque morceau tout seul : séparation voix et instruments avec les modèles Roformer du mode Pro, sur ta carte graphique, paroles synchronisées mot à mot, accords, tempo.</p>
      <div class="callout" data-r="state"></div>
      <div data-r="ctl"></div>
      <label class="field">Adresse du Studio <span class="hint">sur le PC : localhost ; sur téléphone ou tablette : l’adresse affichée par le Studio</span>
        <input type="url" data-r="url" value="${esc(st.url)}" placeholder="192.168.1.20"></label>
      <div class="actions" style="justify-content:flex-start"><button class="btn small" data-test>Tester la connexion</button></div>
      <details${install || (st.state === 'offline' && /Windows NT/.test(navigator.userAgent) && !/Mobile|Android/.test(navigator.userAgent)) ? ' open' : ''}><summary><b>Installer le Studio sur le PC (une seule fois)</b></summary>
        <p style="margin-top:10px"><a class="btn small" href="downloads/musimix-studio.zip" download>${icon('download')} Télécharger MusiMix Studio (Windows)</a></p>
        <ol style="padding-left:1.2em;color:var(--ink-2);display:grid;gap:6px;margin-top:10px">
          <li>Clic droit sur <b>musimix-studio.zip</b> → <b>Extraire tout…</b> (par exemple dans Documents). Ne lance rien directement depuis le .zip.</li>
          <li>Double-clic sur <b>Installer.bat</b> (10 à 20 minutes : Python, modèles d’IA).</li>
          <li>Ensuite, double-clic sur <b>MusiMix Studio.bat</b>, dans le même dossier, pour le lancer. Il affiche l’adresse à utiliser sur ton téléphone.</li>
        </ol>
        ${onHttps ? '<p class="note">Sur téléphone, une petite fenêtre du Studio s’ouvre pendant la préparation : laisse-la ouverte.</p>' : ''}
      </details>
      <div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`);
    const ctl = d.el.querySelector('[data-r="ctl"]');
    const paintCtl = () => {
      if (st.canControl) {
        const old = newer(STUDIO_LATEST, st.info?.version);
        ctl.innerHTML = `<div class="opt-row"><span>Démarrer avec Windows<br><small class="note">le Studio se lance tout seul, fenêtre réduite, quand tu allumes le PC</small></span><label class="switch"><input type="checkbox" data-auto ${st.info?.autostart ? 'checked' : ''}><i></i></label></div>
          <p class="note">Studio ${esc(st.info?.version || '?')}${old ? ` · <b>version ${STUDIO_LATEST} disponible</b>` : ' · à jour'}</p>
          ${old ? `<div class="actions" style="justify-content:flex-start"><button class="btn small primary" data-upd>${icon('download')} Mettre à jour le Studio</button></div>` : ''}`;
      } else if (st.state === 'online' && st.mode === 'direct' && /localhost|127\.0\.0\.1/.test(st.url) && newer(STUDIO_LATEST, st.info?.version)) {
        ctl.innerHTML = `<p class="note"><b>Studio ${STUDIO_LATEST} disponible.</b> Ta version (${esc(st.info?.version || 'ancienne')}) ne sait pas se mettre à jour toute seule : télécharge-le une dernière fois ci-dessous, extrais-le par-dessus l’ancien dossier, puis relance « MusiMix Studio.bat ». Ensuite, tout se fera d’ici.</p>`;
      } else if (st.state !== 'online' && st.mode === 'direct' && winPc) {
        ctl.innerHTML = `<div class="actions" style="justify-content:flex-start"><a class="btn small primary" href="musimix-studio://start" data-launch>${icon('play')} Démarrer le Studio</a></div>
          <p class="note">Windows peut te demander d’ouvrir « MusiMix Studio » : accepte (coche « toujours autoriser »). Si rien ne se passe, le Studio n’est pas encore installé sur ce PC (ou il date d’avant la version 1.2) : voir ci-dessous.</p>`;
      } else ctl.innerHTML = '';
    };
    ctl.addEventListener('change', async (e) => {
      const c = e.target.closest('[data-auto]');
      if (!c) return;
      try { const r = await st.setAutostart(c.checked); st.info = { ...st.info, autostart: r.autostart }; toast(r.autostart ? 'Le Studio démarrera avec Windows' : 'Le Studio ne démarrera plus avec Windows'); } catch (err) { c.checked = !c.checked; toast(explain(err), 6000); }
    });
    ctl.addEventListener('click', async (e) => {
      if (e.target.closest('[data-launch]')) {
        // le Studio met quelques secondes à démarrer : on le guette
        let n = 0;
        const t = setInterval(async () => { if ((await st.check()) === 'online' || ++n > 20) { clearInterval(t); show(); } }, 1500);
        return;
      }
      const b = e.target.closest('[data-upd]');
      if (!b) return;
      b.disabled = true; b.textContent = 'Mise à jour…';
      try {
        const r = await st.update();
        toast(r.install ? 'Mise à jour téléchargée : le Studio réinstalle ce qui a changé (quelques minutes), puis redémarre' : 'Mise à jour installée : le Studio redémarre…', 8000);
        let n = 0;
        const t = setInterval(async () => {
          n++;
          if ((await st.check()) === 'online' && !newer(STUDIO_LATEST, st.info?.version)) { clearInterval(t); toast(`Studio ${st.info.version} prêt`); show(); }
          else if (n > 400) { clearInterval(t); show(); }
          else show();
        }, 3000);
      } catch (err) { toast(explain(err), 7000); b.disabled = false; b.textContent = 'Mettre à jour le Studio'; }
    });
    const show = () => {
      paintCtl();
      const s = d.el.querySelector('[data-r="state"]');
      if (st.mode === 'bridge') s.innerHTML = '<b>Connexion par fenêtre.</b> Depuis ce téléphone, le Studio s’ouvrira dans une petite fenêtre au moment de préparer un morceau.';
      else if (st.state === 'online') s.innerHTML = `<b>Connecté.</b> ${esc(st.info?.device || '')} ${st.info?.gpu ? '· carte graphique : ' + esc(st.info.gpu) : ''}`;
      else s.innerHTML = '<b>Pas de réponse.</b> Le Studio n’est pas lancé, ou l’adresse est différente.';
    };
    show();
    d.el.querySelector('[data-test]').addEventListener('click', async () => {
      await st.setUrl(d.el.querySelector('[data-r="url"]').value);
      if (st.mode === 'bridge') { try { await st.openBridge(); toast('Studio joignable'); } catch (e) { toast(explain(e), 6000); } }
      show();
    });
  }

  async renderSettings() {
    const p = await this.prefs();
    const est = await storageEstimate();
    const el = document.createElement('section');
    el.className = 'view';
    el.innerHTML = `
      <header class="topbar"><button class="icon-btn" data-act="back" aria-label="Retour">${icon('back')}</button><div class="song-title"><b>Réglages</b></div></header>
      <main class="settings">
        <div class="group"><h2>Apparence</h2>
          <div class="opt-row"><span>Thème</span><span class="seg" data-g="theme"><button data-v="auto">Auto</button><button data-v="light">Clair</button><button data-v="dark">Sombre</button></span></div>
          <div class="opt-row"><span>Instrument par défaut<br><small class="note">pour les nouveaux morceaux</small></span><span class="seg" data-g="instrument"><button data-v="guitar">Guitare</button><button data-v="ukulele">Ukulélé</button><button data-v="bass">Basse</button><button data-v="piano">Piano</button></span></div>
          <div class="opt-row"><span>Séparation à l’ajout d’un morceau<br><small class="note">Auto : <b>Pro</b> par MusiMix Studio dès que le PC est joignable, sinon Max sur cet appareil</small></span><span class="seg" data-g="sepq"><button data-v="auto">Auto</button><button data-v="expert">Pro</button><button data-v="best">Max</button><button data-v="fast">Rapide</button></span></div>
        </div>
        <div class="group"><h2>Son</h2>
          <div class="opt-row"><span>Compensation de latence<br><small class="note">utile avec un casque ou une enceinte Bluetooth : avance les paroles</small></span>
            <span class="stepper"><button data-lat="-20">−</button><output data-r="lat">${p.latency || 0} ms</output><button data-lat="20">+</button></span></div>
        </div>
        <div class="group"><h2>Studio</h2>
          <p class="note">Adresse : ${esc(this.studio.url)} · ${this.studio.state === 'online' ? 'connecté' : this.studio.mode === 'bridge' ? 'connexion par fenêtre' : 'pas de réponse'}</p>
          <div><button class="btn" data-act="studio">Configurer le Studio</button></div>
        </div>
        <div class="group"><h2>Synchronisation Google Drive</h2>
          <p class="note">Tes morceaux (audio compris), setlists et réglages de mixage passent tout seuls d’un appareil à l’autre, par un dossier « MusiMix » dans ton Google Drive. Connecte le même compte Google sur chaque appareil.</p>
          <div class="callout" data-r="sync"></div>
          <div class="row" data-r="sync-btns" style="display:flex;gap:8px;flex-wrap:wrap"></div>
          <details data-r="gid"><summary><b>Identifiant Google</b> <span class="note">(réglage technique, une seule fois)</span></summary>
            <label class="field" style="margin-top:10px">Identifiant client OAuth
              <input type="text" data-r="clientid" value="${esc(p.gdriveClientId || '')}" placeholder="${esc(DEFAULT_CLIENT_ID || '123456-abc.apps.googleusercontent.com')}" autocomplete="off" spellcheck="false"></label>
            <p class="note">Adresse à autoriser chez Google (origine et redirection) : <b>${esc(location.origin)}</b> et <b>${esc(location.origin + location.pathname)}</b></p>
          </details>
        </div>
        <div class="group"><h2>Partage par lien</h2>
          <p class="note">Menu d’un morceau → <b>Partager par lien</b>. Les morceaux partagés vont dans un dossier « MusiMix – partagé » de ton Drive, lisible seulement par qui a le lien ; les autres restent privés.</p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="sharelink">${icon('upload')} Voir mon lien de partage</button></div>
        </div>
        <div class="group"><h2>En direct</h2>
          <p class="note">Ton téléphone suit en direct la tablette (ou le PC) : même morceau, même endroit, paroles et accords. Il sert aussi de télécommande.</p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="live">${icon('wifi')} Appareils en direct</button></div>
        </div>
        ${this.isAdmin && 'showDirectoryPicker' in window && !window.Capacitor?.isNativePlatform?.() && !/Android|iPhone|iPad/i.test(navigator.userAgent) ? `<div class="group"><h2>Mes enregistrements</h2>
          <p class="note">Choisis une fois un dossier de cet ordinateur (par exemple Musique › MusiMix) : toutes tes prises, y compris celles faites sur la tablette, y sont copiées toutes seules, un dossier par morceau, prêtes pour Cubase ou Audition.</p>
          <p data-r="takesdir" class="note"></p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="takes-choose">${icon('folder')} Choisir le dossier</button><button class="btn ghost" data-act="takes-now">Copier maintenant</button><button class="btn ghost" data-act="takes-forget">Oublier ce dossier</button></div></div>` : ''}
        ${!this.isAdmin ? `<div class="group"><h2>Inviter quelqu’un</h2>
          <p class="note">Tu peux ouvrir MusiMix à quelqu’un : il lui faut un compte Google (souvent son Gmail).</p>
          <form class="g-add" data-r="ginv"><input name="name" placeholder="Prénom" aria-label="Prénom"><input name="email" type="email" placeholder="son adresse Google" aria-label="Adresse e-mail" required><div class="ginv-groups" data-r="ginv-g" hidden></div><button class="btn primary small">Inviter</button></form>
          <p class="note" data-r="ginv-l"></p></div>
        <div class="group"><h2>Groupes</h2>
          <p class="note">Crée tes groupes (amis, groupe de musique…) pour partager un morceau avec tous d’un coup. Chacun peut être dans plusieurs groupes.</p>
          <div data-r="mygroups"></div>
          <form class="g-add" data-r="gnew"><input name="n" placeholder="Nom du nouveau groupe" aria-label="Nom du groupe" required maxlength="40"><button class="btn small">Créer</button></form></div>` : ''}
        ${this.isAdmin ? `<div class="group"><h2>Invités</h2>
          <p class="note">Les personnes à qui tu ouvres MusiMix, chacune avec son compte Google (ses morceaux restent dans son propre Drive). Suspends ou supprime un accès quand tu veux ; partage un morceau avec elles par le menu du morceau → <b>Partager avec…</b></p>
          <p class="note" data-r="guests-sum"></p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="guests">${icon('users')} Gérer les invités</button></div></div>` : ''}
        ${window.Capacitor?.isNativePlatform?.() ? '' : `<div class="group"><h2>Installer MusiMix</h2><p class="note">Pour l’ouvrir avec son icône, en plein écran : les étapes pour iPhone, Android et ordinateur. Tu peux aussi envoyer cette page à quelqu’un.</p><div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="install">${icon('download')} Voir les étapes</button><button class="btn ghost" data-act="install-copy">Copier le lien</button></div></div>`}
        <div class="group"><h2>Version</h2><p class="note" data-r="ver">…</p></div>
        <div class="group"><h2>Appli Android</h2>
          <p class="note">${window.Capacitor?.isNativePlatform?.() ? 'Tu utilises l’appli Android. Pour la mettre à jour, télécharge la dernière version et installe-la par-dessus (tes morceaux et réglages sont gardés).' : 'Pour une tablette ou un téléphone Android : MIDI plus fiable et lecture écran verrouillé. Facultatif : la version web suffit pour tout le reste.'}</p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="${APK_URL}" target="_blank" rel="noopener">${icon('download')} ${window.Capacitor?.isNativePlatform?.() ? 'Mettre à jour l’appli' : 'Télécharger l’appli (.apk)'}</a><button class="btn ghost" data-act="apk-copy">Copier le lien</button></div></div>
        <div class="group"><h2>Matériel</h2>
          <p class="note">Zoom R20, clavier MIDI, micro : vérifie ce que l’appareil voit, choisis le micro utilisé par MusiMix et copie un rapport en cas de souci.</p>
          <div class="row" style="display:flex;gap:8px;flex-wrap:wrap">${this.isAdmin ? `<button class="btn primary" data-act="myr20">${icon('mix')} Ma Zoom R20</button>` : `<a class="btn" href="guide-r20.html">${icon('info')} Guide son de la R20</a>`}<button class="btn" data-act="diag">${icon('tuner')} Tester mon matériel</button>${window.Capacitor?.isNativePlatform?.() && this.isAdmin ? `<button class="btn" data-act="inputs">${icon('mix')} Entrées de la R20 (vumètres)</button>` : ''}</div>
        </div>
        <div class="group"><h2>Stockage</h2>
          <p class="note">${est ? `${fmtBytes(est.usage)} utilisés sur cet appareil.` : ''} Les morceaux restent sur l’appareil, même hors ligne. Sans synchronisation : menu d’un morceau → Télécharger le pack, puis l’ouvrir dans MusiMix sur l’autre appareil.</p>
        </div>
        <div class="group"><h2>Raccourcis clavier</h2>
          <p class="note">Espace : lecture · ← → : 5 s · L : boucle · [ ] : vitesse · + − : transposer · M : métronome · F : mode scène · G : grille · Page suivante / précédente : pédale (partie ou morceau suivant)</p>
        </div>
      </main>`;
    this.settingsEl = el;
    this.mount(el);
    this.renderTakesDir(el);
    if (!this.isAdmin) { this.renderMyInvites(el); this.renderMyGroups(el); }
    (async () => {
      const b = el.querySelector('[data-r="ver"]'); if (!b) return;
      const site = APP_VERSION;
      let app = '';
      if (window.Capacitor?.isNativePlatform?.()) {
        try { const { Inputs } = await import('./native-audio.js'); const i = await Inputs.info(); app = i.ver ? ` · module audio de l’appli : ${i.ver}` : ' · <b>appli Android ancienne : mets-la à jour</b>'; } catch { app = ''; }
      }
      b.innerHTML = `Site : ${site}${app}`;
    })();
    if (this.isAdmin) import('./access.js').then(async (A) => { const d = await A.guestsDoc(); const b = el.querySelector('[data-r="guests-sum"]'); if (b) b.textContent = d.guests.length ? `${d.guests.length} invité${d.guests.length > 1 ? 's' : ''} · ${d.guests.filter((g) => g.status === 'suspended').length} suspendu${d.guests.filter((g) => g.status === 'suspended').length > 1 ? 's' : ''}` : 'Aucun invité pour l’instant.'; });
    const sync = () => {
      el.querySelectorAll('[data-g]').forEach((g) => g.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === (p[g.dataset.g] || ({ theme: 'auto', sepq: 'auto' }[g.dataset.g] || 'guitar')))));
      el.querySelector('[data-r="lat"]').textContent = `${p.latency || 0} ms`;
    };
    sync();
    const sy = this.sync;
    const showSync = () => {
      const box = el.querySelector('[data-r="sync"]');
      if (!box) return;
      const last = sy.lastSync ? new Date(sy.lastSync).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '';
      const txt = {
        off: 'Désactivée.',
        noconfig: 'Il manque l’identifiant Google (ci-dessous).',
        idle: `<b>Activée</b>${sy.email ? ' · ' + esc(sy.email) : ''}${last ? ' · dernière synchro : ' + last : ''}${sy.message ? '<br>' + esc(sy.message) : ''}`,
        syncing: `<b>${esc(sy.message || 'Synchronisation…')}</b>`,
        error: `<b>Problème :</b> ${esc(sy.message)}`,
        reconnect: sy.conf.noscope ? `<b>Accès au Drive manquant.</b> ${esc(sy.message)}` : `<b>En pause</b>${sy.email ? ' · ' + esc(sy.email) : ''} : la connexion Google a expiré.`,
      }[sy.state] || '';
      box.innerHTML = txt;
      el.querySelector('[data-r="sync-btns"]').innerHTML = !sy.enabled
        ? `<button class="btn primary" data-act="gconnect">${icon('sync')} Connecter Google Drive</button>`
        : `${sy.state === 'reconnect' ? `<button class="btn primary" data-act="gconnect">Reconnecter</button>` : `<button class="btn" data-act="gsync">${icon('sync')} Synchroniser maintenant</button>`}<button class="btn" data-act="gdisconnect">Déconnecter</button>`;
    };
    showSync();
    sy.addEventListener('change', showSync);
    const prevClose = this.view?.close;
    if (this.view) this.view.close = () => { sy.removeEventListener('change', showSync); prevClose?.(); };
    el.querySelector('[data-r="clientid"]').addEventListener('change', async (e) => { await this.setPref('gdriveClientId', e.target.value.trim()); if (sy.state === 'noconfig') sy.set('off'); toast('Identifiant enregistré'); });
    el.addEventListener('click', async (e) => {
      const v = e.target.closest('[data-v]');
      if (v) {
        const g = v.closest('[data-g]').dataset.g;
        await this.setPref(g, v.dataset.v);
        if (g === 'theme') this.applyTheme(v.dataset.v);
        sync();
      }
      const lat = e.target.closest('[data-lat]');
      if (lat) {
        p.latency = Math.max(0, Math.min(400, (p.latency || 0) + +lat.dataset.lat));
        await this.setPref('latency', p.latency);
        this.engine.userLatency = p.latency / 1000;
        sync();
      }
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (a === 'back') this.go('#/');
      if (a === 'gconnect') { try { await sy.connect(); } catch (err) { toast(explain(err), 6000); el.querySelector('[data-r="gid"]').open = true; } }
      if (a === 'gsync') sy.run();
      if (a === 'diag') import('./diag.js').then((m) => m.diagDialog(this));
      if (a === 'myr20') this.r20Dialog();
      if (a === 'inputs') import('./native-audio.js').then((m) => m.inputsDialog());
      if (a === 'guests') this.guestsDialog();
      if (a === 'apk-copy') { try { await navigator.clipboard.writeText(APK_URL); toast('Lien de l’appli copié'); } catch { toast(APK_URL, 8000); } }
      if (a === 'takes-choose' || a === 'takes-now' || a === 'takes-forget') {
        const F = await import('./folders.js');
        try {
          if (a === 'takes-choose') await F.chooseTakesDir();
          if (a === 'takes-forget') await F.forgetTakesDir();
          if (a !== 'takes-forget') await this.autoExportTakes({ request: true });
          if (a === 'takes-now' && !(await F.pendingTakes()).length) toast('Toutes tes prises sont déjà dans le dossier');
        } catch (err) { if (err.name !== 'AbortError') toast(explain(err), 6000); }
        this.renderTakesDir?.(el);
      }
      if (a === 'install') { const m = await import('./install.js'); const q = dialog(`<div class="dlg"><h2>Installer MusiMix</h2>${m.installHtml()}<div class="actions"><button class="btn primary" data-close="">Fermer</button></div></div>`); m.wireInstall(q.el, () => toast('MusiMix est installé', 5000)); }
      if (a === 'install-copy') { try { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/installer`); toast('Lien copié'); } catch { toast('Copie impossible'); } }
      if (a === 'live') this.liveDialog();
      if (a === 'sharelink') { if (!sy.enabled) toast('Connecte d’abord la synchronisation Google Drive', 5000); else this.shareDialog(); }
      if (a === 'gdisconnect' && (await confirmBox('Déconnecter Google Drive ?', 'Les morceaux restent sur cet appareil et dans ton Drive ; ils ne se synchroniseront plus ici.', { ok: 'Déconnecter' }))) sy.disconnect();
      if (a === 'studio') this.studioDialog();
    });
  }

  get isAdmin() { return this.role !== 'guest'; }

  /** Choix du moyen d'envoi d'une invitation : e-mail, WhatsApp, SMS, ou partage du téléphone. */
  async sendInvite(to, link, from) {
    const A = await import('./access.js');
    const box = () => d.el.querySelector('textarea').value;
    const d = dialog(`<div class="dlg"><h2>Envoyer l’invitation</h2><p class="note">À ${esc(to)}. Le message explique comment installer l’appli ; tu peux le modifier.</p>
      <textarea class="inv-txt" rows="9" aria-label="Message d’invitation">${esc(A.inviteText(to, link, from))}</textarea>
      <div class="inv-send"><button class="btn" data-s="mail">✉ E-mail</button><button class="btn" data-s="wa">WhatsApp</button><button class="btn" data-s="sms">SMS</button>${navigator.share ? '<button class="btn" data-s="share">Autre…</button>' : ''}<button class="btn ghost" data-s="copy">Copier le message</button></div>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`);
    d.el.addEventListener('click', async (e) => {
      const k = e.target.closest('[data-s]')?.dataset.s;
      if (!k) return;
      const txt = box(), plain = txt.replace(/\*/g, '');
      if (k === 'mail') location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent('Invitation à MusiMix')}&body=${encodeURIComponent(plain)}`;
      if (k === 'wa') window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, '_blank');
      if (k === 'sms') location.href = `sms:?&body=${encodeURIComponent(txt === A.inviteText(to, link, from) ? A.inviteShort(to, link, from) : plain)}`;
      if (k === 'share') navigator.share({ title: 'Invitation MusiMix', text: plain }).catch(() => {});
      if (k === 'copy') { try { await navigator.clipboard.writeText(txt); toast('Message copié'); } catch { toast('Copie impossible'); } }
    });
  }

  /** Invité : ses invitations. */
  async renderMyInvites(el) {
    const A = await import('./access.js');
    const box = el.querySelector('[data-r="ginv-l"]'), form = el.querySelector('[data-r="ginv"]');
    if (!box || !form) return;
    const list = A.myInvites();
    box.innerHTML = list.length ? `Tu as invité : ${list.map((x) => esc(x.name || x.email)).join(', ')}` : '';
    const gbox = form.querySelector('[data-r="ginv-g"]'), groups = await A.myGroups();
    if (gbox && groups.length && !gbox.childElementCount) {
      gbox.innerHTML = `<span class="note">L’ajouter aussi à ${groups.length > 1 ? 'tes groupes' : 'ton groupe'} :</span>${groups.map((g) => `<label class="check"><input type="checkbox" name="grp" value="${esc(g.id)}"> ${esc(g.n)}</label>`).join('')}`;
      gbox.hidden = false;
    }
    if (form._b) return;
    form._b = true;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form), email = String(f.get('email')).trim().toLowerCase(), name = String(f.get('name') || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast('Adresse e-mail invalide'); return; }
      const grp = f.getAll('grp').map(String);
      A.addMyInvite(email, name, grp);
      await A.addToOwnGroups(email, grp);
      // groupes créés par d'autres dont je fais partie : la personne y entre aussi (même si elle est déjà sur MusiMix)
      const own = new Set(A.ownGroups().map((x) => x.id)), h = await A.hashEmail(email);
      for (const gid of grp) if (!own.has(gid)) A.addToGroup(gid, h);
      A.sendReport({ force: true });
      const link = await A.guestInviteLink();
      form.reset();
      this.renderMyInvites(el);
      if (!link) { toast('Invitation enregistrée'); return; }
      const me = A.state().email || 'Un ami';
      this.sendInvite(email, link, name ? me.split('@')[0] : me.split('@')[0]);
    });
  }

  /** Invité : ses groupes (ceux qu'il a créés se modifient ici ; les autres sont affichés). */
  async renderMyGroups(el) {
    const A = await import('./access.js');
    const box = el.querySelector('[data-r="mygroups"]'), form = el.querySelector('[data-r="gnew"]');
    if (!box || !form) return;
    const dir = await A.directory();
    const name = (h) => (h === dir.me ? 'toi' : dir.people.find((p) => p.h === h)?.n || '…');
    const mine = dir.groups.filter((g) => g.mine), others = dir.groups.filter((g) => !g.mine && (g.m || []).includes(dir.me));
    box.innerHTML = (mine.map((g) => `<div class="g-mine" data-gid="${esc(g.id)}"><div class="g-mine-h"><b>${esc(g.n)}</b> <small class="note">${g.m.length} personne${g.m.length > 1 ? 's' : ''}</small>
        <button type="button" class="btn ghost small" data-gm="ren">Renommer</button><button type="button" class="btn ghost small" data-gm="del">Supprimer</button></div>
        <div class="g-grp">${dir.people.filter((p) => p.h !== dir.me).map((p) => `<label class="check small"><input type="checkbox" data-gp="${esc(p.h)}" ${g.m.includes(p.h) ? 'checked' : ''}> ${esc(p.n)}</label>`).join('') || '<span class="note">Personne d’autre pour l’instant.</span>'}</div></div>`).join('')
      + (others.length ? `<p class="note">Tu fais aussi partie de ces groupes : tu peux y ajouter quelqu’un (seul le créateur du groupe peut en retirer).</p>${others.map((g) => { const pend = A.groupAdds().filter((x) => x.g === g.id).map((x) => x.h); return `<div class="g-mine" data-ogid="${esc(g.id)}"><div class="g-mine-h"><b>${esc(g.n)}</b> <small class="note">${g.m.length} personne${g.m.length > 1 ? 's' : ''}</small></div>
        <div class="g-grp">${dir.people.filter((p) => p.h !== dir.me).map((p) => { const inG = g.m.includes(p.h), asked = pend.includes(p.h); return `<label class="check small"><input type="checkbox" data-ogp="${esc(p.h)}" ${inG || asked ? 'checked disabled' : ''}> ${esc(p.n)}${asked && !inG ? ' <small class="note">(ajout en cours)</small>' : ''}</label>`; }).join('') || '<span class="note">Personne d’autre pour l’instant.</span>'}</div></div>`; }).join('')}` : '')) || '<p class="note">Aucun groupe pour l’instant.</p>';
    if (form._b) return;
    form._b = true;
    const changed = () => { A.sendReport({ force: true }); this.renderMyGroups(el); };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const n = String(new FormData(form).get('n') || '').trim();
      if (!n) return;
      await A.putOwnGroup({ n, m: [] });
      form.reset(); toast(`Groupe « ${n} » créé : coche ses membres`); changed();
    });
    box.addEventListener('change', async (e) => {
      const ocb = e.target.closest('[data-ogp]');
      if (ocb && ocb.checked) {
        const gid = ocb.closest('[data-ogid]').dataset.ogid, nm = ocb.closest('label').textContent.trim();
        if (!(await confirmBox('Ajouter au groupe ?', `${nm} recevra tout ce qui est partagé avec ce groupe.`, { ok: 'Ajouter' }))) { ocb.checked = false; return; }
        A.addToGroup(gid, ocb.dataset.ogp); toast('Ajout envoyé : il sera pris en compte à la prochaine synchro', 5000); changed(); return;
      }
      const cb = e.target.closest('[data-gp]'); if (!cb) return;
      const g = A.ownGroups().find((x) => x.id === cb.closest('[data-gid]').dataset.gid); if (!g) return;
      g.m = cb.checked ? [...new Set([...g.m, cb.dataset.gp])] : g.m.filter((h) => h !== cb.dataset.gp);
      await A.putOwnGroup(g); changed();
    });
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-gm]'); if (!b) return;
      const g = A.ownGroups().find((x) => x.id === b.closest('[data-gid]').dataset.gid); if (!g) return;
      if (b.dataset.gm === 'del') {
        if (!(await confirmBox('Supprimer ce groupe ?', `Le groupe « ${g.n} » disparaît pour tout le monde.`, { ok: 'Supprimer', danger: true }))) return;
        A.deleteOwnGroup(g.id); changed();
      } else {
        const d = dialog(`<form class="dlg"><h2>Renommer le groupe</h2><input name="n" maxlength="40" required value="${esc(g.n)}" style="font:inherit;padding:10px 14px;border:1px solid var(--line);border-radius:12px"><div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">Renommer</button></div></form>`);
        d.el.querySelector('form').addEventListener('submit', async (ev) => { ev.preventDefault(); const n = String(new FormData(ev.target).get('n') || '').trim(); d.close(); if (n) { g.n = n; await A.putOwnGroup(g); changed(); } });
      }
    });
  }

  // ─────────────────────────────────────────────────────── invités (administrateur) ──

  async guestsDialog() {
    const A = await import('./access.js');
    const doc = await A.guestsDoc();
    const sy = this.sync;
    const uidS = () => Math.random().toString(36).slice(2, 10);
    const d = dialog(`<div class="dlg guests-d">
      <h2>Invités</h2>
      <div data-r="link"></div>
      <h3 class="prep-h">Ajouter un invité</h3>
      <form class="g-add" data-r="add"><input name="name" placeholder="Prénom Nom" aria-label="Nom" required><input name="email" type="email" placeholder="adresse Gmail" aria-label="Adresse e-mail" required><button class="btn primary small">Ajouter</button></form>
      <h3 class="prep-h">Groupes</h3>
      <div data-r="groups"></div>
      <form class="g-add" data-r="addgroup"><input name="g" placeholder="Nouveau groupe (ex. Mon groupe, Élèves)" aria-label="Nom du groupe" required><button class="btn small">Créer</button></form>
      <h3 class="prep-h">Réglages</h3>
      <label class="check"><input type="checkbox" data-opt="guestInvites" ${doc.guestInvites !== false ? 'checked' : ''}> Mes invités peuvent inviter d’autres personnes</label>
      <label class="check"><input type="checkbox" data-opt="autoAccept" ${doc.autoAccept !== false ? 'checked' : ''}> Accepter d’office les personnes qu’ils invitent (sinon : à valider ici)</label>
      <h3 class="prep-h">Liste</h3>
      <div data-r="list"></div>
      <p class="note">Une suspension prend effet à la prochaine ouverture de MusiMix chez l’invité (au plus tard 7 jours s’il reste hors ligne). Tes changements partent à la prochaine synchro.</p>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`, { cls: 'guests-dlg' });
    const el = d.el;
    const render = () => {
      const link = sy.inviteLink();
      el.querySelector('[data-r="link"]').innerHTML = !sy.enabled ? '<p class="callout">Connecte d’abord la synchronisation Google Drive : la liste des invités passe par ton Drive.</p>'
        : link ? `<p class="note">Envoie ce <b>lien d’invitation</b> à chaque invité (le même pour tous) : il l’ouvre une fois, puis se connecte avec son compte Google.</p><div class="g-link"><input readonly value="${esc(link)}" data-r="lk"><button class="btn small" data-g="copy">Copier</button>${navigator.share ? '<button class="btn small" data-g="send">Envoyer…</button>' : ''}</div>`
          : '<p class="note">Le lien d’invitation apparaîtra après la prochaine synchro (quelques secondes après avoir ajouté un invité).</p>';
      el.querySelector('[data-r="groups"]').innerHTML = doc.groups.length ? `<div class="g-chips">${doc.groups.map((g) => `<span class="g-chip">${esc(g.name)}${g.owner ? ` <small class="note">de ${esc(doc.guests.find((x) => x.id === g.owner)?.name || 'un invité')}</small>` : ''} <small>${doc.guests.filter((x) => (x.groups || []).includes(g.id)).length}</small><button type="button" data-gdel="${g.id}" aria-label="Supprimer le groupe ${esc(g.name)}">×</button></span>`).join('')}</div>` : '<p class="note">Aucun groupe.</p>';
      const when = (t) => { if (!t) return 'jamais connecté'; const d = (Date.now() - t) / 864e5; return d < 1 / 24 ? 'à l’instant' : d < 1 ? `il y a ${Math.round(d * 24)} h` : d < 2 ? 'hier' : `il y a ${Math.round(d)} jours`; };
      const by = (g) => (g.by ? doc.guests.find((x) => x.id === g.by)?.name || 'un invité' : null);
      const order = [...doc.guests].sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0) || (b.seen || 0) - (a.seen || 0));
      el.querySelector('[data-r="list"]').innerHTML = doc.guests.length ? `<ul class="g-list">${order.map((g) => `<li data-id="${g.id}" class="${g.status === 'suspended' ? 'off' : ''}${g.status === 'pending' ? ' wait' : ''}">
          <div class="g-who"><b>${esc(g.name || g.email)}</b><small>${esc(g.email)}${g.status === 'suspended' ? ' · <b>suspendu</b>' : ''}${g.status === 'pending' ? ' · <b>demande en attente</b>' : ''}</small>
            <small>${when(g.seen)}${g.app ? ` · ${esc(g.app)}` : ''}${by(g) ? ` · invité par ${esc(by(g))}` : ''}</small></div>
          <div class="g-grp">${doc.groups.map((x) => `<label class="check small"><input type="checkbox" data-gg="${x.id}" ${(g.groups || []).includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('')}</div>
          <div class="g-acts">${g.status === 'pending' ? `<button class="btn small primary" data-g="accept">Accepter</button><button class="btn small ghost danger" data-g="del">Refuser</button>` : `<button class="btn small ghost" data-g="mail" title="Envoyer l’invitation (e-mail, WhatsApp, SMS)">✉ Inviter</button><button class="btn small" data-g="toggle">${g.status === 'suspended' ? 'Réactiver' : 'Suspendre'}</button><button class="btn small ghost danger" data-g="del">Supprimer</button>`}</div></li>`).join('')}</ul>` : '<p class="note">Aucun invité pour l’instant.</p>';
    };
    const commit = async () => { await A.saveGuestsDoc(doc); render(); sy.run(); };
    render();
    el.querySelector('[data-r="add"]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target), email = String(f.get('email')).trim().toLowerCase(), name = String(f.get('name')).trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast('Adresse e-mail invalide'); return; }
      if (A.isAdminEmail(email)) { toast('C’est ton adresse d’administrateur'); return; }
      if (doc.guests.some((g) => g.email === email)) { toast('Cet invité est déjà dans la liste'); return; }
      const h = await A.hashEmail(email);
      doc.removed = (doc.removed || []).filter((x) => x !== h); // réintégré à la main
      doc.guests.push({ id: uidS(), name, email, hash: h, groups: [], status: 'active', at: Date.now() });
      e.target.reset();
      await commit();
      if (sy.inviteLink()) this.sendInvite(email, sy.inviteLink());
      else toast(`${name || email} ajouté : son invitation pourra partir après la prochaine synchro (bouton ✉ dans la liste)`, 6000);
    });
    el.querySelector('[data-r="addgroup"]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = String(new FormData(e.target).get('g')).trim();
      if (!name) return;
      doc.groups.push({ id: uidS(), name });
      e.target.reset();
      await commit();
    });
    el.addEventListener('change', async (e) => {
      const op = e.target.closest('[data-opt]');
      if (op) { doc[op.dataset.opt] = op.checked; await commit(); return; }
      const cb = e.target.closest('[data-gg]');
      if (!cb) return;
      const g = doc.guests.find((x) => x.id === cb.closest('li').dataset.id);
      g.groups = cb.checked ? [...new Set([...(g.groups || []), cb.dataset.gg])] : (g.groups || []).filter((x) => x !== cb.dataset.gg);
      await commit();
    });
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-g], [data-gdel]');
      if (!b) return;
      if (b.dataset.gdel) {
        const gr = doc.groups.find((x) => x.id === b.dataset.gdel);
        if (!(await confirmBox('Supprimer ce groupe ?', `Le groupe « ${gr.name} » disparaît ; les morceaux partagés seulement par ce groupe ne seront plus partagés à ses membres.`, { ok: 'Supprimer', danger: true }))) return;
        doc.groups = doc.groups.filter((x) => x.id !== gr.id);
        for (const g of doc.guests) g.groups = (g.groups || []).filter((x) => x !== gr.id);
        if (gr.owner) doc.removedGroups = [...new Set([...(doc.removedGroups || []), gr.id])];
        await commit();
        return;
      }
      const k = b.dataset.g;
      if (k === 'copy') { try { await navigator.clipboard.writeText(sy.inviteLink()); toast('Lien copié'); } catch { el.querySelector('[data-r="lk"]').select(); toast('Sélectionné : fais Copier'); } return; }
      if (k === 'send') { navigator.share({ title: 'Invitation MusiMix', text: (await import('./access.js')).inviteText('', sy.inviteLink(), 'Gabriel', { bold: false }) }).catch(() => {}); return; }
      const li = b.closest('li[data-id]');
      const g = doc.guests.find((x) => x.id === li?.dataset.id);
      if (!g) return;
      if (k === 'mail') { if (!sy.inviteLink()) { toast('Le lien arrive à la prochaine synchro : réessaie dans quelques secondes'); return; } this.sendInvite(g.email, sy.inviteLink()); return; }
      if (k === 'accept') { g.status = 'active'; await commit(); toast(`${g.name || g.email} : accès accepté`); return; }
      if (k === 'toggle') { g.status = g.status === 'suspended' ? 'active' : 'suspended'; await commit(); toast(g.status === 'suspended' ? `${g.name || g.email} : accès suspendu` : `${g.name || g.email} : accès rétabli`); }
      if (k === 'del') {
        if (!(await confirmBox(g.status === 'pending' ? 'Refuser cette demande ?' : 'Supprimer cet invité ?', `${g.name || g.email} n’aura plus accès à MusiMix, même si un autre invité l’invite à nouveau (tu pourras le réintégrer en l’ajoutant toi-même). Ses propres morceaux restent dans son Drive ; ceux que tu lui partageais disparaissent de chez lui.`, { ok: g.status === 'pending' ? 'Refuser' : 'Supprimer', danger: true }))) return;
        doc.guests = doc.guests.filter((x) => x.id !== g.id);
        doc.removed = [...new Set([...(doc.removed || []), g.hash || (await A.hashEmail(g.email))])];
        await commit();
      }
    });
    sy.run();
    const onCh = () => render();
    sy.addEventListener('change', onCh);
    d.done.then(() => sy.removeEventListener('change', onCh));
  }

  /** Partager un morceau avec des invités ou des groupes (cases à cocher). */
  async shareWithDialog(song, opts) {
    const A = await import('./access.js');
    opts = shareKind(song, opts);
    if (!this.isAdmin) return this.guestShareDialog(song, A, opts);
    const doc = await A.guestsDoc();
    if (!doc.guests.length) { if (await confirmBox('Aucun invité', 'Ajoute d’abord tes invités (Réglages → Invités).', { ok: 'Ouvrir les invités' })) this.guestsDialog(); return; }
    const w = song.sharedWith || { guests: [], groups: [] };
    const d = dialog(`<form method="dialog" class="dlg sw-d"><h2>Partager « ${esc(opts.title)} »</h2>
      <p class="note">${opts.what} arrive tout seul chez les personnes cochées ; décoche pour le retirer de chez elles. Toi seul peux le modifier ; les autres peuvent en faire leur propre version. Un nouveau membre d’un groupe reçoit d’office tout ce qui est partagé avec ce groupe.</p>
      ${doc.groups.length ? `<h3 class="prep-h">Groupes</h3><div class="sw-l">${doc.groups.map((g) => `<label class="check"><input type="checkbox" name="gr" value="${g.id}" ${(w.groups || []).includes(g.id) ? 'checked' : ''}> ${esc(g.name)} <small class="note">(${doc.guests.filter((x) => (x.groups || []).includes(g.id)).length})</small></label>`).join('')}</div>` : ''}
      <h3 class="prep-h">Invités</h3><div class="sw-l">${doc.guests.map((g) => `<label class="check"><input type="checkbox" name="gu" value="${g.id}" ${(w.guests || []).includes(g.id) ? 'checked' : ''}> ${esc(g.name || g.email)}${g.status === 'suspended' ? ' <small class="note">(suspendu)</small>' : ''}</label>`).join('')}</div>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Enregistrer</button></div></form>`);
    const form = d.el.querySelector('form');
    if ((await d.done) !== 'ok') return;
    const fd = new FormData(form);
    const fresh = await opts.load();
    fresh.sharedWith = { guests: fd.getAll('gu'), groups: fd.getAll('gr') };
    if (!fresh.sharedWith.guests.length && !fresh.sharedWith.groups.length) delete fresh.sharedWith;
    await opts.store(fresh);
    Object.assign(song, { sharedWith: fresh.sharedWith, updatedAt: fresh.updatedAt });
    const n = A.recipients(fresh, doc).length;
    toast(n ? `Partagé avec ${n} personne${n > 1 ? 's' : ''} : ça part à la prochaine synchro` : 'Plus partagé avec tes invités', 5000);
    this.sync.run();
  }

  /** Invité : partager un morceau avec d'autres invités ou un groupe (annuaire publié par l'administrateur). */
  async guestShareDialog(song, A, opts = shareKind(song)) {
    const dir = await A.directory();
    const people = dir.people.filter((p) => p.h !== dir.me).sort((a, b) => (b.admin ? 1 : 0) - (a.admin ? 1 : 0) || a.n.localeCompare(b.n, 'fr'));
    if (!people.length) { toast('Personne d’autre pour l’instant : invite quelqu’un dans les Réglages', 5000); return; }
    const w = song.sharedWith || {};
    const d = dialog(`<form method="dialog" class="dlg sw-d"><h2>Partager « ${esc(opts.title)} »</h2>
      <p class="note">${opts.what} arrive tout seul chez les personnes cochées, à leur prochaine ouverture de MusiMix. Décoche pour le retirer de chez elles. Toi seul peux le modifier ; les autres peuvent en faire leur propre version.</p>
      ${dir.groups.length ? `<h3 class="prep-h">Groupes</h3><div class="sw-l">${dir.groups.map((g) => `<label class="check"><input type="checkbox" name="gr" value="${esc(g.id)}" ${(w.groups || []).includes(g.id) ? 'checked' : ''}> ${esc(g.n)} <small class="note">(${g.m.length})</small></label>`).join('')}</div>` : ''}
      <h3 class="prep-h">Personnes</h3><div class="sw-l">${people.map((p) => `<label class="check"><input type="checkbox" name="pe" value="${esc(p.h)}" ${(w.people || []).includes(p.h) ? 'checked' : ''}> ${esc(p.n)}</label>`).join('')}</div>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Enregistrer</button></div></form>`);
    const form = d.el.querySelector('form');
    if ((await d.done) !== 'ok') return;
    const fd = new FormData(form);
    const fresh = await opts.load();
    fresh.sharedWith = { people: fd.getAll('pe'), groups: fd.getAll('gr') };
    if (!fresh.sharedWith.people.length && !fresh.sharedWith.groups.length) delete fresh.sharedWith;
    await opts.store(fresh);
    Object.assign(song, { sharedWith: fresh.sharedWith, updatedAt: fresh.updatedAt });
    const n = A.recipientHashes(fresh, dir).length;
    if (n && !this.sync.enabled) { toast('Connecte d’abord Google Drive (Réglages) : le partage passe par ton Drive', 6000); return; }
    toast(n ? `Partagé avec ${n} personne${n > 1 ? 's' : ''} : ça part tout de suite` : 'Plus partagé', 5000);
    this.sync.run();
  }

  /** Aide : écrire à Gabriel (invité) ; l'administrateur voit les messages reçus. */
  async contactDialog() {
    const A = await import('./access.js');
    if (this.isAdmin) return this.messagesDialog(A);
    const d = dialog(`<form method="dialog" class="dlg contact-d"><h2>Écrire à Gabriel</h2>
      <p class="note">Un souci, une question, une idée ? Ton message arrive directement dans son MusiMix, avec ton adresse pour qu’il te réponde.</p>
      <div class="seg" data-r="kind"><button type="button" class="on" data-k="probleme">Un problème</button><button type="button" data-k="question">Une question</button><button type="button" data-k="idee">Une idée</button></div>
      <label class="field">Ton message<textarea name="t" rows="6" placeholder="Explique ce qui se passe : sur quel morceau, ce que tu as touché, ce que tu voyais…"></textarea></label>
      <label class="check"><input type="checkbox" name="song" ${this.view?.song ? 'checked' : ''} ${this.view?.song ? '' : 'disabled'}> Joindre le nom du morceau ouvert${this.view?.song ? ` (« ${esc(this.view.song.title || '')} »)` : ''}</label>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Envoyer</button></div></form>`, {
      onOpen: (el) => el.querySelector('[data-r="kind"]').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; el.querySelectorAll('[data-k]').forEach((x) => x.classList.toggle('on', x === b)); }),
    });
    const ok = await d.done;
    const t = d.el.querySelector('textarea').value.trim();
    if (ok !== 'ok') return;
    if (!t) { toast('Le message est vide'); return; }
    const kind = d.el.querySelector('[data-k].on')?.dataset.k || 'probleme';
    const songT = d.el.querySelector('[name="song"]').checked && this.view?.song ? `\n\n[Morceau : ${this.view.song.title || ''}${this.view.song.artist ? ' – ' + this.view.song.artist : ''}]` : '';
    await A.sendMessage(t + songT, kind);
    toast('Message envoyé à Gabriel. Merci !', 4000);
    if (this.sync.enabled) this.sync.run();
  }

  /** Administrateur : messages des invités. */
  async messagesDialog(A) {
    A ||= await import('./access.js');
    const doc = await A.guestsDoc();
    const ms = doc.messages || [];
    const K = { probleme: 'Problème', question: 'Question', idee: 'Idée' };
    const when = (t) => new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const d = dialog(`<div class="dlg msgs-d"><h2>Messages des invités</h2>
      ${ms.length ? `<ul class="msgs">${ms.map((m) => `<li class="${m.unread ? 'unread' : ''}"><div class="msg-h"><b>${esc(m.name || '')}</b><span class="pst ${m.kind === 'probleme' ? 'todo' : m.kind === 'idee' ? 'ok' : 'check'}">${K[m.kind] || 'Message'}</span><small class="note">${when(m.at)}</small></div>
        <p>${esc(m.text).replace(/\n/g, '<br>')}</p>
        <div class="msg-a">${m.email ? `<a class="btn small" href="mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent('MusiMix : ta ' + (K[m.kind] || 'demande').toLowerCase())}&body=${encodeURIComponent('Bonjour,\n\n\n\n> ' + m.text.split('\n').join('\n> '))}">Répondre par mail</a>` : ''}<button type="button" class="btn small ghost" data-del="${esc(m.id)}">Supprimer</button></div></li>`).join('')}</ul>` : '<p class="note">Aucun message pour l’instant. Tes invités peuvent t’écrire depuis Aide → Écrire à Gabriel.</p>'}
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`);
    d.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const doc2 = await A.guestsDoc();
      doc2.messages = (doc2.messages || []).filter((m) => m.id !== b.dataset.del);
      await A.saveGuestsDoc(doc2);
      b.closest('li').remove();
      this.sync.run();
    });
    if (ms.some((m) => m.unread)) { ms.forEach((m) => { delete m.unread; }); await A.saveGuestsDoc(doc); this.msgBadge(0); this.sync.run(); }
  }

  /** Pastille « messages » (administrateur). */
  msgBadge(n) {
    document.documentElement.dataset.msgs = n || '';
    document.querySelectorAll('[data-r="msg-n"]').forEach((x) => { x.textContent = n ? String(n) : ''; x.hidden = !n; });
  }

  /** Porte d'entrée : connexion Google, ou message si l'accès n'est pas (ou plus) ouvert. */
  async gate(acc) {
    const A0 = await import('./access.js');
    const email = acc.email ? `<b>${esc(acc.email)}</b>` : '';
    const msg = {
      login: ['MusiMix est sur invitation', 'Connecte-toi avec le compte Google que tu as donné à Gabriel. Tes morceaux seront rangés dans ton propre Google Drive.'],
      noinvite: ['Il manque ton lien d’invitation', `Tu es connecté avec ${email}. Ouvre le lien d’invitation que Gabriel t’a envoyé, sur cet appareil.`],
      unknown: ['Pas encore invité', `L’adresse ${email} n’est pas dans la liste des invités. Demande à Gabriel de l’ajouter, ou connecte-toi avec une autre adresse.`],
      pending: ['Demande envoyée', `Gabriel doit valider l’accès de ${email}. Reviens un peu plus tard (ou touche Réessayer).`],
      suspended: ['Accès suspendu', `L’accès de ${email} à MusiMix est suspendu. Contacte Gabriel.`],
      offline: ['Connexion nécessaire', 'MusiMix doit vérifier ton accès en ligne (au moins une fois tous les 7 jours). Connecte-toi à Internet puis réessaie.'],
    }[acc.why] || ['Accès impossible', ''];
    // invitation ouverte dans un navigateur : d'abord installer l'appli, ensuite se connecter
    const Ins = await import('./install.js'), guide = acc.why === 'login' && !!A0.state().invite && !Ins.installed(), ios = Ins.where().os === 'ios';
    if (guide) Ins.keepInviteForIos();
    const el = document.createElement('section');
    el.className = 'view gate-view';
    el.innerHTML = guide ? `<main class="gate"><img src="assets/icons/icon-192.png" alt="" class="gate-logo"><h1>Bienvenue sur MusiMix</h1><p>Tu es invité. Il reste deux étapes, une minute en tout.</p>
      <section class="ins-card"><h2><b>1</b> Installe l’appli</h2>${Ins.installHtml()}</section>
      <section class="ins-card"><h2><b>2</b> Connecte-toi</h2><p data-r="ins-2">${ios ? 'Fais-le dans l’appli que tu viens d’installer, pas ici : touche' : 'Touche'} « Se connecter avec Google » et choisis l’adresse que tu as donnée à la personne qui t’invite. Laisse la case Google Drive cochée : tes morceaux seront rangés dans ton propre Drive.</p>
      <p class="note">Si Google affiche « application non validée » : Paramètres avancés → Accéder à MusiMix.</p>
      <button class="btn${ios ? ' ghost' : ' primary'}" data-g="login">${ios ? 'Continuer ici sans installer' : 'Se connecter avec Google'}</button></section></main>` : `<main class="gate"><img src="assets/icons/icon-192.png" alt="" class="gate-logo"><h1>${msg[0]}</h1><p>${msg[1]}</p>
      <div class="gate-acts">${acc.why === 'login' ? `<button class="btn primary" data-g="login">Se connecter avec Google</button>` : ''}
      ${acc.why === 'unknown' || acc.why === 'noinvite' || acc.why === 'suspended' ? `<button class="btn" data-g="other">Changer de compte Google</button>` : ''}
      ${acc.why !== 'login' ? `<button class="btn ghost" data-g="retry">Réessayer</button>` : ''}</div>
      ${(acc.why === 'login' || acc.why === 'noinvite') && !A0.state().invite ? `<form class="gate-inv" data-g-form><p class="note">Colle ici le lien d’invitation que tu as reçu :</p><input name="l" placeholder="https://musimix-app.github.io/#/invite/…" aria-label="Lien d’invitation"><button class="btn small">Valider le lien</button></form>` : ''}</main>`;
    this.mount(el);
    if (guide) Ins.wireInstall(el, () => { toast('MusiMix est installé : ouvre-le avec sa nouvelle icône, ou connecte-toi ici', 8000); });
    el.addEventListener('click', async (e) => {
      const g = e.target.closest('[data-g]')?.dataset.g;
      if (g === 'login') { try { await this.sync.connect(); } catch (err) { toast(explain(err), 6000); } }
      if (g === 'other') { this.sync.disconnect(); try { await this.sync.connect(); } catch (err) { toast(explain(err), 6000); } }
      if (g === 'retry') location.reload();
    });
    el.querySelector('[data-g-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const m = String(new FormData(e.target).get('l') || '').match(/invite\/([\w-]+)(?:\/([0-9a-f]{32}))?/);
      if (!m) { toast('Ce n’est pas un lien d’invitation MusiMix'); return; }
      A0.rememberInvite(m[1], m[2] || null);
      toast('Lien d’invitation enregistré');
      location.reload();
    });
  }

  /** Bouton « Actualiser » : synchro, nouvelle version de l'appli, puis rechargement de la page. */
  async refresh() {
    if (this._refreshing) return;
    if (this.view?.leave && !(await this.view.leave())) return;
    this._refreshing = true;
    toast('Actualisation…', 20000);
    const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
    try {
      if (this.sync?.enabled) await within(this.sync.run(), 20000);
      await within(import('./views/shared.js').then((m) => m.checkShares({ force: true })), 30000);
      const reg = await navigator.serviceWorker?.getRegistration?.();
      if (reg) await within(reg.update().catch(() => {}), 6000);
    } catch (e) { console.warn('[actualiser]', e); }
    if (this.view?.dirty !== undefined) this.view.dirty = false;
    location.reload();
  }

  async renderTakesDir(el) {
    const box = el?.querySelector('[data-r="takesdir"]');
    if (!box) return;
    const F = await import('./folders.js');
    const d = await F.takesDir();
    const left = d ? (await F.pendingTakes()).length : 0;
    box.innerHTML = d ? `Dossier : <b>${esc(d.name)}</b>${left ? ` · ${left} prise${left > 1 ? 's' : ''} à copier` : ' · tout est copié'}` : 'Aucun dossier choisi pour l’instant.';
    el.querySelector('[data-act="takes-now"]').hidden = !d;
    el.querySelector('[data-act="takes-forget"]').hidden = !d;
  }

  /** Copie les nouvelles prises dans le dossier choisi sur cet ordinateur (sans rien demander si l'accès est déjà donné). */
  async autoExportTakes({ request = false } = {}) {
    const F = await import('./folders.js');
    if (!F.supported()) return;
    try {
      const r = await F.exportTakes({ request });
      this.takesNeed = r.need || 0;
      if (r.n) toast(`${r.n} prise${r.n > 1 ? 's' : ''} copiée${r.n > 1 ? 's' : ''} dans « ${(await F.takesDir())?.name} »`, 5000);
      this.dispatchEvent(new Event('takes'));
    } catch (e) { console.warn('[enregistrements]', e); if (request) toast(`Copie impossible : ${explain(e)}`, 6000); }
  }

  registerSW() {
    // nouvelle version : rechargement automatique dès que rien n'est en cours (lecture, séparation, calage…)
    import('./swupdate.js').then(({ autoUpdate }) => autoUpdate({
      canReload: () => !this.engine?.playing && !this.jobs.size && !document.getElementById('busy') && !document.querySelector('dialog[open]') && !this.app?.recording,
      notify: () => toast('Nouvelle version prête : elle s’installera dès la fin de ce que tu fais.', 5000),
    }));
  }
}

function stepLabel(step) {
  return {
    queued: 'En attente…', convert: 'Lecture du fichier…', vocals: 'Séparation de la voix…', instruments: 'Séparation des instruments…',
    lyrics: 'Synchronisation des paroles…', transcribe: 'Transcription des paroles…', chords: 'Recherche des accords…', beats: 'Tempo et mesures…', pack: 'Finalisation…',
  }[step] || '';
}

function fmtBytes(n) {
  if (!n) return '0 Mo';
  return n > 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + ' Go' : Math.round(n / 1e6) + ' Mo';
}

async function filesFromDrop(dt) {
  const items = [...(dt.items || [])];
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...(dt.files || [])];
  const out = [];
  const walk = async (entry) => {
    if (entry.isFile) out.push(await new Promise((res, rej) => entry.file(res, rej)));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do { batch = await new Promise((res) => reader.readEntries(res, () => res([]))); for (const e of batch) await walk(e); } while (batch.length);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

showVersionInTitle();
/** Administrateur : les messages d'aide des invités arrivent en direct (sans attendre la synchro du Drive). */
App.prototype.listenReports = async function () {
  if (this._repES) return;
  const A = await import('./access.js');
  const doc = await A.guestsDoc();
  if (!doc.topic) { setTimeout(() => { this._repES = null; this.listenReports(); }, 60000); this._repES = 1; return; }
  let t = null;
  const pull = async () => {
    const d = await A.guestsDoc();
    if (await A.readReports(d)) { await A.saveGuestsDoc(d); this.sync.dispatchEvent(new Event('messages')); }
  };
  try {
    this._repES = new EventSource(`https://ntfy.sh/${doc.topic}/sse`);
    this._repES.onmessage = () => { clearTimeout(t); t = setTimeout(() => pull().catch((e) => console.warn('[aide]', e)), 400); };
  } catch (e) { console.warn('[aide] direct', e); }
};

/** Ce qu'on partage : un morceau (par défaut) ou une composition (opts.compo). */
function shareKind(item, opts = {}) {
  if (opts.load) return opts;
  if (opts.compo) return {
    title: item.name || 'Composition', what: 'La composition (grille d’accords, rythmes, doigtés)',
    load: async () => ((await db.allCompos()) || []).find((x) => x.id === item.id) || item,
    store: async (fresh) => { fresh.updatedAt = Date.now(); const l = (await db.allCompos()) || []; const i = l.findIndex((x) => x.id === fresh.id); if (i >= 0) l[i] = fresh; else l.unshift(fresh); await db.putCompos(l); },
  };
  return { title: item.title || 'Sans titre', what: 'Le morceau (paroles, accords, pistes)', load: () => db.getSong(item.id), store: (fresh) => db.putSong(fresh) };
}

const app = new App();
window.musimix = app;
app.start();

export { newSong, STEM_KINDS, parseSheet, docFromSongJson, fillLineEnds };
