// Aide de la préparation : bulles « ? », page complète (#/aide) et visite guidée au premier morceau.
import { dialog, icon, esc } from './ui.js';

export const TIPS = {
  sep: { t: 'Pistes', p: 'MusiMix sépare la voix, la batterie, la basse, la guitare, le piano et le reste. Dans le mixage, tu montes ou baisses chacun : par exemple, coupe la voix pour chanter à la place.' },
  lyrics: { t: 'Paroles', p: 'Les paroles sont cherchées en ligne puis posées mot à mot sur la voix. Si elles sont introuvables, colle-les (copiées d’un site) : MusiMix les calera tout seul.' },
  chords: { t: 'Accords', p: 'Les accords sont trouvés à l’écoute. C’est une bonne base. Si tu as une grille copiée d’un site, colle-la : elle passe avant.' },
  verify: { t: 'Vérifier', p: 'MusiMix te fait écouter 10 secondes de chaque partie. Si les paroles arrivent trop tôt ou trop tard, touche « C’est décalé », relance, puis touche « Ici » au moment où la partie commence vraiment.' },
  quality: { t: 'Qualité', p: 'Sur ordinateur, la séparation est faite en qualité « Max ». Sur tablette et téléphone, en « Rapide » pour ne pas y passer la nuit. Tu peux refaire en meilleure qualité dans « Plus d’options ».' },
};

export function tip(k) {
  const x = TIPS[k];
  if (!x) return;
  dialog(`<div class="dlg tip-d"><h2>${esc(x.t)}</h2><p>${esc(x.p)}</p><p class="note"><a href="#/aide" data-close="">Toute l’aide</a></p><div class="actions"><button class="btn primary" data-close="">Compris</button></div></div>`);
}

export const qBtn = (k) => `<button type="button" class="q-help" data-tip="${k}" aria-label="Aide : ${esc(TIPS[k]?.t || '')}">?</button>`;

