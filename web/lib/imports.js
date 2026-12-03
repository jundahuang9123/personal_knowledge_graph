// The importer keeps structured fields only. An email body is never part of a source.
export const MAX_BYTES = 16 * 1024 * 1024;
const kinds = { vcf: 'contacts', ics: 'calendar', eml: 'mail' };
export const formatFor = name => kinds[name.split('.').pop().toLowerCase()];
const clean = value => String(value ?? '').trim();
const splitHeader = text => text.split(/\r?\n\r?\n|\r\r/, 1)[0];
const unique = values => [...new Set(values.filter(Boolean))];

export function address(value) {
  const raw = clean(value).replace(/^mailto:/i, '');
  const m = /^([^\s<>(),;:@"\\]+)@([^\s<>(),;:@"\\]+)$/u.exec(raw);
  return m ? m[1] + '@' + m[2].toLowerCase() : '';
}

function mailboxes(fields) {
  const result = [];
  for (const field of fields) {
    // Display names may contain commas or @. Only inspect the angle address when present.
    const parts = field.match(/(?:"(?:\\.|[^"\\])*"|<[^>]*>|\([^)]*\)|[^,;("<])+/g) ?? [];
    for (const part of parts) {
      const bare = (/<([^<>]*)>/.exec(part)?.[1] ?? part.replace(/\([^)]*\)/g, '')).trim();
      const found = address(bare.replace(/^[^<>@]+:\s*/, ''));
      if (found) result.push(found);
    }
  }
  return unique(result);
}

function decodeWords(value) {
  return value.replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (original, charset, mode, body) => {
      try {
        const raw = mode.toLowerCase() === 'b' ? atob(body)
          : body.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
        return new TextDecoder(charset).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
      } catch { return original; }
    });
}

function parseMail(text) {
  const fields = new Map();
  for (const line of splitHeader(text).replace(/\r?\n[ \t]+/g, ' ').split(/\r\n|\n|\r/)) {
    const m = /^([\w-]+):[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].toLowerCase();
    if (!['from','to','cc','subject','date','message-id'].includes(name)) continue;
    if (!fields.has(name)) fields.set(name, []);
    fields.get(name).push(m[2].trim());
  }
  const get = key => fields.get(key) ?? [];
  if (!['from','to','message-id','subject'].some(k => get(k).length)) throw Error('No supported message headers found.');
  return [{ uid: get('message-id')[0] || '', title: decodeWords(get('subject')[0] || 'Untitled message'),
    date: get('date')[0] || '', from: mailboxes(get('from')), to: mailboxes([...get('to'), ...get('cc')]) }];
}

// Find separators outside quoted parameter values, e.g. ATTENDEE;CN="Lee: Robin":mailto:...
function splitOutside(text, sep, firstOnly = false) {
  const parts = [];
  let start = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    if (text[i] !== sep || quoted) continue;
    parts.push(text.slice(start, i));
    start = i + 1;
    if (firstOnly) break;
  }
  parts.push(text.slice(start));
  return parts;
}

function contentLine(line) {
  const [head, value] = splitOutside(line, ':', true);
  if (value === undefined) return null;
  const [property, ...args] = splitOutside(head, ';');
  const params = new Map(args.map(arg => {
    const index = arg.indexOf('=');
    return [arg.slice(0, index).toUpperCase(), arg.slice(index + 1).replace(/^"|"$/g, '')];
  }));
  return { name: property.split('.').pop().toUpperCase(), value, params };
}

function unescapeText(value) {
  return clean(value).replace(/\\([nN,;\\])/g, (_, c) => /n/i.test(c) ? '\n' : c);
}

function parseComponents(text, wanted) {
  const roots = [], stack = [];
  let current = null, recognized = false;
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  for (const raw of lines) {
    const line = contentLine(raw);
    if (!line) continue;
    const component = line.value.trim().toUpperCase();
    if (line.name === 'BEGIN') {
      if (component === (wanted === 'VCARD' ? 'VCARD' : 'VCALENDAR')) recognized = true;
      stack.push(component);
      if (component === wanted) current = [];
    } else if (line.name === 'END') {
      if (stack.pop() !== component) throw Error('Mismatched calendar or contact component.');
      if (component === wanted && current) { roots.push(current); current = null; }
    } else if (current && stack.at(-1) === wanted) {
      current.push(line);
    }
  }
  if (!recognized || stack.length) throw Error('Incomplete or unrecognized ' + wanted + ' export.');
  return roots;
}

function parseCards(text) {
  return parseComponents(text, 'VCARD').map(lines => {
    const field = name => lines.find(p => p.name === name)?.value || '';
    const n = field('N').split(';');
    return { uid: clean(field('UID')), name: unescapeText(field('FN') || [n[1], n[0]].filter(Boolean).join(' ')),
      emails: unique(lines.filter(p => p.name === 'EMAIL').map(p => address(p.value))).sort() };
  });
}

function parseCalendar(text) {
  return parseComponents(text, 'VEVENT').map(lines => {
    const first = name => lines.find(p => p.name === name);
    const field = name => first(name)?.value || '';
    return { uid: clean(field('UID')), recurrence: clean(field('RECURRENCE-ID')),
      sequence: Math.max(0, Number.parseInt(field('SEQUENCE'), 10) || 0), stamp: clean(field('DTSTAMP')),
      cancelled: field('STATUS').trim().toUpperCase() === 'CANCELLED', title: unescapeText(field('SUMMARY') || 'Untitled event'),
      date: clean(field('DTSTART')), zone: first('DTSTART')?.params.get('TZID') || '',
      place: unescapeText(field('LOCATION')), organizer: address(field('ORGANIZER')),
      invitees: unique(lines.filter(p => p.name === 'ATTENDEE' && !['RESOURCE','ROOM','GROUP'].includes(
        (p.params.get('CUTYPE') || '').toUpperCase())).map(p => address(p.value))) };
  });
}

export function parseSource(label, text) {
  const format = formatFor(label);
  if (!format) throw Error('Choose a .vcf, .ics or .eml file.');
  const readers = { contacts: parseCards, calendar: parseCalendar, mail: parseMail };
  return { label, format, records: readers[format](text) };
}

export function pickedContacts(contacts) {
  return { label: 'Selected contacts', format: 'contacts', records: contacts.map(c => ({
    uid: '', name: clean(c.name?.[0]), emails: unique((c.email || []).map(address)).sort()
  })) };
}

export async function readPickedFile(file) {
  if (file.size > MAX_BYTES) throw Error(file.name + ' exceeds the 16 MiB per-file limit.');
  if (formatFor(file.name) !== 'mail') return parseSource(file.name, await file.text());
  let header = '';
  const decoder = new TextDecoder();
  for (let offset = 0; offset < file.size; offset += 16384) {
    const bytes = await file.slice(offset, offset + 16384).arrayBuffer();
    header += decoder.decode(bytes, {stream: true});
    if (/\r?\n\r?\n|\r\r/.test(header)) { header=splitHeader(header); break; }
    if (header.length > 262144) throw Error('Message headers exceed 256 KiB.');
  }
  if (new TextEncoder().encode(header).byteLength > 262144) throw Error('Message headers exceed 256 KiB.');
  return parseSource(file.name, splitHeader(header + decoder.decode()));
}
