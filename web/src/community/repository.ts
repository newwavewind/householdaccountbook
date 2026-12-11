import type { SupabaseClient } from '@supabase/supabase-js'
import type { CommunityPost, CommunityComment, PostVisibility } from './types'
import { canWriteNotice } from './communityGrades'
import { parseVoterRef } from './communityGuest'
import { canReadPostVisibility } from './postVisibility'
import {
  CONCEPT_LIKE_THRESHOLD,
  DEFAULT_COMMUNITY_PAGE_SIZE,
  type CommunityBoardTab,
  type CommunityPageSize,
  type CommunitySearchScope,
} from './boardConstants'
import {
  buildTitleBodySearchFilter,
  escapeIlike,
  queryPostList,
  type PostListQueryInput,
} from './postListQuery'
import { communityBackendMode, type CommunityBackendMode } from '../lib/communityBackend'
import { getCommunitySupabase } from '../lib/communitySupabaseClient'
import { apiFetch, getPrismaApiToken } from '../lib/prismaApi'
import {
  cloneSeedPosts,
  readMockPosts,
  writeMockPosts,
} from './mockPostStorage'
import { readMockComments, writeMockComments } from './mockCommentStorage'
import {
  mockCountVotes,
  mockIsDisliked,
  mockIsLiked,
  mockToggleDislike,
  mockToggleLike,
} from './mockVoteStorage'
import type { MockSession } from './mockSessionStorage'

export type ListPostsOptions = {
  includeHidden: boolean
  tab?: CommunityBoardTab
  page?: number
  pageSize?: CommunityPageSize
  search?: string
  searchScope?: CommunitySearchScope
}

export type CommunityPostListResult = {
  items: CommunityPost[]
  total: number
}

export interface CommunityRepository {
  listPosts(opts: ListPostsOptions): Promise<CommunityPostListResult>
  getPost(id: string, opts?: ListPostsOptions): Promise<CommunityPost | null>
  createPost(input: {
    title: string
    body: string
    authorId: string | null
    authorDisplayName: string
    visibility?: PostVisibility
    isNotice?: boolean
  }): Promise<CommunityPost>
  updatePost(
    id: string,
    input: { title: string; body: string; visibility?: PostVisibility; isNotice?: boolean },
  ): Promise<void>
  setCommunityGrade(userId: string, grade: number): Promise<void>
  deletePost(id: string): Promise<void>
  setHidden(id: string, hidden: boolean): Promise<void>
  setNotice(id: string, isNotice: boolean): Promise<void>
  listComments(postId: string): Promise<CommunityComment[]>
  addComment(input: {
    postId: string
    authorId: string | null
    authorDisplayName: string
    body: string
  }): Promise<CommunityComment>
  deleteComment(id: string): Promise<void>
  toggleLike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }>
  toggleDislike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }>
  isLiked(postId: string, voterId: string): Promise<boolean>
  isDisliked(postId: string, voterId: string): Promise<boolean>
  getVoteCounts(postId: string): Promise<{ likeCount: number; dislikeCount: number }>
  recordView(postId: string): Promise<void>
}

function mockCanReadPost(
  post: CommunityPost,
  session: MockSession | null,
): boolean {
  if (post.hidden) {
    if (!session) return false
    if (session.role === 'admin') return true
    return post.authorId !== null && post.authorId === session.userId
  }
  return canReadPostVisibility(post.visibility, {
    isLoggedIn: Boolean(session),
    isAuthor: Boolean(session && post.authorId && post.authorId === session.userId),
    isAdmin: session?.role === 'admin',
  })
}

