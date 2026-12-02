// 현황판 추진 과제: 배너 비교, 프로필 점검 줄, 운영 효율(순절감·반려 분류), 기록장·기준 시간 저장
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DEFAULT_BASELINES, isFinishedWork, interviewMonths, addLog, bannerCompare, efficiency, loadLogs, loadProjects, profileRow, rejectKind, removeLog, setBaseline } from '../lib/projects.mjs';

const person = (nick, grade, cat, prev, now) => ({ nick, grade, cat, history: [{ w: '2026-11-16', sales: prev, consults: 10, hours: 20 }, { w: '2026-11-23', sales: now, consults: 12, hours: 25 }] });

test('배너 비교: 노출 상담사마다 같은 그룹·분야에서 직전 주 매출이 가장 가까운 광고 없는 상담사를 겹치지 않게 붙인다', () => {
  const people = [person('가', '퍼플 3단계', '타로', 1000000, 1500000), person('나', '퍼플 2단계', '타로', 950000, 900000), person('다', '퍼플 1단계', '타로', 300000, 310000),
    person('라', '그린 2단계', '타로', 1000000, 990000), person('마', '퍼플 3단계', '신점', 1000000, 800000), person('바', '퍼플 4단계', '타로', 2000000, 2100000), { nick: '사', grade: '퍼플 1단계', cat: '타로', history: [] }];
  const ledger = [{ start: '2026-11-23', nickname: '가', banner: '메인' }, { start: '2026-11-23', nickname: '바', banner: '추천' }, { start: '2026-11-23', nickname: '남의 담당', banner: '메인' }, { start: '2026-11-16', nickname: '다', banner: '메인' }, { start: '잘못된 날짜', nickname: '가' }];
  const out = bannerCompare(ledger, people);
  assert.equal(out.reason, '');
  const week = out.weeks.find((w) => w.week === '2026-11-23');
  assert.deepEqual(week.exposed.map((x) => [x.nick, x.banner]), [['가', '메인'], ['바', '추천']]);
  assert.deepEqual(week.compare.map((x) => [x.nick, x.pairOf]), [['나', '가']], '직전 주에 광고가 있던 다, 그룹이 다른 라, 분야가 다른 마, 기록이 없는 사는 비교에 쓰지 않는다');
  assert.equal(week.outside, 1, '내 담당이 아닌 광고 상담사는 수만 알린다');
  assert.deepEqual([week.change.exposed.sales, week.change.compare.sales], [300000, -50000]);
  assert.match(week.note, /1명만/);
  assert.match(out.weeks.find((w) => w.week === '2026-11-16').note, /주간 기록이 아직 없습니다/, '직전 주 기록이 없으면 비교하지 않는다');
  assert.deepEqual(out.weeks.map((w) => w.week), ['2026-11-23', '2026-11-16'], '주간 기록이 있는 주만 다룬다');
  const many = Array.from({ length: 8 }, (_, i) => person('노출' + i, '퍼플 2단계', '타로', 500000 + i, 600000));
  assert.equal(bannerCompare(many.map((c) => ({ start: '2026-11-23', nickname: c.nick, banner: '메인' })), many).weeks[0].exposed.length, 8, '내 담당 노출 상담사는 수와 상관없이 모두 보인다');
  assert.match(bannerCompare(null, people).reason, /배너 리스트/);
  assert.match(bannerCompare([], people).reason, /배너 리스트/);
  assert.match(bannerCompare([{ start: '2026-03-30', nickname: '가' }], people).reason, /주간 기록/, '주간 기록이 없는 옛 회차만 있으면 비교하지 않는다');
});

test('프로필 점검 줄: 빈 항목과 후기에서 집계된 고민 분야·스타일을 그대로 옮기고, 없는 값은 비워 둔다', () => {
  const row = profileRow({ nick: '달빛', flag: 'chat', collectedAt: '2026-11-20T07:00:00.000Z', greeting: '안녕하세요', notice: '', serviceIntro: '짧은 소개', career: ['경력'], reading: [], price: 500, hours: '', products: [{}],
    stats: { fields: [{ name: '애정', cnt: 3 }, { name: '속마음', cnt: 9 }, { cnt: 5 }], styles: [{ name: '용해요', cnt: 4 }], keywords: ['정확함', ''] }, reviewStats: { total: 12 } });
  assert.deepEqual(row.missing, ['상담사 공지', '서비스 소개', '리딩 정보', '상담 가능 시간 안내']);
  assert.deepEqual(row.fields, [{ name: '속마음', count: 9 }, { name: '애정', count: 3 }]);
  assert.deepEqual([row.kind, row.collectedAt, row.keywords, row.reviews], ['채팅', '2026-11-20', ['정확함'], 12]);
  assert.deepEqual(profileRow({ nick: '별빛', flag: 'call' }).fields, [], '집계가 없으면 지어내지 않는다');
});

