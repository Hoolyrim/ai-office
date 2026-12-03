// 계정 점검: 업무가 로그인·설정 때문에 중간에 멈추지 않게, 업무에 필요한 계정 상태를 한곳에 모은다(메인 화면의 "계정 연결").
// 항목: AI 도구 로그인(Claude·Codex) / Aside / 사이트 로그인(고정 절차의 시작 전 점검 도구를 `--check`로 실행) / 연결 계정(계정 연결 창의 목록).
// 비밀번호·쿠키·주소는 다루지 않는다. 결과는 상태와 한 줄 사유뿐이고, 사이트 점검만 Aside 숨은 탭을 연다(AI 호출 0회).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from './events.mjs';
import { RECIPE_FILES, preflightToolCheck, preflightToolUsable, preflightTools } from './recipes.mjs';

export const AUTO_CHECK_MS = 60 * 60 * 1000;
const CONNECTION_DETAIL = { disconnected: '아직 로그인하지 않았습니다. 계정 연결에서 로그인 창을 열어 주세요.', connecting: '로그인 창이 열려 있습니다. 로그인을 마쳐 주세요.',
  needs_login: '로그인이 풀렸습니다. 계정 연결에서 재연결해 주세요.', protected: '계정 보호 조치가 걸렸습니다. 해당 서비스에서 직접 해제한 뒤 재연결해 주세요.' };

// 도구 파일 머리말의 "--check   ERP 로그인만 확인(…)" 줄에서 점검 이름을 읽는다. 없으면 폴더 이름으로 부른다
const fallbackName = (tool) => { const parts = tool.split('/'); return `${parts.at(-3) || '도구'} 점검(${parts.at(-1)})`; };
export function toolCheckName(root, tool) {
  let head = '';
  try { head = readFileSync(join(root, ...tool.split('/')), 'utf8').slice(0, 4000); } catch { /* 이름만 못 읽는다 */ }
  const found = head.split('\n').map((line) => line.match(/--check\s+(.+?)만?\s*확인/)).find(Boolean);
  return found ? found[1].trim().slice(0, 60) : fallbackName(tool);
}

const toolItem = (engine, name, tools, needed) => {
  const t = tools?.[engine];
  if (!t || t.installed === null || t.installed === undefined) return { id: `ai-${engine}`, group: 'ai', name, status: 'unknown', detail: '확인하는 중입니다.' };
  if (t.loggedIn === true) return { id: `ai-${engine}`, group: 'ai', name, status: 'ok', detail: '로그인됨' };
  const detail = t.installed === false ? `설치돼 있지 않습니다. 설치하고 터미널에서 ${engine} 로그인을 한 뒤 서버를 다시 켜 주세요.` : `로그인이 필요합니다. 터미널에서 ${engine}에 로그인한 뒤 서버를 다시 켜 주세요.`;
  return { id: `ai-${engine}`, group: 'ai', name, status: needed ? 'problem' : 'info', detail: needed ? detail : `쓰지 않는 도구입니다(${t.installed === false ? '미설치' : '미로그인'}).` };
};

