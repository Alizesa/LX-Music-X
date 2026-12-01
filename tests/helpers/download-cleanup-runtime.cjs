const { load, flush, deferred } = require('./load.cjs')
const { harness: storageHarness } = require('./download-storage.cjs')
const { task, song } = require('./download-runtime.cjs')

const createHarness = async({ active = [], history = [], receipts = new Map(), cover, catalog, downloadSettings = {}, probeMusicInfo = async() => null, url = async() => 'https://fixture/audio' } = {}) => {
  const disk = storageHarness()
  const files = new Set(history.map(item => item.filePath).filter(Boolean))
  const local = new Set(files)
  const removed = []; const enqueued = []; const acknowledged = []
  const removedNative = []
  const partialOwners = new Map()
  const protectedPaths = new Set()
  const stoppedCovers = []
  const appSettings = { 'download.fileName': '\u6b4c\u540d', ...downloadSettings }
  const settings = { failLocal: false, failUnlink: null, failAck: false, failTags: false }
  await disk.data.saveDownloadActiveTasks(active)
  await disk.data.saveDownloadTasksMigrated()
  await disk.data.saveDownloadHistoryMigrated()
  await disk.data.saveDownloadPath({ uri: 'content://fixture/dir' })
  const constants = load('src/config/constant.ts')
  const historyKey = item => `${constants.storageDataPrefix.downloadHistoryItem}${item.createdAt}__${encodeURIComponent(item.id)}`
  await disk.data.saveDownloadHistoryItems(history.map(item => [historyKey(item), item]))
  let urlCalls = 0
  const start = () => {
    const data = disk.createData()
    const historyApi = load('src/core/downloadHistory.ts', { '@/config/constant': constants, '@/utils/data': data })
    const catalogApi = load('src/core/downloadCatalog.ts', { '@/utils/musicSdk/tx/musicInfo': { default: probeMusicInfo } })
    const clock = new Map(); let nextTimer = 0; let listener
    const api = load('src/core/download.ts', {
      '@/core/list': {
        addListMusics: async(_id, items) => { await catalog?.beforeLocal?.(items); items.forEach(item => local.add(item.id)) },
        removeListMusics: async(_id, paths) => {
          if (settings.failLocal) throw new Error('LOCAL write failed')
          paths.forEach(path => local.delete(path))
        },
      },
      '@/core/music': { getMusicUrl: args => { urlCalls++; return url(args) }, getPicPath: async() => cover ? 'https://fixture/cover.jpg' : '', getLyricInfo: async() => ({ lyric: '' }) },
      '@/config/constant': constants,
      '@/store/setting/state': { default: { setting: appSettings } },
      '@/utils': { filterFileName: value => value },
      '@/utils/lrcTools': { buildLyrics: () => '' },
      '@/utils/data': data,
      '@/utils/temporaryPaths': load('src/utils/temporaryPaths.ts', {
        'react-native': {
          NativeModules: {
            CacheModule: {
              protectCachePath: path => { protectedPaths.add(path); return true },
              unprotectCachePath: path => { protectedPaths.delete(path); return true },
            },
          },
        },
      }),
      './downloadHistory': historyApi,
      './downloadCatalog': catalogApi,
      '@/utils/fs': {
        privateStorageDirectoryPath: '/private',
        temporaryDirectoryPath: '/temp',
        extname: value => value.split('.').at(-1),
        downloadFile: (_url, path) => { files.add(path); return { jobId: 1, promise: cover.download(_url, path) } },
        stopDownload: id => { stoppedCovers.push(id) },
        existsFile: async path => files.has(path),
        unlink: async path => {
          await catalog?.beforeUnlink?.(path)
          if (path.startsWith('/temp/') && cover.unlink) await cover.unlink(path)
          if (settings.failUnlink === path) throw new Error('unlink failed')
          if (!files.delete(path)) throw new Error('file missing')
          removed.push(path)
        },
      },
      '@/utils/localMediaMetadata': {
        writeDownloadMetadata: async(...args) => { if (cover?.metadata) await cover.metadata(...args); if (settings.failTags) throw new Error('tags failed') },
        restoreDownloadTags: async(path, id) => { await cover.restore(path, id); files.delete(`/private/lx-tag-recovery/${id}.ready`) },
      },
      '@/utils/nativeModules/download': {
        onDownloadUpdate: callback => { listener = callback },
        getDownloadState: async id => receipts.get(id) ?? null,
        getDownloadCompletionIds: async() => [...receipts].map(([nativeId, state]) => ({ nativeId, taskId: state.taskId })),
        acknowledgeDownloadCompletion: async id => {
          await catalog?.beforeAck?.()
          if (settings.failAck) throw new Error('ack failed')
          acknowledged.push(id); receipts.delete(id)
        },
        enqueueDownload: async options => { enqueued.push(options); return `work-${enqueued.length}` },
        removeDownload: async(nativeId, taskId, deletePartial) => {
          removedNative.push({ nativeId, taskId, deletePartial })
          await catalog?.beforeNativeRemove?.(nativeId, taskId, deletePartial)
          const owner = partialOwners.get(taskId)
          if (deletePartial && (!nativeId || !owner || owner === nativeId)) {
            files.delete(`/private/downloads/${taskId}.part`)
            partialOwners.delete(taskId)
          }
        },
        pauseDownload: async() => {},
      },
      '@/utils/tools': { toMD5: value => value },
      '@/utils/common': { sizeFormate: String },
    }, {
      setTimeout: (fn, delay) => { const id = ++nextTimer; clock.set(id, { fn, delay }); return id },
      clearTimeout: id => clock.delete(id),
      global: { app_event: { downloadCountUpdate() {}, downloadListUpdate() {}, downloadTaskUpdate() {} }, i18n: { t: key => key } },
    })
    return {
      api,
      catalogApi,
      data,
      historyApi,
      clock,
      emit: event => listener(event),
      run: async delay => {
        for (const [id, timer] of [...clock]) if (timer.delay === delay) { clock.delete(id); timer.fn() }
        await flush()
      },
    }
  }
  return { ...start(), restart: start, disk, files, local, removed, enqueued, receipts, acknowledged, removedNative, partialOwners, settings, appSettings, protectedPaths, stoppedCovers, historyKey, urlCalls: () => urlCalls, journalKeys: () => [...disk.values.keys()].filter(key => key.startsWith('@download_cleanup__')) }
}

const item = id => ({ id: String(id), name: String(id), singer: 'Singer', quality: '128k', filePath: `content://fixture/${id}`, createdAt: Number(id) + 1 })
const completed = (id, nativeId, path, downloaded = 1024) => ({ taskId: id, nativeId, status: 'completed', filePath: path, fileName: `${id}.mp3`, downloaded, total: downloaded })

module.exports = { createHarness, item, completed, task, song, flush, deferred }
