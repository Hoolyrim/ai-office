// 고정 절차: 자주 시키는 정형 업무는 검증된 계획을 저장해 두고, 비서실장 계획 호출 없이 바로 실행한다.
// 작업 공간 org/recipes.json에 둔다(회사마다 다르다). 이 PC에서만 쓰는 절차는 org/recipes.local.json에 둔다. 의도 판별이 지시에 맞는 절차 id를 고르고, 여기서 계획으로 바꾼다.
// 절차는 계획만 정한다. 외부 작업 허용·위임은 지금처럼 대표 원문 근거로만 정해지고, 절차가 허용되지 않은 외부 작업을 담고 있으면 쓰지 않는다.
//
// 형식: { version: 1, recipes: [{ id, when, plan: { goal, stages, review, deliverables, publications, gaps } }] }
// plan 안의 문자열에 쓸 수 있는 자리 표시:
//   {{task}}                업무 id
//   {{date}}                오늘 날짜(이 PC 시각, YYYY-MM-DD)
//   {{from:<단계 id>:<키>}}  goal·단계 title에만. 그 단계의 JSON 산출물이 나온 뒤 그 값으로 채운다(아래 fillFrom)
// 단계에 tool: { script, args }가 있으면 AI 없이 그 도구만 실행한다(아래 recipeToolStage)
//   {{request}}             대표 지시 원문
//   {{latest:<경로 무늬>}}   작업 공간에서 무늬에 맞는 가장 최근 파일(무늬의 *는 한 폴더 이름, **는 여러 폴더). 없으면 이 절차를 쓰지 않는다
//   {{connection:<제공자>}}  연결된 그 제공자 계정이 하나일 때 그 id(예: naverworks). 없거나 여럿이면 이 절차를 쓰지 않는다
//   {{connection:<제공자>:<도메인>}}  그 제공자 계정 가운데 이 도메인을 열 수 있는 계정이 하나일 때 그 id
//                           (예: web:hongcafe.peoplev.co.kr — 일반 웹사이트 계정이 여럿이어도 사이트로 가린다)
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { killTree } from './cli.mjs';
import { connectionAllowsUrl } from './connections.mjs';

const ID = /^[a-z][a-z0-9-]{1,40}$/;
const today = () => new Date().toLocaleDateString('sv');

// 절차 파일: org/recipes.json(공유 구성을 가져온 PC는 서버를 켤 때 공유 절차로 통째로 바뀐다)과
// org/recipes.local.json(이 PC 전용. 공유 맞춤·배포가 건드리지 않는다). id가 같으면 이 PC 전용 절차를 쓴다
export const RECIPE_FILES = Object.freeze(['recipes.json', 'recipes.local.json']);
export function loadRecipes(root) {
  const byId = new Map();
  for (const name of RECIPE_FILES) {
    const file = join(root, 'org', name);
    if (!existsSync(file)) continue;
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    for (const r of Array.isArray(data?.recipes) ? data.recipes : []) {
      if (r && ID.test(r.id) && typeof r.when === 'string' && r.when.trim() && r.plan && typeof r.plan === 'object' && Array.isArray(r.plan.stages) && r.plan.stages.length) byId.set(r.id, r);
    }
  }
  return [...byId.values()];
}

// 예약 화면에 보여 줄 절차의 성격: 도구만 도는지(AI 호출 없음), 밖으로 나가는 일(발송·게시)이 있는지
export const recipeKinds = (root) => loadRecipes(root).map((r) => ({ id: r.id, goal: String(r.plan.goal || '').slice(0, 80), dept: String(r.plan.stages.find((s) => s && s.dept)?.dept || ''),
  toolOnly: r.plan.stages.every((s) => s && s.tool && typeof s.tool === 'object'), publishes: Array.isArray(r.plan.publications) && r.plan.publications.length > 0 }));

