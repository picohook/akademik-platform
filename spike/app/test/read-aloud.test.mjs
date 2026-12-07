import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_SENTENCE_CHARS, RATES, createReadAloud, detectLanguage, pickVoice, readingLanguageKey, splitSentences, usableLangTag, voiceLanguages, voicesFor, wordAt, wordRanges } from '../public/read-aloud.mjs';
import { createHighlighter, domPoint, isPageNumberText, normalizeBandText, pauseHighlights, spokenWithMap, textFromSpans } from '../public/read-aloud-sources.mjs';

// Read aloud: segmentation, voice choice and the playback controller, against a fake speech engine
// and a fake source. The DOM-bound parts (PDF text layer, EPUB iframes) are covered in
// test/read-aloud-ui.browser.mjs.
//   node --test test/read-aloud.test.mjs

// ---- segmentation ------------------------------------------------------------------------

test('sentences keep exact offsets into the original string', () => {
  const text = 'Birinci cümle burada.  İkinci cümle de burada!\nÜçüncü satır?';
  const parts = splitSentences(text, 'tr');
  assert.equal(parts.length, 3);
  for (const part of parts) assert.equal(text.slice(part.start, part.end).replace(/\s+/g, ' ').trim(), part.text);
});

test('Turkish and English abbreviations and initials do not end a sentence', () => {
  assert.deepEqual(splitSentences('Prof. Dr. Ayşe Yılmaz konuştu. Sonra gitti.', 'tr').map((s) => s.text), ['Prof. Dr. Ayşe Yılmaz konuştu.', 'Sonra gitti.']);
  assert.deepEqual(splitSentences('Kaynaklar, vb. bir sürü kitap içerir. Bitti.', 'tr').map((s) => s.text), ['Kaynaklar, vb. bir sürü kitap içerir.', 'Bitti.']);
  assert.deepEqual(splitSentences('See Fig. 3 for details. Then stop.', 'en').map((s) => s.text), ['See Fig. 3 for details.', 'Then stop.']);
  assert.deepEqual(splitSentences('The work of J. Smith is cited. It matters.', 'en').map((s) => s.text), ['The work of J. Smith is cited.', 'It matters.']);
});

test('a paragraph break is always a sentence break', () => {
  const parts = splitSentences('A heading without a full stop\nThen the first sentence. And the second one.', 'en').map((s) => s.text);
  assert.equal(parts[0], 'A heading without a full stop');
  assert.equal(parts.length, 3);
});

test('a very long sentence is cut at clause breaks, never mid-word, and loses no text', () => {
  const clause = 'bu uzun cümlenin bir parçası olan oldukça ağır bir yan cümle';
  const long = `${Array.from({ length: 9 }, () => clause).join(', ')}.`;
  assert.ok(long.length > MAX_SENTENCE_CHARS * 2);
  const parts = splitSentences(long, 'tr');
  assert.ok(parts.length >= 3);
  for (const part of parts) assert.ok(part.text.length <= MAX_SENTENCE_CHARS + 2, `piece of ${part.text.length}`);
  assert.equal(parts.map((p) => p.text).join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
  for (const part of parts) assert.ok(!/\s$/.test(part.text) && !/^\s/.test(part.text));
});

test('punctuation-only and empty pieces are dropped', () => {
  assert.deepEqual(splitSentences('•\n\n— — —\nReal text here.', 'en').map((s) => s.text), ['Real text here.']);
  assert.deepEqual(splitSentences('', 'en'), []);
  assert.deepEqual(splitSentences(null, 'en'), []);
});

// ---- voices ------------------------------------------------------------------------------

const VOICES = [
  { voiceURI: 'tr-local', name: 'Tolga', lang: 'tr-TR', localService: true, default: false },
  { voiceURI: 'tr-natural', name: 'Microsoft Emel Online (Natural) - Turkish', lang: 'tr-TR', localService: false },
  { voiceURI: 'tr-unknown', name: 'Natural but unclassified', lang: 'tr-TR' },
  { voiceURI: 'en-1', name: 'Samantha', lang: 'en-US', localService: true, default: true },
  { voiceURI: 'en-underscore', name: 'Android English', lang: 'en_GB', localService: true },
];

test('voices are matched by base language, including the Android underscore form', () => {
  assert.deepEqual(voicesFor(VOICES, 'tr').map((v) => v.voiceURI).sort(), ['tr-local', 'tr-natural', 'tr-unknown']);
  assert.deepEqual(voicesFor(VOICES, 'en').map((v) => v.voiceURI).sort(), ['en-1', 'en-underscore']);
  assert.deepEqual(voicesFor(VOICES, 'de'), []);
});

test('automatic selection uses a local voice and never a remote or unclassified name', () => {
  assert.equal(pickVoice(VOICES, 'tr', '').voiceURI, 'tr-local');
  assert.equal(pickVoice(VOICES, 'tr', 'tr-local').voiceURI, 'tr-local');
  assert.equal(pickVoice(VOICES, 'tr', 'en-1').voiceURI, 'tr-local', 'a remembered voice of another language is ignored');
  assert.equal(pickVoice(VOICES, 'de', ''), null);
  assert.equal(pickVoice([], 'tr', ''), null);
  assert.equal(pickVoice([VOICES[1], VOICES[2]], 'tr', ''), null, 'remote and unknown voices are not automatic');
  assert.equal(pickVoice([VOICES[2]], 'tr', ''), null, 'localService undefined is not local');
});

test('a remote voice is usable only when the caller explicitly allows that voice', () => {
  assert.equal(pickVoice(VOICES, 'tr', 'tr-natural', { allowRemote: (v) => v.voiceURI === 'tr-natural' }).voiceURI, 'tr-natural');
  assert.equal(pickVoice(VOICES, 'tr', 'tr-natural').voiceURI, 'tr-local', 'preference alone is not consent');
  assert.equal(pickVoice([VOICES[1]], 'tr', 'tr-natural', { allowRemote: (v) => v.voiceURI === 'other' }), null, 'a different remote voice is not allowed');
});

test('with only remote voices, speech is not started and no_voice is reported', async () => {
  const speech = fakeSpeech([VOICES[1]]);
  const player = createReadAloud({ speech, source: fakeSource([['A.']], { lang: 'tr' }) });
  await player.start(); await settle();
  assert.equal(speech.spoken.length, 0, 'speechSynthesis is never asked to use its default voice');
  assert.equal(player.state().error, 'no_voice');
});

test('a remembered remote voice is not consent: the local voice is used instead', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({
    speech, source: fakeSource([['Merhaba.']], { lang: 'tr' }), initial: { voiceURI: 'tr-natural' },
  });
  await player.start(); await settle();
  assert.equal(speech.spoken[0].options.voice.voiceURI, 'tr-local');
});

