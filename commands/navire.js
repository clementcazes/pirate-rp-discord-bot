// commands/navire.js
// Menu simple centré sur le navire (comme /personnage) : /navire affiche la
// fiche + les actions courantes (armer, réparer) en boutons pour le capitaine
// (ou un MJ). La construction n'a pas de fiche existante à laquelle s'attacher :
// elle démarre depuis le bouton "⛵ Construire un navire" de /colonie (voir
// commands/colonie.js), qui délègue à demarrerConstruction ci-dessous — donc
// accessible à n'importe quel joueur avec un personnage validé, pas seulement
// au gouverneur de la colonie (beaucoup de capitaines n'auront qu'un équipage,
// pas de colonie à administrer). MAIS le chantier d'un AUTRE joueur ne se sert
// pas tout seul : construire là-bas consomme le Bois de SA colonie, donc son
// accord est demandé (DemandeUsageColonie type 'construction'), exactement comme
// pour une réparation ou un recrutement chez lui.
const {
  SlashCommandBuilder,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const mongoose = require('mongoose');
const Navire = require('../models/Navire');
const Personnage = require('../models/Personnage');
const Colonie = require('../models/Colonie');
const MarchePNJ = require('../models/MarchePNJ');
const DemandeUsageColonie = require('../models/DemandeUsageColonie');
const BatailleNavale = require('../models/BatailleNavale');
const DemandeEquipage = require('../models/DemandeEquipage');
const EchangeNaval = require('../models/EchangeNaval');
const gameData = require('../config/gameData');
const grades = require('../config/grades');
const { verifierEtAvancerTour } = require('../utils/etatJeu');
const { rattraperProduction } = require('../utils/colonies');
const navires = require('../utils/navires');
const { genererCarteNavire } = require('../utils/carteNavire');
const echangeNaval = require('./echangenaval');
const equipage = require('./equipage');

const { estMJ } = require('../utils/permissions');
const { trouverParNom } = require('../utils/recherche');
const { lireEntier } = require('../utils/saisie');
const {
  getPersonnageActif,
  getPersonnageProprietaire,
  resoudrePersonnage,
  filtreNaviresDe,
  debiterOr
} = require('../utils/personnages');

// Une demande de réparation/recrutement/construction dans la colonie d'un AUTRE
// joueur (voir DemandeUsageColonie) expire si le gouverneur ne répond pas — même
// délai que les autres flux d'attente du jeu (duel, équipage...).
const DUREE_EXPIRATION_DEMANDE_MS = 10 * 60 * 1000;

async function resoudreEcheances(navire, tourActuel) {
  await navires.verifierEtTerminerConstruction(navire, tourActuel);

  // Deux mécaniques de réparation distinctes (voir handleReparerButton) : au
  // chantier d'une colonie (progressive, rythme = niveau du Chantier naval) ou
  // à vos frais sans colonie (fixe, restauration intégrale à échéance).
  if (navire.statutReparation === 'en_cours' && navire.colonieId) {
    const colonie = await Colonie.findById(navire.colonieId);
    const nivChantier = colonie ? colonie.batiments.chantierNaval.niveau : 0;
    const pvParTour = nivChantier > 0 ? gameData.BATIMENTS.chantierNaval.reparationPvParTour[nivChantier - 1] : 0;
    navires.rattraperReparationColonie(navire, tourActuel, pvParTour);
    await navire.save();
  } else {
    await navires.verifierEtTerminerReparation(navire, tourActuel);
  }
}

// Construit à la fois la carte-image "registre du navire" (voir
// utils/carteNavire.js) et l'embed minimal qui la porte, sur le même principe
// que commands/personnage.js#construireVisuelPersonnage : toute la logique de
// jeu (archétype, matériaux, PV, cale...) reste calculée ICI, la carte ne fait
// que dessiner ce qu'on lui donne. L'embed ne garde QUE ce que la carte à mise
// en page fixe ne peut pas représenter : l'équipage nommé (liste de longueur
// variable), la réparation en cours et l'alerte de cale dépassée.
async function construireEmbedNavire(navire) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const coque = gameData.MATERIAUX_NAVIRES.coques[navire.coque];
  const greement = gameData.MATERIAUX_NAVIRES.greements[navire.greement];
  const eperon = gameData.MATERIAUX_NAVIRES.eperons[navire.eperon];

  const etatCoque = navires.getEtatCoque(navire);
  const etatMats = navires.getEtatMats(navire);
  const vitesse = navires.calculerVitesseFinale(navire);
  const caleMax = navires.calculerCaleMax(navire);
  const caleOccupeeCanons = navires.calculerCaleOccupee(navire);
  const caleDisponiblePourCargaison = navires.calculerCaleDisponible(navire);
  const cargaisonTotale = navires.calculerCargaisonTotale(navire);
  const caleDepassee = cargaisonTotale > caleDisponiblePourCargaison;
  const totalCanons = navire.canons.quatre + navire.canons.douze + navire.canons.vingtQuatre;
  const totalCanonsEnCale = navires.CALIBRES.reduce((t, c) => t + navires.getCanonsEnCale(navire, c), 0);

  // Capitaine affiché par son NOM DE PERSONNAGE sur la carte (un canvas ne
  // rend pas une mention Discord <@id>) — repli sur "Capitaine inconnu" pour
  // un navire d'avant la migration multi-personnage (capitainePersonnageId
  // absent) ou dont le personnage a été supprimé depuis.
  let capitaineLabel = 'Capitaine inconnu';
  if (navire.estPNJ) {
    capitaineLabel = 'PNJ';
  } else if (navire.capitainePersonnageId) {
    const capitaine = await Personnage.findById(navire.capitainePersonnageId);
    if (capitaine) capitaineLabel = capitaine.nomPersonnage;
  }

  const statutLabel = navire.enConstruction ? `En construction (fin tour ${navire.tourFinConstruction})` : 'Prêt';

  const canonsEnCaleDetail = navires.CALIBRES.filter(c => navires.getCanonsEnCale(navire, c) > 0)
    .map(c => `${gameData.POIDS_CANONS[c].label} × ${navires.getCanonsEnCale(navire, c)}`).join(' · ');

  const texteCargaison = [
    navire.cargaison.bois ? `Bois : ${navire.cargaison.bois}` : null,
    navire.cargaison.pierre ? `Pierre : ${navire.cargaison.pierre}` : null,
    ...Object.entries(gameData.RESSOURCES_SECONDAIRES)
      .filter(([cle]) => navire.cargaison.ressources.get(cle))
      .map(([cle, def]) => `${def.label} : ${navire.cargaison.ressources.get(cle)}`)
  ].filter(Boolean).join(' · ') || 'Vide';

  const image = genererCarteNavire({
    navire, archetype, coque, greement, eperon, etatCoque, etatMats, vitesse,
    capitaineLabel, statutLabel, totalCanons, totalCanonsEnCale, canonsEnCaleDetail,
    caleOccupeeCanons, cargaisonTotale, caleMax, texteCargaison,
    sousEffectif: navires.estSousEffectif(navire)
  });
  const fichier = new AttachmentBuilder(image, { name: 'navire.png' });

  const embed = new EmbedBuilder()
    .setTitle(`⛵ ${navire.nom}`)
    .setColor(0x2C6E91)
    .setImage('attachment://navire.png');

  if (caleDepassee) {
    embed.setFooter({
      text: `⚠️ Cale dépassée de ${(cargaisonTotale - caleDisponiblePourCargaison).toFixed(1)}t : pas de blocage automatique (avertissement RP uniquement), distinct du surpoids de tonnage qui pénalise déjà la vitesse.`
    });
  }

  if (navire.statutReparation === 'en_cours') {
    let valeurReparation;
    if (navire.colonieId) {
      const colonie = await Colonie.findById(navire.colonieId);
      const nivChantier = colonie ? colonie.batiments.chantierNaval.niveau : 0;
      const pvParTour = nivChantier > 0 ? gameData.BATIMENTS.chantierNaval.reparationPvParTour[nivChantier - 1] : 0;
      const pvManquant = Math.max(navire.pvCoqueMax - navire.pvCoqueActuel, navire.pvMatsMax - navire.pvMatsActuel);
      valeurReparation = pvParTour > 0
        ? `~${Math.ceil(pvManquant / pvParTour)} tour(s) restant(s) (${pvParTour} PV/tour au chantier)`
        : 'en pause (Chantier naval non construit ou détruit)';
    } else {
      valeurReparation = `Fin au tour ${navire.tourFinReparation}`;
    }
    embed.addFields({ name: '🔧 Réparation en cours', value: valeurReparation });
  }

  // Équipage nommé, avec le grade de chacun : c'est lui qui détermine sa part de
  // butin (config/grades.js) et ce que le capitaine peut lui accorder — il doit
  // se lire d'un coup d'œil sur la fiche, sans aller ouvrir chaque personnage.
  // Le capitaine est exclu de la liste : il commande, il n'est pas membre de son
  // propre équipage (voir commands/butin.js). Exclusion par _id de PERSONNAGE et
  // non par userId : filtrer par compte masquerait l'autre personnage du même
  // joueur s'il sert à bord — alors qu'il figure bien dans le partage du butin.
  const membresEquipage = (await Personnage.find({ navireId: navire._id }))
    .filter(m => !navire.capitainePersonnageId || !m._id.equals(navire.capitainePersonnageId))
    .sort((a, b) => b.grade.palier - a.grade.palier);

  const ligneMembre = m => {
    const info = grades.getGradeInfo(m.affiliation, m.grade.palier);
    if (!info) return `• **${m.nomPersonnage}** — sans grade (${m.affiliation})`;
    const effet = info.parts !== undefined ? `${info.parts} part(s) de butin` : `${info.salaire} Pistoles/tour`;
    return `• **${m.nomPersonnage}** — ${info.label} · ${effet}`;
  };

  embed.addFields({
    name: `👥 Équipage nommé (${membresEquipage.length})`,
    value: membresEquipage.length ? membresEquipage.map(ligneMembre).join('\n') : 'Aucun membre nommé'
  });

  if (navire.image) embed.setThumbnail(navire.image);

  return { embed, fichier };
}

function construireBoutonsNavire(navire) {
  const rangees = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`navire_armer_${navire._id}`).setLabel('💣 Canons').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`navire_voiles_${navire._id}`).setLabel('🧵 Voiles').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`navire_reparer_${navire._id}`).setLabel('🔧 Réparer').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`navire_actualiser_${navire._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`navire_recruter_${navire._id}`).setLabel('👥 Recruter').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`navire_image_${navire._id}`).setLabel('🖼️ Image').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`navire_echange_${navire._id}`).setLabel('🤝 Commercer').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`navire_editmj_${navire._id}`).setLabel('🛠️ Navire (MJ)').setStyle(ButtonStyle.Secondary)
    )
  ];

  // Un navire PNJ n'a pas d'équipage nommé ni de butin personnel à distribuer
  // (voir models/Navire.js#estPNJ).
  if (!navire.estPNJ) {
    rangees.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`equipage_inviter_${navire._id}`).setLabel('➕ Inviter').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`equipage_gerer_${navire._id}`).setLabel('👥 Équipage').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`butin_distribuer_${navire._id}`).setLabel('🏴‍☠️ Distribuer le butin').setStyle(ButtonStyle.Primary)
    ));
  }

  return rangees;
}

// ------------------------------------------------------------------
// BUDGET DE CONSTRUCTION — affiché à CHAQUE étape (archétype → coque →
// gréement → éperon) pour que le joueur voie tout de suite s'il pourra payer,
// au lieu de traverser les 4 menus avant d'être refusé au dernier (le débit
// réel reste fait par appliquerConstructionColonie). L'Or vient de la bourse du
// commanditaire (Personnage.or), le Bois de la colonie (Colonie.bois).
// ------------------------------------------------------------------

async function moyensConstruction(userId, colonie) {
  // Le personnage incarné : c'est lui qui commanditera la construction, donc sa
  // bourse qu'il faut afficher (voir utils/personnages.js).
  const capitaine = await getPersonnageActif(userId);
  return { or: capitaine ? capitaine.or : 0, bois: colonie.bois };
}

// Rappel des moyens seuls, quand le coût n'est pas encore connu (écran archétype).
function ligneMoyensConstruction(moyens, colonieNom) {
  return `\n\n💰 Vos moyens : **${moyens.or}** Pistoles · Bois de **${colonieNom}** : **${moyens.bois}**`;
}

// Coût courant + drapeaux ✅/⚠️ (écrans coque/gréement/éperon). `partiel` : le
// coût affiché n'inclut pas encore l'éperon (choisi à l'étape suivante).
function ligneBudgetConstruction(moyens, coutOr, coutBois, colonieNom, partiel = false) {
  const okOr = moyens.or >= coutOr;
  const okBois = moyens.bois >= coutBois;
  const drapeau = ok => (ok ? '✅' : '⚠️');
  let s = `\n\n💰 Coût${partiel ? ' à ce stade (hors éperon)' : ''} : **${coutOr}** Pistoles ${drapeau(okOr)} (vous : ${moyens.or})`
    + ` · **${coutBois}** Bois ${drapeau(okBois)} (${colonieNom} : ${moyens.bois})`;
  if (!okOr || !okBois) {
    s += `\n⚠️ **Ressources insuffisantes** en l'état — la construction sera refusée si rien ne change.`;
  }
  return s;
}

