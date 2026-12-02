// 리스트배너 선정 자료: 구간 설정, 관리자 목록 → 후보, 육성 관리문서 → 관리종료 예정일
import test from 'node:test';
import assert from 'node:assert/strict';
import { adminCandidates, applyNurture, listSegments, nurtureEnds } from '../lib/hongcafe-list-data.mjs';
import { NURTURE, selectListBanner } from '../lib/hongcafe-list-select.mjs';

// 관리자 목록의 한 줄. 기본은 퍼플 1단계 타로, 전화상담 제공, 기간에 전화 실적 있음
const row = (nick, extra = {}) => ({ ce: `CE-${nick}`, nick, field: '타로', level: '퍼플 1단계', manager: '김담당', services: ['전화상담'], calls: 3, calls060: 0, chats: 0, ...extra });

test('구간 설정: 그린·퍼플 × 전화·채팅 × 타로·사주·신점 12구간, 모든 단계와 0단계가 후보이고 사주 채팅만 전화로 보충한다', () => {
  const segments = listSegments();
  assert.equal(segments.length, 12);
  assert.deepEqual(segments[0], { id: '그린-전화-타로', color: '그린', channel: '전화', field: '타로', quota: 5, stages: [1, 2, 3, 4, 5, 6], allowZero: true, displayField: '신점' });
  assert.deepEqual(segments.filter((s) => s.supplementChannel).map((s) => [s.id, s.supplementChannel]), [['그린-채팅-사주', '전화'], ['퍼플-채팅-사주', '전화']]);
  assert.deepEqual([...new Set(segments.map((s) => `${s.field}>${s.displayField}`))], ['타로>신점', '사주>타로', '신점>사주']);
  assert.equal(listSegments({ quotas: { '퍼플-채팅-신점': 3 } }).find((s) => s.id === '퍼플-채팅-신점').quota, 3);
});

test('관리자 목록 → 후보: 제공하고 기간에 실적이 있는 상담 방식만 채널로 보고, 후보가 될 수 없으면 제외 사유를 붙인다', () => {
  const rows = [
    row('둘다', { level: '그린 3단계', services: ['전화상담', '채팅상담', '서비스상품'], calls: 0, calls060: 2, chats: 5 }),
    row('채팅쉼', { field: '사주', level: '퍼플 0단계', services: ['전화상담', '채팅상담'], chats: 0 }),
    row('실적없음', { field: '신점', services: ['전화상담', '채팅상담'], calls: 0 }),
    row('타사', { level: '' }), row('작명', { field: '신생아작명' }), row('대면만', { services: ['대면'] }),
    row('둘다', { level: '그린 3단계' }), { ...row('코드없음'), ce: '' },
  ];
  const { candidates, problems } = adminCandidates(rows);
  assert.deepEqual(candidates[0], { code: 'CE-둘다', nick: '둘다', manager: '김담당', color: '그린', stage: 3, channels: ['전화', '채팅'], fields: ['타로'], excluded: '', listed: true });
  assert.deepEqual([candidates[1].channels, candidates[1].stage, candidates[1].excluded], [['전화'], 0, '']);
  assert.deepEqual(candidates.slice(2).map((c) => c.excluded), ['조회 기간에 전화·채팅 상담 실적이 없음', '그린·퍼플 단계가 없음(빈 칸)', '상담 분야가 타로·사주·신점이 아님(신생아작명)', '전화·채팅 상담을 제공하지 않음']);
  // 같은 코드가 두 번 읽히면 한 번만 넣고, 코드가 없는 줄은 문제로 알린다
  assert.equal(candidates.length, 6); assert.deepEqual(problems, ['상담사 코드를 읽지 못했습니다: 코드없음']);
  // 실적을 보지 않게 하면 제공 여부만 본다
  assert.deepEqual(adminCandidates(rows, { requireActivity: false }).candidates.slice(1, 3).map((c) => [c.channels, c.excluded]), [[['전화', '채팅'], ''], [['전화', '채팅'], '']]);
});

test('육성 관리문서 → 관리종료 예정일: 최신 회차를 쓰고, 중도 종료·명단에 없는 상담사·같은 활동명은 확인 대상으로 돌린다', () => {
  const sheet = (rows) => [['1. 육성 상담사 선정 및 목표'], ['노란색 = 작성 필요'], [], ['상담사명', '회차', '상태', '선정일\n(연장 시작일)', '관리 종료 예정일', '선정 시 단계'], ['(예시) 홍길동', '1차', '종료', '2026-07-01', '2026-09-30', ''], ...rows];
  const ends = nurtureEnds({
    '1파트': sheet([['연장', '1차', '종료', '2026-07-01', '2026-09-30', ''], ['연장', '2차', '진행 중', '2026-10-01', '2026-12-31', ''], ['중도', '1차', '중도 종료', '2026-10-01', '2026-12-31', '']]),
    '2파트': sheet([['지난', '1차', '종료', '2026-04-01', '2026-06-30', ''], ['없는사람', '1차', '진행 중', '2026-10-01', '2026-12-31', ''], ['사 랑', '1차', '진행 중', '2026-10-01', '2026-12-31', ''], ['빈칸', '1차', '진행 중', '2026-10-01', '', '']]),
  });
  assert.deepEqual(ends.get('연장'), { nick: '연장', part: '1파트', round: '2차', status: '진행 중', end: '2026-12-31' });
  const roster = ['연장', '중도', '지난', '사랑', '사랑', '빈칸', '일반'].map((nick, i) => ({ ...row(nick), ce: `CE-${i}` }));
  const { candidates, review } = applyNurture(adminCandidates(roster).candidates, ends);
  assert.deepEqual(candidates.map((c) => [c.nick, c.nurtureEnd]), [['연장', '2026-12-31'], ['중도', undefined], ['지난', '2026-06-30'], ['사랑', undefined], ['사랑', undefined], ['빈칸', ''], ['일반', undefined]]);
  // 중도 종료는 알리지 않는다. 진행 중인데 명단에 없는 상담사만 알린다(육성이 끝난 뒤 블라인드된 상담사는 알리지 않는다)
  assert.doesNotMatch(review.join('\n'), /중도/);
  assert.match(review.join('\n'), /명단에서 찾지 못했습니다\(블라인드됐는지 확인\): 2파트 육성 관리문서 없는사람/); assert.match(review.join('\n'), /같은 상담사가 명단에 2명이라 육성으로 넣지 않았습니다: 2파트 육성 관리문서 사 랑/);
  // 선정 규칙과 이으면: 예정일이 주차 시작일 이후인 상담사만 육성이고, 예정일이 빈 상담사는 확인 대상이 된다
  const result = selectListBanner({ week: { start: '2026-12-07', end: '2026-12-13' }, segments: listSegments(), candidates });
  const slots = result.segments.find((s) => s.id === '퍼플-전화-타로').slots;
  assert.deepEqual(slots.filter((slot) => slot.type === NURTURE).map((slot) => slot.nick), ['연장']);
  assert.match(result.review.join('\n'), /육성 관리종료 예정일이 비었거나 읽을 수 없어 육성으로 보지 않았습니다: 빈칸/);
});