test('an explicitly allowed remote voice is used, and consent is scoped to that voice', async () => {
  const voices = [...VOICES, { voiceURI: 'tr-natural-2', name: 'Another online voice', lang: 'tr-TR', localService: false }];
  const speech = fakeSpeech(voices);
  const allowed = new Set(['tr-natural']);
  const player = createReadAloud({
    speech, source: fakeSource([['Merhaba.']], { lang: 'tr' }), initial: { voiceURI: 'tr-natural' },
    allowRemote: (voice) => allowed.has(voice.voiceURI),
  });
  await player.start(); await settle();
  assert.equal(speech.spoken[0].options.voice.voiceURI, 'tr-natural');
  player.setVoice('tr-natural-2'); await settle();
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-local', 'the second remote voice was not approved');
});

test('choosing a voice without restart keeps the sentence and applies from the next one', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({
    speech, source: fakeSource([['Birinci cümle.', 'İkinci cümle.']], { lang: 'tr' }), initial: { voiceURI: 'tr-local' },
    allowRemote: () => true,
  });
  await player.start(); await settle();
  assert.equal(speech.spoken.length, 1);
  assert.equal(speech.spoken[0].options.voice.voiceURI, 'tr-local');
  player.setVoice('tr-natural', { restart: false }); await settle();
  assert.equal(speech.spoken.length, 1, 'the sentence being read was not started over');
  assert.equal(speech.spoken[0].cancelled, false, 'the sentence being read was not cancelled');
  speech.end(0); await settle();
  assert.equal(speech.spoken.length, 2);
  assert.equal(speech.spoken[1].text, 'İkinci cümle.');
  assert.equal(speech.spoken[1].options.voice.voiceURI, 'tr-natural', 'the next sentence uses the new voice');
});

test('stepping to the next or previous sentence after a voice change uses the new voice', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({
    speech, source: fakeSource([['Birinci cümle.', 'İkinci cümle.', 'Üçüncü cümle.']], { lang: 'tr' }), initial: { voiceURI: 'tr-local' },
    allowRemote: () => true,
  });
  await player.start(); await settle();
  player.setVoice('tr-natural', { restart: false }); await settle();
  await player.next(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'İkinci cümle.');
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-natural', 'next uses the new voice');
  await player.prev(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'Birinci cümle.');
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-natural', 'previous uses the new voice');
});

test('setVoice still restarts the sentence by default (consent withdrawn must stop an online voice at once)', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({
    speech, source: fakeSource([['Birinci cümle.', 'İkinci cümle.']], { lang: 'tr' }), initial: { voiceURI: 'tr-local' },
    allowRemote: () => true,
  });
  await player.start(); await settle();
  player.setVoice('tr-natural'); await settle();
  assert.equal(speech.spoken[0].cancelled, true);
  assert.equal(speech.spoken.at(-1).text, 'Birinci cümle.');
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-natural');
});

test('withdrawing consent blocks that remote voice but keeps the local fallback', async () => {
  const speech = fakeSpeech();
  let allowed = true;
  const player = createReadAloud({
    speech, source: fakeSource([['Merhaba.']], { lang: 'tr' }), initial: { voiceURI: 'tr-natural' },
    allowRemote: () => allowed,
  });
  await player.start(); await settle();
  assert.equal(speech.spoken[0].options.voice.voiceURI, 'tr-natural');
  allowed = false;
  player.setVoice('tr-natural'); await settle();
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-local', 'withdrawn consent falls back to local');
});

test('localService undefined is not treated as local by the controller', async () => {
  const speech = fakeSpeech([VOICES[2]]);
  const player = createReadAloud({ speech, source: fakeSource([['A.']], { lang: 'tr' }) });
  await player.start(); await settle();
  assert.equal(speech.spoken.length, 0);
  assert.equal(player.state().error, 'no_voice');
});

test('when the selected local voice disappears the next sentence uses another local voice only', async () => {
  const local2 = { voiceURI: 'tr-local-2', name: 'Zzz second device voice', lang: 'tr-TR', localService: true };
  const speech = fakeSpeech([VOICES[0], local2, VOICES[1]]);
  const player = createReadAloud({ speech, source: fakeSource([['One.', 'Two.']], { lang: 'tr' }) });
  await player.start(); await settle();
  assert.equal(speech.spoken[0].options.voice.voiceURI, 'tr-local');
  speech.voices = [local2, VOICES[1]];
  speech.finish(); await settle();
  assert.deepEqual(speech.spoken.map((s) => s.options.voice.voiceURI), ['tr-local', 'tr-local-2']);
});

test('a language change and an error fallback never select an unapproved remote voice', async () => {
  const speech = fakeSpeech([VOICES[0]]);
  const source = fakeSource([['One.', 'Two.']], { lang: 'tr' });
  const player = createReadAloud({ speech, source });
  await player.start(); await settle();
  assert.equal(speech.spoken.length, 1);
  source.lang = () => 'de'; // no German voice is available
  speech.fail(0); await settle();
  assert.equal(speech.spoken.length, 1, 'no default/remote voice is started after the error');
  assert.equal(player.state().error, 'no_voice');
  speech.voices = [VOICES[1]]; // only an unapproved remote Turkish voice now exists
  source.lang = () => 'tr';
  player.setVoice('tr-natural'); await settle();
  assert.equal(speech.spoken.length, 1, 'a remote voice without consent is not started');
});

