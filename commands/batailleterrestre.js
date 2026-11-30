// commands/batailleterrestre.js
// Bataille TERRESTRE tactique à N camps — moteur à deux phases simultanées
// (MOUVEMENT puis ACTION) calqué sur commands/bataillenavale.js, mais l'unité
// qui manœuvre est un GROUPE d'hommes débarqués, pas un navire.
//
// Boucle d'un round :
//   1. PHASE MOUVEMENT — chaque groupe PIVOTE, AVANCE, CHARGE ou reste immobile
//      (positions x,y + cap réels, géométrie de utils/navires.js). Une charge
//      pose un drapeau qui bonifie la mêlée du même round.
//   2. PHASE ACTION — chaque groupe TIRE (à distance, dans son arc frontal, si
//      la ligne de vue n'est pas coupée par du terrain), se bat au CORPS-À-CORPS
//      (au contact ; bonifié par une charge et par une attaque de flanc/dos),
//      ou se met en DÉFENSIVE (n'attaque pas, encaisse moins).
//
// Principe fondateur inchangé : une armée = l'équipage DÉBARQUÉ de navires
// alliés. Un capitaine découpe librement ses hommes en groupes (pool libre) et
// peut les scinder/fusionner. Les pertes sont débitées aux navires-source à la
// conclusion (voir models/BatailleTerrestre.js#debarquements / #composition).
//
// Terrain : un MJ pose des éléments (forêt, colline, obstacle, rivière) aux
// effets mécaniques réels. Influence MJ : le RP qui entre dans les chiffres,
// inchangé. Siège : la garnison d'un Fort est un groupe estFort immobile ; sa
// chute rend la colonie vacante.
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder
} = require('discord.js');
const mongoose = require('mongoose');
const Navire = require('../models/Navire');
const Colonie = require('../models/Colonie');
const BatailleTerrestre = require('../models/BatailleTerrestre');
const gameData = require('../config/gameData');
const { verifierEtAvancerTour } = require('../utils/etatJeu');
const { jeterPertes } = require('../utils/combatEffectifs');
const navires = require('../utils/navires');
const { genererCarteBataille } = require('../utils/carteBatailleTerrestre');
const deploiement = require('../utils/deploiement');
const { estMJ } = require('../utils/permissions');
const { getPersonnageActif, filtreNaviresDe } = require('../utils/personnages');
const { lireEntier } = require('../utils/saisie');

const DUREE_EXPIRATION_ATTENTE_MS = 10 * 60 * 1000;
const MAX_CAMPS = 4;
const MAX_GROUPES = 16;         // au-delà, les menus Discord (25 options) et la lisibilité de la carte souffrent
const MAX_LONGUEUR_NOM_CAMP = 40;

// Mise en place des positions initiales (encablures) : camps en polygone
// régulier autour du point de rencontre, groupes d'un camp étalés côte à côte,
// face au centre.
const DISTANCE_INITIALE = 18;
const ESPACEMENT_GROUPES = 4;

// Zone de déploiement du camp DÉFENSEUR d'un siège (garnison, voir estSiege) :
// ses troupes (le Fort — voir handleOuvrirSiegeModalSubmit) ne débarquent pas
// par bateau, elles sont DÉJÀ dans la colonie, et son gouverneur peut les
// répartir sur TOUTE la carte — de l'avant-poste au ras des murs jusqu'à la
// réserve en fond de carte — plutôt que dans la petite zone standard réservée
// à l'assaillant, qui lui débarque sur la plage (voir capaciteChaloupe).
// Même métaphore de 9 cases (utils/deploiement.js), juste étirée sur tout le
// rayon du champ (dupliqué localement : RAYON_CHAMP, déclaré plus bas dans ce
// fichier, n'est pas encore initialisé à cet endroit du chargement du module).
//
// Calculée pour que même une case D'ANGLE (ex. arrière-gauche, qui cumule le
// décalage latéral ET de profondeur — la diagonale du rectangle, donc
// Pythagore) reste À L'INTÉRIEUR du champ dessiné, marge de sécurité incluse —
// sans quoi le Fort pourrait se retrouver placé hors carte.
const RAYON_CHAMP_APPROX = DISTANCE_INITIALE + 6;
const ECART_LATERAL_DEFENSEUR = 8;
const MARGE_DEFENSEUR = 2;
const RADIAL_AVANT_DEFENSEUR = 3;          // au ras du Fort/de la brèche
const RADIAL_ARRIERE_DEFENSEUR = Math.sqrt((RAYON_CHAMP_APPROX - MARGE_DEFENSEUR) ** 2 - ECART_LATERAL_DEFENSEUR ** 2);
const RAYON_DEFENSEUR = (RADIAL_AVANT_DEFENSEUR + RADIAL_ARRIERE_DEFENSEUR) / 2;
const ECART_PROFONDEUR_DEFENSEUR = (RADIAL_ARRIERE_DEFENSEUR - RADIAL_AVANT_DEFENSEUR) / 2;

// ------------------------------------------------------------------
// EFFECTIFS / CAMPS / GROUPES
// ------------------------------------------------------------------

function effectifGroupe(g) {
  if (g.estFort) return g.effectifFort;
  return g.composition.reduce((t, c) => t + c.effectif, 0);
}

// Groupes encore au combat d'un camp (effectif > 0). Les groupes retirés
// (rembarqués) ne sont plus dans bataille.groupes.
function groupesDuCamp(bataille, campId) {
  return bataille.groupes.filter(g => g.campId.equals(campId) && effectifGroupe(g) > 0);
}

function effectifCamp(bataille, camp) {
  return groupesDuCamp(bataille, camp._id).reduce((t, g) => t + effectifGroupe(g), 0);
}

function campsActifs(bataille) {
  return bataille.camps.filter(c => effectifCamp(bataille, c) > 0);
}

// Camps encore COMBATTANTS : au moins un groupe à effectif > 0 ET non en
// déroute. La victoire se joue là-dessus (voir resoudrePhase) — une armée
// entièrement en déroute a perdu sans être anéantie.
function campsCombattants(bataille) {
  return bataille.camps.filter(c => groupesDuCamp(bataille, c._id).some(g => !g.enDeroute));
}

// Tous les groupes encore au combat, tous camps confondus.
function groupesActifs(bataille) {
  return bataille.groupes.filter(g => effectifGroupe(g) > 0);
}

// État de moral d'un groupe (voir gameData.BATAILLE_TERRESTRE) — le Fort n'a pas
// de moral, il est toujours 'assure'.
function etatMoral(g) {
  const T = gameData.BATAILLE_TERRESTRE;
  if (g.estFort) return 'assure';
  if (g.enDeroute) return 'deroute';
  if (g.moral >= T.SEUIL_EBRANLE) return 'assure';
  if (g.moral >= T.SEUIL_VACILLANT) return 'ebranle';
  return 'vacillant';
}

const LIBELLE_MORAL = {
  assure: '🟢 Assuré', ebranle: '🟠 Ébranlé', vacillant: '🔴 Vacillant', deroute: '🏳️ EN DÉROUTE'
};

// Définition de formation d'un groupe (l'infanterie seule en a une réelle ;
// artillerie/Fort retombent sur 'ligne', neutre).
function formationDe(g) {
  const F = gameData.BATAILLE_TERRESTRE.FORMATIONS;
  if (g.type !== 'infanterie' || g.estFort) return F.ligne;
  return F[g.formation] || F.ligne;
}

// Le groupe ennemi le plus proche d'une position (parmi les groupes actifs), ou
// null. Sert à la fuite (direction opposée) et au repos (aucun ennemi proche).
function ennemiLePlusProche(bataille, g) {
  let meilleur = null;
  let dMin = Infinity;
  for (const a of bataille.groupes) {
    if (effectifGroupe(a) <= 0 || a.campId.equals(g.campId)) continue;
    const d = distance({ x: g.x, y: g.y }, { x: a.x, y: a.y });
    if (d < dMin) { dMin = d; meilleur = a; }
  }
  return meilleur ? { groupe: meilleur, d: dMin } : null;
}

function estSiege(bataille) {
  return bataille.camps.some(c => c.colonieId);
}

// Le NIVEAU DE FORT réel de la colonie assiégée, lu en direct sur la Colonie
// (1-5, voir gameData.BATIMENTS.fort.niveaux) — pas déductible de la bataille
// elle-même : `effectifFort` ne fait que baisser sous les coups et ne dit rien
// du niveau d'origine. Retombe à 1 hors siège ou si la colonie a disparu.
async function niveauFortDuSiege(bataille) {
  const campGarnison = bataille.camps.find(c => c.colonieId);
  if (!campGarnison) return 1;
  const colonie = await Colonie.findById(campGarnison.colonieId);
  return colonie ? Math.max(1, colonie.batiments.fort.niveau) : 1;
}

function estEnCombat(bataille) {
  return bataille && (bataille.statut === 'mouvement' || bataille.statut === 'action');
}

// Bataille lancée (déploiement compris) : le MJ peut y poser du terrain et
// influer, et la carte est affichable.
function estLancee(bataille) {
  return bataille && (bataille.statut === 'deploiement' || estEnCombat(bataille));
}

// Le camp que commande ce joueur (celui où il a au moins un groupe), ou null.
function campDe(bataille, userId) {
  const g = bataille.groupes.find(gr => gr.capitaineId === userId);
  return g ? bataille.camps.id(g.campId) : null;
}

// Nom auto du prochain groupe d'un capitaine ("Groupe A", "Groupe B"...) —
// compte ses groupes existants (actifs, retirés et anéantis) pour ne jamais
// réutiliser une lettre.
function prochainNomGroupe(bataille, capitaineId) {
  const n = [...bataille.groupes, ...bataille.groupesRetires].filter(g => g.capitaineId === capitaineId).length;
  return `Groupe ${String.fromCharCode(65 + (n % 26))}`;
}

// ------------------------------------------------------------------
// GÉOMÉTRIE (au-dessus de utils/navires.js)
// ------------------------------------------------------------------

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointDansDisque(p, centre, rayon) {
  return distance(p, centre) <= rayon;
}

// Le segment p1->p2 traverse-t-il le disque (centre, rayon) ? (point le plus
// proche du centre sur le segment à distance ≤ rayon).
function segmentTraverseDisque(p1, p2, centre, rayon) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((centre.x - p1.x) * dx + (centre.y - p1.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  const proche = { x: p1.x + t * dx, y: p1.y + t * dy };
  return distance(proche, centre) <= rayon;
}

// Position de l'attaquant par rapport à l'orientation de la CIBLE : 'face',
// 'flanc' ou 'dos' — sert au bonus de mêlée (frapper le flanc/dos prend en
// défaut). Cône frontal/arrière de ±60°.
function positionRelative(cibleCap, ciblePos, attaquantPos) {
  const bearing = navires.bearingDegres(ciblePos, attaquantPos);
  if (bearing === null) return 'face';
  const along = Math.cos((navires.normaliserAngle(cibleCap) - bearing) * Math.PI / 180);
  if (along > 0.5) return 'face';
  if (along < -0.5) return 'dos';
  return 'flanc';
}

// La cible est-elle dans l'arc de tir frontal du tireur (± ARC_TIR_DEG) ?
function dansArcTir(tireurCap, tireurPos, ciblePos) {
  const bearing = navires.bearingDegres(tireurPos, ciblePos);
  if (bearing === null) return false;
  return Math.abs(navires.diffAngleSignee(navires.normaliserAngle(tireurCap), bearing)) <= gameData.BATAILLE_TERRESTRE.ARC_TIR_DEG;
}

// Profil d'effets d'un élément de terrain : ses effets propres s'il est
// PERSONNALISÉ (t.effets, décor libre), sinon ceux de son PRESET
// (gameData.TERRAINS[type]) — toujours un objet complet, les lecteurs ci-dessous
// n'ont pas à connaître la forme de l'élément.
const EFFET_TERRAIN_NEUTRE = { bloqueVue: false, bloqueMouvement: false, coupeCharge: false, couvertTir: 1, ralentit: 1, bonusMelee: 1 };
function defTerrain(t) {
  if (t.effets) return t.effets;
  return gameData.BATAILLE_TERRESTRE.TERRAINS[t.type] || EFFET_TERRAIN_NEUTRE;
}

// Ligne de vue coupée par un terrain bloqueVue STRICTEMENT entre les deux
// groupes (un terrain qui contient le tireur ou la cible ne bloque pas — il
// sert de couvert, pas d'écran).
function ligneDeVueCoupee(bataille, posA, posB) {
  return bataille.terrain.some(t => {
    const def = defTerrain(t);
    if (!def.bloqueVue) return false;
    if (pointDansDisque(posA, t, t.rayon) || pointDansDisque(posB, t, t.rayon)) return false;
    return segmentTraverseDisque(posA, posB, t, t.rayon);
  });
}

// Multiplicateur de COUVERT au tir d'un groupe positionné en `pos` (le plus
// protecteur des terrains qui le contiennent).
function couvertTirEn(bataille, pos) {
  let facteur = 1;
  for (const t of bataille.terrain) {
    const def = defTerrain(t);
    if (def.couvertTir < 1 && pointDansDisque(pos, t, t.rayon)) facteur = Math.min(facteur, def.couvertTir);
  }
  return facteur;
}

// Bonus de MÊLÉE de terrain d'un groupe positionné en `pos` (le meilleur des
// terrains qui le contiennent — ex. colline).
function bonusMeleeEn(bataille, pos) {
  let facteur = 1;
  for (const t of bataille.terrain) {
    const def = defTerrain(t);
    if (def.bonusMelee > 1 && pointDansDisque(pos, t, t.rayon)) facteur = Math.max(facteur, def.bonusMelee);
  }
  return facteur;
}

// Avance un point le long d'un cap sur `pas` encablures en tenant compte du
// terrain : ralentissement (forêt/rivière), blocage (obstacle infranchissable),
// et coupure de charge (rivière/obstacle traversés). Échantillonné pour rester
// robuste et simple.
function avancerAvecTerrain(start, capDeg, pas, terrain) {
  const rad = navires.normaliserAngle(capDeg) * Math.PI / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const STEPS = 24;
  const dt = pas / STEPS;
  let x = start.x;
  let y = start.y;
  let chargeCoupee = false;

  for (let i = 0; i < STEPS; i++) {
    let ral = 1;
    for (const t of terrain) {
      const def = defTerrain(t);
      if (def.ralentit < 1 && def.ralentit > 0 && pointDansDisque({ x, y }, t, t.rayon)) ral = Math.min(ral, def.ralentit);
    }
    const nx = x + ux * dt * ral;
    const ny = y + uy * dt * ral;

    let bloque = false;
    for (const t of terrain) {
      const def = defTerrain(t);
      if (def.bloqueMouvement && pointDansDisque({ x: nx, y: ny }, t, t.rayon)) { bloque = true; break; }
    }
    if (bloque) break;

    for (const t of terrain) {
      const def = defTerrain(t);
      if (def.coupeCharge && pointDansDisque({ x: nx, y: ny }, t, t.rayon)) chargeCoupee = true;
    }
    x = nx;
    y = ny;
  }
  return { x, y, chargeCoupee };
}

// ------------------------------------------------------------------
// ⚖️ INFLUENCES DU MJ
// ------------------------------------------------------------------

function influencesActives(bataille, campId) {
  return bataille.influences.filter(i => i.campId.equals(campId) && (i.permanent || i.roundApplique === bataille.round));
}

function modificateursCamp(bataille, campId) {
  const actives = influencesActives(bataille, campId);
  return {
    attaque: actives.reduce((t, i) => t + i.modAttaque, 0),
    defense: actives.reduce((t, i) => t + i.modDefense, 0),
    actives
  };
}

// % -> facteur multiplicatif, plancher 0.1 (une troupe croulant sous les malus
// tape toujours un minimum, sinon un combat pourrait ne jamais conclure).
function facteur(pourcent) {
  return Math.max(0.1, 1 + pourcent / 100);
}

function libelleModificateur(pourcent) {
  return `${pourcent >= 0 ? '+' : ''}${pourcent}%`;
}

// ------------------------------------------------------------------
// DÉBARQUEMENT — registre par navire & disponibilité
// ------------------------------------------------------------------

// Hommes que CE navire peut encore débarquer : équipage - réserve de manœuvre -
// déjà débarqué dans cette bataille (registre debarquements).
function effectifDebarquable(navire, bataille) {
  const manoeuvreMin = gameData.ARCHETYPES_NAVIRES[navire.archetype].manoeuvreMin;
  let deja = 0;
  if (bataille) {
    const d = bataille.debarquements.find(x => x.navireId.equals(navire._id));
    if (d) deja = d.effectifTotal;
  }
  return Math.max(0, navire.equipageActuel - manoeuvreMin - deja);
}

// Hommes qu'un navire peut mettre à terre en UNE vague de chaloupes (voir
// gameData.BATAILLE_TERRESTRE.CAPACITE_CHALOUPE_*) — dépend de sa TAILLE (le
// nombre de canots qu'il porte), pas de son équipage restant : un navire
// dégarni a toujours les mêmes chaloupes, juste moins d'hommes pour les
// remplir. Ne s'applique qu'en SIÈGE (voir validerDebarquement) ; une bataille
// classique débarque librement.
function capaciteChaloupe(navire) {
  const T = gameData.BATAILLE_TERRESTRE;
  const max = gameData.ARCHETYPES_NAVIRES[navire.archetype].equipageMax;
  return Math.max(T.CAPACITE_CHALOUPE_MIN, Math.round(max * T.CAPACITE_CHALOUPE_RATIO));
}

// Puissance de feu côtière du Fort assiégé, en hommes-équivalents (même
// barème que PUISSANCE_CANON_SIEGE) — 0 si le Fort est tombé (plus de canons
// pour tirer sur les chaloupes qui approchent).
function puissanceCotiere(niveauFort, fort) {
  if (!fort || fort.effectifFort <= 0 || !niveauFort || niveauFort < 1) return 0;
  const T = gameData.BATAILLE_TERRESTRE;
  const canons = gameData.CANONS_FORT_PAR_NIVEAU[niveauFort - 1];
  return navires.CALIBRES.reduce((t, cal) => t + (canons[cal] || 0) * T.PUISSANCE_CANON_SIEGE[cal], 0);
}

// Le Fort canonne une vague de chaloupes qui approche la plage, AVANT que ses
// hommes ne rejoignent le camp assaillant — entassés dans leurs canots, à
// découvert sur l'eau, ils offrent une cible plus facile qu'une troupe déjà
// déployée (voir DIVISEUR_TIR_COTIER). { pertes: 0, d10: null } si le Fort n'a
// plus de quoi tirer.
function bombarderChaloupe(niveauFort, fort, effectifVague) {
  const puissance = puissanceCotiere(niveauFort, fort);
  if (puissance <= 0 || effectifVague <= 0) return { pertes: 0, d10: null };
  const T = gameData.BATAILLE_TERRESTRE;
  const { d10, pertes } = jeterPertes(puissance, effectifVague, T.DIVISEUR_TIR_COTIER, effectifVague);
  return { pertes, d10 };
}

function canonsDebarquables(navire, bataille) {
  const deja = { quatre: 0, douze: 0, vingtQuatre: 0 };
  if (bataille) {
    const d = bataille.debarquements.find(x => x.navireId.equals(navire._id));
    if (d && d.canonsTotal) for (const cal of navires.CALIBRES) deja[cal] += d.canonsTotal[cal] || 0;
  }
  const restant = {};
  for (const cal of navires.CALIBRES) restant[cal] = Math.max(0, (navire.canons[cal] || 0) - deja[cal]);
  return restant;
}

// Un navire ne fournit pas des hommes à deux batailles terrestres à la fois.
async function trouverBatailleTerrestreActive(navireId) {
  const bataille = await BatailleTerrestre.findOne({
    statut: { $in: ['attente', 'mouvement', 'action'] },
    'debarquements.navireId': navireId
  });
  if (bataille && bataille.statut === 'attente'
    && Date.now() - bataille.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await BatailleTerrestre.deleteOne({ _id: bataille._id });
    return null;
  }
  return bataille;
}

async function listerNaviresDebarquables(userId, batailleCourante = null) {
  const moi = await getPersonnageActif(userId);
  if (!moi) return [];
  const mesNavires = await Navire.find({ ...filtreNaviresDe(moi), enConstruction: false });
  const eligibles = [];
  for (const navire of mesNavires) {
    if (effectifDebarquable(navire, batailleCourante) <= 0) continue;
    const autre = await trouverBatailleTerrestreActive(navire._id);
    if (autre && (!batailleCourante || !autre._id.equals(batailleCourante._id))) continue;
    eligibles.push(navire);
  }
  return eligibles;
}

function optionsNavires(listeNavires, bataille) {
  return listeNavires.slice(0, 25).map(n => ({
    label: n.nom,
    description: `${gameData.ARCHETYPES_NAVIRES[n.archetype].label} — ${effectifDebarquable(n, bataille)} homme(s) débarquables`,
    value: n._id.toString()
  }));
}

// Crée un GROUPE dans un camp à partir d'un débarquement, et met à jour le
// registre debarquements. Position (0,0) provisoire — placée au démarrage
// (voir placerGroupesInitiaux). Ne sauvegarde pas : à l'appelant.
// Nombre total de pièces dans un objet canons, et l'équipage (servants)
// qu'elles mobilisent — prélevé sur l'équipage du navire, comme l'infanterie.
function totalCanons(canons) {
  return navires.CALIBRES.reduce((t, cal) => t + (canons[cal] || 0), 0);
}
function crewArtillerie(canons) {
  return totalCanons(canons) * gameData.BATAILLE_TERRESTRE.SERVANTS_PAR_CANON;
}

// Crée jusqu'à DEUX groupes distincts depuis un débarquement : un groupe
// d'INFANTERIE (si des hommes) et un groupe d'ARTILLERIE séparé (si des canons,
// servis par crewArtillerie hommes supplémentaires). Les deux ne fusionneront
// jamais entre eux. Met à jour le registre debarquements (hommes = infanterie +
// servants). Position (0,0) provisoire, placée au démarrage. Ne sauvegarde pas.
function debarquerEnGroupe(bataille, camp, navire, effectif, canons) {
  const nbCanons = totalCanons(canons);
  const crew = crewArtillerie(canons);
  const messages = [];

  if (effectif > 0) {
    bataille.groupes.push({
      campId: camp._id, capitaineId: navire.capitaineId, type: 'infanterie',
      nom: prochainNomGroupe(bataille, navire.capitaineId),
      composition: [{ navireId: navire._id, effectif, canons: { quatre: 0, douze: 0, vingtQuatre: 0 } }],
      x: 0, y: 0, cap: 0
    });
    messages.push(`🚶 **${effectif}** fantassin(s)`);
  }
  if (nbCanons > 0) {
    bataille.groupes.push({
      campId: camp._id, capitaineId: navire.capitaineId, type: 'artillerie',
      nom: prochainNomGroupe(bataille, navire.capitaineId),
      composition: [{ navireId: navire._id, effectif: crew, canons }],
      x: 0, y: 0, cap: 0
    });
    messages.push(`🎯 batterie (${resumeCanonsTexte(canons)}) + ${crew} servant(s)`);
  }

  let d = bataille.debarquements.find(x => x.navireId.equals(navire._id));
  if (!d) {
    d = { navireId: navire._id, capitaineId: navire.capitaineId, campId: camp._id, effectifTotal: 0, canonsTotal: { quatre: 0, douze: 0, vingtQuatre: 0 } };
    bataille.debarquements.push(d);
    d = bataille.debarquements[bataille.debarquements.length - 1];
  }
  d.effectifTotal += effectif + crew;
  for (const cal of navires.CALIBRES) d.canonsTotal[cal] += canons[cal] || 0;

  return `✅ De **${navire.nom}** débarquent : ${messages.join(' et ')} (${camp.nom}).`;
}

// Débarquement de SIÈGE : on engage tout son monde d'un coup, mais il ne touche
// pas terre d'un coup. La PREMIÈRE VAGUE (ce que portent les chaloupes, voir
// capaciteChaloupe) débarque immédiatement — avec toute l'artillerie, qu'on ne
// laisse pas traîner en mer — et le reste reste à bord, en attente, une vague
// par round (voir debarquerVagues). Chaque vague essuie le feu des canons
// côtiers pendant la traversée.
//
// Le registre `debarquements` compte la TOTALITÉ des hommes engagés dès
// maintenant (y compris ceux encore à bord) : ils sont réservés, plus
// disponibles pour un autre débarquement. Ceux qui n'auront jamais débarqué
// sont rendus à la fin (voir terminerBataille), ceux qui coulent en chaloupe
// comptent naturellement comme pertes (engagés mais jamais rejoints à un
// groupe).
function debarquerEnSiege(bataille, camp, navire, effectif, canons, niveauFort, fort) {
  const parVague = capaciteChaloupe(navire);
  const premiere = Math.min(effectif, parVague);
  const restant = effectif - premiere;

  const { pertes, d10 } = bombarderChaloupe(niveauFort, fort, premiere);
  const confirmation = debarquerEnGroupe(bataille, camp, navire, Math.max(0, premiere - pertes), canons);

  // Les hommes encore à bord sont déjà engagés : on les ajoute au registre.
  if (restant > 0) {
    const d = bataille.debarquements.find(x => x.navireId.equals(navire._id));
    if (d) d.effectifTotal += restant;

    const groupe = [...bataille.groupes].reverse().find(g =>
      g.type === 'infanterie' && g.composition.some(c => c.navireId.equals(navire._id))
    );
    bataille.vaguesEnAttente.push({
      navireId: navire._id,
      capitaineId: navire.capitaineId,
      campId: camp._id,
      groupeId: groupe ? groupe._id : null,
      restant,
      parVague
    });
  }

  const details = [];
  if (pertes > 0) details.push(`🔥 les canons côtiers en coulent **${pertes}** avant la plage (1d10=${d10})`);
  if (restant > 0) details.push(`⛵ **${restant}** homme(s) restent à bord — ils débarqueront par vagues de ${parVague}, une par round`);
  return details.length ? `${confirmation} ${details.join(' ; ')}.` : confirmation;
}

// Fait débarquer UNE vague par navire encore chargé — appelé à l'ouverture de
// chaque phase de mouvement. Chaque vague prend le feu des canons côtiers
// pendant sa traversée, puis les survivants renforcent le groupe d'infanterie
// né de la première vague (ou en fondent un nouveau s'il a été anéanti, à la
// position du camp assaillant). Renvoie les lignes de récit à afficher.
function debarquerVagues(bataille, niveauFort) {
  if (!bataille.vaguesEnAttente || bataille.vaguesEnAttente.length === 0) return [];
  const fort = bataille.groupes.find(g => g.estFort);
  const lignes = [];

  for (const v of bataille.vaguesEnAttente) {
    if (v.restant <= 0) continue;
    const vague = Math.min(v.restant, v.parVague);
    const { pertes, d10 } = bombarderChaloupe(niveauFort, fort, vague);
    const arrives = Math.max(0, vague - pertes);
    v.restant -= vague;

    let groupe = v.groupeId ? bataille.groupes.id(v.groupeId) : null;
    if (groupe && effectifGroupe(groupe) <= 0) groupe = null;

    if (arrives > 0) {
      if (groupe) {
        const part = groupe.composition.find(c => c.navireId.equals(v.navireId));
        if (part) part.effectif += arrives;
        else groupe.composition.push({ navireId: v.navireId, effectif: arrives, canons: { quatre: 0, douze: 0, vingtQuatre: 0 } });
      } else {
        // Le groupe d'accueil n'existe plus : la vague prend pied seule, sur la
        // plage (la zone de déploiement de son camp), avec un moral entamé —
        // débarquer sous le feu, sans personne pour vous accueillir, n'a rien
        // d'une promenade.
        const ci = bataille.camps.findIndex(c => c._id.equals(v.campId));
        const p = deploiement.positionDeCase(Math.max(0, ci), bataille.camps.length, DISTANCE_INITIALE, deploiement.CASE_DEFAUT);
        bataille.groupes.push({
          campId: v.campId, capitaineId: v.capitaineId, type: 'infanterie',
          nom: prochainNomGroupe(bataille, v.capitaineId),
          composition: [{ navireId: v.navireId, effectif: arrives, canons: { quatre: 0, douze: 0, vingtQuatre: 0 } }],
          moral: 70,
          x: p.x, y: p.y, cap: p.cap
        });
        v.groupeId = bataille.groupes[bataille.groupes.length - 1]._id;
      }
    }

    lignes.push(pertes > 0
      ? `⛵ Une vague de **${vague}** homme(s) aborde la plage sous le feu — **${pertes}** coulé(s) (1d10=${d10}), **${arrives}** à terre. Reste à bord : ${v.restant}.`
      : `⛵ Une vague de **${arrives}** homme(s) débarque sans encombre. Reste à bord : ${v.restant}.`);
  }

  bataille.vaguesEnAttente = bataille.vaguesEnAttente.filter(v => v.restant > 0);
  if (lignes.length) bataille.markModified('groupes');
  return lignes;
}

// ------------------------------------------------------------------
// MODALS de débarquement
// ------------------------------------------------------------------

function modalDebarquement(customId, titre, navire, bataille, { avecNomCamp = false, capaciteVague = null } = {}) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(titre);
  if (avecNomCamp) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('nom').setLabel('Nom du camp (armée, faction...)').setStyle(TextInputStyle.Short).setMaxLength(MAX_LONGUEUR_NOM_CAMP).setRequired(true)
    ));
  }
  // ⚠️ Un label de champ de modal Discord est limité à 45 caractères — garder
  // les libellés courts, les détails vont dans le placeholder (limite 100).
  const servants = gameData.BATAILLE_TERRESTRE.SERVANTS_PAR_CANON;
  // En siège, `capaciteVague` (voir capaciteChaloupe) NE limite PAS ce qu'on
  // engage : on engage tout son monde d'un coup. Elle dit seulement à quel
  // rythme il touchera terre — une vague par round (voir debarquerVagues). Le
  // maximum reste donc ce que le navire peut fournir ; la cadence est une
  // information, pas un plafond de saisie.
  const maxEffectif = effectifDebarquable(navire, bataille);
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('effectif').setLabel(`🚶 Infanterie (max ${maxEffectif})`).setStyle(TextInputStyle.Short)
      .setPlaceholder(capaciteVague !== null ? `Débarque par vagues de ${capaciteVague}, une par round` : '0 si vous débarquez des canons seuls')
      .setRequired(false)
  ));
  const dispo = canonsDebarquables(navire, bataille);
  for (const [id, label, max] of [['canonsQuatre', '4 livres', dispo.quatre], ['canonsDouze', '12 livres', dispo.douze], ['canonsVingtQuatre', '24 livres', dispo.vingtQuatre]]) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(`🎯 Canons ${label} (max ${max})`).setStyle(TextInputStyle.Short).setPlaceholder(`0 — chaque pièce mobilise ${servants} servants`).setRequired(false)
    ));
  }
  return modal;
}

