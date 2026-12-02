// 리스트배너 선정 규칙: 담당자별 1차 배정 → 2차 잔여 배정 → 사주 채팅의 전화 보충, 정렬·중복·결원·확인 대상
import test from 'node:test';
import assert from 'node:assert/strict';
import { NURTURE, PHASE_FILL, PHASE_MANAGER, PHASE_SUPPLEMENT, ZERO, selectListBanner } from '../lib/hongcafe-list-select.mjs';

const week = { start: '2026-12-07', end: '2026-12-13' };
const segment = (id, extra = {}) => {
  const [color, channel, field] = id.split('-');
  return { id, color, channel, field, quota: 2, stages: [1, 2, 3, 4, 5, 6], allowZero: false, ...extra };
};
let serial = 0;
// 후보 한 명. 기본은 퍼플 전화 타로 3단계
const person = (nick, manager, extra = {}) => ({ code: `CH-${String(++serial).padStart(3, '0')}`, nick, manager, color: '퍼플', stage: 3, channels: ['전화'], fields: ['타로'], ...extra });
const nicks = (result, id) => result.segments.find((s) => s.id === id).slots.map((slot) => slot.nick);
const slot = (result, nick) => result.segments.flatMap((s) => s.slots).find((s) => s.nick === nick);

test('선정 순서: 육성 → 파트너 6~1단계 → 0단계, 0단계는 허용 구간에만 넣는다', () => {
  const candidates = [
    person('영단계', '', { stage: 0 }), person('일단계', '', { stage: 1 }), person('육단계', '', { stage: 6 }),
    person('육성', '', { stage: 1, nurtureEnd: '2026-12-07' }), person('지난육성', '', { stage: 2, nurtureEnd: '2026-12-06' }),
  ];
  const closed = selectListBanner({ week, candidates, segments: [segment('퍼플-전화-타로', { quota: 5 })] });
  // 관리종료 예정일이 주차 시작일과 같으면 육성, 그 전이면 단계로 본다. 0단계는 허용하지 않은 구간에 넣지 않는다
  assert.deepEqual(nicks(closed, '퍼플-전화-타로'), ['육성', '육단계', '지난육성', '일단계']);
  assert.deepEqual([slot(closed, '육성').type, slot(closed, '육단계').type, slot(closed, '지난육성').type], [NURTURE, '파트너 6단계', '파트너 2단계']);
  assert.equal(closed.segments[0].vacancies, 1);
  assert.match(closed.segments[0].vacancyReason, /적격 후보 4명\(다른 구간 배정 0명\)으로 정원 5명을 채우지 못했습니다/);
  const allowed = selectListBanner({ week, candidates, segments: [segment('퍼플-전화-타로', { quota: 5, allowZero: true })] });
  assert.deepEqual(nicks(allowed, '퍼플-전화-타로').at(-1), '영단계'); assert.equal(slot(allowed, '영단계').type, ZERO);
  // 육성은 유형이 우선이라 0단계여도 육성으로 들어간다
  const zeroNurture = selectListBanner({ week, candidates: [person('새싹', '', { stage: 0, nurtureEnd: '2027-01-01' })], segments: [segment('퍼플-전화-타로')] });
  assert.equal(slot(zeroNurture, '새싹').type, NURTURE);
});

test('같은 순위: 노출 횟수가 적은 상담사 → 마지막 노출이 오래된 상담사 → 상담사 코드 순, 다시 돌려도 같은 결과', () => {
  const [a, b, c, d] = [person('가', ''), person('나', ''), person('다', ''), person('라', '')];
  const history = [{ code: a.code, week: '2026-11-23' }, { code: a.code, week: '2026-11-30' }, { code: b.code, week: '2026-11-30' }, { code: c.code, week: '2026-11-16' }];
  const input = { week, candidates: [a, b, c, d], history, segments: [segment('퍼플-전화-타로', { quota: 4 })] };
  const result = selectListBanner(input);
  // 라(0회) → 다(1회, 11-16) → 나(1회, 11-30) → 가(2회)
  assert.deepEqual(nicks(result, '퍼플-전화-타로'), ['라', '다', '나', '가']);
  assert.deepEqual([slot(result, '다').exposures, slot(result, '다').lastExposure], [1, '2026-11-16']);
  assert.deepEqual(selectListBanner({ ...input, candidates: [d, c, b, a] }), result);
  // 횟수와 마지막 노출이 모두 같으면 코드 순
  const same = selectListBanner({ week, candidates: [d, a], segments: [segment('퍼플-전화-타로')] });
  assert.deepEqual(nicks(same, '퍼플-전화-타로'), ['가', '라']);
});

