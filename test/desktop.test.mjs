import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,cpSync,writeFileSync,readFileSync,unlinkSync,rmSync,renameSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {GraphStore, FolderCollector} from '../desktop/store.mjs';
import {MailboxCollector} from '../desktop/mailbox.mjs';
import {makeHandler} from '../desktop/server.mjs';
import {parseSource} from '../web/lib/imports.js';
import {sourceId} from '../web/lib/graph.js';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'personal-graph-test-'));
  const data=join(root,'data'), docs=join(root,'docs');
  mkdirSync(docs);const db=new GraphStore(data);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  return {root,data,docs,db};
}
test('folder ingestion persists, is idempotent and keeps good data during malformed writes',t=>{
  const {root,data,docs,db}=fixture(t);
  for (const f of ['people.vcf','workshops.ics','follow-up.eml']) cpSync(new URL('../web/examples/'+f,import.meta.url),join(docs,f));
  const collector=new FolderCollector(db,docs);collector.scan();
  const initial=db.snapshot();assert.equal(initial.graph.edges.length,17);
  collector.scan();assert.equal(db.revision(),initial.revision);
  writeFileSync(join(docs,'workshops.ics'),'BEGIN:VCALENDAR');collector.scan();
  assert.equal(collector.warnings.length,1);assert.equal(db.revision(),initial.revision);
  renameSync(docs,join(root,'temporarily-offline'));collector.scan();assert.equal(db.revision(),initial.revision);
  renameSync(join(root,'temporarily-offline'),docs);
  unlinkSync(join(docs,'workshops.ics'));collector.scan();
  assert.ok(!db.snapshot().graph.edges.some(e=>e.rel==='repeatedCoInvitee'));
  const reopened=new GraphStore(data);
  try {assert.deepEqual(reopened.snapshot(),db.snapshot());} finally {reopened.close();}
});
test('a live mbox updates on append and honours deleted Thunderbird records',t=>{
  const {root,db}=fixture(t), path=join(root,'Inbox');
  const msg=id=>'From sender@example.org Sat Oct 10 10:00:00 2026\nMessage-ID: <'+id+'@example.org>\nX-Mozilla-Status: 0000\nFrom: person@example.org\nSubject: '+id+'\n\nprivate body\n>From quoted text\n\n';
  writeFileSync(path,msg('first'));const collector=new MailboxCollector(db,path);collector.scan();
  assert.equal(db.snapshot().sources[0].count,1);
  appendFileSync(path,msg('second'));collector.scan();assert.equal(db.snapshot().sources[0].count,2);
  writeFileSync(path,readFileSync(path,'utf8').replace('Status: 0000','Status: 0008'));collector.scan();
  assert.equal(db.snapshot().sources[0].count,1);
  assert.doesNotMatch(JSON.stringify(db.sources()),/private body|quoted text/);
  writeFileSync(path,'broken mailbox');collector.scan();assert.equal(collector.warnings.length,1);
  assert.equal(db.snapshot().sources[0].count,1);
  writeFileSync(path,'');collector.scan();assert.equal(db.snapshot().graph.nodes.length,0);
});
test('desktop app entry point, manual import, removal and private API boundary',async t=>{
  const {db}=fixture(t), handler=makeHandler(db,[],4317);
  async function request(url,method='GET',body,headers={}) {
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{url,method,headers:{host:'127.0.0.1:4317','x-personal-graph':'1','content-type':'application/json',...headers}});
    let status,bytes;
    await handler(req,{writeHead(n){status=n;},end(v){bytes=v;}});
    return {status,body:String(bytes)};
  }
  assert.match((await request('/')).body,/name="graph-mode" content="desktop"/);
  const s=parseSource('person.vcf','BEGIN:VCARD\nFN:Example\nEND:VCARD');s.id=await sourceId(s);
  assert.equal((await request('/api/sources','POST',{upserts:[s]})).status,200);
  assert.equal(JSON.parse((await request('/api/state')).body).graph.nodes[0].label,'Example');
  assert.equal((await request('/api/state','GET',null,{origin:'https://another.example'})).status,403);
  assert.equal((await request('/api/state','GET',null,{'x-personal-graph':''})).status,403);
  assert.equal((await request('/api/sources','POST',{remove:[s.id]})).status,200);
  assert.equal(db.snapshot().graph.nodes.length,0);
  const before=db.snapshot().profile;
  assert.equal((await request('/api/link-key','POST',{secret:'bad'})).status,400);
  assert.equal((await request('/api/link-key','POST',{secret:'ab'.repeat(32)})).status,200);
  assert.equal(db.snapshot().profile.id,before.id);assert.equal(db.snapshot().profile.secret,'ab'.repeat(32));
});
