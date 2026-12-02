// 홍카페 「리스트배너」 주차별 상담사 선정(AI 없이 정해진 규칙으로 계산).
// 기준: 리스트배너 선정 자동화 개발 계획서(2026-11-30)의 "상담사 선정 규칙".
//   1차 담당자별 배정 → 2차 잔여 자리 배정 → 사주 채팅의 전화 보충 순서로 채우고, 건마다 근거와 사유를 남긴다.
//   사주 채팅은 채팅 상담사가 적어 연속 노출을 피할 수 없으므로, 직전 주차에 나간 채팅 상담사까지 다 넣고도 자리가 빌 때만 전화 상담사로 보충한다.
// 여기서는 계산만 한다. 후보·노출 이력·정원을 어디서 읽는지(관리자 화면·시트)와 타이틀 작성·등록은 다른 곳이 맡는다.
//
// 입력
//   week: { start: 'YYYY-MM-DD', end } 대상 노출 주차
//   segments: [{ id, color: '퍼플'|'그린', channel: '전화'|'채팅', field: '타로'|'사주'|'신점',
//               quota: 정원, stages: [대상 단계 1~6], allowZero: 0단계 허용, supplementChannel?: 빈자리를 보충할 채널(사주 채팅 → '전화') }]
//   candidates: [{ code: 상담사 코드, nick: 활동명, manager: 담당자, color, stage: 0~6, channels: [], fields: [],
//                 excluded?: 제외 사유(장기 휴무·상담 중단 등), nurtureEnd?: 육성 관리종료 예정일(육성이 아니면 없음),
//                 rested?: 직전 주차에 노출돼 이번 주차는 쉬는 상담사(다른 후보가 모자라 자리가 빌 때만 맨 마지막으로 넣는다) }]
//   history: [{ code, week: 노출 주차 시작일 }] 실제로 등록된 노출만
//   overlap: { supplement: 사주 채팅의 전화·채팅 중복 허용(대체 후보가 없을 때) }
// 반환
//   { segments: [{ id, quota, slots: [{ code, nick, manager, type, phase, exposures, lastExposure, note }], vacancies, vacancyReason }],
//     managers: [{ manager, assigned: 상담사 코드|'', segment, reason }], review: [확인 대상 문장] }

import { addDays } from './hongcafe-common.mjs';

export const NURTURE = '육성', ZERO = '0단계';
export const PHASE_MANAGER = '담당자 배정', PHASE_FILL = '잔여 배정', PHASE_SUPPLEMENT = '전화 보충';
const TOP_STAGE = 6;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const partnerType = (stage) => `파트너 ${stage}단계`;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 육성인지: 관리종료 예정일이 대상 주차 시작일과 같거나 이후면 육성 후보다. 예정일이 비었거나 읽을 수 없으면 육성으로 보지 않고 확인 대상에 올린다
function nurtureState(candidate, week) {
  if (candidate.nurtureEnd === undefined || candidate.nurtureEnd === null) return { nurture: false };
  if (!DATE.test(candidate.nurtureEnd)) return { nurture: false, unclear: true };
  return { nurture: candidate.nurtureEnd >= week.start };
}

// 선정 유형과 유형 순위(작을수록 먼저): 육성 → 파트너 6·5·4·3·2·1단계 → 0단계. 여러 유형에 해당하면 앞선 유형 하나만 적용한다
function typeOf(candidate, week) {
  if (nurtureState(candidate, week).nurture) return { type: NURTURE, typeRank: 0 };
  if (candidate.stage === 0) return { type: ZERO, typeRank: TOP_STAGE + 1 };
  return { type: partnerType(candidate.stage), typeRank: TOP_STAGE + 1 - candidate.stage };
}

