import {parseSource, readPickedFile, pickedContacts} from './lib/imports.js';
import {sourceId, types, relations, rules} from './lib/graph.js';
import {state, change, isDesktop, version, setLinkKey, setSelf} from './lib/storage.js';
import {makeSnapshot} from './lib/rdf.js';
import {safeUrl, resourceUrl, publish} from './lib/publisher.js';
import {android, androidRedirect, callbackUrl} from './lib/android.js';

const $ = id => document.getElementById(id);
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function button(text, fn, cls) {
  const b = el('button',text,cls);
  b.addEventListener('click',run(fn));
  return b;
}
function status(text, fail = false) {
  $('status').textContent = text;
  $('status').hidden = !text;
  $('status').classList.toggle('error',fail);
}
function run(fn) {
  return async (...args) => {try { await fn(...args); } catch (e) { status(e.message || String(e),true); }};
}
const plurals = {person:'people',event:'events',place:'places',message:'messages',mailbox:'addresses'};
const formats = {contacts:'vCard',calendar:'iCalendar',mail:'Email headers'};
const priorities = {person:0,event:1,place:2,message:3,mailbox:4};
const samples = ['people.vcf','workshops.ics','follow-up.eml'];
const portableSamples = document.getElementById('bundled-samples');
let current, nById, eById, adjacent, selected, replaceId, reviewed, session, lastMeta, refreshing = 0, reviewCycle = 0;
const broadcasts = !isDesktop && 'BroadcastChannel' in window ? new BroadcastChannel('personal-graph-change') : null;

