// utils/navires.js
// Fonctions pures de calcul des stats dérivées d'un navire (rien n'est mis en
// cache en base : tonnage, vitesse, cale, puissance de feu se recalculent à la
// volée à chaque appel, même principe que les stats de colonie).
//
// Exceptions : verifierEtTerminerConstruction/verifierEtTerminerReparation
// mutent et sauvegardent le navire quand une échéance de tour est atteinte —
// même logique de "rattrapage paresseux" que rattraperProduction dans
// utils/colonies.js, regroupée ici car elle concerne le cycle de vie du navire.

const gameData = require('../config/gameData');

// Trouve le palier d'état (coque ou mâts) correspondant au pourcentage de PV
// restants, et renvoie sa clé en plus de ses champs (label, malus...).
function trouverEtat(table, pourcentage, pvActuel) {
  const entrees = Object.entries(table).sort((a, b) => b[1].min - a[1].min);
  if (pvActuel <= 0) {
    const [cle, val] = entrees[entrees.length - 1];
    return { cle, ...val };
  }
  // Le dernier palier (min: 0) est réservé au cas pvActuel <= 0 ci-dessus. Sur
  // un gros navire, 1 PV restant peut représenter <1% des PV max — sans cette
  // exclusion, le find() ci-dessous retombait quand même sur ce palier "min:0"
  // (0.x% >= 0) et affichait "Coulé" pour un navire qui a encore 1 PV.
  const paliersVivants = entrees.slice(0, -1);
  const trouve = paliersVivants.find(([, val]) => pourcentage >= val.min) || paliersVivants[paliersVivants.length - 1];
  return { cle: trouve[0], ...trouve[1] };
}

function trouverZone(distance) {
  return Object.entries(gameData.ZONES_COMBAT_NAVAL).find(
    ([, def]) => distance >= def.min && distance <= def.max
  );
}

// ------------------------------------------------------------------
// MOUVEMENT (bataille navale à positions réelles)
// ------------------------------------------------------------------
// Distance parcourue par nœud de vitesse pendant une phase de mouvement (en
// encablures), à pleine voile. Deux navires qui foncent l'un sur l'autre se
// rapprochent donc de (vA+vB)×0.5 par round, comme dans l'ancienne table
// pair-à-pair — le calibrage de DISTANCE_INITIALE tient toujours.
const PAS_DEPLACEMENT_PAR_NOEUD = 0.5;

// Résolution SIMULTANÉE des déplacements. Un navire avance TOUJOURS le long de
// sa proue : la seule direction possible est son cap, l'allure ne décide que de
// la distance parcourue (voir gameData.ALLURES). Il n'y a donc plus de « navire
// de référence » ici — pour aller vers A, on met le cap sur A.
//
// L'appelant passe le cap d'APRÈS virage (voir resoudrePhaseMouvement) : dans
// un round, on abat sur sa nouvelle route puis on y court. Sans ça, « cap sur A,
// pleine voile » ferait filer le navire un round entier sur son ancien cap, ce
// qui rend l'ordre incompréhensible à jouer.
//
// positions : Map navireId(string) -> {x, y} (début de round, non muté)
// caps      : Map navireId(string) -> cap en degrés APRÈS virage
// pas       : Map navireId(string) -> encablures à parcourir ce round (>= 0)
// Renvoie une nouvelle Map navireId -> {x, y}.
//
// Rien n'empêche deux navires de finir au même point (ou de se traverser) : à
// distance 0 ils sont en zone "Contact" (gameData.ZONES_COMBAT_NAVAL) et se
// voient mutuellement dans l'angle mort (classerCoteCible renvoie 'angle_mort'
// sur une cible confondue) — les deux cas sont gérés, aucune collision à simuler.
function calculerNouvellesPositions(positions, caps, pas) {
  const nouvelles = new Map();
  for (const [id, pos] of positions) {
    const distance = pas.get(id) || 0;
    if (distance <= 0) {
      nouvelles.set(id, { x: pos.x, y: pos.y });
      continue;
    }
    const rad = normaliserAngle(caps.get(id) || 0) * Math.PI / 180;
    nouvelles.set(id, { x: pos.x + Math.cos(rad) * distance, y: pos.y + Math.sin(rad) * distance });
  }
  return nouvelles;
}

