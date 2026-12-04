// 홍카페 관리자 「메인배너」 등록(AI 없이 정해진 순서로 입력·저장·확인).
// 운영팀이 확정한 구글 시트 명단(광고 시작일·광고 주차·시트명·카테고리·상담사 이름)을 읽어 상담사마다 배너 하나를 관리자 화면(/management/banner)에 올린다.
// 예전 로컬 실행기(파이썬·셀레니움)의 메인배너 기준을 옮겼다: 배너명은 "고유번호+예명", 종료일은 주차 마지막 날의 다음 날, 시각은 화면 기본값(00:00:01), 태그는 앞의 두 개를 짧은 것부터.
//   1) readMainBannerInputs: 시트에서 지시한 주차의 줄을 읽고(Aside의 구글 로그인), 관리자 화면의 상담사 검색으로 상담사·배너 이미지를 확인하고,
//      배너 목록에서 이미 등록된 배너를 가려 배너별 확정 입력값을 만든다. 관리자 화면에는 아무것도 입력하지 않는다.
//   2) registerMainBanners: 등록 대상 배너를 시트 순서대로 하나씩 등록 창에 입력(탭·상담사·배너명·배너종류·노출 위치·태그 순서·일정) → 대조 → 저장하고 목록에서 반영을 확인한다.
// 배너 이미지는 올리지 않는다. 관리자 화면이 상담사 프로필의 메인배너 이미지로 배너를 만든다(이미지가 없는 상담사는 등록하지 않는다).
// 설정(시트 위치)은 작업 공간 보관함/광고등록/메인배너/설정.json에 둔다(시트 주소를 프로그램에 싣지 않는다).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BannerError, FAILED, HOLD, MAIN_BANNER_DRIVER, READY, SKIP, TRIED, addDays, afterFirst, alertNote, alertText, clean, closeModal, confirmPayload, countStatus, createListRun, errorLine,
  isReady, loginLostError, noticeLines, parseBannerPeriod, poll, pressAndSettle, repeated, screenNote, setField, setValue, sleep, squash, stepMessage, stoppedResult, todayKst, unique,
  validDate, writeInputCheck, ymd,
} from './hongcafe-common.mjs';
import { listWeeks, shortWeek, weekLabel } from './hongcafe-list.mjs';
import { listBannerLimit } from './hongcafe-list-banner.mjs';

export { MAIN_BANNER_DRIVER };
export const MAIN_BANNER_DIR = ['보관함', '광고등록', '메인배너'];
export const MAIN_BANNER_CONFIG = '설정.json';
export const MAIN_BANNER_URL = 'https://hongcafe.peoplev.co.kr/management/banner';
export const MAIN_BANNER_INPUT = 'hongcafe-main-banner-input', MAIN_BANNER_INPUT_DRY = 'hongcafe-main-banner-input-dryrun';
const WHERE = `${MAIN_BANNER_DIR.join('/')}/${MAIN_BANNER_CONFIG}`;
const DONE = '등록 완료';
// 시트의 머리글(빈칸은 가리지 않는다). 광고 시작일은 없어도 읽는다
const COLUMNS = { start: '광고 시작일', week: '광고 주차', sheet: '시트명', section: '카테고리', nick: '상담사 이름' };
const COLORS = ['그린', '퍼플'], CHANNELS = ['전화', '채팅'], SECTIONS = ['메인', '타로', '사주', '신점'];
// 등록 창의 탭(data-tab)과 배너종류(popBngType) 값, 목록 검색 주소의 값
const TAB = { 그린: 'green', 퍼플: 'purple' };
const TYPE = { '퍼플|전화': 'call', '퍼플|채팅': 'chat', '그린|전화': 'greencall', '그린|채팅': 'greenchat' };
// 상담 방식의 화면 값: 목록 검색 주소의 bng_type, 상담사 검색 결과에서 그 방식의 아이템이 있는지 보는 칸
const CHANNEL_KEY = { 전화: 'call', 채팅: 'chat' };
// 노출 시각: 시작·종료 모두 등록 창의 기본값 그대로(기존 등록: 12-07 00:00:01 ~ 12-14 00:00:01)
const TIME = '00:00:01';
// 연달아 이만큼 실패하면 화면이 바뀐 것으로 보고 남은 배너는 진행하지 않는다
const FAILURES_IN_A_ROW = 3;

const fail = (message, step) => new BannerError(message, { step });
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const hold = (banner, reason) => { banner.reasons.push(reason); banner.status = HOLD; };
const skip = (banner, reason) => Object.assign(banner, { status: SKIP, reasons: [reason] });
const listedNote = (row) => `이미 등록돼 있습니다("${row.name}", ${row.start} ~ ${row.end}).`;
const limitNote = (limit) => `이번 지시는 ${limit}건만 등록합니다.`;
const NO_IMAGE = '배너 이미지가 없습니다(상담사 프로필에 메인배너 이미지가 등록돼 있지 않음).';
const pathOf = (url) => new URL(url).pathname.toLowerCase().replace(/\/$/, '');
// 노출 위치: 메인은 "<전화상담> 메인 <색>"과 "카테고리 메인 <색>" 두 곳, 타로·사주·신점은 "<전화><타로> <색>" 한 곳
export const mainBannerPositions = ({ color, channel, section }) => (section === '메인' ? [`${channel}상담 메인 ${color}`, `카테고리 메인 ${color}`] : [`${channel}${section} ${color}`]);
// 배너명: 고유번호(세 자리로 맞춤) + 예명. 기존 등록과 같은 꼴("353사랑", "026춘자")
export const mainBannerName = (nick, number) => `${number ? String(number).padStart(3, '0') : ''}${nick}`;
const segmentLabel = (banner) => (banner.color && banner.channel && banner.section ? `${banner.color} ${banner.channel}상담·${banner.section}` : `${banner.sheet || '시트명 없음'}·${banner.sectionText || '카테고리 없음'}`);
// 배너 이미지가 없어 보류한 상담사 명단(담당자에게 그대로 전달할 문장). 프로필에 이미지를 올린 뒤 같은 주차를 다시 등록하면 이 상담사만 새로 등록된다(이미 등록한 배너는 목록에서 가려 건너뛴다)
function imageRequest(banners = []) {
  const list = banners.filter((b) => b.status === HOLD && b.reasons.includes(NO_IMAGE));
  if (!list.length) return '';
  return `배너 이미지 등록 요청 ${list.length}명: ${list.map((b) => `${segmentLabel(b)} ${b.name || b.nick}`).join(', ')}. 상담사 프로필에 메인배너 이미지를 올린 뒤 같은 주차로 "메인배너 등록해줘"를 다시 지시하면 이 상담사만 새로 등록합니다(이미 등록한 배너는 건너뜁니다).`;
}
const rowsText = (lines) => `${lines.slice(0, 10).map((line) => `${line}행`).join(', ')}${lines.length > 10 ? ` 외 ${lines.length - 10}줄` : ''}`;

