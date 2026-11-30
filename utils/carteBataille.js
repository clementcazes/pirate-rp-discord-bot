// utils/carteBataille.js
// Génère une carte PNG de la bataille en cours : position approximative de
// chaque navire, calée sur les distances réellement suivies entre navires
// adverses (voir models/BatailleNavale.js#distancesNavires) via un simple
// layout à ressorts (spring layout) — répond au besoin visuel "qui est proche
// de qui" qu'un texte de N paires de distances ne peut plus offrir au-delà de
// quelques navires. Les distances entre navires ALLIÉS ne sont pas une donnée
// de jeu : une distance cosmétique fixe les regroupe visuellement par camp.
// Fonction pure de rendu : ne lit/modifie aucun état au-delà de ses paramètres.
const { createCanvas } = require('@napi-rs/canvas');

const LARGEUR = 700;
const HAUTEUR = 500;
const MARGE = 60;

const FOND = '#0d1b2a';
const GRILLE = 'rgba(255,255,255,0.06)';
const TEXTE_PRIMAIRE = '#ffffff';
const TEXTE_MUET = '#9aa7b2';
const LIGNE_PROXIMITE = 'rgba(255,255,255,0.35)';

// Palette catégorielle validée (skill dataviz, scripts/validate_palette.js)
// contre ce fond sombre (#0d1b2a) — ordre FIXE, jamais cyclé. 4 emplacements =
// MAX_CAMPS dans commands/bataillenavale.js. Slots 3/4 (jaune/vert) en zone
// limite de séparation CVD (ΔE 10.3, floor band) : compensé par le libellé
// direct sur chaque point — jamais la couleur seule pour identifier un camp.
const COULEURS_CAMPS = ['#3987e5', '#199e70', '#c98500', '#008300'];

const PIXELS_PAR_ENCABLURE = 14;
// Distance purement cosmétique (pas une donnée de jeu) entre deux navires
// alliés, juste pour qu'ils se regroupent visuellement par camp.
const DISTANCE_COSMETIQUE_ALLIES = 3;
// Plafond de distance pris en compte pour le layout : au-delà, une seule paire
// très éloignée ("hors de portée") ne doit pas écraser l'échelle de toute la
// carte pour les paires proches.
const PLAFOND_DISTANCE_LAYOUT = 30;
// Ne pas tracer de ligne de proximité au-delà de la zone "proche" (voir
// gameData.ZONES_COMBAT_NAVAL) — sinon l'image se remplit de lignes entre des
// navires qui ne peuvent de toute façon rien tenter l'un contre l'autre ce round.
const DISTANCE_MAX_LIGNE_PROXIMITE = 8;

function clePaireNoeuds(idX, idY) {
  return [idX, idY].sort().join('|');
}

// Simulation à ressorts minimaliste : chaque paire de navires "tire" ou
// "pousse" vers sa distance cible (en pixels). Suffisant pour ≤10 navires
// (O(n²) par itération, négligeable) — pas besoin d'une vraie lib de layout.
function disposerParRessorts(noeuds, distanceCible) {
  const n = noeuds.length;
  const positions = noeuds.map((_, i) => {
    const angle = (2 * Math.PI * i) / n;
    return { x: Math.cos(angle) * 100, y: Math.sin(angle) * 100 };
  });

  const ITERATIONS = 300;
  const PAS = 0.05;

  for (let iter = 0; iter < ITERATIONS; iter++) {
    const forces = positions.map(() => ({ x: 0, y: 0 }));

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = positions[j].x - positions[i].x;
        const dy = positions[j].y - positions[i].y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const cible = distanceCible(noeuds[i], noeuds[j]) * PIXELS_PAR_ENCABLURE;

        const force = (dist - cible) * PAS;
        const ux = dx / dist;
        const uy = dy / dist;

        forces[i].x += ux * force;
        forces[i].y += uy * force;
        forces[j].x -= ux * force;
        forces[j].y -= uy * force;
      }
    }

    for (let i = 0; i < n; i++) {
      positions[i].x += forces[i].x;
      positions[i].y += forces[i].y;
    }
  }

  return recentrerDansCadre(positions);
}

