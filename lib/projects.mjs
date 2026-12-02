// 현황판 "추진 과제" 화면: 운영팀 과제(콘텐츠·GEO, 운영 자동화, 상담사 데이터)에 쓰는 표를 이미 있는 자료로 만든다.
// 모두 이 PC의 파일만 읽는다(AI 호출·외부 전송 0회). 원인을 단정하지 않는다: 비교표는 "함께 놓고 보는 자료"다.
//   배너 비교   : 보관함/현황판/과제/배너이력.json(메인 상담사 배너 리스트 시트를 읽어 둔 것) + 보관함/광고운영/확정기록.json + 상담사 주간 기록
//   프로필 점검 : 보관함/상담사데이터/원본/*.json(홍카페 공개 프로필 수집분) 중 내 담당 상담사
//   고민 주제   : 보관함/현황판/과제/고민주제.json(규정 점검 도구가 주제별 건수만 쌓는다. 글은 저장하지 않는다)
//   섭외·면접   : 보관함/현황판/상담사/아테나.json의 cast, 보관함/현황판/_interview.json의 stats
//   기록장      : 보관함/현황판/과제/기록.json — 제목 A/B, 프로필 문구 변경을 사람이 적는다(AI 검색 답변 점검은 자동화할 수 없어 넣지 않았다)
//   기준 시간   : 보관함/현황판/과제/기준.json — 업무 종류별 "예전에 사람이 하던 시간(분)"
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { vaultDir } from './vault.mjs';
import { boardDir } from './board.mjs';

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
function writeJson(file, data) { mkdirSync(join(file, '..'), { recursive: true }); const tmp = `${file}.tmp`; writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`); renameSync(tmp, file); }
const text = (v, max = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const projectDir = (root) => join(boardDir(root), '과제');
const mtime = (file) => { try { return statSync(file).mtimeMs; } catch { return 0; } };
const avg = (list) => { const v = list.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

// ── 배너 비교 ── 노출 상담사와, 같은 그룹·분야에서 직전 주 매출이 가장 비슷하고 그 주와 직전 주에 광고가 없던 상담사를 같은 수만큼 나란히 놓는다
const BANNER_GROUPS = ['그린', '퍼플'];
const groupOf = (grade) => text(grade, 40).replace(/\s*\d+\s*단계.*$/, '').trim();
// max: 한 주에 보여 줄 노출 상담사 수. 기본은 내 담당 노출 상담사 전체다(담당자가 자기 선생님을 빠짐없이 보도록)
export function bannerCompare(ledger, counselors, { max = Infinity } = {}) {
  // 시트의 "예정" 칸은 아직 정해지지 않은 자리라 노출로 치지 않는다
  const rows = (Array.isArray(ledger) ? ledger : []).filter((r) => r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.start || '')) && text(r.nickname, 60) && text(r.status, 10) !== '예정');
  if (!rows.length) return { weeks: [], reason: '배너 리스트를 아직 읽지 않았습니다. "상담사 현황 갱신해줘"를 한 번 돌리면 메인 상담사 배너 리스트 시트를 읽어 비교표를 만듭니다.' };
  const mine = counselors || [];
  // 같은 닉네임이 그린·퍼플에 따로 있을 수 있다(시트의 "니케(퍼플)"). 광고 칸의 그룹과 상담사 등급의 그룹이 둘 다 분명한데 다르면 다른 사람으로 본다
  const fits = (r, c) => { const a = text(r.group, 10), b = groupOf(c.grade); return !(BANNER_GROUPS.includes(a) && BANNER_GROUPS.includes(b) && a !== b); };
  const adsOf = (c, w) => rows.filter((r) => r.start === w && text(r.nickname, 60) === c.nick && fits(r, c));
  const at = (c, w) => (c.history || []).find((h) => h.w === w) || null;
  const prevWeek = (w) => new Date(Date.parse(`${w}T00:00:00Z`) - 7 * 86400e3).toISOString().slice(0, 10);
  // 주간 기록이 있는 주만 비교할 수 있다(그 앞의 광고 회차는 넘긴다)
  const known = new Set((counselors || []).flatMap((c) => (c.history || []).map((h) => h.w)));
  const weeks = [...new Set(rows.map((r) => r.start))].filter((w) => known.has(w)).sort().reverse();
  if (!weeks.length) return { weeks: [], reason: '배너 리스트의 광고 주와 겹치는 상담사 주간 기록이 아직 없습니다. 상담사 현황 갱신이 매주 쌓이면 비교표가 채워집니다.' };
  const out = [];
  for (const week of weeks.slice(0, 12)) {
    const prev = prevWeek(week);
    const shown = new Set(rows.filter((r) => r.start === week).map((r) => text(r.nickname, 60)));
    const line = (c, banner = '') => { const a = at(c, prev), b = at(c, week); return { nick: c.nick, grade: c.grade, cat: c.cat, banner,
      prev: a ? { sales: num(a.sales), consults: num(a.consults), hours: num(a.hours) } : null, now: b ? { sales: num(b.sales), consults: num(b.consults), hours: num(b.hours) } : null }; };
    const exposedPeople = mine.filter((c) => adsOf(c, week).length);
    const exposed = exposedPeople.map((c) => line(c, [...new Set(adsOf(c, week).map((r) => text(r.banner, 40)))].join('·')));
    const usable = exposed.filter((x) => x.prev && x.now && x.prev.sales != null && x.now.sales != null).slice(0, max);
    // 노출됐지만 그 주나 직전 주의 기록이 없어 표에 못 올린 내 담당 상담사 수(말없이 빠지지 않게 알린다)
    const missing = exposed.length - usable.length;
    const outside = [...shown].filter((n) => !exposedPeople.some((c) => c.nick === n)).length;
    if (!usable.length) { out.push({ week, prev, exposed: [], compare: [], missing, note: exposed.length ? '그 주와 직전 주의 주간 기록이 아직 없습니다(상담사 현황 갱신이 매주 쌓여야 합니다).' : '그 주에 내 담당 상담사의 광고가 없습니다.', outside }); continue; }
    // 비교군: 노출 상담사 한 명마다 같은 그룹·분야에서 직전 주 매출이 가장 가까운 사람 하나(겹치지 않게)
    const taken = new Set();
    const compare = [];
    for (const x of usable) {
      const pool = mine.filter((c) => !adsOf(c, week).length && !adsOf(c, prev).length && !taken.has(c.nick) && groupOf(c.grade) === groupOf(x.grade) && c.cat === x.cat)
        .map((c) => line(c)).filter((y) => y.prev && y.now && y.prev.sales != null && y.now.sales != null)
        .sort((a, b) => Math.abs(a.prev.sales - x.prev.sales) - Math.abs(b.prev.sales - x.prev.sales));
      if (pool[0]) { taken.add(pool[0].nick); compare.push({ ...pool[0], pairOf: x.nick }); }
    }
    // 두 주 값이 모두 있는 사람만 평균에 넣는다(빈 값을 0으로 치면 "0건에서 늘었다"가 되어 평균이 부풀려진다)
    const gap = (y, k) => (y.now[k] == null || y.prev[k] == null ? null : y.now[k] - y.prev[k]);
    const sum = (list) => ({ sales: avg(list.map((y) => gap(y, 'sales'))), consults: avg(list.map((y) => gap(y, 'consults'))), hours: avg(list.map((y) => gap(y, 'hours'))) });
    out.push({ week, prev, exposed: usable, compare, change: { exposed: sum(usable), compare: compare.length ? sum(compare) : null }, outside, missing,
      note: compare.length < usable.length ? `비슷한 비교 상담사를 ${compare.length}명만 찾았습니다(같은 그룹·분야, 그 주와 직전 주에 광고 없음).` : '' });
  }
  return { weeks: out, reason: '' };
}

// ── 프로필 점검 ── 공개 프로필 수집분에서 내 담당 상담사의 빈 항목과, 후기에서 집계된 고민 분야·상담 스타일·키워드
const PROFILE_CHECKS = [['greeting', '인사말', (p) => !text(p.greeting, 20)], ['notice', '상담사 공지', (p) => !text(p.notice, 20)], ['serviceIntro', '서비스 소개', (p) => text(p.serviceIntro, 4000).length < 80],
  ['career', '약력', (p) => !(Array.isArray(p.career) && p.career.length)], ['reading', '리딩 정보', (p) => !(Array.isArray(p.reading) && p.reading.length)], ['price', '요금', (p) => !(num(p.price) > 0)],
  ['hours', '상담 가능 시간 안내', (p) => !text(p.hours, 20)], ['products', '판매 상품', (p) => !(Array.isArray(p.products) && p.products.length)]];
const top = (list, n) => (Array.isArray(list) ? list : []).filter((x) => x && text(x.name, 30)).sort((a, b) => (num(b.cnt) || 0) - (num(a.cnt) || 0)).slice(0, n).map((x) => ({ name: text(x.name, 30), count: num(x.cnt) || 0 }));
export function profileRow(p) {
  return { nick: text(p.nick, 60), kind: p.flag === 'chat' ? '채팅' : '전화', collectedAt: text(p.collectedAt, 30).slice(0, 10), missing: PROFILE_CHECKS.filter(([, , bad]) => bad(p)).map(([, label]) => label),
    fields: top(p.stats?.fields, 5), styles: top(p.stats?.styles, 5), keywords: (Array.isArray(p.stats?.keywords) ? p.stats.keywords : []).map((k) => text(k, 20)).filter(Boolean).slice(0, 8),
    reviews: num(p.reviewStats?.total), intro: text(p.serviceIntro, 4000).length };
}
let profileCache = { key: '', value: null };
function loadProfiles(root, nicks) {
  const dir = join(vaultDir(root), '상담사데이터', '원본');
  if (!existsSync(dir)) return { rows: [], reason: '상담사 공개 프로필 수집 자료(보관함/상담사데이터/원본)가 이 PC에 없습니다.', collected: 0 };
  const key = `${mtime(dir)}:${mtime(join(vaultDir(root), '상담사데이터', '상태.json'))}:${[...nicks].sort().join(',')}`;
  if (profileCache.key === key) return profileCache.value;
  const rows = []; let collected = 0;
  let names = []; try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { names = []; }
  for (const name of names) { const p = readJson(join(dir, name), null); if (!p || typeof p !== 'object') continue; collected++; if (nicks.has(text(p.nick, 60))) rows.push(profileRow(p)); }
  rows.sort((a, b) => b.missing.length - a.missing.length || a.nick.localeCompare(b.nick, 'ko'));
  const value = { rows, collected, reason: '', found: new Set(rows.map((r) => r.nick)).size };
  profileCache = { key, value };
  return value;
}

// ── 기록장 ── 사람이 적는 세 가지 기록(각 300건까지)
export const LOG_KINDS = Object.freeze({
  ab: { title: '제목 A/B', fields: ['date', 'topic', 'titleA', 'titleB', 'place', 'viewsA', 'viewsB', 'clicksA', 'clicksB', 'note'] },
  profile: { title: '프로필 문구 변경', fields: ['date', 'nick', 'change', 'reason', 'note'] },
});
export function loadLogs(root) {
  const raw = readJson(join(projectDir(root), '기록.json'), {});
  return Object.fromEntries(Object.keys(LOG_KINDS).map((k) => [k, (Array.isArray(raw[k]) ? raw[k] : []).filter((e) => e && typeof e.id === 'string').slice(0, 300)]));
}
export function addLog(root, kind, input) {
  const def = LOG_KINDS[kind];
  if (!def) throw new Error('기록 종류가 올바르지 않습니다.');
  const entry = { id: randomBytes(6).toString('hex'), at: new Date().toISOString() };
  for (const f of def.fields) entry[f] = text(String(input?.[f] ?? ''), f === 'note' || f === 'question' || f === 'change' || f === 'reason' ? 400 : 160);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) throw new Error('날짜를 골라 주세요.');
  if (!def.fields.filter((f) => f !== 'date').some((f) => entry[f])) throw new Error('내용을 한 칸 이상 적어 주세요.');
  const logs = loadLogs(root);
  if (logs[kind].length >= 300) throw new Error('기록은 종류마다 300건까지 둡니다. 오래된 기록을 지워 주세요.');
  logs[kind] = [entry, ...logs[kind]];
  writeJson(join(projectDir(root), '기록.json'), logs);
  return entry;
}
export function removeLog(root, kind, id) {
  if (!LOG_KINDS[kind]) throw new Error('기록 종류가 올바르지 않습니다.');
  const logs = loadLogs(root);
  const next = logs[kind].filter((e) => e.id !== id);
  if (next.length === logs[kind].length) throw new Error('기록을 찾을 수 없습니다.');
  logs[kind] = next;
  writeJson(join(projectDir(root), '기록.json'), logs);
  return { removed: true };
}

// ── 카페 내 글 반응(제목 A/B) ── 도구가 읽어 둔 내 글 목록에 사람이 붙인 A(상황형)·B(소개형) 표시를 더해 묶음별 평균을 낸다
export function cafeSummary(posts) {
  const pack = (list) => ({ count: list.length, views: avg(list.map((p) => p.views)), comments: avg(list.map((p) => p.comments)), likes: avg(list.map((p) => p.likes)) });
  const menus = [...new Set(posts.map((p) => p.menu))].map((menu) => ({ menu, ...pack(posts.filter((p) => p.menu === menu)) })).sort((a, b) => b.count - a.count);
  return { a: pack(posts.filter((p) => p.tag === 'A')), b: pack(posts.filter((p) => p.tag === 'B')), all: pack(posts), menus };
}
export function loadCafe(root) {
  const dir = projectDir(root);
  const raw = readJson(join(dir, '카페글.json'), null), tags = readJson(join(dir, '카페글표시.json'), {}), setting = readJson(join(dir, '설정.json'), {});
  const posts = (raw && raw.version === 1 && Array.isArray(raw.posts) ? raw.posts : []).filter((p) => p && Number.isInteger(p.id)).slice(0, 1000)
    .map((p) => ({ id: p.id, menu: text(p.menu, 40), subject: text(p.subject, 160), date: text(p.date, 10), views: num(p.views) || 0, comments: num(p.comments) || 0, likes: num(p.likes) || 0,
      url: /^https:\/\/cafe\.naver\.com\//.test(String(p.url || '')) ? String(p.url).slice(0, 200) : '', tag: tags && (tags[p.id] === 'A' || tags[p.id] === 'B') ? tags[p.id] : '' }));
  return { nickSetting: text(setting?.cafeNick, 40), nick: text(raw?.nick, 40), byLogin: raw?.byLogin === true, updatedAt: text(raw?.updatedAt, 40), days: num(raw?.days), read: num(raw?.read), cut: raw?.cut === true,
    error: raw?.error && text(raw.error.message, 300) ? { at: text(raw.error.at, 40), message: text(raw.error.message, 300) } : null, posts, summary: cafeSummary(posts) };
}
export function setCafeNick(root, nick) {
  const file = join(projectDir(root), '설정.json'), all = readJson(file, {});
  const value = text(String(nick ?? ''), 40);
  if (value) all.cafeNick = value; else delete all.cafeNick;
  writeJson(file, all);
  return { cafeNick: value };
}
export function setPostTag(root, id, tag) {
  const key = Number(id);
  if (!Number.isInteger(key) || key <= 0) throw new Error('글 번호가 올바르지 않습니다.');
  const file = join(projectDir(root), '카페글표시.json'), all = readJson(file, {});
  if (tag === 'A' || tag === 'B') all[key] = tag; else delete all[key];
  writeJson(file, all);
  return { id: key, tag: all[key] || '' };
}

// ── 운영 효율 ── 업무 종류별 건수·AI 작업 시간과, 적어 둔 "예전에 사람이 하던 시간"으로 순절감 시간을 계산한다(검수 시간은 사람이 적은 값만 쓴다)
// 기준 시간 기본값(분/건): 담당자가 적기 전에 쓰는 어림값이다. 사람이 같은 일을 손으로 할 때 걸릴 시간을 업무 성격으로 잡은 것이고 실측이 아니다.
// 화면에서 고치면 그 값이 우선한다. 지우면 다시 기본값으로 돌아간다
export const DEFAULT_BASELINES = Object.freeze({
  'athena-watch': { before: 25, review: 5 }, 'athena-daily': { before: 30, review: 5 }, 'athena-sales': { before: 10, review: 2 }, 'athena-incentive': { before: 10, review: 2 }, 'athena-status': { before: 40, review: 5 },
  'counselor-watch': { before: 40, review: 5 }, 'interview-watch': { before: 5, review: 1 }, 'cafe-posts': { before: 15, review: 2 },
  'kkoribyeol-posts-comments': { before: 90, review: 15 }, 'care-mail-collect': { before: 60, review: 10 }, 'care-mail-prepare': { before: 180, review: 30 }, 'care-mail-send': { before: 30, review: 10 },
  'ad-draft': { before: 90, review: 20 }, 'ad-confirm': { before: 15, review: 5 }, 'profile-make': { before: 90, review: 15 }, 'policy-sync': { before: 30, review: 5 }, 'asset-weekly-collect': { before: 120, review: 10 },
  'aitrend-daily': { before: 45, review: 10 }, 'ops-self-eval': { before: 40, review: 10 }, free: { before: 30, review: 10 },
});
export function loadBaselines(root) { const raw = readJson(join(projectDir(root), '기준.json'), {}); return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}; }
export function setBaseline(root, key, input) {
  const k = text(key, 80);
  if (!k) throw new Error('업무 종류가 없습니다.');
  const before = Number(input?.before), review = Number(input?.review);
  const all = loadBaselines(root);
  if (!(before > 0)) delete all[k];
  else all[k] = { before: Math.min(100000, Math.round(before)), review: review > 0 ? Math.min(100000, Math.round(review)) : 0 };
  writeJson(join(projectDir(root), '기준.json'), all);
  return all;
}
// 반려 사유를 글자로 나눈다(규칙으로만 나누므로 틀릴 수 있다. 화면에 그렇게 적는다)
export function rejectKind(reason) {
  const t = String(reason || '');
  if (/건수|개수|\d+\s*건만|누락|미달|빠졌/.test(t)) return '건수·누락';
  if (/사실|오류|틀렸|불일치|다르|잘못/.test(t)) return '사실 오류';
  if (/출처|근거|자료가 없|확인할 수 없|링크/.test(t)) return '근거·자료 부족';
  if (/표현|문체|형식|표기|말투|금지/.test(t)) return '표현·형식';
  return '기타';
}
// 끝낸 업무로 셀 것인가: 실행은 끝났어도 대표에게 묻고 멈춘 업무(로그인·접속 문제, 결정 대기)는 끝낸 업무가 아니다
export const isFinishedWork = (head, orch) => Boolean(head && head.status === 'done' && !head.needsReply && !(orch && Array.isArray(orch.pending) && orch.pending.length));
// works: [{ key, title, at, activeMs, calls, rejects:[사유…] }] — 서버가 실행 기록에서 모아 준다
// kinds: [{ key, title, dept }] — 지금 등록된 업무 종류(고정 절차) 전체. 이 기간에 한 건도 안 끝난 종류도 줄로 보여 기준 시간을 미리 적어 둘 수 있게 한다
export function efficiency(works, baselines, { month = '', kinds: catalog = [] } = {}) {
  const groups = new Map();
  const known = new Map((catalog || []).filter((k) => k && text(k.key, 80)).map((k) => [k.key, k]));
  for (const w of works || []) {
    if (month && String(w.at || '').slice(0, 7) !== month) continue;
    const g = groups.get(w.key) || { key: w.key, title: known.get(w.key)?.title || w.title, dept: text(known.get(w.key)?.dept, 40), count: 0, aiMinutes: 0, calls: 0, rejected: 0 };
    g.count++; g.aiMinutes += (num(w.activeMs) || 0) / 60000; g.calls += num(w.calls) || 0; if ((w.rejects || []).length) g.rejected++;
    groups.set(w.key, g);
  }
  for (const k of known.values()) if (!groups.has(k.key)) groups.set(k.key, { key: k.key, title: text(k.title, 80) || k.key, dept: text(k.dept, 40), count: 0, aiMinutes: 0, calls: 0, rejected: 0 });
  const rows = [...groups.values()].map((g) => { const own = baselines[g.key] || null, b = own || DEFAULT_BASELINES[g.key] || null;
    const ai = Math.round(g.aiMinutes * 10) / 10;
    return { ...g, aiMinutes: ai, before: b ? b.before : null, review: b ? b.review : null, isDefault: !own && !!b, saved: b && g.count ? Math.round((b.before * g.count - (ai + (b.review || 0) * g.count)) * 10) / 10 : null };
  }).sort((a, b) => b.count - a.count || (a.key === 'free') - (b.key === 'free') || String(a.dept).localeCompare(String(b.dept), 'ko') || String(a.title).localeCompare(String(b.title), 'ko'));
  const kinds = {};
  for (const w of works || []) { if (month && String(w.at || '').slice(0, 7) !== month) continue; for (const r of w.rejects || []) { const k = rejectKind(r); kinds[k] = (kinds[k] || 0) + 1; } }
  const counted = rows.filter((r) => r.saved != null);
  return { month, rows, rejectKinds: kinds, total: { count: rows.reduce((s, r) => s + r.count, 0), aiMinutes: Math.round(rows.reduce((s, r) => s + r.aiMinutes, 0) * 10) / 10, saved: counted.length ? Math.round(counted.reduce((s, r) => s + r.saved, 0) * 10) / 10 : null, unknown: rows.filter((r) => r.count && r.saved == null).length, noBaseline: rows.filter((r) => r.before == null).length, kinds: rows.length } };
}

const TOPIC_DAYS = 7;
// 달마다 누적한 면접 통계(면접 도구가 쌓는다). 최근 달부터, 날짜별 줄에는 그 달 1일부터의 누적 건수를 붙인다. 담당자가 다르면 보이지 않는다
export function interviewMonths(raw, manager) {
  if (!raw || raw.version !== 1 || !raw.months || typeof raw.months !== 'object' || (manager && raw.manager && raw.manager !== manager)) return [];
  return Object.entries(raw.months).filter(([m, v]) => /^\d{4}-\d{2}$/.test(m) && v && typeof v === 'object').sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24).map(([month, v]) => {
    let run = 0;
    const days = Object.entries(v.days && typeof v.days === 'object' ? v.days : {}).filter(([d, c]) => d.startsWith(month) && /^\d{4}-\d{2}-\d{2}$/.test(d) && c && typeof c === 'object').sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, c]) => { run += num(c.mine) || 0; return { day, mine: num(c.mine) || 0, pass: num(c.pass) || 0, fail: num(c.fail) || 0, pending: num(c.pending) || 0, total: run }; });
    return { month, all: num(v.all) || 0, mine: num(v.mine) || 0, pass: num(v.pass) || 0, fail: num(v.fail) || 0, pending: num(v.pending) || 0, days };
  });
}
// ── 한데 모으기 ──
export function loadProjects(root, { works = [], kinds = [], now = Date.now() } = {}) {
  const board = boardDir(root);
  const cs = readJson(join(board, '상담사', '상담사.json'), null);
  const counselors = cs && cs.version === 1 && Array.isArray(cs.counselors) ? cs.counselors.filter((c) => c && text(c.nick, 60)) : [];
  const athena = readJson(join(board, '상담사', '아테나.json'), null);
  const interview = readJson(join(board, '_interview.json'), null);
  const topicsRaw = readJson(join(projectDir(root), '고민주제.json'), null);
  const month = new Date(now + 9 * 3600e3).toISOString().slice(0, 7);
  const days = topicsRaw && topicsRaw.version === 1 && topicsRaw.days && typeof topicsRaw.days === 'object' ? topicsRaw.days : {};
  // 콘텐츠 주제 후보는 최근 7일(오늘 포함)의 글로 본다. 그 앞 날짜는 파일에 남아 있어도 합치지 않는다
  const totals = {};
  const topicFrom = new Date(now + 9 * 3600e3 - (TOPIC_DAYS - 1) * 86400e3).toISOString().slice(0, 10);
  const topicDays = Object.fromEntries(Object.entries(days).filter(([day, counts]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= topicFrom && counts && typeof counts === 'object'));
  for (const [day, counts] of Object.entries(topicDays)) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && counts && typeof counts === 'object') for (const [k, v] of Object.entries(counts)) if (!k.startsWith('_') && num(v)) totals[text(k, 30)] = (totals[text(k, 30)] || 0) + v;
  const cast = athena && athena.cast && typeof athena.cast === 'object' ? Object.entries(athena.cast).filter(([k, v]) => text(k, 30) && num(v) != null).map(([k, v]) => ({ label: text(k, 30), count: v })) : [];
  return { manager: text(cs?.manager, 40), month,
    banner: (() => { const sheet = readJson(join(projectDir(root), '배너이력.json'), null), own = readJson(join(vaultDir(root), '광고운영', '확정기록.json'), null);
      const out = bannerCompare([...(sheet && Array.isArray(sheet.history) ? sheet.history : []), ...(Array.isArray(own) ? own : [])], counselors);
      return { ...out, source: sheet ? { updatedAt: text(sheet.updatedAt, 40), firstWeek: text(sheet.firstWeek, 12), lastWeek: text(sheet.lastWeek, 12), rows: Array.isArray(sheet.history) ? sheet.history.length : 0 } : null }; })(),
    efficiency: efficiency(works, loadBaselines(root), { month, kinds }),
    efficiencyAll: efficiency(works, loadBaselines(root), { kinds }),
    recruit: { cast, castAt: text(athena?.updatedAt, 40), months: interviewMonths(readJson(join(projectDir(root), '면접월별.json'), null), text(cs?.manager, 40) || text(interview?.manager, 40)), interview: interview && interview.stats && typeof interview.stats === 'object' ? { month: text(interview.stats.month, 7), mine: num(interview.stats.mine), pass: num(interview.stats.pass), fail: num(interview.stats.fail), pending: num(interview.stats.pending), upcoming: num(interview.stats.upcoming), all: num(interview.stats.all) } : null, interviewAt: text(interview?.updatedAt, 40) },
    profiles: loadProfiles(root, new Set(counselors.map((c) => text(c.nick, 60)))),
    topics: { span: TOPIC_DAYS, from: topicFrom, days: Object.keys(topicDays).sort(), totals: Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })), read: Object.values(topicDays).reduce((s, c) => s + (num(c?._n) || 0), 0) },
    cafe: loadCafe(root),
    logs: loadLogs(root) };
}
