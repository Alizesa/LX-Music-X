import { forwardRef, useImperativeHandle, useRef, useState, useEffect, type MutableRefObject } from 'react'
import type { InitState as SearchState } from '@/store/search/state'
import type { Source as MusicSource } from '@/store/search/music/state'
import type { Source as SongListSource } from '@/store/search/songlist/state'
import MusicList from './MusicList'
import BlankView, { type BlankViewType } from './BlankView'
import SonglistList from './SonglistList'
import SingerList from './SingerList'
import AlbumList from './AlbumList'

import { useScreenVisible } from '@/utils/hooks/useScreenVisible'
import { waitForPromise } from '@/utils/abortable'
import { pendingSearch } from '@/core/search/request'
import { retainSearchResults } from '@/core/search/cache'

export interface SearchResultProps { scrollOffset: MutableRefObject<number> }
interface Query extends SearchResultProps {
  text: string
  source: MusicSource | SongListSource
  type: SearchState['searchType']
}
interface ListProps {
  onSearch: (keyword: string) => void
}
export interface ListType {
  loadList: (text: string, source: MusicSource | SongListSource, type: SearchState['searchType']) => void
}

export interface SearchListType {
  loadList: (text: string, source: MusicSource | SongListSource) => void
}

export default forwardRef<ListType, ListProps>(({ onSearch }, ref) => {
  const [query, setQuery] = useState<Query | null>(null)
  const listRef = useRef<SearchListType>(null)
  const blankViewRef = useRef<BlankViewType>(null)
  const visible = useScreenVisible()
  const visibleRef = useRef(visible)
  visibleRef.current = visible

  useImperativeHandle(ref, () => ({
    loadList(text, source, type) {
      setQuery(previous => {
        const same = previous?.text === text && previous.source === source && previous.type === type
        return { text, source, type, scrollOffset: same ? previous.scrollOffset : { current: 0 } }
      })
    },
  }), [])
  useEffect(() => {
    if (!visible || !query) return
    if (!query.text) { blankViewRef.current?.show(query.source); return }
    const release = retainSearchResults(query.type, query.source)
    const controller = new AbortController()
    const load = () => { if (!controller.signal.aborted) listRef.current?.loadList(query.text, query.source) }
    const pending = pendingSearch(query.type, query.source, query.text)
    if (pending) void waitForPromise(pending.done, controller.signal).then(completed => { if (completed) load() }, () => {})
    else load()
    return () => { controller.abort(); release(!visibleRef.current) }
  }, [visible, query])

  // 被覆盖时卸载整棵结果树（包括 FlatList 的行测量表），只留下已提交的查询和滚动位置。
  if (!visible) return null
  if (!query?.text) return <BlankView ref={blankViewRef} onSearch={onSearch} />
  const key = JSON.stringify([query.type, query.source, query.text])
  const props = { scrollOffset: query.scrollOffset }
  switch (query.type) {
    case 'songlist': return <SonglistList key={key} ref={listRef} {...props} />
    case 'singer': return <SingerList key={key} ref={listRef} {...props} />
    case 'album': return <AlbumList key={key} ref={listRef} {...props} />
    default: return <MusicList key={key} ref={listRef} {...props} />
  }
})
