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
