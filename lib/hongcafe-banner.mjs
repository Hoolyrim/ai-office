// 홍카페 관리자 「진짜사진 진짜상담」 캠페인 배너 등록(AI 없이 정해진 순서로 입력·저장·확인).
// 예전 로컬 실행기(파이썬·셀레니움)의 등록 기준을 옮겼다. 로그인 정보는 다루지 않고 계정 연결의 브라우저 창을 쓴다.
//   1) readRealPhotoInputs: 보관함/광고등록/진짜사진배너 의 엑셀·이미지를 읽어 확정 입력값을 만든다(사전 확인).
//   2) registerRealPhotoBanner: 확정 입력값대로 관리자 화면에 입력하고, 저장 뒤 배너 목록에서 반영을 확인한다.
// 등록 절차들이 함께 쓰는 도구는 lib/hongcafe-common.mjs에 있다.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  BannerError, IMAGE_EXT, ISO_DATE, MODAL_XPATH, REAL_PHOTO_DRIVER,
  afterFirst, alertNote, alertText, clean, closeModal, confirmPayload, createRun, endedWarning, errorLine, fileInputRunner, findRows, imageInfo, isDirectory, loadTwins,
  noticeLines, openTable, parseBannerPeriod, pickTwin, poll, pressAndSettle, readFirstSheet, repeated, setField, sleep, squash, todayKst, twinsError,
} from './hongcafe-common.mjs';

export { REAL_PHOTO_DRIVER };
export const REAL_PHOTO_DIR = ['보관함', '광고등록', '진짜사진배너'];
export const REAL_PHOTO_EXCEL = 'real_photo_banner_list.xlsx';
export const REAL_PHOTO_IMAGES = 'real_photo_images';
export const REAL_PHOTO_LIST_URL = 'https://hongcafe.peoplev.co.kr/management/banner';
const WHERE = REAL_PHOTO_DIR.join('/');
const TITLE_SUFFIX = '진짜사진 진짜상담 배너';
const BANNER_TYPE = '캠페인';
const LINK = '/campaign/realauth';
const LOCATIONS = ['전화상담 메인 퍼플', '채팅상담 메인 퍼플', '전화상담 메인 그린', '채팅상담 메인 그린'];
const START_TIME = '00:00:01', END_TIME = '23:59:59';
// 관리자 화면이 받는 상담사·이미지 수
const MAX_ITEMS = 20;
// 관리자 화면의 배너명 칸이 받는 글자 수(넘으면 잘려서 저장되고 목록에서 배너명으로 찾지 못한다. 2026-12-03 실제 등록에서 확인)
const TITLE_MAX = 30;
// 이 날수를 넘는 노출 기간은 확인을 권한다
const LONG_PERIOD_DAYS = 14;
// 엑셀에서 읽는 열 수(A 기간, B 예명, C 동명이인 구분 글자)와 rows 배열에서의 위치(2행: 기간, 3행 이하: 상담사)
const EXCEL_COLUMNS = 3, PERIOD_ROW = 1, FIRST_COUNSELOR_ROW = 2;

export const realPhotoTitle = (periodText) => `${clean(periodText)} ${TITLE_SUFFIX}`;

// ── 입력 자료 읽기 ───────────────────────────────────────────────────────────
// A2의 기간에서 배너명·노출 일정을 채운다
function readPeriod(payload, rows, today, errors, warnings) {
  payload.periodText = clean(rows[PERIOD_ROW]?.[0]);
  if (!payload.periodText) { errors.push('엑셀 A2에 기간이 없습니다(예: 11.30 ~ 12.6).'); return; }
  try {
    const { startDate, endDate, yearAssumed, days } = parseBannerPeriod(payload.periodText, { today });
    Object.assign(payload, { startDate, endDate, yearAssumed, title: realPhotoTitle(payload.periodText) });
    if (payload.title.length > TITLE_MAX) errors.push(`배너명 "${payload.title}"이(가) ${payload.title.length}자입니다. 관리자 화면은 ${TITLE_MAX}자까지만 저장하니 엑셀 A2의 기간을 짧게 적어 주세요(예: 연도 없이 12.7 ~ 12.13).`);
    if (days > LONG_PERIOD_DAYS) warnings.push(`노출 기간이 ${days}일입니다. 기간이 맞는지 확인해 주세요.`);
    if (endDate < today) warnings.push(endedWarning(endDate, today));
  } catch (error) { errors.push(error.message); }
}

// B3 이하의 상담사 예명과 C열의 동명이인 구분 글자
function readCounselors(payload, rows, errors) {
  payload.counselors = rows.slice(FIRST_COUNSELOR_ROW)
    .map((row, i) => ({ name: clean(row[1]), hint: clean(row[2]), cell: `B${i + FIRST_COUNSELOR_ROW + 1}` }))
    .filter((counselor) => counselor.name);
  if (!payload.counselors.length) errors.push('엑셀 B3 이하에 상담사 예명이 없습니다.');
  if (payload.counselors.length > MAX_ITEMS) errors.push(`상담사가 ${payload.counselors.length}명입니다. 최대 ${MAX_ITEMS}명까지 등록할 수 있습니다.`);
  for (const [again, first] of repeated(payload.counselors, (c) => `${squash(c.name)}|${squash(c.hint)}`)) {
    errors.push(`예명이 엑셀에 두 번 있습니다: ${again.name} (${first.cell}, ${again.cell})`);
  }
}

