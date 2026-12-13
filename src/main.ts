import './style.css';
import { KitSession, type HitEvent, type SessionConfig, type Voice } from './engine';
import { compareKick, traceFromSummary } from './analysis';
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
import { describePattern } from './notation/describe';
import { dominantKind, loadOffsets, type AppliedOffset, type InputOffsets } from './calibration';
import { formatAppliedOffset, formatClock } from './format';
import { attachKeyboard, attachTapButton, INPUT_KINDS, type InputKind } from './input';
import { buildClickPlan, FADE_MEASURES, Metronome, RETURN_MEASURES, returnMeasureFor } from './metronome';
import {
  COUNT_IN_OPTIONS,
  LENGTH_OPTIONS,
  loadCountIn,
  DEFAULT_PAD_NOTES,
  loadDropOut,
  loadPadNotes,
  loadLength,
  loadMetronome,
  loadVoice,
  measuresForSeconds,
  saveCountIn,
  saveDropOut,
  savePadNotes,
  saveLength,
  saveMetronome,
  saveVoice,
  type LearnedPad,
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
import { renderHistoryResults, renderResultSummary } from './ui/results';
import { PlanEditor } from './ui/planEditor';
import { PlanRunner } from './ui/planRunner';
import { PlanStore } from './planStore';
import type { SetupSnapshot } from './plans';

// ---------- Controls ----------

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');

/** Static inline icons (decorative). */
function icon(markup: string): HTMLSpanElement {
  const span = el('span', { class: 'icon', 'aria-hidden': 'true' });
  span.innerHTML = markup;
  return span;
}
const LOGO_SVG =
  '<svg viewBox="0 0 32 32" width="30" height="30"><path d="M10 28 15 4h2l5 24Z" fill="currentColor" opacity=".25"/>' +
  '<path d="M7 28h18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>' +
  '<path d="M16 24 22.5 8" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/>' +
  '<circle cx="21" cy="12" r="2.6" fill="var(--accent)"/></svg>';
const GEAR_SVG =
  '<svg viewBox="0 0 20 20" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linejoin="round" d="M8.6 2h2.8l.4 2.2 1.6.9 2.1-.8 1.4 2.4-1.7 1.5v1.6l1.7 1.5-1.4 2.4-2.1-.8-1.6.9-.4 2.2H8.6' +
  'l-.4-2.2-1.6-.9-2.1.8-1.4-2.4 1.7-1.5V8.2L3.1 6.7l1.4-2.4 2.1.8 1.6-.9Z"/>' +
  '<circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const CLOSE_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round"/></svg>';

function closeButton(label: string): HTMLButtonElement {
  const button = el('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label });
  button.append(icon(CLOSE_SVG));
  return button;
}

// Input (MIDI) setup
const midiMessage = el('p', { class: 'midi-message' });
const midiSelect = el('select', { 'aria-label': 'MIDI input' });
midiSelect.disabled = true;
/** MIDI note numbers per learnable pad: learned, or the defaults (General MIDI and common e-kit notes). */
const padNotes: Record<LearnedPad, number[]> = { hihat: loadPadNotes('hihat'), kick: loadPadNotes('kick') };
const PAD_NAME: Record<LearnedPad, string> = { hihat: 'Hi-hat', kick: 'Kick pedal' };
const padNoteText: Record<LearnedPad, HTMLSpanElement> = {
  hihat: el('span', { class: 'pad-note' }),
  kick: el('span', { class: 'pad-note' }),
};
const learnButtons: Record<LearnedPad, HTMLButtonElement> = {
  hihat: el('button', { type: 'button' }, 'Learn'),
  kick: el('button', { type: 'button' }, 'Learn'),
};
const padValue = el('strong', {}, '');
const padLabel = el('span', {}, 'Hit a pad or tap here');
const inputPad = el('div', { class: 'input-pad', 'aria-live': 'polite' }, padValue, padLabel);

// Session options (Set up)
const metronomeToggle = el('input', { type: 'checkbox' });
metronomeToggle.checked = loadMetronome();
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
const lengthSelect = el('select', { 'aria-label': 'Session length' });
lengthSelect.append(...LENGTH_OPTIONS.map((o) => el('option', { value: String(o.seconds) }, o.label)));
lengthSelect.value = String(loadLength());
const dropOutToggle = el('input', { type: 'checkbox' });
dropOutToggle.checked = loadDropOut();

// Play
const playButton = el('button', { type: 'button', class: 'play-button primary' }, 'Start');
const setupSummary = el('p', { class: 'setup-summary' });
const playError = el('p', { class: 'form-error' });
const tapButton = el('button', { type: 'button', class: 'tap' }, 'TAP');
const hihatPad = el('button', { type: 'button', class: 'tap side-pad', hidden: '' }, 'HI-HAT');
const kickPad = el('button', { type: 'button', class: 'tap side-pad', hidden: '' }, 'KICK');
const playKeys = el('p', { class: 'hint play-keys' });
const live = new LiveView();
const playResult = el('section', { class: 'play-result', hidden: '' });

// Progress
const resultsBody = el('div');
const resultsSection = el('section', { class: 'card session-detail', hidden: '' });
const historyBody = el('div');
/** 'all', 'same' (current settings), or a pattern + tempo group key. */
const showSelect = el('select', { 'aria-label': 'Sessions to show' });
const bestsBody = el('div');
const ladderBody = el('div');
const LADDER_KEY = 'metro-practice.ladder-threshold.v1';
const ladderThreshold = el('input', { type: 'number', min: '50', max: '100', step: '1', 'aria-label': 'Perfect % for the tempo ladder' });
ladderThreshold.value = readKey(LADDER_KEY) ?? '90';

// Settings
const accountStatus = el('p', { class: 'account-status' });
const signInButton = el('button', { type: 'button', class: 'primary' }, 'Sign in with GitHub');
const signOutButton = el('button', { type: 'button' }, 'Sign out');
const inputSummary = el('p', { class: 'hint' });
const deleteAllButton = el('button', { type: 'button', class: 'danger' }, 'Delete all sessions');

let config: SessionConfig = loadConfig();
let configError: string | null = null;
const form = new ConfigForm(config, (next, error) => {
  config = next;
  configError = error;
  if (!error) saveConfig(next);
  updateControls();
  updateSetupSummary();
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

// ---------- Layout ----------

type TabId = 'setup' | 'play' | 'progress';
const TAB_KEY = 'metro-practice.tab.v1';
const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'setup', label: 'Set up' },
  { id: 'play', label: 'Play' },
  { id: 'progress', label: 'Progress' },
];
const tabList = el('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
const tabButtons = new Map<TabId, HTMLButtonElement>();
const panels = new Map<TabId, HTMLElement>();
for (const { id, label } of TABS) {
  const button = el('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}` }, label);
  button.addEventListener('click', () => showTab(id));
  tabButtons.set(id, button);
  tabList.append(button);
}
tabList.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  const i = TABS.findIndex((t) => t.id === currentTab);
  const next = TABS[(i + (ev.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
  showTab(next);
  tabButtons.get(next)?.focus();
});

const settingsButton = el('button', { type: 'button', class: 'settings-button' }, icon(GEAR_SVG), el('span', {}, 'Settings'));

const heroDone = el('button', { type: 'button', class: 'primary' }, 'Done');
const heroClose = closeButton('Close input setup');
const hero = el(
  'section',
  { class: 'hero', 'aria-labelledby': 'hero-title' },
  el(
    'div',
    { class: 'hero-text' },
    el('h2', { id: 'hero-title' }, 'Connect your kit'),
    el(
      'p',
      {},
      'Plug in your e-kit or practice pad over USB, choose it here, and hit a pad to check it comes through. ' +
        'No kit? The Space bar and the TAP pad work too.',
    ),
    el('label', { class: 'field' }, el('span', {}, 'MIDI input'), midiSelect),
    midiMessage,
    ...(['hihat', 'kick'] as const).map((pad) => el('div', { class: 'row pad-learn' }, padNoteText[pad], learnButtons[pad])),
    el('div', { class: 'row' }, heroDone),
  ),
  inputPad,
  heroClose,
);

const settingsDialog = el('dialog', { class: 'settings', 'aria-labelledby': 'settings-title' });
const showHeroButton = el('button', { type: 'button' }, 'Open input setup');
const settingsClose = closeButton('Close settings');
const accountSection = el(
  'section',
  {},
  el('h3', {}, 'Account'),
  accountStatus,
  el('div', { class: 'row' }, signInButton, signOutButton),
);
settingsDialog.append(
  el(
    'div',
    { class: 'settings-body' },
    el('div', { class: 'settings-head' }, el('h2', { id: 'settings-title' }, 'Settings'), settingsClose),
    accountSection,
    el('section', {}, el('h3', {}, 'Input'), inputSummary, el('div', { class: 'row' }, showHeroButton)),
    el('section', {}, el('h3', {}, 'Latency calibration'), calibration.element),
    el(
      'section',
      {},
      el('h3', {}, 'Your data'),
      el('p', { class: 'hint' }, 'Remove every saved session. To remove one, use its delete button in Progress.'),
      el('div', { class: 'row' }, deleteAllButton),
    ),
  ),
);

const goPlayButton = el('button', { type: 'button', class: 'primary' }, 'Go play →');
/** Holds the lesson plan card once the plan store (which needs cloud sync) exists. */
const planSlot = el('div', { class: 'plan-slot' });

/** The whole practice setup: form fields, both pattern lines and the session options. */
function currentSetup(): SetupSnapshot {
  return {
    ...form.setup,
    lengthSeconds: Number(lengthSelect.value),
    countIn: Number(countInSelect.value),
    metronome: metronomeToggle.checked,
    voice: isVoiceId(soundSelect.value) ? soundSelect.value : 'click',
    dropOut: dropOutToggle.checked,
  };
}

/** Puts a whole setup (e.g. a lesson plan step) into Set up, saving it like manual edits. */
function loadSetup(s: SetupSnapshot): void {
  lengthSelect.value = String(s.lengthSeconds);
  saveLength(s.lengthSeconds);
  countInSelect.value = String(s.countIn);
  saveCountIn(s.countIn);
  metronomeToggle.checked = s.metronome;
  saveMetronome(s.metronome);
  soundSelect.value = s.voice;
  saveVoice(s.voice);
  dropOutToggle.checked = s.dropOut;
  saveDropOut(s.dropOut);
  form.apply(s);
}

const runner = new PlanRunner({
  currentSetup,
  loadSetup,
  startSession: () => {
    if (configError !== null || calibration.running || session || pendingArm) return false;
    void arm();
    return true;
  },
  showSummary: (summary) => {
    playResult.replaceChildren(summary);
    playResult.hidden = false;
  },
  onChange: () => updateControls(),
});
const editSetupButton = el('button', { type: 'button', class: 'ghost' }, 'Change');
const closeResultsButton = closeButton('Close session');
resultsSection.append(closeResultsButton, resultsBody);

const panel = (id: TabId, ...children: HTMLElement[]): HTMLElement => {
  const node = el('div', { class: `panel panel-${id}`, role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}` }, ...children);
  panels.set(id, node);
  return node;
};

app.append(
  el(
    'header',
    { class: 'topbar' },
    el('div', { class: 'brand' }, icon(LOGO_SVG), el('span', {}, 'Drum Practice')),
    tabList,
    settingsButton,
  ),
  hero,
  panel(
    'setup',
    form.error,
    el(
      'div',
      { class: 'setup-grid' },
      el('section', { class: 'card setup-pattern' }, el('h2', {}, 'Pattern'), form.editor),
      el(
        'div',
        { class: 'setup-side' },
        el('section', { class: 'card' }, el('h2', {}, 'Tempo & timing'), form.fields),
        el(
          'section',
          { class: 'card' },
          el('h2', {}, 'Metronome & length'),
          el('label', { class: 'check' }, metronomeToggle, ' Click along while I play'),
          el(
            'div',
            { class: 'fields' },
            el('label', { class: 'field' }, el('span', {}, 'Sound'), soundSelect),
            el('label', { class: 'field' }, el('span', {}, 'Count-in'), countInSelect),
            el('label', { class: 'field wide' }, el('span', {}, 'Length'), lengthSelect),
          ),
          el(
            'label',
            { class: 'check', title: `Clicks thin out, stop at halfway, and come back for the last ${RETURN_MEASURES} measures.` },
            dropOutToggle,
            ' Fade the metronome out at halfway',
          ),
          el(
            'p',
            { class: 'hint' },
            'With count-in off, your first hit sets the grid. Fading needs the metronome on and a fixed length.',
          ),
        ),
      ),
    ),
    planSlot,
    el('div', { class: 'setup-footer' }, goPlayButton),
  ),
  panel(
    'play',
    runner.element,
    el('div', { class: 'play-head' }, setupSummary, editSetupButton),
    form.preview,
    playError,
    el('div', { class: 'play-actions' }, playButton),
    playResult,
    el('section', { class: 'play-live' }, live.element),
    el('div', { class: 'pads' }, hihatPad, tapButton, kickPad),
    playKeys,
  ),
  panel(
    'progress',
    resultsSection,
    el(
      'section',
      { class: 'card' },
      el('div', { class: 'row spread' }, el('h2', {}, 'History'), el('label', { class: 'field inline' }, el('span', {}, 'Show'), showSelect)),
      historyBody,
    ),
    el(
      'div',
      { class: 'progress-grid' },
      el(
        'section',
        { class: 'card' },
        el('h2', {}, 'Personal bests'),
        el('p', { class: 'hint' }, 'Per pattern and tempo, from completed sessions of at least 16 notes.'),
        bestsBody,
      ),
      el(
        'section',
        { class: 'card' },
        el(
          'div',
          { class: 'row spread' },
          el('h2', {}, 'Tempo ladder'),
          el('label', { class: 'field inline' }, el('span', {}, 'Perfect at least'), ladderThreshold, el('span', {}, '%')),
        ),
        ladderBody,
      ),
    ),
  ),
  settingsDialog,
);

// ---------- Tabs, hero, settings ----------

const storedTab = readKey(TAB_KEY);
let currentTab: TabId = TABS.some((t) => t.id === storedTab) ? (storedTab as TabId) : 'setup';

function showTab(id: TabId): void {
  currentTab = id;
  writeKey(TAB_KEY, id);
  for (const [tab, button] of tabButtons) {
    button.setAttribute('aria-selected', String(tab === id));
    button.tabIndex = tab === id ? 0 : -1;
  }
  for (const [tab, node] of panels) node.hidden = tab !== id;
}
showTab(currentTab);

function hideHero(): void {
  hero.hidden = true;
  cancelPadLearn();
}
heroDone.addEventListener('click', hideHero);
heroClose.addEventListener('click', hideHero);

let padTimer: number | undefined;
/** Lights the input-setup pad for a hit, with its velocity for MIDI. */
function showInputTest(kind: InputKind, voice: Voice, velocity?: number): void {
  padValue.textContent = kind === 'midi' ? String(velocity ?? '') : { snare: '␣', hihat: 'H', kick: 'K' }[voice];
  const what = { snare: 'Snare', hihat: 'Hi-hat', kick: 'Kick' }[voice];
  padLabel.textContent = kind === 'midi' ? `${what} · velocity` : `${what} · keyboard`;
  inputPad.classList.remove('hit');
  void inputPad.offsetWidth; // restart the pulse
  inputPad.classList.add('hit', 'heard');
  window.clearTimeout(padTimer);
  padTimer = window.setTimeout(() => inputPad.classList.remove('heard'), 1500);
}

settingsButton.addEventListener('click', () => settingsDialog.showModal());
settingsClose.addEventListener('click', () => settingsDialog.close());
// A click on the backdrop lands on the dialog itself, outside its body.
settingsDialog.addEventListener('click', (ev) => {
  if (ev.target === settingsDialog) settingsDialog.close();
});
settingsDialog.addEventListener('close', () => calibration.reset());
showHeroButton.addEventListener('click', () => {
  settingsDialog.close();
  hero.hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
goPlayButton.addEventListener('click', () => showTab('play'));
editSetupButton.addEventListener('click', () => showTab('setup'));

/** One-line description of what Start will play. */
function updateSetupSummary(): void {
  const length = LENGTH_OPTIONS.find((o) => String(o.seconds) === lengthSelect.value);
  const countIn = Number(countInSelect.value);
  const fades = metronomeToggle.checked && dropOutToggle.checked && lengthSelect.value !== '0';
  const hasHihat = config.hihatSteps !== undefined;
  const hasKick = config.kickSteps !== undefined;
  hihatPad.hidden = !hasHihat;
  kickPad.hidden = !hasKick;
  const keys = ['Space for the snare', ...(hasHihat ? ['H for the hi-hat'] : []), ...(hasKick ? ['K for the kick'] : [])];
  playKeys.textContent =
    keys.length === 1
      ? 'Hit your kit, press Space, or tap the pad.'
      : `Hit your kit, or press ${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}, or tap the pads.`;
  const parts = [
    `${config.bpm} BPM`,
    `${config.beatsPerMeasure}/4${hasHihat ? ' + hi-hat' : ''}${hasKick ? ' + kick' : ''}`,
    length && length.seconds !== 0 ? length.label : 'until you stop',
    countIn === 0 ? 'no count-in' : `${countIn}-bar count-in`,
    metronomeToggle.checked
      ? `${soundSelect.selectedOptions[0]?.textContent ?? ''} metronome${fades ? ', fades at halfway' : ''}`
      : 'no metronome',
  ];
  setupSummary.replaceChildren(el('strong', {}, parts[0]), ...parts.slice(1).map((p) => ` · ${p}`));
}

// ---------- History ----------

let history: HistoryEntry[] = loadHistory();
/** Session shown in the Progress detail card, if any. */
let openEntry: HistoryEntry | null = null;
/** Session that just ended, opened by the Play scorecard's "Full analysis". */
let lastEntry: HistoryEntry | null = null;

const sync = new CloudSync(showSyncState, (cloud) => {
  history = mergeHistories(cloud, history);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
  void planStore.refresh();
});
const planStore = new PlanStore(sync, () => planEditor.render());
const planEditor = new PlanEditor(planStore, {
  currentSetup,
  loadSetup,
  startPlan: (plan) => {
    showTab('play');
    runner.start(plan);
  },
});
planSlot.append(planEditor.element);

function showSyncState(s: SyncState): void {
  accountSection.hidden = s.status === 'off';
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
    ...groups.map((g) =>
      el('option', { value: g.key }, `${describePattern(g.pattern).join(' · ')} @ ${g.bpm} BPM (${g.sessions})`),
    ),
  );
  showSelect.value = selected === 'all' || selected === 'same' || groups.some((g) => g.key === selected) ? selected : 'all';
}

const sameEntry = (a: HistoryEntry, b: HistoryEntry): boolean => (a.id ? a.id === b.id : a === b);

/** Opens a saved session's results, fetching its per-hit data from the account when this browser lacks it. */
async function openSession(entry: HistoryEntry): Promise<void> {
  openEntry = entry;
  resultsSection.hidden = false;
  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (entry.trace || !entry.id || !sync.signedIn) {
    resultsBody.replaceChildren(renderHistoryResults(entry));
    return;
  }
  resultsBody.replaceChildren(el('p', { class: 'hint' }, 'Loading session…'));
  const full = await sync.fetchSession(entry.id);
  if (openEntry === entry) resultsBody.replaceChildren(renderHistoryResults(full ?? entry));
}

function closeSession(): void {
  openEntry = null;
  resultsSection.hidden = true;
  resultsBody.replaceChildren();
}
closeResultsButton.addEventListener('click', closeSession);

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Deletes one session from this browser and, when signed in, from the account. */
function deleteSession(entry: HistoryEntry): void {
  const where = sync.signedIn ? 'your account and this browser' : 'this browser';
  if (!confirm(`Delete the session from ${dateTime.format(new Date(entry.date))}? It is removed from ${where}.`)) return;
  (entry.id ? sync.deleteSession(entry.id) : Promise.resolve())
    .then(() => {
      history = history.filter((e) => !sameEntry(e, entry));
      saveHistory(history.slice(0, MAX_HISTORY));
      if (openEntry && sameEntry(openEntry, entry)) closeSession();
      if (lastEntry && sameEntry(lastEntry, entry)) {
        lastEntry = null;
        playResult.hidden = true;
      }
      showHistory();
    })
    .catch((err: unknown) => alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`));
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
      : renderHistory(shown, (entry) => void openSession(entry), deleteSession),
  );
}
showHistory();
ladderThreshold.addEventListener('change', () => {
  writeKey(LADDER_KEY, ladderThreshold.value);
  showProgress();
});
deleteAllButton.addEventListener('click', () => {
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
      closeSession();
      lastEntry = null;
      playResult.hidden = true;
      showHistory();
    })
    .catch((err: unknown) => alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`));
});

// ---------- Session state ----------

let session: KitSession | null = null;
let sessionConfig: SessionConfig | null = null;
let counts: LiveCounts = { perfect: 0, early: 0, late: 0, extra: 0, missed: 0 };
/** Offsets fixed at Start: what this session subtracts from its hits, shown and saved with it. */
let sessionOffsets: InputOffsets = offsets;
/** Input kind of every hit the session accepted. */
let sessionKinds: InputKind[] = [];
/** Length label chosen at Start (fixed-length sessions only), e.g. "2 min". */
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
/** Set while Start waits for audio to start; Stop clears it to cancel that Start. */
let pendingArm: object | null = null;

/** Delay between Start and the first count-in click. */
const COUNT_IN_LEAD_MS = 300;

function updateControls(): void {
  const active = session !== null || pendingArm !== null;
  // A lesson plan owns the setup from its start to its end.
  const locked = active || runner.active;
  playButton.textContent = active ? 'Stop' : runner.waiting ? runner.startLabel : 'Start';
  playButton.classList.toggle('primary', !active);
  playButton.classList.toggle('danger', active);
  playButton.disabled = !active && (configError !== null || calibration.running);
  playError.textContent = configError === null ? '' : `Fix the pattern in Set up first: ${configError}`;
  countInSelect.disabled = locked;
  lengthSelect.disabled = locked;
  dropOutToggle.disabled = locked || lengthSelect.value === '0' || !metronomeToggle.checked;
  form.setDisabled(locked);
  planEditor.setDisabled(locked);
  goPlayButton.disabled = runner.active;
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
  // Start is a user gesture: the only safe moment to create/resume audio.
  const audio = startAudio();
  const token = {};
  pendingArm = token;
  hideHero();
  playResult.hidden = true;
  live.reset('Starting audio…');
  updateControls();
  const clicks = await audio;
  if (pendingArm !== token) return; // stopped while audio was starting
  pendingArm = null;
  // The audio clock runs now, so the grid fixed from here lines up with the clicks.
  const base = form.value;
  const lengthMeasures = lengthMeasuresFor(base);
  sessionConfig = lengthMeasures === undefined ? base : { ...base, lengthMeasures };
  session = new KitSession(sessionConfig);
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

/** Stop button: ends the session, or cancels a Start still waiting for audio. */
function stop(): void {
  if (!pendingArm) {
    finish(true);
    return;
  }
  pendingArm = null;
  live.reset('Stopped. Press Start to begin.');
  updateControls();
  runner.stepFinished(null, true);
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

  // Nothing was played (stopped before the first hit, or a count-in session left silent).
  if (summary.totalExpected === 0 || !kind) {
    live.reset(started ? 'No hits recorded. Press Start to try again.' : 'Stopped. Press Start to begin.');
    runner.stepFinished(null, endedEarly);
    return;
  }
  const applied: AppliedOffset = { kind, offsetMs: sessionOffsets[kind] };
  live.setStatus(endedEarly ? 'Stopped.' : 'Finished.');
  const extras = {
    ...(lengthLabel === null ? {} : { lengthLabel }),
    ...(dropout === null ? {} : { dropMeasure: dropout.dropMeasure }),
    ...(dropout?.returnMeasure == null ? {} : { returnMeasure: dropout.returnMeasure }),
    ...(runner.tag === null ? {} : { plan: runner.tag }),
  };
  const entry = makeHistoryEntry(cfg, summary, new Date(), endedEarly, applied, extras);
  lastEntry = entry;
  const fullAnalysis = el('button', { type: 'button' }, 'Full analysis →');
  fullAnalysis.addEventListener('click', () => {
    showTab('progress');
    void openSession(entry);
  });
  const kick = compareKick(traceFromSummary(summary, cfg));
  playResult.replaceChildren(renderResultSummary(summary, endedEarly, kick), el('div', { class: 'row' }, fullAnalysis));
  playResult.hidden = false;
  // Signed in, the list holds the whole account; only the copy in this browser is capped.
  history = addHistoryEntry(history, entry, sync.signedIn ? Infinity : MAX_HISTORY);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
  sync.queue(entry);
  runner.stepFinished(entry, endedEarly);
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

function handleHit(rawTimeMs: number, kind: InputKind, voice: Voice, velocity?: number): void {
  tapButton.classList.remove('flash');
  void tapButton.offsetWidth; // restart the flash animation
  tapButton.classList.add('flash');
  if (!hero.hidden) showInputTest(kind, voice, velocity);
  if (calibration.running) {
    calibration.hit(rawTimeMs, kind);
    return;
  }
  // Remove the calibrated input latency/habit offset for this kind of input.
  const timeMs = rawTimeMs - sessionOffsets[kind];
  if (!session || (session.started && session.isFinished(timeMs))) return;
  const wasStarted = session.started;
  const event: HitEvent | null = session.hit(timeMs, voice, velocity);
  if (!event) return; // e.g. a stray hit during the count-in
  sessionKinds.push(kind);
  showSessionOffset(kind);
  counts[event.result]++;
  live.showHit(event, event.voice === undefined && sessionConfig?.accents?.[event.step] === true);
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

playButton.addEventListener('click', () => {
  if (session || pendingArm) stop();
  else if (runner.waiting) runner.startNow();
  else void arm();
});
metronomeToggle.addEventListener('change', () => {
  saveMetronome(metronomeToggle.checked);
  syncClicks();
  updateControls();
  updateSetupSummary();
});
lengthSelect.addEventListener('change', () => {
  saveLength(Number(lengthSelect.value));
  updateControls();
  updateSetupSummary();
  if (showSelect.value === 'same') showHistory();
});
dropOutToggle.addEventListener('change', () => {
  saveDropOut(dropOutToggle.checked);
  updateSetupSummary();
});
showSelect.addEventListener('change', showHistory);
countInSelect.addEventListener('change', () => {
  saveCountIn(Number(countInSelect.value));
  updateSetupSummary();
});
soundSelect.addEventListener('change', () => {
  if (!isVoiceId(soundSelect.value)) return;
  saveVoice(soundSelect.value);
  updateSetupSummary();
  void startAudio().then((m) => m?.preview());
});

// ---------- Inputs ----------

attachKeyboard(handleHit);
attachTapButton(tapButton, handleHit);
attachTapButton(hihatPad, handleHit, 'hihat');
attachTapButton(kickPad, handleHit, 'kick');
attachTapButton(calibration.tapButton, handleHit);
attachTapButton(inputPad, handleHit);

function setMidiMessage(text: string, warn = false): void {
  midiMessage.textContent = text;
  midiMessage.classList.toggle('warn', warn);
  inputSummary.textContent = text;
}

function showMidiStatus(status: MidiStatus): void {
  switch (status.kind) {
    case 'pending':
      setMidiMessage('Looking for MIDI devices…');
      return;
    case 'unsupported':
      setMidiMessage(
        'This browser has no Web MIDI (e.g. Safari, Firefox). Use Chrome or Edge for your kit — Space and TAP still work.',
        true,
      );
      return;
    case 'denied':
      setMidiMessage(`MIDI access was denied (${status.message}). Space and TAP still work.`, true);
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
      setMidiMessage(
        status.inputs.length === 0
          ? 'No MIDI devices found. Plug in your kit — it shows up here.'
          : `${status.inputs.length} MIDI device${status.inputs.length === 1 ? '' : 's'} connected: ` +
              status.inputs.map((i) => i.name).join(', '),
      );
      return;
    }
  }
}

const midi = new MidiHitSource(handleHit, showMidiStatus, (note) =>
  padNotes.kick.includes(note) ? 'kick' : padNotes.hihat.includes(note) ? 'hihat' : 'snare',
);

/** The pad whose "Learn" waits for the next MIDI note, or null. */
let learningPad: LearnedPad | null = null;

/** Stops waiting for a pad's note (card closed, session started, or the button clicked again). */
function cancelPadLearn(): void {
  if (learningPad === null) return;
  const pad = learningPad;
  learningPad = null;
  midi.learnNext(null);
  showPadNotes(pad);
}

function showPadNotes(pad: LearnedPad): void {
  const notes = padNotes[pad];
  const defaults = DEFAULT_PAD_NOTES[pad];
  const learned = notes.length !== defaults.length || notes.some((n, i) => n !== defaults[i]);
  padNoteText[pad].textContent = `${PAD_NAME[pad]}: ${learned ? `MIDI note ${notes.join(', ')}` : 'standard notes'}`;
  learnButtons[pad].textContent = `Learn ${pad === 'kick' ? 'kick' : 'hi-hat'} pad`;
}
for (const pad of ['hihat', 'kick'] as const) {
  showPadNotes(pad);
  learnButtons[pad].addEventListener('click', () => {
    const was = learningPad;
    cancelPadLearn();
    if (was === pad) return;
    learningPad = pad;
    learnButtons[pad].textContent = 'Cancel';
    padNoteText[pad].textContent = `Hit your ${pad === 'kick' ? 'kick pedal' : 'hi-hat'}…`;
    midi.learnNext((note) => {
      learningPad = null;
      padNotes[pad] = [note];
      savePadNotes(pad, padNotes[pad]);
      // One note can't be both drums: a note learned for one pad leaves the other's list.
      const other: LearnedPad = pad === 'kick' ? 'hihat' : 'kick';
      if (padNotes[other].includes(note)) {
        padNotes[other] = padNotes[other].filter((n) => n !== note);
        if (padNotes[other].length === 0) padNotes[other] = [...DEFAULT_PAD_NOTES[other]].filter((n) => n !== note);
        savePadNotes(other, padNotes[other]);
        showPadNotes(other);
      }
      showPadNotes(pad);
    });
  });
}
midiSelect.addEventListener('change', () => midi.select(midiSelect.value));
void midi.init();

form.emit();
