// utils/carteDuel.js
// Génère une image PNG de la scène de duel pour le round qui vient d'être
// résolu (ou l'ouverture du combat) — même famille que utils/carteBataille.js
// et utils/carteBatailleTerrestre.js (@napi-rs/canvas, fonction pure de rendu :
// ne lit/modifie aucun état au-delà de ses paramètres, aucun accès base ni
// Discord). Le duel restait 100 % textuel jusqu'ici, contrairement aux deux
// batailles qui ont chacune leur carte.
//
// Convention reprise de carteBataille.js : AUCUN emoji dessiné sur le canvas
// (police système non garantie pour les glyphes couleur) — uniquement des
// formes vectorielles + fillText. Les couleurs de camp et de statut viennent
// de la palette catégorielle/de statut déjà validée du projet (skill dataviz,
// scripts/validate_palette.js) : mêmes hex que utils/carteBataille.js pour les
// camps, mêmes seuils de blessure que commands/duel.js (dupliqués ici pour ne
// pas créer de dépendance circulaire — duel.js require ce fichier).
const { createCanvas } = require('@napi-rs/canvas');
const gameData = require('../config/gameData');

const LARGEUR = 700;
const HAUTEUR = 340;

const FOND = '#1a1a19';
const TEXTE_PRIMAIRE = '#ffffff';
const TEXTE_SECONDAIRE = '#c3c2b7';
const TEXTE_MUET = '#898781';
const SOL = 'rgba(255,255,255,0.10)';
const PISTE_BARRE = 'rgba(255,255,255,0.14)';

// Slots 1/2 de la palette catégorielle validée du projet (déjà utilisés dans
// utils/carteBataille.js#COULEURS_CAMPS) : identité de camp cohérente avec le
// reste du bot.
const COULEUR_A = '#3987e5';
const COULEUR_B = '#d95926';

// Palette de statut validée (skill dataviz, référence palette.md), déjà ≥3:1
// sur la surface sombre `#1a1a19` — mappée sur les 3 paliers de blessure
// existants (voir commands/duel.js#malusBlessure).
const STATUT_BON = '#0ca30c';
const STATUT_AVERTISSEMENT = '#fab219';
const STATUT_CRITIQUE = '#d03b3b';

// Mêmes seuils que commands/duel.js#SEUIL_BLESSE/SEUIL_GRIEVEMENT — dupliqués
// pour rester une fonction de rendu pure, sans dépendre du moteur.
const SEUIL_BLESSE = 0.67;
const SEUIL_GRIEVEMENT = 0.34;

const GROUND_Y = 230;

// Position horizontale des deux duellistes selon l'allonge partagée du duel
// (voir models/Duel.js#distance) — deux jeux de coordonnées fixes, pas de
// simulation physique pour 2 points.
// L'écart doit rester supérieur à la largeur des barres de PV (voir
// LARGEUR_BARRE) + une marge : à 'rapproche', les deux colonnes de texte
// (barre, tags de statut) ne doivent jamais se chevaucher.
const POSITIONS_X = {
  ecarte: { a: 140, b: 560 },
  rapproche: { a: 250, b: 450 }
};

const LARGEUR_BARRE = 130;

function statutPV(ratio) {
  if (ratio < SEUIL_GRIEVEMENT) return { couleur: STATUT_CRITIQUE, tag: 'GRIÈVEMENT BLESSÉ' };
  if (ratio < SEUIL_BLESSE) return { couleur: STATUT_AVERTISSEMENT, tag: 'BLESSÉ' };
  return { couleur: STATUT_BON, tag: null };
}

function rectArrondi(ctx, x, y, largeur, hauteur, rayon) {
  ctx.beginPath();
  ctx.moveTo(x + rayon, y);
  ctx.arcTo(x + largeur, y, x + largeur, y + hauteur, rayon);
  ctx.arcTo(x + largeur, y + hauteur, x, y + hauteur, rayon);
  ctx.arcTo(x, y + hauteur, x, y, rayon);
  ctx.arcTo(x, y, x + largeur, y, rayon);
  ctx.closePath();
}

