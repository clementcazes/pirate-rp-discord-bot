// utils/marche.js
// Logique pure des cours des marchés PNJ (voir models/MarchePNJ.js) :
// liste des ressources commerçables, génération d'un cours (prix de base ×
// événement × volatilité) et prix de rachat. Partagée entre /marche voir
// (joueur) et /marche mj (administration).
const gameData = require('../config/gameData');

// Bois/Pierre d'abord (peu volatils), puis les denrées coloniales — l'ordre
// est celui de l'affichage partout.
function listeRessources() {
  return [
    { cle: 'bois', label: 'Bois', emoji: '🪵' },
    { cle: 'pierre', label: 'Pierre', emoji: '🪨' },
    ...Object.entries(gameData.RESSOURCES_SECONDAIRES).map(([cle, def]) => ({ cle, label: def.label, emoji: def.emoji }))
  ];
}

function infoRessource(cle) {
  return listeRessources().find(r => r.cle === cle) || null;
}

// Cours d'une ressource : base × multiplicateur d'événement × (1 ± volatilité),
// arrondi, jamais sous 1 Or.
function genererPrixRessource(cle, evenement) {
  const c = gameData.COMMERCE;
  const mult = evenement === 'penurie' ? c.MULT_PENURIE : (evenement === 'surplus' ? c.MULT_SURPLUS : 1);
  const alea = 1 + c.VOLATILITE[cle] * (2 * Math.random() - 1);
  return Math.max(1, Math.round(c.PRIX_BASE[cle] * mult * alea));
}

// Régénère les cours d'un marché (toutes les ressources, ou seulement `cles`),
// en respectant ses événements actifs. Ne sauvegarde pas (l'appelant s'en charge).
function regenererPrix(marche, cles = null) {
  for (const r of listeRessources()) {
    if (cles && !cles.includes(r.cle)) continue;
    marche.prix.set(r.cle, genererPrixRessource(r.cle, marche.evenements.get(r.cle)));
  }
  marche.majAt = new Date();
}

// Prix auquel le marché RACHÈTE aux joueurs (le cours affiché est le prix de
// vente aux joueurs) — jamais sous 1 Or.
function prixRachat(cours) {
  return Math.max(1, Math.floor(cours * gameData.COMMERCE.MARGE_RACHAT));
}

module.exports = { listeRessources, infoRessource, genererPrixRessource, regenererPrix, prixRachat };
