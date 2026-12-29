const STATUSES = new Set(['a_etudier', 'en_cours', 'meme_personne', 'distinctes', 'resolu', 'ecarte']);
const JOURNAL_PATH = 'site/data/research-notes.json';

function updateJournal(current, payload) {
  const fail = (message, status = 400) => {const error = new Error(message); error.status = status; throw error;};
  if (current?.version !== 1 || !Array.isArray(current.entries)) fail('Invalid stored journal', 500);
  const input = payload?.entry;
  if (!input || typeof input.id !== 'string' || !input.id || input.id.length > 240) fail('Invalid case id');
  if (!STATUSES.has(input.status)) fail('Invalid decision');
  if (!Array.isArray(input.people) || input.people.length > 30 || input.people.some(id => typeof id !== 'string' || !id || id.length > 150)) fail('Invalid people');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 500 || typeof input.note !== 'string' || input.note.length > 20000) fail('Invalid title or note');
  if (!['identity', 'date', 'parentage', 'annotation'].includes(input.kind)) fail('Invalid case type');
  if (['meme_personne', 'distinctes'].includes(input.status) && (input.kind !== 'identity' || new Set(input.people).size !== 2)) fail('Identity decisions require exactly two different people');
  if (!Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 0) fail('Missing case revision');
  const previous = current.entries.find(entry => entry.id === input.id);
  if ((previous?.revision || 0) !== payload.expectedRevision) {
    const error = new Error('This case was changed in another session. Compare both versions before saving.');
    error.status = 409; error.current = previous; throw error;
  }
  const history = previous ? [...(previous.history || []), {status: previous.status, note: previous.note, updated_at: previous.updated_at, revision: previous.revision}] : [];
  const entry = {
    id: input.id, title: input.title.trim(), kind: input.kind, people: [...new Set(input.people)],
    status: input.status, note: input.note, revision: (previous?.revision || 0) + 1, updated_at: new Date().toISOString(), history
  };
  return {journal: {version: 1, revision: (current.revision || 0) + 1, entries: [...current.entries.filter(item => item.id !== entry.id), entry]}, entry};
}

module.exports = { JOURNAL_PATH, updateJournal };