// 순서: 직전 주차에 나가 쉬는 상담사는 맨 뒤 → 이번 달 노출이 필요한 육성 → 실제 노출 횟수가 적은 순 → 선정 유형 순 → 마지막 노출이 오래된 순(노출된 적 없으면 가장 먼저) → 상담사 코드 순.
// 노출 횟수를 유형보다 먼저 보므로 구간의 후보가 한 번씩 다 나간 뒤에야 같은 상담사가 다시 나가고, 한 바퀴 안에서는 육성·윗단계가 먼저 나간다
const byPriority = (a, b) => a.rest - b.rest || b.due - a.due || a.exposures - b.exposures || a.typeRank - b.typeRank || compareText(a.lastExposure, b.lastExposure) || compareText(a.code, b.code);
// 육성 상담사는 육성 기간(예: 3개월) 동안 한 달(4주)에 한 번은 나가게 한다: 노출된 적이 없거나 마지막 노출이 4주 전이면 먼저 넣는다.
// 육성이라도 두 주 연속으로는 내보내지 않는다(직전 주차에 나갔으면 다른 상담사처럼 쉰다)
export const NURTURE_EVERY_WEEKS = 4;
const nurtureDue = (type, lastExposure, week) => (type === NURTURE && (!lastExposure || lastExposure <= addDays(week.start, -7 * NURTURE_EVERY_WEEKS)) ? 1 : 0);

// 구간의 단계 조건: 육성은 유형이 우선이라 단계 조건을 보지 않고, 0단계는 허용 구간에만, 나머지는 대상 단계에 들어야 한다
function stageAllowed(person, segment) {
  if (person.type === NURTURE) return true;
  return person.stage === 0 ? segment.allowZero === true : segment.stages.includes(person.stage);
}
const servesSegment = (person, segment, channel = segment.channel) => person.color === segment.color && person.fields.includes(segment.field) && person.channels.includes(channel) && stageAllowed(person, segment);

// 후보에 유형·노출 이력을 붙이고, 선정에 쓸 수 없는 후보와 확인 대상을 가른다
function prepareCandidates(candidates, history, week, review) {
  const exposures = new Map();
  for (const { code, week: shown } of history) {
    const seen = exposures.get(code) || { count: 0, last: '' };
    exposures.set(code, { count: seen.count + 1, last: shown > seen.last ? shown : seen.last });
  }
  const codes = new Map(), nicks = new Map();
  for (const candidate of candidates) {
    if (candidate.code) codes.set(candidate.code, (codes.get(candidate.code) || 0) + 1);
    nicks.set(candidate.nick, [...(nicks.get(candidate.nick) || []), candidate]);
  }
  const people = [];
  // 입력 순서와 상관없이 같은 결과가 나오게 코드 순으로 본다
  for (const candidate of [...candidates].sort((a, b) => compareText(a.code || '', b.code || '') || compareText(a.nick, b.nick) || compareText(a.manager || '', b.manager || ''))) {
    const label = `${candidate.nick}(${candidate.code || '코드 없음'}, 담당자 ${candidate.manager || '없음'})`;
    if (!candidate.code) { review.push(`상담사 코드를 확인하지 못해 후보에서 뺐습니다: ${label}`); continue; }
    if (codes.get(candidate.code) > 1) { review.push(`상담사 코드가 후보 명단에 두 번 있어 후보에서 뺐습니다: ${label}`); continue; }
    if (nurtureState(candidate, week).unclear) review.push(`육성 관리종료 예정일이 비었거나 읽을 수 없어 육성으로 보지 않았습니다: ${label}, 예정일 "${candidate.nurtureEnd}"`);
    if (candidate.excluded) continue;
    const shown = exposures.get(candidate.code) || { count: 0, last: '' };
    const kind = typeOf(candidate, week);
    people.push({ ...candidate, ...kind, rest: candidate.rested ? 1 : 0, due: nurtureDue(kind.type, shown.last, week), exposures: shown.count, lastExposure: shown.last, label,
      // 활동명이 같은 다른 상담사. 아이템이 등록되지 않은 계정은 세지 않는다(누구인지 보고 가려낼 수 있게 코드·등급·담당자·제외 사유를 적는다)
      sameNick: nicks.get(candidate.nick).filter((other) => other !== candidate && other.listed !== false).map((other) => `${other.code || '코드 없음'}(${other.color || '등급 없음'}, 담당자 ${other.manager || '없음'}${other.excluded ? `, 후보 제외: ${other.excluded}` : ''})`) });
  }
  return people.sort(byPriority);
}

