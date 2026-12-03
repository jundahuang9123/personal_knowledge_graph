import test from 'node:test';
import assert from 'node:assert/strict';
import N3 from '../web/vendor/n3.js';
import {buildGraph,profile} from '../web/lib/graph.js';
import {makeSnapshot} from '../web/lib/rdf.js';
import {publish,resourceUrl} from '../web/lib/publisher.js';
import {parseSource} from '../web/lib/imports.js';
const parser=N3.Parser, solid='http://www.w3.org/ns/solid/terms#';

// Evaluate the actual N3 patch as RDF formulae, then serialize the resulting store as Turtle.
function applyPatch(turtle,patch) {
  const data=new N3.Store(new parser().parse(turtle)), q=new parser({format:'text/n3'}).parse(patch);
  const triples=role=>{
    const graph=q.find(s=>s.predicate.value===solid+role).object;
    return q.filter(s=>s.graph.equals(graph)).map(s=>N3.DataFactory.quad(s.subject,s.predicate,s.object));
  };
  for (const t of [...triples('where'),...triples('deletes')]) if (!data.has(t)) return null;
  for (const t of triples('deletes')) data.removeQuad(t);
  for (const t of triples('inserts')) data.addQuad(t);
  return new N3.Writer({format:'N-Triples'}).quadsToString(data.getQuads(null,null,null,null));
}
function pod(weak=false) {
  const server={body:null,index:0,calls:[],rejectWrite:false};
  server.fetch=async (url,opt) => {
    const method=opt.method || 'GET';server.calls.push(method);
    const etag=(weak?'W/':'')+'"'+server.index+'"';
    if (method==='GET') return new Response(server.body,{status:server.body===null?404:200,headers:{ETag:etag}});
    if (server.rejectWrite) return new Response(null,{status:412});
    if (method==='PUT') {
      if (server.body===null) assert.equal(opt.headers['If-None-Match'],'*');
      else if (opt.headers['If-Match']!==etag) return new Response(null,{status:412});
      server.body=opt.body;
    } else {
      assert.equal(method,'PATCH');assert.equal(opt.headers['Content-Type'],'text/n3');
      const body=applyPatch(server.body,opt.body);
      if (body===null) return new Response(null,{status:409});
      server.body=body;
    }
    server.index++;return new Response(null,{status:204});
  };
  return server;
}
async function fixture(weak) {
  const p=profile(),s={id:'manual',...parseSource('a.vcf','BEGIN:VCARD\nFN:Robin\nEMAIL:robin@example.org\nEND:VCARD')};
  const a=await makeSnapshot(buildGraph([s]),p,{labels:true,emails:true}), b=await makeSnapshot(buildGraph([]),p);
  const url=resourceUrl('https://pod.example/private/',p.id), server=pod(weak);
  const send=(snapshot,previous)=>publish({fetch:server.fetch,url,snapshot,previous,Parser:parser});
  return {a,b,server,send};
}
for(const weak of [false,true]) test('create, retry and retract with '+(weak?'a weak ETag and N3 Patch':'a strong ETag'),async()=>{
  const {a,b,server,send}=await fixture(weak);
  assert.equal((await send(a)).action,'Created');
  assert.equal((await send(a)).action,'Already current');
  assert.equal((await send(b,a.version)).action,'Updated');
  assert.ok(server.calls.includes(weak?'PATCH':'PUT'));assert.doesNotMatch(server.body,/robin@example\.org/);
  assert.equal((await send(b)).action,'Already current');
});
test('a stale receipt, external edits or a concurrent write leave the pod graph alone',async()=>{
  const {a,b,server,send}=await fixture(true);await send(a);
  await assert.rejects(send(b,'stale'),/matching published revision/);
  assert.equal(server.body,a.body);
  server.rejectWrite=true;await assert.rejects(send(b,a.version),/conflicted/);
  assert.equal(server.body,a.body);
  server.body+='<urn:external> <urn:property> "edited" .\n';
  await assert.rejects(send(b,a.version),/edited independently/);
  assert.match(server.body,/external/);
});
test('unauthorized reads and unsuitable targets do not issue writes',async()=>{
  const {a}=await fixture(false);const seen=[];
  await assert.rejects(publish({snapshot:a,url:'https://pod.example/private/data.ttl',Parser:parser,
    fetch:async(_,opts)=>{seen.push(opts.method||'GET');return new Response(null,{status:403});}}),/denied/);
  assert.deepEqual(seen,['GET']);
  const id=profile().id;assert.throws(()=>resourceUrl('https://pod.example/a',id));
  assert.throws(()=>resourceUrl('http://external.example/a/',id));
  assert.throws(()=>resourceUrl('https://a:b@pod.example/a/',id));
});