function mapSupabaseRow(row: {
  id: string
  author_id: string | null
  author_display_name: string
  title: string
  body: string
  hidden: boolean
  visibility?: string
  is_notice?: boolean
  created_at: string
  updated_at: string
  like_count?: number
  dislike_count?: number
  comment_count?: number
  view_count?: number
  today_view_count?: number
}): CommunityPost {
  const visibility =
    row.visibility === 'private' || row.visibility === 'members'
      ? row.visibility
      : 'public'
  return {
    id: row.id,
    authorId: row.author_id,
    authorDisplayName: row.author_display_name,
    title: row.title,
    body: row.body,
    hidden: row.hidden,
    visibility,
    isNotice: row.is_notice ?? false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    likeCount: row.like_count ?? 0,
    dislikeCount: row.dislike_count ?? 0,
    commentCount: row.comment_count ?? 0,
    viewCount: row.view_count ?? 0,
    todayViewCount: row.today_view_count ?? 0,
  }
}

function listQueryFromOpts(opts: ListPostsOptions): PostListQueryInput | null {
  if (opts.page == null && opts.pageSize == null && !opts.tab && !opts.search) {
    return null
  }
  return {
    tab: opts.tab ?? 'all',
    page: opts.page ?? 1,
    pageSize: opts.pageSize ?? DEFAULT_COMMUNITY_PAGE_SIZE,
    search: opts.search ?? '',
    searchScope: opts.searchScope ?? 'both',
  }
}

function mapCommentRow(row: {
  id: string
  post_id: string
  author_id: string | null
  author_display_name: string
  body: string
  created_at: string
}): CommunityComment {
  return {
    id: row.id,
    postId: row.post_id,
    authorId: row.author_id,
    authorDisplayName: row.author_display_name,
    body: row.body,
    createdAt: row.created_at,
  }
}

function enrichMockVotes(post: CommunityPost): CommunityPost {
  const counts = mockCountVotes(post.id)
  return { ...post, likeCount: counts.likeCount, dislikeCount: counts.dislikeCount }
}

class MockCommunityRepository implements CommunityRepository {
  private session: MockSession | null

  constructor(session: MockSession | null) {
    this.session = session
  }

  async listPosts(opts: ListPostsOptions): Promise<CommunityPostListResult> {
    const list = readMockPosts()
      .map((p) => ({ ...p, visibility: p.visibility ?? 'public' }))
      .map(enrichMockVotes)
    const admin = this.session?.role === 'admin'
    const mine = this.session?.userId
    const visible = list.filter((p) => {
      if (!mockCanReadPost(p, this.session)) return false
      if (p.hidden && !opts.includeHidden) return false
      if (p.hidden && opts.includeHidden) {
        if (admin) return true
        if (mine && p.authorId === mine) return true
        return false
      }
      return true
    })
    const query = listQueryFromOpts(opts)
    if (!query) {
      const sorted = [...visible].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
      return { items: sorted, total: sorted.length }
    }
    return queryPostList(visible, query)
  }

  async getPost(
    id: string,
    _opts?: ListPostsOptions,
  ): Promise<CommunityPost | null> {
    void _opts
    const list = readMockPosts()
      .map((p) => ({ ...p, visibility: p.visibility ?? 'public' }))
      .map(enrichMockVotes)
    const post = list.find((p) => p.id === id)
    if (!post) return null
    if (!mockCanReadPost(post, this.session)) return null
    if (post.hidden) {
      const admin = this.session?.role === 'admin'
      const mine = this.session?.userId
      if (mine && post.authorId === mine) return post
      if (admin) return post
      return null
    }
    return post
  }

  async createPost(input: {
    title: string
    body: string
    authorId: string | null
    authorDisplayName: string
    visibility?: PostVisibility
    isNotice?: boolean
  }): Promise<CommunityPost> {
    const wantNotice = Boolean(input.isNotice)
    if (
      wantNotice &&
      !canWriteNotice(this.session?.role ?? 'user', this.session?.communityGrade ?? 0)
    ) {
      throw new Error('\uacf5\uc9c0 \uc791\uc131 \uad8c\ud55c\uc774 \uc5c6\uc2b5\ub2c8\ub2e4. (\uc6b0\uc218 \ub4f1\uae09 \uc774\uc0c1)')
    }
    const list = readMockPosts()
    const now = new Date().toISOString()
    const visibility = input.authorId ? (input.visibility ?? 'public') : 'public'
    const post: CommunityPost = {
      id: crypto.randomUUID(),
      authorId: input.authorId,
      authorDisplayName: input.authorDisplayName.trim() || '익명',
      title: input.title.trim(),
      body: input.body,
      hidden: false,
      visibility,
      isNotice: wantNotice,
      createdAt: now,
      updatedAt: now,
      likeCount: 0,
      dislikeCount: 0,
      commentCount: 0,
      viewCount: 0,
      todayViewCount: 0,
    }
    writeMockPosts([post, ...list])
    return post
  }

