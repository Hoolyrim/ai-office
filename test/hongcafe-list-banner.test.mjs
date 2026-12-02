// 리스트배너 등록: 선정 시트 이력 → 확정 입력값(파일·시트만)과, 관리자 화면을 본뜬 견본 페이지에서의 등록 절차(브라우저)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteCollectorOf, siteDriverFor } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS, SITE_DRIVER_RUNNERS } from '../lib/hongcafe-drivers.mjs';
import { HISTORY_HEADER } from '../lib/hongcafe-list.mjs';
import { LIST_BANNER_DRIVER, LIST_BANNER_INPUT, LIST_BANNER_INPUT_DRY, checkListBannerPayload, listBannerLimit, listBannerPreview, listBannerSummary, listBannerTitle, readListBannerInputs, registerListBanners, runListBannerInput } from '../lib/hongcafe-list-banner.mjs';

const today = '2026-12-02';
const WEEK = '2026-12-14~2026-12-20';
const CONFIG = { quota: 2, nurture: [{ part: '1파트', id: 'sheet-1', gid: '11' }], record: { id: 'sheet-0', tabs: { history: '31', titles: '32', notes: '33' } } };
// 이력 탭의 한 줄
const line = (segment, code, nick, title, { week = WEEK, phase = '잔여 배정', registered = '' } = {}) => {
  const row = { 주차: week, 구간: segment, '상담사 코드': code, 예명: nick, 타이틀: title, '배정 단계': phase, '등록 결과': registered, 기록일: today };
  return HISTORY_HEADER.map((column) => row[column] || '');
};
const HISTORY = () => [HISTORY_HEADER,
  line('그린-전화-타로', 'CE-1', '가람', '속마음을 차분히 풀어 주는 타로'), line('그린-전화-타로', 'CE-2', '나리', '오래 쌓은 경험으로 길을 짚는 타로'),
  line('퍼플-채팅-사주', 'CE-3', '도완', '흐름을 차분히 읽어 주는 사주'), line('퍼플-채팅-사주', 'CE-4', '연두', '=막힌 고민에 실마리를', { phase: '전화 보충' }),
  line('그린-전화-사주', 'CE-5', '끝난', '이미 올린 사주', { registered: '등록 완료 2026-12-01' }), line('그린-전화-사주', 'CE-6', '끝난2', '이미 올린 사주 둘', { registered: '등록 완료 2026-12-01' }),
  line('퍼플-전화-신점', 'CE-7', '빈칸', ''), line('퍼플-전화-신점', 'CE-8', '하나', '맑은 공수로 길을 여는 신점'),
];
function workspace(t, tabs = { 'sheet-0/31': HISTORY() }) {
  const root = mkdtempSync(join(tmpdir(), 'office-list-banner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '보관함', '광고등록', '리스트배너');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '설정.json'), JSON.stringify(CONFIG));
  const writes = [];
  const aside = { sheetCsv: async (id, gid) => tabs[`${id}/${gid}`] || [], sheetWrite: async (id, gid, matrix) => { writes.push(`${id}/${gid}`); tabs[`${id}/${gid}`] = matrix; } };
  return { root, aside, tabs, writes };
}
const byStatus = (payload) => Object.fromEntries(['등록 대상', '건너뜀', '확인 필요'].map((status) => [status, payload.banners.filter((b) => b.status === status).map((b) => b.segment)]));

test('입력: 이력 탭의 주차 × 구간이 배너 하나가 되고, 등록을 마친 구간은 건너뛰고, 타이틀이 빈 구간은 보류한다', async (t) => {
  const ws = workspace(t);
  assert.equal(siteCollectorOf('대표 지시: "x". [자동 조회: hongcafe-list-banner-input] 읽는다'), LIST_BANNER_INPUT);
  assert.ok(SITE_COLLECTORS[LIST_BANNER_INPUT].run && SITE_COLLECTORS[LIST_BANNER_INPUT_DRY].run && SITE_DRIVER_RUNNERS[LIST_BANNER_DRIVER].register);
  const read = await readListBannerInputs(ws.root, { aside: ws.aside, request: '12.14~12.20 리스트배너 등록해줘', today });
  assert.deepEqual(read.errors, []); assert.deepEqual(read.payload.weeks, [{ start: '2026-12-14', end: '2026-12-20' }]);
  const status = byStatus(read.payload);
  assert.deepEqual(status['등록 대상'], ['그린-전화-타로', '퍼플-채팅-사주']); assert.deepEqual(status.건너뜀, ['그린-전화-사주']);
  assert.equal(status['확인 필요'].length, 9); assert.ok(status['확인 필요'].includes('퍼플-전화-신점'));
  const banner = read.payload.banners.find((b) => b.segment === '퍼플-채팅-사주');
  // 사주 상담사는 타로 카테고리에 올린다. 분류는 채팅상담 퍼플(chat), 노출 위치는 채팅타로 퍼플(tarot)
  assert.deepEqual([banner.title, banner.group, banner.place, banner.placeText], ['12월 14일 퍼플 전 단계 채팅 상담사 (사주 상담사 2명 > 타로 카테고리)', 'chat', 'tarot', '채팅타로 퍼플']);
  assert.deepEqual(banner.counselors[1], { code: 'CE-4', nick: '연두', title: '=막힌 고민에 실마리를', supplement: true });
  assert.equal(listBannerTitle({ start: '2027-01-04' }, { color: '그린', channel: '전화', field: '신점', displayField: '사주' }, 5), '1월 4일 그린 전 단계 전화 상담사 (신점 상담사 5명 > 사주 카테고리)');
  const preview = listBannerPreview(read);
  assert.match(preview, /1개 주차 · 등록 대상 2건 · 건너뜀 1건 · 확인 필요 9건/); assert.match(preview, /\[건너뜀\] 그린-전화-사주: 이미 등록을 마친 구간입니다\(등록 완료 2026-12-01\)/);
  assert.match(preview, /\[확인 필요\] 퍼플-전화-신점 → 전화사주 퍼플.*\n {3}⚠ 타이틀이 비어 있습니다: 빈칸/); assert.match(preview, /연두\(전화 보충\) — =막힌 고민에 실마리를/);

  // 그 주차의 명단이 없으면 등록할 수 없다. 기간을 적지 않으면 다음 주를 본다
  const none = await readListBannerInputs(ws.root, { aside: ws.aside, request: '리스트배너 등록해줘', today });
  assert.match(none.errors[0], /자동선정 이력에 2026-12-07 ~ 2026-12-13 주차의 명단이 없습니다. 먼저 이 주차의 리스트배너를 선정해 주세요/);
  assert.match((await readListBannerInputs(ws.root, { aside: null, request: '', today })).errors[0], /Aside가 필요합니다/);
  // 등록은 한 주차씩만 한다
  assert.match((await readListBannerInputs(ws.root, { aside: ws.aside, request: '12.14~12월 말 리스트배너 등록해줘', today })).errors[0], /한 주차씩만 합니다\(지시한 기간: 3개 주차\).*"12\.14~12\.20 리스트배너 등록해줘"/);
  // "한 개만"이면 앞에서부터 한 건만 등록 대상으로 두고, 확정 입력값 검사도 같은 건수로 다시 읽는다
  assert.deepEqual(['한개만 등록', '1 건만', '하나만 올려줘', '12.14~12.20만 등록', '등록해줘'].map(listBannerLimit), [1, 1, 1, 0, 0]);
  const one = await readListBannerInputs(ws.root, { aside: ws.aside, request: '12.14~12.20 리스트배너 한 개만 등록해줘', today });
  assert.equal(one.payload.limit, 1); assert.deepEqual(byStatus(one.payload)['등록 대상'], ['그린-전화-타로']);
  assert.match(listBannerPreview(one), /\[건너뜀\] 퍼플-채팅-사주: 이번 지시는 1건만 등록합니다/);
  assert.deepEqual(byStatus(await checkListBannerPayload(ws.root, one.payload, { aside: ws.aside, today }))['등록 대상'], ['그린-전화-타로']);

  // 등록 전 확인 단계: 확정 입력값과 확인표를 업무 폴더에 쓴다
  const output = join(ws.root, 'outputs', 'task', 'ads', 'ads-6-리스트배너-확정입력.json');
  const { summary } = await runListBannerInput({ aside: ws.aside, root: ws.root, request: '12.14~12.20 리스트배너 등록해줘', output, today });
  const payload = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(siteDriverFor('', output), LIST_BANNER_DRIVER); assert.equal(payload.dryRun, false); assert.match(summary, /결과: 등록 가능\(등록 대상 2건\)/);
  assert.equal(readFileSync(output.replace('.json', '-확인표.md'), 'utf8').trim(), summary);
  // 확인 뒤 타이틀이 바뀌면 등록하지 않는다. 앞서 등록해 "등록 완료"가 적힌 것은 바뀐 것으로 보지 않는다
  assert.equal((await checkListBannerPayload(ws.root, payload, { aside: ws.aside, today })).banners.length, 12);
  ws.tabs['sheet-0/31'][1][HISTORY_HEADER.indexOf('등록 결과')] = '등록 완료 2026-12-02'; ws.tabs['sheet-0/31'][2][HISTORY_HEADER.indexOf('등록 결과')] = '등록 완료 2026-12-02';
  assert.deepEqual(byStatus(await checkListBannerPayload(ws.root, payload, { aside: ws.aside, today }))['등록 대상'], ['퍼플-채팅-사주']);
  ws.tabs['sheet-0/31'][3][HISTORY_HEADER.indexOf('타이틀')] = '바꾼 타이틀';
  await assert.rejects(checkListBannerPayload(ws.root, payload, { aside: ws.aside, today }), /등록 전 확인 뒤에 선정 시트의 명단이나 타이틀가 바뀌었습니다/);
});

// ── 견본 관리자 화면(/management/CalleeBanner 목록과 /add 등록 화면) ─────────────────────────
// 예명이 같은 상담사(도완)가 둘이고, 연두는 전화 항목만 있다
const PEOPLE = [
  { code: 'CE-1', nick: '가람', items: [['call', 'tarot', '전화타로']] }, { code: 'CE-2', nick: '나리', items: [['call', 'tarot', '전화타로'], ['chat', 'tarot', '채팅타로']] },
  { code: 'CE-9', nick: '도완', items: [['chat', 'saju', '채팅사주']] }, { code: 'CE-3', nick: '도완', items: [['call', 'saju', '전화사주'], ['chat', 'saju', '채팅사주']] },
  { code: 'CE-4', nick: '연두', items: [['call', 'saju', '전화사주']] },
];
const GROUPS = { call: '전화상담 퍼플', greencall: '전화상담 그린', chat: '채팅상담 퍼플', greenchat: '채팅상담 그린' };
const PLACES = { call: ['전화', '퍼플'], greencall: ['전화', '그린'], chat: ['채팅', '퍼플'], greenchat: ['채팅', '그린'] };
const FIELD = { tarot: '타로', saju: '사주', fortune: '신점' };
const listPage = (saved, page) => `<!doctype html><meta charset="utf-8"><title>아테나</title>
<table><thead><tr>${['NO', '그룹명', '노출위치', '상세위치', '상담사수', '노출일정', '삭제'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>
${[...saved].reverse().slice((page - 1) * 20, page * 20).map((b, i) => `<tr><td>${i + 1}</td><td><a href="#" class="bn_info_link">${b.name}</a></td><td>${GROUPS[b.group]}</td><td>${PLACES[b.group][0]}${FIELD[b.place]} ${PLACES[b.group][1]}<br></td><td>${b.codes.length}명</td><td>${b.start} 00:00:00<br>~<br>${b.end} 23:59:59</td><td>삭제</td></tr>`).join('')}
</tbody></table><button class="banner-popup-insert" onclick="location.href='/Management/CalleeBanner/add'">배너추가</button>`;
const addPage = () => `<!doctype html><meta charset="utf-8"><title>아테나</title>
<input type="text" id="bn_name" name="bn_name">
<select id="bn_category_1" name="bn_category_1">${Object.entries(GROUPS).map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}</select>
${Object.keys(GROUPS).map((group) => `<div class="cat2" data-group="${group}" style="display:${group === 'call' ? 'block' : 'none'}"><label><input type="checkbox" name="bn_category_2" value="all"> 전체</label>${Object.entries(FIELD).map(([value, text]) => `<label><input type="checkbox" name="bn_category_2" value="${value}"> ${PLACES[group][0]}${text} ${PLACES[group][1]}</label>`).join('')}</div>`).join('')}
<button type="button" class="banner-popup-insert">상담사 추가</button>
<table id="callee_banner_filter_list"><tbody></tbody></table>
<input type="text" id="bn_start_date" name="bn_start_date"> <input type="text" id="bn_start_time" placeholder="00:00:00">
<input type="text" id="bn_end_date" name="bn_end_date"> <input type="text" id="bn_end_time" placeholder="23:59:59">
<button type="button" onclick="save()">저장</button>
<div id="myModal" style="display:none"><input type="text" id="ce_name"><table id="callee_list_box"><tbody></tbody></table>
<table id="callee_select_list_box"><tbody></tbody></table><button type="button" id="modalSubmit">Submit</button></div>
<script>
const PEOPLE = ${JSON.stringify(PEOPLE)};
document.getElementById('bn_category_1').addEventListener('change', (e) => { for (const div of document.querySelectorAll('.cat2')) div.style.display = div.dataset.group === e.target.value ? 'block' : 'none'; });
document.querySelector('button.banner-popup-insert').addEventListener('click', () => { document.getElementById('myModal').style.display = 'block'; });
function callee_search() {
  const name = document.getElementById('ce_name').value;
  setTimeout(() => {
    document.querySelector('#callee_list_box tbody').innerHTML = PEOPLE.filter((p) => p.nick.includes(name)).flatMap((p) => p.items.map(([c1, c2, item]) =>
      '<tr class="search_callee_items"><td><input type="checkbox" onchange="call_check_item(this)" class="callee_choice_check" data-category1="' + c1 + '" data-category2="' + c2 + '" data-ceitem="' + item + '" data-cenick="' + p.nick + '" value="' + p.code + '"></td><td>' + item + '</td><td>' + p.nick + '</td></tr>')).join('');
  }, 120);
}
function call_check_item(box) {
  if (!box.checked) return;
  document.querySelector('#callee_select_list_box tbody').insertAdjacentHTML('beforeend', '<tr class="chocie_callee_items"><td><input type="checkbox" class="callee_select_choice_check" data-category1="' + box.dataset.category1 + '" value="' + box.value + '"></td><td>' + box.dataset.cenick + '</td></tr>');
}
document.getElementById('modalSubmit').addEventListener('click', () => {
  document.querySelector('#callee_banner_filter_list tbody').innerHTML = [...document.querySelectorAll('#callee_select_list_box .callee_select_choice_check')].map((box) =>
    '<tr><td><input type="text" name="callee_title[]" value=""><input type="hidden" name="ce_code[]" value="' + box.value + '"><input type="hidden" name="category_1[]" value="' + box.dataset.category1 + '"></td></tr>').join('');
  document.getElementById('myModal').style.display = 'none';
});
async function save() {
  if (!confirm('저장하시겠습니까?')) return;
  const values = (name) => [...document.querySelectorAll('[name="' + name + '"]')].map((el) => el.value);
  const place = [...document.querySelectorAll('[name="bn_category_2"]')].filter((el) => el.checked && el.closest('.cat2').style.display !== 'none').map((el) => el.value);
  await fetch('/save', { method: 'POST', body: JSON.stringify({ name: document.getElementById('bn_name').value, group: document.getElementById('bn_category_1').value, place: place.join(','),
    codes: values('ce_code[]'), channels: values('category_1[]'), titles: values('callee_title[]'), start: document.getElementById('bn_start_date').value, end: document.getElementById('bn_end_date').value }) });
  alert('저장되었습니다.');
  location.href = '/management/CalleeBanner';
}
</script>`;

async function adminSite(t) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  const saved = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), path = url.pathname.toLowerCase().replace(/\/$/, '');
    if (path === '/save') { let body = ''; req.on('data', (chunk) => { body += chunk; }); req.on('end', () => { saved.push(JSON.parse(body)); res.end('ok'); }); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(path === '/management/calleebanner/add' ? addPage() : listPage(saved, Number(url.searchParams.get('page') || 1)));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  // 실행기처럼: 알림은 닫고, 확인 창은 저장을 누르는 동안에만 확인한다
  const dialogs = []; let saving = false;
  page.on('dialog', async (dialog) => { const ok = dialog.type() === 'alert' || saving; dialogs.push({ type: dialog.type(), message: dialog.message() }); await (ok ? dialog.accept() : dismiss(dialog)); });
  const dismiss = (dialog) => dialog.dismiss();
  const hooks = { beforeSubmit: () => { saving = true; }, afterSubmit: () => { saving = false; }, dialogs: () => dialogs.splice(0) };
  return { page, saved, hooks, url: `http://127.0.0.1:${server.address().port}/management/CalleeBanner` };
}

test('등록(견본 화면): 시험 입력은 저장하지 않고, 등록은 상담사 코드로 골라 저장·목록 확인 뒤 이력에 등록 결과를 적는다', async (t) => {
  const fx = await adminSite(t); if (!fx) return;
  const ws = workspace(t);
  // 지난 주차의 배너가 목록에 이미 있다(다른 기간이라 겹치지 않는다)
  fx.saved.push({ name: '12월 7일 그린 전 단계 전화 상담사 (타로 상담사 2명 > 신점 카테고리)', group: 'greencall', place: 'fortune', codes: ['a', 'b'], start: '2026-12-07', end: '2026-12-13' });
  const payload = async (extra = {}) => ({ ...(await readListBannerInputs(ws.root, { aside: ws.aside, request: '12.14~12.20', today })).payload, ...extra });
  const options = { url: fx.url, hooks: fx.hooks, aside: ws.aside, root: ws.root, today };

  const dry = await registerListBanners(fx.page, await payload({ dryRun: true }), options);
  assert.deepEqual([dry.dryRun, dry.count, dry.registered, fx.saved.length, ws.writes.length], [true, 2, [], 1, 0]);
  assert.deepEqual(dry.results.map((r) => r.status), ['시험 입력 완료', '시험 입력 완료']);
  assert.match(listBannerSummary(await payload(), dry), /시험 입력 완료\(저장하지 않음\): 리스트배너 2건.*다른 방식 항목으로 넣은 상담사: 연두\(전화사주\).*bn_start_time=빈 칸\(안내 00:00:00\)/);

  const done = await registerListBanners(fx.page, await payload(), options);
  assert.equal(done.registered.length, 2); assert.equal(fx.saved.length, 3);
  const [, taro, saju] = fx.saved;
  assert.deepEqual(taro, { name: '12월 14일 그린 전 단계 전화 상담사 (타로 상담사 2명 > 신점 카테고리)', group: 'greencall', place: 'fortune', codes: ['CE-1', 'CE-2'], channels: ['call', 'call'],
    titles: ['속마음을 차분히 풀어 주는 타로', '오래 쌓은 경험으로 길을 짚는 타로'], start: '2026-12-14', end: '2026-12-20' });
  // 예명이 같은 도완 둘 가운데 코드가 맞는 사람의 채팅 항목, 채팅 항목이 없는 연두는 전화 항목
  assert.deepEqual([saju.group, saju.place, saju.codes, saju.channels, saju.titles[1]], ['chat', 'tarot', ['CE-3', 'CE-4'], ['chat', 'call'], '=막힌 고민에 실마리를']);
  assert.deepEqual(done.dialogs.map((d) => d.type), ['confirm', 'alert', 'confirm', 'alert']);
  // 이력 탭: 등록한 두 구간의 네 줄에만 등록 결과를 적고, 수식처럼 보이는 글자는 그대로 지킨다
  assert.deepEqual(ws.writes, ['sheet-0/31']); assert.equal(done.sheetNote, '선정 시트 이력에 등록 결과 4줄을 적었습니다.');
  const result = HISTORY_HEADER.indexOf('등록 결과'), written = ws.tabs['sheet-0/31'];
  assert.deepEqual(written.slice(1).map((row) => row[result]), ['등록 완료 2026-12-02', '등록 완료 2026-12-02', '등록 완료 2026-12-02', '등록 완료 2026-12-02', '등록 완료 2026-12-01', '등록 완료 2026-12-01', '', '']);
  assert.equal(written[4][HISTORY_HEADER.indexOf('타이틀')], ' =막힌 고민에 실마리를');
  assert.match(listBannerSummary(await payload(), done), /등록 완료, 리스트배너 목록에서 그룹명·노출 기간·위치 반영 확인: 2건.*등록 결과 4줄/);
  // 다음 확인에서는 등록을 마친 구간이 건너뜀이 된다
  assert.deepEqual(byStatus(await payload()).건너뜀, ['그린-전화-타로', '그린-전화-사주', '퍼플-채팅-사주']);
});

test('등록(견본 화면): 같은 기간·같은 위치의 배너가 이미 있으면 새로 만들지 않고, 못 찾은 상담사가 있는 배너만 저장하지 않는다', async (t) => {
  const fx = await adminSite(t); if (!fx) return;
  const history = [HISTORY_HEADER,
    line('그린-전화-타로', 'CE-1', '가람', '속마음을 차분히 풀어 주는 타로'), line('그린-전화-타로', 'CE-404', '없는이', '찾을 수 없는 타로'),
    line('퍼플-전화-타로', 'CE-2', '나리', '오래 쌓은 경험으로 길을 짚는 타로'), line('퍼플-전화-타로', 'CE-1', '가람', '속마음을 차분히 풀어 주는 타로'),
    line('퍼플-채팅-사주', 'CE-3', '도완', '흐름을 차분히 읽어 주는 사주'), line('퍼플-채팅-사주', 'CE-4', '연두', '막힌 고민에 실마리를')];
  const ws = workspace(t, { 'sheet-0/31': history });
  // 사람이 다른 제목으로 먼저 올려 둔 배너(같은 기간, 채팅타로 퍼플)
  fx.saved.push({ name: '12월 14일 퍼플 1-2단계 채팅 상담사 (사주 상담사 5명 > 타로 카테고리)', group: 'chat', place: 'tarot', codes: ['a', 'b'], start: '2026-12-14', end: '2026-12-20' });
  const { payload } = await readListBannerInputs(ws.root, { aside: ws.aside, request: '12.14~12.20', today });
  const run = () => registerListBanners(fx.page, payload, { url: fx.url, hooks: fx.hooks, aside: ws.aside, root: ws.root, today });
  let error;
  await assert.rejects(run(), (thrown) => { error = thrown; return thrown instanceof BannerError; });
  assert.match(error.message, /리스트배너 3건 가운데 2건을 끝내지 못했습니다\(등록 완료 1건\)/);
  assert.match(error.message, /퍼플-채팅-사주: 확인 필요 — 같은 기간\(2026-12-14 ~ 2026-12-20\)·같은 위치\(채팅타로 퍼플\)의 배너가 이미 목록에 있어 새로 만들지 않았습니다: "12월 14일 퍼플 1-2단계/);
  assert.match(error.message, /그린-전화-타로: 실패 — \[상담사 선택\] 검색 결과에서 찾지 못한 상담사 1명: 없는이\(CE-404, 검색 결과: 없음\)\. 저장하지 않았습니다/);
  assert.match(error.message, /선정 시트 이력에 등록 결과 2줄을 적었습니다/); assert.equal(error.submitted, false);
  // 저장된 것은 문제없는 퍼플 전화 타로 한 건뿐이고, 이력에도 그 구간만 적힌다
  assert.deepEqual(fx.saved.slice(1).map((b) => [b.group, b.place, b.codes]), [['call', 'fortune', ['CE-2', 'CE-1']]]);
  const result = HISTORY_HEADER.indexOf('등록 결과');
  assert.deepEqual(ws.tabs['sheet-0/31'].slice(1).map((row) => row[result]), ['', '', '등록 완료 2026-12-02', '등록 완료 2026-12-02', '', '']);
});
