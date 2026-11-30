// models/BatailleNavale.js
// Une bataille navale automatisée entre N CAMPS (rassemblement libre : chaque
// capitaine rejoint ou crée un camp avant le début du combat, puis peut
// attaquer tout navire qui n'est pas dans son propre camp) — remplace
// l'arbitrage manuel MJ de l'ancien /navalmj. Chaque round se joue en deux
// phases simultanées — mouvement puis action — résolues dès que TOUS les
// navires encore en état de combattre de TOUS les camps ont répondu. Même
// principe que models/Duel.js (statut attente/en cours/terminé), mais avec
// deux sous-phases par round au lieu d'un tour alterné, et une résolution à N
// navires par camp ET à N camps au lieu d'un duel 1v1.
const mongoose = require('mongoose');

// Un navire engagé dans la bataille, avec le choix en attente pour la phase en
// cours (remis à null dès que la phase — mouvement ou action — est résolue).
// capitaineId est dénormalisé ici (plutôt que relu sur le Navire à chaque
// vérification de permission) : un navire capturé pendant la bataille est de
// toute façon retiré de son camp, donc ce capitaineId ne devient jamais périmé
// pendant la durée de vie de ce sous-document.
const navireEngageSchema = new mongoose.Schema({
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
  capitaineId: { type: String, required: true },
  // {
  //   cap:    { type:'vers'|'oppose', navireCible } | { type:'garder' },
  //   allure: { type:'pleine'|'demi'|'panne' }
  // }
  // La phase de mouvement, c'est la barre et la voilure — rien d'autre :
  //   • cap — ORIENTATION de la proue : virer vers (ou à l'opposé d')un navire de
  //     référence (allié ou ennemi), pivot limité par le taux de rotation de
  //     l'archétype+gréement (utils/navires.js#calculerNouveauCap). Le cap décide
  //     à la fois OÙ LE NAVIRE VA (il avance le long de sa proue) et quels ennemis
  //     tombent à bâbord/tribord/dans l'angle mort, donc lesquels chaque bordée
  //     peut viser. C'est LA décision du round : virer pour aligner ses canons,
  //     c'est aussi choisir où on finit ;
  //   • allure — la voilure portée, donc la fraction de sa vitesse parcourue le
  //     long de ce cap (voir gameData.ALLURES). En panne, le navire ne bouge plus
  //     ET ne peut plus virer (sans erre, pas de gouvernail).
  //
  // Remplace l'ancien couple deplacement(rapproche/eloigne d'un navire) + cap,
  // qui déplaçait le navire indépendamment de son orientation — on pouvait filer
  // plein nord la proue à l'est. Le cap ne coûtait alors rien, puisqu'il ne
  // contraignait pas la route : on présentait son flanc à la plus grosse menace
  // tout en allant où on voulait. « Se rapprocher de A » se joue désormais « cap
  // sur A, pleine voile » ; « s'éloigner de A », « cap à l'opposé de A, pleine
  // voile » ; « maintenir sa position », « garder le cap, en panne ».
  //
  // (Le cap choisi transite dans les customId des menus jusqu'au choix de
  // l'allure, puis les deux sont écrits d'un coup — pas besoin de brouillon ici.)
  choixMouvement: { type: mongoose.Schema.Types.Mixed, default: null },
  // { type:'tir', tirs:[ { cote:'babord'|'tribord'|'pleine', navireCible, partie:'coque'|'mats' }, ... ] }
  //   -> jusqu'à DEUX bordées, une par bord, sur deux cibles distinctes (cote
  //      'pleine' = Fort, batterie entière sur une seule cible, pas de bords).
  // | { type:'eperonnage'|'abordage', navireCible }
  // | { type:'defensive' }
  // | { type:'melee' }  -> posé d'OFFICE sur un navire déjà agrippé à l'ennemi :
  //                        son équipage se bat au sabre, il ne tire pas et ne
  //                        manœuvre pas ce round (voir abordagesEnCours).
  // Pas de 'rompre' ici : la tentative de rompre l'abordage n'est pas un choix
  // pris à l'aveugle en même temps que tout le monde — c'est une réaction
  // demandée au défenseur en fin de round, à chaque round de mêlée (voir
  // reactionsAbordageEnAttente ci-dessous).
  choixAction: { type: mongoose.Schema.Types.Mixed, default: null },
  // Brouillon des bordées en cours de construction : le capitaine choisit sa
  // cible bâbord puis tribord, chaque étape s'accumule ici et n'est promue dans
  // choixAction qu'une fois le choix des deux bords terminé — un champ à part
  // (plutôt qu'un choixAction partiel) évite que la vérification « tous les
  // navires ont-ils choisi ? » (qui teste choixAction) ne compte ce navire comme
  // prêt trop tôt. Vidé à la résolution de la phase. (Le déplacement + cap, plus
  // courts, transitent eux dans les customId des menus, sans brouillon.)
  choixActionBrouillon: { type: mongoose.Schema.Types.Mixed, default: null },
  // Case de la grille de DÉPLOIEMENT choisie avant le combat (voir
  // utils/deploiement.js) : chaque camp reçoit un côté de la carte découpé en 9
  // cases, et chaque capitaine y place ses navires. Source de vérité tant que
  // statut === 'deploiement' (positionsNavires en est recalculé) ; ignorée
  // ensuite, le mouvement prenant le relais.
  caseDeploiement: { type: String, default: 'centre-milieu' },
  // Ce « navire » est en réalité le FORT d'une colonie qui défend (voir
  // Navire.estFort et commands/bataillenavale.js, création de l'avatar de
  // Fort). Recopié ici pour que le placement du déploiement puisse l'ancrer
  // dans un coin de la zone du défenseur sans avoir à recharger les documents
  // Navire (voir appliquerDeploiementNaval) — un Fort ne se déplace pas, il
  // tient un morceau de côte.
  estFort: { type: Boolean, default: false }
}, { _id: false });

