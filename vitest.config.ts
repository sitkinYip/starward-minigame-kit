import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@starward\/minigame-protocol$/, replacement: fileURLToPath(new URL('./packages/protocol/src/index.ts', import.meta.url)) },
      { find: /^@starward\/game-sdk$/, replacement: fileURLToPath(new URL('./packages/sdk/src/index.ts', import.meta.url)) },
      { find: /^@starward\/game-sdk\/simulator$/, replacement: fileURLToPath(new URL('./packages/sdk/src/simulator.ts', import.meta.url)) },
    ],
  },
  test: { include: ['packages/*/test/**/*.test.ts'] },
})
