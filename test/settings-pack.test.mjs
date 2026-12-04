// 배포 최적화(2026-12-02): 공개 묶음에 고정 절차·가이드를 싣고, 내부 주소는 설정 파일로 따로 전한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPack, exportPack, importPack, packSecrets } from '../lib/settings-pack.mjs';
import { NAME_PLACEHOLDER, SHARED_EXTRAS_REL, applySharedExtras, isSharedPath, publishSharedExtras } from '../lib/shared-org.mjs';

const put = (root, rel, value) => { const f = join(root, ...rel.split('/')); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value)); };
const get = (root, rel) => JSON.parse(readFileSync(join(root, ...rel.split('/')), 'utf8'));
const temp = (t, name) => { const dir = mkdtempSync(join(tmpdir(), name)); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })); return dir; };
const ERP = 'https://erp.internal.example.co.kr', ATHENA = 'https://athena.internal.example.co.kr', SHEET = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0';

function ownerPc(t) {
  const root = temp(t, 'office-pack-owner-');
  put(root, '보관함/광고운영/도구/설정.json', { athena: ATHENA, sheet: SHEET, note: '메모', googleUser: 1, applyTarget: 'file' });
  put(root, '보관함/상담사관리/도구/설정.json', { erp: ERP });
  put(root, '보관함/현황판/도구/설정.json', { interviewSheet: SHEET, cafe: 'https://cafe.naver.com/example' });
  put(root, '보관함/현황판/설정.json', { manager: '가나다', managers: ['가나다', '라마바'], memo: { manager: '가나다', managerIds: ['id-1'] } });
  put(root, '보관함/현황판/과제/설정.json', { cafeNick: '내닉네임' });
  put(root, '보관함/현황판/과제/기준.json', { 'athena-sales': { before: 10, review: 5 } });
  return root;
}

test('설정 파일: 내부 주소와 기준값만 담고, 담당자 본인 정보·PC별 값은 담지 않는다', (t) => {
  const { pack, included, missing } = exportPack(ownerPc(t));
  const text = JSON.stringify(pack);
  assert.deepEqual(included.map((i) => i.file.split('/').slice(1).join('/')), ['광고운영/도구/설정.json', '상담사관리/도구/설정.json', '현황판/도구/설정.json', '현황판/설정.json', '현황판/과제/기준.json']);
  assert.deepEqual(missing.map((i) => i.label), ['리스트배너 선정·기록 시트와 정원', '메인배너 등록 명단 시트', '규정 점검 기준']);
  assert.ok(text.includes(ERP) && text.includes(ATHENA));
  for (const personal of ['googleUser', '"manager"', 'managerIds', 'cafeNick', '내닉네임', 'memo']) assert.ok(!text.includes(personal), `담지 않는다: ${personal}`);
  assert.deepEqual(pack.items['보관함/현황판/설정.json'], { managers: ['가나다', '라마바'] });
});

test('설정 파일 가져오기: 정해진 파일에만 넣고, 받는 PC의 본인 값은 그대로 두며, 수상한 파일은 거부한다', (t) => {
  const { pack } = exportPack(ownerPc(t));
  const root = temp(t, 'office-pack-member-');
  put(root, '보관함/현황판/설정.json', { manager: '', memo: { x: 1 } });
  put(root, '보관함/광고운영/도구/설정.json', { googleUser: 2, athena: 'https://old.example.com' });
  put(root, '보관함/현황판/과제/기준.json', { 'athena-sales': { before: 99, review: 1 }, mine: { before: 3, review: 0 } });
  const r = importPack(root, pack, { name: '라마바' });
  assert.equal(r.managerSet, true);
  assert.equal(r.erp, ERP);
  assert.deepEqual(get(root, '보관함/광고운영/도구/설정.json'), { googleUser: 2, athena: ATHENA, sheet: SHEET, note: '메모', applyTarget: 'file' }, '주소는 새 값으로, 이 PC의 구글 계정 번호는 그대로');
  assert.deepEqual(get(root, '보관함/현황판/설정.json'), { manager: '라마바', memo: { x: 1 }, managers: ['가나다', '라마바'] });
  assert.deepEqual(get(root, '보관함/현황판/과제/기준.json'), { 'athena-sales': { before: 99, review: 1 }, mine: { before: 3, review: 0 } }, '각자 적은 기준 시간은 덮지 않는다');
  assert.equal(get(root, '보관함/상담사관리/도구/설정.json').erp, ERP);
  const again = importPack(root, pack, { name: '다른이름' });
  assert.deepEqual([again.written.length, again.managerSet], [0, false], '다시 넣어도 바뀌는 것이 없고, 이미 정한 담당자 이름은 바꾸지 않는다');

  assert.throws(() => checkPack({ kind: 'x' }), /설정 파일이 아닙니다/);
  assert.throws(() => checkPack({ ...pack, items: { ...pack.items, '보관함/계정.env': { A: 'b' } } }), /모르는 항목/);
  assert.throws(() => checkPack({ ...pack, items: { '보관함/상담사관리/도구/설정.json': { erp: ERP, extra: 1 } } }), /모르는 값/);
  assert.throws(() => checkPack({ ...pack, items: { '보관함/현황판/과제/기준.json': { password: 'x' } } }), /계정·비밀 값/);
  assert.throws(() => checkPack({ ...pack, items: { '보관함/상담사관리/도구/설정.json': { erp: 'https://user:pw@erp.example.com' } } }), /계정·비밀 값/);
  assert.throws(() => checkPack({ ...pack, items: { '보관함/상담사관리/도구/설정.json': { erp: 'http://erp.example.com' } } }), /https/);
  assert.equal(existsSync(join(root, '보관함', '계정.env')), false);
});

