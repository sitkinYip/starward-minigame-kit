import { CONNECT_MESSAGE_TYPE, PROTOCOL_VERSION, computeRemainingCooldownMs, parseBootMessage, parseGameMessage } from '@starward/minigame-protocol'
import type { HostToGameMessage, StarwardConnectMessage, StarwardGameCapabilities } from '@starward/minigame-protocol'
import { bindSimulationSettings, createSimulation, simulationSettingsHtml } from '@starward/game-sdk/simulator'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const screen = byId('screen')
const settings = byId<HTMLFormElement>('settings')
const urlField = byId<HTMLInputElement>('game-url')
const log = byId('log')
const connection = byId('connection')
const overlay = byId('overlay')
const overlayTitle = byId('overlay-title')
const overlayDetail = byId('overlay-detail')
const reopen = byId<HTMLButtonElement>('reopen')
const exit = byId<HTMLButtonElement>('exit')
const simulation = createSimulation()
const lines: string[] = []
type Session = {
  id: string; url: URL; frame: HTMLIFrameElement; ports: Set<MessagePort>; winner?: MessagePort
  capabilities: StarwardGameCapabilities; loaded: boolean; bootedSinceLoad: boolean; closing: boolean
}
let active: Session | undefined
let currentUrl: URL | undefined
let showingCooldown = false

function record(direction: string, message: object) {
  let summary: string
  try { summary = JSON.stringify(message).slice(0, 1300) } catch { summary = '消息载荷无法转为 JSON' }
  lines.push(`${new Date().toLocaleTimeString('zh-CN')} ${direction} ${summary}`)
  if (lines.length > 120) lines.shift()
  log.textContent = lines.join('\n')
  log.scrollTop = log.scrollHeight
}

function send(port: MessagePort, message: HostToGameMessage) {
  record('宿主 → 游戏', message)
  port.postMessage(message)
}

function broadcast(message: HostToGameMessage) {
  if (!active) return
  for (const port of active.ports) send(port, message)
}

function closePorts(session: Session) {
  for (const port of session.ports) port.close()
  session.ports.clear()
  session.winner = undefined
}

function refresh() {
  const state = simulation.getState()
  const seconds = Math.ceil(computeRemainingCooldownMs(state.cooldownUntil) / 1000)
  const stateLabel = state.locked ? '已锁定' : seconds ? `冷却 ${seconds} 秒` : '可游玩'
  const capabilities = active?.capabilities
  const labels = active?.winner ? ` · ${capabilities?.inGameCooldown ? '游戏内冷却' : '宿主兜底冷却'} · ${capabilities?.inGameRetry ? '支持游戏内重试' : '未声明游戏内重试'}` : ''
  byId('game-state').textContent = `${stateLabel} · 答错 ${state.wrongCount} 次${labels}`
  if (showingCooldown) {
    overlayDetail.textContent = seconds ? `${seconds} 秒后可返回游戏。` : '冷却结束，可以返回游戏。'
    reopen.disabled = seconds > 0
  }
}

function dismiss(title: string, detail: string, cooldown = false) {
  if (active) {
    closePorts(active)
    active.frame.remove()
    active = undefined
  }
  exit.hidden = true
  overlay.hidden = false
  overlayTitle.textContent = title
  overlayDetail.textContent = detail
  showingCooldown = cooldown
  reopen.hidden = !currentUrl
  reopen.disabled = false
  connection.textContent = '游戏已退场'
  refresh()
}

