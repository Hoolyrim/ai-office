#!/usr/bin/env node
// 추천배너(추천테마) 등록의 등록 전 확인: 보관함/광고등록/추천테마 의 확정 엑셀과 이미지를 읽어 확정 입력값을 만든다.
// 화면을 열지 않고 AI도 쓰지 않는다(1초 안에 끝남). 실제 등록은 실행기가 이 파일이 만든 확정 입력값대로 한다.
//
//   node 보관함/광고등록/도구/recommended-theme.cjs --check                 입력 자료만 점검(시작 전 점검용. 문제없으면 종료 코드 0)
//   node 보관함/광고등록/도구/recommended-theme.cjs --out <확정입력.json>     확정 입력값을 쓰고 등록 전 확인표를 출력
//   node 보관함/광고등록/도구/recommended-theme.cjs --out <확정입력.json> --dry-run   시험 입력용(화면에 입력만 하고 저장하지 않음)
//
// 입력: 추천테마 폴더의 엑셀(.xlsx) 하나 — 공통설정(A2 연도), 명단(테마 주제·노출일자·분야·단계·상담사명), 테마설정(테마번호·테마명·이미지번호·추천대상1·2)
//       02_배너이미지/ (이미지번호와 같은 이름의 JPG·JPEG·PNG·WEBP, 번호마다 한 개)
require('./precheck-lib.cjs').run({
  name: '추천배너',
  stage: '등록 전 확인',
  lib: 'hongcafe-theme.mjs',
  read: 'readThemeInputs',
  preview: 'themePreview',
  checked: (payload) => `주제 ${payload.themes.length}개, 상담사 ${payload.themes.reduce((total, theme) => total + theme.counselors.length, 0)}명`,
});
