import './style.css';
import { TimingSession, type HitEvent, type SessionConfig } from './engine';
import { CloudSync, mergeHistories, type SyncState } from './cloud/sync';
import {
  addHistoryEntry,
  compareKey,
  makeHistoryEntry,
  MAX_HISTORY,
  sameSettings,
  type HistoryEntry,
} from './history';
import { groupKey, personalBests, sessionGroups, tempoLadder } from './progress';
import { dominantKind, loadOffsets, type AppliedOffset, type InputOffsets } from './calibration';
import { formatAppliedOffset, formatClock } from './format';
import { attachSpacebar, attachTapButton, INPUT_KINDS, type InputKind } from './input';
import { buildClickPlan, FADE_MEASURES, Metronome, RETURN_MEASURES, returnMeasureFor } from './metronome';
import {
  COUNT_IN_OPTIONS,
  LENGTH_OPTIONS,
  loadCountIn,
  loadDropOut,
  loadLength,
  loadVoice,
  measuresForSeconds,
  saveCountIn,
  saveDropOut,
  saveLength,
  saveVoice,
} from './prefs';
import { isVoiceId, VOICES } from './sounds';
import { ALL_INPUTS, MidiHitSource, type MidiStatus } from './midi';
import { clearHistory, loadConfig, loadHistory, readKey, saveConfig, saveHistory, writeKey } from './storage';
import { CalibrationPanel } from './ui/calibrationPanel';
import { ConfigForm } from './ui/configForm';
import { el } from './ui/dom';
import { renderHistory } from './ui/historyTable';
import { renderBests, renderLadder } from './ui/progressViews';
import { LiveView, type LiveCounts } from './ui/live';
import { renderHistoryResults, renderResults } from './ui/results';

// ---------- Layout ----------

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');

const midiMessage = el('p', { class: 'midi-message' });
const midiSelect = el('select', { 'aria-label': 'MIDI input' });
midiSelect.disabled = true;
const armButton = el('button', { type: 'button', class: 'primary' }, 'Arm');
const stopButton = el('button', { type: 'button', class: 'danger' }, 'Stop');
const metronomeToggle = el('input', { type: 'checkbox' });
const countInSelect = el('select', { 'aria-label': 'Count-in' });
countInSelect.append(
  ...COUNT_IN_OPTIONS.map((n) =>
    el('option', { value: String(n) }, n === 0 ? 'Off' : `${n} measure${n === 1 ? '' : 's'}`),
  ),
);
countInSelect.value = String(loadCountIn());
const soundSelect = el('select', { 'aria-label': 'Metronome sound' });
soundSelect.append(...VOICES.map((v) => el('option', { value: v.id }, v.label)));
soundSelect.value = loadVoice();
const calibrateButton = el('button', { type: 'button' }, 'Calibrate…');
const tapButton = el('button', { type: 'button', class: 'tap' }, 'TAP');
const live = new LiveView();
const resultsSection = el('section', { class: 'card', hidden: '' });
const lengthSelect = el('select', { 'aria-label': 'Session length' });
lengthSelect.append(...LENGTH_OPTIONS.map((o) => el('option', { value: String(o.seconds) }, o.label)));
lengthSelect.value = String(loadLength());
const dropOutToggle = el('input', { type: 'checkbox' });
dropOutToggle.checked = loadDropOut();
const historyBody = el('div');
const clearHistoryButton = el('button', { type: 'button', class: 'ghost' }, 'Clear history');
/** 'all', 'same' (current settings), or a pattern + tempo group key. */
const showSelect = el('select', { 'aria-label': 'Sessions to show' });
const bestsBody = el('div');
const ladderBody = el('div');
const LADDER_KEY = 'metro-practice.ladder-threshold.v1';
const ladderThreshold = el('input', { type: 'number', min: '50', max: '100', step: '1', 'aria-label': 'Perfect % for the tempo ladder' });
ladderThreshold.value = readKey(LADDER_KEY) ?? '90';
const accountStatus = el('span', { class: 'account-status' });
const signInButton = el('button', { type: 'button', class: 'primary' }, 'Sign in with GitHub');
const signOutButton = el('button', { type: 'button', class: 'ghost' }, 'Sign out');
const account = el('div', { class: 'account', hidden: '' }, accountStatus, signInButton, signOutButton);

let config: SessionConfig = loadConfig();
let configError: string | null = null;
const form = new ConfigForm(config, (next, error) => {
  config = next;
  configError = error;
  if (!error) saveConfig(next);
  updateControls();
  if (showSelect.value === 'same') showHistory();
});

