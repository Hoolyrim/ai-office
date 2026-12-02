// 광고 등록 도구(등록 전 확인): 레포 shared/보관함/ 의 도구가 공통 흐름(precheck-lib.cjs)과 함께 작업 공간에 들어가 실행되는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKSPACE_MARKER } from '../lib/paths.mjs';
import { syncSharedFiles } from '../lib/shared-org.mjs';

const program = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL_DIR = ['보관함', '광고등록', '도구'];
const sharedTools = join(program, 'shared', ...TOOL_DIR);
const TOOLS = { 'real-photo-banner.cjs': '진짜사진 배너', 'recommended-theme.cjs': '추천배너', 'subject-banner.cjs': '주제배너' };

test('도구 배포: shared의 도구 셋과 precheck-lib.cjs가 같은 버전으로 작업 공간에 들어가고, 예전 도구는 덮어쓴 뒤 보관한다', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-ads-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, WORKSPACE_MARKER), `program: ${program}\n`);
  // 공통 흐름을 쓰는 도구는 그 파일과 함께 실려 있어야 한다
  const shipped = readdirSync(sharedTools).filter((name) => name.endsWith('.cjs'));
  assert.deepEqual(shipped.sort(), ['precheck-lib.cjs', ...Object.keys(TOOLS)].sort());
  for (const name of Object.keys(TOOLS)) assert.match(readFileSync(join(sharedTools, name), 'utf8'), /require\('\.\/precheck-lib\.cjs'\)/);

  // 기존 작업 공간: 공통 흐름이 없던 예전 도구가 있어도 넷이 함께 새 버전이 된다
  const tools = join(root, ...TOOL_DIR);
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, 'real-photo-banner.cjs'), '// 예전 도구\n');
  const synced = syncSharedFiles({ root, program });
  for (const name of shipped) assert.ok(readFileSync(join(tools, name)).equals(readFileSync(join(sharedTools, name))), name);
  assert.ok(synced.backup && existsSync(join(synced.backup, '광고등록', '도구', 'real-photo-banner.cjs')), '덮어쓴 예전 도구를 보관한다');
  // 다시 맞추면 바뀌는 것이 없다
  assert.deepEqual(syncSharedFiles({ root, program }).copied, []);

  // 들어간 도구가 프로그램의 등록 기능을 불러 입력 자료를 점검한다(입력 자료가 없으니 문제를 알리고 종료 코드 1)
  for (const [name, label] of Object.entries(TOOLS)) {
    const run = spawnSync(process.execPath, [join(tools, name), '--check'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 1, `${name}: ${run.stderr}`);
    assert.match(run.stderr, new RegExp(`${label} 입력 자료에 문제가 있습니다: 엑셀 파일이 없습니다`));
  }
});
