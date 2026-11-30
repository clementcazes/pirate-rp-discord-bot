const { EmbedBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder } = require('discord.js');
const Reservation = require('../models/Reservation');
const Personnage = require('../models/Personnage');
const { updateRegistre } = require('./registre');
const { getHierarchie } = require('../config/grades');
const { MAX_PERSONNAGES_PAR_JOUEUR, getPersonnageActif, figerAppartenances } = require('../utils/personnages');

async function initTicketsChannel(client) {
  try {
    // 1. Embed fiches dans TICKETS_CHANNEL_ID
    const ficheChannel = await client.channels.fetch(process.env.TICKETS_CHANNEL_ID);
    const ficheMessages = await ficheChannel.messages.fetch({ limit: 10 });
    const ficheBotMessages = ficheMessages.filter(m => m.author.id === client.user.id);
    for (const msg of ficheBotMessages.values()) await msg.delete();

    const embedFiche = new EmbedBuilder()
      .setTitle('📜 Dépôt de fiche')
      .setDescription(
        'Bienvenue dans le système de dépôt de fiches.\n\n' +
        'Pour soumettre votre fiche de personnage, cliquez sur le bouton ci-dessous.\n\n' +
        '**Prérequis :** avoir une réservation approuvée ou en attente.\n' +
        '**Vous aurez besoin :** du lien vers votre fiche (Google Doc, site...)'
      )
      .setColor(0xc8a96e)
      .setFooter({ text: 'Un seul ticket par joueur à la fois.' });

    const buttonFiche = new ButtonBuilder()
      .setCustomId('ouvrir_ticket')
      .setLabel('📋 Déposer ma fiche')
      .setStyle(ButtonStyle.Primary);

    await ficheChannel.send({ embeds: [embedFiche], components: [new ActionRowBuilder().addComponents(buttonFiche)] });

    // 2. Embed modération dans MODERATION_CHANNEL_ID
    const modoChannel = await client.channels.fetch(process.env.MODERATION_CHANNEL_ID);
    const modoMessages = await modoChannel.messages.fetch({ limit: 10 });
    const modoBotMessages = modoMessages.filter(m => m.author.id === client.user.id);
    for (const msg of modoBotMessages.values()) await msg.delete();

    const embedModo = new EmbedBuilder()
      .setTitle('⚖️ Ticket de modération')
      .setDescription(
        'Tu rencontres un problème avec un autre joueur ?\n\n' +
        'Clique sur le bouton ci-dessous pour ouvrir un ticket privé avec l\'équipe de modération.\n\n' +
        '**Sois précis et respectueux dans ta démarche.**'
      )
      .setColor(0xe74c3c)
      .setFooter({ text: 'Les tickets abusifs peuvent entraîner des sanctions.' });

    const buttonModo = new ButtonBuilder()
      .setCustomId('ouvrir_ticket_modo')
      .setLabel('🚨 Signaler un problème')
      .setStyle(ButtonStyle.Danger);

    await modoChannel.send({ embeds: [embedModo], components: [new ActionRowBuilder().addComponents(buttonModo)] });

    // 3. Embed partenariat dans PARTENARIAT_CHANNEL_ID
    const partChannel = await client.channels.fetch(process.env.PARTENARIAT_CHANNEL_ID);
    const partMessages = await partChannel.messages.fetch({ limit: 10 });
    const partBotMessages = partMessages.filter(m => m.author.id === client.user.id);
    for (const msg of partBotMessages.values()) await msg.delete();

    const embedPart = new EmbedBuilder()
      .setTitle('🤝 Ticket partenariat')
      .setDescription(
        'Tu représentes un serveur et tu souhaites proposer un partenariat ?\n\n' +
        'Clique sur le bouton ci-dessous pour ouvrir un channel privé avec le staff. ' +
        'Explique-nous directement ton serveur et ta proposition une fois le channel créé.'
      )
      .setColor(0x5865f2)
      .setFooter({ text: 'Un seul ticket partenariat par personne à la fois.' });

    const buttonPart = new ButtonBuilder()
      .setCustomId('ouvrir_ticket_partenariat')
      .setLabel('🤝 Ouvrir un ticket partenariat')
      .setStyle(ButtonStyle.Primary);

    await partChannel.send({ embeds: [embedPart], components: [new ActionRowBuilder().addComponents(buttonPart)] });

    // 4. Embed MJ dans MJ_CHANNEL_ID
    const mjChannel = await client.channels.fetch(process.env.MJ_CHANNEL_ID);
    const mjMessages = await mjChannel.messages.fetch({ limit: 10 });
    const mjBotMessages = mjMessages.filter(m => m.author.id === client.user.id);
    for (const msg of mjBotMessages.values()) await msg.delete();

    const embedMJ = new EmbedBuilder()
      .setTitle('🎲 Ticket Maître de Jeu')
      .setDescription(
        'Tu as une question pour l\'équipe de Maîtres de Jeu ?\n\n' +
        'Clique sur le bouton ci-dessous pour ouvrir un ticket privé avec les MJ.\n\n' +
        '**Exemples :** demande de validation d\'action RP, question sur les règles, événement à organiser...'
      )
      .setColor(0xf1c40f)
      .setFooter({ text: 'Un seul ticket MJ par personne à la fois.' });

    const buttonMJ = new ButtonBuilder()
      .setCustomId('ouvrir_ticket_mj')
      .setLabel('🎲 Contacter un MJ')
      .setStyle(ButtonStyle.Secondary);

    await mjChannel.send({ embeds: [embedMJ], components: [new ActionRowBuilder().addComponents(buttonMJ)] });

  } catch (err) {
    console.error('Erreur init tickets :', err);
    throw err;
  }
}

