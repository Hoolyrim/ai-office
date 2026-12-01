import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneRuns } from '../lib/history.mjs';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const HOUR = 3600_000;
const done = (id, extra = {}) => ({ id, status: 'done', createdAt: new Date(NOW - 100 * HOUR).toISOString(), ...extra });
const opts = { now: NOW, resumeMaxAgeMs: 24 * HOUR };

// 리뷰 지적: 실행이 상한을 넘으면 일시정지한 실행도 오래된 순서로 지워져 "이어서 해줘"로 재개할 수 없었다
test('실행 목록 상한: 오래된 것부터 버리되 이어서 재개할 실행·감시·일하는 중인 대화는 남긴다', () => {
  const runs = [
    done('paused-old', { status: 'stopped', paused: true }),
    done('cut-recent', { status: 'failed', interrupted: true, startedAt: new Date(NOW - 2 * HOUR).toISOString() }),
    done('cut-old', { status: 'failed', interrupted: true, startedAt: new Date(NOW - 30 * HOUR).toISOString() }),
    done('user-stopped', { status: 'stopped', paused: true, userStopped: true }),
    done('monitor', { continuous: true }),
    done('ask', { needsReply: true }),
    done('stage-of-live', { rootId: 'live', phase: 'stage' }),
    done('paused-then-continued', { status: 'stopped', paused: true, rootId: 'chain' }),
    done('chain-2', { rootId: 'chain' }),
    done('old-1'), done('old-2'),
    { id: 'live', status: 'running', createdAt: new Date(NOW).toISOString() },
    done('new-1'), done('new-2'),
  ];
  const removed = pruneRuns(runs, 8, opts).map((r) => r.id);
  // 14개 → 8개: 지울 수 있는 것 중 오래된 순서로 6개
  assert.deepEqual(removed, ['cut-old', 'user-stopped', 'paused-then-continued', 'chain-2', 'old-1', 'old-2']);
  assert.deepEqual(runs.map((r) => r.id), ['paused-old', 'cut-recent', 'monitor', 'ask', 'stage-of-live', 'live', 'new-1', 'new-2']);
});

test('실행 목록 상한: 넘지 않으면 그대로 두고, 남길 것만 있으면 상한을 넘겨도 지우지 않는다', () => {
  const few = [done('a'), done('b')];
  assert.deepEqual(pruneRuns(few, 2, opts), []);
  assert.equal(few.length, 2);
  const all = [done('p1', { status: 'stopped', paused: true }), done('p2', { status: 'stopped', paused: true }), done('q', { needsReply: true })];
  assert.deepEqual(pruneRuns(all, 1, opts), []);
  assert.equal(all.length, 3);
});
