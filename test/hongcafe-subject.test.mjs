// 주제배너 등록: 엑셀·이미지 검증(파일만)과, 관리자 화면을 본뜬 견본 페이지에서의 등록 절차(브라우저)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteDriverFor } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS } from '../lib/hongcafe-drivers.mjs';
import { SUBJECT_BANNER_DRIVER, SUBJECT_INPUT, SUBJECT_INPUT_DRY, checkSubjectPayload, readSubjectInputs, registerSubjectBanners, subjectPreview, subjectSummary } from '../lib/hongcafe-subject.mjs';

const today = '2026-11-27';
const IMAGES = { 전체: '01.전체.png', 타로: '02.타로.png', 사주: '03.사주.png', 신점: '04.신점.png' };
// columns: { 전체: ['제목', '예명', …] }처럼 채울 열만 준다. images: 넣어 둘 이미지의 배너 종류
function workspace({ period = '11.30 ~ 12.6', columns = {}, images = Object.keys(columns), excel = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-subject-'));
  const dir = join(root, '보관함', '광고등록', '주제배너');
  mkdirSync(join(dir, 'images'), { recursive: true });
  if (excel) writeFileSync(join(dir, 'theme_list.xlsx'), 'stub');
  for (const kind of images) writeFileSync(join(dir, 'images', IMAGES[kind]), `image:${kind}`);
  const kinds = Object.keys(IMAGES), height = Math.max(1, ...kinds.map((k) => (columns[k] || []).length));
  const rows = [['', ...kinds], [period, ...kinds.map((k) => columns[k]?.[0] || '')], ...Array.from({ length: height - 1 }, (_, i) => ['', ...kinds.map((k) => columns[k]?.[i + 1] || '')])];
  return { root, dir, options: { today, loadExcel: async () => rows }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const statuses = (payload) => Object.fromEntries(payload.banners.map((b) => [b.kind, b.status]));

test('입력 검증: 한 건만 준비해도 등록 대상이 되고, 비어 있는 배너는 이미지 없이 건너뛴다', async () => {
  const ws = workspace({ columns: { 타로: ['연말 타로\n특집', '가람', '나리'] } });
  try {
    const result = await readSubjectInputs(ws.root, ws.options);
    assert.deepEqual(result.errors, []); assert.deepEqual(result.warnings, []);
    assert.deepEqual(statuses(result.payload), { 전체: '건너뜀', 타로: '등록 대상', 사주: '건너뜀', 신점: '건너뜀' });
    const taro = result.payload.banners[1];
    // 제목의 줄바꿈은 한 줄로 잇는다
    assert.equal(taro.title, '연말 타로 특집');
    assert.deepEqual(taro.counselors, [{ name: '가람', cell: 'C3' }, { name: '나리', cell: 'C4' }]);
    assert.deepEqual(taro.locations, [{ group: 'call', color: '퍼플', keyword: '전화타로' }, { group: 'greencall', color: '그린', keyword: '전화타로' }]);
    assert.deepEqual([result.payload.startDate, result.payload.endDate, result.payload.yearAssumed], ['2026-11-30', '2026-12-06', true]);
    const preview = subjectPreview(result);
    assert.match(preview, /등록 대상 1건 · 건너뜀 3건 · 확인 필요 0건/); assert.match(preview, /\[등록 대상\] 타로: 연말 타로 특집/); assert.match(preview, /연도가 없어 2026년 시작으로 봤습니다/);
    assert.match(preview, /노출 위치: 퍼플·그린의 전화타로/);
    const checked = await checkSubjectPayload(ws.root, { ...result.payload, dryRun: true }, ws.options);
    assert.equal(checked.dryRun, true); assert.match(checked.banners[1].imagePath, /images[\\/]02\.타로\.png$/); assert.equal(checked.banners[0].imagePath, undefined);
    const file = join(ws.root, 'payload.json'); writeFileSync(file, JSON.stringify(result.payload));
    assert.equal(siteDriverFor('검토하며 고쳐 쓴 지침', file), SUBJECT_BANNER_DRIVER);
    writeFileSync(join(ws.dir, 'images', '02.타로.png'), 'changed');
    await assert.rejects(checkSubjectPayload(ws.root, result.payload, ws.options), /확인 뒤에 엑셀이나 이미지가 바뀌었습니다/);
  } finally { ws.cleanup(); }
});

test('입력 검증: 여러 건은 배너별로 보고, 일부만 채운 배너·이미지가 빠진 배너는 그 배너만 보류한다', async () => {
  const ws = workspace({ period: '12.28 ~ 1.3', columns: { 전체: ['전체 제목', '가람', '나리', '다온'], 타로: ['타로 제목', '가람'], 사주: ['사주 제목'], 신점: ['', '보리'] }, images: ['전체', '사주', '신점'] });
  try {
    const result = await readSubjectInputs(ws.root, ws.options);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(statuses(result.payload), { 전체: '등록 대상', 타로: '확인 필요', 사주: '확인 필요', 신점: '확인 필요' });
    assert.match(result.payload.banners[1].reasons.join(' '), /이미지가 없습니다: 보관함\/광고등록\/주제배너\/images\/02\.타로\.png/);
    assert.match(result.payload.banners[2].reasons.join(' '), /상담사 명단\(D3 이하\)이 비어 있습니다/);
    assert.match(result.payload.banners[3].reasons.join(' '), /제목\(E2\)이 비어 있습니다/);
    // 연말을 넘기면 종료일은 다음 해
    assert.deepEqual([result.payload.startDate, result.payload.endDate], ['2026-12-28', '2027-01-03']);
    const preview = subjectPreview(result);
    assert.match(preview, /연말을 넘겨 종료일은 2027년/); assert.match(preview, /\[확인 필요\] 타로: 타로 제목\n {3}⚠ 이미지가 없습니다/); assert.match(preview, /이 배너만 보류하고 등록하지 않습니다/);
    assert.doesNotMatch(preview, /등록할 수 없는 문제/);
  } finally { ws.cleanup(); }
});

test('입력 검증: 등록할 배너가 없거나 기간·엑셀에 문제가 있으면 등록을 시작하지 않는다', async () => {
  const cases = [
    [{ columns: { 타로: ['타로 제목', '가람'] }, images: [] }, /등록할 수 있는 주제배너가 없습니다.*타로: 확인 필요\(이미지가 없습니다/],
    [{ columns: {} }, /등록할 수 있는 주제배너가 없습니다.*전체: 건너뜀/],
    [{ period: '', columns: { 전체: ['제목', '가람'] } }, /A2에 노출 기간이 없습니다/],
    [{ period: '11월', columns: { 전체: ['제목', '가람'] } }, /기간 형식이 올바르지 않습니다/],
    [{ columns: { 전체: ['제목', '가람', '가 람'] } }, /전체: 확인 필요\(예명이 두 번 있습니다: 가 람 \(B3, B4\)/],
    [{ columns: { 전체: ['같은 제목', '가람'], 타로: ['같은  제목', '나리'] } }, /제목이 타로 배너와 같습니다/],
    [{ columns: { 전체: ['제목', '가람'] }, excel: false }, /엑셀 파일이 없습니다: 보관함\/광고등록\/주제배너\/theme_list\.xlsx/],
  ];
  for (const [input, expected] of cases) {
    const ws = workspace(input);
    try { const result = await readSubjectInputs(ws.root, ws.options); assert.ok(result.errors.some((e) => expected.test(e)), `${expected}: ${result.errors.join(' | ')}`); assert.match(subjectPreview(result), /등록할 수 없는 문제/);
      await assert.rejects(checkSubjectPayload(ws.root, { ...result.payload, errors: result.errors }, ws.options), BannerError); } finally { ws.cleanup(); }
  }
  const past = workspace({ period: '11.1 ~ 11.20', columns: { 전체: ['제목', '가람'] } });
  try { const { errors, warnings } = await readSubjectInputs(past.root, past.options); assert.deepEqual(errors, []); assert.ok(warnings.some((w) => /지난 기간/.test(w))); } finally { past.cleanup(); }
});

// ── 견본 관리자 화면(예전 실행기가 다루던 주제배너 등록 창 구조를 본뜸) ──────────────────────
const PEOPLE = ['[퍼플 1단계] 가람', '[그린 2단계] 나리', '[퍼플 4단계] 다온', '[퍼플 0단계] 사랑', '[그린 3단계] 사랑', '[그린 1단계] 사랑해'];
const pageHtml = (banners) => `<!doctype html><meta charset="utf-8"><title>Athena</title>
<form id="filter"><label><input type="checkbox" data-text="퍼플 카테고리">퍼플 카테고리</label><label><input type="checkbox" data-text="그린 카테고리">그린 카테고리</label></form>
<button type="button" class="theme-popup-insert">테마추가</button>
<table><thead><tr><th>제목</th><th>기간</th><th>위치</th></tr></thead><tbody>${banners.map((b) => `<tr><td>${b.title}</td><td>${b.start} ~ ${b.end}</td><td>${b.locs.join(', ')}</td></tr>`).join('') || '<tr><td colspan="3">없음</td></tr>'}</tbody></table>
<div class="modal" id="m" style="display:none"><div class="modal-dialog"><div class="modal-content"><button type="button" class="close" data-dismiss="modal">×</button>
<div id="step1"><input type="text" id="bn_name"><input type="file" id="bn_file">
<select id="popBngType"><option value="">선택</option><option value="call">전화(퍼플)</option><option value="greencall">전화(그린)</option></select><div id="locs"></div><div id="tags"></div>
<label><input type="radio" name="bn_sort" value="0">최신순</label><label><input type="radio" name="bn_sort" value="1" checked>가나다순</label>
<input type="text" id="bn_startdate" readonly><input type="text" id="bn_enddate" readonly></div>
<div id="step2" style="display:none"><select class="search_callee_category_1"><option value="">전체</option><option value="call">전화</option></select><input type="text" class="search_callee_nick"><div id="res"></div></div>
<div class="modal-footer"><button type="button" id="modalSubmit" data-page="theme">Submit</button></div></div></div></div>
<script>
const $ = (s) => document.querySelector(s); const PEOPLE = ${JSON.stringify(PEOPLE)};
const LOCS = { call: ['퍼플 전화상담', '퍼플 카테고리', '퍼플 전화타로', '퍼플 전화타로 추천', '퍼플 전화사주', '퍼플 전화신점'], greencall: ['그린 전화상담', '그린 카테고리', '그린 전화타로', '그린 전화사주', '그린 전화신점'] };
const on = new Set(); let picked = []; let draft = null;
$('.theme-popup-insert').onclick = () => { $('#m').style.display = 'block'; };
$('.close').onclick = () => { $('#m').style.display = 'none'; };
$('#popBngType').onchange = (e) => { $('#locs').innerHTML = (LOCS[e.target.value] || []).map((t) => '<label><input type="checkbox" data-text="' + t + '"' + (on.has(t) ? ' checked' : '') + '>' + t + '</label>').join('');
  $('#locs').querySelectorAll('input').forEach((box) => { box.onchange = () => { if (box.checked) on.add(box.dataset.text); else on.delete(box.dataset.text); $('#tags').innerHTML = [...on].map((t) => '<span class="tag">' + t + ' ⓧ</span>').join(''); }; }); };
window.callee_search = () => { const q = $('.search_callee_nick').value.trim(); const kind = $('.search_callee_category_1').value; $('#res').innerHTML = '';
  setTimeout(() => { PEOPLE.filter((p) => kind === 'call' && q && p.includes(q)).forEach((p) => { const item = document.createElement('div'); item.className = 'search_callee_item' + (picked.includes(p) ? ' active' : ''); item.textContent = p;
    item.onclick = () => { if (picked.includes(p)) picked = picked.filter((x) => x !== p); else picked.push(p); item.classList.toggle('active'); }; $('#res').appendChild(item); }); }, 60); };
$('#modalSubmit').onclick = async () => {
  if (!draft) {
    if (!$('#bn_name').value || !$('#bn_file').files.length || !on.size || !$('#bn_startdate').value) { alert('필수 항목을 확인해 주세요.'); return; }
    draft = { title: $('#bn_name').value, image: $('#bn_file').files[0].name, locs: [...on], sort: document.querySelector('input[name=bn_sort]:checked').value, start: $('#bn_startdate').value, end: $('#bn_enddate').value };
    await fetch('/step1', { method: 'POST', body: JSON.stringify(draft) });
    $('#step1').style.display = 'none'; $('#step2').style.display = 'block'; return;
  }
  if (!confirm('등록하시겠습니까?')) return;
  await fetch('/save', { method: 'POST', body: JSON.stringify({ ...draft, people: picked }) });
  alert('등록되었습니다.'); location.reload();
};
</script>`;

async function fixture(t, { drop = '' } = {}) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  // 지난 회차에 같은 제목으로 올린 배너가 목록에 있어도(기간이 다름) 이번 회차 등록을 막지 않아야 한다
  const banners = [{ title: '전체 제목', start: '2026-11-01', end: '2026-11-29', locs: ['퍼플 전화상담'] }], saved = [], drafts = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') { let body = ''; for await (const part of req) body += part; const item = JSON.parse(body);
      if (req.url === '/step1') drafts.push(item.title); else { saved.push(item); if (item.title !== drop) banners.unshift(item); }
      res.end('ok'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(pageHtml(banners));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  const page = await browser.newPage();
  const dialogs = []; let accept = false;
  page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message() }); if (dialog.type() === 'alert' || accept) await dialog.accept(); else await dialog.dismiss(); });
  const hooks = { beforeSubmit: () => { accept = true; }, afterSubmit: () => { accept = false; }, dialogs: () => dialogs.splice(0) };
  const dir = mkdtempSync(join(tmpdir(), 'office-subject-img-'));
  for (const name of Object.values(IMAGES)) writeFileSync(join(dir, name), `image:${name}`);
  t.after(async () => { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const KEYWORDS = { 전체: ['전화상담', '카테고리'], 타로: ['전화타로'], 사주: ['전화사주'], 신점: ['전화신점'] };
  // 화면 절차만 보는 확정 입력값. people: { 전체: ['가람'], 타로: […] } — 없는 종류는 건너뜀으로 둔다
  const payload = (people = { 전체: ['가람', '나리'], 타로: ['다온', '사랑해'] }) => ({ driver: SUBJECT_BANNER_DRIVER, version: 1, startDate: '2026-11-30', endDate: '2026-12-06',
    banners: Object.keys(IMAGES).map((kind, i) => ({ kind, title: people[kind] ? `${kind} 제목` : '', status: people[kind] ? '등록 대상' : '건너뜀', reasons: people[kind] ? [] : ['제목과 상담사 명단이 비어 있습니다.'],
      image: { name: IMAGES[kind] }, imagePath: join(dir, IMAGES[kind]), counselors: (people[kind] || []).map((name, k) => ({ name, cell: `${'BCDE'[i]}${k + 3}` })),
      locations: [['call', '퍼플'], ['greencall', '그린']].flatMap(([group, color]) => KEYWORDS[kind].map((keyword) => ({ group, color, keyword }))) })) });
  return { page, url: `http://127.0.0.1:${server.address().port}/management/theme`, saved, drafts, banners, hooks, payload };
}

test('등록 절차(견본 화면): 시험 입력은 제출하지 않고, 실제 등록은 배너마다 1차 제출 → 상담사 선택 → 최종 제출 뒤 목록 반영을 확인한다', async (t) => {
  const fx = await fixture(t); if (!fx) return;
  const dry = await registerSubjectBanners(fx.page, { ...fx.payload(), dryRun: true }, { url: fx.url, hooks: fx.hooks });
  assert.equal(dry.dryRun, true); assert.equal(dry.count, 2); assert.deepEqual([fx.drafts.length, fx.saved.length], [0, 0]);
  assert.deepEqual(dry.results[0].locations, ['퍼플 전화상담', '퍼플 카테고리', '그린 전화상담', '그린 카테고리']);
  // 같은 말이 든 체크 항목이 여럿이면 첫 항목을 고르고 그 사실을 알린다
  assert.match(dry.results[1].ambiguous[0], /퍼플 전화타로\(같은 말이 든 다른 항목: 퍼플 전화타로 추천\)/);
  assert.match(subjectSummary(fx.payload(), dry), /시험 입력 완료\(제출하지 않음\): 주제배너 2건.*상담사 검색은 1차 제출 뒤에 나오는 화면이라/);
  const progress = [];
  const done = await registerSubjectBanners(fx.page, fx.payload(), { url: fx.url, hooks: { ...fx.hooks, progress: (titles) => progress.push(titles.length) } });
  assert.deepEqual(done.registered, ['전체 제목', '타로 제목']); assert.deepEqual(progress, [1, 2]);
  assert.deepEqual(fx.saved[0], { title: '전체 제목', image: '01.전체.png', locs: ['퍼플 전화상담', '퍼플 카테고리', '그린 전화상담', '그린 카테고리'], sort: '0', start: '2026-11-30', end: '2026-12-06', people: ['[퍼플 1단계] 가람', '[그린 2단계] 나리'] });
  assert.deepEqual([fx.saved[1].image, fx.saved[1].locs, fx.saved[1].people], ['02.타로.png', ['퍼플 전화타로', '그린 전화타로'], ['[퍼플 4단계] 다온', '[그린 1단계] 사랑해']]);
  assert.ok(done.dialogs.some((d) => d.message === '등록되었습니다.'));
  const summary = subjectSummary(fx.payload(), done);
  assert.match(summary, /등록 완료, 주제배너 목록에서 제목·노출 기간 반영 확인: 2건/); assert.match(summary, /등록 대상이 아니었던 배너: 사주\(건너뜀/);
  // 다시 실행: 앞선 실행이 등록한 배너는 건너뛰고, 그렇지 않은데 같은 제목이 목록에 있으면 그 배너만 보류하고 새로 만들지 않는다
  const again = await registerSubjectBanners(fx.page, fx.payload(), { url: fx.url, done: ['전체 제목', '타로 제목'], hooks: fx.hooks });
  assert.deepEqual([again.registered, again.skipped], [[], ['전체 제목', '타로 제목']]);
  await assert.rejects(registerSubjectBanners(fx.page, fx.payload({ 전체: ['가람'], 신점: ['나리'] }), { url: fx.url, hooks: fx.hooks }),
    (error) => error instanceof BannerError && !error.submitted && /2건 가운데 1건을 끝내지 못했습니다/.test(error.message) && /전체 "전체 제목": 확인 필요 — 같은 제목·같은 기간\(2026-11-30 ~ 2026-12-06\)의 배너가 이미 목록에 있어/.test(error.message) && /신점 "신점 제목": 등록 완료/.test(error.message));
  assert.deepEqual(fx.saved.map((s) => s.title), ['전체 제목', '타로 제목', '신점 제목']);
});

test('등록 절차(견본 화면): 한 배너가 상담사에서 멈춰도 다른 배너는 등록하고, 멈춘 배너는 확인 필요로 알린다', async (t) => {
  const fx = await fixture(t, { drop: '사주 제목' }); if (!fx) return;
  // 타로의 상담사를 못 찾으면: 전체는 등록, 타로는 1차 제출 뒤라 확인 필요(불확실), 최종 제출은 하지 않는다
  await assert.rejects(registerSubjectBanners(fx.page, fx.payload({ 전체: ['가람'], 타로: ['없는이름', '나리', '모르는이름'] }), { url: fx.url, hooks: fx.hooks }),
    (error) => error instanceof BannerError && error.submitted && !error.details.pending && /전체 "전체 제목": 등록 완료/.test(error.message)
      && /타로 "타로 제목": 확인 필요 — \[상담사 선택\] 정확히 일치하는 검색 결과가 없는 상담사 2명: "없는이름"\(엑셀 C3, 검색 결과: 없음\), "모르는이름"\(엑셀 C5, 검색 결과: 없음\). 나머지 1명은 찾아서 선택했습니다.*최종 제출은 누르지 않았습니다.*일부만 만들어져 있을 수 있습니다/.test(error.message));
  assert.deepEqual([fx.saved.map((s) => s.title), fx.drafts], [['전체 제목'], ['전체 제목', '타로 제목']]);
  // 동명이인: 고르지 못하면 후보를 보여 주며 멈추고, 대표가 답했으면 그 사람을 골라 기억한다
  let asked = null;
  await assert.rejects(registerSubjectBanners(fx.page, fx.payload({ 신점: ['사랑'] }), { url: fx.url, hooks: fx.hooks }),
    (error) => { asked = error.details?.twins; return error.submitted && /예명이 같은 상담사가 여럿이라 고르지 못했습니다: 사랑\(엑셀 E3\) → 1\) \[퍼플 0단계\] 사랑\s+2\) \[그린 3단계\] 사랑/.test(error.message); });
  assert.deepEqual(asked, { 사랑: ['[퍼플 0단계] 사랑', '[그린 3단계] 사랑'] });
  const remembered = [];
  const answered = await registerSubjectBanners(fx.page, fx.payload({ 신점: ['사랑', '사랑해'] }), { url: fx.url, twins: { answers: ['사랑은 그린 3단계'], asked }, hooks: { ...fx.hooks, remember: (name, selected) => remembered.push([name, selected]) } });
  assert.deepEqual(answered.registered, ['신점 제목']); assert.deepEqual(fx.saved.at(-1).people, ['[그린 3단계] 사랑', '[그린 1단계] 사랑해']); assert.deepEqual(remembered, [['사랑', '[그린 3단계] 사랑']]);
  // 최종 제출 뒤 목록에 나타나지 않으면 불확실로 알리고 다음 실행이 이어받을 제목을 남긴다
  await assert.rejects(registerSubjectBanners(fx.page, fx.payload({ 사주: ['다온'] }), { url: fx.url, hooks: fx.hooks }),
    (error) => error.submitted && error.details.pending === '사주 제목' && /최종 제출을 눌렀지만 주제배너 목록에서 "사주 제목"\(2026-11-30 ~ 2026-12-06\)을\(를\) 찾지 못했습니다. 화면 알림: 등록하시겠습니까\? \/ 등록되었습니다\./.test(error.message));
});

test('등록 전 확인(자동 조회): AI 없이 확정 입력값과 확인표를 쓰고 등록 대상 건수를 알린다', async () => {
  const ws = workspace({ columns: { 타로: ['연말 타로 특집', '가람', '나리'] } });
  try {
    const output = join(ws.root, 'outputs', 't', 'ads', 'ads-5-주제배너-확정입력.json');
    const { summary } = await SITE_COLLECTORS[SUBJECT_INPUT].run({ root: ws.root, output, ...ws.options });
    assert.match(summary, /^\[주제배너 등록 전 확인\]\n/); assert.match(summary, /결과: 등록 가능\(등록 대상 1건\)$/);
    assert.equal(readFileSync(output.replace(/\.json$/, '-확인표.md'), 'utf8'), `${summary}\n`);
    assert.equal((await checkSubjectPayload(ws.root, JSON.parse(readFileSync(output, 'utf8')), ws.options)).banners.length, 4, '등록 절차의 입력 확인을 그대로 통과한다');
    await SITE_COLLECTORS[SUBJECT_INPUT_DRY].run({ root: ws.root, output, ...ws.options });
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).dryRun, true);
  } finally { ws.cleanup(); }
  const empty = workspace();
  try {
    await assert.rejects(SITE_COLLECTORS[SUBJECT_INPUT].run({ root: empty.root, output: join(empty.root, 'outputs', 't', 'ads', 'x.json'), ...empty.options }),
      (error) => error instanceof BannerError && /주제배너: 등록할 수 없는 문제가/.test(error.message));
  } finally { empty.cleanup(); }
});
