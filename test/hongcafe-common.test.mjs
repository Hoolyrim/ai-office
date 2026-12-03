// 광고 자동 등록이 함께 쓰는 도구(lib/hongcafe-common.mjs): 모으기·되풀이 찾기, 화면 알림 글, 목록 화면 판별, 끝내지 못한 배너의 결과
import test from 'node:test';
import assert from 'node:assert/strict';
import { BannerError, FAILED, HOLD, READY, SKIP, alertNote, alertText, countStatus, createListRun, groupBy, repeated, stoppedResult } from '../lib/hongcafe-common.mjs';

test('groupBy·repeated·countStatus: 같은 값끼리 모으고, 되풀이된 항목은 처음 나온 항목과 짝지어 돌려준다', () => {
  const people = [{ name: '사랑', cell: 'B3' }, { name: '메티스', cell: 'B4' }, { name: '사랑', cell: 'B5' }];
  assert.deepEqual([...groupBy(people, (p) => p.name)].map(([name, same]) => [name, same.map((p) => p.cell)]), [['사랑', ['B3', 'B5']], ['메티스', ['B4']]]);
  assert.deepEqual(repeated(people, (p) => p.name).map(([again, first]) => [again.cell, first.cell]), [['B5', 'B3']]);
  assert.equal(countStatus([{ status: READY }, { status: SKIP }, { status: READY }], READY), 2);
});

test('화면 알림 글: 같은 알림은 한 번만 적고, 알림이 없으면 보고에는 빈 글·미확인 안내에는 없었다고 적는다', () => {
  assert.equal(alertText([{ message: '저장되었습니다' }, { message: '저장되었습니다' }]), ' 화면 알림: 저장되었습니다');
  assert.equal(alertText([]), '');
  assert.equal(alertText(undefined), '');
  assert.equal(alertNote([]), ' 화면 알림은 없었습니다.');
});

test('createListRun: 목록 주소는 대소문자·끝의 /를 가리지 않고, under일 때만 아래 화면도 목록으로 본다', () => {
  const page = { at: '', url() { return this.at; } };
  const exact = createListRun(page, {}, { url: 'https://admin.test/management/CalleeBanner' });
  const under = createListRun(page, {}, { url: 'https://admin.test/management/theme', under: true });
  page.at = 'https://admin.test/Management/calleebanner/?page=2';
  assert.equal(exact.onList(), true);
  page.at = 'https://admin.test/management/CalleeBanner/add';
  assert.equal(exact.onList(), false);
  page.at = 'https://admin.test/Management/Theme/add';
  assert.equal(under.onList(), true);
  page.at = 'https://admin.test/login';
  assert.equal(under.onList(), false);
  page.at = 'about:blank#';
  assert.equal(exact.onList(), false);
});

test('stoppedResult: 저장을 누른 뒤 멈췄으면 확인 필요, 그 전이면 실패로 적고 물을 것·이어받을 것을 싣는다', () => {
  const run = createListRun({ url: () => '' }, {}, { url: 'https://admin.test/list' });
  run.step('상담사 선택');
  const base = { kind: '타로', title: '배너' };
  const after = stoppedResult(run, base, new BannerError('목록에서 찾지 못했습니다.', { step: '반영 확인', submitted: true, details: { pending: '배너' } }));
  assert.deepEqual(after, { ...base, status: HOLD, submitted: true, reason: '[반영 확인] 목록에서 찾지 못했습니다.', twins: undefined, pending: '배너' });
  const before = stoppedResult(run, base, new Error('Timeout 5000ms\n  call log'));
  assert.equal(before.status, FAILED);
  assert.equal(before.submitted, false);
  assert.match(before.reason, /화면 조작 중 문제가 생겼습니다\(상담사 선택\): Timeout 5000ms/);
  assert.doesNotMatch(before.reason, /call log/);
});
