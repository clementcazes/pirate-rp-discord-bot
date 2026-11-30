// utils/permissions.js
// Vérification unique du rôle MJ, par ID Discord (MJ_ROLE_ID dans .env) et non
// par nom : chaque commande dupliquait auparavant un `roles.cache.some(r =>
// r.name === 'MJ')`, qui laissait tomber TOUTES les protections MJ du bot dès
// que le rôle était renommé côté serveur (et acceptait n'importe quel autre rôle
// nommé "MJ" créé par mégarde). L'ID, lui, ne change jamais.
//
// interaction.member est null hors serveur (message privé) : dans ce cas
// personne n'est MJ, ce qui est le bon repli (les commandes du bot sont toutes
// des commandes de serveur).

function estMJ(interaction) {
  const roleId = process.env.MJ_ROLE_ID;
  if (!roleId || !interaction.member) return false;
  return interaction.member.roles.cache.has(roleId);
}

module.exports = { estMJ };
