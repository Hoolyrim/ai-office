// 홍카페 관리자 「추천테마」(추천배너) 등록(AI 없이 정해진 순서로 입력·저장·확인).
// 예전 로컬 실행기(파이썬·셀레니움)의 추천테마 등록 기준을 옮겼다. 로그인 정보는 다루지 않고 계정 연결의 브라우저 창을 쓴다.
//   1) readThemeInputs: 보관함/광고등록/추천테마 의 확정 엑셀·이미지를 읽어 확정 입력값을 만든다(등록 전 확인).
//   2) registerRecommendedThemes: 확정 입력값대로 테마를 하나씩 입력·저장하고, 저장 뒤 추천테마 목록에서 반영을 확인한다.
// 세 등록 절차가 함께 쓰는 도구는 lib/hongcafe-common.mjs에 있다.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  BannerError, IMAGE_EXT, RECOMMENDED_THEME_DRIVER,
  afterFirst, alertNote, clean, closeButton, confirmPayload, createRun, endedWarning, errorLine, excelReadError, findRows, imageInfo, isDirectory,
  noticeLines, openTable, openWorksheets, pickTwin, poll, quoted, rowHasPeriod, screenNote, setValue, sheetRows, squash, todayKst, twinsError,
  unique, uploadedCount, validDate, ymd,
} from './hongcafe-common.mjs';

export { RECOMMENDED_THEME_DRIVER };
export const THEME_DIR = ['보관함', '광고등록', '추천테마'];
export const THEME_IMAGES = '02_배너이미지';
export const THEME_LIST_URL = 'https://hongcafe.peoplev.co.kr/curation/theme/list';
const WHERE = THEME_DIR.join('/');
// 한 번에 등록하는 주제 수와 주제마다 넣는 상담사 수
const THEME_COUNT = 6, PER_THEME = 10;
// 시트마다 읽는 범위
const SHEET_MAX_ROWS = 1000, SHEET_MAX_COLUMNS = 12;

// 명단의 노출일자 "11/9~12/6" + 공통설정의 연도 → 시작일·종료일. 연말을 넘기면 종료일은 다음 해
export function parseThemePeriod(text, year) {
  const fail = (message) => new BannerError(message, { step: '기간' });
  const raw = String(text ?? '').normalize('NFKC').replace(/\s+/g, '').replace(/[〜∼–—]/g, '~');
  const parts = raw.match(/^(\d{1,2})[/.](\d{1,2})[~-](\d{1,2})[/.](\d{1,2})$/);
  if (!parts) throw fail(`노출일자 형식이 올바르지 않습니다: "${clean(text)}" (예: 11/9~12/6)`);
  const [startMonth, startDay, endMonth, endDay] = parts.slice(1).map(Number);
  const endYear = year + (endMonth * 100 + endDay < startMonth * 100 + startDay ? 1 : 0);
  if (!validDate(year, startMonth, startDay) || !validDate(endYear, endMonth, endDay)) throw fail(`노출일자가 달력에 없는 날짜입니다: "${clean(text)}"`);
  return { startDate: ymd(year, startMonth, startDay), endDate: ymd(endYear, endMonth, endDay) };
}

// ── 입력 자료 읽기 ───────────────────────────────────────────────────────────
// 엑셀의 모든 시트를 { 시트 이름: 글자 표 }로 읽는다
async function readSheets(excel) {
  const sheets = {};
  for (const sheet of await openWorksheets(excel)) {
    sheets[clean(sheet.name)] = sheetRows(sheet, { maxRows: SHEET_MAX_ROWS, columns: Math.min(sheet.columnCount || 0, SHEET_MAX_COLUMNS) });
  }
  return sheets;
}

// 시트의 첫 줄을 열 이름으로 읽는다(열 이름의 빈칸은 무시). 빈 줄은 뺀다. 반환: [{ row: 엑셀 줄 번호, 열이름: 값 }] 또는 시트·열이 없으면 null
function table(sheets, name, required, errors) {
  const rows = sheets[name];
  if (!rows) { errors.push(`엑셀에 "${name}" 시트가 없습니다.`); return null; }
  const header = (rows[0] || []).map(squash);
  const missing = required.filter((column) => !header.includes(column));
  if (missing.length) { errors.push(`"${name}" 시트 첫 줄에 필요한 열이 없습니다: ${missing.join(', ')}`); return null; }
  return rows.slice(1)
    .map((cells, i) => ({ row: i + 2, ...Object.fromEntries(header.map((column, c) => [column, clean(cells[c])]).filter(([column]) => column)) }))
    .filter((item) => Object.entries(item).some(([key, value]) => key !== 'row' && value));
}

// 폴더에 하나뿐인 확정 엑셀을 읽는다. 읽지 못하면 사유를 errors에 적고 null을 돌려준다
async function readBook(dir, payload, loadSheets, errors) {
  const isBook = (entry) => entry.isFile() && /\.xlsx$/i.test(entry.name) && !entry.name.startsWith('~$');
  const books = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(isBook).map((entry) => entry.name).sort() : [];
  if (!books.length) { errors.push(`엑셀 파일이 없습니다: ${WHERE}/ 에 담당자가 전달한 확정 엑셀(.xlsx) 하나를 넣어 주세요.`); return null; }
  if (books.length > 1) { errors.push(`엑셀 파일이 ${books.length}개입니다(${books.join(', ')}). 이번에 등록할 확정 엑셀 하나만 남겨 주세요.`); return null; }
  payload.excel = books[0];
  try { return await (loadSheets || readSheets)(join(dir, books[0])); }
  catch (error) { errors.push(excelReadError(error)); return null; }
}

