// /dev 시험장 확인: 한 탭의 가상 참가자 두 명으로 더미 게임을 돌리고 장애 주입을 써 본다.
// 사용법: 서버를 개발 모드로 띄운 뒤  node tools/e2e/dev-page.mjs [URL]
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = process.argv[2] ?? 'http://localhost:8787'
const outDir = join(dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
)
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(`${base}/dev`)
  await page.getByTestId('dev-game-dummy').click()
  const p1 = page.getByTestId('panel-1')
  const p2 = page.getByTestId('panel-2')
  const allSame = async () =>
    (await page.getByTestId('consistency').locator('li').evaluateAll((els) => els.map((e) => e.dataset.ok))).every((v) => v === 'true')

  // 방 만들기부터 PLAY까지 자동으로 진행된다.
  await p1.getByTestId('press').waitFor({ timeout: 15_000 })
  await p2.getByTestId('press').waitFor()
  await page.keyboard.press('2')
  await p1.getByText('✓').first().waitFor()
  await page.keyboard.press('1')
  await p1.getByTestId('final-title').waitFor({ timeout: 10_000 })
  await p2.getByTestId('final-title').waitFor()
  const totals = async (panel) => `${await panel.getByTestId('total-1').innerText()}:${await panel.getByTestId('total-2').innerText()}`
  check('숫자 키로 참가자별 입력, 먼저 누른 P2가 1위', (await totals(p1)) === '2:4', await totals(p1))
  check('두 패널이 같은 상태를 본다', await allSame())

  // 결과 메시지를 한 번 더 넣어도 점수는 그대로다.
  await p1.getByTestId('replay-1').click()
  const stats = await p1.getByTestId('stats-1').innerText()
  check('결과 다시 넣기: 중복으로 세고 점수는 그대로', stats.split(' / ')[1] === '1' && (await totals(p1)) === '2:4', `${stats} · ${await totals(p1)}`)

  // P2에 L3 지연을 주고, 다음 사건 하나를 버린 뒤 재경기한다.
  await page.getByTestId('latency-2').selectOption('L3')
  await page.waitForFunction(() => /^\d/.test(document.querySelector('[data-testid="rtt-2"]')?.textContent ?? ''), null, { timeout: 10_000 })
  const rtt = parseFloat(await p2.getByTestId('rtt-2').innerText())
  check('P2에 100/100ms 지연을 주면 RTT가 약 200ms로 잡힌다', rtt >= 195 && rtt <= 260, `${rtt}ms`)
  await p2.getByTestId('drop-2').click()
  await page.getByTestId('lab-rematch').click()
  await p1.getByTestId('press').waitFor({ timeout: 15_000 })
  await p2.getByTestId('press').waitFor()
  const stats2 = await p2.getByTestId('stats-2').innerText()
  check('사건 하나를 버리면 순번 공백을 감지하고 전체 상태로 복구한다', stats2.split(' / ')[2] === '1', stats2)
  await page.screenshot({ path: join(outDir, 'dev-play.png') })

  // 지연이 있는 P2가 먼저 눌러도 서버에는 P1 입력이 먼저 도착한다.
  await page.keyboard.press('2')
  await page.waitForTimeout(40)
  await page.keyboard.press('1')
  await p2.getByTestId('final-title').waitFor({ timeout: 10_000 })
  await p1.getByTestId('final-title').waitFor()
  check('수신 순서 판정: 40ms 늦게 누른 P1이 지연 100ms인 P2를 이긴다', (await totals(p2)) === '4:2', await totals(p2))
  await page.waitForTimeout(300)
  check('지연이 있어도 끝나면 두 패널이 다시 일치한다', await allSame())
  await page.screenshot({ path: join(outDir, 'dev-final.png'), fullPage: true })

  // ---- 번쩍! ----
  await page.goto(`${base}/dev/reaction`)
  const go = (panel) => panel.locator('[data-testid="signal"][data-stage="go"]')
  const compare = async (panel) => {
    const rows = await panel.getByTestId('reaction-compare').first().locator('tbody tr').evaluateAll((trs) =>
      trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())),
    )
    return Object.fromEntries(rows.map(([seat, ok, a, b, c]) => [seat, { ok, a, b, c }]))
  }
  for (let i = 0; i < 5; i++) {
    await p1.getByTestId('attempt-no').getByText(`시도 ${i + 1} /`).waitFor({ timeout: 15_000 })
    if (i === 0) {
      // 첫 시도: P1이 신호 전에 누른다.
      await p1.locator('[data-testid="signal"][data-stage="wait"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('1')
      await p1.getByTestId('my-record').getByText('성급한 입력').waitFor()
      await go(p2).waitFor({ timeout: 10_000 })
      await page.keyboard.press('2')
    } else {
      await go(p1).waitFor({ timeout: 10_000 })
      await page.keyboard.press('1')
      await page.keyboard.press('2')
    }
    await p1.getByTestId('attempt-result').waitFor({ timeout: 5_000 })
  }
  await p1.getByTestId('final-title').waitFor({ timeout: 10_000 })
  await p2.getByTestId('final-title').waitFor()
  let table = await compare(p1)
  check('번쩍!: 성급한 입력은 실패로 세고 다섯 시도를 끝낸다', table['1'].ok === '4/5' && table['2'].ok === '5/5', JSON.stringify(table))
  check('번쩍!: 두 패널이 같은 상태를 본다', await allSame())

  // P2에 상향 150 / 하향 10 지연을 준다. 정해진 반응시간으로 누르는 페이지 안 봇을 쓴다:
  // 각자 자기 화면에 신호가 뜬 뒤 P2는 180ms, P1은 220ms에 누른다. (Playwright로 바깥에서 누르면 수백 ms가 흔들린다.)
  await p2.locator('.latency input').nth(0).fill('150')
  await p2.locator('.latency input').nth(1).fill('10')
  await page.waitForFunction(() => /^1[5-9]\d/.test(document.querySelector('[data-testid="rtt-2"]')?.textContent ?? ''), null, { timeout: 10_000 })
  await page.evaluate((plan) => {
    const fired = new Set()
    const tick = () => {
      for (const [panel, key, delayMs] of plan) {
        const root = document.querySelector(`[data-testid="panel-${panel}"]`)
        const id = `${panel}:${root?.querySelector('[data-testid="attempt-no"]')?.textContent}`
        if (root?.querySelector('[data-testid="signal"][data-stage="go"]') && !fired.has(id)) {
          fired.add(id)
          setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { key })), delayMs)
        }
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [[2, '2', 180], [1, '1', 220]])
  await page.getByTestId('lab-rematch').click()
  await p1.getByTestId('attempt-no').waitFor({ timeout: 15_000 })
  await p1.getByTestId('final-title').waitFor({ timeout: 40_000 })
  await p2.getByTestId('final-title').waitFor()
  table = await compare(p1)
  const rankOf = (cell) => cell.split('·')[1]?.trim()
  check('번쩍!: 로컬 경과(C)로는 더 빨리 반응한 P2가 1위', rankOf(table['2'].c) === '1위', JSON.stringify(table))
  check('번쩍!: 수신 순서(A)로는 지연 때문에 P2가 2위로 뒤집힌다', rankOf(table['2'].a) === '2위', `A ${table['1'].a} / ${table['2'].a}`)
  console.log(`      B(편도 추정): ${table['1'].b} / ${table['2'].b}`)
  check('번쩍!: 공식 점수는 C를 따른다', (await totals(p1)) === '2:4', await totals(p1))
  await page.waitForTimeout(300)
  check('번쩍!: 끝나면 두 패널이 일치한다', await allSame())
  await page.screenshot({ path: join(outDir, 'dev-reaction-final.png'), fullPage: true })
} catch (err) {
  console.error(err)
  failures.push('exception')
} finally {
  await browser.close()
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