// 설정 파일: { "sheet": { "id": 시트 주소의 /d/ 뒤 글자, "gid": 탭 번호 } }
export function loadMainBannerConfig(root) {
  const file = join(root, ...MAIN_BANNER_DIR, MAIN_BANNER_CONFIG);
  const example = '{ "sheet": { "id": "<시트 주소의 /d/ 뒤 글자>", "gid": "0" } }';
  if (!existsSync(file)) throw fail(`메인배너 설정 파일이 없습니다: ${WHERE} (예: ${example})`, '설정');
  const sheet = readJson(file)?.sheet;
  if (!sheet?.id || !/^\d+$/.test(String(sheet.gid ?? ''))) throw fail(`메인배너 설정에 등록 명단 시트 위치가 없습니다: ${WHERE} (예: ${example})`, '설정');
  return { sheet: { id: String(sheet.id), gid: String(sheet.gid) } };
}

// ── 등록 명단 시트 읽기 ──────────────────────────────────────────────────────
// 광고 시작일 칸("2026. 12. 14 오전 12:00:00", "2026-12-14")에서 날짜만 읽는다. 읽지 못하면 ''
function dateOf(text) {
  const [, y, m, d] = String(text || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/) || [];
  return y && validDate(Number(y), Number(m), Number(d)) ? ymd(Number(y), Number(m), Number(d)) : '';
}

// 시트의 한 줄 → 배너 하나(상담사 한 명 × 한 구간)
function readRow(row, week) {
  const color = COLORS.find((c) => row.sheet.includes(c)) || '', channel = CHANNELS.find((c) => row.sheet.includes(c)) || '';
  const section = SECTIONS.find((s) => row.section.includes(s)) || '';
  const known = Boolean(color && channel && section);
  const banner = {
    line: row.line, week: weekLabel(week), startDate: week.start, endDate: addDays(week.end, 1), sheet: row.sheet, sectionText: row.section, color, channel, section,
    segment: known ? `${color}-${channel}-${section}` : '', nick: row.nick, tab: TAB[color] || '', type: TYPE[`${color}|${channel}`] || '', typeText: color && channel ? `${channel}상담 ${color}` : '',
    positions: known ? mainBannerPositions({ color, channel, section }) : [], code: '', number: '', shownNick: '', itCode: '', name: '', status: READY, reasons: [], notes: [],
  };
  if (!row.nick) hold(banner, '상담사 이름이 비어 있습니다.');
  if (!row.sheet) hold(banner, '시트명이 비어 있습니다.');
  else if (!color || !channel) hold(banner, `시트명 "${row.sheet}"에서 그린·퍼플, 전화·채팅 구분을 읽지 못했습니다.`);
  if (!row.section) hold(banner, '카테고리가 비어 있습니다.');
  else if (!section) hold(banner, `카테고리 "${row.section}"이(가) 메인·타로·사주·신점이 아닙니다.`);
  if (row.start && !row.started) hold(banner, `광고 시작일 "${row.start}"을(를) 날짜로 읽지 못했습니다.`);
  else if (row.started && row.started !== week.start) hold(banner, `광고 시작일(${row.started})이 광고 주차의 시작일(${week.start})과 다릅니다.`);
  return banner;
}

