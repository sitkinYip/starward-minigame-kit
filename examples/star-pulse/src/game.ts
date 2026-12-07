import StarwardGame from '@starward/game-sdk'
import type { StarwardHostContext, StarwardSubmitPayload } from '@starward/game-sdk'
import './style.css'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const points = [[20, 63], [30, 37], [49, 21], [69, 24], [83, 44], [73, 66], [55, 77], [37, 73]] as const
const rhythms = [[0, 1, 2, 3], [4, 5, 6, 7], [2, 7, 3, 6], [1, 5, 0, 4]] as const
const canvas = byId<HTMLCanvasElement>('sky')
const sky = canvas.getContext('2d')!
const start = byId<HTMLButtonElement>('start')
const exit = byId<HTMLButtonElement>('exit')
const status = byId('status')
const progress = byId<HTMLProgressElement>('progress')
const root = document.documentElement
const nodes = points.map(([x, y], index) => {
  const button = document.createElement('button')
  button.className = 'star'
  button.type = 'button'
  button.disabled = true
  button.style.left = `${x}%`
  button.style.top = `${y}%`
  button.setAttribute('aria-label', `星辰 ${index + 1}`)
  const label = document.createElement('span')
  label.textContent = String(index + 1)
  button.append(label)
  button.addEventListener('click', () => capture(index))
  byId('stars').append(button)
  return button
})

const bounded = (value: unknown, fallback: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(1, Math.round(value))) : fallback
function settings(config: Record<string, unknown>) {
  return {
    target: bounded(config.targetScore, 300, 10_000),
    duration: bounded(config.durationSec, 20, 300),
    answer: typeof config.secretCode === 'string' ? config.secretCode : 'STAR-PULSE-V1',
  }
}

let config = settings({})
let round = config
let negotiated = false
let inGameCooldown = true
let ready = false
let exitState: 'idle' | 'pending' | 'failed' | 'closed' = 'idle'
let muted = false
let audio: AudioContext | undefined
let master: GainNode | undefined
let phase: 'idle' | 'playing' | 'submitting' | 'finished' = 'idle'
let score = 0
let combo = 0
let bestCombo = 0
let hits = 0
let misses = 0
let active = -1
let caught = -1
let startedAt = 0
let beatUntil = 0
let finalPayload: StarwardSubmitPayload | undefined
let retry: StarwardSubmitPayload | undefined
let message = '正在连接宿主…'

function drawSky() {
  const { width, height } = canvas.getBoundingClientRect()
  if (!width || !height) return
  const ratio = Math.min(2, devicePixelRatio || 1)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  sky.setTransform(ratio, 0, 0, ratio, 0, 0)
  const colors = getComputedStyle(root)
  sky.fillStyle = colors.getPropertyValue('--muted').trim()
  for (let i = 1; i < 86; i += 1) {
    const x = ((i * 673 + 101) % 997) / 997 * width
    const y = ((i * 449 + 57) % 991) / 991 * height
    sky.globalAlpha = .18 + (i % 7) * .055
    sky.beginPath()
    sky.arc(x, y, i % 11 === 0 ? 1.25 : .65, 0, Math.PI * 2)
    sky.fill()
  }
  sky.globalAlpha = .5
  sky.strokeStyle = colors.getPropertyValue('--flare').trim()
  sky.setLineDash([2, 5])
  sky.beginPath()
  points.forEach(([x, y], index) => {
    const atX = x * width / 100
    const atY = y * height / 100
    if (index === 0) sky.moveTo(atX, atY)
    else sky.lineTo(atX, atY)
  })
  sky.closePath()
  sky.stroke()
  sky.globalAlpha = .23
  sky.setLineDash([])
  sky.beginPath()
  sky.ellipse(width * .49, height * .49, width * .41, height * .36, 0, 0, Math.PI * 2)
  sky.stroke()
}

