// commands/equipage.js
// Lien entre un Personnage et l'équipage NOMMÉ d'un Navire (distinct du chiffre
// générique Navire.equipageActuel). Pas de slash command : se déclenche depuis
// les boutons de /navire (➕ Inviter, 👥 Équipage côté capitaine ; 🙋 Rejoindre
// l'équipage côté visiteur) et de /personnage (🚪 Quitter l'équipage). Rejoindre
// passe par une invitation (capitaine -> joueur) ou une demande (joueur ->
// capitaine), validée par l'autre partie — même principe accepter/refuser que
// /duel. Rejoindre un nouveau navire quitte silencieusement l'ancien équipage :
// un personnage n'est membre que d'un seul équipage à la fois.
//
// Une fois quelqu'un recruté, le capitaine dispose sur lui d'un vrai pouvoir
// hiérarchique : le bouton 👥 Équipage permet de le promouvoir, le rétrograder
// (dans la limite de son propre grade) ou le renvoyer — voir la section GÉRER.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder
} = require('discord.js');
const Navire = require('../models/Navire');
const Personnage = require('../models/Personnage');
const DemandeEquipage = require('../models/DemandeEquipage');
const grades = require('../config/grades');
const navires = require('../utils/navires');

// Une invitation/demande non répondue au-delà de ce délai n'empêche plus une nouvelle.
const DUREE_EXPIRATION_ATTENTE_MS = 10 * 60 * 1000;

// Même fallback MJ que sur les autres boutons de gestion de navire (butin.js,
// navire.js) : un MJ doit pouvoir agir sur l'équipage d'un navire sans en être
// le capitaine.
const { estMJ } = require('../utils/permissions');
const {
  getPersonnageActif,
  getPersonnageProprietaire,
  resoudrePersonnage,
  filtreNaviresDe
} = require('../utils/personnages');

// Par personnage : une demande en attente pour l'un des personnages d'un joueur
// ne doit pas empêcher l'autre de postuler sur le même navire.
async function trouverDemandeActive(navireId, candidatPersonnageId) {
  const demande = await DemandeEquipage.findOne({ navireId, candidatPersonnageId, statut: 'attente' });
  if (demande && Date.now() - demande.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await DemandeEquipage.deleteOne({ _id: demande._id });
    return null;
  }
  return demande;
}

