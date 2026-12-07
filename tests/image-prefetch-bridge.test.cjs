const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { transformSync } = require('@babel/core')
const { EventEmitter } = require('node:events')
const { load, flush } = require('./helpers/load.cjs')

const rnRoot = path.dirname(require.resolve('react-native/package.json'))
// Run the installed RN bridge, including its two maps of pending native callbacks.
const createBridge = () => {
  const app = {
    __fbBatchedBridgeConfig: {
      remoteModuleConfig: [
        ['ImageLoader', null, ['prefetchImage', 'abortRequest'], [0], []],
        ['UtilsModule', null, ['startCoverPrefetch', 'cancelCoverPrefetch'], [0], []],
      ],
    },
  }
  const rn = (file, mocks, hasJSX = false) => {
    const filename = path.join(rnRoot, 'Libraries', file)
    const plugins = ['@babel/plugin-transform-flow-strip-types', '@babel/plugin-transform-modules-commonjs']
    if (hasJSX) plugins.push('@babel/plugin-transform-react-jsx')
    const { code } = transformSync(fs.readFileSync(filename, 'utf8'), { filename, configFile: false, babelrc: false, plugins })
    const module = { exports: {} }
    vm.runInNewContext(code, { module, exports: module.exports, global: app, __DEV__: false, require: name => mocks[name] ?? {} }, { filename })
    return module.exports
  }
  const MessageQueue = rn('BatchedBridge/MessageQueue.js', {
    '../Performance/Systrace': { beginEvent() {}, endEvent() {}, counterEvent() {} },
    '../vendor/core/ErrorUtils': { reportFatalError: error => { throw error } },
  })
  const queue = new MessageQueue()
  const nativeModules = rn('BatchedBridge/NativeModules.js', { './BatchedBridge': queue, invariant: assert.ok })
  const Image = rn('Image/Image.android.js', {
    './NativeImageLoaderAndroid': nativeModules.ImageLoader,
    '../StyleSheet/StyleSheet': { create: x => x },
    react: { forwardRef: f => f },
  }, true)

  // The RN loader's close event does not settle. The app's API resolves false on cancel.
  const requests = new Map()
  let cancelled = 0
  const drain = () => {
    const [modules, methods, params] = queue.flushedQueue() ?? [[], [], []]
    methods.forEach((method, index) => {
      const ownModule = modules[index] === 1
      if (method === 0) {
        const [first, second, successId] = params[index]
        requests.set(ownModule ? first : second, successId)
        return
      }
      const [id] = params[index]
      const callback = requests.get(id)
      if (!requests.delete(id)) return
      cancelled++
      if (ownModule) queue.__invokeCallback(callback, [false])
    })
  }
  return { Image, nativeModules, drain, queue, requests, get cancelled() { return cancelled } }
}

test('cancelled cover prefetches release both callback slots in the RN bridge', async() => {
  const bridge = createBridge()
  const background = load('src/components/common/ImageBackground.tsx', {
    'react-native': { Image: bridge.Image, NativeModules: bridge.nativeModules }, react: { forwardRef: f => f }, 'react/jsx-runtime': {},
  })
  const changes = new EventEmitter(); const events = new EventEmitter()
  const app = { currentState: 'active', addEventListener: changes.on.bind(changes) }
  const state = { musicInfo: { pic: 'https://fixture/cover0' }, loadErrorPicUrl: '' }
  const applied = []
  await load('src/core/init/common.ts', {
    'react-native': { AppState: app },
    '@/store/player/state': { default: state },
    '@/components/common/ImageBackground': background,
    '@/core/common': { setBgPic: pic => applied.push(pic) },
  }, { global: { state_event: events } }).default({ 'theme.dynamicBg': true })
  bridge.drain()
  for (let index = 1; index < 200; index++) {
    state.musicInfo.pic = `https://fixture/cover${index}`
    events.emit('playerMusicInfoChanged')
    bridge.drain()
  }
  app.currentState = 'background'
  changes.emit('change', 'background')
  bridge.drain()
  await flush()
  assert.equal(bridge.cancelled, 200)
  assert.equal(bridge.requests.size, 0)
  assert.equal(bridge.queue._successCallbacks.size, 0)
  assert.equal(bridge.queue._failureCallbacks.size, 0)
  assert.deepEqual(applied, [])
})

