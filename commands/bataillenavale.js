// commands/bataillenavale.js
// Bataille navale automatisée en RASSEMBLEMENT LIBRE à N camps : `/bataille navale`
// (aiguillée depuis commands/bataille.js — ce module ne porte plus sa propre
// commande slash, seulement son moteur et ses handlers)
// ouvre un rassemblement (nom de camp choisi via modal), n'importe quel
// capitaine peut ensuite, tant que le combat n'a pas démarré, rejoindre un camp
// existant ou en créer un nouveau. Le fondateur du tout premier camp (ou un MJ)
// déclenche "⚔️ Démarrer le combat" (minimum 2 camps, maximum
// MAX_NAVIRES_TOTAL_BATAILLE navires au total — au-delà, arbitrage MJ manuel),
// ce qui fige les camps et place chaque navire sur un PLAN DE BATAILLE réel
// (positionsNavires — les distances par paire de navires adverses en sont
// dérivées ; voir utils/carteBataille.js pour la carte exacte générée). On
// manœuvre à la barre et à la voilure : un navire avance TOUJOURS le long de sa
// proue, donc le cap décide à la fois de sa route et des bords sur lesquels ses
// bordées portent, et l'allure de la distance parcourue (voir
// models/BatailleNavale.js#choixMouvement). Chaque
// round se joue en deux phases simultanées — 🌊 mouvement puis 💥 action —
// résolues dès que TOUS les navires encore en état de combattre de TOUS les
// camps ont répondu (choix secrets jusqu'à résolution). Un navire attaque un
// navire précis qui n'est pas dans son camp ; la zone de portée dépend de LEUR
// distance suivie. Un camp à 0 navire combattant est éliminé ; la bataille se
// termine quand il ne reste qu'un camp (victoire), 0 camp (égalité), ou quand
// toutes les paires restantes sont ≥26 encablures (tout le monde s'est perdu
// de vue). Avant la phase de mouvement d'un round, un capitaine peut aussi
// faire se rendre un de ses navires : retiré immédiatement du combat, il
// pourra être pillé/capturé/relâché/sabordé par le camp vainqueur si son
// propre camp perd la bataille (voir naviresRendus dans models/BatailleNavale.js).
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
const Navire = require('../models/Navire');
const BatailleNavale = require('../models/BatailleNavale');
const Colonie = require('../models/Colonie');
const Personnage = require('../models/Personnage');
const DemandeEquipage = require('../models/DemandeEquipage');
const gameData = require('../config/gameData');
const navires = require('../utils/navires');
const { verifierEtAvancerTour } = require('../utils/etatJeu');
const { genererCarteBataille } = require('../utils/carteBataille');
const deploiement = require('../utils/deploiement');
const { listeRessources, infoRessource } = require('../utils/marche');
// Formule de combat d'effectifs partagée avec les batailles terrestres
// (commands/batailleterrestre.js) — voir utils/combatEffectifs.js.
const { jeterPertes } = require('../utils/combatEffectifs');

const { estMJ } = require('../utils/permissions');
const { getPersonnageActif, filtreNaviresDe } = require('../utils/personnages');
const { lireEntier } = require('../utils/saisie');

// Un rassemblement non démarré au-delà de ce délai n'empêche plus un nouvel
// engagement (même principe que /duel).
const DUREE_EXPIRATION_ATTENTE_MS = 10 * 60 * 1000;

// Distance de départ de chaque PAIRE de camps au moment du démarrage : NON
// précisée par le design (aucune règle ne fixe la distance initiale d'une
// rencontre). 15 encablures (haut de la zone "Moyenne") choisi par défaut :
// autorise d'emblée les 12 et 24 livres, laisse la phase de mouvement
// rapprocher pour les 4 livres/l'éperonnage. Ajustable.
// Porté de 15 à 22 encablures : à 15 (haut de la zone "Moyenne"), tous les
// navires se retrouvaient d'emblée à portée de bordée et une flotte entière
// pouvait être au contact en un ou deux rounds — la phase de mouvement ne
// servait à rien, la manœuvre non plus. 22 est au cœur de la zone "Lointaine"
// (16-25) : seuls les 24 livres portent au premier round, les autres doivent
// aller chercher l'ennemi, ce qui redonne un sens au choix de vitesse, de
// gréement et de calibre. Ajustable.
const DISTANCE_INITIALE = 22;

// Ancrage du FORT d'une colonie qui défend (voir positionFort). Un Fort est
// bâti, pas manœuvré : il ne prend pas une case de la grille de déploiement
// comme un navire, il tient un promontoire — décalé À LA FOIS vers l'arrière de
// sa zone (RECUL, dos à la haute mer) et franchement sur le côté (DEPORT).
//
// Ces deux décalages dépassent volontairement l'étalement des navires (les
// cases s'écartent de ECART_LATERAL/ECART_PROFONDEUR autour du centre de zone) :
// le Fort devient ainsi le point le plus extrême de la carte dans les DEUX axes,
// et comme le cadrage s'ajuste au contenu (voir
// utils/carteBataille.js#recentrerDansCadre) il se retrouve mécaniquement dans
// un COIN de l'image — là où sa masse ne gêne la lecture d'aucune manœuvre.
const RECUL_FORT = 11;
const DEPORT_FORT = 14;

// Position (et cap) du Fort du camp `ci` : à l'écart, dans son coin, mais
// toujours tourné vers le large — donc vers l'assaillant.
function positionFort(ci, nCamps, rayon) {
  const centre = deploiement.centreCamp(ci, nCamps, rayon);
  const rad = centre.cap * Math.PI / 180;
  const fx = Math.cos(rad);
  const fy = Math.sin(rad);   // vers le centre de la carte (l'ennemi)
  return {
    x: centre.x - fx * RECUL_FORT - fy * DEPORT_FORT,
    y: centre.y - fy * RECUL_FORT + fx * DEPORT_FORT,
    cap: centre.cap
  };
}

// Plafonds — lisibilité des menus de sélection (25 options max) et, pour le
// total, limite de ce qui reste gérable en automatique par tour : au-delà,
// l'utilisateur a choisi de basculer en arbitrage MJ manuel plutôt que de
// continuer à complexifier ce système. MAX_CAMPS = nombre de factions
// (préoccupation différente de l'effectif) ; MAX_NAVIRES_TOTAL_BATAILLE = tous
// camps confondus, la vraie contrainte à cette échelle. Choix arbitraires,
// ajustables.
const MAX_CAMPS = 4;
const MAX_NAVIRES_TOTAL_BATAILLE = 10;
const MAX_LONGUEUR_NOM_CAMP = 40;

// Manœuvre = cap + allure (voir models/BatailleNavale.js#choixMouvement). Le cap
// se choisit par rapport à un navire de référence (allié ou ennemi — se regrouper
// avec un allié est un choix tactique valable) ; le navire avance ensuite le long
// de sa proue, à la fraction de vitesse que dit l'allure.
const LABEL_ALLURE = { pleine: 'toutes voiles dehors', demi: 'à demi-voile', panne: 'en panne' };

const CHOIX_ALLURE = [
  { label: '⛵ Pleine voile', description: 'Toute la vitesse le long de votre proue', value: 'pleine' },
  { label: '🍃 Demi-voile', description: 'Moitié moins de route, barre toujours franche', value: 'demi' },
  { label: '⚓ En panne', description: 'Immobile — et sans erre, la barre ne répond plus', value: 'panne' }
];

// Flèche de cap : approxime une direction (degrés, repère y-bas de la carte) à
// la plus proche des 8 directions cardinales, pour montrer d'un coup d'œil où
// pointe la proue dans les menus et l'embed. 0°=Est, 90°=Sud (y vers le bas).
const FLECHES_CAP = ['➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️', '⬆️', '↗️'];
function flecheCap(deg) {
  return FLECHES_CAP[Math.round(navires.normaliserAngle(deg) / 45) % 8];
}

// Caps de boussole proposés au choix 'absolu' (voir handleCapAbsoluSelect), dans
// l'ordre naturel d'une rose des vents. Même repère que la carte : le nord est en
// haut de l'image (y vers le bas => nord = 270°), et la carte porte une rose des
// vents pour que ces noms soient utilisables (voir utils/carteBataille.js).
const CAPS_ABSOLUS = [
  { deg: 270, nom: 'Nord' },
  { deg: 315, nom: 'Nord-Est' },
  { deg: 0, nom: 'Est' },
  { deg: 45, nom: 'Sud-Est' },
  { deg: 90, nom: 'Sud' },
  { deg: 135, nom: 'Sud-Ouest' },
  { deg: 180, nom: 'Ouest' },
  { deg: 225, nom: 'Nord-Ouest' }
];

// Écart latéral entre deux navires alliés dans la formation de départ
// (encablures). Porté de 2 à 5 : à 2, les navires d'un même camp partaient
// littéralement bord à bord — indiscernables sur la carte, et surtout tous à la
// même distance de l'ennemi, ce qui annulait tout intérêt à les manœuvrer
// séparément (aucune ligne de bataille, aucun navire d'avant-garde). À 5, une
// flotte s'étale vraiment et chaque navire a sa propre géométrie d'engagement.
const ESPACEMENT_ALLIES = 5;

// Reconstruit le cache distancesNavires (paires de camps différents, arrondi à
// l'encablure) depuis positionsNavires — appelé au démarrage du combat puis
// après chaque résolution de mouvement. Tout le moteur d'action (zones de tir,
// ciblage, fuite) lit ces paires, inchangé.
function recalculerDistancesDepuisPositions(bataille) {
  const posParId = new Map(bataille.positionsNavires.map(p => [p.navireId.toString(), p]));
  bataille.distancesNavires = [];
  for (let i = 0; i < bataille.camps.length; i++) {
    for (let j = i + 1; j < bataille.camps.length; j++) {
      for (const navireA of bataille.camps[i].navires) {
        for (const navireB of bataille.camps[j].navires) {
          const pa = posParId.get(navireA.navireId.toString());
          const pb = posParId.get(navireB.navireId.toString());
          if (!pa || !pb) continue;
          bataille.distancesNavires.push({
            navireA: navireA.navireId,
            navireB: navireB.navireId,
            distance: Math.max(0, Math.round(Math.hypot(pb.x - pa.x, pb.y - pa.y)))
          });
        }
      }
    }
  }
}

// Présent sur chaque message de combat actif : un combat n'expire plus jamais
// tout seul une fois démarré (voir models/BatailleNavale.js#expireAt), donc
// sans ce bouton une bataille abandonnée en plein combat (joueurs inactifs/
// partis) bloquait indéfiniment tous les capitaines engagés.
function boutonForcerCloture(bataille) {
  return new ButtonBuilder()
    .setCustomId(`bataillenavale_forcercloture_${bataille._id}`)
    .setLabel('🛑 Clôturer (MJ)')
    .setStyle(ButtonStyle.Danger);
}

// Rangée de boutons de la phase de mouvement, envoyée en tête de chaque round
// (démarrage du combat, retour depuis l'action, retour depuis la décision
// d'abordage) : choisir sa manœuvre, passer (cap gardé/en panne par défaut), se rendre
// (voir handleRendreBtn — seul moment du round où un navire peut se retirer
// ainsi de la bataille), et la clôture MJ.
function boutonsPhaseMouvement(bataille) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_mouvementbtn_${bataille._id}`).setLabel('🌊 Effectuer une manœuvre').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`bataillenavale_mouvementpasser_${bataille._id}`).setLabel('⏭️ Passer').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bataillenavale_refresh_${bataille._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bataillenavale_rendrebtn_${bataille._id}`).setLabel('🏳️ Se rendre').setStyle(ButtonStyle.Danger),
    boutonForcerCloture(bataille)
  );
}

