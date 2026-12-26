import * as T from '../vendor/three-sculpture.min.js';
import { CommitFeed, DAY, activity } from './data.js';
import { RECENT_DAYS } from './plan.js';
import { City } from './city.js';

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

/** The footprint of a building as a small drawing. */
function plan(sides, recent) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('class', recent ? 'recent' : '');
  const shape = document.createElementNS(ns, 'polygon');
  shape.setAttribute('points', Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
    return `${9 + Math.cos(a) * 7.5},${9 + Math.sin(a) * 7.5}`;
  }).join(' '));
  svg.append(shape);
  return svg;
}

function fail(text) {
  const p = document.createElement('p');
  p.className = 'failure';
  p.textContent = text;
  document.body.append(p);
  $('status').textContent = 'Not running';
}

// ---------------------------------------------------------------- the stage

class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer = renderer;
    this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(20, 1, 1, 400);
    this.controls = new T.OrbitControls(this.camera, canvas);
    Object.assign(this.controls, {
      enableDamping: true, dampingFactor: 0.045, enablePan: false, rotateSpeed: 0.55,
      autoRotateSpeed: 0.4, minPolarAngle: 0.15, maxPolarAngle: 1.5,
    });
    this.city = new City();
    this.scene.add(this.city.group);
    this.dpr = Math.min(devicePixelRatio, 2);
    this.slow = [];
    addEventListener('resize', () => this.resize());
    this.resize(true);
  }

  setColors(colors) {
    this.renderer.setClearColor(colors.ground, 1);
    this.city.setColors(colors);
  }

  resize(first = false) {
    const w = innerWidth;
    const h = innerHeight;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    const tan = Math.tan((this.camera.fov / 2) * (Math.PI / 180));
    // Landscape shows the city from edge to edge, portrait its centre.
    const distance = Math.max(7.6 / tan, (w < 860 ? 6.6 : 12.5) / (tan * this.camera.aspect));
    this.controls.minDistance = distance * 0.22;
    this.controls.maxDistance = distance * 1.6;
    this.controls.target.set(0, 2.1, 0);
    if (first) this.camera.position.set(-0.55, 0.62, 1).setLength(distance).add(this.controls.target);
    this.camera.setViewOffset(w, h, 0, h * (w < 860 ? 0.075 : 0.02), w, h);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
  }

  /** Give up sharpness before giving up smooth motion. */
  adapt(ms) {
    if (ms > 250) return; // a pause, not a slow frame
    this.slow.push(ms);
    if (this.slow.length < 90) return;
    const average = this.slow.reduce((a, b) => a + b) / this.slow.length;
    this.slow = [];
    if (average > 24 && this.dpr > 0.9) {
      this.dpr = Math.max(0.85, this.dpr * 0.78);
      this.resize();
    }
  }

  draw(dt) {
    this.controls.update(dt);
    const u = this.city.uniforms;
    const distance = this.camera.position.distanceTo(this.controls.target);
    u.uScreen.value.set(this.width * this.dpr, this.height * this.dpr);
    u.uDpr.value = this.dpr;
    u.uFar.value.set(distance * 0.82, distance + 13);
    this.city.update(dt);
    this.renderer.render(this.scene, this.camera);
  }
}

// ------------------------------------------------------------------ the page

class Page {
  constructor(stage) {
    this.stage = stage;
    this.city = stage.city;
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
      this.city.setModel(model, today(), activity(model)[0]?.repo.id);
      this.drawBars();
      this.renderFeed();
      if (this.selected && !this.city.building(this.selected)) this.select(null);
      else if (this.selected) this.select(this.selected);
    };
    if (first || !news.length || calm.matches) {
      apply();
      for (const { id } of news) {
        const building = this.city.building(id);
        if (building) this.city.heat(building, 0.8);
      }
      if (first && !calm.matches) this.play(8);
      return;
    }
    // New work drops from the sky, and the city grows when the first piece lands.
    let grown = false;
    const land = () => {
      if (!grown) apply();
      grown = true;
    };
    let delay = 0;
    for (const { id, count } of news) {
      for (let i = 0; i < Math.min(count, 6); i++, delay += 0.22) this.city.launch(id, delay, land);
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
      ? 'Live. New public commits land here within minutes, private ones every two hours.'
      : 'GitHub is not answering right now. Trying again shortly.';
    if (state !== 'live' && checked) text = `Last update ${ago(new Date(checked).toISOString())}. Trying again shortly.`;
    if (this.model.seed) text = `Showing the saved city from ${date(Math.floor(Date.parse(this.model.generated) / DAY))}.`;
    if (this.model.privateStale) text += ' Private buildings are paused.';
    if (el.textContent !== text) el.textContent = text;
  }

  renderFeed() {
    $('feed').replaceChildren(...activity(this.model).slice(0, 4).map(({ repo, commit }, i) => {
      const top = label(repo);
      const sub = commit
        ? `${ago(commit.at)}: ${commit.msg}`
        : `${commits(repo.days.get(repo.last))} ${agoDay(repo.last)}`;
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      if (i === 0) button.className = 'newest';
      const name = document.createElement('span');
      const small = document.createElement('small');
      name.textContent = top;
      small.textContent = sub;
      const building = this.city.building(repo.id);
      button.append(plan(building?.sides ?? 4, today() - repo.last <= RECENT_DAYS), name, small);
      button.addEventListener('click', () => this.select(repo.id));
      li.append(button);
      return li;
    }));
  }

