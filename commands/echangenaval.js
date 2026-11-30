// commands/echangenaval.js
// Propositions d'échange de ressources impliquant un navire, sur le même
// principe propose→accepte/refuse que le duel. La contrepartie peut être une
// colonie OU un autre navire — toujours avec l'accord des deux parties.
//
// Le proposant construit d'abord un PANIER de mouvements (voir
// models/EchangeNaval.js) avant d'envoyer sa proposition — exactement comme le
// pillage d'abordage (commands/bataillenavale.js#panierPillage) : un don et une
// demande qui se COMPENSENT globalement (ex. donner 50 Bois pour faire de la
// place, puis recevoir 20 Rhum) peuvent chacun, pris isolément et dans le
// mauvais ordre, dépasser un plafond de cale que le total net ne dépasse pas.
// En ne vérifiant/appliquant qu'à l'acceptation, sur l'impact NET du panier
// entier, l'ordre des mouvements ajoutés n'a plus d'importance.
//
// Points d'entrée :
// - depuis /navire (bouton 🔄 Échanger) : le capitaine choisit d'abord le type
//   de contrepartie (colonie / autre navire), puis construit un panier
//   librement bidirectionnel (donner ET/OU recevoir) ;
// - depuis /colonie (bouton 📤 Donner à un navire) : le gouverneur ne peut que
//   donner (panier restreint aux mouvements "recoit", voir
//   EchangeNaval.donSeulement — il ne se sert pas tout seul dans le même geste).
// Les deux convergent vers le même panier et le même message public
// d'acceptation, pour éviter de dupliquer la logique.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const Navire = require('../models/Navire');
const Colonie = require('../models/Colonie');
const EchangeNaval = require('../models/EchangeNaval');
const gameData = require('../config/gameData');
const { getCapaciteStockage } = require('../utils/colonies');
const navires = require('../utils/navires');

const { estMJ } = require('../utils/permissions');
const { trouverParNom } = require('../utils/recherche');
const { getPersonnageProprietaire, resoudrePersonnage, crediterOr, debiterOr } = require('../utils/personnages');
const { lireEntier } = require('../utils/saisie');

const DUREE_EXPIRATION_ATTENTE_MS = 10 * 60 * 1000;

function nouvelleExpiration() {
  return new Date(Date.now() + DUREE_EXPIRATION_ATTENTE_MS);
}

const LABELS_RESSOURCES = {
  bois: { label: 'Bois', emoji: '🪵' },
  pierre: { label: 'Pierre', emoji: '🪨' },
  ...gameData.RESSOURCES_SECONDAIRES
};

// Les Pistoles (Or) sont une pseudo-ressource du panier (ressource: 'or') :
// contrairement au Bois/Pierre/denrées, elles ne vivent PAS sur le
// navire/la colonie mais sur le PERSONNAGE du responsable (capitaine pour un
// navire, gouverneur pour une colonie). Elles n'ont donc ni tonnage de cale ni
// plafond d'Entrepôt — traitées à part partout (voir estOr). Un échange de
// Pistoles avec une colonie débite/crédite la bourse du GOUVERNEUR, pas la
// colonie elle-même (qui n'a pas de trésor propre).
const LABEL_OR = { label: 'Pistoles', emoji: '💰' };
function estOr(ressource) {
  return ressource === 'or';
}
function libelleRessource(ressource) {
  return estOr(ressource) ? LABEL_OR : LABELS_RESSOURCES[ressource];
}

// bois/pierre sont des champs directs, les ressources secondaires passent par
// la Map "ressources" — même convention sur Navire.cargaison et sur Colonie.
// (Jamais appelée avec 'or' : les Pistoles ne sont pas un stock d'entité, voir
// les bourses de Personnage plus bas.)
function lireRessource(entite, ressource) {
  if (ressource === 'bois' || ressource === 'pierre') return entite[ressource];
  return entite.ressources.get(ressource) || 0;
}

function ecrireRessource(entite, ressource, valeur) {
  if (ressource === 'bois' || ressource === 'pierre') entite[ressource] = valeur;
  else entite.ressources.set(ressource, valeur);
}

// Bourses d'Or (Personnage) des deux parties : persoA = responsable du navire A
// (son capitaine), persoB = responsable de la partie B (gouverneur d'une
// colonie, ou capitaine du navire cible). L'un ou l'autre peut être null —
// gouverneur vacant, ou "capitaine" PNJ (MJ) sans personnage joueur : dans ce
// cas aucun mouvement d'Or n'est possible de/vers cette partie (voir
// construireOptionsEchangePanier et handleAccepterButton).
async function chargerBoursesOr(navireA, partieB) {
  const [persoA, persoB] = await Promise.all([
    getPersonnageProprietaire(navireA),
    partieB.responsableId
      ? resoudrePersonnage(partieB.responsablePersonnageId, partieB.responsableId)
      : null
  ]);
  return { persoA, persoB };
}

