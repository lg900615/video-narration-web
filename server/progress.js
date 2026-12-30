const jobs = new Map();
const TTL_MS = 6 * 60 * 60 * 1000;

function clampPct(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(100, Math.round(x)));
}

export function createJob(jobId) {
  const id = String(jobId || '').trim();
  if (!id || id.length > 80 || /[^\w.-]/.test(id)) {
    throw new Error('无效的进度任务 ID');
  }
  const now = Date.now();
  const job = {
    id,
    percent: 1,
    stage: 'queued',
    message: '已排队…',
    updatedAt: now,
    createdAt: now,
    done: false,
    error: null,
  };
  jobs.set(id, job);
  return job;
}

export function setProgress(jobId, patch = {}) {
  const id = String(jobId || '').trim();
  if (!id) return null;
  let job = jobs.get(id);
  if (!job) {
    job = createJob(id);
  }
  if (patch.percent != null) job.percent = clampPct(patch.percent);
  if (patch.stage != null) job.stage = String(patch.stage);
  if (patch.message != null) job.message = String(patch.message);
  if (patch.done != null) job.done = Boolean(patch.done);
  if (patch.error != null) job.error = String(patch.error);
  job.updatedAt = Date.now();
  jobs.set(id, job);
  return job;
}

export function getProgress(jobId) {
  prune();
  const job = jobs.get(String(jobId || '').trim());
  if (!job) return null;
  return {
    id: job.id,
    percent: job.percent,
    stage: job.stage,
    message: job.message,
    done: job.done,
    error: job.error,
    updatedAt: job.updatedAt,
  };
}

export function finishJob(jobId, ok = true, error = null) {
  return setProgress(jobId, {
    percent: ok ? 100 : undefined,
    stage: ok ? 'done' : 'error',
    message: ok ? '完成' : error || '失败',
    done: true,
    error: ok ? null : error || '失败',
  });
}

function prune() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.updatedAt > TTL_MS) jobs.delete(id);
  }
}
