const assert = require('node:assert/strict')
const { test } = require('node:test')
const { harness, flush, load } = require('./helpers/lyric-runtime.cjs')
const { jsx, elements } = require('./helpers/react.cjs')

const renderWordLine = async(t, {
  inactiveColor = '#444', activeColor = '#fff', opacity = 60, align = 'left', installed = true, wordMode = true,
  text = 'hello world', timed = '<0,500>hello<500,500> world',
} = {}) => {
  const h = await harness()
  const { host } = h
  const screen = host.frame(); const row = host.frame(); const word = host.frame()
  t.after(() => { host.unmount(word); host.unmount(row); host.unmount(screen) })
  const settings = {
    'playDetail.isWordByWordLyric': wordMode,
    'playDetail.style.align': align,
    'playDetail.style.lyricColor': inactiveColor,
    'playDetail.style.lyricActiveColor': activeColor,
    'playDetail.style.lyricOpacity': opacity,
    'playDetail.vertical.style.lrcFontSize': 220,
  }
  const Lyric = load('src/screens/PlayDetail/components/Lyric.tsx', {
    react: host.react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': {
      View: 'View',
      FlatList: 'FlatList',
      Text: 'Text',
      Platform: { OS: 'android' },
      UIManager: { getViewManagerConfig: name => installed && name === 'LXWordLyricSweep' ? {} : null },
      requireNativeComponent: name => { assert.ok(installed); return name },
    },
    '@/plugins/lyric': h.api,
    '@/store/theme/hook': { useTheme: () => ({}) },
    '@/store/setting/hook': { useSettingValue: key => settings[key] },
    '@/utils/tools': { createStyle: value => value },
    '@/utils/pixelRatio': { setSpText: value => value },
    './PlayLine': { default: 'PlayLine' },
    './useLyricScroll': { useLyricScroll: () => ({ ready: true }) },
    './lrcColors': load('src/screens/PlayDetail/components/lrcColors.ts'),
  }).default
  const page = () => host.render(screen, () => Lyric({ fontSizeSetting: 'playDetail.vertical.style.lrcFontSize' }))
  const render = () => {
    const flat = elements(page(), 'FlatList')[0].props
    const item = flat.renderItem({ item: flat.data[0], index: 0 })
    const line = host.render(row, () => item.type(item.props))
    const child = elements(line, 'View')[0].props.children[0]
    return typeof child.type === 'function' ? host.render(word, () => child.type(child.props)) : child
  }
  h.api.setLyric(`[00:01.000]${text}`, '', '', `[00:01.000]${timed}`)
  h.setPosition(1150); h.api.play(1150)
  page(); await flush()
  return { h, word, render }
}

test('a single held character has a continuous range and no per-frame React updates', async t => {
  const { h, word, render } = await renderWordLine(t, { text: '唱', timed: '<0,1000>唱' })
  const sweep = render()
  assert.equal(sweep.type, 'LXWordLyricSweep')
  assert.deepEqual(Array.from(sweep.props.timings), [1, 1000, 2000])
  assert.deepEqual({ ...sweep.props.clock }, { at: 0, time: 1250, rate: 1 })
  h.advance(250)
  assert.equal(word.dirty, false)
  assert.equal(h.tasks.size, 0)
  h.api.pause()
  assert.deepEqual({ ...render().props.clock }, { at: 250, time: 1500, rate: 0 })
  h.api.seek(1000)
  assert.deepEqual({ ...render().props.clock }, { at: 250, time: 1100, rate: 0 })
  h.api.setPlaybackRate(2); h.api.play(1000)
  assert.deepEqual({ ...render().props.clock }, { at: 250, time: 1200, rate: 2 })
  assert.equal(render().props.timings, sweep.props.timings)
})

test('both text layers share one layout and keep the user colors, opacity and alignment', async t => {
  for (const align of ['left', 'center', 'right']) {
    const { render } = await renderWordLine(t, { inactiveColor: 'rgba(0, 0, 0, 0.8)', activeColor: 'rgb(1,2,3)', align })
    const sweep = render()
    assert.deepEqual(Array.from(sweep.props.timings), [5, 1000, 1500, 11, 1500, 2000])
    const layers = elements(sweep, 'Text')
    assert.equal(layers.length, 2)
    const [base, active] = layers.map(layer => layer.props)
    assert.equal(base.style.color, 'rgba(0, 0, 0, 0.8)')
    assert.equal(base.style.opacity, 0.6)
    assert.equal(active.style.color, 'rgb(1,2,3)')
    assert.equal(active.style.opacity, 1)
    assert.equal(active.style.position, 'absolute')
    assert.equal(active.style.left, 0)
    assert.equal(active.style.right, 0)
    assert.equal(active.style.top, 0)
    assert.equal(active.style.bottom, 0)
    assert.equal(active.accessible, false)
    assert.equal(active.importantForAccessibility, 'no-hide-descendants')
    for (const layer of [base, active]) {
      assert.equal(layer.children, 'hello world')
      assert.equal(layer.style.textAlign, align)
      assert.equal(layer.style.lineHeight, base.style.lineHeight)
      assert.equal(layer.style.fontSize, 22)
      assert.equal(layer.textBreakStrategy, 'simple')
    }
  }
})

test('UTF-16 offsets span whole runs, keeping spaces, combining marks and emoji intact', async t => {
  const text = '你🙂 e\u0301 好'
  const { render } = await renderWordLine(t, { text, timed: '<0,500>  你🙂 <800,1000>e\u0301 好 ' })
  const sweep = render()
  assert.deepEqual(Array.from(sweep.props.timings), [4, 1000, 1500, 8, 1800, 2800])
  assert.deepEqual(elements(sweep, 'Text').map(layer => layer.props.children), [text, text])
})

test('matching colors still use opacity, with no forced decoration at full opacity', async t => {
  const colors = { inactiveColor: '#fff', activeColor: '#fff' }
  const { render } = await renderWordLine(t, colors)
  assert.deepEqual(elements(render(), 'Text').map(layer => layer.props.style.opacity), [0.6, 1])
  const full = await renderWordLine(t, { ...colors, opacity: 100 })
  const line = full.render()
  assert.equal(line.type, 'Text')
  assert.equal(line.props.children, 'hello world')
  assert.equal(line.props.style.color, '#fff')
  assert.equal(line.props.style.opacity, 1)
  assert.equal(line.props.style.textDecorationLine, undefined)
})

test('old APKs, disabled word mode and mismatched text fall back to a regular active line', async t => {
  for (const options of [{ installed: false }, { wordMode: false }, { timed: '<0,1000>different' }]) {
    const { h, render } = await renderWordLine(t, options)
    const line = render()
    assert.equal(line.type, 'Text')
    assert.equal(line.props.children, 'hello world')
    assert.equal(line.props.style.color, '#fff')
    if (!options.timed) assert.equal(h.wordLineReads(), 0)
    assert.equal(h.tasks.size, 0)
  }
})
