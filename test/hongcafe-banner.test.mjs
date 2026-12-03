// 진짜사진 배너 등록: 기간 계산·입력 검증(파일만)과, 관리자 화면을 본뜬 견본 페이지에서의 등록 절차(브라우저)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, parseBannerPeriod, pickTwin, siteCollectorOf, siteDriverMark, siteDriverOf } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS } from '../lib/hongcafe-drivers.mjs';
import { REAL_PHOTO_DRIVER, REAL_PHOTO_INPUT, REAL_PHOTO_INPUT_DRY, checkRealPhotoPayload, formMismatches, readRealPhotoInputs, realPhotoPreview, registerRealPhotoBanner, rowMatches } from '../lib/hongcafe-banner.mjs';

const today = '2026-11-25';
function workspace({ period = '11.30 ~ 12.6', names = ['사랑', '메티스'], images = ['진짜사진_메티스.png', '진짜사진_사랑.png'], hints = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-banner-'));
  const dir = join(root, '보관함', '광고등록', '진짜사진배너');
  mkdirSync(join(dir, 'real_photo_images'), { recursive: true });
  writeFileSync(join(dir, 'real_photo_banner_list.xlsx'), 'stub');
  for (const name of images) writeFileSync(join(dir, 'real_photo_images', name), `image:${name}`);
  const rows = [['', '', ''], [period, '제목 칸', ''], ...names.map((n) => ['', n, hints[n] || ''])];
  return { root, options: { today, loadExcel: async () => rows }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('기간: 연도가 없으면 오늘과 가까운 해, 연말을 넘기면 종료일은 다음 해', () => {
  assert.deepEqual(parseBannerPeriod('11.30 ~ 12.6', { today }), { startDate: '2026-11-30', endDate: '2026-12-06', yearAssumed: true, days: 7 });
  assert.equal(parseBannerPeriod('12.28~1.3', { today: '2026-12-20' }).endDate, '2027-01-03');
  assert.equal(parseBannerPeriod('12.28~1.3', { today: '2027-01-02' }).startDate, '2026-12-28');
  assert.equal(parseBannerPeriod('1.4~1.10', { today: '2026-12-29' }).startDate, '2027-01-04');
  assert.deepEqual(parseBannerPeriod('2027.1.4 ~ 1.10', { today }), { startDate: '2027-01-04', endDate: '2027-01-10', yearAssumed: false, days: 7 });
  for (const bad of ['', '11.30', '13.1~13.5', '2.30~3.1', '11.30~~12.6']) assert.throws(() => parseBannerPeriod(bad, { today }), BannerError, bad);
});

test('입력 검증: 정상 입력은 확정 입력값을 만들고 이미지는 파일 이름 순서', async () => {
  const ws = workspace();
  try {
    const { payload, errors, warnings } = await readRealPhotoInputs(ws.root, ws.options);
    assert.deepEqual(errors, []); assert.deepEqual(warnings, []);
    assert.equal(payload.driver, REAL_PHOTO_DRIVER);
    assert.equal(payload.title, '11.30 ~ 12.6 진짜사진 진짜상담 배너');
    assert.deepEqual([payload.startDate, payload.startTime, payload.endDate, payload.endTime], ['2026-11-30', '00:00:01', '2026-12-06', '23:59:59']);
    assert.deepEqual(payload.counselors.map((c) => [c.name, c.cell]), [['사랑', 'B3'], ['메티스', 'B4']]);
    assert.deepEqual(payload.images.map((i) => i.name), ['진짜사진_메티스.png', '진짜사진_사랑.png']);
    assert.equal(payload.locations.length, 4);
    assert.match(realPhotoPreview({ payload, errors, warnings }), /2026년 시작으로 봤습니다/);
  } finally { ws.cleanup(); }
});

test('입력 검증: 파일 누락·수량 초과·예명 중복·기간 오류·이미지가 빠진 상담사는 등록 불가, 남는 이미지는 확인할 점', async () => {
  const many = Array.from({ length: 21 }, (_, i) => `상담사${i}`);
  const cases = [
    [{ names: many }, /최대 20명/], [{ images: Array.from({ length: 21 }, (_, i) => `${String(i).padStart(2, '0')}.png`) }, /최대 20장/],
    [{ names: ['사랑', '사 랑'] }, /두 번 있습니다/], [{ period: '11.30' }, /기간 형식/], [{ names: [] }, /예명이 없습니다/], [{ images: [] }, /이미지가 없습니다/],
  ];
  for (const [input, expected] of cases) {
    const ws = workspace(input);
    try { const { errors } = await readRealPhotoInputs(ws.root, ws.options); assert.ok(errors.some((e) => expected.test(e)), `${expected}: ${errors.join(' | ')}`); } finally { ws.cleanup(); }
  }
  // 이미지가 일부만 빠져도 등록하지 않고 빠진 상담사를 엑셀 위치와 함께 알린다
  const ws = workspace({ names: ['사랑', '메티스', '보리', '다온'] });
  try {
    const result = await readRealPhotoInputs(ws.root, ws.options);
    assert.deepEqual(result.errors, ['이미지가 빠진 상담사가 2명 있습니다: 보리(엑셀 B5), 다온(엑셀 B6). 보관함/광고등록/진짜사진배너/real_photo_images 에 파일 이름에 예명이 든 이미지를 넣어 주세요.']);
    assert.match(realPhotoPreview(result), /등록할 수 없는 문제:\n- 이미지가 빠진 상담사가 2명/);
    await assert.rejects(checkRealPhotoPayload(ws.root, { ...result.payload, errors: result.errors }, ws.options), /사전 확인에서 등록할 수 없는 문제가 나왔습니다: 이미지가 빠진 상담사가 2명/);
  } finally { ws.cleanup(); }
  // 이름은 모두 맞는데 장수가 모자라도(한 파일에 두 이름) 등록하지 않는다
  const shared = workspace({ names: ['사랑', '메티스'], images: ['사랑_메티스.png'] });
  try { assert.ok((await readRealPhotoInputs(shared.root, shared.options)).errors.some((e) => /이미지가 1장으로 상담사 2명보다 적습니다/.test(e))); } finally { shared.cleanup(); }
  // 명단에 없는 이름의 이미지가 남으면 등록은 막지 않고 확인할 점으로 알린다
  const extra = workspace({ images: ['진짜사진_메티스.png', '진짜사진_사랑.png', '진짜사진_보리.png'] });
  try { const { errors, warnings } = await readRealPhotoInputs(extra.root, extra.options); assert.deepEqual(errors, []); assert.ok(warnings.some((w) => /수가 다릅니다/.test(w)) && warnings.some((w) => /명단에 없는 이름의 이미지 파일: 진짜사진_보리\.png/.test(w))); } finally { extra.cleanup(); }
  // 같은 예명도 구분 글자(C열)가 다르면 다른 사람이다
  const twins = workspace({ names: ['사랑', '사랑 '], hints: { 사랑: '그린 3단계' } });
  try { assert.deepEqual((await readRealPhotoInputs(twins.root, twins.options)).errors, []); } finally { twins.cleanup(); }
});

test('확정 입력값: 사전 확인 뒤 이미지가 바뀌면 등록하지 않는다', async () => {
  const ws = workspace();
  try {
    const { payload } = await readRealPhotoInputs(ws.root, ws.options);
    const checked = await checkRealPhotoPayload(ws.root, { ...payload, dryRun: true }, ws.options);
    assert.equal(checked.dryRun, true); assert.equal(checked.imagePaths.length, 2);
    writeFileSync(join(ws.root, '보관함', '광고등록', '진짜사진배너', 'real_photo_images', '진짜사진_사랑.png'), 'changed');
    await assert.rejects(checkRealPhotoPayload(ws.root, payload, ws.options), /사전 확인 뒤에 엑셀이나 이미지가 바뀌었습니다/);
    await assert.rejects(checkRealPhotoPayload(ws.root, { driver: 'other' }, ws.options), /확정 입력값 파일이 아닙니다/);
  } finally { ws.cleanup(); }
});

test('대조: 목록 줄과 화면 값의 차이를 찾는다', () => {
  const payload = { title: 'T 배너', bannerType: '캠페인', link: '/campaign/realauth', startDate: '2026-11-30', startTime: '00:00:01', endDate: '2026-12-06', endTime: '23:59:59',
    locations: ['전화상담 메인 퍼플', '채팅상담 메인 퍼플'], images: [{}, {}], counselors: [{ name: '사랑' }, { name: '메티스' }] };
  assert.deepEqual(rowMatches({ text: 'T 배너 캠페인 전화상담 메인 퍼플 채팅상담 메인 퍼플 /campaign/realauth 2026-11-30 00:00:01 ~ 2026-12-06 23:59:59' }, payload), []);
  assert.deepEqual(rowMatches({ text: 'T 배너 전화상담 메인 퍼플 /campaign/realauth 2026-11-30 00:00:00 ~ 2026-12-06 23:59:59' }, payload), ['시작 2026-11-30 00:00:01', '노출 위치 채팅상담 메인 퍼플']);
  const form = { name: 'T 배너', type: '캠페인', link: '/campaign/realauth', dates: ['2026-11-30', '2026-12-06'], times: ['00:00:01', '23:59:59'], locations: { '전화상담 메인 퍼플': true, '채팅상담 메인 퍼플': true }, imageCount: 2, counselorCount: 2, selected: ['사랑 [타로]', '메티스 [신점]'] };
  assert.deepEqual(formMismatches(form, payload), []);
  assert.equal(formMismatches({ ...form, times: ['00:00:00', '23:59:59'], imageCount: 1, selected: ['사랑 [타로]'], counselorCount: 1 }, payload).length, 4);
  assert.equal(siteDriverOf(`${siteDriverMark(REAL_PHOTO_DRIVER)}\n설명`), REAL_PHOTO_DRIVER); assert.equal(siteDriverOf('일반 지침'), '');
});

// ── 견본 관리자 화면(예전 실행기가 다루던 구조를 본뜸) ─────────────────────────────────
const COUNSELORS = ['사랑 [퍼플 타로]', '사랑 [그린 3단계]', '메티스 [그린 신점]', '사랑해 [퍼플 사주]'];
const pageHtml = (banners) => `<!doctype html><meta charset="utf-8"><title>Athena</title>
<button id="add">배너추가</button>
<table><tbody>${banners.map((b, i) => `<tr><td>${banners.length - i}</td><td>${b.name}</td><td>캠페인</td><td>${b.locations.map((l) => `<span>${l}</span>`).join(' ')}</td><td>${b.link}</td><td>${b.start}<br>~<br>${b.end}</td><td><button>삭제</button></td></tr>`).join('')}</tbody></table>
<div class="modal-content" id="modal" style="display:none"><button class="close" data-dismiss="modal">×</button>
<a href="#" id="tab-normal">일반</a> <a href="#" id="tab-campaign">캠페인</a>
<form id="form" onsubmit="return false" style="display:none">
<input id="bn_name" type="text"><select id="kind"><option value="normal">일반</option><option value="campaign">캠페인</option></select>
${['전화상담 메인 퍼플', '채팅상담 메인 퍼플', '전화상담 메인 그린', '채팅상담 메인 그린', '이벤트 메인'].map((l) => `<label class="btn">${l}</label>`).join('')}
<input type="file" id="files" multiple style="display:none"><div id="count">현재 이미지: 0 / 20</div>
<input type="text" id="bn_link" placeholder="링크 URL">
<input type="text" class="d" value="2026-11-25"><input type="text" class="t" value="00:00:00"><input type="text" class="d" value="2026-11-25"><input type="text" class="t" value="00:00:00">
<div><input type="text" id="search" placeholder="상담사 닉네임 검색"><div id="results" style="display:none"></div></div>
<div id="chosen-title">선택된 상담사 (0/20)</div><div id="chosen">선택된 상담사가 없습니다.</div>
</form><div class="modal-footer"><button type="button">Close</button> <button type="button" id="save">Submit</button></div></div>
<script>
const $ = (s) => document.querySelector(s); const chosen = []; let images = 0;
$('#add').onclick = () => { $('#modal').style.display = 'block'; };
$('#tab-campaign').onclick = (e) => { e.preventDefault(); $('#form').style.display = 'block'; };
document.querySelector('.close').onclick = () => { $('#modal').style.display = 'none'; };
document.querySelectorAll('label.btn').forEach((l) => { l.onclick = () => l.classList.toggle('active'); });
$('#files').onchange = (e) => { images += e.target.files.length; $('#count').textContent = '현재 이미지: ' + images + ' / 20'; };
const draw = () => { $('#chosen-title').textContent = '선택된 상담사 (' + chosen.length + '/20)'; $('#chosen').innerHTML = chosen.length ? chosen.map((c) => '<span class="tag">' + c + '</span>').join('') : '선택된 상담사가 없습니다.'; };
$('#search').onkeyup = () => { const q = $('#search').value.trim(); const hits = ${JSON.stringify(COUNSELORS)}.filter((c) => q && c.includes(q)); const box = $('#results'); box.style.display = hits.length ? 'block' : 'none';
  box.innerHTML = hits.map((c) => '<div class="item">' + c + '</div>').join(''); box.querySelectorAll('.item').forEach((el) => { el.onclick = () => { if (!chosen.includes(el.textContent)) chosen.push(el.textContent); draw(); box.style.display = 'none'; }; }); };
$('#save').onclick = async () => {
  if (!confirm('등록하시겠습니까?')) return;
  const d = [...document.querySelectorAll('.d')].map((e) => e.value), t = [...document.querySelectorAll('.t')].map((e) => e.value);
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(d[0]) || !/^\\d{4}-\\d{2}-\\d{2}$/.test(d[1])) { alert('노출 일정을 확인해 주세요.'); return; }
  await fetch('/save', { method: 'POST', body: JSON.stringify({ name: $('#bn_name').value, kind: $('#kind').value, link: $('#bn_link').value, start: d[0] + ' ' + t[0], end: d[1] + ' ' + t[1], images, chosen,
    locations: [...document.querySelectorAll('label.btn.active')].map((l) => l.textContent) }) });
  alert('등록되었습니다.'); location.reload();
};
</script>`;

async function fixture(t, { drop = false } = {}) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  const banners = [{ name: '11.23 ~ 11.29 진짜사진 진짜상담 배너', link: '/campaign/realauth', start: '2026-11-23 00:00:01', end: '2026-11-29 23:59:59', locations: ['전화상담 메인 퍼플'] }];
  const saved = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') { let body = ''; for await (const part of req) body += part; const item = JSON.parse(body); saved.push(item); if (!drop) banners.unshift(item); res.end('ok'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(pageHtml(banners));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  const page = await browser.newPage();
  const dialogs = []; let accept = false;
  page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message() }); if (dialog.type() === 'alert' || accept) await dialog.accept(); else await dialog.dismiss(); });
  const hooks = { beforeSubmit: () => { accept = true; }, afterSubmit: () => { accept = false; }, dialogs: () => dialogs.splice(0) };
  t.after(async () => { await browser.close(); server.close(); });
  return { page, url: `http://127.0.0.1:${server.address().port}/management/banner`, saved, hooks };
}

