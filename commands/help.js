const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

function construireEmbed() {
  return new EmbedBuilder()
    .setTitle('🧭 Commandes disponibles')
    .setColor(0xC9A24B)
    .setDescription(
      "Beaucoup d'actions (jet de statistique, salaire, duel, équipage, armement, réparation, "
      + "échanges, butin...) ne sont pas des commandes séparées : elles apparaissent en boutons "
      + 'sur la fiche `/personnage` ou `/navire`.'
    )
    .addFields(
      {
        name: '/personnage',
        value:
          '`voir [joueur]` — afficher une fiche\n'
          + '`incarner` — choisir lequel de vos personnages vous incarnez\n'
          + '`mj ...` — *(MJ)* supprimer, modifier, or, grade, stats, arme\n'
          + "↳ boutons sur la fiche : jet de statistique, salaire, transfert d'or, défier en duel, gérer l'équipage"
      },
      {
        name: '/navire',
        value:
          '`voir [nom]` — afficher un navire\n'
          + '`liste` — tous les navires existants\n'
          + '`mj ...` — *(MJ)* donner, pnj, supprimer, transférer\n'
          + '↳ boutons sur la fiche : armer, réparer, voiles, recruter, échanger, image'
      },
      {
        name: '/colonie',
        value:
          '`voir [nom]` — afficher une colonie\n'
          + '`liste` — toutes les colonies existantes\n'
          + '`mj ...` — *(MJ)* créer, supprimer, ressources, gouverneur\n'
          + "↳ boutons sur la fiche : construire/améliorer un bâtiment, changer l'état, échanger"
      },
      {
        name: '/bataille navale | terrestre',
        value:
          '`navale` — navires contre navires, sur un plan de bataille\n'
          + '`terrestre` — équipages débarqués, siège de colonie'
      },
      {
        name: 'Duel',
        value: "Pas de commande dédiée — se déclenche via le bouton **Défier** sur la fiche `/personnage` d'un adversaire."
      },
      {
        name: '/marche',
        value:
          '`voir` — cours de tous les marchés PNJ\n'
          + "`mj ...` — *(MJ)* créer, supprimer, événement (pénurie/surplus), faction\n"
          + '↳ boutons : acheter/vendre ressources et navires'
      },
      {
        name: '/tour',
        value: "Afficher le tour RP actuel. *(MJ)* boutons pour avancer/reculer d'un tour."
      },
      {
        name: '/rumeur',
        value: '*(MJ)* Poster une rumeur RP dans un salon dédié.'
      },
      {
        name: '/reservation',
        value: 'Déposer une réservation de personnage (ouvre un formulaire).'
      },
      {
        name: '/init',
        value: '*(Admin)* Réinitialise les salons tickets + registre du serveur.'
      }
    )
    .setFooter({ text: "Équipage, échanges et butin se gèrent aussi par boutons, depuis /navire ou après un abordage." });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Afficher la liste des commandes disponibles'),

  async execute(interaction) {
    return interaction.reply({ embeds: [construireEmbed()], flags: 64 });
  }
};
