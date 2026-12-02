// 홍카페 관리자 「주제배너」 등록(AI 없이 정해진 순서로 입력·저장·확인).
// 예전 로컬 실행기(파이썬·셀레니움)의 주제배너 등록 기준을 옮겼다. 로그인 정보는 다루지 않고 계정 연결의 브라우저 창을 쓴다.
//   1) readSubjectInputs: 보관함/광고등록/주제배너 의 엑셀·이미지를 읽어 배너별(전체·타로·사주·신점) 확정 입력값을 만든다.
//      준비된 배너만 등록 대상이고, 비어 있는 배너는 건너뛰며, 일부만 채운 배너는 그 배너만 보류한다.
//   2) registerSubjectBanners: 등록 대상 배너를 하나씩 1차 제출(제목·이미지·노출 위치·날짜) → 상담사 선택 → 최종 제출하고 목록에서 반영을 확인한다.
// 세 등록 절차가 함께 쓰는 도구는 lib/hongcafe-common.mjs에 있다.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  BannerError, MODAL_XPATH, SUBJECT_BANNER_DRIVER,
  afterFirst, alertNote, clean, closeModal, confirmPayload, createRun, endedWarning, errorLine, findRows, imageInfo, isDirectory, noticeLines, numbered,
  openTable, parseBannerPeriod, pickTwin, poll, quoted, readFirstSheet, rowHasPeriod, screenNote, setField, setValue, sleep, squash, stepMessage,
  todayKst, unique, uploadedCount,
} from './hongcafe-common.mjs';

export { SUBJECT_BANNER_DRIVER };
export const SUBJECT_DIR = ['보관함', '광고등록', '주제배너'];
export const SUBJECT_EXCEL = 'theme_list.xlsx';
export const SUBJECT_IMAGES = 'images';
export const SUBJECT_LIST_URL = 'https://hongcafe.peoplev.co.kr/management/theme';
// 배너의 등록 전 상태
export const READY = '등록 대상', SKIP = '건너뜀', HOLD = '확인 필요';
// 배너의 등록 결과(끝내지 못한 배너는 HOLD 또는 FAILED)
const DONE = '등록 완료', TRIED = '시험 입력 완료', FAILED = '실패';

// 배너 종류: 엑셀 열, 이미지 파일, 노출 위치(체크 항목 글자에 들어 있는 말). 노출 위치는 퍼플·그린 양쪽에 건다
const KINDS = [
  { kind: '전체', column: 'B', image: '01.전체.png', keywords: ['전화상담', '카테고리'] },
  { kind: '타로', column: 'C', image: '02.타로.png', keywords: ['전화타로'] },
  { kind: '사주', column: 'D', image: '03.사주.png', keywords: ['전화사주'] },
  { kind: '신점', column: 'E', image: '04.신점.png', keywords: ['전화신점'] },
];
// 등록 창의 구분 선택(popBngType) 값과 그 구분의 체크 항목 글자에 들어 있는 색 이름
const GROUPS = [{ value: 'call', color: '퍼플' }, { value: 'greencall', color: '그린' }];
const WHERE = SUBJECT_DIR.join('/');
// 엑셀에서 읽는 열 수(A 기간, B~E 배너 종류)와 rows 배열에서의 위치(2행: 기간·제목, 3행 이하: 상담사)
const EXCEL_COLUMNS = 5, HEAD_ROW = 1, FIRST_COUNSELOR_ROW = 2;

const isReady = (banner) => banner.status === READY;

// ── 입력 자료 읽기 ───────────────────────────────────────────────────────────
// A2의 공통 노출 기간을 payload에 채운다
function readPeriod(payload, rows, today, errors, warnings) {
  payload.periodText = clean(rows[HEAD_ROW]?.[0]);
  if (!payload.periodText) { errors.push('엑셀 A2에 노출 기간이 없습니다(예: 11.30 ~ 12.6).'); return; }
  try {
    const { startDate, endDate, yearAssumed } = parseBannerPeriod(payload.periodText, { today });
    Object.assign(payload, { startDate, endDate, yearAssumed });
    if (endDate < today) warnings.push(endedWarning(endDate, today));
  } catch (error) { errors.push(error.message); }
}

function imageFiles(dir) {
  return { dir, names: isDirectory(dir) ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name) : [] };
}

// 같은 예명이 두 번 나온 곳을 사유 문장으로 돌려준다(빈칸은 무시하고 비교)
function repeatedNames(counselors) {
  const seen = new Map(), reasons = [];
  for (const { name, cell } of counselors) {
    const key = squash(name);
    if (seen.has(key)) reasons.push(`예명이 두 번 있습니다: ${name} (${seen.get(key)}, ${cell})`);
    else seen.set(key, cell);
  }
  return reasons;
}