// ---- controller --------------------------------------------------------------------------

// A fake engine that completes an utterance only when the test says so.
function fakeSpeech(voices = VOICES) {
  const spoken = [];
  const engine = {
    spoken,
    voices: [...voices],
    cancelled: 0,
    getVoices: () => engine.voices,
    speak(text, options, handlers) {
      const record = { text, options, handlers, cancelled: false };
      spoken.push(record);
      return { cancel: () => { record.cancelled = true; engine.cancelled += 1; } };
    },
    finish(i = spoken.length - 1) { spoken[i].handlers.onstart?.(); spoken[i].handlers.onend?.(); },
    begin(i = spoken.length - 1) { spoken[i].handlers.onstart?.(); },
    boundary(i, charIndex, name = 'word') { spoken[i].handlers.onboundary?.({ name, charIndex }); },
    end(i = spoken.length - 1) { spoken[i].handlers.onend?.(); },
    fail(i = spoken.length - 1, code = 'synthesis-failed') { spoken[i].handlers.onerror?.(code); },
  };
  return engine;
}

function fakeSource(segments, { lang = 'en' } = {}) {
  const log = [];
  const makeSegment = (texts, label, startIndex, endIndex) => ({
    label, startIndex, endIndex,
    units: texts.map((text, i) => ({
      text,
      activate() { log.push(`on:${label}:${i}`); },
      deactivate() { log.push(`off:${label}:${i}`); },
      word(range) { log.push(range ? `word:${text.slice(range.start, range.end)}` : 'word:none'); },
    })),
  });
  let cursor = 0;
  return {
    log,
    lang: () => lang,
    async start(origin) { cursor = 0; log.push(`start:${origin.type}`); return makeSegment(segments[0], 'S0', origin.startIndex, origin.endIndex); },
    async next() { cursor += 1; log.push(`next:${cursor}`); return segments[cursor] ? makeSegment(segments[cursor], `S${cursor}`) : null; },
    dispose() { log.push('dispose'); },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() { for (let i = 0; i < 6; i += 1) await tick(); }

function manualTimers() {
  const timers = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => { id += 1; timers.set(id, { fn, ms }); return id; },
    clearTimer: (handle) => timers.delete(handle),
    fire(match) { for (const [key, timer] of [...timers]) if (!match || match(timer)) { timers.delete(key); timer.fn(); } },
    pending: () => [...timers.values()],
    fireByDelay(limit = Infinity) {
      for (;;) {
        const next = [...timers].filter(([, t]) => t.ms <= limit).sort((a, b) => a[1].ms - b[1].ms)[0];
        if (!next) return;
        timers.delete(next[0]);
        next[1].fn();
      }
    },
  };
}

test('it reads every sentence in order, crosses into the next segment, and stops at the end', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['One.', 'Two.'], ['Three.']]);
  const states = [];
  const player = createReadAloud({ speech, source, onChange: (s) => states.push(s.status) });
  await player.start({ type: 'view' });
  await settle();
  assert.deepEqual(speech.spoken.map((s) => s.text), ['One.']);
  speech.finish(); await settle();
  speech.finish(); await settle();
  speech.finish(); await settle();
  assert.deepEqual(speech.spoken.map((s) => s.text), ['One.', 'Two.', 'Three.']);
  assert.equal(player.state().status, 'idle');
  assert.equal(player.state().finished, true);
  // exactly one sentence is highlighted at any moment: every `on` is followed by its `off` before the next `on`
  let open = 0;
  for (const entry of source.log) {
    if (entry.startsWith('on:')) { open += 1; assert.equal(open, 1, 'two sentences highlighted at once'); }
    if (entry.startsWith('off:')) open -= 1;
  }
  assert.equal(open, 0, 'the last highlight was removed');
});

test('the engine receives language, rate and the best voice', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['Merhaba dünya.']], { lang: 'tr' }), initial: { rate: 1.5 } });
  await player.start();
  await settle();
  const options = speech.spoken[0].options;
  assert.equal(options.lang, 'tr');
  assert.equal(options.rate, 1.5);
  assert.equal(options.voice.voiceURI, 'tr-local');
});

test('start can begin in the middle of a segment (reading from a selection)', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['A.', 'B.', 'C.']]);
  const player = createReadAloud({ speech, source });
  await player.start({ type: 'selection', text: 'B', startIndex: 1 });
  await settle();
  assert.equal(speech.spoken[0].text, 'B.');
});

test('reading a selection stops after the sentence that holds its end, and does not go on to the next page', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['A.', 'B.', 'C.', 'D.'], ['E.']]);
  const player = createReadAloud({ speech, source });
  await player.start({ type: 'selection', text: 'B C', startIndex: 1, endIndex: 2 });
  await settle();
  for (let i = 0; i < 4; i += 1) { speech.finish(); await settle(); }
  assert.deepEqual(speech.spoken.map((s) => s.text), ['B.', 'C.']);
  assert.equal(player.state().status, 'idle');
  assert.equal(source.log.some((line) => line.startsWith('next:')), false, 'the next page is not asked for');
});

test('reading the view, with no selection, still runs on to the following page', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['A.'], ['B.']]);
  const player = createReadAloud({ speech, source });
  await player.start({ type: 'view' });
  await settle();
  for (let i = 0; i < 4; i += 1) { speech.finish(); await settle(); }
  assert.deepEqual(speech.spoken.map((s) => s.text), ['A.', 'B.']);
});

