const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { updateJournal } = require('../backend/research-journal');
const { createServer } = require('../scripts/serve');
const ROOT = path.resolve(__dirname, '..');
const dataUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const modules = (async () => {
  const people = dataUrl(await fs.readFile(path.join(ROOT, 'site/scripts/people.js'), 'utf8'));
  const graph = await import(dataUrl((await fs.readFile(path.join(ROOT, 'site/scripts/global-tree-model.js'), 'utf8')).replace('"./people.js"', JSON.stringify(people))));
  const state = await import(dataUrl(await fs.readFile(path.join(ROOT, 'site/scripts/research-state.js'), 'utf8')));
  return { ...graph, ...state };
})();
const person = (id, rels = {}) => ({ id, rels, data: {'first name': id, 'last name': 'Test', birthday: ''} });
const entry = (id, note = 'Pièce à vérifier') => ({ id, title: 'Doute sur la date', kind: 'date', people: ['77'], status: 'en_cours', note });
const blank = () => ({version: 1, revision: 0, entries: []});

test('global layout includes disconnected people exactly once and handles parent cycles', async () => {
  const { layoutPopulation } = await modules;
  const dataset = [person('a', {children: ['b']}), person('b', {father: 'a'}), person('isolated'), person('x', {father: 'y'}), person('y', {father: 'x'})];
  const before = JSON.stringify(dataset);
  const graph = layoutPopulation(dataset);
  assert.equal(graph.nodes.length, dataset.length);
  assert.equal(new Set(graph.nodes.map(node => node.id)).size, dataset.length);
  assert(graph.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y)));
  assert.equal(JSON.stringify(dataset), before);
  assert.deepEqual(layoutPopulation(dataset).nodes.map(({id,x,y}) => [id,x,y]), graph.nodes.map(({id,x,y}) => [id,x,y]));
});

test('selected lineage does not remove collaterals, isolated people or hypothetical identities', async () => {
  const { familyGraph, selectedBranch, hypotheses } = await modules;
  const graph = familyGraph([person('parent'), person('chosen', {father: 'parent'}), person('sibling', {father: 'parent'}), person('child', {father: 'chosen'}), person('other')]);
  assert.deepEqual([...selectedBranch(graph, 'chosen')].sort(), ['child','chosen','parent']);
  assert.equal(graph.people.length, 5);
  const cases = [{id:'candidate',kind:'identity',people:['chosen','other'],status:'a_etudier',title:'Doute'}];
  assert.equal(hypotheses(cases, new Set(graph.byId.keys())).length, 1);
  assert.equal(graph.edges.length, 3);
  assert.equal(hypotheses([{...cases[0],status:'distinctes'}], new Set(graph.byId.keys())).length, 0);
});

test('the complete compilation retains every DB person and only valid investigation references', async () => {
  const { layoutPopulation } = await modules;
  const db = JSON.parse(await fs.readFile(path.join(ROOT,'site/data/principal.json')));
  const dataset = JSON.parse(await fs.readFile(path.join(ROOT,'site/data/montfort.json')));
  const cases = JSON.parse(await fs.readFile(path.join(ROOT,'site/data/research-cases.json'))).cases;
  const ids = new Set(dataset.map(person => String(person.id)));
  assert(db.every(person => ids.has(String(person.id))));
  assert(cases.every(item => item.people.length && item.people.every(id => ids.has(id))));
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length);
  assert.equal(layoutPopulation(dataset).nodes.length, dataset.length);
});

test('journal updates preserve history, reject stale writes and leave unrelated cases intact', () => {
  const first = updateJournal(blank(), {entry: entry('first'), expectedRevision: 0});
  const other = updateJournal(first.journal, {entry: entry('other'), expectedRevision: 0});
  const updated = updateJournal(other.journal, {entry: {...entry('first', 'Acte contrôlé'), status:'resolu'}, expectedRevision: 1});
  assert.equal(updated.journal.entries.length, 2);
  assert.equal(updated.entry.revision, 2);
  assert.equal(updated.entry.history[0].note, 'Pièce à vérifier');
  assert.throws(() => updateJournal(updated.journal, {entry: entry('first','Écrasement'), expectedRevision: 1}), error => error.status === 409 && error.current.revision === 2);
  assert.throws(() => updateJournal(blank(), {entry: {...entry('bad'), status:'nonsense'}, expectedRevision:0}), error => error.status === 400);
});

