#!/usr/bin/env node
// 설정 파일(내부 주소·기준값) 내보내기·가져오기. 공개 저장소에 싣지 않는 값을 파일 하나로 따로 전한다.
//   node scripts/settings-pack.mjs export <파일>                  (대표 PC) 지금 설정을 파일로 내보내기
//   node scripts/settings-pack.mjs import <파일> [--name <이름>]   (받는 PC) 설정 파일을 이 PC에 넣기
//   node scripts/settings-pack.mjs check <파일>                   설정 파일에 무엇이 들었는지 보기(넣지 않음)
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { insideOfficeRun } from '../lib/dashboard-access.mjs';
import { programRoot, workspaceRoot } from '../lib/paths.mjs';
import { ensureWorkspace, isCompatRoot } from '../lib/workspace.mjs';
import { writeFileAtomic } from '../lib/org.mjs';
import { PACK_ITEMS, checkPack, exportPack, importPack } from '../lib/settings-pack.mjs';
import { applySharedOrg, readSharedMarker } from '../lib/shared-org.mjs';

const USAGE = `사용법:
  node scripts/settings-pack.mjs export <파일>
  node scripts/settings-pack.mjs import <파일> [--name <담당자 이름>]
  node scripts/settings-pack.mjs check <파일>`;
const LOGINS = `이제 계정 로그인만 하면 됩니다(직접 해 주세요. 비밀번호는 AI에게 알려 주지 않습니다).
  - Aside 브라우저: 아테나, ERP(회사 네트워크에서만 열립니다), 구글(면접 시트·배너 리스트 시트를 볼 수 있는 계정), 네이버(꼬리별 관측소 가입 계정)
  - 대시보드 → 계정 연결: 메일(네이버웍스 등)과 카페 글·댓글에 쓸 계정
  - 대시보드 새 대화 화면의 "계정 연결" 패널에서 안 된 곳을 바로 볼 수 있습니다.`;

function readPack(file) {
  if (!file) throw Object.assign(new Error('설정 파일 경로를 적어 주세요.'), { usage: true });
  const path = resolve(file);
  if (!existsSync(path)) throw new Error(`설정 파일을 찾지 못했습니다: ${path}`);
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')); } catch { throw new Error('설정 파일을 읽지 못했습니다(JSON 형식이 아닙니다).'); }
}

async function main([cmd, file, ...rest]) {
  if (insideOfficeRun()) throw new Error('설정 파일은 사용자가 프로그램 폴더에서 직접 실행합니다(비서실장 실행에서는 쓸 수 없습니다).');
  const program = programRoot();
  const root = workspaceRoot();
  if (cmd === 'export') {
    if (!file) throw Object.assign(new Error('내보낼 파일 경로를 적어 주세요.'), { usage: true });
    const { pack, included, missing } = exportPack(root);
    if (!included.length) throw new Error('내보낼 설정이 없습니다(보관함의 도구 설정 파일이 비어 있습니다).');
    const path = resolve(file);
    writeFileAtomic(path, JSON.stringify(pack, null, 1) + '\n');
    console.log(`설정 파일을 만들었습니다: ${path}`);
    for (const i of included) console.log(`  - 담음: ${i.label}`);
    for (const i of missing) console.log(`  - 없음(이 PC에 값이 없어 담지 않음): ${i.label}`);
    console.log('계정·비밀번호·로그인 상태·담당자 본인 정보·수집 자료는 들어 있지 않습니다. 내부 주소가 들어 있으니 받는 사람에게만 직접 전해 주세요(공개 저장소·공개 채널에 올리지 않습니다).');
    return;
  }
  if (cmd === 'check') {
    const known = checkPack(readPack(file));
    const pack = readPack(file);
    console.log(`AI Office 설정 파일 (${String(pack.createdAt || '').slice(0, 10)} 만듦)`);
    for (const f of Object.keys(pack.items)) console.log(`  - ${known.get(f).label}: ${Object.keys(pack.items[f]).length}개 값`);
    return;
  }
  if (cmd === 'import') {
    let name = '';
    for (let i = 0; i < rest.length; i++) { if (rest[i] === '--name') name = rest[++i] || ''; else if (rest[i].startsWith('--name=')) name = rest[i].slice(7); else throw new Error(`알 수 없는 인자입니다: ${rest[i]}`); }
    const pack = readPack(file);
    if (!isCompatRoot(root, program)) ensureWorkspace(root, { program });
    const marker = readSharedMarker(root);
    const r = importPack(root, pack, { name: name || marker?.name || '' });
    for (const i of r.written) console.log(`넣음: ${i.label}`);
    for (const i of r.same) console.log(`이미 같음: ${i.label}`);
    if (r.managerSet) console.log(`현황판 담당자 이름: ${name || marker?.name}`);
    // 부서 지침 속 ERP 주소 자리도 채운다(공유 회사 구성을 받아 쓰는 PC만)
    if (r.erp && marker && marker.erp !== r.erp.replace(/\/+$/, '')) {
      try { await applySharedOrg({ root, program, erp: r.erp }); console.log('부서 지침의 ERP 주소 자리를 채웠습니다.'); }
      catch (err) { console.log(`부서 지침의 ERP 주소는 채우지 못했습니다: ${err.message}`); }
    } else if (r.erp && !marker) console.log('공유 회사 구성을 아직 가져오지 않았습니다. 먼저 node scripts/shared-org.mjs apply --name <이름> 을 한 뒤 다시 넣으면 부서 지침의 ERP 주소 자리도 채워집니다.');
    console.log('서버가 켜져 있으면 다시 켜야 반영됩니다.');
    console.log(LOGINS);
    return;
  }
  throw Object.assign(new Error('알 수 없는 명령입니다.'), { usage: true });
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  console.error(`오류: ${err.message}`);
  if (err.usage || !process.argv[2]) console.error(USAGE);
  process.exit(1);
}
void PACK_ITEMS;
