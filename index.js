require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const { Client, GatewayIntentBits, REST, Routes, Collection, SlashCommandBuilder } = require('discord.js');
const mongoose = require('mongoose');
const reservationCommand = require('./commands/reservation');
const registreCommand = require('./commands/registre');
const ticketCommand = require('./commands/ticket');
const captchaCommand = require('./commands/captcha');
const rumeursCommand = require('./commands/rumeurs');
const personnageCommand = require('./commands/personnage');
const tourCommand = require('./commands/tour');
const colonieCommand = require('./commands/colonie');
const duelCommand = require('./commands/duel');
const navireCommand = require('./commands/navire');
// /bataille est un simple aiguillage (voir commands/bataille.js) : les deux
// moteurs restent dans leurs fichiers, et leurs handlers de boutons/selects/
// modals sont routés ci-dessous par préfixe de customId, sans passer par lui.
const batailleCommand = require('./commands/bataille');
const bataillenavaleCommand = require('./commands/bataillenavale');
const batailleterrestreCommand = require('./commands/batailleterrestre');
const echangeNavalCommand = require('./commands/echangenaval');
const equipageCommand = require('./commands/equipage');
const butinCommand = require('./commands/butin');
const marcheCommand = require('./commands/marche');
const helpCommand = require('./commands/help');
const { verifierEtAvancerTour } = require('./utils/etatJeu');
const { migrerIndexMultiPersonnage } = require('./utils/personnages');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers
  ]
});

mongoose.connect(process.env.MONGODB_URI)
  .then(async () => {
    console.log('MongoDB connecté');
    // Doit tourner avant toute création de personnage : retire l'ancien index
    // unique sur userId qui interdisait le 2e personnage, et renseigne les
    // propriétaires historiques tant qu'ils sont encore déductibles.
    await migrerIndexMultiPersonnage();
  })
  .catch(err => console.error('Erreur MongoDB :', err));

client.commands = new Collection();
client.commands.set(reservationCommand.data.name, reservationCommand);
client.commands.set(rumeursCommand.data.name, rumeursCommand);
client.commands.set(personnageCommand.data.name, personnageCommand);
client.commands.set(tourCommand.data.name, tourCommand);
client.commands.set(colonieCommand.data.name, colonieCommand);
client.commands.set(navireCommand.data.name, navireCommand);
client.commands.set(batailleCommand.data.name, batailleCommand);
client.commands.set(marcheCommand.data.name, marcheCommand);
client.commands.set(helpCommand.data.name, helpCommand);

const initCommand = new SlashCommandBuilder()
  .setName('init')
  .setDescription('Initialise tous les systèmes du serveur (admin uniquement)');

client.once('clientReady', async () => {
  console.log(`Bot connecté en tant que ${client.user.tag}`);

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  try {
    await rest.put(
      Routes.applicationGuildCommands(client.user.id, process.env.GUILD_ID),
      { body: [] }
    );
    await rest.put(
      Routes.applicationGuildCommands(client.user.id, process.env.GUILD_ID),
      { body: [
          reservationCommand.data.toJSON(),
          initCommand.toJSON(),
          rumeursCommand.data.toJSON(),
          personnageCommand.data.toJSON(),
          tourCommand.data.toJSON(),
          colonieCommand.data.toJSON(),
          navireCommand.data.toJSON(),
          batailleCommand.data.toJSON(),
          marcheCommand.data.toJSON(),
          helpCommand.data.toJSON()
        ]
      }
    );
    console.log('Commandes slash réenregistrées');
  } catch (err) {
    console.error('Erreur enregistrement commandes :', err);
  }

  // Rattrape immédiatement les tours manqués si le bot était éteint,
  // puis revérifie toutes les heures (5 jours IRL = 1 tour).
  try {
    const { toursAjoutes } = await verifierEtAvancerTour();
    if (toursAjoutes > 0) console.log(`${toursAjoutes} tour(s) rattrapé(s) au démarrage.`);
  } catch (err) {
    console.error('Erreur vérification tour au démarrage :', err);
  }

  // Reprend les vérifications captcha encore en attente si le bot a redémarré
  // pendant la fenêtre de 3 minutes d'un membre (voir commands/captcha.js).
  try {
    await captchaCommand.reconcilerVerificationsEnAttente(client);
  } catch (err) {
    console.error('Erreur reprise vérifications captcha au démarrage :', err);
  }

  setInterval(async () => {
    try {
      const { toursAjoutes } = await verifierEtAvancerTour();
      if (toursAjoutes > 0) console.log(`Nouveau tour atteint : +${toursAjoutes}`);
    } catch (err) {
      console.error('Erreur vérification tour périodique :', err);
    }
  }, 60 * 60 * 1000);
});

