// 추천배너(추천테마) 등록 전 확인(자동 조회, AI 없음).
//   1) 보관함/광고등록/추천테마 의 확정 엑셀·이미지를 읽는다(lib/hongcafe-theme.mjs의 readThemeInputs).
//   2) 관리자 화면 상담사 목록(/finance/items)을 연결 계정 브라우저로 읽어(조회만), 명단의 상담사가 블라인드되지 않고 전화상담으로 활동 중인지 검토한다.
//   3) 확정 입력값(JSON)과 확인표를 업무 폴더에 쓴다. 등록할 수 없는 문제가 있으면 모두 모아 알리고 멈춘다.
// 2026-12-03: 블라인드된 상담사가 명단에 있어 등록 화면의 상담사 검색에서야 한 명씩 걸렸다. 등록을 시작하기 전에 한 번에 걸러 낸다.
import { addDays, clean, groupBy, inputCheckError, repeated, squash, todayKst, unique, writeInputCheck } from './hongcafe-common.mjs';
import { LIST_ADMIN_URL, readAdminRows } from './hongcafe-list.mjs';
import { readThemeInputs, themePreview } from './hongcafe-theme.mjs';

export const THEME_INPUT = 'hongcafe-theme-input', THEME_INPUT_DRY = 'hongcafe-theme-input-dryrun';
// "활동 중"을 볼 기간: 확인하는 날까지 최근 이만큼의 전화상담 실적(리스트배너 선정과 같은 기준)
export const THEME_ACTIVITY_DAYS = 30;
const PHONE = '전화상담';

// 명단의 상담사를 관리자 상담사 목록의 줄(rows: readAdminRows 결과)과 대조한다. 추천테마에는 전화상담 상품만 넣는다.
//   목록에 없음(블라인드) · 전화상담을 제공하지 않음 → errors(등록 화면에서도 찾지 못한다)
//   전화상담 실적이 조회 기간에 한 건도 없음 → warnings(등록은 되지만 활동 중인지 확인)
// 예명이 같은 상담사가 여럿이면 엑셀의 퍼플/그린·단계가 맞는 줄만 본다(맞는 줄이 없으면 모두 본다).
// 반환: { errors, warnings, checked: 대조한 상담사 수 }
export function reviewThemeRoster(themes, rows, { days = THEME_ACTIVITY_DAYS } = {}) {
  // 쪽을 넘기는 사이 순서가 바뀌면 같은 상담사가 두 번 읽힐 수 있다
  const twice = new Set(repeated(rows.filter((row) => row.ce), (row) => row.ce).map(([again]) => again));
  const byNick = groupBy(rows.filter((row) => !twice.has(row)), (row) => clean(row.nick));
  const errors = [], warnings = [];
  let checked = 0;
  for (const theme of themes) {
    for (const counselor of theme.counselors || []) {
      checked += 1;
      const who = `[테마 ${theme.no || '?'} ${theme.title || '제목 없음'}] ${counselor.name}(명단 ${counselor.row}행)`;
      const named = byNick.get(clean(counselor.name)) || [];
      if (!named.length) { errors.push(`${who}: 관리자 상담사 목록(그린·퍼플)에 없습니다. 블라인드됐는지 확인해 주세요.`); continue; }
      const level = squash(`${counselor.color}${counselor.level}`);
      const hinted = level ? named.filter((row) => squash(row.level) === level) : [];
      const matches = hinted.length ? hinted : named;
      const phone = matches.filter((row) => (row.services || []).map(clean).includes(PHONE));
      if (!phone.length) {
        const offered = unique(matches.flatMap((row) => row.services || []).map(clean).filter(Boolean));
        errors.push(`${who}: 전화상담을 제공하지 않습니다(제공 서비스: ${offered.join(', ') || '없음'}).`);
        continue;
      }
      if (!phone.some((row) => (row.calls || 0) + (row.calls060 || 0) > 0)) warnings.push(`${who}: 최근 ${days}일 전화상담 실적이 없습니다. 활동 중인지 확인해 주세요.`);
    }
  }
  return { errors, warnings, checked };
}

// 등록 전 확인 단계. page: 연결 계정 브라우저의 화면, output: 확정 입력값을 쓸 파일(업무 폴더). 같은 폴더에 확인표(.md)도 쓴다.
// readRows·loadSheets는 시험용. 반환: { summary: 확인표 }. 등록할 수 없는 문제가 있으면 확인표를 쓴 뒤 BannerError로 멈춘다
const inputRunner = (dryRun) => async ({ page, root, target = LIST_ADMIN_URL, output, signal = null, today = todayKst(), onProgress = () => {}, readRows = readAdminRows, loadSheets = null }) => {
  const { payload, errors: fileErrors, warnings: fileWarnings } = await readThemeInputs(root, { today, loadSheets });
  const errors = [...fileErrors], warnings = [...fileWarnings];
  let rosterCheck = null;
  // 엑셀·이미지에 문제가 있으면 2분쯤 걸리는 관리자 목록은 읽지 않는다
  if (!errors.length) {
    onProgress('관리자 상담사 목록 읽는 중');
    const period = { start: addDays(today, 1 - THEME_ACTIVITY_DAYS), end: today };
    const rows = await readRows(page, { target, period, signal, onProgress });
    const review = reviewThemeRoster(payload.themes, rows);
    errors.push(...review.errors); warnings.push(...review.warnings);
    rosterCheck = { checked: review.checked, listed: rows.length, period, blocked: review.errors.length, inactive: review.warnings.length };
  }
  const full = { ...payload, ...(rosterCheck ? { rosterCheck } : {}), dryRun, errors, warnings, createdAt: new Date().toISOString() };
  const summary = writeInputCheck(output, full, { preview: themePreview, heading: '[추천배너 등록 전 확인]' });
  if (errors.length) throw inputCheckError('추천배너', errors, '엑셀의 명단을');
  return { summary };
};
export const runThemeInput = inputRunner(false), runThemeInputDry = inputRunner(true);
