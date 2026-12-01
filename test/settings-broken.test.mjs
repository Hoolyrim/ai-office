// 리뷰 지적: 회사 설정 파일(org/company.json)이 깨지면 화면 갱신 타이머에서 예외가 나 서버가 통째로 꺼졌다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../dashboard/server.mjs';
import { appendEvent } from '../lib/events.mjs';

test('회사 설정 파일이 깨져도 서버는 켜져 있고, 화면 상태에 사유를 싣는다', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-settings-broken-'));
  mkdirSync(join(root, 'org'));
  writeFileSync(join(root, 'org/departments.json'), JSON.stringify([{ id: 'dev', name: '개발부' }]));
  writeFileSync(join(root, 'org/roster.json'), JSON.stringify([{ id: 'dev-1', name: '이대리', department: 'dev' }]));
  const company = join(root, 'org/company.json');
  writeFileSync(company, JSON.stringify({ mode: 'claude', chief: { engine: 'claude', model: 'opus', effort: 'high' } }));
  const missing = join(root, 'no-cli');
  const server = await startServer({ root, port: 0, quiet: true, env: { ...process.env, CLAUDE_BIN: missing, CODEX_BIN: missing } });
  const base = `http://127.0.0.1:${server.port}`;
  let stream;
  t.after(async () => {
    stream?.destroy();
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const state = async () => { const res = await fetch(base + '/api/state'); assert.equal(res.status, 200); return res.json(); };
  assert.equal((await state()).settings.mode, 'claude');

  // 화면이 열려 있는 상태(SSE 연결)에서 파일이 깨진다
  const frames = [];
  await new Promise((resolve, reject) => {
    stream = http.get(base + '/api/stream', (res) => { res.setEncoding('utf8'); res.on('data', (chunk) => frames.push(chunk)); resolve(); });
    stream.on('error', reject);
  });
  for (const broken of ['{ "mode": "claude", ', JSON.stringify({ mode: '없는 모드' })]) {
    writeFileSync(company, broken);
    frames.length = 0;
    appendEvent(root, { engine: 'claude', session: 's', instance: 's', kind: 'flow.notice', summary: `갱신 ${broken.length}` });
    const deadline = Date.now() + 10000;
    while (!frames.join('').includes('settingsError') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const s = await state();
    assert.match(s.settingsError, /회사 설정 파일\(org\/company\.json\)을 읽지 못했습니다/);
    assert.equal(s.settings.mode, 'claude', '마지막으로 읽힌 설정을 보여 준다');
    assert.match(frames.join(''), /settingsError/, '열려 있는 화면에도 알린다');
  }
  // 파일을 고치면 안내가 사라진다
  writeFileSync(company, JSON.stringify({ mode: 'auto' }));
  const fixed = await state();
  assert.equal(fixed.settingsError, undefined);
  assert.equal(fixed.settings.mode, 'auto');
});