client.on('interactionCreate', async interaction => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'init') {
        if (!interaction.member.permissions.has('Administrator')) {
          return interaction.reply({ content: '❌ Commande réservée aux admins.', flags: 64 });
        }
        await interaction.deferReply({ flags: 64 });
        try {
          await ticketCommand.initTicketsChannel(interaction.client);
          await registreCommand.updateRegistre(interaction.client);
          await interaction.editReply({ content: '✅ Tous les systèmes initialisés (tickets + registre).' });
        } catch (err) {
          console.error('Erreur init global :', err);
          await interaction.editReply({ content: '❌ Erreur lors de l\'initialisation.' });
        }
        return;
      }

      const command = client.commands.get(interaction.commandName);
      if (command) await command.execute(interaction);
    }

    // Autocomplétion : introduite avec le multi-personnage (option `personnage`
    // des sous-commandes /personnage mj). Générique — toute commande qui expose
    // une méthode `autocomplete` la voit appelée, sans câblage supplémentaire.
    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (command && command.autocomplete) await command.autocomplete(interaction);
      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === 'personnage_incarner_select') {
        await personnageCommand.handleIncarnerSelect(interaction);
      }
      if (interaction.customId === 'affiliation_select') {
        await reservationCommand.handleSelect(interaction);
      }
      if (interaction.customId === 'personnage_duelcible_select') {
        await personnageCommand.handleDuelCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('duel_viser_')) {
        await duelCommand.handleViserSelect(interaction);
      }
      if (interaction.customId.startsWith('grade_select')) {
        await ticketCommand.handleGradeSelect(interaction);
      }
      if (interaction.customId.startsWith('colonie_batselect_')) {
        await colonieCommand.handleBatimentSelect(interaction);
      }
      if (interaction.customId.startsWith('colonie_etatselect_')) {
        await colonieCommand.handleEtatSelect(interaction);
      }
      if (interaction.customId === 'personnage_jetstat_select') {
        await personnageCommand.handleJetStatSelect(interaction);
      }
      // Destinataire menant plusieurs personnages : choix explicite de la bourse
      // à créditer (voir personnage.js#handleTransfererDestSelect).
      if (interaction.customId.startsWith('personnage_transfererperso_')) {
        await personnageCommand.handleTransfererPersoSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_archetype|')) {
        await navireCommand.handleArchetypeSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_coque|')) {
        await navireCommand.handleCoqueSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_greement|')) {
        await navireCommand.handleGreementSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_eperon|')) {
        await navireCommand.handleEperonSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_armercalibre|')) {
        await navireCommand.handleArmerCalibreSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_voilesselect|')) {
        await navireCommand.handleVoilesSelect(interaction);
      }
      if (interaction.customId.startsWith('echange_typecible|')) {
        await echangeNavalCommand.handleTypeCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('echange_panierselect_')) {
        await echangeNavalCommand.handleEchangePanierSelect(interaction);
      }
      if (interaction.customId.startsWith('colonie_ressourcesmjselect_')) {
        await colonieCommand.handleRessourcesMJSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_editmjselect_')) {
        await navireCommand.handleEditMJSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_reparercolonieselect_')) {
        await navireCommand.handleReparerColonieSelect(interaction);
      }
      if (interaction.customId.startsWith('navire_recrutercolonieselect_')) {
        await navireCommand.handleRecruterColonieSelect(interaction);
      }
      // Préfixes courts (voir bataillenavale.js#envoyerSelectAllure) : deux ObjectId
      // dans le customId ne laissent pas la place à 'bataillenavale_allureselect'.
      if (interaction.customId.startsWith('bnallure|')) {
        await bataillenavaleCommand.handleAllureSelect(interaction);
      }
      if (interaction.customId.startsWith('bncapabs|')) {
        await bataillenavaleCommand.handleCapAbsoluSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagepillerressource|')) {
        await bataillenavaleCommand.handleAbordagePillerRessourceSelect(interaction);
      }
      if (interaction.customId === 'marche_voir') {
        await marcheCommand.handleVoirSelect(interaction);
      }
      if (interaction.customId.startsWith('marche_acheterressource|')) {
        await marcheCommand.handleAcheterRessourceSelect(interaction);
      }
      if (interaction.customId.startsWith('marche_acheternavire|')) {
        await marcheCommand.handleAcheterNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('marche_vendrenavire|')) {
        await marcheCommand.handleVendreNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('marche_vendreressource|')) {
        await marcheCommand.handleVendreRessourceSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_capselect|')) {
        await bataillenavaleCommand.handleCapSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_capcible|')) {
        await bataillenavaleCommand.handleCapCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_tircible|')) {
        await bataillenavaleCommand.handleTirCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_tirpartie|')) {
        await bataillenavaleCommand.handleTirPartieSelect(interaction);
      }
      if (interaction.customId.startsWith('bnfortcible|')) {
        await bataillenavaleCommand.handleTirFortCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('bnfortpartie|')) {
        await bataillenavaleCommand.handleTirFortPartieSelect(interaction);
      }
      if (interaction.customId.startsWith('bneperon|')) {
        await bataillenavaleCommand.handleEperonnerCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_aborder|')) {
        await bataillenavaleCommand.handleAborderCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_actionpremiere|')) {
        await bataillenavaleCommand.handleActionPremiereSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_mouvementnavireselect|')) {
        await bataillenavaleCommand.handleMouvementNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_actionnavireselect|')) {
        await bataillenavaleCommand.handleActionNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rejoindrenavireselect|')) {
        await bataillenavaleCommand.handleRejoindreNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rejoindrecampselect|')) {
        await bataillenavaleCommand.handleRejoindreCampSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_creercampnavireselect|')) {
        await bataillenavaleCommand.handleCreerCampNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_defendrecolonieselect|')) {
        await bataillenavaleCommand.handleDefendreColonieSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rendrenavireselect|')) {
        await bataillenavaleCommand.handleRendreNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('equipage_membreselect_')) {
        await equipageCommand.handleMembreSelect(interaction);
      }
      if (interaction.customId === 'navire_mesnaviresselect') {
        await navireCommand.handleMesNaviresSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_deploynav|')) {
        await bataillenavaleCommand.handleDeployNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_deploycase|')) {
        await bataillenavaleCommand.handleDeployCaseSelect(interaction);
      }
      if (interaction.customId === 'bataillenavale_monnavireselect') {
        await bataillenavaleCommand.handleMonNavireSelect(interaction);
      }
      if (interaction.customId === 'batailleterrestre_ouvrirnavireselect') {
        await batailleterrestreCommand.handleOuvrirNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_rejoindrecampselect|')) {
        await batailleterrestreCommand.handleRejoindreCampSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_rejoindrenavireselect|')) {
        await batailleterrestreCommand.handleRejoindreNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_creercampnavireselect|')) {
        await batailleterrestreCommand.handleCreerCampNavireSelect(interaction);
      }
      if (interaction.customId === 'batailleterrestre_ouvrirsiegecolonieselect') {
        await batailleterrestreCommand.handleOuvrirSiegeColonieSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_ouvrirsiegenavireselect|')) {
        await batailleterrestreCommand.handleOuvrirSiegeNavireSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_influercampselect|')) {
        await batailleterrestreCommand.handleInfluerCampSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_influerdureeselect|')) {
        await batailleterrestreCommand.handleInfluerDureeSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_grpsel|')) {
        await batailleterrestreCommand.handleGroupeSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_mvref|')) {
        await batailleterrestreCommand.handleMvRefSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_chgcible|')) {
        await batailleterrestreCommand.handleChargerCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_tircible|')) {
        await batailleterrestreCommand.handleActionCibleSelect(interaction, 'tir');
      }
      if (interaction.customId.startsWith('batailleterrestre_meleecible|')) {
        await batailleterrestreCommand.handleActionCibleSelect(interaction, 'melee');
      }
      if (interaction.customId.startsWith('batailleterrestre_fusioncible|')) {
        await batailleterrestreCommand.handleFusionCibleSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_formsel|')) {
        await batailleterrestreCommand.handleFormationSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_terraintype|')) {
        await batailleterrestreCommand.handleTerrainTypeSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_deploygrp|')) {
        await batailleterrestreCommand.handleDeployGroupeSelect(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_deploycase|')) {
        await batailleterrestreCommand.handleDeployCaseSelect(interaction);
      }
    }

    if (interaction.isUserSelectMenu()) {
      if (interaction.customId === 'personnage_transfererdest_select') {
        await personnageCommand.handleTransfererDestSelect(interaction);
      }
      if (interaction.customId.startsWith('colonie_gouverneurmjselect_')) {
        await colonieCommand.handleGouverneurMJSelect(interaction);
      }
      if (interaction.customId.startsWith('equipage_invitercible_')) {
        await equipageCommand.handleInviterCibleSelect(interaction);
      }
    }

    if (interaction.isButton()) {
      if (interaction.customId === 'ouvrir_ticket') {
        await ticketCommand.handleTicketButton(interaction);
      }
      if (interaction.customId === 'ouvrir_ticket_modo') {
        await ticketCommand.handleTicketModo(interaction);
      }
      if (interaction.customId === 'ouvrir_ticket_partenariat') {
        await ticketCommand.handlePartenariatButton(interaction);
      }
      if (interaction.customId === 'ouvrir_ticket_mj') {
        await ticketCommand.handleTicketMJ(interaction);
      }
      if (interaction.customId === 'voter_validation') {
        await ticketCommand.handleVoterValidation(interaction);
      }
      if (interaction.customId === 'forcer_validation') {
        await ticketCommand.handleForcerValidation(interaction);
      }
      if (interaction.customId === 'tour_avancer') {
        await tourCommand.handleAvancerButton(interaction);
      }
      if (interaction.customId === 'tour_reculer') {
        await tourCommand.handleReculerButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_construire_')) {
        await colonieCommand.handleConstruireButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_etat_')) {
        await colonieCommand.handleEtatButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_actualiser_')) {
        await colonieCommand.handleActualiserButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_annuler_')) {
        await colonieCommand.handleAnnulerButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_navireconstruire_')) {
        await colonieCommand.handleNavireConstruireButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_ressourcesmj_')) {
        await colonieCommand.handleRessourcesMJButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_gouverneurmj_')) {
        await colonieCommand.handleGouverneurMJButton(interaction);
      }
      if (interaction.customId.startsWith('navire_armer_')) {
        await navireCommand.handleArmerButton(interaction);
      }
      if (interaction.customId.startsWith('navire_reparer_')) {
        await navireCommand.handleReparerButton(interaction);
      }
      if (interaction.customId.startsWith('navire_reparerpayer_')) {
        await navireCommand.handleReparerPayerButton(interaction);
      }
      if (interaction.customId.startsWith('navire_reparercolonie_')) {
        await navireCommand.handleReparerColonieButton(interaction);
      }
      if (interaction.customId.startsWith('navire_demandecolonieaccepter_')) {
        await navireCommand.handleDemandeColonieAccepterButton(interaction);
      }
      if (interaction.customId.startsWith('navire_demandecolonierefuser_')) {
        await navireCommand.handleDemandeColonieRefuserButton(interaction);
      }
      if (interaction.customId.startsWith('navire_voiles_')) {
        await navireCommand.handleVoilesButton(interaction);
      }
      if (interaction.customId.startsWith('navire_recruter_')) {
        await navireCommand.handleRecruterButton(interaction);
      }
      if (interaction.customId.startsWith('navire_image_')) {
        await navireCommand.handleImageButton(interaction);
      }
      if (interaction.customId.startsWith('navire_echange_')) {
        await navireCommand.handleEchangeButton(interaction);
      }
      if (interaction.customId.startsWith('navire_actualiser_')) {
        await navireCommand.handleActualiserButton(interaction);
      }
      if (interaction.customId.startsWith('navire_editmj_')) {
        await navireCommand.handleEditMJButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_mouvementbtn_')) {
        await bataillenavaleCommand.handleMouvementBtn(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_actionbtn_')) {
        await bataillenavaleCommand.handleActionBtn(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_mouvementpasser_')) {
        await bataillenavaleCommand.handleMouvementPasserButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rendrebtn_')) {
        await bataillenavaleCommand.handleRendreBtn(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rendreconfirmer|')) {
        await bataillenavaleCommand.handleRendreConfirmerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rendreannuler_')) {
        await bataillenavaleCommand.handleRendreAnnulerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_actionpasser_')) {
        await bataillenavaleCommand.handleActionPasserButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rompretenter_')) {
        await bataillenavaleCommand.handleRompreTenterButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rompreignorer_')) {
        await bataillenavaleCommand.handleRompreIgnorerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_rejoindre_')) {
        await bataillenavaleCommand.handleRejoindreButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_defendre_')) {
        await bataillenavaleCommand.handleDefendreButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_demarrer_')) {
        await bataillenavaleCommand.handleDemarrerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_deployer_')) {
        await bataillenavaleCommand.handleDeployerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_lancer_')) {
        await bataillenavaleCommand.handleLancerCombatButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_refresh_')) {
        await bataillenavaleCommand.handleRefreshButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagecapturer_')) {
        await bataillenavaleCommand.handleAbordageCapturerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagepiller_')) {
        await bataillenavaleCommand.handleAbordagePillerButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagepanierValider_')) {
        await bataillenavaleCommand.handleAbordagePanierValiderButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagepanierVider_')) {
        await bataillenavaleCommand.handleAbordagePanierViderButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagerelacher_')) {
        await bataillenavaleCommand.handleAbordageRelacherButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagesaborder_')) {
        await bataillenavaleCommand.handleAbordageSaborderButton(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_forcercloture_')) {
        await bataillenavaleCommand.handleForcerClotureButton(interaction);
      }
      if (interaction.customId === 'batailleterrestre_ouvrirclassique') {
        await batailleterrestreCommand.handleOuvrirClassiqueButton(interaction);
      }
      if (interaction.customId === 'batailleterrestre_ouvrirsiege') {
        await batailleterrestreCommand.handleOuvrirSiegeButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_rejoindre_')) {
        await batailleterrestreCommand.handleRejoindreButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_demarrer_')) {
        await batailleterrestreCommand.handleDemarrerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_deployer_')) {
        await batailleterrestreCommand.handleDeployerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_lancer_')) {
        await batailleterrestreCommand.handleLancerAssautButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_refresh_')) {
        await batailleterrestreCommand.handleRefreshButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_ordres_')) {
        await batailleterrestreCommand.handleOrdresButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_passer_')) {
        await batailleterrestreCommand.handlePasserButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_mvpivoter|')) {
        await batailleterrestreCommand.handleMvPivoterButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_mvavancer|')) {
        await batailleterrestreCommand.handleMvAvancerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_mvcharger|')) {
        await batailleterrestreCommand.handleMvChargerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_mvimmobile|')) {
        await batailleterrestreCommand.handleMvImmobileButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_formation|')) {
        await batailleterrestreCommand.handleFormationButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_actir|')) {
        await batailleterrestreCommand.handleActionCibleButton(interaction, 'tir');
      }
      if (interaction.customId.startsWith('batailleterrestre_acmelee|')) {
        await batailleterrestreCommand.handleActionCibleButton(interaction, 'melee');
      }
      if (interaction.customId.startsWith('batailleterrestre_acdefensive|')) {
        await batailleterrestreCommand.handleAcDefensiveButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_scinder|')) {
        await batailleterrestreCommand.handleScinderButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_fusionner|')) {
        await batailleterrestreCommand.handleFusionnerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_retraite|')) {
        await batailleterrestreCommand.handleRetraiteButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_terrain_')) {
        await batailleterrestreCommand.handleTerrainButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_influer_')) {
        await batailleterrestreCommand.handleInfluerButton(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_forcercloture_')) {
        await batailleterrestreCommand.handleForcerClotureButton(interaction);
      }
      if (interaction.customId.startsWith('marche_acheter_')) {
        await marcheCommand.handleAcheterButton(interaction);
      }
      if (interaction.customId.startsWith('marche_vendre_')) {
        await marcheCommand.handleVendreButton(interaction);
      }
      if (interaction.customId === 'marche_refreshmj') {
        await marcheCommand.handleRefreshMJButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_echange_')) {
        await colonieCommand.handleEchangeButton(interaction);
      }
      if (interaction.customId.startsWith('echange_accepter_')) {
        await echangeNavalCommand.handleAccepterButton(interaction);
      }
      if (interaction.customId.startsWith('echange_refuser_')) {
        await echangeNavalCommand.handleRefuserButton(interaction);
      }
      if (interaction.customId.startsWith('echange_envoyer_')) {
        await echangeNavalCommand.handleEnvoyerButton(interaction);
      }
      if (interaction.customId.startsWith('echange_vider_')) {
        await echangeNavalCommand.handleViderButton(interaction);
      }
      if (interaction.customId.startsWith('echange_brouillonannuler_')) {
        await echangeNavalCommand.handleBrouillonAnnulerButton(interaction);
      }
      if (interaction.customId.startsWith('duel_accepter_')) {
        await duelCommand.handleAccepterButton(interaction);
      }
      if (interaction.customId.startsWith('duel_refuser_')) {
        await duelCommand.handleRefuserButton(interaction);
      }
      if (interaction.customId.startsWith('duel_ouvrirmouvement_')) {
        await duelCommand.handleOuvrirMouvementButton(interaction);
      }
      if (interaction.customId.startsWith('duel_ouvriraction_')) {
        await duelCommand.handleOuvrirActionButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_avancer_')) {
        await duelCommand.handleChoixAvancerButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_reculer_')) {
        await duelCommand.handleChoixReculerButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_tenir_')) {
        await duelCommand.handleChoixTenirButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_feinte_')) {
        await duelCommand.handleChoixFeinteButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_parade_')) {
        await duelCommand.handleChoixParadeButton(interaction);
      }
      if (interaction.customId.startsWith('duel_choix_fuir_')) {
        await duelCommand.handleChoixFuirButton(interaction);
      }
      if (interaction.customId.startsWith('duel_forcercloture_')) {
        await duelCommand.handleForcerClotureButton(interaction);
      }
      // Les boutons d'action de la fiche portent désormais l'ID de leur
      // propriétaire en suffixe (voir personnage.js#construireBoutonsMenu) : on
      // route sur le préfixe, et le handler refuse le clic d'un tiers. Les
      // comparaisons exactes de l'ancienne forme sont conservées pour que les
      // messages déjà publiés répondent quand même — par un refus explicite
      // plutôt que par un silence.
      if (interaction.customId === 'personnage_salaire' || interaction.customId.startsWith('personnage_salaire_')) {
        await personnageCommand.handleSalaireButton(interaction);
      }
      if (interaction.customId === 'personnage_jet' || interaction.customId.startsWith('personnage_jet_')) {
        await personnageCommand.handleJetButton(interaction);
      }
      if (interaction.customId === 'personnage_transferer' || interaction.customId.startsWith('personnage_transferer_')) {
        await personnageCommand.handleTransfererButton(interaction);
      }
      // `personnage_duelcible_select` ne commence pas par `personnage_duel_`
      // (le caractère suivant est un « c ») : aucune collision de préfixe.
      if (interaction.customId === 'personnage_duel' || interaction.customId.startsWith('personnage_duel_')) {
        await personnageCommand.handleDuelButton(interaction);
      }
      if (interaction.customId.startsWith('personnage_defier_')) {
        await personnageCommand.handleDefierDirectButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_inviter_')) {
        await equipageCommand.handleInviterButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_rejoindre_')) {
        await equipageCommand.handleRejoindreButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_gerer_')) {
        await equipageCommand.handleGererButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_promouvoir|')) {
        await equipageCommand.handlePromouvoirButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_retrograder|')) {
        await equipageCommand.handleRetrograderButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_renvoyer|')) {
        await equipageCommand.handleRenvoyerButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_accepter_')) {
        await equipageCommand.handleAccepterButton(interaction);
      }
      if (interaction.customId.startsWith('equipage_refuser_')) {
        await equipageCommand.handleRefuserButton(interaction);
      }
      if (interaction.customId === 'personnage_quitterequipage' || interaction.customId.startsWith('personnage_quitterequipage_')) {
        await equipageCommand.handleQuitterButton(interaction);
      }
      if (interaction.customId.startsWith('butin_distribuer_')) {
        await butinCommand.handleDistribuerButton(interaction);
      }
      if (interaction.customId.startsWith('naviremj_supprimerconfirme_')) {
        await navireCommand.handleMJSupprimerConfirmeButton(interaction);
      }
      if (interaction.customId === 'naviremj_supprimerannule') {
        await navireCommand.handleMJSupprimerAnnuleButton(interaction);
      }
      if (interaction.customId.startsWith('reservation_refuser_')) {
        await reservationCommand.handleRefuserButton(interaction);
      }
      if (interaction.customId.startsWith('reservation_modifier_')) {
        await reservationCommand.handleModifierButton(interaction);
      }
      if (interaction.customId.startsWith('personnagemj_supprimerconfirme_')) {
        await personnageCommand.handleMJSupprimerConfirmeButton(interaction);
      }
      if (interaction.customId === 'personnagemj_supprimerannule') {
        await personnageCommand.handleMJSupprimerAnnuleButton(interaction);
      }
      if (interaction.customId.startsWith('coloniemj_supprimerconfirme_')) {
        await colonieCommand.handleSupprimerConfirmeButton(interaction);
      }
      if (interaction.customId === 'coloniemj_supprimerannule') {
        await colonieCommand.handleSupprimerAnnuleButton(interaction);
      }
      if (interaction.customId.startsWith('colonie_gouverneurmjvacant_')) {
        await colonieCommand.handleGouverneurMJVacantButton(interaction);
      }
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId.startsWith('bataillenavale_ouvrirmodal|')) {
        await bataillenavaleCommand.handleOuvrirModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_creercampmodal|')) {
        await bataillenavaleCommand.handleCreerCampModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('bataillenavale_abordagepillerqte|')) {
        await bataillenavaleCommand.handleAbordagePillerQteModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_ouvrirmodal|')) {
        await batailleterrestreCommand.handleOuvrirModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_ouvrirsiegemodal|')) {
        await batailleterrestreCommand.handleOuvrirSiegeModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('bt_rejmodal|')) {
        await batailleterrestreCommand.handleRejoindreModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_creercampmodal|')) {
        await batailleterrestreCommand.handleCreerCampModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_influermodal|')) {
        await batailleterrestreCommand.handleInfluerModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_scindermodal|')) {
        await batailleterrestreCommand.handleScinderModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_terrainmodal|')) {
        await batailleterrestreCommand.handleTerrainModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('batailleterrestre_terraincustommodal|')) {
        await batailleterrestreCommand.handleTerrainCustomModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('marche_acheterqte|')) {
        await marcheCommand.handleAcheterQteModal(interaction);
      }
      if (interaction.customId.startsWith('marche_vendreqte|')) {
        await marcheCommand.handleVendreQteModal(interaction);
      }
      if (interaction.customId.startsWith('reservation_modifiermodal_')) {
        await reservationCommand.handleModifierModal(interaction);
      } else if (interaction.customId.startsWith('reservation_')) {
        await reservationCommand.handleModal(interaction);
      }
      if (interaction.customId === 'ticket_modal') {
        await ticketCommand.handleTicketModal(interaction);
      }
      if (interaction.customId.startsWith('rumeur_modal_')) {
        await rumeursCommand.handleModal(interaction);
      }
      if (interaction.customId.startsWith('personnage_jetmodal_')) {
        await personnageCommand.handleJetModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('personnage_transferermodal_')) {
        await personnageCommand.handleTransfererModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('colonie_navireconstruiremodal_')) {
        await colonieCommand.handleNavireConstruireModal(interaction);
      }
      if (interaction.customId.startsWith('navire_armermodal|')) {
        await navireCommand.handleArmerModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('navire_recrutermodal|')) {
        await navireCommand.handleRecruterModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('butin_distribuermodal_')) {
        await butinCommand.handleDistribuerModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('navire_imagemodal_')) {
        await navireCommand.handleImageModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('echange_nomciblemodal|')) {
        await echangeNavalCommand.handleNomCibleModal(interaction);
      }
      if (interaction.customId.startsWith('echange_navirenommodal|')) {
        await echangeNavalCommand.handleNavireNomModal(interaction);
      }
      if (interaction.customId.startsWith('echange_panierqte|')) {
        await echangeNavalCommand.handleEchangePanierQteModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('colonie_ressourcesmjmodal|')) {
        await colonieCommand.handleRessourcesMJModalSubmit(interaction);
      }
      if (interaction.customId.startsWith('navire_editmjmodal|')) {
        await navireCommand.handleEditMJModalSubmit(interaction);
      }
    }

  } catch (err) {
    console.error('Erreur interaction :', err);
    await repondreErreur(interaction, err);
  }
});

// Toute exception non rattrapée par un handler laissait jusqu'ici l'interaction
// SANS réponse : Discord affiche « L'application ne répond pas » au bout de 3
// secondes, sans rien dire de plus au joueur — et le bug ne se voyait que dans
// les logs du serveur. On répond donc toujours quelque chose.
//
// Le canal de réponse dépend de l'état de l'interaction : si un handler a déjà
// répondu (ou différé) avant de planter, `reply` lèverait InteractionAlreadyReplied
// et on masquerait l'erreur d'origine derrière une seconde — d'où followUp dans
// ce cas.
async function repondreErreur(interaction, err) {
  // 10062 = Unknown interaction : le jeton a expiré (>3 s sans réponse, ou bot
  // redémarré pendant l'attente). Plus personne n'écoute, toute tentative de
  // réponse relancerait la même erreur.
  if (err.code === 10062) return;
  // Les interactions sans réponse possible (autocomplétion) n'ont ni reply ni followUp.
  if (!interaction.isRepliable || !interaction.isRepliable()) return;

  const message = "❌ Une erreur inattendue est survenue — l'action n'a pas été prise en compte. "
    + 'Réessayez ; si cela persiste, signalez-le à un MJ.';

  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: message, flags: 64 });
    } else {
      await interaction.reply({ content: message, flags: 64 });
    }
  } catch (err2) {
    // Dernier recours : ne jamais laisser l'avertisseur d'incendie déclencher
    // lui-même un incendie (unhandledRejection en cascade).
    console.error('Impossible de notifier le joueur de l\'erreur :', err2);
  }
}

client.on('guildMemberAdd', async member => {
  try {
    await captchaCommand.handleMemberJoin(member);
  } catch (err) {
    console.error('Erreur guildMemberAdd :', err);
  }
});

client.on('messageCreate', async message => {
  try {
    await captchaCommand.handleVerifyMessage(message);
  } catch (err) {
    console.error('Erreur messageCreate :', err);
  }
});

client.on('guildMemberRemove', async member => {
  try {
    await captchaCommand.handleMemberLeave(member);
  } catch (err) {
    console.error('Erreur guildMemberRemove :', err);
  }
});

client.login(process.env.DISCORD_TOKEN);

process.on('unhandledRejection', (error) => {
  console.error('Erreur non gérée :', error);
});