test('등록 절차(견본 화면): 시험 입력은 저장하지 않고, 실제 등록은 목록에서 반영을 확인하며 같은 이름은 다시 만들지 않는다', async (t) => {
  const fx = await fixture(t); if (!fx) return;
  const ws = workspace({ hints: { 사랑: '그린 3단계' } });
  t.after(ws.cleanup);
  const { payload } = await readRealPhotoInputs(ws.root, ws.options);
  const dry = await registerRealPhotoBanner(fx.page, await checkRealPhotoPayload(ws.root, { ...payload, dryRun: true }, ws.options), { url: fx.url, hooks: fx.hooks });
  assert.equal(dry.dryRun, true); assert.equal(fx.saved.length, 0);
  assert.deepEqual(dry.matched.map((m) => m.selected), ['사랑 [그린 3단계]', '메티스 [그린 신점]']);
  assert.deepEqual([dry.form.imageCount, dry.form.counselorCount, dry.form.dates, dry.form.times], [2, 2, ['2026-11-30', '2026-12-06'], ['00:00:01', '23:59:59']]);
  const checked = await checkRealPhotoPayload(ws.root, payload, ws.options);
  const done = await registerRealPhotoBanner(fx.page, checked, { url: fx.url, hooks: fx.hooks });
  assert.equal(done.dryRun, false); assert.equal(fx.saved.length, 1);
  assert.deepEqual(fx.saved[0], { name: '11.30 ~ 12.6 진짜사진 진짜상담 배너', kind: 'campaign', link: '/campaign/realauth', start: '2026-11-30 00:00:01', end: '2026-12-06 23:59:59', images: 2,
    chosen: ['사랑 [그린 3단계]', '메티스 [그린 신점]'], locations: ['전화상담 메인 퍼플', '채팅상담 메인 퍼플', '전화상담 메인 그린', '채팅상담 메인 그린'] });
  assert.deepEqual(done.dialogs.map((d) => d.message), ['등록하시겠습니까?', '등록되었습니다.']);
  await assert.rejects(registerRealPhotoBanner(fx.page, checked, { url: fx.url, hooks: fx.hooks }), (error) => error instanceof BannerError && !error.submitted && /이미 등록돼 있습니다/.test(error.message));
  assert.equal(fx.saved.length, 1);
});