// 엑셀의 한 열(col)과 이미지에서 배너 하나의 확정 입력값을 만들고 상태(등록 대상·건너뜀·확인 필요)를 정한다
function readBanner(spec, col, rows, images) {
  const banner = {
    kind: spec.kind, column: spec.column, title: clean(rows[HEAD_ROW]?.[col]), imageName: spec.image, image: null, status: READY, reasons: [],
    locations: GROUPS.flatMap((group) => spec.keywords.map((keyword) => ({ group: group.value, color: group.color, keyword }))),
    counselors: rows.slice(FIRST_COUNSELOR_ROW)
      .map((row, i) => ({ name: clean(row[col]), cell: `${spec.column}${i + FIRST_COUNSELOR_ROW + 1}` }))
      .filter((counselor) => counselor.name),
  };
  // 제목과 명단이 모두 비어 있으면 이번 회차에 올리지 않는 배너다(이미지도 보지 않는다)
  if (!banner.title && !banner.counselors.length) return { ...banner, status: SKIP, reasons: ['제목과 상담사 명단이 비어 있습니다.'] };

  const { reasons } = banner;
  if (!banner.title) reasons.push(`제목(${spec.column}2)이 비어 있습니다.`);
  if (!banner.counselors.length) reasons.push(`상담사 명단(${spec.column}3 이하)이 비어 있습니다.`);
  reasons.push(...repeatedNames(banner.counselors));
  const file = images.names.find((name) => name.normalize('NFC') === spec.image);
  if (!file) reasons.push(`이미지가 없습니다: ${WHERE}/${SUBJECT_IMAGES}/${spec.image}`);
  else {
    banner.image = imageInfo(images.dir, file);
    if (!banner.image.size) reasons.push(`이미지 파일이 비어 있습니다: ${spec.image}`);
  }
  if (reasons.length) banner.status = HOLD;
  return banner;
}

// 제목이 같은 배너가 둘이면 목록에서 구분할 수 없어 둘 다 보류한다
function holdSameTitles(banners) {
  for (const banner of banners.filter(isReady)) {
    const twin = banners.find((other) => other !== banner && other.title && squash(other.title) === squash(banner.title));
    if (twin) { banner.status = HOLD; banner.reasons.push(`제목이 ${twin.kind} 배너와 같습니다.`); }
  }
}

// 입력 폴더를 읽어 확정 입력값과 문제 목록을 만든다. errors가 있으면 등록을 시작하지 않는다(일부 배너의 보류는 errors가 아니다).
// 엑셀: A2 공통 노출 기간, B~E열(전체·타로·사주·신점)의 2행 배너 제목과 3행 이하 상담사 예명
export async function readSubjectInputs(root, { today = todayKst(), loadExcel = null } = {}) {
  const dir = join(root, ...SUBJECT_DIR);
  const errors = [], warnings = [];
  const payload = { driver: SUBJECT_BANNER_DRIVER, version: 1, folder: WHERE, periodText: '', startDate: '', endDate: '', yearAssumed: false, banners: [] };
  const rows = await readFirstSheet(join(dir, SUBJECT_EXCEL), { where: `${WHERE}/${SUBJECT_EXCEL}`, columns: EXCEL_COLUMNS, loadExcel }, errors);
  if (!rows) return { payload, errors, warnings };

  readPeriod(payload, rows, today, errors, warnings);
  const images = imageFiles(join(dir, SUBJECT_IMAGES));
  payload.banners = KINDS.map((spec, index) => readBanner(spec, index + 1, rows, images));
  holdSameTitles(payload.banners);
  if (!payload.banners.some(isReady)) {
    errors.push(`등록할 수 있는 주제배너가 없습니다. ${payload.banners.map((b) => `${b.kind}: ${b.status}(${b.reasons.join(' ')})`).join(' / ')}`);
  }
  return { payload, errors, warnings };
}

// ── 사람이 읽는 글 ───────────────────────────────────────────────────────────
const locationText = (banner) => `${unique(banner.locations.map((l) => l.color)).join('·')}의 ${unique(banner.locations.map((l) => l.keyword)).join(', ')}`;

function periodLine({ startDate, endDate, periodText, yearAssumed }) {
  const notes = [];
  if (periodText) notes.push(`엑셀 A2 "${periodText}"`);
  if (periodText && yearAssumed && startDate) notes.push(`연도가 없어 ${startDate.slice(0, 4)}년 시작으로 봤습니다`);
  if (startDate && endDate && startDate.slice(0, 4) !== endDate.slice(0, 4)) notes.push(`연말을 넘겨 종료일은 ${endDate.slice(0, 4)}년`);
  return `노출 기간: ${startDate || '?'} ~ ${endDate || '?'} (시각은 관리자 화면에 설정된 값 그대로)${notes.length ? ` (${notes.join(', ')})` : ''}`;
}

function bannerLines(banner) {
  if (banner.status === SKIP) return [`[${SKIP}] ${banner.kind}: ${banner.reasons.join(' ')}`];
  const lines = [`[${banner.status}] ${banner.kind}: ${banner.title || '(제목 없음)'}`];
  if (banner.status === HOLD) lines.push(...banner.reasons.map((reason) => `   ⚠ ${reason}`), '   이 배너만 보류하고 등록하지 않습니다.');
  lines.push(
    `   이미지: ${banner.image?.name || `없음(${banner.imageName})`}`,
    `   노출 위치: ${locationText(banner)}`,
    `   상담사(${banner.counselors.length}명, 엑셀 순서): ${banner.counselors.map((c) => c.name).join(', ') || '없음'}`,
  );
  return lines;
}

