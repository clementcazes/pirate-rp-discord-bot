// commands/personnage.js
// Menu central du personnage : la fiche + les actions courantes (salaire, jet,
// transfert, duel) en boutons, pour éviter d'avoir une commande séparée pour
// chacune. Seul le propriétaire de la fiche voit les boutons d'action ; en
// consultant la fiche d'un autre joueur, seul le duel direct est proposé.
const {
  SlashCommandBuilder,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const Personnage = require('../models/Personnage');
const Navire = require('../models/Navire');
const Colonie = require('../models/Colonie');
const Duel = require('../models/Duel');
const DemandeEquipage = require('../models/DemandeEquipage');
const grades = require('../config/grades');
const gameData = require('../config/gameData');
const { genererCartePersonnage } = require('../utils/cartePersonnage');
const { getEtatJeu } = require('../utils/etatJeu');
const { updateRegistre } = require('./registre');
const jet = require('./jet');
const duel = require('./duel');

const { estMJ } = require('../utils/permissions');
const { lireEntier } = require('../utils/saisie');
const { analyserUrlImage } = require('../utils/urlSure');
const {
  getPersonnageActif,
  getPersonnages,
  setPersonnageActif,
  filtreNaviresDe,
  labelPersonnage,
  crediterOr,
  debiterOr,
  MAX_PERSONNAGES_PAR_JOUEUR
} = require('../utils/personnages');

// Somme des 5 stats autorisée à la création (voir "mj stats-definir"). Ajustable ici sans toucher à la logique.
const BUDGET_STATS_CREATION = 15;

const STATS = ['force', 'escrime', 'tir', 'vitesse', 'constitution'];
const LABELS_STATS = {
  force: 'Force',
  escrime: 'Escrime',
  tir: 'Tir',
  vitesse: 'Vitesse',
  constitution: 'Constitution'
};

// Désigne SUR QUEL personnage d'un joueur porte une commande MJ, maintenant
// qu'un joueur peut en avoir plusieurs.
//
// Renvoie { personnage } en cas de succès, ou { erreur } — un message prêt à
// afficher — si la cible est introuvable ou ambiguë. Refuser explicitement
// l'ambiguïté plutôt que de piocher un personnage au hasard : un /personnage mj
// or qui crédite le mauvais personnage est invisible et pénible à rattraper.
async function resoudreCiblePersonnage(interaction, joueurUser) {
  const personnages = await getPersonnages(joueurUser.id);

  if (personnages.length === 0) {
    return { erreur: `❌ **${joueurUser.username}** n'a pas de personnage validé.` };
  }

  const demande = interaction.options.getString('personnage');
  if (demande) {
    const trouve = personnages.find(p => p._id.toString() === demande)
      || personnages.find(p => p.nomPersonnage.toLowerCase() === demande.toLowerCase());
    if (!trouve) {
      return { erreur: `❌ **${joueurUser.username}** n'a pas de personnage nommé « ${demande} ».` };
    }
    return { personnage: trouve };
  }

  if (personnages.length === 1) return { personnage: personnages[0] };

  return {
    erreur: `❌ **${joueurUser.username}** a plusieurs personnages — précisez lequel via l'option \`personnage\` :\n` +
      personnages.map(p => `• ${labelPersonnage(p)}`).join('\n')
  };
}

// Construit le visuel de la fiche personnage : la carte-image "parchemin" (voir
// utils/cartePersonnage.js) + l'embed minimal qui la porte. Toute la logique de
// grade/navire/arme reste calculée ICI (comme avant le passage à la carte-image)
// pour que le module de rendu n'ait aucune dépendance vers grades.js/Navire —
// il ne fait que dessiner ce qu'on lui donne.
async function construireVisuelPersonnage(personnage) {
  // Rattrapage paresseux : un capitaine déjà en poste avant l'introduction de la
  // promotion automatique (voir navire.js#handleEperonSelect) peut ne pas encore
  // être au grade "Capitaine" — on le corrige à la prochaine consultation de sa fiche.
  // Un personnage peut commander plusieurs navires (pas de plafond). Les navires
  // PNJ (voir models/Navire.js#estPNJ) sont exclus : le "capitaine" y est le MJ
  // créateur, ce n'est pas son personnage qui en profite.
  // Par personnage, et non par joueur : un joueur qui mène un corsaire et un
  // officier de marine ne doit pas voir la flotte de l'un sur la fiche de l'autre.
  const naviresCommandes = await Navire.find({
    ...filtreNaviresDe(personnage),
    estPNJ: { $ne: true },
    estFort: { $ne: true }
  });
  if (naviresCommandes.length > 0 && grades.appliquerPromotionCapitaine(personnage)) {
    await personnage.save();
  }

  const hierarchie = grades.getHierarchie(personnage.affiliation);
  const gradeActuel = hierarchie
    ? grades.getGradeInfo(personnage.affiliation, personnage.grade.palier)
    : null;
  const prochain = hierarchie
    ? hierarchie.find(g => g.palier === personnage.grade.palier + 1) || null
    : null;
  const estMarine = gradeActuel && gradeActuel.salaire !== undefined;
  const gradeLabel = hierarchie ? grades.getLabelAffiche(personnage.affiliation, gradeActuel.palier) : null;
  const prochainLabel = prochain ? grades.getLabelAffiche(personnage.affiliation, prochain.palier) : null;

  const infoArme = personnage.armeType ? gameData.TYPES_ARMES[personnage.armeType] : null;
  const infoArmeSecondaire = personnage.armeSecondaire ? gameData.TYPES_ARMES[personnage.armeSecondaire] : null;

  let texteNavire;
  if (naviresCommandes.length > 0) {
    texteNavire = `${naviresCommandes.map(n => n.nom).join(', ')} (capitaine)`;
  } else if (personnage.navireId) {
    const navireEquipage = await Navire.findById(personnage.navireId);
    texteNavire = navireEquipage ? `${navireEquipage.nom} (équipage)` : 'Aucun';
  } else {
    texteNavire = 'Aucun';
  }

  const image = await genererCartePersonnage({
    personnage, hierarchie, gradeActuel, gradeLabel, prochainLabel, estMarine,
    texteNavire, infoArme, infoArmeSecondaire
  });
  const fichier = new AttachmentBuilder(image, { name: 'personnage.png' });

  const embed = new EmbedBuilder()
    .setColor(0x7a1f1f)
    .setImage('attachment://personnage.png');
  if (personnage.lienFiche) {
    embed.setDescription(`[📜 Fiche complète](${personnage.lienFiche})`);
  }

  return { embed, fichier };
}

// Le propriétaire de la fiche est encodé dans le customId de CHAQUE bouton
// d'action, et revérifié au clic (voir refuserSiPasProprietaire).
//
// Indispensable parce que /personnage voir répond PUBLIQUEMENT : sans cet
// identifiant, les boutons d'une fiche sont cliquables par n'importe qui. Les
// handlers agissant tous sur `interaction.user.id`, un tiers ne pouvait pas
// voler quoi que ce soit — il déclenchait sa PROPRE action (son salaire, son
// jet, sa sortie d'équipage) depuis le message d'autrui, ce qui donnait
// l'illusion d'un vol et permettait surtout de quitter son équipage par mégarde
// en cliquant sur la fiche d'un autre.
function construireBoutonsMenu(cibleUserId, estSoiMeme, estMembreEquipage) {
  if (!estSoiMeme) {
    return [new ActionRowBuilder().addComponents(
      // Seul bouton volontairement ouvert aux autres : c'est tout son objet.
      new ButtonBuilder().setCustomId(`personnage_defier_${cibleUserId}`).setLabel('⚔️ Défier en duel').setStyle(ButtonStyle.Danger)
    )];
  }

  const boutons = [
    new ButtonBuilder().setCustomId(`personnage_salaire_${cibleUserId}`).setLabel('💰 Réclamer salaire').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`personnage_jet_${cibleUserId}`).setLabel('🎲 Faire un jet').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`personnage_transferer_${cibleUserId}`).setLabel('💸 Transférer').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`personnage_duel_${cibleUserId}`).setLabel('⚔️ Défier en duel').setStyle(ButtonStyle.Danger)
  ];

  if (estMembreEquipage) {
    boutons.push(new ButtonBuilder().setCustomId(`personnage_quitterequipage_${cibleUserId}`).setLabel("🚪 Quitter l'équipage").setStyle(ButtonStyle.Secondary));
  }

  return [new ActionRowBuilder().addComponents(boutons)];
}

