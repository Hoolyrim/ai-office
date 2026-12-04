#!/usr/bin/env node
// 광고 자동화(광고등록부·광고선정부)를 이 PC에 넣는다: 부서·직원, 고정 절차, (설정 파일을 주면) 내부 주소·시트 위치.
//   node scripts/ads-setup.mjs [설정 파일]   넣기(여러 번 실행해도 같다. 공유 회사 구성이 부서를 덮어쓴 뒤에도 다시 실행하면 된다)
//   node scripts/ads-setup.mjs --export      지금 PC의 광고 부서·직원을 레포의 구성 파일로 다시 쓴다(전달하는 PC에서)
// 부서·직원은 shared/보관함/광고등록/도구/광고부서-구성.json, 절차는 같은 폴더의 고정절차-*.json을 쓴다.
// 절차는 이 PC 전용 파일(작업 공간 org/recipes.local.json)에 넣어 공유 맞춤이 지우지 않게 한다. 내부 주소는 레포에 없고 설정 파일로 따로 받는다.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceRoot } from '../lib/paths.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = ['보관함', '광고등록', '도구'];
const toolsDir = join(repo, 'shared', ...TOOLS);
const ORG_FILE = join(toolsDir, '광고부서-구성.json');
const ADS_DEPTS = ['ads', 'ads-select'];
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`); };
const run = (script, ...args) => {
  const result = spawnSync(process.execPath, [join(repo, 'scripts', script), ...args], { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${script} ${args[0]} 실패: ${(result.stderr || result.stdout || '').trim().split('\n').slice(-3).join(' ')}`);
  return result.stdout;
};
// 지금 PC의 회사 구성(부서·직원 전체)
function currentOrg() {
  const file = join(repo, '.office', 'ads-setup-before.json');
  mkdirSync(dirname(file), { recursive: true });
  run('office.mjs', 'org', 'export', file, '--yes');
  return { file, org: readJson(file) };
}
// 같은 id는 새것으로 바꾸고 나머지는 그대로 둔다
const mergeById = (current, added) => { const ids = new Set(added.map((item) => item.id)); return [...current.filter((item) => !ids.has(item.id)), ...added]; };

function exportOrg() {
  const { org } = currentOrg();
  const ads = { version: 1, note: '광고등록부·광고선정부의 부서·직원. node scripts/ads-setup.mjs가 이 PC의 회사 구성에 합친다.', departments: org.departments.filter((d) => ADS_DEPTS.includes(d.id)), roster: org.roster.filter((r) => ADS_DEPTS.includes(r.department)) };
  if (ads.departments.length !== ADS_DEPTS.length) throw new Error(`이 PC에 광고 부서(${ADS_DEPTS.join(', ')})가 없습니다.`);
  writeJson(ORG_FILE, ads);
  console.log(`광고 부서 ${ads.departments.length}개 · 직원 ${ads.roster.length}명을 썼습니다: ${ORG_FILE}`);
}

function install(settingsFile) {
  const root = workspaceRoot();
  // 1) 부서·직원
  const ads = readJson(ORG_FILE);
  const { file: before, org } = currentOrg();
  const merged = { ...org, departments: mergeById(org.departments, ads.departments), roster: mergeById(org.roster, ads.roster) };
  const next = join(repo, '.office', 'ads-setup-org.json');
  writeJson(next, merged);
  run('office.mjs', 'org', 'import', next, '--yes');
  console.log(`부서 ${ads.departments.length}개 · 직원 ${ads.roster.length}명을 넣었습니다(이전 구성: ${before}).`);
  // 2) 고정 절차(이 PC 전용 파일). 절차 파일은 작업 공간 보관함에도 둔다
  const target = join(root, 'org', 'recipes.local.json');
  const current = existsSync(target) ? readJson(target) : { version: 1, recipes: [] };
  // 도구 폴더(절차가 부르는 확인 도구·절차 파일·안내)는 작업 공간 보관함에 그대로 둔다
  const tools = readdirSync(toolsDir);
  mkdirSync(join(root, ...TOOLS), { recursive: true });
  for (const name of tools) copyFileSync(join(toolsDir, name), join(root, ...TOOLS, name));
  const recipes = tools.filter((name) => /^고정절차-.*\.json$/.test(name)).flatMap((name) => readJson(join(toolsDir, name)).recipes);
  writeFileSync(target, `${JSON.stringify({ ...current, recipes: mergeById(current.recipes || [], recipes) }, null, 2)}\n`);
  console.log(`고정 절차 ${recipes.length}개와 도구 파일 ${tools.length}개를 넣었습니다.`);
  // 3) 내부 주소·시트 위치(설정 파일을 받았을 때)
  if (settingsFile) { console.log(run('settings-pack.mjs', 'import', resolve(settingsFile)).trim()); }
  else console.log('설정 파일은 넣지 않았습니다. 받은 파일이 있으면: node scripts/ads-setup.mjs <설정 파일>');
  console.log('남은 일: 서버를 다시 켜고(npm run office:stop → npm run office:start), 대시보드 계정 연결에서 홍카페 관리자에 로그인하고, Aside 브라우저에서 구글 계정에 로그인합니다.');
}

try {
  const [arg] = process.argv.slice(2);
  if (arg === '--export') exportOrg(); else install(arg);
} catch (error) {
  console.error(`오류: ${error.message}`);
  process.exit(1);
}
