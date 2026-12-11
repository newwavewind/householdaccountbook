import { createContext, useContext } from 'react'
import type { ColorScheme } from './colorSchemePreference'
import type { LiquidGlassMode } from './liquidGlassPreference'
import type { ThemePreference } from './themePreference'

/** 화면 꾸밈 설정. 공급자는 ThemeProvider.tsx */
export type ThemeContextValue = {
  preference: ThemePreference
  setPreference: (p: ThemePreference) => void
  liquidGlass: LiquidGlassMode
  setLiquidGlass: (mode: LiquidGlassMode) => void
  colorScheme: ColorScheme
  setColorScheme: (scheme: ColorScheme) => void
}

export const ThemeContext = createContext<ThemeContextValue | null>(null)

export function useThemePreference(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) {
    throw new Error('useThemePreference must be used within ThemeProvider')
  }
  return ctx
}