// 정해진 보고: 절차에 autoReport: true가 있고 모든 단계가 도구 단계이며 밖으로 나가는 일이 없으면, 최종 검토에 AI를 부르지 않고 도구가 남긴 줄로 보고를 만든다.
// 읽기만 하는 정기 확인 업무(현황판 갱신 등)에 쓴다. 판단이 필요한 절차에는 켜지 않는다
export function recipeAutoReport(root, id) {
  const r = loadRecipes(root).find((x) => x.id === id);
  return Boolean(r && r.autoReport === true && r.plan.stages.every((s) => s && s.tool && typeof s.tool === 'object') && !(Array.isArray(r.plan.publications) && r.plan.publications.length));
}
// stages: [{ title, output, tail }] — tail은 도구가 마지막에 찍은 줄(실행기가 이미 비밀 값을 가린 글)
export function toolReport({ goal, stages }) {
  const lines = stages.flatMap((s) => String(s.tail || '').split('\n').map((l) => l.trim()).filter(Boolean));
  return [`# ${goal}`, '', '## 완료', ...(lines.length ? lines.map((l) => `- ${l}`) : ['- 도구 실행을 마쳤습니다.']), '', '## 확인 필요', '- 없음', '', '## 근거',
    '- 도구 실행 결과입니다(AI 호출 없음). 정해진 절차라 비서실장 검토를 따로 거치지 않았습니다.', ...stages.map((s) => `- 산출물: \`${s.output}\``), ''].join('\n');
}

// 의도 판별에 보여 줄 목록(계획 내용은 싣지 않는다)
export const recipeChoices = (root) => loadRecipes(root).map((r) => ({ id: r.id, when: r.when.slice(0, 300) }));

const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
// 무늬에 맞는 가장 최근 파일(작업 공간 기준 상대 경로). 숨김 폴더와 node_modules는 보지 않는다
export function latestFile(root, pattern) {
  const parts = String(pattern).replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..')) return null;
  const fixed = [];
  while (parts.length > 1 && !parts[0].includes('*')) fixed.push(parts.shift());
  const re = new RegExp(`^${parts.map((p) => (p === '**' ? '(?:[^/]+/)*' : `${escapeRe(p).replace(/\*/g, '[^/]*')}/`)).join('').replace(/\/$/, '')}$`);
  let best = null, seen = 0;
  const walk = (dir, rel, depth) => {
    if (depth > 8 || seen > 20000) return;
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), next, depth + 1);
      else if (entry.isFile() && re.test(next)) {
        seen++;
        let mtime = 0; try { mtime = statSync(join(dir, entry.name)).mtimeMs; } catch { continue; }
        if (!best || mtime > best.mtime) best = { path: [...fixed, next].join('/'), mtime };
      }
    }
  };
  walk(join(root, ...fixed), '', 0);
  return best?.path || null;
}

