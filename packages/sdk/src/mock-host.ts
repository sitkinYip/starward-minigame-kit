import { JSAPI_METHODS, computeRemainingCooldownMs, parseGameMessage } from '@starward/minigame-protocol'
import type { HostToGameMessage, StarwardGameCapabilities } from '@starward/minigame-protocol'
import { bindSimulationSettings, createSimulation, createSimulationJsapi, simulationSettingsHtml } from './simulator.js'

const styles = `
  :host{color-scheme:dark;font:13px/1.5 system-ui,sans-serif;color:#edf5ff}
  *,*::before,*::after{box-sizing:border-box}[hidden]{display:none!important}
  .dock{position:fixed;z-index:2147483647;bottom:max(10px,env(safe-area-inset-bottom));right:max(10px,env(safe-area-inset-right));display:grid;justify-items:end;gap:8px;max-width:calc(100vw - 20px)}
  button,select,input,textarea{font:inherit;color:inherit}button{cursor:pointer}button,select,input:not([type=checkbox]),textarea{border:1px solid #405473;border-radius:6px;background:#192941;padding:5px 8px}
  .toggle{border-radius:99px;background:#18243a;padding:4px 10px;font-size:11px}
  .panel{width:min(330px,calc(100vw - 20px));max-height: min(72vh,560px);overflow:auto;background:#101a2c;border:1px solid #405473;border-radius:12px;padding:12px;box-shadow:0 8px 30px #0006}
  h2,p{margin:0 0 8px}h2{font-size:14px}.starward-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}label{display:grid;gap:3px}.starward-check{display:flex;align-items:center}.starward-config{margin:8px 0}input,textarea,select{min-width:0}textarea{resize:vertical}output{color:#ffbaab;display:block}
  .log{margin:8px 0 0;padding:6px;overflow:auto;max-height:90px;white-space:pre-wrap;overflow-wrap:anywhere;background:#0a1221;border-radius:5px;font-size:11px}
  .mask{position:fixed;z-index:2147483646;inset:0;display:grid;place-items:center;background:#07101cdd;text-align:center;padding:20px}.mask strong{display:block;font-size:22px}
  dialog{max-width:calc(100vw - 32px);border:1px solid #405473;border-radius:12px;background:#101a2c;color:inherit;padding:20px}
  dialog::backdrop{background:#07101cdd}.actions{display:flex;justify-content:end;gap:8px}
`

