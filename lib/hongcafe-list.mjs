// 홍카페 「리스트배너」 주차별 선정 절차(AI 없이 정해진 순서로 읽고 계산한다). 한 주차 또는 여러 주차를 한 번에 선정한다.
// 이 파일에는 조회·선정(runListSelect), 타이틀 검사·배정 뒤 검토(checkListTitles), 선정 시트 기록(runListRecord)이 함께 있다. 조회·선정의 순서:
//   1) (1~3파트) 육성상담사 관리문서와 선정 시트 기록을 Aside의 구글 로그인으로 읽는다(CSV 내려받기, 조회만).
//   2) 관리자 화면 상담사 목록(/finance/items)을 연결 계정 브라우저로 읽는다(조회만, 여러 쪽을 함께).
//   3) 선정 규칙(lib/hongcafe-list-select.mjs)으로 구간별 명단을 계산하고, 타이틀을 그대로 쓸지 새로 쓸지 정한다.
//   4) 선정 결과(JSON)와 확인표를 업무 폴더에 쓴다. 타이틀 문장은 다음 단계의 선정담당 직원이 쓴다.
// 설정(시트 위치·정원 등)은 작업 공간 보관함/광고등록/리스트배너/설정.json에 둔다(시트 주소를 프로그램에 싣지 않는다).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BannerError, addDays, clean, errorLine, groupBy, loginLostError, parseBannerPeriod, sideFile, squash, todayKst, unique, ymd } from './hongcafe-common.mjs';
import { CHANNELS, COLORS, DEFAULT_QUOTA, DISPLAY_FIELD, FIELDS, adminCandidates, applyNurture, listSegments, nurtureEnds } from './hongcafe-list-data.mjs';
import { NURTURE_EVERY_WEEKS, selectListBanner } from './hongcafe-list-select.mjs';
import { TITLE_MAX_LENGTH, TITLE_MIN_LENGTH, TITLE_RENEW_MONTHS, TITLE_SHARED_LENGTH, addMonths, checkTitles, planTitles, sharedPhrase, titleKey } from './hongcafe-list-title.mjs';

export const LIST_SELECT_COLLECTOR = 'hongcafe-list-select';
export const LIST_DIR = ['보관함', '광고등록', '리스트배너'];
export const LIST_CONFIG = '설정.json';
export const LIST_ADMIN_URL = 'https://hongcafe.peoplev.co.kr/finance/items';
const ASSET_DIR = ['보관함', '상담사데이터', '원본'];
// "실제 활동 중인 상담 방식"을 볼 기간: 선정하는 날까지 최근 이만큼의 상담 실적
const ACTIVITY_DAYS = 30;
const PAGE_LIMIT = 200;
// 관리자 목록을 한 번에 함께 읽는 쪽 수(관리자 서버에 부담을 주지 않을 만큼만)
const PAGE_CONCURRENCY = 4;

const fail = (message, step) => new BannerError(message, { step });
const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } };
// 시트가 수식으로 읽지 않게, =·+·-·@로 시작하는 글자는 앞에 빈칸을 둔다
const sheetText = (value) => (/^[=+\-@]/.test(String(value ?? '')) ? ` ${value}` : String(value ?? ''));
// 전보다 줄 수가 줄면 남는 줄을 빈 줄로 덮는다
const padRows = (rows, before, blank) => [...rows, ...Array.from({ length: Math.max(0, before - rows.length) }, () => blank)];

// 설정 파일을 읽는다. 육성 관리문서의 위치가 없으면 선정할 수 없다
export function loadListConfig(root) {
  const file = join(root, ...LIST_DIR, LIST_CONFIG);
  const where = `${LIST_DIR.join('/')}/${LIST_CONFIG}`;
  if (!existsSync(file)) throw fail(`리스트배너 설정 파일이 없습니다: ${where}`, '설정');
  const config = readJson(file, null);
  if (!config || typeof config !== 'object') throw fail(`리스트배너 설정 파일을 읽지 못했습니다(JSON 형식 확인): ${where}`, '설정');
  const nurture = Array.isArray(config.nurture) ? config.nurture.filter((doc) => doc?.part && doc?.id && doc?.gid) : [];
  if (!nurture.length) throw fail(`설정에 육성 관리문서 위치(nurture: [{ part, id, gid }])가 없습니다: ${where}`, '설정');
  const examples = config.examples?.id && config.examples?.gid ? { id: config.examples.id, gid: config.examples.gid, column: config.examples.column || '광고 문구' } : null;
  // 기록할 곳: 선정 시트의 자동선정 이력·타이틀 관리·자동선정 확인사항 탭. 없으면 기록 없이 선정만 한다(노출 0회, 타이틀은 매번 새로)
  const tabs = config.record?.tabs || {};
  // views: 담당자가 보는 표(기존 그린·퍼플 리스트와 같은 모양). 이력에서 매번 다시 만든다. 없으면 만들지 않는다
  const views = Object.fromEntries(COLORS.filter((color) => config.record?.views?.[color]).map((color) => [color, config.record.views[color]]));
  // rules: "자동선정 규칙" 탭(있으면 기록할 때마다 지금 규칙으로 다시 쓴다)
  const rules = /^\d+$/.test(String(tabs.rules || '')) ? { rules: String(tabs.rules) } : {};
  const record = config.record?.id && tabs.history && tabs.titles && tabs.notes ? { id: config.record.id, tabs: { history: tabs.history, titles: tabs.titles, notes: tabs.notes, ...rules }, views } : null;
  // lists: 운영팀이 실제 노출 명단을 적는 기존 그린·퍼플 리스트 탭. 직전 주차에 노출된 상담사를 이번 주차에서 빼는 데 쓴다. 없으면 선정 시트 이력만 본다
  const listTabs = Object.fromEntries(COLORS.filter((color) => /^\d+$/.test(String(config.lists?.tabs?.[color] || ''))).map((color) => [color, String(config.lists.tabs[color])]));
  const lists = config.lists?.id && Object.keys(listTabs).length ? { id: config.lists.id, tabs: listTabs } : null;
  return { quota: config.quota, quotas: config.quotas || {}, requireActivity: config.requireActivity !== false, nurture, examples, record, lists };
}

// 대상 노출 주차. 지시에 "12.7~12.13" 같은 기간이 있으면 그 주차, 없으면 다음 주 월요일~일요일
export function listWeek(request, today = todayKst()) {
  const written = String(request || '').match(/\d{1,4}\s*[./]\s*\d{1,2}(?:\s*[./]\s*\d{1,2})?\s*[~〜∼]\s*\d{1,4}\s*[./]\s*\d{1,2}(?:\s*[./]\s*\d{1,2})?/);
  if (written) {
    const { startDate, endDate } = parseBannerPeriod(written[0], { today });
    return { start: startDate, end: endDate, source: `지시의 기간 "${clean(written[0])}"` };
  }
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();      // 0 일요일 … 6 토요일
  const start = addDays(today, ((8 - weekday) % 7) || 7);
  return { start, end: addDays(start, 6), source: '다음 주 월요일~일요일' };
}

// 한 번에 선정할 주차들. 지시의 기간이 한 주를 넘으면 시작일부터 7일씩 끊는다(기간 안에서 시작하는 주차까지).
//   "12.14~12.31", "12.14~12월 말" → 12.14·12.21·12.28 주차 / "12월 한 달" → 12월에 시작하는 남은 월요일 주차 / 그 밖에는 listWeek의 한 주차
export const LIST_WEEKS_MAX = 6;
export function listWeeks(request, today = todayKst()) {
  const text = String(request || '');
  const split = (start, end, source) => {
    const weeks = [];
    for (let at = start; at <= end; at = addDays(at, 7)) weeks.push({ start: at, end: addDays(at, 6), source });
    if (weeks.length > LIST_WEEKS_MAX) throw fail(`한 번에 ${LIST_WEEKS_MAX}주까지만 선정합니다(지시의 기간은 ${weeks.length}주). 기간을 나눠 주세요.`, '기간');
    return weeks;
  };
  const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const toMonthEnd = text.match(/(\d{1,2})\s*[./]\s*(\d{1,2})\s*[~〜∼]\s*(\d{1,2})\s*월\s*말/);
  if (toMonthEnd) {
    const { startDate } = parseBannerPeriod(`${toMonthEnd[1]}.${toMonthEnd[2]}~${toMonthEnd[1]}.${toMonthEnd[2]}`, { today });
    const month = Number(toMonthEnd[3]), year = Number(startDate.slice(0, 4)) + (month < Number(startDate.slice(5, 7)) ? 1 : 0);
    return split(startDate, lastDay(year, month), `지시의 기간 "${clean(toMonthEnd[0])}"`);
  }
  const single = listWeek(text, today);
  if (single.source.startsWith('지시의 기간')) return single.end > addDays(single.start, 6) ? split(single.start, single.end, single.source) : [single];
  const whole = text.match(/(\d{1,2})\s*월\s*(?:한\s*달|전체|전부)/);
  if (whole && Number(whole[1]) >= 1 && Number(whole[1]) <= 12) {
    const month = Number(whole[1]), year = Number(today.slice(0, 4)) + (month < Number(today.slice(5, 7)) ? 1 : 0);
    const first = ymd(year, month, 1), last = lastDay(year, month);
    // 그 달에 시작하는 월요일 가운데 아직 오지 않은 주차
    let monday = addDays(first, (8 - new Date(`${first}T00:00:00Z`).getUTCDay()) % 7);
    while (monday <= today) monday = addDays(monday, 7);
    if (monday <= last) return split(monday, last, `지시의 "${clean(whole[0])}"`);
  }
  return [single];
}