test('공개 묶음: 고정 절차·가이드를 이름·ERP 자리 표시로 바꿔 싣고, 내부 주소·시트가 남아 있으면 쓰지 않는다', (t) => {
  const owner = ownerPc(t), program = temp(t, 'office-pack-program-');
  put(owner, 'org/recipes.json', { version: 1, recipes: [{ id: 'r1', when: '가나다 대리가 시키는 일', plan: { goal: `ERP(${ERP}/erp/list)에서 읽기`, stages: [] } }] });
  put(owner, 'org/guides.json', { version: 1, guides: [{ id: 'g1', title: '안내', summary: '카페(https://cafe.naver.com/example)에 올림' }], teams: [] });
  const secrets = packSecrets(owner);
  assert.equal(secrets.length, 3, 'ERP·아테나 도메인과 시트 식별값(누구나 아는 네이버 카페 주소는 뺀다)');
  const r = publishSharedExtras({ root: owner, program, names: ['가나다'], erp: ERP, secrets });
  assert.deepEqual([r.changed, r.counts], [true, { recipes: 1, guides: 1 }]);
  const shared = readFileSync(join(program, ...SHARED_EXTRAS_REL.split('/')), 'utf8');
  assert.ok(shared.includes(NAME_PLACEHOLDER) && !shared.includes('가나다') && !shared.includes('erp.internal'));
  assert.equal(isSharedPath(SHARED_EXTRAS_REL), true);
  assert.equal(publishSharedExtras({ root: owner, program, names: ['가나다'], erp: ERP, secrets }).changed, false);

  // 받는 PC: 자리 표시를 그 PC의 이름·주소로 채우고, 바꾸기 전 파일은 남긴다
  const member = temp(t, 'office-pack-receiver-');
  put(member, 'org/recipes.json', { version: 1, recipes: [] });
  const applied = applySharedExtras({ root: member, program, name: '라마바', erp: ERP });
  assert.deepEqual([applied.applied, applied.counts], [['recipes.json', 'guides.json'], { recipes: 1, guides: 1 }]);
  assert.equal(get(member, 'org/recipes.json').recipes[0].when, '라마바 대리가 시키는 일');
  assert.ok(get(member, 'org/recipes.json').recipes[0].plan.goal.includes(ERP));
  assert.ok(existsSync(join(applied.backup, 'recipes.json')));
  assert.deepEqual(applySharedExtras({ root: member, program, name: '라마바', erp: ERP }).applied, [], '같으면 다시 쓰지 않는다');

  // 아테나 주소나 시트가 절차 글에 남아 있으면 올리지 않는다(값은 오류 문구에 싣지 않는다)
  put(owner, 'org/guides.json', { version: 1, guides: [{ id: 'g2', title: '안내', summary: `${ATHENA}/items 에서 확인` }], teams: [] });
  assert.throws(() => publishSharedExtras({ root: owner, program, names: ['가나다'], erp: ERP, secrets }), (err) => /내부 주소·시트\(가이드 g2/.test(err.message) && !err.message.includes('athena.internal'));
  put(owner, 'org/guides.json', { version: 1, guides: [{ id: 'g3', title: '안내', summary: '문의는 010-1234-5678' }], teams: [] });
  assert.throws(() => publishSharedExtras({ root: owner, program, names: ['가나다'], erp: ERP, secrets }), /휴대폰 번호/);
});
