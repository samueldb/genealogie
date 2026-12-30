export const RESEARCH_STATUSES = {
  a_etudier: "À étudier", en_cours: "En cours", meme_personne: "Rapprochement retenu",
  distinctes: "Personnes distinctes", resolu: "Résolu / documenté", ecarte: "Piste écartée"
}
export const OPEN_STATUSES = new Set(["a_etudier", "en_cours", "partiel"])
const KEY = "genealogie-research-journal-v1"
export const emptyJournal = () => ({version: 1, revision: 0, entries: []})

export function validateEntry(entry) {
  if (!entry || typeof entry.id !== "string" || !entry.id || entry.id.length > 240) throw new Error("Identifiant de dossier invalide")
  if (!Object.hasOwn(RESEARCH_STATUSES, entry.status)) throw new Error("Décision inconnue")
  if (!Array.isArray(entry.people) || entry.people.length > 30 || entry.people.some(id => typeof id !== "string" || !id || id.length > 150)) throw new Error("Personnes concernées invalides")
  if (typeof entry.note !== "string" || entry.note.length > 20000 || typeof entry.title !== "string" || entry.title.length > 500) throw new Error("Note ou titre invalide")
  if (!["identity", "date", "parentage", "annotation"].includes(entry.kind)) throw new Error("Type de dossier invalide")
  if (["meme_personne", "distinctes"].includes(entry.status) && (entry.kind !== "identity" || new Set(entry.people).size !== 2)) throw new Error("Un rapprochement d’identité doit comparer exactement deux fiches différentes")
  return entry
}

const dateKey = value => String(value || "").split("T")[0].replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, "$3-$2-$1")

// Keep the initial evidence and the manual decision intact, even after undo.
function dateProgress(item, corrections, trees) {
  if (item.kind !== "date" || item.people.length !== 1 || !item.suggestions?.length) return item
  const id = item.people[0]
  const history = corrections.filter(c => c.caseId === item.id && c.personId === id)
  if (!history.length) return item
  const undone = new Set(history.map(c => c.undoId).filter(Boolean))
  const active = history.filter(c => !c.undoId && !undone.has(c.id))
  const fields = [...new Set(item.suggestions.map(s => s.field))]
  const matches = []
  for (const field of fields) {
    const proposed = item.suggestions.filter(s => s.field === field).map(s => s.value)
    const change = active.flatMap(c => c.changes).reverse().find(c => c.field === field)
    if (!change || !proposed.includes(dateKey(change.value))) continue
    const value = dateKey(change.value)
    const targets = ["principal", "racine"].filter(tree => dateKey(trees[tree]?.get(id)?.[field]) === value)
    if (targets.some(tree => change.targets.includes(tree))) matches.push({field, value, targets})
  }
  const progress = {...item, correctionHistory: history, manualStatus: item.status}
  if (!matches.length || !OPEN_STATUSES.has(item.status)) return progress
  const complete = matches.length === fields.length && matches.every(m => m.targets.length === 2)
  return {...progress, matches, status: complete ? "resolu" : "partiel"}
}

export function effectiveCases(seed, journal, trees = {}) {
  const entries = new Map(journal.entries.map(entry => [entry.id, entry]))
  const result = seed.map(item => {
    const saved = entries.get(item.id)
    const matching = saved && saved.kind === item.kind && JSON.stringify(saved.people) === JSON.stringify(item.people)
    return dateProgress({status: "a_etudier", note: "", revision: 0, ...(matching ? saved : {}), ...item, suggestions: item.suggestions}, journal.corrections || [], trees)
  })
  const ids = new Set(seed.map(item => item.id))
  for (const entry of journal.entries) if (!ids.has(entry.id)) result.push({...entry, suggestions: undefined, sources: entry.sources || [], detail: "Dossier ajouté au journal de recherche."})
  return result
}

export function hypotheses(cases, ids) {
  return cases.filter(item => item.kind === "identity" && ["a_etudier", "en_cours", "meme_personne"].includes(item.status))
    .flatMap(item => item.people.slice(1).map(target => ({source: item.people[0], target, type: "hypothesis", caseId: item.id, status: item.status, title: item.title})))
    .filter(edge => edge.source !== edge.target && ids.has(edge.source) && ids.has(edge.target))
}