// 이미지 폴더의 그림 파일(파일 이름 순서가 올리는 순서다)
function readImages(payload, imageDir, errors, warnings) {
  if (!isDirectory(imageDir)) { errors.push(`이미지 폴더가 없습니다: ${WHERE}/${REAL_PHOTO_IMAGES}`); return; }
  const isImage = (entry) => entry.isFile() && IMAGE_EXT.test(entry.name);
  const entries = readdirSync(imageDir, { withFileTypes: true });
  const names = entries.filter(isImage).map((entry) => entry.name).sort();
  const others = entries.filter((entry) => !isImage(entry)).map((entry) => entry.name);
  if (others.length) warnings.push(`이미지 폴더에 올리지 않는 항목이 있습니다(무시함): ${others.slice(0, 5).join(', ')}${others.length > 5 ? ` 외 ${others.length - 5}개` : ''}`);
  if (!names.length) errors.push(`이미지가 없습니다: ${WHERE}/${REAL_PHOTO_IMAGES} (JPG·JPEG·PNG·WEBP)`);
  if (names.length > MAX_ITEMS) errors.push(`이미지가 ${names.length}장입니다. 최대 ${MAX_ITEMS}장까지 올릴 수 있습니다.`);
  // 수량 초과일 때는 지문을 다 읽지 않는다(어차피 등록할 수 없다)
  payload.images = names.slice(0, MAX_ITEMS * 2).map((name) => imageInfo(imageDir, name));
  const empty = payload.images.filter((image) => !image.size).map((image) => image.name);
  if (empty.length) errors.push(`빈 이미지 파일이 있습니다: ${empty.join(', ')}`);
}

// 상담사와 이미지 짝: 파일 이름에 예명이 든 이미지가 상담사마다 있어야 한다. 일부만 빠져도 등록하지 않고 빠진 상담사를 알린다.
// 관리자 화면은 둘을 따로 받아 짝을 검사하지 않으므로 여기서 막는다. 명단에 없는 이름의 이미지·남는 이미지는 참고로만 알린다
function checkPairing({ counselors, images }, errors, warnings) {
  // 명단이나 이미지가 아예 없으면 앞에서 이미 등록 불가로 알렸다
  if (!counselors.length || !images.length) return;
  const stems = images.map((image) => squash(image.name.replace(/\.[^.]+$/, '')));
  const noImage = counselors.filter((c) => !stems.some((stem) => stem.includes(squash(c.name))));
  const noName = images.filter((image) => !counselors.some((c) => squash(image.name).includes(squash(c.name)))).map((image) => image.name);
  if (noImage.length) {
    errors.push(`이미지가 빠진 상담사가 ${noImage.length}명 있습니다: ${noImage.map((c) => `${c.name}(엑셀 ${c.cell})`).join(', ')}. ${WHERE}/${REAL_PHOTO_IMAGES} 에 파일 이름에 예명이 든 이미지를 넣어 주세요.`);
  } else if (images.length < counselors.length) {
    errors.push(`이미지가 ${images.length}장으로 상담사 ${counselors.length}명보다 적습니다. 상담사마다 이미지가 한 장씩 있어야 합니다.`);
  } else if (images.length > counselors.length) {
    warnings.push(`상담사 ${counselors.length}명, 이미지 ${images.length}장으로 수가 다릅니다.`);
  }
  if (noName.length) warnings.push(`명단에 없는 이름의 이미지 파일: ${noName.join(', ')}`);
}

// 입력 폴더를 읽어 확정 입력값과 문제 목록을 만든다. errors가 있으면 등록할 수 없다.
// 엑셀: A2 기간, B3 이하 상담사 예명(최대 20명), C열(선택)은 동명이인 구분 글자(검색 결과에 함께 보이는 글자, 예: 그린 3단계).
export async function readRealPhotoInputs(root, { today = todayKst(), loadExcel = null } = {}) {
  const dir = join(root, ...REAL_PHOTO_DIR);
  const errors = [], warnings = [];
  const payload = {
    driver: REAL_PHOTO_DRIVER, version: 1, folder: WHERE, periodText: '', title: '',
    startDate: '', startTime: START_TIME, endDate: '', endTime: END_TIME, yearAssumed: false,
    bannerType: BANNER_TYPE, link: LINK, locations: [...LOCATIONS], counselors: [], images: [],
  };
  const rows = await readFirstSheet(join(dir, REAL_PHOTO_EXCEL), { where: `${WHERE}/${REAL_PHOTO_EXCEL}`, columns: EXCEL_COLUMNS, loadExcel }, errors);
  if (rows) {
    readPeriod(payload, rows, today, errors, warnings);
    readCounselors(payload, rows, errors);
  }
  readImages(payload, join(dir, REAL_PHOTO_IMAGES), errors, warnings);
  // 지난번에 대표가 골라 준 동명이인(확인표에 보여 주기만 한다. 실제 선택은 등록 때 검색 결과와 맞춰 본다)
  const kept = loadTwins(root, REAL_PHOTO_DIR);
  payload.remembered = Object.fromEntries(payload.counselors.filter((c) => !c.hint && kept[c.name]).map((c) => [c.name, kept[c.name]]));
  checkPairing(payload, errors, warnings);
  return { payload, errors, warnings };
}