test('1차 담당자별 배정: 담당자마다 순위가 가장 높은 한 명을 먼저 넣고, 남는 자리는 전체 후보에서 채운다', () => {
  const candidates = [
    person('김-6', '김담당', { stage: 6 }), person('김-5', '김담당', { stage: 5 }), person('김-4', '김담당', { stage: 4 }),
    person('이-1', '이담당', { stage: 1 }), person('박-2', '박담당', { stage: 2 }),
  ];
  const result = selectListBanner({ week, candidates, segments: [segment('퍼플-전화-타로', { quota: 4 })] });
  // 단계만 보면 김-6·김-5·김-4·박-2지만, 담당자 세 명이 먼저 한 명씩 들어가고 남은 한 자리를 김-5가 채운다
  assert.deepEqual(nicks(result, '퍼플-전화-타로'), ['김-6', '김-5', '박-2', '이-1']);
  assert.deepEqual([slot(result, '김-6').phase, slot(result, '이-1').phase, slot(result, '김-5').phase], [PHASE_MANAGER, PHASE_MANAGER, PHASE_FILL]);
  assert.deepEqual(result.managers.map((m) => [m.manager, m.segment]), [['김담당', '퍼플-전화-타로'], ['박담당', '퍼플-전화-타로'], ['이담당', '퍼플-전화-타로']]);
});

test('1차 담당자별 배정: 정원 안에서 되도록 많은 담당자가 들어가게 옮겨 넣고, 못 들어간 담당자는 사유를 남긴다', () => {
  // 김담당 상담사는 타로·사주 모두 되고, 이담당 상담사는 타로만 된다. 타로 정원이 1이면 김담당을 사주로 보내야 둘 다 들어간다
  const candidates = [
    person('김-둘다', '김담당', { stage: 6, fields: ['타로', '사주'] }), person('이-타로', '이담당', { stage: 1 }),
    person('박-타로', '박담당', { stage: 1 }), person('최-쉬는중', '최담당', { excluded: '장기 휴무' }), person('정-신점', '정담당', { fields: ['신점'] }),
  ];
  const segments = [segment('퍼플-전화-타로', { quota: 1 }), segment('퍼플-전화-사주', { quota: 1 })];
  const result = selectListBanner({ week, candidates, segments });
  assert.deepEqual([nicks(result, '퍼플-전화-타로'), nicks(result, '퍼플-전화-사주')], [['이-타로'], ['김-둘다']]);
  const reasons = Object.fromEntries(result.managers.map((m) => [m.manager, m.reason]));
  assert.equal(reasons.김담당, ''); assert.equal(reasons.이담당, '');
  assert.match(reasons.박담당, /적격 상담사 1명이 들어갈 수 있는 구간의 정원이 다른 담당자 배정으로 찼습니다/);
  assert.match(reasons.최담당, /소속 상담사 1명이 모두 제외 사유가 있거나/);
  assert.match(reasons.정담당, /구간의 채널·분야·단계 조건에 맞는 상담사가 없습니다/);
});

test('구간 간 중복: 한 상담사는 한 구간에만 넣고, 적격 후보가 적은 구간에 남긴 뒤 다른 구간은 다음 후보로 채운다', () => {
  const candidates = [
    person('둘다', '', { stage: 6, fields: ['타로', '신점'] }), person('타로-5', '', { stage: 5 }), person('타로-4', '', { stage: 4 }),
  ];
  const result = selectListBanner({ week, candidates, segments: [segment('퍼플-전화-타로', { quota: 2 }), segment('퍼플-전화-신점', { quota: 2 })] });
  assert.deepEqual([nicks(result, '퍼플-전화-신점'), nicks(result, '퍼플-전화-타로')], [['둘다'], ['타로-5', '타로-4']]);
  assert.match(result.segments.find((s) => s.id === '퍼플-전화-신점').vacancyReason, /적격 후보 1명\(다른 구간 배정 0명\)으로 정원 2명을 채우지 못했습니다/);
});

