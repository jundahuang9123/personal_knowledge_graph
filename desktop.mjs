import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {GraphStore,FolderCollector} from './desktop/store.mjs';
import {MailboxCollector} from './desktop/mailbox.mjs';
import {makeHandler} from './desktop/server.mjs';
import {makeSnapshot} from './web/lib/rdf.js';

const flags = {watch:{type:'string'},mbox:{type:'string'},data:{type:'string'},port:{type:'string',default:'4317'},container:{type:'boolean'},
  out:{type:'string'},labels:{type:'boolean'},emails:{type:'boolean'},help:{type:'boolean',short:'h'}};
function defaultLocation() {
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || homedir(),'PersonalGraph');
  if (process.platform === 'darwin') return join(homedir(),'Library','Application Support','PersonalGraph');
  return join(process.env.XDG_DATA_HOME || join(homedir(),'.local','share'),'personal-graph');
}
async function main() {
  const {values:f} = parseArgs({options:flags});
  if (f.help) {
    console.log('node desktop.mjs [--watch FOLDER] [--mbox MAILBOX_FILE] [--data STATE_DIRECTORY] [--port 4317]\n' +
      'node desktop.mjs [--watch FOLDER] [--mbox MAILBOX_FILE] [--data STATE_DIRECTORY] --out NEW_FILE.ttl [--labels] [--emails]');
    return;
  }
  const port = Number(f.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Choose a port between 1 and 65535.');
  const store = new GraphStore(resolve(f.data || defaultLocation()));
  const collectors=[];
  if (f.watch) collectors.push(new FolderCollector(store,resolve(f.watch)));
  if (f.mbox) collectors.push(new MailboxCollector(store,resolve(f.mbox)));
  const scan=() => {for (const c of collectors) {try {c.scan();} catch(e) {c.warnings=[e.message];}}};
  scan();
  for (const c of collectors) for (const note of c.warnings) console.warn(note);
  if (f.out) {
    try {
      const {graph,profile} = store.snapshot();
      const snapshot = await makeSnapshot(graph, profile, f);
      writeFileSync(f.out,snapshot.body,{flag:'wx',mode:0o600});
      console.log(graph.nodes.length+' entities, '+graph.edges.length+' relationships → '+resolve(f.out));
    } finally { store.close(); }
    return;
  }
  const server = createServer(makeHandler(store,collectors,port));
  const timer = collectors.length && setInterval(scan,3000);
  const cleanup = () => { if (timer) clearInterval(timer); store.close(); };
  server.on('error', e => { cleanup(); console.error(e.message); process.exitCode = 1; });
  // Docker forwards from a loopback-only host port to the container's network interface.
  server.listen(port,f.container ? '0.0.0.0' : '127.0.0.1',() => {
    console.log('Personal Graph is ready at http://127.0.0.1:'+port+'/');
    for (const c of collectors) console.log('Watching '+c.path);
  });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => server.close(() => cleanup()));
}
main().catch(e => {console.error(e.message); process.exitCode = 1;});
