// 홍카페 관리자 자동 등록(진짜사진 배너·추천테마·주제배너·리스트배너·메인배너)이 함께 쓰는 것.
// 절차 표식, 오류, 글자·날짜 도구, 엑셀·이미지 읽기, 확정 입력값 검사, 동명이인 가리기, 화면 조작 도구.
// 배너별 절차는 lib/hongcafe-banner.mjs(진짜사진)·hongcafe-theme.mjs(추천테마)·hongcafe-subject.mjs(주제배너)·hongcafe-list-banner.mjs(리스트배너)·hongcafe-main-banner.mjs(메인배너), 절차 목록은 lib/hongcafe-drivers.mjs에 있다.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// ── 절차 표식 ────────────────────────────────────────────────────────────────
export const REAL_PHOTO_DRIVER = 'hongcafe-real-photo-banner';
export const RECOMMENDED_THEME_DRIVER = 'hongcafe-recommended-theme';
export const SUBJECT_BANNER_DRIVER = 'hongcafe-subject-banner';
export const LIST_BANNER_DRIVER = 'hongcafe-list-banner';
export const MAIN_BANNER_DRIVER = 'hongcafe-main-banner';
export const SITE_DRIVERS = [REAL_PHOTO_DRIVER, RECOMMENDED_THEME_DRIVER, SUBJECT_BANNER_DRIVER, LIST_BANNER_DRIVER, MAIN_BANNER_DRIVER];

// 지침 첫 줄의 표식: 이 웹사이트 작업은 직원(AI)이 아니라 정해진 등록 절차가 실행한다
const MARK = /^\[자동 등록: ([a-z0-9-]+)\]/;
const PAYLOAD_MAX_BYTES = 1024 * 1024;
export const siteDriverOf = (instructions) => String(instructions || '').match(MARK)?.[1] || '';
export const siteDriverMark = (id) => `[자동 등록: ${id}]`;
// 검토 과정에서 지침 문장이 바뀌어도 자동 등록이 직원 실행으로 바뀌지 않게, 첨부의 첫 파일이 확정 입력값(JSON)이면 그것으로도 알아본다
export function siteDriverFor(instructions, firstFile = '') {
  const marked = siteDriverOf(instructions);
  if (marked) return marked;
  try {
    if (!/\.json$/i.test(firstFile) || statSync(firstFile).size > PAYLOAD_MAX_BYTES) return '';
    const data = JSON.parse(readFileSync(firstFile, 'utf8'));
    return SITE_DRIVERS.includes(data?.driver) && data.version === 1 ? data.driver : '';
  } catch { return ''; }
}

// 단계 완료 기준에 적는 표식. 절차 목록은 lib/hongcafe-drivers.mjs의 SITE_COLLECTORS·STAGE_CHECKS·STAGE_RECORDERS
//   [자동 조회: <id>]  이 사이트 조회 단계는 직원(AI)이 아니라 정해진 조회 절차가 실행한다(읽기 전용)
//   [자동 검사: <id>]  직원이 쓴 이 단계 산출물을 정해진 검사가 확인한다
//   [자동 기록: <id>]  이 단계는 직원이 아니라 정해진 기록 절차가 실행한다(회사 안에서 쓰는 관리 시트에 결과를 적는다)
const markOf = (kind) => { const mark = new RegExp(`\\[자동 ${kind}: ([a-z0-9-]+)\\]`); return (text) => String(text || '').match(mark)?.[1] || ''; };
export const siteCollectorOf = markOf('조회'), stageCheckOf = markOf('검사'), stageRecorderOf = markOf('기록');

// ── 오류 ─────────────────────────────────────────────────────────────────────
// step: 멈춘 단계 이름, submitted: 저장·제출을 누른 뒤라 반영 여부가 불확실함, details: 대표에게 물을 것(twins)·이어받을 것(pending) 등
export class BannerError extends Error {
  constructor(message, { step = '', submitted = false, details = null } = {}) {
    super(message);
    this.step = step;
    this.submitted = submitted;
    this.details = details;
  }
}
// "[단계] 사유" 꼴의 보고 문장
export const stepMessage = (error) => `${error.step ? `[${error.step}] ` : ''}${error.message}`;
// 오류의 첫 줄만 max자까지(화면 조작 라이브러리의 긴 호출 기록을 떼어 낸다)
export const errorLine = (error, max) => String(error.message || error).split('\n')[0].slice(0, max);