/** Page d'aide complète. */
export function helpPage() {
  const el = document.createElement('section');
  el.className = 'view';
  const sec = (h, ps) => `<div class="group"><h2>${h}</h2>${ps.map((p) => `<p>${p}</p>`).join('')}</div>`;
  el.innerHTML = `<header class="topbar"><button class="icon-btn" data-act="back" aria-label="Retour">${icon('back')}</button><div class="song-title"><b>Aide</b></div></header>
    <main class="settings help-page">
      <div class="group help-contact"><h2>Un souci ?</h2><p>Écris-moi directement depuis l’appli : ton message m’arrive avec ton adresse, je te réponds par mail.</p><button class="btn primary" data-act="contact">${icon('edit')} <span data-r="contact-l">Écrire à Gabriel</span> <i class="msg-n" data-r="msg-n" hidden></i></button></div>
      ${sec('Ajouter un morceau', ['Touche <b>Ajouter</b> dans la bibliothèque et choisis un fichier audio (mp3, wav, m4a…). Le morceau se prépare <b>tout seul</b>.', 'Tu peux en ajouter plusieurs d’un coup : ils se préparent l’un après l’autre. Pendant ce temps, joue d’autres morceaux.'])}
      ${sec('Ce que fait la préparation', ['<b>1. Pistes</b> : la voix et les instruments sont séparés. ' + TIPS.sep.p.split('. ').slice(1).join('. '), '<b>2. Paroles</b> : ' + TIPS.lyrics.p, '<b>3. Accords</b> : ' + TIPS.chords.p, TIPS.quality.p])}
      ${sec('Dossiers', ['Bibliothèque → <b>Nouveau dossier</b>. Un dossier peut en contenir d’autres.', 'Ranger un morceau : son menu ⋯ → <b>Ranger dans un dossier</b> ; à la souris, glisse-le sur le dossier.', 'Plusieurs d’un coup, ou un dossier par artiste tout seul : bouton ⋯ à côté de « Nouveau dossier ».', 'Supprimer un dossier ne supprime jamais ses morceaux. Ton rangement suit sur tous tes appareils et reste invisible pour les autres.'])}
      ${sec('Les pastilles de la bibliothèque', ['Pas de pastille : tout est fait, le morceau est prêt.', '<span class="pst run">En cours</span> la préparation tourne (avec le pourcentage).', '<span class="pst wait">En attente</span> le morceau attend son tour.', '<span class="pst check">À vérifier</span> c’est prêt : écoute 1 minute pour confirmer que les paroles tombent juste.', '<span class="pst todo">À préparer</span> il manque quelque chose : touche la pastille.'])}
      ${sec('Vérifier en 1 minute', [TIPS.verify.p, 'Le bouton « Ici » décale toute la partie d’un coup : pas besoin de reprendre chaque ligne.'])}
      ${sec('Piano', ['Accueil → <b>Piano</b> : les notes tombent sur le clavier. Choisis un morceau prêt à jouer, ajoute tes fichiers MIDI, ou joue librement.', 'Brancher ton piano : câble USB, ouvre MusiMix dans <b>Chrome</b> ou <b>Edge</b>, touche <b>Clavier MIDI</b> et accepte. Sur iPhone et iPad, joue avec les touches à l’écran.', 'Un morceau de ta bibliothèque : menu ⋯ du lecteur → <b>Jouer au piano</b>.'])}
      ${sec('Tablatures', ['Accueil → <b>Tablatures</b> : ajoute tes fichiers Guitar Pro (.gp, .gpx, .gp5, .gp4, .gp3), MusicXML, MIDI, Capella ou tablatures en texte. Elles sont à part de la bibliothèque : pas besoin d’audio.', 'Guitare électrique ou saturée : le curseur <b>Saturation</b>, sous le son de la piste, va de clair (0) à très saturé (10) ; 5 est le son d’origine de la guitare saturée.', 'Choisis la piste à afficher, coupe ton instrument (M) et joue à sa place. Bouton boucle : touche la première puis la dernière mesure du passage à répéter, et baisse la vitesse pour le travailler.', 'Chaque piste a son <b>choix du son</b> sous son nom : folk, classique, électrique jazz, crunch, solo… ou n’importe quel autre instrument. Le choix est gardé avec la tablature.', '<b>Créer</b> ouvre une tablature vierge, <b>Modifier</b> ouvre l’éditeur : choisis une durée, touche le manche, le clavier ou les fûts pour poser une note, flèches pour avancer.', 'Sous les durées, six palettes : <b>Effets</b> (hammer, slide, bend, harmoniques, trille…), <b>Jeu</b> (nuances, accents, balayage), <b>Mesure</b> (signature, tempo, armure, reprises, swing), <b>Édition</b> (sélection, copier, transposer, accord, paroles), <b>Piste</b> (ajouter, mixage, accordage, vue d’ensemble) et <b>Lecture</b> (vitesse, métronome, clavier MIDI, export audio et MIDI).', 'Silences : la corbeille regroupe les petits silences voisins ; <b>Édition → Prolonger la note</b> les remplace par une note plus longue. Clavier branché en USB : <b>Clavier MIDI</b>, puis joue pas à pas (la pédale écrit un silence), ou <b>Jouer en rythme</b> au métronome. Piano : menu des pistes, en haut à droite → <b>+ Piano</b>, un clavier s’affiche à la place du manche. Sur une guitare, <b>Clavier de piano</b> permet d’écrire avec les touches. Barrés trouvés tout seuls (<b>Jeu → Barré</b>), largeur des mesures réglable en glissant (<b>Mesure → Largeurs</b>). Jusqu’à quatre voix par portée, piano à deux mains, sélection par <b>Édition → Sélection</b> ou en glissant à la souris. Tout s’enregistre seul, en fichier Guitar Pro.', 'Une tablature est <b>privée</b> tant que tu ne l’as pas partagée : bouton avec les personnes, dans la liste, puis coche les invités ou les groupes. Décoche pour la retirer de chez eux.', 'Pour un MIDI ou un texte, les doigtés ou le rythme sont devinés : vérifie-les.'])}
      ${sec('Pour un batteur', ['Menu ⋯ → <b>Ma partie</b> → <b>Batterie</b> : la batterie du disque est coupée et la <b>feuille de route</b> montre la partie en cours, les mesures restantes, les arrêts et les breaks probables.', '<b>Clic</b> : volume à part, croches, triolets ou doubles, 2 et 4 seulement. Il suit le tempo réel du disque.', '<b>Kit</b> : branche ta batterie électronique en USB (Chrome ou Edge), ou joue sur l’écran. Le rythme vient du fichier MIDI, de la partition Guitar Pro (piste batterie) ou d’un style simple. À la pause, MusiMix te dit si tu es en avance, en retard et régulier.', 'Avec des écouteurs Bluetooth, le retard fausse la justesse : préfère un casque à fil.'])}
      ${sec('Si quelque chose ne va pas', ['Ouvre le morceau → menu → <b>Préparation</b> → <b>Plus d’options</b> : refaire la séparation en meilleure qualité, recaler, poser les repères des parties, décaler toutes les paroles, modifier le texte ou les accords.', 'Les paroles ne sont pas trouvées ? Vérifie le titre et l’artiste (Infos et pistes), ou colle-les.'])}
      <div class="group"><button class="btn" data-act="tour">Revoir la visite guidée</button></div>
    </main>`;
  return el;
}

const TOUR = [
  { sel: '[data-r="prep-steps"]', t: 'La préparation', p: 'Ces 3 étapes se font toutes seules : pistes, paroles, accords. Une coche verte = fini.' },
  { sel: '[data-tip]', t: 'Besoin d’aide ?', p: 'Touche un « ? » pour comprendre une étape.' },
  { sel: '[data-p="verify"]', t: 'Vérifier', p: 'Quand c’est prêt, écoute 1 minute pour confirmer que tout tombe juste.' },
  { sel: '.prep-more summary', t: 'Plus d’options', p: 'Les réglages fins sont rangés ici. Tu n’en auras sans doute pas besoin.' },
];

/** Visite guidée (bulles successives) dans la fenêtre de préparation. */
export function tour(root, { force = false } = {}) {
  try { if (!force && localStorage.getItem('mmx-tour')) return; localStorage.setItem('mmx-tour', '1'); } catch { /* */ }
  const steps = TOUR.filter((s) => root.querySelector(s.sel));
  let k = 0;
  const bub = document.createElement('div');
  bub.className = 'tour-bub';
  root.appendChild(bub);
  const show = () => {
    root.querySelectorAll('.tour-on').forEach((x) => x.classList.remove('tour-on'));
    if (k >= steps.length) { bub.remove(); return; }
    const s = steps[k], target = root.querySelector(s.sel);
    target.classList.add('tour-on');
    target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    bub.innerHTML = `<b>${esc(s.t)}</b><p>${esc(s.p)}</p><div><span class="note">${k + 1}/${steps.length}</span><button type="button" class="btn small ghost" data-tour="skip">Passer</button><button type="button" class="btn small primary" data-tour="next">${k + 1 < steps.length ? 'Suivant' : 'C’est parti'}</button></div>`;
  };
  bub.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tour]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.tour === 'skip') k = steps.length; else k++;
    show();
  });
  show();
}