// Vérifie que l'utilisateur qui interagit a bien la légitimité de proposer cet
// échange : capitaine du navire A, ou (si la cible est une colonie) gouverneur
// de cette colonie — couvre le flux amorcé depuis /navire comme celui amorcé
// depuis /colonie. Revérifié à CHAQUE étape de construction du panier, pas
// seulement à l'ouverture du premier menu (même principe que
// colonie.js#handleBatimentSelect) : si la propriété change en cours de route
// (navire transféré, gouverneur remplacé...), l'ancien proposant perd
// immédiatement le droit de continuer à modifier le brouillon.
async function estProposantLegitime(interaction, navireId, type, cibleId) {
  if (estMJ(interaction)) return true;

  const navire = await Navire.findById(navireId);
  if (navire && navire.capitaineId === interaction.user.id) return true;

  if (type === 'colonie' && cibleId) {
    const colonie = await Colonie.findById(cibleId);
    if (colonie && colonie.gouverneurId === interaction.user.id) return true;
  }

  return false;
}

// Charge la "partie B" d'un échange (colonie ou navire cible) sous une forme
// uniforme : { type, doc, nom, responsableId, responsablePersonnageId, stock }.
//
// Les deux identités du responsable sont portées côte à côte : responsableId
// (userId Discord) sert aux contrôles de permission et aux mentions <@...>,
// responsablePersonnageId désigne la bourse à débiter/créditer. Depuis le
// multi-personnage elles ne se déduisent plus l'une de l'autre (voir
// utils/personnages.js).
async function chargerPartieB(echange) {
  if (echange.colonieId) {
    const colonie = await Colonie.findById(echange.colonieId);
    if (!colonie) return null;
    return {
      type: 'colonie',
      doc: colonie,
      nom: colonie.nom,
      responsableId: colonie.gouverneurId,
      responsablePersonnageId: colonie.gouverneurPersonnageId,
      stock: colonie
    };
  }
  const navireB = await Navire.findById(echange.navireCibleId);
  if (!navireB) return null;
  return {
    type: 'navire',
    doc: navireB,
    nom: navireB.nom,
    responsableId: navireB.capitaineId,
    responsablePersonnageId: navireB.capitainePersonnageId,
    stock: navireB.cargaison
  };
}

// Charge le brouillon + revérifie qu'il peut encore être modifié par cet
// utilisateur — commun à toutes les étapes de construction du panier (select,
// modal, envoyer, vider). Renvoie { erreur } ou { ok: true }.
async function verifierBrouillonEditable(interaction, echange) {
  if (!echange) return { erreur: '❌ Cette proposition a expiré ou a été annulée — recommencez.' };
  if (echange.statut !== 'brouillon') return { erreur: '❌ Cette proposition a déjà été envoyée.' };

  const type = echange.colonieId ? 'colonie' : 'navire';
  const cibleId = echange.colonieId || echange.navireCibleId;
  if (!(await estProposantLegitime(interaction, echange.navireId, type, cibleId))) {
    return { erreur: "❌ Vous n'êtes plus légitime pour construire cette proposition." };
  }
  return { ok: true };
}

// ------------------------------------------------------------------
// POINTS D'ENTRÉE
// ------------------------------------------------------------------

// Bouton "🔄 Échanger" sur /navire : demande d'abord le type de contrepartie.
async function demarrerDepuisNavire(interaction, navireId) {
  const navire = await Navire.findById(navireId);
  if (!navire) {
    return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });
  }
  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut proposer un échange.", flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus d'échange possible.`, flags: 64 });
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`echange_typecible|${navireId}`)
    .setPlaceholder('Échanger avec qui ?')
    .addOptions([
      { label: 'Une colonie', emoji: '🏝️', value: 'colonie' },
      { label: 'Un autre navire', emoji: '⛵', value: 'navire' }
    ]);

  return interaction.reply({
    content: 'Avec qui voulez-vous échanger ?',
    components: [new ActionRowBuilder().addComponents(select)],
    flags: 64
  });
}

