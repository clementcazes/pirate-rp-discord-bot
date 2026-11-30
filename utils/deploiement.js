// utils/deploiement.js
// Grille de DÉPLOIEMENT partagée par les deux systèmes de bataille (navale et
// terrestre) : avant que le combat commence, chaque CAMP reçoit un côté de la
// carte, découpé en 9 cases (3 colonnes × 3 lignes). Chaque joueur y place ses
// unités (navires ou groupes) — les alliés d'un même camp se partagent la zone.
//
// Discord n'ayant pas de glisser-déposer, une CASE NOMMÉE est le compromis :
// lisible dans un menu, sans faire manipuler des coordonnées abstraites. La case
// est la source de vérité pendant le déploiement ; les positions (x, y, cap)
// s'en déduisent (voir positionDeCase), ce qui garde le placement reproductible
// et évite tout empilement exact (les unités d'une même case sont écartées).
//
// Repère identique à celui des deux moteurs (encablures, y vers le bas, angles
// façon utils/navires.js#bearingDegres).

// Colonnes (latéral) × lignes (profondeur, l'AVANT étant le côté de l'ennemi).
const COLONNES = [
  { cle: 'gauche', label: '⬅️ Gauche', index: 0 },
  { cle: 'centre', label: '🎯 Centre', index: 1 },
  { cle: 'droite', label: '➡️ Droite', index: 2 }
];
const LIGNES = [
  { cle: 'avant', label: '⚔️ Avant', index: 0 },
  { cle: 'milieu', label: '🛡️ Milieu', index: 1 },
  { cle: 'arriere', label: '🏕️ Arrière', index: 2 }
];

// Les 9 cases, dans un ordre stable (avant→arrière, gauche→droite) — sert
// directement d'options de menu Discord (9 ≤ 25).
const CASES = [];
for (const l of LIGNES) {
  for (const c of COLONNES) {
    CASES.push({
      cle: `${c.cle}-${l.cle}`,
      label: `${l.label} · ${c.label}`,
      col: c.index,
      row: l.index
    });
  }
}

const CASE_DEFAUT = 'centre-milieu';

// Écarts d'une case à la suivante (encablures) et écartement entre deux unités
// qui partagent la MÊME case.
const ECART_LATERAL = 5;
const ECART_PROFONDEUR = 5;
const ECART_MEME_CASE = 1.8;

function normaliserAngle(deg) {
  return ((deg % 360) + 360) % 360;
}

function caseValide(cle) {
  return CASES.some(c => c.cle === cle);
}

function trouverCase(cle) {
  return CASES.find(c => c.cle === cle) || CASES.find(c => c.cle === CASE_DEFAUT);
}

// Centre de la zone d'un camp : les camps sont disposés en polygone régulier de
// rayon `rayon`, et regardent le centre de la carte (donc l'ennemi).
function centreCamp(campIndex, nCamps, rayon) {
  const angle = (2 * Math.PI * campIndex) / Math.max(1, nCamps);
  const cx = Math.cos(angle) * rayon;
  const cy = Math.sin(angle) * rayon;
  // Cap vers le centre de la carte (0,0) — l'orientation « face à l'ennemi ».
  const cap = normaliserAngle(Math.atan2(-cy, -cx) * 180 / Math.PI);
  return { x: cx, y: cy, cap };
}

// Position (et cap) d'une unité placée dans `cleCase` de la zone du camp
// `campIndex`. `rangDansCase`/`totalDansCase` écartent latéralement les unités
// qui partagent la même case, pour qu'elles ne se superposent jamais.
// `ecartLateral`/`ecartProfondeur` sont surchargeables (défaut : les constantes
// du module) — sert à étirer la grille sur une zone bien plus large que la
// petite emprise standard (voir commands/batailleterrestre.js, déploiement du
// défenseur d'un siège sur toute la carte).
function positionDeCase(campIndex, nCamps, rayon, cleCase, rangDansCase = 0, totalDansCase = 1, ecartLateral = ECART_LATERAL, ecartProfondeur = ECART_PROFONDEUR) {
  const centre = centreCamp(campIndex, nCamps, rayon);
  const c = trouverCase(cleCase);

  const fRad = centre.cap * Math.PI / 180;
  const fx = Math.cos(fRad);
  const fy = Math.sin(fRad);
  // Perpendiculaire au cap (rotation +90° dans un repère y-bas).
  const lx = -fy;
  const ly = fx;

  const decalLateral = (c.col - 1) * ecartLateral
    + (rangDansCase - (totalDansCase - 1) / 2) * ECART_MEME_CASE;
  const decalProfondeur = (1 - c.row) * ecartProfondeur;

  return {
    x: centre.x + lx * decalLateral + fx * decalProfondeur,
    y: centre.y + ly * decalLateral + fy * decalProfondeur,
    cap: centre.cap
  };
}

// Options de menu Discord pour choisir une case.
function optionsCases(caseActuelle = null) {
  return CASES.map(c => ({
    label: c.label,
    value: c.cle,
    default: c.cle === caseActuelle
  }));
}

function labelCase(cle) {
  return trouverCase(cle).label;
}

module.exports = {
  CASES,
  CASE_DEFAUT,
  caseValide,
  centreCamp,
  positionDeCase,
  optionsCases,
  labelCase,
  ECART_LATERAL,
  ECART_PROFONDEUR
};
