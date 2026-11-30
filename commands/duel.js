// commands/duel.js
// Pas de slash command : le duel se déclenche depuis les boutons du menu /personnage
// (⚔️ Défier en duel). Ce module garde la logique de création de défi et les
// handlers de boutons (accepter/refuser/choix de phase/fuir).
//
// Chaque round se joue en DEUX phases à choix simultané et aveugle, comme
// bataillenavale.js/batailleterrestre.js : phase MOUVEMENT (Avancer/Reculer/
// Tenir/Fuir — Fuir y vit car c'est un déplacement, pas un coup) puis, si le
// duel continue, phase ACTION (triangle pur Attaque+zone/Feinte/Parade —
// Attaque bat Feinte, Feinte bat Parade (le pareur se fait surprendre et
// reste déséquilibré au round suivant), Parade bat Attaque (annule +
// riposte)). `duel.statut` double comme indicateur de phase du round en
// cours (voir models/Duel.js), même principe que BatailleTerrestre.statut.
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  AttachmentBuilder
} = require('discord.js');
const Duel = require('../models/Duel');
const gameData = require('../config/gameData');
const { genererCarteDuel } = require('../utils/carteDuel');

const { estMJ } = require('../utils/permissions');
const { getPersonnageActif, resoudrePersonnage } = require('../utils/personnages');

// Un défi non répondu au-delà de ce délai n'empêche plus un nouveau défi.
const DUREE_EXPIRATION_ATTENTE_MS = 10 * 60 * 1000;

// Malus infligé au round suivant à qui s'est fait surprendre par une Feinte
// alors qu'il tentait une Parade — s'applique à son jet de défense ou à sa riposte.
const MALUS_DESEQUILIBRE = 3;

// Bonus de dégâts liés au type d'arme (gameData.TYPES_ARMES) : l'Épée frappe
// plus fort en riposte, la Dague punit plus fort une Feinte. Le Pistolet et le
// Mousquet n'ont pas de bonus fixe — leur avantage est d'ignorer la Parade
// tant qu'ils sont chargés, voir resoudreAction (branche attaquant && pareur).
const BONUS_RIPOSTE_EPEE = 2;
const BONUS_DAGUE_FEINTE = 2;

// Le Mousquet est un spécialiste de la distance : bonus s'il tire alors que
// duel.distance === 'ecarte', malus si forcé de tirer au contact.
const BONUS_MOUSQUET_LOIN = 2;
const MALUS_MOUSQUET_PRES = 2;

// Zones de touche : choisir Attaque, c'est aussi choisir où viser. Torse est
// sûr (comportement historique, aucun malus/effet) ; les trois autres sont un
// pari risque/récompense — malus au toucher contre un effet de statut d'UN
// round sur la cible en cas de réussite (pas une mécanique de "coup spécial"/
// jauge à charger, explicitement écartée par le passé, voir mémoire
// project_duel_triangle : ici c'est un choix de jet, rien ne s'accumule).
const MALUS_VISEE = { torse: 0, tete: 4, bras: 3, jambes: 3 };
// Cas Attaque vs Feinte (résolution sans jet de défense, voir
// resoudreAttaqueSansDefense) : un ciblage risqué doit quand même comporter
// un vrai risque d'échec, donc on exige en plus un vrai seuil sur d20+stat —
// sans ça viser la tête d'un adversaire déjà sans garde ne coûterait rien.
const SEUIL_VISEE_SANS_DEFENSE = { tete: 14, bras: 12, jambes: 12 };
// Effet posé sur la VICTIME d'une touche en zone spéciale, consommé au round
// suivant (voir appliquerEffetZone et le début de resoudreAction) : même cycle
// de vie qu'un round de déséquilibre, sur trois canaux différents.
const MALUS_ETOURDI = 4; // tête : malus de défense (même canal que deseiquilibre)
const MALUS_BRAS_BLESSE = 3; // bras armé : malus Escrime/Tir au round suivant
const MALUS_JAMBE_BLESSEE = 3; // jambes : malus Vitesse au round suivant
const LABEL_ZONE = { torse: 'Torse', tete: 'Tête', bras: 'Bras armé', jambes: 'Jambes' };

// Bonus de défense pour qui a choisi Reculer en phase mouvement CE round
// (voir combattantSchema.recula) — reprend le rôle défensif de l'ancien
// bouton Repli, retiré de la phase action (qui redevient un triangle pur).
const BONUS_REPLI_DEFENSE = 3;

// Une arme de mêlée (Épée/Dague/Hache, et la Crosse d'une arme à feu déchargée
// — voir armeEffective) n'a tout simplement pas l'allonge pour toucher un
// adversaire à distance : ce n'est plus un malus (l'ancien MALUS_CHARGE, un
// simple bonus de défense adverse qui laissait passer des touches "chargées"
// improbables mais possibles), c'est un blocage complet, sans jet. Le
// rapprochement est entièrement le fait de la phase mouvement (Avancer/
// Reculer/Tenir, voir resoudreMouvement) : la phase action ne mute plus
// jamais duel.distance, elle ne fait que la LIRE ici.
function horsDePortee(arme, distance) {
  return CATEGORIE_PAR_ARME[arme] === 'melee' && distance === 'ecarte';
}

// Paliers de blessure calculés à la volée depuis pvActuel/pvMax (voir
// malusBlessure) : réduisent Escrime/Tir/Vitesse pour TOUS les jets du
// combattant ce round-là, contrairement au déséquilibre qui ne touche que la
// défense/riposte du round suivant.
const SEUIL_BLESSE = 0.67;
const SEUIL_GRIEVEMENT = 0.34;
const MALUS_BLESSE = 2;
const MALUS_GRIEVEMENT = 4;

// Catégorie (détermine la stat de visée et le canal de résolution) et dé de
// dégâts par arme — décorrélés : deux armes de mêlée peuvent avoir des dés
// différents (Hache plus lourde que l'Épée). 'crosse' est une pseudo-arme
// interne (jamais stockée sur Personnage) : le repli d'un Pistolet/Mousquet
// une fois tiré, voir armeEffective.
const CATEGORIE_PAR_ARME = {
  epee: 'melee', dague: 'melee', hache: 'melee',
  pistolet: 'distance', mousquet: 'distance',
  crosse: 'melee'
};
const DE_DEGATS_PAR_ARME = {
  epee: 6, dague: 6, hache: 8,
  pistolet: 8, mousquet: 8,
  crosse: 4
};

const LABEL_MOUVEMENT = {
  avancer: '🚶 Avancer',
  reculer: '🔙 Reculer',
  tenir: '✋ Tenir position',
  fuir: '🏃 Fuir'
};
const LABEL_ACTION = {
  attaque: '⚔️ Attaque',
  feinte: '🎭 Feinte',
  parade: '🛡️ Parade'
};

const TEXTES_TOUCHE = ['touché !', 'coup net !', 'la cible est touchée !', 'un coup bien placé !'];
const TEXTES_RATE = ['raté', 'esquivé de justesse', 'manqué de peu'];
const TEXTES_IMPASSE_FEINTE = [
  "Les deux duellistes se jaugent, aucun n'ose s'avancer.",
  "Feintes croisées : personne n'est dupe, le round se termine sans un geste.",
  "Un pas en avant, un pas en arrière — l'impasse."
];
const TEXTES_IMPASSE_PARADE = [
  'Les deux restent sur leur garde, sans qu\'aucun coup ne parte.',
  'Un round entier passé à s\'observer, en garde.',
  "Ni l'un ni l'autre ne se risque à attaquer — statu quo prudent."
];
// Narration de la phase MOUVEMENT (voir resoudreMouvement) — remplace
// l'ancien TEXTES_CHARGE (qui narrait la charge à l'intérieur d'une Attaque,
// avant le découpage en phases) et l'ancien TEXTES_REPLI_NEUTRE (Reculer est
// désormais toujours un choix de phase mouvement à part entière, plus jamais
// un cas neutre à l'intérieur du combat).
const TEXTES_AVANCE = [
  "s'avance résolument.",
  'comble la distance.',
  "s'élance vers l'adversaire."
];
const TEXTES_RECUL = [
  'reprend ses distances.',
  'recule prudemment.',
  "s'écarte, prudent."
];
const TEXTES_BLESSE = [
  'accuse le coup et grimace de douleur.',
  'commence à faiblir.',
  'saigne — sa garde en pâtit.'
];
const TEXTES_GRIEVEMENT = [
  'tient à peine debout.',
  "n'en a plus pour longtemps s'il continue ainsi.",
  'lutte pour rester conscient.'
];
// Une touche en zone spéciale (voir MALUS_VISEE) narre son effet en plus des
// dégâts habituels — piochés au singulier, injectés avec le nom de la victime.
const TEXTES_ZONE_TETE = [
  'est touché en pleine tête et vacille, étourdi.',
  'encaisse un coup au crâne qui lui fait voir des étoiles.',
  'titube, sonné par le coup.'
];
const TEXTES_ZONE_BRAS = [
  'est touché au bras armé et peine à tenir sa garde.',
  'accuse le coup au bras et perd en précision.',
  "sent son bras armé s'engourdir."
];
const TEXTES_ZONE_JAMBES = [
  'est touché à la jambe et perd en mobilité.',
  'accuse le coup et boite légèrement.',
  'est ralenti par la blessure à la jambe.'
];
// Une arme de mêlée (ou une arme à feu déchargée) qui Attaque alors que la
// distance est encore 'ecarte' à l'entrée de la phase action — voir
// horsDePortee. Pas de jet : le coup ne part même pas.
const TEXTES_HORS_PORTEE = [
  "n'a pas l'allonge pour toucher à cette distance.",
  "voit son arme battre le vide, bien trop loin de la cible.",
  "ne peut pas atteindre son adversaire à cette distance."
];

