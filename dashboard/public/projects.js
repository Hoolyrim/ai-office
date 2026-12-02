// 현황판 추진 과제 화면: /api/board/projects 가 주는 표를 과제별로 그린다(읽기). 기록장과 기준 시간만 이 화면에서 적는다.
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
function notice(message, error = false) { $('pjNotice').textContent = message || ''; $('pjNotice').hidden = !message; $('pjNotice').classList.toggle('is-error', !!error); }
const won = (v) => (v == null ? '–' : `${Math.round(v).toLocaleString('ko-KR')}원`);
const n1 = (v, unit = '') => (v == null ? '–' : `${(Math.round(v * 10) / 10).toLocaleString('ko-KR')}${unit}`);
const signed = (v, fmt) => (v == null ? '–' : Math.abs(v) < 1e-9 ? '변동 없음' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}`);
const dir = (v) => (v == null || Math.abs(v) < 1e-9 ? '' : v > 0 ? ' is-up' : ' is-down');
const stamp = (value) => { const at = Date.parse(value); if (!Number.isFinite(at)) return ''; const k = new Date(at + 9 * 3600e3); return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`; };
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

let data = null;
const state = { tab: 'task1', week: '', month: '', all: false, missingOnly: true, menu: '', tagOnly: false };
try { state.tab = localStorage.getItem('ai-office-project-tab') || 'task1'; } catch { /* 기본 탭 */ }

