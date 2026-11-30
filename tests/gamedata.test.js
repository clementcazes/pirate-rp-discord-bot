// Invariants des tables de jeu (config/gameData.js).
//
// Ces tables sont ajustées souvent, à la main, et une incohérence n'y provoque
// aucune erreur : elle produit du jeu déséquilibré, silencieusement. Deux des
// bugs corrigés lors de l'audit du 2026-07-30 étaient exactement de ce type —
// un palier de Fort qui n'apportait aucune puissance de feu supplémentaire, et
// une constante que plus aucun code ne lisait.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const RACINE = path.join(__dirname, '..');
const g = require('../config/gameData');

const CALIBRES = ['quatre', 'douze', 'vingtQuatre'];
const ARCHETYPES_JOUABLES = Object.keys(g.ARCHETYPES_NAVIRES).filter(c => c !== 'fort');

function degatsCoqueSiToutTouche(canonsParCalibre) {
  return CALIBRES.reduce((t, c) => t + (canonsParCalibre[c] || 0) * g.DEGATS_CANONS[c].coque, 0);
}

test('la puissance de feu du Fort croît strictement à chaque niveau', () => {
  const degats = g.CANONS_FORT_PAR_NIVEAU.map(degatsCoqueSiToutTouche);
  for (let i = 1; i < degats.length; i++) {
    assert.ok(
      degats[i] > degats[i - 1],
      `Fort niveau ${i + 1} (${degats[i]} dégâts) n'apporte rien face au niveau ${i} (${degats[i - 1]}) — palier plat, il coûte des ressources sans rien donner`
    );
  }
});

test('les PV du Fort croissent strictement à chaque niveau', () => {
  for (let i = 1; i < g.PV_FORT_PAR_NIVEAU.length; i++) {
    assert.ok(g.PV_FORT_PAR_NIVEAU[i] > g.PV_FORT_PAR_NIVEAU[i - 1], `PV du Fort non croissants au niveau ${i + 1}`);
  }
});

test('chaque bâtiment a autant de coûts que de niveaux', () => {
  for (const [cle, bat] of Object.entries(g.BATIMENTS)) {
    assert.strictEqual(bat.couts.length, bat.niveaux.length, `${cle} : ${bat.couts.length} coûts pour ${bat.niveaux.length} niveaux`);
  }
});

test('les zones de combat naval se suivent sans trou ni recouvrement', () => {
  const zones = Object.values(g.ZONES_COMBAT_NAVAL).sort((a, b) => a.min - b.min);
  assert.strictEqual(zones[0].min, 0, 'la première zone doit partir de 0 encablure');
  for (let i = 1; i < zones.length; i++) {
    assert.strictEqual(
      zones[i].min, zones[i - 1].max + 1,
      `discontinuité entre « ${zones[i - 1].label} » (max ${zones[i - 1].max}) et « ${zones[i].label} » (min ${zones[i].min})`
    );
  }
  assert.strictEqual(zones[zones.length - 1].max, Infinity, 'la dernière zone doit être ouverte (hors de portée)');
});

test('chaque archétype jouable a un prix, des PV et un équipage', () => {
  for (const cle of ARCHETYPES_JOUABLES) {
    const a = g.ARCHETYPES_NAVIRES[cle];
    assert.ok(g.ACQUISITION_NAVIRES[cle], `${cle} n'a pas d'entrée dans ACQUISITION_NAVIRES`);
    assert.ok(a.pvCoqueMax > 0, `${cle} sans PV de coque`);
    assert.ok(a.equipageMax > 0, `${cle} sans équipage`);
    assert.ok(g.MOD_TOUCHER_ARCHETYPE_CIBLE[cle] !== undefined, `${cle} sans modificateur de toucher`);
  }
});

