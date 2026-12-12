import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const launcher=fileURLToPath(new URL('../src/native-windows-job.ps1',import.meta.url));
const ps=path.join(process.env.SystemRoot ?? '', 'System32/WindowsPowerShell/v1.0/powershell.exe');

for(const forced of [false,true]) {
  test('Windows kernel job drains a grandchild after '+(forced?'supervisor Stop':'natural primary exit'),
    {skip:process.platform!=='win32',timeout:20000},async t=>{
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sm-windows-job-'));
      t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
      const marker=path.join(dir,'stop');
      const primary=[
        "const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});",
        "child.unref();process.stdout.write(String(child.pid)+'\\n');",
        forced ? "setInterval(()=>{},1000);" : ""
      ].join('');
      const env={...process.env,SPRLM_NATIVE_JOB_SPEC:Buffer.from(JSON.stringify([process.execPath,'-e',primary])).toString('base64'),SPRLM_NATIVE_STOP_FILE:marker};
      const helper=spawn(ps,['-NoProfile','-NonInteractive','-File',launcher],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});
      t.after(()=>{if(helper.exitCode==null)helper.kill();});
      const closed=once(helper,'close');
      let pid=0,output='';
      helper.stdout.setEncoding('utf8');
      helper.stdout.on('data',chunk=>{
        output+=chunk;
        if(pid || !output.includes('\n'))return;
        pid=Number(output.trim());
        if(forced)fs.writeFileSync(marker,'stop',{flag:'wx'});
      });
      const [code]=await closed;
      assert.equal(code,0);
      assert.ok(Number.isInteger(pid)&&pid>0);
      assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    });
}