function readImageFolder(dir, errors) {
  const exists = isDirectory(dir);
  if (!exists) errors.push(`이미지 폴더가 없습니다: ${WHERE}/${THEME_IMAGES}`);
  const names = exists ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && IMAGE_EXT.test(entry.name)).map((entry) => entry.name).sort() : [];
  return { dir, exists, names };
}

// 공통설정 시트의 연도
function readYear(payload, sheets, errors) {
  const settings = table(sheets, '공통설정', ['연도'], errors);
  if (!settings) return;
  const yearText = settings.length === 1 ? settings[0].연도 : '';
  if (/^\d{4}$/.test(yearText)) payload.year = Number(yearText);
  else errors.push('공통설정 A2에 연도를 네 자리 숫자로 한 번 입력해 주세요(예: 2026).');
}

// 명단 시트: 상담사마다 한 줄(테마 주제·노출일자·분야·단계·상담사명)
function readRoster(sheets, errors) {
  const roster = (table(sheets, '명단', ['테마주제', '상담사명', '노출일자'], errors) || []).filter((r) => r.테마주제 || r.상담사명);
  if (sheets.명단 && !roster.length && !errors.some((e) => e.includes('"명단"'))) errors.push('명단 시트에 등록할 상담사가 없습니다.');
  return roster;
}

// 명단의 노출일자(모든 줄이 같아야 한다)와 연도에서 노출 기간을 채운다
function readPeriod(payload, roster, today, errors, warnings) {
  const periods = unique(roster.map((r) => squash(r.노출일자)));
  if (periods.length > 1) {
    errors.push(`명단의 노출일자가 서로 다릅니다(${periods.map((p) => p || '빈 칸').slice(0, 5).join(' / ')}). 모든 줄을 같은 기간으로 맞춰 주세요.`);
    return;
  }
  if (!periods.length || !payload.year) return;
  payload.periodText = clean(roster[0].노출일자);
  try {
    Object.assign(payload, parseThemePeriod(payload.periodText, payload.year));
    if (payload.endDate < today) warnings.push(endedWarning(payload.endDate, today));
    else if (payload.startDate < today) warnings.push(`시작일(${payload.startDate})이 오늘(${today})보다 앞섭니다. 이미 시작된 기간이 맞는지 확인해 주세요.`);
  } catch (error) { errors.push(error.message); }
}

// 테마설정의 한 줄과 명단에서 테마 하나의 확정 입력값을 만든다. 문제는 theme.problems에 적는다.
// taken: 앞선 줄들이 쓴 테마명({ titles: Map(테마명 → 줄 번호) })과 테마번호({ numbers: Set })
function readTheme(row, roster, images, taken) {
  const theme = { no: row.테마번호, title: row.테마명, imageNo: row.이미지번호, image: null, phrases: [row.추천대상1, row.추천대상2], counselors: [], problems: [] };
  const bad = (text) => theme.problems.push(text);
  if (!theme.title) bad(`테마명이 비어 있습니다(테마설정 ${row.row}행).`);
  else if (taken.titles.has(theme.title)) bad(`테마명이 테마설정 ${taken.titles.get(theme.title)}행과 같습니다.`);
  else taken.titles.set(theme.title, row.row);
  if (!theme.no || taken.numbers.has(theme.no)) bad(`테마번호가 비어 있거나 겹칩니다: "${theme.no}"`);
  else taken.numbers.add(theme.no);
  if (theme.phrases.some((phrase) => !phrase)) bad('추천대상 문구 2개 가운데 빈 칸이 있습니다.');

  if (!/^\d+$/.test(theme.imageNo)) bad(`이미지번호는 숫자만 입력해 주세요: "${theme.imageNo}"`);
  else if (images.exists) {
    const found = images.names.filter((name) => name.replace(/\.[^.]+$/, '') === theme.imageNo);
    if (found.length !== 1) bad(`이미지 ${theme.imageNo}번 파일이 ${found.length}개입니다(${THEME_IMAGES} 폴더에 JPG·JPEG·PNG·WEBP 한 개 필요).`);
    else {
      theme.image = imageInfo(images.dir, found[0]);
      if (!theme.image.size) bad(`이미지 파일이 비어 있습니다: ${found[0]}`);
    }
  }

  const mine = theme.title ? roster.filter((r) => r.테마주제 === theme.title) : [];
  theme.counselors = mine.filter((r) => r.상담사명).map((r) => ({ name: r.상담사명, field: r.분야 || '', color: r['단계(퍼플그린)'] || '', level: r['단계(0~6단계)'] || '', row: r.row }));
  const blank = mine.filter((r) => !r.상담사명).map((r) => r.row);
  if (blank.length) bad(`상담사명이 빈 줄이 있습니다(명단 ${blank.join(', ')}행).`);
  if (theme.counselors.length !== PER_THEME) bad(`상담사가 ${theme.counselors.length}명입니다(${PER_THEME}명이어야 함).`);
  const seen = new Map();
  for (const { name, row: line } of theme.counselors) {
    const key = squash(name);
    if (seen.has(key)) bad(`예명이 같은 주제에 두 번 있습니다: ${name} (명단 ${seen.get(key)}행, ${line}행)`);
    else seen.set(key, line);
  }
  return theme;
}

