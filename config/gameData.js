// config/gameData.js
// Tables constantes du système de jeu — colonies, bâtiments, états, navires et
// combat naval (voir la section NAVIRES plus bas).

module.exports = {

  FACTIONS: [
    'Empire Britannique',
    'Empire Espagnol',
    'Empire Portugais',
    'Pirate',
    'Marchand',
    'Autre'
  ],

  // Type d'arme fixe d'un personnage (défini par un MJ, voir /personnage mj
  // arme-definir), qui module le triangle Attaque/Feinte/Parade du duel
  // (commands/duel.js) : Épée bonifie la riposte sur Parade, Dague bonifie
  // l'Attaque qui punit une Feinte, Pistolet ignore la Parade adverse mais ne
  // tire qu'une fois par duel (pas de rechargement en combat).
  TYPES_ARMES: {
    epee: { label: 'Épée', emoji: '🗡️' },
    dague: { label: 'Dague', emoji: '🔪' },
    hache: { label: 'Hache', emoji: '🪓' },
    pistolet: { label: 'Pistolet', emoji: '🔫' },
    mousquet: { label: 'Mousquet', emoji: '💥' }
  },

  // Nombre de slots de bâtiments d'une colonie — le même pour TOUTES (les tailles
  // d'île, qui donnaient de 2 à 7 slots, ont été retirées : elles créaient une
  // inégalité de départ décidée par le MJ à la création, sans levier de jeu pour
  // la rattraper). À 7, chaque colonie peut accueillir les 7 bâtiments de
  // BATIMENTS : le slot n'est plus un arbitrage, c'est le TEMPS (un seul chantier
  // à la fois, voir commands/colonie.js#batimentEnTravaux) et les ressources qui
  // font la différence entre deux colonies. Taverne et Palais restent hors slots
  // (décor RP présent partout). La vérification de slots est conservée dans le
  // code : elle redeviendrait mordante si un 8e bâtiment était ajouté ici.
  SLOTS_COLONIE: 7,

  // États d'une colonie -> multiplicateur de production. Fixé à 4 états.
  ETATS_COLONIE: {
    prospere: { label: 'Prospère', multiplicateur: 1.2 },
    stable: { label: 'Stable', multiplicateur: 1 },
    menacee: { label: 'Menacée', multiplicateur: 0.7 },
    assiegee: { label: 'Assiégée', multiplicateur: 0 }
  },

  // Bâtiments : un seul exemplaire par colonie, 5 niveaux.
  // Les tableaux sont indexés niveau 1 -> 5 (index 0 = niveau 1).
  // "cout" de l'index N = coût pour CONSTRUIRE le niveau N+1 (cumulatif : chaque
  // niveau se paye en plus des précédents). Construction/amélioration = 1 tour.
  BATIMENTS: {
    fort: {
      label: 'Fort',
      description: 'Canons côtiers défensifs + garnison permanente de PNJ',
      niveaux: ['Palissade', 'Blockhaus', 'Fort en pierre', 'Fort royal', 'Citadelle'],
      couts: [
        { or: 500, bois: 30, pierre: 0 },
        { or: 800, bois: 0, pierre: 40 },
        { or: 1200, bois: 0, pierre: 80 },
        { or: 1800, bois: 0, pierre: 120 },
        { or: 2500, bois: 0, pierre: 180 }
      ],
      garnison: [100, 300, 600, 1000, 2000],
      canonsCotiers: ['4 livres', '12 livres', '12 livres (batteries multiples)', '24 livres', '24 livres (toute la baie)']
    },

    port: {
      label: 'Port',
      description: 'Revenus commerciaux en Pistoles',
      niveaux: ['Embarcadère', 'Quai marchand', 'Port marchand', 'Port colonial', 'Port royal'],
      couts: [
        { or: 300, bois: 40, pierre: 0 },
        { or: 500, bois: 40, pierre: 0 },
        { or: 800, bois: 60, pierre: 0 },
        { or: 1200, bois: 80, pierre: 0 },
        { or: 1800, bois: 100, pierre: 0 }
      ],
      orParTour: [150, 300, 500, 750, 1100]
    },

    chantierNaval: {
      label: 'Chantier naval',
      description: 'Construction et réparation de navires',
      niveaux: ['Cale sèche', 'Chantier côtier', 'Chantier naval', 'Grand chantier', 'Arsenal royal'],
      couts: [
        { or: 600, bois: 80, pierre: 0 },
        { or: 900, bois: 60, pierre: 0 },
        { or: 1300, bois: 80, pierre: 0 },
        { or: 1800, bois: 120, pierre: 0 },
        { or: 2500, bois: 160, pierre: 0 }
      ],
      capaciteNavires: [1, 2, 3, 4, 5],
      // PV de coque ET de mâts restaurés par tour pendant une réparation au chantier
      // (voir commands/navire.js#handleReparerButton) — non précisé par le design,
      // échelle par défaut proposée (même progression que scierie/carrière).
      reparationPvParTour: [10, 20, 35, 55, 80]
      // Les types de navires débloqués par niveau seront ajoutés avec le système naval.
    },

    scierie: {
      label: 'Scierie',
      description: 'Production de Bois par tour',
      niveaux: ['Camp de bûcherons', 'Scierie rudimentaire', 'Scierie', 'Grande scierie', 'Forêt royale'],
      couts: [
        { or: 250, bois: 0, pierre: 0 },
        { or: 400, bois: 0, pierre: 10 },
        { or: 600, bois: 0, pierre: 20 },
        { or: 900, bois: 0, pierre: 30 },
        { or: 1300, bois: 0, pierre: 40 }
      ],
      boisParTour: [15, 30, 50, 75, 110]
    },

    carriere: {
      label: 'Carrière',
      description: 'Production de Pierre par tour',
      niveaux: ['Carrière ouverte', 'Carrière équipée', 'Taillerie de pierre', 'Grande carrière', 'Mines profondes'],
      couts: [
        { or: 300, bois: 10, pierre: 0 },
        { or: 500, bois: 20, pierre: 0 },
        { or: 800, bois: 30, pierre: 0 },
        { or: 1200, bois: 40, pierre: 0 },
        { or: 1700, bois: 50, pierre: 0 }
      ],
      pierreParTour: [15, 30, 50, 75, 110]
    },

    ferme: {
      label: 'Ferme',
      description: 'Revenus en Pistoles + rythme de reconstitution des effectifs',
      niveaux: ['Jardins coloniaux', 'Ferme coloniale', 'Plantation', 'Grande plantation', 'Domaine agricole'],
      couts: [
        { or: 200, bois: 10, pierre: 0 },
        { or: 350, bois: 20, pierre: 0 },
        { or: 550, bois: 30, pierre: 0 },
        { or: 800, bois: 40, pierre: 0 },
        { or: 1200, bois: 50, pierre: 0 }
      ],
      orParTour: [80, 180, 300, 450, 650],
      reconstitutionParTour: [50, 120, 250, 450, 700]
    },

    entrepot: {
      label: 'Entrepôt',
      description: 'Augmente la capacité de stockage de Bois et Pierre de la colonie',
      niveaux: ['Cabane de stockage', 'Entrepôt', 'Grand entrepôt', 'Entrepôt fortifié', 'Entrepôts royaux'],
      couts: [
        { or: 150, bois: 100, pierre: 0 },
        { or: 250, bois: 150, pierre: 50 },
        { or: 400, bois: 200, pierre: 100 },
        { or: 600, bois: 250, pierre: 150 },
        { or: 900, bois: 300, pierre: 200 }
      ],
      capaciteParNiveau: [250, 500, 1000, 1500, 2500]
    }
    // Taverne et Palais : présents dans toute colonie dès sa création,
    // décor RP uniquement — pas de slot, pas de niveau, pas de mécanique.
  },

  // Capacité de stockage de Bois/Pierre d'une colonie sans Entrepôt construit (niveau 0).
  CAPACITE_STOCKAGE_BASE: 100,

  // Ressources secondaires (denrées coloniales) qu'une colonie peut stocker en plus
  // du Bois/Pierre. Pas de production automatique pour l'instant : alimentées
  // manuellement par le MJ via /coloniemj ressources. Même plafond de stockage
  // que Bois/Pierre (capacité de l'Entrepôt). Liste extensible : il suffit d'ajouter
  // une entrée ici pour qu'elle apparaisse dans /coloniemj et /colonie.
  RESSOURCES_SECONDAIRES: {
    cafe: { label: 'Café', emoji: '☕' },
    tabac: { label: 'Tabac', emoji: '🚬' },
    rhum: { label: 'Rhum', emoji: '🥃' },
    epices: { label: 'Épices', emoji: '🌶️' }
  },

  // ══════════════════════════════════════════════════════════════════
  // COMMERCE — marchés des colonies PNJ (voir models/MarchePNJ.js,
  // commands/marche.js, dont les sous-commandes "mj")
  // ══════════════════════════════════════════════════════════════════
  // Les grandes colonies PNJ (hors base de données des colonies jouables :
  // toutes-puissantes, stock illimité) affichent un COURS par ressource,
  // régénéré autour d'un prix de base à chaque refresh MJ. Bois/Pierre varient
  // peu (ressources de production), les denrées coloniales beaucoup (c'est là
  // que se fait le commerce : acheter au port où le café est bradé, le
  // revendre là où il manque). Le joueur ACHÈTE au cours affiché et REVEND à
  // cours × MARGE_RACHAT — le profit se fait entre deux ports, pas en
  // aller-retour dans le même. Valeurs NON CONFIRMÉES, ajustables. Repères :
  // Scierie niv 3 = 50 Bois/tour ≈ 400 Or/tour au prix de base, comparable à
  // une Ferme niv 3 (300 Or/tour) — cohérent.
  //
  // ÉQUILIBRAGE — pourquoi grossir son navire reste le bon calcul :
  //   • Le profit brut croît avec la cargaison (donc avec la cale, donc avec la
  //     taille de coque), et le rendement par Pistole investie augmente aussi
  //     (Sloop ≈ 0,11 → Galion ≈ 0,17 de profit/Pistole de coût par voyage,
  //     mesuré sur le calibrage retenu ci-dessous ; les chiffres annoncés ici
  //     auparavant — 0,16 → 0,22 — ne correspondaient plus aux tables réelles,
  //     seul l'ordre restait juste).
  //   • AUCUN entretien d'équipage par tour n'existe (recrutement = coût unique,
  //     COUT_RECRUTEMENT_MARINE_PAR_HOMME) : rien ne pénalise un gros équipage
  //     dans la durée. Donc plus le navire est gros, plus le capitaine gagne.
  //   • Part reversée à l'équipage : PAS de mécanique dédiée — le capitaine
  //     réutilise l'outil "🏴‍☠️ Distribuer le butin" (commands/butin.js), qui
  //     répartit un MONTANT LIBRE par parts/tête (config/grades.js). Rien
  //     n'oblige à y déclarer tout le profit d'un voyage : le capitaine choisit
  //     combien il partage (une "prime" RP) et garde le reste. C'est un choix de
  //     règle (table), pas une valeur codée ici — d'où l'absence de constante
  //     "part équipage commerce". Comme le montant partagé reste au choix du
  //     capitaine (indépendant de la taille de l'équipage), le net qu'il garde
  //     continue de croître avec la cargaison : grossir son navire reste toujours
  //     le bon calcul, quelle que soit la générosité RP du capitaine.
  //
  // ⚖️ RECALIBRAGE (mesuré — 120 000 voyages simulés par réglage, acheteur
  // optimal : il achète au moins cher de 4 marchés et revend au plus cher).
  //
  // LA CONTRAINTE QUI GOUVERNE TOUT CE BLOC : un voyage n'est pas un clic, il
  // passe par des SCÈNES RP obligatoires (achat, traversée, revente). Il occupe
  // environ UN TOUR de jeu — plus ou moins selon la distance — et il n'est pas
  // répétable à volonté. Ce n'est donc pas le profit par voyage qu'il faut
  // comparer au revenu colonial, mais le profit par TOUR OCCUPÉ. C'est aussi ce
  // qui rend inutile un plafond de voyages par tour à la
  // LIMITE_RECRUTEMENT_PNJ_PAR_TOUR : le frein existe déjà, côté règles de jeu.
  //
  // Profit moyen par voyage d'un Galion (300 de cale), et ce qu'il représente
  // face à une colonie entièrement développée (Port 5 + Ferme 5 = 1 750 Or/tour,
  // PASSIF, sans jouer) :
  //
  //     volatilité 0.45 / marge 0.85  ->  6 314 Or   (×3,6 la colonie)  trop
  //     volatilité 0.35 / marge 0.85  ->  4 331 Or   (×2,5)             retenu
  //     volatilité 0.30 / marge 0.80  ->  2 385 Or   (×1,4)             trop peu
  //
  // 0.35/0.85 retenu : à ×2,5, le négoce paie clairement l'effort RP qu'il
  // demande (et le risque de se faire piller) sans rendre la voie coloniale
  // dérisoire ; si le voyage traîne sur deux tours il retombe à ×1,2, ce qui
  // reste défendable. À ×3,6 la colonie ne servait plus à rien, à ×1,4 le
  // commerce devenait moins rentable que de ne rien faire — les deux extrêmes
  // cassaient une des deux voies. Repère complémentaire : un Sloop de départ
  // (5 000 Or) se rembourse en ~9 voyages.
  COMMERCE: {
    PRIX_BASE: { bois: 8, pierre: 10, cafe: 35, tabac: 40, rhum: 30, epices: 60 },
    // Amplitude de variation autour du prix de base (±) à chaque refresh.
    // Denrées ramenées de 0.45 à 0.35 (voir le recalibrage ci-dessus) : c'est
    // l'écart de cours entre deux ports, donc le facteur direct du profit par
    // unité transportée. ±35 % laisse largement de quoi chercher le bon marché.
    VOLATILITE: { bois: 0.15, pierre: 0.15, cafe: 0.35, tabac: 0.35, rhum: 0.35, epices: 0.35 },
    // Le marché rachète aux joueurs à 85% de son cours affiché — inchangé. Ce
    // taux freine l'aller-retour dans un MÊME port ; il n'a pas à porter en plus
    // le calibrage général du négoce, que la volatilité règle déjà.
    MARGE_RACHAT: 0.85,
    // Multiplicateurs d'événement MJ (appliqués au prix de base, avant la
    // volatilité) : une pénurie fait flamber le cours, un surplus l'effondre.
    MULT_PENURIE: 1.8,
    MULT_SURPLUS: 0.5
  },

  // ══════════════════════════════════════════════════════════════════
  // NAVIRES
  // ══════════════════════════════════════════════════════════════════

  // "ratioCale" : capacité de cargaison = tonnageCoque × ratioCale (voir
  // utils/navires.js#calculerCaleMax). LÉGÈREMENT DÉGRESSIF par la taille —
  // deux objectifs à concilier :
  //   1. qu'un petit navire reste un peu rentable en commerce (à ratio unique
  //      0.5, le Sloop ne portait que 30 de fret, marginal) ;
  //   2. SANS aplatir l'intérêt de grossir : le Galion transporte toujours
  //      ~7,7× un Sloop (300 vs 39) pour un meilleur rendement par Pistole
  //      investie, donc investir dans une plus grosse coque reste le bon calcul.
  // Le buff des petites coques est donc modéré (pas un ratio inversé). N'affecte
  // ni le combat (canons bornés par canonsMax, pas par la cale) ni la vitesse
  // (malus de surcharge basé sur le tonnage de base, pas sur la cale).
  // NON CONFIRMÉ, ajustable.
  //
  // "tauxRotation" : degrés dont la proue peut pivoter par round de mouvement
  // (voir utils/navires.js#calculerNouveauCap, ARC_MORT_TIR_DEG plus bas). Le
  // cap détermine quels ennemis tombent à bâbord/tribord — donc lesquels chaque
  // bordée peut viser (commands/bataillenavale.js). Dégressif par la taille : un
  // Sloop vire deux fois plus vite qu'un Galion, ce qui donne aux petites coques
  // un avantage tactique concret (aligner ses canons plus vite) en plus de leur
  // vitesse — cohérent avec toute l'échelle taille↔agilité du jeu. Demi-tour
  // complet (180°) : Sloop 2 rounds, Galion 5. NON CONFIRMÉ, ajustable.
  ARCHETYPES_NAVIRES: {
    sloop: { label: 'Sloop', pvCoqueMax: 40, canonsMax: 14, equipageMax: 80, tonnageCoque: 60, vitesseBase: 9, manoeuvreMin: 15, ratioCale: 0.65, tauxRotation: 90 },
    brick: { label: 'Brick', pvCoqueMax: 65, canonsMax: 22, equipageMax: 150, tonnageCoque: 120, vitesseBase: 8, manoeuvreMin: 30, ratioCale: 0.60, tauxRotation: 75 },
    corvette: { label: 'Corvette', pvCoqueMax: 95, canonsMax: 32, equipageMax: 220, tonnageCoque: 220, vitesseBase: 7, manoeuvreMin: 55, ratioCale: 0.55, tauxRotation: 60 },
    fregate: { label: 'Frégate', pvCoqueMax: 140, canonsMax: 44, equipageMax: 350, tonnageCoque: 380, vitesseBase: 6, manoeuvreMin: 90, ratioCale: 0.50, tauxRotation: 50 },
    galion: { label: 'Galion', pvCoqueMax: 190, canonsMax: 56, equipageMax: 500, tonnageCoque: 600, vitesseBase: 5, manoeuvreMin: 140, ratioCale: 0.50, tauxRotation: 40 },

    // Pseudo-archétype du Fort d'une colonie EN DÉFENSE (voir
    // Navire.estFort, commands/bataillenavale.js) : jamais construit/acheté
    // normalement. manoeuvreMin: 0 — un Fort n'a jamais besoin de « bras pour
    // manœuvrer » (utils/navires.js#calculerVitesseFinale le force de toute
    // façon à 0, immobile, quel que soit son équipage). equipageMax énorme :
    // ses vrais canons/PV viennent de CANONS_FORT_PAR_NIVEAU/PV_FORT_PAR_NIVEAU
    // (posés sur l'instance à sa création, pas lus ici) — cet équipage fictif
    // sert seulement à garantir qu'aucun malus de servants
    // (calculerPuissanceFeuEffective) ne s'applique jamais à sa propre
    // batterie. canonsMax/tonnageCoque/ratioCale : jamais lus pour un Fort (il
    // n'achète pas de canons, ne charge pas de cargaison) — valeurs neutres,
    // présentes uniquement pour qu'aucune fonction générique ne plante en les
    // lisant.
    // tauxRotation: 0 — un Fort ne pivote jamais (batterie fixe faisant face à
    // toute la baie, exempte de la règle des bords, voir resoudreTirOuEperonnage).
    fort: { label: 'Fort', pvCoqueMax: 0, canonsMax: 9999, equipageMax: 9999, tonnageCoque: 1000, vitesseBase: 0, manoeuvreMin: 0, ratioCale: 0.1, tauxRotation: 0 }
  },

  // Ratio PV mâts max / PV coque max — non explicitement tranché par le design
  // (valeur par défaut proposée), constante ajustable.
  RATIO_PV_MATS_SUR_COQUE: 0.6,

  MATERIAUX_NAVIRES: {
    coques: {
      pin: { label: 'Pin des Caraïbes', modTonnage: -0.10, modPV: -0.15, modCout: -0.15 },
      chene: { label: 'Chêne européen', modTonnage: 0, modPV: 0, modCout: 0 },
      // modCout ramené de 0.20 à 0.15 : à 0.20, l'Acajou payait +20% de coût pour
      // seulement +10% de PV (ratio PV/coût de 0.5), un moins bon rapport que le
      // Pin (-15%/-15%, ratio 1.0) ou la Double coque (+30%/+40%, ratio 0.75) —
      // un palier intermédiaire strictement moins rentable que ses voisins. À
      // 0.15, le ratio remonte à 0.67, cohérent avec la progression Pin→Double.
      acajou: { label: 'Acajou des tropiques', modTonnage: 0.05, modPV: 0.10, modCout: 0.15 },
      double: { label: 'Double coque calfatée', modTonnage: 0.20, modPV: 0.30, modCout: 0.40 }
    },
    // Le gréement portait autrefois une "maniabilite" purement décorative (un
    // chiffre affiché, connecté à AUCUN calcul, laissé à l'arbitrage RP du MJ) :
    // choisir ses voiles n'avait donc aucune conséquence mécanique. Elle est
    // remplacée par des effets réels, qui s'opposent — le gréement devient un
    // arbitrage VITESSE/AGILITÉ ↔ CAPACITÉ DE CHARGE :
    //   • "modVitesse" : nœuds ajoutés/retirés dans utils/navires.js#calculerVitesseFinale ;
    //   • "modCale" : % de capacité de cale (utils/navires.js#calculerCaleMax) ;
    //   • "modRotation" : degrés de virage ajoutés/retirés au taux de rotation de
    //     la coque (utils/navires.js#tauxRotationEffectif) — une voilure légère
    //     tourne mieux, une lourde répond plus mollement à la barre.
    //
    //   Latin (léger)    : +2 nds, +15° de virage, -15% de cale -> le corsaire (rattrape, vire et fuit)
    //   Carré (standard) :  0 nd,   0°,             0% de cale   -> le polyvalent, et le moins cher
    //   Mixte (lourd)    : -1 nd,  -15° de virage, +15% de cale  -> le négociant (charge plus, mou à la barre)
    //
    // ⚠️ Pourquoi la CALE et pas le TONNAGE : le tonnage était le contrepoids
    // "naturel" (plus de toile = plus lourd = plus lent via le malus de
    // surcharge), mais ce malus est en pratique INATTEIGNABLE. Vérifié par
    // balayage exhaustif de toutes les combinaisons archétype × coque × gréement
    // × calibre, cale remplie jusqu'au plafond dur, équipage et canons au
    // maximum, éperon de guerre : la surcharge maximale ATTEIGNABLE dans tout le
    // jeu est de 17% (Sloop/pin/latin bourré de 24 livres), soit -0,5 nœud — et
    // 0% pour tout navire réaliste. Un contrepoids qui ne se déclenche jamais
    // n'en est pas un : le Latin aurait été gratuitement supérieur. La cale, elle,
    // est un plafond DUR (voir SURCHARGE_MAX_CALE) qui bloque canons ET cargaison
    // partout dans le jeu — c'est le seul axe où un malus se paie vraiment.
    // modTonnage est conservé (il reste juste, physiquement, et sert au malus de
    // surcharge le jour où l'échelle sera resserrée). "modCout" est absent du
    // design initial — ajouté ici, calqué sur le poids de toile. Valeurs NON
    // CONFIRMÉES, ajustables.
    greements: {
      latin: { label: 'Latin (léger)', modTonnage: -0.05, modCout: -0.05, modVitesse: 2, modCale: -0.15, modRotation: 15 },
      carre: { label: 'Carré (standard)', modTonnage: 0, modCout: 0, modVitesse: 0, modCale: 0, modRotation: 0 },
      mixte: { label: 'Mixte (lourd)', modTonnage: 0.08, modCout: 0.08, modVitesse: -1, modCale: 0.15, modRotation: -15 }
    },
    eperons: {
      aucun: { label: 'Aucun', poids: 0, cout: 0 },
      court: { label: 'Court', poids: 2, cout: 75 },
      long: { label: 'Long en fer', poids: 5, cout: 200 },
      guerre: { label: 'De guerre', poids: 10, cout: 400 }
    }
  },

  // Dégâts fixes d'éperonnage — NON CONFIRMÉS : la table de design ne donne que des
  // descriptions qualitatives ("modérés", "élevés", "maximaux"), pas de chiffres.
  // Réduits (~40%) en même temps que les dégâts de canons : l'éperonnage touche
  // automatiquement (pas de jet), à 35 il devenait la meilleure attaque du jeu
  // de très loin une fois les bordées rééquilibrées. Reste la meilleure attaque
  // ponctuelle au contact, sans l'éclipser totalement.
  //
  // "aucun" ne vaut plus 0 : un navire SANS éperon peut désormais éperonner
  // quand même — il jette sa propre étrave contre la coque adverse. C'est
  // volontairement la pire option (4 PV), et surtout la plus coûteuse pour
  // l'assaillant (voir RETOUR_EPERONNAGE ci-dessous).
  DEGATS_EPERON: {
    aucun: 4,
    court: 6,
    long: 12,
    guerre: 20
  },

  // Éperonner, c'est encaisser le choc aussi. L'assaillant subit à son tour, sur
  // SA coque, une fraction des dégâts qu'il inflige — d'autant plus grande que
  // son étrave est mal armée pour ça. Un éperon de guerre est justement conçu
  // pour transmettre le choc à l'autre ; une étrave nue le prend en pleine face.
  // Toujours au moins 1 PV : un abordage à la coque ne se fait jamais gratuitement.
  // Dégâts infligés / dégâts subis en retour :
  //   aucun  :  4 -> 3   (ruineux : on démolit sa propre étrave)
  //   court  :  6 -> 2
  //   long   : 12 -> 3
  //   guerre : 20 -> 3   (le meilleur rapport, et de loin)
  // NON CONFIRMÉ, ajustable.
  RETOUR_EPERONNAGE: {
    aucun: 0.75,
    court: 0.40,
    long: 0.25,
    guerre: 0.15
  },

  POIDS_CANONS: {
    quatre: { label: '4 livres', poids: 0.5, cale: 1, servants: 2 },
    douze: { label: '12 livres', poids: 1.5, cale: 2, servants: 4 },
    vingtQuatre: { label: '24 livres', poids: 3, cale: 4, servants: 6 }
  },

  // Pertes d'équipage causées par les dégâts de combat (voir
  // commands/bataillenavale.js#appliquerDegatsCoque/appliquerDegatsMats) : un
  // coup qui inflige X% des PV (coque ou mâts) MAX du navire tue environ
  // X% × ce facteur de son équipage MAX d'archétype. Les mâts tuent moins de
  // monde que la coque (gréement qui cède vs coup de mitraille sur le pont).
  // Objectif : donner un vrai coût récurrent à la perte d'hommes (recrutement
  // payant pour les Marines, voir COUT_RECRUTEMENT_MARINE_PAR_HOMME), pas
  // seulement un coût d'achat initial. NON CONFIRMÉ, ajustable.
  PERTES_EQUIPAGE_PAR_DEGATS_COQUE_POURCENT: 0.5,
  PERTES_EQUIPAGE_PAR_DEGATS_MATS_POURCENT: 0.2,

  // Pertes catastrophiques supplémentaires (% de l'équipage RESTANT), déclenchées
  // une seule fois quand la coque atteint ce palier pour la première fois durant
  // le combat (débandade/panique proche du naufrage). Pas d'entrée pour
  // "avarie"/"gravement_endommage" : seuls les paliers proches du naufrage
  // causent une perte massive d'un coup. NON CONFIRMÉ, ajustable.
  PERTES_EQUIPAGE_CATASTROPHE: {
    coule_bientot: 0.4,
    coule: 0.7
  },

  // Dégâts PAR CANON TOUCHANT. Rééquilibré après simulation Monte-Carlo (2000
  // duels par classe) : avec les valeurs d'origine (2/6/14 coque), tout duel à
  // partir du Brick se réglait en UN round et le premier camp à tirer gagnait
  // 99-100% du temps — aucune tactique possible. Combiné à la règle "une bordée
  // = un seul bord" (voir commands/bataillenavale.js#resoudreTirOuEperonnage),
  // les duels de même classe durent désormais ~3-5 rounds. Le 24 livres garde
  // un léger avantage par canon + l'exclusivité de la longue portée (voir
  // ZONES_COMBAT_NAVAL) ; sa vraie valeur est la portée, pas l'alpha strike.
  DEGATS_CANONS: {
    quatre: { coque: 2, mats: 3 },
    douze: { coque: 3, mats: 3 },
    vingtQuatre: { coque: 4, mats: 4 }
  },

  // Prix d'achat des canons à l'armement — NON CONFIRMÉS (absents du design initial),
  // constante ajustable. Abaissés (150/400/900 -> 100/300/600) : armer
  // entièrement une Corvette en 12 livres coûtait 12 800 Or, PLUS CHER que la
  // Corvette elle-même (9 000) — l'armement complet vaut désormais environ le
  // prix de la coque (9 600), un vrai investissement sans être absurde.
  PRIX_CANONS: {
    quatre: 100,
    douze: 300,
    vingtQuatre: 600
  },

  // Prix des navires (achat direct + construction) — le design initial les avait
  // fixés bien trop bas (un Sloop à 140 Or coûtait moins cher qu'un Chantier
  // naval niveau 1 à 600 Or, et était accessible en un mois de salaire d'un
  // simple officier). Recalibrés pour qu'un navire reste hors de portée d'un
  // salaire personnel seul (marine 0-60 Or/tour, voir config/grades.js) et
  // suppose plutôt des revenus coloniaux (jusqu'à ~1750 Or/tour pour un
  // gouverneur, Port+Ferme au maximum) ou du pillage. NON CONFIRMÉS, à ajuster
  // selon le jeu réel.
  ACQUISITION_NAVIRES: {
    sloop: { achatOr: 5000, constructionOr: 3500, constructionBois: 60, dureeTours: 1, chantierNiveauMin: 1 },
    brick: { achatOr: 7500, constructionOr: 5500, constructionBois: 80, dureeTours: 1, chantierNiveauMin: 1 },
    corvette: { achatOr: 12000, constructionOr: 9000, constructionBois: 120, dureeTours: 2, chantierNiveauMin: 2 },
    fregate: { achatOr: 17000, constructionOr: 12500, constructionBois: 160, dureeTours: 2, chantierNiveauMin: 3 },
    galion: { achatOr: 26000, constructionOr: 19000, constructionBois: 250, dureeTours: 3, chantierNiveauMin: 4 }
  },

  // Coût de recrutement d'équipage, par homme — gratuit pour Pirate/Marchand (et
  // "Autre", faute de hiérarchie marine), payant pour les factions impériales
  // (celles dont le grade a un "salaire" défini dans config/grades.js). Valeur
  // NON CONFIRMÉE (absente du design initial), recalibrée avec les prix navires
  // ci-dessus (recruter un équipage complet reste un investissement réel, pas
  // anecdotique), constante ajustable.
  COUT_RECRUTEMENT_MARINE_PAR_HOMME: 10,

  // Nombre maximum de recrues qu'un même CAPITAINE peut embaucher dans des
  // ports PNJ, TOUS PORTS CONFONDUS, sur un même TOUR (voir
  // Personnage.recrutementPNJ, commands/navire.js#appliquerRecrutementPNJ) —
  // sans plafond, un port PNJ (stock illimité, recrutement gratuit pour
  // Pirate/Marchand/Autre) permettait de reconstituer un équipage entier
  // (jusqu'à 500 hommes pour un Galion) en un seul clic après une défaite,
  // vidant toute conséquence durable à une perte d'équipage. NE s'applique
  // PAS au recrutement dans une colonie JOUEUR (déjà plafonné par la réserve
  // de sa Ferme, voir BATIMENTS.ferme.reconstitutionParTour) ni à un navire
  // PNJ (piloté par un MJ, jamais restreint). NON CONFIRMÉ, ajustable — calé
  // sur une campagne d'environ 10 tours : un Sloop (80 hommes) se remplit en
  // 1 tour, un Galion (500 hommes, le pire cas) en 2 — assez pour que perdre
  // son équipage reste un coup dur, sans qu'un recrutement complet n'engloutisse
  // à lui seul une part disproportionnée des tours disponibles.
  LIMITE_RECRUTEMENT_PNJ_PAR_TOUR: 250,

  // Cale = capacité de cargaison, DISTINCTE du tonnage total (qui affecte la vitesse).
  // Ratio PAR DÉFAUT si un archétype ne définit pas son propre "ratioCale" (voir
  // ARCHETYPES_NAVIRES, où le ratio est désormais dégressif par taille). ⚠️ RATIO
  // NON CONFIRMÉ — ajustable. Remonté de 0.2 à 0.5 : à 0.2, même le calibre le plus
  // léger (4 livres, voir POIDS_CANONS) au complément max de canons d'un Sloop ou
  // d'un Brick saturait déjà la cale à lui seul, sans une seule caisse de cargaison
  // — cassant la boucle pillage/négoce que la cale est censée servir. À 0.5, un
  // navire plein à califourchon de canons standards (12 livres) garde une réserve
  // de cale pour du butin ; seul un cas extrême (ex. un Sloop bourré de 24 livres)
  // reste en dépassement, ce qui est voulu.
  RATIO_CALE_SUR_TONNAGE: 0.5,

  // Surcharge MAX tolérée pour la cale d'un navire — plafond DUR, appliqué
  // PARTOUT où de la cale peut être occupée (canons ET cargaison, voir
  // utils/navires.js#calculerBudgetCaleRestant) : pillage/échange d'abordage
  // (commands/bataillenavale.js#handleAbordagePanierValiderButton), achat au
  // marché (commands/marche.js#handleAcheterQteModal), échange navire<->navire
  // ou navire<->colonie (commands/echangenaval.js#handleAccepterButton), achat
  // de canons (commands/navire.js#handleArmerModalSubmit), et l'outil MJ
  // d'édition libre (commands/navire.js#handleEditMJModalSubmit). Au-delà de
  // cale_max × (1 + ce ratio), impossible d'embarquer plus, quel que soit le
  // chemin — contrairement à un dépassement de TONNAGE (qui ne fait que
  // pénaliser la vitesse, jamais bloquant). Choisi à 15% (bas de la fourchette
  // 15-20% envisagée) : laisse une marge réaliste ("on entasse un peu plus que
  // prévu") sans permettre d'abuser en surchargeant un petit navire. NON
  // CONFIRMÉ, ajustable jusqu'à 0.20 si 15% s'avère trop strict en jeu.
  SURCHARGE_MAX_CALE: 0.15,

  // États de coque : "min" = seuil bas (en % des PV max) à partir duquel l'état s'applique.
  ETATS_COQUE_NAVIRE: {
    intact: { label: 'Intact', min: 75, malusVitesse: 0, malusPuissanceFeuPourcent: 0, peutCombattre: true },
    avarie: { label: 'Avarié', min: 50, malusVitesse: 1, malusPuissanceFeuPourcent: 0, peutCombattre: true },
    gravement_endommage: { label: 'Gravement endommagé', min: 25, malusVitesse: 2, malusPuissanceFeuPourcent: 25, peutCombattre: true },
    coule_bientot: { label: 'En train de couler', min: 1, malusVitesse: 0, malusPuissanceFeuPourcent: 100, peutCombattre: false },
    coule: { label: 'Coulé', min: 0, malusVitesse: 0, malusPuissanceFeuPourcent: 100, peutCombattre: false }
  },

  // États de mâts : PV séparés de la coque, malus de vitesse propre.
  ETATS_MATS_NAVIRE: {
    intact: { label: 'Intact', min: 75, malusVitesse: 0 },
    avarie: { label: 'Avarié', min: 50, malusVitesse: 2 },
    gravement_endommage: { label: 'Gravement endommagé', min: 25, malusVitesse: 4 },
    critique: { label: 'Critique', min: 1, malusVitesse: 6 },
    immobilise: { label: 'Immobilisé', min: 0, malusVitesse: Infinity }
  },

  // Réparations, deux assiettes selon le lieu (voir commands/navire.js) :
  // - Au chantier d'une colonie : pourcentageCout × le BOIS de construction du
  //   navire × FACTEUR_BOIS_REPARATION, payé en Bois. (L'ancienne assiette —
  //   pourcentage du prix en OR payé 1:1 en Bois — donnait 3 600 Bois pour une
  //   Corvette gravement endommagée : ~33 tours de Scierie niveau 5, et plus
  //   que la capacité du plus grand Entrepôt (2 500) — littéralement impayable.)
  //   La durée dépend du niveau du Chantier naval (reparationPvParTour), pas de
  //   dureeTours.
  // - Sans colonie ("à ses frais") : pourcentageCout × le prix de construction
  //   en OR, payé en Or personnel du capitaine, restauration intégrale après
  //   dureeTours. Nettement plus cher qu'en colonie : c'est la prime du
  //   radoub de fortune, et ce qui rend les colonies précieuses.
  REPARATIONS_NAVIRE: {
    avarie: { pourcentageCout: 0.20, dureeTours: 1 },
    gravement_endommage: { pourcentageCout: 0.40, dureeTours: 2 },
    coule_bientot: { pourcentageCout: 0.60, dureeTours: 3 }
  },
  // Multiplicateur de l'assiette Bois (réparation en colonie) : à ×2, réparer
  // une Corvette gravement endommagée coûte 96 Bois (~2 tours de Scierie niv 3),
  // un Galion en train de couler 300 Bois. Ajustable.
  FACTEUR_BOIS_REPARATION: 2,

  // ══════════════════════════════════════════════════════════════════
  // CAP & BORDÉES (orientation du navire — voir utils/navires.js,
  // commands/bataillenavale.js)
  // ══════════════════════════════════════════════════════════════════
  // Chaque navire a un CAP persistant (direction de sa proue, en degrés). Il ne
  // présente ses bordées que sur ses FLANCS : un ennemi est classé à bâbord
  // (gauche), à tribord (droite) ou dans un ANGLE MORT proue/poupe selon sa
  // position relative au cap (utils/navires.js#classerCoteCible). Chaque bord a
  // sa propre demi-batterie : un navire bien placé entre deux ennemis peut tirer
  // ses DEUX bordées le même round, une par bord, sur deux cibles distinctes
  // (commands/bataillenavale.js) — d'où l'intérêt d'orienter sa proue pour
  // aligner ses canons plutôt que de foncer droit sur l'ennemi (qui le met dans
  // l'angle mort de l'étrave).
  //
  // Demi-angle des cônes AVEUGLES à la proue ET à la poupe (en degrés) : un
  // ennemi à moins de ce demi-angle de l'axe proue-poupe ne peut pas être
  // canonné en bordée ce round (il faut virer pour l'aligner sur un bord, ou
  // l'éperonner s'il est droit devant, au contact). 20° -> deux cônes de 40°
  // (avant + arrière), soit ~140° de tir utile par bord. NON CONFIRMÉ, ajustable.
  ARC_MORT_TIR_DEG: 20,

  // Plancher du taux de rotation effectif (arch. + gréement, voir
  // ARCHETYPES_NAVIRES.tauxRotation / MATERIAUX_NAVIRES.greements.modRotation) :
  // même un Galion à gréement Mixte (40 - 15 = 25°) garde de quoi manœuvrer ;
  // ce plancher n'existe que pour empêcher une future combinaison de tomber à 0.
  TAUX_ROTATION_MIN: 10,

  // Allure — la voilure qu'on porte, donc la fraction de sa vitesse qu'on
  // parcourt réellement ce round. Avec le cap, c'est l'UNE DES DEUX décisions de
  // la phase de mouvement : un navire avance TOUJOURS le long de sa proue (voir
  // utils/navires.js#calculerNouvellesPositions), l'allure ne dit que « à quelle
  // vitesse ». Elle a remplacé l'ancien couple rapprocher/s'éloigner-d'un-navire,
  // qui déplaçait le navire indépendamment de son cap : un Galion pouvait filer
  // plein nord proue à l'est, en crabe. Surtout, le cap ne coûtait alors rien —
  // on présentait son flanc à la plus grosse menace tout en allant où on voulait.
  //
  // "gouverne" : le navire peut-il virer à cette allure ? Sans erre, l'eau ne
  // passe plus sur le safran et la barre ne répond pas — un navire en panne ne
  // pivote donc pas du tout (utils/navires.js#tauxRotationEffectif est gaté
  // là-dessus dans la résolution). C'est ce qui empêche le pivot gratuit sur
  // place : sans cette règle, « en panne + virer » redonnait un cap sans coût,
  // exactement le défaut qu'on vient de retirer.
  //
  // Les trois allures restent toutes utiles : pleine voile pour aller chercher
  // (ou fuir) au prix d'un dépassement de zone, demi-voile pour tenir sa distance
  // en gardant toute sa manœuvrabilité, en panne pour se figer dans une position
  // de tir déjà parfaite — au prix de la barre. NON CONFIRMÉ, ajustable.
  ALLURES: {
    pleine: { label: 'Pleine voile', facteur: 1, gouverne: true },
    demi: { label: 'Demi-voile', facteur: 0.5, gouverne: true },
    panne: { label: 'En panne', facteur: 0, gouverne: false }
  },

  // Zones de distance de combat naval (en encablures).
  ZONES_COMBAT_NAVAL: {
    contact: { label: 'Contact', min: 0, max: 2, calibresAutorises: ['quatre', 'douze', 'vingtQuatre'], modToucher: 0.20 },
    proche: { label: 'Proche', min: 3, max: 8, calibresAutorises: ['quatre', 'douze', 'vingtQuatre'], modToucher: 0 },
    moyenne: { label: 'Moyenne', min: 9, max: 15, calibresAutorises: ['douze', 'vingtQuatre'], modToucher: -0.15 },
    lointaine: { label: 'Lointaine', min: 16, max: 25, calibresAutorises: ['vingtQuatre'], modToucher: -0.30 },
    hors_de_portee: { label: 'Hors de portée', min: 26, max: Infinity, calibresAutorises: [], modToucher: null }
  },

  // Modificateurs de toucher APLATIS de moitié après simulation : les valeurs
  // d'origine (sloop -0.15 / galion +0.20, vitesse -0.20 / +0.15) punissaient
  // doublement les gros navires (plus faciles à toucher ET face à plus de
  // canons adverses) et rendaient les duels de sloops interminables (taux de
  // toucher effectif 25%) pendant que les galions se one-shotaient (75%).
  MOD_TOUCHER_ARCHETYPE_CIBLE: {
    sloop: -0.10,
    brick: -0.05,
    corvette: 0,
    fregate: 0.05,
    galion: 0.10,
    // Cible immobile et massive (voir Navire.estFort) — se cumule avec le
    // bonus de vitesse 0 de MOD_TOUCHER_VITESSE_CIBLE (+0.10), pour un bonus
    // total de +0.20 à toucher un Fort. Reprend l'esprit de l'ancien
    // MOD_TOUCHER_FORT_CIBLE_FIXE (0.10) du siège naval 1v1 retiré.
    fort: 0.10
  },

  // Paliers de vitesse de la cible -> modificateur de chance de toucher (le premier
  // palier dont "max" est atteint par la vitesse de la cible s'applique).
  MOD_TOUCHER_VITESSE_CIBLE: [
    { max: 3, mod: 0.10 },
    { max: 5, mod: 0.05 },
    { max: 7, mod: 0 },
    { max: 9, mod: -0.05 },
    { max: Infinity, mod: -0.10 }
  ],

  MOD_TOUCHER_MANOEUVRE_DEFENSIVE: -0.15,
  SEUIL_TOUCHER_BASE: 0.50,
  SEUIL_TOUCHER_MIN: 0.05,
  SEUIL_TOUCHER_MAX: 0.90,

  // ══════════════════════════════════════════════════════════════════
  // SIÈGE DE COLONIE (affronter le Fort — voir commands/bataillenavale.js pour
  // le Fort en défense navale, commands/batailleterrestre.js pour le siège à terre)
  // ══════════════════════════════════════════════════════════════════
  // Jusqu'ici, BATIMENTS.fort.garnison/canonsCotiers n'étaient que du texte
  // affiché sur /colonie (voir commands/colonie.js), sans aucun mécanisme de
  // combat. Ces tables leur donnent des stats jouables, réutilisant au maximum
  // le moteur de bataille navale (utils/navires.js, gameData.DEGATS_CANONS...).
  // Le Fort est immobile (pas de phase de mouvement, pas de mâts, pas
  // d'éperonnage possible) et toujours remis à pleine santé au début de
  // chaque siège (pas de dégâts persistants d'un siège à l'autre — la
  // garnison a le temps de tout reconstruire entre deux "mois" RP). NON
  // CONFIRMÉ, ajustable — PV calé grossièrement sur l'échelle des navires
  // (un Fort niveau 5/Citadelle encaisse plus qu'un Galion, cohérent avec son
  // rôle de dernier rempart).
  PV_FORT_PAR_NIVEAU: [80, 150, 250, 400, 650],

  // Traduction chiffrée des libellés BATIMENTS.fort.canonsCotiers (mêmes clés
  // que POIDS_CANONS/DEGATS_CANONS) : nombre de canons par calibre au niveau N.
  //
  // Niveau 4 porté de 15 à 20 pièces de 24 livres : à 15, la puissance de feu
  // brute du palier 4 (15 × 4 = 60 dégâts de coque si tout touche) était
  // EXACTEMENT celle du palier 3 (20 × 3 = 60). Payer 1 800 Or + 120 Pierre
  // n'apportait donc que le gain de PORTÉE du 24 livres (seul calibre qui tire
  // en zone lointaine, voir ZONES_COMBAT_NAVAL) — un palier plat en puissance,
  // seul trou dans une progression par ailleurs régulière. À 20, la courbe
  // redevient monotone : 16 → 30 → 60 → 80 → 120.
  CANONS_FORT_PAR_NIVEAU: [
    { quatre: 8, douze: 0, vingtQuatre: 0 },
    { quatre: 0, douze: 10, vingtQuatre: 0 },
    { quatre: 0, douze: 20, vingtQuatre: 0 },
    { quatre: 0, douze: 0, vingtQuatre: 20 },
    { quatre: 0, douze: 0, vingtQuatre: 30 }
  ],

  // (Le bonus « toucher un Fort » n'est plus une constante à part : il vit
  // désormais dans MOD_TOUCHER_ARCHETYPE_CIBLE.fort, où il se cumule avec le
  // bonus de vitesse 0 de MOD_TOUCHER_VITESSE_CIBLE. L'ancienne
  // MOD_TOUCHER_FORT_CIBLE_FIXE traînait ici sans être lue nulle part — un
  // réglage fantôme qu'on croyait actif. Régler le bonus se fait plus haut.)

  // ══════════════════════════════════════════════════════════════════
  // BATAILLE TERRESTRE (voir commands/batailleterrestre.js)
  // ══════════════════════════════════════════════════════════════════
  // Une armée terrestre n'est PAS une entité qu'on recrute à part : c'est
  // l'équipage DÉBARQUÉ d'un ou plusieurs navires alliés (Navire.equipageActuel,
  // qui a déjà son coût — recrutement payant, plafond de la Ferme). Donc rien
  // de neuf à équilibrer côté économie : les seuls réglages sont ceux du combat
  // lui-même, ci-dessous.
  BATAILLE_TERRESTRE: {
    // ══════════════════════════════════════════════════════════
    // GÉOMÉTRIE & MOUVEMENT (repère en encablures, MÊME que la bataille navale
    // — voir models/BatailleNavale.js#positionsNavires et la géométrie pure de
    // utils/navires.js, réutilisée telle quelle). Un groupe a une position
    // (x,y) et un cap (orientation). Voir commands/batailleterrestre.js.
    // ══════════════════════════════════════════════════════════

    // Distance parcourue en un round selon l'ordre de mouvement. La CHARGE
    // couvre plus de terrain que l'avance normale : c'est ce qui permet de
    // venir au contact d'un ennemi (au prix de ne pas pouvoir tirer ce round,
    // et en s'exposant si la charge échoue). NON CONFIRMÉ, ajustable.
    VITESSE_AVANCE: 4,
    VITESSE_CHARGE: 7,
    // Pivot autorisé (degrés/round) : LARGE sur place (on ne fait que se
    // réorienter), RÉDUIT en avançant (on ne fait pas virer une troupe en
    // marche comme à l'arrêt). Une charge s'oriente vers sa cible dans la
    // limite du pivot sur place.
    TAUX_PIVOT_SUR_PLACE: 120,
    TAUX_PIVOT_EN_MOUVEMENT: 40,

    // ARTILLERIE — un groupe de canons (type 'artillerie', voir
    // models/BatailleTerrestre.js) est bien plus lourd à déplacer : il avance
    // lentement, pivote difficilement et NE CHARGE JAMAIS. Sa force est le tir ;
    // au corps-à-corps il ne vaut que sa poignée de servants. Chaque pièce
    // débarquée mobilise SERVANTS_PAR_CANON hommes (prélevés sur l'équipage,
    // comme l'infanterie) — c'est l'effectif du groupe d'artillerie, ce qui
    // encaisse les pertes et se bat en mêlée. NON CONFIRMÉ, ajustable.
    VITESSE_AVANCE_ARTILLERIE: 1.5,
    TAUX_PIVOT_ARTILLERIE_SUR_PLACE: 45,
    TAUX_PIVOT_ARTILLERIE_EN_MOUVEMENT: 15,
    SERVANTS_PAR_CANON: 5,

    // Distance en-deçà de laquelle deux groupes sont AU CONTACT (mêlée
    // possible). Portée max du TIR, et demi-angle de l'arc frontal dans lequel
    // un groupe peut faire feu (au-delà, il faut d'abord pivoter — même idée
    // que les bordées navales, voir utils/navires.js#classerCoteCible).
    SEUIL_CONTACT: 2,
    PORTEE_TIR: 14,
    ARC_TIR_DEG: 60,

    // ══════════════════════════════════════════════════════════
    // PERTES — formule commune jeterPertes (1d10 × puissance ÷ diviseur, voir
    // utils/combatEffectifs.js), un diviseur par TYPE d'action.
    // ══════════════════════════════════════════════════════════

    // La MÊLÉE est bien plus meurtrière que le TIR (diviseur plus petit = plus
    // de pertes) : le feu use et prépare, le corps-à-corps décide. NON
    // CONFIRMÉ, ajustable.
    DIVISEUR_TIR: 45,
    DIVISEUR_MELEE: 18,

    // Bonus MULTIPLICATIFS de puissance en mêlée : une charge qui aboutit au
    // contact frappe fort (élan, choc) ; frapper le FLANC ou le DOS d'un
    // ennemi (voir classerCoteCible du point de vue de la CIBLE) le prend en
    // défaut. La DÉFENSIVE ne frappe pas mais réduit les pertes subies
    // (multiplie ce que le groupe encaisse). NON CONFIRMÉ, ajustable.
    BONUS_CHARGE: 1.6,
    BONUS_FLANC: 1.3,
    BONUS_DOS: 1.6,
    BONUS_DEFENSIVE: 0.6,

    // ══════════════════════════════════════════════════════════
    // MORAL & DÉROUTE — l'identité TERRESTRE : on brise l'ennemi, on ne
    // l'anéantit pas. Chaque groupe a un moral 0-100 (voir
    // models/BatailleTerrestre.js#moral) ; sous 0 il ROMPT et fuit tout seul
    // (enDeroute), et peut se rallier plus loin. Le Fort de garnison (estFort)
    // est exempté (il tient jusqu'au bout). NON CONFIRMÉ, ajustable.
    // ══════════════════════════════════════════════════════════

    // États : Assuré ≥66, Ébranlé 33-65, Vacillant <33. Un groupe en déroute se
    // rallie quand son moral repasse ≥ SEUIL_RALLIEMENT, sans ennemi proche.
    SEUIL_EBRANLE: 66,
    SEUIL_VACILLANT: 33,
    SEUIL_RALLIEMENT: 45,

    // Deltas de moral (par round). MORAL_PAR_POURCENT_PERTES : perdre 20 % de
    // son effectif ce round coûte 20 × 1.5 = 30 de moral. Les CHOCS s'ajoutent.
    MORAL_PAR_POURCENT_PERTES: 1.5,
    CHOC_CHARGE_RECUE: 15,     // avoir été chargé au corps-à-corps
    CHOC_FLANC: 10,            // frappé de flanc (en plus)
    CHOC_DOS: 20,              // frappé de dos (en plus)
    MORAL_MELEE_PERDUE: 10,    // a subi plus qu'il n'a infligé en mêlée
    MORAL_MELEE_GAGNEE: 8,     // l'inverse : petit regain
    MORAL_SOUS_ARTILLERIE: 5,  // pris sous le feu de canons
    MORAL_CONTAGION: 12,       // un allié proche a rompu ce round (panique)
    CONTAGION_RAYON: 6,        // portée de la panique (encablures)
    MORAL_REPOS: 15,           // aucun ennemi à portée + pas de combat → récupère

    // Pénalités d'ÉTAT (multiplicateurs) : un groupe ébranlé/vacillant frappe
    // moins fort et (vacillant) encaisse plus ; en déroute il ne frappe plus et
    // se fait tailler en pièces.
    ETAT_EBRANLE_ATTAQUE: 0.85,
    ETAT_VACILLANT_ATTAQUE: 0.6,
    ETAT_VACILLANT_PERTES_SUBIES: 1.15,
    DEROUTE_PERTES_SUBIES: 1.5,

    // Vitesse de fuite d'un groupe en déroute (rapide, panique) et seuil de
    // RUPTURE D'ARMÉE : quand un camp a perdu (anéantis + en déroute) cette
    // fraction de ses groupes de départ, TOUT son reste cède d'un coup.
    VITESSE_DEROUTE: 8,
    SEUIL_RUPTURE_ARMEE: 0.5,

    // ══════════════════════════════════════════════════════════
    // FORMATIONS (infanterie) — LE choix tactique par round, pierre-feuille-
    // ciseaux avec les armes (voir commands/batailleterrestre.js). Changer de
    // formation coûte le round (le groupe se reforme, immobile). Multiplicateurs
    // appliqués en combat/mouvement : `feu` sur la puissance de tir, `meleeAtk`
    // sur l'attaque de mêlée, `meleeDef`/`vulnTir`/`vulnArtillerie` sur les
    // pertes SUBIES (<1 = encaisse moins), `vitesse` sur le déplacement,
    // `moralPerte` sur la perte de moral (<1 = plus solide), `antiCharge` annule
    // le bonus de charge d'un assaillant. NON CONFIRMÉ, ajustable.
    // ══════════════════════════════════════════════════════════
    FORMATIONS: {
      ligne: { label: '📏 Ligne', feu: 1.0, meleeAtk: 1.0, meleeDef: 1.0, vitesse: 1.0, vulnArtillerie: 1.0, vulnTir: 1.0, moralPerte: 1.0 },
      colonne: { label: '🟦 Colonne', feu: 0.5, meleeAtk: 1.3, meleeDef: 1.0, vitesse: 1.4, vulnArtillerie: 1.5, vulnTir: 1.0, moralPerte: 1.1 },
      // Carré : défense tous azimuts — encaisse un peu moins la mêlée, ANNULE la
      // charge ET les bonus de flanc/dos (antiCharge : il fait face partout),
      // mais quasi immobile, feu réduit, cible rêvée pour les canons.
      carre: { label: '⬛ Carré', feu: 0.6, meleeAtk: 0.7, meleeDef: 0.85, vitesse: 0.3, vulnArtillerie: 1.5, vulnTir: 1.0, moralPerte: 0.8, antiCharge: true },
      // Tirailleurs : dispersés — encaissent bien moins le tir et les canons,
      // mais faibles ET vulnérables en mêlée rapprochée (on les court sus).
      tirailleurs: { label: '🔹 Tirailleurs', feu: 0.7, meleeAtk: 0.6, meleeDef: 1.25, vitesse: 1.2, vulnArtillerie: 0.4, vulnTir: 0.5, moralPerte: 1.1, bonusForet: true }
    },

    // Pertes MAX qu'un camp peut infliger à un autre en UN round. Plus haut que
    // le plafond d'abordage (200) : une bataille terrestre engage des effectifs
    // bien plus gros (plusieurs équipages débarqués d'un coup, et des garnisons
    // qui montent à 2000 hommes — voir BATIMENTS.fort.garnison), elle traînerait
    // sur des dizaines de rounds avec le plafond naval. NON CONFIRMÉ, ajustable.
    plafondPertesParRound: 300,

    // RETRAIT VOLONTAIRE — `bonusDefenseGarnison` n'existe plus.
    //
    // C'était un multiplicateur fixe attaché au GROUPE garnison, censé
    // représenter « elle se bat retranchée ». Deux raisons de l'avoir remplacé :
    //   • depuis que le gouverneur peut faire manœuvrer sa garnison (et même la
    //     faire sortir), un bonus attaché au groupe la suivait en terrain
    //     découvert — elle restait « retranchée » en pleine plaine ;
    //   • il faisait doublon avec le TERRAIN, qui sait déjà exprimer exactement
    //     ça (bonusMelee/couvertTir d'un élément de décor).
    // L'avantage défensif vient donc désormais des ouvrages posés autour du
    // Fort — terre-plein, bastions, muraille — dont l'ampleur suit le niveau de
    // Fort (voir commands/batailleterrestre.js#PALIERS_SIEGE). Quitter ses murs
    // coûte l'avantage, sans qu'aucune règle spéciale n'ait à le dire.

    // Amplitude MAX d'une influence MJ (en %, voir
    // models/BatailleTerrestre.js#influences et
    // commands/batailleterrestre.js#handleInfluerModalSubmit) : c'est par elle
    // que le RP entre dans les chiffres du combat.
    //
    // Bornée à 50 % pour que ça reste un COUP DE POUCE et pas une baguette
    // magique : assez pour renverser un round serré (donc pour que le RP paie
    // vraiment), pas assez pour effacer un rapport de force de 3 contre 1 d'un
    // seul clic. Un MJ qui veut plus doit EMPILER plusieurs influences — et
    // donc écrire une justification à chaque fois, publiquement. NON CONFIRMÉ,
    // ajustable.
    influenceMJMaxPourcent: 50,

    // Nombre de rounds CONSÉCUTIFS sans qu'aucune paire de groupes ennemis ne
    // soit à portée de tir ni au contact, au-delà duquel la bataille se termine
    // en RUPTURE DE CONTACT (aucun vainqueur, pertes déjà subies conservées) —
    // symétrique de fuiteReussie côté bataille navale (models/BatailleNavale.js).
    // Évite qu'un camp qui fuit indéfiniment bloque la partie ; le bouton MJ
    // "🛑 Clôturer" reste le filet de sécurité ultime au-delà.
    ROUNDS_RUPTURE_CONTACT: 3,

    // Puissance de TIR "en hommes-équivalents" ajoutée par UNE pièce débarquée
    // (traînée avec un groupe, voir models/BatailleTerrestre.js#composition),
    // par calibre — voir gameData.PRIX_CANONS pour l'échelle relative des
    // calibres. Les canons ne renforcent QUE le tir du groupe qui les traîne
    // (pas la mêlée : on ne charge pas au canon). NON CONFIRMÉ, ajustable.
    PUISSANCE_CANON_SIEGE: { quatre: 3, douze: 6, vingtQuatre: 10 },

    // Multiplicateur de la puissance de tir des canons quand la cible est une
    // garnison retranchée (groupe estFort) : le contre naturel des murs —
    // historiquement, l'artillerie de siège est LE moyen de réduire une
    // fortification, pas les mousquets. N'affecte que les canons ; le tir des
    // hommes reste inchangé face à une garnison. NON CONFIRMÉ, ajustable.
    BONUS_CANONS_VS_GARNISON: 2,

    // ══════════════════════════════════════════════════════════
    // CHALOUPES — pendant un SIÈGE, l'assaillant ne débarque pas tout son monde
    // d'un coup : chaque vague est plafonnée par la capacité d'embarcations du
    // navire (liée à sa taille, voir commands/batailleterrestre.js#
    // capaciteChaloupe), il faut donc plusieurs débarquements successifs pour
    // mettre toute la troupe à terre. Tant qu'une vague n'a pas atteint la
    // plage, elle encaisse le feu des canons côtiers du Fort (mêmes pièces que
    // CANONS_FORT_PAR_NIVEAU/PUISSANCE_CANON_SIEGE, mais un diviseur plus
    // mordant que le tir de siège classique : entassés dans leurs canots, à
    // découvert sur l'eau, ils offrent une cible autrement plus facile qu'une
    // ligne déployée à terre). N'affecte que les sièges — une bataille
    // classique débarque librement, sans navire ennemi à craindre. NON
    // CONFIRMÉ, ajustable.
    // ══════════════════════════════════════════════════════════
    CAPACITE_CHALOUPE_RATIO: 0.35,
    CAPACITE_CHALOUPE_MIN: 20,
    DIVISEUR_TIR_COTIER: 25,

    // ══════════════════════════════════════════════════════════
    // TERRAIN — éléments posés par un MJ sur le champ de bataille (voir
    // commands/batailleterrestre.js, bouton "Poser un élément"). Chaque élément
    // est un disque {x, y, rayon} d'un de ces types ; les effets s'appliquent
    // en mouvement, tir (ligne de vue + couvert) et mêlée. NON CONFIRMÉ,
    // ajustable.
    //   bloqueVue        : coupe la ligne de vue du tir qui la traverse ;
    //   couvertTir       : multiplie les pertes de TIR subies par un groupe
    //                      DANS l'élément (0.5 = deux fois moins vulnérable) ;
    //   bonusMelee       : multiplie la puissance de MÊLÉE d'un groupe dessus ;
    //   ralentit         : multiplie la distance de mouvement qui la traverse
    //                      (0 = infranchissable) ;
    //   coupeCharge      : une charge qui la traverse perd son bonus de charge ;
    //   bloqueMouvement  : on ne peut pas y pénétrer (mur/obstacle plein).
    // ══════════════════════════════════════════════════════════
    TERRAINS: {
      foret:    { label: '🌲 Forêt',    couleur: '#1f6f3f', bloqueVue: true,  couvertTir: 0.5, bonusMelee: 1,    ralentit: 0.5, coupeCharge: false, bloqueMouvement: false },
      colline:  { label: '⛰️ Colline',  couleur: '#8a6d3b', bloqueVue: false, couvertTir: 0.75, bonusMelee: 1.25, ralentit: 1,   coupeCharge: false, bloqueMouvement: false },
      obstacle: { label: '🧱 Obstacle', couleur: '#6b6b6b', bloqueVue: true,  couvertTir: 1,   bonusMelee: 1,    ralentit: 0,   coupeCharge: true,  bloqueMouvement: true },
      riviere:  { label: '🌊 Rivière',  couleur: '#2a6f9e', bloqueVue: false, couvertTir: 1,   bonusMelee: 1,    ralentit: 0.4, coupeCharge: true,  bloqueMouvement: false }
    }
  }
};