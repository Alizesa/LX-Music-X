const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load, flush, deferred } = require('./helpers/load.cjs')

// Real session, paging, cancellation and durable-cache queue; only the transport and disk are replaced.
const harness = ({ page, web, sdk, initial, beforeItem, beforeWrite, beforeDrop, convert = info => ({ id: info.songmid }) } = {}) => {
  const calls = []; const writes = []; const cancelled = []; const disk = new Map(); let index = {}
  if (initial) { disk.set('42', { savedAt: 1, songs: initial }); index['42'] = { savedAt: 1, count: initial.length } }
  const data = {
    getQQMusicCookie: async() => 'uin=o0000000123; qm_keyst=Q_FIXTURE',
    getQQMusicUser: async() => null,
    getQQMusicPlaylistSongsCache: async() => ({}),
    removeQQMusicPlaylistSongsCache: async() => {},
    getQQMusicPlaylistSongsItemKeys: async() => Array.from(disk.keys(), k => 'item:' + k),
    getQQMusicPlaylistSongsItemPrefix: () => 'item:',
    getQQMusicPlaylistSongsItemKey: k => 'item:' + k,
    getQQMusicPlaylistSongsIndex: async() => structuredClone(index),
    saveQQMusicPlaylistSongsIndex: async value => { index = structuredClone(value) },
    getQQMusicPlaylistSongsItem: async id => { const value = disk.get(id); await beforeItem?.(); return value },
    saveQQMusicPlaylistSongsItem: async(id, value) => { await beforeWrite?.(value); writes.push(value.songs); disk.set(id, value) },
    removeQQMusicPlaylistSongsItem: async id => { await beforeDrop?.(); disk.delete(id) },
  }
  const cache = load('src/core/qqMusicPlaylistSongsCache.ts', { '@/utils/data': data })
  const account = load('src/core/qqMusic.ts', {
    '@/utils/request': {
      httpFetch: (url, options) => {
        const offset = options.body?.playlist?.param.song_begin
        calls.push(offset ?? 'web')
        return {
          cancelHttp: () => cancelled.push(offset ?? 'web'),
          promise: (async() => ({ statusCode: 200, body: offset == null ? await web() : await page(offset) }))(),
        }
      },
    },
    '@/utils/data': data,
    '@/utils': { toNewMusicInfo: convert },
    '@/utils/musicSdk': { default: { tx: { songList: sdk ?? {} } } },
    './qqMusicPlaylistSongsCache': cache,
    '@react-native-cookies/cookies': {},
    './qqMusicCookie': load('src/core/qqMusicCookie.ts'),
    './qqMusicLogin': { hasQQMusicRefreshCredential: () => false },
    './qqMusicProfile': {},
  }, { global: { i18n: { t: x => x } } })
  return { account, cache, calls, writes, cancelled, disk, read: (signal, force = false) => account.loadQQPlaylistSongs('42', force, signal) }
}
const response = (offset, total, prefix = '') => ({ code: 0, playlist: { code: 0, data: { total_song_num: total, songlist: Array.from({ length: Math.min(100, total - offset) }, (_, i) => ({ mid: prefix + (i + offset + 1), title: 'Fixture' })) } } })

test('a QQ playlist preserves the confirmed standard size separately from its playback placeholder', async() => {
  const body = response(0, 2)
  body.playlist.data.songlist[0].file = { media_mid: 'media', size_128mp3: 2200000 }
  const h = harness({ page: async() => body, convert: item => ({ ...item, id: item.songmid }) })
  const [known, sparse] = await h.read()
  assert.ok(Number.parseFloat(known._types['128k'].size) > 0)
  assert.equal(known.types[0].size, known._types['128k'].size)
  assert.equal(sparse._types['128k'].size, '')
})

test('six abandoned ordinary playlist reads cancel page two without paging or saving late results', async() => {
  const gate = deferred()
  const h = harness({ page: async offset => { if (offset) await gate.promise; return response(offset, 800) } })
  for (let i = 0; i < 6; i++) {
    const controller = new AbortController(); const pending = h.read(controller.signal)
    await flush(); controller.abort(); await assert.rejects(pending)
  }
  gate.resolve(); await flush()
  assert.deepEqual(h.calls, Array(6).fill([0, 100]).flat()); assert.deepEqual(h.cancelled, Array(6).fill(100)); assert.deepEqual(h.writes, [])
})

test('two screens and a non-screen consumer share the fetch and one write; leaving both screens does not abort the survivor', async() => {
  const gate = deferred(); const save = deferred()
  const h = harness({ page: async offset => { if (offset) await gate.promise; return response(offset, 101) }, beforeWrite: () => save.promise })
  const a = new AbortController(); const b = new AbortController()
  const first = h.read(a.signal); const second = h.read(b.signal, true); const independent = h.read()
  await flush(); a.abort(); b.abort(); await Promise.all([assert.rejects(first), assert.rejects(second)])
  gate.resolve(); const rows = await independent; assert.equal(rows.length, 101)
  assert.equal(await h.read(), rows, 'join the completed read while its cache write is blocked')
  assert.deepEqual(h.calls, [0, 100]); assert.deepEqual(h.cancelled, [])
  save.resolve(); await flush(); assert.equal(h.writes.length, 1)
})

