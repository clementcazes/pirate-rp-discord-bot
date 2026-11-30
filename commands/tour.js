const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');
const EtatJeu = require('../models/EtatJeu');
const { verifierEtAvancerTour, tempsAvantProchainTour, DUREE_TOUR_JOURS } = require('../utils/etatJeu');

const { estMJ } = require('../utils/permissions');

function construireEmbedTour(etat) {
  const joursRestants = Math.ceil(tempsAvantProchainTour(etat) / (24 * 60 * 60 * 1000));

  return new EmbedBuilder()
    .setTitle('📅 Tour RP actuel')
    .setColor(0xC9A24B)
    .addFields(
      { name: 'Tour', value: `${etat.tourActuel}`, inline: true },
      { name: 'Durée d\'un tour', value: `${DUREE_TOUR_JOURS} jours IRL`, inline: true },
      { name: 'Prochain tour dans', value: `${joursRestants} jour(s)`, inline: true }
    );
}

function construireBoutons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('tour_reculer')
      .setLabel('⏮️ Revenir en arrière')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('tour_avancer')
      .setLabel('⏭️ Avancer un tour')
      .setStyle(ButtonStyle.Success)
  );
}

async function getOuCreerEtat() {
  let etat = await EtatJeu.findById('etat_global');
  if (!etat) etat = await EtatJeu.create({ _id: 'etat_global' });
  return etat;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('tour')
    .setDescription('Afficher le tour RP actuel'),

  async execute(interaction) {
    const { etat } = await verifierEtAvancerTour();
    return interaction.reply({
      embeds: [construireEmbedTour(etat)],
      components: [construireBoutons()]
    });
  },

  async handleAvancerButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    const etat = await getOuCreerEtat();
    etat.tourActuel += 1;
    etat.dernierPassageTour = new Date();
    await etat.save();

    return interaction.update({
      embeds: [construireEmbedTour(etat)],
      components: [construireBoutons()]
    });
  },

  async handleReculerButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    const etat = await getOuCreerEtat();
    if (etat.tourActuel <= 1) {
      return interaction.reply({ content: '❌ Impossible de descendre en dessous du tour 1.', flags: 64 });
    }

    etat.tourActuel -= 1;
    etat.dernierPassageTour = new Date();
    await etat.save();

    return interaction.update({
      embeds: [construireEmbedTour(etat)],
      components: [construireBoutons()]
    });
  }
};