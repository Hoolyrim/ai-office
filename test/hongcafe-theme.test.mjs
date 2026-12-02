// 추천배너(추천테마) 등록: 엑셀·이미지 검증(파일만)과, 관리자 화면을 본뜬 견본 페이지에서의 등록 절차(브라우저)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteDriverFor } from '../lib/hongcafe-common.mjs';
import { RECOMMENDED_THEME_DRIVER, checkThemePayload, parseThemePeriod, readThemeInputs, registerRecommendedThemes, themePreview, themeSummary } from '../lib/hongcafe-theme.mjs';

const today = '2026-11-25';
// 정상 자료(주제 6개·주제별 10명·이미지 1~6)를 만들고 change로 한 군데씩 어긋나게 한다
function workspace(change = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-theme-'));
  const dir = join(root, '보관함', '광고등록', '추천테마');
  mkdirSync(join(dir, '02_배너이미지'), { recursive: true });
  const data = {
    books: ['확정명단.xlsx'], images: [1, 2, 3, 4, 5, 6].map((n) => `${n}.png`),
    settings: [['연도'], ['2026']],
    themes: [['테마번호', '테마명', '이미지번호', '추천대상1', '추천대상2'], ...[1, 2, 3, 4, 5, 6].map((n) => [String(n), `주제 ${n}`, String(n), `문구 ${n}-1`, `문구 ${n}-2`])],
    roster: [['NO', '테마 주제', '노출일자', '분야', '단계(퍼플그린)', '단계(0~6단계)', '상담사명', '비고'],
      ...[1, 2, 3, 4, 5, 6].flatMap((n) => Array.from({ length: 10 }, (_, i) => [String((n - 1) * 10 + i + 1), `주제 ${n}`, '11/30~12/27', '타로', i % 2 ? '그린' : '퍼플', `${i % 7}단계`, `상담사${n}-${i + 1}`, '']))],
  };
  change(data);
  for (const name of data.books) writeFileSync(join(dir, name), 'stub');
  for (const name of data.images) writeFileSync(join(dir, '02_배너이미지', name), `image:${name}`);
  const sheets = { 공통설정: data.settings, 명단: data.roster, 테마설정: data.themes, 작성안내: [['항목', '작성 방법']] };
  return { root, dir, options: { today, loadSheets: async () => sheets }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('기간: 공통설정의 연도를 시작일에 쓰고, 연말을 넘기면 종료일은 다음 해', () => {
  assert.deepEqual(parseThemePeriod('11/9~12/6', 2026), { startDate: '2026-11-09', endDate: '2026-12-06' });
  assert.deepEqual(parseThemePeriod(' 12.7 ～ 1.3 ', 2026), { startDate: '2026-12-07', endDate: '2027-01-03' });
  for (const bad of ['', '11/9', '13/1~13/5', '2/30~3/1', '11월 9일~12월 6일']) assert.throws(() => parseThemePeriod(bad, 2026), BannerError, bad);
});

test('입력 검증: 정상 자료는 테마번호 순서로 주제 6개·주제별 10명·이미지 한 장씩을 확정한다', async () => {
  const ws = workspace((d) => { d.themes.push(d.themes.splice(1, 1)[0]); });
  try {
    const { payload, errors, warnings } = await readThemeInputs(ws.root, ws.options);
    assert.deepEqual(errors, []); assert.deepEqual(warnings, []);
    assert.equal(payload.driver, RECOMMENDED_THEME_DRIVER);
    assert.deepEqual([payload.startDate, payload.endDate], ['2026-11-30', '2026-12-27']);
    assert.deepEqual(payload.themes.map((t) => t.title), [1, 2, 3, 4, 5, 6].map((n) => `주제 ${n}`));
    assert.deepEqual(payload.themes[2].counselors.slice(0, 2), [{ name: '상담사3-1', field: '타로', color: '퍼플', level: '0단계', row: 22 }, { name: '상담사3-2', field: '타로', color: '그린', level: '1단계', row: 23 }]);
    assert.deepEqual([payload.themes[5].image.name, payload.themes[5].phrases], ['6.png', ['문구 6-1', '문구 6-2']]);
    const preview = themePreview({ payload, errors, warnings });
    assert.match(preview, /추천배너\(추천테마\) 6개/); assert.match(preview, /상담사\(10명\): 상담사1-1, /);
    const checked = await checkThemePayload(ws.root, { ...payload, dryRun: true }, ws.options);
    assert.equal(checked.dryRun, true); assert.match(checked.themes[0].imagePath, /02_배너이미지[\\/]1\.png$/);
    writeFileSync(join(ws.dir, '02_배너이미지', '3.png'), 'changed');
    await assert.rejects(checkThemePayload(ws.root, payload, ws.options), /확인 뒤에 엑셀이나 이미지가 바뀌었습니다/);
    // 확정 입력값 파일이면 지침 표식이 지워져도 자동 등록으로 알아본다
    const file = join(ws.root, 'payload.json'); writeFileSync(file, JSON.stringify(payload));
    assert.equal(siteDriverFor('검토하며 고쳐 쓴 지침', file), RECOMMENDED_THEME_DRIVER);
  } finally { ws.cleanup(); }
});

test('입력 검증: 주제 수·인원·이미지·문구·기간·주제 이름이 어긋나면 등록 불가로 알리고 해당 주제에 표시한다', async () => {
  const cases = [
    [(d) => { d.themes.pop(); d.roster = d.roster.filter((r) => r[1] !== '주제 6'); }, /주제가 5개입니다/],
    [(d) => { d.roster.splice(5, 1); }, /\[테마 1 주제 1\] 상담사가 9명입니다/],
    [(d) => { d.roster[3][6] = d.roster[2][6]; }, /\[테마 1 주제 1\] 예명이 같은 주제에 두 번 있습니다: 상담사1-2 \(명단 3행, 4행\)/],
    [(d) => { d.images = d.images.filter((n) => n !== '4.png'); }, /\[테마 4 주제 4\] 이미지 4번 파일이 0개입니다/],
    [(d) => { d.images.push('2.jpg'); }, /이미지 2번 파일이 2개입니다/],
    [(d) => { d.themes[3][4] = ''; }, /\[테마 3 주제 3\] 추천대상 문구 2개 가운데 빈 칸/],
    [(d) => { d.themes[2][1] = ''; }, /테마명이 비어 있습니다/],
    [(d) => { d.roster[11][2] = '11/30~12/20'; }, /노출일자가 서로 다릅니다/],
    [(d) => { for (const r of d.roster.slice(1)) r[2] = '11월'; }, /노출일자 형식/],
    [(d) => { d.roster[1][1] = '주제 일'; }, /테마 주제가 테마설정의 테마명과 다릅니다: "주제 일"/],
    [(d) => { d.settings[1][0] = '26'; }, /연도를 네 자리 숫자/],
    [(d) => { d.books.push('지난달.xlsx'); }, /엑셀 파일이 2개입니다/],
    [(d) => { d.roster[0][6] = '예명'; }, /"명단" 시트 첫 줄에 필요한 열이 없습니다: 상담사명/],
  ];
  for (const [change, expected] of cases) {
    const ws = workspace(change);
    try { const result = await readThemeInputs(ws.root, ws.options); assert.ok(result.errors.some((e) => expected.test(e)), `${expected}: ${result.errors.join(' | ')}`); assert.match(themePreview(result), /등록할 수 없는 문제/); } finally { ws.cleanup(); }
  }
  const past = workspace((d) => { for (const r of d.roster.slice(1)) r[2] = '11/9~12/6'; });
  try { const { errors, warnings } = await readThemeInputs(past.root, past.options); assert.deepEqual(errors, []); assert.ok(warnings.some((w) => /이미 시작된 기간/.test(w))); } finally { past.cleanup(); }
});

// ── 견본 관리자 화면(예전 실행기가 다루던 추천테마 등록 화면 구조를 본뜸) ──────────────────────
const PEOPLE = [['가람', '전화 타로', '퍼플 1단계'], ['가람', '채팅 타로', '퍼플 1단계'], ['나리', '전화 신점', '그린 2단계'], ['다온', '전화 사주', '퍼플 4단계'],
  ['사랑', '전화 타로', '퍼플 0단계'], ['사랑', '전화 타로', '그린 3단계'], ['사랑해', '전화 타로', '그린 1단계']];
const listHtml = (themes) => `<!doctype html><meta charset="utf-8"><title>Athena</title><a href="/curation/theme/insert">테마 등록</a>
<table><thead><tr><th>번호</th><th>테마명</th><th>그룹</th></tr></thead><tbody>${themes.map((t, i) => `<tr><td>${themes.length - i}</td><td><a href="#">${t.title}</a></td><td>${t.groups.map((g) => `${g.name} ${g.start} ~ ${g.end}`).join('<br>')}</td></tr>`).join('') || '<tr><td colspan="3">없음</td></tr>'}</tbody></table>`;
const insertHtml = ({ readonly = false, stubborn = false, brokenSave = false } = {}) => `<!doctype html><meta charset="utf-8"><title>Athena</title>
<div class="row"><label for="the_title">테마명 *</label><input type="text" id="the_title"${readonly ? ' readonly' : ''}></div>
<div class="row"><label>리스트 배너</label><input type="file" id="list_banner"></div><div class="row"><label>상세 배너</label><input type="file" id="detail_banner"></div>
<div class="row"><label>추천 대상 *</label><div id="targets"><input type="text" class="target"${readonly ? ' readonly' : ''}></div><button type="button" id="addTargetBtn">추가</button></div>
<button type="button" id="openGroup">그룹 추가</button><div id="groupList"></div><button type="button" id="submitBtn">등록</button>
<div class="modal" role="dialog" id="groupModal" style="display:none"><div class="modal-dialog"><div class="modal-content"><h5>상담사 그룹 추가</h5><button class="close" data-dismiss="modal">×</button>
<div class="row"><label>그룹명</label><input type="text" id="g_tg_name"${readonly ? ' readonly' : ''}></div>
<input type="date" id="sd"><input type="time" id="st" step="1" value="00:00:00"><input type="date" id="ed"><input type="time" id="et" step="1" value="23:59:59">
<input type="text" id="q" placeholder="상담사 닉네임"><button type="button" id="find">검색</button>
<table id="found"><thead><tr><th>선택</th><th>상담사 닉네임</th><th>아이템 카테고리</th><th>단계</th></tr></thead><tbody></tbody></table>
<table id="picked"><thead><tr><th>선택</th><th>상담사 닉네임</th><th>아이템 카테고리</th><th>단계</th></tr></thead><tbody><tr><td colspan="4">선택된 상담사가 없습니다.</td></tr></tbody></table>
<div class="modal-footer"><button type="button" id="saveGroup">저장</button></div></div></div></div>
<script>
const $ = (s) => document.querySelector(s); const PEOPLE = ${JSON.stringify(PEOPLE)}; let picked = []; const groups = [];
$('#addTargetBtn').onclick = () => { const i = document.createElement('input'); i.type = 'text'; i.className = 'target'; i.readOnly = ${readonly}; $('#targets').appendChild(i); };
if (${stubborn}) $('#g_tg_name').addEventListener('change', (e) => { e.target.value = ''; });
if (${brokenSave}) $('#saveGroup').remove();
$('#openGroup').onclick = () => { picked = []; drawPicked(); $('#found tbody').innerHTML = ''; $('#groupModal').style.display = 'block'; };
document.querySelector('.close').onclick = () => { $('#groupModal').style.display = 'none'; };
const cells = (p) => '<td><input type="checkbox"></td><td>' + p[0] + '</td><td>' + p[1] + '</td><td>' + p[2] + '</td>';
function drawPicked() { $('#picked tbody').innerHTML = picked.length ? picked.map((p) => '<tr>' + cells(p) + '</tr>').join('') : '<tr><td colspan="4">선택된 상담사가 없습니다.</td></tr>'; }
$('#find').onclick = () => { const q = $('#q').value.trim(); const hits = PEOPLE.filter((p) => q && p[0].includes(q)); const body = $('#found tbody'); body.innerHTML = '';
  setTimeout(() => { hits.forEach((p) => { const tr = document.createElement('tr'); tr.innerHTML = cells(p); tr.querySelector('input').onchange = (e) => { if (e.target.checked && !picked.includes(p)) picked.push(p); if (!e.target.checked) picked = picked.filter((x) => x !== p); drawPicked(); }; body.appendChild(tr); }); }, 60); };
$('#saveGroup').onclick = () => { if (!$('#g_tg_name').value || !picked.length) { alert('그룹명과 상담사를 확인해 주세요.'); return; }
  groups.push({ name: $('#g_tg_name').value, start: $('#sd').value + ' ' + $('#st').value, end: $('#ed').value + ' ' + $('#et').value, people: picked.map((p) => p.join('|')) });
  $('#groupList').innerHTML = groups.map((g) => '<div class="group"><span class="group-title">' + g.name + '</span></div>').join(''); $('#groupModal').style.display = 'none'; };
$('#submitBtn').onclick = async () => { if (!confirm('등록하시겠습니까?')) return;
  await fetch('/save', { method: 'POST', body: JSON.stringify({ title: $('#the_title').value, image: [...$('#list_banner').files].map((f) => f.name), detail: $('#detail_banner').files.length,
    targets: [...document.querySelectorAll('.target')].map((e) => e.value), groups }) });
  alert('등록되었습니다.'); location.href = '/curation/theme/list'; };
</script>`;

async function fixture(t, { drop = '', screen = {} } = {}) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  const themes = [], saved = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') { let body = ''; for await (const part of req) body += part; const item = JSON.parse(body); saved.push(item); if (item.title !== drop) themes.unshift(item); res.end('ok'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(req.url.startsWith('/curation/theme/insert') ? insertHtml(screen) : listHtml(themes));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  const page = await browser.newPage();
  const dialogs = []; let accept = false;
  page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message() }); if (dialog.type() === 'alert' || accept) await dialog.accept(); else await dialog.dismiss(); });
  const hooks = { beforeSubmit: () => { accept = true; }, afterSubmit: () => { accept = false; }, dialogs: () => dialogs.splice(0) };
  const dir = mkdtempSync(join(tmpdir(), 'office-theme-img-'));
  for (const n of [1, 2]) writeFileSync(join(dir, `${n}.png`), `image:${n}`);
  t.after(async () => { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  // 화면 절차만 보는 작은 확정 입력값(주제 2개). 수량 규칙은 위 입력 검증 검사가 본다
  const payload = (names = [['가람', '나리'], ['다온', '사랑해']], extra = {}) => ({ driver: RECOMMENDED_THEME_DRIVER, version: 1, startDate: '2026-11-30', endDate: '2026-12-27',
    themes: names.map((list, i) => ({ no: String(i + 1), title: `주제 ${i + 1}`, phrases: [`문구 ${i + 1}-1`, `문구 ${i + 1}-2`], image: { name: `${i + 1}.png` }, imagePath: join(dir, `${i + 1}.png`),
      counselors: list.map((name, k) => ({ name, field: '', color: '', level: '', row: i * 10 + k + 2, ...(extra[name] || {}) })) })) });
  return { page, url: `http://127.0.0.1:${server.address().port}/curation/theme/list`, saved, themes, hooks, payload };
}

test('등록 절차(견본 화면): 시험 입력은 저장하지 않고, 실제 등록은 테마마다 목록 반영을 확인하며 이미 있는 테마는 다시 만들지 않는다', async (t) => {
  const fx = await fixture(t); if (!fx) return;
  const dry = await registerRecommendedThemes(fx.page, { ...fx.payload(), dryRun: true }, { url: fx.url, hooks: fx.hooks });
  assert.equal(dry.dryRun, true); assert.equal(fx.saved.length, 0); assert.equal(dry.count, 2);
  // 시각 칸은 건드리지 않고 화면에 설정된 값을 그대로 둔다
  assert.deepEqual(dry.times, ['00:00:00', '23:59:59']);
  assert.deepEqual(dry.matched['주제 1'].map((m) => m.selected), ['가람 [전화 타로, 퍼플 1단계]', '나리 [전화 신점, 그린 2단계]']);
  assert.match(themeSummary(fx.payload(), dry), /시험 입력 완료\(저장하지 않음\): 추천테마 2개/);
  const progress = [];
  const done = await registerRecommendedThemes(fx.page, fx.payload(), { url: fx.url, hooks: { ...fx.hooks, progress: (titles) => progress.push(titles.length) } });
  assert.deepEqual(done.registered, ['주제 1', '주제 2']); assert.deepEqual(progress, [1, 2]);
  assert.deepEqual(fx.saved[0], { title: '주제 1', image: ['1.png'], detail: 0, targets: ['문구 1-1', '문구 1-2'],
    groups: [{ name: '주제 1', start: '2026-11-30 00:00:00', end: '2026-12-27 23:59:59', people: ['가람|전화 타로|퍼플 1단계', '나리|전화 신점|그린 2단계'] }] });
  assert.deepEqual(fx.saved[1].groups[0].people, ['다온|전화 사주|퍼플 4단계', '사랑해|전화 타로|그린 1단계']);
  assert.ok(done.dialogs.some((d) => d.message === '등록되었습니다.'));
  assert.match(themeSummary(fx.payload(), done), /등록 완료, 추천테마 목록에서 반영 확인: 2개/);
  // 다시 실행: 목록에 같은 이름·같은 기간이 있으면 건너뛰고 새로 만들지 않는다. 기간이 다른 같은 이름은 멈춘다
  const again = await registerRecommendedThemes(fx.page, fx.payload(), { url: fx.url, hooks: fx.hooks });
  assert.deepEqual([again.registered, again.skipped], [[], ['주제 1', '주제 2']]); assert.equal(fx.saved.length, 2);
  await assert.rejects(registerRecommendedThemes(fx.page, { ...fx.payload(), startDate: '2026-12-28', endDate: '2027-01-24' }, { url: fx.url, hooks: fx.hooks }),
    (error) => error instanceof BannerError && !error.submitted && /이미 목록에 있습니다: "주제 1", "주제 2"/.test(error.message));
  assert.equal(fx.saved.length, 2);
});

test('등록 절차(견본 화면): 찾지 못한 상담사·동명이인은 아무것도 저장하기 전에 멈추고, 저장 뒤 목록에 없으면 불확실로 알린 뒤 이어서 등록한다', async (t) => {
  const fx = await fixture(t, { drop: '주제 2' }); if (!fx) return;
  // 둘째 주제의 상담사를 못 찾으면 첫 주제도 저장하지 않는다
  await assert.rejects(registerRecommendedThemes(fx.page, fx.payload([['가람'], ['없는이름']]), { url: fx.url, hooks: fx.hooks }), (error) => error instanceof BannerError && !error.submitted && /"없는이름"의 전화상담 상품을 검색 결과에서 찾지 못했습니다\(명단 12행\)/.test(error.message));
  assert.equal(fx.saved.length, 0);
  let asked = null;
  await assert.rejects(registerRecommendedThemes(fx.page, fx.payload([['가람', '사랑'], ['다온']]), { url: fx.url, hooks: fx.hooks }),
    (error) => { asked = error.details?.twins; return error instanceof BannerError && !error.submitted && /예명이 같은 상담사/.test(error.message) && /1\) 사랑 \[전화 타로, 퍼플 0단계\]\s+2\) 사랑 \[전화 타로, 그린 3단계\]/.test(error.message); });
  assert.equal(fx.saved.length, 0);
  // 엑셀의 퍼플/그린·단계로 한 사람만 맞으면 묻지 않고, 대표가 답하면 그 사람으로 이어 가며 기억한다
  const byExcel = await registerRecommendedThemes(fx.page, { ...fx.payload([['사랑']], { 사랑: { color: '그린', level: '3단계' } }), dryRun: true }, { url: fx.url, hooks: fx.hooks });
  assert.equal(byExcel.matched['주제 1'][0].selected, '사랑 [전화 타로, 그린 3단계]');
  const remembered = [];
  const answered = await registerRecommendedThemes(fx.page, { ...fx.payload([['가람', '사랑']]), dryRun: true }, { url: fx.url, twins: { answers: ['사랑은 퍼플 0단계'], asked }, hooks: { ...fx.hooks, remember: (name, selected) => remembered.push([name, selected]) } });
  assert.equal(answered.matched['주제 1'][1].selected, '사랑 [전화 타로, 퍼플 0단계]'); assert.deepEqual(remembered, [['사랑', '사랑 [전화 타로, 퍼플 0단계]']]);
  assert.equal(fx.saved.length, 0);
  // 둘째 주제가 저장 뒤 목록에 나타나지 않으면: 첫 주제는 등록된 채로 두고 불확실로 알린다
  let pending = '';
  await assert.rejects(registerRecommendedThemes(fx.page, fx.payload(), { url: fx.url, hooks: fx.hooks }),
    (error) => { pending = error.details?.pending; return error instanceof BannerError && error.submitted && /목록에서 "주제 2"을\(를\) 찾지 못했습니다/.test(error.message) && /이번 실행에서 등록·확인한 테마: "주제 1"/.test(error.message); });
  assert.equal(pending, '주제 2'); assert.deepEqual(fx.saved.map((s) => s.title), ['주제 1', '주제 2']);
  // 대표가 확인하고 다시 진행하면 등록된 주제는 건너뛰고 남은 주제만 다시 등록한다
  await assert.rejects(registerRecommendedThemes(fx.page, fx.payload(), { url: fx.url, done: ['주제 1'], hooks: fx.hooks }), (error) => error.submitted && error.details?.pending === '주제 2');
  assert.deepEqual(fx.saved.map((s) => s.title), ['주제 1', '주제 2', '주제 2']);
});