function tone(pitch: number, length = .19) {
  if (muted || !audio || !master || audio.state !== 'running') return
  const now = audio.currentTime
  const oscillator = audio.createOscillator()
  const volume = audio.createGain()
  oscillator.type = 'sine'
  oscillator.frequency.setValueAtTime(pitch, now)
  volume.gain.setValueAtTime(.0001, now)
  volume.gain.exponentialRampToValueAtTime(.16, now + .018)
  volume.gain.exponentialRampToValueAtTime(.0001, now + length)
  oscillator.connect(volume).connect(master)
  oscillator.start(now)
  oscillator.stop(now + length)
}

function render(now = performance.now()) {
  const current = phase === 'idle' ? config : round
  const left = phase === 'playing' ? Math.max(0, current.duration - (now - startedAt) / 1000)
    : finalPayload ? Math.max(0, current.duration - (finalPayload.durationMs ?? 0) / 1000) : current.duration
  byId('score').textContent = String(score)
  byId('target').textContent = ` / ${current.target}`
  byId('timer').textContent = left.toFixed(1)
  byId('combo').textContent = String(combo)
  progress.max = current.target
  progress.value = score
  const cooling = StarwardGame.isCoolingDown()
  const locked = StarwardGame.isLocked()
  const seconds = Math.ceil(StarwardGame.getRemainingCooldownMs() / 1000)
  const closed = exitState === 'closed'
  exit.disabled = !ready || exitState === 'pending' || closed
  start.disabled = !ready || closed || phase === 'playing' || phase === 'submitting' || locked || cooling
  start.textContent = closed ? '已退出' : locked ? '已锁定' : cooling && inGameCooldown ? `冷却 ${seconds} 秒`
    : phase === 'submitting' ? '正在结算…' : retry ? '重新提交' : phase === 'finished' ? '再试一次' : '开始共鸣'
  const visible = closed ? '已退出游戏。' : exitState === 'failed' ? '退出请求未成功，请重试。'
    : locked ? '当前会话已锁定。请选择退出游戏。'
    : cooling && inGameCooldown ? '冷却结束后可以再试。' : message
  if (status.textContent !== visible) status.textContent = visible
  nodes.forEach((node, index) => {
    node.disabled = phase !== 'playing'
    node.classList.toggle('active', index === active)
    node.classList.toggle('caught', index === caught)
    const selected = String(index === active)
    if (node.getAttribute('aria-current') !== selected) node.setAttribute('aria-current', selected)
  })
}

function nextBeat(now: number) {
  const step = hits + misses
  const phrase = rhythms[Math.floor(step / 4) % rhythms.length]!
  active = phrase[step % phrase.length]!
  beatUntil = now + Math.max(640, 1270 - hits * 23)
}

function capture(index: number) {
  if (phase !== 'playing') return
  const now = performance.now()
  if (now - startedAt >= round.duration * 1000) { finish(false, now); return }
  if (now >= beatUntil || index !== active) {
    misses += 1
    combo = 0
    caught = -1
    tone(196, .12)
  } else {
    score += 25 + Math.min(combo * 3, 24)
    combo += 1
    hits += 1
    bestCombo = Math.max(bestCombo, combo)
    caught = index
    tone([440, 523, 587, 659, 784, 880, 988, 1047][index]!)
    if (score >= round.target) { finish(true, now); return }
  }
  nextBeat(now)
  render(now)
}

async function submit(payload: StarwardSubmitPayload) {
  phase = 'submitting'
  retry = undefined
  render()
  try {
    const ack = await StarwardGame.submit(payload)
    message = ack.result === 'correct' || ack.result === 'already_completed' ? '共鸣完成，宿主已确认。'
      : ack.hostWillClose ? '等待宿主显示冷却。' : ack.result === 'incorrect' ? '本轮未通过，可以再试。' : '宿主暂未接受本轮提交。'
    if (ack.result === 'rejected' && ack.reason === 'COOLING_DOWN') retry = payload
  } catch {
    message = '未收到结算，请重新提交本轮结果。'
    retry = payload
  } finally {
    phase = 'finished'
    render()
  }
}

