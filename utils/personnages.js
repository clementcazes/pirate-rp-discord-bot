// utils/personnages.js
// Point de passage unique entre une identité de COMPTE Discord (userId) et une
// identité de JEU (Personnage._id), depuis qu'un joueur peut mener plusieurs
// personnages (gameData.MAX_PERSONNAGES_PAR_JOUEUR).
//
// La distinction à garder en tête partout ailleurs dans le code :
//
//   userId          -> qui a le DROIT d'agir (permissions, boutons, pilotage)
//   personnage._id  -> qui POSSÈDE et qui ENCAISSE (or, grade, butin, équipage)
//
// Avant le multi-personnage les deux se confondaient, et `Personnage.findOne({
// userId })` répondait indifféremment aux deux questions. Ce n'est plus vrai :
// - « le personnage qui agit maintenant »        -> getPersonnageActif(userId)
// - « le personnage qui possède ce navire »      -> getPersonnageProprietaire(navire)
// Utiliser findOne({ userId }) à la place rendrait le résultat dépendant de
// l'ordre d'insertion en base, donc arbitraire dès le 2e personnage.
const mongoose = require('mongoose');
const Personnage = require('../models/Personnage');

const MAX_PERSONNAGES_PAR_JOUEUR = 2;

// Personnage actuellement incarné par un joueur, ou null s'il n'en a aucun.
//
// Tolère deux états incohérents hérités ou concurrents plutôt que de renvoyer
// null à tort — un joueur qui a bien un personnage ne doit jamais se voir
// répondre « tu n'as pas de personnage » :
//  - aucun actif (personnages créés avant l'ajout du champ) -> on en promeut un
//  - plusieurs actifs (deux /personnage incarner concurrents) -> on en garde un
async function getPersonnageActif(userId) {
  const personnages = await Personnage.find({ userId }).sort({ validatedAt: 1 });
  if (personnages.length === 0) return null;
  if (personnages.length === 1) return personnages[0];

  const actifs = personnages.filter(p => p.actif);
  if (actifs.length === 1) return actifs[0];

  const choisi = actifs[0] || personnages[0];
  await setPersonnageActif(userId, choisi._id);
  return choisi;
}

// Tous les personnages d'un joueur, du plus ancien au plus récent (ordre stable
// pour les menus de sélection).
function getPersonnages(userId) {
  return Personnage.find({ userId }).sort({ validatedAt: 1 });
}

// Bascule le personnage incarné. Écrit les deux faces de l'invariant « exactement
// un actif par userId » : d'abord tout désactiver, puis activer la cible — dans
// cet ordre, un plantage entre les deux laisse zéro actif (rattrapé par
// getPersonnageActif) plutôt que deux, qui serait ambigu.
async function setPersonnageActif(userId, personnageId) {
  await Personnage.updateMany({ userId }, { $set: { actif: false } });
  const personnage = await Personnage.findOneAndUpdate(
    { _id: personnageId, userId },
    { $set: { actif: true } },
    { new: true }
  );
  return personnage;
}

// Personnage propriétaire d'un navire / gouverneur d'une colonie, etc.
//
// `champPersonnage` porte la vraie réponse ; `champUser` n'est qu'un repli pour
// les documents créés avant le multi-personnage, où l'appartenance n'était
// connue que par userId.
//
// Deux garde-fous sur ce repli, sans lesquels il désigne un personnage à tort :
//
//  - il ne s'applique QUE si champPersonnage est absent. Un champPersonnage
//    renseigné mais introuvable signifie « la fiche a été supprimée » (voir
//    /personnage mj supprimer) : la bonne réponse est null, pas le frère. Sans
//    ça, supprimer un personnage ferait hériter sa flotte et sa bourse à l'autre
//    personnage du même joueur, sans que personne l'ait décidé.
//  - il ne s'applique QUE si le joueur n'a qu'un seul personnage. Au-delà,
//    « le personnage de ce compte » n'a plus de sens et deviner serait pire que
//    d'admettre qu'on ne sait pas.
async function resoudrePersonnage(champPersonnage, champUser) {
  if (champPersonnage) {
    return Personnage.findById(champPersonnage);
  }
  if (!champUser) return null;
  const personnages = await Personnage.find({ userId: champUser }).sort({ validatedAt: 1 });
  return personnages.length === 1 ? personnages[0] : null;
}

