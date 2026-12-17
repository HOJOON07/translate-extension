import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir, endianness} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {install,extensionId} from '../scripts/install.mjs';
import {findCli} from '../native/cli-path.mjs';
import {validateRequest,readTranslations} from '../native/translation.mjs';

const sample = {provider:'codex',title:'Sample',language:'ko',previous:'',segments:[
  {id:0,group:0,text:'Weather'},{id:1,group:1,text:'It is raining cats and dogs.'}
]};

test('validate input and map only keyed translations back to their original segments', () => {
  assert.throws(() => validateRequest({...sample,provider:'other'}));
  assert.throws(() => validateRequest({...sample,language:'ko\ncommand'}));
  assert.throws(() => validateRequest({...sample,segments:[{id:0,group:0,text:'a'.repeat(8001)}]}));
  assert.deepEqual(readTranslations('{"1":" 비 ","9":"extra"}','codex',sample.segments),[null,'비']);
  assert.deepEqual(readTranslations('["wrong","order"]','codex',sample.segments),[null,null]);
  assert.deepEqual(readTranslations('truncated','codex',sample.segments),[null,null]);
  assert.deepEqual(readTranslations('{"result":"\\"\\"","structured_output":{"0":"날씨"}}','claude',sample.segments),['날씨',null]);
  assert.throws(() => readTranslations('{"is_error":true}','claude',sample.segments),/Claude Code/);
  const frame = result => JSON.stringify({event:'result',result});
  const response = JSON.stringify({0:'날씨'});
  assert.deepEqual(readTranslations(frame({status:'SUCCESS',response}),'gemini',sample.segments),['날씨',null]);
  assert.deepEqual(readTranslations(JSON.stringify({event:'step_update',result:{response}}),'gemini',sample.segments),[null,null]);
  assert.throws(() => readTranslations(frame({status:'ERROR',response}),'gemini',sample.segments),/Gemini/);
});

test('Korean translations retry Chinese labels and sentences but preserve source names', () => {
  const segments = ['Configure','Pick the model','Claude Code','서울 (漢城)','Settings'].map((text,id) => ({id,text}));
  const output = JSON.stringify({0:'配置',1:'选择用于驱动此智能体的模型。',2:'Claude Code',3:'漢城',4:'설정'});
  assert.deepEqual(readTranslations(output,'codex',segments,'ko-KR'),[null,null,'Claude Code','漢城','설정']);
  assert.equal(readTranslations(output,'codex',segments,'zh-Hans')[0],'配置');
});

test('inline translations preserve every link, label, nesting level and protected code slot', () => {
  const text = 'Read ⟦0⟧⟦1⟧the guide⟦/1⟧⟦/0⟧ for ⟦2⟧⟦/2⟧.';
  const segments = [{id:0,group:0,text,inline:true}];
  const result = value => readTranslations(JSON.stringify({0:value}),'codex',segments,'ko')[0];
  const good = '⟦0⟧⟦1⟧안내서⟦/1⟧⟦/0⟧에서 ⟦2⟧⟦/2⟧ 사용법을 확인하세요.';
  assert.equal(result(good),good);
  for (const bad of [good.replace('⟦/1⟧',''),good.replace('안내서',''),good.replace('⟦/1⟧⟦/0⟧','⟦/0⟧⟦/1⟧'),
    good.replace('⟦2⟧','⟦2⟧임의 코드'),good + '⟦3⟧추가⟦/3⟧']) {
    assert.equal(result(bad),null);
  }
});

async function exchange(proc, request, frames = []) {
  const data = Buffer.from(JSON.stringify(request));
  const header = Buffer.alloc(4);
  const le = endianness() === 'LE';
  if (le) header.writeUInt32LE(data.length); else header.writeUInt32BE(data.length);
  const output = new Promise((resolve,reject) => {
    let frame = Buffer.alloc(0);
    const closed = () => reject(new Error('Host closed before reply'));
    function receive(chunk) {
      frame = Buffer.concat([frame,chunk]);
      while (frame.length >= 4) {
        const len = le ? frame.readUInt32LE() : frame.readUInt32BE();
        if (frame.length < 4 + len) return;
        const reply = JSON.parse(frame.subarray(4,4 + len).toString());
        frame = frame.subarray(4 + len);
        if (reply.partial) { frames.push(reply); continue; }
        proc.off('close',closed);
        proc.stdout.off('data',receive);
        resolve(reply);
        return;
      }
    }
    proc.once('close',closed);
    proc.stdout.on('data',receive);
  });
  proc.stdin.write(header.subarray(0,2));
  proc.stdin.write(Buffer.concat([header.subarray(2),data]));
  return output;
}

