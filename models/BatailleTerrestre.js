// models/BatailleTerrestre.js
// Bataille TERRESTRE tactique à N camps, sur le même principe à DEUX PHASES
// simultanées que models/BatailleNavale.js (mouvement puis action, résolues dès
// que TOUS les acteurs ont répondu) — mais à terre, l'unité qui manœuvre n'est
// pas un navire : c'est un GROUPE d'hommes débarqués.
//
// Principe fondateur (inchangé) : une armée n'est PAS une entité qu'on recrute à
// part, c'est l'équipage DÉBARQUÉ de navires alliés (Navire.equipageActuel, qui
// a déjà son coût). Nouveauté : un capitaine DÉCOUPE librement ses hommes
// débarqués en plusieurs GROUPES, qu'il déplace et fait agir indépendamment, et
// qu'il peut scinder/fusionner en cours de bataille (« pool libre »). D'où la
// composition[] d'un groupe : la trace, par navire-source, d'où viennent ses
// hommes et ses canons — ce qui permet, à la fin, de débiter pertes et pièces
// au bon navire même après des réorganisations.
//
// Chaque round : PHASE MOUVEMENT (chaque groupe pivote / avance / charge) puis
// PHASE ACTION (chaque groupe tire OU se bat au corps-à-corps OU se met en
// défensive). Positions (x,y) et cap réels, en encablures, dans le MÊME repère
// et avec la MÊME géométrie que la bataille navale (utils/navires.js). Voir
// commands/batailleterrestre.js pour la résolution, gameData.BATAILLE_TERRESTRE
// pour les constantes.
const mongoose = require('mongoose');

// D'où viennent les hommes ET les canons d'un groupe, par navire-source. Un
// groupe peut mélanger plusieurs navires (après une fusion) : d'où un tableau.
// effectifDebarque vit dans bataille.debarquements (registre par navire) ; ici
// on ne garde que ce qui est ENCORE dans ce groupe — les pertes réduisent
// directement `effectif`, les canons perdus sont recalculés à la conclusion.
const compositionSchema = new mongoose.Schema({
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
  effectif: { type: Number, required: true, min: 0 },
  // Pièces débarquées et traînées avec ces hommes (renforcent le TIR du groupe,
  // voir gameData.PUISSANCE_CANON_SIEGE). Prélevées sur la batterie MONTÉE du
  // navire (Navire.canons), jamais canonsEnCale. À la scission d'un groupe, les
  // pièces se répartissent par division entière ; à la fusion, elles s'ajoutent.
  canons: {
    quatre: { type: Number, default: 0, min: 0 },
    douze: { type: Number, default: 0, min: 0 },
    vingtQuatre: { type: Number, default: 0, min: 0 }
  }
}, { _id: false });

