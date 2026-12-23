const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

const load = (file, mocks = {}) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const context = {
    exports: {},
    AbortController,
    require: name => {
      if (name === '@/utils/musicSdk/requestScope' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/musicSdk/requestScope.ts')
      if (name === '@/utils/abortable' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/abortable.ts', { './message': mocks['@/utils/message'] ?? load('src/utils/message.ts') })
      if (name === '@/utils/playbackLog' && !Object.hasOwn(mocks, name)) return require('./helpers/playback-log.cjs')
      if (name === '@/utils/abort') return abort
      if ((name === './musicUrlValidation' || name === '@/core/musicUrlValidation') && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/core/musicUrlValidation.ts', { '@/utils/nativeModules/remoteAudio': mocks['@/utils/nativeModules/remoteAudio'] ?? {} })
      if (name === 'react-native-background-timer' && !Object.hasOwn(mocks, name)) return { default: { setTimeout, clearTimeout } }
      if (name === '@/utils/qqMusicMembership' && !Object.hasOwn(mocks, name)) return require('./helpers/load.cjs').load('src/utils/qqMusicMembership.ts')
      if (name === '@/utils/qqLyricText') return require('./helpers/load.cjs').load('src/utils/qqLyricText.ts')
      if (name === '@/utils/lyricTime') return require('./helpers/load.cjs').load('src/utils/lyricTime.ts')
      assert.ok(Object.hasOwn(mocks, name), `Unexpected import: ${name}`)
      return mocks[name]
    },
    global: { i18n: { t: key => key }, lx: { apiInitPromise: [Promise.resolve(true)] }, ...(mocks.__global ?? {}) },
    console: { log() {}, warn() {} },
  }
  vm.runInNewContext(outputText, context, { filename: file })
  return context.exports
}
const cookies = load('src/core/qqMusicCookie.ts')
const message = load('src/utils/message.ts')
const abort = load('src/utils/abort.ts', { './message': message })
const song = {
  source: 'tx',
  id: 'tx_song',
  name: 'Song',
  interval: '03:00',
  meta: { songId: 'song', strMediaMid: 'media' },
}
const response = (purl, extra = {}) => ({
  code: 0, req_1: { code: 0, data: { sip: ['https://audio.example/'], midurlinfo: [{ result: 0, purl }], ...extra } },
})
const standard = 'https://audio.example/M500media.mp3'
const fullAudio = url => ({ readable: true, durationMs: 180000, mime: /\.flac(?:[?#]|$)/i.test(url) ? 'audio/flac' : 'audio/mpeg' })

// Use the actual authenticated request builder as well as the account URL resolver.
const harness = ({ ticket = () => response('M500media.mp3'), probe = fullAudio, discard = () => {}, cookie = 'uin=123; qm_keyst=Q_KEY', timers = { setTimeout, clearTimeout } } = {}) => {
  const requests = []
  const probes = []
  let cancelledTickets = 0
  const account = load('src/core/qqMusic.ts', {
    '@/utils/request': {
      httpFetch: (url, options) => ({
        cancelHttp: () => { cancelledTickets++ },
        promise: (async() => {
          requests.push({ url, ...options })
          return { statusCode: 200, body: await ticket(options.body.req_1.param, requests.length) }
        })(),
      }),
    },
    '@/utils/data': {},
    '@/utils': {},
    '@/utils/musicSdk': {},
    './qqMusicPlaylistSongsCache': {},
    '@react-native-cookies/cookies': {},
    './qqMusicCookie': cookies,
    './qqMusicLogin': {},
    './qqMusicProfile': {},
  })
  const media = {
    discardRedirectedAudioProbe: discard,
    probeRemoteAudio: async(url, inspect, options) => {
      probes.push({ url, inspect })
      return probe(url, inspect, options)
    },
  }
  const playback = {
    ...load('src/core/qqMusicUrl.ts', {
      'react-native-background-timer': { default: timers },
      './qqMusic': { ...account, getQQMusicSession: async() => ({ cookie }) },
      '@/utils/message': message,
      '@/utils/nativeModules/remoteAudio': media,
    }),
    ...require('./helpers/load.cjs').load('src/core/musicUrlValidation.ts', { '@/utils/nativeModules/remoteAudio': media }),
  }
  return { requests, probes, account, playback, getCancelledTickets: () => cancelledTickets, resolve: (track = song, preferred = '128k', max = '128k', options) => playback.getQQMusicUrlByAccount(track, preferred, max, options) }
}

test('empty App ticket falls back to a genuine web request with matching comm and UA', async() => {
  const h = harness({ ticket: param => response(param.platform === '23' ? '' : 'M500media.mp3') })
  assert.equal((await h.resolve()).url, standard)
  assert.equal(h.requests.length, 2)
  const [app, web] = h.requests
  assert.equal(app.body.comm.ct, 11)
  assert.equal(app.body.comm.tmeLoginType, 2)
  assert.equal(app.body.comm.authst, 'Q_KEY')
  assert.match(app.headers['User-Agent'], /^QQMusic /)
  assert.equal(web.body.req_1.param.platform, '20')
  assert.equal(web.body.comm.ct, 24)
  assert.equal(web.body.comm.cv, 4747474)
  assert.equal(web.body.comm.platform, 'yqq.json')
  assert.equal(web.body.comm.uin, '123')
  assert.equal(web.body.comm.authst, undefined)
  assert.equal(web.body.comm.tmeLoginType, undefined)
  assert.equal(web.body.req_1.param.quality, undefined)
  assert.match(web.headers['User-Agent'], /^Mozilla\//)
  assert.equal(web.headers.Cookie, app.headers.Cookie)
})

test('App network failure still attempts the web ticket once', async() => {
  const h = harness({
    ticket: param => {
      if (param.platform === '23') throw new Error('offline')
      return response('M500media.mp3')
    },
  })
  assert.equal((await h.resolve()).url, standard)
  assert.equal(h.requests.length, 2)
})

test('a full App URL is inspected and avoids extra web tickets', async() => {
  const h = harness()
  assert.equal((await h.resolve()).url, standard)
  assert.equal(h.requests.length, 1)
  assert.deepEqual(h.probes, [{ url: standard, inspect: true }])
  assert.deepEqual(Array.from(h.requests[0].body.req_1.param.filename), ['M500media.mp3', 'M500mediamedia.mp3'])
})

test('src redirect with matching audio duration is accepted as full playback', async() => {
  const h = harness({
    ticket: () => response('M500media.mp3?src=redirect'),
    probe: () => ({ readable: true, durationMs: 180000, mime: 'audio/mpeg' }),
  })
  assert.equal((await h.resolve()).url, `${standard}?src=redirect`)
  assert.equal(h.requests.length, 1)
  assert.equal(h.probes[0].inspect, true)
})

test('a real 30 second preview falls back to a full web URL', async() => {
  const h = harness({
    ticket: param => response(`M500media.mp3${param.platform === '23' ? '?src=trial' : ''}`),
    probe: url => ({ ...fullAudio(url), durationMs: url.includes('src=trial') ? 30000 : 180000 }),
  })
  assert.equal((await h.resolve()).url, standard)
  assert.equal(h.requests.length, 2)
})

test('an unmarked account preview falls back to a verified full web URL', async() => {
  const h = harness({
    ticket: param => response(`M500media.mp3?channel=${param.platform}`),
    probe: url => ({ ...fullAudio(url), durationMs: url.endsWith('23') ? 30000 : 180000 }),
  })
  assert.equal((await h.resolve()).url, `${standard}?channel=20`)
  assert.equal(h.requests.length, 2)
  assert.ok(h.probes.every(probe => probe.inspect))
})

test('previews, unknown durations and wrong audio formats never pass as a complete song', async() => {
  for (const suffix of ['', '?src=trial']) {
    for (const media of [
      { readable: true, durationMs: 30000, mime: 'audio/mpeg' },
      { readable: true, mime: 'audio/mpeg' },
      { readable: true, durationMs: 0, mime: 'audio/mpeg' },
      { readable: true, durationMs: 180000, mime: 'audio/aac' },
    ]) {
      const h = harness({ ticket: () => response(`M500media.mp3${suffix}`), probe: () => media })
      assert.equal(await h.resolve(), null)
      assert.equal(h.requests.length, 2)
    }
  }
})

test('missing song duration falls back without unverified playback or ticket requests', async() => {
  for (const interval of [null, '', '00:00', 'unknown']) {
    const h = harness()
    assert.equal(await h.resolve({ ...song, interval }), null)
    assert.equal(h.requests.length, 0)
    assert.equal(h.probes.length, 0)
  }
})

test('duration validation follows the MusicOne tolerance of 2 seconds or 2 percent', async() => {
  for (const suffix of ['', '?src=redirect']) {
    for (const [interval, actual, full] of [
      ['03:00', 183600, true], ['03:00', 183601, false],
      ['00:45', 43000, true], ['00:45', 42999, false],
      ['00:30', 30000, true], ['01:00:00', 3600000, true],
    ]) {
      const h = harness({
        ticket: () => response(`M500media.mp3${suffix}`),
        probe: () => ({ readable: true, durationMs: actual, mime: 'audio/mpeg' }),
      })
      assert.equal(Boolean(await h.resolve({ ...song, interval })), full)
    }
  }
})

test('a later full wifiurl wins over an earlier preview', async() => {
  const h = harness({
    ticket: () => response('', {
      midurlinfo: [{ result: 0, purl: 'M500media.mp3?src=trial', wifiurl: 'M500media.mp3' }],
    }),
    probe: url => ({ ...fullAudio(url), durationMs: url.includes('src=trial') ? 30000 : 180000 }),
  })
  assert.equal((await h.resolve()).url, standard)
  assert.equal(h.probes[0].inspect, true)
  assert.equal(h.requests.length, 1)
})

test('a failed CDN advances to the next HTTPS candidate within the account', async() => {
  const h = harness({
    ticket: () => response('http://bad.example/M500media.mp3', { sip: ['https://bad.example/', '//audio.example/'] }),
    probe: url => ({ ...fullAudio(url), readable: url === standard }),
  })
  assert.equal((await h.resolve()).url, standard)
  assert.deepEqual(h.probes.map(probe => probe.url), ['https://bad.example/M500media.mp3', standard])
  assert.equal(h.requests.length, 1)
})

test('an unreadable App URL falls back to the web URL', async() => {
  const h = harness({
    ticket: param => response(`M500media.mp3?channel=${param.platform}`),
    probe: url => ({ ...fullAudio(url), readable: url.endsWith('channel=20') }),
  })
  assert.equal((await h.resolve()).url, `${standard}?channel=20`)
  assert.equal(h.requests.length, 2)
})

test('quality downgrade happens only after both account channels, respecting the ceiling', async() => {
  const h = harness({ ticket: param => response(param.filename[0].startsWith('M500') ? 'M500media.mp3' : '') })
  assert.equal((await h.resolve(song, '320k', '320k')).quality, '128k')
  assert.deepEqual(h.requests.map(req => [req.body.req_1.param.platform, req.body.req_1.param.filename[0]]), [
    ['23', 'M800media.mp3'], ['20', 'M800media.mp3'], ['23', 'M500media.mp3'],
  ])
  const wrongQuality = harness({ ticket: () => response('F000media.flac') })
  assert.equal(await wrongQuality.resolve(), null)
  assert.equal(wrongQuality.probes.length, 0)
})

test('an exact download quality tries both account channels without requesting a lower-quality ticket', async() => {
  const h = harness({ ticket: param => response(param.filename[0].startsWith('M500') ? 'M500media.mp3' : '') })
  assert.equal(await h.resolve(song, 'flac', 'flac', { allowQualityFallback: false }), null)
  assert.deepEqual(h.requests.map(req => [req.body.req_1.param.platform, req.body.req_1.param.filename[0]]), [
    ['23', 'F000media.flac'], ['20', 'F000media.flac'],
  ])
  assert.equal(h.probes.length, 0)
  const web = harness({ ticket: param => response(param.platform === '20' ? 'F000media.flac' : '') })
  assert.equal((await web.resolve(song, 'flac', 'flac', { allowQualityFallback: false })).quality, 'flac')
  assert.equal(web.requests.length, 2)
})

test('an unsupported exact account quality never borrows another format', async() => {
  const h = harness()
  assert.equal(await h.resolve(song, 'wav', 'wav', { allowQualityFallback: false }), null)
  assert.equal(h.requests.length, 0)
})

test('cancelled requests and business rejections stop account retries', async() => {
  const cancelled = harness({ ticket: () => { throw new Error(message.requestMsg.cancelRequest) } })
  await assert.rejects(cancelled.resolve(), { message: message.requestMsg.cancelRequest })
  assert.equal(cancelled.requests.length, 1)
  const expired = harness({ ticket: () => { throw new expired.account.QQMusicSessionExpiredError() } })
  await assert.rejects(expired.resolve(), { message: 'qq_session_expired' })
  assert.equal(expired.requests.length, 1)
  for (const body of [{ code: 429 }, { code: 0, req_1: { code: 403 } }]) {
    const rejected = harness({ ticket: () => body })
    await assert.rejects(rejected.resolve(), /QQ Music vkey/)
    assert.equal(rejected.requests.length, 1)
  }
})

test('missing login or song ID does not request tickets', async() => {
  const loggedOut = harness({ cookie: '' })
  assert.equal(await loggedOut.resolve(), null)
  assert.equal(loggedOut.requests.length, 0)
  const missingId = harness()
  assert.equal(await missingId.resolve({ ...song, meta: { songId: '' } }), null)
  assert.equal(missingId.requests.length, 0)
})

test('App login type respects the credential instead of the opposite web enum', async() => {
  for (const [cookie, expected] of [
    ['uin=123; qm_keyst=Q_KEY; login_type=1', 2],
    ['uin=123; qm_keyst=W_XKEY; login_type=2', 1],
    ['uin=123; qm_keyst=Q_KEY; loginType=1', 1],
    ['uin=123; qm_keyst=W_XKEY; loginType=2', 2],
    ['uin=123; qm_keyst=Q_KEY; loginType=0', 2],
  ]) {
    const h = harness({ cookie })
    await h.resolve()
    assert.equal(h.requests[0].body.comm.tmeLoginType, expected)
  }
})

test('media probes share pending work and cache successful metadata', async() => {
  let calls = 0
  let finish
  const probe = load('src/utils/nativeModules/remoteAudio.ts', {
    'react-native': {
      NativeModules: {
        UtilsModule: {
          startRemoteAudioProbe: () => { calls++; return new Promise(resolve => { finish = resolve }) },
        },
      },
    },
  }).probeRemoteAudio
  const first = probe(standard, true)
  const second = probe(standard, true)
  assert.equal(calls, 1)
  finish({ readable: true, durationMs: 180000, mime: 'audio/mpeg' })
  await Promise.all([first, second])
  assert.equal((await probe(standard, true)).durationMs, 180000)
  assert.equal(calls, 1)
  const differentCheck = probe(standard, false)
  assert.equal(calls, 2)
  finish({ readable: true })
  await differentCheck
})

test('failed media probes can recover on the next attempt', async() => {
  let calls = 0
  const probe = load('src/utils/nativeModules/remoteAudio.ts', {
    'react-native': {
      NativeModules: {
        UtilsModule: {
          startRemoteAudioProbe: async() => ({ readable: ++calls > 1 }),
        },
      },
    },
  }).probeRemoteAudio
  assert.equal((await probe(standard, false)).readable, false)
  assert.equal((await probe(standard, false)).readable, true)
  assert.equal(calls, 2)
})

const deferred = () => {
  let complete
  const promise = new Promise(resolve => { complete = resolve })
  return { promise, resolve: complete }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
const mediaHarness = () => {
  const started = []
  const cancelled = []
  const api = load('src/utils/nativeModules/remoteAudio.ts', {
    'react-native': {
      NativeModules: {
        UtilsModule: {
          startRemoteAudioProbe: (id, url, inspect, timeoutMs) => {
            const task = { id, url, inspect, timeoutMs, ...deferred() }
            started.push(task)
            return task.promise
          },
          cancelRemoteAudioProbe: id => { cancelled.push(id) },
        },
      },
    },
  })
  return { probe: api.probeRemoteAudio, started, cancelled }
}

test('a stuck native probe times out, is cancelled and can be retried', async() => {
  const h = mediaHarness()
  const timedOut = await h.probe(standard, true, { timeoutMs: 15 })
  assert.equal(timedOut.readable, false)
  assert.equal(timedOut.reason, 'timeout')
  assert.deepEqual(h.cancelled, [h.started[0].id])
  const retry = h.probe(standard, true)
  assert.equal(h.started.length, 2)
  // A late success from the timed-out task must not satisfy or poison the retry.
  h.started[0].resolve({ readable: true, durationMs: 180000, mime: 'audio/mpeg' })
  h.started[1].resolve({ readable: false })
  assert.equal((await retry).readable, false)
})

test('a native probe reporting a failure never caches its partial metadata', async() => {
  const h = mediaHarness()
  const first = h.probe(standard, true)
  h.started[0].resolve({ ...fullAudio(standard), reason: 'timeout' })
  assert.equal((await first).reason, 'timeout')
  const retry = h.probe(standard, true)
  assert.equal(h.started.length, 2)
  h.started[1].resolve(fullAudio(standard))
  assert.equal((await retry).durationMs, 180000)
  assert.equal((await h.probe(standard, true)).durationMs, 180000)
  assert.equal(h.started.length, 2)
})

test('cancelling one consumer preserves shared work; cancelling the last stops native IO', async() => {
  const h = mediaHarness()
  const controller = new AbortController()
  const cancelled = h.probe(standard, false, { signal: controller.signal })
  const surviving = h.probe(standard, false)
  controller.abort()
  await assert.rejects(cancelled, { message: message.requestMsg.cancelRequest })
  assert.equal(h.cancelled.length, 0)
  h.started[0].resolve({ readable: true })
  assert.equal((await surviving).readable, true)
  const lastController = new AbortController()
  const last = h.probe(`${standard}?new`, true, { signal: lastController.signal })
  lastController.abort()
  await assert.rejects(last, { message: message.requestMsg.cancelRequest })
  assert.deepEqual(h.cancelled, [h.started[1].id])
})

test('force refresh bypasses a cached positive probe after the URL stops working', async() => {
  const h = mediaHarness()
  const first = h.probe(standard, false)
  h.started[0].resolve({ readable: true })
  await first
  const refresh = h.probe(standard, false, { isRefresh: true })
  assert.equal(h.started.length, 2)
  h.started[1].resolve({ readable: false })
  assert.equal((await refresh).readable, false)
})

test('force refresh replaces old pending work without late cache writes or deletion', async() => {
  const h = mediaHarness()
  const old = h.probe(standard, false)
  const fresh = h.probe(standard, false, { isRefresh: true })
  assert.equal(h.started.length, 2)
  h.started[0].resolve({ readable: true })
  await old
  const joined = h.probe(standard, false)
  assert.equal(h.started.length, 2)
  h.started[1].resolve({ readable: false })
  assert.equal((await fresh).readable, false)
  assert.equal((await joined).readable, false)
  const next = h.probe(standard, false)
  assert.equal(h.started.length, 3)
  h.started[2].resolve({ readable: false })
  await next
})

test('a responsive CDN wins while the first candidate is stuck, cancelling losers', async() => {
  const h = harness({
    ticket: () => response('M500media.mp3', { sip: ['https://stuck.example/', 'https://good.example/'] }),
    probe: (url, _inspect, { signal }) => url.includes('stuck')
      ? abort.withAbort(new Promise(() => {}), signal)
      : fullAudio(url),
  })
  assert.equal((await h.resolve()).url, 'https://good.example/M500media.mp3')
  assert.equal(h.requests.length, 1)
})

test('CDN concurrency and candidate count stay bounded', async() => {
  let active = 0
  let peak = 0
  const h = harness({
    ticket: () => response('M500media.mp3', { sip: Array.from({ length: 20 }, (_, i) => `https://cdn${i}.example/`) }),
    probe: async() => {
      peak = Math.max(peak, ++active)
      await flush()
      active--
      return { readable: false }
    },
  })
  assert.equal(await h.resolve(), null)
  assert.equal(peak, 3)
  assert.equal(h.probes.length, 12) // Six candidates on each of the two account channels.
})

test('a batch deadline reaches the web fallback even when App media never settles', async() => {
  const h = harness({
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms === 5000 ? 15 : ms), clearTimeout },
    ticket: param => response(`M500media.mp3?channel=${param.platform}`),
    probe: (url, _inspect, { signal }) => url.endsWith('23')
      ? abort.withAbort(new Promise(() => {}), signal)
      : fullAudio(url),
  })
  assert.equal((await h.resolve()).url, `${standard}?channel=20`)
  assert.equal(h.requests.length, 2)
})

test('cancelling during account ticket retrieval aborts HTTP and stops fallback', async() => {
  let cancel
  const h = harness({ ticket: () => new Promise(() => {}) })
  const result = h.resolve(song, '128k', '128k', { onCancel: fn => { cancel = fn } })
  await flush()
  cancel()
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  assert.equal(h.getCancelledTickets(), 1)
  assert.equal(h.requests.length, 1)
})

test('cancelling media inspection reaches native IO and stops web fallback', async() => {
  const media = mediaHarness()
  const h = harness({ probe: media.probe })
  let cancel
  const result = h.resolve(song, '128k', '128k', { onCancel: fn => { cancel = fn } })
  await flush()
  assert.equal(media.started.length, 1)
  cancel()
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  assert.deepEqual(media.cancelled, [media.started[0].id])
  assert.equal(h.requests.length, 1)
})

test('account-wide timeout aborts a stuck ticket and permits source fallback', async() => {
  const h = harness({
    ticket: () => new Promise(() => {}),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms === 30000 ? 15 : ms), clearTimeout },
  })
  assert.equal(await h.resolve(), null)
  assert.equal(h.getCancelledTickets(), 1)
})

const onlineHarness = (h, apiReady = Promise.resolve(true), data = {}, failedUrls = new Set()) => {
  const setting = { 'player.urlSource': 'account', 'player.playQuality': '128k' }
  let sourceCalls = 0
  const order = load('src/utils/apiSourceOrder.ts')
  const priority = load('src/core/music/sourcePriority.ts', {
    '@/utils/apiSourceOrder': order,
    '@/core/musicUrlValidation': h.playback,
    '@/utils/message': message,
    '@/core/userApiRuntime': {},
    '@/store/setting/state': {},
    '@/store/userApi': {},
  })
  const sourcePriority = {
    ...priority,
    isMusicUrlFailed: url => failedUrls.has(url) || priority.isMusicUrlFailed(url),
    getMusicUrlByPriority: async({ musicInfo, quality, onCancel }) => {
      let cancelled = false
      onCancel?.(() => { cancelled = true })
      await apiReady
      if (cancelled) throw new Error(message.requestMsg.cancelRequest)
      sourceCalls++
      return { musicInfo, quality, url: 'https://source.example/song.mp3', isFromCache: false }
    },
  }
  const pipeline = load('src/core/music/utils.ts', {
    '@/utils/musicUrlCache': load('src/utils/musicUrlCache.ts', { './apiSourceOrder': order }),
    './sourcePriority': sourcePriority,
    __global: { lx: { apiInitPromise: [apiReady] } },
    '@/config/constant': load('src/config/constant.ts'),
    '@/utils/musicSdk': {
      default: {
        tx: {
          getMusicUrl: () => {
            sourceCalls++
            return { promise: Promise.resolve({ url: 'https://source.example/song.mp3', type: '128k' }) }
          },
        },
      },
    },
    '@/utils/data': data,
    '@/utils': { toOldMusicInfo: music => music },
    '@/utils/tools': {},
    '@/store/setting/state': { default: { setting } },
    '@/utils/message': message,
    '@/utils/musicSdk/api-source': {},
    '@/core/qqMusicUrl': { ...h.playback, getQQMusicUrlByAccount: h.resolve },
    '@/core/musicUrlValidation': h.playback,
  })
  return {
    pipeline,
    setting,
    sourcePriority,
    resolve: options => pipeline.handleGetOnlineMusicUrl({ musicInfo: song, allowToggleSource: false, onToggleSource() {}, ...options }),
    sourceCalls: () => sourceCalls,
  }
}

test('unmarked previews in both account channels fall back to the selected source', async() => {
  const h = harness({ probe: url => ({ ...fullAudio(url), durationMs: 30000 }) })
  const online = onlineHarness(h)
  assert.equal((await online.resolve({ isRefresh: false })).url, 'https://source.example/song.mp3')
  assert.equal(h.requests.length, 2)
  assert.ok(h.probes.every(probe => probe.inspect))
  assert.equal(online.sourceCalls(), 1)
})

for (const failure of ['playback', 'cooldown']) {
  test(`account recovery skips ${failure} failures before choosing a healthy alternate CDN`, async() => {
    const bad = 'https://bad.example/M500media.mp3'
    const h = harness({ ticket: () => response('M500media.mp3', { sip: ['https://bad.example/', 'https://audio.example/'] }) })
    const failed = new Set()
    const online = onlineHarness(h, Promise.resolve(true), {}, failure === 'cooldown' ? failed : undefined)
    assert.equal((await online.resolve({ isRefresh: false })).url, bad)
    failed.add(bad)
    h.probes.length = 0
    const retry = await online.resolve({ isRefresh: true, rejectedUrls: failure === 'playback' ? failed : undefined })
    assert.equal(retry.url, standard)
    assert.deepEqual(h.probes, [{ url: standard, inspect: true }])
    assert.equal(h.requests.length, 2)
    assert.equal(online.sourceCalls(), 0)
  })
}

test('rejected account URLs do not consume the six-candidate probe budget', async() => {
  const rejectedBases = Array.from({ length: 6 }, (_, index) => `https://bad${index}.example/`)
  const rejectedUrls = new Set(rejectedBases.map(base => `${base}M500media.mp3`))
  const h = harness({ ticket: () => response('M500media.mp3', { sip: [...rejectedBases, 'https://audio.example/'] }) })
  const online = onlineHarness(h)
  assert.equal((await online.resolve({ isRefresh: true, rejectedUrls })).url, standard)
  assert.deepEqual(h.probes, [{ url: standard, inspect: true }])
  assert.equal(h.requests.length, 1)
  assert.equal(online.sourceCalls(), 0)
})

test('an account URL rejected while its probe is pending cannot beat a healthy CDN', async() => {
  const first = deferred(); const second = deferred(); const rejectedUrls = new Set()
  const bad = 'https://bad.example/M500media.mp3'
  const h = harness({
    ticket: () => response('M500media.mp3', { sip: ['https://bad.example/', 'https://audio.example/'] }),
    probe: url => url === bad ? first.promise : second.promise,
  })
  const online = onlineHarness(h)
  const request = online.resolve({ isRefresh: true, rejectedUrls })
  await flush()
  rejectedUrls.add(bad)
  first.resolve(fullAudio(bad))
  await flush()
  second.resolve(fullAudio(standard))
  assert.equal((await request).url, standard)
  assert.equal(online.sourceCalls(), 0)
})

test('rejecting every account candidate still falls back to a selected script without probing those URLs', async() => {
  const h = harness()
  const online = onlineHarness(h)
  assert.equal((await online.resolve({ isRefresh: true, rejectedUrls: new Set([standard]) })).url, 'https://source.example/song.mp3')
  assert.equal(h.requests.length, 2)
  assert.equal(h.probes.length, 0)
  assert.equal(online.sourceCalls(), 1)
})

const cachedQQUrl = 'https://isure.stream.qqmusic.qq.com/M500media.mp3?vkey=cached'
const cachedOnlineHarness = (h, cachedUrl = cachedQQUrl) => {
  const writes = []
  const data = {
    getMusicUrl: async() => cachedUrl,
    saveMusicUrl: async(music, quality, url) => { writes.push({ music, quality, url }); cachedUrl = url },
  }
  const online = onlineHarness(h, Promise.resolve(true), data)
  const api = load('src/core/music/online.ts', {
    '@/utils/musicUrlCache': load('src/utils/musicUrlCache.ts', { './apiSourceOrder': load('src/utils/apiSourceOrder.ts') }),
    '@/utils/data': data,
    '@/core/list': {},
    '@/store/setting/state': { default: { setting: online.setting } },
    '@/utils/message': message,
    '@/core/qqMusicUrl': h.playback,
    '@/core/musicUrlValidation': h.playback,
    './utils': online.pipeline,
    './sourcePriority': online.sourcePriority,
  })
  return {
    isMusicUrlFailed: online.sourcePriority.isMusicUrlFailed,
    writes,
    online,
    resolve: options => api.getMusicUrl({ musicInfo: song, isRefresh: false, allowToggleSource: false, ...options }),
  }
}

test('cached QQ previews are rejected before playback or preloading can reuse them', async() => {
  const h = harness({ probe: url => ({ ...fullAudio(url), durationMs: url === cachedQQUrl ? 30000 : 180000 }) })
  const cache = cachedOnlineHarness(h)
  const validated = []
  assert.equal(await cache.resolve({ validateUrl: async url => { validated.push(url) } }), standard)
  assert.deepEqual(h.probes[0], { url: cachedQQUrl, inspect: true })
  assert.equal(cache.isMusicUrlFailed(cachedQQUrl), true)
  assert.deepEqual(validated, [standard])
  assert.equal(cache.writes[0].url, standard)
  assert.equal(h.requests.length, 1)
})

test('account selection and full cache hits reuse the same native media metadata', async() => {
  let calls = 0
  const media = load('src/utils/nativeModules/remoteAudio.ts', {
    'react-native': { NativeModules: { UtilsModule: { startRemoteAudioProbe: async(_id, url) => { calls++; return fullAudio(url) } } } },
  })
  const h = harness({ ticket: () => response(cachedQQUrl, { sip: [] }), probe: media.probeRemoteAudio })
  const cache = cachedOnlineHarness(h, '')
  assert.equal(await cache.resolve(), cachedQQUrl)
  assert.equal(await cache.resolve(), cachedQQUrl)
  assert.equal(calls, 1)
  assert.equal(h.requests.length, 1)
  assert.equal(cache.writes.length, 1)
})

test('non-QQ songs with proxy cache URLs also require completeness checks', async() => {
  const h = harness()
  const cache = cachedOnlineHarness(h, 'https://source.example/song.mp3')
  assert.equal(await cache.resolve({ musicInfo: { ...song, source: 'wy' } }), 'https://source.example/song.mp3')
  assert.equal(h.probes.length, 1)
  assert.equal(h.requests.length, 0)
})

test('account candidates keep the original duration when resolving a remembered replacement', async() => {
  const h = harness()
  const original = { ...song, interval: '01:37' }
  assert.equal(await h.resolve(song, '128k', '128k', { expectedMusicInfo: original }), null)
  assert.equal(h.probes.length, 2)
  assert.equal((await h.resolve({ ...song, interval: '00:12' }, '128k', '128k', { expectedMusicInfo: song })).url, standard)
})

test('cancelling a cached QQ duration check stops native IO without fallback', async() => {
  const media = mediaHarness()
  const h = harness({ probe: media.probe })
  const cache = cachedOnlineHarness(h)
  let cancel
  const result = cache.resolve({ onCancel: fn => { cancel = fn } })
  await flush()
  assert.equal(media.started.length, 1)
  cancel()
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  assert.deepEqual(media.cancelled, [media.started[0].id])
  assert.equal(h.requests.length, 0)
  assert.equal(cache.online.sourceCalls(), 0)
  assert.equal(cache.writes.length, 0)
  assert.equal(cache.isMusicUrlFailed(cachedQQUrl), false)
})

test('cross-platform fallback also rejects cached QQ previews', async() => {
  const h = harness({ probe: url => ({ ...fullAudio(url), durationMs: 30000 }) })
  const online = onlineHarness(h, Promise.resolve(true), { getMusicUrl: async() => cachedQQUrl })
  const result = await online.pipeline.getOnlineOtherSourceMusicUrl({
    musicInfos: [song], quality: '128k', isRefresh: false, onToggleSource() {},
  })
  assert.equal(result.url, 'https://source.example/song.mp3')
  assert.deepEqual(h.probes, [{ url: cachedQQUrl, inspect: true }])
  assert.equal(online.sourceCalls(), 1)
})

test('the online player forwards forced refresh and reaches source after both tickets fail', async() => {
  let working = true
  let checks = 0
  const realMedia = load('src/utils/nativeModules/remoteAudio.ts', {
    'react-native': { NativeModules: { UtilsModule: { startRemoteAudioProbe: async() => { checks++; return { ...fullAudio(standard), readable: working } } } } },
  })
  const h = harness({ probe: realMedia.probeRemoteAudio })
  const online = onlineHarness(h)
  assert.equal((await online.resolve({ isRefresh: false })).url, standard)
  working = false
  assert.equal((await online.resolve({ isRefresh: true })).url, 'https://source.example/song.mp3')
  assert.equal(checks, 3)
  assert.equal(online.sourceCalls(), 1)
})

test('the online player forwards cancellation without requesting a custom source', async() => {
  let cancel
  const online = onlineHarness(harness({ ticket: () => new Promise(() => {}) }))
  const result = online.resolve({ onCancel: fn => { cancel = fn } })
  await flush()
  cancel()
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  assert.equal(online.sourceCalls(), 0)
})

test('cancellation survives the handoff from account fallback to source initialization', async() => {
  const ready = deferred()
  const h = harness({ ticket: () => response('') })
  const online = onlineHarness(h, ready.promise)
  let cancel
  const result = online.resolve({ onCancel: fn => { cancel = fn } })
  await flush()
  assert.equal(h.requests.length, 2)
  cancel()
  ready.resolve(true)
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  assert.equal(online.sourceCalls(), 0)
})

test('transport cleanup errors do not escape abort or hide the cancellation result', async() => {
  const controller = new AbortController()
  let rejectTransport
  const transport = new Promise((_resolve, reject) => { rejectTransport = reject })
  const result = abort.withAbort(transport, controller.signal, () => { throw new Error('cleanup failed') })
  controller.abort()
  await assert.rejects(result, { message: message.requestMsg.cancelRequest })
  rejectTransport(new Error('late transport failure'))
  await flush()
})

test('account web fallback rechecks a rotating ticket URI rejected by the App channel', async() => {
  for (const rejected of ['preview', 'failed-target']) {
    let calls = 0
    const first = 'https://cdn.example/old.mp3'; const next = 'https://cdn.example/full.mp3'
    const media = load('src/utils/nativeModules/remoteAudio.ts', {
      'react-native': {
        NativeModules: {
          UtilsModule: {
            startRemoteAudioProbe: async() => (++calls === 1
              ? { ...fullAudio(standard), durationMs: rejected === 'preview' ? 12000 : 180000, resolvedUrl: first }
              : { ...fullAudio(standard), resolvedUrl: next }),
            cancelRemoteAudioProbe() {},
          },
        },
      },
    })
    const h = harness({ probe: media.probeRemoteAudio, discard: media.discardRedirectedAudioProbe })
    const result = await h.resolve(song, '128k', '128k', { isUrlRejected: u => rejected === 'failed-target' && u === first })
    assert.equal(result?.media.resolvedUrl, next)
    assert.equal(h.requests.length, 2); assert.equal(calls, 2)
    assert.equal((await h.resolve()).media.resolvedUrl, next)
    assert.equal(calls, 2, 'keep the accepted result cached')
  }
})

test('5s and 15s consumers share one native read but not a deadline, in either arrival order', async() => {
  for (const shortFirst of [true, false]) {
    const timers = new Map(); let id = 0; const reads = []; const cancelled = []
    const clock = { setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id }, clearTimeout: id => timers.delete(id) }
    const media = load('src/utils/nativeModules/remoteAudio.ts', {
      'react-native-background-timer': { default: clock },
      'react-native': {
        NativeModules: {
          UtilsModule: {
            startRemoteAudioProbe: (_id, _url, _inspect, ms) => { const r = { ...deferred(), ms }; reads.push(r); return r.promise },
            cancelRemoteAudioProbe: key => { cancelled.push(key) },
          },
        },
      },
    })
    const request = ms => media.probeRemoteAudio(standard, true, { timeoutMs: ms })
    const [a, b] = (shortFirst ? [5000, 15000] : [15000, 5000]).map(request)
    const [short, long] = shortFirst ? [a, b] : [b, a]
    assert.deepEqual(reads.map(read => read.ms), [15000])
    const timer = [...timers.values()].find(t => t.ms === 5000)
    assert.ok(timer); timer.fn()
    assert.equal((await short).reason, 'timeout'); assert.deepEqual(cancelled, [])
    reads[0].resolve(fullAudio(standard)); assert.equal((await long).durationMs, 180000)
    assert.equal(timers.size, 0)
  }
})

test('an HTTP rejection of a redirected account CDN excludes its direct URL on the next ticket', async() => {
  const failed = new Set(); const gone = 'https://gone.example/M500media.mp3'
  const h = harness({
    ticket: param => response('M500media.mp3', { sip: param.platform === '23' ? ['https://proxy.example/'] : ['https://gone.example/', 'https://good.example/'] }),
    probe: u => u.includes('proxy.example') ? { readable: false, resolvedUrl: gone, reason: 'http_error', httpStatus: 404 } : fullAudio(u),
  })
  const result = await h.resolve(song, '128k', '128k', { isUrlRejected: u => failed.has(u), onTargetFailed: u => failed.add(u) })
  assert.equal(result.url, 'https://good.example/M500media.mp3')
  assert.deepEqual([...failed], [gone]); assert.ok(!h.probes.some(p => p.url === gone))
})