// ── 읽기 ─────────────────────────────────────────────────────────────────────
// 관리자 목록의 한 쪽을 화면 안에서 읽어 선정에 쓰는 칸만 뽑는다(실명·전화번호 칸은 읽지 않는다). 반환: { maxPage, rows }
const readAdminPage = (page, path) => page.evaluate(async (url) => {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) return { error: `HTTP ${response.status}` };
  const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
  if (doc.querySelector('input[type=password]')) return { error: 'login' };
  const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const count = (cell) => Number((text(cell).match(/^([\d,]+)\s*건/)?.[1] || '0').replace(/,/g, ''));
  const header = [...doc.querySelectorAll('table thead th, table thead td')].map(text);
  const at = (name) => header.findIndex((h) => h === name);
  const cols = { service: at('제공서비스'), who: at('상담사'), manager: at('담당자'), calls: at('코인콜수'), chats: at('코인채팅수'), calls060: at('060콜수') };
  const missing = Object.entries(cols).filter(([, index]) => index < 0).map(([name]) => name);
  if (missing.length) return { error: `columns:${missing.join(',')}`, header };
  const pages = [...doc.querySelectorAll('.pagination a')].map((a) => Number((a.getAttribute('href') || '').match(/page=(\d+)/)?.[1] || 0));
  const rows = [...doc.querySelectorAll('table tbody tr')].filter((tr) => tr.children.length >= header.length).map((tr) => {
    const cells = tr.children, who = cells[cols.who];
    return {
      ce: (who.querySelector('[onclick]')?.getAttribute('onclick') || '').match(/'([^']+)'/)?.[1] || '', nick: text(who.querySelector('a')),
      field: (who.childNodes[0]?.textContent || '').trim(), level: text(who.querySelector('.btn')), manager: text(cells[cols.manager]),
      services: cells[cols.service].innerHTML.split(/<br\s*\/?>/i).map((part) => part.replace(/<[^>]+>/g, '').trim()).filter(Boolean),
      calls: count(cells[cols.calls]), chats: count(cells[cols.chats]), calls060: count(cells[cols.calls060]),
    };
  });
  return { maxPage: Math.max(1, ...pages), rows };
}, path);

// 그린·퍼플 상담사 전체를 읽는다(쪽마다 20줄). period: 상담 실적을 볼 기간 { start, end }
export async function readAdminRows(page, { target = LIST_ADMIN_URL, period, signal = null, onProgress = () => {} }) {
  const base = new URL(target);
  const rows = [];
  for (const color of COLORS) {
    // 한 쪽에 6초쯤 걸려 차례로 읽으면 65쪽에 7분이다. 여러 쪽을 함께 읽고, 줄 순서는 쪽 번호대로 맞춘다
    const byPage = [];
    let maxPage = 1, next = 1, done = 0;
    const readOne = async (number) => {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ start_date: period.start, end_date: period.end, ce_level_type: color, page: String(number) });
      const read = await readAdminPage(page, `${base.pathname.replace(/\/$/, '')}/?${query}`);
      if (read.error === 'login') throw loginLostError('관리자 목록');
      if (read.error?.startsWith('columns:')) throw fail(`관리자 상담사 목록에서 필요한 열을 찾지 못했습니다(${read.error.slice(8)}). 화면이 바뀌었는지 확인해 주세요. 화면의 열: ${read.header.join(', ')}`, '관리자 목록');
      if (read.error) throw fail(`관리자 상담사 목록을 읽지 못했습니다(${color} ${number}쪽, ${read.error}).`, '관리자 목록');
      if (read.maxPage > PAGE_LIMIT) throw fail(`관리자 상담사 목록이 ${read.maxPage}쪽입니다. 그린·퍼플로 걸러지지 않은 것 같아 멈췄습니다.`, '관리자 목록');
      maxPage = Math.max(maxPage, read.maxPage);
      byPage[number] = read.rows;
      onProgress(`${color} ${++done}/${maxPage}쪽`);
    };
    // 첫 쪽에서 전체 쪽수를 알아낸다. 쪽 번호가 일부만 보이는 화면이면 읽는 동안 쪽수가 늘어나므로 남은 쪽이 없을 때까지 되풀이한다
    await readOne(next++);
    while (next <= maxPage) {
      await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, maxPage - next + 1) }, async () => { while (next <= maxPage) await readOne(next++); }));
    }
    rows.push(...byPage.flat());
  }
  if (!rows.length) throw fail('관리자 상담사 목록에서 그린·퍼플 상담사를 한 명도 읽지 못했습니다.', '관리자 목록');
  return rows;
}

// 상담사 데이터 자산(상담사 코드별)에서 타이틀 근거만 뽑는다. 반환: Map(상담사 코드 → 근거)
export function loadAssets(root) {
  const dir = join(root, ...ASSET_DIR);
  const assets = new Map();
  if (!existsSync(dir)) return assets;
  const top = (list) => (Array.isArray(list) ? list : []).filter((item) => item?.name).slice(0, 3).map((item) => item.name);
  const body = (text, title) => clean(String(text || '').replace(new RegExp(`^\\s*${title}\\s*`), '')).slice(0, 300);
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.json'))) {
    const data = readJson(join(dir, name), null);
    if (!data?.ceCode) continue;
    const evidence = { keywords: (data.stats?.keywords || []).slice(0, 8), fields: top(data.stats?.fields), styles: top(data.stats?.styles),
      notice: body(data.notice, '상담사 공지'), intro: body(data.serviceIntro, '서비스 소개'), collectedAt: String(data.collectedAt || '').slice(0, 10) };
    // 한 상담사가 전화·채팅 프로필을 따로 가지면 자료가 많은 쪽을 쓴다
    const size = (e) => e.keywords.length + e.fields.length + e.styles.length + (e.intro ? 1 : 0);
    if (!assets.has(data.ceCode) || size(evidence) > size(assets.get(data.ceCode))) assets.set(data.ceCode, evidence);
  }
  return assets;
}

// 기존 리스트배너 문구(말투·길이 참고용): 표의 한 열에서 겹치지 않게 뽑는다
export function titleExamples(rows, column, limit = 30) {
  const at = (rows[0] || []).findIndex((cell) => clean(cell) === column);
  if (at < 0) return [];
  return unique(rows.slice(1).map((row) => clean(row[at])).filter(Boolean)).slice(0, limit);
}

// 기존 그린·퍼플 리스트 탭(가로로 주차, 주차마다 예명·타이틀 두 칸, 4주마다 아래로 이어짐)에서 주차별 예명을 뽑는다.
// "날짜" 줄의 주차 머리글("12.7~12.13") 아래를 다음 "날짜" 줄 전까지 읽는다. 머리글에 연도가 없어, 마지막 주차부터 거꾸로 가며 연도를 붙인다.
// before(YYYY-MM-DD) 전에 시작한 주차만 돌려준다. 반환: [{ start: 주차 시작일, nicks: [예명] }] (오래된 주차부터)
export function listedWeeks(rows, before) {
  const blocks = [];
  for (let r = 0; r < rows.length; r++) {
    if (clean(rows[r]?.[0]) !== '날짜') continue;
    rows[r].forEach((cell, c) => {
      const label = c > 0 && squash(cell).match(/^(\d{1,2})\.(\d{1,2})~\d{1,2}\.\d{1,2}$/);
      if (!label) return;
      const nicks = [];
      for (let below = r + 1; below < rows.length && clean(rows[below]?.[0]) !== '날짜'; below++) if (clean(rows[below]?.[c])) nicks.push(clean(rows[below][c]));
      blocks.push({ month: Number(label[1]), day: Number(label[2]), nicks });
    });
  }
  const iso = (year, block) => ymd(year, block.month, block.day);
  const weeks = [];
  let year = Number(before.slice(0, 4)) + 1, next = addDays(before, 180);
  for (const block of blocks.reverse()) {
    // 앞 주차보다 늦은 날짜가 되면 한 해 전이다. 그래도 순서가 맞지 않는 주차는 읽지 않는다
    if (iso(year, block) >= next) year -= 1;
    if (iso(year, block) >= next) { year += 1; continue; }
    next = iso(year, block);
    if (next < before) weeks.push({ start: next, nicks: block.nicks });
  }
  return weeks.reverse();
}

// 직전 주차의 시작일과 표시 이름("12.7~12.13")
const lastWeekOf = (week) => { const lastStart = addDays(week.start, -7); return { lastStart, label: shortWeek(`${lastStart}~${addDays(week.start, -1)}`) }; };

// 지금까지의 실제 노출 이력을 만든다(대상 주차 전의 주차만).
//   lists: [{ color, start, nicks }] 운영팀이 기존 그린·퍼플 리스트에 적은 주차별 명단. 예명을 아이템이 등록된 같은 등급 상담사와 맞춘다
//   autoRows: [{ code, week: 주차 시작일, registered }] 선정 시트의 자동선정 이력. 등록을 마친 줄과, 기존 리스트에 아직 없는 주차의 줄을 노출로 본다
//     (기존 리스트에 그 주차가 적혀 있으면 실제 나간 명단은 리스트이므로, 등록하지 않은 자동선정 줄은 세지 않는다)
// 반환: { history: [{ code, week }], review: [직전 주차 명단에서 확인할 점] }
export function buildExposures({ candidates, lists = [], autoRows = [], week }) {
  const { lastStart, label } = lastWeekOf(week);
  const colorOf = new Map(candidates.map((candidate) => [candidate.code, candidate.color]));
  const byNick = groupBy(candidates.filter((candidate) => candidate.listed !== false && candidate.color), (candidate) => `${candidate.color}|${candidate.nick}`);
  const seen = new Set(), history = [], review = [], missing = [];
  const add = (code, start) => { if (!seen.has(`${code}|${start}`)) { seen.add(`${code}|${start}`); history.push({ code, week: start }); } };
  const covered = new Set(lists.map((list) => `${list.color}|${list.start}`));
  for (const list of lists.filter((item) => item.start < week.start)) {
    for (const nick of new Set(list.nicks)) {
      const same = byNick.get(`${list.color}|${nick}`) || [];
      for (const candidate of same) add(candidate.code, list.start);
      if (list.start !== lastStart) continue;
      // 예명이 같은 상담사가 여럿이면 누가 노출됐는지 알 수 없어 모두 노출된 것으로 보고 알린다
      if (same.length > 1) review.push(`직전 주차(${label}) 리스트의 "${nick}"과 예명이 같은 ${list.color} 상담사가 ${same.length}명이라 모두 이번 주차에서 뺐습니다: ${same.map((c) => c.code).join(', ')}`);
      if (!same.length) missing.push(nick);
    }
  }
  if (missing.length) review.push(`직전 주차(${label}) 리스트의 예명 ${missing.length}개는 관리자 명단에서 찾지 못했습니다(이번 선정에는 영향 없음): ${missing.join(', ')}`);
  for (const row of autoRows) {
    if (!row.code || !row.week || row.week >= week.start) continue;
    if (row.registered || !covered.has(`${colorOf.get(row.code)}|${row.week}`)) add(row.code, row.week);
  }
  return { history, review };
}

