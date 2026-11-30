// commands/marche.js
// Consultation et commerce sur les marchés des colonies PNJ (voir
// models/MarchePNJ.js) : /marche affiche les cours de tous les marchés, un
// menu permet d'ouvrir un marché précis et d'y acheter (payé en Pistoles personnelles,
// chargé dans la cale d'un de ses navires) ou d'y vendre (depuis la cale,
// racheté à cours × MARGE_RACHAT). Le but du système : pousser au commerce —
// acheter une denrée là où elle est bradée, la revendre au port où elle
// manque. Administration des marchés (création, refresh des cours,
// pénuries/surplus) : sous-commandes "mj" (voir handleMJCreer/handleMJSupprimer/handleMJEvenement).
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const MarchePNJ = require('../models/MarchePNJ');
const Navire = require('../models/Navire');
const Personnage = require('../models/Personnage');
const gameData = require('../config/gameData');
const navires = require('../utils/navires');
const { listeRessources, infoRessource, prixRachat, regenererPrix } = require('../utils/marche');

const { estMJ } = require('../utils/permissions');
const { trouverParNom } = require('../utils/recherche');
const { getPersonnageActif, getPersonnageProprietaire, filtreNaviresDe, crediterOr, debiterOr } = require('../utils/personnages');
const { lireEntier } = require('../utils/saisie');

const MAX_LONGUEUR_NOM_MARCHE = 60;
const CHOIX_RESSOURCES = listeRessources().map(r => ({ name: `${r.emoji} ${r.label}`, value: r.cle }));
const CHOIX_FACTIONS = gameData.FACTIONS.map(f => ({ name: f, value: f }));

const EMOJI_EVENEMENT = { penurie: ' — 📈 **PÉNURIE**', surplus: ' — 📉 surplus' };

// Une ligne de cours : "🪵 Bois : 8 Pistoles (rachat 6) — 📈 PÉNURIE"
function ligneCours(marche, r) {
  const cours = marche.prix.get(r.cle);
  if (cours === undefined) return null;
  const evenement = marche.evenements.get(r.cle);
  return `${r.emoji} ${r.label} : **${cours}** Pistoles (rachat ${prixRachat(cours)})${EMOJI_EVENEMENT[evenement] || ''}`;
}

// Embed d'aperçu de TOUS les marchés (réutilisé par les sous-commandes "mj" pour leurs récaps).
function construireEmbedApercu(marches) {
  return new EmbedBuilder()
    .setTitle('⚖️ Cours des marchés PNJ')
    .setColor(0xC9A227)
    .setDescription('Les cours varient d\'un port à l\'autre — achetez où c\'est bradé, revendez où ça manque.')
    .addFields(marches.slice(0, 25).map(m => ({
      name: `🏛️ ${m.nom} (${m.faction})`,
      value: listeRessources().map(r => ligneCours(m, r)).filter(Boolean).join('\n') || 'Cours non établis (refresh MJ requis)',
      inline: true
    })));
}

// Vue détaillée d'un marché + boutons Acheter/Vendre. La faction est affichée
// ici : commerce ouvert à tous, mais SEUL le recrutement d'équipage y est
// réservé à cette faction (voir models/MarchePNJ.js#faction,
// commands/navire.js#appliquerRecrutementPNJ) — mieux vaut que ce soit visible
// avant même d'essayer.
function construireVueMarche(marche) {
  const embed = new EmbedBuilder()
    .setTitle(`🏛️ Marché de ${marche.nom}`)
    .setColor(0xC9A227)
    .setDescription(listeRessources().map(r => ligneCours(marche, r)).filter(Boolean).join('\n') || 'Cours non établis (refresh MJ requis)')
    .addFields({ name: 'Faction (recrutement réservé)', value: marche.faction, inline: true })
    .setFooter({ text: 'Cours = prix d\'achat · le marché rachète à 85% de son cours · stock illimité (colonie PNJ)' });

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`marche_acheter_${marche._id}`).setLabel('🛒 Acheter').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`marche_vendre_${marche._id}`).setLabel('💰 Vendre').setStyle(ButtonStyle.Success)
  );
  return { embeds: [embed], components: [boutons] };
}

