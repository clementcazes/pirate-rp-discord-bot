// utils/carteNavire.js
// Génère la carte-image "registre de navire" (menu /navire), sur le même
// principe visuel que la fiche personnage AVANT son passage à un template
// photo (voir utils/cartePersonnage.js) : un parchemin entièrement dessiné en
// canvas (@napi-rs/canvas), pas de dépendance à une image externe — choix fait
// avec l'utilisateur faute de photo/scan de référence pour un navire. Aucun
// emoji dessiné (formes vectorielles + fillText uniquement), même contrainte
// que carteDuel.js/carteBataille.js.
const { createCanvas } = require('@napi-rs/canvas');

const ROULEAU_LARGEUR = 34;
const MARGE = 18;
const LARGEUR = 824 + 2 * (MARGE + ROULEAU_LARGEUR);
const HAUTEUR = 640;

const ENCRE = '#3b2a1a';
const ENCRE_CLAIR = '#6b5636';
const CIRE = '#7a1f1f';
const CIRE_FONCE = '#4a1414';
const CIRE_CLAIRE = '#a54a4a';
const TRAME_VIDE = 'rgba(59,42,26,0.16)';
const PARCHEMIN_HAUT = '#efe3c4';
const PARCHEMIN_BAS = '#d9c69f';

// Pseudo-aléatoire déterministe : la texture du parchemin d'un même navire
// doit être stable d'une consultation à l'autre, pas retirée à chaque /navire voir.
function pseudoAlea(graine) {
  const x = Math.sin(graine * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function tracerFormeParchemin(ctx, x, y, w, h, pas = 14, amplitude = 6) {
  const pts = [];
  let g = 0;
  const jitter = () => (pseudoAlea(g++) - 0.5) * amplitude + Math.sin(g * 0.6) * amplitude * 0.5;
  for (let px = x; px <= x + w; px += pas) pts.push([px, y + jitter()]);
  pts.push([x + w, y + h]);
  for (let px = x + w; px >= x; px -= pas) pts.push([px, y + h + jitter()]);
  pts.push([x, y]);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function dessinerGrain(ctx, x, y, w, h) {
  let g = 1000;
  for (let i = 0; i < 500; i++) {
    const fx = x + pseudoAlea(g++) * w;
    const fy = y + pseudoAlea(g++) * h;
    const sombre = pseudoAlea(g++) > 0.45;
    ctx.fillStyle = sombre ? 'rgba(80,58,34,0.20)' : 'rgba(255,250,235,0.5)';
    const taille = 0.6 + pseudoAlea(g++) * 1.8;
    ctx.fillRect(fx, fy, taille, taille);
  }
  ctx.strokeStyle = 'rgba(80,58,34,0.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 140; i++) {
    const fx = x + pseudoAlea(g++) * w;
    const fy = y + pseudoAlea(g++) * h;
    const longueur = 4 + pseudoAlea(g++) * 14;
    const angle = pseudoAlea(g++) * Math.PI;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + Math.cos(angle) * longueur, fy + Math.sin(angle) * longueur);
    ctx.stroke();
  }
}

function dessinerAureoles(ctx, x, y, w, h) {
  let g = 5000;
  const nb = 6;
  for (let i = 0; i < nb; i++) {
    const cx = x + pseudoAlea(g++) * w;
    const cy = y + pseudoAlea(g++) * h;
    const rayon = 45 + pseudoAlea(g++) * 90;
    const rotation = pseudoAlea(g++) * Math.PI * 2;
    const teinte = pseudoAlea(g++) > 0.5 ? '92,68,32' : '110,100,80';

    const points = 16;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotation);
    ctx.translate(-cx, -cy);
    ctx.beginPath();
    for (let p = 0; p <= points; p++) {
      const angle = (Math.PI * 2 * p) / points;
      const irregularite = 1 + (pseudoAlea(g++) - 0.5) * 0.35;
      const px2 = cx + Math.cos(angle) * rayon * irregularite * 0.62;
      const py2 = cy + Math.sin(angle) * rayon * irregularite * 0.4;
      if (p === 0) ctx.moveTo(px2, py2); else ctx.lineTo(px2, py2);
    }
    ctx.closePath();
    ctx.clip();

    const anneau = ctx.createRadialGradient(cx, cy, rayon * 0.15, cx, cy, rayon * 0.62);
    anneau.addColorStop(0, `rgba(${teinte},0.05)`);
    anneau.addColorStop(0.65, `rgba(${teinte},0.05)`);
    anneau.addColorStop(0.85, `rgba(${teinte},0.30)`);
    anneau.addColorStop(1, `rgba(${teinte},0.05)`);
    ctx.fillStyle = anneau;
    ctx.fillRect(cx - rayon, cy - rayon, rayon * 2, rayon * 2);
    ctx.restore();
  }
}