// 사람이 읽는 등록 전 확인표(대시보드 확인 질문·직원 보고에 그대로 쓴다)
export function subjectPreview({ payload, errors = [], warnings = [] }) {
  const banners = payload.banners || [];
  const count = (status) => banners.filter((b) => b.status === status).length;
  const lines = [
    periodLine(payload),
    `주제배너: ${READY} ${count(READY)}건 · ${SKIP} ${count(SKIP)}건 · ${HOLD} ${count(HOLD)}건`,
    ...banners.flatMap(bannerLines),
  ];
  if (payload.dryRun) lines.push('시험 입력: 제목·이미지·노출 위치·날짜를 화면에 입력만 해 보고 제출은 누르지 않습니다(상담사 검색은 1차 제출 뒤에 나오는 화면이라 시험 입력에서는 하지 않습니다).');
  return [...lines, ...noticeLines(warnings, errors)].join('\n');
}

// 실행 결과를 사람이 읽는 요약으로(업무 보고·기록용)
export function subjectSummary(payload, result) {
  const period = `노출 ${payload.startDate} ~ ${payload.endDate}(시각은 관리자 화면 값 그대로)`;
  const left = (payload.banners || []).filter((b) => !isReady(b)).map((b) => `${b.kind}(${b.status}: ${b.reasons.join(' ')})`);
  const leftNote = left.length ? ` 등록 대상이 아니었던 배너: ${left.join(', ')}.` : '';
  const entered = result.results.filter((r) => r.locations);
  const places = entered.length ? ` 체크한 노출 위치: ${entered.map((r) => `${r.kind} → ${r.locations.join(', ')}`).join(' / ')}.` : '';
  const unclear = entered.flatMap((r) => r.ambiguous || []);
  const unclearNote = unclear.length ? ` 확인할 점: 같은 말이 든 체크 항목이 여럿이라 첫 항목을 골랐습니다 — ${unclear.join(' / ')}.` : '';

  if (result.dryRun) {
    const times = unique(entered.flatMap((r) => r.times || []));
    const timeNote = times.length ? ` 화면의 시각 칸(건드리지 않음): ${times.join(', ')}.` : ' 등록 창에 시각 칸은 보이지 않았습니다.';
    const duplicateNote = result.duplicates.length ? ` 참고: 같은 제목·같은 기간의 배너가 이미 목록에 있습니다(${quoted(result.duplicates)}). 실제 등록 때는 새로 만들지 않습니다.` : '';
    return `시험 입력 완료(제출하지 않음): 주제배너 ${result.count}건(${result.results.map((r) => `${r.kind} "${r.title}"`).join(', ')})의 제목·이미지·노출 위치·날짜를 등록 창에 입력해 보고 입력과 일치함을 확인했습니다.`
      + ` ${period}.${places}${unclearNote}${timeNote} 상담사 검색은 1차 제출 뒤에 나오는 화면이라 시험 입력에서는 확인하지 못했습니다.${duplicateNote}${leftNote}`;
  }
  const skipped = result.skipped.length ? ` 앞선 실행에서 등록해 건너뛴 배너: ${quoted(result.skipped)}.` : '';
  if (!result.registered.length) return `새로 등록한 주제배너가 없습니다.${skipped}${leftNote}`;
  const people = result.results.filter((r) => r.matched).map((r) => `${r.kind} ${r.matched.length}명`).join(', ');
  const alertNote = result.dialogs?.length ? ` 화면 알림: ${unique(result.dialogs.map((d) => d.message)).join(' / ')}` : '';
  return `등록 완료, 주제배너 목록에서 제목·노출 기간 반영 확인: ${result.registered.length}건(${quoted(result.registered)}). ${period}.`
    + ` 상담사는 엑셀 순서대로 검색해 선택 표시를 확인했습니다(${people}).${places}${unclearNote}${skipped}${leftNote}${alertNote}`;
}

// 확정 입력값(등록 전 확인 단계가 쓴 JSON)이 그대로인지 검사한다. 확인 뒤 엑셀·이미지가 바뀌었으면 등록하지 않는다.
export async function checkSubjectPayload(root, payload, options = {}) {
  const now = await confirmPayload(payload, {
    driver: SUBJECT_BANNER_DRIVER, name: '주제배너', stage: '등록 전 확인',
    read: () => readSubjectInputs(root, options),
    fingerprint: (p) => [p.startDate, p.endDate, (p.banners || []).map((b) => [b.kind, b.status, b.title, b.image?.name, b.image?.sha256, (b.counselors || []).map((c) => c.name)])],
  });
  const imageDir = join(root, ...SUBJECT_DIR, SUBJECT_IMAGES);
  const withImagePath = (banner) => (banner.image ? { ...banner, imagePath: join(imageDir, banner.image.name) } : { ...banner });
  return { ...now, dryRun: payload.dryRun === true, banners: now.banners.map(withImagePath) };
}

// ── 화면 조작: 찾기·읽기 ─────────────────────────────────────────────────────
// 등록 창의 입력 칸을 숨은 칸까지 적는다(날짜 칸이 어떤 구조인지 알리는 용도). 값은 날짜·시각 모양만 그대로 적는다
const fieldNote = (scope) => scope.locator('input:not([type="checkbox"]):not([type="radio"]):not([type="file"])').evaluateAll((els) => els.map((el) => {
  const value = (el.value || '').trim();
  const flags = `${el.readOnly ? ':읽기전용' : ''}${el.offsetWidth || el.offsetHeight ? '' : ':숨김'}`;
  return `${el.id || el.name || el.className || '이름없음'}:${el.type}${flags}=${/^[\d\-:. ]*$/.test(value) ? `"${value}"` : '(글자)'}`;
}).slice(0, 20).join(' / ')).catch(() => '확인 불가');