test('사주 채팅: 채팅 상담사를 먼저 넣고 빈자리만 사주 전화 상담사로 보충한다', () => {
  const green = (nick, extra) => person(nick, '', { color: '그린', fields: ['사주'], ...extra });
  const candidates = [
    green('채팅-1', { channels: ['채팅'], stage: 1 }), green('채팅-2', { channels: ['채팅'], stage: 2 }), green('채팅-3', { channels: ['채팅'], stage: 3 }),
    green('전화-6', { stage: 6 }), green('전화-5', { stage: 5 }), green('전화-4', { stage: 4 }), green('전화-3', { stage: 3 }),
  ];
  const segments = [segment('그린-전화-사주', { quota: 2 }), segment('그린-채팅-사주', { quota: 5, supplementChannel: '전화' })];
  const result = selectListBanner({ week, candidates, segments });
  // 정원 5명에 적격 채팅 3명 → 전화는 2명까지만. 전화 구간이 먼저 자기 후보를 쓰고 남은 전화 상담사로 보충한다
  assert.deepEqual(nicks(result, '그린-전화-사주'), ['전화-6', '전화-5']);
  assert.deepEqual(nicks(result, '그린-채팅-사주'), ['채팅-3', '채팅-2', '채팅-1', '전화-4', '전화-3']);
  assert.equal(slot(result, '전화-4').phase, PHASE_SUPPLEMENT); assert.match(slot(result, '전화-4').note, /채팅 적격 후보가 모자라 사주 전화 상담사로 보충/);

  // 보충할 전화 상담사가 다른 구간에 다 들어갔으면 비워 두고, 운영팀이 허용했을 때만 겹쳐 넣는다
  const few = candidates.filter((c) => !['전화-4', '전화-3'].includes(c.nick));
  const strict = selectListBanner({ week, candidates: few, segments });
  assert.equal(strict.segments.find((s) => s.id === '그린-채팅-사주').vacancies, 2);
  assert.match(strict.segments.find((s) => s.id === '그린-채팅-사주').vacancyReason, /전화 보충 후보도 모자람/);
  const allowed = selectListBanner({ week, candidates: few, segments, overlap: { supplement: true } });
  assert.deepEqual(nicks(allowed, '그린-채팅-사주'), ['채팅-3', '채팅-2', '채팅-1', '전화-6', '전화-5']);
  assert.match(slot(allowed, '전화-6').note || allowed.segments[1].slots.at(-2).note, /대체 후보가 없어 사주 전화 구간과 중복 배정\(운영팀 허용\)/);
  assert.deepEqual(nicks(allowed, '그린-전화-사주'), ['전화-6', '전화-5']);

  // 직전 주차에 나간 채팅 상담사도 전화 보충보다 먼저 다시 넣는다(사주 채팅은 연속 노출을 허용). 전화는 그래도 남은 자리에만
  const rested = candidates.map((c) => (['채팅-3', '채팅-2'].includes(c.nick) ? { ...c, rested: '직전 주차 노출' } : c));
  const again = selectListBanner({ week, candidates: rested, segments: [segment('그린-전화-사주', { quota: 2 }), segment('그린-채팅-사주', { quota: 4, supplementChannel: '전화' })] });
  assert.deepEqual(nicks(again, '그린-채팅-사주'), ['채팅-1', '채팅-3', '채팅-2', '전화-4']);
  assert.deepEqual([slot(again, '채팅-3').note, slot(again, '채팅-3').phase, slot(again, '전화-4').phase], ['다른 후보가 모자라 직전 주차에 이어 배정', PHASE_FILL, PHASE_SUPPLEMENT]);
});

