import {readFile} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.txt':'text/plain',
  '.vcf':'text/vcard','.ics':'text/calendar','.eml':'message/rfc822'};
const max = 32 * 1024 * 1024;

async function payload(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw Error('Expected JSON.');
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > max) throw Error('Import batch exceeds 32 MiB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function validateSource(s) {
  if (!s || !/^import:[a-f0-9]{64}$/.test(s.id) || typeof s.label !== 'string' || s.label.length > 1024 ||
    !['contacts','calendar','mail'].includes(s.format) || !Array.isArray(s.records)) throw Error('Invalid imported source.');
  const strings = {contacts:['uid','name'],calendar:['uid','recurrence','stamp','title','date','zone','place','organizer'],mail:['uid','title','date']};
  const arrays = {contacts:['emails'],calendar:['invitees'],mail:['from','to']};
  const records = s.records.map(r => {
    const clean = {};
    for (const k of strings[s.format]) {
      if (typeof r[k] !== 'string') throw Error('Invalid field: ' + k);
      clean[k] = r[k];
    }
    for (const k of arrays[s.format]) {
      if (!Array.isArray(r[k]) || !r[k].every(v => typeof v === 'string')) throw Error('Invalid list: ' + k);
      clean[k] = r[k];
    }
    if (s.format === 'calendar') {
      if (!Number.isSafeInteger(r.sequence) || typeof r.cancelled !== 'boolean') throw Error('Invalid calendar revision.');
      clean.sequence = r.sequence; clean.cancelled = r.cancelled;
    }
    return clean;
  });
  return {id:s.id,label:s.label,format:s.format,records};
}

export function makeHandler(store, collectors, port) {
  const hosts = new Set(['127.0.0.1:'+port, 'localhost:'+port]);
  const scopes=collectors.map(c => c.scope), watch=collectors.map(c => c.label).join(' · ');
  function meta() { return {revision:store.revision(), watch, scopes, warnings:collectors.flatMap(c => c.warnings)}; }
  return async (req,res) => {
    const send = (status,data,type = 'application/json') => {
      res.writeHead(status, {'Content-Type':type, 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
      res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    try {
      const host = req.headers.host;
      if (!hosts.has(host)) return send(403,{error:'This service uses loopback only.'});
      const url = new URL(req.url,'http://'+host);
      if (url.pathname.startsWith('/api/')) {
        if (req.headers['x-personal-graph'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== 'http://'+host)) return send(403,{error:'Same-origin app request required.'});
        if (req.method === 'GET' && url.pathname === '/api/version') return send(200,meta());
        if (req.method === 'GET' && url.pathname === '/api/state') return send(200,{...store.snapshot(),...meta()});
        if (req.method === 'POST' && url.pathname === '/api/link-key') {
          store.setLinkKey((await payload(req)).secret);
          return send(200,meta());
        }
        if (req.method === 'POST' && url.pathname === '/api/self') {
          store.setSelf((await payload(req)).id);
          return send(200,meta());
        }
        if (req.method === 'POST' && url.pathname === '/api/sources') {
          const {upserts=[],remove=[]} = await payload(req);
          if (!Array.isArray(upserts) || !Array.isArray(remove)) throw Error('Invalid source batch.');
          if (remove.some(id => typeof id !== 'string' || scopes.some(scope => id.startsWith('folder:'+scope+':')))) throw Error('Manage active sources in their source application or folder.');
          store.change(upserts.map(validateSource),remove);
          return send(200,meta());
        }
        return send(404,{error:'Unknown operation.'});
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405,{error:'Read-only app assets.'});
      const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!/^\/[a-zA-Z0-9._/-]+$/.test(name) || name.includes('..')) return send(404,{error:'No such asset.'});
      const path = resolve(webRoot,'.'+name);
      if (!path.startsWith(resolve(webRoot)+sep) || !mime[extname(path)]) return send(404,{error:'No such asset.'});
      let data;
      try { data = await readFile(path); } catch { return send(404,{error:'No such asset.'}); }
      if (name === '/index.html') data = data.toString('utf8').replace('name="graph-mode" content="browser"', 'name="graph-mode" content="desktop"');
      if (req.method === 'HEAD') data = '';
      return send(200,data,mime[extname(path)]);
    } catch (e) { return send(400,{error:e.message || 'Request failed.'}); }
  };
}