// ── 글자·날짜 ────────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
// 'YYYY-MM-DD' 모양인지
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
// 'YYYY-MM-DD'에 날 수를 더한다(빼려면 음수)
export const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
// 빈칸을 모두 뺀 글자(비교용)와 빈칸을 한 칸으로 줄인 글자(표시·입력용)
export const squash = (s) => String(s || '').normalize('NFC').replace(/\s+/g, '');
export const clean = (s) => String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim();
export const unique = (values) => [...new Set(values)];
// 항목을 keyOf(항목)별로 모은다. 반환: Map(key → [항목])
export function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (groups.has(key)) groups.get(key).push(item); else groups.set(key, [item]);
  }
  return groups;
}
// keyOf(항목)이 앞에 이미 나온 항목들. 반환: [[되풀이된 항목, 처음 나온 항목]]
export function repeated(items, keyOf) {
  const first = new Map(), pairs = [];
  for (const item of items) {
    const key = keyOf(item);
    if (first.has(key)) pairs.push([item, first.get(key)]); else first.set(key, item);
  }
  return pairs;
}
export const quoted = (titles) => titles.map((title) => `"${title}"`).join(', ');
export const numbered = (items) => items.map((item, i) => `${i + 1}) ${item}`).join('  ');
// 한국 시간 기준 오늘(연도 판단용)
export const todayKst = (now = Date.now()) => new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);

// "11.30 ~ 12.6", "11/30~12/6", "2026.12.28 ~ 1.3" → { startDate, endDate, yearAssumed, days }
// 연도가 없으면 오늘과 가장 가까운 해의 시작일로 보고, 종료일이 시작일보다 앞서면 다음 해로 넘긴다(연말 이월).
export function parseBannerPeriod(text, { today = todayKst() } = {}) {
  const fail = (message) => new BannerError(message, { step: '기간' });
  const badFormat = () => fail(`기간 형식이 올바르지 않습니다: "${clean(text)}" (예: 11.30 ~ 12.6)`);
  const raw = String(text ?? '').normalize('NFKC').replace(/\s+/g, '').replace(/[〜∼]/g, '~');
  const parts = raw.split('~');
  if (!raw || parts.length !== 2 || !parts[0] || !parts[1]) throw badFormat();
  const parse = (value) => {
    const nums = value.replace(/[월년]/g, '.').replace(/일/g, '').split(/[./-]/).filter(Boolean);
    if (nums.length < 2 || nums.length > 3 || nums.some((n) => !/^\d{1,4}$/.test(n))) throw badFormat();
    const [m, d] = nums.slice(-2).map(Number);
    const y = nums.length === 3 ? (nums[0].length <= 2 ? 2000 + Number(nums[0]) : Number(nums[0])) : null;
    return { y, m, d };
  };
  const utc = ({ y, m, d }) => Date.UTC(y, m - 1, d);
  const s = parse(parts[0]), e = parse(parts[1]);
  const yearAssumed = s.y === null;
  if (yearAssumed) {
    const thisYear = Number(today.split('-')[0]), todayMs = Date.parse(`${today}T00:00:00Z`);
    const distance = (y) => Math.abs(utc({ ...s, y }) - todayMs);
    s.y = [thisYear - 1, thisYear, thisYear + 1].filter((y) => validDate(y, s.m, s.d)).sort((a, b) => distance(a) - distance(b))[0] ?? thisYear;
  }
  if (!validDate(s.y, s.m, s.d)) throw fail(`시작일이 달력에 없는 날짜입니다: "${clean(text)}"`);
  if (e.y === null) e.y = s.y + (utc({ ...e, y: s.y }) < utc(s) ? 1 : 0);
  if (!validDate(e.y, e.m, e.d)) throw fail(`종료일이 달력에 없는 날짜입니다: "${clean(text)}"`);
  const days = Math.round((utc(e) - utc(s)) / 86400000) + 1;
  if (days < 1) throw fail(`종료일이 시작일보다 앞섭니다: "${clean(text)}"`);
  return { startDate: ymd(s.y, s.m, s.d), endDate: ymd(e.y, e.m, e.d), yearAssumed, days };
}
export const endedWarning = (endDate, today) => `종료일(${endDate})이 오늘(${today})보다 앞섭니다. 지난 기간이 맞는지 확인해 주세요.`;

