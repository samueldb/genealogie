const trees = {principal: "Arbre DB", racine: "Généalogie Montfortaine"}
const fields = {
  "first name": "Prénom", "last name": "Nom", birthday: "Naissance", weddingday: "Mariage",
  lastday: "Décès", address: "Adresse", commentaire: "Commentaire"
}
const dates = new Set(["birthday", "weddingday", "lastday"])
const node = (tag, text, cls) => {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  if (cls) el.className = cls
  return el
}
const button = (text, action, cls) => {
  const el = node("button", text, cls)
  el.type = "button"
  el.addEventListener("click", action)
  return el
}

export function displayValue(field, raw) {
  if (!raw) return ""
  if (!dates.has(field)) return raw
  if (/^1970-01-01T00:00:00/.test(raw)) return ""
  return raw.replace(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/, "$3/$2/$1")
}

const reference = source => [source.title, source.locator].filter(Boolean).join(" · ")
const config = window.GENEA_API_CONFIG || {}
const endpoint = String(config.baseUrl || "").replace(/\/$/, "") + "/api/research-corrections"

async function request(personId, body) {
  const headers = config.apiKey ? {"x-api-key": config.apiKey} : {}
  const response = await fetch(body ? endpoint : endpoint + "?personId=" + encodeURIComponent(personId), {
    cache: "no-store", headers: body ? {...headers, "Content-Type": "application/json"} : headers,
    method: body ? "POST" : "GET", body: body ? JSON.stringify({...body, personId}) : undefined
  })
  const data = await response.json().catch(() => null)
  if (response.status === 409) throw new Error("Cette fiche a changé. Rechargez les valeurs avant de refaire votre choix.")
  if (!response.ok || !data || !Array.isArray(data.corrections)) {
    throw new Error(data?.error || "Le service de correction est indisponible. Aucune modification confirmée.")
  }
  return data
}