// Recentre et met à l'échelle (jamais au-delà de 1:1) pour tenir dans le
// cadre avec marge, sans jamais "zoomer" artificiellement un petit combat
// resserré (ce qui fausserait l'impression de proximité).
function recentrerDansCadre(positions) {
  const xs = positions.map(p => p.x);
  const ys = positions.map(p => p.y);
  const spanX = Math.max(Math.max(...xs) - Math.min(...xs), 1);
  const spanY = Math.max(Math.max(...ys) - Math.min(...ys), 1);
  const largeurUtile = LARGEUR - 2 * MARGE;
  const hauteurUtile = HAUTEUR - 2 * MARGE;
  const echelle = Math.min(largeurUtile / spanX, hauteurUtile / spanY, 1);

  const centreX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const centreY = (Math.min(...ys) + Math.max(...ys)) / 2;

  return positions.map(p => ({
    x: LARGEUR / 2 + (p.x - centreX) * echelle,
    y: HAUTEUR / 2 + (p.y - centreY) * echelle
  }));
}

// Rayon d'emprise d'un navire à l'écran (demi-diagonale approximative de sa
// coque, voir dessinerNavire) — les libellés s'appuient dessus pour ne rien
// recouvrir (voir placerLibelles).
const RAYON_POINT = 10;
// Longueur/largeur de la coque dessinée (vue de dessus, proue pointue, poupe
// plus étroite) — la forme indique directement le cap, remplace l'ancien
// point + flèche de proue séparée.
const NAVIRE_LONGUEUR = 20;
const NAVIRE_LARGEUR = 9;
// Portée occupée par la proue devant le centre du navire — réserve la place
// pour les libellés (voir placerLibelles), remplace l'ancien FLECHE_PORTEE.
const NAVIRE_PORTEE_PROUE = NAVIRE_LONGUEUR / 2 + 4;

// Un FORT (défense de colonie, voir Navire.estFort) n'est pas un navire : c'est
// un ouvrage de pierre, immobile, qui tient un morceau de côte. Le réduire au
// même petit point qu'un sloop le rendait illisible et faussait la lecture
// tactique de la carte. On le dessine donc en GRAND CARRÉ crénelé — sa masse à
// l'écran dit son rôle, et sa forme carrée le distingue au premier coup d'œil
// de tout ce qui flotte.
const DEMI_FORT = 34;

// Demi-emprise d'un nœud à l'écran, pour que les libellés (voir placerLibelles)
// contournent un Fort aussi bien qu'un navire. Le Fort pivote désormais avec
// son cap (voir dessinerFort) : sa boîte englobante tourne avec lui, donc on
// prend le rayon circonscrit (demi-diagonale) plutôt que son demi-côté, pour
// qu'aucune rotation ne fasse dépasser un libellé de sa marge de sécurité.
const DEMI_FORT_CIRCONSCRIT = DEMI_FORT * Math.SQRT2;
function demiEmprise(noeud) {
  return noeud.estFort ? DEMI_FORT_CIRCONSCRIT : RAYON_POINT;
}

