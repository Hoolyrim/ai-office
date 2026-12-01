// 현황판: 도구가 작업 공간 보관함/현황판/<이름>.json 으로 올린 "지금 챙길 것" 목록을 화면에 보여 준다.
// 파일만 읽는다(AI 호출·외부 전송 0회). 업무가 늘면 도구가 판(panel) 파일을 하나 더 올리면 된다.
//   판 파일: {version:1, id, title, source?, manager?, updatedAt, error?:{at,message}, cards:[{id, title, hint?, when?, link?, checkedAt?, note?, items:[{key, name, sub?, tags?, date?, firstSeen?, isNew?}]}]}
//   설정.json: {manager, managers?}  — 담당자 이름(이 PC에서 누구의 담당 상담사를 볼지)과 도구가 읽어 둔 담당자 목록
//   확인.json: {"<판>:<카드>:<key>": "확인한 시각"} — 화면에서 "확인함"으로 접어 둔 항목
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vaultDir } from './vault.mjs';

export const BOARD_DIR = '현황판';
export const boardDir = (root) => join(vaultDir(root), BOARD_DIR);
const RESERVED = new Set(['설정.json', '확인.json']);
const LIMITS = { panels: 30, cards: 20, items: 500, text: 200 };

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
function writeJson(file, data) {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  renameSync(tmp, file);
}
const text = (value, max = LIMITS.text) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const link = (value) => /^https:\/\/[^\s"'<>]+$/.test(String(value || '')) ? String(value).slice(0, 500) : '';

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object' || !text(raw.key) || !text(raw.name)) return null;
  return { key: text(raw.key, 120), name: text(raw.name), sub: text(raw.sub), tags: Array.isArray(raw.tags) ? raw.tags.map((t) => text(t, 40)).filter(Boolean).slice(0, 6) : [],
    date: text(raw.date, 30), firstSeen: text(raw.firstSeen, 40), isNew: raw.isNew === true };
}
function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object' || !/^[a-z][a-z0-9-]{0,40}$/.test(String(raw.id || '')) || !text(raw.title)) return null;
  return { id: raw.id, title: text(raw.title, 60), hint: text(raw.hint), when: text(raw.when, 60), link: link(raw.link), checkedAt: text(raw.checkedAt, 40), note: text(raw.note),
    items: (Array.isArray(raw.items) ? raw.items : []).slice(0, LIMITS.items).map(normalizeItem).filter(Boolean) };
}
export function normalizePanel(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1 || !/^[a-z][a-z0-9-]{0,40}$/.test(String(raw.id || '')) || !text(raw.title)) return null;
  return { id: raw.id, title: text(raw.title, 60), source: text(raw.source, 40), manager: text(raw.manager, 40), updatedAt: text(raw.updatedAt, 40),
    error: raw.error && text(raw.error.message) ? { at: text(raw.error.at, 40), message: text(raw.error.message, 400) } : null,
    cards: (Array.isArray(raw.cards) ? raw.cards : []).slice(0, LIMITS.cards).map(normalizeCard).filter(Boolean) };
}

export function loadBoard(root) {
  const dir = boardDir(root);
  const settings = readJson(join(dir, '설정.json'), {});
  const acks = readJson(join(dir, '확인.json'), {});
  const panels = [], problems = [];
  let names = [];
  try { names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json') && !RESERVED.has(n)).sort() : []; } catch { names = []; }
  for (const name of names.slice(0, LIMITS.panels)) {
    const panel = normalizePanel(readJson(join(dir, name), null));
    if (panel) panels.push(panel); else problems.push(`${name}: 현황판 형식이 아니어서 건너뜀`);
  }
  // 지금 목록에 있는 항목의 확인 표시만 돌려준다(사라진 항목의 표시는 버린다)
  const live = new Set(panels.flatMap((p) => p.cards.flatMap((c) => c.items.map((i) => `${p.id}:${c.id}:${i.key}`))));
  const acked = {};
  for (const [key, at] of Object.entries(acks && typeof acks === 'object' ? acks : {})) if (live.has(key) && typeof at === 'string') acked[key] = at;
  return { manager: text(settings.manager, 40), managers: Array.isArray(settings.managers) ? settings.managers.map((m) => text(m, 40)).filter(Boolean).slice(0, 200) : [], panels, acks: acked, problems };
}

// 매출 기록(보관함/현황판/매출/매출.json): 도구가 올린 일·월 표를 숫자만 걸러 돌려준다. 비교 계산은 화면이 한다
const num = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
const nums = (v, max) => Array.isArray(v) ? v.slice(0, max).map(num) : [];
function salesRow(raw, keyRe) {
  if (!raw || typeof raw !== 'object' || !keyRe.test(String(raw.d || ''))) return null;
  return { d: raw.d, calls: num(raw.calls), ok: num(raw.ok), fail: num(raw.fail), short: num(raw.short), rate: num(raw.rate), tAll: num(raw.tAll), tCoin: num(raw.tCoin), t060: num(raw.t060), tChat: num(raw.tChat),
    sold: nums(raw.sold, 5), coinCall: nums(raw.coinCall, 3), s060: nums(raw.s060, 3), coinChat: nums(raw.coinChat, 3), charge: num(raw.charge), product: num(raw.product), total: num(raw.total), usd: num(raw.usd) };
}
export function loadSales(root) {
  const raw = readJson(join(boardDir(root), '매출', '매출.json'), null);
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return { updatedAt: '', today: '', source: '', error: null, notes: [], days: [], months: [] };
  const rows = (list, re, max) => (Array.isArray(list) ? list : []).map((r) => salesRow(r, re)).filter(Boolean).sort((a, b) => b.d.localeCompare(a.d)).slice(0, max);
  return { updatedAt: text(raw.updatedAt, 40), today: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.today || '')) ? raw.today : '', source: text(raw.source, 40),
    error: raw.error && text(raw.error.message) ? { at: text(raw.error.at, 40), message: text(raw.error.message, 400) } : null,
    notes: Array.isArray(raw.notes) ? raw.notes.map((n) => text(n)).filter(Boolean).slice(0, 10) : [],
    days: rows(raw.days, /^\d{4}-\d{2}-\d{2}$/, 800), months: rows(raw.months, /^\d{4}-\d{2}$/, 60) };
}

