// utils/combatEffectifs.js
// Combat d'EFFECTIFS purs : du headcount contre du headcount, sans PV, sans
// canons, sans distance — la seule variable est le nombre d'hommes de chaque
// côté. Deux mécaniques du jeu marchent exactement comme ça et partagent donc
// cette formule :
//   - l'ABORDAGE naval (commands/bataillenavale.js#resoudreAbordage) : deux
//     équipages qui se battent au sabre sur un pont ;
//   - les BATAILLES TERRESTRES (commands/batailleterrestre.js) : les mêmes
//     équipages, débarqués, qui se battent sur une plage ou devant un fort.
// Les diviseurs/plafonds restent propres à chaque mécanique (une mêlée sur un
// pont de 20 mètres ne s'étale pas comme un assaut de plage), seule la formule
// est commune.

function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

// Pertes infligées par `effectifAttaquant` hommes à une cible qui en compte
// `effectifCible` : 1d10 × effectif ÷ diviseur, borné par le plafond de pertes
// d'un round ET par ce qu'il reste réellement en face (on ne tue jamais plus
// d'hommes qu'il n'y en a). Le jet de d10 est renvoyé à part pour pouvoir
// détailler le calcul dans le récap Discord — c'est ce qui rend le résultat
// lisible et contestable par les joueurs plutôt qu'un chiffre sorti de nulle part.
function jeterPertes(effectifAttaquant, effectifCible, diviseur, plafond) {
  const d10 = rollDie(10);
  const pertes = Math.min(
    Math.floor((effectifAttaquant * d10) / diviseur),
    plafond,
    effectifCible
  );
  return { d10, pertes };
}

module.exports = { rollDie, jeterPertes };
