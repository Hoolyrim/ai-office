// 메인배너 등록: 등록 명단 시트 → 배너별 입력값(시트만)과, 관리자 배너관리 화면을 본뜬 견본 페이지에서의 등록 전 확인·등록 절차(브라우저)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BannerError, siteCollectorOf, siteDriverFor } from '../lib/hongcafe-common.mjs';
import { SITE_COLLECTORS, SITE_DRIVER_RUNNERS } from '../lib/hongcafe-drivers.mjs';
import {
  MAIN_BANNER_DRIVER, MAIN_BANNER_INPUT, MAIN_BANNER_INPUT_DRY, applyCounselors, checkMainBannerPayload, mainBannerName, mainBannerPositions, mainBannerPreview, mainBannerSummary,
  readMainBannerInputs, readMainBannerSheet, registerMainBanners, runMainBannerInput, sameMainBanner,
} from '../lib/hongcafe-main-banner.mjs';

const today = '2026-12-04';
const REQUEST = '12.14~12.20 메인배너 등록해줘';
const HEAD = ['광고 시작일', '광고 주차', '시트명', '카테고리', '상담사 이름'];
const START = '2026. 12. 14 오전 12:00:00', WEEK = '12.14 ~ 12.20';
const line = (sheet, section, nick, { start = START, week = WEEK } = {}) => [start, week, sheet, section, nick];
// 2행부터: 가람(메인) · 나리(이미지 없음) · 가람(타로) · 도완(동명이인) · 없는이 · 연두(전화 아이템 없음) · 하나(이미 등록됨) · 가람(구간 안 중복) · 다른 주차 · 카테고리 없음 · 시작일 다름
const SHEET = () => [HEAD,
  line('그린 전화상담', '메인', '가람'), line('그린 전화상담', '메인', '나리'), line('그린 전화상담', '타로', '가람'),
  line('퍼플 채팅상담', '사주', '도완'), line('퍼플 채팅상담', '사주', '없는이'), line('퍼플 전화상담', '신점', '연두'),
  line('퍼플 전화상담', '메인', '하나'), line('그린 전화상담', '메인', '가람'), line('그린 전화상담', '메인', '다음주', { start: '2026. 12. 21 오전 12:00:00', week: '12.21 ~ 12.27' }),
  line('그린 전화상담', '', '가람'), line('퍼플 전화상담', '타로', '가람', { start: '2026. 12. 15 오전 12:00:00' }),
  ['', '', '', '', ''], ['', '', '퍼플 전화상담', '타로', '주차없음'],
];
function workspace(t, table = SHEET()) {
  const root = mkdtempSync(join(tmpdir(), 'office-main-banner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '보관함', '광고등록', '메인배너');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '설정.json'), JSON.stringify({ sheet: { id: 'sheet-9', gid: '0' } }));
  const tabs = { 'sheet-9/0': table };
  return { root, tabs, aside: { sheetCsv: async (id, gid) => tabs[`${id}/${gid}`] || [] } };
}
const statusOf = (payload) => payload.banners.map((b) => `${b.line}:${b.status}`);

test('시트: 지시한 주차의 줄만 읽어 상담사마다 배너 하나를 만들고, 빠진 값·날짜 불일치·구간 안 중복은 그 줄만 보류한다', async (t) => {
  const ws = workspace(t);
  assert.equal(siteCollectorOf('대표 지시: "x". [자동 조회: hongcafe-main-banner-input] 읽는다'), MAIN_BANNER_INPUT);
  assert.ok(SITE_COLLECTORS[MAIN_BANNER_INPUT].run && SITE_COLLECTORS[MAIN_BANNER_INPUT_DRY].run && SITE_DRIVER_RUNNERS[MAIN_BANNER_DRIVER].register);
  const read = await readMainBannerSheet(ws.root, { aside: ws.aside, request: REQUEST, today });
  assert.deepEqual(read.errors, []); assert.deepEqual(read.payload.weeks, [{ start: '2026-12-14', end: '2026-12-20' }]);
  assert.deepEqual(statusOf(read.payload), ['2:등록 대상', '3:등록 대상', '4:등록 대상', '5:등록 대상', '6:등록 대상', '7:등록 대상', '8:등록 대상', '9:확인 필요', '11:확인 필요', '12:확인 필요']);
  const [main, , taro, saju] = read.payload.banners;
  // 종료일은 주차 마지막 날의 다음 날, 메인은 노출 위치 두 곳
  assert.deepEqual([main.startDate, main.endDate, main.tab, main.type, main.typeText, main.positions], ['2026-12-14', '2026-12-21', 'green', 'greencall', '전화상담 그린', ['전화상담 메인 그린', '카테고리 메인 그린']]);
  assert.deepEqual([taro.segment, taro.positions], ['그린-전화-타로', ['전화타로 그린']]);
  assert.deepEqual([saju.tab, saju.type, saju.positions], ['purple', 'chat', ['채팅사주 퍼플']]);
  assert.deepEqual(mainBannerPositions({ color: '퍼플', channel: '채팅', section: '메인' }), ['채팅상담 메인 퍼플', '카테고리 메인 퍼플']);
  assert.deepEqual([mainBannerName('춘자', '26'), mainBannerName('천요', '1018'), mainBannerName('무번호', '')], ['026춘자', '1018천요', '무번호']);
  const reasons = Object.fromEntries(read.payload.banners.filter((b) => b.reasons.length).map((b) => [b.line, b.reasons.join(' ')]));
  assert.match(reasons[9], /같은 구간에 같은 상담사가 두 번 있습니다\(2행, 9행\)/); assert.match(reasons[11], /카테고리가 비어 있습니다/);
  assert.match(reasons[12], /광고 시작일\(2026-12-15\)이 광고 주차의 시작일\(2026-12-14\)과 다릅니다/);
  assert.match(read.warnings.join('\n'), /광고 주차가 비어 있어 읽지 않은 줄: 14행/);

  // 그 주차의 줄이 없으면 시트에 있는 주차를 알려 준다. 한 주차씩만 등록한다
  const none = await readMainBannerSheet(ws.root, { aside: ws.aside, request: '12.28~1.3 메인배너 등록해줘', today });
  assert.match(none.errors[0], /2026-12-28 ~ 2027-01-03 주차의 줄이 없습니다\. 시트에 있는 주차: 12\.14~12\.20\(10줄\), 12\.21~12\.27\(1줄\)/);
  assert.match((await readMainBannerSheet(ws.root, { aside: ws.aside, request: '12.14~12월 말 메인배너 등록해줘', today })).errors[0], /한 주차씩만 합니다\(지시한 기간: 3개 주차\).*"12\.14~12\.20 메인배너 등록해줘"/);
  assert.match((await readMainBannerSheet(ws.root, { aside: null, request: REQUEST, today })).errors[0], /Aside가 필요합니다/);
  ws.tabs['sheet-9/0'][0] = ['광고 시작일', '광고 주차', '시트명', '분류', '상담사'];
  assert.match((await readMainBannerSheet(ws.root, { aside: ws.aside, request: REQUEST, today })).errors[0], /첫 줄에 카테고리, 상담사 이름 열이 없습니다/);
  rmSync(join(ws.root, '보관함', '광고등록', '메인배너', '설정.json'));
  assert.match((await readMainBannerSheet(ws.root, { aside: ws.aside, request: REQUEST, today })).errors[0], /메인배너 설정 파일이 없습니다: 보관함\/광고등록\/메인배너\/설정\.json/);
});

test('상담사 확인: 검색 결과로 코드·배너명을 붙이고, 못 찾음·동명이인·아이템 없음·이미지 없음은 보류한다. 목록의 같은 배너는 기간이 겹치면 같은 것으로 본다', () => {
  const person = (code, nick, number, extra = {}) => ({ code, nick, number, category: '타로', call: true, chat: true, image: true, itCode: `IT-${code}`, ...extra });
  const banner = (nick, channel = '전화', section = '메인') => ({ nick, channel, section, color: '그린', typeText: `${channel}상담 그린`, status: '등록 대상', reasons: [], notes: [], positions: mainBannerPositions({ color: '그린', channel, section }) });
  const banners = [banner('가람'), banner('도완', '채팅', '사주'), banner('쌍둥이'), banner('연두'), banner('나리'), banner('없는이'), banner('느림')];
  applyCounselors(banners, new Map([
    ['가람', { items: [person('CE-1', '가람', '7'), person('CE-8', '가람이', '8')] }], ['도완', { items: [person('CE-3', '도완', '188', { category: '사주' }), person('CE-9', '도완', '5', { chat: false })] }],
    ['쌍둥이', { items: [person('CE-5', '쌍둥이', '1'), person('CE-6', '쌍둥이', '2')] }], ['연두', { items: [person('CE-4', '연두', '44', { call: false })] }],
    ['나리', { items: [person('CE-2', '나리', '22', { image: false })] }], ['없는이', { items: [] }], ['느림', { error: 'timeout' }],
  ]));
  assert.deepEqual(banners.map((b) => b.status), ['등록 대상', '등록 대상', '확인 필요', '확인 필요', '확인 필요', '확인 필요', '확인 필요']);
  assert.deepEqual([banners[0].name, banners[0].code, banners[1].name, banners[1].code, banners[1].notes], ['007가람', 'CE-1', '188도완', 'CE-3', []]);
  assert.match(banners[2].reasons[0], /예명이 같은 상담사가 2명이라 가릴 수 없습니다: 쌍둥이\(1, 타로\), 쌍둥이\(2, 타로\)/);
  assert.match(banners[3].reasons[0], /전화상담 아이템이 없어 배너종류 "전화상담 그린"을\(를\) 고를 수 없습니다/); assert.match(banners[4].reasons[0], /배너 이미지가 없습니다/);
  assert.match(banners[5].reasons[0], /상담사를 찾지 못했습니다\(검색 결과: 없음\)/); assert.match(banners[6].reasons[0], /조회하지 못했습니다\(응답 없음\)/);

  const mine = { ...banners[0], shownNick: '가람', itCode: 'IT-CE-1', startDate: '2026-12-14', endDate: '2026-12-21' };
  const row = (extra = {}) => ({ name: '007 가람 ', type: '전화상담 그린', place: '전화상담 메인 그린 카테고리 메인 그린', link: '/items/profile/IT-CE-1', start: '2026-12-14', end: '2026-12-21', ...extra });
  assert.equal(sameMainBanner(row(), mine), true);
  // 배너명이 달라도 연결 주소의 아이템 코드가 같으면 같은 상담사다. 두 주짜리 배너도 기간이 겹치면 같은 것이다
  assert.equal(sameMainBanner(row({ name: '가람 타로', end: '2026-12-28' }), mine), true);
  assert.equal(sameMainBanner(row({ start: '2026-12-07', end: '2026-12-14' }), mine), false);
  assert.equal(sameMainBanner(row({ place: '전화타로 그린' }), mine), false); assert.equal(sameMainBanner(row({ type: '전화상담 퍼플' }), mine), false);
  assert.equal(sameMainBanner(row({ name: '008가람이', link: '/items/profile/IT-CE-8' }), mine), false);
});

// ── 견본 관리자 화면(/management/banner 목록과 배너추가 창, 화면이 부르는 조회 주소) ─────────────────────────
const PEOPLE = [
  { code: 'CE-1', nick: '가람', number: '7', category: '타로', call: true, chat: true, image: 'garam.png', style: ['깊이있어요', '용해요', '편안해요'], field: ['애정', '속마음', '고민'] },
  { code: 'CE-2', nick: '나리', number: '22', category: '타로', call: true, chat: false, image: '', style: ['용해요'], field: ['애정'] },
  { code: 'CE-9', nick: '도완', number: '5', category: '사주', call: true, chat: false, image: 'a.png', style: ['용해요'], field: ['애정'] },
  { code: 'CE-3', nick: '도완', number: '188', category: '사주', call: true, chat: true, image: 'dowan.png', style: ['친절해요', '공감해요', '편안해요'], field: ['재회', '애정'] },
  { code: 'CE-4', nick: '연두', number: '44', category: '신점', call: false, chat: true, image: 'b.png', style: ['용해요'], field: ['애정'] },
  { code: 'CE-5', nick: '하나', number: '12', category: '신점', call: true, chat: true, image: 'c.png', style: ['용해요'], field: ['애정'] },
  { code: 'CE-6', nick: '무태그', number: '66', category: '타로', call: true, chat: true, image: 'd.png', style: [], field: [] },
];
const TYPES = { call: ['전화', '퍼플', 'purple'], chat: ['채팅', '퍼플', 'purple'], greencall: ['전화', '그린', 'green'], greenchat: ['채팅', '그린', 'green'] };
const typeName = (type) => `${TYPES[type][0]}상담 ${TYPES[type][1]}`;
const positionsOf = (type) => { const [channel, color] = TYPES[type]; return [['main', `${channel}상담 메인 ${color}`], ['all', `카테고리 메인 ${color}`], ['tarot', `${channel}타로 ${color}`], ['saju', `${channel}사주 ${color}`], ['fortune', `${channel}신점 ${color}`]]; };
const listPage = (saved, url) => {
  const type = url.searchParams.get('bng_type'), tab = url.searchParams.get('bng_second_type'), page = Number(url.searchParams.get('page') || 1);
  const rows = [...saved].reverse().filter((b) => !type || (TYPES[b.type][2] === tab && b.type.endsWith(type))).slice((page - 1) * 20, page * 20);
  return `<!doctype html><meta charset="utf-8"><title>아테나</title>
<table><thead><tr>${['NO', '배너명', '배너종류', '노출위치', '배너이미지', '링크 URL', '노출일정', '노출상태', '삭제'].map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>
${rows.map((b, i) => `<tr><td>${i + 1}</td><td>${b.name}</td><td>${typeName(b.type)}</td><td>${positionsOf(b.type).filter(([value]) => b.positions.includes(value)).map(([, text]) => `<span>${text}</span><br>`).join('')}</td><td>그림</td><td>/items/profile/IT-${b.code}</td><td>${b.start} ${b.startTime} ~ ${b.end} ${b.endTime}</td><td>숨김</td><td>삭제</td></tr>`).join('') || '<tr><td colspan="9">등록된 배너가 없습니다.</td></tr>'}
</tbody></table><button type="button" class="banner-popup-insert">배너추가</button>
<div id="myModal" class="modal" style="display:none"><button type="button" class="close">×</button><div class="modal-body"></div>
<button type="button" id="btn_banner_close">Close</button><button type="button" id="btn_banner_submit">Submit</button></div>
<script>
const A_URL = '/';
const post = (path, data) => fetch(path, { method: 'POST', body: JSON.stringify(data) }).then((r) => r.json());
class AppCsrfAjax { sendAjax(opt, done) { post(this.url, opt.sendData).then(done); } }
const $ = (selector) => document.querySelector(selector);
const modal = $('#myModal');
let tab = 'purple', timer = null;
const FORM = '<a class="banner-tab active" data-tab="purple" href="javascript:;">퍼플</a><a class="banner-tab" data-tab="green" href="javascript:;">그린</a>'
  + '<div id="callee_search_area"><input type="text" id="search_callee_input"><div id="callee_autocomplete_dropdown" style="display:none"></div></div><span id="selected_callee_badge"></span>'
  + '<input type="hidden" id="bn_ce_code" name="bn_ce_code"><input type="hidden" id="bn_tab_type" name="bn_tab_type" value="purple">'
  + '<input type="text" id="bn_name" name="bn_name"><select id="popBngType" name="bng_type" disabled></select><div id="divBngPosition"></div>'
  + '<div id="pg_style_selected"></div><div id="pg_field_selected"></div>'
  + '<input type="text" id="bn_startdate" value="2026-12-04"><input type="text" id="bn_starttime" value="00:00:01"><input type="text" id="bn_enddate" value="2026-12-11"><input type="text" id="bn_endtime" value="00:00:01">';
const loadTypes = () => post('/api/management/getAllBannerTypeByLevel', { bng_type: tab }).then((data) => {
  $('#popBngType').innerHTML = '<option value="">배너종류 선택</option>' + data.bannerGroup.map((g) => '<option value="' + g.bng_type + '">' + g.bng_type_name + '</option>').join('');
  $('#divBngPosition').innerHTML = '';
});
const clearCallee = () => { $('#bn_ce_code').value = ''; $('#selected_callee_badge').textContent = ''; $('#popBngType').disabled = true; $('#pg_style_selected').innerHTML = ''; $('#pg_field_selected').innerHTML = ''; };
$('.banner-popup-insert').addEventListener('click', () => { modal.querySelector('.modal-body').innerHTML = FORM; modal.style.display = 'block'; tab = 'purple'; loadTypes(); });
const hide = () => { modal.style.display = 'none'; modal.querySelector('.modal-body').innerHTML = ''; };
$('#btn_banner_close').addEventListener('click', hide); modal.querySelector('.close').addEventListener('click', hide);
document.addEventListener('click', (e) => {
  const link = e.target.closest('.banner-tab');
  if (!link) return;
  document.querySelectorAll('.banner-tab').forEach((el) => el.classList.toggle('active', el === link));
  tab = link.dataset.tab; $('#bn_tab_type').value = tab; clearCallee(); loadTypes();
});
const chips = (values) => values.map((value) => '<span class="tag-chip" data-value="' + value + '">' + value + '</span>').join('');
function selectCallee(item) {
  $('#bn_ce_code').value = item.ce_code; $('#callee_autocomplete_dropdown').style.display = 'none'; $('#search_callee_input').value = '';
  $('#selected_callee_badge').textContent = item.it_nick + ' (' + String(item.it_060_code).padStart(3, '0') + ')';
  for (const option of $('#popBngType').options) option.hidden = Boolean(option.value) && (option.textContent.includes('전화') ? item.ce_item_call !== 'Y' : item.ce_item_chat !== 'Y');
  $('#popBngType').disabled = false;
  post('/api/callee/getCalleeInfoForBanner', { ce_code: item.ce_code }).then((data) => {
    $('#pg_style_selected').innerHTML = chips(data.item.it_style.split(',').filter(Boolean)); $('#pg_field_selected').innerHTML = chips(data.item.it_counsel_field.split(',').filter(Boolean));
  });
}
document.addEventListener('keyup', (e) => {
  if (e.target.id !== 'search_callee_input') return;
  clearTimeout(timer);
  const keyword = e.target.value.trim();
  timer = setTimeout(() => post('/api/callee/getSearchCalleeForBanner', { keyword }).then((data) => {
    const drop = $('#callee_autocomplete_dropdown');
    drop.innerHTML = '';
    for (const item of data.items) {
      const row = document.createElement('div');
      row.className = 'callee-dropdown-item'; row.textContent = item.it_nick + ' (' + String(item.it_060_code).padStart(3, '0') + ')';
      row.addEventListener('mousedown', () => selectCallee(item));
      drop.appendChild(row);
    }
    drop.style.display = 'block';
  }), 60);
});
document.addEventListener('change', (e) => {
  if (e.target.id !== 'popBngType' || !e.target.value) return;
  post('/api/management/getBannerPositions', { bng_type: e.target.value, bng_second_type: tab }).then((data) => {
    $('#divBngPosition').innerHTML = data.bannerPositions.map((p) => '<label class="bng-position-btn"><input type="checkbox" name="bng_position[]" value="' + p.bng_position + '" style="display:none;">' + p.bng_position_name + '</label>').join('');
  });
});
$('#btn_banner_submit').addEventListener('click', async () => {
  const tags = (id) => [...document.querySelectorAll('#' + id + ' .tag-chip')].map((el) => el.dataset.value);
  const positions = [...document.querySelectorAll('#divBngPosition input:checked')].map((el) => el.value);
  if (!$('#bn_ce_code').value) return alert('상담사를 선택해 주세요.');
  if (!$('#bn_name').value.trim()) return alert('배너명을 입력해 주세요.');
  if (!$('#popBngType').value) return alert('배너종류를 선택해 주세요.');
  if (!positions.length) return alert('노출위치를 선택해 주세요.');
  if (!tags('pg_style_selected').length) return alert('상담스타일을 선택해 주세요.');
  if (!confirm('배너 등록 완료 후 팝업이 닫히며 리스트에 업데이트됩니다.\\n계속하시겠습니까?')) return;
  await post('/save', { name: $('#bn_name').value, code: $('#bn_ce_code').value, tab: $('#bn_tab_type').value, type: $('#popBngType').value, positions, style: tags('pg_style_selected'), field: tags('pg_field_selected'),
    start: $('#bn_startdate').value, startTime: $('#bn_starttime').value, end: $('#bn_enddate').value, endTime: $('#bn_endtime').value });
  alert('등록되었습니다.');
  window.location.reload();
});
</script>`;
};

async function adminSite(t) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { t.skip('playwright 없음'); return null; }
  const saved = [], searched = [];
  const answers = {
    '/api/callee/getsearchcalleeforbanner': ({ keyword }) => { searched.push(keyword); return { response: 'success', items: PEOPLE.filter((p) => p.nick.includes(keyword)).map((p) => ({ ce_code: p.code, it_nick: p.nick, it_060_code: p.number, it_category_name: p.category, ce_item_call: p.call ? 'Y' : 'N', ce_item_chat: p.chat ? 'Y' : 'N', it_banner_img: p.image, it_code: `IT-${p.code}` })) }; },
    '/api/callee/getcalleeinfoforbanner': ({ ce_code: code }) => { const p = PEOPLE.find((person) => person.code === code); return { response: 'success', item: { ce_code: code, it_style: p.style.join(','), it_counsel_field: p.field.join(','), it_banner_img: p.image } }; },
    '/api/management/getallbannertypebylevel': ({ bng_type: tab }) => ({ response: 'success', bannerGroup: Object.keys(TYPES).filter((type) => TYPES[type][2] === tab).map((type) => ({ bng_type: type, bng_type_name: typeName(type) })) }),
    '/api/management/getbannerpositions': ({ bng_type: type }) => ({ response: 'success', bannerPositions: positionsOf(type).map(([value, name]) => ({ bng_position: value, bng_position_name: name })) }),
    '/save': (body) => { saved.push(body); return { response: 'success' }; },
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), path = url.pathname.toLowerCase().replace(/\/$/, '');
    if (answers[path]) { let body = ''; req.on('data', (chunk) => { body += chunk; }); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answers[path](JSON.parse(body || '{}')))); }); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(listPage(saved, url));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try { browser = await chromium.launch(); } catch { server.close(); t.skip('브라우저를 띄울 수 없음'); return null; }
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  // 실행기처럼: 알림은 닫고, 확인 창은 저장을 누르는 동안에만 확인한다
  const dialogs = []; let saving = false;
  page.on('dialog', async (dialog) => { dialogs.push({ type: dialog.type(), message: dialog.message() }); await (dialog.type() === 'alert' || saving ? dialog.accept() : dialog.dismiss()); });
  const hooks = { beforeSubmit: () => { saving = true; }, afterSubmit: () => { saving = false; }, dialogs: () => dialogs.splice(0) };
  return { page, saved, searched, hooks, url: `http://127.0.0.1:${server.address().port}/management/banner` };
}
// 사람이 먼저 올려 둔 배너(하나, 퍼플 전화 메인, 같은 주차)와 지난 주차의 가람 배너
const EXISTING = () => [
  { name: '007가람', code: 'CE-1', tab: 'green', type: 'greencall', positions: ['main', 'all'], start: '2026-12-07', startTime: '00:00:01', end: '2026-12-14', endTime: '00:00:01' },
  { name: '012 하나', code: 'CE-5', tab: 'purple', type: 'call', positions: ['main', 'all'], start: '2026-12-14', startTime: '00:00:01', end: '2026-12-21', endTime: '00:00:01' },
];