// ── 엑셀·이미지 읽기 ─────────────────────────────────────────────────────────
const cellText = (value) => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') return clean(value.text ?? value.result ?? (Array.isArray(value.richText) ? value.richText.map((r) => r.text).join('') : ''));
  return clean(value);
};
// 엑셀 파일의 시트들(exceljs는 쓸 때만 불러온다)
export async function openWorksheets(excel) {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(excel);
  return book.worksheets;
}
// 시트의 왼쪽 위 범위(maxRows행 × columns열)를 글자 표로 읽는다
export function sheetRows(sheet, { maxRows, columns }) {
  const rows = [];
  for (let r = 1; r <= Math.min(sheet?.rowCount || 0, maxRows); r++) {
    const row = sheet.getRow(r);
    rows.push(Array.from({ length: columns }, (_, c) => cellText(row.getCell(c + 1).value)));
  }
  return rows;
}
export const excelReadError = (error) => `엑셀 파일을 읽지 못했습니다(${String(error.message || error).slice(0, 120)}). 파일이 열려 있으면 닫고 다시 해 주세요.`;
// 엑셀 첫 시트의 A열부터 columns열까지를 읽는다. 읽지 못하면 사유를 errors에 적고 null을 돌려준다. where: 오류에 적을 파일 위치
export async function readFirstSheet(excel, { where, columns, loadExcel = null }, errors) {
  if (!existsSync(excel)) { errors.push(`엑셀 파일이 없습니다: ${where}`); return null; }
  try { return loadExcel ? await loadExcel(excel) : sheetRows((await openWorksheets(excel))[0], { maxRows: 500, columns }); }
  catch (error) { errors.push(excelReadError(error)); return null; }
}
export const isDirectory = (dir) => existsSync(dir) && statSync(dir).isDirectory();
export const IMAGE_EXT = /\.(?:jpe?g|png|webp)$/i;
// 올릴 이미지의 이름·크기·지문(확인 뒤에 파일이 바뀌었는지 볼 때 쓴다)
export function imageInfo(dir, name) {
  const data = readFileSync(join(dir, name));
  return { name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

// ── 확인표·확정 입력값 ───────────────────────────────────────────────────────
// 확인표 끝에 붙는 확인할 점·등록할 수 없는 문제 줄
export const noticeLines = (warnings, errors) => [
  ...(warnings.length ? ['확인할 점:', ...warnings.map((w) => `- ${w}`)] : []),
  ...(errors.length ? ['등록할 수 없는 문제:', ...errors.map((e) => `- ${e}`)] : []),
];

// 배너의 등록 대상 여부(주제배너·리스트배너의 확인표와 확정 입력값에 쓰는 글)와 끝내지 못한 결과
export const READY = '등록 대상', SKIP = '건너뜀', HOLD = '확인 필요', TRIED = '시험 입력 완료', FAILED = '실패';
export const isReady = (banner) => banner.status === READY;
export const countStatus = (banners, status) => banners.filter((banner) => banner.status === status).length;

// 산출물 옆에 두는 파일(확인표·후보·타이틀 자료 등)
export const sideFile = (output, suffix) => `${output.replace(/\.json$/i, '')}${suffix}`;
// 멈출 때 질문에 싣는 문제 수(전체는 확인표 파일에 있다)
const SHOWN_PROBLEMS = 20;

// 등록 전 확인의 산출물: 확정 입력값(JSON)과 확인표(같은 이름의 -확인표.md)를 업무 폴더에 쓴다.
// payload: errors·warnings를 담은 확정 입력값, preview: 확인표 함수, heading: 확인표 첫 줄(선택), ready: "등록 가능" 뒤에 붙일 말(선택). 반환: 확인표
export function writeInputCheck(output, payload, { preview, heading = '', ready = '' }) {
  const { errors, warnings } = payload;
  const result = errors.length ? '등록할 수 없습니다. 위 문제를 고친 뒤 다시 실행해 주세요.' : `등록 가능${ready}${warnings.length ? ` (확인할 점 ${warnings.length}건)` : ''}`;
  const summary = `${heading ? `${heading}\n` : ''}${preview({ payload, errors, warnings })}\n결과: ${result}`;
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(payload, null, 1)}\n`);
  writeFileSync(sideFile(output, '-확인표.md'), `${summary}\n`);
  return summary;
}
// 등록 전 확인에서 등록할 수 없는 문제를 모두 모아 알리는 오류. fix: 무엇을 고치면 되는지
export function inputCheckError(name, errors, fix = '엑셀·이미지를') {
  const more = errors.length > SHOWN_PROBLEMS ? ` 외 ${errors.length - SHOWN_PROBLEMS}건` : '';
  return new BannerError(`${name}: 등록할 수 없는 문제가 ${errors.length}건 있습니다: ${errors.slice(0, SHOWN_PROBLEMS).join(' / ')}${more}. ${fix} 고쳐 저장한 뒤 다시 지시해 주세요(관리자 화면에는 아무것도 입력하지 않았습니다).`, { step: '등록 전 확인', details: { errors } });
}
// 엑셀·이미지만 읽는 등록 전 확인 단계(자동 조회, AI 없음)를 만든다. 확정 입력값과 확인표를 쓰고, 등록할 수 없는 문제가 있으면 모두 모아 알리고 멈춘다.
// read(root, { today, loadExcel }) → { payload, errors, warnings }, ready(payload): "등록 가능" 뒤에 붙일 말(선택). loadExcel은 시험용
export const fileInputRunner = ({ name, heading, read, preview, ready = () => '' }) => (dryRun) => async ({ root, output, today = todayKst(), loadExcel = null }) => {
  const { payload, errors, warnings } = await read(root, { today, loadExcel });
  const full = { ...payload, dryRun, errors, warnings, createdAt: new Date().toISOString() };
  const summary = writeInputCheck(output, full, { preview, heading, ready: ready(full) });
  if (errors.length) throw inputCheckError(name, errors);
  return { summary };
};

// 확정 입력값(확인 단계가 쓴 JSON)이 지금 입력 자료와 같은지 검사하고, 지금 다시 읽은 확정 입력값을 돌려준다.
// 확인 뒤 엑셀·이미지가 바뀌었으면 등록하지 않는다.
// name: 배너 이름, stage: 확인 단계 이름("사전 확인"·"등록 전 확인"), read: 입력 자료를 다시 읽는 함수, fingerprint: 비교할 값만 뽑는 함수, source: 바뀌면 안 되는 입력 자료 이름
export async function confirmPayload(payload, { driver, name, stage, read, fingerprint, source = '엑셀이나 이미지' }) {
  const fail = (message) => new BannerError(message, { step: '입력 확인' });
  if (!payload || payload.driver !== driver || payload.version !== 1) throw fail(`${name} 확정 입력값 파일이 아닙니다. ${stage}을 다시 실행해 주세요.`);
  if (Array.isArray(payload.errors) && payload.errors.length) throw fail(`${stage}에서 등록할 수 없는 문제가 나왔습니다: ${payload.errors[0]}`);
  const now = await read();
  if (now.errors.length) throw fail(`입력 자료에 문제가 있습니다: ${now.errors[0]}`);
  const key = (p) => JSON.stringify(fingerprint(p));
  if (key(now.payload) !== key(payload)) throw fail(`${stage} 뒤에 ${source}가 바뀌었습니다. ${stage}부터 다시 실행해 주세요.`);
  return now.payload;
}

// ── 동명이인 ─────────────────────────────────────────────────────────────────
// 대표가 한 번 골라 준 사람을 입력 폴더(dir)의 동명이인.json에 적어 두고 다음부터 묻지 않는다(파일을 고치거나 지우면 다시 묻는다)
const twinFile = (root, dir) => join(root, ...dir, '동명이인.json');
export function loadTwins(root, dir) {
  try {
    const data = JSON.parse(readFileSync(twinFile(root, dir), 'utf8'));
    return Object.fromEntries(Object.entries(data && typeof data === 'object' ? data : {}).filter(([, v]) => typeof v === 'string' && v.length < 200));
  } catch { return {}; }
}
export function rememberTwin(root, name, selected, dir) {
  const next = { ...loadTwins(root, dir), [clean(name)]: clean(selected) };
  writeFileSync(twinFile(root, dir), `${JSON.stringify(next, null, 1)}\n`);
}

// 동명이인 후보 가운데 한 사람 고르기. twins: { remembered: { 예명: '예명 [구분, 이름]' }, answers: [대표가 답한 말], asked: { 예명: [질문에 보여 준 후보] } }
// 대괄호 안의 글자(단계·이름)가 한 후보에만 맞을 때만 고른다. "2번"처럼 번호로 답한 것은 질문에 보여 준 후보 순서(asked)로 푼다
// 반환: { text: 고른 후보, by: 'remembered' | 'answer' } 또는 null
export function pickTwin(name, candidates, { remembered = {}, answers = [], asked = {} } = {}) {
  const tokens = (text) => (text.match(/\[([^\]]*)\]/)?.[1] || '').split(',').map(squash).filter((t) => t && t !== squash(name));
  const only = (test) => { const hits = candidates.filter(test); return hits.length === 1 ? hits[0] : ''; };
  // 그 글자(token)를 가진 후보가 하나뿐인지
  const distinct = (token) => candidates.filter((c) => tokens(c).includes(token)).length === 1;

  const kept = remembered[name];
  if (kept) {
    const same = only((c) => squash(c) === squash(kept)) || only((c) => tokens(c).some((t) => tokens(kept).includes(t) && distinct(t)));
    if (same) return { text: same, by: 'remembered' };
  }
  for (const answer of [...answers].reverse()) {
    const said = squash(answer);
    if (!said) continue;
    const byText = only((c) => tokens(c).some((t) => said.includes(t) && distinct(t)));
    if (byText) return { text: byText, by: 'answer' };
    // 번호 답: 질문 때 보여 준 순서와 지금 후보가 같을 때만. 여러 명을 물었으면 "사랑 2번"처럼 예명이 함께 있어야 한다
    const shown = asked[name];
    if (!Array.isArray(shown) || shown.length !== candidates.length || !shown.every((c, i) => squash(c) === squash(candidates[i]))) continue;
    const escapedName = squash(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = Object.keys(asked).length === 1 ? /(\d{1,2})번/ : new RegExp(`${escapedName}[은는이가:=,]*(\\d{1,2})번`);
    const byNumber = candidates[Number(said.match(pattern)?.[1]) - 1];
    if (byNumber) return { text: byNumber, by: 'answer' };
  }
  return null;
}

// 동명이인을 가리지 못했을 때 대표에게 한 번에 묻는 오류. unclear: [{ name, candidates }], where(항목): 예명 뒤에 붙일 위치 글자
export function twinsError(unclear, where = () => '') {
  const lines = unclear.map((u) => `- ${u.name}${where(u)}: ${numbered(u.candidates)}`);
  const example = `"${unclear[0].name}은 ${(unclear[0].candidates[0].match(/\[([^\],]*)/)?.[1] || '1번').trim()}"`;
  return new BannerError(
    `예명이 같은 상담사가 있어 저장하기 전에 멈췄습니다. 누구를 넣을지 알려 주세요.\n${lines.join('\n')}\n${example}처럼 대괄호 안의 글자나 번호로 답하면 이어서 진행하고, 다음부터는 기억합니다.`,
    { step: '상담사 선택', details: { twins: Object.fromEntries(unclear.map((u) => [u.name, u.candidates])) } },
  );
}

// ── 화면 조작 ────────────────────────────────────────────────────────────────
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// delay(ms 또는 회차별 함수)만큼 쉬고 read(회차)를 부르기를 ok가 될 때까지 최대 times번 되풀이한다. 마지막에 읽은 값을 돌려준다
export async function poll(times, delay, read, ok = Boolean) {
  let value;
  for (let i = 0; i < times; i++) {
    await sleep(typeof delay === 'function' ? delay(i) : delay);
    value = await read(i);
    if (ok(value)) break;
  }
  return value;
}
// poll의 delay: 처음에는 바로 보고, 그다음부터 ms씩 쉰다
export const afterFirst = (ms) => (i) => (i ? ms : 0);

// 입력 칸이 든 등록 창(가장 가까운 modal-content·modal-dialog·form)
export const MODAL_XPATH = 'xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," modal-content ") or contains(concat(" ",normalize-space(@class)," ")," modal-dialog ") or self::form][1]';
const CLOSE_BUTTON = 'button.close, [data-dismiss="modal"], [data-bs-dismiss="modal"]';
export const closeButton = (modal) => modal.locator(CLOSE_BUTTON).locator('visible=true').first();

// 저장하지 않고 등록 창을 닫는다(닫기 버튼 → 남아 있으면 화면 새로 고침). 삭제·저장 버튼은 누르지 않는다. stillOpen: 창이 남아 있는지 볼 칸
export async function closeModal(page, modal, stillOpen = '#bn_name') {
  const close = closeButton(modal);
  if (await close.count()) await close.click({ timeout: 3000 }).catch(() => {});
  await sleep(400);
  if (await page.locator(stillOpen).locator('visible=true').count()) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
}

// 입력 칸에 글자를 한 자씩 쳐 넣고 다시 읽어 확인한다(달력이 붙은 칸은 쳐야 날짜를 받아들인다). 안 먹히면 값 직접 넣기로 한 번 더 한다
export async function setField(locator, value) {
  const read = async () => clean(await locator.inputValue().catch(() => ''));
  try {
    await locator.click({ timeout: 5000 });
    await locator.press('Control+A');
    await locator.pressSequentially(value, { delay: 15 });
  } catch { /* 읽기 전용 칸 */ }
  await locator.evaluate((el) => el.blur()).catch(() => {});
  if (await read() === value) return true;
  await locator.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, v); else el.value = v;
    for (const name of ['input', 'change', 'keyup', 'blur']) el.dispatchEvent(new Event(name, { bubbles: true }));
  }, value).catch(() => {});
  return await read() === value;
}

// 입력 칸에 값을 한 번에 넣고 다시 읽어 확인한다. 달력·시각 칸처럼 글자 입력이 안 먹히면 값 직접 넣기로 한 번 더 한다
export async function setValue(locator, value) {
  const read = async () => clean(await locator.inputValue().catch(() => ''));
  // 읽기 전용(달력으로만 고르는) 칸은 글자 입력을 기다리지 않고 바로 값을 넣는다
  if (await locator.isEditable().catch(() => false)) {
    try { await locator.fill(value, { timeout: 5000 }); } catch { /* 특수 칸 */ }
  }
  if (await read() !== value) {
    await locator.evaluate((el, v) => {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value).catch(() => {});
  }
  await locator.evaluate((el) => { el.dispatchEvent(new Event('change', { bubbles: true })); el.blur(); }).catch(() => {});
  return await read() === value;
}

// 화면에 보이는 입력 칸·버튼을 짧게 적는다(칸을 못 찾았을 때 원인을 알리는 용도)
export const screenNote = (scope) => scope.locator('input, textarea, select, button, a.btn').evaluateAll((els) => {
  const describe = (el) => {
    const type = el.type && el.tagName === 'INPUT' ? `:${el.type}` : '';
    const text = (el.innerText || el.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${type}${text ? `"${text}"` : ''}`;
  };
  return [...new Set(els.filter((el) => el.offsetWidth > 0 && el.offsetHeight > 0).map(describe))].slice(0, 40).join(' / ');
}).catch(() => '확인 불가');

