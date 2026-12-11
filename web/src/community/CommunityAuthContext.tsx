import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { clearLocalAppDataOnLogout } from '../lib/clearLocalAppData'
import { communityBackendMode } from '../lib/communityBackend'
import { getCommunitySupabase } from '../lib/communitySupabaseClient'
import { probeGoogleOAuth, supabaseAuthV1CallbackUrl } from '../lib/supabaseOAuthProbe'
import {
  appPublicUrl,
  oauthCallbackFullUrl,
  rememberAuthReturnPath,
} from '../lib/appUrls'
import {
  isValidNickname,
  nicknameValidationMessage,
  normalizeNickname,
} from '../lib/nickname'
import { setPrismaApiToken, getPrismaApiToken } from '../lib/prismaApi'
import { canWriteNotice } from './communityGrades'
import { saveProfileNickname } from './profileNickname'
import type { CommunityUser, ProfileRole } from './types'
import {
  readMockSession,
  writeMockSession,
  type MockSession,
} from './mockSessionStorage'

type CommunityAuthState = {
  loading: boolean
  user: CommunityUser | null
  role: ProfileRole
  communityGrade: number
  canWriteNotice: boolean
  needsNicknameSetup: boolean
  setNickname: (raw: string) => Promise<void>
  demoSignIn: (asAdmin: boolean) => void
  /** returnTo: 로그인 뒤 돌아갈 앱 안 경로(예: `/calendar`) */
  signInWithGoogle: (returnTo?: string) => Promise<void>
  signOut: () => Promise<void>
}

const CommunityAuthContext = createContext<CommunityAuthState | null>(null)

const DEMO_USER: MockSession = {
  userId: 'demo-user',
  email: 'demo.user@example.com',
  displayName: '맑은고양이42',
  role: 'user',
}

const DEMO_ADMIN: MockSession = {
  userId: 'demo-admin',
  email: 'demo.admin@example.com',
  displayName: '든든한별빛77',
  role: 'admin',
  communityGrade: 3,
}

function mockSessionToUser(s: MockSession): CommunityUser {
  return {
    id: s.userId,
    email: s.email,
    displayName: s.displayName,
    avatarUrl: s.avatarUrl,
    communityGrade: s.communityGrade ?? 0,
  }
}

function initialMockUser(): CommunityUser | null {
  const s = readMockSession()
  return s ? mockSessionToUser(s) : null
}

function initialMockRole(): ProfileRole {
  return readMockSession()?.role === 'admin' ? 'admin' : 'user'
}

function hasNicknameValue(name: string | null | undefined): boolean {
  return Boolean(name && normalizeNickname(name).length >= 2)
}

function sameUser(a: CommunityUser | null, b: CommunityUser | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.email === b.email &&
    a.displayName === b.displayName &&
    a.avatarUrl === b.avatarUrl &&
    a.communityGrade === b.communityGrade
  )
}

type LoadedProfile = { role: ProfileRole; grade: number; nickname: string | null }

