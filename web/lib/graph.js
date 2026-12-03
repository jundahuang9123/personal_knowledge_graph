export const key = (...parts) => JSON.stringify(parts);
export const MAX_GROUP = 20;
export const types = {
  person: 'Person', mailbox: 'Email address', event: 'Event', place: 'Place', message: 'Message'
};
// Each pair gives the relationship text in the outgoing and incoming direction.
export const relations = {
  contactPoint: ['has address', 'address for'],
  invitedAddress: ['lists invitation address', 'on invitation for'],
  organizerAddress: ['lists organizer address', 'organizer address for'],
  senderAddress: ['has From address', 'in From header of'],
  recipientAddress: ['has To or Cc address', 'in To or Cc header of'],
  location: ['lists location', 'location for'],
  listedInvitee: ['lists invitee', 'invited to'],
  organizer: ['lists organizer', 'organizes'],
  sender: ['lists sender', 'sender of'],
  recipient: ['lists recipient', 'recipient of'],
  repeatedCoInvitee: ['repeatedly invited with', 'repeatedly invited with']
};
export const rules = {
  addressMatch: 'One contact owns this exact address in the imported records.',
  repeatedInvitations: 'Both contacts are listed on at least two distinct small invitations.'
};

function identityFor(format, record, source, index, repeats) {
  if (format === 'contacts') {
    if (record.uid) return key('person', 'uid', record.uid);
    const fingerprint = key(record.name, [...record.emails].sort());
    const count = repeats.get(fingerprint) || 0;
    repeats.set(fingerprint, count + 1);
    return key('person', source, fingerprint, count);
  }
  const kind = format === 'calendar' ? 'event' : 'message';
  return record.uid ? key(kind, 'uid', record.uid, record.recurrence || '') : key(kind, source, index);
}

function preferredCalendarRows(rows) {
  const latest = new Map();
  for (const { id, record: r } of rows) {
    const old = latest.get(id);
    if (!old || r.sequence > old.sequence || (r.sequence === old.sequence && r.stamp > old.stamp)) latest.set(id, r);
  }
  const selected = rows.filter(({id,record:r}) => {
    const best = latest.get(id);
    return r.sequence === best.sequence && r.stamp === best.stamp;
  });
  const cancelled = new Set(selected.filter(row => row.record.cancelled).map(row => row.id));
  return selected.filter(row => !cancelled.has(row.id));
}

export function buildGraph(sources) {
  const nodes = new Map(), edges = new Map(), evidence = new Map(), byAddress = new Map();
  const rows = { contacts: [], calendar: [], mail: [] };
  for (const source of [...sources].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const repeats = new Map();
    source.records.forEach((record, i) => {
      const id = identityFor(source.format, record, source.id, i, repeats);
      const ev = key('record', source.id, id, i);
      rows[source.format].push({ id, record, ev, trace: {id: ev, file: source.label, format: source.format, number: i + 1} });
    });
  }
  function node(id, type, label, ev, date = '', zone = '') {
    if (!nodes.has(id)) nodes.set(id, {id, type, label, date, zone, evidence: new Set()});
    nodes.get(id).evidence.add(ev);
    return id;
  }
  function link(from, rel, to, evs, rule = '') {
    const id = key(from, rel, to);
    if (!edges.has(id)) edges.set(id, {id, from, rel, to, rule, evidence: new Set()});
    const edge = edges.get(id);
    for (const ev of evs) edge.evidence.add(ev);
    return edge;
  }
  function mailbox(email, ev) { return node(key('mailbox', email), 'mailbox', email, ev); }

  for (const {id,record:r,ev,trace} of rows.contacts) {
    evidence.set(ev, trace);
    node(id, 'person', r.name || 'Unnamed contact', ev);
    for (const email of r.emails) {
      link(id, 'contactPoint', mailbox(email, ev), [ev]);
      if (!byAddress.has(email)) byAddress.set(email, new Map());
      const owners = byAddress.get(email);
      if (!owners.has(id)) owners.set(id, new Set());
      owners.get(id).add(ev);
    }
  }
  function party(item, email, observedRel, joinedRel, ev) {
    if (!email) return null;
    link(item, observedRel, mailbox(email, ev), [ev]);
    const matches = byAddress.get(email);
    if (matches?.size !== 1) return null;
    const [[person, contactEvidence]] = matches;
    return link(item, joinedRel, person, [ev, ...contactEvidence], 'addressMatch');
  }

  const invitations = new Map();
  for (const {id,record:r,ev,trace} of preferredCalendarRows(rows.calendar)) {
    evidence.set(ev, trace);
    node(id, 'event', r.title, ev, r.date, r.zone);
    if (r.place) {
      const place = node(key('place', r.place.normalize('NFC')), 'place', r.place, ev);
      link(id, 'location', place, [ev]);
    }
    party(id, r.organizer, 'organizerAddress', 'organizer', ev);
    if (!invitations.has(id)) invitations.set(id, {addresses: new Set(), people: new Map()});
    const {addresses, people} = invitations.get(id);
    for (const email of r.invitees) {
      addresses.add(email);
      const edge = party(id, email, 'invitedAddress', 'listedInvitee', ev);
      if (edge) people.set(edge.to, edge);
    }
  }
  for (const {id,record:r,ev,trace} of rows.mail) {
    evidence.set(ev, trace);
    node(id, 'message', r.title, ev, r.date);
    for (const email of r.from) party(id, email, 'senderAddress', 'sender', ev);
    for (const email of r.to) party(id, email, 'recipientAddress', 'recipient', ev);
  }
  const pairs = new Map();
  for (const [event, {addresses, people}] of invitations) {
    if (addresses.size > MAX_GROUP) continue;
    const ids = [...people.keys()].sort();
    for (let i = 0; i < ids.length; i++) {
      for (const other of ids.slice(i + 1)) {
        const from = ids[i], pairId = key(from, other);
        if (!pairs.has(pairId)) pairs.set(pairId, {from, to: other, events: [], evidence: new Set()});
        const pair = pairs.get(pairId);
        pair.events.push(event);
        for (const person of [from, other]) for (const ev of people.get(person).evidence) pair.evidence.add(ev);
      }
    }
  }
  for (const pair of pairs.values()) {
    if (pair.events.length < 2) continue;
    const edge = link(pair.from, 'repeatedCoInvitee', pair.to, pair.evidence, 'repeatedInvitations');
    edge.count = pair.events.length;
    edge.events = pair.events.sort();
  }
  const flatten = collection => [...collection.values()].map(item => ({...item, evidence: [...item.evidence].sort()}));
  return {nodes: flatten(nodes), edges: flatten(edges), evidence: [...evidence.values()]};
}

export function profile() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return {id: crypto.randomUUID(), secret: hex(bytes)};
}
export function validLinkKey(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw Error('Invalid Personal Graph linking key.');
  return value;
}
const encoder = new TextEncoder();
export const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
export const digest = async text => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
export async function sourceId(source) {
  return 'import:' + await digest(key(source.label, source.format, source.records));
}
export function summarize(source) {
  return {id: source.id, label: source.label, format: source.format, count: source.records.length, scope: source.scope || ''};
}
