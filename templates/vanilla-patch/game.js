const game = window.StarwardGame
const root = document.documentElement
const status = document.getElementById('status')
const light = document.getElementById('light')
let busy = false
let message = '正在连接宿主…'
let startedAt = performance.now()

function render() {
  const seconds = Math.ceil(game.getRemainingCooldownMs() / 1000)
  const text = game.isLocked() ? '本轮已锁定，请退出。' : seconds ? `请等待 ${seconds} 秒。` : message
  if (text !== status.textContent) status.textContent = text
  light.disabled = busy || !game.getContext() || game.isLocked() || seconds > 0
}

game.onContextChange((context) => {
  root.dataset.theme = context.theme
  root.dataset.muted = String(context.muted)
  root.dataset.reducedMotion = String(context.reducedMotion)
  for (const [side, value] of Object.entries(context.safeArea)) root.style.setProperty(`--safe-${side}`, `${value}px`)
})
game.onStateChange(render)
game.ready({ capabilities: { inGameCooldown: true } }).then(() => {
  startedAt = performance.now()
  message = '点亮星灯即可结算。'
  render()
  setInterval(render, 200)
})

light.addEventListener('click', async () => {
  busy = true
  render()
  try {
    const ack = await game.submit({ outcome: 'passed', score: 300, durationMs: Math.round(performance.now() - startedAt) })
    message = ack.result === 'correct' || ack.result === 'already_completed' ? '宿主已确认点亮星灯。' : '星灯暂未点亮。'
  } catch {
    message = '提交未完成，请重试。'
  } finally {
    busy = false
    render()
  }
})
document.getElementById('exit').addEventListener('click', () => game.exit('user_cancel'))
