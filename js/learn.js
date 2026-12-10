// MusiMix — outils d'apprentissage du lecteur (réservés à l'administrateur) :
// mélodie du chant (courbe + micro), tessiture et transposition conseillée,
// quiz d'oreille sur l'accord suivant, journal de pratique.

import { db } from './db.js';
import { esc, toast, dialog } from './ui.js';
import { extractMelody, vocalStem, melodyNotes, decodeCurve, songRange, suggestTranspose, noteFr, MicPitch, HOP } from './melody.js';
import { matchesChord } from './midi-input.js';
import { suggestCapo } from './capo.js';
import { explain } from './audio-core.js';

/** Journal de pratique : gardé sur l'appareil (pas dans la fiche synchronisée du morceau). */
export function allPractice() { try { return JSON.parse(localStorage.getItem('mm-practice') || '{}'); } catch { return {}; } }
export function practiceOf(id) { return allPractice()[id] || { total: 0, days: {} }; }
function savePractice(id, pr) { const all = allPractice(); all[id] = pr; try { localStorage.setItem('mm-practice', JSON.stringify(all)); } catch { /* */ } }

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Tessiture enregistrée (réglages) : { lo, hi } en notes MIDI. */
export async function voiceRange(app) { const p = await app.prefs(); return p?.voiceRange || null; }

export class Learn {
  constructor(player) {
    this.p = player;
    this.app = player.app;
    this.song = player.song;
    this.quiz = null;
    this.bandOn = false;
    this.mic = null;
    this.micHist = [];
    this.acc = 0; this.lastNow = performance.now(); this.lastFlush = performance.now();
    this.voice = null;
    this.app.prefs().then((p) => { this.voice = p?.voiceRange || null; });
    this.build();
  }

