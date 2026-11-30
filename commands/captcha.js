const { EmbedBuilder } = require('discord.js');
const crypto = require('node:crypto');
const CaptchaVerification = require('../models/CaptchaVerification');

const DUREE_VERIFICATION_MS = 3 * 60 * 1000;
// Au-delà, le membre est expulsé comme à l'expiration (limite les essais au hasard).
const ESSAIS_MAX = 5;

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    // crypto.randomInt : générateur cryptographique, contrairement à Math.random.
    code += chars[crypto.randomInt(chars.length)];
  }
  return code;
}

// Miroir en mémoire de CaptchaVerification (pour le setTimeout et la lecture
// rapide du code dans handleVerifyMessage) — reconstruit au démarrage par
// reconcilerVerificationsEnAttente, jamais la seule source de vérité.
const pendingVerifications = new Map();

// Expulse le membre et supprime son channel de vérification à l'échéance —
// partagé entre une expiration normale (handleMemberJoin) et une reprise
// après redémarrage (reconcilerVerificationsEnAttente).
function armerExpiration(client, memberId, delaiMs) {
  return setTimeout(async () => {
    const verification = pendingVerifications.get(memberId);
    pendingVerifications.delete(memberId);
    try {
      await CaptchaVerification.deleteOne({ memberId });
      if (!verification) return;
      const guild = await client.guilds.fetch(verification.guildId);
      const member = await guild.members.fetch(memberId).catch(() => null);
      if (member) await member.kick('Vérification non complétée dans les 3 minutes.');
      const channel = await guild.channels.fetch(verification.channelId).catch(() => null);
      if (channel) await channel.delete();
    } catch (err) {
      console.error('Erreur kick/suppression channel :', err);
    }
  }, delaiMs);
}

// À appeler au démarrage du bot (voir index.js) : reprend les vérifications
// encore en attente en base — traite immédiatement celles dont l'échéance est
// déjà dépassée (bot resté éteint plus de 3 minutes), et réarme un timeout
// pour le temps restant sur les autres.
async function reconcilerVerificationsEnAttente(client) {
  const verifications = await CaptchaVerification.find();
  for (const v of verifications) {
    const delaiRestant = v.expireAt.getTime() - Date.now();
    if (delaiRestant <= 0) {
      pendingVerifications.set(v.memberId, { code: v.code, guildId: v.guildId, channelId: v.channelId });
      // Longueur 0 : le timeout se déclenche au prochain tick de l'event loop.
      pendingVerifications.get(v.memberId).timeout = armerExpiration(client, v.memberId, 0);
    } else {
      pendingVerifications.set(v.memberId, {
        code: v.code,
        guildId: v.guildId,
        channelId: v.channelId,
        timeout: armerExpiration(client, v.memberId, delaiRestant)
      });
    }
  }
}