// ------------------------------------------------------------------
// CAP (orientation de la proue) & BORDÉES
// ------------------------------------------------------------------
// Toute cette géométrie travaille dans le MÊME repère que positionsNavires
// (x, y en encablures ; l'axe y descend, comme sur la carte). Le cap est un
// angle en degrés : la proue pointe le long du vecteur unitaire
// (cos cap, sin cap). L'orientation des angles (sens horaire à l'écran, y vers
// le bas) est choisie une fois pour toutes ici et vérifiée par tests — tout le
// reste (bâbord/tribord, angle mort, flèche de la carte) en découle.

function normaliserAngle(deg) {
  return ((deg % 360) + 360) % 360;
}

// Plus petit écart signé pour aller de a vers b, dans (-180, 180].
function diffAngleSignee(a, b) {
  return ((b - a + 540) % 360) - 180;
}

// Azimut (degrés [0,360)) du segment from -> to. Renvoie null si les deux
// points sont confondus (direction indéfinie).
function bearingDegres(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return null;
  return normaliserAngle(Math.atan2(dy, dx) * 180 / Math.PI);
}

// Fait pivoter capActuel vers capVise, sans dépasser maxDeg de rotation ce round.
function tournerVers(capActuel, capVise, maxDeg) {
  const delta = diffAngleSignee(capActuel, capVise);
  const applique = Math.max(-maxDeg, Math.min(maxDeg, delta));
  return normaliserAngle(capActuel + applique);
}

// Taux de rotation effectif d'un navire (degrés/round) = taux de l'archétype +
// modificateur du gréement, borné par TAUX_ROTATION_MIN. Un Fort ne pivote
// jamais (voir Navire.estFort).
function tauxRotationEffectif(navire) {
  if (navire.estFort) return 0;
  const base = gameData.ARCHETYPES_NAVIRES[navire.archetype].tauxRotation;
  const mod = gameData.MATERIAUX_NAVIRES.greements[navire.greement]?.modRotation || 0;
  return Math.max(gameData.TAUX_ROTATION_MIN, base + mod);
}

// Nouveau cap d'un navire selon son choix d'orientation ce round.
// capChoix : { type:'garder' }
//          | { type:'vers'|'oppose'|'flanc', navireCible }
//          | { type:'absolu', degres }
// positionMoi : {x,y} ; positions : Map navireId(string) -> {x,y}
// tauxMax : degrés de virage autorisés ce round (voir tauxRotationEffectif).
function calculerNouveauCap(capActuel, capChoix, positionMoi, positions, tauxMax) {
  const cap = normaliserAngle(capActuel || 0);
  if (!capChoix || capChoix.type === 'garder' || tauxMax <= 0) return cap;

  // 'absolu' : un cap de boussole, sans référence à personne. Indispensable dès
  // qu'aucun autre navire ne donne l'orientation voulue — et c'est le seul choix
  // qui reste quand on est seul sur le plan.
  if (capChoix.type === 'absolu') {
    return tournerVers(cap, normaliserAngle(capChoix.degres || 0), tauxMax);
  }

  const ref = capChoix.navireCible ? positions.get(capChoix.navireCible.toString()) : null;
  if (!ref) return cap;

  const versRef = bearingDegres(positionMoi, ref);
  if (versRef === null) return cap; // navire sur la référence : cap inchangé

  let capVise;
  if (capChoix.type === 'oppose') {
    capVise = normaliserAngle(versRef + 180); // proue détournée de la référence
  } else if (capChoix.type === 'flanc') {
    // 'flanc' : mettre la référence par le TRAVERS, donc perpendiculaire à elle —
    // la seule façon de lui présenter une bordée. 'vers' et 'oppose' la mettent
    // tous deux dans un angle mort (droit devant / droit derrière), donc sans ce
    // choix un navire qui fonce droit sur vous était strictement incanonnable.
    // Deux perpendiculaires possibles : on prend celle qui coûte le moins de
    // virage — les deux bords portent la même bordée, autant y arriver vite.
    const babord = normaliserAngle(versRef + 90);
    const tribord = normaliserAngle(versRef - 90);
    capVise = Math.abs(diffAngleSignee(cap, babord)) <= Math.abs(diffAngleSignee(cap, tribord)) ? babord : tribord;
  } else {
    capVise = versRef; // 'vers' : la proue pointe sur la référence
  }

  return tournerVers(cap, capVise, tauxMax);
}

