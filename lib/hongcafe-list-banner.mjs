// 홍카페 관리자 「리스트배너」 등록(AI 없이 정해진 순서로 입력·저장·확인).
// 선정(lib/hongcafe-list.mjs)이 선정 시트의 "자동선정 이력" 탭에 적어 둔 주차별 명단을 관리자 화면(/management/CalleeBanner)에 올린다.
//   1) readListBannerInputs: 이력 탭에서 대상 주차의 줄을 읽어 배너별(주차 × 구간) 확정 입력값을 만든다. 엑셀·이미지는 없다.
//   2) registerListBanners: 등록 대상 배너를 하나씩 등록 화면에 입력(그룹명·노출 위치·상담사·타이틀·날짜) → 대조 → 저장하고 목록에서 반영을 확인한 뒤,
//      이력 탭의 "등록 결과"에 "등록 완료 <날짜>"를 적는다(다음 선정이 이 줄을 실제 노출로 센다).
// 상담사는 예명으로 검색하되 상담사 코드로 고르므로 동명이인을 묻지 않는다. 저장 전에는 관리자에 아무것도 만들어지지 않는다.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  BannerError, LIST_BANNER_DRIVER, alertNote, afterFirst, clean, confirmPayload, createRun, errorLine, noticeLines, openTable, poll, quoted, screenNote,
  setField, setValue, sleep, squash, stepMessage, todayKst, unique,
} from './hongcafe-common.mjs';
import { listSegments } from './hongcafe-list-data.mjs';
import { LIST_DIR, REGISTERED, listWeeks, loadListConfig, markRegistered, readRecords, shortWeek, sideFile, weekLabel } from './hongcafe-list.mjs';
import { PHASE_SUPPLEMENT } from './hongcafe-list-select.mjs';

export { LIST_BANNER_DRIVER };
export const LIST_BANNER_DIR = LIST_DIR;
export const LIST_BANNER_INPUT = 'hongcafe-list-banner-input', LIST_BANNER_INPUT_DRY = 'hongcafe-list-banner-input-dryrun';
export const LIST_BANNER_URL = 'https://hongcafe.peoplev.co.kr/management/CalleeBanner';
// 배너의 등록 전 상태와 등록 결과
export const READY = '등록 대상', SKIP = '건너뜀', HOLD = '확인 필요';
// DONE은 이력 탭의 "등록 결과"에 적는 글과 같다
const DONE = REGISTERED, TRIED = '시험 입력 완료', FAILED = '실패';

// 등록 화면의 1차 분류(bn_category_1) 값과 노출 위치(bn_category_2) 값
const GROUP_VALUE = { '퍼플|전화': 'call', '그린|전화': 'greencall', '퍼플|채팅': 'chat', '그린|채팅': 'greenchat' };
const FIELD_VALUE = { 타로: 'tarot', 사주: 'saju', 신점: 'fortune' };
// 상담사 검색 결과의 상담 방식 값(data-category1)
const CHANNEL_VALUE = { 전화: 'call', 채팅: 'chat' };

const isReady = (banner) => banner.status === READY;
// 배너별 결과의 바탕
const resultOf = (banner) => ({ week: banner.week, segment: banner.segment, title: banner.title });
const pathKey = (pathname) => pathname.toLowerCase().replace(/\/$/, '');
// 기존 등록 제목과 같은 꼴: "12월 14일 그린 전 단계 전화 상담사 (타로 상담사 5명 > 신점 카테고리)". 선정은 모든 단계가 후보라 "전 단계"로 쓴다
export const listBannerTitle = (week, segment, count) => {
  const [, month, day] = week.start.split('-').map(Number);
  return `${month}월 ${day}일 ${segment.color} 전 단계 ${segment.channel} 상담사 (${segment.field} 상담사 ${count}명 > ${segment.displayField} 카테고리)`;
};

// 지시에 "한 개만", "2건만", "하나만"처럼 건수가 있으면 그 수(없으면 0 = 전부)
const LIMIT_WORDS = { 한: 1, 하나: 1, 두: 2, 세: 3 };
export function listBannerLimit(request) {
  const [, counted, one] = String(request || '').match(/(?:(하나|한|두|세|\d+)\s*(?:개|건)\s*|(하나))만/) || [];
  const word = counted || one;
  return word ? LIMIT_WORDS[word] || Number(word) : 0;
}