// Battement de suspense avant de révéler le résultat d'un round résolu (voir
// enregistrerChoix) : un message placeholder est envoyé puis édité après ce
// délai, plutôt qu'un résultat instantané qui donne l'impression de juste
// enchaîner des clics.
const DELAI_SUSPENSE_MS = 1200;

function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

function piocherTexte(pool) {
  return pool[Math.floor(Math.random() * pool.length)];
}

function barrePV(pvActuel, pvMax, taille = 10) {
  const pv = Math.max(0, pvActuel);
  const rempli = pvMax > 0 ? Math.round((pv / pvMax) * taille) : 0;
  return '█'.repeat(rempli) + '░'.repeat(Math.max(0, taille - rempli)) + ` ${pv}/${pvMax}`;
}

// Jet d'attaque à opposition complète : d20 + Escrime/Tir de l'attaquant vs
// d20 + Vitesse du défenseur (moins un malus — déséquilibre/allonge, ou plus
// un bonus — Reculer — selon le signe transmis par resoudreAction). 20 naturel =
// réussite auto + dégâts doublés, 1 naturel = échec auto. bonusArme : modif.
// de dégâts propre à l'arme (ex. Mousquet selon la distance). zone : cible
// visée par l'attaquant (voir MALUS_VISEE) — vient durcir son propre jet, pas
// celui du défenseur.
function resoudreAttaque(statsAttaquant, statsDefenseur, malusDefenseur, armeAttaquant, bonusArme = 0, zone = 'torse') {
  const type = CATEGORIE_PAR_ARME[armeAttaquant];
  const d20 = rollDie(20);
  const statAttaque = type === 'melee' ? statsAttaquant.escrime : statsAttaquant.tir;
  const malusZone = MALUS_VISEE[zone] || 0;
  const total = d20 + statAttaque - malusZone;

  const d20Defense = rollDie(20);
  const defenseCible = d20Defense + statsDefenseur.vitesse - malusDefenseur;

  const critique = d20 === 20;
  let touche;
  if (d20 === 20) touche = true;
  else if (d20 === 1) touche = false;
  else touche = total >= defenseCible;

  const labelStat = type === 'melee' ? 'Escrime' : 'Tir';
  const labelZone = zone !== 'torse' ? ` [vise : ${LABEL_ZONE[zone]}, -${malusZone}]` : '';
  const labelVitesse = malusDefenseur ? `Vitesse(${statsDefenseur.vitesse})${malusDefenseur > 0 ? '-' : '+'}${Math.abs(malusDefenseur)}` : `Vitesse(${statsDefenseur.vitesse})`;
  let texte = `d20(${d20}) + ${labelStat}(${statAttaque})${labelZone} = ${total} vs Défense : d20(${d20Defense}) + ${labelVitesse} = ${defenseCible}`;

  let degats = 0;
  if (touche) {
    const de = rollDie(DE_DEGATS_PAR_ARME[armeAttaquant]);
    const bonus = type === 'melee' ? statsAttaquant.force : statsAttaquant.tir;
    degats = de + bonus;
    if (critique) degats *= 2;
    degats += bonusArme;
    const deLabel = `1d${DE_DEGATS_PAR_ARME[armeAttaquant]}`;
    const bonusLabel = type === 'melee' ? 'Force' : 'Tir';
    texte += ` → ${piocherTexte(TEXTES_TOUCHE)}${critique ? ' (20 naturel, critique)' : ''} ${deLabel}(${de})+${bonusLabel}(${bonus})${critique ? ' ×2' : ''}${bonusArme ? `${bonusArme > 0 ? '+' : ''}Mousquet(${bonusArme})` : ''} = ${degats} dégâts`;
  } else {
    texte += ` → ${piocherTexte(TEXTES_RATE)}${d20 === 1 ? ' (1 naturel)' : ''}.`;
  }

  return { touche, critique, degats, texte, zone };
}

// Cas Attaque vs Feinte : le feinteur ne défend pas activement ce round, donc
// l'attaque touche sans opposition — seul un 1 naturel la fait échouer. Une
// Dague ajoute un bonus de dégâts (bonusArme) : elle punit fort une Feinte.
// zone : viser une zone risquée exige EN PLUS un vrai seuil sur d20+stat (voir
// SEUIL_VISEE_SANS_DEFENSE) — sinon un ciblage n'aurait aucun coût contre un
// adversaire déjà sans garde.
function resoudreAttaqueSansDefense(statsAttaquant, armeAttaquant, bonusArme = 0, zone = 'torse') {
  const type = CATEGORIE_PAR_ARME[armeAttaquant];
  const d20 = rollDie(20);
  const statAttaque = type === 'melee' ? statsAttaquant.escrime : statsAttaquant.tir;
  const critique = d20 === 20;
  const seuilZone = SEUIL_VISEE_SANS_DEFENSE[zone];
  let touche = d20 !== 1;
  if (touche && !critique && seuilZone) touche = (d20 + statAttaque) >= seuilZone;
  const labelStat = type === 'melee' ? 'Escrime' : 'Tir';
  const labelZone = zone !== 'torse' ? ` [vise : ${LABEL_ZONE[zone]}, seuil ${seuilZone}]` : '';
  let texte = `d20(${d20}) + ${labelStat}(${statAttaque})${labelZone} — pas de défense active en face`;

  let degats = 0;
  if (touche) {
    const de = rollDie(DE_DEGATS_PAR_ARME[armeAttaquant]);
    const bonus = type === 'melee' ? statsAttaquant.force : statsAttaquant.tir;
    degats = de + bonus;
    if (critique) degats *= 2;
    degats += bonusArme;
    const deLabel = `1d${DE_DEGATS_PAR_ARME[armeAttaquant]}`;
    const bonusLabel = type === 'melee' ? 'Force' : 'Tir';
    const labelArme = armeAttaquant === 'dague' ? 'Dague' : 'Mousquet';
    texte += ` → ${piocherTexte(TEXTES_TOUCHE)}${critique ? ' (20 naturel, critique)' : ''} ${deLabel}(${de})+${bonusLabel}(${bonus})${critique ? ' ×2' : ''}${bonusArme ? `${bonusArme > 0 ? '+' : ''}${labelArme}(${bonusArme})` : ''} = ${degats} dégâts`;
  } else if (d20 === 1) {
    texte += ' → 1 naturel, raté malgré tout.';
  } else {
    texte += ` → coup trop imprécis pour trouver ${LABEL_ZONE[zone].toLowerCase()}, raté.`;
  }

  return { touche, critique, degats, texte, zone };
}

// Cas Attaque vs Parade réussie : le pareur riposte, sans jet d'opposition —
// dégâts réduits, modulés par un malus de déséquilibre éventuel et bonifiés
// si le pareur est équipé d'une Épée (bonusArme).
function resoudreRiposte(statsPareur, malusPareur = 0, bonusArme = 0) {
  const de = rollDie(4);
  const bonusEscrime = Math.max(0, Math.floor(statsPareur.escrime / 2) - malusPareur);
  const degats = de + bonusEscrime + bonusArme;
  const texte = `riposte : 1d4(${de}) + Escrime/2(${bonusEscrime})${bonusArme ? ` + Épée(${bonusArme})` : ''} = ${degats} dégâts`;
  return { degats, texte };
}

const ARMES_A_FEU = ['pistolet', 'mousquet'];

function marquerTirSiArmeAFeu(joueur, perso) {
  if (ARMES_A_FEU.includes(perso.armeType)) joueur.pistoletTire = true;
}

// Une fois une arme à feu tirée (joueur.pistoletTire), elle ne peut plus
// jamais viser ni ignorer une Parade : Attaque se résout avec l'arme de
// secours du personnage (Personnage.armeSecondaire — Épée/Dague/Hache
// portée en plus d'un Pistolet, voir models/Personnage.js) si elle en a une,
// sinon un coup de crosse improvisé plutôt que de disparaître (voir mémoire
// project_duel_triangle — corrige l'ancien verrou qui condamnait le porteur
// d'un pistolet raté). Le Mousquet, lui, n'a jamais de secondaire : toujours
// la Crosse une fois tiré.
function armeEffective(perso, combattant) {
  if (ARMES_A_FEU.includes(perso.armeType) && combattant.pistoletTire) {
    return perso.armeSecondaire || 'crosse';
  }
  return perso.armeType;
}

