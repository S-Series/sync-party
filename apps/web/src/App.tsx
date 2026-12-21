import { useState, useSyncExternalStore, type FormEvent } from 'react'
import type { GameConnection, Snapshot } from './net/connection'
import { RoomScreen, useRemaining } from './screens'

type Props = { connection: GameConnection }

export function App({ connection }: Props) {
  const snap = useSyncExternalStore(connection.subscribe, connection.getSnapshot)
  const room = snap.room

  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">Sync Party</span>
        {room && (
          <span className="room-code" data-testid="room-code">
            방 코드 <strong>{room.room.code}</strong>
          </span>
        )}
      </header>
      <main className="stage">
        {snap.closedReason && <p className="notice danger">{snap.closedReason}</p>}
        {!room ? <Home connection={connection} snap={snap} /> : <RoomScreen connection={connection} snap={snap} cr={room} />}
      </main>
      <DevPanel connection={connection} snap={snap} />
    </div>
  )
}

// ------------------------------------------------------------------ S01 첫 화면

function Home({ connection, snap }: { connection: GameConnection; snap: Snapshot }) {
  const [nickname, setNickname] = useState('')
  const [code, setCode] = useState('')
  const err = snap.lastError
  const nickError = err && ['BAD_NICKNAME', 'NICKNAME_TAKEN'].includes(err.code) ? err.message : null
  const codeError = err && err.forType === 'room.join' && !nickError ? (err.message ?? err.code) : null

  const join = (e: FormEvent) => {
    e.preventDefault()
    if (code.trim()) connection.send('room.join', { nickname, code })
    else connection.send('room.create', { nickname })
  }

  return (
    <form className="card home" onSubmit={join}>
      <h1>Sync Party</h1>
      <label>
        닉네임
        <input
          data-testid="nickname"
          value={nickname}
          maxLength={20}
          autoFocus
          placeholder="2~10자"
          onChange={(e) => setNickname(e.target.value)}
        />
      </label>
      {nickError && <p className="field-error">{nickError}</p>}
      <label>
        방 코드 <small>(비워 두면 새 방을 만들어요)</small>
        <input
          data-testid="code"
          value={code}
          maxLength={6}
          placeholder="예: K7M2QX"
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
      </label>
      {codeError && <p className="field-error">{codeError}</p>}
      <button data-testid="enter" className="primary" disabled={snap.status !== 'open'}>
        {code.trim() ? '참가하기' : '방 만들기'}
      </button>
      {snap.status !== 'open' && <p className="notice">서버에 연결하는 중이에요…</p>}
    </form>
  )
}

// ------------------------------------------------------------------ 개발용 측정값

function DevPanel({ connection, snap }: { connection: GameConnection; snap: Snapshot }) {
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).has('dev'))
  const room = snap.room?.room
  const remaining = useRemaining(connection, open ? (room?.round?.startAtMs ?? null) : null)
  if (!open) {
    return (
      <span className="dev-toggle">
        <button onClick={() => setOpen(true)}>측정값</button>
        <a href="/dev">/dev</a>
      </span>
    )
  }
  const clock = snap.clock
  return (
    <aside className="dev" data-testid="dev-panel">
      <button className="dev-close" onClick={() => setOpen(false)}>
        ×
      </button>
      <dl>
        <dt>연결</dt>
        <dd>{snap.status}</dd>
        <dt>RTT (중앙값)</dt>
        <dd>{clock ? `${clock.rttMs.toFixed(1)}ms · 표본 ${clock.samples}` : '동기화 중'}</dd>
        <dt>서버 오프셋</dt>
        <dd>{clock ? `${clock.offsetMs.toFixed(1)}ms` : '–'}</dd>
        <dt>단계 / rev</dt>
        <dd data-testid="dev-rev">{room ? `${room.phase} / ${room.rev}` : '–'}</dd>
        <dt>경기 · 라운드</dt>
        <dd>{room?.round?.roundId ?? room?.match?.matchId ?? '–'}</dd>
        <dt>서버 시작 시각</dt>
        <dd data-testid="dev-start-at">{room?.round?.startAtMs != null ? room.round.startAtMs.toFixed(3) : '–'}</dd>
        <dt>시작까지</dt>
        <dd>{remaining !== null ? `${remaining.toFixed(0)}ms` : '–'}</dd>
        <dt>사건 적용 / 중복 / 공백</dt>
        <dd>{snap.room ? `${snap.room.stats.applied} / ${snap.room.stats.duplicates} / ${snap.room.stats.gaps}` : '–'}</dd>
      </dl>
    </aside>
  )
}
