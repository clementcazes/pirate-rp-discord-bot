// Tests des corrections de la revue de sécurité (voir "Security review" dans le README).
const test = require('node:test');
const assert = require('node:assert');

const { lireEntier } = require('../utils/saisie');
const { analyserUrlImage, estAdressePublique, telechargerImageSure } = require('../utils/urlSure');

test('lireEntier refuse les saisies mal formées que parseInt acceptait', () => {
  assert.ok(Number.isNaN(lireEntier('12xyz')));
  assert.ok(Number.isNaN(lireEntier('1e9')));
  assert.ok(Number.isNaN(lireEntier('3.5')));
  assert.ok(Number.isNaN(lireEntier('')));
  assert.ok(Number.isNaN(lireEntier('   ')));
  assert.ok(Number.isNaN(lireEntier('-5')));          // négatif refusé par défaut
  assert.ok(Number.isNaN(lireEntier('9999999999')));  // plus de 9 chiffres
});

test('lireEntier accepte les entiers bien formés', () => {
  assert.strictEqual(lireEntier('42'), 42);
  assert.strictEqual(lireEntier('  7 '), 7);
  assert.strictEqual(lireEntier('0'), 0);
  assert.strictEqual(lireEntier('-5', { negatif: true }), -5);
  assert.strictEqual(lireEntier('999999999'), 999999999);
});

test('analyserUrlImage refuse les liens dangereux (anti-SSRF)', () => {
  for (const lien of [
    'http://exemple.com/image.png',          // pas HTTPS
    'https://127.0.0.1/image.png',           // bouclage
    'https://localhost/image.png',
    'https://10.0.0.5/image.png',            // réseau privé
    'https://192.168.1.1/image.png',
    'https://169.254.169.254/latest/meta-data', // métadonnées cloud
    'https://[::1]/image.png',
    'https://user:pass@exemple.com/image.png', // identifiants dans l'URL
    'file:///etc/passwd',
    'pas un lien',
    'https://exemple.com/' + 'a'.repeat(2100)
  ]) {
    assert.strictEqual(analyserUrlImage(lien), null, lien);
  }
});

test('analyserUrlImage accepte un lien HTTPS public', () => {
  assert.ok(analyserUrlImage('https://i.imgur.com/abc123.png'));
  assert.ok(analyserUrlImage('https://8.8.8.8/image.png'));
});

test('estAdressePublique reconnaît les plages privées, y compris IPv4 encapsulée', () => {
  assert.strictEqual(estAdressePublique('8.8.8.8'), true);
  assert.strictEqual(estAdressePublique('172.16.4.2'), false);
  assert.strictEqual(estAdressePublique('100.64.0.1'), false);
  assert.strictEqual(estAdressePublique('::ffff:127.0.0.1'), false);
  assert.strictEqual(estAdressePublique('fd12::1'), false);
});

test('telechargerImageSure ne contacte pas une adresse interne', async () => {
  const fetchOriginal = global.fetch;
  let appels = 0;
  global.fetch = async () => { appels++; throw new Error('ne doit pas être appelé'); };
  try {
    assert.strictEqual(await telechargerImageSure('https://127.0.0.1/x.png'), null);
    assert.strictEqual(await telechargerImageSure('http://exemple.com/x.png'), null);
    assert.strictEqual(appels, 0);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test('telechargerImageSure revérifie la cible d\'une redirection', async () => {
  const fetchOriginal = global.fetch;
  const urls = [];
  global.fetch = async (url) => {
    urls.push(String(url));
    return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret' } });
  };
  try {
    // 8.8.8.8 est public (pas de DNS nécessaire) ; la redirection vers 127.0.0.1 doit être refusée.
    assert.strictEqual(await telechargerImageSure('https://8.8.8.8/image.png'), null);
    assert.deepStrictEqual(urls, ['https://8.8.8.8/image.png']);
  } finally {
    global.fetch = fetchOriginal;
  }
});