// Classe une cible par rapport au cap du tireur : 'babord' (bord gauche),
// 'tribord' (bord droit) ou 'angle_mort' (cône proue/poupe, aucune bordée ne
// porte — voir gameData.ARC_MORT_TIR_DEG). Repère y-bas : la proue pointant
// (cos,sin) du cap, un produit vectoriel négatif place la cible à bâbord.
function classerCoteCible(cap, positionMoi, positionCible) {
  const bearing = bearingDegres(positionMoi, positionCible);
  if (bearing === null) return 'angle_mort'; // cible confondue : rien à viser

  const rad = normaliserAngle(cap) * Math.PI / 180;
  const bx = Math.cos(rad);
  const by = Math.sin(rad);
  const brad = bearing * Math.PI / 180;
  const ux = Math.cos(brad);
  const uy = Math.sin(brad);

  const along = bx * ux + by * uy;             // proue(+1) … travers(0) … poupe(-1)
  const seuilMort = Math.cos(gameData.ARC_MORT_TIR_DEG * Math.PI / 180);
  if (Math.abs(along) > seuilMort) return 'angle_mort';

  const cross = bx * uy - by * ux;
  return cross < 0 ? 'babord' : 'tribord';
}

function getEtatCoque(navire) {
  const pourcentage = (navire.pvCoqueActuel / navire.pvCoqueMax) * 100;
  return trouverEtat(gameData.ETATS_COQUE_NAVIRE, pourcentage, navire.pvCoqueActuel);
}

function getEtatMats(navire) {
  const pourcentage = (navire.pvMatsActuel / navire.pvMatsMax) * 100;
  return trouverEtat(gameData.ETATS_MATS_NAVIRE, pourcentage, navire.pvMatsActuel);
}

// Un navire coulé (coque à 0 PV) est perdu définitivement (voir
// handleReparerButton) : à utiliser partout où une action "classique" (commerce,
// armement, recrutement...) doit être bloquée pour ne pas laisser un capitaine
// continuer à exploiter un navire qui n'existe plus en jeu.
function estCoule(navire) {
  return getEtatCoque(navire).cle === 'coule';
}

// tonnage_base_effectif = tonnage_coque_archétype × (1 + mod_coque%) × (1 + mod_gréement%)
function calculerTonnageBaseEffectif(navire) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const coque = gameData.MATERIAUX_NAVIRES.coques[navire.coque];
  const greement = gameData.MATERIAUX_NAVIRES.greements[navire.greement];
  return archetype.tonnageCoque * (1 + coque.modTonnage) * (1 + greement.modTonnage);
}

// Poids total de la cargaison (bois + pierre + ressources secondaires), à raison
// de 1t par unité — même convention que la cargaison d'une colonie.
function calculerCargaisonTotale(navire) {
  const secondaires = Array.from(navire.cargaison.ressources.values()).reduce((total, qte) => total + qte, 0);
  return navire.cargaison.bois + navire.cargaison.pierre + secondaires;
}

// Nombre de canons d'un calibre arrimés en cale (démontés) — tolère un document
// antérieur à l'introduction de canonsEnCale (champ absent = 0).
function getCanonsEnCale(navire, calibre) {
  return (navire.canonsEnCale && navire.canonsEnCale[calibre]) || 0;
}

const CALIBRES = ['quatre', 'douze', 'vingtQuatre'];

// tonnage_charge_réelle = Σ(poids canons montés ET en cale) + poids éperon
//                         + cargaison + équipage×0.1t
// Un canon démonté pèse exactement le même poids qu'un canon en batterie : le
// mettre en cale ne le rend pas plus léger, seulement inutile au combat.
function calculerTonnageChargeReelle(navire) {
  const poidsCanons = CALIBRES.reduce(
    (total, calibre) => total + gameData.POIDS_CANONS[calibre].poids
      * ((navire.canons[calibre] || 0) + getCanonsEnCale(navire, calibre)),
    0
  );
  const poidsEperon = gameData.MATERIAUX_NAVIRES.eperons[navire.eperon].poids;
  return poidsCanons + poidsEperon + calculerCargaisonTotale(navire) + navire.equipageActuel * 0.1;
}