// 주제배너 목록에서 제목이 같은 줄을 찾는다(제목 칸은 한 줄로 저장되므로 빈칸을 빼고 비교). 반환: [{ text, cells }]
export const findSubjectRows = (page, title) => findRows(page, title, 'td, td a, td span');
// 같은 제목을 회차마다 다시 쓰므로(예: 매달 같은 제목), 이번 회차 배너인지는 제목과 노출 시작일·종료일이 함께 맞는 줄로 가린다
const listedRows = async (page, banner, payload) => (await findSubjectRows(page, banner.title)).filter((row) => rowHasPeriod(row, payload));

// 제출 버튼: 정해진 id → 등록 창 안의 "Submit"·"등록"·"저장" 글자 버튼이 하나뿐일 때 그것
async function findSubmit(page) {
  const byId = page.locator('#modalSubmit[data-page="theme"], #btn_theme_submit, #btn_banner_submit, #modalSubmit').locator('visible=true');
  if (await byId.count()) return byId.first();
  const clickable = 'self::button or self::a or self::input[@type="submit" or @type="button"]';
  const labeled = 'normalize-space(.)="Submit" or normalize-space(@value)="Submit" or normalize-space(.)="등록" or normalize-space(.)="저장"';
  const byText = page.locator('.modal, .modal-content, .modal-dialog, form').locator(`xpath=.//*[${clickable}][${labeled}]`).locator('visible=true');
  return await byText.count() === 1 ? byText.first() : null;
}

