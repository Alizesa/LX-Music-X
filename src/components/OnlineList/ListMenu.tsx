import { useRef, useImperativeHandle, forwardRef, useState, useEffect, useCallback, type ComponentProps } from 'react'
import { FlatList, ScrollView, TouchableOpacity, View } from 'react-native'
import { useI18n } from '@/lang'
import { type Position } from '@/components/common/Menu'
import Popup, { type PopupType } from '@/components/common/Popup'
import Text from '@/components/common/Text'
import DownloadQualityPicker from '@/components/DownloadQualityPicker'
import Image from '@/components/common/Image'
import { Icon } from '@/components/common/Icon'
import AddToPlaylistIcon from '@/components/common/AddToPlaylistIcon'
import LikedHeart from '@/components/common/LikedHeart'
import MenuRow from '@/components/common/MenuRow'
import { useTheme } from '@/store/theme/hook'
import { hasDislike } from '@/core/dislikeList'
import { hasMusicUrlByMusic } from '@/utils/data'
import { setMusicCollected } from '@/core/player/player'
import { changeQQMusicPlaylistMembership, loadWritableQQMusicPlaylists, useQQMusicLiked } from '@/core/qqMusicFavorite'
import { createStyle, toast } from '@/utils/tools'
import { useScreenVisible } from '@/utils/hooks/useScreenVisible'
import { waitForPromise } from '@/utils/abortable'

export interface SelectInfo {
  musicInfo: LX.Music.MusicInfoOnline
  selectedList: LX.Music.MusicInfoOnline[]
  index: number
  single: boolean
}

const hasUrlCache = async(musicInfo: LX.Music.MusicInfo) => {
  return hasMusicUrlByMusic(musicInfo)
}

type IconName = ComponentProps<typeof Icon>['name']
type Mode = 'actions' | 'add' | 'remove' | 'download'

/**
 * 面板里的一行。`icon` 是字体里那个图标；「收藏」和「添加到歌单」用的是自绘图标
 * （见 renderRowIcon），所以这两行的 icon 留空。
 */
interface Row {
  action: string
  label: string
  icon?: IconName
  disabled?: boolean
}

export interface ListMenuProps {
  onPlay: (selectInfo: SelectInfo) => void
  onPlayLater: (selectInfo: SelectInfo) => void
  onAddToPlayQueue: (selectInfo: SelectInfo) => void
  onCopyName: (selectInfo: SelectInfo) => void
  onRemoveCache: (selectInfo: SelectInfo) => void
  onDislikeMusic: (selectInfo: SelectInfo) => void
  onDownloadConfirm: () => void
}
export interface ListMenuType {
  /** position 现在已经用不上了（改成从下方弹出），留着只是不想动 List 那边的调用签名 */
  show: (selectInfo: SelectInfo, position: Position) => void
}

export type {
  Position,
}