async function handleTypeCibleSelect(interaction) {
  const [, navireId] = interaction.customId.split('|');
  const type = interaction.values[0];

  if (!(await estProposantLegitime(interaction, navireId, null, null))) {
    return interaction.update({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut proposer un échange.", components: [] });
  }

  const modal = new ModalBuilder()
    .setCustomId(`echange_nomciblemodal|${navireId}|${type}`)
    .setTitle(type === 'colonie' ? 'Échanger avec une colonie' : 'Échanger avec un navire');

  const nomInput = new TextInputBuilder()
    .setCustomId('nom')
    .setLabel(type === 'colonie' ? 'Nom de la colonie' : 'Nom du navire')
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(nomInput));
  return interaction.showModal(modal);
}

async function handleNomCibleModal(interaction) {
  const [, navireId, type] = interaction.customId.split('|');
  const nomCible = interaction.fields.getTextInputValue('nom').trim();

  if (!(await estProposantLegitime(interaction, navireId, null, null))) {
    return interaction.reply({ content: "❌ Seul le capitaine de ce navire (ou un MJ) peut proposer un échange.", flags: 64 });
  }

  let cibleId;
  let nomAffiche;

  if (type === 'colonie') {
    const colonie = await trouverParNom(Colonie, nomCible);
    if (!colonie) {
      return interaction.reply({ content: `❌ Aucune colonie nommée **${nomCible}**.`, flags: 64 });
    }
    cibleId = colonie._id;
    nomAffiche = colonie.nom;
  } else {
    const navireB = await trouverParNom(Navire, nomCible);
    if (!navireB) {
      return interaction.reply({ content: `❌ Aucun navire nommé **${nomCible}**.`, flags: 64 });
    }
    if (String(navireB._id) === navireId) {
      return interaction.reply({ content: '❌ Un navire ne peut pas échanger avec lui-même.', flags: 64 });
    }
    if (navires.estCoule(navireB)) {
      return interaction.reply({ content: `❌ **${navireB.nom}** a coulé — perdu définitivement, plus d'échange possible.`, flags: 64 });
    }
    cibleId = navireB._id;
    nomAffiche = navireB.nom;
  }

  const echange = await EchangeNaval.create({
    navireId,
    colonieId: type === 'colonie' ? cibleId : null,
    navireCibleId: type === 'navire' ? cibleId : null,
    proposeParId: interaction.user.id,
    panier: [],
    statut: 'brouillon',
    expireAt: nouvelleExpiration()
  });

  const [navireA, partieB] = await Promise.all([Navire.findById(navireId), chargerPartieB(echange)]);
  const { content, components } = await construireVueBrouillon(echange, navireA, partieB);
  return interaction.reply({
    content: `Panier d'échange avec **${nomAffiche}** ouvert — ajoutez un ou plusieurs mouvements, puis envoyez :\n\n${content}`,
    components,
    flags: 64
  });
}

// Bouton "🤝 Commercer" sur /colonie : demande d'abord le nom du navire, puis
// ouvre un panier BIDIRECTIONNEL (la colonie peut donner ET recevoir — donc
// aussi vendre/acheter des Pistoles via la bourse du gouverneur). Ancienne
// version restreinte au don (donSeulement) retirée.
async function demarrerDepuisColonie(interaction, colonieId) {
  const colonie = await Colonie.findById(colonieId);
  if (!colonie) {
    return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
  }
  if (colonie.gouverneurId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut proposer un échange.', flags: 64 });
  }

  const modal = new ModalBuilder()
    .setCustomId(`echange_navirenommodal|${colonieId}`)
    .setTitle('Commercer avec un navire');

  const nomInput = new TextInputBuilder()
    .setCustomId('nom')
    .setLabel('Nom du navire')
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(nomInput));
  return interaction.showModal(modal);
}

async function handleNavireNomModal(interaction) {
  const [, colonieId] = interaction.customId.split('|');
  const nomNavire = interaction.fields.getTextInputValue('nom').trim();

  const colonieProposante = await Colonie.findById(colonieId);
  if (!colonieProposante) {
    return interaction.reply({ content: '❌ Colonie introuvable (supprimée ?).', flags: 64 });
  }
  if (colonieProposante.gouverneurId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le gouverneur de cette colonie (ou un MJ) peut proposer un échange.', flags: 64 });
  }

  const navire = await trouverParNom(Navire, nomNavire);
  if (!navire) {
    return interaction.reply({ content: `❌ Aucun navire nommé **${nomNavire}**.`, flags: 64 });
  }
  if (navires.estCoule(navire)) {
    return interaction.reply({ content: `❌ **${navire.nom}** a coulé — perdu définitivement, plus de commerce possible.`, flags: 64 });
  }

  const echange = await EchangeNaval.create({
    navireId: navire._id,
    colonieId,
    navireCibleId: null,
    proposeParId: interaction.user.id,
    panier: [],
    statut: 'brouillon',
    expireAt: nouvelleExpiration()
  });

  const [navireA, partieB] = await Promise.all([Navire.findById(navire._id), chargerPartieB(echange)]);
  const { content, components } = await construireVueBrouillon(echange, navireA, partieB);
  return interaction.reply({
    content: `Panier de commerce avec **${navire.nom}** ouvert — ajoutez un ou plusieurs mouvements (ressources ou Pistoles), puis envoyez :\n\n${content}`,
    components,
    flags: 64
  });
}

// ------------------------------------------------------------------
// PANIER : construction (brouillon, éphémère, visible du seul proposant)
// ------------------------------------------------------------------

// Options du select "ajouter un mouvement" — un choix = une DIRECTION + une
// RESSOURCE, la quantité étant demandée ensuite via modal (voir
// handleEchangePanierSelect). "recoit" (navireA reçoit de l'autre partie) est
// toujours proposé ; "donne" (navireA donne à l'autre partie) est omis si le
// panier est restreint au don (voir EchangeNaval.donSeulement — plus utilisé
// pour les colonies, conservé pour les vieux brouillons). Les Pistoles (Or)
// s'ajoutent à la fin, disponibilité lue sur la bourse du responsable de chaque
// côté (persoA/persoB) — omises si ce côté n'a pas de bourse (voir chargerBoursesOr).
function construireOptionsEchangePanier(navireA, partieB, panier, donSeulement, persoA, persoB) {
  const dejaReserve = (sens, ressource) => panier
    .filter(m => m.sens === sens && m.ressource === ressource)
    .reduce((s, m) => s + m.quantite, 0);

  const options = [];
  for (const [cle, def] of Object.entries(LABELS_RESSOURCES)) {
    const dispoRecoit = lireRessource(partieB.stock, cle) - dejaReserve('recoit', cle);
    if (dispoRecoit > 0) {
      options.push({
        label: `📥 Recevoir ${def.emoji} ${def.label} — ${dispoRecoit} chez ${partieB.nom}`.slice(0, 100),
        value: `recoit|${cle}`
      });
    }

    if (!donSeulement) {
      const dispoDonne = lireRessource(navireA.cargaison, cle) - dejaReserve('donne', cle);
      if (dispoDonne > 0) {
        options.push({
          label: `📤 Donner ${def.emoji} ${def.label} — ${dispoDonne} à bord de ${navireA.nom}`.slice(0, 100),
          value: `donne|${cle}`
        });
      }
    }
  }

  // Pistoles (Or) : payées/reçues sur la bourse du responsable de chaque côté.
  // "recoit" = navireA reçoit → payées par la bourse de la partie B (persoB).
  // "donne"  = navireA donne   → payées par la bourse du navire A (persoA).
  const dispoRecoitOr = (persoB ? persoB.or : 0) - dejaReserve('recoit', 'or');
  if (persoB && dispoRecoitOr > 0) {
    options.push({ label: `📥 Recevoir ${LABEL_OR.emoji} Pistoles — ${dispoRecoitOr} dispo côté ${partieB.nom}`.slice(0, 100), value: 'recoit|or' });
  }
  if (!donSeulement) {
    const dispoDonneOr = (persoA ? persoA.or : 0) - dejaReserve('donne', 'or');
    if (persoA && dispoDonneOr > 0) {
      options.push({ label: `📤 Donner ${LABEL_OR.emoji} Pistoles — ${dispoDonneOr} dispo côté ${navireA.nom}`.slice(0, 100), value: 'donne|or' });
    }
  }

  return options;
}

