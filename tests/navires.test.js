// Géométrie et calculs de coque (utils/navires.js) : les fonctions PURES du
// moteur naval, celles dont dépendent le cap, les bords de tir et la cale.
//
// C'est ici que se cachent les bugs les plus difficiles à voir en jeu : une
// erreur de repère ou de signe ne plante pas, elle fait juste tirer un navire
// du mauvais bord — et personne ne sait dire si c'était la règle ou un bug.
const test = require('node:test');
const assert = require('node:assert');
const n = require('../utils/navires');
const g = require('../config/gameData');

// Repère de la carte : x vers la droite, y vers le BAS (0° = Est, 90° = Sud).
const ORIGINE = { x: 0, y: 0 };

test('normaliserAngle ramène toujours dans [0, 360)', () => {
  for (const [entree, attendu] of [[0, 0], [360, 0], [-90, 270], [450, 90], [-450, 270]]) {
    assert.strictEqual(n.normaliserAngle(entree), attendu, `normaliserAngle(${entree})`);
  }
});

test('diffAngleSignee prend toujours le chemin le plus court', () => {
  assert.strictEqual(n.diffAngleSignee(0, 90), 90);
  assert.strictEqual(n.diffAngleSignee(0, 270), -90, 'passer de 0° à 270° doit se faire par -90°, pas +270°');
  assert.strictEqual(n.diffAngleSignee(350, 10), 20, 'le passage par 0° doit rester continu');
  // Bornes INCLUSIVES des deux côtés : pour deux caps exactement opposés, la
  // fonction renvoie -180 (et non +180 comme le laisse entendre l'intervalle
  // « (-180, 180] » de son commentaire). C'est sans effet en jeu — virer d'un
  // demi-tour par la gauche ou par la droite aboutit au même cap, et tournerVers
  // borne de toute façon au taux de rotation — mais autant que le test dise le
  // comportement réel plutôt qu'un intervalle théorique.
  for (let a = 0; a < 360; a += 17) {
    for (let b = 0; b < 360; b += 23) {
      const d = n.diffAngleSignee(a, b);
      assert.ok(d >= -180 && d <= 180, `diffAngleSignee(${a},${b}) = ${d} hors de [-180, 180]`);
      // Le résultat doit bien mener de a à b.
      assert.strictEqual(n.normaliserAngle(a + d), n.normaliserAngle(b), `diffAngleSignee(${a},${b}) ne mène pas à b`);
    }
  }
});

test('bearingDegres suit le repère y-bas de la carte', () => {
  assert.strictEqual(n.bearingDegres(ORIGINE, { x: 10, y: 0 }), 0, 'Est = 0°');
  assert.strictEqual(n.bearingDegres(ORIGINE, { x: 0, y: 10 }), 90, 'y vers le bas = 90°');
  assert.strictEqual(n.bearingDegres(ORIGINE, { x: -10, y: 0 }), 180, 'Ouest = 180°');
  assert.strictEqual(n.bearingDegres(ORIGINE, ORIGINE), null, 'deux points confondus : direction indéfinie');
});

test('tournerVers ne dépasse jamais le taux de rotation autorisé', () => {
  assert.strictEqual(n.tournerVers(0, 90, 30), 30, 'virage plafonné au taux');
  assert.strictEqual(n.tournerVers(0, 20, 30), 20, 'virage plus court que le taux : atteint directement');
  assert.strictEqual(n.tournerVers(0, 270, 30), 330, 'doit virer du côté le plus court');
  for (let cible = 0; cible < 360; cible += 13) {
    const resultat = n.tournerVers(100, cible, 25);
    assert.ok(Math.abs(n.diffAngleSignee(100, resultat)) <= 25 + 1e-9, `rotation de plus de 25° vers ${cible}`);
  }
});

test('classerCoteCible : bâbord, tribord et angles morts proue/poupe', () => {
  // Cap 0° = proue vers l'Est. Avec y vers le bas, tribord (droite du capitaine
  // regardant sa proue) est vers le Sud, donc y positif.
  assert.strictEqual(n.classerCoteCible(0, ORIGINE, { x: 0, y: 10 }), 'tribord');
  assert.strictEqual(n.classerCoteCible(0, ORIGINE, { x: 0, y: -10 }), 'babord');
  assert.strictEqual(n.classerCoteCible(0, ORIGINE, { x: 10, y: 0 }), 'angle_mort', 'droit devant : angle mort de proue');
  assert.strictEqual(n.classerCoteCible(0, ORIGINE, { x: -10, y: 0 }), 'angle_mort', 'droit derrière : angle mort de poupe');
});

