const {
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} = require('discord.js');
const Reservation = require('../models/Reservation');

const { estMJ } = require('../utils/permissions');
const { normaliserNom, trouverParNom } = require('../utils/recherche');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('reservation')
    .setDescription('Réserver un personnage'),

  async execute(interaction) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('affiliation_select')
      .setPlaceholder('Choisissez votre affiliation')
      .addOptions(
        new StringSelectMenuOptionBuilder().setLabel('Empire Britannique').setValue('Empire Britannique'),
        new StringSelectMenuOptionBuilder().setLabel('Empire Espagnol').setValue('Empire Espagnol'),
        new StringSelectMenuOptionBuilder().setLabel('Empire Portugais').setValue('Empire Portugais'),
        new StringSelectMenuOptionBuilder().setLabel('Pirate').setValue('Pirate'),
        new StringSelectMenuOptionBuilder().setLabel('Marchand').setValue('Marchand'),
        new StringSelectMenuOptionBuilder().setLabel('Autre').setValue('Autre'),
      );

    const row = new ActionRowBuilder().addComponents(menu);

    await interaction.reply({
      content: '**Réservation de personnage**\nChoisissez d\'abord votre affiliation :',
      components: [row],
      flags: 64
    });
  },

  async handleSelect(interaction) {
    const affiliation = interaction.values[0];

    const modal = new ModalBuilder()
        .setCustomId(`reservation_${affiliation}`)
        .setTitle('Réservation de personnage');

    const nomInput = new TextInputBuilder()
        .setCustomId('nomPersonnage')
        .setLabel('Nom complet du personnage')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const ageInput = new TextInputBuilder()
        .setCustomId('age')
        .setLabel('Âge du personnage')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const metierInput = new TextInputBuilder()
        .setCustomId('metier')
        .setLabel('Métier')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const faceclaimInput = new TextInputBuilder()
        .setCustomId('faceclaim')
        .setLabel('Faceclaim (Prénom Nom)')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const imageInput = new TextInputBuilder()
        .setCustomId('image')
        .setLabel('Lien de l\'image')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('https://...')
        .setRequired(true);

    modal.addComponents(
        new ActionRowBuilder().addComponents(nomInput),
        new ActionRowBuilder().addComponents(ageInput),
        new ActionRowBuilder().addComponents(metierInput),
        new ActionRowBuilder().addComponents(faceclaimInput),
        new ActionRowBuilder().addComponents(imageInput),
    );

    await interaction.showModal(modal);
},

async handleModal(interaction) {
  const affiliation = interaction.customId.replace('reservation_', '');
  // Normalisés dès la saisie (espaces multiples, apostrophes typographiques) :
  // c'est cette forme qui est stockée, donc celle que les recherches ultérieures
  // retrouveront (voir utils/recherche.js).
  const nomPersonnage = normaliserNom(interaction.fields.getTextInputValue('nomPersonnage'));
  const age = interaction.fields.getTextInputValue('age').trim();
  const metier = interaction.fields.getTextInputValue('metier').trim();
  const faceclaim = normaliserNom(interaction.fields.getTextInputValue('faceclaim'));
  const image = interaction.fields.getTextInputValue('image').trim();

  // Validation image
  if (!image.startsWith('http')) {
    return interaction.reply({
      content: '❌ Merci de fournir un lien d\'image valide (commençant par http).',
      flags: 64
    });
  }

  await interaction.deferReply({ flags: 64 });

  // Vérification réservation déjà en cours
  const reservationExistante = await Reservation.findOne({
    userId: interaction.user.id,
    statut: 'en_attente'
  });
  if (reservationExistante) {
    return interaction.editReply({
      content: `❌ Tu as déjà une réservation en attente (**${reservationExistante.nomPersonnage}**). Tu pourras en faire une nouvelle une fois ta fiche validée.`
    });
  }

  // Unicité insensible à la casse ET aux accents (voir utils/recherche.js) :
  // l'ancienne comparaison par regex `^…$/i` ignorait la casse mais pas les
  // accents — « Cesar » passait alors que « César » était déjà réservé.
  const pasRefuse = { statut: { $ne: 'refusé' } };

  const faceclaimExistant = await trouverParNom(Reservation, faceclaim, { champ: 'faceclaim', filtre: pasRefuse });
  if (faceclaimExistant) {
    return interaction.editReply({
      content: `❌ Le faceclaim **${faceclaimExistant.faceclaim}** est déjà réservé.`
    });
  }

  const nomExistant = await trouverParNom(Reservation, nomPersonnage, { champ: 'nomPersonnage', filtre: pasRefuse });
  if (nomExistant) {
    return interaction.editReply({
      content: `❌ Le personnage **${nomExistant.nomPersonnage}** est déjà réservé.`
    });
  }

  // Sauvegarde en base
  const reservation = new Reservation({
    userId: interaction.user.id,
    username: interaction.user.username,
    nomPersonnage,
    age,
    affiliation,
    metier,
    faceclaim,
    image,
  });
  await reservation.save();

  // Création du post dans le forum
  try {
    const forum = await interaction.client.channels.fetch(process.env.FORUM_RESERVATIONS_ID);

    const refuser = new ButtonBuilder()
      .setCustomId(`reservation_refuser_${reservation._id}`)
      .setLabel('❌ Refuser (MJ)')
      .setStyle(ButtonStyle.Danger);

    const modifier = new ButtonBuilder()
      .setCustomId(`reservation_modifier_${reservation._id}`)
      .setLabel('✏️ Modifier')
      .setStyle(ButtonStyle.Secondary);

    const thread = await forum.threads.create({
      name: `${nomPersonnage} — ${affiliation}`,
      message: {
        content: `## Réservation de <@${interaction.user.id}>`,
        embeds: [{
          title: nomPersonnage,
          color: 0xc8a96e,
          thumbnail: { url: image },
          fields: [
            { name: '⚔️ Affiliation', value: affiliation, inline: true },
            { name: '🎂 Âge', value: age, inline: true },
            { name: '⚓ Métier', value: metier, inline: true },
            { name: '🎭 Faceclaim', value: faceclaim, inline: true },
            { name: '👤 Joueur', value: `<@${interaction.user.id}>`, inline: true },
            { name: '📋 Statut', value: '⏳ En attente de validation', inline: true },
          ],
          footer: { text: `ID joueur : ${interaction.user.id}` },
          timestamp: new Date()
        }],
        components: [new ActionRowBuilder().addComponents(refuser, modifier)]
      }
    });

    // Retenu pour que le bouton "Modifier" puisse répercuter l'édition sur ce
    // post précis (voir handleModifierModal ci-dessous).
    reservation.threadId = thread.id;
    await reservation.save();
  } catch (err) {
    console.error('Erreur création post forum :', err);
    return interaction.editReply({
      content: '❌ Réservation enregistrée mais erreur lors de la création du post. Contactez un admin.'
    });
  }

  await interaction.editReply({
    content: `✅ Ta réservation a bien été soumise ! Un post a été créé dans le forum des réservations.`
  });
},

