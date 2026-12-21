import { STARFALL_BOUNDS, type StarfallView } from '@sync-party/games'
import {
  DIR_LEFT,
  DIR_RIGHT,
  STAR_H,
  STAR_PLAYER_RADIUS,
  STAR_RADIUS,
  STAR_W,
  activeStars,
  starChecksum,
  upcomingStarXs,
  type Star,
} from '@sync-party/sim'
import { useRef, useState } from 'react'
import type { MoveClient, RenderState } from '../net/moveClient'
import type { GamePlayProps } from './registry'
import { SEAT_COLORS, useMoveGame } from './useMoveGame'

type Local = {
  /** 시험용: 로컬 시드를 일부러 어긋나게 한다 */
  corrupt: boolean
  checks: number
  mismatches: number
  consecutive: number
  lastCheckedTick: number
  fellBack: boolean
  stars: Star[]
  warn: number[]
  source: 'A' | 'C'
}

function starPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath()
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2
    const rr = i % 2 === 0 ? r : r * 0.45
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
  }
  ctx.closePath()
}

export function StarfallPlay(props: GamePlayProps) {
  const { connection } = props
  const local = useRef<Local>({ corrupt: false, checks: 0, mismatches: 0, consecutive: 0, lastCheckedTick: -1, fellBack: false, stars: [], warn: [], source: 'C' })
  const [, bump] = useState(0)
  const [mode, setModeState] = useState<'A' | 'C'>('C')

  const setMode = (next: 'A' | 'C') => {
    setModeState(next)
    connection.sendGameInput({ kind: 'mode', mode: next })
  }

  const onFrame = (state: RenderState<StarfallView>, _client: MoveClient<StarfallView>) => {
    const view = state.view
    const l = local.current
    if (!view) return
    const seed = l.corrupt ? (view.seed ^ 1) >>> 0 || 1 : view.seed
    if (view.mode === 'A' && view.stars) {
      // 좌표형: 받은 좌표를 그대로 그린다(스냅샷 주기인 20Hz로만 갱신된다).
      l.source = 'A'
      l.stars = view.stars.map(([id, x, y]) => ({ id, x, y }))
      l.warn = view.warn ?? []
    } else {
      // 시드형: 추정 서버 틱의 별을 직접 재생성한다.
      const tick = Math.max(0, Math.floor(state.serverTick ?? view.tick))
      l.source = 'C'
      l.stars = activeStars(seed, tick)
      l.warn = upcomingStarXs(seed, tick)
      // 검증값은 그 값이 계산된 틱의 목록과 비교한다. 현재 틱과 비교하지 않는다.
      if (view.check && view.check.tick !== l.lastCheckedTick) {
        l.lastCheckedTick = view.check.tick
        l.checks++
        if (starChecksum(activeStars(seed, view.check.tick)) === view.check.sum) {
          l.consecutive = 0
        } else {
          l.mismatches++
          l.consecutive++
          // 다음 검증에서도 틀리면 이 사용자만 좌표형으로 바꾼다.
          if (l.consecutive >= 2 && !l.fellBack) {
            l.fellBack = true
            setMode('A')
          }
        }
        bump((n) => n + 1)
      }
    }
  }

  const draw = (ctx: CanvasRenderingContext2D, state: RenderState<StarfallView>, extra: { showServer: boolean }) => {
    const l = local.current
    ctx.clearRect(0, 0, STAR_W, STAR_H)
    ctx.fillStyle = '#0c1326'
    ctx.fillRect(0, 0, STAR_W, STAR_H)
    // 경고선: 곧 별이 생기는 차선
    ctx.fillStyle = 'rgba(255, 213, 106, 0.55)'
    for (const x of l.warn) ctx.fillRect(x - 12, 0, 24, 6)
    ctx.fillStyle = '#ff746d'
    for (const s of l.stars) {
      starPath(ctx, s.x, s.y, STAR_RADIUS + 4)
      ctx.fill()
    }
    const tick = state.serverTick ?? 0
    const invincible = state.view ? tick <= state.view.invincibleUntilTick : false
    for (const p of state.players) {
      if (!p.alive) continue
      ctx.beginPath()
      ctx.arc(p.x, p.y, STAR_PLAYER_RADIUS, 0, Math.PI * 2)
      ctx.fillStyle = SEAT_COLORS[(p.seat - 1) % SEAT_COLORS.length]!
      ctx.globalAlpha = invincible ? 0.5 : 1
      ctx.fill()
      ctx.globalAlpha = 1
      if (p.self) {
        ctx.lineWidth = 2.5
        ctx.strokeStyle = '#f4f7ff'
        ctx.stroke()
      }
      ctx.font = 'bold 12px system-ui'
      ctx.textAlign = 'center'
      ctx.fillStyle = '#f4f7ff'
      ctx.fillText(p.self ? '나' : String(p.seat), p.x, p.y - 15)
    }
    for (const hit of state.view?.eliminated ?? []) {
      if (tick - hit.tick > 60) continue
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.strokeRect(hit.x - 12, hit.y - 12, 24, 24)
    }
    if (extra.showServer && state.serverSelf) {
      ctx.beginPath()
      ctx.arc(state.serverSelf.x, state.serverSelf.y, STAR_PLAYER_RADIUS, 0, Math.PI * 2)
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1
      ctx.stroke()
    }
  }

  /** 봇: 머리 위로 다가오는 별이 있으면 더 한산한 쪽으로 비킨다. */
  const bot = (state: RenderState<StarfallView>, seat: number): number => {
    const me = state.players.find((p) => p.seat === seat)
    if (!me) return 0
    const danger = (x: number) =>
      local.current.stars.filter((s) => s.y < me.y + 14 && s.y > me.y - 170 && Math.abs(s.x - x) < 30).length
    if (danger(me.x) === 0) return 0
    const left = me.x > 40 ? danger(me.x - 60) : 99
    const right = me.x < STAR_W - 40 ? danger(me.x + 60) : 99
    return left <= right ? DIR_LEFT : DIR_RIGHT
  }

  const game = useMoveGame<StarfallView>(props, { bounds: STARFALL_BOUNDS, width: STAR_W, height: STAR_H, draw, bot, onFrame })
  const l = local.current
  const snap = props.snap.traffic.byType['state.snapshot']
  return (
    <div className="move-game">
      <canvas ref={game.canvasRef} width={STAR_W} height={STAR_H} className="board wide" data-testid="starfall-canvas" />
      {!props.participating && <p className="muted">이번 라운드는 관전 중이에요</p>}
      <div className="move-toggles">
        <span>별 전송:</span>
        <label className="check">
          <input type="radio" data-testid="mode-A" checked={mode === 'A'} onChange={() => setMode('A')} /> A 좌표형
        </label>
        <label className="check">
          <input type="radio" data-testid="mode-C" checked={mode === 'C'} onChange={() => setMode('C')} /> C 시드형
        </label>
        <label className="check" title="로컬 시드를 일부러 틀리게 해서 검증과 좌표형 전환을 본다">
          <input
            type="checkbox"
            data-testid="opt-corrupt"
            onChange={(e) => {
              local.current.corrupt = e.target.checked
            }}
          />{' '}
          시드 어긋내기 (시험)
        </label>
      </div>
      <dl className="facts move-metrics">
        <dt>스냅샷 수신</dt>
        <dd data-testid="snapshot-bytes">
          {snap ? `${snap.count}건 · ${snap.bytes.toLocaleString()}B · 건당 ${Math.round(snap.bytes / snap.count)}B` : '–'}
        </dd>
        <dt>시드 검증 일치 / 불일치</dt>
        <dd data-testid="star-checks">
          {l.checks - l.mismatches} / {l.mismatches}
          {l.fellBack && ' · 좌표형으로 전환됨'}
        </dd>
      </dl>
      {game.controls}
    </div>
  )
}