export function CommunityAuthProvider({ children }: { children: ReactNode }) {
  const mode = communityBackendMode()
  const [loading, setLoading] = useState(
    () => mode === 'supabase' || mode === 'prisma',
  )
  const [user, setUser] = useState<CommunityUser | null>(() =>
    mode === 'mock' ? initialMockUser() : null,
  )
  const [role, setRole] = useState<ProfileRole>(() =>
    mode === 'mock' ? initialMockRole() : 'user',
  )
  const [communityGrade, setCommunityGrade] = useState(0)
  const [needsNicknameSetup, setNeedsNicknameSetup] = useState(false)

  const syncMockFromStorage = useCallback(() => {
    const s = readMockSession()
    setUser(s ? mockSessionToUser(s) : null)
    setRole(s?.role === 'admin' ? 'admin' : 'user')
    setCommunityGrade(s?.communityGrade ?? 0)
    setNeedsNicknameSetup(false)
    setLoading(false)
  }, [])

  useEffect(() => {
    if (mode !== 'prisma') return
    const token = getPrismaApiToken()
    if (!token) {
      queueMicrotask(() => {
        setUser(null)
        setRole('user')
        setNeedsNicknameSetup(false)
        setLoading(false)
      })
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const r = await fetch('/api/me', {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (cancelled) return
        if (!r.ok) {
          setPrismaApiToken(null)
          setUser(null)
          setRole('user')
          setNeedsNicknameSetup(false)
          return
        }
        const u = (await r.json()) as {
          id: string
          email: string
          displayName: string
          nickname?: string | null
          avatarUrl?: string
          role: string
        }
        const nick = u.nickname?.trim() || u.displayName?.trim() || ''
        setUser({
          id: u.id,
          email: u.email,
          displayName: nick || '익명',
          avatarUrl: u.avatarUrl,
        })
        setRole(u.role === 'admin' ? 'admin' : 'user')
        setNeedsNicknameSetup(!hasNicknameValue(nick))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [mode])

  useEffect(() => {
    if (mode !== 'supabase') return
    const client = getCommunitySupabase()
    if (!client) {
      queueMicrotask(() => {
        setLoading(false)
        setUser(null)
        setRole('user')
        setNeedsNicknameSetup(false)
      })
      return
    }

    let disposed = false
    let seq = 0
    let currentUserId: string | null = null
    let lastProfile: { uid: string; profile: LoadedProfile } | null = null

    const loadProfile = async (uid: string): Promise<LoadedProfile | null> => {
      const { data, error } = await client
        .from('profiles')
        .select('role, community_grade, nickname')
        .eq('id', uid)
        .maybeSingle()
      if (error) return null
      const nick =
        typeof data?.nickname === 'string' && data.nickname.trim()
          ? normalizeNickname(data.nickname)
          : null
      return {
        role: data?.role === 'admin' ? 'admin' : 'user',
        grade: data?.community_grade ?? 0,
        nickname: nick,
      }
    }

    const clearUser = () => {
      currentUserId = null
      lastProfile = null
      setUser(null)
      setRole('user')
      setCommunityGrade(0)
      setNeedsNicknameSetup(false)
      setLoading(false)
    }

    /**
     * 세션 → 화면 상태. 요청이 겹치면 마지막 것만 반영한다
     * (12-11: 로그아웃 직후 늦게 끝난 프로필 요청이 사용자를 되살릴 수 있었다).
     */
    const applySessionUser = async (
      u: { id: string; email?: string | null; user_metadata?: Record<string, unknown> } | null,
    ) => {
      const my = ++seq
      if (!u) {
        clearUser()
        return
      }
      let prof = await loadProfile(u.id)
      if (disposed || my !== seq) return
      if (prof) lastProfile = { uid: u.id, profile: prof }
      else if (lastProfile && lastProfile.uid === u.id) {
        // 프로필 요청만 잠깐 실패했으면 앞서 받은 값을 그대로 쓴다(닉네임 화면으로 잘못 보내지 않게)
        prof = lastProfile.profile
      }
      currentUserId = u.id
      const role: ProfileRole = prof?.role ?? 'user'
      const grade = prof?.grade ?? 0
      const nick = prof?.nickname ?? null
      setRole(role)
      setCommunityGrade(grade)
      setNeedsNicknameSetup(prof ? !nick : false)
      const next: CommunityUser = {
        id: u.id,
        email: u.email ?? '',
        displayName: nick ?? '익명',
        avatarUrl: u.user_metadata?.avatar_url as string | undefined,
        communityGrade: grade,
      }
      setUser((prev) => (sameUser(prev, next) ? prev : next))
      setLoading(false)
    }

    void client.auth
      .getSession()
      .then(({ data: { session } }) => applySessionUser(session?.user ?? null))
      .catch(() => {
        if (!disposed) setLoading(false)
      })

    const { data: sub } = client.auth.onAuthStateChange((evt, session) => {
      // 콜백 안에서 바로 Supabase 를 다시 부르면 인증 잠금과 엉킬 수 있어 다음 차례로 미룬다(공식 안내).
      setTimeout(() => {
        if (disposed) return
        const u = session?.user ?? null
        // 토큰만 새로 받은 경우(한 시간마다)는 프로필을 다시 읽지 않고 화면도 그대로 둔다
        // (예전에는 그때마다 사용자 객체가 바뀌어 커뮤니티 목록 등을 다시 불러왔다)
        if (
          (evt === 'TOKEN_REFRESHED' || evt === 'INITIAL_SESSION') &&
          u &&
          u.id === currentUserId
        ) {
          return
        }
        void applySessionUser(u).catch(() => {
          if (!disposed) setLoading(false)
        })
      }, 0)
    })
    return () => {
      disposed = true
      sub.subscription.unsubscribe()
    }
  }, [mode])

  const setNickname = useCallback(
    async (raw: string) => {
      const nickname = normalizeNickname(raw)
      const msg = nicknameValidationMessage(nickname)
      if (!isValidNickname(nickname) || msg) {
        throw new Error(msg ?? '닉네임을 확인해 주세요.')
      }

      if (mode === 'mock') {
        const s = readMockSession()
        if (!s) throw new Error('로그인이 필요합니다.')
        writeMockSession({ ...s, displayName: nickname })
        syncMockFromStorage()
        return
      }

      if (mode === 'prisma') {
        const token = getPrismaApiToken()
        if (!token) throw new Error('로그인이 필요합니다.')
        const r = await fetch('/api/me/nickname', {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ nickname }),
        })
        if (!r.ok) {
          const j = (await r.json().catch(() => null)) as { error?: string } | null
          throw new Error(j?.error ?? '닉네임을 저장하지 못했습니다.')
        }
        const u = (await r.json()) as {
          id: string
          email: string
          displayName: string
          nickname?: string
          avatarUrl?: string
          role: string
        }
        setUser((prev) =>
          prev
            ? {
                ...prev,
                displayName: u.displayName || nickname,
              }
            : null,
        )
        setNeedsNicknameSetup(false)
        return
      }

      if (!user) throw new Error('로그인이 필요합니다.')
      await saveProfileNickname(user.id, nickname)
      setUser((prev) => (prev ? { ...prev, displayName: nickname } : null))
      setNeedsNicknameSetup(false)
    },
    [mode, syncMockFromStorage, user],
  )

  const demoSignIn = useCallback(
    (asAdmin: boolean) => {
      if (mode === 'mock') {
        writeMockSession(asAdmin ? DEMO_ADMIN : DEMO_USER)
        syncMockFromStorage()
        return
      }
      if (mode === 'prisma') {
        const src = asAdmin ? DEMO_ADMIN : DEMO_USER
        void (async () => {
          const r = await fetch('/api/auth/dev', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: src.email,
              displayName: src.displayName,
              nickname: src.displayName,
              role: src.role,
            }),
          })
          if (!r.ok) {
            window.alert('로컬 로그인에 실패했습니다. API 서버를 띄웠는지 확인하세요.')
            return
          }
          const data = (await r.json()) as {
            token: string
            user: {
              id: string
              email: string
              displayName: string
              nickname?: string
              avatarUrl?: string
              role: string
            }
          }
          setPrismaApiToken(data.token)
          const nick =
            data.user.nickname?.trim() || data.user.displayName?.trim() || ''
          setUser({
            id: data.user.id,
            email: data.user.email,
            displayName: nick || '익명',
            avatarUrl: data.user.avatarUrl,
          })
          setRole(data.user.role === 'admin' ? 'admin' : 'user')
          setNeedsNicknameSetup(!hasNicknameValue(nick))
          setLoading(false)
        })()
      }
    },
    [mode, syncMockFromStorage],
  )

  const signInWithGoogle = useCallback(async (returnTo?: string) => {
    if (mode === 'mock' || mode === 'prisma') {
      window.location.assign(appPublicUrl('auth/setup'))
      return
    }
    const client = getCommunitySupabase()
    if (!client) {
      window.alert('Supabase 환경 변수(VITE_SUPABASE_URL, ANON KEY)가 없습니다.')
      return
    }
    const probe = await probeGoogleOAuth()
    if (!probe.ok) {
      if (probe.code === 'google_disabled') {
        const gUri = supabaseAuthV1CallbackUrl(import.meta.env.VITE_SUPABASE_URL)
        const googleUriLine = gUri
          ? `3) Google Cloud → OAuth 클라이언트 → 승인된 리디렉션 URI에 아래 한 줄만 넣으세요(한글·〈〉·괄호 설명 글자는 넣지 마세요).\n   ${gUri}\n\n`
          : '3) 승인된 리디렉션 URI에는 https://(실제프로젝트ref).supabase.co/auth/v1/callback 처럼, Supabase 대시보드 Project URL의 호스트만 사용하세요. 「로그인 · 가입」화면에 표시되는 주소를 복사하는 것이 가장 안전합니다.\n\n'
        window.alert(
          'Supabase에서 Google 로그인이 아직 꺼져 있어요.\n\n' +
            '1) Supabase 대시보드 → Authentication → Providers → Google 을 켜세요.\n' +
            '2) Google Cloud의 Client ID·Secret을 넣고 저장하세요.\n' +
            googleUriLine +
            '자세한 안내는「로그인 · 가입」화면 상단 노란 카드를 보세요.',
        )
        return
      }
      if (probe.code === 'bad_redirect') {
        window.alert(
          `콜백 주소가 허용 목록에 없을 수 있어요.\n\nSupabase → Authentication → URL Configuration → Redirect URLs 에 아래를 추가하세요:\n${oauthCallbackFullUrl()}\n\n(${probe.detail})`,
        )
        return
      }
      window.alert(`Google 로그인을 시작할 수 없습니다.\n\n${probe.detail}`)
      return
    }
    rememberAuthReturnPath(returnTo)
    const redirectTo = oauthCallbackFullUrl()
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo },
    })
    if (error) window.alert(error.message)
  }, [mode])

  const signOut = useCallback(async () => {
    if (mode === 'mock') {
      writeMockSession(null)
      syncMockFromStorage()
      clearLocalAppDataOnLogout()
      window.location.reload()
      return
    }
    if (mode === 'prisma') {
      setPrismaApiToken(null)
      clearLocalAppDataOnLogout()
      window.location.reload()
      return
    }
    const client = getCommunitySupabase()
    if (client) {
      // 서버에 못 닿으면(오프라인 등) supabase-js 는 세션을 지우지 않는다 → 이 기기에서만이라도 로그아웃
      const { error } = await client.auth.signOut().catch((e: unknown) => ({ error: e }))
      if (error) await client.auth.signOut({ scope: 'local' }).catch(() => {})
    }
    clearLocalAppDataOnLogout()
    window.location.reload()
  }, [mode, syncMockFromStorage])

  const value = useMemo(
    (): CommunityAuthState => ({
      loading,
      user,
      role,
      communityGrade,
      canWriteNotice: canWriteNotice(role, communityGrade),
      needsNicknameSetup,
      setNickname,
      demoSignIn,
      signInWithGoogle,
      signOut,
    }),
    [
      communityGrade,
      demoSignIn,
      loading,
      needsNicknameSetup,
      role,
      setNickname,
      signInWithGoogle,
      signOut,
      user,
    ],
  )

  return (
    <CommunityAuthContext.Provider value={value}>
      {children}
    </CommunityAuthContext.Provider>
  )
}