function resumePanierEchange(panier) {
  if (panier.length === 0) return '_Aucun mouvement pour le moment — ajoutez-en un ci-dessous._';
  const ligne = (sens, emoji, label) => {
    const items = panier.filter(m => m.sens === sens);
    if (items.length === 0) return null;
    return `${emoji} **${label}** : ` + items.map(m => `${m.quantite} ${libelleRessource(m.ressource).label}`).join(', ');
  };
  return [ligne('donne', '📤', 'Vous donnez'), ligne('recoit', '📥', 'Vous recevez')].filter(Boolean).join('\n');
}

// Message + composants du panier en cours de construction : rappel du panier,
// select pour ajouter un mouvement (si encore quelque chose à échanger), et
// Envoyer/Vider si le panier n'est pas vide. Annuler est toujours proposé.
// ASYNC : charge les bourses d'Or des deux parties pour afficher/proposer les
// mouvements de Pistoles (voir chargerBoursesOr).
async function construireVueBrouillon(echange, navireA, partieB) {
  const contenu = [`🤝 **Commerce avec ${partieB.nom}**`, resumePanierEchange(echange.panier)].join('\n');

  const { persoA, persoB } = await chargerBoursesOr(navireA, partieB);

  const composants = [];
  const options = construireOptionsEchangePanier(navireA, partieB, echange.panier, echange.donSeulement, persoA, persoB);
  if (options.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`echange_panierselect_${echange._id}`)
      .setPlaceholder('Ajouter un mouvement...')
      .addOptions(options.slice(0, 25));
    composants.push(new ActionRowBuilder().addComponents(select));
  }

  const boutons = [];
  if (echange.panier.length > 0) {
    boutons.push(
      new ButtonBuilder().setCustomId(`echange_envoyer_${echange._id}`).setLabel('📨 Envoyer la proposition').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`echange_vider_${echange._id}`).setLabel('🗑️ Vider').setStyle(ButtonStyle.Secondary)
    );
  }
  boutons.push(new ButtonBuilder().setCustomId(`echange_brouillonannuler_${echange._id}`).setLabel('❌ Annuler').setStyle(ButtonStyle.Danger));
  composants.push(new ActionRowBuilder().addComponents(boutons));

  return { content: contenu, components: composants };
}

async function handleEchangePanierSelect(interaction) {
  const echangeId = interaction.customId.replace('echange_panierselect_', '');
  const echange = await EchangeNaval.findById(echangeId);
  const verif = await verifierBrouillonEditable(interaction, echange);
  if (verif.erreur) return interaction.update({ content: verif.erreur, components: [] });

  const [sens, ressource] = interaction.values[0].split('|');

  const modal = new ModalBuilder()
    .setCustomId(`echange_panierqte|${echangeId}|${sens}|${ressource}`)
    .setTitle(`Quantité de ${libelleRessource(ressource).label}`.slice(0, 45));

  const quantiteInput = new TextInputBuilder()
    .setCustomId('quantite')
    .setLabel('Quantité')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(6);

  modal.addComponents(new ActionRowBuilder().addComponents(quantiteInput));
  return interaction.showModal(modal);
}

