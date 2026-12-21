import { createContext, useContext, useEffect } from 'react'

/**
 * 게임 입력 키의 범위. 일반 화면은 아무 키나 받고,
 * /dev처럼 한 탭에 참가자가 여럿이면 참가자마다 정해진 키 하나만 받는다.
 */
export type KeyScope = { only: string | null; move?: MoveKeys | null }

/** 이동 키 묶음. 일반 화면은 WASD와 방향키를 모두 받는다. */
export type MoveKeys = 'both' | 'wasd' | 'arrows' | 'ijkl' | 'tfgh'

export const KeyScopeContext = createContext<KeyScope>({ only: null })

export function useGameKey(enabled: boolean, onKey: () => void) {
  const scope = useContext(KeyScopeContext)
  useEffect(() => {
    if (!enabled) return
    const handler = (e: KeyboardEvent) => {
      if (e.repeat) return
      const target = e.target as HTMLElement | null
      if (isTypingTarget(target)) return
      if (scope.only !== null && e.key !== scope.only) return
      e.preventDefault()
      onKey()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })
}

export function useKeyHint(): string {
  const scope = useContext(KeyScopeContext)
  return scope.only === null ? '아무 키' : `숫자 키 ${scope.only}`
}

/**
 * 키 값을 그대로 받는다(폭탄의 좌석 번호 등). 한 탭에 참가자가 여럿인 /dev에서는
 * 어느 참가자의 입력인지 알 수 없으므로 꺼지고, 그때는 화면을 클릭해 조작한다.
 */
export function useRawKeys(enabled: boolean, onKey: (key: string) => void): boolean {
  const scope = useContext(KeyScopeContext)
  const active = enabled && scope.only === null
  useEffect(() => {
    if (!active) return
    const handler = (e: KeyboardEvent) => {
      if (e.repeat) return
      const target = e.target as HTMLElement | null
      if (isTypingTarget(target)) return
      onKey(e.key)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })
  return scope.only === null
}

/** 글자를 입력하는 칸인지. 체크박스, 라디오, 선택 상자는 게임 키를 막지 않는다. */
function isTypingTarget(target: HTMLElement | null): boolean {
  if (!target) return false
  if (target.tagName === 'TEXTAREA') return true
  return target.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes((target as HTMLInputElement).type)
}

const MOVE_KEYMAPS: Record<Exclude<MoveKeys, 'both'>, Record<string, number>> = {
  wasd: { KeyW: 1, KeyS: 2, KeyA: 4, KeyD: 8 },
  arrows: { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8 },
  ijkl: { KeyI: 1, KeyK: 2, KeyJ: 4, KeyL: 8 },
  tfgh: { KeyT: 1, KeyG: 2, KeyF: 4, KeyH: 8 },
}

export const MOVE_KEY_LABEL: Record<MoveKeys, string> = {
  both: 'WASD 또는 방향키',
  wasd: 'WASD',
  arrows: '방향키',
  ijkl: 'IJKL',
  tfgh: 'TFGH',
}

/** 이동 키 상태. 현재 방향 비트와 마지막으로 방향이 생긴 시각을 프레임 루프가 직접 읽는다. */
export type MoveInput = { dir: () => number; lastPressAtMs: () => number; dispose: () => void }

export function createMoveInput(keys: MoveKeys | null): MoveInput {
  const map: Record<string, number> = keys === null ? {} : keys === 'both' ? { ...MOVE_KEYMAPS.wasd, ...MOVE_KEYMAPS.arrows } : MOVE_KEYMAPS[keys]
  const down = new Set<string>()
  let pressAt = 0
  const bits = () => {
    let b = 0
    for (const code of down) b |= map[code] ?? 0
    return b
  }
  const onDown = (e: KeyboardEvent) => {
    if (!(e.code in map)) return
    const target = e.target as HTMLElement | null
    // 글자를 입력하는 칸에서만 양보한다. 체크박스나 선택 상자에 포커스가 남아 있어도 이동은 된다.
    if (isTypingTarget(target)) return
    e.preventDefault()
    if (e.repeat || down.has(e.code)) return
    if (bits() === 0) pressAt = performance.now()
    down.add(e.code)
  }
  const onUp = (e: KeyboardEvent) => down.delete(e.code)
  // 창이 가려지거나 포커스를 잃으면 이동 키를 해제한다.
  const clear = () => down.clear()
  window.addEventListener('keydown', onDown)
  window.addEventListener('keyup', onUp)
  window.addEventListener('blur', clear)
  document.addEventListener('visibilitychange', clear)
  return {
    dir: bits,
    lastPressAtMs: () => pressAt,
    dispose: () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    },
  }
}

export function useMoveKeys(): MoveKeys | null {
  const scope = useContext(KeyScopeContext)
  return scope.only === null ? 'both' : (scope.move ?? null)
}
