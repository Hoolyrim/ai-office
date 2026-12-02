// 홍카페 「리스트배너」 타이틀 관리(AI 없음): 6개월 갱신 판단과, 직원이 쓴 타이틀의 형식·중복 검사.
// 타이틀 문장 자체는 선정담당 직원이 상담사 자료를 근거로 쓴다. 여기서는 언제 새로 써야 하는지와 쓴 것을 받아도 되는지만 가린다.
//   planTitles: 선정된 상담사마다 지금 타이틀을 그대로 쓸지(reuse) 새로 쓸지(write) 정한다
//   checkTitles: 새로 쓴 타이틀의 금지 표현·길이·중복을 검사한다
import { clean } from './hongcafe-common.mjs';

// 타이틀은 처음 만든 날이나 마지막으로 다시 만든 날에서 이만큼 지나면 새로 쓴다
export const TITLE_RENEW_MONTHS = 6;
// 기존 리스트배너 문구(2025-09~2026-11, 645개)의 길이는 대부분 15~30자, 가장 긴 것이 39자였다
export const TITLE_MIN_LENGTH = 8, TITLE_MAX_LENGTH = 40;

// 타이틀에 쓰지 않는 표현: 적중·결과 보장, 접속 시간, 휴무일
const BANNED = [
  [/100\s*%|백\s*프로|보장|무조건|반드시|틀림\s*없|확실(?:한|히|하게)\s*(?:적중|결과|해결)|적중률/, '적중·결과를 보장하는 표현'],
  [/\d{1,2}\s*시|오전|오후|새벽|심야|접속|상담\s*가능\s*시간|24\s*시간/, '접속 시간'],
  [/휴무|휴일|쉬는\s*날|부재/, '휴무일'],
];

// 비교용 글자: 띄어쓰기와 문장부호를 뺀다(이것만 다른 문구는 같은 문구로 본다)
export const titleKey = (title) => clean(title).replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();

// 서로 다른 상담사의 타이틀에 이만큼 긴 같은 표현이 있으면 겹친 것으로 본다(띄어쓰기·문장부호와 분야 낱말을 뺀 글자 수).
// 예: "흔들리는 마음에 방향을 비춰주는 타로" ↔ "선택 앞에 방향을 비춰주는 신점" → "에방향을비춰주는"
export const TITLE_SHARED_LENGTH = 6;
const phraseKey = (title) => titleKey(title).replace(/타로|사주|신점|상담/g, '');
// 두 타이틀이 함께 쓴 가장 긴 표현(비교용 글자)
export function sharedPhrase(a, b) {
  const x = phraseKey(a), y = phraseKey(b);
  let best = 0, end = 0;
  const run = Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= y.length; j++) {
      const above = run[j];
      run[j] = x[i - 1] === y[j - 1] ? diagonal + 1 : 0;
      if (run[j] > best) { best = run[j]; end = i; }
      diagonal = above;
    }
  }
  return x.slice(end - best, end);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// 'YYYY-MM-DD'에 달 수를 더한다. 그 달에 없는 날이면 그 달의 마지막 날(8월 31일 + 6개월 → 2월 말)
export function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, lastDay))).toISOString().slice(0, 10);
}

