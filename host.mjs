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

// Native CLI 2.0.25 records the JSON requestId on AgentTurn (field 10).
// A failed command may still have appended a turn. UUID and turn count alone
// cannot establish that it was ours.
export async function matchesRequest(cli,turn,requestId){
 const [blob]=await cli.blobs([turn]);
 const [agent]=byteFields(Buffer.from(blob.data,'base64'),1);
 if(!agent)return false;
 const ids=byteFields(agent,10);
 return ids.length===1 && Buffer.from(ids[0]).toString()===requestId;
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
   if(!equal(refs(a),refs(b)))throw new Error('Different message history at turn '+(i+1),{cause:'history_diverged'});
 }
}
const conflict=()=>new Error('Compaction histories do not line up. Do not force sync or resend.',{cause:'history_diverged'});
async function block(host,id){
 const [blob]=await host.blobs([id]);
 if(!blob?.data || (blob.blobId && blob.blobId!==id))throw conflict();
 return Buffer.from(blob.data,'base64');
}

// A native resume regenerates two introductory messages. Never discard the
// headers wholesale: retain the rules, actual workspace, tool policy and text.
function stableIntro(message,index){
 const cursor=message.providerOptions?.cursor;
 if(index===0){
   const fp=cursor?.systemPromptFingerprint;
   if(message.role!=='system'||!fp||typeof fp!=='object')throw conflict();
   for(const k of ['mcp','rules','featureFlags']){
     if(!(k in fp))continue;
     if(typeof fp[k]!=='string')throw conflict();
     delete fp[k];
   }
 }else{
   const span=cursor?.userInfoCursorCatalogSpan;
   if(message.role!=='user'||cursor?.requestId||cursor?.isSummary||!cursor?.userInfoRenderedWorkspaceFolders||
      !Number.isInteger(cursor.userInfoSummarizationEpoch)||!Number.isInteger(span?.start)||!Number.isInteger(span.end)||
      !message.content?.startsWith('<user_info>')||!message.content.endsWith('</dynamic_tools>'))throw conflict();
   delete cursor.userInfoSummarizationEpoch;
   delete span.start;
   delete span.end;
   for(const tag of ['git_status','dynamic_tool_namespaces']){
     const start='<'+tag+'>',end='</'+tag+'>';
     const [before,body,...rest]=message.content.split(start);
     if(rest.length||!body||before.includes(end)||body.split(end).length!==2)throw conflict();
     const closing=body.indexOf(end);
     if(/<\/?(?:rules|user_info|user_query|system_reminder)>/.test(body.slice(0,closing)))throw conflict();
     message.content=before+start+body.slice(closing);
   }
 }
 return message;
}
async function sameContext(source,dest,prior,next){
 if(prior.length!==next.length||!equal(prior.slice(2),next.slice(2)))return false;
 for(let i=0;i<Math.min(2,prior.length);i++){
   if(prior[i]===next[i])continue;
   const a=stableIntro(JSON.parse(await block(dest,prior[i])),i);
   const b=stableIntro(JSON.parse(await block(source,next[i])),i);
   if(!equal(a,b))return false;
 }
 return true;
}