// 시트에서 지시한 주차의 줄만 읽어 배너별 입력값을 만든다(상담사 확인 전). 시트의 줄 순서가 등록 순서다.
// weeks를 주면 그 주차를, 아니면 지시(request)의 기간(없으면 다음 주)을 본다. 반환: { payload, errors, warnings }
export async function readMainBannerSheet(root, { aside, request = '', weeks = null, today = todayKst() } = {}) {
  const errors = [], warnings = [];
  const payload = { driver: MAIN_BANNER_DRIVER, version: 1, source: '메인배너 등록 명단 시트', weeks: [], startTime: TIME, endTime: TIME, banners: [] };
  try {
    const config = loadMainBannerConfig(root);
    if (!aside?.sheetCsv) throw fail('등록 명단 시트를 읽으려면 Aside가 필요합니다. Aside 앱을 설치하고 구글 계정으로 로그인해 주세요.', '등록 명단');
    payload.weeks = (weeks || listWeeks(request, today)).map(({ start, end }) => ({ start, end }));
    if (payload.weeks.length > 1) throw fail(`메인배너 등록은 한 주차씩만 합니다(지시한 기간: ${payload.weeks.length}개 주차). 한 주차만 지시해 주세요. 예: "${shortWeek(weekLabel(payload.weeks[0]))} 메인배너 등록해줘"`, '주차');
    const [week] = payload.weeks;
    const table = await aside.sheetCsv(config.sheet.id, config.sheet.gid);
    const head = (table[0] || []).map(squash);
    const cols = Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, head.indexOf(squash(name))]));
    const missing = Object.entries(COLUMNS).filter(([key]) => key !== 'start' && cols[key] < 0).map(([, name]) => name);
    if (missing.length) throw fail(`등록 명단 시트의 첫 줄에 ${missing.join(', ')} 열이 없습니다(첫 줄: ${(table[0] || []).map(clean).filter(Boolean).join(', ') || '빈 줄'}).`, '등록 명단');

    const inSheet = new Map(), blankWeek = [], badWeek = [];
    table.slice(1).forEach((cells, index) => {
      const at = (col) => (col < 0 ? '' : clean(cells[col]));
      const row = { line: index + 2, start: at(cols.start), week: at(cols.week), sheet: at(cols.sheet), section: at(cols.section), nick: at(cols.nick) };
      if (!row.week && !row.sheet && !row.section && !row.nick) return;
      if (!row.week) { blankWeek.push(row.line); return; }
      let period;
      try { period = parseBannerPeriod(row.week, { today }); } catch { badWeek.push(row.line); return; }
      // 연도는 광고 시작일에 적힌 해를 쓴다(광고 주차에는 월·일만 있다)
      row.started = dateOf(row.start);
      const start = row.started && row.started.slice(5) === period.startDate.slice(5) ? row.started : period.startDate;
      const label = `${start}~${addDays(start, period.days - 1)}`;
      inSheet.set(label, (inSheet.get(label) || 0) + 1);
      if (label === weekLabel(week)) payload.banners.push(readRow(row, week));
    });
    if (blankWeek.length) warnings.push(`광고 주차가 비어 있어 읽지 않은 줄: ${rowsText(blankWeek)}`);
    if (badWeek.length) warnings.push(`광고 주차를 기간으로 읽지 못해 건너뛴 줄: ${rowsText(badWeek)}`);
    if (!payload.banners.length) errors.push(`등록 명단 시트에 ${week.start} ~ ${week.end} 주차의 줄이 없습니다. 시트에 있는 주차: ${[...inSheet].map(([label, count]) => `${shortWeek(label)}(${count}줄)`).join(', ') || '없음'}`);
    else if (week.end < today) warnings.push(`${week.start} ~ ${week.end} 주차는 이미 지난 기간입니다. 지난 기간이 맞는지 확인해 주세요.`);
    for (const [again, first] of repeated(payload.banners.filter((b) => b.segment && b.nick), (b) => `${b.segment}|${squash(b.nick)}`)) {
      hold(again, `같은 구간에 같은 상담사가 두 번 있습니다(${first.line}행, ${again.line}행).`);
    }
  } catch (error) {
    if (!(error instanceof BannerError)) throw error;
    errors.push(stepMessage(error));
  }
  return { payload, errors, warnings };
}

// ── 관리자 화면에서 읽기(조회만) ─────────────────────────────────────────────
// 등록 창의 상담사 검색과 같은 조회를 예명마다 한다. 반환: Map(예명 → [{ code, nick, number, category, call, chat, image, itCode }])
const SEARCH_AT_ONCE = 4;
async function searchCounselors(page, nicks, signal) {
  const search = (keyword) => page.evaluate((word) => new Promise((resolve) => {
    /* global AppCsrfAjax, A_URL */
    if (typeof AppCsrfAjax !== 'function' || typeof A_URL === 'undefined') { resolve({ error: 'missing' }); return; }
    const timer = setTimeout(() => resolve({ error: 'timeout' }), 15000);
    try {
      const ajax = new AppCsrfAjax();
      ajax.url = `${A_URL}api/callee/getSearchCalleeForBanner`;
      ajax.sendAjax({ loading: false, sendData: { keyword: word } }, (data) => {
        clearTimeout(timer);
        if (!data || data.response !== 'success') { resolve({ error: 'failed' }); return; }
        resolve({ items: (data.items || []).map((item) => ({
          code: item.ce_code || '', nick: item.it_nick || '', number: String(item.it_060_code || ''), category: item.it_category_name || '',
          call: item.ce_item_call === 'Y', chat: item.ce_item_chat === 'Y', image: Boolean(item.it_banner_img), itCode: item.it_code || '',
        })) });
      });
    } catch (error) { clearTimeout(timer); resolve({ error: String(error && error.message || error) }); }
  }), keyword);
  const found = new Map();
  for (let at = 0; at < nicks.length; at += SEARCH_AT_ONCE) {
    signal?.throwIfAborted();
    const batch = nicks.slice(at, at + SEARCH_AT_ONCE);
    const results = await Promise.all(batch.map((nick) => search(nick).catch((error) => ({ error: errorLine(error, 80) }))));
    for (const [index, result] of results.entries()) {
      if (result.error === 'missing') throw fail('관리자 배너관리 화면의 상담사 검색을 쓸 수 없습니다. 화면이 바뀌었는지, 로그인이 풀리지 않았는지 확인해 주세요.', '상담사 확인');
      found.set(batch[index], result);
    }
  }
  return found;
}

// 검색 결과를 배너에 붙인다: 상담사 코드·고유번호·배너명. 상담사를 가릴 수 없거나 그 상담 방식 아이템·배너 이미지가 없으면 그 배너만 보류한다
export function applyCounselors(banners, found) {
  for (const banner of banners.filter(isReady)) {
    const result = found.get(banner.nick) || { error: 'none' };
    if (result.error) { hold(banner, `관리자 화면에서 상담사를 조회하지 못했습니다(${result.error === 'timeout' ? '응답 없음' : '조회 실패'}). 다시 실행해 주세요.`); continue; }
    const key = CHANNEL_KEY[banner.channel];
    const exact = result.items.filter((item) => squash(item.nick) === squash(banner.nick));
    // 예명이 같은 상담사가 여럿이면 그 상담 방식의 아이템이 있는 한 명으로 가린다
    const able = exact.filter((item) => item[key]);
    const mine = exact.length > 1 && able.length === 1 ? able : exact;
    if (!mine.length) { hold(banner, `관리자 화면에서 상담사를 찾지 못했습니다(검색 결과: ${result.items.map((item) => item.nick).slice(0, 5).join(', ') || '없음'}).`); continue; }
    if (mine.length > 1) { hold(banner, `예명이 같은 상담사가 ${mine.length}명이라 가릴 수 없습니다: ${mine.map((item) => `${item.nick}(${item.number || '번호 없음'}, ${item.category || '분야 없음'})`).join(', ')}.`); continue; }
    const [counselor] = mine;
    Object.assign(banner, { code: counselor.code, number: counselor.number, shownNick: counselor.nick, itCode: counselor.itCode, name: mainBannerName(counselor.nick, counselor.number) });
    if (!counselor[key]) hold(banner, `${banner.channel}상담 아이템이 없어 배너종류 "${banner.typeText}"을(를) 고를 수 없습니다.`);
    if (!counselor.image) hold(banner, NO_IMAGE);
    if (banner.section !== '메인' && counselor.category && counselor.category !== banner.section) banner.notes.push(`상담사의 분야는 ${counselor.category}`);
  }
}

