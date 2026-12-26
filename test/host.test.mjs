import test from 'node:test';
import assert from 'node:assert/strict';
import {comparePrefix,sync} from '../host.mjs';
import protobuf from 'protobufjs/minimal.js';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const fixture=(turns,title='same')=>{
 const h={sessionId:'abc',state:{turns},exists:async()=>true,history:async()=>structuredClone(h.state),ready:async()=>({title}),
   call:async(method,data)=>{
     if(method==='ReconcileSessionHistory'){h.state=structuredClone(data.history);return {result:'RESULT_CAUGHT_UP'}}
     throw Error('unexpected call');
   }};
 return h;
};
const turn=(n,ui)=>{
 const agent=protobuf.Writer.create().uint32(10).bytes([n]).uint32(18).bytes([2]).uint32(23<<3).bool(ui).finish();
 const data=Buffer.from(protobuf.Writer.create().uint32(10).bytes(agent).finish()).toString('base64');
 return async()=>[{data}];
};
test('retain existing desktop turns including display metadata',async()=>{
 const a=fixture(['cli-1','2']),b=fixture(['gui-1']);
 a.blobs=turn(1,false);b.blobs=turn(1,true);
 await sync(a,b,{expected:['gui-1'],sourceTurns:a.state.turns});assert.deepEqual(b.state.turns,['gui-1','2']);
});
test('reject changed inputs and history loss',async()=>{
 const a=fixture(['one']),b=fixture(['other']);a.blobs=turn(5,false);b.blobs=turn(1,true);
 await assert.rejects(sync(a,b),/Different message/);await assert.rejects(comparePrefix(a,b,[],['other']),/more history/);
 assert.deepEqual(b.state.turns,['other']);
});
test('do not overwrite an external reply',async()=>{
 const a=fixture(['x','reply']),b=fixture(['x','else']);await assert.rejects(sync(a,b,{expected:['x'],sourceTurns:a.state.turns}),/other turns/);
 assert.deepEqual(b.state.turns,['x','else']);
});
test('a second CLI change is rejected before creating or modifying a desktop session',async()=>{
 const a=fixture(['replacement']),b=fixture([]);
 b.exists=async()=>assert.fail('must stop before accessing the destination');
 await assert.rejects(sync(a,b,{expected:[],sourceTurns:['original']}),/CLI history changed/);
 assert.deepEqual(b.state.turns,[]);
});
test('send only requested blocks and verify saved turns',async()=>{
 const a=fixture(['a']),b=fixture([]);let pushed=false;
 a.blobs=async ids=>ids.map(blobId=>({blobId,data:'AQA='}));
 b.call=async(method,x)=>{
   if(method==='PutSessionBlobs'){assert.deepEqual(x.blobs,[{blobId:'q',data:'AQA='}]);pushed=true;return {}}
   if(!pushed)return {result:'RESULT_MISSING_BLOBS',missingBlobIds:['q']};
   b.state=x.history;return {result:'RESULT_CAUGHT_UP'};
 };
 assert.deepEqual(await sync(a,b),['a']);assert.ok(pushed);
});
test('busy host, missing blocks and stale acknowledgement do not pass',async()=>{
 const a=fixture(['a']),b=fixture([]);
 b.ready=async()=>{throw Error('busy')};await assert.rejects(sync(a,b),/busy/);
 b.ready=async()=>({});b.call=async()=>({result:'RESULT_CAUGHT_UP'});
 await assert.rejects(sync(a,b),/failed read-back/);
 b.call=async()=>({result:'RESULT_MISSING_BLOBS',missingBlobIds:['x']});a.blobs=async()=>{throw Error('missing')};
 await assert.rejects(sync(a,b),/missing/);
});
test('no request or invalid UUID never starts a model call',()=>{
 const file=fileURLToPath(new URL('../grok-bridge',import.meta.url));
 for(const args of [['new'],['send','--id','bc-not-a-uuid','--request','invalid-test']]){
   const r=spawnSync(process.execPath,[file,...args,'--repo','.'],{input:'test',encoding:'utf8'});
   assert.equal(r.status,1);assert.match(r.stderr,/--request required|session UUID/);
 }
});