test('등록 절차(견본 화면): 동명이인을 구분하지 못하면 저장 전에 멈추고, 저장 뒤 목록에 없으면 불확실로 알린다', async (t) => {
  const fx = await fixture(t, { drop: true }); if (!fx) return;
  const twins = workspace();
  t.after(twins.cleanup);
  const first = await readRealPhotoInputs(twins.root, twins.options);
  const firstChecked = await checkRealPhotoPayload(twins.root, { ...first.payload, dryRun: true }, twins.options);
  let asked = null;
  await assert.rejects(registerRealPhotoBanner(fx.page, firstChecked, { url: fx.url, hooks: fx.hooks }),
    (error) => { asked = error.details?.twins; return error instanceof BannerError && !error.submitted && /예명이 같은 상담사/.test(error.message) && /1\) 사랑 \[퍼플 타로\]\s+2\) 사랑 \[그린 3단계\]/.test(error.message); });
  assert.equal(fx.saved.length, 0);
  // 대표가 답하면 그 사람으로 이어 가고(글자·번호 모두), 고른 사람을 기억해 다음에는 묻지 않는다
  const remembered = [];
  const answered = await registerRealPhotoBanner(fx.page, firstChecked, { url: fx.url, twins: { answers: ['진행', '사랑은 그린 3단계야'], asked }, hooks: { ...fx.hooks, remember: (name, selected) => remembered.push([name, selected]) } });
  assert.equal(answered.matched[0].selected, '사랑 [그린 3단계]'); assert.deepEqual(remembered, [['사랑', '사랑 [그린 3단계]']]);
  const numbered = await registerRealPhotoBanner(fx.page, firstChecked, { url: fx.url, twins: { answers: ['1번'], asked }, hooks: fx.hooks });
  assert.equal(numbered.matched[0].selected, '사랑 [퍼플 타로]');
  const again = await registerRealPhotoBanner(fx.page, firstChecked, { url: fx.url, twins: { remembered: { 사랑: '사랑 [그린 3단계]' } }, hooks: fx.hooks });
  assert.equal(again.matched[0].selected, '사랑 [그린 3단계]');
  assert.equal(pickTwin('사랑', ['사랑 [그린 3단계, 정재선]', '사랑 [그린 0단계, 사랑]'], { answers: ['사랑은 정재선'] }).text, '사랑 [그린 3단계, 정재선]');
  assert.equal(pickTwin('사랑', ['사랑 [그린 3단계, 정재선]', '사랑 [그린 0단계, 사랑]'], { answers: ['사랑으로 진행'] }), null);
  assert.equal(pickTwin('사랑', ['사랑 [그린 4단계, 정재선]', '사랑 [그린 0단계, 사랑]'], { remembered: { 사랑: '사랑 [그린 3단계, 정재선]' } }).text, '사랑 [그린 4단계, 정재선]');
  assert.equal(fx.saved.length, 0);
  const ws = workspace({ hints: { 사랑: '그린 3단계' } });
  t.after(ws.cleanup);
  const { payload } = await readRealPhotoInputs(ws.root, ws.options);
  await assert.rejects(registerRealPhotoBanner(fx.page, await checkRealPhotoPayload(ws.root, payload, ws.options), { url: fx.url, hooks: fx.hooks }),
    (error) => error instanceof BannerError && error.submitted && /목록에서 .*찾지 못했습니다/.test(error.message) && /등록되었습니다/.test(error.message));
  assert.equal(fx.saved.length, 1);
});