async function handleTicketButton(interaction) {
  const reservation = await Reservation.findOne({
    userId: interaction.user.id,
    statut: { $in: ['en_attente', 'validé'] }
  });

  if (!reservation) {
    return interaction.reply({
      content: '❌ Tu n\'as pas de réservation active. Utilise `/reservation` pour en créer une d\'abord.',
      flags: 64
    });
  }

  const category = await interaction.client.channels.fetch(process.env.FICHES_CATEGORY_ID);
  const existingChannel = category.children.cache.find(
    c => c.name === `fiche-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`
  );

  if (existingChannel) {
    return interaction.reply({
      content: `❌ Tu as déjà un ticket ouvert : <#${existingChannel.id}>`,
      flags: 64
    });
  }

  const modal = new ModalBuilder()
    .setCustomId('ticket_modal')
    .setTitle('Dépôt de fiche');

  const lienInput = new TextInputBuilder()
    .setCustomId('lien_fiche')
    .setLabel('Lien de ta fiche (Google Doc, site...)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('https://...')
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(lienInput));
  await interaction.showModal(modal);
}

async function handleTicketModal(interaction) {
  const lienFiche = interaction.fields.getTextInputValue('lien_fiche');

  if (!lienFiche.startsWith('http')) {
    return interaction.reply({
      content: '❌ Le lien doit commencer par http.',
      flags: 64
    });
  }

  await interaction.deferReply({ flags: 64 });

  try {
    const reservation = await Reservation.findOne({
      userId: interaction.user.id,
      statut: { $in: ['en_attente', 'validé'] }
    });

    const guild = interaction.guild;
    const jugeRole = await guild.roles.fetch(process.env.JUGE_FICHE_ROLE_ID);
    const category = await interaction.client.channels.fetch(process.env.FICHES_CATEGORY_ID);

    const channelName = `fiche-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const ficheChannel = await guild.channels.create({
      name: channelName,
      parent: category.id,
      permissionOverwrites: [
        { id: guild.id, deny: ['ViewChannel'] },
        { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: jugeRole.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: interaction.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
      ]
    });

    const embed = new EmbedBuilder()
      .setTitle(`📋 Fiche de ${reservation.nomPersonnage}`)
      .setColor(0xc8a96e)
      .setThumbnail(reservation.image)
      .addFields(
        { name: '👤 Joueur', value: `<@${interaction.user.id}>`, inline: true },
        { name: '⚔️ Affiliation', value: reservation.affiliation, inline: true },
        { name: '🎂 Âge', value: reservation.age, inline: true },
        { name: '⚓ Métier', value: reservation.metier, inline: true },
        { name: '🎭 Faceclaim', value: reservation.faceclaim, inline: true },
        { name: '🔗 Lien de la fiche', value: lienFiche, inline: false },
        { name: '✅ Validations', value: '0/3', inline: true },
      )
      .setFooter({ text: `userId:${interaction.user.id}|lien:${lienFiche}|voters:` })
      .setTimestamp();

    const validerButton = new ButtonBuilder()
      .setCustomId('voter_validation')
      .setLabel('✅ Valider la fiche')
      .setStyle(ButtonStyle.Success);

    const forcerButton = new ButtonBuilder()
      .setCustomId('forcer_validation')
      .setLabel('⚡ Forcer la validation (Admin)')
      .setStyle(ButtonStyle.Danger);

    const row = new ActionRowBuilder().addComponents(validerButton, forcerButton);

    await ficheChannel.send({
      content: `<@${interaction.user.id}> <@&${process.env.JUGE_FICHE_ROLE_ID}>`,
      embeds: [embed],
      components: [row]
    });

    await interaction.editReply({
      content: `✅ Ton ticket a été créé : <#${ficheChannel.id}>`
    });

  } catch (err) {
    console.error('Erreur création ticket :', err);
    await interaction.editReply({
      content: '❌ Erreur lors de la création du ticket. Contacte un admin.'
    });
  }
}

