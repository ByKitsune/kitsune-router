const MAX_PARALLEL_PROBES = 4;

export function probeSummary(results) {
  const summary = { total: results.length, passed: 0, failed: 0, skipped: 0, inconclusive: 0 };
  for (const row of results) {
    if (row.skipped) summary.skipped++;
    else if (row.inconclusive) summary.inconclusive++;
    else if (row.valid === true || row.ok === true) summary.passed++;
    else summary.failed++;
  }
  return summary;
}

// A caller disconnect stops admission; a timeout or rejection of one child
// belongs to that row alone. Preserve the snapshot's order, not finish order.
export async function runProbeBatch(rows, signal, check, failed, warmup = false) {
  const results = new Array(rows.length);
  let next = 0;
  async function run(index) {
    try {
      results[index] = await check(rows[index]);
    } catch (error) {
      results[index] = failed(rows[index], error);
    }
  }
  if (warmup && rows.length && !signal?.aborted) await run(next++);
  async function consume() {
    while (next < rows.length && !signal?.aborted) await run(next++);
  }
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_PROBES, rows.length - next) }, consume));
  while (next < rows.length) {
    results[next] = failed(rows[next], signal.reason);
    next++;
  }
  return results;
}
