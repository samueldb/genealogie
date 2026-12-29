const { randomUUID } = require('node:crypto');
const { JOURNAL_PATH } = require('./research-journal');

const TREES = ['principal', 'racine'];
const DATES = ['birthday', 'weddingday', 'lastday'];
const FIELDS = [...DATES, 'first name', 'last name', 'address', 'commentaire'];

class CorrectionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new CorrectionError('Valeur manquante ou trop longue.');
  }
  return value.trim();
}

function dateRange(value, existing = false) {
  if (existing && (!value || /^1970-01-01(?:T|$)/.test(value))) return null;
  if (existing) value = value.replace(/^(\d{4})-(\d\d)-(\d\d)(?:T.*)?$/, '$3/$2/$1');
  const match = /^(?:(\d{2})\/(\d{2})\/)?(\d{4})$/.exec(value);
  if (!match || match[3] === '0000') {
    if (existing) return null;
    throw new CorrectionError('Date attendue au format JJ/MM/AAAA ou AAAA.');
  }
  const year = Number(match[3]);
  if (!match[1]) return [year * 10000 + 101, year * 10000 + 1231];
  const day = Number(match[1]), month = Number(match[2]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    if (existing) return null;
    throw new CorrectionError('Cette date n’existe pas.');
  }
  const key = year * 10000 + month * 100 + day;
  return [key, key];
}

function checkDates(data, changed, undo) {
  for (let i = 0; i < DATES.length; i++) {
    for (const later of DATES.slice(i + 1)) {
      const earlier = DATES[i];
      if (!changed.has(earlier) && !changed.has(later)) continue;
      const start = dateRange(data[earlier], undo || !changed.has(earlier));
      const end = dateRange(data[later], undo || !changed.has(later));
      if (start && end && start[0] > end[1]) {
        throw new CorrectionError('L’ordre de la naissance, du mariage et du décès est incohérent.', undo ? 409 : 400);
      }
    }
  }
}

function prepareCorrection(input, history) {
  const personId = text(input?.personId, 150);
  const correction = { id: randomUUID(), personId, updated_at: new Date().toISOString() };
  if (input.undoId !== undefined) {
    const original = history.find(item => item.id === input.undoId);
    if (!original || original.undoId || history.some(item => item.undoId === original.id)) {
      throw new CorrectionError('Correction introuvable ou déjà annulée.', 409);
    }
    const undone = new Set(history.map(item => item.undoId));
    const later = history.slice(history.indexOf(original) + 1).filter(item => !item.undoId && !undone.has(item.id));
    if (later.some(item => item.changes.some(change => original.changes.some(old =>
      old.field === change.field && old.targets.some(tree => change.targets.includes(tree)))))) {
      throw new CorrectionError('Une correction plus récente concerne ce champ. Annulez-la d’abord.', 409);
    }
    const changes = original.changes.flatMap(({ field, before, value, targets }) => targets.map(tree => ({
      field, value: before[tree], before: { [tree]: value }, targets: [tree]
    })));
    return { ...correction, undoId: original.id, caseId: original.caseId, source: original.source, reason: 'Annulation', changes };
  }
  const { changes } = input;
  if (!Array.isArray(changes) || !changes.length || changes.length > FIELDS.length) {
    throw new CorrectionError('Sélectionnez au moins un champ à corriger.');
  }
  const seen = new Set();
  const normalized = changes.map(change => {
    const { field, targets, before } = change || {};
    if (!FIELDS.includes(field) || seen.has(field) || !Array.isArray(targets) || !targets.length ||
        targets.length > 2 || new Set(targets).size !== targets.length || targets.some(tree => !TREES.includes(tree))) {
      throw new CorrectionError('Champ ou arbre invalide ou en double.');
    }
    seen.add(field);
    const value = text(change.value, field === 'commentaire' ? 20000 : 500);
    if (/[<>\u0000]/.test(value)) throw new CorrectionError('Texte invalide. Saisissez une valeur sans balises.');
    if (DATES.includes(field)) dateRange(value);
    const previous = {};
    for (const tree of targets) {
      if (before?.[tree] !== null && typeof before?.[tree] !== 'string') throw new CorrectionError('Précisez la valeur initiale.');
      previous[tree] = before[tree];
    }
    return { field, targets, value, before: previous };
  });
  return { ...correction, caseId: text(input.caseId, 240), source: text(input.source, 2000),
    reason: text(input.reason, 2000), changes: normalized };
}

// The caller reads one consistent snapshot, then persists all returned files together.
async function processCorrections(sources, read, person, input) {
  const personId = text(person, 150);
  const files = TREES.map(tree => sources.find(source => source.id === tree));
  const journalFile = {id: 'research-notes', path: JOURNAL_PATH};
  const paths = [...files, journalFile].map(file => file?.path);
  if (paths.includes(undefined) || new Set(paths).size !== 3 ||
      paths.includes(sources.find(source => source.id === 'montfort')?.path)) {
    throw new CorrectionError('Configuration des arbres incompatible.', 500);
  }
  const [principal, racine, journal] = await Promise.all([...files, journalFile].map(read));
  const trees = {principal, racine};
  if (journal?.version !== 1 || !Array.isArray(journal.entries) ||
      (journal.corrections !== undefined && !Array.isArray(journal.corrections))) {
    throw new CorrectionError('Journal illisible.', 500);
  }
  const corrections = (journal.corrections || []).filter(item => item.personId === personId);
  const response = {corrections};
  const writes = [];
  const correction = input === undefined ? null : prepareCorrection(input, corrections);
  for (const file of files) {
    const tree = file.id;
    const matches = trees[tree].filter(p => String(p.id) === personId);
    if (matches.length > 1) throw new CorrectionError('Identifiant de personne ambigu.', 409);
    const data = matches[0]?.data;
    const changed = new Set();
    for (const {field, value, targets, before} of correction?.changes || []) {
      if (!targets.includes(tree)) continue;
      if (!data || (data[field] ?? null) !== before[tree]) {
        throw new CorrectionError('La fiche a changé. Rechargez la comparaison avant de recommencer.', 409);
      }
      if (value === before[tree]) continue;
      if (value === null) delete data[field];
      else data[field] = value;
      changed.add(field);
    }
    if (changed.size) {
      checkDates(data, changed, Boolean(correction.undoId));
      writes.push({path: file.path, data: trees[tree]});
    }
    response[tree] = data ? Object.fromEntries(FIELDS.map(key => [key, data[key] ?? null])) : null;
  }
  if (correction) {
    if (!writes.length) throw new CorrectionError('Cette correction ne modifie aucun champ.');
    // Only record effective changes, so undo cannot touch an unmodified destination.
    for (const change of correction.changes) {
      change.targets = change.targets.filter(tree => change.value !== change.before[tree]);
      change.before = Object.fromEntries(change.targets.map(tree => [tree, change.before[tree]]));
    }
    correction.changes = correction.changes.filter(change => change.targets.length);
    journal.corrections = [...(journal.corrections || []), correction];
    journal.revision = (journal.revision || 0) + 1;
    writes.push({path: JOURNAL_PATH, data: journal});
    corrections.push(correction);
    response.correction = correction;
  }
  return {response, writes};
}

function checkTreeVersion(current, version) {
  // Legacy clients do not yet provide a base version.
  if (version === undefined) return;
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(current)).digest('hex');
  if (digest !== version) throw new CorrectionError('L’arbre a changé. Rechargez la page.', 409);
}

module.exports = { processCorrections, CorrectionError, checkTreeVersion };
