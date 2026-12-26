// The city plan: turns commit data into places, links, rivers and storeys.
// Plain numbers only, so it can be tested without a browser.

export const RECENT_DAYS = 30;
const DAY = 86400000;
const MAX_STOREYS = 44;

export const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Maps days to 0..1. Busy periods get more room than silent ones. */
export class Timeline {
  constructor(model, today) {
    this.first = Math.min(model.first, today - 1);
    this.today = Math.max(today, ...model.repos.map((r) => r.last));
    const n = this.today - this.first + 1;
    this.perDay = new Float64Array(n);
    for (const repo of model.repos) {
      for (const [day, count] of repo.days) this.perDay[day - this.first] += count;
    }
    let sum = 0;
    const cumulative = Array.from(this.perDay, (c) => (sum += Math.sqrt(c)));
    this.u = Float64Array.from(cumulative, (c, i) => 0.4 * (i / (n - 1)) + 0.6 * (c / sum));
    const base = this.u[0];
    this.u = this.u.map((u) => (u - base) / (1 - base));
  }

  at(day) {
    return this.u[clamp(day - this.first, 0, this.u.length - 1)];
  }

  dayAt(u) {
    let lo = 0;
    let hi = this.u.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.u[mid] <= u + 1e-6) lo = mid;
      else hi = mid - 1;
    }
    return this.first + lo;
  }
}

// -------------------------------------------------------------------- links

/** Days on which both repositories received commits. */
function shared(a, b) {
  const [small, large] = a.days.size < b.days.size ? [a, b] : [b, a];
  const days = [];
  for (const day of small.days.keys()) if (large.days.has(day)) days.push(day);
  return days.sort((x, y) => x - y);
}

/**
 * Links repositories that were worked on during the same days. The strongest
 * links form one tree that reaches every repository, so the whole city hangs
 * together. Repositories that share no day join their nearest in time.
 */
export function linkRepos(repos) {
  const pairs = [];
  for (let i = 0; i < repos.length; i++) {
    for (let j = i + 1; j < repos.length; j++) {
      const a = repos[i];
      const b = repos[j];
      const days = shared(a, b);
      const gap = Math.max(0, Math.max(a.first, b.first) - Math.min(a.last, b.last));
      pairs.push({ a: i, b: j, days, weight: days.length || 0.5 / (1 + gap) });
    }
  }
  pairs.sort((x, y) => y.weight - x.weight || x.a - y.a || x.b - y.b);

  const parent = repos.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const degree = repos.map(() => 0);
  const links = [];
  const rest = [];
  const add = (p) => {
    const { a, b, days, weight } = p;
    const born = days.length
      ? days[days.length >> 1]
      : Math.max(repos[a].first, repos[b].first);
    links.push({ a, b, days: days.length, weight, born });
    degree[a]++;
    degree[b]++;
  };
  for (const p of pairs) {
    if (root(p.a) !== root(p.b)) {
      parent[root(p.a)] = root(p.b);
      add(p);
    } else rest.push(p);
  }
  for (const p of rest) {
    if (links.length >= repos.length * 1.7) break;
    if (p.days.length >= 2 && degree[p.a] < 9 && degree[p.b] < 9) add(p);
  }
  return links;
}

// ------------------------------------------------------------------- rivers

const curve = (points, steps) => {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push([0, 1].map((d) => 0.5 * (2 * p[1][d] + (p[2][d] - p[0][d]) * t
        + (2 * p[0][d] - 5 * p[1][d] + 4 * p[2][d] - p[3][d]) * t * t
        + (3 * p[1][d] - p[0][d] - 3 * p[2][d] + p[3][d]) * t * t * t)));
    }
  }
  out.push(points.at(-1));
  return out;
};

const MAIN = curve([[-19, -5.5], [-13, -2.2], [-8, -4.4], [-3.4, -1], [1, 1.6], [5.6, 0.2], [9.6, 3.4], [14, 3], [21, 7]], 26);

/**
 * One river per year. Later years flow into the main stream, which leaves the
 * city as wide as everything that has flowed into it.
 */
