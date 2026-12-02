// 홍카페 「리스트배너」 선정에 쓰는 자료를 선정 규칙(lib/hongcafe-list-select.mjs)의 입력 모양으로 바꾼다(AI 없음).
//   listSegments: 구간 설정(그린·퍼플 × 전화·채팅 × 타로·사주·신점)
//   adminCandidates: 관리자 화면 상담사 목록(/finance/items)에서 읽은 줄 → 후보
//   nurtureEnds·applyNurture: (1~3파트) 육성상담사 관리문서의 "육성 상담사 선정" 표 → 후보의 관리종료 예정일
// 화면·시트를 여는 일은 하지 않는다. 읽어 온 줄을 받아 모양만 바꾼다.
import { clean, squash } from './hongcafe-common.mjs';

export const COLORS = ['그린', '퍼플'], CHANNELS = ['전화', '채팅'], FIELDS = ['타로', '사주', '신점'];
const ALL_STAGES = [1, 2, 3, 4, 5, 6];
// 기존 리스트배너와 같은 정원(구간마다 5명). 운영팀이 바꾸면 여기와 구간별 설정을 고친다
export const DEFAULT_QUOTA = 5;
// 배너를 노출하는 카테고리: 타로 상담사는 신점, 사주 상담사는 타로, 신점 상담사는 사주 카테고리에 올린다(기존 등록 도우미 기준)
export const DISPLAY_FIELD = { 타로: '신점', 사주: '타로', 신점: '사주' };

// 구간 설정. 육성·파트너·0단계 모두 실제 활동 중인 서비스(그린·퍼플)·상담 방식·상담 분야가 맞는 구간의 후보다(단계로 거르지 않는다).
// 사주 채팅(그린·퍼플)은 채팅 상담사를 다 넣고도 자리가 비면 같은 주차에 아직 배정되지 않은 같은 등급 사주 전화 상담사로 보충한다
export function listSegments({ quota = DEFAULT_QUOTA, quotas = {} } = {}) {
  return COLORS.flatMap((color) => CHANNELS.flatMap((channel) => FIELDS.map((field) => {
    const id = `${color}-${channel}-${field}`;
    const supplement = channel === '채팅' && field === '사주' ? { supplementChannel: '전화' } : {};
    return { id, color, channel, field, quota: quotas[id] ?? quota, stages: ALL_STAGES, allowZero: true, displayField: DISPLAY_FIELD[field], ...supplement };
  })));
}

const text = (row, index) => (index < 0 ? '' : clean(row?.[index]));

// 관리자 화면 상담사 목록(/finance/items)의 줄 → 후보.
// rows: [{ ce: 상담사 코드, nick: 활동명, field: 상담 분야, level: "퍼플 6단계", manager: 담당자, services: ['전화상담', '채팅상담', …],
//          calls·calls060·chats: 조회 기간의 코인콜·060콜·코인채팅 건수 }]
// 구간에 넣는 채널은 "실제 활동 중인 상담 방식"이다: 그 상담을 제공하고, 조회 기간에 그 상담 실적이 한 건이라도 있어야 한다(requireActivity를 끄면 제공 여부만 본다).
// 후보가 될 수 없는 상담사는 지우지 않고 제외 사유(excluded)를 붙인다. 반환: { candidates, problems: [읽지 못한 것] }
export function adminCandidates(rows, { requireActivity = true } = {}) {
  const problems = [], seen = new Set(), candidates = [];
  for (const row of rows) {
    const nick = clean(row.nick), code = clean(row.ce);
    if (!code) { problems.push(`상담사 코드를 읽지 못했습니다: ${nick || '활동명 없음'}`); continue; }
    // 쪽을 넘기는 사이 순서가 바뀌면 같은 상담사가 두 번 읽힐 수 있다
    if (seen.has(code)) continue;
    seen.add(code);
    const [, color = '', stageText = ''] = clean(row.level).match(/^(그린|퍼플)\s*(\d)단계$/) || [];
    const services = (row.services || []).map(clean);
    const offered = CHANNELS.filter((channel) => services.includes(`${channel}상담`));
    const activity = { 전화: (row.calls || 0) + (row.calls060 || 0), 채팅: row.chats || 0 };
    const channels = offered.filter((channel) => !requireActivity || activity[channel] > 0);
    const field = clean(row.field);
    let excluded = '';
    if (!color) excluded = `그린·퍼플 단계가 없음(${clean(row.level) || '빈 칸'})`;
    else if (!FIELDS.includes(field)) excluded = `상담 분야가 타로·사주·신점이 아님(${field || '빈 칸'})`;
    else if (!offered.length) excluded = '전화·채팅 상담을 제공하지 않음';
    else if (!channels.length) excluded = `조회 기간에 ${offered.join('·')} 상담 실적이 없음`;
    // listed: 아이템이 등록된 상담사인지(상담 분야와 제공 서비스가 있다). 활동명이 같은 상담사를 가릴 때는 아이템이 등록된 상담사끼리만 본다
    candidates.push({ code, nick, manager: clean(row.manager), color, stage: color ? Number(stageText) : null, channels, fields: FIELDS.includes(field) ? [field] : [], excluded, listed: Boolean(field) && services.length > 0 });
  }
  return { candidates, problems };
}

