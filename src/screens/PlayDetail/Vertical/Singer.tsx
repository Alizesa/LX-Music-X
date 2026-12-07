import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, TouchableOpacity, View, type FlatListProps } from 'react-native'

import Text from '@/components/common/Text'
import Image from '@/components/common/Image'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { scaleSizeW } from '@/utils/pixelRatio'
import { formatPlayCount } from '@/utils'
import { navigations } from '@/navigation'
import { NAV_SHEAR_NATIVE_IDS } from '@/config/constant'
import { usePlayerMusicInfo, usePlayMusicInfo } from '@/store/player/hook'
import { type SingerItem } from '@/store/search/singer/state'
import musicSdk from '@/utils/musicSdk'

// 没有分页：这一页只有「这首歌的几位歌手」这么几行，拿完就完
type Status = 'loading' | 'error' | 'idle'

// 行的比例照 WalnutBai 那套歌手列表来的：头像 70、行高 100、左右留 15、名字 16、副标题 12。
// 比项目里搜索页那份（48 头像 + padding 10）显眼
const AVATAR_SIZE = scaleSizeW(70)
const ROW_HEIGHT = 100
// tx 的歌手搜索每页最多只能要 20 条左右，要多了服务端会返回空列表（不是限流，见 SDK 里的注释）
const PAGE_LIMIT = 20
// 拆歌手名的分隔符。跟 utils/musicSdk/index.js 里 findMusic 那套约定一致，但没有共用：
// 那边拆完还要排序、空值处理也不同，为了一个正则去改找歌曲的匹配逻辑不划算
const SINGER_SPLIT_RXP = /、|&|;|；|\/|,|，|\|/

// 歌手名 -> 查到的那个歌手。null 表示 tx 上搜不到这个名字，也算结论，缓存下来免得反复问。
// 来回翻歌基本都命中（这个分支有意压低对音源的请求量）。上限很小，够装下最近听过的那几位
const CACHE_MAX = 20
const cache = new Map<string, SingerItem | null>()
const writeCache = (key: string, item: SingerItem | null) => {
  // 先删再塞，让最近用过的排到 Map 末尾（Map 保持插入顺序），淘汰时丢的就是最旧的
  cache.delete(key)
  cache.set(key, item)
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest != null) cache.delete(oldest)
  }
}

// musicSdk 那边是 JS，类型得自己补：歌手搜索返回 { list, total }
const searchSinger = async(name: string, page: number) =>
  musicSdk.tx.musicSearch.searchSinger(name, page, PAGE_LIMIT) as Promise<{ list: SingerItem[], total: number }>

// 拿名字换歌手：同名的优先（搜「周杰伦」的第一条通常就是他，但不保证），实在没有就取第一条。
// 一条都没有说明这个人 tx 上搜不到，这一行就不显示了
const pickSinger = (list: SingerItem[], name: string) =>
  list.find(item => item.name.trim() == name) ?? list[0] ?? null

/**
 * 封面页前面那一页：列出这首歌的歌手，点一位就进歌手详情。
 *
 * 列表里就是这首歌的歌手本人，不是他的搜索结果：一首歌也就一两位歌手，所以只有一两行。
 * 歌里只存了歌手名字，要进详情得有 tx 的歌手 mid，所以每一行是拿名字去搜一次、取同名的那
 * 一位换来的（「周杰伦、费玉清」这种整串拿去搜是搜不到人的，得拆开一位一位搜）。
 *
 * 没有复用搜索页的 SingerList：它读写的 core/search/singer.ts 走的是全局的
 * searchSingerState，和搜索页的歌手 tab 共用一份 listInfo——从这边搜一次，搜索页那边的
 * 列表就被顶掉了（回到搜索页会看到搜索框是自己的词、列表却是这边的人）。所以这里自己
 * 拿 musicSdk 请求、自己管缓存。
 */
// 一行的数据。item 为 null 表示这个名字在 tx 上搜不到对应的歌手（或取 mid 失败）——
// 那种情况仍然把名字显示出来，只是点不开。这一页的职责是回答「这首歌是谁唱的」，
// 查不到 mid 不该让整页空掉。
interface SingerRow {
  name: string
  item: SingerItem | null
}

