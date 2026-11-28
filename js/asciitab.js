// MusiMix — tablatures « texte » (ASCII, ex. sites de tabs : e|---3---| …) affichées comme une vraie tablature.
// Pas de rythme inventé : les notes gardent l'espacement du texte, on dessine 6 cordes, les frettes,
// liés (h/p), glissés (/ \), vibratos (~), notes étouffées (x), barres de mesure.

const STR_RE = /^\s*([eBGDAEbgdaE])\s*[|:]?(-.*|[|0-9x].*)$/;
const BODY_OK = /^[-0-9xXhpbrstv~/\\|.*()^<>=\s]+$/;

/** Ligne de corde ? Renvoie { name, body } ou null. */
function strLine(line) {
  const m = STR_RE.exec(line.replace(/\s+$/, ''));
  if (!m) return null;
  const body = m[2];
  if (!BODY_OK.test(body) || (body.match(/-/g) || []).length < 4) return null;
  return { name: m[1], body };
}

/** Découpe le texte en systèmes de 4 à 7 cordes, avec leur titre de partie (« Intro », « Verse 1 », …). */
export function parseAsciiTab(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const systems = [];
  let label = null;
  for (let i = 0; i < lines.length; i++) {
    const s = strLine(lines[i]);
    if (!s) {
      const t = lines[i].trim();
      if (t && !/https?:|www\.|^tab\b|video|^\W+$/i.test(t) && t.length <= 40) label = t;
      continue;
    }
    const grp = [s];
    while (i + 1 < lines.length && strLine(lines[i + 1])) grp.push(strLine(lines[++i]));
    if (grp.length < 4 || grp.length > 7) continue;
    systems.push({ label, strings: grp.map((g) => g.name), rows: grp.map((g) => g.body) });
    label = null;
  }
  // un titre placé juste avant le 1er système et identique au titre du morceau n'apporte rien : gardé quand même (court)
  return { systems };
}

export function isAsciiTab(text) { return parseAsciiTab(text).systems.length >= 1; }

/** Jetons d'une corde : frettes (nombres), x, techniques, barres. */
function tokens(row) {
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
function systemSvg(sys, c0, c1, cw, sp) {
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
        g += `<text x="${cx}" y="${y(s) + fs * 0.36}" text-anchor="middle" class="tf${t.dead ? ' dead' : ''}" font-size="${fs}">${esc(t.t)}</text>`;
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
  return `<svg class="atab-sys" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${g}</svg>`;
}

/** Tablature complète en HTML, systèmes coupés pour tenir dans `width` px. */
export function renderAsciiTab(parsed, { width = 700, scale = 1 } = {}) {
  const cw = 8.6 * scale, sp = 13 * scale;
  const maxCols = Math.max(12, Math.floor((width - 30) / cw));
  let html = '';
  for (const sys of parsed.systems) {
    let cols = Math.max(...sys.rows.map((r) => r.length));
    // tirets vides en queue retirés une fois pour toutes
    while (cols > 1 && sys.rows.every((r) => (r[cols - 1] || '-') === '-' || r[cols - 1] === ' ')) cols--;
    if (sys.label) html += `<h4 class="atab-h">${esc(sys.label)}</h4>`;
    const cuts = cutCols(sys.rows, cols);
    let c0 = 0;
    while (c0 < cols) {
      let c1 = Math.min(cols, c0 + maxCols);
      if (c1 < cols) { const k = cuts.filter((c) => c > c0 + maxCols * 0.5 && c < c1).pop(); if (k) c1 = k; }
      html += systemSvg(sys, c0, c1, cw, sp);
      c0 = c1;
    }
  }
  return html || '<p class="note">Aucune tablature reconnue dans ce texte.</p>';
}

/** Vue « Partition » pour une tablature texte (même interface que ScoreView, sans calage rythmique). */
export class AsciiTabView {
  constructor(host, opts) { this.host = host; this.o = opts; this.score = null; this._downs = []; this._off = 0; }
  get cfg() { return this.o.song.score; }
  async mount(bytes) {
    this.text = new TextDecoder().decode(bytes);
    this.parsed = parseAsciiTab(this.text);
    this.draw();
    this._ro = new ResizeObserver(() => { const w = this.host.clientWidth; if (Math.abs(w - (this._w || 0)) > 20) this.draw(); });
    this._ro.observe(this.host);
    this.o.onTracks?.([{ i: 0, name: 'Tablature' }], 0);
    this.o.onStatus?.('Tablature texte : sans rythme, elle ne défile pas avec la musique.');
  }
  draw() {
    this._w = this.host.clientWidth || 700;
    this.host.innerHTML = `<div class="atab">${renderAsciiTab(this.parsed, { width: Math.min(this._w - 24, 1100), scale: this.cfg.scale || 1 })}</div>`;
  }
  setScale(f) { this.cfg.scale = Math.max(0.6, Math.min(2, Math.round(f * 10) / 10)); this.o.save?.(); this.draw(); }
  setLayout() {} setTrack() {} nudge() {} applySync() {} autoStart() {} update() {} userPlay() {}
  scoreLyrics() { return null; }
  scoreChords() { return []; }
  destroy() { this._ro?.disconnect(); this.host.innerHTML = ''; }
}