// Boutons de la phase de DÉPLOIEMENT : chaque camp occupe un côté de la carte,
// découpé en 9 cases (voir utils/deploiement.js), et chaque capitaine y place
// ses navires avant que le combat commence.
function boutonsDeploiement(bataille) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_deployer_${bataille._id}`).setLabel('⚓ Placer mes navires').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`bataillenavale_refresh_${bataille._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bataillenavale_lancer_${bataille._id}`).setLabel('⚔️ Engager le combat').setStyle(ButtonStyle.Success),
    boutonForcerCloture(bataille)
  );
}

function barrePV(pvActuel, pvMax, taille = 10) {
  const pv = Math.max(0, pvActuel);
  const rempli = pvMax > 0 ? Math.round((pv / pvMax) * taille) : 0;
  return '█'.repeat(rempli) + '░'.repeat(Math.max(0, taille - rempli)) + ` ${pv}/${pvMax}`;
}

function construireModalNomCamp(customId, titre) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(titre);
  const nomInput = new TextInputBuilder()
    .setCustomId('nom')
    .setLabel('Nom du camp (flotte, faction...)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(MAX_LONGUEUR_NOM_CAMP)
    .setRequired(true);
  modal.addComponents(new ActionRowBuilder().addComponents(nomInput));
  return modal;
}

// Bataille active (attente/mouvement/action/abordage) impliquant ce navire,
// dans n'importe quel camp. Expire silencieusement une attente vieille de plus
// de 10 minutes pour ne pas bloquer un nouvel engagement.
async function trouverBatailleActive(navireId) {
  const bataille = await BatailleNavale.findOne({
    statut: { $in: ['attente', 'mouvement', 'action', 'abordage_reaction', 'abordage'] },
    'camps.navires.navireId': navireId
  });

  if (bataille && bataille.statut === 'attente' && Date.now() - bataille.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await nettoyerFortsRestants(bataille);
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return null;
  }
  return bataille;
}

// Persiste une bataille qui reste active, ou la supprime carrément une fois
// "terminee" — aucune utilité à garder une bataille finie en base (voir
// models/BatailleNavale.js#expireAt pour le filet de sécurité des rassemblements
// oubliés).
async function sauvegarderOuSupprimer(bataille) {
  if (bataille.statut === 'termine') {
    await nettoyerFortsRestants(bataille);
    await BatailleNavale.deleteOne({ _id: bataille._id });
  } else {
    await bataille.save();
  }
}

// Supprime les avatars ÉPHÉMÈRES de Fort encore présents dans les camps au
// moment où la bataille se termine (voir Navire.estFort) — un Fort silencé EN
// COURS de bataille est déjà supprimé ailleurs (voir resoudrePhaseAction) ;
// ceci couvre le cas d'un Fort encore DEBOUT quand le combat s'arrête pour une
// autre raison (fuite, reddition adverse, clôture MJ...). Sans ça, son avatar
// resterait orphelin en base indéfiniment — invisible aux joueurs (toutes les
// requêtes /navire l'excluent), mais un déchet inutile.
async function nettoyerFortsRestants(bataille) {
  const fortIds = bataille.camps.flatMap(c => c.navires.map(n => n.navireId));
  if (fortIds.length === 0) return;
  await Navire.deleteMany({ _id: { $in: fortIds }, estFort: true });
}

// Le camp (sous-document, avec ._id/.nom/.navires) que commande ce capitaine,
// ou null s'il ne participe pas à cette bataille.
function campDe(bataille, userId) {
  return bataille.camps.find(c => c.navires.some(n => n.capitaineId === userId)) || null;
}

// Capitaine (dénormalisé sur le sous-document) d'un navire encore engagé dans
// la bataille, ou null s'il a déjà été retiré du combat.
function capitaineDe(bataille, navireId) {
  for (const camp of bataille.camps) {
    const trouve = camp.navires.find(n => n.navireId.equals(navireId));
    if (trouve) return trouve.capitaineId;
  }
  return null;
}

// Retrouve l'entrée de distancesNavires[] pour une paire de navires (ordre
// indifférent) — n'existe que pour des navires de camps différents.
function trouverEntreeDistanceNavires(bataille, navireIdX, navireIdY) {
  return bataille.distancesNavires.find(d =>
    (d.navireA.equals(navireIdX) && d.navireB.equals(navireIdY)) ||
    (d.navireA.equals(navireIdY) && d.navireB.equals(navireIdX))
  );
}

// Zone de combat entre deux navires précis — Infinity (donc "hors de portée")
// si la paire n'existe pas (ne devrait pas arriver après le démarrage du combat).
function zoneEntreNavires(bataille, navireIdX, navireIdY) {
  const entree = trouverEntreeDistanceNavires(bataille, navireIdX, navireIdY);
  return navires.trouverZone(entree ? entree.distance : Infinity);
}

// Charge les documents Navire réels de tous les camps. Renvoie une carte
// navireId->Navire (parId), et pour chaque camp la liste zippée {navire,
// capitaineId} prête pour l'embed (campsCharges). complet: false si un navire
// référencé n'existe plus (supprimé) — l'appelant doit alors annuler la bataille.
async function chargerFlotte(bataille) {
  const tousLesIds = bataille.camps.flatMap(c => c.navires.map(n => n.navireId));
  const parId = new Map((await Navire.find({ _id: { $in: tousLesIds } })).map(n => [n._id.toString(), n]));
  const capParId = new Map((bataille.positionsNavires || []).map(p => [p.navireId.toString(), p.cap]));

  let complet = true;
  const campsCharges = bataille.camps.map(c => {
    const pares = c.navires.map(n => ({
      navire: parId.get(n.navireId.toString()),
      capitaineId: n.capitaineId,
      cap: capParId.get(n.navireId.toString())
    }));
    if (pares.some(p => !p.navire)) complet = false;
    return { campId: c._id, nom: c.nom, pares: pares.filter(p => p.navire) };
  });

  return { campsCharges, parId, complet };
}

// Identifiants (string) des navires actuellement accrochés à un grappin, dans
// un sens ou dans l'autre — ils sont AGRIPPÉS au navire adverse : ils ne
// manœuvrent plus et ne servent plus leurs canons (tout l'équipage est au sabre
// sur les ponts). Leurs choix sont donc forcés d'office ce round, exactement
// comme ceux d'un navire sous-effectif.
function naviresAuCorpsACorps(bataille) {
  const ids = new Set();
  for (const g of bataille.abordagesEnCours) {
    ids.add(g.navireAttaquantId.toString());
    ids.add(g.navireDefenseurId.toString());
  }
  return ids;
}

// Certains navires n'ont RIEN à choisir ce round : leur choix est posé d'office
// avant même que leur capitaine ait l'occasion de répondre, et ils disparaissent
// donc des listes "mesNavires" des handlers de choix (filtrées sur
// !choixMouvement / !choixAction). Trois cas :
//   • sous-effectif (voir navires.estSousEffectif) : plus assez de bras ;
//   • Fort (voir Navire.estFort) : immobile par nature — mais il CHOISIT quand
//     même sa cible d'action, ce n'est que le mouvement qui n'a pas de sens ;
//   • engagé au corps-à-corps : agrippé à l'adversaire, il ne manœuvre pas et ne
//     tire pas — son round se joue à la phase d'abordage (voir resoudrePhaseAction).
//
// Le capitaine n'est pas laissé dans le noir pour autant : messageRienAOrdonner
// lui dit laquelle de ces trois raisons s'applique. Seule exception au silence
// complet : la réaction "tenter de rompre", qui passe par un flux totalement
// séparé (presenterProchaineReactionAbordage) et n'est jamais affectée par ce forçage.
function forcerMouvementsAutomatiques(bataille, parId) {
  const accroches = naviresAuCorpsACorps(bataille);
  for (const c of bataille.camps) {
    for (const n of c.navires) {
      if (n.choixMouvement) continue;
      const doc = parId.get(n.navireId.toString());
      if (!doc) continue;
      if (doc.estFort || navires.estSousEffectif(doc) || accroches.has(n.navireId.toString())) {
        // En panne ET cap gardé : un navire qui ne peut pas manœuvrer ne pivote
        // pas non plus (pas de bras, agrippé, ou Fort immobile par nature).
        n.choixMouvement = { cap: { type: 'garder' }, allure: { type: 'panne' } };
      }
    }
  }
}

function forcerActionsAutomatiques(bataille, parId) {
  const accroches = naviresAuCorpsACorps(bataille);
  for (const c of bataille.camps) {
    for (const n of c.navires) {
      if (n.choixAction) continue;
      const doc = parId.get(n.navireId.toString());
      if (!doc) continue;
      // 'melee' (et non 'defensive') : ce navire ne se contente pas de rester sur
      // ses gardes, il est au corps-à-corps — resoudreTirOuEperonnage le dit tel
      // quel dans le récap, et son vrai round se joue à la phase d'abordage.
      if (accroches.has(n.navireId.toString())) n.choixAction = { type: 'melee' };
      else if (navires.estSousEffectif(doc)) n.choixAction = { type: 'defensive' };
    }
  }
}

// Message pour un capitaine à qui il ne reste AUCUN navire à ordonner ce round.
// Trois causes très différentes se confondaient sous le même "⏳ Vous avez déjà
// choisi..." : il a effectivement donné tous ses ordres, ou bien ses navires ont
// un ordre FORCÉ d'office — faute de bras, ou parce qu'ils sont agrippés à
// l'ennemi (voir forcerMouvementsAutomatiques / forcerActionsAutomatiques) — et
// on ne lui a jamais rien demandé. L'effet est le même (rien à choisir) mais il
// doit savoir pourquoi, et surtout que le combat continue sans eux.
async function messageRienAOrdonner(bataille, camp, userId, phase) {
  const mesIds = camp.navires.filter(n => n.capitaineId === userId).map(n => n.navireId);
  const docs = await Navire.find({ _id: { $in: mesIds } });

  const accroches = naviresAuCorpsACorps(bataille);
  const auContact = docs.filter(d => accroches.has(d._id.toString()));
  const sousEffectif = docs.filter(d => !d.estFort && !accroches.has(d._id.toString()) && navires.estSousEffectif(d));

  if (auContact.length === 0 && sousEffectif.length === 0) {
    return phase === 'mouvement'
      ? '⏳ Vous avez déjà choisi la manœuvre de tous vos navires, en attente des autres.'
      : "⏳ Vous avez déjà choisi l'action de tous vos navires, en attente des autres.";
  }

  const lignes = [];

  if (auContact.length > 0) {
    lignes.push(
      `⚔️ ${auContact.map(d => `**${d.nom}**`).join(', ')} — engagé(s) au corps-à-corps : `
      + "l'équipage se bat au sabre sur les ponts, personne ne tient la barre ni ne sert les canons. "
      + "Aucun ordre à donner ce round — la mêlée se résout en fin de round, et c'est à ce moment-là "
      + "que vous pourrez tenter de couper les grappins."
    );
  }

  if (sousEffectif.length > 0) {
    const detail = sousEffectif.map(d => {
      const minimum = gameData.ARCHETYPES_NAVIRES[d.archetype].manoeuvreMin;
      return `**${d.nom}** (${d.equipageActuel} hommes à bord, ${minimum} requis)`;
    }).join(', ');
    const consequence = phase === 'mouvement'
      ? "maintien de position d'office : il n'y a plus assez de bras pour manœuvrer"
      : "manœuvre défensive d'office : il n'y a plus assez de bras pour servir les canons";
    lignes.push(
      `⚓ ${detail} — ${consequence}.\n`
      + "Recrutez de l'équipage (bouton 👥 Recruter sur `/navire`) pour les remettre en état de combattre."
    );
  }

  const reste = docs.length - auContact.length - sousEffectif.length;
  if (reste > 0) lignes.push(`⏳ Vos ${reste} autre(s) navire(s) ont déjà leurs ordres.`);

  return lignes.join('\n\n');
}

function ligneNavire(navire, capitaineId, cap) {
  const etatCoque = navires.getEtatCoque(navire);

  // Un Fort n'a pas de mâts au sens du jeu (voir Navire.estFort,
  // handleDefendreColonieSelect) — cette ligne serait du bruit trompeur. Il n'a
  // pas de cap non plus (batterie fixe, tous azimuts). Sa garnison, en revanche,
  // est un effectif RÉEL qui se déplète sous les coups reçus (voir
  // Navire.garnisonMax et utils/navires.js#calculerPertesEquipage).
  if (navire.estFort) {
    const prefixe = etatCoque.peutCombattre ? '🏰' : '🏳️';
    return `${prefixe} **${navire.nom}** (commandé par <@${capitaineId}>)\n`
      + `PV : ${barrePV(navire.pvCoqueActuel, navire.pvCoqueMax)} — ${etatCoque.label}\n`
      + `👥 Garnison : ${navire.equipageActuel} / ${navire.garnisonMax}`;
  }

  const etatMats = navires.getEtatMats(navire);
  const prefixe = etatCoque.peutCombattre ? '⛵' : '💀';
  const infoCap = typeof cap === 'number' ? ` · proue ${flecheCap(cap)}` : '';
  return `${prefixe} **${navire.nom}** (<@${capitaineId}>)${infoCap}\n`
    + `Coque : ${barrePV(navire.pvCoqueActuel, navire.pvCoqueMax)} — ${etatCoque.label}\n`
    + `Mâts : ${barrePV(navire.pvMatsActuel, navire.pvMatsMax)} — ${etatMats.label}\n`
    + `👥 Équipage : ${navire.equipageActuel}`;
}

// Un champ par camp (nom + liste de navires) — la position relative des
// navires (qui est proche de qui) est portée par la carte générée jointe au
// message (voir attacherCarte), pas par du texte : illisible en tableau
// au-delà de quelques navires.
// Ligne purement visuelle entre deux camps — Discord n'accepte pas un champ
// vraiment vide (le nom '​' est un espace de largeur nulle), seul le
// filet en valeur compte : ça sépare un camp du suivant d'un coup d'œil dans
// l'embed, sans rien changer aux données affichées.
function champSeparateur() {
  return { name: '​', value: '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬' };
}

function construireEmbedBataille(campsCharges, description) {
  const champsCamps = campsCharges.map(c => ({
    name: `🏴 ${c.nom} (${c.pares.length} navire${c.pares.length > 1 ? 's' : ''})`,
    value: c.pares.map(({ navire, capitaineId, cap }) => ligneNavire(navire, capitaineId, cap)).join('\n\n') || '—'
  }));

  return new EmbedBuilder()
    .setTitle('⚔️ Bataille navale')
    .setColor(0x8B0000)
    .addFields(champsCamps.flatMap((champ, i) => i === 0 ? [champ] : [champSeparateur(), champ]))
    .setDescription(description);
}

// Génère la carte de bataille (voir utils/carteBataille.js) et l'attache à
// l'embed — à appeler une fois distancesNavires initialisé (donc jamais
// pendant le rassemblement 'attente', où il n'y a encore aucune position à
// montrer). Renvoie {embeds, files} prêt à être fusionné dans un payload
// interaction.update/channel.send aux côtés de ses propres `components`.
function attacherCarte(embed, bataille, parId) {
  const buffer = genererCarteBataille(bataille, parId);
  if (!buffer) return { embeds: [embed], files: [] };

  const fichier = new AttachmentBuilder(buffer, { name: 'carte.png' });
  embed.setImage('attachment://carte.png');
  return { embeds: [embed], files: [fichier] };
}

// Tous les navires du capitaine encore disponibles pour rejoindre/créer un
// camp : pas en construction, en état de combattre, pas déjà engagés ailleurs.
// Exclut les avatars de Fort (Navire.estFort) : un gouverneur ne "rejoint" pas
// un camp avec son Fort, il le fait défendre via handleDefendreButton.
async function listerNaviresJoignables(userId) {
  // Restreint au personnage INCARNÉ : la flotte de son autre personnage n'a rien
  // à faire dans ce camp (voir utils/personnages.js).
  const moi = await getPersonnageActif(userId);
  if (!moi) return [];
  const mesNavires = await Navire.find({
    ...filtreNaviresDe(moi),
    enConstruction: false,
    estFort: { $ne: true }
  });
  const eligibles = [];
  for (const navire of mesNavires) {
    if (!navires.getEtatCoque(navire).peutCombattre) continue;
    if (await trouverBatailleActive(navire._id)) continue;
    eligibles.push(navire);
  }
  return eligibles;
}

// Construit et envoie (nouveau message) le récapitulatif du rassemblement en
// cours — appelé après chaque création/adhésion de camp pour que tout le monde
// voie l'état actuel avant de décider de démarrer.
async function envoyerMessageRassemblement(channel, bataille) {
  const { campsCharges, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return channel.send({ content: "❌ Rassemblement annulé : un des navires n'existe plus." });
  }

  const embed = construireEmbedBataille(campsCharges, '🏴 Rassemblement en cours — rejoignez la bataille (nouveau camp ou camp existant) avant que le combat ne démarre.');

  // Un SEUL bouton d'entrée : "Rejoindre la bataille" propose ensuite de créer
  // un camp ou d'en rejoindre un existant (voir handleRejoindreButton) — plutôt
  // que deux boutons distincts "Rejoindre un camp" / "Créer un camp".
  const rejoindre = new ButtonBuilder().setCustomId(`bataillenavale_rejoindre_${bataille._id}`).setLabel('⚔️ Rejoindre la bataille').setStyle(ButtonStyle.Secondary);
  const defendre = new ButtonBuilder().setCustomId(`bataillenavale_defendre_${bataille._id}`).setLabel('🏰 Défendre une colonie').setStyle(ButtonStyle.Primary);
  const demarrer = new ButtonBuilder().setCustomId(`bataillenavale_demarrer_${bataille._id}`).setLabel('⚔️ Démarrer le combat').setStyle(ButtonStyle.Success);

  return channel.send({
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(rejoindre, defendre, demarrer),
      new ActionRowBuilder().addComponents(boutonForcerCloture(bataille))
    ]
  });
}

// ------------------------------------------------------------------
// OUVRIR UN RASSEMBLEMENT
// ------------------------------------------------------------------

async function execute(interaction) {
  const moi = await getPersonnageActif(interaction.user.id);
  if (!moi) {
    return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
  }
  const mesNavires = await Navire.find({ ...filtreNaviresDe(moi), estFort: { $ne: true } });
  if (mesNavires.length === 0) {
    return interaction.reply({
      content: `❌ **${moi.nomPersonnage}** n'a pas de navire. Utilisez le bouton ⛵ Construire un navire sur \`/colonie\` pour en construire un.`,
      flags: 64
    });
  }

  if (mesNavires.length === 1) {
    return demarrerFondationBataille(interaction, mesNavires[0]);
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId('bataillenavale_monnavireselect')
    .setPlaceholder('Quel navire engagez-vous au combat ?')
    .addOptions(mesNavires.slice(0, 25).map(n => ({
      label: n.nom,
      description: gameData.ARCHETYPES_NAVIRES[n.archetype].label,
      value: n._id.toString()
    })));

  return interaction.reply({
    content: `Vous commandez ${mesNavires.length} navires — lequel engagez-vous au combat ?`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleMonNavireSelect(interaction) {
  const navireA = await Navire.findById(interaction.values[0]);
  if (!navireA) {
    return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  }
  return demarrerFondationBataille(interaction, navireA, true);
}

// Fonde un TOUT NOUVEAU rassemblement (bataille pas encore créée) — distinct de
// demarrerCreationCamp ci-dessous, qui crée un camp SUPPLÉMENTAIRE dans une
// bataille déjà existante (signatures différentes : ici un navire, là un
// battleId). Les deux portaient auparavant le MÊME nom — une redéclaration de
// fonction en JS écrase silencieusement la précédente, donc /bataille navale
// exécutait en réalité l'AUTRE fonction (celle avec `battleId`), qui recevait
// le navire à sa place et faisait un findById voué à l'échec : c'est ce qui
// produisait "Rassemblement introuvable" dès la commande, sans aucune exception.
async function demarrerFondationBataille(interaction, navire, viaSelect = false) {
  const repondre = payload => (viaSelect ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 }));

  const { etat } = await verifierEtAvancerTour();
  await navires.verifierEtTerminerConstruction(navire, etat.tourActuel);
  await navires.verifierEtTerminerReparation(navire, etat.tourActuel);

  if (navire.enConstruction) {
    return repondre({ content: `❌ **${navire.nom}** est encore en construction (fin au tour ${navire.tourFinConstruction}).`, components: [] });
  }

  const etatCoque = navires.getEtatCoque(navire);
  if (!etatCoque.peutCombattre) {
    return repondre({ content: `❌ **${navire.nom}** ne peut plus combattre (${etatCoque.label}).`, components: [] });
  }

  if (await trouverBatailleActive(navire._id)) {
    return repondre({ content: `❌ **${navire.nom}** est déjà engagé dans une bataille.`, components: [] });
  }

  // Le modal de nom de camp crée la bataille à la soumission (voir
  // handleOuvrirModalSubmit) — customId encode directement le navire fondateur.
  return interaction.showModal(construireModalNomCamp(`bataillenavale_ouvrirmodal|${navire._id}`, 'Nom de votre camp'));
}

async function handleOuvrirModalSubmit(interaction) {
  const [, navireId] = interaction.customId.split('|');
  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Le nom du camp ne peut pas être vide.', flags: 64 });

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  if (await trouverBatailleActive(navire._id)) {
    return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé dans une bataille.`, flags: 64 });
  }

  const bataille = await BatailleNavale.create({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    statut: 'attente',
    camps: [{ nom, navires: [{ navireId: navire._id, capitaineId: navire.capitaineId, choixMouvement: null, choixAction: null }] }],
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });

  await interaction.reply({ content: `✅ Camp **${nom}** créé avec **${navire.nom}** — rassemblement ouvert !`, flags: 64 });

  return envoyerMessageRassemblement(interaction.channel, bataille);
}

// ------------------------------------------------------------------
// ➕ REJOINDRE / CRÉER UN CAMP (uniquement avant le début du combat)
// ------------------------------------------------------------------

// Valeur sentinelle du menu "Rejoindre la bataille" pour l'option « créer un
// nouveau camp » (les autres options sont les _id des camps existants).
const VALEUR_NOUVEAU_CAMP = '__nouveau__';

async function handleRejoindreButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_rejoindre_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') {
    return interaction.reply({ content: '❌ Le combat a déjà commencé, les camps sont figés.', flags: 64 });
  }

  const options = [];
  if (bataille.camps.length < MAX_CAMPS) {
    options.push({ label: '➕ Créer un nouveau camp', description: 'Fondez votre propre camp avec un de vos navires', value: VALEUR_NOUVEAU_CAMP });
  }
  for (const c of bataille.camps.slice(0, 24)) {
    options.push({ label: c.nom, description: `Rejoindre — ${c.navires.length} navire(s)`, value: c._id.toString() });
  }
  if (options.length === 0) {
    return interaction.reply({ content: '❌ Impossible de rejoindre cette bataille pour le moment.', flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_rejoindrecampselect|${battleId}`)
    .setPlaceholder('Créer un camp ou en rejoindre un ?')
    .addOptions(options);

  return interaction.reply({ content: 'Comment rejoignez-vous la bataille ?', components: [new ActionRowBuilder().addComponents(select)], flags: 64 });
}

async function handleRejoindreCampSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const choix = interaction.values[0];
  if (choix === VALEUR_NOUVEAU_CAMP) {
    return demarrerCreationCamp(interaction, battleId, true);
  }
  return choisirNavirePourCamp(interaction, battleId, choix, true);
}

async function choisirNavirePourCamp(interaction, battleId, campId, isUpdate) {
  const eligibles = await listerNaviresJoignables(interaction.user.id);
  if (eligibles.length === 0) {
    const payload = { content: "❌ Vous n'avez aucun navire disponible pour rejoindre ce camp.", components: [] };
    return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
  }
  if (eligibles.length === 1) {
    return ajouterAuCamp(interaction, battleId, campId, eligibles[0], isUpdate);
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_rejoindrenavireselect|${battleId}|${campId}`)
    .setPlaceholder('Quel navire engagez-vous dans ce camp ?')
    .addOptions(eligibles.slice(0, 25).map(n => ({
      label: n.nom,
      description: gameData.ARCHETYPES_NAVIRES[n.archetype].label,
      value: n._id.toString()
    })));

  const payload = { content: 'Vous commandez plusieurs navires disponibles — lequel engagez-vous dans ce camp ?', components: [new ActionRowBuilder().addComponents(select)] };
  return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
}

async function handleRejoindreNavireSelect(interaction) {
  const [, battleId, campId] = interaction.customId.split('|');
  const navire = await Navire.findById(interaction.values[0]);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  return ajouterAuCamp(interaction, battleId, campId, navire, true);
}

async function ajouterAuCamp(interaction, battleId, campId, navire, isUpdate) {
  const repondre = payload => (isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 }));

  if (await trouverBatailleActive(navire._id)) {
    return repondre({ content: `❌ **${navire.nom}** est déjà engagé ailleurs.`, components: [] });
  }

  // Plafond total non-atomique (même niveau de rigueur que les autres
  // plafonds de rassemblement) : au pire, deux navires rejoignent au même
  // instant et dépassent le plafond d'une unité — cosmétique, pas un souci de
  // jeu réel.
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return repondre({ content: '❌ Rassemblement introuvable.', components: [] });

  // Un même capitaine ne peut pas commander des navires dans deux camps
  // différents de la même bataille : campDe(bataille, userId) renvoie le
  // PREMIER camp trouvé pour ce capitaine, donc un second camp deviendrait
  // injoignable pour lui (son navire n'y recevrait jamais d'ordre, bloquant
  // le round indéfiniment). Aussi cohérent en RP : on ne combat pas des deux
  // côtés à la fois.
  const campExistant = campDe(bataille, navire.capitaineId);
  if (campExistant && !campExistant._id.equals(campId)) {
    return repondre({ content: `❌ <@${navire.capitaineId}> commande déjà un navire dans le camp **${campExistant.nom}** — impossible de rejoindre un autre camp de la même bataille.`, components: [] });
  }

  const totalNavires = bataille.camps.reduce((total, c) => total + c.navires.length, 0);
  if (totalNavires >= MAX_NAVIRES_TOTAL_BATAILLE) {
    return repondre({ content: `❌ Ce rassemblement compte déjà ${totalNavires} navires (maximum ${MAX_NAVIRES_TOTAL_BATAILLE} avant de basculer en arbitrage MJ manuel).`, components: [] });
  }

  const resultat = await BatailleNavale.updateOne(
    { _id: battleId, statut: 'attente', camps: { $elemMatch: { _id: campId } } },
    { $push: { 'camps.$[c].navires': { navireId: navire._id, capitaineId: navire.capitaineId, choixMouvement: null, choixAction: null } } },
    { arrayFilters: [{ 'c._id': campId }] }
  );
  if (resultat.matchedCount === 0) {
    return repondre({ content: '❌ Impossible de rejoindre ce camp (combat démarré ?).', components: [] });
  }

  await repondre({ content: `✅ **${navire.nom}** rejoint le combat !`, components: [] });

  const batailleAJour = await BatailleNavale.findById(battleId);
  return envoyerMessageRassemblement(interaction.channel, batailleAJour);
}

// Entrée "créer un nouveau camp" — appelée depuis le menu "Rejoindre la
// bataille" (isUpdate=true, on édite le message éphémère du menu). isUpdate
// gère reply vs update comme choisirNavirePourCamp ; showModal fonctionne
// indifféremment depuis un bouton ou un select.
async function demarrerCreationCamp(interaction, battleId, isUpdate) {
  const repondre = payload => (isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 }));

  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return repondre({ content: '❌ Rassemblement introuvable.', components: [] });
  if (bataille.statut !== 'attente') {
    return repondre({ content: '❌ Le combat a déjà commencé, les camps sont figés.', components: [] });
  }
  if (bataille.camps.length >= MAX_CAMPS) {
    return repondre({ content: `❌ Le nombre maximum de camps (${MAX_CAMPS}) est déjà atteint.`, components: [] });
  }

  const eligibles = await listerNaviresJoignables(interaction.user.id);
  if (eligibles.length === 0) {
    return repondre({ content: "❌ Vous n'avez aucun navire disponible pour créer un nouveau camp.", components: [] });
  }
  if (eligibles.length === 1) {
    return interaction.showModal(construireModalNomCamp(`bataillenavale_creercampmodal|${battleId}|${eligibles[0]._id}`, 'Nom de votre camp'));
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_creercampnavireselect|${battleId}`)
    .setPlaceholder('Quel navire fonde ce nouveau camp ?')
    .addOptions(eligibles.slice(0, 25).map(n => ({
      label: n.nom,
      description: gameData.ARCHETYPES_NAVIRES[n.archetype].label,
      value: n._id.toString()
    })));

  return repondre({ content: 'Vous commandez plusieurs navires disponibles — lequel fonde ce nouveau camp ?', components: [new ActionRowBuilder().addComponents(select)] });
}

async function handleCreerCampNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const navireId = interaction.values[0];
  return interaction.showModal(construireModalNomCamp(`bataillenavale_creercampmodal|${battleId}|${navireId}`, 'Nom de votre camp'));
}

async function handleCreerCampModalSubmit(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const nom = interaction.fields.getTextInputValue('nom').trim();
  if (!nom) return interaction.reply({ content: '❌ Le nom du camp ne peut pas être vide.', flags: 64 });

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  if (await trouverBatailleActive(navire._id)) {
    return interaction.reply({ content: `❌ **${navire.nom}** est déjà engagé ailleurs.`, flags: 64 });
  }

  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });

  // Même garde que ajouterAuCamp : un capitaine déjà présent dans un camp de
  // cette bataille ne peut pas en créer/rejoindre un autre.
  const campExistant = campDe(bataille, navire.capitaineId);
  if (campExistant) {
    return interaction.reply({ content: `❌ <@${navire.capitaineId}> commande déjà un navire dans le camp **${campExistant.nom}** — impossible de créer un autre camp dans la même bataille.`, flags: 64 });
  }

  const totalNavires = bataille.camps.reduce((total, c) => total + c.navires.length, 0);
  if (totalNavires >= MAX_NAVIRES_TOTAL_BATAILLE) {
    return interaction.reply({ content: `❌ Ce rassemblement compte déjà ${totalNavires} navires (maximum ${MAX_NAVIRES_TOTAL_BATAILLE} avant de basculer en arbitrage MJ manuel).`, flags: 64 });
  }

  const resultat = await BatailleNavale.updateOne(
    { _id: battleId, statut: 'attente', [`camps.${MAX_CAMPS - 1}`]: { $exists: false } },
    { $push: { camps: { nom, navires: [{ navireId: navire._id, capitaineId: navire.capitaineId, choixMouvement: null, choixAction: null }] } } }
  );
  if (resultat.matchedCount === 0) {
    return interaction.reply({ content: '❌ Impossible de créer ce camp (combat démarré ou nombre maximum de camps atteint).', flags: 64 });
  }

  await interaction.reply({ content: `✅ Camp **${nom}** créé avec **${navire.nom}** !`, flags: 64 });

  const batailleAJour = await BatailleNavale.findById(battleId);
  return envoyerMessageRassemblement(interaction.channel, batailleAJour);
}