// Un GROUPE : l'unité tactique de base, calquée sur navireEngageSchema du naval.
// Garde son _id Mongoose auto-généré — identifiant stable pour cibler les ordres
// (choixMouvement/choixAction), les cibles de tir/mêlée/charge, et les écritures.
const groupeSchema = new mongoose.Schema({
  // _id du camp (sous-document de camps[]) auquel ce groupe appartient.
  campId: { type: mongoose.Schema.Types.ObjectId, required: true },
  // Le capitaine qui commande ce groupe (donne ses ordres). Pour une GARNISON
  // (estFort), c'est la clé sentinelle du camp (camp._id.toString()) : un seul
  // « commandant » pour le fort, le gouverneur assiégé ou un MJ.
  capitaineId: { type: String, required: true },
  // Libellé court affiché sur la carte et dans les menus ("Groupe A", "Aile
  // gauche"...). Unique par capitaine, pour qu'on s'y retrouve entre ses groupes.
  nom: { type: String, required: true },

  // 'infanterie' : des hommes (composition.effectif), aucun canon. 'artillerie' :
  // des canons (composition.canons) servis par un petit équipage
  // (composition.effectif = servants). Les deux types ne FUSIONNENT jamais entre
  // eux (voir commands/batailleterrestre.js#handleFusionnerButton), et
  // l'artillerie bouge/pivote lentement et ne charge pas (voir paramsMouvement).
  type: { type: String, enum: ['infanterie', 'artillerie'], default: 'infanterie' },

  // MORAL 0-100 (voir gameData.BATAILLE_TERRESTRE) : sous 0 le groupe ROMPT.
  // Le Fort de garnison (estFort) l'ignore (il tient jusqu'au bout).
  moral: { type: Number, default: 100, min: 0, max: 100 },
  // Le groupe a rompu : il fuit tout seul vers l'arrière (incontrôlable), et se
  // rallie si son moral remonte assez loin des ennemis (hystérésis, voir
  // resoudrePhaseAction). Persistant entre les rounds.
  enDeroute: { type: Boolean, default: false },
  // FORMATION d'infanterie (gameData.BATAILLE_TERRESTRE.FORMATIONS) : le choix
  // tactique du round. Ignorée pour l'artillerie et le Fort.
  formation: { type: String, enum: ['ligne', 'colonne', 'carre', 'tirailleurs'], default: 'ligne' },

  composition: { type: [compositionSchema], default: [] },

  // Position RÉELLE + orientation (cap en degrés, même repère que la bataille
  // navale : 0 = +x, y vers le bas). Le cap décide de l'arc de tir frontal et
  // du sens de l'avance/charge.
  x: { type: Number, required: true },
  y: { type: Number, required: true },
  cap: { type: Number, default: 0 },

  // Case de la grille de DÉPLOIEMENT choisie par le joueur avant le combat
  // (voir utils/deploiement.js). Source de vérité tant que statut ===
  // 'deploiement' : x/y/cap en sont recalculés. Ignorée une fois le combat
  // lancé (les positions évoluent alors librement).
  caseDeploiement: { type: String, default: 'centre-milieu' },

  // Ce groupe a CHARGÉ ce round : sa prochaine mêlée bénéficie de BONUS_CHARGE.
  // Posé en phase mouvement, consommé à la résolution de la phase action.
  aCharge: { type: Boolean, default: false },

  // GARNISON d'un Fort en siège, commandée par le gouverneur de la colonie (ou
  // un MJ). Son avantage défensif ne lui est plus attaché : il vient des
  // ouvrages qu'elle occupe (terre-plein, bastions — voir
  // commands/batailleterrestre.js#genererFortifications), donc elle le perd si
  // elle sort de ses murs. Sa chute (effectif 0) rend la colonie vacante — voir
  // commands/batailleterrestre.js#terminerBataille.
  estFort: { type: Boolean, default: false },
  // Effectif d'une GARNISON (estFort) : dérivé du niveau de Fort au démarrage,
  // il ne vient d'aucun navire — donc pas de composition[], son effectif vit
  // ici. Ignoré pour un groupe de joueurs (dont l'effectif = somme de
  // composition), voir commands/batailleterrestre.js#effectifGroupe.
  effectifFort: { type: Number, default: 0, min: 0 },

  // Ordre du round en cours, remis à null dès la phase résolue.
  //   choixMouvement :
  //     { type:'pivoter', ref:{ type:'vers'|'oppose', cibleGroupeId } | { type:'absolu', degres } }
  //   | { type:'avancer', ref?:<comme pivoter, orientation légère en marche> }
  //   | { type:'charger', cibleGroupeId }
  //   | { type:'immobile' }            -> tenir sa position (et posé d'office sur un Fort)
  choixMouvement: { type: mongoose.Schema.Types.Mixed, default: null },
  //   choixAction :
  //     { type:'tir', cibleGroupeId }
  //   | { type:'melee', cibleGroupeId }
  //   | { type:'defensive' }
  choixAction: { type: mongoose.Schema.Types.Mixed, default: null }
});