test('pause cancels speech and resume repeats the SAME sentence, not the next', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['One.', 'Two.']]) });
  await player.start(); await settle();
  player.pause(); await settle();
  assert.equal(player.state().status, 'paused');
  assert.equal(speech.spoken[0].cancelled, true);
  speech.finish(0); await settle(); // a late event from the cancelled utterance must change nothing
  assert.equal(speech.spoken.length, 1);
  player.resume(); await settle();
  assert.deepEqual(speech.spoken.map((s) => s.text), ['One.', 'One.']);
  assert.equal(player.state().status, 'playing');
});

test('toggle plays, pauses and resumes', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['One.']]) });
  player.toggle(); await settle();
  assert.equal(player.state().status, 'playing');
  player.toggle(); await settle();
  assert.equal(player.state().status, 'paused');
  player.toggle(); await settle();
  assert.equal(player.state().status, 'playing');
});

test('next and prev move one sentence; prev at the start stays at the start', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.', 'C.']]) });
  await player.start(); await settle();
  await player.next(); await settle();
  await player.next(); await settle();
  assert.deepEqual(speech.spoken.map((s) => s.text), ['A.', 'B.', 'C.']);
  await player.prev(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'B.');
  await player.prev(); await player.prev(); await player.prev(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'A.');
  assert.equal(player.state().index, 0);
});

test('next while paused moves the marker but stays paused', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.']]) });
  await player.start(); await settle();
  player.pause();
  await player.next(); await settle();
  assert.equal(player.state().status, 'paused');
  assert.equal(player.state().index, 1);
  assert.equal(speech.spoken.length, 1, 'nothing is spoken while paused');
  player.resume(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'B.');
});

test('next at the end of a segment fetches the following one', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['A.'], ['Next page.']]);
  const player = createReadAloud({ speech, source });
  await player.start(); await settle();
  await player.next(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'Next page.');
  assert.ok(source.log.includes('next:1'));
});

test('changing the rate restarts the current sentence at the new speed, once', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['One.', 'Two.']]) });
  await player.start(); await settle();
  player.setRate(2); await settle();
  assert.equal(speech.spoken.length, 2);
  assert.deepEqual(speech.spoken.map((s) => [s.text, s.options.rate]), [['One.', 1], ['One.', 2]]);
  player.setRate(2); await settle();
  assert.equal(speech.spoken.length, 2, 'the same rate does nothing');
  player.setRate(3); await settle();
  assert.equal(speech.spoken.length, 2, 'a rate outside the offered list is ignored');
  assert.deepEqual([...RATES], [0.75, 1, 1.25, 1.5, 2]);
});

test('changing the voice restarts the sentence with that voice', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['Merhaba.']], { lang: 'tr' }) });
  await player.start(); await settle();
  player.setVoice('tr-local'); await settle();
  assert.equal(speech.spoken.at(-1).options.voice.voiceURI, 'tr-local');
});

test('stop silences, removes the highlight and ignores late engine events', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['One.', 'Two.']]);
  const player = createReadAloud({ speech, source });
  await player.start(); await settle();
  player.stop(); await settle();
  assert.equal(player.state().status, 'idle');
  assert.equal(speech.spoken[0].cancelled, true);
  assert.ok(source.log.includes('off:S0:0'));
  speech.finish(0); await settle();
  assert.equal(speech.spoken.length, 1, 'a late `end` from the old utterance must not start the next sentence');
});

test('a source with no text ends quietly with a reason, and starting twice does not double-speak', async () => {
  const speech = fakeSpeech();
  const empty = { lang: () => 'en', start: async () => ({ units: [] }), next: async () => null };
  const player = createReadAloud({ speech, source: empty });
  assert.equal(await player.start(), false);
  assert.equal(player.state().error, 'no_text');
  const player2 = createReadAloud({ speech, source: fakeSource([['A.']]) });
  await Promise.all([player2.start(), player2.start()]);
  await settle();
  assert.equal(speech.spoken.filter((s) => s.text === 'A.').length, 1, 'only the latest start speaks');
});

test('an utterance error skips that sentence; three in a row stop with an error', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.', 'C.', 'D.', 'E.', 'F.']]) });
  await player.start(); await settle();
  speech.fail(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'B.', 'one failure: skipped');
  speech.finish(); await settle();
  assert.equal(speech.spoken.at(-1).text, 'C.');
  speech.fail(); await settle();
  speech.fail(); await settle();
  speech.fail(); await settle();
  assert.equal(player.state().status, 'paused');
  assert.equal(player.state().error, 'speech_failed');
});

test('our own cancellation is not counted as a failure', async () => {
  const speech = fakeSpeech();
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.']]) });
  await player.start(); await settle();
  for (let i = 0; i < 5; i += 1) speech.fail(0, 'interrupted');
  speech.fail(0, 'canceled');
  await settle();
  assert.equal(player.state().status, 'playing');
  assert.equal(player.state().error, '');
});

test('an engine that never answers is retried once, then reported (no endless silent run)', async () => {
  const speech = fakeSpeech();
  const timers = manualTimers();
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.']]), setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  await player.start(); await settle();
  timers.fire(); await settle();
  assert.equal(speech.spoken.length, 2, 'retried the same sentence');
  assert.equal(speech.spoken[1].text, 'A.');
  timers.fire(); await settle();
  assert.equal(player.state().status, 'paused');
  assert.equal(player.state().error, 'speech_stalled');
});

test('the sleep timer lets the current sentence finish, then stops', async () => {
  const speech = fakeSpeech();
  const timers = manualTimers();
  let clock = 1_000;
  const player = createReadAloud({ speech, source: fakeSource([['A.', 'B.', 'C.']]), setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => clock });
  await player.start(); await settle();
  player.setSleep(15);
  assert.equal(player.state().sleepAt, clock + 15 * 60_000);
  timers.fire((t) => t.ms === 15 * 60_000); await settle();
  assert.equal(player.state().status, 'playing', 'still finishing the sentence');
  speech.finish(); await settle();
  assert.equal(player.state().status, 'idle');
  assert.equal(speech.spoken.length, 1, 'no further sentence is started');
  player.setSleep(0);
  assert.equal(player.state().sleepAt, 0);
});

