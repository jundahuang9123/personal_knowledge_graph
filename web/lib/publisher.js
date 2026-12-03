import {readSnapshot, revisionPredicate, iri, literal} from './rdf.js';

export function safeUrl(value) {
  const u = new URL(value);
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) throw Error('Use HTTPS or a localhost test server.');
  if (u.username || u.password || u.search || u.hash) throw Error('Use a URL without credentials, query or fragment.');
  return u;
}
export function resourceUrl(container, profileId) {
  const base = safeUrl(container);
  if (!base.pathname.endsWith('/')) throw Error('The destination must be an existing pod container URL ending in /.');
  if (!/^[\da-f-]{36}$/i.test(profileId)) throw Error('Invalid graph profile.');
  return new URL('graph-' + profileId + '.ttl', base).href;
}
function check(response, action) {
  if (response.ok) return;
  if ([409,412].includes(response.status)) throw Error('A pod write conflicted or the container is unavailable. No overwrite was attempted after the conflict.');
  if ([401,403].includes(response.status)) throw Error('The pod denied access ('+response.status+'). Check your identity and container permissions.');
  throw Error(action + ' failed (HTTP ' + response.status + ').');
}
export function patchFor(current, next) {
  const incoming = new Set(next.lines);
  const deletes = [...current.lines].filter(line => !incoming.has(line));
  const inserts = [...incoming].filter(line => !current.lines.has(line));
  const guard = iri(next.root) + ' ' + iri(revisionPredicate) + ' ' + literal(current.version) + ' .';
  return '@prefix solid: <http://www.w3.org/ns/solid/terms#> .\n' +
    '_:change a solid:InsertDeletePatch;\n  solid:where { ' + guard + ' };\n' +
    '  solid:deletes {\n' + deletes.join('\n') + '\n  };\n' +
    '  solid:inserts {\n' + inserts.join('\n') + '\n  } .\n';
}

export async function publish({fetch, url, snapshot, previous, Parser}) {
  const opts = {redirect:'error', cache:'no-store'};
  const response = await fetch(url, {...opts, headers:{Accept:'text/turtle'}});
  let method = 'PUT', headers = {'Content-Type':'text/turtle', 'If-None-Match':'*'}, body = snapshot.body;
  if (response.status !== 404) {
    check(response, 'Reading the graph');
    const old = await readSnapshot(await response.text(), snapshot.root, url, Parser);
    if (old.version === snapshot.version) return {version:snapshot.version, action:'Already current'};
    if (previous !== old.version) throw Error('This browser has no matching published revision. The existing graph was preserved. Use its publishing browser or a different container.');
    const etag = response.headers.get('etag');
    if (etag && /^"[^"]*"$/.test(etag)) headers = {'Content-Type':'text/turtle', 'If-Match':etag};
    else {
      method = 'PATCH';
      headers = {'Content-Type':'text/n3'};
      body = patchFor(old,snapshot);
    }
  }
  const result = await fetch(url, {...opts, method, headers, body});
  check(result, 'Writing the graph');
  return {version:snapshot.version, action:method === 'PUT' && headers['If-None-Match'] ? 'Created' : 'Updated'};
}