const ENDED_EARLY = /중도/, ENDED = /종료/;

// 육성 관리문서의 "육성 상담사 선정" 표들 → 활동명별 최신 회차의 관리종료 예정일.
// parts: { '1파트': rows, … }. 머리글 줄("상담사명"으로 시작) 아래를 읽고, "(예시)" 줄은 건너뛴다. 같은 상담사가 여러 회차면 마지막 줄을 쓴다
// 반환: Map(빈칸 뺀 활동명 → { nick, part, round, status, end })
export function nurtureEnds(parts) {
  const latest = new Map();
  for (const [part, rows] of Object.entries(parts)) {
    const headerAt = rows.findIndex((row) => squash(row?.[0]) === '상담사명');
    if (headerAt < 0) continue;
    const header = rows[headerAt];
    const col = (name) => header.findIndex((h) => squash(h).startsWith(squash(name)));
    const cols = { round: col('회차'), status: col('상태'), end: col('관리 종료 예정일') };
    for (const row of rows.slice(headerAt + 1)) {
      const nick = clean(row?.[0]);
      if (!nick || nick.startsWith('(예시)')) continue;
      latest.set(squash(nick), { nick, part, round: text(row, cols.round), status: text(row, cols.status), end: text(row, cols.end) });
    }
  }
  return latest;
}

// 후보에 육성 관리종료 예정일(nurtureEnd)을 붙인다. 활동명으로 잇는다(관리문서에 상담사 코드가 없다).
// 중도 종료된 상담사는 예정일이 남아 있어도 육성으로 보지 않는다(알리지 않는다).
// 관리자 명단에 없는 상담사는 블라인드된 상담사로 본다: 육성이 끝난 줄(종료·중도 종료)이면 알리지 않고, 진행 중인데 없을 때만 확인 대상에 올린다.
// 활동명이 같은 상담사를 가릴 때는 아이템이 등록된 상담사끼리만 본다. 반환: { candidates, review: [확인 대상] }
export function applyNurture(candidates, ends) {
  const review = [];
  const byNick = new Map();
  for (const candidate of candidates.filter((c) => c.listed !== false)) byNick.set(squash(candidate.nick), [...(byNick.get(squash(candidate.nick)) || []), candidate]);
  const marked = new Map();
  for (const [key, record] of ends) {
    const where = `${record.part} 육성 관리문서 ${record.nick}(${record.round || '회차 없음'}, 상태 ${record.status || '없음'}, 관리종료 예정일 ${record.end || '빈 칸'})`;
    const matches = byNick.get(key) || [];
    if (ENDED_EARLY.test(record.status)) continue;
    if (!matches.length) { if (!ENDED.test(record.status)) review.push(`육성 관리문서의 상담사를 명단에서 찾지 못했습니다(블라인드됐는지 확인): ${where}`); continue; }
    if (matches.length > 1) { review.push(`육성 관리문서의 활동명과 같은 상담사가 명단에 ${matches.length}명이라 육성으로 넣지 않았습니다: ${where}`); continue; }
    marked.set(matches[0].code, record.end);
  }
  return { candidates: candidates.map((candidate) => (marked.has(candidate.code) ? { ...candidate, nurtureEnd: marked.get(candidate.code) } : candidate)), review };
}