// ── 입력 자료 읽기 ───────────────────────────────────────────────────────────
// 이력 탭의 한 주차 × 한 구간 줄들 → 배너 하나의 확정 입력값
function readBanner(week, segment, rows) {
  const counselors = rows.map((row) => ({ code: row['상담사 코드'], nick: row.예명, title: row.타이틀, supplement: row['배정 단계'] === PHASE_SUPPLEMENT }));
  const banner = {
    week: weekLabel(week), startDate: week.start, endDate: week.end, segment: segment.id, channel: segment.channel, field: segment.field,
    title: listBannerTitle(week, segment, counselors.length), group: GROUP_VALUE[`${segment.color}|${segment.channel}`], place: FIELD_VALUE[segment.displayField],
    placeText: `${segment.channel}${segment.displayField} ${segment.color}`, counselors, status: READY, reasons: [],
  };
  const done = rows.filter((row) => row['등록 결과'].startsWith(DONE)).length;
  if (rows.length && done === rows.length) return { ...banner, status: SKIP, reasons: [`이미 등록을 마친 구간입니다(${rows[0]['등록 결과']}).`] };
  const { reasons } = banner;
  if (!rows.length) reasons.push('자동선정 이력에 이 구간의 줄이 없습니다.');
  if (done) reasons.push(`등록을 마친 줄(${done}명)과 아직인 줄이 섞여 있습니다. 이력 탭을 확인해 주세요.`);
  if (rows.length && rows.length !== segment.quota) reasons.push(`상담사가 ${rows.length}명입니다(정원 ${segment.quota}명).`);
  for (const counselor of counselors) {
    if (!counselor.code) reasons.push(`상담사 코드가 비어 있습니다: ${counselor.nick || '예명 없음'}`);
    if (!clean(counselor.title)) reasons.push(`타이틀이 비어 있습니다: ${counselor.nick}`);
  }
  const twice = unique(counselors.map((c) => c.code).filter((code, i, all) => code && all.indexOf(code) !== i));
  if (twice.length) reasons.push(`같은 상담사가 두 번 있습니다: ${twice.join(', ')}`);
  if (reasons.length) banner.status = HOLD;
  return banner;
}

// 선정 시트의 자동선정 이력에서 대상 주차의 확정 입력값을 만든다. errors가 있으면 등록을 시작하지 않는다(일부 배너의 보류는 errors가 아니다).
// weeks를 주면 그 주차를, 아니면 지시(request)의 기간(없으면 다음 주)을 본다. 반환: { payload, errors, warnings }
export async function readListBannerInputs(root, { aside, request = '', weeks = null, limit = listBannerLimit(request), today = todayKst() } = {}) {
  const errors = [], warnings = [];
  const payload = { driver: LIST_BANNER_DRIVER, version: 1, source: '선정 시트 "자동선정 이력" 탭', weeks: [], banners: [], ...(limit ? { limit } : {}) };
  try {
    const config = loadListConfig(root);
    if (!config.record) throw new BannerError('설정에 선정 시트 기록 탭(record)이 없습니다.', { step: '설정' });
    if (!aside?.sheetCsv) throw new BannerError('선정 시트를 읽으려면 Aside가 필요합니다. Aside 앱을 설치하고 구글 계정으로 로그인해 주세요.', { step: '선정 시트' });
    payload.weeks = (weeks || listWeeks(request, today)).map(({ start, end }) => ({ start, end }));
    // 등록은 담당자가 한 주차씩 한다
    if (payload.weeks.length > 1) throw new BannerError(`리스트배너 등록은 한 주차씩만 합니다(지시한 기간: ${payload.weeks.length}개 주차). 한 주차만 지시해 주세요. 예: "${shortWeek(weekLabel(payload.weeks[0]))} 리스트배너 등록해줘"`, { step: '주차' });
    const { history } = await readRecords(aside, config, ['history']);
    const segments = listSegments({ quota: config.quota, quotas: config.quotas });
    for (const week of payload.weeks) {
      const rows = history.filter((row) => row.주차 === weekLabel(week));
      if (!rows.length) { errors.push(`자동선정 이력에 ${week.start} ~ ${week.end} 주차의 명단이 없습니다. 먼저 이 주차의 리스트배너를 선정해 주세요.`); continue; }
      if (week.end < today) warnings.push(`${week.start} ~ ${week.end} 주차는 이미 지난 기간입니다. 지난 기간이 맞는지 확인해 주세요.`);
      payload.banners.push(...segments.map((segment) => readBanner(week, segment, rows.filter((row) => row.구간 === segment.id))));
    }
  } catch (error) {
    if (!(error instanceof BannerError)) throw error;
    errors.push(stepMessage(error));
  }
  // "한 개만"처럼 건수를 정한 지시면 앞에서부터 그만큼만 등록 대상으로 두고 나머지는 이번에 건너뛴다
  if (limit) for (const banner of payload.banners.filter(isReady).slice(limit)) Object.assign(banner, { status: SKIP, reasons: [`이번 지시는 ${limit}건만 등록합니다.`] });
  if (!errors.length && !payload.banners.some(isReady)) {
    const done = payload.banners.filter((b) => b.status === SKIP).length;
    errors.push(`등록할 리스트배너가 없습니다(건너뜀 ${done}건, 확인 필요 ${payload.banners.length - done}건).`);
  }
  return { payload, errors, warnings };
}