// AgentTurn points either to the messages themselves or to native display
// blocks. For separate blocks only a fully matched text exchange is supported.
async function checkTail(source,turns,tail,runId){
 let offset=0;
 for(const id of turns){
   const agents=byteFields(await block(source,id),1);
   if(agents.length!==1)throw conflict();
   const inputs=byteFields(agents[0],1),steps=byteFields(agents[0],2);
   if(inputs.length!==1||!steps.length||!inputs[0].length||steps.some(b=>!b.length))throw conflict();
   const refs=[...inputs,...steps].map(b=>b.toString('base64'));
   if(equal(tail.slice(offset,offset+refs.length),refs)){
     offset+=refs.length;
     continue;
   }
   if(runId&&turns.length===1&&byteFields(agents[0],3).length)
     return verifyReadSteps(source,agents[0],runId,tail[0],tail.slice(1),false);
   if(steps.length!==1||offset+2>tail.length)throw conflict();
   const [user,reply]=await Promise.all(tail.slice(offset,offset+2).map(async key=>JSON.parse(await block(source,key))));
   const query=user.content?.[0]?.text?.match(/^(?:<timestamp>[^<]*<\/timestamp>\s*)?<user_query>\n([\s\S]+)\n<\/user_query>$/)?.[1];
   const answers=Array.isArray(reply.content)?reply.content.filter(x=>x.type==='text'):[];
   if(user.role!=='user'||user.content.length!==1||user.content[0].type!=='text'||!query?.trim()||
      reply.role!=='assistant'||answers.length!==1||!answers[0].text?.trim()||
      reply.content.some(part=>!['text','reasoning'].includes(part.type)))throw conflict();
   const input=byteFields(await block(source,refs[0]),1),step=await block(source,refs[1]);
   const output=byteFields(step,1).flatMap(m=>byteFields(m,1));
   if(input.length!==1||input[0].toString()!==query||byteFields(step,2).length||
      output.length!==1||output[0].toString()!==answers[0].text)throw conflict();
   offset+=2;
 }
 if(offset!==tail.length)throw conflict();
}
// The native host sometimes saves an empty assistant slot while closing a
// cancelled turn. A real tool request or execution contract is never discarded.
function emptySlot(m){
 const c=m.providerOptions?.cursor;
 return m.role==='assistant' && equal(m.content,[]) && Number.isFinite(c?.pendingToolCallStartedAtMs) &&
   equal(c.pendingToolExecutionContracts,{}) && Object.keys(m).every(k=>['role','content','id','providerOptions'].includes(k)) &&
   Object.keys(c).every(k=>['pendingToolCallStartedAtMs','pendingToolExecutionContracts'].includes(k));
}

// The native host serializes run times as int64 strings and slot times as
// numbers. Require the same window on recovery and on the following resume.
function checkCancellationWindow(startedAtMs,finishedAtMs,slot){
 const [start,end]=[startedAtMs,finishedAtMs].map(v=>typeof v==='string'&&/^\d+$/.test(v)?Number(v):v);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=0||end<start)throw conflict();
 if(slot){
   const at=slot.providerOptions.cursor.pendingToolCallStartedAtMs;
   if(!Number.isSafeInteger(at)||at<start||at>end)throw conflict();
 }
}

// Mid-turn compaction keeps the current question before the new summary.
// The archive contains the old dialogue, then the steps already executed.
async function verifyReadTurn(source,history,prior,archived,summary,raw,interruption,compactionDir){
 const next=history.rootPromptMessagesJson;
 const message=async id=>JSON.parse(await block(source,id));
 const agents=byteFields(await block(source,history.turns.at(-1)),1);
 const replacement=await message(summary);
 const bodies=byteFields(raw,2),archiveText=bodies[0]?.toString();
 if(agents.length!==1||replacement.role!=='user'||
    !replacement.providerOptions?.cursor?.isSummary||bodies.length!==1||!archiveText?.trim())throw conflict();
 if(replacement.content!==archiveText){
   // Reconstruct only the host's idle and continuation wrappers. The
   // optional Read hint must point to this session, never a supplied path.
   const prefix='<conversation_summary>\nThis session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n';
   const resume=`\nContinue the conversation from where it left off without asking the user any further questions. Resume directly - do not acknowledge the summary, do not recap what was happening, do not preface with "I'll continue" or similar. Pick up the last task as if the break never happened.`;
   const hints=[''];
   if(compactionDir)hints.push(`\n\nFull verbatim rollouts of previous segments are available at ${compactionDir}/segment_*.md.  See ${compactionDir}/INDEX.md for a table of contents.  Use Read to recover specific details (exact code, file paths, tool outputs) if this summary is insufficient.  Do NOT modify these files.`);
   if(!hints.some(hint=>{
     const carrier=prefix+archiveText+hint+'\n</conversation_summary>';
     return replacement.content===carrier||replacement.content===carrier+resume;
   }))throw conflict();
 }

 let old=prior.slice(2);
 if(!equal(archived.slice(0,old.length),old)){
   // The native archive excludes the preceding summary and its empty
   // assistant slot. Prove both from the preceding archive, in order.
   const prev=history.summaryArchives.at(-2);
   if(!prev||old.length<3)throw conflict();
   const last=await block(source,prev);
   if(byteFields(last,4)[0]?.toString('base64')!==old[1]||
      !byteFields(last,1).some(ref=>ref.toString('base64')===old[0])||
      !(await message(old[1])).providerOptions?.cursor?.isSummary||
      !emptySlot(await message(old[2])))throw conflict();
   old=[old[0],...old.slice(3)];
 }
 if(!equal(archived.slice(0,old.length),old)||archived[old.length]!==next[2])throw conflict();
 const tail=[...archived.slice(old.length+1),...next.slice(4)];
 await verifyReadSteps(source,agents[0],history.lastRun.runId,next[2],tail,interruption);
}