// Le grand carré d'un Fort : corps plein bordé, créneaux sur l'arête tournée
// vers son cap, et une mire centrale rappelant sa batterie tous azimuts (le
// cap ne restreint donc AUCUN bord de tir, voir ligneNavire dans
// commands/bataillenavale.js — la rotation n'est ici qu'une lecture visuelle
// de "vers où regarde le Fort", pas une contrainte de jeu). Cap absent (ne
// devrait plus arriver, un Fort a toujours un cap posé par positionFort, mais
// même filet de sécurité que dessinerNavire) : orientation par défaut vers le
// haut de l'image, cosmétique seulement.
function dessinerFort(ctx, x, y, couleur, capDeg) {
  const d = DEMI_FORT;
  const rad = ((typeof capDeg === 'number' ? capDeg : -90) * Math.PI / 180) + Math.PI / 2;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rad);

  ctx.fillStyle = FOND;
  ctx.fillRect(-d - 2, -d - 2, (d + 2) * 2, (d + 2) * 2);

  ctx.fillStyle = couleur;
  ctx.fillRect(-d, -d, d * 2, d * 2);

  // Créneaux : trois merlons évidés sur l'arête tournée vers le cap (le haut
  // du repère local, avant rotation).
  ctx.fillStyle = FOND;
  const largeurCreneau = (d * 2) / 7;
  for (const k of [1, 3, 5]) {
    ctx.fillRect(-d + k * largeurCreneau, -d, largeurCreneau, largeurCreneau);
  }

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.strokeRect(-d, -d, d * 2, d * 2);

  // Cour intérieure + mire centrale : deux traits qui donnent au bloc son
  // épaisseur d'ouvrage plutôt que de simple carré plein.
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.strokeRect(-d * 0.6, -d * 0.52, d * 1.2, d * 1.12);

  ctx.beginPath();
  ctx.arc(0, d * 0.08, d * 0.22, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.restore();
}

// Petite coque de navire vue de dessus (proue pointue, poupe plus étroite),
// orientée selon le cap — remplace l'ancien point + flèche de proue séparée :
// la forme dit directement où pointe le navire (donc de quel bord ses
// bordées prennent chaque ennemi) sans élément additionnel à lire en plus.
// Cap absent (bataille antérieure au système de cap, layout à ressorts) :
// orientation par défaut (0°, vers la droite) — cosmétique seulement, aucune
// donnée de jeu n'en dépend dans ce cas (voir genererCarteBataille).
function dessinerNavire(ctx, x, y, couleur, capDeg) {
  const rad = (typeof capDeg === 'number' ? capDeg : 0) * Math.PI / 180;
  const fx = Math.cos(rad), fy = Math.sin(rad);
  const rx = -fy, ry = fx; // perpendiculaire (tribord)
  const L = NAVIRE_LONGUEUR, W = NAVIRE_LARGEUR;

  const point = (avant, cote) => ({ x: x + fx * avant + rx * cote, y: y + fy * avant + ry * cote });

  const coque = [
    point(L * 0.5, 0),
    point(L * 0.05, W * 0.5),
    point(-L * 0.5, W * 0.35),
    point(-L * 0.5, -W * 0.35),
    point(L * 0.05, -W * 0.5)
  ];

  ctx.beginPath();
  coque.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();

  // Halo de fond (même principe que l'ancien anneau du point) pour détacher
  // la coque des lignes de proximité et des autres navires qui se chevauchent.
  ctx.lineWidth = 4;
  ctx.strokeStyle = FOND;
  ctx.stroke();

  ctx.fillStyle = couleur;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.stroke();

  // Ligne de quille : simple trait central, donne un peu de relief à la coque.
  const arriere = point(-L * 0.35, 0);
  const avant = point(L * 0.35, 0);
  ctx.beginPath();
  ctx.moveTo(arriere.x, arriere.y);
  ctx.lineTo(avant.x, avant.y);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function seChevauchent(a, b) {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}

// Rose des vents : sans elle, les caps de boussole proposés à la manœuvre
// ('🧭 Mettre un cap de boussole', voir commands/bataillenavale.js#CAPS_ABSOLUS)
// seraient injouables — rien sur l'image ne disait où était le nord. Repère
// y-bas : le nord est donc vers le HAUT de l'image.
function dessinerRoseDesVents(ctx) {
  const cx = LARGEUR - 34;
  const cy = 34;
  const r = 15;

  ctx.beginPath();
  ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(13,27,42,0.75)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Aiguille : moitié nord pleine, moitié sud en retrait.
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx - 4, cy + 2);
  ctx.lineTo(cx + 4, cy + 2);
  ctx.closePath();
  ctx.fillStyle = TEXTE_PRIMAIRE;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(cx, cy + r - 4);
  ctx.lineTo(cx - 4, cy + 2);
  ctx.lineTo(cx + 4, cy + 2);
  ctx.closePath();
  ctx.fillStyle = TEXTE_MUET;
  ctx.fill();

  ctx.fillStyle = TEXTE_PRIMAIRE;
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('N', cx, cy - r - 7);
}

