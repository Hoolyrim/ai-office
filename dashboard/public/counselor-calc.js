// 현황판 상담사 화면의 계산: 챙겨야 할 신호(매출·접속 급감, 미답 후기, 부재중, 위험 단골)와 줄 세우기. AI를 쓰지 않는다.
// 기준 값은 화면에서 그대로 설명할 수 있게 한곳에 둔다.
export const RULES = Object.freeze({
  salesFloor: 100000,   // 전주 매출이 이 값 이상일 때만 급감·급상승을 따진다(원)
  salesDrop: 0.3,       // 전주 대비 30% 넘게 줄면 매출 급감
  salesJump: 0.5,       // 전주 대비 50% 넘게 늘면 급상승
  hoursFloor: 5,        // 전주 접속이 이 시간 이상일 때만 접속 급감을 따진다
  hoursDrop: 0.5,       // 전주 대비 절반 넘게 줄면 접속 급감
  missedMin: 5,         // 부재중이 이 건수 이상이고 받은 상담보다 많으면 부재중 많음
  riskMin: 5,           // 이탈 위험 단골이 이 인원 이상이고
  riskShare: 0.5,       // 단골의 절반 이상이면 이탈 위험 단골 많음
  callsMin: 10,         // 최근 30일 통화가 이 건수 이상이고
  callRate: 0.6,        // 성공률이 60% 아래면 통화 연결 낮음
});

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const prevOf = (cur, diff) => (n(cur) == null || n(diff) == null ? null : cur - diff);
export const rate = (cur, base) => (n(cur) == null || !n(base) ? null : ((cur - base) / base) * 100);

// 신호 목록: { id, label, tone: 'bad'|'warn'|'good', why }
export function flagsOf(c, rules = RULES) {
  const out = [], w = c?.week || {};
  const prevSales = prevOf(w.sales, w.salesDiff), prevHours = prevOf(w.hours, w.hoursDiff);
  if (prevSales != null && prevSales >= rules.salesFloor) {
    const r = w.salesDiff / prevSales;
    if (r <= -rules.salesDrop) out.push({ id: 'sales-drop', label: '매출 급감', tone: 'bad', why: `전주 대비 ${Math.round(r * 100)}%` });
    else if (r >= rules.salesJump) out.push({ id: 'sales-jump', label: '매출 급상승', tone: 'good', why: `전주 대비 +${Math.round(r * 100)}%` });
  }
  if (n(w.hours) === 0 && (prevHours || 0) > 0) out.push({ id: 'no-access', label: '접속 없음', tone: 'bad', why: `전주 ${prevHours.toFixed(1)}시간 → 0시간` });
  else if (prevHours != null && prevHours >= rules.hoursFloor && w.hoursDiff / prevHours <= -rules.hoursDrop) out.push({ id: 'hours-drop', label: '접속 급감', tone: 'warn', why: `전주 대비 ${Math.round((w.hoursDiff / prevHours) * 100)}%` });
  if ((n(w.unanswered) || 0) > 0) out.push({ id: 'unanswered', label: '미답 후기', tone: 'warn', why: `${w.unanswered}건` });
  if ((n(w.missed) || 0) >= rules.missedMin && w.missed > (n(w.consults) || 0)) out.push({ id: 'missed', label: '부재중 많음', tone: 'warn', why: `부재중 ${w.missed}건 · 상담 ${n(w.consults) || 0}건` });
  const risk = n(c?.analysis?.riskCount) || 0, vip = n(c?.analysis?.vipTotal) || 0;
  if (risk >= rules.riskMin && vip > 0 && risk / vip >= rules.riskShare) out.push({ id: 'risk', label: '이탈 위험 단골 많음', tone: 'warn', why: `단골 ${vip}명 중 ${risk}명` });
  // 아테나에서 읽은 값: 강등·승급 예정, 통화 연결
  const a = c?.athena || null;
  if (a?.demote) { const soon = /예정/.test(a.demote.state || ''); out.push({ id: 'demote', label: soon ? '강등 예정' : '강등 보류', tone: soon ? 'bad' : 'warn', why: [a.demote.from && a.demote.to ? `${a.demote.from} → ${a.demote.to}` : a.demote.to, a.demote.date].filter(Boolean).join(' · ') }); }
  else if (/^강등 대상/.test(a?.stage?.next || '')) out.push({ id: 'demote', label: '강등 대상', tone: 'warn', why: `다음 달 ${a.stage.next}` });
  if (a?.promo) out.push({ id: 'promo', label: '승급 예정', tone: 'good', why: [a.promo.from && a.promo.to ? `${a.promo.from} → ${a.promo.to}` : a.promo.to, a.promo.date].filter(Boolean).join(' · ') });
  const calls = n(a?.calls?.all) || 0, okCalls = n(a?.calls?.ok) || 0;
  if (calls >= rules.callsMin && okCalls / calls < rules.callRate) out.push({ id: 'call-low', label: '통화 연결 낮음', tone: 'warn', why: `최근 30일 ${calls}건 중 성공 ${Math.round((okCalls / calls) * 100)}%` });
  return out;
}