// Sucre pour le cas de loin le plus fréquent : un navire (models/Navire.js).
// Un navire PNJ n'appartient à aucun personnage — son capitaineId est l'ID du MJ
// créateur, pas celui d'un joueur qui en profiterait.
function getPersonnageProprietaire(navire) {
  if (!navire || navire.estPNJ || navire.estFort) return Promise.resolve(null);
  return resoudrePersonnage(navire.capitainePersonnageId, navire.capitaineId);
}

// Fige l'appartenance des navires/colonies encore anonymes d'UN joueur sur son
// personnage le plus ancien.
//
// À appeler juste avant de créer un second personnage (voir ticket.js) : tant que
// le joueur n'en a qu'un, `capitainePersonnageId: null` est levable sans risque
// par le repli de filtreNaviresDe. Dès qu'il en a deux, ce repli attribuerait le
// même navire aux DEUX personnages — d'où ce gel préalable, qui garantit qu'il ne
// reste jamais de document anonyme appartenant à un joueur multi-personnage.
async function figerAppartenances(userId) {
  const Navire = require('../models/Navire');
  const Colonie = require('../models/Colonie');

  const ancien = await Personnage.findOne({ userId }).sort({ validatedAt: 1 });
  if (!ancien) return;

  await Navire.updateMany(
    { capitaineId: userId, capitainePersonnageId: null, estPNJ: { $ne: true }, estFort: { $ne: true } },
    { $set: { capitainePersonnageId: ancien._id } }
  );
  await Colonie.updateMany(
    { gouverneurId: userId, gouverneurPersonnageId: null },
    { $set: { gouverneurPersonnageId: ancien._id } }
  );
}

// Filtre Mongo « les navires commandés par CE personnage », à combiner avec
// d'autres critères. Le second terme du $or rattrape les navires encore anonymes
// (base non migrée, création pendant une panne) : sans lui, un joueur verrait sa
// flotte disparaître de sa fiche. Il reste sûr même en multi-personnage grâce à
// figerAppartenances, qui garantit qu'aucun document anonyme ne subsiste chez un
// joueur qui a plus d'un personnage.
function filtreNaviresDe(personnage) {
  return {
    $or: [
      { capitainePersonnageId: personnage._id },
      { capitainePersonnageId: null, capitaineId: personnage.userId }
    ]
  };
}

// Libellé court pour distinguer deux personnages d'un même joueur dans un menu.
function labelPersonnage(personnage) {
  return `${personnage.nomPersonnage} — ${personnage.affiliation}`;
}

// --- Mouvements d'or ATOMIQUES ----------------------------------------------
//
// Pourquoi ne PAS écrire `personnage.or += x; await personnage.save()` :
// mongoose enregistre la valeur LUE puis recalculée, donc en `$set`. Deux
// opérations concurrentes sur la même bourse s'écrasent alors mutuellement
// (« lost update ») — la dernière sauvegarde gagne et le mouvement de l'autre
// disparaît purement et simplement. Ce n'est pas théorique : les revenus
// coloniaux tombent sur un timer horaire (voir utils/colonies.js, appelé par
// verifierEtAvancerTour), donc pendant qu'un joueur achète au marché.
//
// `$inc` corrige ça : Mongo applique un DELTA côté serveur, sans jamais relire.
// Les deux mouvements se cumulent, quel que soit leur entrelacement.
//
// Les deux helpers resynchronisent la valeur en mémoire SANS la marquer modifiée
// (unmarkModified) : un `save()` ultérieur du même document — fréquent, les
// appelants écrivent souvent d'autres champs dans la foulée — ne doit surtout pas
// réécrire `or` en $set et réintroduire le bug qu'on vient de corriger.
async function appliquerDeltaOr(personnage, delta, filtreSupplementaire = {}) {
  const misAJour = await Personnage.findOneAndUpdate(
    { _id: personnage._id, ...filtreSupplementaire },
    { $inc: { or: delta } },
    { new: true }
  );
  if (!misAJour) return null;

  personnage.or = misAJour.or;
  personnage.unmarkModified('or');
  return misAJour;
}

// Crédit : toujours possible, rien à vérifier.
function crediterOr(personnage, montant) {
  return appliquerDeltaOr(personnage, Math.abs(montant));
}

// Débit : le solde suffisant est vérifié PAR MONGO, dans la même opération que
// le retrait (`or: { $gte: montant }`). Un simple `if (personnage.or < montant)`
// côté Node ne suffit pas — entre la lecture et l'écriture, un autre achat peut
// passer et faire tomber la bourse dans le négatif. Renvoie false si le solde
// était insuffisant : AUCUN or n'a alors été retiré.
async function debiterOr(personnage, montant) {
  const abs = Math.abs(montant);
  const misAJour = await appliquerDeltaOr(personnage, -abs, { or: { $gte: abs } });
  return misAJour !== null;
}

