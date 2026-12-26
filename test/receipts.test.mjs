import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const key='test-request', keyHash=createHash('sha256').update(key).digest('hex');
const entry=fileURLToPath(new URL('../grok-bridge',import.meta.url));
function fixture(t,fresh=false){
 const dir=fs.realpathSync(fs.mkdtempSync(os.tmpdir()+'/grok-receipt-'));
 const id=randomUUID();
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=name=>dir+'/'+name;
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
   const args=['--import',new URL('fixture.mjs',import.meta.url).href,entry,op,'--repo',dir,'--request',key];
   if(op!=='new')args.push('--id',id);
   const env={HOME:dir,REPLY:'test-answer',STOP:'end_turn',ACTUAL:'grok-4.6\nhigh',...overrides};
   const r=spawnSync(process.execPath,args,{cwd:dir,env,input,encoding:'utf8'});
   return {status:r.status,error:r.stderr,out:r.stdout?JSON.parse(r.stdout):{}};
 };
 const once=()=>assert.equal(fs.readFileSync(file('sends'),'utf8'),'1');
 return {run,read,save,once,receipt};
}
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
