import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AmbientSummary,collectSummaryBatch,validateSummary} from '../src/ambient-summary.mjs';

function fixture() {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'local-summary-'));
 const out=path.join(home,'out'),day=path.join(out,'2026-11-13');fs.mkdirSync(day,{recursive:true});
 const receipt=path.join(day,'12-01-00-test.json');
 fs.writeFileSync(receipt,JSON.stringify({speakerScope:'test',segments:[{start:0,speaker:'speaker_1',text:'Friday meeting; no agreed action.'}]}));
 return {home,out,receipt};
}
test('summary is loopback GPU preferred, saved with sources and skips unchanged input',async()=>{
 const f=fixture();let chat=0;
 const request=async(url,opts)=>{
  assert.ok(url.startsWith('http://127.0.0.1:11434/'));
  if(url.endsWith('/api/tags'))return {ok:true,json:async()=>({models:[{name:'qwen3:4b'}]})};
  if(url.endsWith('/api/ps'))return {ok:true,json:async()=>({models:[{name:'qwen3:4b',size:100,size_vram:100}]})};
  const body=JSON.parse(opts.body);
  if(!body.messages.length)return {ok:true,json:async()=>({done:true})};
  chat++;
  assert.equal(body.options.num_gpu,99);assert.equal(body.options.num_thread,2);assert.equal(body.keep_alive,0);
  assert.equal(body.think,false);assert.ok(body.messages[1].content.includes('Friday'));
  return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify({overview:'Meeting',points:['Friday'],actions:[]})}})};
 };
 const s=new AmbientSummary(f.home,{outputDir:f.out,summary:{enabled:true,model:'qwen3:4b'}},{request});
 try {
  await s.summarize(f.receipt);await s.summarize(f.receipt);assert.equal(chat,1);
  const output=JSON.parse(fs.readFileSync(path.join(f.out,'摘要','2026-11-13','12-00-1.json')));
  assert.deepEqual(output.sources,['12-01-00-test.json']);assert.deepEqual(output.actions,[]);
 }finally{s.stop();fs.rmSync(f.home,{recursive:true,force:true});}
});
test('failed summary leaves original transcript intact and is retried after restart',async()=>{
 const f=fixture();let clock=0;
 const s=new AmbientSummary(f.home,{outputDir:f.out,summary:{enabled:true,model:'qwen3:4b'}},{now:()=>clock,request:async()=>{throw Error('offline');}});
 try {
  s.schedule(f.receipt);clock=61000;await s.flush();
  assert.equal(s.jobs.size,1);assert.ok(fs.existsSync(f.receipt));s.stop();
  const restored=new AmbientSummary(f.home,s.options,{now:()=>clock});assert.equal(restored.jobs.size,1);restored.stop();
 }finally{s.stop();fs.rmSync(f.home,{recursive:true,force:true});}
});
test('silent batches produce no summary and invalid model output is rejected',()=>{
 const f=fixture();try {
  fs.writeFileSync(f.receipt,JSON.stringify({segments:[]}));assert.deepEqual(collectSummaryBatch(f.out,f.receipt).parts,[]);
  assert.throws(()=>validateSummary({overview:'x',points:'invalid',actions:[]}));
 }finally{fs.rmSync(f.home,{recursive:true,force:true});}
});
test('insufficient GPU never starts CPU inference and unloads the model',async()=>{
 const f=fixture();let unload=false;
 const request=async(url,options)=>{
  if(url.endsWith('/api/tags'))return {ok:true,json:async()=>({models:[{name:'qwen3:4b'}]})};
  if(url.endsWith('/api/ps'))return {ok:true,json:async()=>({models:[{name:'qwen3:4b',size:100,size_vram:20}]})};
  const body=JSON.parse(options.body);assert.equal(body.messages.length,0,'must not generate on CPU');
  if(body.keep_alive===0)unload=true;
  return {ok:true,json:async()=>({done:true})};
 };
 const s=new AmbientSummary(f.home,{outputDir:f.out,summary:{enabled:true,model:'qwen3:4b'}},{request});
 try {await assert.rejects(s.summarize(f.receipt),/GPU/);assert.equal(unload,true);assert.ok(fs.existsSync(f.receipt));}
 finally{s.stop();fs.rmSync(f.home,{recursive:true,force:true});}
});
test('queue disk failure cannot prevent cancellation and model unloading',async()=>{
 const f=fixture();let unloaded=false;
 const s=new AmbientSummary(f.home,{outputDir:f.out,summary:{enabled:true,model:'qwen3:4b'}},{request:async()=>{unloaded=true;return {ok:true};}});
 try {
  s.controller=new AbortController();s.persistQueue=()=>{throw Error('disk unavailable');};
  await s.stop();assert.equal(s.controller.signal.aborted,true);assert.equal(unloaded,true);
 }finally{await s.stop();fs.rmSync(f.home,{recursive:true,force:true});}
});