// Ajoute un mouvement au panier (fusionné avec une entrée existante de même
// sens/ressource) — ne touche PAS encore aux navires/colonie, voir
// handleEnvoyerButton (proposition) puis handleAccepterButton (application).
async function handleEchangePanierQteModalSubmit(interaction) {
  const [, echangeId, sens, ressource] = interaction.customId.split('|');
  const quantite = lireEntier(interaction.fields.getTextInputValue('quantite').trim());
  if (!Number.isInteger(quantite) || quantite <= 0) {
    return interaction.reply({ content: '❌ Quantité invalide (entier positif attendu).', flags: 64 });
  }

  const echange = await EchangeNaval.findById(echangeId);
  const verif = await verifierBrouillonEditable(interaction, echange);
  if (verif.erreur) return interaction.reply({ content: verif.erreur, flags: 64 });

  const [navireA, partieB] = await Promise.all([Navire.findById(echange.navireId), chargerPartieB(echange)]);
  if (!navireA || !partieB) {
    await EchangeNaval.deleteOne({ _id: echange._id });
    return interaction.reply({ content: "❌ Le navire ou la contrepartie n'existe plus.", flags: 64 });
  }

  const dejaReserve = echange.panier
    .filter(m => m.sens === sens && m.ressource === ressource)
    .reduce((s, m) => s + m.quantite, 0);

  // Pistoles : la "source" est la BOURSE du côté payeur (Personnage), pas un
  // stock d'entité. 'donne' → bourse du navire A ; 'recoit' → bourse de la
  // partie B. Les DEUX bourses doivent exister pour qu'un transfert soit
  // possible (on ne verse pas d'or à quelqu'un sans personnage).
  let disponible;
  let nomSource;
  if (estOr(ressource)) {
    const { persoA, persoB } = await chargerBoursesOr(navireA, partieB);
    if (!persoA || !persoB) {
      return interaction.reply({
        content: '❌ Un échange de Pistoles exige une bourse des deux côtés (capitaine et gouverneur avec un personnage) — impossible ici (poste vacant ou navire PNJ).',
        flags: 64
      });
    }
    const payeur = sens === 'donne' ? persoA : persoB;
    nomSource = sens === 'donne' ? navireA.nom : partieB.nom;
    disponible = payeur.or - dejaReserve;
  } else {
    const source = sens === 'donne' ? navireA.cargaison : partieB.stock;
    nomSource = sens === 'donne' ? navireA.nom : partieB.nom;
    disponible = lireRessource(source, ressource) - dejaReserve;
  }

  if (quantite > disponible) {
    return interaction.reply({
      content: `❌ ${nomSource} n'a que ${disponible} ${libelleRessource(ressource).label} disponible(s) au-delà de ce déjà mis en attente (vous en demandez ${quantite}).`,
      flags: 64
    });
  }

  const existant = echange.panier.find(m => m.sens === sens && m.ressource === ressource);
  if (existant) existant.quantite += quantite;
  else echange.panier.push({ sens, ressource, quantite });

  // On repousse l'expiration à chaque mouvement ajouté : le proposant qui
  // construit encore son panier ne doit pas se le faire purger sous le nez.
  echange.expireAt = nouvelleExpiration();
  await echange.save();

  const { content, components } = await construireVueBrouillon(echange, navireA, partieB);
  return interaction.reply({ content: `✅ Ajouté au panier.\n\n${content}`, components, flags: 64 });
}

async function handleViderButton(interaction) {
  const echangeId = interaction.customId.replace('echange_vider_', '');
  const echange = await EchangeNaval.findById(echangeId);
  const verif = await verifierBrouillonEditable(interaction, echange);
  if (verif.erreur) return interaction.update({ content: verif.erreur, components: [] });

  echange.panier = [];
  await echange.save();

  const [navireA, partieB] = await Promise.all([Navire.findById(echange.navireId), chargerPartieB(echange)]);
  const { content, components } = await construireVueBrouillon(echange, navireA, partieB);
  return interaction.update({ content: `🗑️ Panier vidé.\n\n${content}`, components });
}

async function handleBrouillonAnnulerButton(interaction) {
  const echangeId = interaction.customId.replace('echange_brouillonannuler_', '');
  const echange = await EchangeNaval.findById(echangeId);
  if (echange) {
    // Pas de revérification stricte de légitimité ici : annuler un brouillon
    // (même celui d'un autre) ne cause aucun dégât, contrairement à le
    // modifier — un ancien capitaine qui referme un brouillon obsolète rend
    // simplement service à tout le monde.
    await EchangeNaval.deleteOne({ _id: echange._id });
  }
  return interaction.update({ content: '❌ Proposition annulée.', components: [] });
}

// ------------------------------------------------------------------
// ENVOYER : panier verrouillé, message public Accepter/Refuser
// ------------------------------------------------------------------

async function handleEnvoyerButton(interaction) {
  const echangeId = interaction.customId.replace('echange_envoyer_', '');
  const echange = await EchangeNaval.findById(echangeId);
  const verif = await verifierBrouillonEditable(interaction, echange);
  if (verif.erreur) return interaction.update({ content: verif.erreur, components: [] });

  if (echange.panier.length === 0) {
    return interaction.reply({ content: "❌ Le panier est vide — ajoutez au moins un mouvement avant d'envoyer.", flags: 64 });
  }

  const [navireA, partieB] = await Promise.all([Navire.findById(echange.navireId), chargerPartieB(echange)]);
  if (!navireA || !partieB) {
    await EchangeNaval.deleteOne({ _id: echange._id });
    return interaction.update({ content: "❌ Le navire ou la contrepartie n'existe plus.", components: [] });
  }

  echange.statut = 'attente';
  echange.envoyeAt = new Date();
  echange.expireAt = nouvelleExpiration();
  await echange.save();

  const proposeParNavireA = echange.proposeParId === navireA.capitaineId;
  // responsableCible peut être null (colonie au poste de gouverneur vacant —
  // voir colonie.js#handleGouverneurMJVacantButton) : sans ce garde-fou,
  // <@null> s'affichait et personne n'était notifié qu'une validation MJ est attendue.
  const mentionAutrePartie = proposeParNavireA
    ? (partieB.responsableId ? `<@${partieB.responsableId}>` : '🏛️ (poste de gouverneur vacant — un MJ doit valider cet échange)')
    : `<@${navireA.capitaineId}>`;

  const message = `🔄 **${navireA.nom}** propose l'échange suivant avec **${partieB.nom}** :\n`
    + `${resumePanierEchange(echange.panier)}\n\n${mentionAutrePartie}, acceptez-vous ?`;

  const accepter = new ButtonBuilder().setCustomId(`echange_accepter_${echange._id}`).setLabel('✅ Accepter').setStyle(ButtonStyle.Success);
  const refuser = new ButtonBuilder().setCustomId(`echange_refuser_${echange._id}`).setLabel('❌ Refuser').setStyle(ButtonStyle.Danger);

  await interaction.update({ content: '📨 Proposition envoyée — en attente de réponse.', components: [] });
  return interaction.channel.send({ content: message, components: [new ActionRowBuilder().addComponents(accepter, refuser)] });
}

