// The sculpture itself: one bundle of glossy fibres per repository.
//
//   height     time, oldest commits at the foot, today at the crown
//   colour     repository
//   thickness  commits in that stretch of time
//   girth      how busy the whole account was
//   beads      single commits
//
// All motion runs on the GPU. `centre()` exists twice, in GLSL and in
// JavaScript (for picking and for aiming comets), and both must stay equal.

import * as T from '../vendor/three-sculpture.min.js';

const COLS = 256;
const ROWS = 256; // the last row holds the whole account
const BODY = ROWS - 1;
const HEIGHT = 7.4;
const TWIST = 5.4;
const RIPPLES = 10;
const COMETS = 14;
const TRAIL = 64;
const MAX_BEADS = 12000;
const LIVING_DAYS = 30;

const PIGMENTS = [
  '#ff3b1f', '#1f5bff', '#ffb300', '#e8158a', '#00b38a', '#7a35ff',
  '#ff7a1a', '#00aee0', '#ffd9c2', '#c4122f', '#8fd400', '#ff86c8',
];

const GLSL = /* glsl */ `
  uniform highp sampler2D uActivity;
  uniform float uTime, uReveal, uFocus, uFocusAmount;
  uniform vec4 uRipple[${RIPPLES}]; // row, u, age, strength

  float activity(float row, float u) {
    float x = clamp(u, 0., 1.) * ${(COLS - 1).toFixed(1)};
    int i = int(floor(x));
    int r = int(row + .5);
    float a = texelFetch(uActivity, ivec2(i, r), 0).r;
    float b = texelFetch(uActivity, ivec2(min(i + 1, ${COLS - 1}), r), 0).r;
    return mix(a, b, x - float(i));
  }

  // fibre = theta, layer, phase, row; root = 0 where a strand leaves the core
  vec3 centre(float u, vec4 fibre, float root) {
    float act = activity(fibre.w, u);
    float body = activity(${BODY.toFixed(1)}, u);
    float r = (.24 + 1.25 * body) * (.45 + .55 * fibre.y);
    r = r * mix(.42, 1., root) + act * .62 * fibre.y;
    float crown = smoothstep(.86, 1., u);
    r += crown * crown * .55 * fibre.y;
    r += .05 * sin(u * 17. + fibre.z + uTime * .6);
    float a = fibre.x + u * ${TWIST.toFixed(2)}
      + .22 * sin(u * 6. + fibre.z * .5 + uTime * .32)
      + .10 * sin(u * 15. - uTime * .45 + fibre.z);
    vec3 axis = vec3(.34 * sin(u * 3.4 + uTime * .19), 0., .26 * cos(u * 2.7 + uTime * .15));
    return axis + vec3(cos(a) * r, (u - .5) * ${HEIGHT.toFixed(2)}, sin(a) * r);
  }

  float ripples(float row, float u) {
    float sum = 0.;
    for (int i = 0; i < ${RIPPLES}; i++) {
      vec4 k = uRipple[i];
      if (k.w <= 0.) continue;
      float d = (abs(u - k.y) - k.z * .24) * 26.;
      float own = abs(k.x - row) < .5 ? 1. : .16;
      sum += exp(-d * d) * exp(-k.z * .95) * k.w * own;
    }
    return 1.2 * (1. - exp(-sum)); // many landings at once must not burn out
  }
`;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Maps days to height. Busy periods get more room than silent ones. */
export class Timeline {
  constructor(model, today) {
    this.first = Math.min(model.first, today - 1);
    this.today = Math.max(today, ...model.repos.map((r) => r.last));
    const n = this.today - this.first + 1;
    this.perDay = new Float64Array(n);
    for (const repo of model.repos) {
      for (const [day, count] of repo.days) this.perDay[day - this.first] += count;
    }
    this.u = new Float64Array(n);
    let sum = 0;
    const cumulative = Array.from(this.perDay, (c) => (sum += Math.sqrt(c)));
    for (let i = 0; i < n; i++) {
      this.u[i] = 0.4 * (i / (n - 1)) + 0.6 * (cumulative[i] / sum);
    }
    const base = this.u[0];
    for (let i = 0; i < n; i++) this.u[i] = (this.u[i] - base) / (1 - base);
  }

