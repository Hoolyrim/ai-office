// 현황판 상담사: 신호 계산(counselor-calc.js)과 서버가 챙길 것·광고 기록을 붙이는 부분(lib/board.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filterStage, flagsOf, sortCounselors, stageOf, stageSummary, summarize, trend } from '../dashboard/public/counselor-calc.js';
import { loadCounselors, nickOfItem } from '../lib/board.mjs';

const person = (nick, week = {}, extra = {}) => ({ nick, grade: '퍼플 3단계', cat: '타로', week: { sales: 500000, salesDiff: 0, consults: 20, consultsDiff: 0, missed: 0, unanswered: 0, hours: 30, hoursDiff: 0, ...week }, month: {}, analysis: null, history: [], todo: [], ads: [], ...extra });
const ids = (c) => flagsOf(c).map((f) => f.id);

test('신호: 매출·접속 급감, 미답 후기, 부재중, 위험 단골을 기준대로 잡고 작은 값의 흔들림은 넘긴다', () => {
  assert.deepEqual(ids(person('평소')), []);
  assert.deepEqual(ids(person('급감', { sales: 600000, salesDiff: -400000 })), ['sales-drop']);
  assert.deepEqual(ids(person('조금 줄어듦', { sales: 800000, salesDiff: -200000 })), [], '전주 100만 원에서 20% 감소는 급감이 아니다');
  assert.deepEqual(ids(person('전주 매출이 작음', { sales: 10000, salesDiff: -50000 })), [], '전주 매출이 기준보다 작으면 따지지 않는다');
  assert.deepEqual(ids(person('급상승', { sales: 900000, salesDiff: 400000 })), ['sales-jump']);
  assert.deepEqual(ids(person('접속 없음', { hours: 0, hoursDiff: -12 })), ['no-access']);
  assert.deepEqual(ids(person('접속 급감', { hours: 8, hoursDiff: -12 })), ['hours-drop']);
  assert.deepEqual(ids(person('원래 접속이 적음', { hours: 1, hoursDiff: -2 })), []);
  assert.deepEqual(ids(person('미답', { unanswered: 3 })), ['unanswered']);
  assert.deepEqual(ids(person('부재중', { missed: 8, consults: 5 })), ['missed']);
  assert.deepEqual(ids(person('부재중보다 상담이 많음', { missed: 8, consults: 40 })), []);
  assert.deepEqual(ids(person('위험 단골', {}, { analysis: { riskCount: 6, vipTotal: 10 } })), ['risk']);
  assert.deepEqual(ids(person('위험 단골 비율 낮음', {}, { analysis: { riskCount: 6, vipTotal: 40 } })), []);
  assert.deepEqual(ids(person('값 없음', { sales: null, salesDiff: null, hours: null, hoursDiff: null })), []);
  // 아테나에서 읽은 값: 강등·승급 예정, 통화 연결
  assert.deepEqual(flagsOf(person('강등 예정', {}, { athena: { demote: { from: '퍼플 3단계', to: '퍼플 2단계', date: '', state: '강등 보류 · 내달 1일 강등 예정' } } })).map((f) => [f.id, f.label, f.tone]), [['demote', '강등 예정', 'bad']]);
  assert.deepEqual(flagsOf(person('강등 보류', {}, { athena: { demote: { from: '퍼플 1단계', to: '퍼플 0단계', date: '2026-12-05', state: '강등 보류' } } })).map((f) => [f.label, f.tone, f.why]), [['강등 보류', 'warn', '퍼플 1단계 → 퍼플 0단계 · 2026-12-05']]);
  assert.deepEqual(ids(person('다음 달 강등 대상', {}, { athena: { stage: { next: '강등 대상 퍼플 2단계 : XX' } } })), ['demote']);
  assert.deepEqual(flagsOf(person('승급', {}, { athena: { promo: { from: '퍼플 0단계', to: '퍼플 1단계', date: '2026-12-01', state: '승격 예정' }, stage: { next: '단계유지' } } })).map((f) => [f.id, f.tone]), [['promo', 'good']]);
  assert.deepEqual(ids(person('연결 낮음', {}, { athena: { calls: { all: 20, ok: 8, fail: 12, short: 0 } } })), ['call-low']);
  assert.deepEqual(ids(person('통화가 적음', {}, { athena: { calls: { all: 5, ok: 1 } } })), []);
  assert.deepEqual(ids(person('연결 좋음', {}, { athena: { calls: { all: 20, ok: 15 } } })), []);
});

