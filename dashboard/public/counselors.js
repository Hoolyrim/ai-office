// 현황판 상담사 화면: /api/board/counselors 가 주는 담당 상담사의 실적·주별 기록·챙길 것·광고 이력을 그린다.
// 왼쪽은 챙길 순서로 세운 목록, 오른쪽은 고른 한 명. 신호 계산은 counselor-calc.js가 한다(AI 없음).
import { RULES, filterStage, flagsOf, rate, sortCounselors, stageOf, stageSummary, summarize, trend } from './counselor-calc.js';

const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="office-token"]')?.content || '';
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
try { const theme = localStorage.getItem('ai-office-theme-v2'); if (theme) document.documentElement.dataset.theme = theme; } catch { /* 저장 불가 환경은 기본 테마 */ }

async function api(method, path, body) {
  const init = { method, headers: { 'X-Office-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' } };
  if (method !== 'GET') init.body = JSON.stringify(body ?? {});
  let res;
  try { res = await fetch(path, init); } catch { throw new Error('서버에 연결할 수 없어요. 대시보드 서버가 켜져 있는지 확인해 주세요.'); }
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) throw new Error(data?.error || `요청이 실패했어요 (HTTP ${res.status})`);
  return data;
}
function notice(message, error = false) {
  $('csNotice').textContent = message || '';
  $('csNotice').hidden = !message;
  $('csNotice').classList.toggle('is-error', !!error);
}
const stamp = (value) => { const at = Date.parse(value); if (!Number.isFinite(at)) return ''; const k = new Date(at + 9 * 3600e3); return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`; };
const won = (v) => (v == null ? '–' : `${Math.round(v).toLocaleString('ko-KR')}원`);
const cnt = (v, unit = '건') => (v == null ? '–' : `${v.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}${unit}`);
const signed = (v, fmt) => (v == null ? '–' : Math.abs(v) < 1e-9 ? '변동 없음' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}`);
const dir = (v) => (v == null || Math.abs(v) < 1e-9 ? '' : v > 0 ? ' is-up' : ' is-down');
const pct = (v) => (v == null ? '' : ` (${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%)`);
const weekName = (w) => `${Number(w.slice(5, 7))}/${Number(w.slice(8, 10))}`;

let data = null, runNotice = false;
const state = { sel: '', sort: 'attention', query: '', only: '', group: '', stage: '' };
try { state.sort = localStorage.getItem('ai-office-counselor-sort') || 'attention'; } catch { /* 기본 정렬 */ }

const flagChips = (c) => flagsOf(c).map((f) => `<span class="cs-flag is-${f.tone}" title="${esc(f.why)}">${esc(f.label)}</span>`).join('');
function visible() {
  const q = state.query.trim().toLowerCase();
  let rows = filterStage(data.counselors, state.group, state.stage);
  if (q) rows = rows.filter((c) => `${c.nick} ${c.cat} ${c.grade}`.toLowerCase().includes(q));
  if (state.only === 'todo') rows = rows.filter((c) => c.todo.some((t) => !t.acked));
  else if (state.only) rows = rows.filter((c) => flagsOf(c).some((f) => f.id === state.only));
  return sortCounselors(rows, state.sort);
}

function listHtml(rows) {
  if (!rows.length) return '<p class="cs-empty">조건에 맞는 상담사가 없습니다.</p>';
  return `<ul class="cs-list" role="listbox" aria-label="담당 상담사">${rows.map((c) => {
    const open = c.todo.filter((t) => !t.acked).length;
    return `<li><button type="button" class="cs-row${c.nick === state.sel ? ' is-on' : ''}" role="option" aria-selected="${c.nick === state.sel}" data-sel="${esc(c.nick)}">
      <span class="cs-row-main"><strong>${esc(c.nick)}</strong><span class="cs-row-sub">${esc([c.cat, c.grade].filter(Boolean).join(' · '))}</span></span>
      <span class="cs-row-num"><span>${esc(won(c.week.sales))}</span><span class="cs-diff${dir(c.week.salesDiff)}">${esc(signed(c.week.salesDiff, won))}</span></span>
      <span class="cs-row-flags">${flagChips(c)}${open ? `<span class="cs-flag is-todo">챙길 것 ${open}</span>` : ''}</span></button></li>`;
  }).join('')}</ul>`;
}

