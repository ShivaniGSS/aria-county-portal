// maplibre 6 looks for its worker next to its own module, which the bundle does not keep: point it at the copied file
import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

setWorkerUrl(workerUrl)
