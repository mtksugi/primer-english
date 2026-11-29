import { RequestError } from './net.js';

export async function startPreparation(env, id) {
  const job = crypto.randomUUID();
  const claim = await env.DB.prepare(
    "UPDATE episodes SET job=?,status='working',error=NULL WHERE id=? AND status IN ('new','failed')",
  )
    .bind(job, id)
    .run();
  if (!claim.meta.changes) {
    const row = await env.DB.prepare('SELECT status FROM episodes WHERE id=?')
      .bind(id)
      .first();
    if (!row) throw new RequestError('エピソードが見つかりません。', 404);
    return { status: row.status };
  }
  try {
    await env.PREP.create({ id: job, params: { episode: id } });
  } catch {
    // A lost create response can still mean the instance was created.
    try {
      await (await env.PREP.get(job)).status();
    } catch {
      await env.DB.prepare(
        "UPDATE episodes SET status='failed',error=? WHERE id=? AND job=?",
      )
        .bind('予習を開始できませんでした。', id, job)
        .run();
      throw new RequestError(
        '予習を開始できませんでした。もう一度お試しください。',
        503,
      );
    }
  }
  return { status: 'working' };
}

// Reopening a working episode also repairs an interrupted handoff to Workflows.
// The same D1 claim always maps to the same durable instance.
export async function reconcile(env, id) {
  const row = await env.DB.prepare(
    "SELECT job FROM episodes WHERE id=? AND status='working'",
  )
    .bind(id)
    .first();
  if (!row?.job) return;
  let state;
  try {
    state = (await (await env.PREP.get(row.job)).status()).status;
  } catch {
    state = 'unknown';
  }
  if (state === 'unknown') {
    await env.PREP.createBatch([{ id: row.job, params: { episode: id } }]);
  } else if (['terminated', 'errored', 'complete'].includes(state)) {
    await env.DB.prepare(
      "UPDATE episodes SET status='failed',error=? WHERE id=? AND job=? AND status='working'",
    )
      .bind('処理が中断されました。もう一度お試しください。', id, row.job)
      .run();
  }
}