test('등록 전 확인·등록(견본 화면): 상담사·이미지·이미 등록된 배너를 화면에서 확인하고, 시험 입력은 저장하지 않으며, 등록은 시트 순서대로 저장·목록 확인하고 다시 실행해도 두 번 만들지 않는다', async (t) => {
  const fx = await adminSite(t); if (!fx) return;
  const ws = workspace(t);
  fx.saved.push(...EXISTING());
  await fx.page.goto(fx.url);
  const read = () => readMainBannerInputs(ws.root, { page: fx.page, aside: ws.aside, request: REQUEST, target: fx.url, today });
  const first = await read();
  assert.deepEqual(first.errors, []);
  assert.deepEqual(statusOf(first.payload), ['2:등록 대상', '3:확인 필요', '4:등록 대상', '5:등록 대상', '6:확인 필요', '7:확인 필요', '8:건너뜀', '9:확인 필요', '11:확인 필요', '12:확인 필요']);
  // 같은 예명은 한 번만 조회한다. 동명이인 도완은 채팅 아이템이 있는 사람으로 가린다
  assert.deepEqual([...fx.searched].sort(), ['가람', '나리', '도완', '없는이', '연두', '하나']);
  const preview = mainBannerPreview(first);
  assert.match(preview, /2026-12-14 ~ 2026-12-20 주차 · 등록 대상 3건 · 건너뜀 1건 · 확인 필요 6건/); assert.match(preview, /노출 일정: 2026-12-14 00:00:01 ~ 2026-12-21 00:00:01/);
  assert.match(preview, /■ 그린 전화상담·메인 \(시트 3명 → 전화상담 메인 그린, 카테고리 메인 그린\)\n {3}등록 대상 1건\(등록 순서\): 007가람\n {3}⚠ 확인 필요 3행 나리: 배너 이미지가 없습니다/);
  assert.match(preview, /등록 대상 1건\(등록 순서\): 188도완/); assert.match(preview, /건너뜀 1건: 012하나 — 이미 등록돼 있습니다\("012 하나", 2026-12-14 ~ 2026-12-21\)/);
  assert.match(preview, /⚠ 확인 필요 7행 연두: 전화상담 아이템이 없어/);

  // 등록 전 확인 단계: 확정 입력값과 확인표를 업무 폴더에 쓴다. "한 개만"이면 앞에서부터 한 건만 등록 대상이다
  const output = join(ws.root, 'outputs', 'task', 'ads', 'ads-8-메인배너-확정입력.json');
  const { summary } = await runMainBannerInput({ page: fx.page, aside: ws.aside, root: ws.root, target: fx.url, request: REQUEST, output, today });
  const payload = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(siteDriverFor('', output), MAIN_BANNER_DRIVER); assert.match(summary, /결과: 등록 가능\(등록 대상 3건\)/); assert.equal(readFileSync(output.replace('.json', '-확인표.md'), 'utf8').trim(), summary);
  const one = await readMainBannerInputs(ws.root, { page: fx.page, aside: ws.aside, request: '12.14~12.20 메인배너 한 개만 등록해줘', target: fx.url, today });
  assert.deepEqual([one.payload.limit, one.payload.banners.filter((b) => b.status === '등록 대상').map((b) => b.name)], [1, ['007가람']]);

  // 시험 입력: 저장하지 않는다
  const options = { url: fx.url, hooks: fx.hooks };
  const dry = await registerMainBanners(fx.page, await checkMainBannerPayload(ws.root, { ...payload, dryRun: true }, { aside: ws.aside, today }), options);
  assert.deepEqual([dry.dryRun, dry.count, dry.registered, fx.saved.length], [true, 3, [], 2]);
  assert.deepEqual(dry.results.map((r) => r.status), ['시험 입력 완료', '시험 입력 완료', '시험 입력 완료']);
  assert.match(mainBannerSummary(payload, dry), /시험 입력 완료\(저장하지 않음\): 메인배너 3건.*등록 전 확인에서 보류한 배너 5건.*배너 이미지 등록 요청 1명: 그린 전화상담·메인 022나리.*다시 지시하면 이 상담사만 새로 등록/);

  // 등록: 시트 순서대로 저장하고, 태그는 앞의 두 개를 짧은 것부터 놓는다
  const done = await registerMainBanners(fx.page, await checkMainBannerPayload(ws.root, payload, { aside: ws.aside, today }), options);
  assert.deepEqual(done.registered, ['007가람', '007가람', '188도완']);
  const [, , main, taro, saju] = fx.saved;
  assert.deepEqual(main, { name: '007가람', code: 'CE-1', tab: 'green', type: 'greencall', positions: ['main', 'all'], style: ['용해요', '깊이있어요', '편안해요'], field: ['애정', '속마음', '고민'],
    start: '2026-12-14', startTime: '00:00:01', end: '2026-12-21', endTime: '00:00:01' });
  assert.deepEqual([taro.code, taro.type, taro.positions], ['CE-1', 'greencall', ['tarot']]);
  // 길이가 같으면 가나다순(공감해요 → 친절해요)
  assert.deepEqual([saju.name, saju.code, saju.tab, saju.type, saju.positions, saju.style, saju.field], ['188도완', 'CE-3', 'purple', 'chat', ['saju'], ['공감해요', '친절해요', '편안해요'], ['애정', '재회']]);
  assert.deepEqual(done.dialogs.map((d) => d.type), ['confirm', 'alert', 'confirm', 'alert', 'confirm', 'alert']);
  assert.match(mainBannerSummary(payload, done), /등록 완료, 배너 목록에서 상담사·배너종류·노출 위치·기간 반영 확인: 3건/);

  // 다시 실행해도 목록에 있는 배너는 만들지 않는다. 등록 전 확인도 건너뜀으로 바뀐다
  const again = await registerMainBanners(fx.page, await checkMainBannerPayload(ws.root, payload, { aside: ws.aside, today }), options);
  assert.deepEqual([again.count, again.registered, fx.saved.length, again.results.map((r) => r.status)], [0, [], 5, ['건너뜀', '건너뜀', '건너뜀']]);
  const after = await read();
  assert.match(after.errors[0], /등록할 메인배너가 없습니다\(건너뜀 4건, 확인 필요 6건\)/);
  // 확인 뒤 시트의 명단이 바뀌면 등록하지 않는다
  ws.tabs['sheet-9/0'][1][4] = '바뀐이름';
  await assert.rejects(checkMainBannerPayload(ws.root, payload, { aside: ws.aside, today }), /등록 전 확인 뒤에 등록 명단 시트의 명단이나 순서가 바뀌었습니다/);
});

