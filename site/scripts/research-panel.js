import { RESEARCH_STATUSES, OPEN_STATUSES } from "./research-state.js"

export function renderPersonResearch(container, person, store, source = "principal") {
  if (!container || !person) return
  container.replaceChildren()
  const id = source === "racine" ? `racine:${person.id}` : String(person.id)
  const cases = store?.cases().filter(item => item.people.includes(id)) || []
  const provisional = person.study && !person.study.reference
  const section = document.createElement("section")
  section.className = "research-person-note"
  const heading = document.createElement("h3")
  const count = cases.filter(item => OPEN_STATUSES.has(item.status)).length
  heading.textContent = count ? `${count} question${count > 1 ? "s" : ""} à vérifier` : provisional ? "Identité provisoire" : "Journal de recherche"
  section.append(heading)
  if (provisional) {
    const note = document.createElement("p")
    note.textContent = "Cette mention d’acte peut désigner une personne déjà présente ailleurs. Les noms de parents cités ne constituent pas encore des liens validés."
    section.append(note)
  }
  for (const item of cases.slice(0, 4)) {
    const detail = document.createElement("p"), link = document.createElement("a")
    link.href = `atelier.html?person=${encodeURIComponent(id)}&case=${encodeURIComponent(item.id)}&source=${encodeURIComponent(source)}`
    link.textContent = `${RESEARCH_STATUSES[item.status]} · ${item.title}`
    detail.append(link)
    if (item.note) {const note = document.createElement("span"); note.textContent = ` — ${item.note}`; detail.append(note)}
    section.append(detail)
  }
  const link = document.createElement("a")
  link.href = `atelier.html?person=${encodeURIComponent(id)}&source=${encodeURIComponent(source)}`
  link.textContent = cases.length ? `Ouvrir les ${cases.length} dossier(s) et les sources` : "Ajouter une note ou proposer un rapprochement"
  section.append(link)
  container.append(section)
}
