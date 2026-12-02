// PC를 켜고 Windows에 로그인하면 대시보드 서버가 저절로 켜지게 한다(npm run office:autostart).
// 사용자 시작프로그램 폴더에 바로 가기 하나를 둔다. 관리자 권한이 필요 없고, 지우면 원래대로다.
// 로그인 시점에 켜는 이유: 서버가 쓰는 Claude·Codex 로그인과 Aside 브라우저가 그 사용자 계정에 묶여 있다.
// 바로 가기는 `node scripts/office-bg.mjs start`를 최소화 창으로 실행한다. 이미 켜져 있으면 아무 일도 하지 않는다.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { programRoot } from './paths.mjs';

export const AUTOSTART_NAME = 'AI Office 2.0 서버.lnk';

// 시작프로그램 폴더. 시험에서는 AI_OFFICE_STARTUP_DIR로 바꾼다
export function startupDir({ env = process.env } = {}) {
  if (env.AI_OFFICE_STARTUP_DIR) return env.AI_OFFICE_STARTUP_DIR;
  if (!env.APPDATA) return null;
  return join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

const quote = (s) => (/[\s"]/.test(s) ? `"${String(s).replaceAll('"', '\\"')}"` : String(s));

// 값은 환경변수로 넘긴다(한글 경로가 명령줄 인코딩에서 깨지지 않게)
const PS_WRITE = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AIO_LNK);$s.TargetPath=$env:AIO_NODE;$s.Arguments=$env:AIO_ARGS;$s.WorkingDirectory=$env:AIO_CWD;$s.WindowStyle=7;$s.Description='AI Office 2.0';$s.Save()";
const PS_READ = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AIO_LNK);Write-Output ($s.WorkingDirectory + '|' + $s.Arguments)";

function powershell(script, vars, { env = process.env, run = spawnSync } = {}) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { env: { ...env, ...vars }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
}

/**
 * 상태. 반환: { supported, enabled, file, program?, args?, here? }
 * here: 등록된 바로 가기가 지금 이 프로그램 폴더를 가리키는가(폴더를 옮겼으면 false)
 */
export function autostartStatus({ env = process.env, platform = process.platform, program = programRoot(), run = spawnSync } = {}) {
  const dir = platform === 'win32' ? startupDir({ env }) : null;
  if (!dir) return { supported: false, enabled: false, file: null };
  const file = join(dir, AUTOSTART_NAME);
  if (!existsSync(file)) return { supported: true, enabled: false, file };
  let target = '', args = '';
  try {
    const r = powershell(PS_READ, { AIO_LNK: file }, { env, run });
    [target, args] = String(r.stdout || '').trim().split('|');
  } catch { /* 읽지 못해도 등록 여부는 알린다 */ }
  const same = (a, b) => String(a || '').replace(/[\\/]+$/, '').toLowerCase() === String(b || '').replace(/[\\/]+$/, '').toLowerCase();
  return { supported: true, enabled: true, file, program: target || null, args: args || '', here: target ? same(target, program) : null };
}

// 등록(이미 있으면 지금 프로그램 폴더·옵션으로 다시 쓴다). serverArgs: 서버에 넘길 옵션(--port 등)
export function enableAutostart({ env = process.env, platform = process.platform, program = programRoot(), node = process.execPath, serverArgs = [], run = spawnSync } = {}) {
  const dir = platform === 'win32' ? startupDir({ env }) : null;
  if (!dir) throw new Error('자동 시작은 지금 Windows에서만 지원합니다. 다른 PC에서는 로그인한 뒤 "서버 켜줘"라고 하면 됩니다.');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, AUTOSTART_NAME);
  const args = [join(program, 'scripts', 'office-bg.mjs'), 'start', ...serverArgs].map(quote).join(' ');
  const r = powershell(PS_WRITE, { AIO_LNK: file, AIO_NODE: node, AIO_ARGS: args, AIO_CWD: program }, { env, run });
  if (r.error || r.status !== 0 || !existsSync(file)) throw new Error(`시작프로그램에 등록하지 못했습니다: ${String(r.error?.message || r.stderr || '바로 가기가 만들어지지 않았습니다').trim().split('\n')[0]}`);
  return { file, args };
}

// 해제. 반환: 지웠으면 true, 원래 없었으면 false
export function disableAutostart({ env = process.env, platform = process.platform } = {}) {
  const dir = platform === 'win32' ? startupDir({ env }) : null;
  if (!dir) return false;
  const file = join(dir, AUTOSTART_NAME);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}
