import { createContext, useContext } from 'react'
import type { MemoDefaults } from './memoDefaultsStorage'

/** 컨텍스트 객체와 훅 — Provider 컴포넌트 파일과 떼어 둔다(fast refresh) */
export type MemoDefaultsContextValue = {
  defaults: MemoDefaults
  setDefaults: (next: MemoDefaults) => void
  patchDefaults: (patch: Partial<MemoDefaults>) => void
}

export const MemoDefaultsContext = createContext<MemoDefaultsContextValue | null>(null)

export function useMemoDefaults(): MemoDefaultsContextValue {
  const ctx = useContext(MemoDefaultsContext)
  if (!ctx) {
    throw new Error('useMemoDefaults must be used within MemoDefaultsProvider')
  }
  return ctx
}
