#!/usr/bin/env node
// 금일 면접 상담사 확인: 면접 배정 구글 시트에서 오늘 면접 중 본인(현황판 담당자)이 면접자인 건만 읽어 현황판(보관함/현황판/_interview.json)에 올린다.
// Aside 브라우저의 구글 로그인으로 시트를 내려받기만 한다(읽기 전용: 시트를 열어 고치거나 저장하지 않는다). AI를 쓰지 않는다.
//
//   node 보관함/현황판/도구/interview-watch.cjs [--out <결과.json>]
//   node 보관함/현황판/도구/interview-watch.cjs --check      시트를 읽을 수 있는지만 확인(시작 전 점검용)
//
// 시트 주소: 같은 폴더의 설정.json {"interviewSheet":"https://docs.google.com/spreadsheets/d/…/edit?gid=0", "googleUser": 0}
//   googleUser는 Aside에 구글 계정이 여럿일 때 몇 번째 계정으로 읽을지(0부터, 없으면 기본 계정)
// 연락처·경력·소개 상담사·특이사항·드라이브 링크는 읽은 자리에서 버리고, 예명·분야·면접 시각·면접자·결과·등록 상태만 남긴다.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] ?? '') : ''; };
const board = opt('vault') || path.join(__dirname, '..');
const panelFile = path.join(board, '_interview.json');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`); fs.renameSync(tmp, file); };
const checkOnly = args.includes('--check');
const TITLE = '금일 면접', CARD = '금일 면접 상담사', WHEN = '매일 09:00 · 10:00';
const HINT = '면접 배정 시트에서 오늘 내가 면접자로 들어가는 지원자';
const emptyPanel = (manager) => ({ version: 1, id: 'interview', title: TITLE, source: '구글 시트', manager, updatedAt: '', error: null, cards: [{ id: 'today', title: CARD, hint: HINT, when: WHEN, link: '', checkedAt: '', note: '', items: [] }] });
function fail(message) {
  if (!checkOnly) { const panel = readJson(panelFile, null) || emptyPanel(''); panel.error = { at: new Date().toISOString(), message }; try { writeJson(panelFile, panel); } catch { /* 기록하지 못해도 사유는 출력한다 */ } }
  console.error(message); process.exit(1);
}

const config = readJson(path.join(__dirname, '설정.json'), {});
const sheetUrl = String(opt('sheet') || config.interviewSheet || '');
const sheetId = (sheetUrl.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/) || [])[1] || '';
const gid = (sheetUrl.match(/[?#&]gid=(\d+)/) || [])[1] || '0';
const user = Number.isInteger(Number(config.googleUser)) && String(config.googleUser ?? '') !== '' ? Number(config.googleUser) : null;
const manager = String(readJson(path.join(board, '설정.json'), {}).manager || '').trim();
const SHEET = '면접 시트를 열지 못했습니다. Aside 브라우저의 구글 계정이 그 시트를 볼 수 있는지 확인한 뒤 "확인했어"라고 답해 주세요.';

function asideBin() {
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Aside', 'CLI', 'current', 'aside.exe') : '';
  const home = path.join(process.env.HOME || process.env.USERPROFILE || '', '.aside', 'bin', 'aside');
  for (const p of [local, home]) if (p && fs.existsSync(p)) return p;
  return 'aside';
}
function download() {
  const url = `https://docs.google.com/spreadsheets/${user === null ? '' : `u/${user}/`}d/${sheetId}/export?format=csv&gid=${gid}`;
  const code = `
const aioRes = await fetch(${JSON.stringify(url)});
const aioType = aioRes.headers.get('content-type') || '';
if (!aioRes.ok || !/csv/.test(aioType)) console.log('AIO_RESULT' + JSON.stringify({ error: 'sheet', status: aioRes.status }) + 'AIO_END');
else if (${checkOnly ? 'true' : 'false'}) console.log('AIO_RESULT' + JSON.stringify({ ok: true }) + 'AIO_END');
else console.log('AIO_RESULT' + JSON.stringify({ text: await aioRes.text() }) + 'AIO_END');
`;
  const r = spawnSync(asideBin(), ['repl', '--json', '--file', '-'], { input: code, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 120000 });
  if (r.error) fail(`Aside를 실행하지 못했습니다(${r.error.message}). Aside 앱과 CLI가 설치돼 있는지 확인해 주세요.`);
  let parsed; try { parsed = JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch { fail('Aside 응답을 읽지 못했습니다(면접 시트).'); }
  const text = (parsed.run?.content || []).map((c) => c.text || '').join('\n');
  const at = text.indexOf('AIO_RESULT');
  if (at < 0) fail(`면접 시트를 읽지 못했습니다: ${String(parsed.run?.error || '').slice(-200) || '응답 없음'}`);
  const end = text.indexOf('AIO_END', at);
  return JSON.parse(text.slice(at + 10, end < 0 ? undefined : end));
}