async function handleTicketModo(interaction) {
  await interaction.deferReply({ flags: 64 });

  try {
    const guild = interaction.guild;
    const moderateurRole = await guild.roles.fetch(process.env.MODERATEUR_ROLE_ID);
    const category = await interaction.client.channels.fetch(process.env.MODERATION_CATEGORY_ID);

    const existingChannel = category.children.cache.find(
      c => c.name === `modo-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`
    );

    if (existingChannel) {
      return interaction.editReply({
        content: `❌ Tu as déjà un ticket de modération ouvert : <#${existingChannel.id}>`
      });
    }

    const channelName = `modo-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const modoTicketChannel = await guild.channels.create({
      name: channelName,
      parent: category.id,
      permissionOverwrites: [
        { id: guild.id, deny: ['ViewChannel'] },
        { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: moderateurRole.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: interaction.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
      ]
    });

    const embed = new EmbedBuilder()
      .setTitle('🚨 Ticket de modération')
      .setDescription('Un membre a ouvert un ticket de modération. L\'équipe va vous répondre dans les plus brefs délais.')
      .setColor(0xe74c3c)
      .addFields(
        { name: '👤 Ouvert par', value: `<@${interaction.user.id}>`, inline: true },
        { name: '📅 Date', value: new Date().toLocaleDateString('fr-FR'), inline: true },
      )
      .setFooter({ text: `userId:${interaction.user.id}` })
      .setTimestamp();

    await modoTicketChannel.send({
      content: `<@${interaction.user.id}> <@&${process.env.MODERATEUR_ROLE_ID}>`,
      embeds: [embed]
    });

    await interaction.editReply({
      content: `✅ Ton ticket a été créé : <#${modoTicketChannel.id}>`
    });

  } catch (err) {
    console.error('Erreur création ticket modo :', err);
    await interaction.editReply({
      content: '❌ Erreur lors de la création du ticket. Contacte un admin.'
    });
  }
}

async function handlePartenariatButton(interaction) {
  const category = await interaction.client.channels.fetch(process.env.PARTENARIAT_CATEGORY_ID);
  const channelName = `partenariat-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  const existingChannel = category.children.cache.find(c => c.name === channelName);

  if (existingChannel) {
    return interaction.reply({
      content: `❌ Tu as déjà un ticket partenariat ouvert : <#${existingChannel.id}>`,
      flags: 64
    });
  }

  await interaction.deferReply({ flags: 64 });

  try {
    const guild = interaction.guild;
    const staffRole = await guild.roles.fetch(process.env.COMMUNITY_MANAGER_ROLE_ID);

    const partenariatChannel = await guild.channels.create({
      name: channelName,
      parent: category.id,
      permissionOverwrites: [
        { id: guild.id, deny: ['ViewChannel'] },
        { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: staffRole.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: interaction.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
      ]
    });

    const embed = new EmbedBuilder()
      .setTitle('🤝 Ticket partenariat')
      .setDescription(
        `<@${interaction.user.id}>, présente-nous ton serveur et ta proposition de partenariat ici.\n\n` +
        'Le staff te répondra dès que possible.'
      )
      .setColor(0x5865f2);

    await partenariatChannel.send({
      content: `<@${interaction.user.id}> <@&${process.env.COMMUNITY_MANAGER_ROLE_ID}>`,
      embeds: [embed]
    });

    await interaction.editReply({
      content: `✅ Ton ticket partenariat a été créé : <#${partenariatChannel.id}>`
    });

  } catch (err) {
    console.error('Erreur création ticket partenariat :', err);
    await interaction.editReply({
      content: '❌ Erreur lors de la création du ticket. Contacte un admin.'
    });
  }
}