// 직전 주차에 노출된 상담사에 쉬는 표시(rested)를 붙인다(같은 상담사가 두 주 연속 나가지 않게). history: [{ code, week }]
// 후보에서 지우지는 않는다: 구간의 다른 후보가 모자라 자리가 빌 때만 선정 규칙이 맨 마지막 순서로 넣는다
export function markRecent(candidates, history, week) {
  const { lastStart, label } = lastWeekOf(week);
  const shown = new Set(history.filter((item) => item.week === lastStart).map((item) => item.code));
  return candidates.map((candidate) => (shown.has(candidate.code) ? { ...candidate, rested: `직전 주차(${label}) 노출` } : candidate));
}

// 활동명이 같은 상담사가 여럿이면 아이템 등록 여부로 가린다: 공개 사이트에 프로필(아이템)이 있는 상담사만 남기고,
// 프로필이 없는 같은 활동명 계정은 아이템 미등록(listed: false)으로 본다. 그러면 육성·노출 이력·선정 알림이 등록된 상담사 기준으로 맞춰진다.
// registered: 공개 프로필이 있는 상담사 코드(상담사 데이터). 같은 활동명 가운데 프로필이 있는 상담사가 하나도 없으면 가릴 수 없어 그대로 둔다
export function resolveSameNick(candidates, registered) {
  const groups = groupBy(candidates.filter((c) => c.listed !== false), (c) => c.nick);
  const unlisted = new Set();
  for (const same of groups.values()) {
    if (same.length < 2 || !same.some((c) => registered.has(c.code))) continue;
    for (const candidate of same) if (!registered.has(candidate.code)) unlisted.add(candidate.code);
  }
  return candidates.map((candidate) => (unlisted.has(candidate.code) ? { ...candidate, listed: false } : candidate));
}

// ── 계산 ─────────────────────────────────────────────────────────────────────
// 읽은 자료로 선정 결과를 만든다(화면·파일을 건드리지 않는다).
// 반환: { week, period, segments, managers, review, titles: [타이틀 계획 + 근거], counts }
export function buildSelection({ week, period, config, adminRows, nurtureSheets, lists = [], autoRows = [], titleRecords = [], assets = new Map(), today }) {
  const read = adminCandidates(adminRows, { requireActivity: config.requireActivity });
  const problems = read.problems, candidates = resolveSameNick(read.candidates, assets);
  const exposure = buildExposures({ candidates, lists, autoRows, week });
  const history = exposure.history;
  const nurtured = applyNurture(markRecent(candidates, history, week), nurtureEnds(nurtureSheets));
  nurtured.review = [...exposure.review, ...nurtured.review];
  const segments = listSegments({ quota: config.quota, quotas: config.quotas });
  const result = selectListBanner({ week, segments, candidates: nurtured.candidates, history });
  const meta = new Map(segments.map((segment) => [segment.id, segment]));
  const chosen = result.segments.flatMap((segment) => segment.slots.map((slot) => ({ code: slot.code, nick: slot.nick, segment: segment.id })));
  const plans = new Map(planTitles({ selected: chosen, records: titleRecords, today }).map((plan) => [plan.code, plan]));
  const titles = chosen.map(({ code, nick, segment }) => {
    const plan = plans.get(code), evidence = assets.get(code) || null;
    return { code, nick, segment, field: meta.get(segment).field, action: plan.action, title: plan.title, previous: plan.previous, renewAt: plan.renewAt, reason: plan.reason, evidence };
  });
  const eligible = nurtured.candidates.filter((candidate) => !candidate.excluded);
  // 이번에 새로 쓰지 않는 상담사들이 쓰고 있는 타이틀(새 타이틀이 이것과 겹치면 안 된다)
  const writing = new Set(titles.filter((title) => title.action === 'write').map((title) => title.code));
  const titlesInUse = titleRecords.filter((record) => record.title && !writing.has(record.code)).map((record) => ({ code: record.code, nick: record.nick || record.code, title: record.title }));
  return {
    pool: nurtured.candidates,
    week, period, generatedAt: today, titlesInUse,
    segments: result.segments.map((segment) => ({ ...segment, color: meta.get(segment.id).color, channel: meta.get(segment.id).channel, field: meta.get(segment.id).field, displayField: meta.get(segment.id).displayField })),
    managers: result.managers,
    review: [...problems, ...nurtured.review, ...result.review,
      ...titles.filter((title) => title.action === 'write' && !title.evidence).map((title) => `타이틀 근거 자료(상담사 데이터)가 없습니다. 쓴 타이틀은 검수해 주세요: ${title.nick}(${title.code})`)],
    titles,
    counts: { counselors: candidates.length, eligible: eligible.length, nurture: eligible.filter((candidate) => candidate.nurtureEnd >= week.start).length,
      selected: chosen.length, write: titles.filter((title) => title.action === 'write').length, reuse: titles.filter((title) => title.action === 'reuse').length },
  };
}

// 한 주차만 선정한 파일과 여러 주차를 한 번에 선정한 파일(weeks)을 같은 모양으로 읽는다
const weeksOf = (data) => data.weeks || [data];

// 여러 주차를 한 번에 선정한다: 읽은 자료는 한 번만 쓰고, 앞 주차의 선정을 뒤 주차의 노출 이력으로 이어 준다(그래서 직전 주차 쉼·노출 횟수·육성 4주 규칙이 주차를 건너 이어진다).
// listsOf(week): 그 주차 전에 기존 리스트에 적힌 명단. 반환: 주차별 buildSelection 결과
export function buildSelections({ weeks, listsOf = () => [], autoRows = [], ...rest }) {
  // 이번에 다시 선정하는 주차의 등록 전 줄은 지난 선정이므로 노출로 세지 않는다
  const starts = new Set(weeks.map((week) => week.start));
  const kept = autoRows.filter((row) => row.registered || !starts.has(row.week));
  const chosen = [], selections = [];
  for (const week of weeks) {
    const selection = buildSelection({ ...rest, week, lists: listsOf(week), autoRows: [...kept, ...chosen] });
    selections.push(selection);
    chosen.push(...selection.segments.flatMap((segment) => segment.slots.map((slot) => ({ code: slot.code, week: week.start, registered: false }))));
  }
  return selections;
}

// 주차별 선정 결과를 한 파일로 묶는다. 타이틀은 상담사마다 한 번만 쓴다(여러 주차에 나가도 같은 타이틀)
export function mergeSelections(selections) {
  if (selections.length === 1) { const { pool, ...only } = selections[0]; return only; }
  const first = selections[0], last = selections.at(-1);
  const seen = new Set();
  const titles = selections.flatMap((selection) => selection.titles).filter((title) => !seen.has(title.code) && seen.add(title.code));
  const writing = new Set(titles.filter((title) => title.action === 'write').map((title) => title.code));
  return {
    week: { start: first.week.start, end: last.week.end, source: first.week.source }, period: first.period, generatedAt: first.generatedAt,
    titlesInUse: first.titlesInUse.filter((used) => !writing.has(used.code)), titles,
    weeks: selections.map(({ pool, titles: weekTitles, titlesInUse, ...week }) => week),
    counts: { weeks: selections.length, selected: selections.reduce((sum, selection) => sum + selection.counts.selected, 0), counselors: titles.length, write: writing.size, reuse: titles.length - writing.size },
  };
}

// 사람이 읽는 선정 확인표
export function selectionPreview(selection) {
  if (selection.weeks) {
    const { week, counts } = selection;
    return [`리스트배너 일괄 선정: ${counts.weeks}개 주차(${week.start} ~ ${week.end}), 선정 ${counts.selected}자리 · 상담사 ${counts.counselors}명 · 타이틀 새로 쓰기 ${counts.write}명, 그대로 쓰기 ${counts.reuse}명`,
      ...selection.weeks.map(selectionPreview)].join('\n\n');
  }
  const { week, period, counts } = selection;
  const assigned = selection.managers.filter((manager) => manager.assigned);
  const lines = [
    `리스트배너 선정: 노출 주차 ${week.start} ~ ${week.end}${week.source ? ` (${week.source})` : ''}`,
    `후보: 관리자 목록 그린·퍼플 상담사 ${counts.counselors}명 가운데 ${counts.eligible}명(상담 실적 기간 ${period.start} ~ ${period.end}), 육성 ${counts.nurture}명`,
    `선정 ${counts.selected}명 · 담당자 ${selection.managers.length}명 가운데 ${assigned.length}명 배정 · 타이틀 새로 쓰기 ${counts.write}명, 그대로 쓰기 ${counts.reuse}명`,
  ];
  for (const segment of selection.segments) {
    lines.push(`[${segment.id}] ${segment.slots.length}/${segment.quota}명 → ${segment.displayField} 카테고리`);
    for (const slot of segment.slots) lines.push(`   ${slot.nick} · ${slot.type} · 담당자 ${slot.manager || '없음'} · ${slot.phase} · 노출 ${slot.exposures}회${slot.note ? ` · ${slot.note}` : ''}`);
    if (segment.vacancies) lines.push(`   ⚠ 결원 ${segment.vacancies}명: ${segment.vacancyReason}`);
  }
  const unassigned = selection.managers.filter((manager) => !manager.assigned);
  if (unassigned.length) lines.push('배정하지 못한 담당자:', ...unassigned.map((manager) => `- ${manager.manager}: ${manager.reason}`));
  if (selection.review.length) lines.push(`확인 대상 ${selection.review.length}건:`, ...selection.review.map((item) => `- ${item}`));
  return lines.join('\n');
}

