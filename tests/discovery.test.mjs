import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { dumpStartupEnvironment } from "../modules/startup-diagnostics.js";

async function temporary() { await mkdir(".tmp", {recursive:true}); return mkdtemp(resolve(".tmp","mcp-direct-")); }
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function environment(directory) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^SPEECHMATICS_/i.test(key)));
  return {...env,TEMP:directory,TMP:directory,TMPDIR:directory,SPEECHMATICS_ENV_FILE:join(directory,"settings.env"),npm_command:"exec",npm_config_package:"must-not-launch-npx",PATH:""};
}

test("startup snapshots retain the original wrapper environment",async()=>{
  const directory=await temporary();
  try {const file=dumpStartupEnvironment(directory);dumpStartupEnvironment(directory);const records=(await readFile(file,"utf8")).trim().split("\n").map(JSON.parse);assert.equal(records.length,2);assert.equal(records[0].pid,process.pid);assert.deepEqual(records[0].env,{...process.env});}finally{await rm(directory,{recursive:true,force:true});}
});

test("SDK legacy and modern discovery import local definitions without subprocesses, cache or API",{timeout:20000},async()=>{
  const directory=await temporary(),root=resolve("."),preload=join(directory,"direct.mjs"),log=join(directory,"requests.jsonl");
  await writeFile(preload,`import cp from 'node:child_process';import{syncBuiltinESMExports}from'node:module';import{appendFileSync}from'node:fs';cp.spawn=cp.execFile=cp.execFileSync=()=>{throw new Error('Unexpected discovery/status subprocess');};syncBuiltinESMExports();globalThis.fetch=async(url,init)=>{const u=new URL(url);if(u.pathname!=='/v2/usage')throw new Error('Unexpected API');appendFileSync(${JSON.stringify(log)},JSON.stringify({pid:process.pid,path:u.pathname})+'\\n');return Response.json({since:u.searchParams.get('since'),until:u.searchParams.get('until'),summary:[],details:[]});};`);
  const env=environment(directory);
  try {
    for(const modern of [false,true]){
      await writeFile(env.SPEECHMATICS_ENV_FILE,"SPEECHMATICS_LANGUAGE=en\n");
      const client=new Client({name:"sdk-direct",version:"1"},modern?{versionNegotiation:{mode:{pin:"2026-07-28"}}}:{});
      const transport=new StdioClientTransport({command:process.execPath,args:["--import",pathToFileURL(preload).href,join(root,"mcp.js")],cwd:directory,env,stderr:"pipe"});
      try {
        await client.connect(transport);
        const listed=await client.listTools();
        const cli=JSON.parse(execFileSync(process.execPath,[join(root,"cli.js"),"--tool-manifest"],{cwd:directory,env,encoding:"utf8"}));
        assert.deepEqual(listed.tools,cli.tools);
        assert.equal(client.getServerVersion().version,cli.serverInfo.version);
        assert.deepEqual(Object.keys(client.getServerCapabilities()),["tools"]);
        if(!modern)await client.ping();
        await writeFile(env.SPEECHMATICS_ENV_FILE,"SPEECHMATICS_LANGUAGE=de\nSPEECHMATICS_TOKENS=synthetic-token\n");
        const updated=await client.listTools();assert.match(updated.tools[0].inputSchema.properties.language.description,/default: de/);
        const result=await client.callTool({name:"token_status",arguments:{}});assert.equal(result.structuredContent.tokens[0].status,"active");
      }finally{await client.close();}
    }
    const requests=(await readFile(log,"utf8")).trim().split("\n").map(JSON.parse);assert.equal(requests.length,2);assert.equal(new Set(requests.map(x=>x.pid)).size,2);
    const snapshots=(await readFile(join(directory,"transcription/discovery/env-startup.jsonl"),"utf8")).trim().split("\n").map(JSON.parse);
    assert.ok(requests.every(request=>snapshots.some(snapshot=>snapshot.pid===request.pid)));
  }finally{await rm(directory,{recursive:true,force:true});}
});