function appliquerDegats(joueur, degats) {
  joueur.pvActuel = Math.max(0, joueur.pvActuel - degats);
}

// Palier de blessure calculé à la volée depuis les PV courants (voir
// SEUIL_BLESSE/SEUIL_GRIEVEMENT) : réduit Escrime/Tir/Vitesse sur TOUS les
// jets du combattant ce round, contrairement au déséquilibre (défense/riposte
// uniquement, un seul round).
function malusBlessure(combattant) {
  if (combattant.pvMax <= 0) return 0;
  const ratio = combattant.pvActuel / combattant.pvMax;
  if (ratio < SEUIL_GRIEVEMENT) return MALUS_GRIEVEMENT;
  if (ratio < SEUIL_BLESSE) return MALUS_BLESSE;
  return 0;
}

// malusUniforme (blessure, voir malusBlessure) touche les 3 stats ; les deux
// derniers paramètres sont les effets de zone du round précédent (voir
// appliquerEffetZone) et ne touchent QUE leur canal propre — un bras blessé
// ne ralentit pas les jambes.
function statsAvecMalus(stats, malusUniforme, malusEscrimeTir = 0, malusVitesse = 0) {
  if (!malusUniforme && !malusEscrimeTir && !malusVitesse) return stats;
  return {
    ...stats,
    escrime: Math.max(0, stats.escrime - malusUniforme - malusEscrimeTir),
    tir: Math.max(0, stats.tir - malusUniforme - malusEscrimeTir),
    vitesse: Math.max(0, stats.vitesse - malusUniforme - malusVitesse)
  };
}

// Pose l'effet d'une touche en zone spéciale sur la VICTIME (cibleJoueur) :
// consommé au round suivant par resoudreAction (lecture + reset systématique,
// même schéma que deseiquilibre). No-op pour torse.
function appliquerEffetZone(zone, cibleJoueur) {
  if (zone === 'tete') cibleJoueur.etourdi = true;
  else if (zone === 'bras') cibleJoueur.brasBlesse = true;
  else if (zone === 'jambes') cibleJoueur.jambeBlessee = true;
}

// Ligne de narration complémentaire pour une touche en zone spéciale — vient
// s'ajouter au texte du jet (qui décrit déjà les dégâts), pas le remplacer.
function texteEffetZone(zone, perso) {
  if (zone === 'tete') return `🎯 **${perso.nomPersonnage}** ${piocherTexte(TEXTES_ZONE_TETE)}`;
  if (zone === 'bras') return `🎯 **${perso.nomPersonnage}** ${piocherTexte(TEXTES_ZONE_BRAS)}`;
  if (zone === 'jambes') return `🎯 **${perso.nomPersonnage}** ${piocherTexte(TEXTES_ZONE_JAMBES)}`;
  return null;
}

// Persiste un duel qui reste actif, ou le supprime carrément une fois qu'il
// est "termine" — aucune utilité à garder un duel fini en base (voir
// models/Duel.js#expireAt pour le filet de sécurité des défis oubliés).
async function sauvegarderOuSupprimer(duel) {
  if (duel.statut === 'termine') {
    await Duel.deleteOne({ _id: duel._id });
  } else {
    await duel.save();
  }
}

// Les personnages engagés dans le duel — ceux figés au défi, pas ceux que les
// joueurs incarnent maintenant (voir models/Duel.js#personnageId). Un joueur qui
// fait /personnage incarner en plein duel continue de mener le combattant qui
// est entré en lice.
async function chargerCombattants(duel) {
  const [persoA, persoB] = await Promise.all([
    resoudrePersonnage(duel.joueurA.personnageId, duel.joueurA.userId),
    resoudrePersonnage(duel.joueurB.personnageId, duel.joueurB.userId)
  ]);
  return { persoA, persoB };
}

function iconeBlessure(combattant) {
  const malus = malusBlessure(combattant);
  if (malus >= MALUS_GRIEVEMENT) return ' 💀';
  if (malus >= MALUS_BLESSE) return ' 🩸';
  return '';
}

function ligneBarrePV(combattant) {
  return barrePV(combattant.pvActuel, combattant.pvMax) + iconeBlessure(combattant) + (combattant.pistoletTire ? ' 🔫✗' : '');
}

function nomAvecArme(perso) {
  const info = gameData.TYPES_ARMES[perso.armeType];
  return info ? `${info.emoji} ${perso.nomPersonnage}` : perso.nomPersonnage;
}

// Petit diagramme façon "carte de combat" plutôt qu'un simple texte : donne
// un repère visuel immédiat sur l'allonge sans avoir à lire la description.
function diagrammeDistance(distance) {
  return distance === 'ecarte' ? '🤺 ·  ·  ·  ·  · 🤺' : '🤺⚔️🤺';
}

function construireEmbedCombat(duel, persoA, persoB) {
  const embed = new EmbedBuilder()
    .setTitle('⚔️ Duel')
    .setColor(0x8B0000)
    .addFields(
      { name: nomAvecArme(persoA), value: ligneBarrePV(duel.joueurA), inline: true },
      { name: nomAvecArme(persoB), value: ligneBarrePV(duel.joueurB), inline: true }
    );

  if (duel.statut === 'termine') {
    if (duel.fuiteReussie) {
      embed.setDescription('🏃 Duel terminé — fuite réussie.');
    } else if (duel.vainqueurId) {
      const nomDe = userId => (userId === duel.joueurA.userId ? persoA.nomPersonnage : persoB.nomPersonnage);
      embed.setDescription(`🏆 Victoire de **${nomDe(duel.vainqueurId)}** !`);
    } else {
      embed.setDescription('💀 Duel terminé — double mise hors de combat, aucun vainqueur.');
    }
  } else {
    const distanceLabel = duel.distance === 'ecarte' ? 'À distance' : 'Corps-à-corps';
    const phaseLabel = duel.statut === 'mouvement' ? '🧭 Phase de mouvement' : '⚔️ Phase d\'action';
    embed.setDescription(`Round **${duel.round}** — ${phaseLabel}\n${diagrammeDistance(duel.distance)}  (${distanceLabel})\nChaque duelliste choisit en secret.`);
  }

  return embed;
}

// Présent sur chaque message de défi/combat : un duel en cours n'expire plus
// jamais tout seul (voir models/Duel.js#expireAt), donc sans ce bouton un
// joueur qui abandonne en plein combat (déconnecté/inactif) bloquait les deux
// participants indéfiniment (trouverDuelActif les empêche de lancer un nouveau
// duel tant que celui-ci n'est pas "termine").
function boutonForcerCloture(duel) {
  return new ButtonBuilder()
    .setCustomId(`duel_forcercloture_${duel._id}`)
    .setLabel('🛑 Clôturer (MJ)')
    .setStyle(ButtonStyle.Danger);
}

// Bouton public unique : ouvre un menu éphémère propre à la phase en cours
// (mouvement ou action, voir handleOuvrirMouvementButton/handleOuvrirActionButton)
// plutôt que d'exposer les actions directement — permet de n'afficher que les
// choix valides pour l'arme de qui clique (ex. pas de Parade pour une Hache)
// sans jamais avoir à répondre "non" après coup. Toujours appelée duel en
// cours (les call sites gardent déjà `statut !== 'termine'`).
function construireBoutonsCombat(duel) {
  const bouton = duel.statut === 'mouvement'
    ? new ButtonBuilder().setCustomId(`duel_ouvrirmouvement_${duel._id}`).setLabel('🧭 Choisir mon mouvement').setStyle(ButtonStyle.Primary)
    : new ButtonBuilder().setCustomId(`duel_ouvriraction_${duel._id}`).setLabel('⚔️ Choisir mon action').setStyle(ButtonStyle.Primary);
  return [new ActionRowBuilder().addComponents(bouton, boutonForcerCloture(duel))];
}

// Composants éphémères de la phase MOUVEMENT : toujours les 4 mêmes options,
// aucune restriction d'arme (contrairement à la phase action) — Fuir y vit
// car c'est un déplacement, pas un coup (voir resoudreMouvement).
function construireComposantsMouvement(duel) {
  const boutons = [
    new ButtonBuilder().setCustomId(`duel_choix_avancer_${duel._id}`).setLabel('🚶 Avancer').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`duel_choix_reculer_${duel._id}`).setLabel('🔙 Reculer').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`duel_choix_tenir_${duel._id}`).setLabel('✋ Tenir').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`duel_choix_fuir_${duel._id}`).setLabel('🏃 Fuir').setStyle(ButtonStyle.Danger)
  ];
  return [new ActionRowBuilder().addComponents(boutons)];
}