// ── 실행 ─────────────────────────────────────────────────────────────────────
// (1~3파트) 육성상담사 관리문서를 읽는다. 반환: { 파트: 줄들 }
async function readNurtureSheets(aside, config, signal) {
  const sheets = {};
  for (const doc of config.nurture) {
    signal?.throwIfAborted();
    try { sheets[doc.part] = await aside.sheetCsv(doc.id, doc.gid); }
    catch (error) { throw fail(`${doc.part} 육성 관리문서를 읽지 못했습니다(${errorLine(error, 160)}). Aside 브라우저의 구글 로그인과 문서 권한을 확인해 주세요.`, '육성 관리문서'); }
    if (!sheets[doc.part].some((row) => clean(row?.[0]) === '상담사명')) throw fail(`${doc.part} 육성 관리문서에서 "상담사명" 머리글 줄을 찾지 못했습니다. 설정의 탭(gid)을 확인해 주세요.`, '육성 관리문서');
  }
  return sheets;
}

// 운영팀이 실제 노출 명단을 적는 기존 그린·퍼플 리스트 탭을 읽는다(설정에 없으면 빈 값). 반환: { 색: 줄들 }
async function readListTabs(aside, config, signal) {
  const tabs = {};
  for (const [color, gid] of Object.entries(config.lists?.tabs || {})) {
    signal?.throwIfAborted();
    try { tabs[color] = await aside.sheetCsv(config.lists.id, gid); }
    catch (error) { throw fail(`기존 ${color} 리스트 탭을 읽지 못했습니다(${errorLine(error, 160)}).`, '기존 리스트'); }
  }
  return tabs;
}

// 정해진 조회 절차. page: 연결 계정 브라우저의 화면, aside: 구글 시트를 읽을 Aside, output: 선정 결과를 쓸 파일(업무 폴더)
// 반환: { summary: 확인표 }. 같은 폴더에 확인표(.md)도 쓴다
export async function runListSelect({ page, aside, root, target = LIST_ADMIN_URL, request = '', output, signal = null, today = todayKst(), onProgress = () => {} }) {
  const config = loadListConfig(root);
  const weeks = listWeeks(request, today);
  const period = { start: addDays(today, 1 - ACTIVITY_DAYS), end: today };
  if (!aside?.sheetCsv) throw fail('육성 관리문서를 읽으려면 Aside가 필요합니다. Aside 앱을 설치하고 구글 계정으로 로그인해 주세요.', '육성 관리문서');

  // 어디서 시간이 걸렸는지 산출물 옆에 남긴다(느려졌을 때 원인을 찾는 자료)
  const took = [];
  let lap = Date.now(), pages = 0;
  const mark = (name) => { took.push(`- ${name}: ${((Date.now() - lap) / 1000).toFixed(1)}초`); lap = Date.now(); };

  // 시트부터 읽는다: 몇 초면 끝나므로, 로그인·탭 문제가 있으면 오래 걸리는 관리자 목록을 읽기 전에 멈춘다
  onProgress('육성 관리문서 읽는 중');
  const nurtureSheets = await readNurtureSheets(aside, config, signal);
  mark(`육성 관리문서(${config.nurture.length}개)`);
  onProgress('선정 시트의 노출 이력·타이틀 기록 읽는 중');
  const records = await readRecords(aside, config, ['history', 'titles']);
  mark('선정 시트 기록 2개 탭');
  // 실제 노출 이력: 운영팀이 기존 그린·퍼플 리스트에 적은 주차별 명단과, 선정 시트의 자동선정 이력
  const listRows = await readListTabs(aside, config, signal);
  // 주차마다 그 주차 전에 적힌 명단만 본다
  const listsOf = (week) => Object.entries(listRows).flatMap(([color, rows]) => listedWeeks(rows, week.start).map((listed) => ({ color, ...listed })));
  if (config.lists) mark(`기존 리스트 ${Object.keys(config.lists.tabs).length}개 탭(지난 주차 ${new Set(listsOf(weeks[0]).map((listed) => listed.start)).size}개)`);
  const autoRows = autoRowsOf(records.history);
  onProgress('관리자 상담사 목록 읽는 중');
  const adminRows = await readAdminRows(page, { target, period, signal, onProgress: (text) => { pages += 1; onProgress(text); } });
  mark(`관리자 상담사 목록(${pages}쪽, ${adminRows.length}명)`);
  // 관리자 목록은 한 번만 읽고, 주차가 여럿이면 앞 주차의 선정을 이어 계산한다
  const selections = buildSelections({ weeks, period, config, adminRows, nurtureSheets, today, assets: loadAssets(root), listsOf, autoRows,
    titleRecords: titleRecordsOf(records.titles) });
  const selection = mergeSelections(selections);
  const summary = selectionPreview(selection);
  mkdirSync(dirname(output), { recursive: true });
  // 후보 전체(제외 사유 포함)는 따로 둔다: 왜 뽑혔는지·안 뽑혔는지와 순환 주기를 따져 볼 때 쓴다
  const segments = listSegments({ quota: config.quota, quotas: config.quotas });
  const pools = selections.length === 1 ? { week: weeks[0], segments, candidates: selections[0].pool } : { segments, weeks: selections.map((item) => ({ week: item.week, candidates: item.pool })) };
  writeFileSync(sideFile(output, '-후보.json'), `${JSON.stringify(pools, null, 1)}\n`);
  writeFileSync(output, `${JSON.stringify({ driver: LIST_SELECT_COLLECTOR, version: 1, ...selection }, null, 1)}\n`);
  writeFileSync(sideFile(output, '-확인표.md'), `${summary}\n`);
  // 다음 단계(타이틀 작성)의 직원이 읽을 자료. 기존 문구는 읽지 못해도 선정을 막지 않는다
  let examples = [];
  if (config.examples) {
    try { examples = titleExamples(await aside.sheetCsv(config.examples.id, config.examples.gid), config.examples.column); } catch { examples = []; }
  }
  writeFileSync(materialsFile(output), `${titleMaterials(selection, examples)}\n`);
  mark('선정 계산·기존 문구 읽기');
  writeFileSync(sideFile(output, '-소요시간.md'), `${took.join('\n')}\n`);
  return { summary };
}

// ── 타이틀 단계 ──────────────────────────────────────────────────────────────
export const LIST_TITLES_CHECK = 'hongcafe-list-titles';
const materialsFile = (output) => sideFile(output, '-타이틀자료.md');

// 선정담당 직원이 타이틀을 쓸 때 읽는 자료: 새로 쓸 상담사마다 근거와 피할 이전 문구, 말투·길이를 맞출 기존 문구
export function titleMaterials(selection, examples = []) {
  const todo = selection.titles.filter((title) => title.action === 'write');
  const lines = [
    `# 리스트배너 타이틀 작성 자료 (${selection.week.start} ~ ${selection.week.end})`,
    `새로 쓸 상담사 ${todo.length}명. 그대로 쓰는 ${selection.titles.length - todo.length}명은 쓰지 않습니다.`,
    '', '## 기존 문구(말투와 길이만 참고하고 그대로 쓰지 않습니다)', ...(examples.length ? examples.map((example) => `- ${example}`) : ['- (읽지 못함)']),
    '', '## 다른 상담사가 이미 쓰고 있는 타이틀(같은 표현·같은 문장 틀을 피합니다. 6글자 넘게 같은 표현이 있으면 자동 검사에서 걸립니다)',
    ...((selection.titlesInUse || []).length ? selection.titlesInUse.map((used) => `- ${used.title}`) : ['- (없음)']),
    '', '## 새로 쓸 상담사',
  ];
  for (const title of todo) {
    const e = title.evidence;
    lines.push(`### ${title.nick} (${title.code}) · ${title.segment}`,
      e ? `- 후기 키워드: ${e.keywords.join(', ') || '없음'}` : '- 근거 자료 없음: 상담 분야만 보고 쓰고, basis에 "근거 자료 없음"이라고 적습니다.',
      ...(e ? [`- 상담분야 TOP3: ${e.fields.join(', ') || '없음'}`, `- 상담스타일 TOP3: ${e.styles.join(', ') || '없음'}`, `- 상담사 공지: ${e.notice || '없음'}`, `- 서비스 소개: ${e.intro || '없음'}`] : []),
      title.previous ? `- 이전 타이틀(이것과 다르게): ${title.previous}` : '- 이전 타이틀: 없음', '');
  }
  return lines.join('\n');
}

// 직원이 쓴 타이틀을 검사하고, 선정 결과와 합쳐 등록용 명단을 만든다.
// draftText: 직원이 쓴 JSON 글자({ titles: [{ code, title, basis }] }), selection: 선정 결과
// 반환: { issues: [고칠 점], final: 등록용 명단(문제가 남은 타이틀은 problems에 적어 둔다) }
export function finishListTitles({ draftText, selection }) {
  let drafts;
  try { drafts = JSON.parse(draftText)?.titles; } catch { drafts = null; }
  if (!Array.isArray(drafts)) return { issues: ['출력 파일은 {"titles":[{"code","title","basis"}]} 모양의 JSON이어야 합니다.'], final: null };
  const byCode = new Map(drafts.filter((draft) => draft && typeof draft.code === 'string').map((draft) => [draft.code, draft]));
  const plans = new Map(selection.titles.map((title) => [title.code, title]));
  const todo = selection.titles.filter((title) => title.action === 'write');
  const inUse = selection.titlesInUse || [];
  const checked = new Map(checkTitles({
    drafts: todo.map((title) => ({ code: title.code, nick: title.nick, title: byCode.get(title.code)?.title || '', previous: title.previous })), inUse,
  }).map((result) => [result.code, result]));
  const issues = [...checked.values()].filter((result) => result.problems.length).map((result) => `${result.nick}(${result.code}): ${result.problems.join(' ')}`);
  const extra = [...byCode.keys()].filter((code) => !plans.has(code));
  if (extra.length) issues.push(`선정되지 않은 상담사의 타이틀이 있습니다: ${extra.join(', ')}`);

  const titleOf = (code) => {
    const plan = plans.get(code);
    if (plan.action === 'reuse') return { title: plan.title, titleAction: 'reuse', basis: '기존 타이틀 유지', problems: [] };
    const result = checked.get(code);
    const basis = clean(byCode.get(code)?.basis) || (plan.evidence ? '' : '근거 자료 없음');
    return { title: result.title, titleAction: 'write', basis, problems: [...result.problems, ...(plan.evidence ? [] : [NO_EVIDENCE])] };
  };
  const titled = (week) => ({ ...week, segments: week.segments.map((segment) => ({ ...segment, slots: segment.slots.map((slot) => ({ ...slot, ...titleOf(slot.code) })) })) });
  const counts = { ...selection.counts, titleProblems: issues.length };
  let final;
  if (selection.weeks) final = { driver: LIST_TITLES_CHECK, version: 1, week: selection.week, period: selection.period, weeks: selection.weeks.map(titled), counts };
  else {
    const { segments } = titled(selection);
    final = { driver: LIST_TITLES_CHECK, version: 1, week: selection.week, period: selection.period, segments, managers: selection.managers, review: selection.review, counts };
  }
  // 배정 뒤 검토: 선정된 상담사 전체의 타이틀을 서로, 그리고 다른 상담사가 쓰는 타이틀과 대조한다
  final.titleReview = reviewTitles(weeksOf(final), inUse);
  return { issues, final };
}

