// 예약 화면의 계산(schedule-view.js)과 예약 저장의 회차 기록·고정 절차 묶기(lib/schedules.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindingOf, modeOf, nowText, payloadOf, problemCount, recipeFor, repeatTexts, suggestions, todayRows } from '../dashboard/public/schedule-view.js';
import { createSchedules } from '../lib/schedules.mjs';

const guides = [
  { id: 'athena-sales', title: '아테나 매출 확인', recipe: 'athena-sales', examples: [{ label: '지금 확인', text: '아테나 매출 확인해줘' }, { label: '정기 예약', text: '매일 오전 9시 10분에 아테나 매출 확인해줘' }] },
  { id: 'cafe', title: '카페 글 올리기', recipe: 'cafe-post', examples: [{ label: '지금', text: '카페에 글 올려줘' }, { label: '정기 예약', text: '매일 오전 9시에 카페에 글 올려줘' }] },
  { id: 'brief', title: 'AI 동향 브리핑', recipe: '', examples: [{ label: '지금', text: 'AI 동향 브리핑 써줘' }, { label: '정기 예약', text: '매주 월요일 오전 8시에 AI 동향 브리핑 써줘' }] },
  { id: 'none', title: '예시 없음', recipe: '', examples: [] },
];
const recipes = [{ id: 'athena-sales', goal: '아테나 매출 확인', toolOnly: true, publishes: false }, { id: 'cafe-post', goal: '카페 글', toolOnly: false, publishes: true }];

test('묶인 업무: 고정 절차 → 가이드 문장 → 없음 순으로 찾고, 지금 실행은 읽기만 하는 고정 절차에만 허락한다', () => {
  assert.equal(nowText(guides[0]), '아테나 매출 확인해줘');
  assert.deepEqual(repeatTexts(guides[0]), ['매일 오전 9시 10분에 아테나 매출 확인해줘']);
  const fixed = bindingOf({ prompt: '매일 오전 9시 10분에 아테나 매출 확인해줘', recipe: 'athena-sales' }, guides, recipes);
  assert.deepEqual([fixed.kind, fixed.guide.id, fixed.toolOnly, fixed.publishes, fixed.runNow], ['fixed', 'athena-sales', true, false, true]);
  const posting = bindingOf({ prompt: '카페에 글 올려줘', recipe: 'cafe-post' }, guides, recipes);
  assert.deepEqual([posting.kind, posting.toolOnly, posting.publishes, posting.runNow], ['fixed', false, true, false], '게시가 있는 업무는 지금 실행을 내놓지 않는다');
  const loose = bindingOf({ prompt: '매주 월요일 오전 8시에 AI 동향 브리핑 써줘' }, guides, recipes);
  assert.deepEqual([loose.kind, loose.guide.id, loose.runNow], ['loose', 'brief', false]);
  const sameWork = bindingOf({ prompt: '매일 오전 9시 10분에 아테나 매출 확인해줘' }, guides, recipes);
  assert.deepEqual([sameWork.kind, sameWork.guide.id, sameWork.runNow], ['loose', 'athena-sales', false], '절차에 묶이지 않았으면 같은 업무라도 AI 비서가 계획한다');
  assert.equal(bindingOf({ prompt: '시장 소식을 조사해 줘' }, guides, recipes).kind, 'free');
  const gone = bindingOf({ prompt: '아테나 매출 확인해줘', recipe: 'removed-recipe' }, guides, recipes);
  assert.deepEqual([gone.kind, gone.recipe, gone.runNow], ['loose', null, false], '없어진 절차에 묶인 예약은 묶이지 않은 것으로 본다');
});

test('권장 예약: 가이드의 정기 예약 문장 중 아직 없는 것만, 읽기만 하는 업무를 구분한다', () => {
  const all = suggestions(guides, [], recipes);
  assert.deepEqual(all.map((s) => [s.guide.id, s.recipe, s.readOnly]), [['athena-sales', 'athena-sales', true], ['cafe', 'cafe-post', false], ['brief', '', false]]);
  assert.deepEqual(suggestions(guides, [{ prompt: '매일 오전 9시 10분에 아테나 매출 확인해줘', recipe: 'athena-sales' }], recipes).map((s) => s.guide.id), ['cafe', 'brief']);
  assert.deepEqual(suggestions(guides, [{ prompt: '매주 화요일 9시에 AI 동향 브리핑 써줘' }], recipes).map((s) => s.guide.id), ['athena-sales', 'cafe'], '문장이 같은 업무면 시각이 달라도 이미 있는 것으로 본다');
  assert.equal(suggestions(guides, [{ prompt: '아테나 매출 확인해줘', recipe: 'athena-sales', completed: true }], recipes).length, 3, '끝난 예약은 세지 않는다');
});

test('오늘 일정과 챙겨 볼 예약 수', () => {
  const now = Date.parse('2026-12-01T03:00:00Z'); // 한국 12월 1일 12:00
  const list = [
    { id: 'a', time: '15:00', enabled: true, nextAt: '2026-12-01T06:00:00.000Z' },
    { id: 'b', time: '09:10', enabled: true, nextAt: '2026-12-02T00:10:00.000Z', lastRun: { slot: '2026-12-01', status: 'done', startedAt: '2026-12-01T00:10:00.000Z' } },
    { id: 'c', time: '10:30', enabled: true, nextAt: '2026-12-02T01:30:00.000Z', lastSkipped: { at: '2026-12-01T01:40:00.000Z', reason: '건너뜀' } },
    { id: 'd', time: '11:00', enabled: false, nextAt: '2026-12-01T02:00:00.000Z' },
    { id: 'e', time: '08:00', enabled: true, nextAt: '2026-12-03T23:00:00.000Z', lastRun: { slot: '2026-11-30', status: 'failed', startedAt: '2026-11-29T23:00:00.000Z' } },
  ];
  assert.deepEqual(todayRows(list, now).map((r) => [r.item.id, r.state]), [['b', 'done'], ['c', 'skipped'], ['a', 'waiting']]);
  assert.equal(problemCount(list), 2, '건너뛴 c와 실패한 e');
  assert.equal(problemCount([{ ...list[2], lastRun: { startedAt: '2026-12-01T02:00:00.000Z', status: 'done' } }]), 0, '건너뛴 뒤에 다시 돌았으면 세지 않는다');
});