// Libellés des navires, tracés APRÈS les points et les flèches (et jamais dans
// la même passe) pour qu'aucun navire dessiné plus tard ne vienne couvrir le nom
// d'un navire dessiné plus tôt.
//
// Placement : le nom part à l'OPPOSÉ de la proue. Il était auparavant collé à
// droite du point quoi qu'il arrive, si bien qu'un navire au cap est (le cas le
// plus courant : les caps initiaux pointent vers l'ennemi) se prenait sa propre
// flèche en travers du nom. À défaut de place de ce côté, on tente l'autre bord,
// puis on décale verticalement — et on garde le premier emplacement qui ne
// chevauche ni un autre nom, ni un point de navire.
function placerLibelles(ctx, noeuds, positions) {
  ctx.font = 'bold 12px sans-serif';
  ctx.textBaseline = 'middle';

  // Les points sont des obstacles dès le départ : un nom ne doit jamais barrer
  // un navire (le sien comme celui d'un autre) — ni la masse d'un Fort, dont
  // l'emprise est bien plus large (voir demiEmprise).
  const obstacles = positions.map((p, i) => {
    const d = demiEmprise(noeuds[i]);
    return { x1: p.x - d, x2: p.x + d, y1: p.y - d, y2: p.y + d };
  });

  const HAUTEUR_TEXTE = 13;

  noeuds.forEach((noeud, i) => {
    const { x, y } = positions[i];
    const largeur = ctx.measureText(noeud.nom).width;
    const ECART = demiEmprise(noeud) + 4;

    // Le côté préféré est celui d'où part la coque, à l'opposé de sa proue.
    // Sans cap connu (Fort, ou bataille sans cap), on garde la droite historique.
    const aCap = typeof noeud.cap === 'number' && !noeud.estFort;
    const radOppose = aCap ? (noeud.cap + 180) * Math.PI / 180 : 0;
    const droiteDabord = aCap ? Math.cos(radOppose) >= 0 : true;

    // Marge à laisser du côté de la proue pour ne pas la toucher.
    const ecartProue = aCap ? NAVIRE_PORTEE_PROUE + 4 : ECART;

    const candidats = [];
    for (const dy of [0, -HAUTEUR_TEXTE - 2, HAUTEUR_TEXTE + 2, -2 * (HAUTEUR_TEXTE + 2), 2 * (HAUTEUR_TEXTE + 2)]) {
      for (const droite of droiteDabord ? [true, false] : [false, true]) {
        // Du côté opposé à la proue on peut se coller au point ; du côté de la
        // proue il faut dégager toute sa longueur.
        const cotePreference = droite === droiteDabord;
        const ecart = cotePreference ? ECART : ecartProue;
        const gx = droite ? x + ecart : x - ecart;
        candidats.push({
          x: gx,
          y: y + dy,
          align: droite ? 'left' : 'right',
          boite: {
            x1: droite ? gx : gx - largeur,
            x2: droite ? gx + largeur : gx,
            y1: y + dy - HAUTEUR_TEXTE / 2,
            y2: y + dy + HAUTEUR_TEXTE / 2
          }
        });
      }
    }

    const libre = candidats.find(c =>
      c.boite.x1 >= 2 && c.boite.x2 <= LARGEUR - 2 &&
      c.boite.y1 >= 2 && c.boite.y2 <= HAUTEUR - 2 &&
      !obstacles.some(o => seChevauchent(c.boite, o))
    );
    // Aucun emplacement libre (grappe très serrée) : on retombe sur le premier
    // candidat plutôt que d'escamoter le nom — un nom qui se superpose reste
    // plus utile qu'un navire anonyme, et le halo ci-dessous le garde lisible.
    const place = libre || candidats[0];

    ctx.textAlign = place.align;
    // Halo : le nom reste lisible par-dessus la grille, les liens de proximité
    // et, en dernier recours, un autre libellé.
    ctx.lineWidth = 3;
    ctx.strokeStyle = FOND;
    ctx.strokeText(noeud.nom, place.x, place.y);
    ctx.fillStyle = TEXTE_PRIMAIRE;
    ctx.fillText(noeud.nom, place.x, place.y);

    obstacles.push(place.boite);
  });

  ctx.textBaseline = 'alphabetic';
}