  at(day) {
    return this.u[Math.min(this.u.length - 1, Math.max(0, day - this.first))];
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

/** Lets quiet strands show next to very busy ones, without sharp onsets. */
const level = (x) => Math.log1p(90 * x) / Math.log1p(90);

/** Commits per slice of height, softly blurred. */
function profile(days, timeline, sigma) {
  const out = new Float32Array(COLS);
  const reach = Math.ceil(sigma * 3);
  for (const [day, count] of days) {
    const x = timeline.at(day) * (COLS - 1);
    for (let i = Math.max(0, Math.floor(x) - reach); i <= Math.min(COLS - 1, x + reach + 1); i++) {
      const d = (i - x) / sigma;
      out[i] += count * Math.exp(-0.5 * d * d);
    }
  }
  return out;
}

export class Sculpture {
  constructor(renderer, { small }) {
    this.group = new T.Group();
    this.small = small;
    this.time = 0;
    this.current = new Float32Array(COLS * ROWS);
    this.target = new Float32Array(COLS * ROWS);
    this.settled = true;
    this.texture = new T.DataTexture(this.current, COLS, ROWS, T.RedFormat, T.FloatType);
    this.ripples = Array.from({ length: RIPPLES }, () => new T.Vector4(0, 0, 0, 0));
    this.uniforms = {
      uActivity: { value: this.texture },
      uTime: { value: 0 },
      uReveal: { value: 1 },
      uFocus: { value: -1 },
      uFocusAmount: { value: 0 },
      uRipple: { value: this.ripples },
      uScale: { value: 1 },
    };
    this.focusTarget = 0;
    this.strands = [];
    this.comets = [];
    this.buildFibres();
    this.buildBeads();
    this.buildComets();
  }

  buildFibres() {
    const along = this.small ? 150 : 230;
    const around = this.small ? 8 : 12;
    const position = [];
    const index = [];
    for (let i = 0; i <= along; i++) {
      for (let j = 0; j <= around; j++) position.push(i / along, (j / around) * Math.PI * 2, 0);
    }
    for (let i = 0; i < along; i++) {
      for (let j = 0; j < around; j++) {
        const a = i * (around + 1) + j;
        const b = a + around + 1;
        index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    const geometry = new T.InstancedBufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(position), 3));
    geometry.setAttribute('normal', new T.BufferAttribute(new Float32Array(position.length), 3));
    geometry.setIndex(index);
    geometry.instanceCount = 0;

    const material = new T.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.05,
      clearcoat: 1,
      clearcoatRoughness: 0.16,
      iridescence: 0.35,
      iridescenceIOR: 1.5,
      side: T.DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          ${GLSL}
          attribute vec4 aFibre;
          attribute vec3 aSpan; // from, to, still living
          attribute vec3 aTint;
          varying vec3 vTint;
          varying float vHeat;`)
        .replace('#include <beginnormal_vertex>', `
          float s = position.x;
          float u = mix(aSpan.x, aSpan.y, s);
          float root = smoothstep(0., .16, s);
          float du = .004;
          vec3 c = centre(u, aFibre, root);
          float s2 = s + du / max(aSpan.y - aSpan.x, .001);
          vec3 ahead = centre(u + du, aFibre, smoothstep(0., .16, s2));
          vec3 tangent = normalize(ahead - c);
          vec3 axisHere = vec3(.34 * sin(u * 3.4 + uTime * .19), c.y, .26 * cos(u * 2.7 + uTime * .15));
          vec3 out0 = normalize(c - axisHere + vec3(1e-4, 0., 0.));
          vec3 side = normalize(cross(tangent, out0));
          vec3 face = cross(side, tangent);
          float roll = .7 * sin(u * 9. + aFibre.z + uTime * .25);
          vec3 side2 = side * cos(roll) + face * sin(roll);
          face = face * cos(roll) - side * sin(roll);
          side = side2;
          float act = activity(aFibre.w, u);
          float wave = ripples(aFibre.w, u);
          float width = .011 + .085 * act;
          width *= smoothstep(0., .1, s) * mix(1. - smoothstep(.72, 1., s), 1. - smoothstep(.95, 1., s) , aSpan.z);
          width *= 1. - smoothstep(uReveal - .02, uReveal, u) * step(uReveal, .999);
          width *= 1. + wave * .9;
          float ca = cos(position.y), sa = sin(position.y);
          vec3 objectNormal = normalize(face * ca / .62 + side * sa / 1.7);
          float tip = (1. - smoothstep(0., .05, abs(uReveal - u))) * step(uReveal, .999);
          vHeat = wave * .8 + tip * .9;
          float other = step(.5, abs(aFibre.w - uFocus)) * uFocusAmount;
          vHeat += (1. - step(.5, abs(aFibre.w - uFocus))) * uFocusAmount * .16;
          vHeat *= 1. - other * .8;
          float silk = .86 + .22 * sin(u * 40. + aFibre.z * 3.);
          vTint = aTint * silk * (.72 + .5 * act) * (1. - other * .9);`)
        .replace('#include <begin_vertex>', `
          vec3 transformed = c + (face * ca * .62 + side * sa * 1.7) * width
            + out0 * wave * .1;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vTint;
          varying float vHeat;`)
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vTint;')
        .replace('#include <emissivemap_fragment>', `
          totalEmissiveRadiance += (vTint * 2.2 + .25) * vHeat;`);
    };
    this.fibres = new T.Mesh(geometry, material);
    this.fibres.frustumCulled = false;
    this.group.add(this.fibres);
  }

  buildBeads() {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(MAX_BEADS * 3), 3));
    geometry.setAttribute('aFibre', new T.BufferAttribute(new Float32Array(MAX_BEADS * 4), 4));
    geometry.setAttribute('aTint', new T.BufferAttribute(new Float32Array(MAX_BEADS * 3), 3));
    geometry.setDrawRange(0, 0);
    const material = new T.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      vertexShader: `${GLSL}
        attribute vec4 aFibre;
        attribute vec3 aTint;
        uniform float uScale;
        varying vec3 vTint;
        varying float vLight;
        void main() {
          float u = position.x, seed = position.y;
          float act = activity(aFibre.w, u);
          vec3 c = centre(u, aFibre, position.z);
          float orbit = seed * 40. + uTime * (.25 + .5 * fract(seed * 7.));
          float far = .06 + .16 * act + .3 * pow(fract(seed * 13.), 3.);
          float wave = ripples(aFibre.w, u);
          c += vec3(cos(orbit), .6 * sin(orbit * .7), sin(orbit)) * far * (1. + wave * 1.6);
          vec4 mv = modelViewMatrix * vec4(c, 1.);
          gl_Position = projectionMatrix * mv;
          float other = step(.5, abs(aFibre.w - uFocus)) * uFocusAmount;
          float shown = 1. - smoothstep(uReveal - .004, uReveal, u) * step(uReveal, .999);
          vLight = (.35 + .4 * sin(uTime * (.6 + seed) + seed * 60.)) * shown * (1. - other * .95) + wave * shown;
          vTint = mix(aTint, vec3(1.), .35);
          gl_PointSize = uScale * (.018 + .028 * fract(seed * 29.)) * (1. + wave) / -mv.z;
        }`,
      fragmentShader: `
        varying vec3 vTint;
        varying float vLight;
        void main() {
          float d = length(gl_PointCoord - .5) * 2.;
          float a = smoothstep(1., .15, d) * max(vLight, 0.);
          gl_FragColor = vec4(vTint * a * 1.3, a);
        }`,
    });
    this.beads = new T.Points(geometry, material);
    this.beads.frustumCulled = false;
    this.group.add(this.beads);
  }

  buildComets() {
    const n = COMETS * TRAIL;
    const geometry = new T.BufferGeometry();
    for (const [name, size] of [['position', 3], ['aTint', 3], ['aSize', 1]]) {
      const attribute = new T.BufferAttribute(new Float32Array(n * size), size);
      attribute.setUsage(T.DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
    }
    const material = new T.ShaderMaterial({
      uniforms: { uScale: this.uniforms.uScale },
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      vertexShader: `
        attribute vec3 aTint;
        attribute float aSize;
        uniform float uScale;
        varying vec3 vTint;
        varying float vSize;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = uScale * aSize * .2 / -mv.z;
          vTint = aTint; vSize = aSize;
        }`,
      fragmentShader: `
        varying vec3 vTint;
        varying float vSize;
        void main() {
          float d = length(gl_PointCoord - .5) * 2.;
          float a = pow(max(1. - d, 0.), 2.2) * step(.001, vSize);
          gl_FragColor = vec4(mix(vTint, vec3(1.), a * vSize * .8) * a * (1. + 3. * vSize), a);
        }`,
    });
    this.cometPoints = new T.Points(geometry, material);
    this.cometPoints.frustumCulled = false;
    this.group.add(this.cometPoints);
  }

  /** Reshape for a new model. The form flows there unless `instant`. */
  setModel(model, today, { instant = false } = {}) {
    const timeline = new Timeline(model, today);
    this.timeline = timeline;
    // The rows of the texture are finite. Beyond them the smallest are left out.
    const ranked = [...model.repos].sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1)).slice(0, BODY);

    const before = new Map(this.strands.map((s) => [s.id, s]));
    const free = [];
    const taken = new Set(ranked.map((r) => before.get(r.id)?.row).filter((r) => r !== undefined));
    for (let row = 0; row < BODY; row++) if (!taken.has(row)) free.push(row);

    this.target.fill(0);
    const profiles = ranked.map((r) => profile(r.days, timeline, 4.5));
    const loudest = Math.max(...profiles.map((p) => Math.max(...p)));
    const budget = this.small ? 130 : 190;
    const weight = ranked.reduce((sum, r) => sum + Math.sqrt(r.total), 0);

    this.strands = ranked.map((repo, i) => {
      const old = before.get(repo.id);
      const row = old?.row ?? free.shift();
      if (!old) this.current.fill(0, row * COLS, (row + 1) * COLS);
      for (let x = 0; x < COLS; x++) this.target[row * COLS + x] = level(profiles[i][x] / loudest);
      const living = timeline.today - repo.last <= LIVING_DAYS;
      let from = timeline.at(repo.first) - 0.035;
      let to = living ? 1 : timeline.at(repo.last) + 0.05;
      if (to - from < 0.14) from = to - 0.14;
      from = Math.max(0, from);
      to = Math.min(1, Math.max(to, from + 0.14));
      const color = old?.color ?? this.pigment(row);
      const count = Math.min(26, Math.max(1, Math.round((budget * Math.sqrt(repo.total)) / weight)));
      const theta = old?.theta ?? row * 2.39996;
      const fibres = Array.from({ length: count }, (_, j) => ({
        theta: theta + (j - (count - 1) / 2) * 0.15,
        layer: 0.35 + 0.65 * hash(row * 31 + j * 7 + 1),
        phase: row * 1.7 + j * 0.42,
      }));
      return { id: repo.id, repo, row, color, theta, from, to, living, fibres };
    });

    const all = profile(Array.from(timeline.perDay, (c, i) => [timeline.first + i, c]), timeline, 7);
    const peak = Math.max(...all);
    for (let x = 0; x < COLS; x++) this.target[BODY * COLS + x] = Math.sqrt(all[x] / peak);

    this.writeFibres();
    this.writeBeads();
    if (instant) this.current.set(this.target);
    this.settled = false;
  }

  pigment(row) {
    const color = new T.Color(PIGMENTS[row % PIGMENTS.length]);
    const turn = Math.floor(row / PIGMENTS.length);
    if (turn) color.offsetHSL((hash(row) - 0.5) * 0.07, 0, (hash(row + 9) - 0.5) * 0.16);
    return color;
  }

  writeFibres() {
    const total = this.strands.reduce((n, s) => n + s.fibres.length, 0);
    const fibre = new Float32Array(total * 4);
    const span = new Float32Array(total * 3);
    const tint = new Float32Array(total * 3);
    let i = 0;
    for (const s of this.strands) {
      for (const f of s.fibres) {
        fibre.set([f.theta, f.layer, f.phase, s.row], i * 4);
        span.set([s.from, s.to, s.living ? 1 : 0], i * 3);
        s.color.toArray(tint, i * 3);
        i++;
      }
    }
    const g = this.fibres.geometry;
    // Different instance counts need new buffers, so let go of the old ones.
    g.dispose();
    g.setAttribute('aFibre', new T.InstancedBufferAttribute(fibre, 4));
    g.setAttribute('aSpan', new T.InstancedBufferAttribute(span, 3));
    g.setAttribute('aTint', new T.InstancedBufferAttribute(tint, 3));
    g.instanceCount = total;
  }

  writeBeads() {
    const g = this.beads.geometry;
    const { position, aFibre, aTint } = g.attributes;
    const total = this.strands.reduce((n, s) => n + s.repo.total, 0);
    const keep = Math.min(1, MAX_BEADS / total);
    let i = 0;
    let n = 0;
    for (const s of this.strands) {
      for (const [day, count] of s.repo.days) {
        for (let k = 0; k < count; k++, n++) {
          if (i >= MAX_BEADS || (keep < 1 && hash(n) > keep)) continue;
          const seed = hash(n * 1.31 + s.row);
          const u = Math.min(1, Math.max(s.from, this.timeline.at(day) + (hash(n + 0.5) - 0.5) * 0.012));
          const f = s.fibres[Math.floor(hash(n * 2.7) * s.fibres.length)];
          position.setXYZ(i, u, seed, this.root(s, u));
          aFibre.setXYZW(i, f.theta, f.layer, f.phase, s.row);
          aTint.setXYZ(i, s.color.r, s.color.g, s.color.b);
          i++;
        }
      }
    }
    g.setDrawRange(0, i);
    position.needsUpdate = aFibre.needsUpdate = aTint.needsUpdate = true;
  }

  root(strand, u) {
    return smooth(0, 0.16, (u - strand.from) / (strand.to - strand.from));
  }

  activity(row, u) {
    const x = Math.min(1, Math.max(0, u)) * (COLS - 1);
    const i = Math.floor(x);
    const a = this.current[row * COLS + i];
    return a + (this.current[row * COLS + Math.min(i + 1, COLS - 1)] - a) * (x - i);
  }

  /** JavaScript twin of centre() in GLSL. */
  centre(strand, f, u, out) {
    const t = this.time;
    const act = this.activity(strand.row, u);
    let r = (0.24 + 1.25 * this.activity(BODY, u)) * (0.45 + 0.55 * f.layer);
    r = r * (0.42 + 0.58 * this.root(strand, u)) + act * 0.62 * f.layer;
    const crown = smooth(0.86, 1, u);
    r += crown * crown * 0.55 * f.layer + 0.05 * Math.sin(u * 17 + f.phase + t * 0.6);
    const a = f.theta + u * TWIST + 0.22 * Math.sin(u * 6 + f.phase * 0.5 + t * 0.32)
      + 0.1 * Math.sin(u * 15 - t * 0.45 + f.phase);
    return out.set(
      0.34 * Math.sin(u * 3.4 + t * 0.19) + Math.cos(a) * r,
      (u - 0.5) * HEIGHT,
      0.26 * Math.cos(u * 2.7 + t * 0.15) + Math.sin(a) * r,
    );
  }

  strand(id) {
    return this.strands.find((s) => s.id === id);
  }

  ripple(strand, u, strength) {
    const slot = this.ripples.reduce((a, b) => (b.w * Math.exp(-b.z) < a.w * Math.exp(-a.z) ? b : a));
    slot.set(strand.row, u, 0, strength);
  }

  /** A commit flies in and strikes its strand. */
  launch(id, delay, onImpact) {
    const strand = this.strand(id);
    if (!strand || this.comets.length >= COMETS) {
      onImpact?.();
      return;
    }
    const angle = Math.random() * Math.PI * 2;
    this.comets.push({
      strand,
      fibre: strand.fibres[Math.floor(Math.random() * strand.fibres.length)],
      u: Math.min(0.985, strand.to - 0.02),
      age: -delay,
      from: new T.Vector3(Math.cos(angle) * 8, 1 + Math.random() * 5, Math.sin(angle) * 8),
      bend: new T.Vector3(Math.cos(angle + 1.7) * 5, 4 + Math.random() * 2, Math.sin(angle + 1.7) * 5),
      onImpact,
    });
  }

  focus(id) {
    const strand = id == null ? null : this.strand(id);
    if (strand) this.uniforms.uFocus.value = strand.row;
    this.focusTarget = strand ? 1 : 0;
  }

  update(dt, scale) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this.uniforms.uScale.value = scale;
    const amount = this.uniforms.uFocusAmount;
    amount.value += (this.focusTarget - amount.value) * (1 - Math.exp(-dt * 7));

    if (!this.settled) {
      const k = 1 - Math.exp(-dt * 1.8);
      let most = 0;
      for (let i = 0; i < this.current.length; i++) {
        const d = this.target[i] - this.current[i];
        this.current[i] += d * k;
        if (Math.abs(d) > most) most = Math.abs(d);
      }
      if (most < 0.0005) this.settled = true;
      this.texture.needsUpdate = true;
    }
    for (const r of this.ripples) {
      if (r.w > 0 && (r.z += dt) > 5) r.w = 0;
    }
    this.updateComets(dt);
  }

  updateComets(dt) {
    const { position, aTint, aSize } = this.cometPoints.geometry.attributes;
    aSize.array.fill(0);
    const target = new T.Vector3();
    const p = new T.Vector3();
    this.comets = this.comets.filter((c) => {
      c.age += dt;
      const flight = 1.9;
      if (c.age >= flight && !c.landed) {
        c.landed = true;
        this.ripple(c.strand, c.u, 1);
        c.onImpact?.();
      }
      return c.age < flight + 0.7;
    });
    this.comets.forEach((c, n) => {
      this.centre(c.strand, c.fibre, c.u, target);
      for (let i = 0; i < TRAIL; i++) {
        const raw = c.age / 1.9 - i * 0.0045;
        if (raw <= 0 || raw > 1) continue;
        const s = raw * raw * (2 - raw);
        const q = 1 - s;
        p.copy(c.from).multiplyScalar(q * q).addScaledVector(c.bend, 2 * q * s).addScaledVector(target, s * s);
        const at = n * TRAIL + i;
        position.setXYZ(at, p.x, p.y, p.z);
        aTint.setXYZ(at, c.strand.color.r, c.strand.color.g, c.strand.color.b);
        aSize.setX(at, (1 - i / TRAIL) ** 1.6 * smooth(0, 0.15, raw));
      }
    });
    position.needsUpdate = aTint.needsUpdate = aSize.needsUpdate = true;
  }

  /** Nearest visible strand to a point on screen, in pixels. */
  pick(x, y, camera, width, height, reach = 16) {
    const p = new T.Vector3();
    const reveal = this.uniforms.uReveal.value;
    const eye = new T.Vector3();
    let best = null;
    let score = Infinity;
    for (const s of this.strands) {
      for (const f of s.fibres) {
        const steps = Math.max(6, Math.ceil((s.to - s.from) * 70));
        for (let i = 1; i < steps; i++) {
          const u = s.from + ((s.to - s.from) * i) / steps;
          if (u > reveal) break;
          this.centre(s, f, u, p).applyMatrix4(this.group.matrixWorld);
          const depth = eye.copy(p).distanceTo(camera.position);
          p.project(camera);
          const d = Math.hypot((p.x * 0.5 + 0.5) * width - x, (0.5 - p.y * 0.5) * height - y);
          const body = (0.09 * this.activity(s.row, u) * height) / depth;
          if (d > reach + body) continue;
          const value = depth + (d / reach) * 1.2;
          if (value < score) {
            score = value;
            best = { strand: s, u };
          }
        }
      }
    }
    return best;
  }
}
