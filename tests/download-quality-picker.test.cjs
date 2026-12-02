const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load, deferred, flush } = require('./helpers/load.cjs')
const { jsx, hookHost, elements } = require('./helpers/react.cjs')

const picker = (read = async song => song) => {
  const host = hookHost(); const frame = host.frame()
  const probes = []; const added = []; let confirmations = 0
  const Component = load('src/components/DownloadQualityPicker.tsx', {
    react: host.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ScrollView: 'ScrollView', View: 'View' },
    '@/components/common/Loading': { default: 'Loading' },
    '@/components/common/MenuRow': { default: 'MenuRow' },
    '@/components/common/Text': { default: 'Text' },
    '@/core/downloadCatalog': { prepareDownloadMusicInfo: (song, signal) => { probes.push({ song, signal }); return read(song, signal) } },
    '@/core/downloadQuality': load('src/core/downloadQuality.ts'),
    '@/core/download': { addTasks: async(list, quality) => { added.push({ list, quality }) } },
    '@/lang': { useI18n: () => key => key },
    '@/store/theme/hook': { useTheme: () => ({}) },
    '@/utils/tools': { createStyle: styles => styles, toast() {} },
  }).default
  return {
    probes,
    added,
    confirmations: () => confirmations,
    render: target => host.render(frame, () => Component({ target, onConfirm: () => { confirmations++ } })),
    close: () => host.unmount(frame),
  }
}
const song = (id, map = {}) => ({ id, name: id, source: 'tx', meta: { _qualitys: map } })
const rows = tree => elements(tree, 'MenuRow')
const labels = tree => rows(tree).map(row => row.props.label)
const all = ['FLAC 24-bit', 'FLAC', '320 kbps', '128 kbps']

test('a single download offers only the detected tiers and submits the probed snapshot once', async() => {
  const gate = deferred(); const h = picker(() => gate.promise)
  const original = song('one', { flac24bit: { size: '' } })
  const prepared = song('one', { flac24bit: { size: '0 B' }, flac: { size: '20 MiB' }, '128k': { size: null } })
  let tree = h.render(original)
  assert.equal(elements(tree, 'Loading').length, 1)
  assert.deepEqual(labels(tree), [])
  gate.resolve(prepared); await flush(); tree = h.render(original)
  assert.deepEqual(labels(tree), ['FLAC', '128 kbps'])
  assert.equal(h.probes.length, 1)
  assert.equal(h.added.length, 0)
  rows(tree)[0].props.onPress(); rows(tree)[1].props.onPress()
  assert.equal(h.added.length, 1); assert.equal(h.confirmations(), 1)
  assert.equal(h.added[0].list[0], prepared); assert.equal(h.added[0].quality, 'flac')
  h.close()
})

test('multi-select offers all tiers immediately, even with only one selected track, without probing', () => {
  for (const selected of [[song('only')], [song('a', { '128k': { size: '' } }), song('b')]]) {
    const h = picker(); const tree = h.render(selected)
    assert.deepEqual(labels(tree), all); assert.equal(h.probes.length, 0); assert.equal(h.added.length, 0)
    rows(tree)[0].props.onPress()
    assert.equal(h.added[0].list, selected); assert.equal(h.added[0].quality, 'flac24bit')
    assert.equal(h.probes.length, 0); h.close()
  }
})

test('an unavailable catalog falls back to song metadata, or offers an explicit choice when nothing is known', async() => {
  for (const [track, expected] of [
    [song('known', { '320k': { size: '' } }), ['320 kbps']],
    [song('standard', { '128k': { size: '4 MiB' } }), ['128 kbps']],
    [song('placeholder', { '128k': { size: '' } }), all],
    [song('unknown'), all],
  ]) {
    const h = picker(async() => { throw Error('offline') })
    h.render(track); await flush(); const tree = h.render(track)
    assert.deepEqual(labels(tree), expected)
    if (track.id === 'unknown') assert.equal(elements(tree, 'Text')[0].props.children, 'download_quality_unknown')
    h.close(); assert.equal(h.added.length, 0)
  }
  const h = picker()
  const track = { ...song('legacy'), source: 'kw', meta: { qualitys: [{ type: 'flac', size: null }] } }
  assert.deepEqual(labels(h.render(track)), ['FLAC']); assert.equal(h.probes.length, 0); h.close()
})

test('switching tracks or closing the picker aborts a pending probe and ignores its late result', async() => {
  const gates = [deferred(), deferred()]; let i = 0
  const h = picker(() => gates[i++].promise)
  const first = song('first'); const next = song('next')
  h.render(first); h.render(next)
  assert.equal(h.probes[0].signal.aborted, true)
  gates[0].resolve(first); await flush()
  assert.deepEqual(labels(h.render(next)), [])
  h.close(); assert.equal(h.probes[1].signal.aborted, true)
  gates[1].resolve(next); await flush()
  assert.equal(h.added.length, 0); assert.equal(h.confirmations(), 0)
})