// Un camp : nom choisi par son capitaine fondateur (modal), garde son _id
// Mongoose auto-généré — identifiant stable utilisé pour retrouver les paires
// de distances (voir distances ci-dessous) et pour cibler les écritures
// atomiques imbriquées (camps.$[c].navires.$[n]...).
const campSchema = new mongoose.Schema({
  nom: { type: String, required: true },
  navires: { type: [navireEngageSchema], default: [] },

  // Renseigné si ce camp défend une colonie (voir
  // commands/bataillenavale.js#handleDefendreColonieButton) : le Fort de cette
  // colonie est alors un membre normal de `navires` ci-dessus (Navire.estFort),
  // pas une entité à part — seul ce champ marque le camp comme « défense de
  // COLONIE_ID », pour n'autoriser qu'UNE défense par colonie et par bataille,
  // et pour savoir de quelle colonie parler dans le message « voie libre » si
  // son Fort tombe.
  colonieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', default: null }
});

const batailleNavaleSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true },
  // "abordage_reaction" : au moins un abordage a été lancé ce round, en
  // attente que CHAQUE défenseur ciblé décide s'il tente de rompre (voir
  // reactionsAbordageEnAttente). "abordage" : au moins un combat d'équipage
  // résolu (issue notable) ce round, en attente de la décision du/des
  // capitaine(s) vainqueur(s) — voir abordagesEnAttente.
  // 'deploiement' : les camps sont figés, chaque capitaine place ses navires sur
  // la grille de sa zone (voir utils/deploiement.js) avant le premier round.
  statut: { type: String, enum: ['attente', 'deploiement', 'mouvement', 'action', 'abordage_reaction', 'abordage', 'termine'], default: 'attente' },

  // camps[0] est le camp du capitaine qui a ouvert le rassemblement (seul lui,
  // ou un MJ, peut déclencher "⚔️ Démarrer le combat"). N'importe quel
  // capitaine peut rejoindre un camp existant ou en créer un nouveau tant que
  // statut === 'attente' (voir commands/bataillenavale.js#handleRejoindreButton
  // /handleCreerCampModalSubmit). Figés dès que le combat démarre.
  camps: { type: [campSchema], default: [] },

  // Position RÉELLE de chaque navire sur le plan de bataille (en encablures,
  // repère arbitraire centré sur le point de rencontre). Source de vérité du
  // mouvement depuis le passage au mouvement relatif : les déplacements se
  // résolvent ici (voir utils/navires.js#calculerNouvellesPositions), puis
  // distancesNavires est RECALCULÉ géométriquement à chaque phase de mouvement.
  // Initialisée au démarrage du combat : camps disposés en polygone régulier
  // (séparation DISTANCE_INITIALE), navires d'un camp étalés côte à côte.
  positionsNavires: {
    type: [{
      navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      x: { type: Number, required: true },
      y: { type: Number, required: true },
      // Cap (direction de la proue) en degrés [0, 360), dans le MÊME repère que
      // x/y (0 = +x, sens des angles croissants = celui de la carte, y vers le
      // bas — voir utils/navires.js#bearingDegres). Initialisé au démarrage face
      // au centre ennemi, puis pivoté à chaque phase de mouvement dans la limite
      // du taux de rotation. 0 par défaut pour tolérer une bataille antérieure à
      // l'introduction du cap (champ absent = proue vers l'est, sans conséquence
      // bloquante).
      cap: { type: Number, default: 0 }
    }],
    default: []
  },

  // Distance/zone PAR PAIRE DE NAVIRES DE CAMPS DIFFÉRENTS (pas de paire pour
  // deux navires alliés — non pertinent pour le jeu, une carte générée s'en
  // charge visuellement, voir utils/carteBataille.js). navireA/navireB
  // référencent Navire._id. Depuis le mouvement relatif : cache DÉRIVÉ de
  // positionsNavires (arrondi à l'encablure), reconstruit au démarrage puis à
  // chaque résolution de mouvement — tout le reste du moteur (zones de tir,
  // ciblage, condition de fuite) continue de lire ces paires.
  distancesNavires: {
    type: [{
      navireA: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      navireB: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      distance: { type: Number, required: true }
    }],
    default: []
  },

  // Grappins ACCROCHÉS : les paires de navires engagées dans un corps-à-corps
  // qui DURE. Une fois les grappins lancés, les deux équipages continuent de
  // s'étriper round après round, jusqu'à ce que l'un tombe ou que le défenseur
  // parvienne à couper les grappins.
  //
  // ⚠️ Le corps-à-corps s'inscrit DANS le round, il ne le suspend pas. Chaque
  // round garde sa structure complète — mouvement, action, PUIS mêlée :
  //   • les navires accrochés ne manœuvrent pas et ne tirent pas (leur équipage
  //     est au sabre sur les ponts) : leurs choix sont posés d'office, voir
  //     commands/bataillenavale.js#forcerMouvementsAutomatiques / #forcerActionsAutomatiques ;
  //   • TOUS LES AUTRES navires manœuvrent et tirent normalement — la flotte
  //     n'attend pas que la mêlée se termine ;
  //   • en fin de round (après la résolution des tirs), chaque paire accrochée
  //     joue un round de mêlée, le défenseur pouvant à chaque fois tenter de
  //     rompre. S'il réussit, les deux navires sont libres et retrouvent leurs
  //     ordres dès la phase de mouvement du round suivant.
  //
  // Une paire quitte cette liste dans trois cas seulement :
  //   • le défenseur réussit à rompre ;
  //   • un des deux équipages est anéanti (la paire passe en abordagesEnAttente
  //     pour la décision Piller/Capturer/Relâcher/Saborder du vainqueur) ;
  //   • un des deux navires quitte le combat (coulé, capturé, sabordé, rendu).
  //
  // "mutuel" : les DEUX capitaines ont choisi d'aborder l'autre le même round.
  // C'est UN seul corps-à-corps, pas deux (sinon la mêlée était résolue deux fois
  // dans le round, doublant les pertes) — et on ne demande à personne s'il veut
  // « rompre » à l'instant où les grappins volent : les deux le voulaient. Le
  // drapeau est consommé après cette première mêlée.
  abordagesEnCours: {
    type: [{
      navireAttaquantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      navireDefenseurId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      mutuel: { type: Boolean, default: false }
    }],
    default: []
  },

  // File de travail du round de mêlée EN COURS : les paires de abordagesEnCours
  // qui n'ont pas encore joué leur round ce tour-ci. Pour chacune, on demande
  // d'abord au capitaine du navire DÉFENSEUR s'il tente de rompre les grappins
  // (une chance à chaque round, tant que le corps-à-corps dure), puis on résout
  // la mêlée. Traitées une à la fois (voir
  // commands/bataillenavale.js#presenterProchaineReactionAbordage) ; refaite à
  // neuf depuis abordagesEnCours à chaque nouveau round de mêlée.
  reactionsAbordageEnAttente: {
    type: [{
      navireAttaquantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      navireDefenseurId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      mutuel: { type: Boolean, default: false }
    }],
    default: []
  },

  // File des abordages RÉSOLUS avec une issue notable (défenseur anéanti ou
  // assaut repoussé) ce round, en attente d'une décision Capturer/Piller/
  // Saborder — plusieurs peuvent se résoudre dans le même round, traitées une
  // à la fois (voir commands/bataillenavale.js#presenterProchainAbordageEnAttente).
  abordagesEnAttente: {
    type: [{
      navireVainqueurId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      navireVaincuId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true }
    }],
    default: []
  },

  // Navires ayant CHOISI de se rendre (voir
  // commands/bataillenavale.js#handleRendreConfirmerButton) avant la phase de
  // mouvement d'un round : retirés immédiatement du combat (comme un navire
  // coulé), mais gardés en mémoire ici avec le camp auquel ils appartenaient à
  // cet instant — campId ne référence plus forcément un camp encore présent
  // dans `camps` (il a pu être éliminé/vidé entre-temps). Si ce camp n'est PAS
  // l'unique camp restant à la fin de la bataille (donc a perdu), le navire
  // rendu rejoint abordagesEnAttente pour une décision Capturer/Piller/
  // Saborder du camp vainqueur (voir terminerBatailleOuTraiterRendus). Sans
  // vainqueur net (égalité/fuite) ou si son camp gagne malgré tout, il reste
  // simplement retiré du combat, sans conséquence supplémentaire.
  naviresRendus: {
    type: [{
      navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
      capitaineId: { type: String, required: true },
      campId: { type: mongoose.Schema.Types.ObjectId, required: true },
      campNom: { type: String, required: true }
    }],
    default: []
  },

  // Mouvements de pillage/échange EN ATTENTE pour l'entrée courante de
  // abordagesEnAttente[0] (voir commands/bataillenavale.js#handleAbordagePiller*) :
  // rien n'est appliqué aux navires tant que le vainqueur n'a pas cliqué
  // "✅ Valider l'échange" — à ce moment-là, TOUT le panier est vérifié et
  // appliqué d'un coup (impact NET sur la cale des deux navires), jamais
  // mouvement par mouvement, pour qu'un dépôt+retrait qui se compensent ne
  // puisse jamais échouer à cause de l'ordre des opérations. Vidé à la
  // validation ET à chaque décision terminale (Capturer/Relâcher/Saborder) qui
  // dépile abordagesEnAttente, pour ne jamais fuiter sur la paire suivante.
  panierPillage: {
    type: [{
      direction: { type: String, enum: ['prendre', 'deposer'], required: true },
      type: { type: String, enum: ['res', 'canon'], required: true },
      cle: { type: String, required: true },
      quantite: { type: Number, required: true }
    }],
    default: []
  },

  fuiteReussie: { type: Boolean, default: false },

  creeAt: { type: Date, default: Date.now },

  // Filet de sécurité DB : purge automatique (TTL Mongo) d'un rassemblement
  // "attente" jamais démarré et oublié de tous. Mis à null dès que le combat
  // démarre réellement (mouvement/action) ; les fins normales (victoire/fuite)
  // suppriment le document directement plutôt que de le laisser en "termine".
  expireAt: { type: Date, default: null }
});

batailleNavaleSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('BatailleNavale', batailleNavaleSchema);
