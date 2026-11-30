// commands/colonie.js
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const Colonie = require('../models/Colonie');
const Personnage = require('../models/Personnage');
const Navire = require('../models/Navire');
const EchangeNaval = require('../models/EchangeNaval');
const gameData = require('../config/gameData');
const { verifierEtAvancerTour } = require('../utils/etatJeu');
const { rattraperProduction, getCapaciteStockage } = require('../utils/colonies');
const navireCommand = require('./navire');
const echangeNaval = require('./echangenaval');

const { estMJ } = require('../utils/permissions');
const { trouverParNom } = require('../utils/recherche');
const { getPersonnageActif, resoudrePersonnage, debiterOr } = require('../utils/personnages');

function libelleGouverneur(gouverneurId) {
  return gouverneurId ? `<@${gouverneurId}>` : '*Vacant (aucun gouverneur)*';
}

// Valeur spéciale du menu MJ : « inventer une ressource » plutôt que d'en
// choisir une au catalogue (voir handleRessourcesMJSelect).
const RESSOURCE_PERSONNALISEE = '__perso__';

// Emoji par défaut d'une ressource inventée par le MJ — les denrées prévues au
// jeu ont le leur (gameData.RESSOURCES_SECONDAIRES).
const EMOJI_RESSOURCE_PERSO = '📦';

