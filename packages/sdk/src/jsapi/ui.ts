import { JSAPI_METHODS } from '@starward/minigame-protocol'
import { StarwardGameError } from '../error.js'
import type { StarwardJsapiClient, StarwardUiJsapi } from './types.js'

export function createUiJsapi(
  invoke: StarwardJsapiClient['invoke'], isLegacyHost: () => boolean, sendLegacyExit: () => void,
): StarwardUiJsapi {
  return {
    async requestExit(...args: unknown[]) {
      if (args.length) throw new StarwardGameError('INVALID_PARAMS', '退出请求不接受参数。')
      if (!isLegacyHost()) return invoke(JSAPI_METHODS.UI_REQUEST_EXIT)
      try { sendLegacyExit() } catch {
        throw new StarwardGameError('INTERNAL_ERROR', '退出请求发送失败。')
      }
      return { outcome: 'delegated' }
    },
  }
}
