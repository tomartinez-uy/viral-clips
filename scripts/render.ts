import { mkdir, rename, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Clip, MediaInfo, Plan, Span } from './types.ts'
import { recordRendered } from './folder.ts'
import { captionFrames, STRIP } from './draw.ts'
import { sceneCuts } from './inspect.ts'
import { audioFilters, captionCenter, cropRect, layoutFilters, MAX_SECONDS, SAFE, stepExpr, timeline, visibleWords, WIDTH, type Segment } from './layout.ts'
import { editClip, longestStill, silences } from './edit.ts'
import { cutSpans } from './plan.ts'
import { pool, probe, run } from './util.ts'
import { isCensored } from './whisper.ts'

/** Un ffmpeg ya usa varios nucleos: mas de 4 clips a la vez no acelera y gasta memoria. */
const JOBS = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 3)))

export async function render({ clips, style, video, folder, numbers }: Plan): Promise<void> {
  const { source, clips: outDir, review: reviewDir } = folder
  const info = await probe(source)
  // La edicion de todos los clips se calcula antes de codificar ninguno: si uno se pasa de MAX_SECONDS no se genera nada.
  const jobs = await pool(clips, JOBS, async (clip) => {
    const quiet = info.hasAudio && clip.pauses ? await silences(source, clip) : []
    const edit = editClip(clip, quiet)
    return { original: clip, ...edit, ...timeline(info, edit.clip) }
  })
  const over = jobs.filter((j) => j.seconds > MAX_SECONDS + 0.001)
  if (over.length) throw new Error(tooLong(over))
  await mkdir(outDir, { recursive: true })
  await mkdir(reviewDir, { recursive: true })
  let recorded = Promise.resolve()
  await pool(jobs, JOBS, async ({ clip, original, pauses, segments, duration }) => {
    const file = path.join(outDir, `${clip.name}.mp4`)
    const partial = path.join(folder.work, `${clip.id}.part.mp4`)
    const words = visibleWords(clip, segments)
    const encode = async () => {
      try {
        await run('ffmpeg', ffmpegArgs({ source, info, clip, segments, duration, out: partial }), {
          feed: (stdin) => pipeline(Readable.from(captionFrames({ start: 0, end: duration, words }, info.fps, style), { highWaterMark: 4 }), stdin),
        })
        const made = await probe(partial).catch(() => ({ duration: 0 }))
        if (!(made.duration > duration - 0.5)) {
          throw new Error(`Clip ${clip.number}: salio incompleto. source.mp4 parece dañado o truncado; borralo y repite "fetch".`)
        }
        await rename(partial, file)
      } finally {
        await rm(partial, { force: true })
      }
      // rendered.json se lee y se reescribe: de uno en uno.
      const record = recorded.then(() => recordRendered(folder, [clip], numbers))
      recorded = record.catch(() => {})
      await record
    }
    const [, jumps, scenes] = await Promise.all([encode(), camCuts(source, info, original), sceneCuts(source, original)])
    const review = path.join(reviewDir, `${clip.id}.jpg`)
    await reviewSheet(file, segments, duration, info, review)
    const still = longestStill(segments, duration, clip.start, scenes)
    console.log([
      `Clip ${clip.number}: ${file} (${duration.toFixed(1)}s)`,
      `  revision: ${review}`,
      ...cutSpans(original).map((s) => `  "cut" ${s.start.toFixed(1)}-${s.end.toFixed(1)}s quito: ${shorten(textIn(clip, s))}`),
      ...pauses.map((p) => `  pausa recortada en ${p.start.toFixed(1)}s del video: quito ${(p.end - p.start).toFixed(1)}s`),
      `  tramo mas largo sin cambio visual: ${(still.to - still.from).toFixed(1)}s (de ${still.from.toFixed(1)} a ${still.to.toFixed(1)}s)`,
      ...jumps.map((t) => `  AVISO: la imagen de "cam" cambia de golpe en ${t.toFixed(2)}s. Comprueba que la persona sigue ahi.`),
      ...(words.some(isCensored) ? ['  AVISO: quedan palabras ocultas por YouTube (****). Comprueba whisper con "doctor" y repite "fetch".'] : []),
    ].join('\n'))
  })
  console.log(`\n${clips.length} clip(s) de "${video.title}" en ${outDir}`)
}