// ------------------------------------------------------------------
// 🏰 DÉFENDRE UNE COLONIE (fonde un camp dont le Fort est un membre)
// ------------------------------------------------------------------
//
// Le Fort n'est PAS une entité à part dans le moteur : c'est un Navire
// ÉPHÉMÈRE de plus (Navire.estFort), membre normal du camp comme n'importe
// quel navire allié — il traverse donc gratuitement tout le moteur existant
// (positions, distances, ciblage, dégâts, embed). capitaineId est TOUJOURS le
// gouverneur de la colonie, jamais le MJ qui a pu fonder le camp à sa place :
// c'est lui qui reçoit les prompts d'action et choisit la cible du Fort chaque
// round, exactement comme pour n'importe lequel de ses navires (voir
// handleActionBtn — aucun code spécifique n'est nécessaire pour ça, c'est déjà
// comme ça que "mesNavires" fonctionne pour un capitaine).
async function handleDefendreButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_defendre_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') {
    return interaction.reply({ content: '❌ Le combat a déjà commencé, les camps sont figés.', flags: 64 });
  }

  const dejaDefendues = new Set(bataille.camps.filter(c => c.colonieId).map(c => c.colonieId.toString()));
  const filtre = estMJ(interaction) ? {} : { gouverneurId: interaction.user.id };
  const colonies = (await Colonie.find(filtre)).filter(c =>
    c.batiments.fort.niveau > 0 && !dejaDefendues.has(c._id.toString())
  );

  if (colonies.length === 0) {
    return interaction.reply({
      content: estMJ(interaction)
        ? "❌ Aucune colonie avec un Fort construit n'est disponible à défendre."
        : "❌ Vous n'êtes gouverneur d'aucune colonie avec un Fort construit (ou elle défend déjà cette bataille).",
      flags: 64
    });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_defendrecolonieselect|${battleId}`)
    .setPlaceholder('Quelle colonie défendez-vous ?')
    .addOptions(colonies.slice(0, 25).map(c => ({
      label: c.nom,
      description: `${gameData.BATIMENTS.fort.niveaux[c.batiments.fort.niveau - 1]} — niveau ${c.batiments.fort.niveau}`,
      value: c._id.toString()
    })));

  return interaction.reply({
    content: 'Quelle colonie son Fort défend-il dans cette bataille ?',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleDefendreColonieSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Rassemblement introuvable.', components: [] });
  if (bataille.statut !== 'attente') {
    return interaction.update({ content: '❌ Le combat a déjà commencé.', components: [] });
  }
  if (bataille.camps.some(c => c.colonieId?.equals(interaction.values[0]))) {
    return interaction.update({ content: '❌ Cette colonie défend déjà cette bataille.', components: [] });
  }

  const colonie = await Colonie.findById(interaction.values[0]);
  if (!colonie) return interaction.update({ content: '❌ Colonie introuvable (supprimée ?).', components: [] });

  const niveauFort = colonie.batiments.fort.niveau;
  if (niveauFort === 0) {
    return interaction.update({ content: `❌ **${colonie.nom}** n'a pas de Fort construit.`, components: [] });
  }
  if (interaction.user.id !== colonie.gouverneurId && !estMJ(interaction)) {
    return interaction.update({ content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut la faire défendre.', components: [] });
  }
  if (!colonie.gouverneurId) {
    return interaction.update({ content: `❌ **${colonie.nom}** n'a pas de gouverneur pour commander son Fort (poste vacant).`, components: [] });
  }

  const totalNavires = bataille.camps.reduce((t, c) => t + c.navires.length, 0);
  if (totalNavires >= MAX_NAVIRES_TOTAL_BATAILLE || bataille.camps.length >= MAX_CAMPS) {
    return interaction.update({ content: '❌ Ce rassemblement a déjà atteint sa taille maximale.', components: [] });
  }

  const capitaineId = colonie.gouverneurId;
  const garnison = gameData.BATIMENTS.fort.garnison[niveauFort - 1];
  const fort = await Navire.create({
    nom: `Fort de ${colonie.nom}`,
    capitaineId,
    estFort: true,
    colonieDefendueId: colonie._id,
    archetype: 'fort',
    coque: 'chene',
    greement: 'carre',
    eperon: 'aucun',
    canons: gameData.CANONS_FORT_PAR_NIVEAU[niveauFort - 1],
    // Garnison RÉELLE de la colonie à ce niveau (100 à 2000 hommes selon le
    // niveau) — PAS la sentinelle fictive de gameData.ARCHETYPES_NAVIRES.fort
    // (9999), qui ne sert qu'à garantir qu'aucun malus de servants ne
    // s'applique à sa propre batterie (voir
    // utils/navires.js#calculerPuissanceFeuEffective, qui contourne
    // désormais ce cas explicitement). Fixée aussi dans garnisonMax comme
    // référence immuable pour le calcul des pertes (voir
    // utils/navires.js#calculerPertesEquipage) : equipageActuel, lui, va
    // diminuer sous les coups reçus.
    equipageActuel: garnison,
    garnisonMax: garnison,
    pvCoqueMax: gameData.PV_FORT_PAR_NIVEAU[niveauFort - 1],
    pvCoqueActuel: gameData.PV_FORT_PAR_NIVEAU[niveauFort - 1],
    // Sentinelle non nulle (jamais 0, sinon division par zéro dans
    // getEtatMats) : un Fort n'a pas de mâts, jamais ciblable dessus (le tir sur
    // un Fort force partie:'coque', voir handleTirCibleSelect / handleTirFortCibleSelect)
    // donc cette valeur ne bouge jamais.
    pvMatsMax: 1,
    pvMatsActuel: 1
  });

  bataille.camps.push({
    nom: `Défense de ${colonie.nom}`,
    colonieId: colonie._id,
    navires: [{ navireId: fort._id, capitaineId, choixMouvement: null, choixAction: null, estFort: true }]
  });
  await bataille.save();

  await interaction.update({
    content: `🏰 **${colonie.nom}** rejoint la bataille avec son Fort (${gameData.BATIMENTS.fort.niveaux[niveauFort - 1]}, `
      + `${gameData.PV_FORT_PAR_NIVEAU[niveauFort - 1]} PV) — <@${capitaineId}> le commande. `
      + "D'autres capitaines peuvent maintenant rejoindre ce camp avec leurs propres navires (➕ Rejoindre un camp).",
    components: []
  });

  const batailleAJour = await BatailleNavale.findById(battleId);
  return envoyerMessageRassemblement(interaction.channel, batailleAJour);
}

// ------------------------------------------------------------------
// ⚔️ DÉMARRER LE COMBAT
// ------------------------------------------------------------------

async function construirePayloadMouvement(bataille) {
  const { campsCharges, parId, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return { content: "❌ Bataille annulée : un des navires n'existe plus.", embeds: [], components: [] };
  }

  forcerMouvementsAutomatiques(bataille, parId);
  await bataille.save();

  const embed = construireEmbedBataille(campsCharges, '🌊 **Phase de mouvement** — chaque capitaine choisit sa manœuvre en privé.');
  const bouton = boutonsPhaseMouvement(bataille);

  return { content: '⚔️ Le combat commence !', ...attacherCarte(embed, bataille, parId), components: [bouton] };
}

async function handleDemarrerButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_demarrer_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Rassemblement introuvable.', flags: 64 });
  if (bataille.statut !== 'attente') return interaction.reply({ content: '❌ Ce combat a déjà commencé.', flags: 64 });
  if (bataille.camps.length < 2) {
    return interaction.reply({ content: '❌ Il faut au moins 2 camps pour démarrer le combat.', flags: 64 });
  }

  const estFondateur = bataille.camps[0].navires[0] && bataille.camps[0].navires[0].capitaineId === interaction.user.id;
  if (!estFondateur && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine qui a ouvert ce rassemblement (ou un MJ) peut démarrer le combat.", flags: 64 });
  }

  // Les camps sont figés : place au DÉPLOIEMENT — chaque camp reçoit un côté de
  // la carte (polygone régulier de côté DISTANCE_INITIALE) découpé en 9 cases,
  // et chaque capitaine y place ses navires avant le premier round. Les
  // positions restent dérivées des cases (voir appliquerDeploiementNaval)
  // jusqu'au lancement du combat.
  bataille.statut = 'deploiement';
  bataille.expireAt = null;
  appliquerDeploiementNaval(bataille);
  await bataille.save();

  return interaction.update(await construirePayloadDeploiement(bataille));
}

// ------------------------------------------------------------------
// ⚓ DÉPLOIEMENT — placement des navires sur la grille de zone
// ------------------------------------------------------------------

// Recalcule positionsNavires depuis la case de déploiement de chaque navire :
// camps en polygone régulier, navires d'une même case écartés pour ne jamais se
// superposer, proue tournée vers le centre (donc vers l'ennemi).
function appliquerDeploiementNaval(bataille) {
  const nCamps = bataille.camps.length;
  const rayon = DISTANCE_INITIALE / (2 * Math.sin(Math.PI / Math.max(2, nCamps)));
  bataille.positionsNavires = [];

  bataille.camps.forEach((camp, ci) => {
    const parCase = new Map();
    for (const n of camp.navires) {
      // Un FORT ne se place pas sur la grille : il EST là où il est bâti — dans
      // son coin de carte (voir positionFort), à l'écart du va-et-vient des
      // navires. C'est un ouvrage de côte, pas une unité de manœuvre.
      if (n.estFort) {
        const p = positionFort(ci, nCamps, rayon);
        bataille.positionsNavires.push({ navireId: n.navireId, x: p.x, y: p.y, cap: p.cap });
        continue;
      }
      const cle = deploiement.caseValide(n.caseDeploiement) ? n.caseDeploiement : deploiement.CASE_DEFAUT;
      if (!parCase.has(cle)) parCase.set(cle, []);
      parCase.get(cle).push(n);
    }
    for (const [cle, liste] of parCase) {
      liste.forEach((n, k) => {
        const p = deploiement.positionDeCase(ci, nCamps, rayon, cle, k, liste.length);
        bataille.positionsNavires.push({ navireId: n.navireId, x: p.x, y: p.y, cap: p.cap });
      });
    }
  });

  recalculerDistancesDepuisPositions(bataille);
}

async function construirePayloadDeploiement(bataille) {
  const { campsCharges, parId, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return { content: "❌ Bataille annulée : un des navires n'existe plus.", embeds: [], components: [] };
  }
  const embed = construireEmbedBataille(campsCharges,
    '⚓ **Déploiement** — chaque camp occupe un côté du plan de bataille, découpé en 9 cases '
    + '(⚔️ Avant / 🛡️ Milieu / 🏕️ Arrière × ⬅️ Gauche / 🎯 Centre / ➡️ Droite).\n'
    + 'Placez chacun de vos navires avec **⚓ Placer mes navires** — les alliés d\'un même camp se partagent la zone.\n'
    + 'Quand la flotte est en ordre de bataille, le fondateur (ou un MJ) engage le combat.');
  return { content: '📍 Les flottes prennent position…', ...attacherCarte(embed, bataille, parId), components: [boutonsDeploiement(bataille)] };
}

async function handleDeployerButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_deployer_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.reply({ content: '❌ Le déploiement est terminé.', flags: 64 });

  const { parId } = await chargerFlotte(bataille);
  const miens = [];
  for (const camp of bataille.camps) {
    for (const n of camp.navires) {
      if (n.capitaineId !== interaction.user.id) continue;
      const navire = parId.get(n.navireId.toString());
      if (navire && !navire.estFort) miens.push({ n, navire });
    }
  }
  if (miens.length === 0) return interaction.reply({ content: '❌ Vous ne commandez aucun navire déplaçable dans cette bataille.', flags: 64 });

  return interaction.reply({
    content: 'Quel navire voulez-vous placer ?',
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`bataillenavale_deploynav|${battleId}`).setPlaceholder('Navire…')
        .addOptions(miens.slice(0, 25).map(({ n, navire }) => ({
          label: navire.nom.slice(0, 100),
          description: `Actuellement : ${deploiement.labelCase(n.caseDeploiement)}`.slice(0, 100),
          value: n.navireId.toString()
        })))
    )],
    flags: 64
  });
}

async function handleDeployNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.update({ content: '❌ Le déploiement est terminé.', components: [] });

  const navireId = interaction.values[0];
  let entree = null;
  for (const camp of bataille.camps) {
    const n = camp.navires.find(x => x.navireId.toString() === navireId);
    if (n) { entree = n; break; }
  }
  if (!entree || entree.capitaineId !== interaction.user.id) return interaction.update({ content: '❌ Navire introuvable.', components: [] });

  const navire = await Navire.findById(navireId);
  return interaction.update({
    content: `**${navire ? navire.nom : 'Navire'}** — sur quelle case de votre zone ?`,
    components: [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`bataillenavale_deploycase|${battleId}|${navireId}`).setPlaceholder('Case…')
        .addOptions(deploiement.optionsCases(entree.caseDeploiement))
    )]
  });
}

async function handleDeployCaseSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.update({ content: '❌ Le déploiement est terminé.', components: [] });

  let entree = null;
  for (const camp of bataille.camps) {
    const n = camp.navires.find(x => x.navireId.toString() === navireId);
    if (n) { entree = n; break; }
  }
  if (!entree || entree.capitaineId !== interaction.user.id) return interaction.update({ content: '❌ Navire introuvable.', components: [] });

  const cle = interaction.values[0];
  if (!deploiement.caseValide(cle)) return interaction.update({ content: '❌ Case inconnue.', components: [] });

  entree.caseDeploiement = cle;
  appliquerDeploiementNaval(bataille);
  await bataille.save();

  const navire = await Navire.findById(navireId);
  return interaction.update({
    content: `⚓ **${navire ? navire.nom : 'Navire'}** prend position — ${deploiement.labelCase(cle)}.\n`
      + '*Placez un autre navire avec « ⚓ Placer mes navires », ou « 🔄 Actualiser » pour revoir le plan.*',
    components: []
  });
}

async function handleLancerCombatButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_lancer_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille || bataille.statut !== 'deploiement') return interaction.reply({ content: '❌ Le combat est déjà engagé.', flags: 64 });

  const estFondateur = bataille.camps[0].navires[0] && bataille.camps[0].navires[0].capitaineId === interaction.user.id;
  if (!estFondateur && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le capitaine qui a ouvert ce rassemblement (ou un MJ) peut engager le combat.', flags: 64 });
  }

  appliquerDeploiementNaval(bataille);
  bataille.statut = 'mouvement';
  await bataille.save();

  return interaction.update(await construirePayloadMouvement(bataille));
}

// 🔄 Actualiser : redessine embed + carte du message en place (utile quand les
// alliés se sont déployés depuis, ou pour revoir le plan en cours de round).
async function handleRefreshButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_refresh_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });

  if (bataille.statut === 'deploiement') {
    return interaction.update(await construirePayloadDeploiement(bataille));
  }
  if (bataille.statut !== 'mouvement') {
    return interaction.reply({ content: 'ℹ️ Actualisation possible pendant le déploiement ou la phase de mouvement.', flags: 64 });
  }

  const { campsCharges, parId, complet } = await chargerFlotte(bataille);
  if (!complet) return interaction.reply({ content: '❌ Un des navires n\'existe plus.', flags: 64 });
  const embed = construireEmbedBataille(campsCharges, '🌊 **Phase de mouvement** *(vue actualisée)* — chaque capitaine choisit sa manœuvre en privé.');
  return interaction.update({ ...attacherCarte(embed, bataille, parId), components: [boutonsPhaseMouvement(bataille)] });
}

// ------------------------------------------------------------------
// 🌊 MOUVEMENT
// ------------------------------------------------------------------

// Étape 1 de la manœuvre : le CAP. C'est la décision structurante du round —
// elle fixe à la fois la route (on avance le long de sa proue) et les bords sur
// lesquels les bordées porteront. L'allure suit (envoyerSelectAllure).
async function envoyerSelectCap(interaction, bataille, navireId, isUpdate) {
  const navire = await Navire.findById(navireId);
  if (!navire) {
    const payload = { content: '❌ Navire introuvable (supprimé ?).', components: [] };
    return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
  }

  const pos = bataille.positionsNavires.find(p => p.navireId.equals(navireId));
  const capActuel = pos ? Math.round(pos.cap) : 0;
  const taux = navires.tauxRotationEffectif(navire);

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_capselect|${bataille._id}|${navireId}`)
    .setPlaceholder('Où mettez-vous la barre ?')
    .addOptions([
      { label: '⚓ Garder le cap actuel', description: `Proue ${flecheCap(capActuel)} — reste orientée pareil`, value: 'garder' },
      { label: '⚔️ Présenter le flanc à un navire...', description: `Le met par le travers : vos bordées portent (max ${taux}°/round)`, value: 'flanc' },
      { label: '↪️ Mettre le cap VERS un navire...', description: `Étrave dessus — l'aborder/l'éperonner (max ${taux}°/round)`, value: 'vers' },
      { label: '↩️ Mettre le cap à l\'OPPOSÉ d\'un navire...', description: `Étrave détournée — rompre (max ${taux}°/round)`, value: 'oppose' },
      { label: '🧭 Mettre un cap de boussole...', description: `Nord, Sud-Est... sans viser personne (max ${taux}°/round)`, value: 'absolu' }
    ]);

  const payload = {
    content: `Manœuvre de **${navire.nom}** — proue actuelle ${flecheCap(capActuel)}. Où mettez-vous la barre ?\n`
      + '_(votre navire avance le long de sa proue, et vos bordées ne portent que sur vos flancs : c\'est le même choix qui décide où vous allez et ce que vous pouvez canonner. Secret jusqu\'à ce que tous les navires aient répondu.)_',
    components: [new ActionRowBuilder().addComponents(select)]
  };
  return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
}

async function handleMouvementBtn(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_mouvementbtn_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'mouvement') return interaction.reply({ content: "❌ Ce n'est pas la phase de mouvement.", flags: 64 });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.reply({ content: '❌ Vous ne participez pas à cette bataille.', flags: 64 });

  const mesNavires = camp.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixMouvement);
  if (mesNavires.length === 0) {
    return interaction.reply({ content: await messageRienAOrdonner(bataille, camp, interaction.user.id, 'mouvement'), flags: 64 });
  }

  if (mesNavires.length === 1) {
    return envoyerSelectCap(interaction, bataille, mesNavires[0].navireId, false);
  }

  const naviresDocs = await Navire.find({ _id: { $in: mesNavires.map(n => n.navireId) } });
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_mouvementnavireselect|${battleId}`)
    .setPlaceholder('Quel navire ordonnez-vous en premier ?')
    .addOptions(naviresDocs.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));

  return interaction.reply({
    content: 'Vous commandez plusieurs navires dans cette bataille — choisissez celui à qui donner un ordre :',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleMouvementNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'mouvement') return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });

  return envoyerSelectCap(interaction, bataille, interaction.values[0], true);
}

// Options de menu listant tous les AUTRES navires encore engagés (alliés
// compris — se regrouper est un choix valable), pour le menu de référence du
// cap. Renvoie [] s'il n'y a personne d'autre.
async function optionsNaviresReference(bataille, camp, navireId) {
  const autres = [];
  for (const c of bataille.camps) {
    for (const n of c.navires) {
      if (n.navireId.equals(navireId)) continue;
      autres.push({ navireId: n.navireId, campNom: c.nom, allie: c._id.equals(camp._id) });
    }
  }
  if (autres.length === 0) return [];
  const docs = await Navire.find({ _id: { $in: autres.map(a => a.navireId) } });
  const noms = new Map(docs.map(n => [n._id.toString(), n.nom]));
  return autres.slice(0, 25).map(a => ({
    label: noms.get(a.navireId.toString()) || 'Navire inconnu',
    description: `${a.allie ? '🤝 allié' : '⚔️ ennemi'} — ${a.campNom}`.slice(0, 100),
    value: a.navireId.toString()
  }));
}

// Le cap choisi transite dans les customId du flux d'allure sous forme compacte
// (un code + une référence), pour rester sous la limite de 100 caractères des
// customId Discord tout en gardant le choix vivant jusqu'à la finalisation. Le
// préfixe est court ('bnallure') pour la même raison — deux ObjectId de 24
// caractères tiennent déjà la moitié du budget.
// Le second champ porte SOIT l'_id du navire de référence (vers/oppose/flanc),
// SOIT les degrés du cap de boussole (absolu) — un seul emplacement, jamais les
// deux à la fois, et c'est le code de type qui dit lequel lire.
const CODE_CAP = { garder: 'g', vers: 'v', oppose: 'o', flanc: 'f', absolu: 'a' };
const CAP_DEPUIS_CODE = { g: 'garder', v: 'vers', o: 'oppose', f: 'flanc', a: 'absolu' };
function encoderCap(cap) {
  const ref = cap.type === 'absolu' ? String(cap.degres) : (cap.navireCible ? cap.navireCible.toString() : '-');
  return `${CODE_CAP[cap.type]}|${ref}`;
}
function decoderCap(code, ref) {
  const type = CAP_DEPUIS_CODE[code] || 'garder';
  if (type === 'absolu') return { type, degres: Number(ref) || 0 };
  return ref && ref !== '-' ? { type, navireCible: ref } : { type };
}

// Étape 2 de la manœuvre : l'ALLURE. Le cap est arrêté, reste à décider de la
// voilure — donc de la distance parcourue le long de cette proue.
async function envoyerSelectAllure(interaction, bataille, navireId, cap) {
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });

  const vitesse = navires.calculerVitesseFinale(navire);
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bnallure|${bataille._id}|${navireId}|${encoderCap(cap)}`)
    .setPlaceholder('Quelle voilure portez-vous ?')
    .addOptions(CHOIX_ALLURE.map(o => {
      const facteur = gameData.ALLURES[o.value].facteur;
      const encablures = Math.round(vitesse * facteur * navires.PAS_DEPLACEMENT_PAR_NOEUD * 10) / 10;
      return { ...o, description: `${encablures} encablure(s) ce round — ${o.description}`.slice(0, 100) };
    }));

  return interaction.update({
    content: `**${navire.nom}** — barre passée. Quelle voilure portez-vous ?`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

// Étape cap, choix simple : garder enchaîne sur l'allure, vers/oppose demandent
// d'abord un navire de référence.
async function handleCapSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'mouvement') return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  const choixCap = interaction.values[0];
  if (choixCap === 'garder') {
    return envoyerSelectAllure(interaction, bataille, navireId, { type: 'garder' });
  }

  if (choixCap === 'absolu') {
    const pos = bataille.positionsNavires.find(p => p.navireId.equals(navireId));
    const capActuel = pos ? Math.round(pos.cap) : 0;
    const select = new StringSelectMenuBuilder()
      .setCustomId(`bncapabs|${battleId}|${navireId}`)
      .setPlaceholder('Quel cap de boussole ?')
      .addOptions(CAPS_ABSOLUS.map(c => ({
        label: `${flecheCap(c.deg)} ${c.nom}`,
        description: `Cap ${c.deg}° — ${Math.round(Math.abs(navires.diffAngleSignee(capActuel, c.deg)))}° de virage à faire`,
        value: String(c.deg)
      })));

    return interaction.update({
      content: 'Cap — quelle direction de boussole ? _(le nord est en haut de la carte)_',
      components: [new ActionRowBuilder().addComponents(select)]
    });
  }

  const options = await optionsNaviresReference(bataille, camp, navireId);
  if (options.length === 0) {
    // Personne d'autre sur le plan : aucun cap relatif à prendre, on garde.
    return envoyerSelectAllure(interaction, bataille, navireId, { type: 'garder' });
  }

  const VERBE_CAP = {
    vers: 'pointez la proue vers',
    oppose: 'détournez la proue de',
    flanc: 'présentez le flanc à'
  };
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_capcible|${battleId}|${navireId}|${choixCap}`)
    .setPlaceholder('Quel navire sert de référence ?')
    .addOptions(options);

  return interaction.update({
    content: `Cap — vous ${VERBE_CAP[choixCap]} quel navire ?`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

// Étage du cap absolu : direction de boussole choisie, on passe à l'allure.
async function handleCapAbsoluSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'mouvement') return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  return envoyerSelectAllure(interaction, bataille, navireId, { type: 'absolu', degres: Number(interaction.values[0]) });
}

