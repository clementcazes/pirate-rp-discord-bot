// commands/jet.js
// Pas de slash command : le jet se déclenche depuis le bouton 🎲 du menu /personnage
// (sélection de la statistique, puis DD optionnelle via une fenêtre modale).
const { EmbedBuilder } = require('discord.js');

const LABELS_STATS = {
  force: 'Force',
  escrime: 'Escrime',
  tir: 'Tir',
  vitesse: 'Vitesse',
  constitution: 'Constitution'
};

function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

function construireResultatJet(personnage, stat, difficulte) {
  const valeurStat = personnage.stats[stat];
  const d20 = rollDie(20);
  const total = d20 + valeurStat;

  const embed = new EmbedBuilder()
    .setTitle(`🎲 Jet de ${LABELS_STATS[stat]}`)
    .setColor(0x2C6E91)
    .setDescription(`**${personnage.nomPersonnage}**\nd20 (${d20}) + ${LABELS_STATS[stat]} (${valeurStat}) = **${total}**`);

  if (difficulte !== null) {
    let reussite;
    let mention = '';
    if (d20 === 20) { reussite = true; mention = ' (20 naturel — réussite automatique)'; }
    else if (d20 === 1) { reussite = false; mention = ' (1 naturel — échec automatique)'; }
    else { reussite = total >= difficulte; }

    embed.addFields({
      name: 'Résultat',
      value: `DD ${difficulte} → ${reussite ? '✅ Réussite' : '❌ Échec'}${mention}`
    });
  }

  return embed;
}

module.exports = { LABELS_STATS, construireResultatJet };
