const { SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, EmbedBuilder } = require('discord.js');

const { estMJ } = require('../utils/permissions');

const PORTEES = {
  'taverne': { label: 'Taverne', emoji: '🍺', description: 'Une rumeur qui court dans une taverne locale...', color: 0x8B4513 },
  'ville': { label: 'Ville', emoji: '🏘️', description: 'Une rumeur qui se répand dans toute la ville...', color: 0x2ecc71 },
  'ile': { label: 'Île', emoji: '🏝️', description: 'Une rumeur qui s\'étend sur toute l\'île...', color: 0x27ae60 },
  'faction': { label: 'Possessions d\'une faction', emoji: '⚔️', description: 'Une rumeur qui circule dans les territoires d\'une faction...', color: 0xe74c3c },
  'caraibes': { label: 'Caraïbes entières', emoji: '🌊', description: 'Une rumeur qui souffle sur toutes les Caraïbes...', color: 0xc8a96e },
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rumeur')
    .setDescription('Poster une rumeur (MJ uniquement)')
    .addStringOption(option =>
      option.setName('portee')
        .setDescription('Portée de la rumeur')
        .setRequired(true)
        .addChoices(
          { name: '🍺 Taverne', value: 'taverne' },
          { name: '🏘️ Ville', value: 'ville' },
          { name: '🏝️ Île', value: 'ile' },
          { name: '⚔️ Possessions d\'une faction', value: 'faction' },
          { name: '🌊 Caraïbes entières', value: 'caraibes' },
        )
    ),

  async execute(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé aux Maîtres de Jeu.', flags: 64 });
    }

    const portee = interaction.options.getString('portee');

    const modal = new ModalBuilder()
      .setCustomId(`rumeur_modal_${portee}`)
      .setTitle('Poster une rumeur');

    const rumeurInput = new TextInputBuilder()
      .setCustomId('rumeur_texte')
      .setLabel('Texte de la rumeur')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('On dit que...')
      .setMaxLength(1000)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(rumeurInput));
    await interaction.showModal(modal);
  },

  async handleModal(interaction) {
    const portee = interaction.customId.replace('rumeur_modal_', '');
    const texte = interaction.fields.getTextInputValue('rumeur_texte');
    const infos = PORTEES[portee];

    await interaction.deferReply({ flags: 64 });

    try {
      const channel = await interaction.client.channels.fetch(process.env.RUMEURS_CHANNEL_ID);

      const embed = new EmbedBuilder()
        .setTitle(`${infos.emoji} Rumeur — ${infos.label}`)
        .setDescription(`*${infos.description}*\n\n${texte}`)
        .setColor(infos.color)
        .setFooter({ text: 'Les rumeurs ne sont que des murmures... mais où il y a de la fumée...' })
        .setTimestamp();

      await channel.send({ embeds: [embed] });
      await interaction.editReply({ content: '✅ Rumeur postée avec succès.' });

    } catch (err) {
      console.error('Erreur post rumeur :', err);
      await interaction.editReply({ content: '❌ Erreur lors du post de la rumeur.' });
    }
  }
};