export function planRivers(timeline) {
  const start = new Date(timeline.first * DAY).getUTCFullYear();
  const end = new Date(timeline.today * DAY).getUTCFullYear();
  const total = timeline.perDay.reduce((a, b) => a + b, 0);
  const years = [];
  for (let year = start; year <= end; year++) {
    const from = Math.max(timeline.first, Date.UTC(year, 0, 1) / DAY);
    const to = Math.min(timeline.today, Date.UTC(year + 1, 0, 1) / DAY - 1);
    let commits = 0;
    for (let d = from; d <= to; d++) commits += timeline.perDay[d - timeline.first];
    if (commits) years.push({ year, from, to, commits });
  }
  const half = (commits) => 0.09 + 0.78 * Math.sqrt(commits / total);
  let flowed = 0;
  const rivers = years.map((y, i) => {
    const u = timeline.at(y.from);
    const until = timeline.at(y.to);
    if (i === 0) return { ...y, u, until, join: 0, bed: [] };
    const join = Math.round(mix(0.2, 0.74, years.length > 2 ? (i - 1) / (years.length - 2) : 0.4) * (MAIN.length - 1));
    const [x, z] = MAIN[join];
    const side = i % 2 ? 1 : -1;
    const bed = curve([
      [x - 9 + 3 * hash(i), z + side * 15],
      [x - 5.4 + 2 * hash(i + 3), z + side * 10],
      [x - 4.6 - 1.6 * hash(i + 5), z + side * 5.6],
      [x - 1.9, z + side * 2.5],
      [x, z],
    ], 22);
    return { ...y, u, until, join, bed };
  });
  // Width of the main stream, growing at every confluence.
  const main = MAIN.map(([x, z], i) => {
    flowed = 0;
    let u = rivers[0].u;
    for (const r of rivers) {
      const inside = clamp((i - r.join) / 9 + 0.5, 0, 1);
      flowed += r.commits * (r.join ? inside : 1);
      if (r.join && i > r.join) u = r.u;
    }
    return { x, z, w: half(flowed) * (0.35 + 0.65 * clamp(i / 40, 0, 1)), u };
  });
  for (const r of rivers) {
    r.own = r.bed.map(([x, z], i) => {
      const s = i / (r.bed.length - 1);
      return { x, z, w: half(r.commits) * (0.3 + 0.7 * s), u: mix(r.u, mix(r.u, r.until, 0.3), s) };
    });
    r.path = [...r.own, ...main.slice(r.join)];
  }
  return { main, rivers };
}

// ------------------------------------------------------------------- places

const radiusOf = (repo, most) => 0.3 + 1.1 * (repo.total / most) ** 0.36;

/** Finds a place for every building: near its links, clear of water. */
export function placeBuildings(repos, links, water, fixed = new Map()) {
  const most = Math.max(...repos.map((r) => r.total));
  const places = repos.map((repo, i) => {
    const old = fixed.get(repo.id);
    const r = radiusOf(repo, most);
    if (old) return { x: old.x, z: old.z, r, held: true };
    const a = i * 2.39996 + 0.9;
    const d = 1.6 * Math.sqrt(i + 1.5);
    return { x: Math.cos(a) * d, z: Math.sin(a) * d * 0.8, r, held: false };
  });
  const banks = water.filter((_, i) => i % 3 === 0);
  for (let step = 0; step < 340; step++) {
    const heat = 1 - step / 340;
    const push = places.map(() => [0, 0]);
    for (const { a, b, weight } of links) {
      const p = places[a];
      const q = places[b];
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const d = Math.hypot(dx, dz) + 1e-6;
      const f = ((d - p.r - q.r - 1.5) / d) * 0.035 * Math.min(1.6, 0.5 + weight * 0.08) * heat;
      push[a][0] += dx * f; push[a][1] += dz * f;
      push[b][0] -= dx * f; push[b][1] -= dz * f;
    }
    for (let i = 0; i < places.length; i++) {
      const p = places[i];
      for (let j = i + 1; j < places.length; j++) {
        const q = places[j];
        const dx = q.x - p.x || 1e-3;
        const dz = q.z - p.z;
        const d = Math.hypot(dx, dz);
        const room = (p.r + q.r) * 1.2 + 0.78;
        if (d >= room) continue;
        const f = ((room - d) / d) * 0.5;
        push[i][0] -= dx * f; push[i][1] -= dz * f;
        push[j][0] += dx * f; push[j][1] += dz * f;
      }
      for (const b of banks) {
        const dx = p.x - b.x || 1e-3;
        const dz = p.z - b.z;
        const d = Math.hypot(dx, dz);
        const room = p.r * 1.1 + b.w + 0.2;
        if (d < room) {
          push[i][0] += (dx / d) * (room - d) * 0.7;
          push[i][1] += (dz / d) * (room - d) * 0.7;
        }
      }
      push[i][0] -= p.x * 0.006 * heat;
      push[i][1] -= p.z * 0.013 * heat;
    }
    places.forEach((p, i) => {
      if (p.held) return;
      const [dx, dz] = push[i];
      const d = Math.hypot(dx, dz);
      const limit = d > 0.7 ? 0.7 / d : 1;
      p.x += dx * limit;
      p.z += dz * limit;
    });
  }
  return places;
}

// ---------------------------------------------------------------- buildings