function construireComposantsApercu(marches) {
  const select = new StringSelectMenuBuilder()
    .setCustomId('marche_voir')
    .setPlaceholder('Ouvrir un marché pour y commercer...')
    .addOptions(marches.slice(0, 25).map(m => ({ label: m.nom, value: m._id.toString() })));

  const refreshMJ = new ButtonBuilder().setCustomId('marche_refreshmj').setLabel('🔄 Refresh général (MJ)').setStyle(ButtonStyle.Danger);

  return [new ActionRowBuilder().addComponents(select), new ActionRowBuilder().addComponents(refreshMJ)];
}

// ------------------------------------------------------------------
// 🛡️ ADMINISTRATION MJ (anciennement /marchemj) — creer/supprimer/evenement.
// ------------------------------------------------------------------

async function handleMJCreer(interaction) {
  const nom = interaction.options.getString('nom').trim();
  const faction = interaction.options.getString('faction');
  if (!nom || nom.length > MAX_LONGUEUR_NOM_MARCHE) {
    return interaction.reply({ content: `❌ Nom invalide (1 à ${MAX_LONGUEUR_NOM_MARCHE} caractères).`, flags: 64 });
  }
  const existant = await trouverParNom(MarchePNJ, nom);
  if (existant) {
    return interaction.reply({ content: `❌ Un marché nommé **${existant.nom}** existe déjà.`, flags: 64 });
  }

  const marche = new MarchePNJ({ nom, faction });
  regenererPrix(marche);
  await marche.save();

  return interaction.reply({ content: `✅ Marché de **${nom}** ouvert (faction **${faction}**) — cours générés.`, ...construireVueMarche(marche) });
}

async function handleMJSupprimer(interaction) {
  const nom = interaction.options.getString('nom').trim();
  const marche = await trouverParNom(MarchePNJ, nom);
  if (!marche) return interaction.reply({ content: `❌ Aucun marché nommé **${nom}**.`, flags: 64 });
  await MarchePNJ.deleteOne({ _id: marche._id });
  return interaction.reply(`🗑️ Marché de **${marche.nom}** supprimé.`);
}

// Change la faction propriétaire d'un port — sert aussi bien à corriger un
// marché créé avant l'introduction de ce champ qu'à faire évoluer le contrôle
// d'un port en RP (conquête, cession...).
async function handleMJFaction(interaction) {
  const nomMarche = interaction.options.getString('marche').trim();
  const faction = interaction.options.getString('faction');

  const marche = await trouverParNom(MarchePNJ, nomMarche);
  if (!marche) return interaction.reply({ content: `❌ Aucun marché nommé **${nomMarche}**.`, flags: 64 });

  const ancienne = marche.faction;
  marche.faction = faction;
  await marche.save();

  return interaction.reply(
    `✅ **${marche.nom}** appartient désormais à la faction **${faction}**` +
    (ancienne ? ` (auparavant **${ancienne}**)` : '') + '.'
  );
}

async function handleMJEvenement(interaction) {
  const type = interaction.options.getString('type');
  const ressource = interaction.options.getString('ressource');
  const nomMarche = interaction.options.getString('marche');
  const info = listeRessources().find(r => r.cle === ressource);

  // Un marché précis (recherche tolérante) ou TOUS les marchés si l'option est omise.
  let marches;
  if (nomMarche) {
    const marche = await trouverParNom(MarchePNJ, nomMarche);
    marches = marche ? [marche] : [];
  } else {
    marches = await MarchePNJ.find().sort({ nom: 1 });
  }
  if (marches.length === 0) {
    return interaction.reply({ content: nomMarche ? `❌ Aucun marché nommé **${nomMarche.trim()}**.` : '❌ Aucun marché PNJ.', flags: 64 });
  }

  // Pose/lève l'événement puis régénère LE cours concerné immédiatement
  // (les autres ressources gardent leur cours jusqu'au prochain refresh).
  for (const marche of marches) {
    if (type === 'normal') marche.evenements.delete(ressource);
    else marche.evenements.set(ressource, type);
    regenererPrix(marche, [ressource]);
    await marche.save();
  }

  const portee = nomMarche ? `à **${marches[0].nom}**` : `sur **tous les marchés (${marches.length})**`;
  const annonce = type === 'penurie'
    ? `📈 **Pénurie de ${info.label}** ${portee} — les cours flambent !`
    : type === 'surplus'
      ? `📉 **Surplus de ${info.label}** ${portee} — les cours s'effondrent.`
      : `⚖️ Le cours du ${info.label} revient à la normale ${portee}.`;

  return interaction.reply({
    content: annonce,
    embeds: [construireEmbedApercu(await MarchePNJ.find().sort({ nom: 1 }))]
  });
}

