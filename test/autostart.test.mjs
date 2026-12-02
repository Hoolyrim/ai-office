// npm run office:autostart: Windows 로그인 때 서버를 켜는 시작프로그램 바로 가기를 만들고 지운다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTOSTART_NAME, autostartStatus, disableAutostart, enableAutostart, startupDir } from '../lib/autostart.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'office-autostart-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return { dir, env: { AI_OFFICE_STARTUP_DIR: join(dir, 'Startup') } };
}

test('autostart: 시작프로그램 폴더는 APPDATA 아래이고, Windows가 아니면 지원하지 않는다', () => {
  assert.equal(startupDir({ env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' } }), join('C:\\Users\\a\\AppData\\Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
  assert.equal(startupDir({ env: {} }), null);
  assert.deepEqual(autostartStatus({ env: { APPDATA: 'x' }, platform: 'darwin' }), { supported: false, enabled: false, file: null });
  assert.throws(() => enableAutostart({ env: { APPDATA: 'x' }, platform: 'darwin' }), /Windows에서만/);
  assert.equal(disableAutostart({ env: { APPDATA: 'x' }, platform: 'darwin' }), false);
});

test('autostart: 등록은 프로그램 폴더의 office-bg start를 최소화 창으로 실행하는 바로 가기를 만들고, 값은 환경변수로 넘긴다', (t) => {
  const { env } = setup(t);
  const program = 'C:\\앱 폴더\\ai-office-2';
  const calls = [];
  const run = (cmd, args, opts) => { calls.push({ cmd, args, env: opts.env }); writeFileSync(opts.env.AIO_LNK, 'lnk'); return { status: 0, stdout: '', stderr: '' }; };
  const made = enableAutostart({ env, platform: 'win32', program, node: 'C:\\Program Files\\nodejs\\node.exe', serverArgs: ['--port', '4790'], run });
  assert.equal(made.file, join(env.AI_OFFICE_STARTUP_DIR, AUTOSTART_NAME));
  assert.equal(made.args, `"${join(program, 'scripts', 'office-bg.mjs')}" start --port 4790`);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.match(calls[0].args.at(-1), /WindowStyle=7/);
  assert.ok(!calls[0].args.join(' ').includes('앱 폴더'), '경로는 명령줄이 아니라 환경변수로 넘긴다');
  assert.equal(calls[0].env.AIO_NODE, 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(calls[0].env.AIO_CWD, program);

  const read = (target) => () => ({ status: 0, stdout: `${target}|${made.args}\n` });
  assert.deepEqual(autostartStatus({ env, platform: 'win32', program, run: read(program + '\\') }), { supported: true, enabled: true, file: made.file, program: program + '\\', args: made.args, here: true });
  assert.equal(autostartStatus({ env, platform: 'win32', program, run: read('C:\\옛 폴더') }).here, false);

  assert.equal(disableAutostart({ env, platform: 'win32' }), true);
  assert.equal(existsSync(made.file), false);
  assert.equal(disableAutostart({ env, platform: 'win32' }), false);
  assert.equal(autostartStatus({ env, platform: 'win32', program }).enabled, false);
});

test('autostart: 바로 가기가 만들어지지 않으면 등록 실패로 알린다', (t) => {
  const { env } = setup(t);
  assert.throws(() => enableAutostart({ env, platform: 'win32', program: 'C:\\p', run: () => ({ status: 1, stdout: '', stderr: '접근이 거부되었습니다\n자세히' }) }), /등록하지 못했습니다: 접근이 거부되었습니다$/);
});
