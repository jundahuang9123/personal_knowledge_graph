import {buildGraph, profile, summarize, validLinkKey} from './graph.js';
const desktop = document.querySelector('meta[name=graph-mode]').content === 'desktop';
export const isDesktop = desktop;
let dbPromise;
function browserDB() {
  if (!dbPromise) dbPromise = new Promise((ok,fail) => {
    const request = indexedDB.open('personal-graph-v1',1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sources',{keyPath:'id'});
      request.result.createObjectStore('settings').put(profile(),'profile');
    };
    request.onsuccess = () => ok(request.result);
    request.onerror = () => fail(request.error);
  });
  return dbPromise;
}
async function api(path, body) {
  const options = {headers:{'X-Personal-Graph':'1'}, cache:'no-store'};
  if (body) { options.method = 'POST'; options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
  const response = await fetch('./api/'+path,options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Local storage request failed.');
  return result;
}
export async function state() {
  if (desktop) return api('state');
  const db = await browserDB();
  return new Promise((ok,fail) => {
    const tx = db.transaction(['sources','settings']);
    const sources = tx.objectStore('sources').getAll(), p = tx.objectStore('settings').get('profile');
    tx.oncomplete = () => {
      try { ok({graph:buildGraph(sources.result), sources:sources.result.map(summarize), profile:p.result, warnings:[]}); }
      catch (e) { fail(e); }
    };
    tx.onabort = tx.onerror = () => fail(tx.error || Error('Could not read the local graph.'));
  });
}
export async function change(upserts,remove=[]) {
  if (desktop) return api('sources',{upserts,remove});
  const db = await browserDB();
  return new Promise((ok,fail) => {
    const tx = db.transaction('sources','readwrite'), store = tx.objectStore('sources');
    remove.forEach(id => store.delete(id));
    upserts.forEach(s => store.put(s));
    tx.oncomplete = () => ok();
    tx.onabort = tx.onerror = () => fail(tx.error || Error('Could not save to this browser.'));
  });
}
export const version = () => api('version');
async function browserSetting(field,value) {
  const db=await browserDB();
  return new Promise((ok,fail) => {
    const tx=db.transaction('settings','readwrite'), store=tx.objectStore('settings'), req=store.get('profile');
    req.onsuccess=()=>store.put({...req.result,[field]:value},'profile');
    tx.oncomplete=()=>ok();
    tx.onabort=tx.onerror=()=>fail(tx.error || Error('Could not save the profile setting.'));
  });
}
export function setLinkKey(value) {
  const secret=validLinkKey(value);
  return desktop ? api('link-key',{secret}) : browserSetting('secret',secret);
}
export const setSelf = id => desktop ? api('self',{id}) : browserSetting('self',id);
