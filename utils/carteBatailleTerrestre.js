// utils/carteBatailleTerrestre.js
// Carte PNG du champ de bataille TERRESTRE : chaque GROUPE est un point coloré
// par camp, avec une flèche d'orientation (son cap décide arc de tir et sens de
// charge) et son effectif ; les éléments de TERRAIN (forêt, colline, obstacle,
// rivière) sont dessinés dessous. Tracé 2D EXACT (positions réelles converties
// en pixels puis recadrées), dans le même esprit que utils/carteBataille.js
// (naval). Fonction pure : ne lit/modifie aucun état au-delà de son paramètre.
const { createCanvas } = require('@napi-rs/canvas');
const gameData = require('../config/gameData');
const { COULEURS_CAMPS } = require('./carteBataille');

const LARGEUR = 760;
const HAUTEUR = 520;
const MARGE = 60;

const FOND = '#20180e';
const GRILLE = 'rgba(255,255,255,0.05)';
const TEXTE_PRIMAIRE = '#ffffff';
const TEXTE_MUET = '#c9b79a';
const LIGNE_PROXIMITE = 'rgba(255,255,255,0.28)';

const PIXELS_PAR_ENCABLURE = 16;
const FLECHE_BASE = 7;
const FLECHE_LONGUEUR = 15;
// Ne relie que les paires ennemies à portée de tir (au-delà, aucune interaction
// possible ce round — inutile de saturer la carte).
const DISTANCE_MAX_LIGNE = gameData.BATAILLE_TERRESTRE.PORTEE_TIR;

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Échelle/centrage : englobe groupes ET terrain, ratio préservé (même facteur
// en x et y — sinon les angles de cap seraient faussés).
function calculerTransform(noeuds, terrain) {
  const xs = [];
  const ys = [];
  for (const n of noeuds) { xs.push(n.x); ys.push(n.y); }
  // Les RIVIÈRES sont volontairement exclues du cadrage : elles sont générées
  // pour traverser tout le champ et déborder largement (voir
  // commands/batailleterrestre.js#genererPaysage), justement pour se perdre
  // hors cadre des deux côtés. Les inclure ici était contre-productif — la vue
  // dézoomait pour les faire tenir en entier, si bien qu'une rivière censée
  // couler d'un bord à l'autre s'arrêtait toujours net à l'intérieur de
  // l'image. Hors cadrage, elle dépasse et se fait rogner par le bord : c'est
  // exactement l'effet voulu.
  for (const t of terrain) {
    if (t.type === 'riviere') continue;
    xs.push(t.x - t.rayon, t.x + t.rayon);
    ys.push(t.y - t.rayon, t.y + t.rayon);
  }
  if (xs.length === 0) { xs.push(-1, 1); ys.push(-1, 1); }

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((LARGEUR - 2 * MARGE) / spanX, (HAUTEUR - 2 * MARGE) / spanY, PIXELS_PAR_ENCABLURE);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const toPx = p => ({ x: LARGEUR / 2 + (p.x - cx) * scale, y: HAUTEUR / 2 + (p.y - cy) * scale });
  return { toPx, scale };
}

function dessinerFlecheProue(ctx, x, y, capDeg) {
  const rad = capDeg * Math.PI / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const bx = x + dx * FLECHE_BASE;
  const by = y + dy * FLECHE_BASE;
  const tx = x + dx * (FLECHE_BASE + FLECHE_LONGUEUR);
  const ty = y + dy * (FLECHE_BASE + FLECHE_LONGUEUR);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  const aile = 5;
  const a1 = rad + (150 * Math.PI / 180);
  const a2 = rad - (150 * Math.PI / 180);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx + Math.cos(a1) * aile, ty + Math.sin(a1) * aile);
  ctx.lineTo(tx + Math.cos(a2) * aile, ty + Math.sin(a2) * aile);
  ctx.closePath();
  ctx.fill();
}

