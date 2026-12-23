const { test } = require('node:test')
const { spawnSync } = require('node:child_process')
const { harness, lyrics, load, deferred, flush, assert } = require('./helpers/lyric-runtime.cjs')

const wordCells = [{ at: 1050 }, { at: 1250 }, { at: 1800 }]

test('lyrics do not parse or schedule while unused, release hidden rows, and resume at native time', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric(lyrics())
  h.api.play(0)
  assert.equal(h.tasks.size, 0)
  assert.equal(h.parser().lines.length, 0)
  h.setPosition(12000)
  h.render(frame)
  await flush()
  assert.equal(h.render(frame).current.line, 12)
  assert.equal(h.parser().lines.length, 1000)
  assert.ok(h.tasks.size > 0)
  frame.visible = false
  assert.equal(h.render(frame).lines.length, 0)
  assert.equal(h.parser().lines.length, 0)
  assert.equal(h.tasks.size, 0)
  h.api.setLyric(lyrics(40, 'New'))
  h.api.play(20000)
  h.setPosition(23000)
  assert.equal(h.tasks.size, 0)
  frame.visible = true
  h.render(frame)
  await flush()
  assert.equal(h.render(frame).current.text, 'New 23')
  h.host.unmount(frame)
  assert.equal(h.tasks.size, 0)
})

test('multiple lyric consumers share scheduling until the last one hides', async() => {
  const h = await harness(); const first = h.frame(); const second = h.frame()
  h.api.setLyric(lyrics(30)); h.api.play(0)
  h.render(first); h.render(second)
  await flush()
  assert.equal(h.reads(), 1)
  first.visible = false
  h.render(first)
  assert.ok(h.tasks.size > 0)
  second.visible = false
  h.render(second)
  assert.equal(h.tasks.size, 0)
  h.host.unmount(first); h.host.unmount(second)
})

test('a paused lyric page aligns on return without starting a persistent timer', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric(lyrics(30)); h.api.play(0); h.api.pause()
  h.setPosition(6500)
  h.render(frame)
  await flush()
  assert.equal(h.render(frame).current.line, 6)
  assert.equal(h.tasks.size, 0)
  h.host.unmount(frame)
})

test('a late native position after hiding cannot restart scheduling or refill the hidden page', async() => {
  const gate = deferred(); const h = await harness({ read: () => gate.promise }); const frame = h.frame()
  h.api.setLyric(lyrics(30)); h.api.play(0)
  h.render(frame)
  frame.visible = false
  h.render(frame)
  gate.resolve(14000)
  await flush()
  assert.equal(frame.dirty, false)
  assert.equal(h.tasks.size, 0)
  assert.equal(h.parser().lines.length, 0)
  assert.equal(h.render(frame).lines.length, 0)
  h.host.unmount(frame)
})

test('a late native position from the previous song cannot override a new lyric or playback', async() => {
  const gate = deferred(); const h = await harness({ read: () => gate.promise }); const frame = h.frame()
  h.api.setLyric(lyrics(30)); h.api.play(0)
  h.render(frame)
  h.api.setLyric(lyrics(12, 'Current')); h.api.play(4000)
  gate.resolve(19000)
  await flush()
  assert.equal(h.render(frame).current.text, 'Current 4')
  h.host.unmount(frame)
})