// ── 배정 뒤 검토 ─────────────────────────────────────────────────────────────
const NO_EVIDENCE = '근거 자료 없음(검수 필요)';
export const REVIEW_SAME = '같은 타이틀', REVIEW_SIMILAR = '표현 겹침', REVIEW_EMPTY = '타이틀 없음', REVIEW_NO_EVIDENCE = '근거 없음';
// 선정이 끝난 명단 전체(여러 주차면 모든 주차)를 대조한다: 같은 타이틀, 6글자 넘게 같은 표현, 빈 타이틀, 근거 없이 쓴 타이틀.
// 새로 쓴 타이틀만 보는 자동 검사와 달리 그대로 쓰는 타이틀끼리도 본다. inUse: 선정되지 않은 다른 상담사가 쓰는 타이틀
// 반환: [{ kind, codes: [관련 상담사 코드], text }]
export function reviewTitles(weeks, inUse = []) {
  const people = new Map();
  for (const week of weeks) {
    for (const slot of week.segments.flatMap((segment) => segment.slots)) {
      const person = people.get(slot.code) || { code: slot.code, nick: slot.nick, title: slot.title || '', noEvidence: (slot.problems || []).includes(NO_EVIDENCE), weeks: [] };
      person.weeks.push(shortWeek(weekLabel(week.week)));
      people.set(slot.code, person);
    }
  }
  const selected = [...people.values()];
  const name = (person) => `${person.nick}(${person.code}${person.weeks ? `, ${person.weeks.join('·')} 주차` : ', 이번 선정에는 없음'})`;
  const items = selected.filter((person) => !titleKey(person.title)).map((person) => ({ kind: REVIEW_EMPTY, codes: [person.code], text: name(person) }));
  const others = inUse.filter((used) => !people.has(used.code) && titleKey(used.title));
  const titledPeople = selected.filter((person) => titleKey(person.title));
  titledPeople.forEach((person, index) => {
    for (const other of [...titledPeople.slice(index + 1), ...others]) {
      if (titleKey(person.title) === titleKey(other.title)) items.push({ kind: REVIEW_SAME, codes: [person.code, other.code], text: `${name(person)} ↔ ${name(other)}: "${person.title}"` });
      else {
        const phrase = sharedPhrase(person.title, other.title);
        if (phrase.length >= TITLE_SHARED_LENGTH) items.push({ kind: REVIEW_SIMILAR, codes: [person.code, other.code], text: `${name(person)} "${person.title}" ↔ ${name(other)} "${other.title}" (겹친 표현 "${phrase}")` });
      }
    }
  });
  items.push(...selected.filter((person) => person.noEvidence).map((person) => ({ kind: REVIEW_NO_EVIDENCE, codes: [person.code], text: `${name(person)} "${person.title}"` })));
  return items;
}
const reviewLines = (final) => {
  const items = final.titleReview || [];
  const people = new Set(weeksOf(final).flatMap((week) => week.segments.flatMap((segment) => segment.slots.map((slot) => slot.code)))).size;
  const count = (kind) => items.filter((item) => item.kind === kind).length;
  return [`배정 후 검토(선정 상담사 ${people}명의 타이틀 전체 대조): 같은 타이틀 ${count(REVIEW_SAME)}건, 표현 겹침 ${count(REVIEW_SIMILAR)}건, 타이틀 없음 ${count(REVIEW_EMPTY)}건, 근거 없음 ${count(REVIEW_NO_EVIDENCE)}명`,
    ...items.map((item) => `- ${item.kind}: ${item.text}`)];
};

// 등록용 명단의 확인표(대표 검토용)
export function titledPreview(final) {
  const lines = [final.weeks ? `리스트배너 선정 명단과 타이틀: ${final.weeks.length}개 주차(${final.week.start} ~ ${final.week.end})` : `리스트배너 선정 명단과 타이틀: 노출 주차 ${final.week.start} ~ ${final.week.end}`];
  for (const week of weeksOf(final)) {
    if (final.weeks) lines.push('', `■ 노출 주차 ${week.week.start} ~ ${week.week.end}`);
    for (const segment of week.segments) {
      lines.push(`[${segment.id}] ${segment.slots.length}/${segment.quota}명 → ${segment.displayField} 카테고리`);
      for (const slot of segment.slots) {
        const kept = slot.titleAction === 'reuse' ? ' (기존 유지)' : '';
        const warned = slot.problems.length ? ` ⚠ ${slot.problems.join(' ')}` : '';
        lines.push(`   ${slot.nick} · ${slot.type} · 담당자 ${slot.manager || '없음'} — ${slot.title || '(타이틀 없음)'}${kept}${warned}`);
      }
      if (segment.vacancies) lines.push(`   ⚠ 결원 ${segment.vacancies}명: ${segment.vacancyReason}`);
    }
    if (week.review.length) lines.push(`확인 대상 ${week.review.length}건:`, ...week.review.map((item) => `- ${item}`));
  }
  lines.push('', ...reviewLines(final));
  return lines.join('\n');
}

// 타이틀 단계의 정해진 검사. output: 직원이 쓴 타이틀 파일(통과하면 같은 자리에 등록용 명단으로 바꿔 쓴다), inputs: 단계 입력(선정 결과 파일이 들어 있다)
// keep가 아니면 문제가 있을 때 파일을 바꾸지 않고 고칠 점만 돌려준다(직원이 한 번 다시 쓴다).
// keep이면 남은 문제를 명단의 problems에 적고 넘어간다(대표 검토에서 본다). 반환: { issues, summary }
export function checkListTitles({ root, output, inputs = [], keep = false }) {
  const selectionFile = inputs.map((input) => (existsSync(input) ? input : join(root, input))).find((file) => readJson(file, null)?.driver === LIST_SELECT_COLLECTOR);
  if (!selectionFile) return { issues: ['입력에서 리스트배너 선정 결과 파일을 찾지 못했습니다.'], summary: '' };
  let draftText = '';
  try { draftText = readFileSync(output, 'utf8'); } catch { return { issues: ['타이틀 파일이 없습니다.'], summary: '' }; }
  // 이미 등록용 명단으로 바꿔 쓴 파일이면 다시 검사하지 않는다
  const existing = readJson(output, null);
  if (existing?.driver === LIST_TITLES_CHECK) return { issues: [], summary: titledPreview(existing) };
  const { issues, final } = finishListTitles({ draftText, selection: readJson(selectionFile, null) });
  if (!final || (issues.length && !keep)) return { issues, summary: '' };
  writeFileSync(output, `${JSON.stringify(final, null, 1)}\n`);
  const summary = titledPreview(final);
  writeFileSync(sideFile(output, '-확인표.md'), `${summary}\n`);
  return { issues: [], summary };
}

// ── 선정 시트 기록 ───────────────────────────────────────────────────────────
// 선정 시트의 세 탭. 탭마다 첫 줄이 머리글이고, 기록은 탭 전체를 다시 써서 맞춘다(줄을 지우는 대신 빈 줄로 덮는다)
//   자동선정 이력: 주차 × 상담사 한 줄. "등록 결과"가 "등록 완료"로 시작하는 줄만 노출 횟수로 센다
//   타이틀 관리: 상담사 한 줄(현재·이전 타이틀, 최근 생성일, 다음 갱신일)
//   자동선정 확인사항: 결원·담당자 미배정·확인 대상·타이틀 검수(오류 기록처럼 따로 둔다)
export const LIST_RECORD = 'hongcafe-list-record';
export const HISTORY_HEADER = ['주차', '구간', '노출 카테고리', '상담사 코드', '예명', '담당자', '선정 유형', '배정 단계', '노출 횟수', '타이틀', '비고', '등록 결과', '기록일'];
export const TITLES_HEADER = ['상담사 코드', '예명', '현재 타이틀', '이전 타이틀', '작성 근거', '최근 생성일', '다음 갱신일', '검수 상태'];
export const NOTES_HEADER = ['주차', '종류', '내용', '기록일'];
export const REGISTERED = '등록 완료';
const CHECK_PASSED = '자동 검사 통과', CHECK_NEEDED = '검수 필요';

export const weekLabel = (week) => `${week.start}~${week.end}`;
// 시트가 날짜로 바꿔 보여 주는 값("2026. 12. 7", "2026/12/7")을 YYYY-MM-DD로 되돌린다
export function sheetDate(value) {
  const parts = clean(value).match(/^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?$/);
  return parts ? ymd(parts[1], parts[2], parts[3]) : clean(value);
}
// 머리글 줄 아래의 자료 줄을 { 머리글: 값 }으로. 머리글이 다르면 탭이 바뀐 것이므로 멈춘다
function tableRows(rows, header, name) {
  const head = (rows[0] || []).map(clean);
  if (!head.some(Boolean)) return [];
  const missing = header.filter((column) => !head.includes(column));
  if (missing.length) throw fail(`선정 시트 "${name}" 탭의 머리글이 다릅니다(없는 열: ${missing.join(', ')}). 탭을 확인해 주세요.`, '선정 시트');
  return rows.slice(1).filter((row) => row.some((cell) => clean(cell))).map((row) => Object.fromEntries(header.map((column) => [column, clean(row[head.indexOf(column)])])));
}