// ── 사람이 읽는 글 ───────────────────────────────────────────────────────────
// 확인표의 상담사 표기: 예명(구분 글자) 또는 예명(동명이인, 지난번 선택: …)
function counselorLabel(counselor, remembered = {}) {
  if (counselor.hint) return `${counselor.name}(${counselor.hint})`;
  const kept = remembered[counselor.name];
  return kept ? `${counselor.name}(동명이인, 지난번 선택: ${kept.replace(/^[^[]*\[|\]$/g, '')})` : counselor.name;
}

// 사람이 읽는 사전 확인표(대시보드 확인 질문·직원 보고에 그대로 쓴다)
export function realPhotoPreview({ payload, errors = [], warnings = [] }) {
  const yearNote = payload.yearAssumed ? ` (엑셀에 연도가 없어 ${payload.startDate.slice(0, 4)}년 시작으로 봤습니다)` : '';
  const lines = [
    `배너명: ${payload.title || '(기간 없음)'}`,
    `노출 일정: ${payload.startDate || '?'} ${payload.startTime} ~ ${payload.endDate || '?'} ${payload.endTime}${yearNote}`,
    `배너종류: ${payload.bannerType} · 연결 경로: ${payload.link}`,
    `노출 위치(${payload.locations.length}곳): ${payload.locations.join(', ')}`,
    `상담사(${payload.counselors.length}명): ${payload.counselors.map((c) => counselorLabel(c, payload.remembered)).join(', ') || '없음'}`,
    `이미지(${payload.images.length}장, 올리는 순서): ${payload.images.map((image) => image.name).join(', ') || '없음'}`,
  ];
  if (payload.dryRun) lines.push('시험 입력: 화면에 입력만 해 보고 저장(Submit)은 누르지 않습니다.');
  return [...lines, ...noticeLines(warnings, errors)].join('\n');
}

// 실행 결과를 사람이 읽는 요약으로(업무 보고·기록용)
export function realPhotoSummary(payload, result) {
  const base = `배너명 "${payload.title}", 노출 ${payload.startDate} ${payload.startTime} ~ ${payload.endDate} ${payload.endTime}, 위치 ${payload.locations.length}곳, 이미지 ${payload.images.length}장, 상담사 ${payload.counselors.length}명`;
  if (result.dryRun) {
    const duplicateNote = result.duplicate ? ' 참고: 같은 이름의 배너가 이미 목록에 있습니다.' : '';
    return `시험 입력 완료(저장하지 않음): ${base}. 화면 값이 입력과 모두 일치했습니다.${duplicateNote} 선택된 상담사: ${result.matched.map((m) => m.selected).join(', ')}`;
  }
  return `등록 완료, 배너 목록에서 반영 확인: ${base}. 목록의 일정·연결 경로·노출 위치가 입력과 일치합니다.`
    + ` 이미지·상담사는 제출 직전 화면에서 ${result.form.imageCount}장·${result.form.counselorCount}명으로 확인했습니다.${alertText(result.dialogs)}`;
}

// 확정 입력값(사전 확인 단계가 쓴 JSON)이 그대로인지 검사한다. 사전 확인 뒤 엑셀·이미지가 바뀌었으면 등록하지 않는다.
export async function checkRealPhotoPayload(root, payload, options = {}) {
  const now = await confirmPayload(payload, {
    driver: REAL_PHOTO_DRIVER, name: '진짜사진 배너', stage: '사전 확인',
    read: () => readRealPhotoInputs(root, options),
    fingerprint: (p) => [p.title, p.startDate, p.startTime, p.endDate, p.endTime, p.bannerType, p.link, p.locations,
      (p.counselors || []).map((c) => [c.name, c.hint || '']), (p.images || []).map((image) => [image.name, image.sha256])],
  });
  const imageDir = join(root, ...REAL_PHOTO_DIR, REAL_PHOTO_IMAGES);
  return { ...now, dryRun: payload.dryRun === true, imagePaths: now.images.map((image) => join(imageDir, image.name)) };
}

// 사전 확인 단계(자동 조회, AI 없음): 엑셀·이미지를 읽어 확정 입력값과 확인표를 업무 폴더에 쓴다. 관리자 화면은 건드리지 않는다
export const REAL_PHOTO_INPUT = 'hongcafe-real-photo-input', REAL_PHOTO_INPUT_DRY = 'hongcafe-real-photo-input-dryrun';
const inputRunner = fileInputRunner({ name: '진짜사진 배너', heading: '[진짜사진 배너 사전 확인]', read: readRealPhotoInputs, preview: realPhotoPreview });
export const runRealPhotoInput = inputRunner(false), runRealPhotoInputDry = inputRunner(true);

// ── 화면 조작: 배너 목록 ─────────────────────────────────────────────────────
// 배너 목록(첫 화면)에서 배너명이 같은 줄을 찾는다. 반환: [{ text, cells }]
export const findBannerRows = (page, title) => findRows(page, title, 'td');

// 목록 줄이 확정 입력값과 다른 점(일정·시각·연결 경로·노출 위치). 비어 있으면 일치
export function rowMatches(row, payload) {
  const text = squash(row.text);
  const wanted = [
    ['시작', `${payload.startDate} ${payload.startTime}`],
    ['종료', `${payload.endDate} ${payload.endTime}`],
    ['연결 경로', payload.link],
    ...payload.locations.map((location) => ['노출 위치', location]),
  ];
  return wanted.filter(([, value]) => !text.includes(squash(value))).map(([label, value]) => `${label} ${value}`);
}

