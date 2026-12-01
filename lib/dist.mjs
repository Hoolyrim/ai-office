// 2.0 전용 배포 저장소에 올리기: 개발 저장소의 지금 커밋에서 깨끗한 사본(추적 파일만, 개발 기록 제외)을 만들어 배포 저장소 main에 한 커밋으로 올린다.
// 개발 저장소의 지난 커밋 기록과 내부 작업 문서(.distignore에 적은 경로)는 배포 저장소로 가지 않는다. 강제 push는 하지 않는다.
// git 실행은 바깥에서 넣는다(테스트에서 임시 저장소로 바꿔 넣는다).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const DIST_IGNORE = '.distignore';
const lines = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
// status --porcelain 줄은 앞 두 글자가 상태라 앞 공백을 지우면 안 된다
const statusLines = (raw) => String(raw || '').split(/\r?\n/).filter((l) => l.length > 3);
const TEXT_EXT = /\.(mjs|cjs|js|json|md|txt|html?|css|ya?ml|toml|sh|ps1|cmd|bat|svg|xml|csv)$/i;

function git(cwd, args, { allowFail = false, buffer = false, env = {} } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: buffer ? 'buffer' : 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) throw new Error(`git을 실행하지 못했습니다: ${r.error.message}`);
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.find((a) => !a.startsWith('-') && !a.includes('=')) || args[0]}에 실패했습니다: ${String(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  return { ok: r.status === 0, out: buffer ? r.stdout : String(r.stdout || '').trim(), raw: buffer ? '' : String(r.stdout || '') };
}

// .distignore: 한 줄에 경로 하나. '/'로 끝나면 그 폴더 아래 전부, 아니면 그 파일. '#'은 주석
export function readDistIgnore(program) {
  const file = join(program, DIST_IGNORE);
  if (!existsSync(file)) return [];
  return lines(readFileSync(file, 'utf8')).filter((l) => !l.startsWith('#')).map((l) => l.replace(/^\/+/, ''));
}
export const distExcluded = (rel, rules) => rules.some((r) => (r.endsWith('/') ? rel.startsWith(r) : rel === r));

// 지금 커밋(HEAD)의 추적 파일 목록과 내용. 작업 폴더의 파일이 아니라 저장소에 든 바이트를 읽는다(줄바꿈 변환의 영향을 받지 않게)
export function snapshot(program) {
  const rules = readDistIgnore(program);
  const all = git(program, ['-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', '-z', 'HEAD']).out.split('\0').filter(Boolean);
  const files = all.filter((f) => f !== DIST_IGNORE && !distExcluded(f, rules));
  return { files, excluded: all.length - files.length, read: (rel) => git(program, ['show', `HEAD:${rel}`], { buffer: true }).out };
}

// 사본의 글 파일에 내부 주소·시트·실명이 남아 있는지(값은 돌려주지 않고 파일 이름만)
export function leakFiles(snap, needles) {
  const list = (needles || []).filter((n) => typeof n === 'string' && n.length >= 2);
  if (!list.length) return [];
  const hits = [];
  for (const rel of snap.files) {
    if (!TEXT_EXT.test(rel)) continue;
    const text = snap.read(rel).toString('utf8');
    if (list.some((n) => text.includes(n))) hits.push(rel);
  }
  return hits;
}

function listTracked(dir) { return git(dir, ['-c', 'core.quotepath=off', 'ls-files', '-z']).out.split('\0').filter(Boolean); }
function pruneEmpty(dir, root = dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && e.name !== '.git') pruneEmpty(join(dir, e.name), root);
  if (dir !== root && !readdirSync(dir).length) rmSync(dir, { recursive: true, force: true });
}

// program: 개발 저장소 폴더, url: 배포 저장소 주소, needles: 올리면 안 되는 값, check: 미리 보기만, tmp: 임시 폴더를 둘 곳
export function distRelease({ program, url, needles = [], check = false, tmp = tmpdir(), message = null }) {
  if (!url) throw new Error('배포 저장소 주소가 없습니다. 처음 한 번 --to <주소>로 알려 주세요.');
  const dirty = statusLines(git(program, ['-c', 'core.quotepath=off', 'status', '--porcelain', '--untracked-files=no']).raw);
  if (dirty.length) throw new Error(`커밋하지 않은 변경이 있어 배포하지 않았습니다: ${dirty.slice(0, 5).map((l) => l.slice(3)).join(', ')}${dirty.length > 5 ? ` 외 ${dirty.length - 5}개` : ''}. 커밋한 뒤 다시 배포하세요.`);
  const source = git(program, ['rev-parse', '--short', 'HEAD']).out;
  const snap = snapshot(program);
  if (!snap.files.includes('package.json')) throw new Error('프로그램 폴더가 아닌 것 같습니다(package.json이 없습니다).');
  const leaks = leakFiles(snap, needles);
  if (leaks.length) throw new Error(`공개하면 안 되는 내용(내부 주소·시트·실명)이 남아 있어 배포하지 않았습니다: ${leaks.slice(0, 6).join(', ')}${leaks.length > 6 ? ` 외 ${leaks.length - 6}개` : ''}. 그 파일을 고치거나 ${DIST_IGNORE}에 적은 뒤 다시 배포하세요.`);

  const work = mkdtempSync(join(tmp, 'office-dist-'));
  try {
    const dir = join(work, 'dist');
    git(work, ['clone', '--quiet', url, 'dist']);
    // 줄바꿈을 바꾸지 않고 저장소에 든 바이트 그대로 올린다
    git(dir, ['config', 'core.autocrlf', 'false']);
    const empty = !git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true }).ok;
    if (empty) git(dir, ['checkout', '--quiet', '-B', 'main']);
    else if (git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).out !== 'main') git(dir, ['checkout', '--quiet', 'main']);
    for (const rel of empty ? [] : listTracked(dir)) rmSync(join(dir, ...rel.split('/')), { force: true });
    for (const rel of snap.files) { const target = join(dir, ...rel.split('/')); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, snap.read(rel)); }
    pruneEmpty(dir);
    git(dir, ['add', '-A']);
    const changed = statusLines(git(dir, ['-c', 'core.quotepath=off', 'status', '--porcelain']).raw).map((l) => l.slice(3));
    const result = { url, source, files: snap.files.length, excluded: snap.excluded, changed, first: empty, check, pushed: false, head: null };
    if (!changed.length || check) return result;
    const who = (key, fallback) => git(program, ['config', key], { allowFail: true }).out || fallback;
    const ident = { GIT_AUTHOR_NAME: who('user.name', 'AI Office'), GIT_AUTHOR_EMAIL: who('user.email', 'ai-office@users.noreply.github.com') };
    git(dir, ['commit', '--quiet', '-m', message || `AI Office 2.0 배포 ${new Date().toISOString().slice(0, 10)} (${source})`], { env: { ...ident, GIT_COMMITTER_NAME: ident.GIT_AUTHOR_NAME, GIT_COMMITTER_EMAIL: ident.GIT_AUTHOR_EMAIL } });
    git(dir, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main']);
    return { ...result, pushed: true, head: git(dir, ['rev-parse', '--short', 'HEAD']).out };
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