// Options du select de visée (voir MALUS_VISEE) : Attaque n'est plus un simple
// bouton, choisir Attaque c'est choisir où viser. Torse en premier (sûr, pas
// de malus) puis les trois zones risquées.
const OPTIONS_VISEE = [
  { value: 'torse', label: '🎯 Torse', description: 'Sûr — aucun malus, aucun effet spécial.' },
  { value: 'tete', label: '🎯 Tête', description: 'Risqué (malus au toucher) — étourdit au round suivant si touché.' },
  { value: 'bras', label: '🎯 Bras armé', description: 'Risqué (malus au toucher) — affaiblit son attaque au round suivant si touché.' },
  { value: 'jambes', label: '🎯 Jambes', description: 'Risqué (malus au toucher) — ralentit au round suivant si touché.' }
];

// Composants éphémères de la phase ACTION : select de visée (Attaque, voir
// OPTIONS_VISEE) + Feinte + Parade (omise si l'arme EFFECTIVE — voir
// armeEffective, qui tient compte d'un Pistolet déchargé retombé sur une
// Hache en secondaire — est une Hache, trop lourde pour parer, au lieu
// d'être proposée puis refusée). Fuir/Reculer n'y vivent plus : la phase
// action est un triangle pur, le déplacement appartient entièrement à la
// phase mouvement. joueur : le combattant (duel.joueurA/B), nécessaire pour
// lire pistoletTire via armeEffective.
function construireComposantsAction(duel, perso, joueur) {
  const selectViser = new StringSelectMenuBuilder()
    .setCustomId(`duel_viser_${duel._id}`)
    .setPlaceholder('⚔️ Attaque — viser une zone')
    .addOptions(OPTIONS_VISEE);

  const boutons = [
    new ButtonBuilder().setCustomId(`duel_choix_feinte_${duel._id}`).setLabel('🎭 Feinte').setStyle(ButtonStyle.Primary)
  ];
  if (!perso || armeEffective(perso, joueur) !== 'hache') {
    boutons.push(new ButtonBuilder().setCustomId(`duel_choix_parade_${duel._id}`).setLabel('🛡️ Parade').setStyle(ButtonStyle.Success));
  }

  return [
    new ActionRowBuilder().addComponents(selectViser),
    new ActionRowBuilder().addComponents(boutons)
  ];
}

// Duel actif (attente ou en cours, quelle que soit la phase) d'un joueur.
// Expire silencieusement une attente vieille de plus de 10 minutes pour ne
// pas bloquer indéfiniment un nouveau défi.
async function trouverDuelActif(userId) {
  const duel = await Duel.findOne({
    statut: { $in: ['attente', 'mouvement', 'action'] },
    $or: [{ 'joueurA.userId': userId }, { 'joueurB.userId': userId }]
  });

  if (duel && duel.statut === 'attente' && Date.now() - duel.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await Duel.deleteOne({ _id: duel._id });
    return null;
  }

  return duel;
}

function bonusMalusMousquet(arme, distance) {
  if (arme !== 'mousquet') return 0;
  return distance === 'ecarte' ? BONUS_MOUSQUET_LOIN : -MALUS_MOUSQUET_PRES;
}

// Signale en narration un franchissement de palier de blessure ce round (pas
// de retour si le palier ne s'est pas aggravé, ex. soigné entretemps — n'arrive
// jamais aujourd'hui mais évite un texte trompeur si ça change un jour).
function texteSiNouveauPalier(perso, malusAvant, malusApres) {
  if (malusApres <= malusAvant) return null;
  if (malusApres >= MALUS_GRIEVEMENT) return `💀 **${perso.nomPersonnage}** ${piocherTexte(TEXTES_GRIEVEMENT)}`;
  return `🩸 **${perso.nomPersonnage}** ${piocherTexte(TEXTES_BLESSE)}`;
}

// Avancer contre Reculer : seule vraie contestation de la phase mouvement,
// tranchée par un jet opposé de Vitesse (même schéma que la Fuite). Mute
// duel.distance selon le vainqueur du jet, renvoie le texte de narration.
function resoudreContestationMouvement(duel, statsAvance, statsRecul, persoAvance, persoRecul) {
  const jetAvance = rollDie(20) + statsAvance.vitesse;
  const jetRecul = rollDie(20) + statsRecul.vitesse;
  let texte = `\n⚖️ **${persoAvance.nomPersonnage}** avance, **${persoRecul.nomPersonnage}** recule : d20+Vitesse (${jetAvance}) vs d20+Vitesse (${jetRecul}).`;
  if (jetAvance > jetRecul) {
    duel.distance = 'rapproche';
    texte += `\n✅ **${persoAvance.nomPersonnage}** comble la distance malgré tout.`;
  } else {
    duel.distance = 'ecarte';
    texte += `\n✅ **${persoRecul.nomPersonnage}** garde ses distances.`;
  }
  return texte;
}

// Résout la phase MOUVEMENT une fois que les deux joueurs ont choisi : Fuite
// (prioritaire, consomme le round entier — pas de phase action ce round-là)
// ou matrice Avancer/Reculer/Tenir. Mute duel (distance, statut/phase, round,
// vainqueur/fuite le cas échéant, recula) et retourne le texte de narration.
function resoudreMouvement(duel, persoA, persoB) {
  const A = duel.joueurA;
  const B = duel.joueurB;
  const choixA = A.choixMouvement;
  const choixB = B.choixMouvement;

  // jambeBlessee touche la Vitesse : pertinente ici (Avancer/Reculer/Fuir
  // sont tous des jets de Vitesse) — lue SANS reset, la phase action du même
  // round doit encore pouvoir la lire (voir models/Duel.js#jambeBlessee et
  // resoudreAction pour la lecture destructive qui la consomme réellement).
  const blessureAvantA = malusBlessure(A);
  const blessureAvantB = malusBlessure(B);
  const statsA = statsAvecMalus(persoA.stats, blessureAvantA, 0, A.jambeBlessee ? MALUS_JAMBE_BLESSEE : 0);
  const statsB = statsAvecMalus(persoB.stats, blessureAvantB, 0, B.jambeBlessee ? MALUS_JAMBE_BLESSEE : 0);

  let contenu = `**Round ${duel.round} — Mouvement** — ${persoA.nomPersonnage} : ${LABEL_MOUVEMENT[choixA]} · ${persoB.nomPersonnage} : ${LABEL_MOUVEMENT[choixB]}\n`;

  const terminerParVainqueur = (joueurVainqueur, persoVainqueur) => {
    duel.statut = 'termine';
    duel.vainqueurId = joueurVainqueur.userId;
    contenu += `\n🏆 **${persoVainqueur.nomPersonnage}** remporte le duel !`;
  };

  // continueVersAction : true si la phase action doit s'ouvrir CE round
  // (matrice normale), false si le round est déjà entièrement consommé
  // (fuite, réussie ou non) et qu'il faut repartir direct sur la phase
  // mouvement du round suivant.
  const clore = (continueVersAction) => {
    A.choixMouvement = null;
    B.choixMouvement = null;
    if (duel.statut !== 'termine') {
      if (continueVersAction) {
        duel.statut = 'action';
      } else {
        duel.statut = 'mouvement';
        duel.round += 1;
      }
    }
    return contenu;
  };

  // --- Fuite : prioritaire sur tout le reste, peut concerner un seul joueur ---
  if (choixA === 'fuir' || choixB === 'fuir') {
    if (choixA === 'fuir' && choixB === 'fuir') {
      duel.statut = 'termine';
      duel.fuiteReussie = true;
      contenu += "🏃 Les deux duellistes rompent le combat d'un commun accord et se séparent.";
      return clore(false);
    }

    const fuyardEstA = choixA === 'fuir';
    const fuyardJoueur = fuyardEstA ? A : B;
    const poursuivantJoueur = fuyardEstA ? B : A;
    const fuyardPerso = fuyardEstA ? persoA : persoB;
    const poursuivantPerso = fuyardEstA ? persoB : persoA;
    const statsFuyard = fuyardEstA ? statsA : statsB;
    const statsPoursuivant = fuyardEstA ? statsB : statsA;

    const jetFuyard = rollDie(20) + statsFuyard.vitesse;
    const jetPoursuivant = rollDie(20) + statsPoursuivant.vitesse;
    contenu += `🏃 **${fuyardPerso.nomPersonnage}** tente de fuir : d20+Vitesse (${jetFuyard}) vs d20+Vitesse (${jetPoursuivant}).`;

    if (jetFuyard > jetPoursuivant) {
      duel.statut = 'termine';
      duel.fuiteReussie = true;
      contenu += `\n✅ Fuite réussie ! **${fuyardPerso.nomPersonnage}** échappe au duel.`;
    } else {
      contenu += `\n❌ Fuite échouée ! **${poursuivantPerso.nomPersonnage}** obtient une attaque gratuite.`;
      const armePoursuivant = armeEffective(poursuivantPerso, poursuivantJoueur);
      const attaque = resoudreAttaque(statsPoursuivant, statsFuyard, 0, armePoursuivant);
      contenu += `\n⚔️ ${attaque.texte}`;
      if (attaque.touche) appliquerDegats(fuyardJoueur, attaque.degats);
      marquerTirSiArmeAFeu(poursuivantJoueur, poursuivantPerso);
      if (fuyardJoueur.pvActuel <= 0) terminerParVainqueur(poursuivantJoueur, poursuivantPerso);
    }

    return clore(false);
  }

  // --- Matrice Avancer/Reculer/Tenir (aucune fuite des deux côtés). ---
  A.recula = choixA === 'reculer';
  B.recula = choixB === 'reculer';

  if (choixA === 'avancer' && choixB === 'reculer') {
    contenu += resoudreContestationMouvement(duel, statsA, statsB, persoA, persoB);
  } else if (choixB === 'avancer' && choixA === 'reculer') {
    contenu += resoudreContestationMouvement(duel, statsB, statsA, persoB, persoA);
  } else if (choixA === 'avancer' || choixB === 'avancer') {
    duel.distance = 'rapproche';
    if (choixA === 'avancer' && choixB === 'avancer') contenu += "\n🚶 Les deux duellistes avancent l'un vers l'autre.";
    else contenu += `\n🚶 **${choixA === 'avancer' ? persoA.nomPersonnage : persoB.nomPersonnage}** ${piocherTexte(TEXTES_AVANCE)}`;
  } else if (choixA === 'reculer' || choixB === 'reculer') {
    duel.distance = 'ecarte';
    if (choixA === 'reculer' && choixB === 'reculer') contenu += '\n🔙 Les deux duellistes reprennent leurs distances.';
    else contenu += `\n🔙 **${choixA === 'reculer' ? persoA.nomPersonnage : persoB.nomPersonnage}** ${piocherTexte(TEXTES_RECUL)}`;
  } else {
    contenu += '\n✋ Aucun des deux ne bouge.';
  }

  return clore(true);
}

