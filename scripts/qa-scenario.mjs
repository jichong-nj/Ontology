// End-to-end Scenario QA against a running server and seeded World Cup data.
// Run: npm run qa:scenario
// Requires: npm run scenario:init && npm run seed:world-cup && server on :4000
const BASE = process.env.SCENARIO_BASE_URL || 'http://127.0.0.1:4000';

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}: ${typeof json === 'object' ? json?.error ?? JSON.stringify(json) : json}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

async function scenarioFixtures(id, asOfStep) {
  return req('GET', `/api/scenarios/${encodeURIComponent(id)}/instances/Fixture${asOfStep === undefined ? '' : `?asOfStep=${asOfStep}`}`);
}
async function baseFixtures() { return req('GET', '/api/s2/explore/instances/Fixture'); }
async function scored(rows) {
  return rows.filter((r) => {
    const p = r.properties || {};
    return p.homeScore !== null && p.homeScore !== undefined && p.homeScore !== '' &&
      p.awayScore !== null && p.awayScore !== undefined && p.awayScore !== '';
  });
}

async function main() {
  const scenarioIds = [];
  try {
    const baseBefore = await baseFixtures();
    const basePlayedBefore = (await scored(baseBefore)).length;
    const baseCountries = await req('GET', '/api/s2/explore/instances/WcCountry');
    assert(baseBefore.length === 72, `expect 72 Fixtures, got ${baseBefore.length}`);
    assert(baseCountries.length === 48, `expect 48 WcCountry, got ${baseCountries.length}`);

    const scenario = await req('POST', '/api/scenarios', {
      name: `QA World Cup ${Date.now()}`,
      description: 'qa-scenario test',
      metricFunction: 'computeWorldCupStandings',
    });
    scenarioIds.push(scenario.id);
    assert(scenario.status === 'active', 'new scenario should be active');

    const baseline = await req('POST', `/api/scenarios/${encodeURIComponent(scenario.id)}/functions/computeWorldCupStandings/invoke`, { asOfStep: 0 });
    const baselineResult = baseline.result;
    assert(baselineResult.summary.fixtures === 72, 'baseline summary should see 72 fixtures');
    assert(baselineResult.summary.played === basePlayedBefore, 'baseline function should reflect main Ontology');
    assert(baselineResult.summary.unplayed > 0, 'seed should leave unplayed fixtures for prediction');
    assert(baselineResult.groupStandings.length === 12, 'should have 12 groups');
    assert(baselineResult.thirdPlace.length === 12, 'should have 12 third-place teams');

    const predict = await req('POST', `/api/scenarios/${encodeURIComponent(scenario.id)}/steps`, {
      actionApiName: 'predictRemainingFixtures',
      args: { seed: 2026 },
      label: 'qa: predict remaining fixtures',
      triggerKind: 'auto',
    });
    assert(predict.ok && predict.step.seq === 1 && predict.step.status === 'succeeded', 'prediction step should succeed as step 1');
    assert(predict.result.seed === 2026 && predict.result.updated > 0, 'prediction should update unplayed fixtures');
    assert(predict.metrics?.summary?.unplayed === 0, 'after prediction all fixtures should have scores');

    const step1Fixtures = await scenarioFixtures(scenario.id, 1);
    assert((await scored(step1Fixtures)).length === 72, 'scenario step 1 should have 72 scored fixtures');
    const baseAfterPredict = await baseFixtures();
    assert((await scored(baseAfterPredict)).length === basePlayedBefore, 'prediction must not write main Ontology');
    assert(baseAfterPredict.length === 72, 'base fixture count unchanged after prediction');

    // Manual score change becomes step 2 and must leave step 1 and base unchanged.
    const target = step1Fixtures[0];
    const before = target.properties;
    const newHome = Number(before.homeScore || 0) + 1;
    const manual = await req('POST', `/api/scenarios/${encodeURIComponent(scenario.id)}/steps`, {
      actionApiName: 'modifyFixtureScore',
      args: { fixtureRid: target.objectRid, homeScore: newHome, awayScore: Number(before.awayScore || 0) },
      label: 'qa: manual score step',
    });
    assert(manual.ok && manual.step.seq === 2 && manual.step.status === 'succeeded', 'manual step should succeed as step 2');

    const step1Again = await scenarioFixtures(scenario.id, 1);
    const step2 = await scenarioFixtures(scenario.id, 2);
    const atStep1 = step1Again.find((r) => r.objectRid === target.objectRid);
    const atStep2 = step2.find((r) => r.objectRid === target.objectRid);
    assert(atStep1.properties.homeScore === before.homeScore, 'step 1 snapshot must remain unchanged after step 2');
    assert(atStep2.properties.homeScore === newHome, 'step 2 should see manual score');
    const baseAfterManual = await baseFixtures();
    const baseTargetBefore = baseAfterPredict.find((r) => r.objectRid === target.objectRid);
    const baseTarget = baseAfterManual.find((r) => r.objectRid === target.objectRid);
    assert(JSON.stringify(baseTargetBefore.properties) === JSON.stringify(baseTarget.properties), 'manual edit must not write main Ontology');

    const diff = await req('GET', `/api/scenarios/${encodeURIComponent(scenario.id)}/steps/${encodeURIComponent(manual.step.id)}/diff`);
    assert(diff.objects.length === 1 && diff.objects[0].objectRid === target.objectRid, 'step 2 diff should contain only the edited fixture');
    assert(diff.objects[0].after.homeScore === newHome, 'diff after must contain new score');

    const metric = await req('GET', `/api/scenarios/${encodeURIComponent(scenario.id)}/steps/${encodeURIComponent(manual.step.id)}/metrics`);
    assert(metric?.value?.summary, 'step metric snapshot should exist');

    const steps = await req('GET', `/api/scenarios/${encodeURIComponent(scenario.id)}/steps`);
    assert(steps.length === 2, 'scenario should have two steps');
    assert(steps[0].editsCount === predict.result.updated, 'step 1 edits count should match prediction update count');
    assert(steps[1].editsCount === 1, 'step 2 edits count should be 1');

    const branch = await req('POST', `/api/scenarios/${encodeURIComponent(scenario.id)}/branch`, { fromStepSeq: 1, name: `QA World Cup branch ${Date.now()}` });
    scenarioIds.push(branch.id);
    const branchSteps = await req('GET', `/api/scenarios/${encodeURIComponent(branch.id)}/steps`);
    assert(branchSteps.length === 1, 'branch should contain only step <= 1');
    const branchFixtures = await scenarioFixtures(branch.id, 1);
    assert((await scored(branchFixtures)).length === 72, 'branch should preserve predicted state from step 1');
    const baseAfterAll = await baseFixtures();
    assert(baseAfterAll.length === 72 && (await scored(baseAfterAll)).length === basePlayedBefore, 'base Ontology must remain unchanged after all scenario operations');

    console.log(JSON.stringify({
      ok: true,
      scenarioId: scenario.id,
      baselinePlayed: basePlayedBefore,
      predictedUpdated: predict.result.updated,
      predictedSkipped: predict.result.skipped,
      steps: steps.map((s) => ({ seq: s.seq, status: s.status, edits: s.editsCount })),
      branch: { id: branch.id, steps: branchSteps.length },
      baseUnchanged: true,
    }, null, 2));
  } finally {
    for (const id of scenarioIds.reverse()) {
      try { await req('DELETE', `/api/scenarios/${encodeURIComponent(id)}`); } catch { /* cleanup best effort */ }
    }
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