function bars(history, key, fmt, label) {
  const rows = trend(history, key).slice(-12);
  if (rows.length < 2) return `<div class="cs-trend"><h4>${esc(label)}</h4><p class="cs-muted">기록이 ${rows.length}주뿐입니다. 갱신할 때마다 한 주씩 쌓입니다.</p></div>`;
  return `<div class="cs-trend"><h4>${esc(label)} <span class="cs-muted">최근 ${rows.length}주</span></h4><div class="cs-bars" role="img" aria-label="${esc(`${label} 추이: ${rows.map((r) => `${weekName(r.w)} ${fmt(r.value)}`).join(', ')}`)}">${rows.map((r) => `<div class="cs-bar" title="${esc(`${r.w} 주 · ${fmt(r.value)}`)}"><i style="height:${Math.max(3, Math.round(r.ratio * 100))}%"></i><span>${esc(weekName(r.w))}</span></div>`).join('')}</div></div>`;
}
const stat = (label, value, diff = '', cls = '') => `<div class="cs-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong>${diff ? `<em class="cs-diff${cls}">${esc(diff)}</em>` : ''}</div>`;

// 아테나에서 읽은 값: 단계 진행, 노출 점수, 통화 품질, 최근 메모
function athenaHtml(c) {
  const a = c.athena, meta = data.athena;
  if (!a) return `<h3>단계·점수·통화 <span class="cs-muted">아테나</span></h3><p class="cs-muted">${meta ? '아테나에서 이 상담사의 값을 찾지 못했습니다.' : '아직 읽어 둔 값이 없습니다. 대화에서 "아테나 단계·신고 확인해줘"라고 하면 읽어 옵니다.'}</p>`;
  const st = a.stage, months = meta?.months || [];
  const line = (b, word) => (b?.amount ? `${word} 월 ${won(b.amount)}${b.months ? ` · 연속 ${b.months}개월` : ''}` : '');
  const mark = (v) => (v == null || !st ? ['', ''] : st.up?.amount && v >= st.up.amount ? ['승급 기준 넘음', ' is-up'] : st.down?.amount && v < st.down.amount ? ['강등 기준 아래', ' is-down'] : ['', '']);
  const stage = st ? `<h3>단계 진행 <span class="cs-muted">아테나 단계현황 · ${esc(stamp(meta?.updatedAt))} 기준</span></h3>
    <p class="cs-stageline"><strong>${esc(st.now || c.grade)}</strong>${st.share != null ? ` <span class="cs-muted">수익율 ${st.share}%</span>` : ''}${st.next ? ` · 다음 달 <strong class="${/강등/.test(st.next) ? 'cs-bad' : ''}">${esc(st.next)}</strong>` : ''}</p>
    ${a.demote ? `<p class="cs-note is-bad"><strong>${esc(a.demote.state)}</strong> ${esc([a.demote.from && a.demote.to ? `${a.demote.from} → ${a.demote.to}` : a.demote.to, a.demote.date, a.demote.reason].filter(Boolean).join(' · '))}</p>` : ''}
    ${a.promo ? `<p class="cs-note is-good"><strong>${esc(a.promo.state)}</strong> ${esc([a.promo.from && a.promo.to ? `${a.promo.from} → ${a.promo.to}` : a.promo.to, a.promo.date].filter(Boolean).join(' · '))}</p>` : ''}
    <div class="cs-stats">${st.sales.map((v, i) => { const last = i === st.sales.length - 1, [tag, cls] = mark(v); return stat(months[i] ? `${Number(months[i].slice(5))}월${last ? ' (진행 중)' : ''}` : '', won(v), last ? '' : tag, cls); }).join('')}</div>
    <p class="cs-muted">${esc([line(st.up, '승급 기준'), line(st.down, '강등 기준')].filter(Boolean).join(' / ') || '기준 값이 없습니다(파트너 미계약 등).')}</p>` : '';
  const sc = (v, label) => (v ? stat(`${label} 순위`, v.rank != null ? `${v.rank}위` : '–', v.of ? `${v.of}명 중` : '') + stat(`${label} 총점(최근 4주)`, cnt(v.total[0], '점'), `상담시간 ${v.time[0] ?? 0} · 매출 ${v.sales[0] ?? 0} · 후기답변 ${v.review[0] ?? 0}`) + stat(`${label} 지난주 → 이번 주`, `${v.total[1] ?? 0} → ${v.total[2] ?? 0}점`) : '');
  const score = a.score && (a.score.call || a.score.chat) ? `<h3>노출 점수 <span class="cs-muted">아테나 점수현황</span></h3><div class="cs-stats">${sc(a.score.call, '전화')}${sc(a.score.chat, '채팅')}</div>` : '';
  const k = a.calls, low = k && k.all >= RULES.callsMin && (k.ok || 0) / k.all < RULES.callRate;
  const calls = k ? `<h3>통화 품질 <span class="cs-muted">${esc(meta?.callsFrom || '')} ~ ${esc(meta?.callsTo || '')}</span></h3><div class="cs-stats">${stat('전체 통화', cnt(k.all))}${stat('성공률', k.all ? `${Math.round(((k.ok || 0) / k.all) * 100)}%` : '–', low ? '연결 낮음' : '', low ? ' is-down' : '')}${stat('실패', cnt(k.fail))}${stat('30초 미만', cnt(k.short))}</div>` : '';
  const memo = `<h3>최근 메모 <span class="cs-muted">아테나 상담사 메모 · 최근 180일${a.memo?.count ? ` ${a.memo.count}건` : ''}</span></h3>${a.memo?.last?.length ? `<ul class="cs-todo">${a.memo.last.map((m) => `<li><strong>${esc(m.date)}</strong><span class="cs-flag is-todo">${esc(m.type)}</span><span class="cs-memo">${esc(m.text)}</span></li>`).join('')}</ul>` : '<p class="cs-muted">최근 180일에 남긴 메모가 없습니다.</p>'}`;
  return stage + score + calls + memo;
}

