import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import N3 from '../web/vendor/n3.js';
import {parseSource, address, readPickedFile} from '../web/lib/imports.js';
import {buildGraph, profile, sourceId} from '../web/lib/graph.js';
import {makeSnapshot, readSnapshot,ns} from '../web/lib/rdf.js';

const example=name=>({...parseSource(name,readFileSync(new URL('../web/examples/'+name,import.meta.url),'utf8')),id:name});
const sources=['people.vcf','workshops.ics','follow-up.eml'].map(example);
test('joins people, invitations, places and headers and explains a repeated invitation',()=>{
  const graph=buildGraph(sources);
  assert.equal(graph.nodes.length,8);assert.equal(graph.edges.length,17);
  const repeat=graph.edges.find(e=>e.rel==='repeatedCoInvitee');
  assert.equal(repeat.count,2);assert.equal(repeat.events.length,2);
  const traces=repeat.evidence.map(id=>graph.evidence.find(e=>e.id===id));
  assert.equal(traces.filter(e=>e.format==='calendar').length,2);
  assert.equal(traces.filter(e=>e.format==='contacts').length,2);
  assert.equal(graph.edges.filter(e=>e.rel==='sender').length,1);
});
test('a shared address remains ambiguous and a duplicate event contributes one observation',()=>{
  const conflicting=structuredClone(sources[0]);
  conflicting.records.push({...conflicting.records[0],uid:'a-second-person',name:'Another person'});
  const graph=buildGraph([conflicting,sources[1],sources[2],{...sources[1],id:'copy'}]);
  assert.equal(graph.nodes.filter(n=>n.type==='event').length,2);
  assert.equal(graph.edges.filter(e=>e.rel==='senderAddress').length,1);
  assert.equal(graph.edges.filter(e=>e.rel==='sender'||e.rel==='repeatedCoInvitee').length,0);
  assert.equal(buildGraph([sources[0],sources[1],{...sources[1],id:'second'}]).edges.find(e=>e.count).count,2);
});
test('calendar revisions and retractions remove unsupported edges',()=>{
  const cancelled=structuredClone(sources[1]);
  cancelled.id='new-file';cancelled.records=[{...cancelled.records[0],sequence:1,cancelled:true}];
  const graph=buildGraph([...sources,cancelled]);
  assert.equal(graph.nodes.filter(n=>n.type==='event').length,1);
  assert.ok(!graph.edges.some(e=>e.rel==='repeatedCoInvitee'));
  const fresh=buildGraph([sources[0],sources[2]]);
  assert.ok(!fresh.nodes.some(n=>n.type==='event'||n.type==='place'));
});
test('large invitations and unexpanded recurring masters do not imply repeated attendance',()=>{
  const input=structuredClone(sources[1]);
  input.records[0].invitees.push(...Array.from({length:20},(_,i)=>'guest'+i+'@example.org'));
  assert.ok(!buildGraph([sources[0],input]).edges.some(e=>e.count));
  const single={...sources[1],records:[sources[1].records[0]]};
  assert.ok(!buildGraph([sources[0],single,{...single,id:'same-event'}]).edges.some(e=>e.count));
});
test('header imports unfold lines, decode subjects, preserve local-part case, and omit bodies and Bcc',async()=>{
  const raw='From: "Robin, R." <Robin@EXAMPLE.ORG>\r\nTo: Sam@example.org,\r\n Another <another@example.org>\r\nSubject: =?UTF-8?B?V8O8cHBlcnRhbA==?=\r\nBcc: blind@example.org\r\n\r\nsecret body, From: leak@example.org';
  const entry=await readPickedFile(new File([raw],'sample.eml'));
  const [r]=entry.records;
  assert.deepEqual(r.from,['Robin@example.org']);assert.deepEqual(r.to,['Sam@example.org','another@example.org']);
  assert.equal(r.title,'Wüppertal');assert.doesNotMatch(JSON.stringify(entry),/secret|blind|leak/);
  assert.notEqual(address('Robin@example.org'),address('robin@example.org'));
  assert.equal(await sourceId(entry),await sourceId(parseSource('sample.eml',raw)));
});
test('quoted parameters, escaped text, Apple-style grouped properties and nested alarms',()=>{
  const input='BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x\nDTSTART;TZID=Europe/Berlin:20261202T090000\nSUMMARY:A\\, B\nLOCATION:C\\;D\nATTENDEE;CN="Name: A; B":mailto:a@Example.org\nBEGIN:VALARM\nSUMMARY:ignored\nATTENDEE:mailto:alarm@example.org\nEND:VALARM\nEND:VEVENT\nEND:VCALENDAR';
  const r=parseSource('a.ics',input).records[0];
  assert.deepEqual(r.invitees,['a@example.org']);assert.equal(r.zone,'Europe/Berlin');
  assert.equal(r.title,'A, B');assert.equal(r.place,'C;D');
  const [c]=parseSource('a.vcf','BEGIN:VCARD\nVERSION:3.0\nFN:One\nitem2.EMAIL;TYPE=home:a@EXAMPLE.org\nEND:VCARD').records;
  assert.deepEqual(c.emails,['a@example.org']);assert.throws(()=>parseSource('bad.ics','BEGIN:VCALENDAR'));
});
test('RDF round-trips with opaque stable identifiers, selective fields and evidence',async()=>{
  const graph=buildGraph(sources), p=profile(), a=await makeSnapshot(graph,p);
  assert.doesNotMatch(a.body,/example\.org|North Studio|Robin Marin|people\.vcf|workshops\.ics|secret body/);
  assert.match(a.body,/wasDerivedFrom/);assert.match(a.body,/distinctEvents/);
  assert.equal((await makeSnapshot(buildGraph([...sources].reverse()),p)).body,a.body);
  const full=await makeSnapshot(graph,p,{labels:true,emails:true});
  assert.match(full.body,/Robin Marin/);assert.match(full.body,/robin@example\.org/);
  assert.doesNotMatch(full.body,/people\.vcf|fictional message body/);
  assert.notEqual((await makeSnapshot(graph,profile())).version,a.version);
  const parsed=await readSnapshot(full.body,full.root,'https://pod.example/graph.ttl',N3.Parser);
  assert.equal(parsed.version,full.version);assert.equal(parsed.lines.size,full.lines.length);
});
test('paired devices join UID-backed entities and addresses while retaining independent evidence and pod resources', async()=>{
  const graph=buildGraph(sources), p=profile(), other=profile();
  const snap=a=>makeSnapshot(graph,a,{labels:true,emails:true});
  const get=async a=>new N3.Parser().parse((await snap(a)).body);
  const subjects=(quads,predicate,value)=>quads.filter(q=>q.predicate.value===predicate && q.object.value===value).map(q=>q.subject.value).sort();
  const left=await get(p),unpaired=await get(other),paired=await get({...other,secret:p.secret});
  for (const [pred,value] of [[ns.rdfs+'label','Robin Marin'],[ns.schema+'email','robin@example.org'],[ns.rdfs+'label','Atlas metadata review']]) {
    assert.deepEqual(subjects(left,pred,value),subjects(paired,pred,value));
    assert.notDeepEqual(subjects(left,pred,value),subjects(unpaired,pred,value));
  }
  for (const [pred,value] of [[ns.rdfs+'label','North Studio'],[ns.rdf+'type',ns.prov+'Entity'],[ns.rdf+'type',ns.pg+'PersonalGraph']]) {
    assert.notDeepEqual(subjects(left,pred,value),subjects(paired,pred,value));
  }
});
test('the owner can identify their own contact and retract the source of that identity',async()=>{
  const p=profile(),g=buildGraph(sources);p.self=g.nodes.find(n=>n.type==='person').id;
  const a=await makeSnapshot(g,p),gone=await makeSnapshot(buildGraph([]),p);
  assert.ok(new N3.Parser().parse(a.body).some(q=>q.subject.value===a.root && q.predicate.value===ns.schema+'about'));
  assert.ok(!new N3.Parser().parse(gone.body).some(q=>q.predicate.value===ns.schema+'about'));
});