// Un camp = une simple FACTION (les hommes vivent dans les groupes, plus dans
// des contributions). colonieId renseigné => camp GARNISON d'un siège.
const campSchema = new mongoose.Schema({
  nom: { type: String, required: true },
  colonieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', default: null },
  // Nombre de groupes de ce camp AU DÉMARRAGE — figé alors, sert au calcul de
  // RUPTURE D'ARMÉE (voir commands/batailleterrestre.js, quand assez de groupes
  // ont été anéantis ou ont rompu, tout le camp cède).
  groupesInitiaux: { type: Number, default: 0 }
});

// Registre des débarquements, par navire : combien d'hommes/canons CE navire a
// mis à terre AU TOTAL dans cette bataille (renforts compris). Ne diminue
// jamais — c'est la référence pour (a) plafonner le débarquement à
// equipageActuel - manoeuvreMin, (b) calculer les pertes finales par navire =
// effectifTotal - survivants (survivants = somme des composition.effectif de ce
// navire dans TOUS les groupes encore présents ou rembarqués). Un navire n'a
// qu'UNE entrée : un second débarquement incrémente l'existante.
const debarquementSchema = new mongoose.Schema({
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
  capitaineId: { type: String, required: true },
  campId: { type: mongoose.Schema.Types.ObjectId, required: true },
  effectifTotal: { type: Number, required: true, min: 0 },
  canonsTotal: {
    quatre: { type: Number, default: 0, min: 0 },
    douze: { type: Number, default: 0, min: 0 },
    vingtQuatre: { type: Number, default: 0, min: 0 }
  }
}, { _id: false });

// Élément de terrain / DÉCOR posé par un MJ. Un disque {x, y, rayon} aux effets
// mécaniques réels et LOCALISÉS sur le mouvement, le tir (ligne de vue + couvert)
// et la mêlée. Deux formes :
//   - PRESET : `type` renseigné (foret/colline/obstacle/riviere) — les effets
//     viennent de gameData.BATAILLE_TERRESTRE.TERRAINS[type] (rétro-compatible).
//   - PERSONNALISÉ (décor libre) : `effets` renseigné (le MJ choisit emoji, nom,
//     couleur ET les effets) — voir commands/batailleterrestre.js#defTerrain.
const terrainSchema = new mongoose.Schema({
  // PRESET : un des 4 types connus. Absent pour un élément personnalisé.
  type: { type: String, enum: ['foret', 'colline', 'obstacle', 'riviere', null], default: null },
  x: { type: Number, required: true },
  y: { type: Number, required: true },
  rayon: { type: Number, required: true, min: 1 },
  label: { type: String, default: '' },

  // PERSONNALISÉ uniquement : identité visuelle + effets choisis par le MJ.
  emoji: { type: String, default: '' },
  couleur: { type: String, default: '' },
  // Présent => élément personnalisé (defTerrain lit ces effets au lieu du preset).
  // couvertTir/ralentit/bonusMelee : multiplicateurs (1 = neutre, <1 = couvert /
  // ralentit, >1 = bonus de mêlée). bloqueVue/bloqueMouvement/coupeCharge : booléens.
  effets: {
    type: {
      bloqueVue: { type: Boolean, default: false },
      bloqueMouvement: { type: Boolean, default: false },
      coupeCharge: { type: Boolean, default: false },
      couvertTir: { type: Number, default: 1 },
      ralentit: { type: Number, default: 1 },
      bonusMelee: { type: Number, default: 1 }
    },
    default: undefined
  }
}, { _id: false });

const batailleTerrestreSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true },

  // 'deploiement' : les camps sont formés, chaque joueur place ses groupes sur
  // la grille de sa zone (voir utils/deploiement.js) avant le premier round.
  statut: { type: String, enum: ['attente', 'deploiement', 'mouvement', 'action', 'termine'], default: 'attente' },

  // Le capitaine qui a ouvert le rassemblement (seul lui, ou un MJ, peut
  // démarrer le combat).
  fondateurId: { type: String, required: true },

  // camps[0] est le camp du fondateur. Figés dès le démarrage. Un camp vaincu
  // RESTE dans le tableau (ses groupes anéantis/retirés portent les pertes à
  // débiter).
  camps: { type: [campSchema], default: [] },

  // Les unités tactiques en jeu. camps ⟷ groupes via groupe.campId.
  groupes: { type: [groupeSchema], default: [] },

  // Groupes qui ont battu en retraite (rembarqués) : retirés du combat mais
  // CONSERVÉS ici pour que leurs survivants comptent (pas de perte) et que
  // leurs pertes déjà subies restent débitées à la fin — comme naviresRendus au
  // naval.
  groupesRetires: { type: [groupeSchema], default: [] },

  debarquements: { type: [debarquementSchema], default: [] },

  // SIÈGES uniquement — les hommes engagés qui n'ont pas encore touché terre.
  // Un assaut amphibie ne débarque pas une armée d'un bloc : les chaloupes font
  // la navette, et chaque VAGUE est plafonnée par ce que le navire porte
  // d'embarcations (voir commands/batailleterrestre.js#capaciteChaloupe). Le
  // joueur engage donc tout son monde d'un coup, mais il arrive au
  // compte-gouttes, une vague par round (voir debarquerVagues, appelé à
  // l'ouverture de chaque phase de mouvement) — et chaque vague essuie le feu
  // des canons côtiers pendant la traversée. C'est ce qui donne au défenseur sa
  // fenêtre : écraser les premiers arrivants avant que le gros ne débarque.
  // `restant` = hommes encore à bord ; l'entrée disparaît une fois à sec.
  vaguesEnAttente: {
    type: [new mongoose.Schema({
      navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      capitaineId: { type: String, required: true },
      campId: { type: mongoose.Schema.Types.ObjectId, required: true },
      // Groupe d'infanterie que ces renforts rejoindront en arrivant (celui né
      // de la première vague). S'il a été anéanti entre-temps, la vague fonde
      // un nouveau groupe.
      groupeId: { type: mongoose.Schema.Types.ObjectId, default: null },
      restant: { type: Number, default: 0 },
      parVague: { type: Number, default: 0 }
    }, { _id: false })],
    default: []
  },

  terrain: { type: [terrainSchema], default: [] },

  round: { type: Number, default: 0 },

  // Rounds CONSÉCUTIFS sans qu'aucune paire de groupes ennemis ne soit à portée
  // de tir ni au contact — au-delà de gameData.BATAILLE_TERRESTRE.
  // ROUNDS_RUPTURE_CONTACT, la bataille se termine sans vainqueur (rupture de
  // contact), symétrique de fuiteReussie au naval. Remis à 0 dès qu'une paire
  // se retrouve à portée.
  roundsSansContact: { type: Number, default: 0 },

  // Interventions du MJ sur les chiffres (le RP qui entre dans le combat) —
  // inchangé par rapport à l'ancien moteur. `raison` obligatoire et publique.
  influences: {
    type: [{
      campId: { type: mongoose.Schema.Types.ObjectId, required: true },
      modAttaque: { type: Number, default: 0 },
      modDefense: { type: Number, default: 0 },
      permanent: { type: Boolean, default: false },
      roundApplique: { type: Number, required: true },
      raison: { type: String, required: true },
      mjId: { type: String, required: true }
    }],
    default: []
  },

  creeAt: { type: Date, default: Date.now },

  // Filet de sécurité DB (TTL Mongo) : purge un rassemblement 'attente' jamais
  // démarré. Mis à null au démarrage ; les fins normales suppriment le document.
  expireAt: { type: Date, default: null }
});

batailleTerrestreSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('BatailleTerrestre', batailleTerrestreSchema);
