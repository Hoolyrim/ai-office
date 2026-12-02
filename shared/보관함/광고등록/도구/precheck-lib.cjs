// 광고 등록 도구(real-photo-banner·recommended-theme·subject-banner)가 함께 쓰는 등록 전 확인 흐름.
// 입력 폴더의 엑셀·이미지를 읽어 확정 입력값(JSON)을 쓰고 확인표를 출력한다. 화면을 열지 않고 AI도 쓰지 않는다.
// 읽기·확인표는 프로그램의 lib/hongcafe-*.mjs가 하고, 여기서는 작업 공간·프로그램 위치 찾기와 인자·출력만 맡는다.
//
//   --check                        입력 자료만 점검(시작 전 점검용. 문제없으면 종료 코드 0)
//   --out <확정입력.json>            확정 입력값을 쓰고 확인표를 출력
//   --out <확정입력.json> --dry-run  시험 입력용(화면에 입력만 하고 저장하지 않음)
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const fail = (message) => { console.error(message); process.exit(1); };

// 작업 공간과 프로그램 폴더: 위로 올라가며 .ai-office-workspace 표식을 찾는다
function locate(from) {
  let dir = from;
  for (let i = 0; i < 12; i++) {
    const marker = path.join(dir, '.ai-office-workspace');
    if (fs.existsSync(marker)) {
      const noted = fs.readFileSync(marker, 'utf8').match(/^program:\s*(.+)$/m);
      const program = process.env.AI_OFFICE_PROGRAM || (noted && noted[1].trim());
      if (program) return { workspace: dir, program };
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return fail('작업 공간을 찾지 못했습니다. 이 도구는 작업 공간의 보관함/광고등록/도구 안에서 실행해 주세요.');
}

// 확정 입력값을 업무 폴더(outputs/…) 안에 쓴다. 반환: 작업 공간 기준 경로
function writePayload(workspace, out, payload) {
  const target = path.resolve(workspace, out);
  if (path.relative(path.join(workspace, 'outputs'), target).startsWith('..')) fail('--out 은 업무 폴더(outputs/…) 안의 파일이어야 합니다.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`);
  return path.relative(workspace, target).split(path.sep).join('/');
}

// tool: {
//   name: 배너 이름(안내 문장용), stage: 확인 단계 이름("사전 확인"·"등록 전 확인"),
//   lib: 프로그램 lib 폴더의 모듈 파일, read·preview: 그 모듈의 입력 읽기·확인표 함수 이름,
//   checked(payload, 모듈): --check 때 출력할 한 줄 요약, ready(payload, 모듈): "등록 가능" 뒤에 붙일 말(선택)
// }
async function main(tool, args) {
  const { workspace, program } = locate(__dirname);
  const lib = path.join(program, 'lib', tool.lib);
  if (!fs.existsSync(lib)) fail(`프로그램에 ${tool.name} 등록 기능이 없습니다. 프로그램을 최신으로 맞춘 뒤 다시 실행해 주세요.`);
  const module = await import(pathToFileURL(lib).href);
  const { payload: read, errors, warnings } = await module[tool.read](workspace);

  if (args.includes('--check')) {
    if (errors.length) fail(`${tool.name} 입력 자료에 문제가 있습니다: ${errors.join(' / ')}`);
    console.log(`입력 자료 확인: ${tool.checked(read, module)}, 기간 ${read.startDate} ~ ${read.endDate}`);
    return;
  }
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : '';
  if (!out) fail('--out <확정입력.json> 이 필요합니다(점검만 하려면 --check).');
  const payload = { ...read, dryRun: args.includes('--dry-run'), errors, warnings, createdAt: new Date().toISOString() };
  const written = writePayload(workspace, out, payload);
  console.log(`[${tool.name} ${tool.stage}]`);
  console.log(module[tool.preview]({ payload, errors, warnings }));
  console.log(`확정 입력값: ${written}`);
  if (errors.length) {
    console.log('결과: 등록할 수 없습니다. 위 문제를 고친 뒤 다시 실행해 주세요.');
    process.exit(1);
  }
  console.log(`결과: 등록 가능${tool.ready ? tool.ready(payload, module) : ''}${warnings.length ? ` (확인할 점 ${warnings.length}건)` : ''}`);
}

// 도구 파일이 부르는 곳. 실패하면 사유를 한 줄로 알리고 종료 코드 1로 끝낸다
exports.run = (tool) => main(tool, process.argv.slice(2)).catch((error) => fail(`${tool.stage}에 실패했습니다: ${error.message || error}`));
