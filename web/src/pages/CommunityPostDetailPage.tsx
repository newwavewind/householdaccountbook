import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { useCommunityAuth } from '../community/CommunityAuthContext'
import {
  getGuestNickname,
  resolveVoterId,
  setGuestNickname,
} from '../community/communityGuest'
import { isConceptPost } from '../community/communityGrades'
import { visibilityLabel } from '../community/postVisibility'
import { CommunityConceptBadge } from '../components/community/CommunityConceptBadge'
import { CommunityNicknameField } from '../components/community/CommunityNicknameField'
import { useCommunityPost } from '../community/useCommunityPosts'
import { isProbablyRichHtml } from '../lib/communityPostHtml'
import { CommunityPostBody } from '../components/community/CommunityPostBody'
import type { CommunityComment } from '../community/types'
import { sharePageUrl } from '../lib/sharePageUrl'

/** 이미지 라이트박스: 클릭된 src를 전달하면 전체화면 오버레이로 표시 */
function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const [scale, setScale] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const lastPos = useRef({ x: 0, y: 0 })
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    // 뒤 화면이 같이 스크롤되지 않게, 키보드 사용자는 닫기 버튼에서 시작
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose])

  const handleWheel = (e: React.WheelEvent) => {
    setScale((s) => Math.max(0.5, Math.min(5, s - e.deltaY * 0.001)))
  }

  const handleMouseDown = (e: React.MouseEvent) => {
    setDragging(true)
    lastPos.current = { x: e.clientX, y: e.clientY }
  }
  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging) return
    setPos((p) => ({ x: p.x + e.clientX - lastPos.current.x, y: p.y + e.clientY - lastPos.current.y }))
    lastPos.current = { x: e.clientX, y: e.clientY }
  }
  const handleMouseUp = () => setDragging(false)

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="사진 크게 보기"
      onClick={onClose}
      onWheel={handleWheel}
    >
      {/* 닫기 버튼 */}
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-surface-raised/20 text-white hover:bg-surface-raised/30"
        aria-label="닫기"
      >
        ✕
      </button>
      {/* 줌 컨트롤 */}
      <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full bg-surface-raised/15 px-3 py-1.5 text-white backdrop-blur-sm">
        <button type="button" aria-label="작게" onClick={(e) => { e.stopPropagation(); setScale((s) => Math.max(0.5, s - 0.25)) }} className="text-lg leading-none px-1">−</button>
        <span className="text-xs tabular-nums w-10 text-center">{Math.round(scale * 100)}%</span>
        <button type="button" aria-label="크게" onClick={(e) => { e.stopPropagation(); setScale((s) => Math.min(5, s + 0.25)) }} className="text-lg leading-none px-1">+</button>
        <button type="button" onClick={(e) => { e.stopPropagation(); setScale(1); setPos({ x: 0, y: 0 }) }} className="text-xs border border-white/30 rounded px-2 py-0.5 ml-1">초기화</button>
      </div>
      <img
        src={src}
        alt="확대 이미지"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        draggable={false}
        style={{
          transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})`,
          transition: dragging ? 'none' : 'transform 0.1s ease',
          maxWidth: '90vw',
          maxHeight: '90vh',
          objectFit: 'contain',
          cursor: dragging ? 'grabbing' : 'grab',
          borderRadius: 8,
          userSelect: 'none',
        }}
      />
    </div>
  )
}

function fmtDate(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d)
}

function fmtDateShort(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short' }).format(d)
}

export default function CommunityPostDetailPage() {
  const { id } = useParams<{ id: string }>()
  const auth = useCommunityAuth()
  const nav = useNavigate()
  const { post, busy, error, repo } = useCommunityPost(id)

  // 댓글 상태
  const [comments, setComments] = useState<CommunityComment[]>([])
  const [commentBody, setCommentBody] = useState('')
  const [commentNickname, setCommentNickname] = useState(() =>
    auth.user?.displayName || getGuestNickname() || '',
  )
  const [commentBusy, setCommentBusy] = useState(false)
  const commentInputRef = useRef<HTMLTextAreaElement>(null)
  const voterId = resolveVoterId(auth.user?.id)
  const displayName = (auth.user?.displayName || commentNickname).trim()

  // 추천·비추천
  const [liked, setLiked] = useState(false)
  const [disliked, setDisliked] = useState(false)
  // 글을 받은 뒤에는 글의 수를 쓰고, 추천을 누른 뒤에는 새로 받은 수를 쓴다
  const [voteCounts, setVoteCounts] = useState<{
    postId: string
    likeCount: number
    dislikeCount: number
  } | null>(null)
  const likeCount =
    voteCounts && post && voteCounts.postId === post.id ? voteCounts.likeCount : (post?.likeCount ?? 0)
  const dislikeCount =
    voteCounts && post && voteCounts.postId === post.id
      ? voteCounts.dislikeCount
      : (post?.dislikeCount ?? 0)
  const [voteBusy, setVoteBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // 라이트박스
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const closeLightbox = useCallback(() => setLightboxSrc(null), [])

  const canEdit =
    auth.user && post && (post.authorId === auth.user.id || auth.role === 'admin')

  // 댓글 로드
  const postId = post?.id ?? null
  const [commentsError, setCommentsError] = useState<string | null>(null)
  useEffect(() => {
    if (!postId) return
    let cancelled = false
    repo
      .listComments(postId)
      .then((list) => {
        if (cancelled) return
        setComments(list)
        setCommentsError(null)
      })
      .catch(() => {
        if (!cancelled) setCommentsError('댓글을 불러오지 못했습니다.')
      })
    repo
      .isLiked(postId, voterId)
      .then((v) => {
        if (!cancelled) setLiked(v)
      })
      .catch(() => {})
    repo
      .isDisliked(postId, voterId)
      .then((v) => {
        if (!cancelled) setDisliked(v)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [postId, repo, voterId])

  const handleAddComment = async () => {
    if (!commentBody.trim() || !post) return
    if (auth.user && auth.needsNicknameSetup) {
      nav('/settings/account')
      return
    }
    const name = displayName
    if (!name || (auth.user && name === '익명')) {
      alert(auth.user ? '닉네임을 먼저 설정해 주세요.' : '닉네임을 입력하세요.')
      if (auth.user) nav('/settings/account')
      return
    }
    if (!auth.user) setGuestNickname(name)
    setCommentBusy(true)
    try {
      const newComment = await repo.addComment({
        postId: post.id,
        authorId: auth.user?.id ?? null,
        authorDisplayName: name,
        body: commentBody.trim(),
      })
      setComments((prev) => [...prev, newComment])
      setCommentBody('')
    } catch (e) {
      alert(e instanceof Error ? e.message : '댓글 작성에 실패했습니다.')
    } finally {
      setCommentBusy(false)
    }
  }

  const handleDeleteComment = async (commentId: string) => {
    if (!window.confirm('댓글을 삭제할까요?')) return
    try {
      await repo.deleteComment(commentId)
      setComments((prev) => prev.filter((c) => c.id !== commentId))
    } catch (e) {
      alert(e instanceof Error ? e.message : '삭제에 실패했습니다.')
    }
  }

  const refreshVoteCounts = async (postId: string) => {
    try {
      const counts = await repo.getVoteCounts(postId)
      setVoteCounts({ postId, ...counts })
    } catch {
      // ignore
    }
  }

  const handleToggleLike = async () => {
    if (!post || voteBusy) return
    setVoteBusy(true)
    try {
      const result = await repo.toggleLike(post.id, voterId)
      setLiked(result.liked)
      setDisliked(result.disliked)
      await refreshVoteCounts(post.id)
    } catch (e) {
      alert(e instanceof Error ? e.message : '추천 처리에 실패했습니다.')
    } finally {
      setVoteBusy(false)
    }
  }

  const handleToggleDislike = async () => {
    if (!post || voteBusy) return
    setVoteBusy(true)
    try {
      const result = await repo.toggleDislike(post.id, voterId)
      setLiked(result.liked)
      setDisliked(result.disliked)
      await refreshVoteCounts(post.id)
    } catch (e) {
      alert(e instanceof Error ? e.message : '비추천 처리에 실패했습니다.')
    } finally {
      setVoteBusy(false)
    }
  }

  const handleShare = () => {
    if (!post) return
    void sharePageUrl(window.location.href, post.title)
  }

  return (
    <>
    {lightboxSrc && <ImageLightbox src={lightboxSrc} onClose={closeLightbox} />}
    <main className="mx-auto max-w-3xl px-4 pb-16 pt-6 md:px-6">
      {busy ? (
        <p className="text-center text-sm text-text-soft">불러오는 중…</p>
      ) : error ? (
        <Card className="border border-danger/30 bg-surface-raised p-6 text-danger">{error}</Card>
      ) : !post ? (
        <Card className="border border-border-muted bg-surface-raised p-10 text-center text-text-soft">
          <p>글을 찾을 수 없거나 열람 권한이 없습니다.</p>
          <p className="mt-2 text-xs">회원공개·비공개 글은 로그인 후 이용할 수 있습니다.</p>
          <div className="mt-6">
            <Button type="button" variant="outlined" onClick={() => nav('/community')}>
              목록으로
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outlined" className="!text-xs !px-3 !py-1" onClick={() => nav('/community')}>
              목록
            </Button>
            <div className="flex gap-2">
              {/* 공유 버튼 */}
              <Button type="button" variant="outlined" className="!text-xs !px-3 !py-1" onClick={handleShare}>
                🔗 공유
              </Button>
              {canEdit ? (
                <>
                  <Link to={`/community/${post.id}/edit`} className="inline-flex">
                    <Button type="button" variant="primary" className="!text-xs !px-3 !py-1">
                      수정
                    </Button>
                  </Link>
                  <Button
                    type="button"
                    variant="darkOutlined"
                    className="!text-xs !px-3 !py-1 text-danger border-danger/35"
                    disabled={deleting}
                    onClick={() => {
                      if (!window.confirm('이 글을 삭제할까요?')) return
                      setDeleting(true)
                      void (async () => {
                        try {
                          await repo.deletePost(post.id)
                          nav('/community', { replace: true })
                        } catch (e) {
                          alert(e instanceof Error ? e.message : '삭제하지 못했습니다.')
                          setDeleting(false)
                        }
                      })()
                    }}
                  >
                    {deleting ? '삭제 중…' : '삭제'}
                  </Button>
                </>
              ) : null}
            </div>
          </div>

          {/* 본문 카드 */}
          <Card className="border border-border-muted bg-surface-raised">
            <div className="p-6 md:p-8">
              <p className="text-xs font-medium uppercase tracking-wide text-text-soft">
                {/* updated_at 은 조회·추천 때마다 바뀌므로(DB 트리거) 작성 시각을 보여 준다 */}
                {post.authorDisplayName} · {fmtDate(post.createdAt)}
              </p>
              {post.visibility !== 'public' ? (
                <p className="mt-2 text-xs text-text-soft">{visibilityLabel(post.visibility)}</p>
              ) : null}
              {post.hidden ? (
                <p className="mt-3 text-xs text-warning">숨김 처리된 글입니다.</p>
              ) : null}
              <h1 className="mt-4 flex flex-wrap items-center gap-2 font-serif-display text-starbucks-green">
                {post.title}
                {isConceptPost(post) ? <CommunityConceptBadge /> : null}
              </h1>
              {isProbablyRichHtml(post.body) ? (
                <CommunityPostBody
                  body={post.body}
                  postId={post.id}
                  voterId={voterId}
                  userDisplayName={displayName || null}
                  className="community-post-body mt-6 text-base leading-relaxed text-text-primary"
                  onImageClick={setLightboxSrc}
                />
              ) : (
                <div className="mt-6 whitespace-pre-wrap text-base leading-relaxed text-text-primary">
                  {post.body}
                </div>
              )}

              {/* 추천 · 비추천 */}
              <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border-muted pt-4">
                <button
                  type="button"
                  onClick={() => void handleToggleLike()}
                  disabled={voteBusy}
                  aria-pressed={liked}
                  className={`inline-flex min-w-[5.5rem] items-center justify-center gap-1.5 rounded border px-4 py-2 text-sm font-bold transition-colors ${
                    liked
                      ? 'border-green-accent bg-green-accent text-on-accent'
                      : 'border-border-subtle bg-surface-raised text-text-secondary hover:border-green-accent/50 hover:bg-green-light/30'
                  } disabled:opacity-40`}
                >
                  <span>추천</span>
                  <span className="tabular-nums">{likeCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleDislike()}
                  disabled={voteBusy}
                  aria-pressed={disliked}
                  className={`inline-flex min-w-[5.5rem] items-center justify-center gap-1.5 rounded border px-4 py-2 text-sm font-bold transition-colors ${
                    disliked
                      ? 'border-rose-500 bg-rose-500 text-white'
                      : 'border-border-subtle bg-surface-raised text-text-secondary hover:border-rose-400/50 hover:bg-rose-50 dark:hover:bg-rose-500/10'
                  } disabled:opacity-40`}
                >
                  <span>비추천</span>
                  <span className="tabular-nums">{dislikeCount}</span>
                </button>
              </div>
            </div>
          </Card>

          {/* 댓글 섹션 */}
          <div className="mt-6">
            <h2 className="mb-4 text-base font-semibold text-text-primary">
              댓글 {comments.length > 0 ? `${comments.length}개` : ''}
            </h2>

            {commentsError ? (
              <p className="mb-4 text-sm text-danger">{commentsError}</p>
            ) : comments.length === 0 ? (
              <p className="mb-4 text-sm text-text-soft">아직 댓글이 없습니다. 첫 댓글을 남겨 보세요.</p>
            ) : (
              <ul className="mb-4 space-y-3">
                {comments.map((c) => (
                  <li key={c.id} className="rounded-xl border border-border-muted bg-surface-raised p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-text-secondary">{c.authorDisplayName}</span>
                        <span className="ml-2 text-xs text-text-soft">{fmtDateShort(c.createdAt)}</span>
                        <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-text-primary">{c.body}</p>
                      </div>
                      {auth.user && (c.authorId === auth.user.id || auth.role === 'admin') && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteComment(c.id)}
                          className="shrink-0 text-xs text-text-soft hover:text-danger"
                        >
                          삭제
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {/* 댓글 작성 */}
            <div className="rounded-xl border border-border-muted bg-surface-raised p-4">
              {!auth.user ? (
                <div className="mb-3">
                  <CommunityNicknameField
                    id="comment-nickname"
                    value={commentNickname}
                    onChange={setCommentNickname}
                    disabled={commentBusy}
                  />
                </div>
              ) : null}
              <label htmlFor="comment-body" className="sr-only">
                댓글 내용
              </label>
              <textarea
                id="comment-body"
                ref={commentInputRef}
                value={commentBody}
                maxLength={2000}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="댓글을 입력하세요…"
                rows={3}
                className="w-full resize-none rounded-lg border border-input-border bg-surface-raised px-3 py-2 text-sm text-text-primary outline-none focus:border-green-accent focus:ring-2 focus:ring-green-accent/25"
              />
              <div className="mt-2 flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  className="!text-xs !px-4 !py-2"
                  onClick={() => void handleAddComment()}
                  disabled={commentBusy || !commentBody.trim()}
                >
                  {commentBusy ? '등록 중…' : '댓글 등록'}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </main>
    </>
  )
}
