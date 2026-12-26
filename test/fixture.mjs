// Loaded only by the isolated test subprocess. Route native I/O to local fixtures,
// while exercising the real executable, receipt files and synchronization logic.
import {registerHooks} from 'node:module';
import fs from 'node:fs';
import assert from 'node:assert/strict';
export {sync} from '../host.mjs';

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
   history:async()=>({turns:read(who)}),close(){},
   call:async(method,{history})=>{
     assert.equal(method,'ReconcileSessionHistory');
     assert.equal(who,'desktop');
     if(process.env.INTERRUPT==='before')throw Error('interrupted before sync');
     save(who,history.turns);
     if(process.env.INTERRUPT==='after')throw Error('interrupted after sync');
     return {result:'RESULT_CAUGHT_UP'};
   }
 };
}
export const connect=()=>host('desktop');
export function execFileSync(command,args){
 assert.equal(command,'grok');assert.equal(args[0],'inspect');
 return JSON.stringify({projectRoot:personal});
}
export function spawnSync(command,args){
 if(command==='lsof')return {status:1,stdout:''};
 assert.equal(command,'grok');
 fs.appendFileSync('sends','1');
 const id=args[1],dir=personal+'/agent-host/sessions/'+id;
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(dir+'/session.sqlite','');
 if(process.env.ACTUAL)fs.writeFileSync(dir+'/grok-session-effort',process.env.ACTUAL);
 save('cli',[...(args[0]==='--resume'?read('cli'):[]),'answer-ref']);
 return {status:0,stdout:JSON.stringify({sessionId:id,is_error:false,result:process.env.REPLY,stopReason:process.env.STOP})};
}
