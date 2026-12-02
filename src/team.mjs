// The runner team: ten runners share out every runnable tool, a lead splits the work, a supervisor checks
// what came back and a manager writes one report. All of it runs inside the runner itself, so it adds no
// service and no cost of its own. The ten runners are ten lanes in one process, not ten machines.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { canon } from './canon.mjs';

export const TEAM_SIZE = 10;
export const SLOW_MS = 1000;   // a run over this is reported as slow
export const TEAM_RUN_MS = 5000; // a run is stopped after this; the live limit (LIMITS.runMs) decides pass or fail

// Lead: gives each runnable tool to one runner. Tools are taken slowest first (by last round's time) and each
// goes to the runner with the least work so far, so the ten finish close together. Not-runnable tools are
// listed by page so the report can say what is still waiting.
export function lead(tools, lastMs = new Map(), size = TEAM_SIZE) {
  const runnable = [...tools.values()].filter(t => t.runnable).map(t => ({ id: t.meta.id, cost: Math.max(1, lastMs.get(t.meta.id) || 1) }));
  runnable.sort((a, b) => b.cost - a.cost || a.id.localeCompare(b.id));
  const lanes = Array.from({ length: size }, (_, i) => ({ runner: i + 1, ids: [], load: 0 }));
  for (const t of runnable) {
    const lane = lanes.reduce((min, l) => (l.load < min.load || (l.load === min.load && l.ids.length < min.ids.length) ? l : min));
    lane.ids.push(t.id); lane.load += t.cost;
  }
  const waitingPages = new Map();
  for (const t of tools.values()) if (!t.runnable) waitingPages.set(t.meta.page || '(no page)', (waitingPages.get(t.meta.page || '(no page)') || 0) + 1);
  return {
    lanes: lanes.map(l => ({ runner: l.runner, ids: l.ids })),
    runnable: runnable.length,
    waiting: { tools: [...tools.values()].filter(t => !t.runnable).length, pages: waitingPages.size },
  };
}

// One runner: runs each of its tools' examples twice. A tool passes when both answers match the example's
// answer exactly, fit the output schema, and the faster run finished inside the live time limit. The faster
// run decides because ten runners share one machine: a first run can be slowed by the others, and a tool is
// only too slow when it is slow both times.
async function runLane(store, tools, ids, limitMs) {
  const out = [];
  for (const id of ids) {
    const t = tools.get(id);
    const r = { id, status: 'failed', error: null, ms: null, ms2: null };
    try {
      const ex = t.meta.example;
      const v = store.validators(t);
      if (!ex || !('input' in ex)) { r.status = 'untested'; r.error = 'E_NO_EXAMPLE'; }
      else if (!v.input(ex.input)) r.error = 'E_EXAMPLE_INPUT_SCHEMA';
      else {
        const t0 = Date.now(); const a = await store.exec(t, structuredClone(ex.input), TEAM_RUN_MS); r.ms = Date.now() - t0;
        const t1 = Date.now(); const b = a.error ? null : await store.exec(t, structuredClone(ex.input), TEAM_RUN_MS); r.ms2 = b ? Date.now() - t1 : null;
        const want = canon(ex.output);
        if (a.error) r.error = a.error;
        else if (canon(a.result) !== want) r.error = 'E_EXAMPLE_MISMATCH';
        else if (a.result && a.result.ok !== false && !v.output(a.result)) r.error = 'E_OUTPUT_SCHEMA';
        else if (b.error) r.error = 'E_REPEAT_' + b.error.replace(/^E_/, '');
        else if (canon(b.result) !== want) r.error = 'E_REPEAT_DIFFERS';
        else if (Math.min(r.ms, r.ms2) > limitMs) r.error = 'E_OVER_TIME_LIMIT';
        else r.status = 'passed';
      }
    } catch (e) { r.error = 'E_RUNNER'; }
    out.push(r);
    await new Promise(res => setImmediate(res)); // let the other runners take a turn
  }
  return out;
}