export default memo(({ componentId, active }: { componentId: string, active: boolean }) => {
  const theme = useTheme()
  const t = useI18n()
  const musicInfo = usePlayerMusicInfo()
  const playMusicInfo = usePlayMusicInfo()
  const [{ list, layoutRevision }, setRows] = useState<{ list: SingerRow[], layoutRevision: number }>({ list: [], layoutRevision: 0 })
  const setList = useCallback((next: SingerRow[]) => {
    setRows(last => {
      // Variable-height FlatList rows retain their measured keys until the list remounts.
      const sameDataset = last.list.length === next.length && last.list.every((row, index) => row.name === next[index].name)
      return { list: next, layoutRevision: sameDataset ? last.layoutRevision : last.layoutRevision + 1 }
    })
  }, [])
  // 初值就是 loading：这一页一露头就要去查，中间那一下别闪出「没有数据」
  const [status, setStatus] = useState<Status>('loading')
  // 每次请求发一个号，回来时号对不上，说明歌换了，这次结果作废。
  // 接口没有取消能力，只能回来之后把它丢掉，别写在界面上
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // 这首歌的歌手，按分隔符拆开。「周杰伦、费玉清」这种整串拿去搜是搜不到人的
  const singers = useMemo(
    () => (musicInfo.singer || '').split(SINGER_SPLIT_RXP).map(name => name.trim()).filter(Boolean),
    [musicInfo.singer],
  )

  // 这首歌属于哪张专辑。专辑名和封面歌里就带着（播放详情那份 musicInfo 的 album / pic），
  // 这一行不用另发请求。只有 tx 的歌带着专辑 mid，能点进专辑详情——专辑详情页是按 tx 的
  // 专辑 mid 取歌的，别的源的 id 不是那套，所以非 tx 的这一行只显示名字、点不开
  const album = useMemo(() => {
    const info = playMusicInfo.musicInfo
    if (!info) return null
    const minfo = 'progress' in info ? info.metadata.musicInfo : info
    const name = minfo.meta.albumName
    // 「空」是 tx 给没有专辑的歌的占位名，这种不算真有专辑
    if (!name || name == '空') return null
    return {
      name,
      pic: minfo.meta.picUrl ?? '',
      mid: minfo.source == 'tx' ? minfo.meta.albumMid ?? '' : '',
    }
  }, [playMusicInfo])

  // 这首歌的歌手，一位一行
  const load = useCallback(async(names: string[]) => {
    const seq = ++seqRef.current
    setStatus('loading')
    try {
      const items = await Promise.all(names.map(async(name) => {
        if (cache.has(name)) return cache.get(name) ?? null
        const result = await searchSinger(name, 1)
        const item = pickSinger(result.list, name)
        writeCache(name, item)
        return item
      }))
      if (!mountedRef.current || seq != seqRef.current) return
      setList(names.map((name, index) => ({ name, item: items[index] })))
      setStatus('idle')
    } catch (err) {
      console.log(err)
      if (!mountedRef.current || seq != seqRef.current) return
      // 出错不写缓存，否则下次翻回来直接命中缓存，重试都救不回来
      setStatus('error')
    }
  }, [setList])

  // 只有真翻到这一页、而且歌确实换了才请求。PagerView 会把三页都挂上，挂载就发请求等于
  // 每次打开播放详情页都白打一次接口（这个分支有意压低对音源的请求量）
  useEffect(() => {
    if (!active) return
    if (!singers.length) {
      setList([])
      setStatus('idle')
      return
    }
    // 都查过了就直接摆出来，省掉一次「加载中」的闪烁
    if (singers.every(name => cache.has(name))) {
      setList(singers.map(name => ({ name, item: cache.get(name) ?? null })))
      setStatus('idle')
      return
    }
    void load(singers)
  }, [active, singers, load, setList])

  const handleRetry = useCallback(() => {
    if (singers.length) void load(singers)
  }, [singers, load])

  const handleOpenDetail = useCallback((item: SingerItem) => {
    // id 用 mid：歌手详情的缓存按 mid 存，共享元素动画的两个 nativeID 也是拿它拼的
    navigations.pushSingerDetailScreen(componentId, {
      id: item.mid,
      mid: item.mid,
      name: item.name,
      picUrl: item.picUrl,
    })
  }, [componentId])

  const handleOpenAlbum = useCallback(() => {
    if (!album?.mid) return
    navigations.pushAlbumDetailScreen(componentId, {
      id: album.mid,
      mid: album.mid,
      name: album.name,
      author: musicInfo.singer,
      img: album.pic,
    })
  }, [album, componentId, musicInfo.singer])

  // 专辑那行摆在歌手行上面：这一页要回答的就是「这首歌是谁唱的、出自哪张专辑」，
  // 样式和下面的歌手行一样（封面 + 名字 + 一行小字），封面用方角，专辑本来就是方的
  const albumRow = useMemo(() => {
    if (!album) return null
    const content = (
      <>
        <Image
          url={album.pic}
          // 和专辑网格里那份拼法一致，点进专辑详情时封面能接上
          nativeID={album.mid ? `${NAV_SHEAR_NATIVE_IDS.albumDetail_pic}_from_${album.mid}` : undefined}
          style={{ ...styles.albumCover, width: AVATAR_SIZE, height: AVATAR_SIZE }}
        />
        <View style={styles.info}>
          <Text size={16} numberOfLines={1}>{album.name}</Text>
          <Text size={12} color={theme['c-font-label']} numberOfLines={1}>{t('play_detail_album')}</Text>
        </View>
      </>
    )
    return album.mid
      ? (
        <TouchableOpacity
          activeOpacity={0.5}
          style={{ ...styles.item, borderBottomColor: theme['c-border-background'] }}
          onPress={handleOpenAlbum}
        >{content}</TouchableOpacity>
        )
      : <View style={{ ...styles.item, borderBottomColor: theme['c-border-background'] }}>{content}</View>
  }, [album, theme, t, handleOpenAlbum])

  const renderItem: FlatListProps<SingerRow>['renderItem'] = ({ item: row }) => {
    // 换不到 mid：只把名字摆出来，不显示头像也不给点击
    if (!row.item) {
      return (
        <View style={{ ...styles.item, borderBottomColor: theme['c-border-background'] }}>
          <View style={{ ...styles.avatar, width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2, backgroundColor: theme['c-primary-background'] }} />
          <View style={styles.info}>
            <Text size={16} numberOfLines={1}>{row.name}</Text>
            <Text size={12} color={theme['c-font-label']} numberOfLines={1}>{t('search_type_singer')}</Text>
          </View>
        </View>
      )
    }
    return (
      <TouchableOpacity
        activeOpacity={0.5}
        style={{ ...styles.item, borderBottomColor: theme['c-border-background'] }}
        onPress={() => { handleOpenDetail(row.item!) }}
      >
        <Image
          url={row.item.picUrl}
          nativeID={`${NAV_SHEAR_NATIVE_IDS.singerDetail_pic}_from_${row.item.mid}`}
          style={{ ...styles.avatar, width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2 }}
        />
        <View style={styles.info}>
          <Text size={16} numberOfLines={1}>{row.item.name}</Text>
          <Text size={12} color={theme['c-font-label']} numberOfLines={1}>
            {[
              t('singer_song_count', { num: formatPlayCount(row.item.songSize) }),
              t('singer_album_count', { num: formatPlayCount(row.item.albumSize) }),
            ].join('  ·  ')}
          </Text>
        </View>
      </TouchableOpacity>
    )
  }

  return (
    <View style={styles.container}>
      <FlatList
        key={layoutRevision}
        data={list}
        style={styles.list}
        keyExtractor={row => row.name}
        renderItem={renderItem}
        ListHeaderComponent={albumRow}
        ListEmptyComponent={
          singers.length > 0 && status == 'idle'
            ? <Text style={styles.empty} color={theme['c-font-label']}>{t('no_item')}</Text>
            : null
        }
        ListFooterComponent={
          status == 'loading'
            ? <Text style={styles.footer} color={theme['c-font-label']}>{t('list_loading')}</Text>
            : status == 'error'
              ? <Text style={styles.footer} onPress={handleRetry} color={theme['c-font-label']}>{t('list_error')}</Text>
              : null
        }
      />
    </View>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    // 用 minHeight 而不是固定 height：小屏上 scaleSizeW 可能把头像放大到超过 100，
    // 固定行高会把头像切掉
    minHeight: ROW_HEIGHT,
    paddingHorizontal: 15,
    paddingVertical: 15,
    borderBottomWidth: 1,
  },
  avatar: {
    flexGrow: 0,
    flexShrink: 0,
    overflow: 'hidden',
  },
  albumCover: {
    flexGrow: 0,
    flexShrink: 0,
    borderRadius: 4,
    overflow: 'hidden',
  },
  info: {
    flexGrow: 1,
    flexShrink: 1,
    marginLeft: 15,
  },
  empty: {
    textAlign: 'center',
    paddingTop: 40,
  },
  footer: {
    textAlign: 'center',
    padding: 10,
  },
})