// 선정된 상담사 가운데 사람이 한 번 봐야 하는 건(활동명이 겹침, 담당자 없음)과, 담당자를 확인하지 못한 후보 수
function selectedReview(people, placed) {
  const chosen = new Set([...placed.values()].flat().map((slot) => slot.code));
  const review = [];
  for (const person of people.filter((p) => chosen.has(p.code))) {
    if (person.sameNick.length) review.push(`선정된 상담사와 활동명이 같은 상담사가 명단에 또 있습니다. 담당자와 코드를 확인해 주세요: ${person.label} ↔ ${person.sameNick.join(', ')}`);
    if (!person.manager) review.push(`선정된 상담사의 담당자를 확인하지 못했습니다: ${person.label}`);
  }
  const noManager = people.filter((p) => !p.manager).length;
  if (noManager) review.push(`담당자를 확인하지 못한 후보가 ${noManager}명 있습니다(담당자별 배정에서는 빠지고 잔여 배정에는 들어갑니다).`);
  return review;
}

// 정원이나 단계 조건이 비어 있는 구간은 채우지 않고 확인 대상에 올린다
function openSegments(segments, review) {
  return segments.filter((segment) => {
    const ready = Number.isInteger(segment.quota) && segment.quota > 0 && Array.isArray(segment.stages) && (segment.stages.length > 0 || segment.allowZero === true);
    if (!ready) review.push(`구간 "${segment.id}"의 정원·단계 조건이 비어 있어 선정하지 않았습니다. 운영팀 확인 뒤 설정해 주세요.`);
    return ready;
  });
}

const REST_NOTE = '다른 후보가 모자라 직전 주차에 이어 배정';
const toSlot = (person, phase, note = person.rest ? REST_NOTE : '') => ({
  code: person.code, nick: person.nick, manager: person.manager || '', type: person.type, phase,
  exposures: person.exposures, lastExposure: person.lastExposure, note,
});

// 1차 담당자별 배정: 담당자마다 적격 후보 가운데 순위가 가장 높은 한 명을 주차 전체에서 먼저 넣는다.
// 정원 안에서 되도록 많은 담당자가 들어가게, 자리가 찬 구간은 먼저 들어간 담당자를 다른 구간으로 옮길 수 있는지 본다(이분 매칭)
function assignManagers(people, segments, placed) {
  const scarcity = new Map(segments.map((segment) => [segment.id, people.filter((person) => servesSegment(person, segment)).length]));
  const order = new Map(segments.map((segment, index) => [segment.id, index]));
  // 담당자의 선택지: (후보, 구간) 쌍을 후보 순위 → 적격 후보가 적은 구간 → 설정 순서로
  const options = new Map();
  // 직전 주차에 나가 쉬는 상담사는 담당자별 배정에 넣지 않는다
  for (const person of people.filter((p) => p.manager && !p.rest)) {
    const mine = segments.filter((segment) => servesSegment(person, segment))
      .sort((a, b) => scarcity.get(a.id) - scarcity.get(b.id) || order.get(a.id) - order.get(b.id))
      .map((segment) => ({ person, segment }));
    options.set(person.manager, [...(options.get(person.manager) || []), ...mine]);
  }
  const seats = new Map();     // 담당자 → 지금 잡은 { person, segment }
  const holders = (segment) => [...seats.entries()].filter(([, seat]) => seat.segment.id === segment.id).map(([manager]) => manager);
  const seat = (manager, visited) => {
    for (const option of options.get(manager)) {
      const { segment } = option;
      if (visited.has(segment.id)) continue;
      visited.add(segment.id);
      const free = holders(segment).length < segment.quota;
      if (free || holders(segment).some((other) => seat(other, visited))) { seats.set(manager, option); return true; }
    }
    return false;
  };
  // 선택지가 적은 담당자부터 자리를 잡는다. 같으면 가장 앞선 후보의 선정 순위가 높은 담당자, 그다음은 이름 순
  const rank = new Map(people.map((person, index) => [person.code, index]));
  const best = (manager) => rank.get(options.get(manager)[0]?.person.code) ?? people.length;
  const managers = [...options.keys()].sort((a, b) => options.get(a).length - options.get(b).length || best(a) - best(b) || compareText(a, b));
  for (const manager of managers) if (options.get(manager).length) seat(manager, new Set());
  for (const [, { person, segment }] of seats) placed.get(segment.id).push(toSlot(person, PHASE_MANAGER));
  return { seats, managers };
}