  private syncMockVoteCounts(postId: string): void {
    const counts = mockCountVotes(postId)
    const list = readMockPosts()
    const i = list.findIndex((p) => p.id === postId)
    if (i === -1) return
    list[i] = {
      ...list[i],
      likeCount: counts.likeCount,
      dislikeCount: counts.dislikeCount,
    }
    writeMockPosts(list)
  }

  async updatePost(
    id: string,
    input: { title: string; body: string; visibility?: PostVisibility; isNotice?: boolean },
  ) {
    if (
      input.isNotice === true &&
      !canWriteNotice(this.session?.role ?? 'user', this.session?.communityGrade ?? 0)
    ) {
      throw new Error('\uacf5\uc9c0 \uc791\uc131 \uad8c\ud55c\uc774 \uc5c6\uc2b5\ub2c8\ub2e4. (\uc6b0\uc218 \ub4f1\uae09 \uc774\uc0c1)')
    }
    const list = readMockPosts()
    const i = list.findIndex((p) => p.id === id)
    if (i === -1) throw new Error('글을 찾을 수 없습니다.')
    list[i] = {
      ...list[i],
      title: input.title.trim(),
      body: input.body,
      visibility: input.visibility ?? list[i].visibility,
      isNotice: input.isNotice ?? list[i].isNotice,
      updatedAt: new Date().toISOString(),
    }
    writeMockPosts(list)
  }

  async setCommunityGrade(userId: string, grade: number): Promise<void> {
    if (this.session?.role !== 'admin') throw new Error('\uad8c\ud55c\uc774 \uc5c6\uc2b5\ub2c8\ub2e4.')
    void userId
    void grade
  }

  async deletePost(id: string) {
    writeMockPosts(readMockPosts().filter((p) => p.id !== id))
  }

  async setHidden(id: string, hidden: boolean) {
    const list = readMockPosts()
    const i = list.findIndex((p) => p.id === id)
    if (i === -1) throw new Error('글을 찾을 수 없습니다.')
    list[i] = { ...list[i], hidden, updatedAt: new Date().toISOString() }
    writeMockPosts(list)
  }

  async setNotice(id: string, isNotice: boolean) {
    const list = readMockPosts()
    const i = list.findIndex((p) => p.id === id)
    if (i === -1) throw new Error('글을 찾을 수 없습니다.')
    list[i] = { ...list[i], isNotice, updatedAt: new Date().toISOString() }
    writeMockPosts(list)
  }

  async listComments(postId: string): Promise<CommunityComment[]> {
    return readMockComments()
      .filter((c) => c.postId === postId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async addComment(input: {
    postId: string
    authorId: string | null
    authorDisplayName: string
    body: string
  }): Promise<CommunityComment> {
    const comment: CommunityComment = {
      id: crypto.randomUUID(),
      postId: input.postId,
      authorId: input.authorId,
      authorDisplayName: input.authorDisplayName.trim() || '익명',
      body: input.body,
      createdAt: new Date().toISOString(),
    }
    const all = readMockComments()
    writeMockComments([...all, comment])
    const posts = readMockPosts()
    const i = posts.findIndex((p) => p.id === input.postId)
    if (i !== -1) {
      posts[i] = { ...posts[i], commentCount: posts[i].commentCount + 1 }
      writeMockPosts(posts)
    }
    return comment
  }

  async deleteComment(id: string): Promise<void> {
    writeMockComments(readMockComments().filter((c) => c.id !== id))
  }

  async toggleLike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }> {
    const result = mockToggleLike(postId, voterId)
    this.syncMockVoteCounts(postId)
    return result
  }

  async toggleDislike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }> {
    const result = mockToggleDislike(postId, voterId)
    this.syncMockVoteCounts(postId)
    return result
  }

