import { familyConnectors, layoutPopulation, selectedBranch } from "./global-tree-model.js"
import { personName, lifeDates } from "./people.js"
import { hypotheses, OPEN_STATUSES } from "./research-state.js"

const NS = "http://www.w3.org/2000/svg"
const svgNode = (tag, attrs = {}, text = "") => {
  const element = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
  if (text) element.textContent = text
  return element
}

export function setupGlobalTree({container, getData, getSelectedId, getCases = () => [], workshop = false, onSelect}) {
  if (!container) return null
  container.innerHTML = `
    <div class="global-toolbar">
      <div><strong>${workshop ? "Toute la population" : "Arbre global"}</strong><p data-global-count></p></div>
      <div class="global-zoom">
        <button type="button" data-action="focus">Recentrer</button>
        <button type="button" data-action="fit">Tout voir</button>
        <button type="button" data-action="minus" aria-label="Dézoomer">−</button>
        <button type="button" data-action="plus" aria-label="Zoomer">+</button>
      </div>
    </div>
    <div class="global-legend">
      <span class="legend-branch">━ Ascendants, descendants et conjoints</span>
      ${workshop ? '<span class="legend-doubt">┄ Rapprochements à vérifier · ? Doute ou identité provisoire</span>' : '<label hidden><input type="checkbox" data-isolated> <span></span></label>'}
    </div>
    <div class="global-stage"><svg role="group" aria-label="Arbre généalogique"></svg></div>
    <p class="global-caption">Glissez pour parcourir l’arbre. Utilisez la molette ou deux doigts pour zoomer.</p>`
  const toggle = container.querySelector("[data-isolated]")
  toggle?.addEventListener("change", () => {update(); fit()})
  const svg = container.querySelector("svg"), viewport = svgNode("g")
  svg.append(viewport)
  const nodeElements = new Map(), edgeElements = []
  let model = null, signature = "", transform = {x: 0, y: 0, k: 1}, initialized = false
  let framing = "fit", lastSize = {width: 0, height: 0}
  const apply = () => viewport.setAttribute("transform", `translate(${transform.x},${transform.y}) scale(${transform.k})`)
  const dimensions = () => ({width: svg.clientWidth || 900, height: svg.clientHeight || 600})
  const zoom = (factor, point) => {
    framing = "manual"
    const {width, height} = dimensions()
    const at = point || {x: width / 2, y: height / 2}
    const k = Math.max(0.025, Math.min(3, transform.k * factor)), ratio = k / transform.k
    transform = {x: at.x - (at.x - transform.x) * ratio, y: at.y - (at.y - transform.y) * ratio, k}
    apply()
  }
  const fit = () => {
    if (!model) return
    const {width, height} = dimensions()
    const k = Math.min((width - 32) / model.width, (height - 32) / model.height, 1)
    transform = {x: (width - model.width * k) / 2, y: (height - model.height * k) / 2, k}
    apply(); initialized = true; framing = "fit"
  }
  const focus = (id = getSelectedId()) => {
    const node = model?.nodes.find(node => node.id === String(id))
    if (!node) return fit()
    const {width, height} = dimensions()
    const partners = model.edges.filter(edge => edge.type === "spouse" && (edge.source === node.id || edge.target === node.id))
    const pair = partners.length === 1 ? partners[0] : null
    const partner = pair && model.nodes.find(other => other.id === (pair.source === node.id ? pair.target : pair.source))
    const together = partner && Math.abs(partner.x - node.x) <= 213 && width >= 320
    const centre = together ? (node.x + partner.x) / 2 : node.x
    let k = Math.max(0.1, Math.min(1.05, (width - 20) / (together ? 404 : 192)))
    let shift = 0
    // Include the immediate family when it fits without shrinking the text
    // or moving the selected couple too far from the centre.
    if (width >= 768) {
      const relatives = new Set([node.id])
      for (const edge of model.edges) {
        if (edge.source === node.id) relatives.add(edge.target)
        if (edge.target === node.id) relatives.add(edge.source)
      }
      const xs = model.nodes.filter(other => relatives.has(other.id)).map(other => other.x)
      const left = Math.min(...xs), right = Math.max(...xs)
      const scale = (width - 40) / (right - left + 192)
      if (scale >= 0.92) {
        k = Math.min(k, scale, (width * 0.7 - 20) / (Math.max(centre - left, right - centre) + 96))
        k = Math.max(0.92, k)
        const slack = (width - 40) / (2 * k) - 96
        const goal = Math.max(right - slack, Math.min(centre, left + slack))
        shift = Math.min(width / 5, Math.max(-width / 5, (goal - centre) * k))
      }
    }
    transform = {x: width / 2 - (centre + 96) * k - shift, y: height / 2 - (node.y + 36) * k, k}
    apply(); initialized = true; framing = "focus"
  }
  function update({center = false} = {}) {
    const dataset = getData()
    const selected = String(getSelectedId())
    const includeIsolated = workshop || toggle.checked
    const nextSignature = JSON.stringify(dataset.map(person => [person.id, person.rels, person.data["first name"], person.data["last name"], person.data.birthday, person.data.lastday]))
    const changeIsolated = !includeIsolated && model?.edges.length &&
      (!nodeElements.has(selected) || model.isolatedSelection && model.isolatedSelection !== selected)
    if (signature !== nextSignature || model?.includeIsolated !== includeIsolated || changeIsolated) {
      signature = nextSignature
      model = layoutPopulation(dataset, {includeIsolated, selectedId: selected})
      if (toggle) {
        toggle.parentElement.hidden = !model.isolatedCount || !model.edges.length
        toggle.nextElementSibling.textContent = `Inclure les fiches isolées (${model.isolatedCount})`
      }
      nodeElements.clear(); edgeElements.length = 0; viewport.replaceChildren()
      for (const group of model.groups) {
        viewport.append(svgNode("rect", {x: group.x, y: group.y, width: group.width, height: group.height, rx: 18, class: "global-group"}), svgNode("text", {x: group.x + 14, y: group.y + 23, class: "global-group-label"}, group.label))
      }
      for (const edge of familyConnectors(model)) {
        const line = svgNode("path", {d: edge.path, class: `global-edge ${edge.type}`})
        viewport.append(line)
        edgeElements.push({edge, element: line})
      }
      const hypothesisLayer = svgNode("g", {class: "global-hypotheses"})
      viewport.append(hypothesisLayer)
      for (const node of model.nodes) {
        const g = svgNode("g", {transform: `translate(${node.x},${node.y})`, class: "global-person", tabindex: "0", role: "button", "data-person-id": node.id, "aria-label": personName(node.person)})
        g.append(svgNode("rect", {width: 192, height: 72, rx: 10}), svgNode("text", {x: 12, y: 23, class: "global-first"}, String(node.person.data["first name"] || "?").slice(0, 23)), svgNode("text", {x: 12, y: 41, class: "global-last"}, String(node.person.data["last name"] || "?").slice(0, 23)), svgNode("text", {x: 12, y: 59, class: "global-dates"}, lifeDates(node.person).replace(" · fiche provisoire", "").slice(0, 33)), svgNode("text", {x: 175, y: 17, class: "global-doubt"}, "?"), svgNode("title"))
        g.addEventListener("focus", () => {
          if (g.matches(":focus-visible")) focus(node.id)
        })
        g.addEventListener("click", () => onSelect(node.person.id))
        g.addEventListener("keydown", event => {if (["Enter", " "].includes(event.key)) {event.preventDefault(); onSelect(node.person.id)}})
        nodeElements.set(node.id, g); viewport.append(g)
      }
      initialized = false
    }
    const cases = getCases(), branch = selectedBranch(model, selected)
    const byId = new Map(model.nodes.map(node => [node.id, node]))
    const questionsById = new Map()
    for (const item of cases) for (const id of item.people) {
      if (!questionsById.has(id)) questionsById.set(id, [])
      questionsById.get(id).push(item)
    }
    const layer = viewport.querySelector(".global-hypotheses")
    layer.replaceChildren()
    for (const edge of workshop ? hypotheses(cases, new Set(byId.keys())) : []) {
      const a = byId.get(edge.source), b = byId.get(edge.target)
      const line = svgNode("path", {d: `M${a.x + 96},${a.y + 36} Q${(a.x + b.x) / 2 + 160},${(a.y + b.y) / 2} ${b.x + 96},${b.y + 36}`, class: `global-hypothesis ${edge.status === "meme_personne" ? "retained" : ""}`})
      line.append(svgNode("title", {}, `${edge.title} · hypothèse, sans modification des filiations`)); layer.append(line)
    }
    for (const node of model.nodes) {
      const element = nodeElements.get(node.id)
      const questions = questionsById.get(node.id) || []
      const open = questions.filter(item => OPEN_STATUSES.has(item.status))
      const provisional = Boolean(node.person.study && !node.person.study.reference)
      element.classList.toggle("is-selected", node.id === selected)
      element.classList.toggle("is-branch", branch.has(node.id))
      element.classList.toggle("is-background", branch.size > 0 && !branch.has(node.id))
      element.classList.toggle("has-doubt", workshop && (open.length > 0 || provisional))
      const marker = element.querySelector(".global-doubt")
      const pending = !workshop && open.some(item => item.kind === "identity")
      marker.textContent = workshop ? "?" : pending ? "*" : ""
      marker.classList.toggle("identity-marker", pending)
      element.setAttribute("aria-label", personName(node.person) + (pending ? " · rapprochement à vérifier dans l’atelier" : ""))
      const details = workshop ? questions.map(item => `${item.title} · ${item.note || item.detail}`) : []
      element.querySelector("title").textContent = [personName(node.person), lifeDates(node.person), pending && "Rapprochement à vérifier dans l’atelier", ...details].filter(Boolean).join("\n")
      element.setAttribute("aria-pressed", String(node.id === selected))
    }
    for (const {edge, element} of edgeElements) element.classList.toggle("is-branch", edge.ids.every(id => branch.has(id)))
    const count = `${model.nodes.length} fiches affichées · ${branch.size} dans la branche`
    container.querySelector("[data-global-count]").textContent = workshop
      ? `${count} · ${cases.filter(item => OPEN_STATUSES.has(item.status)).length} dossiers ouverts`
      : count
    if (center || (!initialized && !workshop)) focus()
    else if (!initialized) fit()
  }
  container.querySelector('[data-action="fit"]').addEventListener("click", fit)
  container.querySelector('[data-action="focus"]').addEventListener("click", () => focus())
  container.querySelector('[data-action="plus"]').addEventListener("click", () => zoom(1.3))
  container.querySelector('[data-action="minus"]').addEventListener("click", () => zoom(1 / 1.3))
  svg.addEventListener("wheel", event => {event.preventDefault(); const rect = svg.getBoundingClientRect(); zoom(Math.exp(-event.deltaY * 0.0015), {x: event.clientX - rect.left, y: event.clientY - rect.top})}, {passive: false})
  const pointers = new Map()
  let gesture = null, moved = false
  const snapshot = () => {
    const points = [...pointers.values()]
    return {x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length, distance: points.length > 1 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0}
  }
  svg.addEventListener("pointerdown", event => {
    if (event.button !== 0) return
    pointers.set(event.pointerId, {x: event.clientX, y: event.clientY}); gesture = snapshot(); moved = false
    if (!event.target.closest(".global-person")) svg.setPointerCapture(event.pointerId)
  })
  svg.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, {x: event.clientX, y: event.clientY})
    const next = snapshot()
    if (gesture.distance && next.distance) {const rect = svg.getBoundingClientRect(); zoom(next.distance / gesture.distance, {x: next.x - rect.left, y: next.y - rect.top})}
    const dx = next.x - gesture.x, dy = next.y - gesture.y
    if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
    if (moved) framing = "manual"
    transform.x += dx; transform.y += dy; gesture = next; apply()
  })
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) svg.addEventListener(name, event => {pointers.delete(event.pointerId); gesture = pointers.size ? snapshot() : null})
  svg.addEventListener("click", event => {if (moved) {event.stopImmediatePropagation(); moved = false}}, true)
  const resize = () => {
    const size = dimensions()
    if (size.width === lastSize.width && size.height === lastSize.height) return
    if (framing === "fit") fit()
    else if (framing === "focus") focus()
    else if (lastSize.width) {transform.x += (size.width - lastSize.width) / 2; transform.y += (size.height - lastSize.height) / 2; apply()}
    lastSize = size
  }
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(resize).observe(svg)
  return {update, fit, focus, refreshSize: () => {if (!initialized) update()}}
}
