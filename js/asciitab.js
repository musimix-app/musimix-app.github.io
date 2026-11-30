// MusiMix — tablatures « texte » (ASCII, ex. sites de tabs : e|---3---| …) affichées comme une vraie tablature.
// Pas de rythme inventé : les notes gardent l'espacement du texte, on dessine 6 cordes, les frettes,
// liés (h/p), glissés (/ \), vibratos (~), notes étouffées (x), barres de mesure.

const STR_RE = /^\s*([eBGDAEbgdaE])\s*[|:]?(-.*|[|0-9x].*)$/;
const BODY_OK = /^[-0-9xXhpbrstv~/\\|.*()^<>=\s]+$/;

// « x4 », « (x2) », « ×3 » écrit au bout d'une corde
const TAIL_REP = /([|\-])\s+\(?\s*[x×]\s*(\d{1,2})\s*\)?\s*$/;

/** Ligne de corde ? Renvoie { name, body, rep } ou null. */
function strLine(line) {
  let l = line.replace(/\s+$/, ''), rep = null;
  const tr = TAIL_REP.exec(l);
  if (tr) { rep = +tr[2]; l = l.slice(0, tr.index + 1); }
  const m = STR_RE.exec(l);
  if (!m) return null;
  const body = m[2];
  if (!BODY_OK.test(body) || (body.match(/-/g) || []).length < 4) return null;
  return { name: m[1], body, rep };
}

/**
 * Indication de reprise dans un titre de partie ou une ligne de texte :
 * nombre de fois (« x4 », « 4x », « 4 fois », « repeat 3 ») ou 'loop' (« à répéter tout au long de la chanson », « repeat throughout »).
 */