// 입력 폴더를 읽어 확정 입력값과 문제 목록을 만든다. errors가 있으면 등록할 수 없다.
// 엑셀(폴더에 .xlsx 하나): 공통설정(연도), 명단(테마 주제·노출일자·분야·단계·상담사명), 테마설정(테마번호·테마명·이미지번호·추천대상1·2)
export async function readThemeInputs(root, { today = todayKst(), loadSheets = null } = {}) {
  const dir = join(root, ...THEME_DIR);
  const errors = [], warnings = [];
  const payload = { driver: RECOMMENDED_THEME_DRIVER, version: 1, folder: WHERE, excel: '', year: 0, periodText: '', startDate: '', endDate: '', themes: [] };
  const sheets = await readBook(dir, payload, loadSheets, errors);
  const images = readImageFolder(join(dir, THEME_IMAGES), errors);
  if (!sheets) return { payload, errors, warnings };

  readYear(payload, sheets, errors);
  const roster = readRoster(sheets, errors);
  readPeriod(payload, roster, today, errors, warnings);

  const themeRows = (table(sheets, '테마설정', ['테마번호', '테마명', '이미지번호', '추천대상1', '추천대상2'], errors) || [])
    .filter((r) => r.테마명 || r.추천대상1 || r.추천대상2)
    .sort((a, b) => (Number(a.테마번호) || 0) - (Number(b.테마번호) || 0) || a.row - b.row);
  const taken = { titles: new Map(), numbers: new Set() };
  for (const row of themeRows) {
    const theme = readTheme(row, roster, images, taken);
    payload.themes.push(theme);
    errors.push(...theme.problems.map((problem) => `[테마 ${theme.no || '?'} ${theme.title || '제목 없음'}] ${problem}`));
  }
  if (sheets.테마설정 && payload.themes.length !== THEME_COUNT && !errors.some((e) => e.includes('"테마설정"'))) {
    errors.push(`테마설정의 주제가 ${payload.themes.length}개입니다(${THEME_COUNT}개여야 함).`);
  }
  const unknown = unique(roster.map((r) => r.테마주제).filter((title) => !taken.titles.has(title)));
  if (unknown.length && themeRows.length) errors.push(`명단의 테마 주제가 테마설정의 테마명과 다릅니다: ${unknown.map((title) => `"${title || '빈 칸'}"`).slice(0, 6).join(', ')}`);
  return { payload, errors, warnings };
}

// ── 사람이 읽는 글 ───────────────────────────────────────────────────────────
// 사람이 읽는 등록 전 확인표(대시보드 확인 질문·직원 보고에 그대로 쓴다)
export function themePreview({ payload, errors = [], warnings = [] }) {
  const periodNote = payload.periodText ? ` (명단 노출일자 "${payload.periodText}", 연도 ${payload.year})` : '';
  const lines = [
    `엑셀: ${payload.excel || '없음'}`,
    `노출 기간: ${payload.startDate || '?'} ~ ${payload.endDate || '?'} (시각은 관리자 화면에 설정된 값 그대로)${periodNote}`,
    `추천배너(추천테마) ${payload.themes.length}개`,
  ];
  for (const [i, theme] of payload.themes.entries()) {
    lines.push(
      `${i + 1}. ${theme.title || '(제목 없음)'}`,
      `   이미지: ${theme.image?.name || `없음(이미지번호 ${theme.imageNo || '빈 칸'})`}`,
      `   추천대상: ① ${theme.phrases[0] || '없음'} ② ${theme.phrases[1] || '없음'}`,
      `   상담사(${theme.counselors.length}명): ${theme.counselors.map((c) => c.name).join(', ') || '없음'}`,
      ...(theme.problems || []).map((problem) => `   ⚠ ${problem}`),
    );
  }
  if (payload.dryRun) lines.push('시험 입력: 화면에 입력만 해 보고 저장·등록은 누르지 않습니다.');
  return [...lines, ...noticeLines(warnings, errors)].join('\n');
}

// 실행 결과를 사람이 읽는 요약으로(업무 보고·기록용)
export function themeSummary(payload, result) {
  const period = `노출 ${payload.startDate} ~ ${payload.endDate}(시각은 화면에 설정된 값 그대로${result.times?.length ? `: ${result.times.join(' ~ ')}` : ''})`;
  if (result.dryRun) {
    const duplicateNote = result.duplicates.length ? ` 참고: 같은 이름의 테마가 이미 목록에 있습니다(${quoted(result.duplicates)}). 실제 등록 때는 새로 만들지 않습니다.` : '';
    return `시험 입력 완료(저장하지 않음): 추천테마 ${result.count}개를 등록 화면에 입력해 보고 테마명·이미지·추천대상 문구 2개·그룹 날짜·상담사 ${PER_THEME}명씩이 입력과 일치함을 확인했습니다. ${period}.${duplicateNote}`;
  }
  const skipped = result.skipped.length ? ` 이미 목록에 있어 건너뛴 테마 ${result.skipped.length}개: ${quoted(result.skipped)}.` : '';
  if (!result.registered.length) return `새로 등록한 추천테마가 없습니다.${skipped}`;
  const alerts = result.dialogs?.length ? ` 화면 알림: ${unique(result.dialogs.map((d) => d.message)).join(' / ')}` : '';
  return `등록 완료, 추천테마 목록에서 반영 확인: ${result.registered.length}개(${quoted(result.registered)}). ${period}.`
    + ` 이미지·추천대상 문구·상담사는 저장 직전 화면에서 입력과 일치함을 확인했습니다.${skipped}${alerts}`;
}

// 확정 입력값(등록 전 확인 단계가 쓴 JSON)이 그대로인지 검사한다. 확인 뒤 엑셀·이미지가 바뀌었으면 등록하지 않는다.
export async function checkThemePayload(root, payload, options = {}) {
  const now = await confirmPayload(payload, {
    driver: RECOMMENDED_THEME_DRIVER, name: '추천배너', stage: '등록 전 확인',
    read: () => readThemeInputs(root, options),
    fingerprint: (p) => [p.startDate, p.endDate, (p.themes || []).map((t) => [t.no, t.title, t.phrases, t.image?.name, t.image?.sha256,
      (t.counselors || []).map((c) => [c.name, c.field, c.color, c.level])])],
  });
  const imageDir = join(root, ...THEME_DIR, THEME_IMAGES);
  return { ...now, dryRun: payload.dryRun === true, themes: now.themes.map((theme) => ({ ...theme, imagePath: join(imageDir, theme.image.name) })) };
}