// Dernier étage du cap : référence choisie, on passe à l'allure.
async function handleCapCibleSelect(interaction) {
  const [, battleId, navireId, capType] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'mouvement') return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  return envoyerSelectAllure(interaction, bataille, navireId, { type: capType, navireCible: interaction.values[0] });
}

// Étage final : allure choisie, on finalise cap + allure.
async function handleAllureSelect(interaction) {
  const [, battleId, navireId, codeCap, refCap] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'mouvement') return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  return finaliserChoixMouvement(interaction, bataille, camp, navireId, {
    cap: decoderCap(codeCap, refCap),
    allure: { type: interaction.values[0] }
  });
}

// Enregistre le choix de mouvement complet (cap + allure) d'un navire (écriture
// atomique + relecture, même correctif anti-course que finaliserChoixAction) ;
// enchaîne sur le prochain navire sans ordre de ce capitaine, ou résout la phase
// si tout le monde a répondu.
async function finaliserChoixMouvement(interaction, bataille, camp, navireId, choix) {
  bataille = await BatailleNavale.findOneAndUpdate(
    { _id: bataille._id, camps: { $elemMatch: { _id: camp._id, 'navires.navireId': navireId } } },
    { $set: { 'camps.$[c].navires.$[n].choixMouvement': choix } },
    { arrayFilters: [{ 'c._id': camp._id }, { 'n.navireId': navireId }], new: true }
  );

  const monCampAJour = campDe(bataille, interaction.user.id);
  const mesNaviresRestants = monCampAJour.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixMouvement);
  if (mesNaviresRestants.length > 0) {
    return envoyerSelectCap(interaction, bataille, mesNaviresRestants[0].navireId, true);
  }

  const tousPrets = bataille.camps.every(c => c.navires.every(n => n.choixMouvement));
  if (!tousPrets) {
    return interaction.update({ content: '✅ Manœuvre enregistrée, en attente des autres navires.', components: [] });
  }

  await interaction.update({ content: '✅ Manœuvre enregistrée, résolution en cours...', components: [] });
  return resoudrePhaseMouvement(interaction.channel, bataille);
}

// ⏭️ Passer : débloque en un clic TOUS les navires encore sans ordre de ce
// capitaine pour la phase de mouvement (par défaut : cap gardé, en panne — un
// navire dont on ne s'occupe pas ne doit pas partir tout seul sur l'eau) — le
// point de départ demandé pour gérer le rythme avec plusieurs joueurs, sans
// bloquer les autres capitaines du round.
async function handleMouvementPasserButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_mouvementpasser_', '');
  let bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'mouvement') return interaction.reply({ content: "❌ Ce n'est pas la phase de mouvement.", flags: 64 });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.reply({ content: '❌ Vous ne participez pas à cette bataille.', flags: 64 });

  const naviresAPasser = camp.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixMouvement);
  if (naviresAPasser.length === 0) {
    return interaction.reply({ content: await messageRienAOrdonner(bataille, camp, interaction.user.id, 'mouvement'), flags: 64 });
  }

  const arrayFilters = [{ 'c._id': camp._id }, ...naviresAPasser.map((n, i) => ({ [`n${i}.navireId`]: n.navireId }))];
  const set = {};
  naviresAPasser.forEach((n, i) => { set[`camps.$[c].navires.$[n${i}].choixMouvement`] = { cap: { type: 'garder' }, allure: { type: 'panne' } }; });

  bataille = await BatailleNavale.findOneAndUpdate(
    { _id: bataille._id },
    { $set: set },
    { arrayFilters, new: true }
  );

  const tousPrets = bataille.camps.every(c => c.navires.every(n => n.choixMouvement));
  if (!tousPrets) {
    return interaction.reply({ content: `⏭️ Vos ${naviresAPasser.length} navire(s) restant(s) maintiennent leur cap et leur position, en attente des autres.`, flags: 64 });
  }

  await interaction.reply({ content: '⏭️ Vous passez, résolution en cours...', flags: 64 });
  return resoudrePhaseMouvement(interaction.channel, bataille);
}

async function resoudrePhaseMouvement(channel, bataille) {
  const { parId, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return channel.send({ content: "❌ Bataille annulée : un des navires n'existe plus." });
  }

  // Résolution SIMULTANÉE sur le plan, dans cet ORDRE par navire :
  //   1. CAP — la proue pivote vers/à l'opposé de sa référence, dans la limite du
  //      taux de rotation (utils/navires.js#calculerNouveauCap), et seulement si
  //      l'allure laisse de l'erre au navire (gameData.ALLURES.gouverne : en panne,
  //      l'eau ne passe plus sur le safran, la barre ne répond pas). Calculé sur les
  //      positions de DÉBUT de round — tout le monde réagit à la même image ;
  //   2. ROUTE — le navire court le long de sa proue D'APRÈS virage, sur
  //      vitesse × facteur d'allure × PAS_DEPLACEMENT_PAR_NOEUD encablures. On abat
  //      sur sa nouvelle route puis on y court : sans ça, « cap sur A, pleine voile »
  //      ferait filer un round entier sur l'ancien cap, incompréhensible à jouer.
  // Les distances par paire sont ensuite recalculées depuis la géométrie — c'est
  // là que virer pour aligner ses canons décide AUSSI d'où on finit.
  const positions = new Map(bataille.positionsNavires.map(p => [p.navireId.toString(), { x: p.x, y: p.y }]));
  const capsDebut = new Map(bataille.positionsNavires.map(p => [p.navireId.toString(), p.cap || 0]));
  const capChoixParNavire = new Map();
  const allureParNavire = new Map();
  const pasParNavire = new Map();
  const tauxParNavire = new Map();
  for (const c of bataille.camps) {
    for (const n of c.navires) {
      const id = n.navireId.toString();
      const cm = n.choixMouvement || {};
      // 'panne' par défaut : un choix absent ne doit jamais lancer un navire sur
      // l'eau tout seul (et couvre une bataille ouverte avant l'introduction de
      // l'allure, dont le choixMouvement porte encore un `deplacement`).
      const cleAllure = gameData.ALLURES[cm.allure?.type] ? cm.allure.type : 'panne';
      const allure = gameData.ALLURES[cleAllure];
      capChoixParNavire.set(id, cm.cap || { type: 'garder' });
      allureParNavire.set(id, cleAllure);
      pasParNavire.set(id, navires.calculerVitesseFinale(parId.get(id)) * allure.facteur * navires.PAS_DEPLACEMENT_PAR_NOEUD);
      tauxParNavire.set(id, allure.gouverne ? navires.tauxRotationEffectif(parId.get(id)) : 0);
    }
  }

  const nouveauxCaps = new Map();
  for (const [id, pos] of positions) {
    nouveauxCaps.set(id, navires.calculerNouveauCap(capsDebut.get(id), capChoixParNavire.get(id), pos, positions, tauxParNavire.get(id)));
  }
  const nouvelles = navires.calculerNouvellesPositions(positions, nouveauxCaps, pasParNavire);
  for (const p of bataille.positionsNavires) {
    const id = p.navireId.toString();
    const np = nouvelles.get(id);
    if (np) { p.x = np.x; p.y = np.y; }
    const nc = nouveauxCaps.get(id);
    if (nc !== undefined) p.cap = nc;
  }
  recalculerDistancesDepuisPositions(bataille);

  // Récap lisible : allure + virage réellement obtenu (et non le cap DEMANDÉ —
  // un Galion qui ordonne « cap sur A » ne vire souvent qu'en partie, c'est le
  // résultat qui intéresse la table). Noms réels.
  const capsFin = new Map(bataille.positionsNavires.map(p => [p.navireId.toString(), p.cap || 0]));
  const ligneRecapNavire = n => {
    const id = n.navireId.toString();
    const nomNavire = parId.get(id)?.nom || 'Navire';
    const partAllure = LABEL_ALLURE[allureParNavire.get(id)];
    const capAvant = capsDebut.get(id);
    const capApres = capsFin.get(id);
    const partCap = Math.round(capAvant) !== Math.round(capApres)
      ? ` · vire ${flecheCap(capAvant)}→${flecheCap(capApres)}`
      : ` · proue ${flecheCap(capApres)}`;
    return `**${nomNavire}** ${partAllure}${partCap}`;
  };
  const recapCamp = camp => `__${camp.nom}__ : ${camp.navires.map(ligneRecapNavire).join(', ')}`;
  const recap = `🌊 ${bataille.camps.map(recapCamp).join('\n🌊 ')}`;

  for (const camp of bataille.camps) {
    for (const n of camp.navires) n.choixMouvement = null;
  }

  const toutesHorsDePortee = bataille.distancesNavires.length > 0 && bataille.distancesNavires.every(d => d.distance >= 26);
  if (toutesHorsDePortee) {
    bataille.statut = 'termine';
    bataille.fuiteReussie = true;
    const { campsCharges } = await chargerFlotte(bataille);
    await sauvegarderOuSupprimer(bataille);
    const embed = construireEmbedBataille(campsCharges, `${recap}\n\n🏃 Tous les camps se sont perdus de vue (≥26 encablures partout) — combat terminé.`);
    return channel.send({ embeds: [embed] });
  }

  bataille.statut = 'action';

  const { campsCharges, parId: parIdAJour } = await chargerFlotte(bataille);
  forcerActionsAutomatiques(bataille, parIdAJour);
  await bataille.save();

  const embed = construireEmbedBataille(campsCharges, `${recap}\n\n💥 **Phase d'action** — chaque capitaine choisit son action.`);
  const bouton = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_actionbtn_${bataille._id}`).setLabel('💥 Choisir votre action').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`bataillenavale_actionpasser_${bataille._id}`).setLabel('⏭️ Passer').setStyle(ButtonStyle.Secondary),
    boutonForcerCloture(bataille)
  );
  return channel.send({ ...attacherCarte(embed, bataille, parIdAJour), components: [bouton] });
}

// ------------------------------------------------------------------
// 🏳️ SE RENDRE (uniquement en phase de mouvement, avant de manœuvrer)
// ------------------------------------------------------------------

async function handleRendreBtn(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_rendrebtn_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'mouvement') {
    return interaction.reply({ content: "❌ La reddition n'est possible qu'avant la phase de mouvement, en tout début de round.", flags: 64 });
  }

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.reply({ content: '❌ Vous ne participez pas à cette bataille.', flags: 64 });

  const mesNavireIds = camp.navires.filter(n => n.capitaineId === interaction.user.id).map(n => n.navireId);
  // Un Fort PEUT se rendre : ça équivaut à cesser le combat avant d'être
  // réduit au silence par les canons (voir handleRendreConfirmerButton) — il
  // n'a nulle part où « repartir », mais rien n'oblige un gouverneur à
  // épuiser sa garnison jusqu'au dernier homme pour ouvrir la voie à un débarquement.
  const naviresDocs = await Navire.find({ _id: { $in: mesNavireIds } });
  if (naviresDocs.length === 0) {
    return interaction.reply({ content: "❌ Vous n'avez aucun navire à rendre dans cette bataille.", flags: 64 });
  }

  if (naviresDocs.length === 1) {
    return demanderConfirmationReddition(interaction, battleId, naviresDocs[0]._id, false);
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_rendrenavireselect|${battleId}`)
    .setPlaceholder('Quel navire se rend ?')
    .addOptions(naviresDocs.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));

  return interaction.reply({
    content: 'Vous commandez plusieurs navires dans cette bataille — lequel se rend ?',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleRendreNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  return demanderConfirmationReddition(interaction, battleId, interaction.values[0], true);
}

async function demanderConfirmationReddition(interaction, battleId, navireId, isUpdate) {
  const navire = await Navire.findById(navireId);
  if (!navire) {
    const payload = { content: '❌ Navire introuvable (supprimé ?).', components: [] };
    return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
  }

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_rendreconfirmer|${battleId}|${navireId}`).setLabel('🏳️ Confirmer la reddition').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`bataillenavale_rendreannuler_${battleId}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary)
  );
  // Un Fort qui se rend n'est pas "capturé/pillé/sabordé" comme un navire —
  // rien de tel n'a de sens pour lui (pas d'équipage nommé, pas de cargaison).
  // Sa reddition équivaut simplement à être réduit au silence par les canons,
  // en avance et sans combat (voir handleRendreConfirmerButton).
  const description = navire.estFort
    ? `⚠️ Confirmez-vous la reddition du Fort **${navire.nom}** ? Sa garnison cessera immédiatement le combat et la voie sera libre pour un débarquement (voir \`/bataille terrestre\`), sans attendre qu'elle soit réduite au silence par les canons.`
    : `⚠️ Confirmez-vous la reddition de **${navire.nom}** ? Il sera retiré immédiatement de la bataille — s'il appartient au camp perdant à l'issue du combat, il pourra ensuite être capturé, pillé ou sabordé par le vainqueur.`;
  const payload = { content: description, components: [boutons] };
  return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
}

async function handleRendreAnnulerButton(interaction) {
  return interaction.update({ content: 'Reddition annulée.', components: [] });
}

async function handleRendreConfirmerButton(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille0 = await BatailleNavale.findById(battleId);
  if (!bataille0) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille0.statut !== 'mouvement') {
    return interaction.update({ content: "❌ La reddition n'est plus possible (le round a déjà avancé).", components: [] });
  }

  const camp = campDe(bataille0, interaction.user.id);
  if (!camp || !camp.navires.some(n => n.navireId.equals(navireId) && n.capitaineId === interaction.user.id)) {
    return interaction.update({ content: '❌ Ce navire ne vous appartient plus dans cette bataille.', components: [] });
  }

  const navire = await Navire.findById(navireId);
  const nomNavire = navire ? navire.nom : 'ce navire';
  const estFort = Boolean(navire?.estFort);

  // Retrait ATOMIQUE du navire de son camp, au niveau des champs : contrairement
  // à un save() de tout le document (qui réécrirait tout le tableau camps
  // depuis une copie locale et écraserait un choixMouvement posé en parallèle
  // sur un autre navire), ce $pull ne touche que ce qu'il modifie — même
  // garantie anti-course que les findOneAndUpdate/arrayFilters du reste du
  // fichier. Le $elemMatch rend l'opération idempotente (un double-clic ne
  // repousse pas : le navire n'est déjà plus dans le camp, matchedCount = 0).
  //
  // Un Fort n'est PAS mémorisé dans naviresRendus : contrairement à un navire,
  // il n'y a rien à Capturer/Piller/Relâcher/Saborder pour lui (cette décision
  // est réservée aux vrais navires, voir presenterProchainAbordageEnAttente) —
  // sa reddition est traitée à part, comme une mise au silence anticipée
  // (voir plus bas, la suppression immédiate de son avatar).
  const misAJour = estFort
    ? { $pull: { 'camps.$[c].navires': { navireId } } }
    : {
        $pull: { 'camps.$[c].navires': { navireId } },
        $push: { naviresRendus: { navireId, capitaineId: interaction.user.id, campId: camp._id, campNom: camp.nom } }
      };
  const apresPull = await BatailleNavale.findOneAndUpdate(
    { _id: battleId, statut: 'mouvement', camps: { $elemMatch: { _id: camp._id, 'navires.navireId': navireId } } },
    misAJour,
    { arrayFilters: [{ 'c._id': camp._id }], new: true }
  );
  if (!apresPull) {
    return interaction.update({ content: '❌ La reddition a échoué (navire déjà retiré ou round terminé).', components: [] });
  }

  // Nettoyage structurel, atomique lui aussi (deux $pull sur distancesNavires
  // car MongoDB refuse deux conditions sur le même tableau dans un seul update) :
  // camps devenus vides + paires de distance référençant le navire retiré.
  await BatailleNavale.updateOne(
    { _id: battleId },
    { $pull: { camps: { navires: { $size: 0 } }, distancesNavires: { navireA: navireId }, positionsNavires: { navireId } } }
  );
  await BatailleNavale.updateOne(
    { _id: battleId },
    { $pull: { distancesNavires: { navireB: navireId } } }
  );
  // Un navire qui se rend emmène ses grappins avec lui : la mêlée où il était
  // engagé s'arrête. Sans ça, l'adversaire resterait accroché à un fantôme —
  // immobilisé et privé de tirs pour le reste de la bataille. Deux passes : Mongo
  // refuse deux conditions $pull sur le même tableau dans un seul update.
  await BatailleNavale.updateOne(
    { _id: battleId },
    { $pull: { abordagesEnCours: { navireAttaquantId: navireId }, reactionsAbordageEnAttente: { navireAttaquantId: navireId } } }
  );
  await BatailleNavale.updateOne(
    { _id: battleId },
    { $pull: { abordagesEnCours: { navireDefenseurId: navireId }, reactionsAbordageEnAttente: { navireDefenseurId: navireId } } }
  );

  // L'avatar ÉPHÉMÈRE du Fort n'a plus aucune utilité une fois retiré du
  // combat (voir Navire.estFort) — supprimé immédiatement, exactement comme
  // lorsqu'il est réduit au silence par les canons (voir resoudrePhaseAction).
  if (estFort) await Navire.deleteOne({ _id: navireId });

  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });

  const messageEphemere = estFort
    ? `🏳️ **${nomNavire}** se rend — la voie est libre pour débarquer (voir \`/bataille terrestre\` pour la suite du siège).`
    : `🏳️ **${nomNavire}** se rend et se retire de la bataille.`;
  await interaction.update({ content: messageEphemere, components: [] });

  if (bataille.camps.length <= 1) {
    const { campsCharges, parId } = await chargerFlotte(bataille);
    const messageFin = estFort
      ? `🏳️ **${nomNavire}** s'est rendu — la voie est libre pour débarquer (voir \`/bataille terrestre\` pour la suite du siège).`
      : `🏳️ **${nomNavire}** s'est rendu et se retire du combat.`;
    return terminerBatailleOuTraiterRendus(interaction.channel, bataille, campsCharges, parId, messageFin);
  }

  // Une reddition peut être le dernier choix manquant pour résoudre le round,
  // si les autres navires avaient déjà tous choisi leur manœuvre.
  const tousPrets = bataille.camps.every(c => c.navires.every(n => n.choixMouvement));
  if (tousPrets) {
    return resoudrePhaseMouvement(interaction.channel, bataille);
  }

  const messagePublic = estFort
    ? `🏳️ **${nomNavire}** (<@${interaction.user.id}>) se rend — la voie est libre pour débarquer (voir \`/bataille terrestre\` pour la suite du siège).`
    : `🏳️ **${nomNavire}** (<@${interaction.user.id}>) se rend et se retire de la bataille.`;
  return interaction.channel.send({ content: messagePublic });
}

// ------------------------------------------------------------------
// 💥 ACTION (défensive/rompre → OU → cible → tir/éperonnage/abordage)
// ------------------------------------------------------------------

