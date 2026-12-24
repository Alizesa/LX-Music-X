const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load, flush, deferred } = require('./helpers/load.cjs')
const { hookHost, elements } = require('./helpers/react.cjs')
const jsx = (type, props, key) => ({ type, props, key })
const jsxRuntime = { jsx, jsxs: jsx, Fragment: 'Fragment' }

const searchList = () => {
  const h = hookHost(); const frame = h.frame(); const ref = { current: null }
  const loads = []; const held = []; const released = []
  const requests = load('src/core/search/request.ts')
  const List = load('src/screens/Home/Views/Search/List.tsx', {
    react: h.react,
    'react/jsx-runtime': jsxRuntime,
    './MusicList': { default: 'music' },
    './SonglistList': { default: 'songlist' },
    './SingerList': { default: 'singer' },
    './AlbumList': { default: 'album' },
    './BlankView': { default: 'blank' },
    '@/utils/hooks/useScreenVisible': { useScreenVisible: h.visible },
    '@/core/search/request': requests,
    '@/core/search/cache': { retainSearchResults(kind, source) { held.push([kind, source]); return covered => released.push(covered) } },
  }).default
  frame.connect = tree => { if (tree) tree.props.ref.current = { show() {}, loadList: (...args) => loads.push(args) } }
  return { h, frame, ref, loads, held, released, requests, render: () => h.render(frame, () => List({}, ref)) }
}

test('covering search unmounts every result kind and releases its lease; return restores only the submitted dataset and its offset', () => {
  for (const kind of ['music', 'songlist', 'singer', 'album']) {
    const p = searchList(); p.render(); p.ref.current.loadList('one', 'tx', kind)
    const first = p.render(); first.props.scrollOffset.current = 870
    p.frame.visible = false; assert.equal(p.render(), null); assert.deepEqual(p.released, [true])
    p.frame.visible = true; const back = p.render(); assert.equal(back.key, first.key); assert.equal(back.props.scrollOffset.current, 870)
    assert.deepEqual(p.loads, [['one', 'tx'], ['one', 'tx']]); assert.deepEqual(p.held, [[kind, 'tx'], [kind, 'tx']])
    p.ref.current.loadList('two', 'tx', kind); const next = p.render()
    assert.notEqual(next.key, first.key); assert.equal(next.props.scrollOffset.current, 0)
    p.ref.current.loadList('two', 'tx', kind); assert.equal(p.render().key, next.key)
    p.h.unmount(p.frame); assert.equal(p.released.at(-1), false)
  }
})

test('return during a matching search waits for its existing page, but a subsequent hide cannot trigger a stale load', async() => {
  const p = searchList(); p.render(); p.ref.current.loadList('term', 'tx', 'music'); p.render()
  const req = p.requests.beginSearchRequest('music', 'tx', 'term')
  const cover = () => { p.frame.visible = false; p.render() }; const back = () => { p.frame.visible = true; p.render() }
  cover(); back(); cover(); back(); assert.equal(p.loads.length, 1)
  p.requests.finishSearchRequest('music', req); await flush(); assert.equal(p.loads.length, 2)
  const next = p.requests.beginSearchRequest('music', 'tx', 'term'); cover(); back(); cover()
  p.requests.finishSearchRequest('music', next); await flush(); assert.equal(p.loads.length, 2)
  p.h.unmount(p.frame)
})

test('a remounted list restores its offset when data and layout are ready and user dragging takes over', () => {
  const h = hookHost(); const frame = h.frame(); const offsets = []; const saved = { current: 950 }
  const ref = { current: { scrollToOffset: ({ offset }) => offsets.push(offset) } }
  const api = load('src/utils/hooks/useListScrollRestore.ts', { react: h.react }, { requestAnimationFrame: () => 1, cancelAnimationFrame() {} })
  const render = ready => h.render(frame, () => api.useListScrollRestore(ref, true, ready, saved))
  let props = render(false); props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } }); assert.equal(saved.current, 950)
  props = render(true); props.onLayout({ nativeEvent: { layout: { height: 400 } } }); props.onContentSizeChange(300, 2000)
  assert.deepEqual(offsets, [950]); props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 450 } } })
  props.onContentSizeChange(300, 2200); assert.deepEqual(offsets, [950]); assert.equal(saved.current, 450); h.unmount(frame)
})