export function repeatOf(text) {
  const t = String(text || '');
  const n = /(?:^|[\s([])(?:x|×)\s*(\d{1,2})\b|\b(\d{1,2})\s*(?:x|×|fois|times)\b|\brep(?:eat|é?t[ée]r?)\s*(\d{1,2})\b/i.exec(t);
  if (n) { const k = +(n[1] || n[2] || n[3]); if (k >= 2 && k <= 64) return k; }
  if (/tout au long|toute la (?:chanson|musique)|tout le morceau|en boucle|throughout|whole song|all song|entire song|r[ée]p[ée]t|repeat|loop/i.test(t)) return 'loop';
  return null;
}
const REP_ONLY = /^\s*[[(]?\s*(?:[x×]\s*\d{1,2}|\d{1,2}\s*(?:x|×|fois|times))\s*[\])]?\s*$/i;

/** Découpe le texte en systèmes de 4 à 7 cordes, avec leur titre de partie (« Intro », « Verse 1 », …). */
export function parseAsciiTab(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const systems = [];
  let label = null;
  for (let i = 0; i < lines.length; i++) {
    const s = strLine(lines[i]);
    if (!s) {
      const t = lines[i].trim();
      // « x4 » seul sur la ligne juste après une tab : s'applique à cette tab
      if (t && REP_ONLY.test(t) && systems.length && label == null) { systems[systems.length - 1].repeat = repeatOf(t); continue; }
      if (t && !/https?:|www\.|^tab\b|video|^\W+$/i.test(t) && t.length <= 60) label = t;
      continue;
    }
    const grp = [s];
    while (i + 1 < lines.length && strLine(lines[i + 1])) grp.push(strLine(lines[++i]));
    if (grp.length < 4 || grp.length > 7) continue;
    const repeat = grp.find((g) => g.rep)?.rep || repeatOf(label);
    systems.push({ label, strings: grp.map((g) => g.name), rows: grp.map((g) => g.body), ...(repeat ? { repeat } : {}) });
    label = null;
  }
  // un titre placé juste avant le 1er système et identique au titre du morceau n'apporte rien : gardé quand même (court)
  return { systems };
}

/** Reprises choisies à la main (score.repeats : { n° de partie : 1 | 2… | 'loop' }) : remplacent celles du texte. */
export function applyRepeats(parsed, repeats) {
  for (const [k, v] of Object.entries(repeats || {})) {
    const sys = parsed.systems[+k];
    if (!sys) continue;
    if (v === 'auto' || v == null) continue;
    sys.repeat = v === 1 ? 1 : v;
  }
  return parsed;
}

export function isAsciiTab(text) { return parseAsciiTab(text).systems.length >= 1; }

/** Jetons d'une corde : frettes (nombres), x, techniques, barres. */
export function tokens(row) {
  const out = [];
  for (let c = 0; c < row.length; c++) {
    const ch = row[c];
    if (/\d/.test(ch)) {
      let j = c; while (j + 1 < row.length && /\d/.test(row[j + 1]) && j - c < 1) j++;
      out.push({ k: 'n', c, w: j - c + 1, t: row.slice(c, j + 1) }); c = j;
    } else if (ch === 'x' || ch === 'X') out.push({ k: 'n', c, w: 1, t: '×', dead: true });
    else if (ch === 'h' || ch === 'p' || ch === 'b' || ch === 'r') out.push({ k: 'lig', c, t: ch });
    else if (ch === '/' || ch === '\\') out.push({ k: 'sl', c, t: ch });
    else if (ch === '~') out.push({ k: 'vib', c });
    else if (ch === '|') out.push({ k: 'bar', c });
  }
  return out;
}

/** Colonnes où l'on peut couper un système trop large (toutes les cordes sur un « - » ou une barre). */
function cutCols(rows, cols) {
  const ok = [];
  for (let c = 0; c < cols; c++) if (rows.every((r) => (r[c] || '-') === '-' || r[c] === '|')) ok.push(c);
  return ok;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Un morceau de système en SVG (colonnes c0..c1). */
function systemSvg(sys, c0, c1, cw, sp, si = 0) {
  const n = sys.rows.length;
  const padL = 18, padT = 16, padB = 8;
  const W = padL + (c1 - c0) * cw + 6, H = padT + (n - 1) * sp + padB;
  const x = (c) => padL + (c - c0 + 0.5) * cw;
  const y = (s) => padT + s * sp;
  const fs = Math.round(sp * 0.92);
  let g = '';
  for (let s = 0; s < n; s++) {
    g += `<line x1="${padL}" x2="${W - 6}" y1="${y(s)}" y2="${y(s)}" class="tl"/>`;
    g += `<text x="4" y="${y(s) + fs * 0.35}" class="tn" font-size="${fs * 0.75}">${esc(sys.strings[s])}</text>`;
  }
  // barres de mesure communes à toutes les cordes
  const bars = new Set();
  for (let c = c0; c < c1; c++) if (sys.rows.every((r) => r[c] === '|')) bars.add(c);
  bars.forEach((c) => { g += `<line x1="${x(c)}" x2="${x(c)}" y1="${y(0)}" y2="${y(n - 1)}" class="tb"/>`; });
  sys.rows.forEach((row, s) => {
    const tk = tokens(row).filter((t) => t.c >= c0 && t.c < c1);
    tk.forEach((t, i) => {
      if (t.k === 'n') {
        const cx = x(t.c + (t.w - 1) / 2), wd = Math.max(cw * t.w, fs * 0.62 * t.t.length) + 2;
        g += `<rect x="${cx - wd / 2}" y="${y(s) - fs / 2}" width="${wd}" height="${fs}" class="tk"/>`;
        g += `<text x="${cx}" y="${y(s) + fs * 0.36}" text-anchor="middle" class="tf${t.dead ? ' dead' : ''}" data-k="${si}:${t.c}" font-size="${fs}">${esc(t.t)}</text>`;
      } else if (t.k === 'lig') {
        const a = [...tk.slice(0, i)].reverse().find((u) => u.k === 'n'), b = tk.slice(i + 1).find((u) => u.k === 'n');
        const xa = a ? x(a.c + (a.w - 1) / 2) : x(t.c - 1), xb = b ? x(b.c) : x(t.c + 1), yy = y(s) - fs * 0.55;
        g += `<path d="M${xa} ${yy} Q${(xa + xb) / 2} ${yy - sp * 0.55} ${xb} ${yy}" class="ta"/>`;
        g += `<text x="${(xa + xb) / 2}" y="${yy - sp * 0.42}" text-anchor="middle" class="tt" font-size="${fs * 0.6}">${t.t}</text>`;
      } else if (t.k === 'sl') {
        const up = t.t === '/', x0 = x(t.c) - cw * 0.45, x1 = x(t.c) + cw * 0.45, d = fs * 0.32;
        g += `<line x1="${x0}" x2="${x1}" y1="${y(s) + (up ? d : -d)}" y2="${y(s) + (up ? -d : d)}" class="ts"/>`;
      } else if (t.k === 'vib') {
        const x0 = x(t.c) - cw * 0.5, yy = y(s) - fs * 0.62, w = cw;
        g += `<path d="M${x0} ${yy} q${w / 4} -3 ${w / 2} 0 t${w / 2} 0" class="ta"/>`;
      }
    });
  });
  const cur = `<rect class="tcur" x="0" y="${padT - sp * 0.7}" width="${cw * 1.3}" height="${(n - 1) * sp + sp * 1.4}" rx="3" visibility="hidden"/>`;
  return `<svg class="atab-sys" data-sys="${si}" data-c0="${c0}" data-c1="${c1}" data-cw="${cw}" data-pl="${padL}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${cur}${g}</svg>`;
}

/** Tablature complète en HTML, systèmes coupés pour tenir dans `width` px. */
export function renderAsciiTab(parsed, { width = 700, scale = 1 } = {}) {
  const cw = 8.6 * scale, sp = 13 * scale;
  const maxCols = Math.max(12, Math.floor((width - 30) / cw));
  let html = '';
  parsed.systems.forEach((sys, si) => {
    let cols = Math.max(...sys.rows.map((r) => r.length));
    // tirets vides en queue retirés une fois pour toutes
    while (cols > 1 && sys.rows.every((r) => (r[cols - 1] || '-') === '-' || r[cols - 1] === ' ')) cols--;
    const rp = sys.repeat === 'loop' ? '↻ en boucle' : sys.repeat > 1 ? `× ${sys.repeat}` : sys.repeat === 1 ? '1 fois' : '';
    html += `<h4 class="atab-h" data-sys="${si}" title="Touche pour dire combien de fois cette partie est jouée">${sys.label ? esc(sys.label) : `<span class="atab-np">Partie ${si + 1}</span>`} <span class="atab-rep${rp ? '' : ' auto'}">${rp || '↻'}<b class="atab-pass"></b></span></h4>`;
    const cuts = cutCols(sys.rows, cols);
    let c0 = 0;
    while (c0 < cols) {
      let c1 = Math.min(cols, c0 + maxCols);
      if (c1 < cols) { const k = cuts.filter((c) => c > c0 + maxCols * 0.5 && c < c1).pop(); if (k) c1 = k; }
      html += systemSvg(sys, c0, c1, cw, sp, si);
      c0 = c1;
    }
  });
  return html || '<p class="note">Aucune tablature reconnue dans ce texte.</p>';
}

/** Vue « Partition » pour une tablature texte (même interface que ScoreView, sans calage rythmique). */
export class AsciiTabView {
  constructor(host, opts) { this.host = host; this.o = opts; this.score = null; this._downs = []; this._off = 0; this.cur = -1; }
  get cfg() { return this.o.song.score; }
  async mount(bytes) {
    this.text = new TextDecoder().decode(bytes);
    this.parsed = applyRepeats(parseAsciiTab(this.text), this.cfg.repeats);
    this.setSync(this.cfg.tabSync, false);
    this.draw();
    this._ro = new ResizeObserver(() => { const w = this.host.clientWidth; if (Math.abs(w - (this._w || 0)) > 20) this.draw(); });
    this._ro.observe(this.host);
    this.host.addEventListener('click', (e) => this.onClick(e));
    this.o.onTracks?.([{ i: 0, name: 'Tablature' }], 0);
  }
  status() {
    this.o.onStatus?.(this.ev?.length ? 'Tablature calée sur l’audio : elle suit la musique (touche une note pour y aller).' : 'Tablature texte pas encore calée : « Caler sur l’audio » pour qu’elle suive la musique.');
  }
  setSync(ts, redraw = true) {
    this.ev = (ts?.ev || []).filter((e) => e[2] != null).map(([sys, col, t, pass]) => ({ sys, col, t, pass: pass || 1 })).sort((a, b) => a.t - b.t);
    this.cur = -1;
    this.status();
    if (redraw) this.draw();
  }
  draw() {
    this._w = this.host.clientWidth || 700;
    this.host.innerHTML = `<div class="atab">${renderAsciiTab(this.parsed, { width: Math.min(this._w - 24, 1100), scale: this.cfg.scale || 1 })}</div>`;
    this.svgs = [...this.host.querySelectorAll('.atab-sys')].map((el) => ({ el, sys: +el.dataset.sys, c0: +el.dataset.c0, c1: +el.dataset.c1, cw: +el.dataset.cw, pl: +el.dataset.pl }));
    if (this.ev?.length) this.svgs.forEach((s) => s.el.classList.add('synced'));
    const k = this.cur; this.cur = -1; this._svg = null;
    if (k >= 0) this.show(k, false);
  }
  /** Trame d'affichage : met en avant la note jouée. */
  update(t) {
    if (!this.ev?.length) return;
    const ev = this.ev;
    let lo = 0, hi = ev.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (ev[m].t <= t + 0.03) { k = m; lo = m + 1; } else hi = m - 1; }
    if (k !== this.cur) this.show(k, true);
  }
  show(k, scroll) {
    const prev = this.host.querySelectorAll('.tnow');
    prev.forEach((x) => x.classList.remove('tnow'));
    if (this._svg) this._svg.el.querySelector('.tcur')?.setAttribute('visibility', 'hidden');
    this.cur = k;
    if (k < 0) return;
    const e = this.ev[k];
    const sv = this.svgs.find((s) => s.sys === e.sys && e.col >= s.c0 && e.col < s.c1);
    if (!sv) return;
    const r = sv.el.querySelector('.tcur');
    r.setAttribute('x', sv.pl + (e.col - sv.c0) * sv.cw - sv.cw * 0.15);
    r.setAttribute('visibility', 'visible');
    sv.el.querySelectorAll(`[data-k="${e.sys}:${e.col}"]`).forEach((x) => x.classList.add('tnow'));
    // partie répétée : quel passage est joué (« passage 3 »)
    if (e.sys !== this._passSys || e.pass !== this._pass) {
      this.host.querySelectorAll('.atab-pass').forEach((b) => { b.textContent = ''; });
      const sys = this.parsed.systems[e.sys];
      const b = sys && this.host.querySelector(`.atab-h[data-sys="${e.sys}"] .atab-pass`);
      const many = this.ev.some((x) => x.sys === e.sys && x.pass > 1);
      if (b && many) b.textContent = ` passage ${e.pass}${typeof sys.repeat === 'number' && sys.repeat > 1 ? ` / ${sys.repeat}` : ''}`;
      this._passSys = e.sys; this._pass = e.pass;
    }
    if (scroll && sv !== this._svg) {
      const hb = this.host.getBoundingClientRect(), b = sv.el.getBoundingClientRect();
      if (b.top < hb.top + 40 || b.bottom > hb.bottom - 40) this.host.scrollBy({ top: b.top - hb.top - hb.height * 0.3, behavior: 'smooth' });
    }
    this._svg = sv;
  }
  onClick(e) {
    const h = e.target.closest('.atab-h');
    if (h) { this.o.onRepeat?.(+h.dataset.sys, h); return; }
    if (!this.ev?.length) return;
    const el = e.target.closest('.atab-sys');
    const sv = el && this.svgs.find((s) => s.el === el);
    if (!sv) return;
    const b = el.getBoundingClientRect(), vb = el.viewBox.baseVal;
    const xs = ((e.clientX - b.left) / b.width) * vb.width;
    const col = sv.c0 + (xs - sv.pl) / sv.cw;
    // note la plus proche ; si la partie est répétée, le passage le plus proche de l'endroit où on en est
    const now = this.o.engine?.currentTime || 0;
    let best = null;
    for (const ev of this.ev) {
      if (ev.sys !== sv.sys) continue;
      const dc = Math.abs(ev.col - col), bc = best ? Math.abs(best.col - col) : Infinity;
      if (!best || dc < bc - 0.5 || (Math.abs(dc - bc) <= 0.5 && Math.abs(ev.t - now) < Math.abs(best.t - now))) best = ev;
    }
    if (best) this.o.engine?.seek?.(Math.max(0, best.t - 0.05));
  }
  /** Reprises changées à la main : on relit la tab et on redessine. */
  reparse() { this.parsed = applyRepeats(parseAsciiTab(this.text), this.cfg.repeats); this.draw(); }
  setScale(f) { this.cfg.scale = Math.max(0.6, Math.min(2, Math.round(f * 10) / 10)); this.o.save?.(); this.draw(); }
  setLayout() {} setTrack() {} nudge() {} applySync() {} autoStart() {} userPlay() {}
  scoreLyrics() { return null; }
  scoreChords() { return []; }
  destroy() { this._ro?.disconnect(); this.host.innerHTML = ''; }
}
