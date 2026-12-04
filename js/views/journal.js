// MusiMix — journal de pratique (administrateur) : temps joué par jour et par morceau,
// vitesse atteinte avec la boucle progressive, quiz d'oreille, et les morceaux à revoir.

import { db } from '../db.js';
import { esc, icon } from '../ui.js';
import { allPractice } from '../learn.js';

const DAY = 86400000;
const dkey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const mins = (s) => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const ago = (t) => { if (!t) return 'jamais'; const d = Math.floor((Date.now() - t) / DAY); return d <= 0 ? 'aujourd’hui' : d === 1 ? 'hier' : `il y a ${d} jours`; };
const WD = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];

export class JournalView {
  constructor(app) { this.app = app; }

  async open() {
    const P = allPractice();
    this.songs = (await db.allSongs()).map((s) => ({ ...s, practice: P[s.id] || null }));
    const el = document.createElement('section');
    el.className = 'view';
    this.el = el;
    this.app.mount(el);
    el.addEventListener('click', (e) => {
      const pl = e.target.closest('[data-play]');
      if (pl) { this.app.go(`#/play/${pl.dataset.play}`); return; }
      if (e.target.closest('[data-act="back"]')) this.app.go('#/');
    });
    this.render();
  }

  close() { this.el?.remove(); }

  render() {
    const songs = this.songs;
    const days = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i); days.push({ d, k: dkey(d), sec: 0 }); }
    const byDay = new Map(days.map((x) => [x.k, x]));
    let total = 0;
    for (const s of songs) {
      total += s.practice?.total || 0;
      for (const [k, v] of Object.entries(s.practice?.days || {})) { const x = byDay.get(k); if (x) x.sec += v; }
    }
    const week = days.slice(-7).reduce((a, x) => a + x.sec, 0);
    const prevWeek = days.slice(0, 7).reduce((a, x) => a + x.sec, 0);
    let streak = 0;
    for (let i = days.length - 1; i >= 0; i--) { if (days[i].sec >= 60) streak++; else if (i < days.length - 1) break; }
    const max = Math.max(60, ...days.map((x) => x.sec));
    const bars = days.map((x) => `<div class="jr-day${x.k === dkey(now) ? ' today' : ''}" title="${x.d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} : ${mins(x.sec)}"><i style="height:${Math.round((x.sec / max) * 100)}%"></i><small>${WD[x.d.getDay()]}</small></div>`).join('');

    const played = songs.filter((s) => s.practice?.total > 30 || s.lastPlayedAt);
    const rows = [...played].sort((a, b) => (b.practice?.lastAt || b.lastPlayedAt || 0) - (a.practice?.lastAt || a.lastPlayedAt || 0)).map((s) => {
      const pr = s.practice || {};
      const bits = [];
      if (pr.bestRate) bits.push(`vitesse ${Math.round(pr.bestRate * 100)} %`);
      if (pr.quiz) bits.push(`quiz ${pr.quiz.last} %`);
      return `<li class="song-row" data-play="${esc(s.id)}"><div class="t"><b>${esc(s.title || 'Sans titre')}</b><span>${esc(s.artist || '')}${bits.length ? ' · ' + bits.join(' · ') : ''}</span></div><div class="meta">${mins(pr.total)}<br><small>${ago(pr.lastAt || s.lastPlayedAt)}</small></div><span class="icon-btn">${icon('play')}</span></li>`;
    }).join('');

    // à revoir : déjà travaillés, pas rejoués depuis 7 jours ; les plus travaillés et les plus anciens d'abord
    const review = played.filter((s) => Date.now() - (s.practice?.lastAt || s.lastPlayedAt || 0) > 7 * DAY)
      .map((s) => ({ s, w: ((Date.now() - (s.practice?.lastAt || s.lastPlayedAt || 0)) / DAY) * Math.log2(2 + (s.practice?.total || 0) / 60) }))
      .sort((a, b) => b.w - a.w).slice(0, 8);
    const never = songs.filter((s) => !s.lastPlayedAt && !s.practice?.total).slice(0, 6);

    this.el.innerHTML = `<header class="topbar"><button class="icon-btn" data-act="back" aria-label="Retour">${icon('back')}</button>
        <div class="song-title"><b>Journal de pratique</b><span>Ton temps de jeu et les morceaux à revoir</span></div><div class="spacer"></div></header>
      <main class="library journal">
        <div class="jr-stats">
          <div><b>${mins(week)}</b><small>ces 7 jours${prevWeek ? ` (${week >= prevWeek ? '+' : '−'}${mins(Math.abs(week - prevWeek))})` : ''}</small></div>
          <div><b>${streak}</b><small>jour${streak > 1 ? 's' : ''} d’affilée</small></div>
          <div><b>${mins(total)}</b><small>au total</small></div>
        </div>
        <div class="jr-chart" aria-label="Temps joué ces 14 derniers jours">${bars}</div>
        <p class="note">Le temps compte quand la lecture tourne dans un morceau (sur cet appareil).</p>
        ${review.length ? `<p class="section-title">À revoir</p><ul class="songs">${review.map(({ s }) => `<li class="song-row" data-play="${esc(s.id)}"><div class="t"><b>${esc(s.title || 'Sans titre')}</b><span>${esc(s.artist || '')} · joué ${ago(s.practice?.lastAt || s.lastPlayedAt)}</span></div><div class="meta">${mins(s.practice?.total)}</div><span class="icon-btn">${icon('play')}</span></li>`).join('')}</ul>` : ''}
        <p class="section-title">Mes morceaux travaillés</p>
        ${rows ? `<ul class="songs">${rows}</ul>` : '<div class="empty"><p>Rien encore : lance un morceau, le journal se remplit tout seul.</p></div>'}
        ${never.length ? `<p class="section-title">Jamais joués</p><ul class="songs">${never.map((s) => `<li class="song-row" data-play="${esc(s.id)}"><div class="t"><b>${esc(s.title || 'Sans titre')}</b><span>${esc(s.artist || '')}</span></div><div class="meta"></div><span class="icon-btn">${icon('play')}</span></li>`).join('')}</ul>` : ''}
      </main>`;
  }
}
