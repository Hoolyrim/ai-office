// 예약 화면의 계산: 예약이 어느 업무(가이드·고정 절차)에 묶였는지, 오늘 돌 예약, 아직 넣지 않은 권장 예약, 입력 양식 ↔ 저장 값.
// 화면을 그리는 쪽(inbox.js)과 테스트가 함께 쓴다. 서버에 묻지 않는다.
const REPEAT = /매일|매주|매달|평일마다|주말마다/;
const KST = 9 * 3600e3;
export const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
const text = (v) => String(v || '').trim();

// 가이드의 "지금 한 번" 문장(반복 표현이 없는 첫 예시)과 "정기 예약" 문장들
export const nowText = (guide) => text((guide?.examples || []).map((e) => e.text).find((t) => t && !REPEAT.test(t)));
export const repeatTexts = (guide) => (guide?.examples || []).map((e) => text(e.text)).filter((t) => t && REPEAT.test(t));

// 예약 한 건이 묶인 업무: 고정 절차 이름으로 가이드를 찾고, 없으면 지시문에 가이드의 "지금 한 번" 문장이 들어 있는지로 찾는다
//   kind: 'fixed'(고정 절차로 바로 시작) | 'loose'(가이드와 같은 업무지만 실행 때 AI 비서가 계획) | 'free'(묶인 업무 없음)
export function bindingOf(item, guides = [], recipes = []) {
  const prompt = text(item?.prompt);
  const recipe = item?.recipe ? recipes.find((r) => r.id === item.recipe) || { id: item.recipe, goal: '', toolOnly: false, publishes: false, missing: true } : null;
  let guide = item?.recipe ? guides.find((g) => g.recipe === item.recipe) || null : null;
  if (!guide) {
    const hits = guides.map((g) => [g, nowText(g)]).filter(([, t]) => t && prompt.includes(t)).sort((a, b) => b[1].length - a[1].length);
    guide = hits[0]?.[0] || null;
  }
  const kind = recipe && !recipe.missing ? 'fixed' : guide ? 'loose' : 'free';
  return { kind, guide, recipe: recipe && !recipe.missing ? recipe : null, toolOnly: kind === 'fixed' && recipe.toolOnly === true, publishes: recipe?.publishes === true,
    // 지금 한 번 돌려도 되는가: 고정 절차이고 도구만 돌며(읽기 전용) 밖으로 나가는 일이 없을 때만
    runNow: kind === 'fixed' && recipe.toolOnly === true && recipe.publishes !== true && !!nowText(guide) };
}

// 아직 예약에 없는 권장 예약(가이드의 "정기 예약" 문장). 같은 문장이거나 같은 업무의 예약이 이미 있으면 뺀다
export function suggestions(guides = [], schedules = [], recipes = []) {
  const live = schedules.filter((s) => !s.completed);
  const out = [];
  for (const g of guides) {
    const once = nowText(g);
    if (live.some((s) => (g.recipe && s.recipe === g.recipe) || (once && text(s.prompt).includes(once)))) continue;
    const kind = recipes.find((r) => r.id === g.recipe) || null;
    for (const t of repeatTexts(g)) out.push({ guide: g, text: t, recipe: kind ? g.recipe : '', readOnly: !!kind && kind.toolOnly === true && kind.publishes !== true });
  }
  return out;
}

// 오늘(한국 날짜) 일정: 오늘 이미 돈 회차, 오늘 건너뛴 회차, 오늘 돌 예정인 예약을 시각순으로
//   state: lastRun의 상태 | 'skipped' | 'waiting'
export function todayRows(schedules = [], now = Date.now()) {
  const today = kstDay(now), rows = [];
  for (const item of schedules) {
    const ran = item.lastRun?.slot === today;
    const skipped = !ran && item.lastSkipped?.at && kstDay(Date.parse(item.lastSkipped.at)) === today;
    const due = item.enabled && !item.completed && Number.isFinite(Date.parse(item.nextAt)) && kstDay(Date.parse(item.nextAt)) === today;
    if (ran) rows.push({ item, time: item.time, state: item.lastRun.status || 'starting' });
    else if (skipped && !due) rows.push({ item, time: item.time, state: 'skipped' });
    if (due) rows.push({ item, time: item.time, state: 'waiting' });
  }
  return rows.sort((a, b) => a.time.localeCompare(b.time) || (a.state === 'waiting') - (b.state === 'waiting'));
}

// 챙겨 볼 예약 수: 지난 회차가 실패·중지·답변 필요이거나, 지난 실행보다 뒤에 건너뛴 회차가 있는 켜진 예약
export function problemCount(schedules = []) {
  return schedules.filter((s) => {
    if (s.completed) return false;
    if (['failed', 'stopped', 'needs_reply'].includes(s.lastRun?.status)) return true;
    const skippedAt = Date.parse(s.lastSkipped?.at || ''), ranAt = Date.parse(s.lastRun?.startedAt || '');
    return s.enabled && Number.isFinite(skippedAt) && (!Number.isFinite(ranAt) || skippedAt > ranAt);
  }).length;
}

// 저장된 예약 → 입력 양식의 주기 종류
export function modeOf(item) {
  if (item?.monthDays?.length) return 'monthly';
  if (item?.weekdays?.length) return [1, 2, 3, 4, 5].every((d) => item.weekdays.includes(d)) && item.weekdays.length === 5 ? 'weekdays' : 'weekly';
  if (item?.times === 1) return 'once';
  return 'daily';
}
// 입력 양식 → 저장 값. 잘못됐으면 { error }.  form: { prompt, mode, time, days:[0~6], monthDay, date, recipe, keep? }
//   keep: 고치는 예약의 원래 값(매일 예약의 시작 날짜·횟수는 양식에 없으므로 그대로 둔다)
export function payloadOf(form) {
  const prompt = text(form.prompt);
  if (!prompt) return { error: '맡길 업무를 적어 주세요.' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time || '')) return { error: '시작 시각을 골라 주세요.' };
  const base = { prompt, time: form.time, startDate: null, times: null, weekdays: null, monthDays: null, recipe: form.recipe || '' };
  if (form.mode === 'weekdays') return { ...base, weekdays: [1, 2, 3, 4, 5] };
  if (form.mode === 'weekly') { const days = [...new Set((form.days || []).map(Number))].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b); return days.length ? { ...base, weekdays: days } : { error: '요일을 하나 이상 골라 주세요.' }; }
  if (form.mode === 'monthly') { const day = Number(form.monthDay); return Number.isInteger(day) && day >= 1 && day <= 31 ? { ...base, monthDays: [day] } : { error: '매달 며칠에 할지 1~31로 적어 주세요.' }; }
  if (form.mode === 'once') return /^\d{4}-\d{2}-\d{2}$/.test(form.date || '') ? { ...base, startDate: form.date, times: 1 } : { error: '날짜를 골라 주세요.' };
  const keep = form.keep && modeOf(form.keep) === 'daily' ? form.keep : null;
  return { ...base, startDate: keep?.startDate || null, times: keep?.times || null };
}
// 양식에서 고른 업무와 적은 지시로 묶을 고정 절차를 정한다: 고른 가이드의 문장이 지시에 그대로 있으면 그 절차, 고치는 중이고 지시를 안 바꿨으면 원래 절차, 아니면 묶지 않는다
export function recipeFor(prompt, guide, original = null) {
  const p = text(prompt), once = nowText(guide);
  if (guide?.recipe && once && p.includes(once)) return guide.recipe;
  if (original?.recipe && text(original.prompt) === p) return original.recipe;
  return '';
}
