import StarwardGame from '@starward/game-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSimulation } from '../src/simulator.js'
import { TestElement } from './simulation-dom.js'

vi.mock('@starward/game-sdk', () => ({
  default: {
    jsapi: { ui: { requestExit: vi.fn() } },
    ready: vi.fn(), getContext: vi.fn(), onContextChange: vi.fn(), onStateChange: vi.fn(),
    emitEvent: vi.fn(), isCoolingDown: () => false, isLocked: () => false, getRemainingCooldownMs: () => 0,
  },
}))

class GameElement extends TestElement {
  dataset = {}
  style = { setProperty() {} }
  classList = { toggle() {} }
  children: GameElement[] = []
  private attributes = new Map<string, string>()

  append(child: GameElement) { this.children.push(child) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  override setAttribute(name = '', value = '') { this.attributes.set(name, value) }
}

const requestExit = vi.mocked(StarwardGame.jsapi.ui.requestExit)

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup(config: Record<string, unknown> = {}) {
  const elements = new Map(['start', 'exit', 'status', 'progress', 'stars', 'score', 'target', 'timer', 'combo']
    .map((id) => [id, new GameElement()]))
  elements.set('sky', Object.assign(new GameElement(), {
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  }))
  const element = (id: string) => elements.get(id)!
  element('exit').hidden = true
  element('exit').disabled = true
  const document = Object.assign(new EventTarget(), {
    documentElement: new GameElement(), getElementById: element, createElement: () => new GameElement(),
  })
  vi.stubGlobal('document', document)
  vi.stubGlobal('HTMLDialogElement', TestElement)
  vi.stubGlobal('ResizeObserver', class { observe() {} })
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.mocked(StarwardGame.getContext).mockReturnValue({ ...createSimulation().context('star-pulse'), config })
  await import('../../../examples/star-pulse/src/game.js')

  return {
    element,
    stars: element('stars').children,
    pressEscape(repeat = false) {
      document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', repeat }))
    },
  }
}

describe('星轨共鸣自绘退出', () => {
  it.each(['confirm_shown', 'delegated'] as const)('宿主返回 %s 时保留分数和活跃星辰', async (outcome) => {
    const { element, stars, pressEscape } = await setup()
    expect(StarwardGame.ready).toHaveBeenCalledExactlyOnceWith({
      capabilities: { inGameCooldown: true, inGameRetry: true, customExit: true },
    })
    expect(element('exit').hidden).toBe(false)
    element('start').click()
    stars[0]!.click()
    requestExit.mockResolvedValue({ outcome })

    pressEscape(true)
    expect(requestExit).not.toHaveBeenCalled()
    element('exit').click()
    pressEscape()
    expect(requestExit).toHaveBeenCalledExactlyOnceWith()
    expect(element('exit').disabled).toBe(true)
    expect(element('score').textContent).toBe('25')
    expect(stars[1]!.getAttribute('aria-current')).toBe('true')

    await vi.waitFor(() => expect(element('exit').disabled).toBe(false))
    expect(stars[1]!.getAttribute('aria-current')).toBe('true')
    stars[1]!.click()
    expect(element('score').textContent).toBe('53')
  })

  it('退出请求失败后可用 Escape 重试，收到 closed 时结束回合', async () => {
    const { element, stars, pressEscape } = await setup()
    element('start').click()
    stars[0]!.click()
    requestExit.mockRejectedValueOnce(new Error('宿主暂时不可用')).mockResolvedValueOnce({ outcome: 'closed' })

    pressEscape()
    await vi.waitFor(() => expect(element('status').textContent).toBe('退出请求未成功，请重试。'))
    expect(element('exit').disabled).toBe(false)
    expect(stars[1]!.getAttribute('aria-current')).toBe('true')
    pressEscape()
    await vi.waitFor(() => expect(element('status').textContent).toBe('已退出游戏。'))
    expect(requestExit).toHaveBeenCalledTimes(2)
    expect(element('start').disabled).toBe(true)
    expect(stars[1]!.disabled).toBe(true)
    expect(stars[1]!.getAttribute('aria-current')).toBe('false')
  })

  it('配置关闭时保留宿主按钮，Escape 仍走同一请求', async () => {
    const { element, pressEscape } = await setup({ customExit: false, inGameCooldown: false })
    expect(StarwardGame.ready).toHaveBeenCalledExactlyOnceWith({
      capabilities: { inGameCooldown: false, inGameRetry: true, customExit: false },
    })
    expect(element('exit').hidden).toBe(true)
    requestExit.mockResolvedValue({ outcome: 'confirm_shown' })
    pressEscape()
    await vi.waitFor(() => expect(element('exit').disabled).toBe(false))
    expect(requestExit).toHaveBeenCalledExactlyOnceWith()
  })
})