test('확인 대상: 설정이 빈 구간, 코드 없음·코드 중복·같은 활동명, 담당자 없음, 읽을 수 없는 관리종료 예정일', () => {
  const twin = person('사랑', '김담당');
  const candidates = [
    twin, person('사랑', '이담당'), { ...person('코드없음', '김담당'), code: '' }, { ...person('겹침', '박담당'), code: twin.code },
    person('담당없음', '', { stage: 6 }), person('예정일없음', '최담당', { nurtureEnd: '' }), person('예정일이상', '최담당', { nurtureEnd: '12월 말' }),
  ];
  const result = selectListBanner({ week, candidates, segments: [segment('퍼플-전화-타로', { quota: 10 }), segment('퍼플-채팅-타로', { quota: null }), segment('그린-전화-타로', { stages: [] })] });
  const review = result.review.join('\n');
  assert.match(review, /구간 "퍼플-채팅-타로"의 정원·단계 조건이 비어 있어 선정하지 않았습니다/); assert.match(review, /구간 "그린-전화-타로"의 정원·단계 조건이 비어 있어/);
  assert.match(review, /상담사 코드를 확인하지 못해 후보에서 뺐습니다: 코드없음/); assert.match(review, /상담사 코드가 후보 명단에 두 번 있어 후보에서 뺐습니다: 사랑\(.*김담당\)/);
  // 활동명이 겹치거나 담당자가 없는 상담사는 선정됐을 때만 건별로 알리고, 담당자 없는 후보는 수로 알린다
  assert.match(review, /선정된 상담사와 활동명이 같은 상담사가 명단에 또 있습니다.*사랑\(.*이담당\)/); assert.match(review, /선정된 상담사의 담당자를 확인하지 못했습니다: 담당없음/);
  assert.match(review, /담당자를 확인하지 못한 후보가 1명 있습니다/);
  assert.match(review, /육성 관리종료 예정일이 비었거나 읽을 수 없어 육성으로 보지 않았습니다: 예정일없음.*예정일 ""/); assert.match(review, /예정일이상.*예정일 "12월 말"/);
  // 코드가 겹친 두 명과 코드 없는 한 명은 빠지고, 나머지는 단계로 들어간다. 설정이 빈 구간은 결과에 없다
  assert.deepEqual(result.segments.map((s) => s.id), ['퍼플-전화-타로']);
  assert.deepEqual(nicks(result, '퍼플-전화-타로').sort(), ['담당없음', '사랑', '예정일없음', '예정일이상'].sort());
  assert.throws(() => selectListBanner({ week: {}, candidates: [], segments: [] }), /대상 주차의 시작일/);
});

test('활동명 중복 확인은 아이템이 등록된 상담사끼리만 본다', () => {
  const base = { color: '퍼플', stage: 6, channels: ['전화'], fields: ['사주'], manager: '김담당' };
  const segments = [{ id: '퍼플-전화-사주', color: '퍼플', channel: '전화', field: '사주', quota: 1, stages: [6] }];
  const run = (other) => selectListBanner({ week: { start: '2026-12-14', end: '2026-12-20' }, segments, candidates: [{ ...base, code: 'CE-1', nick: '채원' }, other] }).review.join('\n');
  assert.doesNotMatch(run({ code: 'CE-2', nick: '채원', color: '그린', stage: 1, channels: [], fields: [], manager: '', excluded: '상담 분야가 타로·사주·신점이 아님(빈 칸)', listed: false }), /활동명이 같은/);
  assert.match(run({ code: 'CE-2', nick: '채원', color: '그린', stage: 1, channels: [], fields: ['타로'], manager: '', excluded: '조회 기간에 전화 상담 실적이 없음', listed: true }), /활동명이 같은.*채원\(CE-1, 담당자 김담당\) ↔ CE-2\(그린, 담당자 없음, 후보 제외: 조회 기간에 전화 상담 실적이 없음\)/);
});