let offsets: InputOffsets = loadOffsets();
const calibration = new CalibrationPanel(offsets, {
  startAudio,
  onOffsetsChange: (next) => {
    offsets = next;
  },
  onRunningChange: () => updateControls(),
});

app.append(
  el(
    'header',
    {},
    el(
      'div',
      {},
      el('h1', {}, 'Metro Practice'),
      el(
        'p',
        { class: 'tagline' },
        'Play the pattern after the count-in (with count-in off, your first hit sets the grid). ' +
          'Stop playing to finish, or set a Length to play for a fixed time.',
      ),
    ),
    account,
  ),
  el(
    'section',
    { class: 'card input-strip' },
    el('h2', {}, 'Input'),
    el('label', { class: 'field inline' }, el('span', {}, 'MIDI input'), midiSelect),
    midiMessage,
    el('p', { class: 'hint' }, 'Keyboard: Space to hit, or the TAP pad.'),
    calibrateButton,
  ),
  calibration.element,
  el(
    'div',
    { class: 'workspace' },
    el(
      'section',
      { class: 'card session' },
      el('h2', {}, 'Session'),
      el('div', { class: 'row controls' }, armButton, stopButton),
      el(
        'div',
        { class: 'row session-options' },
        el('label', { class: 'check' }, metronomeToggle, ' Metronome'),
        el('label', { class: 'field inline' }, el('span', {}, 'Count-in'), countInSelect),
        el('label', { class: 'field inline' }, el('span', {}, 'Sound'), soundSelect),
        el('label', { class: 'field inline' }, el('span', {}, 'Length'), lengthSelect),
        el(
          'label',
          { class: 'check', title: `Clicks thin out, stop at halfway, and come back for the last ${RETURN_MEASURES} measures.` },
          dropOutToggle,
          ' Fade out metronome at halfway',
        ),
      ),
      live.element,
      tapButton,
    ),
    el('section', { class: 'card pattern' }, el('h2', {}, 'Pattern & settings'), form.element),
  ),
  resultsSection,
  el(
    'section',
    { class: 'card progress-card' },
    el('h2', {}, 'Personal bests'),
    el('p', { class: 'hint' }, 'Per pattern and tempo, from completed sessions of at least 16 notes.'),
    bestsBody,
    el(
      'div',
      { class: 'row spread ladder-head' },
      el('h2', {}, 'Tempo ladder'),
      el('label', { class: 'field inline' }, el('span', {}, 'Perfect at least'), ladderThreshold, el('span', {}, '%')),
    ),
    ladderBody,
  ),
  el(
    'section',
    { class: 'card' },
    el('div', { class: 'row spread' }, el('h2', {}, 'Progress history'), clearHistoryButton),
    el('label', { class: 'field inline compare' }, el('span', {}, 'Show'), showSelect),
    historyBody,
  ),
);

// ---------- History ----------

let history: HistoryEntry[] = loadHistory();

const sync = new CloudSync(showSyncState, (cloud) => {
  history = mergeHistories(cloud, history);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
});

function showSyncState(s: SyncState): void {
  account.hidden = s.status === 'off';
  signInButton.hidden = s.userName !== null && s.status !== 'error';
  signOutButton.hidden = s.userName === null;
  const waiting = s.pending ? `${s.pending} session${s.pending === 1 ? '' : 's'} waiting to upload` : '';
  const name = s.userName ?? '';
  accountStatus.textContent =
    s.status === 'signed-out'
      ? waiting
        ? `${waiting}. Sign in to save them to your account.`
        : 'Sign in to keep your sessions in your account.'
      : s.status === 'syncing'
        ? `${name} · Syncing…`
        : s.status === 'synced'
          ? `${name} · All sessions saved to your account`
          : s.status === 'offline'
            ? `${name} · Offline${waiting ? ` — ${waiting}` : ''}`
            : `${name ? `${name} · ` : ''}${s.message ?? ''}`;
}
showSyncState(sync.current);
signInButton.addEventListener('click', () => {
  sync.signIn().catch((err: unknown) => alert(`Sign-in failed: ${err instanceof Error ? err.message : String(err)}`));
});
signOutButton.addEventListener('click', () => void sync.signOut());
void sync.start();