// 세 탭을 읽는다(only: 읽을 탭만, 나머지는 빈 기록). 기록할 곳이 설정에 없으면 빈 기록으로 본다
export async function readRecords(aside, config, only = ['history', 'titles', 'notes']) {
  if (!config.record) return { history: [], titles: [], notes: [] };
  const read = async (key, header, name) => {
    if (!only.includes(key)) return [];
    try { return tableRows(await aside.sheetCsv(config.record.id, config.record.tabs[key]), header, name); }
    catch (error) { if (error instanceof BannerError) throw error; throw fail(`선정 시트 "${name}" 탭을 읽지 못했습니다(${errorLine(error, 160)}).`, '선정 시트'); }
  };
  return { history: await read('history', HISTORY_HEADER, '자동선정 이력'), titles: await read('titles', TITLES_HEADER, '타이틀 관리'), notes: await read('notes', NOTES_HEADER, '자동선정 확인사항') };
}
// 자동선정 이력의 줄. 반환: [{ code, week: 주차 시작일, registered: 등록을 마친 줄인지 }]
const autoRowsOf = (historyRows) => historyRows.map((row) => ({ code: row['상담사 코드'], week: row.주차.split('~')[0], registered: row['등록 결과'].startsWith(REGISTERED) }));
// 타이틀 관리 기록. 반환: [{ code, nick, title, previous, createdAt }]
export const titleRecordsOf = (titleRows) => titleRows.filter((row) => row['상담사 코드']).map((row) => ({ code: row['상담사 코드'], nick: row.예명, title: row['현재 타이틀'], previous: row['이전 타이틀'], createdAt: sheetDate(row['최근 생성일']) }));

// 관리자 화면 등록을 마친 구간의 이력 줄에 "등록 완료 <날짜>"를 적는다(다음 선정이 이 줄을 실제 노출로 센다). 탭 전체를 다시 쓴다.
// keys: [{ week: '시작일~종료일', segment: 구간 }]. 반환: 이번에 적은 줄 수
export async function markRegistered(aside, config, keys, today) {
  if (!config.record) throw fail('설정에 기록할 선정 시트 탭(record)이 없습니다.', '선정 시트');
  const { id, tabs } = config.record;
  const rows = await aside.sheetCsv(id, tabs.history);
  const head = (rows[0] || []).map(clean);
  const [week, segment, result] = ['주차', '구간', '등록 결과'].map((name) => head.indexOf(name));
  if (week < 0 || segment < 0 || result < 0) throw fail('선정 시트 "자동선정 이력" 탭의 머리글이 다릅니다(주차·구간·등록 결과).', '선정 시트');
  const wanted = new Set(keys.map((key) => `${key.week}|${key.segment}`));
  let marked = 0;
  const next = rows.map((row, index) => {
    const cells = head.map((_, col) => sheetText(row[col]));
    if (!index || !wanted.has(`${clean(row[week])}|${clean(row[segment])}`) || clean(row[result]).startsWith(REGISTERED)) return cells;
    marked += 1;
    cells[result] = `${REGISTERED} ${today}`;
    return cells;
  });
  if (marked) await aside.sheetWrite(id, tabs.history, next);
  return marked;
}

// 등록용 명단(final)과 지금 탭 내용으로, 탭에 다시 쓸 줄을 만든다(화면을 건드리지 않는다).
// 같은 주차를 다시 선정하면 그 주차의 아직 등록하지 않은 줄을 새 명단으로 바꾸고, 이미 등록을 마친 줄은 그대로 둔다
export function buildRecord({ final, records, today }) {
  let history = records.history, notes = records.notes;
  const titles = new Map(records.titles.filter((row) => row['상담사 코드']).map((row) => [row['상담사 코드'], row]));
  const written = new Set(), perWeek = [];
  // 여러 주차를 한 번에 선정한 명단이면 주차마다 같은 방식으로 이어서 기록한다
  for (const part of weeksOf(final)) {
    const week = weekLabel(part.week);
    const slots = part.segments.flatMap((segment) => segment.slots.map((slot) => ({ segment, slot })));
    const registered = history.filter((row) => row.주차 === week && row['등록 결과']);
    const done = new Set(registered.map((row) => `${row.구간}|${row['상담사 코드']}`));
    const fresh = slots.filter(({ segment, slot }) => !done.has(`${segment.id}|${slot.code}`)).map(({ segment, slot }) => ({
      주차: week, 구간: segment.id, '노출 카테고리': `${segment.channel}${segment.displayField}`, '상담사 코드': slot.code, 예명: slot.nick, 담당자: slot.manager,
      '선정 유형': slot.type, '배정 단계': slot.phase, '노출 횟수': String(slot.exposures), 타이틀: slot.title, 비고: [slot.note, ...slot.problems].filter(Boolean).join(' / '), '등록 결과': '', 기록일: today,
    }));
    history = [...history.filter((row) => row.주차 !== week), ...registered, ...fresh];

    // 타이틀 관리: 새로 쓴 타이틀만 바꾼다(현재 → 이전, 생성일은 오늘, 다음 갱신일은 6개월 뒤). 그대로 쓴 타이틀은 건드리지 않는다
    for (const { slot } of slots) {
      if (slot.titleAction !== 'write' || !slot.title || written.has(slot.code)) continue;
      const old = titles.get(slot.code);
      // 같은 날 다시 기록하면 이전 타이틀을 한 번 더 밀어내지 않는다
      const sameDay = old && sheetDate(old['최근 생성일']) === today;
      titles.set(slot.code, { '상담사 코드': slot.code, 예명: slot.nick, '현재 타이틀': slot.title, '이전 타이틀': sameDay ? old['이전 타이틀'] : old?.['현재 타이틀'] || '',
        '작성 근거': slot.basis, '최근 생성일': today, '다음 갱신일': addMonths(today, TITLE_RENEW_MONTHS), '검수 상태': slot.problems.length ? `${CHECK_NEEDED}: ${slot.problems.join(' ')}` : CHECK_PASSED });
      written.add(slot.code);
    }

    const note = (kind, text) => ({ 주차: week, 종류: kind, 내용: text, 기록일: today });
    const codes = new Set(slots.map(({ slot }) => slot.code));
    const weekNotes = [
      ...part.segments.filter((segment) => segment.vacancies).map((segment) => note('결원', `${segment.id}: ${segment.vacancies}명. ${segment.vacancyReason}`)),
      ...part.managers.filter((manager) => !manager.assigned).map((manager) => note('담당자 미배정', `${manager.manager}: ${manager.reason}`)),
      ...slots.filter(({ slot }) => slot.problems.length).map(({ segment, slot }) => note('타이틀 검수', `${slot.nick}(${slot.code}, ${segment.id}) "${slot.title}": ${slot.problems.join(' ')}`)),
      // 배정 뒤 검토에서 나온 겹침(이 주차 상담사가 걸린 것). 근거 없음은 위 "타이틀 검수" 줄에 이미 있다
      ...(final.titleReview || []).filter((item) => item.kind !== REVIEW_NO_EVIDENCE && item.codes.some((code) => codes.has(code))).map((item) => note('배정 후 검토', `${item.kind}: ${item.text}`)),
      // 타이틀 근거가 없는 상담사는 위 "타이틀 검수" 줄에 이미 있으므로 두 번 적지 않는다
      ...part.review.filter((item) => !item.startsWith('타이틀 근거 자료')).map((item) => note('확인 대상', item)),
    ];
    notes = [...notes.filter((row) => row.주차 !== week), ...weekNotes];
    perWeek.push({ week, history: fresh.length, kept: registered.length, notes: weekNotes.length });
  }
  const sum = (key) => perWeek.reduce((total, week) => total + week[key], 0);
  const matrix = (header, rows, before) => [header, ...padRows(rows.map((row) => header.map((column) => sheetText(row[column]))), before, header.map(() => ''))];
  return {
    history: matrix(HISTORY_HEADER, history, records.history.length), titles: matrix(TITLES_HEADER, [...titles.values()], records.titles.length), notes: matrix(NOTES_HEADER, notes, records.notes.length),
    counts: { week: perWeek.map((week) => week.week).join(', '), weeks: perWeek.map((week) => week.week), history: sum('history'), kept: sum('kept'), titles: written.size, titleTotal: titles.size, notes: sum('notes') },
  };
}