test('순환: 덜 나간 상담사가 먼저, 같은 횟수면 육성·윗단계가 먼저. 육성은 마지막 노출이 4주 전이면 횟수와 상관없이 먼저', () => {
  const base = { color: '퍼플', channels: ['전화'], fields: ['타로'], manager: '' };
  const segments = [{ id: '퍼플-전화-타로', color: '퍼플', channel: '전화', field: '타로', quota: 2, stages: [1, 2, 3, 4, 5, 6] }];
  const candidates = [{ ...base, code: 'CE-6', nick: '육단계', stage: 6 }, { ...base, code: 'CE-1', nick: '일단계', stage: 1 }, { ...base, code: 'CE-2', nick: '이단계', stage: 2 }, { ...base, code: 'CE-N', nick: '육성이', stage: 1, nurtureEnd: '2027-03-31' }];
  const pick = (start, history) => selectListBanner({ week: { start, end: start }, segments, candidates, history }).segments[0].slots.map((slot) => slot.nick);
  assert.deepEqual(pick('2026-12-14', []), ['육성이', '육단계']);
  // 한 번 나간 육성·6단계보다 아직 안 나간 2·1단계가 먼저
  const once = [{ code: 'CE-N', week: '2026-11-30' }, { code: 'CE-6', week: '2026-11-30' }];
  assert.deepEqual(pick('2026-12-14', once), ['이단계', '일단계']);
  // 육성은 마지막 노출(11.30)에서 4주가 지난 12.28 주차에 다시 먼저 들어간다. 3주째(12.21)에는 아직 아니다
  assert.deepEqual(pick('2026-12-21', once), ['이단계', '일단계']);
  assert.deepEqual(pick('2026-12-28', once), ['육성이', '이단계']);
});

test('직전 주차에 나간 상담사는 쉬게 하되, 다른 후보가 모자라 자리가 빌 때만 맨 마지막으로 넣는다', () => {
  const base = { color: '퍼플', channels: ['채팅'], fields: ['사주'], stage: 3 };
  const segments = [{ id: '퍼플-채팅-사주', color: '퍼플', channel: '채팅', field: '사주', quota: 2, stages: [3, 6] }];
  const week = { start: '2026-12-14', end: '2026-12-20' };
  const rested = '직전 주차(12.7~12.13) 노출';
  const out = selectListBanner({ week, segments, candidates: [{ ...base, code: 'CE-1', nick: '쉬는육단계', stage: 6, manager: '김담당', rested }, { ...base, code: 'CE-2', nick: '새얼굴', manager: '이담당' }] });
  assert.deepEqual(out.segments[0].slots.map((slot) => [slot.nick, slot.phase, slot.note]), [['새얼굴', PHASE_MANAGER, ''], ['쉬는육단계', PHASE_FILL, '다른 후보가 모자라 직전 주차에 이어 배정']]);
  assert.match(out.managers.find((m) => m.manager === '김담당').reason, /모두 직전 주차에 노출돼 이번 주차는 쉽니다/);
  // 후보가 충분하면 쉬는 상담사는 들어가지 않는다
  const enough = selectListBanner({ week, segments, candidates: [{ ...base, code: 'CE-1', nick: '쉬는육단계', stage: 6, manager: '', rested }, { ...base, code: 'CE-2', nick: '새얼굴', manager: '' }, { ...base, code: 'CE-3', nick: '또새얼굴', manager: '' }] });
  assert.deepEqual(enough.segments[0].slots.map((slot) => slot.nick), ['새얼굴', '또새얼굴']);
});

test('육성 상담사가 정원에 밀려 4주 넘게 못 나가면 확인 대상으로 알린다(연속 노출은 하지 않는다)', () => {
  const nurture = (nick) => person(nick, '', { nurtureEnd: '2027-02-28' });
  const [a, b, c] = [nurture('육성가'), nurture('육성나'), nurture('육성다')];
  const result = selectListBanner({ week, candidates: [a, b, c], segments: [segment('퍼플-전화-타로')] });
  assert.deepEqual(nicks(result, '퍼플-전화-타로'), ['육성가', '육성나']);
  assert.equal(result.review.at(-1), `육성 상담사가 4주 넘게 노출되지 못했습니다(구간 정원이 먼저 참). 다음 주차에 먼저 넣습니다: 육성다(${c.code}, 담당자 없음)`);
  // 직전 주차에 나간 육성은 다른 후보가 있으면 쉰다(알리지 않는다)
  const next = selectListBanner({ week, candidates: [{ ...a, rested: '직전 주차 노출' }, person('일반', ''), person('일반2', '')], history: [{ code: a.code, week: '2026-11-30' }], segments: [segment('퍼플-전화-타로')] });
  assert.deepEqual(nicks(next, '퍼플-전화-타로'), ['일반', '일반2']); assert.doesNotMatch(next.review.join(' '), /육성 상담사가 4주/);
});
