// MusiMix — écran Messages : liste des discussions + discussion (bulles, réponses, réactions,
// pièces jointes : photos, vidéos, sons, documents ; émojis ; « écrit… » ; « Vu »).

import { esc, icon, toast, dialog, confirmBox, openMenu } from '../ui.js';
import { directConv, isGroupConv } from '../chat.js';

const REACT = ['❤️', '👍', '😂', '😮', '😢', '🙏', '🔥', '🎶'];
const EMOJI = {
  '😀': '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖',
  '👍': '👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 🦾 👀 👁️ 👂 👃 🧠 🫶 💃 🕺 🧑‍🎤 👨‍🎤 👩‍🎤 🙋 🙆 🙅 🤷 🤦 🙇',
  '❤️': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ✨ ⭐ 🌟 💫 🔥 💥 💯 ✅ ❌ ❗ ❓ ‼️ ⁉️ 💤 💬 💭 🗯️ ♻️ ⚠️ 🔔 🔕',
  '🎶': '🎵 🎶 🎼 🎤 🎧 🎷 🎸 🎹 🎺 🎻 🪕 🥁 🪘 🪗 📯 🎙️ 📻 🔊 🔉 🔈 🔇 💿 📀 🎬 🎭 🎪 🎟️ 🎫 🏆 🥇',
  '🍕': '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🥕 🌽 🥐 🥖 🧀 🥚 🍳 🥞 🥓 🍔 🍟 🍕 🌭 🥪 🌮 🌯 🥗 🍝 🍜 🍣 🍱 🍰 🎂 🧁 🍫 🍬 🍭 🍩 🍪 ☕ 🍵 🧃 🥤 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🍾',
  '⚽': '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 ⛳ 🏹 🎣 🥊 🥋 ⛸️ 🎿 🏂 🏋️ 🤸 🚴 🏊 🧘 🎮 🕹️ 🎲 🧩 🎯 🎳 🎨 🧶 📸 📷 🎥 📺 💻 📱 ⌚ 💡 🔦 📚 📖 ✏️ 📝 📎 📌 📅 🗓️ ⏰ 🎁 🎈 🎉 🎊',
  '🌍': '🌍 🌎 🌏 🗺️ 🏔️ ⛰️ 🌋 🏕️ 🏖️ 🏝️ 🏠 🏡 🏢 🏥 🏫 ⛪ 🏰 🗼 🗽 🌉 🎡 🎢 🚗 🚕 🚌 🚑 🚒 🚲 🛴 🏍️ ✈️ 🚀 🚂 ⛵ 🚢 ☀️ 🌤️ ⛅ 🌧️ ⛈️ 🌩️ ❄️ ☃️ 🌈 ☔ 🌊 🌙 🌸 🌹 🌻 🌷 🌲 🌴 🍀 🍁 🍂 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦄 🐝 🦋 🐢 🐬 🐳',
};
const LABELS = { '😀': 'Smileys', '👍': 'Gestes', '❤️': 'Cœurs & symboles', '🎶': 'Musique', '🍕': 'À table', '⚽': 'Loisirs', '🌍': 'Voyage & nature' };