// Silhouette simple (têtes + torse + jambes en formes géométriques, aucun
// asset externe) tournée vers l'adversaire (oriente : +1 = fait face à
// droite, -1 = fait face à gauche). Renvoie les points d'ancrage (tête/bras/
// jambe) utilisés par dessinerReperesZone pour les anneaux de statut.
function dessinerDuelliste(ctx, fx, couleur, oriente) {
  const legY0 = GROUND_Y - 34;
  const legY1 = GROUND_Y;
  const torsoY0 = GROUND_Y - 66;
  const torsoY1 = GROUND_Y - 34;
  const headCY = GROUND_Y - 80;
  const headR = 13;
  const armY = GROUND_Y - 58;
  const armX = fx + oriente * 24;

  // Jambes : deux traits épais arrondis.
  ctx.strokeStyle = couleur;
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(fx - 6, torsoY1);
  ctx.lineTo(fx - 7, legY1);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(fx + 6, torsoY1);
  ctx.lineTo(fx + 7, legY1);
  ctx.stroke();

  // Torse : rectangle arrondi.
  ctx.fillStyle = couleur;
  rectArrondi(ctx, fx - 11, torsoY0, 22, torsoY1 - torsoY0, 5);
  ctx.fill();

  // Bras armé : trait épais tendu vers l'adversaire.
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(fx + oriente * 8, armY - 6);
  ctx.lineTo(armX, armY);
  ctx.stroke();

  // Tête : cercle, contour sombre pour se détacher du fond.
  ctx.beginPath();
  ctx.arc(fx, headCY, headR, 0, Math.PI * 2);
  ctx.fillStyle = couleur;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = FOND;
  ctx.stroke();

  return {
    tete: { x: fx, y: headCY },
    bras: { x: armX, y: armY },
    jambes: { x: fx, y: (legY0 + legY1) / 2 }
  };
}

const ARMES_A_FEU = ['pistolet', 'mousquet'];

// Après un tir, une arme à feu se rabat sur son arme de secours si le
// personnage en porte une (Personnage.armeSecondaire — uniquement pour un
// Pistolet, voir commands/duel.js#armeEffective), sinon sur la Crosse — la
// représentation visuelle suit exactement la même règle que le moteur, pour
// expliquer pourquoi une arme à feu déchargée ne touche plus à distance (voir
// horsDePortee côté moteur) — doublé du tag ARME DÉCHARGÉE déjà affiché sous
// la barre de PV.
function armeAffichee(perso, joueur) {
  if (ARMES_A_FEU.includes(perso.armeType) && joueur.pistoletTire) {
    return perso.armeSecondaire || 'crosse';
  }
  return perso ? perso.armeType : null;
}

// Représentation vectorielle de l'arme, prolongeant le bras vers l'adversaire
// (voir dessinerDuelliste#bras) — toujours en blanc, jamais dans la couleur de
// camp (même convention que la flèche de proue de utils/carteBataille.js : un
// objet n'emprunte pas une identité). oriente : direction vers l'adversaire.
function dessinerArme(ctx, main, oriente, arme) {
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';

  if (arme === 'epee') {
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(main.x + oriente * 24, main.y);
    ctx.stroke();
    // Garde : petit trait perpendiculaire près de la poignée.
    ctx.beginPath();
    ctx.moveTo(main.x + oriente * 3, main.y - 4);
    ctx.lineTo(main.x + oriente * 3, main.y + 4);
    ctx.stroke();
  } else if (arme === 'dague') {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(main.x + oriente * 12, main.y);
    ctx.stroke();
  } else if (arme === 'hache') {
    const tipX = main.x + oriente * 15;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(tipX, main.y);
    ctx.stroke();
    // Tête de hache : triangle plein au bout du manche.
    ctx.beginPath();
    ctx.moveTo(tipX, main.y - 8);
    ctx.lineTo(tipX + oriente * 9, main.y);
    ctx.lineTo(tipX, main.y + 8);
    ctx.closePath();
    ctx.fill();
  } else if (arme === 'pistolet') {
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(main.x + oriente * 11, main.y);
    ctx.stroke();
  } else if (arme === 'mousquet') {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(main.x + oriente * 30, main.y);
    ctx.stroke();
  } else {
    // 'crosse' (arme à feu déchargée, voir armeAffichee) ou type non défini :
    // silhouette neutre, courte et épaisse — lit comme un gourdin improvisé.
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(main.x, main.y);
    ctx.lineTo(main.x + oriente * 9, main.y);
    ctx.stroke();
  }
}

