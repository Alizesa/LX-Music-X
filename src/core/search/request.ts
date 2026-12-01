interface SearchRequest {
  kind: string
  source?: string
  text?: string
  controller: AbortController
  done: Promise<boolean>
  finish: (completed: boolean) => void
}
let active: SearchRequest | null = null
let settled = () => {}
export const onSearchSettled = (callback: () => void) => { settled = callback }
export const isSearchPending = (kind: string, source?: string) => active?.kind === kind && (!source || !active.source || active.source === source)
export const pendingSearch = (kind: string, source: string, text: string): Pick<SearchRequest, 'done'> | undefined =>
  active?.kind === kind && active.source === source && active.text === text ? active : undefined

/** 聚合搜索共用一次取消信号；返回仍在读取的同一份结果时可等待原请求。 */
export const beginSearchRequest = (kind: string, source?: string, text?: string) => {
  const previous = active
  const controller = new AbortController()
  let finish!: (completed: boolean) => void
  const done = new Promise<boolean>(resolve => { finish = resolve })
  active = { kind, source, text, controller, done, finish }
  previous?.controller.abort()
  previous?.finish(false)
  return controller.signal
}

export const finishSearchRequest = (kind: string, signal: AbortSignal) => {
  if (active?.kind !== kind || active.controller.signal !== signal) return
  active.finish(true)
  active = null
  settled()
}