// Refuse le clic d'un tiers sur les boutons d'une fiche qui n'est pas la sienne.
// Renvoie true si l'interaction a été refusée (l'appelant doit alors s'arrêter).
//
// Les messages publiés AVANT cette correction portent l'ancien customId sans
// identifiant : ils sont refusés eux aussi, avec une consigne claire, plutôt que
// tolérés — sans quoi le trou resterait ouvert tant que ces vieux messages
// traînent dans les salons.
async function refuserSiPasProprietaire(interaction, prefixe) {
  const proprietaireId = interaction.customId.slice(prefixe.length);

  if (!proprietaireId) {
    await interaction.reply({
      content: '❌ Ce menu date d\'une version précédente du bot. Relancez `/personnage voir` pour en ouvrir un nouveau.',
      flags: 64
    });
    return true;
  }
  if (proprietaireId !== interaction.user.id) {
    await interaction.reply({
      content: '❌ Ces boutons sont ceux de la fiche d\'un autre joueur. Utilisez `/personnage voir` pour ouvrir la vôtre.',
      flags: 64
    });
    return true;
  }
  return false;
}

// Ouvre la fenêtre de saisie du montant, une fois la bourse destinataire connue.
// `destinatairePersonnageId` (et non l'userId du compte) est embarqué dans le
// customId : c'est ce qui fige la destination des Pistoles jusqu'à la validation.
function ouvrirModalTransfert(interaction, destinatairePersonnageId) {
  const modal = new ModalBuilder()
    .setCustomId(`personnage_transferermodal_${destinatairePersonnageId}`)
    .setTitle('Transfert de Pistoles');

  const montantInput = new TextInputBuilder()
    .setCustomId('montant')
    .setLabel('Montant à transférer')
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(montantInput));
  return interaction.showModal(modal);
}

// ------------------------------------------------------------------
// 🎭 CHOIX DU PERSONNAGE INCARNÉ
// ------------------------------------------------------------------