// Supervisor: checks every runner's results against the lead's plan and the last round.
export function supervise(plan, lanes, last = null) {
  const assigned = new Map(), seen = new Map();
  for (const l of plan.lanes) for (const id of l.ids) assigned.set(id, (assigned.get(id) || 0) + 1);
  const problems = [];
  const perRunner = lanes.map(l => {
    const planned = plan.lanes.find(p => p.runner === l.runner).ids;
    for (const r of l.results) seen.set(r.id, (seen.get(r.id) || 0) + 1);
    const missing = planned.filter(id => !l.results.some(r => r.id === id));
    if (l.error) problems.push({ kind: 'runner-stopped', runner: l.runner, error: l.error });
    for (const id of missing) problems.push({ kind: 'not-run', runner: l.runner, tool: id });
    const passed = l.results.filter(r => r.status === 'passed').length;
    const failed = l.results.filter(r => r.status === 'failed');
    for (const r of failed) problems.push({ kind: 'failed', runner: l.runner, tool: r.id, error: r.error, ms: r.ms });
    const slow = l.results.filter(r => r.status === 'passed' && Math.max(r.ms || 0, r.ms2 || 0) > SLOW_MS);
    const times = l.results.map(r => Math.max(r.ms || 0, r.ms2 || 0));
    const slowest = l.results.reduce((m, r) => (!m || Math.max(r.ms || 0, r.ms2 || 0) > Math.max(m.ms || 0, m.ms2 || 0) ? r : m), null);
    return { runner: l.runner, assigned: planned.length, ran: l.results.length, passed, failed: failed.length, untested: l.results.filter(r => r.status === 'untested').length,
      slow: slow.map(r => r.id), ms: l.ms, toolMs: times.reduce((a, b) => a + b, 0), slowest: slowest ? { tool: slowest.id, ms: Math.max(slowest.ms || 0, slowest.ms2 || 0) } : null, ok: !l.error && !missing.length && !failed.length };
  });
  const doubled = [...assigned].filter(([, n]) => n > 1).map(([id]) => id).concat([...seen].filter(([, n]) => n > 1).map(([id]) => id));
  for (const id of new Set(doubled)) problems.push({ kind: 'run-twice', tool: id });
  const coverageOk = assigned.size === plan.runnable && [...assigned.values()].every(n => n === 1);
  if (!coverageOk) problems.push({ kind: 'coverage', assigned: assigned.size, runnable: plan.runnable });
  const failingNow = new Set(problems.filter(p => p.kind === 'failed').map(p => p.tool));
  const failingBefore = new Set((last && last.failing) || []);
  const slowTools = perRunner.flatMap(r => r.slow);
  return {
    ok: problems.length === 0, coverageOk, perRunner, problems,
    newlyFailing: [...failingNow].filter(id => !failingBefore.has(id)),
    fixed: [...failingBefore].filter(id => !failingNow.has(id)),
    slow: slowTools,
    failing: [...failingNow],
  };
}

// Manager: one report in plain words, from the lead's plan and the supervisor's checks.
export function manage(plan, sup, totalMs, startedAt) {
  const passed = sup.perRunner.reduce((a, r) => a + r.passed, 0);
  const failed = sup.perRunner.reduce((a, r) => a + r.failed, 0);
  const secs = (totalMs / 1000).toFixed(1);
  const lines = [];
  lines.push(`${passed} of ${plan.runnable} runnable tools passed, run by ${sup.perRunner.length} runners in ${secs} s.`);
  if (sup.ok) lines.push('The supervisor found no problems.');
  else {
    if (failed) lines.push(`${failed} failed: ${sup.failing.slice(0, 10).join(', ')}${sup.failing.length > 10 ? ' and more' : ''}.`);
    const other = sup.problems.filter(p => p.kind !== 'failed');
    if (other.length) lines.push(`The supervisor also flagged ${other.length} other problem${other.length > 1 ? 's' : ''} (${[...new Set(other.map(p => p.kind))].join(', ')}).`);
  }
  if (sup.newlyFailing.length) lines.push(`New since last round: ${sup.newlyFailing.join(', ')}.`);
  if (sup.fixed.length) lines.push(`Fixed since last round: ${sup.fixed.join(', ')}.`);
  if (sup.slow.length) lines.push(`Slow (over ${SLOW_MS / 1000} s) but passing: ${sup.slow.join(', ')}.`);
  if (plan.waiting.tools) lines.push(`${plan.waiting.tools} listed tools on ${plan.waiting.pages} pages can't run yet because their pages aren't link-ready.`);
  return { ok: sup.ok, passed, failed, runnable: plan.runnable, waiting: plan.waiting, ms: totalMs, startedAt, report: lines.join(' ') };
}

// One full round. store: see store.mjs. last: { failing, ms: Map } from the previous round, or null.
export async function runRound(store, { limitMs = 2000, last = null, size = TEAM_SIZE } = {}) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const s = store.check ? await store.check() : await store.ready();
  const plan = lead(s.tools, (last && last.ms) || new Map(), size);
  const lanes = await Promise.all(plan.lanes.map(async (l) => {
    const l0 = Date.now();
    try { return { runner: l.runner, results: await runLane(store, s.tools, l.ids, limitMs), ms: Date.now() - l0 }; }
    catch (e) { return { runner: l.runner, results: [], ms: Date.now() - l0, error: 'E_RUNNER' }; }
  }));
  const sup = supervise(plan, lanes, last);
  const totalMs = Date.now() - t0;
  const manager = manage(plan, sup, totalMs, startedAt);
  return { startedAt, plan, lanes, supervisor: sup, manager };
}