/** Un solo error con todos los clips que se pasan; no se recorta nada solo porque se perderia el remate. */
export function tooLong(over: { original: Clip; seconds: number }[]): string {
  return [
    `Los clips no pueden pasar de ${MAX_SECONDS}s (tras cut y pausas recortadas). No se ha generado nada:`,
    ...over.map(({ original: clip, seconds }) => `  Clip ${clip.number} "${clip.title}": ${seconds.toFixed(1)}s, sobran ${(seconds - MAX_SECONDS).toFixed(1)}s`),
    'Arreglalo sin perder el remate: acerca "start" y "end" al remate, quita relleno con "cut", o elige otro momento. render no recorta por su cuenta.',
  ].join('\n')
}

const textIn = (clip: Clip, { start, end }: Span) => clip.words.filter((w) => w.start >= start - 0.01 && w.start < end).map((w) => w.text).join(' ') || '(sin palabras)'
const shorten = (text: string) => (text.length > 320 ? `${text.slice(0, 150)} [...] ${text.slice(-150)}` : text)

interface RenderJob { source: string; info: MediaInfo; clip: Clip; segments: Segment[]; duration: number; out: string }

export function ffmpegArgs({ source, info, clip, segments, duration, out }: RenderJob): string[] {
  const starts = segments.map((s) => Math.max(0, s.at - 0.5 / info.fps))
  const shots = segments.map((s) => s.shot)
  const captionY = stepExpr(starts, shots.map((s) => captionCenter(info, s) - STRIP / 2))
  const filters = layoutFilters(info, segments)
  filters.push(`[base][1:v]overlay=0:'${captionY}':eof_action=pass[v]`)
  if (info.hasAudio) {
    filters.push(...audioFilters(segments), `[sound]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.03,afade=t=out:st=${Math.max(0, duration - 0.12).toFixed(3)}:d=0.12[a]`)
  }
  return [
    '-v', 'error', '-y',
    '-ss', String(clip.start), '-t', (clip.end - clip.start).toFixed(3), '-i', source,
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${WIDTH}x${STRIP}`, '-r', info.fpsArg, '-i', 'pipe:0',
    '-filter_complex', filters.join(';'),
    '-map', '[v]', ...(info.hasAudio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', info.fpsArg,
    '-t', duration.toFixed(3), '-movflags', '+faststart', out,
  ]
}

/** Lamina con al menos un fotograma por plano; fuera del marco rojo, lo que puede tapar la interfaz de las apps. */
async function reviewSheet(file: string, segments: Segment[], length: number, info: MediaInfo, out: string): Promise<void> {
  const times = segments.map((s, i) => (s.at + (segments[i + 1]?.at ?? length)) / 2)
  // Rellena los huecos mas largos entre fotogramas hasta completar la lamina.
  while (times.length < 10) {
    const all = [0, ...times.sort((a, b) => a - b), length]
    const widest = all.slice(1).reduce((best, t, i) => (t - all[i] > all[best + 1] - all[best] ? i : best), 0)
    times.push((all[widest] + all[widest + 1]) / 2)
  }
  const frames = [...new Set(times.map((t) => Math.floor(t * info.fps)))].sort((a, b) => a - b)
  const frame = `drawbox=${SAFE.left}:${SAFE.top}:${SAFE.right - SAFE.left}:${SAFE.bottom - SAFE.top}:red:6`
  await run('ffmpeg', [
    '-v', 'error', '-y', '-i', file, '-vf',
    [`select='${frames.map((n) => `eq(n,${n})`).join('+')}'`, frame, 'scale=360:-2', `tile=5x${Math.ceil(frames.length / 5)}`].join(','),
    '-fps_mode', 'passthrough', '-frames:v', '1', '-q:v', '3', out,
  ])
}

/** Una camara fija no tiene cortes: si los hay dentro de un plano, puede haberse ocultado o movido. */
async function camCuts(source: string, info: MediaInfo, clip: Clip): Promise<number[]> {
  const found: number[] = []
  for (const [i, shot] of clip.shots.entries()) {
    if (shot.layout !== 'split') continue
    const start = Math.max(shot.from, clip.start)
    const end = clip.shots[i + 1]?.from ?? clip.end
    if (end - start < 0.3) continue
    const cuts = await sceneCuts(source, { start, end }, cropRect(info, shot.cam))
    // Los bordes del plano ya son cortes conocidos.
    found.push(...cuts.filter((t) => t - start > 0.1 && end - t > 0.1))
  }
  return found
}
