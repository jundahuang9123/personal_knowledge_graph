import {digest, hex} from './graph.js';

export const ns = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#', xsd: 'http://www.w3.org/2001/XMLSchema#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#', schema: 'https://schema.org/',
  prov: 'http://www.w3.org/ns/prov#', dc: 'http://purl.org/dc/terms/', pg: 'urn:personal-graph:vocab:'
};
const entityType = {person:'Person', mailbox:'ContactPoint', event:'Event', place:'Place', message:'EmailMessage'};
const standard = new Set(['contactPoint','location','organizer','sender','recipient']);
export const revisionPredicate = ns.pg + 'revision';
export const iri = value => '<' + value + '>';
export function literal(value) {
  const escaped = String(value).replace(/[\\"\u0000-\u001f\u007f]/g, c => {
    const short = {'\\':'\\\\','"':'\\"','\n':'\\n','\r':'\\r','\t':'\\t'};
    return short[c] || '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0');
  });
  return '"' + escaped + '"';
}
const triple = (s,p,o) => iri(s) + ' ' + iri(p) + ' ' + o + ' .';
export const canonicalBody = lines => [...new Set(lines)].sort().join('\n') + '\n';

async function identifiers(profile, values) {
  const secret = Uint8Array.from(profile.secret.match(/../g), h => parseInt(h, 16));
  const hmac = await crypto.subtle.importKey('raw', secret, {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const ids = new Map(), encoder = new TextEncoder();
  for (let i=0; i<values.length; i+=128) {
    await Promise.all(values.slice(i,i+128).map(async ([value,scope]) => {
      const signature = await crypto.subtle.sign('HMAC', hmac, encoder.encode(scope+'|'+value));
      ids.set(value, 'urn:personal-graph:id:' + hex(signature).slice(0,40));
    }));
  }
  return ids;
}

export async function makeSnapshot(graph, profile, options = {}) {
  const root = 'urn:uuid:' + profile.id;
  const values = graph.nodes.map(n => {
    const shared = n.type === 'mailbox' || JSON.parse(n.id)[1] === 'uid';
    return [n.id,shared ? 'shared-entity' : 'entity:'+profile.id];
  });
  for (const e of graph.edges) values.push([e.id,'statement:'+profile.id]);
  for (const ev of graph.evidence) values.push([ev.id,'evidence:'+profile.id]);
  const ids = await identifiers(profile, values);
  const lines = new Set();
  const prop = (s,p,v) => lines.add(triple(s,p,literal(v)));
  const ref = (s,p,v) => lines.add(triple(s,p,iri(v)));
  const provenance = (s,list) => list.forEach(ev => ref(s,ns.prov+'wasDerivedFrom',ids.get(ev)));
  ref(root, ns.rdf+'type', ns.pg+'PersonalGraph');
  if (profile.self && graph.nodes.some(n=>n.id===profile.self && n.type==='person')) {
    ref(root,ns.schema+'about',ids.get(profile.self));
  }
  for (const n of graph.nodes) {
    const id = ids.get(n.id);
    ref(id, ns.rdf+'type', ns.schema+entityType[n.type]);
    if (options.labels && n.type !== 'mailbox') prop(id, ns.rdfs+'label', n.label);
    if (options.emails && n.type === 'mailbox') prop(id, ns.schema+'email', n.label);
    if (options.labels && n.date) prop(id, ns.pg+'sourceDate', n.date);
    if (options.labels && n.zone) prop(id, ns.pg+'timeZone', n.zone);
    provenance(id, n.evidence);
  }
  for (const ev of graph.evidence) {
    const id = ids.get(ev.id);
    ref(id, ns.rdf+'type', ns.prov+'Entity');
    prop(id, ns.dc+'format', {contacts:'text/vcard',calendar:'text/calendar',mail:'message/rfc822'}[ev.format]);
  }
  for (const e of graph.edges) {
    const id = ids.get(e.id), from = ids.get(e.from), to = ids.get(e.to);
    const predicate = (standard.has(e.rel) ? ns.schema : ns.pg) + e.rel;
    ref(from,predicate,to);
    ref(id,ns.rdf+'type',ns.rdf+'Statement');
    ref(id,ns.rdf+'subject',from);
    ref(id,ns.rdf+'predicate',predicate);
    ref(id,ns.rdf+'object',to);
    provenance(id,e.evidence);
    if (e.rule) ref(id,ns.pg+'rule',ns.pg+e.rule);
    if (e.count) lines.add(triple(id,ns.pg+'distinctEvents',literal(e.count)+'^^'+iri(ns.xsd+'integer')));
    for (const event of e.events || []) ref(id,ns.pg+'supportingEvent',ids.get(event));
  }
  const version = await digest(canonicalBody(lines));
  lines.add(triple(root,revisionPredicate,literal(version)));
  const body = canonicalBody(lines);
  return {root, version, body, lines: body.trimEnd().split('\n')};
}

// Verify only the RDF subset this software emits before updating an existing document.
export async function readSnapshot(text, root, baseIRI, Parser) {
  const terms = new Parser({baseIRI, format:'text/turtle'}).parse(text);
  const lines = new Set(), revisions = [];
  for (const t of terms) {
    if (t.graph.termType !== 'DefaultGraph' || t.subject.termType !== 'NamedNode' ||
        t.predicate.termType !== 'NamedNode') throw Error('This resource contains a different RDF structure.');
    const {subject:s, predicate:p, object:o} = t;
    if (s.value === root && p.value === revisionPredicate) {
      if (o.termType !== 'Literal' || o.datatype.value !== ns.xsd+'string') throw Error('Invalid graph revision.');
      revisions.push(o.value);
      continue;
    }
    let value;
    if (o.termType === 'NamedNode') value = iri(o.value);
    else if (o.termType === 'Literal' && !o.language) {
      value = literal(o.value) + (o.datatype.value === ns.xsd+'string' ? '' : '^^'+iri(o.datatype.value));
    } else throw Error('The destination contains RDF outside the publisher format.');
    lines.add(triple(s.value,p.value,value));
  }
  const version = await digest(canonicalBody(lines));
  if (revisions.length !== 1 || revisions[0] !== version) {
    throw Error('The pod graph belongs to a different profile or was edited independently. Your pod copy was preserved.');
  }
  lines.add(triple(root,revisionPredicate,literal(version)));
  return {version, lines};
}
