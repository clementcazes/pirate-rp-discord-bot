// utils/cartePersonnage.js
// Génère la carte-image de la fiche personnage (/personnage voir) en partant
// du VRAI visuel fourni par l'utilisateur ("Template Personnage.png", à la
// racine du projet) : on ne dessine plus de parchemin/sceau/cadres à la main,
// on pose le texte et on remplit les jauges PAR-DESSUS ce visuel, aux
// coordonnées relevées sur l'image (voir les constantes ci-dessous — un
// changement de template implique de les re-mesurer).
const path = require('path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { telechargerImageSure } = require('./urlSure');

const CHEMIN_TEMPLATE = path.join(__dirname, '..', 'Template Personnage.png');
// Chargée une seule fois : l'image de fond est statique, inutile de la relire
// à chaque fiche consultée.
let templatePromise = null;
function chargerTemplate() {
  if (!templatePromise) templatePromise = loadImage(CHEMIN_TEMPLATE);
  return templatePromise;
}

// Encre "machine à écrire" — un noir légèrement chaud plutôt qu'un noir pur,
// plus proche d'un ruban carbone usé que d'une impression numérique.
const ENCRE = '#241a10';
const ENCRE_PALE = 'rgba(36,26,16,0.32)'; // "double-frappe" sous la lettre
const CIRE = '#7a1f1f'; // couleur des jauges/pastilles remplies (même teinte que le sceau du template)
const POLICE = `'Lucida Sans Typewriter', 'Courier New', monospace`;

// --- Repères relevés sur Template Personnage.png (1547x1017) --------------
const PORTRAIT = { x: 112, y: 174, w: 384, h: 570 };

const IDENTITE = {
  xDebut: 692, xFin: 1090,
  lignes: [
    { champ: 'affiliation', y: 194 },
    { champ: 'metier', y: 244 },
    { champ: 'age', y: 293 },
    { champ: 'navire', y: 341 }
  ]
};

const GRADE = {
  yActuel: 436, // ligne libre entre le titre "GRADE" et les pastilles
  pips: { xCentres: [556, 589, 621, 652, 683, 715], y: 468, rayon: 8 },
  detail: { xDebut: 552, xFin: 855, y: 505 } // salaire/parts, sur la ligne sous les pastilles
};

// La flèche "→ ______" imprimée sur le template (à côté des pastilles) n'a
// plus d'utilité : les pastilles ne représentent plus un palier précis (voir
// plus bas, remplissage proportionnel), donc pointer vers "le grade suivant"
// n'a pas de sens fiable. On l'efface en y recollant un bout de parchemin
// vierge pris plus bas sur la même feuille (même technique que RATURE_SOURCE).
const FLECHE_ZONE = { x: 800, y: 450, w: 200, h: 45 };
const FLECHE_PATCH_SOURCE = { x: 800, y: 516, w: 200, h: 45 };

// Une jauge par ligne de stat (Force/Escrime/Tir/Vitesse/Constitution) : le
// rectangle vide est déjà imprimé sur le template, on ne fait que le remplir.
const BARRE_X_GAUCHE = 754, BARRE_X_DROITE = 1372, BARRE_HAUTEUR = 20;
const STATS_LIGNES = [
  { stat: 'force', yHaut: 604 },
  { stat: 'escrime', yHaut: 645 },
  { stat: 'tir', yHaut: 686 },
  { stat: 'vitesse', yHaut: 728 },
  { stat: 'constitution', yHaut: 769 }
];
// Le "/10" imprimé sur le template n'a pas assez de marge pour une valeur à 2
// chiffres (10/10) sans se chevaucher : on efface ce "/10" (en y collant un
// bout de parchemin vierge pris plus bas sur la même feuille, pour garder le
// même grain) et on réécrit nous-même "X/10" en entier, sur toute la largeur
// disponible.
const RATURE_SOURCE = { x: 1373, y: 800, w: 95, h: BARRE_HAUTEUR };
const VALEUR_STAT_X = 1378;

const EQUIPEMENT = { yValeur: 893, orX: 605, orFin: 900, armeX: 1155, armeFin: 1420 };

const NOM_SOUS_PORTRAIT = { x: PORTRAIT.x, yNom: 808, yFaceclaim: 838 };

// Pseudo-aléatoire déterministe : la jitter "machine à écrire" doit être stable
// pour une même fiche, pas retirée à chaque /personnage voir.
function pseudoAlea(graine) {
  const x = Math.sin(graine * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function police(taille, gras, italique) {
  return `${italique ? 'italic ' : ''}${gras ? 'bold ' : ''}${taille}px ${POLICE}`;
}

function tronquer(ctx, texte, largeurMax) {
  if (ctx.measureText(texte).width <= largeurMax) return texte;
  let t = texte;
  while (t.length > 1 && ctx.measureText(t + '…').width > largeurMax) t = t.slice(0, -1);
  return `${t}…`;
}

// Écrit `texte` caractère par caractère, avec un très léger tremblement de
// position/rotation et une "double-frappe" pâle sous chaque lettre : c'est ce
// détail qui donne l'air d'avoir été réellement tapé, pas rendu au pixel près.
function texteMachine(ctx, texte, x, y, { taille = 16, gras = false, italique = false, couleur = ENCRE, align = 'left', graine = 0 } = {}) {
  ctx.font = police(taille, gras, italique);
  const cw = ctx.measureText('0').width;
  const largeurTotale = texte.length * cw;
  let depart = x;
  if (align === 'right') depart = x - largeurTotale;
  else if (align === 'center') depart = x - largeurTotale / 2;

  ctx.textAlign = 'center';
  for (let i = 0; i < texte.length; i++) {
    const g = graine + i * 13.7;
    const jx = (pseudoAlea(g) - 0.5) * 1.1;
    const jy = (pseudoAlea(g + 3) - 0.5) * 1.1;
    const jr = (pseudoAlea(g + 6) - 0.5) * 0.05;
    const cx = depart + i * cw + cw / 2;
    ctx.save();
    ctx.translate(cx + jx, y + jy);
    ctx.rotate(jr);
    ctx.fillStyle = ENCRE_PALE;
    ctx.fillText(texte[i], 0.7, 0.7);
    ctx.fillStyle = couleur;
    ctx.fillText(texte[i], 0, 0);
    ctx.restore();
  }
  return largeurTotale;
}

// Écrit un champ avec troncature à la largeur disponible, dans le même style machine.
function champMachine(ctx, texte, x, xFin, y, opts) {
  ctx.font = police(opts.taille || 16, opts.gras, opts.italique);
  const t = tronquer(ctx, String(texte), xFin - x);
  texteMachine(ctx, t, x, y, opts);
}

function remplirBarre(ctx, yHaut, ratio) {
  const inset = 3;
  const largeurMax = BARRE_X_DROITE - BARRE_X_GAUCHE - inset * 2;
  const largeur = largeurMax * Math.max(0, Math.min(1, ratio));
  ctx.fillStyle = CIRE;
  ctx.fillRect(BARRE_X_GAUCHE + inset, yHaut + inset, largeur, BARRE_HAUTEUR - inset * 2);
}

function remplirPip(ctx, cx, cy) {
  ctx.beginPath();
  ctx.arc(cx, cy, GRADE.pips.rayon, 0, Math.PI * 2);
  ctx.fillStyle = CIRE;
  ctx.fill();
}

// Timeout court : l'URL vient d'un joueur (hébergeur d'images quelconque,
// parfois lent ou mort) — sans lui, une carte peut rester bloquée en attente
// bien après le deferReply de commands/personnage.js, alors que la fiche est
// parfaitement affichable avec la silhouette de repli.
async function chargerPortrait(url) {
  try {
    // Téléchargement protégé contre la SSRF : HTTPS, adresses publiques
    // uniquement, redirections revérifiées, taille limitée (utils/urlSure.js).
    const buffer = await telechargerImageSure(url);
    if (!buffer) return null;
    return await loadImage(buffer);
  } catch {
    return null;
  }
}

// `data` regroupe personnage + les éléments déjà calculés par
// commands/personnage.js#construireVisuelPersonnage (hiérarchie de grade,
// navire commandé/servi, arme...) : { personnage, hierarchie, gradeActuel,
// gradeLabel, prochainLabel, estMarine, texteNavire, infoArme, infoArmeSecondaire }
async function genererCartePersonnage(data) {
  const {
    personnage, hierarchie, gradeActuel, gradeLabel, prochainLabel,
    estMarine, texteNavire, infoArme, infoArmeSecondaire
  } = data;

  const template = await chargerTemplate();
  const canvas = createCanvas(template.width, template.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(template, 0, 0);
  ctx.drawImage(
    template, FLECHE_PATCH_SOURCE.x, FLECHE_PATCH_SOURCE.y, FLECHE_PATCH_SOURCE.w, FLECHE_PATCH_SOURCE.h,
    FLECHE_ZONE.x, FLECHE_ZONE.y, FLECHE_ZONE.w, FLECHE_ZONE.h
  );

  // --- Portrait -------------------------------------------------------
  const { x: px, y: py, w: pw, h: ph } = PORTRAIT;
  const portrait = await chargerPortrait(personnage.image);
  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, pw, ph);
  ctx.clip();
  if (portrait) {
    const echelle = Math.max(pw / portrait.width, ph / portrait.height);
    const iw = portrait.width * echelle, ih = portrait.height * echelle;
    ctx.drawImage(portrait, px + (pw - iw) / 2, py + (ph - ih) / 2, iw, ih);
  } else {
    // Silhouette de repli si le portrait est introuvable/hors ligne : l'URL
    // vient d'un joueur, elle peut casser sans que la fiche doive planter.
    ctx.fillStyle = '#c9b98d';
    ctx.fillRect(px, py, pw, ph);
    ctx.fillStyle = '#6b5636';
    ctx.beginPath();
    ctx.arc(px + pw / 2, py + ph * 0.36, pw * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(px + pw / 2, py + ph * 0.94, pw * 0.38, ph * 0.12, 0, Math.PI, 0);
    ctx.fill();
  }
  ctx.restore();

  champMachine(ctx, personnage.nomPersonnage, NOM_SOUS_PORTRAIT.x, px + pw, NOM_SOUS_PORTRAIT.yNom, { taille: 25, gras: true, graine: 1 });
  champMachine(ctx, `Faceclaim — ${personnage.faceclaim}`, NOM_SOUS_PORTRAIT.x, px + pw, NOM_SOUS_PORTRAIT.yFaceclaim, { taille: 18, italique: true, graine: 2 });

  // --- Identité ---------------------------------------------------------
  const valeurs = {
    affiliation: personnage.affiliation,
    metier: personnage.metier,
    age: String(personnage.age),
    navire: texteNavire
  };
  IDENTITE.lignes.forEach((ligne, i) => {
    champMachine(ctx, valeurs[ligne.champ], IDENTITE.xDebut, IDENTITE.xFin, ligne.y, { taille: 19, gras: true, graine: 10 + i });
  });

  // --- Grade --------------------------------------------------------
  if (hierarchie) {
    champMachine(
      ctx, `${gradeLabel} — palier ${gradeActuel.palier}/${hierarchie.length}`,
      552, 1440, GRADE.yActuel, { taille: 17, gras: true, graine: 20 }
    );

    // Les 6 pastilles du template sont décoratives (le nombre de paliers varie
    // selon la faction) : on en remplit une proportion de la progression du
    // personnage dans SA hiérarchie, pas un compte exact palier-par-palier.
    const proportion = gradeActuel.palier / hierarchie.length;
    const nbRemplies = Math.max(1, Math.round(proportion * GRADE.pips.xCentres.length));
    GRADE.pips.xCentres.forEach((cx, i) => {
      if (i < nbRemplies) remplirPip(ctx, cx, GRADE.pips.y);
    });

    const detail = estMarine ? `Salaire : ${gradeActuel.salaire} Pistoles/tour` : `Parts de butin : ${gradeActuel.parts}`;
    champMachine(ctx, detail, GRADE.detail.xDebut, GRADE.detail.xFin, GRADE.detail.y, { taille: 15, graine: 22 });
  } else {
    champMachine(ctx, 'Aucun système de grade pour cette faction', 552, 1440, GRADE.yActuel, { taille: 17, italique: true, graine: 20 });
  }

  // --- Statistiques -------------------------------------------------
  STATS_LIGNES.forEach((ligne, i) => {
    const valeur = personnage.stats[ligne.stat];
    remplirBarre(ctx, ligne.yHaut, valeur / 10);
    // Efface le "/10" imprimé (pas assez de marge pour "10/10") avant de
    // réécrire la valeur complète par-dessus.
    ctx.drawImage(
      template, RATURE_SOURCE.x, RATURE_SOURCE.y, RATURE_SOURCE.w, RATURE_SOURCE.h,
      BARRE_X_DROITE + 1, ligne.yHaut, RATURE_SOURCE.w, BARRE_HAUTEUR
    );
    texteMachine(ctx, `${valeur}/10`, VALEUR_STAT_X, ligne.yHaut + BARRE_HAUTEUR / 2 + 5, { taille: 16, gras: true, graine: 30 + i });
  });

  // --- Équipement -----------------------------------------------------
  champMachine(ctx, `${personnage.or} Pistoles`, EQUIPEMENT.orX, EQUIPEMENT.orFin, EQUIPEMENT.yValeur, { taille: 17, gras: true, graine: 40 });
  const texteArme = infoArme
    ? `${infoArme.label}${infoArmeSecondaire ? ` (+ ${infoArmeSecondaire.label})` : ''}`
    : 'Non définie';
  champMachine(ctx, texteArme, EQUIPEMENT.armeX, EQUIPEMENT.armeFin, EQUIPEMENT.yValeur, { taille: 17, gras: true, graine: 41 });

  return canvas.toBuffer('image/png');
}

module.exports = { genererCartePersonnage };
