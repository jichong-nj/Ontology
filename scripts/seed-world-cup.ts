// Seed a notional 2026 World Cup ontology + a deterministic scenario-ready
// prediction model. Run after applying scenario.sql:
//   npm run scenario:init
//   npm run seed:world-cup
//
// The team/group assignment is NOT an official FIFA draw; it is a notional
// demo data set used to exercise manual what-if edits, automatic prediction,
// step history, and ranking computation.
import { Pool } from 'pg';
import { PostgresMetadataRepository } from '@ontology/ontology-core';
import type { ActionType, ObjectType, OntologyFunction, LinkType } from '@ontology/ontology-core';

const META_URL = process.env.META_DATABASE_URL || 'postgresql://ontology:ontology@localhost:5432/ontology';
const pool = new Pool({ connectionString: META_URL });
const repo = new PostgresMetadataRepository(pool);

const GROUPS: Array<{ groupName: string; teams: string[] }> = [
  { groupName: 'A', teams: ['美国', '墨西哥', '日本', '加纳'] },
  { groupName: 'B', teams: ['加拿大', '意大利', '韩国', '塞内加尔'] },
  { groupName: 'C', teams: ['苏格兰', '巴西', '海地', '摩洛哥'] },
  { groupName: 'D', teams: ['南非', '捷克', '阿根廷', '突尼斯'] },
  { groupName: 'E', teams: ['法国', '尼日利亚', '澳大利亚', '卡塔尔'] },
  { groupName: 'F', teams: ['西班牙', '乌拉圭', '沙特阿拉伯', '埃及'] },
  { groupName: 'G', teams: ['英格兰', '哥伦比亚', '伊朗', '喀麦隆'] },
  { groupName: 'H', teams: ['德国', '厄瓜多尔', '科特迪瓦', '牙买加'] },
  { groupName: 'I', teams: ['葡萄牙', '秘鲁', '阿尔及利亚', '威尔士'] },
  { groupName: 'J', teams: ['荷兰', '智利', '马里', '挪威'] },
  { groupName: 'K', teams: ['比利时', '巴拉圭', '瑞典', '塞尔维亚'] },
  { groupName: 'L', teams: ['克罗地亚', '丹麦', '瑞士', '波兰'] },
];

// strengths are just a deterministic ordering for the notional model.
const RANK_ORDER = [
  '阿根廷', '法国', '西班牙', '英格兰', '巴西', '葡萄牙', '荷兰', '比利时', '德国', '意大利',
  '克罗地亚', '摩洛哥', '乌拉圭', '哥伦比亚', '美国', '墨西哥', '日本', '塞内加尔', '伊朗', '丹麦',
  '瑞士', '韩国', '澳大利亚', '厄瓜多尔', '瑞典', '挪威', '波兰', '威尔士', '塞尔维亚', '捷克',
  '苏格兰', '埃及', '阿尔及利亚', '尼日利亚', '喀麦隆', '突尼斯', '马里', '科特迪瓦', '加纳', '南非',
  '加拿大', '卡塔尔', '沙特阿拉伯', '海地', '牙买加', '智利', '秘鲁', '巴拉圭',
];

const property = (apiName: string, displayName: string, type: any, required = false) => ({
  apiName, displayName, type, required,
});

const wcCountryType: ObjectType = {
  apiName: 'WcCountry',
  displayName: '世界杯球队',
  description: '2026 世界杯演示用的国家队/球队对象（非官方分组）。',
  properties: [
    property('teamId', '球队ID', 'string', true),
    property('name', '球队名称', 'string', true),
    property('groupName', '小组', 'string', true),
    property('fifaRanking', 'FIFA排名', 'integer'),
    property('fifaPoints', 'FIFA积分', 'float'),
    property('confederation', '所属大洲足联', 'string'),
    property('founded', '成立年份', 'integer'),
  ],
  implementsInterfaces: [],
  titleProperty: 'name',
  version: 1,
  createdAt: '',
  updatedAt: '',
};

