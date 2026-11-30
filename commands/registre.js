const { EmbedBuilder } = require('discord.js');
const Personnage = require('../models/Personnage');
const { getLabelAffiche } = require('../config/grades');

const FACTIONS = [
  'Empire Britannique',
  'Empire Espagnol', 
  'Empire Portugais',
  'Pirate',
  'Marchand',
  'Autre'
];

const FACTION_EMOJIS = {
  'Empire Britannique': '🇬🇧',
  'Empire Espagnol': '🇪🇸',
  'Empire Portugais': '🇵🇹',
  'Pirate': '☠️',
  'Marchand': '⚓',
  'Autre': '🌊'
};

async function buildRegistreEmbeds(client) {
  const personnages = await Personnage.find();

  const embeds = FACTIONS.map(faction => {
    const liste = personnages
      .filter(p => p.affiliation === faction)
      .sort((a, b) => b.grade.palier - a.grade.palier);

    let description = '';
    if (liste.length === 0) {
      description = '*Aucun personnage pour l\'instant*';
    } else {
      description = liste
        .map(p => `**${p.nomPersonnage}** — ${p.username} *(${getLabelAffiche(p.affiliation, p.grade.palier)})*`)
        .join('\n');
    }

    return new EmbedBuilder()
      .setTitle(`${FACTION_EMOJIS[faction]} ${faction}`)
      .setDescription(description)
      .setColor(0xc8a96e);
  });

  return embeds;
}

async function updateRegistre(client) {
  try {
    console.log('updateRegistre appelé');
    const channel = await client.channels.fetch(process.env.REGISTRY_CHANNEL_ID);
    console.log('Channel trouvé :', channel.name);

    const personnages = await Personnage.find();
    console.log('Personnages en base :', personnages.length);

    const messages = await channel.messages.fetch({ limit: 10 });
    const botMessages = messages.filter(m => m.author.id === client.user.id);
    console.log('Messages bot trouvés :', botMessages.size);

    const embeds = await buildRegistreEmbeds(client);

    if (botMessages.size > 0) {
      const message = botMessages.first();
      await message.edit({ embeds });
      console.log('Registre mis à jour');
    } else {
      await channel.send({ embeds });
      console.log('Registre créé');
    }
  } catch (err) {
    console.error('Erreur mise à jour registre :', err);
  }
}

module.exports = {
  updateRegistre
};