  async isLiked(postId: string, voterId: string): Promise<boolean> {
    return mockIsLiked(postId, voterId)
  }

  async isDisliked(postId: string, voterId: string): Promise<boolean> {
    return mockIsDisliked(postId, voterId)
  }

  async getVoteCounts(postId: string): Promise<{ likeCount: number; dislikeCount: number }> {
    return mockCountVotes(postId)
  }

  async recordView(): Promise<void> {}
}

class ApiCommunityRepository implements CommunityRepository {
  async listPosts(opts: ListPostsOptions): Promise<CommunityPostListResult> {
    const q = new URLSearchParams()
    if (opts.tab && opts.tab !== 'all') q.set('tab', opts.tab)
    if (opts.page != null) q.set('page', String(opts.page))
    if (opts.pageSize != null) q.set('pageSize', String(opts.pageSize))
    if (opts.search) q.set('search', opts.search)
    if (opts.searchScope && opts.searchScope !== 'both') {
      q.set('searchScope', opts.searchScope)
    }
    if (opts.includeHidden) q.set('includeHidden', '1')
    const qs = q.toString()
    const res = await apiFetch(`/posts${qs ? `?${qs}` : ''}`)
    return (await res.json()) as CommunityPostListResult
  }

  async getPost(
    id: string,
    _opts?: ListPostsOptions,
  ): Promise<CommunityPost | null> {
    void _opts
    const token = getPrismaApiToken()
    const headers = new Headers()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetch(`/api/posts/${encodeURIComponent(id)}`, { headers })
    if (res.status === 404) return null
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(text || res.statusText)
    }
    return (await res.json()) as CommunityPost
  }

  async createPost(input: {
    title: string
    body: string
    authorId: string
    authorDisplayName: string
  }): Promise<CommunityPost> {
    void input.authorId
    void input.authorDisplayName
    const res = await apiFetch('/posts', {
      method: 'POST',
      body: JSON.stringify({ title: input.title, body: input.body }),
    })
    return (await res.json()) as CommunityPost
  }

  async updatePost(id: string, input: { title: string; body: string }) {
    await apiFetch(`/posts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: input.title, body: input.body }),
    })
  }

  async deletePost(id: string) {
    await apiFetch(`/posts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  }

  async setHidden(id: string, hidden: boolean) {
    await apiFetch(`/posts/${encodeURIComponent(id)}/hidden`, {
      method: 'PATCH',
      body: JSON.stringify({ hidden }),
    })
  }

  async setNotice(id: string, isNotice: boolean) {
    await apiFetch(`/posts/${encodeURIComponent(id)}/notice`, {
      method: 'PATCH',
      body: JSON.stringify({ isNotice }),
    })
  }

  async listComments(): Promise<CommunityComment[]> { return [] }
  async addComment(input: { postId: string; authorId: string; authorDisplayName: string; body: string }): Promise<CommunityComment> {
    return { id: crypto.randomUUID(), postId: input.postId, authorId: input.authorId, authorDisplayName: input.authorDisplayName, body: input.body, createdAt: new Date().toISOString() }
  }
  async deleteComment(): Promise<void> {}
  async toggleLike(): Promise<{ liked: boolean; disliked: boolean }> {
    return { liked: false, disliked: false }
  }

  async toggleDislike(): Promise<{ liked: boolean; disliked: boolean }> {
    return { liked: false, disliked: false }
  }

  async isLiked(): Promise<boolean> {
    return false
  }

  async isDisliked(): Promise<boolean> {
    return false
  }

  async getVoteCounts(): Promise<{ likeCount: number; dislikeCount: number }> {
    return { likeCount: 0, dislikeCount: 0 }
  }

  async recordView(): Promise<void> {}

  async setCommunityGrade(): Promise<void> {
    throw new Error('Prisma API에서는 회원 등급 변경을 지원하지 않습니다.')
  }
}

