import type { Bounds } from '@sync-party/sim'
import type { MoverView } from '@sync-party/games'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { MOVE_KEY_LABEL, createMoveInput, useMoveKeys } from '../input'
import { MoveClient, percentile, type MoveMetrics, type RenderState } from '../net/moveClient'
import type { GamePlayProps } from './registry'

type BaseView = { tick: number; players: MoverView[]; ack: number }

export type MoveGameOptions<V extends BaseView> = {
  bounds: Bounds
  width: number
  height: number
  /** 프레임마다 화면을 그린다. 판정과 무관한 표현만 한다. */
  draw: (ctx: CanvasRenderingContext2D, state: RenderState<V>, extra: { showServer: boolean }) => void
  /** 봇이 켜져 있을 때 이번 프레임의 방향 */
  bot?: (state: RenderState<V>, seat: number) => number
  /** 스냅샷을 받은 프레임마다 불린다(검증 등) */
  onFrame?: (state: RenderState<V>, client: MoveClient<V>) => void
}

export type MoveGame<V extends BaseView> = {
  canvasRef: RefObject<HTMLCanvasElement | null>
  client: RefObject<MoveClient<V> | null>
  /** 0.5초마다 갱신되는 측정값 */
  metrics: MoveMetrics | null
  controls: React.ReactNode
}

/** 이동 게임 화면의 공통 부분: 입력, 고정 스텝, 예측·보간 설정, 프레임 루프, 측정값 표시. */
export function useMoveGame<V extends BaseView>({ connection, cr, participating }: GamePlayProps, opts: MoveGameOptions<V>): MoveGame<V> {
  const round = cr.room.round!
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const client = useRef<MoveClient<V> | null>(null)
  const optsRef = useRef(opts)
  optsRef.current = opts
  const keys = useMoveKeys()
  const [predict, setPredict] = useState(true)
  const [interpolate, setInterpolate] = useState(true)
  const [bot, setBot] = useState(false)
  const [showServer, setShowServer] = useState(false)
  const flags = useRef({ bot, showServer })
  flags.current = { bot, showServer }
  const [metrics, setMetrics] = useState<MoveMetrics | null>(null)

  useEffect(() => {
    const mc = client.current
    if (!mc) return
    // 설정이 바뀌면 이전 설정의 측정값과 섞이지 않게 새로 잰다.
    if (mc.settings.predict !== predict) {
      mc.metrics.firstMoveMs.length = 0
      mc.metrics.corrections.length = 0
      mc.metrics.snaps = 0
    }
    mc.settings = { predict, interpolate }
  }, [predict, interpolate])

  useEffect(() => {
    const mc = new MoveClient<V>(connection, {
      roundId: round.roundId,
      startAtMs: round.startAtMs!,
      seat: cr.you.seat,
      bounds: optsRef.current.bounds,
      participating,
    })
    mc.settings = { predict, interpolate }
    client.current = mc
    const input = createMoveInput(keys)
    let raf = 0
    let lastMetricsAt = 0
    const frame = () => {
      const now = performance.now()
      const state = mc.render(now)
      const o = optsRef.current
      // 봇이 가만히 있는 동안에는 키 입력을 그대로 받는다.
      const botDir = flags.current.bot && o.bot ? o.bot(state, cr.you.seat) : 0
      mc.update(now, botDir || input.dir(), botDir ? now : input.lastPressAtMs())
      o.onFrame?.(state, mc)
      const ctx = canvasRef.current?.getContext('2d')
      if (ctx) o.draw(ctx, state, { showServer: flags.current.showServer })
      if (now - lastMetricsAt > 500) {
        lastMetricsAt = now
        setMetrics({ ...mc.metrics, firstMoveMs: [...mc.metrics.firstMoveMs], corrections: [...mc.metrics.corrections] })
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      input.dispose()
      mc.dispose()
      client.current = null
    }
    // 라운드가 바뀔 때만 새로 만든다. 설정 변경은 위의 효과가 반영한다.
  }, [connection, round.roundId, round.startAtMs, cr.you.seat, participating, keys])

  const fm = metrics?.firstMoveMs ?? []
  const co = metrics?.corrections ?? []
  const ms = (v: number | null) => (v === null ? '–' : `${v.toFixed(0)}ms`)
  const controls = (
    <div className="move-tools">
      <div className="move-toggles">
        <label className="check" title="끄면 서버가 확정한 위치만 그린다 (F0)">
          <input type="checkbox" data-testid="opt-predict" checked={predict} onChange={(e) => setPredict(e.target.checked)} /> 내 이동 예측
        </label>
        <label className="check" title="상대를 100ms 전의 두 위치 사이로 잇는다">
          <input type="checkbox" checked={interpolate} onChange={(e) => setInterpolate(e.target.checked)} /> 상대 보간
        </label>
        <label className="check" title="서버가 확정한 내 위치를 흰 실선으로 함께 그린다">
          <input type="checkbox" checked={showServer} onChange={(e) => setShowServer(e.target.checked)} /> 서버 위치 표시
        </label>
        {opts.bot && (
          <label className="check">
            <input type="checkbox" data-testid="opt-bot" checked={bot} onChange={(e) => setBot(e.target.checked)} /> 봇
          </label>
        )}
        <span className="muted">{keys ? `이동: ${MOVE_KEY_LABEL[keys]}` : '키 없음 (봇만)'}</span>
      </div>
      <dl className="facts move-metrics" data-testid="move-metrics">
        <dt>첫 이동 반영 p50 / p95</dt>
        <dd data-testid="first-move">
          {ms(percentile(fm, 0.5))} / {ms(percentile(fm, 0.95))} · {fm.length}회
        </dd>
        <dt>위치 보정 횟수 · p95 · 즉시 보정</dt>
        <dd data-testid="corrections">
          {co.length}회 · {percentile(co, 0.95)?.toFixed(1) ?? '–'} · {metrics?.snaps ?? 0}회
        </dd>
        <dt>미승인 입력 · 받은 스냅샷</dt>
        <dd>
          {metrics?.unacked ?? 0} · {metrics?.snapshots ?? 0}
        </dd>
      </dl>
    </div>
  )
  return { canvasRef, client, metrics, controls }
}

export { SEAT_COLORS } from './seatColors'
