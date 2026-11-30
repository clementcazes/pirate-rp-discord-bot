// commands/butin.js
// Distribution du butin entre l'équipage d'un navire, au prorata des parts
// (voir config/grades.js — GRADES_PIRATE, seule hiérarchie à définir "parts" ;
// une faction sans hiérarchie de parts compte pour 0). Se déclenche depuis le
// bouton 🏴‍☠️ Distribuer le butin de /navire (capitaine ou MJ uniquement).
//
// L'équipage PNJ générique (Navire.equipageActuel) compte pour 1 part par
// tête, mais n'a personne à créditer nommément : sa part quitte le portefeuille
// du capitaine sans être attribuée (payée à l'équipage anonyme, perdue pour le
// suivi). Le capitaine avance donc le montant total du butin puis reçoit sa
// propre part en retour — les arrondis de tous les autres membres nommés lui
// reviennent aussi (pas de fraction de Pistole distribuée).
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const Navire = require('../models/Navire');
const Personnage = require('../models/Personnage');
const grades = require('../config/grades');

const { estMJ } = require('../utils/permissions');
const { getPersonnageProprietaire, appliquerDeltaOr, crediterOr } = require('../utils/personnages');
const { lireEntier } = require('../utils/saisie');

function partsDe(personnage) {
  const gradeInfo = grades.getGradeInfo(personnage.affiliation, personnage.grade.palier);
  return gradeInfo && gradeInfo.parts !== undefined ? gradeInfo.parts : 0;
}

function libelleRole(personnage, estCapitaine) {
  const gradeInfo = grades.getGradeInfo(personnage.affiliation, personnage.grade.palier);
  const grade = gradeInfo ? gradeInfo.label : `Sans grade (${personnage.affiliation})`;
  if (!estCapitaine) return grade;
  // Un capitaine de navire est normalement promu au grade "Capitaine" (voir
  // grades.appliquerPromotionCapitaine), mais peut légitimement être plus haut
  // gradé (ex. un Commodore marine qui commande aussi son propre navire) — la
  // promotion ne rétrograde jamais, d'où la distinction ici.
  return grade === 'Capitaine' ? 'Capitaine (commande ce navire)' : `Commande ce navire — ${grade}`;
}

async function handleDistribuerButton(interaction) {
  const navireId = interaction.customId.replace('butin_distribuer_', '');
  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le capitaine de ce navire (ou un MJ) peut distribuer le butin.', flags: 64 });
  }
  if (navire.estPNJ) {
    return interaction.reply({ content: "❌ Pas de butin à distribuer sur un navire PNJ — créditez le vainqueur via /or.", flags: 64 });
  }

  const modal = new ModalBuilder()
    .setCustomId(`butin_distribuermodal_${navireId}`)
    .setTitle('Distribuer le butin');

  const montantInput = new TextInputBuilder()
    .setCustomId('montant')
    .setLabel('Montant total du butin (Pistoles)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(montantInput));
  return interaction.showModal(modal);
}

