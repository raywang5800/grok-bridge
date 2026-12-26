import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connect} from './host.mjs';

export const personal=process.env.GROK_HOME || path.join(os.homedir(),'.grok');
export function stage(){
 const tmp=fs.mkdtempSync(path.join(process.platform==='darwin'?'/private/tmp':os.tmpdir(),'grok-bridge-'));
 fs.mkdirSync(tmp+'/runtime');
 for(const f of fs.readdirSync(personal+'/runtime',{withFileTypes:true})){
   if(f.isDirectory())fs.symlinkSync(personal+'/runtime/'+f.name,tmp+'/runtime/'+f.name);
 }
 fs.mkdirSync(tmp+'/agent-host');
 return tmp;
}
export async function privateHost(tmp,id,repo,action,root=tmp+'/agent-host',bundle){
 const socket=tmp+'/stage.sock';
 const log=fs.openSync(tmp+'/host.log','a',0o600);
 const env={HOME:tmp,CFFIXED_USER_HOME:tmp,GROK_HOME:tmp,PATH:process.env.PATH,NO_COLOR:'1',GIT_TERMINAL_PROMPT:'0',MOLTEN_GLASS_NO_WORKER:'1'};
 const args=['--socket',socket,'--blobs-dir',root];
 const proc=spawn(bundle?process.execPath:'grok',bundle?[bundle,...args]:['agent-host','run',...args,'--ready-timeout-secs','15'],{env,cwd:fs.existsSync(repo)?repo:tmp,stdio:['ignore',log,log]});
 fs.closeSync(log);
 const closed=once(proc,'close');
 let host;
 try {
   for(let i=0;i<150 && !fs.existsSync(socket) && proc.exitCode===null;i++)await sleep(100);
   if(!fs.existsSync(socket))throw new Error('Local Grok service did not start');
   host=connect(socket,id,repo);
   return await action(host);
 } finally {
   host?.close();
   if(proc.exitCode===null)proc.kill('SIGTERM');
   await closed;
   fs.rmSync(socket,{force:true});
 }
}
export async function snapshot(dir,tmp,id){
 const src=path.join(dir,id);
 const meta=JSON.parse(fs.readFileSync(src+'/meta.json'));
 if(meta.sessionId!==id || meta.isArchived || meta.workspacePaths?.length!==1)throw new Error('Check original session ID, archive state and workspace');
 const out=tmp+'/agent-host/sessions/'+id;
 fs.mkdirSync(out,{recursive:true});
 // Read an idle copy only. Opening a WAL-mode original can create -shm/-wal files.
 for(const file of ['session.sqlite','session.sqlite-wal']){
   if(fs.existsSync(src+'/'+file))fs.copyFileSync(src+'/'+file,out+'/'+file,fs.constants.COPYFILE_FICLONE);
 }
 fs.copyFileSync(src+'/meta.json',out+'/meta.json');
 return meta;
}