const LABELS_CANONS = { quatre: '4 livres', douze: '12 livres', vingtQuatre: '24 livres' };
const IDS_CHAMPS_CANONS = { quatre: 'canonsQuatre', douze: 'canonsDouze', vingtQuatre: 'canonsVingtQuatre' };

// Valide un débarquement complet (infanterie + artillerie) : l'artillerie
// mobilise des servants (crewArtillerie) EN PLUS de l'infanterie, tous prélevés
// sur le même vivier d'hommes du navire — d'où la vérification combinée.
function validerDebarquement(interaction, navire, bataille) {
  const brutMen = interaction.fields.getTextInputValue('effectif').trim();
  const effectif = brutMen === '' ? 0 : lireEntier(brutMen);
  if (Number.isNaN(effectif) || effectif < 0) return { ok: false, message: "❌ L'infanterie doit être un entier positif ou nul." };

  const dispo = canonsDebarquables(navire, bataille);
  const canons = {};
  for (const cal of navires.CALIBRES) {
    const brut = interaction.fields.getTextInputValue(IDS_CHAMPS_CANONS[cal]).trim();
    const val = brut === '' ? 0 : lireEntier(brut);
    if (Number.isNaN(val) || val < 0) return { ok: false, message: `❌ Les canons ${LABELS_CANONS[cal]} : entier positif ou nul.` };
    if (val > dispo[cal]) return { ok: false, message: `❌ **${navire.nom}** n'a que **${dispo[cal]}** canon(s) ${LABELS_CANONS[cal]} disponible(s).` };
    canons[cal] = val;
  }

  const nbCanons = totalCanons(canons);
  if (effectif === 0 && nbCanons === 0) {
    return { ok: false, message: '❌ Débarquez au moins de l\'infanterie, ou au moins une pièce d\'artillerie.' };
  }

  const crew = crewArtillerie(canons);
  const totalMen = effectif + crew;
  const max = effectifDebarquable(navire, bataille);
  if (totalMen > max) {
    const servants = gameData.BATAILLE_TERRESTRE.SERVANTS_PAR_CANON;
    return {
      ok: false,
      message: `❌ **${navire.nom}** ne peut fournir que **${max}** homme(s). Vous demandez ${effectif} fantassin(s)`
        + `${crew > 0 ? ` + ${crew} servant(s) (${nbCanons} canon(s) × ${servants})` : ''} = **${totalMen}**.`
    };
  }
  return { ok: true, effectif, canons };
}

function resumeCanonsTexte(canons) {
  if (!canons) return '';
  const parts = [];
  if (canons.quatre) parts.push(`${canons.quatre}×4lb`);
  if (canons.douze) parts.push(`${canons.douze}×12lb`);
  if (canons.vingtQuatre) parts.push(`${canons.vingtQuatre}×24lb`);
  return parts.join(', ');
}

// ------------------------------------------------------------------
// AFFICHAGE
// ------------------------------------------------------------------

async function chargerNavires(bataille) {
  const ids = new Set();
  for (const g of [...bataille.groupes, ...bataille.groupesRetires]) for (const c of g.composition) ids.add(c.navireId.toString());
  const docs = await Navire.find({ _id: { $in: [...ids] } });
  return new Map(docs.map(n => [n._id.toString(), n]));
}

function canonsGroupe(g) {
  const total = { quatre: 0, douze: 0, vingtQuatre: 0 };
  for (const c of g.composition) if (c.canons) for (const cal of navires.CALIBRES) total[cal] += c.canons[cal] || 0;
  return total;
}

function ligneGroupe(g) {
  if (g.estFort) return `🏰 **${g.nom}** — garnison **${g.effectifFort}** h. (retranchée)`;
  const charge = g.aCharge ? ' ⚡' : '';
  const moral = ` · ${LIBELLE_MORAL[etatMoral(g)]}`;
  if (g.type === 'artillerie') {
    return `🎯 **${g.nom}** (<@${g.capitaineId}>) — batterie ${resumeCanonsTexte(canonsGroupe(g)) || '—'} · **${effectifGroupe(g)}** servant(s)${moral}${charge}`;
  }
  const form = gameData.BATAILLE_TERRESTRE.FORMATIONS[g.formation].label;
  return `🚶 **${g.nom}** (<@${g.capitaineId}>) — **${effectifGroupe(g)}** fantassin(s) · ${form}${moral}${charge}`;
}

function lignesInfluences(bataille, camp) {
  return influencesActives(bataille, camp._id).map(i => {
    const effets = [
      i.modAttaque !== 0 ? `attaque ${libelleModificateur(i.modAttaque)}` : null,
      i.modDefense !== 0 ? `défense ${libelleModificateur(i.modDefense)}` : null
    ].filter(Boolean).join(', ') || 'aucun effet chiffré';
    return `⚖️ **${effets}** — ${i.permanent ? 'toute la bataille' : 'ce round'}\n> *${i.raison}*`;
  });
}

function champCamp(bataille, camp) {
  const groupes = groupesDuCamp(bataille, camp._id);
  const effectif = effectifCamp(bataille, camp);
  const corps = groupes.length ? groupes.map(ligneGroupe) : ['— aucun groupe en état de combattre'];
  return {
    name: `${camp.colonieId ? '🏰' : '🏴'} ${camp.nom} — ${effectif} homme(s)${effectif === 0 ? ' 💀' : ''}`,
    value: [...corps, ...lignesInfluences(bataille, camp)].join('\n') || '—'
  };
}

function champSeparateur() {
  return { name: '​', value: '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬' };
}

// Récapitulatif des renforts encore en mer (siège) : combien d'hommes attendent
// à bord, et ce que la prochaine vague amènera. Champ d'embed permanent —
// débarquer au compte-gouttes est LA contrainte qui structure un assaut
// amphibie, elle doit rester sous les yeux de l'assaillant à chaque round et
// pas seulement dans la ligne de récit du tour où la vague arrive.
function champVagues(bataille) {
  const vagues = (bataille.vaguesEnAttente || []).filter(v => v.restant > 0);
  if (vagues.length === 0) return null;
  const total = vagues.reduce((t, v) => t + v.restant, 0);
  const prochaine = vagues.reduce((t, v) => t + Math.min(v.restant, v.parVague), 0);
  const roundsRestants = Math.max(...vagues.map(v => Math.ceil(v.restant / Math.max(1, v.parVague))));
  return {
    name: '⛵ Renforts encore en mer',
    value: `**${total}** homme(s) attendent à bord — prochaine vague de chaloupes : **${prochaine}** au round suivant.\n`
      + `Il faudra encore **${roundsRestants}** round(s) pour tout mettre à terre, et chaque traversée essuie les canons du Fort.`
  };
}

function construireEmbed(bataille, description) {
  const champs = bataille.camps.map(c => champCamp(bataille, c));
  const embed = new EmbedBuilder()
    .setTitle('🗡️ Bataille terrestre')
    .setColor(0x6B4423)
    .addFields(champs.flatMap((champ, i) => i === 0 ? [champ] : [champSeparateur(), champ]))
    .setDescription(description);
  const vagues = champVagues(bataille);
  if (vagues) embed.addFields(vagues);
  return embed;
}

// Génère la carte et l'attache à l'embed — jamais pendant 'attente' (positions
// pas encore posées). Renvoie {embeds, files}.
function attacherCarte(embed, bataille) {
  const buffer = genererCarteBataille(bataille);
  if (!buffer) return { embeds: [embed], files: [] };
  embed.setImage('attachment://carte.png');
  return { embeds: [embed], files: [new AttachmentBuilder(buffer, { name: 'carte.png' })] };
}

function boutonForcerCloture(bataille) {
  return new ButtonBuilder().setCustomId(`batailleterrestre_forcercloture_${bataille._id}`).setLabel('🛑 Clôturer (MJ)').setStyle(ButtonStyle.Danger);
}

async function envoyerMessageRassemblement(channel, bataille) {
  const siege = estSiege(bataille);
  const embed = construireEmbed(bataille, (siege
    ? '🏰 Siège en cours — rejoignez le camp assaillant et débarquez vos hommes.'
    : '🏴 Rassemblement — rejoignez la bataille (nouveau camp ou existant) et débarquez vos hommes.')
    + '\n♻️ Vous pouvez **débarquer plusieurs navires** : recliquez sur « Rejoindre / débarquer » autant de fois que voulu — '
    + 'chaque débarquement forme ses propres unités (infanterie et/ou batterie).\n'
    + (siege
      ? '\n⛵ **ASSAUT AMPHIBIE — vos hommes arrivent PAR VAGUES.** Engagez tout votre équipage d\'un coup : '
        + 'seules les premières chaloupes touchent terre au départ, le reste suit **une vague par round**, '
        + 'sous le feu des canons côtiers du Fort. Une tête de pont tient rarement seule — prévoyez de quoi encaisser '
        + 'les premiers rounds à effectif réduit.\n'
      : '')
    + '📍 Au démarrage, chaque camp reçoit un côté de la carte où placer ses troupes avant l\'assaut.');
  return channel.send({
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`batailleterrestre_rejoindre_${bataille._id}`).setLabel('⚔️ Rejoindre / débarquer').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`batailleterrestre_demarrer_${bataille._id}`).setLabel('⚔️ Démarrer le combat').setStyle(ButtonStyle.Success)
      ),
      new ActionRowBuilder().addComponents(boutonForcerCloture(bataille))
    ]
  });
}

// ------------------------------------------------------------------
// OUVRIR UN RASSEMBLEMENT
// ------------------------------------------------------------------

async function execute(interaction) {
  await verifierEtAvancerTour();
  return interaction.reply({
    content: 'Quel type de bataille terrestre ouvrez-vous ?\n'
      + '⚔️ **Classique** : plusieurs camps de joueurs.\n'
      + '🏰 **Siège** : un camp assaillant contre la garnison d\'une colonie.',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('batailleterrestre_ouvrirclassique').setLabel('⚔️ Bataille classique').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('batailleterrestre_ouvrirsiege').setLabel('🏰 Siège de colonie').setStyle(ButtonStyle.Primary)
    )],
    flags: 64
  });
}

async function handleOuvrirClassiqueButton(interaction) {
  const eligibles = await listerNaviresDebarquables(interaction.user.id);
  if (eligibles.length === 0) return interaction.update({ content: "❌ Aucun de vos navires ne peut débarquer d'hommes.", components: [] });
  if (eligibles.length === 1) {
    return interaction.showModal(modalDebarquement(`batailleterrestre_ouvrirmodal|${eligibles[0]._id}`, 'Ouvrir une bataille terrestre', eligibles[0], null, { avecNomCamp: true }));
  }
  return interaction.update({
    content: 'Depuis quel navire débarquez-vous vos hommes ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('batailleterrestre_ouvrirnavireselect').setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, null))
    )]
  });
}

async function handleOuvrirNavireSelect(interaction) {
  const navire = await Navire.findById(interaction.values[0]);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable.', components: [] });
  return interaction.showModal(modalDebarquement(`batailleterrestre_ouvrirmodal|${navire._id}`, 'Ouvrir une bataille terrestre', navire, null, { avecNomCamp: true }));
}

