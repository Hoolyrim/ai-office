// 정해진 등록 절차(자동 등록) 목록. 절차를 더할 때는 여기와 lib/hongcafe-common.mjs의 표식(SITE_DRIVERS)에 함께 넣는다.
//   check(작업 공간, 확정 입력값, { aside }): 입력 자료가 확인 때와 같은지 검사하고 등록에 쓸 입력값을 돌려준다
//   register(화면, 입력값, 옵션(hooks·done·twins·aside·root)): 관리자 화면에 입력·저장하고 반영을 확인한다
//   summary(입력값, 결과): 업무 보고에 쓸 요약
//   preview({ payload, errors, warnings }): 실행 전 확인 질문에 보여 줄 확인표
//   dir: 입력 폴더(동명이인 기억 파일 위치)
//   uncertain: 저장 뒤 반영을 확인하지 못했을 때 대표에게 붙이는 안내
import { LIST_BANNER_DRIVER, MAIN_BANNER_DRIVER, REAL_PHOTO_DRIVER, RECOMMENDED_THEME_DRIVER, SUBJECT_BANNER_DRIVER } from './hongcafe-common.mjs';
import { REAL_PHOTO_DIR, REAL_PHOTO_INPUT, REAL_PHOTO_INPUT_DRY, checkRealPhotoPayload, realPhotoPreview, realPhotoSummary, registerRealPhotoBanner, runRealPhotoInput, runRealPhotoInputDry } from './hongcafe-banner.mjs';
import { THEME_DIR, checkThemePayload, registerRecommendedThemes, themePreview, themeSummary } from './hongcafe-theme.mjs';
import { THEME_INPUT, THEME_INPUT_DRY, runThemeInput, runThemeInputDry } from './hongcafe-theme-check.mjs';
import { SUBJECT_DIR, SUBJECT_INPUT, SUBJECT_INPUT_DRY, checkSubjectPayload, registerSubjectBanners, runSubjectInput, runSubjectInputDry, subjectPreview, subjectSummary } from './hongcafe-subject.mjs';
import { LIST_BANNER_DIR, LIST_BANNER_INPUT, LIST_BANNER_INPUT_DRY, checkListBannerPayload, listBannerPreview, listBannerSummary, registerListBanners, runListBannerInput, runListBannerInputDry } from './hongcafe-list-banner.mjs';
import { MAIN_BANNER_DIR, MAIN_BANNER_INPUT, MAIN_BANNER_INPUT_DRY, checkMainBannerPayload, mainBannerPreview, mainBannerSummary, registerMainBanners, runMainBannerInput, runMainBannerInputDry } from './hongcafe-main-banner.mjs';
import { LIST_RECORD, LIST_SELECT_COLLECTOR, LIST_TITLES_CHECK, checkListTitles, runListRecord, runListSelect } from './hongcafe-list.mjs';

// 정해진 기록 절차(자동 기록): 앞 단계의 결과를 회사 관리 시트에 적는다. 직원 없이 실행하고 기록 결과를 단계 산출물로 쓴다.
//   run({ aside, root, inputs, output }) → { summary }
export const STAGE_RECORDERS = {
  [LIST_RECORD]: { run: runListRecord },
};

