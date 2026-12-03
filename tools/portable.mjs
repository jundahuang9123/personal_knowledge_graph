// Optional release tool. Usage: node tools/portable.mjs /path/to/esbuild output.html
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const [esbuild,destination]=process.argv.slice(2);
if (!esbuild || !destination) throw Error('Supply an esbuild executable and an output HTML path.');
const web=fileURLToPath(new URL('../web/',import.meta.url));
const read=name=>readFileSync(new URL('../web/'+name,import.meta.url),'utf8');
const script=text=>'<script>'+text.replace(/<\/script/gi,'<\\/script')+'\n</script>';
const app=execFileSync(esbuild,['app.js','--bundle','--format=iife','--target=es2022','--log-level=error'],{cwd:web,encoding:'utf8'});
const examples=Object.fromEntries(['people.vcf','workshops.ics','follow-up.eml'].map(name=>[name,read('examples/'+name)]));
const embedded='<script id="bundled-samples" type="application/json">'+JSON.stringify(examples).replace(/</g,'\\u003c')+'</script>';
const icon=readFileSync(new URL('../web/icon-192.png',import.meta.url)).toString('base64');
const vendor=name=>read('vendor/'+name).replace(/\/\/# sourceMappingURL=[^\n]*\s*$/,'');
const attribution='Third-party software notices\n'+['inrupt-LICENSE.txt','inrupt-NOTICE.txt','n3-LICENSE.txt'].map(n=>read('vendor/'+n)).join('\n');
const html=read('index.html')
  .replace('<link rel="icon" href="./icon-192.png">',()=>'<link rel="icon" href="data:image/png;base64,'+icon+'">')
  .replace('<link rel="manifest" href="./app.webmanifest">','')
  .replace('<link rel="stylesheet" href="./style.css">',()=>'<style>'+read('style.css')+'</style>')
  .replace('<script src="./vendor/n3.js"></script>',()=>embedded+script(vendor('n3.js')))
  .replace('<script src="./vendor/solid-auth.js"></script>',()=>script(vendor('solid-auth.js')))
  .replace('<script type="module" src="./app.js"></script>',()=>script(app)+'\n<!-- '+attribution.replace(/--/g,'—')+' -->');
writeFileSync(destination,html);