// 배너 목록(배너종류·등급으로 걸러 최신순, 쪽마다 20줄)에서 대상 주차 무렵의 줄을 읽는다. 화면을 옮기지 않고 같은 창에서 받아 온다.
// 반환: [{ name, type, place, link, start, end }]. pages: 읽을 쪽 수(없으면 대상 주차보다 한참 앞선 줄만 남을 때까지)
const LIST_PAGES = 15, LIST_ROWS = 20, LIST_BACK_DAYS = 28;
async function listedMainBanners(page, listUrl, banners, pages = 0) {
  const read = (path) => page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (doc.querySelector('input[type=password]')) return { error: 'login' };
    const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    const head = [...doc.querySelectorAll('table thead th, table thead td')].map(text);
    const cols = { name: head.indexOf('배너명'), type: head.indexOf('배너종류'), place: head.indexOf('노출위치'), link: head.indexOf('링크 URL'), period: head.indexOf('노출일정') };
    if (Object.values(cols).some((index) => index < 0)) return { error: `columns:${head.join(',')}` };
    return { rows: [...doc.querySelectorAll('table tbody tr')].filter((tr) => tr.children.length >= head.length).map((tr) => {
      const dates = text(tr.children[cols.period]).match(/\d{4}-\d{2}-\d{2}/g) || [];
      return { name: text(tr.children[cols.name]), type: text(tr.children[cols.type]), place: text(tr.children[cols.place]), link: text(tr.children[cols.link]), start: dates[0] || '', end: dates[1] || '' };
    }) };
  }, path);
  const rows = [];
  const kinds = unique(banners.map((banner) => `${CHANNEL_KEY[banner.channel]}|${banner.tab}|${banner.startDate}`));
  for (const kind of kinds) {
    const [type, tab, start] = kind.split('|');
    const oldest = addDays(start, -LIST_BACK_DAYS);
    for (let number = 1; number <= (pages || LIST_PAGES); number++) {
      const result = await read(`${listUrl.pathname.replace(/\/$/, '')}/?bng_type=${type}&bng_second_type=${tab}&page=${number}`);
      if (result.error === 'login') throw loginLostError('목록 읽기');
      if (result.error) throw fail(`배너 목록을 읽지 못했습니다(${result.error}). 화면이 바뀌었는지 확인해 주세요.`, '목록 읽기');
      rows.push(...result.rows);
      if (result.rows.length < LIST_ROWS || result.rows.every((row) => row.start && row.start < oldest)) break;
    }
  }
  return rows;
}
// 목록의 줄이 이 배너와 같은 것인지: 같은 배너종류·같은 노출 위치·같은 상담사이고 노출 기간이 겹친다(사람이 먼저 올린 배너도 같은 것으로 본다)
export function sameMainBanner(row, banner) {
  const samePlace = squash(row.place) === squash(banner.positions.join(''));
  const sameCounselor = squash(row.name).replace(/^\d+/, '') === squash(banner.shownNick || banner.nick) || Boolean(banner.itCode && row.link.endsWith(banner.itCode));
  return squash(row.type) === squash(banner.typeText) && samePlace && sameCounselor && row.start < banner.endDate && row.end > banner.startDate;
}

// 등록 전 확인: 시트를 읽고, 관리자 화면(page)에서 상담사·이미지와 이미 등록된 배너를 확인해 확정 입력값을 만든다. 관리자 화면에는 아무것도 입력하지 않는다.
// errors가 있으면 등록을 시작하지 않는다(일부 배너의 보류는 errors가 아니다). 반환: { payload, errors, warnings }
export async function readMainBannerInputs(root, { page, aside, request = '', target = MAIN_BANNER_URL, limit = listBannerLimit(request), signal = null, today = todayKst() } = {}) {
  const { payload, errors, warnings } = await readMainBannerSheet(root, { aside, request, today });
  if (limit) payload.limit = limit;
  if (errors.length) return { payload, errors, warnings };
  try {
    const listUrl = new URL(target);
    if (pathOf(page.url()) !== pathOf(listUrl)) await page.goto(String(listUrl), { waitUntil: 'domcontentloaded' });
    const found = await searchCounselors(page, unique(payload.banners.filter(isReady).map((banner) => banner.nick)), signal);
    applyCounselors(payload.banners, found);
    const ready = payload.banners.filter(isReady);
    const listed = ready.length ? await listedMainBanners(page, listUrl, ready) : [];
    for (const banner of ready) { const row = listed.find((item) => sameMainBanner(item, banner)); if (row) skip(banner, listedNote(row)); }
  } catch (error) {
    if (!(error instanceof BannerError)) throw error;
    errors.push(stepMessage(error));
  }
  // "한 개만"처럼 건수를 정한 지시면 앞에서부터 그만큼만 등록 대상으로 두고 나머지는 이번에 건너뛴다
  if (limit) for (const banner of payload.banners.filter(isReady).slice(limit)) skip(banner, limitNote(limit));
  if (!errors.length && !payload.banners.some(isReady)) errors.push(`등록할 메인배너가 없습니다(건너뜀 ${countStatus(payload.banners, SKIP)}건, 확인 필요 ${countStatus(payload.banners, HOLD)}건).`);
  return { payload, errors, warnings };
}

