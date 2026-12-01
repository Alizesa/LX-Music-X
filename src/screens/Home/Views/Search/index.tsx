import { useRef, useEffect, useCallback } from 'react'
import { type LayoutChangeEvent, View } from 'react-native'

// import music from '@/utils/musicSdk'
// import InsetShadow from 'react-native-inset-shadow'
// import TipList from './components/TipList'
// import MusicList from './components/MusicList'
import HeaderBar, { type HeaderBarProps, type HeaderBarType } from './HeaderBar'
import searchState, { type SearchType, TX_ONLY_SEARCH_TYPES } from '@/store/search/state'
import searchMusicState from '@/store/search/music/state'
import searchSonglistState from '@/store/search/songlist/state'
import { getSearchSetting, saveSearchSetting } from '@/utils/data'
import { createStyle } from '@/utils/tools'
import TipList, { type TipListType } from './TipList'
import List, { type ListType } from './List'
import { addHistoryWord, setSearchText } from '@/core/search/search'
import { useScreenVisible } from '@/utils/hooks/useScreenVisible'


interface SearchInfo {
  temp_source: LX.OnlineSource
  source: LX.OnlineSource | 'all'
  searchType: SearchType
}

export default () => {
  const headerBarRef = useRef<HeaderBarType>(null)
  const searchTipListRef = useRef<TipListType>(null)
  const listRef = useRef<ListType>(null)
  const layoutHeightRef = useRef<number>(0)
  const searchInfo = useRef<SearchInfo>({ temp_source: 'kw', source: 'kw', searchType: 'music' })
  const visible = useScreenVisible()
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const handleHideTipList = useCallback(() => {
    searchTipListRef.current?.hide()
  }, [])
  useEffect(() => {
    if (!visible) handleHideTipList()
    return handleHideTipList
  }, [visible, handleHideTipList])

  useEffect(() => {
    let active = true
    void getSearchSetting().then(info => {
      if (!active) return
      // info.type = 'music'
      searchInfo.current.temp_source = info.temp_source
      searchInfo.current.source = info.source
      searchInfo.current.searchType = info.type
      switch (info.type) {
        case 'music':
          headerBarRef.current?.setSourceList(searchMusicState.sources, info.source)
          break
        case 'songlist':
          headerBarRef.current?.setSourceList(searchSonglistState.sources, info.source)
          break
        case 'singer':
        case 'album':
          // 歌手/专辑只有 tx 源能搜，源列表就固定成 tx 一个
          searchInfo.current.source = 'tx'
          headerBarRef.current?.setSourceList([searchMusicState.sources.find(source => source == 'tx')!], 'tx')
          break
      }
      headerBarRef.current?.setText(searchState.searchText)
      listRef.current?.loadList(searchState.searchText, searchInfo.current.source, searchInfo.current.searchType)
    })

    const handleTypeChange = (type: SearchType) => {
      if (!visibleRef.current) return
      searchInfo.current.searchType = type
      if (TX_ONLY_SEARCH_TYPES.includes(type)) {
        searchInfo.current.source = 'tx'
        headerBarRef.current?.setSourceList([searchMusicState.sources.find(source => source == 'tx')!], 'tx')
        void saveSearchSetting({ type, source: 'tx' })
      } else {
        void saveSearchSetting({ type })
        switch (type) {
          case 'music': headerBarRef.current?.setSourceList(searchMusicState.sources, searchInfo.current.source as LX.OnlineSource); break
          case 'songlist': headerBarRef.current?.setSourceList(searchSonglistState.sources, searchInfo.current.source as LX.OnlineSource); break
        }
      }
      listRef.current?.loadList(searchState.searchText, searchInfo.current.source, type)
    }
    global.app_event.on('searchTypeChanged', handleTypeChange)

    return () => {
      active = false
      global.app_event.off('searchTypeChanged', handleTypeChange)
    }
  }, [])


  const handleLayout = (e: LayoutChangeEvent) => {
    layoutHeightRef.current = e.nativeEvent.layout.height
  }

  const handleSourceChange: HeaderBarProps['onSourceChange'] = (source) => {
    if (TX_ONLY_SEARCH_TYPES.includes(searchInfo.current.searchType)) source = 'tx'
    searchInfo.current.source = source
    void saveSearchSetting({ source })
    listRef.current?.loadList(searchState.searchText, source, searchInfo.current.searchType)
  }
  const handleTipSearch: HeaderBarProps['onTipSearch'] = (text) => {
    searchTipListRef.current?.search(text, layoutHeightRef.current)
  }
  const handleSearch: HeaderBarProps['onSearch'] = (text) => {
    handleHideTipList()
    setSearchText(text)
    headerBarRef.current?.setText(text)
    headerBarRef.current?.blur()
    void addHistoryWord(text)
    listRef.current?.loadList(text, searchInfo.current.source, searchInfo.current.searchType)
  }
  const handleShowTipList: HeaderBarProps['onShowTipList'] = () => {
    searchTipListRef.current?.show(layoutHeightRef.current)
  }

  return (
    <View style={styles.container}>
      <HeaderBar
        ref={headerBarRef}
        onSourceChange={handleSourceChange}
        onTipSearch={handleTipSearch}
        onSearch={handleSearch}
        onHideTipList={handleHideTipList}
        onShowTipList={handleShowTipList}
      />
      <View style={styles.content} onLayout={handleLayout}>
        <TipList ref={searchTipListRef} onSearch={handleSearch} />
        <List ref={listRef} onSearch={handleSearch} />
      </View>
    </View>
  )
}

const styles = createStyle({
  container: {
    width: '100%',
    flex: 1,
  },
  content: {
    flex: 1,
  },
})
