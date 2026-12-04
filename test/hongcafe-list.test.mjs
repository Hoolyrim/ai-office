// 리스트배너 선정 절차: 대상 주차·설정, 관리자 목록 읽기(견본 화면), 선정 결과·확인표·타이틀 자료, 타이틀 검사와 등록용 명단
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteCollectorOf, stageCheckOf } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS, STAGE_CHECKS } from '../lib/hongcafe-drivers.mjs';
import { HISTORY_HEADER, LIST_RECORD, buildViews, LIST_SELECT_COLLECTOR, LIST_TITLES_CHECK, NOTES_HEADER, TITLES_HEADER, checkListTitles, listWeek, loadListConfig, readAdminRows, runListRecord, runListSelect, sheetDate, titleExamples } from '../lib/hongcafe-list.mjs';
import { stageRecorderOf } from '../lib/hongcafe-common.mjs';
import { STAGE_RECORDERS } from '../lib/hongcafe-drivers.mjs';

const today = '2026-11-30';       // 월요일
const NURTURE = [['1. 육성 상담사 선정'], [], [], ['상담사명', '회차', '상태', '선정일', '관리 종료 예정일', '선정 시 단계'], ['새싹', '1차', '진행 중', '2026-11-02', '2027-01-31', ''], ['끝난', '1차', '중도 종료', '2026-10-01', '2026-12-31', '']];
const CONFIG = { nurture: [{ part: '1파트', id: 'sheet-1', gid: '11' }], examples: { id: 'sheet-0', gid: '22' }, record: { id: 'sheet-0', tabs: { history: '31', titles: '32', notes: '33' }, views: { 그린: '41', 퍼플: '42' } } };
function workspace(t, { config = CONFIG } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-list-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '보관함', '광고등록', '리스트배너');
  mkdirSync(dir, { recursive: true });
  if (config) writeFileSync(join(dir, '설정.json'), typeof config === 'string' ? config : JSON.stringify(config));
  mkdirSync(join(root, '보관함', '상담사데이터', '원본'), { recursive: true });
  writeFileSync(join(root, '보관함', '상담사데이터', '원본', 'a.json'), JSON.stringify({ ceCode: 'CE-1', nick: '가람', notice: '상담사 공지\n차분히 들어 드립니다', serviceIntro: '서비스 소개\n연애와 속마음을 봅니다',
    stats: { keywords: ['공감', '차분'], fields: [{ name: '속마음', cnt: 9 }, { name: '재회', cnt: 5 }], styles: [{ name: '따뜻해요', cnt: 7 }] } }));
  return { root, dir };
}

test('표식과 대상 주차: 지시에 기간이 없으면 다음 주 월~일, 있으면 그 주차', () => {
  assert.equal(siteCollectorOf('대표 지시: "x". [자동 조회: hongcafe-list-select] 정해진 절차가 읽는다'), LIST_SELECT_COLLECTOR);
  assert.equal(stageCheckOf('[자동 검사: hongcafe-list-titles] 타이틀을 쓴다'), LIST_TITLES_CHECK);
  assert.equal(siteCollectorOf('직원이 조회한다'), ''); assert.ok(SITE_COLLECTORS[LIST_SELECT_COLLECTOR].run && STAGE_CHECKS[LIST_TITLES_CHECK].check);
  assert.deepEqual([listWeek('리스트배너 선정해줘', '2026-11-30').start, listWeek('', '2026-11-30').end], ['2026-12-07', '2026-12-13']);
  // 일요일에 시키면 바로 다음 날 월요일부터, 수요일에 시키면 그다음 월요일부터
  assert.equal(listWeek('', '2026-12-06').start, '2026-12-07'); assert.equal(listWeek('', '2026-12-02').start, '2026-12-07');
  assert.deepEqual(listWeek('12.14~12.20 리스트배너 선정해줘', today), { start: '2026-12-14', end: '2026-12-20', source: '지시의 기간 "12.14~12.20"' });
  assert.equal(listWeek('12.28 ~ 1.3 주차로 선정', today).end, '2027-01-03');
});

test('설정: 육성 관리문서 위치가 없으면 선정하지 않는다', (t) => {
  assert.deepEqual(loadListConfig(workspace(t).root), { quota: undefined, quotas: {}, requireActivity: true, nurture: [{ part: '1파트', id: 'sheet-1', gid: '11' }], examples: { id: 'sheet-0', gid: '22', column: '광고 문구' },
    record: { id: 'sheet-0', tabs: { history: '31', titles: '32', notes: '33' }, views: { 그린: '41', 퍼플: '42' } }, lists: null });
  // 기록할 탭이 다 적혀 있지 않으면 기록 없이 선정만 한다
  assert.equal(loadListConfig(workspace(t, { config: { ...CONFIG, record: { id: 'sheet-0', tabs: { history: '31' } } } }).root).record, null);
  assert.throws(() => loadListConfig(workspace(t, { config: null }).root), (error) => error instanceof BannerError && /리스트배너 설정 파일이 없습니다: 보관함\/광고등록\/리스트배너\/설정\.json/.test(error.message));
  assert.throws(() => loadListConfig(workspace(t, { config: '{' }).root), /설정 파일을 읽지 못했습니다/);
  assert.throws(() => loadListConfig(workspace(t, { config: { nurture: [{ part: '1파트' }] } }).root), /육성 관리문서 위치/);
  assert.deepEqual(titleExamples([['등록 제목', '광고 문구'], ['a', '문구 하나'], ['b', '문구 하나'], ['c', ' 문구  둘 ']], '광고 문구'), ['문구 하나', '문구 둘']);
});

