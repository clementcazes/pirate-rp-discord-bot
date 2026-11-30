// utils/urlSure.js
// Protection contre la SSRF (Server-Side Request Forgery) sur les liens
// d'images fournis par les joueurs.
//
// Avant : un lien était accepté dès qu'il commençait par "http", puis le bot le
// téléchargeait lui-même pour dessiner la fiche personnage. Un joueur pouvait
// donc faire envoyer par le serveur du bot une requête vers une adresse interne
// (127.0.0.1, réseau local, service de métadonnées cloud 169.254.169.254...).
//
// Désormais :
//  - seul HTTPS est accepté, sans identifiants dans l'URL ;
//  - le nom d'hôte est résolu et TOUTES ses adresses doivent être publiques ;
//  - les redirections sont suivies à la main (3 au plus) et chaque étape est
//    revérifiée ;
//  - la réponse doit être une image et ne pas dépasser TAILLE_MAX_OCTETS.
//
// Limite connue : entre la résolution DNS faite ici et celle faite par fetch,
// un domaine contrôlé par un attaquant pourrait changer d'adresse (DNS
// rebinding). Le risque est faible pour ce bot ; le supprimer demanderait de
// figer l'adresse résolue dans la connexion.

const dns = require('node:dns').promises;
const net = require('node:net');

const TAILLE_MAX_OCTETS = 5 * 1024 * 1024; // 5 Mo
const LONGUEUR_MAX_URL = 2000;
const REDIRECTIONS_MAX = 3;
const DELAI_MS = 5000;

// Plages d'adresses non publiques (bouclage, privées, lien local, CGNAT,
// multicast, réservées...).
const ADRESSES_INTERDITES = new net.BlockList();
for (const [reseau, prefixe] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) {
  ADRESSES_INTERDITES.addSubnet(reseau, prefixe, 'ipv4');
}
for (const [reseau, prefixe] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
]) {
  ADRESSES_INTERDITES.addSubnet(reseau, prefixe, 'ipv6');
}

function estAdressePublique(adresse) {
  const famille = net.isIP(adresse);
  if (famille === 0) return false;
  if (famille === 6) {
    // Adresse IPv4 encapsulée (::ffff:127.0.0.1) : on vérifie la partie IPv4.
    const v4 = adresse.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4) return !ADRESSES_INTERDITES.check(v4[1], 'ipv4');
    return !ADRESSES_INTERDITES.check(adresse, 'ipv6');
  }
  return !ADRESSES_INTERDITES.check(adresse, 'ipv4');
}

// Vérification de forme, sans réseau : utilisée à la saisie du lien.
// Renvoie l'objet URL si le lien est acceptable, sinon null.
function analyserUrlImage(brut) {
  if (typeof brut !== 'string' || brut.length === 0 || brut.length > LONGUEUR_MAX_URL) return null;
  let url;
  try {
    url = new URL(brut);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  if (hote === 'localhost' || hote.endsWith('.localhost')) return null;
  // Une adresse IP écrite en clair doit déjà être publique.
  if (net.isIP(hote) && !estAdressePublique(hote)) return null;
  return url;
}

// Résout le nom d'hôte et refuse s'il pointe vers une seule adresse non publique.
async function hotePublic(url) {
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hote)) return estAdressePublique(hote);
  try {
    const adresses = await dns.lookup(hote, { all: true });
    return adresses.length > 0 && adresses.every(a => estAdressePublique(a.address));
  } catch {
    return false;
  }
}

// Lit le corps de la réponse en s'arrêtant au-delà de la taille maximale.
async function lireCorpsLimite(reponse) {
  const annoncee = Number(reponse.headers.get('content-length'));
  if (Number.isFinite(annoncee) && annoncee > TAILLE_MAX_OCTETS) return null;
  if (!reponse.body) return null;

  const morceaux = [];
  let total = 0;
  for await (const morceau of reponse.body) {
    total += morceau.length;
    if (total > TAILLE_MAX_OCTETS) return null;
    morceaux.push(morceau);
  }
  return Buffer.concat(morceaux.map(m => Buffer.from(m)));
}

// Télécharge une image depuis un lien fourni par un joueur, avec toutes les
// vérifications ci-dessus. Renvoie un Buffer, ou null si quoi que ce soit est
// refusé (la fiche s'affiche alors avec la silhouette de repli).
async function telechargerImageSure(brut) {
  let url = analyserUrlImage(brut);
  if (!url) return null;

  for (let etape = 0; etape <= REDIRECTIONS_MAX; etape++) {
    if (!await hotePublic(url)) return null;

    const reponse = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(DELAI_MS)
    });

    if (reponse.status >= 300 && reponse.status < 400) {
      const cible = reponse.headers.get('location');
      if (!cible) return null;
      url = analyserUrlImage(new URL(cible, url).toString());
      if (!url) return null;
      continue;
    }

    if (!reponse.ok) return null;
    const type = reponse.headers.get('content-type') || '';
    if (!type.startsWith('image/')) return null;
    return lireCorpsLimite(reponse);
  }
  return null; // trop de redirections
}

module.exports = { analyserUrlImage, estAdressePublique, telechargerImageSure, TAILLE_MAX_OCTETS };
