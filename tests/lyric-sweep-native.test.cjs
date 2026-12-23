const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

test('native lyric masks advance within glyphs, across wraps and stop in gaps',
  { skip: !process.env.CI && 'Java compilation runs only in CI' }, () => {
    const temp = fs.realpathSync(os.tmpdir())
    const dir = fs.mkdtempSync(path.join(temp, 'lx-lyric-sweep-'))
    const options = { encoding: 'utf8', timeout: 30000 }
    try {
      const source = path.join(__dirname, '../android/app/src/main/java/cn/toside/music/mobile/lyric/LyricSweep.java')
      const fixture = path.join(__dirname, 'native/LyricSweepTest.java')
      const compile = spawnSync('javac', ['-encoding', 'UTF-8', '-d', dir, source, fixture], options)
      assert.equal(compile.status, 0, compile.stderr || String(compile.error))
      const run = spawnSync('java', ['-cp', dir, 'cn.toside.music.mobile.lyric.LyricSweepTest'], options)
      assert.equal(run.status, 0, run.stderr || String(run.error))
    } finally {
      if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, { recursive: true, force: true })
    }
  })