function connect(session: Session) {
  const target = session.frame.contentWindow
  if (active !== session || !target || session.winner) return
  const { port1, port2 } = new MessageChannel()
  const connectMessage: StarwardConnectMessage = { type: CONNECT_MESSAGE_TYPE, protocolVersion: PROTOCOL_VERSION, sessionId: session.id }
  const { id } = session
  session.ports.add(port1)
  port1.onmessage = (event: MessageEvent<unknown>) => {
    if (active !== session || session.id !== id || !session.ports.has(port1) || session.closing) return
    const message = parseGameMessage(event.data)
    if (!message) return
    if (!session.winner) {
      session.winner = port1
      for (const candidate of session.ports) {
        if (candidate !== port1) { candidate.close(); session.ports.delete(candidate) }
      }
      connection.textContent = '已连接游戏'
    }
    record('游戏 → 宿主', message)
    if (message.type === 'game:ready') session.capabilities = message.payload.capabilities
    if (message.type === 'game:exit') dismiss('已退出游戏', message.payload.message ?? '可以返回游戏或载入其他地址。')
    if (message.type === 'game:submit') {
      const data = simulation.submit(message.payload, session.capabilities, true)
      send(port1, { type: 'host:response', requestId: message.requestId, ok: true, data })
      send(port1, { type: 'host:stateUpdate', payload: simulation.getState() })
      if (data.hostWillClose) {
        session.closing = true
        const correct = data.result === 'correct' || data.result === 'already_completed'
        setTimeout(() => {
          if (active !== session) return
          if (correct) dismiss('星轨已点亮', '通关结算已确认。')
          else dismiss('等待星轨恢复', '', true)
        }, 120)
      }
    }
    refresh()
  }
  record('宿主 → 游戏', connectMessage)
  target.postMessage(connectMessage, session.url.origin, [port2])
  send(port1, { type: 'host:init', payload: simulation.context(id) })
}

const sessionId = () => crypto.getRandomValues(new Uint32Array(4)).join('-')

function loadGame(url: URL) {
  if (active) { closePorts(active); active.frame.remove() }
  const frame = document.createElement('iframe')
  frame.title = '小游戏'
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock')
  const session: Session = { id: sessionId(), url, frame, ports: new Set(), capabilities: {}, loaded: false, bootedSinceLoad: false, closing: false }
  active = session
  currentUrl = url
  showingCooldown = false
  overlay.hidden = true
  exit.hidden = false
  connection.textContent = '等待游戏握手'

  frame.addEventListener('load', () => {
    if (active !== session || session.closing) return
    if (!session.bootedSinceLoad) {
      if (session.loaded) {
        closePorts(session)
        session.id = sessionId()
        session.capabilities = {}
        connection.textContent = '等待游戏握手'
      }
      connect(session)
    }
    session.bootedSinceLoad = false
    session.loaded = true
  })
  frame.src = url.href
  screen.prepend(frame)
  refresh()
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const session = active
  if (!session || event.source !== session.frame.contentWindow || event.origin !== session.url.origin) return
  const boot = parseBootMessage(event.data)
  if (!boot) return
  record('游戏 → 宿主', boot)
  if (session.winner || session.bootedSinceLoad) return
  session.bootedSinceLoad = !session.loaded
  if (session.ports.size < 2) connect(session)
})

function launch() {
  try {
    const url = new URL(urlField.value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效的 HTTP 或 HTTPS 游戏地址。')
    if (url.origin === location.origin) throw new Error('请将游戏运行在与宿主不同的域名或端口上。')
    if (currentUrl?.href !== url.href) simulation.reset()
    loadGame(url)
  } catch (error) {
    connection.textContent = error instanceof TypeError ? '请输入有效的 HTTP 或 HTTPS 游戏地址。' : (error as Error).message
  }
}

byId<HTMLFormElement>('load-form').addEventListener('submit', (event) => { event.preventDefault(); launch() })
byId<HTMLSelectElement>('viewport').addEventListener('change', (event) => {
  screen.classList.toggle('desktop', (event.currentTarget as HTMLSelectElement).value === 'desktop')
})
exit.addEventListener('click', () => dismiss('已退出游戏', '可以返回游戏或载入其他地址。'))
reopen.addEventListener('click', () => { if (currentUrl && !reopen.disabled) loadGame(currentUrl) })
byId('reset').addEventListener('click', () => { broadcast({ type: 'host:stateUpdate', payload: simulation.reset() }); refresh() })
settings.innerHTML = simulationSettingsHtml
bindSimulationSettings(settings, (next) => { broadcast({ type: 'host:contextUpdate', payload: simulation.configure(next) }); refresh() })
setInterval(refresh, 200)
if (urlField.value) launch()