export function createResearchStore({seed = [], journal = emptyJournal(), storage, trees = {}, endpoint = ""} = {}) {
  let state = JSON.parse(JSON.stringify(journal))
  let pending = new Map(), lastError = "", saving = false
  const conflicts = new Map()
  const listeners = new Set()
  try {
    const cached = JSON.parse(storage?.getItem(KEY) || "null")
    if (cached?.version === 1 && Array.isArray(cached.pending)) {
      for (const entry of cached.pending) {validateEntry(entry); pending.set(entry.id, entry)}
      if (Array.isArray(cached.entries)) for (const entry of cached.entries) {
        validateEntry(entry)
        const current = state.entries.find(item => item.id === entry.id)
        if (!current || entry.revision > current.revision) state.entries = [...state.entries.filter(item => item.id !== entry.id), entry]
      }
    }
  } catch {lastError = "Le journal enregistré dans ce navigateur n’a pas pu être relu."}
  const current = () => ({...state, entries: [...state.entries.filter(entry => !pending.has(entry.id)), ...pending.values()]})
  const persist = () => {
    try {storage?.setItem(KEY, JSON.stringify({...state, pending: [...pending.values()]}))}
    catch {lastError = "Stockage du navigateur indisponible : exportez le journal pour conserver votre travail."}
  }
  const notify = () => {persist(); listeners.forEach(fn => fn())}
  let queue = Promise.resolve()
  async function flush() {
    if (!endpoint || !pending.size) {notify(); return}
    saving = true; notify()
    try {
      for (const [id, entry] of [...pending]) {
        const response = await fetch(endpoint, {method: "POST", headers: {"Content-Type": "application/json", ...(window.GENEA_API_CONFIG?.apiKey ? {"x-api-key": window.GENEA_API_CONFIG.apiKey} : {})}, body: JSON.stringify({entry, expectedRevision: entry.baseRevision || 0})})
        if (!response.ok) {
          if (response.status === 409) {const payload = await response.json(); if (payload.current) conflicts.set(id, payload.current)}
          throw new Error(response.status === 409 ? "Ce dossier a changé dans une autre fenêtre. Comparez les deux versions dans le dossier ; votre note locale est conservée." : "La sauvegarde dans le dépôt a échoué. Votre note est conservée dans ce navigateur ; exportez le journal.")
        }
        const saved = await response.json()
        state.entries = [...state.entries.filter(item => item.id !== id), saved.entry]
        state.revision = saved.revision
        if (pending.get(id) === entry) pending.delete(id)
        else if (pending.has(id)) pending.get(id).baseRevision = saved.entry.revision
      }
      lastError = ""
    } catch (error) {lastError = error.message}
    finally {saving = false; notify()}
  }
  if (typeof window !== "undefined") window.addEventListener("storage", event => {
    if (event.key !== KEY || !event.newValue) return
    try {
      const incoming = JSON.parse(event.newValue)
      if (incoming.version !== 1 || !Array.isArray(incoming.entries)) return
      incoming.entries.forEach(validateEntry)
      for (const entry of incoming.entries) {
        const previous = state.entries.find(item => item.id === entry.id)
        if (!pending.has(entry.id) && (!previous || entry.revision >= previous.revision)) state.entries = [...state.entries.filter(item => item.id !== entry.id), entry]
      }
      for (const entry of incoming.pending || []) {
        validateEntry(entry)
        if (!pending.has(entry.id) && !state.entries.some(item => item.id === entry.id && item.revision > entry.baseRevision)) state.entries = [...state.entries.filter(item => item.id !== entry.id), entry]
      }
      listeners.forEach(fn => fn())
    } catch {}
  })
  return {
    cases: () => effectiveCases(seed, current(), trees),
    journal: current,
    recordCorrection(result) {
      const id = result.correction.personId
      for (const tree of ["principal", "racine"]) {
        trees[tree] ||= new Map()
        trees[tree].set(id, result[tree])
      }
      state.corrections = [...(state.corrections || []).filter(c => c.personId !== id), ...result.corrections]
      state.revision++
      notify()
    },
    status: () => ({saving, pending: pending.size, error: lastError, persistent: Boolean(endpoint)}),
    conflict: id => conflicts.get(id),
    resolveConflict(id, keepLocal, values) {
      const saved = conflicts.get(id)
      if (!saved) return
      state.entries = [...state.entries.filter(entry => entry.id !== id), saved]
      if (keepLocal && pending.has(id)) {
        const draft = {...pending.get(id), ...(values || {}), baseRevision: saved.revision}
        validateEntry(draft); pending.set(id, draft)
      }
      else pending.delete(id)
      conflicts.delete(id); lastError = ""; notify()
      if (keepLocal) {queue = queue.then(flush); return queue}
    },
    subscribe(fn) {listeners.add(fn); return () => listeners.delete(fn)},
    save(value) {
      validateEntry(value)
      const previous = current().entries.find(entry => entry.id === value.id)
      const oldPending = pending.get(value.id)
      const entry = {...value, baseRevision: oldPending?.baseRevision ?? previous?.revision ?? 0, revision: previous?.revision || 0, updated_at: new Date().toISOString()}
      pending.set(entry.id, entry); notify()
      queue = queue.then(flush)
      return queue
    },
    async importJournal(input) {
      if (input?.version !== 1 || !Array.isArray(input.entries) || input.entries.length > 10000) throw new Error("Format de journal invalide")
      input.entries.forEach(validateEntry)
      const ids = new Set()
      for (const entry of input.entries) {
        const original = seed.find(item => item.id === entry.id)
        if (original && (original.kind !== entry.kind || JSON.stringify(original.people) !== JSON.stringify(entry.people))) {
          throw new Error("Le dossier importé ne concerne pas les mêmes personnes ou le même type de recherche.")
        }
        if (ids.has(entry.id)) throw new Error("Le journal importé contient des dossiers en double")
        ids.add(entry.id)
        const existing = current().entries.find(item => item.id === entry.id)
        if (existing && (existing.note !== entry.note || existing.status !== entry.status || existing.title !== entry.title || existing.kind !== entry.kind || JSON.stringify(existing.people) !== JSON.stringify(entry.people))) throw new Error("Un dossier existe avec une autre note, décision ou identité. Import interrompu ; aucun dossier n’a été remplacé.")
      }
      for (const entry of input.entries) if (!current().entries.some(item => item.id === entry.id)) {
        pending.set(entry.id, {...entry, baseRevision: 0, revision: 0})
      }
      notify(); queue = queue.then(flush); return queue
    },
    retry() {queue = queue.then(flush); return queue}
  }
}

