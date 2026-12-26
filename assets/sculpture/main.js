import * as T from '../vendor/three-sculpture.min.js';
import { CommitFeed, DAY } from './data.js';
import { Sculpture } from './form.js';

const OWNER = 'Grossculptor';
const SNAPSHOT = `https://raw.githubusercontent.com/${OWNER}/${OWNER}.github.io/sculpture-data/commits.json`;
const SEED = new URL('../../data/commits.seed.json', import.meta.url).href;

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const number = new Intl.NumberFormat('en');
const monthYear = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

const today = () => Math.floor(Date.now() / DAY);
const date = (day, format = fullDate) => format.format(day * DAY);
const commits = (n) => `${number.format(n)} ${n === 1 ? 'commit' : 'commits'}`;
const label = (repo) => repo.name ?? 'Private repository';

function ago(iso) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (s > -45) return 'just now';
  if (s > -3600) return relative.format(Math.round(s / 60), 'minute');
  if (s > -86400) return relative.format(Math.round(s / 3600), 'hour');
  return relative.format(Math.round(s / 86400), 'day');
}
const agoDay = (day) => relative.format(Math.min(0, day - today()), 'day');

function fail(text) {
  const p = document.createElement('p');
  p.className = 'failure';
  p.textContent = text;
  document.body.append(p);
  $('status').textContent = 'Not running';
}

// ---------------------------------------------------------------- the stage

function studio(renderer) {
  // Softboxes in a dark room, as for photographing glazed ceramics.
  const room = new T.Scene();
  room.background = new T.Color(0x060607);
  const box = (color, power, w, h, x, y, z) => {
    const m = new T.Mesh(
      new T.PlaneGeometry(w, h),
      new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(power), side: T.DoubleSide }),
    );
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  box('#fff1e2', 9, 5, 9, 9, 4, 5);
  box('#d8e4ff', 5, 3, 11, -10, 1, 2);
  box('#ffffff', 7, 9, 3, 0, 11, 0);
  box('#ffb08a', 2.5, 7, 3, 2, -9, 4);
  box('#cfd8ff', 6, 2, 9, 1, 2, -10);
  const pmrem = new T.PMREMGenerator(renderer);
  const map = pmrem.fromScene(room, 0.03).texture;
  pmrem.dispose();
  return map;
}

class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.small = Math.min(innerWidth, innerHeight) < 600;
    const renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer = renderer;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.scene = new T.Scene();
    this.scene.background = new T.Color(0x000000);
    this.scene.environment = studio(renderer);
    this.camera = new T.PerspectiveCamera(30, 1, 0.1, 80);
    this.controls = new T.OrbitControls(this.camera, canvas);
    Object.assign(this.controls, {
      enableDamping: true, dampingFactor: 0.045, enablePan: false, rotateSpeed: 0.65,
      autoRotateSpeed: 0.55, minPolarAngle: 0.35, maxPolarAngle: 2.5,
    });
    this.sculpture = new Sculpture(renderer, { small: this.small });
    this.scene.add(this.sculpture.group);

    this.dpr = Math.min(devicePixelRatio, this.small ? 1.75 : 2);
    const target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 });
    this.composer = new T.EffectComposer(renderer, target);
    this.composer.addPass(new T.RenderPass(this.scene, this.camera));
    this.bloom = new T.UnrealBloomPass(new T.Vector2(1, 1), 0.42, 0.75, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new T.OutputPass());
    this.slow = [];
    addEventListener('resize', () => this.resize());
    this.resize(true);
  }

  resize(first = false) {
    const w = innerWidth;
    const h = innerHeight;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    // Keep the whole figure in view, clear of the text at top and bottom.
    const tan = Math.tan((this.camera.fov / 2) * (Math.PI / 180));
    const distance = Math.max((w < 760 ? 6.8 : 4.9) / tan, 2.5 / (tan * this.camera.aspect));
    this.controls.minDistance = distance * 0.3;
    this.controls.maxDistance = distance * 1.5;
    if (first) this.camera.position.set(0.35, 0.1, 1).setLength(distance);
    this.camera.setViewOffset(w, h, 0, h * (w < 760 ? 0.045 : 0.035), w, h);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
  }

  /** Give up sharpness, then glow, before giving up smooth motion. */
  adapt(ms) {
    if (ms > 250) return; // a pause, not a slow frame
    this.slow.push(ms);
    if (this.slow.length < 90) return;
    const average = this.slow.reduce((a, b) => a + b) / this.slow.length;
    this.slow = [];
    if (average < 24) return;
    if (this.dpr > 0.9) {
      this.dpr = Math.max(0.85, this.dpr * 0.78);
      this.resize();
    } else {
      this.bloom.enabled = false;
    }
  }

  draw(dt) {
    this.controls.update(dt);
    const scale = (this.height * this.dpr) / (2 * Math.tan((this.camera.fov / 2) * (Math.PI / 180)));
    this.sculpture.update(dt, scale);
    this.composer.render();
  }
}