// 구간 수(그린·퍼플 × 전화·채팅 × 타로·사주·신점)와 한 주의 기본 선정 인원
const SEGMENT_COUNT = COLORS.length * CHANNELS.length * FIELDS.length, WEEKLY_QUOTA = DEFAULT_QUOTA * SEGMENT_COUNT;
// 선정 시트의 "자동선정 규칙" 탭에 적는 규칙(코드와 같은 내용을 담당자가 읽는 말로). 설정의 record.tabs.rules가 있으면 기록할 때마다 다시 쓴다.
// 묶음마다 [구분, 규칙, 비고] 줄을 둔다. 칸 안의 줄바꿈(\n)은 시트에서도 줄바꿈이다
const ruleSections = () => [
  ['1. 대상 주차와 구간', [
    ['대상 주차', '지시에 기간이 있으면 그 주차, 없으면 다음 주 월요일~일요일\n기간이 한 주를 넘으면 그 기간의 주차를 한 번에 선정한다', `예: "12.14~12.20", "12.14~12월 말", "12월 한 달"\n한 번에 ${LIST_WEEKS_MAX}주까지. 앞 주차의 선정을 뒤 주차의 노출 이력으로 이어 계산`],
    ['구간', `그린·퍼플 × 전화·채팅 × 타로·사주·신점 = ${SEGMENT_COUNT}개 구간\n구간마다 ${DEFAULT_QUOTA}명, 한 주에 ${WEEKLY_QUOTA}명`, '정원은 설정에서 구간별로 바꿀 수 있음'],
    ['노출 카테고리', FIELDS.map((field) => `${field} 상담사 → ${DISPLAY_FIELD[field]} 카테고리`).join('\n'), '등록할 때 노출 위치로 들어감\n예: 그린 전화 타로 상담사 → 전화신점 그린'],
  ]],
  ['2. 후보', [
    ['후보 자료', '관리자 화면 상담사 목록의 그린·퍼플 상담사 전체', '선정할 때마다 새로 읽음(여러 주차도 한 번만 읽음)'],
    ['후보 조건', `① 그린·퍼플 단계가 있음\n② 상담 분야가 타로·사주·신점\n③ 전화·채팅 상담을 제공\n④ 최근 ${ACTIVITY_DAYS}일에 그 상담 방식의 실적이 1건 이상`, '전화 실적만 있으면 전화 구간에만, 채팅 실적만 있으면 채팅 구간에만 들어감\n단계(육성·0~6단계)로는 거르지 않음'],
    ['한 상담사 한 구간', '한 주차에 한 상담사는 한 구간에만 넣는다', '여러 구간에 해당하면 후보가 적은 구간에 남김'],
    ['육성 상담사', '(1~3파트) 육성상담사 관리문서의 관리종료 예정일이 대상 주차 시작일과 같거나 이후면 육성', '중도 종료는 육성으로 보지 않음\n관리자 명단에 없는 상담사는 블라인드로 보고 넘어감(진행 중인데 없을 때만 확인사항에 적음)'],
    ['노출 이력', '기존 그린·퍼플 리스트 탭에 적힌 지난 주차 명단 전체를 실제 노출로 센다\n리스트에 아직 없는 주차는 자동선정 이력을 노출로 본다', '리스트에 그 주차가 적혀 있으면 리스트가 기준(등록 완료로 표시한 자동선정 줄은 함께 셈)'],
    ['활동명이 같은 상담사', '아이템이 등록된 상담사끼리만 비교한다\n선정된 상담사와 활동명이 같은 상담사가 있으면 확인사항에 코드·담당자를 적는다', '아이템 등록 = 관리자 목록에 상담 분야와 제공 서비스가 있음\n활동명이 같으면 공개 프로필이 있는 상담사를 고름'],
  ]],
  ['3. 선정 순서 (위에서부터 차례로 적용)', [
    ['① 직전 주차 쉼', '직전 주차에 나간 상담사는 쉰다(두 주 연속 노출 방지). 육성 상담사도 같다', '다른 후보가 모자라 자리가 빌 때만 맨 마지막 순서로 넣고 비고에 사유를 적음'],
    ['② 육성 먼저', `육성 상담사는 육성 기간(관리종료 예정일까지, 예: 3개월) 동안 한 달(${NURTURE_EVERY_WEEKS}주)에 한 번은 먼저 넣는다`, `노출된 적이 없거나 마지막 노출이 ${NURTURE_EVERY_WEEKS}주 전이면 해당\n정원에 밀려 빠지면 확인사항에 적고 다음 주차에 먼저 넣음`],
    ['③ 노출 횟수', '지금까지 노출 횟수가 적은 상담사 먼저', '구간의 후보가 한 번씩 다 나간 뒤에야 같은 상담사가 다시 나감'],
    ['④ 단계', '노출 횟수가 같으면 육성 → 파트너 6단계 → 5 → 4 → 3 → 2 → 1단계 → 0단계', ''],
    ['⑤ 마지막 노출', '그래도 같으면 마지막 노출이 오래된 상담사 → 상담사 코드 순', '다시 돌려도 같은 결과가 나옴'],
  ]],
  ['4. 자리 배정', [
    ['담당자별 배정', '담당자마다 소속 상담사 가운데 위 순서가 가장 앞선 한 명을 먼저 넣는다\n남는 자리는 구간별 전체 후보에서 같은 순서로 채운다', '직전 주차에 나간 상담사는 담당자별 배정에 넣지 않음'],
    ['사주 채팅 구간', '그린·퍼플 채팅 사주는 채팅 상담사가 적어 반복·연속 노출을 허용한다\n① 채팅 상담사를 (직전 주차에 나간 상담사까지) 모두 넣는다\n② 그래도 자리가 비면 사주 전화 상담사로 채운다', '비고에 연속 배정·보충 사유를 적음'],
  ]],
  ['5. 타이틀', [
    ['타이틀 작성', `새로 선정된 상담사는 상담사 데이터(후기 키워드·상담분야·상담스타일·공지·서비스 소개)를 근거로 한 줄 타이틀을 쓴다\n쓴 타이틀은 ${TITLE_RENEW_MONTHS}개월 동안 그대로 쓰고, ${TITLE_RENEW_MONTHS}개월이 지나면 이전 문구와 다르게 새로 쓴다`, `${TITLE_MIN_LENGTH}~${TITLE_MAX_LENGTH}자(15~30자 안팎)\n적중·결과 보장 표현, 접속 시간, 휴무일은 쓰지 않음\n여러 주차에 나가도 타이틀은 하나`],
    ['타이틀 검수', '근거 자료가 없는 상담사는 상담 분야만 보고 쓰고 "검수 필요"로 표시한다', '타이틀 관리 탭의 검수 상태, 자동선정 확인사항 탭에 기록'],
    ['배정 후 검토', `배정이 끝나면 선정된 상담사 전체의 타이틀을 서로, 그리고 다른 상담사가 쓰는 타이틀과 대조한다\n확인하는 것: 같은 타이틀, ${TITLE_SHARED_LENGTH}글자 넘게 같은 표현, 빈 타이틀, 근거 없이 쓴 타이틀`, '결과는 확인표와 자동선정 확인사항 탭("배정 후 검토")에 기록'],
  ]],
  ['6. 기록과 등록', [
    ['기록하는 탭', '자동선정 이력(주차×상담사)\n타이틀 관리(상담사별 현재·이전 타이틀)\n자동선정 확인사항\n자동선정 그린·퍼플(담당자용 표)', '같은 주차를 다시 선정하면 등록 전인 줄은 새 명단으로 바뀌고, 등록 결과가 적힌 줄은 그대로 둠'],
    ['등록', '관리자 화면 광고 등록은 선정과 별도로 지시하며 한 주차씩 한다\n자동선정 이력 탭의 그 주차 명단·타이틀을 구간마다 배너 하나로 올린다', '지시 예: "12.14~12.20 리스트배너 등록해줘"\n선정만으로는 관리자 화면에 아무것도 올리지 않음\n그룹명 예: "12월 14일 그린 전 단계 전화 상담사 (타로 상담사 5명 > 신점 카테고리)"'],
    ['등록 전 확인', '등록 전에 이력 탭을 읽어 확인표를 만든다\n아래에 해당하는 배너는 보류한다\n· 구간의 상담사 수가 정원과 다름\n· 상담사 코드나 타이틀이 비어 있음\n· 같은 상담사가 두 번 있음\n확인 뒤 명단·타이틀이 바뀌었으면 등록하지 않는다', '상담사는 예명으로 검색하되 상담사 코드로 고름\n저장 전에 입력값과 화면 값을 대조'],
    ['중복 등록 방지', '같은 기간·같은 노출 위치의 배너가 관리자 목록에 이미 있으면 새로 만들지 않는다\n이력에 등록 완료로 적힌 구간도 건너뛴다', '사람이 먼저 등록한 배너도 같은 자리면 만들지 않음'],
    ['등록 결과', `등록을 마치고 목록에서 반영을 확인하면 자동선정 이력의 "등록 결과"에 "${REGISTERED} <날짜>"를 적는다`, '다음 선정이 이 줄을 실제 노출로 셈'],
  ]],
];
// 탭에 쓰는 줄: { kind: 제목·요약·머리글·묶음·규칙·빈 줄, cells: [구분, 규칙, 비고] }
const RULES_SUMMARY = `한눈에 보기: 매주 ${WEEKLY_QUOTA}명(${SEGMENT_COUNT}개 구간 × ${DEFAULT_QUOTA}명) · 직전 주차 노출자는 쉼 → 육성은 ${NURTURE_EVERY_WEEKS}주에 한 번 먼저 → 노출 적은 순 → 단계 높은 순 → 마지막 노출 오래된 순`;
const ruleLines = (today) => [
  { kind: 'title', cells: ['리스트배너 자동선정 규칙', '', `${today} 기준`] },
  { kind: 'summary', cells: [RULES_SUMMARY, '', ''] },
  { kind: 'blank', cells: ['', '', ''] },
  { kind: 'head', cells: ['구분', '규칙', '비고'] },
  ...ruleSections().flatMap(([title, rows]) => [{ kind: 'section', cells: [title, '', ''] }, ...rows.map((cells) => ({ kind: 'rule', cells }))]),
];
export const listRules = (today) => ruleLines(today).map((line) => line.cells);

// 규칙 탭에 서식(제목 띠·묶음 띠·구분 칸 강조·줄바꿈)과 함께 붙여 넣을 HTML. 칸을 합치지 않는다(다시 쓸 때 줄이 밀려도 합친 칸이 남지 않게).
// 제목·요약·묶음 줄의 글은 줄바꿈 없이 옆의 빈 칸으로 넘쳐 보이게 둔다. before: 지금 탭의 줄 수(남는 줄은 빈 줄로 덮는다)
const RULE_STYLE = {
  title: ['background-color:#3D4F63;color:#ffffff;font-size:14pt;font-weight:bold;', 'background-color:#3D4F63;color:#ffffff;', 'background-color:#3D4F63;color:#ffffff;text-align:right;'],
  summary: Array(3).fill('background-color:#F3F6F9;color:#3D4F63;'),
  blank: Array(3).fill('background-color:#ffffff;'),
  head: Array(3).fill('background-color:#D9D9D9;font-weight:bold;text-align:center;border:1px solid #B7B7B7;'),
  section: Array(3).fill('background-color:#DDE6F0;font-weight:bold;'),
  rule: ['background-color:#F3F3F3;font-weight:bold;border:1px solid #D9D9D9;', 'background-color:#ffffff;border:1px solid #D9D9D9;', 'background-color:#ffffff;color:#666666;border:1px solid #D9D9D9;'],
};
const RULE_WRAP = 'wrap-strategy:4;white-space:normal;word-wrap:break-word;';
export function buildRulesHtml(today, before = 0) {
  const escape = (value) => sheetText(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])).replace(/\n/g, '<br>');
  const base = 'font-family:Arial;font-size:10pt;color:#000000;font-weight:normal;text-align:left;vertical-align:top;';
  const row = (kind, cells) => `<tr>${cells.map((value, index) => `<td style="${base}${['rule', 'head'].includes(kind) ? RULE_WRAP : ''}${RULE_STYLE[kind][index]}">${escape(value)}</td>`).join('')}</tr>`;
  const lines = ruleLines(today);
  return `<table>${lines.map((line) => row(line.kind, line.cells)).join('')}${row('blank', ['', '', '']).repeat(Math.max(0, before - lines.length))}</table>`;
}
// 규칙 탭을 지금 규칙으로 다시 쓴다. 서식 붙여넣기를 못 하는 Aside면 글자만(칸 안의 줄바꿈은 빈칸으로)
export async function writeRulesTab(aside, id, gid, today = todayKst()) {
  const before = (await aside.sheetCsv(id, gid)).length;
  if (aside.sheetWriteHtml) return aside.sheetWriteHtml(id, gid, buildRulesHtml(today, before));
  return aside.sheetWrite(id, gid, padRows(listRules(today).map((cells) => cells.map((value) => value.replace(/\n/g, ' '))), before, ['', '', '']));
}

