import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccountCheck, toolCheckName } from '../lib/account-check.mjs';
import { preflightTools } from '../lib/recipes.mjs';
import { startServer } from '../dashboard/server.mjs';

function workspace(t) {
  const temp = mkdtempSync(join(tmpdir(), 'office-account-check-')), root = join(temp, 'workspace');
  mkdirSync(join(root, 'org'), { recursive: true });
  for (const [dir, file, head] of [['상담사관리', 'erp-collect.cjs', '//   node erp-collect.cjs --check        ERP 로그인만 확인(시작 전 점검용)'], ['현황판', 'athena-watch.cjs', '// 머리말에 점검 설명이 없는 도구']]) {
    mkdirSync(join(root, '보관함', dir, '도구'), { recursive: true });
    writeFileSync(join(root, '보관함', dir, '도구', file), `${head}\nprocess.exit(0);\n`);
  }
  const stage = { id: 'a', agent: 'x', title: 't' };
  writeFileSync(join(root, 'org', 'recipes.json'), JSON.stringify({ recipes: [
    { id: 'mail', when: '메일', preflight: [{ tool: '보관함/상담사관리/도구/erp-collect.cjs' }], plan: { goal: '상담사 메일 준비', stages: [stage] } },
    { id: 'mail2', when: '수집', preflight: [{ tool: '보관함/상담사관리/도구/erp-collect.cjs' }], plan: { goal: '자료 수집 {{date}}', stages: [stage] } },
    { id: 'athena', when: '아테나', preflight: [{ tool: '보관함/현황판/도구/athena-watch.cjs' }], plan: { goal: '아테나 확인', stages: [stage] } },
    { id: 'plain', when: '그냥', plan: { goal: '점검 없는 절차', stages: [stage] } }] }));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return { temp, root };
}
const loggedIn = { claude: { installed: true, loggedIn: true }, codex: { installed: true, loggedIn: false } };
const asideOf = (status) => ({ status: async () => status });

test('계정 점검: 고정 절차의 점검 도구를 한 번씩만 모으고 이름·쓰는 업무를 붙인다', (t) => {
  const { root } = workspace(t);
  const tools = preflightTools(root);
  assert.deepEqual(tools.map((x) => x.tool), ['보관함/상담사관리/도구/erp-collect.cjs', '보관함/현황판/도구/athena-watch.cjs']);
  assert.deepEqual(tools[0].uses, ['상담사 메일 준비', '자료 수집']);
  assert.equal(toolCheckName(root, tools[0].tool), 'ERP 로그인');
  assert.match(toolCheckName(root, tools[1].tool), /현황판/);
});

test('계정 점검: 확인 전 → 점검 → 정상·확인 필요를 나누고, 쓰지 않는 AI 도구는 문제로 세지 않는다', async (t) => {
  const { root } = workspace(t);
  const ran = [];
  const check = createAccountCheck({ root, tools: () => loggedIn, engines: () => ['claude'], aside: asideOf({ installed: true, running: true, signedIn: true }),
    connections: () => [{ id: 'c1', label: '회사 메일', status: 'needs_login' }, { id: 'c2', label: '홍보 네이버', status: 'connected', naverApi: { configured: true, connected: false } }],
    runTool: async (tool) => { ran.push(tool); return tool.includes('erp') ? { ok: true } : { ok: false, message: '아테나 로그인이 필요합니다. password=hunter2' }; } });
  const before = check.report();
  assert.equal(before.checkedAt, null);
  assert.equal(before.items.find((i) => i.id === 'ai-codex').status, 'info', 'Claude로 일하는 조직에서 Codex 미로그인은 참고');
  assert.equal(before.items.filter((i) => i.group === 'site').every((i) => i.status === 'unknown'), true);
  assert.equal(before.problems, 1, '연결 계정의 재연결 필요만 문제');
  const after = await check.check();
  assert.equal(ran.length, 2);
  const site = (name) => after.items.find((i) => i.group === 'site' && i.name === name);
  assert.equal(site('ERP 로그인').status, 'ok');
  const athena = after.items.find((i) => i.id === 'site-보관함/현황판/도구/athena-watch.cjs');
  assert.equal(athena.status, 'problem'); assert.match(athena.detail, /아테나 로그인이 필요합니다/); assert.doesNotMatch(athena.detail, /hunter2/);
  assert.equal(after.items.find((i) => i.id === 'aside').status, 'ok');
  assert.match(after.items.find((i) => i.id === 'conn-c2').detail, /공식 API는 아직 연결 전/);
  assert.deepEqual([after.problems, after.unknown, after.checking], [2, 0, false]);
  assert.ok(after.checkedAt);
  assert.deepEqual(Object.keys(check.summary()).sort(), ['checkedAt', 'checking', 'ok', 'problems', 'rev', 'unknown']);
  assert.doesNotMatch(JSON.stringify(check.summary()), /회사 메일|아테나/, '화면 상태 요약에는 이름·사유를 싣지 않는다');
});

