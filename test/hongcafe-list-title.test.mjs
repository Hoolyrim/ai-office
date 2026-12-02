// 리스트배너 타이틀 관리: 6개월 갱신 판단, 금지 표현·길이·중복 검사
import test from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, checkTitles, planTitles, titleKey } from '../lib/hongcafe-list-title.mjs';

test('6개월 갱신: 갱신일 전에는 현재 타이틀을 그대로 쓰고, 갱신일부터는 이전 문구를 피해 새로 쓴다', () => {
  assert.deepEqual([addMonths('2026-06-07', 6), addMonths('2026-08-31', 6), addMonths('2026-12-15', 6)], ['2026-12-07', '2027-02-28', '2027-06-15']);
  const selected = ['유지', '갱신', '당일', '신규', '날짜이상'].map((nick) => ({ code: `CE-${nick}`, nick }));
  const records = [
    { code: 'CE-유지', title: '마음을 읽어 주는  타로 상담', createdAt: '2026-08-01', previous: '예전 문구' },
    { code: 'CE-갱신', title: '오래된 문구', createdAt: '2026-05-01' }, { code: 'CE-당일', title: '오늘이 갱신일', createdAt: '2026-06-07' },
    { code: 'CE-날짜이상', title: '날짜 없는 문구', createdAt: '6월' },
  ];
  const plan = Object.fromEntries(planTitles({ selected, records, today: '2026-12-07' }).map((p) => [p.nick, p]));
  assert.deepEqual([plan.유지.action, plan.유지.title, plan.유지.renewAt], ['reuse', '마음을 읽어 주는 타로 상담', '2027-02-01']);
  assert.deepEqual([plan.갱신.action, plan.갱신.previous, plan.갱신.renewAt], ['write', '오래된 문구', '2026-11-01']);
  // 갱신일 당일부터 새로 쓴다
  assert.deepEqual([plan.당일.action, plan.당일.previous], ['write', '오늘이 갱신일']);
  assert.deepEqual([plan.신규.action, plan.신규.previous, plan.신규.reason], ['write', '', '타이틀 기록이 없어 새로 씁니다.']);
  assert.deepEqual([plan.날짜이상.action, plan.날짜이상.previous], ['write', '날짜 없는 문구']);
});

test('타이틀 검사: 보장 표현·접속 시간·휴무일·길이, 띄어쓰기와 문장부호만 다른 중복을 잡는다', () => {
  assert.equal(titleKey('속마음, 연애심리 전문!  타로 마스터'), titleKey('속마음 연애심리전문 타로마스터.'));
  const drafts = [
    { code: 'A', nick: '가', title: '복잡한 연애 고민과 속마음을 차분히 풀어가는 타로 상담' },
    { code: 'B', nick: '나', title: '100% 적중을 보장하는 신점 상담' }, { code: 'C', nick: '다', title: '오후 9시부터 만나는 따뜻한 사주 상담' },
    { code: 'D', nick: '라', title: '매주 월요일 휴무, 깊이 있는 사주 풀이' }, { code: 'E', nick: '마', title: '타로' },
    { code: 'F', nick: '바', title: '마음의 흐름을 읽어 주는 타로 상담' }, { code: 'G', nick: '사', title: '마음의 흐름을, 읽어주는 타로상담!' },
    { code: 'H', nick: '아', title: '연애와 재회의 갈림길에서 길을 찾아 주는 타로', previous: '연애와 재회의 갈림길에서, 길을 찾아주는 타로' },
    { code: 'I', nick: '자', title: '인생의 전환점에서 사주로 길을 찾아 드립니다' }, { code: 'J', nick: '차', title: '' },
  ];
  const inUse = [{ code: 'Z', nick: '남', title: '인생의 전환점에서, 사주로 길을 찾아드립니다.' }, { code: 'A', nick: '가', title: '복잡한 연애 고민과 속마음을 차분히 풀어가는 타로 상담' }];
  const result = Object.fromEntries(checkTitles({ drafts, inUse }).map((r) => [r.nick, r.problems.join(' | ')]));
  // 자기 자신이 쓰던 문구와 같은 것은 다른 상담사와의 중복이 아니다
  assert.equal(result.가, '');
  assert.match(result.나, /적중·결과를 보장하는 표현은 쓰지 않습니다: "100%"/); assert.match(result.다, /접속 시간은 쓰지 않습니다: "오후"/); assert.match(result.라, /휴무일은 쓰지 않습니다: "휴무"/);
  assert.match(result.마, /길이가 2자입니다\(8~40자\)/);
  assert.match(result.바, /이번에 쓴 다른 상담사의 타이틀과 같습니다: 사/); assert.match(result.사, /이번에 쓴 다른 상담사의 타이틀과 같습니다: 바/);
  assert.match(result.아, /이전 타이틀과 같습니다/); assert.match(result.자, /다른 상담사가 쓰고 있는 타이틀과 같습니다: 남/); assert.equal(result.차, '타이틀이 비어 있습니다.');
});

test('타이틀 검사: 같은 문구가 아니어도 다른 상담사와 핵심 표현이 겹치면 다시 쓰게 한다(분야 낱말·띄어쓰기는 빼고 본다)', async () => {
  const { sharedPhrase } = await import('../lib/hongcafe-list-title.mjs');
  assert.equal(sharedPhrase('흔들리는 마음에 방향을 비춰주는 타로 상담', '흔들리는 선택 앞에 방향을 비춰주는 든든한 신점'), '에방향을비춰주는');
  assert.ok(sharedPhrase('뜬구름 대신 구체적 해결책을 전하는 신점 상담', '군더더기 없이 속마음을 전하는 신점 상담').length < 6);   // 흔한 끝맺음은 겹침이 아니다
  const checked = checkTitles({
    drafts: [{ code: 'A', nick: '윈터', title: '재회운과 연락운을 차분히 살피는 채팅 타로' }, { code: 'B', nick: '켈리장', title: '재회운과 연락운, 시기와 숫자까지 보는 타로' }, { code: 'C', nick: '태을', title: '선택 앞에 방향을 비춰주는 든든한 신점' }],
    inUse: [{ code: 'D', nick: '자민', title: '흔들리는 마음에 방향을 비춰주는 타로 상담' }, { code: 'A', nick: '윈터', title: '재회운과 연락운을 차분히 살피는 채팅 타로' }],
  });
  assert.match(checked[0].problems.join(' '), /표현이 겹칩니다\(켈리장 "재회운과연락운"\)/); assert.match(checked[1].problems.join(' '), /윈터 "재회운과연락운"/);
  assert.match(checked[2].problems.join(' '), /자민 "에방향을비춰주는"/);
});
