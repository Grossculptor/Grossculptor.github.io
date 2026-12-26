// Draws the city plan as a transparent construction.
//
//   building   one repository, with a form of its own
//   storey     one week with commits, light blue when recent
//   bridge     two repositories worked on during the same days
//   river      one year, with one dot per commit
//   orange     always the latest commit, also while the past is replayed
//
// Every member is a flat strip that faces the viewer, so lines keep their
// weight on any screen. All motion runs on the GPU.

import * as T from '../vendor/three-sculpture.min.js';
import {
  Timeline, build, hash, latestStoreys, linkRepos, placeBuildings, planRivers, sidesOf, storeysOf,
} from './plan.js';

const MAX_BUILDINGS = 256;
const PATH = 256;
const MAX_DOTS = 14000;
const DROPS = 12;
const TRAIL = 22;
const FALL = 1.5;

const COMMON = /* glsl */ `
  uniform highp sampler2D uSites; // x, z, stretch, heat | dim, -, -, -
  uniform float uTime, uReveal;
  uniform vec3 uInk, uBlue, uGround, uOrange;
  uniform vec3 uLatest; // building, moment of its storey, moment of the day

  vec4 site(float i) { return texelFetch(uSites, ivec2(int(i + .5), 0), 0); }
  float dimmed(float i) { return texelFetch(uSites, ivec2(int(i + .5), 1), 0).r; }

  // Towers turn very slightly around their mast, more towards the top.
  vec3 stand(vec3 p, float i, vec4 s) {
    float a = .05 * sin(uTime * .4 + i * 1.7 + p.y * .55) * min(p.y, 3.);
    float c = cos(a), k = sin(a);
    return vec3(s.x + p.x * c - p.z * k, p.y * s.z, s.y + p.x * k + p.z * c);
  }
  float latest(float building, float moment) {
    return step(abs(building - uLatest.x), .5) * step(abs(moment - uLatest.y), 1e-6);
  }
  float haze(float depth) { return 1. - .78 * smoothstep(uFar.x, uFar.y, depth); }
`;
const HEAD = `uniform vec2 uFar;\n${COMMON}`;

export class City {
  constructor() {
    this.group = new T.Group();
    this.time = 0;
    this.buildings = [];
    this.links = [];
    this.moments = [];
    this.latest = null;
    this.drops = [];
    this.sites = new Float32Array(MAX_BUILDINGS * 2 * 4);
    this.siteTexture = new T.DataTexture(this.sites, MAX_BUILDINGS, 2, T.RGBAFormat, T.FloatType);
    this.uniforms = {
      uSites: { value: this.siteTexture },
      uTime: { value: 0 },
      uReveal: { value: 1.1 },
      uInk: { value: new T.Color() },
      uBlue: { value: new T.Color() },
      uGround: { value: new T.Color() },
      uOrange: { value: new T.Color() },
      uLatest: { value: new T.Vector3(-9, -9, -9) },
      uScreen: { value: new T.Vector2(1, 1) },
      uFar: { value: new T.Vector2(1, 2) },
      uDpr: { value: 1 },
      uPaths: { value: null },
      uFocusing: { value: 0 },
    };
    this.focused = null;
    this.makeRivers();
    this.makePanels();
    this.makeMembers();
    this.makeDots();
    this.makeDrops();
  }

  setColors({ ink, blue, ground, latest }) {
    // The page works in screen colours, without a lighting step in between.
    for (const [name, value] of [['uInk', ink], ['uBlue', blue], ['uGround', ground], ['uOrange', latest]]) {
      this.uniforms[name].value.setStyle(value).convertLinearToSRGB();
    }
  }

  // ---- materials

  material(vertexShader, fragmentShader) {
    return new T.ShaderMaterial({
      uniforms: this.uniforms, vertexShader, fragmentShader,
      transparent: true, depthWrite: false, depthTest: false, side: T.DoubleSide,
    });
  }

