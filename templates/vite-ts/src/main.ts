import StarwardGame from '@starward/game-sdk'
import type { StarwardHostContext } from '@starward/game-sdk'

const root = document.documentElement
const status = document.querySelector<HTMLParagraphElement>('#status')!
const pass = document.querySelector<HTMLButtonElement>('#pass')!
const fail = document.querySelector<HTMLButtonElement>('#fail')!
let message = '正在连接宿主…'
let busy = false
let startedAt = performance.now()

function render() {
  const seconds = Math.ceil(StarwardGame.getRemainingCooldownMs() / 1000)
  const locked = StarwardGame.isLocked()
  const text = locked ? '本轮已锁定，请退出。' : seconds ? `请等待 ${seconds} 秒。` : message
  if (status.textContent !== text) status.textContent = text
  pass.disabled = fail.disabled = busy || !StarwardGame.getContext() || locked || seconds > 0
}

function applyContext(context: StarwardHostContext) {
  root.dataset.theme = context.theme
  root.dataset.reducedMotion = String(context.reducedMotion)
  root.dataset.muted = String(context.muted)
  root.dataset.mode = context.mode
  for (const [side, value] of Object.entries(context.safeArea)) root.style.setProperty(`--safe-${side}`, `${value}px`)
}

async function submit(passed: boolean) {
  busy = true
  render()
  try {
    const ack = await StarwardGame.submit({ outcome: passed ? 'passed' : 'failed', score: passed ? 300 : 0, durationMs: Math.round(performance.now() - startedAt) })
    message = ack.result === 'correct' || ack.result === 'already_completed' ? '宿主已确认通关。' : '本轮未通过。'
    startedAt = performance.now()
  } catch {
    message = '提交未完成，请重试。'
  } finally {
    busy = false
    render()
  }
}

StarwardGame.onContextChange(applyContext)
StarwardGame.onStateChange(render)
const context = await StarwardGame.ready({ capabilities: { inGameCooldown: true, inGameRetry: true } })
applyContext(context)
startedAt = performance.now()
message = '已连接，可以试交一次游戏结果。'
render()
setInterval(render, 200)
pass.addEventListener('click', () => void submit(true))
fail.addEventListener('click', () => void submit(false))
document.querySelector('#exit')!.addEventListener('click', () => StarwardGame.exit('user_cancel'))