async function execute(interaction) {
  const groupe = interaction.options.getSubcommandGroup(false);

  if (groupe === 'mj') {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Commande réservée au rôle MJ.', flags: 64 });
    }

    const sousMJ = interaction.options.getSubcommand();
    if (sousMJ === 'creer') return handleMJCreer(interaction);
    if (sousMJ === 'supprimer') return handleMJSupprimer(interaction);
    if (sousMJ === 'evenement') return handleMJEvenement(interaction);
    if (sousMJ === 'faction') return handleMJFaction(interaction);
    return;
  }

  // sous === 'voir'
  const marches = await MarchePNJ.find().sort({ nom: 1 });
  if (marches.length === 0) {
    return interaction.reply({ content: '❌ Aucun marché PNJ ouvert pour le moment (création : MJ via `/marche mj creer`).', flags: 64 });
  }

  return interaction.reply({
    embeds: [construireEmbedApercu(marches)],
    components: construireComposantsApercu(marches)
  });
}

// 🔄 Refresh général (MJ) : régénère les cours de TOUS les marchés PNJ en un
// clic (mêmes événements pénurie/surplus conservés, seul le tirage aléatoire
// change). Seul moyen de rafraîchir les cours hors création/événement.
async function handleRefreshMJButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.reply({ content: '❌ Ce bouton est réservé au rôle MJ.', flags: 64 });
  }

  const marches = await MarchePNJ.find().sort({ nom: 1 });
  if (marches.length === 0) {
    return interaction.update({ content: '❌ Aucun marché PNJ à rafraîchir.', embeds: [], components: [] });
  }

  for (const marche of marches) {
    regenererPrix(marche);
    await marche.save();
  }

  return interaction.update({
    content: `🔄 Cours régénérés pour ${marches.length} marché(s) par ${interaction.user}.`,
    embeds: [construireEmbedApercu(marches)],
    components: construireComposantsApercu(marches)
  });
}

async function handleVoirSelect(interaction) {
  const marche = await MarchePNJ.findById(interaction.values[0]);
  if (!marche) return interaction.reply({ content: '❌ Marché introuvable (supprimé ?).', flags: 64 });
  // Nouveau message (pas un update) : l'aperçu général reste consultable par tous.
  return interaction.reply(construireVueMarche(marche));
}

// ------------------------------------------------------------------
// 🛒 ACHETER : ressource -> navire (si plusieurs) -> quantité (modal)
// ------------------------------------------------------------------