// 배너관리 첫 화면은 모든 종류가 섞여 나오므로, 화면의 검색 양식과 같은 주소(배너종류=캠페인)로 캠페인 배너만 최신순으로 연다
function openList(page, url) {
  const list = new URL(url);
  list.searchParams.set('bng_type', 'campaign');
  return openTable(page, list);
}

// ── 화면 조작: 등록 팝업 읽기 ────────────────────────────────────────────────
// 등록 팝업의 현재 값 읽기(제출 전 대조·시험 입력 보고용)
// 반환: { name, type, link, dates, times, locations: { 위치: 선택 여부|null(버튼 없음) }, imageCount, counselorCount, selected: [선택된 상담사 글자] }
// imageCount·counselorCount는 화면의 "현재 이미지: n / 20"·"선택된 상담사 (n/20)" 표시이고, 표시가 없으면 -1이다
function readForm(modal) {
  return modal.evaluate((root, { locationLabels, maxItems }) => {
    const norm = (v) => (v || '').replace(/\s+/g, ' ').trim();
    const textOf = (node) => norm(node.innerText || node.textContent);
    const visible = (el) => { const s = getComputedStyle(el); return el.offsetWidth > 0 && el.offsetHeight > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
    const all = (selector, scope = root) => Array.from(scope.querySelectorAll(selector));
    const isOn = (el) => /\bactive\b/.test(el.className || '') || Boolean(el.querySelector('input:checked')) || el.getAttribute('aria-pressed') === 'true';
    const shownCount = (pattern) => Number((root.innerText || '').match(new RegExp(pattern))?.[1] ?? -1);

    const textValues = all('input[type="text"], input:not([type])').filter((el) => visible(el) && !el.disabled).map((el) => el.value.trim());
    const typeSelect = all('select').filter(visible).find((select) => Array.from(select.options).some((option) => norm(option.textContent) === '캠페인'));
    const link = all('input').filter(visible).find((el) => /URL/i.test(el.placeholder || '') || el.name === 'bn_link' || el.id === 'bn_link');
    const nameInput = all('#bn_name').filter(visible).pop();
    const locations = Object.fromEntries(locationLabels.map((label) => {
      const button = all('label, button').find((node) => textOf(node) === label);
      return [label, button ? isOn(button) : null];
    }));

    // 선택된 상담사: "선택된 상담사 (n/20)" 제목 다음의 보이는 상자에서 "예명 [구분]" 꼴의 항목
    const header = all('*').find((node) => new RegExp(`^선택된 상담사\\s*\\(\\d+\\s*\\/\\s*${maxItems}\\)$`).test(textOf(node)));
    let box = header?.nextElementSibling;
    while (box && !visible(box)) box = box.nextElementSibling;
    const selected = [];
    for (const node of box ? [box, ...all('*', box)] : []) {
      const text = textOf(node);
      const isItem = text && text !== 'X' && text.includes('[') && text.includes(']') && !node.querySelector('*:not(button):not(span):not(i):not(a)');
      if (isItem && !selected.includes(text)) selected.push(text);
    }
    return {
      name: nameInput ? nameInput.value : null,
      type: typeSelect ? norm(typeSelect.options[typeSelect.selectedIndex]?.textContent) : null,
      link: link ? link.value : null,
      dates: textValues.filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)),
      times: textValues.filter((v) => /^\d{2}:\d{2}:\d{2}$/.test(v)),
      locations,
      imageCount: shownCount(`현재 이미지:\\s*(\\d+)\\s*\\/\\s*${maxItems}`),
      counselorCount: shownCount(`선택된 상담사\\s*\\((\\d+)\\s*\\/\\s*${maxItems}\\)`),
      selected,
    };
  }, { locationLabels: LOCATIONS, maxItems: MAX_ITEMS });
}

// "예명 [구분]" 글자에서 예명만(비교용)
const nameOf = (text) => squash(text.split('[')[0]);
const selectedHas = (form, name) => form.selected.some((text) => nameOf(text) === squash(name));

// 확정 입력값과 화면 값의 차이 목록(비어 있으면 일치)
export function formMismatches(form, payload) {
  const diffs = [];
  if (clean(form.name) !== clean(payload.title)) diffs.push(`배너명: 화면 "${form.name ?? '없음'}"`);
  if (form.type !== payload.bannerType) diffs.push(`배너종류: 화면 "${form.type ?? '없음'}"`);
  if (clean(form.link) !== payload.link) diffs.push(`연결 경로: 화면 "${form.link ?? '없음'}"`);
  if (form.dates[0] !== payload.startDate || form.dates[1] !== payload.endDate) diffs.push(`노출 날짜: 화면 ${form.dates.join(' ~ ') || '없음'}`);
  if (form.times[0] !== payload.startTime || form.times[1] !== payload.endTime) diffs.push(`노출 시각: 화면 ${form.times.join(' ~ ') || '없음'}`);
  for (const location of payload.locations) {
    if (form.locations[location] !== true) diffs.push(`노출 위치 "${location}": ${form.locations[location] === null ? '버튼 없음' : '선택 안 됨'}`);
  }
  if (form.imageCount !== payload.images.length) diffs.push(`이미지 수: 화면 ${form.imageCount < 0 ? '확인 불가' : form.imageCount}장, 입력 ${payload.images.length}장`);
  if (form.counselorCount !== payload.counselors.length) diffs.push(`상담사 수: 화면 ${form.counselorCount < 0 ? '확인 불가' : form.counselorCount}명, 입력 ${payload.counselors.length}명`);
  const unselected = payload.counselors.filter((c) => !selectedHas(form, c.name)).map((c) => c.name);
  if (form.selected.length && unselected.length) diffs.push(`선택 목록에 없는 상담사: ${unselected.join(', ')}`);
  return diffs;
}

