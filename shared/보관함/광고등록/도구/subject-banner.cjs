#!/usr/bin/env node
// 주제배너 등록의 등록 전 확인: 보관함/광고등록/주제배너 의 엑셀과 이미지를 읽어 배너별(전체·타로·사주·신점) 확정 입력값을 만든다.
// 화면을 열지 않고 AI도 쓰지 않는다(1초 안에 끝남). 실제 등록은 실행기가 이 파일이 만든 확정 입력값대로 한다.
//
//   node 보관함/광고등록/도구/subject-banner.cjs --check                 입력 자료만 점검(시작 전 점검용. 등록할 배너가 있으면 종료 코드 0)
//   node 보관함/광고등록/도구/subject-banner.cjs --out <확정입력.json>     확정 입력값을 쓰고 등록 전 확인표를 출력
//   node 보관함/광고등록/도구/subject-banner.cjs --out <확정입력.json> --dry-run   시험 입력용(화면에 입력만 하고 제출하지 않음)
//
// 입력: theme_list.xlsx — A2 공통 노출 기간, B~E열(전체·타로·사주·신점)의 2행 배너 제목과 3행 이하 상담사 예명
//       images/ — 01.전체.png, 02.타로.png, 03.사주.png, 04.신점.png (올릴 배너의 것만 있으면 된다)
//       제목과 명단이 모두 빈 배너는 건너뛰고, 일부만 채운 배너는 그 배너만 보류한다.
const count = (payload, status) => payload.banners.filter((banner) => banner.status === status).length;

require('./precheck-lib.cjs').run({
  name: '주제배너',
  stage: '등록 전 확인',
  lib: 'hongcafe-subject.mjs',
  read: 'readSubjectInputs',
  preview: 'subjectPreview',
  checked: (payload, { READY }) => payload.banners.map((banner) => `${banner.kind} ${banner.status}${banner.status === READY ? `(${banner.counselors.length}명)` : ''}`).join(', '),
  ready: (payload, { READY, HOLD }) => `(등록 대상 ${count(payload, READY)}건${count(payload, HOLD) ? `, 보류 ${count(payload, HOLD)}건` : ''})`,
});