async function handleOuvrirModalSubmit(interaction) {
  const [, navireId] = interaction.customId.split('|');
  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Le nom du camp ne peut pas être vide.', flags: 64 });

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable.', flags: 64 });
  if (await trouverBatailleTerrestreActive(navire._id)) return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé dans une autre bataille.`, flags: 64 });

  const verdict = validerDebarquement(interaction, navire, null);
  if (!verdict.ok) return interaction.reply({ content: verdict.message, flags: 64 });

  const bataille = new BatailleTerrestre({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    statut: 'attente',
    fondateurId: interaction.user.id,
    camps: [{ nom }],
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });
  const confirmation = debarquerEnGroupe(bataille, bataille.camps[0], navire, verdict.effectif, verdict.canons);
  await bataille.save();

  await interaction.reply({ content: `✅ Camp **${nom}** créé. ${confirmation}`, flags: 64 });
  return envoyerMessageRassemblement(interaction.channel, bataille);
}

async function handleOuvrirSiegeButton(interaction) {
  const colonies = await Colonie.find({});
  if (colonies.length === 0) return interaction.update({ content: '❌ Aucune colonie à assiéger.', components: [] });
  return interaction.update({
    content: 'Quelle colonie vos troupes assiègent-elles ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('batailleterrestre_ouvrirsiegecolonieselect').setPlaceholder('Colonie…').addOptions(colonies.slice(0, 25).map(c => {
        const n = c.batiments.fort.niveau;
        const g = n > 0 ? gameData.BATIMENTS.fort.garnison[n - 1] : 0;
        return { label: c.nom, description: n > 0 ? `${gameData.BATIMENTS.fort.niveaux[n - 1]} — garnison ${g}` : 'Sans Fort — aucune garnison', value: c._id.toString() };
      }))
    )]
  });
}

async function handleOuvrirSiegeColonieSelect(interaction) {
  const colonie = await Colonie.findById(interaction.values[0]);
  if (!colonie) return interaction.update({ content: '❌ Colonie introuvable.', components: [] });
  const eligibles = await listerNaviresDebarquables(interaction.user.id);
  if (eligibles.length === 0) return interaction.update({ content: "❌ Aucun de vos navires ne peut débarquer d'hommes.", components: [] });
  if (eligibles.length === 1) {
    return interaction.showModal(modalDebarquement(`batailleterrestre_ouvrirsiegemodal|${colonie._id}|${eligibles[0]._id}`, 'Ouvrir un siège', eligibles[0], null, { avecNomCamp: true, capaciteVague: capaciteChaloupe(eligibles[0]) }));
  }
  return interaction.update({
    content: `🏰 Siège de **${colonie.nom}** — depuis quel navire débarquez-vous vos premiers hommes ?`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_ouvrirsiegenavireselect|${colonie._id}`).setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, null))
    )]
  });
}

async function handleOuvrirSiegeNavireSelect(interaction) {
  const [, colonieId] = interaction.customId.split('|');
  const navire = await Navire.findById(interaction.values[0]);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable.', components: [] });
  return interaction.showModal(modalDebarquement(`batailleterrestre_ouvrirsiegemodal|${colonieId}|${navire._id}`, 'Ouvrir un siège', navire, null, { avecNomCamp: true, capaciteVague: capaciteChaloupe(navire) }));
}

async function handleOuvrirSiegeModalSubmit(interaction) {
  const [, colonieId, navireId] = interaction.customId.split('|');
  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Le nom du camp ne peut pas être vide.', flags: 64 });

  const colonie = await Colonie.findById(colonieId);
  if (!colonie) return interaction.reply({ content: '❌ Colonie introuvable.', flags: 64 });
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable.', flags: 64 });
  if (await trouverBatailleTerrestreActive(navire._id)) return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé dans une autre bataille.`, flags: 64 });

  const niveauFort = colonie.batiments.fort.niveau;
  const verdict = validerDebarquement(interaction, navire, null);
  if (!verdict.ok) return interaction.reply({ content: verdict.message, flags: 64 });

  const garnison = niveauFort > 0 ? gameData.BATIMENTS.fort.garnison[niveauFort - 1] : 0;

  const bataille = new BatailleTerrestre({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    statut: 'attente',
    fondateurId: interaction.user.id,
    camps: [{ nom }, { nom: `Garnison de ${colonie.nom}`, colonieId: colonie._id }],
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });

  // Le fort : un groupe estFort immobile, effectif = garnison du niveau de
  // Fort. Son gouverneur en a le commandement — c'est lui qui le déploiera
  // sur toute la carte (voir RAYON_DEFENSEUR) une fois le combat démarré ; un
  // MJ peut toujours agir à sa place si le poste est vacant.
  const campGarnison = bataille.camps[1];
  bataille.groupes.push({
    campId: campGarnison._id,
    capitaineId: colonie.gouverneurId || campGarnison._id.toString(),
    nom: `Fort de ${colonie.nom}`,
    composition: [],
    estFort: true,
    effectifFort: garnison,
    x: 0, y: 0, cap: 0
  });
  const fort = bataille.groupes[bataille.groupes.length - 1];

  const confirmation = debarquerEnSiege(bataille, bataille.camps[0], navire, verdict.effectif, verdict.canons, niveauFort, fort);
  await bataille.save();

  await interaction.reply({ content: `🏰 Siège de **${colonie.nom}** ouvert — garnison de **${garnison}** homme(s). ${confirmation}`, flags: 64 });
  return envoyerMessageRassemblement(interaction.channel, bataille);
}

// ------------------------------------------------------------------
// REJOINDRE / CRÉER UN CAMP (avant démarrage)
// ------------------------------------------------------------------

const VALEUR_NOUVEAU_CAMP = '__nouveau__';

async function handleRejoindreButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_rejoindre_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') return interaction.reply({ content: '❌ Le combat a déjà démarré.', flags: 64 });

  const eligibles = await listerNaviresDebarquables(interaction.user.id, bataille);
  if (eligibles.length === 0) return interaction.reply({ content: "❌ Aucun de vos navires ne peut débarquer d'hommes ici.", flags: 64 });

  // En siège : un seul camp assaillant, pas de création de camp.
  if (estSiege(bataille)) {
    const campAssaillant = bataille.camps[0];
    if (eligibles.length === 1) {
      return interaction.showModal(modalDebarquement(`bt_rejmodal|${battleId}|${campAssaillant._id}|${eligibles[0]._id}`, 'Débarquer', eligibles[0], bataille, { capaciteVague: capaciteChaloupe(eligibles[0]) }));
    }
    return interaction.reply({
      content: 'Depuis quel navire débarquez-vous ?',
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(`batailleterrestre_rejoindrenavireselect|${battleId}|${campAssaillant._id}`).setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, bataille))
      )],
      flags: 64
    });
  }

  // Déjà engagé dans un camp : on ne redemande pas lequel — on enchaîne
  // directement sur le choix du navire, pour pouvoir débarquer les équipages de
  // PLUSIEURS navires les uns après les autres sans friction.
  const monCamp = campDe(bataille, interaction.user.id);
  if (monCamp) {
    if (eligibles.length === 1) {
      return interaction.showModal(modalDebarquement(`bt_rejmodal|${battleId}|${monCamp._id}|${eligibles[0]._id}`, 'Débarquer', eligibles[0], bataille));
    }
    return interaction.reply({
      content: `Vous renforcez **${monCamp.nom}** — depuis quel navire débarquez-vous ?`,
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(`batailleterrestre_rejoindrenavireselect|${battleId}|${monCamp._id}`).setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, bataille))
      )],
      flags: 64
    });
  }

  // Classique : rejoindre un camp existant OU en créer un nouveau.
  const options = bataille.camps.slice(0, 24).map(c => ({ label: c.nom, description: `${effectifCamp(bataille, c)} homme(s)`, value: c._id.toString() }));
  if (bataille.camps.length < MAX_CAMPS) options.push({ label: '➕ Créer un nouveau camp', value: VALEUR_NOUVEAU_CAMP });
  return interaction.reply({
    content: 'Quel camp rejoignez-vous ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_rejoindrecampselect|${battleId}`).setPlaceholder('Camp…').addOptions(options)
    )],
    flags: 64
  });
}

async function handleRejoindreCampSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Rassemblement introuvable.', components: [] });

  const choix = interaction.values[0];
  const eligibles = await listerNaviresDebarquables(interaction.user.id, bataille);
  if (eligibles.length === 0) return interaction.update({ content: "❌ Aucun navire débarquable.", components: [] });

  if (choix === VALEUR_NOUVEAU_CAMP) {
    if (eligibles.length === 1) {
      return interaction.showModal(modalDebarquement(`batailleterrestre_creercampmodal|${battleId}|${eligibles[0]._id}`, 'Créer un camp', eligibles[0], bataille, { avecNomCamp: true }));
    }
    return interaction.update({
      content: 'Depuis quel navire débarquez-vous pour ce nouveau camp ?',
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(`batailleterrestre_creercampnavireselect|${battleId}`).setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, bataille))
      )]
    });
  }

  const camp = bataille.camps.id(choix);
  if (!camp) return interaction.update({ content: '❌ Camp introuvable.', components: [] });
  if (eligibles.length === 1) {
    return interaction.showModal(modalDebarquement(`bt_rejmodal|${battleId}|${camp._id}|${eligibles[0]._id}`, 'Débarquer', eligibles[0], bataille));
  }
  return interaction.update({
    content: `Depuis quel navire débarquez-vous pour **${camp.nom}** ?`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_rejoindrenavireselect|${battleId}|${camp._id}`).setPlaceholder('Navire…').addOptions(optionsNavires(eligibles, bataille))
    )]
  });
}

async function handleRejoindreNavireSelect(interaction) {
  const [, battleId, campId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Rassemblement introuvable.', components: [] });
  const navire = await Navire.findById(interaction.values[0]);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable.', components: [] });
  const options = estSiege(bataille) ? { capaciteVague: capaciteChaloupe(navire) } : {};
  return interaction.showModal(modalDebarquement(`bt_rejmodal|${battleId}|${campId}|${navire._id}`, 'Débarquer', navire, bataille, options));
}

async function handleCreerCampNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const navire = await Navire.findById(interaction.values[0]);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable.', components: [] });
  return interaction.showModal(modalDebarquement(`batailleterrestre_creercampmodal|${battleId}|${navire._id}`, 'Créer un camp', navire, null, { avecNomCamp: true }));
}

// Débarquer dans un camp EXISTANT (rejoindre).
async function handleRejoindreModalSubmit(interaction) {
  const [, battleId, campId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') return interaction.reply({ content: '❌ Le combat a déjà démarré.', flags: 64 });

  const camp = bataille.camps.id(campId);
  if (!camp) return interaction.reply({ content: '❌ Camp introuvable.', flags: 64 });

  // Un joueur ne combat pas dans deux camps à la fois.
  const monCamp = campDe(bataille, interaction.user.id);
  if (monCamp && !monCamp._id.equals(camp._id)) {
    return interaction.reply({ content: `❌ Vous combattez déjà dans **${monCamp.nom}**.`, flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable.', flags: 64 });
  if (await trouverBatailleTerrestreActive(navire._id).then(b => b && !b._id.equals(bataille._id))) {
    return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé dans une autre bataille.`, flags: 64 });
  }

  const siege = estSiege(bataille);
  const verdict = validerDebarquement(interaction, navire, bataille);
  if (!verdict.ok) return interaction.reply({ content: verdict.message, flags: 64 });

  let confirmation;
  if (siege) {
    const niveauFort = await niveauFortDuSiege(bataille);
    const fort = bataille.groupes.find(g => g.estFort);
    confirmation = debarquerEnSiege(bataille, camp, navire, verdict.effectif, verdict.canons, niveauFort, fort);
  } else {
    confirmation = debarquerEnGroupe(bataille, camp, navire, verdict.effectif, verdict.canons);
  }
  await bataille.save();
  await interaction.reply({ content: confirmation, flags: 64 });
  return envoyerMessageRassemblement(interaction.channel, bataille);
}

// Débarquer en CRÉANT un camp.
async function handleCreerCampModalSubmit(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') return interaction.reply({ content: '❌ Le combat a déjà démarré.', flags: 64 });
  if (bataille.camps.length >= MAX_CAMPS) return interaction.reply({ content: `❌ Maximum ${MAX_CAMPS} camps.`, flags: 64 });
  if (campDe(bataille, interaction.user.id)) return interaction.reply({ content: '❌ Vous combattez déjà dans un camp.', flags: 64 });

  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Le nom du camp ne peut pas être vide.', flags: 64 });

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable.', flags: 64 });
  if (await trouverBatailleTerrestreActive(navire._id)) return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé ailleurs.`, flags: 64 });

  const verdict = validerDebarquement(interaction, navire, bataille);
  if (!verdict.ok) return interaction.reply({ content: verdict.message, flags: 64 });

  bataille.camps.push({ nom });
  const camp = bataille.camps[bataille.camps.length - 1];
  const confirmation = debarquerEnGroupe(bataille, camp, navire, verdict.effectif, verdict.canons);
  await bataille.save();

  await interaction.reply({ content: `✅ Camp **${nom}** créé. ${confirmation}`, flags: 64 });
  return envoyerMessageRassemblement(interaction.channel, bataille);
}

// ------------------------------------------------------------------
// DÉMARRAGE — placement initial
// ------------------------------------------------------------------

// Positions initiales : camps en polygone régulier autour du point de
// rencontre, groupes d'un camp étalés perpendiculairement, face au centre.
// Recalcule la position de CHAQUE groupe depuis sa case de déploiement (voir
// utils/deploiement.js) : les groupes d'une même case sont écartés pour ne
// jamais se superposer. Appelé à l'ouverture du déploiement et après chaque
// changement de case.
function appliquerDeploiement(bataille) {
  const n = bataille.camps.length;
  const siege = estSiege(bataille);
  bataille.camps.forEach((camp, ci) => {
    // Le camp DÉFENSEUR d'un siège (garnison) déploie sur toute la carte (voir
    // RAYON_DEFENSEUR) ; l'assaillant garde la petite zone standard, sur la
    // plage.
    const defenseur = siege && Boolean(camp.colonieId);
    const groupes = bataille.groupes.filter(g => g.campId.equals(camp._id));
    const parCase = new Map();
    for (const g of groupes) {
      const cle = deploiement.caseValide(g.caseDeploiement) ? g.caseDeploiement : deploiement.CASE_DEFAUT;
      if (!parCase.has(cle)) parCase.set(cle, []);
      parCase.get(cle).push(g);
    }
    for (const [cle, liste] of parCase) {
      liste.forEach((g, k) => {
        const p = defenseur
          ? deploiement.positionDeCase(ci, n, RAYON_DEFENSEUR, cle, k, liste.length, ECART_LATERAL_DEFENSEUR, ECART_PROFONDEUR_DEFENSEUR)
          : deploiement.positionDeCase(ci, n, DISTANCE_INITIALE, cle, k, liste.length);
        g.x = p.x; g.y = p.y; g.cap = p.cap;
      });
    }
  });
}

function composantsDeploiement(bataille) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`batailleterrestre_deployer_${bataille._id}`).setLabel('📍 Placer mes troupes').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`batailleterrestre_refresh_${bataille._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`batailleterrestre_lancer_${bataille._id}`).setLabel('⚔️ Lancer l\'assaut').setStyle(ButtonStyle.Success)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`batailleterrestre_terrain_${bataille._id}`).setLabel('🗺️ Terrain/Décor (MJ)').setStyle(ButtonStyle.Secondary),
      boutonForcerCloture(bataille)
    )
  ];
}

async function ouvrirDeploiement(channel, bataille) {
  const siege = estSiege(bataille);
  const embed = construireEmbed(bataille,
    '📍 **Déploiement** — chaque camp occupe une zone du champ de bataille, découpée en 9 cases '
    + '(⚔️ Avant / 🛡️ Milieu / 🏕️ Arrière × ⬅️ Gauche / 🎯 Centre / ➡️ Droite).\n'
    + (siege
      ? '🏰 En siège : l\'assaillant reste cantonné à sa zone de débarquement, sur la plage — le gouverneur '
        + 'assiégé, lui, répartit son Fort n\'importe où sur toute la carte, du ras des murs à la réserve profonde.\n'
        + '⛵ **Rappel : les renforts de l\'assaillant débarquent une vague par round**, sous les canons côtiers — '
        + 'la tête de pont devra tenir seule un moment.\n'
      : '')
    + 'Placez chacune de vos unités sur la case de votre choix avec **📍 Placer mes troupes** — '
    + 'les alliés d\'un même camp se partagent la zone.\n'
    + '✂️ Vous pouvez aussi **scinder** un détachement en plusieurs groupes (ou les **fusionner**) '
    + 'dès maintenant, pour composer votre ordre de bataille avant l\'assaut.\n'
    + 'Le MJ peut poser le terrain maintenant. Quand tout le monde est prêt, le fondateur (ou un MJ) lance l\'assaut.');
  return channel.send({ ...attacherCarte(embed, bataille), components: composantsDeploiement(bataille) });
}

async function handleDemarrerButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_demarrer_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') return interaction.reply({ content: '❌ Le combat a déjà démarré.', flags: 64 });
  if (interaction.user.id !== bataille.fondateurId && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le fondateur du rassemblement (ou un MJ) peut démarrer.', flags: 64 });
  }
  if (campsActifs(bataille).length < 2) {
    return interaction.reply({ content: '❌ Il faut au moins deux camps avec des hommes pour combattre.', flags: 64 });
  }

  // Compte des groupes de départ pour la rupture d'armée (voir resoudrePhaseAction).
  for (const camp of bataille.camps) {
    camp.groupesInitiaux = bataille.groupes.filter(g => g.campId.equals(camp._id)).length;
  }
  bataille.statut = 'deploiement';
  bataille.expireAt = null;
  appliquerDeploiement(bataille);
  bataille.markModified('groupes');
  await bataille.save();

  await interaction.reply({ content: '📍 Les camps sont figés — place au déploiement !', flags: 64 });
  return ouvrirDeploiement(interaction.channel, bataille);
}

// ------------------------------------------------------------------
// 📍 DÉPLOIEMENT — placement sur la grille
// ------------------------------------------------------------------

// Qui a la main sur `g` au déploiement ? Son capitaine — pour le Fort d'un
// siège (voir handleOuvrirSiegeModalSubmit), c'est le gouverneur de la colonie
// (capitaineId = colonie.gouverneurId à la création), avec un filet MJ si le
// poste est vacant. Seul le PLACEMENT est concerné : en combat, le Fort reste
// exclu des ordres (voir groupeDuJoueur) — il s'auto-pilote.
function peutCommanderDeploiement(g, interaction) {
  return g.capitaineId === interaction.user.id || (g.estFort && estMJ(interaction));
}

async function handleDeployerButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_deployer_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.reply({ content: '❌ Le déploiement est terminé.', flags: 64 });

  const miens = bataille.groupes.filter(g => peutCommanderDeploiement(g, interaction) && effectifGroupe(g) > 0);
  if (miens.length === 0) return interaction.reply({ content: '❌ Vous ne commandez aucune unité dans cette bataille.', flags: 64 });

  return interaction.reply({
    content: 'Quelle unité voulez-vous placer ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_deploygrp|${battleId}`).setPlaceholder('Unité…')
        .addOptions(miens.slice(0, 25).map(g => ({
          label: `${g.estFort ? '🏰' : g.type === 'artillerie' ? '🎯' : '🚶'} ${g.nom} (${effectifGroupe(g)} h.)`.slice(0, 100),
          description: `Actuellement : ${deploiement.labelCase(g.caseDeploiement)}`.slice(0, 100),
          value: g._id.toString()
        })))
    )],
    flags: 64
  });
}