// ── 사람이 읽는 글 ───────────────────────────────────────────────────────────
function bannerLines(banner) {
  if (banner.status === SKIP) return [`[${SKIP}] ${banner.segment}: ${banner.reasons.join(' ')}`];
  const lines = [`[${banner.status}] ${banner.segment} → ${banner.placeText}: ${banner.title}`];
  if (banner.status === HOLD) lines.push(...banner.reasons.map((reason) => `   ⚠ ${reason}`), '   이 배너만 보류하고 등록하지 않습니다.');
  lines.push(...banner.counselors.map((c) => `   ${c.nick}${c.supplement ? '(전화 보충)' : ''} — ${c.title || '(타이틀 없음)'}`));
  return lines;
}

// 사람이 읽는 등록 전 확인표(대시보드 확인 질문·업무 보고에 그대로 쓴다)
export function listBannerPreview({ payload, errors = [], warnings = [] }) {
  const banners = payload.banners || [];
  const count = (status) => banners.filter((b) => b.status === status).length;
  const lines = [`리스트배너 등록 전 확인(자료: ${payload.source || '선정 시트'}): ${(payload.weeks || []).length}개 주차 · ${READY} ${count(READY)}건 · ${SKIP} ${count(SKIP)}건 · ${HOLD} ${count(HOLD)}건`];
  for (const week of payload.weeks || []) {
    lines.push(`■ 노출 ${week.start} ~ ${week.end} (시각은 관리자 화면 값 그대로)`, ...banners.filter((b) => b.week === weekLabel(week)).flatMap(bannerLines));
  }
  if (payload.dryRun) lines.push('시험 입력: 그룹명·노출 위치·상담사·타이틀·날짜를 등록 화면에 입력해 대조만 하고 저장은 누르지 않습니다.');
  return [...lines, ...noticeLines(warnings, errors)].join('\n');
}

// 실행 결과를 사람이 읽는 요약으로(업무 보고·기록용)
export function listBannerSummary(payload, result) {
  const left = (payload.banners || []).filter((b) => !isReady(b));
  const leftNote = left.length ? ` 등록 대상이 아니었던 배너 ${left.length}건: ${left.map((b) => `${b.week.slice(5, 10)} ${b.segment}(${b.status})`).join(', ')}.` : '';
  const fallbacks = result.results.flatMap((r) => r.fallbacks || []);
  const fallbackNote = fallbacks.length ? ` 구간의 상담 방식 항목이 없어 다른 방식 항목으로 넣은 상담사: ${fallbacks.join(', ')}.` : '';
  const times = unique(result.results.flatMap((r) => r.times || []));
  const timeNote = times.length ? ` 화면의 시각 칸(건드리지 않음): ${times.join(', ')}.` : '';
  if (result.dryRun) {
    const duplicateNote = result.duplicates.length ? ` 참고: 같은 기간·같은 위치의 배너가 이미 목록에 있습니다(${quoted(result.duplicates)}). 실제 등록 때는 새로 만들지 않습니다.` : '';
    return `시험 입력 완료(저장하지 않음): 리스트배너 ${result.count}건의 그룹명·노출 위치·상담사·타이틀·날짜를 등록 화면에 입력해 보고 입력과 일치함을 확인했습니다.${fallbackNote}${timeNote}${duplicateNote}${leftNote}`;
  }
  const skipped = result.skipped.length ? ` 앞선 실행에서 등록해 건너뛴 배너: ${result.skipped.length}건.` : '';
  if (!result.registered.length) return `새로 등록한 리스트배너가 없습니다.${skipped}${leftNote}`;
  const alerts = result.dialogs?.length ? ` 화면 알림: ${unique(result.dialogs.map((d) => d.message)).join(' / ')}` : '';
  return `등록 완료, 리스트배너 목록에서 그룹명·노출 기간·위치 반영 확인: ${result.registered.length}건.${fallbackNote}${timeNote} ${result.sheetNote || ''}${skipped}${leftNote}${alerts}`;
}