// ── 화면 조작: 등록 창 입력(1차 제출 전) ─────────────────────────────────────
// 목록에서 등록 창을 열고 입력 칸을 잡는다. 반환: { page, name, modal, file, start, end }
async function openForm({ page, listUrl, openList }) {
  await openList();
  const opener = page.locator('.theme-popup-insert').locator('visible=true').first();
  const byText = page.locator('button, a').filter({ hasText: /^\s*(?:주제\s*배너|테마|배너)?\s*(?:추가|등록)\s*$/ }).locator('visible=true').first();
  if (await opener.count()) await opener.click({ timeout: 10000 });
  else if (await byText.count()) await byText.click({ timeout: 10000 });
  else await page.goto(new URL('/Management/Theme/add', listUrl).toString(), { waitUntil: 'domcontentloaded' });

  const name = page.locator('#bn_name').locator('visible=true').last();
  try { await name.waitFor({ state: 'visible', timeout: 10000 }); }
  catch { throw new BannerError(`주제배너 등록 창(제목 칸 bn_name)을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '등록 창' }); }
  const ancestor = name.locator(MODAL_XPATH);
  const modal = await ancestor.count() ? ancestor : page.locator('body');
  return { page, name, modal, file: modal.locator('input[type="file"]').first(), start: page.locator('#bn_startdate').first(), end: page.locator('#bn_enddate').first() };
}

async function fillTitleAndImage(form, banner) {
  if (!await setValue(form.name, banner.title)) throw new BannerError('제목을 입력하지 못했습니다.', { step: '제목' });
  if (!await form.file.count()) throw new BannerError(`이미지 올리는 칸을 찾지 못했습니다. 화면: ${await screenNote(form.modal)}`, { step: '이미지' });
  await form.file.setInputFiles(banner.imagePath);
  if (await uploadedCount(form.file) !== 1) throw new BannerError(`이미지(${banner.image.name})를 올리지 못했습니다.`, { step: '이미지' });
}

// 노출 위치 체크 한 건: 체크 항목 글자(data-text)에 위치 말과 색 이름이 함께 든 첫 항목을 켠다(예전 실행기 기준)
// 목록 화면의 검색 양식에도 같은 글자의 체크 칸이 있을 수 있어 등록 창 안에서 먼저 찾는다
const checkLocation = (modal, location) => modal.evaluate((root, { color, keyword }) => {
  const textOf = (el) => el.getAttribute('data-text') || '';
  const shown = (el) => { const wrap = el.closest('label') || el.parentElement || el; return Boolean(el.offsetWidth || el.offsetHeight || wrap.offsetWidth || wrap.offsetHeight); };
  const matches = (el) => textOf(el).includes(keyword) && textOf(el).includes(color);
  const boxesIn = (scope) => [...scope.querySelectorAll('input[type="checkbox"][data-text]')];
  const inside = boxesIn(root);
  const boxes = inside.some(matches) ? inside : boxesIn(document);
  const hits = boxes.filter(matches);
  const [box, ...others] = hits.some(shown) ? hits.filter(shown) : hits;
  if (!box) return { found: false, seen: [...new Set(boxes.filter(shown).map(textOf))].slice(0, 40) };
  if (!box.checked) box.click();
  return { found: true, text: textOf(box), checked: box.checked, others: others.map(textOf) };
}, location);

// 구분(퍼플·그린)을 차례로 바꾸며 배너의 노출 위치를 모두 체크한다. 반환: [{ ...location, text: 체크한 항목 글자, others: 같은 말이 든 다른 항목 }]
async function checkLocations({ page, modal }, banner) {
  const fail = (message) => new BannerError(message, { step: '노출 위치' });
  const type = page.locator('#popBngType').first();
  if (!await type.count()) throw fail(`구분 선택 칸(popBngType)을 찾지 못했습니다. 화면: ${await screenNote(modal)}`);
  const chosen = [];
  for (const group of GROUPS) {
    try { await type.selectOption({ value: group.value }, { timeout: 5000 }); }
    catch {
      const options = (await type.locator('option').allInnerTexts().catch(() => [])).map(clean);
      throw fail(`구분 선택 칸에 "${group.value}"(${group.color}) 항목이 없습니다. 항목: ${options.join(' / ')}`);
    }
    for (const location of banner.locations.filter((l) => l.group === group.value)) {
      // 구분을 바꾸면 체크 항목이 새로 그려지므로 나타날 때까지 기다린다
      const picked = await poll(10, 300, () => checkLocation(modal, location), (result) => result.found);
      if (!picked.found) throw fail(`노출 위치 체크 항목을 찾지 못했습니다: ${location.color} ${location.keyword}. 화면의 체크 항목: ${picked.seen.join(' / ') || '없음'}`);
      if (!picked.checked) throw fail(`노출 위치 "${picked.text}"가 체크되지 않았습니다.`);
      chosen.push({ ...location, text: picked.text, others: picked.others });
    }
  }
  return chosen;
}

// 정렬은 첫 항목(있을 때만)
const pickFirstSort = (page) => page.locator('input[name="bn_sort"][value="0"]').first().evaluate((el) => { if (!el.checked) el.click(); }).catch(() => {});

// 시각 칸은 건드리지 않는다. 화면에 있으면 어떤 값인지만 적어 둔다
const readTimes = (modal) => modal.locator('input').evaluateAll((els) => els
  .filter((el) => (el.offsetWidth || el.offsetHeight) && (el.type === 'time' || /^\d{2}:\d{2}(?::\d{2})?$/.test((el.value || '').trim())))
  .map((el) => `${el.id || el.name || '시각'}=${(el.value || '').trim() || '빈 칸'}`)).catch(() => []);

// 노출 시작일·종료일을 넣는다. 반환: 화면의 시각 칸 값(보고용)
async function fillPeriod(form, payload) {
  const { start, end, modal } = form;
  const fail = (message) => new BannerError(message, { step: '노출 기간' });
  if (!await start.count() || !await end.count()) throw fail(`노출 기간 칸(bn_startdate·bn_enddate)을 찾지 못했습니다. 화면: ${await screenNote(modal)}`);
  // 달력이 붙은 칸은 글자를 한 자씩 쳐야 달력이 날짜를 받아들인다(값만 넣으면 칸을 벗어날 때 달력이 빈 값으로 되돌린다)
  for (const [locator, value] of [[start, payload.startDate], [end, payload.endDate]]) {
    if (await setField(locator, value)) continue;
    throw fail(`노출 기간 칸에 ${value}을(를) 넣지 못했습니다(화면 값 "${await locator.inputValue().catch(() => '')}", 등록 창의 입력 칸: ${await fieldNote(modal)}).`);
  }
  // 달력이 떠 있으면 다른 칸을 가리므로 제목 칸을 눌러 닫는다
  await form.name.click().catch(() => {});
  await sleep(600);
  return readTimes(modal);
}

// 노출 위치가 선택돼 있는지 항목 글자별로 본다. 구분을 바꾸면 앞 구분의 체크 칸은 사라지고 "선택위치" 줄에 이름표로 남는다.
// 그래서 체크 칸의 글자 말고도 창에 그 글자가 남아 있는지(이름표)를 보고, 없으면 체크 상태로 본다
const placedLocations = (modal, texts) => modal.evaluate((root, wanted) => {
  const flat = (s) => (s || '').replace(/\s+/g, '');
  const all = flat(root.innerText);
  return Object.fromEntries(wanted.map((text) => {
    const boxes = [...root.querySelectorAll('input[type="checkbox"][data-text]')].filter((el) => el.getAttribute('data-text') === text);
    const boxLabels = boxes.filter((el) => { const wrap = el.closest('label') || el.parentElement; return wrap && (wrap.offsetWidth || wrap.offsetHeight) && flat(wrap.innerText).includes(flat(text)); }).length;
    const mentions = all.split(flat(text)).length - 1;
    return [text, mentions - boxLabels > 0 || boxes.some((el) => el.checked)];
  }));
}, texts);

// 제출 전 대조: 확정 입력값과 화면 값의 차이 목록(비어 있으면 일치)
async function formDiffs(form, banner, payload, chosen) {
  const { name, start, end, modal } = form;
  const diffs = [];
  if (clean(await name.inputValue()) !== banner.title) diffs.push(`제목: 화면 "${await name.inputValue()}"`);
  if (await uploadedCount(form.file) !== 1) diffs.push('이미지');
  if (await start.inputValue() !== payload.startDate || await end.inputValue() !== payload.endDate) {
    diffs.push(`노출 기간: 화면 "${await start.inputValue()}" ~ "${await end.inputValue()}" (등록 창의 입력 칸: ${await fieldNote(modal)})`);
  }
  const placed = await placedLocations(modal, chosen.map((c) => c.text));
  diffs.push(...chosen.filter((c) => !placed[c.text]).map((c) => `노출 위치 "${c.text}"가 선택되지 않음`));
  return diffs;
}

// ── 화면 조작: 1차 제출 뒤 ───────────────────────────────────────────────────
// 1차 제출부터는 관리자에 배너가 만들어진다. 멈추면 일부만 만들어진 배너가 남을 수 있어 대표 확인이 필요하다(submitted)
const afterFirstSubmit = (text) => `${text} 1차 제출 뒤에 멈췄으므로 이 배너가 관리자 목록에 일부만 만들어져 있을 수 있습니다.`;

// 1차 제출을 누르고 상담사 선택 화면을 기다린다. 반환: 상담사 검색 칸
async function submitFirst(run, button) {
  const { page, signal } = run;
  const fail = (message) => new BannerError(afterFirstSubmit(message), { step: '1차 제출', submitted: true });
  const nick = page.locator('.search_callee_nick').locator('visible=true').first();
  await run.submitting(async () => {
    try {
      await button.click();
      await poll(41, afterFirst(300), () => { signal?.throwIfAborted(); return nick.count(); });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw fail(`1차 제출 중 문제가 생겼습니다: ${errorLine(error, 160)}.`);
    }
  });
  const alerts = run.takeDialogs();
  if (!await nick.count()) throw fail(`1차 제출을 눌렀지만 상담사 선택 화면이 나오지 않았습니다.${alertNote(alerts)}`);
  return nick;
}

// 검색 결과 항목의 글자에서 예명 후보를 뽑는다(줄마다, 앞의 [구분]을 뗀 것도 함께). 예전 실행기의 정확 일치 기준
const nameCandidates = (text) => String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
  .flatMap((line) => [line, line.replace(/^\[[^\]]+\]\s*/, '').trim()]).map(squash).filter(Boolean);
const exactMatches = (items, name) => items.filter((item) => nameCandidates(item.text).includes(squash(name)));
// 화면에 보이는 검색 결과 항목. index는 숨은 항목까지 센 순서(누를 때 쓴다)
const counselorItems = (page) => page.locator('.search_callee_item').evaluateAll((els) => els
  .map((el, index) => ({ index, text: (el.innerText || el.textContent || '').trim(), active: /\bactive\b/.test(el.className || ''), shown: Boolean(el.offsetWidth || el.offsetHeight) }))
  .filter((item) => item.shown));

async function searchCounselor(page, nick, counselor) {
  if (!await setValue(nick, counselor.name)) throw new BannerError(`상담사 검색 칸에 "${counselor.name}"을(를) 입력하지 못했습니다.`, { step: '상담사 선택' });
  const called = await page.evaluate(() => { if (typeof window.callee_search !== 'function') return false; window.callee_search(); return true; }).catch(() => false);
  if (!called) await nick.press('Enter').catch(() => {});
  return poll(20, (i) => (i < 4 ? 250 : 400), async () => { const list = await counselorItems(page); return { list, hits: exactMatches(list, counselor.name) }; }, (found) => found.hits.length);
}

// 상담사 한 명을 검색해 정확히 일치하는 항목을 선택한다. 반환: { selected: 선택한 항목 글자 } 또는 못 찾았으면 { missing: 알릴 글 }
async function selectCounselor({ page, twins, hooks }, nick, counselor) {
  const fail = (message, details = null) => new BannerError(message, { step: '상담사 선택', details });
  const { list, hits } = await searchCounselor(page, nick, counselor);
  if (!hits.length) return { missing: `"${counselor.name}"(엑셀 ${counselor.cell}, 검색 결과: ${list.map((item) => clean(item.text)).slice(0, 5).join(' / ') || '없음'})` };

  // 동명이인: 기억해 둔 선택이나 대표의 답으로 가리고, 못 가리면 후보를 보여 주며 멈춘다
  const texts = unique(hits.map((item) => clean(item.text)));
  let target = hits[0], chosenBy = '';
  if (texts.length > 1) {
    const picked = pickTwin(counselor.name, texts, twins);
    if (!picked) {
      throw fail(`예명이 같은 상담사가 여럿이라 고르지 못했습니다: ${counselor.name}(엑셀 ${counselor.cell}) → ${numbered(texts)}. 누구를 넣을지 대괄호 안의 글자나 번호로 알려 주시면 다음 실행부터 기억합니다.`,
        { twins: { [counselor.name]: texts } });
    }
    target = hits.find((item) => clean(item.text) === picked.text);
    chosenBy = picked.by;
  }
  const selected = clean(target.text);
  if (!target.active) {
    await page.locator('.search_callee_item').nth(target.index).click({ timeout: 5000 });
    const isOn = async () => exactMatches(await counselorItems(page), counselor.name).some((item) => item.active && clean(item.text) === selected);
    if (!await poll(12, 250, isOn)) throw fail(`상담사 "${counselor.name}"(엑셀 ${counselor.cell})를 눌렀지만 선택 표시를 확인하지 못했습니다.`);
  }
  // 대표가 이번에 답해 준 동명이인은 다음부터 묻지 않게 기억한다
  if (chosenBy === 'answer') await hooks.remember?.(counselor.name, selected);
  return { selected };
}

// 배너의 상담사를 엑셀 순서대로 선택한다. 반환: [{ name, selected }]
// 못 찾은 상담사가 있어도 나머지를 끝까지 검색해, 고칠 예명을 한 번에 알린다(최종 제출은 하지 않는다)
async function selectCounselors(run, banner, nick) {
  const { page, signal } = run;
  try {
    await page.locator('.search_callee_category_1').first().selectOption({ value: 'call' }, { timeout: 5000 }).catch(() => {});
    const matched = [], missing = [];
    for (const counselor of banner.counselors) {
      signal?.throwIfAborted();
      const picked = await selectCounselor(run, nick, counselor);
      if (picked.missing) missing.push(picked.missing);
      else matched.push({ name: counselor.name, selected: picked.selected });
    }
    if (missing.length) throw new BannerError(`정확히 일치하는 검색 결과가 없는 상담사 ${missing.length}명: ${missing.join(', ')}. 나머지 ${matched.length}명은 찾아서 선택했습니다.`, { step: '상담사 선택' });
    return matched;
  } catch (error) {
    if (signal?.aborted) throw error;
    await run.shot(`subject-${banner.kind}-error`);
    const base = error instanceof BannerError ? error : new BannerError(`상담사 선택 중 문제가 생겼습니다: ${errorLine(error, 160)}`, { step: '상담사 선택' });
    throw new BannerError(afterFirstSubmit(`${base.message} 최종 제출은 누르지 않았습니다.`), { step: base.step, submitted: true, details: base.details });
  }
}

// 최종 제출을 누른다. 반환: 그사이 뜬 화면 알림
async function submitFinal(run, banner) {
  const { page, signal } = run;
  const button = await findSubmit(page);
  if (!button) throw new BannerError(afterFirstSubmit(`최종 제출 버튼을 찾지 못했습니다. 화면: ${await screenNote(page.locator('body'))}.`), { step: '최종 제출', submitted: true });
  await run.keepShot(`subject-${banner.kind}-before-final`);
  await run.submitting(async () => {
    try {
      await button.click();
      await sleep(2500);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new BannerError(`최종 제출 중 문제가 생겼습니다(${errorLine(error, 160)}). 실제로 저장됐는지 관리자 목록에서 확인해 주세요.`, { step: '최종 제출', submitted: true, details: { pending: banner.title } });
    }
  });
  return run.takeDialogs();
}

// 최종 제출 뒤 목록에 제목·기간이 같은 줄이 나타나는지 본다(몇 번 다시 열어 본다)
async function confirmListed({ page, payload, openList }, banner, alerts) {
  const row = await poll(4, afterFirst(2000), async () => {
    await openList().catch(() => {});
    return (await listedRows(page, banner, payload).catch(() => []))[0] || null;
  });
  if (row) return;
  throw new BannerError(`최종 제출을 눌렀지만 주제배너 목록에서 "${banner.title}"(${payload.startDate} ~ ${payload.endDate})을(를) 찾지 못했습니다.${alertNote(alerts)}`,
    { step: '반영 확인', submitted: true, details: { pending: banner.title } });
}

// ── 등록 실행 ────────────────────────────────────────────────────────────────
// 주제배너 실행이 더 쓰는 것: 목록 화면 주소와 열기·확인
function createSubjectRun(page, payload, { url, ...options }) {
  const run = createRun(page, payload, options);
  run.listUrl = new URL(url);
  run.openList = () => openTable(page, run.listUrl);
  run.onList = () => {
    try { return new URL(page.url()).pathname.toLowerCase().startsWith(run.listUrl.pathname.replace(/\/$/, '').toLowerCase()); }
    catch { return false; }
  };
  return run;
}

// 배너 하나: 등록 창 열기 → 제목·이미지·노출 위치·날짜 입력 → 대조 → (시험 입력이면 닫고 끝) 1차 제출 → 상담사 선택 → 최종 제출 → 목록 확인
// 반환: { locations, ambiguous, times, matched? } (결과 보고용)
async function registerOne(run, banner, label) {
  const { page, payload, step } = run;
  step(`등록 창 열기 ${label}`);
  const form = await openForm(run);
  step(`제목·이미지 입력 ${label}`);
  await fillTitleAndImage(form, banner);
  step(`노출 위치 ${locationText(banner)}`);
  const chosen = await checkLocations(form, banner);
  await pickFirstSort(page);
  step(`노출 기간 ${payload.startDate} ~ ${payload.endDate}`);
  const times = await fillPeriod(form, payload);

  step(`제출 전 대조 ${label}`);
  const diffs = await formDiffs(form, banner, payload, chosen);
  await run.keepShot(`subject-${banner.kind}-before-submit`);
  if (diffs.length) throw new BannerError(`제출 전 대조에서 입력값과 화면이 다릅니다(${label}): ${diffs.join(' · ')}. 제출하지 않았습니다.`, { step: '제출 전 대조', details: { diffs } });
  const first = await findSubmit(page);
  if (!first) throw new BannerError(`제출 버튼을 찾지 못했습니다. 제출하지 않았습니다. 화면: ${await screenNote(page.locator('body'))}`, { step: '1차 제출' });
  const info = {
    locations: chosen.map((c) => c.text),
    ambiguous: chosen.filter((c) => c.others.length).map((c) => `${c.text}(같은 말이 든 다른 항목: ${c.others.join(', ')})`),
    times,
  };
  if (payload.dryRun) { await closeModal(page, form.modal); return info; }

  step(`1차 제출 ${label}`);
  const nick = await submitFirst(run, first);
  step(`상담사 ${banner.counselors.length}명 선택 ${label}`);
  info.matched = await selectCounselors(run, banner, nick);
  step(`최종 제출 ${label}`);
  const alerts = await submitFinal(run, banner);
  step(`목록에서 반영 확인 ${label}`);
  await confirmListed(run, banner, alerts);
  await run.markRegistered(banner.title);
  return info;
}

// 등록 대상 가운데 이번에 화면에 입력할 배너(todo)를 고른다. 같은 제목·같은 기간의 배너가 이미 목록에 있으면 만들지 않는다:
// 앞선 실행이 등록·확인한 것(done)이면 건너뛰고, 아니면 그 배너만 보류한다. 시험 입력은 제출하지 않으므로 그대로 입력해 본다
async function chooseBanners({ page, payload }, done) {
  const todo = [], results = [], skipped = [], duplicates = [];
  for (const banner of payload.banners.filter(isReady)) {
    const exists = (await listedRows(page, banner, payload)).length > 0;
    if (exists) duplicates.push(banner.title);
    const result = { kind: banner.kind, title: banner.title };
    if (!exists || payload.dryRun) todo.push(banner);
    else if (done.includes(banner.title)) { skipped.push(banner.title); results.push({ ...result, status: DONE, reason: '앞선 실행에서 등록·확인함' }); }
    else results.push({ ...result, status: HOLD, reason: `같은 제목·같은 기간(${payload.startDate} ~ ${payload.endDate})의 배너가 이미 목록에 있어 새로 만들지 않았습니다. 일부만 만들어진 배너라면 관리자 화면에서 정리한 뒤 다시 진행해 주세요.` });
  }
  return { todo, results, skipped, duplicates };
}

// 끝내지 못한 배너의 결과. 1차 제출 뒤에 멈췄으면(submitted) 확인 필요, 그 전이면 실패
function stoppedResult(run, banner, error) {
  const known = error instanceof BannerError;
  const submitted = Boolean(known && error.submitted);
  return {
    kind: banner.kind, title: banner.title, status: submitted ? HOLD : FAILED, submitted,
    reason: known ? stepMessage(error) : run.screenError(error).message,
    twins: known ? error.details?.twins : null,
    pending: known ? error.details?.pending : '',
  };
}

// 끝내지 못한 배너가 있을 때 던질 오류: 배너별 결과와, 대표에게 물을 동명이인(twins)·반영이 불확실한 제목(pending)을 함께 싣는다
function unfinishedError(results, stopped) {
  const twins = Object.assign({}, ...stopped.map((r) => r.twins || {}));
  const pending = stopped.find((r) => r.pending)?.pending;
  const lines = results.map((r) => `- ${r.kind} "${r.title}": ${r.status}${r.reason ? ` — ${r.reason}` : ''}`);
  return new BannerError(`주제배너 ${results.length}건 가운데 ${stopped.length}건을 끝내지 못했습니다.\n${lines.join('\n')}`, {
    step: '결과', submitted: stopped.some((r) => r.submitted),
    details: { results, ...(Object.keys(twins).length ? { twins } : {}), ...(pending ? { pending } : {}) },
  });
}

// 등록 실행. 등록 대상 배너를 하나씩 처리하고, 한 배너가 실패해도 나머지 배너는 계속한다.
// hooks: shot(이름), beforeSubmit()/afterSubmit() 제출 전후(확인 창 허용), dialogs() 그사이 뜬 알림, remember(예명, 선택), progress([이번에 등록·확인한 제목])
// done: 앞선 실행에서 등록·확인한 제목(목록에 있으면 건너뛴다). 반환: { dryRun, registered, skipped, duplicates, results, dialogs, steps, evidence, count }
// 끝내지 못한 배너가 하나라도 있으면 배너별 결과를 적은 BannerError를 던진다(1차 제출 뒤에 멈춘 배너가 있으면 submitted)
export async function registerSubjectBanners(page, payload, { url = SUBJECT_LIST_URL, hooks = {}, signal = null, twins = {}, done = [] } = {}) {
  const run = createSubjectRun(page, payload, { url, hooks, signal, twins });
  try {
    run.step('주제배너 목록 열기');
    await run.openList();
    if (!run.onList()) throw new BannerError('주제배너 목록 화면을 열지 못했습니다. 관리자 로그인 상태를 확인해 주세요.', { step: '화면 열기' });

    const { todo, results, skipped, duplicates } = await chooseBanners(run, done);
    for (const [index, banner] of todo.entries()) {
      try {
        const info = await registerOne(run, banner, `${index + 1}/${todo.length} ${banner.kind} "${banner.title}"`);
        results.push({ kind: banner.kind, title: banner.title, status: payload.dryRun ? TRIED : DONE, reason: '', ...info });
      } catch (error) {
        if (signal?.aborted) throw error;
        await run.shot(`subject-${banner.kind}-stopped`);
        const result = stoppedResult(run, banner, error);
        // 1차 제출 전에 멈췄으면 입력하던 창을 닫아 다음 배너에 영향을 주지 않게 한다
        if (!result.submitted) await run.openList().catch(() => {});
        results.push(result);
      }
    }
    await run.keepShot('subject-result');

    const stopped = results.filter((r) => r.status !== DONE && r.status !== TRIED);
    if (stopped.length) throw unfinishedError(results, stopped);
    return { dryRun: payload.dryRun === true, registered: run.registered, skipped, duplicates, results, dialogs: run.dialogs, steps: run.steps, evidence: run.evidence, count: todo.length };
  } catch (error) {
    if (error instanceof BannerError) throw error;
    await run.shot('error');
    throw run.screenError(error);
  }
}