test('older APKs display the background directly without using the leaking RN prefetch', async() => {
  const image = load('src/components/common/ImageBackground.tsx', {
    'react-native': { NativeModules: {}, Image: { prefetch: () => assert.fail('must not call RN prefetch') } },
    react: { forwardRef: f => f },
    'react/jsx-runtime': {},
  })
  assert.equal(await image.prefetch('file:///cover.jpg', () => assert.fail('must not allocate a request ID')), true)
  assert.doesNotThrow(() => image.abortPrefetch(1))
})

test('app-native Fresco prefetch settles every terminal path exactly once',
  { skip: !process.env.CI && 'Java compilation runs only in CI' }, () => {
    const { spawnSync } = require('node:child_process')
    const temp = fs.realpathSync(require('node:os').tmpdir())
    const dir = fs.mkdtempSync(path.join(temp, 'lx-cover-prefetch-'))
    const stubs = {
      'android/net/Uri': 'public class Uri { public static Uri parse(String value) { return new Uri(); } }',
      'com/facebook/common/executors/CallerThreadExecutor': `public class CallerThreadExecutor {
        public static java.util.concurrent.Executor getInstance() { return Runnable::run; }
      }`,
      'com/facebook/react/bridge/Promise': 'public interface Promise { void resolve(Object value); void reject(String code, Throwable error); }',
      'com/facebook/imagepipeline/request/ImageRequestBuilder': `public class ImageRequestBuilder {
        public static ImageRequestBuilder newBuilderWithSource(android.net.Uri uri) { return new ImageRequestBuilder(); }
        public Object build() { return new Object(); }
      }`,
      'com/facebook/datasource/BaseDataSubscriber': `public abstract class BaseDataSubscriber<T> {
        protected abstract void onNewResultImpl(DataSource<T> source);
        protected abstract void onFailureImpl(DataSource<T> source);
        public void onCancellation(DataSource<T> source) {}
      }`,
      'com/facebook/datasource/DataSource': `public class DataSource<T> {
        private BaseDataSubscriber<T> subscriber;
        private boolean finished;
        public boolean closed, notifyCancellation;
        public void subscribe(BaseDataSubscriber<T> listener, java.util.concurrent.Executor executor) { subscriber = listener; }
        public boolean isFinished() { return finished; }
        public Throwable getFailureCause() { return new IllegalStateException("fixture failure"); }
        public void success() { finished = true; subscriber.onNewResultImpl(this); }
        public void failure() { finished = true; subscriber.onFailureImpl(this); }
        public boolean close() {
          if (closed) return false;
          closed = true;
          if (!finished && notifyCancellation) subscriber.onCancellation(this);
          return true;
        }
      }`,
      'com/facebook/drawee/backends/pipeline/Fresco': `import com.facebook.datasource.DataSource;
        public class Fresco {
          public static DataSource<Void> last;
          public static Fresco getImagePipeline() { return new Fresco(); }
          public DataSource<Void> prefetchToDiskCache(Object request, Object context) { return last = new DataSource<>(); }
        }`,
    }
    try {
      const sources = Object.entries(stubs).map(([name, body]) => {
        const file = path.join(dir, name + '.java'); fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, `package ${path.posix.dirname(name).replaceAll('/', '.')};\n${body}`)
        return file
      })
      const owner = path.join(__dirname, '../android/app/src/main/java/cn/toside/music/mobile/utils/CoverPrefetch.java')
      const compile = spawnSync('javac', ['-encoding', 'UTF-8', '-d', dir, ...sources, owner, path.join(__dirname, 'native/CoverPrefetchTest.java')], { encoding: 'utf8', timeout: 30000 })
      assert.equal(compile.status, 0, compile.stderr || String(compile.error))
      const run = spawnSync('java', ['-cp', dir, 'cn.toside.music.mobile.utils.CoverPrefetchTest'], { encoding: 'utf8', timeout: 30000 })
      assert.equal(run.status, 0, run.stderr || String(run.error))
    } finally {
      if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, { recursive: true, force: true })
    }
  })