// Refus MJ d'une réservation encore en attente — jusqu'ici aucun statut de
// Reservation n'était jamais assigné à autre chose que "en_attente" (ni
// "validé" ni "refusé" n'étaient jamais écrits), donc un MJ n'avait aucun
// moyen de rejeter une réservation : le joueur restait bloqué indéfiniment
// (une réservation "en_attente" empêche d'en soumettre une nouvelle). On
// supprime directement le document plutôt que de le marquer "refusé" : ça
// libère aussitôt le joueur pour une nouvelle tentative.
async handleRefuserButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  }

  const reservationId = interaction.customId.replace('reservation_refuser_', '');
  const reservation = await Reservation.findById(reservationId);
  if (!reservation) {
    return interaction.update({ content: '❌ Cette réservation a déjà été traitée.', components: [] });
  }

  await Reservation.deleteOne({ _id: reservation._id });

  return interaction.update({
    content: `❌ Réservation de **${reservation.nomPersonnage}** refusée par un MJ (<@${interaction.user.id}>) — <@${reservation.userId}> peut soumettre une nouvelle réservation avec \`/reservation\`.`,
    components: []
  });
},

// Ouvre un modal pré-rempli pour que l'auteur corrige sa réservation tant
// qu'elle n'a pas été validée (donc tant que le document Reservation existe
// encore — validerFiche() le supprime dès la création du Personnage, voir
// commands/ticket.js). L'affiliation n'est pas modifiable ici : elle a été
// fixée via le select menu à la création et conditionne la hiérarchie de
// grade proposée lors de la validation ; la changer resterait possible en
// refaisant une réservation.
async handleModifierButton(interaction) {
  const reservationId = interaction.customId.replace('reservation_modifier_', '');
  const reservation = await Reservation.findById(reservationId);
  if (!reservation) {
    return interaction.reply({ content: '❌ Cette réservation a déjà été traitée.', flags: 64 });
  }
  if (interaction.user.id !== reservation.userId) {
    return interaction.reply({ content: "❌ Seul l'auteur de cette réservation peut la modifier.", flags: 64 });
  }

  const modal = new ModalBuilder()
    .setCustomId(`reservation_modifiermodal_${reservation._id}`)
    .setTitle('Modifier ma réservation');

  const nomInput = new TextInputBuilder()
    .setCustomId('nomPersonnage')
    .setLabel('Nom complet du personnage')
    .setStyle(TextInputStyle.Short)
    .setValue(reservation.nomPersonnage)
    .setRequired(true);

  const ageInput = new TextInputBuilder()
    .setCustomId('age')
    .setLabel('Âge du personnage')
    .setStyle(TextInputStyle.Short)
    .setValue(reservation.age)
    .setRequired(true);

  const metierInput = new TextInputBuilder()
    .setCustomId('metier')
    .setLabel('Métier')
    .setStyle(TextInputStyle.Short)
    .setValue(reservation.metier)
    .setRequired(true);

  const faceclaimInput = new TextInputBuilder()
    .setCustomId('faceclaim')
    .setLabel('Faceclaim (Prénom Nom)')
    .setStyle(TextInputStyle.Short)
    .setValue(reservation.faceclaim)
    .setRequired(true);

  const imageInput = new TextInputBuilder()
    .setCustomId('image')
    .setLabel('Lien de l\'image')
    .setStyle(TextInputStyle.Short)
    .setValue(reservation.image)
    .setPlaceholder('https://...')
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder().addComponents(nomInput),
    new ActionRowBuilder().addComponents(ageInput),
    new ActionRowBuilder().addComponents(metierInput),
    new ActionRowBuilder().addComponents(faceclaimInput),
    new ActionRowBuilder().addComponents(imageInput),
  );

  return interaction.showModal(modal);
},