  select(id) {
    const building = id == null ? null : this.city.building(id);
    this.selected = building ? id : null;
    this.city.focus(this.selected ?? this.hovered);
    $('detail').hidden = !building;
    if (!building) return;
    const { repo, storeys, links } = building;
    $('detail-name').textContent = label(repo);
    const span = repo.first === repo.last
      ? `on ${date(repo.first)}`
      : `from ${date(repo.first)} to ${date(repo.last)}`;
    const storey = `${storeys.length} ${storeys.length === 1 ? 'storey' : 'storeys'}`;
    const joined = `bridges to ${links.length} ${links.length === 1 ? 'other repository' : 'other repositories'}`;
    $('detail-text').textContent = `${commits(repo.total)} ${span}.${repo.lang ? ` Mostly ${repo.lang}.` : ''} ${storey}, ${joined}.`;
    $('detail-link').parentElement.hidden = !repo.url;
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
    const { timeline } = this.city;
    const slots = Math.floor(width / 5);
    const sums = new Float64Array(slots);
    timeline.perDay.forEach((n, i) => {
      sums[Math.min(slots - 1, Math.floor(timeline.u[i] * slots))] += n;
    });
    const most = Math.max(...sums);
    const style = getComputedStyle(document.documentElement);
    const recent = timeline.at(timeline.today - RECENT_DAYS) * slots;
    const { moments } = this.city;
    const newest = moments.length ? Math.min(slots - 1, Math.floor(moments.at(-1).u * slots)) : -1;
    sums.forEach((n, i) => {
      const name = i === newest ? '--latest' : i >= recent ? '--blue' : '--ink';
      g.fillStyle = style.getPropertyValue(name);
      const h = n ? Math.max(2, Math.sqrt(n / most) * (height - 2)) : 1;
      g.fillRect(i * 5, height - h, n ? 3.5 : 1, h);
    });

    const marks = [[0, date(timeline.first, monthYear)]];
    const from = new Date(timeline.first * DAY).getUTCFullYear() + 1;
    const to = new Date(timeline.today * DAY).getUTCFullYear();
    let edge = 135 / width;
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
    const { timeline } = this.city;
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
    const { timeline } = this.city;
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
      const hit = this.pick(e.clientX, e.clientY, e.pointerType === 'mouse' ? 4 : 14);
      this.select(hit && hit.id !== this.selected ? hit.id : null);
    });
    $('close').addEventListener('click', () => this.select(null));
    addEventListener('keydown', (e) => { if (e.key === 'Escape') this.select(null); });
    $('scrub').addEventListener('input', (e) => this.stop(Math.max(0.004, e.target.value / 1000)));
    $('play').addEventListener('click', () => {
      if (!this.model) return;
      if (this.playing) this.stop(1);
      else this.play(calm.matches ? 24 : 15);
    });
    $('invert').addEventListener('click', () => {
      setGround(this.stage, !document.documentElement.classList.contains('white'));
      if (this.model) this.drawBars();
    });
    addEventListener('resize', () => { if (this.model) this.drawBars(); });
  }

  pick(x, y, reach) {
    return this.city.pick(x, y, this.stage.camera, this.stage.width, this.stage.height, reach);
  }

  hover() {
    const hit = this.pointer ? this.pick(this.pointer.x, this.pointer.y, 4) : null;
    const id = hit?.id ?? null;
    const tip = $('tip');
    tip.classList.toggle('on', Boolean(hit));
    this.stage.canvas.classList.toggle('over', Boolean(hit));
    if (hit) {
      tip.textContent = `${label(hit.repo)}, ${commits(hit.repo.total)}`;
      const x = Math.min(this.pointer.x + 16, innerWidth - tip.offsetWidth - 8);
      const y = Math.max(8, this.pointer.y - 40);
      tip.style.transform = `translate(${x}px, ${y}px)`;
    }
    if (id !== this.hovered) {
      this.hovered = id;
      if (!this.selected) this.city.focus(id);
    }
  }

  /** Keeps the label on the latest commit. Runs after the camera has moved. */
  placeLabel() {
    const { camera, width, height } = this.stage;
    const at = this.city.latestPoint(camera, width, height);
    const tag = $('latest-tag');
    tag.classList.toggle('on', Boolean(at));
    if (at) tag.style.transform = `translate(${at[0].toFixed(1)}px, ${at[1].toFixed(1)}px)`;
  }

  /** While nothing new arrives, the latest buildings light up faintly in turn. */
  echo() {
    if (this.reveal < 1) return;
    const recent = this.city.buildings.filter((b) => b.storeys.at(-1).recent);
    if (recent.length) this.city.heat(recent[Math.floor(Math.random() * recent.length)], 0.35);
  }

  frame(dt, n) {
    if (!this.model) return;
    if (this.playing) {
      this.reveal += dt / this.playing.seconds;
      if (this.reveal >= 1) this.stop(1);
    }
    this.city.uniforms.uReveal.value = this.reveal >= 1 ? 1.1 : this.reveal;
    this.city.markLatest(this.reveal);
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

/** Black or white ground. The choice is remembered in this browser. */
function setGround(stage, white) {
  document.documentElement.classList.toggle('white', white);
  $('invert').textContent = white ? 'Black ground' : 'White ground';
  const style = getComputedStyle(document.documentElement);
  const color = (name) => style.getPropertyValue(name).trim();
  stage.setColors({ ink: color('--ink'), blue: color('--blue'), ground: color('--ground'), latest: color('--latest') });
  document.querySelector('meta[name=theme-color]').content = color('--ground');
  try {
    localStorage.setItem('ground', white ? 'white' : 'black');
  } catch { /* private browsing */ }
}

function rememberedGround() {
  try {
    return localStorage.getItem('ground') === 'white';
  } catch {
    return false;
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
  setGround(stage, rememberedGround());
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
    page.placeLabel();
    stage.adapt(ms);
  });
}

start();