const fixtureType: ObjectType = {
  apiName: 'Fixture',
  displayName: '世界杯赛程',
  description: '2026 世界杯演示用的小组赛场次/比分对象。',
  properties: [
    property('fixtureId', '赛程ID', 'string', true),
    property('groupName', '小组', 'string'),
    property('homeTeamId', '主队ID', 'string', true),
    property('awayTeamId', '客队ID', 'string', true),
    property('homeScore', '主队进球', 'integer'),
    property('awayScore', '客队进球', 'integer'),
    property('kickoff', '开赛时间', 'string'),
    property('matchday', '比赛轮次', 'integer'),
    property('stage', '阶段', 'string'),
  ],
  implementsInterfaces: [],
  titleProperty: 'fixtureId',
  version: 1,
  createdAt: '',
  updatedAt: '',
};

const fixtureHomeTeamLink: LinkType = {
  apiName: 'FixtureHomeTeam', displayName: '赛程主队', sourceType: 'Fixture', targetType: 'WcCountry',
  sourceCardinality: 'many', targetCardinality: 'one', instanceSource: 'managed', version: 1,
};
const fixtureAwayTeamLink: LinkType = {
  apiName: 'FixtureAwayTeam', displayName: '赛程客队', sourceType: 'Fixture', targetType: 'WcCountry',
  sourceCardinality: 'many', targetCardinality: 'one', instanceSource: 'managed', version: 1,
};

