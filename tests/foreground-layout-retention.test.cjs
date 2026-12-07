const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { EventEmitter } = require('node:events')
const { transformSync } = require('@babel/core')
const { hookHost, elements } = require('./helpers/react.cjs')
const { load, flush } = require('./helpers/load.cjs')

const rnRequire = createRequire(require.resolve('react-native/package.json'))
const metricsPath = rnRequire.resolve('@react-native/virtualized-lists/Lists/ListMetricsAggregator.js')
const metricsModule = { exports: {} }
const { code } = transformSync(fs.readFileSync(metricsPath, 'utf8'), {
  filename: metricsPath,
  configFile: false,
  babelrc: false,
  plugins: ['@babel/plugin-transform-flow-strip-types', '@babel/plugin-transform-modules-commonjs'],
})
vm.runInNewContext(code, {
  module: metricsModule,
  exports: metricsModule.exports,
  require: name => name === 'invariant' ? assert.ok : name === './VirtualizeUtils' ? {} : require(name),
})
const Metrics = metricsModule.exports.default
const jsx = (type, props, key) => ({ type, props, key })
const common = host => ({
  react: host.react,
  'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
  'react-native': { FlatList: 'FlatList', View: 'View', TouchableOpacity: 'TouchableOpacity' },
  '@/components/common/Text': {},
  '@/components/common/Image': {},
  '@/store/theme/hook': { useTheme: () => ({}) },
  '@/lang': { useI18n: () => key => key },
  '@/utils/tools': { createStyle: style => style },
})

const layoutDriver = () => {
  let key; let metrics = new Metrics()
  return (flat, listKey = flat.key) => {
    if (key !== listKey) { metrics = new Metrics(); key = listKey }
    assert.equal(flat.props.getItemLayout, undefined, 'the rows can have variable height')
    flat.props.data.forEach((item, index) => {
      const cellKey = flat.props.keyExtractor(item, index)
      metrics.notifyCellLayout({ cellIndex: index, cellKey, orientation: { horizontal: false, rtl: false }, layout: { x: 0, y: index * 80, width: 240, height: 80 } })
      metrics.notifyCellUnmounted(cellKey)
    })
    return metrics._cellMetrics.size
  }
}

const song = (id, playedAt = 0) => ({ musicInfo: { id, name: id, singer: 's', meta: {} }, playedAt })
const historyScreen = (initial = []) => {
  const h = hookHost(); const parent = h.frame(); const events = new EventEmitter()
  const offsets = []; const rafs = new Map(); let nextFrame = 0
  const scroll = load('src/utils/hooks/useListScrollRestore.ts', { react: h.react }, {
    requestAnimationFrame: callback => { rafs.set(++nextFrame, callback); return nextFrame },
    cancelAnimationFrame: id => rafs.delete(id),
  })
  const Screen = load('src/screens/PlayHistory/index.tsx', {
    ...common(h),
    '@/components/PageContent': { default: 'PageContent' },
    '@/components/common/StatusBar': { default: 'StatusBar' },
    '@/components/SimpleHeader': { default: 'SimpleHeader' },
    '@/components/player/PlayerBar': { default: 'PlayerBar' },
    '@/core/common': { setComponentId() {} },
    '@/config/constant': { COMPONENT_IDS: {} },
    '@/core/player/tempPlayList': {},
    '@/utils/data': { getPlayHistory: async() => initial },
    '@/utils/hooks/useScreenVisible': { useScreenVisible: h.visible },
    '@/utils/hooks/useListScrollRestore': scroll,
  }, { global: { app_event: events } }).default
  let child; let listKey
  const render = () => {
    const page = h.render(parent, () => Screen({ componentId: 'history' }))
    const body = page.props.children.find(node => typeof node?.type === 'function')
    if (!body) {
      if (child) { h.unmount(child); child = undefined }
      return { flat: elements(page, 'FlatList')[0] }
    }
    if (!child || body.key !== listKey) {
      if (child) h.unmount(child)
      child = h.frame()
      child.connect = tree => {
        elements(tree, 'FlatList')[0].props.ref.current = { scrollToOffset: ({ offset }) => offsets.push(offset) }
      }
      listKey = body.key
    }
    return { key: listKey, flat: elements(h.render(child, () => body.type(body.props)), 'FlatList')[0] }
  }
  return { parent, render, offsets, update: rows => { events.emit('playHistoryUpdate', rows); return render() } }
}

test('history replays reuse row keys and are not treated as a new layout dataset', async() => {
  const h = historyScreen([song('same', 1)])
  h.render()
  await flush()
  const read = layoutDriver()
  const initial = h.render()
  for (let i = 1; i <= 200; i++) {
    const { flat, key } = h.update([song('same', i)])
    assert.equal(key, initial.key)
    assert.equal(read(flat, key), 1)
  }
})

test('rotating live history cannot accumulate expired layouts, and remounting restores its scroll offset', async() => {
  const h = historyScreen()
  h.render()
  await flush()
  const read = layoutDriver()
  let rows = Array.from({ length: 24 }, (_, i) => song(`old-${i}`))
  const initial = h.update(rows)
  initial.flat.props.onScroll({ nativeEvent: { contentOffset: { y: 700 } } })
  let previousKey = initial.key; let changes = 0
  for (let i = 0; i < 200; i++) {
    rows = [song(`new-${i}`, i), ...rows.slice(0, -1)]
    const { flat, key } = h.update(rows)
    assert.ok(read(flat, key) <= rows.length + 32, 'expired layout records must stay bounded')
    if (previousKey !== key) {
      changes++
      previousKey = key
      flat.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } })
      flat.props.onLayout({ nativeEvent: { layout: { height: 320 } } })
      flat.props.onContentSizeChange(240, rows.length * 80)
      assert.equal(h.offsets.at(-1), 700)
    }
  }
  assert.ok(changes > 0 && changes < 10, 'only meaningful churn should remount the list')
  h.parent.visible = false
  assert.equal(h.render().flat, undefined, 'covering the page releases the list instance')
})

test('playback detail singer layout keys change with the dataset, not with re-rendering a singer', async() => {
  const h = hookHost(); const frame = h.frame()
  let name = 'artist-0'
  const Singer = load('src/screens/PlayDetail/Vertical/Singer.tsx', {
    ...common(h),
    '@/utils/pixelRatio': { scaleSizeW: n => n },
    '@/utils': {},
    '@/navigation': {},
    '@/config/constant': {},
    '@/store/player/hook': {
      usePlayerMusicInfo: () => ({ singer: name }), usePlayMusicInfo: () => ({ musicInfo: null }),
    },
    '@/utils/musicSdk': { default: { tx: { musicSearch: { searchSinger: async name => ({ list: [{ name, mid: name }] }) } } } },
  }).default
  const render = () => elements(h.render(frame, () => Singer({ componentId: 'detail', active: true })), 'FlatList')[0]
  const read = layoutDriver()
  for (let i = 0; i < 200; i++) {
    name = `artist-${i}`
    render()
    await flush()
    const flat = render()
    assert.equal(flat.props.data[0].name, name)
    assert.equal(read(flat), 1)
    assert.equal(render().key, flat.key)
  }
})
