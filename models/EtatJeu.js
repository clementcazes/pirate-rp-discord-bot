const mongoose = require('mongoose');

// Document unique (singleton) identifié par _id fixe 'etat_global'.
const etatJeuSchema = new mongoose.Schema({
  _id: { type: String, default: 'etat_global' },
  tourActuel: { type: Number, default: 1 },
  dernierPassageTour: { type: Date, default: Date.now }
});

module.exports = mongoose.model('EtatJeu', etatJeuSchema);