// 확정 입력값(등록 전 확인 단계가 쓴 JSON)이 지금 이력 탭과 같은지 검사한다. 확인 뒤 명단·타이틀이 바뀌었으면 등록하지 않는다.
export async function checkListBannerPayload(root, payload, options = {}) {
  const now = await confirmPayload(payload, {
    driver: LIST_BANNER_DRIVER, name: '리스트배너', stage: '등록 전 확인',
    read: () => readListBannerInputs(root, { ...options, weeks: payload?.weeks, limit: payload?.limit || 0 }),
    // 상태는 비교하지 않는다: 이어서 실행할 때 앞서 등록한 구간은 이력에 "등록 완료"가 적혀 건너뜀으로 바뀌어 있다
    fingerprint: (p) => (p.banners || []).map((b) => [b.week, b.segment, b.title, (b.counselors || []).map((c) => [c.code, c.title])]),
    source: '선정 시트의 명단이나 타이틀',
  });
  return { ...now, dryRun: payload.dryRun === true };
}

// 등록 전 확인 단계(자동 조회): 이력 탭을 읽어 확정 입력값과 확인표를 업무 폴더에 쓴다. 관리자 화면은 건드리지 않는다
const inputRunner = (dryRun) => async ({ aside, root, request = '', output, today = todayKst() }) => {
  const { payload, errors, warnings } = await readListBannerInputs(root, { aside, request, today });
  const full = { ...payload, dryRun, errors, warnings, createdAt: new Date().toISOString() };
  const ready = payload.banners.filter(isReady).length;
  const summary = `${listBannerPreview({ payload: full, errors, warnings })}\n결과: ${errors.length ? '등록할 수 없습니다. 위 문제를 고친 뒤 다시 실행해 주세요.' : `등록 가능(등록 대상 ${ready}건)${warnings.length ? ` (확인할 점 ${warnings.length}건)` : ''}`}`;
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(full, null, 1)}\n`);
  writeFileSync(sideFile(output, '-확인표.md'), `${summary}\n`);
  return { summary };
};
export const runListBannerInput = inputRunner(false), runListBannerInputDry = inputRunner(true);

// ── 화면 조작 ────────────────────────────────────────────────────────────────
// 목록의 줄들을 읽는다(쪽마다 20줄, 새 배너가 앞). 화면을 옮기지 않고 같은 창에서 받아 온다. 반환: [{ title, place, period }]
const LIST_PAGES = 6;
async function listedBanners(page, listUrl, pages = LIST_PAGES) {
  const read = (path) => page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (doc.querySelector('input[type=password]')) return { error: 'login' };
    const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    const head = [...doc.querySelectorAll('table thead th, table thead td')].map(text);
    const at = (name) => head.indexOf(name);
    const cols = { title: at('그룹명'), place: at('상세위치'), period: at('노출일정') };
    if (Object.values(cols).some((index) => index < 0)) return { error: `columns:${head.join(',')}` };
    return { rows: [...doc.querySelectorAll('table tbody tr')].filter((tr) => tr.children.length >= head.length)
      .map((tr) => ({ title: text(tr.children[cols.title]), place: text(tr.children[cols.place]), period: text(tr.children[cols.period]) })) };
  }, path);
  const rows = [];
  for (let number = 1; number <= pages; number++) {
    const result = await read(`${listUrl.pathname.replace(/\/$/, '')}/?page=${number}`);
    if (result.error === 'login') throw new BannerError('관리자 화면의 로그인이 풀렸습니다. 계정 연결에서 다시 로그인해 주세요.', { step: '목록 읽기' });
    if (result.error) throw new BannerError(`리스트배너 목록을 읽지 못했습니다(${result.error}). 화면이 바뀌었는지 확인해 주세요.`, { step: '목록 읽기' });
    rows.push(...result.rows);
    if (result.rows.length < 20) break;
  }
  return rows;
}
const samePeriod = (row, banner) => row.period.includes(banner.startDate) && row.period.includes(banner.endDate);
// 이 배너의 줄: 같은 기간에 같은 그룹명. 같은 자리의 줄: 같은 기간에 같은 상세위치(사람이 다른 제목으로 먼저 등록했을 수 있다)
const ownRows = (rows, banner) => rows.filter((row) => samePeriod(row, banner) && squash(row.title) === squash(banner.title));
const placeRows = (rows, banner) => rows.filter((row) => samePeriod(row, banner) && squash(row.place) === squash(banner.placeText));

async function openForm({ page, listUrl }) {
  await page.goto(new URL('/Management/CalleeBanner/add', listUrl).toString(), { waitUntil: 'domcontentloaded' });
  const name = page.locator('#bn_name').first();
  try { await name.waitFor({ state: 'visible', timeout: 10000 }); }
  catch { throw new BannerError(`리스트배너 등록 화면(그룹명 칸 bn_name)을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '등록 화면' }); }
  return { page, name, group: page.locator('#bn_category_1').first(), start: page.locator('#bn_start_date').first(), end: page.locator('#bn_end_date').first() };
}