function halo(ctx, texte, x, y, align, couleur = TEXTE_PRIMAIRE) {
  ctx.textAlign = align;
  ctx.lineWidth = 3;
  ctx.strokeStyle = FOND;
  ctx.strokeText(texte, x, y);
  ctx.fillStyle = couleur;
  ctx.fillText(texte, x, y);
}

// Pseudo-aléatoire DÉTERMINISTE dérivé d'une position : la texture d'un décor
// (arbres, cailloux…) doit être identique d'un rendu à l'autre, sinon la carte
// « grouille » entre deux rounds alors que rien n'a bougé.
function bruit(x, y, k = 0) {
  const s = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

// ------------------------------------------------------------------
// DÉCORS — rendu par TYPE, les éléments d'un même type étant fusionnés en UN
// SEUL chemin : sans ça, deux disques qui se chevauchent (une rivière est une
// file de disques) laissent voir leurs coutures et les alphas s'additionnent en
// bandes disgracieuses.
// ------------------------------------------------------------------

function cheminDisques(ctx, liste, toPx, scale, grossir = 0) {
  ctx.beginPath();
  for (const t of liste) {
    const c = toPx(t);
    ctx.arc(c.x, c.y, Math.max(2, t.rayon * scale + grossir), 0, Math.PI * 2);
    ctx.closePath();
  }
}

// Canopée : petits disques sombres semés dans l'emprise d'un bois, pour lui
// donner une texture d'arbres plutôt qu'un aplat.
function textureForet(ctx, liste, toPx, scale) {
  ctx.fillStyle = 'rgba(10,48,26,0.55)';
  for (const t of liste) {
    const c = toPx(t);
    const r = t.rayon * scale;
    const n = Math.max(3, Math.round(r / 7));
    for (let i = 0; i < n; i++) {
      const a = bruit(t.x, t.y, i) * Math.PI * 2;
      const d = Math.sqrt(bruit(t.y, t.x, i + 50)) * r * 0.75;
      const rr = 2 + bruit(t.x + i, t.y - i, 7) * 3;
      ctx.beginPath();
      ctx.arc(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, rr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// Relief en DÉGRADÉ (surbrillance haut-gauche, ombre bas-droite) — suggère un
// monticule sans le moindre trait, plus doux qu'un contour.
function textureColline(ctx, liste, toPx, scale) {
  ctx.save();
  cheminDisques(ctx, liste, toPx, scale);
  ctx.clip();
  for (const t of liste) {
    const c = toPx(t);
    const r = Math.max(2, t.rayon * scale);
    const grad = ctx.createRadialGradient(c.x - r * 0.3, c.y - r * 0.3, r * 0.05, c.x, c.y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.32)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.06)');
    grad.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// Rocaille : quelques blocs sombres semés dans l'emprise (même technique que
// textureForet, mais plus gros et plus rares) — donne un aspect « pierraille »
// sans hachures.
function textureObstacle(ctx, liste, toPx, scale) {
  ctx.save();
  cheminDisques(ctx, liste, toPx, scale);
  ctx.clip();
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  for (const t of liste) {
    const c = toPx(t);
    const r = Math.max(2, t.rayon * scale);
    const n = Math.max(2, Math.round(r / 9));
    for (let i = 0; i < n; i++) {
      const a = bruit(t.x, t.y, i + 20) * Math.PI * 2;
      const d = Math.sqrt(bruit(t.y, t.x, i + 80)) * r * 0.65;
      const rr = 4 + bruit(t.x - i, t.y + i, 13) * 5;
      ctx.beginPath();
      ctx.arc(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, rr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// Rivière : un RUBAN continu (un trait épais, bouts et jointures arrondis) le
// long des centres — PAS une chaîne de disques fusionnés. Une rivière est
// composée de nombreux disques qui se chevauchent (jusqu'à une vingtaine pour
// une rivière générée) ; les CONTOURER (cheminDisques + stroke) dessine le
// bord de CHAQUE cercle individuellement — Canvas ne fusionne que le REMPLISSAGE
// d'un chemin composé, jamais son TRACÉ — d'où des dizaines d'arcs qui se
// chevauchent tout le long de la berge. Un ruban n'a qu'un seul bord de chaque
// côté sur toute sa longueur : trois traits au total (berge, eau, reflet), zéro
// couture, quel que soit le nombre de disques d'origine.
function dessinerRuban(ctx, liste, toPx, scale, couleur) {
  const pts = liste.map(t => toPx(t));
  const largeur = Math.max(4, (liste.reduce((s, t) => s + t.rayon, 0) / liste.length) * scale * 2);

  const tracer = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Ombre portée (un seul trait, décalé).
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = largeur;
  ctx.translate(0, 2);
  tracer();
  ctx.stroke();
  ctx.restore();

  // Berge (ruban légèrement plus large, en dessous).
  tracer();
  ctx.strokeStyle = `${couleur}bb`;
  ctx.lineWidth = largeur + 3;
  ctx.stroke();

  // Eau (ruban nominal, par-dessus).
  tracer();
  ctx.strokeStyle = `${couleur}66`;
  ctx.lineWidth = largeur;
  ctx.stroke();

  // Reflet clair au centre.
  tracer();
  ctx.strokeStyle = 'rgba(150,210,245,0.5)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

// Dessine tous les décors, groupés par type/apparence.
function dessinerDecors(ctx, terrain, toPx, scale) {
  // Clé de regroupement : le type pour un preset, la couleur+nom pour un décor
  // personnalisé (deux décors distincts ne doivent pas fusionner).
  const groupes = new Map();
  for (const t of terrain) {
    const preset = gameData.BATAILLE_TERRESTRE.TERRAINS[t.type];
    const couleur = t.effets ? (t.couleur || '#8a6bb0') : (preset ? preset.couleur : null);
    if (!couleur) continue;
    const nom = t.effets ? `${t.emoji || '🔶'} ${t.label || ''}`.trim() : (preset ? preset.label : '');
    const cle = t.effets ? `custom|${couleur}|${nom}` : `preset|${t.type}`;
    if (!groupes.has(cle)) groupes.set(cle, { type: t.type, couleur, nom, custom: !!t.effets, liste: [] });
    groupes.get(cle).liste.push(t);
  }

  for (const g of groupes.values()) {
    // Une rivière (≥ 2 disques) se dessine ENTIÈREMENT en ruban (voir
    // dessinerRuban ci-dessus) — jamais via la fusion de disques ci-dessous,
    // qui laisserait voir le contour de chaque disque le long de la berge.
    if (g.type === 'riviere' && g.liste.length >= 2) {
      dessinerRuban(ctx, g.liste, toPx, scale, g.couleur);
      const milieu = g.liste[Math.floor(g.liste.length / 2)];
      const c = toPx(milieu);
      ctx.font = '11px sans-serif';
      halo(ctx, g.nom, c.x, c.y - 10, 'center', TEXTE_MUET);
      continue;
    }

    // 1) Ombre portée douce, pour décoller le décor du fond.
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = '#000000';
    cheminDisques(ctx, g.liste, toPx, scale, 2);
    ctx.translate(0, 2);
    ctx.fill();
    ctx.restore();

    // 2) Liseré PUIS aplat, tous deux en REMPLISSAGE (jamais en trait — voir
    // dessinerRuban plus haut pour la raison : un bois est un AMAS de 2-4
    // disques qui se chevauchent par construction, voir genererPaysage ; un
    // stroke() sur ce chemin composé laisse voir le contour de chaque disque
    // là où ils se recouvrent, d'où des arcs isolés "au hasard". Un
    // remplissage, lui, fusionne toujours proprement (règle du non-zéro) —
    // c'est le même principe que l'ombre portée juste au-dessus : silhouette
    // agrandie remplie en couleur de bordure, puis silhouette nominale
    // remplie par-dessus en couleur d'intérieur.
    cheminDisques(ctx, g.liste, toPx, scale, 2.5);
    ctx.fillStyle = `${g.couleur}bb`;
    ctx.fill();
    cheminDisques(ctx, g.liste, toPx, scale);
    ctx.fillStyle = `${g.couleur}4d`;
    ctx.fill();

    // 3) Texture propre au type — toujours en aplat/dégradé, jamais en hachures.
    if (g.type === 'foret') textureForet(ctx, g.liste, toPx, scale);
    else if (g.type === 'colline') textureColline(ctx, g.liste, toPx, scale);
    else if (g.type === 'obstacle') textureObstacle(ctx, g.liste, toPx, scale);

    // 4) Un seul libellé par décor, sur son élément le plus large.
    const principal = g.liste.reduce((a, b) => (b.rayon > a.rayon ? b : a), g.liste[0]);
    const c = toPx(principal);
    ctx.font = '11px sans-serif';
    halo(ctx, g.nom, c.x, c.y, 'center', TEXTE_MUET);
  }
}

// ------------------------------------------------------------------
// UNITÉS — un RECTANGLE dont la taille suit l'effectif (√ pour que 4× plus
// d'hommes fasse 2× plus large, sinon les gros groupes mangeraient la carte).
// Le rectangle est orienté : sa LONGUEUR est perpendiculaire au cap, comme une
// ligne de bataille qui fait front. Infanterie et artillerie ont des silhouettes
// franchement différentes (large et fine vs compacte, avec des fûts).
// ------------------------------------------------------------------

// La FORMATION se lit dans la SILHOUETTE (convention wargame) : à effectif égal
// l'empreinte garde EXACTEMENT la même SURFACE (front × profondeur = aire,
// quel que soit le ratio — voir tailleUnite), seul le rapport front/profondeur
// change. Les ratios restent VOLONTAIREMENT modérés (jamais au-delà de 2.6:1) :
// un rectangle trop allongé finit par se lire comme un trait fin plutôt que
// comme un bloc de même masse que les autres, même à surface rigoureusement
// égale — l'œil juge un rectangle compact « plus grand » qu'une lamelle de
// même aire. Les tirailleurs (rendus en paquets épars, pas en bloc plein, voir
// dessinerUnite) reçoivent EN PLUS un contour en pointillés qui trace leur
// empreinte réelle : sans lui, leur remplissage épars les ferait paraître
// nettement plus petits qu'un bloc plein de même effectif.
const RATIO_FORMATION = {
  ligne: 2.6,        // large et mince : le mur de mousquets
  colonne: 0.6,       // étroite et profonde : la colonne de marche
  carre: 1.0,        // compact, aussi large que profond
  tirailleurs: 1.8   // étalé mais éclaté (voir le rendu en paquets + contour)
};

function tailleUnite(n) {
  if (n.estFort) return { front: 34, profondeur: 26 };
  if (n.estArtillerie) {
    const front = Math.max(14, Math.min(46, 16 * Math.sqrt(Math.max(1, n.effectif) / 15)));
    return { front, profondeur: Math.max(10, front * 0.6) };
  }
  // Dimension de référence tirée de l'effectif (√ : 4× plus d'hommes = 2× plus
  // grand), puis répartie en front/profondeur selon la formation à SURFACE
  // constante — d'où le sqrt(aire × ratio) / sqrt(aire ÷ ratio).
  const base = Math.max(16, Math.min(78, 20 * Math.sqrt(Math.max(1, n.effectif) / 60)));
  const aire = base * base * 0.34;
  const ratio = RATIO_FORMATION[n.formation] || RATIO_FORMATION.ligne;
  // Planchers de LISIBILITÉ seulement (une silhouette ne doit jamais devenir un
  // trait invisible) : volontairement bas, pour ne pas déformer la surface d'une
  // unité d'effectif normal — sinon une colonne paraîtrait plus massive qu'une
  // ligne à effectif égal, ce qui tromperait sur le rapport de force.
  return {
    front: Math.max(8, Math.sqrt(aire * ratio)),
    profondeur: Math.max(5, Math.sqrt(aire / ratio))
  };
}

function dessinerUnite(ctx, n, x, y, couleur) {
  const { front, profondeur } = tailleUnite(n);
  const rad = (typeof n.cap === 'number' ? n.cap : 0) * Math.PI / 180;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rad);
  // Repère local : +x = direction du cap (profondeur), +y = latéral (front).

  // Ombre portée (sauf tirailleurs, dessinés en paquets séparés).
  if (!n.estFort && !n.estArtillerie && n.formation === 'tirailleurs') {
    // rien : l'ombre est portée paquet par paquet plus bas
  } else {
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(-profondeur / 2 + 2, -front / 2 + 2, profondeur, front);
  }

  if (n.estFort) {
    // Fort : bloc épais crénelé.
    ctx.fillStyle = couleur;
    ctx.fillRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.fillStyle = '#ffffff';
    for (let i = -1; i <= 1; i++) ctx.fillRect(profondeur / 2 - 3, i * (front / 3) - 3, 5, 6);
  } else if (n.estArtillerie) {
    // Artillerie : bloc compact, liseré foncé + fûts pointant vers l'avant.
    ctx.fillStyle = couleur;
    ctx.fillRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 3;
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = '#f0e2c0';
    ctx.lineWidth = 2.5;
    const nFuts = front > 26 ? 3 : 2;
    for (let i = 0; i < nFuts; i++) {
      const ly = -front / 2 + (front / (nFuts + 1)) * (i + 1);
      ctx.beginPath();
      ctx.moveTo(profondeur / 2 - 1, ly);
      ctx.lineTo(profondeur / 2 + 6, ly);
      ctx.stroke();
    }
  } else if (n.formation === 'tirailleurs') {
    // TIRAILLEURS : pas de bloc — une nuée de petits paquets espacés, ce qui
    // dit d'un coup d'œil « dispersés » (et pourquoi ils encaissent peu le tir).
    // Un remplissage épars occuperait moins d'encre qu'un bloc plein de même
    // effectif et paraîtrait donc plus PETIT à tort (même surface nominale,
    // moins de pixels peints) — un contour en pointillés trace l'empreinte
    // RÉELLE pour que la comparaison de taille reste honnête au premier coup
    // d'œil, même formation par formation.
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.setLineDash([]);

    const nPaquets = front > 40 ? 6 : front > 26 ? 5 : 4;
    const taille = Math.max(5, Math.min(9, front / 6));
    for (let i = 0; i < nPaquets; i++) {
      const ly = -front / 2 + (front / (nPaquets - 1 || 1)) * i;
      // Décalage avant/arrière alterné : une ligne d'escarmouche n'est pas droite.
      const lx = (i % 2 === 0 ? -1 : 1) * profondeur * 0.22;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(lx - taille / 2 + 1.5, ly - taille / 2 + 1.5, taille, taille);
      ctx.fillStyle = couleur;
      ctx.fillRect(lx - taille / 2, ly - taille / 2, taille, taille);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx - taille / 2, ly - taille / 2, taille, taille);
    }
  } else if (n.formation === 'carre') {
    // CARRÉ : bloc creux, les QUATRE faces marquées en blanc — il fait front de
    // tous les côtés (d'où l'annulation des bonus de charge et de flanc/dos).
    ctx.fillStyle = couleur;
    ctx.fillRect(-profondeur / 2, -front / 2, profondeur, front);
    const creux = Math.min(profondeur, front) * 0.34;
    ctx.fillStyle = FOND;
    ctx.fillRect(-creux / 2, -creux / 2, creux, creux);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
  } else if (n.formation === 'colonne') {
    // COLONNE : bloc étroit et profond, refendu en rangs successifs — on voit
    // l'empilement qui donne son choc à la charge.
    ctx.fillStyle = couleur;
    ctx.fillRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 1.5;
    for (let i = 1; i <= 2; i++) {
      const lx = -profondeur / 2 + (profondeur / 3) * i;
      ctx.beginPath();
      ctx.moveTo(lx, -front / 2);
      ctx.lineTo(lx, front / 2);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(profondeur / 2 - 2, -front / 2, 2, front);
  } else {
    // LIGNE (défaut) : longue et mince, liseré clair sur le rang de FRONT.
    ctx.fillStyle = couleur;
    ctx.fillRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-profondeur / 2, -front / 2, profondeur, front);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(profondeur / 2 - 2, -front / 2, 2, front);
  }

  ctx.restore();
}

// bataille : document BatailleTerrestre (camps[] + groupes[] + terrain[]).
// Renvoie null s'il n'y a aucun groupe à placer.
function genererCarteBataille(bataille) {
  const indexCamp = new Map(bataille.camps.map((c, i) => [c._id.toString(), i]));

  const noeuds = [];
  for (const g of bataille.groupes) {
    const eff = g.estFort ? g.effectifFort : g.composition.reduce((t, c) => t + c.effectif, 0);
    if (eff <= 0) continue;
    noeuds.push({
      id: g._id.toString(),
      nom: g.nom,
      effectif: eff,
      campIndex: indexCamp.get(g.campId.toString()) ?? 0,
      estFort: !!g.estFort,
      estArtillerie: g.type === 'artillerie',
      enDeroute: !!g.enDeroute,
      // Initiale de formation (infanterie) pour lire la posture d'un coup d'œil.
      formation: (!g.estFort && g.type === 'infanterie') ? g.formation : null,
      x: g.x, y: g.y, cap: g.cap
    });
  }
  if (noeuds.length === 0) return null;

  const terrain = bataille.terrain || [];
  const { toPx, scale } = calculerTransform(noeuds, terrain);

  const canvas = createCanvas(LARGEUR, HAUTEUR);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = FOND;
  ctx.fillRect(0, 0, LARGEUR, HAUTEUR);

  ctx.strokeStyle = GRILLE;
  ctx.lineWidth = 1;
  for (let x = 0; x <= LARGEUR; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, HAUTEUR); ctx.stroke(); }
  for (let y = 0; y <= HAUTEUR; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(LARGEUR, y); ctx.stroke(); }

  // TERRAIN / DÉCOR (sous les groupes) — fusionné par type et texturé.
  dessinerDecors(ctx, terrain, toPx, scale);

  const px = noeuds.map(n => toPx(n));

  // Liens de proximité entre groupes ENNEMIS à portée.
  for (let i = 0; i < noeuds.length; i++) {
    for (let j = i + 1; j < noeuds.length; j++) {
      if (noeuds[i].campIndex === noeuds[j].campIndex) continue;
      const d = distance(noeuds[i], noeuds[j]);
      if (d > DISTANCE_MAX_LIGNE) continue;
      ctx.strokeStyle = LIGNE_PROXIMITE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px[i].x, px[i].y);
      ctx.lineTo(px[j].x, px[j].y);
      ctx.stroke();
      ctx.font = '10px sans-serif';
      halo(ctx, `${Math.round(d)}`, (px[i].x + px[j].x) / 2, (px[i].y + px[j].y) / 2 - 3, 'center', TEXTE_MUET);
    }
  }

  // UNITÉS : rectangle orienté dont la taille suit l'effectif (voir
  // dessinerUnite) — infanterie en ligne mince et large, artillerie compacte à
  // fûts, Fort en bloc crénelé.
  const INITIALE_FORMATION = { ligne: 'L', colonne: 'C', carre: '□', tirailleurs: 'T' };
  ctx.font = 'bold 12px sans-serif';
  noeuds.forEach((n, i) => {
    // Un groupe en déroute est pâli (il ne combat plus, il fuit).
    ctx.globalAlpha = n.enDeroute ? 0.45 : 1;
    const couleur = COULEURS_CAMPS[n.campIndex % COULEURS_CAMPS.length];
    const { x, y } = px[i];

    dessinerUnite(ctx, n, x, y, couleur);
    if (!n.estFort && typeof n.cap === 'number') dessinerFlecheProue(ctx, x, y, n.cap);

    const prefixe = n.enDeroute ? '🏳️ ' : n.estFort ? '🏰 ' : n.estArtillerie ? '🎯 ' : '';
    const suffixe = n.formation ? ` [${INITIALE_FORMATION[n.formation]}]` : '';
    // Libellé à l'OPPOSÉ du cap (comme la carte navale) : le nom ne se pose pas
    // sur la flèche de proue, ce qui le rend lisible. Écarté selon la taille de
    // l'unité, pour ne pas se poser dessus.
    const { front, profondeur } = tailleUnite(n);
    const capNum = typeof n.cap === 'number' ? n.cap : 0;
    const rad = (capNum + 180) * Math.PI / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const distLabel = Math.max(profondeur, front) / 2 + 8;
    halo(ctx, `${prefixe}${n.nom} (${n.effectif})${suffixe}`, x + dx * distLabel, y + dy * distLabel + 4, dx >= 0 ? 'left' : 'right');
    ctx.globalAlpha = 1;
  });

  // Légende par camp présent.
  ctx.textAlign = 'left';
  const camps = [...new Map(noeuds.map(n => [n.campIndex, bataille.camps[n.campIndex]?.nom || 'Camp'])).entries()].sort((a, b) => a[0] - b[0]);
  camps.forEach(([ci, nom], k) => {
    const y = 20 + k * 18;
    ctx.beginPath();
    ctx.arc(20, y, 6, 0, Math.PI * 2);
    ctx.fillStyle = COULEURS_CAMPS[ci % COULEURS_CAMPS.length];
    ctx.fill();
    ctx.fillStyle = TEXTE_PRIMAIRE;
    ctx.font = '12px sans-serif';
    ctx.fillText(nom, 32, y + 4);
  });

  // Légende des SILHOUETTES de formation, en pied de carte : sans elle, les
  // formes ne se décodent pas au premier coup d'œil.
  if (noeuds.some(n => n.formation)) dessinerLegendeFormations(ctx);

  return canvas.toBuffer('image/png');
}

// Mini-vignettes des 4 silhouettes d'infanterie (dessinées cap vers le haut),
// avec leur nom — la même géométrie que dessinerUnite, en réduction.
function dessinerLegendeFormations(ctx) {
  const entrees = [
    { cle: 'ligne', nom: 'Ligne' },
    { cle: 'colonne', nom: 'Colonne' },
    { cle: 'carre', nom: 'Carré' },
    { cle: 'tirailleurs', nom: 'Tirailleurs' }
  ];
  const y = HAUTEUR - 16;
  let x = 16;

  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  for (const e of entrees) {
    const faux = { effectif: 60, formation: e.cle, cap: 270 }; // cap 270 = vers le haut
    const { front, profondeur } = tailleUnite(faux);
    const ech = 0.42; // vignettes réduites
    const f = front * ech;
    const p = profondeur * ech;

    ctx.save();
    ctx.translate(x + 9, y);
    if (e.cle === 'tirailleurs') {
      const t = Math.max(3, f / 7);
      for (let i = 0; i < 4; i++) {
        const lx = -f / 2 + (f / 3) * i;
        const ly = (i % 2 === 0 ? -1 : 1) * p * 0.22;
        ctx.fillStyle = TEXTE_MUET;
        ctx.fillRect(lx - t / 2, ly - t / 2, t, t);
      }
    } else {
      ctx.fillStyle = TEXTE_MUET;
      ctx.fillRect(-f / 2, -p / 2, f, p);
      if (e.cle === 'carre') {
        const creux = Math.min(f, p) * 0.34;
        ctx.fillStyle = FOND;
        ctx.fillRect(-creux / 2, -creux / 2, creux, creux);
      }
      if (e.cle === 'colonne') {
        ctx.strokeStyle = FOND;
        ctx.lineWidth = 1;
        for (let i = 1; i <= 2; i++) {
          const ly = -p / 2 + (p / 3) * i;
          ctx.beginPath();
          ctx.moveTo(-f / 2, ly);
          ctx.lineTo(f / 2, ly);
          ctx.stroke();
        }
      }
    }
    ctx.restore();

    ctx.fillStyle = TEXTE_MUET;
    ctx.fillText(e.nom, x + 22, y + 4);
    x += 22 + ctx.measureText(e.nom).width + 16;
  }
}

module.exports = { genererCarteBataille };
