const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./helpers/load.cjs')
const { hookHost } = require('./helpers/react.cjs')

const jsx = (type, props, key) => ({ type, props, key })
const find = (tree, type) => {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(child => find(child, type))
  return [...(tree.type === type ? [tree] : []), ...find(tree.props?.children, type)]
}

const renderWordLine = ({ inactiveColor, activeColor, time = 1250 }) => {
  const host = hookHost(); host.react.useLayoutEffect = host.react.useEffect
  const frame = host.frame()
  const lines = [{
    time: 1000,
    text: 'hello world',
    extendedLyrics: [],
    words: [
      { text: 'hello', start: 1000, end: 1500 },
      { text: ' world', start: 1500, end: 2000 },
    ],
  }]
  const Lyric = load('src/screens/PlayDetail/components/Lyric.tsx', {
    react: host.react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', FlatList: 'FlatList', Text: 'RNText' },
    '@/plugins/lyric': {
      useLrcSet: () => lines,
      useLrcPlay: () => ({ line: 0 }),
      useLrcWordClock: () => time,
    },
    '@/store/theme/hook': { useTheme: () => ({ 'c-primary': activeColor, 'c-350': inactiveColor, 'c-300': inactiveColor }) },
    '@/store/setting/hook': {
      useSettingValue: key => key === 'playDetail.isWordByWordLyric'
        ? true
        : key === 'playDetail.style.align'
          ? 'left'
          : key.includes('FontSize') ? 220 : key.includes('Opacity') ? 60 : false,
    },
    '@/components/common/Text': { default: 'Text', AnimatedColorText: 'AnimatedText' },
    '@/utils/tools': { createStyle: value => value },
    '@/utils/pixelRatio': { setSpText: value => value },
    './PlayLine': { default: 'PlayLine' },
    './useLyricScroll': { useLyricScroll: () => ({ flatListRef: { current: null }, playLineRef: { current: null }, ready: true }) },
    './lrcColors': {
      resolveLrcColors: ({ active }) => ({
        color: active ? activeColor : inactiveColor,
        translationColor: active ? activeColor : inactiveColor,
        opacity: active ? 1 : 0.6,
        translationOpacity: active ? 1 : 0.6,
      }),
    },
  }, {}).default
  const tree = host.render(frame, () => Lyric({ fontSizeSetting: 'playDetail.vertical.style.lrcFontSize' }))
  const flat = find(tree, 'FlatList')[0]
  const item = flat.props.renderItem({ item: lines[0], index: 0 })
  const cell = host.render(host.frame(), () => item.type(item.props))
  const line = find(cell, 'View')[0]
  const wordElement = (Array.isArray(line.props.children) ? line.props.children : [line.props.children])
    .find(child => typeof child?.type === 'function')
  const wordFrame = host.frame()
  const wordTree = host.render(wordFrame, () => wordElement.type(wordElement.props))
  const spans = find(wordTree, 'RNText')
  return {
    host,
    frame,
    spans,
    close: () => { host.unmount(wordFrame); host.unmount(frame) },
  }
}

test('sung characters use the active style while the rest keep the unplayed color and opacity', () => {
  const h = renderWordLine({ inactiveColor: 'rgba(0, 0, 0, 1)', activeColor: 'rgba(0, 0, 0, 1)' })
  assert.equal(h.spans.length, 11)
  assert.equal(h.spans[2].props.style.color, 'rgba(0, 0, 0, 1.000)')
  assert.equal(h.spans[3].props.style.color, 'rgba(0, 0, 0, 0.600)')
  h.close()
})

test('word progress switches between both configured colors and their opacity', () => {
  const h = renderWordLine({ inactiveColor: 'rgb(100,100,100)', activeColor: 'rgb(1,2,3)' })
  assert.equal(h.spans.length, 11)
  assert.equal(h.spans[2].props.style.color, 'rgba(1, 2, 3, 1.000)')
  assert.equal(h.spans[3].props.style.color, 'rgba(100, 100, 100, 0.600)')
  h.close()
})
