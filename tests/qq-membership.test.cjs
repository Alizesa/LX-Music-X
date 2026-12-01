const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load, deferred } = require('./helpers/load.cjs')

const start = Date.UTC(2026, 10, 30, 15, 59, 30)
const body = (identity, extra = {}) => ({ code: 0, membership: { code: 0, data: { identity, ...extra } } })
const setup = () => {
  let now = start
  const logs = []
  const api = load('src/utils/qqMusicMembership.ts', {
    '@/utils/playbackLog': { playbackLogState: (event, key, fields) => { logs.push({ event, data: fields() }) } },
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
  assert.equal(api.parseQQMusicMembership(body({ vip: 1 })).until, start + 300000)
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

test('parallel foreground and preload lookups share one result, cache expires, and diagnostics omit all credentials', async() => {
  const { api, logs, advance } = setup(); const gate = deferred(); let calls = 0
  const read = async() => { calls++; return gate.promise }
  const preloadKey = api.getQQMusicPlaybackRevision()
  const a = api.readQQMusicMembership(read); const b = api.readQQMusicMembership(read)
  gate.resolve({ account: 'private-account-id', membership: api.parseQQMusicMembership(body({ vip: 1, overdate: '2026-11-30' })) })
  assert.deepEqual(await Promise.all([a, b]), [true, true]); assert.equal(await api.readQQMusicMembership(read), true)
  assert.equal(api.getQQMusicPlaybackRevision(), preloadKey)
  assert.equal(calls, 1); assert.equal(logs[0].event, 'qq.membership'); assert.equal(logs[0].data.status, 'vip'); assert.equal(logs[1].data.source, 'cache')
  assert.ok(!JSON.stringify(logs).includes('private-account-id'))
  const old = api.getQQMusicMembershipContext(); advance(30000)
  const refreshedKey = api.getQQMusicPlaybackRevision()
  assert.notEqual(refreshedKey, preloadKey)
  assert.notEqual(api.getQQMusicMembershipContext(), old)
  const failure = async() => { calls++; throw new Error('private-ticket') }
  assert.equal(await api.readQQMusicMembership(failure), null); assert.equal(await api.readQQMusicMembership(failure), null)
  assert.equal(api.getQQMusicPlaybackRevision(), refreshedKey)
  assert.equal(calls, 2); assert.equal(logs.at(-1).data.status, 'unknown'); assert.ok(!JSON.stringify(logs).includes('private-ticket'))
  advance(30000)
  assert.equal(await api.readQQMusicMembership(async() => ({ account: 'another', membership: api.parseQQMusicMembership(body({ vip: 0 })) })), false)
  assert.equal(logs.at(-1).data.status, 'non_vip')
})

test('a late membership result from before a session switch cannot change the new account state or logs', async() => {
  const { api, logs } = setup(); const gate = deferred(); let signal
  const old = api.readQQMusicMembership(async s => { signal = s; return gate.promise })
  api.resetQQMusicMembership(); assert.equal(signal.aborted, true)
  const current = () => ({ account: 'B', membership: api.parseQQMusicMembership(body({ vip: 0 })) })
  assert.equal(await api.readQQMusicMembership(async() => current()), false)
  const key = api.getQQMusicMembershipContext()
  gate.resolve({ account: 'A', membership: api.parseQQMusicMembership(body({ vip: 1 })) }); assert.equal(await old, null)
  assert.equal(api.getQQMusicMembershipContext(), key); assert.deepEqual(logs.map(row => row.data.status), ['non_vip'])
})