/** Fixed session length in measures for the Length select at `cfg`'s tempo; undefined = until I stop. */
function lengthMeasuresFor(cfg: SessionConfig): number | undefined {
  const seconds = Number(lengthSelect.value);
  return seconds === 0 ? undefined : measuresForSeconds(seconds, (cfg.beatsPerMeasure * 60000) / cfg.bpm);
}

/** Rebuilds the Show options (all, current settings, each pattern + tempo), keeping the selection. */
function updateShowOptions(): void {
  const selected = showSelect.value || 'all';
  const groups = sessionGroups(history);
  showSelect.replaceChildren(
    el('option', { value: 'all' }, 'All sessions'),
    el('option', { value: 'same' }, 'Same settings as current'),
    ...groups.map((g) => el('option', { value: g.key }, `${g.key} (${g.sessions})`)),
  );
  showSelect.value = selected === 'all' || selected === 'same' || groups.some((g) => g.key === selected) ? selected : 'all';
}

/** Opens a saved session's results, fetching its per-hit data from the account when this browser lacks it. */
async function openSession(entry: HistoryEntry): Promise<void> {
  resultsSection.hidden = false;
  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (entry.trace || !entry.id || !sync.signedIn) {
    resultsSection.replaceChildren(renderHistoryResults(entry));
    return;
  }
  resultsSection.replaceChildren(el('p', { class: 'hint' }, 'Loading session…'));
  const full = await sync.fetchSession(entry.id);
  resultsSection.replaceChildren(renderHistoryResults(full ?? entry));
}

function showProgress(): void {
  const threshold = Math.min(100, Math.max(50, ladderThreshold.valueAsNumber || 90));
  bestsBody.replaceChildren(
    renderBests(personalBests(history), (key) => {
      showSelect.value = key;
      showHistory();
      historyBody.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }),
  );
  ladderBody.replaceChildren(renderLadder(tempoLadder(history, threshold), threshold));
}