async function handleTicketMJ(interaction) {
  await interaction.deferReply({ flags: 64 });

  try {
    const guild = interaction.guild;
    const mjRole = await guild.roles.fetch(process.env.MJ_ROLE_ID);
    const category = await interaction.client.channels.fetch(process.env.MJ_CATEGORY_ID);

    const existingChannel = category.children.cache.find(
      c => c.name === `mj-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`
    );

    if (existingChannel) {
      return interaction.editReply({
        content: `❌ Tu as déjà un ticket MJ ouvert : <#${existingChannel.id}>`
      });
    }

    const channelName = `mj-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const mjTicketChannel = await guild.channels.create({
      name: channelName,
      parent: category.id,
      permissionOverwrites: [
        { id: guild.id, deny: ['ViewChannel'] },
        { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: mjRole.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: interaction.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
      ]
    });

    const embed = new EmbedBuilder()
      .setTitle('🎲 Ticket Maître de Jeu')
      .setDescription('Un membre a ouvert un ticket MJ. L\'équipe va vous répondre dans les plus brefs délais.')
      .setColor(0xf1c40f)
      .addFields(
        { name: '👤 Ouvert par', value: `<@${interaction.user.id}>`, inline: true },
        { name: '📅 Date', value: new Date().toLocaleDateString('fr-FR'), inline: true },
      )
      .setFooter({ text: `userId:${interaction.user.id}` })
      .setTimestamp();

    await mjTicketChannel.send({
      content: `<@${interaction.user.id}> <@&${process.env.MJ_ROLE_ID}>`,
      embeds: [embed]
    });

    await interaction.editReply({
      content: `✅ Ton ticket a été créé : <#${mjTicketChannel.id}>`
    });

  } catch (err) {
    console.error('Erreur création ticket MJ :', err);
    await interaction.editReply({
      content: '❌ Erreur lors de la création du ticket. Contacte un admin.'
    });
  }
}

function parseFooter(footerText) {
  const userIdMatch = footerText.match(/userId:(\d+)/);
  const lienMatch = footerText.match(/lien:(https?:\/\/[^\s|]+)/);
  return {
    userId: userIdMatch ? userIdMatch[1] : null,
    lienFiche: lienMatch ? lienMatch[1] : null
  };
}

async function startValidationFlow(interaction) {
  const message = interaction.message;
  const { userId } = parseFooter(message.embeds[0].footer.text);

  const reservation = await Reservation.findOne({
    userId,
    statut: { $in: ['en_attente', 'validé'] }
  });
  if (!reservation) {
    return interaction.reply({ content: '❌ Réservation introuvable (déjà traitée ?).', flags: 64 });
  }

  const hierarchie = getHierarchie(reservation.affiliation);

  if (!hierarchie) {
    await interaction.deferReply({ flags: 64 });
    await validerFiche(interaction.client, message, interaction.guild, null);
    return interaction.editReply({ content: '✅ Validation effectuée (pas de grade pour cette faction).' });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`grade_select|${message.channelId}|${message.id}`)
    .setPlaceholder('Choisis le grade de départ')
    .addOptions(hierarchie.map(g => ({
      label: `${g.label} (palier ${g.palier})`,
      value: String(g.palier)
    })));

  const row = new ActionRowBuilder().addComponents(select);

  await interaction.reply({
    content: `Choisis le grade de départ pour **${reservation.nomPersonnage}** (${reservation.affiliation}) :`,
    components: [row],
    flags: 64
  });
}