// 담당자별 결과와 미배정 사유
function managerResults(candidates, people, segments, seats) {
  const names = [...new Set(candidates.map((c) => c.manager).filter(Boolean))].sort(compareText);
  return names.map((manager) => {
    const seat = seats.get(manager);
    if (seat) return { manager, assigned: seat.person.code, segment: seat.segment.id, reason: '' };
    const all = candidates.filter((c) => c.manager === manager);
    const usable = people.filter((p) => p.manager === manager);
    const eligible = usable.filter((p) => segments.some((segment) => servesSegment(p, segment)));
    const fresh = eligible.filter((p) => !p.rest);
    const reason = eligible.length && !fresh.length ? `적격 상담사 ${eligible.length}명이 모두 직전 주차에 노출돼 이번 주차는 쉽니다.`
      : !usable.length ? `소속 상담사 ${all.length}명이 모두 제외 사유가 있거나 코드를 확인하지 못했습니다.`
      : !eligible.length ? `소속 상담사 ${usable.length}명 가운데 구간의 채널·분야·단계 조건에 맞는 상담사가 없습니다.`
        : `적격 상담사 ${eligible.length}명이 들어갈 수 있는 구간의 정원이 다른 담당자 배정으로 찼습니다.`;
    return { manager, assigned: '', segment: '', reason };
  });
}

// 2차 잔여 자리 배정: 남은 자리를 구간별 전체 적격 후보에서 같은 순서로 채운다.
// 한 상담사는 한 구간에만 넣는다. 적격 후보가 적은 구간부터 채워, 여러 구간에 해당하는 상담사는 후보가 적은 구간에 남긴다
// rest: 직전 주차에 나가 쉬는 상담사 차례인지. 쉬는 상담사는 보충까지 한 뒤에도 남은 자리에만 넣는다
function fillRemaining(people, segments, placed, used, rest = false) {
  const poolOf = (segment) => people.filter((person) => Boolean(person.rest) === rest && servesSegment(person, segment));
  const bySize = [...segments].sort((a, b) => poolOf(a).length - poolOf(b).length);
  for (const segment of bySize) {
    const slots = placed.get(segment.id);
    for (const person of poolOf(segment)) {
      if (slots.length >= segment.quota) break;
      if (used.has(person.code)) continue;
      slots.push(toSlot(person, PHASE_FILL));
      used.add(person.code);
    }
  }
}