  build() {
    const stage = this.p.el.querySelector('.stage');
    const band = document.createElement('div');
    band.className = 'mel-band';
    band.hidden = true;
    band.innerHTML = `<div class="mel-bar"><b>Mélodie</b><span class="mel-st" data-r="mel-st"></span><span class="spacer"></span>
        <button class="btn small" data-ml="mic" title="Chante : ta voix s'affiche en direct sur la mélodie">🎤 Chanter avec</button>
        <button class="btn small ghost" data-ml="voice" title="Ta tessiture et la transposition conseillée">Ma tonalité</button>
        <button class="btn small ghost" data-ml="redo" title="Recalculer la mélodie depuis la piste voix">↻</button>
        <button class="icon-btn" data-ml="close" aria-label="Fermer la mélodie">×</button></div>
      <canvas aria-label="Mélodie du chant"></canvas>`;
    stage.appendChild(band);
    this.$band = band;
    this.$cv = band.querySelector('canvas');
    band.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ml]');
      if (!b) return;
      const a = b.dataset.ml;
      if (a === 'close') this.toggleBand(false);
      else if (a === 'mic') this.toggleMic();
      else if (a === 'voice') this.voiceDialog();
      else if (a === 'redo') this.computeMelody(true);
    });
    const qz = document.createElement('div');
    qz.className = 'quiz-panel';
    qz.hidden = true;
    stage.appendChild(qz);
    this.$quiz = qz;
    qz.addEventListener('click', (e) => { const b = e.target.closest('[data-qz]'); if (b) this.quizAction(b.dataset.qz, b); });
  }

  destroy() {
    this.flush(true);
    this.mic?.stop(); this.mic = null;
    this.quizOff(false);
    clearTimeout(this._qT);
  }

  // ────────────────────────────────────────────────────── chaque image ──
  frame(t) {
    const now = performance.now();
    if (this.p.engine.playing) this.acc += Math.min(0.5, (now - this.lastNow) / 1000);
    this.lastNow = now;
    if (now - this.lastFlush > 20000) this.flush();
    if (this.bandOn) this.draw();
    if (this.quiz?.on) this.quizFrame(t);
  }

  /** Temps de pratique : rangé dans la fiche du morceau (sans la rendre « plus récente » pour la synchro). */
  flush(final = false) {
    this.lastFlush = performance.now();
    if (this.acc < (final ? 3 : 1)) return;
    const s = this.song;
    const pr = practiceOf(s.id);
    pr.total = (pr.total || 0) + this.acc;
    const d = today();
    pr.days = pr.days || {};
    pr.days[d] = (pr.days[d] || 0) + this.acc;
    // on garde 120 jours
    const keys = Object.keys(pr.days).sort();
    while (keys.length > 120) delete pr.days[keys.shift()];
    pr.lastAt = Date.now();
    this.acc = 0;
    savePractice(s.id, pr);
  }

  noteRate(r) {
    const pr = practiceOf(this.song.id);
    if (r > (pr.bestRate || 0)) { pr.bestRate = r; savePractice(this.song.id, pr); }
  }

  // ───────────────────────────────────────────────── mélodie du chant ──
  async toggleBand(force) {
    const on = force ?? !this.bandOn;
    if (on && !this.song.melody) { if (!(await this.computeMelody())) return; }
    this.bandOn = on;
    this.$band.hidden = !on;
    this.p.el.querySelector('.stage').classList.toggle('has-mel', on);
    this.p.el.querySelectorAll('[data-act="melody"]').forEach((b) => b.classList.toggle('on', on));
    if (!on && this.mic) this.toggleMic(false);
    if (on) { this._curve = null; this.status(); this.draw(); }
  }

  async computeMelody(redo = false) {
    const st = vocalStem(this.song);
    if (!st) { toast('Il faut la piste voix séparée : menu ⋯ → Préparation du morceau → Pistes', 6000); return false; }
    if (this._busy) return false;
    this._busy = true;
    const say = (x) => { const e = this.$band.querySelector('[data-r="mel-st"]'); if (e) e.textContent = x; };
    this.$band.hidden = false; this.p.el.querySelector('.stage').classList.add('has-mel');
    say('Écoute de la voix…');
    try {
      const blob = st.blobId ? await db.getBlob(st.blobId) : await (await fetch(st.url)).blob();
      const mel = await extractMelody(blob, { onProgress: (x) => say(`Écoute de la voix… ${Math.round(x * 100)} %`) });
      mel.stem = st.blobId || st.url;
      this.song.melody = mel;
      await db.putSong(this.song);
      this._curve = null;
      const n = mel.notes.length;
      toast(n ? `Mélodie trouvée : ${n} notes` : 'Pas de chant reconnu dans la piste voix', 4000);
      if (redo) this.status();
      return n > 0;
    } catch (err) {
      toast(`Mélodie : ${explain(err)}`, 6000);
      return false;
    } finally {
      this._busy = false;
      if (!this.bandOn) { this.$band.hidden = true; this.p.el.querySelector('.stage').classList.remove('has-mel'); }
      this.status();
    }
  }

  curve() {
    if (!this._curve && this.song.melody) {
      this._curve = decodeCurve(this.song.melody.curve);
      this._notes = melodyNotes(this.song);
      const r = songRange(this._notes) || { lo: 57, hi: 69 };
      this._yr = { lo: r.lo - 5, hi: r.hi + 5 };
    }
    return this._curve;
  }

  status() {
    const e = this.$band.querySelector('[data-r="mel-st"]');
    if (!e || this._busy) return;
    const notes = melodyNotes(this.song);
    const r = songRange(notes);
    let txt = r ? `de ${noteFr(r.lo)} à ${noteFr(r.hi)}` : 'pas encore calculée';
    if (r && this.voice) {
      const sg = suggestTranspose(notes, this.voice);
      const cur = this.song.prefs.audioPitch ? this.song.prefs.transpose : 0;
      if (sg && sg.semis !== cur) txt += ` · pour ta voix : ${sg.semis > 0 ? '+' : sg.semis < 0 ? '−' : ''}${Math.abs(sg.semis)} demi-ton${Math.abs(sg.semis) > 1 ? 's' : ''}`;
      else if (sg) txt += ' · dans ta tessiture';
    }
    e.textContent = txt;
  }

  async toggleMic(force) {
    const on = force ?? !this.mic;
    const b = this.$band.querySelector('[data-ml="mic"]');
    if (!on) { this.mic?.stop(); this.mic = null; b?.classList.remove('on'); this.micHist = []; return; }
    try {
      this.mic = new MicPitch();
      this.mic.onFrame = (m) => { this.micHist.push({ t: this.p.engine.displayTime ?? this.p.engine.currentTime, m }); if (this.micHist.length > 200) this.micHist.shift(); };
      await this.mic.start((await this.app.prefs())?.micId || null);
      b?.classList.add('on');
      toast('🎧 Avec un casque, le micro n’entend que ta voix', 4000);
    } catch (err) {
      this.mic = null;
      toast(err.name === 'NotAllowedError' ? 'Micro refusé : autorise-le pour MusiMix' : `Micro inaccessible : ${explain(err)}`, 6000);
    }
  }

  draw() {
    const cv = this.$cv, c = this.curve();
    if (!cv || !c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const css = getComputedStyle(this.p.el);
    const voiceC = css.getPropertyValue('--c-voice').trim() || '#d42a86';
    const headC = css.getPropertyValue('--playhead').trim() || '#e09400';
    const lineC = css.getPropertyValue('--line').trim() || '#ddd';
    const inkC = css.getPropertyValue('--ink-3').trim() || '#888';
    const ta = this.p.engine.displayTime ?? this.p.engine.currentTime;
    const sh = this.song.prefs.audioPitch ? this.song.prefs.transpose || 0 : 0;
    const lo = this._yr.lo + sh, hi = this._yr.hi + sh;
    const before = 2.5, after = 5, span = before + after;
    const X = (t) => ((t - (ta - before)) / span) * W;
    const Y = (m) => H - 6 - ((m - lo) / (hi - lo)) * (H - 12);
    // lignes des notes (Do marqués)
    g.lineWidth = 1;
    g.font = '10px system-ui, sans-serif';
    for (let m = Math.ceil(lo); m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      if (pc !== 0 && pc !== 7) continue;
      g.strokeStyle = lineC; g.globalAlpha = pc === 0 ? 0.9 : 0.45;
      g.beginPath(); g.moveTo(0, Y(m)); g.lineTo(W, Y(m)); g.stroke();
      g.globalAlpha = 0.9; g.fillStyle = inkC; g.fillText(noteFr(m), 4, Y(m) - 2);
    }
    g.globalAlpha = 1;
    // tessiture
    if (this.voice) {
      g.fillStyle = voiceC; g.globalAlpha = 0.06;
      const y1 = Y(this.voice.hi + 0.5), y0 = Y(this.voice.lo - 0.5);
      g.fillRect(0, y1, W, y0 - y1);
      g.globalAlpha = 1;
    }
    // notes tenues
    g.fillStyle = voiceC; g.globalAlpha = 0.22;
    for (const n of this._notes) {
      if (n.t + n.d < ta - before || n.t > ta + after) continue;
      const x0 = X(n.t), x1 = X(n.t + n.d), y = Y(n.p + sh);
      g.beginPath(); g.roundRect?.(x0, y - 4, Math.max(2, x1 - x0), 8, 4) ?? g.rect(x0, y - 4, Math.max(2, x1 - x0), 8); g.fill();
    }
    g.globalAlpha = 1;
    // courbe d'origine
    const i0 = Math.max(0, Math.floor((ta - before) / HOP)), i1 = Math.min(c.length, Math.ceil((ta + after) / HOP));
    const line = (arr, color, width, colorAt) => {
      g.lineWidth = width; g.lineJoin = 'round'; g.lineCap = 'round';
      let open = false, col = null;
      for (let i = i0; i < i1; i++) {
        const v = arr[i];
        if (!v) { if (open) g.stroke(); open = false; continue; }
        const cc = colorAt ? colorAt(i) : color;
        if (open && cc !== col) { g.lineTo(X(i * HOP), Y(v + sh)); g.stroke(); open = false; }
        if (!open) { g.strokeStyle = cc; col = cc; g.beginPath(); g.moveTo(X(i * HOP), Y(v + sh)); open = true; }
        else g.lineTo(X(i * HOP), Y(v + sh));
      }
      if (open) g.stroke();
    };
    line(c, voiceC, 2.5);
    // micro en direct
    if (this.mic && this.micHist.length) {
      for (const h of this.micHist) {
        if (!h.m || h.t < ta - before) continue;
        const i = Math.round(h.t / HOP);
        const ref = c[i] ? c[i] + sh : 0;
        let d = ref ? (h.m - ref) % 12 : 99; if (d > 6) d -= 12; if (d < -6) d += 12;
        g.fillStyle = !ref ? inkC : Math.abs(d) < 0.5 ? '#1f9d55' : '#d1373e';
        let y = h.m; while (y > hi + 2) y -= 12; while (y < lo - 2) y += 12;
        g.beginPath(); g.arc(X(h.t), Y(y), 3.2, 0, 7); g.fill();
      }
    }
    // tête de lecture
    g.strokeStyle = headC; g.lineWidth = 2;
    g.beginPath(); g.moveTo(X(ta), 0); g.lineTo(X(ta), H); g.stroke();
  }

  // ─────────────────────────────────────────── tessiture et transposition ──
  voiceDialog() {
    const notes = melodyNotes(this.song);
    const d = dialog(`<div class="dlg voice-dlg"><h2>Ma tonalité de voix</h2>
      <p>Chante une gamme, ou un « aaa » qui glisse, <b>du plus grave au plus aigu que tu peux chanter confortablement</b> (sans forcer). MusiMix retient ta tessiture.</p>
      <div class="vr-live"><b data-r="vr-note">—</b><span data-r="vr-range" class="note">${this.voice ? `Tessiture enregistrée : ${noteFr(this.voice.lo)} – ${noteFr(this.voice.hi)}` : 'Pas encore de tessiture enregistrée'}</span></div>
      <div class="vr-bar"><i data-r="vr-fill"></i><em data-r="vr-dot"></em></div>
      <div class="vr-res" data-r="vr-res"></div>
      <div class="actions"><button class="btn ghost" data-close="">Fermer</button><button class="btn" data-vr="go">🎤 ${this.voice ? 'Refaire la mesure' : 'Mesurer ma tessiture'}</button></div></div>`);
    const el = d.el;
    const show = () => {
      const box = el.querySelector('[data-r="vr-res"]');
      if (!this.voice) { box.innerHTML = ''; return; }
      if (!notes.length) { box.innerHTML = `<p class="note">${this.song.melody ? 'Pas de chant reconnu dans ce morceau.' : 'Affiche une fois la mélodie du chant (bouton 🎵) pour comparer avec ce morceau.'}</p>`; return; }
      const sg = suggestTranspose(notes, this.voice);
      const r = sg.range;
      const sem = sg.semis;
      const txt = sem === 0 ? 'Le morceau tombe bien pour ta voix dans sa tonalité d’origine.' : `Pour ta voix : <b>${sem > 0 ? '+' : '−'}${Math.abs(sem)} demi-ton${Math.abs(sem) > 1 ? 's' : ''}</b>.`;
      const oct = sg.octave < 0 ? ' Tu le chantes <b>une octave plus bas</b> que l’original.' : sg.octave > 0 ? ' Tu le chantes <b>une octave plus haut</b> que l’original.' : '';
      let capo = '';
      if (sem && this.p.instrument !== 'piano') {
        const sug = suggestCapo({ ...this.song, prefs: { ...this.song.prefs, transpose: sem, capo: 0 } }, { instrument: this.p.instrument });
        if (sug?.capo) capo = `<br><small class="note">À la guitare : capo ${sug.capo} (formes ${sug.shapes.slice(0, 4).map(esc).join(', ')}).</small>`;
      }
      box.innerHTML = `<p>Ce morceau : ${noteFr(r.lo)} – ${noteFr(r.hi)} · ta voix : ${noteFr(this.voice.lo)} – ${noteFr(this.voice.hi)}</p>
        <p>${txt}${oct} ${Math.round(sg.fit * 100)} % du chant dans ta tessiture.${capo}</p>
        ${sem !== (this.song.prefs.audioPitch ? this.song.prefs.transpose : 0) ? `<button class="btn primary" data-vr="apply" data-s="${sem}">Transposer de ${sem > 0 ? '+' : '−'}${Math.abs(sem)} (audio et accords)</button>` : '<p class="note">✓ Déjà appliqué</p>'}`;
    };
    show();
    let mp = null, vals = [];
    const stop = async (save) => {
      mp?.stop(); mp = null;
      el.querySelector('[data-vr="go"]').textContent = '🎤 Refaire la mesure';
      if (!save) return;
      const v = vals.filter(Boolean).sort((a, b) => a - b);
      if (v.length < 40) { toast('Pas assez de son : chante un peu plus longtemps, plus près du micro', 5000); return; }
      const lo = Math.round(v[Math.floor(v.length * 0.04)]), hi = Math.round(v[Math.floor(v.length * 0.96)]);
      if (hi - lo < 5) { toast('Tessiture trop étroite : monte et descends davantage', 5000); return; }
      this.voice = { lo, hi, at: Date.now() };
      await this.app.setPref('voiceRange', this.voice);
      el.querySelector('[data-r="vr-range"]').textContent = `Ta tessiture : ${noteFr(lo)} – ${noteFr(hi)}`;
      show(); this.status();
    };
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-vr]');
      if (!b) return;
      if (b.dataset.vr === 'apply') {
        const s = +b.dataset.s;
        this.song.prefs.audioPitch = true;
        await this.p.setTranspose(s);
        this.p.engine.setSemitones(s);
        toast(s ? `Transposé de ${s > 0 ? '+' : '−'}${Math.abs(s)} : l’audio et les accords suivent` : 'Tonalité d’origine');
        show(); this.status();
        return;
      }
      if (mp) { stop(true); return; }
      vals = [];
      mp = new MicPitch();
      let lo = Infinity, hi = -Infinity;
      mp.onFrame = (m) => {
        const nEl = el.querySelector('[data-r="vr-note"]');
        if (!nEl) { mp?.stop(); return; }
        if (!m) return;
        vals.push(m);
        if (vals.length > 8) { const r = vals.slice(-8).sort((a, b) => a - b)[4]; lo = Math.min(lo, r); hi = Math.max(hi, r); }
        nEl.textContent = noteFr(m);
        const pos = (x) => `${Math.max(0, Math.min(100, ((x - 36) / 48) * 100))}%`;
        el.querySelector('[data-r="vr-dot"]').style.left = pos(m);
        if (hi > lo) { const f = el.querySelector('[data-r="vr-fill"]'); f.style.left = pos(lo); f.style.width = `calc(${pos(hi)} - ${pos(lo)})`; el.querySelector('[data-r="vr-range"]').textContent = `${noteFr(lo)} – ${noteFr(hi)}`; }
      };
      try { await mp.start((await this.app.prefs())?.micId || null); b.textContent = '✓ Terminé'; }
      catch (err) { mp = null; toast(err.name === 'NotAllowedError' ? 'Micro refusé : autorise-le pour MusiMix' : `Micro inaccessible : ${explain(err)}`, 6000); }
    });
    d.done.then(() => stop(false));
  }

  onEnded() { if (this.quiz?.on) this.quizEnd(); }

  // ──────────────────────────────────────────────────── quiz d'oreille ──
  toggleQuiz() { if (this.quiz?.on) this.quizOff(); else this.quizOn(); }

  quizOn() {
    const tl = this.p.timeline || [];
    if (!tl.some((c) => c.t != null)) { toast('Il faut des accords calés sur l’audio (Préparation du morceau)', 5000); return; }
    const names = [...new Set(tl.map((c) => c.name))];
    if (names.length < 2) { toast('Ce morceau n’a qu’un accord : pas de quiz possible', 4000); return; }
    this.quiz = { on: true, asked: new Set(), ok: 0, n: 0, pending: null, names };
    this.p.el.classList.add('quiz-on');
    this.p.$lyrics.classList.add('quiz');
    this.revealUpTo(this.p.t);
    this.p.el.querySelectorAll('[data-act="quiz"]').forEach((b) => b.classList.add('on'));
    toast('Quiz : la lecture s’arrête juste avant chaque nouvel accord. Devine-le à l’oreille !', 5000);
    this.renderQuiz();
  }

  quizOff(ui = true) {
    if (!this.quiz) return;
    const q = this.quiz;
    this.quiz = null;
    clearTimeout(this._qT);
    this.p.el?.classList.remove('quiz-on');
    this.p.$lyrics?.classList.remove('quiz');
    this.p.$lyrics?.querySelectorAll('.c.rv').forEach((c) => c.classList.remove('rv'));
    if (this.$quiz) this.$quiz.hidden = true;
    this.p.el?.querySelectorAll('[data-act="quiz"]').forEach((b) => b.classList.remove('on'));
    if (ui && q.n) this.saveQuiz(q);
  }

  saveQuiz(q) {
    const pr = practiceOf(this.song.id);
    const pct = Math.round((q.ok / q.n) * 100);
    pr.quiz = { last: pct, n: q.n, best: Math.max(pr.quiz?.best || 0, q.n >= 5 ? pct : 0), at: Date.now() };
    savePractice(this.song.id, pr);
    toast(`Quiz : ${q.ok}/${q.n} accords trouvés (${pct} %)`, 5000);
  }

  quizEnd() { const q = this.quiz; this.quizOff(false); if (q?.n) this.saveQuiz(q); }

  revealUpTo(t) {
    const tl = this.p.timeline || [];
    for (const c of tl) {
      if (c.t == null || c.t > t + 0.05) continue;
      this.p.chordEls?.get(`${c.li}|${c.ci}`)?.classList.add('rv');
    }
  }

  quizFrame(t) {
    const q = this.quiz, p = this.p;
    if (this._qLast == null || Math.abs(t - this._qLast) > 0.6) this.revealUpTo(t);
    this._qLast = t;
    if (q.pending != null) {
      // « Réécouter » : on s'arrête de nouveau sur le changement
      const c = p.timeline[q.pending];
      if (q.replay && p.engine.playing && t >= c.t - 0.05) { p.engine.pause(); q.replay = false; }
      return;
    }
    if (!p.engine.playing) return;
    const tl = p.timeline;
    let k = -1;
    for (let i = 0; i < tl.length; i++) if (tl[i].t != null && tl[i].t > t) { k = i; break; }
    if (k < 0 || q.asked.has(k)) return;
    const prev = tl.slice(0, k).reverse().find((c) => c.t != null);
    if (prev && prev.name === tl[k].name) { q.asked.add(k); return; }
    // accord de passage très court : on ne le demande pas
    const nx = tl.slice(k + 1).find((c) => c.t != null);
    if (nx && nx.t - tl[k].t < 0.8) { q.asked.add(k); return; }
    if (tl[k].t - t < 0.09) {
      q.asked.add(k);
      p.engine.pause();
      q.pending = k;
      q.choices = this.choices(tl[k].name);
      this.renderQuiz();
    }
  }

  choices(right) {
    const pool = this.quiz.names.filter((n) => n !== right);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const out = [right, ...pool.slice(0, 3)];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }

  renderQuiz(result = null) {
    const q = this.quiz, el = this.$quiz;
    if (!q) { el.hidden = true; return; }
    el.hidden = false;
    const score = `<span class="qz-score">${q.ok}/${q.n}</span>`;
    if (q.pending == null) {
      el.innerHTML = `<div class="qz-head"><b>Quiz d’oreille</b>${score}<span class="note">la lecture s’arrêtera avant le prochain accord</span><span class="spacer"></span><button class="btn small ghost" data-qz="off">Arrêter</button></div>`;
      return;
    }
    const tl = this.p.timeline, c = tl[q.pending];
    const disp = (n) => esc(this.p.display(n));
    if (result) {
      el.innerHTML = `<div class="qz-head"><b>Quiz d’oreille</b>${score}</div>
        <p class="qz-res ${result.ok ? 'ok' : 'bad'}">${result.ok ? `✓ Oui ! C’est <b>${disp(c.name)}</b>` : `✗ C’était <b>${disp(c.name)}</b>${result.said ? ` (tu as dit ${disp(result.said)})` : ''}`}</p>`;
      return;
    }
    el.innerHTML = `<div class="qz-head"><b>Quel accord vient ensuite ?</b>${score}<span class="spacer"></span><button class="btn small ghost" data-qz="again">↺ Réécouter</button><button class="btn small ghost" data-qz="skip">Passer</button><button class="btn small ghost" data-qz="off">Arrêter</button></div>
      <div class="qz-ch">${q.choices.map((n) => `<button class="btn qz-c" data-qz="pick" data-n="${esc(n)}">${disp(n)}</button>`).join('')}</div>
      ${this.p.midiOn ? '<p class="note">…ou joue-le au clavier MIDI.</p>' : ''}`;
  }

  quizAction(a, b) {
    const q = this.quiz, p = this.p;
    if (!q) return;
    if (a === 'off') { this.quizOff(); return; }
    if (q.pending == null) return;
    const c = p.timeline[q.pending];
    if (a === 'again') { q.replay = true; p.engine.seek(Math.max(0, c.t - 4)); p.engine.play(); return; }
    if (a === 'skip') { this.answer(null, true); return; }
    if (a === 'pick') this.answer(b.dataset.n);
  }

  answer(name, skip = false, okForced = null) {
    const q = this.quiz, p = this.p;
    const c = p.timeline[q.pending];
    const ok = okForced ?? (name != null && name === c.name);
    if (!skip) { q.n++; if (ok) q.ok++; }
    p.chordEls?.get(`${c.li}|${c.ci}`)?.classList.add('rv');
    this.renderQuiz({ ok, said: ok ? null : name });
    clearTimeout(this._qT);
    this._qT = setTimeout(() => {
      if (!this.quiz) return;
      q.pending = null; q.replay = false;
      this.renderQuiz();
      p.engine.play();
    }, skip ? 300 : ok ? 900 : 1900);
  }

  onMidi(notes) {
    const q = this.quiz;
    if (!q?.on || q.pending == null || notes.length < 3) return false;
    const c = this.p.timeline[q.pending];
    if (this.$quiz.querySelector('.qz-res')) return true;
    const ok = matchesChord(notes, this.p.soundingName(c.name));
    this.answer(ok ? c.name : null, false, ok);
    return true;
  }

  /** Après chaque rendu des paroles : on remet trous, quiz et couleurs. */
  afterLyrics() {
    if (this.quiz?.on) { this.p.$lyrics.classList.add('quiz'); this._qLast = null; }
    this._curve = null;
  }
}