// 선정된 상담사마다 타이틀을 어떻게 할지 정한다.
// selected: [{ code, nick }], records: 타이틀 관리 기록 [{ code, title, createdAt: 최근 생성일, previous?: 이전 타이틀 }], today: 'YYYY-MM-DD'
// 반환: [{ code, nick, action: 'reuse'|'write', title: 그대로 쓸 타이틀, renewAt: 다음 갱신일, previous: 새로 쓸 때 피할 이전 타이틀, reason }]
export function planTitles({ selected, records = [], today }) {
  const byCode = new Map(records.map((record) => [record.code, record]));
  return selected.map(({ code, nick }) => {
    const record = byCode.get(code);
    if (!record || !clean(record.title)) return { code, nick, action: 'write', title: '', renewAt: '', previous: '', reason: '타이틀 기록이 없어 새로 씁니다.' };
    if (!DATE.test(record.createdAt || '')) return { code, nick, action: 'write', title: '', renewAt: '', previous: clean(record.title), reason: '최근 생성일을 읽을 수 없어 새로 씁니다.' };
    const renewAt = addMonths(record.createdAt, TITLE_RENEW_MONTHS);
    if (today < renewAt) return { code, nick, action: 'reuse', title: clean(record.title), renewAt, previous: clean(record.previous), reason: `갱신일(${renewAt}) 전이라 현재 타이틀을 그대로 씁니다.` };
    return { code, nick, action: 'write', title: '', renewAt, previous: clean(record.title), reason: `생성일(${record.createdAt})에서 ${TITLE_RENEW_MONTHS}개월이 지나 새로 씁니다.` };
  });
}

// 새로 쓴 타이틀을 검사한다.
// drafts: [{ code, nick, title, previous?: 이 상담사의 이전 타이틀 }], inUse: 다른 상담사가 쓰는 타이틀 [{ code, nick, title }]
// 반환: [{ code, nick, title, problems: [고칠 점] }] (problems가 비면 통과)
export function checkTitles({ drafts, inUse = [] }) {
  const others = new Map();
  for (const item of inUse) if (titleKey(item.title)) others.set(titleKey(item.title), [...(others.get(titleKey(item.title)) || []), item]);
  const draftKeys = new Map();
  for (const draft of drafts) if (titleKey(draft.title)) draftKeys.set(titleKey(draft.title), [...(draftKeys.get(titleKey(draft.title)) || []), draft]);

  return drafts.map((draft) => {
    const title = clean(draft.title), key = titleKey(title), problems = [];
    if (!title) problems.push('타이틀이 비어 있습니다.');
    else {
      if (/\n/.test(String(draft.title).trim())) problems.push('한 줄로 써 주세요.');
      if (title.length < TITLE_MIN_LENGTH || title.length > TITLE_MAX_LENGTH) problems.push(`길이가 ${title.length}자입니다(${TITLE_MIN_LENGTH}~${TITLE_MAX_LENGTH}자).`);
      for (const [pattern, label] of BANNED) { const hit = title.match(pattern); if (hit) problems.push(`${label}은 쓰지 않습니다: "${hit[0]}"`); }
      if (draft.previous && titleKey(draft.previous) === key) problems.push('이전 타이틀과 같습니다. 다른 강점으로 다시 써 주세요.');
      const sameDrafts = draftKeys.get(key).filter((other) => other.code !== draft.code);
      if (sameDrafts.length) problems.push(`이번에 쓴 다른 상담사의 타이틀과 같습니다: ${sameDrafts.map((other) => other.nick).join(', ')}`);
      const sameOthers = (others.get(key) || []).filter((other) => other.code !== draft.code);
      if (sameOthers.length) problems.push(`다른 상담사가 쓰고 있는 타이틀과 같습니다: ${sameOthers.map((other) => other.nick).join(', ')}`);
      // 같은 문구는 아니어도 핵심 표현이 겹치는 타이틀(이번에 쓴 것끼리, 그리고 이미 쓰고 있는 것과)
      if (!sameDrafts.length && !sameOthers.length) {
        const similar = [...drafts, ...inUse].filter((other) => other.code !== draft.code && titleKey(other.title) && titleKey(other.title) !== key)
          .map((other) => ({ nick: other.nick, phrase: sharedPhrase(title, other.title) })).filter((hit) => hit.phrase.length >= TITLE_SHARED_LENGTH);
        if (similar.length) problems.push(`다른 상담사의 타이틀과 표현이 겹칩니다(${similar.slice(0, 3).map((hit) => `${hit.nick} "${hit.phrase}"`).join(', ')}). 다른 표현으로 써 주세요.`);
      }
    }
    return { code: draft.code, nick: draft.nick, title, problems };
  });
}