// 화면에 보이는 노출 위치 체크 칸: [{ value, text, checked }]
const shownPlaces = (page) => page.locator('input[name="bn_category_2"]').evaluateAll((els) => els
  .filter((el) => { const wrap = el.closest('label') || el.parentElement || el; return Boolean(el.offsetWidth || el.offsetHeight || wrap.offsetWidth || wrap.offsetHeight); })
  .map((el) => ({ value: el.value, text: ((el.closest('label') || el.parentElement)?.innerText || '').replace(/\s+/g, ' ').trim(), checked: el.checked })));

// 1차 분류를 고르고 노출 위치 한 곳을 체크한다
async function choosePlace(form, banner) {
  const { page, group } = form;
  const fail = (message) => new BannerError(message, { step: '노출 위치' });
  try { await group.selectOption({ value: banner.group }, { timeout: 5000 }); }
  catch { throw fail(`분류 선택 칸(bn_category_1)에 "${banner.group}" 항목이 없습니다. 항목: ${(await group.locator('option').allInnerTexts().catch(() => [])).map(clean).join(' / ')}`); }
  const find = async () => (await shownPlaces(page)).find((box) => box.value === banner.place && squash(box.text) === squash(banner.placeText));
  const box = await poll(10, 300, find);
  if (!box) throw fail(`노출 위치 체크 항목 "${banner.placeText}"을(를) 찾지 못했습니다. 화면의 체크 항목: ${(await shownPlaces(page)).map((b) => b.text).join(' / ') || '없음'}`);
  if (!box.checked) await page.locator(`input[name="bn_category_2"][value="${banner.place}"]`).locator('visible=true').first().click();
}

// 상담사 검색 결과의 체크 칸: [{ index, code, channel, field, checked }]
const searchRows = (page) => page.locator('#callee_list_box tbody input.callee_choice_check').evaluateAll((els) => els
  .map((el, index) => ({ index, code: el.value, channel: el.getAttribute('data-category1') || '', field: el.getAttribute('data-category2') || '', item: el.getAttribute('data-ceitem') || '', checked: el.checked })));
const selectedCodes = (page) => page.locator('#callee_select_list_box tbody tr.chocie_callee_items input.callee_select_choice_check').evaluateAll((els) => els.map((el) => el.value));

// 상담사 한 명을 예명으로 검색해 상담사 코드가 같은 항목을 고른다. 구간의 상담 방식 항목이 먼저, 없으면 다른 방식 항목(전화 보충 상담사)
// 반환: { item: 고른 항목 이름, fallback: 다른 방식 항목을 골랐는지 } 또는 못 찾았으면 { missing: 알릴 글 }
async function selectCounselor({ page }, banner, counselor) {
  const fail = (message) => new BannerError(message, { step: '상담사 선택' });
  if (!await setValue(page.locator('#ce_name').first(), counselor.nick)) throw fail(`상담사 검색 칸에 "${counselor.nick}"을(를) 입력하지 못했습니다.`);
  // 앞 검색의 결과가 남아 있으면 지금 결과로 잘못 읽을 수 있어 비우고 검색한다
  await page.locator('#callee_list_box tbody').evaluate((el) => { el.innerHTML = ''; }).catch(() => {});
  const called = await page.evaluate(() => { if (typeof window.callee_search !== 'function') return false; window.callee_search(); return true; }).catch(() => false);
  if (!called) await page.locator('#ce_name').first().press('Enter').catch(() => {});
  const rows = await poll(20, (i) => (!i ? 0 : i < 4 ? 250 : 400), () => searchRows(page), (found) => found.some((row) => row.code === counselor.code));
  const mine = rows.filter((row) => row.code === counselor.code);
  if (!mine.length) return { missing: `${counselor.nick}(${counselor.code}, 검색 결과: ${rows.map((row) => row.item).slice(0, 5).join(' / ') || '없음'})` };
  const wanted = CHANNEL_VALUE[banner.channel], own = FIELD_VALUE[banner.field];
  const pick = mine.find((row) => row.channel === wanted && row.field === own) || mine.find((row) => row.channel === wanted)
    || mine.find((row) => row.field === own) || mine[0];
  if (!pick.checked) await page.locator('#callee_list_box tbody input.callee_choice_check').nth(pick.index).click({ timeout: 5000 });
  if (!await poll(12, afterFirst(250), async () => (await selectedCodes(page)).includes(counselor.code))) throw fail(`상담사 "${counselor.nick}"를 체크했지만 선택 목록에 들어가지 않았습니다.`);
  return { item: pick.item, fallback: pick.channel !== wanted };
}

