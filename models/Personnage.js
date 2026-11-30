const mongoose = require('mongoose');

const personnageSchema = new mongoose.Schema({
  // PLUS unique : un joueur peut mener plusieurs personnages (voir
  // gameData.MAX_PERSONNAGES_PAR_JOUEUR et utils/personnages.js). userId reste
  // l'identité de COMPTE Discord — qui a le droit d'agir — tandis que _id est
  // désormais l'identité de JEU : qui possède, encaisse et combat. Les deux ne
  // se confondent plus, et tout code qui déduisait un personnage d'un userId
  // seul doit passer par utils/personnages.js.
  //
  // L'unicité protégeait aussi contre deux validations concurrentes de la même
  // fiche (vote 3/3 + forçage admin quasi simultanés) ; ce rôle est repris par
  // l'index unique partiel sur reservationId défini plus bas, qui reste atomique
  // là où la vérification applicative de ticket.js#validerFiche ne l'est pas.
  userId: { type: String, required: true, index: true },
  username: { type: String, required: true },
  nomPersonnage: { type: String, required: true },

  // Personnage que le joueur incarne actuellement : celui sur lequel agissent
  // toutes les commandes qui ne désignent pas explicitement une cible (voir
  // utils/personnages.js#getPersonnageActif). Exactement un personnage actif par
  // userId — l'invariant est maintenu par #setPersonnageActif, jamais en écrivant
  // ce champ à la main.
  actif: { type: Boolean, default: true },

  // Réservation validée à l'origine de ce personnage (models/Reservation.js).
  // Sert de clé d'idempotence : deux validations concurrentes de la MÊME fiche
  // portent le même reservationId et la seconde échoue en 11000, alors que deux
  // fiches DIFFÉRENTES du même joueur passent toutes les deux.
  reservationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Reservation', default: null },
  age: { type: String, required: true },
  affiliation: { type: String, required: true },
  metier: { type: String, required: true },
  faceclaim: { type: String, required: true },
  image: { type: String, required: true },
  lienFiche: { type: String, required: true },
  validatedAt: { type: Date, default: Date.now },

  // --- Ajouts ---

  or: { type: Number, default: 0, min: 0 }, // portefeuille personnel

  grade: {
    palier: { type: Number, default: 1, min: 1 }
    // Le label et l'effet (salaire marine ou parts pirate) se déduisent
    // dynamiquement via config/grades.js -> getGradeInfo(affiliation, palier)
    // pas besoin de les dupliquer ici.
  },

  // Équipage nommé d'un navire dont ce personnage n'est PAS le capitaine (le lien
  // capitaine <-> navire reste porté par Navire.capitaineId). Distinct du chiffre
  // générique Navire.equipageActuel : sert à savoir qui, nommément, sert sur quel
  // navire (ex. répartition des parts de butin entre pirates/marchands). Un
  // personnage n'est membre que d'un seul équipage à la fois (voir commands/equipage.js).
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', default: null },

  dernierTourSalaireReclame: { type: Number, default: 0 },
  // Comparé à EtatJeu.tourActuel : si dernierTourSalaireReclame < tourActuel,
  // le personnage peut réclamer son salaire marine pour ce tour.

  // Quota de recrutement dans les ports PNJ (voir gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR,
  // commands/navire.js#appliquerRecrutementPNJ) — TOUS ports confondus, remis à
  // zéro dès qu'un nouveau tour est détecté (tour !== EtatJeu.tourActuel).
  // Distinct du recrutement en colonie joueur, plafonné séparément par la
  // réserve de la Ferme de CETTE colonie (voir Colonie.reservePersonnel).
  recrutementPNJ: {
    tour: { type: Number, default: 0 },
    quantite: { type: Number, default: 0 }
  },

  // Statistiques de combat/compétence (0 à 10). Définies par un MJ via
  // /personnage mj stats-definir après validation de la fiche — restent à 0
  // tant que le MJ ne les a pas fixées.
  stats: {
    force: { type: Number, default: 0, min: 0, max: 10 },
    escrime: { type: Number, default: 0, min: 0, max: 10 },
    tir: { type: Number, default: 0, min: 0, max: 10 },
    vitesse: { type: Number, default: 0, min: 0, max: 10 },
    constitution: { type: Number, default: 0, min: 0, max: 10 }
  },

  // Type d'arme fixe (voir gameData.TYPES_ARMES), défini par un MJ via
  // /personnage mj arme-definir — reste à null tant que non fixé, ce qui
  // bloque la création d'un duel (commands/duel.js#creerDefi).
  armeType: { type: String, enum: ['epee', 'dague', 'hache', 'pistolet', 'mousquet', null], default: null },
  // Arme de secours portée en plus du Pistolet (uniquement — le Mousquet
  // reste encombrant, pas de secondaire pour lui) : une fois le coup tiré, le
  // duel reprend avec CETTE arme au lieu de la Crosse improvisée (voir
  // commands/duel.js#armeEffective). Non pertinente pour toute autre
  // armeType, mise à null par /personnage mj arme-definir dans ce cas pour ne
  // jamais laisser une valeur périmée si le type change ensuite.
  armeSecondaire: { type: String, enum: ['epee', 'dague', 'hache', null], default: null }
});

// Idempotence de la validation de fiche (voir reservationId ci-dessus). Partiel :
// les personnages d'avant le multi-personnage ont reservationId à null et ne
// doivent pas entrer en collision entre eux sur cette valeur.
personnageSchema.index(
  { reservationId: 1 },
  { unique: true, partialFilterExpression: { reservationId: { $type: 'objectId' } } }
);

// Un même joueur ne peut pas avoir deux personnages du même nom : c'est le nom
// qui l'identifie dans les menus de sélection.
personnageSchema.index({ userId: 1, nomPersonnage: 1 }, { unique: true });

module.exports = mongoose.model('Personnage', personnageSchema);