// --- Migration au démarrage -------------------------------------------------
//
// Retirer `unique: true` du schéma ne supprime PAS l'index déjà créé côté Mongo :
// sans ce drop explicite, la création d'un 2e personnage échoue en E11000 sur une
// base existante, et le bug ne se voit qu'en production (une base de test neuve
// n'a jamais eu l'index). Idempotent : ne fait rien si l'index a déjà été retiré.
async function migrerIndexMultiPersonnage() {
  const collection = mongoose.connection.collection('personnages');

  let indexes;
  try {
    indexes = await collection.indexes();
  } catch (err) {
    if (err.codeName === 'NamespaceNotFound') return; // base neuve, rien à migrer
    throw err;
  }

  const ancien = indexes.find(i => i.unique && i.key && i.key.userId === 1 && Object.keys(i.key).length === 1);
  if (ancien) {
    await collection.dropIndex(ancien.name);
    console.log(`[migration] index unique ${ancien.name} retiré : multi-personnage activé`);
  }

  // Les personnages d'avant la migration n'ont pas de champ `actif`. Sans ça, un
  // joueur qui en a un seul reste servi par getPersonnageActif, mais dès qu'il
  // crée son 2e personnage aucun des deux ne serait marqué actif.
  const res = await Personnage.updateMany({ actif: { $exists: false } }, { $set: { actif: true } });
  if (res.modifiedCount > 0) {
    console.log(`[migration] ${res.modifiedCount} personnage(s) marqué(s) actifs`);
  }

  await backfillProprietaires();
}

// Renseigne les identités de jeu sur les documents créés avant le multi-personnage.
//
// À FAIRE MAINTENANT, pas plus tard : tant que chaque joueur n'a qu'un seul
// personnage, l'appartenance se déduit sans ambiguïté de son userId. Dès qu'un
// joueur en crée un deuxième, l'information « lequel des deux commandait ce
// navire ? » est définitivement perdue et le repli par ancienneté ne serait plus
// qu'une supposition. Idempotent : ne touche que les documents encore à null.
async function backfillProprietaires() {
  const Navire = require('../models/Navire');
  const Colonie = require('../models/Colonie');

  // Un seul personnage par joueur ici, mais on trie tout de même par ancienneté
  // pour rester déterministe si la migration tourne après coup sur une base où
  // des seconds personnages existent déjà.
  const parUser = new Map();
  for (const p of await Personnage.find().sort({ validatedAt: 1 })) {
    if (!parUser.has(p.userId)) parUser.set(p.userId, p._id);
  }
  if (parUser.size === 0) return;

  // Les PNJ et les Forts sont exclus : leur capitaineId est un MJ ou un
  // gouverneur agissant ès qualités, aucun personnage ne les « possède ».
  const navires = await Navire.find({
    capitainePersonnageId: null,
    estPNJ: { $ne: true },
    estFort: { $ne: true }
  });
  let nbNavires = 0;
  for (const navire of navires) {
    const personnageId = parUser.get(navire.capitaineId);
    if (!personnageId) continue; // capitaine sans personnage (fiche supprimée)
    navire.capitainePersonnageId = personnageId;
    await navire.save();
    nbNavires++;
  }

  const colonies = await Colonie.find({ gouverneurPersonnageId: null, gouverneurId: { $ne: null } });
  let nbColonies = 0;
  for (const colonie of colonies) {
    const personnageId = parUser.get(colonie.gouverneurId);
    if (!personnageId) continue; // poste de fait vacant
    colonie.gouverneurPersonnageId = personnageId;
    await colonie.save();
    nbColonies++;
  }

  if (nbNavires || nbColonies) {
    console.log(`[migration] propriétaires renseignés : ${nbNavires} navire(s), ${nbColonies} colonie(s)`);
  }
}

module.exports = {
  MAX_PERSONNAGES_PAR_JOUEUR,
  getPersonnageActif,
  getPersonnages,
  setPersonnageActif,
  resoudrePersonnage,
  getPersonnageProprietaire,
  figerAppartenances,
  filtreNaviresDe,
  labelPersonnage,
  appliquerDeltaOr,
  crediterOr,
  debiterOr,
  migrerIndexMultiPersonnage
};