test('a refresh joining a disk lookup bypasses that snapshot, and a later refresh wins over an older pending write', async() => {
  const disk = deferred(); const write = deferred(); let n = 0
  const h = harness({ initial: [{ id: 'old' }], beforeItem: () => disk.promise, page: async() => response(0, 1, String(++n) + '-'), beforeWrite: () => write.promise })
  const first = h.read(); await flush(); const force = h.read(undefined, true); await flush(); disk.resolve()
  assert.equal((await first)[0].id, '1-1'); assert.equal((await force)[0].id, '1-1'); await flush()
  const newer = await h.read(undefined, true); assert.equal(newer[0].id, '2-1')
  write.resolve(); await flush(); assert.equal(h.disk.get('42').songs[0].id, '2-1')
})

test('writing a playlist invalidates its in-flight fetch and a fresh reader cannot resurrect the deleted disk entry', async() => {
  const stale = deferred(); const drop = deferred(); let n = 0
  const h = harness({ initial: [{ id: 'obsolete' }], page: async() => { if (++n === 1) await stale.promise; return response(0, 1, 'current-') }, beforeDrop: () => drop.promise })
  const old = h.read(undefined, true); const rejected = assert.rejects(old); await flush()
  const removing = h.cache.dropCachedPlaylistSongs('42'); const next = h.read(); await flush()
  drop.resolve(); await removing; assert.equal((await next)[0].id, 'current-1'); stale.resolve(); await rejected; await flush()
  assert.equal(h.writes.length, 1); assert.deepEqual(h.calls, [0, 0])
})

for (const channel of ['web', 'sdk']) {
  test(`aborting the ${channel} fallback cannot try another channel or save`, async() => {
    const gate = deferred(); let sdkSignal
    const h = harness({ page: async() => { throw Error('modern route offline') }, web: async() => { if (channel === 'web') await gate.promise; return {} }, sdk: { getListDetail() { sdkSignal = this.requestSignal; return gate.promise.then(() => ({ list: [] })) } } })
    const controller = new AbortController(); const read = h.read(controller.signal); await flush()
    controller.abort(); await assert.rejects(read); gate.resolve(); await flush()
    assert.deepEqual(h.calls, [0, 'web']); assert.equal(sdkSignal?.aborted, channel === 'web' ? undefined : true); assert.deepEqual(h.writes, [])
  })
}

test('write verification does not join a page fetch started before the write', async() => {
  const gate = deferred(); let reads = 0
  const h = harness({ page: async() => { if (++reads === 1) { await gate.promise; return response(0, 1, 'old-') }; return response(0, 1, 'new-') } })
  const controller = new AbortController(); const old = h.read(controller.signal, true); await flush()
  const verified = await h.account.getQQMusicPlaylistSongs('uin=123; qm_keyst=Q_FIXTURE', '42')
  assert.equal(verified[0].id, 'new-1'); controller.abort(); await assert.rejects(old); gate.resolve(); await flush()
  assert.deepEqual(h.calls, [0, 0]); assert.deepEqual(h.writes, [])
})

test('six real QQ page unmounts release their first-page rows before the stalled transport settles', () => {
  const script = `const assert = require('node:assert/strict')
    const { load, deferred, flush } = require('./tests/helpers/load.cjs'); const { hookHost, jsx, elements } = require('./tests/helpers/react.cjs')
    const harness = ${harness.toString()}; const response = ${response.toString()}
    ;(async() => {
      const gate = deferred(), refs = [], h = harness({ page: async offset => { if (offset) await gate.promise; return response(offset, 800) }, convert: info => {
        const song = { id: info.songmid }; refs.push(new WeakRef(song)); return song
      } })
      const host = hookHost(), t = key => key
      const ui = Object.fromEntries(['PageContent','common/StatusBar','SimpleHeader','player/PlayerBar','OnlineList','common/Text','common/ImageBackground','common/Icon','common/IconAction','common/PlusMinusIcon'].map(name=>['@/components/'+name,{default:name}]))
      const Page = load('src/screens/QQPlaylist/index.tsx', { ...ui, react:host.react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{View:'View'},
        '@/utils/hooks/useScreenVisible':{useScreenVisible:host.visible},'@/utils/hooks':{},'@/utils/tools':{createStyle:x=>x,toast:msg=>assert.fail(String(msg))},'@/lang':{useI18n:()=>t},'@/utils/pixelRatio':{scaleSizeW:x=>x},
        '@/core/common':{setComponentId(){}},'@/config/constant':load('src/config/constant.ts'),'@/core/list':{},'@/core/player/player':{},'@/core/qqMusicDailyPosition':{},'@/utils/data':{},'@/core/qqMusicHome':{},'@/core/qqMusicFavorite':{},'@/core/qqMusic':h.account }).default
      for(let i=0;i<6;i++) { const f=host.frame();f.connect=tree=>{elements(tree,'OnlineList')[0].props.ref.current={setStatus(){},setList(){throw Error('hidden write')}}};
        host.render(f,()=>Page({componentId:String(i),info:{id:'42',name:'fixture',subscribed:false}})); await flush(); host.unmount(f) }
      for(let i=0;i<8;i++){await flush();global.gc()};assert.equal(refs.length,600);assert.equal(refs.filter(r=>r.deref()).length,0)
      assert.deepEqual(h.cancelled,Array(6).fill(100));gate.resolve();await flush();assert.equal(h.calls.length,12);assert.equal(h.writes.length,0)
    })().catch(e=>{console.error(e);process.exitCode=1})`
  const child = require('node:child_process').spawnSync(process.execPath, ['--expose-gc', '-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 20000 })
  assert.equal(child.status, 0, child.stderr || child.stdout)
})
