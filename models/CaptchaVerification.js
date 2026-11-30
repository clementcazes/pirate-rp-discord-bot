// models/CaptchaVerification.js
// Persiste la fenêtre de vérification (code + échéance) d'un nouveau membre
// pour survivre à un redémarrage du bot : sans ça, le setTimeout de kick et la
// correspondance code<->membre ne vivaient qu'en mémoire (commands/captcha.js)
// — un redémarrage pendant les 3 minutes de vérification perdait les deux,
// laissant le joueur bloqué dans son channel de vérification indéfiniment.
const mongoose = require('mongoose');

const captchaVerificationSchema = new mongoose.Schema({
  memberId: { type: String, required: true, unique: true },
  guildId: { type: String, required: true },
  channelId: { type: String, required: true },
  code: { type: String, required: true },
  expireAt: { type: Date, required: true }
});

// Filet de sécurité DB : purge automatique si jamais un document survit à sa
// propre échéance sans avoir été traité (même principe que BatailleNavale).
captchaVerificationSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('CaptchaVerification', captchaVerificationSchema);
