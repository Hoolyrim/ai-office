// 추천배너(추천테마) 등록 전 확인: 명단의 상담사가 블라인드되지 않고 전화상담으로 활동 중인지 관리자 상담사 목록과 대조한다
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteCollectorOf } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS } from '../lib/hongcafe-drivers.mjs';
import { checkThemePayload } from '../lib/hongcafe-theme.mjs';
import { THEME_INPUT, THEME_INPUT_DRY, reviewThemeRoster, runThemeInput, runThemeInputDry } from '../lib/hongcafe-theme-check.mjs';

const today = '2026-12-03';
const NAMES = [1, 2, 3, 4, 5, 6].flatMap((n) => Array.from({ length: 10 }, (_, i) => `상담사${n}-${i + 1}`));
// 관리자 상담사 목록의 줄(readAdminRows가 돌려주는 모양). 모두 퍼플 2단계·전화상담·실적 있음
const adminRows = (change = () => {}) => {
  const rows = NAMES.map((nick, i) => ({ ce: `CE-${i + 1}`, nick, field: '타로', level: '퍼플 2단계', manager: '김담당', services: ['전화상담', '채팅상담'], calls: 3, chats: 1, calls060: 0 }));
  change(rows);
  return rows;
};
function workspace(t, { year = '2026' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-theme-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '보관함', '광고등록', '추천테마');
  mkdirSync(join(dir, '02_배너이미지'), { recursive: true });
  writeFileSync(join(dir, '확정명단.xlsx'), 'stub');
  for (const n of [1, 2, 3, 4, 5, 6]) writeFileSync(join(dir, '02_배너이미지', `${n}.png`), `image:${n}`);
  const sheets = {
    공통설정: [['연도'], [year]],
    테마설정: [['테마번호', '테마명', '이미지번호', '추천대상1', '추천대상2'], ...[1, 2, 3, 4, 5, 6].map((n) => [String(n), `주제 ${n}`, String(n), `문구 ${n}-1`, `문구 ${n}-2`])],
    명단: [['NO', '테마 주제', '노출일자', '분야', '단계(퍼플그린)', '단계(0~6단계)', '상담사명', '비고'],
      ...NAMES.map((name, i) => [String(i + 1), `주제 ${Math.floor(i / 10) + 1}`, '12/7~1/3', '타로', '퍼플', '2단계', name, ''])],
  };
  return { root, output: join(root, 'outputs', 't', 'ads', 'ads-2-추천배너-확정입력.json'), loadSheets: async () => sheets };
}
const run = (runner, ws, rows, calls = []) => runner({ page: null, root: ws.root, output: ws.output, today, loadSheets: ws.loadSheets,
  readRows: async (_page, options) => { calls.push(options); return rows; } });

test('표식: 추천배너 등록 전 확인은 정해진 조회 절차로 실행한다', () => {
  assert.equal(siteCollectorOf('대표 지시: "x". [자동 조회: hongcafe-theme-input] 정해진 절차가 읽는다'), THEME_INPUT);
  assert.equal(siteCollectorOf('[자동 조회: hongcafe-theme-input-dryrun] 시험 입력용'), THEME_INPUT_DRY);
  assert.ok(SITE_COLLECTORS[THEME_INPUT].run === runThemeInput && SITE_COLLECTORS[THEME_INPUT_DRY].run === runThemeInputDry);
});

test('상담사 대조: 목록에 없으면(블라인드)·전화상담이 없으면 등록 불가, 전화 실적이 없으면 확인할 점', () => {
  const themes = [{ no: '1', title: '주제 1', counselors: [
    { name: '가람', color: '퍼플', level: '2단계', row: 2 }, { name: '누스', color: '퍼플', level: '1단계', row: 3 }, { name: '채팅만', color: '그린', level: '3단계', row: 4 },
    { name: '쉬는중', color: '퍼플', level: '5단계', row: 5 }, { name: '옛전화', color: '그린', level: '1단계', row: 6 }, { name: '둘', color: '퍼플', level: '4단계', row: 7 }] }];
  const row = (ce, nick, level, services, calls = 0, calls060 = 0, chats = 0) => ({ ce, nick, level, services, calls, calls060, chats });
  const rows = [
    row('CE-1', '가람', '퍼플 2단계', ['전화상담', '채팅상담'], 4), row('CE-1', '가람', '퍼플 2단계', ['전화상담', '채팅상담'], 4),
    row('CE-2', '채팅만', '그린 3단계', ['채팅상담', '서비스상품'], 0, 0, 9), row('CE-3', '쉬는중', '퍼플 5단계', ['전화상담'], 0, 0, 7),
    row('CE-4', '옛전화', '그린 1단계', ['전화상담'], 0, 2),
    // 예명이 같은 상담사: 엑셀의 단계(퍼플 4단계)가 맞는 줄만 본다
    row('CE-5', '둘', '그린 1단계', ['전화상담'], 20), row('CE-6', '둘', '퍼플 4단계', ['전화상담'], 0),
  ];
  const { errors, warnings, checked } = reviewThemeRoster(themes, rows);
  assert.equal(checked, 6);
  assert.deepEqual(errors, ['[테마 1 주제 1] 누스(명단 3행): 관리자 상담사 목록(그린·퍼플)에 없습니다. 블라인드됐는지 확인해 주세요.',
    '[테마 1 주제 1] 채팅만(명단 4행): 전화상담을 제공하지 않습니다(제공 서비스: 채팅상담, 서비스상품).']);
  assert.deepEqual(warnings, ['[테마 1 주제 1] 쉬는중(명단 5행): 최근 30일 전화상담 실적이 없습니다. 활동 중인지 확인해 주세요.',
    '[테마 1 주제 1] 둘(명단 7행): 최근 30일 전화상담 실적이 없습니다. 활동 중인지 확인해 주세요.']);
  // 엑셀의 단계가 목록과 다르면 예명이 같은 줄을 모두 본다
  assert.deepEqual(reviewThemeRoster([{ no: '1', title: 't', counselors: [{ name: '둘', color: '퍼플', level: '6단계', row: 2 }] }], rows), { errors: [], warnings: [], checked: 1 });
});