test('운영 효율: 적어 둔 기준 시간이 우선하고, 안 적은 업무는 기본값(어림값)으로 계산하며 기본값도 없는 업무만 미집계다. 반려 사유는 낱말로 나눈다', () => {
  const works = [{ key: 'athena-sales', title: '아테나 매출 확인', at: '2026-12-01', activeMs: 120000, calls: 0, rejects: [] }, { key: 'athena-sales', title: '아테나 매출 확인', at: '2026-12-02', activeMs: 60000, calls: 0, rejects: [] },
    { key: 'free', title: '직접 지시', at: '2026-12-01', activeMs: 600000, calls: 8, rejects: ['댓글은 요청 20건 중 18건만 작성됐다'] }, { key: 'free', title: '직접 지시', at: '2026-11-30', activeMs: 60000, calls: 3, rejects: ['출처 링크가 열리지 않는다'] }];
  const dec = efficiency(works, { 'athena-sales': { before: 15, review: 1 } }, { month: '2026-12' });
  assert.deepEqual(dec.rows.map((r) => [r.key, r.count, r.aiMinutes, r.saved]), [['athena-sales', 2, 3, 25], ['free', 1, 10, 10]], 'free는 기본값 30분·검수 10분: 30 − (10 + 10)');
  assert.deepEqual(dec.rows.map((r) => r.isDefault), [false, true]);
  assert.deepEqual([dec.total.count, dec.total.aiMinutes, dec.total.saved, dec.total.unknown], [3, 13, 35, 0]);
  const odd = efficiency([{ key: 'unknown-kind', title: '기본값 없는 업무', at: '2026-12-01', activeMs: 60000, calls: 1, rejects: [] }], {}, { month: '2026-12' });
  assert.deepEqual([odd.rows[0].before, odd.rows[0].saved, odd.rows[0].isDefault, odd.total.saved], [null, null, false, null], '기본값도 없으면 0이 아니라 미집계');
  assert.deepEqual(dec.rejectKinds, { '건수·누락': 1 });
  assert.deepEqual(efficiency(works, {}).rejectKinds, { '건수·누락': 1, '근거·자료 부족': 1 });
  assert.equal(DEFAULT_BASELINES['athena-sales'].before > 0, true);
  assert.deepEqual(['사실과 다릅니다', '표현이 지나치게 단정적', '확인 부탁'].map(rejectKind), ['사실 오류', '표현·형식', '기타']);
});

