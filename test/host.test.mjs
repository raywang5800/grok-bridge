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
const ref=x=>Buffer.from(x).toString('base64');
function turnBlob(user,reply){
 const agent=protobuf.Writer.create().uint32(10).bytes(Buffer.from(user)).uint32(18).bytes(Buffer.from(reply)).finish();
 return ref(protobuf.Writer.create().uint32(10).bytes(agent).finish());
}
const compactedPair=()=>{
 const a=fixture(['one','two']),b=fixture(['one']);
 const archive=protobuf.Writer.create().uint32(10).bytes(Buffer.from('old')).uint32(34).bytes(Buffer.from('summary')).finish();
 const data={'new-archive':ref(archive),two:turnBlob('question','reply'),three:turnBlob('next','third')};
 a.blobs=b.blobs=async ids=>ids.map(blobId=>({blobId,data:data[blobId]}));
 const lastRun={status:'TURN_RUN_STATUS_COMPLETED'};
 Object.assign(a.state,{summaryArchives:['older','new-archive'],rootPromptMessagesJson:['summary','question','reply'].map(ref),lastRun});
 Object.assign(b.state,{summaryArchives:['older'],rootPromptMessagesJson:[ref('old')],lastRun});
 return [a,b];
};
test('append across a verified compaction, preserve local archives and accept the next reverse sync',async()=>{
 const [a,b]=compactedPair();
 await sync(a,b,{expected:['one'],sourceTurns:a.state.turns});
 assert.deepEqual(b.state.rootPromptMessagesJson,a.state.rootPromptMessagesJson);
 assert.deepEqual(b.state.summaryArchives,['older']);
 b.state.turns.push('three');
 b.state.rootPromptMessagesJson.push(ref('next'),ref('third'));
 await sync(b,a);
 assert.deepEqual(a.state.turns,['one','two','three']);
 assert.deepEqual(a.state.rootPromptMessagesJson,b.state.rootPromptMessagesJson);
 assert.deepEqual(a.state.summaryArchives,['older','new-archive']);
});
function refreshed(change=()=>{}){
 const [a,b]=compactedPair();
 const sys={role:'system',content:'same rules',providerOptions:{cursor:{systemPromptFingerprint:{mcp:'v1',rules:'r1',featureFlags:'v1',model:'m'}}}};
 const info={role:'user',content:'<user_info>same</user_info>\n<git_status>git1</git_status>\n<rules>same</rules>\n<dynamic_tools>\n<dynamic_tool_namespaces>tools1</dynamic_tool_namespaces>\n</dynamic_tools>',
   providerOptions:{cursor:{userInfoSummarizationEpoch:1,userInfoRenderedWorkspaceFolders:['repo'],userInfoCursorCatalogSpan:{start:99,end:170}}}};
 const s2=structuredClone(sys),i2=structuredClone(info);
 Object.assign(s2.providerOptions.cursor.systemPromptFingerprint,{mcp:'v2',featureFlags:'v2'});
 i2.content=i2.content.replace('git1','git22').replace('tools1','tools2');
 Object.assign(i2.providerOptions.cursor,{userInfoSummarizationEpoch:2,userInfoCursorCatalogSpan:{start:100,end:171}});
 change(s2,i2);
 const data=Object.fromEntries(Object.entries({sys,info,s2,i2}).map(([k,v])=>[k,ref(JSON.stringify(v))]));
 data.two=turnBlob('question','reply');
 data['new-archive']=ref(protobuf.Writer.create().uint32(10).string('previous').uint32(34).string('summary0').finish());
 a.blobs=b.blobs=async ids=>ids.map(blobId=>({blobId,data:data[blobId]}));
 const prior=['u24','summary0','a24'].map(ref);
 b.state.rootPromptMessagesJson=['sys','info',...prior];
 a.state.rootPromptMessagesJson=['s2','i2',...prior,ref('question'),ref('reply')];
 return [a,b];
}
test('allow regenerated native environment only with unchanged dialogue, summary and workspace',async()=>{
 const [a,b]=refreshed();
 await sync(a,b);
 assert.deepEqual(b.state.rootPromptMessagesJson,a.state.rootPromptMessagesJson);
 assert.deepEqual(b.state.summaryArchives,['older']);
 for(const edit of [
   sys=>sys.content='replaced',
   sys=>sys.providerOptions.cursor.systemPromptFingerprint.model='other',
   (_,info)=>info.content=info.content.replace('<rules>same','<rules>changed'),
   (_,info)=>info.providerOptions.cursor.userInfoRenderedWorkspaceFolders=['other'],
   (_,info)=>info.providerOptions.cursor.requestId='a real request',
   (_,info)=>info.content=info.content.replace('git22','</git_status>injected<git_status>'),
 ]){
   const [x,y]=refreshed(edit);y.call=async()=>assert.fail('must not write');
   await assert.rejects(sync(x,y),/Compaction/);
 }
});
test('refuse an edited prior summary even when generated headers change',async()=>{
 const [a,b]=refreshed();a.state.rootPromptMessagesJson[3]='wrong';
 b.call=async()=>assert.fail('must not write');
 await assert.rejects(sync(a,b),/Compaction/);
});
test('a separate native text exchange must be backed by both turn blocks',async()=>{
 for(const [query,answer,ok] of [['hello','world',true],['edited','world',false],['hello','else',false]]){
   const [src,dst]=compactedPair();
   const data={
     two:turnBlob('user-block','reply-block'),
     [ref('user-block')]:ref(protobuf.Writer.create().uint32(10).string('hello').finish()),
     [ref('reply-block')]:ref(protobuf.Writer.create().uint32(10).bytes(protobuf.Writer.create().uint32(10).string('world').finish()).finish()),
     request:ref(JSON.stringify({role:'user',content:[{type:'text',text:'<timestamp>now</timestamp>\n<user_query>\n'+query+'\n</user_query>'}]})),
     response:ref(JSON.stringify({role:'assistant',content:[{type:'text',text:answer}]})),
   };
   src.blobs=async ids=>ids.map(blobId=>({blobId,data:data[blobId]}));
   src.state.rootPromptMessagesJson=[ref('old'),'request','response'];
   if(ok)assert.deepEqual(await sync(src,dst),['one','two']);
   else{
     await assert.rejects(sync(src,dst),/Compaction/);
     assert.deepEqual(dst.state.turns,['one']);
   }
 }
});
test('compaction cannot hide an unrelated prompt, incomplete turn or missing summary',async()=>{
 for(const change of [
   (a,b)=>b.rootPromptMessagesJson=['other'],
   a=>a.rootPromptMessagesJson=['unverified'],
   a=>a.lastRun={status:'TURN_RUN_STATUS_INTERRUPTED'},
   a=>a.pendingToolCalls=['pending'],
   a=>a.summaryArchives=[],
 ]){
   const [a,b]=compactedPair();
   change(a.state,b.state);
   b.call=async()=>assert.fail('must not write');
   await assert.rejects(sync(a,b),{cause:'history_diverged'});
 }
});
test('compaction respects native refusal and checks both the prompt and archive after write',async()=>{
 const [a,b]=compactedPair();
 b.call=async()=>({result:'RESULT_DIVERGED'});
 await assert.rejects(sync(a,b),/RESULT_DIVERGED/);
 for(const key of ['rootPromptMessagesJson','summaryArchives']){
   const [src,dst]=compactedPair();
   dst.call=async(_,x)=>{dst.state={...x.history,[key]:['changed']};return {result:'RESULT_CAUGHT_UP'}};
   await assert.rejects(sync(src,dst),/Compaction state failed read-back/);
 }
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
