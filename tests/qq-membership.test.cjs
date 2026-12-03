const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load, deferred } = require('./helpers/load.cjs')

const start = Date.UTC(2026, 10, 30, 15, 59, 30)
const body = (identity, extra = {}) => ({ code: 0, membership: { code: 0, data: { identity, ...extra } } })
const setup = () => {
  let now = start
  const logs = []
  const api = load('src/utils/qqMusicMembership.ts', {
    '@/utils/playbackLog': { playbackLog: (event, fields) => { logs.push({ event, data: fields() }) } },
  }, { Date: class extends Date { static now() { return now } } })
  return { api, logs, advance: ms => { now += ms } }
}

test('all known QQ music membership flags honor Shanghai end dates, including the last day', () => {
  const { api } = setup()
  for (const [flag, end] of [['vip', 'overdate'], ['HugeVip', 'HugeVipEnd'], ['eight', 'eightEnd'], ['twelve', 'twelveEnd'], ['CPLoverFlag', 'CPLoverEnd'], ['svip', 'send']]) {
    for (const expiry of ['2026-11-30', '20261130', '2026-12-01 00:00:00', '20261201000000', (start + 30000) / 1000, start + 30000]) {
      const fields = { [flag]: '1', [end]: expiry }
      const response = flag === 'svip' ? body({ vip: 0 }, fields) : body({ vip: 0, ...fields })
      const result = api.parseQQMusicMembership(response)
      assert.equal(result.vip, true); assert.equal(result.until, start + 30000)
      assert.equal(api.parseQQMusicMembership(response, start + 30000).vip, false)
    }
  }
  assert.equal(api.parseQQMusicMembership(body({ vip: 1 })).until, Infinity)
  assert.equal(api.parseQQMusicMembership(body({ vip: 1, overdate: start + 3600000 })).until, start + 3600000)
  assert.equal(api.parseQQMusicMembership(body({ vip: '0' })).vip, false)
})

test('errors, missing data and ambiguous fields are unknown rather than confirmed free accounts', () => {
  const { api } = setup()
  for (const response of [null, {}, { membership: body({ vip: 0 }).membership }, { ...body({ vip: 1 }), code: 1000 },
    { code: 0, membership: { code: 1, data: { identity: { vip: 0 } } } }, body({}), body({ vip: 'unexpected' }),
    body({ vip: 1, overdate: '2026-02-30' }), body({ vip: 0, HugeVip: 1, HugeVipEnd: 'invalid' })]) {
    assert.equal(api.parseQQMusicMembership(response), null)
  }
})

test('startup and manual refresh share only in-flight work, and playback can read without probing', async() => {
  const { api, logs, advance } = setup(); const gate = deferred(); let calls = 0
  const read = async() => { calls++; return gate.promise }
  const preloadKey = api.getQQMusicPlaybackRevision()
  const a = api.refreshQQMusicMembership('startup', read); const b = api.refreshQQMusicMembership('manual', read)
  assert.equal(api.getCachedQQMusicPlaybackMembership(), null)
  gate.resolve({ account: 'private-account-id', membership: api.parseQQMusicMembership(body({ vip: 1 })) })
  assert.deepEqual(await Promise.all([a, b]), [true, true])
  assert.equal(api.getCachedQQMusicPlaybackMembership(), true)
  assert.equal(api.getQQMusicPlaybackRevision(), preloadKey)
  assert.equal(calls, 1); assert.equal(logs[0].event, 'qq.membership'); assert.equal(logs[0].data.status, 'vip')
  assert.equal(await api.refreshQQMusicMembership('manual', async() => {
    calls++; return { account: 'private-account-id', membership: api.parseQQMusicMembership(body({ vip: 0 })) }
  }), false)
  assert.notEqual(api.getQQMusicPlaybackRevision(), preloadKey)
  advance(3_600_000)
  assert.equal(api.getCachedQQMusicPlaybackMembership(), false)
  assert.equal(calls, 2)
  assert.deepEqual(logs.map(({ data }) => data.trigger), ['startup', 'manual'])
  assert.ok(!JSON.stringify(logs).includes('private-account-id'))
})