test('browser notes survive reload and conflicting imports are rejected before any mutation', async () => {
  const { createResearchStore } = await modules;
  let saved;
  const storage = {getItem: () => saved || null, setItem: (_key, value) => {saved = value;}};
  const store = createResearchStore({storage});
  await store.save(entry('manual'));
  const reloaded = createResearchStore({storage});
  assert.equal(reloaded.cases()[0].note, 'Pièce à vérifier');
  const before = JSON.stringify(reloaded.journal());
  await assert.rejects(reloaded.importJournal({version:1, entries:[entry('new'), entry('manual','Conflit')]}), /autre note/);
  assert.equal(JSON.stringify(reloaded.journal()), before);
});

test('local notes API serializes parallel edits and refuses stale overwrite without touching trees', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'genealogie-research-'));
  t.after(() => fs.rm(rootDir, {recursive:true,force:true}));
  await fs.mkdir(path.join(rootDir,'site/data'), {recursive:true});
  await fs.writeFile(path.join(rootDir,'site/data/research-notes.json'), JSON.stringify(blank()));
  await fs.writeFile(path.join(rootDir,'site/data/principal.json'), '[{"id":"original"}]');
  const server = createServer({rootDir});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const url = `http://127.0.0.1:${server.address().port}/api/research-notes`;
  const post = value => fetch(url, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  const responses = await Promise.all([post({entry:entry('a'),expectedRevision:0}),post({entry:entry('b'),expectedRevision:0})]);
  assert(responses.every(response => response.ok));
  assert.equal((await (await fetch(url)).json()).entries.length,2);
  assert.equal((await post({entry:entry('a','Stale'),expectedRevision:0})).status,409);
  const saved = await (await post({entry:entry('a','Contrôlé'),expectedRevision:1})).json();
  assert.equal(saved.entry.history.length,1);
  assert.equal(await fs.readFile(path.join(rootDir,'site/data/principal.json'),'utf8'),'[{"id":"original"}]');
});

test('GitHub journal route writes only the journal, preserves cases and rejects stale revisions', async () => {
  const vm = require('node:vm');
  const code = await fs.readFile(path.join(ROOT,'backend/server.js'),'utf8');
  const handlers = new Map(), writes = [];
  let journal = blank();
  const app = {use(){},options(){},get(){},listen(){},post(route,...items){handlers.set(route,items.at(-1));}};
  const express = Object.assign(()=>app,{json:()=>()=>{}});
  class Octokit {
    constructor(){
      this.repos = {getContent: async args => {assert.equal(args.path,'site/data/research-notes.json');return {data:{type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(journal)).toString('base64')}};}};
      this.git = {
        getRef:async()=>({data:{object:{sha:'head'}}}),getCommit:async()=>({data:{tree:{sha:'tree'}}}),
        createTree:async args=>{assert.equal(args.tree.length,1);assert.equal(args.tree[0].path,'site/data/research-notes.json');writes.push(args.tree[0]);journal=JSON.parse(args.tree[0].content);return {data:{sha:'next-tree'}};},
        createCommit:async()=>({data:{sha:'next-commit'}}),updateRef:async args=>{assert.equal(args.force,false);}
      };
    }
  }
  vm.runInNewContext(code,{
    __dirname:path.join(ROOT,'backend'),Buffer,console,
    process:{env:{GITHUB_TOKEN:'test',GITHUB_OWNER:'test',GITHUB_REPO:'test'}},
    require(name){if(name==='express')return express;if(name==='@octokit/rest')return {Octokit};if(name==='dotenv')return {config(){}};if(name==='./data-sources')return require('../backend/data-sources');if(name==='./research-journal')return require('../backend/research-journal');return require(name);}
  });
  const save = async payload => {let status=200,result;await handlers.get('/api/research-notes')({body:payload},{status(value){status=value;return this;},json(value){result=value;}});return {status,result};};
  assert.equal((await save({entry:entry('case-a'),expectedRevision:0})).status,200);
  assert.equal((await save({entry:entry('case-b'),expectedRevision:0})).status,200);
  assert.equal(journal.entries.length,2);
  assert.equal((await save({entry:entry('case-a','Stale'),expectedRevision:0})).status,409);
  assert.equal(writes.length,2);
});