async function handleDeployGroupeSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.update({ content: '❌ Le déploiement est terminé.', components: [] });
  const g = bataille.groupes.id(interaction.values[0]);
  if (!g || !peutCommanderDeploiement(g, interaction)) return interaction.update({ content: '❌ Unité introuvable.', components: [] });

  // Case ET réorganisation au même endroit : au déploiement, composer son ordre
  // de bataille (scinder un gros détachement en deux, refusionner) fait partie
  // du placement — pas besoin d'attendre le premier round. Le Fort, lui, ne se
  // scinde/fusionne jamais (voir reorganisationPossible) : juste sa case.
  const composants = [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_deploycase|${battleId}|${g._id}`).setPlaceholder('Case…')
        .addOptions(deploiement.optionsCases(g.caseDeploiement))
    )
  ];
  if (!g.estFort) {
    composants.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`batailleterrestre_scinder|${battleId}|${g._id}`).setLabel('✂️ Scinder').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`batailleterrestre_fusionner|${battleId}|${g._id}`).setLabel('🔗 Fusionner').setStyle(ButtonStyle.Secondary)
    ));
  }
  return interaction.update({
    content: `**${g.nom}** (${effectifGroupe(g)} h.) — sur quelle case de votre zone ?\n`
      + (g.estFort ? '' : '*Vous pouvez aussi le scinder en deux détachements, ou le fusionner avec un autre.*'),
    components: composants
  });
}

async function handleDeployCaseSelect(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.update({ content: '❌ Le déploiement est terminé.', components: [] });
  const g = bataille.groupes.id(grpId);
  if (!g || !peutCommanderDeploiement(g, interaction)) return interaction.update({ content: '❌ Unité introuvable.', components: [] });

  const cle = interaction.values[0];
  if (!deploiement.caseValide(cle)) return interaction.update({ content: '❌ Case inconnue.', components: [] });

  g.caseDeploiement = cle;
  appliquerDeploiement(bataille);
  bataille.markModified('groupes');
  await bataille.save();

  return interaction.update({
    content: `📍 **${g.nom}** prend position — ${deploiement.labelCase(cle)}.\n`
      + '*Placez une autre unité avec « 📍 Placer mes troupes », ou « 🔄 Actualiser » pour revoir la carte.*',
    components: []
  });
}

async function handleLancerAssautButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_lancer_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.reply({ content: '❌ Le combat est déjà lancé.', flags: 64 });
  if (interaction.user.id !== bataille.fondateurId && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le fondateur (ou un MJ) peut lancer l\'assaut.', flags: 64 });
  }

  appliquerDeploiement(bataille);
  bataille.markModified('groupes');
  await bataille.save();

  await interaction.reply({ content: '⚔️ Le combat commence !', flags: 64 });
  return ouvrirPhaseMouvement(interaction.channel, bataille);
}

// 🔄 Actualiser : redessine l'embed + la carte du message en place (utile après
// une pose de terrain ou un déploiement allié).
async function handleRefreshButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_refresh_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estLancee(bataille)) return interaction.reply({ content: '❌ Cette bataille n\'est plus en cours.', flags: 64 });

  const titre = bataille.statut === 'deploiement'
    ? '📍 **Déploiement** — placez vos unités, puis lancez l\'assaut.'
    : `${bataille.statut === 'mouvement' ? '🌊' : '💥'} **Round ${bataille.round} — Phase ${bataille.statut === 'mouvement' ? 'de MOUVEMENT' : 'd\'ACTION'}** *(vue actualisée)*`;
  const embed = construireEmbed(bataille, titre);
  const composants = bataille.statut === 'deploiement' ? composantsDeploiement(bataille) : composantsRound(bataille);
  return interaction.update({ ...attacherCarte(embed, bataille), components: composants });
}

// ------------------------------------------------------------------
// BOUCLE DE ROUND — phases mouvement & action
// ------------------------------------------------------------------

function composantsRound(bataille) {
  // Le bouton « passer » applique d'un coup l'ordre neutre de la phase à TOUS
  // les groupes du joueur qui attendent encore : immobile (mouvement) ou
  // défensive (tir). Raccourci pour ne pas les ordonner un par un.
  const passerLabel = bataille.statut === 'mouvement' ? '✋ Tout tenir' : '🛡️ Tous en défensive';
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`batailleterrestre_ordres_${bataille._id}`).setLabel('📋 Donner mes ordres').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`batailleterrestre_passer_${bataille._id}`).setLabel(passerLabel).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`batailleterrestre_refresh_${bataille._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`batailleterrestre_terrain_${bataille._id}`).setLabel('🗺️ Terrain/Décor (MJ)').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`batailleterrestre_influer_${bataille._id}`).setLabel('⚖️ Influer (MJ)').setStyle(ButtonStyle.Secondary),
      boutonForcerCloture(bataille)
    )
  ];
}

async function ouvrirPhaseMouvement(channel, bataille) {
  bataille.round += 1;
  bataille.statut = 'mouvement';
  bataille.expireAt = null;
  for (const g of bataille.groupes) g.choixMouvement = null;

  // Les renforts encore en mer touchent terre AVANT que les ordres du round ne
  // soient donnés — une vague par navire, sous le feu des canons côtiers (voir
  // debarquerVagues).
  const vagues = estSiege(bataille) ? debarquerVagues(bataille, await niveauFortDuSiege(bataille)) : [];

  bataille.markModified('groupes');
  await bataille.save();

  const embed = construireEmbed(bataille,
    `🌊 **Round ${bataille.round} — Phase de MOUVEMENT.**\n`
    + (vagues.length ? `${vagues.join('\n')}\n\n` : '')
    + 'Donnez un ordre à chacun de vos groupes : 🧭 **Pivoter** (se réorienter), 🚶 **Avancer** (droit devant), '
    + '⚡ **Charger** (foncer sur un ennemi — bonifie la mêlée du round, interdit le tir), ✋ **Immobile**.\n'
    + 'Vous pouvez aussi ✂️ **scinder** / 🔗 **fusionner** vos groupes, ou 🏳️ **battre en retraite**.');
  return channel.send({ ...attacherCarte(embed, bataille), components: composantsRound(bataille) });
}

async function ouvrirPhaseAction(channel, bataille) {
  bataille.statut = 'action';
  for (const g of bataille.groupes) g.choixAction = null;
  bataille.markModified('groupes');
  await bataille.save();

  const embed = construireEmbed(bataille,
    `💥 **Round ${bataille.round} — Phase d'ACTION.**\n`
    + 'Chaque groupe : 🎯 **Tir** (à distance, dans son arc frontal, ligne de vue permettant), '
    + '⚔️ **Corps-à-corps** (au contact ; bonifié par une charge et par une attaque de flanc/dos), '
    + 'ou 🛡️ **Défensive** (n\'attaque pas, encaisse moins).\n'
    + '🎯 Les **canons** débarqués avec un groupe (à sa création) renforcent automatiquement son **tir** '
    + '(surtout contre une garnison retranchée) — il suffit de choisir Tir avec ce groupe.');
  return channel.send({ ...attacherCarte(embed, bataille), components: composantsRound(bataille) });
}

// ------------------------------------------------------------------
// PRISE D'ORDRES (menus éphémères par commandant)
// ------------------------------------------------------------------

// La GARNISON (groupe estFort) est commandée par le gouverneur de la colonie
// assiégée — c'est lui, ou un MJ, qui fait jouer les défenseurs, exactement
// comme il les a placés au déploiement (voir peutCommanderDeploiement). Elle
// n'est donc plus exclue de la prise d'ordres : autoActionFort ne sert plus que
// de FILET quand personne ne l'ordonne (gouverneur absent, poste vacant), pour
// que la bataille ne se bloque jamais — voir resoudrePhaseAction.
function commandeLeGroupe(g, userId, estMj = false) {
  return g.capitaineId === userId || (g.estFort && estMj);
}

function groupeDuJoueur(bataille, grpId, userId, estMj = false) {
  const g = bataille.groupes.id(grpId);
  if (!g || g.enDeroute || !commandeLeGroupe(g, userId, estMj) || effectifGroupe(g) <= 0) return null;
  return g;
}

// Groupes du joueur qui attendent encore un ordre pour la phase en cours. Un
// groupe EN DÉROUTE est exclu : il fuit tout seul, on ne lui donne pas d'ordre.
function groupesAOrdonner(bataille, userId, estMj = false) {
  const champ = bataille.statut === 'mouvement' ? 'choixMouvement' : 'choixAction';
  return bataille.groupes.filter(g => !g.enDeroute && commandeLeGroupe(g, userId, estMj) && effectifGroupe(g) > 0 && !g[champ]);
}

// Tous les groupes ont-ils un ordre ? La garnison en est exclue : son
// gouverneur PEUT l'ordonner, mais on n'attend pas après lui — le filet
// autoActionFort prend le relais à la résolution, sinon un gouverneur absent
// figerait la bataille pour tout le monde.
function tousOrdonnes(bataille) {
  const champ = bataille.statut === 'mouvement' ? 'choixMouvement' : 'choixAction';
  return bataille.groupes.filter(g => !g.estFort && !g.enDeroute && effectifGroupe(g) > 0).every(g => g[champ]);
}

function menuSelectionGroupe(bataille, userId, entete = '', estMj = false) {
  const restants = groupesAOrdonner(bataille, userId, estMj);
  if (restants.length === 0) {
    return { content: `${entete}${entete ? '\n' : ''}✅ Tous vos groupes ont un ordre. En attente des autres commandants.`, components: [] };
  }
  const select = new StringSelectMenuBuilder()
    .setCustomId(`batailleterrestre_grpsel|${bataille._id}`)
    .setPlaceholder('Quel groupe voulez-vous ordonner ?')
    .addOptions(restants.map(g => ({ label: `${g.estFort ? '🏰' : g.type === 'artillerie' ? '🎯' : '🚶'} ${g.nom} (${effectifGroupe(g)} h.)`, value: g._id.toString() })));
  return {
    content: `${entete}${entete ? '\n' : ''}Choisissez un groupe à ordonner (${restants.length} en attente) :`,
    components: [new ActionRowBuilder().addComponents(select)]
  };
}

async function handleOrdresButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_ordres_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estEnCombat(bataille)) return interaction.reply({ content: '❌ Ce combat n\'est pas en cours.', flags: 64 });
  if (!bataille.groupes.some(g => g.capitaineId === interaction.user.id && effectifGroupe(g) > 0)) {
    return interaction.reply({ content: '❌ Vous ne commandez aucun groupe encore au combat.', flags: 64 });
  }
  return interaction.reply({ ...menuSelectionGroupe(bataille, interaction.user.id, '', estMJ(interaction)), flags: 64 });
}

// « Passer » : applique l'ordre NEUTRE de la phase (immobile / défensive) à tous
// les groupes du joueur encore en attente d'ordre, d'un seul clic. Écriture
// atomique (arrayFilters), ne touche PAS les groupes déjà ordonnés.
async function handlePasserButton(interaction) {
  const battleId = interaction.customId.replace('batailleterrestre_passer_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estEnCombat(bataille)) return interaction.reply({ content: '❌ Ce combat n\'est pas en cours.', flags: 64 });
  if (groupesAOrdonner(bataille, interaction.user.id, estMJ(interaction)).length === 0) {
    return interaction.reply({ content: 'ℹ️ Vous n\'avez aucun groupe en attente d\'ordre.', flags: 64 });
  }

  const enMouvement = bataille.statut === 'mouvement';
  const champ = enMouvement ? 'choixMouvement' : 'choixAction';
  const valeur = enMouvement ? { type: 'immobile' } : { type: 'defensive' };
  await BatailleTerrestre.updateOne(
    { _id: battleId, statut: bataille.statut },
    { $set: { [`groupes.$[g].${champ}`]: valeur } },
    // La garnison n'est plus exclue : son gouverneur la commande comme le reste
    // de ses unités (voir commandeLeGroupe), donc « tout tenir » la couvre aussi.
    { arrayFilters: [{ 'g.capitaineId': interaction.user.id, 'g.enDeroute': { $ne: true }, [`g.${champ}`]: { $eq: null } }] }
  );

  const maj = await BatailleTerrestre.findById(battleId);
  if (!maj || !estEnCombat(maj)) return interaction.reply({ content: '❌ La phase est déjà résolue.', flags: 64 });
  const libelle = enMouvement ? '✋ Vos groupes tiennent leur position.' : '🛡️ Vos groupes se mettent en défensive.';
  if (tousOrdonnes(maj)) {
    await interaction.reply({ content: `${libelle}\n✅ Tous les ordres sont donnés — résolution...`, flags: 64 });
    return resoudrePhase(interaction.channel, maj);
  }
  return interaction.reply({ content: `${libelle} En attente des autres commandants.`, flags: 64 });
}

// Menu d'ordres d'UN groupe, selon la phase.
function menuOrdreGroupe(bataille, g) {
  const bId = bataille._id;
  if (bataille.statut === 'mouvement') {
    const boutonsMv = [
      new ButtonBuilder().setCustomId(`batailleterrestre_mvpivoter|${bId}|${g._id}`).setLabel('🧭 Pivoter').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`batailleterrestre_mvavancer|${bId}|${g._id}`).setLabel('🚶 Avancer').setStyle(ButtonStyle.Secondary)
    ];
    // L'artillerie ne charge pas (voir paramsMouvement).
    if (g.type !== 'artillerie') {
      boutonsMv.push(new ButtonBuilder().setCustomId(`batailleterrestre_mvcharger|${bId}|${g._id}`).setLabel('⚡ Charger').setStyle(ButtonStyle.Danger));
    }
    boutonsMv.push(new ButtonBuilder().setCustomId(`batailleterrestre_mvimmobile|${bId}|${g._id}`).setLabel('✋ Immobile').setStyle(ButtonStyle.Secondary));
    // Formation : infanterie seulement (changer de formation coûte le round).
    if (g.type === 'infanterie') {
      boutonsMv.push(new ButtonBuilder().setCustomId(`batailleterrestre_formation|${bId}|${g._id}`).setLabel(`🔷 Formation`).setStyle(ButtonStyle.Primary));
    }
    const suffixe = g.type === 'artillerie' ? ' *(artillerie : lente, ne charge pas)*' : ` *(formation : ${gameData.BATAILLE_TERRESTRE.FORMATIONS[g.formation].label})*`;
    return {
      content: `**${g.type === 'artillerie' ? '🎯 ' : ''}${g.nom}** — quel mouvement ?${suffixe}`,
      components: [
        new ActionRowBuilder().addComponents(...boutonsMv),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`batailleterrestre_scinder|${bId}|${g._id}`).setLabel('✂️ Scinder').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`batailleterrestre_fusionner|${bId}|${g._id}`).setLabel('🔗 Fusionner').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`batailleterrestre_retraite|${bId}|${g._id}`).setLabel('🏳️ Retraite').setStyle(ButtonStyle.Secondary)
        )
      ]
    };
  }
  return {
    content: `**${g.nom}** — quelle action ?`,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`batailleterrestre_actir|${bId}|${g._id}`).setLabel('🎯 Tir').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`batailleterrestre_acmelee|${bId}|${g._id}`).setLabel('⚔️ Corps-à-corps').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`batailleterrestre_acdefensive|${bId}|${g._id}`).setLabel('🛡️ Défensive').setStyle(ButtonStyle.Success)
      )
    ]
  };
}

async function handleGroupeSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estEnCombat(bataille)) return interaction.update({ content: '❌ Ce combat n\'est pas en cours.', components: [] });
  const g = groupeDuJoueur(bataille, interaction.values[0], interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable ou pas à vous.', components: [] });
  return interaction.update(menuOrdreGroupe(bataille, g));
}

// Écrit le choix (mouvement/action) d'UN groupe par un update ATOMIQUE ciblé
// (arrayFilters sur son _id), comme la bataille navale — pour qu'un ordre écrit
// en parallèle par un autre commandant ne soit jamais écrasé par un save() sur
// un document relu obsolète. `statut` filtre la phase : renvoie null (donc « la
// phase est terminée ») si elle a été résolue entre-temps. Renvoie le document
// à jour.
async function ecrireChoixGroupe(battleId, statut, grpId, champ, valeur) {
  return BatailleTerrestre.findOneAndUpdate(
    { _id: battleId, statut },
    { $set: { [`groupes.$[g].${champ}`]: valeur } },
    { arrayFilters: [{ 'g._id': new mongoose.Types.ObjectId(grpId) }], new: true }
  );
}

// Après enregistrement d'un ordre (déjà persisté) : soit on résout la phase
// (tous les groupes de joueurs sont prêts), soit on repropose au commandant ses
// groupes restants.
async function finaliserOrdre(interaction, bataille, texte) {
  if (tousOrdonnes(bataille)) {
    await interaction.update({ content: `${texte}\n✅ Tous les ordres sont donnés — résolution...`, components: [] });
    return resoudrePhase(interaction.channel, bataille);
  }
  return interaction.update(menuSelectionGroupe(bataille, interaction.user.id, texte, estMJ(interaction)));
}

// --- Ordres de MOUVEMENT ---

// Boussole à 8 directions (repère y-bas : Est = 0°, Sud = 90°). Sert de
// références absolues pour pivoter/avancer, en plus des autres groupes.
const COMPAS = [
  ['⬆️ Nord', 270], ['↗️ Nord-Est', 315], ['➡️ Est', 0], ['↘️ Sud-Est', 45],
  ['⬇️ Sud', 90], ['↙️ Sud-Ouest', 135], ['⬅️ Ouest', 180], ['↖️ Nord-Ouest', 225]
];

function campNom(bataille, campId) {
  const c = bataille.camps.id(campId);
  return c ? c.nom : 'camp inconnu';
}

// Options de repère pour un ordre de mouvement : les 8 caps de boussole + les
// autres groupes, chacun étiqueté allié/ENNEMI + nom de son camp (pour lever
// toute confusion). `avecTutDroit` ajoute « garder le cap actuel » (avancer
// sans se réorienter).
function optionsReferences(bataille, g, { avecTutDroit }) {
  const opts = [];
  if (avecTutDroit) opts.push({ label: '⬆️ Tout droit (garder le cap actuel)', value: 'straight' });
  for (const [lbl, deg] of COMPAS) opts.push({ label: `Cap ${lbl}`, value: `abs:${deg}` });
  for (const a of bataille.groupes) {
    if (effectifGroupe(a) <= 0 || a._id.equals(g._id)) continue;
    const allie = a.campId.equals(g.campId);
    opts.push({
      label: `Vers ${a.nom} · ${campNom(bataille, a.campId)}`.slice(0, 100),
      description: allie ? '🟦 allié' : '🟥 ENNEMI',
      value: `grp:${a._id}`
    });
  }
  return opts.slice(0, 25);
}

async function handleMvPivoterButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  return interaction.update({
    content: `**${g.nom}** — pivoter sur place vers quelle direction ? (rotation large, sans avancer)`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_mvref|${battleId}|${grpId}|pivoter`).setPlaceholder('Direction…').addOptions(optionsReferences(bataille, g, { avecTutDroit: false }))
    )]
  });
}

async function handleMvAvancerButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  return interaction.update({
    content: `**${g.nom}** — avancer dans quelle direction ? (le groupe se réoriente légèrement en marchant, PUIS avance — pivot + avance d'un même ordre)`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_mvref|${battleId}|${grpId}|avancer`).setPlaceholder('Direction…').addOptions(optionsReferences(bataille, g, { avecTutDroit: true }))
    )]
  });
}

// Repère choisi pour pivoter OU avancer (le mode est dans le customId). Pivoter
// tourne sur place ; avancer se réoriente (dans la limite du pivot en marche)
// ET avance — d'où la possibilité de pivoter et avancer d'un même ordre.
async function handleMvRefSelect(interaction) {
  const [, battleId, grpId, mode] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });

  const v = interaction.values[0];
  let ref = null;
  if (v.startsWith('abs:')) ref = { type: 'absolu', degres: parseInt(v.slice(4), 10) };
  else if (v.startsWith('grp:')) ref = { type: 'vers', navireCible: v.slice(4) };
  // v === 'straight' : ref reste null (avancer tout droit).

  const choix = ref ? { type: mode, ref } : { type: mode };
  const maj = await ecrireChoixGroupe(battleId, 'mouvement', grpId, 'choixMouvement', choix);
  if (!maj) return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `${mode === 'pivoter' ? '🧭' : '🚶'} **${g.nom}** ${mode === 'pivoter' ? 'pivotera sur place' : 'avancera'}.`);
}

// --- FORMATION (infanterie) : changer de formation = l'ordre du round, le
// groupe se reforme et reste immobile ---

async function handleFormationButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  if (g.type !== 'infanterie') return interaction.update({ content: '❌ Seule l\'infanterie prend des formations.', components: [] });

  const F = gameData.BATAILLE_TERRESTRE.FORMATIONS;
  const descr = {
    ligne: 'feu max, flancs fragiles',
    colonne: 'rapide, choc, fragile aux canons',
    carre: 'défense tous azimuts, anti-charge, quasi immobile',
    tirailleurs: 'encaisse peu tir/canons, nul en mêlée'
  };
  const options = Object.keys(F).map(cle => ({
    label: F[cle].label, description: descr[cle], value: cle, default: cle === g.formation
  }));
  return interaction.update({
    content: `**${g.nom}** — adopter quelle formation ? *(se reforme ce round, sans bouger — actuelle : ${F[g.formation].label})*`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_formsel|${battleId}|${grpId}`).setPlaceholder('Formation…').addOptions(options)
    )]
  });
}

async function handleFormationSelect(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });

  const formation = interaction.values[0];
  if (!gameData.BATAILLE_TERRESTRE.FORMATIONS[formation]) return interaction.update({ content: '❌ Formation inconnue.', components: [] });
  const maj = await ecrireChoixGroupe(battleId, 'mouvement', grpId, 'choixMouvement', { type: 'formation', formation });
  if (!maj) return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `🔷 **${g.nom}** adopte la formation ${gameData.BATAILLE_TERRESTRE.FORMATIONS[formation].label} (se reforme, immobile ce round).`);
}

async function handleMvImmobileButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  const maj = await ecrireChoixGroupe(battleId, 'mouvement', grpId, 'choixMouvement', { type: 'immobile' });
  if (!maj) return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `✋ **${g.nom}** tiendra sa position.`);
}

async function handleMvChargerButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  if (g.type === 'artillerie') return interaction.update({ content: '❌ L\'artillerie ne charge pas — faites-la avancer.', components: [] });

  const ennemis = bataille.groupes.filter(a => effectifGroupe(a) > 0 && !a.campId.equals(g.campId));
  if (ennemis.length === 0) return interaction.update({ content: '❌ Aucun ennemi à charger.', components: [] });
  return interaction.update({
    content: `**${g.nom}** — quel ennemi charger ? (le groupe fonce et s'arrête au contact)`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_chgcible|${battleId}|${grpId}`).setPlaceholder('Ennemi…')
        .addOptions(ennemis.slice(0, 25).map(e => ({ label: `🟥 ${e.nom} · ${campNom(bataille, e.campId)} (${effectifGroupe(e)} h.)`.slice(0, 100), value: e._id.toString() })))
    )]
  });
}