// Anneau de mise en évidence sur la zone touchée au round précédent — dérivé
// des flags déjà persistés sur le combattant (etourdi/brasBlesse/jambeBlessee,
// voir commands/duel.js#appliquerEffetZone), jamais d'un canal séparé : au
// moment du rendu ils décrivent exactement ce qui affectera le round suivant,
// donc l'info à donner au joueur. Toujours doublé du tag textuel sous la barre
// de PV (voir champStatuts) — jamais la couleur seule.
function dessinerRepereZone(ctx, point, rayon) {
  ctx.beginPath();
  ctx.arc(point.x, point.y, rayon, 0, Math.PI * 2);
  ctx.strokeStyle = STATUT_AVERTISSEMENT;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

// Libellés de statut affichés sous la barre de PV, dans l'ordre le plus
// parlant en premier — chaque tag double un repère visuel (anneau, cf.
// dessinerRepereZone) plutôt que de reposer sur la seule couleur.
function champStatuts(joueur) {
  const tags = [];
  if (joueur.deseiquilibre) tags.push('DÉSÉQUILIBRÉ');
  if (joueur.etourdi) tags.push('ÉTOURDI');
  if (joueur.brasBlesse) tags.push('BRAS BLESSÉ');
  if (joueur.jambeBlessee) tags.push('JAMBE TOUCHÉE');
  if (joueur.pistoletTire) tags.push('ARME DÉCHARGÉE');
  return tags;
}

function libelleArme(perso) {
  const info = perso && gameData.TYPES_ARMES[perso.armeType];
  return info ? info.label : '';
}

// duel : document Duel (statut/round/distance/joueurA/joueurB). persoA/persoB :
// personnages chargés (nomPersonnage/armeType). Renvoie un Buffer PNG.
function genererCarteDuel(duel, persoA, persoB) {
  const canvas = createCanvas(LARGEUR, HAUTEUR);
  const ctx = canvas.getContext('2d');

  // Fond façon fosse de duel : dégradé radial discret plutôt qu'un aplat.
  const degrade = ctx.createRadialGradient(LARGEUR / 2, GROUND_Y, 40, LARGEUR / 2, GROUND_Y, 420);
  degrade.addColorStop(0, '#242422');
  degrade.addColorStop(1, FOND);
  ctx.fillStyle = degrade;
  ctx.fillRect(0, 0, LARGEUR, HAUTEUR);

  ctx.strokeStyle = SOL;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(40, GROUND_Y);
  ctx.lineTo(LARGEUR - 40, GROUND_Y);
  ctx.stroke();

  // Coin haut : round + phase + allonge, reprend l'info déjà donnée dans la
  // description de l'embed (voir commands/duel.js#construireEmbedCombat).
  // duel.statut double comme indicateur de phase ('mouvement'/'action') tant
  // que le duel n'est pas "termine" — voir models/Duel.js.
  ctx.textAlign = 'left';
  ctx.fillStyle = TEXTE_SECONDAIRE;
  ctx.font = 'bold 13px sans-serif';
  const labelDistance = duel.distance === 'ecarte' ? 'À distance' : 'Corps-à-corps';
  const labelPhase = duel.statut === 'mouvement' ? 'Mouvement' : duel.statut === 'action' ? 'Action' : null;
  const suffixePhase = labelPhase ? ` — ${labelPhase}` : '';
  ctx.fillText(`Round ${duel.round}${suffixePhase} — ${labelDistance}`, 20, 24);

  const xs = POSITIONS_X[duel.distance] || POSITIONS_X.ecarte;

  const colonnes = [
    { x: xs.a, couleur: COULEUR_A, oriente: 1, perso: persoA, joueur: duel.joueurA },
    { x: xs.b, couleur: COULEUR_B, oriente: -1, perso: persoB, joueur: duel.joueurB }
  ];

  for (const col of colonnes) {
    // Nom + arme, au-dessus de la silhouette.
    ctx.textAlign = 'center';
    ctx.fillStyle = TEXTE_PRIMAIRE;
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(col.perso.nomPersonnage, col.x, 54);
    ctx.fillStyle = TEXTE_MUET;
    ctx.font = '12px sans-serif';
    ctx.fillText(libelleArme(col.perso), col.x, 70);

    const reperes = dessinerDuelliste(ctx, col.x, col.couleur, col.oriente);
    dessinerArme(ctx, reperes.bras, col.oriente, armeAffichee(col.perso, col.joueur));
    if (col.joueur.etourdi) dessinerRepereZone(ctx, reperes.tete, 17);
    if (col.joueur.brasBlesse) dessinerRepereZone(ctx, reperes.bras, 9);
    if (col.joueur.jambeBlessee) dessinerRepereZone(ctx, reperes.jambes, 9);

    // Barre de PV (jauge de statut, palette validée) — toujours doublée du
    // chiffre exact, jamais la couleur seule.
    const ratio = col.joueur.pvMax > 0 ? Math.max(0, col.joueur.pvActuel) / col.joueur.pvMax : 0;
    const statut = statutPV(ratio);
    const barreX = col.x - LARGEUR_BARRE / 2;
    const barreY = GROUND_Y + 16;
    rectArrondi(ctx, barreX, barreY, LARGEUR_BARRE, 14, 4);
    ctx.fillStyle = PISTE_BARRE;
    ctx.fill();
    const largeurRemplie = Math.max(0, Math.min(1, ratio)) * LARGEUR_BARRE;
    if (largeurRemplie > 0) {
      rectArrondi(ctx, barreX, barreY, largeurRemplie, 14, 4);
      ctx.fillStyle = statut.couleur;
      ctx.fill();
    }
    ctx.fillStyle = TEXTE_PRIMAIRE;
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.max(0, col.joueur.pvActuel)}/${col.joueur.pvMax} PV`, col.x, barreY + 11);

    // Tags de statut (blessure + effets d'un round, voir champStatuts) —
    // dérivés des flags déjà persistés au moment du rendu (post-résolution du
    // round), donc ils annoncent ce qui affectera le round suivant. Un tag par
    // ligne (jusqu'à 3 possibles en même temps, ex. blessure + déséquilibre +
    // étourdi) : les joindre sur une seule ligne les faisait déborder l'un sur
    // l'autre entre les deux colonnes à 'rapproche'.
    const tags = champStatuts(col.joueur);
    if (statut.tag) tags.unshift(statut.tag);
    ctx.fillStyle = STATUT_AVERTISSEMENT;
    ctx.font = 'bold 10px sans-serif';
    tags.forEach((tag, i) => {
      ctx.fillText(tag, col.x, barreY + 30 + i * 13);
    });
  }

  // État terminé : bannière centrée par-dessus la scène.
  if (duel.statut === 'termine') {
    ctx.fillStyle = 'rgba(13,13,13,0.55)';
    ctx.fillRect(0, HAUTEUR / 2 - 30, LARGEUR, 60);

    let texte = 'DOUBLE MISE HORS DE COMBAT';
    let couleurBanniere = TEXTE_SECONDAIRE;
    if (duel.fuiteReussie) {
      texte = 'FUITE';
    } else if (duel.vainqueurId) {
      const nomVainqueur = duel.vainqueurId === duel.joueurA.userId ? persoA.nomPersonnage : persoB.nomPersonnage;
      texte = `VICTOIRE DE ${nomVainqueur.toUpperCase()}`;
      couleurBanniere = STATUT_BON;
    }

    ctx.textAlign = 'center';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = couleurBanniere;
    ctx.fillText(texte, LARGEUR / 2, HAUTEUR / 2 + 8);
  }

  return canvas.toBuffer('image/png');
}

module.exports = { genererCarteDuel };
