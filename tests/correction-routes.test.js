const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../scripts/serve');
const { createRequire } = require('node:module');

const fixture = () => ({
  'site/data/principal.json': [{id: 42, data: {birthday: '1900', avatar: 'portrait'}, rels: {father: 43}}, {id: 43, data: {}}],
  'site/data/racine.json': [{id: 42, data: {birthday: '1901'}}, {id: 43, data: {}}],
  'site/data/research-notes.json': {version: 1, revision: 0, entries: []}
});
const change = {field: 'birthday', value: '01/02/1902', targets: ['principal', 'racine'],
  before: {principal: '1900', racine: '1901'}};
const payload = {personId: '42', caseId: 'case-1', reason: 'Lecture directe', source: 'Acte n° 1', changes: [change]};

async function setup(t) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'genealogie-corrections-'));
  t.after(() => fs.rm(rootDir, {recursive: true, force: true}));
  await fs.mkdir(path.join(rootDir, 'site/data'), {recursive: true});
  for (const [file, value] of Object.entries(fixture())) {
    await fs.writeFile(path.join(rootDir, file), JSON.stringify(value));
  }
  const server = createServer({rootDir});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const post = (body, route = 'research-corrections') => fetch(base + route, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  const read = async () => (await fetch(base + 'research-corrections?personId=42')).json();
  const snapshot = async () => Object.fromEntries(await Promise.all(Object.keys(fixture())
    .map(async file => [file, JSON.parse(await fs.readFile(path.join(rootDir, file), 'utf8'))])));
  return {post, read, snapshot};
}

test('two-tree edit and undo preserve independent values, unrelated fields and notes', async t => {
  const {post, read, snapshot} = await setup(t);
  const initial = await read();
  assert.equal(initial.principal.birthday, '1900');
  assert.equal(initial.racine.birthday, '1901');
  assert(!('avatar' in initial.principal));
  const address = {field: 'address', value: 'Saint-Marcel', targets: ['principal'], before: {principal: null}};
  const edit = await post({...payload, changes: [change, address]});
  assert.equal(edit.status, 200);
  const {correction, principal, racine} = await edit.json();
  assert.equal(principal.address, address.value);
  assert.equal(racine.address, null);
  assert.equal(principal.birthday, change.value);
  assert.equal(racine.birthday, change.value);
  const entry = {id: 'case-1', status: 'resolu', kind: 'date', people: ['42'], title: 'Date', note: 'Vérifiée'};
  assert.equal((await post({entry, expectedRevision: 0}, 'research-notes')).status, 200);
  assert.deepEqual((await read()).corrections, [correction]);
  const undo = {personId: '42', undoId: correction.id};
  assert.equal((await post(undo)).status, 200);
  assert.equal((await post(undo)).status, 409);
  const files = await snapshot();
  for (const tree of ['principal', 'racine']) {
    const file = 'site/data/' + tree + '.json';
    assert.deepEqual(files[file], fixture()[file]);
  }
  assert.equal(files['site/data/research-notes.json'].entries[0].note, entry.note);
  assert.equal((await read()).corrections[1].undoId, correction.id);
});

test('rejects invalid changes and conflicting second destination without writing anything', async t => {
  const {post, snapshot} = await setup(t);
  for (const invalid of [{field: 'rels'}, {field: 'last name', value: '<b>Test</b>'}, {targets: ['montfort']}, {value: '31/04/1920'}, {value: '29/02/1900'},
    {value: ' '}, {value: '1900-02-01'}, {field: 'lastday', value: '1899', before: {principal:null,racine:null}}]) {
    assert.equal((await post({...payload, changes: [{...change, ...invalid}]})).status, 400);
  }
  assert.equal((await post({...payload, changes: [{...change, before: {principal:'1900', racine:'1910'}}]})).status, 409);
  assert.deepEqual(await snapshot(), fixture());
});

test('competing requests cannot overwrite a correction and stale undo is refused', async t => {
  const {post, read} = await setup(t);
  const results = await Promise.all([post(payload), post(payload)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const {corrections} = await read();
  const later = {...change, value: '1903', targets: ['racine'], before: {racine: change.value}};
  assert.equal((await post({...payload, changes: [later]})).status, 200);
  assert.equal((await post({personId:'42', undoId: corrections[0].id})).status, 409);
  assert.equal((await read()).racine.birthday, '1903');
  assert.equal((await read()).principal.birthday, change.value);
});

test('failed journal rename rolls both trees back', async t => {
  const {post, snapshot} = await setup(t);
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to.endsWith('research-notes.json')) throw new Error('test journal failure');
    return rename(from, to);
  });
  t.mock.method(console, 'error', () => {});
  assert.equal((await post(payload)).status, 500);
  assert.deepEqual(await snapshot(), fixture());
});

