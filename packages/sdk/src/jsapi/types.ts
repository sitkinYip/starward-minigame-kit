import type { StarwardJsapiMethod, StarwardJsapiMethodMap, StarwardUiRequestExitResult } from '@starward/minigame-protocol'

export type StarwardJsapiInvokeParams<Method extends string> = Method extends StarwardJsapiMethod
  ? undefined extends StarwardJsapiMethodMap[Method]['params']
    ? [params?: StarwardJsapiMethodMap[Method]['params']]
    : [params: StarwardJsapiMethodMap[Method]['params']]
  : [params?: Record<string, unknown>]

export type StarwardJsapiInvokeResult<Method extends string> = Method extends StarwardJsapiMethod
  ? StarwardJsapiMethodMap[Method]['result']
  : Record<string, unknown> | undefined

export type StarwardUiJsapi = {
  requestExit(): Promise<StarwardUiRequestExitResult>
}

export type StarwardJsapiClient = {
  canIUse(method: string): boolean
  listSupportedMethods(): string[]
  invoke<Method extends string>(method: Method, ...params: StarwardJsapiInvokeParams<Method>): Promise<StarwardJsapiInvokeResult<Method>>
  ui: StarwardUiJsapi
}
