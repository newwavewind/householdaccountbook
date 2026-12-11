import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { communityBackendMode } from '../lib/communityBackend'
import type { CommunityPost } from './types'
import { readMockSession } from './mockSessionStorage'
import { resolveCommunityRepository } from './repository'
import { useCommunityAuth } from './CommunityAuthContext'

/** 로그인 상태(역할·사용자)가 바뀔 때만 저장소를 새로 만든다. mock 세션도 이때 함께 읽는다. */
export function useCommunityRepository() {
  const auth = useCommunityAuth()
  const role = auth.role
  const userId = auth.user?.id ?? null
  return useMemo(() => {
    void role
    void userId
    return resolveCommunityRepository(readMockSession())
  }, [role, userId])
}

export function useCommunityPosts(includeHidden: boolean) {
  const repo = useCommunityRepository()
  const [posts, setPosts] = useState<CommunityPost[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    repo
      .listPosts({ includeHidden })
      .then(({ items }) => {
        if (cancelled) return
        setPosts(items)
        setError(null)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '목록을 불러오지 못했습니다.')
        setPosts([])
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [repo, includeHidden, reloadTick])

  const refresh = useCallback(async () => {
    setBusy(true)
    setReloadTick((t) => t + 1)
  }, [])

  return { posts, busy, error, refresh, repo, mode: communityBackendMode() }
}

export function useCommunityPost(id: string | undefined) {
  const repo = useCommunityRepository()
  const [post, setPost] = useState<CommunityPost | null>(null)
  const [busy, setBusy] = useState(Boolean(id))
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)

  const key = id ?? null
  // 다른 글로 옮겨 가면 앞 글을 잠깐이라도 보여 주지 않는다
  if (loadedKey !== key) {
    setLoadedKey(key)
    setPost(null)
    setError(null)
    setBusy(Boolean(id))
  }

  useEffect(() => {
    if (!id) return
    let cancelled = false
    repo
      .getPost(id)
      .then((p) => {
        if (cancelled) return
        setPost(p)
        setError(null)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '글을 불러오지 못했습니다.')
        setPost(null)
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [repo, id, reloadTick])

  // 12-11: 로그인 정보가 늦게 들어와 저장소가 새로 만들어지면 조회수가 두 번 올라갔다. 글마다 한 번만 센다.
  const viewedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!id || viewedRef.current === id) return
    viewedRef.current = id
    void repo.recordView(id).catch(() => {})
  }, [repo, id])

  const refresh = useCallback(async () => {
    setBusy(true)
    setReloadTick((t) => t + 1)
  }, [])

  return { post, busy, error, refresh, repo }
}