test('classerCoteCible : les deux angles morts font bien 2 × ARC_MORT_TIR_DEG', () => {
  const arc = g.ARC_MORT_TIR_DEG;
  // Juste À L'INTÉRIEUR du cône : angle mort. Juste à l'extérieur : un bord tire.
  const dedans = arc - 2;
  const dehors = arc + 2;
  const point = deg => ({ x: Math.cos(deg * Math.PI / 180) * 10, y: Math.sin(deg * Math.PI / 180) * 10 });

  assert.strictEqual(n.classerCoteCible(0, ORIGINE, point(dedans)), 'angle_mort');
  assert.notStrictEqual(n.classerCoteCible(0, ORIGINE, point(dehors)), 'angle_mort');
  assert.strictEqual(n.classerCoteCible(0, ORIGINE, point(180 - dedans)), 'angle_mort');
  assert.notStrictEqual(n.classerCoteCible(0, ORIGINE, point(180 - dehors)), 'angle_mort');
});

test('classerCoteCible est symétrique : un demi-tour échange les bords', () => {
  const cible = { x: 3, y: 7 };
  const avant = n.classerCoteCible(0, ORIGINE, cible);
  const apres = n.classerCoteCible(180, ORIGINE, cible);
  if (avant === 'angle_mort') {
    assert.strictEqual(apres, 'angle_mort', 'un angle mort de proue reste un angle mort après demi-tour');
  } else {
    assert.strictEqual(apres, avant === 'babord' ? 'tribord' : 'babord', 'virer de 180° doit présenter l\'autre bord');
  }
});

test('un Fort ne pivote jamais, quel que soit son gréement', () => {
  assert.strictEqual(n.tauxRotationEffectif({ estFort: true, archetype: 'fort', greement: 'carre' }), 0);
});

test('le taux de rotation ne tombe jamais sous le plancher', () => {
  for (const archetype of Object.keys(g.ARCHETYPES_NAVIRES)) {
    if (archetype === 'fort') continue;
    for (const greement of Object.keys(g.MATERIAUX_NAVIRES.greements)) {
      const taux = n.tauxRotationEffectif({ archetype, greement });
      assert.ok(taux >= g.TAUX_ROTATION_MIN, `${archetype}/${greement} : ${taux}° < plancher ${g.TAUX_ROTATION_MIN}°`);
    }
  }
});

test('trouverZone couvre toute distance, y compris nulle et très grande', () => {
  for (const d of [0, 1, 2, 3, 8, 9, 15, 16, 25, 26, 500]) {
    const zone = n.trouverZone(d);
    assert.ok(zone, `aucune zone trouvée pour ${d} encablures`);
  }
  assert.strictEqual(n.trouverZone(0)[0], 'contact');
  assert.strictEqual(n.trouverZone(500)[0], 'hors_de_portee');
});

test('la cale d\'un gréement lourd dépasse celle d\'un gréement léger', () => {
  const cale = greement => n.calculerCaleMax({ archetype: 'corvette', greement });
  assert.ok(cale('mixte') > cale('carre'), 'le Mixte doit charger plus que le Carré');
  assert.ok(cale('carre') > cale('latin'), 'le Carré doit charger plus que le Latin');
});

test('repartirCanonsRecus arrime en cale ce qui dépasse le nombre de sabords', () => {
  const canonsMax = g.ARCHETYPES_NAVIRES.sloop.canonsMax;
  const navire = { archetype: 'sloop', canons: {}, canonsEnCale: {} };

  const premier = n.repartirCanonsRecus(navire, 'douze', canonsMax + 5);
  assert.strictEqual(premier.montes, canonsMax, 'doit monter exactement le maximum de sabords');
  assert.strictEqual(premier.enCale, 5, 'le surplus part en cale');

  const second = n.repartirCanonsRecus(navire, 'douze', 3);
  assert.strictEqual(second.montes, 0, 'batterie déjà pleine : plus rien ne se monte');
  assert.strictEqual(second.enCale, 3);
});

test('un navire PNJ ignore le plafond de sabords (piloté par un MJ)', () => {
  const pnj = { estPNJ: true, archetype: 'sloop', canons: {}, canonsEnCale: {} };
  const r = n.repartirCanonsRecus(pnj, 'douze', 999);
  assert.strictEqual(r.enCale, 0);
  assert.strictEqual(r.montes, 999);
});