async function handleChargerCibleSelect(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  const cible = bataille.groupes.id(interaction.values[0]);
  if (!cible) return interaction.update({ content: '❌ Cible introuvable.', components: [] });
  const maj = await ecrireChoixGroupe(battleId, 'mouvement', grpId, 'choixMouvement', { type: 'charger', cibleGroupeId: cible._id.toString() });
  if (!maj) return interaction.update({ content: '❌ Phase de mouvement terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `⚡ **${g.nom}** chargera **${cible.nom}**.`);
}

// --- Ordres d'ACTION ---

async function handleActionCibleButton(interaction, action) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'action') return interaction.update({ content: '❌ Phase d\'action terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });

  const T = gameData.BATAILLE_TERRESTRE;
  const posG = { x: g.x, y: g.y };
  const ennemis = bataille.groupes.filter(a => effectifGroupe(a) > 0 && !a.campId.equals(g.campId));

  // On ne propose QUE les cibles réellement atteignables : le tir exige d'avoir
  // l'ennemi dans son arc frontal (le « cap »), à portée, en ligne de vue ; la
  // mêlée exige le contact. Impossible de tirer sur quelqu'un qu'on ne vise pas.
  const atteignables = ennemis.filter(e => {
    const posE = { x: e.x, y: e.y };
    if (action === 'tir') {
      return distance(posG, posE) <= T.PORTEE_TIR
        && (g.estFort || dansArcTir(g.cap, posG, posE))
        && !ligneDeVueCoupee(bataille, posG, posE);
    }
    return distance(posG, posE) <= T.SEUIL_CONTACT;
  });

  if (atteignables.length === 0) {
    return interaction.update({
      content: action === 'tir'
        ? `❌ **${g.nom}** n'a aucun ennemi dans son arc de tir et à portée. Pivotez pour viser, ou rapprochez-vous — et vérifiez qu'aucun terrain ne coupe la ligne de vue.`
        : `❌ **${g.nom}** n'a aucun ennemi au contact. Avancez ou chargez pour engager le corps-à-corps.`,
      components: []
    });
  }

  const cid = action === 'tir' ? 'tircible' : 'meleecible';
  return interaction.update({
    content: `**${g.nom}** — ${action === 'tir' ? '🎯 tirer sur' : '⚔️ engager au corps-à-corps'} quel ennemi ?`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_${cid}|${battleId}|${grpId}`).setPlaceholder('Ennemi…')
        .addOptions(atteignables.slice(0, 25).map(e => ({ label: `🟥 ${e.nom} · ${campNom(bataille, e.campId)} (${effectifGroupe(e)} h.)`.slice(0, 100), value: e._id.toString() })))
    )]
  });
}

async function handleActionCibleSelect(interaction, action) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'action') return interaction.update({ content: '❌ Phase d\'action terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  const cible = bataille.groupes.id(interaction.values[0]);
  if (!cible) return interaction.update({ content: '❌ Cible introuvable.', components: [] });
  const maj = await ecrireChoixGroupe(battleId, 'action', grpId, 'choixAction', { type: action, cibleGroupeId: cible._id.toString() });
  if (!maj) return interaction.update({ content: '❌ Phase d\'action terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `${action === 'tir' ? '🎯' : '⚔️'} **${g.nom}** visera **${cible.nom}**.`);
}

async function handleAcDefensiveButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'action') return interaction.update({ content: '❌ Phase d\'action terminée.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  const maj = await ecrireChoixGroupe(battleId, 'action', grpId, 'choixAction', { type: 'defensive' });
  if (!maj) return interaction.update({ content: '❌ Phase d\'action terminée.', components: [] });
  return finaliserOrdre(interaction, maj, `🛡️ **${g.nom}** se met en défensive.`);
}

// --- RÉORGANISATION : scinder / fusionner / retraite ---

// La réorganisation (scinder/fusionner) est possible AU DÉPLOIEMENT comme en
// phase de mouvement : c'est précisément au déploiement qu'on veut composer son
// ordre de bataille (répartir l'équipage d'un navire en plusieurs détachements
// et les poser sur des cases différentes) — pas seulement une fois le combat
// engagé.
function reorganisationPossible(bataille) {
  return bataille && (bataille.statut === 'deploiement' || bataille.statut === 'mouvement');
}

async function handleScinderButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!reorganisationPossible(bataille)) return interaction.update({ content: '❌ Réorganisation possible seulement au déploiement ou en phase de mouvement.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  if (effectifGroupe(g) < 2) return interaction.update({ content: '❌ Ce groupe est trop petit pour être scindé.', components: [] });
  if (bataille.groupes.length >= MAX_GROUPES) return interaction.update({ content: `❌ Maximum ${MAX_GROUPES} groupes en jeu.`, components: [] });

  const quoi = g.type === 'artillerie' ? 'servants' : 'hommes';
  const modal = new ModalBuilder().setCustomId(`batailleterrestre_scindermodal|${battleId}|${grpId}`).setTitle(`Scinder ${g.nom}`.slice(0, 45));
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('effectif').setLabel(`${quoi} vers le nouveau groupe (max ${effectifGroupe(g) - 1})`.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(true)
  ));
  return interaction.showModal(modal);
}

async function handleScinderModalSubmit(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!reorganisationPossible(bataille)) return interaction.reply({ content: '❌ La réorganisation n\'est plus possible.', flags: 64 });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.reply({ content: '❌ Groupe introuvable.', flags: 64 });

  const nb = lireEntier(interaction.fields.getTextInputValue('effectif').trim());
  const total = effectifGroupe(g);
  if (Number.isNaN(nb) || nb < 1 || nb >= total) {
    return interaction.reply({ content: `❌ Indiquez un entier entre 1 et ${total - 1}.`, flags: 64 });
  }

  // Répartit `nb` hommes (et les canons au prorata) sur une nouvelle composition.
  const nouvelle = [];
  let restant = nb;
  const actives = g.composition.filter(c => c.effectif > 0);
  actives.forEach((c, i) => {
    const part = i === actives.length - 1 ? restant : Math.min(c.effectif, Math.round(nb * c.effectif / total));
    const men = Math.max(0, Math.min(part, c.effectif, restant));
    restant -= men;
    const canons = { quatre: 0, douze: 0, vingtQuatre: 0 };
    if (men > 0) for (const cal of navires.CALIBRES) canons[cal] = Math.floor((c.canons?.[cal] || 0) * men / c.effectif);
    if (men > 0) {
      nouvelle.push({ navireId: c.navireId, effectif: men, canons });
      c.effectif -= men;
      for (const cal of navires.CALIBRES) c.canons[cal] = (c.canons[cal] || 0) - canons[cal];
    }
  });
  g.composition = g.composition.filter(c => c.effectif > 0);

  // Décale le nouveau groupe sur le flanc (perpendiculaire au cap) pour que les
  // deux points ne se superposent pas sur la carte. Il hérite de la case de
  // déploiement de son groupe d'origine : au déploiement, appliquerDeploiement
  // ci-dessous recalcule ensuite les deux positions proprement (les unités
  // d'une même case étant automatiquement écartées).
  const perp = (g.cap + 90) * Math.PI / 180;
  bataille.groupes.push({
    campId: g.campId, capitaineId: g.capitaineId, type: g.type, nom: prochainNomGroupe(bataille, g.capitaineId),
    composition: nouvelle, caseDeploiement: g.caseDeploiement,
    x: g.x + Math.cos(perp) * ESPACEMENT_GROUPES, y: g.y + Math.sin(perp) * ESPACEMENT_GROUPES, cap: g.cap
  });
  const auDeploiement = bataille.statut === 'deploiement';
  if (auDeploiement) appliquerDeploiement(bataille);
  bataille.markModified('groupes');
  await bataille.save();
  return interaction.reply({
    content: `✂️ **${g.nom}** scindé — nouveau groupe de **${nb}** ${g.type === 'artillerie' ? 'servant(s)' : 'homme(s)'}. `
      + (auDeploiement
        ? 'Rouvrez « 📍 Placer mes troupes » pour lui choisir sa case.'
        : 'Rouvrez « 📋 Donner mes ordres » pour ordonner vos groupes.'),
    flags: 64
  });
}

async function handleFusionnerButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!reorganisationPossible(bataille)) return interaction.update({ content: '❌ Réorganisation possible seulement au déploiement ou en phase de mouvement.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });

  // Uniquement des groupes du MÊME TYPE : on ne mélange pas infanterie et
  // artillerie (voir le fichier d'en-tête).
  const autres = bataille.groupes.filter(a => effectifGroupe(a) > 0 && !a.estFort && a.type === g.type && a.capitaineId === interaction.user.id && a.campId.equals(g.campId) && !a._id.equals(g._id));
  if (autres.length === 0) {
    return interaction.update({ content: `❌ Aucun autre de vos groupes ${g.type === 'artillerie' ? 'd\'artillerie' : 'd\'infanterie'} avec qui fusionner (on ne mélange pas troupes et canons).`, components: [] });
  }
  return interaction.update({
    content: `**${g.nom}** — fusionner avec quel groupe ?`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_fusioncible|${battleId}|${grpId}`).setPlaceholder('Groupe…')
        .addOptions(autres.slice(0, 25).map(a => ({ label: `${a.type === 'artillerie' ? '🎯' : '🚶'} ${a.nom} (${effectifGroupe(a)} h.)`, value: a._id.toString() })))
    )]
  });
}

async function handleFusionCibleSelect(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!reorganisationPossible(bataille)) return interaction.update({ content: '❌ La réorganisation n\'est plus possible.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  const source = groupeDuJoueur(bataille, interaction.values[0], interaction.user.id, estMJ(interaction));
  if (!g || !source) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });
  if (g.type !== source.type) return interaction.update({ content: '❌ On ne fusionne pas infanterie et artillerie.', components: [] });

  // Verse la composition de `source` dans `g` (agrégée par navire), puis retire source.
  for (const c of source.composition) {
    const existant = g.composition.find(x => x.navireId.equals(c.navireId));
    if (existant) {
      existant.effectif += c.effectif;
      for (const cal of navires.CALIBRES) existant.canons[cal] = (existant.canons[cal] || 0) + (c.canons?.[cal] || 0);
    } else {
      g.composition.push({ navireId: c.navireId, effectif: c.effectif, canons: c.canons });
    }
  }
  bataille.groupes = bataille.groupes.filter(x => !x._id.equals(source._id));
  // Au déploiement il n'y a pas d'ordres à compléter : on repositionne et on
  // s'arrête là (finaliserOrdre appartient à la boucle de round).
  if (bataille.statut === 'deploiement') {
    appliquerDeploiement(bataille);
    bataille.markModified('groupes');
    await bataille.save();
    return interaction.update({
      content: `🔗 **${source.nom}** rejoint **${g.nom}**.\n*Rouvrez « 📍 Placer mes troupes » pour ajuster son placement.*`,
      components: []
    });
  }
  bataille.markModified('groupes');
  await bataille.save();
  return finaliserOrdre(interaction, bataille, `🔗 **${source.nom}** rejoint **${g.nom}**.`);
}

async function handleRetraiteButton(interaction) {
  const [, battleId, grpId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || bataille.statut !== 'mouvement') return interaction.update({ content: '❌ La retraite se décide en phase de mouvement.', components: [] });
  const g = groupeDuJoueur(bataille, grpId, interaction.user.id, estMJ(interaction));
  if (!g) return interaction.update({ content: '❌ Groupe introuvable.', components: [] });

  bataille.groupesRetires.push(g.toObject());
  bataille.groupes = bataille.groupes.filter(x => !x._id.equals(g._id));
  bataille.markModified('groupes');
  await bataille.save();
  return finaliserOrdre(interaction, bataille, `🏳️ **${g.nom}** rembarque — hors de combat.`);
}

// ------------------------------------------------------------------
// RÉSOLUTION DES PHASES
// ------------------------------------------------------------------

async function resoudrePhase(channel, bataille) {
  if (bataille.statut === 'mouvement') {
    const lignes = resoudrePhaseMouvement(bataille);
    bataille.markModified('groupes');
    await bataille.save();
    const embed = construireEmbed(bataille, `**Round ${bataille.round} — Mouvements**\n${lignes.join('\n') || '_Personne ne bouge._'}`);
    await channel.send(attacherCarte(embed, bataille));
    return ouvrirPhaseAction(channel, bataille);
  }

  const lignes = resoudrePhaseAction(bataille);
  bataille.influences = bataille.influences.filter(i => i.permanent);
  bataille.markModified('groupes');
  await bataille.save();

  const embed = construireEmbed(bataille, `**Round ${bataille.round} — Combat**\n${lignes.join('\n') || '_Rien ne s\'est passé._'}`);
  await channel.send(attacherCarte(embed, bataille));

  // Victoire quand il ne reste qu'un camp COMBATTANT (une armée entièrement en
  // déroute a perdu sans être anéantie). Il n'y a PLUS de fin automatique par
  // "rupture de contact" : une bataille où personne ne s'approche continue tant
  // qu'un MJ ne la clôture pas (bouton 🛑) — c'est un choix de jeu assumé.
  const combattants = campsCombattants(bataille);
  if (combattants.length <= 1) return terminerBataille(channel, bataille, {});
  return ouvrirPhaseMouvement(channel, bataille);
}

// Paramètres de mouvement selon le TYPE de groupe : l'artillerie est lente,
// pivote peu et ne charge jamais (voir gameData.BATAILLE_TERRESTRE).
function paramsMouvement(g) {
  const T = gameData.BATAILLE_TERRESTRE;
  if (g.type === 'artillerie') {
    return { vitesseAvance: T.VITESSE_AVANCE_ARTILLERIE, pivotSurPlace: T.TAUX_PIVOT_ARTILLERIE_SUR_PLACE, pivotMouvement: T.TAUX_PIVOT_ARTILLERIE_EN_MOUVEMENT, peutCharger: false };
  }
  return { vitesseAvance: T.VITESSE_AVANCE, pivotSurPlace: T.TAUX_PIVOT_SUR_PLACE, pivotMouvement: T.TAUX_PIVOT_EN_MOUVEMENT, peutCharger: true };
}

// PHASE MOUVEMENT — pivoter (sur place) / avancer (pivot léger + déplacement) /
// charger (fonce au contact). Références lues sur un instantané des positions
// de DÉBUT de phase (comme le naval, pour rester simultané).
function resoudrePhaseMouvement(bataille) {
  const T = gameData.BATAILLE_TERRESTRE;
  const lignes = [];
  const positions = new Map(bataille.groupes.map(g => [g._id.toString(), { x: g.x, y: g.y }]));
  const parId = new Map(bataille.groupes.map(g => [g._id.toString(), g]));
  const traite = new Set();

  for (const g of bataille.groupes) g.aCharge = false;

  // 0) DÉROUTE : les groupes qui ont rompu fuient tout seuls, en tournant le dos
  // à l'ennemi le plus proche, à VITESSE_DEROUTE — aucun ordre joueur ne les
  // concerne (ils sont exclus de la prise d'ordres).
  for (const g of bataille.groupes) {
    if (effectifGroupe(g) <= 0 || !g.enDeroute) continue;
    const proche = ennemiLePlusProche(bataille, g);
    if (proche) {
      const versEnnemi = navires.bearingDegres({ x: g.x, y: g.y }, { x: proche.groupe.x, y: proche.groupe.y });
      if (versEnnemi !== null) g.cap = navires.normaliserAngle(versEnnemi + 180);
    }
    const r = avancerAvecTerrain({ x: g.x, y: g.y }, g.cap, T.VITESSE_DEROUTE, bataille.terrain);
    g.x = r.x; g.y = r.y;
    g.choixMouvement = null;
    traite.add(g._id.toString());
    lignes.push(`🏳️ **${g.nom}** fuit en déroute !`);
  }

  // 1) CHARGES MUTUELLES : deux groupes qui se chargent l'un l'autre ne se
  // traversent pas — ils se rencontrent AU CONTACT, de part et d'autre du
  // milieu de leur écart de départ, chacun tourné vers l'autre.
  for (const g of bataille.groupes) {
    if (effectifGroupe(g) <= 0 || g.estFort || traite.has(g._id.toString())) continue;
    const ch = g.choixMouvement;
    if (!ch || ch.type !== 'charger') continue;
    const cible = parId.get(ch.cibleGroupeId);
    if (!cible || effectifGroupe(cible) <= 0 || traite.has(cible._id.toString())) continue;
    const chC = cible.choixMouvement;
    if (!chC || chC.type !== 'charger' || chC.cibleGroupeId !== g._id.toString()) continue;

    const A = positions.get(g._id.toString());
    const B = positions.get(cible._id.toString());
    const brg = navires.bearingDegres(A, B);
    if (brg === null) { traite.add(g._id.toString()); traite.add(cible._id.toString()); continue; }
    const mx = (A.x + B.x) / 2;
    const my = (A.y + B.y) / 2;
    const rad = brg * Math.PI / 180;
    const demi = (T.SEUIL_CONTACT * 0.9) / 2;
    g.x = mx - Math.cos(rad) * demi; g.y = my - Math.sin(rad) * demi; g.cap = brg;
    cible.x = mx + Math.cos(rad) * demi; cible.y = my + Math.sin(rad) * demi; cible.cap = navires.normaliserAngle(brg + 180);
    g.aCharge = true; cible.aCharge = true;
    g.choixMouvement = null; cible.choixMouvement = null;
    traite.add(g._id.toString()); traite.add(cible._id.toString());
    lignes.push(`⚡ **${g.nom}** et **${cible.nom}** se ruent l'un sur l'autre — contact !`);
  }

  // 2) Ordres individuels.
  for (const g of bataille.groupes) {
    if (effectifGroupe(g) <= 0 || traite.has(g._id.toString())) continue;
    // La GARNISON n'est plus figée d'office : son gouverneur peut la faire
    // manœuvrer (sortie hors des murs, redéploiement d'un flanc à l'autre). Sans
    // ordre elle ne bouge simplement pas — un fort ne s'agite pas tout seul.
    if (g.estFort && !g.choixMouvement) { g.choixMouvement = null; continue; }

    const p = paramsMouvement(g);
    let ch = g.choixMouvement || { type: 'immobile' };
    // Garde-fou : une artillerie ne charge jamais (bloqué en amont, mais au cas
    // où un ordre traînerait) — on la fait simplement avancer vers la cible.
    if (ch.type === 'charger' && !p.peutCharger) ch = { type: 'avancer', ref: { type: 'vers', navireCible: ch.cibleGroupeId } };

    // La formation module la vitesse (le carré rampe, la colonne fonce).
    const vitesseFormation = formationDe(g).vitesse;

    if (ch.type === 'formation') {
      // Se reformer coûte le round : on change de formation et on reste sur place.
      if (gameData.BATAILLE_TERRESTRE.FORMATIONS[ch.formation]) g.formation = ch.formation;
      lignes.push(`🔷 **${g.nom}** adopte la formation ${gameData.BATAILLE_TERRESTRE.FORMATIONS[g.formation].label}.`);
    } else if (ch.type === 'pivoter') {
      // Rotation, sur place (sans avancer).
      g.cap = navires.calculerNouveauCap(g.cap, ch.ref, { x: g.x, y: g.y }, positions, p.pivotSurPlace);
      lignes.push(`🧭 **${g.nom}** se réoriente.`);
    } else if (ch.type === 'avancer') {
      // Réorientation LÉGÈRE en marche (ch.ref facultatif) PUIS déplacement :
      // pivoter et avancer d'un même ordre.
      if (ch.ref) g.cap = navires.calculerNouveauCap(g.cap, ch.ref, { x: g.x, y: g.y }, positions, p.pivotMouvement);
      const r = avancerAvecTerrain({ x: g.x, y: g.y }, g.cap, p.vitesseAvance * vitesseFormation, bataille.terrain);
      g.x = r.x; g.y = r.y;
      lignes.push(`🚶 **${g.nom}** avance.`);
    } else if (ch.type === 'charger') {
      const cible = parId.get(ch.cibleGroupeId);
      if (cible && effectifGroupe(cible) > 0) {
        const cpos = positions.get(cible._id.toString());
        g.cap = navires.calculerNouveauCap(g.cap, { type: 'vers', navireCible: cible._id }, { x: g.x, y: g.y }, positions, p.pivotSurPlace);
        // S'arrête AU CONTACT de la cible plutôt que de la traverser : au plus
        // VITESSE_CHARGE, mais jamais au point de dépasser la ligne de contact.
        const d = distance({ x: g.x, y: g.y }, cpos);
        const pas = Math.min(T.VITESSE_CHARGE * vitesseFormation, Math.max(0, d - T.SEUIL_CONTACT * 0.9));
        const r = avancerAvecTerrain({ x: g.x, y: g.y }, g.cap, pas, bataille.terrain);
        g.x = r.x; g.y = r.y;
        g.aCharge = pas > 0 && !r.chargeCoupee;
        lignes.push(`⚡ **${g.nom}** charge **${cible.nom}**${r.chargeCoupee ? ' (charge brisée par le terrain)' : ''}.`);
      }
    }
    g.choixMouvement = null;
  }
  return lignes;
}

function puissanceCanonsTir(attaquant, cible) {
  const T = gameData.BATAILLE_TERRESTRE;
  const canons = canonsGroupe(attaquant);
  const base = navires.CALIBRES.reduce((s, cal) => s + canons[cal] * T.PUISSANCE_CANON_SIEGE[cal], 0);
  return base * (cible.estFort ? T.BONUS_CANONS_VS_GARNISON : 1);
}