// ------------------------------------------------------------------ the page

class Page {
  constructor(stage) {
    this.stage = stage;
    this.form = stage.sculpture;
    this.model = null;
    this.status = { state: 'waiting', checked: null };
    this.reveal = 1;
    this.playing = null;
    this.shown = 0;
    this.selected = null;
    this.hovered = null;
    this.pointer = null;
    this.echoAt = 6;
    this.bind();
  }

  setModel(model, news) {
    const first = !this.model;
    const apply = () => {
      this.model = model;
      this.form.setModel(model, today(), { instant: first });
      this.drawBars();
      this.renderFeed();
      if (this.selected && !this.form.strand(this.selected)) this.select(null);
      else if (this.selected) this.select(this.selected);
    };
    if (first || !news.length || calm.matches) {
      apply();
      for (const { id } of news) {
        const strand = this.form.strand(id);
        if (strand) this.form.ripple(strand, 0.97, 0.8);
      }
      if (first && !calm.matches) this.play(6.5);
      return;
    }
    // New work arrives as comets, and the form grows when the first one lands.
    let grown = false;
    const land = () => {
      if (!grown) apply();
      grown = true;
    };
    let delay = 0;
    for (const { id, count } of news) {
      for (let i = 0; i < Math.min(count, 6); i++, delay += 0.22) this.form.launch(id, delay, land);
    }
  }

  setStatus(status) {
    this.status = status;
    this.renderStatus();
  }

  renderStatus() {
    const { state, checked } = this.status;
    const el = $('status');
    el.classList.toggle('live', state === 'live' && !this.model?.seed);
    if (!this.model) return;
    let text = state === 'live'
      ? 'Live. New commits land here within minutes.'
      : 'GitHub is not answering right now. Trying again shortly.';
    if (state !== 'live' && checked) text = `Last update ${ago(new Date(checked).toISOString())}. Trying again shortly.`;
    if (this.model.seed) text = `Showing the saved form from ${date(Math.floor(Date.parse(this.model.generated) / DAY))}.`;
    if (this.model.privateStale) text += ' Private strands are paused.';
    if (el.textContent !== text) el.textContent = text;
  }

