import { knownPeople, personName, dateYear } from "./people.js"

export function familyGraph(dataset) {
  const people = knownPeople(dataset)
  const byId = new Map(people.map(person => [String(person.id), person]))
  const edges = new Map()
  const add = (source, target, type) => {
    source = String(source); target = String(target)
    if (source === target || !byId.has(source) || !byId.has(target)) return
    if (type === "spouse" && source > target) [source, target] = [target, source]
    edges.set(`${type}:${source}:${target}`, {source, target, type})
  }
  for (const person of people) {
    const id = String(person.id)
    for (const parent of [person.rels?.father, person.rels?.mother, ...(person.rels?.parents || [])]) {
      if (parent != null) add(parent, id, "parent")
    }
    for (const child of person.rels?.children || []) add(id, child, "parent")
    for (const spouse of person.rels?.spouses || []) add(id, spouse, "spouse")
  }
  return {people, byId, edges: [...edges.values()]}
}

export function selectedBranch(graph, selectedId) {
  const parents = new Map(), children = new Map()
  for (const edge of graph.edges.filter(edge => edge.type === "parent")) {
    parents.set(edge.target, [...(parents.get(edge.target) || []), edge.source])
    children.set(edge.source, [...(children.get(edge.source) || []), edge.target])
  }
  const selected = String(selectedId)
  const branch = new Set(graph.byId.has(selected) ? [selected] : [])
  const trace = index => {
    const visited = new Set([selected]), queue = [selected]
    for (let i = 0; i < queue.length; i++) {
      for (const id of index.get(queue[i]) || []) {
        if (visited.has(id)) continue
        visited.add(id); branch.add(id); queue.push(id)
      }
    }
  }
  trace(parents); trace(children)
  const lineage = new Set(branch)
  for (const edge of graph.edges.filter(edge => edge.type === "spouse")) {
    if (lineage.has(edge.source)) branch.add(edge.target)
    if (lineage.has(edge.target)) branch.add(edge.source)
  }
  return branch
}

export function layoutPopulation(dataset) {
  const graph = familyGraph(dataset)
  const adjacency = new Map(graph.people.map(person => [String(person.id), new Set()]))
  for (const edge of graph.edges) {
    adjacency.get(edge.source).add(edge.target)
    adjacency.get(edge.target).add(edge.source)
  }
  const visited = new Set(), components = []
  const compare = (a, b) => {
    const pa = graph.byId.get(a), pb = graph.byId.get(b)
    return (Number(dateYear(pa.data.birthday || pa.study?.event_date?.value)) || 3000)
      - (Number(dateYear(pb.data.birthday || pb.study?.event_date?.value)) || 3000)
      || personName(pa).localeCompare(personName(pb), "fr") || a.localeCompare(b)
  }
  for (const id of [...graph.byId.keys()].sort(compare)) {
    if (visited.has(id)) continue
    const group = [id]; visited.add(id)
    for (let i = 0; i < group.length; i++) for (const neighbor of adjacency.get(group[i])) {
      if (!visited.has(neighbor)) {visited.add(neighbor); group.push(neighbor)}
    }
    components.push(group)
  }
  components.sort((a, b) => b.length - a.length || compare(a[0], b[0]))
  const nodes = [], groups = []
  let top = 50, maxWidth = 600
  const isolated = []
  for (const component of components) {
    if (component.length === 1) {isolated.push(component[0]); continue}
    const members = new Set(component)
    // Spouses share a generation band. Parent cycles remain drawable and never remove people.
    const roots = new Map(component.map(id => [id, id]))
    const root = id => {while (roots.get(id) !== id) id = roots.get(id); return id}
    for (const edge of graph.edges.filter(edge => edge.type === "spouse" && members.has(edge.source))) {
      roots.set(root(edge.target), root(edge.source))
    }
    const bands = new Map()
    for (const id of component) {const r = root(id); bands.set(r, [...(bands.get(r) || []), id])}
    const outgoing = new Map([...bands.keys()].map(id => [id, new Set()]))
    const indegree = new Map([...bands.keys()].map(id => [id, 0]))
    for (const edge of graph.edges.filter(edge => edge.type === "parent" && members.has(edge.source))) {
      const a = root(edge.source), b = root(edge.target)
      if (a !== b && !outgoing.get(a).has(b)) {outgoing.get(a).add(b); indegree.set(b, indegree.get(b) + 1)}
    }
    const levels = new Map([...bands.keys()].map(id => [id, 0]))
    const queue = [...bands.keys()].filter(id => indegree.get(id) === 0)
    for (let i = 0; i < queue.length; i++) for (const child of outgoing.get(queue[i])) {
      levels.set(child, Math.max(levels.get(child), levels.get(queue[i]) + 1))
      indegree.set(child, indegree.get(child) - 1)
      if (!indegree.get(child)) queue.push(child)
    }
    const rows = new Map()
    for (const [id, group] of bands) rows.set(levels.get(id), [...(rows.get(levels.get(id)) || []), group.sort(compare)])
    const groupTop = top
    let width = 0
    for (const [, families] of [...rows].sort((a, b) => a[0] - b[0])) {
      families.sort((a, b) => compare(a[0], b[0]))
      const row = families.flat()
      row.forEach((id, index) => nodes.push({id, person: graph.byId.get(id), x: 36 + (index % 16) * 218, y: top + Math.floor(index / 16) * 100}))
      width = Math.max(width, Math.min(16, row.length) * 218)
      top += Math.ceil(row.length / 16) * 100 + 30
    }
    groups.push({x: 16, y: groupTop - 34, width: width + 40, height: top - groupTop + 10, label: `Groupe familial · ${component.length} fiches`})
    maxWidth = Math.max(maxWidth, width + 60)
    top += 70
  }
  if (isolated.length) {
    const start = top
    isolated.sort(compare).forEach((id, index) => nodes.push({id, person: graph.byId.get(id), x: 36 + (index % 16) * 218, y: start + Math.floor(index / 16) * 100}))
    const width = Math.min(16, isolated.length) * 218
    top += Math.ceil(isolated.length / 16) * 100 + 30
    groups.push({x: 16, y: start - 34, width: width + 40, height: top - start + 10, label: `Fiches sans lien familial identifié · ${isolated.length}`})
    maxWidth = Math.max(maxWidth, width + 60)
  }
  // Pack groups in two dimensions so numerous small families do not make one very tall strip.
  const blocks = groups.map(group => ({group, members: nodes.filter(node => node.y >= group.y && node.y < group.y + group.height)}))
    .sort((a, b) => b.group.height - a.group.height || b.group.width - a.group.width)
  const columns = 36, heights = Array(columns).fill(36), cellWidth = 218
  maxWidth = 600; top = 0
  for (const {group, members} of blocks) {
    const span = Math.min(columns, Math.ceil((group.width + 24) / cellWidth))
    let best = 0, lowest = Infinity
    for (let column = 0; column <= columns - span; column++) {
      const height = Math.max(...heights.slice(column, column + span))
      if (height < lowest) {lowest = height; best = column}
    }
    const x = 16 + best * cellWidth, y = lowest
    const dx = x - group.x, dy = y - group.y
    for (const node of members) {node.x += dx; node.y += dy}
    group.x = x; group.y = y
    for (let column = best; column < best + span; column++) heights[column] = y + group.height + 40
    maxWidth = Math.max(maxWidth, x + group.width + 20); top = Math.max(top, y + group.height)
  }
  return {...graph, nodes, groups, width: maxWidth, height: top + 40}
}