// 정해진 조회 절차(자동 조회): 사이트 조회 단계를 직원 없이 실행한다. 읽기만 하고 단계 산출물 파일을 쓴다.
//   run({ page, aside, root, target, request, output, signal, onProgress }) → { summary }
export const SITE_COLLECTORS = {
  [LIST_SELECT_COLLECTOR]: { run: runListSelect },
  // 리스트배너 등록 전 확인: 선정 시트의 이력 탭을 읽어 확정 입력값을 쓴다(관리자 화면은 건드리지 않는다)
  [LIST_BANNER_INPUT]: { run: runListBannerInput },
  [LIST_BANNER_INPUT_DRY]: { run: runListBannerInputDry },
  // 메인배너 등록 전 확인: 등록 명단 시트를 읽고, 관리자 화면의 상담사 검색·배너 목록으로 상담사·배너 이미지·이미 등록된 배너를 확인한다(읽기만 한다)
  [MAIN_BANNER_INPUT]: { run: runMainBannerInput },
  [MAIN_BANNER_INPUT_DRY]: { run: runMainBannerInputDry },
  // 추천배너 등록 전 확인: 확정 엑셀·이미지를 읽고 명단의 상담사가 블라인드되지 않고 활동 중인지 관리자 상담사 목록과 대조한다(읽기만 한다)
  [THEME_INPUT]: { run: runThemeInput },
  [THEME_INPUT_DRY]: { run: runThemeInputDry },
  // 진짜사진 배너·주제배너 등록 전 확인: 엑셀·이미지만 읽어 확정 입력값을 쓴다(관리자 화면은 건드리지 않는다)
  [REAL_PHOTO_INPUT]: { run: runRealPhotoInput },
  [REAL_PHOTO_INPUT_DRY]: { run: runRealPhotoInputDry },
  [SUBJECT_INPUT]: { run: runSubjectInput },
  [SUBJECT_INPUT_DRY]: { run: runSubjectInputDry },
};

// 정해진 검사(자동 검사): 직원이 쓴 단계 산출물을 확인한다.
//   check({ root, output, inputs, keep }) → { issues: [고칠 점], summary }. keep이면 남은 문제를 산출물에 적고 넘어간다
export const STAGE_CHECKS = {
  [LIST_TITLES_CHECK]: { check: checkListTitles },
};

export const SITE_DRIVER_RUNNERS = {
  [REAL_PHOTO_DRIVER]: {
    check: checkRealPhotoPayload, register: registerRealPhotoBanner, summary: realPhotoSummary, preview: realPhotoPreview, dir: REAL_PHOTO_DIR,
    uncertain: ' 관리자 배너 목록을 확인한 뒤 "반영 확인" 또는 "미반영 확인, 다시 진행"으로 답해 주세요.',
  },
  [RECOMMENDED_THEME_DRIVER]: {
    check: checkThemePayload, register: registerRecommendedThemes, summary: themeSummary, preview: themePreview, dir: THEME_DIR,
    uncertain: ' 관리자 추천테마 목록을 확인해 주세요. 남은 테마를 이어서 등록하려면 "미반영 확인, 다시 진행"(목록에 이미 있는 테마는 건너뜁니다), 모두 목록에 있으면 "반영 확인"으로 답해 주세요.',
  },
  [SUBJECT_BANNER_DRIVER]: {
    check: checkSubjectPayload, register: registerSubjectBanners, summary: subjectSummary, preview: subjectPreview, dir: SUBJECT_DIR,
    uncertain: ' 관리자 주제배너 목록을 확인해 주세요. 일부만 만들어진 배너가 있으면 관리자 화면에서 정리한 뒤 "미반영 확인, 다시 진행"(등록을 확인한 배너는 건너뜁니다), 모두 반영됐으면 "반영 확인"으로 답해 주세요.',
  },
  [LIST_BANNER_DRIVER]: {
    check: checkListBannerPayload, register: registerListBanners, summary: listBannerSummary, preview: listBannerPreview, dir: LIST_BANNER_DIR,
    uncertain: ' 관리자 리스트배너 목록을 확인해 주세요. 남은 배너를 이어서 등록하려면 "미반영 확인, 다시 진행"(목록에 이미 있는 배너는 건너뜁니다), 모두 목록에 있으면 "반영 확인"으로 답해 주세요.',
  },
  [MAIN_BANNER_DRIVER]: {
    check: checkMainBannerPayload, register: registerMainBanners, summary: mainBannerSummary, preview: mainBannerPreview, dir: MAIN_BANNER_DIR,
    uncertain: ' 관리자 배너 목록을 확인해 주세요. 남은 배너를 이어서 등록하려면 "미반영 확인, 다시 진행"(목록에 이미 있는 배너는 건너뜁니다), 모두 목록에 있으면 "반영 확인"으로 답해 주세요.',
  },
};