/** One storey per week with commits. More commits make it taller. */
export function storeysOf(repo, timeline, busiest) {
  const weeks = new Map();
  for (const [day, n] of repo.days) {
    const week = Math.floor((day + 3) / 7);
    const w = weeks.get(week) ?? { day, n: 0, days: 0 };
    w.day = Math.min(w.day, day);
    w.n += n;
    w.days++;
    weeks.set(week, w);
  }
  let list = [...weeks.values()].sort((a, b) => a.day - b.day);
  while (list.length > MAX_STOREYS) {
    list = list.reduce((out, w, i) => {
      if (i % 2) {
        out.at(-1).n += w.n;
        out.at(-1).days += w.days;
      } else out.push({ ...w });
      return out;
    }, []);
  }
  const tall = list.map((w) => 0.32 + 0.3 * Math.sqrt(w.n / busiest));
  const sum = tall.reduce((a, b) => a + b, 0);
  // Beyond a certain height, storeys get lower instead of the tower higher.
  const press = sum > 3 ? (3 + (sum - 3) * 0.55) / sum : 1;
  let y = 0;
  return list.map((w, i) => {
    const h = tall[i] * press;
    const storey = { y, h, u: timeline.at(w.day), recent: w.day >= timeline.today - RECENT_DAYS, days: w.days };
    y += h;
    return storey;
  });
}

/**
 * For every day with commits, the storey that was the latest at that moment:
 * the one of the busiest building of the day. `latest` names the building
 * that holds the newest commit of all.
 */
export function latestStoreys(buildings, timeline, latest) {
  const days = new Map();
  for (const b of buildings) {
    for (const [day, n] of b.repo.days) {
      const best = days.get(day);
      if (!best || n > best.n) days.set(day, { n, building: b });
    }
  }
  const newest = buildings.find((b) => b.id === latest);
  if (newest) {
    const last = newest.repo.last;
    for (const day of days.keys()) if (day > last) days.delete(day);
    days.set(last, { n: 0, building: newest });
  }
  return [...days].sort((a, b) => a[0] - b[0]).map(([day, { building }]) => {
    const u = timeline.at(day);
    return { day, u, building, storey: building.storeys.findLast((s) => s.u <= u + 1e-9) ?? building.storeys[0] };
  });
}

// Eleven families of construction. Together with sides, twist and lean drawn
// from the building's own number, no two come out alike.
//   size   half-width at relative height t
//   bays   arches per side
const FAMILIES = [
  { sides: [16, 18, 20], size: (t) => 1 - 0.08 * t, bays: 1 }, // arena
  { sides: [3], size: (t) => 1.05 - 0.72 * t, bays: 2, spiral: 1, lean: 0.12 }, // spiral monument
  { sides: [9, 10], size: (t) => 0.5 + 1.5 * (t - 0.62) ** 2, bays: 0, lattice: 1 }, // lattice tower
  { sides: [4], size: (t) => 1 - 0.66 * Math.floor(t * 4) / 4, bays: 3 }, // stepped terraces
  { sides: [5], size: (t) => 0.9 - 0.25 * t, bays: 1, twist: 0.3 }, // twisted tower
  { sides: [4], size: (t) => (t > 0.6 ? 1.3 : 0.42), bays: 2, cantilever: 0.55 }, // horizontal skyscraper
  { sides: [8, 9], size: (t) => 0.42 + 0.72 * t, bays: 1 }, // opening calyx
  { sides: [3, 4, 5], size: (t) => 0.95 - 0.2 * t, bays: 1, shuffle: 1 }, // stacked fragments
  { sides: [10, 12], size: (t) => Math.sqrt(Math.max(0.02, 1 - (t * 0.97) ** 2)), bays: 1 }, // dome
  { sides: [4], size: () => 0.4, bays: 1, gate: 0.72 }, // gate
  { sides: [6], size: (t) => 0.72 + 0.3 * Math.cos(t * 9), bays: 1, twist: -0.12 }, // waisted hexagon
];

export const sidesOf = (number) => {
  const { sides } = FAMILIES[number % FAMILIES.length];
  return sides[Math.floor(hash(number * 3.3) * sides.length)];
};

/**
 * Emits a building as straight members and thin panels, in local coordinates.
 *   member(a, b, storey, width, tone)
 *   panel([a, b, c, d], storey, tone, alpha)
 */