class SupabaseCommunityRepository implements CommunityRepository {
  private client: SupabaseClient

  constructor(client: SupabaseClient) {
    this.client = client
  }

  private static readonly POST_COLS =
    'id, author_id, author_display_name, title, body, hidden, visibility, is_notice, created_at, updated_at, like_count, dislike_count, comment_count, view_count'

  private async attachTodayViews(posts: CommunityPost[]): Promise<CommunityPost[]> {
    if (posts.length === 0) return posts
    const today = new Date().toISOString().split('T')[0]
    const ids = posts.map((p) => p.id)
    const { data: dailyData } = await this.client
      .from('post_daily_views')
      .select('post_id, view_count')
      .eq('view_date', today)
      .in('post_id', ids)
    const dailyMap: Record<string, number> = {}
    for (const d of dailyData ?? []) {
      dailyMap[(d as { post_id: string; view_count: number }).post_id] = (
        d as { post_id: string; view_count: number }
      ).view_count
    }
    return posts.map((p) => ({ ...p, todayViewCount: dailyMap[p.id] ?? 0 }))
  }

  async listPosts(opts: ListPostsOptions): Promise<CommunityPostListResult> {
    const queryInput = listQueryFromOpts(opts)
    const tab = opts.tab ?? 'all'
    const page = opts.page ?? 1
    const pageSize = opts.pageSize ?? DEFAULT_COMMUNITY_PAGE_SIZE
    const search = (opts.search ?? '').trim()

    let q = this.client
      .from('posts')
      .select(SupabaseCommunityRepository.POST_COLS, { count: 'exact' })

    if (!opts.includeHidden) {
      q = q.eq('hidden', false)
    }

    if (tab === 'notice') {
      q = q.eq('is_notice', true)
    } else if (tab === 'concept') {
      q = q.eq('is_notice', false).gte('like_count', CONCEPT_LIKE_THRESHOLD)
    }

    if (search) {
      const escaped = escapeIlike(search)
      const scope = opts.searchScope ?? 'both'
      if (scope === 'title') {
        q = q.ilike('title', `%${escaped}%`)
      } else if (scope === 'content') {
        q = q.ilike('body', `%${escaped}%`)
      } else {
        q = q.or(buildTitleBodySearchFilter(search))
      }
    }

    if (tab === 'all') {
      q = q.order('is_notice', { ascending: false }).order('created_at', { ascending: false })
    } else {
      q = q.order('created_at', { ascending: false })
    }

    if (queryInput) {
      const from = (page - 1) * pageSize
      q = q.range(from, from + pageSize - 1)
    }

    const { data, error, count } = await q
    if (error) throw new Error(error.message)

    const total = count ?? (data ?? []).length
    let items = (data ?? []).map((row) =>
      mapSupabaseRow(row as Parameters<typeof mapSupabaseRow>[0]),
    )
    items = await this.attachTodayViews(items)

    if (queryInput) {
      const start = (page - 1) * pageSize
      items = items.map((post, index) => ({
        ...post,
        listNumber: total - start - index,
      }))
    }

    return { items, total }
  }

  async getPost(
    id: string,
    opts?: ListPostsOptions,
  ): Promise<CommunityPost | null> {
    void opts
    const { data, error } = await this.client
      .from('posts')
      .select(SupabaseCommunityRepository.POST_COLS)
      .eq('id', id)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return null
    return mapSupabaseRow(data as Parameters<typeof mapSupabaseRow>[0])
  }