// 상담사 추가 창에서 명단 순서대로 고르고 창의 확인(Submit)을 눌러 최종 명단으로 옮긴다. 반환: 다른 방식 항목으로 넣은 상담사 글
async function selectCounselors(run, banner) {
  const { page, signal } = run;
  const fail = (message) => new BannerError(message, { step: '상담사 선택' });
  await page.locator('.banner-popup-insert').locator('visible=true').first().click({ timeout: 10000 });
  try { await page.locator('#ce_name').first().waitFor({ state: 'visible', timeout: 10000 }); }
  catch { throw fail(`상담사 추가 창(검색 칸 ce_name)이 열리지 않았습니다. 화면: ${await screenNote(page.locator('body'))}`); }
  const missing = [], fallbacks = [];
  for (const counselor of banner.counselors) {
    signal?.throwIfAborted();
    const picked = await selectCounselor(run, banner, counselor);
    if (picked.missing) missing.push(picked.missing);
    else if (picked.fallback) fallbacks.push(`${counselor.nick}(${picked.item})`);
  }
  if (missing.length) throw fail(`검색 결과에서 찾지 못한 상담사 ${missing.length}명: ${missing.join(', ')}. 저장하지 않았습니다.`);
  await page.locator('#modalSubmit').locator('visible=true').first().click({ timeout: 5000 });
  const titles = page.locator('#callee_banner_filter_list input[name="callee_title[]"]');
  if (await poll(20, 250, () => titles.count(), (count) => count === banner.counselors.length) !== banner.counselors.length) {
    throw fail(`상담사 ${banner.counselors.length}명을 골랐지만 타이틀 칸이 ${await titles.count()}개입니다.`);
  }
  return fallbacks;
}

// 최종 명단의 타이틀 칸: 상담사 코드별로 찾는다
const titleBox = (page, code) => page.locator('#callee_banner_filter_list tr').filter({ has: page.locator(`input[name="ce_code[]"][value="${code}"]`) }).locator('input[name="callee_title[]"]').first();
async function fillTitles({ page }, banner) {
  for (const counselor of banner.counselors) {
    if (!await setValue(titleBox(page, counselor.code), counselor.title)) throw new BannerError(`타이틀을 입력하지 못했습니다: ${counselor.nick}`, { step: '타이틀' });
  }
}

// 시각 칸은 건드리지 않는다. 어떤 값인지만 적어 둔다
const readTimes = (page) => page.locator('#bn_start_time, #bn_end_time').evaluateAll((els) => els.map((el) => `${el.id}=${(el.value || '').trim() || `빈 칸(안내 ${el.placeholder || '없음'})`}`)).catch(() => []);
async function fillPeriod(form, banner) {
  for (const [locator, value] of [[form.start, banner.startDate], [form.end, banner.endDate]]) {
    if (!await locator.count() || !await setField(locator, value)) throw new BannerError(`노출 기간 칸에 ${value}을(를) 넣지 못했습니다(화면 값 "${await locator.inputValue().catch(() => '')}").`, { step: '노출 기간' });
  }
  // 달력이 떠 있으면 다른 칸을 가리므로 그룹명 칸을 눌러 닫는다
  await form.name.click().catch(() => {});
  await sleep(400);
  return readTimes(form.page);
}

// 저장 전 대조: 확정 입력값과 화면 값의 차이 목록(비어 있으면 일치)
async function formDiffs(form, banner) {
  const { page } = form;
  const diffs = [];
  if (clean(await form.name.inputValue()) !== banner.title) diffs.push(`그룹명: 화면 "${await form.name.inputValue()}"`);
  if (await form.group.inputValue() !== banner.group) diffs.push(`분류: 화면 "${await form.group.inputValue()}"`);
  const checked = (await shownPlaces(page)).filter((box) => box.checked).map((box) => box.text);
  if (checked.length !== 1 || squash(checked[0]) !== squash(banner.placeText)) diffs.push(`노출 위치: 화면에 체크된 항목 "${checked.join(', ') || '없음'}"`);
  const codes = await page.locator('#callee_banner_filter_list input[name="ce_code[]"]').evaluateAll((els) => els.map((el) => el.value));
  if (codes.join(',') !== banner.counselors.map((c) => c.code).join(',')) diffs.push(`상담사 명단·순서: 화면 ${codes.length}명(${codes.join(', ')})`);
  for (const counselor of banner.counselors) {
    const shown = clean(await titleBox(page, counselor.code).inputValue().catch(() => ''));
    if (shown !== clean(counselor.title)) diffs.push(`타이틀(${counselor.nick}): 화면 "${shown}"`);
  }
  if (await form.start.inputValue() !== banner.startDate || await form.end.inputValue() !== banner.endDate) diffs.push(`노출 기간: 화면 "${await form.start.inputValue()}" ~ "${await form.end.inputValue()}"`);
  return diffs;
}