test('the lyric FlatList starts a fresh measurement table only on dataset change, not a progress tick', () => {
  const h = hookHost(); const frame = h.frame(); let line = 0; let lines = [{ text: 'old text' }]
  const Lyric = load('src/screens/PlayDetail/components/Lyric.tsx', {
    react: h.react,
    'react/jsx-runtime': jsxRuntime,
    'react-native': { FlatList: 'FlatList', View: 'View', Text: 'Text', Platform: { OS: 'android' }, UIManager: { getViewManagerConfig: () => null } },
    '@/plugins/lyric': { useLrcSet: () => lines, useLrcPlay: () => ({ line }) },
    '@/store/setting/hook': { useSettingValue: () => false },
    '@/store/theme/hook': { useTheme: () => ({}) },
    '@/utils/tools': { createStyle: x => x },
    '@/utils/pixelRatio': { setSpText: value => value },
    './PlayLine': {},
    './useLyricScroll': { useLyricScroll: () => ({}) },
    './lrcColors': { resolveLrcColors: () => ({ color: '#fff', translationColor: '#ddd', opacity: 1, translationOpacity: 0.6 }) },
  }).default
  const list = () => elements(h.render(frame, () => Lyric({ fontSizeSetting: 'size' })), 'FlatList')[0]
  const first = list(); line++; assert.equal(list().key, first.key)
  assert.equal(first.props.keyExtractor(lines[0], 0), '0')
  assert.ok(first.props.initialNumToRender >= 30)
  assert.ok(first.props.windowSize <= 5)
  assert.ok(first.props.maxToRenderPerBatch <= 8)
  const seen = new Set([first.key]); for (let i = 0; i < 100; i++) { lines = [{ text: 'next' + i }]; seen.add(list().key) }
  assert.equal(seen.size, 101); h.unmount(frame)
})

test('the player entry coalesces rapid taps, pops to the existing player, and unlocks after native navigation errors', async() => {
  const ids = {}; const frames = []; const calls = []; const first = deferred(); const interrupted = deferred(); const last = deferred()
  const outcomes = [first.promise, ...Array.from({ length: 10 }, () => Promise.resolve()), interrupted.promise, last.promise]
  const nav = load('src/navigation/navigation.ts', {
    'react-native-navigation': { Navigation: { push: (id, spec) => { calls.push(['push', id, spec.component.name]); return outcomes.shift() }, popTo: id => { calls.push(['popTo', id]); return outcomes.shift() } } },
    './screenNames': load('src/navigation/screenNames.ts'),
    '@/store/common/state': { default: { componentIds: ids } },
    '@/store/theme/state': { default: { theme: {} } },
    '@/config/constant': load('src/config/constant.ts'),
    '@/utils/windowSizeTools': { windowSizeTools: { getSize: () => ({ width: 400 }) } },
    './utils': { getStatusBarStyle: () => 'dark' },
  }, { requestAnimationFrame: cb => { frames.push(cb) } })
  const press = () => nav.pushPlayDetailScreen('home')
  press(); press(); assert.equal(frames.length, 1); const work = frames.shift()(); press(); assert.equal(frames.length, 0)
  first.resolve(); await work; ids.playDetail = 'player-1'
  for (let i = 0; i < 10; i++) { press(); await frames.shift()() }
  assert.equal(calls.filter(c => c[0] === 'push').length, 1); assert.equal(calls.filter(c => c[1] === 'player-1').length, 10)
  press(); const failed = frames.shift()(); interrupted.reject(Error('transition interrupted')); await failed
  delete ids.playDetail; press(); const fresh = frames.shift()(); last.resolve(); await fresh
  assert.equal(calls.at(-1)[0], 'push')
})

test('a restored single-source playlist search uses its own page limit rather than a different aggregate cursor', async() => {
  const h = hookHost(); const frame = h.frame(); const ref = { current: null }; const statuses = []; const pages = []
  const info = { page: 2, total: 90, limit: 30, list: [{ id: 'cached' }] }
  const List = load('src/screens/Home/Views/Search/SonglistList.tsx', {
    react: h.react,
    'react/jsx-runtime': jsxRuntime,
    '@/screens/Home/Views/SongList/components/Songlist': { default: 'Grid' },
    '@/store/search/songlist/state': { default: { listInfos: { kw: info }, maxPages: { kw: 1, all: 1 } } },
    '@/core/search/songlist': { search: async(_text, page) => { pages.push(page); if (page > 1) info.page = page; return info.list } },
  }).default
  frame.connect = tree => { tree.props.ref.current = { setList() {}, setStatus: status => statuses.push(status) } }
  const tree = h.render(frame, () => List({ scrollOffset: { current: 0 } }, ref)); await ref.current.loadList('term', 'kw')
  assert.equal(statuses.at(-1), 'idle'); tree.props.onLoadMore(); await flush()
  assert.deepEqual(pages, [1, 3]); assert.equal(statuses.at(-1), 'end'); h.unmount(frame)
})