const COMPUTE_STANDINGS_BODY = `
return async (args, ctx) => {
  const fixtures = await ctx.objects('Fixture');
  const countries = await ctx.objects('WcCountry');
  const teamMap = new Map();
  for (const c of countries) {
    const p = c.properties || {};
    const teamId = String(p.teamId || (c.objectRid || '').split(':').pop() || '');
    if (!teamId) continue;
    teamMap.set(teamId, {
      teamId,
      name: String(p.name || teamId),
      groupName: String(p.groupName || ''),
      fifaRanking: Number(p.fifaRanking || 9999),
      fifaPoints: Number(p.fifaPoints || 1500),
      objectRid: c.objectRid,
    });
  }
  const stats = new Map();
  for (const t of teamMap.values()) {
    stats.set(t.teamId, {
      ...t, played: 0, won: 0, drawn: 0, lost: 0, goalsFor: 0, goalsAgainst: 0,
      goalDifference: 0, points: 0, groupRank: null, thirdPlaceRank: null,
      overallRank: null, qualified: false,
    });
  }
  const results = [];
  for (const f of fixtures) {
    const p = f.properties || {};
    const homeId = String(p.homeTeamId || '');
    const awayId = String(p.awayTeamId || '');
    const hasHome = p.homeScore !== null && p.homeScore !== undefined && p.homeScore !== '';
    const hasAway = p.awayScore !== null && p.awayScore !== undefined && p.awayScore !== '';
    if (!hasHome || !hasAway) continue;
    const h = stats.get(homeId); const a = stats.get(awayId);
    if (!h || !a) continue;
    const hg = Number(p.homeScore); const ag = Number(p.awayScore);
    if (!Number.isFinite(hg) || !Number.isFinite(ag)) continue;
    h.played++; a.played++;
    h.goalsFor += hg; h.goalsAgainst += ag;
    a.goalsFor += ag; a.goalsAgainst += hg;
    if (hg > ag) { h.won++; h.points += 3; a.lost++; }
    else if (hg < ag) { a.won++; a.points += 3; h.lost++; }
    else { h.drawn++; a.drawn++; h.points += 1; a.points += 1; }
    h.goalDifference = h.goalsFor - h.goalsAgainst;
    a.goalDifference = a.goalsFor - a.goalsAgainst;
    results.push({ homeId, awayId, homeGoals: hg, awayGoals: ag, groupName: String(p.groupName || h.groupName || '') });
  }
  function baseCmp(a, b) {
    return (b.points - a.points) || (b.goalDifference - a.goalDifference) || (b.goalsFor - a.goalsFor) || (a.fifaRanking - b.fifaRanking) || a.name.localeCompare(b.name);
  }
  function sameBase(a, b) {
    return a.points === b.points && a.goalDifference === b.goalDifference && a.goalsFor === b.goalsFor;
  }
  function h2hStats(teams) {
    const ids = new Set(teams.map((t) => t.teamId));
    const mini = new Map();
    for (const t of teams) mini.set(t.teamId, { points: 0, gd: 0, gf: 0 });
    for (const r of results) {
      if (!ids.has(r.homeId) || !ids.has(r.awayId)) continue;
      const h = mini.get(r.homeId), a = mini.get(r.awayId);
      if (!h || !a) continue;
      h.gf += r.homeGoals; h.gd += r.homeGoals - r.awayGoals;
      a.gf += r.awayGoals; a.gd += r.awayGoals - r.homeGoals;
      if (r.homeGoals > r.awayGoals) h.points += 3;
      else if (r.homeGoals < r.awayGoals) a.points += 3;
      else { h.points += 1; a.points += 1; }
    }
    return mini;
  }
  function sortTeams(teams) {
    const arr = teams.slice().sort(baseCmp);
    let i = 0;
    while (i < arr.length) {
      let j = i + 1;
      while (j < arr.length && sameBase(arr[i], arr[j])) j++;
      if (j - i > 1) {
        const block = arr.slice(i, j);
        const mini = h2hStats(block);
        block.sort((a, b) => {
          const ma = mini.get(a.teamId), mb = mini.get(b.teamId);
          return (mb.points - ma.points) || (mb.gd - ma.gd) || (mb.gf - ma.gf) || (a.fifaRanking - b.fifaRanking) || a.name.localeCompare(b.name);
        });
        arr.splice(i, j - i, ...block);
      }
      i = j;
    }
    return arr;
  }
  function cmpOverall(a, b) {
    return (b.points - a.points) || (b.goalDifference - a.goalDifference) || (b.goalsFor - a.goalsFor) || (a.fifaRanking - b.fifaRanking) || a.name.localeCompare(b.name);
  }
  const groups = new Map();
  for (const t of stats.values()) {
    if (!groups.has(t.groupName)) groups.set(t.groupName, []);
    groups.get(t.groupName).push(t);
  }
  const groupStandings = [];
  for (const groupName of Array.from(groups.keys()).sort()) {
    const sorted = sortTeams(groups.get(groupName));
    sorted.forEach((t, idx) => {
      t.groupRank = idx + 1;
      t.qualified = idx < 2;
    });
    groupStandings.push({
      groupName,
      teams: sorted.map((t) => ({
        teamId: t.teamId, name: t.name, groupName: t.groupName, groupRank: t.groupRank,
        fifaRanking: t.fifaRanking, played: t.played, won: t.won, drawn: t.drawn, lost: t.lost,
        goalsFor: t.goalsFor, goalsAgainst: t.goalsAgainst, goalDifference: t.goalDifference,
        points: t.points, qualified: t.qualified,
      })),
    });
  }
  const thirds = Array.from(stats.values()).filter((t) => t.groupRank === 3);
  thirds.sort(cmpOverall);
  thirds.forEach((t, idx) => { t.thirdPlaceRank = idx + 1; t.qualified = idx < 8; });
  for (const g of groupStandings) {
    for (const t of g.teams) {
      const src = stats.get(t.teamId);
      t.qualified = !!(src && src.qualified);
    }
  }
  const all = Array.from(stats.values());
  const winners = all.filter((t) => t.groupRank === 1).sort(cmpOverall);
  const runnersUp = all.filter((t) => t.groupRank === 2).sort(cmpOverall);
  const qualifiedThirds = all.filter((t) => t.groupRank === 3 && t.qualified).sort(cmpOverall);
  const rest = all.filter((t) => !t.qualified).sort(cmpOverall);
  const overall = [];
  for (const item of [['winner', winners], ['runner_up', runnersUp], ['qualified_third', qualifiedThirds], ['missed', rest]]) {
    const tier = item[0]; const list = item[1];
    for (const t of list) {
      t.overallRank = overall.length + 1;
      overall.push({
        overallRank: t.overallRank, tier, teamId: t.teamId, name: t.name, groupName: t.groupName,
        groupRank: t.groupRank, thirdPlaceRank: t.thirdPlaceRank, fifaRanking: t.fifaRanking,
        played: t.played, won: t.won, drawn: t.drawn, lost: t.lost,
        goalsFor: t.goalsFor, goalsAgainst: t.goalsAgainst, goalDifference: t.goalDifference,
        points: t.points, qualified: t.qualified,
      });
    }
  }
  const qualifiedTeams = winners.length + runnersUp.length + Math.min(8, thirds.length);
  return {
    generatedAt: new Date().toISOString(),
    summary: {
      teams: teamMap.size, groups: groupStandings.length, fixtures: fixtures.length,
      played: results.length, unplayed: fixtures.length - results.length,
      qualifiedTeams, thirdPlaceQualified: Math.min(8, thirds.length),
    },
    thirdPlace: thirds.map((t) => ({
      thirdPlaceRank: t.thirdPlaceRank, teamId: t.teamId, name: t.name, groupName: t.groupName,
      fifaRanking: t.fifaRanking, played: t.played, won: t.won, drawn: t.drawn, lost: t.lost,
      goalsFor: t.goalsFor, goalsAgainst: t.goalsAgainst, goalDifference: t.goalDifference,
      points: t.points, qualified: t.qualified,
    })),
    groupStandings,
    overall,
  };
};
`;

