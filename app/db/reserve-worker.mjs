import { parentPort, workerData } from 'node:worker_threads'
import { Store } from './store.mjs'

const {file,limits,token,ref,signal} = workerData
const s = new Store(file,{limits})
try {
  const c = s.auth(token)
  parentPort.postMessage('ready')
  for (let n=Atomics.load(signal,0); n<2; n=Atomics.load(signal,0)) {
    if (Atomics.wait(signal,0,n,5000)==='timed-out') throw Error('worker timeout')
  }
  const key = s.reserve(c,{...ref,kind:'text'})
  s.settle(c,key,'ok')
  parentPort.postMessage('ok')
} catch (error) {
  if (error.code!=='LIMIT') throw error
  parentPort.postMessage(error.code)
} finally { s.close() }