test('GitHub API pins all reads to one revision and commits two trees with their audit entry once', async () => {
  const filename = path.resolve(__dirname, '../backend/server.js');
  const handlers = {}, files = fixture(), commits = [], refs = [];
  const app = {use(){}, options(){}, listen(){},
    post(route, ...items) {if (route === '/api/research-corrections') handlers.POST = items;},
    get(route, ...items) {if (route === '/api/research-corrections') handlers.GET = items;}
  };
  class Octokit {
    constructor() {
      this.repos = {getContent: async ({ref, path: file}) => {
        assert.equal(ref, 'commit-1');
        return {data: {type:'file', encoding:'utf-8', content:JSON.stringify(files[file])}};
      }};
      this.git = {
        getRef: async () => ({data:{object:{sha:'commit-1'}}}),
        getCommit: async () => ({data:{tree:{sha:'base-tree'}}}),
        createTree: async ({tree, base_tree}) => {
          assert.equal(base_tree, 'base-tree');
          assert.deepEqual(Array.from(tree, item => item.path), Object.keys(files));
          for (const item of tree) files[item.path] = JSON.parse(item.content);
          return {data:{sha:'tree-2'}};
        },
        createCommit: async args => { commits.push(args); return {data:{sha:'commit-2'}}; },
        updateRef: async args => { refs.push(args); }
      };
    }
  }
  vm.runInNewContext(await fs.readFile(filename,'utf8'), {
    __dirname:path.dirname(filename), Buffer, console,
    process:{env:{GITHUB_TOKEN:'test', GITHUB_OWNER:'test', GITHUB_REPO:'test', API_AUTH_TOKEN:'test'}},
    require(name) {
      if (name === 'express') return Object.assign(() => app, {json: () => () => {}});
      if (name === '@octokit/rest') return {Octokit};
      if (name === 'dotenv') return {config() {}};
      return createRequire(filename)(name);
    }
  });
  async function request(method, key = 'test') {
    const [authorize, handle] = handlers[method];
    const req = {method, header: () => key, query: {personId: '42'}, body: payload};
    const res = {code:200, set(){return this;}, status(value){this.code=value;return this;}, json(result){this.body=result;}};
    await authorize(req,res,() => handle(req,res));
    return res;
  }
  assert.equal((await request('POST', 'wrong')).code, 401);
  assert.equal((await request('GET', 'wrong')).code, 401);
  assert.equal((await request('GET')).body.principal.birthday, '1900');
  assert.equal((await request('POST')).body.commit, 'commit-2');
  assert.equal((await request('POST')).code, 409);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].parents[0], 'commit-1');
  assert.equal(refs.length, 1);
  assert.equal(refs[0].force, false);
  assert.equal(files['site/data/principal.json'][0].data.birthday, change.value);
  assert.equal(files['site/data/racine.json'][0].data.birthday, change.value);
  assert.equal(files['site/data/research-notes.json'].corrections.length, 1);
});

test('undo rejects a later edit even if its value matches, and refuses impossible chronologies', async t => {
  const {post, read} = await setup(t);
  const first = await (await post(payload)).json();
  const undo = {personId: '42', undoId: first.correction.id};
  for (const [prev, value] of [[change.value, '1903'], ['1903', change.value]]) {
    assert.equal((await post({...payload, changes: [{...change, value, before:{principal:prev, racine:prev}}]})).status, 200);
  }
  assert.equal((await post(undo)).status, 409);
  for (const item of (await read()).corrections.slice(1).reverse()) {
    assert.equal((await post({personId:'42', undoId:item.id})).status, 200);
  }
  const earlier = await (await post({...payload, changes:[{...change, value:'1880', before:{principal:change.value, racine:change.value}}]})).json();
  const wedding = {field:'weddingday', value:'1900', before:{principal:null}, targets:['principal']};
  assert.equal((await post({...payload, changes:[wedding]})).status, 200);
  assert.equal((await post({personId:'42', undoId:earlier.correction.id})).status, 409);
  assert.equal((await read()).principal.birthday, '1880');
});

test('the tree editor cannot overwrite a correction from a stale snapshot', async t => {
  const { post, snapshot } = await setup(t);
  const old = (await snapshot())['site/data/principal.json'];
  const baseVersion = require('node:crypto').createHash('sha256').update(JSON.stringify(old)).digest('hex');
  assert.equal((await post({source: 'principal', data: old, baseVersion}, 'family-data')).status, 200);
  assert.equal((await post(payload)).status, 200);
  assert.equal((await post({source: 'principal', data: old, baseVersion}, 'family-data')).status, 409);
  assert.equal((await snapshot())['site/data/principal.json'][0].data.birthday, change.value);
});