async function envoyerSelectPremiereAction(interaction, bataille, navireId, isUpdate) {
  const navire = await Navire.findById(navireId);
  if (!navire) {
    const payload = { content: '❌ Navire introuvable (supprimé ?).', components: [] };
    return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
  }

  // Pas de "Rompre l'abordage" ici : ce n'est plus un choix pris à l'aveugle
  // par anticipation, c'est une réaction demandée séparément au défenseur une
  // fois qu'un abordage est effectivement lancé contre lui (voir
  // presenterProchaineReactionAbordage).
  const options = [
    { label: '🛡️ Manœuvre défensive', description: "Aucune attaque, réduit les chances d'être touché ce tour", value: 'defensive' }
  ];
  if (navire.estFort) {
    // Un Fort tire à pleine batterie sur une seule cible (pas de bords, batterie
    // fixe faisant face à toute la baie) et ne peut ni éperonner ni aborder.
    options.push({ label: '💥 Tirer (pleine batterie)', description: 'Toute la batterie sur une cible', value: 'tirerfort' });
  } else {
    options.push(
      { label: '💥 Tirer des bordées', description: 'Jusqu\'à deux cibles, une par bord (bâbord/tribord)', value: 'tirer' },
      { label: '⚓ Éperonner un navire', description: "Percuter une cible au contact (dégâts à l'autre ET à soi)", value: 'eperonner' }
    );
    if (navire.equipageActuel > 0) {
      options.push({ label: '⚓ Aborder un navire ennemi', description: "Combat d'équipage au contact — répétez pour continuer, jusqu'à capture éventuelle", value: 'aborder' });
    }
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_actionpremiere|${bataille._id}|${navireId}`)
    .setPlaceholder('Action de ce navire ce tour')
    .addOptions(options);

  const payload = { content: `Choisissez l'action de **${navire.nom}** :`, components: [new ActionRowBuilder().addComponents(select)] };
  return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
}

async function handleActionBtn(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_actionbtn_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'action') return interaction.reply({ content: "❌ Ce n'est pas la phase d'action.", flags: 64 });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.reply({ content: '❌ Vous ne participez pas à cette bataille.', flags: 64 });

  const mesNavires = camp.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixAction);
  if (mesNavires.length === 0) {
    return interaction.reply({ content: await messageRienAOrdonner(bataille, camp, interaction.user.id, 'action'), flags: 64 });
  }

  if (mesNavires.length === 1) {
    return envoyerSelectPremiereAction(interaction, bataille, mesNavires[0].navireId, false);
  }

  const naviresDocs = await Navire.find({ _id: { $in: mesNavires.map(n => n.navireId) } });
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_actionnavireselect|${battleId}`)
    .setPlaceholder('Quel navire ordonnez-vous en premier ?')
    .addOptions(naviresDocs.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));

  return interaction.reply({
    content: 'Vous commandez plusieurs navires dans cette bataille — choisissez celui à qui donner un ordre :',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleActionNavireSelect(interaction) {
  const [, battleId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });

  return envoyerSelectPremiereAction(interaction, bataille, interaction.values[0], true);
}

async function handleActionPremiereSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  const choix = interaction.values[0];
  if (choix === 'defensive') {
    return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'defensive' });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });

  if (choix === 'tirer') return demarrerTirBordees(interaction, bataille, navire);
  if (choix === 'tirerfort') return demarrerTirFort(interaction, bataille, navire);
  if (choix === 'eperonner') return demarrerEperonnage(interaction, bataille, navire);
  if (choix === 'aborder') return demarrerAbordage(interaction, bataille, camp, navire);

  return interaction.update({ content: '❌ Choix inconnu.', components: [] });
}

// Extrait de handleActionPremiereSelect : monte à l'abordage un navire ennemi
// au CONTACT (pas un Fort — rien à y saisir).
async function demarrerAbordage(interaction, bataille, camp, navire) {
  const contact = [];
  for (const c of bataille.camps) {
    if (c._id.equals(camp._id)) continue;
    for (const n of c.navires) {
      const [zoneCle] = zoneEntreNavires(bataille, navire._id, n.navireId);
      if (zoneCle === 'contact') contact.push(n.navireId);
    }
  }
  const docs = await Navire.find({ _id: { $in: contact } });
  const fortsAuContact = docs.filter(n => n.estFort);
  const abordables = docs.filter(n => !n.estFort);
  if (abordables.length === 0) {
    const message = fortsAuContact.length > 0
      ? `**${fortsAuContact[0].nom}** est au contact, mais on n'aborde pas un Fort (rien à saisir) — visez-le au canon, ou choisissez une autre cible.`
      : `Aucun navire ennemi au contact de **${navire.nom}** pour le moment — choisissez une autre action.`;
    return interaction.update({ content: message, components: [] });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_aborder|${bataille._id}|${navire._id}`)
    .setPlaceholder('Quel navire abordez-vous ?')
    .addOptions(abordables.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));

  return interaction.update({ content: `**${navire.nom}** — quel navire abordez-vous ?`, components: [new ActionRowBuilder().addComponents(select)] });
}

async function handleAborderCibleSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const navireCible = interaction.values[0];

  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'abordage', navireCible });
}

// ------------------------------------------------------------------
// 💥 BORDÉES (deux bords, deux cibles) — le cœur du système de cap
// ------------------------------------------------------------------

// Lit/écrit le brouillon de bordées en cours pour un navire (voir
// BatailleNavale.choixActionBrouillon).
function lireBrouillonAction(bataille, navireId) {
  for (const c of bataille.camps) {
    for (const n of c.navires) {
      if (n.navireId.equals(navireId)) return n.choixActionBrouillon;
    }
  }
  return null;
}
async function majBrouillonAction(bataille, camp, navireId, brouillon) {
  await BatailleNavale.findOneAndUpdate(
    { _id: bataille._id, camps: { $elemMatch: { _id: camp._id, 'navires.navireId': navireId } } },
    { $set: { 'camps.$[c].navires.$[n].choixActionBrouillon': brouillon } },
    { arrayFilters: [{ 'c._id': camp._id }, { 'n.navireId': navireId }] }
  );
}

// Classe les cibles ENNEMIES à portée d'un navire par le bord d'où sa batterie
// les prend (bâbord/tribord) selon son cap, ou les range dans l'angle mort
// proue/poupe (aucune bordée ne porte). Ne garde que les cibles qu'au moins un
// calibre servi peut atteindre à leur distance. Chaque entrée : {navireId, nom,
// estFort, zoneCle}.
async function ciblesTirParBord(bataille, navire) {
  const posMoi = bataille.positionsNavires.find(p => p.navireId.equals(navire._id));
  const cap = posMoi ? posMoi.cap : 0;
  const posParId = new Map(bataille.positionsNavires.map(p => [p.navireId.toString(), p]));
  const puissanceFeu = navires.calculerPuissanceFeuEffective(navire);
  const monCampId = bataille.camps.find(c => c.navires.some(n => n.navireId.equals(navire._id)))?._id;

  const brut = { babord: [], tribord: [], angle_mort: [] };
  for (const c of bataille.camps) {
    if (monCampId && c._id.equals(monCampId)) continue;
    for (const n of c.navires) {
      const [zoneCle, zoneDef] = zoneEntreNavires(bataille, navire._id, n.navireId);
      if (zoneCle === 'hors_de_portee') continue;
      const aDesCanons = zoneDef.calibresAutorises.some(cal => (navire.canons[cal] || 0) > 0 && puissanceFeu[cal] > 0);
      if (!aDesCanons) continue;
      const posCible = posParId.get(n.navireId.toString());
      const cote = (posMoi && posCible) ? navires.classerCoteCible(cap, posMoi, posCible) : 'angle_mort';
      brut[cote].push({ navireId: n.navireId, zoneCle });
    }
  }

  const ids = [...brut.babord, ...brut.tribord, ...brut.angle_mort].map(e => e.navireId);
  const docs = await Navire.find({ _id: { $in: ids } });
  const parId = new Map(docs.map(d => [d._id.toString(), d]));
  const res = {};
  for (const cote of ['babord', 'tribord', 'angle_mort']) {
    res[cote] = brut[cote].map(e => {
      const d = parId.get(e.navireId.toString());
      return { navireId: e.navireId, zoneCle: e.zoneCle, nom: d?.nom || 'Navire', estFort: !!d?.estFort };
    });
  }
  return res;
}

async function demarrerTirBordees(interaction, bataille, navire) {
  const camp = campDe(bataille, interaction.user.id);
  const cibles = await ciblesTirParBord(bataille, navire);
  if (cibles.babord.length + cibles.tribord.length === 0) {
    const hint = cibles.angle_mort.length > 0
      ? "Les navires à portée sont dans vos angles morts (proue/poupe) — virez pour les aligner sur un bord, ou éperonnez/abordez au contact."
      : 'Aucun ennemi à portée de vos bordées — rapprochez-vous.';
    return interaction.update({ content: `**${navire.nom}** ne peut tirer aucune bordée ce round. ${hint}`, components: [] });
  }
  await majBrouillonAction(bataille, camp, navire._id, { type: 'tir', tirs: [], cibleEnAttente: null });
  return presenterCoteTir(interaction, bataille, navire._id, cibles.babord.length > 0 ? 'babord' : 'tribord');
}

// Présente le choix de cible pour UN bord. Un bord sans cible est sauté
// (bâbord -> tribord -> finalisation).
async function presenterCoteTir(interaction, bataille, navireId, cote) {
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable.', components: [] });
  const cibles = await ciblesTirParBord(bataille, navire);
  const liste = cibles[cote] || [];
  if (liste.length === 0) {
    return cote === 'babord'
      ? presenterCoteTir(interaction, bataille, navireId, 'tribord')
      : finaliserTir(interaction, bataille, navireId);
  }

  const libelleCote = cote === 'babord' ? '◀️ Bâbord' : '▶️ Tribord';
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_tircible|${bataille._id}|${navireId}|${cote}`)
    .setPlaceholder(`${cote === 'babord' ? 'Bâbord' : 'Tribord'} — quelle cible ?`)
    .addOptions([
      ...liste.slice(0, 24).map(e => ({
        label: e.nom.slice(0, 100),
        description: `zone ${gameData.ZONES_COMBAT_NAVAL[e.zoneCle].label}`,
        value: e.navireId.toString()
      })),
      { label: `🚫 Ne pas tirer à ${cote === 'babord' ? 'bâbord' : 'tribord'}`, value: 'aucun' }
    ]);

  return interaction.update({
    content: `**${navire.nom}** — batterie ${libelleCote} : quelle cible ?`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleTirCibleSelect(interaction) {
  const [, battleId, navireId, cote] = interaction.customId.split('|');
  const value = interaction.values[0];
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  const suite = () => cote === 'babord'
    ? presenterCoteTir(interaction, bataille, navireId, 'tribord')
    : finaliserTir(interaction, bataille, navireId);

  if (value === 'aucun') return suite();

  const cible = await Navire.findById(value);
  if (!cible) return interaction.update({ content: '❌ Cible introuvable.', components: [] });

  const brouillon = lireBrouillonAction(bataille, navireId) || { type: 'tir', tirs: [], cibleEnAttente: null };

  // Un Fort cible n'a pas de mâts : coque d'office, pas de choix de partie.
  if (cible.estFort) {
    brouillon.tirs.push({ cote, navireCible: value, partie: 'coque' });
    await majBrouillonAction(bataille, camp, navireId, brouillon);
    return suite();
  }

  brouillon.cibleEnAttente = { cote, navireCible: value };
  await majBrouillonAction(bataille, camp, navireId, brouillon);

  const select = new StringSelectMenuBuilder()
    .setCustomId(`bataillenavale_tirpartie|${battleId}|${navireId}`)
    .setPlaceholder('Partie visée')
    .addOptions([{ label: 'Coque', value: 'coque' }, { label: 'Mâts', value: 'mats' }]);
  return interaction.update({
    content: `**${cible.nom}** (${cote === 'babord' ? '◀️ bâbord' : '▶️ tribord'}) — quelle partie visez-vous ?`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleTirPartieSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const partie = interaction.values[0];
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  const brouillon = lireBrouillonAction(bataille, navireId);
  if (!brouillon || !brouillon.cibleEnAttente) {
    return interaction.update({ content: '❌ Choix de tir perdu — recommencez votre action.', components: [] });
  }
  const { cote, navireCible } = brouillon.cibleEnAttente;
  brouillon.tirs.push({ cote, navireCible, partie });
  brouillon.cibleEnAttente = null;
  await majBrouillonAction(bataille, camp, navireId, brouillon);

  return cote === 'babord'
    ? presenterCoteTir(interaction, bataille, navireId, 'tribord')
    : finaliserTir(interaction, bataille, navireId);
}

// Clôt le choix de bordées : promeut le brouillon en choixAction (ou, si aucune
// cible n'a été pointée, tient les canons = manœuvre défensive).
async function finaliserTir(interaction, bataille, navireId) {
  const camp = campDe(bataille, interaction.user.id);
  const brouillon = lireBrouillonAction(bataille, navireId) || { tirs: [] };
  const tirs = brouillon.tirs || [];
  await majBrouillonAction(bataille, camp, navireId, null);

  if (tirs.length === 0) {
    return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'defensive' });
  }
  return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'tir', tirs });
}

// --- Fort : batterie unique, une seule cible, pas de bords ---
async function demarrerTirFort(interaction, bataille, navire) {
  const monCampId = bataille.camps.find(c => c.navires.some(n => n.navireId.equals(navire._id)))?._id;
  const enRange = [];
  for (const c of bataille.camps) {
    if (monCampId && c._id.equals(monCampId)) continue;
    for (const n of c.navires) {
      const [zoneCle] = zoneEntreNavires(bataille, navire._id, n.navireId);
      if (zoneCle !== 'hors_de_portee') enRange.push(n.navireId);
    }
  }
  if (enRange.length === 0) {
    return interaction.update({ content: `Aucun navire ennemi à portée de **${navire.nom}** — rien à canonner ce round.`, components: [] });
  }
  const docs = await Navire.find({ _id: { $in: enRange } });
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bnfortcible|${bataille._id}|${navire._id}`)
    .setPlaceholder('Quelle cible ?')
    .addOptions(docs.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));
  return interaction.update({ content: `**${navire.nom}** (Fort) — quelle cible pour la batterie ?`, components: [new ActionRowBuilder().addComponents(select)] });
}

async function handleTirFortCibleSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const navireCible = interaction.values[0];
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });

  const cible = await Navire.findById(navireCible);
  if (!cible) return interaction.update({ content: '❌ Cible introuvable.', components: [] });
  if (cible.estFort) {
    return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'tir', tirs: [{ cote: 'pleine', navireCible, partie: 'coque' }] });
  }
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bnfortpartie|${battleId}|${navireId}|${navireCible}`)
    .setPlaceholder('Partie visée')
    .addOptions([{ label: 'Coque', value: 'coque' }, { label: 'Mâts', value: 'mats' }]);
  return interaction.update({ content: `**${cible.nom}** — quelle partie visez-vous ?`, components: [new ActionRowBuilder().addComponents(select)] });
}

async function handleTirFortPartieSelect(interaction) {
  const [, battleId, navireId, navireCible] = interaction.customId.split('|');
  const partie = interaction.values[0];
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });
  return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'tir', tirs: [{ cote: 'pleine', navireCible, partie }] });
}

