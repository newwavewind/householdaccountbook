import { getCommunitySupabase } from '../lib/communitySupabaseClient'
import { normalizeNickname } from '../lib/nickname'

export async function fetchProfileNickname(
  userId: string,
): Promise<string | null> {
  const client = getCommunitySupabase()
  if (!client) return null
  const { data, error } = await client
    .from('profiles')
    .select('nickname')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error
  const n = data?.nickname
  return typeof n === 'string' && n.trim() ? normalizeNickname(n) : null
}

export async function saveProfileNickname(
  userId: string,
  nickname: string,
): Promise<void> {
  const client = getCommunitySupabase()
  if (!client) throw new Error('Supabase가 설정되지 않았습니다.')
  const { data, error } = await client
    .from('profiles')
    .update({
      nickname: normalizeNickname(nickname),
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId)
    .select('id')
  if (error) throw new Error(`닉네임을 저장하지 못했습니다. (${error.message})`)
  // 로그인이 끊겼거나 프로필이 없으면 오류 없이 0줄이 바뀐다 → 저장된 것처럼 보이지 않게
  if (!data || data.length === 0) {
    throw new Error('닉네임을 저장하지 못했습니다. 다시 로그인한 뒤 해 주세요.')
  }
}
