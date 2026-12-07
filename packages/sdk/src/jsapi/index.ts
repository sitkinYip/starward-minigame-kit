import type { GameToHostMessage } from '@starward/minigame-protocol'
import { createJsapiClient } from './client.js'
import type { StarwardJsapiClient } from './types.js'
import { createUiJsapi } from './ui.js'

export type * from './types.js'

export function createJsapi(send: (message: GameToHostMessage) => void, timeoutMs?: number) {
  const { canIUse, listSupportedMethods, invoke, isLegacyHost, initialize, resetSession, handleResponse } = createJsapiClient(send, timeoutMs)
  const ui = createUiJsapi(invoke, isLegacyHost, () => send({ type: 'game:event', payload: { name: 'exit_requested' } }))
  const client: StarwardJsapiClient = { canIUse, listSupportedMethods, invoke, ui }
  return { client, initialize, resetSession, handleResponse }
}
