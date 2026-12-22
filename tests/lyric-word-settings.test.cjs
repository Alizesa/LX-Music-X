const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createUpdateApp } = require('./helpers/update-flow.cjs')

test('word-by-word lyric defaults on for existing settings that do not have the key yet', async() => {
  const app = createUpdateApp({ settings: { 'common.isAgreePact': true } })
  const result = await app.setting.initSetting()
  assert.equal(result.setting['playDetail.isWordByWordLyric'], true)
})

test('an explicit line-by-line lyric preference survives setting initialization', async() => {
  const app = createUpdateApp({ settings: { 'common.isAgreePact': true, 'playDetail.isWordByWordLyric': false } })
  const result = await app.setting.initSetting()
  assert.equal(result.setting['playDetail.isWordByWordLyric'], false)
})
