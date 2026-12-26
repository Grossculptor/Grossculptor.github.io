// Run with: node --test tests/data.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { CommitFeed, activity, compose, counts, gained } from '../assets/sculpture/data.js';

globalThis.document = { hidden: false, addEventListener() {} };

const T0 = '2026-01-10T10:00:00Z';
const repo = {
  id: '1', name: 'open', full: 'Me/open', branch: 'main', created: '2026-01-01T00:00:00Z',
  fork: false, days: [[20463, 2]], known: ['aaaaaaaaaa'], recent: [],
};
const hidden = { id: 'x', private: true, days: [[20462, 5]] };
const snapshot = (over = {}) => ({ owner: 'Me', generated: T0, repos: [repo, hidden], ...over });
const commit = (sha, login = 'me', at = '2026-01-10T10:05:00Z') => ({
  sha: sha.repeat(40), author: { login },
  commit: { message: 'Hi\nthere', author: { name: login, date: at }, committer: { date: at } },
});
const push = (id, at, ref = 'refs/heads/main') => ({
  id, type: 'PushEvent', created_at: at, repo: { name: 'Me/open' }, payload: { ref },
});
const reply = (body, status = 200, headers = {}) => ({
  ok: status === 200, status, json: async () => body, headers: new Map(Object.entries(headers)),
});

function feed(world) {
  const out = { models: [], states: [] };
  const f = new CommitFeed({
    snapshotUrl: 'snap', seedUrl: 'seed', api: 'api',
    onModel: (m, news) => out.models.push([m.total, news]),
    onStatus: (s) => out.states.push(s.state),
    fetcher: async (url) => {
      world.calls = [...(world.calls ?? []), url];
      if (url === 'snap') return world.snapshot ? reply(world.snapshot) : reply(null, 404);
      if (url === 'seed') return reply({ ...snapshot(), seed: true });
      if (url.includes('/events/')) return world.limited ? reply(null, 403, { 'x-ratelimit-reset': '9999999999' }) : reply(world.events ?? []);
      const page = Number(new URL(url, 'http://x').searchParams.get('page'));
      return reply((world.commits ?? []).slice((page - 1) * 100, page * 100));
    },
  });
  return { f, out };
}
const begin = async (f) => { await f.start(); clearInterval(f.timer); };

test('a push shows up once, and never twice', async () => {
  const world = { snapshot: snapshot(), events: [] };
  const { f, out } = feed(world);
  await begin(f);
  assert.equal(out.models.at(-1)[0], 7);

  world.events = [push('e1', '2026-01-10T10:06:00Z')];
  world.commits = [commit('b'), commit('a')]; // "a" is already in the snapshot
  f.eventsAt = 0;
  await f.tick();
  assert.deepEqual(out.models.at(-1), [8, [{ id: '1', count: 1 }]]);

  f.eventsAt = 0;
  await f.tick();
  assert.equal(out.models.length, 2);

  // The next snapshot contains the same commit.
  world.snapshot = snapshot({
    generated: '2026-01-10T10:10:00Z',
    repos: [{ ...repo, days: [[20463, 3]], known: ['bbbbbbbbbb', 'aaaaaaaaaa'] }, hidden],
  });
  f.snapshotAt = 0;
  await f.tick();
  assert.deepEqual(out.models.at(-1), [8, []]);
});

test('a push of more than 100 commits is read completely', async () => {
  const many = Array.from({ length: 130 }, (_, i) => ({ ...commit('b'), sha: String(i).padStart(10, '0').repeat(4) }));
  const world = { snapshot: snapshot(), commits: many, events: [push('e1', '2026-01-10T10:06:00Z')] };
  const { f, out } = feed(world);
  await begin(f);
  assert.equal(out.models.at(-1)[0], 137);
});

test('old pushes and other branches are ignored', async () => {
  const world = {
    snapshot: snapshot(), commits: [commit('b')],
    events: [push('e1', '2026-01-10T09:00:00Z'), push('e2', '2026-01-10T10:06:00Z', 'refs/heads/draft')],
  };
  const { f, out } = feed(world);
  await begin(f);
  assert.equal(out.models.at(-1)[0], 7);
});

test('private growth is noticed from counts alone', async () => {
  const world = { snapshot: snapshot() };
  const { f, out } = feed(world);
  await begin(f);
  world.snapshot = snapshot({ generated: '2026-01-10T10:10:00Z', repos: [repo, { ...hidden, days: [[20462, 5], [20463, 4]] }] });
  f.snapshotAt = 0;
  await f.tick();
  assert.deepEqual(out.models.at(-1), [11, [{ id: 'x', count: 4 }]]);
});

test('falls back to the saved form, then switches without fake news', async () => {
  const world = {};
  const { f, out } = feed(world);
  await begin(f);
  assert.equal(f.model.seed, true);
  world.snapshot = snapshot({ generated: '2026-01-10T10:10:00Z', repos: [{ ...repo, days: [[20463, 50]] }] });
  f.snapshotAt = 0;
  await f.tick();
  assert.deepEqual(out.models.at(-1), [50, []]);
});

test('waits for the reset time when GitHub says slow down', async () => {
  const { f } = feed({ snapshot: snapshot(), limited: true });
  await begin(f);
  assert.equal(f.eventsAt, 9999999999000);
});

test('renamed private strands are not new commits', () => {
  const a = compose(snapshot());
  const b = compose(snapshot({ repos: [repo, ...['p', 'q', 'r'].map((id) => ({ ...hidden, id }))] }));
  assert.deepEqual(gained(compose(snapshot({ repos: [repo, ...['1a', '1b', '1c'].map((id) => ({ ...hidden, id }))] })), b), []);
  assert.equal(gained(a, compose(snapshot())).length, 0);
});

test('automation is not counted', () => {
  assert.equal(counts(commit('c', 'github-actions[bot]'), repo, 'Me'), false);
  assert.equal(counts(commit('c', 'claude'), repo, 'Me'), true);
  assert.equal(counts(commit('c', 'claude'), { ...repo, fork: true }, 'Me'), false);
});

test('the newest commit leads the activity, public or private', () => {
  const recent = [{ sha: 'a', at: '2026-01-10T09:00:00Z', msg: 'x' }];
  const first = (days) => activity(compose(snapshot({ repos: [{ ...repo, recent }, { ...hidden, days }] })))[0].repo.id;
  assert.equal(first([[20462, 5]]), '1');
  assert.equal(first([[20464, 1]]), 'x');
});
