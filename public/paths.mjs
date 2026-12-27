import {fileURLToPath} from 'node:url'
// Reserved location for validation only. The demo uses SQLite in memory.
export const businessFile = fileURLToPath(new URL('../app/var/offline-reserved.sqlite', import.meta.url))