test('정렬·요약·추이: 나쁜 신호가 먼저 오고, 확인 안 한 챙길 것이 그다음이다', () => {
  const list = [person('가', { sales: 900000 }), person('나', { sales: 300000, salesDiff: -400000 }), person('다', { sales: 100000 }, { todo: [{ card: '포스팅 대기', acked: false }] }), person('라', { sales: 200000 }, { todo: [{ card: '포스팅 대기', acked: true }] })];
  assert.deepEqual(sortCounselors(list).map((c) => c.nick), ['나', '다', '가', '라']);
  assert.deepEqual(sortCounselors(list, 'sales').map((c) => c.nick), ['가', '나', '라', '다']);
  assert.deepEqual(sortCounselors(list, 'drop').map((c) => c.nick)[0], '나');
  const sum = summarize(list);
  assert.equal(sum.people, 4);
  assert.equal(sum.sales, 1500000);
  assert.equal(sum.prevSales, 1900000);
  assert.deepEqual(sum.count, { 'sales-drop': 1 });
  assert.deepEqual(trend([{ w: '2026-11-16', sales: 50 }, { w: '2026-11-23', sales: 100 }, { w: '2026-11-30', sales: null }], 'sales'), [{ w: '2026-11-16', value: 50, ratio: 0.5 }, { w: '2026-11-23', value: 100, ratio: 1 }]);
});

test('단계별 보기: 등급 글자를 그룹·단계로 읽어 거르고, 단계마다 인원·매출·챙길 신호를 센다', () => {
  const list = [person('가', { sales: 300000, salesDiff: -400000 }, { grade: '퍼플 3단계' }), person('나', { sales: 100000 }, { grade: '퍼플 3단계' }), person('다', { sales: 50000 }, { grade: '그린 0단계' }), person('라', { sales: 900000, salesDiff: 400000 }, { grade: '퍼플 10단계' }), person('마', {}, { grade: '' })];
  assert.deepEqual(stageOf(list[0]), { group: '퍼플', stage: 3 });
  assert.deepEqual(stageOf(list[4]), { group: '', stage: null });
  assert.deepEqual(filterStage(list, '퍼플').map((c) => c.nick), ['가', '나', '라']);
  assert.deepEqual(filterStage(list, '', 3).map((c) => c.nick), ['가', '나']);
  assert.deepEqual(filterStage(list, '그린', '0').map((c) => c.nick), ['다']);
  assert.equal(filterStage(list).length, 5);
  assert.deepEqual(stageSummary(list).map((r) => [r.stage, r.people, r.sales, r.prevSales, r.flagged]), [[0, 1, 50000, 50000, 0], [3, 2, 400000, 800000, 1], [10, 1, 900000, 500000, 0], [null, 1, 500000, 500000, 0]], '급상승만 있는 사람은 챙길 신호로 세지 않는다');
  assert.deepEqual(sortCounselors(list, 'stage').map((c) => c.nick), ['라', '가', '나', '다', '마']);
});