test('사전 확인(자동 조회): AI 없이 확정 입력값과 확인표를 쓰고, 문제가 있으면 모두 모아 알리고 멈춘다', async () => {
  assert.equal(siteCollectorOf('대표 지시: "x". [자동 조회: hongcafe-real-photo-input-dryrun] 정해진 절차가 읽는다'), REAL_PHOTO_INPUT_DRY);
  const ws = workspace();
  try {
    const output = join(ws.root, 'outputs', 't', 'ads', 'ads-3-진짜사진배너-확정입력.json');
    const { summary } = await SITE_COLLECTORS[REAL_PHOTO_INPUT].run({ root: ws.root, output, ...ws.options });
    assert.match(summary, /^\[진짜사진 배너 사전 확인\]\n/); assert.match(summary, /결과: 등록 가능$/);
    assert.equal(readFileSync(output.replace(/\.json$/, '-확인표.md'), 'utf8'), `${summary}\n`);
    const payload = JSON.parse(readFileSync(output, 'utf8'));
    assert.deepEqual([payload.dryRun, payload.errors], [false, []]);
    assert.equal((await checkRealPhotoPayload(ws.root, payload, ws.options)).counselors.length, 2, '등록 절차의 입력 확인을 그대로 통과한다');
    await SITE_COLLECTORS[REAL_PHOTO_INPUT_DRY].run({ root: ws.root, output, ...ws.options });
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).dryRun, true);
  } finally { ws.cleanup(); }
  const bad = workspace({ period: '' });
  try {
    const output = join(bad.root, 'outputs', 't', 'ads', 'x.json');
    await assert.rejects(SITE_COLLECTORS[REAL_PHOTO_INPUT].run({ root: bad.root, output, ...bad.options }), (error) => error instanceof BannerError && error.step === '등록 전 확인'
      && /진짜사진 배너: 등록할 수 없는 문제가 \d+건 있습니다: .*엑셀·이미지를 고쳐 저장한 뒤 다시 지시해 주세요/.test(error.message));
    assert.match(readFileSync(output.replace(/\.json$/, '-확인표.md'), 'utf8'), /결과: 등록할 수 없습니다/);
  } finally { bad.cleanup(); }
});

test('입력 검증: 배너명이 관리자 화면이 받는 30자를 넘으면 등록하지 않는다(잘려 저장되면 반영을 확인하지 못한다)', async () => {
  const long = workspace({ period: '2027.12.20 ~ 2027.12.26' });
  try { assert.ok((await readRealPhotoInputs(long.root, long.options)).errors.some((e) => /36자입니다. 관리자 화면은 30자까지만/.test(e))); } finally { long.cleanup(); }
  const turn = workspace({ period: '12.28 ~ 1.3' });
  try { assert.deepEqual((await readRealPhotoInputs(turn.root, { ...turn.options, today: '2026-12-20' })).errors, []); } finally { turn.cleanup(); }
});