  makeMembers() {
    const g = new T.InstancedBufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.instanceCount = 0;
    const shader = (top) => [`
      ${top ? '#define LATEST' : ''}
      ${HEAD}
      uniform vec2 uScreen;
      uniform float uDpr;
      attribute vec3 aFrom, aTo;
      attribute vec4 aGrow;  // base height, moment, width, tone
      attribute vec2 aOwner; // building, second building for bridges or -1
      varying vec3 vColor;
      varying float vAlpha, vAcross, vWidth;
      void main() {
        float g = smoothstep(aGrow.y, aGrow.y + .025, uReveal);
        vec3 a = aFrom, b = aTo;
        float heat, dim;
        if (aOwner.y < -.5) {
          vec4 s = site(aOwner.x);
          a.y = mix(aGrow.x, a.y, g);
          b.y = mix(aGrow.x, b.y, g);
          a = stand(a, aOwner.x, s);
          b = stand(b, aOwner.x, s);
          heat = s.w;
          dim = dimmed(aOwner.x);
        } else {
          heat = max(site(aOwner.x).w, site(aOwner.y).w) * .6;
          dim = max(dimmed(aOwner.x), dimmed(aOwner.y));
        }
        vec4 pa = projectionMatrix * viewMatrix * vec4(a, 1.);
        vec4 pb = projectionMatrix * viewMatrix * vec4(b, 1.);
        vec2 dir = (pb.xy / pb.w - pa.xy / pa.w) * uScreen;
        dir = length(dir) > 1e-4 ? normalize(dir) : vec2(1., 0.);
        vec4 p = mix(pa, pb, position.x);
        float near = clamp(uFar.x / p.w * 1.15, .55, 2.6);
        vWidth = max(.7 * uDpr, aGrow.z * near * uDpr * (1. + heat * .8));
        vec2 off = vec2(-dir.y, dir.x) * position.y * (vWidth * .5 + 1.) + dir * (position.x * 2. - 1.) * vWidth * .4;
        p.xy += off / uScreen * 2. * p.w;
        gl_Position = p;
        #ifdef LATEST
          if (aOwner.y > -.5 || latest(aOwner.x, aGrow.y) < .5) gl_Position = vec4(2., 2., 2., 1.);
        #endif
        vAcross = position.y * (vWidth * .5 + 1.);
        vColor = mix(uInk, uBlue, clamp(aGrow.w + heat, 0., 1.));
        vAlpha = step(.001, g) * haze(p.w) * mix(.5, .95, clamp(aGrow.z - .7, 0., 1.)) * (1. - dim * .9);
        #ifdef LATEST
          vColor = uOrange;
          vAlpha = step(.001, g);
        #endif
      }`, `
      varying vec3 vColor;
      varying float vAlpha, vAcross, vWidth;
      void main() {
        float edge = clamp(vWidth * .5 + .5 - abs(vAcross), 0., 1.);
        gl_FragColor = vec4(vColor, vAlpha * edge);
        if (gl_FragColor.a < .004) discard;
      }`];
    this.members = new T.Mesh(g, this.material(...shader(false)));
    this.members.frustumCulled = false;
    this.members.renderOrder = 4;
    // The latest storey once more, on top of everything in front of it.
    const top = new T.Mesh(g, this.material(...shader(true)));
    top.frustumCulled = false;
    top.renderOrder = 7;
    this.group.add(this.members, top);
  }

  makePanels() {
    this.panels = new T.Mesh(new T.BufferGeometry(), this.material(`
      ${HEAD}
      attribute vec4 aGrow; // base height, moment, building, tone
      attribute float aAlpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float g = smoothstep(aGrow.y, aGrow.y + .025, uReveal);
        vec4 s = site(aGrow.z);
        vec3 p = position;
        p.y = mix(aGrow.x, p.y, g);
        vec4 q = projectionMatrix * viewMatrix * vec4(stand(p, aGrow.z, s), 1.);
        gl_Position = q;
        vColor = mix(uInk, uBlue, clamp(aGrow.w + s.w, 0., 1.));
        vAlpha = g * aAlpha * haze(q.w) * (1. - dimmed(aGrow.z) * .92) * (1. + s.w);
        float isLatest = latest(aGrow.z, aGrow.y);
        vColor = mix(vColor, uOrange, isLatest);
        vAlpha = mix(vAlpha, g * max(aAlpha, .22), isLatest);
      }`, `
      varying vec3 vColor;
      varying float vAlpha;
      void main() { gl_FragColor = vec4(vColor, vAlpha); }`));
    this.panels.frustumCulled = false;
    this.panels.renderOrder = 3;
    this.group.add(this.panels);
  }

