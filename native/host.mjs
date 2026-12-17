import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir, endianness} from 'node:os';
import {join, dirname} from 'node:path';
import {validateRequest, makeInvocation, readTranslations, translationSchema} from './translation.mjs';
import {findCli} from './cli-path.mjs';
import markers from '../extension/markers.js';

const binaries = {codex:findCli('codex', process.argv[2]), claude:findCli('claude', process.argv[3]), gemini:findCli('agy', process.argv[4])};
const cwd = mkdtempSync(join(tmpdir(), 'munmaek-'));
const schemaPath = join(cwd, 'schema.json');
const resultPath = join(cwd, 'last-message.json');
const env = {};
for (const name of ['HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL','CODEX_HOME','CLAUDE_CONFIG_DIR',
  'HTTPS_PROXY','HTTP_PROXY','NO_PROXY','SSL_CERT_FILE','NODE_EXTRA_CA_CERTS','XDG_CONFIG_HOME','XDG_DATA_HOME',
  'XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']) {
  if (process.env[name]) env[name] = process.env[name];
}
env.PATH = [...new Set([dirname(process.execPath), ...Object.values(binaries).filter(Boolean).map(p => dirname(p)),
  '/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'])].join(':');

let child;
let authenticated;
let busy = false;
let terminated = false;
function stopChild() {
  if (child?.pid) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
  }
}
function shutdown() {
  if (terminated) return;
  terminated = true;
  stopChild();
  rmSync(cwd, {recursive:true, force:true});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
process.stdin.on('end', shutdown);
process.stdin.on('error', shutdown);
process.stdout.on('error', shutdown);

function run(binary, args, input, timeout) {
  return new Promise((resolve, reject) => {
    const proc = spawn(binary, args, {cwd, env, detached:true, stdio:['pipe','pipe','pipe']});
    child = proc;
    let stdout = [], stderr = '', bytes = 0, failure;
    const timer = setTimeout(() => {
      failure = 'CLI 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.';
      stopChild();
    }, timeout);
    proc.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes <= 512 * 1024) stdout.push(chunk);
      else { failure = 'CLI 응답이 너무 큽니다.'; stopChild(); }
    });
    proc.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
    proc.stdin.on('error', () => {}); // An early CLI exit is reported by close.
    proc.on('error', () => { failure = 'CLI를 시작할 수 없습니다. CLI 설치 후 호스트 설치 명령을 다시 실행해 주세요.'; });
    proc.on('close', code => {
      clearTimeout(timer);
      child = undefined;
      if (failure) reject(new Error(failure));
      else resolve({code, stdout:Buffer.concat(stdout).toString(), stderr});
    });
    proc.stdin.end(input);
  });
}

async function checkLogin(provider) {
  if (authenticated === provider) return;
  if (provider === 'gemini') {
    if (!binaries.gemini) throw new Error('Gemini를 사용하려면 Antigravity CLI(agy)를 설치하고 터미널에서 agy login을 실행해 주세요. 번역 설정에 설치 안내가 있습니다.');
    const {code,stdout,stderr} = await run(binaries.gemini,['login','--status'],'',15000);
    if (code !== 0 || /api[ _-]?key|application default credentials|pay[ -]as[ -]you[ -]go/i.test(stdout + '\n' + stderr)) {
      throw new Error('터미널에서 agy login을 실행하고 개인 Google 계정의 플랜을 선택해 주세요.');
    }
    authenticated = provider;
    return;
  }
  const codex = provider === 'codex';
  const command = codex ? 'codex login' : 'claude auth login';
  if (!binaries[provider]) throw new Error('선택한 CLI를 설치하고 node scripts/install.mjs를 다시 실행해 주세요.');
  const {code,stdout,stderr} = await run(binaries[provider], codex ? ['login','status'] : ['--safe-mode','auth','status','--json'], '', 15000);
  let valid = false;
  if (codex) {
    const output = stdout + '\n' + stderr;
    valid = code === 0 && /^\s*logged in (?:using|with) chatgpt\b/im.test(output);
    if (!valid && !/not logged in|logged out|api[ -]key/i.test(output)) {
      throw new Error('Chrome에서 Codex 로그인 상태를 확인하지 못했습니다. 터미널에서 codex login status로 상태를 확인하고 node scripts/install.mjs를 다시 실행해 주세요.');
    }
  }
  else if (code === 0) {
    try {
      const status = JSON.parse(stdout);
      valid = status.loggedIn === true && status.apiProvider === 'firstParty' && ['claude.ai','oauth'].includes(status.authMethod) &&
        ['pro','max','ultra','team','enterprise'].includes(status.subscriptionType?.toLowerCase());
    } catch { /* Unknown credentials fail closed. */ }
  }
  if (!valid) throw new Error('터미널에서 ' + command + ' 명령으로 구독 계정에 로그인해 주세요.');
  authenticated = provider;
}

