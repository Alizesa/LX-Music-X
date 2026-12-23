const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')
// The package ships a CommonJS main under type=module; execute that bundle directly in Node.
const playerContext = { module: { exports: {} }, setTimeout, clearTimeout }
vm.runInNewContext(fs.readFileSync(require.resolve('lrc-file-parser'), 'utf8'), playerContext)
const Lyric = playerContext.module.exports

const copy = value => value == null ? value : JSON.parse(JSON.stringify(value))
const flush = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve
  const promise = new Promise(_resolve => { resolve = _resolve })
  return { promise, resolve }
}
const load = (file, mocks = {}) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const context = {
    exports: {},
    AbortController,
    Buffer,
    console: { log() {}, warn() {}, error() {} },
    global: { i18n: { t: key => key } },
    require: name => {
      if (name === '@/utils/abortable' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/abortable.ts', { './message': mocks['@/utils/message'] ?? load('src/utils/message.ts') })
      if (name === '@/utils/abort' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/abort.ts')
      if (name === '@/utils/musicSdk/requestScope' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/musicSdk/requestScope.ts')
      if (name === '@/utils/playbackLog' && !Object.hasOwn(mocks, name)) return require('./helpers/playback-log.cjs')
      if (name === '@/core/musicUrlValidation' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/core/musicUrlValidation.ts', { '@/utils/nativeModules/remoteAudio': {} })
      if (name === '@/utils/qqMusicMembership' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/qqMusicMembership.ts')
      if (name === '@/utils/qqLyricText') return load('src/utils/qqLyricText.ts')
      if (name === '@/utils/lyricTime') return load('src/utils/lyricTime.ts')
      assert.ok(Object.hasOwn(mocks, name), `Unexpected import: ${name}`)
      return mocks[name]
    },
  }
  vm.runInNewContext(outputText, context, { filename: file })
  return context.exports
}

const constants = load('src/config/constant.ts')
const message = load('src/utils/message.ts')
const qrc = load('src/utils/musicSdk/tx/qrcDecode.js', { pako: require('pako') })
const sdkHarness = (respond = () => { throw new Error('Unexpected HTTP request') }) => {
  const requests = []
  let cancellations = 0
  const sdk = load('src/utils/musicSdk/tx/lyric.js', {
    he: require('he'),
    '@/config/constant': constants,
    '../../message': message,
    './qrcDecode': qrc,
    '../../request': {
      httpFetch: (url, options) => {
        const index = requests.length
        requests.push({ url, options: copy(options) })
        return {
          promise: Promise.resolve().then(() => respond(index, url, options)),
          cancelHttp: () => { cancellations++ },
        }
      },
    },
  }).default
  return { sdk, requests, cancellations: () => cancellations }
}
const parser = sdkHarness().sdk
const main = '[1000,1000]hello(1000,1000)'
const translated = '[00:01.00]译文'
const reply = body => ({ statusCode: 200, body })
const appReply = data => reply({ code: 0, req: { code: 0, data } })
const song = { songmid: '001EvkSS4O999t', songId: 101825875 }

test('unmatched introductory and middle translation lines do not consume the remaining lyrics', async() => {
  // Same timing pattern as 001EvkSS4O999t; fixture text is synthetic.
  const info = await parser.parseLyric(
    '[856,500]Title(856,500)\n[38054,1000]First(38054,1000)\n[41374,1000]Second(41374,1000)',
    '[00:00.00]署名\n[00:09.51]前奏\n[00:38.05]第一行\n[00:40.00]无对应行\n[00:41.37]第二行',
  )
  assert.equal(info.tlyric, '[00:38.054]第一行\n[00:41.374]第二行')
  assert.match(info.lxlyric, /\[00:38\.054\]<0,1000>First/)
  // Verify the actual player parser attaches the translations to both lyric formats.
  for (const lyric of [info.lyric, info.lxlyric]) {
    const player = new Lyric({ onPlay() {} })
    player.setLyric(lyric, [info.tlyric])
    assert.deepEqual(copy(player.lines.flatMap(line => line.extendedLyrics)), ['第一行', '第二行'])
  }
})

test('translation alignment handles minute boundaries, fractional precision and the 600ms limit', async() => {
  const info = await parser.parseLyric(
    '[59995,1000]First\n[70200,1000]Second\n[80300,1000]Third\n[90009,1000]Fourth',
    '[01:00.00]一\n[01:10.8]二\n[01:20.901]三\n[01:30.009]四',
  )
  assert.equal(info.tlyric, '[00:59.995]一\n[01:10.200]二\n[01:30.009]四')
})

test('alignment chooses the closest translation instead of the first acceptable one', async() => {
  const info = await parser.parseLyric('[10000,1000]Original', '[00:09.50]较远\n[00:10.20]最近')
  assert.equal(info.tlyric, '[00:10.000]最近')
})

test('placeholder and duplicate translations do not render as additional lyric lines', async() => {
  const info = await parser.parseLyric(
    '[1000,1000]First\n[5000,1000]Second\n[10000,1000]Third',
    '[00:01.00]///\n[00:05.00]Second\n[00:10.00]译文',
  )
  assert.equal(info.tlyric, '[00:10.000]译文')
})

test('plaintext, Base64 and QRC ciphertext produce the same lyric and translation', async() => {
  // Encrypted synthetic QRC text: [1000,1000]hello(1000,1000).
  const encrypted = 'd6a2be95d64473721567294db2d38051c347bd0903e95567b795ccc930340c8f'
  for (const encoded of [main, Buffer.from(main).toString('base64'), ` ${encrypted.toUpperCase()}\n`]) {
    const info = await parser.parseLyric(encoded, Buffer.from(translated).toString('base64'))
    assert.equal(info.lyric, '[00:01.000]hello')
    assert.equal(info.lxlyric, '[00:01.000]<0,1000>hello')
    assert.equal(info.tlyric, '[00:01.000]译文')
    assert.equal(info.qqLyricVersion, constants.QQ_LYRIC_CACHE_VERSION)
  }
})

test('XML entities, embedded newlines and romanized LRC survive decoding', async() => {
  const info = await parser.parseLyric(
    '<LyricInfo><Lyric_1 LyricContent="[1000,1000]&quot;hello&amp;bye&quot;(1000,1000)&#10;[4000,1000]next(4000,1000)" /></LyricInfo>',
    '<Lyric_1 LyricContent="[1000,1000]译文(1000,1000)"/>',
    '[00:01.00]romaji\n[00:04.00]tsugi',
  )
  assert.equal(info.lyric, '[00:01.000]"hello&bye"\n[00:04.000]next')
  assert.equal(info.tlyric, '[00:01.000]译文')
  assert.equal(info.rlyric, '[00:01.000]romaji\n[00:04.000]tsugi')
})

test('LRC with repeated timestamps and colon fractions retains each translated occurrence', async() => {
  const info = await parser.parseLyric('[00:01.1][00:05:01]Original', '[00:01.10][00:05.010]译文')
  assert.equal(info.lyric, '[00:01.100]Original\n[00:05.010]Original')
  assert.equal(info.tlyric, '[00:01.100]译文\n[00:05.010]译文')
})

test('only a leading time field turns a QQ lyric into timed lines, including seconds-only tags', async() => {
  const plain = await parser.parseLyric('Title [1:2]\nMeet at [12:34]')
  assert.equal(plain.isUnsynced, true)
  assert.equal(plain.lyric, 'Title [1:2]\nMeet at [12:34]')
  const timed = await parser.parseLyric('[1.000][3.000]time [12:34]\n[00:01:05.6]last')
  assert.equal(timed.lyric, '[00:01.000]time [12:34]\n[00:03.000]time [12:34]\n[01:05.600]last')
})

test('QQ lyrics use the MusicOne request parameters and can resolve a song by MID alone', async() => {
  const h = sdkHarness(() => appReply({ lyric: main, trans: translated }))
  const info = await h.sdk.getLyric({ songmid: song.songmid }).promise
  assert.equal(info.tlyric, '[00:01.000]译文')
  assert.equal(h.requests.length, 1)
  const { url, options } = h.requests[0]
  assert.equal(url, 'https://u.y.qq.com/cgi-bin/musicu.fcg')
  assert.equal(options.method, 'post')
  assert.deepEqual(options.body.comm, { ct: 19, cv: 0, tmeAppID: 'qqmusiclight' })
  assert.equal(options.body.req.method, 'GetPlayLyricInfo')
  assert.equal(options.body.req.module, 'music.musichallSong.PlayLyricInfo')
  assert.deepEqual(options.body.req.param, {
    songMID: song.songmid, songID: 0, platform: 0, needNew: 1, crypt: 0, qrc: 1, roma: 1, trans: 1,
  })
})

test('a valid lyric without translation does not trigger an unnecessary fallback request', async() => {
  const h = sdkHarness(() => appReply({ lyric: main, trans: '' }))
  const info = await h.sdk.getLyric(song).promise
  assert.equal(info.lyric, '[00:01.000]hello')
  assert.equal(info.tlyric, '')
  assert.equal(h.requests.length, 1)
})

test('untimed plain-text lyrics are kept for static display', async() => {
  const h = sdkHarness(() => appReply({ lyric: Buffer.from('第一行\n第二行').toString('base64') }))
  const info = await h.sdk.getLyric(song).promise
  assert.equal(info.lyric, '第一行\n第二行')
  assert.equal(info.lxlyric, '')
  assert.equal(info.isUnsynced, true)
  assert.equal(h.requests.length, 1)
})

test('plain QQ translations and romanization survive parsing, caching and a local file round trip', async() => {
  const api = sdkHarness(() => appReply({
    lyric: '[ti:Title]\nFirst line\nSecond line',
    trans: Buffer.from('[by:Translator]\n第一行\n第二行').toString('base64'),
    roma: 'Dai ichi\nDai ni',
  }))
  const stored = cacheHarness({ cached: null, fetchLyrics: () => api.sdk.getLyric(song).promise })
  const info = await stored.get()
  assert.equal(info.tlyric, '第一行\n第二行')
  assert.equal(info.rlyric, 'Dai ichi\nDai ni')
  await flush()
  const cached = await stored.get()
  assert.equal(cached.rlyric, info.rlyric)
  assert.equal(api.requests.length, 1)
  const { local } = require('./helpers/source-matching.cjs').harness()
  const { buildLyrics } = load('src/utils/lrcTools.ts')
  const restored = local.parseLyric(buildLyrics(cached, true, true, true))
  assert.equal(restored.lyric, info.lyric)
  assert.equal(restored.tlyric, info.tlyric)
  assert.equal(restored.rlyric, info.rlyric)
  assert.equal(restored.isUnsynced, true)
  const withGaps = buildLyrics({ ...info, tlyric: '\n第二行', rlyric: 'Dai ichi\n' }, true, true, true)
  assert.equal(local.parseLyric(withGaps).tlyric, '\n第二行')
  assert.equal(local.parseLyric(withGaps).rlyric, 'Dai ichi\n')
  const edited = local.parseLyric(withGaps.replace('First line', 'User edit'))
  assert.equal(edited.lyric, 'User edit\nSecond line')
  assert.equal(edited.tlyric, undefined)
  const timed = local.parseLyric(buildLyrics({ ...newLyrics, lxlyric: '[00:01.000]<0,500>hello' }, true, true, true))
  assert.equal(timed.lyric, newLyrics.lyric)
  assert.equal(timed.tlyric, newLyrics.tlyric)
  assert.equal(timed.lxlyric, '[00:01.000]<0,500>hello')
})

test('plain lyric placeholders never shift the following translation and toggles remain independent', async() => {
  const api = sdkHarness(index => index === 0 ? reply({ code: 500 }) : reply({
    code: 0, lyric: 'Intro\nVerse\nEnd', trans: 'Intro\n正文\n///', roma: 'I\nV\nE',
  }))
  const info = await api.sdk.getLyric(song).promise
  const h = await require('./helpers/lyric-runtime.cjs').harness(); const frame = h.frame()
  h.api.setLyric(info.lyric, info.tlyric, info.rlyric, info.lxlyric, info.isUnsynced)
  const extras = () => copy(h.render(frame).lines.map(line => line.extendedLyrics))
  assert.deepEqual(extras(), [[], [], []])
  h.api.toggleTranslation(true)
  assert.deepEqual(extras(), [[], ['正文'], []])
  h.api.toggleRoma(true)
  assert.deepEqual(extras(), [['I'], ['正文', 'V'], ['E']])
  h.api.toggleTranslation(false)
  assert.deepEqual(extras(), [['I'], ['V'], ['E']])
  assert.equal(h.render(frame).current.line, -1)
  assert.equal(h.tasks.size, 0)
  h.host.unmount(frame)
})

test('plain lyrics never guess alignment for mismatched, LRC or QRC translation lines', async() => {
  for (const trans of ['One', '[00:01.000]One\n[00:02.000]Two', '[1000,500]One(1000,500)\n[2000,500]Two(2000,500)']) {
    const info = await parser.parseLyric('First\nSecond', trans, 'A\nB')
    assert.equal(info.tlyric, '')
    assert.equal(info.rlyric, 'A\nB')
  }
})

test('untimed plain-text web fallback lyrics are also usable', async() => {
  const h = sdkHarness(index => index === 0
    ? appReply({ lyric: '[offset:10]' })
    : reply({ code: 0, lyric: '第一行\n第二行' }))
  const info = await h.sdk.getLyric(song).promise
  assert.equal(info.lyric, '第一行\n第二行')
  assert.equal(info.isUnsynced, true)
  assert.equal(info.qqLyricVersion, 0)
  assert.equal(h.requests.length, 2)
})

test('wrapped and unpadded Base64 preserve timing, translations and plain lyrics', async() => {
  const encode = text => Buffer.from(text).toString('base64').replace(/=+$/, '').replace(/(.{12})/g, '$1\r\n')
  const info = await parser.parseLyric(encode('[00:01.000]Hello'), encode(translated), encode('[00:01.000]hello'))
  assert.equal(info.lyric, '[00:01.000]Hello')
  assert.equal(info.tlyric, '[00:01.000]译文')
  assert.equal(info.rlyric, '[00:01.000]hello')
  const plain = await parser.parseLyric(encode('第一行\n第二行'))
  assert.equal(plain.lyric, '第一行\n第二行')
  assert.equal(plain.isUnsynced, true)
})

test('ambiguous short plaintext is not decoded into unrelated printable characters', async() => {
  const h = sdkHarness(index => index === 0 ? appReply({ lyric: '' }) : reply({ code: 0, lyric: 'Only' }))
  assert.equal((await h.sdk.getLyric(song).promise).lyric, 'Only')
  assert.equal((await parser.parseLyric('Only')).lyric, 'Only')
  assert.equal((await parser.parseLyric('Stay')).lyric, 'Stay')
})

test('plain lines containing numbers or repeated short words are not an opaque encoded block', async() => {
  for (const lyric of ['Song1\nSong2\nSong3\nSong4', 'Fade\nFade\nFade\nFade']) {
    const h = sdkHarness(() => appReply({ lyric }))
    const info = await h.sdk.getLyric(song).promise
    assert.equal(info.lyric, lyric)
    assert.equal(info.isUnsynced, true)
    assert.equal(h.requests.length, 1)
  }
})

test('failed QQ decoding uses the web fallback instead of treating an opaque payload as plain text', async() => {
  for (const lyric of ['0123456789abcdef'.repeat(3), Buffer.from([255, 1, 2, 3]).toString('base64')]) {
    const h = sdkHarness(index => index === 0 ? appReply({ lyric }) : reply({ code: 0, lyric: '[00:02]Web' }))
    const info = await h.sdk.getLyric(song).promise
    assert.equal(info.lyric, '[00:02.000]Web')
    assert.equal(info.qqLyricVersion, 0)
    assert.equal(h.requests.length, 2)
    const failed = sdkHarness(index => index === 0 ? appReply({ lyric }) : reply({ code: 0, lyric }))
    await assert.rejects(failed.sdk.getLyric(song).promise, /Get lyric failed/)
  }
})

test('a timed alternative in the same response wins over invalid or plain text without another request', async() => {
  for (const lyric of ['0123456789abcdef', 'plain text']) {
    const h = sdkHarness(() => appReply({ lyric, qrc: main, trans: translated }))
    const info = await h.sdk.getLyric(song).promise
    assert.equal(info.lyric, '[00:01.000]hello')
    assert.equal(info.lxlyric, '[00:01.000]<0,1000>hello')
    assert.equal(info.tlyric, '[00:01.000]译文')
    assert.equal(h.requests.length, 1)
  }
})

test('ordinary LRC can borrow matching word ranges from the same QQ response without losing its offset or translation', async() => {
  const h = sdkHarness(() => appReply({
    lyric: '[offset:50]\n[00:01]abc\n[00:03]Keep',
    qrc: '[1000,400]a(1000,100)bc(1100,300)\n[3000,400]Different(3000,400)',
    trans: '[00:01]翻译\n[00:03]保留',
  }))
  const info = await h.sdk.getLyric(song).promise
  assert.equal(info.lyric, '[offset:50]\n[00:01.000]abc\n[00:03.000]Keep')
  assert.equal(info.tlyric, '[00:01.000]翻译\n[00:03.000]保留')
  assert.equal(info.lxlyric, '[00:01.000]<0,100>a<100,300>bc')
  assert.equal(h.requests.length, 1)
  const suffix = await parser.parseLyric('[1000,500]hello(1000,500)!')
  assert.equal(suffix.lyric, '[00:01.000]hello!')
  assert.equal(suffix.lxlyric, '[00:01.000]<0,500>hello!')
})

test('empty time labels do not count as lyrics or hide plain lines, and lone CR separates timed lines', async() => {
  const h = sdkHarness(index => index === 0 ? appReply({ lyric: '[00:00.000]\n[1000,1000](1000,1000)' }) : reply({ code: 0, lyric: '[00:02]Web' }))
  assert.equal((await h.sdk.getLyric(song).promise).lyric, '[00:02.000]Web')
  const plain = await parser.parseLyric('[00:00.000]\nFirst\nSecond')
  assert.equal(plain.isUnsynced, true)
  assert.equal(plain.lyric, 'First\nSecond')
  const timed = await parser.parseLyric('[00:01]First\r[00:02]Second', '[00:01]一\r[00:02]二')
  assert.equal(timed.lyric, '[00:01.000]First\n[00:02.000]Second')
  assert.equal(timed.tlyric, '[00:01.000]一\n[00:02.000]二')
})

test('plain extended fields retain actual leading and trailing blank rows', async() => {
  const info = await parser.parseLyric('One\nTwo', '\n第二行', 'ichi\n')
  assert.equal(info.tlyric, '\n第二行')
  assert.equal(info.rlyric, 'ichi\n')
})

test('a rejected main request falls back to web lyrics, including its translation', async() => {
  const h = sdkHarness(index => index === 0
    ? reply({ code: 0, req: { code: 500 } })
    : reply({ code: 0, lyric: Buffer.from('[00:01]hello').toString('base64'), trans: translated }))
  const info = await h.sdk.getLyric(song).promise
  assert.equal(info.tlyric, '[00:01.000]译文')
  assert.equal(h.requests.length, 2)
  assert.equal(info.qqLyricVersion, 0)
  const url = new URL(h.requests[1].url)
  assert.equal(url.hostname, 'c.y.qq.com')
  assert.equal(url.searchParams.get('songmid'), song.songmid)
  assert.equal(url.searchParams.get('nobase64'), '1')
})

test('a metadata-only primary response falls back instead of masquerading as a lyric', async() => {
  const h = sdkHarness(index => index === 0
    ? appReply({ lyric: '[offset:10]' })
    : reply({ code: 0, lyric: '[00:01]hello' }))
  assert.equal((await h.sdk.getLyric(song).promise).lyric, '[00:01.000]hello')
  assert.equal(h.requests.length, 2)
})

test('both lyric endpoints failing reject after two requests and never return a request object', async() => {
  const h = sdkHarness(() => reply({ code: 500 }))
  await assert.rejects(h.sdk.getLyric(song).promise, /Get lyric failed/)
  assert.equal(h.requests.length, 2)
})

test('cancellation stops the active lyric request without starting a fallback', async() => {
  const pending = deferred()
  const h = sdkHarness(() => pending.promise)
  const request = h.sdk.getLyric(song)
  request.cancelHttp()
  pending.resolve(reply({ code: 500 }))
  await assert.rejects(request.promise, error => error.message === message.requestMsg.cancelRequest)
  assert.equal(h.requests.length, 1)
  assert.equal(h.cancellations(), 1)
})

const oldLyrics = { lyric: '[00:01.000]hello', tlyric: '', rlyric: '', lxlyric: '' }
const newLyrics = { ...oldLyrics, tlyric: '[00:01.000]译文', qqLyricVersion: constants.QQ_LYRIC_CACHE_VERSION }
const cacheHarness = ({ cached = oldLyrics, edited, source = 'tx', fetchLyrics = async() => copy(newLyrics) } = {}) => {
  const music = { id: `${source}_song`, source, meta: { songId: song.songmid, id: song.songId } }
  const key = constants.storageDataPrefix.lyric + music.id
  const values = new Map([[key, copy(cached)]])
  if (edited) values.set(key + '_edited', copy(edited))
  let requests = 0
  const data = load('src/utils/data.ts', {
    '@/config/constant': constants,
    './legacyList': {},
    './common': { throttle: fn => fn },
    './nativeModules/secureStorage': {},
    '@/plugins/storage': {
      getDataMultiple: async keys => keys.map(key => [key, copy(values.get(key) ?? null)]),
      saveData: async(key, value) => { values.set(key, copy(value)) },
    },
  })
  const setting = { default: { setting: { 'player.isS2t': false } } }
  const utils = load('src/core/music/utils.ts', {
    '@/utils/musicUrlCache': load('src/utils/musicUrlCache.ts', { './apiSourceOrder': load('src/utils/apiSourceOrder.ts') }),
    './sourcePriority': {},
    '@/config/constant': constants,
    '@/utils/data': data,
    '@/store/setting/state': setting,
    '@/utils': { toOldMusicInfo: info => ({ songmid: info.meta.songId, songId: info.meta.id }) },
    '@/utils/tools': {},
    '@/utils/message': message,
    '@/utils/musicSdk/api-source': {},
    '@/core/qqMusicUrl': {},
    'react-native-background-timer': { default: { setTimeout, clearTimeout } },
    '@/utils/musicSdk': {
      findMusic() { assert.fail('A cache upgrade must not substitute another recording') },
      default: {
        [source]: {
          getLyric: () => {
            requests++
            return { promise: Promise.resolve().then(fetchLyrics) }
          },
        },
      },
    },
  })
  const online = load('src/core/music/online.ts', {
    '@/utils/musicUrlCache': load('src/utils/musicUrlCache.ts', { './apiSourceOrder': load('src/utils/apiSourceOrder.ts') }),
    '@/core/qqMusicUrl': {},
    './sourcePriority': {},
    '@/utils/message': message,
    '@/utils/data': data,
    '@/core/list': {},
    '@/store/setting/state': setting,
    './utils': utils,
  })
  return {
    get: (isRefresh = false) => online.getLyricInfo({ musicInfo: music, isRefresh }),
    cached: () => copy(values.get(key)),
    edited: () => copy(values.get(key + '_edited')),
    requests: () => requests,
  }
}

test('an old QQ lyric cache refreshes once and persists the recovered translation', async() => {
  const h = cacheHarness()
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  await flush()
  assert.deepEqual(h.cached(), newLyrics)
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  assert.equal(h.requests(), 1)
})

test('a current QQ cache with no translation remains reusable', async() => {
  const h = cacheHarness({ cached: { ...newLyrics, tlyric: '' } })
  assert.equal((await h.get()).tlyric, '')
  assert.equal(h.requests(), 0)
})

test('a valid seconds-only time field is also usable from cache', async() => {
  const cached = { ...newLyrics, lyric: '[1.000]first\n[3.000]second' }
  const h = cacheHarness({ cached })
  assert.equal((await h.get()).lyric, cached.lyric)
  assert.equal(h.requests(), 0)
})

test('unsynced plain lyrics pass core validation and are reused from cache', async() => {
  const unsynced = { lyric: '第一行\n第二行', tlyric: '', rlyric: '', lxlyric: '', isUnsynced: true, qqLyricVersion: constants.QQ_LYRIC_CACHE_VERSION }
  const h = cacheHarness({ cached: null, fetchLyrics: async() => copy(unsynced) })
  assert.equal((await h.get()).lyric, unsynced.lyric)
  await flush()
  assert.deepEqual(h.cached(), unsynced)
  assert.equal((await h.get()).lyric, unsynced.lyric)
  assert.equal(h.requests(), 1)
})

test('only affected v1 QQ caches need repair; timed and edited lyrics do not trigger a request', async() => {
  const cached = { ...newLyrics, qqLyricVersion: 1 }
  const timed = cacheHarness({ cached })
  assert.equal((await timed.get()).lyric, cached.lyric)
  assert.equal(timed.requests(), 0)
  const damaged = { ...cached, lyric: 'WzAwOjAxLjAwMF1IZWxsbw', isUnsynced: true }
  const h = cacheHarness({ cached: damaged })
  assert.equal((await h.get()).lyric, newLyrics.lyric)
  await flush()
  assert.deepEqual(h.cached(), newLyrics)
  assert.equal((await h.get()).lyric, newLyrics.lyric)
  assert.equal(h.requests(), 1)
  const edited = cacheHarness({ cached, edited: damaged })
  assert.equal((await edited.get()).lyric, damaged.lyric)
  assert.equal(edited.requests(), 0)
})

test('a broken old plain cache cannot hide a working web fallback, but real plain text survives offline', async() => {
  const cached = { ...oldLyrics, isUnsynced: true, qqLyricVersion: 1, lyric: '0123456789abcdef'.repeat(3) }
  const api = sdkHarness(index => index === 0 ? reply({ code: 500 }) : reply({ code: 0, lyric: '[00:02]Web' }))
  const h = cacheHarness({ cached, fetchLyrics: () => api.sdk.getLyric(song).promise })
  assert.equal((await h.get()).lyric, '[00:02.000]Web')
  const plain = cacheHarness({ cached: { ...cached, lyric: 'Only' }, fetchLyrics: async() => { throw new Error('offline') } })
  assert.equal((await plain.get()).lyric, 'Only')
})

test('an undecodable main response cannot overwrite an existing translation or word timeline', async() => {
  const cached = { ...oldLyrics, tlyric: translated, lxlyric: '[00:01.000]<0,1000>hello' }
  const api = sdkHarness(index => index === 0 ? appReply({ lyric: '0123456789abcdef' }) : reply({ code: 0, lyric: 'Only' }))
  const h = cacheHarness({ cached, fetchLyrics: () => api.sdk.getLyric(song).promise })
  assert.equal((await h.get()).lxlyric, cached.lxlyric)
  await flush()
  assert.deepEqual(h.cached(), cached)
})

test('a plain main response does not erase a working cached timeline on automatic upgrade', async() => {
  const cached = { ...oldLyrics, tlyric: translated, lxlyric: '[00:01.000]<0,1000>hello' }
  const api = sdkHarness(() => appReply({ lyric: 'Just a plain line' }))
  const h = cacheHarness({ cached, fetchLyrics: () => api.sdk.getLyric(song).promise })
  assert.equal((await h.get()).lxlyric, cached.lxlyric)
  await flush()
  assert.deepEqual(h.cached(), cached)
  assert.equal((await h.get(true)).lyric, 'Just a plain line', 'explicit refresh still bypasses the cache')
})

test('a fresh web result can correct previously misdecoded plain text but not erase existing translations', async() => {
  for (const qqLyricVersion of [0, 1]) {
    const cached = { ...oldLyrics, lyric: ':yr', isUnsynced: true, qqLyricVersion }
    const api = sdkHarness(index => index % 2 === 0 ? reply({ code: 500 }) : reply({ code: 0, lyric: 'Only' }))
    const fetchLyrics = () => api.sdk.getLyric(song).promise
    const h = cacheHarness({ cached, fetchLyrics })
    assert.equal((await h.get()).lyric, 'Only')
    await flush()
    assert.equal(h.cached().lyric, 'Only')
    assert.equal(h.cached().qqLyricVersion, 0)
    const translated = { ...cached, lyric: 'Only', tlyric: '唯一' }
    const richer = cacheHarness({ cached: translated, fetchLyrics })
    assert.equal((await richer.get()).tlyric, '唯一')
    await flush()
    assert.deepEqual(richer.cached(), translated)
  }
})

test('old QQ caches with partial translations are also upgraded', async() => {
  const h = cacheHarness({ cached: { ...oldLyrics, tlyric: '[00:01.000]旧翻译' } })
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  assert.equal(h.requests(), 1)
})

test('manually edited lyrics survive cache upgrades, including an intentionally absent translation', async() => {
  const edited = { lyric: '[00:01.000]My edit' }
  const h = cacheHarness({ edited })
  const result = await h.get()
  assert.equal(result.lyric, edited.lyric)
  assert.equal(result.tlyric, undefined)
  assert.equal(result.isEdited, true)
  assert.equal(h.requests(), 0)
  assert.deepEqual(h.edited(), edited)
  assert.deepEqual(h.cached(), oldLyrics)
})

test('failed cache upgrades preserve old lyrics and can recover on a later request', async() => {
  let offline = true
  const h = cacheHarness({
    fetchLyrics: async() => {
      if (offline) throw new Error('offline')
      return copy(newLyrics)
    },
  })
  assert.equal((await h.get()).lyric, oldLyrics.lyric)
  assert.deepEqual(h.cached(), oldLyrics)
  offline = false
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  assert.equal(h.requests(), 2)
})

test('QQ parser upgrades do not invalidate another provider cache', async() => {
  const h = cacheHarness({ source: 'wy' })
  assert.equal((await h.get()).lyric, oldLyrics.lyric)
  assert.equal(h.requests(), 0)
})

test('explicit refresh still bypasses a current lyric cache', async() => {
  const h = cacheHarness({ cached: { ...newLyrics, tlyric: '' } })
  assert.equal((await h.get(true)).tlyric, newLyrics.tlyric)
  assert.equal(h.requests(), 1)
})

test('a web fallback is provisional and upgrades when the main lyric endpoint recovers', async() => {
  const api = sdkHarness(index => index === 0
    ? reply({ code: 500 })
    : index === 1 ? reply({ code: 0, lyric: '[00:01]hello' }) : appReply({ lyric: main, trans: translated }))
  const h = cacheHarness({ cached: null, fetchLyrics: () => api.sdk.getLyric(song).promise })
  assert.equal((await h.get()).tlyric, '')
  await flush()
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  await flush()
  assert.equal(h.cached().qqLyricVersion, constants.QQ_LYRIC_CACHE_VERSION)
  assert.equal((await h.get()).tlyric, newLyrics.tlyric)
  assert.equal(h.requests(), 2)
  assert.equal(api.requests.length, 3)
})

test('a temporary web fallback cannot replace cached translations and word timing during an upgrade', async() => {
  const cached = { ...oldLyrics, tlyric: '[00:01.000]已有译文', lxlyric: '[00:01.000]<0,1000>hello' }
  const api = sdkHarness(index => index === 0 ? reply({ code: 500 }) : reply({ code: 0, lyric: '[00:01]hello' }))
  const h = cacheHarness({ cached, fetchLyrics: () => api.sdk.getLyric(song).promise })
  const info = await h.get()
  await flush()
  assert.equal(info.tlyric, cached.tlyric)
  assert.equal(info.lxlyric, cached.lxlyric)
  assert.deepEqual(h.cached(), cached)
})
