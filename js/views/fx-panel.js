// MusiMix — panneau « Effets » d'une piste : rack façon studio, boutons rotatifs, préréglages,
// réglage automatique, comparaison avec / sans effets.

import { esc, icon, dialog, toast } from '../ui.js';
import { db } from '../db.js';
import { normFx, applyPresetFx, PRESETS, REVERBS, SAT_TYPES, MOD_TYPES, DELAY_TYPES, DELAY_SYNC, SCALE_NAMES, fxActive } from '../fx.js';
import { STEM_KINDS } from '../songs.js';
import { keyName } from '../theory.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fr = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toString().replace('.', ',');
const sgn = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fr(Math.abs(v), d)}`;
const hz = (v) => (v >= 1000 ? `${fr(v / 1000, v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`);

// définition des boutons : chemin, nom, min, max, défaut, échelle, format
const K = {
  'tune.strength': ['Correction', 0, 1, 0.85, 'lin', (v) => `${Math.round(v * 100)} %`],
  'tune.speed': ['Vitesse', 0, 200, 40, 'lin', (v) => (v < 1 ? 'robot' : `${Math.round(v)} ms`)],
  'tune.shift': ['Décalage', -12, 12, 0, 'step', (v) => (v ? `${sgn(v, 0)} ½ton` : '0')],
  'tune.harmMix': ['Vol. harmonie', 0, 1, 0.5, 'lin', (v) => `${Math.round(v * 100)} %`],
  'tune.hum': ['Humain', 0, 0.5, 0, 'lin', (v) => `${Math.round(v * 200)} %`],
  'tune.mix': ['Mélange', 0, 1, 1, 'lin', (v) => `${Math.round(v * 100)} %`],
  'gate.thr': ['Seuil', -80, -20, -50, 'lin', (v) => `${Math.round(v)} dB`],
  'deess.amount': ['Intensité', 0, 1, 0.45, 'lin', (v) => `${Math.round(v * 100)} %`],
  'deess.freq': ['Fréquence', 3500, 10000, 6500, 'log', hz],
  'eq.lowcut': ['Coupe-bas', 20, 500, 0, 'log-off-lo', (v) => (v ? hz(v) : 'off')],
  'eq.low': ['Grave', -12, 12, 0, 'lin', (v) => `${sgn(v)} dB`],
  'eq.mid': ['Médium', -12, 12, 0, 'lin', (v) => `${sgn(v)} dB`],
  'eq.midF': ['Fréq. médium', 150, 6000, 1000, 'log', hz],
  'eq.high': ['Aigu', -12, 12, 0, 'lin', (v) => `${sgn(v)} dB`],
  'eq.air': ['Air', -8, 8, 0, 'lin', (v) => `${sgn(v)} dB`],
  'eq.highcut': ['Coupe-haut', 1500, 20000, 0, 'log-off-hi', (v) => (v ? hz(v) : 'off')],
  'comp.thr': ['Seuil', -50, 0, -18, 'lin', (v) => `${Math.round(v)} dB`],
  'comp.ratio': ['Ratio', 1, 20, 3, 'log', (v) => `${fr(v)}:1`],
  'comp.attack': ['Attaque', 0.5, 100, 8, 'log', (v) => `${fr(v, v < 10 ? 1 : 0)} ms`],
  'comp.release': ['Relâchement', 20, 1000, 140, 'log', (v) => `${Math.round(v)} ms`],
  'comp.makeup': ['Gain', -6, 12, 0, 'lin', (v) => `${sgn(v ?? 0)} dB`],
  'sat.drive': ['Drive', 0, 36, 6, 'lin', (v) => `${Math.round(v)} dB`],
  'sat.tone': ['Tonalité', 1000, 18000, 9000, 'log', hz],
  'sat.mix': ['Mélange', 0, 1, 1, 'lin', (v) => `${Math.round(v * 100)} %`],
  'mod.rate': ['Vitesse', 0.02, 2, 0.8, 'log', (v) => `${fr(v, 2)}`],
  'mod.depth': ['Profondeur', 0, 1, 0.5, 'lin', (v) => `${Math.round(v * 100)} %`],
  'mod.mix': ['Mélange', 0, 1, 0.45, 'lin', (v) => `${Math.round(v * 100)} %`],
  'width.amount': ['Largeur', 0, 2, 1.4, 'lin', (v) => (v < 0.02 ? 'mono' : `${Math.round(v * 100)} %`)],
  'delay.time': ['Temps', 30, 1500, 350, 'log', (v) => `${Math.round(v)} ms`],
  'delay.fb': ['Répétitions', 0, 0.9, 0.3, 'lin', (v) => `${Math.round(v * 100)} %`],
  'delay.tone': ['Couleur', 0, 1, 0.55, 'lin', (v) => (v < 0.3 ? 'sombre' : v > 0.7 ? 'brillant' : 'naturel')],
  'delay.mix': ['Niveau', 0, 0.8, 0.18, 'lin', (v) => `${Math.round(v * 100)} %`],
  'reverb.mix': ['Niveau', 0, 1, 0.25, 'lin', (v) => `${Math.round(v * 100)} %`],
  'reverb.size': ['Durée', 0.3, 3, 1, 'log', (v) => `${Math.round(v * 100)} %`],
  'reverb.pre': ['Pré-délai', 0, 200, 20, 'lin', (v) => `${Math.round(v)} ms`],
  'reverb.damp': ['Amortiss.', 0, 1, 0.5, 'lin', (v) => `${Math.round(v * 100)} %`],
  'reverb.lowcut': ['Coupe-bas', 20, 1000, 180, 'log', hz],
  'reverb.bright': ['Brillance', 0, 1, 0.65, 'lin', (v) => `${Math.round(v * 100)} %`],
  'reverb.width': ['Largeur', 0, 1.5, 1, 'lin', (v) => `${Math.round(v * 100)} %`],
  pan: ['Gauche / droite', -1, 1, 0, 'lin', (v) => (Math.abs(v) < 0.02 ? 'centre' : `${v < 0 ? 'G' : 'D'} ${Math.round(Math.abs(v) * 100)}`)],
};

function toPos(def, v) {
  const [, min, max, , sc] = def;
  if (sc === 'log-off-lo') return !v ? 0 : 0.04 + 0.96 * Math.log(clamp(v, min, max) / min) / Math.log(max / min);
  if (sc === 'log-off-hi') return !v ? 1 : 0.96 * Math.log(clamp(v, min, max) / min) / Math.log(max / min);
  if (sc === 'log') return Math.log(clamp(v, min, max) / min) / Math.log(max / min);
  return (clamp(v ?? def[3], min, max) - min) / (max - min);
}
function fromPos(def, p) {
  const [, min, max, , sc] = def;
  p = clamp(p, 0, 1);
  if (sc === 'log-off-lo') return p < 0.04 ? 0 : Math.round(min * (max / min) ** ((p - 0.04) / 0.96));
  if (sc === 'log-off-hi') return p > 0.96 ? 0 : Math.round(min * (max / min) ** (p / 0.96));
  if (sc === 'log') { const v = min * (max / min) ** p; return v > 100 ? Math.round(v) : Math.round(v * 100) / 100; }
  if (sc === 'step') return Math.round(min + p * (max - min));
  const v = min + p * (max - min);
  return Math.round(v * 100) / 100;
}

function knobHtml(path, label) {
  const def = K[path];
  return `<div class="fxk" data-k="${path}" tabindex="0" role="slider" aria-label="${esc(label || def[0])}">
    <svg viewBox="0 0 48 48"><path class="kt" d="${arc(0, 1)}"/><path class="kv" d=""/><circle class="kc" cx="24" cy="24" r="14"/><line class="kp" x1="24" y1="24" x2="24" y2="13"/></svg>
    <b class="kval"></b><span>${esc(label || def[0])}</span></div>`;
}

function arc(p0, p1) {
  const a0 = (-135 + 270 * p0) * Math.PI / 180, a1 = (-135 + 270 * p1) * Math.PI / 180;
  const r = 20, cx = 24, cy = 24;
  const x0 = cx + r * Math.sin(a0), y0 = cy - r * Math.cos(a0), x1 = cx + r * Math.sin(a1), y1 = cy - r * Math.cos(a1);
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} ${a1 > a0 ? 1 : 0} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const SECTIONS = [
  ['tune', 'Autotune', 'corrige la justesse sur la gamme du morceau, du naturel à l’effet robot'],
  ['clean', 'Nettoyage', 'porte de bruit (souffle entre les phrases) et dé-esseur (« s » qui sifflent)'],
  ['eq', 'Égaliseur', 'grave, médium, aigu'],
  ['comp', 'Compresseur', 'rend le niveau plus régulier, la voix passe devant'],
  ['sat', 'Saturation', 'chaleur, grain, ou franchement saturé'],
  ['mod', 'Modulation', 'chorus, doubleur, flanger, phaser…'],
  ['width', 'Largeur stéréo', 'élargit le son entre gauche et droite'],
  ['delay', 'Écho', 'calé sur le tempo du morceau'],
  ['reverb', 'Réverbération', 'l’espace autour du son'],
];

export function openFxPanel(player, id) {
  const s = player.song;
  const st = s.stems.find((x) => x.id === id);
  if (!st) return;
  const eng = player.engine;
  const mix = () => (s.mix[id] = s.mix[id] || { vol: 1 });
  return openFxPanelFor(player, {
    label: st.label, kind: st.kind, color: STEM_KINDS[st.kind]?.color,
    fx: mix().fx,
    apply: (fx) => { eng.setTrackFx(id, fx); mix().fx = JSON.parse(JSON.stringify(fx)); player.saveSong(); player.updateFxButtons?.(); },
    chain: () => eng.tracks.find((x) => x.id === id)?.fx,
    pan: { get: () => mix().pan ?? 0, set: (v) => { mix().pan = v; eng.setTrack(id, { pan: v }); player.saveSong(); } },
    auto: () => autoFor(s, st),
    onClose: () => player.renderMixer?.(),
  });
}

/**
 * Panneau d'effets pour une cible quelconque (piste du mixage, ou écoute en direct du micro).
 * T : { label, kind, color, fx, apply(fx), chain(), pan?: {get,set}, auto?: () => Promise<{fx,light}>, live?: { latency() }, onClose? }
 */
export function openFxPanelFor(player, T) {
  const eng = player.engine;
  const st = { label: T.label, kind: T.kind };
  const tr = () => ({ fx: T.chain?.(), meter: T.chain?.()?.meter });
  const hasWorklet = () => T.chain?.()?.worklet !== false;
  let fx = normFx(T.fx);
  if (!T.fx) fx.on = true;
  const info = player.fxInfo();
  const kindLbl = STEM_KINDS[st.kind]?.label || '';
  const presetOpts = () => {
    const mine = PRESETS.filter((p) => p.for.includes(st.kind));
    const rest = PRESETS.filter((p) => !p.for.includes(st.kind));
    const opt = (p) => `<option value="${p.id}" ${fx.preset === p.id ? 'selected' : ''}>${esc(p.label)}</option>`;
    return `<option value="" ${!fx.preset ? 'selected' : ''}>${fx.preset === 'auto' ? '' : ''}Personnalisé</option>
      ${fx.preset === 'auto' ? '<option value="auto" selected>✨ Réglage auto</option>' : ''}
      ${mine.length ? `<optgroup label="Pour ${esc(kindLbl.toLowerCase() || 'cette piste')}">${mine.map(opt).join('')}</optgroup>` : ''}
      <optgroup label="${mine.length ? 'Autres' : 'Préréglages'}">${rest.map(opt).join('')}</optgroup>`;
  };
  const keyTxt = info.key ? keyName(info.key) : null;
  const sec = (k, body) => {
    const [, title, note] = SECTIONS.find((x) => x[0] === k);
    return `<section class="fx-sec" data-sec="${k}"><header><label class="switch"><input type="checkbox" data-on="${k}"><i></i></label>
      <div><h3>${title}</h3><small>${note}</small></div><span class="fx-meter" data-m="${k}"></span></header><div class="fx-body">${body}</div></section>`;
  };
  const sel = (path, opts) => `<select class="sel-sm" data-sel="${path}">${Object.entries(opts).map(([v, o]) => `<option value="${v}">${esc(typeof o === 'string' ? o : o.label)}</option>`).join('')}</select>`;
  const html = `<div class="fx-dlg">
    <div class="fx-head">
      <div class="fx-title"><i style="background:${T.color || STEM_KINDS[st.kind]?.color || 'var(--c-other)'}"></i><div><small>${T.live ? 'Effets en direct' : 'Effets'}</small><h2>${esc(st.label)}</h2></div></div>
      <button class="icon-btn fx-play" data-a="play" aria-label="Lecture">${icon(eng.playing ? 'pause' : 'play')}</button>
      <label class="fx-ab" title="Compare avec et sans effets"><span>Effets</span><label class="switch"><input type="checkbox" data-a="all"><i></i></label></label>
      <button class="icon-btn" data-close="" aria-label="Fermer">${icon('close')}</button>
    </div>
    <div class="fx-scroll">
      <div class="fx-top">
        ${T.auto ? `<button class="btn fx-auto" data-a="auto">${icon('sparkle')} Réglage auto</button>` : ''}
        <select class="fx-preset" data-a="preset" aria-label="Préréglage">${presetOpts()}</select>
        <button class="btn ghost small" data-a="reset">Tout enlever</button>
      </div>
      ${T.live ? `<p class="note fx-auto-note">Chante ou joue : tu entends les réglages tout de suite. Ils seront aussi posés sur ta prise (modifiables ensuite). <b data-r="lat"></b></p>`
        : `<p class="note fx-auto-note" data-r="auto-note">« Réglage auto » écoute la piste et règle tout pour un son propre et agréable. Tu peux ensuite retoucher.</p>`}
      <div class="fx-pan">${T.pan ? knobHtml('pan') : ''}<p class="note">Tout se règle en écoutant${T.live ? '' : ' : lance la lecture ▶ et tourne les boutons'}. Double-clic (ou double-toucher) sur un bouton : valeur de départ.</p></div>
      ${sec('reverb', `<div class="rv-types">${Object.entries(REVERBS).map(([k, r]) => `<button data-rv="${k}"><b>${esc(r.label)}</b><small>${esc(r.note)}</small></button>`).join('')}</div>
        <div class="fxk-row">${['reverb.mix', 'reverb.size', 'reverb.pre', 'reverb.damp', 'reverb.lowcut', 'reverb.bright', 'reverb.width'].map((p) => knobHtml(p)).join('')}</div>`)}
      ${sec('eq', `<canvas class="eq-curve" width="600" height="120"></canvas><div class="fxk-row">${['eq.lowcut', 'eq.low', 'eq.mid', 'eq.midF', 'eq.high', 'eq.air', 'eq.highcut'].map((p) => knobHtml(p)).join('')}</div>`)}
      ${sec('comp', `<div class="fxk-row">${['comp.thr', 'comp.ratio', 'comp.attack', 'comp.release', 'comp.makeup'].map((p) => knobHtml(p)).join('')}</div><div class="gr"><span>Réduction</span><div class="gr-bar"><i data-r="gr"></i></div><b data-r="grv">0 dB</b></div>`)}
      ${sec('tune', `<div class="fx-opts"><span class="seg" data-r="tune-style"><button data-ts="nat">Naturel</button><button data-ts="pop">Pop</button><button data-ts="robot">Robot</button></span>
          <label>Gamme ${sel('tune.scale', { ...SCALE_NAMES, auto: `Gamme du morceau${keyTxt ? ` (${keyTxt})` : ' (inconnue : chromatique)'}` })}</label>
          <label>Harmonie ${sel('tune.harm', { 0: 'aucune', 3: 'tierce au-dessus', 5: 'quinte au-dessus', 6: 'sixte au-dessus', '-3': 'tierce en dessous', 12: 'octave au-dessus', '-12': 'octave en dessous' })}</label></div>
        <div class="fxk-row">${['tune.strength', 'tune.speed', 'tune.shift', 'tune.harmMix', 'tune.hum', 'tune.mix'].map((p) => knobHtml(p)).join('')}</div>
        <p class="note">Marche sur une voix seule (une prise au micro, ou la voix séparée). Plus la vitesse est basse, plus l’effet est marqué ; à 0 : effet robot.</p>`)}
      ${sec('clean', `<div class="fx-sub"><label class="switch"><input type="checkbox" data-on="gate"><i></i></label><b>Porte de bruit</b><span class="led" data-r="gate-led"></span></div>
        <div class="fxk-row">${knobHtml('gate.thr')}</div>
        <div class="fx-sub"><label class="switch"><input type="checkbox" data-on="deess"><i></i></label><b>Dé-esseur</b><small data-r="deess-v"></small></div>
        <div class="fxk-row">${['deess.amount', 'deess.freq'].map((p) => knobHtml(p)).join('')}</div>`)}
      ${sec('sat', `<div class="fx-opts"><label>Type ${sel('sat.type', SAT_TYPES)}</label><small class="note" data-r="sat-note"></small></div><div class="fxk-row">${['sat.drive', 'sat.tone', 'sat.mix'].map((p) => knobHtml(p)).join('')}</div>`)}
      ${sec('mod', `<div class="fx-opts"><label>Type ${sel('mod.type', MOD_TYPES)}</label><small class="note" data-r="mod-note"></small></div><div class="fxk-row">${['mod.rate', 'mod.depth', 'mod.mix'].map((p) => knobHtml(p)).join('')}</div>`)}
      ${sec('width', `<div class="fxk-row">${knobHtml('width.amount')}</div><p class="note">Sans effet sur une piste mono : mets plutôt le Doubleur (Modulation).</p>`)}
      ${sec('delay', `<div class="fx-opts"><label>Type ${sel('delay.type', DELAY_TYPES)}</label>
          <label>Tempo ${sel('delay.sync', Object.fromEntries(Object.keys(DELAY_SYNC).map((k) => [k, k === 'ms' ? 'libre (ms)' : `${k.replace('.', ' pointée').replace('T', ' triolet')}`])))}</label>
          <small class="note">${info.bpm ? `${Math.round(info.bpm)} bpm` : 'tempo inconnu : temps libre'}</small></div>
        <div class="fxk-row">${['delay.time', 'delay.fb', 'delay.tone', 'delay.mix'].map((p) => knobHtml(p)).join('')}</div>`)}
    </div></div>`;
  const d = dialog(html, { cls: 'fx-dialog' });
  const el = d.el;

  const apply = () => T.apply(fx);
  const get = (path) => {
    if (path === 'pan') return T.pan?.get() ?? 0;
    const [a, b] = path.split('.');
    return fx[a][b];
  };
  const setv = (path, v) => {
    if (path === 'pan') { T.pan?.set(v); refresh(); return; }
    const [a, b] = path.split('.');
    fx[a][b] = v;
    fx.preset = '';
    // toucher un bouton d'un effet éteint l'allume
    const secOf = a === 'gate' || a === 'deess' ? a : a;
    if (!fx[secOf].on) fx[secOf].on = true;
    if (fx.on === false) fx.on = true;
    apply();
    refresh();
  };

  // ── boutons rotatifs
  el.querySelectorAll('.fxk').forEach((kn) => {
    const path = kn.dataset.k, def = K[path];
    let startY = 0, startP = 0, lastTap = 0, moved = false;
    kn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); kn.setPointerCapture(e.pointerId);
      startY = e.clientY; startP = toPos(def, get(path)); moved = false;
      kn.classList.add('drag');
      const now = performance.now();
      if (now - lastTap < 320) { setv(path, def[3] ?? 0); lastTap = 0; return; }
      lastTap = now;
    });
    kn.addEventListener('pointermove', (e) => {
      if (!kn.hasPointerCapture(e.pointerId)) return;
      const dy = startY - e.clientY;
      if (Math.abs(dy) > 2) moved = true;
      if (!moved) return;
      setv(path, fromPos(def, startP + dy / (e.shiftKey ? 600 : 160)));
    });
    const end = () => kn.classList.remove('drag');
    kn.addEventListener('pointerup', end); kn.addEventListener('pointercancel', end);
    kn.addEventListener('wheel', (e) => { e.preventDefault(); setv(path, fromPos(def, toPos(def, get(path)) - Math.sign(e.deltaY) * 0.02)); }, { passive: false });
    kn.addEventListener('keydown', (e) => {
      const stp = { ArrowUp: 0.02, ArrowRight: 0.02, ArrowDown: -0.02, ArrowLeft: -0.02, PageUp: 0.1, PageDown: -0.1 }[e.key];
      if (stp) { e.preventDefault(); e.stopPropagation(); setv(path, fromPos(def, toPos(def, get(path)) + stp)); }
      if (e.key === 'Home') setv(path, def[3]);
    });
  });

  // ── interrupteurs, listes
  el.querySelectorAll('[data-on]').forEach((i) => i.addEventListener('change', () => {
    const k = i.dataset.on;
    if (k === 'clean') { fx.gate.on = i.checked; fx.deess.on = i.checked; }
    else fx[k].on = i.checked;
    if (i.checked && fx.on === false) fx.on = true;
    fx.preset = '';
    apply(); refresh();
  }));
  el.querySelectorAll('[data-sel]').forEach((sl) => sl.addEventListener('change', () => {
    const [a, b] = sl.dataset.sel.split('.');
    let v = sl.value;
    if (b === 'harm') v = +v;
    fx[a][b] = v; fx[a].on = true; fx.preset = '';
    if (a === 'mod') { // valeurs de départ adaptées à chaque modulation
      const dflt = { chorus: [0.8, 0.5, 0.45], double: [0.5, 0.4, 0.35], flanger: [0.25, 0.6, 0.5], phaser: [0.5, 0.6, 0.5], tremolo: [0.8, 0.5, 1], vibrato: [0.8, 0.3, 1] }[v];
      if (dflt) [fx.mod.rate, fx.mod.depth, fx.mod.mix] = dflt;
    }
    apply(); refresh();
  }));
  el.querySelectorAll('[data-rv]').forEach((b) => b.addEventListener('click', () => {
    fx.reverb.type = b.dataset.rv; fx.reverb.on = true; fx.reverb.pre = null; fx.preset = '';
    if (fx.reverb.mix < 0.05) fx.reverb.mix = 0.25;
    apply(); refresh();
  }));
  el.querySelectorAll('[data-ts]').forEach((b) => b.addEventListener('click', () => {
    const v = { nat: [0.6, 90], pop: [0.85, 40], robot: [1, 0] }[b.dataset.ts];
    [fx.tune.strength, fx.tune.speed] = v; fx.tune.on = true; fx.preset = '';
    apply(); refresh();
  }));
  el.querySelector('[data-a="preset"]').addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v || v === 'auto') return;
    const keepOn = true;
    fx = normFx(applyPresetFx(v)); fx.on = keepOn;
    const p = PRESETS.find((x) => x.id === v);
    if (p?.tune && !hasWorklet()) toast('Autotune indisponible sur ce navigateur');
    apply(); refresh();
  });
  el.querySelector('[data-a="reset"]').addEventListener('click', () => { fx = normFx(null); fx.on = true; apply(); refresh(); el.querySelector('[data-a="preset"]').innerHTML = presetOpts(); });
  el.querySelector('[data-a="all"]').addEventListener('change', (e) => { fx.on = e.target.checked; apply(); refresh(); });
  el.querySelector('[data-a="play"]').addEventListener('click', () => { eng.toggle(); });
  const onPlay = () => { const b = el.querySelector('[data-a="play"]'); if (b) b.innerHTML = icon(eng.playing ? 'pause' : 'play'); };
  eng.addEventListener('play', onPlay); eng.addEventListener('pause', onPlay);
  el.querySelector('[data-a="auto"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const old = btn.innerHTML;
    btn.innerHTML = `${icon('sparkle')} J’écoute la piste…`;
    try {
      const r = await T.auto();
      fx = normFx(r.fx); fx.on = true;
      apply(); refresh();
      el.querySelector('[data-a="preset"]').innerHTML = presetOpts();
      el.querySelector('[data-r="auto-note"]').innerHTML = autoNote(r);
    } catch (err) { console.warn(err); toast('Réglage auto impossible sur cette piste'); }
    btn.disabled = false; btn.innerHTML = old;
  });

  // ── affichage
  const refresh = () => {
    el.querySelectorAll('.fxk').forEach((kn) => {
      const path = kn.dataset.k, def = K[path];
      const v = get(path);
      const p = toPos(def, v);
      const mid = def[1] < 0 && def[2] > 0 && def[4] === 'lin' ? toPos(def, 0) : 0;
      kn.querySelector('.kv').setAttribute('d', Math.abs(p - mid) < 0.004 ? '' : arc(Math.min(p, mid), Math.max(p, mid)));
      const a = -135 + 270 * p;
      kn.querySelector('.kp').setAttribute('transform', `rotate(${a} 24 24)`);
      kn.querySelector('.kval').textContent = def[5](v);
      kn.setAttribute('aria-valuetext', def[5](v));
    });
    const secOn = (k) => (k === 'clean' ? fx.gate.on || fx.deess.on : fx[k].on);
    el.querySelectorAll('.fx-sec').forEach((sc) => {
      const k = sc.dataset.sec;
      const on = secOn(k);
      sc.classList.toggle('on', on && fx.on !== false);
      sc.querySelector(`header [data-on="${k}"]`).checked = on;
    });
    el.querySelector('[data-on="gate"]').checked = fx.gate.on;
    el.querySelector('[data-on="deess"]').checked = fx.deess.on;
    el.querySelector('[data-a="all"]').checked = fx.on !== false;
    el.querySelector('.fx-dlg').classList.toggle('bypass', fx.on === false);
    el.querySelectorAll('[data-sel]').forEach((sl) => { const [a, b] = sl.dataset.sel.split('.'); sl.value = String(fx[a][b]); });
    el.querySelectorAll('[data-rv]').forEach((b) => b.classList.toggle('on', b.dataset.rv === fx.reverb.type));
    const ts = fx.tune.speed < 1 && fx.tune.strength > 0.95 ? 'robot' : fx.tune.speed >= 70 ? 'nat' : fx.tune.speed >= 20 ? 'pop' : '';
    el.querySelectorAll('[data-ts]').forEach((b) => b.classList.toggle('on', b.dataset.ts === ts));
    el.querySelector('[data-r="sat-note"]').textContent = SAT_TYPES[fx.sat.type]?.note || '';
    el.querySelector('[data-r="mod-note"]').textContent = MOD_TYPES[fx.mod.type]?.note || '';
    el.querySelector('[data-k="delay.time"]').hidden = fx.delay.sync !== 'ms' && !!info.bpm && fx.delay.type !== 'slap';
    // pré-délai : valeur du type de réverbe si non réglée
    if (fx.reverb.pre == null) {
      const kn = el.querySelector('[data-k="reverb.pre"]');
      const v = REVERBS[fx.reverb.type]?.pre ?? 20;
      kn.querySelector('.kval').textContent = `${v} ms`;
      kn.querySelector('.kp').setAttribute('transform', `rotate(${-135 + 270 * toPos(K['reverb.pre'], v)} 24 24)`);
      kn.querySelector('.kv').setAttribute('d', arc(0, toPos(K['reverb.pre'], v)));
    }
    const sp = el.querySelector('[data-a="preset"]');
    if (sp.value !== fx.preset) { if (![...sp.options].some((o) => o.value === fx.preset)) sp.innerHTML = presetOpts(); sp.value = fx.preset; }
    el.querySelector('.fx-sec[data-sec="tune"]').classList.toggle('na', !hasWorklet());
    drawEq();
  };
  const cv = el.querySelector('.eq-curve');
  const freqs = new Float32Array(200).map((_, i) => 20 * Math.pow(1000, i / 199));
  const drawEq = () => {
    const ch = T.chain?.();
    const g = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    const css = getComputedStyle(el);
    g.strokeStyle = css.getPropertyValue('--line') || '#ccc'; g.lineWidth = 1;
    for (const f of [100, 1000, 10000]) { const x = (Math.log10(f / 20) / 3) * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    g.fillStyle = css.getPropertyValue('--ink-3') || '#888'; g.font = '20px system-ui';
    g.fillText('100', (Math.log10(5) / 3) * W + 4, H - 6); g.fillText('1k', (Math.log10(50) / 3) * W + 4, H - 6); g.fillText('10k', (Math.log10(500) / 3) * W + 4, H - 6);
    if (!ch?.u?.eq || !fx.eq.on) return;
    // la courbe suit les valeurs visées (le moteur les rejoint en quelques ms)
    setTimeout(() => {
      const r = ch.eqResponse(freqs);
      g.beginPath();
      for (let i = 0; i < r.length; i++) { const x = (i / (r.length - 1)) * W, y = H / 2 - clamp(r[i], -18, 18) * (H / 2 - 6) / 18; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.strokeStyle = css.getPropertyValue('--chord') || '#e09400'; g.lineWidth = 3.5; g.stroke();
      g.lineTo(W, H / 2); g.lineTo(0, H / 2); g.closePath();
      g.fillStyle = 'rgba(224,148,0,.12)'; g.fill();
    }, 120);
  };

  // ── vumètres : réduction du compresseur, porte, dé-esseur
  let raf = 0;
  const meters = () => {
    if (!el.isConnected) return;
    const t = tr();
    const red = t?.fx?.reduction || 0;
    const lt = T.live && el.querySelector('[data-r="lat"]');
    if (lt) lt.textContent = `Retard estimé : ${T.live.latency()} ms.`;
    const bar = el.querySelector('[data-r="gr"]');
    if (bar) { bar.style.width = `${clamp(-red / 20, 0, 1) * 100}%`; el.querySelector('[data-r="grv"]').textContent = `${fr(red, 1)} dB`; }
    const m = t?.meter;
    const led = el.querySelector('[data-r="gate-led"]');
    if (led) led.classList.toggle('open', !!m?.gateOpen && fx.gate.on);
    const dv = el.querySelector('[data-r="deess-v"]');
    if (dv) dv.textContent = fx.deess.on && m?.deessDb < -0.5 ? `${fr(m.deessDb, 1)} dB` : '';
    raf = requestAnimationFrame(meters);
  };
  raf = requestAnimationFrame(meters);
  d.done.then(() => { cancelAnimationFrame(raf); eng.removeEventListener('play', onPlay); eng.removeEventListener('pause', onPlay); T.onClose?.(); });
  refresh();
}

/** Analyse la piste et calcule les réglages automatiques. */
export async function autoFor(song, st) {
  const blob = st.url ? await (await fetch(st.url)).blob() : await db.getBlob(st.blobId);
  if (!blob) throw new Error('piste introuvable');
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const buf = await new OAC(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
  const { analyseTrack, autoFx } = await import('../fx-auto.js');
  const a = analyseTrack(buf);
  return autoFx(st, a);
}

function autoNote(r) {
  const f = r.fx, bits = [];
  if (f.gate.on) bits.push('porte de bruit');
  if (f.deess.on) bits.push('dé-esseur');
  bits.push(`égaliseur (grave ${sgn(f.eq.low)}, aigu ${sgn(f.eq.high)})`);
  if (f.comp.on) bits.push(`compresseur ${fr(f.comp.ratio)}:1`);
  if (f.sat.on) bits.push('un peu de chaleur');
  if (f.reverb.on) bits.push(`réverbe ${REVERBS[f.reverb.type].label.toLowerCase()}`);
  return `✨ ${r.light ? 'Piste déjà mixée : retouches légères' : 'Prise réglée comme en studio'} — ${bits.join(', ')}.`;
}

/** Réglage automatique de toutes les pistes (prises : chaîne complète ; pistes du morceau : léger). */
export async function autoAll(player, onlyTakes = false) {
  const s = player.song;
  const list = s.stems.filter((st) => (onlyTakes ? st.kind === 'take' : st.kind !== 'mix') && (st.blobId || st.url));
  let n = 0;
  for (const st of list) {
    toast(`✨ Réglage auto… ${n + 1}/${list.length} · ${st.label}`, 60000);
    try {
      const r = await T.auto();
      const m = (s.mix[st.id] = s.mix[st.id] || { vol: 1 });
      m.fx = r.fx;
      player.engine.setTrackFx(st.id, r.fx);
      n++;
    } catch (e) { console.warn(e); }
  }
  player.saveSong();
  player.renderMixer();
  toast(n ? `✨ ${n} piste${n > 1 ? 's' : ''} réglée${n > 1 ? 's' : ''} : touche FX pour retoucher` : 'Aucune piste à régler', 4000);
}

export { fxActive };
