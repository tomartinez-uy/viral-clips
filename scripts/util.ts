import { spawn } from 'node:child_process'
import type { Writable } from 'node:stream'
import type { MediaInfo, Time } from './types.ts'

interface RunOptions {
  inherit?: boolean
  /** Escribe en la entrada estandar del proceso. */
  feed?: (stdin: Writable) => Promise<void>
}

/** Ejecuta un binario sin shell. Con `inherit`, muestra su progreso en stderr. */
export function run(cmd: string, args: string[], { inherit = false, feed }: RunOptions = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: [feed ? 'pipe' : 'ignore', inherit ? 2 : 'pipe', inherit ? 'inherit' : 'pipe'],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout?.on('data', (d) => out.push(d))
    child.stderr?.on('data', (d) => err.push(d))
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new Error(`No encuentro "${cmd}". Instalalo (macOS: brew install ${cmd === 'ffprobe' ? 'ffmpeg' : cmd}).`) : e),
    )
    let feedError: Error | undefined
    const fed = feed && child.stdin ? feed(child.stdin).catch((e: NodeJS.ErrnoException) => {
      // El proceso cerro su entrada: su codigo de salida dira si fue un fallo.
      if (['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(e.code ?? '')) return
      feedError = e
      child.kill()
    }) : Promise.resolve()
    child.on('close', async (code) => {
      await fed
      const stderr = Buffer.concat(err).toString()
      if (feedError) return reject(feedError)
      if (code === 0) return resolve({ stdout: Buffer.concat(out).toString(), stderr })
      reject(new Error(`${cmd} fallo (codigo ${code}):\n${stderr.slice(-2500)}`))
    })
  })
}

/**
 * Procesa `items` con `limit` tareas a la vez y devuelve los resultados en orden.
 * Un fallo no detiene a las demas: al final se informan todos juntos.
 */
export async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const errors: Error[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      try {
        results[i] = await task(items[i])
      } catch (e) {
        errors.push(e as Error)
      }
    }
  }))
  if (errors.length) throw new Error([...new Set(errors.map((e) => e.message))].join('\n'))
  return results
}

/** Acepta segundos (75.2) o "mm:ss" / "hh:mm:ss.s". */
export function toSeconds(value: Time): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(value.trim())) {
    return value.trim().split(':').reduce((acc, part) => acc * 60 + Number(part), 0)
  }
  throw new Error(`Tiempo no valido: ${JSON.stringify(value)}`)
}

export function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return `${h ? `${h}:` : ''}${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

export function slugify(text: string): string {
  return (
    text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'clip'
  )
}

export async function probe(file: string): Promise<MediaInfo> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate:format=duration', '-of', 'json', file,
  ])
  const data = JSON.parse(stdout) as {
    streams: { codec_type: string; width: number; height: number; avg_frame_rate: string }[]
    format: { duration: string }
  }
  const video = data.streams.find((s) => s.codec_type === 'video')
  if (!video) throw new Error(`${file} no contiene video`)
  const [n, d] = video.avg_frame_rate.split('/').map(Number)
  const rate = n / d
  // Conserva el ritmo original (evita tirones al pasar 24/25 a 30) y limita a 30.
  const native = rate >= 20 && rate <= 30.5
  return {
    width: video.width,
    height: video.height,
    fps: native ? rate : 30,
    fpsArg: native ? video.avg_frame_rate : '30',
    hasAudio: data.streams.some((s) => s.codec_type === 'audio'),
    duration: Number(data.format.duration),
  }
}