// Résout la phase ACTION une fois que les deux joueurs ont choisi : triangle
// pur Attaque(+zone)/Feinte/Parade (Fuir/Repli vivent en phase mouvement,
// voir resoudreMouvement). Mute duel (PV, statut, vainqueur, round, zones/
// flags) et retourne le texte de narration.
function resoudreAction(duel, persoA, persoB) {
  const A = duel.joueurA;
  const B = duel.joueurB;
  const choixA = A.choixAction;
  const choixB = B.choixAction;

  // Effets d'une touche en zone spéciale au round précédent (voir
  // appliquerEffetZone) : étourdi joue sur le même canal que deseiquilibre
  // (défense), bras/jambe blessés sur les stats via statsAvecMalus plus bas.
  // Point de consommation DÉFINITIF de ces 4 flags pour le round — jambeBlessee
  // avait déjà été lue, SANS reset, par la phase mouvement de ce même round
  // (voir resoudreMouvement/models/Duel.js#jambeBlessee).
  const malusA = (A.deseiquilibre ? MALUS_DESEQUILIBRE : 0) + (A.etourdi ? MALUS_ETOURDI : 0);
  const malusB = (B.deseiquilibre ? MALUS_DESEQUILIBRE : 0) + (B.etourdi ? MALUS_ETOURDI : 0);
  const brasBlesseA = A.brasBlesse;
  const brasBlesseB = B.brasBlesse;
  const jambeBlesseeA = A.jambeBlessee;
  const jambeBlesseeB = B.jambeBlessee;
  A.deseiquilibre = false;
  B.deseiquilibre = false;
  A.etourdi = false;
  B.etourdi = false;
  A.brasBlesse = false;
  B.brasBlesse = false;
  A.jambeBlessee = false;
  B.jambeBlessee = false;

  // Recula (posé en phase mouvement CE round si choixMouvement === 'reculer',
  // voir resoudreMouvement) : bonus de défense, ancien rôle du bouton Repli —
  // consommé ici, remis à false qu'il ait servi ou non (pattern
  // groupeSchema.aCharge de BatailleTerrestre.js).
  const reculaA = A.recula;
  const reculaB = B.recula;
  A.recula = false;
  B.recula = false;

  // Palier de blessure entrant dans le round (avant les dégâts de CE round) :
  // réduit Escrime/Tir/Vitesse pour tous les jets ci-dessous, à la manière du
  // déséquilibre mais sur un canal séparé (voir malusBlessure/statsAvecMalus).
  const blessureAvantA = malusBlessure(A);
  const blessureAvantB = malusBlessure(B);
  const statsA = statsAvecMalus(persoA.stats, blessureAvantA, brasBlesseA ? MALUS_BRAS_BLESSE : 0, jambeBlesseeA ? MALUS_JAMBE_BLESSEE : 0);
  const statsB = statsAvecMalus(persoB.stats, blessureAvantB, brasBlesseB ? MALUS_BRAS_BLESSE : 0, jambeBlesseeB ? MALUS_JAMBE_BLESSEE : 0);

  const labelChoixZone = (choix, joueur) => (choix === 'attaque' && joueur.zoneVisee && joueur.zoneVisee !== 'torse')
    ? `${LABEL_ACTION[choix]} (vise : ${LABEL_ZONE[joueur.zoneVisee]})`
    : LABEL_ACTION[choix];
  let contenu = `**Round ${duel.round} — Action** — ${persoA.nomPersonnage} : ${labelChoixZone(choixA, A)} · ${persoB.nomPersonnage} : ${labelChoixZone(choixB, B)}\n`;

  const terminerParVainqueur = (joueurVainqueur, persoVainqueur) => {
    duel.statut = 'termine';
    duel.vainqueurId = joueurVainqueur.userId;
    contenu += `\n🏆 **${persoVainqueur.nomPersonnage}** remporte le duel !`;
  };

  const clore = () => {
    if (duel.statut !== 'termine') {
      const ligneA = texteSiNouveauPalier(persoA, blessureAvantA, malusBlessure(A));
      const ligneB = texteSiNouveauPalier(persoB, blessureAvantB, malusBlessure(B));
      if (ligneA) contenu += `\n${ligneA}`;
      if (ligneB) contenu += `\n${ligneB}`;
    }
    A.choixAction = null;
    B.choixAction = null;
    A.zoneVisee = null;
    B.zoneVisee = null;
    if (duel.statut !== 'termine') {
      duel.statut = 'mouvement';
      duel.round += 1;
    }
    return contenu;
  };

  if (choixA === 'attaque' && choixB === 'attaque') {
    const armeA = armeEffective(persoA, A);
    const armeB = armeEffective(persoB, B);
    const zoneA = A.zoneVisee || 'torse';
    const zoneB = B.zoneVisee || 'torse';
    const malusDefB = malusB - (reculaB ? BONUS_REPLI_DEFENSE : 0);
    const malusDefA = malusA - (reculaA ? BONUS_REPLI_DEFENSE : 0);

    // Chaque côté est vérifié indépendamment : une mêlée hors de portée ne
    // touche jamais, même si l'autre a une arme à feu chargée qui, elle, agit
    // normalement à distance.
    if (horsDePortee(armeA, duel.distance)) {
      contenu += `\n📏 ${persoA.nomPersonnage} → ${persoB.nomPersonnage} : ${piocherTexte(TEXTES_HORS_PORTEE)}`;
    } else {
      const coupA = resoudreAttaque(statsA, statsB, malusDefB, armeA, bonusMalusMousquet(armeA, duel.distance), zoneA);
      contenu += `\n⚔️ ${persoA.nomPersonnage} → ${persoB.nomPersonnage} : ${coupA.texte}`;
      if (coupA.touche) {
        appliquerDegats(B, coupA.degats);
        appliquerEffetZone(zoneA, B);
        const ligneZone = texteEffetZone(zoneA, persoB);
        if (ligneZone) contenu += `\n${ligneZone}`;
      }
      marquerTirSiArmeAFeu(A, persoA);
    }

    if (horsDePortee(armeB, duel.distance)) {
      contenu += `\n📏 ${persoB.nomPersonnage} → ${persoA.nomPersonnage} : ${piocherTexte(TEXTES_HORS_PORTEE)}`;
    } else {
      const coupB = resoudreAttaque(statsB, statsA, malusDefA, armeB, bonusMalusMousquet(armeB, duel.distance), zoneB);
      contenu += `\n⚔️ ${persoB.nomPersonnage} → ${persoA.nomPersonnage} : ${coupB.texte}`;
      if (coupB.touche) {
        appliquerDegats(A, coupB.degats);
        appliquerEffetZone(zoneB, A);
        const ligneZone = texteEffetZone(zoneB, persoA);
        if (ligneZone) contenu += `\n${ligneZone}`;
      }
      marquerTirSiArmeAFeu(B, persoB);
    }

    const aMort = A.pvActuel <= 0;
    const bMort = B.pvActuel <= 0;
    if (aMort && bMort) {
      duel.statut = 'termine';
      duel.vainqueurId = null;
      contenu += "\n💀 Les deux duellistes s'effondrent en même temps — aucun vainqueur.";
    } else if (bMort) {
      terminerParVainqueur(A, persoA);
    } else if (aMort) {
      terminerParVainqueur(B, persoB);
    }
  } else if (choixA === 'feinte' && choixB === 'feinte') {
    contenu += `\n🎭 ${piocherTexte(TEXTES_IMPASSE_FEINTE)}`;
  } else if (choixA === 'parade' && choixB === 'parade') {
    contenu += `\n🛡️ ${piocherTexte(TEXTES_IMPASSE_PARADE)}`;
  } else {
    const paire = [
      { choix: choixA, joueur: A, perso: persoA, stats: statsA, recula: reculaA },
      { choix: choixB, joueur: B, perso: persoB, stats: statsB, recula: reculaB }
    ];
    const attaquant = paire.find(p => p.choix === 'attaque');
    const feinteur = paire.find(p => p.choix === 'feinte');
    const pareur = paire.find(p => p.choix === 'parade');

    if (attaquant && feinteur) {
      const armeAttaquant = armeEffective(attaquant.perso, attaquant.joueur);
      const zone = attaquant.joueur.zoneVisee || 'torse';
      if (horsDePortee(armeAttaquant, duel.distance)) {
        contenu += `\n📏 ${attaquant.perso.nomPersonnage} tente de profiter de la feinte de ${feinteur.perso.nomPersonnage}, mais ${piocherTexte(TEXTES_HORS_PORTEE)}`;
      } else {
        const bonusArme = armeAttaquant === 'dague' ? BONUS_DAGUE_FEINTE : bonusMalusMousquet(armeAttaquant, duel.distance);
        const coup = resoudreAttaqueSansDefense(attaquant.stats, armeAttaquant, bonusArme, zone);
        contenu += `\n⚔️ ${attaquant.perso.nomPersonnage} surprend ${feinteur.perso.nomPersonnage} en pleine feinte : ${coup.texte}`;
        if (coup.touche) {
          appliquerDegats(feinteur.joueur, coup.degats);
          appliquerEffetZone(zone, feinteur.joueur);
          const ligneZone = texteEffetZone(zone, feinteur.perso);
          if (ligneZone) contenu += `\n${ligneZone}`;
        }
        marquerTirSiArmeAFeu(attaquant.joueur, attaquant.perso);
        if (feinteur.joueur.pvActuel <= 0) terminerParVainqueur(attaquant.joueur, attaquant.perso);
      }
    } else if (attaquant && pareur) {
      // Même canal partagé qu'avant le découpage : la défense de Repli (ici
      // recula) ET le malus de déséquilibre modulent aussi bien le jet
      // d'opposition (arme à feu) que les dégâts de la riposte (mêlée).
      const malusPareurBase = (pareur.joueur === A ? malusA : malusB) - (pareur.recula ? BONUS_REPLI_DEFENSE : 0);
      const armeAttaquant = armeEffective(attaquant.perso, attaquant.joueur);
      const zone = attaquant.joueur.zoneVisee || 'torse';

      if (ARMES_A_FEU.includes(armeAttaquant)) {
        contenu += `\n🔫 ${attaquant.perso.nomPersonnage} fait feu — une balle ne se pare pas !`;
        const coup = resoudreAttaque(attaquant.stats, pareur.stats, malusPareurBase, armeAttaquant, bonusMalusMousquet(armeAttaquant, duel.distance), zone);
        contenu += `\n${coup.texte}`;
        if (coup.touche) {
          appliquerDegats(pareur.joueur, coup.degats);
          appliquerEffetZone(zone, pareur.joueur);
          const ligneZone = texteEffetZone(zone, pareur.perso);
          if (ligneZone) contenu += `\n${ligneZone}`;
        }
        marquerTirSiArmeAFeu(attaquant.joueur, attaquant.perso);
        if (pareur.joueur.pvActuel <= 0) terminerParVainqueur(attaquant.joueur, attaquant.perso);
      } else {
        // armeEffective (pas perso.armeType brut) : un Pistolet déchargé dont
        // la secondaire est l'Épée doit lui aussi bénéficier du bonus de
        // riposte, pas seulement un bretteur pur.
        const bonusEpee = armeEffective(pareur.perso, pareur.joueur) === 'epee' ? BONUS_RIPOSTE_EPEE : 0;
        contenu += `\n🛡️ ${pareur.perso.nomPersonnage} pare l'attaque de ${attaquant.perso.nomPersonnage} et riposte !`;
        const riposte = resoudreRiposte(pareur.stats, malusPareurBase, bonusEpee);
        contenu += `\n${riposte.texte}`;
        appliquerDegats(attaquant.joueur, riposte.degats);
        if (attaquant.joueur.pvActuel <= 0) terminerParVainqueur(pareur.joueur, pareur.perso);
      }
    } else if (feinteur && pareur) {
      // La Feinte TRAVERSE une Parade : coup porté sans jet de défense, exactement
      // comme une Attaque punit une Feinte plus haut — c'est le troisième côté du
      // triangle, et il doit trancher autant que les deux autres.
      //
      // Il ne faisait auparavant qu'appliquer `deseiquilibre` (un -3 au round
      // suivant) sans le moindre dégât. Conséquence : AUCUNE branche de cette
      // fonction ne pouvait blesser un pareur en mêlée, et un joueur qui appuyait
      // sur Parade à chaque round était littéralement invulnérable — mesuré à
      // 100 % de victoires et 0,00 PV encaissé sur des milliers de duels
      // simulés, toutes contre-stratégies confondues. Le déséquilibre est
      // conservé PAR-DESSUS le coup : parer dans le vide laisse ouvert.
      const armeFeinteur = armeEffective(feinteur.perso, feinteur.joueur);
      pareur.joueur.deseiquilibre = true;
      contenu += `\n🎭 ${feinteur.perso.nomPersonnage} feinte et ${pareur.perso.nomPersonnage} pare dans le vide — la lame passe !`;
      const coup = resoudreAttaqueSansDefense(feinteur.stats, armeFeinteur, bonusMalusMousquet(armeFeinteur, duel.distance));
      contenu += `\n${coup.texte}`;
      if (coup.touche) appliquerDegats(pareur.joueur, coup.degats);
      marquerTirSiArmeAFeu(feinteur.joueur, feinteur.perso);
      if (pareur.joueur.pvActuel <= 0) terminerParVainqueur(feinteur.joueur, feinteur.perso);
      else contenu += `\n${pareur.perso.nomPersonnage} est déséquilibré : plus vulnérable au prochain round.`;
    }
  }

  return clore();
}