test('기록장·기준 시간: 이 PC의 파일에만 적고, 잘못된 값은 거부한다', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-projects-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '보관함', '현황판', '상담사'), { recursive: true });
  const entry = addLog(root, 'ab', { date: '2026-12-01', topic: '연락', titleA: '연락이 뜸해졌을 때 정리할 질문 세 가지', titleB: '타로 상담사 소개', extra: '버릴 값' });
  assert.equal(entry.extra, undefined);
  assert.throws(() => addLog(root, 'ab', { date: '12/1', topic: 'x' }), /날짜/);
  assert.throws(() => addLog(root, 'ab', { date: '2026-12-01' }), /한 칸 이상/);
  assert.throws(() => addLog(root, 'geo', { date: '2026-12-01', question: 'x' }), /종류/, 'AI 검색 답변 점검 기록은 내렸다');
  assert.throws(() => addLog(root, 'none', { date: '2026-12-01' }), /종류/);
  assert.equal(loadLogs(root).ab.length, 1);
  assert.throws(() => removeLog(root, 'ab', 'nope'), /찾을 수 없습니다/);
  removeLog(root, 'ab', entry.id);
  assert.equal(loadLogs(root).ab.length, 0);
  assert.deepEqual(setBaseline(root, 'athena-sales', { before: 15.4, review: 2 }), { 'athena-sales': { before: 15, review: 2 } });
  assert.deepEqual(setBaseline(root, 'athena-sales', { before: 0 }), {}, '0이나 빈 값이면 기준을 지운다');
  // 자료가 하나도 없어도 화면이 그릴 수 있는 모양을 돌려준다
  writeFileSync(join(root, '보관함', '현황판', '과제', '고민주제.json'), JSON.stringify({ version: 1, days: { '2026-11-24': { _n: 50, 연락: 30 }, '2026-11-25': { _n: 7, 연락: 2, 건강: 3 }, '2026-12-01': { _n: 10, 연락: 4, 재회: 1 }, 엉뚱: { 연락: 9 } } }));
  const all = loadProjects(root, { works: [], now: Date.parse('2026-12-01T03:00:00Z') });
  assert.equal(all.month, '2026-12');
  assert.match(all.banner.reason, /배너 리스트/);
  assert.match(all.profiles.reason, /수집 자료/);
  // 콘텐츠 주제 후보는 최근 7일(오늘 12-01 포함, 11-25부터)만 합친다. 그 앞 날짜(11-24)는 파일에 있어도 넣지 않는다
  assert.deepEqual(all.topics, { span: 7, from: '2026-11-25', days: ['2026-11-25', '2026-12-01'], totals: [{ name: '연락', count: 6 }, { name: '건강', count: 3 }, { name: '재회', count: 1 }], read: 17 });
  assert.deepEqual([all.recruit.cast, all.recruit.interview], [[], null]);
});