  async createPost(input: {
    title: string
    body: string
    authorId: string | null
    authorDisplayName: string
    visibility?: PostVisibility
    isNotice?: boolean
  }): Promise<CommunityPost> {
    const visibility = input.authorId ? (input.visibility ?? 'public') : 'public'
    const { data, error } = await this.client
      .from('posts')
      .insert({
        author_id: input.authorId,
        author_display_name: input.authorDisplayName.trim() || '익명',
        title: input.title.trim(),
        body: input.body,
        hidden: false,
        visibility,
        is_notice: Boolean(input.isNotice),
      })
      .select(SupabaseCommunityRepository.POST_COLS)
      .single()
    if (error) throw new Error(translatePostError(error.message))
    return mapSupabaseRow(data as Parameters<typeof mapSupabaseRow>[0])
  }

  async updatePost(
    id: string,
    input: { title: string; body: string; visibility?: PostVisibility; isNotice?: boolean },
  ) {
    const patch: Record<string, string | boolean> = {
      title: input.title.trim(),
      body: input.body,
    }
    if (input.visibility) patch.visibility = input.visibility
    if (input.isNotice !== undefined) patch.is_notice = input.isNotice
    const { data, error } = await this.client
      .from('posts')
      .update(patch)
      .eq('id', id)
      .select('id')
    if (error) throw new Error(translatePostError(error.message))
    if (!data || data.length === 0) throw new Error('글을 저장하지 못했습니다. 권한이 없거나 지워진 글입니다.')
  }

  async deletePost(id: string) {
    const { data, error } = await this.client.from('posts').delete().eq('id', id).select('id')
    if (error) throw new Error(translatePostError(error.message))
    if (!data || data.length === 0) throw new Error('글을 삭제하지 못했습니다. 권한이 없거나 이미 지워진 글입니다.')
  }

  async setHidden(id: string, hidden: boolean) {
    const { data, error } = await this.client
      .from('posts')
      .update({ hidden })
      .eq('id', id)
      .select('id')
    if (error) throw new Error(translatePostError(error.message))
    if (!data || data.length === 0) throw new Error('바꾸지 못했습니다. 권한을 확인해 주세요.')
  }

  async setNotice(id: string, isNotice: boolean) {
    const { data, error } = await this.client
      .from('posts')
      .update({ is_notice: isNotice })
      .eq('id', id)
      .select('id')
    if (error) throw new Error(translatePostError(error.message))
    if (!data || data.length === 0) throw new Error('바꾸지 못했습니다. 권한을 확인해 주세요.')
  }

  async setCommunityGrade(userId: string, grade: number): Promise<void> {
    const { data, error } = await this.client
      .from('profiles')
      .update({ community_grade: grade })
      .eq('id', userId)
      .select('id')
    if (error) throw new Error(error.message)
    // RLS 로 막히거나 ID 가 틀리면 오류 없이 0줄이 바뀐다 → 성공으로 보이지 않게
    if (!data || data.length === 0) {
      throw new Error('해당 ID의 회원을 찾지 못했거나 바꿀 권한이 없습니다.')
    }
  }

  async listComments(postId: string): Promise<CommunityComment[]> {
    const { data, error } = await this.client
      .from('comments')
      .select('id, post_id, author_id, author_display_name, body, created_at')
      .eq('post_id', postId)
      .order('created_at', { ascending: true })
    if (error) throw new Error(error.message)
    return (data ?? []).map((row) => mapCommentRow(row as Parameters<typeof mapCommentRow>[0]))
  }

  async addComment(input: {
    postId: string
    authorId: string | null
    authorDisplayName: string
    body: string
  }): Promise<CommunityComment> {
    const { data, error } = await this.client
      .from('comments')
      .insert({
        post_id: input.postId,
        author_id: input.authorId,
        author_display_name: input.authorDisplayName.trim() || '익명',
        body: input.body.trim(),
      })
      .select('id, post_id, author_id, author_display_name, body, created_at')
      .single()
    if (error) throw new Error(translatePostError(error.message))
    return mapCommentRow(data as Parameters<typeof mapCommentRow>[0])
  }