// ── 사람이 읽는 글 ───────────────────────────────────────────────────────────
const NAMES_SHOWN = 40;
const shortList = (items) => `${items.slice(0, NAMES_SHOWN).join(', ')}${items.length > NAMES_SHOWN ? ` 외 ${items.length - NAMES_SHOWN}건` : ''}`;
// 구간(시트명 × 카테고리)별로 시트 순서를 지켜 묶는다
const bySegment = (banners) => { const groups = new Map(); for (const banner of banners) { const label = segmentLabel(banner); groups.set(label, [...(groups.get(label) || []), banner]); } return groups; };

// 사람이 읽는 등록 전 확인표(대시보드 확인 질문·업무 보고에 그대로 쓴다)
export function mainBannerPreview({ payload, errors = [], warnings = [] }) {
  const banners = payload.banners || [], [week] = payload.weeks || [];
  const count = (status) => countStatus(banners, status);
  const lines = [`메인배너 등록 전 확인(자료: ${payload.source || '등록 명단 시트'}): ${week ? `${week.start} ~ ${week.end} 주차` : '주차 없음'} · ${READY} ${count(READY)}건 · ${SKIP} ${count(SKIP)}건 · ${HOLD} ${count(HOLD)}건`];
  if (banners.length) lines.push(`노출 일정: ${banners[0].startDate} ${payload.startTime} ~ ${banners[0].endDate} ${payload.endTime} (종료는 주차 마지막 날의 다음 날, 기존 등록과 같음) · 상담사마다 배너 하나 · 배너명은 고유번호+예명`);
  // 건수를 정한 지시로 이번에 미룬 배너는 이름을 늘어놓지 않고 건수만 적는다
  const later = banners.filter((b) => b.status === SKIP && b.reasons[0] === limitNote(payload.limit));
  for (const [label, group] of bySegment(banners)) {
    const ready = group.filter(isReady), skipped = group.filter((b) => b.status === SKIP && !later.includes(b)), held = group.filter((b) => b.status === HOLD);
    if (!ready.length && !skipped.length && !held.length) continue;
    lines.push(`■ ${label} (시트 ${group.length}명${group[0].positions.length ? ` → ${group[0].positions.join(', ')}` : ''})`);
    if (ready.length) lines.push(`   ${READY} ${ready.length}건(등록 순서): ${ready.map((b) => `${b.name}${b.notes.length ? `(${b.notes.join(', ')})` : ''}`).join(', ')}`);
    if (skipped.length) lines.push(`   ${SKIP} ${skipped.length}건: ${skipped.map((b) => `${b.name || b.nick} — ${b.reasons.join(' ')}`).join(' / ')}`);
    lines.push(...held.map((b) => `   ⚠ ${HOLD} ${b.line}행 ${b.nick || '(이름 없음)'}: ${b.reasons.join(' ')}`));
  }
  if (count(HOLD)) lines.push('확인 필요로 표시한 배너는 등록하지 않습니다. 나머지만 등록합니다.');
  if (later.length) lines.push(`${limitNote(payload.limit)} 나머지 ${later.length}건은 이번에 등록하지 않습니다.`);
  const request = imageRequest(banners);
  if (request) lines.push(request);
  if (payload.dryRun) lines.push('시험 입력: 등록 창에 상담사·배너명·배너종류·노출 위치·일정을 입력해 대조만 하고 저장(Submit)은 누르지 않습니다.');
  return [...lines, ...noticeLines(warnings, errors)].join('\n');
}

// 실행 결과를 사람이 읽는 요약으로(업무 보고·기록용)
export function mainBannerSummary(payload, result) {
  const left = (payload.banners || []).filter((b) => b.status === HOLD && !b.reasons.includes(NO_IMAGE));
  const request = imageRequest(payload.banners);
  const leftNote = `${left.length ? ` 등록 전 확인에서 보류한 배너 ${left.length}건: ${shortList(left.map((b) => `${segmentLabel(b)} ${b.nick}(${b.reasons[0]})`))}.` : ''}${request ? ` ${request}` : ''}`;
  const skipped = result.results.filter((r) => r.status === SKIP);
  const skipNote = skipped.length ? ` 이미 목록에 있어 건너뛴 배너 ${skipped.length}건.` : '';
  if (result.dryRun) return `시험 입력 완료(저장하지 않음): 메인배너 ${result.count}건을 등록 창에 입력해 보고 상담사·배너명·배너종류·노출 위치·일정이 입력과 일치함을 확인했습니다.${skipNote}${leftNote}`;
  if (!result.registered.length) return `새로 등록한 메인배너가 없습니다.${skipNote}${leftNote}`;
  return `등록 완료, 배너 목록에서 상담사·배너종류·노출 위치·기간 반영 확인: ${result.registered.length}건(시트 순서대로 등록).${skipNote}${leftNote}${alertText(result.dialogs)}`;
}

// 확정 입력값(등록 전 확인 단계가 쓴 JSON)의 명단·순서가 지금 시트와 같은지 검사한다. 확인 뒤 시트가 바뀌었으면 등록하지 않는다.
// 상담사·이미지 확인 결과는 확정 입력값의 것을 쓰고(등록 창에서 상담사 코드와 이미지를 다시 확인한다), 이미 등록된 배너는 등록할 때 목록에서 다시 가린다
export async function checkMainBannerPayload(root, payload, options = {}) {
  await confirmPayload(payload, {
    driver: MAIN_BANNER_DRIVER, name: '메인배너', stage: '등록 전 확인',
    read: () => readMainBannerSheet(root, { ...options, weeks: payload?.weeks }),
    fingerprint: (p) => (p.banners || []).map((b) => [b.week, b.sheet, b.sectionText, b.nick]),
    source: '등록 명단 시트의 명단이나 순서',
  });
  return { ...payload, dryRun: payload.dryRun === true };
}

