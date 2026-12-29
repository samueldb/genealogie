const http = require('http');
const { randomUUID } = require('node:crypto');
const { processCorrections, CorrectionError, checkTreeVersion } = require('../backend/research-corrections');
const fs = require('fs');
const path = require('path');
const { normalizeSourceId, parseDataSources, isReadOnlySource } = require('../backend/data-sources');
const { JOURNAL_PATH, updateJournal } = require('../backend/research-journal');

const ROOT_DIR = path.resolve(__dirname, '..');
const MAX_BODY_SIZE = 5 * 1024 * 1024;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

// Stage beside each destination for same-filesystem renames. Backups and
// staged files are hidden from the static server. Restore on partial failure.
async function replaceFiles(rootDir, writes) {
  const staged = [];
  try {
    for (const {path: relative, data} of writes) {
      const file = path.join(rootDir, relative);
      const temp = path.join(path.dirname(file), '.' + randomUUID());
      const backup = temp + '.bak';
      staged.push({file, temp, backup});
      await fs.promises.copyFile(file, backup);
      await fs.promises.writeFile(temp, JSON.stringify(data, null, 2) + '\n');
    }
    for (const item of staged) {
      await fs.promises.rename(item.temp, item.file);
      item.published = true;
    }
  } catch (error) {
    for (const item of staged.filter(item => item.published)) {
      try { await fs.promises.rename(item.backup, item.file); }
      catch (restoreError) {
        item.keepBackup = true;
        console.error('Échec de restauration, sauvegarde conservée', item.backup, restoreError.code);
      }
    }
    throw error;
  } finally {
    await Promise.allSettled(staged.flatMap(item => item.keepBackup ? [item.temp] : [item.temp, item.backup])
      .map(file => fs.promises.unlink(file)));
  }
}

async function parseBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new CorrectionError('Requête trop volumineuse.', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new CorrectionError('JSON invalide.'); }
}

function createServer({ rootDir = ROOT_DIR } = {}) {
  const siteDir = path.join(rootDir, 'site');
  const sources = parseDataSources(process.env.DATA_SOURCES,
    (process.env.TARGET_DATA_FILES || '').split(',').filter(Boolean));
  const defaultSourceId = normalizeSourceId(process.env.DEFAULT_DATA_SOURCE) || sources[0]?.id;
  if (!sources.length || !sources.some(source => source.id === defaultSourceId)) {
    throw new Error('Invalid data source configuration.');
  }
  let queue = Promise.resolve();
  function serialized(action) {
    const operation = queue.then(action);
    queue = operation.catch(() => {});
    return operation;
  }
  const read = async file => JSON.parse(await fs.promises.readFile(path.join(rootDir, file.path), 'utf8'));

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/research-corrections' && ['GET', 'POST'].includes(req.method)) {
        if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
          return sendJson(res, 415, {error: 'Une requête JSON est requise.'});
        }
        const payload = req.method === 'POST' ? await parseBody(req, 100000) : undefined;
        const id = req.method === 'POST' ? payload?.personId : url.searchParams.get('personId');
        const result = await serialized(async () => {
          const {response, writes} = await processCorrections(sources, read, id, payload);
          if (writes.length) await replaceFiles(rootDir, writes);
          return response;
        });
        res.setHeader('Cache-Control', 'no-store');
        return sendJson(res, 200, result);
      }
      if (url.pathname === '/api/research-notes' && req.method === 'GET') {
        return sendJson(res, 200, await serialized(() => read({path: JOURNAL_PATH})));
      }
      if (url.pathname === '/api/research-notes' && req.method === 'POST') {
        const payload = await parseBody(req, 100000);
        const operation = serialized(async () => {
          const current = await read({path: JOURNAL_PATH});
          const {journal, entry} = updateJournal(current, payload);
          await replaceFiles(rootDir, [{path: JOURNAL_PATH, data: journal}]);
          return { entry, revision: journal.revision };
        });
        try {return sendJson(res, 200, await operation);} catch (error) {return sendJson(res, error.status || 500, {error: error.message, current: error.current});}
      }
      if (url.pathname === '/api/family-data' && req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-API-KEY'
        });
        return res.end();
      }
      if (url.pathname === '/api/family-data' && req.method === 'POST') {
        const payload = await parseBody(req, MAX_BODY_SIZE);
        if (!Array.isArray(payload?.data) || !payload.data.length) {
          return sendJson(res, 400, { error: 'Payload must include non-empty array "data"' });
        }
        const sourceId = normalizeSourceId(payload.source) || defaultSourceId;
        const source = sources.find(item => item.id === sourceId);
        if (!source) return sendJson(res, 400, { error: 'Unknown data source' });
        if (isReadOnlySource(source)) return sendJson(res, 403, { error: 'This compiled source is read-only' });
        await serialized(async () => {
          if (payload.baseVersion !== undefined) checkTreeVersion(await read(source), payload.baseVersion);
          await replaceFiles(rootDir, [{path: source.path, data: payload.data}]);
        });
        return sendJson(res, 200, { success: true });
      }

      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        return res.end();
      }
      let requestPath;
      try {
        requestPath = decodeURIComponent(url.pathname);
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL' });
      }
      if (requestPath.includes('\0') || requestPath.split('/').some(part => part.startsWith('.'))) {
        return notFound(res);
      }
      let filePath = path.resolve(siteDir, `.${requestPath}`);
      if (!filePath.startsWith(`${siteDir}${path.sep}`) && filePath !== siteDir) return notFound(res);
      let stats = await fs.promises.stat(filePath);
      if (stats.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        stats = await fs.promises.stat(filePath);
      }
      if (!stats.isFile()) return notFound(res);

      // Local editing saves locally; published HTML keeps its Render configuration.
      let contents = await fs.promises.readFile(filePath);
      if (['index.html', 'atelier.html'].some(file => filePath === path.join(siteDir, file))) {
        contents = contents.toString().replace('</head>',
          '<script>window.GENEA_API_CONFIG = {baseUrl: "", apiKey: ""};</script>\n</head>');
      }
      res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : contents);
    } catch (error) {
      if (error instanceof CorrectionError) return sendJson(res, error.status, {error: error.message});
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return notFound(res);
      console.error('Local server request failed', error);
      sendJson(res, 500, { error: 'Unable to process request' });
    }
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(body));
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().listen(port, '127.0.0.1', () => {
    console.log(`Genealogy editor listening on http://localhost:${port}`);
  });
}

module.exports = { createServer };