// --- Éperonnage : une cible au contact (l'étrave, pas les bords) ---
async function demarrerEperonnage(interaction, bataille, navire) {
  const monCampId = bataille.camps.find(c => c.navires.some(n => n.navireId.equals(navire._id)))?._id;
  const contact = [];
  for (const c of bataille.camps) {
    if (monCampId && c._id.equals(monCampId)) continue;
    for (const n of c.navires) {
      const [zoneCle] = zoneEntreNavires(bataille, navire._id, n.navireId);
      if (zoneCle === 'contact') contact.push(n.navireId);
    }
  }
  const docs = await Navire.find({ _id: { $in: contact } });
  const cibles = docs.filter(n => !n.estFort);
  const forts = docs.filter(n => n.estFort);
  if (cibles.length === 0) {
    const message = forts.length > 0
      ? `**${forts[0].nom}** est au contact mais on n'éperonne pas un Fort — visez-le au canon.`
      : `Aucun navire ennemi au contact de **${navire.nom}** pour éperonner — rapprochez-vous jusqu'au contact.`;
    return interaction.update({ content: message, components: [] });
  }
  const degats = gameData.DEGATS_EPERON[navire.eperon];
  const retour = Math.max(1, Math.round(degats * gameData.RETOUR_EPERONNAGE[navire.eperon]));
  const select = new StringSelectMenuBuilder()
    .setCustomId(`bneperon|${bataille._id}|${navire._id}`)
    .setPlaceholder('Quel navire éperonnez-vous ?')
    .addOptions(cibles.slice(0, 25).map(n => ({ label: n.nom, value: n._id.toString() })));
  return interaction.update({
    content: `**${navire.nom}** — quel navire éperonnez-vous ? (${degats} PV à la cible, ${retour} PV encaissés en retour)`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleEperonnerCibleSelect(interaction) {
  const [, battleId, navireId] = interaction.customId.split('|');
  const navireCible = interaction.values[0];
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.update({ content: '❌ Bataille introuvable.', components: [] });
  if (bataille.statut !== 'action') return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.update({ content: '❌ Vous ne participez pas à cette bataille.', components: [] });
  return finaliserChoixAction(interaction, bataille, camp, navireId, { type: 'eperonnage', navireCible });
}

// Applique des dégâts de coque et les pertes d'équipage qui vont avec :
// pertes régulières proportionnelles au coup, PLUS une débandade catastrophique
// (une seule fois) si ce coup fait franchir à la coque le seuil "en train de
// couler" ou "coulé" pour la première fois du combat (voir
// gameData.PERTES_EQUIPAGE_CATASTROPHE). Renvoie le total de marins perdus.
function appliquerDegatsCoque(navireCible, degats) {
  const etatAvant = navires.getEtatCoque(navireCible);
  navireCible.pvCoqueActuel = Math.max(0, navireCible.pvCoqueActuel - degats);

  let pertes = Math.min(navires.calculerPertesEquipage(navireCible, 'coque', degats), navireCible.equipageActuel);
  navireCible.equipageActuel -= pertes;

  const etatApres = navires.getEtatCoque(navireCible);
  const seuilCatastrophe = gameData.PERTES_EQUIPAGE_CATASTROPHE[etatApres.cle];
  if (etatApres.cle !== etatAvant.cle && seuilCatastrophe) {
    const pertesCatastrophe = Math.min(Math.round(navireCible.equipageActuel * seuilCatastrophe), navireCible.equipageActuel);
    navireCible.equipageActuel -= pertesCatastrophe;
    pertes += pertesCatastrophe;
  }

  return pertes;
}

// Dégâts de mâts : pertes régulières uniquement (le gréement qui cède tue moins
// de monde qu'une brèche dans la coque — pas de palier catastrophique ici).
function appliquerDegatsMats(navireCible, degats) {
  navireCible.pvMatsActuel = Math.max(0, navireCible.pvMatsActuel - degats);
  const pertes = Math.min(navires.calculerPertesEquipage(navireCible, 'mats', degats), navireCible.equipageActuel);
  navireCible.equipageActuel -= pertes;
  return pertes;
}

// Résout l'action d'UN navire attaquant (tir/éperonnage/défensive — l'abordage
// est seulement collecté ici, voir collecterAbordageDuRound, sa résolution
// attend la réaction du défenseur) contre SA cible choisie.
//
// RÉSOLUTION SIMULTANÉE : cette fonction n'applique AUCUN dégât elle-même.
// Elle jette les dés contre l'état de DÉBUT DE ROUND (personne ne perd sa
// puissance de feu, sa vitesse ou sa cible à cause d'un coup reçu dans le même
// round) et pousse le résultat dans ctx.frappes ; resoudrePhaseAction applique
// ensuite toutes les frappes d'un bloc. Avant ça, les camps étaient résolus
// séquentiellement (un camp résolu plus tard subissait déjà les dégâts des
// précédents) : la simulation Monte-Carlo montrait que le premier camp de la
// liste gagnait 82-99% des duels équilibrés — un avantage d'ordre de création
// de camp, invisible pour les joueurs et contraire aux "choix secrets
// simultanés" du design. Une cible déjà hors de combat AVANT ce round reste
// une cible perdue (tir sans effet) ; une cible qui coule PENDANT ce round
// encaisse quand même les bordées de ce round (tout le monde a tiré en même
// temps).
function resoudreTirOuEperonnage(navireAttaquant, choixAttaquant, ctx) {
  const { bataille, parId, choixParId, frappes } = ctx;

  if (choixAttaquant.type === 'defensive') {
    frappes.push({ texte: `🛡️ **${navireAttaquant.nom}** manœuvre défensivement.` });
    return;
  }
  if (choixAttaquant.type === 'abordage') {
    frappes.push({ texte: `⚔️ **${navireAttaquant.nom}** lance les grappins et se prépare à l'abordage !` });
    return;
  }
  // Choix posé d'office sur un navire déjà agrippé (voir forcerActionsAutomatiques) :
  // il ne tire pas et ne manœuvre pas, son round se joue à la phase de mêlée.
  if (choixAttaquant.type === 'melee') {
    frappes.push({ texte: `⚔️ **${navireAttaquant.nom}** est agrippé à l'ennemi — on se bat au sabre sur les ponts, pas un canon ne tire.` });
    return;
  }

  if (choixAttaquant.type === 'eperonnage') {
    const navireCible = parId.get(choixAttaquant.navireCible?.toString());
    if (!navireCible || !navires.getEtatCoque(navireCible).peutCombattre) {
      frappes.push({ texte: `⚓ **${navireAttaquant.nom}** visait une cible déjà hors de combat — éperonnage sans effet.` });
      return;
    }
    // Un Fort ne s'arrache pas de ses fondations pour percuter quoi que ce soit.
    if (navireAttaquant.estFort) {
      frappes.push({ texte: `⚓ **${navireAttaquant.nom}** est un Fort : il ne peut pas éperonner.` });
      return;
    }
    const [zoneCle] = zoneEntreNavires(bataille, navireAttaquant._id, navireCible._id);
    if (zoneCle !== 'contact') {
      frappes.push({ texte: `⚓ **${navireAttaquant.nom}** ne peut pas éperonner : la cible n'est plus au contact.` });
      return;
    }

    // Éperonner SANS éperon est possible (étrave nue), mais l'assaillant encaisse
    // toujours une part du choc sur sa coque (voir gameData.RETOUR_EPERONNAGE).
    // Les deux dégâts sont poussés comme des frappes distinctes : ils s'appliquent
    // dans la même passe simultanée que le reste du round, avec leurs pertes.
    const eperon = navireAttaquant.eperon;
    const degats = gameData.DEGATS_EPERON[eperon];
    const degatsRetour = Math.max(1, Math.round(degats * gameData.RETOUR_EPERONNAGE[eperon]));
    frappes.push({
      prefixe: eperon === 'aucun'
        ? `⚓ **${navireAttaquant.nom}**, sans éperon, jette son étrave contre **${navireCible.nom}** : ${degats} PV (coque).`
        : `⚓ **${navireAttaquant.nom}** éperonne **${navireCible.nom}** (${gameData.MATERIAUX_NAVIRES.eperons[eperon].label}) : ${degats} PV (coque).`,
      cibleId: navireCible._id.toString(),
      partie: 'coque',
      degats
    });
    frappes.push({
      prefixe: `   ↩️ Le choc en retour ouvre la coque de **${navireAttaquant.nom}** : ${degatsRetour} PV.`,
      cibleId: navireAttaquant._id.toString(),
      partie: 'coque',
      degats: degatsRetour
    });
    return;
  }

  if (choixAttaquant.type === 'tir') {
    // Jusqu'à DEUX bordées ce round (une par bord), chacune sur sa propre cible.
    // La puissance de feu servable est calculée UNE fois : chaque bord y puise sa
    // demi-batterie (voir resoudreUneBordee), donc tirer des deux bords ≈ engager
    // toute la batterie, répartie sur deux ennemis.
    const puissanceFeu = navires.calculerPuissanceFeuEffective(navireAttaquant);
    for (const tir of (choixAttaquant.tirs || [])) {
      resoudreUneBordee(navireAttaquant, tir, puissanceFeu, ctx);
    }
    return;
  }
}

// Résout UNE bordée (un bord) contre UNE cible : jette les dés de touche et
// pousse une frappe dans ctx.frappes (appliquée plus tard, simultanément). Le
// nombre de canons engagés dépend du bord :
//   • 'babord'  = moitié SUPÉRIEURE de la batterie servable (arrondi haut) ;
//   • 'tribord' = moitié INFÉRIEURE (arrondi bas) — les deux bords ensemble
//     somment donc à la batterie entière, répartie sur deux cibles ;
//   • 'pleine'  = toute la batterie (Fort : batterie fixe, pas de bords).
// Nombre de canons d'un calibre engagés par un bord : bâbord = moitié haute,
// tribord = moitié basse (les deux somment à la batterie servable entière),
// 'pleine' = tout (Fort). Extrait pour être testable isolément.
function nombreCanonsBord(cote, servables) {
  if (cote === 'pleine') return servables;
  return cote === 'babord' ? Math.ceil(servables / 2) : Math.floor(servables / 2);
}

function resoudreUneBordee(navireAttaquant, tir, puissanceFeu, ctx) {
  const { bataille, parId, choixParId, frappes } = ctx;
  const libelleCote = tir.cote === 'babord' ? '◀️ bâbord' : tir.cote === 'tribord' ? '▶️ tribord' : '';
  const prefixeCote = libelleCote ? `(${libelleCote}) ` : '';

  const navireCible = parId.get(tir.navireCible?.toString());
  if (!navireCible || !navires.getEtatCoque(navireCible).peutCombattre) {
    frappes.push({ texte: `💥 **${navireAttaquant.nom}** ${prefixeCote}visait une cible déjà hors de combat — tir sans effet.` });
    return;
  }

  const [zoneCle, zoneDef] = zoneEntreNavires(bataille, navireAttaquant._id, navireCible._id);
  if (zoneCle === 'hors_de_portee') {
    frappes.push({ texte: `💥 **${navireAttaquant.nom}** ${prefixeCote}: **${navireCible.nom}** est passé hors de portée — tir sans effet.` });
    return;
  }

  const choixCible = choixParId.get(navireCible._id.toString()) || {};
  const manoeuvreDefensive = choixCible.type === 'defensive';
  const vitesseCible = navires.calculerVitesseFinale(navireCible);
  const palierVitesse = gameData.MOD_TOUCHER_VITESSE_CIBLE.find(p => vitesseCible <= p.max);

  let seuil = gameData.SEUIL_TOUCHER_BASE
    + zoneDef.modToucher
    + gameData.MOD_TOUCHER_ARCHETYPE_CIBLE[navireCible.archetype]
    + palierVitesse.mod
    + (manoeuvreDefensive ? gameData.MOD_TOUCHER_MANOEUVRE_DEFENSIVE : 0);
  seuil = Math.min(gameData.SEUIL_TOUCHER_MAX, Math.max(gameData.SEUIL_TOUCHER_MIN, seuil));

  let canonsTotal = 0;
  let touchesTotal = 0;
  let degatsTotal = 0;
  const detail = [];

  for (const calibre of zoneDef.calibresAutorises) {
    const servables = puissanceFeu[calibre];
    if (!servables || servables <= 0) continue;
    const nombreCanons = nombreCanonsBord(tir.cote, servables);
    if (nombreCanons <= 0) continue;

    let touches = 0;
    for (let i = 0; i < nombreCanons; i++) {
      if (Math.random() < seuil) touches++;
    }
    canonsTotal += nombreCanons;
    touchesTotal += touches;
    degatsTotal += touches * gameData.DEGATS_CANONS[calibre][tir.partie];
    detail.push(`${gameData.POIDS_CANONS[calibre].label} ${touches}/${nombreCanons}`);
  }

  if (canonsTotal === 0) {
    frappes.push({ texte: `💥 **${navireAttaquant.nom}** ${prefixeCote}n'a plus de canons/servants disponibles pour ce bord.` });
    return;
  }

  frappes.push({
    prefixe: `💥 **${navireAttaquant.nom}** ${libelleCote ? libelleCote + ' ' : ''}tire sur **${navireCible.nom}** (${tir.partie}) — ${detail.join(' · ')} → ${touchesTotal}/${canonsTotal} touchent, ${degatsTotal} PV.`,
    cibleId: navireCible._id.toString(),
    partie: tir.partie,
    degats: degatsTotal
  });
}

// ------------------------------------------------------------------
// ⚔️ ABORDAGE (combat d'équipage, navire contre navire)
// ------------------------------------------------------------------

// Diviseurs par défaut de la formule d'abordage — dans l'outil MJ manuel dont
// cette formule est reprise, ils sont ajustables par appel ; ici l'abordage se
// déclenche depuis un bouton joueur (pas d'option de commande), donc fixés en
// constante. NON CONFIRMÉ, ajustable.
const DIVISEUR_ABORDAGE_ATTAQUANT = 20;
const DIVISEUR_ABORDAGE_DEFENSEUR = 20;
const PLAFOND_PERTES_ABORDAGE = 200;

// Résout UN ROUND de mêlée entre DEUX navires précis. Le corps-à-corps ne
// s'arrête PAS de lui-même : tant que les deux équipages tiennent, les grappins
// restent accrochés et un nouveau round de mêlée s'enchaîne (voir
// BatailleNavale.abordagesEnCours) — le défenseur peut tenter de rompre à chaque
// round, l'attaquant n'a plus à « relancer » l'abordage. Reprend telle quelle la
// formule de combat terrestre du design : jets 1d10 indépendants et simultanés
// dans les deux sens, pertes = effectif adverse × son propre jet ÷ son propre
// diviseur, plafonnées à 200 ET à l'effectif adverse restant. Aucune fin de
// combat automatique ici — seul un effectif à 0 est un événement notable, géré
// par l'appelant (voir resoudreMeleeDUnePaire) ; une reddition avant ça reste
// arbitrée par le MJ en RP.
function resoudreAbordage(navireAttaquant, navireDefenseur) {
  const effectifAttaquant = navireAttaquant.equipageActuel;
  const effectifDefenseur = navireDefenseur.equipageActuel;

  // Jets INDÉPENDANTS et SIMULTANÉS : chacun frappe l'effectif de DÉBUT de
  // round de l'autre (les pertes ne s'appliquent qu'après les deux jets), sinon
  // le premier résolu prendrait un avantage invisible.
  const { d10: d10Attaquant, pertes: pertesDefenseur } = jeterPertes(
    effectifAttaquant, effectifDefenseur, DIVISEUR_ABORDAGE_ATTAQUANT, PLAFOND_PERTES_ABORDAGE
  );
  const { d10: d10Defenseur, pertes: pertesAttaquant } = jeterPertes(
    effectifDefenseur, effectifAttaquant, DIVISEUR_ABORDAGE_DEFENSEUR, PLAFOND_PERTES_ABORDAGE
  );

  navireDefenseur.equipageActuel = Math.max(0, effectifDefenseur - pertesDefenseur);
  navireAttaquant.equipageActuel = Math.max(0, effectifAttaquant - pertesAttaquant);

  const texte = `⚔️ **Abordage** — ${navireAttaquant.nom} (${effectifAttaquant} hommes) contre ${navireDefenseur.nom} (${effectifDefenseur} hommes) :\n`
    + `${navireAttaquant.nom} inflige d10(${d10Attaquant}) × ${effectifAttaquant} ÷ ${DIVISEUR_ABORDAGE_ATTAQUANT} = **${pertesDefenseur}** perte(s) à ${navireDefenseur.nom}.\n`
    + `${navireDefenseur.nom} inflige d10(${d10Defenseur}) × ${effectifDefenseur} ÷ ${DIVISEUR_ABORDAGE_DEFENSEUR} = **${pertesAttaquant}** perte(s) à ${navireAttaquant.nom}.\n`
    + `Effectifs après ce round : ${navireAttaquant.nom} **${navireAttaquant.equipageActuel}**, ${navireDefenseur.nom} **${navireDefenseur.equipageActuel}**.`;

  return {
    texte,
    defenseurAneanti: navireDefenseur.equipageActuel <= 0,
    attaquantRepousse: navireAttaquant.equipageActuel <= 0
  };
}

// Collecte (sans rien résoudre) la tentative d'abordage d'UN navire attaquant
// (n) ce round, si son choix d'action en est un — plusieurs abordages
// peuvent être lancés le même round (plusieurs navires par camp, plusieurs
// camps). La résolution réelle (avec la réaction "tenter de rompre" du
// défenseur) attend la sous-phase abordage_reaction, une fois que TOUS les
// navires ont choisi leur action ce round (voir
// presenterProchaineReactionAbordage) — le défenseur doit savoir qu'il est
// ciblé avant de décider, ce qui ne peut plus se résoudre à l'aveugle dans
// cette même passe.
function collecterAbordageDuRound(n, ctx) {
  const { bataille, parId, lignes, abordagesLances } = ctx;
  if (n.choixAction?.type !== 'abordage') return;

  const attaquant = parId.get(n.navireId.toString());
  const defenseur = parId.get(n.choixAction.navireCible?.toString());

  if (!attaquant || !navires.getEtatCoque(attaquant).peutCombattre) return; // coulé avant son tour ce round
  if (!defenseur || !navires.getEtatCoque(defenseur).peutCombattre) {
    lignes.push(`⚔️ **${attaquant.nom}** ne peut pas monter à l'abordage — sa cible n'est déjà plus en état de combattre.`);
    return;
  }

  const [zoneCle] = zoneEntreNavires(bataille, attaquant._id, defenseur._id);
  if (zoneCle !== 'contact') {
    lignes.push(`⚔️ **${attaquant.nom}** ne peut pas lancer l'abordage (hors de contact).`);
    return;
  }

  abordagesLances.push({ navireAttaquantId: attaquant._id, navireDefenseurId: defenseur._id });
}

// Fusionne les abordages RÉCIPROQUES : si A aborde B ET B aborde A le même
// round, ce n'est pas deux abordages mais UN SEUL corps-à-corps — sans cette
// fusion, resoudreAbordage tournait deux fois sur la même paire dans le même
// round et doublait les pertes des deux équipages (et on demandait à chacun des
// deux capitaines s'il voulait « rompre » l'abordage qu'il venait lui-même de
// lancer). La paire fusionnée est marquée "mutuel" : elle se résout directement,
// sans passer par la question « tentez-vous de rompre ? » (voir
// presenterProchaineReactionAbordage). Le premier des deux collectés reste
// l'« attaquant » — un rôle purement nominal ici, la formule de mêlée est
// symétrique (mêmes diviseurs des deux côtés).
function fusionnerAbordagesMutuels(abordagesLances) {
  const paires = [];
  const vus = new Map(); // clé non ordonnée "idA|idB" -> entrée déjà retenue

  for (const a of abordagesLances) {
    const att = a.navireAttaquantId.toString();
    const def = a.navireDefenseurId.toString();
    const cle = [att, def].sort().join('|');

    const existante = vus.get(cle);
    if (existante) {
      // Même paire déjà vue : soit c'est la réciproque (A→B puis B→A), soit un
      // doublon exact. Dans les deux cas, une seule mêlée.
      existante.mutuel = true;
      continue;
    }

    const entree = { navireAttaquantId: a.navireAttaquantId, navireDefenseurId: a.navireDefenseurId, mutuel: false };
    vus.set(cle, entree);
    paires.push(entree);
  }

  return paires;
}

// Enregistre le choix d'action d'un navire ; dès que TOUS les navires encore
// en état de combattre de TOUS les camps ont choisi, résout le round.
async function finaliserChoixAction(interaction, bataille, camp, navireId, choix) {
  // Même correctif que finaliserChoixMouvement, généralisé à N navires ET N camps.
  bataille = await BatailleNavale.findOneAndUpdate(
    { _id: bataille._id, camps: { $elemMatch: { _id: camp._id, 'navires.navireId': navireId } } },
    { $set: { 'camps.$[c].navires.$[n].choixAction': choix } },
    { arrayFilters: [{ 'c._id': camp._id }, { 'n.navireId': navireId }], new: true }
  );

  const monCampAJour = campDe(bataille, interaction.user.id);
  const mesNaviresRestants = monCampAJour.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixAction);
  if (mesNaviresRestants.length > 0) {
    return envoyerSelectPremiereAction(interaction, bataille, mesNaviresRestants[0].navireId, true);
  }

  const tousPrets = bataille.camps.every(c => c.navires.every(n => n.choixAction));
  if (!tousPrets) {
    return interaction.update({ content: "✅ Action enregistrée, en attente des autres navires.", components: [] });
  }

  await interaction.update({ content: '✅ Action enregistrée, résolution en cours...', components: [] });
  return resoudrePhaseAction(interaction.channel, bataille);
}

// ⏭️ Passer : débloque en un clic TOUS les navires encore sans ordre de ce
// capitaine pour la phase d'action (choix par défaut : "manœuvre défensive").
async function handleActionPasserButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_actionpasser_', '');
  let bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'action') return interaction.reply({ content: "❌ Ce n'est pas la phase d'action.", flags: 64 });

  const camp = campDe(bataille, interaction.user.id);
  if (!camp) return interaction.reply({ content: '❌ Vous ne participez pas à cette bataille.', flags: 64 });

  const naviresAPasser = camp.navires.filter(n => n.capitaineId === interaction.user.id && !n.choixAction);
  if (naviresAPasser.length === 0) {
    return interaction.reply({ content: await messageRienAOrdonner(bataille, camp, interaction.user.id, 'action'), flags: 64 });
  }

  const arrayFilters = [{ 'c._id': camp._id }, ...naviresAPasser.map((n, i) => ({ [`n${i}.navireId`]: n.navireId }))];
  const set = {};
  naviresAPasser.forEach((n, i) => { set[`camps.$[c].navires.$[n${i}].choixAction`] = { type: 'defensive' }; });

  bataille = await BatailleNavale.findOneAndUpdate(
    { _id: bataille._id },
    { $set: set },
    { arrayFilters, new: true }
  );

  const tousPrets = bataille.camps.every(c => c.navires.every(n => n.choixAction));
  if (!tousPrets) {
    return interaction.reply({ content: `⏭️ Vos ${naviresAPasser.length} navire(s) restant(s) adoptent une manœuvre défensive, en attente des autres.`, flags: 64 });
  }

  await interaction.reply({ content: '⏭️ Vous passez, résolution en cours...', flags: 64 });
  return resoudrePhaseAction(interaction.channel, bataille);
}

async function resoudrePhaseAction(channel, bataille) {
  const { parId, campsCharges, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return channel.send({ content: "❌ Bataille annulée : un des navires n'existe plus." });
  }

  const choixParId = new Map();
  for (const c of bataille.camps) for (const n of c.navires) choixParId.set(n.navireId.toString(), n.choixAction);

  const lignes = [];
  const frappes = [];
  // lignes reste dans le ctx pour la passe 2 (collecterAbordageDuRound y
  // pousse directement ses messages d'abordage invalide — elle s'exécute
  // APRÈS l'application des frappes, donc l'ordre du récap reste correct).
  const ctx = { bataille, parId, choixParId, frappes, lignes };

  // Passe 1a : chaque navire jette ses dés contre l'état de DÉBUT de round
  // (resoudreTirOuEperonnage n'applique plus rien lui-même — voir son
  // commentaire : la résolution séquentielle donnait au premier camp de la
  // liste 82-99% de victoires en duel équilibré).
  for (const c of bataille.camps) {
    for (const n of c.navires) resoudreTirOuEperonnage(parId.get(n.navireId.toString()), n.choixAction, ctx);
  }

  // Passe 1b : application SIMULTANÉE de toutes les frappes (les pertes
  // d'équipage, qui dépendent de l'état au moment de l'impact, se calculent
  // ici, frappe par frappe).
  for (const f of frappes) {
    if (f.degats === undefined) {
      lignes.push(f.texte);
      continue;
    }
    const cible = parId.get(f.cibleId);
    const pertes = f.partie === 'coque'
      ? appliquerDegatsCoque(cible, f.degats)
      : appliquerDegatsMats(cible, f.degats);
    lignes.push(`${f.prefixe}${pertes > 0 ? ` 💀 ${pertes} marin(s) perdu(s).` : ''}`);
  }

  // Passe 2 : abordages LANCÉS ce round (après les tirs, pour laisser une
  // chance de riposter avant que les grappins ne soient lancés) — collectés
  // seulement, la résolution attend la réaction du défenseur.
  const abordagesLances = [];
  const ctxAbordage = { ...ctx, abordagesLances };
  for (const c of bataille.camps) {
    for (const n of c.navires) collecterAbordageDuRound(n, ctxAbordage);
  }

  const tousNavires = bataille.camps.flatMap(c => c.navires.map(n => parId.get(n.navireId.toString())));
  await Promise.all(tousNavires.map(n => n.save()));

  // Remis à null pour TOUS les navires une fois leurs choix lus/appliqués —
  // sans ça, choixAction restait renseigné d'un round sur l'autre et
  // "avez-vous déjà choisi ?" répondait "oui" dès le round suivant, même pour
  // un navire qui n'avait encore rien choisi ce nouveau round (empêchant
  // aussi bien d'agir que de Passer).
  for (const c of bataille.camps) {
    for (const n of c.navires) { n.choixAction = null; n.choixActionBrouillon = null; }
  }

  // Snapshot AVANT élagage : le récap de CE round doit encore montrer les
  // navires/camps qui viennent d'être anéantis (💀), pas seulement les survivants.
  const campsAvantElagage = campsCharges;
  let contenu = lignes.join('\n');

  // Élagage : un navire coulé par tir/éperonnage sort immédiatement du combat
  // (pas de décision à prendre, contrairement à un abordage résolu — voir plus
  // bas). Un camp tombé à 0 navire est retiré ; les paires de distancesNavires
  // référençant un navire qui n'existe plus dans aucun camp sont purgées (ce
  // qui purge aussi, mécaniquement, toutes les paires d'un camp éliminé).
  for (const c of bataille.camps) {
    c.navires = c.navires.filter(n => navires.getEtatCoque(parId.get(n.navireId.toString())).peutCombattre);
  }
  bataille.camps = bataille.camps.filter(c => c.navires.length > 0);
  const naviresVivants = new Set(bataille.camps.flatMap(c => c.navires.map(n => n.navireId.toString())));

  // Un Fort réduit au silence ne déclenche RIEN d'automatique sur la colonie —
  // juste la voie libre pour un débarquement (voir Navire.estFort) : la
  // conquête reste décidée par une bataille terrestre séparée. Son avatar
  // ÉPHÉMÈRE est supprimé aussitôt (il n'a plus aucune utilité — ses stats
  // seront recalculées à neuf à la prochaine défense, comme le faisait déjà
  // l'ancien siège naval 1v1).
  const fortsSilences = [...parId.values()].filter(n => n.estFort && !naviresVivants.has(n._id.toString()));
  for (const fort of fortsSilences) {
    contenu += `\n\n🏰 **${fort.nom}** est réduit au silence — la voie est libre pour débarquer (voir \`/bataille terrestre\` pour la suite du siège).`;
  }
  if (fortsSilences.length > 0) {
    await Navire.deleteMany({ _id: { $in: fortsSilences.map(f => f._id) } });
  }

  bataille.distancesNavires = bataille.distancesNavires.filter(d =>
    naviresVivants.has(d.navireA.toString()) && naviresVivants.has(d.navireB.toString())
  );
  bataille.positionsNavires = bataille.positionsNavires.filter(p => naviresVivants.has(p.navireId.toString()));
  // Un abordage lancé par/contre un navire coulé par tir/éperonnage ce même
  // round est annulé — plus rien à réagir.
  const abordagesValides = abordagesLances.filter(a =>
    naviresVivants.has(a.navireAttaquantId.toString()) && naviresVivants.has(a.navireDefenseurId.toString())
  );

  if (bataille.camps.length <= 1) {
    return terminerBatailleOuTraiterRendus(channel, bataille, campsAvantElagage, parId, contenu);
  }

  // ── SOUS-PHASE DE MÊLÉE, en fin de round ────────────────────────────────
  // Le corps-à-corps s'inscrit DANS le round, il ne le remplace pas : les autres
  // navires viennent de manœuvrer et de tirer normalement, et c'est seulement
  // maintenant que les équipages accrochés s'étripent. Un grappin qui tient
  // rejouera sa mêlée au round suivant, à la même place — mais entre-temps, toute
  // la flotte aura manœuvré et tiré : plus personne n'attend que la mêlée se
  // termine pour bouger.
  //
  // La file de travail réunit :
  //   • les grappins DÉJÀ accrochés (rounds précédents), qui rejouent une mêlée ;
  //   • les grappins qui viennent de s'accrocher ce round-ci, les abordages
  //     réciproques étant fusionnés en une seule mêlée (fusionnerAbordagesMutuels).
  const nouveauxGrappins = fusionnerAbordagesMutuels(abordagesValides);
  const dejaAccroches = new Set(bataille.abordagesEnCours.map(
    g => [g.navireAttaquantId.toString(), g.navireDefenseurId.toString()].sort().join('|')
  ));
  for (const g of nouveauxGrappins) {
    const cle = [g.navireAttaquantId.toString(), g.navireDefenseurId.toString()].sort().join('|');
    if (!dejaAccroches.has(cle)) bataille.abordagesEnCours.push(g);
  }

  if (bataille.abordagesEnCours.length > 0) {
    bataille.reactionsAbordageEnAttente = bataille.abordagesEnCours.map(g => ({
      navireAttaquantId: g.navireAttaquantId,
      navireDefenseurId: g.navireDefenseurId,
      mutuel: Boolean(g.mutuel)
    }));
    bataille.statut = 'abordage_reaction';

    const embed = construireEmbedBataille(campsAvantElagage,
      `${contenu}\n\n⚔️ **Corps-à-corps** — ${bataille.abordagesEnCours.length} navire(s) accroché(s). `
      + 'Les équipages s\'affrontent au sabre ; le combat naval reprendra juste après.');
    await channel.send({ ...attacherCarte(embed, bataille, parId), components: [] });
    return presenterProchaineReactionAbordage(channel, bataille);
  }

  return relancerPhaseMouvement(channel, bataille, campsAvantElagage, parId, contenu);
}

