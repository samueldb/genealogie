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

// Project the desired centres onto a row without letting neighbouring families
// overlap. Pool overlapping blocks instead of pushing the whole row to the right.
function alignRow(row) {
  const pools = []
  let offset = 0
  for (const unit of row) {
    unit.offset = offset + unit.width / 2
    offset += unit.width + 48
    const pool = {sum: unit.goal - unit.offset, count: 1}
    while (pools.length) {
      const prev = pools.at(-1)
      if (prev.sum / prev.count <= pool.sum / pool.count) break
      pool.sum += prev.sum
      pool.count += prev.count
      pools.pop()
    }
    pools.push(pool)
  }
  let index = 0
  for (const pool of pools) {
    for (let i = 0; i < pool.count; i++) {
      const unit = row[index++]
      unit.x = unit.offset + pool.sum / pool.count
    }
  }
}

function placeFamilies(bands, levels, root, edges, compare) {
  const rows = new Map(), units = new Map()
  const spouses = new Map()
  for (const {source, target, type} of edges) {
    if (type !== "spouse") continue
    for (const [a, b] of [[source, target], [target, source]]) {
      if (!spouses.has(a)) spouses.set(a, [])
      spouses.get(a).push(b)
    }
  }
  for (const [id, members] of bands) {
    // Start at an end of the chain so a remarried person sits between partners.
    const remaining = new Set(members.sort(compare))
    const ids = []
    let current = members.findLast(key => spouses.get(key)?.length === 1)
    while (remaining.size) {
      current ??= remaining.values().next().value
      ids.push(current)
      remaining.delete(current)
      current = spouses.get(current)?.find(key => remaining.has(key))
    }
    const unit = {ids, parents: [], children: [], width: 192 + 212 * (ids.length - 1), x: 0}
    units.set(id, unit)
    const level = levels.get(id)
    if (!rows.has(level)) rows.set(level, [])
    rows.get(level).push(unit)
  }
  for (const {source, target, type} of edges) {
    if (type !== "parent") continue
    const parent = units.get(root(source)), child = units.get(root(target))
    parent.children.push({unit: child, from: source, to: target})
    child.parents.push({unit: parent, from: target, to: source})
  }
  const ordered = [...rows].sort(([a], [b]) => a - b).map(([, row]) => row)
  const offset = (unit, id) => (unit.ids.indexOf(id) - (unit.ids.length - 1) / 2) * 212
  const mean = values => values.reduce((a, b) => a + b, 0) / values.length
  // Alternate downward and upward sweeps. Order by the attached relatives
  // rather than by age across the entire generation.
  for (let pass = 0; pass < 9; pass++) {
    const down = pass % 2 === 0
    for (const row of down ? ordered : [...ordered].reverse()) {
      for (const unit of row) {
        const links = down ? unit.parents : unit.children
        const remoteX = link => link.unit.x + offset(link.unit, link.to)
        if (!links.length) {
          unit.goal = unit.order = unit.x
          continue
        }
        if (unit.ids.length > 1 && links.some(link => link.from !== links[0].from)) {
          const centre = mean(links.map(remoteX))
          const direction = links.reduce((sum, link) => sum + offset(unit, link.from) * (remoteX(link) - centre), 0)
          if (direction < 0) unit.ids.reverse()
        }
        unit.order = mean(links.map(remoteX))
        unit.goal = mean(links.map(link => remoteX(link) - offset(unit, link.from)))
      }
      row.sort((a, b) => a.order - b.order || compare(a.parents[0]?.from ?? a.ids[0], b.parents[0]?.from ?? b.ids[0]))
      alignRow(row)
    }
  }
  const left = Math.min(...[...units.values()].map(unit => unit.x - unit.width / 2))
  const positions = []
  for (const [level, row] of rows) for (const unit of row) {
    for (const id of unit.ids) positions.push({id, x: unit.x + offset(unit, id) - left - 96, y: level * 150})
  }
  return positions
}

// Only use a shared junction when the two parents are explicitly partners.
// A single parent or unrelated co-parents keep their own lines.
export function familyConnectors(model) {
  const byId = new Map(model.nodes.map(node => [node.id, node]))
  const parents = new Map(), partners = new Map(), paths = []
  for (const edge of model.edges) {
    if (edge.type === "parent") {
      if (!parents.has(edge.target)) parents.set(edge.target, [])
      parents.get(edge.target).push(edge.source)
      continue
    }
    const pair = [edge.source, edge.target]
    const [a, b] = pair.map(id => byId.get(id)).sort((a, b) => a.x - b.x)
    const y = a.y + 36
    const adjacent = Math.abs(b.x - a.x - 212) < 0.01
    const path = adjacent
      ? `M${a.x + 192},${y} H${b.x}`
      : `M${a.x + 96},${a.y} v-12 H${b.x + 96} v12`
    paths.push({ids: pair, type: "spouse", path})
    if (adjacent) partners.set(JSON.stringify(pair), {x: (a.x + b.x) / 2 + 96, y})
  }
  for (const [target, sources] of parents) {
    const child = byId.get(target)
    const joint = partners.get(JSON.stringify(sources.sort()))
    const origins = joint ? [sources] : sources.map(id => [id])
    for (const ids of origins) {
      const parent = byId.get(ids[0])
      const x = joint?.x ?? parent.x + 96
      const y = joint?.y ?? parent.y + 72
      const split = parent.y + 88, end = child.x + 96
      const mid = (split + child.y) / 2
      const path = `M${x},${y} V${split} C${x},${mid} ${end},${mid} ${end},${child.y}`
      paths.push({ids: [...ids, target], type: "parent", path})
    }
  }
  return paths
}

export function layoutPopulation(dataset, {includeIsolated = true, selectedId} = {}) {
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
    // Move shorter ancestral lines down to the generation above their children.
    for (const id of queue.length === bands.size ? queue.reverse() : []) {
      const children = [...outgoing.get(id)]
      if (children.length) levels.set(id, Math.min(...children.map(child => levels.get(child))) - 1)
    }
    const positions = placeFamilies(bands, levels, root, graph.edges.filter(edge => members.has(edge.source)), compare)
    const groupTop = top
    const width = Math.max(...positions.map(point => point.x)) + 192
    for (const {id, x, y} of positions) nodes.push({id, person: graph.byId.get(id), x: 36 + x, y: top + y})
    top += Math.max(...positions.map(point => point.y)) + 112
    groups.push({x: 16, y: groupTop - 34, width: width + 40, height: top - groupTop + 10, label: `Groupe familial · ${component.length} fiches`})
    maxWidth = Math.max(maxWidth, width + 60)
    top += 70
  }
  const isolatedCount = isolated.length
  const visibleIsolated = includeIsolated || !graph.edges.length
    ? isolated
    : isolated.filter(id => id === String(selectedId))
  if (visibleIsolated.length) {
    const start = top
    visibleIsolated.sort(compare).forEach((id, index) => nodes.push({id, person: graph.byId.get(id), x: 36 + (index % 16) * 218, y: start + Math.floor(index / 16) * 100}))
    const width = Math.min(16, visibleIsolated.length) * 218
    top += Math.ceil(visibleIsolated.length / 16) * 100 + 30
    groups.push({x: 16, y: start - 34, width: width + 40, height: top - start + 10, label: `Fiches sans lien familial identifié · ${visibleIsolated.length}`})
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
  return {...graph, nodes, groups, isolatedCount, includeIsolated, isolatedSelection: includeIsolated || !graph.edges.length ? null : visibleIsolated[0], width: maxWidth, height: top + 40}
}
