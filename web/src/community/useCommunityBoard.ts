import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { communityBackendMode } from '../lib/communityBackend'
import {
  DEFAULT_COMMUNITY_PAGE_SIZE,
  parseBoardTab,
  parsePageSize,
  parseSearchScope,
  type CommunityBoardTab,
  type CommunityPageSize,
  type CommunitySearchScope,
} from './boardConstants'
import { totalPages } from './postListQuery'
import type { CommunityPost } from './types'
import { useCommunityRepository } from './useCommunityPosts'

export function useCommunityBoard() {
  const [searchParams, setSearchParams] = useSearchParams()

  const tab = parseBoardTab(searchParams.get('tab'))
  const page = Math.max(1, Math.floor(Number(searchParams.get('page'))) || 1)
  const pageSize = parsePageSize(searchParams.get('size'))
  const search = (searchParams.get('q') ?? '').trim()
  const searchScope = parseSearchScope(searchParams.get('scope'))
  const [searchDraft, setSearchDraft] = useState(search)
  const [searchScopeDraft, setSearchScopeDraft] = useState(searchScope)
  // 주소의 검색어가 바뀌면(뒤로 가기 등) 입력 칸도 따라간다
  const [syncedSearch, setSyncedSearch] = useState({ search, searchScope })
  if (syncedSearch.search !== search || syncedSearch.searchScope !== searchScope) {
    setSyncedSearch({ search, searchScope })
    setSearchDraft(search)
    setSearchScopeDraft(searchScope)
  }

  const [items, setItems] = useState<CommunityPost[]>([])
  const [total, setTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const queryKey = JSON.stringify([tab, page, pageSize, search, searchScope, reloadTick])
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const busy = loadedKey !== queryKey

  const repo = useCommunityRepository()

  const pageCount = totalPages(total, pageSize)

  const patchParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === '') next.delete(k)
          else next.set(k, v)
        }
        return next
      })
    },
    [setSearchParams],
  )

  const setTab = useCallback(
    (next: CommunityBoardTab) => {
      patchParams({ tab: next === 'all' ? null : next, page: '1' })
    },
    [patchParams],
  )

  const setPage = useCallback(
    (next: number) => {
      patchParams({ page: String(Math.max(1, Math.min(next, pageCount))) })
    },
    [patchParams, pageCount],
  )

  const setPageSize = useCallback(
    (next: CommunityPageSize) => {
      patchParams({
        size: next === DEFAULT_COMMUNITY_PAGE_SIZE ? null : String(next),
        page: '1',
      })
    },
    [patchParams],
  )

  const setSearchScope = useCallback(
    (next: CommunitySearchScope) => {
      setSearchScopeDraft(next)
      patchParams({
        scope: next === 'both' ? null : next,
        page: '1',
      })
    },
    [patchParams, setSearchScopeDraft],
  )

  const submitSearch = () => {
    patchParams({
      q: searchDraft.trim() || null,
      scope: searchScopeDraft === 'both' ? null : searchScopeDraft,
      page: '1',
    })
  }

  // 요청이 겹치면 늦게 끝난 앞 요청이 새 목록을 덮지 않게 한다
  useEffect(() => {
    let cancelled = false
    repo
      .listPosts({
        includeHidden: false,
        tab,
        page,
        pageSize,
        search,
        searchScope,
      })
      .then((result) => {
        if (cancelled) return
        setItems(result.items)
        setTotal(result.total)
        setError(null)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '목록을 불러오지 못했습니다.')
        setItems([])
        setTotal(0)
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(queryKey)
      })
    return () => {
      cancelled = true
    }
  }, [repo, tab, page, pageSize, search, searchScope, queryKey])

  const refresh = useCallback(async () => {
    setReloadTick((t) => t + 1)
  }, [setReloadTick])

  // 12-11: 예전에는 목록을 받기 전(전체 0개)에 이 검사가 돌아 ?page=3 같은 주소가 늘 1쪽으로 돌아갔다.
  useEffect(() => {
    if (busy || error) return
    if (page > pageCount) {
      patchParams({ page: String(pageCount) })
    }
  }, [busy, error, page, pageCount, patchParams])

  return {
    items,
    total,
    busy,
    error,
    tab,
    page,
    pageSize,
    pageCount,
    search,
    searchScope,
    searchDraft,
    searchScopeDraft,
    setSearchDraft,
    setSearchScopeDraft,
    setSearchScope,
    setTab,
    setPage,
    setPageSize,
    submitSearch,
    refresh,
    mode: communityBackendMode(),
  }
}
