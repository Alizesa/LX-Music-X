import type { Track as RNTrack } from 'react-native-track-player'

declare global {
  namespace LX {
    namespace Player {
      interface MusicInfo {
        id: string | null
        pic: string | null | undefined
        lrc: string | null
        tlrc: string | null
        rlrc: string | null
        lxlrc: string | null
        isUnsynced: boolean
        rawlrc: string | null
        // url: string | null
        name: string
        singer: string
        album: string
      }

      interface LyricInfo extends LX.Music.LyricInfo {
        rawlrcInfo: LX.Music.LyricInfo
        /** 手工编辑优先，接口/解析升级不能覆盖这份内容。 */
        isEdited?: boolean
      }

      type PlayMusic = LX.Music.MusicInfo | LX.Download.ListItem

      interface PlayQueueItem {
        queueId: string
        sourceListId: string
        musicInfo: PlayMusic
        /** 队首携带队列元信息，裁剪/排序后转移到新队首；旧数据可能没有这些字段 */
        sessionId?: string
        sourceFirstMusicId?: string
        /** 原始推荐批次的完整歌曲 ID 与顺序，不随续加、删除或排序重算 */
        sourceBatchKey?: string
      }

      interface PlayHistoryItem {
        musicInfo: PlayMusic
        playedAt: number
      }

      type PlayMusicInfo = Readonly<{
        /**
         * 当前播放歌曲的列表 id
         */
        musicInfo: PlayMusic
        /**
          * 当前播放歌曲的列表 id
          */
        listId: string | null
        /**
          * 是否属于 “稍后播放”
          */
        isTempPlay: boolean
      }>

      interface PlayInfo {
        /**
         * 当前正在播放歌曲 index
         */
        playIndex: number
        /**
        * 播放器的播放列表 id
        */
        playerListId: string | null
        /**
        * 播放器播放歌曲 index
        */
        playerPlayIndex: number
      }

      interface TempPlayListItem {
        /**
         * 播放列表id
         */
        listId: string | null
        /**
         * 歌曲信息
         */
        musicInfo: PlayMusic
        /**
         * 是否添加到列表顶部
         */
        isTop?: boolean
      }

      interface SavedPlayInfo {
        time: number
        maxTime: number
        listId: string
        index: number
      }

      interface Track extends RNTrack {
        musicId: string
        // original: PlayMusic
        // quality: LX.Quality
      }

    }
  }
}