// ── 화면 조작: 등록 팝업 입력 ────────────────────────────────────────────────
// 배너추가 → 캠페인 탭으로 등록 팝업을 연다. 반환: { name: 배너명 칸, modal }
async function openPopup(page) {
  const fail = (message) => new BannerError(message, { step: '팝업 열기' });
  const add = page.locator('button, a').filter({ hasText: '배너추가' }).locator('visible=true').first();
  await add.click({ timeout: 10000 }).catch(() => { throw fail('"배너추가" 버튼을 찾지 못했습니다.'); });
  const tab = page.locator('a, button').filter({ hasText: /^\s*캠페인\s*$/ }).locator('visible=true').first();
  await tab.click({ timeout: 10000 }).catch(() => { throw fail('"캠페인" 탭을 찾지 못했습니다.'); });
  const name = page.locator('#bn_name').locator('visible=true').last();
  await name.waitFor({ state: 'visible', timeout: 10000 }).catch(() => { throw fail('배너 등록 팝업(배너명 칸)을 찾지 못했습니다.'); });
  const ancestor = name.locator(MODAL_XPATH);
  return { name, modal: await ancestor.count() ? ancestor : page.locator('body') };
}

async function chooseType(page, modal, bannerType) {
  const typeSelect = modal.locator('select').locator('visible=true').filter({ has: page.locator('option', { hasText: /^\s*캠페인\s*$/ }) }).first();
  if (!await typeSelect.count()) throw new BannerError('배너종류 선택 칸을 찾지 못했습니다.', { step: '배너종류' });
  await typeSelect.selectOption({ value: 'campaign' }).catch(() => typeSelect.selectOption({ label: bannerType }));
  await sleep(300);
}

