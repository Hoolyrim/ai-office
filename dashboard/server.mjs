// AI Office 대시보드 HTTP + SSE 서버. 기본 127.0.0.1:4777
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ID_PATTERN, MAX_COMPANY_RULES, exportOrg, importOrg, loadCompanyRules, loadOrg, loadPresets, mutateOrg, saveCompanyRules, slugifyId, validateOrg } from '../lib/org.mjs';
import { quickToolCheck, checkToolLogins, detectedMode } from '../lib/doctor.mjs';
import { loadSettings, saveSettings, validateSettings } from '../lib/settings.mjs';
import { BUDGET_WARN_RATIO, TASK_BUDGET_RANGE, validatePostGap, validateTaskBudget } from '../lib/guardrails.mjs';
import { createLedger } from '../lib/ledger.mjs';
import { createReconcile, scopeKey } from '../lib/reconcile.mjs';
import { batchReport, createReportCards, historyCsv, waitAlerts } from '../lib/batch-report.mjs';
import { modelCatalog } from '../lib/models.mjs';
import { createConnectionStore, CONNECTION_PROVIDERS, CUSTOM_PROVIDER, CUSTOM_PROVIDER_INFO, validateLoginValues } from '../lib/connections.mjs';
import { createBrowserSessions } from '../lib/browser-session.mjs';
import { createBrowserWork } from '../lib/browser-work.mjs';
import { asideAdvice, createAside } from '../lib/aside.mjs';
import { createNaverCafeApi, naverApiApp } from '../lib/naver-cafe-api.mjs';
import { createKeepAwake } from '../lib/keep-awake.mjs';
import { createSchedules, scheduleRequest } from '../lib/schedules.mjs';
import { collectFinalOutputs, customOutputDirectory, finalOutputs, finalOutputSettings, resolveFinalOutput, saveFinalOutputSettings } from '../lib/final-outputs.mjs';
import { WORKSPACE_SOURCE_LABEL, WorkspaceError, kstDate, legacyItems, programRoot, resolveWorkspace, saveLocalWorkspace } from '../lib/paths.mjs';
import { ensureWorkspace, isCompatRoot } from '../lib/workspace.mjs';
import { refreshSharedOrg } from '../lib/shared-org.mjs';
import { acquireServerLock } from '../lib/server-lock.mjs';
import { writeDashboardAccess } from '../lib/dashboard-access.mjs';
import { appendEvent, readEvents, redact } from '../lib/events.mjs';
import { previewAgentFile } from '../lib/sync.mjs';
import { isOffplanCall } from '../lib/flow.mjs';
import { buildOrgMap } from '../lib/orgmap.mjs';
import { compactPlan, isTaskId } from '../lib/plan.mjs';
import { MAX_OUTPUT_FILES, insideRel, planOutputStatus, walkOutputFiles } from '../lib/outputs.mjs';
import { loadTasks as loadTaskList, updateTask, saveTasks } from '../lib/tasks.mjs';
import { readPrivate, writePrivate } from '../lib/private-state.mjs';
import { createRunner } from './runner.mjs';
import { judgeCommand } from '../lib/intent.mjs';
import { historyClearIntent, taskCloseIntent } from '../lib/pause.mjs';
import { quickCandidates } from '../lib/quick.mjs';
import { createJudge } from '../lib/ai-judge.mjs';
import { recipeChoices, recipeKinds } from '../lib/recipes.mjs';
import { createAccountCheck } from '../lib/account-check.mjs';
import { loadBoard, loadCounselors, loadSales, setBoardAck, setBoardManager } from '../lib/board.mjs';
import { isFinishedWork, addLog, loadProjects, removeLog, setBaseline, setCafeNick, setPostTag } from '../lib/projects.mjs';
import { guideCoverage, loadGuides, publicGuides, publicTeams, teamCoverage } from '../lib/guides.mjs';
import { ensureVault } from '../lib/vault.mjs';
import { UPLOAD_MAX_BYTES, saveUpload } from '../lib/uploads.mjs';
import { BATCH_ID, SUBMIT_KEY, batchSummary, createBatches, itemPrompt } from '../lib/batches.mjs';
import { createSequencer } from './sequencer.mjs';
import { continuousRequest } from '../lib/continuous.mjs';
import { buildState } from './state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BODY_LIMIT = 1024 * 1024;
// 회사 구성 가져오기는 내보낸 파일 전체(지침 포함)를 받으므로 한도를 따로 둔다. 내보내기에는 크기 제한이 없어 1MB로는 큰 회사가 왕복되지 않는다
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;
// 지시창 파일 올리기는 base64(4/3배)로 받는다
const UPLOAD_BODY_LIMIT = Math.ceil(UPLOAD_MAX_BYTES * 4 / 3) + 64 * 1024;
const LOG_TAIL_BYTES = 64 * 1024;
const BROADCAST_DEBOUNCE_MS = 300;
const PING_MS = 15_000;
const POLL_MS = 1000;
const RECOMPUTE_MS = 5000; // 시간 경과(90초 경계 등)로 바뀌는 상태를 반영하기 위한 주기
const KEEP_EVENTS_MS = 36 * 60 * 60 * 1000; // 오늘(KST) 집계와 미종료 시작 추적에 충분한 보관 기간
const MAX_PROMPT = 20_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const DEPT_FIELDS = ['id', 'name', 'en', 'color', 'engine', 'tools', 'model', 'summary', 'active', 'permission', 'order', 'instructions', 'codexModel', 'codexEffort', 'codexRole', 'capabilities', 'handoffs', 'handoffPolicy'];
// 산출물 미리보기·목록 제한
const PREVIEW_LIMIT = 5 * 1024 * 1024;
const TEXT_EXTS = new Set(['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.jsonl', '.log', '.yaml', '.yml', '.xml', '.js', '.mjs', '.cjs', '.ts', '.py', '.sql', '.sh', '.css', '.toml', '.ini']);
const HTML_EXTS = new Set(['.html', '.htm']);
// html 미리보기 응답: 스크립트·외부 요청을 막는다(sandbox = 고유 출처·스크립트 비허용)
export const HTML_PREVIEW_CSP = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'";
// 대시보드 화면 자체의 CSP. 스크립트는 같은 출처 파일만(인라인·eval 금지), 산출물 html 미리보기는 blob: iframe만 허용한다.
// 생성 HTML의 style 속성(부서색 변수) 때문에 style-src에 'unsafe-inline'을 둔다
export const DASHBOARD_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src blob:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const NO_DESCRIPTION_WARNING = '비서실장이 배정 기준으로 쓸 설명이 없습니다. 담당 업무나 호출 설명을 채워 주세요.';
const AGENT_FIELDS = ['id', 'name', 'department', 'title', 'lead', 'specialty', 'description', 'instructions', 'active', 'model', 'rank', 'thoughts', 'role', 'codexModel', 'codexEffort', 'engine'];
const AUTH_COOKIE = 'office_auth';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function pick(obj, fields) {
  const out = {};
  for (const f of fields) if (obj[f] !== undefined) out[f] = obj[f];
  return out;
}

// 부분 수정: null이나 빈 문자열은 그 필드를 지운다(기본값으로 되돌림)
function applyPatch(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === '') delete target[k];
    else target[k] = v;
  }
  return target;
}

// 직원 응답에 붙이는 경고(저장은 허용). changeOrg가 붙인 sync 경고와 합친다
function withWarnings(agent) {
  const warnings = [...(agent.warnings ?? [])];
  if (!String(agent.description ?? '').trim() && !String(agent.specialty ?? '').trim()) warnings.push(NO_DESCRIPTION_WARNING);
  return warnings.length ? { ...agent, warnings } : agent;
}

// sync가 덮어쓰지 못한 파일(생성 표식 없는 사용자 파일과 이름이 겹침) → 화면에 보여줄 경고
function syncWarnings(sync) {
  const warnings = (sync?.conflicts ?? []).map((rel) =>
    `${rel} 파일은 직접 만든 파일(생성 표식 없음)이라 덮어쓰지 않았습니다. 이 직원의 지침이 반영되지 않으니 파일을 옮기거나 지운 뒤 다시 저장해 주세요.`);
  for (const e of sync?.errors ?? []) warnings.push(`에이전트 파일 생성 오류: ${e}`);
  return warnings;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// 큰 응답은 브라우저가 받을 수 있으면 압축해 보낸다(내용은 같다). 실시간 연결(SSE)은 압축하지 않는다
const GZIP_MIN = 2048;
function packed(res, body) {
  if (!res.acceptsGzip || Buffer.byteLength(body) < GZIP_MIN) return null;
  try { return gzipSync(body, { level: 4 }); } catch { return null; }
}
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  const zipped = packed(res, body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(zipped ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}) });
  res.end(zipped || body);
}

function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, `요청 본문은 ${limit / (1024 * 1024)}MB 이하여야 합니다.`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolveBody({});
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return reject(new HttpError(400, '요청 본문이 올바른 JSON이 아닙니다.'));
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return reject(new HttpError(400, '요청 본문은 JSON 객체여야 합니다.'));
      }
      resolveBody(data);
    });
    req.on('error', reject);
  });
}