export function startMockHost(browser: Window): { port: MessagePort; sessionId: string; stop(): void } {
  const { port1, port2 } = new MessageChannel()
  const sessionId = `mock-${browser.crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  const simulation = createSimulation()
  let capabilities: StarwardGameCapabilities | undefined
  const send = (message: HostToGameMessage) => port1.postMessage(message)
  const element = browser.document.createElement('div')
  const root = element.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>${styles}</style>
    <div class="mask" hidden role="dialog" aria-modal="true" aria-label="宿主冷却"><div><strong>请稍后再试</strong><p data-mask-time></p></div></div>
    <dialog aria-labelledby="mock-exit-title" aria-describedby="mock-exit-detail">
      <h2 id="mock-exit-title">退出游戏？</h2>
      <p id="mock-exit-detail">确认后将离开本轮游戏。</p>
      <div class="actions">
        <button type="button" data-cancel-exit autofocus>继续游戏</button>
        <button type="button" data-confirm-exit>确认退出</button>
      </div>
    </dialog>
    <div class="dock">
      <section class="panel" id="starward-mock-panel" hidden aria-label="本地模拟宿主">
        <h2>本地模拟宿主</h2>
        <form novalidate>${simulationSettingsHtml}</form>
        <p data-status></p>
        <button type="button" data-reset>重置模拟状态</button>
        <pre class="log" aria-label="事件日志"></pre>
      </section>
      <button type="button" data-exit>退出游戏</button>
      <button type="button" class="toggle" aria-expanded="false" aria-controls="starward-mock-panel">Starward Mock</button>
    </div>`
  const panel = root.querySelector<HTMLElement>('.panel')!
  const toggle = root.querySelector<HTMLButtonElement>('.toggle')!
  const mask = root.querySelector<HTMLElement>('.mask')!
  const maskTime = root.querySelector<HTMLElement>('[data-mask-time]')!
  const status = root.querySelector<HTMLElement>('[data-status]')!
  const log = root.querySelector<HTMLElement>('.log')!
  const exit = root.querySelector<HTMLButtonElement>('[data-exit]')!
  const exitDialog = root.querySelector('dialog')!
  const lines: string[] = []
  const jsapi = createSimulationJsapi(simulation.getMode, () => {
    if (!exitDialog.open) exitDialog.showModal()
  })

  function record(line: string) {
    lines.push(line)
    if (lines.length > 40) lines.shift()
    log.textContent = lines.join('\n')
    log.scrollTop = log.scrollHeight
  }

  function recordExit() {
    exitDialog.close()
    record('已模拟退出游戏。')
  }

  function requestExit() {
    if (jsapi.requestExit().outcome === 'closed') recordExit()
  }

  function refresh() {
    const state = simulation.getState()
    const seconds = Math.ceil(computeRemainingCooldownMs(state.cooldownUntil) / 1000)
    const stateText = state.locked ? '已锁定' : seconds > 0 ? `冷却 ${seconds} 秒` : '可游玩'
    const cooldown = capabilities?.inGameCooldown ? '游戏内' : '宿主兜底'
    exit.hidden = capabilities?.customExit === true
    status.textContent = `${stateText} · 答错 ${state.wrongCount} 次 · 冷却由${cooldown}处理 · ${capabilities?.inGameRetry ? '支持游戏内重试' : '未声明游戏内重试'} · ${exit.hidden ? '游戏自绘退出' : '宿主退出'}`
    mask.hidden = seconds <= 0 || capabilities?.inGameCooldown === true
    maskTime.textContent = `${seconds} 秒后可重试`
  }

  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
  })
  exit.addEventListener('click', requestExit)
  root.querySelector('[data-cancel-exit]')!.addEventListener('click', () => exitDialog.close())
  root.querySelector('[data-confirm-exit]')!.addEventListener('click', recordExit)
  root.querySelector('[data-reset]')!.addEventListener('click', () => {
    send({ type: 'host:stateUpdate', payload: simulation.reset() })
    lines.length = 0
    log.textContent = ''
    refresh()
  })
  const initialContext = { ...simulation.context(sessionId), jsapi: jsapi.manifest }
  send({ type: 'host:init', payload: initialContext })
  bindSimulationSettings(root.querySelector('form')!, (settings) => {
    send({ type: 'host:contextUpdate', payload: simulation.configure(settings) })
    refresh()
  })

  port1.onmessage = (event: MessageEvent<unknown>) => {
    const message = parseGameMessage(event.data)
    if (!message) {
      const response = jsapi.rejectMalformedParams(event.data)
      if (response) send(response)
      return
    }
    let summary: string
    try { summary = JSON.stringify(message).slice(0, 600) } catch { summary = `${message.type}（载荷无法转为 JSON）` }
    record(summary)
    if (message.type === 'game:ready') capabilities ??= message.payload.capabilities
    if (message.type === 'game:event' && message.payload.name === 'exit_requested') requestExit()
    if (message.type === 'game:jsapi') {
      const response = jsapi.dispatch(message)
      send(response)
      if (message.payload.method === JSAPI_METHODS.UI_REQUEST_EXIT && response.ok && response.data?.outcome === 'closed') recordExit()
    }
    if (message.type === 'game:submit') {
      const data = simulation.submit(message.payload, capabilities ?? {}, false)
      send({ type: 'host:response', requestId: message.requestId, ok: true, data })
      send({ type: 'host:stateUpdate', payload: simulation.getState() })
    }
    refresh()
  }

  const mount = () => browser.document.body.append(element)
  if (browser.document.body) mount()
  else browser.document.addEventListener('DOMContentLoaded', mount, { once: true })
  const clock = browser.setInterval(refresh, 200)

  return {
    port: port2, sessionId,
    stop() {
      browser.clearInterval(clock)
      browser.document.removeEventListener('DOMContentLoaded', mount)
      port1.close()
      element.remove()
    },
  }
}