// 노출 위치 버튼을 모두 켠다(이미 켜진 것은 그대로 둔다)
async function pressLocations(modal, locations) {
  for (const location of locations) {
    const button = modal.locator(`xpath=.//*[self::label or self::button][normalize-space(.)="${location}"]`).first();
    if (!await button.count()) {
      const seen = await modal.locator('label, button').evaluateAll((els) => els.map((el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()).filter((t) => t && t.length < 30));
      throw new BannerError(`노출 위치 버튼을 찾지 못했습니다: ${location}. 화면의 버튼: ${[...new Set(seen)].slice(0, 30).join(' / ')}`, { step: '노출 위치' });
    }
    const isOn = await button.evaluate((el) => /\bactive\b/.test(el.className || '') || Boolean(el.querySelector('input:checked')) || el.getAttribute('aria-pressed') === 'true');
    if (!isOn) { await button.evaluate((el) => el.click()); await sleep(150); }
  }
}

// 이미지를 한 번에 올리고 화면의 "현재 이미지" 수가 올린 만큼 늘어날 때까지 기다린다
async function uploadImages(modal, imagePaths, signal) {
  const fail = (message) => new BannerError(message, { step: '이미지' });
  const before = (await readForm(modal)).imageCount;
  const files = modal.locator('input[type="file"]');
  if (!await files.count()) throw fail('이미지 올리는 칸을 찾지 못했습니다.');
  const visibleFile = files.locator('visible=true').first();
  const input = await visibleFile.count() ? visibleFile : files.last();
  if (imagePaths.length > 1 && !await input.evaluate((el) => el.multiple)) throw fail('이미지 칸이 한 번에 한 장만 받습니다. 화면이 바뀌었는지 확인해 주세요.');
  await input.setInputFiles(imagePaths);
  const wanted = Math.max(0, before) + imagePaths.length;
  const count = await poll(60, 500, async () => {
    const now = (await readForm(modal)).imageCount;
    if (now < wanted) signal?.throwIfAborted();
    return now;
  }, (now) => now >= wanted);
  if (count !== wanted) throw fail(`이미지 업로드를 확인하지 못했습니다(화면 ${count < 0 ? '표시 없음' : `${count}장`}, 올린 ${imagePaths.length}장).`);
}

async function fillLink(modal, link) {
  const input = modal.locator('input[placeholder*="URL"], input[name="bn_link"], #bn_link').locator('visible=true').first();
  if (!await input.count() || !await setField(input, link)) throw new BannerError('연결 경로(URL) 칸에 입력하지 못했습니다.', { step: '연결 경로' });
}

// 날짜 칸과 시각 칸이 따로 있다(날짜 칸에 시각을 함께 넣으면 저장되지 않는다). 지금 들어 있는 값의 모양으로 칸을 가린다
async function fillSchedule(modal, payload) {
  const fail = (message) => new BannerError(message, { step: '노출 일정' });
  const textInputs = modal.locator('input[type="text"], input:not([type])');
  const inputs = await textInputs.evaluateAll((els) => els.map((el, index) => ({ index, value: (el.value || '').trim(), usable: el.offsetWidth > 0 && el.offsetHeight > 0 && !el.disabled })));
  const indexesOf = (shape) => inputs.filter((input) => input.usable && shape.test(input.value)).map((input) => input.index);
  const dates = indexesOf(ISO_DATE), times = indexesOf(/^\d{2}:\d{2}:\d{2}$/);
  if (dates.length < 2 || times.length < 2) throw fail(`노출 일정 칸을 찾지 못했습니다(날짜 칸 ${dates.length}개, 시각 칸 ${times.length}개).`);
  const schedule = [[dates[0], payload.startDate], [times[0], payload.startTime], [dates[1], payload.endDate], [times[1], payload.endTime]];
  for (const [index, value] of schedule) {
    if (!await setField(textInputs.nth(index), value)) throw fail(`노출 일정 칸에 ${value}을(를) 넣지 못했습니다.`);
  }
}

// ── 화면 조작: 상담사 선택 ───────────────────────────────────────────────────
// 검색 결과 항목과 그 상자에 잠깐 붙여 두는 표식(항목을 누를 때 찾는 용도)
const RESULT_ITEM = 'data-aio-item', RESULT_BOX = 'data-aio-results';

// 검색 결과: 검색 칸 바로 다음의 보이는 상자(또는 선택 목록)에서 "예명 [구분]" 줄을 모으고 항목마다 표식을 붙인다
// 반환: { found: 상자를 찾았는지, items: [{ index, text }] }
const collectResults = (search) => search.evaluate((input, { root, itemMark, boxMark }) => {
  const visible = (el) => { const s = getComputedStyle(el); return el.offsetWidth > 0 && el.offsetHeight > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const norm = (v) => (v || '').replace(/\s+/g, ' ').trim();
  const inlineTags = ['SPAN', 'B', 'I', 'EM', 'STRONG', 'SMALL'];
  const modal = input.closest(root) || document.body;
  let box = input.nextElementSibling;
  while (box && !visible(box)) box = box.nextElementSibling;
  if (!box) box = Array.from(modal.querySelectorAll('select')).filter((el) => visible(el) && el.options.length).pop() || null;
  if (!box) return { found: false, items: [] };
  box.setAttribute(boxMark, '1');
  // 글자만 든 가장 안쪽 항목(꾸밈 태그만 품은 것 포함)
  const nodes = box.tagName === 'SELECT'
    ? Array.from(box.options)
    : Array.from(box.querySelectorAll('*')).filter((el) => Array.from(el.children).every((child) => inlineTags.includes(child.tagName)));
  const items = [];
  nodes.forEach((node, index) => {
    const text = norm(node.innerText || node.textContent);
    if (!text.includes('[')) return;
    node.setAttribute(itemMark, String(index));
    items.push({ index, text });
  });
  return { found: true, items };
}, { root: '.modal-content, .modal-dialog, form', itemMark: RESULT_ITEM, boxMark: RESULT_BOX });

const clearResultMarks = (modal) => modal.evaluate((root, marks) => {
  for (const mark of marks) root.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
}, [RESULT_ITEM, RESULT_BOX]).catch(() => {});

// 검색 결과 항목을 누른다(선택 목록의 항목이면 값을 고르고, 아니면 마우스로 누른 것처럼 신호를 보낸다)
const pressResult = (modal, index) => modal.locator(`[${RESULT_ITEM}="${index}"]`).first().evaluate((el) => {
  if (el.tagName === 'OPTION' && el.parentElement?.tagName === 'SELECT') {
    const select = el.parentElement;
    el.selected = true;
    select.value = el.value;
    for (const name of ['input', 'change', 'blur']) select.dispatchEvent(new Event(name, { bubbles: true }));
  } else for (const name of ['mouseover', 'mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(name, { bubbles: true }));
});

// 상담사 한 명을 검색해 정확히 일치하는 항목을 선택 목록에 넣는다.
// 동명이인은 엑셀 C열 → 지난번에 기억한 선택 → 대표가 이번 업무에서 답한 말 순서로 가린다. 못 가리면 고르지 않고 돌려준다(대표에게 묻는다)
// 반환: { selected: 고른 항목 글자, chosenBy } 또는 { ambiguous: true, name, cell, candidates }
async function addCounselor(modal, counselor, twins = {}) {
  const fail = (message, details) => new BannerError(message, { step: '상담사 선택', details });
  const { name, hint } = counselor;
  const isNamed = (item) => nameOf(item.text) === squash(name);
  const search = modal.locator('input[placeholder*="닉네임"]').locator('visible=true').first();
  if (!await search.count()) throw fail('소속 상담사 검색 칸을 찾지 못했습니다.');
  const before = await readForm(modal);
  await search.scrollIntoViewIfNeeded().catch(() => {});
  await search.click();
  await search.press('Control+A');
  await search.press('Delete');
  await search.pressSequentially(name, { delay: 30 });
  // 한글은 키 누름 없이 글자만 들어가므로, 검색이 키 입력에 반응하는 화면에서도 목록이 뜨게 입력 신호를 한 번 더 보낸다
  await search.evaluate((el) => { for (const event of ['input', 'keydown', 'keyup', 'change']) el.dispatchEvent(new Event(event, { bubbles: true })); });

  const result = await poll(10, 400, () => collectResults(search), (found) => found.items.some(isNamed));
  const candidates = [...new Set(result.items.map((item) => item.text))];
  let matches = result.items.filter(isNamed);
  if (hint) matches = matches.filter((item) => squash(item.text).includes(squash(hint)));
  let distinct = [...new Set(matches.map((item) => item.text))];
  let chosenBy = '';
  if (distinct.length > 1 && !hint) {
    const picked = pickTwin(name, distinct, twins);
    if (!picked) {
      await search.press('Control+A').catch(() => {});
      await search.press('Delete').catch(() => {});
      return { ambiguous: true, name, cell: counselor.cell || '', candidates: distinct };
    }
    chosenBy = picked.by;
    distinct = [picked.text];
    matches = matches.filter((item) => item.text === picked.text);
  }
  if (!distinct.length) throw fail(`상담사 "${name}"${hint ? `(${hint})` : ''}와 정확히 일치하는 검색 결과가 없습니다. 검색 결과: ${candidates.slice(0, 10).join(' / ') || '없음'}`, { name, candidates: candidates.slice(0, 20) });
  if (distinct.length > 1) throw fail(`상담사 "${name}"(${hint})에 맞는 검색 결과가 여럿입니다: ${distinct.join(' / ')}. 엑셀 ${counselor.cell || ''} 옆 C열의 구분 글자를 한 사람만 가리키게 고쳐 주세요.`, { name, candidates: distinct });

  await pressResult(modal, matches[0].index);
  // 선택 목록에 예명이 보이거나, 화면의 선택 수가 하나 늘면 들어간 것으로 본다
  const counted = before.counselorCount >= 0;
  const after = await poll(15, 300, () => readForm(modal), (form) => selectedHas(form, name) || counted && form.counselorCount >= before.counselorCount + 1);
  await clearResultMarks(modal);
  const added = selectedHas(after, name) || counted && after.counselorCount === before.counselorCount + 1;
  if (!added) throw fail(`상담사 "${name}"를 눌렀지만 선택 목록에서 확인하지 못했습니다.`, { name, matched: distinct[0], selected: after.selected });
  return { selected: distinct[0], chosenBy };
}

// 상담사를 엑셀 순서대로 선택한다. 반환: [{ name, selected }]
// 동명이인을 가리지 못했으면 한 번에 모아 묻는다(저장 전). 대표가 답하면 같은 작업을 처음부터 다시 입력한다
async function selectCounselors(run, modal) {
  const matched = [], unclear = [];
  for (const counselor of run.payload.counselors) {
    run.signal?.throwIfAborted();
    const picked = await addCounselor(modal, counselor, run.twins);
    if (picked.ambiguous) { unclear.push(picked); continue; }
    matched.push({ name: counselor.name, selected: picked.selected });
    // 대표가 이번에 답해 준 동명이인은 다음부터 묻지 않게 기억한다
    if (picked.chosenBy === 'answer') await run.hooks.remember?.(counselor.name, picked.selected);
  }
  if (unclear.length) {
    await run.shot('twins');
    throw twinsError(unclear);
  }
  return matched;
}

// ── 화면 조작: 저장 ──────────────────────────────────────────────────────────
// 저장 버튼 찾기: 정해진 id → 배너명 칸이 든 팝업 전체(양식 바깥의 버튼 줄 포함)의 "Submit" → 화면에 보이는 "Submit"이 하나뿐일 때 그것
async function findSubmit(page, name) {
  const byId = page.locator('#btn_banner_submit, #modalSubmit[data-page="campaign"], #modalSubmit').locator('visible=true');
  if (await byId.count()) return byId.first();
  const isSubmit = 'xpath=.//*[self::button or self::a or self::input[@type="submit" or @type="button"]][normalize-space(.)="Submit" or normalize-space(@value)="Submit"]';
  const hasClass = (cls) => `contains(concat(" ",normalize-space(@class)," ")," ${cls} ")`;
  const popup = name.locator(`xpath=ancestor::*[${['modal', 'modal-content', 'modal-dialog'].map(hasClass).join(' or ')}][last()]`);
  if (await popup.count()) {
    const inside = popup.locator(isSubmit).locator('visible=true');
    if (await inside.count()) return inside.first();
  }
  const anywhere = page.locator('body').locator(isSubmit).locator('visible=true');
  return await anywhere.count() === 1 ? anywhere.first() : null;
}

async function missingSubmitError(page) {
  const seen = await page.locator('button, input[type="submit"], input[type="button"], a.btn').locator('visible=true')
    .evaluateAll((els) => els.map((el) => `${(el.innerText || el.value || '').replace(/\s+/g, ' ').trim()}${el.id ? `#${el.id}` : ''}`).filter((t) => t && t.length < 30 && !/삭제/.test(t)));
  return new BannerError(`저장(Submit) 버튼을 찾지 못했습니다. 저장하지 않았습니다. 화면의 버튼: ${[...new Set(seen)].slice(-15).join(' / ')}`, { step: '저장' });
}

function duplicateError(row, payload) {
  const missing = rowMatches(row, payload);
  const note = missing.length ? ` (다른 점: ${missing.join(', ')})` : ' (일정·연결 경로·노출 위치도 같음)';
  return new BannerError(`같은 이름의 배너가 이미 등록돼 있습니다: "${payload.title}"${note}. 새로 만들지 않았습니다.`, { step: '중복 확인', details: { duplicate: true, missing } });
}

// 저장을 누르고 그사이 뜬 화면 알림을 돌려준다
async function submit(run, button) {
  await run.submitting(async () => {
    try { await pressAndSettle(run.page, button); }
    catch (error) {
      throw new BannerError(`저장 버튼을 누르는 중 문제가 생겼습니다(${errorLine(error, 120)}). 실제로 저장됐는지 관리자 목록에서 확인해 주세요.`, { step: '저장', submitted: true });
    }
  });
  return run.takeDialogs();
}

// 저장 뒤 목록에 배너명이 같은 줄이 나타나는지 본다(몇 번 다시 열어 본다). 없으면 null
const listedRow = (page, url, title) => poll(4, afterFirst(2000), async () => {
  await openList(page, url).catch(() => {});
  return (await findBannerRows(page, title).catch(() => []))[0] || null;
});

// 등록 실행. hooks: shot(이름) 화면 캡처, beforeSubmit()/afterSubmit() 저장 버튼 전후(확인 창 허용·기록), dialogs() 그사이 뜬 알림 글자, remember(예명, 선택) 동명이인 기억
// twins: 동명이인을 가릴 자료({ remembered, answers, asked }). 반환: { dryRun, title, duplicate, form, matched, row, dialogs, steps, evidence }
export async function registerRealPhotoBanner(page, payload, { url = REAL_PHOTO_LIST_URL, hooks = {}, signal = null, twins = {} } = {}) {
  const run = createRun(page, payload, { hooks, signal, twins });
  const { step, steps } = run;
  const { title } = payload;

  step('배너관리 화면 열기');
  await openList(page, url);
  if (!/\/management\/banner/.test(page.url())) throw new BannerError('배너관리 화면을 열지 못했습니다. 관리자 로그인 상태를 확인해 주세요.', { step: '화면 열기' });
  // 같은 배너명이 이미 있으면 만들지 않는다(중복 등록 방지)
  const existing = await findBannerRows(page, title);
  if (existing.length && !payload.dryRun) throw duplicateError(existing[0], payload);
  step('배너추가 → 캠페인 탭');
  const { name, modal } = await openPopup(page);

  try {
    step(`배너명 입력: ${title}`);
    if (!await setField(name, title)) throw new BannerError('배너명을 입력하지 못했습니다.', { step: '배너명' });
    step(`배너종류 ${payload.bannerType}`);
    await chooseType(page, modal, payload.bannerType);
    step(`노출 위치 ${payload.locations.length}곳`);
    await pressLocations(modal, payload.locations);
    step(`이미지 ${payload.imagePaths.length}장 올리기`);
    await uploadImages(modal, payload.imagePaths, signal);
    step(`연결 경로 ${payload.link}`);
    await fillLink(modal, payload.link);
    step(`노출 일정 ${payload.startDate} ${payload.startTime} ~ ${payload.endDate} ${payload.endTime}`);
    await fillSchedule(modal, payload);
    // 달력이 떠 있으면 다른 칸을 가리므로 배너명 칸을 눌러 닫는다
    await name.click().catch(() => {});
    step(`상담사 ${payload.counselors.length}명 선택`);
    const matched = await selectCounselors(run, modal);

    step('제출 전 대조');
    const form = await readForm(modal);
    const diffs = formMismatches(form, payload);
    const before = await run.shot('before-submit');
    if (diffs.length) throw new BannerError(`제출 전 대조에서 입력값과 화면이 다릅니다: ${diffs.join(' · ')}. 저장하지 않았습니다.`, { step: '제출 전 대조', details: { diffs, form } });
    // 저장 버튼은 입력 양식 바깥(팝업 아래쪽 버튼 줄)에 있다. 시험 입력에서도 누르지는 않고 찾을 수 있는지만 확인한다
    const button = await findSubmit(page, name);
    if (!button) throw await missingSubmitError(page);
    if (payload.dryRun) {
      step('시험 입력 끝(저장하지 않고 팝업 닫기)');
      await closeModal(page, modal);
      return { dryRun: true, title, form, matched, steps, evidence: before, duplicate: existing.length > 0 };
    }

    step('저장(Submit)');
    const dialogs = await submit(run, button);
    step('배너 목록에서 반영 확인');
    const row = await listedRow(page, url, title);
    const after = await run.shot('after-submit');
    if (!row) throw new BannerError(`저장을 눌렀지만 배너 목록에서 "${title}"을(를) 찾지 못했습니다.${alertNote(dialogs)}`, { step: '반영 확인', submitted: true, details: { dialogs } });
    const missing = rowMatches(row, payload);
    if (missing.length) throw new BannerError(`배너가 등록됐지만 목록의 값이 입력과 다릅니다: ${missing.join(', ')}. 관리자 화면에서 확인해 주세요.`, { step: '반영 확인', submitted: true, details: { missing, row: row.cells, dialogs } });
    return { dryRun: false, title, form, matched, row: row.cells, dialogs, steps, evidence: after || before };
  } catch (error) {
    await run.shot('error');
    // 저장을 누르기 전에 멈췄으면 팝업을 닫아 입력하던 내용이 남지 않게 한다
    if (!(error instanceof BannerError && error.submitted)) await closeModal(page, modal).catch(() => {});
    throw error instanceof BannerError ? error : run.screenError(error);
  }
}
