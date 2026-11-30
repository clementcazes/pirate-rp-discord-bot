const EtatJeu = require('../models/EtatJeu');

// Règle du jeu : 5 jours IRL = 1 mois RP = 1 tour.
const DUREE_TOUR_JOURS = 5;
const MS_PAR_TOUR = DUREE_TOUR_JOURS * 24 * 60 * 60 * 1000;

// Récupère le document singleton, le crée s'il n'existe pas encore.
async function getEtatJeu() {
  let etat = await EtatJeu.findById('etat_global');
  if (!etat) {
    etat = await EtatJeu.create({ _id: 'etat_global' });
  }
  return etat;
}

// Vérifie combien de tours se sont écoulés depuis le dernier passage et
// met à jour tourActuel en conséquence (gère aussi le rattrapage si le bot
// a été éteint plus de 5 jours). Avance par pas fixes de MS_PAR_TOUR pour
// éviter toute dérive de date.
async function verifierEtAvancerTour() {
  const etat = await getEtatJeu();
  const tempsEcoule = Date.now() - etat.dernierPassageTour.getTime();
  const toursAjoutes = Math.floor(tempsEcoule / MS_PAR_TOUR);

  if (toursAjoutes > 0) {
    etat.tourActuel += toursAjoutes;
    etat.dernierPassageTour = new Date(etat.dernierPassageTour.getTime() + toursAjoutes * MS_PAR_TOUR);
    await etat.save();
  }

  return { etat, toursAjoutes };
}

// Temps restant (en ms) avant le prochain tour automatique.
function tempsAvantProchainTour(etat) {
  const prochainPassage = etat.dernierPassageTour.getTime() + MS_PAR_TOUR;
  return Math.max(0, prochainPassage - Date.now());
}

module.exports = {
  DUREE_TOUR_JOURS,
  getEtatJeu,
  verifierEtAvancerTour,
  tempsAvantProchainTour
};