const MODIFY_SCORE_BODY = `
return async (args, ctx) => {
  const fixtureRid = String(args.fixtureRid || '').trim();
  if (!fixtureRid) throw new Error('fixtureRid 必填');
  const homeScore = Number(args.homeScore);
  const awayScore = Number(args.awayScore);
  if (!Number.isInteger(homeScore) || homeScore < 0 || homeScore > 20) throw new Error('homeScore 必须是 0-20 的整数');
  if (!Number.isInteger(awayScore) || awayScore < 0 || awayScore > 20) throw new Error('awayScore 必须是 0-20 的整数');
  const rid = fixtureRid.includes(':') ? fixtureRid : 'Fixture:' + fixtureRid;
  const fixtures = await ctx.objects('Fixture');
  const found = fixtures.find((f) => f.objectRid === rid);
  if (!found) throw new Error('Fixture 不存在: ' + rid);
  await ctx.repo.writeObjectPatch('Fixture', rid, { homeScore, awayScore }, 'action:modifyFixtureScore');
  return { fixtureRid: rid, homeScore, awayScore };
};
`;

const PREDICT_REMAINING_BODY = `
return async (args, ctx) => {
  const rawSeed = args.seed === undefined || args.seed === null || args.seed === '' ? 2026 : Number(args.seed);
  if (!Number.isFinite(rawSeed)) throw new Error('seed 必须是数字');
  const seed = Math.trunc(rawSeed) >>> 0 || 2026;
  const force = !!args.force;
  let state = seed;
  function rand() {
    state = (state + 0x6D2B79F5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function poisson(lambda) {
    const L = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do { k++; p *= rand(); } while (p > L && k < 50);
    return k - 1;
  }
  const fixtures = await ctx.objects('Fixture');
  const countries = await ctx.objects('WcCountry');
  const teamMap = new Map();
  for (const c of countries) {
    const p = c.properties || {};
    const id = String(p.teamId || (c.objectRid || '').split(':').pop() || '');
    if (id) teamMap.set(id, { fifaPoints: Number(p.fifaPoints || 1500), fifaRanking: Number(p.fifaRanking || 9999) });
  }
  const sortedFixtures = fixtures.slice().sort((a, b) => String(a.objectRid).localeCompare(String(b.objectRid)));
  let updated = 0;
  let skipped = 0;
  const predictions = [];
  for (const f of sortedFixtures) {
    const p = f.properties || {};
    const hasHome = p.homeScore !== null && p.homeScore !== undefined && p.homeScore !== '';
    const hasAway = p.awayScore !== null && p.awayScore !== undefined && p.awayScore !== '';
    if (hasHome && hasAway && !force) { skipped++; continue; }
    const home = teamMap.get(String(p.homeTeamId || ''));
    const away = teamMap.get(String(p.awayTeamId || ''));
    if (!home || !away) { skipped++; continue; }
    const diff = (home.fifaPoints - away.fifaPoints) / 100;
    const homeLambda = Math.max(0.2, Math.min(4, 1.35 + diff * 0.25));
    const awayLambda = Math.max(0.2, Math.min(4, 1.15 - diff * 0.25));
    let homeScore = poisson(homeLambda);
    let awayScore = poisson(awayLambda);
    if (homeScore > 8) homeScore = 8;
    if (awayScore > 8) awayScore = 8;
    await ctx.repo.writeObjectPatch('Fixture', f.objectRid, { homeScore, awayScore }, 'action:predictRemainingFixtures');
    updated++;
    predictions.push({ fixtureRid: f.objectRid, homeScore, awayScore });
  }
  return { seed, force, updated, skipped, predictions };
};
`;