async function cancellationFixture(directory) {
  const root=resolve("."),worker=join(directory,"worker.mjs"),preload=join(directory,"cancel.mjs"),pidFile=join(directory,"pids.json");
  await writeFile(worker,`import{spawn}from'node:child_process';import{writeFileSync}from'node:fs';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});writeFileSync(${JSON.stringify(pidFile)},JSON.stringify([process.pid,child.pid]));process.stdin.resume();setInterval(()=>{},1000);`);
  await writeFile(preload,`import cp from 'node:child_process';import{syncBuiltinESMExports}from'node:module';const real=cp.spawn;cp.spawn=(cmd,args,opt)=>{if(cmd!==process.execPath||args[0]!==${JSON.stringify(join(root,"cli.js"))}||args.at(-1)!=='--execute-tool')throw new Error('Unexpected worker launcher');return real(cmd,[${JSON.stringify(worker)}],opt);};syncBuiltinESMExports();globalThis.fetch=()=>{throw new Error('No API allowed');};`);
  return {preload,pidFile};
}
async function waitPids(file) {for(let n=0;n<100;n++){try{return JSON.parse(await readFile(file,"utf8"));}catch{await pause(30);}}throw new Error("Worker did not start");}
async function assertStopped(pids) {for(let n=0;n<100;n++){if(pids.every(pid=>{try{process.kill(pid,0);return false;}catch{return true;}}))return;await pause(30);}assert.fail("Worker descendant still running: "+pids.join(","));}

test("cancellation stops the same-installation transcription worker and its descendant",{timeout:15000},async()=>{
  const directory=await temporary(),{preload,pidFile}=await cancellationFixture(directory);
  const script=join(directory,"run.mjs"),done=join(directory,"done");
  await writeFile(script,`import{runTranscription}from ${JSON.stringify(pathToFileURL(resolve("modules/transcription-worker.js")).href)};import{existsSync,writeFileSync}from'node:fs';const c=new AbortController();const timer=setInterval(()=>{if(existsSync(${JSON.stringify(pidFile)})){clearInterval(timer);c.abort();}},20);try{await runTranscription({file:'fixture'},{signal:c.signal});throw new Error('Expected cancellation');}catch(e){if(e.name!=='AbortError')throw e;writeFileSync(${JSON.stringify(done)},'cancelled');}`);
  const child=spawn(process.execPath,["--import",pathToFileURL(preload).href,script],{env:environment(directory),stdio:["ignore","pipe","pipe"]});
  const exit=new Promise(r=>child.once("close",r));
  try{const pids=await waitPids(pidFile);assert.equal(await exit,0);assert.equal(await readFile(done,"utf8"),"cancelled");await assertStopped(pids);}finally{child.kill();await rm(directory,{recursive:true,force:true});}
});

test("closing a standalone MCP client stops active transcription descendants",{timeout:15000},async()=>{
  const directory=await temporary(),{preload,pidFile}=await cancellationFixture(directory);
  const client=new Client({name:"close-fixture",version:"1"});
  const transport=new StdioClientTransport({command:process.execPath,args:["--import",pathToFileURL(preload).href,resolve("mcp.js")],env:environment(directory),stderr:"pipe"});
  try {await client.connect(transport);const operation=client.callTool({name:"transcribe",arguments:{file:"fixture"}}).catch(()=>{});const pids=await waitPids(pidFile);await client.close();await operation;await assertStopped(pids);}finally{await client.close();await rm(directory,{recursive:true,force:true});}
});

test("in-process token status cancellation aborts API work without trying the next token",async()=>{
  const directory=await temporary();
  const script=join(directory,"status-cancel.mjs");
  await writeFile(script,`import assert from 'node:assert/strict';import{executeTool}from ${JSON.stringify(pathToFileURL(resolve("modules/tools.js")).href)};const controller=new AbortController();let requests=0;globalThis.fetch=(url,{signal})=>{requests++;return new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});queueMicrotask(()=>controller.abort());});};const result=await executeTool('token_status',{}, {signal:controller.signal});assert.equal(result.isError,true);assert.equal(requests,1);console.log('cancelled');`);
  try {const env=environment(directory);env.SPEECHMATICS_TOKENS="synthetic-a,synthetic-b";assert.equal(execFileSync(process.execPath,[script],{env,encoding:"utf8"}).trim(),"cancelled");}finally{await rm(directory,{recursive:true,force:true});}
});