// ── 견본 관리자 목록 화면(/finance/items와 같은 표 구조, 한 쪽 2줄) ───────────────────────
const PEOPLE = [
  ['CE-1', '가람', '타로', '퍼플 3단계', '김담당', ['전화상담', '채팅상담'], 12, 4, 1], ['CE-2', '나리', '타로', '퍼플 6단계', '이담당', ['전화상담'], 30, 0, 0],
  ['CE-3', '새싹', '타로', '퍼플 0단계', '김담당', ['전화상담'], 2, 0, 0], ['CE-4', '쉬는중', '타로', '퍼플 5단계', '이담당', ['전화상담'], 0, 0, 0],
  ['CE-5', '끝난', '타로', '퍼플 1단계', '박담당', ['전화상담'], 5, 0, 0], ['CE-6', '초록', '사주', '그린 2단계', '박담당', ['전화상담', '서비스상품'], 0, 0, 3],
];
const HEAD = ['No', '제공서비스', '상담사', '담당자', '직통전화', '소개상담사', '상담가격', '코인콜수', '코인채팅수', '060콜수', '전체콜수'];
const listHtml = (rows, page, pages, login = false) => (login ? '<form><input type="password"></form>' : `<!doctype html><meta charset="utf-8"><title>아테나</title>
<table><thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((p, i) => `<tr><td>${i + 1}</td><td>${p[5].join('<br>')}</td>
<td> ${p[2]} <br><span><span class="btn btn-xs"> ${p[3]} </span></span><br><span><a href="#" onclick="viewCalleeInfo('${p[0]}')">${p[1]}</a></span>&nbsp;<br>(<span> 실명 </span>)</td>
<td> ${p[4]} </td><td>010-0000-0000</td><td></td><td>1,500</td><td>${p[6]}건<br>성공: ${p[6]}</td><td>${p[7]}건<br>성공: ${p[7]}</td><td>${p[8]}건</td><td>0건</td></tr>`).join('')}</tbody></table>
<ul class="pagination">${Array.from({ length: pages }, (_, i) => `<li><a href="/finance/items/?page=${i + 1}&">${i + 1}</a></li>`).join('')}</ul>`);

async function adminPage(t, { login = false, dropColumn = false } = {}) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    requests.push(url.search);
    const mine = PEOPLE.filter((p) => p[3].startsWith(url.searchParams.get('ce_level_type') || ''));
    const page = Number(url.searchParams.get('page') || 1), pages = Math.max(1, Math.ceil(mine.length / 2));
    let html = listHtml(mine.slice((page - 1) * 2, page * 2), page, pages, login && url.searchParams.has('ce_level_type'));
    if (dropColumn) html = html.replace('<th>담당자</th>', '<th>관리자</th>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  const target = `http://127.0.0.1:${server.address().port}/finance/items`;
  await page.goto(target);
  return { page, target, requests };
}

test('관리자 목록 읽기(견본 화면): 그린·퍼플을 쪽마다 끝까지 읽고 코드·단계·담당자·서비스·실적만 뽑는다', async (t) => {
  const fx = await adminPage(t); if (!fx) return;
  const rows = await readAdminRows(fx.page, { target: fx.target, period: { start: '2026-11-01', end: '2026-11-30' } });
  assert.deepEqual(rows.map((r) => r.ce), ['CE-6', 'CE-1', 'CE-2', 'CE-3', 'CE-4', 'CE-5']);
  assert.deepEqual(rows[1], { ce: 'CE-1', nick: '가람', field: '타로', level: '퍼플 3단계', manager: '김담당', services: ['전화상담', '채팅상담'], calls: 12, chats: 4, calls060: 1 });
  assert.deepEqual(rows[0].services, ['전화상담', '서비스상품']); assert.equal(JSON.stringify(rows).includes('실명'), false);
  // 그린 1쪽 + 퍼플 3쪽을 조회 기간과 함께 요청한다
  assert.equal(fx.requests.filter((q) => q.includes('ce_level_type')).length, 4); assert.ok(fx.requests.some((q) => /start_date=2026-11-01&end_date=2026-11-30&ce_level_type=%ED%8D%BC%ED%94%8C&page=3/.test(q)));
  const out = await adminPage(t, { login: true }); if (!out) return;
  await assert.rejects(readAdminRows(out.page, { target: out.target, period: { start: 'a', end: 'b' } }), (error) => error instanceof BannerError && error.step === '관리자 목록' && /로그인이 풀렸습니다/.test(error.message));
  const changed = await adminPage(t, { dropColumn: true }); if (!changed) return;
  await assert.rejects(readAdminRows(changed.page, { target: changed.target, period: { start: 'a', end: 'b' } }), /필요한 열을 찾지 못했습니다\(manager\).*화면의 열: No, 제공서비스, 상담사, 관리자/);
});

