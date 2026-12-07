import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { FlatList, TouchableOpacity, View } from 'react-native'
import PageContent from '@/components/PageContent'
import StatusBar from '@/components/common/StatusBar'
import SimpleHeader from '@/components/SimpleHeader'
import PlayerBar from '@/components/player/PlayerBar'
import Text from '@/components/common/Text'
import Image from '@/components/common/Image'
import { setComponentId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import { addTempPlayList } from '@/core/player/tempPlayList'
import { getPlayHistory } from '@/utils/data'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { useScreenVisible } from '@/utils/hooks/useScreenVisible'
import { useListScrollRestore } from '@/utils/hooks/useListScrollRestore'

const formatDate = (timestamp: number) => {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const rowKey = (item: LX.Player.PlayHistoryItem) => item.musicInfo.id
const HISTORY_LAYOUT_SLACK = 32

const HistoryRows = ({ data, savedOffset }: {
  data: LX.Player.PlayHistoryItem[]
  savedOffset: MutableRefObject<number>
}) => {
  const t = useI18n()
  const theme = useTheme()
  const listRef = useRef<FlatList<LX.Player.PlayHistoryItem>>(null)
  const scrollRestore = useListScrollRestore(listRef, true, true, savedOffset)
  return (
    <FlatList
      ref={listRef}
      {...scrollRestore}
      style={styles.list}
      data={data}
      keyExtractor={rowKey}
      ListEmptyComponent={<Text style={styles.empty} color={theme['c-font-label']}>{t('setting_play_history_empty')}</Text>}
      renderItem={({ item }) => {
        // 播放历史里的条目可能是「下载列表」那种旧结构，取真实歌曲信息时要拆一层
        const info = 'metadata' in item.musicInfo ? item.musicInfo.metadata.musicInfo : item.musicInfo
        return (
          <TouchableOpacity
            style={{ ...styles.item, borderBottomColor: theme['c-border-background'] }}
            activeOpacity={0.7}
            onPress={() => { addTempPlayList([{ listId: null, musicInfo: info, isTop: true }]) }}
          >
            {info.meta.picUrl
              ? <Image url={info.meta.picUrl} style={styles.pic} />
              : <View style={{ ...styles.pic, backgroundColor: theme['c-primary-background'] }} />}
            <View style={styles.info}>
              <Text numberOfLines={1}>{info.name}</Text>
              <Text numberOfLines={1} size={12} color={theme['c-font-label']}>{info.singer}</Text>
              <Text size={11} color={theme['c-font-label']}>{formatDate(item.playedAt)}</Text>
            </View>
          </TouchableOpacity>
        )
      }}
    />
  )
}

// 这里只显示本机的播放历史；QQ 云端只上报，不读取。
export default ({ componentId }: { componentId: string }) => {
  const t = useI18n()
  const [history, setHistory] = useState<LX.Player.PlayHistoryItem[] | null>(null)
  const [layoutRevision, setLayoutRevision] = useState(0)
  const savedOffset = useRef(0)
  const visible = useScreenVisible()

  useEffect(() => { setComponentId(COMPONENT_IDS.playHistory, componentId) }, [componentId])
  useEffect(() => {
    if (!visible) { setHistory(null); return }
    let active = true
    let updated = false
    const layoutKeys = new Set<string>()
    const handleUpdate = (rows: LX.Player.PlayHistoryItem[]) => {
      if (!active) return
      updated = true
      // RN keeps measured keys even after unmounting a row. Keep a bounded amount of
      // churn without remounting (or interrupting scrolling) on every recorded play.
      for (const item of rows) layoutKeys.add(rowKey(item))
      if (layoutKeys.size > rows.length + HISTORY_LAYOUT_SLACK) {
        layoutKeys.clear()
        for (const item of rows) layoutKeys.add(rowKey(item))
        setLayoutRevision(revision => revision + 1)
      }
      setHistory(rows)
    }
    global.app_event.on('playHistoryUpdate', handleUpdate)
    void getPlayHistory().then(rows => {
      if (active && !updated) handleUpdate(rows)
    }).catch(error => {
      console.warn(error)
      if (active && !updated) setHistory([])
    })
    return () => {
      active = false
      layoutKeys.clear()
      global.app_event.off('playHistoryUpdate', handleUpdate)
    }
  }, [visible])

  return (
    <PageContent>
      <StatusBar />
      <SimpleHeader componentId={componentId} title={t('nav_history')} />
      {visible && history != null && <HistoryRows key={layoutRevision} data={history} savedOffset={savedOffset} />}
      {(!visible || history == null) && <View style={styles.list} />}
      <PlayerBar />
    </PageContent>
  )
}

const styles = createStyle({
  list: { flex: 1 },
  item: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1 },
  pic: { width: 48, height: 48, borderRadius: 3, marginRight: 10 },
  info: { flex: 1 },
  empty: { textAlign: 'center', paddingVertical: 40 },
})