async function verifyReadSteps(source,agent,run,question,tail,interruption){
 if(!run||byteFields(agent,3)[0]?.toString()!==run||!question)throw conflict();
 const current=JSON.parse(await block(source,question));
 const input=byteFields(agent,1),steps=byteFields(agent,2);
 if(current.role!=='user'||current.providerOptions?.cursor?.requestId!==run||
    !Array.isArray(current.content)||!current.content.every(p=>p.type==='text')||
    current.content.slice(0,-1).some(p=>!/^<system_reminder>[\s\S]*<\/system_reminder>$/.test(p.text.trim())))throw conflict();
 const query=current.content.at(-1)?.text?.match(/^(?:<timestamp>[^<]*<\/timestamp>\s*)?<user_query>\n([\s\S]+)\n<\/user_query>$/)?.[1];
 if(!query||input.length!==1||byteFields(await block(source,input[0].toString('base64')),1)[0]?.toString()!==query)throw conflict();
 const open=new Map();
 let offset=0,answer=false;
 for(const key of tail){
   const m=JSON.parse(await block(source,key));
   if(!Array.isArray(m.content)||!m.content.length)throw conflict();
   for(const part of m.content){
     if(m.role==='tool'&&part.type==='tool-result'&&part.toolCallId&&open.get(part.toolCallId)===part.toolName){
       open.delete(part.toolCallId);
       continue;
     }
     if(m.role!=='assistant'||offset>=steps.length)throw conflict();
     const step=await block(source,steps[offset++].toString('base64'));
     if(part.type==='reasoning'&&byteFields(step,3).length===1)continue;
     const texts=byteFields(step,1);
     if(part.type==='text'&&part.text?.trim()&&texts.length===1&&byteFields(texts[0],1)[0]?.toString()===part.text){
       answer=true;
       continue;
     }
     const tool=byteFields(step,2)[0];
     if(part.type!=='tool-call'||!tool||!part.toolCallId||open.has(part.toolCallId)||
        !['Read','GetDynamicTools'].includes(part.toolName)||
        !byteFields(tool,part.toolName==='Read'?8:44).length||byteFields(tool,57)[0]?.toString()!==part.toolCallId)throw conflict();
     open.set(part.toolCallId,part.toolName);
     answer=false;
   }
 }
 if(open.size||offset!==steps.length||!offset||(!interruption&&!answer))throw conflict();
}
export async function reconcile(dest,source,history,base,previous){
 const sessionId=dest.sessionId;
 const sent=new Set();
 for(;;){
   await dest.ready();
   const current=await dest.history();
   if(!equal(current.turns,base) || previous && (!equal(current.summaryArchives,previous.summaryArchives) ||
      !equal(current.rootPromptMessagesJson,previous.rootPromptMessagesJson)))
     throw new Error('Desktop or CLI history changed while syncing. Re-read first.');
   const {result,missingBlobIds=[]}=await dest.call('ReconcileSessionHistory',{sessionId,history});
   if(/_(CAUGHT_UP|EQUAL)$/.test(result))break;
   if(result==='RESULT_DIVERGED')throw new Error('Host declined history: RESULT_DIVERGED. Inspect both histories. Do not force sync or resend.',{cause:'history_diverged'});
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
 if(!equal(saved.rootPromptMessagesJson??[],history.rootPromptMessagesJson??[]) ||
    !equal(saved.summaryArchives??[],history.summaryArchives??[]))throw new Error('Compaction state failed read-back. Inspect both sides.');
 return saved;
}
export async function sync(source,dest,{title,expected,sourceTurns,verifyContext,interruption,compactionDir}={}){
 const row=await source.ready(), history=await source.history();
 if(expected && !equal(history.turns,sourceTurns))throw new Error('CLI history changed before sync. Do not resend.');
 const exists=await dest.exists();
 if(!exists && expected?.length)throw new Error('Original session no longer present');
 const before=exists?await dest.ready():await dest.create();
 const previous=await dest.history(),base=previous.turns;
 if(expected && !equal(base,expected) && !equal(base,[...expected,history.turns.at(-1)]))
   throw new Error('Desktop received other turns. Re-read first.',{cause:'history_diverged'});
 if(verifyContext)verifyContext(history,previous,base.length>expected.length);
 else if(expected && base.length>expected.length)throw conflict();
 await comparePrefix(source,dest,history.turns,base);
 // Native hosts reject changes to an existing archive list, even on a
 // straight append. Keep each archive local and carry the active context.
 const incoming=history.summaryArchives??[],local=previous.summaryArchives??[];
 const compacted=base.length>0 && history.turns.length>base.length && (incoming.length||local.length);
 if(compacted){
   const prior=previous.rootPromptMessagesJson, next=history.rootPromptMessagesJson;
   if(!equal(history.turns.slice(0,base.length),base)||!prior?.length||!next?.length)throw conflict();
   if(interruption){
     const pending=history.pendingToolCalls??[];
     const slot=pending.length?JSON.parse(pending[0]):undefined;
     if(!verifyContext||history.lastRun?.runId!==interruption.runId||
        !['TURN_RUN_STATUS_RUNNING','TURN_RUN_STATUS_INTERRUPTED'].includes(history.lastRun.status)||
        pending.length>1||(pending.length&&!emptySlot(slot)))throw conflict();
     checkCancellationWindow(history.lastRun.startedAtMs,interruption.finishedAtMs,slot);
   }else if(history.lastRun?.status!=='TURN_RUN_STATUS_COMPLETED'||history.pendingToolCalls?.length)throw conflict();
   let start=prior.length;
   let midTurn=false;
   const prefix=next.slice(0,start);
   if(!equal(prior,prefix) && !(prior.length>2 && await sameContext(source,dest,prior,prefix))){
     if(!incoming.length)throw conflict();
     const raw=await block(source,incoming.at(-1));
     const archived=byteFields(raw,1).map(b=>b.toString('base64')),summaries=byteFields(raw,4);
     if(summaries.length!==1)throw conflict();
     const summary=summaries[0].toString('base64'),at=next.indexOf(summary);
     if(!summary||prior.includes(summary)||next.lastIndexOf(summary)!==at)throw conflict();
     if(at===3 && prior.length>2 && history.turns.length===base.length+1 && verifyContext){
       if(!await sameContext(source,dest,prior.slice(0,2),next.slice(0,2)))throw conflict();
       await verifyReadTurn(source,history,prior,archived,summary,raw,interruption,compactionDir);
       midTurn=true;
     }else if(!await sameContext(source,dest,prior,archived))throw conflict();
     else if(prior.length>2){
       if(at!==2||!await sameContext(source,dest,prior.slice(0,2),next.slice(0,2)))throw conflict();
     }else if(at!==0)throw conflict();
     start=at+1;
   }
   if(interruption){
     if(!midTurn)throw conflict();
     history.lastRun={...history.lastRun,status:'TURN_RUN_STATUS_INTERRUPTED',interruptReason:'TURN_INTERRUPT_REASON_CANCELLED',finishedAtMs:interruption.finishedAtMs};
     delete history.pendingToolCalls;
   }
   if(!midTurn){
     // Native resume moves the cancelled turn's pending placeholder into
     // the transcript. Keep it in history, but not in the new exchange.
     const last=previous.lastRun;
     if(verifyContext&&last?.status==='TURN_RUN_STATUS_INTERRUPTED'&&
        last.interruptReason==='TURN_INTERRUPT_REASON_CANCELLED'&&next[start]){
       const slot=JSON.parse(await block(source,next[start]));
       if(emptySlot(slot)){
         checkCancellationWindow(last.startedAtMs,last.finishedAtMs,slot);
         start++;
       }
     }
     await checkTail(source,history.turns.slice(base.length),next.slice(start),verifyContext&&history.lastRun.runId);
   }
   history.summaryArchives=previous.summaryArchives;
 }
 history.turns.splice(0,base.length,...base);
 const saved=history.turns.length>base.length?await reconcile(dest,source,history,base,previous):previous;
 if(interruption&&(saved.lastRun?.status!=='TURN_RUN_STATUS_INTERRUPTED'||saved.lastRun.runId!==interruption.runId||
    saved.lastRun.interruptReason!=='TURN_INTERRUPT_REASON_CANCELLED'||saved.pendingToolCalls?.length))
   throw new Error('Cancellation state failed read-back. Inspect both sides. Do not resend.',{cause:'history_changed'});
 const name=title || (!exists && row.title);
 if(name && name!==before.title)await dest.title(name);
 const after=await dest.ready();
 if(name && after.title!==name)throw new Error('Title failed read-back');
 return history.turns;
}