// ------------------------------------------------------------------
// IMPACT NET DU PANIER — fonctions PURES (aucun accès base, aucune
// interaction Discord), extraites pour être testables isolément : ce sont
// elles qui décident si un échange charge trop une cale, donc celles qu'on ne
// veut surtout pas casser en silence.
// ------------------------------------------------------------------

// Impact net (en tonnes) du panier entier sur la cale de navireA — positif =
// se charge davantage, négatif = s'allège. 1 unité de ressource = 1 tonne,
// comme la cargaison (voir utils/navires.js#calculerCargaisonTotale). Toujours
// l'exact opposé de l'impact sur une contrepartie NAVIRE (transfert pur, rien
// n'est créé ni détruit) — mais PAS sur une contrepartie colonie, dont le
// plafond est par ressource et non un total commun (voir
// calculerImpactNetParRessourceColonie ci-dessous). Les Pistoles (Or) sont
// EXCLUES : elles ne pèsent rien et ne vivent pas en cale (voir estOr).
function calculerImpactNetTonnageNavireA(panier) {
  return panier
    .filter(m => !estOr(m.ressource))
    .reduce((s, m) => s + (m.sens === 'recoit' ? m.quantite : -m.quantite), 0);
}

// Impact net PAR RESSOURCE sur le stock d'une colonie (positif = son stock
// augmente) — la colonie n'a pas de "cale" unifiée : l'Entrepôt plafonne
// chaque ressource séparément (voir utils/colonies.js#getCapaciteStockage),
// donc deux ressources différentes du même panier ne peuvent pas se compenser
// entre elles comme le ferait du tonnage de cale. Les Pistoles (Or) sont
// EXCLUES : pas de plafond d'Entrepôt sur la bourse du gouverneur (voir estOr).
function calculerImpactNetParRessourceColonie(panier) {
  const net = new Map();
  for (const m of panier) {
    if (estOr(m.ressource)) continue;
    const delta = m.sens === 'donne' ? m.quantite : -m.quantite; // du point de vue de la colonie
    net.set(m.ressource, (net.get(m.ressource) || 0) + delta);
  }
  return net;
}

// ------------------------------------------------------------------
// ACCEPTER / REFUSER
// ------------------------------------------------------------------