test('등록 전 확인: 모두 활동 중이면 확정 입력값과 확인표를 쓰고, 연말을 넘기는 기간은 다음 해로 잡는다', async (t) => {
  const ws = workspace(t), calls = [];
  const { summary } = await run(runThemeInput, ws, adminRows(), calls);
  assert.deepEqual(calls.map((c) => c.period), [{ start: '2026-11-04', end: '2026-12-03' }]);
  assert.match(summary, /^\[추천배너 등록 전 확인\]/); assert.match(summary, /노출 기간: 2026-12-07 ~ 2027-01-03/);
  assert.match(summary, /상담사 활동 검토: 명단 60명을 관리자 상담사 목록\(60명, 실적 2026-11-04 ~ 2026-12-03\)과 대조 — 블라인드·전화상담 미제공 0명, 전화상담 실적 없음 0명/);
  assert.match(summary, /결과: 등록 가능$/);
  const payload = JSON.parse(readFileSync(ws.output, 'utf8'));
  assert.deepEqual([payload.dryRun, payload.errors, payload.rosterCheck.checked], [false, [], 60]);
  assert.equal(readFileSync(ws.output.replace(/\.json$/, '-확인표.md'), 'utf8'), `${summary}\n`);
  // 등록 절차의 입력 확인을 그대로 통과한다(상담사 검토 결과는 대조하지 않는다)
  assert.equal((await checkThemePayload(ws.root, payload, { today, loadSheets: ws.loadSheets })).themes.length, 6);
  await run(runThemeInputDry, ws, adminRows());
  assert.equal(JSON.parse(readFileSync(ws.output, 'utf8')).dryRun, true);
});

test('등록 전 확인: 블라인드된 상담사는 모두 모아 알리고 멈추며, 실적 없는 상담사는 확인할 점으로 남긴다', async (t) => {
  const ws = workspace(t);
  const blinded = adminRows((rows) => { rows.splice(11, 1); rows.splice(0, 1); rows[5].calls = 0; });
  await assert.rejects(run(runThemeInput, ws, blinded), (error) => error instanceof BannerError && error.step === '등록 전 확인'
    && /등록할 수 없는 문제가 2건 있습니다: \[테마 1 주제 1\] 상담사1-1\(명단 2행\): 관리자 상담사 목록\(그린·퍼플\)에 없습니다.* \/ \[테마 2 주제 2\] 상담사2-2\(명단 13행\)/.test(error.message)
    && /엑셀의 명단을 고쳐 저장한 뒤 다시 지시해 주세요/.test(error.message));
  const table = readFileSync(ws.output.replace(/\.json$/, '-확인표.md'), 'utf8');
  assert.match(table, /등록할 수 없는 문제:\n- \[테마 1 주제 1\] 상담사1-1/); assert.match(table, /확인할 점:\n- \[테마 1 주제 1\] 상담사1-7\(명단 8행\): 최근 30일 전화상담 실적이 없습니다/);
  assert.match(table, /결과: 등록할 수 없습니다/);
  // 문제가 적힌 확정 입력값으로는 등록하지 않는다
  await assert.rejects(checkThemePayload(ws.root, JSON.parse(readFileSync(ws.output, 'utf8')), { today, loadSheets: ws.loadSheets }), /등록 전 확인에서 등록할 수 없는 문제/);
  // 실적만 없는 상담사는 막지 않는다
  const quiet = workspace(t);
  const { summary } = await run(runThemeInput, quiet, adminRows((rows) => { rows[5].calls = 0; }));
  assert.match(summary, /결과: 등록 가능 \(확인할 점 1건\)$/);
});

test('등록 전 확인: 엑셀에 문제가 있으면 관리자 목록을 읽지 않고 멈춘다', async (t) => {
  const ws = workspace(t, { year: '26' }), calls = [];
  await assert.rejects(run(runThemeInput, ws, adminRows(), calls), /연도를 네 자리 숫자/);
  assert.equal(calls.length, 0); assert.ok(existsSync(ws.output));
});