function finish(passed: boolean, now: number) {
  active = -1
  finalPayload = {
    outcome: passed ? 'passed' : 'failed', score, answer: passed ? round.answer : undefined,
    summary: passed ? '已达成星轨共鸣' : '时间耗尽，未达到目标分',
    durationMs: Math.round(now - startedAt), stats: { hits, misses, bestCombo },
  }
  void submit(finalPayload)
}

function tick(now: number) {
  if (phase !== 'playing') return
  if (now - startedAt >= round.duration * 1000) { finish(false, now); return }
  if (now >= beatUntil) { misses += 1; combo = 0; caught = -1; nextBeat(now) }
  render(now)
  requestAnimationFrame(tick)
}

function requestGameExit() {
  if (exit.disabled) return
  exitState = 'pending'
  render()
  void StarwardGame.jsapi.ui.requestExit().then(({ outcome }) => {
    // 确认框由宿主处理，玩家继续挑战时保留当前回合。
    exitState = outcome === 'closed' ? 'closed' : 'idle'
    if (exitState === 'closed') {
      phase = 'finished'
      active = caught = -1
    }
  }).catch(() => {
    exitState = 'failed'
  }).finally(() => render())
}

function applyContext(context: StarwardHostContext) {
  config = settings(context.config)
  muted = context.muted
  if (master && audio) master.gain.setValueAtTime(muted ? 0 : 1, audio.currentTime)
  root.dataset.theme = context.theme
  root.dataset.reducedMotion = String(context.reducedMotion)
  for (const [side, value] of Object.entries(context.safeArea)) root.style.setProperty(`--safe-${side}`, `${value}px`)
  if (!negotiated) {
    negotiated = true
    inGameCooldown = context.config.inGameCooldown !== false
    const customExit = context.config.customExit !== false
    void StarwardGame.ready({ capabilities: { inGameCooldown, inGameRetry: true, customExit } })
    exit.hidden = !customExit
  }
  if (!ready) { ready = true; message = '点亮目标星辰，完成本轮共鸣。' }
  drawSky()
  render()
}

StarwardGame.onContextChange(applyContext)
StarwardGame.onStateChange(() => render())
const current = StarwardGame.getContext()
if (current) applyContext(current)
new ResizeObserver(drawSky).observe(canvas)
setInterval(() => { if (phase !== 'playing') render() }, 200)

start.addEventListener('click', () => {
  if (start.disabled) return
  if (retry) { void submit(retry); return }
  if (typeof AudioContext !== 'undefined') {
    audio ??= new AudioContext()
    if (!master) { master = audio.createGain(); master.connect(audio.destination) }
    master.gain.value = muted ? 0 : 1
    void audio.resume().catch(() => {})
  }
  round = config
  phase = 'playing'
  finalPayload = undefined
  score = combo = bestCombo = hits = misses = 0
  caught = -1
  startedAt = performance.now()
  nextBeat(startedAt)
  message = '捕获亮起的星辰。'
  StarwardGame.emitEvent('round_started', { targetScore: round.target, durationSec: round.duration })
  render(startedAt)
  requestAnimationFrame(tick)
})

document.addEventListener('keydown', (event) => {
  if (event.repeat || event.defaultPrevented) return
  if (event.key === 'Escape') {
    // 对话框内的 Escape 交给宿主处理。
    if (exit.disabled || event.composedPath().some((target) => target instanceof HTMLDialogElement && target.open)) return
    event.preventDefault()
    requestGameExit()
    return
  }
  if (phase !== 'playing' || !/^[1-8]$/.test(event.key)) return
  event.preventDefault()
  capture(Number(event.key) - 1)
})
exit.addEventListener('click', requestGameExit)
