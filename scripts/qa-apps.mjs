// End-to-end Apps (S4 App Builder) QA against a running server.
// Run: npm run qa:apps
const BASE = process.env.APP_BUILDER_BASE_URL || 'http://127.0.0.1:4000';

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
function assert(cond, msg) { if (!cond) throw new Error(`ASSERT FAILED: ${msg}`); }

async function main() {
  let id = '';
  try {
    const created = await req('POST', '/api/apps', { name: `QA App ${Date.now()}`, description: 'qa-apps test' });
    id = created.id;
    assert(created.status === 'draft', 'new app should be draft');
    assert(Array.isArray(created.definition.pages) && created.definition.pages.length === 1, 'new app should have one page');

    const definition = {
      version: 1,
      scenarioEnabled: true,
      pages: [
        {
          id: 'p1', name: '总览', widgets: [
            { id: 'w1', type: 'markdown', title: '说明', width: 'full', config: { content: '# hello' } },
            { id: 'w2', type: 'metric', title: 'Fixtures', width: 'half', config: { objectType: 'Fixture', aggregation: 'count', property: '', filter: [] } },
            { id: 'w3', type: 'object-table', title: '赛程', width: 'full', config: { objectType: 'Fixture', columns: ['fixtureId', 'homeTeamId', 'awayTeamId'], filter: [], pageSize: 20 } },
            { id: 'w4', type: 'action', title: '预测', width: 'half', config: { actionApiName: 'predictRemainingFixtures', args: { seed: 2026 } } },
            { id: 'w5', type: 'function', title: '排名', width: 'full', config: { functionApiName: 'computeWorldCupStandings', args: {} } },
          ],
        },
        { id: 'p2', name: '第二页', widgets: [] },
      ],
    };
    const updated = await req('PUT', `/api/apps/${encodeURIComponent(id)}`, { name: created.name, description: 'updated', definition });
    assert(updated.definition.pages.length === 2, 'update should persist pages');
    assert(updated.definition.scenarioEnabled === true, 'update should persist scenarioEnabled');
    assert(updated.publishedDefinition === null || updated.publishedDefinition === undefined, 'draft update must not overwrite published snapshot');

    const published = await req('POST', `/api/apps/${encodeURIComponent(id)}/publish`);
    assert(published.status === 'published', 'publish should set status');
    assert(published.hasUnpublishedChanges === false, 'after publish there should be no unpublished changes');
    assert(published.publishedDefinition?.pages?.length === 2, 'publish should snapshot definition');
    assert(published.publishedDefinition.pages[0].widgets.length === 5, 'publish snapshot should contain widgets');

    // Editing draft after publish must not mutate published snapshot.
    const draft2 = { ...definition, pages: [{ ...definition.pages[0], name: '草稿修改' }] };
    await req('PUT', `/api/apps/${encodeURIComponent(id)}`, { definition: draft2 });
    const after = await req('GET', `/api/apps/${encodeURIComponent(id)}`);
    assert(after.definition.pages[0].name === '草稿修改', 'draft changed');
    assert(after.publishedDefinition.pages[0].name === '总览', 'published snapshot must stay unchanged after draft edit');
    assert(after.hasUnpublishedChanges === true, 'draft edit should set hasUnpublishedChanges');

    const list = await req('GET', '/api/apps');
    assert(Array.isArray(list) && list.some((a) => a.id === id), 'app should appear in list');

    await req('DELETE', `/api/apps/${encodeURIComponent(id)}`);
    id = '';
    const list2 = await req('GET', '/api/apps');
    assert(!list2.some((a) => a.id === created.id), 'deleted app should be gone');
    console.log(JSON.stringify({ ok: true, pages: 2, widgets: 5, publishedSnapshot: true, draftIsolation: true }, null, 2));
  } finally {
    if (id) { try { await req('DELETE', `/api/apps/${encodeURIComponent(id)}`); } catch { /* cleanup best effort */ } }
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
