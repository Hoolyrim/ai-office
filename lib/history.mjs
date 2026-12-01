const FINISHED = ['done', 'closed'];
// 실행 중·결정 대기인 대화와 감시의 연결 관계를 보존하며 종료 내역만 고른다.
export function historySelection(runs, tasks, desiredMonitors = new Set()) {
  const status = new Map(tasks.map((task) => [task.id, task.status]));
  const rootOf = (run) => run.rootId || run.id;
  const protectedRoots = new Set(desiredMonitors);
  for (const run of runs) {
    if (['running', 'queued'].includes(run.status) || run.needsReply && !FINISHED.includes(status.get(run.task))
      || run.task && status.has(run.task) && !FINISHED.includes(status.get(run.task))) protectedRoots.add(rootOf(run));
  }
  let previous;
  do {
    previous = protectedRoots.size;
    for (const run of runs) if (run.monitorId && (protectedRoots.has(run.monitorId) || protectedRoots.has(rootOf(run)))) {
      protectedRoots.add(run.monitorId); protectedRoots.add(rootOf(run));
    }
  } while (previous !== protectedRoots.size);
  const removed = runs.filter((run) => !protectedRoots.has(rootOf(run)) && !['running', 'queued'].includes(run.status)
    && /^[A-Za-z0-9_-]{1,100}$/.test(run.id));
  const removeIds = new Set(removed.map((run) => run.id));
  const kept = runs.filter((run) => !removeIds.has(run.id));
  const keptTasks = new Set(kept.map((run) => run.task));
  return { removed, kept, taskIds: tasks.filter((task) => FINISHED.includes(task.status) && !task.historyArchivedAt && !keptTasks.has(task.id)).map((task) => task.id) };
}

// 실행 목록 상한(runs.json): 넘치면 오래된 것부터 버리되, 아직 쓰이는 실행은 남긴다.
// 남기는 것: 실행 중·대기·답변 필요, 일하는 중인 대화에 딸린 실행, 그리고 대화의 마지막 실행이
// "이어서 해줘" 대상(일시정지, 또는 끊긴 지 resumeMaxAgeMs 안)이거나 상시 감시인 경우.
// 전에는 일시정지한 실행도 오래된 순서로 지워져, 실행이 200개를 넘으면 이어서 재개할 수 없게 됐다
export function pruneRuns(runs, max, { now = Date.now(), resumeMaxAgeMs = Infinity } = {}) {
  let excess = runs.length - max;
  if (excess <= 0) return [];
  const rootOf = (run) => run.rootId || run.id;
  const busy = (run) => run.status === 'running' || run.status === 'queued';
  const busyRoots = new Set(runs.filter(busy).map(rootOf));
  const latest = new Map();
  for (const run of runs) if (!run.phase && run.target !== 'review') latest.set(rootOf(run), run);
  const resumable = (run) => !run.userStopped && ['stopped', 'failed'].includes(run.status)
    && (run.paused || run.interrupted && now - Date.parse(run.startedAt || run.createdAt) <= resumeMaxAgeMs);
  const keep = (run) => busy(run) || run.needsReply || busyRoots.has(rootOf(run))
    || latest.get(rootOf(run)) === run && (run.continuous || resumable(run));
  const removed = [];
  for (let i = 0; i < runs.length && excess > 0;) {
    if (keep(runs[i])) { i++; continue; }
    removed.push(...runs.splice(i, 1)); excess--;
  }
  return removed;
}
