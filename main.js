'use strict';
const ppro = require('premierepro');

const POLL_MS = 400;
const MAX_HISTORY = 50;

let running = true;
let baseline = null;
let candidate = '';
let history = [];

const $ = (id) => document.getElementById(id);

const TEXT = {
  en: {
    watching: 'Watching the active sequence', paused: 'Paused', waiting: 'Waiting: ',
    pause: 'Pause', resume: 'Resume', reset: 'Reset',
    read: 'Sequence loaded.', cleared: 'History cleared.', nothing: 'Clips changed, no markers to move.',
    moved: 'Markers moved: ', rejected: 'Premiere rejected the change', noSequence: 'no active sequence',
    undoName: 'Marker Ripple'
  },
  ru: {
    watching: 'Слежу за активной секвенцией', paused: 'На паузе', waiting: 'Ожидание: ',
    pause: 'Пауза', resume: 'Продолжить', reset: 'Сброс',
    read: 'Секвенция прочитана.', cleared: 'История сброшена.', nothing: 'Клипы изменились, двигать нечего.',
    moved: 'Перенесено маркеров: ', rejected: 'Premiere отклонил изменение', noSequence: 'нет активной секвенции',
    undoName: 'Marker Ripple: маркеры'
  }
};

const locale = require('uxp').host.uiLocale || '';
const t = TEXT[locale.startsWith('ru') ? 'ru' : 'en'];

const logLines = [];

function say(text) {
  logLines.unshift(text);
  if (logLines.length > 30) logLines.pop();
  $('log').textContent = logLines.join('\n');
}

async function readClip(item, track) {
  let source;
  try {
    source = (await item.getProjectItem()).getId();
  } catch (e) {
    source = await item.getName();
  }
  const [start, end, inPoint, outPoint] = await Promise.all([
    item.getStartTime(), item.getEndTime(), item.getInPoint(), item.getOutPoint()
  ]);
  let selected = false;
  try { selected = await item.getIsSelected(); } catch (e) {}
  return {
    selected,
    // ID клипа в UXP нет: опознаём по дорожке, источнику и in/out
    key: JSON.stringify([track, String(source), inPoint.ticks, outPoint.ticks]),
    start: Number(start.ticks),
    end: Number(end.ticks)
  };
}

function markerInfo(m) {
  const safe = (fn) => { try { return fn(); } catch (e) { return ''; } };
  const start = Number(m.getStart().ticks);
  const duration = Number(m.getDuration().ticks);
  return {
    look: JSON.stringify([
      duration,
      safe(() => m.getName()),
      safe(() => m.getType()),
      safe(() => m.getComments()),
      safe(() => m.getColorIndex())
    ]),
    start,
    duration
  };
}

async function getContext() {
  const project = await ppro.Project.getActiveProject();
  const sequence = project && await project.getActiveSequence();
  if (!sequence) throw new Error(t.noSequence);
  const markers = await ppro.Markers.getMarkers(sequence);
  return { project, sequence, markers, id: project.guid.toString() + '|' + sequence.guid.toString() };
}

async function snapshot() {
  const ctx = await getContext();
  const type = ppro.Constants.TrackItemType.CLIP;
  const pending = [];

  for (const kind of ['Video', 'Audio']) {
    const count = await ctx.sequence['get' + kind + 'TrackCount']();
    for (let i = 0; i < count; i++) {
      const track = await ctx.sequence['get' + kind + 'Track'](i);
      for (const item of await track.getTrackItems(type, false)) {
        pending.push(readClip(item, kind + i));
      }
    }
  }

  const clips = (await Promise.all(pending)).sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : a.start - b.start);
  const marks = ctx.markers.getMarkers().map(markerInfo).sort((a, b) =>
    a.start - b.start || (a.look < b.look ? -1 : a.look > b.look ? 1 : 0));

  return { seq: ctx.id, clips, marks };
}

const clipSig = (s) => JSON.stringify(s.clips.map((c) => ({ key: c.key, start: c.start, end: c.end })));
const fullSig = (s) => JSON.stringify([s.seq, clipSig(s), s.marks]);
const covers = (c, t) => c.start <= t && t < c.end;

// Сопоставляет старые и новые клипы. Сначала те, что остались на месте,
// чтобы одинаковые копии клипа не перепутались.
function pairClips(a, b) {
  if (a.clips.length !== b.clips.length) return null;
  const free = b.clips.slice();
  const pairs = [];
  const rest = [];

  for (const old of a.clips) {
    const i = free.findIndex((c) => !c.selected && c.key === old.key && c.start === old.start && c.end === old.end);
    if (i >= 0) pairs.push([old, free.splice(i, 1)[0]]);
    else rest.push(old);
  }
  for (const old of rest) {
    const i = free.findIndex((c) => c.key === old.key);
    if (i < 0) return null;
    pairs.push([old, free.splice(i, 1)[0]]);
  }
  return pairs;
}