// 등록 전 확인 단계(자동 조회): 시트와 관리자 화면을 읽어 확정 입력값과 확인표를 업무 폴더에 쓴다. 관리자 화면에는 아무것도 입력하지 않는다
const inputRunner = (dryRun) => async ({ page, aside, root, target = MAIN_BANNER_URL, request = '', output, signal = null, today = todayKst() }) => {
  const { payload, errors, warnings } = await readMainBannerInputs(root, { page, aside, request, target, signal, today });
  const full = { ...payload, dryRun, errors, warnings, createdAt: new Date().toISOString() };
  // 문제가 있어도 멈추지 않고 확인표로 알린다(등록은 확정 입력값 검사가 막는다)
  return { summary: writeInputCheck(output, full, { preview: mainBannerPreview, ready: `(등록 대상 ${countStatus(payload.banners, READY)}건)` }) };
};
export const runMainBannerInput = inputRunner(false), runMainBannerInputDry = inputRunner(true);

// ── 화면 조작 ────────────────────────────────────────────────────────────────
const resultOf = (banner) => ({ line: banner.line, segment: segmentLabel(banner), nick: banner.nick, name: banner.name });
const visibleName = (page) => page.locator('#bn_name').locator('visible=true');

// 배너추가 → 등급 탭. 탭을 누르면 화면이 배너종류 목록을 새로 받아 오므로 받은 뒤에 이어 간다
async function openPopup(run, banner) {
  const { page } = run;
  const stop = (message) => fail(message, '등록 창');
  if (!run.onList() || await visibleName(page).count()) await run.openList();
  await page.locator('.banner-popup-insert').locator('visible=true').first().click({ timeout: 10000 }).catch(() => { throw stop('"배너추가" 버튼을 찾지 못했습니다.'); });
  const name = visibleName(page).last();
  await name.waitFor({ state: 'visible', timeout: 10000 }).catch(() => { throw stop('배너 등록 창(배너명 칸)이 열리지 않았습니다.'); });
  const tab = page.locator(`a.banner-tab[data-tab="${banner.tab}"]`).locator('visible=true').first();
  if (!await tab.count()) throw stop(`"${banner.color}" 탭을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`);
  const loaded = page.waitForResponse((response) => response.url().includes('getAllBannerTypeByLevel'), { timeout: 8000 }).catch(() => null);
  await tab.click();
  await loaded;
  const type = page.locator('#popBngType');
  if (!await poll(20, 250, () => type.locator(`option[value="${banner.type}"]`).count())) {
    throw stop(`배너종류 목록에 "${banner.typeText}"이(가) 없습니다. 항목: ${(await type.locator('option').allInnerTexts().catch(() => [])).map(clean).filter(Boolean).join(' / ')}`);
  }
  return { name, type };
}

// 상담사를 예명으로 검색해 "예명 (고유번호)" 항목을 고르고, 화면에 들어간 상담사 코드와 배너 이미지를 확인한다
async function selectCounselor({ page }, banner) {
  const stop = (message) => fail(message, '상담사 선택');
  const search = page.locator('#search_callee_input').locator('visible=true').first();
  if (!await search.count()) throw stop('상담사 검색 칸을 찾지 못했습니다.');
  const wanted = squash(`${banner.shownNick} (${String(banner.number).padStart(3, '0')})`);
  const items = page.locator('#callee_autocomplete_dropdown .callee-dropdown-item');
  const texts = () => items.evaluateAll((els) => els.map((el) => (el.offsetWidth || el.offsetHeight ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '')));
  // 검색은 키를 뗄 때 시작한다(한글은 키 누름 없이 글자만 들어가므로 신호를 따로 보낸다)
  await search.fill(banner.shownNick);
  await search.evaluate((el) => el.dispatchEvent(new Event('keyup', { bubbles: true })));
  const shown = await poll(20, 300, texts, (list) => list.some((text) => squash(text) === wanted));
  const index = shown.findIndex((text) => squash(text) === wanted);
  if (index < 0) throw stop(`검색 결과에 "${banner.shownNick} (${banner.number})"이(가) 없습니다. 검색 결과: ${shown.filter(Boolean).slice(0, 5).join(' / ') || '없음'}`);
  const detail = page.waitForResponse((response) => response.url().includes('getCalleeInfoForBanner'), { timeout: 15000 }).then((response) => response.json()).catch(() => null);
  await items.nth(index).dispatchEvent('mousedown');
  const code = await poll(15, 200, () => page.locator('#bn_ce_code').inputValue().catch(() => ''), (value) => value === banner.code);
  if (code !== banner.code) throw stop(`상담사를 골랐지만 화면의 상담사 코드가 확인한 것과 다릅니다(화면 "${code || '없음'}").`);
  const info = (await detail)?.item;
  if (!info) throw stop('상담사 정보(분야·태그·배너 이미지)를 화면이 받아 오지 못했습니다.');
  if (!info.it_banner_img) throw fail(`${NO_IMAGE} 저장하지 않았습니다.`, '배너 이미지');
}

// 화면의 노출 위치 버튼: [{ text, checked }]
const shownPositions = (page) => page.locator('#divBngPosition label.bng-position-btn').evaluateAll((els) => els.map((el) => ({ text: (el.textContent || '').replace(/\s+/g, ' ').trim(), checked: Boolean(el.querySelector('input')?.checked) })));
// 배너종류를 고르면 화면이 그 종류의 노출 위치 버튼을 받아 온다. 정해진 위치만 켠다
async function choosePlace({ page }, form, banner) {
  const stop = (message) => fail(message, '노출 위치');
  if (await form.type.isDisabled()) throw stop('배너종류 칸이 잠겨 있습니다(상담사 선택이 반영되지 않음).');
  await form.type.selectOption(banner.type).catch(() => { throw stop(`배너종류 "${banner.typeText}"을(를) 고르지 못했습니다(이 상담사에게 ${banner.channel}상담 아이템이 없을 수 있습니다).`); });
  const has = (list, position) => list.some((box) => squash(box.text) === squash(position));
  const list = await poll(20, 250, () => shownPositions(page), (boxes) => banner.positions.every((position) => has(boxes, position)));
  const missing = banner.positions.filter((position) => !has(list, position));
  if (missing.length) throw stop(`노출 위치 버튼 "${missing.join(', ')}"을(를) 찾지 못했습니다. 화면의 버튼: ${list.map((box) => box.text).join(' / ') || '없음'}`);
  for (const [index, box] of list.entries()) {
    if (banner.positions.some((position) => squash(position) === squash(box.text)) !== box.checked) await page.locator('#divBngPosition label.bng-position-btn').nth(index).click();
  }
}