export function comparePerson(item, person, onSaved) {
  const personId = String(person.id).replace(/^racine:/, "")
  const dialog = node("dialog", "", "correction-dialog")
  dialog.setAttribute("aria-labelledby", "CorrectionTitle")
  const title = node("h2", [person.data["first name"], person.data["last name"]].join(" "))
  title.id = "CorrectionTitle"
  const header = node("header")
  const heading = node("div")
  heading.append(node("small", "COMPARAISON DES FICHES  ·  #" + personId), title)
  const content = node("div", "", "correction-body")
  const message = node("p", "", "correction-message")
  message.setAttribute("role", "status")
  let busy = false, dirty = false
  function close() {
    if (!busy && (!dirty || confirm("Abandonner les corrections en cours ?"))) dialog.close()
  }
  header.append(heading, button("Fermer", close))
  dialog.append(header, message, content)
  const beforeUnload = event => {
    if (busy || dirty) {event.preventDefault(); event.returnValue = ""}
  }
  window.addEventListener("beforeunload", beforeUnload)
  dialog.addEventListener("cancel", event => {event.preventDefault(); close()})
  dialog.addEventListener("close", () => {
    window.removeEventListener("beforeunload", beforeUnload)
    dialog.remove()
  })
  document.body.append(dialog)
  dialog.showModal()

  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle("error", error)
    dialog.scrollTop = 0
  }
  async function load() {
    notice("Lecture des deux arbres…")
    try {
      const current = await request(personId)
      if (!dialog.open) return
      render(current)
      dirty = false
      notice("")
    } catch (error) {
      notice(error instanceof TypeError ? "Connexion impossible. Vérifiez le serveur de sauvegarde." : error.message, true)
      content.replaceChildren(button("Réessayer", load))
    }
  }
  async function apply(payload) {
    if (busy) return
    busy = true
    content.inert = true
    notice("Enregistrement en cours…")
    try {
      const result = await request(personId, payload)
      dirty = false
      render(result)
      const status = onSaved(result)
      notice((payload.undoId ? "Correction annulée." : "Correction enregistrée.") + ` Dossier · ${status}. La compilation Montfort sera actualisée à sa prochaine génération.`)
    } catch (error) {
      notice(error instanceof TypeError ? "Enregistrement non confirmé. Rechargez les valeurs pour vérifier le résultat." : error.message, true)
      message.append(" ", button("Recharger les valeurs", () => {
        if (!dirty || confirm("Remplacer la saisie par les dernières valeurs enregistrées ?")) load()
      }))
    } finally {busy = false; content.inert = false}
  }
  function render(current) {
    const available = Object.keys(trees).filter(key => current[key])
    const form = node("form")
    const review = node("section", "", "correction-review")
    const history = node("details", "", "correction-history")
    content.replaceChildren(form, review, history)
    if (!available.length) {
      form.append(node("p", "Cette fiche ne figure dans aucun des deux arbres éditables."))
      return
    }
    function preview(changes, payload) {
      notice("")
      form.hidden = history.hidden = true
      review.replaceChildren(node("h3", payload.undoId ? "Annuler cette correction ?" : "Vérifier avant enregistrement"))
      for (const change of changes) for (const key of change.targets) {
        const line = node("div", "", "correction-diff")
        const from = payload.undoId ? change.value : change.before[key]
        const to = payload.undoId ? change.before[key] : change.value
        line.append(node("strong", fields[change.field] + " · " + trees[key]),
          node("del", displayValue(change.field, from) || "Non renseigné"), " → ",
          node("ins", displayValue(change.field, to) || "Non renseigné"))
        review.append(line)
      }
      if (changes.some(c => c.field === "address")) review.append(node("p", "Les coordonnées de la carte ne seront pas recalculées."))
      if (changes.some(c => c.field === "weddingday")) review.append(node("p", "La date de mariage du conjoint restera inchangée."))
      if (!payload.undoId) review.append(node("p", payload.source), node("p", payload.reason))
      const names = [...new Set(changes.flatMap(c => c.targets))]
      const destination = names.length === 2 ? "aux deux arbres" : "à " + trees[names[0]]
      const actions = node("div", "", "correction-actions")
      actions.append(button("Retour", () => {
        review.replaceChildren()
        form.hidden = history.hidden = false
        notice("")
      }), button(payload.undoId ? "Confirmer l’annulation" : "Appliquer " + destination, () => apply(payload), "primary"))
      review.append(actions)
      actions.firstChild.focus({preventScroll: true})
    }
    form.append(node("p", item.detail, "correction-context"))
    if (item.note) form.append(node("p", "Note du dossier · " + item.note))
    const table = node("div", "", "comparison")
    const head = node("div", "", "comparison-row comparison-head")
    for (const title of ["Champ", ...Object.values(trees), "Valeur retenue"]) head.append(node("strong", title))
    table.append(head)
    const source = node("input"), reason = node("textarea")
    const rows = []
    let automaticSource = null
    source.addEventListener("input", () => {automaticSource = null})
    const suggestions = item.people.length === 1 && item.people[0] === String(person.id) ? item.suggestions || [] : []
    const ordered = Object.keys(fields).sort((a,b) => Number(suggestions.some(s => s.field === b)) - Number(suggestions.some(s => s.field === a)))
    for (const field of ordered) {
      const row = node("div", "", "comparison-row")
      const before = Object.fromEntries(available.map(key => [key, current[key][field] ?? null]))
      const same = available.length === 2 && displayValue(field, before.principal) === displayValue(field, before.racine)
      const input = node(field === "commentaire" ? "textarea" : "input")
      input.name = field
      input.setAttribute("aria-label", fields[field] + " · valeur retenue")
      input.placeholder = dates.has(field) ? "JJ/MM/AAAA ou AAAA" : "Sans changement"
      if (dates.has(field)) input.pattern = "(?:[0-9]{2}/[0-9]{2}/)?[0-9]{4}"
      const targets = node("div", "", "correction-targets")
      const boxes = {}, preferences = {}
      function update() {
        dirty = true
        const value = input.value.trim()
        if (automaticSource?.field === field && automaticSource.value !== value) {
          source.value = ""
          automaticSource = null
        }
        targets.hidden = !value
        input.setCustomValidity("")
        for (const key of available) {
          const box = boxes[key]
          box.disabled = !value || value === displayValue(field, before[key])
          box.checked = !box.disabled && (preferences[key] ?? (same || available.length === 1))
        }
      }
      input.addEventListener("input", update)
      row.append(node("strong", fields[field]))
      for (const [key, name] of Object.entries(trees)) {
        const cell = node("div", "", "comparison-cell")
        cell.append(node("small", name))
        const value = displayValue(field, before[key])
        if (value && !same) {
          const copy = button(value, () => {input.value = value; update(); input.focus()})
          copy.title = "Utiliser cette valeur"
          cell.append(copy)
        } else cell.append(node("span", value || (current[key] ? "Non renseigné" : "Fiche absente")))
        row.append(cell)
        if (!current[key]) continue
        const label = node("label"), box = node("input")
        box.type = "checkbox"; box.value = key
        box.addEventListener("change", () => {
          preferences[key] = box.checked
          input.setCustomValidity("")
        })
        boxes[key] = box
        label.append(box, name)
        targets.append(label)
      }
      const edit = node("div", "", "correction-edit")
      targets.hidden = true
      edit.append(input, targets)
      row.append(edit)
      if (!same) row.classList.add("different")
      for (const choice of suggestions.filter(s => s.field === field)) {
        const ref = item.sources[choice.sourceIndex]
        if (!ref) continue
        const value = displayValue(field, choice.value)
        const suggestion = button(value + " · " + ref.title, () => {
          input.value = value
          if (!source.value.trim() || automaticSource) {
            source.value = reference(ref)
            automaticSource = {field, value}
          }
          update()
          input.focus()
        }, "correction-suggestion")
        row.append(suggestion)
      }
      rows.push({field, input, before, boxes})
      table.append(row)
    }
    form.append(node("p", "Choisissez une proposition ou saisissez la correction. Les champs laissés vides restent inchangés. Pour une divergence, cochez les arbres à modifier."), table)
    if (item.action) form.append(node("p", item.action, "correction-context"))
    const referenceLabel = node("label", "Source ou cote du document"), reasonLabel = node("label", "Justification de la correction")
    source.required = reason.required = true
    source.maxLength = reason.maxLength = 2000
    source.placeholder = "Archives, registre, page ou lien"
    reason.placeholder = "Qu’est-ce qui permet de retenir cette valeur ?"
    referenceLabel.append(source); reasonLabel.append(reason)
    form.append(referenceLabel, reasonLabel, node("p", "L’historique conserve les anciennes et nouvelles valeurs, la source et la justification. Ces informations seront visibles en cas de publication du journal.", "workshop-muted"))
    form.addEventListener("input", () => {dirty = true})
    const actions = node("div", "", "correction-actions")
    const submit = node("button", "Vérifier les corrections", "primary")
    submit.type = "submit"
    actions.append(node("span", "Seule cette personne sera modifiée. Les liens familiaux sont conservés."), submit)
    form.append(actions)
    form.addEventListener("submit", event => {
      event.preventDefault()
      const changes = []
      for (const {field, input, before, boxes} of rows) {
        const value = input.value.trim()
        if (!value) continue
        const targets = available.filter(key => boxes[key].checked && !boxes[key].disabled)
        if (!targets.length) {
          input.setCustomValidity("Choisissez une destination différente ou effacez la saisie.")
          input.reportValidity()
          return
        }
        changes.push({field, value, before, targets})
      }
      if (!changes.length) return notice("Renseignez au moins une correction.", true)
      if (!source.value.trim() || !reason.value.trim()) return notice("Précisez la source et la justification.", true)
      preview(changes, {caseId: item.id, source: source.value.trim(), reason: reason.value.trim(), changes})
    })
    history.append(node("summary", "Historique de la fiche (" + current.corrections.length + ")"))
    const undone = new Set(current.corrections.map(c => c.undoId))
    for (const correction of [...current.corrections].reverse()) {
      const card = node("article")
      card.append(node("strong", (correction.undoId ? "Annulation · " : "") + new Date(correction.updated_at).toLocaleString("fr-FR")),
        node("p", correction.source), node("p", correction.reason))
      for (const c of correction.changes) for (const key of c.targets) {
        card.append(node("p", [trees[key], fields[c.field], displayValue(c.field, c.before[key]) || "—", "→", displayValue(c.field, c.value) || "—"].join(" ")))
      }
      if (!correction.undoId && !undone.has(correction.id)) {
        card.append(button("Annuler cette correction", () => {
          if (dirty) return notice("Fermez la saisie en cours avant une annulation.", true)
          preview(correction.changes, {undoId: correction.id})
        }))
      }
      history.append(card)
    }
  }
  load()
}
