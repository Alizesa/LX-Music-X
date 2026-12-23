const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const compiled = new Map()
const load = (file, mocks = {}, globals = {}) => {
  if (!compiled.has(file)) {
    compiled.set(file, ts.transpileModule(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText)
  }
  const context = {
    exports: {},
    AbortController,
    Buffer,
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    require: name => {
      if (name === './quality' && file.startsWith('src/utils/musicSdk/tx/') && !Object.hasOwn(mocks, name)) return load('src/utils/musicSdk/tx/quality.js', { '../../index': mocks['../../index'] ?? {} })
      if (name === './downloadQuality' && !Object.hasOwn(mocks, name)) return load('src/core/downloadQuality.ts')
      if (name === './downloadCatalog' && !Object.hasOwn(mocks, name)) return load('src/core/downloadCatalog.ts', { '@/utils/musicSdk/tx/musicInfo': { default: async() => null } })
      if (name === './downloadAudio' && !Object.hasOwn(mocks, name)) return load('src/core/downloadAudio.ts', { '@/utils/nativeModules/remoteAudio': {} })
      if ((name === './musicUrlValidation' || name === '@/core/musicUrlValidation') && !Object.hasOwn(mocks, name)) {
        const dependencies = { '@/utils/nativeModules/remoteAudio': mocks['@/utils/nativeModules/remoteAudio'] ?? {} }
        for (const key of ['@/utils/abort', '@/utils/playbackLog']) if (Object.hasOwn(mocks, key)) dependencies[key] = mocks[key]
        return load('src/core/musicUrlValidation.ts', dependencies, globals)
      }
      if (name === './detailCache' && !Object.hasOwn(mocks, name)) return { getDetailCache: async() => null, saveDetailCache() {}, saveDetailCacheAndWait: async() => true }
      if (name === '@/utils/playbackLog' && !Object.hasOwn(mocks, name)) return require('./playback-log.cjs')
      if (name === '@/utils/message' && !Object.hasOwn(mocks, name)) return load('src/utils/message.ts')
      if (name === './message' && file === 'src/utils/abort.ts' && !Object.hasOwn(mocks, name)) return load('src/utils/message.ts')
      if (name === '@/utils/abortable' && !Object.hasOwn(mocks, name)) return load('src/utils/abortable.ts', { './message': load('src/utils/message.ts') })
      if ((name === '@/utils/abort' || name === './abort') && !Object.hasOwn(mocks, name)) return load('src/utils/abort.ts', { './message': load('src/utils/message.ts') })
      if (name === '@/utils/musicSdk/requestScope' && !Object.hasOwn(mocks, name)) return load('src/utils/musicSdk/requestScope.ts')
      if (name === '@/utils/listPage' && !Object.hasOwn(mocks, name)) return load('src/utils/listPage.ts')
      if ((name === '@/utils/temporaryPaths' || name === './temporaryPaths') && !Object.hasOwn(mocks, name)) return load('src/utils/temporaryPaths.ts', { 'react-native': { NativeModules: {}, ...mocks['react-native'] } })
      if (name === '@/utils/qqMusicMembership' && !Object.hasOwn(mocks, name)) return load('src/utils/qqMusicMembership.ts')
      if (name === '@/utils/qqLyricText' && !Object.hasOwn(mocks, name)) return load('src/utils/qqLyricText.ts')
      if (name === '@/utils/lyricTime' && !Object.hasOwn(mocks, name)) return load('src/utils/lyricTime.ts')
      assert.ok(Object.hasOwn(mocks, name), `Unexpected import: ${file}: ${name}`)
      return mocks[name]
    },
    ...globals,
  }
  vm.runInNewContext(compiled.get(file), context, { filename: file })
  return context.exports
}
const deferred = () => {
  let resolvePromise, rejectPromise
  const promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}
const flush = async() => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }

module.exports = { load, deferred, flush }
