import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {findCli} from '../native/cli-path.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const name = 'local.munmaek.translator';
const {key} = JSON.parse(readFileSync(join(root,'extension/manifest.json'),'utf8'));
export const extensionId = createHash('sha256').update(Buffer.from(key,'base64')).digest('hex')
  .slice(0,32).replace(/[0-9a-f]/g, x => String.fromCharCode(97 + parseInt(x,16)));

function quote(value) { return "'" + value.replaceAll("'", "'\\''") + "'"; }
function atomicWrite(path, contents, mode) {
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary,contents,{mode});
  renameSync(temporary,path);
}

export function install(directory, binaries, dryRun = false) {
  if (!binaries.codex && !binaries.claude && !binaries.gemini) throw new Error('Codex CLI, Claude Code, Antigravity CLI(agy) 중 하나를 먼저 설치해 주세요.');
  const launcher = join(directory, name, 'run');
  const manifest = {name,description:'문맥 번역 CLI 연결',path:launcher,type:'stdio',allowed_origins:[`chrome-extension://${extensionId}/`]};
  if (!dryRun) {
    mkdirSync(dirname(launcher),{recursive:true,mode:0o700});
    const args = [process.execPath,join(root,'native/host.mjs'),binaries.codex || '',binaries.claude || '',binaries.gemini || ''];
    atomicWrite(launcher, '#!/bin/sh\nexec ' + args.map(quote).join(' ') + '\n', 0o700);
    atomicWrite(join(directory,name+'.json'), JSON.stringify(manifest,null,2)+'\n', 0o600);
  }
  return manifest;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const base = process.platform === 'darwin' ? join(homedir(),'Library/Application Support/Google/Chrome')
      : process.platform === 'linux' ? join(process.env.XDG_CONFIG_HOME || join(homedir(),'.config'),'google-chrome') : null;
    if (!base) throw new Error('이 설치 프로그램은 macOS와 Linux용 데스크톱 Chrome을 지원합니다.');
    const dry = process.argv.includes('--dry-run');
    const directory = join(base,'NativeMessagingHosts');
    const binaries = {codex:findCli('codex'),claude:findCli('claude'),gemini:findCli('agy')};
    install(directory,binaries,dry);
    console.log((dry ? '설치 경로 확인 완료' : '로컬 호스트 등록 완료') + '\n' + directory);
    console.log('감지한 CLI · ' + Object.keys(binaries).filter(k => binaries[k]).join(', '));
    console.log('chrome://extensions → 개발자 모드 → 압축해제된 확장 프로그램을 로드합니다.\n' + join(root,'extension'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