// tools(): { claude, codex } 로그인 상태 / engines(): 지금 조직과 비서실장 설정이 쓰는 엔진 이름들 / connections(): 공개용 연결 목록 /
// aside: lib/aside.mjs의 createAside 결과(없으면 Aside 항목 없음) / busy(): 진행 중인 업무가 있는가(자동 점검을 미룬다)
export function createAccountCheck({ root, tools = () => ({}), engines = () => [], connections = () => [], aside = null, busy = () => false,
  runTool = (tool, options) => preflightToolCheck(root, tool, options), onChange = () => {}, now = () => Date.now() } = {}) {
  let asideItem = null, siteItems = new Map(), checkedAt = null, fullAt = 0, running = null, stopped = false, lastSummary = null;
  const abort = new AbortController();
  const changed = () => { if (!stopped) onChange(); };
  const names = new Map(); // 점검 이름은 도구 파일에서 한 번만 읽는다
  const nameOf = (tool) => { if (!names.has(tool)) names.set(tool, toolCheckName(root, tool)); return names.get(tool); };
  // 점검 도구 목록은 고정 절차 파일이 바뀔 때만 다시 읽는다(화면 상태를 만들 때마다 파일을 읽지 않게)
  let sitesCache = { key: null, list: [] };
  const sites = () => {
    const key = RECIPE_FILES.map((name) => { try { const s = statSync(join(root, 'org', name)); return `${s.mtimeMs}:${s.size}`; } catch { return 'none'; /* 그 절차 파일이 없다 */ } }).join('|');
    if (key !== sitesCache.key) sitesCache = { key, list: preflightTools(root) };
    return sitesCache.list;
  };

  function items() {
    const list = [];
    const t = tools(), used = new Set(engines());
    const logged = (e) => t?.[e]?.loggedIn === true;
    list.push(toolItem('claude', 'Claude', t, used.has('claude') || !logged('codex')));
    list.push(toolItem('codex', 'Codex', t, used.has('codex') || !logged('claude')));
    const wanted = sites();
    if (aside && (wanted.length || used.has('aside'))) list.push(asideItem || { id: 'aside', group: 'aside', name: 'Aside 브라우저', status: 'unknown', detail: '아직 확인하지 않았습니다.' });
    for (const site of wanted) {
      // 점검 도구가 이 PC에 없으면 그 절차는 시작하자마자 멈춘다. 목록에서 빼지 않고 바로 알린다
      if (!preflightToolUsable(root, site.tool)) { list.push({ id: `site-${site.tool}`, group: 'site', name: fallbackName(site.tool), uses: site.uses, status: 'problem', detail: '점검 도구 파일이 없거나 실행할 수 없는 경로입니다. 보관함의 도구 폴더와 고정 절차를 확인해 주세요.' }); continue; }
      const last = siteItems.get(site.tool);
      list.push({ id: `site-${site.tool}`, group: 'site', name: nameOf(site.tool), uses: site.uses, ...(last || { status: 'unknown', detail: '아직 확인하지 않았습니다. "다시 확인"을 눌러 주세요.' }) });
    }
    for (const c of connections()) {
      const api = c.naverApi?.configured ? (c.naverApi.connected ? ' · 카페 공식 API 연결됨' : ' · 카페 공식 API는 아직 연결 전') : '';
      list.push({ id: `conn-${c.id}`, group: 'connection', name: c.label, action: 'connections',
        ...(c.status === 'connected' ? { status: 'ok', detail: `연결됨${api}` } : { status: 'problem', detail: `${CONNECTION_DETAIL[c.status] || '연결 상태를 확인해 주세요.'}${api}` }) });
    }
    return list;
  }
  function report() {
    const list = items();
    return { checkedAt, checking: Boolean(running), items: list,
      problems: list.filter((i) => i.status === 'problem').length, unknown: list.filter((i) => i.status === 'unknown' || i.status === 'checking').length, ok: list.filter((i) => i.status === 'ok').length };
  }
  // 화면 상태(토큰 없이 읽힘)에 싣는 요약: 숫자·시각과, 항목 내용이 바뀌었는지만 알리는 지문(rev)뿐이다.
  // 화면 상태를 만드는 길에서 불리므로 읽기에 실패해도 던지지 않고 마지막 값을 준다
  function summary() {
    try {
      const r = report();
      const rev = createHash('sha256').update(JSON.stringify(r.items.map((i) => [i.id, i.status, i.detail]))).digest('hex').slice(0, 10);
      lastSummary = { problems: r.problems, unknown: r.unknown, ok: r.ok, checking: r.checking, checkedAt: r.checkedAt, rev };
    } catch { /* 마지막 값을 그대로 쓴다 */ }
    return lastSummary || { problems: 0, unknown: 0, ok: 0, checking: Boolean(running), checkedAt, rev: '' };
  }

  async function checkAside() {
    const s = await aside.status().catch(() => null);
    if (!s) return { status: 'unknown', detail: 'Aside 상태를 확인하지 못했습니다.' };
    if (!s.installed) return { status: 'problem', detail: 'Aside가 설치돼 있지 않습니다. 가이드의 "Aside 설치·세팅"을 따라 설치해 주세요.', installed: false };
    if (!s.running) return { status: 'problem', detail: 'Aside 앱이 꺼져 있습니다. Aside를 켠 뒤 "다시 확인"을 눌러 주세요.', running: false };
    if (s.signedIn === false) return { status: 'problem', detail: 'Aside 계정 로그인이 필요합니다. Aside 앱에서 로그인해 주세요.', running: true };
    return { status: s.signedIn === true ? 'ok' : 'unknown', detail: s.signedIn === true ? '실행 중 · 로그인됨' : '실행 중입니다. 계정 로그인 여부는 확인하지 못했습니다.', running: true };
  }
  async function run() {
    const wanted = sites().filter((site) => preflightToolUsable(root, site.tool));
    for (const tool of [...siteItems.keys()]) if (!wanted.some((s) => s.tool === tool)) siteItems.delete(tool);
    if (aside) {
      const a = await checkAside();
      asideItem = { id: 'aside', group: 'aside', name: 'Aside 브라우저', status: a.status, detail: a.detail };
      // Aside가 없거나 꺼져 있으면 사이트 점검 도구가 뜻 모를 오류로 끝난다. 돌리지 않고 Aside부터 켜 달라고 알린다.
      // 사이트를 실제로 확인하지 못했으므로 "최근에 확인함"으로 치지 않는다(Aside를 켜고 화면을 다시 열면 자동 점검이 돈다)
      if (!a.running) {
        for (const site of wanted) siteItems.set(site.tool, { status: 'unknown', detail: 'Aside가 켜져 있어야 확인할 수 있습니다.' });
        checkedAt = new Date(now()).toISOString(); return;
      }
      changed();
    }
    for (const site of wanted) siteItems.set(site.tool, { status: 'checking', detail: '확인하는 중입니다.' });
    changed();
    // 한 번에 하나씩 확인한다(같은 사이트에 숨은 탭을 여러 개 한꺼번에 열지 않는다)
    for (const site of wanted) {
      if (stopped) break;
      let result;
      try { result = await runTool(site.tool, { signal: abort.signal }); } catch (error) { result = { ok: false, message: String(error?.message || error) }; }
      if (stopped) break;
      siteItems.set(site.tool, result.ok ? { status: 'ok', detail: '확인됨' } : { status: 'problem', detail: redact(result.message || '확인에 실패했습니다.', 300) });
      changed();
    }
    // 중단된 점검이 "확인 중"으로 남지 않게 한다
    for (const [tool, item] of siteItems) if (item.status === 'checking') siteItems.set(tool, { status: 'unknown', detail: '확인을 마치지 못했습니다. "다시 확인"을 눌러 주세요.' });
    checkedAt = new Date(now()).toISOString();
    if (!stopped) fullAt = now();
  }
  // auto: 화면을 열 때의 자동 점검. 최근(1시간 안)에 사이트까지 확인했거나 업무가 진행 중이면 건너뛴다. 이미 점검 중이면 그 점검을 함께 기다린다
  function check({ auto = false } = {}) {
    if (running) return running;
    if (stopped || (auto && ((fullAt && now() - fullAt < AUTO_CHECK_MS) || busy()))) return Promise.resolve(report());
    running = run().catch(() => {}).then(() => { running = null; changed(); return report(); });
    changed();
    return running;
  }
  // 서버를 끌 때: 돌고 있는 점검 도구를 끝내고 더는 알리지 않는다
  function stop() { stopped = true; abort.abort(); }
  return { report, summary, check, stop };
}