test('hidden lyric rows are collectible through the real scroll controller and hook state', () => {
  const result = spawnSync(process.execPath, ['--expose-gc', '-e', `
    const { harness, lyrics, flush, assert } = require('./tests/helpers/lyric-runtime.cjs')
    ;(async () => {
      const h = await harness({ scroll: true }); const frame = h.frame()
      h.api.setLyric(lyrics()); h.api.play(0)
      h.render(frame)
      await flush()
      let view = h.render(frame)
      const reference = new WeakRef(view.lines)
      view.scroll.handleLayout({ nativeEvent: { layout: { height: 600, width: 360 } } })
      h.advance(64)
      view = h.render(frame)
      assert.equal(view.scroll.ready, true)
      view = null
      frame.visible = false
      h.render(frame)
      h.api.setLyric(lyrics(10, 'New')); h.api.play(0)
      for (let index = 0; index < 10; index++) { await flush(); global.gc() }
      assert.equal(reference.deref() === undefined, true, 'hidden lyric rows are still retained')
      assert.equal(h.tasks.size, 0)
      h.host.unmount(frame)
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('late core playback positions do not restart either lyric engine after pause or stop', async() => {
  for (const cancel of ['pause', 'stop']) {
    const gate = deferred(); const calls = []
    const state = { isPlay: true, playMusicInfo: {} }
    const api = load('src/core/lyric.ts', {
      '@/plugins/lyric': { play: value => calls.push(['js', value]), pause() {}, setLyric() {} },
      '@/core/desktopLyric': { playDesktopLyric: async value => calls.push(['native', value]), pauseDesktopLyric: async() => {}, setDesktopLyric: async() => {} },
      '@/plugins/player': { getPosition: () => gate.promise },
      '@/store/player/state': { default: state },
      '@/store/setting/state': { default: { setting: {} } },
      '@/plugins/player/utils': {},
    })
    api.play()
    api[cancel]()
    gate.resolve(23)
    await flush()
    assert.deepEqual(calls, [])
  }
})

test('translation, romanization and playback rate survive hidden periods without background parsing', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric(lyrics(30), lyrics(30, 'Translation'), lyrics(30, 'Roma'))
  h.api.toggleTranslation(true); h.api.toggleRoma(true); h.api.setPlaybackRate(2)
  h.api.play(0)
  assert.equal(h.parser().lines.length, 0)
  assert.equal(h.tasks.size, 0)
  h.setPosition(4000)
  h.render(frame)
  await flush()
  assert.deepEqual(Array.from(h.render(frame).lines[4].extendedLyrics), ['Translation 4', 'Roma 4'])
  h.advance(1000)
  assert.equal(h.render(frame).current.line, 6)
  frame.visible = false
  h.render(frame)
  h.api.pause(); h.api.toggleTranslation(false); h.api.setPlaybackRate(1)
  h.setPosition(6000)
  frame.visible = true
  h.render(frame)
  await flush()
  assert.deepEqual(Array.from(h.render(frame).lines[6].extendedLyrics), ['Roma 6'])
  assert.equal(h.tasks.size, 0)
  h.host.unmount(frame)
})

test('lyric scrolling waits for position synchronization instead of first revealing the top', async() => {
  const gate = deferred(); const h = await harness({ read: () => gate.promise, scroll: true }); const frame = h.frame()
  h.api.setLyric(lyrics(50)); h.api.play(0)
  const initial = h.render(frame)
  initial.scroll.handleLayout({ nativeEvent: { layout: { height: 600, width: 360 } } })
  h.advance(64)
  assert.equal(h.scrolls.length, 0)
  assert.equal(h.render(frame).scroll.ready, false)
  gate.resolve(23000)
  await flush()
  h.render(frame)
  h.advance(64)
  assert.equal(h.scrolls[0].index, 23)
  assert.equal(h.render(frame).scroll.ready, true)
  h.host.unmount(frame)
})

test('repeatedly returning to the lyric page reuses its unchanged viewport and reveals the current line', async() => {
  const h = await harness({ scroll: true }); const frame = h.frame()
  h.api.setLyric(lyrics(50)); h.api.play(0)
  h.setPosition(5000)
  h.render(frame)
  await flush()
  const initial = h.render(frame)
  initial.scroll.handleLayout({ nativeEvent: { layout: { height: 600, width: 360 } } })
  initial.scroll.handleSpaceLayout({ nativeEvent: { layout: { height: 360, width: 360 } } })
  h.advance(64)
  assert.equal(h.render(frame).scroll.ready, true)
  h.api.pause()

  for (const position of [12000, 23000, 34000, 45000]) {
    frame.visible = false
    h.render(frame)
    assert.equal(h.tasks.size, 0)
    assert.equal(h.parser().lines.length, 0)
    h.setPosition(position)
    frame.visible = true
    h.render(frame)
    await flush()
    h.render(frame)
    // PagerView keeps the list mounted; unchanged dimensions emit no new onLayout.
    h.advance(64)
    const view = h.render(frame)
    assert.equal(view.current.line, position / 1000)
    assert.equal(view.scroll.ready, true, `lyrics must be visible after returning at ${position} ms`)
    assert.equal(h.scrolls.at(-1).index, position / 1000)
    assert.equal(h.scrolls.at(-1).animated, false)
    assert.equal(h.tasks.size, 0)
  }
  h.host.unmount(frame)
})

test('replacing lyrics in a mounted page reveals the new song without another viewport layout', async() => {
  const h = await harness({ scroll: true }); const frame = h.frame()
  h.api.setLyric(lyrics(50)); h.api.play(0)
  h.setPosition(5000)
  h.render(frame)
  await flush()
  const initial = h.render(frame)
  initial.scroll.handleLayout({ nativeEvent: { layout: { height: 600, width: 360 } } })
  h.advance(64)
  assert.equal(h.render(frame).scroll.ready, true)

  h.setPosition(23000)
  h.api.setLyric(lyrics(30, 'New'))
  await flush()
  h.render(frame)
  h.advance(64)
  const view = h.render(frame)
  assert.equal(view.current.text, 'New 23')
  assert.equal(view.scroll.ready, true)
  assert.equal(h.scrolls.at(-1).index, 23)
  assert.equal(h.tasks.size, 0)
  h.host.unmount(frame)
})

test('native desktop lyric playback continues independently of absent JS page consumers', async() => {
  const h = await harness(); const calls = []
  const state = { isPlay: true, playMusicInfo: {} }
  const api = load('src/core/lyric.ts', {
    '@/plugins/lyric': h.api,
    '@/core/desktopLyric': { playDesktopLyric: async time => calls.push(['play', time]), pauseDesktopLyric: async() => calls.push(['pause']), setDesktopLyric: async() => {} },
    '@/plugins/player': { getPosition: async() => 9 },
    '@/store/player/state': { default: state },
    '@/store/setting/state': { default: { setting: {} } },
    '@/plugins/player/utils': {},
  })
  await api.init()
  h.api.setLyric(lyrics(30))
  api.play()
  await flush()
  assert.deepEqual(calls, [['play', 9000]])
  assert.equal(h.tasks.size, 0)
  api.pause()
  assert.deepEqual(calls, [['play', 9000], ['pause']])
})

test('word-timed lyric lines attach absolute word ranges and fall back when text mismatches', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric(
    '[00:01.000]hello world\n[00:03.000]next',
    '', '',
    '[00:01.000]<0,500>hello<500,500> world\n[00:03.000]<0,500>other',
  )
  const view = h.render(frame)
  await flush()
  assert.equal(view.lines.length, 2)
  const words = view.lines[0].words
  assert.equal(words.length, 2)
  assert.equal(words[0].text, 'hello')
  assert.equal(words[0].start, 1000)
  assert.equal(words[0].end, 1500)
  assert.equal(words[1].text, ' world')
  assert.equal(words[1].start, 1500)
  assert.equal(words[1].end, 2000)
  assert.equal(view.lines[1].words, undefined)
  h.host.unmount(frame)
})

test('word clock advances with playback, pauses, and resumes from a seek', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric('[00:01.000]hello world', '', '', '[00:01.000]<0,500>hello<500,500> world')
  h.api.play(0)
  const render = () => h.host.render(frame, () => ({ time: h.api.useLrcWordClock(wordCells), lines: h.api.useLrcSet() }))
  let view = render()
  await flush()
  assert.equal(view.lines[0].words.length, 2)
  const initial = view.time
  h.advance(1000)
  view = render()
  assert.ok(view.time > initial)
  h.api.pause()
  await flush()
  view = render()
  const paused = view.time
  h.advance(500)
  assert.equal(render().time, paused)
  h.api.play(2000)
  await flush()
  view = render()
  assert.equal(view.time, 2100)
  h.host.unmount(frame)
  assert.equal(h.tasks.size, 0)
})

test('word and line clocks apply the same offset at slow and fast playback rates', async() => {
  for (const [rate, offset, expected] of [[2, 500, 4200], [2, 0, 3200], [0.6, -500, 2760]]) {
    const h = await harness(); const frame = h.frame()
    h.api.setPlaybackRate(rate)
    h.api.setLyric(`[offset:${offset}]\n${lyrics(12)}`, '', '', '[00:04.000]<0,500>Line 4')
    h.setPosition(3000); h.api.play(3000)
    const render = () => h.host.render(frame, () => ({ time: h.api.useLrcWordClock(wordCells), current: h.api.useLrcPlay() }))
    render(); await flush()
    const view = render()
    assert.equal(view.time, expected)
    assert.equal(view.time, h.parser()._currentTime())
    assert.equal(view.current.line, Math.floor(expected / 1000))
    h.host.unmount(frame)
  }
})

test('changing rate rebases elapsed audio once, including while paused and without a native read', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric(lyrics(30)); h.api.play(0)
  const render = () => h.host.render(frame, () => ({ time: h.api.useLrcWordClock(wordCells), current: h.api.useLrcPlay() }))
  render(); await flush(); h.advance(3850)
  h.api.setPlaybackRate(2)
  assert.equal(render().current.line, 4)
  assert.equal(render().time, 4050)
  assert.equal(h.parser()._currentTime(), 4050)
  h.advance(500); h.api.pause(); h.api.setPlaybackRate(0.6)
  assert.equal(render().time, 4910)
  assert.equal(render().current.line, 4)
  assert.equal(h.tasks.size, 0)
  assert.equal(h.reads(), 1)
  h.host.unmount(frame)
})

test('word progress wakes only at character boundaries, not in gaps or after the last character', async() => {
  const h = await harness(); const frame = h.frame(); const word = h.frame()
  const cells = [{ at: 500 }, { at: 3500 }]
  const render = () => h.host.render(word, () => ({ time: h.api.useLrcWordClock(cells) }))
  h.api.setLyric('[00:00.000]AB', '', '', '[00:00.000]<0,1000>A<3000,1000>B'); h.api.play(0)
  h.render(frame); await flush()
  assert.equal(render().time, 100)
  assert.equal(h.parser().isPlay, false, 'the final line is still being sung after line scheduling stops')
  assert.equal(h.tasks.size, 1)
  h.advance(399)
  assert.equal(word.dirty, false)
  h.advance(1)
  assert.equal(render().time, 500)
  h.advance(2999)
  assert.equal(word.dirty, false)
  h.advance(1)
  assert.equal(render().time, 3500)
  assert.equal(h.tasks.size, 0)
  h.advance(10000)
  assert.equal(word.dirty, false)
  h.host.unmount(word); h.host.unmount(frame)
})

test('a backward seek and rate change re-arm only the next word; pause, hide and replacement cancel it', async() => {
  const h = await harness(); const frame = h.frame(); const word = h.frame()
  const cells = [{ at: 600 }]
  const render = () => h.host.render(word, () => ({ time: h.api.useLrcWordClock(cells) }))
  h.api.setLyric('[00:00.000]A', '', '', '[00:00.000]<0,1200>A'); h.api.play(2000); h.setPosition(2000)
  h.render(frame); await flush(); render()
  assert.equal(h.tasks.size, 0)
  h.api.play(0); h.api.setPlaybackRate(2)
  assert.equal(render().time, 200)
  assert.equal(h.tasks.size, 1)
  h.advance(199); assert.equal(word.dirty, false)
  h.advance(1); assert.equal(render().time, 600)
  assert.equal(h.tasks.size, 0)
  h.api.play(0); h.api.pause()
  assert.equal(h.tasks.size, 0)
  h.api.play(0); word.visible = false; render()
  assert.equal(h.tasks.size, 0)
  word.visible = true; render()
  assert.equal(h.tasks.size, 1)
  h.api.setLyric(''); assert.equal(h.tasks.size, 0)
  h.host.unmount(word); h.host.unmount(frame)
})

test('the player bar and line-only detail never parse word rows, even across track changes', async() => {
  const h = await harness(); const bar = h.frame(); const detail = h.frame()
  const renderBar = () => h.host.render(bar, () => h.api.useLrcPlay(true))
  const setSong = name => {
    const base = lyrics(500, name)
    h.api.setLyric(base, '', '', base.replace(/]/g, ']<0,500>'))
    h.api.play(0)
  }
  setSong('A'); renderBar(); await flush()
  assert.equal(renderBar().text, 'A 0')
  assert.equal(h.wordLineReads(), 0)
  assert.equal(h.render(detail, false).lines[0].words, undefined)
  setSong('B'); await flush(); h.advance(1200)
  assert.equal(h.render(detail, false).current.text, 'B 1')
  assert.equal(h.wordLineReads(), 0)
  const words = h.render(detail).lines[1].words
  assert.equal(words[0].text, 'B 1')
  assert.equal(h.render(detail).lines[1].words, words)
  assert.equal(h.wordLineReads(), 500)
  assert.equal(h.render(detail, false).lines[1].words, undefined)
  assert.equal(renderBar().text, 'B 1')
  detail.visible = false; h.render(detail)
  setSong('C'); await flush(); renderBar()
  assert.equal(h.wordLineReads(), 500)
  h.host.unmount(detail); h.host.unmount(bar)
})

test('hidden or disabled word-timed lyrics release parsed ranges while the player bar remains subscribed', () => {
  const result = spawnSync(process.execPath, ['--expose-gc', '-e', `
    const assert = require('node:assert/strict')
    const { harness, lyrics, flush } = require('./tests/helpers/lyric-runtime.cjs')
    ;(async () => {
      const h = await harness({ scroll: true })
      const frame = h.frame(); const bar = h.frame()
      const base = lyrics(500)
      const wordLyric = base.split('\\n').map(line => line.replace(/^(\\[[^\\]]+])/, '$1<0,500>')).join('\\n')
      h.api.setLyric(base, '', '', wordLyric)
      h.host.render(bar, () => h.api.useLrcPlay(true))
      await flush()
      global.keepMountedLyric = { h, frame, bar }
      for (const hide of [false, true]) {
        let view = h.render(frame)
        const grouped = new WeakRef(view.lines[0].words)
        const source = new WeakRef(view.lines)
        assert.ok(grouped.deref().length)
        view = null
        frame.visible = !hide
        h.render(frame, hide)
        h.advance(64)
        for (let i = 0; i < 10; i++) { await flush(); global.gc() }
        assert.equal(h.parser().lines.length, 500)
        assert.equal(grouped.deref() === undefined, true, 'unused word ranges must be released')
        assert.equal(source.deref() === undefined, true, 'unused word rows must be released')
      }
      h.host.unmount(bar)
      assert.equal(h.parser().lines.length, 0)
      h.host.unmount(frame)
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `], { cwd: process.cwd(), encoding: 'utf8', timeout: 20000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('seconds-only, fractional and colon tags drive the same rows and word times as ordinary LRC', async() => {
  const h = await harness(); const frame = h.frame()
  const lrc = '[1.000]first\n[3.000]second\n[00:05]third\n[00:08:05]fourth\n[00:00:09.2]fifth'
  h.api.setLyric(lrc, '[00:01.000]translation', '', '[1.000]<0,200>first\n[3.000]<120,300>second')
  h.api.toggleTranslation(true); h.setPosition(3500); h.api.play(3500)
  h.render(frame); await flush()
  const view = h.render(frame)
  assert.deepEqual(Array.from(view.lines, line => line.time), [1000, 3000, 5000, 8050, 9200])
  assert.equal(view.lines[0].extendedLyrics[0], 'translation')
  assert.equal(view.lines[1].words[0].start, 3120)
  assert.equal(view.current.text, 'second')
  h.api.setLyric('[1.000]first\n[3.000]second')
  await flush()
  assert.equal(h.render(frame).current.text, 'second')
  h.host.unmount(frame)
})

test('brackets in plain text are not mistaken for a timeline', async() => {
  const h = await harness(); const frame = h.frame()
  h.api.setLyric('First\nTitle [1:2]\nMeet [12:34.500] here')
  h.render(frame); await flush()
  const view = h.render(frame)
  assert.deepEqual(Array.from(view.lines, line => line.text), ['First', 'Title [1:2]', 'Meet [12:34.500] here'])
  assert.equal(view.current.line, -1)
  h.host.unmount(frame)
})

test('an explicit unsynced flag reaches the display engine and resets for the next song', async() => {
  const h = await harness(); const frame = h.frame()
  const state = { isPlay: false, musicInfo: { id: 'plain', lrc: '[00:01.000]keep this label\nNext', isUnsynced: true } }
  const core = load('src/core/lyric.ts', {
    '@/plugins/lyric': h.api,
    '@/core/desktopLyric': { setDesktopLyric: async() => {} },
    '@/plugins/player': {},
    '@/store/player/state': { default: state },
    '@/store/setting/state': { default: { setting: {} } },
    '@/plugins/player/utils': {},
  })
  h.render(frame); await core.setLyric(); await flush()
  assert.equal(h.render(frame).lines[0].text, '[00:01.000]keep this label')
  assert.equal(h.render(frame).current.line, -1)
  state.musicInfo = { id: 'timed', lrc: '[1.000]first\n[3.000]second', isUnsynced: false }
  h.setPosition(3500); await core.setLyric(); await flush()
  assert.equal(h.render(frame).current.text, 'second')
  h.host.unmount(frame)
})

test('untimed lyrics render as a static list without scheduling playback', async() => {
  const h = await harness({ scroll: true }); const frame = h.frame()
  h.api.setLyric('第一行\n第二行')
  h.api.play(0)
  const view = h.render(frame)
  await flush()
  assert.equal(view.lines.length, 2)
  assert.equal(view.lines[0].text, '第一行')
  assert.equal(view.lines[1].text, '第二行')
  assert.equal(view.lines[0].time < 0, true)
  assert.equal(view.lines[1].time < 0, true)
  assert.equal(view.current.line, -1)
  assert.equal(view.scroll.ready, true)
  h.advance(64)
  assert.equal(h.tasks.size, 0)
  assert.equal(h.parser()?.lines.length ?? 0, 0)
  h.host.unmount(frame)
})

test('lyrics arriving after playback is paused align and become visible without another play event', async() => {
  const h = await harness({ scroll: true }); const frame = h.frame()
  h.setPosition(15000)
  h.render(frame)
  await flush()
  h.api.pause()
  h.api.setLyric(lyrics(30))
  await flush()
  const view = h.render(frame)
  view.scroll.handleLayout({ nativeEvent: { layout: { height: 600, width: 360 } } })
  h.advance(64)
  assert.equal(h.render(frame).current.line, 15)
  assert.equal(h.render(frame).scroll.ready, true)
  assert.equal(h.parser().isPlay, false)
  assert.equal(h.tasks.size, 0)
  h.host.unmount(frame)
})