test('dispose stops and releases the source', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['A.']]);
  const player = createReadAloud({ speech, source });
  await player.start(); await settle();
  player.dispose();
  assert.equal(player.state().status, 'idle');
  assert.ok(source.log.includes('dispose'));
});

// ---- page furniture ----------------------------------------------------------------------

test('page numbers on their own are recognised, sentences and years in text are not', () => {
  for (const yes of ['12', ' 12 ', '- 12 -', '— 12 —', 'Page 12', 'page 12', 'Sayfa 12', 's. 12', 'p. 3', '12 / 300', '12 of 300', 'xiv', 'IV']) assert.equal(isPageNumberText(yes), true, yes);
  for (const no of ['', 'Chapter 12', '1999 was a good year', 'Table 3', 'Fig. 2', 'Introduction', 'A very long running header that is plainly not a page number at all']) assert.equal(isPageNumberText(no), false, no);
});

test('the same running title on different pages compares equal, different titles do not', () => {
  assert.equal(normalizeBandText('Annual Review 2026 - 12'), normalizeBandText('Annual Review 2026 - 13'));
  assert.equal(normalizeBandText('  Annual   Review '), 'annual review');
  assert.notEqual(normalizeBandText('Chapter One'), normalizeBandText('Chapter Two'));
  assert.equal(normalizeBandText(''), '');
  assert.equal(normalizeBandText('•'), '');
  assert.equal(normalizeBandText('x'.repeat(101)), '', 'a long text is a sentence, not furniture');
  assert.equal(normalizeBandText('12'), '#', 'a bare page number is just "#"');
});

// ---- following words ---------------------------------------------------------------------

test('words are found with apostrophes and hyphens kept inside, digits included', () => {
  const text = "It's a well-known 2026 fact.";
  assert.deepEqual(wordRanges(text).map((w) => text.slice(w.start, w.end)), ["It's", 'a', 'well-known', '2026', 'fact']);
  assert.deepEqual(wordRanges(''), []);
});

test('a boundary index inside a word or at its first letter points at that word; between words at the next', () => {
  const text = 'Hello brave new world.';
  assert.deepEqual(wordAt(text, 0), { start: 0, end: 5 });
  assert.deepEqual(wordAt(text, 8), { start: 6, end: 11 });
  assert.deepEqual(wordAt(text, 5), { start: 6, end: 11 }, 'a space points at the next word');
  assert.equal(wordAt(text, 40), null);
  assert.equal(wordAt(text, -1), null);
  assert.equal(wordAt(text, undefined), null);
});

test('spoken text maps back to the raw text, collapsed whitespace and all', () => {
  const raw = '  Hello \n  brave   world. ';
  const { text, map } = spokenWithMap(raw);
  assert.equal(text, 'Hello brave world.');
  assert.equal(map.length, text.length);
  for (let i = 0; i < text.length; i += 1) if (text[i] !== ' ') assert.equal(raw[map[i]], text[i], 'char ' + i);
  assert.equal(raw[map[0]], 'H');
  assert.equal(raw[map[map.length - 1]], '.');
  assert.deepEqual(spokenWithMap('   '), { text: '', map: [] });
});

test('a DOM point is found in the right span, gaps move forward for a start and back for an end', () => {
  const span = (value, start, raw = null) => ({ el: { childNodes: [{ nodeType: 3, nodeValue: raw ?? value }] }, start, end: start + value.length, raw });
  const map = [span('Hello', 0), span('world', 6)]; // "Hello world": a joining space at 5
  assert.equal(domPoint(map, 2, false).offset, 2);
  assert.equal(domPoint(map, 8, false).offset, 2);
  assert.equal(domPoint(map, 5, false).offset, 0, 'a start in the gap moves to the next span');
  assert.equal(domPoint(map, 5, true).offset, 5, 'an end in the gap moves back to the end of the previous span');
  assert.equal(domPoint(map, 11, true).offset, 5);
  assert.equal(domPoint(map, 99, false), null);
  const soft = [span('programme', 0, 'pro\u00adgramme')]; // a soft hyphen in the DOM text, not in the joined text
  assert.equal(domPoint(soft, 3, false).offset, 4, 'offsets skip the soft hyphen');
  assert.equal(domPoint(soft, 9, true).offset, 10);
});

test('the voice\'s word boundaries drive the word, and nothing is guessed while they arrive', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['Hello brave new world.']]);
  const timers = manualTimers();
  const player = createReadAloud({ speech, source, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  await player.start(); await settle();
  speech.begin(0);
  speech.boundary(0, 0);
  speech.boundary(0, 6);
  speech.boundary(0, 12);
  timers.fireByDelay(); await settle(); // the 500 ms "no boundary yet?" timer must have been cancelled by the first boundary
  speech.boundary(0, 16);
  const words = source.log.filter((e) => e.startsWith('word:')).map((e) => e.slice(5));
  assert.deepEqual(words, ['none', 'Hello', 'brave', 'new', 'world']);
  speech.boundary(0, 5, 'sentence');
  assert.equal(source.log.filter((e) => e.startsWith('word:')).length, words.length, 'a sentence boundary is not a word');
});

test('a voice that sends no boundaries gets words paced from the speed of speech', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['aaaa bbbb cccc dddd.']]);
  const timers = manualTimers();
  let clock = 0;
  const player = createReadAloud({ speech, source, setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => clock, initial: { msPerChar: 50 } });
  await player.start(); await settle();
  speech.begin(0);
  const words = () => source.log.filter((e) => e.startsWith('word:')).map((e) => e.slice(5));
  clock = 500;
  timers.fire((t) => t.ms === 500); // nothing arrived after half a second: estimate. 20 chars x 50 ms = 1000 ms in all
  timers.fire((t) => t.ms === 0);
  assert.deepEqual(words(), ['none', 'cccc'], 'at 500 ms the third word (due at 10/20 of 1000 ms) is current; earlier ones are not flashed');
  timers.fire((t) => t.ms === 250);
  assert.deepEqual(words(), ['none', 'cccc', 'dddd'], 'the last word 250 ms later (due at 15/20 of 1000 ms)');
});