async function handleMemberJoin(member) {
  try {
    const guild = member.guild;
    const code = generateCode();

    // Embed de bienvenue dans le channel accueil
    const accueilChannel = await guild.channels.fetch(process.env.ACCUEIL_CHANNEL_ID);
    const embedBienvenue = new EmbedBuilder()
      .setTitle('⚓ Une nouvelle âme rejoint le navire...')
      .setDescription(
        `Le sel te pique déjà la peau, et les légendes murmurent ton nom dans le vent.\n\n` +
        `Ici, chaque récif cache un secret, chaque brume dissimule un mystère, et la mer ne rend jamais rien sans contrepartie.\n\n` +
        `Bienvenue à bord <@${member.id}>, âme errante. Hisse les voiles, ton destin t'attend au large, mais attention, la mer prend sans concession.`
      )
      .setColor(0xc8a96e)
      .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
      .setFooter({ text: `${guild.name} • Âge de la Piraterie` })
      .setTimestamp();

    await accueilChannel.send({ embeds: [embedBienvenue] });

    // Crée un channel de vérification privé dans la même catégorie
    const channel = await guild.channels.create({
      name: `verify-${member.user.username.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      parent: process.env.ACCUEIL_CATEGORY_ID,
      permissionOverwrites: [
        { id: guild.id, deny: ['ViewChannel'] },
        { id: member.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { id: member.client.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
      ]
    });

    // Embed de vérification
    const embed = new EmbedBuilder()
      .setTitle('🔐 Vérification requise')
      .setDescription(
        `Pour accéder au serveur, recopie le code suivant dans ce channel :\n\n` +
        `## \`${code}\`\n\n` +
        `⏳ Tu as **3 minutes** pour valider, sinon tu seras expulsé.`
      )
      .setColor(0xc8a96e)
      .setFooter({ text: 'Ne partage ce code avec personne.' });

    await channel.send({ content: `<@${member.id}>`, embeds: [embed] });

    const expireAt = new Date(Date.now() + DUREE_VERIFICATION_MS);
    await CaptchaVerification.create({ memberId: member.id, guildId: guild.id, channelId: channel.id, code, expireAt });

    pendingVerifications.set(member.id, {
      code,
      guildId: guild.id,
      channelId: channel.id,
      timeout: armerExpiration(member.client, member.id, DUREE_VERIFICATION_MS)
    });

  } catch (err) {
    console.error('Erreur handleMemberJoin :', err);
  }
}

async function handleVerifyMessage(message) {
  if (message.author.bot) return;

  const verification = pendingVerifications.get(message.author.id);
  if (!verification) return;
  if (message.channel.id !== verification.channelId) return;

  if (message.content.trim().toUpperCase() === verification.code) {
    try {
      clearTimeout(verification.timeout);
      pendingVerifications.delete(message.author.id);
      await CaptchaVerification.deleteOne({ memberId: message.author.id });

      const role = await message.guild.roles.fetch(process.env.VERIFIED_ROLE_ID);
      await message.member.roles.add(role);

      await message.channel.send('✅ Vérification réussie ! Bienvenue sur le serveur. Ce channel sera supprimé dans 5 secondes.');

      setTimeout(async () => {
        try {
          await message.channel.delete();
        } catch (err) {
          console.error('Erreur suppression channel :', err);
        }
      }, 5000);

    } catch (err) {
      console.error('Erreur validation captcha :', err);
    }
  } else {
    verification.essais = (verification.essais || 0) + 1;
    if (verification.essais >= ESSAIS_MAX) {
      // Même traitement qu'une expiration : expulsion et suppression du salon.
      clearTimeout(verification.timeout);
      verification.timeout = armerExpiration(message.client, message.author.id, 0);
      await message.channel.send('❌ Trop d\'essais incorrects.');
      return;
    }
    await message.channel.send(`❌ Code incorrect. Réessaie (${ESSAIS_MAX - verification.essais} essai(s) restant(s)).`);
  }
}

async function handleMemberLeave(member) {
  try {
    const guild = member.guild;

    // Supprime le channel de vérification si encore ouvert
    const verification = pendingVerifications.get(member.id);
    if (verification) {
      clearTimeout(verification.timeout);
      pendingVerifications.delete(member.id);
      await CaptchaVerification.deleteOne({ memberId: member.id });
      const channel = guild.channels.cache.get(verification.channelId);
      if (channel) await channel.delete();
    }

    // Embed d'au revoir dans le channel accueil
    const accueilChannel = await guild.channels.fetch(process.env.ACCUEIL_CHANNEL_ID);
    const embedAurevoir = new EmbedBuilder()
      .setTitle('🌊 Un marin quitte le navire...')
      .setDescription(
        `On dit que les rats quittent le navire avant la tempête. Alors pars, si tu le dois; mais souviens-toi : ` +
        `ceux qui fuient trop tôt ne verront jamais le trésor caché derrière l'horizon.\n\n` +
        `*${member.user.username} a quitté le navire.*`
      )
      .setColor(0x2c3e50)
      .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
      .setFooter({ text: `${guild.name} • Âge de la Piraterie` })
      .setTimestamp();

    await accueilChannel.send({ embeds: [embedAurevoir] });

  } catch (err) {
    console.error('Erreur handleMemberLeave :', err);
  }
}

module.exports = {
  handleMemberJoin,
  handleVerifyMessage,
  handleMemberLeave,
  reconcilerVerificationsEnAttente
};