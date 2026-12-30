import type { Clip, Punch, Shot, Span } from './types.ts'
import type { Segment } from './layout.ts'
import { run } from './util.ts'

/** Silencio de audio de verdad: por debajo de NOISE durante al menos MIN_SILENCE segundos. */
const NOISE = '-40dB'
const MIN_SILENCE = 0.7
/** De cada pausa muerta se conserva este margen a cada lado: el ritmo no se vuelve atropellado. */
const PAUSE_MARGIN = 0.15

/** Tramos de silencio del audio dentro del clip, en tiempo del video original. */
export async function silences(source: string, clip: Pick<Clip, 'start' | 'end'>): Promise<Span[]> {
  const { stderr } = await run('ffmpeg', [
    '-v', 'info', '-nostats', '-ss', String(clip.start), '-t', String(clip.end - clip.start), '-i', source,
    '-vn', '-af', `silencedetect=noise=${NOISE}:d=${MIN_SILENCE}`, '-f', 'null', '-',
  ])
  return parseSilences(stderr, clip)
}

export function parseSilences(log: string, clip: Pick<Clip, 'start' | 'end'>): Span[] {
  const found: Span[] = []
  let open: number | undefined
  for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = clip.start + Number(m[2])
    if (m[1] === 'start') open = Math.max(clip.start, t)
    else if (open !== undefined) {
      found.push({ start: open, end: Math.min(clip.end, t) })
      open = undefined
    }
  }
  // Un silencio que sigue al acabar el clip no trae "silence_end".
  if (open !== undefined) found.push({ start: open, end: clip.end })
  return found
}

/** Resta `holes` de cada tramo de `spans`. */
export function subtract(spans: Span[], holes: Span[]): Span[] {
  return holes.reduce((left, h) => left.flatMap((s) => (h.end <= s.start || h.start >= s.end ? [s]
    : [{ start: s.start, end: h.start }, { start: h.end, end: s.end }].filter((r) => r.end > r.start)
  )), spans)
}

/**
 * Pausas muertas que se pueden quitar: silencio real sin palabras, mensaje, `keep` ni `cut`.
 * Con lo que queda (restos de al menos MIN_SILENCE) se conserva un margen a cada lado.
 */
export function deadPauses(clip: Pick<Clip, 'words' | 'keep' | 'message'>, quiet: Span[], cuts: Span[]): Span[] {
  const protectedSpans = [...clip.words, ...clip.keep, ...(clip.message ? [clip.message] : []), ...cuts]
  return subtract(quiet, protectedSpans)
    .filter((r) => r.end - r.start >= MIN_SILENCE - 1e-6)
    .map((r) => ({ start: r.start + PAUSE_MARGIN, end: r.end - PAUSE_MARGIN }))
}

interface Op { start: number; end: number; apply: (shot: Shot) => Shot }

/**
 * Parte los planos en los limites de `ops` y aplica cada operacion a los trozos que cubre.
 * Un trozo que continua un plano no hace paneo: la camara ya esta en su sitio.
 */
export function carve(shots: Shot[], end: number, ops: Op[]): Shot[] {
  const marks = [...new Set([...shots.map((s) => s.from), ...ops.flatMap((o) => [o.start, o.end]).filter((t) => t > shots[0].from && t < end)])].sort((a, b) => a - b)
  const pieces = marks.map((from, i): Shot => {
    const to = marks[i + 1] ?? end
    const base = shots.findLast((s) => s.from <= from) as Shot
    let piece: Shot = from === base.from || base.layout !== 'crop' ? { ...base, from } : { ...base, from, pan: false }
    for (const op of ops) if (op.start <= from && op.end >= to) piece = op.apply(piece)
    return piece
  })
  // Dos "cut" seguidos son uno solo.
  return pieces.filter((s, i) => !(s.layout === 'cut' && pieces[i - 1]?.layout === 'cut'))
}

/** Plano mas cerrado: no se anima, y en `split` solo cambia el panel de la persona. */
const closer = ({ scale, focusX }: Punch) => (shot: Shot): Shot => {
  if (shot.layout === 'crop') return { ...shot, zoom: scale, pan: false, focusX: focusX ?? shot.focusX }
  return shot.layout === 'split' ? { ...shot, zoom: scale, zoomX: focusX } : shot
}
const remove: Op['apply'] = (shot) => ({ from: shot.from, layout: 'cut' })

/**
 * Aplica pausas recortadas y punch a los planos del clip. Devuelve el clip a renderizar y las pausas quitadas;
 * el clip original se conserva aparte para informar de los `cut` manuales y comprobar la camara.
 */
export function editClip(clip: Clip, quiet: Span[]): { clip: Clip; pauses: Span[] } {
  const cuts = clip.shots.flatMap((s, i) => (s.layout === 'cut' ? [{ start: s.from, end: clip.shots[i + 1]?.from ?? clip.end }] : []))
  const pauses = clip.pauses ? deadPauses(clip, quiet, cuts) : []
  // Pegado a un cambio de plano, el punch empieza o acaba justo en el: si no, parpadea un fotograma suelto.
  const edges = [clip.start, ...clip.shots.slice(1).map((s) => s.from), clip.end]
  const near = (t: number) => edges.find((e) => Math.abs(e - t) < 0.2) ?? t
  const ops: Op[] = [
    ...clip.punch.map((p) => ({ start: near(p.start), end: near(p.end), apply: closer(p) })),
    // El corte va el ultimo: lo que se quita no necesita zoom.
    ...pauses.map((p) => ({ ...p, apply: remove })),
  ]
  // El primer plano se ve desde el inicio del clip aunque su `from` no coincida justo.
  const shots = clip.shots.map((s, i) => (i ? s : { ...s, from: clip.start }))
  return { clip: { ...clip, shots: ops.length ? carve(shots, clip.end, ops) : clip.shots }, pauses }
}

/**
 * Tramo mas largo del clip final sin cambio visual: nuevo plano, punch, cut, pausa o corte del propio video.
 * `sceneTimes` son cortes del video original; se pasan al tiempo del clip final.
 */
export function longestStill(segments: Segment[], duration: number, clipStart: number, sceneTimes: number[]): { from: number; to: number } {
  const changes = new Set<number>([0, duration])
  for (const s of segments) {
    changes.add(s.at)
    for (const t of sceneTimes) {
      const rel = t - clipStart
      if (rel > s.start && rel < s.end) changes.add(s.at + rel - s.start)
    }
  }
  const sorted = [...changes].sort((a, b) => a - b)
  return sorted.slice(1).reduce((best, t, i) => (t - sorted[i] > best.to - best.from ? { from: sorted[i], to: t } : best), { from: 0, to: 0 })
}