// cale_max = tonnage_coque_archétype (brut, non modifié par la coque) × ratio de
// l'archétype (dégressif par taille — petites coques proportionnellement plus
// généreuses en fret ; voir ARCHETYPES_NAVIRES.ratioCale, repli sur le ratio
// global par défaut si l'archétype n'en définit pas) × (1 + mod_gréement).
//
// Le gréement est le SEUL matériau à jouer sur la cale : c'est la contrepartie
// concrète de son bonus/malus de vitesse (voir MATERIAUX_NAVIRES.greements —
// le Latin va plus vite mais charge moins, le Mixte l'inverse). Un Fort n'a pas
// de gréement au sens propre, mais son pseudo-archétype en déclare un comme tous
// les autres, donc rien à traiter à part ici.
function calculerCaleMax(navire) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const ratio = archetype.ratioCale !== undefined ? archetype.ratioCale : gameData.RATIO_CALE_SUR_TONNAGE;
  const modCale = gameData.MATERIAUX_NAVIRES.greements[navire.greement].modCale;
  // Arrondi : une capacité de cale est entière, et ça évite les artefacts de
  // virgule flottante (ex. 220 × 0.55 = 121.000…1) affichés bruts dans /navire.
  return Math.round(archetype.tonnageCoque * ratio * (1 + modCale));
}

// Cale occupée par l'artillerie — montée OU arrimée : un canon prend la même
// place dans les deux cas (voir models/Navire.js#canonsEnCale).
function calculerCaleOccupee(navire) {
  return CALIBRES.reduce(
    (total, calibre) => total + gameData.POIDS_CANONS[calibre].cale
      * ((navire.canons[calibre] || 0) + getCanonsEnCale(navire, calibre)),
    0
  );
}

// Répartit des canons REÇUS (pillage, échange d'abordage, don MJ...) entre la
// batterie et la cale : on monte ce que le plafond de l'archétype (canonsMax)
// autorise encore, le reste est arrimé en cale — du fret, pas de l'artillerie.
// Sans ça, un Sloop pillant un Galion repartait avec 56 canons en batterie,
// bien au-delà des 14 que sa coque supporte.
//
// Ne sauvegarde pas (l'appelant a d'autres documents à écrire dans le même
// geste). Renvoie { montes, enCale } pour pouvoir l'annoncer au joueur. Un
// navire PNJ (voir models/Navire.js#estPNJ) n'a pas de plafond : tout est monté.
function repartirCanonsRecus(navire, calibre, quantite) {
  if (navire.estPNJ) {
    navire.canons[calibre] = (navire.canons[calibre] || 0) + quantite;
    return { montes: quantite, enCale: 0 };
  }

  const canonsMax = gameData.ARCHETYPES_NAVIRES[navire.archetype].canonsMax;
  const totalMontes = CALIBRES.reduce((t, c) => t + (navire.canons[c] || 0), 0);
  const montes = Math.max(0, Math.min(quantite, canonsMax - totalMontes));
  const enCale = quantite - montes;

  if (montes > 0) navire.canons[calibre] = (navire.canons[calibre] || 0) + montes;
  if (enCale > 0) navire.canonsEnCale[calibre] = getCanonsEnCale(navire, calibre) + enCale;

  return { montes, enCale };
}

// Cale disponible pour la cargaison une fois la place des canons déduite.
// Si calculerCargaisonTotale(navire) dépasse cette valeur, c'est un dépassement
// de cale — un avertissement RP, pas un blocage (voir gameData.js).
function calculerCaleDisponible(navire) {
  return calculerCaleMax(navire) - calculerCaleOccupee(navire);
}

