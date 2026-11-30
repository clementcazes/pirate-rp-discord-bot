// config/grades.js
// Deux hiérarchies de grades distinctes : "marine" (revenu passif réclamable)
// et "pirate" (parts de butin). Le palier est propre à chaque hiérarchie
// (pas de correspondance stricte palier-à-palier entre les deux).

// Recalibrés (÷20 environ par rapport aux valeurs d'origine) : le salaire est de
// l'argent de poche personnel, pas un moyen de financer des bâtiments de colonie
// ou des navires — un Amiral (grade max) touchait auparavant 1200 Or/tour, soit
// plus que le coût de n'importe quel bâtiment à n'importe quel niveau (moins de
// 2 tours d'épargne, même pour un Fort niveau 5 à 2500 Or). Ce sont les revenus
// coloniaux (Port/Ferme) ou le pillage qui doivent financer ces investissements,
// pas le salaire personnel d'un officier.
const GRADES_MARINE = [
  { palier: 1, label: 'Matelot',        salaire: 0 },
  { palier: 2, label: 'Second Maître',  salaire: 5 },
  { palier: 3, label: 'Enseigne',       salaire: 10 },
  { palier: 4, label: 'Lieutenant',     salaire: 18 },
  { palier: 5, label: 'Capitaine',      salaire: 28 },
  { palier: 6, label: 'Commodore',      salaire: 40 },
  { palier: 7, label: 'Amiral',         salaire: 60 }
];
// Table indicative — à ajuster librement, les paliers/valeurs ne sont pas gravés dans le marbre.

const GRADES_PIRATE = [
  { palier: 1, label: 'Mousse',           parts: 0.5 },
  { palier: 2, label: 'Matelot',          parts: 1 },
  { palier: 3, label: 'Quartier-Maître',  parts: 2 },
  { palier: 4, label: 'Second',           parts: 5 },
  { palier: 5, label: 'Capitaine',        parts: 10 }
];

// Quelle hiérarchie utiliser selon la faction du personnage.
// null = pas de système de grade pour cette faction.
const FACTION_VERS_HIERARCHIE = {
  'Empire Britannique': 'marine',
  'Empire Espagnol': 'marine',
  'Empire Portugais': 'marine',
  'Pirate': 'pirate',
  'Marchand': 'pirate', // mêmes grades et même fonctionnement (système de parts) que les Pirates
  'Autre': null
};

// Retourne le tableau de grades pour une faction, ou null si la faction n'a pas de grade
function getHierarchie(faction) {
  const type = FACTION_VERS_HIERARCHIE[faction];
  if (type === undefined || type === null) return null;
  return type === 'pirate' ? GRADES_PIRATE : GRADES_MARINE;
}

// Retourne les infos complètes du grade d'un personnage (label + effet) selon sa faction et son palier
function getGradeInfo(faction, palier) {
  const hierarchie = getHierarchie(faction);
  if (!hierarchie) return null;
  return hierarchie.find(g => g.palier === palier) || hierarchie[0];
}

// Noms historiques affichés selon l'empire — mêmes 7 paliers, mêmes salaires
// que GRADES_MARINE (voir FACTION_VERS_HIERARCHIE), uniquement le libellé
// change à l'affichage. Purement cosmétique : aucune mécanique de jeu ne lit
// ces noms, seulement getLabelAffiche() ci-dessous.
const NOMS_MARINE_PAR_FACTION = {
  'Empire Britannique': [
    'Matelot', 'Master\'s Mate', 'Midshipman', 'Lieutenant',
    'Post-Captain', 'Commodore', 'Admiral'
  ],
  'Empire Espagnol': [
    'Marinero', 'Contramaestre', 'Alférez de Navío', 'Teniente de Navío',
    'Capitán de Navío', 'Jefe de Escuadra', 'Capitán General'
  ],
  'Empire Portugais': [
    'Marinheiro', 'Contramestre', 'Alferes', 'Tenente',
    'Capitão-de-Mar-e-Guerra', 'Chefe-de-Esquadra', 'Almirante-General'
  ]
};

// Libellé à AFFICHER pour une faction/palier donnés : nom historique pour les
// empires marine (NOMS_MARINE_PAR_FACTION), comportement inchangé (getGradeInfo)
// pour Pirate/Marchand/Autre.
function getLabelAffiche(faction, palier) {
  const nomsEmpire = NOMS_MARINE_PAR_FACTION[faction];
  if (nomsEmpire) {
    return nomsEmpire[palier - 1] || nomsEmpire[0];
  }
  const gradeInfo = getGradeInfo(faction, palier);
  return gradeInfo ? gradeInfo.label : 'Inconnu';
}

// Palier du grade "Capitaine" dans la hiérarchie d'une faction, ou null si la
// faction n'a pas de hiérarchie (ex: "Autre") ou pas de grade "Capitaine". Note :
// "Capitaine" n'est pas forcément le sommet de la hiérarchie (chez les marines,
// Commodore/Amiral sont au-dessus) — sert à promouvoir un personnage qui prend
// le commandement d'un navire, sans jamais le rétrograder s'il est déjà plus
// haut gradé (voir commands/navire.js#handleEperonSelect et #handleMJTransferer).
function getPalierCapitaine(faction) {
  const hierarchie = getHierarchie(faction);
  if (!hierarchie) return null;
  const grade = hierarchie.find(g => g.label === 'Capitaine');
  return grade ? grade.palier : null;
}

// Promeut un Personnage déjà chargé au palier "Capitaine" s'il commande un
// navire et n'a pas déjà atteint (ou dépassé) ce palier. Ne sauvegarde PAS
// elle-même (l'appelant a souvent d'autres champs à sauvegarder dans le même
// appel) ; renvoie true si une promotion a eu lieu. Appelée à la fois à la
// prise de commandement (construction/don MJ d'un navire) et paresseusement
// (comme utils/navires.js#verifierEtTerminer*) pour rattraper les capitaines
// existants dont le grade n'avait pas encore été mis à jour.
function appliquerPromotionCapitaine(personnage) {
  const palierCapitaine = getPalierCapitaine(personnage.affiliation);
  if (palierCapitaine !== null && personnage.grade.palier < palierCapitaine) {
    personnage.grade.palier = palierCapitaine;
    return true;
  }
  return false;
}

module.exports = {
  GRADES_MARINE,
  GRADES_PIRATE,
  FACTION_VERS_HIERARCHIE,
  getHierarchie,
  getGradeInfo,
  getLabelAffiche,
  getPalierCapitaine,
  appliquerPromotionCapitaine
};