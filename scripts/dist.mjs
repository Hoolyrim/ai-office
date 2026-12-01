#!/usr/bin/env node
// 2.0 전용 배포 저장소에 올리기(대표 PC). 개발 기록 없이 지금 커밋의 깨끗한 사본을 배포 저장소 main에 올린다.
//   npm run office:dist -- --check                 미리 보기(올리지 않음)
//   npm run office:dist                            공유 회사 구성을 다시 쓰고(바뀌었으면 커밋) 배포 저장소에 올림
//   처음 한 번: --to <배포 저장소 주소> --name <공개 파일에서 뺄 실명>[,<실명>]
//   --no-shared  공유 회사 구성은 다시 쓰지 않고 지금 커밋만 올림
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { insideOfficeRun } from '../lib/dashboard-access.mjs';
import { programRoot, workspaceRoot } from '../lib/paths.mjs';
import { writeFileAtomic } from '../lib/org.mjs';
import { distRelease } from '../lib/dist.mjs';
import { packSecrets } from '../lib/settings-pack.mjs';
import { gitRunner, updateMessage, webUrl } from '../lib/updates.mjs';
import { SHARED_EXTRAS_REL, SHARED_FILES_REL, SHARED_ORG_REL, publishSharedExtras, publishSharedFiles, publishSharedOrg } from '../lib/shared-org.mjs';

function parse(args) {
  const out = { check: false, shared: true, to: null, name: null, erp: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--check') out.check = true;
    else if (a === '--no-shared') out.shared = false;
    else if (a === '--to') out.to = args[++i];
    else if (a === '--name') out.name = args[++i];
    else if (a === '--erp') out.erp = args[++i];
    else throw new Error(`알 수 없는 인자입니다: ${a}`);
  }
  return out;
}
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8').trim()); } catch { return {}; } };

async function main(args) {
  if (insideOfficeRun()) throw new Error('배포는 사용자가 프로그램 폴더에서 직접 실행합니다(비서실장 실행에서는 쓸 수 없습니다).');
  const opts = parse(args);
  const program = programRoot(), root = workspaceRoot();
  const configFile = join(program, '.office', 'release.json');
  const saved = readJson(configFile);
  const url = (opts.to || saved.distUrl || '').trim();
  if (!url) throw new Error('배포 저장소 주소가 없습니다. 처음 한 번 --to <주소>로 알려 주세요.');
  const names = (opts.name !== null && opts.name !== undefined ? String(opts.name).split(',') : Array.isArray(saved.names) ? saved.names : []).map((s) => String(s).trim()).filter(Boolean);
  if (!names.length) throw new Error('공개 파일에서 뺄 실명을 처음 한 번 --name <실명>으로 알려 주세요.');
  const settingsErp = readJson(join(root, '보관함', '상담사관리', '도구', '설정.json')).erp;
  const erp = (opts.erp || saved.erp || (typeof settingsErp === 'string' && settingsErp.startsWith('https://') ? settingsErp : '') || '').trim() || null;
  const secrets = packSecrets(root);
  const git = gitRunner(program);

  // 1) 공유 회사 구성·고정 절차·보관함 자료를 지금 작업 공간에서 다시 쓴다(개인 흔적이 있으면 여기서 멈춘다)
  if (opts.shared) {
    const dry = opts.check;
    await publishSharedFiles({ root, program, names, erp, secrets, dryRun: true });
    const org = publishSharedOrg({ root, program, names, erp, secrets, dryRun: dry });
    const extras = publishSharedExtras({ root, program, names, erp, secrets, dryRun: dry });
    const files = await publishSharedFiles({ root, program, names, erp, secrets, dryRun: dry });
    console.log(`공유 회사 구성: 부서 ${org.summary.departments}개 · 직원 ${org.summary.roster}명 · ${org.changed ? '바뀜' : '그대로'} / 고정 절차 ${extras.counts.recipes || 0}개 · 가이드 ${extras.counts.guides || 0}개 · ${extras.changed ? '바뀜' : '그대로'} / 보관함 자료 ${files.total}개 · ${files.changedAny ? '바뀜' : '그대로'}${dry ? ' (미리 보기, 쓰지 않음)' : ''}`);
    if (!dry) {
      const paths = [SHARED_ORG_REL, SHARED_EXTRAS_REL, SHARED_FILES_REL];
      if (git(['status', '--porcelain', '--untracked-files=all', '--', ...paths]).out) {
        git(['add', '-A', '--', ...paths]);
        git(['commit', '--quiet', '-m', `chore: 공유 회사 구성 갱신 (부서 ${org.summary.departments}개 · 직원 ${org.summary.roster}명 · 절차 ${extras.counts.recipes || 0}개)`]);
        console.log('공유 회사 구성을 개발 저장소에 커밋했습니다.');
      }
    }
  }

  // 2) 깨끗한 사본을 배포 저장소에 올린다. 실명·내부 주소가 남아 있으면 멈춘다
  if (opts.check && opts.shared && git(['status', '--porcelain', '--untracked-files=no']).out) console.log('참고: 커밋하지 않은 변경이 있으면 실제 배포는 멈춥니다.');
  const r = distRelease({ program, url, needles: [...secrets, ...names], check: opts.check });
  if (!opts.check && (opts.to || opts.name !== null || opts.erp)) {
    mkdirSync(join(program, '.office'), { recursive: true });
    writeFileAtomic(configFile, JSON.stringify({ ...saved, names, ...(erp ? { erp } : {}), distUrl: url }, null, 2) + '\n');
  }
  console.log(`배포 저장소: ${webUrl(url)} · 사본 파일 ${r.files}개(개발 기록 문서 등 ${r.excluded}개 제외) · 개발 커밋 ${r.source}`);
  if (r.check) { console.log(r.changed.length ? `미리 보기: 올리면 ${r.changed.length}개 파일이 바뀝니다(올리지 않음).` : '미리 보기: 바뀐 내용이 없습니다.'); for (const f of r.changed.slice(0, 15)) console.log(`  - ${f}`); if (r.changed.length > 15) console.log(`  … 외 ${r.changed.length - 15}개`); return; }
  if (!r.pushed) { console.log('바뀐 내용이 없어 올리지 않았습니다.'); return; }
  console.log(`올렸습니다(${r.head}): ${r.first ? '처음 올림' : `${r.changed.length}개 파일 바뀜`}`);
  console.log('받는 사람에게 보낼 문장:');
  console.log(updateMessage(webUrl(url)));
}

try { await main(process.argv.slice(2)); } catch (err) { console.error(`오류: ${err.message}`); process.exit(1); }
void existsSync;
