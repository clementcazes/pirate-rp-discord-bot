// utils/colonies.js
// Logique de production des colonies, rattrapée automatiquement à chaque
// consultation (même principe que le salaire : pas besoin que le bot tourne
// en continu, tout se recalcule au moment où on en a besoin).

const gameData = require('../config/gameData');
const { resoudrePersonnage, crediterOr } = require('./personnages');

// Capacité de stockage effective de Bois/Pierre d'une colonie, selon son niveau d'Entrepôt.
function getCapaciteStockage(colonie) {
  const nivEntrepot = colonie.batiments.entrepot.niveau;
  return nivEntrepot > 0
    ? gameData.BATIMENTS.entrepot.capaciteParNiveau[nivEntrepot - 1]
    : gameData.CAPACITE_STOCKAGE_BASE;
}

/**
 * Rattrape la production d'une colonie jusqu'au tour actuel, tour par tour :
 * - termine les constructions arrivées à échéance
 * - applique la production (Bois/Pierre en stock colonie, Or au portefeuille
 *   du gouverneur) avec le multiplicateur d'état de la colonie
 *
 * Modifie et sauvegarde la colonie. Retourne un résumé du rattrapage.
 */
async function rattraperProduction(colonie, tourActuel) {
  const resume = { tours: 0, bois: 0, pierre: 0, or: 0, personnel: 0, constructionsTerminees: [] };

  if (colonie.dernierTourProduction >= tourActuel) return resume;

  // Cas d'une colonie fraîchement créée : on cale son point de départ
  // sur le tour courant sans production rétroactive.
  if (colonie.dernierTourProduction === 0) {
    colonie.dernierTourProduction = tourActuel;
    await colonie.save();
    return resume;
  }

  const multiplicateur = gameData.ETATS_COLONIE[colonie.etat].multiplicateur;

  for (let t = colonie.dernierTourProduction + 1; t <= tourActuel; t++) {
    // 1. Terminer les constructions dont l'échéance est atteinte à ce tour
    for (const cle of Object.keys(gameData.BATIMENTS)) {
      const bat = colonie.batiments[cle];
      if (bat.enConstruction && bat.tourFinConstruction !== null && t >= bat.tourFinConstruction) {
        bat.niveau += 1;
        bat.enConstruction = false;
        bat.tourFinConstruction = null;
        resume.constructionsTerminees.push(
          `${gameData.BATIMENTS[cle].label} → ${gameData.BATIMENTS[cle].niveaux[bat.niveau - 1]} (niv. ${bat.niveau})`
        );
      }
    }

    // 2. Production de ce tour (après complétion des constructions du tour)
    const nivScierie = colonie.batiments.scierie.niveau;
    const nivCarriere = colonie.batiments.carriere.niveau;
    const nivPort = colonie.batiments.port.niveau;
    const nivFerme = colonie.batiments.ferme.niveau;

    // Plafonnement à la capacité de l'Entrepôt tour par tour : le surplus au-delà
    // du plafond est perdu immédiatement, pas accumulé puis tronqué en une fois.
    const capacite = getCapaciteStockage(colonie);

    if (nivScierie > 0) {
      const avant = colonie.bois;
      colonie.bois = Math.min(capacite, colonie.bois + Math.floor(gameData.BATIMENTS.scierie.boisParTour[nivScierie - 1] * multiplicateur));
      resume.bois += colonie.bois - avant;
    }
    if (nivCarriere > 0) {
      const avant = colonie.pierre;
      colonie.pierre = Math.min(capacite, colonie.pierre + Math.floor(gameData.BATIMENTS.carriere.pierreParTour[nivCarriere - 1] * multiplicateur));
      resume.pierre += colonie.pierre - avant;
    }
    if (nivPort > 0) resume.or += Math.floor(gameData.BATIMENTS.port.orParTour[nivPort - 1] * multiplicateur);
    if (nivFerme > 0) {
      resume.or += Math.floor(gameData.BATIMENTS.ferme.orParTour[nivFerme - 1] * multiplicateur);
      // Réserve de recrues : non plafonnée par l'Entrepôt (ce n'est pas une
      // ressource physique) — voir models/Colonie.js#reservePersonnel.
      const recrues = Math.floor(gameData.BATIMENTS.ferme.reconstitutionParTour[nivFerme - 1] * multiplicateur);
      colonie.reservePersonnel += recrues;
      resume.personnel += recrues;
    }
  }

  resume.tours = tourActuel - colonie.dernierTourProduction;

  colonie.dernierTourProduction = tourActuel;
  await colonie.save();

  // L'Or produit va directement au portefeuille du gouverneur.
  if (resume.or > 0) {
    // Le personnage QUI gouverne, pas « un personnage de ce joueur » : si le
    // gouverneur mène aussi un pirate, l'Or du Port doit tomber dans la bourse
    // du gouverneur, pas dans celle de l'autre (voir utils/personnages.js).
    const gouverneur = await resoudrePersonnage(colonie.gouverneurPersonnageId, colonie.gouverneurId);
    if (gouverneur) {
      // Crédit ATOMIQUE ($inc) et non `or += ...; save()` : cette production
      // tombe sur le timer horaire de verifierEtAvancerTour, donc potentiellement
      // pile pendant qu'un joueur achète au marché. En $set, un des deux
      // mouvements était perdu (voir utils/personnages.js#appliquerDeltaOr).
      await crediterOr(gouverneur, resume.or);
    }
    // Si le gouverneur n'a plus de personnage validé, l'Or de ces tours est perdu —
    // cas limite à arbitrer en RP (changement de gouverneur à faire par le MJ).
  }

  return resume;
}

module.exports = { rattraperProduction, getCapaciteStockage };