const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { load, deferred, flush } = require('./helpers/load.cjs')

const harness = (initialState = 'background') => {
  const events = new EventEmitter(); const appEvents = new EventEmitter()
  const app = { currentState: initialState, addEventListener: appEvents.on.bind(appEvents) }
  const settings = new EventEmitter()
  const state = { isPlay: true, musicInfo: { id: 'same' }, playMusicInfo: { isTempPlay: false }, progress: {} }
  const reads = []; const updates = []; const seeks = []; const timers = new Map()
  let nextId = 0; let screen
  const player = load('src/core/init/player/playProgress.ts', {
    '@/core/list': {},
    '@/core/player/progress': { setNowPlayTime: time => updates.push(time), setMaxplayTime() {} },
    '@/plugins/player': {
      getDuration: async() => 60,
      getPosition: () => { const read = deferred(); reads.push(read); return read.promise },
      setCurrentTime: async time => { seeks.push(time) },
    },
    '@/utils/common': {},
    '@/utils/data': {},
    '@/utils/tools': { throttleBackgroundTimer: fn => fn },
    'react-native-background-timer': {
      default: {
        setInterval: (callback, ms) => { timers.set(++nextId, { callback, ms }); return nextId },
        clearInterval: id => timers.delete(id),
      },
    },
    '@/store/player/state': { default: state },
    '@/store/setting/state': { default: { setting: { 'player.playbackRate': 1 } } },
    '@/utils/nativeModules/utils': { onScreenStateChange: callback => { screen = callback } },
    'react-native': { AppState: app },
  }, { global: { app_event: events, state_event: settings } })
  player.default()
  return {
    events,
    state,
    reads,
    updates,
    seeks,
    timers,
    tick: () => { for (const timer of timers.values()) timer.callback() },
    screen: value => screen(value),
    changeApp: value => { app.currentState = value; appEvents.emit('change', value) },
  }
}

test('a stalled Android position read remains single-flight through ten minutes and screen/app transitions', async() => {
  const h = harness()
  h.events.emit('play')
  assert.equal([...h.timers.values()][0].ms, 5000)
  for (let ticks = 0; ticks < 120; ticks++) h.tick()
  assert.equal(h.reads.length, 1)
  h.screen('OFF')
  assert.equal(h.timers.size, 0)
  h.changeApp('active')
  assert.equal([...h.timers.values()][0].ms, 1000)
  h.tick()
  assert.equal(h.reads.length, 1)
  h.reads[0].resolve(17)
  await flush()
  assert.deepEqual(h.updates, [])

  h.tick()
  assert.equal(h.reads.length, 2)
  h.reads[1].resolve(19)
  await flush()
  assert.deepEqual(h.updates, [19])
})

test('polling discards pre-seek and previous playback results even when the song ID is unchanged', async() => {
  const h = harness('active')
  h.events.emit('play')
  h.events.emit('setProgress', 42)
  h.reads[0].resolve(9)
  await flush()
  assert.deepEqual(h.seeks, [42])
  assert.deepEqual(h.updates, [42])

  h.tick()
  h.state.playMusicInfo = { isTempPlay: true }
  h.reads[1].resolve(11)
  await flush()
  assert.deepEqual(h.updates, [42])
})

const pausedLyricHarness = async(initialPosition = 3.5) => {
  const progress = harness('active'); const desktopPlays = []; let reads = 0
  const { harness: createLyrics, lyrics } = require('./helpers/lyric-runtime.cjs')
  const h = await createLyrics(); const page = h.frame(); const word = h.frame()
  const lrc = lyrics(30)
  progress.state.isPlay = false
  Object.assign(progress.state.musicInfo, { lrc, lxlrc: lrc.replace(/]/g, ']<0,1000>') })
  const setting = { 'player.playbackRate': 1, 'player.isShowLyricTranslation': false, 'player.isShowLyricRoma': false }
  const desktop = {
    setDesktopLyric: async() => {},
    playDesktopLyric: async time => desktopPlays.push(time),
    pauseDesktopLyric: async() => {},
    toggleDesktopLyricTranslation: async() => {},
    toggleDesktopLyricRoma: async() => {},
    setDesktopLyricPlaybackRate: async() => {},
    onDesktopLyricPositionChange() {},
    onDesktopLyricLongPress() {},
    onLyricLinePlay() {},
  }
  const deps = {
    '@/plugins/lyric': h.api,
    '@/plugins/player': { getPosition: async() => { reads++; return progress.seeks.at(-1) ?? initialPosition } },
    '@/store/player/state': { default: progress.state },
    '@/store/setting/state': { default: { setting } },
    '@/plugins/player/utils': {},
    '@/core/desktopLyric': desktop,
    '@/core/common': {},
    '@/utils/tools': {},
    '@/core/player/playInfo': {},
  }
  const core = load('src/core/lyric.ts', deps)
  const init = load('src/core/init/player/lyric.ts', { ...deps, '@/core/lyric': core }, { global: { app_event: progress.events } })
  await init.default(setting)
  await core.setLyric()
  const view = () => ({
    line: h.render(page).current.line,
    time: h.host.render(word, () => h.api.useLrcWordClock()).time,
  })
  view(); await flush()
  return { progress, h, page, desktopPlays, reads: () => reads, view, close() { h.host.unmount(word); h.host.unmount(page) } }
}