// 상담 스타일·상담 분야 태그: 화면이 상담사 프로필의 태그를 채운다. 예전 실행기처럼 앞의 두 개를 짧은 것부터(같으면 가나다순) 놓는다. 반환: { style, field }
async function orderTags({ page }) {
  const chips = (prefix) => page.locator(`#${prefix}_selected .tag-chip`);
  await poll(10, 200, () => chips('pg_style').count());
  const tags = await page.evaluate(() => Object.fromEntries([['style', 'pg_style'], ['field', 'pg_field']].map(([key, prefix]) => {
    const box = document.getElementById(`${prefix}_selected`);
    const text = (el) => (el.textContent || '').replace(/\s+/g, '');
    const [first, second] = box ? box.querySelectorAll('.tag-chip') : [];
    if (first && second && (text(first).length > text(second).length || (text(first).length === text(second).length && text(first).localeCompare(text(second), 'ko') > 0))) box.insertBefore(second, first);
    return [key, box ? [...box.querySelectorAll('.tag-chip')].map(text) : []];
  })));
  const empty = [['style', '상담 스타일'], ['field', '상담 분야']].filter(([key]) => !tags[key].length).map(([, label]) => label);
  if (empty.length) throw fail(`${empty.join('·')} 태그가 없습니다. 상담사 프로필의 태그를 확인해 주세요. 저장하지 않았습니다.`, '태그');
  return tags;
}

// 노출 일정: 날짜는 달력이 붙은 칸이라 한 글자씩 넣고, 시각은 기본값(00:00:01)이 아닐 때만 고친다
async function fillSchedule({ page }, form, banner) {
  const stop = (value) => fail(`노출 일정 칸에 ${value}을(를) 넣지 못했습니다.`, '노출 일정');
  for (const [id, value] of [['#bn_startdate', banner.startDate], ['#bn_enddate', banner.endDate]]) {
    const box = page.locator(id).first();
    if (!await box.count() || !await setField(box, value)) throw stop(value);
  }
  for (const id of ['#bn_starttime', '#bn_endtime']) {
    const box = page.locator(id).first();
    if (clean(await box.inputValue().catch(() => '')) !== TIME && !await setValue(box, TIME)) throw stop(TIME);
  }
  // 달력이 떠 있으면 다른 칸을 가리므로 배너명 칸을 눌러 닫는다
  await form.name.click().catch(() => {});
  await sleep(300);
}

// 저장 전 대조: 확정 입력값과 화면 값의 차이 목록(비어 있으면 일치)
async function formDiffs({ page }, form, banner) {
  const value = (id) => page.locator(id).first().inputValue().catch(() => '');
  const diffs = [];
  if (clean(await form.name.inputValue()) !== banner.name) diffs.push(`배너명: 화면 "${await form.name.inputValue()}"`);
  if (await value('#bn_ce_code') !== banner.code) diffs.push(`상담사 코드: 화면 "${await value('#bn_ce_code')}"`);
  if (await value('#bn_tab_type') !== banner.tab) diffs.push(`등급 탭: 화면 "${await value('#bn_tab_type')}"`);
  if (await form.type.inputValue() !== banner.type) diffs.push(`배너종류: 화면 "${await form.type.inputValue()}"`);
  const checked = (await shownPositions(page)).filter((box) => box.checked).map((box) => box.text);
  if (checked.map(squash).sort().join('|') !== banner.positions.map(squash).sort().join('|')) diffs.push(`노출 위치: 화면에 켜진 항목 "${checked.join(', ') || '없음'}"`);
  const shown = [await value('#bn_startdate'), await value('#bn_starttime'), await value('#bn_enddate'), await value('#bn_endtime')];
  if (shown.join(' ') !== [banner.startDate, TIME, banner.endDate, TIME].join(' ')) diffs.push(`노출 일정: 화면 "${shown[0]} ${shown[1]} ~ ${shown[2]} ${shown[3]}"`);
  return diffs;
}

// 저장을 누른다(화면이 확인 창을 띄우고, 저장되면 알림 뒤 목록을 새로 연다). 반환: 그사이 뜬 화면 알림
async function save(run, banner) {
  const { page, signal } = run;
  const button = page.locator('#btn_banner_submit').locator('visible=true').first();
  await run.submitting(async () => {
    try { await pressAndSettle(page, button); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw new BannerError(`저장 중 문제가 생겼습니다(${errorLine(error, 160)}). 실제로 저장됐는지 관리자 배너 목록에서 확인해 주세요.`, { step: '저장', submitted: true, details: { pending: banner.name } });
    }
  });
  return run.takeDialogs();
}

// 저장 뒤 목록 첫 쪽에 이 배너의 줄이 나타나는지 본다(새 배너가 맨 앞에 온다. 몇 번 다시 읽는다)
const CONFIRM_TRIES = 4, CONFIRM_PAGES = 1;
async function confirmListed(run, banner, alerts) {
  const found = await poll(CONFIRM_TRIES, afterFirst(2000), async () => (await listedMainBanners(run.page, run.listUrl, [banner], CONFIRM_PAGES).catch(() => [])).some((row) => sameMainBanner(row, banner)));
  if (found) return;
  throw new BannerError(`저장을 눌렀지만 배너 목록에서 "${banner.name}"(${banner.typeText}, ${banner.positions.join('·')}, ${banner.startDate} ~ ${banner.endDate})을(를) 찾지 못했습니다.${alertNote(alerts)}`,
    { step: '반영 확인', submitted: true, details: { pending: banner.name } });
}

