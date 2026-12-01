#!/usr/bin/env node
// 상담사 현황 갱신: 내 담당 상담사의 ERP 실적(지난주·이번 달)을 읽어 현황판 상담사 화면(보관함/현황판/상담사/상담사.json)에 올린다.
// ERP는 상담사관리 수집 도구(보관함/상담사관리/도구/erp-collect.cjs)로 읽는다(읽기 전용, AI 없음). 이 도구는 그 결과를 상담사별로 정리하고
// 주마다의 값을 쌓아 둔다(ERP는 지난주와 전주만 보여 주므로, 쌓아 둔 기록이 그 앞 주들의 추이가 된다).
//
//   node 보관함/현황판/도구/counselor-watch.cjs [--out <결과.json>]
//   node 보관함/현황판/도구/counselor-watch.cjs --check      ERP 로그인만 확인(시작 전 점검용)
//
// 메일 주소는 읽은 자리에서 버린다. 고객 이름·연락처는 수집 도구가 처음부터 읽지 않는다.
// 아테나에서 올린 "챙길 것"과 광고 확정 기록은 여기서 합치지 않고, 화면을 열 때 서버가 그때의 파일에서 찾아 붙인다.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : ''; };
const fail = (message) => { console.error(message); process.exit(1); };
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
const KEEP_WEEKS = 53;

const erpTool = path.join(__dirname, '..', '..', '상담사관리', '도구', 'erp-collect.cjs');
const storeFile = path.join(__dirname, '..', '상담사', '상담사.json');
if (!fs.existsSync(erpTool)) fail('ERP 수집 도구(보관함/상담사관리/도구/erp-collect.cjs)가 없습니다. 상담사관리부 도구가 있는 PC에서 실행해 주세요.');