// 파일 올리는 칸에 지금 들어 있는 파일 수
export const uploadedCount = (fileInput) => fileInput.evaluate((el) => el.files.length).catch(() => 0);

// 저장·제출 사이에 뜬 화면 알림을 보고 문장 뒤에 붙일 글(없으면 빈 글). alertNote는 알림이 없었다는 것까지 적는다(반영을 확인하지 못했을 때)
export const alertText = (alerts) => (alerts?.length ? ` 화면 알림: ${unique(alerts.map((d) => d.message)).join(' / ')}` : '');
export const alertNote = (alerts) => alertText(alerts) || ' 화면 알림은 없었습니다.';

// 저장·제출 버튼을 누르고 화면이 처리할 시간을 준다
const SETTLE_MS = 2500;
export async function pressAndSettle(page, button) {
  await button.click();
  await sleep(SETTLE_MS);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
}

export const loginLostError = (step) => new BannerError('관리자 화면의 로그인이 풀렸습니다. 계정 연결에서 다시 로그인해 주세요.', { step });

// 목록 화면을 열고 첫 줄이 보일 때까지 기다린다
export async function openTable(page, url) {
  await page.goto(String(url), { waitUntil: 'domcontentloaded' });
  await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
}
// 목록에서 어느 칸(cellSelector)의 글자가 title과 같은 줄을 찾는다(빈칸을 빼고 비교). 반환: [{ text: 줄 전체 글자, cells }]
export async function findRows(page, title, cellSelector = 'td') {
  const want = squash(title);
  const rows = await page.locator('table tbody tr').evaluateAll((trs, selector) => trs.map((tr) => ({
    text: tr.innerText || '',
    cells: [...tr.querySelectorAll(selector)].map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim()),
  })), cellSelector);
  return rows.filter((row) => row.cells.some((cell) => squash(cell) === want));
}
// 목록 줄에 노출 시작일·종료일이 함께 있는지
export const rowHasPeriod = (row, payload) => { const text = squash(row.text); return text.includes(payload.startDate) && text.includes(payload.endDate); };