// Action auto d'un Fort : mêlée sur l'ennemi au contact le plus proche, sinon
// tir sur l'ennemi à portée le plus proche, sinon défensive.
function autoActionFort(bataille, fort) {
  const T = gameData.BATAILLE_TERRESTRE;
  const ennemis = bataille.groupes.filter(g => effectifGroupe(g) > 0 && !g.campId.equals(fort.campId))
    .map(g => ({ g, d: distance({ x: fort.x, y: fort.y }, { x: g.x, y: g.y }) }))
    .sort((a, b) => a.d - b.d);
  const contact = ennemis.find(e => e.d <= T.SEUIL_CONTACT);
  if (contact) return { type: 'melee', cibleGroupeId: contact.g._id.toString() };
  const portee = ennemis.find(e => e.d <= T.PORTEE_TIR);
  if (portee) return { type: 'tir', cibleGroupeId: portee.g._id.toString() };
  return { type: 'defensive' };
}

// Multiplicateurs d'ÉTAT DE MORAL : un groupe ébranlé/vacillant frappe moins ;
// vacillant/en déroute encaisse plus (le Fort, sans moral, n'est pas affecté).
function penaliteAttaqueMoral(g) {
  const T = gameData.BATAILLE_TERRESTRE;
  const e = etatMoral(g);
  if (e === 'ebranle') return T.ETAT_EBRANLE_ATTAQUE;
  if (e === 'vacillant') return T.ETAT_VACILLANT_ATTAQUE;
  return 1;
}
function penaliteDefenseMoral(g) {
  const T = gameData.BATAILLE_TERRESTRE;
  if (g.enDeroute) return T.DEROUTE_PERTES_SUBIES;
  if (etatMoral(g) === 'vacillant') return T.ETAT_VACILLANT_PERTES_SUBIES;
  return 1;
}

// PHASE ACTION — tir / mêlée / défensive, simultanée (frappe sur l'effectif de
// DÉBUT de phase, application ensuite), PUIS mise à jour du MORAL (déroute,
// ralliement, contagion, rupture d'armée).
function resoudrePhaseAction(bataille) {
  const T = gameData.BATAILLE_TERRESTRE;
  const lignes = [];
  const debut = new Map(bataille.groupes.map(g => [g._id.toString(), effectifGroupe(g)]));
  const pertes = new Map(bataille.groupes.map(g => [g._id.toString(), 0]));
  // Événements de moral accumulés par cible ce round.
  const pertesMelee = new Map(bataille.groupes.map(g => [g._id.toString(), 0]));  // subies en mêlée
  const meleeInflige = new Map(bataille.groupes.map(g => [g._id.toString(), 0])); // infligées en mêlée
  const chocMoral = new Map(bataille.groupes.map(g => [g._id.toString(), 0]));    // chocs (charge/flanc/dos/canons)

  // Ordres automatiques des Forts.
  for (const g of bataille.groupes) {
    if (g.estFort && effectifGroupe(g) > 0 && !g.choixAction) g.choixAction = autoActionFort(bataille, g);
  }

  for (const attaquant of bataille.groupes) {
    if (effectifGroupe(attaquant) <= 0 || attaquant.enDeroute) continue; // un groupe en déroute ne frappe pas
    const ch = attaquant.choixAction;
    if (!ch || ch.type === 'defensive') continue;
    const cible = bataille.groupes.id(ch.cibleGroupeId);
    if (!cible || effectifGroupe(cible) <= 0 || cible.campId.equals(attaquant.campId)) continue;

    const modAtt = modificateursCamp(bataille, attaquant.campId);
    const modCib = modificateursCamp(bataille, cible.campId);
    const effAtt = debut.get(attaquant._id.toString());
    const effCib = debut.get(cible._id.toString());
    const posA = { x: attaquant.x, y: attaquant.y };
    const posC = { x: cible.x, y: cible.y };
    const d = distance(posA, posC);
    const formAtt = formationDe(attaquant);
    const formCib = formationDe(cible);
    const cibleId = cible._id.toString();

    let puissance;
    let diviseur;
    let etiquette;
    let estMelee = false;

    if (ch.type === 'tir') {
      if (d > T.PORTEE_TIR) { lignes.push(`✗ **${attaquant.nom}** : **${cible.nom}** hors de portée de tir.`); continue; }
      if (!attaquant.estFort && !dansArcTir(attaquant.cap, posA, posC)) { lignes.push(`✗ **${attaquant.nom}** n'a pas **${cible.nom}** dans son arc de tir (pivotez d'abord).`); continue; }
      if (ligneDeVueCoupee(bataille, posA, posC)) { lignes.push(`✗ **${attaquant.nom}** : ligne de vue sur **${cible.nom}** coupée par le terrain.`); continue; }
      // `feu` de la formation multiplie le tir de mousquets (l'artillerie a une
      // formation neutre, donc feu 1.0 — ses canons ne sont pas affectés).
      puissance = (effAtt + puissanceCanonsTir(attaquant, cible)) * facteur(modAtt.attaque) * formAtt.feu * penaliteAttaqueMoral(attaquant);
      diviseur = T.DIVISEUR_TIR;
      etiquette = '🎯 tir';
    } else {
      if (d > T.SEUIL_CONTACT) { lignes.push(`✗ **${attaquant.nom}** veut le corps-à-corps mais n'est pas au contact de **${cible.nom}**.`); continue; }
      estMelee = true;
      let mult = facteur(modAtt.attaque) * bonusMeleeEn(bataille, posA) * formAtt.meleeAtk * penaliteAttaqueMoral(attaquant);
      // Une charge frappe fort — SAUF contre un carré (formation.antiCharge).
      if (attaquant.aCharge && !formCib.antiCharge) mult *= T.BONUS_CHARGE;
      // Plus de bonus de retranchement inconditionnel pour la garnison : son
      // avantage vient désormais du TERRAIN qu'elle occupe (terre-plein,
      // bastions — voir genererFortifications), via bonusMeleeEn ci-dessus.
      // Elle le perd donc naturellement si elle sort de ses murs, ce qu'un
      // multiplicateur attaché au groupe ne pouvait pas exprimer.
      // Bonus de flanc/dos — ANNULÉ contre un carré (il fait face de tous côtés).
      const rel = positionRelative(cible.cap, posC, posA);
      if (!formCib.antiCharge) {
        if (rel === 'flanc') mult *= T.BONUS_FLANC;
        else if (rel === 'dos') mult *= T.BONUS_DOS;
      }
      puissance = effAtt * mult;
      diviseur = T.DIVISEUR_MELEE;
      etiquette = `⚔️ mêlée${rel !== 'face' ? ` (${rel})` : ''}${attaquant.aCharge ? ' + charge' : ''}`;

      // Chocs de moral sur la cible : avoir été chargé, pris de flanc/dos — tout
      // cela est ANNULÉ contre un carré (il tient tête de tous côtés, sang-froid).
      if (!formCib.antiCharge) {
        if (attaquant.aCharge) chocMoral.set(cibleId, chocMoral.get(cibleId) + T.CHOC_CHARGE_RECUE);
        if (rel === 'flanc') chocMoral.set(cibleId, chocMoral.get(cibleId) + T.CHOC_FLANC);
        else if (rel === 'dos') chocMoral.set(cibleId, chocMoral.get(cibleId) + T.CHOC_DOS);
      }
    }

    const { d10, pertes: brut } = jeterPertes(puissance, effCib, diviseur, T.plafondPertesParRound);
    let recu = Math.round(brut / facteur(modCib.defense));
    if (ch.type === 'tir') {
      recu = Math.round(recu * couvertTirEn(bataille, posC));
      // Vulnérabilité de formation : dispersés (tirailleurs) encaissent moins le
      // tir/les canons ; formations denses (colonne/carré) plus les canons.
      recu = Math.round(recu * (attaquant.type === 'artillerie' ? formCib.vulnArtillerie : formCib.vulnTir));
      if (attaquant.type === 'artillerie') chocMoral.set(cibleId, chocMoral.get(cibleId) + T.MORAL_SOUS_ARTILLERIE);
    } else {
      recu = Math.round(recu * formCib.meleeDef);
    }
    if (cible.choixAction && cible.choixAction.type === 'defensive') recu = Math.round(recu * T.BONUS_DEFENSIVE);
    recu = Math.round(recu * penaliteDefenseMoral(cible));
    recu = Math.min(Math.max(0, recu), T.plafondPertesParRound, effCib);

    pertes.set(cibleId, pertes.get(cibleId) + recu);
    if (estMelee) {
      pertesMelee.set(cibleId, pertesMelee.get(cibleId) + recu);
      meleeInflige.set(attaquant._id.toString(), meleeInflige.get(attaquant._id.toString()) + recu);
    }
    lignes.push(`${etiquette} — **${attaquant.nom}** frappe **${cible.nom}** : d10(${d10}) → **${recu}** perte(s).`);
  }

  // Application des pertes.
  for (const g of bataille.groupes) {
    const p = Math.min(pertes.get(g._id.toString()), debut.get(g._id.toString()));
    if (p > 0) appliquerPertesGroupe(g, p);
    g.choixAction = null;
    g.aCharge = false;
  }

  // ── PASSE DE MORAL ── (avant l'élagage : un groupe anéanti n'a pas de moral)
  for (const g of bataille.groupes) {
    if (g.estFort || effectifGroupe(g) <= 0) continue;
    const id = g._id.toString();
    const effDebut = debut.get(id) || 0;
    const p = Math.min(pertes.get(id) || 0, effDebut);
    const pctPertes = effDebut > 0 ? (p / effDebut) * 100 : 0;

    let deltaNeg = pctPertes * T.MORAL_PAR_POURCENT_PERTES + (chocMoral.get(id) || 0);
    if ((pertesMelee.get(id) || 0) > (meleeInflige.get(id) || 0) && (pertesMelee.get(id) || 0) > 0) deltaNeg += T.MORAL_MELEE_PERDUE;
    deltaNeg *= formationDe(g).moralPerte;

    let deltaPos = 0;
    if ((meleeInflige.get(id) || 0) > (pertesMelee.get(id) || 0) && (meleeInflige.get(id) || 0) > 0) deltaPos += T.MORAL_MELEE_GAGNEE;
    // Repos : aucun combat ce round ET aucun ennemi à portée → le moral remonte.
    const proche = ennemiLePlusProche(bataille, g);
    if (p === 0 && (!proche || proche.d > T.PORTEE_TIR)) deltaPos += T.MORAL_REPOS;

    g.moral = Math.max(0, Math.min(100, g.moral - deltaNeg + deltaPos));
  }

  // ── DÉROUTE + CONTAGION ── (itéré : la panique d'un fuyard peut en entraîner
  // d'autres le même round). Le moral ne fait que baisser ici, donc ça converge.
  let encore = true;
  while (encore) {
    encore = false;
    for (const g of bataille.groupes) {
      if (g.estFort || g.enDeroute || effectifGroupe(g) <= 0) continue;
      if (g.moral > 0) continue;
      g.enDeroute = true;
      encore = true;
      lignes.push(`🏳️ **${g.nom}** ROMPT et s'enfuit !`);
      // Contagion aux alliés proches.
      for (const a of bataille.groupes) {
        if (a.estFort || a.enDeroute || effectifGroupe(a) <= 0 || !a.campId.equals(g.campId) || a._id.equals(g._id)) continue;
        if (distance({ x: g.x, y: g.y }, { x: a.x, y: a.y }) <= T.CONTAGION_RAYON) {
          a.moral = Math.max(0, a.moral - T.MORAL_CONTAGION);
        }
      }
    }
  }

  // ── RALLIEMENT ── un groupe en déroute assez loin des ennemis et remonté à
  // SEUIL_RALLIEMENT reprend le combat.
  for (const g of bataille.groupes) {
    if (!g.enDeroute || effectifGroupe(g) <= 0) continue;
    const proche = ennemiLePlusProche(bataille, g);
    if (g.moral >= T.SEUIL_RALLIEMENT && (!proche || proche.d > T.PORTEE_TIR)) {
      g.enDeroute = false;
      lignes.push(`🎺 **${g.nom}** se rallie et reprend les rangs !`);
    }
  }

  // ── RUPTURE D'ARMÉE ── un camp qui a perdu (anéantis + en déroute) au moins
  // SEUIL_RUPTURE_ARMEE de ses groupes de départ voit TOUT son reste céder.
  for (const camp of bataille.camps) {
    if (camp.groupesInitiaux <= 0) continue;
    const restants = groupesDuCamp(bataille, camp._id);
    const combattants = restants.filter(g => !g.enDeroute);
    const perdus = camp.groupesInitiaux - combattants.length;
    if (perdus / camp.groupesInitiaux < T.SEUIL_RUPTURE_ARMEE) continue;
    const aFaireRompre = combattants.filter(g => !g.estFort);
    if (aFaireRompre.length === 0) continue;
    for (const g of aFaireRompre) g.enDeroute = true;
    lignes.push(`💥 **${camp.nom}** cède ! L'armée entière rompt et se débande.`);
  }

  // Élague les groupes anéantis (effectif 0) — leurs pertes sont déjà comptées
  // dans la composition, le registre debarquements garde le total pour le débit.
  bataille.groupes = bataille.groupes.filter(g => effectifGroupe(g) > 0);
  return lignes;
}

function appliquerPertesGroupe(g, pertesTotales) {
  if (g.estFort) { g.effectifFort = Math.max(0, g.effectifFort - pertesTotales); return; }
  const actives = g.composition.filter(c => c.effectif > 0);
  const total = actives.reduce((t, c) => t + c.effectif, 0);
  if (total === 0) return;
  const aRepartir = Math.min(pertesTotales, total);
  const parts = actives.map(c => { const exact = (c.effectif / total) * aRepartir; return { c, p: Math.floor(exact), r: exact - Math.floor(exact) }; });
  let reliquat = aRepartir - parts.reduce((t, x) => t + x.p, 0);
  parts.sort((a, b) => b.r - a.r);
  for (const x of parts) { if (reliquat <= 0) break; if (x.p < x.c.effectif) { x.p += 1; reliquat -= 1; } }
  for (const x of parts) x.c.effectif = Math.max(0, x.c.effectif - x.p);
}

// ------------------------------------------------------------------
// 🗺️ TERRAIN (MJ)
// ------------------------------------------------------------------

// Garde-fou anti-surcharge. Large : un paysage généré est dense (une rivière
// traversant tout le champ fait à elle seule ~25 disques, un bois jusqu'à 6).
const MAX_TERRAIN = 140;
const RAYON_CHAMP = DISTANCE_INITIALE + 6;    // étendue du champ à peupler (~24 encablures)

function round1(v) { return Math.round(v * 10) / 10; }
function alea(min, max) { return min + Math.random() * (max - min); }
function aleaInt(min, max) { return Math.floor(alea(min, max + 1)); }

// Centres de départ des camps (même polygone que placerGroupesInitiaux) — sert
// à ne pas enterrer les zones de déploiement sous le terrain généré.
function pointsCamps(bataille) {
  const n = bataille.camps.length;
  return bataille.camps.map((_, ci) => {
    const angle = (2 * Math.PI * ci) / n;
    return { x: Math.cos(angle) * DISTANCE_INITIALE, y: Math.sin(angle) * DISTANCE_INITIALE };
  });
}

// ══════════════════════════════════════════════════════════════════
// SIÈGE — la générosité de l'enceinte suit le NIVEAU DE FORT réel de la
// colonie assiégée (gameData.BATIMENTS.fort.niveaux : Palissade, Blockhaus,
// Fort en pierre, Fort royal, Citadelle). C'est délibéré : la garnison n'a
// qu'UNE unité à manœuvrer là où l'assaillant en aligne autant qu'il a
// débarqué ; c'est donc le NIVEAU qui doit compenser POUR elle. Plus il
// est élevé : brèche plus étroite (le passage obligé de l'assaut rétrécit),
// un second mur de pierre apparaît à partir du niveau 3, des bastions
// flanquants au niveau 5, et le glacis devant la brèche (zone sans le moindre
// couvert, voir dansGlacis) s'élargit d'autant.
// ══════════════════════════════════════════════════════════════════

// ── LE PRINCIPE : les TAXES dehors, les BONUS dedans ──────────────
//
// Deux propriétés du moteur commandent toute la conception :
//
//   1. couvertTirEn/bonusMeleeEn ne s'appliquent qu'au groupe SITUÉ DANS le
//      disque. La garnison se tient au CENTRE de l'enceinte, pas sur l'anneau :
//      un mur ne la protège donc de rien par lui-même. D'où le TERRE-PLEIN, un
//      disque de couverture posé sur sa position — c'est LUI qui fait du niveau
//      de Fort une protection réelle contre le tir (et surtout contre les
//      canons de siège, qui frappent une garnison à BONUS_CANONS_VS_GARNISON).
//
//   2. Ces mêmes fonctions ne regardent PAS le camp : un décor à bonusMelee
//      profite à QUI s'y tient, assaillant compris. Tout élément qui donne un
//      bonus doit donc être hors d'atteinte — à l'intérieur de l'enceinte —,
//      jamais sur la brèche où l'assaillant va justement se planter.
//
// D'où la règle : dehors on ne pose que des TAXES (ralentit, coupeCharge,
// bloqueMouvement — inutilisables par l'assaillant, elles ne font que lui
// coûter du temps sous le feu) ; dedans, et seulement dedans, des BONUS.
//
// Chaque palier s'attaque ensuite à une force différente de l'assaillant :
//   1 Palissade      — son TEMPS (un simple détour)
//   2 Blockhaus      — son ARTILLERIE (le terre-plein couvre enfin la garnison)
//   3 Fort en pierre — son ÉLAN (deux enceintes à percer, donc deux fois le prix)
//   4 Fort royal     — sa MÊLÉE (bastions intérieurs + contrescarpe sur la brèche)
//   5 Citadelle      — sa MANŒUVRE (ravelin détaché : il faut le contourner)
//
// `abatis` : fascines/chevaux de frise semés DANS le glacis, devant la brèche.
// Ni vue ni passage bloqués — ils RALENTISSENT et brisent les charges, pile là
// où le défenseur concentre son feu. Sans eux, le glacis dégagé accélérerait
// l'assaut au lieu de le clouer.
// `fosseRalentit` : plus le fossé est creusé/inondé, plus on y patauge.
// `terreplein` : couverture de la garnison sur sa propre position (null = à
// découvert). `contrescarpe` : obstacle franchissable posé EN TRAVERS de la
// brèche — le mur a un trou, mais le trou se paie. `ravelin` : ouvrage détaché
// qui coupe le milieu de la brèche et force le détour.
const PALIERS_SIEGE = [
  { // 1 — Palissade : l'obstacle nu. Le défenseur est à découvert.
    breche: [55, 70], glacisDeg: 40, abatis: 2, fosseRalentit: 0.5,
    terreplein: null, muraille: false, bastions: false, contrescarpe: false, ravelin: false
  },
  { // 2 — Blockhaus : première plateforme, première protection contre les canons.
    breche: [45, 60], glacisDeg: 55, abatis: 3, fosseRalentit: 0.45,
    terreplein: { couvertTir: 0.75, bonusMelee: 1 },
    muraille: false, bastions: false, contrescarpe: false, ravelin: false
  },
  { // 3 — Fort en pierre : de la PROFONDEUR, deux lignes à percer.
    breche: [36, 50], glacisDeg: 70, abatis: 4, fosseRalentit: 0.35,
    terreplein: { couvertTir: 0.6, bonusMelee: 1.3 },
    muraille: true, bastions: false, contrescarpe: false, ravelin: false
  },
  { // 4 — Fort royal : FLANQUEMENT, et la brèche elle-même devient coûteuse.
    breche: [28, 40], glacisDeg: 85, abatis: 5, fosseRalentit: 0.3,
    terreplein: { couvertTir: 0.6, bonusMelee: 1.3 },
    muraille: true, bastions: true, contrescarpe: true, ravelin: false
  },
  { // 5 — Citadelle : trois lignes, dont un ouvrage détaché à réduire d'abord.
    breche: [20, 30], glacisDeg: 100, abatis: 7, fosseRalentit: 0.25,
    terreplein: { couvertTir: 0.5, bonusMelee: 2 },
    muraille: true, bastions: true, contrescarpe: true, ravelin: true
  }
];
function palierSiege(niveauFort) {
  return PALIERS_SIEGE[Math.max(1, Math.min(5, niveauFort || 1)) - 1];
}

// RAYON de l'enceinte de siège (voir genererFortifications) — croît légèrement
// avec le niveau (une citadelle occupe plus de terrain qu'une palissade).
// Dépasse la distance minimale utilisée pour bois/collines/obstacles, pour que
// rien ne pousse DANS le mur.
function rayonEnceinte(niveauFort) {
  return 8 + (Math.max(1, Math.min(5, niveauFort || 1)) - 1) * 0.8;
}

// Ouverture (en encablures, d'un centre de disque à l'autre) laissée dans la
// muraille INTÉRIEURE. Exprimée en distance et non en angle : voir la note dans
// genererFortifications — c'est ce qui garantit qu'un passage subsiste. Les
// disques qui la bordent en mangent ~3, il reste donc ~3 encablures de couloir
// réel : étroit, mais franchissable.
const OUVERTURE_MURAILLE = 6.5;