export function build(number, radius, storeys, { member: draw, panel }) {
  // Small buildings are built from finer members.
  const gauge = Math.min(1, 0.5 + radius * 0.5);
  const member = (a, b, storey, width, tone) => draw(a, b, storey, width * gauge, tone);
  const family = FAMILIES[number % FAMILIES.length];
  const n = sidesOf(number);
  const turn = hash(number * 7.7) * Math.PI * 2;
  const leanTo = hash(number * 5.1) * Math.PI * 2;
  const height = storeys.at(-1).y + storeys.at(-1).h;
  const blocks = family.gate ? [-family.gate, family.gate] : [0];

  const corners = (y, k, block) => {
    const t = y / height;
    let size = family.size(t) * radius;
    let rot = turn + (family.twist ?? 0) * (y / 0.5);
    let ox = Math.cos(leanTo) * (family.lean ?? 0) * y + Math.cos(turn) * block * radius;
    let oz = Math.sin(leanTo) * (family.lean ?? 0) * y + Math.sin(turn) * block * radius;
    if (family.shuffle) {
      rot += (hash(number + k * 1.7) - 0.5) * 1.5;
      ox += (hash(number + k * 2.9) - 0.5) * 0.6 * radius;
      oz += (hash(number + k * 4.3) - 0.5) * 0.6 * radius;
      size *= 0.65 + 0.45 * hash(number + k * 6.1);
    }
    if (family.cantilever && t > 0.6) {
      ox += Math.cos(turn) * family.cantilever * radius;
      oz += Math.sin(turn) * family.cantilever * radius;
    }
    const at = family.gate ? turn + Math.PI / 4 : rot;
    return Array.from({ length: n }, (_, i) => {
      const a = at + (i / n) * Math.PI * 2;
      return [ox + Math.cos(a) * size, y, oz + Math.sin(a) * size];
    });
  };
  const between = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

  const arch = (a, b, c, d, storey, width, tone) => {
    // a, b at the foot and c, d above them
    const steps = 8;
    const spring = 0.42;
    let last = null;
    for (let i = 0; i <= steps; i++) {
      const phi = (i / steps) * Math.PI;
      const along = (1 - Math.cos(phi)) / 2;
      const up = spring + (0.97 - spring) * Math.sin(phi);
      const p = between(between(a, b, along), between(c, d, along), up);
      if (last) member(last, p, storey, width, tone);
      last = p;
    }
  };

  storeys.forEach((storey, k) => {
    const tone = storey.recent ? 1 : 0;
    // Each storey keeps its own footprint in the families that jump.
    const inset = 1e-4;
    for (const block of blocks) {
      const low = corners(storey.y + inset, k, block);
      const high = family.shuffle || family.cantilever
        ? corners(storey.y + inset, k, block).map(([x, , z]) => [x, storey.y + storey.h, z])
        : corners(storey.y + storey.h, k, block);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [a, b, c, d] = [low[i], low[j], high[i], high[j]];
        member(a, c, storey, 2.1, tone);
        member(c, d, storey, 1.5, tone);
        if (k === 0 || family.shuffle || family.cantilever) member(a, b, storey, 1, tone);
        if (family.lattice) {
          const e = high[(i + 2) % n];
          const f = low[(i + 2) % n];
          member(a, e, storey, 1, tone);
          member(f, c, storey, 1, tone);
        }
        for (let m = 0; m < family.bays; m++) {
          const s = m / family.bays;
          const e = (m + 1) / family.bays;
          const [p, q, r, w] = [between(a, b, s), between(a, b, e), between(c, d, s), between(c, d, e)];
          arch(p, q, r, w, storey, 1, tone);
          if (m) member(p, r, storey, 1.2, tone);
        }
        const chance = hash(number * 11 + k * 5.3 + i * 1.9);
        if (chance < 0.2) panel([a, b, d, c], storey, 1, 0.3);
        else if (chance < 0.28) panel([a, b, d, c], storey, 0, 0.5);
        else panel([a, b, d, c], storey, tone, 0.045);
      }
      const centre = high.reduce((s, p) => [s[0] + p[0] / n, p[1], s[2] + p[2] / n], [0, 0, 0]);
      for (let i = 0; i < n; i++) panel([centre, high[i], high[(i + 1) % n], centre], storey, tone, 0.07);
    }
    if (family.gate) {
      const [l, r] = blocks.map((b) => [Math.cos(turn) * b * radius, storey.y, Math.sin(turn) * b * radius]);
      const up = (p) => [p[0], storey.y + storey.h, p[2]];
      arch(l, r, up(l), up(r), storey, 1.8, tone);
      member(up(l), up(r), storey, 1.3, tone);
    }
  });

  if (family.spiral) {
    const rounds = 1.4 + height * 0.55;
    const steps = Math.ceil(rounds * 26);
    for (const shift of [0, Math.PI]) {
      let last = null;
      for (let i = 0; i <= steps; i++) {
        const y = (i / steps) * height;
        const a = turn + shift + (i / steps) * rounds * Math.PI * 2;
        const r = family.size(y / height) * radius * 0.98;
        const p = [Math.cos(leanTo) * family.lean * y + Math.cos(a) * r, y, Math.sin(leanTo) * family.lean * y + Math.sin(a) * r];
        if (last) {
          const storey = storeys.findLast((s) => s.y <= last[1] + 1e-6);
          member(last, p, storey, 1.9, storey.recent ? 1 : 0);
        }
        last = p;
      }
    }
  }
  return height;
}
