// 설정 파일(꾸러미): 공개 저장소에 싣지 않는 내부 주소·기준값을 파일 하나로 내보내고 가져온다.
// 대표 PC가 내보낸 파일을 메신저로 따로 전하면, 받는 PC는 그 파일만 넣고 계정 로그인만 하면 된다.
// 담는 것은 아래 PACK_ITEMS에 적은 파일의 적은 키뿐이다. 계정·비밀번호·로그인 상태·담당자 본인 정보·수집 자료·업무 내역은 담지 않는다.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './org.mjs';

export const PACK_KIND = 'ai-office-settings';
// keys: 그 파일에서 옮길 키. fill: 받는 PC에 이미 있는 값은 두고 빈 것만 채운다(각자 고쳐 쓰는 값)
export const PACK_ITEMS = Object.freeze([
  { file: '보관함/광고운영/도구/설정.json', label: '아테나 주소·배너 리스트 시트', keys: ['athena', 'sheet', 'note', 'applyTarget'] },
  { file: '보관함/광고등록/리스트배너/설정.json', label: '리스트배너 선정·기록 시트와 정원', keys: ['note', 'quota', 'quotas', 'requireActivity', 'nurture', 'examples', 'record', 'lists'] },
  { file: '보관함/광고등록/메인배너/설정.json', label: '메인배너 등록 명단 시트', keys: ['note', 'sheet'] },
  { file: '보관함/상담사관리/도구/설정.json', label: 'ERP 주소', keys: ['erp'] },
  { file: '보관함/현황판/도구/설정.json', label: '면접 시트·카페 주소', keys: ['athena', 'interviewSheet', 'cafe'] },
  { file: '보관함/현황판/설정.json', label: '담당자 이름 목록', keys: ['managers'] },
  { file: '보관함/현황판/과제/기준.json', label: '운영 효율 기준 시간', keys: null, fill: true },
  { file: '보관함/현황판/점검규칙.json', label: '규정 점검 기준', keys: null, fill: true },
]);
const SECRET_KEY = /pass|pwd|secret|token|cookie|session|credential|비밀|암호/i;
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

// 비밀로 보이는 키나 값이 있으면 내보내지도 가져오지도 않는다(설정 파일에는 주소와 기준값만 있어야 한다)
function secretsIn(value, where, out = []) {
  if (isObject(value)) for (const [k, v] of Object.entries(value)) { if (SECRET_KEY.test(k)) out.push(`${where} ${k}`); secretsIn(v, `${where} ${k}`, out); }
  else if (Array.isArray(value)) for (const v of value) secretsIn(v, where, out);
  else if (typeof value === 'string' && /^https?:\/\/[^/\s]*:[^/\s]*@/.test(value)) out.push(`${where}(주소에 계정이 들어 있음)`);
  return out;
}

export function exportPack(root, { now = Date.now() } = {}) {
  const items = {}, included = [], missing = [];
  for (const item of PACK_ITEMS) {
    const raw = readJson(join(root, ...item.file.split('/')));
    if (!isObject(raw)) { missing.push(item); continue; }
    const picked = item.keys ? Object.fromEntries(item.keys.filter((k) => raw[k] !== undefined && raw[k] !== '').map((k) => [k, raw[k]])) : raw;
    if (!Object.keys(picked).length) { missing.push(item); continue; }
    items[item.file] = picked; included.push(item);
  }
  const secrets = secretsIn(items, '설정');
  if (secrets.length) throw new Error(`설정 파일에 넣으면 안 되는 값이 있어 내보내지 않았습니다: ${secrets.slice(0, 5).join(', ')}`);
  return { pack: { kind: PACK_KIND, version: 1, createdAt: new Date(now).toISOString(), note: '내부 주소와 기준값만 들어 있습니다. 계정·비밀번호는 없습니다. 회사 밖으로 보내지 마세요.', items }, included, missing };
}