// CSV 한 장을 줄·칸으로(따옴표 안의 쉼표·줄바꿈을 지킨다)
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();
// "2026. 1. 9", "2026-01-09", "2026/1/9", "1/9", "1월 9일" → YYYY-MM-DD(해가 없으면 올해)
function dayOf(value, year) {
  const t = clean(value);
  let m = t.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (!m) { const s = t.match(/^(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?\.?$/); if (s) m = [null, String(year), s[1], s[2]]; }
  if (!m) return '';
  const mo = Number(m[2]), d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
}
// "11시", "오후 2시 30분", "14:30" → 줄 세우는 데 쓸 분(읽지 못하면 맨 뒤)
function minutesOf(value) {
  const t = clean(value);
  let m = t.match(/(\d{1,2})\s*:\s*(\d{2})/) || t.match(/(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?/);
  if (!m) return 24 * 60;
  let h = Number(m[1]); const min = m[3] ? 30 : Number(m[2] || 0);
  if (/오후|pm/i.test(t) && h < 12) h += 12;
  return h * 60 + min;
}

function main() {
  if (!sheetId) fail('면접 시트 주소가 없습니다. 보관함/현황판/도구/설정.json에 "interviewSheet":"https://docs.google.com/spreadsheets/d/…"를 적어 주세요.');
  if (!manager && !checkOnly) fail('담당자 이름이 정해지지 않았습니다. 현황판 화면(대시보드 → 현황판)에서 본인 이름을 고르거나 적은 뒤 다시 실행해 주세요.');
  const got = download();
  if (got.error) fail(SHEET);
  if (checkOnly) { console.log('면접 시트 읽기 확인됨'); return; }
  const rows = parseCsv(got.text || '');
  // 머리글 줄: "예명"과 "면접가능일"이 함께 있는 첫 줄(위쪽 안내 줄은 건너뛴다)
  const headAt = rows.findIndex((r) => r.some((c) => clean(c) === '예명') && r.some((c) => /면접\s*가능\s*일/.test(clean(c))));
  if (headAt < 0) fail('면접 시트에서 머리글(예명·면접가능일)을 찾지 못했습니다. 시트 구성이 바뀌었는지 확인해 주세요.');
  const head = rows[headAt].map(clean);
  const col = (re) => head.findIndex((h) => re.test(h));
  const at = { nick: col(/^예명$/), cat: col(/^분야$/), day: col(/면접\s*가능\s*일/), time: col(/면접\s*가능\s*시간/), who: col(/^면접자$/), result: col(/면접\s*결과/), state: col(/등록\s*상태/), stage: col(/배정\s*단계/), no: col(/^순번$/) };
  if (at.nick < 0 || at.day < 0) fail('면접 시트에서 필요한 칸(예명·면접가능일)을 찾지 못했습니다.');
  const now = new Date(Date.now() + 9 * 3600e3), today = now.toISOString().slice(0, 10), tomorrow = new Date(now.getTime() + 86400e3).toISOString().slice(0, 10);
  const pick = (r, i) => (i >= 0 ? clean(r[i]) : '');
  const all = rows.slice(headAt + 1).map((r) => ({ nick: pick(r, at.nick), cat: pick(r, at.cat), day: dayOf(pick(r, at.day), now.getUTCFullYear()), time: pick(r, at.time), who: pick(r, at.who), result: pick(r, at.result), state: pick(r, at.state), stage: pick(r, at.stage), no: pick(r, at.no) })).filter((x) => x.nick && x.day);
  const todays = all.filter((x) => x.day === today).sort((a, b) => minutesOf(a.time) - minutesOf(b.time) || a.nick.localeCompare(b.nick, 'ko'));
  // 본인(현황판 담당자)이 면접자인 건만 올린다. 다른 사람이 들어가는 면접과 면접자가 정해지지 않은 건은 건수로만 알린다
  const mineRows = todays.filter((x) => x.who === manager), mine = mineRows.length;
  const mineTomorrow = all.filter((x) => x.day === tomorrow && x.who === manager).length;
  const nowIso = new Date().toISOString();
  const old = readJson(panelFile, null);
  const before = old && old.version === 1 ? (old.cards || []).find((c) => c.id === 'today') : null;
  const seen = new Map(((before && before.items) || []).map((i) => [i.key, i]));
  const items = mineRows.map((x) => {
    const key = `I:${x.day}:${x.no && x.no !== '-' ? x.no : x.nick}:${x.time}`.slice(0, 118);
    return { key, name: `[${x.cat || '분야 미정'}] ${x.nick}`.slice(0, 190),
      sub: [x.time || '시간 미정', x.result ? `결과 ${x.result}` : '', x.stage].filter(Boolean).join(' · ').slice(0, 190),
      tags: [...(x.result ? [x.result.slice(0, 38)] : ['면접 예정']), ...(x.state ? [x.state.slice(0, 38)] : [])].slice(0, 5),
      date: x.day, firstSeen: seen.get(key)?.firstSeen || nowIso, isNew: !!before && !!before.checkedAt && String(before.checkedAt).slice(0, 10) === nowIso.slice(0, 10) && !seen.has(key) };
  });
  // 이번 달 면접 통계(숫자만): 추진 과제 화면의 섭외·면접 진행에 쓴다
  const monthKey = today.slice(0, 7), inMonth = all.filter((x) => x.day.slice(0, 7) === monthKey), mineMonth = inMonth.filter((x) => x.who === manager);
  const stats = { month: monthKey, all: inMonth.length, mine: mineMonth.length, pass: mineMonth.filter((x) => /합격/.test(x.result) && !/불합격/.test(x.result)).length, fail: mineMonth.filter((x) => /불합격/.test(x.result)).length,
    pending: mineMonth.filter((x) => !x.result && x.day <= today).length, upcoming: all.filter((x) => x.who === manager && x.day > today).length };
  const panel = { ...emptyPanel(manager), updatedAt: nowIso, error: null, stats };
  // 달마다 누적한 면접 통계(숫자만, 이름 없음): 추진 과제 화면이 달을 골라 본다. 시트에 있는 달은 이번에 센 값으로 바꾸고,
  // 시트에서 사라진 지난 달은 마지막으로 센 값을 그대로 둔다. 달이 바뀌면 새 달이 0부터 쌓인다. 담당자가 바뀌면 처음부터 다시 쌓는다
  {
    const file = path.join(board, '과제', '면접월별.json');
    const kept = readJson(file, null);
    const months = kept && kept.version === 1 && kept.manager === manager && kept.months && typeof kept.months === 'object' ? kept.months : {};
    Object.assign(months, monthStats(all, manager, today));
    const keep = Object.keys(months).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort().slice(-24);
    writeJson(file, { version: 1, updatedAt: nowIso, manager, note: '달·날짜별 면접 건수만 둔다(지원자 이름·연락처는 저장하지 않는다)', months: Object.fromEntries(keep.map((m) => [m, months[m]])) });
  }
  panel.cards = [{ id: 'today', title: CARD, hint: HINT, when: WHEN, link: `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${gid}`, checkedAt: nowIso,
    note: [`${Number(today.slice(5, 7))}월 ${Number(today.slice(8))}일 ${manager} 면접 ${mine}건(전체 ${todays.length}건 중)`, `면접자 미정 ${todays.filter((x) => !x.who).length}건`, `내일 내 면접 ${mineTomorrow}건`].join(' · '), items }];
  writeJson(panelFile, panel);
  const out = opt('out');
  const result = { ok: true, date: today, count: todays.length, mine, unassigned: todays.filter((x) => !x.who).length, tomorrow: mineTomorrow, panel: '보관함/현황판/_interview.json' };
  if (out) writeJson(out, result);
  console.log(`금일 면접 상담사(${manager} 면접): ${mine}건 · 오늘 전체 ${todays.length}건 중`);
  console.log(`면접자 미정 ${result.unassigned}건 · 내일 내 면접 ${result.tomorrow}건`);
  console.log('현황판에 반영함');
}
// 면접 줄을 달별로 센다. all: 그 달 전체 면접, mine: 내가 면접자인 건, pending: 면접일이 지났는데 결과가 비어 있는 건, days: 날짜별 내 면접
function monthStats(all, manager, today) {
  const passed = (x) => /합격/.test(x.result) && !/불합격/.test(x.result), failed = (x) => /불합격/.test(x.result), waiting = (x) => !x.result && x.day <= today;
  const out = {};
  for (const x of all || []) {
    if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.day || ''))) continue;
    const m = out[x.day.slice(0, 7)] || (out[x.day.slice(0, 7)] = { month: x.day.slice(0, 7), all: 0, mine: 0, pass: 0, fail: 0, pending: 0, days: {} });
    m.all++;
    if (x.who !== manager) continue;
    const d = m.days[x.day] || (m.days[x.day] = { mine: 0, pass: 0, fail: 0, pending: 0 });
    for (const t of [m, d]) { t.mine++; if (passed(x)) t.pass++; else if (failed(x)) t.fail++; else if (waiting(x)) t.pending++; }
  }
  for (const m of Object.values(out)) m.days = Object.fromEntries(Object.entries(m.days).sort());
  return out;
}
if (require.main === module) main();
module.exports = { parseCsv, dayOf, minutesOf, monthStats };
