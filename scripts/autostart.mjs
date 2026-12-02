#!/usr/bin/env node
// PC를 켜고 로그인하면 서버가 저절로 켜지게 한다.
//   npm run office:autostart                 등록(이미 있으면 지금 폴더로 다시 등록)
//   npm run office:autostart -- --status     상태만 본다
//   npm run office:autostart -- --off        해제
//   npm run office:autostart -- --port 4790  서버 옵션을 함께 기억한다(--port, --workspace, --host)
import { autostartStatus, disableAutostart, enableAutostart } from '../lib/autostart.mjs';

function main() {
  const args = process.argv.slice(2);
  try {
    if (args.includes('--status')) {
      const s = autostartStatus();
      if (!s.supported) console.log('자동 시작: 이 PC에서는 지원하지 않습니다(Windows 전용). 로그인한 뒤 "서버 켜줘"라고 하면 됩니다.');
      else if (!s.enabled) console.log('자동 시작: 꺼짐 — 켜려면 npm run office:autostart');
      else if (s.here === false) console.log(`자동 시작: 켜짐, 그런데 다른 폴더(${s.program})를 가리킵니다 — npm run office:autostart로 다시 등록하세요`);
      else console.log('자동 시작: 켜짐 — Windows에 로그인하면 서버가 저절로 켜집니다');
      return 0;
    }
    if (args.includes('--off')) {
      console.log(disableAutostart() ? '자동 시작을 껐습니다. 지금 켜져 있는 서버는 그대로 둡니다.' : '자동 시작은 원래 꺼져 있습니다.');
      return 0;
    }
    const bad = args.filter((a, i) => a.startsWith('--') && !/^--(port|workspace|host)(=|$)/.test(a) || !a.startsWith('--') && !/^--(port|workspace|host)$/.test(args[i - 1] || ''));
    if (bad.length) { console.error(`알 수 없는 옵션: ${bad.join(' ')}\n사용법: npm run office:autostart [-- --status | --off | --port <번호>]`); return 1; }
    enableAutostart({ serverArgs: args });
    console.log('자동 시작을 켰습니다. 다음부터 Windows에 로그인하면 서버가 저절로 켜집니다(1분쯤 걸릴 수 있습니다).');
    console.log('끄려면 npm run office:autostart -- --off');
    return 0;
  } catch (err) {
    console.error(`오류: ${err.message}`);
    return 1;
  }
}

process.exitCode = main();