test('양식 ↔ 저장 값: 주기 종류와 묶을 절차', () => {
  assert.equal(modeOf({ monthDays: [15] }), 'monthly');
  assert.equal(modeOf({ weekdays: [1, 2, 3, 4, 5] }), 'weekdays');
  assert.equal(modeOf({ weekdays: [1, 3, 5] }), 'weekly');
  assert.equal(modeOf({ times: 1, startDate: '2026-12-05' }), 'once');
  assert.equal(modeOf({ times: 3 }), 'daily');
  const base = { prompt: ' 아테나 매출 확인해줘 ', time: '09:10', recipe: 'athena-sales' };
  assert.deepEqual(payloadOf({ ...base, mode: 'daily' }), { prompt: '아테나 매출 확인해줘', time: '09:10', startDate: null, times: null, weekdays: null, monthDays: null, recipe: 'athena-sales' });
  assert.deepEqual(payloadOf({ ...base, mode: 'daily', keep: { times: 3, startDate: '2026-12-02' } }).times, 3, '매일 예약의 횟수·시작 날짜는 그대로 둔다');
  assert.deepEqual(payloadOf({ ...base, mode: 'weekdays' }).weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(payloadOf({ ...base, mode: 'weekly', days: ['5', '1', '1'] }).weekdays, [1, 5]);
  assert.deepEqual(payloadOf({ ...base, mode: 'monthly', monthDay: '15' }).monthDays, [15]);
  assert.deepEqual([payloadOf({ ...base, mode: 'once', date: '2026-12-05' }).startDate, payloadOf({ ...base, mode: 'once', date: '2026-12-05' }).times], ['2026-12-05', 1]);
  assert.match(payloadOf({ ...base, mode: 'weekly', days: [] }).error, /요일/);
  assert.match(payloadOf({ ...base, mode: 'monthly', monthDay: '40' }).error, /1~31/);
  assert.match(payloadOf({ ...base, mode: 'once', date: '' }).error, /날짜/);
  assert.match(payloadOf({ ...base, prompt: ' ', mode: 'daily' }).error, /업무/);
  assert.match(payloadOf({ ...base, time: '', mode: 'daily' }).error, /시각/);
  assert.equal(recipeFor('아테나 매출 확인해줘', guides[0]), 'athena-sales');
  assert.equal(recipeFor('아테나 매출 확인하고 보고서도 써줘', guides[0]), '', '문장을 바꾸면 절차에 묶지 않는다');
  assert.equal(recipeFor('매일 오전 9시 10분에 아테나 매출 확인해줘', null, { prompt: '매일 오전 9시 10분에 아테나 매출 확인해줘', recipe: 'athena-sales' }), 'athena-sales', '고치면서 지시를 안 바꿨으면 원래 절차');
  assert.equal(recipeFor('다른 일', null, { prompt: '원래 일', recipe: 'athena-sales' }), '');
});

test('예약 저장: 회차 기록을 10건까지 남기고, 수정으로 고정 절차를 묶거나 푼다', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-schedview-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  let stamp = Date.parse('2026-10-30T01:59:00Z'); const runs = [], started = [];
  const options = { root, now: () => stamp, runs: () => runs, start: (request) => { started.push(request); const id = `run-${started.length}`; const run = { id, rootId: id, schedule: request.schedule, status: 'running', task: id }; runs.push(run); return run; } };
  let store = createSchedules(options);
  const item = store.add({ time: '11:00', prompt: '아테나 매출 확인해줘', recipe: 'athena-sales' });
  assert.equal(item.recipe, 'athena-sales');
  for (let day = 0; day < 12; day++) {
    stamp = Date.parse('2026-10-30T02:00:00Z') + day * 86400000; store.tick();
    runs.at(-1).status = 'done';
  }
  assert.equal(started.length, 12);
  assert.equal(started[0].recipe, 'athena-sales');
  let now = store.list()[0];
  assert.equal(now.history.length, 10, '지난 회차는 10건까지');
  assert.deepEqual([now.history[0].slot, now.history[0].status], ['2026-11-09', 'done'], '가장 최근 것이 맨 앞');
  assert.equal(now.lastRun.slot, '2026-11-10');
  // 꺼져 있던 시각은 건너뛰고 기록에 남긴다
  stamp = Date.parse('2026-11-12T05:00:00Z'); store = createSchedules(options);
  now = store.list()[0];
  assert.equal(now.history[0].status, 'skipped');
  assert.match(now.history[0].summary, /건너뛰었습니다/);
  // 절차 풀기·다시 묶기·그대로 두기
  assert.equal(store.update(item.id, { recipe: '' }).recipe, undefined);
  assert.equal(store.list()[0].recipe, undefined);
  assert.equal(store.update(item.id, { recipe: 'athena-sales' }).recipe, 'athena-sales');
  assert.equal(store.update(item.id, { enabled: false }).recipe, 'athena-sales', 'recipe를 보내지 않으면 그대로');
});