// Quantité en cale d'une ressource précise (bois/pierre stockés à part,
// ressources secondaires dans la Map dédiée) — partagé par /marche (achat/
// vente) et le pillage d'abordage (voir commands/marche.js, commands/
// bataillenavale.js).
function getQuantiteCargaison(navire, cle) {
  if (cle === 'bois' || cle === 'pierre') return navire.cargaison[cle];
  return navire.cargaison.ressources.get(cle) || 0;
}

// Ajoute (delta positif) ou retire (delta négatif) une quantité de ressource
// en cale. Ne sauvegarde pas elle-même (l'appelant s'en charge, souvent avec
// un 2e navire à sauvegarder dans le même appel — voir usages).
function modifierCargaison(navire, cle, delta) {
  if (cle === 'bois' || cle === 'pierre') {
    navire.cargaison[cle] += delta;
  } else {
    navire.cargaison.ressources.set(cle, (navire.cargaison.ressources.get(cle) || 0) + delta);
  }
}

// Marge de cale ENCORE disponible avant d'atteindre le plafond dur (voir
// gameData.SURCHARGE_MAX_CALE) : contrairement à calculerCaleDisponible (qui
// ne sert qu'à l'affichage — dépassement = avertissement RP, jamais bloquant
// en soi), cette marge est utilisée pour BLOQUER tout ajout de cargaison
// au-delà de cale_max × (1 + surcharge) — canons ET cargaison confondus,
// puisque les deux se disputent la même cale. Appelée par tous les chemins qui
// ajoutent de la cargaison à un navire : pillage/échange d'abordage, achat au
// marché, échange navire<->navire ou navire<->colonie, ajustement MJ (voir la
// liste complète dans le commentaire de gameData.SURCHARGE_MAX_CALE). Jamais
// négatif (Math.max 0) : un navire déjà au-delà du plafond (butin antérieur,
// canons lourds...) ne peut simplement plus rien embarquer tant qu'il n'est
// pas allégé.
function calculerBudgetCaleRestant(navire) {
  const plafond = calculerCaleMax(navire) * (1 + gameData.SURCHARGE_MAX_CALE);
  const utilise = calculerCaleOccupee(navire) + calculerCargaisonTotale(navire);
  return Math.max(0, plafond - utilise);
}

// Sous-effectif : trop peu de bras pour manœuvrer OU se battre. Utilisé pour
// paralyser la vitesse (calculerVitesseFinale) et, côté bataillenavale.js,
// pour forcer d'office "maintient"/"défensive" sans jamais demander de choix
// au capitaine — seule la réaction "tenter de rompre" (si CE navire est la
// cible d'un abordage) reste possible, elle ne passe pas par ces choix-là.
function estSousEffectif(navire) {
  return navire.equipageActuel < gameData.ARCHETYPES_NAVIRES[navire.archetype].manoeuvreMin;
}

// vitesse_finale = max(1, vitesse_base + mod_gréement - malus_surcharge - malus_coque - malus_mâts)
//
// mod_gréement (gameData.MATERIAUX_NAVIRES.greements.modVitesse) est le seul
// terme POSITIF de la formule : c'est ce qui donne aux voiles un effet concret
// (le Latin gagne des nœuds, le Mixte en perd contre plus de tonnage de base —
// qui joue, lui, sur le malus de surcharge ci-dessous). Un Fort n'a pas de
// gréement : il sort avant, à vitesse 0.
function calculerVitesseFinale(navire) {
  if (navire.estFort) return 0; // Fort : structurellement immobile, quel que soit son équipage fictif

  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  if (estSousEffectif(navire)) return 0; // pas assez de bras pour manœuvrer : paralysé

  const modVitesseGreement = gameData.MATERIAUX_NAVIRES.greements[navire.greement].modVitesse;

  const tonnageBase = calculerTonnageBaseEffectif(navire);
  const tonnageCharge = calculerTonnageChargeReelle(navire);

  const surchargePourcent = Math.max(0, ((tonnageCharge - tonnageBase) / tonnageBase) * 100);
  const malusSurcharge = Math.floor(surchargePourcent / 10) * 0.5;

  const etatCoque = getEtatCoque(navire);
  const etatMats = getEtatMats(navire);
  if (etatMats.malusVitesse === Infinity) return 0; // mâts détruits : immobilisé

  return Math.max(1, archetype.vitesseBase + modVitesseGreement - malusSurcharge - etatCoque.malusVitesse - etatMats.malusVitesse);
}