test('the pace is learned: after one sentence the next is estimated from how long that took', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['aaaa bbbb cccc dddd.', 'eeee ffff gggg hhhh.']]);
  const timers = manualTimers();
  let clock = 0;
  const player = createReadAloud({ speech, source, setTimer: timers.setTimer, clearTimer: timers.clearTimer, now: () => clock, initial: { msPerChar: 100 } });
  await player.start(); await settle();
  clock = 10; speech.begin(0); // (a real clock is never 0)
  clock = 410; // 20 chars in 400 ms = 20 ms a char; the default of 100 was far too slow
  speech.end(0); await settle();
  clock = 1000; speech.begin(1);
  clock = 1700; // 700 ms into the second sentence
  timers.fire((t) => t.ms === 500);
  timers.fire((t) => t.ms === 0);
  const words = source.log.filter((e) => e.startsWith('word:')).map((e) => e.slice(5));
  // learned pace (100 + 20) / 2 = 60 ms a char, 20 chars = 1200 ms: "gggg" is due at 10/20 x 1200 = 600 ms, so it is the
  // current word at 700 ms. On the unlearned 100 ms a char it would still be "ffff" (due at 500 ms, gggg at 1000 ms).
  assert.equal(words[words.length - 1], 'gggg', 'the pace of the first sentence was used: ' + words.join(','));
});

