// Loaded only by the isolated test subprocess. Route native I/O to local fixtures,
// while exercising the real executable, receipt files and synchronization logic.
import {registerHooks} from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import protobuf from 'protobufjs/minimal.js';
export {sync,matchesRequest} from '../host.mjs';

const entry=new URL('../grok-bridge',import.meta.url).href;
registerHooks({resolve(name,ctx,next){
 if(ctx.parentURL===entry && ['./host.mjs','./stage.mjs','node:child_process'].includes(name))
   return {url:import.meta.url,shortCircuit:true};
 return next(name,ctx);
}});
export const personal=process.cwd();
export const stage=()=>fs.mkdtempSync(personal+'/stage-');
export function snapshot(){assert.fail('unexpected import')}
export const privateHost=async(tmp,id,repo,action)=>action(host('cli'));
const stat=fs.statSync;
fs.statSync=(f,...opts)=>f===personal+'/agent-host-daemon/daemon.sock'?{isSocket:()=>true}:stat(f,...opts);
const read=who=>JSON.parse(fs.readFileSync(who));
const save=(who,turns)=>fs.writeFileSync(who,JSON.stringify(turns));
function host(who){
 return {
   ready:async()=>({}),exists:async()=>fs.existsSync(who),
   create:async()=>{save(who,[]);return {}},
   history:async()=>({turns:read(who),...(fs.existsSync(who+'.context')?read(who+'.context'):{})}),close(){},
   blobs:async ids=>{
     if(fs.existsSync('blobs'))return ids.map(blobId=>({blobId,data:read('blobs')[blobId]}));
     assert.equal(who,'cli');
     assert.deepEqual(ids,['answer-ref']);
     const agent=protobuf.Writer.create().uint32(82).string(process.env.TAIL_ID || 'native-id').finish();
     const blob=protobuf.Writer.create().uint32(10).bytes(agent).finish();
     return [{data:Buffer.from(blob).toString('base64')}];
   },
   call:async(method,{history})=>{
     assert.equal(method,'ReconcileSessionHistory');
     assert.equal(who,'desktop');
     if(process.env.INTERRUPT==='diverged')return {result:'RESULT_DIVERGED'};
     if(process.env.INTERRUPT==='before')throw Error('interrupted before sync');
     save(who,history.turns);
     if(history.rootPromptMessagesJson){
       const {turns,...context}=history;
       if(process.env.INTERRUPT==='wrong-archive')context.summaryArchives=['wrong'];
       if(process.env.INTERRUPT==='stale')context.rootPromptMessagesJson=read(who+'.context').rootPromptMessagesJson;
       save(who+'.context',context);
       fs.appendFileSync('writes','1');
     }
     if(process.env.INTERRUPT==='after')throw Error('interrupted after sync');
     return {result:'RESULT_CAUGHT_UP'};
   }
 };
}
export const connect=()=>host('desktop');
export function execFileSync(command,args){
 assert.equal(command,'grok');assert.equal(args[0],'inspect');
 return JSON.stringify({projectRoot:personal+'/repo'});
}
export function spawnSync(command,args){
 if(command==='lsof')return {status:1,stdout:''};
 assert.equal(command,'grok');
 if(process.env.CHECK_RULES)save('permissions',args);
 if(process.env.INLINE){
   assert.ok(args.includes('--verbatim'));
   assert.equal(args[args.indexOf('--max-turns')+1],'1');
   assert.equal(args[args.lastIndexOf('--deny')+1],'Read');
   assert.equal(fs.readFileSync(args[args.indexOf('--prompt-file')+1],'utf8'),process.env.INLINE.repeat(120000));
 }
 fs.appendFileSync('sends','1');
 const id=args[1],dir=personal+'/agent-host/sessions/'+id;
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(dir+'/session.sqlite','');
 if(process.env.ACTUAL)fs.writeFileSync(dir+'/grok-session-effort',process.env.ACTUAL);
 const added=process.env.EXTRA?['extra','answer-ref']:['answer-ref'];
 save('cli',[...(args[0]==='--resume'?read('cli'):[]),...added]);
 if(fs.existsSync('next.context'))save('cli.context',read('next.context'));
 return {status:Number(process.env.EXIT || 0),stdout:process.env.RAW || JSON.stringify({
   sessionId:process.env.SESSION || id,requestId:process.env.NATIVE,is_error:!!process.env.ERROR,
   result:process.env.REPLY,stopReason:process.env.STOP})};
}