async function handleIncarner(interaction) {
  const personnages = await getPersonnages(interaction.user.id);

  if (personnages.length === 0) {
    return interaction.reply({
      content: "❌ Vous n'avez pas encore de personnage validé.",
      flags: 64
    });
  }
  if (personnages.length === 1) {
    return interaction.reply({
      content: `ℹ️ Vous n'avez qu'un personnage : **${personnages[0].nomPersonnage}**. Rien à changer.`,
      flags: 64
    });
  }

  const actif = personnages.find(p => p.actif);
  const select = new StringSelectMenuBuilder()
    .setCustomId('personnage_incarner_select')
    .setPlaceholder('Choisir le personnage à incarner')
    .addOptions(personnages.map(p => ({
      label: labelPersonnage(p).slice(0, 100),
      description: p.metier.slice(0, 100),
      value: p._id.toString(),
      default: actif ? p._id.equals(actif._id) : false
    })));

  return interaction.reply({
    content: 'Quel personnage souhaitez-vous incarner ?',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleIncarnerSelect(interaction) {
  const personnage = await setPersonnageActif(interaction.user.id, interaction.values[0]);
  if (!personnage) {
    // Fiche supprimée par un MJ entre l'ouverture du menu et le clic.
    return interaction.update({ content: "❌ Ce personnage n'existe plus.", components: [] });
  }

  return interaction.update({
    content: `🎭 Vous incarnez désormais **${personnage.nomPersonnage}** (${personnage.affiliation}).\n` +
      'Toutes vos commandes — navire, colonie, duel, bataille — agiront sur lui.',
    components: []
  });
}

// ------------------------------------------------------------------
// 🛡️ ADMINISTRATION MJ (anciennement /personnagemj, /statsmj, /grade, /or)
// ------------------------------------------------------------------

async function handleMJSupprimer(interaction) {
  const joueurUser = interaction.options.getUser('joueur');
  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, joueurUser);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const embed = new EmbedBuilder()
    .setTitle('⚠️ Confirmer la suppression')
    .setColor(0x8B0000)
    .setDescription(
      `Vous êtes sur le point de supprimer **définitivement** la fiche de **${personnage.nomPersonnage}** (<@${joueurUser.id}>).\n` +
      `Cette action est **irréversible** : Pistoles, grade, statistiques et appartenance à un équipage seront perdus.\n` +
      `Les navires dont ce joueur est capitaine ne sont **pas** supprimés (voir \`/navire mj supprimer\` séparément si besoin).`
    );

  const confirmer = new ButtonBuilder().setCustomId(`personnagemj_supprimerconfirme_${personnage._id}`).setLabel('🗑️ Supprimer définitivement').setStyle(ButtonStyle.Danger);
  const annuler = new ButtonBuilder().setCustomId('personnagemj_supprimerannule').setLabel('Annuler').setStyle(ButtonStyle.Secondary);

  return interaction.reply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(confirmer, annuler)], flags: 64 });
}

async function handleMJModifier(interaction) {
  const joueurUser = interaction.options.getUser('joueur');
  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, joueurUser);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const nouvelleAffiliation = interaction.options.getString('affiliation');
  const nom = interaction.options.getString('nom');
  const age = interaction.options.getString('age');
  const metier = interaction.options.getString('metier');
  const faceclaim = interaction.options.getString('faceclaim');
  const image = interaction.options.getString('image');
  const lienFiche = interaction.options.getString('lienfiche');

  if ([nouvelleAffiliation, nom, age, metier, faceclaim, image, lienFiche].every(v => v === null)) {
    return interaction.reply({ content: '❌ Fournissez au moins un champ à modifier.', flags: 64 });
  }
  if (image !== null && !analyserUrlImage(image.trim())) {
    return interaction.reply({ content: "❌ Le lien d'image doit commencer par https:// et viser une adresse publique.", flags: 64 });
  }
  if (lienFiche !== null && !lienFiche.startsWith('http')) {
    return interaction.reply({ content: '❌ Le lien de fiche doit commencer par http.', flags: 64 });
  }

  const changements = [];

  if (nom !== null && nom.trim() !== personnage.nomPersonnage) {
    changements.push(`Nom : **${personnage.nomPersonnage}** → **${nom.trim()}**`);
    personnage.nomPersonnage = nom.trim();
  }
  if (age !== null && age.trim() !== personnage.age) {
    changements.push(`Âge : ${personnage.age} → ${age.trim()}`);
    personnage.age = age.trim();
  }
  if (metier !== null && metier.trim() !== personnage.metier) {
    changements.push(`Métier : ${personnage.metier} → ${metier.trim()}`);
    personnage.metier = metier.trim();
  }
  if (faceclaim !== null && faceclaim.trim() !== personnage.faceclaim) {
    changements.push(`Faceclaim : ${personnage.faceclaim} → ${faceclaim.trim()}`);
    personnage.faceclaim = faceclaim.trim();
  }
  if (image !== null && image.trim() !== personnage.image) {
    changements.push('Image (portrait) mise à jour');
    personnage.image = image.trim();
  }
  if (lienFiche !== null && lienFiche.trim() !== personnage.lienFiche) {
    changements.push('Lien de fiche mis à jour');
    personnage.lienFiche = lienFiche.trim();
  }
  // Défection : la hiérarchie de grade (marine/pirate/aucune) dépend de
  // l'affiliation (voir config/grades.js#FACTION_VERS_HIERARCHIE) — un
  // ancien palier remis dans une autre hiérarchie n'a plus le même sens
  // (ex. palier 7 = Amiral chez la marine, inexistant chez les pirates).
  // On repart au palier 1 pour éviter un grade incohérent ou un ancien
  // rang qui "reviendrait" si le personnage fait défection en sens inverse.
  if (nouvelleAffiliation !== null && nouvelleAffiliation !== personnage.affiliation) {
    changements.push(`Affiliation : **${personnage.affiliation}** → **${nouvelleAffiliation}** (grade remis à zéro)`);
    personnage.affiliation = nouvelleAffiliation;
    personnage.grade.palier = 1;
  }

  if (changements.length === 0) {
    return interaction.reply({ content: 'ℹ️ Aucun changement (valeurs identiques aux actuelles).', flags: 64 });
  }

  await personnage.save();
  await updateRegistre(interaction.client);

  return interaction.reply(`✅ Fiche de <@${joueurUser.id}> mise à jour :\n${changements.join('\n')}`);
}

async function handleMJOr(interaction) {
  const joueurUser = interaction.options.getUser('joueur');
  const montant = interaction.options.getInteger('montant');

  if (montant === 0) {
    return interaction.reply({ content: '❌ Le montant ne peut pas être nul.', flags: 64 });
  }

  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, joueurUser);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  // Mouvement atomique (voir utils/personnages.js) : un retrait MJ peut tomber
  // pile pendant une dépense du joueur, un don pendant les revenus coloniaux.
  if (montant < 0) {
    if (!await debiterOr(personnage, -montant)) {
      return interaction.reply({
        content: `❌ ${personnage.nomPersonnage} n'a que ${personnage.or} Pistoles, impossible d'en retirer ${-montant}.`,
        flags: 64
      });
    }
  } else {
    await crediterOr(personnage, montant);
  }

  const embed = new EmbedBuilder()
    .setTitle(montant > 0 ? '🪙 Pistoles données' : '🪙 Pistoles retirées')
    .setColor(0xC9A24B)
    .setDescription(
      montant > 0
        ? `**${montant} Pistoles** ont été données à **${personnage.nomPersonnage}**.`
        : `**${-montant} Pistoles** ont été retirées à **${personnage.nomPersonnage}**.`
    )
    .addFields({ name: 'Nouveau solde', value: `${personnage.or} Pistoles` });

  return interaction.reply({ embeds: [embed] });
}

