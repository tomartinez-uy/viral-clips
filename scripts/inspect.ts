import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas'
import type { Clip, MediaInfo, Plan, Rect, Word } from './types.ts'
import { font } from './draw.ts'
import { cropRect, MAX_SECONDS } from './layout.ts'
import { toLines } from './transcript.ts'
import { pool, probe, run } from './util.ts'

const PER_SHEET = 9
const JOBS = Math.max(2, Math.floor(availableParallelism() / 2))

interface Sample { shot: number; t: number }

/** Detecta los planos de cada clip y crea laminas con regla horizontal para elegir focusX. */
export async function inspect({ clips, video, folder }: Plan, zoom: Rect = { x: 0, y: 0, w: 1, h: 1 }): Promise<void> {
  const { source, inspect: root } = folder
  const info = await probe(source)
  const kind = zoom.w < 1 || zoom.h < 1 ? 'zoom' : 'plano'
  const jobs = await pool(clips, JOBS, async (clip) => {
    const outDir = path.join(root, clip.id)
    await mkdir(outDir, { recursive: true })
    for (const old of await readdir(outDir)) if (old.startsWith(`${kind}-`)) await rm(path.join(outDir, old))
    const cuts = await sceneCuts(source, clip)
    const bounds = [clip.start, ...cuts, clip.end]
    const shots = bounds.slice(0, -1).map((from, i) => ({ from, to: bounds[i + 1] }))
    // En planos largos el hablante puede moverse: varias muestras por plano.
    const samples = shots.flatMap((s, i) => {
      const count = Math.min(12, Math.max(1, Math.ceil((s.to - s.from) / 3)))
      return Array.from({ length: count }, (_, k): Sample => ({ shot: i + 1, t: s.from + ((k + 0.5) * (s.to - s.from)) / count }))
    })
    return { clip, outDir, shots, samples }
  })
  // Los fotogramas de todos los clips comparten una sola cola.
  const frames = await pool(jobs.flatMap((j) => j.samples.map((s, i) => ({ ...s, file: path.join(j.outDir, `tmp-${i}.png`) }))), JOBS, (s) => grab(source, s, info, zoom))
  for (const { clip, outDir, shots, samples } of jobs) {
    console.log(`\nClip ${clip.number} · ${clip.title} (${clip.start}-${clip.end}s) · ${shots.length} plano(s)`)
    console.log(context(clip, video.words))
    const over = tooLong(clip)
    if (over) console.log(over)
    shots.forEach((s, i) => console.log(`  plano ${i + 1}: from ${s.from.toFixed(3)} (${(s.to - s.from).toFixed(1)}s)`))
    const own = frames.splice(0, samples.length)
    for (let i = 0; i < samples.length; i += PER_SHEET) {
      const file = path.join(outDir, `${kind}-${i / PER_SHEET + 1}.jpg`)
      await writeFile(file, sheet(samples.slice(i, i + PER_SHEET), own.slice(i, i + PER_SHEET), info, zoom))
      console.log(`  lamina: ${file}`)
    }
  }
}

/** Aviso si el corte pasa del maximo; `render` lo rechaza, salvo que `cut` y pausas recortadas lo dejen en 30s. */
export function tooLong(clip: Pick<Clip, 'start' | 'end'>): string | undefined {
  const extra = clip.end - clip.start - MAX_SECONDS
  return extra > 0.001
    ? `  AVISO: dura ${(clip.end - clip.start).toFixed(1)}s y el maximo son ${MAX_SECONDS}s: sobran ${extra.toFixed(1)}s. Acerca "start" y "end" al remate, quita relleno con "cut" o elige otro momento.`
    : undefined
}

/** Lo que se dice justo fuera del corte: ahi suele estar el mensaje que da pie al momento. */
export function context(clip: Pick<Clip, 'start' | 'end' | 'message'>, words: Word[]): string {
  const lines = (from: number, to: number) =>
    toLines(words.filter((w) => w.start >= from && w.start < to - 0.01)).map((l) => `    [${l.start.toFixed(1)}] ${l.text}`).join('\n') || '    (nada)'
  return [
    `  antes del corte:\n${lines(clip.start - 30, clip.start)}`,
    `  despues del corte:\n${lines(clip.end, clip.end + 10)}`,
    ...(clip.message === undefined ? ['  AVISO: falta "message". Indica {from, to} si el momento nace de un mensaje del chat, leido o en voz sintetica; si no, false.'] : []),
  ].join('\n')
}