// Éligibilité de base d'un candidat pour un navire donné (indépendante du sens
// invitation/demande) : retourne { ok:false, message } ou { ok:true, candidat }.
//
// `candidat` est un document Personnage déjà résolu, et non un userId : depuis le
// multi-personnage, l'appelant est seul à savoir DE QUEL personnage il parle —
// celui qu'incarne le joueur au moment où il s'engage, ou celui figé dans une
// demande déjà envoyée (voir DemandeEquipage.candidatPersonnageId).
async function verifierEligibiliteCandidat(navire, candidat) {
  if (navire.estPNJ) {
    return { ok: false, message: '❌ Un navire PNJ n\'a pas d\'équipage nommé.' };
  }
  if (!candidat) {
    return { ok: false, message: "❌ Ce joueur n'a pas de personnage validé." };
  }
  // Comparaison de comptes : on interdit à un joueur de s'engager dans l'équipage
  // d'un navire qu'il commande déjà, y compris avec son autre personnage — cela
  // reviendrait à se recruter soi-même et à toucher deux parts du même butin.
  if (candidat.userId === navire.capitaineId) {
    return { ok: false, message: '❌ Il commande déjà ce navire.' };
  }
  if (candidat.navireId && candidat.navireId.toString() === navire._id.toString()) {
    return { ok: false, message: `❌ **${candidat.nomPersonnage}** fait déjà partie de l'équipage de **${navire.nom}**.` };
  }
  // Par personnage et non par compte : si son corsaire commande un navire, son
  // officier de marine reste libre de s'engager dans un équipage.
  if (await Navire.findOne({ ...filtreNaviresDe(candidat), estPNJ: { $ne: true }, estFort: { $ne: true } })) {
    return { ok: false, message: `❌ **${candidat.nomPersonnage}** commande déjà son propre navire.` };
  }
  if (navire.enConstruction) {
    return { ok: false, message: `❌ **${navire.nom}** est encore en construction.` };
  }
  if (navires.estCoule(navire)) {
    return { ok: false, message: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de recrutement possible.` };
  }

  return { ok: true, candidat };
}

function construireMessageDemande(demande, navire, libelleCandidat) {
  const accepter = new ButtonBuilder().setCustomId(`equipage_accepter_${demande._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success);
  const refuser = new ButtonBuilder().setCustomId(`equipage_refuser_${demande._id}`).setLabel('❌ Refuser').setStyle(ButtonStyle.Danger);

  const contenu = demande.sens === 'invitation'
    ? `⛵ <@${demande.candidatUserId}>, le capitaine <@${navire.capitaineId}> vous invite à rejoindre l'équipage de **${navire.nom}** !`
    : `⛵ <@${navire.capitaineId}>, ${libelleCandidat} demande à rejoindre l'équipage de **${navire.nom}** !`;

  return { content: contenu, components: [new ActionRowBuilder().addComponents(accepter, refuser)] };
}

// ------------------------------------------------------------------
// ➕ INVITER (capitaine -> joueur), depuis /navire
// ------------------------------------------------------------------

async function handleInviterButton(interaction) {
  const navireId = interaction.customId.replace('equipage_inviter_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine peut inviter un membre d'équipage.", flags: 64 });
  }
  if (navire.estPNJ) {
    return interaction.reply({ content: "❌ Un navire PNJ n'a pas d'équipage nommé.", flags: 64 });
  }

  const select = new UserSelectMenuBuilder()
    .setCustomId(`equipage_invitercible_${navireId}`)
    .setPlaceholder('Choisissez le joueur à inviter')
    .setMinValues(1)
    .setMaxValues(1);

  return interaction.reply({
    content: `Qui invitez-vous à rejoindre l'équipage de **${navire.nom}** ?`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleInviterCibleSelect(interaction) {
  const navireId = interaction.customId.replace('equipage_invitercible_', '');
  const candidatUserId = interaction.values[0];

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.update({ content: "❌ Seul le capitaine peut inviter un membre d'équipage.", components: [] });
  }

  // L'invitation vise le personnage que le candidat incarne à cet instant.
  const candidat = await getPersonnageActif(candidatUserId);
  const eligibilite = await verifierEligibiliteCandidat(navire, candidat);
  if (!eligibilite.ok) return interaction.update({ content: eligibilite.message, components: [] });
  if (await trouverDemandeActive(navire._id, candidat._id)) {
    return interaction.update({ content: `❌ Une invitation/demande est déjà en attente pour **${candidat.nomPersonnage}** sur ce navire.`, components: [] });
  }

  const demande = await DemandeEquipage.create({
    navireId: navire._id,
    capitaineId: navire.capitaineId,
    candidatUserId,
    candidatPersonnageId: candidat._id,
    sens: 'invitation',
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });

  await interaction.update({ content: `✅ Invitation envoyée à <@${candidatUserId}>.`, components: [] });
  return interaction.channel.send(construireMessageDemande(demande, navire));
}

// ------------------------------------------------------------------
// 🙋 DEMANDER À REJOINDRE (joueur -> capitaine), depuis /navire
// ------------------------------------------------------------------

async function handleRejoindreButton(interaction) {
  const navireId = interaction.customId.replace('equipage_rejoindre_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });

  const candidat = await getPersonnageActif(interaction.user.id);
  const eligibilite = await verifierEligibiliteCandidat(navire, candidat);
  if (!eligibilite.ok) return interaction.reply({ content: eligibilite.message, flags: 64 });
  if (await trouverDemandeActive(navire._id, candidat._id)) {
    return interaction.reply({ content: `❌ Une invitation/demande est déjà en attente pour **${candidat.nomPersonnage}** sur ce navire.`, flags: 64 });
  }

  const demande = await DemandeEquipage.create({
    navireId: navire._id,
    capitaineId: navire.capitaineId,
    candidatUserId: interaction.user.id,
    candidatPersonnageId: candidat._id,
    sens: 'demande',
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS)
  });

  await interaction.reply({ content: `✅ Demande envoyée au capitaine <@${navire.capitaineId}>.`, flags: 64 });
  return interaction.channel.send(construireMessageDemande(demande, navire, `**${eligibilite.candidat.nomPersonnage}**`));
}

// ------------------------------------------------------------------
// ✅ / ❌ ACCEPTER / REFUSER — le validateur dépend du sens (invitation : le
// candidat valide ; demande : le capitaine valide).
// ------------------------------------------------------------------

async function handleAccepterButton(interaction) {
  const demandeId = interaction.customId.replace('equipage_accepter_', '');
  const demande = await DemandeEquipage.findById(demandeId);
  if (!demande) return interaction.reply({ content: '❌ Demande introuvable.', flags: 64 });
  if (demande.statut !== 'attente') return interaction.reply({ content: "❌ Cette demande n'est plus en attente.", flags: 64 });

  const validateur = demande.sens === 'invitation' ? demande.candidatUserId : demande.capitaineId;
  if (interaction.user.id !== validateur) {
    return interaction.reply({ content: '❌ Vous ne pouvez pas valider cette demande.', flags: 64 });
  }
  if (Date.now() - demande.creeAt.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await DemandeEquipage.deleteOne({ _id: demande._id });
    return interaction.reply({ content: '❌ Cette demande a expiré.', flags: 64 });
  }

  const navire = await Navire.findById(demande.navireId);
  if (!navire) {
    await DemandeEquipage.deleteOne({ _id: demande._id });
    return interaction.update({ content: "❌ Le navire n'existe plus.", components: [] });
  }

  // Le personnage figé à l'envoi de la demande, pas celui incarné maintenant :
  // c'est bien lui que les deux parties ont accepté d'embarquer. Repli sur le
  // personnage actif pour les demandes créées avant le multi-personnage.
  const candidat = await resoudrePersonnage(demande.candidatPersonnageId, demande.candidatUserId);
  const eligibilite = await verifierEligibiliteCandidat(navire, candidat);
  await DemandeEquipage.deleteOne({ _id: demande._id });
  if (!eligibilite.ok) {
    return interaction.update({ content: eligibilite.message, components: [] });
  }

  eligibilite.candidat.navireId = navire._id;
  await eligibilite.candidat.save();

  return interaction.update({ content: `✅ **${eligibilite.candidat.nomPersonnage}** rejoint l'équipage de **${navire.nom}** !`, components: [] });
}

async function handleRefuserButton(interaction) {
  const demandeId = interaction.customId.replace('equipage_refuser_', '');
  const demande = await DemandeEquipage.findById(demandeId);
  if (!demande) return interaction.reply({ content: '❌ Demande introuvable.', flags: 64 });
  if (demande.statut !== 'attente') return interaction.reply({ content: "❌ Cette demande n'est plus en attente.", flags: 64 });

  const validateur = demande.sens === 'invitation' ? demande.candidatUserId : demande.capitaineId;
  if (interaction.user.id !== validateur) {
    return interaction.reply({ content: '❌ Vous ne pouvez pas refuser cette demande.', flags: 64 });
  }

  await DemandeEquipage.deleteOne({ _id: demande._id });
  return interaction.update({ content: '❌ Demande refusée.', components: [] });
}

// ------------------------------------------------------------------
// 🚪 QUITTER (le joueur lui-même), depuis /personnage
// ------------------------------------------------------------------

// Bouton posé sur la fiche PUBLIQUE de /personnage voir : le propriétaire est
// encodé dans le customId et revérifié ici (voir
// commands/personnage.js#construireBoutonsMenu). Sans ce contrôle, cliquer sur
// la fiche d'un autre joueur faisait quitter SON PROPRE équipage — l'action la
// plus destructrice des cinq boutons, et la plus facile à déclencher par erreur.
async function handleQuitterButton(interaction) {
  const proprietaireId = interaction.customId.replace('personnage_quitterequipage_', '');
  if (!proprietaireId || proprietaireId === 'personnage_quitterequipage') {
    return interaction.reply({
      content: '❌ Ce menu date d\'une version précédente du bot. Relancez `/personnage voir` pour en ouvrir un nouveau.',
      flags: 64
    });
  }
  if (proprietaireId !== interaction.user.id) {
    return interaction.reply({
      content: '❌ Ces boutons sont ceux de la fiche d\'un autre joueur. Utilisez `/personnage voir` pour ouvrir la vôtre.',
      flags: 64
    });
  }

  const personnage = await getPersonnageActif(interaction.user.id);
  if (!personnage) return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
  if (!personnage.navireId) return interaction.reply({ content: "❌ Vous ne faites partie d'aucun équipage.", flags: 64 });

  const navire = await Navire.findById(personnage.navireId);
  personnage.navireId = null;
  await personnage.save();

  return interaction.reply(`🚪 **${personnage.nomPersonnage}** quitte l'équipage${navire ? ` de **${navire.nom}**` : ''}.`);
}

// ------------------------------------------------------------------
// 👥 GÉRER (capitaine), depuis /navire : promouvoir, rétrograder ou renvoyer
// un membre nommé de l'équipage.
//
// Recruter quelqu'un dans son équipage, c'est prendre autorité sur sa carrière :
// le capitaine peut faire monter ou descendre le palier de grade de ses membres
// (config/grades.js), dans la hiérarchie propre à LA FACTION DU MEMBRE (un
// marine promu reste un marine, il ne devient pas Quartier-Maître pirate).
//
// PLAFOND : jamais au-dessus du capitaine lui-même — un capitaine ne peut pas
// nommer un subordonné à son propre rang (ni au-dessus). Le plafond est donc son
// palier moins 1. Un MJ n'est pas soumis à ce plafond (il dispose de toute façon
// de /personnage mj grade, sans limite).
// ------------------------------------------------------------------

// Bornes de promotion applicables à un membre, du point de vue de celui qui agit.
// Renvoie { erreur } si aucun changement de grade n'est possible.
function bornesGrade(membre, capitaine, agitEnMJ) {
  const hierarchie = grades.getHierarchie(membre.affiliation);
  if (!hierarchie) {
    return { erreur: `❌ La faction **${membre.affiliation}** n'a pas de système de grade — rien à promouvoir.` };
  }

  const palierMin = hierarchie[0].palier;
  const palierMaxHierarchie = hierarchie[hierarchie.length - 1].palier;

  if (agitEnMJ) return { hierarchie, palierMin, palierMax: palierMaxHierarchie };

  // Le capitaine plafonne un cran sous son propre palier. Une faction sans
  // hiérarchie (« Autre ») laisse son capitaine au palier 1 par défaut : le
  // plafond tombe alors sous le palier minimum, et aucune promotion n'est
  // possible — c'est cohérent (pas de chaîne de commandement à déléguer).
  const plafond = capitaine.grade.palier - 1;
  if (plafond < palierMin) {
    return { erreur: "❌ Votre propre grade est trop bas pour promouvoir qui que ce soit sous vos ordres." };
  }
  return { hierarchie, palierMin, palierMax: Math.min(plafond, palierMaxHierarchie) };
}

// Charge navire + membre + capitaine et vérifie la permission — commun aux trois
// actions (promouvoir/rétrograder/renvoyer), revérifié à CHAQUE clic : l'état a
// pu changer depuis l'ouverture du menu (membre parti, navire transféré...).
async function chargerContexteGestion(interaction, navireId, membrePersonnageId) {
  const navire = await Navire.findById(navireId);
  if (!navire) return { erreur: '❌ Navire introuvable (supprimé ?).' };

  const agitEnMJ = estMJ(interaction);
  if (navire.capitaineId !== interaction.user.id && !agitEnMJ) {
    return { erreur: "❌ Seul le capitaine peut gérer l'équipage." };
  }

  const membre = await Personnage.findOne({ _id: membrePersonnageId, navireId: navire._id });
  if (!membre) return { erreur: "❌ Ce personnage ne fait plus partie de l'équipage." };

  const capitaine = await getPersonnageProprietaire(navire);
  if (!capitaine) return { erreur: "❌ Le capitaine de ce navire n'a plus de personnage validé." };

  return { navire, membre, capitaine, agitEnMJ };
}

function ligneGrade(personnage) {
  const info = grades.getGradeInfo(personnage.affiliation, personnage.grade.palier);
  return info ? `${info.label} (palier ${info.palier})` : `sans grade (${personnage.affiliation})`;
}

async function handleGererButton(interaction) {
  const navireId = interaction.customId.replace('equipage_gerer_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine peut gérer l'équipage.", flags: 64 });
  }

  const membres = await Personnage.find({ navireId: navire._id });
  if (membres.length === 0) {
    return interaction.reply({ content: `❌ **${navire.nom}** n'a aucun membre d'équipage nommé pour le moment.`, flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`equipage_membreselect_${navireId}`)
    .setPlaceholder("Choisissez le membre d'équipage")
    .addOptions(membres.slice(0, 25).map(m => ({
      label: m.nomPersonnage,
      description: ligneGrade(m).slice(0, 100),
      // _id de personnage et non userId : un joueur peut avoir deux personnages,
      // et rien n'interdit qu'ils servent tous deux sur ce navire — les désigner
      // par compte les rendrait indiscernables (voir utils/personnages.js).
      value: m._id.toString()
    })));

  return interaction.reply({
    content: `Équipage de **${navire.nom}** — sur qui voulez-vous agir ?`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleMembreSelect(interaction) {
  const navireId = interaction.customId.replace('equipage_membreselect_', '');
  const membrePersonnageId = interaction.values[0];

  const ctx = await chargerContexteGestion(interaction, navireId, membrePersonnageId);
  if (ctx.erreur) return interaction.update({ content: ctx.erreur, components: [] });

  const { navire, membre, capitaine, agitEnMJ } = ctx;
  const bornes = bornesGrade(membre, capitaine, agitEnMJ);

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`equipage_promouvoir|${navireId}|${membrePersonnageId}`)
      .setLabel('⬆️ Promouvoir')
      .setStyle(ButtonStyle.Success)
      .setDisabled(Boolean(bornes.erreur) || membre.grade.palier >= bornes.palierMax),
    new ButtonBuilder()
      .setCustomId(`equipage_retrograder|${navireId}|${membrePersonnageId}`)
      .setLabel('⬇️ Rétrograder')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(Boolean(bornes.erreur) || membre.grade.palier <= bornes.palierMin),
    new ButtonBuilder()
      .setCustomId(`equipage_renvoyer|${navireId}|${membrePersonnageId}`)
      .setLabel('🚪 Renvoyer')
      .setStyle(ButtonStyle.Danger)
  );

  const detailGrade = bornes.erreur
    ? bornes.erreur
    : `Grade actuel : **${ligneGrade(membre)}** · plafond que vous pouvez lui accorder : **${grades.getGradeInfo(membre.affiliation, bornes.palierMax).label}**.`;

  return interaction.update({
    content: `**${membre.nomPersonnage}**, équipage de **${navire.nom}**.\n${detailGrade}`,
    components: [boutons]
  });
}

// delta: +1 (promotion) ou -1 (rétrogradation)
async function appliquerChangementGrade(interaction, delta) {
  const [, navireId, membrePersonnageId] = interaction.customId.split('|');

  const ctx = await chargerContexteGestion(interaction, navireId, membrePersonnageId);
  if (ctx.erreur) return interaction.update({ content: ctx.erreur, components: [] });

  const { navire, membre, capitaine, agitEnMJ } = ctx;
  const bornes = bornesGrade(membre, capitaine, agitEnMJ);
  if (bornes.erreur) return interaction.update({ content: bornes.erreur, components: [] });

  const ancien = grades.getGradeInfo(membre.affiliation, membre.grade.palier);
  const nouveauPalier = membre.grade.palier + delta;

  if (nouveauPalier > bornes.palierMax) {
    const plafond = grades.getGradeInfo(membre.affiliation, bornes.palierMax);
    return interaction.update({
      content: `❌ **${membre.nomPersonnage}** est déjà au plus haut grade que vous puissiez lui accorder (**${plafond.label}**) — un capitaine ne nomme personne à son propre rang.`,
      components: []
    });
  }
  if (nouveauPalier < bornes.palierMin) {
    return interaction.update({
      content: `❌ **${membre.nomPersonnage}** est déjà au grade le plus bas (**${ancien.label}**).`,
      components: []
    });
  }

  membre.grade.palier = nouveauPalier;
  await membre.save();
  const nouveau = grades.getGradeInfo(membre.affiliation, nouveauPalier);

  await interaction.update({
    content: `✅ ${delta > 0 ? 'Promotion' : 'Rétrogradation'} enregistrée.`,
    components: []
  });

  const embed = new EmbedBuilder()
    .setTitle(delta > 0 ? '⬆️ Promotion' : '⬇️ Rétrogradation')
    .setColor(0xC9A24B)
    .setDescription(
      `À bord de **${navire.nom}**, **${membre.nomPersonnage}** (<@${membre.userId}>) passe de ` +
      `**${ancien.label}** à **${nouveau.label}**.`
    )
    .setFooter({ text: `Décision de ${capitaine.nomPersonnage}, qui commande ce navire.` });

  return interaction.channel.send({ embeds: [embed] });
}

async function handlePromouvoirButton(interaction) {
  return appliquerChangementGrade(interaction, +1);
}

async function handleRetrograderButton(interaction) {
  return appliquerChangementGrade(interaction, -1);
}

async function handleRenvoyerButton(interaction) {
  const [, navireId, membrePersonnageId] = interaction.customId.split('|');

  const ctx = await chargerContexteGestion(interaction, navireId, membrePersonnageId);
  if (ctx.erreur) return interaction.update({ content: ctx.erreur, components: [] });

  const { navire, membre } = ctx;
  membre.navireId = null;
  await membre.save();

  return interaction.update({
    content: `✅ **${membre.nomPersonnage}** a été renvoyé de l'équipage de **${navire.nom}**.`,
    components: []
  });
}

module.exports = {
  verifierEligibiliteCandidat,
  handleInviterButton,
  handleInviterCibleSelect,
  handleRejoindreButton,
  handleAccepterButton,
  handleRefuserButton,
  handleQuitterButton,
  handleGererButton,
  handleMembreSelect,
  handlePromouvoirButton,
  handleRetrograderButton,
  handleRenvoyerButton
};