/** History table and progress chart for the chosen sessions, plus bests and the tempo ladder. */
function showHistory(): void {
  updateShowOptions();
  showProgress();
  const show = showSelect.value;
  let shown = history;
  if (show === 'same') {
    const key = compareKey({ ...config, lengthMeasures: lengthMeasuresFor(config) });
    shown = history.filter((e) => sameSettings(e, key));
  } else if (show !== 'all') {
    shown = history.filter((e) => groupKey(e) === show);
  }
  historyBody.replaceChildren(
    history.length > 0 && shown.length === 0
      ? el('p', { class: 'hint' }, 'No saved sessions with the current BPM, pattern and length yet.')
      : renderHistory(shown, (entry) => void openSession(entry)),
  );
}
showHistory();
ladderThreshold.addEventListener('change', () => {
  writeKey(LADDER_KEY, ladderThreshold.value);
  showProgress();
});
clearHistoryButton.addEventListener('click', () => {
  if (history.length === 0 && sync.current.pending === 0) return;
  const question = sync.signedIn
    ? 'Delete all sessions from your account and this browser? This cannot be undone.'
    : 'Delete all sessions saved in this browser?';
  if (!confirm(question)) return;
  sync
    .deleteAll()
    .then(() => {
      history = [];
      clearHistory();
      showHistory();
    })
    .catch((err: unknown) => alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`));
});

// ---------- Session state ----------

let session: TimingSession | null = null;
let sessionConfig: SessionConfig | null = null;
let counts: LiveCounts = { perfect: 0, early: 0, late: 0, extra: 0, missed: 0 };
/** Offsets fixed at Arm: what this session subtracts from its hits, shown and saved with it. */
let sessionOffsets: InputOffsets = offsets;
/** Input kind of every hit the session accepted. */
let sessionKinds: InputKind[] = [];
/** Length label chosen at Arm (fixed-length sessions only), e.g. "2 min". */
let sessionLengthLabel: string | null = null;
/** Session measure from which the metronome drops out, or null without drop-out. */
let sessionDrop: number | null = null;
let rafId: number | null = null;
let audioCtx: AudioContext | null = null;
let metronome: Metronome | null = null;
/**
 * Beat grid of the click track: beat 0 at `start` (the count-in start, or the grid
 * origin without count-in). The first `countInBeats` beats always click.
 */
let clickGrid: { start: number; beatMs: number; beatsPerMeasure: number; countInBeats: number } | null = null;
let countingIn = false;
/** Set while Arm waits for audio to start; Stop clears it to cancel that Arm. */
let pendingArm: object | null = null;

/** Delay between Arm and the first count-in click. */
const COUNT_IN_LEAD_MS = 300;

function updateControls(): void {
  const active = session !== null || pendingArm !== null;
  armButton.disabled = active || configError !== null || calibration.running;
  stopButton.disabled = !active;
  countInSelect.disabled = active;
  lengthSelect.disabled = active;
  dropOutToggle.disabled = active || lengthSelect.value === '0' || !metronomeToggle.checked;
  form.setDisabled(active);
  calibration.setBlocked(active);
  tapButton.classList.toggle('armed', session !== null);
}

/**
 * Creates/resumes audio; call synchronously inside a user gesture. Resolves to the
 * metronome once its clock runs, or null if audio is unavailable or doesn't start.
 */
async function startAudio(): Promise<Metronome | null> {
  try {
    audioCtx ??= new AudioContext();
    metronome ??= new Metronome(audioCtx);
  } catch {
    audioCtx = null;
    metronome = null;
    return null;
  }
  if (isVoiceId(soundSelect.value)) metronome.voice = soundSelect.value;
  return (await metronome.resume()) ? metronome : null;
}

/** Live offset text: for the input just played (`kind`), or every saved offset before any hit. */
function showSessionOffset(kind: InputKind | null): void {
  const kinds = kind ? [kind] : INPUT_KINDS.filter((k) => sessionOffsets[k] !== 0);
  const texts = kinds.map((k) => formatAppliedOffset({ kind: k, offsetMs: sessionOffsets[k] }));
  live.setOffset(texts.length === 0 ? 'none' : texts.join(' · '));
}

/**
 * (Re)starts clicks for the current grid: count-in always, the rest only with Metronome
 * checked, dropping out at the session's drop measure if it has one.
 */
function syncClicks(): void {
  if (!session || !clickGrid || !metronome) return;
  const g = clickGrid;
  const plan = buildClickPlan({
    countInBeats: g.countInBeats,
    beatsPerMeasure: g.beatsPerMeasure,
    metronome: metronomeToggle.checked,
    lengthMeasures: sessionConfig?.lengthMeasures ?? null,
    dropMeasure: sessionDrop,
  });
  metronome.start(g.start, g.beatMs, g.beatsPerMeasure, plan);
}

/** Drop-out notice for 0-based session measure `measure` (null before the origin). */
function dropNotice(measure: number | null): string | null {
  if (sessionDrop === null || measure === null || !metronomeToggle.checked) return null;
  const left = sessionDrop - measure;
  if (left > FADE_MEASURES) return null;
  if (left > 0) return `Metronome fading — off in ${left} measure${left === 1 ? '' : 's'}`;
  const length = sessionConfig?.lengthMeasures;
  const back = length === undefined ? null : returnMeasureFor(length, sessionDrop);
  return back !== null && measure >= back ? 'Click is back — are you still with it?' : 'Metronome off — keep time';
}

const playingStatus = (): string =>
  sessionConfig?.lengthMeasures === undefined
    ? 'Playing… stop playing to finish.'
    : 'Playing… the session ends by itself after the set length.';

async function arm(): Promise<void> {
  if (session || pendingArm || configError || calibration.running) return;
  // Arm is a user gesture: the only safe moment to create/resume audio.
  const audio = startAudio();
  const token = {};
  pendingArm = token;
  resultsSection.hidden = true;
  live.reset('Starting audio…');
  updateControls();
  const clicks = await audio;
  if (pendingArm !== token) return; // stopped while audio was starting
  pendingArm = null;
  // The audio clock runs now, so the grid fixed from here lines up with the clicks.
  const base = form.value;
  const lengthMeasures = lengthMeasuresFor(base);
  sessionConfig = lengthMeasures === undefined ? base : { ...base, lengthMeasures };
  session = new TimingSession(sessionConfig);
  counts = { perfect: 0, early: 0, late: 0, extra: 0, missed: 0 };
  sessionOffsets = offsets;
  sessionKinds = [];
  const lengthOption = LENGTH_OPTIONS.find((o) => String(o.seconds) === lengthSelect.value);
  sessionLengthLabel = lengthMeasures === undefined ? null : (lengthOption?.label ?? null);
  sessionDrop =
    lengthMeasures !== undefined && dropOutToggle.checked && metronomeToggle.checked
      ? Math.floor(lengthMeasures / 2)
      : null;
  const lengthText =
    lengthMeasures === undefined || !lengthOption
      ? ''
      : ` Length ${formatClock(lengthOption.seconds * 1000)} ≈ ${lengthMeasures} measure${lengthMeasures === 1 ? '' : 's'}` +
        `${sessionDrop === null ? '' : `, metronome fades out by measure ${sessionDrop + 1}`}.`;
  const countIn = Number(countInSelect.value);
  const beats = sessionConfig.beatsPerMeasure;
  const noAudio = clicks ? '' : 'Audio couldn’t start, so there are no clicks. ';
  if (countIn > 0) {
    const start = performance.now() + COUNT_IN_LEAD_MS;
    session.start(start + countIn * session.measureMs);
    clickGrid = { start, beatMs: session.measureMs / beats, beatsPerMeasure: beats, countInBeats: countIn * beats };
    countingIn = true;
    live.reset(`${noAudio}Count-in (${countIn} measure${countIn === 1 ? '' : 's'})… start playing after it.${lengthText}`);
    live.setCountIn(-1, beats);
    syncClicks();
  } else {
    clickGrid = null;
    countingIn = false;
    live.reset(`${noAudio}Waiting for first hit…${lengthText}`);
  }
  // Full length until the grid starts (count-in Off: the countdown starts at the first hit).
  live.setCountdown(lengthMeasures === undefined ? null : lengthMeasures * session.measureMs);
  showSessionOffset(null);
  updateControls();
  rafId = requestAnimationFrame(frame);
}

/** Stop button: ends the session, or cancels an Arm still waiting for audio. */
function stop(): void {
  if (!pendingArm) {
    finish(true);
    return;
  }
  pendingArm = null;
  live.reset('Disarmed. Press Arm to begin.');
  updateControls();
}

function finish(endedEarly: boolean): void {
  if (!session || !sessionConfig) return;
  if (rafId !== null) cancelAnimationFrame(rafId);
  rafId = null;
  metronome?.stop();
  clickGrid = null;
  countingIn = false;
  form.setPlayhead(null);
  live.clearPopups();
  const started = session.started;
  const summary = session.summary();
  const cfg = sessionConfig;
  const kind = dominantKind(sessionKinds);
  const dropout =
    sessionDrop === null || cfg?.lengthMeasures === undefined
      ? null
      : { dropMeasure: sessionDrop, returnMeasure: returnMeasureFor(cfg.lengthMeasures, sessionDrop) };
  const lengthLabel = sessionLengthLabel;
  session = null;
  sessionConfig = null;
  sessionDrop = null;
  sessionLengthLabel = null;
  updateControls();

  // Nothing was played (disarmed before the first hit, or a count-in session left silent).
  if (summary.totalExpected === 0 || !kind) {
    live.reset(started ? 'No hits recorded. Press Arm to try again.' : 'Disarmed. Press Arm to begin.');
    return;
  }
  const applied: AppliedOffset = { kind, offsetMs: sessionOffsets[kind] };
  live.setStatus(endedEarly ? 'Stopped.' : 'Finished.');
  resultsSection.replaceChildren(renderResults(summary, endedEarly, cfg, applied, dropout));
  resultsSection.hidden = false;
  const extras = {
    ...(lengthLabel === null ? {} : { lengthLabel }),
    ...(dropout === null ? {} : { dropMeasure: dropout.dropMeasure }),
    ...(dropout?.returnMeasure == null ? {} : { returnMeasure: dropout.returnMeasure }),
  };
  const entry = makeHistoryEntry(cfg, summary, new Date(), endedEarly, applied, extras);
  // Signed in, the list holds the whole account; only the copy in this browser is capped.
  history = addHistoryEntry(history, entry, sync.signedIn ? Infinity : MAX_HISTORY);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
  sync.queue(entry);
}

function frame(): void {
  rafId = requestAnimationFrame(frame);
  if (!session?.started || !sessionConfig) return;
  const now = performance.now();
  if (session.isFinished(now)) {
    finish(false);
    return;
  }
  const sinceOrigin = now - (session.gridOrigin as number);
  if (countingIn && sinceOrigin < 0 && clickGrid) {
    const beat = Math.floor((now - clickGrid.start) / clickGrid.beatMs);
    live.setCountIn(beat < 0 ? -1 : beat % clickGrid.beatsPerMeasure, clickGrid.beatsPerMeasure);
  } else if (countingIn) {
    countingIn = false;
    live.setCountIn(null, 0);
    live.setStatus(playingStatus());
  }
  const elapsed = Math.max(0, sinceOrigin);
  const measure = sinceOrigin < 0 ? null : Math.floor(elapsed / session.measureMs);
  const total = sessionConfig.lengthMeasures ?? null;
  // The last note's match window reaches past the final bar line: keep showing the last measure.
  live.setMeasure(measure === null ? null : total === null ? measure + 1 : Math.min(measure + 1, total), total);
  const end = session.endTime;
  live.setCountdown(end === null ? null : end - Math.max(now, session.gridOrigin as number));
  live.setNotice(dropNotice(measure));
  form.setPlayhead(sinceOrigin < 0 ? null : Math.floor((elapsed % session.measureMs) / session.stepMs));
  const missed = session.missedSoFar(now);
  if (missed > counts.missed) live.showMiss();
  counts.missed = missed;
  live.setCounts(counts);
}

function handleHit(rawTimeMs: number, kind: InputKind, velocity?: number): void {
  tapButton.classList.remove('flash');
  void tapButton.offsetWidth; // restart the flash animation
  tapButton.classList.add('flash');
  if (calibration.running) {
    calibration.hit(rawTimeMs, kind);
    return;
  }
  // Remove the calibrated input latency/habit offset for this kind of input.
  const timeMs = rawTimeMs - sessionOffsets[kind];
  if (!session || (session.started && session.isFinished(timeMs))) return;
  const wasStarted = session.started;
  const event: HitEvent | null = session.hit(timeMs, velocity);
  if (!event) return; // e.g. a stray hit during the count-in
  sessionKinds.push(kind);
  showSessionOffset(kind);
  counts[event.result]++;
  live.showHit(event, sessionConfig?.accents?.[event.step] === true);
  live.setCounts(counts);
  if (!wasStarted && sessionConfig) {
    live.setStatus(playingStatus());
    const beats = sessionConfig.beatsPerMeasure;
    clickGrid = {
      start: session.gridOrigin as number,
      beatMs: session.measureMs / beats,
      beatsPerMeasure: beats,
      countInBeats: 0,
    };
    syncClicks();
  }
}

armButton.addEventListener('click', () => void arm());
stopButton.addEventListener('click', stop);
metronomeToggle.addEventListener('change', () => {
  syncClicks();
  updateControls();
});
lengthSelect.addEventListener('change', () => {
  saveLength(Number(lengthSelect.value));
  updateControls();
  if (showSelect.value === 'same') showHistory();
});
dropOutToggle.addEventListener('change', () => saveDropOut(dropOutToggle.checked));
showSelect.addEventListener('change', showHistory);
countInSelect.addEventListener('change', () => saveCountIn(Number(countInSelect.value)));
soundSelect.addEventListener('change', () => {
  if (!isVoiceId(soundSelect.value)) return;
  saveVoice(soundSelect.value);
  void startAudio().then((m) => m?.preview());
});
calibrateButton.addEventListener('click', () => calibration.open());

// ---------- Inputs ----------

attachSpacebar(handleHit);
attachTapButton(tapButton, handleHit);

function showMidiStatus(status: MidiStatus): void {
  switch (status.kind) {
    case 'pending':
      midiMessage.textContent = 'Requesting MIDI access…';
      return;
    case 'unsupported':
      midiMessage.textContent =
        'Web MIDI is not supported in this browser (e.g. Safari, Firefox). Use Chrome or Edge for drums — Space and TAP still work.';
      midiMessage.className = 'midi-message warn';
      return;
    case 'denied':
      midiMessage.textContent = `MIDI access was denied (${status.message}). Space and TAP still work.`;
      midiMessage.className = 'midi-message warn';
      return;
    case 'ready': {
      const previous = midiSelect.value || ALL_INPUTS;
      midiSelect.replaceChildren(
        el('option', { value: ALL_INPUTS }, 'All inputs'),
        ...status.inputs.map((i) => el('option', { value: i.id }, i.name)),
      );
      const keep = status.inputs.some((i) => i.id === previous) ? previous : ALL_INPUTS;
      midiSelect.value = keep;
      midi.select(keep);
      midiSelect.disabled = false;
      midiMessage.className = 'midi-message';
      midiMessage.textContent =
        status.inputs.length === 0
          ? 'No MIDI inputs connected. Plug in your kit — it will appear here.'
          : `${status.inputs.length} MIDI input${status.inputs.length === 1 ? '' : 's'} connected.`;
      return;
    }
  }
}

const midi = new MidiHitSource(handleHit, showMidiStatus);
midiSelect.addEventListener('change', () => midi.select(midiSelect.value));
void midi.init();

form.emit();