function route() {
  const name = ['explore','sources','pod'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'explore';
  document.querySelectorAll('.page').forEach(p => {p.hidden = p.id !== name;});
  document.querySelectorAll('nav a').forEach(a => {
    if (a.dataset.page === name) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
  });
}
function invalidateReview() {
  reviewCycle++;
  reviewed = undefined;
  $('review').hidden = true;
  $('turtle').textContent = '';
  $('publish').disabled = true;
}
async function refresh() {
  const token = ++refreshing, fresh = await state();
  if (token !== refreshing) return;
  current = fresh;
  lastMeta = JSON.stringify({revision:fresh.revision,watch:fresh.watch || '',scopes:fresh.scopes || [],warnings:fresh.warnings});
  nById = new Map(current.graph.nodes.map(n => [n.id,n]));
  eById = new Map(current.graph.evidence.map(e => [e.id,e]));
  adjacent = new Map(current.graph.nodes.map(n => [n.id,[]]));
  for (const edge of current.graph.edges) {
    adjacent.get(edge.from).push(edge);
    if (edge.to !== edge.from) adjacent.get(edge.to).push(edge);
  }
  invalidateReview(); renderExplore(); renderSources();
}
async function commit(upserts,remove=[]) {
  await change(upserts,remove); broadcasts?.postMessage('changed'); await refresh();
}
function evidenceList(ids) {
  const list = el('ul');
  for (const id of ids) {
    const e = eById.get(id);
    list.append(el('li', e.file + ' · ' + formats[e.format] + ' record ' + e.number));
  }
  return list;
}
function showEntity(id) {
  selected = id; $('search').value = ''; $('filter').value = ''; renderExplore();
}
function drawDetail(node) {
  const box = $('detail'); box.replaceChildren();
  if (!node) { box.append(el('p','No matching entity.')); return; }
  const self = node.id===current.profile.self;
  box.append(el('p',self?'Person · You':types[node.type],'kind'),el('h2',node.label));
  if (node.type==='person') box.append(button(self?'Unmark as me':'This is me',async () => {
    await setSelf(self?'':node.id);broadcasts?.postMessage('changed');await refresh();
  },'link'));
  if (node.date) box.append(el('p',[node.date,node.zone].filter(Boolean).join(' · '),'small'));
  const links = [...adjacent.get(node.id)].sort((a,b) => {
    const score = e => e.rel === 'repeatedCoInvitee' ? 0 : e.rule ? 1 : e.rel === 'location' ? 2 : 3;
    return score(a)-score(b);
  });
  box.append(el('h3','Connections (' + links.length + ')'));
  if (!links.length) box.append(el('p','No relationship is supported by the current sources.'));
  for (const edge of links) {
    const outgoing = edge.from === node.id;
    const other = nById.get(outgoing ? edge.to : edge.from);
    const row = el('div',undefined,'edge'), why = el('details');
    let caption = relations[edge.rel][outgoing ? 0 : 1];
    if (edge.count) caption += ' ('+edge.count+' events)';
    row.append(el('span',caption,'rel'),button(other.label,() => showEntity(other.id),'link'));
    why.append(el('summary',(edge.rule ? 'Inferred' : 'Observed') + ' · ' + edge.evidence.length + (edge.evidence.length === 1 ? ' source record' : ' source records')));
    if (edge.rule) why.append(el('p',rules[edge.rule]));
    if (edge.events) why.append(el('p','Invitations: ' + edge.events.map(id => nById.get(id).label).join(' · ')));
    why.append(evidenceList(edge.evidence)); row.append(why); box.append(row);
  }
  const trace = el('details',undefined,'edge');
  trace.append(el('summary','Entity source records'),evidenceList(node.evidence)); box.append(trace);
}
function renderExplore() {
  const {nodes,edges} = current.graph;
  const counts = new Map();
  for (const n of nodes) counts.set(n.type,1+(counts.get(n.type)||0));
  $('metrics').textContent = nodes.length ? [...Object.keys(priorities)].filter(t => counts.has(t))
    .map(t => counts.get(t)+' '+(counts.get(t)===1 ? types[t].toLowerCase() : plurals[t])).join(' · ')+' · '+edges.length+' links' : 'Your local workspace';
  $('empty').hidden = nodes.length > 0;
  $('workspace').hidden = !nodes.length;
  const query = $('search').value.trim().toLocaleLowerCase(), type = $('filter').value;
  const visible = nodes.filter(n => (!type || n.type === type) && n.label.toLocaleLowerCase().includes(query))
    .sort((a,b) => priorities[a.type]-priorities[b.type] || a.label.localeCompare(b.label));
  if (!visible.some(n => n.id === selected)) selected = visible[0]?.id;
  const list = $('entities'); list.replaceChildren();
  // Keep the search responsive when a large address book is open.
  const shown = visible.slice(0,200);
  if (selected && !shown.some(n => n.id === selected)) shown.unshift(nById.get(selected));
  for (const n of shown) {
    const btn = button('',() => {selected=n.id;renderExplore();},'entity');
    btn.append(el('span',types[n.type],'kind'),document.createTextNode(n.label));
    btn.setAttribute('aria-pressed',String(n.id===selected)); list.append(btn);
  }
  if (!visible.length) list.append(el('p','No matches.','no-results'));
  if (visible.length > 200) list.append(el('p','Showing the first 200. Refine your search to see more.','no-results'));
  drawDetail(nById.get(selected));
}
function openFiles(id) {
  replaceId = id || null; $('files').multiple = !id; $('files').value = ''; $('files').click();
}
function renderSources() {
  $('storage-note').textContent = android ? 'Stored on this Android device.' :
    isDesktop ? 'Stored in SQLite on this computer.' : 'Stored in this browser on this device.';
  $('watch').replaceChildren();
  if (current.watch) $('watch').append(el('p','Watching: '+current.watch));
  for (const warning of current.warnings || []) $('watch').append(el('p',warning));
  const list = $('source-list'); list.replaceChildren();
  if (!current.sources.length) list.append(el('p','No sources imported.'));
  for (const s of current.sources) {
    const row = el('div',undefined,'source'), desc = el('div'), acts = el('div',undefined,'actions');
    desc.append(el('strong',s.label),el('p',formats[s.format]+' · '+s.count+(s.count===1?' record':' records'),'small'));
    if (s.scope && current.scopes?.includes(s.scope)) acts.append(el('span','Live source','small'));
    else {
      if (!s.scope) acts.append(button('Replace',() => openFiles(s.id)));
      acts.append(button('Remove',async () => {await commit([],[s.id]);status('Removed '+s.label+' from the graph.');}));
    }
    row.append(desc,acts);list.append(row);
  }
}
async function filesChosen(files) {
  const puts=[], errors=[], replacing=replaceId;
  replaceId=null;
  for (const file of files) {
    try {const s=await readPickedFile(file);s.id=await sourceId(s);puts.push(s);}
    catch(e){errors.push(file.name+' — '+e.message);}
  }
  if (puts.length) await commit(puts,replacing && replacing!==puts[0].id ? [replacing] : []);
  status([puts.length ? 'Processed '+puts.length+(puts.length===1?' file.':' files.') : '',...errors].filter(Boolean).join(' '),!!errors.length);
}
async function loadSamples() {
  const bundled=portableSamples ? JSON.parse(portableSamples.textContent) : null;
  const docs = await Promise.all(samples.map(async name => {
    let text=bundled?.[name];
    if (text===undefined) {
      const res = await fetch('./examples/'+name);
      if (!res.ok) throw Error('Could not read the bundled sample.');
      text=await res.text();
    }
    const s = parseSource(name,text); s.id=await sourceId(s); return s;
  }));
  await commit(docs);status('Sample loaded. Select a person and open a connection to see its evidence.');
}
function settings() {return {labels:$('labels').checked, emails:$('emails').checked};}
function settingsFromStore() {
  for (const id of ['issuer','container','client']) $(id).value=localStorage.getItem('pg:'+id) || '';
  for (const id of ['labels','emails']) $(id).checked=sessionStorage.getItem('pg:'+id)==='true';
}
function saveSettings() {
  for (const id of ['issuer','container','client']) localStorage.setItem('pg:'+id,$(id).value.trim());
  for (const id of ['labels','emails']) sessionStorage.setItem('pg:'+id,String($(id).checked));
}
function setSession() {
  const online = !!session?.info.isLoggedIn;
  $('session').textContent=online ? session.info.webId : 'Signed out';
  $('login').hidden=online;$('logout').hidden=!online;
  $('publish').disabled=!(reviewed && online && reviewed.url);
}
async function preview() {
  const generation=++reviewCycle, captured=current;
  const container=$('container').value.trim(), url=container ? resourceUrl(container,captured.profile.id) : '';
  const snap=await makeSnapshot(captured.graph,captured.profile,settings());
  if (generation!==reviewCycle || current!==captured) return;
  reviewed={snap,url};$('turtle').textContent=snap.body;
  $('review-info').textContent=snap.lines.length+' triples'+(url?' · '+url:' · local export');
  $('review').hidden=false;setSession();
}
async function download() {
  const snap=await makeSnapshot(current.graph,current.profile,settings());
  downloadBlob(snap.body,'text/turtle','graph-'+current.profile.id+'.ttl');
}
function downloadBlob(body,type,name) {
  if (android) {android.saveFile(name,body);return;}
  const url=URL.createObjectURL(new Blob([body],{type}));
  const a=el('a');a.href=url;a.download=name;a.click();
  setTimeout(() => URL.revokeObjectURL(url),30_000);
}
async function signIn() {
  saveSettings();
  await session.login({oidcIssuer:safeUrl($('issuer').value.trim()).href,
    redirectUrl:android ? androidRedirect : location.origin+location.pathname,clientName:'Personal Graph',
    ...(android ? {handleRedirect:url=>android.openAuthorization(url)} : {}),
    ...($('client').value.trim()?{clientId:$('client').value.trim()}:{})});
}
async function send() {
  const review=reviewed;
  if (!review?.url || !session.info.isLoggedIn) throw Error('Sign in, enter a container and preview the graph first.');
  const key='pg:published:'+JSON.stringify([session.info.webId,review.url]);
  $('publish').disabled=true;
  try {
    const result=await publish({fetch:session.fetch.bind(session),url:review.url,snapshot:review.snap,
      previous:localStorage.getItem(key),Parser:globalThis.N3.Parser});
    localStorage.setItem(key,result.version);
    status(result.action+' · '+review.url);
  } finally {setSession();}
}
async function init() {
  route();window.addEventListener('hashchange',route);
  if (!globalThis.crypto?.subtle) throw Error('Open Personal Graph in a modern browser over HTTPS, on localhost, or as a downloaded HTML file.');
  settingsFromStore();
  $('device').textContent=android?'Android workspace':isDesktop?'Desktop workspace':'Device workspace';
  $('search').addEventListener('input',renderExplore);$('filter').addEventListener('change',renderExplore);
  for(const b of document.querySelectorAll('.import')) b.onclick=() => openFiles(null);
  $('files').onchange=run(() => filesChosen(Array.from($('files').files)));
  $('sample').onclick=run(loadSamples);
  for(const id of ['labels','emails','container','issuer','client']) {
    $(id).addEventListener('input',() => {saveSettings();invalidateReview();});
  }
  $('preview').onclick=run(preview);$('download').onclick=run(download);
  $('key-save').onclick=run(() => downloadBlob(JSON.stringify({format:'personal-graph-link-key/v1',secret:current.profile.secret})+'\n','application/json','personal-graph-link-key.json'));
  $('key-pick').onclick=()=>{$('key-file').value='';$('key-file').click();};
  $('key-file').onchange=run(async () => {
    const file=$('key-file').files[0];
    if (!file) return;
    if (file.size>2048) throw Error('Choose a Personal Graph linking key.');
    const data=JSON.parse(await file.text());
    if (data.format!=='personal-graph-link-key/v1') throw Error('Unrecognized linking key file.');
    await setLinkKey(data.secret);broadcasts?.postMessage('changed');await refresh();status('Linking key imported.');
  });
  $('login').onclick=run(signIn);$('logout').onclick=run(async () => {await session.logout();setSession();});
  $('publish').onclick=run(send);
  if (android || navigator.contacts?.select) {
    $('contacts').hidden=false;
    const addContacts=async selected => {
      if (!selected.length) return;
      const s=pickedContacts(selected);s.id=await sourceId(s);await commit([s]);status('Imported selected contacts.');
    };
    if (android) window.personalGraphContact=run(contact=>addContacts([contact]));
    $('contacts').onclick=run(async () => android ? android.pickContact() :
      addContacts(await navigator.contacts.select(['name','email'],{multiple:true})));
  }
  await refresh();
  session=globalThis.solidClientAuthentication.getDefaultSession();
  const params=new URLSearchParams(location.search);
  if (android) {
    setSession();
    window.personalGraphAuthResult=run(async query => {
      try {
        await session.handleIncomingRedirect({url:callbackUrl(query)});
        if (!session.info.isLoggedIn) throw Error('Sign-in did not complete. Check the provider and registered Android redirect URI.');
        status('Signed in to your Solid provider.');
      } finally {history.replaceState(null,'',location.pathname+'#pod');route();setSession();}
    });
    android.appReady();
  } else if (location.protocol==='file:') {
    setSession();$('login').disabled=true;$('session').textContent='Use the desktop app or host this file over HTTPS for Solid sign-in.';
  } else if (params.has('code') || params.has('error')) {
    try {await session.handleIncomingRedirect();history.replaceState(null,'',location.pathname+'#pod');route();}
    finally {setSession();}
  } else setSession();
  if(isDesktop) setInterval(run(async () => {
    const info=await version();
    if(JSON.stringify(info)!==lastMeta) await refresh();
  }),4000);
  else {
    broadcasts?.addEventListener('message',run(refresh));
    if (!android && !portableSamples && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
run(init)();
