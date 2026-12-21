import { TILE_BOARD, TILE_BOUNDS, TILE_CELL, TILE_COLS, type TilesView } from '@sync-party/games'
import { DIR_DOWN, DIR_LEFT, DIR_RIGHT, DIR_UP } from '@sync-party/sim'
import { useEffect, useRef, useState } from 'react'
import type { RenderState } from '../net/moveClient'
import type { GamePlayProps } from './registry'
import type { Tiles3D } from './tiles3d'
import { SEAT_COLORS, useMoveGame } from './useMoveGame'

const SIZE = 480
const SCALE = SIZE / TILE_BOARD

/**
 * 2D 화면. 판정 좌표(월드 단위)를 받아 그리기만 한다.
 * 3D 화면(`tiles3d.ts`)은 이 함수 자리에 들어가는 또 하나의 렌더러이고 동기화 코드는 같다.
 */
function draw(ctx: CanvasRenderingContext2D, state: RenderState<TilesView>, extra: { showServer: boolean }) {
  ctx.clearRect(0, 0, SIZE, SIZE)
  const view = state.view
  const tick = state.serverTick ?? view?.tick ?? 0
  for (let c = 0; c < TILE_COLS * TILE_COLS; c++) {
    const x = (c % TILE_COLS) * TILE_CELL * SCALE
    const y = Math.floor(c / TILE_COLS) * TILE_CELL * SCALE
    const marked = view?.pattern?.cells.includes(c) ?? false
    const s = TILE_CELL * SCALE
    // 꺼지는 틱은 미리 공개된 값이므로, 스냅샷 도착을 기다리지 않고 동기화된 서버 시각으로 바꿔 그린다.
    if (marked && (view!.gone || tick >= view!.pattern!.endTick)) {
      // 확정 위험: 빈 칸과 X 기호
      ctx.fillStyle = '#0a0f1f'
      ctx.fillRect(x + 1, y + 1, s - 2, s - 2)
      ctx.strokeStyle = '#ff746d'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x + 18, y + 18)
      ctx.lineTo(x + s - 18, y + s - 18)
      ctx.moveTo(x + s - 18, y + 18)
      ctx.lineTo(x + 18, y + s - 18)
      ctx.stroke()
      continue
    }
    ctx.fillStyle = '#22305c'
    ctx.fillRect(x + 1, y + 1, s - 2, s - 2)
    if (marked) {
      // 주의: 남은 시간만큼 수축하는 황색 테두리
      const p = view!.pattern!
      const left = Math.max(0, Math.min(1, (p.endTick - tick) / (p.endTick - p.startTick)))
      const inset = 3 + (1 - left) * (s / 2 - 8)
      ctx.strokeStyle = '#ffd56a'
      ctx.lineWidth = 3
      ctx.strokeRect(x + inset, y + inset, s - inset * 2, s - inset * 2)
    }
  }
  for (const p of state.players) {
    if (!p.alive) continue
    const px = p.x * SCALE
    const py = p.y * SCALE
    ctx.beginPath()
    ctx.arc(px, py, 13, 0, Math.PI * 2)
    ctx.fillStyle = SEAT_COLORS[(p.seat - 1) % SEAT_COLORS.length]!
    ctx.fill()
    if (p.self) {
      ctx.lineWidth = 3
      ctx.strokeStyle = '#f4f7ff'
      ctx.setLineDash([4, 3])
      ctx.stroke()
      ctx.setLineDash([])
    }
    // 판정 기준인 중심점
    ctx.fillStyle = '#10192f'
    ctx.fillRect(px - 1.5, py - 1.5, 3, 3)
    ctx.font = 'bold 11px system-ui'
    ctx.textAlign = 'center'
    ctx.fillText(p.self ? '나' : String(p.seat), px, py - 16)
  }
  if (extra.showServer && state.serverSelf) {
    ctx.beginPath()
    ctx.arc(state.serverSelf.x * SCALE, state.serverSelf.y * SCALE, 13, 0, Math.PI * 2)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 1.5
    ctx.stroke()
  }
}