function readTail(file, maxBytes) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    const n = readSync(fd, buf, 0, buf.length, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function mtimeOf(file) {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function isLoopback(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function hostWithPort(host, port) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]:${port}` : `${host}:${port}`;
}

// 이 서버로 인정할 Host 값 목록. DNS 리바인딩으로 토큰이 담긴 index.html을 빼가지 못하게 한다.
function allowedHosts(host, port) {
  const names = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!isLoopback(host)) names.add(host);
  if (host === '0.0.0.0' || host === '::') {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const addr of list ?? []) names.add(addr.address);
    }
    names.add(os.hostname());
  }
  return new Set([...names].map((h) => hostWithPort(h, port).toLowerCase()));
}

function tokenMatches(given, token) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function kebab(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// 산출물 파일 종류: text(미리보기) / html(sandbox 미리보기) / binary(다운로드)
function outputKind(name) {
  const ext = extname(name).toLowerCase();
  if (HTML_EXTS.has(ext)) return 'html';
  return TEXT_EXTS.has(ext) ? 'text' : 'binary';
}

// Content-Disposition 파일 이름: ASCII 대체 이름 + RFC 5987 UTF-8 이름(한글 파일명)
function attachmentHeader(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// "폴더 열기" 명령(인자 배열, 셸 없음): macOS open, Windows explorer, 그 밖은 xdg-open
export function openFolderCommand(dir, platform = process.platform) {
  if (platform === 'darwin') return { command: 'open', args: [dir] };
  if (platform === 'win32') return { command: 'explorer', args: [dir] };
  return { command: 'xdg-open', args: [dir] };
}

function defaultOpenFolder(dir) {
  const { command, args } = openFolderCommand(dir);
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

// /api/tasks/<날짜>/<slug>/<동작> 또는 /api/tasks/<날짜%2Fslug>/<동작> → 업무 id. 형식이 틀리면 null
function taskIdFromParts(parts, start, tail) {
  const n = parts.length - start - tail;
  const id = n === 1 ? parts[start] : n === 2 ? `${parts[start]}/${parts[start + 1]}` : null;
  return isTaskId(id) ? id : null;
}

function findRolePreset(presets, deptId, key) {
  const depts = presets.departments ?? [];
  const own = depts.find((d) => d.id === deptId)?.roles?.find((r) => r.key === key);
  if (own) return own;
  for (const d of depts) {
    const role = d.roles?.find((r) => r.key === key);
    if (role) return role;
  }
  return null;
}

// outputs/<날짜>/<slug> 대상 경로 검증. 레포 밖이나 outputs 밖은 거부한다.
// 심볼릭 링크가 outputs 밖을 가리키는 경우도 막기 위해 실제 경로(realpath)로 판정한다.
function resolveReviewTarget(root, target) {
  if (typeof target !== 'string' || !target.trim()) throw new HttpError(400, 'target(검토 대상 경로)이 필요합니다.');
  const outside = new HttpError(400, '검토 대상은 outputs/ 아래 폴더여야 합니다.');
  const outputs = resolve(root, 'outputs');
  const abs = resolve(root, target);
  const lexical = relative(outputs, abs);
  if (!lexical || lexical.startsWith('..') || isAbsolute(lexical)) throw outside;
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new HttpError(404, `검토 대상 폴더가 없습니다: ${target}`);
  const real = relative(realpathSync(outputs), realpathSync(abs));
  if (!real || real.startsWith('..') || isAbsolute(real)) throw outside;
  return abs;
}

/**
 * 서버를 띄운다. 테스트에서는 port 0과 임시 root(작업 공간)·publicDir를 쓴다.
 * root를 주지 않으면 작업 공간을 결정한다(AI_OFFICE_WORKSPACE > .office-local.json > 호환 모드 > ~/AIOffice).
 * @returns {Promise<{server, url, token, port, close: () => Promise<void>}>}
 */
export async function startServer({
  root = null,
  workspaceSource = null, // 작업 공간을 정한 근거(회사 설정 표시용). root를 주지 않으면 resolveWorkspace가 정한다
  program = programRoot(), // 프로그램 레포(테스트에서 바꿔 넣는다). 예전 데이터 확인·호환 모드 판정에 쓴다
  port = 4777,
  host = '127.0.0.1',
  demo = false,
  publicDir = join(HERE, 'public'),
  quiet = false,
  env = process.env, // 상태 점검과 실제 실행기가 같은 CLI·환경을 사용한다.
  connectionBase = undefined, browserOptions = {},
  scheduleNow = Date.now,
  batchWrite = undefined, // 묶음 접수 저장 함수(테스트에서 저장 실패를 재현하려고 바꿔 넣는다)
  waitAlertMinutes = null, // 대기시간 누적 알림 기준(분). null이면 시간만 기록하고 알리지 않는다(운영 표본으로 값을 승인한 뒤 켠다)
  openFolder = defaultOpenFolder, // "폴더 열기" 실행 함수(테스트에서 실제 탐색기를 띄우지 않도록 바꿔 넣는다)
} = {}) {
  if (!root) ({ path: root, source: workspaceSource } = resolveWorkspace({ env, program }));
  root = resolve(root);
  publicDir = resolve(publicDir);
  // 호환 모드: 예전 데이터가 프로그램 레포 안에 있어 레포를 그대로 데이터 위치로 쓴다(배너로 이전을 권한다)
  const compat = isCompatRoot(root, program);
  const legacyPending = legacyItems(program).length > 0;
  if (!workspaceSource) workspaceSource = compat ? 'compat' : 'arg';
  // 작업 공간이 없으면 만들고 생성물(수칙·설정·훅·스킬·스크립트 연결)과 에이전트 파일을 맞춘다(빈 회사로 시작)
  if (!demo && !compat) {
    try {
      const init = ensureWorkspace(root, { program });
      for (const rel of init.workspace.conflicts) {
        if (!quiet) console.error(`[ai-office] ${rel}: 직접 만들거나 고친 파일이라 덮어쓰지 않았습니다(작업 공간 생성물).`);
      }
      if (init.error && !quiet) console.error(`[ai-office] 에이전트 파일을 맞추지 못했습니다: ${init.error.message}`);
    } catch (err) {
      throw new Error(`작업 공간(${root})을 준비하지 못했습니다: ${err.message}`);
    }
    // 공유 회사 구성을 받아 쓰는 PC(표식 있음)는 레포의 새 공유 구성으로 맞춘다. 실패해도 서버는 지금 구성으로 켠다
    try {
      const shared = await refreshSharedOrg({ root, program });
      if (shared.applied && !quiet) {
        console.log(shared.filesOnly
          ? `[ai-office] 공유 보관함 자료(양식 등)를 새 버전으로 맞췄습니다: 파일 ${shared.files.copied.length}개`
          : `[ai-office] 공유 회사 구성을 새 버전으로 맞췄습니다: 부서 ${shared.summary.departments}개 · 직원 ${shared.summary.roster}명${shared.files?.copied.length ? ` · 보관함 자료 ${shared.files.copied.length}개` : ''}`);
      }
    } catch (err) {
      if (!quiet) console.error(`[ai-office] 공유 회사 구성을 맞추지 못했습니다(지금 구성으로 켭니다): ${err.message}`);
    }
  }
  // 루프백이 아닌 주소에 바인딩하면 index.html을 받을 수 있는 기기 누구나 토큰을 얻게 된다.
  // 그래서 원격 바인딩에서는 시작 때 출력하는 접속 주소(?key=)로 들어온 브라우저에만 HttpOnly 쿠키를 주고, 쿠키가 없으면 모든 요청을 거부한다.
  const remote = !isLoopback(host);
  const officePath = join(root, '.office');
  mkdirSync(officePath, { recursive: true });
  const token = randomBytes(32).toString('hex');
  const eventsFile = join(officePath, demo ? 'demo-events.jsonl' : 'events.jsonl');
  const demoOrgFile = join(officePath, 'demo-org.json');
  const tasksFile = join(officePath, 'tasks.json');
  const orgFiles = [join(root, 'org', 'departments.json'), join(root, 'org', 'roster.json'), join(root, 'org', 'presets.json'), join(root, 'org', 'company.md'), demoOrgFile];

  // ---- 메모리 상태 ----
  let events = [];
  let eventsOffset = 0;
  let org = { departments: [], roster: [] };
  let presets = { departments: [] };
  let tasks = [];
  // 업무 id → 계획표 요약. planFiles: outputs/<업무>/plan.json(표시용), planEvents: 최신 plan.set 이벤트(검사 통과본)
  let planFiles = new Map();
  // 업무 id → plan.json 원본(산출물 존재 확인용. 요약은 경로를 가리거나 잘라 실제 파일과 다를 수 있다). 화면·이벤트에는 쓰지 않는다
  let planRaws = new Map();
  const planEvents = new Map();
  const offplanSeen = new Set(); // 이미 남긴 flow.offplan 경고(원 이벤트 기준, 중복 방지)
  let orgMtimes = '';
  let tasksMtime = -1;
  // 시작 때 빠른 점검 결과. 점검이 끝나기 전에는 installed: null(모름)
  let tools = { claude: { installed: null }, codex: { installed: null } };
  const sseClients = new Set();
  let lastSent = '';
  let broadcastTimer = null;
  let simulation = null;

  function warn(message, err) {
    if (!quiet) console.error(`[ai-office] ${message}${err ? `: ${err.message}` : ''}`);
  }

  function loadOrgState() {
    try {
      if (demo) {
        // 시뮬레이터가 실제로 쓰는 조직(정본이 비어 있으면 demo-org.json의 가상 조직)을 그대로 보여준다.
        const data = simulation?.org ?? readJsonSafe(demoOrgFile, null);
        org = data && Array.isArray(data.departments) && Array.isArray(data.roster) ? data : loadOrg(root);
      } else {
        org = loadOrg(root);
      }
    } catch (err) {
      warn('조직 정본을 읽지 못했습니다', err);
    }
    try {
      presets = loadPresets(root);
    } catch (err) {
      warn('프리셋을 읽지 못했습니다', err);
    }
  }

  // tasks.json + 산출물 폴더의 report.md / reviews/*.md 존재 여부
  // 데모 모드에서는 실제 업무를 섞지 않고 데모 이벤트의 task.start만 쓴다.
  function loadTasks() {
    if (demo) return;
    const raw = readJsonSafe(tasksFile, []);
    const list = Array.isArray(raw) ? raw : Object.values(raw ?? {});
    const finals = finalOutputs(root);
    let migrated = false;
    for (const task of list) if (task?.status === 'review' && isTaskId(task.id) && finals[task.id]
      && existsSync(join(root, 'outputs', task.id, 'report.md'))
      && finals[task.id].files.every((file) => existsSync(join(finals[task.id].directory, file.rel)))) {
      task.status = 'done'; task.completedAt = task.updated || new Date().toISOString(); migrated = true;
    }
    if (migrated) saveTasks(root, list);
    const plans = new Map();
    const raws = new Map();
    for (const t of list) {
      if (!t || !isTaskId(t.id)) continue;
      const plan = readJsonSafe(join(root, 'outputs', ...t.id.split('/'), 'plan.json'), null);
      if (plan && typeof plan === 'object' && Array.isArray(plan.stages)) {
        try {
          plans.set(t.id, compactPlan(plan, { taskId: t.id, root }));
          raws.set(t.id, plan);
        } catch { /* 형식이 깨진 계획표는 표시하지 않는다 */ }
      }
    }
    planFiles = plans;
    planRaws = raws;
    tasks = list
      .filter((t) => t && typeof t.id === 'string')
      .map((t) => {
        const dir = resolve(root, 'outputs', t.id);
        if (!dir.startsWith(resolve(root, 'outputs') + sep)) return { ...t, hasReport: false, reviewFiles: [] };
        let reviewFiles = [];
        try {
          reviewFiles = readdirSync(join(dir, 'reviews')).filter((f) => f.endsWith('.md'));
        } catch {
          /* 리뷰 폴더 없음 */
        }
        return { ...t, hasReport: existsSync(join(dir, 'report.md')), reviewFiles };
      });
  }

  function pruneEvents() {
    if (events.length <= 200) return;
    const cutoff = Date.now() - KEEP_EVENTS_MS;
    const keepFrom = events.length - 200;
    events = events.filter((ev, i) => i >= keepFrom || !(Date.parse(ev.ts) < cutoff));
  }

  // events.jsonl tail: 증분만 읽는다. 파일이 줄어들면 처음부터 다시 읽는다.
  function tailEvents() {
    let result;
    try {
      result = readEvents(eventsFile, eventsOffset);
    } catch (err) {
      warn('이벤트 파일을 읽지 못했습니다', err);
      return;
    }
    if (result.offset < eventsOffset) events = [];
    eventsOffset = result.offset;
    if (result.events.length) {
      events.push(...result.events);
      pruneEvents();
      trackPlans(result.events);
      if (result.events.some((ev) => ['task.start', 'task.update', 'review.end', 'plan.set', 'flow.deliver'].includes(ev.kind))) loadTasks();
      scheduleBroadcast();
    }
  }

  // plan.set 이벤트를 기억하고, 계획표에 없는 직원 호출은 flow.offplan 경고 이벤트로 남긴다(데모 제외)
  function trackPlans(batch) {
    for (const ev of batch) {
      if (ev && ev.kind === 'flow.offplan' && typeof ev.ref === 'string') offplanSeen.add(ev.ref);
    }
    for (const ev of batch) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.kind === 'plan.set' && isTaskId(ev.task) && ev.plan && Array.isArray(ev.plan.stages)) {
        planEvents.set(ev.task, ev.plan);
        continue;
      }
      if (demo || !ev.task || !planEvents.has(ev.task) || !isOffplanCall(ev, planEvents.get(ev.task))) continue;
      const ref = `${ev.ts}|${ev.instance ?? ''}|${ev.target ?? ev.summary ?? ''}`;
      if (offplanSeen.has(ref)) continue;
      offplanSeen.add(ref);
      const target = typeof ev.target === 'string' ? ev.target : String(ev.summary ?? '').split(':')[0];
      try {
        appendEvent(root, { engine: 'claude', session: 'office-server', instance: 'office-server', kind: 'flow.offplan', task: ev.task, target, ref, summary: redact(`계획에 없는 직원 호출: ${target}`) });
      } catch (err) {
        warn('계획 밖 호출 경고를 남기지 못했습니다', err);
      }
    }
  }

  const currentPlans = () => new Map([...planFiles, ...planEvents]);

  function pollFiles() {
    tailEvents();
    const m = orgFiles.map(mtimeOf).join(',');
    if (m !== orgMtimes) {
      orgMtimes = m;
      loadOrgState();
      scheduleBroadcast();
    }
    const t = mtimeOf(tasksFile);
    if (t !== tasksMtime) {
      tasksMtime = t;
      loadTasks();
      scheduleBroadcast();
    }
  }

  // 보관함(계정.env·최종산출물)을 준비한다. 계정 파일은 서버만 읽기 전용으로 읽는다
  if (!demo) { try { ensureVault(root, { onUnprotected: () => warn('보관함 폴더 권한을 본인 전용으로 좁히지 못했습니다. 이 PC의 다른 계정이 계정 파일을 읽을 수 있습니다') }); } catch (err) { warn('보관함 폴더를 만들지 못했습니다', err); } }
  const connections = createConnectionStore({ root, base: connectionBase });
  const browserSessions = createBrowserSessions({ store: connections, ...browserOptions });
  // 네이버 카페 공식 API(앱 키는 보관함/계정.env, 토큰은 연결 저장소). 브라우저 게시와 따로 쓰는 도구다
  const cafeApi = createNaverCafeApi({ root, store: connections });
  // Aside(브라우저 업무 권장 엔진): 설치돼 있으면 Aside 직원이 대표의 Aside 로그인으로 일하고, 실행기는 결과 화면을 다시 읽어 대조한다
  const aside = demo ? null : createAside({ env });
  // 발송 결과 대조함(2.0): 결과가 불확실한 발송 기록과 대표의 결정. 조회는 기록만 읽고 아무것도 보내지 않는다
  const reconcile = createReconcile({ root });
  const browserWork = createBrowserWork({ root, store: connections, sessions: browserSessions, cafeApi, aside, reconcile });
  // 지시·답장 의도 판별(짧은 AI 호출). 로그인된 도구가 없으면 규칙 판별로 대신한다
  // 호출 원장(2.0): 직원·비서실장 실행과 판별 호출을 호출당 한 번 적는다. 판별 호출은 사용량을 보고하지 않아 "미보고"로 남는다
  const ledger = demo ? null : createLedger({ root });
  const judge = demo ? null : createJudge({ env, engine: () => tools.claude?.loggedIn === true ? 'claude' : tools.codex?.loggedIn === true ? 'codex' : null,
    onCall: ({ tag, engine, startedAt, ok }) => {
      const id = ledger.record({ kind: 'judge', root: tag?.root || null, item: tag?.item || null, task: tag?.task || null, agent: 'chief', engine, status: ok ? 'done' : 'failed', startedAt });
      tag?.calls?.push(id);
    } });
  // 판별 호출에 귀속 정보를 붙인다(tag.item: 건 번호, tag.calls: 호출 번호를 받아 둘 배열)
  const judgeFor = (tag) => judge && ((schema, text, options = {}) => judge(schema, text, { ...options, tag }));
  // 묶음 예산 문: 호출을 시작하기 전에 잔량을 잡고(reserve), 끝나면 돌려준다. 쓴 양은 원장의 호출 수다(재시작해도 이어진다)
  const reservedCalls = new Map(); // 묶음 번호 → 진행 중인 호출 수
  const batchCalls = (batch) => ledger.callsFor({ roots: batch.items.map((i) => i.run), items: batch.items.map((i) => i.id) }).length;
  const batchBudgetLeft = (batch) => (batch.budget ? batch.budget.limitCalls - batchCalls(batch) - (reservedCalls.get(batch.id) || 0) : Infinity);
  const batchBudget = {
    reserve(rootId, { force = false } = {}) {
      const itemId = sequencer.itemOfRun(rootId);
      const batch = itemId ? batches.get(itemId.replace(/-\d+$/, '')) : null;
      if (!batch?.budget) return () => {};
      const left = batchBudgetLeft(batch);
      if (left <= 0 && !force) throw Object.assign(new Error(`묶음 예산을 모두 썼습니다(${batch.id}: AI 호출 ${batch.budget.limitCalls}회). 묶음 예산을 늘린 뒤 이 업무에 "이어서 재개"라고 답해 주세요.`), { budget: 'batch' });
      reservedCalls.set(batch.id, (reservedCalls.get(batch.id) || 0) + 1);
      // 80%를 넘는 순간 한 번만 알린다
      if (!batch.budget.warned && left - 1 <= batch.budget.limitCalls * (1 - BUDGET_WARN_RATIO)) {
        try {
          batches.patchBatch(batch.id, (b) => { b.budget.warned = true; });
          appendEvent(root, { engine: 'claude', session: 'office-server', instance: 'office-server', kind: 'flow.notice', summary: redact(`묶음 ${batch.id}(${batch.title})이 예산의 80%를 썼습니다(AI 호출 ${batch.budget.limitCalls - left + 1}/${batch.budget.limitCalls}회). 다 쓰면 이 묶음의 새 AI 호출을 멈춥니다.`) });
        } catch (error) { warn('묶음 예산 알림을 남기지 못했습니다', error); }
      }
      let released = false;
      return () => { if (released) return; released = true; reservedCalls.set(batch.id, Math.max(0, (reservedCalls.get(batch.id) || 0) - 1)); };
    },
  };
  let sequenceSoon = () => {};
  // 순번 실행기 연결(실행기보다 뒤에 만들어지므로 부를 때 찾는다)
  // 감시가 만든 후속 업무: 자료 키당 한 건만 접수하고 차례에 시작한다. 감시 부모 실행은 업무 자리를 차지하지 않는다
  const followUp = {
    find: (monitorId, key) => sequencer.findOrigin((o) => o.monitorId === monitorId && o.deliveryKey === key),
    start: (request) => { const t = sequencer.enqueue(request, { source: 'monitor', title: request.display, origin: { monitorId: request.monitorId, deliveryKey: request.deliveryKey } }); return t ? { id: t.item } : null; },
    state: (itemId) => sequencer.ticket(itemId),
  };
  // "이어서 해줘" 일괄 재개도 순번을 따른다: 접수된 건의 대화면 순번 실행기가 바로 잇거나 재개를 예약한다
  const replyVia = (runId, body) => {
    const origin = runner.list().find((r) => r.id === runId);
    const sequenced = origin ? sequencer.reply(origin.rootId || origin.id, runId, body) : null;
    if (sequenced?.queued) return { queued: true };
    return sequenced?.run || runner.reply(runId, body);
  };
  const runner = demo ? null : createRunner({ root, env, judge, followUp, replyVia, ledger, budget: batchBudget, toolStatus: async () => { await toolProbe; return tools; }, onChange: () => { scheduleBroadcast(); sequenceSoon(); }, outbound: browserWork, keepAwake: createKeepAwake(), aside });
  const schedules = demo ? null : createSchedules({ root, now: scheduleNow, runs: () => runner.list(),
    // 예약 회차는 회차당 한 번 접수하고 순번을 따른다(예약 시각과 실제 시작 시각이 다를 수 있다). 접수하지 못하면 예전처럼 바로 시작한다
    start: (request) => sequencer.enqueue(request, { source: 'schedule' }) || runner.start(request),
    ticket: (itemId) => sequencer.ticket(itemId), onChange: () => scheduleBroadcast() });

  // 묶음 접수 저장소(2.0): 저장·조회만 한다
  const batches = demo ? null : createBatches({ root, now: scheduleNow, ...(batchWrite ? { write: batchWrite } : {}),
    // 묶음 예산의 시작값: 업무 1건 예산을 묶음 전체의 상한으로 둔다(대표 결정 D3). 부족하면 대표가 늘린다
    budget: () => loadSettings(root).budget.calls });
  // 순번 실행기(2.0): 접수된 건을 한 번에 한 건씩 기존 단건 실행에 넘긴다. 건 상태는 여기서만 바뀐다
  const sequencer = demo ? null : createSequencer({ batches,
    startRun: (item, batch, control) => startBatchItem(item, batch, control),
    replyRun: (runId, body) => runner.reply(runId, body),
    latestRun: (rootId) => runner.list().filter((r) => !r.phase && (r.rootId || r.id) === rootId).at(-1) || null,
    taskStatus: (id) => loadTaskList(root).find((t) => t.id === id)?.status ?? null,
    canStart: (batch) => batchBudgetLeft(batch) > 0,
    onChange: () => { scheduleBroadcast(); reportSoon(); }, warn: (message, error) => warn(message, error) });
  // 사용량: 확인된 토큰과 미보고 호출 수를 따로 준다(미보고를 0으로 치지 않는다). 건마다 판별 호출과 그 업무의 호출을 한 번씩 센다
  const usageOfItems = (items) => ledger.summarize({ roots: items.map((i) => i.run), items: items.map((i) => i.id) });
  // 묶음 보고: 건의 결과 한 줄은 그 대화의 마지막 실행 요약, 산출물은 업무 폴더(보고서가 있으면 함께)
  const resultOfItem = (item) => {
    const latest = item.run ? runner.list().filter((r) => !r.phase && (r.rootId || r.id) === item.run).at(-1) : null;
    const folder = item.task && isTaskId(item.task) ? `outputs/${item.task}/` : null;
    const reportFile = folder && existsSync(join(root, 'outputs', ...item.task.split('/'), 'report.md')) ? `${folder}report.md` : null;
    // 결과 한 줄: 보고서의 첫 본문 줄(제목 줄 제외). 보고서가 없으면 실행 요약에서 제목 표시를 떼고 쓴다
    let line = '';
    if (reportFile) {
      try { line = readFileSync(join(root, 'outputs', ...item.task.split('/'), 'report.md'), 'utf8').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || ''; } catch { line = ''; }
    }
    if (!line && latest?.summary) line = String(latest.summary).replace(/^#+\s*\S+\s*/, '').split(/\s##\s/)[0];
    return { summary: redact(line, 160), folder, files: reportFile ? [reportFile] : [] };
  };
  const reportOf = (batch) => batchReport(batch, { waitingOn: (id) => sequencer.waitingOn(id), usageOf: usageOfItems, resultOf: resultOfItem, now: scheduleNow() });
  const reportCards = demo ? null : createReportCards({ root, write: writePrivate, read: readPrivate, now: scheduleNow });
  // 묶음이 정리될 때마다 보고 카드를 갱신한다. 완료 알림은 묶음마다 처음 정리됐을 때 한 번만 낸다
  const closedReports = new Set();
  let reportPending = false;
  const reportSoon = () => {
    if (!reportCards || reportPending) return;
    reportPending = true;
    setImmediate(() => {
      reportPending = false;
      for (const batch of batches.list()) {
        if (closedReports.has(batch.id)) continue;
        try {
          const report = reportOf(batch);
          const result = reportCards.update(report);
          if (result.first) appendEvent(root, { engine: 'claude', session: 'office-server', instance: 'office-server', kind: 'flow.notice', summary: redact(`묶음 보고(${batch.id}): ${report.summary}`) });
          if (result.failed) warn(`묶음 보고를 저장하지 못했습니다(${batch.id}). 업무 결과는 그대로이고 보고만 다시 반영하면 됩니다.`);
          if (report.complete && !result.failed) closedReports.add(batch.id);
        } catch (error) { warn(`묶음 보고를 갱신하지 못했습니다(${batch.id})`, error); }
      }
    });
  };
  // 실행 상태가 바뀔 때마다 한 번씩만 다음 건을 살핀다(실행기 안에서 바로 부르지 않고 한 박자 늦춘다)
  let sequencePending = false;
  sequenceSoon = () => {
    if (!sequencer || sequencePending) return;
    sequencePending = true;
    setImmediate(() => { sequencePending = false; try { sequencer.pump(); } catch (error) { warn('다음 업무를 시작하지 못했습니다', error); } });
  };

  const allRuns = () => (runner ? runner.list() : []);
  // 계정 점검(메인 화면 "계정 연결"): AI 도구·Aside·사이트 로그인·연결 계정의 상태를 모은다. 사이트 점검은 요청받았을 때만 돈다
  const accountCheck = demo ? null : createAccountCheck({ root, aside, tools: () => tools, connections: () => browserWork.connections(),
    // 부서 엔진과 Aside 직원, 그리고 최종 검토를 맡는 비서실장 엔진(회사 설정)
    engines: () => [(() => { try { return loadSettings(root).chief?.engine; } catch { return null; } })(), ...(org.departments || []).filter((d) => d.active !== false).map((d) => d.engine || 'claude'), ...(org.roster || []).filter((a) => a.active !== false && a.engine === 'aside').map(() => 'aside')],
    busy: () => allRuns().some((r) => ['running', 'queued'].includes(r.status)), onChange: () => scheduleBroadcast() });

  // 계획표 단계 산출물이 실제로 있는지(업무 → {단계 id: boolean}). deriveFlow는 파일을 읽지 않으므로 여기서 확인해 넣는다.
  // 완료로 표시된 단계에 파일이 없으면 화면이 '완료(산출물 없음)'로 경고한다. 데모(산출물 폴더 없음)와 완료된 업무는 확인하지 않는다
  function currentOutputStatus(plans) {
    if (demo) return null;
    const statusOf = new Map(tasks.map((t) => [t.id, t.status]));
    const out = new Map();
    // 경로는 plan.json 원본으로 확인한다. 화면 계획표(plan.set 이벤트 우선)와 원본의 단계 output이 다르면(검사 뒤 plan.json을 고친 경우) 그 단계는 확인하지 않는다
    for (const [id, plan] of plans) {
      const raw = planRaws.get(id);
      if (!isTaskId(id) || statusOf.get(id) === 'done' || !raw) continue;
      const fileOutput = new Map((planFiles.get(id)?.stages ?? []).map((st) => [st.id, st.output]));
      const shown = new Map((plan.stages ?? []).map((st) => [st.id, st.output]));
      const status = {};
      for (const [stage, exists] of Object.entries(planOutputStatus(root, id, raw))) {
        if (shown.has(stage) && shown.get(stage) === fileOutput.get(stage)) status[stage] = exists;
      }
      out.set(id, status);
    }
    return out;
  }

  // Aside 권장 안내(설치 여부·브라우저 업무 직원). 화면 갱신마다 이력을 읽지 않도록 30초 동안 재사용한다
  let asideCache = { at: 0, value: null };
  function currentAsideAdvice() {
    if (demo) return null;
    if (Date.now() - asideCache.at < 30000 && asideCache.value) return asideCache.value;
    let value = null;
    try { value = asideAdvice({ org, root, installed: aside.installed() }); } catch { value = null; }
    asideCache = { at: Date.now(), value };
    return value;
  }
  // 화면용 회사 설정. 파일이 깨졌으면(손으로 고치다 생긴 오류 등) 마지막으로 읽힌 값이나 기본값을 보여 주고 사유를 함께 알린다.
  // 업무 실행은 이 값을 쓰지 않는다(실행 쪽은 설정을 읽지 못하면 그 업무가 오류로 멈춘다)
  let lastSettings = null;
  function stateSettings() {
    try { lastSettings = loadSettings(root); return { settings: lastSettings, settingsError: null }; }
    catch (err) {
      return { settings: lastSettings || validateSettings({}), settingsError: `회사 설정 파일(org/company.json)을 읽지 못했습니다. 파일을 고치기 전에는 업무가 시작되지 않을 수 있습니다(${redact(String(err.message || ''), 120)}).` };
    }
  }
  // 현황판 파일을 상태 요청마다 다시 읽지 않게 5초 동안 기억한다
  let boardTodoAt = 0, boardTodoValue = { todo: 0 };
  function boardTodo() {
    if (Date.now() - boardTodoAt < 5000) return boardTodoValue;
    try { const b = loadBoard(root); boardTodoValue = { todo: b.panels.reduce((n, p) => n + p.cards.reduce((m, c) => m + c.items.filter((i) => !b.acks[`${p.id}:${c.id}:${i.key}`]).length, 0), 0) }; }
    catch { boardTodoValue = { todo: 0 }; }
    boardTodoAt = Date.now();
    return boardTodoValue;
  }
  // 추진 과제 화면의 "운영 효율"에 쓸 업무 목록: 업무마다 묶인 절차, AI 작업 시간, 호출 수, 반려 사유(검토 기록에서 읽는다)
  const rejectCache = new Map();
  function rejectReasons(run) {
    if (rejectCache.has(run.id)) return rejectCache.get(run.id);
    let out = [];
    try {
      for (const line of readFileSync(join(officePath, 'runs', `${run.id}.log`), 'utf8').split('\n')) {
        if (!line.startsWith('{') || !line.includes('StructuredOutput')) continue;
        const e = JSON.parse(line);
        for (const c of e?.message?.content || []) if (c.type === 'tool_use' && c.name === 'StructuredOutput' && c.input?.verdict === 'reject') out = [String(c.input.reason || '').slice(0, 300)];
      }
    } catch { out = []; }
    if (!['running', 'queued'].includes(run.status)) rejectCache.set(run.id, out);
    return out;
  }
  // 운영 효율 표의 업무 종류: 등록된 고정 절차 전체와 "직접 지시". 이름의 자리 표시({{…}})는 지우고, 맡는 부서 이름을 붙인다
  const kindTitle = (goal) => String(goal || '').replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' ').trim();
  function projectKinds() {
    const deptName = new Map((org.departments || []).map((d) => [d.id, d.name]));
    return [...recipeKinds(root).map((r) => ({ key: r.id, title: kindTitle(r.goal) || r.id, dept: deptName.get(r.dept) || '' })), { key: 'free', title: '직접 지시(고정 절차 없음)', dept: '' }];
  }
  function projectWorks() {
    const list = allRuns(), kinds = new Map(recipeKinds(root).map((r) => [r.id, kindTitle(r.goal)]));
    return list.filter((r) => !r.phase && !r.parentId && r.status === 'done').map((head) => [head, readJsonSafe(join(officePath, 'orchestrations', `${head.id}.json`), null)]).filter(([head, orch]) => isFinishedWork(head, orch)).map(([head, orch]) => {
      const recipe = orch && typeof orch.recipe === 'string' && kinds.has(orch.recipe) ? orch.recipe : '';
      const reviews = list.filter((r) => r.phase === 'review' && (r.rootId || r.id) === head.id);
      return { key: recipe || 'free', title: recipe ? kinds.get(recipe) || recipe : '직접 지시(고정 절차 없음)', at: new Date(Date.parse(head.createdAt) + 9 * 3600e3).toISOString().slice(0, 10),
        activeMs: Number(orch?.budget?.activeMs) || 0, calls: Number(orch?.budget?.calls) || 0, rejects: reviews.flatMap(rejectReasons) };
    });
  }
  function currentState() {
    const plans = currentPlans();
    const { settings, settingsError } = stateSettings();
    const visibleTasks = tasks.filter((task) => !task.historyArchivedAt);
    const visibleIds = new Set(visibleTasks.map((task) => task.id));
    const archived = new Set(tasks.filter((task) => task.historyArchivedAt).map((task) => task.id));
    const cutoff = readPrivate(join(officePath, 'history.json')).clearedAt;
    const sessions = readJsonSafe(join(officePath, 'sessions.json'), {});
    const retainedSessions = new Set(Object.entries(sessions).filter(([, id]) => visibleIds.has(id)).map(([session]) => session));
    const visibleEvents = events.filter((event) => !archived.has(event.task)
      && (!cutoff || visibleIds.has(event.task) || retainedSessions.has(event.session) || event.ts >= cutoff));
    return {
      ...buildState({ org, events: visibleEvents, runs: allRuns(), tasks: visibleTasks, plans: new Map([...plans].filter(([id]) => !archived.has(id))), outputs: currentOutputStatus(plans), now: Date.now(), demo }),
      presets,
      schedules: schedules?.list() || [],
      // 업무함(2.0): 최근 묶음의 요약(요청 원문 없음)과 대기 사유, 대조가 필요한 발송 수. 조회만 한다
      batches: batches ? batches.list().slice(-60).map((batch) => {
        const summary = batchSummary(batch);
        return { ...summary, title: redact(summary.title, 80), ...(batch.budget ? { budget: { limitCalls: batch.budget.limitCalls, usedCalls: batchCalls(batch) } } : {}),
          items: summary.items.map((item) => ({ ...item, title: redact(item.title, 80), ...(item.reason ? { reason: redact(item.reason, 200) } : {}),
            ...(item.status === 'waiting' ? { waitingOn: sequencer.waitingOn(item.id) } : {}) })) };
      }) : [],
      // 아직 결정하지 않은 건만 센다(결정했지만 업무에 반영되기 전인 건은 확인할 일이 아니다)
      reconcilePending: demo ? 0 : reconcile.list().filter((entry) => !entry.decision).length,
      demo,
      tools,
      settings,
      ...(settingsError ? { settingsError } : {}),
      models: modelCatalog({ env }),
      mode: settings.mode === 'auto' ? detectedMode(tools) : settings.mode,
      connectionStatus: { connected: connections.list().filter((c) => c.status === 'connected').length,
        needsLogin: connections.list().filter((c) => c.status === 'needs_login').length },
      // 계정 점검 요약(숫자·시각만). 항목별 내용은 토큰이 필요한 /api/accounts에서 준다
      accountStatus: accountCheck ? accountCheck.summary() : null,
      // 현황판에서 아직 확인하지 않은 챙길 것 수(숫자만, 왼쪽 목록의 현황판 입구에 보인다)
      boardStatus: demo ? null : boardTodo(),
      // 경로 값은 토큰이 필요한 /api/company에서만 준다(상태는 토큰 없이 읽힌다)
      workspace: { compat, legacyPending },
      asideAdvice: currentAsideAdvice(),
    };
  }

  let broadcastError = null;
  function broadcast() {
    broadcastTimer = null;
    if (!sseClients.size) return;
    // 타이머에서 불리므로 여기서 던지면 서버가 통째로 꺼진다. 화면 갱신만 건너뛰고 같은 사유는 한 번만 적는다
    let payload;
    try { payload = JSON.stringify(currentState()); }
    catch (err) { if (broadcastError !== err.message) { broadcastError = err.message; warn('화면 상태를 만들지 못했습니다', err); } return; }
    broadcastError = null;
    if (payload === lastSent) return;
    lastSent = payload;
    for (const res of sseClients) res.write(`event: state\ndata: ${payload}\n\n`);
  }

  function scheduleBroadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(broadcast, BROADCAST_DEBOUNCE_MS);
  }

  // ---- 조직 변경 ----
  async function changeOrg(fn) {
    if (demo) throw new HttpError(409, '데모 모드에서는 조직을 변경할 수 없습니다.');
    let out;
    let sync;
    try {
      ({ sync } = await mutateOrg(root, (o) => {
        out = fn(o);
        const check = validateOrg(o);
        if (!check.ok) throw new HttpError(400, check.errors.join(' / '));
      }));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (Array.isArray(err.errors)) throw new HttpError(400, err.errors.join(' / '));
      throw err;
    }
    loadOrgState();
    orgMtimes = orgFiles.map(mtimeOf).join(',');
    scheduleBroadcast();
    // 저장은 됐지만 에이전트 파일을 쓰지 못한 경우 응답에 warnings로 알린다
    const warnings = syncWarnings(sync);
    return warnings.length && out && typeof out === 'object' ? { ...out, warnings } : out;
  }

  const allIds = (o) => new Set([...o.departments.map((d) => d.id), ...o.roster.map((a) => a.id)]);

  function createDepartment(body) {
    return changeOrg((o) => {
      let dept = pick(body, DEPT_FIELDS);
      if (body.preset) {
        const preset = presets.departments.find((d) => d.id === body.preset);
        if (!preset) throw new HttpError(400, `부서 프리셋이 없습니다: ${body.preset}`);
        const { roles, ...fields } = preset;
        dept = { ...pick(fields, DEPT_FIELDS), ...dept };
        if (!body.id) delete dept.id;
      }
      const taken = allIds(o);
      if (dept.id !== undefined) {
        if (taken.has(dept.id)) throw new HttpError(409, `이미 있는 id입니다: ${dept.id}`);
      } else {
        // 프리셋으로 만들면 프리셋 id(예: verify)를 먼저 쓴다. 템플릿·검증실 규칙이 부서 id를 기준으로 하기 때문이다
        const candidates = [body.preset ? kebab(body.preset) : '', kebab(dept.en)].filter((c) => ID_PATTERN.test(c));
        const free = candidates.find((c) => !taken.has(c));
        dept.id = free || slugifyId(candidates[0] || 'dept', taken);
      }
      dept = {
        engine: (loadSettings(root).mode === 'codex' || detectedMode(tools) === 'codex') ? 'codex' : 'claude',
        active: true,
        permission: 'acceptEdits',
        order: o.departments.reduce((m, d) => Math.max(m, Number(d.order) || 0), 0) + 1,
        ...dept,
      };
      if (dept.engine === 'codex' && !dept.codexRole) dept.codexRole = body.preset === 'verify' || dept.id === 'verify' ? 'review' : 'exec';
      o.departments.push(dept);
      return dept;
    }).then((dept) => withHandoffWarnings(dept, body));
  }

  // 부서 handoffs에 없는 부서가 있으면 저장은 하고 경고를 붙인다(직접 보낸 handoffs만 알린다)
  function withHandoffWarnings(dept, body) {
    if (!dept || !Array.isArray(body.handoffs)) return dept;
    const missing = body.handoffs.filter((h) => h !== dept.id && !org.departments.some((d) => d.id === h));
    if (!missing.length) return dept;
    const warnings = [...(dept.warnings ?? []), `결과를 넘길 부서가 조직에 없습니다: ${missing.join(', ')}. 부서를 추가하거나 handoffs에서 빼 주세요.`];
    return { ...dept, warnings };
  }

  function updateDepartment(id, body) {
    if (body.id !== undefined && body.id !== id) throw new HttpError(400, '부서 id는 바꿀 수 없습니다.');
    return changeOrg((o) => {
      const dept = o.departments.find((d) => d.id === id);
      if (!dept) throw new HttpError(404, `부서가 없습니다: ${id}`);
      applyPatch(dept, pick(body, DEPT_FIELDS));
      dept.id = id;
      return dept;
    }).then((dept) => withHandoffWarnings(dept, body));
  }

  function deleteDepartment(id, cascade) {
    return changeOrg((o) => {
      const dept = o.departments.find((d) => d.id === id);
      if (!dept) throw new HttpError(404, `부서가 없습니다: ${id}`);
      const members = o.roster.filter((a) => a.department === id);
      if (members.length && !cascade) {
        throw new HttpError(409, `소속 직원 ${members.length}명이 있어 삭제할 수 없습니다. 직원까지 함께 삭제하려면 cascade=1을 지정하세요.`);
      }
      o.departments = o.departments.filter((d) => d.id !== id);
      o.roster = o.roster.filter((a) => a.department !== id);
      return { ok: true, id, removedAgents: members.map((a) => a.id) };
    });
  }

  function createAgent(body) {
    return changeOrg((o) => {
      let agent = pick(body, AGENT_FIELDS);
      const dept = o.departments.find((d) => d.id === agent.department);
      if (!dept) throw new HttpError(400, `소속 부서가 없습니다: ${agent.department ?? '(지정 안 됨)'}`);
      if (body.preset) {
        const role = findRolePreset(presets, dept.id, body.preset);
        if (!role) throw new HttpError(400, `직무 프리셋이 없습니다: ${body.preset}`);
        const fromRole = pick(role, ['specialty', 'description', 'instructions', 'thoughts', 'lead', 'model']);
        if (role.name) fromRole.name = role.name;
        // 직무 key를 남겨 두면 codex-review --reviewers fact-checker 처럼 직무로 찾을 수 있다
        fromRole.role = role.key;
        agent = { ...fromRole, ...agent };
      }
      const taken = allIds(o);
      if (agent.id !== undefined) {
        if (taken.has(agent.id)) throw new HttpError(409, `이미 있는 id입니다: ${agent.id}`);
      } else {
        agent.id = slugifyId(dept.id, taken);
      }
      if (agent.lead === undefined) agent.lead = false;
      if (!agent.title) agent.title = agent.lead ? '팀장' : '담당';
      if (!agent.description && agent.specialty) agent.description = `${agent.specialty} 업무를 맡길 때 사용`;
      agent = { active: true, ...agent };
      for (const k of Object.keys(agent)) if (agent[k] === null || agent[k] === '') delete agent[k];
      o.roster.push(agent);
      return agent;
    }).then(withWarnings);
  }

  function updateAgent(id, body) {
    if (body.id !== undefined && body.id !== id) throw new HttpError(400, '직원 id는 바꿀 수 없습니다.');
    return changeOrg((o) => {
      const agent = o.roster.find((a) => a.id === id);
      if (!agent) throw new HttpError(404, `직원이 없습니다: ${id}`);
      const wasLead = agent.lead === true;
      applyPatch(agent, pick(body, AGENT_FIELDS));
      agent.id = id;
      // 팀장 여부만 바꾸고 직함을 안 보냈으면 직함을 맞춰 준다(팀장 ↔ 담당)
      if (typeof body.lead === 'boolean' && body.title === undefined && body.lead !== wasLead) {
        if (body.lead) agent.title = '팀장';
        else if (agent.title === '팀장' || !agent.title) agent.title = '담당';
      }
      return agent;
    }).then(withWarnings);
  }

  // ---- 회사 공통 규칙·지침 미리보기 ----
  async function putCompany(body) {
    if (demo) throw new HttpError(409, '데모 모드에서는 회사 설정을 바꿀 수 없습니다.');
    if (typeof body.rules !== 'string') throw new HttpError(400, 'rules(회사 공통 규칙 문자열)가 필요합니다.');
    if (body.rules.length > MAX_COMPANY_RULES) throw new HttpError(400, `회사 공통 규칙은 ${MAX_COMPANY_RULES}자 이하여야 합니다.`);
    if (body.finalOutputParent !== undefined) {
      try { finalOutputSettings(root, body.finalOutputParent); } catch (err) { throw new HttpError(400, err.message); }
    }
    if (body.budget !== undefined) {
      try { validateTaskBudget(body.budget); } catch (err) { throw new HttpError(400, err.message); }
    }
    if (body.postGapSeconds !== undefined) {
      try { validatePostGap(body.postGapSeconds); } catch (err) { throw new HttpError(400, err.message); }
    }
    // 조직 변경과 같은 큐에서 실행해 sync가 겹치지 않게 한다
    let sync;
    await mutateOrg(root, () => {
      sync = saveCompanyRules(root, body.rules);
      if (body.finalOutputParent !== undefined) saveFinalOutputSettings(root, body.finalOutputParent);
      if (body.budget !== undefined) saveSettings(root, { budget: body.budget });
      if (body.postGapSeconds !== undefined) saveSettings(root, { postGapSeconds: body.postGapSeconds });
    });
    scheduleBroadcast();
    return { rules: loadCompanyRules(root), finalOutputs: finalOutputSettings(root), budget: loadSettings(root).budget, sync: { changed: sync.changed, removed: sync.removed, ok: sync.ok } };
  }

  // ---- 회사 구성 내보내기·가져오기 ----
  function orgExport(res) {
    let data;
    try {
      data = exportOrg(root);
    } catch (err) {
      throw new HttpError(500, `회사 구성을 읽지 못했습니다: ${err.message}`);
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="ai-office-org-${kstDate()}.json"`,
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data, null, 2) + '\n');
  }

  async function orgImport(body) {
    if (demo) throw new HttpError(409, '데모 모드에서는 회사 구성을 가져올 수 없습니다.');
    const mode = body.mode ?? 'replace';
    if (mode !== 'replace') throw new HttpError(400, `가져오기 방식은 replace만 지원합니다: ${mode}`);
    if (body.data === undefined) throw new HttpError(400, 'data(내보낸 회사 구성 JSON)가 필요합니다.');
    let out;
    try {
      out = await importOrg(root, body.data, { mode });
    } catch (err) {
      if (Array.isArray(err.errors)) throw new HttpError(400, err.errors.join(' / '));
      throw err;
    }
    loadOrgState();
    orgMtimes = orgFiles.map(mtimeOf).join(',');
    scheduleBroadcast();
    const warnings = syncWarnings(out.sync);
    return { ok: true, ...out.summary, ...(warnings.length ? { warnings } : {}) };
  }

  function agentPreview(id) {
    const preview = previewAgentFile(root, id, org);
    if (!preview) throw new HttpError(404, `직원이 없습니다: ${id}`);
    return preview;
  }

  function deleteAgent(id) {
    return changeOrg((o) => {
      if (!o.roster.some((a) => a.id === id)) throw new HttpError(404, `직원이 없습니다: ${id}`);
      o.roster = o.roster.filter((a) => a.id !== id);
      return { ok: true, id };
    });
  }

  function setDuty(id, body) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, 'active는 true 또는 false여야 합니다.');
    return changeOrg((o) => {
      const agent = o.roster.find((a) => a.id === id);
      if (!agent) throw new HttpError(404, `직원이 없습니다: ${id}`);
      agent.active = body.active;
      return agent;
    });
  }

  // ---- 실행 ----
  // 지시 판별을 기다리는 동안(최대 15초) 같은 지시가 또 들어오면 중복 업무를 만들지 않는다(다른 탭·터미널 포함)
  const startingRuns = new Set();
  const recentRuns = new Map(); // 제출 키 → { at, result(약속) }. 10분 동안 기억한다
  async function startRunOnce(body) {
    const submitKey = typeof body.submitKey === 'string' && SUBMIT_KEY.test(body.submitKey) ? body.submitKey : null;
    if (submitKey) {
      for (const [key, entry] of recentRuns) if (Date.now() - entry.at > 600000) recentRuns.delete(key);
      const seen = recentRuns.get(submitKey);
      if (seen) return seen.result;
      const result = startRunKeyed(body);
      recentRuns.set(submitKey, { at: Date.now(), result });
      // 접수에 실패한 제출은 기억하지 않는다(같은 키로 다시 보낼 수 있게)
      result.catch(() => { if (recentRuns.get(submitKey)?.result === result) recentRuns.delete(submitKey); });
      return result;
    }
    return startRunKeyed(body);
  }
  async function startRunKeyed(body) {
    const key = typeof body.prompt === 'string' ? body.prompt.normalize('NFKC').replace(/\s+/g, ' ').trim() : '';
    if (key && startingRuns.has(key)) throw new HttpError(409, '같은 지시를 접수하고 있습니다. 잠시만 기다려 주세요.');
    startingRuns.add(key);
    try { return await startRun(body); } finally { startingRuns.delete(key); }
  }
  async function startRun(body) {
    if (!runner) throw new HttpError(409, '데모 모드에서는 작업을 실행할 수 없습니다.');
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) throw new HttpError(400, '요청 문장(prompt)이 필요합니다.');
    if (prompt.length > MAX_PROMPT) throw new HttpError(400, `요청 문장은 ${MAX_PROMPT}자 이하여야 합니다.`);
    // 업무는 비서실장을 거쳐 배정·검토·전달된다. 직원 개별 지시는 제거했다(2026-11-03 사용자 결정)
    if (body.agentId !== undefined && body.agentId !== null) throw new HttpError(400, '직원에게 직접 지시할 수 없습니다. 비서실장에게 업무를 지시해 주세요.');
    const model = body.model || null;
    if (model !== null && typeof model !== 'string') throw new HttpError(400, 'model은 문자열이어야 합니다.');
    // to: 대화 화면의 팀장 방에서 보낸 업무. 그 팀에 맡기라는 담당 지정일 뿐이고(직원 개별 지시가 아니다) 계획·검토는 평소대로 비서실장을 거친다
    let to = null;
    if (body.to !== undefined && body.to !== null) {
      const org = loadOrg(root);
      const dept = typeof body.to === 'string' ? org.departments.find((d) => d.id === body.to && d.active !== false && d.codexRole !== 'review') : null;
      const staff = dept ? org.roster.filter((a) => a.department === dept.id && a.active !== false) : [];
      if (!staff.length) throw new HttpError(400, '그 팀을 찾을 수 없거나 근무 중인 직원이 없습니다. 새 대화로 맡겨 주세요.');
      to = { to: dept.id, toName: dept.name, toLead: staff.find((a) => a.lead)?.name || '' };
    }
    // after: 끝난 대화에서 이어 보낸 업무가 이어받을 앞 업무 id(끝난 업무에는 답글을 넣을 수 없어 새 업무로 접수한다)
    if (body.after !== undefined && body.after !== null) {
      if (typeof body.after !== 'string' || !/^\d{4}-\d{2}-\d{2}\/[A-Za-z0-9._-]{1,120}$/.test(body.after) || !tasks.some((t) => t.id === body.after)) throw new HttpError(400, '이어받을 앞 업무를 찾을 수 없습니다. 새 대화로 맡겨 주세요.');
      to = { ...(to || {}), after: body.after };
    }
    // noteFor: 대화 화면에서 진행 중인 그 대화에 덧붙인 말. 판별에 맡기지 않고 그 실행에만 전한다(다른 업무에 붙지 않게)
    if (body.noteFor !== undefined && body.noteFor !== null) {
      if (typeof body.noteFor === 'string' && runner.addNote(body.noteFor, prompt)) { scheduleBroadcast(); return { followUp: true, id: body.noteFor }; }
      throw new HttpError(409, '그 업무는 지금 진행 중이 아니라 덧붙일 수 없습니다. 화면을 확인한 뒤 다시 보내 주세요.');
    }
    // 의도는 비서실장(AI)이 판별하고, 권한이 되는 판단은 대표 원문 근거가 있을 때만 쓴다(실패하면 규칙 판별)
    await toolProbe;
    // 접수 전 판별 호출도 원장에 남기고, 업무로 접수되면 그 건에 귀속한다
    const judgeTag = { calls: [] };
    const intent = await judgeCommand(prompt, { judge: judgeFor(judgeTag), now: scheduleNow(), staff: quickCandidates(loadOrg(root)), active: runner.activeOrchestrations(), recipes: recipeChoices(root) });
    // "하던 작업 멈추고 정리해 둬"/"이어서 해줘"는 새 업무가 아니라 일시정지·일괄 재개다
    if (intent.kind === 'pause') {
      // 차례를 기다리던 건을 먼저 멈춘다(진행 중인 건이 멈춘 자리에 다음 건이 시작되지 않게)
      const waiting = sequencer.pauseWaiting();
      const result = runner.pause();
      scheduleBroadcast();
      return { pauseRequested: true, ...result, ...(waiting.length ? { pausedWaiting: waiting } : {}) };
    }
    if (intent.kind === 'resume') {
      // 실행하다 멈춘 건을 먼저 잇고(원래 순번이 앞선다), 시작 전에 멈춘 건은 대기로 되돌린다
      const result = runner.resumeAll();
      const waiting = sequencer.resumePaused();
      scheduleBroadcast();
      return { resumeRequested: true, ...result, ...(waiting.length ? { resumedWaiting: waiting } : {}) };
    }
    // 진행 중인 업무에 덧붙이는 말은 새 업무를 만들지 않고 그 업무에 전달한다. 그새 끝났으면 새 업무로 처리한다
    if (intent.kind === 'follow_up' && !to && runner.addNote(intent.followUpRun, prompt)) {
      scheduleBroadcast();
      return { followUp: true, id: intent.followUpRun };
    }
    if (intent.kind === 'clear_history') return { historyCleared: true, ...clearHistory() };
    if (body.schedule !== false) {
      const requested = intent.source === 'ai' ? intent.schedule : await callRunner(() => scheduleRequest(prompt, scheduleNow()), '예약 시각을 확인해 주세요.');
      if (requested) {
        const defaults = loadSettings(root).chief;
        const schedule = await callRunner(() => schedules.add({ prompt: to ? itemPrompt({ prompt, ...to, attachments: [] }, { items: [] }) : prompt, ...requested, recipe: intent.recipe || '',
          chief: { engine: body.engine || defaults.engine, model: model || defaults.model, effort: body.effort || defaults.effort } }), '예약을 저장하지 못했습니다.');
        return { scheduled: true, schedule };
      }
    }
    const continuous = body.continuous !== undefined ? body.continuous : intent.source === 'ai' ? (intent.continuous || false) : undefined;
    // 지시에 적은 저장 위치는 업무를 시작하기 전에 검사한다(끝난 뒤에 저장 실패로 알게 되지 않게)
    if (intent.outputDir) { try { customOutputDirectory(root, intent.outputDir); } catch (err) { throw new HttpError(400, `저장 위치를 쓸 수 없습니다: ${err.message}`); } }
    const runIntent = { actions: intent.actions, delegated: intent.delegated, outputDir: intent.outputDir || null, source: intent.source, quick: intent.quick === true, quickEdit: intent.quickEdit === true, quickEditFile: intent.quickEditFile || '', quickAgent: intent.quickAgent || '', recipe: intent.recipe || '' };
    // 유한한 새 업무는 한 건짜리 묶음으로 접수해 순번을 따른다(2.0, 대표 결정 D2). 앞에 진행 중인 건이 없으면 예전처럼 바로 시작한다.
    // 상시 감시(업무 자리를 차지하지 않는다)와 빠른 조회·간단한 수정은 예전처럼 즉시 실행한다
    let monitor;
    try { monitor = Boolean(continuousRequest(prompt, continuous)); } catch { monitor = true; /* 형식 오류는 실행기가 예전 문구로 알린다 */ }
    // 팀을 지정했거나 앞 업무를 이어받는 업무는 빠른 경로(직원 한 명이 바로 답함)를 쓰지 않는다
    if (to) Object.assign(runIntent, { quick: false, quickEdit: false, quickEditFile: '', quickAgent: '' });
    if (!monitor && !runIntent.quick && !runIntent.quickEdit) {
      const { batch } = await callRunner(() => batches.submit({ submitKey: randomBytes(24).toString('hex'), items: [{ prompt }] },
        { source: 'command', via: body.via === 'terminal' ? 'terminal' : 'screen', ...(to || {}), intent: runIntent, options: { model, engine: body.engine || null, effort: body.effort || null } }), '작업을 접수하지 못했습니다.');
      ledger.attach(judgeTag.calls, batch.items[0].id);
      const result = await callRunner(() => sequencer.started(batch.items[0].id), '작업을 시작하지 못했습니다.');
      scheduleBroadcast();
      return result.run || result;
    }
    const run = await callRunner(() => runner.start({ prompt: to ? itemPrompt({ prompt, ...to, attachments: [] }, { items: [] }) : prompt, ...(to ? { display: prompt } : {}), model, engine: body.engine || null, effort: body.effort || null, continuous, intent: runIntent }), '작업을 시작하지 못했습니다.');
    scheduleBroadcast();
    return run;
  }

  // runner 오류(err.status 포함)를 HTTP 오류로 바꾼다.
  async function callRunner(fn, fallback) {
    try {
      return await fn();
    } catch (err) {
      const status = err.status ?? err.statusCode;
      throw new HttpError(Number.isInteger(status) ? status : 400, err.message || fallback);
    }
  }

  // 끝난 실행의 세션을 이어서 답한다(runner.reply: 상태 409, 직원 삭제·휴무 400)
  async function replyRun(id, body) {
    if (!runner) throw new HttpError(409, '데모 모드에서는 답장을 보낼 수 없습니다.');
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) throw new HttpError(400, '답장 내용(prompt)이 필요합니다.');
    if (prompt.length > MAX_PROMPT) throw new HttpError(400, `답장은 ${MAX_PROMPT}자 이하여야 합니다.`);
    const model = body.model || null;
    if (model !== null && typeof model !== 'string') throw new HttpError(400, 'model은 문자열이어야 합니다.');
    // 대화 창에서 말해도 바로 처리한다. 이 대화에서 내역을 지우라는 말은 이 업무도 끝내라는 뜻이다
    if (historyClearIntent(prompt)) { closeTaskOf(id); return { historyCleared: true, ...clearHistory() }; }
    if (taskCloseIntent(prompt)) return closeTaskOf(id);
    const reply = { prompt, model, engine: body.engine || null, effort: body.effort || null };
    // 묶음으로 접수된 건의 답장·재개는 순번 실행기를 거친다. 다른 건이 진행 중이면 원래 순번으로 재개를 예약한다
    const origin = runner.list().find((r) => r.id === id);
    const sequenced = origin ? await callRunner(() => sequencer.reply(origin.rootId || origin.id, id, reply), '답장을 보내지 못했습니다.') : null;
    if (sequenced?.queued) { scheduleBroadcast(); return { resumeQueued: true, item: sequenced.item, ahead: sequenced.ahead || null }; }
    const run = sequenced?.run || await callRunner(() => runner.reply(id, reply), '답장을 보내지 못했습니다.');
    scheduleBroadcast();
    return run;
  }

  // 대조함 한 건에 그 발송이 속한 업무를 붙인다(실행 기록 파일 이름 앞부분 = 대화 id의 해시)
  function reconcileView(entry) {
    const latest = runner ? runner.list().filter((r) => !r.phase && scopeKey(r.rootId || r.id) === entry.scope).at(-1) : null;
    const rootId = latest ? latest.rootId || latest.id : null;
    return { ...entry, run: latest?.id || null, root: rootId, task: latest?.task || null, request: latest?.request || null,
      item: rootId && sequencer ? sequencer.itemOfRun(rootId) : null, busy: latest ? ['running', 'queued'].includes(latest.status) : false };
  }

  // 대기시간 누적 알림: "실행 자리 대기" 구간이 기준을 넘긴 건을 구간마다 한 번만 알린다(건의 wait-alert 사건으로 중복을 막는다).
  // 알림은 순번·실행 상태를 바꾸지 않는다. 기준이 없으면 아무것도 하지 않는다(시간은 사건 기록으로 계산된다)
  function checkWaitAlerts() {
    if (!batches || !(waitAlertMinutes > 0)) return [];
    const due = waitAlerts(batches.list(), waitAlertMinutes * 60000, scheduleNow());
    for (const alert of due) {
      batches.patch(alert.item, () => {}, { type: 'wait-alert', since: alert.since });
      const ahead = sequencer.waitingOn(alert.item);
      appendEvent(root, { engine: 'claude', session: 'office-server', instance: 'office-server', kind: 'flow.notice',
        summary: redact(`오래 대기 중: ${alert.title} · 실행 자리 대기 ${Math.round(alert.waitedMs / 60000)}분${ahead?.title ? ` · 앞선 업무는 ${ahead.title}` : ''}`) });
    }
    if (due.length) scheduleBroadcast();
    return due;
  }

  // 실행이 생기자마자 건에 연결한다. 업무의 첫 AI 호출이 묶음 예산 문을 지날 때 어느 묶음인지 알아야 한다
  function linkRun(item, run) {
    try { batches.patch(item.id, (i) => { i.run = run.rootId || run.id; if (run.task) i.task = run.task; }); }
    catch (error) { warn(`실행을 접수 건에 연결하지 못했습니다(${item.id})`, error); }
  }

  // 순번 실행기가 차례가 온 건을 시작할 때 부른다. 의도 판별은 여기서 한 번만 하고 결과를 건에 남긴다(재시도·재시작 때 다시 묻지 않는다).
  // 묶음의 건은 항상 유한한 새 업무다. 예약·상시 감시·일시정지 같은 지시는 지시창에서 한다
  async function startBatchItem(item, batch, control = null) {
    // 예약 회차·감시 후속 업무: 접수할 때 정해 둔 인자 그대로 시작한다(예전에도 판별 없이 시작하던 실행이다)
    if (item.start) { const run = runner.start({ ...item.start, prompt: item.prompt }); linkRun(item, run); scheduleBroadcast(); return { run }; }
    const prompt = itemPrompt(item, batch);
    await toolProbe;
    let intent = item.intent || null;
    if (!intent) {
      const judged = await judgeCommand(prompt, { judge: judgeFor({ item: item.id }), now: scheduleNow(), staff: quickCandidates(loadOrg(root)), active: [], recipes: recipeChoices(root) });
      intent = { actions: judged.actions || [], delegated: judged.delegated === true, outputDir: judged.outputDir || null, source: judged.source, quick: judged.quick === true,
        quickEdit: judged.quickEdit === true, quickEditFile: judged.quickEditFile || '', quickAgent: judged.quickAgent || '', recipe: judged.recipe || '' };
    }
    if (intent.outputDir) { try { customOutputDirectory(root, intent.outputDir); } catch (err) { throw new Error(`저장 위치를 쓸 수 없습니다: ${err.message}`); } }
    // 판별을 기다리는 사이 일시정지가 들어왔으면 실행을 만들지 않는다(판별 결과는 건에 남겨 재개 때 다시 묻지 않는다)
    if (control?.aborted?.()) { batches.patch(item.id, (i) => { i.intent = intent; }); throw Object.assign(new Error('일시정지 요청으로 시작하지 않았습니다. "이어서 해줘"라고 하면 진행합니다.'), { paused: true }); }
    // 지시창에서 온 단건은 예전처럼 지시문을 그대로 보여 주고 지시창의 모델 설정을 쓴다
    const options = item.options || {};
    const run = runner.start({ prompt, continuous: false, intent, model: options.model || null, engine: options.engine || null, effort: options.effort || null,
      // 팀 지정·앞 업무 이어받기처럼 지시문 뒤에 안내를 덧붙인 건은 대표가 적은 말만 보여 준다
      ...(item.source === 'command' ? (item.to || item.after ? { display: item.prompt } : {}) : { display: item.title }) });
    linkRun(item, run);
    scheduleBroadcast();
    return { run, intent };
  }

  // 답을 기다리는 업무를 결과 없이 끝낸다. 내역 초기화로 지울 수 있게 되고, 이미 쓴 산출물은 그대로 둔다
  function closeTaskOf(id) {
    const run = runner.list().find((r) => r.id === id);
    if (!run) throw new HttpError(404, `실행을 찾을 수 없습니다: ${id}`);
    if (runner.list().some((r) => (r.rootId || r.id) === (run.rootId || run.id) && ['running', 'queued'].includes(r.status))) throw new HttpError(409, '진행 중인 업무는 먼저 중지해 주세요.');
    if (run.task) {
      runner.clearNeedsReply(run.task);
      updateTask(root, run.task, (task) => { if (task.status === 'done') return false; task.status = 'closed'; task.updated = new Date().toISOString(); return true; });
    }
    // 묶음으로 접수된 건이면 취소로 적는다(끝낸 업무를 순번 실행기가 다시 깨우지 않게)
    const batchItem = sequencer.itemOfRun(run.rootId || run.id);
    if (batchItem) { try { sequencer.cancel(batchItem); } catch { /* 이미 완료된 건은 그대로 둔다 */ } }
    loadTasks(); scheduleBroadcast();
    return { taskClosed: true, task: run.task || null };
  }

  async function stopRun(id) {
    if (!runner) throw new HttpError(404, `실행을 찾을 수 없습니다: ${id}`);
    const run = await callRunner(() => runner.stop(id), '작업을 중지하지 못했습니다.');
    scheduleBroadcast();
    return run;
  }

  // codex-review.mjs 실행은 runner.startReview가 맡는다(runs에 engine codex로 등록, 로그·중지 공통).
  async function startReview(body) {
    if (!runner) throw new HttpError(409, '데모 모드에서는 검증을 실행할 수 없습니다.');
    const abs = resolveReviewTarget(root, body.target);
    const target = abs.slice(root.length + 1).split(sep).join('/');
    let reviewers = body.reviewers ?? 'all';
    if (Array.isArray(reviewers)) reviewers = reviewers.join(',');
    if (typeof reviewers !== 'string' || !/^(all|[a-z][a-z0-9-]{1,47}(,[a-z][a-z0-9-]{1,47})*)$/.test(reviewers)) {
      throw new HttpError(400, "reviewers는 검토자 id 목록 또는 'all'이어야 합니다.");
    }
    if (!existsSync(join(program, 'scripts', 'codex-review.mjs'))) throw new HttpError(404, 'scripts/codex-review.mjs가 없습니다.');
    const taskId = target.slice('outputs/'.length);
    const task = /^\d{4}-\d{2}-\d{2}\/[A-Za-z0-9._-]+$/.test(taskId) ? taskId : undefined;
    const run = await callRunner(() => runner.startReview({ target, reviewers, task }), '검증을 시작하지 못했습니다.');
    scheduleBroadcast();
    return run;
  }

  // ---- 사용자 확인(승인·반려) ----
  function serverEvent(kind, task, summary, extra = {}) {
    // 사용자 행동이라 agent를 붙이지 않는다(상태 리듀서가 직원으로 세지 않게)
    appendEvent(root, { engine: 'claude', session: 'office-server', instance: 'office-server', kind, task, ...(summary ? { summary: redact(summary) } : {}), ...extra });
  }

  function reviewTask(id) {
    if (!id) throw new HttpError(400, '업무 id 형식이 올바르지 않습니다(예: 2026-10-29/slug).');
    const task = loadTaskList(root).find((t) => t && t.id === id);
    if (!task) throw new HttpError(404, `업무를 찾을 수 없습니다: ${id}`);
    if (task.status !== 'review') throw new HttpError(409, `사용자 확인 대기 상태인 업무만 처리할 수 있습니다(현재: ${task.status ?? '알 수 없음'}).`);
    return task;
  }

  function approveTask(id) {
    if (demo) throw new HttpError(409, '데모 모드에서는 승인할 수 없습니다.');
    const task = reviewTask(id);
    const now = new Date().toISOString();
    const updated = updateTask(root, id, (t) => {
      if (t.status !== 'review') return false;
      t.status = 'done';
      t.updated = now;
      t.approvedAt = now;
      return true;
    });
    if (!updated || updated.status !== 'done') throw new HttpError(409, '업무 상태가 바뀌어 승인하지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    // 비서실장이 deliver 답변을 질문으로 끝냈어도 승인했으면 더 답할 필요가 없다
    try { runner?.clearNeedsReply(id, sessionsForTask(id)); } catch (err) { warn('답변 필요 표시를 끄지 못했습니다', err); }
    serverEvent('flow.user_approve', id, '사용자 승인');
    serverEvent('task.update', id, `${task.title ?? id}: review → done`, { status: 'done' });
    loadTasks();
    scheduleBroadcast();
    return { ok: true, task: updated };
  }

  function seeResult(id) {
    if (demo) throw new HttpError(409, '데모에서는 완료 알림을 변경할 수 없습니다.');
    const task = loadTaskList(root).find((task) => task.id === id);
    if (!task) throw new HttpError(404, '업무를 찾을 수 없습니다.');
    if (task.status !== 'done') throw new HttpError(409, '완료된 업무의 결과만 확인할 수 있습니다.');
    updateTask(root, id, (task) => { if (task.resultSeenAt) return false; task.resultSeenAt = new Date().toISOString(); return true; });
    loadTasks(); scheduleBroadcast();
    return { ok: true };
  }

  function clearHistory() {
    if (!runner || demo) throw new HttpError(409, '데모에서는 실행 내역을 초기화할 수 없습니다.');
    schedules?.list(); // 종료 실행이 정리되기 전에 예약의 최근 결과를 보존한다.
    const cleared = runner.clearHistory();
    const archived = new Set(cleared.taskIds);
    const waiting = runner.list().filter((run) => !run.phase && run.needsReply).length;
    const list = loadTaskList(root), now = new Date().toISOString();
    for (const task of list) if (archived.has(task.id)) { task.historyArchivedAt = now; task.resultSeenAt ||= now; }
    saveTasks(root, list);
    const sessions = readJsonSafe(join(officePath, 'sessions.json'), {});
    for (const [session, id] of Object.entries(sessions)) if (archived.has(id)) delete sessions[session];
    writePrivate(join(officePath, 'sessions.json'), sessions);
    // 활성 프로세스도 쓰는 이벤트 파일은 덮어쓰지 않고 표시 기준 시각을 저장한다.
    writePrivate(join(officePath, 'history.json'), { clearedAt: now });
    let removedBatches = 0;
    for (const batch of batches?.list() || []) {
      if (!batch.items.every((item) => ['done', 'canceled', 'failed', 'stopped'].includes(item.status))) continue;
      // 실행 기록이 아직 남아 있는 건(답을 기다리는 대화 등)이 있으면 남긴다
      if (batch.items.some((item) => item.run && runner.list().some((run) => (run.rootId || run.id) === item.run))) continue;
      try { if (batches.remove(batch.id)) removedBatches++; } catch (error) { warn('끝난 접수 묶음을 지우지 못했습니다', error); }
    }
    loadTasks(); scheduleBroadcast();
    return { ok: true, removedRuns: cleared.runIds.length, removedTasks: cleared.taskIds.length, keptWaiting: waiting, removedBatches };
  }

  // 대화 하나를 목록에서 지운다(답을 기다리거나 실패·중지로 남은 건을 대표가 직접 치운다). 업무는 끝낸 것으로 적고 산출물 파일은 남긴다
  function deleteConversation(id) {
    if (!runner || demo) throw new HttpError(409, '데모에서는 대화를 삭제할 수 없습니다.');
    const run = runner.list().find((r) => r.id === id);
    if (!run) throw new HttpError(404, `실행을 찾을 수 없습니다: ${id}`);
    const rootId = run.rootId || run.id;
    schedules?.list(); // 실행이 지워지기 전에 예약의 최근 결과를 보존한다.
    const removed = runner.removeConversation(id);
    // 묶음으로 접수된 건이면 취소로 적는다(순번 실행기가 다시 깨우지 않게). 묶음의 건이 모두 끝났고 남은 실행 기록이 없으면 묶음도 지운다
    const batchItem = sequencer.itemOfRun(rootId);
    if (batchItem) { try { sequencer.cancel(batchItem); } catch { /* 이미 끝난 건은 그대로 둔다 */ } }
    for (const batch of batches?.list() || []) {
      if (!batch.items.some((item) => item.run === rootId)) continue;
      if (!batch.items.every((item) => ['done', 'canceled', 'failed', 'stopped'].includes(item.status))) continue;
      if (batch.items.some((item) => item.run && runner.list().some((r) => (r.rootId || r.id) === item.run))) continue;
      try { batches.remove(batch.id); } catch (error) { warn('끝난 접수 묶음을 지우지 못했습니다', error); }
    }
    // 지운 대화에만 딸린 업무는 끝낸 것으로 적고 목록에서 내린다(다른 대화가 아직 쓰는 업무는 그대로 둔다)
    const gone = new Set(removed.taskIds.filter((task) => !runner.list().some((r) => r.task === task)));
    if (gone.size) {
      const list = loadTaskList(root), now = new Date().toISOString();
      for (const task of list) if (gone.has(task.id)) { if (task.status !== 'done') task.status = 'closed'; task.updated = now; task.historyArchivedAt = now; task.resultSeenAt ||= now; }
      saveTasks(root, list);
      const sessions = readJsonSafe(join(officePath, 'sessions.json'), {});
      for (const [session, task] of Object.entries(sessions)) if (gone.has(task)) delete sessions[session];
      writePrivate(join(officePath, 'sessions.json'), sessions);
    }
    loadTasks(); scheduleBroadcast();
    return { ok: true, removedRuns: removed.runIds.length, removedTasks: gone.size };
  }

  // 그 업무에 연결된 세션(.office/sessions.json: 세션 → 업무)
  function sessionsForTask(id) {
    const map = readJsonSafe(join(officePath, 'sessions.json'), {});
    return map && typeof map === 'object' ? Object.keys(map).filter((s) => map[s] === id) : [];
  }

  function rejectPrompt(task, feedback, direct) {
    const lines = [
      `[사용자 반려] 업무 ${task.id} ('${redact(task.title ?? task.id, 80)}') 결과를 사용자가 반려했습니다.`,
      '',
      '피드백:',
      feedback,
      '',
    ];
    if (direct) {
      lines.push(`피드백을 반영해 수정하고 결과를 outputs/${task.id}/ 에 다시 저장하세요.`);
    } else {
      lines.push(
        `산출물 폴더: outputs/${task.id}/ (brief.md·plan.json·report.md 참고)`,
        '피드백의 원인이 된 단계의 담당 부서에 재배정하세요(비서실장은 직접 실무를 하지 않습니다).',
        `수정이 끝나면 다시 검토하고 \`node scripts/office.mjs flow ${task.id} deliver\`로 사용자 확인을 요청하세요.`,
      );
    }
    return lines.join('\n');
  }

  // 반려: 그 업무의 실행(비서실장 또는 직접 지시 직원)에 이어서 답하기로 피드백을 전달한다. 세션이 없으면 새 비서실장 실행
  async function rejectTask(id, body) {
    if (!runner) throw new HttpError(409, '데모 모드에서는 반려할 수 없습니다.');
    const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
    if (!feedback) throw new HttpError(400, '반려 사유(feedback)를 입력해 주세요.');
    if (feedback.length > MAX_PROMPT) throw new HttpError(400, `반려 사유는 ${MAX_PROMPT}자 이하여야 합니다.`);
    const task = reviewTask(id);
    const prev = runner.latestForTask(id, sessionsForTask(id));
    const direct = Boolean(task.run && task.agent);
    const prompt = rejectPrompt(task, feedback, direct || Boolean(prev?.agentId));
    // 실행 목록·대화 스레드에는 시스템 프롬프트 대신 대표의 피드백을 보여준다(프롬프트 원문은 stdin으로만 전달)
    const display = `사용자 반려: ${feedback}`;
    let run;
    let mode;
    if (prev && prev.canReply) {
      run = await callRunner(() => runner.reply(prev.id, { prompt, task: id, display }), '반려 내용을 전달하지 못했습니다.');
      mode = 'reply';
    } else {
      if (prev && (prev.status === 'running' || prev.status === 'queued')) throw new HttpError(409, '이전 실행이 끝난 뒤 반려할 수 있습니다.');
      run = await callRunner(() => runner.start({ prompt, task: id, display }), '반려 내용을 전달하지 못했습니다.');
      mode = 'new';
    }
    const now = new Date().toISOString();
    const updated = updateTask(root, id, (t) => {
      t.status = 'active';
      t.updated = now;
      t.userRejects = (Number(t.userRejects) || 0) + 1;
      return true;
    });
    serverEvent('flow.user_reject', id, feedback);
    serverEvent('task.update', id, `${task.title ?? id}: review → active (사용자 반려)`, { status: 'active' });
    loadTasks();
    scheduleBroadcast();
    return { ok: true, task: updated, run, mode };
  }

  // ---- 산출물(outputs/) ----
  const outputsBase = resolve(root, 'outputs');
  const outsideOutputs = () => new HttpError(400, '산출물 폴더(outputs/) 안의 경로만 열 수 있습니다.');

  // outputs 기준 상대경로 → 실제 경로. 글자 경로와 실제 경로(realpath, 심볼릭 링크 해석) 모두 outputs 안이어야 한다
  function resolveOutput(p, kind) {
    if (typeof p !== 'string' || !p.trim() || p.includes('\0')) throw new HttpError(400, 'path(산출물 경로)가 필요합니다.');
    if (p.startsWith('@final/')) {
      const parts = p.split('/');
      try { return resolveFinalOutput(root, parts.slice(1, 3).join('/'), parts.slice(3).join('/')); }
      catch { throw new HttpError(404, '등록된 최종 전달 파일을 찾을 수 없습니다.'); }
    }
    const cleaned = p.replace(/^outputs[\\/]/, '');
    const abs = resolve(outputsBase, cleaned);
    if (!insideRel(outputsBase, abs)) throw outsideOutputs();
    if (!existsSync(abs)) throw new HttpError(404, `산출물이 없습니다: ${cleaned}`);
    let real;
    let baseReal;
    try {
      real = realpathSync(abs);
      baseReal = realpathSync(outputsBase);
    } catch {
      throw new HttpError(404, `산출물이 없습니다: ${cleaned}`);
    }
    const rel = insideRel(baseReal, real);
    if (!rel) throw outsideOutputs();
    const st = statSync(real);
    if (kind === 'file' && !st.isFile()) throw new HttpError(400, `파일이 아닙니다: ${cleaned}`);
    if (kind === 'dir' && !st.isDirectory()) throw new HttpError(404, `업무 폴더가 없습니다: ${cleaned}`);
    return { real, baseReal, rel: rel.split(sep).join('/'), size: st.size, mtime: st.mtime.toISOString() };
  }

  function verdictOf(file) {
    try {
      const fd = openSync(file, 'r');
      try {
        const buf = Buffer.alloc(300);
        const n = readSync(fd, buf, 0, buf.length, 0);
        const m = buf.subarray(0, n).toString('utf8').match(/VERDICT:\s*(PASS|FIX|BLOCK)/i);
        return m ? m[1].toUpperCase() : null;
      } finally {
        closeSync(fd);
      }
    } catch {
      return null;
    }
  }

  function fileGroup(rel) {
    const [head, ...rest] = rel.split('/');
    if (!rest.length) {
      return { 'report.md': 'report', 'meeting.md': 'meeting', 'plan.json': 'plan', 'brief.md': 'brief', 'review-notes.md': 'review-notes' }[head] ?? 'other';
    }
    return head === 'reviews' ? 'reviews' : head;
  }

  function listOutputs() {
    // 이전 버전에서 검토·전달을 마친 업무도 원본을 옮기거나 지우지 않고 정리한다.
    let finals = finalOutputs(root);
    for (const task of tasks.filter((t) => ['review', 'done'].includes(t.status) && !finals[t.id])) {
      const dir = join(outputsBase, task.id);
      if (!existsSync(join(dir, 'report.md'))) continue;
      try { collectFinalOutputs(root, { task: task.id, title: task.title, plan: readJsonSafe(join(dir, 'plan.json'), {}) }); }
      catch { /* 옛 업무에 산출물이 없으면 완료된 최종본으로 표시하지 않는다. */ }
    }
    finals = finalOutputs(root);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const out = [];
    let baseReal;
    try {
      baseReal = realpathSync(outputsBase);
    } catch {
      return { outputs: [] };
    }
    let dates = [];
    try {
      dates = readdirSync(baseReal, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name)).map((d) => d.name);
    } catch { /* 폴더 없음 */ }
    for (const date of dates.sort().reverse()) {
      let slugs = [];
      try {
        slugs = readdirSync(join(baseReal, date), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch { continue; }
      for (const slug of slugs.sort()) {
        const id = `${date}/${slug}`;
        if (!isTaskId(id)) continue;
        const dir = join(baseReal, date, slug);
        const files = walkOutputFiles(dir, baseReal);
        const reviews = files.filter((f) => f.rel.startsWith('reviews/') && f.name.endsWith('.md'));
        const verdicts = {};
        for (const r of reviews) verdicts[r.name.replace(/\.md$/, '')] = verdictOf(join(dir, ...r.rel.split('/'))) ?? 'FIX';
        const t = byId.get(id);
        const depts = [...new Set(files.map((f) => f.rel.split('/')).filter((p) => p.length > 1 && p[0] !== 'reviews').map((p) => p[0]))];
        out.push({
          id,
          date,
          slug,
          title: t?.title ?? slug,
          status: t?.status ?? null,
          quick: t?.quick === true,
          hasReport: files.some((f) => f.rel === 'report.md'),
          hasMeeting: files.some((f) => f.rel === 'meeting.md'),
          hasPlan: files.some((f) => f.rel === 'plan.json'),
          verdicts,
          depts,
          fileCount: files.length,
          finalOutput: Boolean(finals[id]),
          updated: files.reduce((m, f) => (f.mtime > m ? f.mtime : m), t?.updated ?? t?.created ?? ''),
          run: t?.run ?? null,
          agent: t?.agent ?? null,
        });
      }
    }
    return { outputs: out };
  }

  function outputFiles(id) {
    if (!id) throw new HttpError(400, '업무 id 형식이 올바르지 않습니다(예: 2026-10-29/slug).');
    // 데모 업무(시뮬레이터 이벤트에만 있다)는 산출물 폴더가 없다. 사용자 확인 모달이 404로 콘솔 오류를 내지 않게 빈 목록을 준다
    if (demo && isTaskId(id) && !existsSync(join(outputsBase, ...id.split('/')))) {
      return { task: { id, title: id.split('/')[1], status: null }, dir: `outputs/${id}/`, files: [], truncated: false, demo: true };
    }
    const dir = resolveOutput(id, 'dir');
    const files = walkOutputFiles(dir.real, dir.baseReal);
    const t = tasks.find((x) => x.id === id);
    let final = null;
    try {
      const { record } = resolveFinalOutput(root, id);
      final = { directory: record.directory, updated: record.updated, files: record.files.map((file) => ({
        path: `@final/${id}/${file.rel}`, name: file.rel.split('/').at(-1), rel: file.rel,
        size: file.size, kind: outputKind(file.rel),
      })) };
    } catch { /* 최종 검토 전 또는 사용자가 저장 폴더를 제거한 경우 */ }
    return {
      task: { id, title: t?.title ?? id.split('/')[1], status: t?.status ?? null },
      dir: `outputs/${id}/`,
      final,
      files: files.map((f) => ({
        path: `${id}/${f.rel}`,
        name: f.name,
        dir: f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '',
        group: fileGroup(f.rel),
        size: f.size,
        mtime: f.mtime,
        kind: outputKind(f.name),
      })),
      truncated: files.length >= MAX_OUTPUT_FILES,
    };
  }

  // 텍스트류는 text/plain 미리보기, html은 CSP sandbox 미리보기(as=text면 소스), 그 밖·download=1은 첨부 다운로드
  function sendOutputFile(res, url) {
    const info = resolveOutput(url.searchParams.get('path'), 'file');
    const name = info.rel.split('/').at(-1);
    const kind = outputKind(name);
    const download = ['1', 'true'].includes(url.searchParams.get('download') ?? '') || kind === 'binary';
    if (download) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': attachmentHeader(name),
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
      });
      const stream = createReadStream(info.real);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return undefined;
    }
    if (info.size > PREVIEW_LIMIT) throw new HttpError(413, `미리보기는 ${PREVIEW_LIMIT / (1024 * 1024)}MB 이하 파일만 됩니다. 다운로드해 주세요.`);
    const data = readFileSync(info.real);
    const headers = { 'Cache-Control': 'no-store', 'X-Output-Kind': kind };
    if (kind === 'html' && url.searchParams.get('as') !== 'text') {
      headers['Content-Type'] = 'text/html; charset=utf-8';
      headers['Content-Security-Policy'] = HTML_PREVIEW_CSP;
    } else {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
    }
    res.writeHead(200, headers);
    return res.end(data);
  }

  // 회사 설정의 작업 공간 정보(경로는 토큰이 있는 요청에만)
  function workspaceInfo() {
    return { path: root, source: workspaceSource, label: WORKSPACE_SOURCE_LABEL[workspaceSource] ?? '', compat, legacyPending };
  }

  function openWorkspaceFolder() {
    try {
      openFolder(root);
    } catch (err) {
      throw new HttpError(500, `폴더를 열지 못했습니다: ${err.message}`);
    }
    return { ok: true };
  }

  function openOutputFolder(id, { final = false } = {}) {
    if (!id) throw new HttpError(400, '업무 id 형식이 올바르지 않습니다(예: 2026-10-29/slug).');
    let dir;
    try { dir = final ? resolveFinalOutput(root, id) : resolveOutput(id, 'dir'); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(404, error.message); }
    try {
      openFolder(dir.real);
    } catch (err) {
      throw new HttpError(500, `폴더를 열지 못했습니다: ${err.message}`);
    }
    return { ok: true, path: final ? dir.record.directory : `outputs/${id}/` };
  }

  function runLog(id) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new HttpError(404, `실행 로그가 없습니다: ${id}`);
    const file = join(officePath, 'runs', `${id}.log`);
    if (!existsSync(file)) throw new HttpError(404, `실행 로그가 없습니다: ${id}`);
    return readTail(file, LOG_TAIL_BYTES);
  }

  // ---- 정적 파일 ----
  async function finishNaverApi(url, res) {
    let ok = true, message = '공식 API 연결을 마쳤습니다. 이 창을 닫고 대시보드로 돌아가세요.';
    try { await cafeApi.finish({ state: url.searchParams.get('state'), code: url.searchParams.get('code'), error: url.searchParams.get('error') }); }
    catch (err) { ok = false; message = err.code === 'NAVER_API' ? err.message : '공식 API 연결을 마치지 못했습니다. 계정 연결에서 다시 시도해 주세요.'; }
    scheduleBroadcast();
    const page = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>네이버 공식 API 연결</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.6"><h1 style="font-size:1.2rem">${ok ? '연결 완료' : '연결 실패'}</h1><p>${message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p></body></html>`;
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
    res.end(page);
  }

  async function serveStatic(pathname, res) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(404, '파일을 찾을 수 없습니다.');
    }
    if (decoded.includes('\0')) throw new HttpError(404, '파일을 찾을 수 없습니다.');
    if (decoded.endsWith('/')) decoded += 'index.html';
    const file = resolve(publicDir, '.' + decoded);
    if (!file.startsWith(publicDir + sep)) throw new HttpError(404, '파일을 찾을 수 없습니다.');
    let data;
    try {
      if (!statSync(file).isFile()) throw new Error('not file');
      data = await readFile(file);
    } catch {
      throw new HttpError(404, '파일을 찾을 수 없습니다.');
    }
    const ext = extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] ?? 'application/octet-stream' };
    if (ext === '.html') {
      data = Buffer.from(data.toString('utf8').replaceAll('__OFFICE_TOKEN__', token));
      headers['Cache-Control'] = 'no-store';
      headers['Content-Security-Policy'] = DASHBOARD_CSP;
    } else {
      headers['Cache-Control'] = 'no-cache';
    }
    // 글로 된 화면 파일(HTML·JS·CSS·JSON·SVG)만 압축한다
    const zipped = ['.html', '.js', '.mjs', '.css', '.json', '.svg'].includes(ext) ? packed(res, data) : null;
    if (zipped) { headers['Content-Encoding'] = 'gzip'; headers.Vary = 'Accept-Encoding'; }
    res.writeHead(200, headers);
    res.end(zipped || data);
  }

  function openStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: state\ndata: ${JSON.stringify(currentState())}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
  }

  // ---- 라우팅 ----
  let hosts = new Set();
  let origins = new Set();

  function checkToken(req) {
    if (!tokenMatches(req.headers['x-office-token'], token)) throw new HttpError(403, '인증 토큰이 없거나 올바르지 않습니다. 대시보드를 새로고침하세요.');
  }

  // 원격 바인딩 인증. 처리를 끝냈으면(리디렉션) true를 반환한다
  function authorizeRemote(req, res, url) {
    if (tokenMatches(parseCookies(req.headers.cookie)[AUTH_COOKIE], token)) return false;
    const key = url.searchParams.get('key');
    if (key !== null && req.method === 'GET' && url.pathname.split('/')[1] !== 'api' && tokenMatches(key, token)) {
      // 키를 쿠키로 바꾸고, 주소창·기록에 키가 남지 않게 키 없는 주소로 보낸다
      url.searchParams.delete('key');
      res.writeHead(302, {
        'Set-Cookie': `${AUTH_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
        Location: (url.pathname.startsWith('//') ? '/' : url.pathname) + url.search,
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }
    throw new HttpError(401, '원격 접속 인증이 필요합니다. 서버를 띄운 터미널에 출력된 접속 주소(?key=…)로 열어 주세요.');
  }

  function checkMutation(req) {
    checkToken(req);
    const origin = String(req.headers.origin ?? '').toLowerCase();
    if (!origins.has(origin)) throw new HttpError(403, '허용되지 않은 출처(Origin)의 요청입니다.');
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new HttpError(415, 'Content-Type은 application/json이어야 합니다.');
  }

  async function route(req, res) {
    const hostHeader = String(req.headers.host ?? '').toLowerCase();
    if (!hosts.has(hostHeader)) throw new HttpError(403, '허용되지 않은 Host 헤더입니다.');
    const url = new URL(req.url, 'http://localhost');
    if (remote && authorizeRemote(req, res, url)) return undefined;
    const parts = url.pathname.split('/').filter(Boolean).map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
    const method = req.method;

    if (parts[0] !== 'api') {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, '허용되지 않은 메서드입니다.');
      // 네이버 로그인 동의를 마친 브라우저가 돌아오는 주소. 한 번 쓰는 state로 이 대시보드가 시작한 요청인지 확인한다
      const naverApp = demo ? null : naverApiApp(root);
      if (naverApp && url.pathname === new URL(naverApp.callback).pathname) return finishNaverApi(url, res);
      return serveStatic(url.pathname, res);
    }

    if (method === 'GET') {
      if (parts.length === 2 && parts[1] === 'state') return sendJson(res, 200, currentState());
      if (parts.length === 2 && parts[1] === 'stream') return openStream(req, res);
      // 회사 규칙·지침 미리보기·실행 로그는 원문이 들어 있어 토큰을 요구한다(같은 기기의 다른 사용자·프로세스 차단)
      if (parts.length === 2 && parts[1] === 'company') {
        checkToken(req);
        return sendJson(res, 200, { rules: loadCompanyRules(root), settings: loadSettings(root), workspace: workspaceInfo(), finalOutputs: finalOutputSettings(root) });
      }
      if (parts.length === 2 && parts[1] === 'connections') {
        checkToken(req);
        return sendJson(res, 200, { connections: demo ? [] : browserWork.connections(), naverApiConfigured: !demo && cafeApi.configured(), providers: [...Object.entries(CONNECTION_PROVIDERS).map(([id, p]) => ({ id, name: p.name, services: p.services })), { id: CUSTOM_PROVIDER, name: CUSTOM_PROVIDER_INFO.name, services: [], custom: true }] });
      }
      // 계정 점검 결과(마지막으로 확인한 상태). 읽기만 하고 점검을 새로 돌리지 않는다
      if (parts.length === 2 && parts[1] === 'accounts') {
        checkToken(req);
        return sendJson(res, 200, accountCheck ? accountCheck.report() : { checkedAt: null, checking: false, items: [], problems: 0, unknown: 0, ok: 0 });
      }
      if (parts.length === 2 && parts[1] === 'schedules') {
        checkToken(req);
        return sendJson(res, 200, { schedules: schedules?.list({ full: true }) || [], recipes: demo ? [] : recipeKinds(root),
          // 가이드 → 고정 절차(예약 화면이 "어느 업무에 묶였는지"를 보여 주고, 가이드에서 고른 예약을 그 절차에 묶는 데 쓴다)
          guideRecipes: demo ? {} : Object.fromEntries(loadGuides(root).guides.filter((g) => g.recipe).map((g) => [g.id, g.recipe])) });
      }
      // 현황판: 도구가 보관함/현황판/에 올린 "지금 챙길 것" 목록. 파일만 읽는다(AI 호출·외부 전송 0회)
      if (parts.length === 2 && parts[1] === 'board') {
        checkToken(req);
        return sendJson(res, 200, demo ? { manager: '', managers: [], panels: [], acks: {}, problems: [] } : loadBoard(root));
      }
      // 현황판 매출: 도구가 올린 일·월 매출 표(숫자만). 파일만 읽는다
      if (parts.length === 3 && parts[1] === 'board' && parts[2] === 'sales') {
        checkToken(req);
        return sendJson(res, 200, demo ? { updatedAt: '', today: '', source: '', error: null, notes: [], days: [], months: [] } : loadSales(root));
      }
      // 현황판 추진 과제: 배너 비교·운영 효율·섭외/면접·프로필 점검·고민 주제·기록장. 이 PC의 파일만 읽는다
      if (parts.length === 3 && parts[1] === 'board' && parts[2] === 'projects') {
        checkToken(req);
        return sendJson(res, 200, demo ? { demo: true } : loadProjects(root, { works: projectWorks(), kinds: projectKinds() }));
      }
      // 현황판 상담사: 도구가 올린 담당 상담사의 실적·주별 기록에 지금의 챙길 것·광고 확정 기록을 붙인다. 파일만 읽는다
      if (parts.length === 3 && parts[1] === 'board' && parts[2] === 'counselors') {
        checkToken(req);
        return sendJson(res, 200, demo ? { updatedAt: '', source: '', manager: '', periods: { week: '', prevWeek: '', month: '', prevMonth: '' }, error: null, notes: [], counselors: [], gone: [] } : loadCounselors(root));
      }
      // 업무 가이드: 작업 공간 org/guides.json의 예시 카드와 누락 점검. 파일만 읽는다(AI 호출·외부 전송 0회).
      // 화면용 목록에는 직원·절차 연결을 싣지 않고, 점검(coverage)에만 직원 이름·절차 id가 나온다
      if (parts.length === 2 && parts[1] === 'guides') {
        checkToken(req);
        const loaded = loadGuides(root);
        let roster = [], departments = [];
        try { const org = loadOrg(root); roster = org.roster || []; departments = org.departments || []; } catch { /* 조직을 읽지 못하면 연결 점검만 빠진다 */ }
        return sendJson(res, 200, { guides: publicGuides(loaded.guides, { roster, departments }), teams: publicTeams(loaded.teams, { departments }), exists: loaded.exists, problems: loaded.problems,
          coverage: { ...guideCoverage(loaded.guides, { roster, recipes: recipeChoices(root) }), ...teamCoverage(loaded.teams, { departments }) } });
      }
      // 발송 결과 대조함: 결과가 불확실한 발송과 그 업무. 기록만 읽는다(외부 발송 0회, AI 호출 0회). ?all=1이면 결정 이력이 있는 지난 건도 준다
      if (parts.length === 2 && parts[1] === 'reconcile') {
        checkToken(req);
        return sendJson(res, 200, { items: reconcile.list({ all: ['1', 'true'].includes(url.searchParams.get('all') ?? '') }).map(reconcileView) });
      }
      // 묶음 보고(건별 상태·결과 한 줄·산출물 또는 미처리 사유·다음 행동)와 처리 이력 CSV. 저장된 정보로만 만든다(AI 호출 0회)
      if (parts[1] === 'batches' && parts.length === 4 && ['report', 'history.csv'].includes(parts[3])) {
        checkToken(req);
        const batch = batches && BATCH_ID.test(parts[2]) ? batches.get(parts[2]) : null;
        if (!batch) throw new HttpError(404, '접수된 묶음을 찾을 수 없습니다.');
        if (parts[3] === 'report') {
          const card = reportCards.get(batch.id);
          return sendJson(res, 200, { ...reportOf(batch), card: card ? { settledAt: card.settledAt, updatedAt: card.updatedAt, revisions: card.revisions } : null, saveFailed: reportCards.failed(batch.id) });
        }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${batch.id}-history.csv"` });
        return res.end(historyCsv(batch, { usageOf: usageOfItems, now: scheduleNow() }));
      }
      // 묶음 접수 조회: 요청 원문이 들어 있어 토큰을 요구한다. 조회는 상태를 바꾸지 않고 AI를 부르지 않는다
      if (parts[1] === 'batches' && (parts.length === 2 || parts.length === 3)) {
        checkToken(req);
        if (!batches) return parts.length === 2 ? sendJson(res, 200, { batches: [] }) : (() => { throw new HttpError(404, '접수된 묶음을 찾을 수 없습니다.'); })();
        if (parts.length === 2) {
          // ?key=: 접수 응답을 받지 못했을 때 같은 제출 키로 접수 여부부터 확인한다
          const key = url.searchParams.get('key');
          if (key !== null) {
            if (!SUBMIT_KEY.test(key)) throw new HttpError(400, '제출 키 형식이 올바르지 않습니다.');
            const found = batches.findByKey(key);
            return sendJson(res, 200, { batches: found ? [batchSummary(found)] : [] });
          }
          return sendJson(res, 200, { batches: batches.list().map(batchSummary) });
        }
        const batch = BATCH_ID.test(parts[2]) ? batches.get(parts[2]) : null;
        if (!batch) throw new HttpError(404, '접수된 묶음을 찾을 수 없습니다.');
        const { submitKey, digest, ...rest } = batch;
        return sendJson(res, 200, { ...rest,
          items: batch.items.map((item) => ({ ...item, usage: usageOfItems([item]), waitingOn: sequencer.waitingOn(item.id) })),
          usage: usageOfItems(batch.items),
          ...(batch.budget ? { budget: { ...batch.budget, usedCalls: batchCalls(batch), reservedCalls: reservedCalls.get(batch.id) || 0 } } : {}) });
      }
      if (parts.length === 4 && parts[1] === 'agents' && parts[3] === 'preview') {
        checkToken(req);
        const p = agentPreview(parts[2]);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Agent-File': p.path });
        return res.end(p.content);
      }
      if (parts.length === 3 && parts[1] === 'org' && parts[2] === 'export') {
        checkToken(req);
        return orgExport(res);
      }
      if (parts.length === 4 && parts[1] === 'runs' && parts[3] === 'result') {
        checkToken(req);
        if (!runner) throw new HttpError(404, `실행을 찾을 수 없습니다: ${parts[2]}`);
        const r = await callRunner(() => runner.result(parts[2]), '답변을 불러오지 못했습니다.');
        const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Result-Source': r.source };
        // 터미널에서 이어가기(claude --resume <id>) 안내용. 토큰이 있는 요청에만 준다
        if (r.sessionId) headers['X-Session-Id'] = r.sessionId;
        res.writeHead(200, headers);
        return res.end(r.text);
      }
      if (parts.length === 2 && parts[1] === 'orgmap') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(buildOrgMap(org, { presets }));
      }
      // 산출물: 원문이 들어 있어 토큰을 요구한다
      if (parts[1] === 'outputs') {
        checkToken(req);
        if (parts.length === 2) return sendJson(res, 200, listOutputs());
        if (parts.length === 3 && parts[2] === 'file') return sendOutputFile(res, url);
        if (parts.length >= 4 && parts.at(-1) === 'files') return sendJson(res, 200, outputFiles(taskIdFromParts(parts, 2, 1)));
        throw new HttpError(404, '없는 API입니다.');
      }
      if (parts.length === 4 && parts[1] === 'runs' && parts[3] === 'log') {
        checkToken(req);
        const text = runLog(parts[2]);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(text);
      }
      throw new HttpError(404, '없는 API입니다.');
    }

    if (method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new HttpError(405, '허용되지 않은 메서드입니다.');
    checkMutation(req);
    const isImport = method === 'POST' && parts.length === 3 && parts[1] === 'org' && parts[2] === 'import';
    const isUpload = method === 'POST' && parts.length === 2 && parts[1] === 'uploads';
    const body = await readBody(req, isImport ? IMPORT_BODY_LIMIT : isUpload ? UPLOAD_BODY_LIMIT : BODY_LIMIT);
    const [, resource, id, action] = parts;

    // 지시창에서 올린 파일: 작업 공간 보관함/업로드/<날짜>/에 저장하고 지시문에 붙일 경로를 돌려준다
    if (isUpload) {
      if (demo) throw new HttpError(409, '데모 모드에서는 파일을 올릴 수 없습니다.');
      try { return sendJson(res, 201, saveUpload(root, body)); }
      catch (error) { if (error.status) throw new HttpError(error.status, error.message); throw error; }
    }

    // 묶음 접수: 전체를 저장한 뒤에만 번호를 돌려준다. 같은 제출 키의 재전송은 원래 번호(200), 새 접수는 201.
    // 여기서는 저장만 한다. 의도 판별·실행은 순번 실행기가 차례가 왔을 때 한다
    if (resource === 'batches' && method === 'POST' && parts.length === 2) {
      if (!batches) throw new HttpError(409, '데모 모드에서는 업무를 접수할 수 없습니다.');
      let result;
      try { result = batches.submit(body); }
      catch (error) { if (error.status) throw new HttpError(error.status, error.message); throw error; }
      // 응답은 접수 직후의 상태다. 시작은 응답과 별개로 순번 실행기가 한다(재전송은 아무것도 다시 시작시키지 않는다)
      const summary = batchSummary(result.batch);
      if (!result.duplicate) { scheduleBroadcast(); sequenceSoon(); }
      return sendJson(res, result.duplicate ? 200 : 201, { duplicate: result.duplicate, batch: summary });
    }
    // 발송 결과 대조함의 결정: POST /api/reconcile/<기록> {decision: confirm|hold|resend, basis, attempt?}
    // 결정만 기록하고 여기서는 보내지 않는다. 발송 확인·새 발송 승인은 그 업무를 이어서 진행시켜 기존 발송 문이 결정을 한 번 반영하게 한다.
    // 두 기기가 동시에 결정해도 먼저 온 하나만 반영되고 나머지는 409와 최신 상태를 받는다
    if (resource === 'reconcile' && method === 'POST' && parts.length === 3) {
      if (demo) throw new HttpError(409, '데모 모드에서는 결정을 기록할 수 없습니다.');
      if (body.decision !== 'hold') { const live = reconcile.get(id); if (live && reconcileView(live).busy) throw new HttpError(409, '이 발송의 업무가 아직 진행 중입니다. 끝난 뒤 결과를 확인하고 결정해 주세요.'); }
      let entry;
      try { entry = reconcile.decide(id, { decision: body.decision, basis: body.basis, attempt: Number.isInteger(body.attempt) ? body.attempt : null, by: remote ? 'remote' : 'local' }); }
      catch (error) {
        if (error.status === 409 && error.current) return sendJson(res, 409, { error: error.message, current: reconcileView(error.current) });
        if (error.status) throw new HttpError(error.status, error.message);
        throw error;
      }
      const view = reconcileView(entry);
      let resumed = null, note = '';
      if (body.decision !== 'hold') {
        // 그 업무의 마지막 실행에 "이어서 재개"를 넣는다(순번을 따른다). 진행 중이거나 실행을 찾지 못하면 결정만 남고, 업무가 다시 진행될 때 반영된다
        if (!view.run) note = '이 발송의 업무 실행을 찾지 못했습니다. 그 업무 대화에서 "이어서 재개"라고 답하면 결정이 반영됩니다.';
        else {
          try { resumed = await replyRun(view.run, { prompt: '이어서 재개' }); }
          catch (error) { note = `결정은 기록했습니다. 업무를 바로 이어 가지는 못했습니다: ${error.message}`; }
        }
      }
      scheduleBroadcast();
      return sendJson(res, 200, { item: reconcileView(reconcile.get(id)), resumed, ...(note ? { note } : {}) });
    }
    // 묶음 예산 늘리기: POST /api/batches/<묶음>/budget {calls, reason}. 업무별 예산 승인("계속")과는 따로다(서로 대신하지 않는다)
    if (resource === 'batches' && method === 'POST' && parts.length === 4 && action === 'budget') {
      if (!batches) throw new HttpError(409, '데모 모드에서는 예산을 바꿀 수 없습니다.');
      const batch = BATCH_ID.test(id) ? batches.get(id) : null;
      if (!batch) throw new HttpError(404, '접수된 묶음을 찾을 수 없습니다.');
      if (!batch.budget) throw new HttpError(409, '이 업무는 묶음 예산이 없습니다. 업무 예산은 그 업무의 질문에 "계속"이라고 답해 늘립니다.');
      const [min, max] = TASK_BUDGET_RANGE.calls;
      if (!Number.isInteger(body.calls) || body.calls < 1 || body.calls > max) throw new HttpError(400, `늘릴 호출 수는 1~${max}회로 입력해 주세요.`);
      const reason = typeof body.reason === 'string' ? redact(body.reason.trim(), 200) : '';
      const next = batches.patchBatch(id, (b) => { b.budget.limitCalls += body.calls; b.budget.warned = false; b.budget.log.push({ at: new Date(scheduleNow()).toISOString(), add: body.calls, reason }); });
      scheduleBroadcast(); sequenceSoon();
      return sendJson(res, 200, { id, budget: { ...next.budget, usedCalls: batchCalls(next) }, min });
    }
    // 건 취소: POST /api/batches/<묶음>/items/<항목 번호>/cancel
    if (resource === 'batches' && method === 'POST' && parts.length === 6 && parts[3] === 'items' && parts[5] === 'cancel') {
      if (!sequencer) throw new HttpError(409, '데모 모드에서는 업무를 취소할 수 없습니다.');
      if (!BATCH_ID.test(id) || !/^\d+$/.test(parts[4])) throw new HttpError(404, '접수된 업무를 찾을 수 없습니다.');
      const item = await callRunner(() => sequencer.cancel(`${id}-${Number(parts[4])}`), '업무를 취소하지 못했습니다.');
      scheduleBroadcast();
      return sendJson(res, 200, { id: item.id, status: item.status });
    }

    if (resource === 'history' && method === 'DELETE' && parts.length === 2) return sendJson(res, 200, clearHistory());

    if (resource === 'board' && method === 'POST' && parts.length === 3) {
      if (demo) throw new HttpError(409, '데모에서는 현황판을 바꿀 수 없습니다.');
      try {
        if (id === 'manager') return sendJson(res, 200, setBoardManager(root, body?.name));
        if (id === 'ack') return sendJson(res, 200, setBoardAck(root, Array.isArray(body?.keys) ? body.keys : body?.key, body?.on));
        // 추진 과제의 기록장·기준 시간: 이 PC의 파일에만 적는다. 잘못된 값은 400으로 알린다
        const guard = (fn) => { try { return fn(); } catch (error) { throw new HttpError(400, error.message); } };
        if (id === 'project-log') return sendJson(res, 201, guard(() => addLog(root, body?.kind, body?.entry)));
        if (id === 'project-log-remove') return sendJson(res, 200, guard(() => removeLog(root, body?.kind, body?.id)));
        if (id === 'project-baseline') return sendJson(res, 200, guard(() => setBaseline(root, body?.key, body)));
        if (id === 'project-cafe-nick') return sendJson(res, 200, guard(() => setCafeNick(root, body?.nick)));
        if (id === 'project-post-tag') return sendJson(res, 200, guard(() => setPostTag(root, body?.id, body?.tag)));
      } catch (error) { if (error.status) throw new HttpError(error.status, error.message); throw error; }
    }

    if (resource === 'schedules') {
      if (!schedules) throw new HttpError(409, '데모에서는 예약을 변경할 수 없습니다.');
      // 묶을 고정 절차는 지금 있는 것만 받는다(없는 이름이면 묶지 않고, 실행 때 AI 비서가 계획한다)
      const known = (input) => (input && typeof input.recipe === 'string' && input.recipe && !recipeKinds(root).some((r) => r.id === input.recipe) ? { ...input, recipe: '' } : input);
      if (method === 'POST' && parts.length === 2) return sendJson(res, 201, await callRunner(() => schedules.add(known(body)), '예약을 저장하지 못했습니다.'));
      if (method === 'PUT' && parts.length === 3) return sendJson(res, 200, await callRunner(() => schedules.update(id, known(body)), '예약을 수정하지 못했습니다.'));
      if (method === 'DELETE' && parts.length === 3) return sendJson(res, 200, await callRunner(() => schedules.remove(id), '예약을 삭제하지 못했습니다.'));
    }

    if (resource === 'departments') {
      if (method === 'POST' && parts.length === 2) return sendJson(res, 201, await createDepartment(body));
      if (method === 'PUT' && parts.length === 3) return sendJson(res, 200, await updateDepartment(id, body));
      if (method === 'DELETE' && parts.length === 3) {
        const cascade = ['1', 'true'].includes(url.searchParams.get('cascade') ?? '');
        return sendJson(res, 200, await deleteDepartment(id, cascade));
      }
    }
    if (resource === 'agents') {
      if (method === 'POST' && parts.length === 2) return sendJson(res, 201, await createAgent(body));
      if (method === 'PUT' && parts.length === 3) return sendJson(res, 200, await updateAgent(id, body));
      if (method === 'DELETE' && parts.length === 3) return sendJson(res, 200, await deleteAgent(id));
      if (method === 'POST' && parts.length === 4 && action === 'duty') return sendJson(res, 200, await setDuty(id, body));
    }
    if (resource === 'runs') {
      if (method === 'POST' && parts.length === 2) return sendJson(res, 202, await startRunOnce(body));
      if (method === 'DELETE' && parts.length === 3) return sendJson(res, 200, deleteConversation(id));
      if (method === 'POST' && parts.length === 4 && action === 'stop') return sendJson(res, 200, await stopRun(id));
      if (method === 'POST' && parts.length === 4 && action === 'reply') return sendJson(res, 202, await replyRun(id, body));
      if (method === 'POST' && parts.length === 4 && action === 'close') { if (!runner) throw new HttpError(409, '데모 모드에서는 업무를 끝낼 수 없습니다.'); return sendJson(res, 200, closeTaskOf(id)); }
    }
    if (resource === 'tasks' && method === 'POST' && parts.length >= 4) {
      const taskAction = parts.at(-1);
      const taskId = taskIdFromParts(parts, 2, 1);
      if (taskAction === 'approve') return sendJson(res, 200, approveTask(taskId));
      if (taskAction === 'seen') return sendJson(res, 200, seeResult(taskId));
      if (taskAction === 'reject') return sendJson(res, 202, await rejectTask(taskId, body));
    }
    if (resource === 'outputs' && method === 'POST' && parts.length >= 4 && parts.at(-1) === 'open') {
      return sendJson(res, 200, openOutputFolder(taskIdFromParts(parts, 2, 1), body));
    }
    if (resource === 'reviews' && method === 'POST' && parts.length === 2) return sendJson(res, 202, await startReview(body));
    if (resource === 'workspace' && id === 'open' && method === 'POST' && parts.length === 3) return sendJson(res, 200, openWorkspaceFolder());
    if (resource === 'company' && method === 'PUT' && parts.length === 2) return sendJson(res, 200, await putCompany(body));
    // 계정 점검 시작: POST /api/accounts/check {auto?}. 바로 응답하고 진행은 화면 상태(accountStatus)로 알린다.
    // auto(화면을 열 때)는 최근 1시간 안에 확인했거나 업무가 진행 중이면 건너뛴다. Aside 앱이 꺼져 있으면 사이트 점검 도구는 돌리지 않는다
    if (resource === 'accounts' && id === 'check' && method === 'POST' && parts.length === 3) {
      if (!accountCheck) return sendJson(res, 200, { checkedAt: null, checking: false, items: [], problems: 0, unknown: 0, ok: 0 });
      accountCheck.check({ auto: body.auto === true }).catch(() => {});
      return sendJson(res, 202, accountCheck.report());
    }
    if (resource === 'connections') {
      if (demo) throw new HttpError(409, '데모에서는 계정을 연결하지 않습니다.');
      let result;
      try {
        if (method === 'POST' && parts.length === 2) {
          if (body.remember) validateLoginValues(body);
          result = connections.create({ provider: body.provider, label: body.label || '', startUrl: body.startUrl, hosts: body.hosts });
          if (body.remember) result = connections.saveCredentials(result.id, body);
        } else if (method === 'POST' && parts.length === 4 && parts[3] === 'open') result = await browserSessions.open(id);
        else if (method === 'POST' && parts.length === 4 && parts[3] === 'confirm') result = await browserSessions.confirm(id);
        else if (method === 'PUT' && parts.length === 3) result = connections.saveCredentials(id, body);
        else if (method === 'DELETE' && parts.length === 3) { await browserSessions.disconnect(id); cafeApi.disconnect(id); result = { removed: true }; }
        else if (parts.length === 4 && parts[3] === 'naver-api' && ['POST', 'DELETE'].includes(method)) {
          if (connections.find(id).provider !== 'naver') throw new HttpError(400, '공식 API는 네이버 계정에만 연결합니다.');
          result = method === 'POST' ? cafeApi.start(id) : cafeApi.disconnect(id);
        }
        else throw new HttpError(404, '계정 연결 작업을 찾을 수 없습니다.');
      } catch (error) { throw new HttpError(error.status || 400, error.code === 'CONNECTION_REQUIRED' ? error.message : redact(error.message)); }
      scheduleBroadcast(); return sendJson(res, 200, result);
    }
    if (resource === 'settings' && method === 'PUT' && parts.length === 2) {
      if (demo) throw new HttpError(409, '데모 모드에서는 실행 설정을 바꿀 수 없습니다.');
      let settings;
      try {
        const selected = body.chief;
        const known = selected && modelCatalog({ env })[selected.engine]?.find((m) => m.id === selected.model);
        if (known && !known.efforts.includes(selected.effort)) throw new Error('선택한 모델이 지원하는 effort를 골라 주세요.');
        settings = saveSettings(root, body);
      } catch (err) { throw new HttpError(400, err.message); }
      scheduleBroadcast();
      return sendJson(res, 200, settings);
    }
    if (resource === 'org' && id === 'import' && method === 'POST' && parts.length === 3) return sendJson(res, 200, await orgImport(body));
    throw new HttpError(404, '없는 API입니다.');
  }

  const server = http.createServer((req, res) => {
    res.acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    route(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        // 원격 인증 실패로 페이지를 열면 JSON 대신 안내문을 보여준다
        if (err.status === 401 && !String(req.url).startsWith('/api/')) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(err.message);
        }
        return sendJson(res, err.status, { error: err.message });
      }
      warn('요청 처리 중 오류', err);
      sendJson(res, 500, { error: '서버 내부 오류가 발생했습니다.' });
    });
  });

  // ---- 시작 ----
  if (demo) {
    try {
      const sim = await import('../scripts/simulate-events.mjs');
      // startSimulation은 중지 함수를 반환하고, 사용한 조직을 stop.org에 둔다.
      simulation = sim.startSimulation({ root });
    } catch (err) {
      warn('데모 시뮬레이터를 시작하지 못했습니다', err);
    }
  }
  pollFiles();

  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolveListen();
    });
  });
  const actualPort = server.address().port;
  // 실행 표식: migrate가 서버가 켜진 채로 데이터를 옮기지 않도록 pid·포트를 남긴다(close에서 지운다)
  let releaseLock = null;
  try {
    releaseLock = acquireServerLock(root, { port: actualPort, host });
  } catch (err) {
    warn('실행 표식(.office/server.lock)을 남기지 못했습니다. 이 서버가 켜져 있는 동안 npm run migrate를 실행하지 마세요', err);
  }
  hosts = allowedHosts(host, actualPort);
  origins = new Set([...hosts].map((h) => `http://${h}`));

  // 빠른 점검(설치 여부만)은 서버 시작을 막지 않게 listen 뒤에 돌린다. 빠진 도구는 화면 상단 배너로 알린다
  const toolProbeController = new AbortController();
  const toolProbe = (async () => {
    try {
      tools = quickToolCheck({ env });
      if (!demo) {
        if (tools.claude.installed === false && tools.codex.installed === false) warn('Claude 또는 Codex를 설치하고 로그인해 주세요 — npm run doctor로 확인하세요');
      }
      if (!demo) {
        tools = await checkToolLogins({ env, signal: toolProbeController.signal });
      }
    } catch (err) {
      warn('claude·codex 설치 여부를 확인하지 못했습니다', err);
    }
    if (server.listening && !toolProbeController.signal.aborted) scheduleBroadcast();
  })();

  const timers = [
    setInterval(() => { try { schedules?.tick(); } catch (error) { warn('예약을 확인하지 못했습니다', error); } }, 1000),
    setInterval(pollFiles, POLL_MS),
    setInterval(() => { if (runner) { try { runner.restoreContinuous({ expiredOnly: true }); } catch { warn('종료 시각이 지난 감시 상태를 확인하지 못했습니다.'); } } }, 1000),
    setInterval(scheduleBroadcast, RECOMPUTE_MS),
    setInterval(() => { try { checkWaitAlerts(); } catch (error) { warn('대기시간 알림을 확인하지 못했습니다', error); } }, 30_000),
    setInterval(() => {
      for (const res of sseClients) res.write(`event: ping\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`);
    }, PING_MS),
  ];
  for (const t of timers) t.unref();
  if (!demo) setImmediate(() => {
    try { runner.restoreContinuous(); } catch (error) { warn('저장된 지속 감시를 재개하지 못했습니다', error); }
    // 접수돼 있던 대기 순번을 저장된 정보로 이어 간다
    try { sequencer.recover(); } catch (error) { warn('접수된 업무의 순번을 이어 가지 못했습니다', error); }
  });

  // fs.watch는 즉시 반응용이고, 놓친 변경은 1초 폴링이 잡는다.
  let watcher = null;
  try {
    watcher = watch(officePath, (_type, name) => {
      if (!name || name === 'demo-events.jsonl' || name === 'events.jsonl' || name === 'tasks.json' || name === 'demo-org.json') pollFiles();
    });
    watcher.on('error', () => {});
  } catch {
    watcher = null;
  }

  const displayHost = isLoopback(host) || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${hostWithPort(displayHost, actualPort)}/`;
  // 원격 바인딩에서 브라우저로 열 주소(일회 키 → 쿠키 교환)
  const accessUrl = remote ? `${url}?key=${token}` : url;
  // 터미널 AI의 지시 넣기(scripts/office-ask.mjs)용 접속 정보. 로컬 실행에서만 남기고 close에서 지운다
  let releaseAccess = null;
  if (!remote && !demo) {
    try { releaseAccess = writeDashboardAccess(root, { url, token }); }
    catch (err) { warn('터미널 지시 넣기용 접속 정보를 남기지 못했습니다', err); }
  }

  async function close() {
    toolProbeController.abort();
    accountCheck?.stop();
    await toolProbe.catch(() => {});
    for (const t of timers) clearInterval(t);
    // 종료 중에는 다음 건을 시작하지 않는다(진행 중이던 건은 다음에 켤 때 저장된 상태로 이어 본다)
    sequenceSoon = () => {};
    // 서버가 꺼진 뒤 에이전트가 고아 프로세스로 남지 않게 실행 중인 그룹을 끝낸다
    try {
      await runner?.stopAll();
    } catch (err) {
      warn('실행 중인 작업을 정리하지 못했습니다', err);
    }
    await browserWork.close();
    if (broadcastTimer) clearTimeout(broadcastTimer);
    watcher?.close();
    for (const res of sseClients) res.end();
    sseClients.clear();
    if (simulation) {
      try {
        simulation();
      } catch (err) {
        warn('데모 시뮬레이터를 멈추지 못했습니다', err);
      }
    }
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
    releaseLock?.();
    releaseAccess?.();
  }

  return { server, url, accessUrl, remote, token, port: actualPort, root, workspaceSource, compat, legacyPending, schedules, checkWaitAlerts, close };
}

function parseArgs(argv) {
  const opts = { demo: false, port: 4777, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [key, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (key === '--demo') opts.demo = true;
    else if (key === '--port') opts.port = Number(value());
    else if (key === '--host') opts.host = value();
    else if (key === '--workspace') {
      opts.workspace = value();
      if (!opts.workspace) throw new Error('--workspace 값이 비어 있습니다.');
    } else throw new Error(`알 수 없는 옵션입니다: ${arg} (사용법: node dashboard/server.mjs [--demo] [--port 4777] [--host 127.0.0.1] [--workspace <경로>])`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('--port는 0~65535 정수여야 합니다.');
  if (!opts.host) throw new Error('--host 값이 비어 있습니다.');
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  // 작업 공간 결정. --workspace로 고른 경로는 .office-local.json에 기억해 다음 실행에도 쓴다
  let ws;
  try {
    ws = resolveWorkspace({ workspace: opts.workspace ?? null });
    if (opts.workspace) {
      saveLocalWorkspace(resolve(opts.workspace));
      if (ws.source === 'env') console.log('참고: 환경변수 AI_OFFICE_WORKSPACE가 있어 --workspace보다 우선합니다.');
    }
  } catch (err) {
    console.error(err instanceof WorkspaceError ? `오류: ${err.message}` : `작업 공간을 정하지 못했습니다: ${err.message}`);
    process.exit(1);
  }
  const { workspace: _ignored, ...serverOpts } = opts;
  let handle;
  try {
    handle = await startServer({ ...serverOpts, root: ws.path, workspaceSource: ws.source });
  } catch (err) {
    console.error(`서버를 시작하지 못했습니다: ${err.message}`);
    process.exit(1);
  }
  console.log(`AI Office 대시보드${opts.demo ? ' (DEMO)' : ''}: ${handle.accessUrl}`);
  console.log(`작업 공간: ${handle.root} (${WORKSPACE_SOURCE_LABEL[ws.source]})`);
  if (!handle.compat && handle.legacyPending) {
    console.log('프로그램 폴더에 예전 회사 데이터가 남아 있습니다. npm run doctor로 이전·보관 방법을 확인하세요.');
  }
  if (handle.remote) {
    console.log(`주의: ${opts.host}에 바인딩했습니다. 같은 네트워크의 기기가 이 서버에 닿을 수 있습니다.`);
    console.log('위 주소의 key는 비밀번호와 같습니다. 이 주소로 연 브라우저만 쿠키로 인증되고, 키 없이 들어온 요청은 모두 거부합니다. 주소를 다른 사람과 공유하지 마세요.');
  }
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    console.log('종료 중: 실행 중인 작업을 정리합니다…');
    handle.close().finally(() => process.exit(0));
  };
  for (const sig of shutdownSignals()) process.on(sig, shutdown);
}

// 정리 후 종료할 신호. Windows는 SIGTERM이 오지 않고 Ctrl+Break가 SIGBREAK, 콘솔 창 닫기가 SIGHUP으로 온다(등록 자체는 두 OS 모두 오류 없음).
// POSIX의 SIGHUP은 nohup 실행(무시 설정)을 덮어쓰지 않도록 기본 동작에 맡긴다.
export function shutdownSignals(platform = process.platform) {
  return platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM'];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