// Zones interdites pour semer du décor GÉNÉRIQUE (bois/colline/obstacle) :
// chaque camp (distance `dminCamps`), PLUS — en siège — le Fort assiégé, à la
// distance de son enceinte (voir rayonEnceinte) : sans ça, un bois pourrait
// pousser en pleine palissade.
function zonesAEviter(bataille, dminCamps, niveauFort) {
  const zones = pointsCamps(bataille).map(p => ({ p, dmin: dminCamps }));
  if (estSiege(bataille)) {
    const fort = bataille.groupes.find(g => g.estFort);
    if (fort) zones.push({ p: { x: fort.x, y: fort.y }, dmin: rayonEnceinte(niveauFort) + 3 });
  }
  return zones;
}

// Le point tombe-t-il dans le GLACIS — l'espace dégagé devant la brèche (aucun
// couvert, pour que l'assaillant n'ait nulle part où souffler avant le dernier
// assaut) ? Un secteur angulaire centré sur la direction de l'assaillant,
// juste au-delà du mur, dont la largeur suit le niveau de fortification.
function dansGlacis(fort, versAssaillant, glacisDeg, rayonMur, x, y) {
  if (!fort || !glacisDeg) return false;
  const d = Math.hypot(x - fort.x, y - fort.y);
  if (d < rayonMur || d > rayonMur + 10) return false;
  const a = Math.atan2(y - fort.y, x - fort.x);
  const delta = Math.atan2(Math.sin(a - versAssaillant), Math.cos(a - versAssaillant));
  return Math.abs(delta) < (glacisDeg * Math.PI / 180) / 2;
}

// Un point aléatoire dans le champ, à l'écart de toutes les `zones` (voir
// zonesAEviter) et — si fourni — hors d'un secteur d'exclusion (le glacis d'un
// siège, voir dansGlacis) — plusieurs essais, repli vers le centre si on n'y
// arrive pas.
function pointCoherent(zones, exclusionSecteur = null) {
  for (let k = 0; k < 25; k++) {
    const ang = alea(0, 2 * Math.PI);
    const rad = alea(3, RAYON_CHAMP - 3);
    const p = { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad };
    if (!zones.every(z => Math.hypot(p.x - z.p.x, p.y - z.p.y) >= z.dmin)) continue;
    if (exclusionSecteur && exclusionSecteur(p)) continue;
    return p;
  }
  return { x: alea(-8, 8), y: alea(-8, 8) };
}

// Deux décors peuvent-ils SE CHEVAUCHER ? Un paysage crédible n'empile pas
// n'importe quoi : une colline ne pousse pas au milieu d'une rivière.
//   - OBSTACLE (rochers, ruines) : partout — c'est du relief ponctuel qui se
//     pose aussi bien dans un bois, sur une pente ou dans un lit de rivière ;
//   - RIVIÈRE ∩ FORÊT : oui — un cours d'eau qui traverse un bois est naturel ;
//   - MÊME TYPE : oui — c'est ainsi que sont bâtis les massifs (un bois est un
//     amas de disques, une rivière une chaîne de disques) ;
//   - tout le reste (colline ∩ rivière, colline ∩ forêt) : interdit.
function peutChevaucher(a, b) {
  if (a === 'obstacle' || b === 'obstacle') return true;
  if (a === b) return true;
  const paire = [a, b].sort().join('|');
  return paire === 'foret|riviere';
}

// Marge de sécurité entre deux décors incompatibles. Elle absorbe l'ARRONDI à
// la décimale appliqué en poussant l'élément (jusqu'à 0.05 par rayon et par
// coordonnée) : sans elle, un placement validé de justesse sur les valeurs
// exactes pouvait basculer en léger chevauchement une fois arrondi. Elle laisse
// aussi respirer le rendu — une colline collée à une berge se lit mal.
const MARGE_DECOR = 0.4;

// Un disque candidat entre-t-il en conflit avec ce qui est DÉJÀ posé ?
function placementLibre(elements, type, x, y, rayon) {
  return !elements.some(e =>
    Math.hypot(e.x - x, e.y - y) < e.rayon + rayon + MARGE_DECOR && !peutChevaucher(e.type, type)
  );
}

// Anneau de FORTIFICATIONS de siège autour du Fort assiégé : une PALISSADE
// (décor personnalisé, effets = un mur — bloque tout, y compris la vue) sur la
// majeure partie du pourtour, percée d'une BRÈCHE ouverte face au camp
// ASSAILLANT (camps[0]) — le passage obligé de tout assaut frontal, pas un
// hasard de génération. Un FOSSÉ (ralentit, coupe les charges, mais ne bloque
// ni la vue ni le passage — on descend et on remonte) longe l'intérieur de la
// palissade, hors brèche lui aussi. N'existe qu'en siège (voir genererPaysage) ;
// zonesAEviter réserve déjà tout ce rayon, rien d'autre ne peut y avoir poussé.
//
// Plus le NIVEAU DE FORT (voir palierSiege) est élevé, plus l'assaillant paie
// cher : brèche plus étroite, second rempart de pierre à partir du niveau 3
// (sa propre brèche, plus étroite encore, alignée sur la même direction — il
// faut passer les DEUX), bastions flanquants au niveau 5 (couvrent l'entrée de
// la brèche extérieure d'un bonus de mêlée pour le défenseur).
function genererFortifications(bataille, elements, fort, niveauFort) {
  const palier = palierSiege(niveauFort);
  const assaillant = pointsCamps(bataille)[0];
  const versAssaillant = Math.atan2(assaillant.y - fort.y, assaillant.x - fort.x);
  const rayonMur = rayonEnceinte(niveauFort);
  const largeurBreche = alea(palier.breche[0], palier.breche[1]) * Math.PI / 180;
  const nSegments = 16;

  const dansSecteur = (angle, largeur) => {
    const delta = Math.atan2(Math.sin(angle - versAssaillant), Math.cos(angle - versAssaillant));
    return Math.abs(delta) < largeur / 2;
  };
  const anneau = (rayon, rayonDisque, largeur, emoji, label, couleur, effets) => {
    for (let i = 0; i < nSegments; i++) {
      const a = (2 * Math.PI * i) / nSegments;
      if (dansSecteur(a, largeur)) continue;
      elements.push({
        x: round1(fort.x + Math.cos(a) * rayon), y: round1(fort.y + Math.sin(a) * rayon),
        rayon: round1(alea(rayonDisque[0], rayonDisque[1])), emoji, label, couleur, effets
      });
    }
  };

  const pousserOuvrage = (a, d, rayonDisque, emoji, label, couleur, effets) => {
    elements.push({
      x: round1(fort.x + Math.cos(a) * d), y: round1(fort.y + Math.sin(a) * d),
      rayon: round1(alea(rayonDisque[0], rayonDisque[1])), emoji, label, couleur, effets
    });
  };

  // ── L'ENCEINTE (toujours présente) ──────────────────────────────
  anneau(rayonMur, [1.7, 2.3], largeurBreche, '🪵', 'Palissade', '#6b4a2f',
    { bloqueVue: true, bloqueMouvement: true, coupeCharge: true, couvertTir: 1, ralentit: 1, bonusMelee: 1 });
  anneau(rayonMur - 2.8, [1.8, 2.4], largeurBreche, '🕳️', 'Fossé', '#4a3b28',
    { bloqueVue: false, bloqueMouvement: false, coupeCharge: true, couvertTir: 1, ralentit: palier.fosseRalentit, bonusMelee: 1 });

  // ── DEDANS : le TERRE-PLEIN, seule vraie protection de la garnison ──
  // Posé sur la position du Fort au moment de la génération. C'est la pièce
  // maîtresse du dispositif : sans lui, tout le reste ne fait que gêner
  // l'assaillant sans jamais couvrir le défenseur (voir la note sur
  // couvertTirEn en tête de PALIERS_SIEGE). Corollaire voulu : une garnison qui
  // SORT de ses murs laisse sa couverture derrière elle — c'est ce qui remplace
  // l'ancien bonus de retranchement inconditionnel.
  if (palier.terreplein) {
    elements.push({
      x: round1(fort.x), y: round1(fort.y), rayon: round1(alea(3.6, 4.4)),
      emoji: '🛡️', label: 'Terre-plein', couleur: '#6d6047',
      effets: {
        bloqueVue: false, bloqueMouvement: false, coupeCharge: true,
        couvertTir: palier.terreplein.couvertTir, ralentit: 1, bonusMelee: palier.terreplein.bonusMelee
      }
    });
  }

  // ── DEDANS : seconde enceinte de PIERRE (niveau 3+) ─────────────
  // Sa brèche est plus étroite que l'extérieure et alignée dessus : l'assaut
  // qui a franchi la première se retrouve devant une seconde, en entonnoir.
  //
  // ⚠️ Sa largeur se calcule en OUVERTURE LINÉAIRE, pas en angle. Un même angle
  // ne vaut pas la même chose sur deux cercles : à ce rayon-là (moitié de celui
  // du mur extérieur), reprendre l'angle de la brèche extérieure donnait un
  // passage de quelques dixièmes d'encablure — refermé net par les deux disques
  // qui le bordent. La place devenait littéralement imprenable, et comme
  // avancerAvecTerrain s'arrête devant un bloqueMouvement sans contourner,
  // l'assaut se figeait jusqu'à la rupture de contact. On vise donc une
  // ouverture en encablures, convertie en angle pour ce rayon précis.
  if (palier.muraille) {
    const rayonInterieur = rayonMur - 5.2;
    const largeurInterieure = Math.min(Math.PI, OUVERTURE_MURAILLE / rayonInterieur);
    anneau(rayonInterieur, [1.5, 1.9], largeurInterieure, '🧱', 'Muraille de pierre', '#8a8a8a',
      { bloqueVue: true, bloqueMouvement: true, coupeCharge: true, couvertTir: 1, ralentit: 1, bonusMelee: 1.5 });
  }

  // ── DEDANS : BASTIONS du réduit (niveau 4+) ─────────────────────
  // Placés DERRIÈRE la muraille intérieure (rayonMur - 7.2, contre 5.2 pour la
  // muraille), accolés au terre-plein : ils forment avec lui le réduit central,
  // le dernier carré. Deux raisons de ne PAS les mettre sur la brèche comme
  // avant : bonusMeleeEn ignore le camp, donc l'assaillant qui s'y installait
  // retournait leur bonus contre la garnison ; et celle-ci étant une unité
  // UNIQUE, elle ne peut de toute façon pas tenir deux ouvrages écartés — mieux
  // vaut renforcer le seul endroit où elle se tient vraiment. Ils décalent
  // légèrement vers la brèche : au gouverneur d'avancer sa garnison s'il veut
  // ce supplément de mordant, au prix de s'exposer davantage.
  if (palier.bastions) {
    for (const signe of [-1, 1]) {
      pousserOuvrage(versAssaillant + signe * 0.55, Math.max(2.5, rayonMur - 7.2), [1.7, 2.1],
        '🏯', 'Bastion', '#5c5c5c',
        { bloqueVue: false, bloqueMouvement: false, coupeCharge: true, couvertTir: 0.55, ralentit: 1, bonusMelee: 1.8 });
    }
  }

  // ── DEHORS : CONTRESCARPE en travers de la brèche (niveau 4+) ───
  // Le mur a un trou : voici ce qui le défend. Franchissable (sinon la place
  // serait imprenable) mais lent et sans élan — et comme elle ne donne aucun
  // bonus, l'assaillant n'a rien à y gagner en s'y arrêtant.
  if (palier.contrescarpe) {
    const nSegmentsBreche = 5;
    for (let i = 0; i < nSegmentsBreche; i++) {
      const a = versAssaillant - largeurBreche / 2 + (largeurBreche * i) / (nSegmentsBreche - 1);
      pousserOuvrage(a, rayonMur + 2.2, [1.5, 1.9], '⛏️', 'Contrescarpe', '#5f5340',
        { bloqueVue: false, bloqueMouvement: false, coupeCharge: true, couvertTir: 1, ralentit: 0.45, bonusMelee: 1 });
    }
  }

  // ── DEHORS : RAVELIN détaché (niveau 5) ─────────────────────────
  // Ouvrage plein, planté au MILIEU du glacis face à la brèche. Il ne ferme pas
  // le passage — il en occupe le centre, ce qui oblige à le contourner par les
  // bords, allonge le trajet sous le feu et casse l'assaut frontal en deux.
  // Il ne couvre que le tiers central de la brèche : les côtés restent ouverts,
  // sans quoi la place deviendrait inatteignable et la bataille s'arrêterait en
  // rupture de contact (voir ROUNDS_RUPTURE_CONTACT).
  if (palier.ravelin) {
    const nSegmentsRavelin = 3;
    const ouverture = largeurBreche / 3;
    for (let i = 0; i < nSegmentsRavelin; i++) {
      const a = versAssaillant - ouverture / 2 + (ouverture * i) / (nSegmentsRavelin - 1);
      pousserOuvrage(a, rayonMur + 5, [1.6, 2], '🔺', 'Ravelin', '#7d7365',
        { bloqueVue: true, bloqueMouvement: true, coupeCharge: true, couvertTir: 1, ralentit: 1, bonusMelee: 1 });
    }
  }

  // ── DEHORS : ABATIS devant la BRÈCHE ────────────────────────────
  // Ni vue ni passage bloqués — l'assaillant les franchit, mais lentement et
  // sans élan, à découvert, sous le feu de la garnison. C'est ce qui transforme
  // l'espace dégagé en piège plutôt qu'en boulevard.
  //
  // Semés dans le cône de la BRÈCHE (légèrement débordé), et non dans tout le
  // glacis : la brèche est le seul passage, c'est donc le seul endroit où un
  // obstacle coûte quelque chose. Les répartir sur tout le glacis les diluait —
  // et pire, un glacis PLUS large aux hauts niveaux les éparpillait davantage,
  // si bien que monter en fortification pouvait alléger le trajet réel.
  for (let i = 0; i < (palier.abatis || 0); i++) {
    const a = versAssaillant + alea(-1, 1) * (largeurBreche / 2) * 1.2;
    pousserOuvrage(a, rayonMur + alea(1.5, 8), [1.4, 2.2], '🥢', 'Abatis', '#7a6242',
      { bloqueVue: false, bloqueMouvement: false, coupeCharge: true, couvertTir: 1, ralentit: 0.4, bonusMelee: 1 });
  }
}

// Génère un PAYSAGE cohérent (éléments preset) : des bois généreux (amas de
// disques), des collines, des éboulis d'obstacles groupés, et — hors siège —
// une rivière qui traverse tout le champ d'un bord à l'autre (~60 %). En SIÈGE,
// la rivière est désactivée (l'enceinte du Fort en tient lieu de « obstacle
// d'eau », et une rivière au tracé aléatoire n'a aucune raison de composer avec
// une palissade) et un anneau de fortifications (voir genererFortifications)
// entoure le Fort, avec une brèche face à l'assaillant.
//
// L'ORDRE de génération porte la contrainte : on pose d'abord les éléments
// structurants et permissifs (rivière, puis bois — qui peuvent se traverser),
// ensuite les collines qui doivent éviter les deux, enfin les obstacles qui ne
// gênent personne, et pour finir les fortifications de siège (zonesAEviter
// réserve déjà leur emplacement pour tout le reste). Une colline qui ne trouve
// pas sa place est simplement abandonnée plutôt que forcée sur un emplacement
// incohérent.
//
// En SIÈGE, `niveauFort` (1-5, voir palierSiege) est calculé tôt : au-delà de
// la taille de l'enceinte elle-même, il ouvre un GLACIS devant la brèche
// (dansGlacis) où bois/collines ne peuvent pas pousser — plus le Fort est
// fortifié, plus l'assaillant traverse à découvert avant d'atteindre le mur.
function genererPaysage(bataille, niveauFort = 1) {
  const TERRAINS = gameData.BATAILLE_TERRESTRE.TERRAINS;
  const siege = estSiege(bataille);
  const elements = [];
  const pousser = (type, x, y, rayon) => elements.push({ type, x: round1(x), y: round1(y), rayon: round1(rayon), label: TERRAINS[type].label });

  let fort = null, versAssaillant = 0, exclusionGlacis = null;
  if (siege) {
    fort = bataille.groupes.find(g => g.estFort);
    if (fort) {
      const assaillant = pointsCamps(bataille)[0];
      versAssaillant = Math.atan2(assaillant.y - fort.y, assaillant.x - fort.x);
      const palier = palierSiege(niveauFort);
      const rayonMur = rayonEnceinte(niveauFort);
      exclusionGlacis = p => dansGlacis(fort, versAssaillant, palier.glacisDeg, rayonMur, p.x, p.y);
    }
  }

  // 1) RIVIÈRE — hors siège seulement : chaîne de disques d'un BORD À L'AUTRE
  // du champ (aucun disque n'est écarté : elle doit sortir du cadre, pas
  // s'arrêter en plein pré).
  if (!siege && Math.random() < 0.6) {
    const angle = alea(0, Math.PI);
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    const px = -ny;
    const py = nx;                 // perpendiculaire, pour le décalage/méandre
    const offset = alea(-5, 5);
    const rayon = alea(2.4, 3.2);
    // Assez longue pour DÉBORDER franchement du cadre dessiné, quel que soit le
    // zoom retenu : la carte s'ajuste au contenu (voir
    // utils/carteBatailleTerrestre.js#calculerTransform, qui exclut justement
    // les rivières de ce calcul), et une longueur juste supérieure au champ
    // laissait la rivière s'arrêter dans l'image dès que la vue dézoomait un
    // peu. On préfère largement trop long — le surplus est simplement rogné par
    // le bord.
    const longueur = RAYON_CHAMP * 5;
    const nDisques = Math.max(2, Math.round(longueur / (rayon * 1.1)));
    for (let i = 0; i < nDisques; i++) {
      const t = -longueur / 2 + (longueur * i) / (nDisques - 1);
      const lat = offset + Math.sin(t * 0.24) * 3;   // méandre doux
      pousser('riviere', nx * t + px * lat, ny * t + py * lat, rayon);
    }
  }

  // 2) BOIS : massifs généreux — 3 à 6 disques larges, étalés autour d'un
  // centre (peuvent chevaucher la rivière : bois riverain).
  for (let b = 0, nBois = aleaInt(2, 3); b < nBois; b++) {
    const centre = pointCoherent(zonesAEviter(bataille, 6, niveauFort), exclusionGlacis);
    const etendue = alea(3.5, 6);
    for (let i = 0, nD = aleaInt(3, 6); i < nD; i++) {
      const a = alea(0, 2 * Math.PI);
      const d = Math.sqrt(Math.random()) * etendue;
      pousser('foret', centre.x + Math.cos(a) * d, centre.y + Math.sin(a) * d, alea(3, 4.5));
    }
  }

  // 3) COLLINES : doivent éviter rivière ET bois — plusieurs tentatives, puis
  // abandon (mieux vaut une colline de moins qu'une colline dans l'eau).
  for (let i = 0, n = aleaInt(1, 3); i < n; i++) {
    const rayon = alea(3.5, 5.5);
    for (let essai = 0; essai < 40; essai++) {
      const c = pointCoherent(zonesAEviter(bataille, 6, niveauFort), exclusionGlacis);
      if (!placementLibre(elements, 'colline', c.x, c.y, rayon)) continue;
      pousser('colline', c.x, c.y, rayon);
      break;
    }
  }

  // 4) OBSTACLES : éboulis GROUPÉS (2-4 blocs serrés) plutôt que des rochers
  // isolés — se posent librement, y compris sur le reste du décor.
  for (let i = 0, n = aleaInt(1, 3); i < n; i++) {
    const c = pointCoherent(zonesAEviter(bataille, 7, niveauFort), exclusionGlacis);
    for (let k = 0, nBlocs = aleaInt(2, 4); k < nBlocs; k++) {
      const a = alea(0, 2 * Math.PI);
      const d = Math.sqrt(Math.random()) * 2.6;
      pousser('obstacle', c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, alea(1.3, 2.1));
    }
  }

  // 5) FORTIFICATIONS — siège seulement.
  if (siege) {
    if (fort) genererFortifications(bataille, elements, fort, niveauFort);
  }

  return elements;
}

// Le bouton ouvre un choix : un des 4 PRESETS équilibrés, un élément de DÉCOR
// PERSONNALISÉ (emoji, nom et effets libres), la génération d'un paysage, ou
// l'effacement de tout le terrain. Réservé au MJ.
async function handleTerrainButton(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const battleId = interaction.customId.replace('batailleterrestre_terrain_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estLancee(bataille)) return interaction.reply({ content: '❌ Cette bataille n\'est pas en cours.', flags: 64 });

  const T = gameData.BATAILLE_TERRESTRE.TERRAINS;
  const siege = estSiege(bataille);
  const niveauFort = siege ? await niveauFortDuSiege(bataille) : 1;
  const options = [
    { label: T.foret.label, description: 'Couvert au tir, coupe la vue, ralentit', value: 'foret' },
    { label: T.colline.label, description: 'Bonus de mêlée (hauteur), léger couvert', value: 'colline' },
    { label: T.obstacle.label, description: 'Infranchissable, coupe vue et charges', value: 'obstacle' },
    { label: T.riviere.label, description: 'Ralentit, coupe les charges', value: 'riviere' },
    { label: '✨ Décor personnalisé', description: 'Emoji + nom + effets de votre choix', value: 'custom' },
    {
      label: '🎲 Générer un paysage',
      description: siege
        ? `Enceinte de ${gameData.BATIMENTS.fort.niveaux[niveauFort - 1]} (brèche côté assaillant), bois, collines`
        : 'Rivière, bois, collines… placés automatiquement',
      value: 'auto'
    },
    { label: '🧹 Tout effacer', description: 'Retire tout le terrain déjà posé', value: 'clear' }
  ];
  return interaction.reply({
    content: '🗺️ Quel élément posez-vous sur le champ de bataille ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_terraintype|${battleId}`).setPlaceholder('Élément…').addOptions(options)
    )],
    flags: 64
  });
}