  async deleteComment(id: string): Promise<void> {
    const { data, error } = await this.client.from('comments').delete().eq('id', id).select('id')
    if (error) throw new Error(translatePostError(error.message))
    if (!data || data.length === 0) throw new Error('댓글을 삭제하지 못했습니다. 권한을 확인해 주세요.')
  }

  private voterLikeQuery(postId: string, voterId: string) {
    const { userId, voterKey } = parseVoterRef(voterId)
    let q = this.client.from('likes').select('id').eq('post_id', postId)
    if (userId) q = q.eq('user_id', userId)
    else q = q.eq('voter_key', voterKey!)
    return q
  }

  private voterDislikeQuery(postId: string, voterId: string) {
    const { userId, voterKey } = parseVoterRef(voterId)
    let q = this.client.from('dislikes').select('id').eq('post_id', postId)
    if (userId) q = q.eq('user_id', userId)
    else q = q.eq('voter_key', voterKey!)
    return q
  }

  private async clearOppositeVote(
    table: 'likes' | 'dislikes',
    postId: string,
    voterId: string,
  ): Promise<void> {
    const { userId, voterKey } = parseVoterRef(voterId)
    let q = this.client.from(table).delete().eq('post_id', postId)
    if (userId) q = q.eq('user_id', userId)
    else q = q.eq('voter_key', voterKey!)
    const { error } = await q
    if (error) throw new Error(translatePostError(error.message))
  }

  private async mustSucceed(p: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
    const { error } = await p
    if (error) throw new Error(translatePostError(error.message))
  }

  private buildVoteInsert(postId: string, voterId: string): Record<string, string> {
    const { userId, voterKey } = parseVoterRef(voterId)
    if (userId) return { post_id: postId, user_id: userId }
    return { post_id: postId, voter_key: voterKey! }
  }

  async toggleLike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }> {
    const { data: existing, error } = await this.voterLikeQuery(postId, voterId).maybeSingle()
    if (error) throw new Error(translatePostError(error.message))
    if (existing) {
      await this.mustSucceed(this.client.from('likes').delete().eq('id', existing.id))
      return { liked: false, disliked: await this.isDisliked(postId, voterId) }
    }
    await this.clearOppositeVote('dislikes', postId, voterId)
    await this.mustSucceed(this.client.from('likes').insert(this.buildVoteInsert(postId, voterId)))
    return { liked: true, disliked: false }
  }

  async toggleDislike(postId: string, voterId: string): Promise<{ liked: boolean; disliked: boolean }> {
    const { data: existing, error } = await this.voterDislikeQuery(postId, voterId).maybeSingle()
    if (error) throw new Error(translatePostError(error.message))
    if (existing) {
      await this.mustSucceed(this.client.from('dislikes').delete().eq('id', existing.id))
      return { liked: await this.isLiked(postId, voterId), disliked: false }
    }
    await this.clearOppositeVote('likes', postId, voterId)
    await this.mustSucceed(this.client.from('dislikes').insert(this.buildVoteInsert(postId, voterId)))
    return { liked: false, disliked: true }
  }

  async isLiked(postId: string, voterId: string): Promise<boolean> {
    const { data } = await this.voterLikeQuery(postId, voterId).maybeSingle()
    return !!data
  }

  async isDisliked(postId: string, voterId: string): Promise<boolean> {
    const { data } = await this.voterDislikeQuery(postId, voterId).maybeSingle()
    return !!data
  }

  async getVoteCounts(postId: string): Promise<{ likeCount: number; dislikeCount: number }> {
    const { data, error } = await this.client
      .from('posts')
      .select('like_count, dislike_count')
      .eq('id', postId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return {
      likeCount: (data as { like_count?: number } | null)?.like_count ?? 0,
      dislikeCount: (data as { dislike_count?: number } | null)?.dislike_count ?? 0,
    }
  }

  async recordView(postId: string): Promise<void> {
    // 조회수는 실패해도 글 보기를 막지 않는다
    try {
      await this.client.rpc('record_post_view', { p_post_id: postId })
    } catch {
      /* ignore */
    }
  }
}

