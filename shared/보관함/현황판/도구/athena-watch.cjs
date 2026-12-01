#!/usr/bin/env node
// 아테나 주요사항 확인: 내 담당 상담사 중 지금 챙겨야 할 사람을 아테나에서 읽어 현황판(보관함/현황판/athena.json)에 올린다.
// Aside 브라우저의 아테나 로그인을 쓴다(읽기 전용: 저장·수정·상태 변경 없음). AI를 쓰지 않는다.
//
//   node 보관함/현황판/도구/athena-watch.cjs [--only weekly|incentive|daily|status] [--out <결과.json>]
//        weekly(기본): 이번 주 배정 상담사 · 파트너 계약 검토 · 포스팅 대기 · 홍멘토 멘토/멘티 신청
//        incentive   : 인센티브(소개비) 지급 대상
//        daily       : 1:1 문의·후기 규정 점검(어제·오늘 글에서 개인 연락·SNS 거래, 외부 거래, 욕설 표현을 찾는다. 기준은 보관함/현황판/점검규칙.json)
//        status      : 단계 변동(승급·강등 예정) · 신고 대기 + 상담사별 단계 진행·노출 점수·통화 품질·최근 메모(보관함/현황판/상담사/아테나.json, 상담사 화면용)
//   node 보관함/현황판/도구/athena-watch.cjs --check      아테나 로그인과 담당자 이름만 확인(시작 전 점검용)
//
// 아테나 주소: 같은 폴더의 설정.json {"athena":"https://…"} (없으면 보관함/광고운영/도구/설정.json의 athena)
// 담당자 이름: 보관함/현황판/설정.json {"manager":"이름"} — 현황판 화면에서 고르거나 적는다
// 전화번호·아이디(메일)·금액은 브라우저에서 읽은 자리에서 버리고, 누구인지 알아볼 이름·닉네임·분야·단계·상태·날짜만 남긴다.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveRules, checkText } = require('./watch-rules.cjs');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] ?? '') : ''; };
const board = opt('vault') || path.join(__dirname, '..');
const panelFile = path.join(board, 'athena.json');
const settingsFile = path.join(board, '설정.json');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`); fs.renameSync(tmp, file); };
const nowIso = () => new Date().toISOString();

const only = opt('only') || 'weekly';
const checkOnly = args.includes('--check');
if (!['weekly', 'incentive', 'daily', 'status'].includes(only)) { console.error('--only 는 weekly, incentive, daily, status 중 하나입니다.'); process.exit(1); }

// 실패해도 현황판에 사유가 보이게 남긴다(지난 목록은 그대로 둔다)
function fail(message, { record = true } = {}) {
  if (record && !checkOnly) {
    const panel = readJson(panelFile, null) || emptyPanel('');
    panel.error = { at: nowIso(), message };
    try { writeJson(panelFile, panel); } catch { /* 기록하지 못해도 사유는 출력한다 */ }
  }
  console.error(message); process.exit(1);
}

const CARDS = [
  { id: 'assign', group: 'weekly', title: '이번 주 배정 상담사', path: '/callee/callee', when: '월·수·금 10:30', hint: '내 담당으로 배정됐고 정산정보 입력일이 아직 없는 상담사' },
  { id: 'partner', group: 'weekly', title: '파트너 계약 검토', path: '/callee/partner?ce_contact_status=1', when: '월·수·금 10:30', hint: '파트너 계약이 검토중인 내 담당 상담사' },
  { id: 'posting', group: 'weekly', title: '포스팅 대기', path: '/items/posting?pt_status=1', when: '월·수·금 10:30', hint: '내 담당 상담사가 올린 포스팅 중 대기 상태' },
  { id: 'mentor', group: 'weekly', title: '홍멘토 멘토 신청', path: '/hongmentor/mentor/pending', when: '월·수·금 10:30', hint: '멘토를 신청한 내 담당 상담사' },
  { id: 'mentee', group: 'weekly', title: '홍멘토 멘티 신청', path: '/hongmentor/mentee/requested', when: '월·수·금 10:30', hint: '멘티를 신청했거나 멘토로 지목된 내 담당 상담사' },
  { id: 'qna', group: 'daily', title: '1:1 문의 규정 점검', path: '/items/qna', when: '매일 15:00', hint: '내 담당 상담사의 1:1 문의·답변 중 개인 연락·SNS 거래, 외부 거래, 욕설 표현이 걸린 글(사람이 다시 볼 후보)' },
  { id: 'review', group: 'daily', title: '후기 규정 점검', path: '/items/comment', when: '매일 15:00', hint: '내 담당 상담사의 후기·댓글 중 개인 연락·SNS 거래, 외부 거래, 욕설 표현이 걸린 글(사람이 다시 볼 후보)' },
  { id: 'promo', group: 'status', title: '승급 예정', path: '/callee/promotion', when: '매주 월 10:40', hint: '내 담당 상담사 중 승급이 잡혀 있고 아직 처리되지 않은 사람' },
  { id: 'demote', group: 'status', title: '강등 예정·보류', path: '/callee/demotion', when: '매주 월 10:40', hint: '내 담당 상담사 중 이번 달 이후 강등이 예정됐거나 보류된 사람' },
  { id: 'report', group: 'status', title: '신고 대기', path: '/cs/commentNotify', when: '매주 월 10:40', hint: '내 담당 상담사가 걸린 채팅·후기 신고(최근 90일)와 포스팅 댓글 신고 중 아직 처리되지 않은 건' },
  { id: 'incentive', group: 'incentive', title: '인센티브 지급 대상', path: '/callee/incentive', when: '매달 15일 11:30', hint: '내 담당 상담사 중 소개비가 지급대기인 건' },
];
function emptyPanel(manager) {
  return { version: 1, id: 'athena', title: '관리 필요 상담사', source: '아테나', manager, updatedAt: '', error: null,
    cards: CARDS.map((c) => ({ id: c.id, title: c.title, hint: c.hint, when: c.when, link: '', checkedAt: '', note: '', items: [] })) };
}

const toolConfig = readJson(path.join(__dirname, '설정.json'), {});
const adConfig = readJson(path.join(board, '..', '광고운영', '도구', '설정.json'), {});
const athena = String(opt('athena') || toolConfig.athena || adConfig.athena || '').replace(/\/+$/, '');
if (!/^https:\/\/[^/]+$/.test(athena)) fail('아테나 주소가 없습니다. 보관함/현황판/도구/설정.json에 {"athena":"https://…"}를 적어 주세요.');
const settings = readJson(settingsFile, {});
const manager = String(opt('manager') || settings.manager || '').trim();
// 지난 실행에서 본 담당자 식별값과 쪽 수(다음 실행이 느린 화면을 덜 기다리게 한다). 담당자가 바뀌면 쓰지 않는다
const memo = settings.memo && settings.memo.manager === manager && manager ? settings.memo : {};
const list = (v) => Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(0, 10) : [];
const count = (v) => Number.isInteger(v) && v >= 1 && v <= 60 ? v : 1;
const remembered = { managerIds: list(memo.managerIds), incentiveIds: list(memo.incentiveIds), calleePages: count(memo.calleePages), incentivePages: count(memo.incentivePages), gradePages: Number.isInteger(memo.gradePages) && memo.gradePages >= 1 && memo.gradePages <= 120 ? memo.gradePages : 1, memoPages: Number.isInteger(memo.memoPages) && memo.memoPages >= 1 && memo.memoPages <= 120 ? memo.memoPages : 1 };
let rules;
try { rules = resolveRules(fs.existsSync(path.join(board, '점검규칙.json')) ? JSON.parse(fs.readFileSync(path.join(board, '점검규칙.json'), 'utf8').replace(/^﻿/, '')) : null); }
catch (e) { fail('점검규칙.json 오류: ' + e.message); }
const kstDay = (offset) => new Date(Date.now() + 9 * 3600000 - offset * 86400000).toISOString().slice(0, 10);
const windowStart = kstDay(rules.days - 1), windowEnd = kstDay(0);
// 고민 주제 집계는 콘텐츠 주제 후보라 하루 이틀로는 모자라다. 1:1 문의·후기는 최근 7일을 읽고, 규정 점검은 그중 점검 기간(windowStart부터)의 글만 본다
const TOPIC_DAYS = 7;
const readStart = kstDay(Math.max(rules.days, TOPIC_DAYS) - 1);
const dayOf = (v) => String(v || '').slice(0, 10).replace(/\./g, '-');
// 날짜를 읽지 못한 글은 전처럼 점검 대상에 둔다
const inRuleWindow = (row) => { const d = dayOf(row && row.date); return !/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= windowStart; };

function asideBin() {
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Aside', 'CLI', 'current', 'aside.exe') : '';
  const home = path.join(process.env.HOME || process.env.USERPROFILE || '', '.aside', 'bin', 'aside');
  for (const p of [local, home]) if (p && fs.existsSync(p)) return p;
  return 'aside';
}
function repl(code, what) {
  const r = spawnSync(asideBin(), ['repl', '--json', '--file', '-'], { input: code, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 240000 });
  if (r.error) fail(`Aside를 실행하지 못했습니다(${r.error.message}). Aside 앱과 CLI가 설치돼 있는지 확인해 주세요.`);
  const line = String(r.stdout || '').trim().split('\n').pop();
  let parsed; try { parsed = JSON.parse(line); } catch { fail(`Aside 응답을 읽지 못했습니다(${what}).`); }
  const text = (parsed.run?.content || []).map((c) => c.text || '').join('\n');
  const at = text.indexOf('AIO_RESULT');
  if (at < 0) fail(`${what}을(를) 읽지 못했습니다: ${String(parsed.run?.error || '').slice(-200) || '응답 없음'}`);
  const end = text.indexOf('AIO_END', at);
  return JSON.parse(text.slice(at + 10, end < 0 ? undefined : end));
}

// 브라우저(아테나 화면) 안에서 실행된다. 화면의 표만 읽는다(GET 요청만 보낸다)
async function collect(AIO) {
  const n = (v) => String(v || '').replace(/\s+/g, ' ').trim();
  const isLogin = (doc) => !!doc.querySelector('input[type="password"]');
  const get = async (u) => {
    const r = await fetch(u, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + u.split('?')[0]);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    if (isLogin(doc)) { const e = new Error('login'); e.login = true; throw e; }
    return doc;
  };
  const ce = (tr) => { const m = tr.innerHTML.match(/viewCalleeInfo\('(CE-[0-9-]+)'/); return m ? m[1] : ''; };
  const pool = async (list, size, work) => { const queue = [...list]; await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await work(queue.shift()); })); };
  const lastPage = (doc) => Math.max(1, ...[...doc.querySelectorAll('.pagination a')].map((a) => Number(((a.getAttribute('href') || '').match(/page=(\d+)/) || [])[1] || 0)));
  // 머리글에 need가 모두 있는 표의 줄 목록
  const tables = (doc, need) => [...doc.querySelectorAll('table')].map((tb) => {
    const heads = [...tb.querySelectorAll('thead th')].map((th) => n(th.textContent));
    if (!need.every((h) => heads.includes(h))) return null;
    return { heads, rows: [...tb.querySelectorAll('tbody tr')].map((tr) => ({ tr, cells: [...tr.children].map((td) => n(td.textContent)) })).filter((r) => r.cells.length >= need.length) };
  }).filter(Boolean);
  // hint: 지난번에 본 쪽 수. 그만큼은 첫 쪽을 기다리지 않고 한꺼번에 요청한다(느린 화면을 차례로 기다리지 않게). 실제 쪽 수는 첫 쪽에서 다시 읽는다
  const pages = async (base, max, hint) => {
    const url = (p) => p === 1 ? base : base + (base.includes('?') ? '&' : '?') + 'page=' + p;
    const want = Math.max(1, Math.min(hint || 1, max));
    const docs = await Promise.all(Array.from({ length: want }, (_, i) => get(url(i + 1))));
    const total = lastPage(docs[0]), upto = Math.min(total, max);
    const queue = [];
    for (let p = want + 1; p <= upto; p++) queue.push(p);
    await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) { const p = queue.shift(); docs[p - 1] = await get(url(p)); } }));
    return { docs: docs.slice(0, upto), total, cut: total > upto };
  };
  const same = (a, b) => a.length === b.length && a.every((v) => b.includes(v));
  const optionsOf = (doc) => [...doc.querySelectorAll('select[name="regist_id"] option')].map((o) => [o.value, n(o.textContent)]).filter((o) => o[0]);
  const out = { notes: [] };
  try {
    // 로그인 확인은 빨리 뜨는 화면으로 한다(로그인이 풀렸으면 get이 login으로 알린다)
    await get('/items/posting?pt_status=1');
    let options = null, mineIds = AIO.manager ? (AIO.managerIds || []) : [];
    if (AIO.onlyCheck && mineIds.length) return { ok: true };
    if (!mineIds.length) {
      options = optionsOf(await get('/callee/callee'));
      out.managers = [...new Set(options.map((o) => o[1]))];
      mineIds = options.filter((o) => o[1] === AIO.manager).map((o) => o[0]);
      if (!AIO.manager || !mineIds.length) return { error: 'manager', managers: out.managers };
      if (AIO.onlyCheck) return { ok: true, managers: out.managers, managerIds: mineIds };
    }

    // 내 담당 상담사 전체(상담사 리스트를 담당자로 걸러 읽는다)
    let mine = new Map(), ids = new Map(), calleePages = 1; // ids: 아이디 → 코드(신고 화면에서 내 담당을 찾는 데만 쓰고 내보내지 않는다)
    for (let attempt = 0; attempt < 2; attempt++) {
      mine = new Map(); ids = new Map();
      let firstDoc = null;
      for (const id of mineIds) {
      const got = await pages('/callee/callee/?regist_id=' + encodeURIComponent(id), 60, AIO.calleePages);
      calleePages = Math.max(calleePages, got.total);
      if (!firstDoc) firstDoc = got.docs[0];
      if (got.cut && !out.notes.includes('상담사 리스트가 60쪽을 넘어 일부만 읽었습니다')) out.notes.push('상담사 리스트가 60쪽을 넘어 일부만 읽었습니다');
      for (const doc of got.docs) {
        const t = tables(doc, ['이름', '닉네임', '담당자', '등록일', '정산정보입력일'])[0];
        if (!t) return { error: 'columns', where: '상담사 리스트' };
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const code = ce(r.tr);
          if (!code || r.cells[at('담당자')] !== AIO.manager) continue;
          if (at('아이디') >= 0 && r.cells[at('아이디')]) ids.set(r.cells[at('아이디')], code);
          mine.set(code, { key: code, name: r.cells[at('이름')], nick: r.cells[at('닉네임')], cat: r.cells[at('카테고리')] || '', stage: r.cells[at('단계')] || '', state: r.cells[at('등록상태')] || '', reg: r.cells[at('등록일')], fin: r.cells[at('정산정보입력일')] });
        }
      }
    }
      if (options) break;
      // 기억해 둔 식별값이 지금 아테나의 담당자 목록과 같은지 확인한다. 다르면 새 값으로 한 번 더 읽는다
      options = optionsOf(firstDoc);
      out.managers = [...new Set(options.map((o) => o[1]))];
      const fresh = options.filter((o) => o[1] === AIO.manager).map((o) => o[0]);
      if (!fresh.length) return { error: 'manager', managers: out.managers };
      if (same(fresh, mineIds)) break;
      mineIds = fresh;
    }
    out.mine = mine.size; out.managerIds = mineIds; out.calleePages = calleePages;

    if (AIO.only === 'weekly') {
      // ① 이번 주 배정: 정산정보 입력일이 날짜로 적히지 않은 내 담당 상담사
      out.assign = [...mine.values()].filter((c) => !/\d{4}\D\d{1,2}\D\d{1,2}/.test(c.fin));

      // ② 파트너 계약 검토중
      const pdoc = await pages('/callee/partner?ce_contact_status=1', 10);
      const seen = new Set(); out.partner = [];
      for (const doc of pdoc.docs) {
        const found = [...tables(doc, ['닉네임', '계약상태처리']), ...tables(doc, ['닉네임', '계약상태'])];
        if (!found.length && doc === pdoc.docs[0]) return { error: 'columns', where: '파트너 계약' };
        for (const t of found) {
          const at = (h) => t.heads.indexOf(h);
          const si = at('계약상태처리') >= 0 ? at('계약상태처리') : at('계약상태');
          for (const r of t.rows) {
            const code = ce(r.tr);
            if (!code || seen.has(code) || !mine.has(code) || !/검토중/.test(r.cells[si])) continue;
            seen.add(code);
            out.partner.push({ key: code, name: r.cells[at('이름')] || mine.get(code).name, nick: r.cells[at('닉네임')], cat: r.cells[at('카테고리')] || '', stage: r.cells[at('단계구분')] || '', date: (r.cells[at('최근상태수정일')] || '').slice(0, 10) });
          }
        }
      }

      // ③ 포스팅 대기
      const post = await pages('/items/posting?pt_status=1', 40);
      if (post.cut) out.notes.push('대기 포스팅이 40쪽을 넘어 최근 것만 읽었습니다');
      out.posting = []; out.postingAll = 0;
      for (const doc of post.docs) {
        const t = tables(doc, ['제목', '상담사닉네임', '등록일', '등록상태'])[0];
        if (!t) { if (doc === post.docs[0]) return { error: 'columns', where: '포스팅 관리' }; continue; }
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const sel = r.tr.querySelector('select[name="pt_status"]');
          const chosen = sel ? (sel.querySelector('option[selected]') || {}).value : '1';
          if (chosen && chosen !== '1') continue;
          out.postingAll++;
          const code = ce(r.tr);
          if (!code || !mine.has(code)) continue;
          out.posting.push({ key: 'P' + r.cells[at('NO')], nick: r.cells[at('상담사닉네임')], title: r.cells[at('제목')].slice(0, 60), date: (r.cells[at('등록일')] || '').slice(0, 10) });
        }
      }

      // ⑤ 홍멘토 멘토 신청 · ⑥ 멘티 신청(신청 탭)
      const nicks = new Map();
      for (const c of mine.values()) if (c.nick) nicks.set(c.nick, nicks.has(c.nick) ? null : c.key);
      const mineOf = (td) => { const code = td ? ce(td) : ''; if (code) return mine.has(code) ? code : ''; const byNick = td ? nicks.get(n(td.textContent)) : ''; return byNick || ''; };
      out.mentor = []; out.mentee = [];
      const mdoc = await pages('/hongmentor/mentor/pending', 10);
      for (const doc of mdoc.docs) {
        const t = tables(doc, ['상담사 닉네임', '신청일시', '상태'])[0];
        if (!t) return { error: 'columns', where: '멘토 신청현황' };
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const code = mineOf(r.tr.children[at('상담사 닉네임')]);
          if (!code) continue;
          out.mentor.push({ key: 'M' + code + '|' + r.cells[at('신청일시')], name: mine.get(code).name, nick: r.cells[at('상담사 닉네임')], date: (r.cells[at('신청일시')] || '').slice(0, 10), state: r.cells[at('상태')] });
        }
      }
      const edoc = await pages('/hongmentor/mentee/requested', 10);
      for (const doc of edoc.docs) {
        const t = tables(doc, ['멘티상담사 닉네임', '멘토상담사 닉네임', '신청일시', '상태'])[0];
        if (!t) return { error: 'columns', where: '멘티 신청현황' };
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const menteeCode = mineOf(r.tr.children[at('멘티상담사 닉네임')]), mentorCode = mineOf(r.tr.children[at('멘토상담사 닉네임')]);
          if (!menteeCode && !mentorCode) continue;
          const code = menteeCode || mentorCode;
          out.mentee.push({ key: 'E' + code + '|' + r.cells[at('신청일시')], name: mine.get(code).name, nick: menteeCode ? r.cells[at('멘티상담사 닉네임')] : r.cells[at('멘토상담사 닉네임')], role: menteeCode ? '멘티 신청' : '멘토로 지목됨',
            other: menteeCode ? '멘토 ' + r.cells[at('멘토상담사 닉네임')] : '멘티 ' + r.cells[at('멘티상담사 닉네임')], date: (r.cells[at('신청일시')] || '').slice(0, 10) });
        }
      }
    } else if (AIO.only === 'daily') {
      // ⑦ 1:1 문의 · ⑧ 후기: 기간 안의 글 중 내 담당 상담사 것만 전체 글을 읽어 온다(규정 점검은 PC에서 한다)
      const range = '?start_date=' + AIO.start + '&end_date=' + AIO.end;
      out.qna = []; out.review = []; out.qnaAll = 0; out.reviewAll = 0;
      // 7일치를 읽으므로 쪽 수 상한을 넉넉히 둔다(집 PC 실측: 7일에 150쪽을 넘는다). 그래도 넘으면 가장 오래된 날은 덜 읽힌 것이라 주제 집계에서 뺀다
      const qdoc = await pages('/items/qna' + range, 800);
      if (qdoc.cut) { out.dailyCut = true; out.notes.push('1:1 문의가 800쪽을 넘어 일부만 읽었습니다'); }
      for (const doc of qdoc.docs) {
        const t = tables(doc, ['상담사닉네임', '고객문의', '상담사답변', '등록일'])[0];
        if (!t) { if (doc === qdoc.docs[0]) return { error: 'columns', where: '1:1 문의 관리' }; continue; }
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const link = r.tr.querySelector('[data-qano]');
          if (!link) continue;
          if (!(String(r.cells[at('등록일')] || '').slice(0, 10).replace(/\\./g, '-') < AIO.ruleStart)) out.qnaAll++;
          const code = ce(r.tr);
          if (!code || !mine.has(code)) continue;
          out.qna.push({ key: 'Q' + link.getAttribute('data-qano'), no: link.getAttribute('data-qano'), nick: r.cells[at('상담사닉네임')], date: r.cells[at('등록일')], text: r.cells[at('고객문의')], reply: r.cells[at('상담사답변')] });
        }
      }
      // 목록의 글이 잘렸을 수 있어 상세 화면에서 전체 글을 읽는다(읽지 못하면 목록의 글로 점검한다)
      await pool(out.qna, 4, async (q) => {
        try {
          const d = await get('/items/qnaDetail?qa_no=' + q.no);
          const body = d.querySelector('textarea[name="qa_content"]'), reply = d.querySelector('textarea[name="qa_reply"]');
          if (body && body.value.length >= q.text.replace(/\.\.$/, '').length) q.text = n(body.value);
          if (reply && reply.value.length >= q.reply.length) q.reply = n(reply.value);
        } catch (e) { if (e.login) throw e; q.partial = true; }
      });
      const cdoc = await pages('/items/comment' + range, 800);
      if (cdoc.cut) { out.dailyCut = true; out.notes.push('후기가 800쪽을 넘어 일부만 읽었습니다'); }
      for (const doc of cdoc.docs) {
        const t = tables(doc, ['상담사닉네임', '후기내용', '등록일'])[0];
        if (!t) { if (doc === cdoc.docs[0]) return { error: 'columns', where: '후기 관리' }; continue; }
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const link = r.tr.querySelector('[data-cmno]');
          if (!link) continue;
          if (!(String(r.cells[at('등록일')] || '').slice(0, 10).replace(/\\./g, '-') < AIO.ruleStart)) out.reviewAll++;
          const code = ce(r.tr);
          if (!code || !mine.has(code)) continue;
          out.review.push({ key: 'R' + link.getAttribute('data-cmno'), no: link.getAttribute('data-cmno'), nick: r.cells[at('상담사닉네임')].replace(/\s*\(\d+\)\s*$/, ''), date: r.cells[at('등록일')], text: r.cells[at('후기내용')], reply: '' });
        }
      }
      // 후기 전체 글과 상담사 댓글은 화면의 "내용 보기"와 같은 조회로 읽는다(조회만 한다)
      await pool(out.review, 4, async (c) => {
        try {
          const res = await fetch('/api/items/getCommentContent', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: 'cm_no=' + encodeURIComponent(c.no) });
          const data = res.ok ? await res.json() : null;
          if (data && data.comment) { c.text = n(data.comment.cm_content) || c.text; c.reply = n(data.comment.reply); } else c.partial = true;
        } catch (e) { c.partial = true; }
      });
      const partial = [...out.qna, ...out.review].filter((x) => x.partial).length;
      if (partial) out.notes.push('전체 글을 읽지 못해 목록에 보이는 부분만 점검한 글 ' + partial + '건');
    } else if (AIO.only === 'status') {
      // ⑨ 단계 변동 · ⑩ 신고 대기 · 상담사별 단계 진행·노출 점수·통화 품질·최근 메모(상담사 화면용)
      const money = (s) => { const m = String(s || '').replace(/,/g, '').match(/-?\d+/); return m ? Number(m[0]) : null; };
      const day = (s) => (String(s || '').match(/\d{4}[-.]\d{2}[-.]\d{2}/) || [''])[0].replace(/\./g, '-');
      const clean = (s) => n(s).replace(/01\d[- ]?\d{3,4}[- ]?\d{4}/g, '(전화)').replace(/[^\s@()]+@[^\s@()]+\.[a-z]{2,}/gi, '(메일)');
      const nicks = new Map();
      for (const c of mine.values()) if (c.nick) nicks.set(c.nick, nicks.has(c.nick) ? null : c.key);
      const person = new Map(); // code → 상담사 화면에 붙일 값
      const of = (code) => { if (!person.has(code)) person.set(code, {}); return person.get(code); };
      const q = (id) => 'regist_id=' + encodeURIComponent(id);

      const promoPart = async () => {
        const notes = [];
      // 승급: 처리 전인 줄과 내달 1일 예정자·확정자
      out.promo = []; out.demote = [];
      const seenP = new Set(), seenD = new Set();
      for (const id of mineIds) {
        const doc = await get('/callee/promotion?' + q(id));
        const t = tables(doc, ['닉네임', '승격전단계', '승격단계', '승격예정일', '상태변경'])[0];
        if (!t) return { error: 'columns', where: '상담사 승격리스트' };
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          const code = ce(r.tr), state = r.cells[at('상태변경')] || '';
          if (!code || !mine.has(code) || /처리완료/.test(state)) continue;
          const item = { key: 'U' + code + '|' + day(r.cells[at('승격예정일')]), code, from: r.cells[at('승격전단계')], to: r.cells[at('승격단계')], date: day(r.cells[at('승격예정일')]), state: state || '승격 예정' };
          if (seenP.has(item.key)) continue; seenP.add(item.key); out.promo.push(item);
        }
        tables(doc, ['닉네임', '승급기준', '승급단계', '이번달']).forEach((t2, i) => {
          for (const r of t2.rows) {
            const code = ce(r.tr);
            if (!code || !mine.has(code)) continue;
            const key = 'U' + code + '|next';
            const item = { key, code, from: '', to: r.cells[t2.heads.indexOf('승급단계')], date: '', state: i ? '내달 1일 승급 확정' : '내달 1일 승급 예정', base: n(r.cells[t2.heads.indexOf('승급기준')]) };
            const had = out.promo.findIndex((x) => x.key === key);
            if (had >= 0) out.promo[had] = item; else out.promo.push(item);
          }
        });
        // 강등: 이번 달 이후로 잡힌 예정·보류와 내달 1일 예정자
        const dem = await pages('/callee/demotion?' + q(id), 10);
        for (const d of dem.docs) {
          const t1 = tables(d, ['닉네임', '강등전단계', '강등단계', '강등예정일', '상태변경'])[0];
          if (!t1) { if (d === dem.docs[0]) return { error: 'columns', where: '상담사 강등리스트' }; continue; }
          const a1 = (h) => t1.heads.indexOf(h);
          for (const r of t1.rows) {
            const code = ce(r.tr) || ((r.tr.innerHTML.match(/data-ce_code="(CE-[0-9-]+)"/) || [])[1] || ''), state = r.cells[a1('상태변경')] || '', date = day(r.cells[a1('강등예정일')]);
            if (!code || !mine.has(code) || /처리완료/.test(state) || (date && date < AIO.monthStart)) continue;
            const key = 'D' + code + '|' + date;
            if (seenD.has(key)) continue; seenD.add(key);
            out.demote.push({ key, code, from: r.cells[a1('강등전단계')], to: r.cells[a1('강등단계')], date, state: state || '강등 예정', reason: clean(r.cells[a1('사유')]).slice(0, 80) });
          }
          for (const t2 of tables(d, ['닉네임', '담당자', '승급기준', '강등단계', '이번달'])) {
            const a2 = (h) => t2.heads.indexOf(h);
            for (const r of t2.rows) {
              const code = ce(r.tr);
              if (!code || !mine.has(code) || r.cells[a2('담당자')] !== AIO.manager) continue;
              const key = 'D' + code + '|next';
              if (seenD.has(key)) continue; seenD.add(key);
              const move = (r.cells[a2('강등단계')] || '').split('=>').map(n);
              out.demote.push({ key, code, from: move[0] || '', to: move[1] || move[0] || '', date: '', state: '내달 1일 강등 예정', reason: '' });
            }
          }
        }
      }
      { const byCode = new Map();
        for (const x of out.demote) { const had = byCode.get(x.code); if (!had) byCode.set(x.code, { ...x, key: 'D' + x.code, states: [x.state] }); else { if (!had.states.includes(x.state)) had.states.push(x.state); had.date = had.date || x.date; had.reason = had.reason || x.reason; if (!had.from) { had.from = x.from; had.to = x.to; } } }
        out.demote = [...byCode.values()].map((x) => ({ ...x, state: x.states.join(' · ') })); }
      for (const x of out.promo) of(x.code).promo = { from: x.from, to: x.to, date: x.date, state: x.state };
      for (const x of out.demote) of(x.code).demote = { from: x.from, to: x.to, date: x.date, state: x.state, reason: x.reason };
        return { notes };
      };
      const gradePart = async () => {
        const notes = [];
      // 단계현황: 현재 단계, 강등·승급 기준, 최근 넉 달 실적, 다음 달 예정(담당자로 거를 수 없어 전체를 읽고 내 담당만 남긴다)
      const gdoc = await pages('/callee/grade', 120, AIO.gradePages);
      out.gradePages = gdoc.total; out.months = [];
      if (gdoc.cut) notes.push('단계현황이 120쪽을 넘어 일부만 읽었습니다');
      for (const doc of gdoc.docs) {
        const t = tables(doc, ['닉네임', '현재단계', '강등기준', '승급기준', '다음달 예정'])[0];
        if (!t) { if (doc === gdoc.docs[0]) return { error: 'columns', where: '상담사 단계현황' }; continue; }
        const at = (h) => t.heads.indexOf(h);
        const monthCols = t.heads.map((h, i) => [i, (h.match(/(\d{4}-\d{2})$/) || [])[1]]).filter((x) => x[1]);
        if (!out.months.length) out.months = monthCols.map((x) => x[1]);
        const basis = (s) => { const v = n(s), m = v.match(/연속\s*(\d+)\s*개월/); return { amount: money(v), months: m ? Number(m[1]) : null }; };
        for (const r of t.rows) {
          const code = ce(r.tr);
          if (!code || !mine.has(code)) continue;
          const now = r.cells[at('현재단계')] || '', share = now.match(/\((\d+)%\)/);
          of(code).stage = { now: n(now.replace(/\(\d+%\)/, '')), share: share ? Number(share[1]) : null, down: basis(r.cells[at('강등기준')]), up: basis(r.cells[at('승급기준')]),
            sales: monthCols.map((x) => money((r.cells[x[0]] || '').replace(/\(.*$/, ''))), next: n(r.cells[at('다음달 예정')]).replace(/(대상)(?=[^ ])/, '$1 ').slice(0, 30), since: n(r.cells[at('최근단계변경월기준점')]).slice(0, 10) };
        }
      }
        return { notes };
      };
      const scorePart = async () => {
        const notes = [];
      // 노출 점수(전화·채팅): 최근 4주·지난주·이번 주의 상담시간·매출·후기답변·총점과 순위
      for (const kind of ['call', 'chat']) {
        const doc = await get('/itemsort/sortstat/' + kind);
        const t = tables(doc, ['닉네임', '단계', '총점'])[0];
        if (!t) { notes.push((kind === 'call' ? '전화' : '채팅') + ' 점수현황을 읽지 못했습니다'); continue; }
        const rows = t.rows.filter((r) => r.cells.length >= 18).map((r) => ({ code: ce(r.tr), v: r.cells.slice(6, 18).map((c) => money(c) || 0) }));
        const order = [...rows].sort((a, b) => b.v[9] - a.v[9]);
        order.forEach((r, i) => { if (r.code && mine.has(r.code)) { const p = of(r.code); p.score = p.score || {}; p.score[kind] = { rank: i + 1, of: order.length, time: r.v.slice(0, 3), sales: r.v.slice(3, 6), review: r.v.slice(6, 9), total: r.v.slice(9, 12) }; } });
      }
        return { notes };
      };
      const callsPart = async () => {
        const notes = [];
      // 통화 품질(최근 30일): 연결 종류를 합쳐 전체·성공·실패·30초 미만
      for (const id of mineIds) {
        const sdoc = await pages('/stat/callee?' + q(id) + '&start_date=' + AIO.from30 + '&end_date=' + AIO.end, 30);
        for (const doc of sdoc.docs) {
          const t = tables(doc, ['상담사 닉네임', '전체통화', '성공통화', '실패통화', '30초미만'])[0];
          if (!t) { if (doc === sdoc.docs[0]) notes.push('상담아이템별통계를 읽지 못했습니다'); continue; }
          const at = (h) => t.heads.indexOf(h);
          for (const r of t.rows) {
            const code = nicks.get(n(r.cells[at('상담사 닉네임')]).replace(/\s*\([^)]*\)\s*$/, ''));
            if (!code) continue;
            const p = of(code); p.calls = p.calls || { all: 0, ok: 0, fail: 0, short: 0 };
            p.calls.all += money(r.cells[at('전체통화')]) || 0; p.calls.ok += money(r.cells[at('성공통화')]) || 0; p.calls.fail += money(r.cells[at('실패통화')]) || 0; p.calls.short += money(r.cells[at('30초미만')]) || 0;
          }
        }
      }
        return { notes };
      };
      const memoPart = async () => {
        const notes = [];
      // 최근 메모(180일, 누가 적었든 내 담당 상담사에 대한 것): 상담사마다 건수와 최근 3건(전화번호·메일은 가린다)
      let memoAll = 0, memoMine = 0;
      {
        const mdoc = await pages('/callee/memo?start_date=' + AIO.from180 + '&end_date=' + AIO.end, 120, AIO.memoPages);
        out.memoPages = mdoc.total;
        if (mdoc.cut) notes.push('메모가 120쪽을 넘어 최근 것만 읽었습니다');
        for (const doc of mdoc.docs) {
          const t = tables(doc, ['구분', '닉네임', '내용', '등록일'])[0];
          if (!t) { if (doc === mdoc.docs[0]) notes.push('상담사 메모관리를 읽지 못했습니다'); continue; }
          const at = (h) => t.heads.indexOf(h);
          for (const r of t.rows) {
            memoAll++;
            const code = nicks.get(n(r.cells[at('닉네임')]));
            if (!code) continue;
            memoMine++;
            const p = of(code); p.memo = p.memo || { count: 0, last: [] };
            p.memo.count++;
            p.memo.last.push({ date: day(r.cells[at('등록일')]), type: n(r.cells[at('구분')]).slice(0, 12), text: clean(r.cells[at('내용')]).slice(0, 120) });
          }
        }
      }
      out.memoNote = '최근 180일 메모 ' + memoAll + '건 중 내 담당 상담사 ' + memoMine + '건';
      for (const p of person.values()) if (p.memo) p.memo.last = p.memo.last.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
        return { notes };
      };
      const reportPart = async () => {
        const notes = [];
      // 신고 대기: 채팅·후기 신고(최근 90일, 계정 아이디로 내 담당을 찾는다)와 신고된 포스팅 댓글
      out.report = [];
      const account = (td) => { const text = n(td && td.textContent); for (const token of text.split(/[\s()\[\],]+/)) { if (mine.has(token)) return token; if (ids.has(token)) return ids.get(token); } return ''; }; // 계정 칸은 "코드 (닉네임)" 꼴이다
      for (const [kind, url, label] of [['chat', '/cs/chatNotify', '채팅 신고'], ['comment', '/cs/commentNotify', '후기 신고']]) {
        const ndoc = await pages(url + '?start_date=' + AIO.from90 + '&end_date=' + AIO.end, 20);
        for (const doc of ndoc.docs) {
          const t = tables(doc, ['신고유형', '등록자', '신고할 계정', '신고내용', '처리상태', '등록일'])[0];
          if (!t) { if (doc === ndoc.docs[0]) notes.push(label + ' 화면을 읽지 못했습니다'); continue; }
          const at = (h) => t.heads.indexOf(h);
          for (const r of t.rows) {
            if (!/대기/.test(r.cells[at('처리상태')] || '')) continue;
            const target = account(r.tr.children[at('신고할 계정')]), by = account(r.tr.children[at('등록자')]);
            if (!target && !by) continue;
            out.report.push({ key: 'N' + kind + r.cells[at('NO')], code: target || by, kind: label, side: target ? '신고당함' : '신고함', text: clean(r.cells[at('신고내용')]).slice(0, 80), date: day(r.cells[at('등록일')]) });
          }
        }
      }
      const pc = await pages('/items/postcomment', 30);
      for (const doc of pc.docs) {
        const t = tables(doc, ['댓글 작성일', '작성 상담사', '신고여부', '신고사유'])[0];
        if (!t) { if (doc === pc.docs[0]) notes.push('포스팅 댓글관리를 읽지 못했습니다'); continue; }
        const at = (h) => t.heads.indexOf(h);
        for (const r of t.rows) {
          if (r.cells[at('신고여부')] !== 'Y') continue;
          const sel = r.tr.querySelector('select[name="commentUpdate"]'), chosen = sel ? n((sel.querySelector('option[selected]') || sel.options[sel.selectedIndex] || {}).textContent) : '';
          const code = ce(r.tr);
          if (!code || !mine.has(code) || (chosen && chosen !== '미처리')) continue;
          out.report.push({ key: 'Npost' + r.cells[at('NO')], code, kind: '포스팅 댓글 신고', side: '내 포스팅의 댓글', text: clean(r.cells[at('신고사유')]).slice(0, 80), date: day(r.cells[at('댓글 작성일')]) });
        }
      }
        return { notes };
      };
      // 서로 무관한 화면이라 함께 읽는다(읽는 화면·조건은 차례로 읽을 때와 같다). 참고 줄은 예전 순서대로 붙인다
      // 섭외리스트의 상태별 건수(회사 전체, 숫자만). 추진 과제 화면의 섭외 진행에 쓴다
      const castPart = async () => {
        const notes = [];
        try {
          const doc = await get('/callee/cast');
          const page = n(doc.body ? doc.body.textContent : '');
          out.cast = {};
          for (const label of ['입력전', '상담대기', '재상담필요', '연락안됨', '재통화', '통화완료', '면접제의', '등록예정', '등록완료', '합격']) { const m = page.match(new RegExp(label + '\\s*([\\d,]+)\\s*건')); if (m) out.cast[label] = Number(m[1].replace(/,/g, '')); }
        } catch (e) { if (e.login) throw e; notes.push('섭외리스트를 읽지 못했습니다'); }
        return { notes };
      };
      const sections = [promoPart, gradePart, scorePart, callsPart, memoPart, reportPart, castPart];
      const done = await Promise.all(sections.map((run) => run()));
      const failed = done.find((r) => r && r.error);
      if (failed) return failed;
      for (const r of done) out.notes.push(...((r && r.notes) || []));
      // 코드 대신 닉네임으로 내보낸다(화면은 닉네임으로 붙인다)
      const label = (code) => { const c = mine.get(code) || {}; return { nick: c.nick || '', name: c.name || '', cat: c.cat || '' }; };
      out.promo = out.promo.map((x) => ({ ...x, ...label(x.code) })); out.demote = out.demote.map((x) => ({ ...x, ...label(x.code) })); out.report = out.report.map((x) => ({ ...x, ...label(x.code) }));
      out.people = {};
      for (const [code, p] of person) { const c = mine.get(code); if (c && c.nick && nicks.get(c.nick) === code) out.people[c.nick] = p; }
    } else {
      // ④ 인센티브(소개비) 지급대기: 담당자로 걸러 읽는다
      let incIds = AIO.incentiveIds || [], incOptions = null, bad = 0, incPages = 1;
      if (!incIds.length) {
        incOptions = optionsOf(await get('/callee/incentive'));
        incIds = incOptions.filter((o) => o[1] === AIO.manager).map((o) => o[0]);
        if (!incIds.length) return { error: 'manager', managers: out.managers, where: '인센티브 관리' };
      }
      for (let attempt = 0; attempt < 2; attempt++) {
      out.incentive = []; out.incentiveAll = 0; out.incentiveReview = 0; bad = 0;
      let firstDoc = null;
      for (const id of incIds) {
        const got = await pages('/callee/incentive/?regist_id=' + encodeURIComponent(id), 60, AIO.incentivePages);
        incPages = Math.max(incPages, got.total);
        if (!firstDoc) firstDoc = got.docs[0];
        for (const doc of got.docs) {
          const tb = doc.querySelector('table');
          const heads = tb ? n(tb.querySelector('thead') && tb.querySelector('thead').textContent) : '';
          if (!/소개비 상태/.test(heads) || !/추천인/.test(heads)) return { error: 'columns', where: '인센티브 관리' };
          for (const tr of tb.querySelectorAll('tbody tr')) {
            const c = [...tr.children].map((td) => n(td.textContent));
            if (c.length === 1) continue; // "내역 없음" 줄
            if (c.length !== 14) { bad++; continue; }
            out.incentiveAll++;
            if (/심사/.test(c[8]) || /심사/.test(c[11])) out.incentiveReview++;
            if (!/지급대기/.test(c[8]) && !/지급대기/.test(c[11])) continue;
            out.incentive.push({ key: ce(tr) || (c[2] + '|' + c[3]), who: c[2], cat: c[1], reg: c[3], status: c[8], recommender: c[10], recStatus: c[11] });
          }
        }
      }
      if (incOptions) break;
      incOptions = optionsOf(firstDoc);
      const fresh = incOptions.filter((o) => o[1] === AIO.manager).map((o) => o[0]);
      if (!fresh.length) return { error: 'manager', managers: out.managers, where: '인센티브 관리' };
      if (same(fresh, incIds)) break;
      incIds = fresh;
      }
      out.incentiveIds = incIds; out.incentivePages = incPages;
      if (bad && !out.incentiveAll) return { error: 'columns', where: '인센티브 관리' };
      if (bad) out.notes.push('인센티브 표에서 모양이 다른 줄 ' + bad + '개는 읽지 않았습니다');
    }
    return out;
  } catch (e) {
    if (e.login) return { error: 'login' };
    return { error: String(e.message || e) };
  }
}

const code = (onlyCheck) => `
const AIO = ${JSON.stringify({ origin: athena, manager, only, onlyCheck, start: readStart, ruleStart: windowStart, end: windowEnd, from30: kstDay(30), from90: kstDay(90), from180: kstDay(180), monthStart: kstDay(0).slice(0, 8) + '01', ...remembered })};
const aioTab = await openTab(AIO.origin + '/assets/js/AppCsrfAjax.js');
// 오래 걸리는 읽기는 화면 안에서 돌려 두고 끝났는지만 짧게 묻는다(한 번의 호출이 30초를 넘으면 브라우저 연결이 끊긴다)
await aioTab.evaluate((AIO) => { window.__aioOut = null; (${collect.toString()})(AIO).then((v) => { window.__aioOut = v; }, (e) => { window.__aioOut = { error: String((e && e.message) || e) }; }); }, AIO);
let aioData = null;
for (let i = 0; i < 220 && !aioData; i++) { await sleep(1000); aioData = await aioTab.evaluate(() => window.__aioOut); }
if (!aioData) aioData = { error: '아테나 화면을 읽는 데 너무 오래 걸렸습니다' };
console.log('AIO_RESULT' + JSON.stringify(aioData) + 'AIO_END');
await closeTab(aioTab);
`;

// 규정 점검: 글과 답변을 따로 보고, 걸린 분류와 앞뒤 글 조각만 남긴다(글 전체는 저장하지 않는다)
function flagged(rows, textLabel, replyLabel) {
  const list = [];
  for (const row of rows || []) {
    const hits = [...checkText(row.text, rules).map((h) => ({ ...h, side: textLabel })), ...checkText(row.reply, rules).map((h) => ({ ...h, side: replyLabel }))];
    if (!hits.length) continue;
    list.push({ key: row.key, name: row.nick, sub: hits.slice(0, 3).map((h) => h.side + ' [' + h.word + '] ' + h.snippet).join(' / ').slice(0, 198), tags: [...new Set(hits.map((h) => h.category))], date: row.date });
  }
  return list;
}

const LOGIN = '아테나 로그인이 필요합니다. Aside 브라우저에서 아테나(관리 프로그램)에 로그인한 뒤 "로그인했어"라고 답해 주세요.';
const who = (c) => c.nick && c.nick !== c.name ? `${c.nick} (${c.name})` : c.name || c.nick;
const join = (...parts) => parts.filter(Boolean).join(' · ');

function main() {
  const started = Date.now();
  const got = repl(code(checkOnly), '아테나');
  // 담당자 목록은 현황판의 선택 칸에 쓰도록 남긴다
  {
    const now = readJson(settingsFile, {});
    const next = { ...now };
    if (Array.isArray(got.managers) && got.managers.length) next.managers = got.managers;
    if (manager && !got.error) {
      const old = now.memo && now.memo.manager === manager ? now.memo : {};
      next.memo = { ...old, manager, ...(got.managerIds ? { managerIds: got.managerIds } : {}), ...(got.calleePages ? { calleePages: got.calleePages } : {}), ...(got.incentiveIds ? { incentiveIds: got.incentiveIds } : {}), ...(got.incentivePages ? { incentivePages: got.incentivePages } : {}), ...(got.gradePages ? { gradePages: got.gradePages } : {}), ...(got.memoPages ? { memoPages: got.memoPages } : {}) };
    } else if (got.error === 'manager') delete next.memo;
    if (JSON.stringify(next) !== JSON.stringify(now)) writeJson(settingsFile, next);
  }
  if (got.error === 'login') fail(LOGIN);
  if (got.error === 'manager') fail(manager ? `아테나 담당자 목록에 "${manager}"이(가) 없습니다${got.where ? `(${got.where})` : ''}. 현황판 화면에서 담당자 이름을 다시 골라 주세요.` : '담당자 이름이 정해지지 않았습니다. 현황판 화면(대시보드 → 현황판)에서 본인 이름을 고르거나 적은 뒤 다시 실행해 주세요.');
  if (got.error === 'columns') fail(`아테나 ${got.where} 화면에서 필요한 열을 찾지 못했습니다. 화면 구성이 바뀌었는지 확인해 주세요.`);
  if (got.error) fail(`아테나를 읽지 못했습니다: ${got.error}`);
  if (checkOnly) { console.log(`아테나 로그인·담당자(${manager}) 확인됨`); return; }

  // 규정 점검은 점검 기간의 글만(7일을 읽는 것은 고민 주제 집계 때문이다)
  const ruleQna = got.qna ? got.qna.filter(inRuleWindow) : got.qna, ruleReview = got.review ? got.review.filter(inRuleWindow) : got.review;
  const items = {
    assign: (got.assign || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.cat, c.stage, c.state), tags: [/\d/.test(c.fin) ? c.fin : '정산정보 미입력'], date: c.reg })),
    partner: (got.partner || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.stage, c.cat), tags: ['검토중'], date: c.date })),
    posting: (got.posting || []).map((c) => ({ key: c.key, name: c.nick, sub: c.title, tags: ['대기'], date: c.date })),
    mentor: (got.mentor || []).map((c) => ({ key: c.key, name: who(c), sub: '멘토 신청', tags: [c.state || '신청'], date: c.date })),
    mentee: (got.mentee || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.role, c.other), tags: ['신청'], date: c.date })),
    qna: flagged(ruleQna, '고객 문의', '상담사 답변'),
    review: flagged(ruleReview, '후기', '상담사 댓글'),
    promo: (got.promo || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.cat, c.from && c.to ? `${c.from} → ${c.to}` : c.to, c.base ? `기준 ${c.base}` : ''), tags: [c.state], date: c.date })),
    demote: (got.demote || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.cat, c.from && c.to ? `${c.from} → ${c.to}` : c.to, c.reason), tags: c.states || [c.state], date: c.date })),
    report: (got.report || []).map((c) => ({ key: c.key, name: who(c), sub: join(c.side, c.text), tags: [c.kind], date: c.date })),
    incentive: (got.incentive || []).map((c) => ({ key: c.key, name: c.who, sub: join(c.cat, c.recommender && c.recommender !== '-' ? `추천인 ${c.recommender}` : ''), tags: [...new Set([c.status, c.recStatus].filter((s) => /지급대기/.test(s)))], date: c.reg })),
  };
  const span = windowStart === windowEnd ? windowEnd : windowStart + ' ~ ' + windowEnd;
  const notes = {
    mentor: '', mentee: '', promo: `내 담당 ${got.mine}명 중`, demote: `내 담당 ${got.mine}명 중`, report: '최근 90일 신고 중 대기',
    qna: got.qna ? span + ' 내 담당 ' + ruleQna.length + '건 점검(전체 ' + got.qnaAll + '건 중)' : '',
    review: got.review ? span + ' 내 담당 ' + ruleReview.length + '건 점검(전체 ' + got.reviewAll + '건 중)' : '',
    assign: `내 담당 ${got.mine}명 중`,
    partner: '',
    posting: got.postingAll !== undefined ? `전체 대기 ${got.postingAll}건 중` : '',
    incentive: got.incentiveAll !== undefined ? `내 담당 ${got.incentiveAll}건 중(심사 중 ${got.incentiveReview}건)` : '',
  };
  const old = readJson(panelFile, null);
  // 담당자가 바뀌면 지난 목록과 비교하지 않는다
  const base = old && old.version === 1 && old.manager === manager ? old : emptyPanel(manager);
  const at = nowIso(), counts = {}, fresh = {};
  const panel = { ...emptyPanel(manager), updatedAt: at, error: null };
  panel.cards = CARDS.map((def) => {
    const before = (base.cards || []).find((c) => c.id === def.id) || { items: [], checkedAt: '', note: '' };
    const link = athena + def.path;
    if (def.group !== only) return { id: def.id, title: def.title, hint: def.hint, when: def.when, link, checkedAt: before.checkedAt || '', note: before.note || '', items: before.items || [] };
    const seen = new Map((before.items || []).map((i) => [i.key, i]));
    const first = !before.checkedAt;
    const list = items[def.id].map((i) => ({ ...i, firstSeen: seen.get(i.key)?.firstSeen || at, isNew: !first && !seen.has(i.key) }));
    // 규정 점검은 하루씩 넘어가므로, 이번에 읽은 기간보다 앞에 걸렸던 글은 keepDays 동안 남겨 둔다(확인함으로 접을 수 있다)
    if (def.group === 'daily') {
      const have = new Set(list.map((i) => i.key)), cutoff = kstDay(rules.keepDays);
      for (const old of before.items || []) if (!have.has(old.key) && old.date && old.date < windowStart && old.date >= cutoff) list.push({ ...old, isNew: false });
    }
    counts[def.id] = list.length; fresh[def.id] = list.filter((i) => i.isNew).length;
    return { id: def.id, title: def.title, hint: def.hint, when: def.when, link, checkedAt: at, note: [notes[def.id], ...(got.notes || [])].filter(Boolean).join(' · '), items: list };
  });
  writeJson(panelFile, panel);
  if (only === 'daily') {
    // 고민 주제 집계: 내 담당 상담사의 1:1 문의·후기 글에서 주제 낱말이 나온 글 수만 날짜별로 남긴다. 글과 이름은 남기지 않는다
    const TOPICS = { '재회': /재회|다시 만나|돌아올|헤어진/, '속마음': /속마음|마음이 궁금|어떻게 생각|진심/, '연락': /연락|카톡|답장|차단|읽씹/, '짝사랑·썸': /짝사랑|썸|호감|고백/, '이별·갈등': /이별|헤어|싸우|다툼|갈등/, '결혼·궁합': /결혼|궁합|배우자|혼인|상견례/,
      '이직·취업': /이직|취업|면접|퇴사|직장|회사/, '사업·금전': /사업|금전|재물|투자|매매|돈|대출/, '시험·학업': /시험|합격|학업|수능|공부/, '가족·자녀': /가족|부모|자녀|아이|남편|아내|시댁/, '건강': /건강|수술|병원|아프/, '이사·이동': /이사|이동|해외|유학/ };
    const file = path.join(board, '과제', '고민주제.json');
    const store = readJson(file, null);
    const days = store && store.version === 1 && store.days && typeof store.days === 'object' ? store.days : {};
    const fresh = {};
    for (const row of [...(got.qna || []), ...(got.review || [])]) {
      const day = dayOf(row.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const bucket = fresh[day] || (fresh[day] = { _n: 0 });
      bucket._n++;
      for (const [name, re] of Object.entries(TOPICS)) if (re.test(String(row.text || ''))) bucket[name] = (bucket[name] || 0) + 1;
    }
    if (got.dailyCut) { const first = Object.keys(fresh).sort()[0]; if (first) delete fresh[first]; }
    // 이번에 읽은 날짜는 새 값으로 바꾸고(같은 글을 두 번 세지 않게), 180일이 지난 날짜는 버린다
    const cutoff = kstDay(180);
    const next = Object.fromEntries(Object.entries({ ...days, ...fresh }).filter(([d]) => d >= cutoff).sort());
    writeJson(file, { version: 1, updatedAt: at, note: '주제 낱말이 나온 글 수(내 담당 상담사의 1:1 문의·후기). 글과 이름은 저장하지 않는다', days: next });
  }
  // 상담사 화면에 붙일 값(닉네임별 단계 진행·노출 점수·통화 품질·최근 메모·승급/강등 예정). 저장소에는 올리지 않는 이 PC의 파일이다
  if (only === 'status') writeJson(path.join(board, '상담사', '아테나.json'), { version: 1, updatedAt: at, manager, months: got.months || [], callsFrom: kstDay(30), callsTo: windowEnd, cast: got.cast || {}, people: got.people || {} });

  const out = opt('out');
  const kst = new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  if (out) writeJson(out, { ok: true, only, manager, checkedAtKST: kst, counts, new: fresh, notes: got.notes || [], panel: '보관함/현황판/athena.json', ...(only === 'status' ? { people: Object.keys(got.people || {}).length } : {}) });
  for (const def of CARDS.filter((c) => c.group === only)) console.log(`${def.title}: ${counts[def.id]}건${fresh[def.id] ? ` (새로 ${fresh[def.id]}건)` : ''}`);
  if (only === 'status' && got.memoNote) console.log(got.memoNote);
  if (only === 'status') console.log(`상담사 화면용 값: ${Object.keys(got.people || {}).length}명(단계 진행·노출 점수·통화 품질·최근 메모)`);
  for (const note of got.notes || []) console.log(`참고: ${note}`);
  console.log(`담당자 ${manager} · 현황판에 반영함 · 걸린 시간 ${Math.round((Date.now() - started) / 1000)}초`);
}
main();
