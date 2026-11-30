// models/MarchePNJ.js
// Marché d'une grande colonie PNJ (Tortuga, La Havane...) — la colonie
// elle-même n'existe PAS dans la base des colonies jouables (toute-puissante,
// stock illimité, gérée en RP) : seul son marché est modélisé, sous forme d'un
// cours par ressource. Les cours sont régénérés par les MJ (bouton "Refresh
// général" de /marche) autour des prix de base de gameData.COMMERCE, modulés par les événements
// (pénurie/surplus) actifs. Les joueurs consultent et commercent via /marche.
const mongoose = require('mongoose');
const gameData = require('../config/gameData');

const marchePNJSchema = new mongoose.Schema({
  nom: { type: String, required: true, unique: true },

  // Faction propriétaire du port (voir gameData.FACTIONS) — conditionne QUI
  // peut y recruter de l'équipage (voir commands/navire.js#appliquerRecrutementPNJ) :
  // seuls les capitaines de la MÊME affiliation y sont admis. N'affecte PAS
  // l'achat/vente au marché, resté ouvert à tous (le "port franc" garde son
  // commerce libre, seul le recrutement local est réservé). Fixée par un MJ à
  // la création (/marche mj creer) ou modifiable ensuite (/marche mj faction).
  faction: { type: String, required: true, enum: gameData.FACTIONS },

  // Cours actuel par ressource (clé : 'bois', 'pierre' ou une clé de
  // gameData.RESSOURCES_SECONDAIRES) — prix d'ACHAT joueur ; la revente se
  // fait à cours × gameData.COMMERCE.MARGE_RACHAT.
  prix: { type: Map, of: Number, default: () => new Map() },

  // Événements MJ actifs par ressource : 'penurie' | 'surplus' (absence
  // d'entrée = cours normal). Persistants : ils continuent de s'appliquer à
  // chaque refresh tant qu'un MJ ne les lève pas (/marche mj evenement normal).
  evenements: { type: Map, of: String, default: () => new Map() },

  majAt: { type: Date, default: Date.now }, // dernier refresh des cours
  creeAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('MarchePNJ', marchePNJSchema);