// 담당자가 보는 표: 이력을 기존 그린·퍼플 리스트와 같은 모양으로 펼친다(보기 전용, 이력에서 매번 다시 만든다).
// 가로로 4주(주차마다 예명·타이틀 두 칸), 세로로 전화타로·전화사주·전화신점·채팅타로·채팅사주·채팅신점. 4주가 차면 아래에 다음 표를 잇는다
const VIEW_WEEKS = 4, VIEW_ROWS = 5;
export const shortWeek = (week) => week.split('~').map((date) => date.split('-').slice(1).map(Number).join('.')).join('~');
// 줄마다 { cells, fill: 색을 칠하는 줄인지, span: 첫 칸(구간 이름)을 아래로 합칠 줄 수 }. 기존 리스트처럼 날짜 줄과 타로·신점 구간에 색을 칠하고 사주 구간은 비운다
function viewLayout(historyRows) {
  const weeks = [...new Set(historyRows.map((row) => row.주차).filter(Boolean))].sort();
  const blank = () => ({ cells: Array(1 + VIEW_WEEKS * 2).fill(''), fill: false, span: 0 });
  return Object.fromEntries(COLORS.map((color) => {
    const lines = [];
    for (let at = 0; at < weeks.length; at += VIEW_WEEKS) {
      const block = Array.from({ length: VIEW_WEEKS }, (_, i) => weeks[at + i] || '');
      if (lines.length) lines.push(blank());
      lines.push({ cells: ['날짜', ...block.flatMap((week) => [week ? shortWeek(week) : '', week ? '타이틀' : ''])], fill: true, span: 0 });
      for (const channel of CHANNELS) {
        FIELDS.forEach((field, index) => {
          const cells = block.map((week) => historyRows.filter((row) => row.주차 === week && row.구간 === `${color}-${channel}-${field}`));
          const height = Math.max(VIEW_ROWS, ...cells.map((rows) => rows.length));
          for (let line = 0; line < height; line++) lines.push({ cells: [line ? '' : `${channel}${field}`, ...cells.flatMap((rows) => [rows[line]?.예명 || '', rows[line]?.타이틀 || ''])], fill: index % 2 === 0, span: line ? -1 : height });
        });
        lines.push(blank());
      }
    }
    return [color, lines];
  }));
}
export const buildViews = (historyRows) => Object.fromEntries(Object.entries(viewLayout(historyRows)).map(([color, lines]) => [color, lines.map((line) => line.cells)]));

// 담당자용 표를 기존 그린·퍼플 리스트의 서식(구간 색 띠, 구간 이름 칸 합치기·가운데 맞춤)으로 붙여 넣을 HTML. before: 지금 탭의 줄 수(남는 줄은 빈 줄로 덮는다)
export const VIEW_FILL = { 그린: '#D9EAD3', 퍼플: '#D9D2E9' };
export function buildViewHtml(historyRows, color, before = 0) {
  const lines = viewLayout(historyRows)[color] || [];
  if (!lines.length) return '';
  const escape = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const text = (value) => escape(sheetText(value));
  const font = 'font-family:Arial;font-size:10pt;color:#000000;';
  const cell = (value, background) => `<td style="${font}background-color:${background};">${text(value)}</td>`;
  const width = lines[0].cells.length;
  const body = lines.map((line) => {
    const background = line.fill ? VIEW_FILL[color] : '#ffffff';
    // 첫 칸: 구간 이름은 아래 줄까지 합쳐 가운데에, 날짜·빈 줄은 한 칸
    const first = line.span > 0 ? `<td rowspan="${line.span}" style="${font}background-color:#ffffff;text-align:center;vertical-align:middle;">${text(line.cells[0])}</td>`
      : line.span < 0 ? '' : cell(line.cells[0], '#ffffff');
    return `<tr>${first}${line.cells.slice(1).map((value) => cell(value, background)).join('')}</tr>`;
  });
  const empty = `<tr>${Array.from({ length: width }, () => cell('', '#ffffff')).join('')}</tr>`;
  return `<table>${body.join('')}${empty.repeat(Math.max(0, before - lines.length))}</table>`;
}

// 정해진 기록 절차: 등록용 명단을 선정 시트의 세 탭에 기록하고, 다시 읽어 줄 수를 확인한다.
// inputs: 단계 입력(등록용 명단 파일이 들어 있다), output: 기록 결과를 쓸 파일. 반환: { summary }
export async function runListRecord({ aside, root, inputs = [], output, today = todayKst() }) {
  const config = loadListConfig(root);
  if (!config.record) throw fail('설정에 기록할 선정 시트 탭(record: { id, tabs: { history, titles, notes } })이 없습니다.', '선정 시트');
  if (!aside?.sheetWrite) throw fail('선정 시트에 기록하려면 Aside가 필요합니다. Aside 앱을 설치하고 구글 계정으로 로그인해 주세요.', '선정 시트');
  const final = inputs.map((input) => readJson(existsSync(input) ? input : join(root, input), null)).find((data) => data?.driver === LIST_TITLES_CHECK);
  if (!final) throw fail('입력에서 리스트배너 명단 파일을 찾지 못했습니다.', '선정 시트');
  const record = buildRecord({ final, records: await readRecords(aside, config), today });
  const { id, tabs } = config.record;
  for (const [key, name] of [['history', '자동선정 이력'], ['titles', '타이틀 관리'], ['notes', '자동선정 확인사항']]) {
    try { await aside.sheetWrite(id, tabs[key], record[key]); }
    catch (error) { throw fail(`선정 시트 "${name}" 탭에 쓰지 못했습니다(${errorLine(error, 160)}). 앞의 탭까지만 기록됐을 수 있으니 시트를 확인한 뒤 다시 실행해 주세요.`, '선정 시트'); }
  }
  // 다시 읽어 이번 주차 줄 수가 쓴 것과 같은지 본다
  const after = await readRecords(aside, config, ['history']);
  const listed = after.history.filter((row) => record.counts.weeks.includes(row.주차)).length;
  const wanted = record.counts.history + record.counts.kept;
  if (listed !== wanted) throw fail(`선정 시트 "자동선정 이력" 탭에 이번 주차가 ${listed}줄 있습니다(기록한 것은 ${wanted}줄). 시트를 확인해 주세요.`, '선정 시트');
  // 규칙 탭이 설정에 있으면 지금 규칙으로 다시 쓴다(실패해도 기록은 끝난 것이므로 알리기만 한다)
  let rulesNote = '';
  if (config.record.tabs.rules) {
    try {
      await writeRulesTab(aside, id, config.record.tabs.rules, today);
      rulesNote = '- 자동선정 규칙 탭: 지금 규칙으로 다시 씀';
    } catch (error) { rulesNote = `- 자동선정 규칙 탭: 쓰지 못함(${errorLine(error, 120)})`; }
  }
  // 담당자가 보는 표를 방금 다시 읽은 이력으로 새로 쓴다. 전보다 줄이 줄면 빈 줄로 덮는다
  const views = buildViews(after.history);
  const viewed = [];
  for (const [color, gid] of Object.entries(config.record.views)) {
    try {
      if (!views[color].length) continue;
      const before = (await aside.sheetCsv(id, gid)).length;
      const blank = views[color][0].map(() => '');
      // 기존 그린·퍼플 리스트와 같은 서식으로 붙여 넣는다(서식 붙여넣기를 못 하는 Aside면 글자만)
      if (aside.sheetWriteHtml) await aside.sheetWriteHtml(id, gid, buildViewHtml(after.history, color, before));
      else await aside.sheetWrite(id, gid, padRows(views[color], before, blank));
      viewed.push(color);
    } catch (error) { throw fail(`이력은 기록했지만 담당자용 "자동선정 ${color}" 탭을 쓰지 못했습니다(${errorLine(error, 160)}). 다시 실행하면 이력에서 다시 만듭니다.`, '선정 시트'); }
  }
  const summary = [
    `선정 시트 기록 완료: 주차 ${record.counts.week}`,
    `- 자동선정 이력: ${record.counts.history}줄 기록${record.counts.kept ? `(이미 등록을 마친 ${record.counts.kept}줄은 그대로 둠)` : ''}`,
    `- 타이틀 관리: 새 타이틀 ${record.counts.titles}건 반영(전체 ${record.counts.titleTotal}명)`,
    `- 자동선정 확인사항: ${record.counts.notes}건`,
    ...(viewed.length ? [`- 담당자용 표: ${viewed.map((color) => `자동선정 ${color}`).join(', ')} 탭을 이력에서 다시 만듦`] : []),
    ...(rulesNote ? [rulesNote] : []),
    ...(final.titleReview ? [`- ${reviewLines(final)[0]}`] : []),
    `- 시트: https://docs.google.com/spreadsheets/d/${id}/edit#gid=${tabs.history}`,
  ].join('\n');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${summary}\n`);
  return { summary };
}
