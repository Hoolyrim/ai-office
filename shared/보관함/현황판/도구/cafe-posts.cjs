#!/usr/bin/env node
// 카페 내 글 반응 확인: 네이버 카페의 전체 글 목록에서 내 닉네임으로 쓴 글만 골라 제목·게시판·날짜·조회·댓글·좋아요를 읽어 둔다.
// Aside 브라우저의 네이버 로그인으로 글 목록만 읽는다(읽기 전용: 글쓰기·댓글·좋아요를 하지 않는다). AI를 쓰지 않는다.
//
//   node 보관함/현황판/도구/cafe-posts.cjs [--out <결과.json>]
//   node 보관함/현황판/도구/cafe-posts.cjs --check      카페 글 목록을 읽을 수 있는지만 확인(시작 전 점검용)
//
// 카페 주소: 같은 폴더의 설정.json {"cafe":"https://cafe.naver.com/f-e/cafes/<숫자>/menus/0"}
// 닉네임: 보관함/현황판/과제/설정.json {"cafeNick":"카페에서 쓰는 닉네임"} — 현황판 → 추진 과제 화면에서 적는다(사람마다 다르다). 비워 두면 지금 로그인한 계정이 쓴 글을 읽는다
// 남기는 값: 내 글의 글 번호·게시판·제목·날짜·조회·댓글·좋아요. 다른 사람의 글과 닉네임은 남기지 않는다.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? String(args[i + 1] ?? '') : ''; };
const board = opt('vault') || path.join(__dirname, '..');
const outFile = path.join(board, '과제', '카페글.json');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; } };
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`); fs.renameSync(tmp, file); };
const checkOnly = args.includes('--check');
const DAYS = 90, PAGE = 50, MAX_PAGES = 60;
function fail(message) {
  if (!checkOnly) { const old = readJson(outFile, null) || { version: 1, posts: [] }; try { writeJson(outFile, { ...old, error: { at: new Date().toISOString(), message } }); } catch { /* 기록하지 못해도 사유는 출력한다 */ } }
  console.error(message); process.exit(1);
}

// 카페 활동 닉네임이 아직 없으면 지금 로그인한 계정의 닉네임을 적어 둔다(PC마다 처음 한 번. 그 뒤로는 그 값이 고정이고 현황판 → 추진 과제에서 바꾼다)
function rememberNick(found) {
  const name = String(found || '').trim().slice(0, 40);
  if (!name) return;
  try {
    const file = path.join(board, '과제', '설정.json');
    let all = {}; try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { all = {}; }
    if (!all || typeof all !== 'object' || Array.isArray(all) || String(all.cafeNick || '').trim()) return;
    all.cafeNick = name;
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(all, null, 1) + '\n'); fs.renameSync(file + '.tmp', file);
  } catch { /* 적지 못해도 읽기는 계속한다 */ }
}
const cafeUrl = String(opt('cafe') || readJson(path.join(__dirname, '설정.json'), {}).cafe || '');
const cafeId = (cafeUrl.match(/cafes\/(\d{4,12})/) || [])[1] || '';
const nick = String(opt('nick') || readJson(path.join(board, '과제', '설정.json'), {}).cafeNick || '').trim();

function asideBin() {
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Aside', 'CLI', 'current', 'aside.exe') : '';
  const home = path.join(process.env.HOME || process.env.USERPROFILE || '', '.aside', 'bin', 'aside');
  for (const p of [local, home]) if (p && fs.existsSync(p)) return p;
  return 'aside';
}
// 브라우저(카페 화면) 안에서 실행된다. 화면이 쓰는 글 목록 조회만 부른다(GET)
async function collect(AIO) {
  const api = (page) => 'https://apis.naver.com/cafe-web/cafe-boardlist-api/v1/cafes/' + AIO.cafeId + '/menus/0/articles?page=' + page + '&pageSize=' + AIO.pageSize + '&sortBy=TIME&viewType=L';
  const get = async (page) => { const r = await fetch(api(page), { credentials: 'include' }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
  try {
    const first = await get(1);
    const list = first && first.result && Array.isArray(first.result.articleList) ? first.result.articleList : null;
    if (!list) return { error: 'shape' };
    if (AIO.onlyCheck) return { ok: true };
    const posts = []; let read = 0, reached = false, pages = 0, found = '';
    for (let page = 1; page <= AIO.maxPages && !reached; page++) {
      const data = page === 1 ? first : await get(page);
      const rows = (data.result && data.result.articleList) || [];
      pages = page;
      if (!rows.length) break;
      for (const row of rows) {
        const it = row && row.item; if (!it) continue;
        read++;
        if (it.writeDateTimestamp < AIO.since) { reached = true; continue; }
        // 닉네임을 적어 두었으면 그 닉네임의 글, 비워 두었으면 지금 로그인한 계정이 쓴 글
        const who = String((it.writerInfo && it.writerInfo.nickName) || '').trim();
        if (AIO.nick ? who !== AIO.nick : it.self !== true) continue;
        if (!AIO.nick && who) found = who;
        posts.push({ id: it.articleId, menu: String(it.menuName || ''), subject: String(it.subject || ''), at: it.writeDateTimestamp, views: it.readCount, comments: it.commentCount, likes: it.likeCount });
      }
      if (rows.length < AIO.pageSize) break;
    }
    return { posts, read, pages, found, cut: !reached && pages >= AIO.maxPages };
  } catch (e) { return { error: String((e && e.message) || e) }; }
}

function main() {
  if (!cafeId) fail('카페 주소가 없습니다. 보관함/현황판/도구/설정.json에 "cafe":"https://cafe.naver.com/f-e/cafes/…/menus/0"을 적어 주세요.');
  const AIO = { cafeId, nick, onlyCheck: checkOnly, pageSize: PAGE, maxPages: MAX_PAGES, since: Date.now() - DAYS * 86400000 };
  const code = `