test('등록(견본 화면): 한 배너가 실패해도 나머지는 등록하고, 끝내지 못한 배너를 줄 번호와 함께 알린다', async (t) => {
  const fx = await adminSite(t); if (!fx) return;
  const ws = workspace(t, [HEAD, line('그린 전화상담', '타로', '무태그'), line('그린 전화상담', '타로', '가람'), line('그린 채팅상담', '메인', '도완')]);
  await fx.page.goto(fx.url);
  const { payload, errors } = await readMainBannerInputs(ws.root, { page: fx.page, aside: ws.aside, request: REQUEST, target: fx.url, today });
  assert.deepEqual([errors, statusOf(payload)], [[], ['2:등록 대상', '3:등록 대상', '4:등록 대상']]);
  // 확인 뒤 상담사가 바뀐 것처럼: 화면의 상담사 코드가 확인한 것과 다르면 저장하지 않는다
  payload.banners[2].code = 'CE-0';
  let error;
  await assert.rejects(registerMainBanners(fx.page, payload, { url: fx.url, hooks: fx.hooks }), (thrown) => { error = thrown; return thrown instanceof BannerError; });
  assert.match(error.message, /메인배너 3건 가운데 2건을 끝내지 못했습니다\(등록 완료 1건, 이미 있어 건너뜀 0건\)/);
  assert.match(error.message, /그린 전화상담·타로 무태그\(2행\): 실패 — \[태그\] 상담 스타일·상담 분야 태그가 없습니다/);
  assert.match(error.message, /그린 채팅상담·메인 도완\(4행\): 실패 — \[상담사 선택\] 상담사를 골랐지만 화면의 상담사 코드가 확인한 것과 다릅니다\(화면 "CE-3"\)/);
  assert.equal(error.submitted, false);
  assert.deepEqual(fx.saved.map((b) => [b.name, b.type, b.positions]), [['007가람', 'greencall', ['tarot']]]);
});