// 저장을 누른다. 반환: 그사이 뜬 화면 알림
async function save(run, banner) {
  const { page, signal } = run;
  const button = page.locator('button[onclick*="save("], input[onclick*="save("]').locator('visible=true').first();
  if (!await button.count()) throw new BannerError(`저장 버튼을 찾지 못했습니다. 저장하지 않았습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '저장' });
  await run.submitting(async () => {
    try {
      await button.click();
      await sleep(2500);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new BannerError(`저장 중 문제가 생겼습니다(${errorLine(error, 160)}). 실제로 저장됐는지 관리자 목록에서 확인해 주세요.`, { step: '저장', submitted: true, details: { pending: banner.title } });
    }
  });
  return run.takeDialogs();
}

// 저장 뒤 목록에 그룹명·기간·위치가 같은 줄이 나타나는지 본다(몇 번 다시 읽는다). 새 배너는 첫 쪽에 나오므로 첫 쪽만 보다가 마지막에만 끝까지 읽는다
const CONFIRM_TRIES = 4;
async function confirmListed(run, banner, alerts) {
  const found = await poll(CONFIRM_TRIES, afterFirst(2000), async (i) => {
    if (!run.onList()) await run.openList().catch(() => {});
    return ownRows(await listedBanners(run.page, run.listUrl, i < CONFIRM_TRIES - 1 ? 1 : LIST_PAGES).catch(() => []), banner).some((row) => squash(row.place) === squash(banner.placeText));
  });
  if (found) return;
  throw new BannerError(`저장을 눌렀지만 리스트배너 목록에서 "${banner.title}"(${banner.startDate} ~ ${banner.endDate}, ${banner.placeText})을(를) 찾지 못했습니다.${alertNote(alerts)}`,
    { step: '반영 확인', submitted: true, details: { pending: banner.title } });
}

// 배너 하나: 등록 화면 열기 → 그룹명·노출 위치 → 상담사 선택 → 타이틀 → 날짜 → 대조 → (시험 입력이면 여기서 끝) 저장 → 목록 확인
async function registerOne(run, banner, label) {
  const { step } = run;
  step(`등록 화면 열기 ${label}`);
  const form = await openForm(run);
  if (!await setValue(form.name, banner.title)) throw new BannerError('그룹명을 입력하지 못했습니다.', { step: '그룹명' });
  step(`노출 위치 ${banner.placeText}`);
  await choosePlace(form, banner);
  step(`상담사 ${banner.counselors.length}명 선택 ${label}`);
  const fallbacks = await selectCounselors(run, banner);
  step(`타이틀 입력 ${label}`);
  await fillTitles(run, banner);
  step(`노출 기간 ${banner.startDate} ~ ${banner.endDate}`);
  const times = await fillPeriod(form, banner);
  step(`저장 전 대조 ${label}`);
  const diffs = await formDiffs(form, banner);
  await run.keepShot(`list-${banner.startDate}-${banner.segment}-before-save`);
  if (diffs.length) throw new BannerError(`저장 전 대조에서 입력값과 화면이 다릅니다(${label}): ${diffs.join(' · ')}. 저장하지 않았습니다.`, { step: '저장 전 대조', details: { diffs } });
  const info = { fallbacks, times };
  if (run.payload.dryRun) return info;

  step(`저장 ${label}`);
  const alerts = await save(run, banner);
  step(`목록에서 반영 확인 ${label}`);
  await confirmListed(run, banner, alerts);
  await run.markRegistered(banner.title);
  return info;
}

// 등록 대상 가운데 이번에 화면에 입력할 배너(todo)를 고른다. 같은 기간·같은 위치의 배너가 이미 목록에 있으면 만들지 않는다:
// 앞선 실행이 등록·확인한 것(done)이면 건너뛰고, 아니면 그 배너만 보류한다. 시험 입력은 저장하지 않으므로 그대로 입력해 본다
function chooseBanners(payload, listed, done) {
  const todo = [], results = [], skipped = [], duplicates = [];
  for (const banner of payload.banners.filter(isReady)) {
    const own = ownRows(listed, banner), taken = placeRows(listed, banner);
    if (taken.length) duplicates.push(taken[0].title);
    const result = resultOf(banner);
    if (!taken.length || payload.dryRun) todo.push(banner);
    else if (own.length && done.includes(banner.title)) { skipped.push(banner.title); results.push({ ...result, status: DONE, reason: '앞선 실행에서 등록·확인함' }); }
    else results.push({ ...result, status: HOLD, reason: `같은 기간(${banner.startDate} ~ ${banner.endDate})·같은 위치(${banner.placeText})의 배너가 이미 목록에 있어 새로 만들지 않았습니다: "${taken[0].title}"` });
  }
  return { todo, results, skipped, duplicates };
}

function unfinishedError(results, stopped) {
  const pending = stopped.find((r) => r.pending)?.pending;
  const lines = results.filter((r) => r.status !== DONE).map((r) => `- ${r.week.slice(5, 10)} ${r.segment}: ${r.status}${r.reason ? ` — ${r.reason}` : ''}`);
  const finished = results.filter((r) => r.status === DONE).length;
  return new BannerError(`리스트배너 ${results.length}건 가운데 ${stopped.length}건을 끝내지 못했습니다(등록 완료 ${finished}건).\n${lines.join('\n')}`, {
    step: '결과', submitted: stopped.some((r) => r.submitted), details: { results, ...(pending ? { pending } : {}) },
  });
}

// 등록 실행. 등록 대상 배너를 하나씩 처리하고, 한 배너가 실패해도 나머지 배너는 계속한다.
// hooks: shot(이름), beforeSubmit()/afterSubmit() 저장 전후(확인 창 허용), dialogs() 그사이 뜬 알림, progress([이번에 등록·확인한 그룹명])
// done: 앞선 실행에서 등록·확인한 그룹명(목록에 있으면 건너뛴다). aside·root: 등록 뒤 이력 탭에 등록 결과를 적는 데 쓴다(없으면 적지 않는다)
// 반환: { dryRun, registered, skipped, duplicates, results, dialogs, steps, evidence, count, sheetNote }
// 끝내지 못한 배너가 하나라도 있으면 배너별 결과를 적은 BannerError를 던진다(저장을 누른 뒤 멈춘 배너가 있으면 submitted)
export async function registerListBanners(page, payload, { url = LIST_BANNER_URL, hooks = {}, signal = null, done = [], aside = null, root = '', today = todayKst() } = {}) {
  const run = createRun(page, payload, { hooks, signal });
  run.listUrl = new URL(url);
  run.openList = () => openTable(page, run.listUrl);
  run.onList = () => { try { return pathKey(new URL(page.url()).pathname) === pathKey(run.listUrl.pathname); } catch { return false; } };
  try {
    run.step('리스트배너 목록 열기');
    await run.openList();
    if (!run.onList()) throw new BannerError('리스트배너 목록 화면을 열지 못했습니다. 관리자 로그인 상태를 확인해 주세요.', { step: '화면 열기' });
    const { todo, results, skipped, duplicates } = chooseBanners(payload, await listedBanners(page, run.listUrl), done);

    for (const [index, banner] of todo.entries()) {
      const label = `${index + 1}/${todo.length} ${banner.week.slice(5, 10)} ${banner.segment}`;
      const result = resultOf(banner);
      try {
        results.push({ ...result, status: payload.dryRun ? TRIED : DONE, reason: '', ...await registerOne(run, banner, label) });
      } catch (error) {
        if (signal?.aborted) throw error;
        await run.shot(`list-${banner.startDate}-${banner.segment}-stopped`);
        const known = error instanceof BannerError, submitted = Boolean(known && error.submitted);
        results.push({ ...result, status: submitted ? HOLD : FAILED, submitted, reason: known ? stepMessage(error) : run.screenError(error).message, pending: known ? error.details?.pending : '' });
      }
    }
    await run.openList().catch(() => {});
    await run.keepShot('list-result');

    // 등록·확인한 배너를 이력 탭의 "등록 결과"에 적는다. 적지 못해도 등록은 끝난 것이므로 알리기만 한다
    let sheetNote = '';
    const finished = results.filter((r) => r.status === DONE);
    if (finished.length && aside?.sheetWrite && root) {
      try {
        const marked = await markRegistered(aside, loadListConfig(root), finished.map((r) => ({ week: r.week, segment: r.segment })), today);
        sheetNote = `선정 시트 이력에 등록 결과 ${marked}줄을 적었습니다.`;
      } catch (error) { sheetNote = `선정 시트 이력에 등록 결과를 적지 못했습니다(${errorLine(error, 120)}). 이력 탭의 "등록 결과" 칸에 "${DONE} ${today}"를 직접 적어 주세요.`; }
    }

    const stopped = results.filter((r) => r.status !== DONE && r.status !== TRIED);
    if (stopped.length) { const error = unfinishedError(results, stopped); if (sheetNote) error.message += `\n${sheetNote}`; throw error; }
    return { dryRun: payload.dryRun === true, registered: run.registered, skipped, duplicates, results, dialogs: run.dialogs, steps: run.steps, evidence: run.evidence, count: todo.length, sheetNote };
  } catch (error) {
    if (error instanceof BannerError) throw error;
    await run.shot('error');
    throw run.screenError(error);
  }
}