// Répartit l'équipage disponible sur les canons (priorité 24 livres > 12 livres >
// 4 livres), puis applique le malus de puissance de feu de l'état de coque. Un
// canon sans assez de servants disponibles n'est pas servi ce tour (pas de tir
// partiel). Renvoie le nombre de canons réellement servables par calibre.
function calculerPuissanceFeuEffective(navire) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const etatCoque = getEtatCoque(navire);

  if (!etatCoque.peutCombattre) {
    return { quatre: 0, douze: 0, vingtQuatre: 0, hommesRestants: 0 };
  }

  // Un Fort ne subit JAMAIS de malus de servants, quelle que soit sa garnison
  // restante — sa batterie est toujours pleinement armée (voir Navire.estFort).
  // Explicite plutôt qu'implicite : reposer sur un equipageActuel artificiellement
  // énorme pour obtenir cet effet serait fragile (voir Navire.garnisonMax pour
  // la vraie garnison, désormais finie et dépeuplée par les pertes).
  let hommesDisponibles = navire.estFort
    ? Infinity
    : Math.max(0, navire.equipageActuel - archetype.manoeuvreMin);
  const servis = {};

  for (const calibre of ['vingtQuatre', 'douze', 'quatre']) {
    const canonsPossedes = navire.canons[calibre] || 0;
    const servantsParCanon = gameData.POIDS_CANONS[calibre].servants;
    const canonsServables = Math.min(canonsPossedes, Math.floor(hommesDisponibles / servantsParCanon));
    servis[calibre] = canonsServables;
    hommesDisponibles -= canonsServables * servantsParCanon;
  }

  if (etatCoque.malusPuissanceFeuPourcent > 0) {
    for (const calibre of Object.keys(servis)) {
      servis[calibre] = Math.floor(servis[calibre] * (1 - etatCoque.malusPuissanceFeuPourcent / 100));
    }
  }

  return { ...servis, hommesRestants: navire.estFort ? 0 : hommesDisponibles };
}

// Pertes d'équipage causées par un coup de canon/éperonnage, proportionnelles
// aux dégâts infligés relativement au plafond de PV (coque ou mâts) DU NAVIRE
// (pas de l'archétype brut : reflète coque/dégâts déjà subis) et à l'effectif
// max — celui de l'archétype pour un navire normal, celui de la GARNISON
// RÉELLE pour un Fort (voir Navire.garnisonMax et gameData.PERTES_EQUIPAGE_PAR_DEGATS_*_POURCENT).
//
// ⚠️ gameData.ARCHETYPES_NAVIRES.fort.equipageMax vaut 9999 — une sentinelle
// fictive qui ne sert qu'à calculerPuissanceFeuEffective (ci-dessus), jamais à
// un calcul de pertes : l'utiliser ici faisait perdre la garnison ENTIÈRE d'un
// Fort dès un coup de canon un peu sérieux (le calcul étant fait sur une base
// 5 à 100 fois plus grande que sa vraie garnison), quel que soit le tour où le
// coup était porté.
function calculerPertesEquipage(navire, cible, degats) {
  const equipageMax = navire.estFort ? navire.garnisonMax : gameData.ARCHETYPES_NAVIRES[navire.archetype].equipageMax;
  const pvMax = cible === 'coque' ? navire.pvCoqueMax : navire.pvMatsMax;
  const facteur = cible === 'coque'
    ? gameData.PERTES_EQUIPAGE_PAR_DEGATS_COQUE_POURCENT
    : gameData.PERTES_EQUIPAGE_PAR_DEGATS_MATS_POURCENT;

  if (pvMax <= 0 || !equipageMax) return 0;
  return Math.round((degats / pvMax) * equipageMax * facteur);
}

