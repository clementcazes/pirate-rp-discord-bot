// models/Colonie.js
const mongoose = require('mongoose');

// Sous-schéma pour un bâtiment de la colonie.
const batimentSchema = new mongoose.Schema({
  niveau: { type: Number, default: 0, min: 0, max: 5 }, // 0 = pas construit
  // Si une construction/amélioration est en cours :
  enConstruction: { type: Boolean, default: false },
  tourFinConstruction: { type: Number, default: null } // tour auquel le niveau supérieur devient actif
}, { _id: false });

const colonieSchema = new mongoose.Schema({
  nom: { type: String, required: true, unique: true },
  faction: { type: String, required: true },
  // userId Discord du gouverneur, ou null si le poste est vacant (voir
  // commands/colonie.js#handleGouverneurMJVacantButton) — un gouverneur qui
  // perd son personnage (ex. /personnage mj supprimer) vacate aussi ce champ.
  gouverneurId: { type: String, default: null },

  // Lequel des personnages de ce joueur gouverne (voir utils/personnages.js) :
  // c'est SON portefeuille que crédite la production d'Or du Port et de la Ferme.
  // null si le poste est vacant ou pour les colonies d'avant le multi-personnage.
  gouverneurPersonnageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Personnage', default: null },

  // État de la colonie -> multiplicateur de production (voir gameData.ETATS_COLONIE
  // et utils/colonies.js#rattraperProduction). Changé manuellement par un MJ via
  // le bouton "État" de /colonie (commands/colonie.js#handleEtatButton/handleEtatSelect) —
  // rien ne le fait changer automatiquement (ex: un siège en cours ne bascule pas
  // seul la colonie sur "assiegee").
  etat: { type: String, default: 'stable', enum: ['prospere', 'stable', 'menacee', 'assiegee'] },

  // Ressources physiques stockées sur place. L'Or n'est JAMAIS stocké en colonie :
  // la production d'Or (Port, Ferme) est créditée directement au portefeuille
  // personnel du gouverneur (Personnage.or).
  // Plafonnées à la capacité de l'Entrepôt (voir getCapaciteStockage dans utils/colonies.js).
  bois: { type: Number, default: 0, min: 0 },
  pierre: { type: Number, default: 0, min: 0 },

  // Ressources secondaires (café, tabac, etc. — voir gameData.RESSOURCES_SECONDAIRES).
  // Pas de production automatique : alimentées manuellement par le MJ.
  // Plafonnées à la même capacité que Bois/Pierre (voir getCapaciteStockage).
  ressources: { type: Map, of: Number, default: () => new Map() },

  // Noms d'affichage des ressources PERSONNALISÉES — celles que le MJ invente au
  // moment de les distribuer (voir commands/colonie.js#handleRessourcesMJ*),
  // par opposition aux denrées prévues dans gameData.RESSOURCES_SECONDAIRES.
  // Clé = même slug que dans `ressources` ; valeur = libellé tel que tapé par le
  // MJ (« Perles noires », « Bois d'ébène »…). Séparé de `ressources` parce
  // qu'une Map Mongoose n'a qu'un seul type de valeur : ici des nombres, là des
  // chaînes. Une entrée sans libellé retombe simplement sur son slug.
  ressourcesLabels: { type: Map, of: String, default: () => new Map() },

  // Bâtiments géographiquement impossibles sur cette île (fixés par le MJ à la création,
  // ex: pas de scierie sur une île sans forêt).
  batimentsInterdits: { type: [String], default: [] },

  batiments: {
    fort: { type: batimentSchema, default: () => ({}) },
    port: { type: batimentSchema, default: () => ({}) },
    chantierNaval: { type: batimentSchema, default: () => ({}) },
    scierie: { type: batimentSchema, default: () => ({}) },
    carriere: { type: batimentSchema, default: () => ({}) },
    ferme: { type: batimentSchema, default: () => ({}) },
    entrepot: { type: batimentSchema, default: () => ({}) }
  },

  // Dernier tour pour lequel la production a été appliquée (rattrapage automatique).
  dernierTourProduction: { type: Number, default: 0 },

  // Réserve de recrues générée par la Ferme (gameData.BATIMENTS.ferme.reconstitutionParTour),
  // accumulée tour par tour comme le Bois/la Pierre (voir utils/colonies.js#rattraperProduction).
  // PLAFONNE (ne rend rien gratuit) le nombre de recrues qu'un navire rattaché à
  // cette colonie peut embarquer par tour, marine comme pirate/marchand — le
  // coût en Pistoles du recrutement marine reste inchangé (voir
  // commands/navire.js#handleRecruterModalSubmit). Non plafonnée par l'Entrepôt
  // (comme Personnage.or) : ce n'est pas une ressource physique.
  reservePersonnel: { type: Number, default: 0, min: 0 },

  creeAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Colonie', colonieSchema);