// 절차 id → 계획. 쓸 수 없으면 { plan: null, reason }
export function recipePlan(root, { id, task, request = '', connections = [], allowedActions = [], asideAgents = [], env = process.env, runCheck = null } = {}) {
  const recipe = loadRecipes(root).find((r) => r.id === id);
  if (!recipe) return { plan: null, reason: '등록된 고정 절차가 아닙니다.' };
  let reason = '', nickTried = false;
  const opens = (connection, host) => { try { return connectionAllowsUrl(connection, `https://${host}/`); } catch { return false; } };
  // 말투 참고 닉네임(선택): 같은 설정 파일의 cafeStyleNick. 내 닉네임과 다른 회원의 말투를 따르게 할 때 적는다.
  // 말투를 가리키는 자리(--style 뒤, "… 말투", "…가 직접 쓴")에만 쓰고, 내 글을 가려내는 자리(댓글 제외 등)는 언제나 내 닉네임이다
  const styleNick = (() => { try { return String(JSON.parse(readFileSync(join(root, '보관함', '현황판', '과제', '설정.json'), 'utf8')).cafeStyleNick || '').trim(); } catch { return ''; } })();
  const styleSpot = (text, offset, length) => /--style $/.test(text.slice(0, offset)) || /^(?: 제목)? 말투|^가 직접 쓴/.test(text.slice(offset + length));
  const fill = (text) => text.replace(/\{\{(task|date|request|nick|latest:[^}]+|connection:[a-z_]+(?::[a-z0-9.-]+)?)\}\}/g, (match, key, offset) => {
    if (key === 'nick' && /^[^\s,"'\\{}]{1,40}$/.test(styleNick) && styleSpot(text, offset, match.length)) return styleNick;
    // 카페 활동 닉네임: 현황판 → 추진 과제에서 적어 둔 값(보관함/현황판/과제/설정.json의 cafeNick). 글 반응 읽기와 글·댓글 말투 참고가 같은 닉네임을 쓴다
    // 아직 없으면 절차의 시작 전 점검 도구(로그인 확인)를 한 번 돌린다. 도구가 지금 로그인한 계정의 닉네임을 그 파일에 적어 둔다(PC마다 처음 한 번, 그 뒤로는 고정)
    if (key === 'nick') {
      const read = () => { try { return String(JSON.parse(readFileSync(join(root, '보관함', '현황판', '과제', '설정.json'), 'utf8')).cafeNick || '').trim(); } catch { return ''; } };
      let nick = read();
      if (!nick && !nickTried) {
        nickTried = true;
        for (const check of preflightChecks(recipe)) {
          const rel = check.tool.split('\\').join('/');
          if (!preflightToolUsable(root, rel)) continue;
          try { (runCheck || spawnSync)(process.execPath, [join(root, ...rel.split('/')), '--check'], { cwd: root, env: Object.fromEntries(PREFLIGHT_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), windowsHide: true, timeout: 90000, encoding: 'utf8' }); } catch { /* 아래에서 사유로 알린다 */ }
          nick = read();
          if (nick) break;
        }
      }
      if (!nick) reason ||= '카페 활동 닉네임을 확인하지 못했습니다. Aside 브라우저에서 네이버에 로그인한 뒤 다시 지시하거나, 현황판 → 추진 과제에서 닉네임을 적어 주세요.';
      return nick;
    }
    if (key === 'task') return task;
    if (key === 'date') return today();
    if (key === 'request') return String(request).replace(/\[저장 위치\][^\n]*/g, '').trim();
    if (key.startsWith('latest:')) { const found = latestFile(root, key.slice(7).trim()); if (!found) reason ||= `필요한 앞선 결과 파일이 없습니다(${key.slice(7).trim()}).`; return found || ''; }
    const [provider, host = ''] = key.slice(11).split(':');
    const linked = connections.filter((c) => c.provider === provider && c.status === 'connected' && (!host || opens(c, host)));
    const name = host ? `${host}을(를) 여는 ${provider}` : provider;
    if (linked.length !== 1) reason ||= `연결된 ${name} 계정이 ${linked.length ? '여럿' : '없'}습니다.`;
    return linked.length === 1 ? linked[0].id : '';
  });
  const deep = (value) => typeof value === 'string' ? fill(value) : Array.isArray(value) ? value.map(deep) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)])) : value;
  const body = deep(recipe.plan);
  if (reason) return { plan: null, reason };
  // 절차의 단계는 도구 실행·문서 작성이다. Aside 직원(브라우저 전용)이 맡으면 도구를 못 돌리고 권한 대기로 멈추므로 절차를 쓰지 않는다
  const asideStage = (Array.isArray(body.stages) ? body.stages : []).find((s) => asideAgents.includes(s.agent));
  if (asideStage) return { plan: null, reason: `절차의 "${asideStage.title || asideStage.id}" 단계 담당(${asideStage.agent})이 Aside 직원입니다. Aside 직원은 도구 실행·문서 작성 단계를 맡을 수 없습니다. 직원 엔진을 되돌리거나 절차의 담당을 바꿔 주세요.` };
  const publications = Array.isArray(body.publications) ? body.publications : [];
  if (publications.some((p) => !allowedActions.includes(p.action))) return { plan: null, reason: '대표가 이번 지시에서 시키지 않은 외부 작업이 들어 있는 절차입니다.' };
  // 지난 업무 산출물을 참고 자료로 적어 둔 입력(outputs/<날짜>/<다른 업무>/…)은 절차를 만든 PC에만 있다. 이 PC에 없으면 그 입력만 빼고 절차를 쓴다
  // (2026-12-02: 받아 쓰는 PC에서 참고 파일 하나가 없어 절차 전체를 못 쓰고 비서실장이 계획을 다시 세우면서 절차의 규칙이 바뀌었다)
  const dropped = [];
  for (const stage of Array.isArray(body.stages) ? body.stages : []) {
    if (!stage || !Array.isArray(stage.inputs)) continue;
    stage.inputs = stage.inputs.filter((input) => {
      const past = typeof input === 'string' && /^outputs\/\d{4}-\d{2}-\d{2}\/[^/]+\//.test(input) && !input.startsWith(`outputs/${task}/`) && !input.includes('..');
      if (!past || existsSync(join(root, ...input.split('/')))) return true;
      if (!dropped.includes(input)) dropped.push(input);
      return false;
    });
  }
  // {{from:…}}은 그 단계가 끝난 뒤에 채운다. 그 전에는 …로 보인다
  const blank = (text) => typeof text === 'string' ? fillFrom(text, () => null) : text;
  return { recipe, dropped, plan: { version: 1, task, goal: blank(String(body.goal || recipe.id)), stages: body.stages.map((s) => s && typeof s === 'object' ? { ...s, title: blank(s.title) } : s), review: body.review || { by: 'chief', criteria: '대표 요청 충족' },
    deliverables: Array.isArray(body.deliverables) ? body.deliverables : [], gaps: [], publications } };
}

