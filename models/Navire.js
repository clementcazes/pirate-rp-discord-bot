// models/Navire.js
const mongoose = require('mongoose');

const navireSchema = new mongoose.Schema({
  nom: { type: String, required: true, unique: true },
  // Identité de COMPTE : qui a le droit de piloter ce navire (permissions,
  // boutons, ordres en bataille). Reste la clé de tous les contrôles d'accès.
  capitaineId: { type: String, required: true }, // userId Discord du capitaine/propriétaire

  // Identité de JEU : LEQUEL des personnages de ce joueur commande réellement ce
  // navire — donc qui gagne les promotions de grade, encaisse le butin et paie
  // les réparations. Depuis le multi-personnage (utils/personnages.js), capitaineId
  // ne suffit plus à répondre : un joueur peut avoir un corsaire ET un officier de
  // marine, chacun avec ses navires, et créditer le mauvais personnage viderait la
  // bourse de l'autre. null sur les navires d'avant la migration (repli par
  // ancienneté, voir utils/personnages.js#resoudrePersonnage) et sur les PNJ/Forts,
  // qui n'appartiennent à aucun personnage.
  capitainePersonnageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Personnage', default: null },

  // Navire PNJ créé et piloté par un MJ (voir /navire mj pnj, commands/bataillenavale.js,
  // commands/equipage.js, commands/butin.js) : capitaineId reste l'ID Discord du MJ
  // créateur — lui seul le pilote en bataille — mais ce n'est pas son personnage
  // qui en profite (pas de promotion de grade, pas d'équipage nommé, pas de butin).
  estPNJ: { type: Boolean, default: false },

  // Avatar de combat ÉPHÉMÈRE du Fort d'une colonie, créé quand un gouverneur
  // fonde un camp défenseur en bataille navale (voir
  // commands/bataillenavale.js#handleDefendreColonieModalSubmit) — PAS un
  // navire au sens normal : jamais listé/géré via /navire, jamais vendu,
  // toujours supprimé à sa chute ou à la fin de la bataille (ses stats sont
  // recalculées à neuf à chaque défense, comme gameData.PV_FORT_PAR_NIVEAU
  // l'était déjà pour l'ancien /colonie « Affronter le Fort »). capitaineId
  // est le gouverneur : c'est LUI qui choisit la cible du Fort chaque round,
  // exactement comme pour n'importe lequel de ses navires.
  estFort: { type: Boolean, default: false },
  colonieDefendueId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', default: null },

  // Garnison RÉELLE du Fort au niveau de la colonie défendue au moment de sa
  // création (gameData.BATIMENTS.fort.garnison[niveau-1] — 100 à 2000 hommes
  // selon le niveau), fixée une fois pour toutes comme référence pour calculer
  // les PERTES de garnison (voir utils/navires.js#calculerPertesEquipage).
  // DISTINCTE de gameData.ARCHETYPES_NAVIRES.fort.equipageMax (9999), une
  // sentinelle fictive qui ne sert qu'à garantir qu'aucun malus de servants ne
  // s'applique jamais à sa propre batterie (voir
  // utils/navires.js#calculerPuissanceFeuEffective) — utiliser CETTE sentinelle
  // pour calculer des pertes faisait perdre toute sa garnison à un Fort dès un
  // coup de canon un peu sérieux, sans rapport avec les dégâts réellement subis.
  // null pour un navire normal (non-Fort).
  garnisonMax: { type: Number, default: null },

  archetype: { type: String, required: true, enum: ['sloop', 'brick', 'corvette', 'fregate', 'galion', 'fort'] },
  coque: { type: String, enum: ['pin', 'chene', 'acajou', 'double'], default: 'chene' },
  greement: { type: String, enum: ['latin', 'carre', 'mixte'], default: 'carre' },
  eperon: { type: String, enum: ['aucun', 'court', 'long', 'guerre'], default: 'aucun' },

  // Canons MONTÉS, en batterie : les seuls qui tirent (voir
  // utils/navires.js#calculerPuissanceFeuEffective). Bornés par
  // gameData.ARCHETYPES_NAVIRES[...].canonsMax.
  canons: {
    quatre: { type: Number, default: 0, min: 0 },
    douze: { type: Number, default: 0, min: 0 },
    vingtQuatre: { type: Number, default: 0, min: 0 }
  },

  // Canons DÉMONTÉS, arrimés en cale : du fret, pas de l'artillerie. Ils ne
  // tirent pas et ne comptent pas dans le plafond canonsMax de l'archétype, mais
  // ils pèsent et occupent la cale exactement comme s'ils étaient montés (voir
  // utils/navires.js#calculerCaleOccupee / #calculerTonnageChargeReelle).
  //
  // Raison d'être : un pillage d'abordage pouvait faire embarquer plus de canons
  // que la coque n'en supporte, et les montait quand même — un Sloop repartait
  // avec la batterie d'un Galion. Le surplus atterrit désormais ici (voir
  // utils/navires.js#repartirCanonsRecus). Le capitaine peut les mettre en
  // batterie plus tard, gratuitement, via 💣 Canons (commands/navire.js) — dans
  // la limite de canonsMax.
  canonsEnCale: {
    quatre: { type: Number, default: 0, min: 0 },
    douze: { type: Number, default: 0, min: 0 },
    vingtQuatre: { type: Number, default: 0, min: 0 }
  },

  equipageActuel: { type: Number, default: 0, min: 0 },

  // Cargaison typée (même forme que les ressources de Colonie) pour permettre les
  // transferts navire <-> colonie. Le poids total (1t/unité, voir
  // utils/navires.js#calculerCargaisonTotale) entre dans le calcul de tonnage et
  // de cale, comme le bois/pierre/ressources secondaires d'une colonie.
  cargaison: {
    bois: { type: Number, default: 0, min: 0 },
    pierre: { type: Number, default: 0, min: 0 },
    ressources: { type: Map, of: Number, default: () => new Map() }
  },

  pvCoqueMax: { type: Number, required: true },
  pvCoqueActuel: { type: Number, required: true },
  pvMatsMax: { type: Number, required: true },
  pvMatsActuel: { type: Number, required: true },

  // Construction en cours au chantier naval (durée selon gameData.ACQUISITION_NAVIRES).
  // Ajout par rapport au schéma minimal : nécessaire pour représenter la durée de
  // construction, sur le même principe que enConstruction/tourFinConstruction des
  // bâtiments de colonie (models/Colonie.js).
  enConstruction: { type: Boolean, default: false },
  tourFinConstruction: { type: Number, default: null },

  statutReparation: { type: String, enum: [null, 'en_cours'], default: null },
  // Réparation à vos frais (pas de colonie, payée en Or personnel) : restauration
  // intégrale à échéance fixe (voir gameData.REPARATIONS_NAVIRE).
  tourFinReparation: { type: Number, default: null },
  // Réparation au chantier d'une colonie : progressive, PV/tour selon le niveau du
  // Chantier naval (voir gameData.BATIMENTS.chantierNaval.reparationPvParTour) —
  // dernier tour jusqu'auquel la progression a été appliquée (même principe que
  // Colonie.dernierTourProduction).
  dernierTourReparation: { type: Number, default: null },

  // Colonie où se déroule la réparation Bois EN COURS (statutReparation ===
  // 'en_cours'), choisie à chaque réparation (voir commands/navire.js#handleReparerColonieSelect)
  // — PAS un rattachement permanent : un navire n'a plus de "colonie d'attache"
  // (indépendance navire/colonie), ce champ est mis à null dès qu'aucune
  // réparation en Bois n'est en cours (réparation à vos frais en Or, ou aucune
  // réparation du tout).
  colonieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', default: null },

  image: { type: String, default: null }, // URL optionnelle, affichée en vignette sur /navire

  creeAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Navire', navireSchema);