export default forwardRef<ListMenuType, ListMenuProps>((props, ref) => {
  const t = useI18n()
  const theme = useTheme()
  const popupRef = useRef<PopupType>(null)
  const selectInfoRef = useRef<SelectInfo | null>(null)
  const session = useRef(0)
  const pickerController = useRef<AbortController | null>(null)
  const screenVisible = useScreenVisible()
  // 选中项放 state：面板里点完收藏要立刻反映到那一行（图标高亮 + 勾 + 文案变「取消收藏」）。
  // 收藏状态由 useQQMusicLiked 订阅，它会跟着账号数据变
  const [current, setCurrent] = useState<SelectInfo | null>(null)
  const liked = useQQMusicLiked(current?.musicInfo.id)
  const [mode, setMode] = useState<Mode>('actions')
  const [rows, setRows] = useState<Row[]>([])
  const [playlists, setPlaylists] = useState<LX.QQMusic.PlaylistInfo[]>([])
  const [busy, setBusy] = useState(false)

  const handleHide = useCallback(() => {
    session.current++
    pickerController.current?.abort()
    pickerController.current = null
    selectInfoRef.current = null
    setCurrent(null)
    setRows([])
    setPlaylists([])
    setMode('actions')
    setBusy(false)
  }, [])
  const close = useCallback(() => {
    popupRef.current?.setVisible(false)
    handleHide()
  }, [handleHide])
  useEffect(() => {
    if (!screenVisible) close()
  }, [screenVisible, close])
  useEffect(() => () => {
    session.current++
    pickerController.current?.abort()
    pickerController.current = null
    selectInfoRef.current = null
  }, [])

  const buildRows = (musicInfo: LX.Music.MusicInfoOnline): Row[] => {
    const next: Row[] = [{ action: 'play', label: t('play'), icon: 'play' }]
    // 收藏和歌单都得落到 QQ 账号上（本地列表早就不维护了），别的源不摆这几个入口
    if (musicInfo.source == 'tx') {
      next.push(
        // 这两行的图标是自绘的（见 renderRowIcon），文案也按状态拼，所以这里都留空
        { action: 'like', label: '' },
        { action: 'addToPlaylist', label: t('qq_playlist_add_to') },
        { action: 'removeFromPlaylist', label: t('qq_playlist_remove_from'), icon: 'remove' },
      )
    }
    next.push(
      { action: 'addToQueue', label: t('add_to_play_queue'), icon: 'nextMusic' },
      { action: 'playLater', label: t('play_later'), icon: 'music_time' },
      { action: 'download', label: t('download'), icon: 'download-2' },
      { action: 'copyName', label: t('copy_name'), icon: 'share' },
      // 「歌曲详情页」这项去掉了：它跳的是 QQ 网页版详情，手机上体验不好
      { action: 'removeCache', label: t('list_remove_cache'), icon: 'eraser', disabled: true },
      { action: 'dislike', label: t('dislike'), disabled: hasDislike(musicInfo) },
    )
    return next
  }

  useImperativeHandle(ref, () => ({
    show(selectInfo) {
      if (!screenVisible) return
      pickerController.current?.abort()
      pickerController.current = null
      const version = ++session.current
      selectInfoRef.current = selectInfo
      setCurrent(selectInfo)
      setMode('actions')
      setPlaylists([])
      setBusy(false)
      const next = buildRows(selectInfo.musicInfo)
      setRows(next)
      popupRef.current?.setVisible(true)
      // 有没有缓存是异步问的，回来后补一次禁用态。
      // 这期间可能已经关掉、又在另一首上打开了菜单（selectInfoRef 一直指向当前面板那首），
      // 那这份结果就属于上一首了，直接丢掉
      void hasUrlCache(selectInfo.musicInfo).then(hasCache => {
        if (version !== session.current) return
        setRows(prev => prev.map(row => row.action == 'removeCache' ? { ...row, disabled: !hasCache } : row))
      }).catch(() => {})
    },
  }))

  const toggleLike = async() => {
    const musicInfo = current?.musicInfo
    if (!musicInfo || busy) return
    const version = session.current
    setBusy(true)
    try {
      // 提示、失败兜底、本地列表那套分流都在里面
      await setMusicCollected(musicInfo, !liked)
    } finally {
      if (version === session.current) setBusy(false)
    }
  }

  const openPlaylistPicker = async(nextMode: 'add' | 'remove') => {
    if (busy || !selectInfoRef.current) return
    pickerController.current?.abort()
    const controller = new AbortController()
    pickerController.current = controller
    const version = session.current
    setBusy(true)
    try {
      // 候选（自己创建的歌单）和「缓存里缺 dirId 就自己重拉一次」都在 core 里，
      // 播放详情页那个面板用的是同一份。列表拿到手再切，免得先闪一下「还没有自建歌单」
      const list = await waitForPromise(loadWritableQQMusicPlaylists(), controller.signal)
      if (version !== session.current) return
      setPlaylists(list)
      setMode(nextMode)
    } catch (error) {
      if (!controller.signal.aborted && version === session.current) toast(error instanceof Error ? error.message : String(error), 'long')
    } finally {
      if (pickerController.current === controller) pickerController.current = null
      if (version === session.current) setBusy(false)
    }
  }

  const changeMembership = async(playlist: LX.QQMusic.PlaylistInfo) => {
    const musicInfo = current?.musicInfo
    if (!musicInfo || busy) return
    const version = session.current
    setBusy(true)
    try {
      // 成功与否的提示和缓存作废都在里面做掉了
      if (await changeQQMusicPlaylistMembership(musicInfo, playlist, mode == 'add') && version === session.current) close()
    } finally {
      if (version === session.current) setBusy(false)
    }
  }

  const handleMenuPress = (action: string) => {
    const selectInfo = selectInfoRef.current
    if (!selectInfo) return
    switch (action) {
      case 'play':
        props.onPlay(selectInfo)
        close()
        break
      case 'like':
        // 不关面板：让用户直接看到它变成「取消收藏」+ 打勾
        void toggleLike()
        break
      case 'addToPlaylist':
        void openPlaylistPicker('add')
        break
      case 'removeFromPlaylist':
        void openPlaylistPicker('remove')
        break
      case 'addToQueue':
        props.onAddToPlayQueue(selectInfo)
        close()
        break
      case 'playLater':
        props.onPlayLater(selectInfo)
        close()
        break
      case 'download':
        if (!busy) setMode('download')
        break
      case 'copyName':
        props.onCopyName(selectInfo)
        close()
        break
      case 'removeCache':
        props.onRemoveCache(selectInfo)
        close()
        break
      case 'dislike':
        props.onDislikeMusic(selectInfo)
        close()
        break
      default:
        break
    }
  }

  /** 每行左边的图标。收藏和歌单那两行是自绘的，其余走字体图标 */
  const renderRowIcon = (row: Row) => {
    if (row.action == 'like') return <LikedHeart liked={liked} size={18} />
    if (row.action == 'addToPlaylist') return <AddToPlaylistIcon size={18} color={theme['c-font']} />
    return row.icon ? <Icon name={row.icon} size={18} color={theme['c-font']} /> : null
  }

  const renderActions = () => (
    <ScrollView style={styles.list}>
      {
        rows.map(row => (
          <MenuRow
            key={row.action}
            icon={renderRowIcon(row)}
            label={row.action == 'like' ? (liked ? t('uncollect') : t('collect')) : row.label}
            disabled={row.disabled}
            onPress={() => { handleMenuPress(row.action) }}
          />
        ))
      }
    </ScrollView>
  )

  const renderPlaylists = () => {
    if (!playlists.length) {
      return <Text style={styles.empty} color={theme['c-font-label']}>{t('qq_playlist_write_empty')}</Text>
    }
    return (
      <FlatList
        style={styles.list}
        data={playlists}
        extraData={busy}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={3}
        keyExtractor={item => String(item.id)}
        renderItem={({ item }) => (
            <TouchableOpacity
              key={item.id}
              style={{ ...styles.playlistRow, borderBottomColor: theme['c-border-background'], opacity: busy ? 0.5 : 1 }}
              disabled={busy}
              onPress={() => { void changeMembership(item) }}
            >
              {item.cover
                ? <Image url={item.cover} style={styles.cover} />
                : <View style={{ ...styles.cover, backgroundColor: theme['c-primary-background'] }} />}
              <View style={styles.info}>
                <Text numberOfLines={1}>{item.name}</Text>
                <Text size={12} color={theme['c-font-label']} numberOfLines={1}>{t('mine_song_count', { num: item.trackCount ?? 0 })}</Text>
              </View>
            </TouchableOpacity>
        )}
      />
    )
  }

  const title = mode == 'actions'
    ? t('play_detail_more')
    : t(mode == 'download' ? 'download_quality' : mode == 'add' ? 'qq_playlist_add_to' : 'qq_playlist_remove_from')

  return (
    <Popup ref={popupRef} onHide={handleHide} title={title} position="bottom">
      {mode == 'download' ? current && (
        <DownloadQualityPicker
          target={current.selectedList.length ? current.selectedList : current.musicInfo}
          onConfirm={() => { props.onDownloadConfirm(); close() }}
        />
      ) : mode == 'actions' ? renderActions() : renderPlaylists()}
    </Popup>
  )
})

const styles = createStyle({
  // 歌单那一屏的行：封面 + 名字，比动作行矮一点
  playlistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  list: {
    flexShrink: 1,
    flexGrow: 0,
    maxHeight: 380,
  },
  cover: {
    width: 44,
    height: 44,
    borderRadius: 4,
  },
  info: {
    flex: 1,
    paddingLeft: 12,
  },
  empty: {
    textAlign: 'center',
    paddingVertical: 28,
  },
})