// 시작 전 점검: 절차에 preflight: [{ tool: '보관함/<폴더>/도구/<이름>.cjs' }]가 있으면 그 도구를 `--check`로 실행한다(로그인·설정 확인).
// 업무를 시작한 지 한참 뒤에야 "로그인이 필요합니다"로 멈추지 않게, AI를 부르기 전에 몇 초 안에 알린다.
// 실행할 수 있는 것은 작업 공간 보관함 아래 도구 폴더의 .cjs 파일뿐이고 인자는 --check로 고정한다. 환경 변수는 실행에 필요한 것만 넘긴다.
const PREFLIGHT_TOOL = /^보관함\/(?:[^/.][^/]*\/)*도구\/[^/.][^/]*\.cjs$/;
const PREFLIGHT_ENV = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'TEMP', 'TMP', 'LANG'];
const preflightChecks = (recipe) => (Array.isArray(recipe?.preflight) ? recipe.preflight.filter((c) => typeof c?.tool === 'string') : []);
// 고정 절차들이 쓰는 시작 전 점검 도구 목록(같은 도구는 한 번만): [{ tool, recipes: [절차 id], uses: [업무 이름] }]. 계정 점검 화면이 쓴다
export function preflightTools(root) {
  const found = new Map();
  for (const recipe of loadRecipes(root)) {
    for (const check of preflightChecks(recipe)) {
      const tool = check.tool.split('\\').join('/');
      if (!found.has(tool)) found.set(tool, { tool, recipes: [], uses: [] });
      const item = found.get(tool), use = String(recipe.plan?.goal || recipe.id).replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' ').trim() || recipe.id;
      if (!item.recipes.includes(recipe.id)) { item.recipes.push(recipe.id); item.uses.push(use); }
    }
  }
  return [...found.values()];
}
export async function recipePreflight(root, id, { env = process.env, timeoutMs = 60000, spawnImpl = null } = {}) {
  const checks = preflightChecks(loadRecipes(root).find((r) => r.id === id));
  for (const check of checks) {
    const result = await preflightToolCheck(root, check.tool, { env, timeoutMs, spawnImpl });
    if (!result.ok) return result;
  }
  return { ok: true, checked: checks.length };
}
// 실행할 수 있는 점검 도구인가(보관함 아래 도구 폴더의 .cjs이고 파일이 있다)
export function preflightToolUsable(root, tool) {
  const rel = String(tool).split('\\').join('/');
  return PREFLIGHT_TOOL.test(rel) && !rel.split('/').includes('..') && existsSync(join(root, ...rel.split('/')));
}
// 점검 도구 하나를 `--check`로 실행한다: { ok: true } 또는 { ok: false, message }. signal이 꺼지면 도구를 끝낸다(서버 종료)
export async function preflightToolCheck(root, tool, { env = process.env, timeoutMs = 60000, spawnImpl = null, signal = null } = {}) {
  const { spawn } = spawnImpl ? { spawn: spawnImpl } : await import('node:child_process');
  {
    const rel = String(tool).split('\\').join('/');
    if (!preflightToolUsable(root, rel)) return { ok: false, message: `시작 전 점검 도구를 실행할 수 없습니다(${rel}).` };
    if (signal?.aborted) return { ok: false, message: '시작 전 점검을 중단했습니다.' };
    const result = await new Promise((resolve) => {
      let out = '', done = false, timer = null;
      let child;
      // 도구가 띄운 Aside CLI까지 함께 끝낸다(Windows는 프로세스 묶음 단위로). 가짜 실행기를 넣은 테스트에서는 그 자식만 끝낸다
      const kill = () => { try { if (spawnImpl) child.kill(); else killTree(child); } catch { /* 이미 끝남 */ } };
      const onAbort = () => { kill(); finish({ code: 1, out: '시작 전 점검을 중단했습니다.' }); };
      const finish = (value) => { if (!done) { done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(value); } };
      try { child = spawn(process.execPath, [join(root, ...rel.split('/')), '--check'], { cwd: root, env: Object.fromEntries(PREFLIGHT_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), windowsHide: true }); }
      catch (error) { finish({ code: 1, out: String(error.message || error) }); return; }
      timer = setTimeout(() => { kill(); finish({ code: 1, out: '시작 전 점검이 제한 시간 안에 끝나지 않았습니다.' }); }, timeoutMs);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      // 사유는 마지막 줄만 쓴다. 출력이 많은 도구가 메모리를 채우지 않게 끝부분만 둔다
      const keep = (d) => { out = (out + d).slice(-8000); };
      child.stdout?.on('data', keep); child.stderr?.on('data', keep);
      child.on('error', (error) => finish({ code: 1, out: String(error.message || error) }));
      child.on('close', (code) => finish({ code, out }));
    });
    if (result.code !== 0) return { ok: false, message: String(result.out).trim().split('\n').filter(Boolean).at(-1)?.slice(0, 300) || '시작 전 점검에 실패했습니다.' };
  }
  return { ok: true };
}

