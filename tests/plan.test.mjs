// Run with: node --test tests/plan.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Timeline, build, latestStoreys, linkRepos, placeBuildings, planRivers, storeysOf,
} from '../assets/sculpture/plan.js';

const repo = (id, days) => {
  const map = new Map(days);
  const keys = [...map.keys()];
  return {
    id, days: map, first: Math.min(...keys), last: Math.max(...keys),
    total: [...map.values()].reduce((a, b) => a + b, 0),
  };
};
const TODAY = 20813;
const repos = Array.from({ length: 40 }, (_, i) => repo(String(i), [
  [TODAY - i * 20, 3 + i], [TODAY - i * 20 - 3, 2], [TODAY - i * 20 - 30, 1],
]));
const model = { repos, first: Math.min(...repos.map((r) => r.first)) };
const timeline = new Timeline(model, TODAY);

test('time runs from 0 to 1 without going back', () => {
  assert.equal(timeline.at(timeline.first), 0);
  assert.ok(Math.abs(timeline.at(TODAY) - 1) < 1e-9);
  for (let d = timeline.first; d < TODAY; d++) assert.ok(timeline.at(d + 1) > timeline.at(d));
});

test('every repository is connected to every other', () => {
  const reached = new Set([0]);
  const links = linkRepos(repos);
  for (let i = 0; i < repos.length; i++) {
    for (const { a, b } of links) {
      if (reached.has(a)) reached.add(b);
      if (reached.has(b)) reached.add(a);
    }
  }
  assert.equal(reached.size, repos.length);
});

test('repositories that share days are linked first', () => {
  const list = [repo('a', [[1, 1], [2, 1], [3, 1]]), repo('b', [[2, 1], [3, 1]]), repo('c', [[9, 1]])];
  const links = linkRepos(list);
  assert.deepEqual([links[0].a, links[0].b, links[0].days], [0, 1, 2]);
  assert.equal(links.length, 2);
});

test('buildings stand apart and out of the water', () => {
  const { main, rivers } = planRivers(timeline);
  const water = [...main, ...rivers.flatMap((r) => r.own)];
  const places = placeBuildings(repos, linkRepos(repos), water);
  places.forEach((p, i) => {
    for (const q of places.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.z - q.z) > (p.r + q.r) * 0.95);
    for (const w of water) assert.ok(Math.hypot(p.x - w.x, p.z - w.z) > w.w + p.r * 0.6);
  });
});

test('existing buildings stay where they are', () => {
  const fixed = new Map([['0', { x: 3, z: 4 }]]);
  const [first] = placeBuildings(repos, linkRepos(repos), [], fixed);
  assert.deepEqual([first.x, first.z], [3, 4]);
});

test('rivers carry every commit', () => {
  const total = repos.reduce((n, r) => n + r.total, 0);
  assert.equal(planRivers(timeline).rivers.reduce((n, r) => n + r.commits, 0), total);
});

test('one storey per week, and a long history stays bounded', () => {
  assert.equal(storeysOf(repos[0], timeline, 10).length, 2 + Number(Math.floor((TODAY + 3) / 7) !== Math.floor(TODAY / 7)));
  const long = repo('long', Array.from({ length: 200 }, (_, i) => [timeline.first + i * 4, 5]));
  const storeys = storeysOf(long, timeline, 10);
  assert.ok(storeys.length <= 44);
});

test('every family of building gives finite geometry', () => {
  for (let number = 0; number < 33; number++) {
    for (const r of [repos[0], repo('one', [[TODAY, 1]])]) {
      let members = 0;
      const check = (...points) => points.forEach((p) => p.forEach((v) => assert.ok(Number.isFinite(v))));
      const height = build(number, 0.8, storeysOf(r, timeline, 10), {
        member: (a, b) => { members++; check(a, b); },
        panel: (points) => check(...points),
      });
      assert.ok(members > 8 && height > 0);
    }
  }
});

test('the latest commit is marked, now and at every moment before', () => {
  const buildings = repos.map((r) => ({ id: r.id, repo: r, storeys: storeysOf(r, timeline, 10) }));
  const moments = latestStoreys(buildings, timeline, '0');
  const last = moments.at(-1);
  assert.equal(last.building.id, '0');
  assert.equal(last.day, TODAY);
  assert.equal(last.storey, last.building.storeys.at(-1));
  for (const m of moments) {
    assert.ok(m.building.repo.days.has(m.day));
    assert.ok(m.storey.u <= m.u + 1e-9);
  }
});