function dessinerCarte(noeuds, positions, distanceReelle) {
  const canvas = createCanvas(LARGEUR, HAUTEUR);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = FOND;
  ctx.fillRect(0, 0, LARGEUR, HAUTEUR);

  ctx.strokeStyle = GRILLE;
  ctx.lineWidth = 1;
  for (let x = 0; x <= LARGEUR; x += 40) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, HAUTEUR); ctx.stroke();
  }
  for (let y = 0; y <= HAUTEUR; y += 40) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(LARGEUR, y); ctx.stroke();
  }

  // Liens de proximité : paires adverses en zone contact/proche uniquement
  // (sinon l'image se noie de lignes sans intérêt tactique ce round), avec la
  // distance en encablures au milieu du trait.
  for (let i = 0; i < noeuds.length; i++) {
    for (let j = i + 1; j < noeuds.length; j++) {
      if (noeuds[i].campIndex === noeuds[j].campIndex) continue;
      const distance = distanceReelle.get(clePaireNoeuds(noeuds[i].id, noeuds[j].id));
      if (distance === undefined || distance > DISTANCE_MAX_LIGNE_PROXIMITE) continue;

      ctx.strokeStyle = LIGNE_PROXIMITE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(positions[i].x, positions[i].y);
      ctx.lineTo(positions[j].x, positions[j].y);
      ctx.stroke();

      // Halo, comme les noms de navires : au contact, plusieurs traits et leurs
      // distances se croisent au même endroit et les chiffres devenaient illisibles.
      const mx = (positions[i].x + positions[j].x) / 2;
      const my = (positions[i].y + positions[j].y) / 2;
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = FOND;
      ctx.strokeText(`${distance}`, mx, my - 4);
      ctx.fillStyle = TEXTE_MUET;
      ctx.fillText(`${distance}`, mx, my - 4);
    }
  }

  // Coques de navire (voir dessinerNavire, orientée selon le cap — même
  // repère que les positions, y vers le bas, donc (cos, sin) du cap pointe
  // dans la bonne direction à l'écran) ou grand carré pour un Fort (voir
  // dessinerFort). Les libellés passent APRÈS, en une seule fois (voir
  // placerLibelles) — jamais la couleur seule pour identifier un camp (voir
  // la note sur la palette).
  noeuds.forEach((noeud, i) => {
    const { x, y } = positions[i];
    const couleur = COULEURS_CAMPS[noeud.campIndex % COULEURS_CAMPS.length];

    if (noeud.estFort) {
      dessinerFort(ctx, x, y, couleur, noeud.cap);
      return;
    }

    dessinerNavire(ctx, x, y, couleur, noeud.cap);
  });

  placerLibelles(ctx, noeuds, positions);
  dessinerRoseDesVents(ctx);

  // Légende (une entrée par camp présent, ≥2 séries donc toujours affichée).
  // textAlign explicite : les passes précédentes (libellés, rose des vents) le
  // laissent sur une valeur quelconque.
  ctx.textAlign = 'left';
  const campsPresents = [...new Map(noeuds.map(n => [n.campIndex, n.campNom])).entries()].sort((a, b) => a[0] - b[0]);
  campsPresents.forEach(([campIndex, campNom], i) => {
    const y = 20 + i * 18;
    ctx.beginPath();
    ctx.arc(20, y, 6, 0, Math.PI * 2);
    ctx.fillStyle = COULEURS_CAMPS[campIndex % COULEURS_CAMPS.length];
    ctx.fill();
    ctx.fillStyle = TEXTE_PRIMAIRE;
    ctx.font = '12px sans-serif';
    ctx.fillText(campNom, 32, y + 4);
  });

  return canvas.toBuffer('image/png');
}