async function validerFiche(client, message, guild, palierGrade) {
  const embed = message.embeds[0];
  const footer = embed.footer.text;

  const { userId, lienFiche } = parseFooter(footer);
  if (!userId || !lienFiche) return;

  const reservation = await Reservation.findOne({
    userId,
    statut: { $in: ['en_attente', 'validé'] }
  });
  if (!reservation) return;

  // Un vote (3/3) et un forçage admin peuvent atteindre validerFiche en même
  // temps pour la même fiche (deux clics quasi simultanés) ; ce contrôle n'est
  // qu'une première ligne de défense (aucune garantie d'atomicité entre le
  // find et le create ci-dessous) — le rempart réel est l'index unique partiel
  // sur Personnage.reservationId (voir models/Personnage.js), qui fait échouer
  // le second create() avec un code 11000, intercepté plus bas.
  //
  // Ce contrôle porte sur la RÉSERVATION, plus sur le joueur : un joueur a le
  // droit de mener plusieurs personnages, mais une même fiche ne doit être
  // validée qu'une fois.
  if (await Personnage.findOne({ reservationId: reservation._id })) return;

  // Plafond de personnages par joueur (utils/personnages.js). Contrôlé ici, à la
  // validation, plutôt qu'à la réservation : c'est le seul endroit qui crée
  // réellement un personnage, donc le seul où le compte ne peut pas être
  // contourné (fiches multiples réservées en parallèle, forçage admin, etc.).
  const nbPersonnages = await Personnage.countDocuments({ userId });
  if (nbPersonnages >= MAX_PERSONNAGES_PAR_JOUEUR) {
    await message.channel.send(
      `❌ <@${userId}> a déjà ${nbPersonnages} personnages (maximum : ${MAX_PERSONNAGES_PAR_JOUEUR}). ` +
      `Fiche non validée — un MJ doit d'abord supprimer un personnage existant via \`/personnage mj supprimer\`.`
    );
    return;
  }

  // Collision de nom avec un personnage DÉJÀ validé du même joueur. Le contrôle
  // d'unicité de /reservation ne peut pas l'attraper : il n'interroge que les
  // réservations, or celles-ci sont supprimées une fois validées. Sans ce test,
  // la création plus bas violerait l'index unique {userId, nomPersonnage} et
  // partirait dans le `catch (11000) return` — la validation semblerait n'avoir
  // aucun effet, sans le moindre message.
  const homonyme = await Personnage.findOne({ userId, nomPersonnage: reservation.nomPersonnage });
  if (homonyme) {
    await message.channel.send(
      `❌ <@${userId}> a déjà un personnage nommé **${homonyme.nomPersonnage}**. ` +
      `Fiche non validée — deux personnages d'un même joueur doivent avoir des noms distincts ` +
      `(le nom sert à les distinguer dans \`/personnage incarner\`).`
    );
    return;
  }

  const hierarchie = getHierarchie(reservation.affiliation);
  const gradeLabel = hierarchie && palierGrade
    ? hierarchie.find(g => g.palier === palierGrade)?.label
    : null;

  const forum = await client.channels.fetch(process.env.FORUM_FICHES_ID);
  await forum.threads.create({
    name: `${reservation.nomPersonnage} — ${reservation.affiliation}`,
    message: {
      content: `## Fiche validée de <@${userId}>`,
      embeds: [{
        title: reservation.nomPersonnage,
        color: 0x57f287,
        thumbnail: { url: reservation.image },
        fields: [
          { name: '👤 Joueur', value: `<@${userId}>`, inline: true },
          { name: '⚔️ Affiliation', value: reservation.affiliation, inline: true },
          { name: '🎂 Âge', value: reservation.age, inline: true },
          { name: '⚓ Métier', value: reservation.metier, inline: true },
          { name: '🎭 Faceclaim', value: reservation.faceclaim, inline: true },
          ...(gradeLabel ? [{ name: '🎖️ Grade', value: gradeLabel, inline: true }] : []),
          { name: '🔗 Fiche', value: lienFiche, inline: false },
        ],
        footer: { text: 'Fiche validée ✅' },
        timestamp: new Date()
      }]
    }
  });

  const donneesPersonnage = {
    userId,
    reservationId: reservation._id,
    // Le nouveau venu n'est actif que s'il est le premier : on ne change jamais
    // le personnage incarné dans le dos du joueur — il bascule quand il veut via
    // /personnage incarner.
    actif: nbPersonnages === 0,
    username: reservation.username,
    nomPersonnage: reservation.nomPersonnage,
    age: reservation.age,
    affiliation: reservation.affiliation,
    metier: reservation.metier,
    faceclaim: reservation.faceclaim,
    image: reservation.image,
    lienFiche
  };
  if (palierGrade !== null && palierGrade !== undefined) {
    donneesPersonnage.grade = { palier: palierGrade };
  }

  // Avant de faire basculer ce joueur en multi-personnage : attribuer ses navires
  // et colonies encore anonymes à son personnage actuel, pendant que c'est encore
  // sans ambiguïté (voir utils/personnages.js#figerAppartenances).
  if (nbPersonnages > 0) await figerAppartenances(userId);

  try {
    await Personnage.create(donneesPersonnage);
  } catch (err) {
    // Deux index uniques peuvent lever 11000, et ils ne veulent pas dire la même
    // chose : reservationId = cette fiche vient d'être validée en parallèle (rien
    // à signaler, l'autre appel a fait le travail) ; {userId, nomPersonnage} =
    // collision de nom passée entre les mailles du contrôle ci-dessus, qu'il faut
    // signaler sous peine de laisser le joueur sans fiche et sans explication.
    if (err.code === 11000 && err.keyPattern && err.keyPattern.reservationId) return;
    if (err.code === 11000) {
      await message.channel.send(
        `❌ Validation impossible : <@${userId}> a déjà un personnage nommé **${reservation.nomPersonnage}**.`
      );
      return;
    }
    throw err;
  }
  // Par _id, et non par userId : un joueur peut avoir une seconde fiche en cours
  // de réservation en parallèle, que valider la première ne doit pas effacer.
  await Reservation.deleteOne({ _id: reservation._id });
  await updateRegistre(client);

  try {
    const member = await guild.members.fetch(userId);
    const joueurRole = await guild.roles.fetch(process.env.JOUEUR_ROLE_ID);
    const verifiedRole = await guild.roles.fetch(process.env.VERIFIED_ROLE_ID);
    await member.roles.add(joueurRole);
    await member.roles.remove(verifiedRole);
  } catch (err) {
    console.error('Erreur ajout/retrait rôle :', err);
  }

  const suiteMultiPerso = nbPersonnages > 0
    ? ` Tu incarnes toujours **${(await getPersonnageActif(userId))?.nomPersonnage ?? 'ton personnage précédent'}** — utilise \`/personnage incarner\` pour jouer **${reservation.nomPersonnage}**.`
    : '';
  await message.channel.send(`✅ Fiche de <@${userId}> validée ! Le post a été créé dans le forum des fiches.${suiteMultiPerso}`);
  await message.edit({ components: [] });
}

