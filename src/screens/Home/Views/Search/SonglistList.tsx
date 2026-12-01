import type { SearchResultProps } from './List'
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'

import { search } from '@/core/search/songlist'
import Songlist, { type SonglistProps, type SonglistType } from '@/screens/Home/Views/SongList/components/Songlist'
import searchSonglistState, { type Source } from '@/store/search/songlist/state'

// export type MusicListProps = Pick<OnlineListProps,
// 'onLoadMore'
// | 'onPlayList'
// | 'onRefresh'
// >

export interface MusicListType {
  loadList: (text: string, source: Source) => void
}

const pageStatus = (source: Source) => {
  const info = searchSonglistState.listInfos[source]!
  // maxPages 是聚合搜索的各源游标；单源列表的页数来自自己的 total/limit。
  const max = source === 'all' ? searchSonglistState.maxPages.all : Math.ceil(info.total / info.limit)
  return max != null && info.page >= max ? 'end' : 'idle'
}

export default forwardRef<MusicListType, SearchResultProps>(({ scrollOffset }, ref) => {
  const listRef = useRef<SonglistType>(null)
  const searchInfoRef = useRef<{ text: string, source: Source }>({ text: '', source: 'kw' })
  const isUnmountedRef = useRef(false)
  useImperativeHandle(ref, () => ({
    async loadList(text, source) {
      searchInfoRef.current = { text, source }
      listRef.current?.setStatus('loading')
      try {
        const list = await search(text, 1, source)
        if (list == null || isUnmountedRef.current) return
        listRef.current?.setList(list, source == 'all')
        listRef.current?.setStatus(pageStatus(source))
      } catch { if (!isUnmountedRef.current) listRef.current?.setStatus('error') }
    },
  }), [])

  useEffect(() => {
    isUnmountedRef.current = false
    return () => {
      isUnmountedRef.current = true
    }
  }, [])


  const handleRefresh: SonglistProps['onRefresh'] = () => {
    const page = 1
    listRef.current?.setStatus('refreshing')
    search(searchInfoRef.current.text, page, searchInfoRef.current.source, true).then((list) => {
      // null：结果作废，列表归发起更新的那次请求管
      if (list == null || isUnmountedRef.current) return
      listRef.current?.setList(list, searchInfoRef.current.source == 'all')
      listRef.current?.setStatus(pageStatus(searchInfoRef.current.source))
    }).catch(() => {
      listRef.current?.setStatus('error')
    })
  }
  const handleLoadMore: SonglistProps['onLoadMore'] = () => {
    listRef.current?.setStatus('loading')
    const info = searchSonglistState.listInfos[searchInfoRef.current.source]!
    const page = info.list.length ? info.page + 1 : 1
    search(searchInfoRef.current.text, page, searchInfoRef.current.source).then((list) => {
      // 同上：拿不到有效结果就别动列表
      if (list == null || isUnmountedRef.current) return
      listRef.current?.setList(list, searchInfoRef.current.source == 'all')
      listRef.current?.setStatus(pageStatus(searchInfoRef.current.source))
    }).catch(() => {
      listRef.current?.setStatus('error')
    })
  }

  return <Songlist
    scrollOffset={scrollOffset}
    ref={listRef}
    onRefresh={handleRefresh}
    onLoadMore={handleLoadMore}
  />
})

