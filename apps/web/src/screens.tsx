import type { ClientRoom, RoundResultView, SeatView } from '@sync-party/protocol'
import { useEffect, useState } from 'react'
import { gameUi } from './games/registry'
import { useGameKey, useKeyHint } from './input'
import type { GameConnection, Snapshot } from './net/connection'

export type RoomProps = { connection: GameConnection; snap: Snapshot; cr: ClientRoom }

/** 방 안의 화면. 단계에 따라 바뀐다. 일반 화면과 /dev의 참가자 패널이 같이 쓴다. */
export function RoomScreen(props: RoomProps) {
  switch (props.cr.room.phase) {
    case 'LOBBY':
      return <Lobby {...props} />
    case 'INTRO':
      return <Intro {...props} />
    case 'COUNTDOWN':
    case 'PLAY':
      return <Play {...props} />
    case 'ROUND_RESULT':
      return <RoundResult {...props} />
    case 'FINAL':
      return <Final {...props} />
    default:
      return null
  }
}

function seatName(seats: SeatView[], seat: number): string {
  return seats.find((s) => s.seat === seat)?.nickname ?? `좌석 ${seat}`
}

// S02 대기실
function Lobby({ connection, snap, cr }: RoomProps) {
  const { room, you } = cr
  const me = room.seats.find((s) => s.seat === you.seat)
  const isHost = room.hostSeat === you.seat
  const slots = Array.from({ length: 8 }, (_, i) => room.seats.find((s) => s.seat === i + 1) ?? null)

  return (
    <section className="card">
      <h2>대기실</h2>
      <ul className="seats">
        {slots.map((s, i) => (
          <li key={i} className={s ? (s.ready ? 'seat ready' : 'seat') : 'seat empty'} data-testid={`seat-${i + 1}`}>
            <span className="seat-no">{i + 1}</span>
            {s ? (
              <>
                <span className="seat-name">
                  {s.nickname}
                  {s.seat === room.hostSeat && ' ★'}
                  {s.seat === you.seat && ' (나)'}
                </span>
                <span className="seat-state">{s.ready ? '준비 완료' : '대기 중'}</span>
              </>
            ) : (
              <span className="seat-name muted">빈 자리</span>
            )}
          </li>
        ))}
      </ul>
      <div className="actions">
        <button data-testid="ready" className="primary" onClick={() => connection.send('room.ready', { ready: !me?.ready })}>
          {me?.ready ? '준비 취소' : '준비'}
        </button>
        {isHost && (
          <button data-testid="start" onClick={() => connection.send('match.start')}>
            시작
          </button>
        )}
        <button className="ghost" onClick={() => connection.leaveRoom()}>
          나가기
        </button>
      </div>
      {snap.lastError && (
        <p className="notice" data-testid="lobby-error">
          {snap.lastError.message ?? snap.lastError.code}
        </p>
      )}
    </section>
  )
}

