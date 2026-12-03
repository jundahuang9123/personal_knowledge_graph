import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, chmodSync, readdirSync, readFileSync, statSync, realpathSync, openSync, readSync, closeSync} from 'node:fs';
import {join, basename} from 'node:path';
import {createHash} from 'node:crypto';
import {buildGraph, profile, summarize, validLinkKey} from '../web/lib/graph.js';
import {parseSource, formatFor, MAX_BYTES} from '../web/lib/imports.js';

export class GraphStore {
  constructor(folder) {
    mkdirSync(folder, {recursive:true, mode:0o700});
    const file = join(folder, 'graph.sqlite');
    this.db = new DatabaseSync(file);
    if (process.platform !== 'win32') chmodSync(file,0o600);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS info (id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT NOT NULL, graph TEXT NOT NULL, revision INTEGER NOT NULL)');
    this.db.prepare('INSERT OR IGNORE INTO info VALUES (1, ?, ?, 0)').run(JSON.stringify(profile()), JSON.stringify(buildGraph([])));
  }
  sources() { return this.db.prepare('SELECT payload FROM sources ORDER BY id').all().map(row => JSON.parse(row.payload)); }
  change(upserts, remove) {
    if (!upserts.length && !remove.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const drop = this.db.prepare('DELETE FROM sources WHERE id=?');
      const put = this.db.prepare('INSERT INTO sources VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE sources.payload <> excluded.payload');
      let changed = 0;
      for (const id of remove) changed += Number(drop.run(id).changes);
      for (const source of upserts) changed += Number(put.run(source.id,JSON.stringify(source)).changes);
      if (changed) this.db.prepare('UPDATE info SET graph=?, revision=revision+1 WHERE id=1').run(JSON.stringify(buildGraph(this.sources())));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  revision() { return this.db.prepare('SELECT revision FROM info').get().revision; }
  setLinkKey(secret) {
    validLinkKey(secret);
    this.db.prepare("UPDATE info SET profile=json_set(profile,'$.secret',?),revision=revision+1 WHERE id=1 AND json_extract(profile,'$.secret')<>?").run(secret,secret);
  }
  setSelf(id) {
    if (typeof id!=='string') throw Error('Choose a contact in this graph.');
    const graph=JSON.parse(this.db.prepare('SELECT graph FROM info').get().graph);
    if (id && !graph.nodes.some(n => n.id===id && n.type==='person')) throw Error('Choose a contact in this graph.');
    this.db.prepare("UPDATE info SET profile=json_set(profile,'$.self',?),revision=revision+1 WHERE id=1").run(id);
  }
  snapshot() {
    this.db.exec('BEGIN');
    try {
      const row = this.db.prepare('SELECT * FROM info').get();
      const state = {profile:JSON.parse(row.profile), graph:JSON.parse(row.graph),
        sources:this.sources().map(summarize), revision:row.revision};
      this.db.exec('COMMIT');
      return state;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}

function readDocument(path, format, size) {
  if (size > MAX_BYTES) throw Error('exceeds the 16 MiB limit');
  if (format !== 'mail') return readFileSync(path,'utf8');
  const max = 256 * 1024;
  const buf = Buffer.alloc(Math.min(size, max + 4));
  const fd = openSync(path,'r');
  try {
    const n = readSync(fd,buf,0,buf.length,0);
    const head = buf.toString('utf8',0,n).split(/\r?\n\r?\n|\r\r/,1)[0];
    if (Buffer.byteLength(head) > max) throw Error('message headers exceed 256 KiB');
    return head;
  } finally { closeSync(fd); }
}

export class FolderCollector {
  constructor(store,path) {
    this.store = store;
    this.path = realpathSync(path);
    if (!statSync(this.path).isDirectory()) throw Error('The watch path must be a directory.');
    this.scope = createHash('sha256').update(this.path).digest('hex');
    this.label = basename(this.path);
    this.warnings = [];
    this.known = new Map(store.sources().filter(s => s.scope === this.scope).map(s => [s.id,s.stamp]));
  }
  scan() {
    const warnings = [], seen = new Set(), puts = [];
    let files;
    try { files = readdirSync(this.path, {withFileTypes:true}); }
    catch (e) { this.warnings = ['Folder unavailable; keeping the last graph (' + (e.code || 'read error') + ').']; return; }
    for (const file of files) {
      const format = formatFor(file.name);
      if (!file.isFile() || file.name.startsWith('.') || !format) continue;
      const id = 'folder:' + this.scope + ':' + file.name;
      seen.add(id);
      try {
        const path = join(this.path,file.name), s = statSync(path,{bigint:true});
        const stamp = [s.size,s.mtimeNs,s.ctimeNs].join('/');
        if (this.known.get(id) === stamp) continue;
        const source = parseSource(file.name,readDocument(path,format,Number(s.size)));
        const after=statSync(path,{bigint:true});
        if (s.ino!==after.ino || s.size!==after.size || s.mtimeNs!==after.mtimeNs || s.ctimeNs!==after.ctimeNs) {
          throw Error('file changed during collection, retrying on the next scan');
        }
        puts.push({...source,id,scope:this.scope,stamp});
      } catch (e) { warnings.push(file.name + ': ' + e.message); }
    }
    const remove = [...this.known.keys()].filter(id => !seen.has(id));
    this.store.change(puts,remove);
    remove.forEach(id => this.known.delete(id));
    puts.forEach(s => this.known.set(s.id,s.stamp));
    this.warnings = warnings;
  }
}