// Keep the hand-reviewed workbook evidence independent of the Montfort rebuild.
export function withExcelEvidence(seed, excel) {
  const cases = new Map(seed.map(item => [item.id, item]))
  for (const row of excel.cases) {
    const original = cases.get(row.id)
    if (row.attachTo && !original) continue
    if (original && (!row.attachTo || !original.people.includes(row.attachTo))) {
      throw new Error("La référence Excel ne correspond pas au dossier " + row.id)
    }
    const source = {id: "excel-db", title: excel.title, locator: "Onglet 2 sauf mention contraire · " + row.locator}
    if (original) source.excerpt = row.detail
    const item = original || {
      id: row.id, kind: row.kind, people: row.people, detail: row.detail,
      severity: "controle", action: row.field
        ? "Comparer la date du classeur avec l’acte avant de retenir une correction."
        : "Vérifier les personnes et le tracé dans le classeur, puis consigner la conclusion et les pièces consultées."
    }
    const updated = {...item, title: original?.kind === "identity" ? original.title : row.title, sources: [...(item.sources || []), source], excel: true}
    if (row.action) updated.action = row.action
    if (row.priority === "P0") {updated.priority = "P0"; updated.severity = "prioritaire"}
    if (row.field) updated.suggestions = [{field: row.field, value: row.value, sourceIndex: updated.sources.length - 1}]
    cases.set(row.id, updated)
  }
  return [...cases.values()]
}

export async function loadResearchStore() {
  const config = window.GENEA_API_CONFIG
  const endpoint = config ? `${String(config.baseUrl || "").replace(/\/$/, "")}/api/research-notes` : ""
  const readJournal = async () => {
    if (endpoint) {
      try {const response = await fetch(endpoint, {cache: "no-store"}); if (response.ok) return response} catch {}
    }
    return fetch("data/research-notes.json", {cache: "no-store"})
  }
  const [casesResponse, notesResponse, excelResponse] = await Promise.all([
    fetch("data/research-cases.json", {cache: "no-store"}), readJournal(),
    fetch("data/research-excel.json", {cache: "no-store"})
  ])
  if (!excelResponse.ok) throw new Error("La source Excel de l’atelier n’a pas pu être chargée.")
  if (!casesResponse.ok || !notesResponse.ok) throw new Error("Les dossiers ou le journal de recherche n’ont pas pu être chargés")
  const seed = await casesResponse.json(), journal = await notesResponse.json()
  if (journal.version !== 1 || !Array.isArray(journal.entries)) throw new Error("Journal de recherche invalide")
  journal.entries.forEach(validateEntry)
  let storage
  try {storage = window.localStorage} catch {}
  const trees = {}
  if (journal.corrections?.length) {
    await Promise.all(["principal", "racine"].map(async tree => {
      const response = await fetch(`data/${tree}.json`, {cache: "no-store"})
      if (!response.ok) throw new Error("Impossible de vérifier les corrections dans les deux arbres.")
      trees[tree] = new Map((await response.json()).map(p => [String(p.id), p.data]))
    }))
  }
  return createResearchStore({seed: withExcelEvidence(seed.cases, await excelResponse.json()), journal, storage, endpoint, trees})
}
