import {
  REACTION_READY_MS,
  type ReactionRecord,
  type ReactionSummary,
  type ReactionView,
} from '@sync-party/games'
import type { ClientRoom } from '@sync-party/protocol'
import { useEffect, useRef } from 'react'
import { useGameKey, useKeyHint } from '../input'
import type { GamePlayProps } from './registry'

const STATUS_TEXT: Record<ReactionRecord['status'], string> = {
  OK: '',
  EARLY: '성급한 입력',
  TIMEOUT: '시간 초과',
  TECH: '기술 실패',
}

export function recordText(r: ReactionRecord | undefined): string {
  if (!r) return '–'
  return r.status === 'OK' ? `${r.ms}ms${r.review ? ' (검토)' : ''}` : STATUS_TEXT[r.status]
}

/** 한 시도 동안 이 화면만 아는 값. 렌더와 무관하게 프레임 콜백과 키 처리에서 바로 읽고 쓴다. */
type Local = {
  /** 이 시도 동안 고정해서 쓰는 서버 오프셋. 표본이 모자라면 null */
  offsetMs: number | null
  /** 신호를 그리기 직전에 찍은 로컬 시각 */
  shownAtMs: number | null
  /** 신호 시각보다 얼마나 늦게 처음 그렸는지 */
  drawLateMs: number
  sent: boolean
}

export function ReactionPlay({ connection, cr, participating }: GamePlayProps) {
  const round = cr.room.round!
  const view = round.game as ReactionView
  const attempt = view.attempt
  const hint = useKeyHint()
  const shapeRef = useRef<HTMLDivElement>(null)
  const localRef = useRef<Local | null>(null)
  const startAtMs = round.startAtMs!
  const open = !!attempt && !attempt.closed

  useEffect(() => {
    if (!attempt || attempt.closed) return
    const local: Local = {
      offsetMs: connection.getSnapshot().clock?.offsetMs ?? null,
      shownAtMs: null,
      drawLateMs: 0,
      sent: false,
    }
    localRef.current = local
    if (local.offsetMs === null) {
      // 시계 표본이 모자라면 신호를 임의로 만들지 않고 이 시도의 오류를 알린다.
      if (participating) {
        local.sent = true
        connection.sendGameInput({ kind: 'tech', attempt: attempt.index })
      }
      return
    }
    const offsetMs = local.offsetMs
    let raf = 0
    const frame = () => {
      const rel = performance.now() + offsetMs - startAtMs
      const stage = rel < attempt.startMs + REACTION_READY_MS ? 'ready' : rel < attempt.signalMs ? 'wait' : 'go'
      const el = shapeRef.current
      if (el && el.dataset.stage !== stage) {
        if (stage === 'go' && local.shownAtMs === null) {
          local.drawLateMs = rel - attempt.signalMs
          // 도형을 바꾸기 직전의 로컬 시각이 이 시도의 기준점이다.
          local.shownAtMs = performance.now()
        }
        el.dataset.stage = stage
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
    // 시도가 바뀌거나 닫힐 때만 다시 건다.
  }, [attempt?.index, attempt?.closed, connection, participating, startAtMs])

  const press = () => {
    const pressedAtMs = performance.now()
    const local = localRef.current
    if (!attempt || attempt.closed || !local || local.sent || local.offsetMs === null) return
    const rel = pressedAtMs + local.offsetMs - startAtMs
    // 준비 구간의 입력은 세지 않는다. 손을 뗀 뒤의 첫 키다운만 기록한다.
    if (rel < attempt.startMs + REACTION_READY_MS) return
    local.sent = true
    if (local.shownAtMs === null) {
      connection.sendGameInput({ kind: 'early', attempt: attempt.index })
      return
    }
    connection.sendGameInput({
      kind: 'press',
      attempt: attempt.index,
      shownAtMs: local.shownAtMs,
      pressedAtMs,
      drawLateMs: local.drawLateMs,
      rttMs: connection.getSnapshot().clock?.rttMs ?? null,
    })
  }
  // 키 자동 반복은 useGameKey가 걸러 준다. 누른 채로 다음 시도에 들어가면 입력이 생기지 않는다.
  useGameKey(participating && open && !view.mine, press)

  if (!attempt) return <p className="big">결과를 정리하는 중…</p>
  const last = view.history.at(-1)

  return (
    <div className="reaction">
      <p className="muted" data-testid="attempt-no">
        시도 {attempt.index + 1} / {view.total}
      </p>
      {attempt.closed ? (
        <ul className="attempt-result" data-testid="attempt-result">
          {(round.participants ?? []).map((seat) => (
            <li key={seat} className={seat === cr.you.seat ? 'me' : ''}>
              {seat}. {recordText(last?.[seat])}
            </li>
          ))}
        </ul>
      ) : view.mine ? (
        <p className={view.mine.status === 'OK' ? 'huge ok' : 'big bad'} data-testid="my-record">
          {recordText(view.mine)}
        </p>
      ) : (
        <>
          <div className="signal" ref={shapeRef} data-stage="ready" data-testid="signal">
            <span className="s-ready">손을 떼세요</span>
            <span className="s-wait">기다려요</span>
            <span className="s-go">지금!</span>
          </div>
          {participating ? (
            <button className="primary" data-testid="press" onClick={press}>
              누르기 ({hint})
            </button>
          ) : (
            <p className="muted">이번 라운드는 관전 중이에요</p>
          )}
        </>
      )}
    </div>
  )
}

/** 결과 화면에 붙는 세 판정 비교표. 공식 순위는 C다. */
export function ReactionCompare({ cr, detail }: { cr: ClientRoom; detail: unknown }) {
  const view = detail as ReactionView | null
  const summary = view?.summary
  if (!summary) return null
  const cell = (row: ReactionSummary, m: 'A' | 'B' | 'C') =>
    row.rank[m] === null ? '–' : `${row.median[m]}ms · ${row.rank[m]}위`
  const flipped = summary.some((r) => r.rank.A !== r.rank.C || r.rank.B !== r.rank.C)
  return (
    <div className="compare" data-testid="reaction-compare">
      <p className="eyebrow">같은 입력, 세 가지 판정 {flipped && <span className="bad">· 순위가 달라진 방식이 있어요</span>}</p>
      <table className="scores">
        <thead>
          <tr>
            <th>좌석</th>
            <th>성공</th>
            <th title="서버 수신 시각 − 신호 시각">A 수신 순서</th>
            <th title="A − RTT ÷ 2">B 편도 추정</th>
            <th title="키다운 − 신호를 그린 시각 (공식 기록)">C 로컬 경과</th>
          </tr>
        </thead>
        <tbody>
          {summary.map((row) => (
            <tr key={row.seat} className={row.seat === cr.you.seat ? 'me' : ''}>
              <td>{row.seat}</td>
              <td>
                {row.successes}/{view?.total ?? 5}
              </td>
              <td className={row.rank.A !== row.rank.C ? 'bad' : ''}>{cell(row, 'A')}</td>
              <td className={row.rank.B !== row.rank.C ? 'bad' : ''}>{cell(row, 'B')}</td>
              <td>{cell(row, 'C')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