// Édite le message public de combat pour signaler qu'un joueur a fait son
// choix, sans jamais révéler lequel — remplace le silence total pendant
// l'attente du second joueur. Échoue silencieusement si le message a été
// supprimé entretemps (pas grave, l'attente reste juste silencieuse).
async function annoncerChoixEnAttente(interaction, duel, perso) {
  if (!duel.messageId) return;
  const nom = perso ? perso.nomPersonnage : 'Un des duellistes';
  try {
    const message = await interaction.channel.messages.fetch(duel.messageId);
    await message.edit({ content: `${message.content}\n\n⏳ **${nom}** a fait son choix. En attente de l'adversaire...` });
  } catch {
    // Message introuvable/supprimé : rien à faire.
  }
}

// Assemble l'embed + l'image de la scène pour un message de combat (ouverture
// ou résultat de round) — mêmes deux artefacts à chaque fois, factorisé pour
// ne pas dupliquer AttachmentBuilder/setImage à chaque point d'envoi.
function chargerVisuelCombat(duel, persoA, persoB) {
  const embed = construireEmbedCombat(duel, persoA, persoB);
  const image = genererCarteDuel(duel, persoA, persoB);
  const fichier = new AttachmentBuilder(image, { name: 'duel.png' });
  embed.setImage('attachment://duel.png');
  return { embeds: [embed], files: [fichier] };
}

// Ouvre le menu de MOUVEMENT personnalisé (voir construireComposantsMouvement)
// — première réponse à cette interaction, donc interaction.reply.
async function handleOuvrirMouvementButton(interaction) {
  const duelId = interaction.customId.replace('duel_ouvrirmouvement_', '');
  const duel = await Duel.findById(duelId);
  if (!duel) {
    return interaction.reply({ content: '❌ Duel introuvable.', flags: 64 });
  }
  if (duel.statut !== 'mouvement') {
    return interaction.reply({ content: "❌ Ce n'est pas la phase de mouvement.", flags: 64 });
  }

  const estA = duel.joueurA.userId === interaction.user.id;
  const estB = duel.joueurB.userId === interaction.user.id;
  if (!estA && !estB) {
    return interaction.reply({ content: '❌ Vous ne participez pas à ce duel.', flags: 64 });
  }

  const champ = estA ? 'joueurA' : 'joueurB';
  if (duel[champ].choixMouvement) {
    return interaction.reply({
      content: `✅ Vous avez déjà choisi (${LABEL_MOUVEMENT[duel[champ].choixMouvement]}) pour ce round. En attente de l'adversaire...`,
      flags: 64
    });
  }

  return interaction.reply({
    content: 'Choisissez votre mouvement pour ce round :',
    components: construireComposantsMouvement(duel),
    flags: 64
  });
}