function translatePostError(msg: string): string {
  if (/insufficient_grade_for_notice/i.test(msg)) {
    return '공지 작성 권한이 없습니다. 우수 등급(2) 이상 또는 관리자만 공지를 등록할 수 있습니다.'
  }
  if (/notice_requires_login/i.test(msg)) {
    return '공지는 로그인한 회원만 등록할 수 있습니다.'
  }
  if (/row-level security|RLS/i.test(msg)) {
    return '권한이 없거나 로그인이 필요합니다.'
  }
  return msg || '요청을 처리하지 못했습니다.'
}

/** URL·키 없이 supabase만 고정된 경우: 렌더 단계에서 throw 하지 않고 목록 로드 시 안내 */
class UnconfiguredSupabaseCommunityRepository implements CommunityRepository {
  private static readonly msg =
    'Supabase가 설정되지 않았습니다. web/.env.local에 VITE_SUPABASE_URL과 VITE_SUPABASE_ANON_KEY를 넣은 뒤 개발 서버를 다시 시작하세요.'

  async listPosts(_opts: ListPostsOptions): Promise<CommunityPostListResult> {
    void _opts
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async getPost(
    _id: string,
    _opts?: ListPostsOptions,
  ): Promise<CommunityPost | null> {
    void _id
    void _opts
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async createPost(_input: {
    title: string
    body: string
    authorId: string
    authorDisplayName: string
  }): Promise<CommunityPost> {
    void _input
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async updatePost(
    _id: string,
    _input: { title: string; body: string },
  ): Promise<void> {
    void _id
    void _input
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async deletePost(_id: string): Promise<void> {
    void _id
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async setHidden(_id: string, _hidden: boolean): Promise<void> {
    void _id
    void _hidden
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async setNotice(_id: string, _isNotice: boolean): Promise<void> {
    void _id
    void _isNotice
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }

  async listComments(): Promise<CommunityComment[]> { throw new Error(UnconfiguredSupabaseCommunityRepository.msg) }
  async addComment(): Promise<CommunityComment> { throw new Error(UnconfiguredSupabaseCommunityRepository.msg) }
  async deleteComment(): Promise<void> { throw new Error(UnconfiguredSupabaseCommunityRepository.msg) }
  async toggleLike(): Promise<{ liked: boolean; disliked: boolean }> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
  async toggleDislike(): Promise<{ liked: boolean; disliked: boolean }> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
  async isLiked(): Promise<boolean> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
  async isDisliked(): Promise<boolean> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
  async getVoteCounts(): Promise<{ likeCount: number; dislikeCount: number }> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
  async recordView(): Promise<void> {}

  async setCommunityGrade(): Promise<void> {
    throw new Error(UnconfiguredSupabaseCommunityRepository.msg)
  }
}

export function seedMockPostsIfEmpty() {
  if (readMockPosts().length === 0) writeMockPosts(cloneSeedPosts())
}

export function createCommunityRepository(
  mode: CommunityBackendMode,
  session: MockSession | null,
  client: SupabaseClient | null,
): CommunityRepository {
  if (mode === 'mock') {
    seedMockPostsIfEmpty()
    return new MockCommunityRepository(session)
  }
  if (mode === 'prisma') {
    return new ApiCommunityRepository()
  }
  if (!client)
    throw new Error('Supabase가 설정되지 않았습니다. .env와 Supabase 상태를 확인하세요.')
  return new SupabaseCommunityRepository(client)
}

export function resolveCommunityRepository(
  mockSession: MockSession | null,
): CommunityRepository {
  const mode = communityBackendMode()
  if (mode === 'supabase' && !getCommunitySupabase()) {
    return new UnconfiguredSupabaseCommunityRepository()
  }
  const client = mode === 'supabase' ? getCommunitySupabase() : null
  return createCommunityRepository(mode, mockSession, client)
}