test('plus gros = plus cher, plus résistant, plus lent (échelle cohérente)', () => {
  const ordre = ['sloop', 'brick', 'corvette', 'fregate', 'galion'];
  for (let i = 1; i < ordre.length; i++) {
    const p = g.ARCHETYPES_NAVIRES[ordre[i - 1]], c = g.ARCHETYPES_NAVIRES[ordre[i]];
    assert.ok(c.pvCoqueMax > p.pvCoqueMax, `${ordre[i]} pas plus résistant que ${ordre[i - 1]}`);
    assert.ok(c.vitesseBase <= p.vitesseBase, `${ordre[i]} plus rapide que ${ordre[i - 1]}`);
    assert.ok(c.tauxRotation <= p.tauxRotation, `${ordre[i]} vire mieux que ${ordre[i - 1]}`);
    assert.ok(
      g.ACQUISITION_NAVIRES[ordre[i]].achatOr > g.ACQUISITION_NAVIRES[ordre[i - 1]].achatOr,
      `${ordre[i]} pas plus cher que ${ordre[i - 1]}`
    );
  }
});

test('un calibre plus lourd tape plus fort et coûte plus cher', () => {
  for (let i = 1; i < CALIBRES.length; i++) {
    const p = CALIBRES[i - 1], c = CALIBRES[i];
    assert.ok(g.DEGATS_CANONS[c].coque > g.DEGATS_CANONS[p].coque, `${c} ne tape pas plus fort que ${p}`);
    assert.ok(g.PRIX_CANONS[c] > g.PRIX_CANONS[p], `${c} pas plus cher que ${p}`);
    assert.ok(g.POIDS_CANONS[c].cale > g.POIDS_CANONS[p].cale, `${c} ne prend pas plus de cale que ${p}`);
  }
});

test('le commerce reste rentable mais ne surclasse pas la voie coloniale', () => {
  // Garde-fou sur le calibrage documenté dans gameData#COMMERCE. Un voyage
  // occupe ~1 tour (scènes RP obligatoires), donc il se compare au revenu d'UN
  // tour de colonie entièrement développée. Bornes larges à dessein : on veut
  // attraper un dérapage d'ordre de grandeur, pas figer une valeur exacte.
  const colonieMax = g.BATIMENTS.port.orParTour[4] + g.BATIMENTS.ferme.orParTour[4];
  const galion = g.ARCHETYPES_NAVIRES.galion;
  const cale = Math.floor(galion.tonnageCoque * (galion.ratioCale ?? g.RATIO_CALE_SUR_TONNAGE));

  const base = g.COMMERCE.PRIX_BASE.epices;
  const vol = g.COMMERCE.VOLATILITE.epices;
  // Voyage PARFAIT : acheté au cours plancher, revendu au cours plafond. Ce
  // n'est pas le voyage moyen (≈ ×2,5 sur 4 marchés, voir gameData#COMMERCE)
  // mais le plafond théorique — une borne déterministe, donc un test qui ne
  // dépend d'aucun tirage aléatoire et ne peut pas devenir instable.
  const profitMaximal = (Math.round(base * (1 + vol) * g.COMMERCE.MARGE_RACHAT) - Math.round(base * (1 - vol))) * cale;
  const ratio = profitMaximal / colonieMax;

  assert.ok(ratio > 2, `même au meilleur écart de cours, un voyage de Galion ne rapporte que ×${ratio.toFixed(2)} un tour de colonie — le négoce ne paierait plus l'effort RP qu'il demande`);
  assert.ok(ratio < 8, `au meilleur écart de cours, un voyage de Galion rapporte ×${ratio.toFixed(2)} un tour de colonie — la voie coloniale devient inutile (les réglages d'origine donnaient ×7)`);
});

test('aucune constante de gameData ne dort sans être lue par le code', () => {
  // Une constante morte est un piège d'équilibrage : on la règle en croyant
  // agir sur le jeu, elle ne fait rien (cas réel : MOD_TOUCHER_FORT_CIBLE_FIXE).
  let code = '';
  (function parcourir(dossier) {
    for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
      const p = path.join(dossier, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'tests') parcourir(p); continue; }
      if (!e.name.endsWith('.js')) continue;
      if (p.replace(/\\/g, '/').endsWith('config/gameData.js')) continue;
      code += fs.readFileSync(p, 'utf8') + '\n';
    }
  })(RACINE);
  // Les commentaires ne comptent pas : c'est précisément le cas qu'on traque.
  const sansCommentaires = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const mortes = Object.keys(g).filter(cle => !new RegExp(`\\b${cle}\\b`).test(sansCommentaires));
  assert.deepStrictEqual(mortes, [], `constante(s) jamais lue(s) : ${mortes.join(', ')}`);
});