  makeRivers() {
    this.water = new T.Mesh(new T.BufferGeometry(), this.material(`
      ${HEAD}
      attribute vec4 aFlow; // distance, across -1..1, moment, half-width
      varying vec4 vFlow;
      varying float vHaze;
      void main() {
        vFlow = aFlow;
        vec4 p = projectionMatrix * viewMatrix * vec4(position, 1.);
        vHaze = haze(p.w);
        gl_Position = p;
      }`, `
      uniform vec3 uInk, uBlue;
      uniform float uTime, uReveal, uFocusing;
      varying vec4 vFlow;
      varying float vHaze;
      void main() {
        if (vFlow.z > uReveal) discard;
        float s = vFlow.x, a = vFlow.y;
        float bend = .22 * sin(s * 1.1 - uTime * .7 + a * 2.) + .12 * sin(s * 2.7 - uTime * 1.2);
        float lanes = (a + bend * (1. - a * a)) * (2. + vFlow.w * 7.);
        float w = fwidth(lanes);
        float line = 1. - smoothstep(w * .5, w * 1.5, abs(fract(lanes) - .5));
        line *= .45 + .55 * smoothstep(.2, .7, sin(s * 1.6 - uTime * 1.5 + floor(lanes) * 2.1));
        float bank = smoothstep(1. - fwidth(a) * 2., 1. - fwidth(a) * .5, abs(a));
        float alpha = .17 + .5 * line + .55 * bank;
        gl_FragColor = vec4(uBlue, clamp(alpha, 0., 1.) * vHaze * (1. - .6 * uFocusing));
      }`));
    this.water.frustumCulled = false;
    this.water.renderOrder = 1;
    this.group.add(this.water);
  }

  makeDots() {
    // Commits drifting down the rivers, and signals crossing the bridges.
    this.dots = new T.Points(new T.BufferGeometry(), this.material(`
      ${HEAD}
      uniform highp sampler2D uPaths;
      uniform float uDpr;
      attribute vec4 aRide; // path, start, lane, speed
      attribute vec2 aBorn; // moment, first commit of its day
      varying float vAlpha, vLatest;
      void main() {
        float s = fract(aRide.y + uTime * aRide.w) * ${(PATH - 1).toFixed(1)};
        int i = int(floor(s)), r = int(aRide.x + .5);
        vec4 a = texelFetch(uPaths, ivec2(i, r), 0);
        vec4 b = texelFetch(uPaths, ivec2(min(i + 1, ${PATH - 1}), r), 0);
        vec4 p = mix(a, b, s - float(i));
        vec2 dir = normalize(b.xy - a.xy + vec2(1e-5));
        float lane = aRide.z + .16 * sin(s * .13 + uTime * .5 + aRide.y * 40.);
        vec2 at = p.xy + vec2(-dir.y, dir.x) * lane * p.z * .88;
        vec4 q = projectionMatrix * viewMatrix * vec4(at.x, .015, at.y, 1.);
        gl_Position = q;
        float ends = smoothstep(0., 9., s) * (1. - smoothstep(${PATH - 12}., ${PATH - 1}., s));
        vAlpha = ends * step(aBorn.x, uReveal) * haze(q.w) * .85;
        vLatest = aBorn.y * step(abs(aBorn.x - uLatest.z), 1e-6);
        vAlpha = mix(vAlpha, ends, vLatest);
        gl_PointSize = uDpr * clamp(uFar.x / q.w, .6, 2.6) * mix(1.7, 7., vLatest);
      }`, `
      uniform vec3 uInk, uOrange;
      uniform float uFocusing;
      varying float vAlpha, vLatest;
      void main() {
        gl_FragColor = vec4(mix(uInk, uOrange, vLatest), vAlpha * (1. - .7 * uFocusing * (1. - vLatest)));
      }`));
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 2;
    this.group.add(this.dots);

    this.signals = new T.Points(new T.BufferGeometry(), this.material(`
      ${HEAD}
      uniform float uDpr;
      attribute vec3 aTo;
      attribute vec4 aRide; // lift, start, speed, moment
      attribute vec2 aOwner;
      varying float vAlpha;
      void main() {
        float s = fract(aRide.y + uTime * aRide.z);
        if (aRide.z < 0.) s = 1. - fract(aRide.y - uTime * aRide.z);
        vec3 p = mix(position, aTo, s);
        p.y += aRide.x * 4. * s * (1. - s);
        vec4 q = projectionMatrix * viewMatrix * vec4(p, 1.);
        gl_Position = q;
        float heat = max(site(aOwner.x).w, site(aOwner.y).w);
        vAlpha = step(aRide.w + .03, uReveal) * haze(q.w) * (1. - max(dimmed(aOwner.x), dimmed(aOwner.y)));
        gl_PointSize = uDpr * clamp(uFar.x / q.w, .6, 2.6) * (4.2 + 3. * heat);
      }`, `
      uniform vec3 uBlue;
      varying float vAlpha;
      void main() { gl_FragColor = vec4(uBlue, vAlpha); }`));
    this.signals.frustumCulled = false;
    this.signals.renderOrder = 5;
    this.group.add(this.signals);
  }

