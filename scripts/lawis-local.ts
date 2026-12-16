// Legt die Lawinenstationen für die Entwicklung nach public/tawes/lawis.json, mit demselben Code
// wie der Cron des Workers (worker/avalanche.ts). Aufruf: npm run ingest:lawis

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { updateAvalancheStations } from '../worker/avalanche'
import type { R2BucketLike } from '../worker/r2'

const pathOf = (key: string) => `public/${key}`
const bucket = {
  get: async (key: string) => (existsSync(pathOf(key)) ? { text: async () => readFileSync(pathOf(key), 'utf8') } : null),
  put: async (key: string, value: string) => {
    mkdirSync(dirname(pathOf(key)), { recursive: true })
    writeFileSync(pathOf(key), value)
  },
} as unknown as R2BucketLike

console.log(await updateAvalancheStations(bucket))
