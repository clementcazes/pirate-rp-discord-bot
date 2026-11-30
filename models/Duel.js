// models/Duel.js
// Un duel actif entre deux personnages. Les PV de combat sont suivis ici,
// PAS sur le document Personnage : les stats de base restent intactes,
// seul l'état du duel en cours (éphémère) vit dans ce modèle.
const mongoose = require('mongoose');

const combattantSchema = new mongoose.Schema({
  // Compte Discord : qui clique sur les boutons du duel.
  userId: { type: String, required: true },

  // Personnage réellement engagé dans le duel, figé au moment du défi. Depuis le
  // multi-personnage (utils/personnages.js), le userId ne suffit plus à le
  // retrouver : un joueur qui bascule de personnage en plein duel verrait sinon
  // ses PV, son arme et ses stats changer d'un round à l'autre.
  // null sur les duels créés avant le multi-personnage.
  personnageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Personnage', default: null },

  pvActuel: { type: Number, default: 0 },
  pvMax: { type: Number, default: 0 },
  // Choix du round en cours, aveugles et remis à null dès que les deux ont
  // choisi et que la phase concernée est résolue — un champ par phase (même
  // découpage que groupeSchema.choixMouvement/choixAction dans
  // models/BatailleTerrestre.js). Fuir vit dans choixMouvement (c'est un
  // déplacement, pas un coup) : la phase action est un triangle pur.
  choixMouvement: { type: String, enum: ['avancer', 'reculer', 'tenir', 'fuir', null], default: null },
  choixAction: { type: String, enum: ['attaque', 'feinte', 'parade', null], default: null },
  // Vrai si ce combattant a choisi Reculer en phase mouvement CE round : lui
  // donne un bonus de défense à la résolution de la phase action du MÊME
  // round, puis se remet à false — exactement le pattern de
  // groupeSchema.aCharge ("posé en phase mouvement, consommé en phase
  // action"). Reprend le rôle défensif de l'ancien bouton Repli.
  recula: { type: Boolean, default: false },
  // Vrai si ce combattant a mordu sur une Feinte en pariant sur une Parade au
  // round précédent : lui inflige un malus de défense ce round-ci puis se remet
  // à false, que le malus ait joué ou non.
  deseiquilibre: { type: Boolean, default: false },
  // Zone visée par CE combattant s'il a choisi Attaque ce round (voir
  // duel.js#MALUS_VISEE) : suit exactement le cycle de `choixAction` (écrit
  // avec lui, remis à null par resoudreAction#clore). Reste null pour toute
  // autre action — la Feinte ne cible pas, même dans la branche où elle
  // traverse une Parade (c'est un bluff qui passe, pas un coup choisi).
  zoneVisee: { type: String, enum: ['torse', 'tete', 'bras', 'jambes', null], default: null },
  // Les trois flags suivants sont posés sur la VICTIME d'une touche en zone
  // spéciale et consommés au round suivant, exactement comme deseiquilibre —
  // lus puis systématiquement remis à false, qu'ils aient servi ou non (voir
  // duel.js#appliquerEffetZone). etourdi/brasBlesse ne concernent que le
  // combat : lus/reset en phase action (resoudreAction). jambeBlessee touche
  // la Vitesse, pertinente aux DEUX phases : lu sans reset en phase mouvement
  // (resoudreMouvement, malus sur les jets d'avancer/reculer/fuir), puis lu
  // ET reset en phase action du même round (resoudreAction) — pas de champ
  // supplémentaire, juste deux lectures dans le round pour un seul flag.
  etourdi: { type: Boolean, default: false }, // touché à la tête : malus de défense au round suivant
  brasBlesse: { type: Boolean, default: false }, // touché au bras armé : malus Escrime/Tir au round suivant
  jambeBlessee: { type: Boolean, default: false }, // touché aux jambes : malus Vitesse au round suivant
  // Vrai dès qu'une arme à feu (Pistolet/Mousquet) a tiré : plus aucun
  // rechargement possible pour le reste du duel, l'Attaque retombe alors sur
  // la pseudo-arme 'crosse' (voir duel.js#armeEffective). Reste toujours
  // false pour une arme de mêlée.
  pistoletTire: { type: Boolean, default: false }
}, { _id: false });

const duelSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true },
  // 'mouvement'/'action' : le combat est en cours ET double comme indicateur
  // de PHASE du round courant (même principe que BatailleTerrestre.statut) —
  // remplace l'ancien 'en_cours' unique. Voir duel.js#resoudreMouvement /
  // #resoudreAction.
  statut: { type: String, enum: ['attente', 'mouvement', 'action', 'termine'], default: 'attente' },

  joueurA: { type: combattantSchema, required: true },
  joueurB: { type: combattantSchema, required: true },

  round: { type: Number, default: 1 },
  // Allonge partagée du duel : uniquement modifiée en phase MOUVEMENT
  // (Avancer/Reculer/jet opposé si contestés — voir duel.js#resoudreMouvement).
  // La phase action ne la mute plus jamais (elle ne fait que la LIRE pour
  // savoir si une arme de mêlée subit le malus d'allonge).
  distance: { type: String, enum: ['rapproche', 'ecarte'], default: 'ecarte' },
  vainqueurId: { type: String, default: null },
  fuiteReussie: { type: Boolean, default: false },

  creeAt: { type: Date, default: Date.now },

  // ID du message public de combat courant (round en cours) : permet de
  // l'éditer pour annoncer un statut d'attente sans révéler le choix, voir
  // duel.js#annoncerChoixEnAttente. Remplacé à chaque nouveau round.
  messageId: { type: String, default: null },

  // Filet de sécurité DB : purge automatique (TTL Mongo) d'un défi "attente"
  // jamais accepté/refusé et oublié de tous — sans ça, rien ne le nettoierait
  // jamais si personne ne relance de vérification dessus. Mis à null dès que
  // le combat démarre (ne doit jamais expirer un duel actif) ; les
  // fins normales (victoire/fuite/refus) suppriment le document directement
  // plutôt que de laisser un statut "termine" traîner en base.
  expireAt: { type: Date, default: null }
});

duelSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('Duel', duelSchema);