// Маркеры двигаем только при одинаковом смещении всех передвинутых клипов.
function plan(a, b) {
  const pairs = pairClips(a, b);
  if (!pairs) return [];

  const moved = [];
  const still = [];
  let delta = null;

  for (const [old, now] of pairs) {
    const d = now.start - old.start;
    if (now.end - old.end !== d) return [];
    if (d === 0) { still.push(old); continue; }
    if (delta !== null && delta !== d) return [];
    delta = d;
    moved.push(old);
  }
  if (!moved.length) return [];

  const previous = a.marks.slice();
  const jobs = [];

  for (const m of b.marks) {
    const i = previous.findIndex((p) => p.look === m.look && p.start === m.start);
    if (i < 0) continue;
    previous.splice(i, 1);

    if (!moved.some((c) => covers(c, m.start))) continue;
    if (still.some((c) => covers(c, m.start))) continue;
    if (m.start + delta < 0) continue;

    jobs.push({ look: m.look, from: m.start, to: m.start + delta });
  }
  return jobs;
}

async function moveMarkers(seqId, jobs) {
  const ctx = await getContext();
  if (ctx.id !== seqId) return 0;

  let count = 0;
  let ok = true;

  ctx.project.lockedAccess(() => {
    const free = ctx.markers.getMarkers().slice();
    const found = [];

    for (const job of jobs) {
      const i = free.findIndex((m) => {
        const info = markerInfo(m);
        return info.look === job.look && info.start === job.from;
      });
      if (i >= 0) found.push([free.splice(i, 1)[0], job.to]);
    }
    if (!found.length) return;

    ok = ctx.project.executeTransaction((compound) => {
      for (const [marker, to] of found) {
        compound.addAction(ctx.markers.createMoveMarkerAction(
          marker, ppro.TickTime.createWithTicks(String(to))));
      }
    }, t.undoName);
    count = found.length;
  });

  if (!ok) throw new Error(t.rejected);
  return count;
}

async function handle(s) {
  let before = clipSig(baseline);
  let previousMarks = s.previousMarks;
  const after = clipSig(s);
  baseline = s;

  if (before === after) return; // изменились только маркеры

  // быстрые Ctrl+Z: маркеры и клип откатились раньше, чем мы это заметили
  const reverted = history.find((h) => h.seq === s.seq && h.after === before &&
    h.jobs.every((j) => s.marks.some((m) => m.look === j.look && m.start === j.from)));
  if (reverted) {
    before = reverted.before;
    previousMarks = s.marks;
    if (before === after) return;
  }

  const undone = history.find((h) => h.seq === s.seq && h.before === after && h.after === before);
  const redone = history.find((h) => h.seq === s.seq && h.before === before && h.after === after);

  let jobs;
  if (undone) {
    jobs = undone.jobs.map((j) => ({ look: j.look, from: j.to, to: j.from }));
  } else if (redone) {
    jobs = redone.jobs;
  } else {
    jobs = plan({ clips: JSON.parse(before), marks: previousMarks }, s);
    if (jobs.length) {
      history.push({ seq: s.seq, before, after, jobs });
      if (history.length > MAX_HISTORY) history.shift();
    }
  }

  if (!jobs.length) {
    say(t.nothing);
    return;
  }
  const count = await moveMarkers(s.seq, jobs);
  if (count) say(t.moved + count);
}

async function tick() {
  if (!running) return;
  const s = await snapshot();
  if (!running) return;

  $('status').textContent = t.watching;

  if (!baseline || baseline.seq !== s.seq) {
    baseline = s;
    candidate = '';
    history = [];
    say(t.read);
    return;
  }

  const key = fullSig(s);
  if (key === fullSig(baseline)) { candidate = ''; return; }
  if (key !== candidate) { candidate = key; return; }

  candidate = '';
  s.previousMarks = baseline.marks;
  await handle(s);
}

async function loop() {
  try {
    await tick();
  } catch (e) {
    baseline = null;
    candidate = '';
    $('status').textContent = t.waiting + e.message;
  }
  setTimeout(loop, POLL_MS);
}

$('toggle').addEventListener('click', () => {
  running = !running;
  baseline = null;
  candidate = '';
  $('toggle').textContent = running ? t.pause : t.resume;
  $('status').textContent = running ? t.watching : t.paused;
});

$('reset').addEventListener('click', () => {
  baseline = null;
  candidate = '';
  history = [];
  logLines.length = 0;
  say(t.cleared);
});

$('toggle').textContent = t.pause;
$('reset').textContent = t.reset;
loop();