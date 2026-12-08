// The runner team: the lead's split, the ten runners, the supervisor's checks and the manager's report,
// run in process over every packed page, plus the /v1/team routes and the tick switch.
import assert from 'node:assert';
import { randomBytes, createHash } from 'node:crypto';
import { createRunner } from '../src/runner.mjs';
import { createStore } from '../src/store.mjs';
import { lead, supervise, manage, runRound, TEAM_SIZE } from '../src/team.mjs';
import { localSource } from './local-source.mjs';

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.stack || e.message).slice(0, 400)); } }

const store = createStore(localSource());
const tools = (await store.ready()).tools;

await t('lead gives every runnable tool to exactly one of ten runners', async () => {
  const plan = lead(tools);
  assert.equal(plan.lanes.length, TEAM_SIZE);
  const all = plan.lanes.flatMap(l => l.ids);
  assert.equal(all.length, [...tools.values()].filter(x => x.runnable).length);
  assert.equal(new Set(all).size, all.length);
  const sizes = plan.lanes.map(l => l.ids.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, 'even split: ' + sizes);
});
await t('lead balances by last round time', async () => {
  const ms = new Map([...tools.keys()].map((id, i) => [id, i === 0 ? 10 * tools.size : 10])); // slower than a whole runner's share of the rest, however many tools there are
  const plan = lead(tools, ms);
  const heavy = plan.lanes.find(l => l.ids.includes([...tools.keys()][0]));
  assert.equal(heavy.ids.length, 1, 'the slow tool gets a runner to itself');
});

let round;
await t('a full round passes every packed tool', async () => {
  round = await runRound(store, { limitMs: 2000 });
  assert.equal(round.manager.passed, tools.size, JSON.stringify(round.supervisor.problems).slice(0, 400));
  assert.equal(round.manager.failed, 0);
  assert.ok(round.supervisor.ok && round.supervisor.coverageOk);
  assert.equal(round.supervisor.perRunner.length, 10);
  assert.ok(round.lanes.every(l => l.results.every(r => typeof r.ms === 'number' && typeof r.ms2 === 'number')));
  console.log('round:', round.manager.report, '| slowest per runner:', round.supervisor.perRunner.map(r => r.slowest && r.slowest.ms).join(','));
});

await t('supervisor catches a failure, a missing tool and a stopped runner', async () => {
  const plan = round.plan;
  const lanes = round.lanes.map(l => ({ ...l, results: l.results.map(r => ({ ...r })) }));
  lanes[0].results[0].status = 'failed'; lanes[0].results[0].error = 'E_EXAMPLE_MISMATCH';
  const droppedId = lanes[1].results.pop().id;
  lanes[2] = { runner: lanes[2].runner, results: [], ms: 0, error: 'E_RUNNER' };
  const sup = supervise(plan, lanes, { failing: [] });
  assert.equal(sup.ok, false);
  assert.ok(sup.problems.some(p => p.kind === 'failed' && p.tool === lanes[0].results[0].id));
  assert.ok(sup.problems.some(p => p.kind === 'not-run' && p.tool === droppedId));
  assert.ok(sup.problems.some(p => p.kind === 'runner-stopped' && p.runner === 3));
  assert.deepStrictEqual(sup.newlyFailing, [lanes[0].results[0].id]);
  const m = manage(plan, sup, 1234, new Date().toISOString());
  assert.match(m.report, /failed/);
});
await t('supervisor reports a fix since last round', async () => {
  const sup = supervise(round.plan, round.lanes, { failing: ['fgt.set44.check-digit-desk'] });
  assert.deepStrictEqual(sup.fixed, ['fgt.set44.check-digit-desk']);
});
await t('a tool over the live time limit fails', async () => {
  const id = [...tools.keys()][0];
  const slowStore = { ...store, check: () => store.check(), validators: store.validators,
    exec: async (tl, input, ms) => { const r = await store.exec(tl, input, ms); if (tl.meta.id === id) await new Promise(res => setTimeout(res, 60)); return r; } };
  const r = await runRound(slowStore, { limitMs: 50 });
  assert.ok(r.supervisor.problems.some(p => p.tool === id && p.error === 'E_OVER_TIME_LIMIT'));
});
await t('a tool slow only on its first run passes, and is listed as slow', async () => {
  const id = [...tools.keys()][0];
  let calls = 0;
  const coldStore = { ...store, check: () => store.check(), validators: store.validators,
    exec: async (tl, input, ms) => { const r = await store.exec(tl, input, ms); if (tl.meta.id === id && calls++ === 0) await new Promise(res => setTimeout(res, 60)); return r; } };
  const r = await runRound(coldStore, { limitMs: 50 });
  assert.ok(!r.supervisor.problems.some(p => p.tool === id));
  const res = r.lanes.flatMap(l => l.results).find(x => x.id === id);
  assert.strictEqual(res.status, 'passed');
  assert.ok(res.ms >= 50 && res.ms2 < 50);
});

// Routes, with an in-memory team store.
const key = randomBytes(24).toString('base64url');
const saved = [];
let onTick = false;
const team = {
  onTick: async () => onTick,
  last: async () => saved.length ? { failing: [], ms: {}, trigger: saved.at(-1).trigger, at: saved.at(-1).at } : null,
  record: async (r) => { saved.push({ ...r, at: new Date().toISOString() }); return saved.length; },
  latest: async () => saved.length ? { id: saved.length, report: saved.at(-1).manager.report } : null,
};
const buyerHash = createHash('sha256').update('buyer-key').digest('hex');
const app = createRunner(store, { RUNNER_KEY_SHA256: createHash('sha256').update(key).digest('hex') }, () => {}, { team,
  buyers: { status: async (h) => (h === buyerHash ? { ok: true, key: {} } : { ok: false }), charge: async () => ({ ok: true }), refund: async () => {} } });
const call = (path, init = {}) => app.fetch(new Request('http://local' + path, init));

await t('team run needs a key', async () => { assert.equal((await call('/v1/team/run', { method: 'POST' })).status, 401); });
await t('a buyer key cannot start a round', async () => { assert.equal((await call('/v1/team/run', { method: 'POST', headers: { authorization: 'Bearer buyer-key' } })).status, 403); });
await t('owner key runs a round and it is saved', async () => {
  const r = await call('/v1/team/run', { method: 'POST', headers: { authorization: 'Bearer ' + key } });
  const j = await r.json();
  assert.equal(r.status, 200); assert.equal(j.ok, true); assert.equal(j.failed, 0); assert.equal(j.round, 1);
  assert.equal(saved[0].trigger, 'manual'); assert.equal(saved[0].results.length, tools.size);
  assert.ok(saved[0].results.every(x => x.runner >= 1 && x.runner <= 10));
  assert.ok(!JSON.stringify(saved[0]).includes('GB82'), 'no example inputs are saved');
});
await t('latest report is readable', async () => { const j = await (await call('/v1/team')).json(); assert.match(j.latest.report, /passed/); });
await t('tick leaves the team alone while it is off', async () => {
  const j = await (await call('/v1/tick', { method: 'POST' })).json(); assert.equal(j.team, undefined); assert.equal(saved.length, 1);
});
await t('tick runs the team once it is on, then not again within 50 minutes', async () => {
  onTick = true;
  const j = await (await call('/v1/tick', { method: 'POST' })).json();
  assert.equal(j.team.ok, true); assert.equal(saved.length, 2); assert.equal(saved[1].trigger, 'tick');
  const j2 = await (await call('/v1/tick', { method: 'POST' })).json();
  assert.equal(j2.team, undefined); assert.equal(saved.length, 2);
});

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