// Ouvre le menu d'ACTION personnalisé (voir construireComposantsAction) —
// première réponse à cette interaction, donc interaction.reply.
async function handleOuvrirActionButton(interaction) {
  const duelId = interaction.customId.replace('duel_ouvriraction_', '');
  const duel = await Duel.findById(duelId);
  if (!duel) {
    return interaction.reply({ content: '❌ Duel introuvable.', flags: 64 });
  }
  if (duel.statut !== 'action') {
    return interaction.reply({ content: "❌ Ce n'est pas la phase d'action.", flags: 64 });
  }

  const estA = duel.joueurA.userId === interaction.user.id;
  const estB = duel.joueurB.userId === interaction.user.id;
  if (!estA && !estB) {
    return interaction.reply({ content: '❌ Vous ne participez pas à ce duel.', flags: 64 });
  }

  const champ = estA ? 'joueurA' : 'joueurB';
  if (duel[champ].choixAction) {
    return interaction.reply({
      content: `✅ Vous avez déjà choisi (${LABEL_ACTION[duel[champ].choixAction]}) pour ce round. En attente de l'adversaire...`,
      flags: 64
    });
  }

  // Le combattant engagé dans CE duel : c'est son arme qui détermine les actions
  // proposées, pas celle du personnage que le joueur incarne éventuellement
  // ailleurs (voir models/Duel.js#personnageId).
  const perso = await resoudrePersonnage(duel[champ].personnageId, interaction.user.id);
  return interaction.reply({
    content: 'Choisissez votre action pour ce round :',
    components: construireComposantsAction(duel, perso, duel[champ]),
    flags: 64
  });
}

// Une fois les deux choix d'une phase reçus : résout (resoudreFn), sauvegarde,
// marque un temps de suspense, puis publie le résultat — le bouton de
// construireBoutonsCombat s'adapte automatiquement à duel.statut (ouvre la
// phase suivante) ou n'apparaît plus si le duel est "termine". Partagé par
// enregistrerChoixMouvement et enregistrerChoixAction : seule la fonction de
// résolution diffère.
async function resoudreEtPublier(interaction, duelMisAJour, resoudreFn, texteSuspense) {
  const { persoA, persoB } = await chargerCombattants(duelMisAJour);
  if (!persoA || !persoB) {
    await Duel.deleteOne({ _id: duelMisAJour._id });
    return interaction.channel.send({ content: "❌ Duel annulé : un des personnages n'a plus de fiche validée." });
  }

  // Battement de suspense : un placeholder immédiat, puis le vrai résultat
  // après un court délai, plutôt qu'une révélation instantanée qui donne
  // l'impression de juste enchaîner des clics.
  const messageSuspense = await interaction.channel.send(texteSuspense);

  const contenu = resoudreFn(duelMisAJour, persoA, persoB);
  if (duelMisAJour.statut !== 'termine') duelMisAJour.messageId = messageSuspense.id;
  await sauvegarderOuSupprimer(duelMisAJour);

  await new Promise(resolve => setTimeout(resolve, DELAI_SUSPENSE_MS));

  return messageSuspense.edit({
    content: contenu,
    ...chargerVisuelCombat(duelMisAJour, persoA, persoB),
    components: duelMisAJour.statut !== 'termine' ? construireBoutonsCombat(duelMisAJour) : []
  });
}

// Enregistre le choix de MOUVEMENT d'un joueur — toujours appelée depuis le
// menu éphémère déjà ouvert par handleOuvrirMouvementButton, donc
// interaction.update. Une fois les deux choix reçus, résout la phase
// (resoudreMouvement) : ouvre la phase action du même round, ou repart direct
// sur la phase mouvement du round suivant (fuite), ou termine le duel.
async function enregistrerChoixMouvement(interaction, duelId, typeChoix) {
  const duel = await Duel.findById(duelId);
  if (!duel) {
    return interaction.update({ content: '❌ Duel introuvable.', components: [] });
  }
  if (duel.statut !== 'mouvement') {
    return interaction.update({ content: "❌ Ce n'est plus la phase de mouvement.", components: [] });
  }

  const estA = duel.joueurA.userId === interaction.user.id;
  const estB = duel.joueurB.userId === interaction.user.id;
  if (!estA && !estB) {
    return interaction.update({ content: '❌ Vous ne participez pas à ce duel.', components: [] });
  }

  const champ = estA ? 'joueurA' : 'joueurB';
  const autreChamp = estA ? 'joueurB' : 'joueurA';

  if (duel[champ].choixMouvement) {
    return interaction.update({
      content: `✅ Vous avez déjà choisi (${LABEL_MOUVEMENT[duel[champ].choixMouvement]}) pour ce round. En attente de l'adversaire...`,
      components: []
    });
  }

  // Écriture atomique gardée par le champ encore null : évite qu'un double-clic
  // change le choix déjà enregistré (même pattern que bataillenavale.js).
  const duelMisAJour = await Duel.findOneAndUpdate(
    { _id: duel._id, [`${champ}.choixMouvement`]: null },
    { $set: { [`${champ}.choixMouvement`]: typeChoix } },
    { new: true }
  );

  if (!duelMisAJour) {
    return interaction.update({ content: "✅ Choix déjà enregistré pour ce round. En attente de l'adversaire...", components: [] });
  }

  const perso = await resoudrePersonnage(duel[champ].personnageId, interaction.user.id);
  await interaction.update({ content: `✅ Choix enregistré : ${LABEL_MOUVEMENT[typeChoix]}. En attente de l'adversaire...`, components: [] });

  if (!duelMisAJour[autreChamp].choixMouvement) {
    await annoncerChoixEnAttente(interaction, duelMisAJour, perso);
    return; // l'autre joueur n'a pas encore choisi, la phase attend
  }

  return resoudreEtPublier(interaction, duelMisAJour, resoudreMouvement, '🧭 Les deux duellistes ont fait leur choix... Résolution en cours...');
}

// Enregistre le choix d'ACTION d'un joueur — toujours appelée depuis le menu
// éphémère déjà ouvert par handleOuvrirActionButton, donc interaction.update.
// Une fois les deux choix reçus, résout la phase (resoudreAction) et publie
// le résultat. zone (uniquement pour typeChoix === 'attaque', voir
// handleViserSelect) : zone visée, écrite avec le choix.
async function enregistrerChoixAction(interaction, duelId, typeChoix, zone = null) {
  const duel = await Duel.findById(duelId);
  if (!duel) {
    return interaction.update({ content: '❌ Duel introuvable.', components: [] });
  }
  if (duel.statut !== 'action') {
    return interaction.update({ content: "❌ Ce n'est plus la phase d'action.", components: [] });
  }

  const estA = duel.joueurA.userId === interaction.user.id;
  const estB = duel.joueurB.userId === interaction.user.id;
  if (!estA && !estB) {
    return interaction.update({ content: '❌ Vous ne participez pas à ce duel.', components: [] });
  }

  const champ = estA ? 'joueurA' : 'joueurB';
  const autreChamp = estA ? 'joueurB' : 'joueurA';

  if (duel[champ].choixAction) {
    return interaction.update({
      content: `✅ Vous avez déjà choisi (${LABEL_ACTION[duel[champ].choixAction]}) pour ce round. En attente de l'adversaire...`,
      components: []
    });
  }

  // Le combattant engagé dans CE duel : c'est son arme qui détermine les actions
  // proposées, pas celle du personnage que le joueur incarne éventuellement
  // ailleurs (voir models/Duel.js#personnageId).
  const perso = await resoudrePersonnage(duel[champ].personnageId, interaction.user.id);

  // La Hache est trop lourde pour parer — armeEffective (pas armeType brut) :
  // couvre aussi un Pistolet déchargé retombé sur une Hache en secondaire. Le
  // menu personnalisé ne propose déjà plus ce bouton, mais un menu ouvert
  // avant un changement d'arme (ou un tir) pourrait encore le contenir —
  // filet de sécurité, pas le chemin normal.
  if (typeChoix === 'parade' && perso && armeEffective(perso, duel[champ]) === 'hache') {
    return interaction.update({
      content: '🪓 Une hache est trop lourde pour parer — il vous reste Attaque ou Feinte.',
      components: []
    });
  }

  // Écriture atomique gardée par le champ encore null : évite qu'un double-clic
  // change le choix déjà enregistré (même pattern que bataillenavale.js).
  const zoneEcrite = typeChoix === 'attaque' ? (zone || 'torse') : null;
  const duelMisAJour = await Duel.findOneAndUpdate(
    { _id: duel._id, [`${champ}.choixAction`]: null },
    { $set: { [`${champ}.choixAction`]: typeChoix, [`${champ}.zoneVisee`]: zoneEcrite } },
    { new: true }
  );

  if (!duelMisAJour) {
    return interaction.update({ content: "✅ Choix déjà enregistré pour ce round. En attente de l'adversaire...", components: [] });
  }

  const labelZone = zoneEcrite && zoneEcrite !== 'torse' ? ` (vise : ${LABEL_ZONE[zoneEcrite]})` : '';
  await interaction.update({ content: `✅ Choix enregistré : ${LABEL_ACTION[typeChoix]}${labelZone}. En attente de l'adversaire...`, components: [] });

  if (!duelMisAJour[autreChamp].choixAction) {
    await annoncerChoixEnAttente(interaction, duelMisAJour, perso);
    return; // l'autre joueur n'a pas encore choisi, la phase attend
  }

  return resoudreEtPublier(interaction, duelMisAJour, resoudreAction, '⚔️ Les deux duellistes ont fait leur choix... Résolution en cours...');
}