async function handleVoterValidation(interaction) {
  if (!interaction.member.roles.cache.has(process.env.JUGE_FICHE_ROLE_ID)) {
    return interaction.reply({ content: '❌ Réservé aux juges de fiche.', flags: 64 });
  }

  const message = interaction.message;
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = embed.data.fields;
  const footer = embed.data.footer.text;

  const votersMatch = footer.match(/voters:([^|]*)/);
  const voters = votersMatch ? votersMatch[1].split(',').filter(v => v) : [];

  if (voters.includes(interaction.user.id)) {
    return interaction.reply({ content: '❌ Tu as déjà voté pour cette fiche.', flags: 64 });
  }

  voters.push(interaction.user.id);
  const count = voters.length;

  const validationField = fields.find(f => f.name === '✅ Validations');
  if (validationField) validationField.value = `${count}/3`;

  const newFooter = footer.replace(/voters:[^|]*/, `voters:${voters.join(',')}`);
  embed.setFooter({ text: newFooter });

  await message.edit({ embeds: [embed] });

  if (count >= 3) {
    await startValidationFlow(interaction);
  } else {
    await interaction.reply({ content: `✅ Vote enregistré ! (${count}/3)`, flags: 64 });
  }
}

async function handleForcerValidation(interaction) {
  if (!interaction.member.permissions.has('Administrator')) {
    return interaction.reply({ content: '❌ Réservé aux administrateurs.', flags: 64 });
  }
  await startValidationFlow(interaction);
}

async function handleGradeSelect(interaction) {
  const [, channelId, messageId] = interaction.customId.split('|');
  const palierGrade = parseInt(interaction.values[0], 10);

  await interaction.deferReply({ flags: 64 });

  try {
    const channel = await interaction.client.channels.fetch(channelId);
    const message = await channel.messages.fetch(messageId);

    const { userId } = parseFooter(message.embeds[0].footer.text);
    const reservationAvant = await Reservation.findOne({ userId });
    const hierarchie = getHierarchie(reservationAvant ? reservationAvant.affiliation : null);
    const gradeLabel = hierarchie ? hierarchie.find(g => g.palier === palierGrade)?.label : null;

    await validerFiche(interaction.client, message, interaction.guild, palierGrade);

    await interaction.editReply({
      content: `✅ Validation effectuée${gradeLabel ? ` — grade de départ : ${gradeLabel} (palier ${palierGrade})` : ''}.`,
    });
  } catch (err) {
    console.error('Erreur validation avec grade :', err);
    await interaction.editReply({ content: '❌ Erreur lors de la validation.' });
  }
}

module.exports = {
  initTicketsChannel,
  handleTicketButton,
  handleTicketModal,
  handleTicketModo,
  handlePartenariatButton,
  handleTicketMJ,
  handleVoterValidation,
  handleForcerValidation,
  handleGradeSelect
};