test('등록 절차(견본 화면): 읽기 전용 입력 칸도 넣은 값이 저장 직전 화면과 저장 내용에 그대로 들어간다', async (t) => {
  const fx = await fixture(t, { screen: { readonly: true } }); if (!fx) return;
  const started = Date.now();
  const done = await registerRecommendedThemes(fx.page, fx.payload([['가람']]), { url: fx.url, hooks: fx.hooks });
  assert.deepEqual(done.registered, ['주제 1']);
  assert.deepEqual([fx.saved[0].title, fx.saved[0].targets, fx.saved[0].groups[0].name, fx.saved[0].groups[0].start, fx.saved[0].groups[0].end],
    ['주제 1', ['문구 1-1', '문구 1-2'], '주제 1', '2026-11-30 00:00:00', '2026-12-27 23:59:59']);
  // 읽기 전용 칸마다 글자 입력을 5초씩 기다리지 않는다(칸 4개 × 입력 2번이면 40초가 넘는다)
  assert.ok(Date.now() - started < 30000, `걸린 시간 ${Date.now() - started}ms`);
});

test('등록 절차(견본 화면): 넣은 값이 화면에 남지 않으면 저장하지 않고, 저장 전 실패는 원인과 함께 등록되지 않았다고 알린다', async (t) => {
  // 필수 값(그룹명)이 화면에 들어가지 않으면 그 칸에서 멈춘다
  const stubborn = await fixture(t, { screen: { stubborn: true } }); if (!stubborn) return;
  await assert.rejects(registerRecommendedThemes(stubborn.page, fx1(stubborn), { url: stubborn.url, hooks: stubborn.hooks }),
    (error) => error instanceof BannerError && !error.submitted && error.step === '상담사 그룹' && /그룹명 칸\(g_tg_name\)에 입력하지 못했습니다/.test(error.message));
  assert.equal(stubborn.saved.length, 0);
  // 그룹 저장 버튼이 없으면 저장 전 대조에서 멈춘다
  const broken = await fixture(t, { screen: { brokenSave: true } }); if (!broken) return;
  await assert.rejects(registerRecommendedThemes(broken.page, fx1(broken), { url: broken.url, hooks: broken.hooks }),
    (error) => error instanceof BannerError && !error.submitted && error.step === '저장' && /그룹 "저장" 버튼을 찾지 못했습니다\(0개\)/.test(error.message));
  assert.equal(broken.saved.length, 0);
  // 저장 버튼을 누르기 전 준비(실행기의 기록)에서 실패하면 그 원인을 그대로 알리고 불확실로 두지 않는다
  const fx = await fixture(t); if (!fx) return;
  await assert.rejects(registerRecommendedThemes(fx.page, fx1(fx), { url: fx.url, hooks: { ...fx.hooks, beforeSubmit: () => { throw new Error('기록 파일을 쓰지 못했습니다'); } } }),
    (error) => error instanceof BannerError && !error.submitted && !error.details?.pending && /기록 파일을 쓰지 못했습니다/.test(error.message) && !/저장 중 문제/.test(error.message));
  assert.equal(fx.saved.length, 0);
});
const fx1 = (fx) => fx.payload([['가람']]);