// ✅ Valide TOUT le panier en une seule fois : stock source de chaque
// mouvement, puis impact NET sur la cale de navireA et sur la contrepartie
// (cale unifiée si c'est un navire, capacité PAR RESSOURCE si c'est une colonie
// — l'Entrepôt plafonne chaque ressource séparément, pas un total commun, voir
// utils/colonies.js#getCapaciteStockage). Jamais mouvement par mouvement — un
// don et une demande qui se compensent globalement passent toujours, quel que
// soit l'ordre dans lequel ils ont été ajoutés au panier. Tout-ou-rien : si un
// seul mouvement ou un seul plafond échoue, RIEN n'est appliqué.
async function handleAccepterButton(interaction) {
  const echangeId = interaction.customId.replace('echange_accepter_', '');
  const echange = await EchangeNaval.findById(echangeId);
  if (!echange) {
    return interaction.reply({ content: '❌ Proposition introuvable.', flags: 64 });
  }
  if (echange.statut !== 'attente') {
    return interaction.reply({ content: '❌ Cette proposition a déjà été traitée.', flags: 64 });
  }
  const reference = echange.envoyeAt || echange.creeAt;
  if (Date.now() - reference.getTime() > DUREE_EXPIRATION_ATTENTE_MS) {
    await EchangeNaval.deleteOne({ _id: echange._id });
    return interaction.update({ content: '❌ Cette proposition a expiré.', components: [] });
  }

  const navireA = await Navire.findById(echange.navireId);
  const partieB = navireA ? await chargerPartieB(echange) : null;
  if (!navireA || !partieB) {
    await EchangeNaval.deleteOne({ _id: echange._id });
    return interaction.update({ content: "❌ Le navire ou la contrepartie n'existe plus.", components: [] });
  }

  // L'état a pu changer depuis la proposition (navire coulé en pleine bataille
  // pendant l'attente de réponse) — revérifié ici pour la même raison que le
  // stock source plus bas.
  if (navires.estCoule(navireA) || (partieB.type === 'navire' && navires.estCoule(partieB.doc))) {
    const nomCoule = navires.estCoule(navireA) ? navireA.nom : partieB.nom;
    await EchangeNaval.deleteOne({ _id: echange._id });
    return interaction.update({ content: `❌ Échange annulé : **${nomCoule}** a coulé entre-temps.`, components: [] });
  }

  // Seule "l'autre partie" (celle qui n'a pas proposé) peut accepter.
  const autrePartieAttendue = echange.proposeParId === navireA.capitaineId ? partieB.responsableId : navireA.capitaineId;
  if (interaction.user.id !== autrePartieAttendue && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seule l'autre partie de l'échange (ou un MJ) peut accepter.", flags: 64 });
  }

  // Réclamation ATOMIQUE de l'échange avant toute modification : la vérification
  // "statut === 'attente'" plus haut ne suffit pas, deux clics traités en même
  // temps pouvaient tous deux la passer et appliquer le panier deux fois
  // (Pistoles versées en double). findOneAndDelete conditionnel : un seul des
  // deux clics obtient le document, l'autre reçoit null. Toutes les branches
  // qui suivent supprimaient de toute façon l'échange (annulé ou effectué).
  const reclame = await EchangeNaval.findOneAndDelete({ _id: echange._id, statut: 'attente' });
  if (!reclame) {
    return interaction.reply({ content: '❌ Cette proposition a déjà été traitée.', flags: 64 });
  }

  // Pistoles : on charge les bourses des deux côtés et on refuse d'emblée si
  // l'une manque (poste vacant / PNJ) ou si les deux côtés sont le MÊME JOUEUR.
  //
  // À l'origine ce refus était technique : les deux côtés étaient forcément le
  // même personnage, donc deux docs Mongoose concurrents dont la sauvegarde de
  // l'un écrasait l'autre. Depuis le multi-personnage, un joueur peut être des
  // deux côtés avec DEUX personnages distincts — le risque technique disparaît,
  // mais le refus est maintenu volontairement : transvaser des Pistoles d'un de
  // ses personnages à l'autre reviendrait à contourner leur séparation
  // économique. La comparaison reste donc au niveau du compte.
  const aOr = echange.panier.some(m => estOr(m.ressource));
  const { persoA, persoB } = aOr ? await chargerBoursesOr(navireA, partieB) : { persoA: null, persoB: null };
  if (aOr) {
    if (!persoA || !persoB) {
      await EchangeNaval.deleteOne({ _id: echange._id });
      return interaction.update({ content: '❌ Échange annulé : les Pistoles exigent une bourse des deux côtés (poste vacant ou navire PNJ).', components: [] });
    }
    if (navireA.capitaineId === partieB.responsableId) {
      await EchangeNaval.deleteOne({ _id: echange._id });
      return interaction.update({
        content: '❌ Échange annulé : les deux côtés appartiennent au même joueur — les Pistoles ne peuvent pas circuler entre vos propres personnages.',
        components: []
      });
    }
  }

  // 1. Stock SOURCE de chaque mouvement — a pu bouger depuis la proposition.
  // Pour les Pistoles, la "source" est la bourse du côté payeur.
  for (const m of echange.panier) {
    if (estOr(m.ressource)) {
      const payeur = m.sens === 'donne' ? persoA : persoB;
      const nomSource = m.sens === 'donne' ? navireA.nom : partieB.nom;
      if (payeur.or < m.quantite) {
        await EchangeNaval.deleteOne({ _id: echange._id });
        return interaction.update({
          content: `❌ Échange annulé : Pistoles insuffisantes (${nomSource} n'a que ${payeur.or}, ${m.quantite} attendu(s)).`,
          components: []
        });
      }
      continue;
    }
    const source = m.sens === 'donne' ? navireA.cargaison : partieB.stock;
    const nomSource = m.sens === 'donne' ? navireA.nom : partieB.nom;
    const stockSource = lireRessource(source, m.ressource);
    if (stockSource < m.quantite) {
      await EchangeNaval.deleteOne({ _id: echange._id });
      return interaction.update({
        content: `❌ Échange annulé : stock insuffisant (${nomSource} n'a que ${stockSource} ${libelleRessource(m.ressource).label}, ${m.quantite} attendu(s)).`,
        components: []
      });
    }
  }

  // 2. Impact NET sur la cale de navireA — TOUS les mouvements confondus.
  const netNavireA = calculerImpactNetTonnageNavireA(echange.panier);
  const pourcentSurcharge = Math.round(gameData.SURCHARGE_MAX_CALE * 100);

  if (netNavireA > 0) {
    const budget = navires.calculerBudgetCaleRestant(navireA);
    if (netNavireA > budget) {
      await EchangeNaval.deleteOne({ _id: echange._id });
      return interaction.update({
        content: `❌ Échange annulé : la cale de **${navireA.nom}** ne peut pas absorber ça — ${Math.floor(budget)}t de plus au maximum (surcharge de ${pourcentSurcharge}% déjà atteinte).`,
        components: []
      });
    }
  }

  // 3. Contrepartie.
  if (partieB.type === 'navire') {
    const netPartieB = -netNavireA;
    if (netPartieB > 0) {
      const budget = navires.calculerBudgetCaleRestant(partieB.doc);
      if (netPartieB > budget) {
        await EchangeNaval.deleteOne({ _id: echange._id });
        return interaction.update({
          content: `❌ Échange annulé : la cale de **${partieB.nom}** ne peut pas absorber ça — ${Math.floor(budget)}t de plus au maximum (surcharge de ${pourcentSurcharge}% déjà atteinte).`,
          components: []
        });
      }
    }
  } else {
    const capacite = getCapaciteStockage(partieB.doc);
    const netParRessource = calculerImpactNetParRessourceColonie(echange.panier);
    for (const [ressource, delta] of netParRessource) {
      if (delta <= 0) continue;
      const stockActuel = lireRessource(partieB.stock, ressource);
      if (stockActuel + delta > capacite) {
        await EchangeNaval.deleteOne({ _id: echange._id });
        return interaction.update({
          content: `❌ Échange annulé : **${partieB.nom}** ne peut stocker que ${capacite} ${LABELS_RESSOURCES[ressource].label} (capacité de l'Entrepôt).`,
          components: []
        });
      }
    }
  }

  // 4. Tout est validé : on applique le panier entier, d'un coup. Les Pistoles
  // (Or) se déplacent entre les deux BOURSES (Personnage), pas entre les stocks
  // d'entité : 'donne' = la bourse du navire A paie celle de la partie B,
  // 'recoit' = l'inverse.
  // Les mouvements d'Or sont d'abord CUMULÉS en un delta net par bourse, puis
  // appliqués en une seule écriture atomique chacun (voir
  // utils/personnages.js#appliquerDeltaOr). Un panier peut contenir plusieurs
  // lignes d'Or dans les deux sens : ne garder que le solde évite d'exposer un
  // état intermédiaire incohérent, et $inc protège du mouvement concurrent.
  let deltaA = 0;
  for (const m of echange.panier) {
    if (estOr(m.ressource)) {
      deltaA += m.sens === 'donne' ? -m.quantite : m.quantite;
      continue;
    }
    const [source, destination] = m.sens === 'donne' ? [navireA.cargaison, partieB.stock] : [partieB.stock, navireA.cargaison];
    ecrireRessource(source, m.ressource, lireRessource(source, m.ressource) - m.quantite);
    ecrireRessource(destination, m.ressource, lireRessource(destination, m.ressource) + m.quantite);
  }

  if (aOr && deltaA !== 0) {
    // Le débiteur est vérifié par Mongo au moment du retrait ; l'échange est
    // annulé net s'il n'a plus les fonds (aucune des deux bourses n'a bougé).
    const [debiteur, crediteur] = deltaA < 0 ? [persoA, persoB] : [persoB, persoA];
    const somme = Math.abs(deltaA);
    if (!await debiterOr(debiteur, somme)) {
      await EchangeNaval.deleteOne({ _id: echange._id });
      return interaction.update({
        content: `❌ Échange annulé : **${debiteur.nomPersonnage}** n'a plus les ${somme} Pistoles nécessaires.`,
        components: []
      });
    }
    await crediterOr(crediteur, somme);
  }

  await navireA.save();
  await partieB.doc.save();

  let contenu = `✅ Échange effectué entre **${navireA.nom}** et **${partieB.nom}** :\n${resumePanierEchange(echange.panier)}`;

  await EchangeNaval.deleteOne({ _id: echange._id });

  const caleADepassee = navires.calculerCargaisonTotale(navireA) > navires.calculerCaleDisponible(navireA);
  if (caleADepassee) {
    contenu += `\n⚠️ Cale de **${navireA.nom}** en surcharge (dans la marge tolérée de ${pourcentSurcharge}%).`;
  }
  if (partieB.type === 'navire') {
    const caleBDepassee = navires.calculerCargaisonTotale(partieB.doc) > navires.calculerCaleDisponible(partieB.doc);
    if (caleBDepassee) {
      contenu += `\n⚠️ Cale de **${partieB.nom}** en surcharge (dans la marge tolérée de ${pourcentSurcharge}%).`;
    }
  }

  return interaction.update({ content: contenu, components: [] });
}