test('카페 내 글 반응: 읽어 둔 내 글에 A·B 표시를 붙여 묶음별 평균을 내고, 닉네임과 표시는 이 PC의 파일에만 적는다', async (t) => {
  const { cafeSummary, loadCafe, setCafeNick, setPostTag } = await import('../lib/projects.mjs');
  const root = mkdtempSync(join(tmpdir(), 'office-cafe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '보관함', '현황판', '과제'), { recursive: true });
  assert.deepEqual(loadCafe(root).posts, [], '읽은 글이 없으면 빈 목록');
  writeFileSync(join(root, '보관함', '현황판', '과제', '카페글.json'), JSON.stringify({ version: 1, updatedAt: '2026-12-01T09:00:00.000Z', nick: '별지기', byLogin: true, days: 90, read: 3000, cut: true, posts: [
    { id: 3, menu: '수다방', subject: '연락이 뜸해졌을 때', date: '2026-12-01', views: 100, comments: 4, likes: 2, url: 'https://cafe.naver.com/f-e/cafes/1/articles/3' },
    { id: 2, menu: '수다방', subject: '상담사 소개', date: '2026-11-30', views: 40, comments: 0, likes: 0, url: 'javascript:alert(1)' },
    { id: 1, menu: '핫플', subject: '애견 카페', date: '2026-11-29', views: 60, comments: 2, likes: 1, url: 'https://cafe.naver.com/f-e/cafes/1/articles/1' }, { id: 'x', subject: '번호 없음' }] }));
  assert.deepEqual(setCafeNick(root, '  별지기  '), { cafeNick: '별지기' });
  assert.deepEqual(setPostTag(root, 3, 'A'), { id: 3, tag: 'A' });
  setPostTag(root, 2, 'B'); setPostTag(root, 1, 'A'); setPostTag(root, 1, '');
  assert.throws(() => setPostTag(root, 'abc', 'A'), /글 번호/);
  const cafe = loadCafe(root);
  assert.deepEqual([cafe.nickSetting, cafe.nick, cafe.byLogin, cafe.read, cafe.cut, cafe.posts.length], ['별지기', '별지기', true, 3000, true, 3]);
  assert.deepEqual(cafe.posts.map((p) => [p.id, p.tag, p.url ? 1 : 0]), [[3, 'A', 1], [2, 'B', 0], [1, '', 1]], '카페 주소가 아닌 링크는 버린다');
  assert.deepEqual([cafe.summary.a, cafe.summary.b.views, cafe.summary.all.count], [{ count: 1, views: 100, comments: 4, likes: 2 }, 40, 3]);
  assert.deepEqual(cafe.summary.menus.map((m) => [m.menu, m.count, m.views]), [['수다방', 2, 70], ['핫플', 1, 60]]);
  assert.equal(cafeSummary([]).a.views, null, '표시한 글이 없으면 평균을 0으로 적지 않는다');
  assert.deepEqual(setCafeNick(root, ''), { cafeNick: '' });
  assert.equal(loadCafe(root).nickSetting, '');
});

// 2026-12-01 집 PC 교차 검증에서 찾은 네 가지: 예정 칸, 같은 닉네임의 다른 그룹, 기록이 없어 빠진 노출 상담사, 빈 값을 0으로 친 평균
test('배너 비교: 예정 칸·다른 그룹의 같은 닉네임은 노출로 치지 않고, 빠진 인원을 알리며, 빈 값은 평균에서 뺀다', () => {
  const P = '2026-11-16', W = '2026-11-23';
  const who = (nick, grade, prev, now) => ({ nick, grade, cat: '타로', history: [...(prev ? [{ w: P, ...prev }] : []), { w: W, ...now }] });
  const full = (s, c, h) => ({ sales: s, consults: c, hours: h });
  const people = [who('니케', '퍼플 2단계', full(500000, 10, 20), full(520000, 11, 21)), who('가', '퍼플 2단계', { sales: 1000000, consults: null, hours: null }, full(1100000, 12, 25)),
    who('나', '퍼플 3단계', full(900000, 10, 20), full(950000, 12, 25)), who('신규', '퍼플 1단계', null, full(300000, 5, 9)), who('예정자', '퍼플 2단계', full(1, 1, 1), full(2, 2, 2))];
  const ledger = [{ start: W, nickname: '니케', group: '그린', banner: '메인', status: '확정' }, { start: W, nickname: '가', group: '퍼플', banner: '메인', status: '확정' }, { start: W, nickname: '나', group: '퍼플', banner: '타로', status: '확정' },
    { start: W, nickname: '신규', group: '퍼플', banner: '타로', status: '확정' }, { start: W, nickname: '예정자', group: '퍼플', banner: '메인', status: '예정' }];
  const week = bannerCompare(ledger, people).weeks.find((w) => w.week === W);
  assert.deepEqual(week.exposed.map((x) => x.nick), ['가', '나'], '그린 니케의 광고는 내 담당 퍼플 니케의 노출이 아니고, 예정 칸은 노출이 아니다');
  assert.equal(week.missing, 1, '기록이 없어 표에서 빠진 노출 상담사(신규) 수를 알린다');
  assert.equal(week.outside, 1, '내 담당과 맞지 않는 광고(그린 니케)는 담당 밖으로 센다');
  assert.deepEqual(week.change.exposed, { sales: 75000, consults: 2, hours: 5 }, '전주 값이 비어 있는 가의 상담 건수·접속 시간은 평균에 넣지 않는다');
  assert.ok(week.compare.every((x) => !['가', '나', '신규'].includes(x.nick)));
  // 그룹을 알 수 없는 기록(확정 기록 등)은 전처럼 닉네임으로 맞춘다
  assert.deepEqual(bannerCompare([{ start: W, nickname: '니케', banner: '메인' }], people).weeks[0].exposed.map((x) => x.nick), ['니케']);
});

// 대표 지시(2026-12-01): 운영 효율 표에 지금 하는 업무 종류가 모두 보여 기준 시간을 적을 수 있어야 한다
test('운영 효율: 등록된 업무 종류는 끝낸 건이 없어도 모두 줄로 보이고, 건수가 없는 줄은 순절감에 넣지 않는다', () => {
  const works = [{ key: 'athena-sales', title: '옛 이름', at: '2026-12-01', activeMs: 120000, calls: 0, rejects: [] }];
  const kinds = [{ key: 'athena-sales', title: '아테나 매출 확인', dept: '아테나관리부' }, { key: 'ad-draft', title: '광고 선정 초안', dept: '광고운영부' }, { key: 'profile-make', title: '상담사 프로필 워드·PPT', dept: '프로필제작부' }, { key: 'free', title: '직접 지시(고정 절차 없음)', dept: '' }];
  const out = efficiency(works, { 'ad-draft': { before: 60, review: 10 } }, { month: '2026-12', kinds });
  assert.deepEqual(out.rows.map((r) => [r.key, r.title, r.dept, r.count, r.before, r.saved]), [['athena-sales', '아테나 매출 확인', '아테나관리부', 1, 10, 6],
    ['ad-draft', '광고 선정 초안', '광고운영부', 0, 60, null], ['profile-make', '상담사 프로필 워드·PPT', '프로필제작부', 0, 90, null], ['free', '직접 지시(고정 절차 없음)', '', 0, 30, null]], '적은 값(광고 60)이 기본값(90)보다 우선하고, 건수가 없는 줄은 순절감이 없다');
  assert.deepEqual([out.total.count, out.total.aiMinutes, out.total.saved, out.total.kinds], [1, 2, 6, 4]);
  assert.equal(efficiency(works, {}, { month: '2026-11', kinds }).rows.length, 4, '끝낸 업무가 없는 달에도 종류는 모두 보인다');
});

// 대표 지시(2026-12-01): 면접은 하루치가 아니라 달마다 누적해 보이고, 달이 바뀌면 새 달이 0부터 쌓인다
test('면접 월별 누적: 달·날짜별로 내 면접을 세고, 달이 바뀌면 새 달이 따로 쌓이며 지난 달은 남는다', () => {
  const { monthStats } = createRequire(import.meta.url)('../shared/보관함/현황판/도구/interview-watch.cjs');
  const row = (day, who, result = '') => ({ nick: 'x', day, who, result });
  const rows = [row('2026-12-01', '나', '합격'), row('2026-12-01', '나', '불합격'), row('2026-12-01', '남'), row('2026-12-03', '나'), row('2026-12-20', '나'), row('2027-01-04', '나', '합격'), row('', '나')];
  const dec = monthStats(rows, '나', '2026-12-05');
  assert.deepEqual(dec['2026-12'], { month: '2026-12', all: 5, mine: 4, pass: 1, fail: 1, pending: 1, days: { '2026-12-01': { mine: 2, pass: 1, fail: 1, pending: 0 }, '2026-12-03': { mine: 1, pass: 0, fail: 0, pending: 1 }, '2026-12-20': { mine: 1, pass: 0, fail: 0, pending: 0 } } });
  assert.deepEqual([dec['2027-01'].mine, dec['2027-01'].pass, Object.keys(dec['2027-01'].days)], [1, 1, ['2027-01-04']], '다음 달은 따로 0부터 센다');
  const shown = interviewMonths({ version: 1, manager: '나', months: { ...dec, '2026-11': { month: '2026-11', all: 30, mine: 9, pass: 4, fail: 3, pending: 0, days: {} } } }, '나');
  assert.deepEqual(shown.map((m) => [m.month, m.mine]), [['2027-01', 1], ['2026-12', 4], ['2026-11', 9]], '최근 달부터, 시트에서 사라진 지난 달도 남는다');
  assert.deepEqual(shown[1].days.map((d) => [d.day, d.mine, d.total]), [['2026-12-01', 2, 2], ['2026-12-03', 1, 3], ['2026-12-20', 1, 4]], '날짜별 줄에 그 달 누적을 붙인다');
  assert.deepEqual(interviewMonths({ version: 1, manager: '남', months: dec }, '나'), [], '다른 담당자의 기록은 보이지 않는다');
  assert.deepEqual(interviewMonths(null, '나'), []);
});

// 2026-12-01 실제 업무 검증에서 찾음: ERP가 막혀 질문에서 멈춘 "상담사 현황 갱신"이 끝낸 업무 1건으로 세어졌다
test('운영 효율: 대표에게 묻고 멈춘 업무는 끝낸 업무로 세지 않는다', () => {
  assert.equal(isFinishedWork({ status: 'done' }, { delivered: true }), true);
  assert.equal(isFinishedWork({ status: 'done', needsReply: true }, { pending: [{ phase: 'preflight' }] }), false);
  assert.equal(isFinishedWork({ status: 'done' }, { pending: [{ phase: 'account' }] }), false);
  assert.equal(isFinishedWork({ status: 'failed' }, null), false);
  assert.equal(isFinishedWork({ status: 'done' }, null), true, '계획 기록이 없는 단순 실행은 상태만 본다');
});