async function handleMJGrade(interaction) {
  const cible = interaction.options.getUser('joueur');
  const delta = interaction.options.getInteger('delta');

  if (delta === 0) {
    return interaction.reply({ content: '❌ Le delta ne peut pas être nul.', flags: 64 });
  }

  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, cible);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const hierarchie = grades.getHierarchie(personnage.affiliation);
  if (!hierarchie) {
    return interaction.reply({
      content: `❌ La faction **${personnage.affiliation}** n'a pas de système de grade.`,
      flags: 64
    });
  }

  const palierMin = hierarchie[0].palier;
  const palierMax = hierarchie[hierarchie.length - 1].palier;
  const nouveauPalier = personnage.grade.palier + delta;

  if (nouveauPalier > palierMax) {
    return interaction.reply({ content: `❌ ${personnage.nomPersonnage} est déjà au grade maximum.`, flags: 64 });
  }
  if (nouveauPalier < palierMin) {
    return interaction.reply({ content: `❌ ${personnage.nomPersonnage} est déjà au grade minimum.`, flags: 64 });
  }

  const ancienLabel = grades.getLabelAffiche(personnage.affiliation, personnage.grade.palier);
  personnage.grade.palier = nouveauPalier;
  await personnage.save();
  const nouveauLabel = grades.getLabelAffiche(personnage.affiliation, nouveauPalier);

  const embed = new EmbedBuilder()
    .setTitle(delta > 0 ? '⬆️ Promotion' : '⬇️ Rétrogradation')
    .setColor(0xC9A24B)
    .setDescription(`**${personnage.nomPersonnage}** passe de **${ancienLabel}** à **${nouveauLabel}**.`);

  return interaction.reply({ embeds: [embed] });
}

async function handleMJStatsDefinir(interaction) {
  const cible = interaction.options.getUser('joueur');
  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, cible);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const valeurs = {};
  let somme = 0;
  for (const stat of STATS) {
    const v = interaction.options.getInteger(stat);
    valeurs[stat] = v;
    somme += v;
  }

  if (somme > BUDGET_STATS_CREATION) {
    return interaction.reply({
      content: `❌ La somme des statistiques (${somme}) dépasse le budget de création (${BUDGET_STATS_CREATION}).`,
      flags: 64
    });
  }

  for (const stat of STATS) {
    personnage.stats[stat] = valeurs[stat];
  }
  await personnage.save();

  const detail = STATS.map(s => `${LABELS_STATS[s]}: ${valeurs[s]}`).join(' · ');
  return interaction.reply(
    `✅ Statistiques de **${personnage.nomPersonnage}** définies (somme ${somme}/${BUDGET_STATS_CREATION}) : ${detail}`
  );
}

async function handleMJStatsModifier(interaction) {
  const cible = interaction.options.getUser('joueur');
  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, cible);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const stat = interaction.options.getString('stat');
  const delta = interaction.options.getInteger('delta');

  const ancienne = personnage.stats[stat];
  const nouvelle = Math.min(10, Math.max(0, ancienne + delta));
  personnage.stats[stat] = nouvelle;
  await personnage.save();

  return interaction.reply(`✅ ${LABELS_STATS[stat]} de **${personnage.nomPersonnage}** : ${ancienne} → ${nouvelle}.`);
}

async function handleMJArmeDefinir(interaction) {
  const cible = interaction.options.getUser('joueur');
  const { personnage, erreur } = await resoudreCiblePersonnage(interaction, cible);
  if (erreur) {
    return interaction.reply({ content: erreur, flags: 64 });
  }

  const type = interaction.options.getString('type');
  const secondaire = interaction.options.getString('secondaire');
  personnage.armeType = type;
  // Seul le Pistolet peut avoir une arme de secours (voir
  // models/Personnage.js#armeSecondaire) — ignorée/effacée pour tout autre
  // type, pour ne jamais laisser une valeur périmée si l'arme change ensuite.
  personnage.armeSecondaire = type === 'pistolet' ? secondaire : null;
  await personnage.save();

  const info = gameData.TYPES_ARMES[type];
  const infoSecondaire = personnage.armeSecondaire ? gameData.TYPES_ARMES[personnage.armeSecondaire] : null;
  const suffixe = infoSecondaire ? ` (+ ${infoSecondaire.emoji} ${infoSecondaire.label} en secours après le tir)` : '';
  return interaction.reply(`✅ Arme de **${personnage.nomPersonnage}** définie : ${info.emoji} ${info.label}${suffixe}.`);
}

async function handleMJSupprimerConfirmeButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [], embeds: [] });
  }

  const personnageId = interaction.customId.replace('personnagemj_supprimerconfirme_', '');
  const personnage = await Personnage.findById(personnageId);
  if (!personnage) {
    return interaction.update({ content: '❌ Ce personnage a déjà été supprimé.', components: [], embeds: [] });
  }

  // Nettoyage des références qui pointent vers ce personnage — même principe
  // que /navire mj supprimer : évite une demande d'équipage/un duel qui reste
  // bloqué sur une fiche qui n'existe plus, et vacate un poste de gouverneur
  // que ce personnage occupait (voir colonie.js#handleGouverneurMJVacantButton).
  //
  // Tous ces nettoyages ciblent le PERSONNAGE et non son joueur : filtrer par
  // userId annulerait aussi les duels, demandes et gouvernorats de son AUTRE
  // personnage, qui n'est pas concerné par cette suppression.
  await DemandeEquipage.deleteMany({ candidatPersonnageId: personnage._id, statut: 'attente' });
  await Duel.deleteMany({
    statut: { $in: ['attente', 'en_cours'] },
    $or: [{ 'joueurA.personnageId': personnage._id }, { 'joueurB.personnageId': personnage._id }]
  });
  await Colonie.updateMany(
    { gouverneurPersonnageId: personnage._id },
    { gouverneurId: null, gouverneurPersonnageId: null }
  );

  // Ses navires sont volontairement conservés tels quels, capitainePersonnageId
  // compris : ils pointent alors vers une fiche supprimée, ce que
  // getPersonnageProprietaire traduit par « ce capitaine n'a plus de personnage
  // validé » — exactement le comportement d'avant le multi-personnage. Un MJ les
  // réattribue via /navire mj transferer, ou les supprime séparément.
  await Personnage.deleteOne({ _id: personnage._id });

  // Si le joueur mène un autre personnage, il doit en incarner un : supprimer
  // l'actif laisserait sinon getPersonnageActif sans candidat marqué.
  const restants = await getPersonnages(personnage.userId);
  if (restants.length > 0 && !restants.some(p => p.actif)) {
    await setPersonnageActif(personnage.userId, restants[0]._id);
  }

  return interaction.update({
    content: `🗑️ La fiche de **${personnage.nomPersonnage}** (<@${personnage.userId}>) a été supprimée définitivement.`,
    embeds: [],
    components: []
  });
}