async function handleRefuserButton(interaction) {
  const echangeId = interaction.customId.replace('echange_refuser_', '');
  const echange = await EchangeNaval.findById(echangeId);
  if (!echange) {
    return interaction.reply({ content: '❌ Proposition introuvable.', flags: 64 });
  }
  if (echange.statut !== 'attente') {
    return interaction.reply({ content: '❌ Cette proposition a déjà été traitée.', flags: 64 });
  }

  const navireA = await Navire.findById(echange.navireId);
  const partieB = navireA ? await chargerPartieB(echange) : null;

  const autrePartieAttendue = navireA && partieB
    ? (echange.proposeParId === navireA.capitaineId ? partieB.responsableId : navireA.capitaineId)
    : null;

  if (autrePartieAttendue && interaction.user.id !== autrePartieAttendue && !estMJ(interaction)) {
    return interaction.reply({ content: "❌ Seule l'autre partie de l'échange (ou un MJ) peut refuser.", flags: 64 });
  }

  await EchangeNaval.deleteOne({ _id: echange._id });

  return interaction.update({ content: '❌ Échange refusé.', components: [] });
}

module.exports = {
  demarrerDepuisNavire,
  demarrerDepuisColonie,
  handleTypeCibleSelect,
  handleNomCibleModal,
  handleNavireNomModal,
  handleEchangePanierSelect,
  handleEchangePanierQteModalSubmit,
  handleViderButton,
  handleBrouillonAnnulerButton,
  handleEnvoyerButton,
  handleAccepterButton,
  handleRefuserButton,
  // Exportées pour être testables isolément (fonctions pures, voir leur commentaire).
  calculerImpactNetTonnageNavireA,
  calculerImpactNetParRessourceColonie,
  estOr
};