test('계정 점검: Codex를 쓰는 조직이면 Codex 미로그인이 문제이고, 자동 점검은 꺼진 Aside·진행 중인 업무·최근 확인을 건드리지 않는다', async (t) => {
  const { root } = workspace(t);
  let ran = 0, clock = Date.parse('2026-11-29T01:00:00Z'), working = false, running = false;
  const check = createAccountCheck({ root, tools: () => loggedIn, engines: () => ['claude', 'codex'], now: () => clock, busy: () => working,
    aside: { status: async () => ({ installed: true, running, signedIn: running ? true : null }) }, runTool: async () => { ran += 1; return { ok: true }; } });
  assert.equal(check.report().items.find((i) => i.id === 'ai-codex').status, 'problem');
  await check.check({ auto: true });
  assert.equal(ran, 0, 'Aside가 꺼져 있으면 사이트 점검 도구를 돌리지 않는다');
  const off = check.report();
  assert.deepEqual([off.items.find((i) => i.id === 'aside').status, off.items.find((i) => i.group === 'site').status], ['problem', 'unknown']);
  assert.match(off.items.find((i) => i.id === 'aside').detail, /꺼져 있습니다/);
  await check.check();
  assert.equal(ran, 0, '직접 눌러도 Aside가 꺼져 있으면 돌리지 않는다');
  clock += 2 * 60 * 60 * 1000; running = true; working = true;
  await check.check({ auto: true });
  assert.equal(ran, 0, '업무가 진행 중이면 자동 점검을 미룬다');
  working = false;
  await check.check({ auto: true });
  assert.equal(ran, 2);
  await check.check({ auto: true });
  assert.equal(ran, 2, '1시간 안에는 자동으로 다시 돌지 않는다');
  const [a, b] = [check.check(), check.check()];
  assert.equal(a, b, '동시에 눌러도 한 번만 돈다');
  await a;
  assert.equal(ran, 4, '직접 누르면 바로 다시 확인한다');
});

test('계정 점검: Aside가 꺼져 있어 못 본 점검은 "최근 확인"으로 치지 않고, 없는 점검 도구는 빼지 않고 문제로 알린다', async (t) => {
  const { root } = workspace(t);
  let ran = 0, running = false;
  await rm(join(root, '보관함', '현황판', '도구', 'athena-watch.cjs'));
  const check = createAccountCheck({ root, tools: () => loggedIn, engines: () => ['claude'], aside: { status: async () => ({ installed: true, running, signedIn: true }) },
    runTool: async () => { ran += 1; return { ok: true }; } });
  const missing = check.report().items.find((i) => i.id === 'site-보관함/현황판/도구/athena-watch.cjs');
  assert.equal(missing.status, 'problem'); assert.match(missing.detail, /점검 도구 파일이 없거나/); assert.deepEqual(missing.uses, ['아테나 확인']);
  await check.check({ auto: true });
  assert.equal(ran, 0);
  running = true;
  await check.check({ auto: true });
  assert.equal(ran, 1, 'Aside를 켜고 화면을 다시 열면 바로 확인한다(없는 도구는 돌리지 않는다)');
  const rev = check.summary().rev;
  assert.match(rev, /^[0-9a-f]{10}$/);
  assert.equal(check.summary().rev, rev, '내용이 같으면 지문도 같다');
});

test('계정 점검: 서버를 끌 때 돌던 점검 도구를 끝내고, 그 뒤에는 알리지도 새로 시작하지도 않는다', async (t) => {
  const { root } = workspace(t);
  let notified = 0, aborted = false, started;
  const begun = new Promise((resolve) => { started = resolve; });
  const check = createAccountCheck({ root, tools: () => loggedIn, engines: () => ['claude'], onChange: () => { notified += 1; },
    runTool: (tool, { signal }) => new Promise((resolve) => { started(); signal.addEventListener('abort', () => { aborted = true; resolve({ ok: false, message: '중단' }); }); }) });
  const run = check.check();
  await begun;
  const before = notified;
  check.stop();
  const after = await run;
  assert.equal(aborted, true);
  assert.equal(notified, before, '끈 뒤에는 화면에 알리지 않는다');
  assert.equal(after.items.some((i) => i.status === 'checking'), false, '"확인 중"으로 남지 않는다');
  await check.check();
  assert.equal(after.checking, false);
});

test('계정 점검 API: 토큰 없이는 항목을 주지 않고, 화면 상태에는 숫자만 싣는다', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'office-account-check-api-')), root = join(temp, 'workspace'); mkdirSync(root);
  const server = await startServer({ root, port: 0, quiet: true, connectionBase: join(temp, 'private'),
    env: { ...process.env, CLAUDE_BIN: join(temp, 'missing-claude'), CODEX_BIN: join(temp, 'missing-codex'), ASIDE_BIN: join(temp, 'missing-aside') } });
  t.after(async () => { await server.close(); await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${server.port}`;
  const headers = { Origin: base, 'X-Office-Token': server.token, 'Content-Type': 'application/json' };
  const request = async (path, method = 'GET', body, auth = headers) => {
    const res = await fetch(base + path, { method, headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await request('/api/accounts', 'GET', undefined, {})).status, 403);
  assert.equal((await request('/api/accounts/check', 'POST', { auto: true }, {})).status, 403);
  await request('/api/connections', 'POST', { provider: 'naver', label: '업무용 네이버' });
  const listed = await request('/api/accounts');
  assert.equal(listed.status, 200);
  const conn = listed.data.items.find((i) => i.group === 'connection');
  assert.deepEqual([conn.name, conn.status, conn.action], ['업무용 네이버', 'problem', 'connections']);
  const state = await request('/api/state', 'GET', undefined, {});
  assert.equal(state.data.accountStatus.problems >= 1, true);
  assert.doesNotMatch(JSON.stringify(state.data.accountStatus), /업무용 네이버/);
  const started = await request('/api/accounts/check', 'POST', { auto: false });
  assert.equal(started.status, 202);
  assert.ok(Array.isArray(started.data.items));
});