// Clé de stockage d'une ressource nommée librement. Une clé de Map Mongoose ne
// peut pas contenir de point, et on veut que « Perles Noires », « perles
// noires » et « Perles  noires » désignent le MÊME stock — d'où le slug :
// minuscules, accents retirés, espaces en tirets, tout le reste écarté.
function slugRessource(nom) {
  return nom
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

// Libellé affichable d'une ressource secondaire, qu'elle vienne du catalogue ou
// qu'un MJ l'ait inventée (son nom est alors dans colonie.ressourcesLabels).
function libelleRessource(colonie, cle) {
  const def = gameData.RESSOURCES_SECONDAIRES[cle];
  if (def) return `${def.emoji} ${def.label}`;
  const perso = colonie.ressourcesLabels?.get(cle);
  return `${EMOJI_RESSOURCE_PERSO} ${perso || cle}`;
}

function slotsOccupes(colonie) {
  return Object.keys(gameData.BATIMENTS)
    .filter(cle => colonie.batiments[cle].niveau > 0 || colonie.batiments[cle].enConstruction)
    .length;
}

// UN SEUL chantier à la fois par colonie. Une construction/amélioration durant
// exactement 1 tour (voir handleBatimentSelect : tourFinConstruction = tour + 1),
// cette règle revient à « un seul bâtiment constructible par tour ». Auparavant,
// une colonie assez riche pouvait lancer les 7 bâtiments le même tour et les voir
// tous sortir de terre au suivant.
//
// Conséquence sur le rythme de développement — toutes les colonies ayant
// désormais 7 slots (gameData.SLOTS_COLONIE) et les 7 bâtiments allant au niveau
// 5, amener une colonie à son maximum demande au MINIMUM 7 × 5 = 35 tours, soit
// ≈ 175 jours IRL (1 tour = 5 jours). C'est un PLANCHER : il suppose de payer
// chaque niveau sans jamais attendre les ressources (le Bois/Pierre produits et
// le plafond de l'Entrepôt allongent le délai réel, surtout en début de partie où
// rien ne produit encore).
// Renvoie la clé du bâtiment en travaux, ou null si le chantier est libre.
function batimentEnTravaux(colonie) {
  return Object.keys(gameData.BATIMENTS).find(cle => colonie.batiments[cle].enConstruction) || null;
}

// Anciennement /colonies — liste paginée (lecture seule), réutilisée par le
// sous-commande "liste" et par "voir" quand aucun nom n'est donné et que
// l'appelant n'est gouverneur d'aucune colonie.
const LIGNES_PAR_EMBED_LISTE = 20;

function ligneColonieListe(colonie) {
  const etat = gameData.ETATS_COLONIE[colonie.etat].label;
  return `🏝️ **${colonie.nom}** — ${colonie.faction} · ${libelleGouverneur(colonie.gouverneurId)} · ${etat}`;
}

async function listerColonies(interaction) {
  const toutesLesColonies = await Colonie.find().sort({ nom: 1 });
  if (toutesLesColonies.length === 0) {
    return interaction.reply({ content: 'Aucune colonie fondée pour le moment.', flags: 64 });
  }

  const lignes = toutesLesColonies.map(ligneColonieListe);
  const embeds = [];
  for (let i = 0; i < lignes.length; i += LIGNES_PAR_EMBED_LISTE) {
    const groupe = lignes.slice(i, i + LIGNES_PAR_EMBED_LISTE);
    const embed = new EmbedBuilder().setColor(0x2C6E91).setDescription(groupe.join('\n'));
    if (i === 0) embed.setTitle(`🏝️ Colonies (${toutesLesColonies.length})`);
    embeds.push(embed);
  }
  return interaction.reply({ embeds: embeds.slice(0, 10) });
}

// Détail chiffré du bénéfice d'un bâtiment À SON NIVEAU ACTUEL (ex. « +50
// Bois/tour » pour une Scierie niveau 3) — complète la description générique de
// gameData.BATIMENTS par le rendement réel ici et maintenant. '' pour un
// bâtiment non construit (niveau 0) ou dont l'effet ne se chiffre pas par
// niveau (Chantier naval : capacité + réparation, montré ailleurs). Les tables
// sont indexées niveau 1 → 5 (index 0 = niveau 1), voir gameData.BATIMENTS.
function detailNiveauBatiment(cle, niveau) {
  if (niveau <= 0) return '';
  const i = niveau - 1;
  const def = gameData.BATIMENTS[cle];
  switch (cle) {
    case 'fort':
      return ` — actuellement : garnison ${def.garnison[i]} h., canons côtiers ${def.canonsCotiers[i]}`;
    case 'port':
      return ` — actuellement : +${def.orParTour[i]} Pistoles/tour (au gouverneur)`;
    case 'chantierNaval':
      return ` — actuellement : jusqu'à ${def.capaciteNavires[i]} navire(s) en construction, réparation ${def.reparationPvParTour[i]} PV/tour`;
    case 'scierie':
      return ` — actuellement : +${def.boisParTour[i]} Bois/tour`;
    case 'carriere':
      return ` — actuellement : +${def.pierreParTour[i]} Pierre/tour`;
    case 'ferme':
      return ` — actuellement : +${def.orParTour[i]} Pistoles/tour, +${def.reconstitutionParTour[i]} recrues/tour (réserve)`;
    case 'entrepot':
      return ` — actuellement : stockage Bois/Pierre porté à ${def.capaciteParNiveau[i]}`;
    default:
      return '';
  }
}

function construireEmbedColonie(colonie, resumeProduction = null) {
  const etat = gameData.ETATS_COLONIE[colonie.etat];
  const capacite = getCapaciteStockage(colonie);

  const embed = new EmbedBuilder()
    .setTitle(`🏝️ ${colonie.nom}`)
    .setColor(0x2C6E91)
    .addFields(
      { name: 'Faction', value: colonie.faction, inline: true },
      { name: 'Gouverneur', value: libelleGouverneur(colonie.gouverneurId), inline: true },
      { name: 'Slots occupés', value: `${slotsOccupes(colonie)} / ${gameData.SLOTS_COLONIE}`, inline: true },
      { name: 'État', value: `${etat.label} (production ×${etat.multiplicateur})`, inline: true },
      { name: '🪵 Bois', value: `${colonie.bois} / ${capacite}`, inline: true },
      { name: '🪨 Pierre', value: `${colonie.pierre} / ${capacite}`, inline: true }
    );

  // Denrées prévues au jeu PUIS ressources inventées par le MJ (voir
  // ressourcesPersonnalisees) : les secondes se stockent dans la même Map, il
  // faut donc parcourir la Map elle-même et pas seulement le catalogue, sinon
  // une ressource personnalisée resterait invisible dans la fiche.
  const ressourcesSecondaires = [...colonie.ressources.entries()]
    .filter(([, quantite]) => quantite)
    .map(([cle, quantite]) => `${libelleRessource(colonie, cle)} — ${quantite} / ${capacite}`);
  if (ressourcesSecondaires.length > 0) {
    embed.addFields({ name: 'Ressources secondaires', value: ressourcesSecondaires.join('\n') });
  }

  const lignesBatiments = [];
  for (const [cle, def] of Object.entries(gameData.BATIMENTS)) {
    const bat = colonie.batiments[cle];
    if (colonie.batimentsInterdits.includes(cle)) {
      lignesBatiments.push(`~~${def.label}~~ — impossible sur cette île`);
      continue;
    }
    // À quoi sert ce bâtiment (gameData.BATIMENTS[...].description) — affiché
    // sous CHAQUE bâtiment, construit ou non, pour qu'un joueur voie d'un coup
    // d'œil l'intérêt de chacun sans avoir à connaître le jeu par cœur.
    const interet = `\n_↳ ${def.description}${detailNiveauBatiment(cle, bat.niveau)}_`;
    if (bat.enConstruction) {
      const cible = def.niveaux[bat.niveau];
      lignesBatiments.push(`🚧 ${def.label} — **${cible}** (niv. ${bat.niveau + 1}) en construction, fin au tour ${bat.tourFinConstruction}${interet}`);
    } else if (bat.niveau > 0) {
      lignesBatiments.push(`${def.label} — **${def.niveaux[bat.niveau - 1]}** (niv. ${bat.niveau}/5)${interet}`);
    } else {
      lignesBatiments.push(`${def.label} — non construit${interet}`);
    }
  }
  embed.addFields({ name: 'Bâtiments', value: lignesBatiments.join('\n') });

  const nivFort = colonie.batiments.fort.niveau;
  if (nivFort > 0) {
    // Nombre RÉEL de pièces par calibre (gameData.CANONS_FORT_PAR_NIVEAU) —
    // ce que canonsCotiers ne donnait qu'en texte ("12 livres (batteries
    // multiples)") avant que ces canons aient une vraie valeur de combat (voir
    // commands/batailleterrestre.js#puissanceCanonsCamp, et le Fort en défense
    // navale dans commands/bataillenavale.js#handleDefendreColonieSelect).
    const canonsFort = gameData.CANONS_FORT_PAR_NIVEAU[nivFort - 1];
    const totalCanonsFort = canonsFort.quatre + canonsFort.douze + canonsFort.vingtQuatre;
    embed.addFields({
      name: '🛡️ Défenses',
      value: `Garnison : ${gameData.BATIMENTS.fort.garnison[nivFort - 1]} hommes · `
        + `Canons côtiers : 4lb ${canonsFort.quatre} · 12lb ${canonsFort.douze} · 24lb ${canonsFort.vingtQuatre} (${totalCanonsFort} au total)`
    });
  }

  if (colonie.batiments.ferme.niveau > 0 || colonie.reservePersonnel > 0) {
    embed.addFields({
      name: '👨‍🌾 Réserve de recrues (Ferme)',
      value: `${colonie.reservePersonnel} — plafond de recrutement pour un navire rattaché ce tour-ci (voir /navire, bouton Recruter ; le coût en Pistoles reste inchangé)`
    });
  }

  if (resumeProduction && resumeProduction.tours > 0 &&
      (resumeProduction.bois || resumeProduction.pierre || resumeProduction.or || resumeProduction.personnel || resumeProduction.constructionsTerminees.length)) {
    const lignes = [];
    if (resumeProduction.bois) lignes.push(`+${resumeProduction.bois} Bois`);
    if (resumeProduction.pierre) lignes.push(`+${resumeProduction.pierre} Pierre`);
    if (resumeProduction.or) lignes.push(`+${resumeProduction.or} Pistoles (au gouverneur)`);
    if (resumeProduction.personnel) lignes.push(`+${resumeProduction.personnel} recrues (réserve de la Ferme)`);
    if (resumeProduction.constructionsTerminees.length) {
      lignes.push(`Constructions terminées : ${resumeProduction.constructionsTerminees.join(' · ')}`);
    }
    embed.addFields({ name: `📈 Production rattrapée (${resumeProduction.tours} tour(s))`, value: lignes.join('\n') });
  }

  return embed;
}

function construireBoutons(colonie) {
  const rangees = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`colonie_construire_${colonie._id}`)
        .setLabel('🏗️ Construire')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`colonie_navireconstruire_${colonie._id}`)
        .setLabel('⛵ Construire un navire')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`colonie_echange_${colonie._id}`)
        .setLabel('🤝 Commercer')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`colonie_actualiser_${colonie._id}`)
        .setLabel('🔄 Actualiser')
        .setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`colonie_etat_${colonie._id}`)
        .setLabel('⚙️ État (MJ)')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`colonie_ressourcesmj_${colonie._id}`)
        .setLabel('💰 Ressources (MJ)')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`colonie_gouverneurmj_${colonie._id}`)
        .setLabel('👑 Gouverneur (MJ)')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`colonie_gouverneurmjvacant_${colonie._id}`)
        .setLabel('🚫 Vacance de poste (MJ)')
        .setStyle(ButtonStyle.Danger)
    )
  ];

  // L'ancien siège naval 1v1 (commands/siege.js) est retiré : affronter le
  // Fort d'une colonie se fait maintenant via /bataille navale → 🏰 Défendre
  // une colonie (le gouverneur y engage son Fort face à la flotte assaillante,
  // avec ses propres navires et ceux de ses alliés — voir Navire.estFort).

  return rangees;
}

