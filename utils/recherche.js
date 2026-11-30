// utils/recherche.js
// Recherche d'une entité par son nom, tolérante à la casse, aux accents et aux
// espaces superflus. Auparavant chaque `findOne({ nom })` exigeait une frappe au
// caractère près : « /navire voir nom:la perle » ne trouvait pas « La Perle », et
// « Ile-a-Vache » ne trouvait pas « Île-à-Vache ».
//
// Deux étapes :
//   1. normaliserNom() nettoie la saisie SANS la dénaturer (espaces multiples,
//      apostrophes typographiques « ’ » que Discord et les téléphones insèrent à
//      la place de l'apostrophe droite). C'est cette forme qui est ENREGISTRÉE.
//   2. cleComparaison() va plus loin — minuscules, accents retirés — pour
//      COMPARER deux noms. Jamais stockée : uniquement une clé de rapprochement.
//
// Pourquoi pas la collation MongoDB (locale fr, strength 1), qui ferait ça côté
// serveur ? Parce qu'elle est silencieusement dépendante du serveur, et qu'une
// recherche par nom ratée casse des pans entiers du jeu (construire, réparer,
// échanger, transférer...). La comparaison en mémoire ci-dessous est vérifiable
// sans base et se comporte de façon identique partout. Le coût est nul en
// pratique : le chemin rapide reste un findOne exact indexé, et le repli ne se
// déclenche que sur un échec — sur des collections qui se comptent en dizaines
// de documents (navires, colonies, marchés d'un serveur RP), pas en millions.

function normaliserNom(nom) {
  return String(nom == null ? '' : nom)
    .replace(/[‘’ʼ`´]/g, "'") // apostrophes typographiques -> apostrophe droite
    .replace(/\s+/g, ' ')
    .trim();
}

// Clé de rapprochement : deux noms qui donnent la même clé désignent la même
// chose du point de vue d'un joueur qui tape au clavier.
function cleComparaison(nom) {
  return normaliserNom(nom)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // retire les diacritiques (é -> e, à -> a...)
    .toLowerCase();
}

/**
 * Trouve un document par son nom, insensible à la casse et aux accents.
 *
 * @param {mongoose.Model} Model  Navire, Colonie, MarchePNJ, Reservation...
 * @param {string} valeur         ce que le joueur a tapé
 * @param {object} [options]
 * @param {string} [options.champ='nom']  champ à comparer (ex. 'faceclaim')
 * @param {object} [options.filtre={}]    filtre additionnel (ex. { statut: { $ne: 'refusé' } })
 * @returns {Promise<mongoose.Document|null>}
 */
async function trouverParNom(Model, valeur, options = {}) {
  const { champ = 'nom', filtre = {} } = options;

  const saisie = normaliserNom(valeur);
  if (!saisie) return null;

  // Chemin rapide : correspondance exacte, servie par l'index du champ.
  const exact = await Model.findOne({ ...filtre, [champ]: saisie });
  if (exact) return exact;

  // Repli : rapprochement insensible casse/accents, comparé en mémoire.
  const cible = cleComparaison(saisie);
  const candidats = await Model.find(filtre).select(champ);
  const trouve = candidats.find(doc => cleComparaison(doc[champ]) === cible);

  return trouve ? Model.findOne({ ...filtre, _id: trouve._id }) : null;
}

module.exports = { normaliserNom, cleComparaison, trouverParNom };