// Valide l'éligibilité des deux joueurs et crée le Duel en statut "attente".
// Retourne soit { ok: false, message } soit { ok: true, duel, defieur, adversaire }.
// Appelé depuis les handlers du menu /personnage (bouton direct ou sélecteur de joueur).
async function creerDefi(interaction, adversaireUser) {
  if (adversaireUser.id === interaction.user.id) {
    return { ok: false, message: '❌ Vous ne pouvez pas vous défier vous-même.' };
  }

  const [defieur, adversaire] = await Promise.all([
    getPersonnageActif(interaction.user.id),
    getPersonnageActif(adversaireUser.id)
  ]);

  if (!defieur) {
    return { ok: false, message: "❌ Vous n'avez pas de personnage validé." };
  }
  if (!adversaire) {
    return { ok: false, message: `❌ **${adversaireUser.username}** n'a pas de personnage validé.` };
  }
  if (defieur.stats.constitution <= 0) {
    return { ok: false, message: "❌ Vos statistiques n'ont pas encore été définies par un MJ." };
  }
  if (adversaire.stats.constitution <= 0) {
    return { ok: false, message: `❌ Les statistiques de **${adversaire.nomPersonnage}** n'ont pas encore été définies par un MJ.` };
  }
  if (!defieur.armeType) {
    return { ok: false, message: "❌ Votre type d'arme n'a pas encore été défini par un MJ." };
  }
  if (!adversaire.armeType) {
    return { ok: false, message: `❌ Le type d'arme de **${adversaire.nomPersonnage}** n'a pas encore été défini par un MJ.` };
  }
  if (await trouverDuelActif(interaction.user.id)) {
    return { ok: false, message: '❌ Vous avez déjà un duel en attente ou en cours.' };
  }
  if (await trouverDuelActif(adversaireUser.id)) {
    return { ok: false, message: `❌ **${adversaire.nomPersonnage}** a déjà un duel en attente ou en cours.` };
  }

  const pvMaxA = 10 + defieur.stats.constitution * 2;
  const pvMaxB = 10 + adversaire.stats.constitution * 2;

  const duel = await Duel.create({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    statut: 'attente',
    joueurA: { userId: interaction.user.id, personnageId: defieur._id, pvActuel: pvMaxA, pvMax: pvMaxA },
    joueurB: { userId: adversaireUser.id, personnageId: adversaire._id, pvActuel: pvMaxB, pvMax: pvMaxB },
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });

  return { ok: true, duel, defieur, adversaire };
}

// Message public de défi (contenu + boutons Accepter/Refuser), envoyé après creerDefi.
function construireMessageDefi(duel, defieur, adversaireUserId) {
  const accepter = new ButtonBuilder().setCustomId(`duel_accepter_${duel._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success);
  const refuser = new ButtonBuilder().setCustomId(`duel_refuser_${duel._id}`).setLabel('❌ Refuser').setStyle(ButtonStyle.Danger);

  return {
    content: `⚔️ <@${adversaireUserId}>, **${defieur.nomPersonnage}** vous défie en duel !`,
    components: [new ActionRowBuilder().addComponents(accepter, refuser, boutonForcerCloture(duel))]
  };
}

module.exports = {
  creerDefi,
  construireMessageDefi,

  // Moteur de résolution : fonctions PURES (ne font que muter `duel` et
  // renvoyer le texte du récap — aucun accès base, aucune interaction Discord).
  // Exportées pour être testables isolément et pour permettre de simuler des
  // milliers de duels hors Discord, même principe que les fonctions du moteur
  // exportées par commands/batailleterrestre.js.
  resoudreMouvement,
  resoudreAction,

  // ------------------------------------------------------------------
  // BOUTONS
  // ------------------------------------------------------------------

  async handleAccepterButton(interaction) {
    const duelId = interaction.customId.replace('duel_accepter_', '');
    const duel = await Duel.findById(duelId);
    if (!duel) {
      return interaction.reply({ content: '❌ Duel introuvable.', flags: 64 });
    }
    if (duel.statut !== 'attente') {
      return interaction.reply({ content: "❌ Ce duel n'est plus en attente.", flags: 64 });
    }
    if (interaction.user.id !== duel.joueurB.userId) {
      return interaction.reply({ content: '❌ Seul le joueur défié peut accepter.', flags: 64 });
    }
    if (Date.now() - duel.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
      await Duel.deleteOne({ _id: duel._id });
      return interaction.reply({ content: '❌ Ce défi a expiré.', flags: 64 });
    }

    const { persoA, persoB } = await chargerCombattants(duel);
    if (!persoA || !persoB) {
      await Duel.deleteOne({ _id: duel._id });
      return interaction.update({ content: "❌ Duel annulé : un des personnages n'a plus de fiche validée.", components: [] });
    }

    // Le combat s'ouvre directement sur la phase MOUVEMENT (round 1) — voir
    // resoudreMouvement/construireComposantsMouvement.
    duel.statut = 'mouvement';
    duel.expireAt = null; // combat actif : ne doit plus jamais expirer tout seul
    duel.messageId = interaction.message.id; // édité en place ci-dessous, l'ID ne change pas
    await duel.save();

    return interaction.update({
      content: `⚔️ **${persoA.nomPersonnage}** vs **${persoB.nomPersonnage}** — le duel commence ! Choisissez votre mouvement en secret.`,
      ...chargerVisuelCombat(duel, persoA, persoB),
      components: construireBoutonsCombat(duel)
    });
  },

  async handleRefuserButton(interaction) {
    const duelId = interaction.customId.replace('duel_refuser_', '');
    const duel = await Duel.findById(duelId);
    if (!duel) {
      return interaction.reply({ content: '❌ Duel introuvable.', flags: 64 });
    }
    if (duel.statut !== 'attente') {
      return interaction.reply({ content: "❌ Ce duel n'est plus en attente.", flags: 64 });
    }
    if (interaction.user.id !== duel.joueurB.userId) {
      return interaction.reply({ content: '❌ Seul le joueur défié peut refuser.', flags: 64 });
    }

    await Duel.deleteOne({ _id: duel._id });

    return interaction.update({ content: '❌ Le duel a été refusé.', components: [] });
  },

  handleOuvrirMouvementButton,
  handleOuvrirActionButton,

  async handleChoixAvancerButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_avancer_', '');
    return enregistrerChoixMouvement(interaction, duelId, 'avancer');
  },

  async handleChoixReculerButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_reculer_', '');
    return enregistrerChoixMouvement(interaction, duelId, 'reculer');
  },

  async handleChoixTenirButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_tenir_', '');
    return enregistrerChoixMouvement(interaction, duelId, 'tenir');
  },

  async handleChoixFuirButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_fuir_', '');
    return enregistrerChoixMouvement(interaction, duelId, 'fuir');
  },

  // Select de visée (voir construireComposantsAction/OPTIONS_VISEE) : choisir
  // Attaque, c'est choisir sa zone en un seul geste plutôt qu'un aller-retour
  // supplémentaire.
  async handleViserSelect(interaction) {
    const duelId = interaction.customId.replace('duel_viser_', '');
    const zone = interaction.values[0];
    return enregistrerChoixAction(interaction, duelId, 'attaque', zone);
  },

  async handleChoixFeinteButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_feinte_', '');
    return enregistrerChoixAction(interaction, duelId, 'feinte');
  },

  async handleChoixParadeButton(interaction) {
    const duelId = interaction.customId.replace('duel_choix_parade_', '');
    return enregistrerChoixAction(interaction, duelId, 'parade');
  },

  // Clôture manuelle par un MJ, à n'importe quel stade (attente/mouvement/
  // action) — supprime le duel sans vainqueur ni effet sur les personnages,
  // pour débloquer un combat abandonné (voir boutonForcerCloture ci-dessus).
  async handleForcerClotureButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }
    const duelId = interaction.customId.replace('duel_forcercloture_', '');
    const duel = await Duel.findById(duelId);
    if (!duel) {
      return interaction.update({ content: '❌ Ce duel a déjà été clôturé.', components: [] });
    }

    await Duel.deleteOne({ _id: duel._id });

    return interaction.update({
      content: `🛑 Duel clôturé par un MJ (<@${interaction.user.id}>) — aucun vainqueur, les deux joueurs sont libres de repartir au combat.`,
      components: []
    });
  }
};