const COLORS = ['#d42a86', '#08757d', '#b56f00', '#2f6fd1', '#7b4bd1', '#c8551f', '#1f8a4c', '#a33a3a'];
const colorOf = (h) => COLORS[parseInt(String(h).slice(0, 6), 16) % COLORS.length];
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
const fmtSize = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(b / 1e3))} Ko`);
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const hm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function dayLabel(t) {
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days === 0) return 'Aujourd’hui';
  if (days === 1) return 'Hier';
  if (days < 7) return d.toLocaleDateString('fr-FR', { weekday: 'long' });
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
function shortWhen(t) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return hm(t);
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days === 1) return 'hier';
  if (days < 7) return d.toLocaleDateString('fr-FR', { weekday: 'short' });
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
/** Texte : liens cliquables, retours à la ligne ; message fait seulement d'émojis : en grand. */
function richText(s) {
  const t = esc(s || '');
  return t.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>');
}
const onlyEmoji = (s) => !!s && s.length <= 16 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|\s)+$/u.test(s);
function preview(m, me, hub) {
  if (!m) return 'Pas encore de message';
  const who = m.from === me ? 'Toi : ' : isGroupConv(m.conv) ? `${hub.name(m.from)} : ` : '';
  const a = m.att?.[0];
  const what = m.text ? m.text.replace(/\s+/g, ' ') : a ? (a.t.startsWith('image/') ? '📷 Photo' : a.t.startsWith('video/') ? '🎬 Vidéo' : a.t.startsWith('audio/') ? '🎵 Son' : `📄 ${a.n}`) : '';
  return who + what;
}
function fileIcon(t = '', n = '') {
  if (t.startsWith('audio/')) return '🎵';
  if (/pdf/.test(t)) return '📕';
  if (/word|document|odt/.test(t) || /\.(docx?|odt|rtf)$/i.test(n)) return '📘';
  if (/sheet|excel|csv/.test(t) || /\.(xlsx?|ods|csv)$/i.test(n)) return '📗';
  if (/zip|rar|7z/.test(t)) return '🗜️';
  if (/\.(gp\d?|gpx|musicxml|mxl|mid|midi)$/i.test(n)) return '🎼';
  return '📄';
}

export class ChatView {
  constructor(app) { this.app = app; this.hub = app.chat; this.conv = null; this.files = []; this.reply = null; this.editing = null; this.urls = []; }

  async open(conv = null) {
    const el = document.createElement('section');
    el.className = 'view chat-view';
    el.innerHTML = `<div class="chat-shell">
      <aside class="chat-side">
        <header class="topbar"><button class="icon-btn" data-act="home" aria-label="Retour">${icon('back')}</button><div class="song-title"><b>Messages</b></div><div class="spacer"></div>
          <button class="icon-btn" data-act="new" aria-label="Nouvelle discussion" title="Nouvelle discussion">${icon('edit')}</button></header>
        <div class="chat-search"><span>${icon('search')}</span><input type="search" placeholder="Rechercher" data-r="q" aria-label="Rechercher une discussion"></div>
        <div class="chat-list" data-r="list"></div>
      </aside>
      <section class="chat-main" data-r="main"></section>
    </div>`;
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => this.onClick(e));
    el.querySelector('[data-r="q"]').addEventListener('input', () => this.renderList());
    this._onChange = () => { this.renderList(); if (this.conv) this.renderThread(); };
    this._onTyping = (e) => { if (e.detail === this.conv) this.renderHead(); };
    this.hub.addEventListener('change', this._onChange);
    this.hub.addEventListener('typing', this._onTyping);
    this._typT = setInterval(() => { if (this.conv && this.el.querySelector('.chat-typing')) this.renderHead(); }, 2500);
    const ok = await this.hub.start();
    if (!ok) { el.querySelector('[data-r="main"]').innerHTML = '<div class="chat-empty"><p>Les messages arrivent dès que ton accès est vérifié.</p></div>'; return; }
    this.renderList();
    if (conv && this.hub.inConv(conv)) this.openConv(conv, true); else this.renderEmpty();
    this.hub.refresh().catch(() => {});
  }

  close() {
    this.hub.removeEventListener('change', this._onChange);
    this.hub.removeEventListener('typing', this._onTyping);
    clearInterval(this._typT);
    for (const u of this.urls) URL.revokeObjectURL(u);
  }

  // ───────────────────────────── liste ──
  renderList() {
    const box = this.el.querySelector('[data-r="list"]');
    const q = this.el.querySelector('[data-r="q"]').value.trim().toLowerCase();
    const hub = this.hub;
    let items = hub.convs();
    // personnes sans discussion : proposées en bas (pour démarrer facilement)
    const withConv = new Set(items.filter((c) => !isGroupConv(c.conv)).map((c) => hub.convOther(c.conv)));
    const others = hub.contacts().filter((p) => !withConv.has(p.h)).map((p) => ({ conv: directConv(hub.me, p.h), last: null, unread: 0, fresh: true }));
    if (q) items = items.filter((c) => hub.convName(c.conv).toLowerCase().includes(q) || (c.last?.text || '').toLowerCase().includes(q));
    const fresh = others.filter((c) => !q || hub.convName(c.conv).toLowerCase().includes(q));
    const row = (c) => {
      const g = isGroupConv(c.conv), name = hub.convName(c.conv), o = hub.convOther(c.conv);
      const typing = hub.whoTypes(c.conv).length;
      return `<button class="chat-row${c.conv === this.conv ? ' on' : ''}${c.unread ? ' unread' : ''}" data-conv="${esc(c.conv)}">
        ${this.avatar(g ? null : o, name, g)}
        <span class="cr-txt"><span class="cr-top"><b>${esc(name)}</b>${c.last ? `<small>${shortWhen(c.last.at)}</small>` : ''}</span>
        <span class="cr-bot"><span class="cr-prev">${typing ? '<i>écrit…</i>' : esc(c.fresh ? 'Démarrer une discussion' : preview(c.last, hub.me, hub))}</span>${c.unread ? `<em>${c.unread > 99 ? '99+' : c.unread}</em>` : ''}</span></span></button>`;
    };
    box.innerHTML = (items.length ? items.map(row).join('') : '')
      + (fresh.length ? `<div class="chat-sec">${items.length ? 'Autres personnes' : 'Personnes'}</div>${fresh.map(row).join('')}` : '')
      + (!items.length && !fresh.length ? `<div class="chat-empty small"><p>${q ? 'Aucun résultat.' : 'Personne d’autre pour l’instant : invite quelqu’un dans les Réglages.'}</p></div>` : '');
  }

  avatar(h, name, group = false, cls = '') {
    if (group) return `<span class="chat-av grp ${cls}" aria-hidden="true">${icon('users')}</span>`;
    return `<span class="chat-av ${cls}" style="--av:${colorOf(h || name)}" aria-hidden="true">${esc(initials(name))}</span>`;
  }

  renderEmpty() {
    this.conv = null;
    this.el.querySelector('.chat-shell').classList.remove('in-conv');
    const hub = this.hub;
    this.el.querySelector('[data-r="main"]').innerHTML = `<div class="chat-empty">
      <div class="chat-hero">💬</div><h2>Tes discussions</h2>
      <p>Écris à une personne ou à tout un groupe : texte, émojis, photos, vidéos, sons, partitions et documents.<br><small>Chiffré de bout en bout : seuls les membres de la discussion peuvent lire.</small></p>
      ${!hub.sync.enabled ? '<p class="callout">Connecte d’abord Google Drive (Réglages → Synchronisation) : tes messages et pièces jointes y sont rangés.</p>' : ''}
      <button class="btn primary" data-act="new">${icon('edit')} Nouvelle discussion</button></div>`;
  }

  // ───────────────────────────── discussion ──
  openConv(conv, replace = false) {
    this.conv = conv;
    this.reply = null; this.editing = null; this.files = [];
    const h = '#/messages/' + encodeURIComponent(conv);
    if (location.hash !== h) history[replace ? 'replaceState' : 'pushState'](null, '', h);
    this.el.querySelector('.chat-shell').classList.add('in-conv');
    const main = this.el.querySelector('[data-r="main"]');
    main.innerHTML = `
      <header class="chat-head" data-r="head"></header>
      <div class="chat-scroll" data-r="scroll"><div class="chat-thread" data-r="thread"></div></div>
      <button class="chat-down" data-act="down" hidden aria-label="Aller en bas">${icon('chev')}</button>
      <div class="chat-compose" data-r="compose">
        <div class="cc-reply" data-r="reply" hidden></div>
        <div class="cc-files" data-r="files" hidden></div>
        <div class="cc-row">
          <button class="icon-btn" data-act="emoji" aria-label="Émojis" title="Émojis"><span class="cc-emo">😊</span></button>
          <button class="icon-btn" data-act="attach" aria-label="Joindre" title="Photos, vidéos, documents">${icon('plus')}</button>
          <textarea data-r="text" rows="1" placeholder="Message" aria-label="Message" maxlength="8000"></textarea>
          <button class="cc-send" data-act="send" aria-label="Envoyer" title="Envoyer (Entrée)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" fill="currentColor"/></svg></button>
        </div>
        <div class="cc-status" data-r="status" hidden></div>
      </div>
      <div class="chat-drop" data-r="drop" hidden><div>Dépose ici pour joindre</div></div>`;
    const ta = main.querySelector('[data-r="text"]');
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; this.updateSend(); };
    ta.addEventListener('input', () => { grow(); if (ta.value.trim()) this.hub.typingNow(conv); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); this.sendNow(); }
      if (e.key === 'Escape') { if (this.editing || this.reply) { this.cancelReply(); e.preventDefault(); } }
      if (e.key === 'ArrowUp' && !ta.value) { const m = this.hub.thread(conv).filter((x) => x.from === this.hub.me && x.text).pop(); if (m) { e.preventDefault(); this.startEdit(m); } }
    });
    ta.addEventListener('paste', (e) => { const fl = [...(e.clipboardData?.files || [])]; if (fl.length) { e.preventDefault(); this.addFiles(fl); } });
    const sc = main.querySelector('[data-r="scroll"]');
    sc.addEventListener('scroll', () => { main.querySelector('[data-act="down"]').hidden = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 200; });
    let dragN = 0;
    main.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragN++; main.querySelector('[data-r="drop"]').hidden = false; } });
    main.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; main.querySelector('[data-r="drop"]').hidden = true; } });
    main.addEventListener('dragover', (e) => e.preventDefault());
    main.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; main.querySelector('[data-r="drop"]').hidden = true; this.addFiles([...e.dataTransfer.files]); });
    // appui long (tactile) ou clic droit : actions du message
    let lp = null;
    main.addEventListener('pointerdown', (e) => { const b = e.target.closest('.msg-b'); if (!b || e.pointerType === 'mouse') return; lp = setTimeout(() => { lp = null; navigator.vibrate?.(12); this.msgMenu(b.closest('[data-mid]').dataset.mid, b); }, 480); });
    for (const ev of ['pointerup', 'pointercancel', 'pointermove']) main.addEventListener(ev, (e) => { if (ev === 'pointermove' && Math.abs(e.movementY) + Math.abs(e.movementX) < 3) return; clearTimeout(lp); });
    main.addEventListener('contextmenu', (e) => { const b = e.target.closest('.msg-b'); if (!b || e.target.closest('a')) return; e.preventDefault(); this.msgMenu(b.closest('[data-mid]').dataset.mid, b); });
    this._lastCount = -1;
    this.renderHead();
    this.renderThread(true);
    this.renderList();
    if (!matchMedia('(pointer: coarse)').matches) ta.focus();
  }

  renderHead() {
    const hub = this.hub, conv = this.conv, head = this.el.querySelector('[data-r="head"]');
    if (!head) return;
    const g = isGroupConv(conv), name = hub.convName(conv), o = hub.convOther(conv);
    const types = hub.whoTypes(conv);
    const members = hub.members(conv);
    const sub = types.length ? `<span class="chat-typing">${esc(types.map((h) => hub.name(h)).join(', '))} ${types.length > 1 ? 'écrivent' : 'écrit'}<i></i><i></i><i></i></span>`
      : g ? esc(members.map((h) => (h === hub.me ? 'toi' : hub.name(h))).join(', ')) : '';
    head.innerHTML = `<button class="icon-btn ch-back" data-act="list" aria-label="Discussions">${icon('back')}</button>
      ${this.avatar(g ? null : o, name, g)}<div class="ch-t"><b>${esc(name)}</b><small>${sub}</small></div>
      <button class="icon-btn" data-act="conv-menu" aria-label="Options">${icon('more')}</button>`;
  }

  renderThread(first = false) {
    const hub = this.hub, conv = this.conv;
    const box = this.el.querySelector('[data-r="thread"]'), sc = this.el.querySelector('[data-r="scroll"]');
    if (!box) return;
    const atBottom = first || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;
    const list = hub.thread(conv);
    const g = isGroupConv(conv);
    const missing = hub.missingKeys(conv);
    let html = '';
    if (!list.length) html += `<div class="chat-start">${this.avatar(g ? null : hub.convOther(conv), hub.convName(conv), g, 'xl')}<h3>${esc(hub.convName(conv))}</h3><p>${g ? 'Discussion de groupe : tout le monde reçoit les messages en même temps.' : 'Début de votre discussion.'}</p><small>🔒 Chiffré de bout en bout</small></div>`;
    if (missing.length) html += `<div class="chat-note">⏳ ${esc(missing.map((h) => hub.name(h)).join(', '))} ${missing.length > 1 ? 'n’ont' : 'n’a'} pas encore ouvert les Messages : ${missing.length > 1 ? 'ils recevront' : 'il recevra'} tes messages dès ${missing.length > 1 ? 'qu’ils les ouvriront' : 'qu’il les ouvrira'}.</div>`;
    let lastDay = '', prev = null;
    const myLast = [...list].reverse().find((m) => m.from === hub.me);
    for (const m of list) {
      const day = new Date(m.at).toDateString();
      if (day !== lastDay) { html += `<div class="chat-day"><span>${dayLabel(m.at)}</span></div>`; lastDay = day; prev = null; }
      const mine = m.from === hub.me;
      const cont = prev && prev.from === m.from && m.at - prev.at < 5 * 60000;
      const next = list[list.indexOf(m) + 1];
      const tail = !next || next.from !== m.from || next.at - m.at >= 5 * 60000 || new Date(next.at).toDateString() !== day;
      const re = m.re ? hub.msgs.get(m.re) : null;
      const big = !m.att?.length && !re && onlyEmoji(m.text);
      const rx = m.rx ? Object.entries(m.rx) : [];
      const rxSum = rx.reduce((acc, [, e]) => { acc[e] = (acc[e] || 0) + 1; return acc; }, {});
      let seen = '';
      if (mine && m === myLast) {
        const by = hub.readBy(conv, m.at);
        seen = m.pending ? '<span class="msg-st">envoi…</span>' : by.length ? `<span class="msg-st seen">${g ? `Vu par ${esc(by.map((h) => hub.name(h)).join(', '))}` : 'Vu'}</span>` : '<span class="msg-st">Envoyé</span>';
      }
      html += `<div class="msg${mine ? ' me' : ''}${cont ? ' cont' : ''}${tail ? ' tail' : ''}${big ? ' big' : ''}" data-mid="${esc(m.id)}">
        ${!mine && g ? (tail ? this.avatar(m.from, hub.name(m.from), false, 'sm') : '<span class="chat-av sm ghost"></span>') : ''}
        <div class="msg-col">
          ${!mine && g && !cont ? `<span class="msg-from" style="color:${colorOf(m.from)}">${esc(hub.name(m.from))}</span>` : ''}
          <div class="msg-b${m.att?.length && !m.text ? ' only-att' : ''}">
            ${re ? `<button class="msg-re" data-jump="${esc(re.id)}"><b>${esc(re.from === hub.me ? 'Toi' : hub.name(re.from))}</b><span>${esc(preview({ ...re, conv: 'd:' }, '', hub))}</span></button>` : m.re ? '<div class="msg-re"><span>Message supprimé</span></div>' : ''}
            ${m.att?.length ? this.attHtml(m) : ''}
            ${m.text ? `<div class="msg-t">${richText(m.text)}</div>` : ''}
            <span class="msg-meta">${m.edited ? 'modifié · ' : ''}${hm(m.at)}</span>
            <button class="msg-more" data-act="msg-menu" aria-label="Actions">${icon('more')}</button>
          </div>
          ${rx.length ? `<div class="msg-rx">${Object.entries(rxSum).map(([e, n]) => `<button data-rx="${esc(e)}" class="${m.rx[hub.me] === e ? 'mine' : ''}" title="${esc(rx.filter(([, x]) => x === e).map(([h]) => hub.name(h)).join(', '))}">${e}${n > 1 ? `<small>${n}</small>` : ''}</button>`).join('')}</div>` : ''}
          ${seen}
        </div></div>`;
      prev = m;
    }
    box.innerHTML = html;
    this.loadMedia(box);
    if (atBottom || list.length !== this._lastCount && list.at(-1)?.from === hub.me) requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
    this._lastCount = list.length;
    if (document.visibilityState === 'visible') hub.markRead(conv);
  }

  attHtml(m) {
    const imgs = m.att.filter((a) => a.t.startsWith('image/') || a.t.startsWith('video/'));
    const rest = m.att.filter((a) => !imgs.includes(a));
    let h = '';
    if (imgs.length) {
      const n = Math.min(imgs.length, 4);
      h += `<div class="msg-media n${n}">${imgs.slice(0, 4).map((a, i) => {
        const idx = m.att.indexOf(a);
        const ratio = imgs.length === 1 && a.w && a.h ? `style="aspect-ratio:${Math.max(0.6, Math.min(1.9, a.w / a.h))}"` : '';
        return `<button class="mm-it" data-view="${idx}" ${ratio}>${a.th ? `<img src="${a.th}" alt="" data-full="${idx}">` : '<span class="mm-ph"></span>'}
          ${a.t.startsWith('video/') ? `<span class="mm-play">${icon('play')}</span>${a.dur ? `<span class="mm-dur">${fmtDur(a.dur)}</span>` : ''}` : ''}
          ${i === 3 && imgs.length > 4 ? `<span class="mm-more">+${imgs.length - 4}</span>` : ''}</button>`;
      }).join('')}</div>`;
    }
    for (const a of rest) {
      const idx = m.att.indexOf(a);
      if (a.t.startsWith('audio/')) h += `<div class="msg-audio" data-audio="${idx}"><span class="ma-ico">🎵</span><span class="ma-txt"><b>${esc(a.n)}</b><small>${a.dur ? fmtDur(a.dur) + ' · ' : ''}${fmtSize(a.s)}</small></span><button class="icon-btn" data-play="${idx}" aria-label="Écouter">${icon('play')}</button></div>`;
      else h += `<button class="msg-file" data-dl="${idx}"><span class="mf-ico">${fileIcon(a.t, a.n)}</span><span class="mf-txt"><b>${esc(a.n)}</b><small>${fmtSize(a.s)} · ${esc((a.n.split('.').pop() || '').toUpperCase())}</small></span><span class="mf-dl">${icon('download')}</span></button>`;
    }
    return h;
  }

  /** Images : la vraie photo remplace la vignette (seule photo, ou quand elle est petite). */
  loadMedia(box) {
    for (const img of box.querySelectorAll('img[data-full]')) {
      const mid = img.closest('[data-mid]').dataset.mid, m = this.hub.msgs.get(mid), a = m?.att?.[+img.dataset.full];
      if (!a || !a.t.startsWith('image/') || (m.att.length > 1 && a.s > 3e6)) continue;
      this.hub.attachment(m, a).then((b) => { const u = this.url(b, a.f || a.local); if (img.isConnected) img.src = u; }).catch(() => {});
    }
  }
  url(blob, key) {
    this._urls ||= new Map();
    if (this._urls.has(key)) return this._urls.get(key);
    const u = URL.createObjectURL(blob); this.urls.push(u); this._urls.set(key, u); return u;
  }

  // ───────────────────────────── saisie ──
  updateSend() {
    const ta = this.el.querySelector('[data-r="text"]');
    this.el.querySelector('.cc-send')?.classList.toggle('ready', !!(ta?.value.trim() || this.files.length));
  }

  addFiles(list) {
    const ok = list.filter((f) => f.size <= 200 * 1024 * 1024);
    if (ok.length < list.length) toast('Fichier trop lourd : 200 Mo au plus');
    this.files.push(...ok.slice(0, 20 - this.files.length));
    this.renderFiles();
  }
  renderFiles() {
    const box = this.el.querySelector('[data-r="files"]');
    if (!box) return;
    box.hidden = !this.files.length;
    for (const u of this._fileUrls || []) URL.revokeObjectURL(u);
    this._fileUrls = [];
    box.innerHTML = this.files.map((f, i) => {
      const img = f.type.startsWith('image/') && !/heic|heif/.test(f.type);
      const u = img || f.type.startsWith('video/') ? URL.createObjectURL(f) : '';
      if (u) this._fileUrls.push(u);
      return `<div class="ccf">${img ? `<img src="${u}" alt="">` : f.type.startsWith('video/') ? `<video src="${u}#t=0.5" muted playsinline></video><span class="ccf-v">${icon('play')}</span>` : `<span class="ccf-doc">${fileIcon(f.type, f.name)}<small>${esc(f.name)}</small></span>`}
        <button data-rmfile="${i}" aria-label="Retirer">${icon('close')}</button></div>`;
    }).join('');
    this.updateSend();
  }

  async sendNow() {
    const ta = this.el.querySelector('[data-r="text"]');
    const text = ta.value.trim();
    if (!text && !this.files.length) return;
    const conv = this.conv, hub = this.hub;
    if (this.editing) {
      const m = this.editing; this.cancelReply(); ta.value = ''; ta.style.height = '';
      if (text && text !== m.text) await hub.edit(m, text).catch((e) => toast(e.message, 5000));
      return;
    }
    const files = this.files, re = this.reply?.id;
    this.files = []; this.renderFiles(); this.cancelReply();
    ta.value = ''; ta.style.height = ''; this.updateSend();
    const st = this.el.querySelector('[data-r="status"]');
    const prog = (s) => { if (!st?.isConnected) return; st.hidden = !s; st.textContent = s; };
    try {
      await hub.send(conv, { ...(text ? { text } : {}), ...(re ? { re } : {}) }, { files, onProgress: prog });
    } catch (e) {
      prog('');
      toast(e.message || 'Envoi impossible', 6000);
    }
    prog('');
  }

  cancelReply() {
    this.reply = null; this.editing = null;
    const r = this.el.querySelector('[data-r="reply"]'); if (r) { r.hidden = true; r.innerHTML = ''; }
  }
  setReplyBar(label, txt) {
    const r = this.el.querySelector('[data-r="reply"]');
    r.hidden = false;
    r.innerHTML = `<div><b>${esc(label)}</b><span>${esc(txt)}</span></div><button class="icon-btn" data-act="noreply" aria-label="Annuler">${icon('close')}</button>`;
    this.el.querySelector('[data-r="text"]').focus();
  }
  startReply(m) { this.editing = null; this.reply = m; this.setReplyBar(`Répondre à ${m.from === this.hub.me ? 'toi' : this.hub.name(m.from)}`, preview({ ...m, conv: 'd:' }, '', this.hub)); }
  startEdit(m) {
    this.reply = null; this.editing = m;
    this.setReplyBar('Modifier le message', m.text);
    const ta = this.el.querySelector('[data-r="text"]'); ta.value = m.text; ta.dispatchEvent(new Event('input'));
  }

  // ───────────────────────────── actions ──
  msgMenu(mid, anchor) {
    const m = this.hub.msgs.get(mid); if (!m) return;
    const mine = m.from === this.hub.me;
    const bd = document.createElement('div');
    bd.className = 'rx-pop';
    bd.innerHTML = REACT.map((e) => `<button data-e="${e}" class="${m.rx?.[this.hub.me] === e ? 'mine' : ''}">${e}</button>`).join('') + `<button data-e="+" aria-label="Autre émoji">＋</button>`;
    document.body.appendChild(bd);
    const r = anchor.getBoundingClientRect();
    bd.style.top = Math.max(8, r.top - 54) + 'px';
    bd.style.left = Math.max(8, Math.min(window.innerWidth - bd.offsetWidth - 8, mine ? r.right - bd.offsetWidth : r.left)) + 'px';
    const off = () => { bd.remove(); document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!bd.contains(e.target)) off(); };
    setTimeout(() => document.addEventListener('pointerdown', out, true), 0);
    bd.addEventListener('click', (e) => {
      const b = e.target.closest('[data-e]'); if (!b) return;
      off(); document.querySelector('.menu-bd')?.click();
      if (b.dataset.e === '+') this.emojiPicker(anchor, (em) => this.hub.react(m, em));
      else this.hub.react(m, m.rx?.[this.hub.me] === b.dataset.e ? '' : b.dataset.e);
    });
    openMenu(anchor, [
      { label: 'Répondre', icon: 'undo', action: () => { off(); this.startReply(m); } },
      m.text ? { label: 'Copier le texte', icon: 'list', action: () => { off(); navigator.clipboard?.writeText(m.text).then(() => toast('Copié')).catch(() => {}); } } : null,
      ...(m.att || []).map((a, i) => ({ label: m.att.length > 1 ? `Enregistrer « ${a.n} »` : 'Enregistrer la pièce jointe', icon: 'download', action: () => { off(); this.download(m, i); } })),
      mine && m.text ? { label: 'Modifier', icon: 'edit', action: () => { off(); this.startEdit(m); } } : null,
      mine ? { label: 'Supprimer pour tout le monde', icon: 'trash', danger: true, action: async () => { off(); if (await confirmBox('Supprimer ce message ?', 'Il disparaît pour tous les membres de la discussion.', { ok: 'Supprimer', danger: true })) this.hub.remove(m).catch((e) => toast(e.message, 5000)); } } : null,
    ]);
    const menu = document.querySelector('.menu');
    if (menu) new MutationObserver((_, ob) => { if (!menu.isConnected) { off(); ob.disconnect(); } }).observe(document.body, { childList: true });
  }

  emojiPicker(anchor, onPick, keepOpen = false) {
    document.querySelector('.emo-pop')?.remove();
    const recent = (() => { try { return JSON.parse(localStorage.getItem('mmx-emo-recent') || '[]'); } catch { return []; } })();
    const cats = Object.keys(EMOJI);
    const pop = document.createElement('div');
    pop.className = 'emo-pop';
    pop.innerHTML = `<div class="emo-tabs">${recent.length ? '<button data-cat="recent" title="Récents">🕘</button>' : ''}${cats.map((c) => `<button data-cat="${c}" title="${LABELS[c]}">${c}</button>`).join('')}</div>
      <div class="emo-body">${recent.length ? `<h4 data-sec="recent">Récents</h4><div class="emo-grid">${recent.map((e) => `<button data-em="${e}">${e}</button>`).join('')}</div>` : ''}
      ${cats.map((c) => `<h4 data-sec="${c}">${LABELS[c]}</h4><div class="emo-grid">${EMOJI[c].split(' ').map((e) => `<button data-em="${e}">${e}</button>`).join('')}</div>`).join('')}</div>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    const phone = window.innerWidth <= 640;
    if (!phone) { pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left)) + 'px'; pop.style.top = Math.max(8, r.top - pop.offsetHeight - 8) + 'px'; } else { pop.classList.add('sheet'); const cc = this.el?.querySelector('[data-r="compose"]'); if (cc && keepOpen) pop.style.bottom = Math.max(0, window.innerHeight - cc.getBoundingClientRect().top) + 'px'; }
    const off = () => { pop.remove(); document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) off(); };
    setTimeout(() => document.addEventListener('pointerdown', out, true), 0);
    pop.addEventListener('click', (e) => {
      const t = e.target.closest('[data-cat]');
      if (t) { pop.querySelector(`[data-sec="${t.dataset.cat}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
      const b = e.target.closest('[data-em]'); if (!b) return;
      const em = b.dataset.em;
      try { localStorage.setItem('mmx-emo-recent', JSON.stringify([em, ...recent.filter((x) => x !== em)].slice(0, 24))); } catch { /* */ }
      onPick(em);
      if (!keepOpen) off();
    });
    return off;
  }

  insertText(s) {
    const ta = this.el.querySelector('[data-r="text"]');
    const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, a) + s + ta.value.slice(b);
    ta.selectionStart = ta.selectionEnd = a + s.length;
    ta.dispatchEvent(new Event('input'));
  }

  pick(accept) {
    const i = document.createElement('input');
    i.type = 'file'; i.multiple = true; if (accept) i.accept = accept;
    i.onchange = () => this.addFiles([...i.files]);
    i.click();
  }

  async download(m, i) {
    const a = m.att[i];
    try {
      toast('Téléchargement…', 1500);
      const b = await this.hub.attachment(m, a);
      const u = this.url(b, a.f || a.local);
      const l = document.createElement('a'); l.href = u; l.download = a.n || 'fichier'; document.body.appendChild(l); l.click(); l.remove();
    } catch (e) { toast(e.message || 'Téléchargement impossible', 5000); }
  }

  /** Visionneuse : photos et vidéos de la discussion, flèches / balayage. */
  async viewer(m, i) {
    const all = [];
    for (const x of this.hub.thread(this.conv)) for (const [k, a] of (x.att || []).entries()) if (a.t.startsWith('image/') || a.t.startsWith('video/')) all.push({ m: x, a, k });
    let pos = Math.max(0, all.findIndex((x) => x.m.id === m.id && x.k === i));
    const d = dialog(`<div class="chat-viewer"><div class="cv-top"><span data-r="who"></span><div class="spacer"></div><button class="icon-btn" data-v="dl" aria-label="Enregistrer">${icon('download')}</button><button class="icon-btn" data-close="" aria-label="Fermer">${icon('close')}</button></div>
      <div class="cv-stage" data-r="stage"></div><button class="cv-nav prev" data-v="prev" aria-label="Précédente">${icon('back')}</button><button class="cv-nav next" data-v="next" aria-label="Suivante">${icon('chev')}</button></div>`, { cls: 'chat-viewer-d' });
    const show = async () => {
      const { m: mm, a } = all[pos];
      d.el.querySelector('[data-r="who"]').innerHTML = `<b>${esc(this.hub.name(mm.from))}</b> <small>${dayLabel(mm.at)}, ${hm(mm.at)}</small>`;
      const st = d.el.querySelector('[data-r="stage"]');
      st.innerHTML = a.th ? `<img src="${a.th}" alt="" class="blur">` : '';
      d.el.querySelector('.prev').hidden = pos === 0; d.el.querySelector('.next').hidden = pos >= all.length - 1;
      try {
        const b = await this.hub.attachment(mm, a); const u = this.url(b, a.f || a.local);
        if (all[pos].a !== a) return;
        st.innerHTML = a.t.startsWith('video/') ? `<video src="${u}" controls autoplay playsinline></video>` : `<img src="${u}" alt="">`;
      } catch { st.insertAdjacentHTML('beforeend', '<p class="cv-err">Impossible d’ouvrir ce fichier.</p>'); }
    };
    d.el.addEventListener('click', (e) => {
      const v = e.target.closest('[data-v]')?.dataset.v;
      if (v === 'prev' && pos > 0) { pos--; show(); }
      if (v === 'next' && pos < all.length - 1) { pos++; show(); }
      if (v === 'dl') this.download(all[pos].m, all[pos].k);
    });
    d.el.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' && pos > 0) { pos--; show(); } if (e.key === 'ArrowRight' && pos < all.length - 1) { pos++; show(); } });
    let x0 = null;
    d.el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    d.el.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (dx > 60 && pos > 0) { pos--; show(); } else if (dx < -60 && pos < all.length - 1) { pos++; show(); } });
    show();
  }

  async newConv() {
    const hub = this.hub;
    await hub.loadDir();
    const ppl = hub.contacts();
    const groups = hub.dir.groups.filter((g) => hub.inConv('g:' + g.id));
    const d = dialog(`<div class="dlg chat-new"><h2>Nouvelle discussion</h2>
      <input type="search" placeholder="Rechercher" data-r="q" aria-label="Rechercher">
      <div class="cn-list" data-r="l">
        <button class="cn-row cn-create" data-new-group>${this.avatar(null, '', true)}<span><b>Nouveau groupe</b><small>Choisis les personnes et un nom</small></span></button>
        ${groups.length ? `<div class="chat-sec">Groupes</div>${groups.map((g) => `<button class="cn-row" data-pick="g:${esc(g.id)}" data-name="${esc(g.n.toLowerCase())}">${this.avatar(null, g.n, true)}<span><b>${esc(g.n)}</b><small>${hub.members('g:' + g.id).length} personnes</small></span></button>`).join('')}` : ''}
        ${ppl.length ? `<div class="chat-sec">Personnes</div>${ppl.map((p) => `<button class="cn-row" data-pick="${esc(directConv(hub.me, p.h))}" data-name="${esc(p.n.toLowerCase())}">${this.avatar(p.h, p.n)}<span><b>${esc(p.n)}</b></span></button>`).join('')}` : '<p class="note">Personne d’autre pour l’instant.</p>'}
      </div><div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`);
    d.el.querySelector('[data-r="q"]').addEventListener('input', (e) => { const q = e.target.value.trim().toLowerCase(); for (const r of d.el.querySelectorAll('[data-name]')) r.hidden = q && !r.dataset.name.includes(q); });
    d.el.addEventListener('click', (e) => {
      const p = e.target.closest('[data-pick]');
      if (p) { d.close(); this.openConv(p.dataset.pick); return; }
      if (e.target.closest('[data-new-group]')) { d.close(); this.groupDialog(); }
    });
  }

  /** Créer un groupe (ou en changer le nom et les membres, si c'est le mien). */
  async groupDialog(gid = null) {
    const hub = this.hub, A = await import('../access.js');
    const admin = !A.isGuest();
    let cur = null;
    if (gid) cur = admin ? (await A.guestsDoc()).groups.find((x) => x.id === gid) && hub.dir.groups.find((x) => x.id === gid) : A.ownGroups().find((x) => x.id === gid);
    const ppl = hub.contacts();
    const d = dialog(`<form class="dlg chat-new" data-r="f"><h2>${cur ? 'Modifier le groupe' : 'Nouveau groupe'}</h2>
      <input name="n" placeholder="Nom du groupe" required maxlength="40" value="${esc(cur?.n || '')}" aria-label="Nom du groupe">
      <div class="cn-list">${ppl.map((p) => `<label class="cn-row check"><input type="checkbox" name="m" value="${esc(p.h)}" ${cur?.m?.includes(p.h) ? 'checked' : ''}>${this.avatar(p.h, p.n)}<span><b>${esc(p.n)}</b></span></label>`).join('') || '<p class="note">Personne d’autre pour l’instant.</p>'}</div>
      <div class="actions"><button type="button" class="btn ghost" data-close="">Annuler</button><button class="btn primary">${cur ? 'Enregistrer' : 'Créer'}</button></div></form>`);
    d.el.querySelector('[data-r="f"]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target), n = String(f.get('n')).trim(), m = f.getAll('m').map(String);
      if (!n) return;
      let id = gid;
      if (admin) {
        const doc = await A.guestsDoc();
        let g = id && doc.groups.find((x) => x.id === id);
        if (!g) { id = Math.random().toString(36).slice(2, 10); g = { id, name: n }; doc.groups.push(g); }
        g.name = n;
        for (const x of doc.guests) {
          const h = x.hash || await A.hashEmail(x.email);
          const want = m.includes(h), has = (x.groups || []).includes(id);
          if (want && !has) x.groups = [...(x.groups || []), id];
          if (!want && has) x.groups = x.groups.filter((y) => y !== id);
        }
        await A.saveGuestsDoc(doc);
        this.app.sync.schedule?.(300);
      } else {
        const g = await A.putOwnGroup({ id, n, m });
        id = g.id;
        A.sendReport({ force: true });
      }
      d.close();
      await hub.loadDir();
      toast(cur ? 'Groupe modifié' : `Groupe « ${n} » créé`);
      this.openConv('g:' + id);
    });
  }

  async convMenu(anchor) {
    const hub = this.hub, conv = this.conv;
    const A = await import('../access.js');
    const g = isGroupConv(conv) ? hub.dir.groups.find((x) => 'g:' + x.id === conv) : null;
    const canEdit = g && (!A.isGuest() || g.mine);
    openMenu(anchor, [
      g ? { head: g.n, note: `${hub.members(conv).length} membres` } : null,
      canEdit ? { label: 'Nom et membres du groupe', icon: 'users', action: () => this.groupDialog(g.id) } : null,
      { label: 'Photos, vidéos et fichiers', icon: 'folder', action: () => this.mediaList() },
      { label: 'Actualiser', icon: 'sync', action: () => hub.refresh().then(() => toast('À jour')) },
    ]);
  }

  mediaList() {
    const items = [];
    for (const m of this.hub.thread(this.conv)) for (const [k, a] of (m.att || []).entries()) items.push({ m, a, k });
    const d = dialog(`<div class="dlg"><h2>Photos, vidéos et fichiers</h2>${items.length ? `<div class="cm-grid">${items.reverse().map(({ m, a, k }) => (a.th ? `<button class="mm-it" data-mv="${esc(m.id)}:${k}"><img src="${a.th}" alt="">${a.t.startsWith('video/') ? `<span class="mm-play">${icon('play')}</span>` : ''}</button>` : `<button class="msg-file" data-md="${esc(m.id)}:${k}"><span class="mf-ico">${fileIcon(a.t, a.n)}</span><span class="mf-txt"><b>${esc(a.n)}</b><small>${fmtSize(a.s)}</small></span></button>`)).join('')}</div>` : '<p class="note">Rien pour l’instant.</p>'}
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button></div></div>`);
    d.el.addEventListener('click', (e) => {
      const v = e.target.closest('[data-mv], [data-md]'); if (!v) return;
      const [id, k] = (v.dataset.mv || v.dataset.md).split(':');
      const m = this.hub.msgs.get(id);
      if (v.dataset.mv) { d.close(); this.viewer(m, +k); } else this.download(m, +k);
    });
  }

  async onClick(e) {
    const row = e.target.closest('[data-conv]');
    if (row) { this.openConv(row.dataset.conv); return; }
    const rm = e.target.closest('[data-rmfile]');
    if (rm) { this.files.splice(+rm.dataset.rmfile, 1); this.renderFiles(); return; }
    const rxb = e.target.closest('.msg-rx [data-rx]');
    if (rxb) { const m = this.hub.msgs.get(rxb.closest('[data-mid]').dataset.mid); this.hub.react(m, m.rx?.[this.hub.me] === rxb.dataset.rx ? '' : rxb.dataset.rx); return; }
    const jump = e.target.closest('[data-jump]');
    if (jump) { const t = this.el.querySelector(`[data-mid="${CSS.escape(jump.dataset.jump)}"]`); if (t) { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1400); } return; }
    const mid = e.target.closest('[data-mid]')?.dataset.mid;
    const view = e.target.closest('[data-view]');
    if (view && mid) { this.viewer(this.hub.msgs.get(mid), +view.dataset.view); return; }
    const dl = e.target.closest('[data-dl]');
    if (dl && mid) { this.download(this.hub.msgs.get(mid), +dl.dataset.dl); return; }
    const pl = e.target.closest('[data-play]');
    if (pl && mid) {
      const m = this.hub.msgs.get(mid), a = m.att[+pl.dataset.play], box = pl.closest('.msg-audio');
      try { const b = await this.hub.attachment(m, a); box.outerHTML = `<audio class="msg-audio-p" src="${this.url(b, a.f || a.local)}" controls autoplay></audio>`; } catch (err) { toast(err.message, 4000); }
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const btn = e.target.closest('[data-act]');
    if (act === 'home') this.app.go('#/');
    else if (act === 'new') this.newConv();
    else if (act === 'list') { history.pushState(null, '', '#/messages'); this.renderEmpty(); this.renderList(); }
    else if (act === 'send') this.sendNow();
    else if (act === 'noreply') { if (this.editing) { const ta = this.el.querySelector('[data-r="text"]'); ta.value = ''; ta.dispatchEvent(new Event('input')); } this.cancelReply(); }
    else if (act === 'emoji') { if (document.querySelector('.emo-pop')) { document.querySelector('.emo-pop').remove(); return; } this.emojiPicker(btn, (em) => this.insertText(em), true); }
    else if (act === 'attach') openMenu(btn, [
      { label: 'Photos et vidéos', icon: 'upload', action: () => this.pick('image/*,video/*') },
      { label: 'Prendre une photo', icon: 'rec', action: () => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.capture = 'environment'; i.onchange = () => this.addFiles([...i.files]); i.click(); } },
      { label: 'Document ou partition', icon: 'pdf', action: () => this.pick('') },
      { label: 'Son', icon: 'mix', action: () => this.pick('audio/*') },
    ]);
    else if (act === 'down') { const sc = this.el.querySelector('[data-r="scroll"]'); sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' }); }
    else if (act === 'conv-menu') this.convMenu(btn);
    else if (act === 'msg-menu' && mid) this.msgMenu(mid, btn.closest('.msg-b'));
  }
}