test('reading view keeps one-sided relationships and reveals isolated search results', async () => {
  const { layoutPopulation } = await modules;
  const data = [person('a', {children: ['b']}), person('b'), person('c'), person('d')];
  const visible = (source, selectedId) => layoutPopulation(source, {includeIsolated: false, selectedId});
  const tree = visible(data, 'a');
  assert.equal(tree.isolatedCount, 2);
  assert.deepEqual(tree.nodes.map(n => n.id).sort(), ['a', 'b']);
  assert.deepEqual(visible(data, 'd').nodes.map(n => n.id).sort(), ['a', 'b', 'd']);
  assert.equal(visible(data.slice(2), 'c').nodes.length, 2);
  assert.equal(layoutPopulation(data).nodes.length, 4);
});

test('wide generations stay aligned and siblings stay together regardless of birth order', async () => {
  const { layoutPopulation, familyConnectors } = await modules;
  const data = [person('A', {spouses: ['B']}), person('B'), person('C', {spouses: ['D']}), person('D')];
  for (let i = 0; i < 24; i++) {
    const child = person(String(i), i % 2 ? {father: 'A', mother: 'B'} : {father: 'C', mother: 'D'});
    child.data.birthday = String(1900 + i);
    data.push(child);
  }
  const graph = layoutPopulation(data);
  const children = graph.nodes.filter(n => n.person.rels.father).sort((a, b) => a.x - b.x);
  assert.equal(new Set(children.map(n => n.y)).size, 1);
  assert.equal(new Set(children.slice(0, 12).map(n => n.person.rels.father)).size, 1);
  assert.equal(familyConnectors(graph).filter(e => e.ids.length === 3).length, 24);
});

test('remarriages use separate junctions and co-parents do not imply marriage', async () => {
  const { layoutPopulation, familyConnectors } = await modules;
  const graph = layoutPopulation([person('b', {spouses: ['a','c']}), person('a'), person('c'),
    person('d', {father:'b', mother:'a'}), person('e', {father:'b', mother:'c'}),
    person('f', {father:'a', mother:'c'})]);
  const x = id => graph.nodes.find(n => n.id === id).x;
  assert.equal((x('a') + x('c')) / 2, x('b'));
  const paths = familyConnectors(graph).filter(e => e.type === 'parent');
  assert.equal(paths.filter(e => e.ids.includes('f')).length, 2);
  assert.equal(new Set(paths.filter(e => e.ids.length === 3).map(e => e.path.split('V')[0])).size, 2);
});

test('Montfort keeps every generation aligned, every couple adjacent and all cards separate', async () => {
  const { layoutPopulation, familyConnectors } = await modules;
  const data = JSON.parse(await fs.readFile(path.join(ROOT, 'site/data/montfort.json')));
  const graph = layoutPopulation(data);
  const cards = new Map(graph.nodes.map(n => [n.id, n]));
  const paths = familyConnectors(graph);
  for (const {source, target, type} of graph.edges) {
    const a = cards.get(source), b = cards.get(target);
    assert.equal(b.y - a.y, type === 'spouse' ? 0 : 150);
    if (type === 'spouse') assert(Math.abs(a.x - b.x) < 218);
    assert(paths.some(p => p.type === type && p.ids.includes(source) && p.ids.includes(target)));
  }
  for (const [i, a] of graph.nodes.entries()) {
    assert(!graph.nodes.slice(i + 1).some(b => Math.abs(a.x - b.x) < 192 && Math.abs(a.y - b.y) < 72));
  }
});
