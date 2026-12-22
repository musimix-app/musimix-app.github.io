// MusiMix — « Ma partie » : chaque musicien voit ce qui le concerne (surtout en direct, sur son propre appareil).
// Chant : les paroles, sans les accords · Guitare / Piano : accords et diagrammes de l'instrument ·
// Basse : la note de basse de chaque accord et sa place sur le manche · Batterie : feuille de route et kit
// (views/drums.js), sans accords. Le choix est gardé sur l'appareil.

import { parseChord, pcName } from './theory.js';

export const PARTS = [['all', 'Tout'], ['voice', 'Chant'], ['guitar', 'Guitare'], ['bass', 'Basse'], ['piano', 'Piano'], ['drums', 'Batterie']];
export const PART_STEMS = { voice: ['vocals', 'backing'], guitar: ['guitar'], bass: ['bass'], piano: ['piano'], drums: ['drums'] };

export function getPart() { try { return localStorage.getItem('mm-part') || 'all'; } catch { return 'all'; } }
export function setPart(p) { try { localStorage.setItem('mm-part', p); } catch { /* */ } }
export function getPartMute() { try { return localStorage.getItem('mm-part-mute') === '1'; } catch { return false; } }
export function setPartMute(on) { try { localStorage.setItem('mm-part-mute', on ? '1' : '0'); } catch { /* */ } }

/** Note de basse d'un accord affiché (« D/F# » → F#, « Am7 » → A). */
export function bassOf(name) {
  if (!name) return name;
  const sl = /\/\s*([A-G][#b♯♭]?)\s*$/.exec(name);
  if (sl) return sl[1];
  const m = /^([A-G][#b♯♭]?)/.exec(name);
  return m ? m[1] : name;
}

const STR = [28, 33, 38, 43]; // Mi1 La1 Ré2 Sol2
const STR_NAMES = ['E', 'A', 'D', 'G'];

/** Manche de basse (4 cordes, cases 0 à 9) : la note de basse (orange) et sa quinte (pâle). */
export function bassSvg(note) {
  const ch = parseChord(note);
  if (!ch) return '';
  const root = ch.bass ?? ch.root, fifth = (root + 7) % 12;
  const F = 9, fw = 26, sh = 18, x0 = 26, y0 = 12;
  const W = x0 + fw * F + 10, H = y0 + sh * 3 + 24;
  const fx = (f) => (f === 0 ? x0 - 12 : x0 + fw * (f - 0.5));
  const sy = (s) => y0 + sh * (3 - s); // corde grave en bas
  let g = '';
  for (let f = 1; f <= F; f++) g += `<line x1="${x0 + fw * f}" y1="${y0}" x2="${x0 + fw * f}" y2="${y0 + sh * 3}" stroke="currentColor" stroke-opacity=".25"/>`;
  g += `<line x1="${x0}" y1="${y0 - 2}" x2="${x0}" y2="${y0 + sh * 3 + 2}" stroke="currentColor" stroke-width="3"/>`;
  for (const f of [3, 5, 7, 9]) g += `<circle cx="${fx(f)}" cy="${y0 + sh * 1.5}" r="3" fill="currentColor" fill-opacity=".15"/>`;
  for (let s = 0; s < 4; s++) {
    g += `<line x1="${x0 - 14}" y1="${sy(s)}" x2="${x0 + fw * F}" y2="${sy(s)}" stroke="currentColor" stroke-opacity=".55" stroke-width="${1.6 - s * 0.25}"/>`;
    g += `<text x="4" y="${sy(s) + 4}" font-size="11" fill="currentColor" fill-opacity=".55">${STR_NAMES[s]}</text>`;
    for (let f = 0; f <= F; f++) {
      const pc = (STR[s] + f) % 12;
      if (pc === root) g += `<circle cx="${fx(f)}" cy="${sy(s)}" r="7.5" fill="var(--chord)"/><text x="${fx(f)}" y="${sy(s) + 3.5}" font-size="10" font-weight="700" text-anchor="middle" fill="#fff">${f}</text>`;
      else if (pc === fifth) g += `<circle cx="${fx(f)}" cy="${sy(s)}" r="5" fill="var(--chord)" fill-opacity=".28"/>`;
    }
  }
  for (const f of [3, 5, 7, 9]) g += `<text x="${fx(f)}" y="${H - 4}" font-size="10" text-anchor="middle" fill="currentColor" fill-opacity=".5">${f}</text>`;
  return `<svg class="bass-neck" viewBox="0 0 ${W} ${H}" role="img" aria-label="Basse : ${pcName(root)}">${g}</svg>`;
}
