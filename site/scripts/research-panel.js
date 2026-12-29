export function renderPersonResearch(container, person, source = "principal") {
  if (!container || !person) return
  const id = source === "racine" ? `racine:${person.id}` : String(person.id)
  const link = document.createElement("a")
  link.className = "research-link"
  link.href = `atelier.html?person=${encodeURIComponent(id)}&source=${encodeURIComponent(source)}`
  link.textContent = "Voir dans l’atelier"
  container.replaceChildren(link)
}