test('선정 절차(견본 화면): 관리자 목록과 육성 문서를 읽어 선정 결과·확인표·타이틀 자료를 쓰고, 타이틀 검사 뒤 등록용 명단으로 합친다', async (t) => {
  const fx = await adminPage(t); if (!fx) return;
  const ws = workspace(t);
  // 견본 시트: 탭마다 표를 들고 있고, 쓰면 A1부터 덮어쓴다
  const sheets = [];
  const tabs = { 'sheet-1/11': NURTURE, 'sheet-0/22': [['등록 제목', '광고 문구'], ['x', '마음의 흐름을 읽어 주는 타로 상담']], 'sheet-0/31': [HISTORY_HEADER],
    // 가람은 타이틀 기록이 있고 아직 6개월 전이다(시트가 날짜를 바꿔 보여 줘도 읽는다). 남의 타이틀도 한 건 있다
    'sheet-0/32': [TITLES_HEADER, ['CE-1', '가람', '속마음을 차분히 풀어 주는 타로', '', '후기 키워드', '2026. 9. 1', '2027. 3. 1', '자동 검사 통과'], ['CE-9', '남', '답답한 마음을 시원하게, 풀어주는 타로!', '', '', '2026-10-01', '2027-04-01', '']],
    'sheet-0/33': [NOTES_HEADER], 'sheet-0/41': [], 'sheet-0/42': [['지난 표', 'x'], ['a'], ...Array.from({ length: 60 }, () => ['남은 줄'])] };
  const writes = [];
  const aside = { sheetCsv: async (id, gid) => { sheets.push(`${id}/${gid}`); return tabs[`${id}/${gid}`]; },
    sheetWrite: async (id, gid, matrix) => { writes.push(`${id}/${gid}`); const old = tabs[`${id}/${gid}`]; tabs[`${id}/${gid}`] = [...matrix, ...old.slice(matrix.length)]; } };
  const output = join(ws.root, 'outputs', 'task', 'ads', 'ads-7-리스트배너-선정결과.json');
  const { summary } = await runListSelect({ page: fx.page, aside, root: ws.root, target: fx.target, request: '리스트배너 선정해줘', output, today });
  const selection = JSON.parse(readFileSync(output, 'utf8'));
  assert.deepEqual([selection.driver, selection.week.start, selection.week.end, selection.period], [LIST_SELECT_COLLECTOR, '2026-12-07', '2026-12-13', { start: '2026-11-01', end: '2026-11-30' }]);
  const purple = selection.segments.find((s) => s.id === '퍼플-전화-타로');
  // 육성(새싹) → 6단계(나리) → 1단계(끝난: 중도 종료라 육성 아님). 실적 없는 쉬는중은 빠지고, 전화·채팅 둘 다 하는 가람은 후보가 적은 채팅 구간에 들어간다
  assert.deepEqual(purple.slots.map((slot) => [slot.nick, slot.type]), [['새싹', '육성'], ['나리', '파트너 6단계'], ['끝난', '파트너 1단계']]);
  assert.equal(purple.displayField, '신점'); assert.equal(purple.vacancies, 2);
  assert.deepEqual(selection.segments.find((s) => s.id === '퍼플-채팅-타로').slots.map((slot) => slot.nick), ['가람']);
  // 그린 사주: 초록은 060콜 실적만 있어도 전화 활동으로 본다. 채팅 구간은 전화 상담사로 보충하지만 이미 전화 구간에 들어가 비어 있다
  assert.deepEqual(selection.segments.find((s) => s.id === '그린-전화-사주').slots.map((slot) => slot.nick), ['초록']);
  assert.deepEqual(selection.counts, { counselors: 6, eligible: 5, nurture: 1, selected: 5, write: 4, reuse: 1 });
  assert.match(summary, /리스트배너 선정: 노출 주차 2026-12-07 ~ 2026-12-13 \(다음 주 월요일~일요일\)/); assert.match(summary, /\[퍼플-전화-타로\] 3\/5명 → 신점 카테고리\n {3}새싹 · 육성 · 담당자 김담당 · 담당자 배정 · 노출 0회/);
  assert.doesNotMatch(summary, /중도 종료/); assert.match(summary, /타이틀 근거 자료\(상담사 데이터\)가 없습니다.*나리\(CE-2\)/);
  assert.equal(readFileSync(output.replace('.json', '-확인표.md'), 'utf8').trim(), summary);
  const materials = readFileSync(output.replace('.json', '-타이틀자료.md'), 'utf8');
  assert.match(materials, /새로 쓸 상담사 4명\. 그대로 쓰는 1명은 쓰지 않습니다/); assert.match(materials, /- 마음의 흐름을 읽어 주는 타로 상담/); assert.doesNotMatch(materials, /### 가람/);
  assert.match(materials, /### 나리 \(CE-2\) · 퍼플-전화-타로\n- 근거 자료 없음/); assert.deepEqual(sheets, ['sheet-1/11', 'sheet-0/31', 'sheet-0/32', 'sheet-0/22']);

  // 타이틀 단계: 직원이 쓴 파일을 검사한다. 고칠 점이 있으면 파일을 그대로 두고 알려 준다
  const titles = join(ws.root, 'outputs', 'task', 'ads', 'ads-7-리스트배너-명단.json');
  const draft = (extra = {}) => JSON.stringify({ titles: [
    { code: 'CE-2', title: '오래 쌓은 경험으로 길을 짚어 주는 타로 상담', basis: '상담 분야' }, { code: 'CE-3', title: '처음 만나도 편안한 새싹 타로 상담', basis: '상담 분야' },
    { code: 'CE-5', title: '답답한 마음을 시원하게 풀어 주는 타로', basis: '상담 분야' }, { code: 'CE-6', title: '100% 적중하는 사주 풀이', basis: '상담 분야', ...extra },
  ] });
  writeFileSync(titles, draft());
  const first = checkListTitles({ root: ws.root, output: titles, inputs: ['outputs/task/ads/ads-7-리스트배너-선정결과.json'] });
  assert.match(first.issues.join('\n'), /초록\(CE-6\): 적중·결과를 보장하는 표현은 쓰지 않습니다: "100%"/); assert.equal(readFileSync(titles, 'utf8'), draft());
  // 선정 시트의 타이틀 관리 탭에 있는 다른 상담사의 타이틀과 겹쳐도 걸린다
  assert.match(first.issues.join('\n'), /끝난\(CE-5\): 다른 상담사가 쓰고 있는 타이틀과 같습니다: 남/);
  // 다시 써서 통과하면 선정 결과와 합쳐 등록용 명단으로 바꿔 쓴다. 그대로 쓰는 타이틀은 기록에서 가져온다
  const fixed = () => draft({ title: '흐름을 차분히 읽어 주는 사주 풀이' }).replace('답답한 마음을 시원하게 풀어 주는 타로', '막힌 고민에 실마리를 건네는 타로');
  writeFileSync(titles, fixed());
  const second = checkListTitles({ root: ws.root, output: titles, inputs: [output] });
  assert.deepEqual(second.issues, []);
  const final = JSON.parse(readFileSync(titles, 'utf8'));
  assert.equal(final.driver, LIST_TITLES_CHECK);
  const slots = Object.fromEntries(final.segments.flatMap((s) => s.slots).map((slot) => [slot.nick, slot]));
  assert.deepEqual([slots.가람.title, slots.가람.titleAction, slots.가람.problems], ['속마음을 차분히 풀어 주는 타로', 'reuse', []]);
  assert.deepEqual([slots.초록.title, slots.초록.titleAction, slots.초록.problems], ['흐름을 차분히 읽어 주는 사주 풀이', 'write', ['근거 자료 없음(검수 필요)']]);
  assert.match(second.summary, /가람 · 파트너 3단계 · 담당자 김담당 — 속마음을 차분히 풀어 주는 타로 \(기존 유지\)/); assert.ok(existsSync(titles.replace('.json', '-확인표.md')));
  // 이미 합친 파일은 다시 검사해도 그대로다. 두 번째에도 문제가 남으면(keep) 명단에 적어 두고 넘어간다
  assert.deepEqual(checkListTitles({ root: ws.root, output: titles, inputs: [output] }).issues, []);
  writeFileSync(titles, draft());
  assert.deepEqual(checkListTitles({ root: ws.root, output: titles, inputs: [output], keep: true }).issues, []);
  assert.match(JSON.parse(readFileSync(titles, 'utf8')).segments.flatMap((s) => s.slots).find((slot) => slot.nick === '초록').problems.join(' '), /적중·결과를 보장하는 표현/);
  writeFileSync(titles, '타이틀을 썼습니다');
  assert.match(checkListTitles({ root: ws.root, output: titles, inputs: [output], keep: true }).issues[0], /모양의 JSON이어야 합니다/);
  assert.match(checkListTitles({ root: ws.root, output: titles, inputs: [] }).issues[0], /선정 결과 파일을 찾지 못했습니다/);

  // 기록 단계: 등록용 명단을 선정 시트의 세 탭에 쓰고 다시 읽어 확인한다
  assert.equal(stageRecorderOf('[자동 기록: hongcafe-list-record] 기록한다'), LIST_RECORD); assert.ok(STAGE_RECORDERS[LIST_RECORD].run);
  writeFileSync(titles, fixed());
  checkListTitles({ root: ws.root, output: titles, inputs: [output] });
  const recordFile = join(ws.root, 'outputs', 'task', 'ads', 'ads-7-리스트배너-시트기록.md');
  const recorded = await runListRecord({ aside, root: ws.root, inputs: ['outputs/task/ads/ads-7-리스트배너-명단.json'], output: recordFile, today });
  assert.deepEqual(writes, ['sheet-0/31', 'sheet-0/32', 'sheet-0/33', 'sheet-0/41', 'sheet-0/42']);
  // 담당자용 표: 기존 그린·퍼플 리스트와 같은 모양(날짜 줄, 구간마다 5줄, 예명·타이틀 두 칸씩). 전에 있던 줄은 빈 줄로 덮는다
  const purpleView = tabs['sheet-0/42'];
  assert.deepEqual(purpleView[0], ['날짜', '12.7~12.13', '타이틀', '', '', '', '', '', '']);
  assert.deepEqual(purpleView.slice(1, 6).map((row) => row.slice(0, 3)), [['전화타로', '새싹', '처음 만나도 편안한 새싹 타로 상담'], ['', '나리', '오래 쌓은 경험으로 길을 짚어 주는 타로 상담'], ['', '끝난', '막힌 고민에 실마리를 건네는 타로'], ['', '', ''], ['', '', '']]);
  assert.deepEqual([purpleView[6][0], purpleView[11][0], purpleView[16][0], purpleView[17][0], purpleView[17][1]], ['전화사주', '전화신점', '', '채팅타로', '가람']);
  assert.equal(purpleView.length, 62); assert.ok(purpleView.slice(33).every((row) => row.every((cell) => cell === '')));
  assert.deepEqual(tabs['sheet-0/41'].find((row) => row[0] === '전화사주').slice(0, 3), ['전화사주', '초록', '흐름을 차분히 읽어 주는 사주 풀이']);
  assert.match(recorded.summary, /담당자용 표: 자동선정 그린, 자동선정 퍼플 탭을 이력에서 다시 만듦/);
  assert.match(recorded.summary, /선정 시트 기록 완료: 주차 2026-12-07~2026-12-13\n- 자동선정 이력: 5줄 기록\n- 타이틀 관리: 새 타이틀 4건 반영\(전체 6명\)/); assert.equal(readFileSync(recordFile, 'utf8').trim(), recorded.summary);
  const history = tabs['sheet-0/31'];
  assert.deepEqual(history[0], HISTORY_HEADER); assert.equal(history.length, 6);
  assert.deepEqual(history.find((row) => row[4] === '새싹'), ['2026-12-07~2026-12-13', '퍼플-전화-타로', '전화신점', 'CE-3', '새싹', '김담당', '육성', '담당자 배정', '0', '처음 만나도 편안한 새싹 타로 상담', '근거 자료 없음(검수 필요)', '', today]);
  const titleRows = Object.fromEntries(tabs['sheet-0/32'].slice(1).map((row) => [row[1], row]));
  // 그대로 쓴 가람과 선정되지 않은 남의 줄은 그대로, 새로 쓴 상담사는 생성일 오늘·갱신일 6개월 뒤
  assert.equal(titleRows.가람[5], '2026. 9. 1'); assert.equal(titleRows.남[2], '답답한 마음을 시원하게, 풀어주는 타로!');
  assert.deepEqual(titleRows.초록, ['CE-6', '초록', '흐름을 차분히 읽어 주는 사주 풀이', '', '상담 분야', today, '2027-05-30', '검수 필요: 근거 자료 없음(검수 필요)']);
  assert.ok(tabs['sheet-0/33'].some((row) => row[1] === '결원' && /퍼플-전화-타로: 2명/.test(row[2]))); assert.ok(tabs['sheet-0/33'].some((row) => row[1] === '타이틀 검수'));
  // 같은 주차를 다시 기록해도 줄이 늘지 않고, 등록을 마친 줄은 그대로 둔다.
  // 다음 주차 선정은 직전 주차에 나간 상담사를 뺀다(두 주 연속 노출 방지). 기존 리스트에 그 주차가 없으면 자동선정 이력의 줄을 등록 여부와 상관없이 노출로 본다
  history[history.findIndex((row) => row[4] === '새싹')][11] = '등록 완료 2026-12-07';
  await runListRecord({ aside, root: ws.root, inputs: [titles], output: recordFile, today });
  assert.equal(tabs['sheet-0/31'].filter((row) => row[0]).length, 6); assert.equal(tabs['sheet-0/31'].find((row) => row[4] === '새싹')[11], '등록 완료 2026-12-07');
  assert.equal(titleRows.초록[3], '');
  await runListSelect({ page: fx.page, aside, root: ws.root, target: fx.target, request: '12.14~12.20 리스트배너 선정해줘', output, today });
  const next = JSON.parse(readFileSync(output, 'utf8'));
  // 견본에는 다른 후보가 없어 자리가 비므로, 쉬어야 할 상담사를 맨 마지막 순서로 다시 넣고 사유를 적는다
  assert.deepEqual(next.segments.flatMap((segment) => segment.slots).map((slot) => slot.note), Array(5).fill('다른 후보가 모자라 직전 주차에 이어 배정'));
  assert.deepEqual(JSON.parse(readFileSync(output.replace('.json', '-후보.json'), 'utf8')).candidates.filter((c) => c.rested === '직전 주차(12.7~12.13) 노출').length, 5);
  assert.equal(sheetDate('2026. 12. 7'), '2026-12-07'); assert.equal(sheetDate('2026/1/5'), '2026-01-05'); assert.equal(sheetDate('미정'), '미정');
  // 주차가 4개를 넘으면 아래에 다음 표를 잇고, 한 구간에 5명이 넘으면 줄을 늘린다
  const many = ['2026-12-07~2026-12-13', '2026-12-14~2026-12-20', '2026-12-21~2026-12-27', '2026-12-28~2027-01-03', '2027-01-04~2027-01-10']
    .flatMap((week, w) => Array.from({ length: w === 0 ? 6 : 1 }, (_, i) => ({ 주차: week, 구간: '그린-채팅-신점', 예명: `상담사${w}-${i}`, 타이틀: `타이틀${w}-${i}` })));
  const stacked = buildViews(many).그린;
  assert.deepEqual(stacked[0], ['날짜', '12.7~12.13', '타이틀', '12.14~12.20', '타이틀', '12.21~12.27', '타이틀', '12.28~1.3', '타이틀']);
  const nextTable = stacked.findIndex((row, i) => i > 0 && row[0] === '날짜');
  assert.deepEqual(stacked[nextTable].slice(0, 3), ['날짜', '1.4~1.10', '타이틀']); assert.equal(stacked[nextTable - 1].join(''), '');
  const chatGod = stacked.findIndex((row) => row[0] === '채팅신점');
  assert.deepEqual([stacked[chatGod + 5][1], stacked[chatGod][3], stacked[chatGod + 6].join('')], ['상담사0-5', '상담사1-0', '']);
  assert.deepEqual(buildViews([]), { 그린: [], 퍼플: [] });
  // 탭의 머리글이 바뀌었으면 쓰지 않고 멈춘다
  tabs['sheet-0/33'] = [['주차', '내용']];
  await assert.rejects(runListRecord({ aside, root: ws.root, inputs: [titles], output: recordFile, today }), /"자동선정 확인사항" 탭의 머리글이 다릅니다\(없는 열: 종류, 기록일\)/);
  tabs['sheet-0/33'] = [NOTES_HEADER];

  // 육성 문서를 읽지 못하면 사유를 알리고 멈춘다
  await assert.rejects(runListSelect({ page: fx.page, aside: { sheetCsv: async () => { throw new Error('구글 시트를 읽지 못했습니다(응답 401)'); } }, root: ws.root, target: fx.target, output, today }),
    (error) => error instanceof BannerError && error.step === '육성 관리문서' && /1파트 육성 관리문서를 읽지 못했습니다\(구글 시트를 읽지 못했습니다\(응답 401\)\)/.test(error.message));
  await assert.rejects(runListSelect({ page: fx.page, aside: null, root: ws.root, target: fx.target, output, today }), /Aside가 필요합니다/);
});

test('담당자용 표 서식: 날짜 줄과 타로·신점 구간에 색을 칠하고, 구간 이름 칸을 합치고, 남는 줄은 빈 줄로 덮는다', async () => {
  const { buildViewHtml } = await import('../lib/hongcafe-list.mjs');
  const history = [{ 주차: '2026-12-07~2026-12-13', 구간: '그린-전화-타로', 예명: '=가람', 타이틀: '속마음 <타로>' }, { 주차: '2026-12-07~2026-12-13', 구간: '그린-전화-사주', 예명: '나리', 타이틀: '사주 풀이' }];
  const html = buildViewHtml(history, '그린', 40);
  const rows = html.match(/<tr>.*?<\/tr>/g);
  assert.equal(rows.length, 40);                                           // 표 33줄 + 남는 7줄
  assert.match(rows[0], /날짜<\/td><td style="[^"]*background-color:#D9EAD3;">12\.7~12\.13/);
  assert.match(rows[1], /^<tr><td rowspan="5" style="[^"]*text-align:center[^"]*">전화타로<\/td><td style="[^"]*#D9EAD3;"> =가람<\/td><td style="[^"]*">속마음 &lt;타로&gt;/);
  assert.equal(rows[2].match(/<td/g).length, 8);                           // 합친 칸 아래 줄은 첫 칸이 없다
  assert.match(rows[6], /전화사주<\/td><td style="[^"]*background-color:#ffffff;">나리/);
  assert.doesNotMatch(buildViewHtml(history, '퍼플'), /#D9EAD3/); assert.match(buildViewHtml(history, '퍼플'), /#D9D2E9/);
  assert.equal(buildViewHtml([], '그린'), '');
});

test('노출 이력: 기존 리스트의 주차별 예명(연도는 거꾸로 붙임)과 자동선정 이력을 합치고, 직전 주차에 나간 상담사는 이번 후보에서 뺀다', async () => {
  const { listedWeeks, buildExposures, markRecent } = await import('../lib/hongcafe-list.mjs');
  const rows = [['날짜', '12.22~12.28', '타이틀', '12.29~1.4', '타이틀'], ['전화타로', '옛별', 'ㄱ', '옛별', 'ㄴ'], ['날짜', '11.30~12.6', '타이틀', '12.7 ~ 12.13', '타이틀', '12.14~12.20', '타이틀'], ['전화타로', '옛별', 'ㄱ', '가람', 'ㄴ', '다온', 'ㅁ'], ['', '', '', '나리', 'ㄷ'], ['전화사주', '', '', '없는이', '']];
  // 대상 주차(12.14) 전의 주차만, 해가 바뀌는 곳은 한 해 전으로
  assert.deepEqual(listedWeeks(rows, '2026-12-14'), [{ start: '2025-12-22', nicks: ['옛별'] }, { start: '2025-12-29', nicks: ['옛별'] }, { start: '2026-11-30', nicks: ['옛별'] }, { start: '2026-12-07', nicks: ['가람', '나리', '없는이'] }]);
  const week = { start: '2026-12-14', end: '2026-12-20' };
  const person = (code, nick, color = '그린', more = {}) => ({ code, nick, color, excluded: '', listed: true, ...more });
  const candidates = [person('A', '가람'), person('B', '가람', '퍼플'), person('C', '나리'), person('D', '나리'), person('E', '옛별'), person('F', '라온', '퍼플'), person('G', '가람', '그린', { listed: false }), person('H', '하늘')];
  const lists = listedWeeks(rows, week.start).map((listed) => ({ color: '그린', ...listed }));
  const autoRows = [{ code: 'F', week: '2026-12-07', registered: false }, { code: 'H', week: '2026-12-07', registered: false }, { code: 'E', week: '2026-12-07', registered: true }, { code: 'H', week: '2026-12-14', registered: false }];
  const { history, review } = buildExposures({ candidates, lists, autoRows, week });
  const shown = (code) => history.filter((item) => item.code === code).map((item) => item.week);
  // 예명은 같은 등급의 아이템 등록 상담사와 맞춘다(퍼플 가람·아이템 없는 가람은 아님). 예명이 겹치는 나리는 둘 다
  assert.deepEqual([shown('A'), shown('B'), shown('G'), shown('C'), shown('D')], [['2026-12-07'], [], [], ['2026-12-07'], ['2026-12-07']]);
  assert.deepEqual(shown('E'), ['2025-12-22', '2025-12-29', '2026-11-30', '2026-12-07']);        // 리스트 3주 + 등록을 마친 자동선정 줄
  // 등록하지 않은 자동선정 줄: 그 등급 리스트에 그 주차가 없으면(퍼플) 노출, 있으면(그린) 리스트를 따른다. 대상 주차의 줄은 세지 않는다
  assert.deepEqual([shown('F'), shown('H')], [['2026-12-07'], []]);
  assert.match(review.join('\n'), /"나리"과 예명이 같은 그린 상담사가 2명.*C, D/); assert.match(review.join('\n'), /찾지 못했습니다.*없는이/);
  assert.deepEqual(markRecent(candidates, history, week).map((c) => c.rested || ''), ['직전 주차(12.7~12.13) 노출', '', '직전 주차(12.7~12.13) 노출', '직전 주차(12.7~12.13) 노출', '직전 주차(12.7~12.13) 노출', '직전 주차(12.7~12.13) 노출', '', '']);
});

test('활동명이 같은 상담사: 공개 프로필(아이템)이 있는 상담사만 남기고, 없는 계정은 아이템 미등록으로 본다', async () => {
  const { resolveSameNick } = await import('../lib/hongcafe-list.mjs');
  const candidates = [{ code: 'A', nick: '키론', listed: true }, { code: 'B', nick: '키론', listed: true }, { code: 'C', nick: '둘다', listed: true }, { code: 'D', nick: '둘다', listed: true },
    { code: 'E', nick: '모름', listed: true }, { code: 'F', nick: '모름', listed: true }, { code: 'G', nick: '혼자', listed: true }];
  const out = resolveSameNick(candidates, new Map([['A', {}], ['C', {}], ['D', {}]]));
  // 키론: 프로필 있는 A만. 둘다: 둘 다 프로필이 있어 그대로(확인 대상). 모름: 아무도 프로필이 없어 가리지 않는다. 혼자: 프로필이 없어도 그대로
  assert.deepEqual(out.map((c) => c.listed), [true, false, true, true, true, true, true]);
});

test('한 달 치 일괄 선정: 기간을 주차로 끊고, 앞 주차의 선정을 이어 계산해 한 파일로 묶고, 배정 뒤 타이틀 전체를 대조한다', async () => {
  const { listWeeks, buildSelections, mergeSelections, selectionPreview, finishListTitles, titledPreview, reviewTitles, buildRecord, listRules, buildRulesHtml } = await import('../lib/hongcafe-list.mjs');
  // 기간이 한 주를 넘으면 시작일부터 7일씩, 기간 안에서 시작하는 주차까지
  assert.deepEqual(listWeeks('12.14~12월 말 리스트배너 선정해줘', '2026-12-02').map((w) => [w.start, w.end]), [['2026-12-14', '2026-12-20'], ['2026-12-21', '2026-12-27'], ['2026-12-28', '2027-01-03']]);
  assert.deepEqual(listWeeks('12.14~12.31 선정', '2026-12-02').map((w) => w.start), ['2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(listWeeks('12월 한 달 치 리스트배너 선정해줘', '2026-12-02').map((w) => w.start), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(listWeeks('1월 한달 선정', '2026-12-28').map((w) => w.start), ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']);
  assert.deepEqual(listWeeks('12.14~12.20 선정', '2026-12-02').map((w) => w.end), ['2026-12-20']); assert.deepEqual(listWeeks('', '2026-11-30').map((w) => w.start), ['2026-12-07']);
  assert.throws(() => listWeeks('12.14~3.31 선정', '2026-12-02'), /한 번에 6주까지만/);

  // 퍼플 전화 타로 후보 7명(정원 5): 육성 한 명은 4주에 한 번, 나머지는 덜 나간 순서로 돈다
  const row = (n, nick, level = '퍼플 3단계') => ({ ce: `CE-${n}`, nick, field: '타로', level, manager: `담당${n}`, services: ['전화상담'], calls: 3, chats: 0, calls060: 0 });
  const adminRows = [row(1, '새싹', '퍼플 1단계'), row(2, '나'), row(3, '다'), row(4, '라'), row(5, '마'), row(6, '바'), row(7, '사')];
  const nurtureSheets = { '1파트': NURTURE };
  const weeks = listWeeks('12.14~12월 말', '2026-12-02');
  // 시트에 남은 지난 선정(12.14 주차, 등록 전)은 다시 선정하므로 세지 않는다. 등록을 마친 12.7 주차의 줄은 센다
  const autoRows = [{ code: 'CE-2', week: '2026-12-14', registered: false }, { code: 'CE-3', week: '2026-12-07', registered: true }];
  const titleRecords = [{ code: 'CE-2', nick: '나', title: '마음의 결을 따라 읽는 타로', previous: '', createdAt: '2026-11-01' }, { code: 'CE-9', nick: '남', title: '오늘의 흐름을 짚어 주는 타로 리딩', previous: '', createdAt: '2026-10-01' }];
  const selections = buildSelections({ weeks, period: { start: '2026-11-03', end: '2026-12-02' }, config: { quota: 5, quotas: {}, requireActivity: true }, adminRows, nurtureSheets, autoRows, titleRecords, today: '2026-12-02' });
  const picked = selections.map((s) => s.segments.find((seg) => seg.id === '퍼플-전화-타로').slots.map((slot) => slot.nick).sort());
  // 1주: 직전 주차(12.7)에 나간 다를 뺀 6명 가운데 5명(육성 먼저). 2주: 1주에 쉰 두 명 + 모자라 이어 나가는 세 명. 육성(새싹)은 두 주 연속 나가지 않는다
  assert.equal(picked[0].includes('다'), false); assert.ok(picked[0].includes('새싹'));
  assert.ok(picked[1].includes('다')); assert.equal(picked.every((list) => list.length === 5), true);
  const rested = (index) => selections[index].segments[0] && selections[index].segments.flatMap((seg) => seg.slots).filter((slot) => slot.note).length;
  assert.deepEqual([rested(0), rested(1), rested(2)], [0, 3, 3]);
  // 한 파일로: 타이틀은 상담사마다 한 번만 쓴다
  const merged = mergeSelections(selections);
  assert.deepEqual([merged.week.start, merged.week.end, merged.weeks.length], ['2026-12-14', '2027-01-03', 3]);
  assert.deepEqual(merged.counts, { weeks: 3, selected: 15, counselors: 7, write: 6, reuse: 1 });
  assert.deepEqual(merged.titlesInUse.map((used) => used.code), ['CE-2', 'CE-9']); assert.equal(merged.weeks[0].titles, undefined);
  assert.match(selectionPreview(merged), /^리스트배너 일괄 선정: 3개 주차\(2026-12-14 ~ 2027-01-03\), 선정 15자리 · 상담사 7명 · 타이틀 새로 쓰기 6명, 그대로 쓰기 1명\n\n리스트배너 선정: 노출 주차 2026-12-14/);
  assert.equal(mergeSelections([selections[0]]).weeks, undefined);

  // 타이틀 단계: 한 번 쓴 타이틀이 모든 주차에 들어가고, 배정 뒤 검토가 그대로 쓰는 타이틀까지 전체를 대조한다
  const title = { 'CE-1': '처음 만나도 편안한 새싹 타로', 'CE-3': '마음의 결을 따라 읽는 타로!', 'CE-4': '오늘의 흐름을 짚어 주는 타로 한 장', 'CE-5': '막힌 고민에 실마리를 건네는 타로', 'CE-6': '선택의 갈림길을 함께 보는 타로', 'CE-7': '관계의 온도를 살피는 타로 상담' };
  const { final } = finishListTitles({ draftText: JSON.stringify({ titles: Object.entries(title).map(([code, text]) => ({ code, title: text, basis: '상담 분야' })) }), selection: merged });
  assert.equal(final.weeks.length, 3); assert.equal(final.weeks[2].segments.flatMap((seg) => seg.slots).every((slot) => slot.title), true);
  const kinds = (kind) => final.titleReview.filter((item) => item.kind === kind).map((item) => item.codes.join('+'));
  // 다(CE-3)는 그대로 쓰는 나(CE-2)와 같은 타이틀, 라(CE-4)는 선정되지 않은 남(CE-9)과 표현이 겹친다. 근거 자료는 아무도 없다
  assert.deepEqual([kinds('같은 타이틀'), kinds('표현 겹침'), kinds('근거 없음').length], [['CE-2+CE-3'], ['CE-4+CE-9'], 6]);
  assert.match(titledPreview(final), /■ 노출 주차 2026-12-21 ~ 2026-12-27/);
  assert.match(titledPreview(final), /배정 후 검토\(선정 상담사 7명의 타이틀 전체 대조\): 같은 타이틀 1건, 표현 겹침 1건, 타이틀 없음 0건, 근거 없음 6명\n- 같은 타이틀: 나\(CE-2, [\d.~·]+ 주차\) ↔ 다\(CE-3, [\d.~·]+ 주차\)/);
  assert.match(titledPreview(final), /남\(CE-9, 이번 선정에는 없음\)/);
  assert.deepEqual(reviewTitles([{ week: weeks[0], segments: [{ slots: [{ code: 'A', nick: '가', title: '', problems: [] }] }] }]).map((item) => item.kind), ['타이틀 없음']);

  // 기록: 주차마다 이어서 쓰고, 타이틀 관리는 상담사마다 한 번만 바꾼다
  const records = { history: [{ 주차: '2026-12-14~2026-12-20', 구간: '퍼플-전화-타로', '상담사 코드': 'CE-2', 예명: '나', '등록 결과': '' }, { 주차: '2026-12-07~2026-12-13', 구간: '퍼플-전화-타로', '상담사 코드': 'CE-3', 예명: '다', '등록 결과': '등록 완료' }], titles: [], notes: [] };
  const record = buildRecord({ final, records, today: '2026-12-02' });
  assert.deepEqual(record.counts, { week: '2026-12-14~2026-12-20, 2026-12-21~2026-12-27, 2026-12-28~2027-01-03', weeks: ['2026-12-14~2026-12-20', '2026-12-21~2026-12-27', '2026-12-28~2027-01-03'], history: 15, kept: 0, titles: 6, titleTotal: 6, notes: record.counts.notes });
  assert.equal(record.history.filter((line) => line[0]).length, 1 + 1 + 15); assert.equal(record.titles.length, 1 + 6);
  assert.ok(record.notes.some((line) => line[1] === '배정 후 검토' && /같은 타이틀: 나\(CE-2/.test(line[2])));
  assert.match(listRules('2026-12-02').map((line) => line.join(' ')).join('\n'), /육성 상담사는 육성 기간\(관리종료 예정일까지, 예: 3개월\) 동안 한 달\(4주\)에 한 번은 먼저 넣는다/);
  // 규칙 탭 서식: 줄 수는 규칙 줄 수와 같고(남는 줄은 빈 줄로 덮음), 칸 안의 줄바꿈은 <br>, 합친 칸은 없다
  const rulesHtml = buildRulesHtml('2026-12-02', listRules('2026-12-02').length + 2);
  assert.equal(rulesHtml.match(/<tr>/g).length, listRules('2026-12-02').length + 2);
  assert.match(rulesHtml, /① 그린·퍼플 단계가 있음<br>② 상담 분야가 타로·사주·신점/); assert.doesNotMatch(rulesHtml, /colspan|rowspan/);
});
