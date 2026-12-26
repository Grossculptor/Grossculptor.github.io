// Everything about where the commits come from. No drawing happens here.
//
// Two sources are combined:
//   1. a snapshot of all repositories, collected every few minutes by the
//      "Living Commit Sculpture" workflow and read from the data branch
//   2. GitHub's public event stream, polled by this page, which shows pushes
//      to public repositories before the next snapshot exists

export const DAY = 86400000;
const AUTOMATION = new Set(['github-actions', 'github-actions[bot]', 'dependabot[bot]']);
const EVENTS_EVERY = 75000; // GitHub allows 60 anonymous requests per hour
const SNAPSHOT_EVERY = 120000;

export const dayOf = (iso) => Math.floor(Date.parse(iso) / DAY);

/** Combine a snapshot with commits seen live into the model that gets drawn. */
export function compose(snapshot, live = new Map()) {
  const repos = snapshot.repos.map((repo) => {
    const days = new Map(repo.days);
    const extra = [...(live.get(repo.id)?.values() ?? [])];
    for (const c of extra) days.set(dayOf(c.at), (days.get(dayOf(c.at)) ?? 0) + 1);
    let total = 0;
    let first = Infinity;
    let last = -Infinity;
    for (const [day, n] of days) {
      total += n;
      first = Math.min(first, day);
      last = Math.max(last, day);
    }
    const recent = [...extra, ...(repo.recent ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return {
      id: repo.id, name: repo.name ?? null, url: repo.url ?? null, lang: repo.lang ?? null,
      days, total, first, last, recent,
    };
  });
  return {
    repos,
    total: repos.reduce((sum, r) => sum + r.total, 0),
    first: Math.min(...repos.map((r) => r.first)),
    generated: snapshot.generated,
    seed: Boolean(snapshot.seed),
    privateStale: Boolean(snapshot.privateStale),
  };
}

/**
 * Latest commits first. A private repository publishes only days, so its
 * entry counts from the start of its last day.
 */
export function activity(model) {
  const items = [];
  for (const repo of model.repos) {
    if (repo.name) {
      for (const c of repo.recent.slice(0, 2)) items.push({ repo, at: Date.parse(c.at), commit: c });
    } else items.push({ repo, at: repo.last * DAY, commit: null });
  }
  const size = ({ repo }) => repo.days.get(repo.last);
  return items.sort((a, b) => b.at - a.at || size(b) - size(a) || (a.repo.id < b.repo.id ? -1 : 1));
}

/** Repositories that gained commits between two models. */
export function gained(before, after) {
  if (!before || before.seed !== after.seed) return [];
  const old = new Map(before.repos.map((r) => [r.id, r.total]));
  // A renewed token renames every private strand. That is not new work.
  const known = after.repos.filter((r) => old.has(r.id)).length;
  if (known < before.repos.length / 2) return [];
  return after.repos
    .map((r) => ({ id: r.id, count: r.total - (old.get(r.id) ?? 0) }))
    .filter((g) => g.count > 0);
}

/** Same rule as scripts/collect_commits.py. */
export function counts(commit, repo, owner) {
  const login = commit.author?.login;
  if (AUTOMATION.has(login) || AUTOMATION.has(commit.commit.author.name)) return false;
  if (login?.toLowerCase() === owner.toLowerCase()) return true;
  return !repo.fork && Date.parse(commit.commit.committer.date) >= Date.parse(repo.created);
}

export class CommitFeed {
  /**
   * onModel(model, gained) runs whenever the picture should change,
   * onStatus({ state, checked }) after every check.
   */
  constructor({ snapshotUrl, seedUrl, api = 'https://api.github.com', onModel, onStatus, fetcher }) {
    Object.assign(this, { snapshotUrl, seedUrl, api, onModel, onStatus });
    this.fetch = fetcher ?? ((...args) => fetch(...args));
    this.live = new Map();
    this.handled = new Set();
    this.snapshot = null;
    this.model = null;
    this.eventsAt = 0;
    this.snapshotAt = 0;
    this.checked = null;
  }

  async start() {
    const [fresh, seed] = await Promise.all([
      this.readSnapshot(),
      this.fetch(this.seedUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    this.adopt(fresh ?? seed);
    if (!this.snapshot) throw new Error('No commit data could be loaded');
    this.snapshotAt = Date.now() + SNAPSHOT_EVERY;
    await this.tick();
    this.timer = setInterval(() => this.tick(), 5000);
    document.addEventListener('visibilitychange', () => this.tick());
  }

  async tick() {
    if (document.hidden || this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      if (now >= this.snapshotAt) {
        this.snapshotAt = now + SNAPSHOT_EVERY;
        const fresh = await this.readSnapshot();
        if (fresh && fresh.generated !== this.snapshot.generated) this.adopt(fresh);
      }
      if (now >= this.eventsAt) {
        this.eventsAt = now + EVENTS_EVERY;
        await this.readEvents();
      }
    } finally {
      this.busy = false;
    }
  }

  async readSnapshot() {
    try {
      const response = await this.fetch(this.snapshotUrl, { cache: 'no-cache' });
      if (!response.ok) return null;
      const data = await response.json();
      if (!data.repos?.length) return null;
      this.seen();
      return data;
    } catch {
      return null;
    }
  }

  adopt(snapshot) {
    if (!snapshot) return;
    this.snapshot = snapshot;
    const generated = Date.parse(snapshot.generated);
    for (const [id, commits] of this.live) {
      const known = new Set(snapshot.repos.find((r) => r.id === id)?.known);
      for (const [sha, c] of commits) {
        if (known.has(sha) || c.seenAt < generated) commits.delete(sha);
      }
    }
    this.publish();
  }

  publish() {
    const next = compose(this.snapshot, this.live);
    const news = gained(this.model, next);
    this.model = next;
    this.onModel(next, news);
  }

  seen() {
    this.checked = Date.now();
    this.onStatus({ state: 'live', checked: this.checked });
  }

  async ask(path) {
    const response = await this.fetch(`${this.api}/${path}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (response.status === 403 || response.status === 429) {
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      this.eventsAt = Math.max(this.eventsAt, reset || Date.now() + 15 * 60000);
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  }

  async readEvents() {
    const { owner, generated, repos } = this.snapshot;
    try {
      const events = await this.ask(`users/${owner}/events/public?per_page=30`);
      this.seen();
      const touched = new Map();
      for (const event of events) {
        if (event.type !== 'PushEvent' || this.handled.has(event.id)) continue;
        if (Date.parse(event.created_at) < Date.parse(generated)) continue;
        const repo = repos.find((r) => r.full === event.repo.name);
        if (!repo || event.payload.ref !== `refs/heads/${repo.branch}`) continue;
        touched.set(repo, [...(touched.get(repo) ?? []), event.id]);
      }
      let changed = false;
      const since = new Date(Date.parse(generated) - 2 * DAY).toISOString();
      for (const [repo, ids] of touched) {
        const list = [];
        // Five pages at most, to stay within the hourly limit. The next
        // snapshot brings whatever a larger push contains beyond that.
        for (let page = 1; page <= 5; page++) {
          const batch = await this.ask(`repos/${repo.full}/commits?per_page=100&since=${since}&page=${page}`);
          list.push(...batch);
          if (batch.length < 100) break;
        }
        ids.forEach((id) => this.handled.add(id));
        const known = new Set(repo.known);
        const mine = this.live.get(repo.id) ?? new Map();
        for (const c of list) {
          const sha = c.sha.slice(0, 10);
          if (known.has(sha) || mine.has(sha) || !counts(c, repo, owner)) continue;
          mine.set(sha, {
            sha, at: c.commit.author.date, msg: c.commit.message.split('\n', 1)[0], seenAt: Date.now(),
          });
          changed = true;
        }
        this.live.set(repo.id, mine);
      }
      if (changed) this.publish();
    } catch {
      if (!this.checked || Date.now() - this.checked > 2 * SNAPSHOT_EVERY) {
        this.onStatus({ state: 'waiting', checked: this.checked });
      }
    }
  }
}