// 배너 하나: 등록 창 열기 → 상담사 → 배너명 → 배너종류·노출 위치 → 태그 순서 → 일정 → 대조 → (시험 입력이면 닫고 끝) 저장 → 목록 확인
async function registerOne(run, banner, label, first) {
  const { step, page } = run;
  step(`등록 창 열기 ${label}`);
  const form = await openPopup(run, banner);
  step(`상담사 선택 ${label}`);
  await selectCounselor(run, banner);
  if (!await setValue(form.name, banner.name)) throw fail('배너명을 입력하지 못했습니다.', '배너명');
  step(`배너종류 ${banner.typeText} · 노출 위치 ${banner.positions.join(', ')}`);
  await choosePlace(run, form, banner);
  const tags = await orderTags(run);
  step(`노출 일정 ${banner.startDate} ${TIME} ~ ${banner.endDate} ${TIME}`);
  await fillSchedule(run, form, banner);
  step(`저장 전 대조 ${label}`);
  const diffs = await formDiffs(run, form, banner);
  // 증빙 화면은 첫 배너만 남긴다(배너가 많다)
  if (first) await run.keepShot(`main-${banner.line}-before-save`);
  if (diffs.length) throw new BannerError(`저장 전 대조에서 입력값과 화면이 다릅니다(${label}): ${diffs.join(' · ')}. 저장하지 않았습니다.`, { step: '저장 전 대조', details: { diffs } });
  if (!await page.locator('#btn_banner_submit').locator('visible=true').count()) throw fail(`저장(Submit) 버튼을 찾지 못했습니다. 저장하지 않았습니다. 화면: ${await screenNote(page.locator('body'))}`, '저장');
  if (run.payload.dryRun) { await closeModal(page, page.locator('#myModal')); return { tags }; }

  step(`저장 ${label}`);
  const alerts = await save(run, banner);
  step(`목록에서 반영 확인 ${label}`);
  await confirmListed(run, banner, alerts);
  await run.markRegistered(banner.name);
  return { tags };
}

function unfinishedError(results, stopped) {
  const pending = stopped.find((r) => r.pending)?.pending;
  const LINES = 30;
  const lines = stopped.slice(0, LINES).map((r) => `- ${r.segment} ${r.nick}(${r.line}행): ${r.status}${r.reason ? ` — ${r.reason}` : ''}`);
  if (stopped.length > LINES) lines.push(`- 외 ${stopped.length - LINES}건`);
  const finished = results.filter((r) => r.status === DONE).length;
  return new BannerError(`메인배너 ${results.length}건 가운데 ${stopped.length}건을 끝내지 못했습니다(등록 완료 ${finished}건, 이미 있어 건너뜀 ${results.filter((r) => r.status === SKIP).length}건).\n${lines.join('\n')}`, {
    step: '결과', submitted: stopped.some((r) => r.submitted), details: { results, ...(pending ? { pending } : {}) },
  });
}

// 등록 실행. 등록 대상 배너를 시트 순서대로 하나씩 처리하고, 한 배너가 실패해도 나머지 배너는 계속한다(연달아 실패하면 멈춘다).
// 같은 상담사·배너종류·노출 위치로 기간이 겹치는 배너가 이미 목록에 있으면 만들지 않는다(다시 실행해도 두 번 만들지 않는다).
// hooks: shot(이름), beforeSubmit()/afterSubmit() 저장 전후(확인 창 허용), dialogs() 그사이 뜬 알림, progress([이번에 등록·확인한 배너명])
// 반환: { dryRun, registered, results, dialogs, steps, evidence, count }
// 끝내지 못한 배너가 하나라도 있으면 배너별 결과를 적은 BannerError를 던진다(저장을 누른 뒤 멈춘 배너가 있으면 submitted)
export async function registerMainBanners(page, payload, { url = MAIN_BANNER_URL, hooks = {}, signal = null } = {}) {
  const run = createListRun(page, payload, { url, hooks, signal });
  try {
    run.step('배너관리 화면 열기');
    await run.openList();
    if (!run.onList()) throw fail('배너관리 화면을 열지 못했습니다. 관리자 로그인 상태를 확인해 주세요.', '화면 열기');
    const ready = payload.banners.filter(isReady);
    const listed = ready.length ? await listedMainBanners(page, run.listUrl, ready) : [];
    const results = [], todo = [];
    for (const banner of ready) {
      const row = listed.find((item) => sameMainBanner(item, banner));
      if (row) results.push({ ...resultOf(banner), status: SKIP, reason: listedNote(row) }); else todo.push(banner);
    }

    let failures = 0;
    for (const [index, banner] of todo.entries()) {
      const result = resultOf(banner);
      if (failures >= FAILURES_IN_A_ROW) { results.push({ ...result, status: FAILED, submitted: false, reason: `앞의 배너 ${FAILURES_IN_A_ROW}건이 연달아 실패해 진행하지 않았습니다.` }); continue; }
      const label = `${index + 1}/${todo.length} ${result.segment} ${banner.name}`;
      try {
        results.push({ ...result, status: payload.dryRun ? TRIED : DONE, reason: '', ...await registerOne(run, banner, label, !index) });
        failures = 0;
      } catch (error) {
        if (signal?.aborted) throw error;
        await run.shot(`main-${banner.line}-stopped`);
        results.push(stoppedResult(run, result, error));
        failures += 1;
        // 입력하던 창을 닫아 다음 배너에 남지 않게 한다(저장 버튼은 누르지 않는다)
        if (await visibleName(page).count().catch(() => 0)) await closeModal(page, page.locator('#myModal')).catch(() => {});
      }
    }
    await run.openList().catch(() => {});
    await run.keepShot('main-result');

    const stopped = results.filter((r) => ![DONE, TRIED, SKIP].includes(r.status));
    if (stopped.length) throw unfinishedError(results, stopped);
    return { dryRun: payload.dryRun === true, registered: run.registered, results, dialogs: run.dialogs, steps: run.steps, evidence: run.evidence, count: todo.length };
  } catch (error) {
    if (error instanceof BannerError) throw error;
    await run.shot('error');
    throw run.screenError(error);
  }
}
