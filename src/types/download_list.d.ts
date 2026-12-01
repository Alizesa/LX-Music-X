
// interface DownloadList {

// }


declare namespace LX {
  namespace Download {
    type DownloadTaskStatus = 'resolving'
    | 'run'
    | 'waiting'
    | 'pause'
    | 'finalizing'
    | 'error'
    | 'completed'

    type FileExt = 'mp3' | 'flac' | 'wav' | 'ape' | 'm4a' | 'aac' | 'ogg' | 'opus'

    interface ProgressInfo {
      progress: number
      speed: string
      downloaded: number
      total: number
    }

    interface DownloadTaskActionBase <A> {
      action: A
    }
    interface DownloadTaskActionData<A, D> extends DownloadTaskActionBase<A> {
      data: D
    }
    type DownloadTaskAction<A, D = undefined> = D extends undefined ? DownloadTaskActionBase<A> : DownloadTaskActionData<A, D>

    type DownloadTaskActions = DownloadTaskAction<'start'>
    | DownloadTaskAction<'complete'>
    | DownloadTaskAction<'refreshUrl'>
    | DownloadTaskAction<'statusText', string>
    | DownloadTaskAction<'progress', ProgressInfo>
    | DownloadTaskAction<'error', {
      error?: string
      message?: string
    }>

    interface ListItem {
      id: string
      isComplate: boolean
      status: DownloadTaskStatus
      statusText: string
      downloaded: number
      total: number
      progress: number
      speed: string
      metadata: {
        musicInfo: LX.Music.MusicInfoOnline
        url: string | null
        quality: LX.Quality
        ext: FileExt
        fileName: string
        filePath: string
      }
    }

    interface saveDownloadMusicInfo {
      list: ListItem[]
      addMusicLocationType: LX.AddMusicLocationType
    }

    interface MediaInfo {
      flacFramesVerified?: true
      extension: FileExt
      mimeType: string
      contentLength?: number
    }

    interface DownloadTask {
      id: string
      musicInfo: LX.Music.MusicInfoOnline
      quality: LX.Quality
      /** 按 QQ 曲库最高音质确定的下载档位，重试时继续保持。 */
      requestedQuality?: LX.Quality
      /** 新任务已按本次选择和歌曲快照定档，恢复/重试不再探测曲库。 */
      qualityPlanned?: boolean
      status: DownloadTaskStatus
      progress: ProgressInfo
      fileName: string
      filePath?: string
      directoryUri: string
      media?: MediaInfo
      nativeId?: string
      /** 文件已下载，归档失败时复用它重试，避免重新取链下载。 */
      pendingCompletion?: { downloaded: number, total: number }
      error?: string
      createdAt: number
    }

    /** 已完成任务的轻量记录：只保留展示、删除文件、查重需要的字段 */
    interface DownloadHistoryItem {
      id: string
      name: string
      singer: string
      quality: LX.Quality
      filePath?: string
      createdAt: number
    }

    /** 下载页展示用的合并视图（活跃任务 + 已完成历史） */
    interface DownloadListItem {
      id: string
      status: DownloadTaskStatus
      quality: LX.Quality
      name: string
      singer: string
      filePath?: string
      createdAt: number
      error?: string
      /** 只有活跃任务有 */
      progress?: ProgressInfo
    }

    interface DownloadDirectory {
      uri: string
      name: string
    }
  }
}
