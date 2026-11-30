// models/DemandeUsageColonie.js
// Demande d'un capitaine pour utiliser une colonie qui N'EST PAS la sienne —
// pour y réparer au chantier (Bois), y recruter dans la réserve de la Ferme, ou
// y faire CONSTRUIRE un navire (Bois de la colonie + place au chantier naval) :
// voir commands/navire.js#handleReparerColonieSelect / handleRecruterModalSubmit
// / handleEperonSelect. Dans les trois cas, le gouverneur (ou un MJ) doit
// Accepter/Refuser avant que l'effet ne se déclenche et que la ressource ne soit
// débitée — sans quoi n'importe qui pouvait puiser dans le stock d'un autre
// joueur. Une colonie SANS gouverneur (vacante) ou la propre colonie du capitaine
// ne passent jamais par ici — accès immédiat. Même principe attente/expiration
// que models/DemandeEquipage.js.
const mongoose = require('mongoose');

const demandeUsageColonieSchema = new mongoose.Schema({
  type: { type: String, enum: ['reparation', 'recrutement', 'construction'], required: true },
  // null pour une 'construction' : le navire n'existe pas encore, il ne naît
  // qu'à l'acceptation du gouverneur (voir navireSpec ci-dessous).
  navireId: { type: mongoose.Schema.Types.ObjectId, ref: 'Navire', default: null },
  capitaineId: { type: String, required: true },

  // Personnage demandeur, figé à l'envoi de la demande. Indispensable pour une
  // 'construction' : c'est lui qui paiera et commandera le navire créé à
  // l'acceptation, or le gouverneur peut accepter longtemps après, alors que le
  // demandeur incarne peut-être son autre personnage (voir utils/personnages.js).
  // null sur les demandes créées avant le multi-personnage.
  capitainePersonnageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Personnage', default: null },
  colonieId: { type: mongoose.Schema.Types.ObjectId, ref: 'Colonie', required: true },
  // Uniquement pour 'recrutement' (nombre de recrues demandées) — le coût d'une
  // 'reparation' est recalculé à l'acceptation, rien à mémoriser ici.
  quantite: { type: Number, default: null },
  // Uniquement pour 'construction' : la fiche technique choisie par le capitaine
  // pendant le flux de menus (archétype → coque → gréement → éperon). Rien n'est
  // payé ni créé tant que le gouverneur n'a pas accepté ; le coût est recalculé à
  // l'acceptation à partir de ces champs.
  navireSpec: {
    nom: { type: String, default: null },
    archetype: { type: String, default: null },
    coque: { type: String, default: null },
    greement: { type: String, default: null },
    eperon: { type: String, default: null }
  },
  statut: { type: String, enum: ['attente', 'termine'], default: 'attente' },

  creeAt: { type: Date, default: Date.now },

  // Filet de sécurité DB : purge automatique (TTL Mongo) d'une demande jamais
  // traitée et oubliée du gouverneur (voir commands/equipage.js#DemandeEquipage
  // pour le même principe).
  expireAt: { type: Date, default: null }
});

demandeUsageColonieSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('DemandeUsageColonie', demandeUsageColonieSchema);