  makeDrops() {
    const g = new T.BufferGeometry();
    for (const [name, size] of [['position', 3], ['aSize', 1]]) {
      const attribute = new T.BufferAttribute(new Float32Array(DROPS * TRAIL * size), size);
      attribute.setUsage(T.DynamicDrawUsage);
      g.setAttribute(name, attribute);
    }
    this.dropPoints = new T.Points(g, this.material(`
      ${HEAD}
      uniform float uDpr;
      attribute float aSize;
      varying float vSize;
      void main() {
        vec4 q = projectionMatrix * viewMatrix * vec4(position, 1.);
        gl_Position = q;
        vSize = aSize;
        gl_PointSize = uDpr * clamp(uFar.x / q.w, .6, 2.6) * aSize * 11.;
      }`, `
      uniform vec3 uOrange;
      varying float vSize;
      void main() {
        if (vSize < .001) discard;
        gl_FragColor = vec4(uOrange, vSize);
      }`));
    this.dropPoints.frustumCulled = false;
    this.dropPoints.renderOrder = 6;
    this.group.add(this.dropPoints);
  }

  // ---- building the plan

  setModel(model, today, latest) {
    const timeline = new Timeline(model, today);
    this.timeline = timeline;
    const repos = [...model.repos]
      .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1)).slice(0, MAX_BUILDINGS);

    // A building keeps its number, and with it its shape, for as long as the
    // page is open.
    const before = new Map(this.buildings.map((b) => [b.id, b]));
    const taken = new Set(repos.map((r) => before.get(r.id)?.number).filter((n) => n !== undefined));
    let next = 0;
    const number = (repo) => {
      const old = before.get(repo.id);
      if (old) return old.number;
      while (taken.has(next)) next++;
      return next++;
    };

    this.rivers = planRivers(timeline);
    const links = linkRepos(repos);
    const bed = [...this.rivers.main, ...this.rivers.rivers.flatMap((r) => r.own)];
    const places = placeBuildings(repos, links, bed, before);

    let busiest = 1;
    for (const repo of repos) {
      const weeks = new Map();
      for (const [day, n] of repo.days) {
        const week = Math.floor((day + 3) / 7);
        weeks.set(week, (weeks.get(week) ?? 0) + n);
      }
      busiest = Math.max(busiest, ...weeks.values());
    }

    const m = { from: [], to: [], grow: [], owner: [] };
    const p = { position: [], grow: [], alpha: [] };
    const line = (a, b, base, moment, width, tone, one, two = -1) => {
      m.from.push(...a); m.to.push(...b);
      m.grow.push(base, moment, width, tone);
      m.owner.push(one, two);
    };

    this.buildings = repos.map((repo, i) => {
      const n = number(repo);
      const place = places[i];
      const storeys = storeysOf(repo, timeline, busiest);
      const height = build(n, place.r, storeys, {
        member: (a, b, s, width, tone) => line(a, b, s.y, s.u, width, tone, n),
        panel: ([a, b, c, d], s, tone, alpha) => {
          for (const v of [a, b, c, a, c, d]) {
            p.position.push(...v);
            p.grow.push(s.y, s.u, n, tone);
            p.alpha.push(alpha);
          }
        },
      });
      // Mast, and the outline of the plot.
      const born = storeys[0].u;
      const tip = height + 0.25 + place.r * 0.4;
      for (const s of storeys) line([0, s.y, 0], [0, s.y + s.h, 0], s.y, s.u, 1, 0, n);
      const top = storeys.at(-1);
      line([0, height, 0], [0, tip, 0], height, top.u, 1.6, top.recent ? 1 : 0, n);
      const sides = 28;
      const plot = place.r * 1.16 + 0.12;
      for (let k = 0; k < sides; k += place.r > 0.7 ? 1 : 2) {
        const [a, b] = [k, k + 1].map((q) => [Math.cos((q / sides) * 6.28319) * plot, 0, Math.sin((q / sides) * 6.28319) * plot]);
        line(a, b, 0, born, 0.8, 0, n);
      }
      const old = before.get(repo.id);
      const stretch = old ? clampStretch((old.height * old.stretch) / height) : 1;
      return {
        id: repo.id, repo, number: n, sides: sidesOf(n), x: place.x, z: place.z, r: place.r,
        storeys, height, stretch, heat: old?.heat ?? 0, dim: old?.dim ?? 0, links: [],
      };
    });

    const s = { from: [], to: [], ride: [], owner: [] };
    this.links = links.map((link, k) => {
      const [a, b] = [this.buildings[link.a], this.buildings[link.b]];
      const moment = Math.min(0.97, timeline.at(link.born) + 0.012);
      const seat = (o) => {
        const done = o.storeys.filter((q) => q.u <= moment);
        const last = done.at(-1) ?? o.storeys[0];
        return [o.x, last.y + last.h, o.z];
      };
      const [from, to] = [seat(a), seat(b)];
      const span = Math.hypot(from[0] - to[0], from[2] - to[2]);
      const lift = 0.25 + span * 0.24;
      const width = 1.1 + Math.min(1.9, link.days * 0.09);
      const point = (t, up) => [0, 1, 2].map((d) => from[d] + (to[d] - from[d]) * t + (d === 1 ? up * 4 * t * (1 - t) : 0));
      const steps = Math.max(12, Math.min(40, Math.round(span * 5)));
      for (let i = 0; i < steps; i++) {
        const [t, e] = [i / steps, (i + 1) / steps];
        const when = moment + t * 0.02;
        line(point(t, lift), point(e, lift), 0, when, width, 0, a.number, b.number);
        line(point(t, 0), point(e, 0), 0, when, 0.9, 0, a.number, b.number);
        if (i && (steps < 20 || i % 2 === 0)) line(point(t, 0), point(t, lift), 0, when, 0.75, 0, a.number, b.number);
      }
      const riders = 1 + Math.min(4, Math.floor(link.days / 4));
      for (let i = 0; i < riders; i++) {
        s.from.push(...from); s.to.push(...to);
        s.ride.push(lift, hash(k * 3.1 + i), (0.04 + 0.05 * hash(k + i * 7)) * (i % 2 ? -1 : 1), moment);
        s.owner.push(a.number, b.number);
      }
      a.links.push(b);
      b.links.push(a);
      return { a, b };
    });

    this.fill(this.members, { aFrom: [m.from, 3], aTo: [m.to, 3], aGrow: [m.grow, 4], aOwner: [m.owner, 2] }, true);
    this.members.geometry.instanceCount = m.from.length / 3;
    this.fill(this.panels, { position: [p.position, 3], aGrow: [p.grow, 4], aAlpha: [p.alpha, 1] });
    this.fill(this.signals, { position: [s.from, 3], aTo: [s.to, 3], aRide: [s.ride, 4], aOwner: [s.owner, 2] });
    this.fillRivers();
    this.moments = latestStoreys(this.buildings, timeline, latest);
    this.focus(this.focused);
    this.writeSites();
  }

  fill(object, attributes, instanced = false) {
    const g = object.geometry;
    g.dispose(); // sizes change, so the old buffers cannot be reused
    const Kind = instanced ? T.InstancedBufferAttribute : T.BufferAttribute;
    for (const [name, [list, size]] of Object.entries(attributes)) {
      g.setAttribute(name, new Kind(Float32Array.from(list), size));
    }
  }

  fillRivers() {
    const { main, rivers } = this.rivers;
    const position = [];
    const flow = [];
    const ribbon = (points) => {
      let s = 0;
      let last = null;
      points.forEach((q, i) => {
        const a = points[Math.max(0, i - 1)];
        const b = points[Math.min(points.length - 1, i + 1)];
        const d = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const [nx, nz] = [-(b.z - a.z) / d, (b.x - a.x) / d];
        if (i) s += Math.hypot(q.x - points[i - 1].x, q.z - points[i - 1].z);
        const edge = [-1, 1].map((k) => ({
          p: [q.x + nx * q.w * k, 0, q.z + nz * q.w * k], f: [s, k, q.u, q.w],
        }));
        if (last) {
          for (const v of [last[0], last[1], edge[0], edge[0], last[1], edge[1]]) {
            position.push(...v.p);
            flow.push(...v.f);
          }
        }
        last = edge;
      });
    };
    ribbon(main);
    rivers.forEach((r) => r.own.length && ribbon(r.own));
    this.fill(this.water, { position: [position, 3], aFlow: [flow, 4] });

    const paths = new Float32Array(rivers.length * PATH * 4);
    const ride = [];
    const born = [];
    const total = rivers.reduce((n, r) => n + r.commits, 0);
    const keep = Math.min(1, MAX_DOTS / total);
    rivers.forEach((r, row) => {
      const lengths = [0];
      for (let i = 1; i < r.path.length; i++) {
        lengths.push(lengths[i - 1] + Math.hypot(r.path[i].x - r.path[i - 1].x, r.path[i].z - r.path[i - 1].z));
      }
      const all = lengths.at(-1);
      let k = 0;
      for (let i = 0; i < PATH; i++) {
        const at = (i / (PATH - 1)) * all;
        while (k < lengths.length - 2 && lengths[k + 1] < at) k++;
        const t = (at - lengths[k]) / (lengths[k + 1] - lengths[k]);
        const [a, b] = [r.path[k], r.path[k + 1]];
        paths.set([a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, a.w + (b.w - a.w) * t, 0], (row * PATH + i) * 4);
      }
      for (let day = r.from; day <= r.to; day++) {
        const count = this.timeline.perDay[day - this.timeline.first];
        for (let c = 0; c < count; c++) {
          const seed = day * 0.37 + c * 1.93;
          if (c && keep < 1 && hash(seed + 0.7) > keep) continue;
          ride.push(row, hash(seed), hash(seed + 0.31) * 2 - 1, (0.42 + 0.3 * hash(seed + 0.53)) / all);
          born.push(this.timeline.at(day), c ? 0 : 1);
        }
      }
    });
    this.uniforms.uPaths.value?.dispose();
    const texture = new T.DataTexture(paths, PATH, rivers.length, T.RGBAFormat, T.FloatType);
    texture.needsUpdate = true;
    this.uniforms.uPaths.value = texture;
    // Points need a position to be counted, even though the path sets it.
    this.fill(this.dots, { position: [new Float32Array((born.length / 2) * 3), 3], aRide: [ride, 4], aBorn: [born, 2] });
  }

  // ---- life

  building(id) {
    return this.buildings.find((b) => b.id === id);
  }

  heat(building, amount) {
    building.heat = Math.max(building.heat, amount);
  }

  /** Marks the latest commit as of a moment in time. */
  markLatest(reveal) {
    this.latest = this.moments.findLast((m) => m.u <= reveal) ?? null;
    if (this.latest) {
      const { building, storey, u } = this.latest;
      this.uniforms.uLatest.value.set(building.number, storey.u, u);
    } else this.uniforms.uLatest.value.setScalar(-9);
  }

  /** Where the label of the latest commit belongs on screen. */
  latestPoint(camera, width, height) {
    if (!this.latest) return null;
    const { building: b, storey } = this.latest;
    const v = new T.Vector3(b.x, (storey.y + storey.h) * b.stretch, b.z).project(camera);
    return [(v.x * 0.5 + 0.5) * width, (0.5 - v.y * 0.5) * height];
  }

  /** A commit drops out of the sky onto its building. */
  launch(id, delay, onLand) {
    const building = this.building(id);
    if (!building || this.drops.length >= DROPS) {
      onLand?.();
      return;
    }
    const a = Math.random() * Math.PI * 2;
    this.drops.push({
      id, age: -delay, onLand,
      dx: Math.cos(a) * building.r * 0.5 * Math.random(), dz: Math.sin(a) * building.r * 0.5 * Math.random(),
    });
  }

  focus(id) {
    const target = id == null ? null : this.building(id);
    this.focused = target ? id : null;
    const lit = target && new Set([target, ...target.links]);
    for (const b of this.buildings) b.dimTarget = lit && !lit.has(b) ? 1 : 0;
  }

  update(dt) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    const quick = 1 - Math.exp(-dt * 8);
    const slow = 1 - Math.exp(-dt * 2.2);
    for (const b of this.buildings) {
      b.dim += ((b.dimTarget ?? 0) - b.dim) * quick;
      b.stretch += (1 - b.stretch) * slow;
      b.heat *= Math.exp(-dt * 0.9);
    }
    const f = this.uniforms.uFocusing;
    f.value += ((this.focused == null ? 0 : 1) - f.value) * quick;
    this.writeSites();
    this.updateDrops(dt);
  }

  writeSites() {
    for (const b of this.buildings) {
      this.sites.set([b.x, b.z, b.stretch, b.heat], b.number * 4);
      this.sites[(MAX_BUILDINGS + b.number) * 4] = b.dim;
    }
    this.siteTexture.needsUpdate = true;
  }

  updateDrops(dt) {
    const { position, aSize } = this.dropPoints.geometry.attributes;
    aSize.array.fill(0);
    this.drops = this.drops.filter((d) => {
      d.age += dt;
      if (d.age < FALL) return true;
      const b = this.building(d.id);
      if (b) {
        this.heat(b, 1);
        for (const other of b.links) this.heat(other, 0.35);
      }
      d.onLand?.();
      return false;
    });
    this.drops.forEach((d, n) => {
      const b = this.building(d.id);
      if (!b) return;
      for (let i = 0; i < TRAIL; i++) {
        const t = d.age / FALL - i * 0.018;
        if (t <= 0) continue;
        const at = n * TRAIL + i;
        position.setXYZ(at, b.x + d.dx, b.height + 13 * (1 - t * t), b.z + d.dz);
        aSize.setX(at, i === 0 ? 1 : 0.55 * (1 - i / TRAIL));
      }
    });
    position.needsUpdate = aSize.needsUpdate = true;
  }

  /** The building under a point on screen. */
  pick(x, y, camera, width, height, reach = 8) {
    const reveal = this.uniforms.uReveal.value;
    const v = new T.Vector3();
    const project = (px, py, pz) => {
      v.set(px, py, pz).project(camera);
      return [(v.x * 0.5 + 0.5) * width, (0.5 - v.y * 0.5) * height];
    };
    let best = null;
    let score = Infinity;
    for (const b of this.buildings) {
      const built = b.storeys.filter((s) => s.u <= reveal).at(-1);
      if (!built) continue;
      const depth = v.set(b.x, 0, b.z).distanceTo(camera.position);
      const [ax, ay] = project(b.x, 0, b.z);
      const [bx, by] = project(b.x, built.y + built.h, b.z);
      const px = (b.r * height) / (2 * depth * Math.tan((camera.fov * Math.PI) / 360));
      const l = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l));
      const d = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y);
      if (d > px + reach) continue;
      const value = depth + (d / px) * 2;
      if (value < score) {
        score = value;
        best = b;
      }
    }
    return best;
  }
}

const clampStretch = (s) => Math.min(1, Math.max(0.2, s));