// Rend la main au combat naval : nouveau round, phase de mouvement. Les navires
// encore agrippés (abordagesEnCours) y sont forcés « cap gardé, en panne » par
// forcerMouvementsAutomatiques — ils ne bougent pas, mais tous les AUTRES
// manœuvrent normalement.
async function relancerPhaseMouvement(channel, bataille, campsCharges, parId, contenu) {
  bataille.statut = 'mouvement';
  forcerMouvementsAutomatiques(bataille, parId);
  await bataille.save();

  const accroches = naviresAuCorpsACorps(bataille).size;
  const note = accroches > 0
    ? `\n⚔️ ${accroches} navire(s) restent accroché(s) au corps-à-corps : ils ne manœuvrent pas, la mêlée reprendra en fin de round.`
    : '';

  const embed = construireEmbedBataille(campsCharges,
    `${contenu ? `${contenu}\n\n` : ''}🌊 **Phase de mouvement** — round suivant.${note}`);
  const bouton = boutonsPhaseMouvement(bataille);
  return channel.send({ ...attacherCarte(embed, bataille, parId), components: [bouton] });
}

// Retire une paire de grappins de abordagesEnCours (mêlée finie : rompue,
// tranchée par l'anéantissement d'un équipage, ou paire devenue caduque).
function decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId) {
  bataille.abordagesEnCours = bataille.abordagesEnCours.filter(g =>
    !(g.navireAttaquantId.equals(navireAttaquantId) && g.navireDefenseurId.equals(navireDefenseurId))
  );
}

// Résout UN round de mêlée pour UNE paire de grappins, en tenant compte de la
// réaction du défenseur (a-t-il tenté de couper les grappins ?). Met à jour les
// navires ET la bataille (files abordagesEnCours / abordagesEnAttente), mais ne
// sauvegarde PAS la bataille (l'appelant enchaîne dessus). Renvoie le texte à
// afficher, ou null si la paire est devenue caduque (navire disparu).
//
// Trois issues possibles :
//   • grappins coupés          -> la paire quitte abordagesEnCours, le combat naval reprend ;
//   • un équipage anéanti      -> la paire quitte abordagesEnCours et rejoint abordagesEnAttente
//                                 (décision Piller/Capturer/Relâcher/Saborder du vainqueur) ;
//   • les deux tiennent encore -> la paire RESTE dans abordagesEnCours : nouveau round de mêlée.
async function resoudreMeleeDUnePaire(bataille, paire, tenteDeRompre) {
  const { navireAttaquantId, navireDefenseurId } = paire;
  const [navireAttaquant, navireDefenseur] = await Promise.all([
    Navire.findById(navireAttaquantId),
    Navire.findById(navireDefenseurId)
  ]);

  if (!navireAttaquant || !navireDefenseur
      || !navires.getEtatCoque(navireAttaquant).peutCombattre
      || !navires.getEtatCoque(navireDefenseur).peutCombattre) {
    decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
    return null;
  }

  let texte;
  let defenseurAneanti = false;
  let attaquantRepousse = false;

  if (tenteDeRompre) {
    // Chance proportionnelle aux effectifs en présence. NON CONFIRMÉ, ajustable.
    const total = navireDefenseur.equipageActuel + navireAttaquant.equipageActuel;
    const chanceRompre = total > 0 ? navireDefenseur.equipageActuel / total : 0;

    if (Math.random() < chanceRompre) {
      decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
      await Promise.all([navireAttaquant.save(), navireDefenseur.save()]);
      return `🔓 **${navireDefenseur.nom}** coupe les grappins et se dégage de **${navireAttaquant.nom}** — pas de mêlée. `
        + `Les deux navires repassent sous les ordres de leur capitaine dès la phase de mouvement, au début du round suivant.`;
    }

    // Échec : les hommes continuent de s'étriper, exactement comme s'il n'avait
    // rien tenté (la tentative ne coûte pas le round de mêlée).
    const resultat = resoudreAbordage(navireAttaquant, navireDefenseur);
    texte = `🔓 **${navireDefenseur.nom}** tente de couper les grappins... échec ! Le corps-à-corps continue.\n\n${resultat.texte}`;
    defenseurAneanti = resultat.defenseurAneanti;
    attaquantRepousse = resultat.attaquantRepousse;
  } else {
    const resultat = resoudreAbordage(navireAttaquant, navireDefenseur);
    texte = resultat.texte;
    defenseurAneanti = resultat.defenseurAneanti;
    attaquantRepousse = resultat.attaquantRepousse;
  }

  if (defenseurAneanti && !attaquantRepousse) {
    texte += `\n\n🏴‍☠️ Navire pris — équipage de **${navireDefenseur.nom}** anéanti.`;
    bataille.abordagesEnAttente.push({ navireVainqueurId: navireAttaquant._id, navireVaincuId: navireDefenseur._id });
    decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
  } else if (attaquantRepousse && !defenseurAneanti) {
    texte += `\n\n❌ Assaut repoussé — équipage de **${navireAttaquant.nom}** anéanti.`;
    bataille.abordagesEnAttente.push({ navireVainqueurId: navireDefenseur._id, navireVaincuId: navireAttaquant._id });
    decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
  } else if (attaquantRepousse && defenseurAneanti) {
    // Les deux équipages tombent au même round : personne ne peut décider du
    // sort de personne. On décroche quand même, sinon la mêlée boucle
    // indéfiniment sur deux ponts vides (0 homme contre 0 homme, 0 perte).
    texte += `\n\n💀 **${navireAttaquant.nom}** et **${navireDefenseur.nom}** : les deux équipages sont anéantis — issue confuse, à trancher en RP.`;
    decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
  } else {
    texte += `\n\n⚔️ Les deux équipages tiennent — les grappins restent accrochés. Ces deux navires ne manœuvreront `
      + `ni ne tireront au prochain round, et leur mêlée reprendra en fin de round. Le reste de la flotte, lui, combat normalement.`;
  }

  await Promise.all([navireAttaquant.save(), navireDefenseur.save()]);
  return texte;
}

// Présente la réaction "tenter de rompre ?" pour la PREMIÈRE paire encore à
// jouer ce round de mêlée — les suivantes sont présentées une à la fois, après
// chaque réponse. Sauvegarde systématiquement en entrant. Une fois la file vide,
// délègue à continuerApresAbordage, qui rend la main au combat naval (nouveau
// round complet : mouvement puis action) même s'il reste des grappins accrochés.
//
// Les paires MUTUELLES (les deux capitaines ont choisi d'aborder l'autre) sont
// résolues d'office, sans question : demander « voulez-vous rompre ? » à
// quelqu'un qui vient lui-même de lancer les grappins n'a aucun sens. Le drapeau
// est consommé — dès le round de mêlée SUIVANT, le défenseur reprend sa chance
// de rompre comme dans tout autre corps-à-corps.
async function presenterProchaineReactionAbordage(channel, bataille) {
  await bataille.save();

  while (bataille.reactionsAbordageEnAttente.length > 0) {
    const paire = bataille.reactionsAbordageEnAttente[0];

    if (!paire.mutuel) break; // il faut demander au défenseur : on sort de la boucle

    bataille.reactionsAbordageEnAttente.shift();
    const grappin = bataille.abordagesEnCours.find(g =>
      g.navireAttaquantId.equals(paire.navireAttaquantId) && g.navireDefenseurId.equals(paire.navireDefenseurId)
    );
    if (grappin) grappin.mutuel = false; // consommé : le round suivant redemandera

    const texte = await resoudreMeleeDUnePaire(bataille, paire, false);
    await bataille.save();

    if (texte) {
      const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
        .setDescription(`⚔️ Les deux équipages se ruent l'un sur l'autre — abordage réciproque, une seule mêlée.\n\n${texte}`);
      await channel.send({ embeds: [embed] });
    }
  }

  if (bataille.reactionsAbordageEnAttente.length === 0) {
    return continuerApresAbordage(channel, bataille);
  }

  const { navireAttaquantId, navireDefenseurId } = bataille.reactionsAbordageEnAttente[0];
  const [navireAttaquant, navireDefenseur] = await Promise.all([
    Navire.findById(navireAttaquantId),
    Navire.findById(navireDefenseurId)
  ]);
  if (!navireAttaquant || !navireDefenseur || !navires.getEtatCoque(navireAttaquant).peutCombattre || !navires.getEtatCoque(navireDefenseur).peutCombattre) {
    bataille.reactionsAbordageEnAttente.shift();
    decrocherGrappins(bataille, navireAttaquantId, navireDefenseurId);
    return presenterProchaineReactionAbordage(channel, bataille);
  }

  const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
    .setDescription(
      `⚔️ **${navireAttaquant.nom}** est accroché à **${navireDefenseur.nom}** — `
      + `${navireAttaquant.equipageActuel} hommes contre ${navireDefenseur.equipageActuel}.\n\n`
      + `Le capitaine de **${navireDefenseur.nom}** peut tenter de couper les grappins pour se dégager `
      + `(chance proportionnelle aux effectifs en présence). **En cas d'échec, la mêlée se déroule quand même.**`
    );
  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_rompretenter_${bataille._id}`).setLabel('🔓 Tenter de rompre').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`bataillenavale_rompreignorer_${bataille._id}`).setLabel('⚔️ Continuer le combat').setStyle(ButtonStyle.Secondary),
    boutonForcerCloture(bataille)
  );
  return channel.send({ embeds: [embed], components: [boutons] });
}

// Seul le capitaine du navire DÉFENSEUR de la PROCHAINE réaction en file (ou
// un MJ) peut répondre.
async function estCapitaineDefenseurReaction(interaction, bataille) {
  if (estMJ(interaction)) return true;
  const prochain = bataille.reactionsAbordageEnAttente[0];
  if (!prochain) return false;
  return interaction.user.id === capitaineDe(bataille, prochain.navireDefenseurId);
}

// Réponse du défenseur (tenter de rompre, ou continuer le combat) pour la
// première paire en file — la mêlée se résout aussitôt (voir resoudreMeleeDUnePaire).
async function handleReponseAbordageButton(interaction, tenteDeRompre) {
  const battleId = interaction.customId.replace(tenteDeRompre ? 'bataillenavale_rompretenter_' : 'bataillenavale_rompreignorer_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage_reaction' || bataille.reactionsAbordageEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineDefenseurReaction(interaction, bataille))) {
    return interaction.reply({ content: '❌ Seul le capitaine du navire visé (ou un MJ) peut décider.', flags: 64 });
  }

  const paire = bataille.reactionsAbordageEnAttente.shift();
  const texte = await resoudreMeleeDUnePaire(bataille, paire, tenteDeRompre);

  const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
    .setDescription(texte || '⚠️ Corps-à-corps abandonné (navire introuvable ou hors de combat).');
  await interaction.update({ embeds: [embed], components: [] });

  return presenterProchaineReactionAbordage(interaction.channel, bataille);
}

async function handleRompreTenterButton(interaction) {
  return handleReponseAbordageButton(interaction, true);
}

async function handleRompreIgnorerButton(interaction) {
  return handleReponseAbordageButton(interaction, false);
}

// Présente la décision Piller/Capturer/Relâcher/Saborder pour la PREMIÈRE
// entrée de la file d'abordages en attente — les suivantes (s'il y en a)
// seront présentées une à la fois, après chaque décision terminale (voir
// continuerApresAbordage). Piller N'EST PAS terminal : elle accumule un panier
// de mouvements (voir handleAbordagePillerQteModalSubmit) qui ne s'applique
// qu'à la validation (handleAbordagePanierValiderButton, qui rappelle cette
// même fonction SANS dépiler la file), répétable tant que le capitaine n'a pas
// choisi Capturer, Relâcher ou Saborder pour clore cette entrée.
async function presenterProchainAbordageEnAttente(channel, bataille, campsCharges, parId, contenu) {
  const prochain = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([
    Navire.findById(prochain.navireVainqueurId),
    Navire.findById(prochain.navireVaincuId)
  ]);
  if (!navireVainqueur || !navireVaincu) {
    bataille.abordagesEnAttente.shift();
    bataille.panierPillage = [];
    return continuerApresAbordage(channel, bataille);
  }

  const embed = construireEmbedBataille(campsCharges,
    `${contenu}\n\nLe capitaine de **${navireVainqueur.nom}** doit décider du sort de **${navireVaincu.nom}**.`);
  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bataillenavale_abordagepiller_${bataille._id}`).setLabel('📦 Piller').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bataillenavale_abordagecapturer_${bataille._id}`).setLabel('🏴‍☠️ Capturer le navire').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`bataillenavale_abordagerelacher_${bataille._id}`).setLabel('🔓 Relâcher').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bataillenavale_abordagesaborder_${bataille._id}`).setLabel('⚓ Saborder').setStyle(ButtonStyle.Secondary),
    boutonForcerCloture(bataille)
  );
  return channel.send({ ...attacherCarte(embed, bataille, parId), components: [boutons] });
}

// Retire un navire (capturé/pillé-et-relâché/sabordé) du camp où il se trouve
// encore — les navires impliqués dans un abordage restent dans leur camp
// jusqu'à cette étape (voir resoudrePhaseAction). Un camp tombé à 0 navire est
// retiré ; les paires de distancesNavires référençant un navire disparu sont purgées.
function retirerNavireDuCombat(bataille, navireId) {
  for (const c of bataille.camps) {
    c.navires = c.navires.filter(n => !n.navireId.equals(navireId));
  }
  bataille.camps = bataille.camps.filter(c => c.navires.length > 0);
  const naviresVivants = new Set(bataille.camps.flatMap(c => c.navires.map(n => n.navireId.toString())));
  bataille.distancesNavires = bataille.distancesNavires.filter(d =>
    naviresVivants.has(d.navireA.toString()) && naviresVivants.has(d.navireB.toString())
  );
  bataille.positionsNavires = bataille.positionsNavires.filter(p => naviresVivants.has(p.navireId.toString()));

  // Un navire qui quitte le combat emmène ses grappins avec lui : toute mêlée en
  // cours qui l'implique s'arrête là. Sans ça, abordagesEnCours gardait une paire
  // pointant vers un navire absent du combat et continuerApresAbordage relançait
  // indéfiniment un round de mêlée fantôme.
  bataille.abordagesEnCours = bataille.abordagesEnCours.filter(g =>
    naviresVivants.has(g.navireAttaquantId.toString()) && naviresVivants.has(g.navireDefenseurId.toString())
  );
  bataille.reactionsAbordageEnAttente = bataille.reactionsAbordageEnAttente.filter(r =>
    naviresVivants.has(r.navireAttaquantId.toString()) && naviresVivants.has(r.navireDefenseurId.toString())
  );
}

// Suite après une décision Piller/Capturer/Relâcher/Saborder (ou une entrée abandonnée
// faute de navire retrouvé) : vérifie si un camp est désormais éliminé, sinon
// présente la prochaine décision en file ou reprend la phase de mouvement.
async function continuerApresAbordage(channel, bataille) {
  const { campsCharges, parId, complet } = await chargerFlotte(bataille);
  if (!complet) {
    await BatailleNavale.deleteOne({ _id: bataille._id });
    return channel.send({ content: "❌ Bataille annulée : un des navires n'existe plus." });
  }

  // Vider la file des décisions AVANT de conclure la bataille : avec les
  // navires rendus, terminerBatailleOuTraiterRendus peut empiler PLUSIEURS
  // prises alors qu'il ne reste déjà qu'un seul camp — si on testait
  // camps.length <= 1 d'abord, on reconclurait la bataille dès la 1re prise
  // traitée et les suivantes seraient perdues. (Dans le flux d'abordage
  // classique, un navire vaincu ne quitte son camp qu'à sa décision, donc
  // quand camps.length tombe à 1 la file est déjà vide — l'ordre est neutre.)
  if (bataille.abordagesEnAttente.length > 0) {
    // Corrige un oubli : sans ce statut, handleAbordageCapturerButton/Piller/
    // Saborder (qui exigent statut === 'abordage') rejetaient TOUJOURS la
    // décision avec "rien à décider" — ce statut n'était jamais posé nulle part.
    bataille.statut = 'abordage';
    await bataille.save();
    return presenterProchainAbordageEnAttente(channel, bataille, campsCharges, parId, '⚔️ Abordage suivant :');
  }

  if (bataille.camps.length <= 1) {
    return terminerBatailleOuTraiterRendus(channel, bataille, campsCharges, parId, '');
  }

  // La sous-phase de mêlée de CE round est terminée : on rend la main au combat
  // naval, même s'il reste des grappins accrochés. Les navires encore agrippés
  // resteront immobiles (forcerMouvementsAutomatiques) et rejoueront leur mêlée
  // en fin de round — mais toute la flotte, elle, manœuvre et tire normalement.
  //
  // Purge de sécurité : une paire dont un navire a quitté le combat (coulé,
  // capturé, sabordé) est déjà retirée par retirerNavireDuCombat, mais on
  // revérifie ici contre les camps réellement à jour — un grappin fantôme
  // immobiliserait à tout jamais un navire qui n'a plus d'adversaire en face.
  const naviresEngages = new Set(bataille.camps.flatMap(c => c.navires.map(n => n.navireId.toString())));
  bataille.abordagesEnCours = bataille.abordagesEnCours.filter(g =>
    naviresEngages.has(g.navireAttaquantId.toString()) && naviresEngages.has(g.navireDefenseurId.toString())
  );

  return relancerPhaseMouvement(channel, bataille, campsCharges, parId, '');
}

// Bascule vers la décision Piller/Capturer/Relâcher/Saborder (même file que pour un
// abordage classique) pour les navires rendus (voir bataille.naviresRendus)
// dont le camp N'EST PAS l'unique camp restant — donc a perdu la bataille. Le
// premier navire du camp vainqueur sert de "représentant" pour la permission
// de décider (même convention que le fondateur de handleDemarrerButton) : son
// capitaine, ou un MJ, décide du sort de chaque navire rendu perdant. Sans
// vainqueur net (égalité/fuite) ou si aucun navire rendu n'est concerné, clôt
// directement la bataille.
async function terminerBatailleOuTraiterRendus(channel, bataille, campsCharges, parId, contenu) {
  const campGagnant = bataille.camps.length === 1 ? bataille.camps[0] : null;
  const rendusPerdants = campGagnant
    ? bataille.naviresRendus.filter(nr => !nr.campId.equals(campGagnant._id))
    : [];

  if (rendusPerdants.length > 0) {
    const navireVainqueurId = campGagnant.navires[0].navireId;
    bataille.abordagesEnAttente.push(...rendusPerdants.map(nr => ({ navireVainqueurId, navireVaincuId: nr.navireId })));
    bataille.naviresRendus = bataille.naviresRendus.filter(nr => nr.campId.equals(campGagnant._id));
    bataille.statut = 'abordage';
    await bataille.save();

    const embed = construireEmbedBataille(campsCharges,
      `${contenu}\n\n🏳️ ${rendusPerdants.length} navire(s) rendu(s) du camp vaincu — à traiter (piller/capturer/relâcher/saborder).`);
    await channel.send({ embeds: [embed], components: [] });
    return presenterProchainAbordageEnAttente(channel, bataille, campsCharges, parId, '⚔️ Sort des navires rendus :');
  }

  bataille.statut = 'termine';
  contenu += bataille.camps.length === 1
    ? `\n\n🏆 Le camp **${bataille.camps[0].nom}** remporte la bataille !`
    : '\n\n💀 Tous les camps encore engagés ont été anéantis simultanément — égalité sanglante.';
  await sauvegarderOuSupprimer(bataille);
  return channel.send({ embeds: [construireEmbedBataille(campsCharges, contenu)] });
}

// Seul le capitaine du navire vainqueur de la PROCHAINE décision d'abordage en
// file (ou un MJ) peut décider.
async function estCapitaineVainqueurAbordage(interaction, bataille) {
  if (estMJ(interaction)) return true;
  const prochain = bataille.abordagesEnAttente[0];
  if (!prochain) return false;
  return interaction.user.id === capitaineDe(bataille, prochain.navireVainqueurId);
}

// 🏴‍☠️ Capturer : le navire vaincu rejoint le vainqueur EN L'ÉTAT — stats,
// cargaison et canons intacts (rien n'est modifié ici, seule sa propriété
// change) — change de capitaine (et de statut PNJ, aligné sur le vainqueur) —
// même principe que /navire mj transferer. Son équipage nommé ne sert pas
// automatiquement le nouveau capitaine sans son accord, il redevient libre
// (voir commands/equipage.js).
async function handleAbordageCapturerButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagecapturer_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    bataille.abordagesEnAttente.shift();
    bataille.panierPillage = [];
    await interaction.update({ content: '⚠️ Décision abandonnée (navire introuvable).', components: [] });
    return continuerApresAbordage(interaction.channel, bataille);
  }

  // La prise change de mains : les DEUX identités du capitaine suivent celles du
  // navire vainqueur. Ne transmettre que capitaineId laisserait la prise
  // rattachée au personnage vaincu (capitainePersonnageId périmé) — sa bourse
  // paierait les réparations et son grade profiterait des promotions, alors que
  // le navire appartient désormais au vainqueur (voir utils/personnages.js).
  navireVaincu.capitaineId = navireVainqueur.capitaineId;
  navireVaincu.capitainePersonnageId = navireVainqueur.capitainePersonnageId;
  navireVaincu.estPNJ = navireVainqueur.estPNJ;
  await navireVaincu.save();

  await DemandeEquipage.deleteMany({ navireId: navireVaincu._id, statut: 'attente' });
  // L'équipage nommé du navire pris redevient libre. Couvre au passage le cas
  // limite du capitaine qui capture le navire sur lequel il servait autrefois :
  // il en devient capitaine, donc il en sort forcément comme membre — un
  // capitaine ne figure jamais sur le rôle d'équipage d'un navire (voir
  // commands/butin.js, où ce cumul faisait disparaître sa part de butin).
  await Personnage.updateMany({ navireId: navireVaincu._id }, { navireId: null });

  bataille.abordagesEnAttente.shift();
  bataille.panierPillage = [];
  retirerNavireDuCombat(bataille, navireVaincuId);

  const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
    .setDescription(`🏴‍☠️ **${navireVaincu.nom}** est capturé par <@${navireVainqueur.capitaineId}> — il rejoint sa flotte.`);
  await interaction.update({ embeds: [embed], components: [] });
  return continuerApresAbordage(interaction.channel, bataille);
}