// Démarre le flux de construction (menus déroulants archétype → coque → gréement
// → éperon) une fois le nom du navire connu et la colonie identifiée. Appelée
// depuis le bouton "⛵ Construire un navire" de /colonie (via une modale pour le
// nom) — accessible à tout joueur avec personnage validé, pas réservée au
// gouverneur de la colonie.
async function demarrerConstruction(interaction, colonieId, nomBrut) {
  const nom = nomBrut.trim();

  if (nom.includes('|')) {
    return interaction.reply({ content: "❌ Le nom du navire ne peut pas contenir le caractère `|`.", flags: 64 });
  }

  const capitaine = await getPersonnageActif(interaction.user.id);
  if (!capitaine) {
    return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
  }

  const colonie = await Colonie.findById(colonieId);
  if (!colonie) {
    return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
  }

  // Unicité insensible à la casse/aux accents (voir utils/recherche.js) : deux
  // navires « La Perle » et « la perle » rendraient toute recherche ambiguë.
  const existant = await trouverParNom(Navire, nom);
  if (existant) {
    return interaction.reply({ content: `❌ Un navire nommé **${existant.nom}** existe déjà.`, flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_archetype|${nom}|${colonieId}`)
    .setPlaceholder("Choisissez l'archétype du navire")
    .addOptions(Object.entries(gameData.ARCHETYPES_NAVIRES)
      .filter(([cle]) => gameData.ACQUISITION_NAVIRES[cle])
      .map(([cle, def]) => {
      const acquisition = gameData.ACQUISITION_NAVIRES[cle];
      return {
        label: `${def.label} (chantier niv. ${acquisition.chantierNiveauMin}+)`,
        description: `${def.pvCoqueMax} PV · ${def.canonsMax} canons · ${def.equipageMax} hommes · ${def.vitesseBase} nds · ${acquisition.constructionOr} Pistoles + ${acquisition.constructionBois} Bois (base)`,
        value: cle
      };
    }));

  const moyens = { or: capitaine.or, bois: colonie.bois };
  return interaction.reply({
    content: `Construction de **${nom}** — choisissez l'archétype :${ligneMoyensConstruction(moyens, colonie.nom)}`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleArchetypeSelect(interaction) {
  const [, nom, colonieId] = interaction.customId.split('|');
  const archetype = interaction.values[0];

  const colonie = await Colonie.findById(colonieId);
  if (!colonie) {
    return interaction.update({ content: '❌ Colonie introuvable (supprimée ?).', components: [] });
  }

  const chantierNiveauMin = gameData.ACQUISITION_NAVIRES[archetype].chantierNiveauMin;
  if (colonie.batiments.chantierNaval.niveau < chantierNiveauMin) {
    return interaction.update({
      content: `❌ ${gameData.ARCHETYPES_NAVIRES[archetype].label} nécessite un chantier naval de niveau ${chantierNiveauMin} minimum (${colonie.nom} est niveau ${colonie.batiments.chantierNaval.niveau}).`,
      components: []
    });
  }

  const archetypeDef = gameData.ARCHETYPES_NAVIRES[archetype];

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_coque|${nom}|${colonieId}|${archetype}`)
    .setPlaceholder('Choisissez la coque')
    .addOptions(Object.entries(gameData.MATERIAUX_NAVIRES.coques).map(([cle, def]) => {
      const cout = navires.calculerCoutConstruction(archetype, cle);
      const pvResultant = Math.round(archetypeDef.pvCoqueMax * (1 + def.modPV));
      const tonnageResultant = Math.round(archetypeDef.tonnageCoque * (1 + def.modTonnage));
      return {
        label: def.label,
        description: `${pvResultant} PV · ${tonnageResultant}t tonnage · ≈${cout.or} Pistoles + ${cout.bois} Bois (hors gréement)`,
        value: cle
      };
    }));

  const acquisition = gameData.ACQUISITION_NAVIRES[archetype];
  const moyens = await moyensConstruction(interaction.user.id, colonie);
  const budget = ligneBudgetConstruction(moyens, acquisition.constructionOr, acquisition.constructionBois, colonie.nom, true);
  return interaction.update({
    content: `Construction de **${nom}** (${gameData.ARCHETYPES_NAVIRES[archetype].label}) — choisissez la coque :${budget}`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleCoqueSelect(interaction) {
  const [, nom, colonieId, archetype] = interaction.customId.split('|');
  const coque = interaction.values[0];

  const archetypeDef = gameData.ARCHETYPES_NAVIRES[archetype];

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_greement|${nom}|${colonieId}|${archetype}|${coque}`)
    .setPlaceholder('Choisissez le gréement')
    .addOptions(Object.entries(gameData.MATERIAUX_NAVIRES.greements).map(([cle, def]) => {
      const cout = navires.calculerCoutConstruction(archetype, coque, cle);
      const vitesseFinale = archetypeDef.vitesseBase + def.modVitesse;
      // La cale ne dépend que de l'archétype et du gréement (pas de la coque —
      // voir utils/navires.js#calculerCaleMax) : on peut l'annoncer dès ici.
      const caleFinale = navires.calculerCaleMax({ archetype, greement: cle });
      return {
        label: def.label,
        description: `${vitesseFinale} nds à vide · cale ${caleFinale}t · ${cout.or} Pistoles + ${cout.bois} Bois`,
        value: cle
      };
    }));

  const colonie = await Colonie.findById(colonieId);
  let budget = '';
  if (colonie) {
    const cout = navires.calculerCoutConstruction(archetype, coque); // Or archétype×coque, hors gréement/éperon
    const moyens = await moyensConstruction(interaction.user.id, colonie);
    budget = ligneBudgetConstruction(moyens, cout.or, cout.bois, colonie.nom, true);
  }
  return interaction.update({
    content: `Construction de **${nom}** — choisissez le gréement :${budget}`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleGreementSelect(interaction) {
  const [, nom, colonieId, archetype, coque] = interaction.customId.split('|');
  const greement = interaction.values[0];

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_eperon|${nom}|${colonieId}|${archetype}|${coque}|${greement}`)
    .setPlaceholder("Choisissez l'éperon")
    // Tout navire peut éperonner, même sans éperon (étrave nue) — l'éperon ne
    // décide pas de la possibilité, mais du rapport dégâts infligés / dégâts
    // encaissés en retour (voir gameData.RETOUR_EPERONNAGE).
    .addOptions(Object.entries(gameData.MATERIAUX_NAVIRES.eperons).map(([cle, def]) => {
      const degats = gameData.DEGATS_EPERON[cle];
      const retour = Math.max(1, Math.round(degats * gameData.RETOUR_EPERONNAGE[cle]));
      return {
        label: def.label,
        description: `${degats} PV infligés / ${retour} encaissés en retour · ${def.poids}t · ${def.cout > 0 ? `${def.cout} Pistoles` : 'Gratuit'}`,
        value: cle
      };
    }));

  const colonie = await Colonie.findById(colonieId);
  let budget = '';
  if (colonie) {
    const cout = navires.calculerCoutConstruction(archetype, coque, greement); // Or final AVANT éperon
    const moyens = await moyensConstruction(interaction.user.id, colonie);
    budget = ligneBudgetConstruction(moyens, cout.or, cout.bois, colonie.nom, true);
  }
  return interaction.update({
    content: `Construction de **${nom}** — choisissez l'éperon (son coût s'ajoutera à l'Or ci-dessous) :${budget}`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

// Lance réellement la construction : vérifie la capacité du chantier, débite le
// capitaine (Or) et la colonie (Bois), crée le navire. Renvoie { ok, message },
// ne rejette jamais — appelée soit directement (propre colonie / colonie vacante
// / MJ), soit depuis l'acceptation du gouverneur d'une colonie tierce (voir
// handleDemandeColonieAccepterButton), exactement comme appliquerReparationColonie.
//
// Vérification de capacité + débit + création sont regroupés dans une TRANSACTION :
// sans ça, "compter les navires en construction" puis "en créer un" n'est pas
// atomique — deux constructions lancées à quelques instants d'écart dans la même
// colonie peuvent toutes les deux lire un compteur encore sous la capacité et
// dépasser la limite du chantier.
// `capitaine` est le PERSONNAGE commanditaire (document Personnage), pas un
// userId : c'est lui qui paie, qui est promu et qui prendra le commandement du
// navire construit. Son userId reste utilisé pour capitaineId (identité de
// compte) et les mentions Discord — voir utils/personnages.js.
async function appliquerConstructionColonie(capitaine, colonie, spec, etat) {
  const capitaineUserId = capitaine.userId;
  const { nom, archetype, coque, greement, eperon } = spec;

  if (colonie.batiments.chantierNaval.niveau === 0) {
    return { ok: false, message: `❌ **${colonie.nom}** n'a pas (ou plus) de Chantier naval construit.` };
  }
  const chantierNiveauMin = gameData.ACQUISITION_NAVIRES[archetype].chantierNiveauMin;
  if (colonie.batiments.chantierNaval.niveau < chantierNiveauMin) {
    return {
      ok: false,
      message: `❌ ${gameData.ARCHETYPES_NAVIRES[archetype].label} nécessite un chantier naval de niveau ${chantierNiveauMin} minimum (**${colonie.nom}** est niveau ${colonie.batiments.chantierNaval.niveau}).`
    };
  }

  // Le nom a pu être pris entre la proposition et l'acceptation du gouverneur.
  const existant = await trouverParNom(Navire, nom);
  if (existant) {
    return { ok: false, message: `❌ Un navire nommé **${existant.nom}** a été créé entre-temps.` };
  }

  const acquisition = gameData.ACQUISITION_NAVIRES[archetype];
  const cout = navires.calculerCoutConstruction(archetype, coque, greement);
  const coutOrTotal = cout.or + gameData.MATERIAUX_NAVIRES.eperons[eperon].cout;
  const archetypeDef = gameData.ARCHETYPES_NAVIRES[archetype];
  const coqueDef = gameData.MATERIAUX_NAVIRES.coques[coque];
  const pvCoqueMax = Math.round(archetypeDef.pvCoqueMax * (1 + coqueDef.modPV));
  const pvMatsMax = Math.round(pvCoqueMax * gameData.RATIO_PV_MATS_SUR_COQUE);

  const session = await mongoose.startSession();
  let resultat;
  try {
    await session.withTransaction(async () => {
      const enConstructionCount = await Navire.countDocuments(
        { colonieId: colonie._id, enConstruction: true }
      ).session(session);
      const capaciteChantier = gameData.BATIMENTS.chantierNaval.capaciteNavires[colonie.batiments.chantierNaval.niveau - 1];
      if (enConstructionCount >= capaciteChantier) {
        resultat = { ok: false, message: `❌ Le chantier naval de **${colonie.nom}** est plein (${enConstructionCount}/${capaciteChantier} navires en construction).` };
        return;
      }

      // Relu dans la transaction pour repartir d'un solde à jour, mais par _id :
      // relire « le personnage de ce joueur » rouvrirait l'ambiguïté que le
      // multi-personnage a supprimée.
      const capitaineFrais = await Personnage.findById(capitaine._id).session(session);
      if (!capitaineFrais) {
        resultat = { ok: false, message: "❌ Le commanditaire n'a plus de personnage validé." };
        return;
      }
      if (capitaineFrais.or < coutOrTotal) {
        resultat = { ok: false, message: `❌ Or insuffisant : ${capitaineFrais.or}/${coutOrTotal} Pistoles requises.` };
        return;
      }
      const colonieFraiche = await Colonie.findById(colonie._id).session(session);
      if (colonieFraiche.bois < cout.bois) {
        resultat = { ok: false, message: `❌ Bois insuffisant à **${colonieFraiche.nom}** : ${colonieFraiche.bois}/${cout.bois}.` };
        return;
      }

      capitaineFrais.or -= coutOrTotal;
      grades.appliquerPromotionCapitaine(capitaineFrais);
      // Prendre un commandement, c'est quitter l'équipage où l'on servait : un
      // capitaine ne figure jamais sur le rôle d'équipage d'un navire (voir
      // models/Personnage.js#navireId et le commentaire de commands/butin.js —
      // ce cumul faisait disparaître sa part de butin).
      capitaineFrais.navireId = null;
      colonieFraiche.bois -= cout.bois;
      await capitaineFrais.save({ session });
      await colonieFraiche.save({ session });

      const [navireCree] = await Navire.create([{
        nom,
        capitaineId: capitaineUserId,
        capitainePersonnageId: capitaineFrais._id,
        archetype,
        coque,
        greement,
        eperon,
        pvCoqueMax,
        pvCoqueActuel: pvCoqueMax,
        pvMatsMax,
        pvMatsActuel: pvMatsMax,
        colonieId: colonieFraiche._id,
        enConstruction: true,
        tourFinConstruction: etat.tourActuel + acquisition.dureeTours
      }], { session });

      resultat = {
        ok: true,
        message: `🚧 Construction de **${navireCree.nom}** (${archetypeDef.label}) lancée à **${colonieFraiche.nom}** — fin au tour ${navireCree.tourFinConstruction}. Coût : ${coutOrTotal} Pistoles (payées par <@${capitaineUserId}>), ${cout.bois} Bois (pris sur la colonie).`
      };
    });
  } finally {
    await session.endSession();
  }

  return resultat;
}

async function handleEperonSelect(interaction) {
  const [, nom, colonieId, archetype, coque, greement] = interaction.customId.split('|');
  const eperon = interaction.values[0];

  const capitaine = await getPersonnageActif(interaction.user.id);
  if (!capitaine) {
    return interaction.update({ content: "❌ Vous n'avez pas de personnage validé.", components: [] });
  }

  const colonie = await Colonie.findById(colonieId);
  if (!colonie) {
    return interaction.update({ content: '❌ Colonie introuvable (supprimée ?).', components: [] });
  }

  const spec = { nom, archetype, coque, greement, eperon };
  const { etat } = await verifierEtAvancerTour();

  // Construire un navire consomme le BOIS de la colonie et une place à son
  // chantier : chez un AUTRE joueur, ça exige son accord — même règle que
  // réparer ou recruter chez lui (voir DemandeUsageColonie). Immédiat sur sa
  // propre colonie, sur une colonie vacante (personne à qui demander) ou pour un MJ.
  const immediat = estMJ(interaction) || colonie.gouverneurId === null || colonie.gouverneurId === interaction.user.id;
  if (immediat) {
    const resultat = await appliquerConstructionColonie(capitaine, colonie, spec, etat);
    return interaction.update({ content: resultat.message, components: [] });
  }

  const existant = await trouverParNom(Navire, nom);
  if (existant) {
    return interaction.update({ content: `❌ Un navire nommé **${existant.nom}** a été créé entre-temps.`, components: [] });
  }
  // Par personnage : chacun mène ses propres chantiers, une demande en attente
  // pour l'un ne doit pas bloquer l'autre.
  if (await DemandeUsageColonie.exists({ type: 'construction', capitainePersonnageId: capitaine._id, colonieId: colonie._id, statut: 'attente' })) {
    return interaction.update({ content: `❌ **${capitaine.nomPersonnage}** a déjà une demande de construction en attente à **${colonie.nom}**.`, components: [] });
  }

  const demande = await DemandeUsageColonie.create({
    type: 'construction',
    capitaineId: interaction.user.id,
    capitainePersonnageId: capitaine._id,
    colonieId: colonie._id,
    navireSpec: spec,
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_DEMANDE_MS)
  });

  const cout = navires.calculerCoutConstruction(archetype, coque, greement);

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`navire_demandecolonieaccepter_${demande._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`navire_demandecolonierefuser_${demande._id}`).setLabel('🚫 Refuser').setStyle(ButtonStyle.Danger)
  );

  await interaction.update({ content: `📨 Demande envoyée au gouverneur de **${colonie.nom}**.`, components: [] });
  return interaction.channel.send({
    content: `📨 <@${colonie.gouverneurId}>, <@${interaction.user.id}> demande à faire construire **${nom}** `
      + `(${gameData.ARCHETYPES_NAVIRES[archetype].label}) au chantier de **${colonie.nom}** — cela coûterait `
      + `**${cout.bois} Bois** à votre colonie (le reste est payé par le commanditaire). `
      + `Vous avez ${Math.round(DUREE_EXPIRATION_DEMANDE_MS / 60000)} min pour répondre.`,
    components: [boutons]
  });
}

// ------------------------------------------------------------------
// 💣 CANONS (ajouter ou retirer)
// ------------------------------------------------------------------

async function handleArmerButton(interaction) {
  const navireId = interaction.customId.replace('navire_armer_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut modifier son armement.", flags: 64 });
  }

  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);

  if (navire.enConstruction) {
    return interaction.reply({ content: `❌ **${navire.nom}** est encore en construction (fin au tour ${navire.tourFinConstruction}).`, flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus d'armement possible.`, flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_armercalibre|${navire._id}`)
    .setPlaceholder('Choisissez le calibre à modifier')
    .addOptions([
      { label: '4 livres', value: 'quatre' },
      { label: '12 livres', value: 'douze' },
      { label: '24 livres', value: 'vingtQuatre' }
    ]);

  return interaction.reply({
    content: `Armement de **${navire.nom}** — choisissez le calibre :`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleArmerCalibreSelect(interaction) {
  const [, navireId] = interaction.customId.split('|');
  const calibre = interaction.values[0];

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  }
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.update({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut modifier son armement.", components: [] });
  }

  const modal = new ModalBuilder()
    .setCustomId(`navire_armermodal|${navireId}|${calibre}`)
    .setTitle(`Canons ${gameData.POIDS_CANONS[calibre].label}`);

  const enCale = navires.getCanonsEnCale(navire, calibre);
  const quantiteInput = new TextInputBuilder()
    .setCustomId('quantite')
    .setLabel('Quantité (négative = démonter en cale)')
    .setPlaceholder(enCale > 0
      ? `${enCale} déjà en cale : ils seront montés en premier, gratuitement`
      : `${gameData.PRIX_CANONS[calibre]} Pistoles pièce à l'achat`)
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
  return interaction.showModal(modal);
}

async function handleArmerModalSubmit(interaction) {
  const [, navireId, calibre] = interaction.customId.split('|');
  const brut = interaction.fields.getTextInputValue('quantite').trim();
  const quantite = lireEntier(brut, { negatif: true });

  if (Number.isNaN(quantite) || quantite === 0) {
    return interaction.reply({ content: '❌ La quantité doit être un entier non nul (négatif pour retirer des canons).', flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut modifier son armement.", flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus d'armement possible.`, flags: 64 });
  }

  const labelCalibre = gameData.POIDS_CANONS[calibre].label;

  // ── RETRAIT : les pièces démontées descendent en cale, elles ne s'évaporent
  // pas. Elles pèsent toujours autant (même place, même poids) mais ne tirent
  // plus — c'est le geste inverse de la mise en batterie ci-dessous, et il rend
  // le troc de canons réversible. Pour vraiment s'en débarrasser, il faut les
  // céder (échange, pillage) — ou demander à un MJ.
  if (quantite < 0) {
    const aDemonter = -quantite;
    if (navire.canons[calibre] < aDemonter) {
      return interaction.reply({
        content: `❌ **${navire.nom}** n'a que ${navire.canons[calibre]} canon(s) de ${labelCalibre} en batterie, impossible d'en démonter ${aDemonter}.`,
        flags: 64
      });
    }
    navire.canons[calibre] -= aDemonter;
    navire.canonsEnCale[calibre] = navires.getCanonsEnCale(navire, calibre) + aDemonter;
    await navire.save();

    const { embed, fichier } = await construireEmbedNavire(navire);
    return interaction.reply({
      content: `✅ **${aDemonter}× ${labelCalibre}** démonté(s) sur **${navire.nom}** et arrimé(s) en cale — ils ne tirent plus, mais pèsent toujours autant.`,
      embeds: [embed],
      files: [fichier]
    });
  }

  // ── AJOUT : on met d'abord en batterie les pièces DÉJÀ arrimées en cale
  // (butin d'abordage, canons démontés — gratuit, elles sont déjà à bord et déjà
  // comptées dans la cale), puis on ACHÈTE le complément.
  const enCale = navires.getCanonsEnCale(navire, calibre);
  const depuisCale = Math.min(quantite, enCale);
  const aAcheter = quantite - depuisCale;

  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const totalActuel = navire.canons.quatre + navire.canons.douze + navire.canons.vingtQuatre;

  // Plafond de canons de l'archétype — sauté pour un navire PNJ (déjà hors
  // normes, voir models/Navire.js#estPNJ).
  if (!navire.estPNJ && totalActuel + quantite > archetype.canonsMax) {
    const place = archetype.canonsMax - totalActuel;
    return interaction.reply({
      content: `❌ **${navire.nom}** ne peut pas dépasser ${archetype.canonsMax} canons en batterie (actuellement ${totalActuel}, soit ${Math.max(0, place)} place(s) libre(s)).`,
      flags: 64
    });
  }

  // Plafond dur de cale (voir gameData.SURCHARGE_MAX_CALE) : seuls les canons
  // ACHETÉS chargent la cale davantage — ceux qui sortent déjà de la soute y
  // occupaient exactement la même place (utils/navires.js#calculerCaleOccupee).
  if (aAcheter > 0) {
    const budgetCale = navires.calculerBudgetCaleRestant(navire);
    const coutCale = gameData.POIDS_CANONS[calibre].cale * aAcheter;
    if (coutCale > budgetCale) {
      return interaction.reply({
        content: `❌ La cale de **${navire.nom}** ne peut pas absorber ${aAcheter}× ${labelCalibre} de plus (surcharge de ${Math.round(gameData.SURCHARGE_MAX_CALE * 100)}% déjà atteinte).`,
        flags: 64
      });
    }
  }

  // Un navire PNJ n'a pas de portefeuille à débiter (son "capitaine" est le MJ
  // créateur) : l'armement y est toujours gratuit.
  let cout = 0;
  if (aAcheter > 0 && !navire.estPNJ) {
    const capitaine = await getPersonnageProprietaire(navire);
    if (!capitaine) {
      return interaction.reply({ content: "❌ Le capitaine de ce navire n'a plus de personnage validé.", flags: 64 });
    }

    cout = aAcheter * gameData.PRIX_CANONS[calibre];
    // Débit atomique, solde vérifié par Mongo (voir utils/personnages.js#debiterOr).
    if (!await debiterOr(capitaine, cout)) {
      return interaction.reply({ content: `❌ Or insuffisant : ${capitaine.or}/${cout} Pistoles requises pour ${aAcheter} canon(s) à acheter.`, flags: 64 });
    }
  }

  if (depuisCale > 0) navire.canonsEnCale[calibre] = enCale - depuisCale;
  navire.canons[calibre] += quantite;
  await navire.save();

  const detail = [
    depuisCale > 0 ? `${depuisCale} sorti(s) de la cale (gratuit)` : null,
    aAcheter > 0 ? `${aAcheter} acheté(s)${cout > 0 ? ` pour ${cout} Pistoles` : ''}` : null
  ].filter(Boolean).join(' · ');

  const { embed, fichier } = await construireEmbedNavire(navire);
  return interaction.reply({
    content: `✅ **${quantite}× ${labelCalibre}** mis en batterie sur **${navire.nom}** — ${detail}.`,
    embeds: [embed],
    files: [fichier]
  });
}

// ------------------------------------------------------------------
// 🧵 VOILES (gréement) — arbitrage vitesse ↔ cale (voir
// gameData.MATERIAUX_NAVIRES.greements)
// ------------------------------------------------------------------

// Un gréement plus léger REDUIT la cale (modCale négatif). Sans ce contrôle, un
// capitaine pourrait charger sa cale à ras bord sous gréement Mixte (+15% de
// cale) puis basculer en Latin (-15%) : il se retrouverait au-delà du plafond
// dur (gameData.SURCHARGE_MAX_CALE) tout en gagnant +2 nœuds — c'est-à-dire en
// contournant complètement la contrepartie qui fait tout l'intérêt du choix.
// Renvoie le nombre de tonnes à décharger avant d'adopter ce gréement, ou 0 si
// le navire y tient sans problème.
function caleInsuffisantePour(navire) {
  const plafond = navires.calculerCaleMax(navire) * (1 + gameData.SURCHARGE_MAX_CALE);
  const utilise = navires.calculerCaleOccupee(navire) + navires.calculerCargaisonTotale(navire);
  return Math.max(0, utilise - plafond);
}

async function handleVoilesButton(interaction) {
  const navireId = interaction.customId.replace('navire_voiles_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut changer son gréement.", flags: 64 });
  }

  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);

  if (navire.enConstruction) {
    return interaction.reply({ content: `❌ **${navire.nom}** est encore en construction (fin au tour ${navire.tourFinConstruction}).`, flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de gréement à régler.`, flags: 64 });
  }

  // On simule la vitesse et la cale que CE navire (avec sa cargaison, ses canons
  // et son état de coque/mâts actuels) aurait sous chaque gréement : c'est
  // l'arbitrage réel du capitaine, pas une table abstraite. Un gréement qui ne
  // pourrait pas accueillir ce qui est DÉJÀ à bord est signalé et désactivé —
  // voir la même vérification, faisant foi, dans handleVoilesSelect.
  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_voilesselect|${navire._id}`)
    .setPlaceholder('Choisissez le nouveau gréement')
    .addOptions(Object.entries(gameData.MATERIAUX_NAVIRES.greements).map(([cle, def]) => {
      const simule = { ...navire.toObject(), greement: cle };
      const trop = caleInsuffisantePour(simule);
      return {
        label: `${def.label} (${def.modVitesse >= 0 ? '+' : ''}${def.modVitesse} nds)`,
        description: trop
          ? `⚠️ Cale trop petite : allégez ${Math.ceil(trop)}t avant de passer à ce gréement`
          : `${navires.calculerVitesseFinale(simule)} nds en l'état · cale de ${navires.calculerCaleMax(simule)}t`,
        value: cle,
        default: navire.greement === cle
      };
    }));

  return interaction.reply({
    content: `Gréement de **${navire.nom}** — plus de toile légère = plus de vitesse mais moins de cale (changement gratuit) :`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleVoilesSelect(interaction) {
  const [, navireId] = interaction.customId.split('|');
  const nouveauGreement = interaction.values[0];

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.update({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut changer son gréement.", components: [] });
  }
  if (navires.estCoule(navire)) {
    return interaction.update({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de gréement à régler.`, components: [] });
  }

  const ancien = gameData.MATERIAUX_NAVIRES.greements[navire.greement].label;
  const nouveauDef = gameData.MATERIAUX_NAVIRES.greements[nouveauGreement];
  const vitesseAvant = navires.calculerVitesseFinale(navire);
  const caleAvant = navires.calculerCaleMax(navire);

  // Contrôle FAISANT FOI (le menu peut dater : de la cargaison a pu être
  // embarquée entre son affichage et ce clic) — voir caleInsuffisantePour.
  const aDecharger = caleInsuffisantePour({ ...navire.toObject(), greement: nouveauGreement });
  if (aDecharger > 0) {
    return interaction.update({
      content: `❌ Le gréement **${nouveauDef.label}** réduit la cale de **${navire.nom}** en dessous de ce qu'elle contient déjà — `
        + `déchargez **${Math.ceil(aDecharger)}t** (cargaison ou canons) avant de changer de voiles.`,
      components: []
    });
  }

  navire.greement = nouveauGreement;
  await navire.save();

  const vitesseApres = navires.calculerVitesseFinale(navire);
  const caleApres = navires.calculerCaleMax(navire);
  const deltaVitesse = vitesseApres - vitesseAvant;
  const deltaCale = caleApres - caleAvant;

  const effetVitesse = deltaVitesse === 0
    ? `vitesse inchangée (${vitesseApres} nds)`
    : `vitesse ${vitesseAvant} → **${vitesseApres} nds** (${deltaVitesse > 0 ? '+' : ''}${deltaVitesse})`;
  const effetCale = deltaCale === 0
    ? `cale inchangée (${caleApres}t)`
    : `cale ${caleAvant} → **${caleApres}t** (${deltaCale > 0 ? '+' : ''}${deltaCale})`;

  const { embed, fichier } = await construireEmbedNavire(navire);
  return interaction.update({
    content: `✅ Gréement de **${navire.nom}** : **${ancien}** → **${nouveauDef.label}** — ${effetVitesse}, ${effetCale}.`,
    embeds: [embed],
    files: [fichier],
    components: []
  });
}

// ------------------------------------------------------------------
// 🔧 RÉPARER
// ------------------------------------------------------------------

// Réparation au chantier d'une colonie (n'importe laquelle, plus un
// rattachement fixe — voir models/Navire.js#colonieId) : payée en Bois,
// progressive au rythme du Chantier naval. Renvoie { ok, message }, ne
// rejette jamais (les erreurs sont dans le message avec ok:false) — appelée à
// la fois pour une résolution immédiate (propre colonie/vacante/MJ) et depuis
// l'acceptation du gouverneur d'une colonie tierce (voir
// handleDemandeColonieAccepterButton).
async function appliquerReparationColonie(navire, colonie, etat) {
  const nivChantier = colonie.batiments.chantierNaval.niveau;
  if (nivChantier === 0) {
    return { ok: false, message: `❌ **${colonie.nom}** n'a pas (ou plus) de Chantier naval construit — aucune réparation possible.` };
  }

  // gameData.REPARATIONS_NAVIRE n'a pas d'entrée 'intact'/'coule' (l'état a pu
  // changer entre le clic initial et cette résolution — ex. acceptation du
  // gouverneur plusieurs minutes plus tard) : sans ce garde-fou,
  // reparation.pourcentageCout plante juste en dessous.
  const etatCoque = navires.getEtatCoque(navire);
  if (etatCoque.cle === 'intact') {
    return { ok: false, message: `✅ **${navire.nom}** est déjà en parfait état, rien à réparer.` };
  }
  if (etatCoque.cle === 'coule') {
    return { ok: false, message: `❌ **${navire.nom}** a coulé — perdu définitivement, aucune réparation possible.` };
  }
  const reparation = gameData.REPARATIONS_NAVIRE[etatCoque.cle];
  const coutConstruction = navires.calculerCoutConstruction(navire.archetype, navire.coque, navire.greement);
  const pvParTour = gameData.BATIMENTS.chantierNaval.reparationPvParTour[nivChantier - 1];

  // Assiette = le BOIS de construction du navire (pas son prix en Or — voir le
  // commentaire de gameData.REPARATIONS_NAVIRE : l'ancienne assiette Or->Bois
  // donnait des coûts impayables, au-delà même de la capacité d'un Entrepôt max).
  const coutBoisReparation = Math.ceil(coutConstruction.bois * reparation.pourcentageCout * gameData.FACTEUR_BOIS_REPARATION);
  if (colonie.bois < coutBoisReparation) {
    return { ok: false, message: `❌ Bois insuffisant à **${colonie.nom}** : ${colonie.bois}/${coutBoisReparation}.` };
  }

  colonie.bois -= coutBoisReparation;
  await colonie.save();

  navire.colonieId = colonie._id;
  navire.dernierTourReparation = etat.tourActuel;
  navire.statutReparation = 'en_cours';
  await navire.save();

  const pvManquant = Math.max(navire.pvCoqueMax - navire.pvCoqueActuel, navire.pvMatsMax - navire.pvMatsActuel);
  const toursEstimes = Math.ceil(pvManquant / pvParTour);

  return {
    ok: true,
    message: `🔧 Réparation de **${navire.nom}** (${etatCoque.label}) lancée au chantier de **${colonie.nom}** — `
      + `~${toursEstimes} tour(s) (${pvParTour} PV/tour). Coût : ${coutBoisReparation} Bois.`
  };
}

// Réparation "à vos frais" (radoub de fortune / port franc) : pas de colonie
// impliquée, payée en Or personnel, assiette = % du prix de construction en Or
// (voir gameData.REPARATIONS_NAVIRE — bien plus cher que l'assiette Bois d'une
// colonie, c'est la prime de ne dépendre de personne). Toujours immédiate
// (aucun accord à demander), sauf navire PNJ (pas de portefeuille personnel).
async function appliquerReparationOr(navire, etat) {
  if (navire.estPNJ) {
    return { ok: false, message: "❌ Navire PNJ sans colonie — pas de réparation automatisée, gérez-la manuellement en MJ." };
  }

  // Voir la même note dans appliquerReparationColonie : garde-fou contre un
  // état de coque qui a changé depuis le clic initial.
  const etatCoque = navires.getEtatCoque(navire);
  if (etatCoque.cle === 'intact') {
    return { ok: false, message: `✅ **${navire.nom}** est déjà en parfait état, rien à réparer.` };
  }
  if (etatCoque.cle === 'coule') {
    return { ok: false, message: `❌ **${navire.nom}** a coulé — perdu définitivement, aucune réparation possible.` };
  }
  const reparation = gameData.REPARATIONS_NAVIRE[etatCoque.cle];
  const coutConstruction = navires.calculerCoutConstruction(navire.archetype, navire.coque, navire.greement);
  const coutOrReparation = Math.round(coutConstruction.or * reparation.pourcentageCout);

  const personnage = await getPersonnageProprietaire(navire);
  if (!personnage) {
    return { ok: false, message: "❌ Aucun personnage lié à ce capitaine — impossible de payer la réparation." };
  }
  // Débit atomique, solde vérifié par Mongo (voir utils/personnages.js#debiterOr).
  if (!await debiterOr(personnage, coutOrReparation)) {
    return { ok: false, message: `❌ Or personnel insuffisant : ${personnage.or}/${coutOrReparation} Pistoles.` };
  }

  navire.colonieId = null;
  navire.tourFinReparation = etat.tourActuel + reparation.dureeTours;
  navire.statutReparation = 'en_cours';
  await navire.save();

  return {
    ok: true,
    message: `🔧 Réparation de **${navire.nom}** (${etatCoque.label}) lancée à vos frais (radoub de fortune) — `
      + `fin au tour ${navire.tourFinReparation}. Coût : ${coutOrReparation} Pistoles.`
  };
}

// Re-valide l'éligibilité d'un navire à démarrer/poursuivre une réparation
// (permission, statut) à chaque étape du flux — l'état a pu changer entre deux
// interactions (une autre réparation lancée entre-temps, navire supprimé...).
// Renvoie { navire } ou { erreur } (message affichable tel quel).
async function validerNavirePourReparation(interaction, navireId) {
  const navire = await Navire.findById(navireId);
  if (!navire) return { erreur: '❌ Navire introuvable (supprimé ?).' };
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return { erreur: "❌ Seul le capitaine de ce navire (ou un MJ) peut lancer une réparation." };
  }
  if (navire.statutReparation === 'en_cours') {
    return { erreur: `❌ Une réparation est déjà en cours sur **${navire.nom}**.` };
  }
  if (await DemandeUsageColonie.exists({ type: 'reparation', navireId: navire._id, statut: 'attente' })) {
    return { erreur: `❌ Une demande de réparation pour **${navire.nom}** est déjà en attente de l'accord d'un gouverneur.` };
  }
  return { navire };
}

async function handleReparerButton(interaction) {
  const navireId = interaction.customId.replace('navire_reparer_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut lancer une réparation.", flags: 64 });
  }

  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);

  if (navire.enConstruction) {
    return interaction.reply({ content: `❌ **${navire.nom}** est encore en construction.`, flags: 64 });
  }
  if (navire.statutReparation === 'en_cours') {
    return interaction.reply({ content: `❌ Une réparation est déjà en cours sur **${navire.nom}** (voir /navire pour le délai).`, flags: 64 });
  }
  if (await DemandeUsageColonie.exists({ type: 'reparation', navireId: navire._id, statut: 'attente' })) {
    return interaction.reply({ content: `❌ Une demande de réparation pour **${navire.nom}** est déjà en attente de l'accord d'un gouverneur.`, flags: 64 });
  }

  const etatCoque = navires.getEtatCoque(navire);

  if (etatCoque.cle === 'intact') {
    return interaction.reply({ content: `✅ **${navire.nom}** est déjà en parfait état, rien à réparer.`, flags: 64 });
  }
  if (etatCoque.cle === 'coule') {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, aucune réparation possible.`, flags: 64 });
  }

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`navire_reparerpayer_${navire._id}`).setLabel('💰 Payer en Or (radoub)').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`navire_reparercolonie_${navire._id}`).setLabel('🏛️ Réparer dans une colonie').setStyle(ButtonStyle.Primary)
  );

  return interaction.reply({
    content: `🔧 Comment réparer **${navire.nom}** (${etatCoque.label}) ?`,
    components: [boutons],
    flags: 64
  });
}

async function handleReparerPayerButton(interaction) {
  const navireId = interaction.customId.replace('navire_reparerpayer_', '');
  const { navire, erreur } = await validerNavirePourReparation(interaction, navireId);
  if (erreur) return interaction.reply({ content: erreur, flags: 64 });

  const { etat } = await verifierEtAvancerTour();
  const resultat = await appliquerReparationOr(navire, etat);
  // Succès annoncé publiquement, échec gardé privé. La clé `flags` n'est posée
  // QUE dans le cas éphémère : `flags: undefined` ferait dépendre le résultat de
  // la façon dont discord.js distingue « absent » de « indéfini ».
  return interaction.reply({ content: resultat.message, ...(resultat.ok ? {} : { flags: 64 }) });
}

// 🏛️ Liste les colonies avec un Chantier naval construit — n'importe laquelle,
// pas seulement celles du capitaine (voir handleReparerColonieSelect pour la
// suite : immédiat sur sa propre colonie/une colonie vacante/en tant que MJ,
// sinon demande d'accord au gouverneur).
async function handleReparerColonieButton(interaction) {
  const navireId = interaction.customId.replace('navire_reparercolonie_', '');
  const { navire, erreur } = await validerNavirePourReparation(interaction, navireId);
  if (erreur) return interaction.reply({ content: erreur, flags: 64 });

  const colonies = await Colonie.find({ 'batiments.chantierNaval.niveau': { $gt: 0 } }).sort({ nom: 1 });
  if (colonies.length === 0) {
    return interaction.reply({ content: "❌ Aucune colonie n'a de Chantier naval construit pour le moment.", flags: 64 });
  }

  const options = colonies.slice(0, 25).map(c => ({
    label: `${c.nom} — Chantier niv.${c.batiments.chantierNaval.niveau}`,
    description: c.gouverneurId === navire.capitaineId
      ? 'Votre colonie — immédiat'
      : c.gouverneurId ? "Accord du gouverneur requis" : 'Vacante — accès libre',
    value: c._id.toString()
  }));

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_reparercolonieselect_${navireId}`)
    .setPlaceholder('Dans quelle colonie réparer ?')
    .addOptions(options);

  return interaction.update({
    content: `🏛️ Choisissez la colonie où réparer **${navire.nom}** :`,
    components: [new ActionRowBuilder().addComponents(select)]
  });
}

async function handleReparerColonieSelect(interaction) {
  const navireId = interaction.customId.replace('navire_reparercolonieselect_', '');
  const { navire, erreur } = await validerNavirePourReparation(interaction, navireId);
  if (erreur) return interaction.reply({ content: erreur, flags: 64 });

  const colonie = await Colonie.findById(interaction.values[0]);
  if (!colonie) {
    return interaction.reply({ content: '❌ Cette colonie a été supprimée.', flags: 64 });
  }

  // Immédiat : propre colonie du capitaine, colonie vacante (pas de gouverneur
  // à qui demander), ou un MJ qui agit. Sinon, il faut l'accord du gouverneur.
  const immediat = estMJ(interaction) || colonie.gouverneurId === null || colonie.gouverneurId === navire.capitaineId;
  if (immediat) {
    const { etat } = await verifierEtAvancerTour();
    const resultat = await appliquerReparationColonie(navire, colonie, etat);
    // Succès annoncé publiquement, échec gardé privé. La clé `flags` n'est posée
  // QUE dans le cas éphémère : `flags: undefined` ferait dépendre le résultat de
  // la façon dont discord.js distingue « absent » de « indéfini ».
  return interaction.reply({ content: resultat.message, ...(resultat.ok ? {} : { flags: 64 }) });
  }

  const demande = await DemandeUsageColonie.create({
    type: 'reparation',
    navireId: navire._id,
    capitaineId: navire.capitaineId,
    capitainePersonnageId: navire.capitainePersonnageId,
    colonieId: colonie._id,
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_DEMANDE_MS)
  });

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`navire_demandecolonieaccepter_${demande._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`navire_demandecolonierefuser_${demande._id}`).setLabel('🚫 Refuser').setStyle(ButtonStyle.Danger)
  );

  return interaction.reply({
    content: `📨 <@${colonie.gouverneurId}>, **${navire.nom}** (<@${navire.capitaineId}>) demande à réparer au chantier de **${colonie.nom}** — vous avez ${Math.round(DUREE_EXPIRATION_DEMANDE_MS / 60000)} min pour répondre.`,
    components: [boutons]
  });
}

// ------------------------------------------------------------------
// 👥 RECRUTER
// ------------------------------------------------------------------

// Un personnage est "marine" s'il a un grade impérial avec salaire défini
// (config/grades.js) — même logique que l'affichage "Salaire passif" de /personnage.
// Gratuit pour Pirate/Marchand (système de parts) et pour "Autre" (pas de hiérarchie).
function estMarine(personnage) {
  const gradeInfo = grades.getGradeInfo(personnage.affiliation, personnage.grade.palier);
  return Boolean(gradeInfo && gradeInfo.salaire !== undefined);
}

// Débite le coût (marine uniquement, gratuit pour pirate/marchand/autre — voir
// estMarine) et embarque l'équipage — commun aux deux mécaniques ci-dessous.
// Ne gère PAS le plafond de réserve de la Ferme (propre à une colonie joueur,
// voir appliquerRecrutementColonie). Renvoie { ok, message }.
async function appliquerCoutEtEmbarquement(navire, quantite) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  let cout = 0;

  // Un navire PNJ n'est rattaché à aucun personnage à débiter (voir
  // models/Navire.js#estPNJ) : recrutement toujours gratuit.
  if (!navire.estPNJ) {
    const capitaine = await getPersonnageProprietaire(navire);
    if (!capitaine) {
      return { ok: false, message: "❌ Le capitaine de ce navire n'a plus de personnage validé." };
    }

    const marine = estMarine(capitaine);
    cout = marine ? quantite * gameData.COUT_RECRUTEMENT_MARINE_PAR_HOMME : 0;
    // Débit atomique, solde vérifié par Mongo (voir utils/personnages.js#debiterOr).
    if (cout > 0 && !await debiterOr(capitaine, cout)) {
      return { ok: false, message: `❌ Or insuffisant : ${capitaine.or}/${cout} Pistoles requises.` };
    }
  }

  navire.equipageActuel += quantite;
  await navire.save();

  const contenuCout = cout > 0 ? `${cout} Pistoles` : 'gratuit';
  return {
    ok: true,
    message: `✅ **${quantite}** marin(s) recruté(s) sur **${navire.nom}** (${contenuCout}) — équipage : ${navire.equipageActuel}/${archetype.equipageMax}.`
  };
}

// Recrutement dans une colonie JOUEUR : plafonné par sa réserve de la Ferme
// (voir models/Colonie.js#reservePersonnel), quelle que soit la faction — une
// contrainte de main-d'œuvre locale, pas d'argent (le coût en Pistoles éventuel
// est indépendant, voir appliquerCoutEtEmbarquement). Renvoie { ok, message }.
async function appliquerRecrutementColonie(navire, colonie, quantite) {
  const { etat } = await verifierEtAvancerTour();
  await rattraperProduction(colonie, etat.tourActuel);
  if (quantite > colonie.reservePersonnel) {
    return { ok: false, message: `❌ **${colonie.nom}** ne peut fournir que ${colonie.reservePersonnel} recrue(s) ce tour-ci (réserve de la Ferme) — impossible d'en recruter ${quantite}.` };
  }

  const resultat = await appliquerCoutEtEmbarquement(navire, quantite);
  if (!resultat.ok) return resultat;

  colonie.reservePersonnel -= quantite;
  await colonie.save();

  return { ok: true, message: `${resultat.message} Recrutés à **${colonie.nom}** (réserve restante : ${colonie.reservePersonnel}).` };
}

// Combien de recrues PNJ ce capitaine peut-il ENCORE embaucher ce tour-ci —
// lecture seule, ne consomme rien (voir consommerQuotaPNJ pour l'écriture,
// appelée seulement après un recrutement réellement abouti). Reflète la remise
// à zéro au changement de tour sans l'enregistrer en base.
function quotaPNJRestant(capitaine, tourActuel) {
  const dejaRecrute = capitaine.recrutementPNJ.tour === tourActuel ? capitaine.recrutementPNJ.quantite : 0;
  return gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR - dejaRecrute;
}

// Enregistre la consommation du quota — appelée UNIQUEMENT après un
// recrutement effectivement réussi (coût payé, équipage embarqué) : sans cet
// ordre, une tentative refusée faute d'Or aurait quand même entamé le quota du
// capitaine pour rien.
// Le quota de recrutement est porté par le PERSONNAGE (Personnage.recrutementPNJ) :
// les deux personnages d'un même joueur ont chacun le leur, comme ils ont chacun
// leur bourse.
async function consommerQuotaPNJ(capitaine, quantite, tourActuel) {
  if (!capitaine) return;
  if (capitaine.recrutementPNJ.tour !== tourActuel) {
    capitaine.recrutementPNJ.tour = tourActuel;
    capitaine.recrutementPNJ.quantite = 0;
  }
  capitaine.recrutementPNJ.quantite += quantite;
  await capitaine.save();
}

// Recrutement dans un port PNJ : réservé à la faction propriétaire du port
// (voir models/MarchePNJ.js#faction) ET plafonné par un quota PERSONNEL par
// tour, tous ports confondus (voir gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR)
// — sans ça, un port PNJ (stock illimité, recrutement souvent gratuit)
// permettait de reconstituer un équipage entier en un seul clic après une
// défaite. Un capitaine d'affiliation 'Autre' (sans faction propre) est
// admis dans TOUS les ports PNJ, quota inchangé. Un navire PNJ (piloté par
// un MJ, voir models/Navire.js#estPNJ) n'est soumis à aucune des deux
// restrictions, comme pour son coût déjà gratuit — son "capitaine" n'a pas
// d'affiliation réelle à vérifier.
async function appliquerRecrutementPNJ(navire, marche, quantite) {
  if (!navire.estPNJ) {
    const capitaine = await getPersonnageProprietaire(navire);
    if (!capitaine) {
      return { ok: false, message: "❌ Le capitaine de ce navire n'a plus de personnage validé." };
    }
    if (capitaine.affiliation !== marche.faction && capitaine.affiliation !== 'Autre') {
      return {
        ok: false,
        message: `❌ **${marche.nom}** est un port de la faction **${marche.faction}** — <@${navire.capitaineId}> (**${capitaine.affiliation}**) n'y est pas autorisé à recruter.`
      };
    }

    const { etat } = await verifierEtAvancerTour();
    const restant = quotaPNJRestant(capitaine, etat.tourActuel);
    if (quantite > restant) {
      return {
        ok: false,
        message: restant > 0
          ? `❌ Il ne vous reste que ${restant} recrue(s) sur votre quota de recrutement PNJ pour ce tour (limite de ${gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR}, tous ports confondus).`
          : `❌ Vous avez déjà atteint votre limite de ${gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR} recrues dans les ports PNJ ce tour-ci — revenez au prochain tour.`
      };
    }

    const resultat = await appliquerCoutEtEmbarquement(navire, quantite);
    if (!resultat.ok) return resultat;

    await consommerQuotaPNJ(await getPersonnageProprietaire(navire), quantite, etat.tourActuel);
    return { ok: true, message: `${resultat.message} Recrutés au port franc de **${marche.nom}**.` };
  }

  const resultat = await appliquerCoutEtEmbarquement(navire, quantite);
  if (!resultat.ok) return resultat;
  return { ok: true, message: `${resultat.message} Recrutés au port franc de **${marche.nom}**.` };
}

async function handleRecruterButton(interaction) {
  const navireId = interaction.customId.replace('navire_recruter_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut recruter de l'équipage.", flags: 64 });
  }

  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);

  if (navire.enConstruction) {
    return interaction.reply({ content: `❌ **${navire.nom}** est encore en construction (fin au tour ${navire.tourFinConstruction}).`, flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de recrutement possible.`, flags: 64 });
  }

  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  if (navire.equipageActuel >= archetype.equipageMax) {
    return interaction.reply({ content: `❌ **${navire.nom}** a déjà son équipage au complet (${navire.equipageActuel}/${archetype.equipageMax}).`, flags: 64 });
  }

  // Choix du lieu de recrutement : n'importe quelle colonie joueur (plafonnée
  // par sa réserve de la Ferme), ou un port PNJ de la MÊME faction que le
  // capitaine (voir models/MarchePNJ.js#faction, appliquerRecrutementPNJ) —
  // les ports d'une autre faction n'apparaissent même pas dans la liste,
  // inutile de proposer un choix qui échouera à coup sûr. Pas d'option "sans
  // colonie" : tout recrutement passe désormais par un lieu plafonné, pour
  // qu'un équipage entier ne se reconstitue plus en un clic. Un navire PNJ
  // (piloté par un MJ) n'a pas d'affiliation réelle : tous les ports lui sont
  // ouverts, comme pour son coût déjà gratuit. Un capitaine d'affiliation
  // 'Autre' n'a pas non plus de faction propre : tous les ports lui sont
  // ouverts également (quota personnel toujours applicable, lui).
  const [colonies, marches, capitaine] = await Promise.all([
    Colonie.find().sort({ nom: 1 }),
    MarchePNJ.find().sort({ nom: 1 }),
    navire.estPNJ ? null : getPersonnageProprietaire(navire)
  ]);

  const marchesAccessibles = (navire.estPNJ || capitaine?.affiliation === 'Autre')
    ? marches
    : marches.filter(m => m.faction === capitaine?.affiliation);

  const optionsColonies = colonies.map(c => ({
    label: `🏛️ ${c.nom} (réserve : ${c.reservePersonnel})`,
    description: c.gouverneurId === navire.capitaineId
      ? 'Votre colonie — immédiat'
      : c.gouverneurId ? 'Accord du gouverneur requis' : 'Vacante — accès libre',
    value: `colonie|${c._id}`
  }));
  const optionsMarches = marchesAccessibles.map(m => ({
    label: `🏝️ ${m.nom} (port franc — ${m.faction})`,
    description: `Max ${gameData.LIMITE_RECRUTEMENT_PNJ_PAR_TOUR} recrue(s)/tour, tous ports confondus`,
    value: `pnj|${m._id}`
  }));

  const options = [...optionsColonies, ...optionsMarches].slice(0, 25);
  if (options.length === 0) {
    return interaction.reply({
      content: "❌ Aucune colonie, et aucun port PNJ de votre faction, où recruter pour le moment.",
      flags: 64
    });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_recrutercolonieselect_${navireId}`)
    .setPlaceholder('Où recrutez-vous ?')
    .addOptions(options);

  return interaction.reply({
    content: `👥 Où recrutez-vous l'équipage de **${navire.nom}** ?`,
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleRecruterColonieSelect(interaction) {
  const navireId = interaction.customId.replace('navire_recrutercolonieselect_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut recruter de l'équipage.", flags: 64 });
  }

  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const [type, id] = interaction.values[0].split('|');

  const modal = new ModalBuilder()
    .setCustomId(`navire_recrutermodal|${navireId}|${type}|${id || ''}`)
    .setTitle('Recruter des marins');

  const quantiteInput = new TextInputBuilder()
    .setCustomId('quantite')
    .setLabel(`Nombre de recrues (max ${archetype.equipageMax - navire.equipageActuel})`)
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
  return interaction.showModal(modal);
}

async function handleRecruterModalSubmit(interaction) {
  const [, navireId, type, id] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim());

  if (!Number.isInteger(quantite) || quantite <= 0) {
    return interaction.reply({ content: '❌ Le nombre de recrues doit être un entier positif.', flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut recruter de l'équipage.", flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de recrutement possible.`, flags: 64 });
  }

  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  if (!navire.estPNJ && navire.equipageActuel + quantite > archetype.equipageMax) {
    return interaction.reply({
      content: `❌ **${navire.nom}** ne peut pas dépasser ${archetype.equipageMax} hommes d'équipage (actuellement ${navire.equipageActuel}).`,
      flags: 64
    });
  }

  if (type === 'pnj') {
    const marche = await MarchePNJ.findById(id);
    if (!marche) {
      return interaction.reply({ content: '❌ Ce port PNJ a été supprimé.', flags: 64 });
    }
    const resultat = await appliquerRecrutementPNJ(navire, marche, quantite);
    if (!resultat.ok) return interaction.reply({ content: resultat.message, flags: 64 });
    const { embed, fichier } = await construireEmbedNavire(navire);
    return interaction.reply({ content: resultat.message, embeds: [embed], files: [fichier] });
  }

  // type === 'colonie'
  const colonie = await Colonie.findById(id);
  if (!colonie) {
    return interaction.reply({ content: '❌ Cette colonie a été supprimée.', flags: 64 });
  }

  // Immédiat : propre colonie du capitaine, colonie vacante, ou un MJ qui agit.
  const immediat = estMJ(interaction) || colonie.gouverneurId === null || colonie.gouverneurId === navire.capitaineId;
  if (immediat) {
    const resultat = await appliquerRecrutementColonie(navire, colonie, quantite);
    if (!resultat.ok) return interaction.reply({ content: resultat.message, flags: 64 });
    const { embed, fichier } = await construireEmbedNavire(navire);
    return interaction.reply({ content: resultat.message, embeds: [embed], files: [fichier] });
  }

  if (await DemandeUsageColonie.exists({ type: 'recrutement', navireId: navire._id, colonieId: colonie._id, statut: 'attente' })) {
    return interaction.reply({ content: `❌ Une demande de recrutement pour **${navire.nom}** à **${colonie.nom}** est déjà en attente.`, flags: 64 });
  }

  const demande = await DemandeUsageColonie.create({
    type: 'recrutement',
    navireId: navire._id,
    capitaineId: navire.capitaineId,
    capitainePersonnageId: navire.capitainePersonnageId,
    colonieId: colonie._id,
    quantite,
    expireAt: new Date(Date.now() + DUREE_EXPIRATION_DEMANDE_MS)
  });

  const boutons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`navire_demandecolonieaccepter_${demande._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`navire_demandecolonierefuser_${demande._id}`).setLabel('🚫 Refuser').setStyle(ButtonStyle.Danger)
  );

  return interaction.reply({
    content: `📨 <@${colonie.gouverneurId}>, **${navire.nom}** (<@${navire.capitaineId}>) demande à recruter **${quantite}** recrue(s) dans la réserve de **${colonie.nom}** — vous avez ${Math.round(DUREE_EXPIRATION_DEMANDE_MS / 60000)} min pour répondre.`,
    components: [boutons]
  });
}

// ------------------------------------------------------------------
// 📨 DEMANDE D'USAGE DE COLONIE (accord du gouverneur) — partagé entre
// réparation et recrutement dans la colonie d'un AUTRE joueur (voir
// models/DemandeUsageColonie.js, handleReparerColonieSelect,
// handleRecruterModalSubmit).
// ------------------------------------------------------------------

async function handleDemandeColonieAccepterButton(interaction) {
  const demandeId = interaction.customId.replace('navire_demandecolonieaccepter_', '');
  const demande = await DemandeUsageColonie.findById(demandeId);
  if (!demande || demande.statut !== 'attente') {
    return interaction.update({ content: '❌ Cette demande a expiré ou a déjà été traitée.', components: [] });
  }

  const colonie = await Colonie.findById(demande.colonieId);
  if (!colonie) {
    demande.statut = 'termine';
    await demande.save();
    return interaction.update({ content: '❌ Cette colonie a été supprimée.', components: [] });
  }
  if (colonie.gouverneurId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut répondre.', flags: 64 });
  }

  // Une 'construction' n'a pas encore de navire (il naît de cette acceptation) —
  // seuls 'reparation' et 'recrutement' portent un navireId à recharger.
  let resultat;
  if (demande.type === 'construction') {
    const { etat } = await verifierEtAvancerTour();
    const demandeur = await resoudrePersonnage(demande.capitainePersonnageId, demande.capitaineId);
    if (!demandeur) {
      demande.statut = 'termine';
      await demande.save();
      return interaction.update({ content: "❌ Le demandeur n'a plus de personnage validé.", components: [] });
    }
    resultat = await appliquerConstructionColonie(demandeur, colonie, demande.navireSpec, etat);
  } else {
    const navire = await Navire.findById(demande.navireId);
    if (!navire) {
      demande.statut = 'termine';
      await demande.save();
      return interaction.update({ content: '❌ Ce navire a été supprimé.', components: [] });
    }

    if (demande.type === 'reparation') {
      if (navire.statutReparation === 'en_cours') {
        resultat = { ok: false, message: `⚠️ **${navire.nom}** a déjà commencé une réparation ailleurs entre-temps.` };
      } else {
        const { etat } = await verifierEtAvancerTour();
        resultat = await appliquerReparationColonie(navire, colonie, etat);
      }
    } else {
      const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
      if (!navire.estPNJ && navire.equipageActuel + demande.quantite > archetype.equipageMax) {
        resultat = { ok: false, message: `⚠️ **${navire.nom}** ne peut plus accueillir ${demande.quantite} recrue(s) (équipage complet entre-temps).` };
      } else {
        resultat = await appliquerRecrutementColonie(navire, colonie, demande.quantite);
      }
    }
  }

  demande.statut = 'termine';
  await demande.save();

  return interaction.update({
    content: `✅ **${colonie.nom}** accepte la demande de <@${demande.capitaineId}> — ${resultat.message}`,
    components: []
  });
}

async function handleDemandeColonieRefuserButton(interaction) {
  const demandeId = interaction.customId.replace('navire_demandecolonierefuser_', '');
  const demande = await DemandeUsageColonie.findById(demandeId);
  if (!demande || demande.statut !== 'attente') {
    return interaction.update({ content: '❌ Cette demande a expiré ou a déjà été traitée.', components: [] });
  }

  const colonie = await Colonie.findById(demande.colonieId);
  if (colonie && colonie.gouverneurId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut répondre.', flags: 64 });
  }

  demande.statut = 'termine';
  await demande.save();

  const TYPE_LABEL = {
    reparation: 'la réparation',
    recrutement: 'le recrutement',
    construction: 'la construction navale'
  };
  return interaction.update({
    content: `🚫 **${colonie ? colonie.nom : 'La colonie'}** refuse ${TYPE_LABEL[demande.type]} demandé(e) par <@${demande.capitaineId}>.`,
    components: []
  });
}

// ------------------------------------------------------------------
// 🖼️ IMAGE
// ------------------------------------------------------------------

async function handleImageButton(interaction) {
  const navireId = interaction.customId.replace('navire_image_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut changer son image.", flags: 64 });
  }

  const modal = new ModalBuilder()
    .setCustomId(`navire_imagemodal_${navire._id}`)
    .setTitle('Image du navire');

  const urlInput = new TextInputBuilder()
    .setCustomId('url')
    .setLabel('URL de l\'image (laisser vide pour retirer)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false);

  if (navire.image) urlInput.setValue(navire.image);

  modal.addComponents(new ActionRowBuilder().addComponents(urlInput));
  return interaction.showModal(modal);
}

async function handleImageModalSubmit(interaction) {
  const navireId = interaction.customId.replace('navire_imagemodal_', '');
  const url = interaction.fields.getTextInputValue('url').trim();

  if (url && !url.startsWith('http')) {
    return interaction.reply({ content: '❌ Le lien doit commencer par http.', flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut changer son image.", flags: 64 });
  }

  navire.image = url || null;
  await navire.save();

  const { embed, fichier } = await construireEmbedNavire(navire);
  return interaction.reply({
    content: url ? `✅ Image de **${navire.nom}** mise à jour.` : `✅ Image de **${navire.nom}** retirée.`,
    embeds: [embed],
    files: [fichier]
  });
}

// ------------------------------------------------------------------
// 🛠️ NAVIRE (MJ) — édition libre de tout ce qui se mesure en nombre sur un
// navire (équipage, PV coque/mâts, canons, cargaison) : corrections RP,
// dégâts/soins arbitrés, récompenses de pillage... Aucun coût, aucun accord
// d'une autre partie (contrairement à 🔄 Échanger). Chaque catégorie reste
// bornée par ses limites STRUCTURELLES (taille de coque/cale de l'archétype),
// exactement comme les outils joueurs équivalents (Recruter, Canons) — un MJ
// corrige l'état d'un navire, il n'invente pas un navire plus gros que son
// archétype. Plafond dur de cale (gameData.SURCHARGE_MAX_CALE) systématique
// sur canons ET cargaison, conformément à la règle : il s'applique PARTOUT où
// de la cale peut être occupée, sans exception MJ.
// ------------------------------------------------------------------

const CATEGORIES_EDIT_MJ = {
  equipage: { label: '👥 Équipage', unite: 'marin(s)' },
  pvCoque: { label: '🛡️ PV Coque', unite: 'PV de coque' },
  pvMats: { label: '⛵ PV Mâts', unite: 'PV de mâts' },
  quatre: { label: '💣 Canons 4 livres', unite: 'canon(s) 4lb' },
  douze: { label: '💣 Canons 12 livres', unite: 'canon(s) 12lb' },
  vingtQuatre: { label: '💣 Canons 24 livres', unite: 'canon(s) 24lb' },
  bois: { label: '🪵 Bois (cargaison)', unite: 'Bois' },
  pierre: { label: '🪨 Pierre (cargaison)', unite: 'Pierre' },
  ...Object.fromEntries(Object.entries(gameData.RESSOURCES_SECONDAIRES).map(
    ([cle, def]) => [cle, { label: `${def.emoji} ${def.label} (cargaison)`, unite: def.label }]
  ))
};

const CALIBRES = ['quatre', 'douze', 'vingtQuatre'];

async function handleEditMJButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  }
  const navireId = interaction.customId.replace('navire_editmj_', '');

  const select = new StringSelectMenuBuilder()
    .setCustomId(`navire_editmjselect_${navireId}`)
    .setPlaceholder('Choisissez ce que vous voulez ajuster')
    .addOptions(Object.entries(CATEGORIES_EDIT_MJ).map(([cle, def]) => ({ label: def.label, value: cle })));

  return interaction.reply({
    content: 'Que voulez-vous modifier sur ce navire ?',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleEditMJSelect(interaction) {
  if (!estMJ(interaction)) {
    return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [] });
  }
  const navireId = interaction.customId.replace('navire_editmjselect_', '');
  const categorie = interaction.values[0];
  const def = CATEGORIES_EDIT_MJ[categorie];

  const modal = new ModalBuilder()
    .setCustomId(`navire_editmjmodal|${navireId}|${categorie}`)
    .setTitle(`Ajuster : ${def.label}`.slice(0, 45));

  const quantiteInput = new TextInputBuilder()
    .setCustomId('quantite')
    .setLabel('Quantité (négative pour retirer)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
  return interaction.showModal(modal);
}

async function handleEditMJModalSubmit(interaction) {
  const [, navireId, categorie] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim(), { negatif: true });

  if (Number.isNaN(quantite) || quantite === 0) {
    return interaction.reply({ content: '❌ La quantité doit être un entier non nul.', flags: 64 });
  }
  if (!estMJ(interaction)) {
    return interaction.reply({ content: '❌ Réservé au rôle MJ.', flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }

  const def = CATEGORIES_EDIT_MJ[categorie];
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype];
  const estCanon = CALIBRES.includes(categorie);
  const estCargaisonPrincipale = categorie === 'bois' || categorie === 'pierre';
  const estCargaisonSecondaire = !!gameData.RESSOURCES_SECONDAIRES[categorie];

  let stockActuel;
  if (categorie === 'equipage') stockActuel = navire.equipageActuel;
  else if (categorie === 'pvCoque') stockActuel = navire.pvCoqueActuel;
  else if (categorie === 'pvMats') stockActuel = navire.pvMatsActuel;
  else if (estCanon) stockActuel = navire.canons[categorie];
  else if (estCargaisonPrincipale) stockActuel = navire.cargaison[categorie];
  else stockActuel = navire.cargaison.ressources.get(categorie) || 0;

  const nouveauStock = stockActuel + quantite;
  if (nouveauStock < 0) {
    return interaction.reply({ content: `❌ **${navire.nom}** n'a que ${stockActuel} ${def.unite}.`, flags: 64 });
  }

  // Plafonds structurels de l'archétype — sautés pour les navires PNJ, déjà
  // hors normes (voir models/Navire.js#estPNJ), comme pour Recruter/Canons.
  if (categorie === 'equipage' && !navire.estPNJ && nouveauStock > archetype.equipageMax) {
    return interaction.reply({ content: `❌ **${navire.nom}** ne peut pas dépasser ${archetype.equipageMax} hommes d'équipage.`, flags: 64 });
  }
  if (categorie === 'pvCoque' && nouveauStock > navire.pvCoqueMax) {
    return interaction.reply({ content: `❌ **${navire.nom}** ne peut pas dépasser ${navire.pvCoqueMax} PV de coque.`, flags: 64 });
  }
  if (categorie === 'pvMats' && nouveauStock > navire.pvMatsMax) {
    return interaction.reply({ content: `❌ **${navire.nom}** ne peut pas dépasser ${navire.pvMatsMax} PV de mâts.`, flags: 64 });
  }
  if (estCanon && !navire.estPNJ) {
    const totalAutresCalibres = CALIBRES.reduce((t, c) => t + navire.canons[c], 0) - stockActuel;
    if (totalAutresCalibres + nouveauStock > archetype.canonsMax) {
      return interaction.reply({ content: `❌ **${navire.nom}** ne peut pas dépasser ${archetype.canonsMax} canons au total.`, flags: 64 });
    }
  }

  // Plafond dur de cale (voir gameData.SURCHARGE_MAX_CALE) — canons ET
  // cargaison se disputent la même cale (utils/navires.js#calculerCaleOccupee) ;
  // ne concerne qu'un ajout, un retrait allège toujours la cale.
  if (quantite > 0 && (estCanon || estCargaisonPrincipale || estCargaisonSecondaire)) {
    const budgetCale = navires.calculerBudgetCaleRestant(navire);
    const coutCale = estCanon ? gameData.POIDS_CANONS[categorie].cale * quantite : quantite;
    if (coutCale > budgetCale) {
      return interaction.reply({
        content: `❌ La cale de **${navire.nom}** ne peut pas absorber ça (surcharge de ${Math.round(gameData.SURCHARGE_MAX_CALE * 100)}% déjà atteinte).`,
        flags: 64
      });
    }
  }

  if (categorie === 'equipage') navire.equipageActuel = nouveauStock;
  else if (categorie === 'pvCoque') navire.pvCoqueActuel = nouveauStock;
  else if (categorie === 'pvMats') navire.pvMatsActuel = nouveauStock;
  else if (estCanon) navire.canons[categorie] = nouveauStock;
  else if (estCargaisonPrincipale) navire.cargaison[categorie] = nouveauStock;
  else navire.cargaison.ressources.set(categorie, nouveauStock);

  await navire.save();

  const { embed, fichier } = await construireEmbedNavire(navire);
  return interaction.reply({
    content: `✅ ${quantite >= 0 ? '+' : ''}${quantite} ${def.unite} pour **${navire.nom}** (nouveau : ${nouveauStock}).`,
    embeds: [embed],
    files: [fichier]
  });
}

// ------------------------------------------------------------------
// 🔄 ÉCHANGER (délègue à commands/echangenaval.js)
// ------------------------------------------------------------------

async function handleEchangeButton(interaction) {
  const navireId = interaction.customId.replace('navire_echange_', '');
  return echangeNaval.demarrerDepuisNavire(interaction, navireId);
}

// ------------------------------------------------------------------
// 📋 FICHE (partagée entre l'appel direct de /navire et le sélecteur
// navire_mesnaviresselect utilisé quand un capitaine possède plusieurs navires)
// ------------------------------------------------------------------

async function afficherFicheNavire(interaction, navire, viaSelect = false) {
  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);

  // Rattrapage paresseux : un capitaine déjà en poste avant l'introduction de
  // la promotion automatique (voir handleEperonSelect) peut ne pas encore être
  // au grade "Capitaine" — on le corrige à la prochaine consultation de son navire.
  // Un navire PNJ n'a pas de "capitaine" au sens propre (l'ID stocké est celui du
  // MJ créateur) : pas de promotion de grade à son profit.
  if (!navire.estPNJ) {
    const capitaineActuel = await getPersonnageProprietaire(navire);
    if (capitaineActuel && grades.appliquerPromotionCapitaine(capitaineActuel)) {
      await capitaineActuel.save();
    }
  }

  const payload = await construirePayloadFiche(interaction, navire);

  // viaSelect = on arrive du menu déroulant "lequel afficher ?" (plusieurs
  // navires), qui est ÉPHÉMÈRE. Un simple interaction.update garderait la fiche
  // éphémère — donc visible du seul capitaine, alors que le chemin à un seul
  // navire (interaction.reply sans ephemeral) l'affiche publiquement. Pour que
  // les deux chemins se comportent pareil, on referme le menu éphémère puis on
  // publie la fiche dans le salon.
  if (viaSelect) {
    await interaction.update({ content: `⛵ Fiche de **${navire.nom}** ci-dessous.`, components: [], embeds: [] });
    return interaction.channel.send(payload);
  }
  return interaction.reply(payload);
}

// Construit { embeds, components } de la fiche d'un navire pour CE spectateur :
// boutons de commandement complets pour le propriétaire (ou un MJ), sinon
// éventuellement "Rejoindre l'équipage" + toujours "Actualiser" (comme la fiche
// publique d'une colonie, rafraîchissable par tous). Partagé par l'affichage
// initial (afficherFicheNavire) et le rafraîchissement (handleActualiserButton).
async function construirePayloadFiche(interaction, navire) {
  const estProprietaire = navire.capitaineId === interaction.user.id || estMJ(interaction);

  let composants = [];
  if (estProprietaire) {
    // Le propriétaire a déjà 🔄 Actualiser dans ses rangées de boutons
    // (voir construireBoutonsNavire).
    composants = construireBoutonsNavire(navire);
  } else if (!navire.estPNJ) {
    const boutons = [];
    const eligibilite = await equipage.verifierEligibiliteCandidat(navire, interaction.user.id);
    if (eligibilite.ok) {
      boutons.push(new ButtonBuilder().setCustomId(`equipage_rejoindre_${navire._id}`).setLabel("🙋 Rejoindre l'équipage").setStyle(ButtonStyle.Success));
    }
    boutons.push(new ButtonBuilder().setCustomId(`navire_actualiser_${navire._id}`).setLabel('🔄 Actualiser').setStyle(ButtonStyle.Secondary));
    composants = [new ActionRowBuilder().addComponents(...boutons)];
  }

  const { embed, fichier } = await construireEmbedNavire(navire);
  return { embeds: [embed], files: [fichier], components: composants };
}

// 🔄 Actualiser — reconstruit la fiche en place (même principe que
// colonie.js#handleActualiserButton). Les échéances de tour sont rejouées par
// afficherFicheNavire ; ici on se contente de reconstruire depuis l'état frais
// en base et d'écraser le message existant.
async function handleActualiserButton(interaction) {
  const navireId = interaction.customId.replace('navire_actualiser_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }
  const { etat } = await verifierEtAvancerTour();
  await resoudreEcheances(navire, etat.tourActuel);
  return interaction.update(await construirePayloadFiche(interaction, navire));
}

// ------------------------------------------------------------------
// 📋 LISTE (anciennement /navires) — lecture seule, tous les navires.
// ------------------------------------------------------------------

const LIGNES_PAR_EMBED_LISTE = 20;

function ligneNavireListe(navire) {
  const archetype = gameData.ARCHETYPES_NAVIRES[navire.archetype].label;
  let statut;
  if (navire.enConstruction) {
    statut = `🚧 En construction (fin tour ${navire.tourFinConstruction})`;
  } else {
    const etatCoque = navires.getEtatCoque(navire);
    statut = etatCoque.cle === 'intact' ? '✅ Prêt' : `⚠️ ${etatCoque.label}`;
  }
  const proprietaire = navire.estPNJ ? '🏴 PNJ' : `<@${navire.capitaineId}>`;
  return `⛵ **${navire.nom}** — ${archetype} · ${proprietaire} · ${statut}`;
}

async function listerNavires(interaction) {
  // Exclut les avatars ÉPHÉMÈRES de Fort (Navire.estFort) : invisibles hors
  // d'une bataille navale, ce ne sont pas des navires au sens du jeu.
  const tousLesNavires = await Navire.find({ estFort: { $ne: true } }).sort({ nom: 1 });
  if (tousLesNavires.length === 0) {
    return interaction.reply({ content: 'Aucun navire construit pour le moment.', flags: 64 });
  }

  const lignes = tousLesNavires.map(ligneNavireListe);
  const embeds = [];
  for (let i = 0; i < lignes.length; i += LIGNES_PAR_EMBED_LISTE) {
    const groupe = lignes.slice(i, i + LIGNES_PAR_EMBED_LISTE);
    const embed = new EmbedBuilder().setColor(0x2C6E91).setDescription(groupe.join('\n'));
    if (i === 0) embed.setTitle(`⛵ Navires (${tousLesNavires.length})`);
    embeds.push(embed);
  }
  return interaction.reply({ embeds: embeds.slice(0, 10) });
}

// ------------------------------------------------------------------
// 🛡️ ADMINISTRATION MJ (anciennement /naviremj) — donner/pnj/supprimer/transferer.
// ------------------------------------------------------------------

// Le nom d'un navire finit en libellé d'option de menu déroulant (bataille
// navale, échange, équipage...), plafonné à 100 caractères par Discord — un nom
// plus long y déclenche un échec d'interaction qui bloque la manœuvre. La
// création par chantier (/colonie -> construire) est déjà bornée de fait (le
// nom entre dans un customId limité à 100), mais "mj donner"/"mj pnj" créent
// le navire directement depuis une option de commande non bornée : on la borne ici.
const MAX_LONGUEUR_NOM_NAVIRE = 80;

async function handleMJDonner(interaction) {
  const joueurUser = interaction.options.getUser('joueur');
  const nom = interaction.options.getString('nom').trim();
  const archetype = interaction.options.getString('archetype');
  const coque = interaction.options.getString('coque') || 'chene';
  const greement = interaction.options.getString('greement') || 'carre';
  const eperon = interaction.options.getString('eperon') || 'aucun';

  if (nom.length > MAX_LONGUEUR_NOM_NAVIRE) {
    return interaction.reply({ content: `❌ Nom trop long (${nom.length} caractères, maximum ${MAX_LONGUEUR_NOM_NAVIRE}).`, flags: 64 });
  }

  // Le navire est attribué au personnage que ce joueur incarne.
  const capitaine = await getPersonnageActif(joueurUser.id);
  if (!capitaine) {
    return interaction.reply({ content: "❌ Ce joueur n'a pas de personnage validé.", flags: 64 });
  }

  // Un navire ne peut pas être confié à un joueur déjà embarqué dans l'équipage
  // d'un autre capitaine — même règle qu'à l'acceptation d'un transfert (voir
  // handleMJTransferer) : on ne commande pas un navire tout en servant sur un autre.
  if (capitaine.navireId) {
    const navireEquipage = await Navire.findById(capitaine.navireId);
    return interaction.reply({
      content: `❌ <@${joueurUser.id}> fait partie de l'équipage${navireEquipage ? ` de **${navireEquipage.nom}**` : ''} — il doit d'abord le quitter (bouton 🚪 Quitter l'équipage sur \`/personnage voir\`) pour prendre un commandement.`,
      flags: 64
    });
  }

  const existant = await trouverParNom(Navire, nom);
  if (existant) {
    return interaction.reply({ content: `❌ Un navire nommé **${existant.nom}** existe déjà.`, flags: 64 });
  }

  const archetypeDef = gameData.ARCHETYPES_NAVIRES[archetype];
  const coqueDef = gameData.MATERIAUX_NAVIRES.coques[coque];
  const pvCoqueMax = Math.round(archetypeDef.pvCoqueMax * (1 + coqueDef.modPV));
  const pvMatsMax = Math.round(pvCoqueMax * gameData.RATIO_PV_MATS_SUR_COQUE);

  const navire = await Navire.create({
    nom,
    capitaineId: joueurUser.id,
    capitainePersonnageId: capitaine._id,
    archetype,
    coque,
    greement,
    eperon,
    pvCoqueMax,
    pvCoqueActuel: pvCoqueMax,
    pvMatsMax,
    pvMatsActuel: pvMatsMax,
    enConstruction: false
  });

  if (grades.appliquerPromotionCapitaine(capitaine)) {
    await capitaine.save();
  }

  return interaction.reply(
    `✅ **${navire.nom}** (${archetypeDef.label}) donné à <@${joueurUser.id}>, prêt à naviguer.\n` +
    `Utilisez \`/navire voir nom:${nom}\` pour le gérer (armement, gréement, équipage, réparation...).`
  );
}

async function handleMJPnj(interaction) {
  const nom = interaction.options.getString('nom').trim();
  const archetype = interaction.options.getString('archetype');
  const coque = interaction.options.getString('coque') || 'chene';
  const greement = interaction.options.getString('greement') || 'carre';
  const eperon = interaction.options.getString('eperon') || 'aucun';

  if (nom.length > MAX_LONGUEUR_NOM_NAVIRE) {
    return interaction.reply({ content: `❌ Nom trop long (${nom.length} caractères, maximum ${MAX_LONGUEUR_NOM_NAVIRE}).`, flags: 64 });
  }

  const existant = await trouverParNom(Navire, nom);
  if (existant) {
    return interaction.reply({ content: `❌ Un navire nommé **${existant.nom}** existe déjà.`, flags: 64 });
  }

  const archetypeDef = gameData.ARCHETYPES_NAVIRES[archetype];
  const coqueDef = gameData.MATERIAUX_NAVIRES.coques[coque];
  const pvCoqueDefaut = Math.round(archetypeDef.pvCoqueMax * (1 + coqueDef.modPV));
  const pvMatsDefaut = Math.round(pvCoqueDefaut * gameData.RATIO_PV_MATS_SUR_COQUE);

  const pvCoqueMax = interaction.options.getInteger('pvcoque') ?? pvCoqueDefaut;
  const pvMatsMax = interaction.options.getInteger('pvmats') ?? pvMatsDefaut;
  const canons4 = interaction.options.getInteger('canons4') || 0;
  const canons12 = interaction.options.getInteger('canons12') || 0;
  const canons24 = interaction.options.getInteger('canons24') || 0;
  const equipageDepart = interaction.options.getInteger('equipage') || 0;

  if (pvCoqueMax <= 0 || pvMatsMax <= 0) {
    return interaction.reply({ content: '❌ Les PV de coque et de mâts doivent être des entiers positifs.', flags: 64 });
  }
  if (canons4 < 0 || canons12 < 0 || canons24 < 0 || equipageDepart < 0) {
    return interaction.reply({ content: '❌ Canons et équipage doivent être des entiers positifs ou nuls.', flags: 64 });
  }

  const navire = await Navire.create({
    nom,
    capitaineId: interaction.user.id,
    estPNJ: true,
    archetype,
    coque,
    greement,
    eperon,
    canons: { quatre: canons4, douze: canons12, vingtQuatre: canons24 },
    equipageActuel: equipageDepart,
    pvCoqueMax,
    pvCoqueActuel: pvCoqueMax,
    pvMatsMax,
    pvMatsActuel: pvMatsMax,
    enConstruction: false
  });

  return interaction.reply(
    `✅ Navire PNJ **${navire.nom}** (${archetypeDef.label}) créé — vous seul(e) le pilotez via \`/bataille navale\`.\n` +
    `PV coque : ${pvCoqueMax}${pvCoqueMax !== pvCoqueDefaut ? ` (normal : ${pvCoqueDefaut})` : ''} · ` +
    `PV mâts : ${pvMatsMax}${pvMatsMax !== pvMatsDefaut ? ` (normal : ${pvMatsDefaut})` : ''} · ` +
    `Canons : 4lb ${canons4} / 12lb ${canons12} / 24lb ${canons24} · Équipage : ${equipageDepart}.\n` +
    `Utilisez \`/navire voir nom:${nom}\` pour l'afficher.`
  );
}

async function handleMJSupprimer(interaction) {
  const nom = interaction.options.getString('nom').trim();
  const navire = await trouverParNom(Navire, nom);
  if (!navire) {
    return interaction.reply({ content: `❌ Aucun navire nommé **${nom}**.`, flags: 64 });
  }

  const embed = new EmbedBuilder()
    .setTitle('⚠️ Confirmer la suppression')
    .setColor(0x8B0000)
    .setDescription(
      `Vous êtes sur le point de supprimer **définitivement** **${navire.nom}** ` +
      `(${gameData.ARCHETYPES_NAVIRES[navire.archetype].label}${navire.estPNJ ? ', PNJ' : `, capitaine <@${navire.capitaineId}>`}).\n` +
      `Cette action est **irréversible** : le navire, sa cargaison et son historique seront perdus.`
    );

  const confirmer = new ButtonBuilder().setCustomId(`naviremj_supprimerconfirme_${navire._id}`).setLabel('🗑️ Supprimer définitivement').setStyle(ButtonStyle.Danger);
  const annuler = new ButtonBuilder().setCustomId('naviremj_supprimerannule').setLabel('Annuler').setStyle(ButtonStyle.Secondary);

  return interaction.reply({ embeds: [embed], components: [new ActionRowBuilder().addComponents(confirmer, annuler)], flags: 64 });
}

async function handleMJTransferer(interaction) {
  const nom = interaction.options.getString('nom').trim();
  const joueurUser = interaction.options.getUser('joueur');

  const navire = await trouverParNom(Navire, nom);
  if (!navire) {
    return interaction.reply({ content: `❌ Aucun navire nommé **${nom}**.`, flags: 64 });
  }
  if (navire.capitaineId === joueurUser.id && !navire.estPNJ) {
    return interaction.reply({ content: `❌ **${navire.nom}** est déjà commandé par <@${joueurUser.id}>.`, flags: 64 });
  }

  // Le navire est confié au personnage que ce joueur incarne.
  const capitaine = await getPersonnageActif(joueurUser.id);
  if (!capitaine) {
    return interaction.reply({ content: "❌ Ce joueur n'a pas de personnage validé — impossible de lui confier un navire.", flags: 64 });
  }

  // On ne peut pas recevoir un navire tant qu'on sert dans l'équipage d'un autre
  // capitaine : un personnage n'est membre que d'un seul équipage à la fois (voir
  // commands/equipage.js), et verifierEligibiliteCandidat interdit déjà à un
  // capitaine de rejoindre un équipage. Sans ce garde-fou, le transfert créait
  // exactement l'état inverse — un capitaine encore inscrit sur le rôle
  // d'équipage d'un autre navire — que rien ne pouvait plus défaire proprement.
  if (capitaine.navireId) {
    const navireEquipage = await Navire.findById(capitaine.navireId);
    return interaction.reply({
      content: `❌ <@${joueurUser.id}> fait partie de l'équipage${navireEquipage ? ` de **${navireEquipage.nom}**` : ''} — il ne peut pas accepter **${navire.nom}** tant qu'il n'a pas quitté cet équipage (bouton 🚪 Quitter l'équipage sur \`/personnage voir\`).`,
      flags: 64
    });
  }

  // Un navire engagé a son capitaineId dénormalisé dans la BatailleNavale
  // (camps.navires.capitaineId) : changer le capitaine en plein combat
  // rendrait ce champ obsolète (le nouveau capitaine ne pourrait pas jouer
  // les rounds suivants). On demande de clôturer d'abord (bouton 🛑 Clôturer (MJ)).
  const bataille = await BatailleNavale.findOne({
    statut: { $in: ['attente', 'mouvement', 'action', 'abordage_reaction', 'abordage'] },
    'camps.navires.navireId': navire._id
  });
  if (bataille) {
    return interaction.reply({
      content: `❌ **${navire.nom}** est engagé dans une bataille navale — clôturez-la d'abord (bouton 🛑 Clôturer (MJ) sur le message de combat).`,
      flags: 64
    });
  }

  const ancienCapitaineId = navire.capitaineId;
  const etaitPNJ = navire.estPNJ;

  navire.capitaineId = joueurUser.id;
  navire.capitainePersonnageId = capitaine._id;
  // Un navire "MJ temporaire" (PNJ) devient un navire de joueur normal une
  // fois transmis : il rejoint la flotte de son nouveau capitaine comme
  // n'importe quel autre navire (mêmes boutons, équipage nommé possible...).
  navire.estPNJ = false;
  await navire.save();

  // Une demande d'équipage en attente référence le capitaine au moment de sa
  // création (models/DemandeEquipage.js#capitaineId) — plus valide une fois
  // le navire transféré, on la purge (même geste que "mj supprimer").
  await DemandeEquipage.deleteMany({ navireId: navire._id, statut: 'attente' });

  if (grades.appliquerPromotionCapitaine(capitaine)) {
    await capitaine.save();
  }

  return interaction.reply(
    `✅ **${navire.nom}**${etaitPNJ ? ' (ex-PNJ MJ)' : ''} confié à <@${joueurUser.id}> — il rejoint sa flotte.` +
    `${!etaitPNJ ? ` Ancien capitaine : <@${ancienCapitaineId}>.` : ''}\n` +
    `Utilisez \`/navire voir nom:${nom}\` pour le gérer.`
  );
}

async function handleMJSupprimerConfirmeButton(interaction) {
  if (!estMJ(interaction)) {
    return interaction.update({ content: '❌ Réservé au rôle MJ.', components: [], embeds: [] });
  }

  const navireId = interaction.customId.replace('naviremj_supprimerconfirme_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.update({ content: '❌ Ce navire a déjà été supprimé.', components: [], embeds: [] });
  }

  // Nettoyage des références qui pointent vers ce navire — évite qu'une
  // bataille/demande d'équipage/proposition d'échange reste bloquée en
  // "active" indéfiniment (une bataille en phase mouvement/action n'expire
  // jamais toute seule), et qu'un membre d'équipage reste lié à un navire
  // qui n'existe plus. On supprime ces documents plutôt que de les marquer
  // "termine" : une fois inutiles, ils n'ont plus aucune raison de rester en base.
  await BatailleNavale.deleteMany({
    statut: { $in: ['attente', 'mouvement', 'action', 'abordage_reaction', 'abordage'] },
    'camps.navires.navireId': navire._id
  });
  await DemandeEquipage.deleteMany({ navireId: navire._id, statut: 'attente' });
  // Sans filtre de statut : un brouillon d'échange (voir models/EchangeNaval.js)
  // référence déjà ce navire dès sa création, pas seulement une fois envoyé.
  await EchangeNaval.deleteMany({
    $or: [{ navireId: navire._id }, { navireCibleId: navire._id }]
  });
  await Personnage.updateMany({ navireId: navire._id }, { navireId: null });

  await Navire.deleteOne({ _id: navire._id });

  return interaction.update({
    content: `🗑️ **${navire.nom}** a été supprimé définitivement.`,
    embeds: [],
    components: []
  });
}

async function handleMJSupprimerAnnuleButton(interaction) {
  return interaction.update({ content: '❌ Suppression annulée.', embeds: [], components: [] });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('navire')
    .setDescription("Afficher et gérer un navire")
    .addSubcommand(sub =>
      sub.setName('voir')
        .setDescription("Afficher la fiche d'un navire")
        .addStringOption(opt =>
          opt.setName('nom').setDescription('Nom du navire (par défaut : le vôtre)').setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName('liste')
        .setDescription('Liste tous les navires existants')
    )
    .addSubcommandGroup(group =>
      group.setName('mj')
        .setDescription('(MJ) Administration des navires')
        .addSubcommand(sub =>
          sub.setName('donner')
            .setDescription("Donner directement un navire prêt (sans passer par un chantier) à un joueur")
            .addUserOption(opt => opt.setName('joueur').setDescription('Le joueur qui reçoit le navire').setRequired(true))
            .addStringOption(opt => opt.setName('nom').setDescription('Nom du navire').setRequired(true))
            .addStringOption(opt =>
              opt.setName('archetype').setDescription('Archétype').setRequired(true)
                .addChoices(
                  { name: 'Sloop', value: 'sloop' },
                  { name: 'Brick', value: 'brick' },
                  { name: 'Corvette', value: 'corvette' },
                  { name: 'Frégate', value: 'fregate' },
                  { name: 'Galion', value: 'galion' }
                )
            )
            .addStringOption(opt =>
              opt.setName('coque').setDescription('Coque (défaut : Chêne européen)').setRequired(false)
                .addChoices(
                  { name: 'Pin des Caraïbes', value: 'pin' },
                  { name: 'Chêne européen', value: 'chene' },
                  { name: 'Acajou des tropiques', value: 'acajou' },
                  { name: 'Double coque calfatée', value: 'double' }
                )
            )
            .addStringOption(opt =>
              opt.setName('greement').setDescription('Gréement (défaut : Carré)').setRequired(false)
                .addChoices(
                  { name: 'Latin (léger)', value: 'latin' },
                  { name: 'Carré (standard)', value: 'carre' },
                  { name: 'Mixte (lourd)', value: 'mixte' }
                )
            )
            .addStringOption(opt =>
              opt.setName('eperon').setDescription('Éperon (défaut : Aucun)').setRequired(false)
                .addChoices(
                  { name: 'Aucun', value: 'aucun' },
                  { name: 'Court', value: 'court' },
                  { name: 'Long en fer', value: 'long' },
                  { name: 'De guerre', value: 'guerre' }
                )
            )
        )
        .addSubcommand(sub =>
          sub.setName('pnj')
            .setDescription('Créer un navire PNJ personnalisable, que vous seul(e) pilotez en bataille navale')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom du navire').setRequired(true))
            .addStringOption(opt =>
              opt.setName('archetype').setDescription('Archétype (base de départ, personnalisable ci-dessous)').setRequired(true)
                .addChoices(
                  { name: 'Sloop', value: 'sloop' },
                  { name: 'Brick', value: 'brick' },
                  { name: 'Corvette', value: 'corvette' },
                  { name: 'Frégate', value: 'fregate' },
                  { name: 'Galion', value: 'galion' }
                )
            )
            .addStringOption(opt =>
              opt.setName('coque').setDescription('Coque (défaut : Chêne européen)').setRequired(false)
                .addChoices(
                  { name: 'Pin des Caraïbes', value: 'pin' },
                  { name: 'Chêne européen', value: 'chene' },
                  { name: 'Acajou des tropiques', value: 'acajou' },
                  { name: 'Double coque calfatée', value: 'double' }
                )
            )
            .addStringOption(opt =>
              opt.setName('greement').setDescription('Gréement (défaut : Carré)').setRequired(false)
                .addChoices(
                  { name: 'Latin (léger)', value: 'latin' },
                  { name: 'Carré (standard)', value: 'carre' },
                  { name: 'Mixte (lourd)', value: 'mixte' }
                )
            )
            .addStringOption(opt =>
              opt.setName('eperon').setDescription('Éperon (défaut : Aucun)').setRequired(false)
                .addChoices(
                  { name: 'Aucun', value: 'aucun' },
                  { name: 'Court', value: 'court' },
                  { name: 'Long en fer', value: 'long' },
                  { name: 'De guerre', value: 'guerre' }
                )
            )
            .addIntegerOption(opt =>
              opt.setName('pvcoque').setDescription("PV de coque (défaut : valeur normale de l'archétype/coque)").setRequired(false)
            )
            .addIntegerOption(opt =>
              opt.setName('pvmats').setDescription('PV de mâts (défaut : valeur normale)').setRequired(false)
            )
            .addIntegerOption(opt => opt.setName('canons4').setDescription('Canons de 4 livres (défaut : 0)').setRequired(false))
            .addIntegerOption(opt => opt.setName('canons12').setDescription('Canons de 12 livres (défaut : 0)').setRequired(false))
            .addIntegerOption(opt => opt.setName('canons24').setDescription('Canons de 24 livres (défaut : 0)').setRequired(false))
            .addIntegerOption(opt => opt.setName('equipage').setDescription('Équipage (défaut : 0)').setRequired(false))
        )
        .addSubcommand(sub =>
          sub.setName('supprimer')
            .setDescription('Supprimer définitivement un navire (irréversible, demande confirmation)')
            .addStringOption(opt => opt.setName('nom').setDescription('Nom du navire à supprimer').setRequired(true))
        )
        .addSubcommand(sub =>
          sub.setName('transferer')
            .setDescription("Transférer un navire existant (y compris un PNJ temporaire) à un joueur, qui l'ajoute à sa flotte")
            .addStringOption(opt => opt.setName('nom').setDescription('Nom du navire à transférer').setRequired(true))
            .addUserOption(opt => opt.setName('joueur').setDescription('Le nouveau capitaine').setRequired(true))
        )
    ),

  async execute(interaction) {
    const groupe = interaction.options.getSubcommandGroup(false);

    if (groupe === 'mj') {
      if (!estMJ(interaction)) {
        return interaction.reply({ content: '❌ Commande réservée au rôle MJ.', flags: 64 });
      }

      const sousMJ = interaction.options.getSubcommand();
      if (sousMJ === 'donner') return handleMJDonner(interaction);
      if (sousMJ === 'pnj') return handleMJPnj(interaction);
      if (sousMJ === 'supprimer') return handleMJSupprimer(interaction);
      if (sousMJ === 'transferer') return handleMJTransferer(interaction);
      return;
    }

    const sous = interaction.options.getSubcommand();

    if (sous === 'liste') {
      return listerNavires(interaction);
    }

    // sous === 'voir'
    const nom = interaction.options.getString('nom');

    if (nom) {
      const navire = await trouverParNom(Navire, nom);
      if (!navire) {
        return interaction.reply({ content: `❌ Aucun navire nommé **${nom.trim()}**.`, flags: 64 });
      }
      return afficherFicheNavire(interaction, navire);
    }

    // La flotte du personnage INCARNÉ, pas celle du compte : les navires de son
    // autre personnage ne le regardent pas tant qu'il ne l'incarne pas
    // (voir utils/personnages.js#filtreNaviresDe).
    const moi = await getPersonnageActif(interaction.user.id);
    if (!moi) {
      return interaction.reply({ content: "❌ Vous n'avez pas de personnage validé.", flags: 64 });
    }
    const mesNavires = await Navire.find(filtreNaviresDe(moi));
    if (mesNavires.length === 0) {
      return interaction.reply({
        content: `❌ **${moi.nomPersonnage}** n'a pas de navire. Utilisez le bouton ⛵ Construire un navire sur \`/colonie voir\` pour en construire un.`,
        flags: 64
      });
    }
    if (mesNavires.length === 1) {
      return afficherFicheNavire(interaction, mesNavires[0]);
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId('navire_mesnaviresselect')
      .setPlaceholder('Choisissez le navire à afficher')
      .addOptions(mesNavires.slice(0, 25).map(n => ({
        label: n.nom,
        description: gameData.ARCHETYPES_NAVIRES[n.archetype].label,
        value: n._id.toString()
      })));

    return interaction.reply({
      content: `Vous commandez ${mesNavires.length} navires — lequel afficher ?`,
      components: [new ActionRowBuilder().addComponents(select)],
      flags: 64
    });
  },

  handleMJSupprimerConfirmeButton,
  handleMJSupprimerAnnuleButton,

  async handleMesNaviresSelect(interaction) {
    const navire = await Navire.findById(interaction.values[0]);
    if (!navire) {
      return interaction.update({ content: '❌ Navire introuvable (supprimé ?).', components: [] });
    }
    return afficherFicheNavire(interaction, navire, true);
  },

  demarrerConstruction,
  handleArchetypeSelect,
  handleCoqueSelect,
  handleGreementSelect,
  handleEperonSelect,
  handleArmerButton,
  handleArmerCalibreSelect,
  handleArmerModalSubmit,
  handleVoilesButton,
  handleVoilesSelect,
  handleReparerButton,
  handleReparerPayerButton,
  handleReparerColonieButton,
  handleReparerColonieSelect,
  handleRecruterButton,
  handleRecruterColonieSelect,
  handleRecruterModalSubmit,
  // Exportée pour être testable isolément (fonction pure, voir son commentaire).
  quotaPNJRestant,
  handleDemandeColonieAccepterButton,
  handleDemandeColonieRefuserButton,
  handleImageButton,
  handleImageModalSubmit,
  handleEditMJButton,
  handleEditMJSelect,
  handleEditMJModalSubmit,
  handleEchangeButton,
  handleActualiserButton
};