const functions: OntologyFunction[] = [
  {
    apiName: 'computeWorldCupStandings',
    displayName: '计算世界杯小组/第三名/总排名',
    language: 'typescript', entry: 'computeWorldCupStandings',
    inputs: [], outputs: ['object'],
    outputSpec: [{ name: 'standings', type: 'object' }],
    kind: 'query', pure: true,
    description: '读取当前 Scenario 里的 Fixture 和 WcCountry，按 FIFA 规则计算小组排名、第三名竞争和总体排名。',
    body: COMPUTE_STANDINGS_BODY, version: 1,
  },
  {
    apiName: 'modifyFixtureScore',
    displayName: '修改赛程比分',
    language: 'typescript', entry: 'modifyFixtureScore',
    inputs: [
      { name: 'fixtureRid', type: 'string', required: true, description: 'Fixture 对象 RID' },
      { name: 'homeScore', type: 'integer', required: true, description: '主队进球数' },
      { name: 'awayScore', type: 'integer', required: true, description: '客队进球数' },
    ],
    outputs: ['object'], outputSpec: [{ name: 'result', type: 'object' }],
    kind: 'edit', pure: false,
    description: '在 Scenario 中修改一场比赛比分；通过 Action 逐步执行。',
    body: MODIFY_SCORE_BODY, version: 1,
  },
  {
    apiName: 'predictRemainingFixtures',
    displayName: '预测尚未进行的比赛',
    language: 'typescript', entry: 'predictRemainingFixtures',
    inputs: [
      { name: 'seed', type: 'integer', required: false, description: '随机种子；相同种子可复现相同预测' },
      { name: 'force', type: 'boolean', required: false, description: 'true 时覆盖已有比分' },
    ],
    outputs: ['object'], outputSpec: [{ name: 'result', type: 'object' }],
    kind: 'edit', pure: false,
    description: '用球队 FIFA 积分的泊松进球模型为未赛场次生成预测比分，写入当前 Scenario。',
    body: PREDICT_REMAINING_BODY, version: 1,
  },
];

const actions: ActionType[] = [
  {
    apiName: 'modifyFixtureScore',
    displayName: '修改赛程比分',
    parameters: [
      { name: 'fixtureRid', type: 'string', required: true },
      { name: 'homeScore', type: 'integer', required: true },
      { name: 'awayScore', type: 'integer', required: true },
    ],
    validationRules: [],
    effect: { kind: 'function', ref: 'modifyFixtureScore' },
    version: 1,
  },
  {
    apiName: 'predictRemainingFixtures',
    displayName: '预测剩余赛程',
    parameters: [
      { name: 'seed', type: 'integer', required: false },
      { name: 'force', type: 'boolean', required: false },
    ],
    validationRules: [],
    effect: { kind: 'function', ref: 'predictRemainingFixtures' },
    version: 1,
  },
];

async function ensureDefinitions(): Promise<void> {
  for (const ot of [wcCountryType, fixtureType]) {
    if (!(await repo.getObjectType(ot.apiName))) {
      await repo.createObjectType(ot);
      console.log(`[world-cup] 对象类型已创建: ${ot.apiName}`);
    }
  }
  for (const lt of [fixtureHomeTeamLink, fixtureAwayTeamLink]) {
    if (!(await repo.getLinkType(lt.apiName))) {
      await repo.createLinkType(lt);
      console.log(`[world-cup] 关系类型已创建: ${lt.apiName}`);
    }
  }
  for (const fn of functions) {
    const existing = await repo.getFunction(fn.apiName);
    if (!existing) {
      await repo.createFunction(fn);
      console.log(`[world-cup] 函数已创建: ${fn.apiName}`);
    } else {
      // keep the demo model in sync with this seed, while preserving other functions.
      await repo.updateFunction(fn.apiName, {
        displayName: fn.displayName, description: fn.description,
        inputs: fn.inputs as any, outputs: fn.outputs as any, outputSpec: fn.outputSpec as any,
        kind: fn.kind, pure: fn.pure, body: fn.body, version: fn.version,
      });
    }
  }
  for (const a of actions) {
    if (!(await repo.getAction(a.apiName))) {
      await repo.createAction(a);
      console.log(`[world-cup] Action 已创建: ${a.apiName}`);
    } else {
      await repo.updateAction(a.apiName, {
        displayName: a.displayName, parameters: a.parameters, effect: a.effect, version: a.version,
      } as any);
    }
  }
}