function detailHtml(c) {
  if (!c) return '<section class="cs-detail cs-detail-empty"><p>왼쪽에서 상담사를 고르면 한 명의 내용을 봅니다.</p></section>';
  const w = c.week, m = c.month, a = c.analysis, flags = flagsOf(c);
  const mDiff = m.sales != null && m.prevSales != null ? m.sales - m.prevSales : null;
  const cDiff = m.consults != null && m.prevConsults != null ? m.consults - m.prevConsults : null;
  const prevSales = w.sales != null && w.salesDiff != null ? w.sales - w.salesDiff : null;
  const todo = c.todo.length ? `<ul class="cs-todo">${c.todo.map((t) => `<li class="${t.acked ? 'is-acked' : ''}"><strong>${esc(t.card)}</strong>${t.isNew ? '<span class="cs-flag is-todo">새로</span>' : ''}${t.acked ? '<span class="cs-muted">확인함</span>' : ''}<span class="cs-muted">${esc([t.sub, t.date].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul><p class="cs-muted">확인 표시는 <a href="board.html">챙길 것</a> 화면에서 합니다.</p>` : '<p class="cs-muted">지금 현황판에 올라 있는 일이 없습니다.</p>';
  const ads = c.ads.length ? `<ul class="cs-ads">${c.ads.map((x) => `<li><strong>${esc(x.start)} 주</strong><span>${esc([x.banner, x.group, x.channel].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>` : '<p class="cs-muted">AI 오피스에서 확정한 광고 기록이 없습니다(구글 시트에만 있는 예전 기록은 여기 나오지 않습니다).</p>';
  return `<section class="cs-detail" aria-label="${esc(c.nick)} 상담사">
    <header class="cs-head"><h2 tabindex="-1" id="csName">${esc(c.nick)}</h2><span class="cs-muted">${esc([c.cat, c.grade].filter(Boolean).join(' · '))}</span></header>
    ${flags.length ? `<ul class="cs-why">${flags.map((f) => `<li class="is-${f.tone}"><strong>${esc(f.label)}</strong> ${esc(f.why)}</li>`).join('')}</ul>` : '<p class="cs-ok">지난주 실적에서 따로 챙길 신호가 없습니다.</p>'}
    <h3>지난주 <span class="cs-muted">${esc(data.periods.week)}</span></h3>
    <div class="cs-stats">
      ${stat('매출', won(w.sales), `${signed(w.salesDiff, won)}${pct(rate(w.sales, prevSales))}`, dir(w.salesDiff))}
      ${stat('상담', cnt(w.consults), signed(w.consultsDiff, (v) => cnt(v)), dir(w.consultsDiff))}
      ${stat('접속', cnt(w.hours, '시간'), signed(w.hoursDiff, (v) => cnt(v, '시간')), dir(w.hoursDiff))}
      ${stat('부재중', cnt(w.missed))}
      ${stat('미답 후기', cnt(w.unanswered))}
    </div>
    <h3>이번 달 <span class="cs-muted">${esc(data.periods.month)} · 지난달 같은 기간과 비교</span></h3>
    <div class="cs-stats">
      ${stat('매출', won(m.sales), `${signed(mDiff, won)}${pct(rate(m.sales, m.prevSales))}`, dir(mDiff))}
      ${stat('상담', cnt(m.consults), signed(cDiff, (v) => cnt(v)), dir(cDiff))}
    </div>
    <div class="cs-trends">${bars(c.history, 'sales', won, '주 매출')}${bars(c.history, 'hours', (v) => cnt(v, '시간'), '주 접속')}</div>
    <h3>고객·후기 <span class="cs-muted">ERP 분석 화면 기준</span></h3>
    ${a ? `<div class="cs-stats">
      ${stat('단골(30일)', cnt(a.regulars30, '명'))}
      ${stat('재방문율', a.revisitRate == null ? '–' : `${a.revisitRate.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%`)}
      ${stat('이탈 위험 단골', cnt(a.riskCount, '명'), a.riskDaysMax != null && a.riskCount ? `마지막 상담 뒤 최대 ${a.riskDaysMax}일` : '')}
      ${stat('30일 상담', cnt(a.consults30), a.avgSeconds != null ? `평균 ${Math.round(a.avgSeconds / 60)}분` : '')}
      ${stat('후기 평점', a.reviewAvg == null ? '–' : a.reviewAvg.toFixed(2), a.reviewCount != null ? `${a.reviewCount}건` : '')}
    </div>${a.accessPeak || a.callPeak ? `<p class="cs-muted">${esc([a.accessPeak && `접속이 많은 시간 ${a.accessPeak}`, a.callPeak && `상담이 많은 시간 ${a.callPeak}`].filter(Boolean).join(' · '))}</p>` : ''}` : '<p class="cs-muted">지난주와 이번 달에 상담이 없어 분석 자료를 읽지 않았습니다.</p>'}
    ${athenaHtml(c)}
    <h3>챙길 것 <span class="cs-muted">현황판</span></h3>${todo}
    <h3>광고 이력</h3>${ads}
  </section>`;
}

function render() {
  if (!data) return;
  const main = $('csMain');
  $('csSub').textContent = data.updatedAt ? `담당 ${data.manager || '–'} · ${stamp(data.updatedAt)} 기준 · 지난주 ${data.periods.week}` : '담당 상담사 한 명 한 명의 실적·챙길 것·광고 이력을 한곳에서 봅니다.';
  if (!runNotice) notice(data.error ? `마지막 갱신에 실패했습니다(${stamp(data.error.at)}): ${data.error.message}\n아래는 그 전에 읽은 내용입니다.` : '', !!data.error);
  if (!data.counselors.length) {
    main.innerHTML = '<section class="sl-sec"><h2>아직 읽어 둔 상담사 자료가 없습니다</h2><p class="cs-muted">위의 "지금 확인"을 누르거나 대화에서 "상담사 현황 갱신해줘"라고 하면 ERP에서 담당 상담사의 실적을 읽어 옵니다(1~2분). 이 PC의 Aside 브라우저에서 ERP에 로그인돼 있어야 합니다.</p></section>';
    return;
  }
  if (!data.counselors.some((c) => c.nick === state.sel)) state.sel = '';
  // 단계별 보기: 그룹(그린·퍼플)과 단계로 먼저 거르고, 위 요약과 신호 수도 그 범위로 센다
  const groups = [...new Set(data.counselors.map((c) => stageOf(c).group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  if (state.group && !groups.includes(state.group)) state.group = '';
  const inGroup = filterStage(data.counselors, state.group), stages = stageSummary(inGroup);
  if (state.stage !== '' && !stages.some((r) => r.stage === Number(state.stage))) state.stage = '';
  const base = filterStage(inGroup, '', state.stage);
  if (state.only && state.only !== 'todo' && !base.some((c) => flagsOf(c).some((f) => f.id === state.only))) state.only = '';
  const scope = [state.group, state.stage !== '' ? `${state.stage}단계` : ''].filter(Boolean).join(' ') || '담당';
  const stageRow = (r) => { const on = state.stage !== '' && Number(state.stage) === r.stage, diff = r.sales - r.prevSales;
    return `<button type="button" class="cs-stage${on ? ' is-on' : ''}" data-stage="${r.stage == null ? '' : r.stage}" aria-pressed="${on}"${r.stage == null ? ' disabled' : ''}><strong>${r.stage == null ? '단계 없음' : `${r.stage}단계`}</strong><span class="cs-stage-n">${r.people}명</span><span class="cs-stage-sales">${esc(won(r.sales))}</span><span class="cs-diff${dir(diff)}">${esc(signed(diff, won))}${esc(pct(rate(r.sales, r.prevSales)))}</span><span class="cs-stage-flag">${r.flagged ? `챙길 신호 ${r.flagged}명` : ''}</span></button>`; };
  const sum = summarize(base), rows = visible();
  const chip = (id, label, count) => (count ? `<button type="button" class="${state.only === id ? 'is-on' : ''}" data-only="${id}" aria-pressed="${state.only === id}">${esc(label)} ${count}</button>` : '');
  const todoPeople = base.filter((c) => c.todo.some((t) => !t.acked)).length;
  const keep = document.activeElement?.id === 'csQuery' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  const listTop = main.querySelector('.cs-side-list')?.scrollTop || 0;
  main.innerHTML = `<section class="sl-sec cs-sum">
      <div class="sl-hero"><div class="sl-hero-main"><span class="sl-hero-label">${esc(scope)} ${sum.people}명 지난주 매출</span><strong>${esc(won(sum.sales))}</strong></div>
        <div class="sl-hero-delta${dir(sum.sales - sum.prevSales)}"><span>전주 ${esc(won(sum.prevSales))}</span><strong>${esc(signed(sum.sales - sum.prevSales, won))}${esc(pct(rate(sum.sales, sum.prevSales)))}</strong></div></div>
      <div class="cs-stagebox"><div class="cs-stagehead"><h3>단계별 보기</h3>${groups.length > 1 ? `<div class="sl-seg" role="group" aria-label="그룹 고르기"><button type="button" class="${state.group ? '' : 'is-on'}" data-group="" aria-pressed="${!state.group}">전체</button>${groups.map((g) => `<button type="button" class="${state.group === g ? 'is-on' : ''}" data-group="${esc(g)}" aria-pressed="${state.group === g}">${esc(g)}</button>`).join('')}</div>` : ''}
        ${state.stage !== '' ? '<button type="button" class="btn btn-sm btn-ghost" data-stage="">단계 전체 보기</button>' : '<span class="cs-muted">단계를 누르면 그 단계 상담사만 봅니다.</span>'}</div>
        <div class="cs-stages">${stages.map(stageRow).join('')}</div></div>
      <div class="sl-seg cs-only" role="group" aria-label="신호로 거르기">
        <button type="button" class="${state.only ? '' : 'is-on'}" data-only="" aria-pressed="${!state.only}">전체 ${sum.people}</button>
        ${chip('sales-drop', '매출 급감', sum.count['sales-drop'])}${chip('no-access', '접속 없음', sum.count['no-access'])}${chip('hours-drop', '접속 급감', sum.count['hours-drop'])}${chip('unanswered', '미답 후기', sum.count.unanswered)}${chip('missed', '부재중 많음', sum.count.missed)}${chip('risk', '이탈 위험 단골 많음', sum.count.risk)}${chip('demote', '강등 예정·보류', sum.count.demote)}${chip('call-low', '통화 연결 낮음', sum.count['call-low'])}${chip('promo', '승급 예정', sum.count.promo)}${chip('sales-jump', '매출 급상승', sum.count['sales-jump'])}${chip('todo', '챙길 것', todoPeople)}
      </div>
      <p class="sl-note">신호 기준: 전주 매출 ${RULES.salesFloor.toLocaleString('ko-KR')}원 이상에서 ${RULES.salesDrop * 100}% 넘게 줄면 급감·${RULES.salesJump * 100}% 넘게 늘면 급상승, 전주 접속 ${RULES.hoursFloor}시간 이상에서 절반 넘게 줄면 접속 급감, 부재중 ${RULES.missedMin}건 이상이고 받은 상담보다 많으면 부재중 많음, 이탈 위험 단골이 ${RULES.riskMin}명 이상이고 단골의 절반 이상이면 이탈 위험 단골 많음. ${esc(data.notes.join(' · '))}</p>
    </section>
    <div class="cs-cols">
      <section class="cs-side" aria-label="상담사 목록">
        <div class="cs-tools"><input type="search" id="csQuery" placeholder="닉네임·분야 찾기" aria-label="상담사 찾기" value="${esc(state.query)}">
          <select id="csSort" aria-label="정렬"><option value="attention">챙길 순서</option><option value="drop">매출 줄어든 순</option><option value="sales">매출 큰 순</option><option value="stage">단계 높은 순</option><option value="name">이름순</option></select></div>
        <div class="cs-side-list">${listHtml(rows)}</div>
      </section>
      ${detailHtml(data.counselors.find((c) => c.nick === state.sel) || null)}
    </div>`;
  $('csSort').value = state.sort;
  const list = main.querySelector('.cs-side-list'); if (list) list.scrollTop = listTop;
  if (keep) { const q = $('csQuery'); q.focus(); q.setSelectionRange(keep[0], keep[1]); }
}

$('csMain').addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.dataset.sel) { state.sel = t.dataset.sel; render(); $('csName')?.focus({ preventScroll: window.innerWidth > 900 }); if (window.innerWidth <= 900) $('csName')?.scrollIntoView({ block: 'start' }); }
  else if (t.dataset.only !== undefined) { state.only = t.dataset.only; render(); }
  else if (t.dataset.stage !== undefined) { state.stage = String(state.stage) === t.dataset.stage ? '' : t.dataset.stage; render(); }
  else if (t.dataset.group !== undefined) { state.group = t.dataset.group; state.stage = ''; render(); }
});
$('csMain').addEventListener('input', (ev) => { if (ev.target.id === 'csQuery' && !ev.isComposing) { state.query = ev.target.value; render(); } });
$('csMain').addEventListener('compositionend', (ev) => { if (ev.target.id === 'csQuery') { state.query = ev.target.value; render(); } });
$('csMain').addEventListener('change', (ev) => { if (ev.target.id === 'csSort') { state.sort = ev.target.value; try { localStorage.setItem('ai-office-counselor-sort', state.sort); } catch { /* 저장 불가 */ } render(); } });

async function load() {
  try { data = await api('GET', '/api/board/counselors'); render(); }
  catch (error) { notice(error.message, true); }
}
$('csRun').addEventListener('click', async () => {
  $('csRun').disabled = true; $('csRun').textContent = '확인하는 중…';
  try { await api('POST', '/api/runs', { prompt: '상담사 현황 갱신해줘' }); runNotice = true; notice('확인을 시작했습니다. 1~2분 뒤 이 화면에 반영됩니다.'); }
  catch (error) { notice(error.message, true); }
  setTimeout(() => { $('csRun').disabled = false; $('csRun').textContent = '지금 확인'; runNotice = false; }, 120000);
});
load();
setInterval(() => { if (!document.hidden && document.activeElement?.id !== 'csQuery') load(); }, 30000);