// 한 번의 등록 실행이 함께 쓰는 것: 화면·입력값·hooks와 진행 기록(steps), 화면 알림(dialogs), 증빙 캡처(evidence), 이번에 등록한 제목(registered)
// hooks: shot(이름) 화면 캡처, beforeSubmit()/afterSubmit() 저장 버튼 전후(확인 창 허용·기록), dialogs() 그사이 뜬 알림,
//        remember(예명, 선택) 동명이인 기억, progress([이번에 등록·확인한 제목])
export function createRun(page, payload, { hooks = {}, signal = null, twins = {} } = {}) {
  const run = { page, payload, hooks, signal, twins, steps: [], dialogs: [], registered: [], evidence: null };
  run.step = (text) => { run.steps.push(text); signal?.throwIfAborted(); };
  run.lastStep = () => run.steps.at(-1) || '';
  run.shot = async (name) => { try { return await hooks.shot?.(name) || null; } catch { return null; } };
  // 증빙으로 남길 캡처(찍지 못하면 앞의 것을 그대로 둔다)
  run.keepShot = async (name) => { run.evidence = await run.shot(name) || run.evidence; };
  run.takeDialogs = () => { const fresh = hooks.dialogs?.() || []; run.dialogs.push(...fresh); return fresh; };
  // 저장·제출 버튼을 누르는 동안만 화면의 확인 창을 허용한다
  run.submitting = async (press) => {
    await hooks.beforeSubmit?.();
    try { return await press(); } finally { await hooks.afterSubmit?.(); }
  };
  run.markRegistered = async (title) => { run.registered.push(title); await hooks.progress?.([...run.registered]); };
  run.screenError = (error, note = '') => new BannerError(`화면 조작 중 문제가 생겼습니다(${run.lastStep() || '시작'}): ${errorLine(error, 200)}${note}`, { step: run.lastStep() });
  return run;
}