// 앞 단계 결과에서 받는 이름: 절차의 goal과 단계 title에 {{from:<단계 id>:<키>}}를 쓰면, 그 단계의 JSON 산출물이 나온 뒤 그 값으로 채운다
// (예: 프로필 내용 JSON의 예명·분야로 전달 파일 이름을 짓는다). 아직 값이 없으면 …로 보인다. 파일 이름이 되므로 경로 글자는 지운다.
const FROM = /\{\{from:([a-z][a-z0-9_-]{0,40}):([^}:]{1,40})\}\}/g;
export function fillFrom(template, read) {
  return String(template).replace(FROM, (_, stage, key) => {
    const value = read(stage)?.[key.trim()];
    const text = typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 40) : '';
    return text || '…';
  });
}
// 절차에서 {{from:…}}이 든 goal·title의 원래 글(없으면 null)
export function recipeTemplates(root, id, { task = '', request = '' } = {}) {
  const recipe = loadRecipes(root).find((r) => r.id === id);
  if (!recipe) return null;
  const basic = (text) => String(text).replace(/\{\{task\}\}/g, task).replace(/\{\{date\}\}/g, today()).replace(/\{\{request\}\}/g, String(request).replace(/\[저장 위치\][^\n]*/g, '').trim());
  const has = (text) => typeof text === 'string' && /\{\{from:/.test(text);
  const titles = Object.fromEntries(recipe.plan.stages.filter((s) => has(s.title)).map((s) => [s.id, basic(s.title)]));
  const goal = has(recipe.plan.goal) ? basic(recipe.plan.goal) : null;
  return goal || Object.keys(titles).length ? { goal, titles } : null;
}

// 도구 단계: 절차의 단계에 tool: { script: '보관함/<폴더>/도구/<이름>.cjs', args: [...], timeoutSeconds }가 있으면 AI를 부르지 않고 그 도구만 실행한다.
// 정해진 명령 하나만 돌리는 단계(문서 만들기 등)에 직원을 부르면 그때마다 수십 초가 든다. 실행 내용은 계획이 아니라 절차 파일에서 읽으므로
// 비서실장이 고친 계획으로는 도구 단계를 만들거나 바꿀 수 없다. args에는 {{task}}만 쓸 수 있다.
export function recipeToolStage(root, id, stage, task) {
  const source = loadRecipes(root).find((r) => r.id === id)?.plan.stages.find((s) => s?.id === stage?.id);
  const tool = source?.tool;
  if (!tool || typeof tool !== 'object' || typeof tool.script !== 'string') return null;
  const fill = (text) => String(text).replace(/\{\{task\}\}/g, task);
  // 계획의 단계가 절차의 그 단계 그대로일 때만(산출물 경로·담당이 같아야 한다)
  if (fill(source.output) !== String(stage.output).split('\\').join('/') || source.agent !== stage.agent) return null;
  const script = tool.script.split('\\').join('/');
  const args = Array.isArray(tool.args) ? tool.args.map(fill) : [];
  if (!PREFLIGHT_TOOL.test(script) || script.split('/').includes('..') || !existsSync(join(root, ...script.split('/')))) return { error: `도구를 실행할 수 없습니다(${script}).` };
  if (args.length > 12 || args.some((a) => typeof a !== 'string' || a.length > 400 || a.includes('{{') || a.split(/[\\/]/).includes('..'))) return { error: '도구 단계의 인자가 올바르지 않습니다.' };
  return { script, args, timeoutMs: Math.min(900, Math.max(10, Number(tool.timeoutSeconds) || 300)) * 1000 };
}
export async function runRecipeTool(root, spec, { env = process.env, signal = null, spawnImpl = null } = {}) {
  const { spawn } = spawnImpl ? { spawn: spawnImpl } : await import('node:child_process');
  return new Promise((resolve) => {
    let out = '', done = false, timer = null, child;
    const stop = () => { try { child?.kill(); } catch { /* 이미 끝남 */ } };
    const finish = (value) => { if (!done) { done = true; clearTimeout(timer); signal?.removeEventListener?.('abort', stop); resolve(value); } };
    try { child = spawn(process.execPath, [join(root, ...spec.script.split('/')), ...spec.args], { cwd: root, env: Object.fromEntries(PREFLIGHT_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), windowsHide: true }); }
    catch (error) { finish({ code: 1, out: String(error.message || error) }); return; }
    timer = setTimeout(() => { stop(); finish({ code: 1, out: `${out}\n도구가 제한 시간 안에 끝나지 않았습니다.` }); }, spec.timeoutMs);
    timer.unref?.();
    signal?.addEventListener?.('abort', stop, { once: true });
    child.stdout?.on('data', (d) => { out = (out + d).slice(-8000); }); child.stderr?.on('data', (d) => { out = (out + d).slice(-8000); });
    child.on('error', (error) => finish({ code: 1, out: String(error.message || error) }));
    child.on('close', (code) => finish({ code, out }));
  });
}