async function handleDistribuerModalSubmit(interaction) {
  const navireId = interaction.customId.replace('butin_distribuermodal_', '');
  const montant = lireEntier(interaction.fields.getTextInputValue('montant').trim());

  if (Number.isNaN(montant) || montant <= 0) {
    return interaction.reply({ content: '❌ Le montant doit être un entier positif.', flags: 64 });
  }

  const navire = await Navire.findById(navireId);
  if (!navire) return interaction.reply({ content: '❌ Navire introuvable (supprimé ?).', flags: 64 });

  if (navire.capitaineId !== interaction.user.id && !estMJ(interaction)) {
    return interaction.reply({ content: '❌ Seul le capitaine de ce navire (ou un MJ) peut distribuer le butin.', flags: 64 });
  }

  const capitaine = await getPersonnageProprietaire(navire);
  if (!capitaine) {
    return interaction.reply({ content: "❌ Le capitaine de ce navire n'a plus de personnage validé.", flags: 64 });
  }
  if (grades.appliquerPromotionCapitaine(capitaine)) {
    await capitaine.save();
  }
  if (capitaine.or < montant) {
    return interaction.reply({ content: `❌ Solde insuffisant : le capitaine a ${capitaine.or} Pistoles, il en faut ${montant}.`, flags: 64 });
  }

  // Le capitaine est EXCLU du rôle d'équipage de son propre navire.
  //
  // Il ne devrait jamais y figurer (on ne peut pas rejoindre l'équipage d'un
  // navire qu'on commande), mais il pouvait s'y retrouver par un chemin détourné :
  // un membre d'équipage qui reçoit ensuite le commandement de CE navire gardait
  // son Personnage.navireId. Il était alors chargé DEUX FOIS — une fois comme
  // `capitaine`, une fois dans `membres` — sur deux documents Mongoose distincts.
  // Chacun partait d'une lecture de `or` antérieure aux mutations de l'autre, et
  // la sauvegarde du « membre » (faite en dernier) écrasait purement et
  // simplement celle du « capitaine » : sa part de butin disparaissait. C'est
  // exactement ce que voyait un capitaine cumulant plusieurs navires.
  //
  // On répare aussi la donnée au passage, pour que le cas ne se reproduise plus
  // sur ce navire (le lien capitaine↔navire est porté par Navire.capitaineId,
  // pas par Personnage.navireId — voir models/Personnage.js#navireId).
  // Comparaison par _id de PERSONNAGE et non par userId : depuis le
  // multi-personnage, l'autre personnage du même joueur peut légitimement servir
  // dans l'équipage et a droit à sa part. Exclure par userId le priverait de
  // butin sans raison. Le doublon que ce filtre évite reste bien couvert : c'est
  // le même document Mongoose qui serait chargé deux fois.
  const membres = (await Personnage.find({ navireId: navire._id }))
    .filter(m => !m._id.equals(capitaine._id));

  if (capitaine.navireId && capitaine.navireId.equals(navire._id)) {
    capitaine.navireId = null;
  }

  const partsCapitaine = partsDe(capitaine);
  const partsMembres = membres.map(partsDe);
  const totalPartsNommees = partsCapitaine + partsMembres.reduce((s, p) => s + p, 0);
  const totalPartsPNJ = navire.equipageActuel;
  const totalParts = totalPartsNommees + totalPartsPNJ;

  if (totalParts <= 0) {
    return interaction.reply({ content: "❌ Personne n'a de parts pour recevoir du butin (équipage PNJ vide et aucun membre nommé avec des parts).", flags: 64 });
  }

  const valeurPart = montant / totalParts;

  const lignes = [];
  let sommeDistribueeAutres = 0;

  // Arrondi à l'entier inférieur (jamais Math.round) sur CHAQUE part nommée/PNJ :
  // avec un gros équipage nommé, arrondir chacun au plus proche peut faire
  // dépasser le montant total distribué, rendant sommeCapitaine (le reliquat)
  // négatif. En arrondissant systématiquement vers le bas, la somme des parts
  // versées reste toujours ≤ montant, donc le reliquat du capitaine ne peut
  // jamais descendre sous 0.
  const versements = [];
  for (let i = 0; i < membres.length; i++) {
    const part = partsMembres[i];
    const somme = Math.floor(valeurPart * part);
    versements.push({ membre: membres[i], somme });
    sommeDistribueeAutres += somme;
    lignes.push({ nom: membres[i].nomPersonnage, role: libelleRole(membres[i], false), parts: part, somme });
  }

  const montantPNJ = Math.floor(valeurPart * totalPartsPNJ);
  const sommeCapitaine = montant - sommeDistribueeAutres - montantPNJ;

  // Le capitaine sort `montant` de sa bourse et y remet aussitôt sa propre part :
  // un SEUL delta atomique (voir utils/personnages.js#appliquerDeltaOr), gardé
  // par « il a bien le butin complet en main » — la même règle que le contrôle de
  // solde plus haut, mais évaluée par Mongo au moment du retrait, donc insensible
  // à une dépense concurrente entre-temps.
  const debitNet = montant - sommeCapitaine;
  const capitaineMisAJour = await appliquerDeltaOr(capitaine, -debitNet, { or: { $gte: montant } });
  if (!capitaineMisAJour) {
    return interaction.reply({
      content: `❌ Solde insuffisant : le capitaine a ${capitaine.or} Pistoles, il en faut ${montant}.`,
      flags: 64
    });
  }

  // Crédits atomiques eux aussi : un membre peut très bien encaisser une vente au
  // marché au même instant. `or` n'est plus marqué modifié après coup, donc aucun
  // save() supplémentaire n'est nécessaire ici (rien d'autre n'a changé sur eux).
  for (const { membre, somme } of versements) {
    if (somme > 0) await crediterOr(membre, somme);
  }

  // capitaine.navireId a pu être remis à null plus haut (nettoyage du cumul
  // capitaine/équipage) — c'est ce que cette sauvegarde écrit, pas l'or.
  await capitaine.save();

  lignes.unshift({ nom: capitaine.nomPersonnage, role: libelleRole(capitaine, true), parts: partsCapitaine, somme: sommeCapitaine });

  const embed = new EmbedBuilder()
    .setTitle(`🏴‍☠️ Distribution du butin — ${navire.nom}`)
    .setColor(0xC9A24B)
    .setDescription(`**${montant} Pistoles** réparties en **${totalParts} part(s)** (≈${valeurPart.toFixed(2)} Pistole/part).`)
    .addFields(
      {
        name: '👥 Équipage PNJ',
        value: `${navire.equipageActuel} marin(s) — ${totalPartsPNJ} part(s) — **${montantPNJ} Pistoles** (payées à l'équipage, non individualisées)`
      },
      {
        name: 'Équipage nommé',
        value: lignes.map(l => `**${l.nom}** — ${l.role} — ${l.parts} part(s) — **${l.somme} Pistoles**`).join('\n')
      }
    );

  return interaction.reply({ embeds: [embed] });
}

module.exports = {
  handleDistribuerButton,
  handleDistribuerModalSubmit
};