function dessinerFacettes(ctx, x, y, w, h) {
  let g = 30000;
  const nb = 30;
  for (let i = 0; i < nb; i++) {
    const cx = x + pseudoAlea(g++) * w;
    const cy = y + pseudoAlea(g++) * h;
    const angle = pseudoAlea(g++) * Math.PI;
    const longueur = 70 + pseudoAlea(g++) * 200;
    const largeur = 26 + pseudoAlea(g++) * 80;
    const clair = pseudoAlea(g++) > 0.5;
    const alpha = 0.05 + pseudoAlea(g++) * 0.09;
    const teinte = clair ? '255,250,235' : '55,40,22';

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const degradeFacette = ctx.createLinearGradient(-largeur / 2, 0, largeur / 2, 0);
    degradeFacette.addColorStop(0, `rgba(${teinte},0)`);
    degradeFacette.addColorStop(0.5, `rgba(${teinte},${alpha})`);
    degradeFacette.addColorStop(1, `rgba(${teinte},0)`);
    ctx.fillStyle = degradeFacette;
    ctx.beginPath();
    ctx.ellipse(0, 0, largeur / 2, longueur / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function dessinerRouleau(ctx, x, y, w, h, cote) {
  const r = w / 2;
  const tracerCapsule = () => {
    ctx.beginPath();
    ctx.moveTo(x, y + r);
    ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 2);
    ctx.lineTo(x + w, y + h - r);
    ctx.arc(x + r, y + h - r, r, 0, Math.PI);
    ctx.closePath();
  };

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = cote === 'gauche' ? -3 : 3;
  ctx.shadowOffsetY = 2;
  tracerCapsule();
  const degradeRouleau = ctx.createLinearGradient(x, 0, x + w, 0);
  if (cote === 'gauche') {
    degradeRouleau.addColorStop(0, '#5f3f22');
    degradeRouleau.addColorStop(0.5, '#ecd3a0');
    degradeRouleau.addColorStop(1, '#8a6535');
  } else {
    degradeRouleau.addColorStop(0, '#8a6535');
    degradeRouleau.addColorStop(0.5, '#ecd3a0');
    degradeRouleau.addColorStop(1, '#5f3f22');
  }
  ctx.fillStyle = degradeRouleau;
  ctx.fill();
  ctx.restore();

  ctx.save();
  tracerCapsule();
  ctx.clip();
  ctx.strokeStyle = 'rgba(74,50,26,0.3)';
  ctx.lineWidth = 1;
  for (let ly = y + 2; ly < y + r * 1.3; ly += 4) {
    ctx.beginPath();
    ctx.moveTo(x, ly);
    ctx.lineTo(x + w, ly);
    ctx.stroke();
  }
  for (let ly = y + h - r * 1.3; ly < y + h - 1; ly += 4) {
    ctx.beginPath();
    ctx.moveTo(x, ly);
    ctx.lineTo(x + w, ly);
    ctx.stroke();
  }
  ctx.restore();
}

function dessinerRousseurs(ctx, x, y, w, h) {
  let g = 9000;
  for (let i = 0; i < 90; i++) {
    const fx = x + pseudoAlea(g++) * w;
    const fyBrut = pseudoAlea(g++);
    const fy = y + (fyBrut < 0.5 ? Math.pow(fyBrut * 2, 1.8) / 2 : 1 - Math.pow((1 - fyBrut) * 2, 1.8) / 2) * h;
    const rayon = 1 + pseudoAlea(g++) * 3;
    ctx.fillStyle = `rgba(${120 + Math.floor(pseudoAlea(g++) * 40)},70,30,${0.15 + pseudoAlea(g++) * 0.2})`;
    ctx.beginPath();
    ctx.arc(fx, fy, rayon, 0, Math.PI * 2);
    ctx.fill();
  }
}

function dessinerCoinCorne(ctx, x, y, taille) {
  ctx.save();
  ctx.fillStyle = 'rgba(59,42,26,0.22)';
  ctx.beginPath();
  ctx.moveTo(x, y - taille);
  ctx.lineTo(x, y);
  ctx.lineTo(x - taille, y);
  ctx.closePath();
  ctx.fill();

  const degradeCoin = ctx.createLinearGradient(x - taille * 0.6, y - taille * 0.6, x, y);
  degradeCoin.addColorStop(0, '#efe3c4');
  degradeCoin.addColorStop(1, '#c9b385');
  ctx.fillStyle = degradeCoin;
  ctx.beginPath();
  ctx.moveTo(x, y - taille * 0.82);
  ctx.lineTo(x - taille * 0.82, y);
  ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(59,42,26,0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function tronquer(ctx, texte, largeurMax) {
  if (ctx.measureText(texte).width <= largeurMax) return texte;
  let t = texte;
  while (t.length > 1 && ctx.measureText(t + '…').width > largeurMax) t = t.slice(0, -1);
  return `${t}…`;
}

function dessinerDivider(ctx, x, y, largeur, titre) {
  const texte = titre.toUpperCase();
  ctx.font = 'bold 13px serif';
  const texteW = ctx.measureText(texte).width;
  const labelX = x + 14;
  const coupureDebut = labelX - 6;
  const coupureFin = labelX + texteW + 6;

  ctx.strokeStyle = ENCRE_CLAIR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(coupureDebut, y);
  ctx.moveTo(coupureFin, y);
  ctx.lineTo(x + largeur, y);
  ctx.stroke();

  ctx.fillStyle = ENCRE;
  ctx.fillText(texte, labelX, y + 4);

  ctx.save();
  ctx.translate(x + largeur - 6, y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.fillRect(-3, -3, 6, 6);
  ctx.restore();
}

function tracerFormeCire(ctx, cx, cy, r) {
  const points = 22;
  ctx.beginPath();
  for (let i = 0; i <= points; i++) {
    const angle = (Math.PI * 2 * i) / points;
    const irregularite = 1 + (pseudoAlea(500 + i) - 0.5) * 0.12;
    const coulure = angle > Math.PI * 0.6 && angle < Math.PI * 1.1 ? 1 + pseudoAlea(600 + i) * 0.22 : 1;
    const rr = r * irregularite * coulure;
    const px = cx + Math.cos(angle) * rr;
    const py = cy + Math.sin(angle) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// Emblème du sceau : une ancre, thème générique du registre naval (un navire
// n'a pas de "faction" propre — contrairement au personnage — donc pas de
// variation d'emblème ici).
function dessinerEmblemeAncre(ctx, cx, cy) {
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = CIRE_FONCE;
  ctx.beginPath();
  ctx.arc(cx, cy - 14, 3.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - 10);
  ctx.lineTo(cx, cy + 14);
  ctx.moveTo(cx - 8, cy - 4);
  ctx.lineTo(cx + 8, cy - 4);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy + 6);
  ctx.quadraticCurveTo(cx - 12, cy + 16, cx, cy + 15);
  ctx.moveTo(cx + 12, cy + 6);
  ctx.quadraticCurveTo(cx + 12, cy + 16, cx, cy + 15);
  ctx.stroke();
}

function dessinerSilhouetteAncre(ctx, cx, cy, couleur) {
  ctx.strokeStyle = couleur;
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy - 14, 3.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - 10);
  ctx.lineTo(cx, cy + 14);
  ctx.moveTo(cx - 8, cy - 4);
  ctx.lineTo(cx + 8, cy - 4);
  ctx.moveTo(cx - 12, cy + 6);
  ctx.quadraticCurveTo(cx - 12, cy + 16, cx, cy + 15);
  ctx.moveTo(cx + 12, cy + 6);
  ctx.quadraticCurveTo(cx + 12, cy + 16, cx, cy + 15);
  ctx.stroke();
}

function dessinerBarre(ctx, x, y, largeur, hauteur, ratio, couleur) {
  ctx.fillStyle = TRAME_VIDE;
  ctx.fillRect(x, y, largeur, hauteur);
  ctx.fillStyle = couleur;
  ctx.fillRect(x, y, largeur * Math.max(0, Math.min(1, ratio)), hauteur);
  ctx.strokeStyle = ENCRE_CLAIR;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, largeur - 1, hauteur - 1);
}

// Grille façon "papier à plan" (bleu de calque très pâle rendu en encre) —
// fond du cadre où se trouvait le portrait sur la fiche personnage, pour que
// le plan de navire ci-dessous ressemble à un vrai plan de chantier naval et
// pas à un dessin flottant sur du vide.
function dessinerGrillePlan(ctx, x, y, w, h, pas = 14) {
  ctx.strokeStyle = 'rgba(59,42,26,0.10)';
  ctx.lineWidth = 1;
  for (let gx = x; gx <= x + w; gx += pas) {
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
    ctx.stroke();
  }
  for (let gy = y; gy <= y + h; gy += pas) {
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }
}

// Trace le contour de coque (plan vu de dessus, proue en haut) à une échelle
// donnée — factorisé pour pouvoir le tracer deux fois (coque "Double") sans
// dupliquer la géométrie.
function tracerContourCoque(ctx, cx, yProue, yEpaule, yHanche, yPoupe, demiLargeur) {
  // Proue étrave (pointe qui reste fine avant d'évaser vers la largeur
  // maximale) — le point de contrôle proche de l'axe est ce qui empêche la
  // courbe de "boucher" tout de suite en arrondi, contrairement à la poupe
  // (plus courte, volontairement plus ronde/plate).
  ctx.beginPath();
  ctx.moveTo(cx, yProue);
  ctx.quadraticCurveTo(cx + demiLargeur * 0.1, yProue + (yEpaule - yProue) * 0.6, cx + demiLargeur, yEpaule);
  ctx.lineTo(cx + demiLargeur, yHanche);
  ctx.quadraticCurveTo(cx + demiLargeur, yPoupe, cx + demiLargeur * 0.35, yPoupe);
  ctx.lineTo(cx - demiLargeur * 0.35, yPoupe);
  ctx.quadraticCurveTo(cx - demiLargeur, yPoupe, cx - demiLargeur, yHanche);
  ctx.lineTo(cx - demiLargeur, yEpaule);
  ctx.quadraticCurveTo(cx - demiLargeur * 0.1, yProue + (yEpaule - yProue) * 0.6, cx, yProue);
  ctx.closePath();
}

// Hachures diagonales confinées à la forme actuellement tracée (appelant
// responsable du clip) — sert à distinguer les matériaux de coque sans sortir
// de la palette encre/parchemin (pas de couleurs "bois" réalistes).
function hachurerCoque(ctx, x, y, w, h, pas, alpha) {
  ctx.save();
  ctx.strokeStyle = `rgba(59,42,26,${alpha})`;
  ctx.lineWidth = 1;
  for (let d = -h; d < w + h; d += pas) {
    ctx.beginPath();
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d + h, y + h);
    ctx.stroke();
  }
  ctx.restore();
}

// Plan de navire vu de dessus (proue en haut) : matérialise la coque choisie
// (hachurage — simple/croisé/aucun/double-contour selon le matériau), le
// gréement (pictogramme de voile par mât — triangle=latin, rectangle=carré,
// les deux pour un mixte) et l'armement RÉELLEMENT monté (ports de canons le
// long de la coque, taille selon le calibre, un seul emplacement dessiné par
// canon en cale — vide et non tirant). Remplace l'ancienne peinture de profil :
// ce plan porte une information de jeu, ce n'est plus une simple décoration.
function dessinerPlanNavire(ctx, x, y, w, h, navire) {
  const cx = x + w / 2;
  const yProue = y + h * 0.11;
  const yEpaule = y + h * 0.34;
  const yHanche = y + h * 0.76;
  const yPoupe = y + h * 0.88;
  const demiLargeur = w * 0.27;

  // --- Éperon : prolonge la proue vers le haut, longueur/style selon le type.
  const eperonSpec = { aucun: 0, court: 10, long: 18, guerre: 25 }[navire.eperon] || 0;
  if (eperonSpec > 0) {
    ctx.strokeStyle = ENCRE;
    ctx.lineWidth = navire.eperon === 'guerre' ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(cx, yProue);
    ctx.lineTo(cx, yProue - eperonSpec);
    ctx.stroke();
    if (navire.eperon === 'guerre') {
      ctx.beginPath();
      ctx.moveTo(cx - 5, yProue - eperonSpec + 6);
      ctx.lineTo(cx + 5, yProue - eperonSpec + 6);
      ctx.stroke();
    }
  }

  // --- Coque : contour + traitement selon le matériau.
  ctx.save();
  tracerContourCoque(ctx, cx, yProue, yEpaule, yHanche, yPoupe, demiLargeur);
  ctx.fillStyle = 'rgba(239,227,196,0.55)';
  ctx.fill();
  ctx.clip();
  if (navire.coque === 'chene') {
    hachurerCoque(ctx, x, y, w, h, 11, 0.16);
  } else if (navire.coque === 'acajou') {
    hachurerCoque(ctx, x, y, w, h, 8, 0.20);
    hachurerCoque(ctx, x, y + h, w, -h, 8, 0.20);
  }
  // 'pin' : aucune hachure (construction légère) — le contour seul suffit.
  ctx.restore();

  tracerContourCoque(ctx, cx, yProue, yEpaule, yHanche, yPoupe, demiLargeur);
  ctx.strokeStyle = ENCRE;
  ctx.lineWidth = 2;
  ctx.stroke();
  // 'double' : un second contour, en retrait, pour le double-bordé.
  if (navire.coque === 'double') {
    tracerContourCoque(ctx, cx, yProue + 6, yEpaule + 4, yHanche - 4, yPoupe - 6, demiLargeur - 6);
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // --- Ports de canons : montés uniquement (la cale n'arme rien), en bandes
  // par calibre le long du flanc (léger à la proue, lourd vers la poupe).
  const TAILLE_PORT = { quatre: 3, douze: 4.5, vingtQuatre: 6 };
  const ordre = ['quatre', 'douze', 'vingtQuatre'];
  const flancDebut = yEpaule + 6, flancFin = yHanche - 6;
  const parCote = ordre.map(c => Math.round((navire.canons[c] || 0) / 2));
  const totalParCote = parCote.reduce((a, b) => a + b, 0);
  if (totalParCote > 0) {
    const pas = (flancFin - flancDebut) / totalParCote;
    [1, -1].forEach(sens => {
      let py = flancDebut;
      ordre.forEach((cal, i) => {
        const taille = TAILLE_PORT[cal];
        for (let n = 0; n < parCote[i]; n++) {
          const portY = py + pas / 2;
          ctx.fillStyle = CIRE;
          ctx.strokeStyle = ENCRE;
          ctx.lineWidth = 0.75;
          ctx.fillRect(cx + sens * demiLargeur - taille / 2, portY - taille / 2, taille, taille);
          ctx.strokeRect(cx + sens * demiLargeur - taille / 2, portY - taille / 2, taille, taille);
          py += pas;
        }
      });
    });
  }

  // --- Mâts : un point par mât, surmonté d'un pictogramme de voile selon le
  // gréement — triangle (latin), rectangle (carré), un de chaque (mixte).
  const mastsY = [yEpaule + (yHanche - yEpaule) * 0.28, yEpaule + (yHanche - yEpaule) * 0.62];
  const typesVoile = navire.greement === 'mixte' ? ['latin', 'carre'] : [navire.greement, navire.greement];
  mastsY.forEach((my, i) => {
    ctx.fillStyle = ENCRE;
    ctx.beginPath();
    ctx.arc(cx, my, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(59,42,26,0.5)';
    ctx.strokeStyle = ENCRE;
    ctx.lineWidth = 1;
    if (typesVoile[i] === 'latin') {
      ctx.beginPath();
      ctx.moveTo(cx, my - 18);
      ctx.lineTo(cx + 13, my - 2);
      ctx.lineTo(cx, my - 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(cx - 11, my - 16, 22, 12);
      ctx.strokeRect(cx - 11, my - 16, 22, 12);
    }
  });
}

// `data` regroupe navire + les éléments déjà calculés par
// commands/navire.js#construireEmbedNavire (archetype, coque, greement, eperon,
// etatCoque, etatMats, vitesse, cale...) — le rendu ne fait aucun calcul de
// jeu, comme les autres cartes.
function genererCarteNavire(data) {
  const {
    navire, archetype, coque, greement, eperon, etatCoque, etatMats, vitesse,
    capitaineLabel, statutLabel, totalCanons, totalCanonsEnCale, canonsEnCaleDetail,
    caleOccupeeCanons, cargaisonTotale, caleMax, texteCargaison, sousEffectif
  } = data;

  const canvas = createCanvas(LARGEUR, HAUTEUR);
  const ctx = canvas.getContext('2d');

  const cardX = MARGE + ROULEAU_LARGEUR, cardY = MARGE, cardW = 824, cardH = HAUTEUR - MARGE * 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  tracerFormeParchemin(ctx, cardX, cardY, cardW, cardH);
  ctx.fillStyle = PARCHEMIN_BAS;
  ctx.fill();
  ctx.restore();

  tracerFormeParchemin(ctx, cardX, cardY, cardW, cardH);
  const degrade = ctx.createLinearGradient(0, cardY, 0, cardY + cardH);
  degrade.addColorStop(0, PARCHEMIN_HAUT);
  degrade.addColorStop(1, PARCHEMIN_BAS);
  ctx.fillStyle = degrade;
  ctx.fill();
  ctx.save();
  ctx.clip();

  dessinerFacettes(ctx, cardX, cardY, cardW, cardH);
  dessinerGrain(ctx, cardX, cardY, cardW, cardH);
  dessinerAureoles(ctx, cardX, cardY, cardW, cardH);
  dessinerRousseurs(ctx, cardX, cardY, cardW, cardH);

  const vignette = ctx.createRadialGradient(
    cardX + cardW / 2, cardY + cardH / 2, cardW * 0.18,
    cardX + cardW / 2, cardY + cardH / 2, cardW * 0.68
  );
  vignette.addColorStop(0, 'rgba(59,42,26,0)');
  vignette.addColorStop(1, 'rgba(50,35,20,0.48)');
  ctx.fillStyle = vignette;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  ctx.restore();

  const depassement = 10;
  dessinerRouleau(ctx, cardX - ROULEAU_LARGEUR, cardY - depassement, ROULEAU_LARGEUR, cardH + depassement * 2, 'gauche');
  dessinerRouleau(ctx, cardX + cardW, cardY - depassement, ROULEAU_LARGEUR, cardH + depassement * 2, 'droite');

  ctx.strokeStyle = ENCRE_CLAIR;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cardX + 10, cardY + 10, cardW - 20, cardH - 20);

  ctx.fillStyle = ENCRE;
  ctx.font = 'bold 22px serif';
  ctx.textAlign = 'center';
  ctx.fillText('REGISTRE DU NAVIRE', LARGEUR / 2, cardY + 42);
  ctx.textAlign = 'left';

  ctx.strokeStyle = ENCRE_CLAIR;
  ctx.beginPath();
  ctx.moveTo(cardX + 40, cardY + 58);
  ctx.lineTo(cardX + cardW - 40, cardY + 58);
  ctx.stroke();

  // Sceau de cire (ancre).
  const sceauX = cardX + cardW - 30, sceauY = cardY + 26, sceauR = 28;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 3;
  tracerFormeCire(ctx, sceauX, sceauY, sceauR);
  const degradeSceau = ctx.createRadialGradient(sceauX - 10, sceauY - 10, 3, sceauX, sceauY, sceauR + 6);
  degradeSceau.addColorStop(0, CIRE_CLAIRE);
  degradeSceau.addColorStop(0.6, CIRE);
  degradeSceau.addColorStop(1, CIRE_FONCE);
  ctx.fillStyle = degradeSceau;
  ctx.fill();
  ctx.restore();

  tracerFormeCire(ctx, sceauX, sceauY, sceauR);
  ctx.strokeStyle = CIRE_FONCE;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.save();
  tracerFormeCire(ctx, sceauX, sceauY, sceauR);
  ctx.clip();
  const brillance = ctx.createRadialGradient(sceauX - 12, sceauY - 14, 1, sceauX - 12, sceauY - 14, 20);
  brillance.addColorStop(0, 'rgba(255,255,255,0.4)');
  brillance.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = brillance;
  ctx.fillRect(sceauX - sceauR - 4, sceauY - sceauR - 4, (sceauR + 4) * 2, (sceauR + 4) * 2);
  ctx.restore();

  ctx.globalAlpha = 0.55;
  dessinerSilhouetteAncre(ctx, sceauX + 1.2, sceauY + 1.5, CIRE_FONCE);
  ctx.globalAlpha = 0.35;
  dessinerSilhouetteAncre(ctx, sceauX - 1, sceauY - 1.2, CIRE_CLAIRE);
  ctx.globalAlpha = 1;
  dessinerEmblemeAncre(ctx, sceauX, sceauY);

  // Plan du navire (vu de dessus, proue en haut) — dans le même cadre que le
  // portrait de la fiche personnage, mais porteur d'information de jeu
  // (coque/gréement/armement) plutôt que décoratif.
  const px = cardX + 34, py = cardY + 78, pw = 210, ph = 300;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = '#000000';
  ctx.fillRect(px, py, pw, ph);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, pw, ph);
  ctx.clip();
  ctx.fillStyle = '#e4d9b4';
  ctx.fillRect(px, py, pw, ph);
  dessinerGrillePlan(ctx, px, py, pw, ph);
  dessinerPlanNavire(ctx, px, py, pw, ph, navire);
  const vignettePortrait = ctx.createRadialGradient(
    px + pw / 2, py + ph / 2, ph * 0.35,
    px + pw / 2, py + ph / 2, ph * 0.72
  );
  vignettePortrait.addColorStop(0, 'rgba(30,20,10,0)');
  vignettePortrait.addColorStop(1, 'rgba(30,20,10,0.2)');
  ctx.fillStyle = vignettePortrait;
  ctx.fillRect(px, py, pw, ph);
  ctx.restore();
  ctx.strokeStyle = ENCRE;
  ctx.lineWidth = 3;
  ctx.strokeRect(px, py, pw, ph);
  ctx.lineWidth = 1;
  ctx.strokeRect(px - 5, py - 5, pw + 10, ph + 10);
  ctx.lineWidth = 1.5;
  [[px - 5, py - 5, 1, 1], [px + pw + 5, py - 5, -1, 1], [px - 5, py + ph + 5, 1, -1], [px + pw + 5, py + ph + 5, -1, -1]]
    .forEach(([cx2, cy2, dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(cx2, cy2 + dy * 12);
      ctx.lineTo(cx2, cy2);
      ctx.lineTo(cx2 + dx * 12, cy2);
      ctx.stroke();
    });

  ctx.fillStyle = ENCRE;
  ctx.font = 'bold 15px serif';
  ctx.fillText(tronquer(ctx, navire.nom, pw), px, py + ph + 24);
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = 'italic 12px serif';
  ctx.fillText(tronquer(ctx, archetype.label, pw), px, py + ph + 42);

  // Colonne droite.
  const rx = px + pw + 30;
  const rw = cardX + cardW - 34 - rx;
  let ry = cardY + 90;

  const ligneIdentite = (label, valeur) => {
    ctx.fillStyle = ENCRE_CLAIR;
    ctx.font = '12px serif';
    ctx.fillText(label.toUpperCase(), rx, ry);
    ctx.fillStyle = ENCRE;
    ctx.font = 'bold 14px serif';
    ctx.fillText(tronquer(ctx, valeur, rw - 130), rx + 130, ry);
    ry += 25;
  };
  ligneIdentite('Capitaine', capitaineLabel);
  ligneIdentite('Archétype', archetype.label);
  ligneIdentite('Statut', statutLabel);
  ligneIdentite('Vitesse finale', `${vitesse} nœud${vitesse > 1 ? 's' : ''}${vitesse === 0 ? ' (paralysé)' : ''}`);

  ry += 8;
  dessinerDivider(ctx, rx, ry, rw, 'Coque & gréement');
  ry += 26;

  const barreX = rx + 90, barreW = rw - 90 - 55;
  ctx.fillStyle = ENCRE;
  ctx.font = '12px serif';
  ctx.fillText('Coque', rx, ry + 9);
  dessinerBarre(ctx, barreX, ry, barreW, 12, navire.pvCoqueActuel / navire.pvCoqueMax, CIRE);
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '11px serif';
  ctx.fillText(`${navire.pvCoqueActuel}/${navire.pvCoqueMax}`, barreX + barreW + 8, ry + 9);
  ry += 23;

  ctx.fillStyle = ENCRE;
  ctx.font = '12px serif';
  ctx.fillText('Mâts', rx, ry + 9);
  dessinerBarre(ctx, barreX, ry, barreW, 12, navire.pvMatsActuel / navire.pvMatsMax, CIRE);
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '11px serif';
  ctx.fillText(`${navire.pvMatsActuel}/${navire.pvMatsMax}`, barreX + barreW + 8, ry + 9);
  ry += 32;

  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '12px serif';
  const texteMateriaux = `${etatCoque.label} · ${etatMats.label} — ${coque.label} · ${greement.label} · Éperon : ${eperon.label}`;
  ctx.fillText(tronquer(ctx, texteMateriaux, rw), rx, ry);
  ry += 34;

  dessinerDivider(ctx, rx, ry, rw, 'Armement');
  ry += 22;
  ctx.fillStyle = ENCRE;
  ctx.font = 'bold 13px serif';
  ctx.fillText(tronquer(ctx, `4lb ${navire.canons.quatre} · 12lb ${navire.canons.douze} · 24lb ${navire.canons.vingtQuatre} (${totalCanons}/${archetype.canonsMax})`, rw), rx, ry);
  ry += 20;
  if (totalCanonsEnCale > 0) {
    ctx.fillStyle = ENCRE_CLAIR;
    ctx.font = 'italic 11px serif';
    ctx.fillText(tronquer(ctx, `En cale (non montés) : ${canonsEnCaleDetail}`, rw), rx, ry);
    ry += 18;
  }

  ry += 12;
  dessinerDivider(ctx, rx, ry, rw, 'Équipage');
  ry += 22;
  ctx.fillStyle = ENCRE;
  ctx.font = '12px serif';
  ctx.fillText('Effectif', rx, ry + 9);
  dessinerBarre(ctx, barreX, ry, barreW, 12, navire.equipageActuel / archetype.equipageMax, CIRE);
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '11px serif';
  ctx.fillText(`${navire.equipageActuel}/${archetype.equipageMax}`, barreX + barreW + 8, ry + 9);
  ry += 23;
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '12px serif';
  ctx.fillText(`Manœuvre minimale : ${archetype.manoeuvreMin}${sousEffectif ? ' — sous-effectif' : ''}`, rx, ry);
  ry += 30;

  dessinerDivider(ctx, rx, ry, rw, 'Cargaison');
  ry += 22;
  ctx.fillStyle = ENCRE;
  ctx.font = '12px serif';
  ctx.fillText(`Cale : ${caleOccupeeCanons}t canons + ${cargaisonTotale}t cargaison / ${caleMax}t`, rx, ry);
  ry += 18;
  ctx.fillStyle = ENCRE_CLAIR;
  ctx.font = '12px serif';
  ctx.fillText(tronquer(ctx, texteCargaison, rw), rx, ry);

  dessinerCoinCorne(ctx, cardX + cardW - 4, cardY + cardH - 4, 32);

  return canvas.toBuffer('image/png');
}

module.exports = { genererCarteNavire };
