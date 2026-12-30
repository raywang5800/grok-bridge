import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import protobuf from 'protobufjs/minimal.js';

const key='test-request', keyHash=createHash('sha256').update(key).digest('hex');
const entry=fileURLToPath(new URL('../grok-bridge',import.meta.url));
function fixture(t,fresh=false){
 const dir=fs.realpathSync(fs.mkdtempSync(os.tmpdir()+'/grok-receipt-'));
 const id=randomUUID();
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=name=>dir+'/'+name;
 fs.mkdirSync(file('repo'));
 const receipt='.local/state/grok-bridge/'+keyHash+'.json';
 const read=name=>JSON.parse(fs.readFileSync(file(name)));
 const save=(name,value)=>fs.writeFileSync(file(name),JSON.stringify(value));
 if(!fresh){
   const native='agent-host/sessions/'+id;
   fs.mkdirSync(file(native),{recursive:true});
   fs.writeFileSync(file(native+'/session.sqlite'),'');
   save('cli',['first']);save('desktop',['first']);
 }
 const run=(op,overrides={},input='test-prompt')=>{
   const args=['--import',new URL('fixture.mjs',import.meta.url).href,entry,op,'--repo',file('repo'),'--request',key];
   if(op!=='new')args.push('--id',id);
   if(overrides.INLINE)args.push('--no-tools');
   const env={HOME:dir,REPLY:'test-answer',STOP:'end_turn',ACTUAL:'grok-4.6\nhigh',...overrides};
   const r=spawnSync(process.execPath,args,{cwd:dir,env,input,encoding:'utf8'});
   return {status:r.status,error:r.stderr,out:r.stdout?JSON.parse(r.stdout):{}};
 };
 const once=()=>assert.equal(fs.readFileSync(file('sends'),'utf8'),'1');
 return {run,read,save,once,receipt,file,id};
}
function compaction(t){
 const f=fixture(t);
 const bytes=x=>Buffer.from(x),ref=x=>bytes(x).toString('base64');
 const prev=['sys','meta','summary0','u23','a23','u24','a24'];
 const base=Array.from({length:24},(_,i)=>'turn-'+i);
 const common={lastRun:{status:'TURN_RUN_STATUS_COMPLETED'}};
 const desktop={...common,rootPromptMessagesJson:prev.map(ref),summaryArchives:['first']};
 const next={...common,rootPromptMessagesJson:['sys','meta','summary1','u25','a25'].map(ref),summaryArchives:['first','second']};
 const agent=protobuf.Writer.create().uint32(10).bytes(bytes('u25')).uint32(18).bytes(bytes('a25')).finish();
 const blocks={'answer-ref':ref(protobuf.Writer.create().uint32(10).bytes(agent).finish())};
 const archive=input=>{
   const w=protobuf.Writer.create();
   for(const v of input)w.uint32(10).bytes(bytes(v));
   blocks.second=ref(w.uint32(34).bytes(bytes('summary1')).finish());
   f.save('blobs',blocks);
 };
 archive(prev);
 for(const side of ['cli','desktop']){
   f.save(side,base);f.save(side+'.context',desktop);
 }
 f.save('next.context',next);
 return {...f,desktop,next,prev,archive,ref};
}
for(const bad of ['changed summary','last only','out of order','lost headers','missing answer','summary only','other pair','swapped pair']){
 test('refuse before any desktop write: '+bad,t=>{
   const f=compaction(t), {prev,next}=f;
   if(bad==='changed summary')f.archive(prev.with(2,'other-summary'));
   if(bad==='last only')f.archive(['a24']);
   if(bad==='out of order')f.archive([...prev].reverse());
   if(bad==='lost headers')next.rootPromptMessagesJson.splice(0,2);
   const tail=({'missing answer':['u25'],'summary only':[],'other pair':['x','y'],'swapped pair':['a25','u25']})[bad];
   if(tail)next.rootPromptMessagesJson.splice(3,2,...tail.map(f.ref));
   f.save('next.context',next);
   const r=f.run('send');
   assert.equal(r.status,1,r.error);assert.equal(f.read(f.receipt).synced,false);
   assert.ok(!fs.existsSync(f.file('writes')));assert.equal(f.read('desktop').length,24);f.once();
 });
}
for(const mode of ['stale','wrong-archive','before','after']){
 test('recover checks saved compaction context and archives: '+mode,t=>{
   const f=compaction(t);
   const first=f.run('send',{INTERRUPT:mode});
   assert.equal(first.status,1,first.error);
   assert.ok(f.read(f.receipt).turnProof);
   const r=f.run('recover');
   if(['before','after'].includes(mode)){
     assert.equal(r.status,0,r.error);assert.equal(r.out.complete,true);
     assert.deepEqual(f.read('desktop.context'),{...f.next,summaryArchives:['first']});
     assert.equal(f.run('recover').out.duplicate,true);
   }else{
     assert.equal(r.status,1,r.error);assert.equal(f.read(f.receipt).complete,false);
     assert.equal(f.read(f.receipt).synced,false);
   }
   assert.equal(fs.readFileSync(f.file('writes'),'utf8'),'1');f.once();
 });
}
for(const mode of ['lost proof','source changed','archive changed','already synced but changed']){
 test('reject missing or drifted compaction evidence: '+mode,t=>{
   const f=compaction(t);
   const done=mode.startsWith('already');
   assert.equal(f.run('send',done?{}:{INTERRUPT:'before'}).status,done?0:1);
   if(mode==='lost proof'){
     const receipt=f.read(f.receipt);delete receipt.contextProof;f.save(f.receipt,receipt);
   }else if(mode==='source changed')f.save('cli.context',{...f.next,rootPromptMessagesJson:['changed']});
   else f.save('desktop.context',{...f.desktop,summaryArchives:['wrong']});
   const before=f.read('desktop.context');
   const r=f.run('recover');
   assert.equal(r.status,1,r.error);assert.notEqual(r.out.complete,true);
   assert.deepEqual(f.read('desktop.context'),before);f.once();
 });
}
test('only the current transcript index and numbered segments receive write rules',t=>{
 const f=fixture(t);
 const r=f.run('send',{CHECK_RULES:'1'});
 assert.equal(r.status,0,r.error);
 const args=f.read('permissions'),after=flag=>args.flatMap((v,i)=>v===flag?[args[i+1]]:[]);
 const dir=f.file('agent-host/projects/'+f.file('repo').replace(/[^a-zA-Z0-9]+/g,'-').slice(1)+'/agent-transcripts/'+args[1]+'/compaction/');
 assert.deepEqual(after('--allow'),['Write('+dir+'segment_[0-9][0-9][0-9].md)','Write('+dir+'INDEX.md)']);
 assert.deepEqual(after('--permission-mode'),['dontAsk']);
 assert.deepEqual(after('--tools'),['Read']);
 assert.deepEqual(after('--deny'),['mcp__*']);
});
const T=Date.parse('2026-12-29T08:00:00Z');
function readTurn(t,mode,options={}){
 const f=fixture(t),runId='test-run';
 const w=()=>protobuf.Writer.create(),encode=v=>Buffer.from(v).toString('base64');
 const msg=v=>encode(JSON.stringify(v));
 const {startedAtMs,finishedAtMs,pendingAtMs}={startedAtMs:String(T),finishedAtMs:T+8000,pendingAtMs:T+6000,...options};
 const slot={role:'assistant',content:[],id:'1',providerOptions:{cursor:{pendingToolCallStartedAtMs:T-20000,pendingToolExecutionContracts:{}}}};
 const prior=['sys','meta','old-question','summary0','slot','old-reply'];
 const resume=mode.startsWith('resume');
 const finished=mode==='completed'||mode==='ordinary'||resume;
 const refs=['old-question','old-reply','question','tools','result'];
 if(mode==='wrong-prefix')refs[1]='other';
 const agent=w().uint32(10).string('request').uint32(18).string('step');
 if(finished)agent.uint32(18).string('answer');
 agent.uint32(26).string(runId).uint32(82).string('native-id');
 const archive=w();
 for(const k of refs)archive.uint32(10).string(k);
 const text=text=>({type:'text',text});
 const cursor=v=>({cursor:v});
 const dir=f.file('agent-host/projects/'+f.file('repo').replace(/[^a-zA-Z0-9]+/g,'-').slice(1)+'/agent-transcripts/'+f.id+'/compaction');
 const body=options.content?.(dir)??'summary';
 const summary=Buffer.from(JSON.stringify({role:'user',content:body,providerOptions:cursor({isSummary:true})}));
 const summaryId=createHash('sha256').update(summary).digest();
 const packed=archive.uint32(18).string(options.archive??(mode==='summary'?'wrong':'summary')).uint32(34).bytes(summaryId).finish();
 const archiveId=createHash('sha256').update(packed).digest('base64');
 const data={
   'answer-ref':encode(w().uint32(10).bytes(agent.finish()).finish()),
   [encode('request')]:encode(w().uint32(10).string('test-prompt').finish()),
   [encode('step')]:encode(w().uint32(18).bytes(w().uint32(66).string('read').uint32(57<<3|2).string('tool-id').finish()).finish()),
   [encode('answer')]:encode(w().uint32(10).bytes(w().uint32(10).string('done').finish()).finish()),
   first:encode(w().uint32(10).string('old-question').uint32(34).string(mode==='prior-summary'?'wrong':'summary0').finish()),
   [archiveId]:encode(packed),
   [encode('summary0')]:msg({role:'user',providerOptions:cursor({isSummary:true})}),
   [encode('slot')]:msg(slot),
   [encode('question')]:msg({role:'user',content:[text('<user_query>\ntest-prompt\n</user_query>')],providerOptions:cursor({requestId:runId})}),
   [encode(summaryId)]:encode(summary),
   [encode('tools')]:msg({role:'assistant',content:[{type:'tool-call',toolName:'Read',toolCallId:'tool-id'}]}),
   [encode('result')]:msg({role:'tool',content:[{type:'tool-result',toolName:'Read',toolCallId:mode==='tool-id'?'wrong':'tool-id'}]}),
   [encode('final')]:msg({role:'assistant',content:[text('done')]})
 };
 f.save('blobs',data);
 const old={rootPromptMessagesJson:prior.map(encode),summaryArchives:['first']};
 if(resume){
   old.lastRun={status:'TURN_RUN_STATUS_INTERRUPTED',interruptReason:'TURN_INTERRUPT_REASON_CANCELLED',startedAtMs:String(T-10000),finishedAtMs:String(T-2000)};
   slot.providerOptions.cursor.pendingToolCallStartedAtMs=mode==='resume-unrelated'?T-11000:T-4000;
   if(mode==='resume-active')slot.providerOptions.cursor.pendingToolExecutionContracts.real={};
   data[encode('carried')]=msg(slot);
   f.save('blobs',data);
   prior.push('carried');
 }
 for(const s of ['cli','desktop'])f.save(s+'.context',old);
 const live=mode==='ordinary'||resume?[...prior,'question','tools','result']:['sys','meta','question',summaryId];
 if(finished)live.push('final');
 slot.providerOptions.cursor.pendingToolCallStartedAtMs=pendingAtMs;
 if(mode==='pending')slot.providerOptions.cursor.pendingToolExecutionContracts.real={};
 f.save('next.context',{rootPromptMessagesJson:live.map(encode),summaryArchives:mode==='ordinary'||resume?['first']:['first',archiveId],
   lastRun:{runId,startedAtMs,status:finished?'TURN_RUN_STATUS_COMPLETED':'TURN_RUN_STATUS_RUNNING'},
   ...(finished||pendingAtMs===null?{}:{pendingToolCalls:[JSON.stringify(slot)]})});
 const start=f.run('send',finished?{}:{ERROR:'1',STOP:'cancelled',NATIVE:'native-id'});
 if(!finished){
   assert.equal(start.status,1,start.error);
   const rec=f.read(f.receipt);
   fs.mkdirSync(f.file('logs'));
   f.save('logs/unified.jsonl',{ts:new Date(finishedAtMs).toISOString(),src:'grok-pager',sid:rec.id,msg:'agent-host live turn settled',
     ctx:{turn_id:mode==='wrong-run'?'other':runId,prompt_id:'Some("native-id")',outcome:mode==='unconfirmed'?'Completed':'Interrupted'}});
 }
 return {...f,start};
}
for(const mode of ['completed','ordinary','resume','resume-unrelated','resume-active','cancelled','wrong-run','unconfirmed','pending','summary','prior-summary','tool-id','wrong-prefix']){
 test('native read and compaction: '+mode,t=>{
   const f=readTurn(t,mode);
   if(mode==='completed'||mode==='ordinary'||mode==='resume'){
     assert.equal(f.start.status,0,f.start.error);
     assert.equal(f.start.out.complete,true);
     assert.deepEqual(f.read('desktop.context').rootPromptMessagesJson,f.read('next.context').rootPromptMessagesJson);
   }else if(mode==='cancelled'){
     const r=f.run('recover');
     assert.equal(r.status,2,r.error);
     assert.deepEqual([r.out.synced,r.out.complete,r.out.replyValid],[true,false,false]);
     assert.deepEqual(f.read('desktop'),f.read('cli'));
     const h=f.read('desktop.context');
     assert.deepEqual(h.summaryArchives,['first']);
     assert.equal(h.lastRun.status,'TURN_RUN_STATUS_INTERRUPTED');
     assert.equal(h.pendingToolCalls,undefined);
     fs.unlinkSync(f.file('logs/unified.jsonl'));
     assert.equal(f.run('recover').out.duplicate,true);
     assert.equal(fs.readFileSync(f.file('writes'),'utf8'),'1');
   }else{
     assert.equal(f.run('recover').status,1);
     assert.deepEqual(f.read('desktop'),['first']);
     assert.ok(!fs.existsSync(f.file('writes')));
   }
   f.once();
 });
}
function nativeSummary(body,dir,continuing=true){
 const hint=dir?`\n\nFull verbatim rollouts of previous segments are available at ${dir}/segment_*.md.  See ${dir}/INDEX.md for a table of contents.  Use Read to recover specific details (exact code, file paths, tool outputs) if this summary is insufficient.  Do NOT modify these files.`:'';
 const carrier=`<conversation_summary>
This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

${body}${hint}
</conversation_summary>`;
 return continuing?carrier+`\nContinue the conversation from where it left off without asking the user any further questions. Resume directly - do not acknowledge the summary, do not recap what was happening, do not preface with "I'll continue" or similar. Pick up the last task as if the break never happened.`:carrier;
}
for(const [why,options] of [
 ['placeholder before start',{pendingAtMs:T-1000}],
 ['placeholder after cancellation',{pendingAtMs:T+9000}],
 ['missing start',{startedAtMs:undefined}],
 ['malformed start',{startedAtMs:'invalid'}],
 ['end before start without placeholder',{finishedAtMs:T-1000,pendingAtMs:null}],
 ['partial number',{archive:'保留最近 10',content:()=>'保留最近 100'}],
 ['wrapped partial number',{archive:'保留最近 10',content:dir=>nativeSummary('保留最近 100',dir)}],
 ['extra prefix',{content:dir=>'extra'+nativeSummary('summary',dir)}],
 ['extra suffix',{content:dir=>nativeSummary('summary',dir)+'extra'}],
 ['other transcript',{content:dir=>nativeSummary('summary',dir+'-other')}],
 ['unknown wrapper',{content:()=>'<note>summary</note>'}]
]){
 test('reject cancelled recovery: '+why,t=>{
   const f=readTurn(t,'cancelled',options);
   const before=f.read('desktop.context');
   const r=f.run('recover');
   assert.equal(r.status,1,JSON.stringify(r.out));
   assert.equal(f.read(f.receipt).synced,false);
   assert.deepEqual(f.read('desktop.context'),before);
   assert.deepEqual(f.read('desktop'),['first']);
   assert.ok(!fs.existsSync(f.file('writes')));
   f.once();
 });
}
for(const [why,options] of [
 ['no placeholder',{pendingAtMs:null}],
 ['plain full number',{archive:'保留最近 10',content:()=>'保留最近 10'}],
 ['idle carrier',{content:()=>nativeSummary('summary',null,false)}],
 ['continue carrier with segment hint',{content:dir=>nativeSummary('summary',dir)}]
]){
 test('accept cancelled recovery: '+why,t=>{
   const f=readTurn(t,'cancelled',options);
   const r=f.run('recover');
   assert.equal(r.status,2,r.error);
   assert.deepEqual([r.out.id,r.out.synced,r.out.complete,r.out.replyValid],[f.id,true,false,false]);
   assert.deepEqual(f.read('desktop.context').rootPromptMessagesJson,f.read('cli.context').rootPromptMessagesJson);
   assert.deepEqual(f.read('desktop.context').summaryArchives,['first']);
   assert.equal(f.read('cli.context').summaryArchives.length,2);
   assert.equal(f.run('recover').out.duplicate,true);
   assert.equal(fs.readFileSync(f.file('writes'),'utf8'),'1');
   f.once();
 });
}
test('long no-tools review uses verbatim input without loosening tool or turn limits',t=>{
 const {run,once}=fixture(t,true);
 const r=run('new',{INLINE:'文'},'文'.repeat(120000));
 assert.equal(r.status,0,r.error);once();
});
for(const [failure,env] of [
 ['max_turns',{EXIT:'1',STOP:'max_turn_requests',ERROR:'1'}],
 ['cli_unconfirmed',{ERROR:'1'}],['cli_exit',{EXIT:'1'}]
]){
 test(failure+' preserves evidence for explicit sync only, never a successful review',t=>{
   const {run,read,once,receipt}=fixture(t);
   const first=run('send',{...env,NATIVE:'native-id'});
   assert.equal(first.status,1);assert.match(first.error,/Incomplete turn recorded/);
   assert.deepEqual(read('desktop'),['first']);
   const duplicate=run('send').out;
   assert.equal(duplicate.failure,failure);assert.equal(duplicate.hasTurnProof,true);
   assert.equal(duplicate.complete,false);assert.equal(duplicate.replyValid,false);
   const recovered=run('recover');
   assert.equal(recovered.status,2,recovered.error);
   assert.equal(recovered.out.synced,true);assert.equal(recovered.out.complete,false);
   assert.equal(read(receipt).failure,failure);assert.equal(read(receipt).syncFailure,undefined);
   assert.deepEqual(read('desktop'),['first','answer-ref']);
   assert.equal(run('recover').out.duplicate,true);once();
 });
}
for(const [why,env,reason] of [
 ['no request ID',{EXIT:'1'},'missing_evidence'],
 ['invalid JSON',{RAW:'broken'},'missing_evidence'],
 ['different session',{SESSION:'other',NATIVE:'native-id'},'missing_evidence'],
 ['different native request',{NATIVE:'native-id',TAIL_ID:'replacement'},'request_mismatch'],
 ['multiple turns',{NATIVE:'native-id',EXTRA:'1'},'turn_count']
]){
 test('fail closed on '+why,t=>{
   const {run,read,once,receipt}=fixture(t);
   assert.equal(run('send',{ERROR:'1',...env}).status,1);
   assert.equal(read(receipt).syncFailure,reason);
   assert.equal(run('send').out.hasTurnProof,false);
   assert.match(run('recover').error,/No saved turn evidence/);
   assert.deepEqual(read('desktop'),['first']);once();
 });
}
test('native divergence keeps both histories and rejects an altered interrupted turn',t=>{
 const {run,read,save,once,receipt}=fixture(t);
 run('send',{ERROR:'1',NATIVE:'native-id'});
 assert.match(run('recover',{INTERRUPT:'diverged'}).error,/RESULT_DIVERGED/);
 assert.equal(read(receipt).syncFailure,'history_diverged');
 assert.deepEqual(read('cli'),['first','answer-ref']);
 save('cli',['first','changed']);
 assert.match(run('recover').error,/do not match/);
 assert.deepEqual(read('desktop'),['first']);once();
});
for(const [name,env,valid,verified] of [
 ['normal',{},true,true],['blank',{REPLY:' \n'},false,true],
 ['truncated',{STOP:'max_turns'},false,true],['empty truncated',{STOP:'max_turns',REPLY:''},false,true],
 ['missing settings',{ACTUAL:''},true,false],['missing effort',{ACTUAL:'grok-4.6'},true,false],
 ['wrong model',{ACTUAL:'another\nhigh'},true,false],['wrong effort',{ACTUAL:'grok-4.6\nlow'},true,false]
]){
 test('receipt and duplicate for '+name,t=>{
   const {run,read,once,receipt}=fixture(t,true);
   const first=run('new',env),again=run('new');
   for(const r of [first,again]){
     assert.equal(r.status,valid && verified?0:2,r.error);
     assert.equal(r.out.synced,true);assert.equal(r.out.replyValid,valid);
     assert.equal(r.out.configurationVerified,verified);
     assert.equal(r.out.complete,valid && verified);
   }
   assert.deepEqual(read('desktop'),['answer-ref']);
   assert.equal(first.out.id,again.out.id);assert.equal(again.out.duplicate,true);
   assert.equal(again.out.result,undefined);assert.doesNotMatch(JSON.stringify(read(receipt)),/test-prompt|test-answer/);
   assert.match(run('new',{},'changed').error,/different input/);once();
 });
}
for(const point of ['before','after']){
 test('recover '+point+' desktop write, with no second model call',t=>{
   const {run,read,once,receipt}=fixture(t);
   assert.match(run('send',{INTERRUPT:point}).error,/interrupted/);
   assert.ok(read(receipt).turnProof);
   assert.equal(run('send').status,2);
   const recovered=run('recover');
   assert.equal(recovered.status,0,recovered.error);assert.equal(recovered.out.complete,true);
   assert.deepEqual(read('desktop'),['first','answer-ref']);
   assert.equal(run('recover').out.duplicate,true);once();
 });
}
for(const [name,side,turns] of [
 ['replaced tail','cli',['first','another']],['changed prefix','cli',['fork','answer-ref']],
 ['extra turn','cli',['first','answer-ref','extra']],['forked desktop','desktop',['first','other']]
]){
 test('refuse '+name+' during recovery',t=>{
   const {run,read,save,once,receipt}=fixture(t);
   assert.match(run('send',{INTERRUPT:'before'}).error,/interrupted/);
   save(side,turns);
   const before=read('desktop');
   assert.match(run('recover').error,/do not match|one new turn|other turns/);
   assert.deepEqual(read('desktop'),before);assert.equal(read(receipt).synced,false);once();
 });
}
test('legacy receipts and lost evidence never cause another send or an unverified write',t=>{
 const {run,read,save,once,receipt}=fixture(t);
 assert.match(run('send',{INTERRUPT:'before'}).error,/interrupted/);
 const {turnProof,synced,replyValid,configurationVerified,...old}=read(receipt);
 save(receipt,old);
 assert.match(run('recover').error,/No saved turn evidence/);
 save(receipt,{...old,complete:true});
 const legacy=run('recover');
 assert.equal(legacy.out.duplicate,true);assert.equal(legacy.out.synced,true);
 assert.equal(legacy.out.complete,false);assert.deepEqual(read('desktop'),['first']);once();
});
test('recover uses the original configuration verdict and keeps an invalid result incomplete',t=>{
 const {run,read,once}=fixture(t);
 assert.match(run('send',{INTERRUPT:'before',STOP:'max_turns',ACTUAL:''}).error,/interrupted/);
 const r=run('recover');assert.equal(r.status,2,r.error);assert.ok(r.out.synced);
 assert.equal(r.out.configurationVerified,false);assert.equal(r.out.replyValid,false);
 assert.equal(run('recover').out.duplicate,true);assert.deepEqual(read('desktop'),['first','answer-ref']);once();
});