test('paused setProgress realigns both lyric clocks without resuming playback, even within a line', async() => {
  const t = await pausedLyricHarness(); const { progress, h } = t
  assert.deepEqual(t.view(), { line: 3, time: 3600 })
  for (const seconds of [13.5, 13.1, 13.9, 0]) {
    progress.events.emit('setProgress', seconds)
    progress.events.emit('pause')
    h.advance(1000)
    const time = seconds * 1000 + 100
    assert.deepEqual(t.view(), { line: Math.floor(time / 1000), time })
    assert.equal(h.parser().isPlay, false)
    assert.equal(h.tasks.size, 0)
  }
  assert.equal(t.reads(), 1)
  assert.deepEqual(progress.seeks, [13.5, 13.1, 13.9, 0])
  assert.deepEqual(t.desktopPlays, [])
  progress.state.isPlay = true; progress.events.emit('play'); await flush()
  assert.deepEqual(t.desktopPlays, [0])
  h.advance(1100)
  assert.equal(t.view().line, 1)
  t.close()
})

test('a paused seek supersedes a late position read and does not parse a hidden page', async() => {
  const gate = deferred(); const t = await pausedLyricHarness(gate.promise)
  t.progress.events.emit('setProgress', 13.5)
  gate.resolve(3.5); await flush()
  assert.deepEqual(t.view(), { line: 13, time: 13600 })
  t.page.visible = false; t.view()
  t.progress.events.emit('setProgress', 20)
  assert.equal(t.h.parser().lines.length, 0)
  assert.equal(t.h.tasks.size, 0)
  t.page.visible = true; t.view(); await flush()
  assert.deepEqual(t.view(), { line: 20, time: 20100 })
  t.close()
})

test('seeking while playing resets the sweep even if the player stays in the playing state', async() => {
  const t = await pausedLyricHarness()
  const { events, state } = t.progress
  state.isPlay = true
  events.emit('play'); await flush()
  const reads = t.reads()
  events.emit('setProgress', 21.75)
  assert.deepEqual(t.view(), { line: 21, time: 21850 })
  t.h.advance(450)
  assert.equal(t.view().line, 22)
  events.emit('setProgress', 2.25)
  assert.deepEqual(t.view(), { line: 2, time: 2350 })
  assert.equal(t.reads(), reads)
  assert.deepEqual(t.desktopPlays, [3500, 21750, 2250])
  t.close()
})

test('a playing seek wins over a pending play read and first page synchronization', async() => {
  const gate = deferred(); const t = await pausedLyricHarness(gate.promise)
  t.progress.state.isPlay = true
  t.progress.events.emit('play')
  t.progress.events.emit('setProgress', 9.25)
  gate.resolve(1.5); await flush()
  assert.deepEqual(t.view(), { line: 9, time: 9350 })
  assert.deepEqual(t.desktopPlays, [9250])
  t.close()
})

test('a native read failure releases the single-flight slot for the next tick', async() => {
  const h = harness()
  h.events.emit('play')
  h.reads[0].reject(new Error('player disconnected'))
  await flush()
  h.tick()
  assert.equal(h.reads.length, 2)
  h.reads[1].resolve(22)
  await flush()
  assert.deepEqual(h.updates, [22])
})

test('the Android dependency patch reads position without waiting for a service connection or creating a player', () => {
  const root = path.join(path.dirname(require.resolve('react-native-track-player/package.json')), 'android/src/main/java/com/guichaguri/trackplayer')
  const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n')
  const native = read('module/MusicModule.java')
  const readPosition = native.slice(native.indexOf('public void getPosition(final Promise'), native.indexOf('public void getState(final Promise'))
  assert.doesNotMatch(readPosition, /waitForConnection|\.post\(/)
  assert.match(readPosition, /connection == null\) \{\s+callback\.resolve\(0\)/)
  assert.match(readPosition, /UiThreadUtil\.runOnUiThread.*connection == binder \? connection\.getPositionIfReady\(\)/s)
  const binder = read('service/MusicBinder.java')
  const readIfReady = binder.slice(binder.indexOf('public long getPositionIfReady('), binder.indexOf('public ExoPlayback getPlayback('))
  assert.match(readIfReady, /service\.manager != manager \|\| service\.handler == null/)
  assert.match(readIfReady, /playback == null \? 0 : playback\.getPosition\(\)/)
})
