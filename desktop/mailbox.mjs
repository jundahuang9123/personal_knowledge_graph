import {openSync, closeSync, readSync, realpathSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {basename} from 'node:path';
import {parseSource} from '../web/lib/imports.js';

// mboxrd reserves an unquoted "From " at the beginning of a line as an envelope boundary.
// Keep only the header block for the current message. Discard body lines as they pass.
export function readMailbox(path) {
  const fd = openSync(path,'r'), block = Buffer.alloc(65536);
  const records = [];
  let header = null, headerBytes=0, carry=Buffer.alloc(0), skipLongLine=false, sawEnvelope=false, bytes=0;
  function line(buf) {
    if (buf.subarray(0,5).toString('ascii') === 'From ') {
      sawEnvelope=true; header=[]; headerBytes=0; return;
    }
    if (!header) return;
    const text=buf.toString('utf8').replace(/\r$/,'');
    if (text) {
      headerBytes+=buf.length+1;
      if (headerBytes>262144) throw Error('A mailbox header exceeds 256 KiB.');
      header.push(text);return;
    }
    const textHeader=header.join('\n');header=null;
    const flags=/^X-Mozilla-Status:\s*([0-9a-f]{4})\b/im.exec(textHeader);
    if (flags && (parseInt(flags[1],16) & 8)) return;
    if (/^(from|to|message-id|subject):/im.test(textHeader)) records.push(parseSource('entry.eml',textHeader).records[0]);
  }
  try {
    let n;
    while ((n=readSync(fd,block,0,block.length,null))>0) {
      bytes+=n;
      const data=carry.length ? Buffer.concat([carry,block.subarray(0,n)]) : block.subarray(0,n);
      let start=0, end;
      while ((end=data.indexOf(10,start))!==-1) {
        if (!skipLongLine) line(data.subarray(start,end));
        skipLongLine=false; start=end+1;
      }
      const remainder=data.subarray(start);
      if (remainder.length>262144) {
        if (header) throw Error('A mailbox header exceeds 256 KiB.');
        skipLongLine=true;
      }
      carry=skipLongLine ? Buffer.alloc(0) : Buffer.from(remainder);
    }
    if (bytes && !sawEnvelope) throw Error('No mbox envelope found. Select an mbox mailbox file.');
    return records;
  } finally { closeSync(fd); }
}

export class MailboxCollector {
  constructor(store,path) {
    this.store=store;this.path=realpathSync(path);
    if (!statSync(this.path).isFile()) throw Error('The mbox path must be a file.');
    this.scope=createHash('sha256').update('mbox:'+this.path).digest('hex');
    this.label='Mailbox '+basename(this.path);this.id='folder:'+this.scope+':mailbox';
    this.stamp=store.sources().find(s => s.id===this.id)?.stamp;
    this.warnings=[];
  }
  scan() {
    const stamp=() => {const s=statSync(this.path,{bigint:true});return [s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');};
    try {
      const begin=stamp();
      if (this.stamp!==begin) {
        const records=readMailbox(this.path);
        if (begin!==stamp()) {this.warnings=['Mailbox is changing. The next scan will retry.'];return;}
        this.store.change([{id:this.id,scope:this.scope,stamp:begin,label:basename(this.path)+' (mbox)',format:'mail',records}],[]);
        this.stamp=begin;
      }
      this.warnings=[];
    } catch (e) {this.warnings=[this.label+': '+e.message];}
  }
}