// 보충: 채팅 상담사를(직전 주차에 나간 상담사까지) 다 넣은 뒤에도 남은 자리만 같은 분야의 다른 채널(전화) 상담사로 채운다.
// 다른 구간에 이미 들어간 상담사는 대체 후보가 없고 운영팀이 허용했을 때만 겹쳐 넣는다
function supplement(people, segments, placed, used, overlap) {
  const targets = segments.filter((segment) => segment.supplementChannel);
  // 전화로 보충하기 전에 직전 주차에 나간 채팅 상담사를 먼저 다시 넣는다(사주 채팅은 연속 노출을 허용, 대표 결정 2026-12-02)
  fillRemaining(people, targets, placed, used, true);
  for (const segment of targets) {
    const slots = placed.get(segment.id);
    const inSegment = () => new Set(slots.map((slot) => slot.code));
    const pool = people.filter((person) => !person.rest && servesSegment(person, segment, segment.supplementChannel));
    const label = `${segment.field} ${segment.supplementChannel}`;
    for (const person of pool) {
      if (slots.length >= segment.quota) break;
      if (used.has(person.code)) continue;
      slots.push(toSlot(person, PHASE_SUPPLEMENT, `${segment.channel} 적격 후보가 모자라 ${label} 상담사로 보충`));
      used.add(person.code);
    }
    if (!overlap.supplement) continue;
    for (const person of pool) {
      if (slots.length >= segment.quota) break;
      if (inSegment().has(person.code)) continue;
      slots.push(toSlot(person, PHASE_SUPPLEMENT, `대체 후보가 없어 ${label} 구간과 중복 배정(운영팀 허용)`));
    }
  }
}

function vacancyReason(segment, people, slots, used) {
  const pool = people.filter((person) => servesSegment(person, segment));
  const elsewhere = pool.filter((person) => used.has(person.code) && !slots.some((slot) => slot.code === person.code)).length;
  const extra = segment.supplementChannel ? `, ${segment.supplementChannel} 보충 후보도 모자람` : '';
  return `적격 후보 ${pool.length}명(다른 구간 배정 ${elsewhere}명)으로 정원 ${segment.quota}명을 채우지 못했습니다${extra}.`;
}

// 구간 안에서 보여 줄 순서: 선정 순위 순(담당자 배정·잔여 배정·보충을 가리지 않고 같은 기준)
const orderSlots = (slots, people) => {
  const rank = new Map(people.map((person, index) => [person.code, index]));
  return [...slots].sort((a, b) => (a.phase === PHASE_SUPPLEMENT) - (b.phase === PHASE_SUPPLEMENT) || rank.get(a.code) - rank.get(b.code));
};

export function selectListBanner({ week, segments, candidates, history = [], overlap = {} }) {
  if (!week || !DATE.test(week.start || '')) throw new Error('대상 주차의 시작일(week.start, YYYY-MM-DD)이 필요합니다.');
  const review = [];
  const people = prepareCandidates(candidates, history, week, review);
  const open = openSegments(segments, review);
  const placed = new Map(open.map((segment) => [segment.id, []]));

  const { seats } = assignManagers(people, open, placed);
  const used = new Set([...seats.values()].map((seat) => seat.person.code));
  fillRemaining(people, open, placed, used);
  supplement(people, open, placed, used, overlap);
  fillRemaining(people, open, placed, used, true);
  review.push(...selectedReview(people, placed));
  // 이번 달 노출이 필요한 육성 상담사가 구간 정원에 밀려 빠졌으면 알린다(다음 주차에도 먼저 넣는다)
  const chosen = new Set([...placed.values()].flat().map((slot) => slot.code));
  for (const person of people.filter((p) => p.due && !chosen.has(p.code) && open.some((segment) => servesSegment(p, segment)))) {
    review.push(`육성 상담사가 ${NURTURE_EVERY_WEEKS}주 넘게 노출되지 못했습니다(구간 정원이 먼저 참). 다음 주차에 먼저 넣습니다: ${person.label}`);
  }

  return {
    week,
    segments: open.map((segment) => {
      const slots = orderSlots(placed.get(segment.id), people);
      const vacancies = segment.quota - slots.length;
      return { id: segment.id, quota: segment.quota, slots, vacancies, vacancyReason: vacancies ? vacancyReason(segment, people, slots, used) : '' };
    }),
    managers: managerResults(candidates, people, open, seats),
    review,
  };
}