test('actual membership expiry becomes unknown without a timer or a network lookup', async() => {
  const { api, logs, advance } = setup()
  await api.refreshQQMusicMembership('startup', async() => ({
    account: 'fixture', membership: api.parseQQMusicMembership(body({ vip: 1, overdate: '2026-11-30' })),
  }))
  const activeKey = api.getQQMusicPlaybackRevision(); const activeContext = api.getQQMusicMembershipContext()
  advance(30_000)
  assert.equal(api.getCachedQQMusicPlaybackMembership(), null)
  assert.notEqual(api.getQQMusicPlaybackRevision(), activeKey)
  assert.notEqual(api.getQQMusicMembershipContext(), activeContext)
  assert.equal(logs.length, 1)
})

test('a failed manual refresh preserves a confirmed status for the same login, but logout clears it', async() => {
  const { api, logs } = setup()
  await api.refreshQQMusicMembership('startup', async() => ({ account: 'fixture', membership: { vip: false, until: Infinity } }))
  const key = api.getQQMusicPlaybackRevision(); const context = api.getQQMusicMembershipContext()
  assert.equal(await api.refreshQQMusicMembership('manual', async() => { throw new Error('private-ticket') }), false)
  assert.equal(api.getQQMusicPlaybackRevision(), key)
  assert.equal(api.getQQMusicMembershipContext(), context)
  assert.equal(logs.at(-1).data.reason, 'request_failed'); assert.ok(!JSON.stringify(logs).includes('private-ticket'))
  assert.equal(await api.refreshQQMusicMembership('manual', async() => ({ account: '', membership: null, reason: 'no_session' })), null)
  assert.equal(api.getCachedQQMusicPlaybackMembership(), null)
  assert.notEqual(api.getQQMusicPlaybackRevision(), key)
})

test('a late membership result from before a session switch cannot change the new account state or logs', async() => {
  const { api, logs } = setup(); const gate = deferred(); let signal
  const old = api.refreshQQMusicMembership('startup', async s => { signal = s; return gate.promise })
  api.resetQQMusicMembership(); assert.equal(signal.aborted, true)
  const current = () => ({ account: 'B', membership: api.parseQQMusicMembership(body({ vip: 0 })) })
  assert.equal(await api.refreshQQMusicMembership('account', async() => current()), false)
  const key = api.getQQMusicMembershipContext()
  gate.resolve({ account: 'A', membership: api.parseQQMusicMembership(body({ vip: 1 })) }); assert.equal(await old, null)
  assert.equal(api.getQQMusicMembershipContext(), key); assert.deepEqual(logs.map(row => row.data.status), ['non_vip'])
})

test('renewal replaces a stale lookup without losing a confirmed membership on failure', async() => {
  const { api, logs } = setup()
  const old = deferred(); const next = deferred(); const account = 'fixture'
  await api.refreshQQMusicMembership('startup', async() => ({ account, membership: { vip: false, until: Infinity } }))
  const context = api.getQQMusicMembershipContext()
  let signal
  const stale = api.refreshQQMusicMembership('manual', s => { signal = s; return old.promise })
  const renewed = api.refreshQQMusicMembership('renewal', () => next.promise)
  assert.equal(signal.aborted, true)
  old.resolve({ account, membership: { vip: true, until: Infinity } })
  assert.equal(await stale, null)
  assert.equal(api.getQQMusicMembershipContext(), context)

  let redundantLookups = 0
  const joined = api.refreshQQMusicMembership('manual', async() => { redundantLookups++; return { account, membership: null } })
  next.resolve({ account, membership: null, reason: 'request_failed' })
  assert.deepEqual(await Promise.all([renewed, joined]), [false, false])
  assert.equal(redundantLookups, 0)
  assert.equal(api.getQQMusicMembershipContext(), context)
  assert.deepEqual(logs.map(({ data }) => data.trigger), ['startup', 'renewal'])
})
