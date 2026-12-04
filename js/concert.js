// MusiMix — mode concert d'une setlist : les morceaux s'enchaînent tout seuls (compte à rebours entre deux),
// une note de scène par morceau (« capo 2, intro seul »), la durée totale et l'heure de fin prévue.

import { db } from './db.js';
import { esc, fmtTime } from './ui.js';
import { keyName } from './theory.js';
import { songKey } from './render.js';

const START = 'mm-concert-start';
export const GAPS = [0, 5, 10, 15, 20, 30, 60];

/** Durée d'une setlist (morceaux + pauses), en secondes. */
export function setlistDuration(sl, songs) {
  const byId = new Map(songs.map((s) => [s.id, s]));
  const list = sl.songs.map((id) => byId.get(id)).filter(Boolean);
  const gap = sl.gap ?? 10;
  return list.reduce((a, s) => a + (s.duration || 0), 0) + Math.max(0, list.length - 1) * gap;
}

export const fmtLong = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const clock = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

export class Concert {
  constructor(player) {
    this.p = player;
    this.sl = player.ctx.setlist;
    this.i = player.ctx.index;
    this.gap = this.sl.gap ?? 10;
    this.note = this.sl.notes?.[player.song.id] || '';
    if (this.i === 0 && !player.ctx.auto) { try { sessionStorage.removeItem(START); } catch { /* */ } }
    this.build();
    this.load();
  }

  async load() {
    const all = await db.allSongs();
    const byId = new Map(all.map((s) => [s.id, s]));
    this.rest = this.sl.songs.slice(this.i + 1).map((id) => byId.get(id)).filter(Boolean);
    this.update();
  }

  build() {
    const p = this.p, s = p.song;
    const bar = document.createElement('div');
    bar.className = 'concert-bar';
    bar.innerHTML = `<span class="cc-tag">🎤 Concert ${this.i + 1}/${this.sl.songs.length}</span><span class="cc-time" data-r="cc-time"></span>${this.note ? `<span class="cc-note">📝 ${esc(this.note)}</span>` : ''}<span class="spacer"></span><button class="btn small ghost" data-cc="quit">Quitter</button>`;
    p.el.querySelector('.stage').appendChild(bar);
    bar.addEventListener('click', (e) => { if (e.target.closest('[data-cc="quit"]')) this.quit(); });
    this.$bar = bar;
    // écran d'attente : compte à rebours (morceaux suivants) ou bouton de départ (1er morceau)
    const k = songKey(s);
    const ov = document.createElement('div');
    ov.className = 'concert-ov';
    ov.innerHTML = `<div class="cc-box">
      <small>${this.i ? 'Morceau suivant' : 'Début du concert'} · ${this.i + 1}/${this.sl.songs.length}</small>
      <h2>${esc(s.title || 'Sans titre')}</h2><p class="note">${esc(s.artist || '')}${k ? ` · ${esc(keyName(k))}` : ''}${s.prefs?.capo ? ` · capo ${s.prefs.capo}` : ''}${s.prefs?.transpose ? ` · transposé ${s.prefs.transpose > 0 ? '+' : ''}${s.prefs.transpose}` : ''}</p>
      ${this.note ? `<p class="cc-big-note">📝 ${esc(this.note)}</p>` : ''}
      <div class="cc-count" data-r="cc-n"></div>
      <div class="actions"><button class="btn primary" data-cc="go">▶ ${this.p.ctx.auto ? 'Lancer maintenant' : 'Lancer le concert'}</button>${this.p.ctx.auto ? '<button class="btn" data-cc="hold">Pause</button>' : ''}<button class="btn ghost" data-cc="quit">Quitter</button></div></div>`;
    p.el.appendChild(ov);
    this.$ov = ov;
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cc]');
      if (!b) return;
      if (b.dataset.cc === 'go') this.start();
      else if (b.dataset.cc === 'hold') { clearInterval(this.timer); ov.querySelector('[data-r="cc-n"]').textContent = 'En pause'; b.remove(); }
      else if (b.dataset.cc === 'quit') this.quit();
    });
    if (p.ctx.auto && this.gap > 0) {
      let n = this.gap;
      const show = () => { const e = ov.querySelector('[data-r="cc-n"]'); if (e) e.textContent = n; };
      show();
      this.timer = setInterval(() => { n--; if (n <= 0) { clearInterval(this.timer); this.start(); } else show(); }, 1000);
    } else if (p.ctx.auto) setTimeout(() => this.start(), 300);
    this.tick = setInterval(() => this.update(), 1000);
  }

  async start() {
    clearInterval(this.timer);
    this.$ov?.remove(); this.$ov = null;
    try { if (!sessionStorage.getItem(START)) sessionStorage.setItem(START, String(Date.now())); } catch { /* */ }
    const p = this.p;
    // attendre que l'audio soit prêt
    for (let k = 0; k < 50 && !p.engine.tracks?.length && p.song?.stems?.length; k++) await new Promise((r) => setTimeout(r, 100));
    if (!p.engine.playing) p.togglePlay();
  }

  update() {
    const p = this.p;
    const e = this.$bar?.querySelector('[data-r="cc-time"]');
    if (!e || !p.song) return;
    const cur = Math.max(0, (p.song.duration || p.engine.duration || 0) - p.engine.currentTime);
    const left = cur + (this.rest || []).reduce((a, s) => a + (s.duration || 0) + this.gap, 0);
    let started = 0; try { started = +sessionStorage.getItem(START) || 0; } catch { /* */ }
    e.textContent = `${started ? `depuis ${fmtLong((Date.now() - started) / 1000)} · ` : ''}reste ${left >= 60 ? fmtLong(left) : fmtTime(left)} · fin vers ${clock(Date.now() + left * 1000)}`;
  }

  /** Fin d'un morceau : on passe au suivant (son écran compte à rebours), ou fin du concert. */
  ended() {
    const p = this.p;
    if (this.i < this.sl.songs.length - 1) { p.app.playFromSetlist(this.sl, this.i + 1, { concert: true, auto: true }); return; }
    let started = 0; try { started = +sessionStorage.getItem(START) || 0; sessionStorage.removeItem(START); } catch { /* */ }
    const ov = document.createElement('div');
    ov.className = 'concert-ov';
    ov.innerHTML = `<div class="cc-box"><h2>Fin du concert 🎉</h2><p>${this.sl.songs.length} morceaux${started ? ` en ${fmtLong((Date.now() - started) / 1000)}` : ''}.</p>
      <div class="actions"><button class="btn primary" data-cc="quit">Retour à la setlist</button></div></div>`;
    ov.addEventListener('click', (e) => { if (e.target.closest('[data-cc]')) this.quit(); });
    p.el.appendChild(ov);
  }

  quit() { this.destroy(); this.p.app.go(`#/setlists/${this.sl.id}`); }

  destroy() { clearInterval(this.timer); clearInterval(this.tick); this.$ov?.remove(); }
}
