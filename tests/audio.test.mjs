import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm, readdir, copyFile } from "node:fs/promises";
import { resolve, join, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { convertAudio } from "../modules/media-process.js";
import { getFfmpegCommand } from "../modules/ffmpeg.js";

test("automatic audio preparation passes compressed files through and handles FFmpeg before API calls", async () => {
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(resolve(".tmp", "audio-"));
  const providerCommand = getFfmpegCommand();
  const root = resolve("."), preload = join(directory, "mock.mjs");
  await writeFile(preload, `
    import assert from 'node:assert/strict';
    import timers from 'node:timers/promises';
    import cp from 'node:child_process';
    import Module,{syncBuiltinESMExports} from 'node:module';
    import {writeFileSync,appendFileSync} from 'node:fs';
    let ffmpegCalls=0,uploads=0,requests=0,resolutions=0;
    cp.execFileSync=(command,args,options)=>{
      resolutions++;
      assert.equal(command,process.execPath);assert.ok(args.includes('--package=@seydx/node-av-ffmpeg@latest'));assert.equal(options.shell,false);
      if(process.env.AUDIO_MODE==='missing-bundle')throw new Error('fixture missing provider');
      return JSON.stringify({command:process.env.FFMPEG_FIXTURE_COMMAND});
    };
    cp.execFile=(command,args,options,callback)=>{
      assert.match(command,/node-av-ffmpeg-.*[/\\\\]ffmpeg(?:\\.exe)?$/);assert.ok(args.includes('0:a:0'));
      ffmpegCalls++;const output=args.at(-1);const copy=args.includes('copy');
      appendFileSync(process.env.AUDIO_CALLS,JSON.stringify(args)+'\\n');
      const mode=process.env.AUDIO_MODE;
      if(mode==='missing'){const error=new Error('missing');error.code='ENOENT';callback(error);return;}
      writeFileSync(output,'partial');
      if(mode==='no-audio'||mode==='bad-media'||(mode==='encoded'&&copy)){
        const error=new Error('conversion failed');error.stderr=mode==='no-audio'?"Stream map '0:a:0' matches no streams.":'Invalid media or incompatible codec';callback(error);return;
      }
      writeFileSync(output,copy?'copied audio':'encoded audio');callback(null,'','');
    };timers.setTimeout=async()=>{};syncBuiltinESMExports();
    globalThis.fetch=async(url,init)=>{
      requests++;const u=new URL(url);
      if(u.pathname==='/v2/usage')return Response.json({since:u.searchParams.get('since'),until:u.searchParams.get('until'),summary:[],details:[]});
      if(init.method==='POST'){
        uploads++;const file=init.body.get('data_file');const content=await file.text();
        assert.equal(content,process.env.AUDIO_MODE==='pass'?'original audio':process.env.AUDIO_MODE==='copy'?'copied audio':'encoded audio');
        assert.equal(file.name.endsWith('.mp3')||process.env.AUDIO_MODE==='pass',true);
        return Response.json({id:'audio-fixture'});
      }
      if(u.pathname.endsWith('/transcript'))return Response.json({job:{duration:1},results:[]});
      return Response.json({job:{status:'done'}});
    };
    process.on('exit',()=>{
      const failure=['missing','missing-bundle','no-audio','bad-media'].includes(process.env.AUDIO_MODE);
      assert.equal(uploads,failure?0:1);
      assert.equal(resolutions,process.env.AUDIO_MODE==='pass'?0:1);
      if(failure)assert.equal(requests,0);
      assert.equal(ffmpegCalls,['pass','missing-bundle'].includes(process.env.AUDIO_MODE)?0:['copy','missing'].includes(process.env.AUDIO_MODE)?1:2);
    });
  `);
  const env = { ...process.env, FFMPEG_FIXTURE_COMMAND: providerCommand, TEMP: directory, TMP: directory, TMPDIR: directory };
  for (const name of Object.keys(env)) if (/^SPEECHMATICS_/i.test(name)) delete env[name];
  Object.assign(env, { SPEECHMATICS_REMOVE_SILENCE: "false", SPEECHMATICS_ENV_FILE: join(directory, "missing.env"), SPEECHMATICS_TOKENS: "synthetic-token" });
  try {
    for (const [extension, mode] of [[".mp3", "pass"], [".AAC", "pass"], [".ogg", "pass"], [".m4a", "pass"], [".flac", "pass"], [".mp4", "copy"], [".wav", "encoded"], [".mkv", "missing"], [".avi", "missing-bundle"], [".mov", "no-audio"], [".bin", "bad-media"]]) {
      const file = join(directory, mode + extension);
      await writeFile(file, "original audio");
      const output = JSON.parse(execFileSync(process.execPath, ["--import", pathToFileURL(preload).href, join(root, "cli.js"), "--execute-tool"], {
        input: JSON.stringify({ protocol: 1, name: "transcribe", arguments: { file } }), encoding: "utf8",
        env: { ...env, AUDIO_MODE: mode, AUDIO_CALLS: join(directory, "calls.jsonl") },
      }));
      if (["pass", "copy", "encoded"].includes(mode)) {
        assert.equal(output.isError, undefined);
        assert.equal(output.structuredContent.conversion, mode === "pass" ? null : mode);
        assert.equal(output.structuredContent.convertedFile === null, mode === "pass");
      } else {
        assert.equal(output.isError, true);
        assert.match(output.content[0].text, mode === "missing" ? /FFmpeg provider binary could not be started/ : mode === "missing-bundle" ? /FFmpeg provider could not resolve/ : mode === "no-audio" ? /No audio stream/ : /FFmpeg could not convert/);
        assert.equal((await readdir(join(directory, "transcription", basename(file)))).filter((name) => name.endsWith(".mp3")).length, 0);
      }
    }
    const manifest = JSON.parse(execFileSync(process.execPath, ["cli.js", "--tool-manifest"], { env, encoding: "utf8" }));
    assert.equal(manifest.tools[0].inputSchema.properties.convertToMp3, undefined);
    const help = execFileSync(process.execPath, ["cli.js", "--help"], { encoding: "utf8" });
    assert.ok(!help.includes("convert-to-mp3"));
    const rejected = JSON.parse(execFileSync(process.execPath, ["cli.js", "--execute-tool"], {
      env, encoding: "utf8", input: JSON.stringify({ protocol: 1, name: "transcribe", arguments: { file: join(directory, "pass.mp3"), convertToMp3: true } }),
    }));
    assert.equal(rejected.isError, true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("npm-supplied FFmpeg copies MP3 and encodes PCM or AAC with an empty PATH", async () => {
  const command = getFfmpegCommand();
  const previousPath = process.env.PATH;
  process.env.PATH = "";
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(resolve(".tmp", "ffmpeg-"));
  try {
    assert.match(execFileSync(command, ["-hide_banner", "-encoders"], { encoding: "utf8" }), /libmp3lame/);
    const wav = join(directory, "tone.wav"), mp3 = join(directory, "tone.mp3"), video = join(directory, "tone.mp4");
    const run = (args) => execFileSync(command, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "pipe" });
    run(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", wav]);
    assert.equal(await convertAudio(wav, mp3), "encoded");
    const copied = join(directory, "copied.mp3");
    assert.equal(await convertAudio(mp3, copied), "copy");
    run(["-f", "lavfi", "-i", "color=size=16x16:duration=0.2", "-i", wav, "-c:v", "mpeg4", "-c:a", "aac", "-shortest", video]);
    assert.equal(await convertAudio(video, join(directory, "video-audio.mp3")), "encoded");
    run(["-f", "lavfi", "-i", "color=size=16x16:duration=0.2", "-c:v", "mpeg4", join(directory, "silent.mp4")]);
    await assert.rejects(convertAudio(join(directory, "silent.mp4"), join(directory, "silent.mp3")), /No audio stream/);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});


test("latest provider resolves into npm cache and reuses it offline across processes", async () => {
  const first = getFfmpegCommand();
  assert.match(first, /[/\\]_npx[/\\]/);
  assert.equal(getFfmpegCommand(), first);
  await mkdir(".tmp", {recursive:true});
  const directory = await mkdtemp(resolve(".tmp","provider space & literal-"));
  try {
    await copyFile("modules/ffmpeg.js",join(directory,"ffmpeg.mjs"));
    await copyFile("modules/ffmpeg-provider.cjs",join(directory,"ffmpeg-provider.cjs"));
    const script = join(directory,"resolve.mjs");
    await writeFile(script, "import {getFfmpegCommand} from './ffmpeg.mjs'; console.log(getFfmpegCommand());");
    const second = execFileSync(process.execPath,[script],{encoding:"utf8",env:{...process.env,npm_config_offline:"true"}}).trim();
    assert.equal(second,first);
    assert.match(execFileSync(second,["-version"],{encoding:"utf8"}),/ffmpeg version/);
  } finally { await rm(directory,{recursive:true,force:true}); }
});
