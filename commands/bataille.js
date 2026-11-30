// commands/bataille.js
// Point d'entrée unique des deux systèmes de bataille — un simple aiguillage.
//
// Les deux moteurs partagent désormais la même ossature tactique (plan 2D,
// positions, deux phases mouvement/action par round) mais restent des fichiers
// séparés : les unités et les règles diffèrent (navires avec bordées et
// abordage d'un côté ; groupes d'hommes débarqués avec tir/charge/mêlée et
// terrain de l'autre — voir l'en-tête de chaque fichier). Ils n'ont aucune
// raison d'occuper DEUX commandes slash : c'est la même question posée au
// joueur ("j'ouvre un rassemblement pour me battre"). D'où /bataille navale +
// /bataille terrestre.
//
// Ce module ne porte QUE le SlashCommandBuilder et l'aiguillage : toute la
// logique (et tous les handlers de boutons/selects/modals, routés directement
// depuis index.js) reste dans commands/bataillenavale.js et
// commands/batailleterrestre.js.
const { SlashCommandBuilder } = require('discord.js');
const bataillenavale = require('./bataillenavale');
const batailleterrestre = require('./batailleterrestre');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('bataille')
    .setDescription('Ouvrir un rassemblement de bataille')
    .addSubcommand(sub => sub
      .setName('navale')
      .setDescription('Bataille navale : navires contre navires, sur un plan de bataille'))
    .addSubcommand(sub => sub
      .setName('terrestre')
      .setDescription("Bataille terrestre : équipages débarqués, siège de colonie")),

  async execute(interaction) {
    if (interaction.options.getSubcommand() === 'terrestre') {
      return batailleterrestre.execute(interaction);
    }
    return bataillenavale.execute(interaction);
  }
};
