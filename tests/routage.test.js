// Le filet le plus rentable du projet : il attrape la classe de bug la plus
// coûteuse et la plus silencieuse — un handler routé dans index.js sous un nom
// qui n'existe pas (faute de frappe, renommage, export oublié).
//
// À l'exécution, ça donne un bouton qui ne répond JAMAIS : la TypeError part
// dans le catch global, le joueur voit « L'application ne répond pas », et rien
// ne le signale tant que personne n'essaie ce bouton précis. 221 routages =
// autant d'occasions.
//
// index.js est lu comme du TEXTE, jamais require() : le charger ouvrirait une
// connexion Mongo et tenterait un login Discord.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const RACINE = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(RACINE, 'index.js'), 'utf8');

// const xCommand = require('./commands/x')
const modules = {};
for (const m of source.matchAll(/const\s+(\w+)\s*=\s*require\('(\.\/[^']+)'\)/g)) {
  modules[m[1]] = require(path.join(RACINE, m[2]));
}

// Appels de la forme xCommand.handleY(
const routages = new Set();
for (const m of source.matchAll(/(\w+Command)\.(\w+)\s*\(/g)) {
  // initCommand est un SlashCommandBuilder construit sur place, pas un module.
  if (!modules[m[1]]) continue;
  routages.add(`${m[1]}.${m[2]}`);
}

test('index.js route au moins tous les handlers connus', () => {
  assert.ok(routages.size > 200, `seulement ${routages.size} routages détectés — le parseur a-t-il cessé de reconnaître index.js ?`);
});

test('chaque handler routé existe réellement dans son module', () => {
  const manquants = [];
  for (const cle of routages) {
    const [nomModule, nomFonction] = cle.split('.');
    if (typeof modules[nomModule][nomFonction] !== 'function') {
      manquants.push(`${cle} -> ${typeof modules[nomModule][nomFonction]}`);
    }
  }
  assert.deepStrictEqual(manquants, [], `handler(s) introuvable(s) :\n  ${manquants.join('\n  ')}`);
});

test('aucun handler exporté ne reste non routé', () => {
  const orphelins = [];
  for (const [nomModule, mod] of Object.entries(modules)) {
    if (!mod || typeof mod !== 'object') continue;
    for (const cle of Object.keys(mod)) {
      if (typeof mod[cle] === 'function' && /^handle/.test(cle) && !routages.has(`${nomModule}.${cle}`)) {
        orphelins.push(`${nomModule}.${cle}`);
      }
    }
  }
  assert.deepStrictEqual(orphelins, [], `handler(s) jamais câblé(s) dans index.js :\n  ${orphelins.join('\n  ')}`);
});

test('plus aucun `ephemeral:` (déprécié, supprimé en discord.js v15)', () => {
  const fautifs = [];
  (function parcourir(dossier) {
    for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
      const p = path.join(dossier, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'tests') parcourir(p); continue; }
      if (!e.name.endsWith('.js')) continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((ligne, i) => {
        if (/ephemeral:/.test(ligne)) fautifs.push(`${path.relative(RACINE, p)}:${i + 1}`);
      });
    }
  })(RACINE);
  assert.deepStrictEqual(fautifs, [], `\`ephemeral:\` réapparu — utiliser \`flags: 64\` :\n  ${fautifs.join('\n  ')}`);
});