async function translateBatch(request) {
  const codex = request.provider === 'codex';
  if (codex) {
    rmSync(resultPath,{force:true});
    writeFileSync(schemaPath, JSON.stringify(translationSchema(request.segments)), {mode:0o600});
  }
  const {args,input} = makeInvocation(request, schemaPath, resultPath);
  const {code,stdout,stderr} = await run(binaries[request.provider], args, input, 180000);
  if (code !== 0) {
    const info = stderr + stdout;
    if (request.provider === 'gemini' && /invalid model selection|model.+(?:not available|not recognized)/i.test(info)) {
      throw new Error('Antigravity CLI에서 Gemini 4 Hydrogen을 사용할 수 없습니다. agy update 후 agy models로 사용 가능한 모델을 확인해 주세요.');
    }
    if (/quota|usage limit|rate.limit|hit your limit|429/i.test(info)) throw new Error('구독 사용 한도에 도달했습니다. 한도가 갱신된 후 다시 시도해 주세요.');
    if (/unexpected argument|unknown (option|feature|flag)|flag provided but not defined|unrecognized/i.test(info)) throw new Error('설치된 CLI가 필요한 옵션을 지원하지 않습니다. CLI를 업데이트해 주세요.');
    if (/log.?in|unauthorized|authentication|401/i.test(info)) throw new Error('CLI 인증이 만료되었습니다. 터미널에서 구독 계정으로 다시 로그인해 주세요.');
    throw new Error('CLI 번역에 실패했습니다. 터미널에서 CLI의 연결 및 계정 상태를 확인해 주세요.');
  }
  let output = stdout;
  if (codex) {
    try {
      const result = statSync(resultPath,{throwIfNoEntry:false});
      if (result?.size > 512 * 1024) throw new Error('CLI 응답이 너무 큽니다.');
      if (result?.size) output = readFileSync(resultPath,'utf8');
    } finally {
      rmSync(resultPath,{force:true});
    }
  }
  return readTranslations(output, request.provider, request.segments, request.language);
}

async function translate(raw) {
  const request = validateRequest(raw);
  await checkLogin(request.provider);
  const texts = await translateBatch(request);
  const missing = request.segments.filter(({id}) => texts[id] === null);
  if (!missing.length) return {texts};

  const progress = () => {
    if (raw.progressive === true && texts.some(Boolean)) send({partial:true,texts});
  };
  progress();
  const jobs = [];
  let nextId = texts.length;
  for (const segment of missing) {
    if (!segment.inline) {
      jobs.push({segment,accept:value => { texts[segment.id] = value; }});
      continue;
    }
    // Recover a malformed tagged sentence using the old text-node approach.
    // Its link and the surrounding text are committed together, even on retry.
    const format = markers.parse(segment.text);
    const pieces = format.parts.map(s => /\p{L}/u.test(s) ? null : s);
    format.parts.forEach((part,i) => {
      if (pieces[i] !== null) return;
      jobs.push({segment:{id:nextId++,group:segment.group,text:part.trim()},accept(value) {
        if (!value || /[⟦⟧]/u.test(value)) return;
        pieces[i] = part.match(/^\s*/u)[0] + value + part.match(/\s*$/u)[0];
        if (pieces.every(p => p !== null)) texts[segment.id] = pieces.map((p,j) => p + (format.tokens[j] || '')).join('');
      }});
    });
  }
  const size = Math.min(64, missing.length === texts.length && !missing.some(s => s.inline)
    ? Math.ceil(jobs.length / 2) : jobs.length);
  for (let offset = 0; offset < jobs.length; offset += size) {
    const batch = jobs.slice(offset,offset+size);
    try {
      const retry = await translateBatch({...request,segments:batch.map(job => job.segment)});
      batch.forEach((job,i) => job.accept(retry[i]));
      if (offset + size < jobs.length) progress();
    } catch (error) {
      return {texts,error:error.message};
    }
  }
  const unresolved = texts.filter(text => text === null).length;
  if (unresolved) return {texts,error:`다시 요청했지만 ${unresolved}개 구간의 번역을 받지 못했습니다. 해당 원문은 그대로 두었습니다.`};
  return {texts};
}

const little = endianness() === 'LE';
function send(message) {
  const data = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  if (little) header.writeUInt32LE(data.length); else header.writeUInt32BE(data.length);
  process.stdout.write(Buffer.concat([header,data]));
}

let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer,chunk]);
  while (buffer.length >= 4) {
    const length = little ? buffer.readUInt32LE() : buffer.readUInt32BE();
    if (length > 128 * 1024 || length === 0) return shutdown();
    if (buffer.length < length + 4) break;
    const frame = buffer.subarray(4,4 + length);
    buffer = buffer.subarray(4 + length);
    if (busy) { send({error:'이미 번역 중입니다.'}); continue; }
    busy = true;
    Promise.resolve().then(() => translate(JSON.parse(frame))).then(send,
      error => send({error:error.message})).finally(() => { busy = false; });
  }
});