const AIO = ${JSON.stringify(AIO)};
const aioTab = await openTab(${JSON.stringify(`https://cafe.naver.com/f-e/cafes/${cafeId}/menus/0`)});
await sleep(2500);
await aioTab.evaluate((AIO) => { window.__aioOut = null; (${collect.toString()})(AIO).then((v) => { window.__aioOut = v; }, (e) => { window.__aioOut = { error: String((e && e.message) || e) }; }); }, AIO);
let aioData = null;
for (let i = 0; i < 160 && !aioData; i++) { await sleep(500); aioData = await aioTab.evaluate(() => window.__aioOut); }
console.log('AIO_RESULT' + JSON.stringify(aioData || { error: '카페 글 목록을 읽는 데 너무 오래 걸렸습니다' }) + 'AIO_END');
await closeTab(aioTab);
`;
  const r = spawnSync(asideBin(), ['repl', '--json', '--file', '-'], { input: code, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 150000 });
  if (r.error) fail(`Aside를 실행하지 못했습니다(${r.error.message}). Aside 앱과 CLI가 설치돼 있는지 확인해 주세요.`);
  let parsed; try { parsed = JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch { fail('Aside 응답을 읽지 못했습니다(카페 글 목록).'); }
  const text = (parsed.run?.content || []).map((c) => c.text || '').join('\n');
  const at = text.indexOf('AIO_RESULT');
  if (at < 0) fail(`카페 글 목록을 읽지 못했습니다: ${String(parsed.run?.error || '').slice(-200) || '응답 없음'}`);
  const end = text.indexOf('AIO_END', at);
  const got = JSON.parse(text.slice(at + 10, end < 0 ? undefined : end));
  if (got.error) fail(`카페 글 목록을 읽지 못했습니다(${got.error}). Aside 브라우저에서 네이버에 로그인돼 있고 카페에 가입돼 있는지 확인한 뒤 "확인했어"라고 답해 주세요.`);
  if (checkOnly) { console.log('카페 글 목록 읽기 확인됨'); return; }
  const kst = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
  const posts = got.posts.map((p) => ({ id: Number(p.id), menu: p.menu.slice(0, 40), subject: p.subject.slice(0, 160), date: kst(p.at), views: Number(p.views) || 0, comments: Number(p.comments) || 0, likes: Number(p.likes) || 0, url: `https://cafe.naver.com/f-e/cafes/${cafeId}/articles/${Number(p.id)}` }))
    .sort((a, b) => b.id - a.id);
  const now = new Date().toISOString();
  const shown = nick || got.found || '';
  if (!nick) rememberNick(got.found);
  writeJson(outFile, { version: 1, updatedAt: now, nick: shown, byLogin: !nick && !shown, days: DAYS, read: got.read, cut: got.cut === true, error: null, posts });
  const out = opt('out');
  if (out) writeJson(out, { ok: true, nick: shown, posts: posts.length, read: got.read, days: DAYS });
  console.log(`카페 내 글: ${posts.length}건 (${nick ? `닉네임 ${nick}` : `로그인한 계정${shown ? ` ${shown}` : ''}`}, 최근 ${DAYS}일 글 ${got.read}건 중)`);
  if (got.cut) console.log(`참고: 글이 많아 최근 ${MAX_PAGES * PAGE}건까지만 읽었습니다`);
  console.log('현황판 → 추진 과제에서 확인합니다.');
}
if (require.main === module) main();