// Coût Or de construction, modifié par le coût de la coque et du gréement
// (multiplicatif, comme pour le tonnage). "greement" est optionnel : omis, seul
// le modificateur de coque s'applique (utile pour un aperçu avant que le
// gréement soit choisi). Le Bois n'est affecté ni par la coque ni le gréement
// (le design ne le mentionne pas).
function calculerCoutConstruction(archetype, coque, greement) {
  const acquisition = gameData.ACQUISITION_NAVIRES[archetype];
  const modCoutCoque = gameData.MATERIAUX_NAVIRES.coques[coque].modCout;
  const modCoutGreement = greement ? gameData.MATERIAUX_NAVIRES.greements[greement].modCout : 0;
  return {
    or: Math.round(acquisition.constructionOr * (1 + modCoutCoque) * (1 + modCoutGreement)),
    bois: acquisition.constructionBois
  };
}

// Termine une construction arrivée à échéance (mute + sauvegarde si dû).
async function verifierEtTerminerConstruction(navire, tourActuel) {
  if (navire.enConstruction && navire.tourFinConstruction !== null && tourActuel >= navire.tourFinConstruction) {
    navire.enConstruction = false;
    navire.tourFinConstruction = null;
    await navire.save();
  }
}

// Termine une réparation "à vos frais" (pas de colonie, Or personnel) arrivée à
// échéance : restaure entièrement PV coque et PV mâts d'un coup (pas de chantier,
// donc pas de rythme progressif — voir rattraperReparationColonie pour l'autre cas).
async function verifierEtTerminerReparation(navire, tourActuel) {
  if (navire.statutReparation === 'en_cours' && navire.tourFinReparation !== null && tourActuel >= navire.tourFinReparation) {
    navire.statutReparation = null;
    navire.tourFinReparation = null;
    navire.pvCoqueActuel = navire.pvCoqueMax;
    navire.pvMatsActuel = navire.pvMatsMax;
    await navire.save();
  }
}

// Rattrape une réparation au chantier d'une colonie : restaure pvParTour PV de
// coque ET de mâts par tour écoulé depuis le dernier rattrapage (calcul direct,
// pas de plafond intermédiaire à respecter contrairement au Bois/Pierre d'une
// colonie), jusqu'à ce que les deux jauges soient au maximum. Ne sauvegarde pas
// elle-même (voir commands/navire.js#resoudreEcheances).
function rattraperReparationColonie(navire, tourActuel, pvParTour) {
  if (navire.statutReparation !== 'en_cours' || navire.dernierTourReparation === null) return;

  const toursEcoules = tourActuel - navire.dernierTourReparation;
  if (toursEcoules <= 0) return;

  const pvGagnes = toursEcoules * pvParTour;
  navire.pvCoqueActuel = Math.min(navire.pvCoqueMax, navire.pvCoqueActuel + pvGagnes);
  navire.pvMatsActuel = Math.min(navire.pvMatsMax, navire.pvMatsActuel + pvGagnes);

  if (navire.pvCoqueActuel >= navire.pvCoqueMax && navire.pvMatsActuel >= navire.pvMatsMax) {
    navire.statutReparation = null;
    navire.dernierTourReparation = null;
    // colonieId ne représente QUE la colonie de la réparation en cours (voir
    // models/Navire.js) : plus de réparation en cours, plus de colonie associée.
    navire.colonieId = null;
  } else {
    navire.dernierTourReparation = tourActuel;
  }
}

module.exports = {
  CALIBRES,
  trouverZone,
  PAS_DEPLACEMENT_PAR_NOEUD,
  calculerNouvellesPositions,
  normaliserAngle,
  diffAngleSignee,
  bearingDegres,
  tournerVers,
  tauxRotationEffectif,
  calculerNouveauCap,
  classerCoteCible,
  getEtatCoque,
  getEtatMats,
  estCoule,
  calculerTonnageBaseEffectif,
  calculerCargaisonTotale,
  calculerTonnageChargeReelle,
  calculerCaleMax,
  calculerCaleOccupee,
  calculerCaleDisponible,
  getCanonsEnCale,
  repartirCanonsRecus,
  getQuantiteCargaison,
  modifierCargaison,
  calculerBudgetCaleRestant,
  estSousEffectif,
  calculerVitesseFinale,
  calculerPuissanceFeuEffective,
  calculerPertesEquipage,
  calculerCoutConstruction,
  verifierEtTerminerConstruction,
  verifierEtTerminerReparation,
  rattraperReparationColonie
};
