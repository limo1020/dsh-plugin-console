import { parentPort, workerData } from 'node:worker_threads'
import { scanUpgrade } from './upgrade-scan'

parentPort!.postMessage(scanUpgrade(workerData))
