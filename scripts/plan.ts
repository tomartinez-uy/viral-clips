import { readFile } from 'node:fs/promises'
import { folder, migrate } from './folder.ts'
import { slugify, toSeconds } from './util.ts'
import type { Clip, ClipInput, Format, Plan, PlanInput, Rect, Shot, ShotInput, Span, Style, Video } from './types.ts'
import { CAPTION_RANGE, HEIGHT } from './layout.ts'
import { snap } from './transcript.ts'

/**
 * Lee video.json + clips.json y devuelve los clips validados y ajustados a palabras.
 * Con `draft` ignora el encuadre: `inspect` se usa justo para decidirlo.
 */
export async function loadPlan(dir: string, only?: number[], draft = false): Promise<Plan> {
  const f = folder(dir)
  await migrate(f)
  const video = JSON.parse(await readFile(f.video, 'utf8').catch(() => {
    throw new Error(`Falta video.json en ${dir}. Ejecuta antes "fetch".`)
  })) as Video
  const plan = JSON.parse(await readFile(f.plan, 'utf8').catch(() => {
    throw new Error(`Falta clips.json en ${dir}.`)
  })) as PlanInput
  if (!Array.isArray(plan.clips) || !plan.clips.length) throw new Error('clips.json necesita una lista "clips" con al menos un clip.')
  const clips = plan.clips.map((clip, i) => normalizeClip(draft ? { ...clip, shots: [{ layout: 'crop', focusX: 0.5, captionY: 0.5 }] } : clip, i, video, plan))
  const selected = only ? clips.filter((c) => only.includes(c.number)) : clips
  if (!selected.length) throw new Error(`--only no coincide con ningun clip (hay ${clips.length}).`)
  return { video, clips: selected, style: plan.style ?? {}, folder: f, numbers: clips.map((c) => c.number) }
}

export function normalizeClip(
  clip: ClipInput, i: number, video: Pick<Video, 'words' | 'duration'>, plan: Omit<PlanInput, 'clips'>,
): Clip {
  const where = `Clip ${i + 1}`
  const message = parseMessage(clip.message, where)
  // El mensaje que da contexto entra siempre completo, aunque el corte pedido lo deje fuera.
  const wantedStart = Math.min(toSeconds(clip.start), message ? message.start : Infinity)
  const wantedEnd = Math.max(toSeconds(clip.end), message ? message.end : 0)
  if (wantedEnd <= wantedStart) throw new Error(`${where}: "end" debe ser mayor que "start".`)
  if (wantedStart >= video.duration) throw new Error(`${where}: empieza despues del final del video.`)
  const cut = include(snap(video.words, wantedStart, wantedEnd, video.duration), message, video)
  const format = parseFormat(clip.format ?? plan.format, where)
  const shots = (clip.shots?.length ? clip.shots : [{} as ShotInput])
    .map((s) => parseShot({ ...s, from: s.from ?? cut.start }, clip, plan.style, format, where, message))
    .sort((a, b) => a.from - b.from)
    // Al ajustar el inicio a palabras completas pueden quedar planos que acaban antes de empezar el clip.
    .filter((s, k, all) => s.from < cut.end && (all[k + 1]?.from ?? Infinity) > cut.start)
  if (shots.every((s) => s.layout === 'cut')) throw new Error(`${where}: todos los planos son "cut"; no queda nada que mostrar.`)
  for (const s of cutSpans({ end: cut.end, shots })) {
    if (message && Math.min(s.end, message.end) - Math.max(s.start, message.start) > 0.1) {
      throw new Error(`${where}: el "cut" de ${s.start}s quita parte de "message". Ese mensaje da contexto y no se corta: usa "fit" para mostrar la pantalla en ese tramo.`)
    }
  }
  const number = i + 1
  const id = String(number).padStart(2, '0')
  const title = clip.title ?? `Clip ${number}`
  return {
    ...cut, number, id, title, shots, message,
    name: `${id}-${slugify(title)}`,
    // Reemplazar por "" sirve para quitar una palabra que la transcripcion invento.
    words: cut.words.map((w) => ({ ...w, text: replaceWord(w.text, plan.replacements) })).filter((w) => /[\p{L}\p{N}*]/u.test(w.text)),
  }
}

function parseMessage(value: ClipInput['message'], where: string): Span | false | undefined {
  if (!value) return value
  if (value.from === undefined || value.to === undefined) throw new Error(`${where}: "message" debe ser {from, to} en segundos, o false.`)
  const span = { start: toSeconds(value.from), end: toSeconds(value.to) }
  if (span.end <= span.start) throw new Error(`${where}: en "message", "to" debe ser mayor que "from".`)
  return span
}

