// 2.0 전용 배포 저장소에 올리기: 깨끗한 사본(개발 기록·내부 문서 제외)을 한 커밋으로 올린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { distExcluded, distRelease, readDistIgnore } from '../lib/dist.mjs';

const ENV = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
Object.assign(process.env, ENV);
const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
function sh(cwd, ...args) { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); }
function write(repo, rel, text) { const f = join(repo, ...rel.split('/')); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'office-dist-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const bare = join(dir, 'dist.git'), dev = join(dir, 'dev');
  sh(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  mkdirSync(dev); sh(dev, 'init', '-q', '-b', 'v2-dev'); sh(dev, 'config', 'core.autocrlf', 'false');
  write(dev, 'package.json', '{"name":"x"}\n'); write(dev, 'lib/a.mjs', 'export const a = 1;\n'); write(dev, 'docs/SPEC.md', '# 명세\n');
  write(dev, 'docs/v2/PROGRESS.md', '내부 작업 기록\n'); write(dev, '.distignore', '# 주석\ndocs/v2/\nscripts/internal.mjs\n'); write(dev, 'scripts/internal.mjs', '// 내부용\n');
  write(dev, 'shared/보관함/양식/틀.docx', Buffer.from([80, 75, 3, 4, 0, 255, 13, 10]));
  sh(dev, 'add', '-A'); sh(dev, 'commit', '-q', '-m', '개발 커밋 1');
  return { dir, bare, dev, tmp: dir };
}
const tree = (bare) => sh(bare, '-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).sort();

test('배포 제외 규칙: 폴더는 아래 전부, 파일은 그 파일만', () => {
  assert.equal(distExcluded('docs/v2/PROGRESS.md', ['docs/v2/']), true);
  assert.equal(distExcluded('docs/v2x/a.md', ['docs/v2/']), false);
  assert.equal(distExcluded('scripts/internal.mjs', ['scripts/internal.mjs']), true);
  assert.equal(distExcluded('scripts/internal.mjs.bak', ['scripts/internal.mjs']), false);
});

test('배포: 개발 기록 없이 깨끗한 사본을 한 커밋으로 올리고, 제외 경로·지운 파일을 반영한다', { skip: !hasGit && 'git 없음' }, (t) => {
  const { bare, dev, tmp } = setup(t);
  assert.deepEqual(readDistIgnore(dev), ['docs/v2/', 'scripts/internal.mjs']);
  const preview = distRelease({ program: dev, url: bare, check: true, tmp });
  assert.deepEqual([preview.pushed, preview.first, preview.files, preview.excluded], [false, true, 4, 3], '미리 보기는 올리지 않는다(.distignore 자신도 싣지 않는다)');
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'main'], { cwd: bare }).status !== 0, true);

  const first = distRelease({ program: dev, url: bare, tmp });
  assert.equal(first.pushed, true);
  assert.deepEqual(tree(bare), ['docs/SPEC.md', 'lib/a.mjs', 'package.json', 'shared/보관함/양식/틀.docx'].sort());
  assert.equal(sh(bare, 'rev-list', '--count', 'main'), '1', '개발 저장소의 지난 커밋은 가지 않는다');
  assert.match(sh(bare, 'log', '-1', '--format=%s', 'main'), /AI Office 2\.0 배포/);
  assert.deepEqual([...spawnSync('git', ['show', 'main:shared/보관함/양식/틀.docx'], { cwd: bare }).stdout], [80, 75, 3, 4, 0, 255, 13, 10], '바이트 그대로 올린다');
  assert.equal(distRelease({ program: dev, url: bare, tmp }).pushed, false, '바뀐 내용이 없으면 올리지 않는다');

  // 고치고 지운 것을 다음 배포가 반영한다(받는 PC는 그대로 이어 받는다)
  write(dev, 'lib/a.mjs', 'export const a = 2;\n'); rmSync(join(dev, 'docs', 'SPEC.md')); write(dev, 'lib/b.mjs', 'export const b = 1;\n');
  sh(dev, 'add', '-A'); sh(dev, 'commit', '-q', '-m', '개발 커밋 2');
  const second = distRelease({ program: dev, url: bare, tmp });
  assert.deepEqual(second.changed.sort(), ['docs/SPEC.md', 'lib/a.mjs', 'lib/b.mjs']);
  assert.deepEqual(tree(bare), ['lib/a.mjs', 'lib/b.mjs', 'package.json', 'shared/보관함/양식/틀.docx'].sort());
  assert.equal(sh(bare, 'rev-list', '--count', 'main'), '2');
  const member = join(tmp, 'member'); sh(tmp, 'clone', '-q', bare, member);
  assert.equal(existsSync(join(member, 'docs', 'v2')), false);
  assert.equal(readFileSync(join(member, 'lib', 'a.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export const a = 2;\n');
});

test('배포: 커밋 안 된 변경이 있거나 실명·내부 주소가 남아 있으면 올리지 않는다', { skip: !hasGit && 'git 없음' }, (t) => {
  const { bare, dev, tmp } = setup(t);
  write(dev, 'lib/a.mjs', '고치는 중\n');
  assert.throws(() => distRelease({ program: dev, url: bare, tmp }), /커밋하지 않은 변경.*lib\/a\.mjs/);
  sh(dev, 'checkout', '-q', '--', 'lib/a.mjs');
  write(dev, 'lib/c.mjs', '// 문의: https://erp.internal.example.co.kr/list\n'); sh(dev, 'add', '-A'); sh(dev, 'commit', '-q', '-m', '주소가 든 커밋');
  assert.throws(() => distRelease({ program: dev, url: bare, needles: ['erp.internal.example.co.kr', '가나다'], tmp }), (err) => /공개하면 안 되는 내용.*lib\/c\.mjs/.test(err.message) && !err.message.includes('erp.internal'));
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'main'], { cwd: bare }).status !== 0, true, '아무것도 올라가지 않는다');
  // 제외한 경로에 있는 것은 검사하지 않는다(어차피 가지 않는다)
  write(dev, 'docs/v2/PROGRESS.md', '가나다 대표 작업 기록\n'); sh(dev, 'rm', '-q', 'lib/c.mjs'); sh(dev, 'add', '-A'); sh(dev, 'commit', '-q', '-m', '정리');
  assert.equal(distRelease({ program: dev, url: bare, needles: ['가나다'], tmp }).pushed, true);
  assert.throws(() => distRelease({ program: dev, url: '', tmp }), /배포 저장소 주소가 없습니다/);
});