async function handleAcheterButton(interaction) {
  const marcheId = interaction.customId.replace('marche_acheter_', '');
  const marche = await MarchePNJ.findById(marcheId);
  if (!marche) return interaction.reply({ content: '❌ Ce marché a été supprimé.', flags: 64 });

  const options = listeRessources()
    .filter(r => marche.prix.get(r.cle) !== undefined)
    .map(r => ({
      label: `${r.emoji} ${r.label} — ${marche.prix.get(r.cle)} Pistoles l'unité`,
      value: r.cle
    }));
  if (options.length === 0) {
    return interaction.reply({ content: '❌ Cours non établis sur ce marché (refresh MJ requis).', flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`marche_acheterressource|${marcheId}`)
    .setPlaceholder('Quelle ressource achetez-vous ?')
    .addOptions(options);

  return interaction.reply({ content: `🛒 Achat à **${marche.nom}** — quelle ressource ?`, components: [new ActionRowBuilder().addComponents(select)], flags: 64 });
}

// "placeholder" affiche en gris, dans le champ vide, ce que le joueur possède
// déjà et/ou la place qu'il lui reste — jamais soumis avec le formulaire (pur
// texte d'aide), donc pas de risque de confondre "valeur pré-remplie" et
// "valeur tapée". Limité à 100 caractères par Discord.
function construireModalQuantite(customId, titre, placeholder) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(titre.slice(0, 45));
  const quantiteInput = new TextInputBuilder()
    .setCustomId('quantite').setLabel('Quantité (unités)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6);
  if (placeholder) quantiteInput.setPlaceholder(placeholder.slice(0, 100));
  modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
  return modal;
}

// Placeholder du modal de quantité (achat) : ce qu'on a déjà de cette ressource
// à bord + la place qu'il reste en cale — c'est le budget dur qui borne l'achat
// (voir gameData.SURCHARGE_MAX_CALE), donc l'info la plus utile au moment de taper un nombre.
function placeholderAchat(navire, ressource) {
  const enCale = navires.getQuantiteCargaison(navire, ressource);
  const budgetCale = Math.floor(navires.calculerBudgetCaleRestant(navire));
  const label = infoRessource(ressource)?.label || ressource;
  return `Vous avez ${enCale} ${label} à bord · Place en cale : ${budgetCale}t`;
}

async function handleAcheterRessourceSelect(interaction) {
  const [, marcheId] = interaction.customId.split('|');
  const ressource = interaction.values[0];

  // La marchandise part dans la cale d'un navire : il en faut un (ni en
  // construction, ni coulé — un navire perdu ne peut plus rien charger).
  // Les navires du personnage incarné : c'est lui qui commerce, pas le compte.
  const moi = await getPersonnageActif(interaction.user.id);
  const mesNavires = (moi
    ? await Navire.find({ ...filtreNaviresDe(moi), enConstruction: false })
    : []
  ).filter(n => !navires.estCoule(n));
  if (mesNavires.length === 0) {
    return interaction.update({ content: '❌ Il vous faut un navire (à quai, pas en construction ni coulé) pour charger la marchandise.', components: [] });
  }
  if (mesNavires.length === 1) {
    const modal = construireModalQuantite(
      `marche_acheterqte|${marcheId}|${ressource}|${mesNavires[0]._id}`,
      `Achat de ${infoRessource(ressource)?.label || ressource}`,
      placeholderAchat(mesNavires[0], ressource)
    );
    return interaction.showModal(modal);
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`marche_acheternavire|${marcheId}|${ressource}`)
    .setPlaceholder('Sur quel navire charger la marchandise ?')
    .addOptions(mesNavires.slice(0, 25).map(n => ({
      label: n.nom,
      description: `${gameData.ARCHETYPES_NAVIRES[n.archetype].label} · ${placeholderAchat(n, ressource)}`.slice(0, 100),
      value: n._id.toString()
    })));

  return interaction.update({ content: 'Sur quel navire charger la marchandise ?', components: [new ActionRowBuilder().addComponents(select)] });
}

async function handleAcheterNavireSelect(interaction) {
  const [, marcheId, ressource] = interaction.customId.split('|');
  const navire = await Navire.findById(interaction.values[0]);
  const modal = construireModalQuantite(
    `marche_acheterqte|${marcheId}|${ressource}|${interaction.values[0]}`,
    `Achat de ${infoRessource(ressource)?.label || ressource}`,
    navire ? placeholderAchat(navire, ressource) : null
  );
  return interaction.showModal(modal);
}

async function handleAcheterQteModal(interaction) {
  const [, marcheId, ressource, navireId] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim());
  if (!Number.isInteger(quantite) || quantite <= 0) {
    return interaction.reply({ content: '❌ Quantité invalide (entier positif attendu).', flags: 64 });
  }

  const [marche, navire] = await Promise.all([
    MarchePNJ.findById(marcheId),
    Navire.findById(navireId)
  ]);
  if (!marche) return interaction.reply({ content: '❌ Ce marché a été supprimé.', flags: 64 });
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  // La bourse engagée est celle du CAPITAINE de ce navire, pas du personnage que
  // le joueur incarne : c'est ce navire-là qui commerce, et son capitaine peut
  // être l'autre personnage du même joueur (voir utils/personnages.js).
  const personnage = await getPersonnageProprietaire(navire);
  if (navire.capitaineId !== interaction.user.id) {
    return interaction.reply({ content: '❌ Ce navire ne vous appartient plus.', flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de chargement possible.`, flags: 64 });
  }
  if (!personnage) return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé (pas de bourse à dépenser).", flags: 64 });

  const info = infoRessource(ressource);
  const cours = marche.prix.get(ressource);
  if (!info || cours === undefined) return interaction.reply({ content: '❌ Ressource inconnue sur ce marché.', flags: 64 });

  // Plafond dur de cale (voir gameData.SURCHARGE_MAX_CALE) : contrairement au
  // surpoids de TONNAGE (qui ne fait que pénaliser la vitesse), la cale ne
  // peut pas être chargée au-delà de cale_max × (1 + surcharge), quel que soit
  // le chemin d'ajout — achat au marché inclus.
  const budgetCale = navires.calculerBudgetCaleRestant(navire);
  if (quantite > budgetCale) {
    return interaction.reply({
      content: `❌ La cale de **${navire.nom}** ne peut pas absorber ça — ${Math.floor(budgetCale)} ${info.label} de plus au maximum (surcharge de ${Math.round(gameData.SURCHARGE_MAX_CALE * 100)}% déjà atteinte).`,
      flags: 64
    });
  }

  const cout = cours * quantite;
  // Débit ATOMIQUE : le solde est vérifié par Mongo dans la même opération que
  // le retrait (voir utils/personnages.js#debiterOr). Un test `personnage.or <
  // cout` côté Node laissait passer deux achats concurrents sur la même bourse,
  // qui pouvaient la faire tomber dans le négatif.
  if (!await debiterOr(personnage, cout)) {
    return interaction.reply({ content: `❌ Pistoles insuffisantes : ${cout} Pistoles requises (${quantite} × ${cours}), vous avez ${personnage.or}.`, flags: 64 });
  }

  navires.modifierCargaison(navire, ressource, quantite);
  await navire.save();

  // Le tonnage (distinct de la cale) reste un surpoids simplement avertisseur
  // — il pénalise déjà la vitesse, pas de blocage supplémentaire à ce niveau.
  const caleDepassee = navires.calculerCargaisonTotale(navire) > navires.calculerCaleDisponible(navire);

  return interaction.reply(
    `🛒 **${personnage.nomPersonnage}** achète **${quantite} ${info.label}** à **${marche.nom}** pour **${cout} Pistoles** — chargé à bord de **${navire.nom}**.` +
    (caleDepassee ? '\n⚠️ La cale déborde : le navire est en surcharge.' : '')
  );
}

// ------------------------------------------------------------------
// 💰 VENDRE : navire (si plusieurs) -> ressource en cale -> quantité (modal)
// ------------------------------------------------------------------

async function handleVendreButton(interaction) {
  const marcheId = interaction.customId.replace('marche_vendre_', '');
  const marche = await MarchePNJ.findById(marcheId);
  if (!marche) return interaction.reply({ content: '❌ Ce marché a été supprimé.', flags: 64 });

  // Les navires du personnage incarné : c'est lui qui commerce, pas le compte.
  const moi = await getPersonnageActif(interaction.user.id);
  const mesNavires = (moi
    ? await Navire.find({ ...filtreNaviresDe(moi), enConstruction: false })
    : []
  ).filter(n => !navires.estCoule(n));
  const avecCargaison = mesNavires.filter(n => listeRessources().some(r => navires.getQuantiteCargaison(n, r.cle) > 0));
  if (avecCargaison.length === 0) {
    return interaction.reply({ content: '❌ Aucune marchandise à vendre dans les cales de vos navires.', flags: 64 });
  }
  if (avecCargaison.length === 1) {
    return envoyerSelectVenteRessource(interaction, marche, avecCargaison[0], false);
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`marche_vendrenavire|${marcheId}`)
    .setPlaceholder('Depuis quel navire vendez-vous ?')
    .addOptions(avecCargaison.slice(0, 25).map(n => ({
      label: n.nom,
      description: `${gameData.ARCHETYPES_NAVIRES[n.archetype].label} · cargaison ${Math.round(navires.calculerCargaisonTotale(n))}t · place restante ${Math.floor(navires.calculerBudgetCaleRestant(n))}t`.slice(0, 100),
      value: n._id.toString()
    })));

  return interaction.reply({ content: 'Depuis quel navire vendez-vous ?', components: [new ActionRowBuilder().addComponents(select)], flags: 64 });
}

async function envoyerSelectVenteRessource(interaction, marche, navire, isUpdate) {
  const options = listeRessources()
    .filter(r => navires.getQuantiteCargaison(navire, r.cle) > 0 && marche.prix.get(r.cle) !== undefined)
    .map(r => ({
      label: `${r.emoji} ${r.label} — rachat ${prixRachat(marche.prix.get(r.cle))} Pistoles l'unité`,
      description: `En cale : ${navires.getQuantiteCargaison(navire, r.cle)}`,
      value: r.cle
    }));
  if (options.length === 0) {
    const payload = { content: `❌ Rien dans la cale de **${navire.nom}** que **${marche.nom}** rachète.`, components: [] };
    return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`marche_vendreressource|${marche._id}|${navire._id}`)
    .setPlaceholder('Que vendez-vous ?')
    .addOptions(options);

  const payload = { content: `💰 Vente à **${marche.nom}** depuis **${navire.nom}** — que vendez-vous ?`, components: [new ActionRowBuilder().addComponents(select)] };
  return isUpdate ? interaction.update(payload) : interaction.reply({ ...payload, flags: 64 });
}

async function handleVendreNavireSelect(interaction) {
  const [, marcheId] = interaction.customId.split('|');
  const [marche, navire] = await Promise.all([MarchePNJ.findById(marcheId), Navire.findById(interaction.values[0])]);
  if (!marche) return interaction.update({ content: '❌ Ce marché a été supprimé.', components: [] });
  if (!navire) return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  return envoyerSelectVenteRessource(interaction, marche, navire, true);
}

async function handleVendreRessourceSelect(interaction) {
  const [, marcheId, navireId] = interaction.customId.split('|');
  const ressource = interaction.values[0];

  const navire = await Navire.findById(navireId);
  const label = infoRessource(ressource)?.label || ressource;
  const placeholder = navire ? `Vous avez ${navires.getQuantiteCargaison(navire, ressource)} ${label} en cale` : null;

  return interaction.showModal(construireModalQuantite(`marche_vendreqte|${marcheId}|${ressource}|${navireId}`, `Vente de ${label}`, placeholder));
}

async function handleVendreQteModal(interaction) {
  const [, marcheId, ressource, navireId] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim());
  if (!Number.isInteger(quantite) || quantite <= 0) {
    return interaction.reply({ content: '❌ Quantité invalide (entier positif attendu).', flags: 64 });
  }

  const [marche, navire] = await Promise.all([
    MarchePNJ.findById(marcheId),
    Navire.findById(navireId)
  ]);
  if (!marche) return interaction.reply({ content: '❌ Ce marché a été supprimé.', flags: 64 });
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  // La bourse engagée est celle du CAPITAINE de ce navire, pas du personnage que
  // le joueur incarne : c'est ce navire-là qui commerce, et son capitaine peut
  // être l'autre personnage du même joueur (voir utils/personnages.js).
  const personnage = await getPersonnageProprietaire(navire);
  if (navire.capitaineId !== interaction.user.id) {
    return interaction.reply({ content: '❌ Ce navire ne vous appartient plus.', flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de vente possible depuis sa cale.`, flags: 64 });
  }
  if (!personnage) return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé (personne à créditer).", flags: 64 });

  const info = infoRessource(ressource);
  const cours = marche.prix.get(ressource);
  if (!info || cours === undefined) return interaction.reply({ content: '❌ Ressource inconnue sur ce marché.', flags: 64 });

  const enCale = navires.getQuantiteCargaison(navire, ressource);
  if (enCale < quantite) {
    return interaction.reply({ content: `❌ **${navire.nom}** n'a que ${enCale} ${info.label} en cale (vous voulez en vendre ${quantite}).`, flags: 64 });
  }

  const gain = prixRachat(cours) * quantite;
  navires.modifierCargaison(navire, ressource, -quantite);
  await crediterOr(personnage, gain);
  await navire.save();

  return interaction.reply(
    `💰 **${personnage.nomPersonnage}** vend **${quantite} ${info.label}** à **${marche.nom}** pour **${gain} Pistoles** (rachat ${prixRachat(cours)} Pistoles l'unité).`
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('marche')
    .setDescription('Consulter les cours des marchés PNJ et y acheter/vendre des ressources')
    .addSubcommand(sub =>
      sub.setName('voir')
        .setDescription('Afficher les cours de tous les marchés PNJ')
    )
    .addSubcommandGroup(group =>
      group.setName('mj')
        .setDescription('(MJ) Administration des marchés PNJ (cours, pénuries, surplus)')
        .addSubcommand(sub =>
          sub.setName('creer')
            .setDescription('Créer le marché d\'une grande colonie PNJ (cours générés immédiatement)')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom de la colonie PNJ (ex: Tortuga)').setRequired(true))
            .addStringOption(opt =>
              opt.setName('faction').setDescription('Faction propriétaire (seule autorisée à y recruter)').setRequired(true)
                .addChoices(...CHOIX_FACTIONS)
            )
        )
        .addSubcommand(sub =>
          sub.setName('supprimer')
            .setDescription('Supprimer un marché PNJ')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom du marché à supprimer').setRequired(true))
        )
        .addSubcommand(sub =>
          sub.setName('evenement')
            .setDescription('Appliquer/lever une pénurie ou un surplus sur une ressource')
            .addStringOption(opt =>
              opt.setName('type').setDescription('Type d\'événement').setRequired(true)
                .addChoices(
                  { name: '📈 Pénurie (cours ×1.8)', value: 'penurie' },
                  { name: '📉 Surplus (cours ×0.5)', value: 'surplus' },
                  { name: '⚖️ Retour à la normale', value: 'normal' }
                )
            )
            .addStringOption(opt =>
              opt.setName('ressource').setDescription('Ressource concernée').setRequired(true).addChoices(...CHOIX_RESSOURCES)
            )
            .addStringOption(opt => opt.setName('marche').setDescription('Marché précis (défaut : GLOBAL, tous les marchés)').setRequired(false))
        )
        .addSubcommand(sub =>
          sub.setName('faction')
            .setDescription('Définir/changer la faction propriétaire d\'un port (contrôle qui peut y recruter)')
            .addStringOption(opt => opt.setName('marche').setDescription('Nom du marché').setRequired(true))
            .addStringOption(opt =>
              opt.setName('faction').setDescription('Nouvelle faction propriétaire').setRequired(true)
                .addChoices(...CHOIX_FACTIONS)
            )
        )
    ),

  execute,
  handleVoirSelect,
  handleAcheterButton,
  handleAcheterRessourceSelect,
  handleAcheterNavireSelect,
  handleAcheterQteModal,
  handleVendreButton,
  handleVendreNavireSelect,
  handleVendreRessourceSelect,
  handleVendreQteModal,
  handleRefreshMJButton,
  // Réutilisés en interne par execute() pour les récapitulatifs "mj".
  construireEmbedApercu,
  construireVueMarche
};