// Vue standard (embed + boutons) après rattrapage de production
async function vueColonie(colonie) {
  const { etat } = await verifierEtAvancerTour();
  const resume = await rattraperProduction(colonie, etat.tourActuel);
  return {
    embeds: [construireEmbedColonie(colonie, resume)],
    components: construireBoutons(colonie)
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('colonie')
    .setDescription('Afficher et gérer une colonie')
    .addSubcommand(sub =>
      sub.setName('voir')
        .setDescription("Afficher la fiche d'une colonie")
        .addStringOption(opt =>
          opt.setName('nom')
            .setDescription('Nom de la colonie (par défaut : celle dont vous êtes gouverneur)')
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName('liste')
        .setDescription('Liste toutes les colonies existantes')
    )
    .addSubcommandGroup(group =>
      group.setName('mj')
        .setDescription('(MJ) Administration des colonies')
        .addSubcommand(sub =>
          sub.setName('creer')
            .setDescription('Créer une nouvelle colonie')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom de la colonie').setRequired(true))
            .addUserOption(opt => opt.setName('gouverneur').setDescription('Le joueur gouverneur').setRequired(true))
            .addStringOption(opt =>
              opt.setName('interdits')
                .setDescription('Bâtiments impossibles sur cette île, séparés par des virgules (ex: scierie,carriere)')
                .setRequired(false)
            )
        )
        .addSubcommand(sub =>
          sub.setName('supprimer')
            .setDescription('Supprimer définitivement une colonie (irréversible, demande confirmation)')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom de la colonie à supprimer').setRequired(true))
        )
    ),

  async execute(interaction) {
    const groupe = interaction.options.getSubcommandGroup(false);

    if (groupe === 'mj') {
      if (!estMJ(interaction)) {
        return interaction.reply({ content: '❌ Commande réservée au rôle MJ.', flags: 64 });
      }

      const sousMJ = interaction.options.getSubcommand();

      if (sousMJ === 'creer') {
        const nom = interaction.options.getString('nom').trim();
        const gouverneurUser = interaction.options.getUser('gouverneur');
        const interditsBrut = interaction.options.getString('interdits');

        // Unicité insensible à la casse/aux accents (voir utils/recherche.js) :
        // deux colonies « Île-à-Vache » et « ile a vache » rendraient toute
        // recherche par nom ambiguë.
        const existante = await trouverParNom(Colonie, nom);
        if (existante) {
          return interaction.reply({ content: `❌ Une colonie nommée **${existante.nom}** existe déjà.`, flags: 64 });
        }

        const gouverneur = await getPersonnageActif(gouverneurUser.id);
        if (!gouverneur) {
          return interaction.reply({
            content: "❌ Ce joueur n'a pas de personnage validé — impossible de le nommer gouverneur.",
            flags: 64
          });
        }

        // Plafond par PERSONNAGE : chacun des personnages d'un joueur peut
        // gouverner sa propre colonie, comme chacun peut avoir sa flotte.
        const colonieExistante = await Colonie.findOne({ gouverneurPersonnageId: gouverneur._id });
        if (colonieExistante) {
          return interaction.reply({
            content: `❌ **${gouverneur.nomPersonnage}** gouverne déjà **${colonieExistante.nom}** — un personnage ne peut gouverner qu'une colonie à la fois pour l'instant.`,
            flags: 64
          });
        }

        let batimentsInterdits = [];
        if (interditsBrut) {
          batimentsInterdits = interditsBrut.split(',').map(s => s.trim()).filter(Boolean);
          const invalides = batimentsInterdits.filter(b => !gameData.BATIMENTS[b]);
          if (invalides.length > 0) {
            return interaction.reply({
              content: `❌ Bâtiment(s) inconnu(s) : ${invalides.join(', ')}. Valides : ${Object.keys(gameData.BATIMENTS).join(', ')}`,
              flags: 64
            });
          }
        }

        const { etat } = await verifierEtAvancerTour();

        await Colonie.create({
          nom,
          faction: gouverneur.affiliation,
          gouverneurId: gouverneurUser.id,
          gouverneurPersonnageId: gouverneur._id,
          batimentsInterdits,
          dernierTourProduction: etat.tourActuel
        });

        return interaction.reply(
          `✅ Colonie **${nom}** créée (${gameData.SLOTS_COLONIE} slots, faction ${gouverneur.affiliation}, gouverneur <@${gouverneurUser.id}>).\n` +
          `Utilisez \`/colonie voir nom:${nom}\` pour la gérer.`
        );
      }

      if (sousMJ === 'supprimer') {
        const nom = interaction.options.getString('nom').trim();
        const colonie = await trouverParNom(Colonie, nom);
        if (!colonie) {
          return interaction.reply({ content: `❌ Aucune colonie nommée **${nom}**.`, flags: 64 });
        }

        const embed = new EmbedBuilder()
          .setTitle('⚠️ Confirmer la suppression')
          .setColor(0x8B0000)
          .setDescription(
            `Vous êtes sur le point de supprimer **définitivement** **${colonie.nom}** ` +
            `(${colonie.gouverneurId ? `gouverneur <@${colonie.gouverneurId}>` : 'sans gouverneur'}).\n` +
            `Cette action est **irréversible** : bâtiments, ressources stockées et échanges en attente seront perdus. ` +
            `Les navires rattachés à cette colonie ne sont **pas** supprimés (juste détachés — plus de réparation possible tant que non rattachés ailleurs).`
          );

        const confirmer = new ButtonBuilder().setCustomId(`coloniemj_supprimerconfirme_${colonie._id}`).setLabel('🗑️ Supprimer définitivement').setStyle(ButtonStyle.Danger);
        const annuler = new ButtonBuilder().setCustomId('coloniemj_supprimerannule').setLabel('Annuler').setStyle(ButtonStyle.Secondary);

        return interaction.reply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(confirmer, annuler)], flags: 64 });
      }
      return;
    }

    const sous = interaction.options.getSubcommand();

    if (sous === 'liste') {
      return listerColonies(interaction);
    }

    // sous === 'voir'
    const nom = interaction.options.getString('nom');
    let colonie;

    if (nom) {
      colonie = await trouverParNom(Colonie, nom);
      if (!colonie) {
        return interaction.reply({ content: `❌ Aucune colonie nommée **${nom.trim()}**.`, flags: 64 });
      }
    } else {
      // « Ma » colonie = celle du personnage incarné. Chercher par userId
      // renverrait celle de son autre personnage s'il en gouverne une.
      const moi = await getPersonnageActif(interaction.user.id);
      colonie = moi ? await Colonie.findOne({ gouverneurPersonnageId: moi._id }) : null;
      if (!colonie) {
        return listerColonies(interaction);
      }
    }

    return interaction.reply(await vueColonie(colonie));
  },

  // Anciennement /coloniemj supprimer (confirmation de suppression irréversible).
  async handleSupprimerConfirmeButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [], embeds: [] });
    }

    const colonieId = interaction.customId.replace('coloniemj_supprimerconfirme_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.update({ content: '❌ Cette colonie a déjà été supprimée.', components: [], embeds: [] });
    }

    // Un navire rattaché à une colonie supprimée perd juste la possibilité de
    // réparer (voir commands/navire.js) — il n'est pas supprimé lui-même.
    await Navire.updateMany({ colonieId: colonie._id }, { colonieId: null });
    // Sans filtre de statut : un brouillon d'échange (voir models/EchangeNaval.js)
    // pointe déjà vers cette colonie dès sa création, pas seulement une fois envoyé.
    await EchangeNaval.deleteMany({ colonieId: colonie._id });

    await Colonie.deleteOne({ _id: colonie._id });

    return interaction.update({
      content: `🗑️ **${colonie.nom}** a été supprimée définitivement.`,
      embeds: [],
      components: []
    });
  },

  async handleSupprimerAnnuleButton(interaction) {
    return interaction.update({ content: '❌ Suppression annulée.', embeds: [], components: [] });
  },

  // ------------------------------------------------------------------
  // BOUTONS
  // ------------------------------------------------------------------

  async handleActualiserButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_actualiser_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }
    return interaction.update(await vueColonie(colonie));
  },

  async handleConstruireButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_construire_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    if (interaction.user.id !== colonie.gouverneurId && !estMJ(interaction)) {
      return interaction.reply({
        content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut construire.',
        flags: 64
      });
    }

    // Rattraper avant de proposer les options (les constructions finies libèrent des choix)
    const { etat } = await verifierEtAvancerTour();
    await rattraperProduction(colonie, etat.tourActuel);

    const enTravaux = batimentEnTravaux(colonie);
    if (enTravaux) {
      const batTravaux = colonie.batiments[enTravaux];
      return interaction.reply({
        content: `❌ **${colonie.nom}** ne peut mener qu'un seul chantier à la fois — **${gameData.BATIMENTS[enTravaux].label}** est déjà en travaux (fin au tour ${batTravaux.tourFinConstruction}).`,
        flags: 64
      });
    }

    const slotsLibres = slotsOccupes(colonie) < gameData.SLOTS_COLONIE;

    const options = [];
    for (const [cle, def] of Object.entries(gameData.BATIMENTS)) {
      const bat = colonie.batiments[cle];
      if (colonie.batimentsInterdits.includes(cle)) continue;
      if (bat.enConstruction) continue;
      if (bat.niveau >= 5) continue;
      if (bat.niveau === 0 && !slotsLibres) continue; // nouveau bâtiment mais plus de slot

      const cout = def.couts[bat.niveau];
      const coutTexte = [
        cout.or ? `${cout.or} Pistoles` : null,
        cout.bois ? `${cout.bois} Bois` : null,
        cout.pierre ? `${cout.pierre} Pierre` : null
      ].filter(Boolean).join(' · ');

      options.push({
        label: `${def.label} → ${def.niveaux[bat.niveau]} (niv. ${bat.niveau + 1})`,
        description: coutTexte.substring(0, 100),
        value: cle
      });
    }

    if (options.length === 0) {
      return interaction.reply({
        content: '❌ Rien à construire : slots pleins, bâtiments au maximum, ou travaux déjà en cours partout.',
        flags: 64
      });
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId(`colonie_batselect_${colonie._id}`)
      .setPlaceholder('Choisissez le bâtiment à construire/améliorer')
      .addOptions(options);

    const annuler = new ButtonBuilder()
      .setCustomId(`colonie_annuler_${colonie._id}`)
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary);

    return interaction.update({
      embeds: interaction.message.embeds,
      components: [
        new ActionRowBuilder().addComponents(select),
        new ActionRowBuilder().addComponents(annuler)
      ]
    });
  },

  async handleEtatButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_etat_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    const options = Object.entries(gameData.ETATS_COLONIE).map(([cle, def]) => ({
      label: `${def.label} (production ×${def.multiplicateur})`,
      value: cle,
      default: colonie.etat === cle
    }));

    const select = new StringSelectMenuBuilder()
      .setCustomId(`colonie_etatselect_${colonie._id}`)
      .setPlaceholder('Choisissez le nouvel état')
      .addOptions(options);

    const annuler = new ButtonBuilder()
      .setCustomId(`colonie_annuler_${colonie._id}`)
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary);

    return interaction.update({
      embeds: interaction.message.embeds,
      components: [
        new ActionRowBuilder().addComponents(select),
        new ActionRowBuilder().addComponents(annuler)
      ]
    });
  },

  async handleAnnulerButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_annuler_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }
    return interaction.update(await vueColonie(colonie));
  },

  // Ouvre le flux de construction de navire (voir commands/navire.js) : accessible
  // à tout joueur avec un personnage validé, pas réservé au gouverneur — beaucoup
  // de capitaines n'auront qu'un équipage, pas de colonie à administrer.
  async handleNavireConstruireButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_navireconstruire_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    if (colonie.batiments.chantierNaval.niveau === 0) {
      return interaction.reply({ content: `❌ **${colonie.nom}** n'a pas de chantier naval.`, flags: 64 });
    }

    const modal = new ModalBuilder()
      .setCustomId(`colonie_navireconstruiremodal_${colonieId}`)
      .setTitle('Construire un navire');

    const nomInput = new TextInputBuilder()
      .setCustomId('nom')
      .setLabel('Nom du navire')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(nomInput));
    return interaction.showModal(modal);
  },

  async handleNavireConstruireModal(interaction) {
    const colonieId = interaction.customId.replace('colonie_navireconstruiremodal_', '');
    const nom = interaction.fields.getTextInputValue('nom');
    return navireCommand.demarrerConstruction(interaction, colonieId, nom);
  },

  // Ouvre le flux de don de ressources à un navire (voir commands/echangenaval.js).
  async handleEchangeButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_echange_', '');
    return echangeNaval.demarrerDepuisColonie(interaction, colonieId);
  },

  // Anciennement /coloniemj ressources — bouton MJ sur une colonie existante.
  async handleRessourcesMJButton(interaction) {
    const colonieId = interaction.customId.replace('colonie_ressourcesmj_', '');
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    // Les ressources déjà inventées sur CETTE colonie s'ajoutent au catalogue :
    // sans ça, le MJ ne pourrait jamais réajuster un stock qu'il a lui-même
    // créé (il en recréerait un à chaque fois, au nom près).
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    const persos = [...colonie.ressources.keys()]
      .filter(cle => !gameData.RESSOURCES_SECONDAIRES[cle])
      .map(cle => ({ label: (colonie.ressourcesLabels?.get(cle) || cle).slice(0, 100), value: cle }));

    const select = new StringSelectMenuBuilder()
      .setCustomId(`colonie_ressourcesmjselect_${colonieId}`)
      .setPlaceholder('Choisissez la ressource à modifier')
      .addOptions([
        { label: 'Bois', value: 'bois' },
        { label: 'Pierre', value: 'pierre' },
        { label: 'Recrues (réserve de la Ferme)', value: 'recrues' },
        ...Object.entries(gameData.RESSOURCES_SECONDAIRES).map(([cle, def]) => ({ label: def.label, value: cle })),
        ...persos,
        { label: '✨ Nouvelle ressource (nom libre)', description: 'Inventez-la : perles noires, bois d\'ébène…', value: RESSOURCE_PERSONNALISEE }
      ].slice(0, 25));

    return interaction.reply({
      content: 'Quelle ressource voulez-vous ajuster ?',
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  async handleRessourcesMJSelect(interaction) {
    if (!estMJ(interaction)) {
      return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [] });
    }
    const colonieId = interaction.customId.replace('colonie_ressourcesmjselect_', '');
    const ressource = interaction.values[0];

    const modal = new ModalBuilder()
      .setCustomId(`colonie_ressourcesmjmodal|${colonieId}|${ressource}`)
      .setTitle('Ajuster la ressource');

    // Ressource inventée : le MJ la baptise ici même, au moment de la
    // distribuer. Le nom devient à la fois le libellé affiché et (une fois
    // slugifié) la clé de stockage.
    if (ressource === RESSOURCE_PERSONNALISEE) {
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('nom')
          .setLabel('Nom de la ressource')
          .setPlaceholder('ex : Perles noires, Bois d\'ébène, Cochenille')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(40)
          .setRequired(true)
      ));
    }

    const quantiteInput = new TextInputBuilder()
      .setCustomId('quantite')
      .setLabel('Quantité (négative pour retirer)')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
    return interaction.showModal(modal);
  },

  async handleRessourcesMJModalSubmit(interaction) {
    const [, colonieId, choix] = interaction.customId.split('|');
    const quantite = parseInt(interaction.fields.getTextInputValue('quantite').trim(), 10);

    if (Number.isNaN(quantite) || quantite === 0) {
      return interaction.reply({ content: '❌ La quantité doit être un entier non nul.', flags: 64 });
    }
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    // Ressource inventée : on la baptise maintenant. Le slug sert de clé, le nom
    // tapé est mémorisé pour l'affichage (voir libelleRessource).
    let ressource = choix;
    let nomPerso = null;
    if (choix === RESSOURCE_PERSONNALISEE) {
      nomPerso = interaction.fields.getTextInputValue('nom').trim();
      ressource = slugRessource(nomPerso);
      if (!ressource) {
        return interaction.reply({ content: '❌ Ce nom ne contient aucun caractère utilisable (lettres ou chiffres).', flags: 64 });
      }
      if (['bois', 'pierre', 'recrues'].includes(ressource)) {
        return interaction.reply({ content: `❌ « ${nomPerso} » est une ressource principale — choisissez-la directement dans le menu.`, flags: 64 });
      }
    }

    const estPrincipale = ressource === 'bois' || ressource === 'pierre';
    const estPersonnel = ressource === 'recrues';
    const label = estPersonnel
      ? 'recrue(s)'
      : estPrincipale
        ? (ressource === 'bois' ? 'Bois' : 'Pierre')
        : (gameData.RESSOURCES_SECONDAIRES[ressource]?.label || nomPerso || colonie.ressourcesLabels?.get(ressource) || ressource);
    const stockActuel = estPersonnel ? colonie.reservePersonnel : estPrincipale ? colonie[ressource] : (colonie.ressources.get(ressource) || 0);

    if (stockActuel + quantite < 0) {
      return interaction.reply({ content: `❌ **${colonie.nom}** n'a que ${stockActuel} ${label}.`, flags: 64 });
    }

    // La réserve de recrues n'est pas une ressource physique : pas de plafond
    // d'Entrepôt (voir models/Colonie.js#reservePersonnel).
    if (!estPersonnel) {
      const capacite = getCapaciteStockage(colonie);
      if (stockActuel + quantite > capacite) {
        return interaction.reply({
          content: `❌ **${colonie.nom}** ne peut stocker que ${capacite} ${label} (capacité de l'Entrepôt). Ajout refusé, le surplus serait perdu.`,
          flags: 64
        });
      }
    }

    const nouveauStock = stockActuel + quantite;
    if (estPersonnel) {
      colonie.reservePersonnel = nouveauStock;
    } else if (estPrincipale) {
      colonie[ressource] = nouveauStock;
    } else {
      colonie.ressources.set(ressource, nouveauStock);
      // Mémorise le nom tapé (première distribution, ou renommage si le MJ
      // réécrit le même slug autrement). Un stock retombé à zéro garde son
      // libellé : le MJ le reverra tel quel s'il en redistribue.
      if (nomPerso && !gameData.RESSOURCES_SECONDAIRES[ressource]) {
        colonie.ressourcesLabels.set(ressource, nomPerso);
      }
    }
    await colonie.save();

    return interaction.reply(`✅ ${quantite >= 0 ? '+' : ''}${quantite} ${label} pour **${colonie.nom}** (nouveau stock : ${nouveauStock}).`);
  },

  // Anciennement /coloniemj gouverneur — bouton MJ sur une colonie existante.
  async handleGouverneurMJButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }
    const colonieId = interaction.customId.replace('colonie_gouverneurmj_', '');

    const select = new UserSelectMenuBuilder()
      .setCustomId(`colonie_gouverneurmjselect_${colonieId}`)
      .setPlaceholder('Choisissez le nouveau gouverneur')
      .setMinValues(1)
      .setMaxValues(1);

    return interaction.reply({
      content: 'Choisissez le nouveau gouverneur :',
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  async handleGouverneurMJSelect(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }
    const colonieId = interaction.customId.replace('colonie_gouverneurmjselect_', '');
    const nouveauUser = interaction.users.first();

    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.update({ content: '❌ Colonie introuvable (supprimée ?).', components: [] });
    }

    // C'est le personnage incarné qui prend le poste — et il est enregistré comme
    // tel sur la colonie, car c'est SA bourse que créditera la production d'Or
    // (voir utils/colonies.js#rattraperProduction).
    const personnage = await getPersonnageActif(nouveauUser.id);
    if (!personnage) {
      return interaction.update({
        content: "❌ Ce joueur n'a pas de personnage validé — impossible de le nommer gouverneur.",
        components: []
      });
    }

    // Pour l'instant, un PERSONNAGE ne peut gouverner qu'une seule colonie.
    const colonieExistante = await Colonie.findOne({
      gouverneurPersonnageId: personnage._id,
      _id: { $ne: colonie._id }
    });
    if (colonieExistante) {
      return interaction.update({
        content: `❌ **${personnage.nomPersonnage}** gouverne déjà **${colonieExistante.nom}** — un personnage ne peut gouverner qu'une colonie à la fois pour l'instant.`,
        components: []
      });
    }

    colonie.gouverneurId = nouveauUser.id;
    colonie.gouverneurPersonnageId = personnage._id;
    await colonie.save();

    return interaction.update({
      content: `✅ <@${nouveauUser.id}> (**${personnage.nomPersonnage}**) est désormais gouverneur de **${colonie.nom}**.`,
      components: []
    });
  },

  // handleGouverneurMJSelect force à choisir un nouveau gouverneur (UserSelectMenu
  // min 1) : sans ce bouton, impossible de simplement libérer le poste (ex. le
  // gouverneur quitte le serveur ou perd son personnage) sans en assigner un
  // autre dans la foulée — la colonie reste alors bloquée en accès MJ uniquement
  // (voir handleBatimentSelect/handleEchangeButton) jusqu'à réassignation.
  async handleGouverneurMJVacantButton(interaction) {
    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }
    const colonieId = interaction.customId.replace('colonie_gouverneurmjvacant_', '');
    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.update({ content: '❌ Colonie introuvable (supprimée ?).', embeds: [], components: [] });
    }

    colonie.gouverneurId = null;
    // Les deux identités sont vacantes ensemble : laisser gouverneurPersonnageId
    // renseigné ferait créditer l'Or de production à un ex-gouverneur.
    colonie.gouverneurPersonnageId = null;
    await colonie.save();

    const vue = await vueColonie(colonie);
    return interaction.update({
      content: `🚫 **${colonie.nom}** n'a plus de gouverneur (poste vacant) — seul un MJ peut agir dessus jusqu'à réassignation.`,
      ...vue
    });
  },

  // ------------------------------------------------------------------
  // SELECT MENUS
  // ------------------------------------------------------------------

  async handleBatimentSelect(interaction) {
    const colonieId = interaction.customId.replace('colonie_batselect_', '');
    const cleBatiment = interaction.values[0];

    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    // Revérifier la permission au moment du choix (pas seulement à l'ouverture du menu)
    if (interaction.user.id !== colonie.gouverneurId && !estMJ(interaction)) {
      return interaction.reply({
        content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut construire.',
        flags: 64
      });
    }

    const { etat } = await verifierEtAvancerTour();
    await rattraperProduction(colonie, etat.tourActuel);

    const bat = colonie.batiments[cleBatiment];
    const def = gameData.BATIMENTS[cleBatiment];

    // Revalidation complète (les options du menu peuvent dater)
    if (colonie.batimentsInterdits.includes(cleBatiment)) {
      return interaction.reply({ content: `❌ ${def.label} est impossible sur cette île.`, flags: 64 });
    }
    // Un seul chantier à la fois (voir batimentEnTravaux) — revérifié ici, car
    // un autre chantier a pu démarrer depuis l'ouverture du menu.
    const enTravaux = batimentEnTravaux(colonie);
    if (enTravaux) {
      const memeBatiment = enTravaux === cleBatiment;
      return interaction.reply({
        content: memeBatiment
          ? `❌ ${def.label} est déjà en travaux (fin au tour ${bat.tourFinConstruction}).`
          : `❌ **${colonie.nom}** ne peut mener qu'un seul chantier à la fois — **${gameData.BATIMENTS[enTravaux].label}** est déjà en travaux (fin au tour ${colonie.batiments[enTravaux].tourFinConstruction}).`,
        flags: 64
      });
    }
    if (bat.niveau >= 5) {
      return interaction.reply({ content: `❌ ${def.label} est déjà au niveau maximum.`, flags: 64 });
    }
    if (bat.niveau === 0 && slotsOccupes(colonie) >= gameData.SLOTS_COLONIE) {
      return interaction.reply({ content: `❌ Tous les slots de ${colonie.nom} sont occupés.`, flags: 64 });
    }

    const cout = def.couts[bat.niveau];

    // Le personnage qui gouverne : c'est sa bourse qui paie la construction.
    const gouverneur = await resoudrePersonnage(colonie.gouverneurPersonnageId, colonie.gouverneurId);
    if (!gouverneur) {
      return interaction.reply({ content: '❌ Le gouverneur n\'a plus de personnage validé.', flags: 64 });
    }

    const manques = [];
    if (gouverneur.or < cout.or) manques.push(`Pistoles : ${gouverneur.or}/${cout.or} (portefeuille du gouverneur)`);
    if (colonie.bois < cout.bois) manques.push(`Bois : ${colonie.bois}/${cout.bois}`);
    if (colonie.pierre < cout.pierre) manques.push(`Pierre : ${colonie.pierre}/${cout.pierre}`);
    if (manques.length > 0) {
      return interaction.reply({ content: `❌ Ressources insuffisantes :\n${manques.join('\n')}`, flags: 64 });
    }

    // Débit atomique AVANT de toucher la colonie : si la bourse a été vidée
    // entre-temps (autre construction, achat au marché), on abandonne sans avoir
    // entamé le stock de la colonie (voir utils/personnages.js#debiterOr).
    if (cout.or > 0 && !await debiterOr(gouverneur, cout.or)) {
      return interaction.reply({
        content: `❌ Pistoles insuffisantes : ${gouverneur.or}/${cout.or} (portefeuille du gouverneur).`,
        flags: 64
      });
    }

    colonie.bois -= cout.bois;
    colonie.pierre -= cout.pierre;
    bat.enConstruction = true;
    bat.tourFinConstruction = etat.tourActuel + 1;
    await colonie.save();

    // Retour à la vue standard, avec confirmation dans le contenu du message
    const vue = await vueColonie(colonie);
    return interaction.update({
      content: `🚧 **${def.label}** → **${def.niveaux[bat.niveau]}** (niv. ${bat.niveau + 1}) lancé — fin au tour ${bat.tourFinConstruction}.`,
      ...vue
    });
  },

  async handleEtatSelect(interaction) {
    const colonieId = interaction.customId.replace('colonie_etatselect_', '');
    const nouvelEtat = interaction.values[0];

    const colonie = await Colonie.findById(colonieId);
    if (!colonie) {
      return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
    }

    if (!estMJ(interaction)) {
      return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
    }

    // Rattraper la production sous l'ANCIEN état avant de changer le multiplicateur
    const { etat } = await verifierEtAvancerTour();
    await rattraperProduction(colonie, etat.tourActuel);

    const ancien = gameData.ETATS_COLONIE[colonie.etat].label;
    colonie.etat = nouvelEtat;
    await colonie.save();

    const vue = await vueColonie(colonie);
    return interaction.update({
      content: `⚙️ État de **${colonie.nom}** : **${ancien}** → **${gameData.ETATS_COLONIE[nouvelEtat].label}**.`,
      ...vue
    });
  }
};