/* Fast refresh: 훅을 Provider와 같은 모듈에 둔다. */
/* eslint-disable react-refresh/only-export-components */
export function useCommunityAuth(): CommunityAuthState {
  const ctx = useContext(CommunityAuthContext)
  if (!ctx) {
    throw new Error('useCommunityAuth는 CommunityAuthProvider 안에서만 사용하세요.')
  }
  return ctx
}

export function useCommunityBackendReadyMessage(): string | null {
  const mode = communityBackendMode()
  const [prismaMsg, setPrismaMsg] = useState<string | null>(null)

  useEffect(() => {
    if (mode !== 'prisma') {
      queueMicrotask(() => setPrismaMsg(null))
      return
    }
    let cancelled = false
    const ping = () => {
      void fetch('/api/health')
        .then((r) => {
          if (cancelled) return
          setPrismaMsg(
            r.ok
              ? null
              : '로컬 API(Prisma)에 연결되지 않았습니다. `server` 폴더에서 npm run dev 를 실행하세요.',
          )
        })
        .catch(() => {
          if (cancelled) return
          setPrismaMsg(
            '로컬 API(Prisma)에 연결되지 않았습니다. `server` 폴더에서 npm run dev 를 실행하세요.',
          )
        })
    }
    ping()
    const t = setInterval(ping, 20000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [mode])

  if (mode === 'supabase' && !getCommunitySupabase()) {
    return 'Supabase URL/anon 키가 없어 커뮤니티 백엔드를 쓸 수 없습니다.'
  }
  return prismaMsg
}

export const useSupabaseReadyMessage = useCommunityBackendReadyMessage