test('after pause or stop no late boundary or timer moves the highlight', async () => {
  const speech = fakeSpeech();
  const source = fakeSource([['Hello brave new world.']]);
  const timers = manualTimers();
  const player = createReadAloud({ speech, source, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  await player.start(); await settle();
  speech.begin(0);
  speech.boundary(0, 0);
  player.pause(); await settle();
  const before = source.log.length;
  speech.boundary(0, 6);
  timers.fireByDelay();
  assert.equal(source.log.length, before, 'nothing after pause');
  player.stop(); await settle();
  speech.boundary(0, 12);
  assert.equal(source.log.filter((e) => e === 'word:brave').length, 0);
});


// ---- language of a text ------------------------------------------------------------------

const SAMPLES = {
  en: 'The history of the library is closely tied to the development of writing, and it has been shaped by the needs of the people who used it. In the earliest period, the collections were small and they were kept by priests, but over time the idea that knowledge could be shared with the public became more important than it was before. This is why many of the great libraries were built by rulers who wanted to be remembered for what they had gathered.',
  tr: 'Kütüphanelerin tarihi, yazının gelişimiyle yakından ilgilidir ve onu kullanan insanların ihtiyaçlarıyla şekillenmiştir. İlk dönemlerde koleksiyonlar küçüktü ve rahipler tarafından korunuyordu, ancak zamanla bilginin halkla paylaşılabileceği fikri daha önemli hale geldi. Bu nedenle büyük kütüphanelerin çoğu, topladıklarıyla anılmak isteyen hükümdarlar tarafından yaptırılmıştır ve bir kısmı bugün de ziyaret edilebilir.',
  de: 'Die Geschichte der Bibliothek ist eng mit der Entwicklung der Schrift verbunden und wurde von den Bedürfnissen der Menschen geprägt, die sie nutzten. In der frühesten Zeit waren die Sammlungen klein und wurden von Priestern verwahrt, aber mit der Zeit wurde die Idee, dass Wissen mit der Öffentlichkeit geteilt werden kann, wichtiger als sie es vorher war. Deshalb wurden viele der großen Bibliotheken von Herrschern gebaut, die für das in Erinnerung bleiben wollten, was sie gesammelt hatten.',
  fr: 'L\'histoire de la bibliothèque est étroitement liée au développement de l\'écriture et elle a été façonnée par les besoins des personnes qui l\'utilisaient. Dans les premiers temps, les collections étaient petites et elles étaient gardées par des prêtres, mais avec le temps, l\'idée que le savoir pouvait être partagé avec le public est devenue plus importante qu\'elle ne l\'était avant. C\'est pourquoi la plupart des grandes bibliothèques ont été construites par des souverains qui voulaient que l\'on se souvienne de ce qu\'ils avaient rassemblé.',
  es: 'La historia de la biblioteca está estrechamente ligada al desarrollo de la escritura y ha sido moldeada por las necesidades de las personas que la usaban. En los primeros tiempos, las colecciones eran pequeñas y eran guardadas por sacerdotes, pero con el tiempo la idea de que el conocimiento podía ser compartido con el público se volvió más importante que antes. Por eso, muchas de las grandes bibliotecas fueron construidas por gobernantes que querían ser recordados por lo que habían reunido.',
};

test('the language of a longer text is told from its common words', () => {
  for (const [code, text] of Object.entries(SAMPLES)) assert.equal(detectLanguage(text), code, code);
});

test('English capital I and Turkish capital İ do not confuse the word lists', () => {
  assert.equal(detectLanguage('It is what it is. ' + SAMPLES.en), 'en');
  assert.equal(detectLanguage('İçin bu bir deneme ve ' + SAMPLES.tr), 'tr');
});

test('Russian and Arabic are told by script', () => {
  assert.equal(detectLanguage('Это длинный русский текст о библиотеке и о том, как она менялась со временем, в разных странах и в разные века, для читателей. '.repeat(2)), 'ru');
  assert.equal(detectLanguage('هذا نص عربي طويل عن المكتبة وكيف تغيرت عبر الزمن في بلدان مختلفة وفي قرون مختلفة من أجل القراء الذين يحبون الكتب. '.repeat(2)), 'ar');
});

test('a short, empty or wordless text is not guessed', () => {
  assert.equal(detectLanguage(''), '');
  assert.equal(detectLanguage(null), '');
  assert.equal(detectLanguage('Chapter 1'), '');
  assert.equal(detectLanguage('12 34 56 78 90 '.repeat(40)), '');
  // a reference list of names and numbers has no common words to go by
  assert.equal(detectLanguage('Smith J, Kowalski A, Nakamura T, Okafor B, Petrov I, Lindqvist M. 2019; 12(4): 233-241. '.repeat(6)), '');
});

test('the languages of the installed voices, once each, in the order seen', () => {
  const voices = [{ lang: 'tr-TR' }, { lang: 'en_US' }, { lang: 'en-GB' }, { lang: 'de-DE' }, { lang: '' }, {}];
  assert.deepEqual(voiceLanguages(voices), ['tr', 'en', 'de']);
  assert.deepEqual(voiceLanguages(null), []);
  assert.deepEqual(voicesFor(voices, 'en').length, 2);
});

// ---- more of the same: the other languages, the thresholds, language tags ---------------

SAMPLES.it = 'La storia della biblioteca è strettamente legata allo sviluppo della scrittura e non è stata plasmata solo dai bisogni delle persone che la usavano. Nei primi tempi le raccolte erano piccole e venivano custodite dai sacerdoti, ma con il passare del tempo l\'idea che la conoscenza potesse essere condivisa con il pubblico è diventata più importante di quanto fosse prima. Per questo molte delle grandi biblioteche sono state costruite da sovrani che volevano essere ricordati per ciò che avevano raccolto.';
SAMPLES.pt = 'A história da biblioteca está ligada ao desenvolvimento da escrita e foi moldada pelas necessidades das pessoas que a usavam. Nos primeiros tempos, as coleções eram pequenas e eram guardadas por sacerdotes, mas com o passar do tempo a ideia de que o conhecimento podia ser partilhado com o público tornou-se mais importante do que era antes. Por isso, muitas das grandes bibliotecas foram construídas por governantes que queriam ser lembrados pelo que tinham reunido.';

test('Italian and Portuguese are told from the other Romance languages', () => {
  assert.equal(detectLanguage(SAMPLES.it), 'it');
  assert.equal(detectLanguage(SAMPLES.pt), 'pt');
});

// n words in all, `hits` of them common words of the given list, the rest a word that is nobody's common word
const mixture = (hits, total, ...lists) => {
  const words = [];
  lists.forEach(([list, count]) => { for (let i = 0; i < count; i += 1) words.push(list[i % list.length]); });
  while (words.length < total) words.push('library');
  return words.slice(0, total).join(' ');
};
const EN_WORDS = ['the', 'which', 'would', 'there', 'these', 'those', 'than', 'such', 'when'];
const DE_WORDS = ['nicht', 'eine', 'mit', 'auch', 'dem', 'über'];

test('the thresholds: 40 words, a tenth of them common words, 1.4 times the runner-up', () => {
  assert.equal(detectLanguage(Array(39).fill('which').join(' ')), '', '39 words are too few');
  assert.equal(detectLanguage(Array(40).fill('which').join(' ')), 'en', '40 words are enough');
  assert.equal(detectLanguage(mixture(4, 40, [EN_WORDS, 4])), 'en', 'exactly a tenth is enough');
  assert.equal(detectLanguage(mixture(3, 40, [EN_WORDS, 3])), '', 'under a tenth is not');
  assert.equal(detectLanguage(mixture(0, 40, [EN_WORDS, 20], [DE_WORDS, 20])), '', 'two languages in equal share: not guessed');
  assert.equal(detectLanguage(mixture(0, 40, [EN_WORDS, 7], [DE_WORDS, 6])), '', 'a lead of less than 1.4 times is not enough');
  assert.equal(detectLanguage(mixture(0, 40, [EN_WORDS, 9], [DE_WORDS, 6])), 'en', 'a lead of more than 1.4 times is');
});

test('a Russian or Arabic text is told by script, from 120 letters on, without the 40-word minimum', () => {
  const short = 'Библиотека читальный зал каталог учебник журнал словарь энциклопедия справочник';
  const longer = 'Электронная библиотека университета предоставляет студентам доступ к учебникам журналам словарям энциклопедиям справочникам и другим изданиям';
  assert.ok(short.match(/\p{L}/gu).length < 120);
  assert.equal(detectLanguage(short), '');
  assert.ok(longer.match(/\p{L}/gu).length >= 120 && longer.split(' ').length < 40);
  assert.equal(detectLanguage(longer), 'ru');
});

test('language tags: "und", "zxx" and the like are no language', () => {
  assert.equal(usableLangTag('en-GB'), 'en');
  assert.equal(usableLangTag('TR'), 'tr');
  assert.equal(usableLangTag('fil'), 'fil');
  for (const tag of ['und', 'zxx', 'mul', 'mis', 'qaa', 'qtz', '', null, undefined, 'x', 'english', '123']) assert.equal(usableLangTag(tag), '', String(tag));
});

test('the variants of one work do not share a reading language', () => {
  const english = { id: 'work-a', asset_id: 'asset-en', language: 'en' };
  const turkish = { ...english, asset_id: 'asset-tr', language: 'tr' };
  assert.notEqual(readingLanguageKey(english), readingLanguageKey(turkish));
  assert.equal(readingLanguageKey(english), readingLanguageKey({ ...english }));
  assert.notEqual(readingLanguageKey({ id: 'local:1', source: 'local' }), readingLanguageKey({ id: 'local:2', source: 'local' }));
  assert.equal(readingLanguageKey(null), '');
});

// ---- words split by a hyphen at a line end (Turkish and others) --------------------------------

test('a word split by a hyphen at a line end is read as one word, whatever spaces the lines carry', () => {
  const join = (...pieces) => textFromSpans(pieces.map((textContent) => ({ textContent }))).text;
  assert.equal(join('bu konuş-', 'ma çok uzun'), 'bu konuşma çok uzun', 'plain');
  assert.equal(join('bu konuş- ', 'ma çok uzun'), 'bu konuşma çok uzun', 'a space after the hyphen');
  assert.equal(join('bu konuş-', ' ma çok uzun'), 'bu konuşma çok uzun', 'a space before the next line');
  assert.equal(join('bu konuş- ', ' ma çok uzun'), 'bu konuşma çok uzun', 'both');
  assert.equal(join('bu konuş\u00ad', 'ma çok'), 'bu konuşma çok', 'a soft hyphen at the line end');
  assert.equal(join('bu konuş\u2010', 'ma çok'), 'bu konuşma çok', 'a typographic hyphen');
  assert.equal(join('bu konuş\u2212', 'ma çok'), 'bu konuşma çok', 'a minus sign used as a hyphen');
  assert.equal(join('bu kı-', 'sım çok'), 'bu kısım çok', 'Turkish lower-case dotless i after the break');
  assert.equal(join('bu ki-', 'İstanbul'), 'bu ki- İstanbul', 'a capital after the break is a new word: not joined');
  assert.equal(join('1990-', 'ma'), '1990- ma', 'a number is not a word split');
  assert.equal(join('bu konuş', 'ma çok'), 'bu konuş ma çok', 'no hyphen: the lines are two words');
});

test('a line-end hyphen that is a text item of its own joins the word too', () => {
  const join = (...pieces) => textFromSpans(pieces.map((textContent) => ({ textContent }))).text;
  assert.equal(join('kanının dayana', '-', 'ğı deneysel'), 'kanının dayanağı deneysel', 'word, hyphen item, next line');
  assert.equal(join('bu kuş', '\u2010', 'ların renkleri'), 'bu kuşların renkleri', 'a typographic hyphen item');
  assert.equal(join('bu kuş', '-', ' ların'), 'bu kuşların', 'the next line starts with a space');
  assert.equal(join('bu kuş ', '-', 'ların').replace(/\s+/g, ' '), 'bu kuş - ların', 'a space before the hyphen: it is a dash, not a split');
  assert.equal(join('bu kuş', '-', 'Ların'), 'bu kuş - Ların', 'a capital after it: a new word, not joined');
  assert.equal(join('1990', '-', 'ma'), '1990 - ma', 'a number before it is not a word split');
  assert.equal(join('bu kuş', '-'), 'bu kuş -', 'nothing follows: left as it was');
  assert.equal(join('felsefe-mantık', 'sorunu'), 'felsefe-mantık sorunu', 'a hyphen inside a word stays');
});

test('highlight offsets stay right across a hyphen that is a span of its own', () => {
  const nodes = ['kanının dayana', '-', 'ğı deneysel'].map((value) => ({ nodeType: 3, nodeValue: value }));
  const spans = nodes.map((node) => ({ textContent: node.nodeValue, childNodes: [node] }));
  const { text, map } = textFromSpans(spans);
  assert.equal(text, 'kanının dayanağı deneysel');
  const start = domPoint(map, text.indexOf('dayanağı'), false);
  assert.equal(start.node, nodes[0]);
  assert.equal(nodes[0].nodeValue.slice(start.offset), 'dayana');
  const end = domPoint(map, text.indexOf('dayanağı') + 'dayanağı'.length, true);
  assert.equal(end.node, nodes[2], 'the end of the word lands in the last piece');
  assert.equal(nodes[2].nodeValue.slice(0, end.offset), 'ğı');
  const rest = domPoint(map, text.indexOf('deneysel'), false);
  assert.equal(rest.node, nodes[2]);
  assert.equal(nodes[2].nodeValue.slice(rest.offset), 'deneysel');
});

test('highlight offsets stay right in a span whose leading space was dropped when the word was joined', () => {
  const nodes = ['bu konuş- ', ' ma çok uzun'].map((value) => ({ nodeType: 3, nodeValue: value }));
  const spans = nodes.map((node) => ({ textContent: node.nodeValue, childNodes: [node] }));
  const { text, map } = textFromSpans(spans);
  assert.equal(text, 'bu konuşma çok uzun');
  const at = text.indexOf('çok');
  const point = domPoint(map, at, false);
  assert.equal(point.node, nodes[1]);
  assert.equal(nodes[1].nodeValue.slice(point.offset, point.offset + 3), 'çok', 'the start lands on the word in the span text');
  const end = domPoint(map, at + 3, true);
  assert.equal(nodes[1].nodeValue.slice(point.offset, end.offset), 'çok');
});

// ---- reading marks behind a dialog -------------------------------------------------------

function fakeHighlightWindow() {
  const registry = new Map();
  class Highlight { constructor(range) { this.range = range; } }
  return { win: { CSS: { highlights: registry }, Highlight }, registry };
}

test('the reading marks come off the page while a dialog is open and go back on the same ranges', () => {
  const { win, registry } = fakeHighlightWindow();
  const marks = createHighlighter(win, {});
  const sentence = { id: 'sentence' };
  const word = { id: 'word' };
  marks.sentence(sentence);
  marks.word(word);
  assert.equal(registry.get('ra-sentence').range, sentence);
  pauseHighlights(true);
  assert.equal(registry.size, 0, 'nothing is marked behind the dialog');
  const next = { id: 'next word' };
  marks.word(next); // the voice goes on speaking behind the dialog
  assert.equal(registry.size, 0);
  pauseHighlights(false);
  assert.equal(registry.get('ra-sentence').range, sentence);
  assert.equal(registry.get('ra-word').range, next, 'the latest word, not the one from before');
  marks.word(null);
  assert.equal(registry.has('ra-word'), false);
});

test('a mark cleared behind a dialog stays cleared when it closes', () => {
  const { win, registry } = fakeHighlightWindow();
  const marks = createHighlighter(win, {});
  marks.sentence({ id: 'a' });
  pauseHighlights(true);
  marks.sentence(null);
  pauseHighlights(false);
  assert.equal(registry.size, 0);
});