// ── 과제 1: 콘텐츠·GEO ──
function bannerHtml() {
  const b = data.banner;
  if (b.reason) return `<p class="cs-muted">${esc(b.reason)}</p>`;
  const week = b.weeks.find((w) => w.week === state.week) || b.weeks.find((w) => w.exposed.length) || b.weeks[0];
  if (!week) return '<p class="cs-muted">광고 기록에 주가 없습니다.</p>';
  const row = (x, tag) => `<tr><th scope="row">${esc(x.nick)} <span class="cs-muted">${esc([x.cat, x.grade].filter(Boolean).join(' · '))}</span>${tag ? ` <span class="cs-flag is-todo">${esc(tag)}</span>` : ''}</th>
    <td>${esc(won(x.prev.sales))}</td><td>${esc(won(x.now.sales))}</td><td class="cs-diff${dir(x.now.sales - x.prev.sales)}">${esc(signed(x.now.sales - x.prev.sales, won))}</td>
    <td>${esc(n1(x.prev.consults, '건'))} → ${esc(n1(x.now.consults, '건'))}</td><td>${esc(n1(x.prev.hours, '시간'))} → ${esc(n1(x.now.hours, '시간'))}</td></tr>`;
  const sum = (label, c) => (c ? `<tr class="is-total"><th scope="row">${label}</th><td></td><td></td><td class="cs-diff${dir(c.sales)}">${esc(signed(c.sales, won))}</td><td>${esc(signed(c.consults, (v) => n1(v, '건')))}</td><td>${esc(signed(c.hours, (v) => n1(v, '시간')))}</td></tr>` : '');
  return `<div class="sl-seg" role="group" aria-label="광고 주 고르기">${b.weeks.map((w) => `<button type="button" class="${w.week === week.week ? 'is-on' : ''}" data-week="${esc(w.week)}" aria-pressed="${w.week === week.week}">${esc(w.week.slice(5).replace('-', '/'))} 주${w.exposed.length ? ` · ${w.exposed.length}명` : ''}</button>`).join('')}</div>
    ${week.exposed.length ? `<div class="sl-table-wrap"><table class="sl-table"><thead><tr><th>상담사</th><th>직전 주 매출</th><th>노출 주 매출</th><th>매출 변화</th><th>상담 건수</th><th>접속 시간</th></tr></thead><tbody>
      <tr class="sl-group"><th colspan="6">광고 노출 ${week.exposed.length}명</th></tr>${week.exposed.map((x) => row(x, x.banner)).join('')}${sum('노출 평균 변화', week.change?.exposed)}
      <tr class="sl-group"><th colspan="6">비교(같은 그룹·분야, 직전 주 매출이 비슷하고 광고 없음) ${week.compare.length}명</th></tr>${week.compare.map((x) => row(x, `↔ ${x.pairOf}`)).join('')}${sum('비교 평균 변화', week.change?.compare)}
    </tbody></table></div>` : ''}
    ${week.note ? `<p class="sl-note">${esc(week.note)}</p>` : ''}${week.missing && week.exposed.length ? `<p class="sl-note">그 주에 광고가 있던 내 담당 상담사 ${week.missing}명은 그 주나 직전 주의 주간 기록이 없어 표에서 뺐습니다.</p>` : ''}${week.outside ? `<p class="sl-note">그 주 광고 중 내 담당이 아닌 상담사 ${week.outside}명은 뺐습니다.</p>` : ''}
    ${b.source ? `<p class="sl-note">배너 리스트 시트 ${esc(stamp(b.source.updatedAt))} 읽음 · ${esc(b.source.firstWeek)} 주 ~ ${esc(b.source.lastWeek)} 주 ${b.source.rows.toLocaleString('ko-KR')}건. 상담사 주간 기록이 있는 주만 비교합니다.</p>` : ''}
    <p class="sl-note">두 묶음을 나란히 본 자료입니다. 차이를 광고 효과로 단정하지 않습니다(활동 시간, 다른 광고, 이벤트, 단골 구성이 함께 섞입니다). 비교 상담사는 규칙으로 고른 후보이며 파트장 기준이 정해지면 바꿉니다. 상담 시간과 첫 이용 고객 수는 지금 읽는 자료에 없어 "조회 가능 여부 확인 필요"입니다.</p>`;
}
function topicsHtml() {
  const t = data.topics;
  if (!t.totals.length) return `<p class="cs-muted">최근 ${t.span}일에 쌓인 집계가 없습니다. "아테나 1:1 문의·후기 규정 점검"이 돌 때 최근 ${t.span}일의 글에서 주제 낱말이 나온 글 수만 날짜별로 남깁니다(글과 이름은 저장하지 않습니다).</p>`;
  const max = Math.max(...t.totals.map((x) => x.count));
  return `<p class="sl-note">최근 ${t.span}일(${esc(t.days[0])} ~ ${esc(t.days.at(-1))}${t.days.length < t.span ? `, 자료가 있는 ${t.days.length}일` : ''}) · 내 담당 상담사의 1:1 문의·후기 ${t.read}건에서 주제 낱말이 나온 글 수(한 글이 여러 주제에 잡힐 수 있습니다)</p>
    <div class="pj-bars">${t.totals.map((x) => `<div class="pj-bar"><span>${esc(x.name)}</span><i style="width:${Math.max(2, Math.round((x.count / max) * 100))}%"></i><em>${x.count}건</em></div>`).join('')}</div>
    <p class="sl-note">낱말이 나온 횟수일 뿐 수요의 크기를 뜻하지 않습니다. 콘텐츠 주제 5~10개를 고를 때 후보로만 씁니다.</p>`;
}
// 카페 내 글 반응: 도구가 읽어 둔 내 글에 A(상황형)·B(소개형)를 표시해 묶음별 평균 조회·댓글·좋아요를 본다
function cafeHtml() {
  const c = data.cafe, s = c.summary;
  const menus = [...new Set(c.posts.map((p) => p.menu))];
  const rows = c.posts.filter((p) => (!state.menu || p.menu === state.menu) && (state.tagOnly ? p.tag : true));
  const cell = (x, label) => `<div class="cs-stat"><span>${esc(label)} ${x.count}건</span><strong>조회 ${esc(n1(x.views))}</strong><em class="cs-diff">댓글 ${esc(n1(x.comments))} · 좋아요 ${esc(n1(x.likes))}</em></div>`;
  return `<form class="pj-form pj-nick" data-nick autocomplete="off"><label><span>꼬리별 관측소 활동 닉네임(고정 · 비우면 Aside에 로그인한 계정의 닉네임을 처음 한 번 확인해 고정)</span><input name="nick" type="text" maxlength="40" value="${esc(c.nickSetting)}" placeholder="카페에서 쓰는 닉네임"></label><button type="submit" class="btn btn-sm">닉네임 고정</button><button type="button" class="btn btn-sm btn-primary" data-cafe-run>지금 읽기</button></form>
    ${c.error ? `<p class="sl-note is-error">마지막 읽기에 실패했습니다(${esc(stamp(c.error.at))}): ${esc(c.error.message)}</p>` : ''}
    ${c.updatedAt ? `<p class="sl-note">${esc(stamp(c.updatedAt))} 읽음 · ${c.byLogin ? '로그인한 계정' : '닉네임'} ${esc(c.nick || '–')} · 최근 ${c.days ?? '–'}일 카페 글 ${(c.read ?? 0).toLocaleString('ko-KR')}건 중 내 글 ${c.posts.length}건${c.cut ? ' · 글이 많아 최근 글까지만 읽었습니다' : ''}${c.nickSetting && c.nickSetting !== c.nick ? ' · 닉네임을 바꿨으면 "지금 읽기"를 눌러 다시 읽어 주세요' : ''}</p>` : '<p class="cs-muted">아직 읽은 글이 없습니다. 닉네임을 적고(또는 비워 두고) "지금 읽기"를 누르면 카페에서 내 글의 제목·조회·댓글·좋아요를 읽어 옵니다(글 목록만 읽습니다).</p>'}
    ${c.posts.length ? `<div class="cs-stats pj-stats">${cell(s.a, 'A 상황형')}${cell(s.b, 'B 소개형')}${cell(s.all, '전체')}${s.menus.slice(0, 3).map((m) => cell(m, m.menu)).join('')}</div>
      <p class="sl-note">글마다 A(상황형 제목)·B(소개형 제목)를 눌러 표시하면 묶음별 평균이 계산됩니다. 올린 날짜와 게시판이 다르면 조회수가 달라지므로 같은 게시판·비슷한 시기의 글끼리 견주고, 차이를 제목 때문이라고 단정하지 않습니다.</p>
      <div class="sl-seg" role="group" aria-label="게시판 고르기"><button type="button" class="${state.menu ? '' : 'is-on'}" data-menu="" aria-pressed="${!state.menu}">전체 ${c.posts.length}</button>${menus.map((m) => `<button type="button" class="${state.menu === m ? 'is-on' : ''}" data-menu="${esc(m)}" aria-pressed="${state.menu === m}">${esc(m)} ${c.posts.filter((p) => p.menu === m).length}</button>`).join('')}<button type="button" class="${state.tagOnly ? 'is-on' : ''}" data-tag-only aria-pressed="${state.tagOnly}">표시한 글만</button></div>
      <div class="sl-table-wrap pj-posts"><table class="sl-table pj-log"><thead><tr><th>날짜</th><th>게시판</th><th>제목</th><th>조회</th><th>댓글</th><th>좋아요</th><th>표시</th></tr></thead><tbody>
        ${rows.slice(0, 150).map((p) => `<tr><td>${esc(p.date.slice(5))}</td><td>${esc(p.menu)}</td><td>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.subject)}</a>` : esc(p.subject)}</td><td class="pj-n">${p.views}</td><td class="pj-n">${p.comments}</td><td class="pj-n">${p.likes}</td>
          <td><span class="sl-seg">${['A', 'B'].map((t) => `<button type="button" class="${p.tag === t ? 'is-on' : ''}" data-post="${p.id}" data-tag="${t}" aria-pressed="${p.tag === t}" aria-label="${esc(p.subject)} ${t} 표시">${t}</button>`).join('')}</span></td></tr>`).join('')}</tbody></table></div>
      ${rows.length > 150 ? `<p class="sl-note">최근 150건만 보입니다(전체 ${rows.length}건).</p>` : ''}` : ''}`;
}
const LOGS = {
  ab: { title: '제목 A/B 기록', hint: '상황형 제목과 소개형 제목을 올린 뒤 7일 반응을 적습니다.', cols: [['date', '게시일', 'date'], ['topic', '고민 주제'], ['titleA', '상황형 제목'], ['titleB', '소개형 제목'], ['place', '올린 곳'], ['viewsA', '조회 A'], ['viewsB', '조회 B'], ['clicksA', '클릭 A'], ['clicksB', '클릭 B'], ['note', '메모']] },
  profile: { title: '프로필 문구 변경 기록', hint: '무엇을 언제 왜 바꿨는지 남겨 전후를 비교할 수 있게 합니다.', cols: [['date', '변경일', 'date'], ['nick', '상담사'], ['change', '바꾼 내용'], ['reason', '이유'], ['note', '메모']] },
};
function logHtml(kind) {
  const def = LOGS[kind], rows = data.logs[kind] || [];
  return `<p class="sl-note">${esc(def.hint)}</p>
    <form class="pj-form" data-log="${kind}" autocomplete="off">${def.cols.map(([f, label, type]) => `<label><span>${esc(label)}</span><input name="${f}" ${type === 'date' ? `type="date" value="${today()}" required` : 'type="text" maxlength="400"'}></label>`).join('')}<button type="submit" class="btn btn-sm btn-primary">기록 추가</button></form>
    ${rows.length ? `<div class="sl-table-wrap"><table class="sl-table pj-log"><thead><tr>${def.cols.map(([, label]) => `<th>${esc(label)}</th>`).join('')}<th></th></tr></thead><tbody>${rows.map((e) => `<tr>${def.cols.map(([f]) => `<td>${esc(e[f] || '')}</td>`).join('')}<td><button type="button" class="btn btn-sm btn-ghost" data-log-del="${kind}:${esc(e.id)}">삭제</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="cs-muted">아직 적은 기록이 없습니다.</p>'}`;
}

// ── 과제 2: 운영 자동화 ──
function efficiencyHtml() {
  const e = state.all ? data.efficiencyAll : data.efficiency;
  const kinds = Object.entries(e.rejectKinds).sort((a, b) => b[1] - a[1]);
  return `<div class="sl-seg" role="group" aria-label="기간"><button type="button" class="${state.all ? '' : 'is-on'}" data-all="0" aria-pressed="${!state.all}">이번 달(${esc(data.month)})</button><button type="button" class="${state.all ? 'is-on' : ''}" data-all="1" aria-pressed="${state.all}">전체 기간</button></div>
    <div class="cs-stats pj-stats"><div class="cs-stat"><span>끝낸 업무</span><strong>${e.total.count}건</strong></div><div class="cs-stat"><span>AI 작업 시간</span><strong>${esc(n1(e.total.aiMinutes, '분'))}</strong></div>
      <div class="cs-stat"><span>순절감 시간</span><strong>${e.total.saved == null ? '미집계' : esc(n1(e.total.saved, '분'))}</strong>${e.total.unknown ? `<em class="cs-diff">끝낸 업무 중 기준 시간 없는 것 ${e.total.unknown}종</em>` : ''}</div>
      <div class="cs-stat"><span>업무 종류</span><strong>${e.total.kinds}종</strong>${e.total.noBaseline ? `<em class="cs-diff">기준 시간 안 적은 것 ${e.total.noBaseline}종</em>` : ''}</div></div>
    ${e.rows.length ? `<div class="sl-table-wrap"><table class="sl-table"><thead><tr><th>업무 종류</th><th>건수</th><th>AI 작업(분)</th><th>AI 호출</th><th>반려 있던 건</th><th>예전 소요(분/건)</th><th>검수(분/건)</th><th>순절감(분)</th><th></th></tr></thead><tbody>
      ${e.rows.map((r) => `<tr${r.count ? '' : ' class="pj-idle"'}><th scope="row">${esc(r.title)}${r.dept ? ` <span class="cs-muted">${esc(r.dept)}</span>` : ''}</th><td>${r.count}</td><td>${esc(n1(r.aiMinutes))}</td><td>${r.calls}</td><td>${r.rejected}</td>
        <td><input class="pj-num" type="number" min="0" step="1" inputmode="numeric" data-base="${esc(r.key)}" data-field="before" data-shown="${r.before ?? ''}" value="${r.before ?? ''}" aria-label="${esc(r.title)} 예전 소요 시간(분)"></td>
        <td><input class="pj-num" type="number" min="0" step="1" inputmode="numeric" data-base="${esc(r.key)}" data-field="review" data-shown="${r.review ?? ''}" value="${r.review ?? ''}" aria-label="${esc(r.title)} 검수 시간(분)"></td>
        <td class="cs-diff${dir(r.saved)}">${r.saved == null ? (r.count ? '미집계' : '-') : esc(n1(r.saved))}</td><td>${r.isDefault ? '<span class="cs-muted pj-default">기본값</span>' : `<button type="button" class="btn btn-sm btn-ghost" data-base-reset="${esc(r.key)}" title="적은 값을 지우고 기본값으로 돌립니다">기본값으로</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="cs-muted">이 기간에 끝낸 업무가 없습니다.</p>'}
    <p class="sl-note">순절감 시간 = 예전 소요 시간 × 건수 − (AI 작업 시간 + 검수 시간 × 건수). 예전 소요 시간과 검수 시간은 칸에서 바로 고칠 수 있고, 칸을 벗어나면 그 줄이 저장됩니다. "기본값"이라고 적힌 줄은 담당자가 아직 적지 않아 어림값을 쓴 것입니다(실측이 아니니 실제와 다르면 고쳐 주세요). 등록된 업무 종류(고정 절차)는 이 기간에 끝낸 건이 없어도 모두 보여서 기준 시간을 미리 적어 둘 수 있습니다. 고정 절차가 없는 업무는 "직접 지시" 한 줄로 묶입니다. AI 작업 시간에는 대표 답변을 기다린 시간이 들어가지 않습니다.</p>
    <h3>반려 사유</h3>${kinds.length ? `<p>${kinds.map(([k, v]) => `<span class="cs-flag is-warn">${esc(k)} ${v}건</span>`).join(' ')}</p><p class="sl-note">검토 기록의 사유 글을 낱말 규칙으로 나눈 것이라 틀리게 나뉜 건이 있을 수 있습니다.</p>` : '<p class="cs-muted">이 기간에 반려된 업무가 없습니다.</p>'}`;
}
function recruitHtml() {
  const r = data.recruit, i = r.interview;
  const months = r.months || [], cur = months.find((m) => m.month === state.month) || months[0] || null;
  const monthly = cur ? `<div class="sl-seg" role="group" aria-label="면접 달 고르기">${months.slice(0, 12).map((m) => `<button type="button" class="${m.month === cur.month ? 'is-on' : ''}" data-month="${esc(m.month)}" aria-pressed="${m.month === cur.month}">${esc(m.month.slice(2).replace('-', '년 '))}월</button>`).join('')}</div>
    <div class="cs-stats pj-stats"><div class="cs-stat"><span>${Number(cur.month.slice(5))}월 내 면접(누적)</span><strong>${cur.mine}건</strong><em class="cs-diff">전체 ${cur.all}건 중</em></div><div class="cs-stat"><span>합격</span><strong>${cur.pass}건</strong></div><div class="cs-stat"><span>불합격</span><strong>${cur.fail}건</strong></div>
      <div class="cs-stat"><span>결과 미입력</span><strong>${cur.pending}건</strong></div>${i && cur.month === i.month ? `<div class="cs-stat"><span>앞으로 잡힌 내 면접</span><strong>${i.upcoming ?? '–'}건</strong></div>` : ''}</div>
    ${cur.days.length ? `<div class="sl-table-wrap"><table class="sl-table"><thead><tr><th>날짜</th><th>내 면접</th><th>합격</th><th>불합격</th><th>결과 미입력</th><th>그 달 누적</th></tr></thead><tbody>${cur.days.map((d) => `<tr><th scope="row">${esc(d.day.slice(5).replace('-', '/'))}</th><td>${d.mine}</td><td>${d.pass}</td><td>${d.fail}</td><td>${d.pending}</td><td>${d.total}</td></tr>`).join('')}</tbody></table></div>` : '<p class="cs-muted">이 달에 내 면접이 없습니다.</p>'}
    <p class="sl-note">면접 시트를 읽을 때마다 그 달 1일부터의 건수로 다시 셉니다(하루치가 아니라 한 달 누적). 달이 바뀌면 새 달이 0건부터 쌓이고, 지난 달은 위 단추로 다시 볼 수 있습니다. 아직 오지 않은 날짜의 면접도 잡혀 있으면 들어갑니다.</p>` : '';
  return `<h3>면접 <span class="cs-muted">${cur ? `${esc(cur.month)} 누적` : ''}${r.interviewAt ? ` · ${esc(stamp(r.interviewAt))} 기준` : ''}</span></h3>
    ${cur ? monthly : i ? `<div class="cs-stats pj-stats"><div class="cs-stat"><span>이번 달 내 면접</span><strong>${i.mine ?? '–'}건</strong><em class="cs-diff">전체 ${i.all ?? '–'}건 중</em></div><div class="cs-stat"><span>합격</span><strong>${i.pass ?? '–'}건</strong></div><div class="cs-stat"><span>불합격</span><strong>${i.fail ?? '–'}건</strong></div>
      <div class="cs-stat"><span>결과 미입력</span><strong>${i.pending ?? '–'}건</strong></div><div class="cs-stat"><span>앞으로 잡힌 내 면접</span><strong>${i.upcoming ?? '–'}건</strong></div></div>` : '<p class="cs-muted">아직 면접 시트를 읽은 기록이 없습니다("금일 면접 상담사 확인"이 돌면 채워집니다).</p>'}
    <h3>섭외 상태 <span class="cs-muted">아테나 섭외리스트 · 회사 전체${r.castAt ? ` · ${esc(stamp(r.castAt))} 기준` : ''}</span></h3>
    ${r.cast.length ? `<div class="cs-stats pj-stats">${r.cast.map((c) => `<div class="cs-stat"><span>${esc(c.label)}</span><strong>${c.count.toLocaleString('ko-KR')}건</strong></div>`).join('')}</div><p class="sl-note">섭외리스트는 담당자로 거를 수 없어 회사 전체 건수입니다. "아테나 단계·신고 확인"이 돌 때 갱신됩니다.</p>` : '<p class="cs-muted">아직 읽은 값이 없습니다("아테나 단계·신고 확인"이 돌면 채워집니다).</p>'}`;
}

// ── 과제 3: 상담사 데이터 ──
function profilesHtml() {
  const p = data.profiles;
  if (p.reason) return `<p class="cs-muted">${esc(p.reason)}</p>`;
  const rows = state.missingOnly ? p.rows.filter((r) => r.missing.length) : p.rows;
  const count = {};
  for (const r of p.rows) for (const m of r.missing) count[m] = (count[m] || 0) + 1;
  const tags = (list) => list.map((x) => `<span class="pj-tag">${esc(x.name)} <em>${x.count}</em></span>`).join('');
  return `<p class="sl-note">수집된 공개 프로필 ${p.collected.toLocaleString('ko-KR')}개 중 내 담당 상담사 ${p.found}명(프로필 ${p.rows.length}개, 전화·채팅 따로). 수집일은 줄마다 다릅니다.</p>
    <p>${Object.entries(count).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="cs-flag is-warn">${esc(k)} 비어 있음 ${v}</span>`).join(' ') || '<span class="cs-muted">빈 항목이 없습니다.</span>'}</p>
    <div class="sl-seg" role="group" aria-label="보기"><button type="button" class="${state.missingOnly ? 'is-on' : ''}" data-missing="1" aria-pressed="${state.missingOnly}">빈 항목 있는 프로필 ${p.rows.filter((r) => r.missing.length).length}</button><button type="button" class="${state.missingOnly ? '' : 'is-on'}" data-missing="0" aria-pressed="${!state.missingOnly}">전체 ${p.rows.length}</button></div>
    <div class="sl-table-wrap"><table class="sl-table pj-profile"><thead><tr><th>상담사</th><th>빈 항목</th><th>고민 분야(후기 집계)</th><th>상담 스타일(후기 집계)</th><th>키워드</th><th>후기 수</th><th>수집일</th></tr></thead><tbody>
      ${rows.slice(0, 200).map((r) => `<tr><th scope="row">${esc(r.nick)} <span class="cs-muted">${esc(r.kind)}</span></th><td>${r.missing.map((m) => `<span class="cs-flag is-warn">${esc(m)}</span>`).join(' ') || '<span class="cs-muted">없음</span>'}</td>
        <td>${tags(r.fields) || '<span class="cs-muted">미확인</span>'}</td><td>${tags(r.styles) || '<span class="cs-muted">미확인</span>'}</td><td>${r.keywords.map((k) => `<span class="pj-tag">${esc(k)}</span>`).join('') || '<span class="cs-muted">미확인</span>'}</td><td>${r.reviews ?? '–'}</td><td>${esc(r.collectedAt)}</td></tr>`).join('')}</tbody></table></div>
    <p class="sl-note">고민 분야와 상담 스타일은 홍카페 후기에서 고객이 고른 값을 그대로 센 것입니다(숫자는 고른 횟수). 값이 없으면 "미확인"이고, 임의로 채우지 않습니다. 공통 체크항목을 정할 때 출발 자료로 씁니다. 빈 항목은 수집 자료에 글이 없다는 뜻이며 실제 페이지와 다를 수 있습니다.</p>`;
}

const TABS = [['task1', '과제 1 · 콘텐츠·GEO'], ['task2', '과제 2 · 운영 자동화'], ['task3', '과제 3 · 상담사 데이터']];
function render() {
  if (!data) return;
  if (data.demo) { $('pjMain').innerHTML = '<section class="sl-sec"><p class="cs-muted">데모에서는 추진 과제 자료를 보여 주지 않습니다.</p></section>'; return; }
  const sec = (title, sub, html) => `<section class="sl-sec"><h2>${esc(title)}${sub ? ` <span class="cs-muted pj-sub">${esc(sub)}</span>` : ''}</h2>${html}</section>`;
  const body = state.tab === 'task2' ? sec('운영 효율', '순절감 시간 · 반려 사유', efficiencyHtml()) + sec('섭외·면접 진행', '섭외 연락·후속 확인', recruitHtml())
    : state.tab === 'task3' ? sec('상담사 프로필 점검과 고민·스타일 자료', '공개 프로필 수집분', profilesHtml()) + sec(LOGS.profile.title, '', logHtml('profile'))
      : sec('배너 성과 비교', '노출 상담사와 비노출 유사 상담사 · 직전 1주와 노출 1주', bannerHtml()) + sec('고민 주제 집계', '콘텐츠 주제 후보', topicsHtml()) + sec('카페 내 글 반응 · 제목 A/B', '꼬리별 관측소', cafeHtml());
  const keep = [...$('pjMain').querySelectorAll('form.pj-form[data-log] input')].map((i) => [`${i.form.dataset.log}:${i.name}`, i.value]);
  const tableTop = $('pjMain').querySelector('.pj-posts')?.scrollTop || 0;
  // 기준 시간 칸에 적다 만 값은 다시 그려도 남긴다(한 줄을 저장할 때 다른 줄에 적던 값이 사라지지 않게)
  const typed = [...$('pjMain').querySelectorAll('input.pj-num')].filter((i) => i.value !== i.dataset.shown).map((i) => [i.dataset.base, i.dataset.field, i.value]);
  const focused = document.activeElement?.classList?.contains('pj-num') ? [document.activeElement.dataset.base, document.activeElement.dataset.field] : null;
  $('pjMain').innerHTML = `<div class="sl-seg pj-tabs" role="tablist" aria-label="과제 고르기">${TABS.map(([id, label]) => `<button type="button" role="tab" class="${state.tab === id ? 'is-on' : ''}" data-tab="${id}" aria-selected="${state.tab === id}">${esc(label)}</button>`).join('')}</div>${body}`;
  const posts = $('pjMain').querySelector('.pj-posts'); if (posts) posts.scrollTop = tableTop;
  const numInput = (key, field) => $('pjMain').querySelector(`input.pj-num[data-base="${CSS.escape(key)}"][data-field="${field}"]`);
  for (const [key, field, value] of typed) { const input = numInput(key, field); if (input && input.dataset.shown !== value) input.value = value; }
  if (focused) numInput(focused[0], focused[1])?.focus({ preventScroll: true });
  for (const [key, value] of keep) { const [kind, name] = key.split(':'); const input = $('pjMain').querySelector(`form[data-log="${kind}"] input[name="${name}"]`); if (input && value) input.value = value; }
}

$('pjMain').addEventListener('click', async (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.dataset.tab) { state.tab = t.dataset.tab; try { localStorage.setItem('ai-office-project-tab', state.tab); } catch { /* 저장 불가 */ } render(); }
  else if (t.dataset.week) { state.week = t.dataset.week; render(); }
  else if (t.dataset.month) { state.month = t.dataset.month; render(); }
  else if (t.dataset.all !== undefined) { state.all = t.dataset.all === '1'; render(); }
  else if (t.dataset.missing !== undefined) { state.missingOnly = t.dataset.missing === '1'; render(); }
  else if (t.dataset.menu !== undefined) { state.menu = t.dataset.menu; render(); }
  else if (t.dataset.tagOnly !== undefined) { state.tagOnly = !state.tagOnly; render(); }
  else if (t.dataset.post) {
    const post = data.cafe.posts.find((p) => String(p.id) === t.dataset.post);
    try { await api('POST', '/api/board/project-post-tag', { id: Number(t.dataset.post), tag: post && post.tag === t.dataset.tag ? '' : t.dataset.tag }); await load(); } catch (error) { notice(error.message, true); }
  } else if (t.dataset.cafeRun !== undefined) {
    t.disabled = true; t.textContent = '읽는 중…';
    try { const nick = $('pjMain').querySelector('form[data-nick] input')?.value || ''; await api('POST', '/api/board/project-cafe-nick', { nick }); await api('POST', '/api/runs', { prompt: '꼬리별 관측소 내 글 반응 확인해줘', schedule: false }); notice('읽기를 시작했습니다. 30초쯤 뒤 이 화면에 반영됩니다.'); setTimeout(load, 40000); }
    catch (error) { notice(error.message, true); }
    setTimeout(() => { t.disabled = false; t.textContent = '지금 읽기'; }, 60000);
  }
  else if (t.dataset.logDel) {
    if (t.dataset.armed !== '1') { t.dataset.armed = '1'; t.textContent = '한 번 더'; setTimeout(() => { t.dataset.armed = ''; t.textContent = '삭제'; }, 4000); return; }
    const [kind, id] = t.dataset.logDel.split(':');
    try { await api('POST', '/api/board/project-log-remove', { kind, id }); await load(); } catch (error) { notice(error.message, true); }
  } else if (t.dataset.baseReset) {
    try { await api('POST', '/api/board/project-baseline', { key: t.dataset.baseReset, before: 0, review: 0 }); notice('기본값으로 돌렸습니다.'); await load(); } catch (error) { notice(error.message, true); }
  } else if (t.dataset.baseSave) {
    const key = t.dataset.baseSave, val = (f) => $('pjMain').querySelector(`input[data-base="${CSS.escape(key)}"][data-field="${f}"]`)?.value || '';
    try { await api('POST', '/api/board/project-baseline', { key, before: Number(val('before')), review: Number(val('review')) }); notice(''); await load(); } catch (error) { notice(error.message, true); }
  }
});
$('pjMain').addEventListener('submit', async (ev) => {
  const form = ev.target.closest('form.pj-form');
  if (!form) return;
  ev.preventDefault();
  if (form.dataset.nick !== undefined) { try { await api('POST', '/api/board/project-cafe-nick', { nick: form.querySelector('input').value }); notice('닉네임을 저장했습니다. "지금 읽기"를 누르면 그 닉네임의 글을 읽습니다.'); await load(); } catch (error) { notice(error.message, true); } return; }
  const entry = Object.fromEntries([...form.querySelectorAll('input')].map((i) => [i.name, i.value]));
  try { await api('POST', '/api/board/project-log', { kind: form.dataset.log, entry }); form.reset(); notice(''); await load(); } catch (error) { notice(error.message, true); }
});

// 기준 시간은 칸을 벗어나면(값이 바뀌었으면) 그 줄을 바로 저장한다. 저장 버튼을 따로 누르지 않아도 된다
let baseTimer = null;
$('pjMain').addEventListener('change', async (ev) => {
  const input = ev.target.closest('input.pj-num');
  if (!input) return;
  const key = input.dataset.base, val = (f) => $('pjMain').querySelector(`input.pj-num[data-base="${CSS.escape(key)}"][data-field="${f}"]`)?.value || '';
  if (!(Number(val('before')) > 0)) { notice('예전 소요 시간을 1분 이상으로 적어 주세요. 지우려면 "기본값으로"를 누릅니다.', true); return; }
  try {
    await api('POST', '/api/board/project-baseline', { key, before: Number(val('before')), review: Number(val('review')) || 0 });
    for (const f of ['before', 'review']) { const el = $('pjMain').querySelector(`input.pj-num[data-base="${CSS.escape(key)}"][data-field="${f}"]`); if (el) el.dataset.shown = el.value; }
    notice('저장했습니다.'); clearTimeout(baseTimer); baseTimer = setTimeout(() => notice(''), 2500);
    await load();
  } catch (error) { notice(error.message, true); }
});
async function load() {
  try { data = await api('GET', '/api/board/projects'); render(); }
  catch (error) { notice(error.message, true); }
}
load();
// 적는 중에는 다시 그리지 않는다
setInterval(() => { if (!document.hidden && !$('pjMain').contains(document.activeElement)) load(); }, 60000);
