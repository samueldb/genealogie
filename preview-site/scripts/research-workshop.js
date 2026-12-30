import { loadResearchStore, RESEARCH_STATUSES, OPEN_STATUSES } from "./research-state.js"
import { comparePerson } from "./research-corrections.js"
import { setupGlobalTree } from "./global-tree.js"
import { personName, lifeDates, normalizeSearch } from "./people.js"

const element = (tag, text, className) => {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}
const statusLabel = status => status === "partiel" ? "Partiellement résolu" : RESEARCH_STATUSES[status]
const dateLabels = {birthday: "Naissance", weddingday: "Mariage", lastday: "Décès"}
const matchLabel = match => `${dateLabels[match.field]} le ${match.value.split("-").reverse().join("/")} · ${match.targets.map(t => t === "principal" ? "Arbre DB" : "Généalogie Montfortaine").join(" et ")}`
const caseTitle = item => item.matches ? item.matches.map(matchLabel).join(" · ") : item.title
const params = new URLSearchParams(location.search)
let activeId = params.get("case"), selectedPerson = params.get("person") || "31", dirty = false
const status = document.getElementById("WorkshopStatus")
try {
  const source = params.get("source") === "racine" ? "racine" : "montfort"
  const [store, response] = await Promise.all([loadResearchStore(), fetch(source === "racine" ? "data/racine.json" : "data/montfort.json", {cache: "no-store"})])
  if (!response.ok) throw new Error("La population de travail n’a pas pu être chargée")
  const dataset = await response.json()
  // Compiled evidence stays fixed, but show live DB values after a correction.
  if (source === "montfort") {
    const db = await fetch("data/principal.json", {cache: "no-store"})
    if (db.ok) {
      const current = new Map((await db.json()).map(p => [String(p.id), p.data]))
      for (const person of dataset) {
        if (person.study?.reference && current.has(String(person.id))) person.data = current.get(String(person.id))
      }
    }
  }
  if (source === "racine") for (const person of dataset) {
    person.id = `racine:${person.id}`
    for (const [key, relation] of Object.entries(person.rels || {})) person.rels[key] = Array.isArray(relation) ? relation.map(id => `racine:${id}`) : `racine:${relation}`
  }
  const people = new Map(dataset.map(person => [String(person.id), person]))
  const evidenceFilter = document.getElementById("EvidenceFilter")
  if (source === "racine") document.getElementById("EvidenceLabel").hidden = true
  else if (["excel", "p0"].includes(params.get("evidence"))) evidenceFilter.value = params.get("evidence")
  function includesEvidence(item) {
    if (evidenceFilter.value === "p0") return item.priority === "P0"
    if (evidenceFilter.value === "excel") return item.excel
    if (evidenceFilter.value === "other") return !item.excel
    return true
  }
  const rank = item => item.priority === "P0" ? -1 : item.severity === "prioritaire" ? 0 : 1
  const casesForSource = () => store.cases().filter(item => item.people.some(id => people.has(id)) ||
    (source === "montfort" && item.excel && !item.people.length)).sort((a, b) => rank(a) - rank(b))
  if (!people.has(selectedPerson)) selectedPerson = String(dataset[0]?.id || "")
  const filter = document.getElementById("PersonFilter"), search = document.getElementById("CaseSearch"), stateFilter = document.getElementById("CaseStatus")
  const sorted = dataset.slice().sort((a, b) => personName(a).localeCompare(personName(b), "fr"))
  for (const person of sorted) {
    const option = document.createElement("option")
    option.value = String(person.id); option.textContent = `${personName(person)} · ${lifeDates(person)} · #${person.id}`
    filter.append(option)
    for (const name of ["person", "other"]) document.querySelector(`#NewCaseForm [name="${name}"]`).append(option.cloneNode(true))
  }
  if (params.has("person")) filter.value = selectedPerson
  if (activeId) filter.value = ""
  const graph = setupGlobalTree({workshop: true, container: document.getElementById("WorkshopGraph"), getData: () => dataset, getSelectedId: () => selectedPerson, getCases: casesForSource, onSelect: id => {
    selectedPerson = String(id)
    graph.update()
    filter.value = selectedPerson
    renderList()
  }})
  const editor = document.getElementById("CaseEditor"), list = document.getElementById("CaseList")
  function storageStatus() {
    const state = store.status()
    status.classList.toggle("has-error", Boolean(state.error || (!state.persistent && state.pending)))
    status.textContent = state.error || (state.saving ? "Enregistrement du journal…" : state.pending ? state.persistent ? `${state.pending} note(s) conservée(s) dans ce navigateur, en attente de sauvegarde dans le dépôt.` : "Journal conservé dans ce navigateur. Exportez-le pour le sauvegarder ou le transmettre." : "Journal à jour. Pour modifier une fiche, ouvrez un dossier puis choisissez « Comparer et corriger ».")
  }
  function choose(id) {
    if (dirty && !window.confirm("La note en cours n’est pas enregistrée. Quitter ce dossier ?")) return
    dirty = false; activeId = id
    const item = casesForSource().find(item => item.id === id)
    if (item?.people.some(id => people.has(id))) selectedPerson = item.people.find(id => people.has(id))
    const url = new URL(location.href)
    url.searchParams.set("case", id)
    if (item.people.length) url.searchParams.set("person", selectedPerson)
    else url.searchParams.delete("person")
    url.searchParams.set("evidence", evidenceFilter.value)
    history.replaceState(null, "", url)
    renderEditor(); renderList(); graph.update({center: true})
    if (matchMedia("(max-width: 850px)").matches) editor.scrollIntoView({block: "start"})
  }
  function visibleCases() {
    const tokens = normalizeSearch(search.value).split(/\s+/).filter(Boolean)
    const cases = casesForSource().filter(item => includesEvidence(item) && (!filter.value || item.people.includes(filter.value)) &&
      (stateFilter.value === "all" || (stateFilter.value === "open" ? OPEN_STATUSES.has(item.status) : item.status === stateFilter.value)) &&
      tokens.every(token => normalizeSearch(`${item.title} ${item.sources?.map(s => [s.title, s.locator, s.excerpt].join(" ")).join(" ")} ${item.detail || ""} ${item.note} ${item.people.map(id => people.has(id) ? personName(people.get(id)) : id).join(" ")}`).includes(token)))
    return cases
  }
  function renderList() {
    const cases = visibleCases()
    list.replaceChildren()
    for (const item of cases) {
      const button = element("button", "", `case-item${item.id === activeId ? " is-active" : ""}`)
      button.type = "button"; button.dataset.caseId = item.id
      if (item.excel) button.append(element("span", item.priority ? "Excel · P0" : "Excel", "excel-badge"))
      button.append(element("span", statusLabel(item.status), `case-state${OPEN_STATUSES.has(item.status) ? "" : " closed"}`), element("strong", caseTitle(item)), element("small", item.people.map(id => people.has(id) ? personName(people.get(id)) : `#${id}`).join(" · ")))
      button.addEventListener("click", () => choose(item.id)); list.append(button)
    }
    if (!cases.length) list.append(element("p", "Aucun dossier pour ces filtres. Vous pouvez ouvrir un nouveau dossier.", "workshop-empty"))
    document.getElementById("CaseCount").textContent = `${cases.length} dossier(s)`
  }
  function renderEditor() {
    const item = casesForSource().find(item => item.id === activeId)
    editor.replaceChildren()
    if (!item) {editor.append(element("h2", "Un journal pour chaque doute"), element("p", "Sélectionnez un dossier, ou créez une note sur une personne et proposez une fiche à comparer.")); return}
    if (item.excel) editor.append(element("span", item.priority ? "Excel · P0" : "Excel", "excel-badge"))
    editor.append(element("span", statusLabel(item.status), "case-state"), element("h2", caseTitle(item)))
    const cards = element("div", "", "case-people")
    for (const id of item.people) {
      const person = people.get(id), card = element("article", "", "case-person")
      card.append(element("strong", person ? personName(person) : `Fiche #${id}`))
      if (person) {
        const provisional = person.study && !person.study.reference
        const summary = element("p", lifeDates(person))
        const origin = provisional ? "Mention NMD · lecture seule" : source === "racine" ? "Généalogie Montfortaine" : "Arbre DB"
        card.append(summary, element("p", `ID ${id} · ${origin}`))
        if (!provisional) {
          const compare = element("button", "Comparer et corriger", "compare-action")
          compare.type = "button"
          compare.addEventListener("click", () => comparePerson(item, person, result => {
            const data = source === "racine" ? result.racine : result.principal
            if (data) {
              Object.assign(person.data, data)
              card.querySelector("strong").textContent = personName(person)
              summary.textContent = lifeDates(person)
              for (const select of [filter, ...document.querySelectorAll("#NewCaseForm select")]) {
                const option = Array.from(select.options).find(o => o.value === id)
                if (option) option.textContent = `${personName(person)} · ${lifeDates(person)} · #${id}`
              }
            }
            const form = editor.querySelector("form")
            const draft = dirty && form ? {note: form.elements.note.value, decision: form.elements.status.value} : null
            store.recordCorrection(result)
            renderEditor()
            if (draft) {
              const next = editor.querySelector("form")
              next.elements.note.value = draft.note
              if (draft.decision !== "auto" && draft.decision !== item.status) next.elements.status.value = draft.decision
              next.querySelector(".case-saving").textContent = "Note non enregistrée"
            }
            return statusLabel(casesForSource().find(c => c.id === item.id).status)
          }))
          card.append(compare)
        }
        if (person.study?.parents_transcribed) card.append(element("p", `Parents cités : ${Object.values(person.study.parents_transcribed).filter(Boolean).join(" / ")}`))
        else {
          for (const role of ["father", "mother"]) {const relative = people.get(String(person.rels?.[role])); if (relative) card.append(element("p", `${role === "father" ? "Père" : "Mère"} : ${personName(relative)}`))}
        }
        const button = element("button", "Surligner dans l’arbre")
        button.type = "button"; button.addEventListener("click", () => {selectedPerson = id; graph.update({center: true}); document.getElementById("WorkshopGraph").scrollIntoView({behavior: "smooth", block: "start"})}); card.append(button)
      }
      cards.append(card)
    }
    if (item.people.length) editor.append(cards)
    else editor.append(element("p", "Aucune fiche reliée pour le moment. La décision et les notes restent disponibles.", "workshop-muted"))
    const evidence = element("div", "", "case-evidence")
    evidence.append(element("p", item.detail), element("p", item.action || "Noter les pièces consultées et la justification de votre décision."))
    if (item.correctionHistory) {
      const history = element("details", "", "case-history")
      history.append(element("summary", "Anomalie initiale et historique des corrections"), element("strong", item.title), evidence)
      for (const change of item.correctionHistory) {
        history.append(element("p", [new Date(change.updated_at).toLocaleString("fr-FR"), change.reason, change.source].join(" · ")))
      }
      if (item.matches) editor.append(element("p", item.status === "resolu" ? "Résolution automatique · La date retenue figure dans les deux arbres." : "Correction partielle · Les deux arbres ne reprennent pas encore toutes les dates retenues.", "case-evidence"))
      else if (OPEN_STATUSES.has(item.status)) editor.append(evidence.cloneNode(true))
      editor.append(history)
    } else editor.append(evidence)
    const sources = element("div", "", "case-sources")
    for (const source of item.sources || []) {
      const block = element("div", "", "case-source")
      const url = source.url && /^https?:\/\//.test(source.url) ? source.url : ""
      if (url) {const link = element("a", source.title); link.href = url; link.target = "_blank"; link.rel = "noopener"; block.append(link)}
      else block.append(element("strong", source.title))
      if (source.locator) block.append(element("p", source.locator))
      if (source.excerpt) block.append(element("p", source.excerpt))
      sources.append(block)
    }
    editor.append(sources)
    const conflict = store.conflict(item.id)
    if (conflict) {
      const box = element("div", "", "case-evidence")
      box.append(element("strong", "Une autre version a été enregistrée"), element("p", `${RESEARCH_STATUSES[conflict.status]} : ${conflict.note}`), element("p", `Votre version : ${item.note}`))
      for (const [title, keepLocal] of [["Reprendre la version enregistrée", false], ["Enregistrer ma version après comparaison", true]]) {
        const button = element("button", title); button.type = "button"
        button.addEventListener("click", async () => {
          const form = editor.querySelector("form")
          await store.resolveConflict(item.id, keepLocal, form ? {note: form.elements.note.value, status: form.elements.status.value === "auto" ? item.manualStatus : form.elements.status.value} : null)
          dirty = false; renderEditor()
        }); box.append(button)
      }
      editor.append(box)
    }
    if (item.history?.length) {
      const history = element("details"); history.append(element("summary", `${item.history.length} décision(s) antérieure(s)`))
      for (const previous of item.history) history.append(element("p", `${new Date(previous.updated_at).toLocaleString("fr-FR")} · ${RESEARCH_STATUSES[previous.status]} · ${previous.note}`))
      editor.append(history)
    }
    const form = element("form")
    form.innerHTML = `<label class="case-form-label">Décision<select name="status"></select></label><label>Note de recherche — ce qui reste douteux, preuves et conclusion<textarea name="note" rows="6" maxlength="20000" placeholder="Cote et image consultées, différences observées, raisons du rapprochement ou du rejet…"></textarea></label><p class="workshop-muted">Le rapprochement retenu reste un lien de recherche en pointillé. Il ne fusionne pas les fiches et ne change pas les parents ou dates d’origine.</p><div class="case-save-row"><span class="case-saving"></span><button type="submit">Enregistrer la note et la décision</button></div>`
    if (item.excel) form.querySelector(".workshop-muted").textContent = "Les flèches du classeur sont des indices. Enregistrer une décision ne crée ni personne ni lien familial."
    const decision = form.elements.status, note = form.elements.note
    for (const [value, title] of Object.entries(RESEARCH_STATUSES)) {
      if (["meme_personne", "distinctes"].includes(value) && (item.kind !== "identity" || item.people.length !== 2)) continue
      const option = element("option", title); option.value = value; decision.append(option)
    }
    if (item.matches) decision.add(new Option(`Automatique · ${statusLabel(item.status)}`, "auto"))
    decision.value = item.matches ? "auto" : item.status; note.value = item.note || ""
    const savedLabel = form.querySelector(".case-saving")
    savedLabel.textContent = item.matches ? "Statut calculé à partir des deux arbres" : item.updated_at ? `Dernière note : ${new Date(item.updated_at).toLocaleString("fr-FR")}` : "Aucune décision enregistrée"
    form.addEventListener("input", () => {dirty = true; savedLabel.textContent = "Note non enregistrée"})
    form.addEventListener("submit", async event => {
      event.preventDefault()
      const button = form.querySelector("button[type=submit]"); button.disabled = true
      const values = {id: item.id, title: item.title, kind: item.kind, people: item.people, status: decision.value === "auto" ? item.manualStatus : decision.value, note: note.value}
      decision.disabled = true; note.disabled = true
      try {
        await store.save(values)
        if (activeId === item.id && editor.contains(form)) {dirty = false; renderEditor()}
      } catch (error) {status.textContent = error.message; status.classList.add("has-error")}
      finally {button.disabled = false; decision.disabled = false; note.disabled = false}
    })
    editor.append(form)
  }
  evidenceFilter.addEventListener("change", () => {
    const url = new URL(location.href)
    url.searchParams.set("evidence", evidenceFilter.value)
    history.replaceState(null, "", url)
    const first = visibleCases()[0]
    if (first && !dirty) choose(first.id)
    else renderList()
  })
  for (const input of [search, filter, stateFilter]) input.addEventListener("input", renderList)
  store.subscribe(() => {storageStatus(); renderList(); graph.update()})
  document.getElementById("ExportJournal").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(store.journal(), null, 2)], {type: "application/json"}))
    const link = element("a"); link.href = url; link.download = `journal-montfort-${new Date().toISOString().slice(0,10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  document.getElementById("ImportJournal").addEventListener("change", async event => {
    const file = event.target.files[0]
    if (!file) return
    try {
      if (file.size > 5000000) throw new Error("Le journal dépasse la taille autorisée")
      await store.importJournal(JSON.parse(await file.text())); renderList(); graph.update(); renderEditor()
    } catch (error) {status.textContent = error.message; status.classList.add("has-error")}
    event.target.value = ""
  })
  const dialog = document.getElementById("NewCaseDialog"), newForm = document.getElementById("NewCaseForm")
  document.getElementById("NewCase").addEventListener("click", () => {newForm.elements.person.value = selectedPerson; dialog.showModal()})
  document.getElementById("CancelNewCase").addEventListener("click", () => dialog.close())
  newForm.addEventListener("submit", async event => {
    event.preventDefault()
    const first = newForm.elements.person.value, other = newForm.elements.other.value
    if (first === other) {newForm.elements.other.setCustomValidity("Choisissez une autre fiche"); newForm.elements.other.reportValidity(); return}
    const id = `custom-${crypto.randomUUID()}`
    const submit = newForm.querySelector('button[type="submit"]')
    submit.disabled = true
    try {
      await store.save({id, title: newForm.elements.title.value, kind: other ? "identity" : "annotation", people: [first, other].filter(Boolean), status: "a_etudier", note: newForm.elements.note.value})
      dialog.close(); newForm.reset(); evidenceFilter.value = "all"; filter.value = ""; stateFilter.value = "all"; search.value = ""; choose(id)
    } catch (error) {status.textContent = error.message; status.classList.add("has-error")}
    finally {submit.disabled = false}
  })
  newForm.elements.other.addEventListener("change", () => newForm.elements.other.setCustomValidity(""))
  window.addEventListener("beforeunload", event => {if (dirty) {event.preventDefault(); event.returnValue = ""}})
  if (!activeId) activeId = visibleCases()[0]?.id
  const initialCase = casesForSource().find(item => item.id === activeId)
  if (initialCase && !initialCase.people.includes(selectedPerson)) {
    selectedPerson = initialCase.people.find(id => people.has(id)) || selectedPerson
  }
  renderList(); renderEditor(); graph.update(); storageStatus()
  if (activeId) graph.focus()
} catch (error) {status.textContent = error.message; status.classList.add("has-error")}