async handleModifierModal(interaction) {
  const reservationId = interaction.customId.replace('reservation_modifiermodal_', '');
  const reservation = await Reservation.findById(reservationId);
  if (!reservation) {
    return interaction.reply({ content: '❌ Cette réservation a déjà été traitée.', flags: 64 });
  }
  if (interaction.user.id !== reservation.userId) {
    return interaction.reply({ content: "❌ Seul l'auteur de cette réservation peut la modifier.", flags: 64 });
  }
  if (reservation.statut !== 'en_attente') {
    return interaction.reply({ content: '❌ Cette réservation est déjà en cours de validation, elle ne peut plus être modifiée.', flags: 64 });
  }

  const nomPersonnage = normaliserNom(interaction.fields.getTextInputValue('nomPersonnage'));
  const age = interaction.fields.getTextInputValue('age').trim();
  const metier = interaction.fields.getTextInputValue('metier').trim();
  const faceclaim = normaliserNom(interaction.fields.getTextInputValue('faceclaim'));
  const image = interaction.fields.getTextInputValue('image').trim();

  if (!image.startsWith('http')) {
    return interaction.reply({
      content: '❌ Merci de fournir un lien d\'image valide (commençant par http).',
      flags: 64
    });
  }

  await interaction.deferReply({ flags: 64 });

  // Unicité vérifiée hors de sa propre réservation — sinon soumettre le modal
  // sans rien changer se bloquerait soi-même sur son propre nom/faceclaim.
  const pasSoiMemeEtPasRefuse = { statut: { $ne: 'refusé' }, _id: { $ne: reservation._id } };

  const faceclaimExistant = await trouverParNom(Reservation, faceclaim, { champ: 'faceclaim', filtre: pasSoiMemeEtPasRefuse });
  if (faceclaimExistant) {
    return interaction.editReply({
      content: `❌ Le faceclaim **${faceclaimExistant.faceclaim}** est déjà réservé.`
    });
  }

  const nomExistant = await trouverParNom(Reservation, nomPersonnage, { champ: 'nomPersonnage', filtre: pasSoiMemeEtPasRefuse });
  if (nomExistant) {
    return interaction.editReply({
      content: `❌ Le personnage **${nomExistant.nomPersonnage}** est déjà réservé.`
    });
  }

  reservation.nomPersonnage = nomPersonnage;
  reservation.age = age;
  reservation.metier = metier;
  reservation.faceclaim = faceclaim;
  reservation.image = image;
  await reservation.save();

  // Répercute la modification sur le post déjà publié dans le forum — best
  // effort : si le thread a été supprimé/déplacé, la réservation reste
  // modifiée en base, seul l'affichage du post n'est pas mis à jour.
  if (reservation.threadId) {
    try {
      const thread = await interaction.client.channels.fetch(reservation.threadId);
      const starter = await thread.fetchStarterMessage();
      if (starter && starter.embeds[0]) {
        const embed = EmbedBuilder.from(starter.embeds[0])
          .setTitle(nomPersonnage)
          .setThumbnail(image)
          .setFields(
            { name: '⚔️ Affiliation', value: reservation.affiliation, inline: true },
            { name: '🎂 Âge', value: age, inline: true },
            { name: '⚓ Métier', value: metier, inline: true },
            { name: '🎭 Faceclaim', value: faceclaim, inline: true },
            { name: '👤 Joueur', value: `<@${reservation.userId}>`, inline: true },
            { name: '📋 Statut', value: '⏳ En attente de validation', inline: true },
          );
        await starter.edit({ embeds: [embed] });
        await thread.setName(`${nomPersonnage} — ${reservation.affiliation}`);
      }
    } catch (err) {
      console.error('Erreur mise à jour post forum (modification réservation) :', err);
    }
  }

  return interaction.editReply({ content: `✅ Ta réservation a été mise à jour : **${nomPersonnage}**.` });
}
};