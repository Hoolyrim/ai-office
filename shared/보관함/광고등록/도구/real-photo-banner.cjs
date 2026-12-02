#!/usr/bin/env node
// 진짜사진 진짜상담 배너 등록의 사전 확인: 보관함/광고등록/진짜사진배너 의 엑셀과 이미지를 읽어 확정 입력값을 만든다.
// 화면을 열지 않고 AI도 쓰지 않는다(1초 안에 끝남). 실제 등록은 실행기가 이 파일이 만든 확정 입력값대로 한다.
//
//   node 보관함/광고등록/도구/real-photo-banner.cjs --check                 입력 자료만 점검(시작 전 점검용. 문제없으면 종료 코드 0)
//   node 보관함/광고등록/도구/real-photo-banner.cjs --out <확정입력.json>     확정 입력값을 쓰고 사전 확인표를 출력
//   node 보관함/광고등록/도구/real-photo-banner.cjs --out <확정입력.json> --dry-run   시험 입력용(화면에 입력만 하고 저장하지 않음)
//
// 입력: real_photo_banner_list.xlsx (A2 기간, B3 이하 상담사 예명 최대 20명, C열은 동명이인 구분 글자·선택)
//       real_photo_images/ (JPG·JPEG·PNG·WEBP 최대 20장, 파일 이름 순으로 올림)
require('./precheck-lib.cjs').run({
  name: '진짜사진 배너',
  stage: '사전 확인',
  lib: 'hongcafe-banner.mjs',
  read: 'readRealPhotoInputs',
  preview: 'realPhotoPreview',
  checked: (payload) => `상담사 ${payload.counselors.length}명, 이미지 ${payload.images.length}장`,
});