async function handleTerrainTypeSelect(interaction) {
  if (!estMJ(interaction)) return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [] });
  const [, battleId] = interaction.customId.split('|');
  const choix = interaction.values[0];

  // 🧹 Tout effacer.
  if (choix === 'clear') {
    const bataille = await BatailleTerrestre.findById(battleId);
    if (!bataille || !estLancee(bataille)) return interaction.update({ content: '❌ Cette bataille n\'est pas en cours.', components: [] });
    const n = bataille.terrain.length;
    bataille.terrain = [];
    await bataille.save();
    await interaction.update({ content: `🧹 ${n} élément(s) de terrain effacé(s).`, components: [] });
    if (n > 0) await interaction.channel.send(`🧹 Le terrain a été effacé par <@${interaction.user.id}>.`);
    return;
  }

  // 🎲 Générer un paysage cohérent.
  if (choix === 'auto') {
    const bataille = await BatailleTerrestre.findById(battleId);
    if (!bataille || !estLancee(bataille)) return interaction.update({ content: '❌ Cette bataille n\'est pas en cours.', components: [] });
    const niveauFort = await niveauFortDuSiege(bataille);
    const paysage = genererPaysage(bataille, niveauFort);
    if (bataille.terrain.length + paysage.length > MAX_TERRAIN) {
      return interaction.update({ content: `❌ Trop d'éléments (max ${MAX_TERRAIN}). Faites d'abord « 🧹 Tout effacer ».`, components: [] });
    }
    bataille.terrain.push(...paysage);
    await bataille.save();

    // Regroupe par LABEL affiché (les fortifications de siège sont du décor
    // personnalisé, sans `type` de preset — T[e.type] planterait dessus).
    const T = gameData.BATAILLE_TERRESTRE.TERRAINS;
    const parLabel = paysage.reduce((acc, e) => {
      const cle = e.type ? T[e.type].label : `${e.emoji || '🔶'} ${e.label}`;
      acc[cle] = (acc[cle] || 0) + 1;
      return acc;
    }, {});
    const resume = Object.entries(parLabel).map(([label, n]) => `${n}× ${label}`).join(', ') || 'un champ dégagé (rien tiré)';
    await interaction.update({ content: `🎲 Paysage généré : ${resume}. Visible dès la prochaine carte (relancez pour un autre tirage).`, components: [] });
    return interaction.channel.send(`🎲 Un paysage a été généré par <@${interaction.user.id}> — ${resume}.`);
  }

  if (choix === 'custom') {
    const modal = new ModalBuilder().setCustomId(`batailleterrestre_terraincustommodal|${battleId}`).setTitle('Décor personnalisé');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (ex : 🏘️ ⛺ 🔥 🌉 🪦)').setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('nom').setLabel('Nom (ex : Village de Pédro)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pos').setLabel('Position « X Y » (encablures, voir carte)').setStyle(TextInputStyle.Short).setPlaceholder('ex : 6 -4').setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rayon').setLabel('Rayon (encablures, ex : 4)').setStyle(TextInputStyle.Short).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('effets').setLabel('Effets (mots-clés, voir exemple)').setStyle(TextInputStyle.Short).setPlaceholder('couvert, vue, mur, ralentit, charge, bonus').setRequired(false))
    );
    return interaction.showModal(modal);
  }

  if (!gameData.BATAILLE_TERRESTRE.TERRAINS[choix]) return interaction.update({ content: '❌ Élément inconnu.', components: [] });
  const modal = new ModalBuilder().setCustomId(`batailleterrestre_terrainmodal|${battleId}|${choix}`).setTitle(gameData.BATAILLE_TERRESTRE.TERRAINS[choix].label.slice(0, 45));
  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pos').setLabel('Position « X Y » (encablures, voir carte)').setStyle(TextInputStyle.Short).setPlaceholder('ex : 6 -4').setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rayon').setLabel('Rayon (encablures, ex : 4)').setStyle(TextInputStyle.Short).setRequired(true))
  );
  return interaction.showModal(modal);
}

// Parse « X Y » (ou « X, Y ») -> {x, y} ou null.
function parserPosition(brut) {
  const parts = brut.replace(',', ' ').trim().split(/\s+/);
  if (parts.length < 2) return null;
  const x = parseFloat(parts[0].replace(',', '.'));
  const y = parseFloat(parts[1].replace(',', '.'));
  return (Number.isNaN(x) || Number.isNaN(y)) ? null : { x, y };
}

// Traduit des mots-clés libres en effets mécaniques (voir defTerrain). Chaque
// mot-clé reconnu active un effet ; les autres sont ignorés.
function parserEffetsDecor(texte) {
  const s = (texte || '').toLowerCase();
  const e = { bloqueVue: false, bloqueMouvement: false, coupeCharge: false, couvertTir: 1, ralentit: 1, bonusMelee: 1 };
  if (/\bvue\b|écran|ecran|masque|fum/.test(s)) e.bloqueVue = true;
  if (/mur|infranchi|obstacle|barr|rempart/.test(s)) { e.bloqueMouvement = true; e.coupeCharge = true; }
  if (/couvert|abri|protec/.test(s)) e.couvertTir = 0.5;
  if (/ralent|lent|boue|marais|gu[eé]|rivi/.test(s)) e.ralentit = 0.5;
  if (/charge/.test(s)) e.coupeCharge = true;
  if (/bonus|hauteur|colline|surplomb|\bmur\b/.test(s)) e.bonusMelee = 1.25;
  return e;
}

function resumeEffetsTexte(e) {
  const parts = [];
  if (e.bloqueVue) parts.push('coupe la vue');
  if (e.bloqueMouvement) parts.push('infranchissable');
  if (e.couvertTir < 1) parts.push('couvert au tir');
  if (e.ralentit < 1) parts.push('ralentit');
  if (e.coupeCharge && !e.bloqueMouvement) parts.push('coupe les charges');
  if (e.bonusMelee > 1) parts.push('bonus de mêlée');
  return parts.length ? parts.join(', ') : 'aucun effet (pur décor)';
}

// Pose d'un PRESET (customId porte le type).
async function handleTerrainModalSubmit(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const [, battleId, type] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estLancee(bataille)) return interaction.reply({ content: '❌ Cette bataille n\'est pas en cours.', flags: 64 });
  const preset = gameData.BATAILLE_TERRESTRE.TERRAINS[type];
  if (!preset) return interaction.reply({ content: '❌ Type inconnu.', flags: 64 });

  const pos = parserPosition(interaction.fields.getTextInputValue('pos'));
  const rayon = parseFloat(interaction.fields.getTextInputValue('rayon').replace(',', '.'));
  if (!pos || Number.isNaN(rayon) || rayon < 1) return interaction.reply({ content: '❌ Position « X Y » ou rayon invalides (rayon ≥ 1).', flags: 64 });

  bataille.terrain.push({ type, x: pos.x, y: pos.y, rayon, label: preset.label });
  await bataille.save();
  return interaction.reply({ content: `🗺️ **${preset.label}** posé en (${pos.x}, ${pos.y}), rayon ${rayon}. Visible dès la prochaine carte.` });
}

// Pose d'un DÉCOR PERSONNALISÉ.
async function handleTerrainCustomModalSubmit(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estLancee(bataille)) return interaction.reply({ content: '❌ Cette bataille n\'est pas en cours.', flags: 64 });

  const emoji = interaction.fields.getTextInputValue('emoji').trim().slice(0, 8) || '🔶';
  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Donnez un nom à votre décor.', flags: 64 });
  const pos = parserPosition(interaction.fields.getTextInputValue('pos'));
  const rayon = parseFloat(interaction.fields.getTextInputValue('rayon').replace(',', '.'));
  if (!pos || Number.isNaN(rayon) || rayon < 1) return interaction.reply({ content: '❌ Position « X Y » ou rayon invalides (rayon ≥ 1).', flags: 64 });

  const effets = parserEffetsDecor(interaction.fields.getTextInputValue('effets'));
  bataille.terrain.push({ x: pos.x, y: pos.y, rayon, emoji, label: nom, couleur: '#8a6bb0', effets });
  await bataille.save();
  return interaction.reply({ content: `✨ ${emoji} **${nom}** posé en (${pos.x}, ${pos.y}), rayon ${rayon} — *${resumeEffetsTexte(effets)}*. Visible dès la prochaine carte.` });
}

// ------------------------------------------------------------------
// ⚖️ INFLUER (MJ)
// ------------------------------------------------------------------

const DUREES_INFLUENCE = [
  { label: '⏱️ Ce round seulement', description: 'Embuscade, coup de main, ordre génial...', value: 'round' },
  { label: '♾️ Toute la bataille', description: 'Puits empoisonnés, pont coupé, officier retourné...', value: 'permanent' },
  { label: '🧹 Retirer les influences permanentes de ce camp', description: 'Annule les modificateurs durables', value: 'retirer' }
];

async function handleInfluerButton(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const battleId = interaction.customId.replace('batailleterrestre_influer_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estEnCombat(bataille)) return interaction.reply({ content: '❌ Ce combat n\'est pas en cours.', flags: 64 });

  return interaction.reply({
    content: 'Quel camp le RP favorise-t-il (ou dessert-il) ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_influercampselect|${battleId}`).setPlaceholder('Camp…')
        .addOptions(bataille.camps.slice(0, 25).map(c => ({ label: c.nom, description: `${effectifCamp(bataille, c)} homme(s)`, value: c._id.toString() })))
    )],
    flags: 64
  });
}

async function handleInfluerCampSelect(interaction) {
  if (!estMJ(interaction)) return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [] });
  const [, battleId] = interaction.customId.split('|');
  return interaction.update({
    content: 'Combien de temps cet effet tient-il ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`batailleterrestre_influerdureeselect|${battleId}|${interaction.values[0]}`).setPlaceholder('Durée…').addOptions(DUREES_INFLUENCE)
    )]
  });
}

async function handleInfluerDureeSelect(interaction) {
  if (!estMJ(interaction)) return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [] });
  const [, battleId, campId] = interaction.customId.split('|');
  const duree = interaction.values[0];

  if (duree === 'retirer') {
    const bataille = await BatailleTerrestre.findById(battleId);
    if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
    const camp = bataille.camps.id(campId);
    const avant = bataille.influences.length;
    bataille.influences = bataille.influences.filter(i => !(i.campId.equals(campId) && i.permanent));
    await bataille.save();
    const retirees = avant - bataille.influences.length;
    return interaction.update({ content: retirees > 0 ? `🧹 ${retirees} influence(s) permanente(s) retirée(s) de **${camp ? camp.nom : 'ce camp'}**.` : 'ℹ️ Aucune influence permanente sur ce camp.', components: [] });
  }

  const max = gameData.BATAILLE_TERRESTRE.influenceMJMaxPourcent;
  const modal = new ModalBuilder().setCustomId(`batailleterrestre_influermodal|${battleId}|${campId}|${duree}`).setTitle('Influence du MJ');
  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('attaque').setLabel(`Attaque en % (-${max} à +${max}, 0 = aucun)`).setPlaceholder('ex : 25').setStyle(TextInputStyle.Short).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('defense').setLabel(`Défense en % (-${max} à +${max}, 0 = aucun)`).setPlaceholder('ex : 20').setStyle(TextInputStyle.Short).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('raison').setLabel('Raison RP (affichée publiquement)').setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true))
  );
  return interaction.showModal(modal);
}

function parserModificateur(brut, max) {
  const valeur = parseInt(String(brut).replace('%', '').trim(), 10);
  if (Number.isNaN(valeur)) return { ok: false, message: '❌ Les modificateurs doivent être des entiers (ex : 25, -30, 0).' };
  if (Math.abs(valeur) > max) return { ok: false, message: `❌ Un modificateur est borné à ±${max}%. Pour aller au-delà, posez plusieurs influences justifiées.` };
  return { ok: true, valeur };
}

async function handleInfluerModalSubmit(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const [, battleId, campId, duree] = interaction.customId.split('|');
  const max = gameData.BATAILLE_TERRESTRE.influenceMJMaxPourcent;

  const modAttaque = parserModificateur(interaction.fields.getTextInputValue('attaque'), max);
  if (!modAttaque.ok) return interaction.reply({ content: modAttaque.message, flags: 64 });
  const modDefense = parserModificateur(interaction.fields.getTextInputValue('defense'), max);
  if (!modDefense.ok) return interaction.reply({ content: modDefense.message, flags: 64 });
  const raison = interaction.fields.getTextInputValue('raison').trim();
  if (!raison) return interaction.reply({ content: '❌ La raison est obligatoire (affichée publiquement).', flags: 64 });
  if (modAttaque.valeur === 0 && modDefense.valeur === 0) return interaction.reply({ content: '❌ Mettez au moins un modificateur non nul.', flags: 64 });

  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille || !estEnCombat(bataille)) return interaction.reply({ content: '❌ Ce combat n\'est pas en cours.', flags: 64 });
  const camp = bataille.camps.id(campId);
  if (!camp) return interaction.reply({ content: '❌ Camp introuvable.', flags: 64 });

  const permanent = duree === 'permanent';
  bataille.influences.push({ campId: camp._id, modAttaque: modAttaque.valeur, modDefense: modDefense.valeur, permanent, roundApplique: bataille.round, raison, mjId: interaction.user.id });
  await bataille.save();

  const effets = [
    modAttaque.valeur !== 0 ? `attaque ${libelleModificateur(modAttaque.valeur)}` : null,
    modDefense.valeur !== 0 ? `défense ${libelleModificateur(modDefense.valeur)}` : null
  ].filter(Boolean).join(', ');
  return interaction.reply({ content: `⚖️ **Influence du MJ** (<@${interaction.user.id}>) sur **${camp.nom}** — **${effets}**, ${permanent ? 'jusqu\'à la fin' : `au round ${bataille.round}`}.\n> ${raison}` });
}

// ------------------------------------------------------------------
// CLÔTURE MJ & FIN DE BATAILLE
// ------------------------------------------------------------------

async function handleForcerClotureButton(interaction) {
  if (!estMJ(interaction)) return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  const battleId = interaction.customId.replace('batailleterrestre_forcercloture_', '');
  const bataille = await BatailleTerrestre.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });

  // Clôture SANS débiter de pertes ni toucher aux colonies — pour débloquer un
  // combat abandonné (joueurs partis, ordres jamais donnés).
  await BatailleTerrestre.deleteOne({ _id: bataille._id });
  return interaction.reply({ content: `🛑 Bataille clôturée par <@${interaction.user.id}> — aucune perte débitée.` });
}

// Débite les pertes de chaque navire (une seule fois) : effectifTotal débarqué -
// survivants (dans tous les groupes encore présents ou rembarqués). Les canons
// reviennent au navire s'ils sont dans un groupe qui tient encore (actif ou
// rembarqué en bon ordre), sinon ils sont perdus sur le terrain.
async function terminerBataille(channel, bataille, { rupture = false } = {}) {
  const parId = await chargerNavires(bataille);
  const survivants = {};
  const canonsSafe = {};

  for (const g of [...bataille.groupes, ...bataille.groupesRetires]) {
    const tient = effectifGroupe(g) > 0;
    for (const c of g.composition) {
      const k = c.navireId.toString();
      survivants[k] = (survivants[k] || 0) + c.effectif;
      if (tient) {
        if (!canonsSafe[k]) canonsSafe[k] = { quatre: 0, douze: 0, vingtQuatre: 0 };
        for (const cal of navires.CALIBRES) canonsSafe[k][cal] += (c.canons?.[cal] || 0);
      }
    }
  }

  // Les hommes engagés qui n'ont JAMAIS quitté le bord (siège écourté avant que
  // toutes les vagues aient débarqué, voir vaguesEnAttente) sont bien vivants :
  // ils comptent comme survivants, sinon le débit ci-dessous les tuerait alors
  // qu'ils n'ont pas vu le rivage.
  for (const v of bataille.vaguesEnAttente || []) {
    const k = v.navireId.toString();
    survivants[k] = (survivants[k] || 0) + v.restant;
  }

  const lignesPertes = [];
  for (const d of bataille.debarquements) {
    const navire = parId.get(d.navireId.toString());
    if (!navire) continue;
    let modifie = false;

    const pertes = Math.max(0, d.effectifTotal - (survivants[d.navireId.toString()] || 0));
    if (pertes > 0) {
      navire.equipageActuel = Math.max(0, navire.equipageActuel - pertes);
      lignesPertes.push(`💀 **${navire.nom}** : ${pertes} homme(s) tombé(s) — équipage ${navire.equipageActuel}.`);
      modifie = true;
    }

    const safe = canonsSafe[d.navireId.toString()] || { quatre: 0, douze: 0, vingtQuatre: 0 };
    const perdus = [];
    for (const cal of navires.CALIBRES) {
      const perdu = Math.max(0, (d.canonsTotal[cal] || 0) - safe[cal]);
      if (perdu > 0) { navire.canons[cal] = Math.max(0, navire.canons[cal] - perdu); perdus.push(`${perdu}×${LABELS_CANONS[cal]}`); modifie = true; }
    }
    if (perdus.length) lignesPertes.push(`🔥 **${navire.nom}** abandonne des pièces sur le terrain (${perdus.join(', ')}).`);

    if (modifie) await navire.save();
  }

  const combattants = campsCombattants(bataille);
  const vainqueur = !rupture && combattants.length === 1 ? combattants[0] : null;
  let conclusion = vainqueur
    ? `🏆 **${vainqueur.nom}** tient le terrain, l'adversaire brisé ou en fuite — **${effectifCamp(bataille, vainqueur)}** homme(s) encore en ligne.`
    : rupture
      ? `🌫️ Rupture de contact : plus aucun affrontement depuis ${gameData.BATAILLE_TERRESTRE.ROUNDS_RUPTURE_CONTACT} rounds — la bataille s'arrête sans vainqueur.`
      : '💀 Plus aucune armée ne tient le terrain — débâcle générale, à trancher en RP.';

  const garnisonTombee = bataille.camps.find(c => c.colonieId && effectifCamp(bataille, c) <= 0);
  if (garnisonTombee) {
    const colonie = await Colonie.findById(garnisonTombee.colonieId);
    if (colonie) {
      const ancien = colonie.gouverneurId;
      colonie.gouverneurId = null;
      await colonie.save();
      conclusion += `\n\n🏰 La garnison de **${colonie.nom}** est tombée — la colonie est **VACANTE**`
        + `${ancien ? ` (<@${ancien}> n'en est plus gouverneur)` : ''}.`
        + '\nElle n\'est attribuée à personne automatiquement : un MJ désignera le nouveau gouverneur via `/colonie voir`.';
    }
  }

  bataille.statut = 'termine';
  await BatailleTerrestre.deleteOne({ _id: bataille._id });

  const embed = construireEmbed(bataille, [conclusion, lignesPertes.join('\n')].filter(Boolean).join('\n\n'));
  return channel.send({ embeds: [embed], components: [] });
}

module.exports = {
  execute,
  handleOuvrirClassiqueButton,
  handleOuvrirNavireSelect,
  handleOuvrirModalSubmit,
  handleOuvrirSiegeButton,
  handleOuvrirSiegeColonieSelect,
  handleOuvrirSiegeNavireSelect,
  handleOuvrirSiegeModalSubmit,
  handleRejoindreButton,
  handleRejoindreCampSelect,
  handleRejoindreNavireSelect,
  handleRejoindreModalSubmit,
  handleCreerCampNavireSelect,
  handleCreerCampModalSubmit,
  handleDemarrerButton,
  handleDeployerButton,
  handleDeployGroupeSelect,
  handleDeployCaseSelect,
  handleLancerAssautButton,
  handleRefreshButton,
  handleOrdresButton,
  handlePasserButton,
  handleGroupeSelect,
  handleMvPivoterButton,
  handleMvRefSelect,
  handleMvAvancerButton,
  handleMvImmobileButton,
  handleMvChargerButton,
  handleChargerCibleSelect,
  handleFormationButton,
  handleFormationSelect,
  handleActionCibleButton,
  handleActionCibleSelect,
  handleAcDefensiveButton,
  handleScinderButton,
  handleScinderModalSubmit,
  handleFusionnerButton,
  handleFusionCibleSelect,
  handleRetraiteButton,
  handleTerrainButton,
  handleTerrainTypeSelect,
  handleTerrainModalSubmit,
  handleTerrainCustomModalSubmit,
  handleInfluerButton,
  handleInfluerCampSelect,
  handleInfluerDureeSelect,
  handleInfluerModalSubmit,
  handleForcerClotureButton,
  // Fonctions pures exportées pour les simulations hors-bot (équilibrage).
  effectifGroupe,
  resoudrePhaseMouvement,
  resoudrePhaseAction,
  appliquerPertesGroupe,
  positionRelative,
  dansArcTir,
  ligneDeVueCoupee,
  avancerAvecTerrain,
  distance
};