async function handleMJSupprimerAnnuleButton(interaction) {
  return interaction.update({ content: '❌ Suppression annulée.', embeds: [], components: [] });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('personnage')
    .setDescription('Afficher et gérer un personnage')
    .addSubcommand(sub =>
      sub.setName('voir')
        .setDescription("Afficher la fiche d'un personnage")
        .addUserOption(opt =>
          opt.setName('joueur')
            .setDescription('Le joueur dont vous voulez voir la fiche (par défaut : vous)')
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName('incarner')
        .setDescription('Choisir lequel de vos personnages vous incarnez (toutes les commandes agiront sur lui)')
    )
    .addSubcommandGroup(group =>
      group.setName('mj')
        .setDescription('(MJ) Administration des personnages')
        .addSubcommand(sub =>
          sub.setName('supprimer')
            .setDescription('Supprimer définitivement la fiche validée d\'un joueur (irréversible, demande confirmation)')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur dont la fiche doit être supprimée').setRequired(true))
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
        .addSubcommand(sub =>
          sub.setName('modifier')
            .setDescription('Corriger une fiche déjà validée, ou faire défection (changement d\'affiliation)')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
            .addStringOption(opt =>
              opt.setName('affiliation').setDescription('Nouvelle affiliation (défection — remet le grade à zéro)').setRequired(false)
                .addChoices(
                  { name: 'Empire Britannique', value: 'Empire Britannique' },
                  { name: 'Empire Espagnol', value: 'Empire Espagnol' },
                  { name: 'Empire Portugais', value: 'Empire Portugais' },
                  { name: 'Pirate', value: 'Pirate' },
                  { name: 'Marchand', value: 'Marchand' },
                  { name: 'Autre', value: 'Autre' }
                )
            )
            .addStringOption(opt => opt.setName('nom').setDescription('Nouveau nom du personnage').setRequired(false))
            .addStringOption(opt => opt.setName('age').setDescription('Nouvel âge').setRequired(false))
            .addStringOption(opt => opt.setName('metier').setDescription('Nouveau métier').setRequired(false))
            .addStringOption(opt => opt.setName('faceclaim').setDescription('Nouveau faceclaim').setRequired(false))
            .addStringOption(opt => opt.setName('image').setDescription("Nouveau lien d'image (portrait)").setRequired(false))
            .addStringOption(opt => opt.setName('lienfiche').setDescription('Nouveau lien de fiche').setRequired(false))
        )
        .addSubcommand(sub =>
          sub.setName('or')
            .setDescription('Ajuster les Pistoles d\'un joueur')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addIntegerOption(opt => opt.setName('montant').setDescription('Montant (négatif pour retirer)').setRequired(true))
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
        .addSubcommand(sub =>
          sub.setName('grade')
            .setDescription('Changer le grade d\'un personnage')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addIntegerOption(opt =>
              opt.setName('delta').setDescription('Paliers à monter (positif) ou descendre (négatif)').setRequired(true)
            )
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
        .addSubcommand(sub =>
          sub.setName('stats-definir')
            .setDescription('Définir les 5 statistiques d\'un personnage (écrase les valeurs actuelles)')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addIntegerOption(opt => opt.setName('force').setDescription('Force (0-10)').setRequired(true).setMinValue(0).setMaxValue(10))
            .addIntegerOption(opt => opt.setName('escrime').setDescription('Escrime (0-10)').setRequired(true).setMinValue(0).setMaxValue(10))
            .addIntegerOption(opt => opt.setName('tir').setDescription('Tir (0-10)').setRequired(true).setMinValue(0).setMaxValue(10))
            .addIntegerOption(opt => opt.setName('vitesse').setDescription('Vitesse (0-10)').setRequired(true).setMinValue(0).setMaxValue(10))
            .addIntegerOption(opt => opt.setName('constitution').setDescription('Constitution (0-10)').setRequired(true).setMinValue(0).setMaxValue(10))
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
        .addSubcommand(sub =>
          sub.setName('stats-modifier')
            .setDescription('Modifier une statistique d\'un personnage (delta libre, clampé 0-10)')
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addStringOption(opt =>
              opt.setName('stat').setDescription('Statistique à modifier').setRequired(true)
                .addChoices(
                  { name: 'Force', value: 'force' },
                  { name: 'Escrime', value: 'escrime' },
                  { name: 'Tir', value: 'tir' },
                  { name: 'Vitesse', value: 'vitesse' },
                  { name: 'Constitution', value: 'constitution' }
                )
            )
            .addIntegerOption(opt => opt.setName('delta').setDescription('Variation (peut être négative)').setRequired(true))
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
        .addSubcommand(sub =>
          sub.setName('arme-definir')
            .setDescription("Définir le type d'arme d'un personnage (bretteur/pistolet)")
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur ciblé').setRequired(true))
            .addStringOption(opt =>
              opt.setName('type').setDescription("Type d'arme").setRequired(true)
                .addChoices(
                  ...Object.entries(gameData.TYPES_ARMES).map(([value, info]) => ({ name: info.label, value }))
                )
            )
            .addStringOption(opt =>
              opt.setName('secondaire').setDescription('Arme de secours si Pistolet, reprise après le tir au lieu de la Crosse (facultatif)').setRequired(false)
                .addChoices(
                  { name: 'Épée', value: 'epee' },
                  { name: 'Dague', value: 'dague' },
                  { name: 'Hache', value: 'hache' }
                )
            )
            .addStringOption(opt => opt.setName('personnage').setDescription("Lequel de ses personnages (requis seulement s'il en a plusieurs)").setRequired(false).setAutocomplete(true))
        )
    ),

  async execute(interaction) {
    const groupe = interaction.options.getSubcommandGroup(false);

    if (groupe === 'mj') {
      if (!estMJ(interaction)) {
        return interaction.reply({ content: '❌ Commande réservée au rôle MJ.', flags: 64 });
      }

      const sousMJ = interaction.options.getSubcommand();
      if (sousMJ === 'supprimer') return handleMJSupprimer(interaction);
      if (sousMJ === 'modifier') return handleMJModifier(interaction);
      if (sousMJ === 'or') return handleMJOr(interaction);
      if (sousMJ === 'grade') return handleMJGrade(interaction);
      if (sousMJ === 'stats-definir') return handleMJStatsDefinir(interaction);
      if (sousMJ === 'stats-modifier') return handleMJStatsModifier(interaction);
      if (sousMJ === 'arme-definir') return handleMJArmeDefinir(interaction);
      return;
    }

    if (interaction.options.getSubcommand() === 'incarner') return handleIncarner(interaction);

    // sous === 'voir'
    const cible = interaction.options.getUser('joueur') || interaction.user;
    const estSoiMeme = cible.id === interaction.user.id;

    // La fiche montrée est celle du personnage INCARNÉ par la cible : c'est celui
    // avec lequel elle joue en ce moment, donc celui qu'on veut consulter ou
    // défier. Les autres sont listés en pied d'embed pour rester visibles.
    const personnage = await getPersonnageActif(cible.id);

    if (!personnage) {
      return interaction.reply({
        content: estSoiMeme
          ? "❌ Vous n'avez pas encore de personnage validé. Passez par le système de réservation/ticket fiche d'abord."
          : `❌ **${cible.username}** n'a pas de personnage validé.`,
        flags: 64
      });
    }

    // La génération de la carte (chargement du template + fetch du portrait
    // externe) peut dépasser les 3 secondes que Discord accorde avant qu'un
    // /personnage voir reçoive un "Unknown interaction" (jeton expiré, voir
    // DiscordAPIError 10062) — on defer AVANT ce travail pour disposer de 15
    // minutes au lieu de 3 secondes. Fait seulement ici, une fois le cas
    // rapide "pas de personnage" (reply immédiat, éphémère) écarté.
    await interaction.deferReply();

    const { embed, fichier } = await construireVisuelPersonnage(personnage);
    const autres = (await getPersonnages(cible.id)).filter(p => !p._id.equals(personnage._id));
    if (autres.length > 0) {
      embed.setFooter({
        text: estSoiMeme
          ? `Autre(s) personnage(s) : ${autres.map(p => p.nomPersonnage).join(', ')} — /personnage incarner pour changer`
          : `Autre(s) personnage(s) de ce joueur : ${autres.map(p => p.nomPersonnage).join(', ')}`
      });
    }

    return interaction.editReply({
      embeds: [embed],
      files: [fichier],
      components: construireBoutonsMenu(cible.id, estSoiMeme, Boolean(personnage.navireId))
    });
  },

  handleIncarnerSelect,

  // Autocomplétion de l'option `personnage` des sous-commandes MJ : propose les
  // personnages du joueur DÉJÀ choisi dans l'option `joueur`, ce qui évite au MJ
  // d'avoir à connaître les noms par cœur.
  async autocomplete(interaction) {
    const joueur = interaction.options.getUser('joueur');
    if (!joueur) return interaction.respond([]);

    const saisie = (interaction.options.getFocused() || '').toLowerCase();
    const personnages = await getPersonnages(joueur.id);

    return interaction.respond(
      personnages
        .filter(p => p.nomPersonnage.toLowerCase().includes(saisie))
        .slice(0, 25) // plafond imposé par Discord
        .map(p => ({ name: labelPersonnage(p).slice(0, 100), value: p.nomPersonnage }))
    );
  },

  handleMJSupprimerConfirmeButton,
  handleMJSupprimerAnnuleButton,

  // ------------------------------------------------------------------
  // 💰 SALAIRE
  // ------------------------------------------------------------------

  async handleSalaireButton(interaction) {
    if (await refuserSiPasProprietaire(interaction, 'personnage_salaire_')) return;
    const personnage = await getPersonnageActif(interaction.user.id);
    if (!personnage) {
      return interaction.reply({ content: "❌ Vous n'avez pas encore de personnage validé.", flags: 64 });
    }

    const gradeInfo = grades.getGradeInfo(personnage.affiliation, personnage.grade.palier);
    if (!gradeInfo || gradeInfo.salaire === undefined) {
      return interaction.reply({
        content: '❌ Votre faction ne perçoit pas de salaire passif (réservé aux affiliations impériales).',
        flags: 64
      });
    }

    const etat = await getEtatJeu();

    // Verrou de tour et versement dans UNE SEULE opération Mongo.
    //
    // Le versement passe en $inc (comme tous les mouvements d'or, voir
    // utils/personnages.js) — mais $inc n'est pas idempotent : sans ce filtre
    // `dernierTourSalaireReclame < tourActuel` évalué par Mongo AU MOMENT de
    // l'écriture, un double-clic verrait deux fois le tour non réclamé et
    // paierait deux salaires. C'est exactement le piège que l'ancien code
    // évitait par accident (deux $set écrivant la même valeur) : le filtre le
    // referme pour de bon.
    // Le `$exists: false` n'est PAS décoratif : en Mongo, `$lt` ne matche jamais
    // un champ ABSENT du document stocké. Le `default: 0` du schéma ne couvre que
    // les documents créés depuis l'ajout du champ — une fiche plus ancienne n'a
    // pas la clé en base, et sans cette branche elle ne pourrait plus JAMAIS
    // toucher de salaire (alors qu'elle le pouvait avant, `undefined >= tour`
    // étant faux côté Node). Même précaution que migrerIndexMultiPersonnage pour
    // le champ `actif`.
    const misAJour = await Personnage.findOneAndUpdate(
      {
        _id: personnage._id,
        $or: [
          { dernierTourSalaireReclame: { $lt: etat.tourActuel } },
          { dernierTourSalaireReclame: { $exists: false } }
        ]
      },
      { $inc: { or: gradeInfo.salaire }, $set: { dernierTourSalaireReclame: etat.tourActuel } },
      { new: true }
    );

    if (!misAJour) {
      return interaction.reply({
        content: `❌ Vous avez déjà réclamé votre salaire pour le tour **${etat.tourActuel}**. Revenez au prochain tour.`,
        flags: 64
      });
    }

    const embed = new EmbedBuilder()
      .setTitle('💰 Salaire réclamé')
      .setColor(0xC9A24B)
      .setDescription(`**${misAJour.nomPersonnage}** (${gradeInfo.label}) a touché **${gradeInfo.salaire} Pistoles** pour le tour ${etat.tourActuel}.`)
      .addFields({ name: 'Nouveau solde', value: `${misAJour.or} Pistoles`, inline: true });

    return interaction.reply({ embeds: [embed] });
  },

  // ------------------------------------------------------------------
  // 🎲 JET
  // ------------------------------------------------------------------

  async handleJetButton(interaction) {
    if (await refuserSiPasProprietaire(interaction, 'personnage_jet_')) return;
    const select = new StringSelectMenuBuilder()
      .setCustomId('personnage_jetstat_select')
      .setPlaceholder('Choisissez la statistique')
      .addOptions(Object.entries(jet.LABELS_STATS).map(([value, label]) => ({ label, value })));

    return interaction.reply({
      content: 'Choisissez la statistique à utiliser pour ce jet :',
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  async handleJetStatSelect(interaction) {
    const stat = interaction.values[0];

    const modal = new ModalBuilder()
      .setCustomId(`personnage_jetmodal_${stat}`)
      .setTitle(`Jet de ${jet.LABELS_STATS[stat]}`);

    const difficulteInput = new TextInputBuilder()
      .setCustomId('difficulte')
      .setLabel('Difficulté (DD) — laisser vide si jet opposé')
      .setStyle(TextInputStyle.Short)
      .setRequired(false);

    modal.addComponents(new ActionRowBuilder().addComponents(difficulteInput));
    return interaction.showModal(modal);
  },

  async handleJetModalSubmit(interaction) {
    const stat = interaction.customId.replace('personnage_jetmodal_', '');
    const brut = interaction.fields.getTextInputValue('difficulte').trim();
    const difficulte = brut === '' ? null : lireEntier(brut, { negatif: true });

    if (brut !== '' && Number.isNaN(difficulte)) {
      return interaction.reply({ content: '❌ La difficulté doit être un nombre entier (ou vide).', flags: 64 });
    }

    const personnage = await getPersonnageActif(interaction.user.id);
    if (!personnage) {
      return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
    }

    return interaction.reply({ embeds: [jet.construireResultatJet(personnage, stat, difficulte)] });
  },

  // ------------------------------------------------------------------
  // 💸 TRANSFERT
  // ------------------------------------------------------------------

  async handleTransfererButton(interaction) {
    if (await refuserSiPasProprietaire(interaction, 'personnage_transferer_')) return;
    const select = new UserSelectMenuBuilder()
      .setCustomId('personnage_transfererdest_select')
      .setPlaceholder('Choisissez le destinataire')
      .setMinValues(1)
      .setMaxValues(1);

    return interaction.reply({
      content: 'Choisissez le joueur à qui transférer des Pistoles :',
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  async handleTransfererDestSelect(interaction) {
    const destinataireId = interaction.values[0];

    if (destinataireId === interaction.user.id) {
      return interaction.update({ content: '❌ Vous ne pouvez pas vous transférer des Pistoles à vous-même.', components: [] });
    }

    // Un joueur peut mener plusieurs personnages : un menu Discord ne sait
    // désigner qu'un COMPTE, pas la bourse visée. Quand le destinataire en a
    // plusieurs, on demande donc explicitement LAQUELLE créditer plutôt que de
    // supposer « celui qu'il incarne en ce moment » — cette supposition rendait
    // la destination des Pistoles dépendante d'un choix que l'expéditeur ne voit
    // pas, et modifiable par le destinataire entre l'envoi et la validation.
    const cibles = await getPersonnages(destinataireId);
    if (cibles.length === 0) {
      return interaction.update({ content: "❌ Ce joueur n'a pas de personnage validé.", components: [] });
    }
    if (cibles.length > 1) {
      const select = new StringSelectMenuBuilder()
        .setCustomId(`personnage_transfererperso_${destinataireId}`)
        .setPlaceholder('Quel personnage créditer ?')
        .addOptions(cibles.map(p => ({
          label: labelPersonnage(p).slice(0, 100),
          description: p.metier.slice(0, 100),
          value: p._id.toString()
        })));

      return interaction.update({
        content: `<@${destinataireId}> mène plusieurs personnages — lequel créditer ?`,
        components: [new ActionRowBuilder().addComponents(select)]
      });
    }

    return ouvrirModalTransfert(interaction, cibles[0]._id.toString());
  },

  // Destinataire à plusieurs personnages : la bourse a été choisie explicitement.
  async handleTransfererPersoSelect(interaction) {
    return ouvrirModalTransfert(interaction, interaction.values[0]);
  },

  // Le customId porte désormais l'_id du PERSONNAGE destinataire (et non plus
  // l'userId du compte) : la bourse créditée est celle qui a été explicitement
  // désignée, elle ne peut plus changer entre l'ouverture du modal et sa validation.
  async handleTransfererModalSubmit(interaction) {
    const destinatairePersonnageId = interaction.customId.replace('personnage_transferermodal_', '');
    const brut = interaction.fields.getTextInputValue('montant').trim();
    const montant = lireEntier(brut);

    if (Number.isNaN(montant) || montant <= 0) {
      return interaction.reply({ content: '❌ Le montant doit être un nombre entier positif.', flags: 64 });
    }

    const expediteur = await getPersonnageActif(interaction.user.id);
    if (!expediteur) {
      return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
    }

    const destinataire = await Personnage.findById(destinatairePersonnageId);
    if (!destinataire) {
      return interaction.reply({ content: "❌ Ce personnage n'existe plus.", flags: 64 });
    }
    // Un joueur pourrait viser son propre autre personnage : les deux bourses
    // sont bien distinctes, mais le transfert n'aurait aucun sens de jeu.
    if (destinataire._id.equals(expediteur._id)) {
      return interaction.reply({ content: '❌ Vous ne pouvez pas vous transférer des Pistoles à vous-même.', flags: 64 });
    }

    // Débit atomique d'abord : tant qu'il n'est pas acquis, rien n'est crédité —
    // sans quoi un solde devenu insuffisant entre-temps créerait des Pistoles.
    if (!await debiterOr(expediteur, montant)) {
      return interaction.reply({
        content: `❌ Solde insuffisant. Vous avez ${expediteur.or} Pistoles, il vous en faut ${montant}.`,
        flags: 64
      });
    }
    await crediterOr(destinataire, montant);

    const embed = new EmbedBuilder()
      .setTitle('💸 Transfert effectué')
      .setColor(0xC9A24B)
      .setDescription(`**${expediteur.nomPersonnage}** a transféré **${montant} Pistoles** à **${destinataire.nomPersonnage}**.`)
      .addFields(
        { name: `Solde de ${expediteur.nomPersonnage}`, value: `${expediteur.or} Pistoles`, inline: true },
        { name: `Solde de ${destinataire.nomPersonnage}`, value: `${destinataire.or} Pistoles`, inline: true }
      );

    return interaction.reply({ embeds: [embed] });
  },

  // ------------------------------------------------------------------
  // ⚔️ DUEL
  // ------------------------------------------------------------------

  async handleDuelButton(interaction) {
    if (await refuserSiPasProprietaire(interaction, 'personnage_duel_')) return;
    // On ne propose QUE les joueurs (rôle JOUEUR_ROLE_ID, attribué à la
    // validation de fiche — voir commands/ticket.js). Un UserSelectMenu Discord
    // ne sait pas filtrer par rôle : on construit donc un menu à partir des
    // membres qui ont ce rôle. fetch() peuple le cache pour que role.members
    // soit complet (sans lui, on ne verrait que les membres déjà en cache).
    await interaction.guild.members.fetch();
    const role = interaction.guild.roles.cache.get(process.env.JOUEUR_ROLE_ID)
      || await interaction.guild.roles.fetch(process.env.JOUEUR_ROLE_ID);
    if (!role) {
      return interaction.reply({ content: '❌ Rôle joueur introuvable — prévenez un MJ.', flags: 64 });
    }

    const adversaires = [...role.members.values()]
      .filter(m => m.id !== interaction.user.id && !m.user.bot)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    if (adversaires.length === 0) {
      return interaction.reply({ content: '❌ Aucun autre joueur à défier pour le moment.', flags: 64 });
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId('personnage_duelcible_select')
      .setPlaceholder('Choisissez votre adversaire')
      // 25 options max par menu Discord — au-delà, on tronque (cas peu probable
      // sur un serveur RP ; l'alternative serait une recherche par nom).
      .addOptions(adversaires.slice(0, 25).map(m => ({ label: m.displayName.slice(0, 100), value: m.id })));

    return interaction.reply({
      content: 'Choisissez le joueur à défier en duel :',
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  async handleDuelCibleSelect(interaction) {
    const adversaireUser = await interaction.client.users.fetch(interaction.values[0]);

    const resultat = await duel.creerDefi(interaction, adversaireUser);
    if (!resultat.ok) {
      return interaction.update({ content: resultat.message, components: [] });
    }

    await interaction.update({ content: `✅ Défi envoyé à <@${adversaireUser.id}> !`, components: [] });
    const message = duel.construireMessageDefi(resultat.duel, resultat.defieur, adversaireUser.id);
    return interaction.channel.send(message);
  },

  async handleDefierDirectButton(interaction) {
    const adversaireUserId = interaction.customId.replace('personnage_defier_', '');
    const adversaireUser = await interaction.client.users.fetch(adversaireUserId);

    const resultat = await duel.creerDefi(interaction, adversaireUser);
    if (!resultat.ok) {
      return interaction.reply({ content: resultat.message, flags: 64 });
    }

    return interaction.reply(duel.construireMessageDefi(resultat.duel, resultat.defieur, adversaireUser.id));
  }
};