function runErp(extra) {
  const r = spawnSync(process.execPath, [erpTool, ...extra], { encoding: 'utf8', timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, text: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

if (args.includes('--check')) {
  const r = runErp(['--check']);
  if (!r.ok) fail(r.text.split('\n').pop() || 'ERP 로그인을 확인하지 못했습니다.');
  console.log('점검 통과: ERP 로그인 확인');
  process.exit(0);
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const peak = (p) => (p && p.label ? `${p.label}${typeof p.count === 'number' ? ` (${p.count}회)` : ''}` : '');
// 수집 결과의 한 명을 화면용 값으로(메일 주소는 옮기지 않는다)
function shape(c) {
  const w = c.지난주 || {}, m = c.같은기간비교 || {}, a = c.분석 || null;
  const risk = a?.vipByStatus ? Object.entries(a.vipByStatus).filter(([k]) => /위험|RISK|DANGER|HIGH/i.test(k)).reduce((s, [, v]) => s + (Number(v) || 0), 0) : null;
  return { nick: String(c.예명 || '').trim(), grade: String(c.등급 || '').trim(), cat: String(c.분야 || '').trim(),
    week: { sales: num(w.매출), salesDiff: num(w.매출증감), consults: num(w.상담건수), consultsDiff: num(w.상담건수증감), missed: num(w.부재중), unanswered: num(w.미답후기), hours: num(w.접속시간), hoursDiff: num(w.접속증감시간) },
    month: { sales: num(m.이번달매출), prevSales: num(m.지난달매출), consults: num(m.이번달상담), prevConsults: num(m.지난달상담) },
    analysis: a ? { regulars30: num(a.regulars30), revisitRate: num(a.revisitRate), vipTotal: num(a.vipTotal), riskCount: risk, riskDaysMax: num(a.riskDaysMax),
      consults30: num(a.consult30?.count), avgSeconds: num(a.consult30?.avgSeconds), reviewAvg: num(a.reviews?.avgScore), reviewCount: num(a.reviews?.count),
      accessPeak: peak(a.accessPeak14), callPeak: peak(a.callPeak14) } : null };
}

const started = Date.now();
const tmp = path.join(os.tmpdir(), `aio-counselor-${process.pid}-${Date.now()}.json`);
let collected;
try {
  const r = runErp(['--all', '--out', tmp]);
  if (!r.ok) {
    const message = r.text.split('\n').filter(Boolean).pop() || 'ERP 자료를 읽지 못했습니다.';
    // 화면에 사유를 남긴다(지난 기록은 그대로 둔다)
    const prev = readJson(storeFile, null);
    if (prev && prev.version === 1) { fs.writeFileSync(storeFile, `${JSON.stringify({ ...prev, error: { at: new Date().toISOString(), message: message.slice(0, 300) } }, null, 1)}\n`); }
    fail(message);
  }
  collected = readJson(tmp, null);
} finally { fs.rmSync(tmp, { force: true }); }
if (!collected || !Array.isArray(collected.상담사)) fail('ERP 수집 결과를 읽지 못했습니다.');

const base = collected.기준 || {};
const weekStart = (String(base.지난주 || '').match(/\d{4}-\d{2}-\d{2}/) || [''])[0];
if (!weekStart) fail('ERP 수집 결과에 지난주 기간이 없습니다.');
const prevStart = (String(base.전주 || '').match(/\d{4}-\d{2}-\d{2}/) || [''])[0];
const back = (cur, diff) => (cur == null || diff == null ? null : Math.round((cur - diff) * 10) / 10);
const prev = readJson(storeFile, null);
const before = new Map((prev && prev.version === 1 && Array.isArray(prev.counselors) ? prev.counselors : []).map((c) => [c.nick, c]));
const counselors = collected.상담사.map(shape).filter((c) => c.nick).map((c) => {
  const history = (before.get(c.nick)?.history || []).filter((h) => h && h.w !== weekStart);
  history.push({ w: weekStart, sales: c.week.sales, consults: c.week.consults, hours: c.week.hours, missed: c.week.missed, unanswered: c.week.unanswered });
  // 전주 값은 ERP가 준 증감에서 되살린다(처음 읽은 날에도 두 주를 비교할 수 있게). 이미 쌓아 둔 전주 기록이 있으면 그대로 둔다
  if (prevStart && !history.some((h) => h.w === prevStart)) history.push({ w: prevStart, sales: back(c.week.sales, c.week.salesDiff), consults: back(c.week.consults, c.week.consultsDiff), hours: back(c.week.hours, c.week.hoursDiff), missed: null, unanswered: null });
  history.sort((a, b) => String(a.w).localeCompare(String(b.w)));
  return { ...c, history: history.slice(-KEEP_WEEKS) };
});
// 이번에 목록에 없는 상담사(담당이 바뀌었거나 단계 밖)는 기록만 남겨 둔다
const gone = [...before.values()].filter((c) => !counselors.some((n) => n.nick === c.nick)).map((c) => ({ ...c, gone: c.gone || new Date().toISOString().slice(0, 10) })).filter((c) => (c.history || []).length).slice(0, 300);
const store = { version: 1, updatedAt: new Date().toISOString(), source: 'ERP', manager: String(base.담당자 || ''),
  periods: { week: String(base.지난주 || ''), prevWeek: String(base.전주 || ''), month: String(base.이번달같은기간 || ''), prevMonth: String(base.지난달같은기간 || '') },
  error: null, notes: [`담당 상담사 ${counselors.length}명`],
  counselors, gone };
fs.mkdirSync(path.dirname(storeFile), { recursive: true });
const tmpStore = `${storeFile}.tmp`;
fs.writeFileSync(tmpStore, `${JSON.stringify(store, null, 1)}\n`);
fs.renameSync(tmpStore, storeFile);

// ERP의 미확인 경고 상담사(내 담당)를 현황판의 판 하나로 올린다(보관함/현황판/erp.json). 읽지 못했으면 지난 판을 그대로 둔다
let warned = null;
if (Array.isArray(collected.경고)) {
  const panelFile = path.join(__dirname, '..', 'erp.json');
  const old = readJson(panelFile, null);
  const oldCard = old && old.version === 1 && old.manager === store.manager ? (old.cards || []).find((c) => c.id === 'warning') : null;
  const seen = new Map(((oldCard && oldCard.items) || []).map((i) => [i.key, i]));
  const erp = String(readJson(path.join(path.dirname(erpTool), '설정.json'), {}).erp || '').replace(/\/+$/, '');
  const items = collected.경고.filter((w) => w && w.예명).map((w) => ({ key: `W:${w.예명}`, name: w.예명,
    sub: [w.분야, w.등급, w.마지막접속 ? `마지막 접속 ${w.마지막접속}` : '', typeof w.이번달접속시간 === 'number' ? `이번 달 접속 ${w.이번달접속시간}시간` : ''].filter(Boolean).join(' · ').slice(0, 190),
    tags: [...(w.사유 || []).map((r) => String(r).slice(0, 40)), ...(w.안내함 ? ['안내함'] : [])].slice(0, 5), date: String(w.등록일 || ''),
    firstSeen: seen.get(`W:${w.예명}`)?.firstSeen || store.updatedAt, isNew: !!oldCard && !!oldCard.checkedAt && !seen.has(`W:${w.예명}`) }));
  const panel = { version: 1, id: 'erp', title: 'ERP 경고 상담사', source: 'ERP', manager: store.manager, updatedAt: store.updatedAt, error: null,
    cards: [{ id: 'warning', title: '미확인 경고 상담사', hint: 'ERP가 매일 계산하는 조치 필요 상담사 중 내 담당(가입 뒤 기록 없음, 오래 미접속 등)', when: '상담사 현황 갱신 때', link: /^https:\/\//.test(erp) ? `${erp}/warning-counselors` : '', checkedAt: store.updatedAt, note: `내 담당 ${counselors.length}명 중`, items }] };
  const tmpPanel = `${panelFile}.tmp`;
  fs.writeFileSync(tmpPanel, `${JSON.stringify(panel, null, 1)}\n`);
  fs.renameSync(tmpPanel, panelFile);
  warned = items.length;
}

// 메인 상담사 배너 리스트(구글 시트)를 광고 수집 도구로 읽어 배너 이력을 남긴다(읽기 전용: 시트를 내려받기만 한다). 추진 과제의 배너 비교표가 읽는다
let banners = null;
{
  const adTool = path.join(__dirname, '..', '..', '광고운영', '도구', 'ad-collect.cjs');
  if (fs.existsSync(adTool)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-banner-'));
    try {
      const r = spawnSync(process.execPath, [adTool, '--out', dir, '--skip-athena'], { encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
      const got = r.status === 0 ? readJson(path.join(dir, '이력.json'), null) : null;
      if (got && Array.isArray(got.history)) {
        const rows = got.history.filter((h) => h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.start || '')) && String(h.nickname || '').trim())
          .map((h) => ({ start: h.start, end: String(h.end || ''), group: String(h.group || ''), channel: String(h.channel || ''), banner: String(h.banner || ''), nickname: String(h.nickname).trim(), status: String(h.status || '') }));
        const file = path.join(__dirname, '..', '과제', '배너이력.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), source: '메인 상담사 배너 리스트(구글 시트)', firstWeek: got.firstWeek || '', lastWeek: got.lastWeek || '', history: rows })}\n`);
        fs.renameSync(`${file}.tmp`, file);
        banners = rows.length;
      }
    } catch { banners = null; }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
}

const seconds = Math.round((Date.now() - started) / 1000);
const result = { ok: true, banners, warned, counselors: counselors.length, week: store.periods.week, weeksKept: Math.max(0, ...counselors.map((c) => c.history.length)), seconds };
if (opt('out')) { fs.mkdirSync(path.dirname(path.resolve(opt('out'))), { recursive: true }); fs.writeFileSync(opt('out'), `${JSON.stringify(result, null, 1)}\n`); }
console.log(`상담사 현황 갱신 완료: ${counselors.length}명, 지난주 ${store.periods.week}, 쌓인 주 ${result.weeksKept}주, ${seconds}초`);
console.log(warned == null ? 'ERP 경고 상담사는 읽지 못해 지난 내용을 그대로 두었습니다.' : `ERP 미확인 경고 상담사(내 담당): ${warned}명`);
console.log(banners == null ? '배너 리스트 시트는 읽지 못해 지난 이력을 그대로 두었습니다.' : `배너 리스트 이력: ${banners}건`);
console.log('현황판 → 상담사 화면에서 확인합니다.');