// 목록 화면에서 시작하는 등록 실행: createRun에 목록 주소(listUrl)·열기(openList)·지금 목록 화면인지(onList)를 더한다.
// 주소는 대소문자와 끝의 /를 가리지 않고 비교한다. under: 목록 주소 아래의 화면도 목록으로 본다
export function createListRun(page, payload, { url, under = false, ...options }) {
  const run = createRun(page, payload, options);
  const pathKey = (address) => new URL(address).pathname.toLowerCase().replace(/\/$/, '');
  run.listUrl = new URL(url);
  run.openList = () => openTable(page, run.listUrl);
  run.onList = () => {
    try { const now = pathKey(page.url()), list = pathKey(run.listUrl); return under ? now.startsWith(list) : now === list; }
    catch { return false; }
  };
  return run;
}

// 여러 배너를 차례로 등록하다 끝내지 못한 배너의 결과. 저장·제출을 누른 뒤에 멈췄으면(submitted) 확인 필요, 그 전이면 실패.
// base: 배너를 가리키는 값({ kind, title } 등). twins: 대표에게 물을 동명이인, pending: 반영이 불확실한 제목
export function stoppedResult(run, base, error) {
  const known = error instanceof BannerError, submitted = Boolean(known && error.submitted);
  return {
    ...base, status: submitted ? HOLD : FAILED, submitted,
    reason: known ? stepMessage(error) : run.screenError(error).message,
    twins: known ? error.details?.twins : null,
    pending: known ? error.details?.pending : '',
  };
}
