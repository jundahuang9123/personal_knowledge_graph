import test from 'node:test';
import assert from 'node:assert/strict';
import {android,callbackUrl} from '../web/lib/android.js';

test('Android OAuth callbacks carry provider parameters back to the packaged app origin',()=>{
  assert.equal(android,null);
  const uri=new URL(callbackUrl('code=a%2Bb&state=state1&iss=https%3A%2F%2Fissuer.example&next=https%3A%2F%2Fother.example'));
  assert.equal(uri.origin,'https://appassets.androidplatform.net');
  assert.equal(uri.pathname,'/app/index.html');
  assert.equal(uri.searchParams.get('code'),'a+b');
  assert.equal(uri.searchParams.get('iss'),'https://issuer.example');
  assert.equal(new URL(callbackUrl('error=access_denied&state=s')).searchParams.get('error'),'access_denied');
  assert.throws(()=>callbackUrl('code=without-state'),/Incomplete/);
  assert.throws(()=>callbackUrl('state=alone'),/Incomplete/);
});
