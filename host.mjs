import http2 from 'node:http2';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import protobuf from 'protobufjs/minimal.js';
import {isDeepStrictEqual as equal} from 'node:util';

export function connect(socket, sessionId, project) {
 const clientInstanceId=randomUUID();
 const transport=http2.connect('http://localhost',{createConnection:()=>net.connect({path:socket})});
 transport.on('error',err=>transport.destroy(err));
function call(name,body,ms=60000){
 return new Promise((resolve,reject)=>{
  const r=transport.request({':method':'POST',':path':'/agent.v1.AgentHostService/'+name,'content-type':'application/json','connect-protocol-version':'1'});
  let status,data='';
  r.on('response',h=>status=h[':status']);
  r.setTimeout(ms,()=>r.destroy(new Error(name+' timeout')));
  r.on('error',reject);
  r.setEncoding('utf8');
  r.on('data',x=>data+=x);
  r.on('end',()=>{
   if(status!==200)return reject(new Error(name+' '+status+' '+data.slice(0,250)));
   resolve(JSON.parse(data||'{}'));
  });
  r.end(JSON.stringify(body));
 });
}
async function watch(handle,timeout=60000){
 const r=transport.request({':method':'POST',':path':'/agent.v1.AgentHostService/AttachSession','content-type':'application/connect+json','connect-protocol-version':'1'});
 const msg=Buffer.from(JSON.stringify({sessionId,clientInstanceId,includeSavedConversationState:true}));
 const hdr=Buffer.alloc(5);hdr.writeUInt32BE(msg.length,1);
 let pending=Buffer.alloc(0),status;
 r.on('response',h=>status=h[':status']);
 const timer=setTimeout(()=>r.close(http2.constants.NGHTTP2_CANCEL),timeout);
 r.end(Buffer.concat([hdr,msg]));
 try{
  for await (const block of r){
   if(status!==200) throw new Error('AttachSession '+status+' '+block.toString().slice(0,210));
   pending=Buffer.concat([pending,block]);
   while(pending.length>=5){
    const n=pending.readUInt32BE(1);
    if(pending.length<5+n)break;
    const flags=pending[0],event=JSON.parse(pending.subarray(5,5+n).toString());
    pending=pending.subarray(5+n);
    if(flags===2){if(event.error)throw new Error(event.error.message);return;}
    if(await handle(event))return;
   }
  }
 }finally{clearTimeout(timer);r.close(http2.constants.NGHTTP2_CANCEL)}
}
 async function info() {
   const {sessions=[]}=await call('ListSessions',{sessionId,workspacePathsFilter:[project],includeArchived:true,limit:1,local:{}});
   const row=sessions.find(x=>x.sessionId===sessionId);
   if(!row || row.cloud || !equal(row.workspace?.workspacePaths,[project]))throw new Error('Session missing, non-local, or assigned to another directory');
   return row;
 }
 async function ready(){
   const row=await info();
   if(row.runningTurnId || row.queuedTurnIds?.length || !row.status?.endsWith('_IDLE') || row.marks?.isArchived)
     throw new Error('Session active, queued or archived. No changes made to this turn.');
   return row;
 }
 async function history(){
   let state;
   await watch(e=>{state=e.conversationState;return !!state});
   if(!state)throw new Error('No saved conversation state');
   state.turns??=[];
   return state;
 }
 async function create(){
   await call('CreateSession',{sessionId,sessionOptions:{workspacePaths:[project]},clientInstanceId,local:{}});
   return ready();
 }
 async function blobs(blobIds){
   const {blobs=[],missingBlobIds=[]}=await call('GetSessionBlobs',{sessionId,blobIds});
   if(missingBlobIds.length || blobs.length!==new Set(blobIds).size)throw new Error('Incomplete source history');
   return blobs;
 }
 return {sessionId,ready,info,history,create,blobs,call,
   exists:async()=>!!(await call('HasSession',{sessionId})).exists,
   title:title=>call('SetSessionTitle',{sessionId,title}),
   close:()=>transport.destroy()};
}
function byteFields(buf,n){
 const r=protobuf.Reader.create(buf),values=[];
 while(r.pos<r.len){
   let tag=r.uint32();
   if(tag===(n<<3|2)) values.push(r.bytes());
   else r.skipType(tag&7);
 }
 return values;
}

// A CLI resume can re-encode desktop-only metadata. Never replace existing turns.
export async function comparePrefix(source,target,incoming,saved){
 if(saved.length>incoming.length)throw new Error('Destination has more history than source');
 for(const [i,id] of saved.entries()){
   if(id===incoming[i])continue;
   const [[a],[b]]=await Promise.all([source.blobs([incoming[i]]),target.blobs([id])]);
   const refs=({data})=>{
     const [agent]=byteFields(Buffer.from(data,'base64'),1);
     if(!agent || !byteFields(agent,1).length)throw new Error('Unrecognized prior turn');
     return [byteFields(agent,1),byteFields(agent,2)];
   };
   if(!equal(refs(a),refs(b)))throw new Error('Different message history at turn '+(i+1));
 }
}
export async function reconcile(dest,source,history,base){
 const sessionId=dest.sessionId;
 const sent=new Set();
 for(;;){
   await dest.ready();
   if(!equal((await dest.history()).turns,base))throw new Error('Desktop or CLI history changed while syncing. Re-read first.');
   const {result,missingBlobIds=[]}=await dest.call('ReconcileSessionHistory',{sessionId,history});
   if(/_(CAUGHT_UP|EQUAL)$/.test(result))break;
   if(!result?.endsWith('_MISSING_BLOBS') || !missingBlobIds.length)throw new Error('Host declined history: '+result);
   const ids=[...new Set(missingBlobIds)];
   if(ids.every(id=>sent.has(id)))throw new Error('Host still reports missing history blocks');
   for(let k=0;k<ids.length;k+=48){
     const blobs=await source.blobs(ids.slice(k,k+48));
     await dest.call('PutSessionBlobs',{sessionId,blobs});
     for(const b of blobs)sent.add(b.blobId);
   }
 }
 const saved=await dest.history();
 if(!equal(saved.turns,history.turns))throw new Error('History failed read-back');
 return saved;
}
export async function sync(source,dest,{title,expected,sourceTurns}={}){
 const row=await source.ready(), history=await source.history();
 if(expected && !equal(history.turns,sourceTurns))throw new Error('CLI history changed before sync. Do not resend.');
 const exists=await dest.exists();
 if(!exists && expected?.length)throw new Error('Original session no longer present');
 const before=exists?await dest.ready():await dest.create();
 const base=(await dest.history()).turns;
 if(expected && !equal(base,expected) && !equal(base,[...expected,history.turns.at(-1)]))
   throw new Error('Desktop received other turns. Re-read first.');
 await comparePrefix(source,dest,history.turns,base);
 history.turns.splice(0,base.length,...base);
 if(history.turns.length>base.length)await reconcile(dest,source,history,base);
 const name=title || (!exists && row.title);
 if(name && name!==before.title)await dest.title(name);
 const after=await dest.ready();
 if(name && after.title!==name)throw new Error('Title failed read-back');
 return history.turns;
}