// 📦 Piller / échanger : un PANIER de mouvements (prendre depuis le vaincu ET/
// OU déposer depuis le vainqueur) s'accumule sans toucher aux navires
// (bataille.panierPillage), puis se valide et s'applique D'UN COUP (voir
// handleAbordagePanierValiderButton). Répétable (le bouton Piller peut être
// recliqué pour ajouter un autre mouvement) tant que le capitaine n'a pas
// finalisé avec Capturer/Relâcher/Saborder (voir presenterProchainAbordageEnAttente).
//
// Pourquoi un panier et pas un transfert immédiat par mouvement : un dépôt et
// un retrait qui se COMPENSENT globalement (ex. déposer 5 canons pour faire de
// la place, puis prendre 20 rhum) peuvent chacun, pris isolément et dans le
// mauvais ordre, dépasser un plafond de cale que le total net ne dépasse pas.
// En n'appliquant/vérifiant qu'au moment de la validation, sur l'impact NET du
// panier entier, l'ordre dans lequel les mouvements ont été ajoutés n'a plus
// d'importance (voir calculerImpactNetPanier).
// Canons d'un calibre qu'un navire peut céder : ceux en batterie ET ceux
// arrimés en cale (voir models/Navire.js#canonsEnCale) — pour le pilleur, un
// canon est un canon, qu'il soit sur son affût ou dans la soute.
function canonsCessibles(navire, calibre) {
  return (navire.canons[calibre] || 0) + navires.getCanonsEnCale(navire, calibre);
}

// Retire des canons à un navire, en puisant D'ABORD dans la cale : on ne
// démonte la batterie que s'il n'y a plus de pièces en soute à céder.
function retirerCanons(navire, calibre, quantite) {
  const depuisCale = Math.min(quantite, navires.getCanonsEnCale(navire, calibre));
  if (depuisCale > 0) navire.canonsEnCale[calibre] = navires.getCanonsEnCale(navire, calibre) - depuisCale;
  const depuisBatterie = quantite - depuisCale;
  if (depuisBatterie > 0) navire.canons[calibre] = (navire.canons[calibre] || 0) - depuisBatterie;
}

function construireOptionsPillage(navireVainqueur, navireVaincu, panier) {
  const dejaReserve = (direction, type, cle) => panier
    .filter(m => m.direction === direction && m.type === type && m.cle === cle)
    .reduce((s, m) => s + m.quantite, 0);

  const options = [];
  for (const r of listeRessources()) {
    const dispoPrendre = navires.getQuantiteCargaison(navireVaincu, r.cle) - dejaReserve('prendre', 'res', r.cle);
    if (dispoPrendre > 0) options.push({ label: `📥 Prendre ${r.emoji} ${r.label} — ${dispoPrendre} en cale (vaincu)`, value: `prendre|res|${r.cle}` });
    const dispoDeposer = navires.getQuantiteCargaison(navireVainqueur, r.cle) - dejaReserve('deposer', 'res', r.cle);
    if (dispoDeposer > 0) options.push({ label: `📤 Déposer ${r.emoji} ${r.label} — ${dispoDeposer} à bord (vous)`, value: `deposer|res|${r.cle}` });
  }
  for (const calibre of navires.CALIBRES) {
    const labelCanon = gameData.POIDS_CANONS[calibre].label;
    const dispoPrendre = canonsCessibles(navireVaincu, calibre) - dejaReserve('prendre', 'canon', calibre);
    if (dispoPrendre > 0) options.push({ label: `📥 Prendre 💣 ${labelCanon} — ${dispoPrendre} à bord (vaincu)`, value: `prendre|canon|${calibre}` });
    const dispoDeposer = canonsCessibles(navireVainqueur, calibre) - dejaReserve('deposer', 'canon', calibre);
    if (dispoDeposer > 0) options.push({ label: `📤 Déposer 💣 ${labelCanon} — ${dispoDeposer} à bord (vous)`, value: `deposer|canon|${calibre}` });
  }
  return options;
}

function libellePillage(type, cle) {
  return type === 'res' ? (infoRessource(cle)?.label || cle) : gameData.POIDS_CANONS[cle].label;
}

function coutCaleUnitairePillage(type, cle) {
  return type === 'res' ? 1 : gameData.POIDS_CANONS[cle].cale;
}

// Impact net (en unités de cale) du panier entier sur chaque navire — positif
// = charge davantage, négatif = allège. Toujours exactement opposé pour les
// deux navires (transfert pur entre les deux, rien n'est créé ni détruit).
function calculerImpactNetPanier(panier) {
  let net = 0;
  for (const m of panier) {
    const cout = m.quantite * coutCaleUnitairePillage(m.type, m.cle);
    net += m.direction === 'prendre' ? cout : -cout;
  }
  return { vainqueur: net, vaincu: -net };
}

function resumePanier(panier) {
  if (panier.length === 0) return '_Aucun mouvement en attente._';
  const ligne = (direction, emoji, label) => {
    const items = panier.filter(m => m.direction === direction);
    if (items.length === 0) return null;
    return `${emoji} **${label}** : ` + items.map(m => `${m.quantite} ${libellePillage(m.type, m.cle)}`).join(', ');
  };
  return [ligne('prendre', '📥', 'Prendre'), ligne('deposer', '📤', 'Déposer')].filter(Boolean).join('\n');
}

// Message + composants du "plan de travail" ephémère de pillage : rappel du
// panier en cours, select pour ajouter un mouvement (si encore quelque chose à
// échanger), et Valider/Vider si le panier n'est pas vide. Reconstruit à
// chaque étape (bouton Piller, après ajout au panier) pour rester à jour.
function construireReponsePillage(battleId, navireVainqueur, navireVaincu, panier) {
  const options = construireOptionsPillage(navireVainqueur, navireVaincu, panier);
  const contenu = [`📦 **Pillage / échange avec ${navireVaincu.nom}**`, resumePanier(panier)].join('\n');

  const composants = [];
  if (options.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`bataillenavale_abordagepillerressource|${battleId}`)
      .setPlaceholder('Ajouter un mouvement (prendre ou déposer)...')
      .addOptions(options.slice(0, 25));
    composants.push(new ActionRowBuilder().addComponents(select));
  }
  if (panier.length > 0) {
    composants.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bataillenavale_abordagepanierValider_${battleId}`).setLabel("✅ Valider l'échange").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`bataillenavale_abordagepanierVider_${battleId}`).setLabel('🗑️ Vider').setStyle(ButtonStyle.Secondary)
    ));
  }

  return { content: contenu, components: composants };
}

async function handleAbordagePillerButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagepiller_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    return interaction.reply({ content: '❌ Un des deux navires est introuvable.', flags: 64 });
  }

  const { content, components } = construireReponsePillage(battleId, navireVainqueur, navireVaincu, bataille.panierPillage);
  if (components.length === 0) {
    return interaction.reply({ content: `❌ Il n'y a rien à échanger entre **${navireVainqueur.nom}** et **${navireVaincu.nom}** (cales et canons vides des deux côtés).`, flags: 64 });
  }
  return interaction.reply({ content, components, flags: 64 });
}

async function handleAbordagePillerRessourceSelect(interaction) {
  const battleId = interaction.customId.split('|')[1];
  const [direction, type, cle] = interaction.values[0].split('|');

  const modal = new ModalBuilder()
    .setCustomId(`bataillenavale_abordagepillerqte|${battleId}|${direction}|${type}|${cle}`)
    .setTitle(`${direction === 'prendre' ? 'Prendre' : 'Déposer'} : ${libellePillage(type, cle)}`.slice(0, 45));
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('quantite').setLabel('Quantité').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6)
  ));
  return interaction.showModal(modal);
}

// Ajoute un mouvement au panier (fusionné avec une entrée existante de même
// direction/type/clé) — ne touche PAS encore aux navires, voir
// handleAbordagePanierValiderButton pour l'application effective.
async function handleAbordagePillerQteModalSubmit(interaction) {
  const [, battleId, direction, type, cle] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim());
  if (!Number.isInteger(quantite) || quantite <= 0) {
    return interaction.reply({ content: '❌ Quantité invalide (entier positif attendu).', flags: 64 });
  }

  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    return interaction.reply({ content: '❌ Un des deux navires est introuvable.', flags: 64 });
  }

  const navireSource = direction === 'prendre' ? navireVaincu : navireVainqueur;
  const dejaReserve = bataille.panierPillage
    .filter(m => m.direction === direction && m.type === type && m.cle === cle)
    .reduce((s, m) => s + m.quantite, 0);
  const disponible = (type === 'res' ? navires.getQuantiteCargaison(navireSource, cle) : canonsCessibles(navireSource, cle)) - dejaReserve;

  if (quantite > disponible) {
    return interaction.reply({
      content: `❌ **${navireSource.nom}** n'a que ${disponible} ${libellePillage(type, cle)} disponible(s) au-delà de ce déjà mis en attente (vous en demandez ${quantite}).`,
      flags: 64
    });
  }

  const existant = bataille.panierPillage.find(m => m.direction === direction && m.type === type && m.cle === cle);
  if (existant) existant.quantite += quantite;
  else bataille.panierPillage.push({ direction, type, cle, quantite });
  await bataille.save();

  const { content, components } = construireReponsePillage(battleId, navireVainqueur, navireVaincu, bataille.panierPillage);
  return interaction.reply({ content: `✅ Ajouté au panier.\n\n${content}`, components, flags: 64 });
}

async function handleAbordagePanierViderButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagepanierVider_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  bataille.panierPillage = [];
  await bataille.save();
  return interaction.update({ content: '🗑️ Panier vidé — aucun mouvement en attente.', components: [] });
}

// ✅ Valide TOUT le panier de pillage/échange en une seule fois : vérifie
// d'abord que chaque mouvement est encore possible (le stock a pu bouger
// entre-temps), puis calcule l'impact NET sur la cale des DEUX navires
// (calculerImpactNetPanier) et le compare au plafond de chacun — jamais
// mouvement par mouvement. Un dépôt et un retrait qui se compensent
// globalement passent donc toujours, quel que soit l'ordre dans lequel ils ont
// été ajoutés au panier (voir la note sur construireOptionsPillage).
// Tout-ou-rien : si un seul mouvement ou le plafond global échoue, RIEN n'est
// appliqué.
async function handleAbordagePanierValiderButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagepanierValider_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }
  if (bataille.panierPillage.length === 0) {
    return interaction.reply({ content: '❌ Le panier est vide — rien à valider.', flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    return interaction.reply({ content: '❌ Un des deux navires est introuvable.', flags: 64 });
  }

  for (const m of bataille.panierPillage) {
    const navireSource = m.direction === 'prendre' ? navireVaincu : navireVainqueur;
    const dispo = m.type === 'res' ? navires.getQuantiteCargaison(navireSource, m.cle) : canonsCessibles(navireSource, m.cle);
    if (dispo < m.quantite) {
      return interaction.reply({
        content: `❌ Le panier n'est plus valide : **${navireSource.nom}** n'a plus que ${dispo} ${libellePillage(m.type, m.cle)} (${m.quantite} attendu(s)). Videz le panier et recommencez.`,
        flags: 64
      });
    }
  }

  const { vainqueur: netVainqueur, vaincu: netVaincu } = calculerImpactNetPanier(bataille.panierPillage);
  const pourcentSurcharge = Math.round(gameData.SURCHARGE_MAX_CALE * 100);
  if (netVainqueur > 0 && netVainqueur > navires.calculerBudgetCaleRestant(navireVainqueur)) {
    return interaction.reply({
      content: `❌ Cet échange chargerait trop **${navireVainqueur.nom}** (+${netVainqueur}t net, marge restante ${Math.floor(navires.calculerBudgetCaleRestant(navireVainqueur))}t avec la surcharge de ${pourcentSurcharge}%). Déposez plus, ou prenez moins.`,
      flags: 64
    });
  }
  if (netVaincu > 0 && netVaincu > navires.calculerBudgetCaleRestant(navireVaincu)) {
    return interaction.reply({
      content: `❌ Cet échange chargerait trop **${navireVaincu.nom}** (+${netVaincu}t net, marge restante ${Math.floor(navires.calculerBudgetCaleRestant(navireVaincu))}t avec la surcharge de ${pourcentSurcharge}%). Prenez plus, ou déposez moins.`,
      flags: 64
    });
  }

  // Les canons reçus qui dépassent le plafond de l'archétype ne sont PAS montés :
  // ils descendent en cale, comme du fret inutile au combat (voir
  // utils/navires.js#repartirCanonsRecus). Sans ça, un Sloop qui pillait un
  // Galion repartait avec 56 pièces en batterie sur une coque qui en tient 14.
  const arrimages = [];
  for (const m of bataille.panierPillage) {
    const [depuis, vers] = m.direction === 'prendre' ? [navireVaincu, navireVainqueur] : [navireVainqueur, navireVaincu];
    if (m.type === 'res') {
      navires.modifierCargaison(depuis, m.cle, -m.quantite);
      navires.modifierCargaison(vers, m.cle, m.quantite);
    } else {
      retirerCanons(depuis, m.cle, m.quantite);
      const { enCale } = navires.repartirCanonsRecus(vers, m.cle, m.quantite);
      if (enCale > 0) {
        arrimages.push(`⚠️ **${vers.nom}** : ${enCale}× ${gameData.POIDS_CANONS[m.cle].label} arrimé(s) en cale — sa coque ne peut pas en armer davantage (${gameData.ARCHETYPES_NAVIRES[vers.archetype].canonsMax} canons max). Ils ne tirent pas, mais pèsent.`);
      }
    }
  }

  const resume = resumePanier(bataille.panierPillage);
  bataille.panierPillage = [];
  await Promise.all([navireVainqueur.save(), navireVaincu.save(), bataille.save()]);

  const detail = [resume, ...arrimages].join('\n');
  await interaction.reply({ content: `✅ Échange validé avec **${navireVaincu.nom}**.\n${detail}`, flags: 64 });

  const { campsCharges, parId, complet } = await chargerFlotte(bataille);
  if (!complet) return;
  return presenterProchainAbordageEnAttente(interaction.channel, bataille, campsCharges, parId,
    `📦 Échange conclu avec **${navireVaincu.nom}**.\n${detail}`);
}

// 🔓 Relâcher : clôt cette entrée d'abordage sans capturer le navire — le
// vaincu repart avec son propre capitaine et ce qu'il lui reste (après
// d'éventuels pillages précédents). Remplace l'ancien "Piller et relâcher"
// tout-ou-rien : on pille au coup par coup (bouton Piller, répétable) puis on
// relâche une fois qu'on a pris ce qu'on voulait.
async function handleAbordageRelacherButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagerelacher_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    bataille.abordagesEnAttente.shift();
    bataille.panierPillage = [];
    await interaction.update({ content: '⚠️ Décision abandonnée (navire introuvable).', components: [] });
    return continuerApresAbordage(interaction.channel, bataille);
  }

  bataille.abordagesEnAttente.shift();
  bataille.panierPillage = [];
  retirerNavireDuCombat(bataille, navireVaincuId);

  const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
    .setDescription(`🔓 **${navireVaincu.nom}** est relâché par **${navireVainqueur.nom}** — repart avec ce qu'il lui reste.`);
  await interaction.update({ embeds: [embed], components: [] });
  return continuerApresAbordage(interaction.channel, bataille);
}

// ⚓ Saborder : le navire vaincu coule (même état que perdre un combat au
// canon — PV de coque et de mâts à 0, voir utils/navires.js#getEtatCoque) au
// lieu d'être capturé ou pillé. Son équipage est déjà anéanti à ce stade (voir
// resoudreAbordage), rien d'autre à nettoyer.
async function handleAbordageSaborderButton(interaction) {
  const battleId = interaction.customId.replace('bataillenavale_abordagesaborder_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) return interaction.reply({ content: '❌ Bataille introuvable.', flags: 64 });
  if (bataille.statut !== 'abordage' || bataille.abordagesEnAttente.length === 0) {
    return interaction.reply({ content: "❌ Il n'y a rien à décider pour cette bataille.", flags: 64 });
  }
  if (!(await estCapitaineVainqueurAbordage(interaction, bataille))) {
    return interaction.reply({ content: "❌ Seul le capitaine vainqueur de l'abordage (ou un MJ) peut décider.", flags: 64 });
  }

  const { navireVainqueurId, navireVaincuId } = bataille.abordagesEnAttente[0];
  const [navireVainqueur, navireVaincu] = await Promise.all([Navire.findById(navireVainqueurId), Navire.findById(navireVaincuId)]);
  if (!navireVainqueur || !navireVaincu) {
    bataille.abordagesEnAttente.shift();
    bataille.panierPillage = [];
    await interaction.update({ content: '⚠️ Décision abandonnée (navire introuvable).', components: [] });
    return continuerApresAbordage(interaction.channel, bataille);
  }

  navireVaincu.pvCoqueActuel = 0;
  navireVaincu.pvMatsActuel = 0;
  await navireVaincu.save();

  bataille.abordagesEnAttente.shift();
  bataille.panierPillage = [];
  retirerNavireDuCombat(bataille, navireVaincuId);

  const embed = new EmbedBuilder().setTitle('⚔️ Bataille navale').setColor(0x8B0000)
    .setDescription(`⚓ **${navireVaincu.nom}** est sabordé par **${navireVainqueur.nom}** — coulé, perdu définitivement.`);
  await interaction.update({ embeds: [embed], components: [] });
  return continuerApresAbordage(interaction.channel, bataille);
}

// Clôture manuelle par un MJ, à n'importe quelle phase (attente/mouvement/
// action/abordage) — supprime la bataille sans vainqueur ni effet sur les
// navires, pour débloquer un combat abandonné (voir boutonForcerCloture ci-dessus).
async function handleForcerClotureButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  }
  const battleId = interaction.customId.replace('bataillenavale_forcercloture_', '');
  const bataille = await BatailleNavale.findById(battleId);
  if (!bataille) {
    return interaction.update({ content: '❌ Cette bataille a déjà été clôturée.', components: [] });
  }

  await nettoyerFortsRestants(bataille);
  await BatailleNavale.deleteOne({ _id: bataille._id });

  return interaction.update({
    content: `🛑 Bataille clôturée par un MJ (<@${interaction.user.id}>) — aucun vainqueur, tous les navires sont libres de repartir au combat.`,
    components: []
  });
}

module.exports = {
  // Pas de `data` ici : ce module ne possède plus sa propre commande slash — il
  // est exposé comme sous-commande `/bataille navale` (voir commands/bataille.js),
  // qui appelle `execute` ci-dessous. Les handlers de boutons/selects/modals
  // restent routés directement depuis index.js par préfixe de customId.
  execute,
  handleMonNavireSelect,
  handleOuvrirModalSubmit,
  handleRejoindreButton,
  handleRejoindreCampSelect,
  handleRejoindreNavireSelect,
  handleCreerCampNavireSelect,
  handleCreerCampModalSubmit,
  handleDefendreButton,
  handleDefendreColonieSelect,
  handleDemarrerButton,
  handleDeployerButton,
  handleDeployNavireSelect,
  handleDeployCaseSelect,
  handleLancerCombatButton,
  handleRefreshButton,
  handleMouvementBtn,
  handleMouvementNavireSelect,
  handleCapSelect,
  handleCapCibleSelect,
  handleCapAbsoluSelect,
  handleAllureSelect,
  handleMouvementPasserButton,
  handleRendreBtn,
  handleRendreNavireSelect,
  handleRendreAnnulerButton,
  handleRendreConfirmerButton,
  handleActionBtn,
  handleActionNavireSelect,
  handleActionPremiereSelect,
  handleAborderCibleSelect,
  handleTirCibleSelect,
  handleTirPartieSelect,
  handleTirFortCibleSelect,
  handleTirFortPartieSelect,
  handleEperonnerCibleSelect,
  handleActionPasserButton,
  handleRompreTenterButton,
  handleRompreIgnorerButton,
  handleAbordageCapturerButton,
  handleAbordagePillerButton,
  handleAbordagePillerRessourceSelect,
  handleAbordagePillerQteModalSubmit,
  handleAbordagePanierViderButton,
  handleAbordagePanierValiderButton,
  handleAbordageRelacherButton,
  handleAbordageSaborderButton,
  handleForcerClotureButton,
  // Exporté depuis l'époque de l'ancien siège naval 1v1 (commands/siege.js,
  // retiré : le Fort défend désormais dans une bataille de flotte ordinaire).
  // Conservé à l'export car c'est le point d'entrée unique des dégâts de coque
  // + pertes d'équipage, réutilisable sans dupliquer la logique.
  appliquerDegatsCoque,
  // Exportées pour être testables isolément : ce sont les deux fonctions PURES du
  // moteur d'abordage (pas d'accès base, pas d'interaction Discord), et les deux
  // qui décident si une mêlée se termine — donc celles qu'on ne veut surtout pas
  // casser en silence.
  fusionnerAbordagesMutuels,
  resoudreAbordage,
  // Répartition des canons entre bords (deux bordées) — testée isolément.
  nombreCanonsBord,
  resoudreUneBordee,
  // Le forçage des choix décide qui joue et qui reste figé chaque round : c'est
  // lui qui garantit que les navires agrippés ne bloquent PAS le reste de la flotte.
  naviresAuCorpsACorps,
  forcerMouvementsAutomatiques,
  forcerActionsAutomatiques,
  DISTANCE_INITIALE,
  ESPACEMENT_ALLIES
};