test('installed launcher routes native frames to all three CLIs and blocks API logins', {timeout:25000}, async () => {
  const dir = mkdtempSync(join(tmpdir(),"munmaek's test "));
  const binaries = {};
  const cli = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const claude = process.argv[1].endsWith('claude');
const gemini = process.argv[1].endsWith('agy');
const api = fs.existsSync(process.argv[1]+'.api');
if (gemini && JSON.stringify(args)===JSON.stringify(['login','--status'])) {
  console.log(api ? 'API key' : 'Logged in');
} else if (args.includes('status')) {
  if (fs.existsSync(process.argv[1]+'.broken')) { console.error('CLI configuration failed'); process.exit(1); }
  console.log(claude ? JSON.stringify({loggedIn:true,apiProvider:'firstParty',authMethod:api?'api_key':'claude.ai',subscriptionType:'pro'}) :
    (api?'Logged in using an API key':'Logged in using ChatGPT'));
} else {
  let input = fs.readFileSync(0,'utf8');
  const option = name => args[args.indexOf(name)+1];
  if (gemini) {
    const event = JSON.parse(input);
    if (event.event!=='user' || option('--input-format')!=='stream-json' || option('--output-format')!=='stream-json' ||
        option('--model')!=='gemini-4-hydrogen-medium' ||
        !args.includes('--disable-slash-commands') || args.includes('--dangerously-skip-permissions')) process.exit(2);
    const settings = JSON.parse(option('--settings'));
    if (settings.modelProvider!=='' || settings.agentMode!=='' || settings.toolPermission!=='strict' ||
        !settings.permissions.deny.includes('command(*)') || settings.useG1Credits!==false ||
        process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.AGY_ADC_AUTH) process.exit(2);
    input = event.message.content;
    if (args.some(arg => arg.includes('cats and dogs'))) process.exit(2);
  }
  const payload = JSON.parse(claude ? input : input.split('\\n\\n').at(-1));
  if ((!gemini && !args.includes(claude ? '--safe-mode' : '--ignore-user-config')) || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY) process.exit(1);
  if (!gemini && !claude && (args[args.indexOf('--model') + 1] !== 'gpt-6-luna' ||
      !args.some((arg,i) => arg === '-c' && args[i+1] === 'model_reasoning_effort="medium"'))) process.exit(1);
  const schema = JSON.parse(claude || gemini ? option('--json-schema') : fs.readFileSync(option('--output-schema'),'utf8'));
  const ids = payload.segments.map(s => String(s.id));
  if (JSON.stringify(schema.required)!==JSON.stringify(ids) || ids.some(id => schema.properties[id]?.type!=='string')) process.exit(2);
  const output = Object.fromEntries(payload.segments.map(({id}) => [id,id===0?'날씨':'비가 억수같이 쏟아집니다.']).reverse());
  if (payload.title==='inline fallback') {
    for (const s of payload.segments) {
      if (s.inline) output[s.id]='잘못된 ⟦0⟧링크';
      else if (s.text==='Read') output[s.id]='확인하세요';
      else if (s.text==='the forecast') output[s.id]='일기 예보';
      else if (s.text!=='Weather') process.exit(3);
    }
  }
  if (payload.title==='retry missing' && ids.length===2) delete output[1];
  if (payload.title==='retry wrong language' && ids.length===2) output[1]='选择用于驱动此智能体的模型。';
  if (payload.title==='retry missing' && ids.length===1 && ids[0]!=='1') process.exit(2);
  if (payload.title==='persistent omission') delete output[1];
  if (payload.title==='split unreadable' && ids.length>1) {
    console.log('unreadable'); process.exit(0);
  }
  if (gemini) {
    console.log(JSON.stringify({event:'init'}));
    console.log(JSON.stringify({event:'step_update',step_update:{state:'DONE'}}));
    console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',structured_output:output,response:JSON.stringify(output)}}));
  } else if (claude) console.log(JSON.stringify({result:'',structured_output:output,is_error:false}));
  else {
    console.log('CLI progress mixed with other text');
    fs.writeFileSync(option('--output-last-message'),JSON.stringify(output));
  }
}`;
  try {
    const providers = ['codex','claude','gemini'];
    for (const provider of providers) {
      binaries[provider] = join(dir,provider === 'gemini' ? 'agy' : provider);
      writeFileSync(binaries[provider],cli,{mode:0o700});
    }
    const manifest = install(dir,binaries);
    assert.deepEqual(JSON.parse(readFileSync(join(dir,manifest.name+'.json'),'utf8')),manifest);
    assert.match(extensionId,/^[a-p]{32}$/);
    assert.deepEqual(manifest.allowed_origins,[`chrome-extension://${extensionId}/`]);
    for (const api of [false,true]) {
      if (api) for (const binary of Object.values(binaries)) writeFileSync(binary+'.api','');
      const proc = spawn(manifest.path,[],{env:{...process.env,OPENAI_API_KEY:'fixture',ANTHROPIC_API_KEY:'fixture',
        GEMINI_API_KEY:'fixture',GOOGLE_API_KEY:'fixture',AGY_ADC_AUTH:'true'}});
      const closed = once(proc,'close');
      try {
        for (const provider of providers) {
          const reply = await exchange(proc,{...sample, provider});
          if (api) assert.match(reply.error,provider==='gemini' ? /agy login/ : /구독 계정/);
          else {
            assert.deepEqual(reply,{texts:['날씨','비가 억수같이 쏟아집니다.']});
            for (const title of ['retry missing','split unreadable','retry wrong language']) {
              assert.deepEqual(await exchange(proc,{...sample,provider,title}),reply);
            }
            const partial = await exchange(proc,{...sample,provider,title:'persistent omission'});
            assert.deepEqual(partial.texts,['날씨',null]);
            assert.match(partial.error,/1개 구간/);
            const frames = [];
            const sentence = {id:1,group:1,inline:true,text:'Read ⟦0⟧the forecast⟦/0⟧.'};
            const recovery = await exchange(proc,{...sample,provider,title:'inline fallback',progressive:true,
              segments:[sample.segments[0],sentence]},frames);
            assert.deepEqual(frames,[{partial:true,texts:['날씨',null]}]);
            assert.deepEqual(recovery.texts,['날씨','확인하세요 ⟦0⟧일기 예보⟦/0⟧.']);
          }
        }
      } finally { proc.stdin.end(); await closed; }
    }
    // Existing launchers store absolute terminal-shim paths. Both the installer
    // and the host must skip those even when they appear first on PATH.
    const shimDir = join(dir,'cmux-cli-shims','session');
    mkdirSync(shimDir,{recursive:true});
    const shims = {};
    for (const provider of providers) {
      rmSync(binaries[provider]+'.api');
      shims[provider] = join(shimDir,provider === 'gemini' ? 'agy' : provider);
      writeFileSync(shims[provider],'#!/bin/sh\nexit 127\n',{mode:0o700});
    }
    install(dir,shims);
    const proc = spawn(manifest.path,[],{env:{...process.env,PATH:[shimDir,dir,'/usr/bin','/bin'].join(':')}});
    const closed = once(proc,'close');
    try {
      for (const provider of providers) {
        assert.deepEqual(await exchange(proc,{...sample,provider}),{texts:['날씨','비가 억수같이 쏟아집니다.']});
      }
      writeFileSync(binaries.codex+'.broken','');
      assert.match((await exchange(proc,sample)).error,/로그인 상태를 확인하지 못했습니다/);
    } finally { proc.stdin.end(); await closed; }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('Gemini-only install accepts a real CLI and ignores the cmux app forwarding shim', () => {
  const dir = mkdtempSync(join(tmpdir(),'munmaek-path-'));
  try {
    const name = 'agy-test-fixture';
    const bin = join(dir,'cmux.app','Contents','Resources','bin');
    mkdirSync(bin,{recursive:true});
    const shim = join(bin,name);
    writeFileSync(shim,'#!/bin/sh\nexit 127\n',{mode:0o700});
    const alias = join(dir,name);
    symlinkSync(shim,alias);
    assert.equal(findCli(name,alias),'');
    const binary = join(dir,'agy');
    writeFileSync(binary,'#!/bin/sh\nexit 0\n',{mode:0o700});
    const manifest = install(dir,{gemini:binary});
    assert.ok(readFileSync(manifest.path,'utf8').includes(binary));
    assert.throws(() => install(dir,{},true),/Antigravity/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