async function grab(source: string, { t, file }: { t: number; file: string }, info: MediaInfo, zoom: Rect): Promise<Image> {
  const { w, h } = tile(info, zoom)
  try {
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', source, '-frames:v', '1', '-vf', `${cropRect(info, zoom)},scale=${w}:${h}`, file])
    return await loadImage(file)
  } finally {
    await rm(file, { force: true })
  }
}

function tile(info: MediaInfo, zoom: Rect): { w: number; h: number } {
  const w = 640
  return { w, h: Math.round((w * info.height * zoom.h) / (info.width * zoom.w)) }
}

export async function sceneCuts(source: string, clip: Pick<Clip, 'start' | 'end'>, area?: string): Promise<number[]> {
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-ss', String(clip.start), '-t', String(clip.end - clip.start), '-i', source,
    '-an', '-vf', `${area ? `${area},` : ''}scale=480:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-`, '-f', 'null', '-',
  ])
  const frames = [...stdout.matchAll(/pts_time:([\d.]+)\s+lavfi\.scene_score=([\d.]+)/g)].map((m) => ({ t: clip.start + Number(m[1]), score: Number(m[2]) }))
  return pickCuts(frames, clip.start)
}

/**
 * Un umbral fijo pierde los cortes de escenas oscuras, que puntuan muy bajo.
 * Tambien cuenta como corte un salto claro respecto a los fotogramas anteriores.
 */
export function pickCuts(frames: { t: number; score: number }[], start: number): number[] {
  const cuts: number[] = []
  frames.forEach(({ t, score }, i) => {
    const before = Math.max(0, ...frames.slice(Math.max(0, i - 8), i).map((f) => f.score))
    const isCut = score > 0.25 || (score > 0.05 && score > before * 4)
    // Un fundido dispara varias detecciones seguidas; cuenta una.
    if (isCut && t - (cuts.at(-1) ?? start) > 0.4) cuts.push(t)
  })
  return cuts
}

/** Fotogramas con regla en los dos ejes. Las marcas son fracciones del fotograma completo, tambien con zoom. */
function sheet(samples: Sample[], frames: Image[], info: MediaInfo, zoom: Rect): Buffer {
  const { w, h } = tile(info, zoom)
  const left = 34
  const top = 40
  const cols = Math.min(3, samples.length)
  const canvas = createCanvas(cols * (w + left), Math.ceil(samples.length / cols) * (h + top))
  const ctx = canvas.getContext('2d')
  const ticks = (from: number, size: number) => {
    const step = [0.01, 0.02, 0.05, 0.1].find((s) => size / s <= 10.5) ?? 0.1
    const first = Math.ceil(from / step + 0.01)
    return Array.from({ length: Math.ceil((from + size) / step - 0.01) - first }, (_, k) => (first + k) * step)
  }
  const label = (v: number) => v.toFixed(2).replace(/^0/, '').replace(/0$/, '')
  for (const [i, s] of samples.entries()) {
    const x = (i % cols) * (w + left) + left
    const y = Math.floor(i / cols) * (h + top) + top
    ctx.drawImage(frames[i], x, y)
    ctx.font = font(18)
    ctx.fillStyle = '#fff'
    ctx.fillText(`plano ${s.shot} · t=${s.t.toFixed(1)}`, x, y - 23)
    ctx.font = font(13)
    for (const v of ticks(zoom.x, zoom.w)) {
      const at = x + ((v - zoom.x) / zoom.w) * w
      ctx.fillStyle = 'rgba(255,255,255,.4)'
      ctx.fillRect(at, y, 1, h)
      ctx.fillStyle = '#ffe600'
      ctx.fillText(label(v), at - 8, y - 4)
    }
    for (const v of ticks(zoom.y, zoom.h)) {
      const at = y + ((v - zoom.y) / zoom.h) * h
      ctx.fillStyle = 'rgba(255,255,255,.4)'
      ctx.fillRect(x, at, w, 1)
      ctx.fillStyle = '#ffe600'
      ctx.fillText(label(v), x - left + 4, at + 5)
    }
  }
  return canvas.toBuffer('image/jpeg', 85)
}