/** 서버 시각 target까지 남은 ms. 프레임마다 다시 계산한다. */
export function useRemaining(connection: GameConnection, targetMs: number | null): number | null {
  const [, tick] = useState(0)
  useEffect(() => {
    if (targetMs === null) return
    let raf = 0
    const loop = () => {
      tick((n) => (n + 1) % 1_000_000)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [targetMs])
  const now = connection.serverNow()
  return targetMs === null || now === null ? null : targetMs - now
}

// S03 게임 안내
function Intro({ connection, cr }: RoomProps) {
  const round = cr.room.round!
  const ui = gameUi(round.gameId)
  const acked = round.acked.includes(cr.you.seat)
  const inRoster = cr.room.match!.roster.includes(cr.you.seat)
  const hint = useKeyHint()
  const ack = () => connection.send('intro.ack', {}, { roundId: round.roundId })
  useGameKey(inRoster && !acked, ack)

  return (
    <section className="card center">
      <p className="eyebrow">
        라운드 {round.index + 1} / {cr.room.match!.gameOrder.length}
      </p>
      <h2>{ui?.title ?? round.gameId}</h2>
      <p>{ui?.intro(hint)}</p>
      <p className="big" data-testid="intro-state">
        {acked ? '확인했어요. 다른 사람을 기다리는 중…' : `${hint}를 눌러 연습해 보세요`}
      </p>
      {inRoster && !acked && (
        <button className="primary" data-testid="ack" onClick={ack}>
          확인
        </button>
      )}
      <p className="muted">
        확인 {round.acked.length} / {cr.room.match!.roster.length}
      </p>
    </section>
  )
}

// S04 플레이 (카운트다운 포함). 게임별 화면은 등록표에서 가져온다.
function Play({ connection, snap, cr }: RoomProps) {
  const { room, you } = cr
  const round = room.round!
  const ui = gameUi(round.gameId)
  const pressedList = (round.game as { pressed?: number[] } | null)?.pressed
  const pressed = pressedList ?? []
  const participating = round.participants?.includes(you.seat) ?? false
  const untilStart = useRemaining(connection, round.startAtMs)
  const untilDeadline = useRemaining(connection, round.deadlineAtMs)
  const live = room.phase === 'PLAY'

  return (
    <section className="card center">
      <p className="eyebrow">
        라운드 {round.index + 1} · 참가 {round.participants?.length ?? 0}명
      </p>
      {!live ? (
        <p className="huge" data-testid="countdown">
          {untilStart === null ? '…' : Math.max(1, Math.ceil(untilStart / 1000))}
        </p>
      ) : ui?.Play ? (
        <ui.Play connection={connection} snap={snap} cr={cr} participating={participating} />
      ) : (
        <p className="big">이 게임의 화면이 아직 없어요</p>
      )}
      {live && untilDeadline !== null && <p className="muted">남은 시간 {Math.max(0, untilDeadline / 1000).toFixed(1)}초</p>}
      <ul className="chips" hidden={!pressedList}>
        {(round.participants ?? []).map((seat) => (
          <li key={seat} className={pressed.includes(seat) ? 'chip done' : 'chip'}>
            {seat}. {seatName(room.seats, seat)} {pressed.includes(seat) ? '✓' : '…'}
          </li>
        ))}
      </ul>
    </section>
  )
}

const REASONS: Record<string, string> = {
  OK: '',
  NO_INPUT: '입력 없음',
  VOID: '무효',
  NOT_PARTICIPATING: '불참',
  TOO_FEW_VALID: '기록 미달',
}

function ScoreTable({ cr, highlight }: { cr: ClientRoom; highlight?: RoundResultView }) {
  const match = cr.room.match!
  return (
    <table className="scores" data-testid="score-table">
      <thead>
        <tr>
          <th>좌석</th>
          <th>이름</th>
          {match.results.map((r) => (
            <th key={r.roundId}>R{r.index + 1}</th>
          ))}
          <th>합계</th>
        </tr>
      </thead>
      <tbody>
        {/* 표시 순서는 좌석 번호로 고정한다. 승패에는 쓰지 않는다. */}
        {match.roster.map((seat) => (
          <tr key={seat} className={seat === cr.you.seat ? 'me' : ''}>
            <td>{seat}</td>
            <td>{seatName(cr.room.seats, seat)}</td>
            {match.results.map((r) => {
              const p = r.placements.find((x) => x.seat === seat)
              return (
                <td key={r.roundId} className={r === highlight ? 'hl' : ''}>
                  {r.points[seat] ?? 0}
                  {p && p.rank === null && <small> {REASONS[p.reason] ?? p.reason}</small>}
                </td>
              )
            })}
            <td data-testid={`total-${seat}`}>
              <strong>{match.totals[seat] ?? 0}</strong>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// S06 중간 결과
function RoundResult({ connection, cr }: RoomProps) {
  const match = cr.room.match!
  const result = match.results.at(-1)
  const remaining = useRemaining(connection, cr.room.phaseEndsAtMs)
  if (!result) return null
  const ui = gameUi(result.gameId)
  return (
    <section className="card">
      <p className="eyebrow">
        라운드 {result.index + 1} 결과{result.voided && ' · 무효 (참가자 부족)'}
      </p>
      <ol className="ranking">
        {[...result.placements]
          .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || a.seat - b.seat)
          .map((p) => (
            <li key={p.seat}>
              <span className="rank">{p.rank === null ? '–' : `${p.rank}위`}</span>
              <span>{seatName(cr.room.seats, p.seat)}</span>
              <span className="muted">
                {p.rank === null ? (REASONS[p.reason] ?? p.reason) : (ui?.record?.(result.detail, p.seat) ?? '')}
              </span>
              <span className="pts">+{result.points[p.seat] ?? 0}</span>
            </li>
          ))}
      </ol>
      {ui?.ResultExtra && <ui.ResultExtra cr={cr} detail={result.detail} />}
      <ScoreTable cr={cr} highlight={result} />
      {remaining !== null && <p className="muted">다음까지 {Math.max(0, Math.ceil(remaining / 1000))}초</p>}
    </section>
  )
}

// S07 최종 결과
function Final({ connection, cr }: RoomProps) {
  const match = cr.room.match!
  const best = Math.max(...Object.values(match.totals))
  const winners = match.aborted || best <= 0 ? [] : match.roster.filter((s) => match.totals[s] === best)
  const isHost = cr.room.hostSeat === cr.you.seat
  return (
    <section className="card">
      <p className="eyebrow">최종 결과</p>
      <h2 data-testid="final-title">
        {match.aborted
          ? '경기가 중단됐어요 (점수는 참고용)'
          : winners.length === 0
            ? '우승자 없음'
            : `${winners.length > 1 ? '공동 우승' : '우승'} · ${winners.map((s) => seatName(cr.room.seats, s)).join(', ')}`}
      </h2>
      {match.results.map((r) => {
        const Extra = gameUi(r.gameId)?.ResultExtra
        return Extra ? <Extra key={r.roundId} cr={cr} detail={r.detail} /> : null
      })}
      <ScoreTable cr={cr} />
      <div className="actions">
        {isHost ? (
          <button data-testid="return" className="primary" onClick={() => connection.send('match.return')}>
            대기실로 돌아가기
          </button>
        ) : (
          <p className="muted">방장이 대기실로 돌아가기를 누르면 재경기를 준비해요.</p>
        )}
        <button className="ghost" onClick={() => connection.leaveRoom()}>
          나가기
        </button>
      </div>
    </section>
  )
}