/** 봇: 서 있는 칸이 경고 중이면 가장 가까운 안전한 칸의 중앙으로 간다. */
function bot(state: RenderState<TilesView>, seat: number): number {
  const me = state.players.find((p) => p.seat === seat)
  const cells = state.view?.pattern?.cells ?? []
  if (!me) return 0
  const cellAt = (x: number, y: number) => Math.floor(y / TILE_CELL) * TILE_COLS + Math.floor(x / TILE_CELL)
  if (!cells.includes(cellAt(me.x, me.y))) return 0
  let best: { x: number; y: number; d: number } | null = null
  for (let c = 0; c < TILE_COLS * TILE_COLS; c++) {
    if (cells.includes(c)) continue
    const x = (c % TILE_COLS) * TILE_CELL + TILE_CELL / 2
    const y = Math.floor(c / TILE_COLS) * TILE_CELL + TILE_CELL / 2
    const d = Math.hypot(x - me.x, y - me.y)
    if (!best || d < best.d) best = { x, y, d }
  }
  if (!best) return 0
  let dir = 0
  if (best.x - me.x > 6) dir |= DIR_RIGHT
  if (best.x - me.x < -6) dir |= DIR_LEFT
  if (best.y - me.y > 6) dir |= DIR_DOWN
  if (best.y - me.y < -6) dir |= DIR_UP
  return dir
}

/** 화면 방식은 라운드가 바뀌어도 유지한다. 시험장에서는 여러 패널이 한꺼번에 3D가 되지 않게 2D로 시작한다. */
let preferredView: '2d' | '3d' | null = null
const defaultView = (): '2d' | '3d' => preferredView ?? (location.pathname.startsWith('/dev') ? '2d' : '3d')

export function TilesPlay(props: GamePlayProps) {
  const [mode, setMode] = useState<'2d' | '3d'>(defaultView)
  const [note, setNote] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const canvas3d = useRef<HTMLCanvasElement | null>(null)
  const three = useRef<Tiles3D | null>(null)
  // 3D가 준비되기 전이나 실패했을 때는 2D로 그린다. 어느 쪽이든 같은 상태를 받아 그리기만 한다.
  const drawAny = (ctx: CanvasRenderingContext2D, state: RenderState<TilesView>, extra: { showServer: boolean }) => {
    if (three.current) three.current.render(state, extra)
    else draw(ctx, state, extra)
  }
  const game = useMoveGame<TilesView>(props, { bounds: TILE_BOUNDS, width: SIZE, height: SIZE, draw: drawAny, bot })

  useEffect(() => {
    if (mode !== '3d') return
    let cancelled = false
    // three.js는 3D를 켤 때만 내려받는다.
    import('./tiles3d')
      .then((m) => {
        if (cancelled || !canvas3d.current) return
        three.current = m.createTiles3D(canvas3d.current)
        setReady(true)
      })
      .catch(() => {
        if (cancelled) return
        setNote('이 브라우저에서는 3D 화면을 열 수 없어 2D로 보여 드려요.')
        setMode('2d')
      })
    return () => {
      cancelled = true
      three.current?.dispose()
      three.current = null
      setReady(false)
    }
  }, [mode])
  const choose = (next: '2d' | '3d') => {
    preferredView = next
    setNote(null)
    setMode(next)
  }
  const show3d = mode === '3d' && ready
  return (
    <div className="move-game">
      <canvas ref={game.canvasRef} width={SIZE} height={SIZE} className="board" data-testid="tiles-canvas" hidden={show3d} />
      {mode === '3d' && <canvas ref={canvas3d} className="board" data-testid="tiles-canvas-3d" hidden={!ready} />}
      {!props.participating && <p className="muted">이번 라운드는 관전 중이에요</p>}
      <div className="move-toggles">
        <span>화면:</span>
        <label className="check">
          <input type="radio" data-testid="view-2d" checked={mode === '2d'} onChange={() => choose('2d')} /> 2D
        </label>
        <label className="check" title="그리는 방식만 바뀌고 판정과 동기화는 그대로예요">
          <input type="radio" data-testid="view-3d" checked={mode === '3d'} onChange={() => choose('3d')} /> 3D
        </label>
        {note && <span className="muted">{note}</span>}
      </div>
      {game.controls}
    </div>
  )
}