/** El ajuste a palabras puede comerse un mensaje sin transcribir: lo devuelve al corte. */
function include(cut: ReturnType<typeof snap>, message: Span | false | undefined, video: Pick<Video, 'words' | 'duration'>): ReturnType<typeof snap> {
  if (!message) return cut
  const start = message.start < cut.start - 0.1 ? message.start : cut.start
  const end = message.end > cut.end + 0.1 ? Math.min(message.end, video.duration) : cut.end
  if (start === cut.start && end === cut.end) return cut
  return { start, end, words: video.words.filter((w) => w.start >= start - 0.001 && w.start < end - 0.01) }
}

/** Tramos que los planos "cut" quitan del clip. */
export function cutSpans({ end, shots }: Pick<Clip, 'end' | 'shots'>): Span[] {
  return shots.flatMap((s, i) => (s.layout === 'cut' ? [{ start: s.from, end: shots[i + 1]?.from ?? end }] : []))
}

const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 }

function parseFormat(value: string | undefined, where: string): Format {
  if (value === 'standard' || value === 'reaction') return value
  throw new Error(`${where}: indica "format" en clips.json: "reaction" si alguien comenta lo que ve o juega en pantalla; si no, "standard".`)
}

function parseShot(s: ShotInput & { from: number | string }, clip: ClipInput, style: Style = {}, format: Format, where: string, message?: Span | false): Shot {
  const from = toSeconds(s.from)
  const at = `${where}, plano ${from}s`
  const layout = s.layout ?? clip.layout ?? (format === 'reaction' ? 'split' : 'crop')
  const content = s.content ?? clip.content
  if (layout === 'cut') return { from, layout }
  if (layout === 'split') {
    const cam = s.cam ?? clip.cam
    if (!cam) throw new Error(`${at}: "split" necesita "cam", la zona donde se ve a la persona.`)
    return { from, layout, cam: parseRect(cam, `${at}: cam`), content: parseRect(content ?? FULL, `${at}: content`) }
  }
  if (layout === 'fit') {
    // Mientras se lee el mensaje puede verse solo la pantalla: el contexto manda.
    const reading = message && from >= message.start - 0.5 && from < message.end
    if (format === 'reaction' && !s.content && !reading) {
      throw new Error(`${at}: en una reaccion la persona debe verse siempre; usa "split", "fit" con un "content" donde salga en grande, o "cut" para quitar el tramo.`)
    }
    return { from, layout, content: parseRect(content ?? FULL, `${at}: content`) }
  }
  if (layout !== 'crop') throw new Error(`${at}: layout debe ser "crop", "fit", "split" o "cut".`)
  const focusX = s.focusX ?? clip.focusX
  if (format === 'reaction' && focusX === undefined) throw new Error(`${at}: en una reaccion, "crop" necesita el focusX de la persona.`)
  if (focusX !== undefined && !(typeof focusX === 'number' && focusX >= 0 && focusX <= 1)) throw new Error(`${at}: focusX debe estar entre 0 y 1.`)
  const captionY = s.captionY ?? clip.captionY ?? style.captionY ?? CAPTION_RANGE.max / HEIGHT
  if (!(captionY * HEIGHT >= CAPTION_RANGE.min - 1 && captionY * HEIGHT <= CAPTION_RANGE.max + 1)) {
    const [min, max] = [CAPTION_RANGE.min / HEIGHT, CAPTION_RANGE.max / HEIGHT].map((v) => v.toFixed(2))
    throw new Error(`${at}: captionY debe estar entre ${min} y ${max}; fuera de ahi lo tapa la interfaz de Reels, Shorts o TikTok.`)
  }
  return { from, layout, focusX: focusX ?? 0.5, captionY, pan: s.pan === true }
}

function parseRect(r: Rect, where: string): Rect {
  const ok = [r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && v >= 0 && v <= 1)
  if (!ok || r.w < 0.02 || r.h < 0.02 || r.x + r.w > 1.001 || r.y + r.h > 1.001) {
    throw new Error(`${where} debe ser {x, y, w, h} en fracciones de 0 a 1, sin salirse del fotograma.`)
  }
  return r
}

/** Corrige errores de la transcripcion conservando la puntuacion pegada a la palabra. */
export function replaceWord(text: string, replacements: Record<string, string> = {}): string {
  const [, before = '', core = text, after = ''] = text.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u) ?? []
  const key = Object.keys(replacements).find((k) => k.toLowerCase() === core.toLowerCase())
  return key === undefined ? text : before + replacements[key] + after
}