export function setBoardManager(root, name) {
  const manager = text(name, 40);
  if (!manager || /[\\/:*?"<>|\n]/.test(manager)) { const e = new Error('담당자 이름을 1~40자로 적어 주세요.'); e.status = 400; throw e; }
  const file = join(boardDir(root), '설정.json');
  writeJson(file, { ...readJson(file, {}), manager });
  return { manager };
}

// key는 항목 하나, 또는 한 카드를 한꺼번에 접을 때의 목록(500개까지)
export function setBoardAck(root, key, on) {
  const keys = Array.isArray(key) ? key : [key];
  if (!keys.length || keys.length > 500 || !keys.every((k) => typeof k === 'string' && /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*:.{1,120}$/.test(k))) { const e = new Error('확인할 항목을 찾지 못했습니다.'); e.status = 400; throw e; }
  const board = loadBoard(root);
  const file = join(boardDir(root), '확인.json');
  const acks = { ...board.acks };
  for (const k of keys) { if (on === false) delete acks[k]; else acks[k] = new Date().toISOString(); }
  writeJson(file, acks);
  return { acks };
}

// 상담사 현황(보관함/현황판/상담사/상담사.json): 도구가 올린 담당 상담사의 ERP 실적과 주별 기록.
// 화면을 열 때의 현황판 "챙길 것"과 광고 확정 기록에서 같은 닉네임을 찾아 붙인다(파일만 읽는다)
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pickNums = (raw, keys) => Object.fromEntries(keys.map((k) => [k, numOrNull(raw?.[k])]));
// 현황판 항목 이름에서 닉네임만: "[타로] 닉네임", "닉네임 (실명)" 꼴
export const nickOfItem = (name) => String(name || '').replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
function counselorRow(raw) {
  const nick = text(raw?.nick, 60);
  if (!nick) return null;
  const a = raw.analysis && typeof raw.analysis === 'object' ? raw.analysis : null;
  return { nick, grade: text(raw.grade, 40), cat: text(raw.cat, 40), gone: text(raw.gone, 20),
    week: pickNums(raw.week, ['sales', 'salesDiff', 'consults', 'consultsDiff', 'missed', 'unanswered', 'hours', 'hoursDiff']),
    month: pickNums(raw.month, ['sales', 'prevSales', 'consults', 'prevConsults']),
    analysis: a ? { ...pickNums(a, ['regulars30', 'revisitRate', 'vipTotal', 'riskCount', 'riskDaysMax', 'consults30', 'avgSeconds', 'reviewAvg', 'reviewCount']), accessPeak: text(a.accessPeak, 80), callPeak: text(a.callPeak, 80) } : null,
    history: (Array.isArray(raw.history) ? raw.history : []).filter((h) => h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.w || ''))).slice(-60).map((h) => ({ w: h.w, ...pickNums(h, ['sales', 'consults', 'hours', 'missed', 'unanswered']) })) };
}
// 아테나에서 읽어 둔 상담사별 값(단계 진행·노출 점수·통화 품질·최근 메모·승급/강등 예정)을 숫자·짧은 글자만 걸러 낸다
const numList = (list, max) => (Array.isArray(list) ? list.slice(0, max).map(numOrNull) : []);
function athenaRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const basis = (b) => ({ amount: numOrNull(b?.amount), months: numOrNull(b?.months) });
  const move = (m, withReason) => (m && typeof m === 'object' ? { from: text(m.from, 30), to: text(m.to, 30), date: text(m.date, 12), state: text(m.state, 60), ...(withReason ? { reason: text(m.reason, 100) } : {}) } : null);
  const score = (v) => (v && typeof v === 'object' ? { rank: numOrNull(v.rank), of: numOrNull(v.of), time: numList(v.time, 3), sales: numList(v.sales, 3), review: numList(v.review, 3), total: numList(v.total, 3) } : null);
  const st = raw.stage && typeof raw.stage === 'object' ? raw.stage : null;
  return { stage: st ? { now: text(st.now, 30), share: numOrNull(st.share), down: basis(st.down), up: basis(st.up), sales: numList(st.sales, 6), next: text(st.next, 40), since: text(st.since, 10) } : null,
    score: raw.score && typeof raw.score === 'object' ? { call: score(raw.score.call), chat: score(raw.score.chat) } : null,
    calls: raw.calls && typeof raw.calls === 'object' ? pickNums(raw.calls, ['all', 'ok', 'fail', 'short']) : null,
    memo: raw.memo && typeof raw.memo === 'object' ? { count: numOrNull(raw.memo.count), last: (Array.isArray(raw.memo.last) ? raw.memo.last : []).slice(0, 3).map((m) => ({ date: text(m?.date, 12), type: text(m?.type, 20), text: text(m?.text, 140) })) } : null,
    promo: move(raw.promo, false), demote: move(raw.demote, true) };
}
export function loadCounselors(root) {
  const empty = { updatedAt: '', source: '', manager: '', periods: { week: '', prevWeek: '', month: '', prevMonth: '' }, error: null, notes: [], athena: null, counselors: [], gone: [] };
  const raw = readJson(join(boardDir(root), '상담사', '상담사.json'), null);
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return empty;
  // 닉네임 → 지금 현황판에 올라 있는 챙길 것
  const todo = new Map();
  const board = loadBoard(root);
  for (const panel of board.panels) for (const card of panel.cards) for (const item of card.items) {
    const nick = nickOfItem(item.name);
    if (!nick) continue;
    if (!todo.has(nick)) todo.set(nick, []);
    todo.get(nick).push({ card: card.title, when: card.when, sub: item.sub, date: item.date, isNew: item.isNew, acked: Boolean(board.acks[`${panel.id}:${card.id}:${item.key}`]) });
  }
  // 닉네임 → 광고 확정 기록(최근 것부터 12건)
  const ads = new Map();
  const ledger = readJson(join(vaultDir(root), '광고운영', '확정기록.json'), []);
  for (const row of Array.isArray(ledger) ? ledger : []) {
    const nick = text(row?.nickname, 60), start = text(row?.start, 12);
    if (!nick || !/^\d{4}-\d{2}-\d{2}$/.test(start)) continue;
    if (!ads.has(nick)) ads.set(nick, []);
    ads.get(nick).push({ start, banner: text(row.banner, 60), group: text(row.group, 30), channel: text(row.channel, 30) });
  }
  const extra = readJson(join(boardDir(root), '상담사', '아테나.json'), null);
  const people = extra && extra.version === 1 && extra.people && typeof extra.people === 'object' ? extra.people : {};
  const join2 = (c) => ({ ...c, athena: Object.prototype.hasOwnProperty.call(people, c.nick) ? athenaRow(people[c.nick]) : null, todo: (todo.get(c.nick) || []).slice(0, 30), ads: (ads.get(c.nick) || []).sort((a, b) => b.start.localeCompare(a.start)).slice(0, 12) });
  const rows = (list, max) => (Array.isArray(list) ? list : []).slice(0, max).map(counselorRow).filter(Boolean).map(join2);
  const p = raw.periods && typeof raw.periods === 'object' ? raw.periods : {};
  return { updatedAt: text(raw.updatedAt, 40), source: text(raw.source, 40), manager: text(raw.manager, 40),
    periods: { week: text(p.week, 40), prevWeek: text(p.prevWeek, 40), month: text(p.month, 40), prevMonth: text(p.prevMonth, 40) },
    error: raw.error && text(raw.error.message) ? { at: text(raw.error.at, 40), message: text(raw.error.message, 400) } : null,
    notes: Array.isArray(raw.notes) ? raw.notes.map((n) => text(n)).filter(Boolean).slice(0, 10) : [],
    athena: extra && extra.version === 1 ? { updatedAt: text(extra.updatedAt, 40), months: (Array.isArray(extra.months) ? extra.months : []).map((m) => text(m, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)).slice(0, 6), callsFrom: text(extra.callsFrom, 12), callsTo: text(extra.callsTo, 12) } : null,
    counselors: rows(raw.counselors, 500), gone: rows(raw.gone, 300) };
}