test('서버: 상담사 기록에 현황판의 챙길 것과 광고 확정 기록을 닉네임으로 붙이고, 형식이 아닌 값은 버린다', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-counselors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const board = join(root, '보관함', '현황판');
  mkdirSync(join(board, '상담사'), { recursive: true });
  mkdirSync(join(root, '보관함', '광고운영'), { recursive: true });
  assert.deepEqual(loadCounselors(root).counselors, [], '파일이 없으면 빈 목록');
  writeFileSync(join(board, '상담사', '상담사.json'), JSON.stringify({ version: 1, updatedAt: '2026-12-01T01:00:00.000Z', source: 'ERP', manager: '담당자', periods: { week: '2026-11-23 ~ 2026-11-29' }, notes: ['담당 상담사 2명'],
    counselors: [{ nick: '달빛', grade: '퍼플 3단계', cat: '타로', email: 'x@example.com', week: { sales: 100, salesDiff: '많이', consults: 3 }, month: { sales: 400 }, analysis: { riskCount: 2, accessPeak: '21~23시 (5회)' }, history: [{ w: '2026-11-23', sales: 100 }, { w: '엉뚱한 값', sales: 1 }] },
      { nick: '별빛', week: {}, month: {}, history: [] }, { grade: '이름 없음' }] }));
  writeFileSync(join(board, 'athena.json'), JSON.stringify({ version: 1, id: 'athena', title: '아테나', updatedAt: '2026-12-01T01:00:00.000Z', cards: [
    { id: 'posting', title: '포스팅 대기', when: '월·수·금', items: [{ key: 'P1', name: '[타로] 달빛', sub: '새 글', date: '2026-12-01', isNew: true }, { key: 'P2', name: '[타로] 달빛나무', sub: '다른 사람' }] },
    { id: 'partner', title: '파트너 계약 검토', items: [{ key: 'C1', name: '달빛 (홍길동)', sub: '검토중' }] }] }));
  writeFileSync(join(board, '확인.json'), JSON.stringify({ 'athena:partner:C1': '2026-12-01T02:00:00.000Z' }));
  writeFileSync(join(root, '보관함', '광고운영', '확정기록.json'), JSON.stringify([{ start: '2026-12-07', banner: '메인', group: '퍼플', channel: '전화', nickname: '달빛' }, { start: '2026-11-30', banner: '추천', nickname: '달빛' }, { start: '날짜 아님', nickname: '달빛' }, { start: '2026-12-07', banner: '메인', nickname: '별빛' }]));
  const out = loadCounselors(root);
  assert.equal(out.counselors.length, 2, '닉네임이 없는 줄은 버린다');
  const moon = out.counselors[0];
  assert.equal(moon.email, undefined, '기록에 없는 칸(메일 주소 등)은 내보내지 않는다');
  assert.deepEqual([moon.week.sales, moon.week.salesDiff, moon.week.consults, moon.week.hours], [100, null, 3, null]);
  assert.deepEqual(moon.history, [{ w: '2026-11-23', sales: 100, consults: null, hours: null, missed: null, unanswered: null }]);
  assert.deepEqual(moon.todo.map((x) => [x.card, x.acked, x.isNew]), [['포스팅 대기', false, true], ['파트너 계약 검토', true, false]], '닉네임이 같은 항목만(달빛나무는 다른 사람)');
  assert.deepEqual(moon.ads.map((x) => x.start), ['2026-12-07', '2026-11-30'], '최근 주부터, 날짜가 아닌 줄은 버린다');
  assert.equal(out.counselors[1].ads.length, 1);
  assert.equal(nickOfItem('[신점] 도율'), '도율');
  assert.equal(nickOfItem('달빛 (홍길동)'), '달빛');
  // 아테나에서 읽어 둔 값은 닉네임으로 붙이고, 숫자·짧은 글자만 남긴다
  assert.equal(moon.athena, null, '아테나 파일이 없으면 비운다');
  assert.equal(out.athena, null);
  writeFileSync(join(board, '상담사', '아테나.json'), JSON.stringify({ version: 1, updatedAt: '2026-12-01T05:00:00.000Z', manager: '담당자', months: ['2026-09', '2026-10', '2026-11', '2026-12', '엉뚱'], callsFrom: '2026-11-01', callsTo: '2026-12-01',
    people: { 달빛: { stage: { now: '퍼플 3단계', share: 58, down: { amount: 3000000, months: 2 }, up: { amount: 9300000, months: 3 }, sales: [1, '많이', 3, 4], next: '단계유지', since: '2025-01', phone: '010' },
      score: { call: { rank: 12, of: 1146, time: [1, 2, 3], sales: [4, 5, 6], review: [7, 8, 9], total: [12, 15, 18, 99] } }, calls: { all: 20, ok: 18, fail: 2, short: 1, secret: 5 },
      memo: { count: 4, last: [{ date: '2026-11-23', type: '전화통화', text: '통화함' }, { date: '2026-11-01' }, {}, { date: '넷째' }] }, demote: { from: '퍼플 3단계', to: '퍼플 2단계', date: '', state: '내달 1일 강등 예정', reason: '사유' }, extra: '버릴 값' } } }));
  const joined = loadCounselors(root), a = joined.counselors[0].athena;
  assert.deepEqual(joined.athena, { updatedAt: '2026-12-01T05:00:00.000Z', months: ['2026-09', '2026-10', '2026-11', '2026-12'], callsFrom: '2026-11-01', callsTo: '2026-12-01' });
  assert.deepEqual(a.stage, { now: '퍼플 3단계', share: 58, down: { amount: 3000000, months: 2 }, up: { amount: 9300000, months: 3 }, sales: [1, null, 3, 4], next: '단계유지', since: '2025-01' });
  assert.deepEqual(a.score.call.total, [12, 15, 18]);
  assert.equal(a.score.chat, null);
  assert.deepEqual(a.calls, { all: 20, ok: 18, fail: 2, short: 1 });
  assert.equal(a.memo.last.length, 3);
  assert.deepEqual(a.demote, { from: '퍼플 3단계', to: '퍼플 2단계', date: '', state: '내달 1일 강등 예정', reason: '사유' });
  assert.equal(a.promo, null);
  assert.equal(a.extra, undefined);
  assert.equal(joined.counselors[1].athena, null, '아테나 값이 없는 상담사');
});

test('금일 면접 도구: 시트 글자를 줄·칸, 날짜, 시각으로 읽는다', async () => {
  const { createRequire } = await import('node:module');
  const { parseCsv, dayOf, minutesOf } = createRequire(import.meta.url)('../shared/보관함/현황판/도구/interview-watch.cjs');
  assert.deepEqual(parseCsv('a,"b,1","줄\n바꿈"\r\n,"따""옴",끝'), [['a', 'b,1', '줄\n바꿈'], ['', '따"옴', '끝']]);
  assert.equal(dayOf('2026. 12. 1', 2026), '2026-12-01');
  assert.equal(dayOf('2026-1-9', 2026), '2026-01-09');
  assert.equal(dayOf('2026/01/26', 2026), '2026-01-26');
  assert.equal(dayOf('12/1', 2026), '2026-12-01');
  assert.equal(dayOf('1월 9일', 2026), '2026-01-09');
  assert.equal(dayOf('미정', 2026), '');
  assert.equal(dayOf('2026. 13. 1', 2026), '');
  assert.deepEqual(['11시', '오후 2시 30분', '14:30', '10시 반', '시간 미정'].map(minutesOf), [660, 870, 870, 630, 1440]);
});
