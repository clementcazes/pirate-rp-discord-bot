// models/DemandeEquipage.js
// Invitation (capitaine -> joueur) ou demande (joueur -> capitaine) en attente
// pour rejoindre l'équipage nommé d'un navire — voir commands/equipage.js.
// Même principe attente/validation que models/Duel.js, mais à sens variable :
// selon "sens", c'est le candidat ou le capitaine qui doit accepter/refuser.
const mongoose = require('mongoose');

const demandeEquipageSchema = new mongoose.Schema({
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
  capitaineId: { type: String, required: true },
  candidatUserId: { type: String, required: true },

  // Personnage précis qui s'engage, figé à la création de la demande. Sans lui,
  // le personnage était résolu au moment de l'acceptation : un joueur qui bascule
  // entre-temps via /personnage incarner aurait vu son AUTRE personnage embarquer
  // à sa place. candidatUserId reste la clé des permissions (qui peut valider).
  // null sur les demandes créées avant le multi-personnage.
  candidatPersonnageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Personnage', default: null },
  sens: { type: String, enum: ['demande', 'invitation'], required: true },
  statut: { type: String, enum: ['attente', 'termine'], default: 'attente' },

  creeAt: { type: Date, default: Date.now },

  // Filet de sécurité DB : purge automatique (TTL Mongo) d'une demande jamais
  // acceptée/refusée et oubliée de tous — cette demande n'a pas de phase
  // "active" longue comme un duel, elle passe directement de "attente" à sa
  // suppression (voir commands/equipage.js), ce champ ne sert donc qu'aux
  // demandes ignorées indéfiniment.
  expireAt: { type: Date, default: null }
});

demandeEquipageSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('DemandeEquipage', demandeEquipageSchema);
