import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { DevPage } from './dev/DevPage'
import { GameConnection, defaultWsUrl } from './net/connection'
import './styles.css'

// /dev 는 게임 시스템 시험장. 그 밖의 경로는 일반 게임 화면이다.
const isDev = /^\/dev(\/|$)/.test(location.pathname)

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isDev ? <DevPage /> : <App connection={new GameConnection(defaultWsUrl())} />}</StrictMode>,
)