  renderFeed() {
    const items = [];
    for (const repo of this.model.repos) {
      if (repo.name) {
        for (const c of repo.recent.slice(0, 2)) items.push({ repo, at: Date.parse(c.at), top: label(repo), sub: `${ago(c.at)}: ${c.msg}` });
      } else {
        // Only the day is known, so sort these at its start.
        items.push({ repo, at: repo.last * DAY, top: label(repo), sub: `${commits(repo.days.get(repo.last))} ${agoDay(repo.last)}` });
      }
    }
    items.sort((a, b) => b.at - a.at || b.repo.days.get(b.repo.last) - a.repo.days.get(a.repo.last));
    $('feed').replaceChildren(...items.slice(0, 5).map(({ repo, top, sub }) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const dot = document.createElement('i');
      const name = document.createElement('span');
      const small = document.createElement('small');
      name.textContent = top;
      small.textContent = sub;
      const strand = this.form.strand(repo.id);
      if (strand) button.style.setProperty('--strand', strand.color.getStyle());
      button.append(dot, name, small);
      button.addEventListener('click', () => this.select(repo.id));
      li.append(button);
      return li;
    }));
  }

  select(id) {
    const strand = id == null ? null : this.form.strand(id);
    this.selected = strand ? id : null;
    this.form.focus(this.selected ?? this.hovered);
    document.body.classList.toggle('detail', Boolean(strand));
    $('detail').hidden = !strand;
    if (!strand) return;
    const { repo } = strand;
    $('detail').style.setProperty('--strand', strand.color.getStyle());
    $('detail-name').textContent = label(repo);
    const span = repo.first === repo.last
      ? `on ${date(repo.first)}`
      : `from ${date(repo.first)} to ${date(repo.last)}`;
    $('detail-text').textContent = `${commits(repo.total)} ${span}.${repo.lang ? ` Mostly ${repo.lang}.` : ''}`;
    $('detail-link').hidden = !repo.url;
    if (repo.url) $('detail-link').href = repo.url;
  }

  // ---- time

  play(seconds) {
    this.playing = { seconds };
    this.reveal = 0;
    $('play').textContent = 'Skip to today';
  }

  stop(reveal) {
    this.playing = null;
    this.reveal = reveal;
    $('play').textContent = 'Replay growth';
  }

  drawBars() {
    const canvas = $('bars');
    const { width, height } = canvas.getBoundingClientRect();
    if (!width) return;
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    const { timeline } = this.form;
    const slots = Math.floor(width / 4);
    const bars = Array.from({ length: slots }, () => new Map());
    for (const strand of this.form.strands) {
      for (const [day, n] of strand.repo.days) {
        const i = Math.min(slots - 1, Math.floor(timeline.at(day) * slots));
        bars[i].set(strand, (bars[i].get(strand) ?? 0) + n);
      }
    }
    const sums = bars.map((b) => [...b.values()].reduce((a, n) => a + n, 0));
    const most = Math.max(...sums);
    bars.forEach((bar, i) => {
      const full = Math.sqrt(sums[i] / most) * (height - 2);
      let y = height;
      for (const [strand, n] of [...bar].sort((a, b) => a[0].row - b[0].row)) {
        const h = (n / sums[i]) * full;
        g.fillStyle = strand.color.getStyle();
        g.fillRect(i * 4, y - h, 3, h);
        y -= h;
      }
      if (!sums[i]) {
        g.fillStyle = '#3a3836';
        g.fillRect(i * 4, height - 1, 3, 1);
      }
    });

    const marks = [[0, date(timeline.first, monthYear)]];
    const from = new Date(timeline.first * DAY).getUTCFullYear() + 1;
    const to = new Date(timeline.today * DAY).getUTCFullYear();
    let edge = 110 / width;
    for (let y = from; y <= to; y++) {
      const u = timeline.at(Date.UTC(y, 0, 1) / DAY);
      if (u > edge && u < 1 - 20 / width) {
        marks.push([u, String(y)]);
        edge = u + 44 / width;
      }
    }
    $('years').replaceChildren(...marks.map(([u, text]) => {
      const span = document.createElement('span');
      span.style.left = `${u * 100}%`;
      span.textContent = text;
      return span;
    }));
  }

  countAt(reveal) {
    if (reveal >= 1) return this.model.total;
    const { timeline } = this.form;
    const upto = timeline.dayAt(reveal) - timeline.first;
    let sum = 0;
    for (let i = 0; i <= upto; i++) sum += timeline.perDay[i];
    return sum;
  }

  renderCount(dt) {
    const target = this.countAt(this.reveal);
    const gap = target - this.shown;
    // Follow the timeline at once, but let new commits tick up.
    this.shown = this.reveal < 1 || Math.abs(gap) < 1 || calm.matches
      ? target : this.shown + gap * (1 - Math.exp(-dt * 4));
    const text = number.format(Math.round(this.shown));
    if ($('count').textContent !== text) $('count').textContent = text;

    const n = this.model.repos.length;
    const { timeline } = this.form;
    const words = this.reveal < 1
      ? `commits by ${date(timeline.dayAt(this.reveal), monthYear)}`
      : `commits in ${n} repositories since ${date(this.model.first, monthYear)}`;
    if ($('count-label').textContent !== words) {
      $('count-label').textContent = words;
      $('scrub').setAttribute('aria-valuetext', this.reveal < 1 ? date(timeline.dayAt(this.reveal)) : 'Today');
    }
    const value = String(Math.round(this.reveal * 1000));
    if ($('scrub').value !== value) $('scrub').value = value;
  }

  // ---- input

  bind() {
    const canvas = this.stage.canvas;
    let down = null;
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') this.pointer = e.buttons ? null : { x: e.clientX, y: e.clientY, fresh: true };
    });
    canvas.addEventListener('pointerleave', () => { this.pointer = null; });
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointerup', (e) => {
      if (!this.model || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
      const hit = this.pick(e.clientX, e.clientY, e.pointerType === 'mouse' ? 14 : 26);
      this.select(hit && hit.strand.id !== this.selected ? hit.strand.id : null);
    });
    $('close').addEventListener('click', () => this.select(null));
    addEventListener('keydown', (e) => { if (e.key === 'Escape') this.select(null); });
    $('scrub').addEventListener('input', (e) => this.stop(Math.max(0.004, e.target.value / 1000)));
    $('play').addEventListener('click', () => {
      if (!this.model) return;
      if (this.playing) this.stop(1);
      else this.play(calm.matches ? 24 : 15);
    });
    addEventListener('resize', () => { if (this.model) this.drawBars(); });
  }

  pick(x, y, reach) {
    return this.form.pick(x, y, this.stage.camera, this.stage.width, this.stage.height, reach);
  }

  hover() {
    const hit = this.pointer ? this.pick(this.pointer.x, this.pointer.y, 12) : null;
    const id = hit?.strand.id ?? null;
    const tip = $('tip');
    tip.classList.toggle('on', Boolean(hit));
    this.stage.canvas.classList.toggle('over', Boolean(hit));
    if (hit) {
      tip.textContent = `${label(hit.strand.repo)}, ${commits(hit.strand.repo.total)}`;
      const x = Math.min(this.pointer.x + 16, innerWidth - tip.offsetWidth - 8);
      const y = Math.max(8, this.pointer.y - 40);
      tip.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (id !== this.hovered) {
      this.hovered = id;
      if (!this.selected) this.form.focus(id);
    }
  }

  /** While nothing new arrives, the latest strands pulse faintly in turn. */
  echo() {
    const recent = this.form.strands.filter((s) => s.living).sort((a, b) => b.repo.last - a.repo.last).slice(0, 12);
    if (!recent.length || this.reveal < 1) return;
    const s = recent[Math.floor(Math.random() * recent.length)];
    this.form.ripple(s, 0.97, 0.3);
  }

  frame(dt, n) {
    if (!this.model) return;
    if (this.playing) {
      this.reveal += dt / this.playing.seconds;
      if (this.reveal >= 1) this.stop(1);
    }
    this.form.uniforms.uReveal.value = this.reveal;
    this.renderCount(dt);
    if (n % 4 === 0 && (this.pointer?.fresh || n % 24 === 0)) {
      if (this.pointer) this.pointer.fresh = false;
      this.hover();
    }
    if (n % 600 === 0) {
      this.renderStatus();
      this.renderFeed();
    }
    if (!calm.matches && (this.echoAt -= dt) < 0) {
      this.echoAt = 3.5;
      this.echo();
    }
  }
}

// --------------------------------------------------------------------- start

function start() {
  let stage;
  try {
    stage = new Stage($('stage'));
  } catch (error) {
    console.error(error);
    fail('This sculpture needs WebGL, which is turned off or missing in this browser.');
    return;
  }
  const page = new Page(stage);
  const feed = new CommitFeed({
    snapshotUrl: SNAPSHOT,
    seedUrl: SEED,
    onModel: (model, news) => {
      page.setModel(model, news);
      page.renderStatus();
    },
    onStatus: (status) => page.setStatus(status),
  });
  feed.start().catch((error) => {
    console.error(error);
    fail('The commit data could not be loaded. Reload the page to try again.');
  });

  let last = performance.now();
  let n = 0;
  stage.renderer.setAnimationLoop((now) => {
    const ms = now - last;
    last = now;
    const dt = Math.min(0.05, Math.max(0, ms / 1000));
    stage.controls.autoRotate = !calm.matches && !page.selected && !page.hovered;
    page.frame(dt, n++);
    stage.draw(calm.matches ? dt * 0.3 : dt);
    stage.adapt(ms);
  });
}

start();