// 공개 묶음에 섞이면 안 되는 값(내부 사이트 주소의 도메인, 구글 시트 식별값). 누구나 아는 주소(네이버 카페 등)는 뺀다
const PUBLIC_DOMAINS = ['naver.com', 'google.com', 'daum.net', 'kakao.com'];
const isPublicHost = (host) => PUBLIC_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
export function packSecrets(root) {
  const out = new Set();
  let pack;
  try { pack = exportPack(root).pack; } catch { return []; }
  const visit = (v) => {
    if (typeof v === 'string' && (v.startsWith('https://') || v.startsWith('http://'))) {
      let u;
      try { u = new URL(v); } catch { return; }
      const parts = u.pathname.split('/');
      const sheet = u.host === 'docs.google.com' ? parts[parts.indexOf('d') + 1] || '' : '';
      if (sheet.length >= 20) out.add(sheet); else if (!isPublicHost(u.hostname.toLowerCase())) out.add(u.host);
    } else if (Array.isArray(v)) v.forEach(visit); else if (isObject(v)) Object.values(v).forEach(visit);
  };
  for (const [file, value] of Object.entries(pack.items)) if (!file.endsWith('현황판/설정.json')) visit(value);
  return [...out];
}

export function checkPack(pack) {
  if (!isObject(pack) || pack.kind !== PACK_KIND || pack.version !== 1 || !isObject(pack.items)) throw new Error('AI Office 설정 파일이 아닙니다(대표가 보낸 설정 파일인지 확인하세요).');
  const known = new Map(PACK_ITEMS.map((i) => [i.file, i]));
  for (const [file, value] of Object.entries(pack.items)) {
    if (!known.has(file)) throw new Error(`설정 파일에 모르는 항목이 있어 가져오지 않았습니다: ${file}`);
    if (!isObject(value)) throw new Error(`설정 파일의 항목 형식이 올바르지 않습니다: ${file}`);
    const item = known.get(file);
    const extra = item.keys ? Object.keys(value).filter((k) => !item.keys.includes(k)) : [];
    if (extra.length) throw new Error(`설정 파일에 모르는 값이 있어 가져오지 않았습니다: ${file} ${extra.join(', ')}`);
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && /^https?:/i.test(v) && !/^https:\/\/[^\s]+$/.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(v)) throw new Error(`설정 파일의 주소는 https://로 시작해야 합니다: ${file} ${k}`);
  }
  const secrets = secretsIn(pack.items, '설정');
  if (secrets.length) throw new Error(`설정 파일에 계정·비밀 값으로 보이는 것이 있어 가져오지 않았습니다: ${secrets.slice(0, 5).join(', ')}`);
  return known;
}

// 받는 PC: 설정 파일의 값을 정해진 파일에만 넣는다. 그 파일의 다른 값(담당자 본인 이름·기억해 둔 값 등)은 건드리지 않는다.
// name: 현황판 담당자 이름(아직 없을 때만 넣는다)
export function importPack(root, pack, { name = '' } = {}) {
  const known = checkPack(pack);
  const written = [], same = [];
  for (const [file, value] of Object.entries(pack.items)) {
    const item = known.get(file), target = join(root, ...file.split('/'));
    const cur = readJson(target), base = isObject(cur) ? cur : {};
    const next = item.fill ? { ...value, ...base } : { ...base, ...value };
    if (isObject(cur) && JSON.stringify(cur) === JSON.stringify(next)) { same.push(item); continue; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileAtomic(target, JSON.stringify(next, null, 1) + '\n');
    written.push(item);
  }
  let managerSet = false;
  const who = String(name || '').trim();
  if (who) {
    const target = join(root, '보관함', '현황판', '설정.json'), cur = readJson(target), base = isObject(cur) ? cur : {};
    if (!String(base.manager || '').trim()) { mkdirSync(dirname(target), { recursive: true }); writeFileAtomic(target, JSON.stringify({ ...base, manager: who }, null, 1) + '\n'); managerSet = true; }
  }
  const erp = typeof pack.items['보관함/상담사관리/도구/설정.json']?.erp === 'string' ? pack.items['보관함/상담사관리/도구/설정.json'].erp : '';
  return { written, same, managerSet, erp, hasVault: existsSync(join(root, '보관함')) };
}