async function ensureLink(linkType: string, sourceRid: string, targetRid: string) {
  const rows = await repo.listLinkInstances(linkType, sourceRid);
  if (!rows.some((r) => r.targetRid === targetRid)) {
    await repo.createLinkInstance(linkType, sourceRid, targetRid);
  }
}

async function seedData(reset = false): Promise<void> {
  const existingCountries = await repo.listObjectProperties('WcCountry');
  const existingFixtures = await repo.listObjectProperties('Fixture');
  if ((existingCountries.length || existingFixtures.length) && !reset) {
    console.log('[world-cup] 已存在 World Cup 演示数据，跳过数据 seed（如需重建：npx tsx scripts/seed-world-cup.ts --reset）');
    return;
  }
  if (reset) {
    await repo.clearObjectWrites('Fixture');
    await repo.clearObjectWrites('WcCountry');
    await repo.clearLinkInstances('FixtureHomeTeam');
    await repo.clearLinkInstances('FixtureAwayTeam');
  }
  const rankIndex = new Map(RANK_ORDER.map((name, i) => [name, i]));
  let teamSerial = 0;
  const teamIdByName = new Map<string, string>();
  for (const g of GROUPS) {
    for (const name of g.teams) {
      teamSerial++;
      const teamId = `T${String(teamSerial).padStart(2, '0')}`;
      teamIdByName.set(name, teamId);
      const rank = (rankIndex.get(name) ?? 47) + 1;
      await repo.writeObjectPatch('WcCountry', teamId, {
        teamId, name, groupName: g.groupName, fifaRanking: rank,
        fifaPoints: 1850 - (rank - 1) * 7, confederation: '演示', founded: 1900,
      }, 'seed:world-cup');
    }
  }
  let fixtureSerial = 0;
  const pairsByRound = [
    [[1, 3], [2, 0]],
    [[0, 3], [1, 2]],
    [[0, 1], [2, 3]],
  ];
  for (const g of GROUPS) {
    const ids = g.teams.map((name) => teamIdByName.get(name) as string);
    for (let round = 0; round < 3; round++) {
      for (const [hi, ai] of pairsByRound[round]) {
        fixtureSerial++;
        const fixtureId = `G${g.groupName}-${round + 1}-${hi + 1}-${ai + 1}`;
        const homeTeamId = ids[hi];
        const awayTeamId = ids[ai];
        const patch: Record<string, unknown> = {
          fixtureId, groupName: g.groupName, homeTeamId, awayTeamId,
          kickoff: `2026-06-${String(11 + round * 5 + fixtureSerial % 4).padStart(2, '0')}T20:00:00Z`,
          matchday: round + 1, stage: '小组赛',
        };
        // A small notional "already played" baseline. Group C matches mirror the
        // video's example; all other fixtures remain unplayed for prediction.
        if (g.groupName === 'C') {
          if (homeTeamId === teamIdByName.get('巴西') && awayTeamId === teamIdByName.get('摩洛哥')) {
            patch.homeScore = 1; patch.awayScore = 1;
          } else if (homeTeamId === teamIdByName.get('海地') && awayTeamId === teamIdByName.get('苏格兰')) {
            patch.homeScore = 0; patch.awayScore = 1;
          }
        }
        if (g.groupName === 'D' && homeTeamId === teamIdByName.get('南非') && awayTeamId === teamIdByName.get('捷克')) {
          patch.homeScore = 1; patch.awayScore = 1;
        }
        await repo.writeObjectPatch('Fixture', fixtureId, patch, 'seed:world-cup');
        await ensureLink('FixtureHomeTeam', `Fixture:${fixtureId}`, `WcCountry:${homeTeamId}`);
        await ensureLink('FixtureAwayTeam', `Fixture:${fixtureId}`, `WcCountry:${awayTeamId}`);
      }
    }
  }
  console.log(`[world-cup] 已写入 ${teamSerial} 支球队、${fixtureSerial} 场比赛`);
}

async function main() {
  const reset = process.argv.includes('--reset');
  await ensureDefinitions();
  await seedData(reset);
}

main()
  .then(() => console.log('[world-cup] seed 完成'))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => pool.end());
