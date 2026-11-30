// models/EchangeNaval.js
// Proposition d'échange de ressources impliquant un navire ("navireId") et soit
// une colonie ("colonieId"), soit un autre navire ("navireCibleId") — exactement
// l'un des deux. Chaque mouvement du panier est relatif à navireId : "donne" =
// navireId donne à l'autre partie, "recoit" = navireId reçoit de l'autre partie.
//
// Le proposant construit d'abord un PANIER de mouvements (un ou plusieurs,
// mêlant don et demande) avant d'envoyer la proposition — comme le pillage
// d'abordage (voir commands/bataillenavale.js#panierPillage) : l'impact NET du
// panier entier n'est vérifié/appliqué QU'À L'ACCEPTATION, jamais mouvement par
// mouvement. Sans ça, échanger « je te donne 50 Bois, tu me donnes 20 Rhum » en
// DEUX propositions séquentielles risquait de faire déborder la cale entre les
// deux (ou imposait l'ordre : donner d'abord pour faire de la place avant de
// pouvoir recevoir).
const mongoose = require('mongoose');

const mouvementEchangeSchema = new mongoose.Schema({
  sens: { type: String, enum: ['donne', 'recoit'], required: true },
  ressource: { type: String, required: true }, // 'bois' | 'pierre' | clé de gameData.RESSOURCES_SECONDAIRES
  quantite: { type: Number, required: true, min: 1 }
}, { _id: false });

const echangeNavalSchema = new mongoose.Schema({
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', required: true },
  colonieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', default: null },
  navireCibleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', default: null },

  proposeParId: { type: String, required: true }, // userId Discord de celui qui a lancé le brouillon

  // Restreint le panier aux mouvements "recoit" (navireId reçoit) — posé quand
  // la proposition est lancée depuis /colonie (bouton 📤 Donner à un navire) :
  // le gouverneur ne peut que donner, pas se servir tout seul dans le même geste
  // (voir commands/echangenaval.js#demarrerDepuisColonie).
  donSeulement: { type: Boolean, default: false },

  panier: { type: [mouvementEchangeSchema], default: [] },

  // 'brouillon' : le proposant construit encore son panier (message éphémère,
  // lui seul le voit) — 'attente' : la proposition a été envoyée publiquement,
  // en attente de la réponse de l'autre partie. Pas de statut "termine" gardé :
  // un échange accepté/refusé est directement supprimé.
  statut: { type: String, enum: ['brouillon', 'attente'], default: 'brouillon' },

  creeAt: { type: Date, default: Date.now },
  // Renseigné au moment de l'envoi (passage à 'attente') — sert de référence
  // pour la fenêtre de réponse de l'autre partie, distincte de creeAt qui peut
  // dater d'une construction de panier plus longue.
  envoyeAt: { type: Date, default: null },

  // Filet de sécurité DB : purge automatique (TTL Mongo) d'un brouillon oublié
  // ou d'une proposition jamais acceptée/refusée. Recalculé à chaque mouvement
  // ajouté au panier ET au moment de l'envoi (voir commands/echangenaval.js) —
  // sans ça, un brouillon en cours de construction depuis 9 minutes pouvait se
  // faire purger sous le nez du proposant.
  expireAt: { type: Date, default: null }
});

echangeNavalSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('EchangeNaval', echangeNavalSchema);