// ── 화면 조작: 찾기·읽기 ─────────────────────────────────────────────────────
// 추천테마 목록에서 테마명이 같은 줄을 찾는다. 반환: [{ text, cells }]
export const findThemeRows = (page, title) => findRows(page, title, 'td, td a');

// 찾은 입력 칸에 잠깐 붙여 두는 표식
const FOUND_FIELD = 'data-aio-field', OLD_INPUT = 'data-aio-old';

// 글자가 같은 이름표 옆의 입력 칸 하나를 찾는다(이름표의 for, 없으면 가까운 줄에 입력 칸이 하나뿐일 때). 없으면 null
async function fieldByLabel(page, label) {
  const found = await page.evaluate(({ text, mark }) => {
    const visible = (el) => Boolean(el.offsetWidth || el.offsetHeight);
    const mark1 = (el) => { el.setAttribute(mark, '1'); return true; };
    document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
    const want = text.replace(/\s/g, '');
    const labels = [...document.querySelectorAll('label,th,td,div,span')].filter((el) => visible(el) && el.textContent.replace(/[\s*]/g, '') === want);
    for (const node of labels) {
      const direct = node.htmlFor && document.getElementById(node.htmlFor);
      if (direct) return mark1(direct);
      // 이름표에서 세 단계 위까지 올라가며 입력 칸이 하나뿐인 줄을 찾는다
      let row = node.parentElement;
      for (let i = 0; i < 3 && row; i++, row = row.parentElement) {
        const inputs = [...row.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea')].filter(visible);
        if (inputs.length === 1) return mark1(inputs[0]);
        if (inputs.length > 1) break;
      }
    }
    return false;
  }, { text: label, mark: FOUND_FIELD });
  return found ? page.locator(`[${FOUND_FIELD}="1"]`).first() : null;
}

// 글자가 정확히 같은 보이는 버튼
const exactButton = (scope, text) => scope.locator(`xpath=.//*[self::button or self::a or self::input][normalize-space(.)="${text}" or normalize-space(@value)="${text}"]`).locator('visible=true');
const groupModal = (page) => page.locator('.modal-content, .modal-dialog, [role="dialog"]').filter({ hasText: '상담사 그룹 추가' }).locator('visible=true').last();

// 그룹 추가 창의 표(첫 표: 검색 결과, 마지막 표: 선택된 상담사)를 읽는다
// 반환: [{ headers: [빈칸 뺀 열 이름], rows: [{ index, cells, box: 체크 칸이 있는지, checked }] }] (보이는 줄만)
const readTables = (modal) => modal.evaluate((root) => [...root.querySelectorAll('table')].map((table) => ({
  headers: [...table.querySelectorAll('thead th, thead td')].map((cell) => (cell.textContent || '').replace(/\s/g, '')),
  rows: [...table.querySelectorAll('tbody tr')].map((tr, index) => ({
    index,
    shown: tr.offsetWidth > 0 && tr.offsetHeight > 0,
    cells: [...tr.querySelectorAll('td')].map((td) => (td.innerText || td.textContent || '').replace(/\s+/g, ' ').trim()),
    box: Boolean(tr.querySelector('input[type=checkbox]')),
    checked: Boolean(tr.querySelector('input[type=checkbox]:checked')),
  })).filter((row) => row.shown),
})));

// 표에서 예명이 정확히 같고 아이템 카테고리가 전화상담인 줄. label은 "예명 [다른 칸 글자들]"(동명이인을 가리는 글자). 열을 못 찾으면 null
function phoneRows(tableData, name) {
  const nameCol = tableData.headers.indexOf('상담사닉네임'), kindCol = tableData.headers.indexOf('아이템카테고리');
  if (nameCol < 0 || kindCol < 0) return null;
  return tableData.rows
    .filter((row) => clean(row.cells[nameCol]) === clean(name) && squash(row.cells[kindCol]).startsWith('전화'))
    .map((row) => ({ ...row, label: `${clean(name)} [${row.cells.filter((cell, i) => i !== nameCol && cell && cell.length < 40).join(', ')}]` }));
}

// ── 화면 조작: 상담사 선택 ───────────────────────────────────────────────────
// 검색 결과 표에서 상담사의 전화상담 줄들을 찾는다. 반환: { tables, matches }
async function searchCounselor(modal, counselor) {
  const fail = (message) => new BannerError(message, { step: '상담사 선택' });
  const search = modal.locator('input[placeholder*="닉네임"]').locator('visible=true').first();
  if (!await search.count()) throw fail(`상담사 검색 칸을 찾지 못했습니다. 화면: ${await screenNote(modal)}`);
  if (!await setValue(search, counselor.name)) throw fail(`상담사 검색 칸에 "${counselor.name}"을(를) 입력하지 못했습니다.`);
  const button = exactButton(modal, '검색');
  if (await button.count() !== 1) throw fail(`상담사 "검색" 버튼을 찾지 못했습니다(${await button.count()}개). 화면: ${await screenNote(modal)}`);
  await button.first().click();
  const found = await poll(25, (i) => (i < 5 ? 250 : 400), async () => {
    const tables = await readTables(modal);
    if (tables.length < 2) return { tables, matches: [] };
    const matches = phoneRows(tables[0], counselor.name);
    if (matches === null) throw fail(`검색 결과 표에서 "상담사 닉네임"·"아이템 카테고리" 열을 찾지 못했습니다. 표의 열: ${tables[0].headers.join(', ') || '없음'}`);
    return { tables, matches };
  }, (result) => result.matches.length);
  if (found.tables.length < 2) throw fail('검색 결과 표와 선택된 상담사 표를 찾지 못했습니다.');
  return found;
}

// 같은 예명의 전화상담 줄이 여럿일 때 한 줄을 고른다: 이번 실행에서 이미 고른 사람 → 엑셀의 분야·퍼플/그린·단계 → 기억한 선택·대표 답.
// 반환: { target, chosenBy } 또는 못 가리면 { candidates }
function chooseAmongTwins(matches, counselor, twins, choices) {
  const labels = unique(matches.map((match) => match.label));
  if (labels.length !== matches.length) throw new BannerError(`상담사 "${counselor.name}"의 전화상담 줄이 여럿인데 화면 글자로 구분되지 않습니다: ${matches.map((match) => match.label).join(' / ')}`, { step: '상담사 선택' });
  const byLabel = (label) => matches.find((match) => match.label === label);
  const kept = choices.get(counselor.name);
  if (kept && labels.includes(kept)) return { target: byLabel(kept), chosenBy: '' };
  const hints = [counselor.field, counselor.color, counselor.level].map(squash).filter(Boolean);
  const byExcel = hints.length ? matches.filter((match) => hints.every((hint) => squash(match.label).includes(hint))) : [];
  if (byExcel.length === 1) return { target: byExcel[0], chosenBy: 'excel' };
  const picked = pickTwin(counselor.name, labels, twins);
  return picked ? { target: byLabel(picked.text), chosenBy: picked.by } : { candidates: labels };
}

// 상담사 한 명을 검색해 전화상담 줄을 고르고 선택된 상담사 표에서 확인한다. choices: 이번 실행에서 고른 사람(예명 → 줄 글자)
// 반환: { selected, chosenBy } 또는 { ambiguous: true, name, row, candidates }
async function selectCounselor(modal, counselor, twins, choices) {
  const fail = (message, details) => new BannerError(message, { step: '상담사 선택', details });
  const { tables, matches } = await searchCounselor(modal, counselor);
  if (!matches.length) {
    const seen = tables[0].rows.map((row) => row.cells.filter(Boolean).slice(0, 6).join(' ')).filter(Boolean).slice(0, 8);
    throw fail(`상담사 "${counselor.name}"의 전화상담 상품을 검색 결과에서 찾지 못했습니다(명단 ${counselor.row}행). 검색 결과: ${seen.join(' / ') || '없음'}`,
      { name: counselor.name, nameCol: tables[0].headers.indexOf('상담사닉네임') });
  }
  const { target, chosenBy, candidates } = matches.length > 1 ? chooseAmongTwins(matches, counselor, twins, choices) : { target: matches[0], chosenBy: '' };
  if (!target) return { ambiguous: true, name: counselor.name, row: counselor.row, candidates };

  const row = modal.locator('table').first().locator('tbody tr').nth(target.index);
  const box = row.locator('input[type="checkbox"]').first();
  if (!target.box) await row.click({ timeout: 5000 });
  else if (!target.checked) await box.click({ timeout: 5000 }).catch(() => box.evaluate((el) => el.click()));
  const chosen = await poll(20, 250, async () => {
    const now = await readTables(modal);
    return now.length >= 2 ? phoneRows(now.at(-1), counselor.name) || [] : [];
  }, (rows) => rows.length === 1);
  if (chosen.length !== 1) throw fail(`상담사 "${counselor.name}"를 골랐지만 선택된 상담사 표에서 확인하지 못했습니다(${chosen.length}줄).`);
  choices.set(counselor.name, target.label);
  return { selected: target.label, chosenBy };
}

// 테마의 상담사를 명단 순서대로 선택한다. 고른 사람은 run.matched[테마명]에 적는다. 반환: 가리지 못한 동명이인 목록
async function selectCounselors(run, modal, theme) {
  const unclear = [];
  run.matched[theme.title] = [];
  for (const counselor of theme.counselors) {
    run.signal?.throwIfAborted();
    const picked = await selectCounselor(modal, counselor, run.twins, run.choices);
    if (picked.ambiguous) { unclear.push(picked); continue; }
    run.matched[theme.title].push({ name: counselor.name, selected: picked.selected });
    // 대표가 이번에 답해 준 동명이인은 다음부터 묻지 않게 기억한다
    if (picked.chosenBy === 'answer') await run.hooks.remember?.(counselor.name, picked.selected);
  }
  return unclear;
}

// ── 화면 조작: 등록 화면 입력 ────────────────────────────────────────────────
// 등록 화면을 열고 테마명·이미지를 넣는다. 반환: { title: 테마명 칸, file: 리스트 배너 이미지 칸 }
async function openInsertForm({ page, insertUrl }, theme) {
  await page.goto(insertUrl, { waitUntil: 'domcontentloaded' });
  const title = page.locator('#the_title').locator('visible=true').first();
  try { await title.waitFor({ state: 'visible', timeout: 15000 }); }
  catch { throw new BannerError(`추천테마 등록 화면(테마명 칸)을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '등록 화면' }); }
  if (!await setValue(title, theme.title)) throw new BannerError('테마명을 입력하지 못했습니다.', { step: '테마명' });

  // 이미지: 올리는 칸이 리스트 배너·상세 배너 두 개이고, 첫 칸(리스트 배너)에 올린다
  const files = page.locator('input[type="file"]');
  if (await files.count() !== 2) throw new BannerError(`이미지 올리는 칸이 ${await files.count()}개입니다(리스트·상세 2개여야 함). 화면이 바뀌었는지 확인해 주세요.`, { step: '이미지' });
  const file = files.first();
  await file.setInputFiles(theme.imagePath);
  if (await uploadedCount(file) !== 1) throw new BannerError(`이미지(${theme.image.name})를 올리지 못했습니다.`, { step: '이미지' });
  return { title, file };
}

// 추천대상 문구 2개: 첫 칸에 넣고 추가 버튼으로 생긴 둘째 칸에 넣는다. 반환: [첫 칸, 둘째 칸]
async function fillPhrases(page, phrases) {
  const fail = (message) => new BannerError(message, { step: '추천대상' });
  const first = await fieldByLabel(page, '추천 대상');
  if (!first) throw fail(`"추천 대상" 입력 칸을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`);
  if (!await setValue(first, phrases[0])) throw fail('추천대상 문구 1을 입력하지 못했습니다.');
  // 지금 있는 입력 칸에 표식을 붙여 두고, 추가 버튼을 누른 뒤 표식이 없는 칸(새로 생긴 칸)을 찾는다
  await page.evaluate((mark) => document.querySelectorAll('input').forEach((el) => el.setAttribute(mark, '1')), OLD_INPUT);
  const addTarget = page.locator('#addTargetBtn').locator('visible=true').first();
  if (!await addTarget.count()) throw fail(`추천 대상 추가 버튼(addTargetBtn)을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`);
  await addTarget.evaluate((el) => el.click());
  const fresh = page.locator(`input[type="text"]:not([${OLD_INPUT}]), input:not([type]):not([${OLD_INPUT}])`).locator('visible=true');
  const count = await poll(21, afterFirst(250), () => fresh.count(), (n) => n === 1);
  if (count !== 1) throw fail(`추천 대상 둘째 입력 칸이 ${count}개 생겼습니다(1개여야 함).`);
  const second = fresh.first();
  if (!await setValue(second, phrases[1])) throw fail('추천대상 문구 2를 입력하지 못했습니다.');
  return [first, second];
}

// 상담사 그룹 추가 창을 열고 그룹명(=테마명)·노출 날짜를 넣는다. 반환: { modal, groupName, dates, times, timesBefore, saveButton }
async function openGroup({ page, payload }, theme) {
  const addGroup = exactButton(page.locator('body'), '그룹 추가');
  if (await addGroup.count() !== 1) throw new BannerError(`"그룹 추가" 버튼을 찾지 못했습니다(${await addGroup.count()}개). 화면: ${await screenNote(page.locator('body'))}`, { step: '상담사 그룹' });
  await addGroup.first().click();
  const modal = groupModal(page);
  try { await modal.waitFor({ state: 'visible', timeout: 10000 }); }
  catch { throw new BannerError('"상담사 그룹 추가" 창이 열리지 않았습니다.', { step: '상담사 그룹' }); }
  const groupName = modal.locator('#g_tg_name').locator('visible=true').first();
  if (!await groupName.count() || !await setValue(groupName, theme.title)) throw new BannerError(`그룹명 칸(g_tg_name)에 입력하지 못했습니다. 화면: ${await screenNote(modal)}`, { step: '상담사 그룹' });

  const dates = modal.locator('input[type="date"]'), times = modal.locator('input[type="time"]');
  if (await dates.count() !== 2 || await times.count() !== 2) {
    throw new BannerError(`그룹 노출 기간 칸을 찾지 못했습니다(날짜 칸 ${await dates.count()}개, 시각 칸 ${await times.count()}개). 화면: ${await screenNote(modal)}`, { step: '노출 기간' });
  }
  // 날짜만 바꾸고 시각 칸은 화면에 설정된 값 그대로 둔다(담당자 지시). 처음 값을 적어 두었다가 저장 전에 바뀌지 않았는지 본다
  const timesBefore = [await times.nth(0).inputValue(), await times.nth(1).inputValue()];
  for (const [locator, value] of [[dates.nth(0), payload.startDate], [dates.nth(1), payload.endDate]]) {
    if (!await setValue(locator, value)) throw new BannerError(`노출 기간 칸에 ${value}을(를) 넣지 못했습니다.`, { step: '노출 기간' });
  }
  return { modal, groupName, dates, times, timesBefore, saveButton: exactButton(modal, '저장') };
}

// 테마명·이미지·추천대상 문구 가운데 화면 값이 입력과 다른 것
async function mainDiffs(form, theme) {
  const diffs = [];
  if (clean(await form.title.inputValue()) !== clean(theme.title)) diffs.push('테마명');
  if (await uploadedCount(form.file) !== 1) diffs.push('이미지');
  const first = await form.phrases[0].inputValue().catch(() => ''), second = await form.phrases[1].inputValue().catch(() => '');
  if (first !== theme.phrases[0] || second !== theme.phrases[1]) diffs.push('추천대상 문구');
  return diffs;
}

// 저장 전 대조: 그룹명·기간·선택된 상담사·테마명·이미지·문구가 입력과 같은지, 저장·등록 버튼이 있는지 본다
async function verifyBeforeSave(run, form, theme, { label, shotName }) {
  const { page, payload } = run;
  const { modal, groupName, dates, times, timesBefore, saveButton } = form;
  const diffs = [];
  const chosen = (await readTables(modal)).at(-1);
  const missing = theme.counselors.filter((c) => (phoneRows(chosen, c.name) || []).length !== 1).map((c) => c.name);
  const count = chosen.rows.filter((row) => row.cells.length > 1).length;
  if (missing.length) diffs.push(`선택된 상담사 표에 없는 상담사: ${missing.join(', ')}`);
  if (count !== theme.counselors.length) diffs.push(`선택된 상담사 ${count}명(입력 ${theme.counselors.length}명)`);
  if (clean(await groupName.inputValue()) !== clean(theme.title)) diffs.push('그룹명');
  const startDate = await dates.nth(0).inputValue(), endDate = await dates.nth(1).inputValue();
  const startTime = await times.nth(0).inputValue(), endTime = await times.nth(1).inputValue();
  if (startDate !== payload.startDate || endDate !== payload.endDate) diffs.push(`노출 날짜: 화면 ${startDate} ~ ${endDate}`);
  if (startTime !== timesBefore[0] || endTime !== timesBefore[1]) diffs.push(`노출 시각이 처음 값(${timesBefore.join(' ~ ')})에서 바뀜: 화면 ${startTime} ~ ${endTime}`);
  diffs.push(...await mainDiffs(form, theme));
  await run.keepShot(shotName);
  if (diffs.length) throw new BannerError(`저장 전 대조에서 입력값과 화면이 다릅니다(${label}): ${diffs.join(' · ')}. 저장하지 않았습니다.`, { step: '저장 전 대조', details: { diffs } });
  if (await saveButton.count() !== 1) throw new BannerError(`그룹 "저장" 버튼을 찾지 못했습니다(${await saveButton.count()}개). 화면: ${await screenNote(modal)}`, { step: '저장' });
  if (!await page.locator('#submitBtn').count()) throw new BannerError(`최종 등록 버튼(submitBtn)을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '저장' });
}

// 저장하지 않고 그룹 창을 닫는다(등록 화면은 저장 전까지 아무것도 남기지 않는다)
async function closeGroup(page, modal) {
  const close = closeButton(modal);
  if (await close.count()) await close.click({ timeout: 3000 }).catch(() => {});
  else await page.keyboard.press('Escape').catch(() => {});
}

// ── 화면 조작: 저장 ──────────────────────────────────────────────────────────
// 그룹을 저장하고 등록 화면의 그룹 목록에 들어갔는지, 그사이 테마명·이미지·문구가 그대로인지 본다
async function saveGroup({ page }, form, theme, label) {
  const { modal, saveButton } = form;
  await saveButton.first().click();
  const closed = await poll(41, afterFirst(300), async () => !await modal.isVisible().catch(() => false));
  if (!closed) throw new BannerError(`그룹 저장을 눌렀지만 창이 닫히지 않았습니다(${label}). 최종 등록은 누르지 않았습니다.`, { step: '그룹 저장' });
  const groups = page.locator('#groupList .group-title');
  const listed = await poll(30, afterFirst(300), async () => (await groups.allInnerTexts().catch(() => [])).some((text) => clean(text) === clean(theme.title)));
  if (!listed) throw new BannerError(`그룹 저장 뒤 등록 화면의 그룹 목록에서 "${theme.title}"을(를) 확인하지 못했습니다. 최종 등록은 누르지 않았습니다.`, { step: '그룹 저장' });
  if ((await mainDiffs(form, theme)).length) throw new BannerError(`그룹 저장 뒤 테마명·이미지·문구가 입력과 달라졌습니다(${label}). 최종 등록은 누르지 않았습니다.`, { step: '저장 전 대조' });
}

// 그룹 저장 → 최종 등록. 어디서 멈췄는지에 따라 운영자가 할 일이 달라지므로 오류에 원인과 함께 적는다:
//   최종 등록을 누르기 전(그룹 저장까지): 관리자에 남은 것이 없다. 원인을 고치고 다시 실행하면 된다
//   최종 등록을 누른 뒤: 반영 여부가 불확실하다(submitted, 다음 실행이 이어받을 제목을 pending에 남긴다)
async function saveTheme(run, form, theme, label) {
  const { page } = run;
  let pressedFinal = false;
  try {
    await run.submitting(async () => {
      try {
        await saveGroup(run, form, theme, label);
        pressedFinal = true;
        await page.locator('#submitBtn').first().evaluate((el) => el.click());
        // 등록되면 목록 화면으로 돌아간다
        await poll(51, afterFirst(400), () => run.onList());
        await page.waitForLoadState('domcontentloaded').catch(() => {});
      } catch (error) {
        if (error instanceof BannerError) throw error;
        const cause = errorLine(error, 160);
        if (!pressedFinal) throw new BannerError(`그룹 저장 중 문제가 생겼습니다(${label}): ${cause}. 최종 등록은 누르지 않았으므로 이 테마는 등록되지 않았습니다.`, { step: '그룹 저장' });
        throw new BannerError(`최종 등록을 누른 뒤 문제가 생겼습니다(${label}): ${cause}. 실제로 등록됐는지 추천테마 목록에서 확인해 주세요.`, { step: '최종 등록', submitted: true, details: { pending: theme.title } });
      }
    });
  } finally { run.takeDialogs(); }
}

// 최종 등록 뒤 목록에 테마명이 같은 줄이 나타나는지 본다(몇 번 다시 열어 본다)
async function confirmListed(run, theme) {
  const row = await poll(4, afterFirst(2000), async (attempt) => {
    if (attempt || !run.onList()) await run.openList().catch(() => {});
    return (await findThemeRows(run.page, theme.title).catch(() => []))[0] || null;
  });
  if (row) return;
  await run.shot('after-submit');
  throw new BannerError(`최종 등록을 눌렀지만 추천테마 목록에서 "${theme.title}"을(를) 찾지 못했습니다.${alertNote(run.dialogs)}`,
    { step: '반영 확인', submitted: true, details: { pending: theme.title, dialogs: run.dialogs } });
}

// ── 등록 실행 ────────────────────────────────────────────────────────────────
// 테마 하나를 등록 화면에 끝까지 입력하고 대조한다. save가 아니면(입력 확인) 저장하지 않고 창을 닫는다.
// 반환: 가리지 못한 동명이인 목록(있으면 저장하지 않는다)
async function enterTheme(run, theme, index, total, save) {
  const label = `${index + 1}/${total} "${theme.title}"`;
  run.step(`${save ? '등록' : '입력 확인'} ${label}`);
  const form = await openInsertForm(run, theme);
  form.phrases = await fillPhrases(run.page, theme.phrases);
  Object.assign(form, await openGroup(run, theme));
  run.times = form.timesBefore;
  const unclear = await selectCounselors(run, form.modal, theme);
  if (!unclear.length) await verifyBeforeSave(run, form, theme, { label, shotName: `theme-${index + 1}-${save ? 'before-save' : 'check'}` });
  if (!save || unclear.length) {
    await closeGroup(run.page, form.modal);
    return unclear;
  }
  await saveTheme(run, form, theme, label);
  await confirmListed(run, theme);
  await run.markRegistered(theme.title);
  return [];
}

// 이번에 입력할 테마(todo)를 고른다. 같은 테마명이 이미 목록에 있으면 만들지 않는다:
// 앞선 실행에서 등록한 것(done)이거나 목록의 기간이 같으면 건너뛰고, 아니면 멈춘다. 시험 입력은 저장하지 않으므로 그대로 입력해 본다
async function chooseThemes({ page, payload }, done) {
  const todo = [], skipped = [], duplicates = [], blocked = [];
  for (const theme of payload.themes) {
    const rows = await findThemeRows(page, theme.title);
    if (!rows.length) { todo.push(theme); continue; }
    duplicates.push(theme.title);
    if (payload.dryRun) todo.push(theme);
    else if (done.includes(theme.title) || rows.some((row) => rowHasPeriod(row, payload))) skipped.push(theme.title);
    else blocked.push(theme.title);
  }
  if (blocked.length) {
    throw new BannerError(`같은 이름의 추천테마가 이미 목록에 있습니다: ${quoted(blocked)}. 새로 만들지 않았습니다. 지난 기간의 테마라면 관리자 화면에서 정리한 뒤 다시 진행해 주세요.`,
      { step: '중복 확인', details: { duplicate: true, blocked } });
  }
  return { todo, skipped, duplicates };
}

// 추천테마 실행이 더 쓰는 것: 목록·등록 화면 주소, 이번 실행에서 고른 동명이인(choices), 테마별로 고른 상담사(matched), 화면의 시각 칸 값(times)
function createThemeRun(page, payload, { url, ...options }) {
  const run = createRun(page, payload, options);
  const listUrl = new URL(url);
  const pathOf = (address) => new URL(address).pathname.replace(/\/$/, '');
  Object.assign(run, { insertUrl: new URL('/curation/theme/insert', listUrl).toString(), choices: new Map(), matched: {}, times: [] });
  run.openList = () => openTable(page, listUrl);
  run.onList = () => { try { return pathOf(page.url()) === pathOf(listUrl); } catch { return false; } };
  return run;
}

// 등록 실행. 테마를 하나씩 등록 화면에서 입력한다.
//   먼저 모든 테마를 저장 없이 끝까지 입력해 보고(상담사 60명이 모두 찾아지는지·동명이인), 문제가 없을 때만 다시 입력해 저장한다. 시험 입력은 앞 단계만 한다.
// hooks: shot(이름), beforeSubmit()/afterSubmit() 저장 전후(확인 창 허용), dialogs() 그사이 뜬 알림, remember(예명, 선택), progress([이번에 등록·확인한 테마명])
// done: 앞선 실행에서 이미 등록한 테마명(목록에 있으면 건너뛴다). 반환: { dryRun, registered, skipped, duplicates, matched, dialogs, steps, evidence, count, times }
export async function registerRecommendedThemes(page, payload, { url = THEME_LIST_URL, hooks = {}, signal = null, twins = {}, done = [] } = {}) {
  const run = createThemeRun(page, payload, { url, hooks, signal, twins });
  try {
    run.step('추천테마 목록 열기');
    await run.openList();
    if (!run.onList()) throw new BannerError('추천테마 목록 화면을 열지 못했습니다. 관리자 로그인 상태를 확인해 주세요.', { step: '화면 열기' });
    if (!await page.locator('a[href*="/curation/theme/insert"]').count()) throw new BannerError(`추천테마 목록에서 등록 링크를 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '화면 열기' });
    const { todo, skipped, duplicates } = await chooseThemes(run, done);
    const result = () => ({ dryRun: payload.dryRun === true, registered: run.registered, skipped, duplicates, matched: run.matched, dialogs: run.dialogs, steps: run.steps, evidence: run.evidence, count: todo.length, times: run.times });

    // 1차: 저장 없이 모두 입력해 본다. 가리지 못한 동명이인은 한 번에 모아 묻는다
    const unclear = [];
    for (const [index, theme] of todo.entries()) unclear.push(...await enterTheme(run, theme, index, todo.length, false));
    if (unclear.length) {
      const byName = [...new Map(unclear.map((u) => [u.name, u])).values()];
      await run.shot('twins');
      throw twinsError(byName, (u) => `(명단 ${u.row}행)`);
    }
    if (payload.dryRun) return result();

    // 2차: 다시 입력해 저장한다
    for (const [index, theme] of todo.entries()) await enterTheme(run, theme, index, todo.length, true);
    await run.keepShot('after-submit');
    return result();
  } catch (error) {
    await run.shot('error');
    const sofar = run.registered.length ? ` 이번 실행에서 등록·확인한 테마: ${quoted(run.registered)}.` : '';
    if (!(error instanceof BannerError)) throw run.screenError(error, sofar);
    if (sofar && !error.message.includes('이번 실행에서')) error.message += sofar;
    throw error;
  }
}