// bataille : document BatailleNavale (camps[] + positionsNavires[] +
// distancesNavires[]).
// parId : Map navireId (string) -> document Navire réel (voir
// commands/bataillenavale.js#chargerFlotte) — sert juste à lire le nom.
// Renvoie null si aucun navire à placer (ne devrait pas arriver une fois le
// combat démarré).
//
// Depuis le mouvement relatif, les batailles portent de vraies positions 2D
// (models/BatailleNavale.js#positionsNavires) : la carte est alors un tracé
// EXACT (converti en pixels puis recadré), plus une approximation. Le layout à
// ressorts est conservé en secours pour une bataille antérieure à ce
// changement (pas de positions en base).
function genererCarteBataille(bataille, parId) {
  const posParId = new Map((bataille.positionsNavires || []).map(p => [p.navireId.toString(), p]));

  const noeuds = [];
  bataille.camps.forEach((camp, campIndex) => {
    for (const n of camp.navires) {
      const navire = parId.get(n.navireId.toString());
      if (!navire) continue;
      const pos = posParId.get(n.navireId.toString());
      noeuds.push({
        id: n.navireId.toString(),
        nom: navire.nom,
        campIndex,
        campNom: camp.nom,
        estFort: !!navire.estFort,
        // cap réel seulement si la bataille a de vraies positions (voir plus bas :
        // le layout à ressorts de secours produit des positions synthétiques dont
        // le cap n'aurait aucun sens visuel).
        cap: pos && typeof pos.cap === 'number' ? pos.cap : undefined
      });
    }
  });

  if (noeuds.length === 0) return null;

  const distanceReelle = new Map();
  for (const d of bataille.distancesNavires) {
    distanceReelle.set(clePaireNoeuds(d.navireA.toString(), d.navireB.toString()), d.distance);
  }

  const tousPositionnes = noeuds.every(n => posParId.has(n.id));
  if (tousPositionnes) {
    const positions = recentrerDansCadre(noeuds.map(n => {
      const p = posParId.get(n.id);
      return { x: p.x * PIXELS_PAR_ENCABLURE, y: p.y * PIXELS_PAR_ENCABLURE };
    }));
    return dessinerCarte(noeuds, positions, distanceReelle);
  }

  // Layout à ressorts de secours : positions synthétiques, le cap stocké n'y
  // correspond plus — on retire les flèches de proue pour ne pas induire en erreur.
  for (const n of noeuds) n.cap = undefined;

  function distanceCible(a, b) {
    if (a.campIndex === b.campIndex) return DISTANCE_COSMETIQUE_ALLIES;
    const reelle = distanceReelle.get(clePaireNoeuds(a.id, b.id)) ?? PLAFOND_DISTANCE_LAYOUT;
    return Math.min(reelle, PLAFOND_DISTANCE_LAYOUT);
  }

  const positions = disposerParRessorts(noeuds, distanceCible);
  return dessinerCarte(noeuds, positions, distanceReelle);
}

// COULEURS_CAMPS exportée pour utils/carteBatailleTerrestre.js : même palette
// validée (skill dataviz), même contrainte "jamais la couleur seule pour
// identifier un camp" — une seule source de vérité pour les deux cartes.
module.exports = { genererCarteBataille, COULEURS_CAMPS };
