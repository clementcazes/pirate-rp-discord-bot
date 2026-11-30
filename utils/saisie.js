// utils/saisie.js
// Lecture stricte des nombres saisis dans les formulaires (modals).
//
// parseInt lit le début de la chaîne et ignore le reste : "12xyz" donnait 12,
// "1e9" donnait 1. Ici, toute la saisie doit être un entier écrit en chiffres,
// sinon le résultat est NaN, que les vérifications existantes refusent déjà
// (Number.isNaN, Number.isInteger).

const CHIFFRES_MAX = 9; // au plus 999 999 999 : borne largement les montants du jeu

function lireEntier(brut, { negatif = false } = {}) {
  if (typeof brut !== 'string') return NaN;
  const texte = brut.trim();
  const motif = negatif ? /^-?\d+$/ : /^\d+$/;
  if (!motif.test(texte)) return NaN;
  if (texte.replace('-', '').length > CHIFFRES_MAX) return NaN;
  const valeur = Number(texte);
  return Number.isSafeInteger(valeur) ? valeur : NaN;
}

module.exports = { lireEntier };
