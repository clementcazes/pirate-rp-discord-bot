const mongoose = require('mongoose');

const reservationSchema = new mongoose.Schema({
  userId: { type: String, required: true },
  username: { type: String, required: true },
  nomPersonnage: { type: String, required: true },
  age: { type: String, required: true },
  affiliation: { type: String, required: true },
  metier: { type: String, required: true },
  faceclaim: { type: String, required: true },
  image: { type: String, required: true },
  statut: { type: String, default: 'en_attente' }, // en_attente, validé, refusé
  // Thread du forum créé pour cette réservation (voir commands/reservation.js) —
  // conservé pour pouvoir répercuter une modification (bouton "✏️ Modifier") sur
  // le titre et l'embed du post déjà publié.
  threadId: { type: String },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Reservation', reservationSchema);