const WEIGHT = { bad: 100, warn: 10, good: 0 };
// 챙길 순서: 나쁜 신호 → 주의 신호 → 현황판에 올라 있는 확인 안 한 일 → 지난주 매출 큰 순
export function attentionScore(c, rules = RULES) {
  const flags = flagsOf(c, rules);
  const open = (c?.todo || []).filter((t) => !t.acked).length;
  return flags.reduce((s, f) => s + WEIGHT[f.tone], 0) + open * 5;
}
export function sortCounselors(list, by = 'attention', rules = RULES) {
  const rows = [...(list || [])];
  const sales = (c) => n(c.week?.sales) ?? -1;
  if (by === 'sales') return rows.sort((a, b) => sales(b) - sales(a) || a.nick.localeCompare(b.nick, 'ko'));
  if (by === 'drop') return rows.sort((a, b) => (n(a.week?.salesDiff) ?? 0) - (n(b.week?.salesDiff) ?? 0) || a.nick.localeCompare(b.nick, 'ko'));
  if (by === 'stage') return rows.sort((a, b) => (stageOf(b).stage ?? -1) - (stageOf(a).stage ?? -1) || sales(b) - sales(a) || a.nick.localeCompare(b.nick, 'ko'));
  if (by === 'name') return rows.sort((a, b) => a.nick.localeCompare(b.nick, 'ko'));
  return rows.sort((a, b) => attentionScore(b, rules) - attentionScore(a, rules) || sales(b) - sales(a) || a.nick.localeCompare(b.nick, 'ko'));
}
// 목록 위 요약: 신호별 인원
export function summarize(list, rules = RULES) {
  const count = {};
  for (const c of list || []) for (const f of flagsOf(c, rules)) count[f.id] = (count[f.id] || 0) + 1;
  const total = (list || []).reduce((s, c) => s + (n(c.week?.sales) || 0), 0);
  const prev = (list || []).reduce((s, c) => s + (prevOf(c.week?.sales, c.week?.salesDiff) || 0), 0);
  return { people: (list || []).length, sales: total, prevSales: prev, count };
}
// 주별 기록을 막대용 값으로(가장 큰 값 대비 비율)
export function trend(history, key) {
  const rows = (history || []).filter((h) => n(h[key]) != null);
  const max = Math.max(0, ...rows.map((h) => h[key]));
  return rows.map((h) => ({ w: h.w, value: h[key], ratio: max > 0 ? h[key] / max : 0 }));
}

// 등급 글자("퍼플 3단계")를 그룹과 단계로. 단계를 읽지 못하면 stage는 null
export function stageOf(c) {
  const text = String(c?.grade || '').trim();
  const m = text.match(/(\d+)\s*단계/);
  return { group: text.replace(/\s*\d+\s*단계.*$/, '').trim(), stage: m ? Number(m[1]) : null };
}
// 그룹(빈 값이면 전체)·단계(빈 값이면 전체)로 거른다
export function filterStage(list, group = '', stage = '') {
  return (list || []).filter((c) => { const s = stageOf(c); return (!group || s.group === group) && (stage === '' || stage == null || s.stage === Number(stage)); });
}
// 단계별 요약: 낮은 단계부터 { stage, people, sales, prevSales, flagged(나쁜·주의 신호가 있는 사람) }. 단계를 읽지 못한 사람은 맨 끝(stage null)
export function stageSummary(list, rules = RULES) {
  const map = new Map();
  for (const c of list || []) {
    const { stage } = stageOf(c);
    const row = map.get(stage) || { stage, people: 0, sales: 0, prevSales: 0, flagged: 0 };
    row.people += 1; row.sales += n(c.week?.sales) || 0; row.prevSales += prevOf(c.week?.sales, c.week?.salesDiff) || 0;
    if (flagsOf(c, rules).some((f) => f.tone !== 'good')) row.flagged += 1;
    map.set(stage, row);
  }
  return [...map.values()].sort((a, b) => (a.stage == null) - (b.stage == null) || a.stage - b.stage);
}
