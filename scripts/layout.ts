import type { Clip, MediaInfo, Rect, VisibleShot, Word } from './types.ts'

export const WIDTH = 1080
export const HEIGHT = 1920
/** Duracion maxima del clip final: tras `cut` y pausas recortadas. */
export const MAX_SECONDS = 30

/**
 * Margenes que tapa la interfaz, tomando el mas estricto de cada lado entre Reels, Shorts y TikTok.
 * Ninguna app publica medidas para videos organicos; son las que recomiendan para anuncios.
 */
export const SAFE = { top: 288, bottom: 1248, left: 65, right: 888 }
/** El texto va centrado, asi que lo limita el lado con menos margen (los botones de la derecha). */
export const TEXT_WIDTH = 2 * Math.min(WIDTH / 2 - SAFE.left, SAFE.right - WIDTH / 2)

export const CAPTION_HEIGHT = 180 // dos lineas
export const CAPTION_RANGE = { min: SAFE.top + CAPTION_HEIGHT / 2, max: SAFE.bottom - CAPTION_HEIGHT / 2 }

/** En `split` la pantalla compartida acaba antes de la descripcion del video. */
const CONTENT_BOTTOM = 1560
const MIN_CAM_HEIGHT = 576
/** En `fit` la imagen acaba donde empiezan los subtitulos, que terminan en el borde de la zona segura. */
const FIT_BOTTOM = SAFE.bottom - CAPTION_HEIGHT

/** En un punch el plano se cierra sobre la persona, algo por encima del centro para no cortar la cabeza. */
const PUNCH_ANCHOR = 0.35
const PAN_SECONDS = 0.8
const even = (n: number) => Math.round(n / 2) * 2

export type Source = Pick<MediaInfo, 'width' | 'height' | 'fps' | 'fpsArg'>

/** Reparte el alto entre persona, texto y pantalla sin que se superpongan. */
export function splitGeometry(info: Source, content: Rect): { cam: number; contentTop: number; contentHeight: number } {
  const natural = (WIDTH * content.h * info.height) / (content.w * info.width)
  const contentHeight = even(Math.min(natural, CONTENT_BOTTOM - CAPTION_HEIGHT - MIN_CAM_HEIGHT))
  // Con contenido muy apaisado sube el bloque: los subtitulos van justo encima y no pueden salir de la zona segura.
  const contentTop = Math.min(CONTENT_BOTTOM - contentHeight, SAFE.bottom)
  return { cam: even(contentTop - CAPTION_HEIGHT), contentTop, contentHeight }
}

/** Centro vertical de los subtitulos en un plano. */
export function captionCenter(info: Source, shot: VisibleShot): number {
  if (shot.layout === 'split') return splitGeometry(info, shot.content).contentTop - CAPTION_HEIGHT / 2
  if (shot.layout === 'fit') return SAFE.bottom - CAPTION_HEIGHT / 2
  return Math.round(shot.captionY * HEIGHT)
}

/** Tramo visible: `start` y `end` en segundos desde clip.start; `at`, donde empieza en el clip final. */
export interface Segment { shot: VisibleShot; start: number; end: number; at: number }

/** Coloca en el clip final los planos visibles, saltando los `cut`. */
export function timeline(info: Pick<Source, 'fps'>, clip: Pick<Clip, 'start' | 'end' | 'shots'>): { segments: Segment[]; duration: number; seconds: number } {
  // Medio fotograma de margen para que el corte caiga justo en el cambio de plano.
  const starts = clip.shots.map((s, i) => (i === 0 ? 0 : Math.max(0, s.from - clip.start - 0.5 / info.fps)))
  const main = clip.shots.flatMap((shot, i) => (shot.layout === 'cut' ? [] : [{ shot, start: starts[i], end: starts[i + 1] ?? clip.end - clip.start }]))
  let at = 0
  const segments = main.flatMap((s): Segment[] => {
    // Se alinea a fotogramas enteros para que imagen, audio y subtitulos sumen lo mismo.
    const frames = Math.ceil(s.end * info.fps - 1e-6) - Math.ceil(s.start * info.fps - 1e-6)
    // Un tramo mas corto que un fotograma (un punch pegado a un cambio de plano) no contiene ninguno.
    if (frames < 1) return []
    const placed = { ...s, at }
    at += frames / info.fps
    return [placed]
  })
  const seconds = segments.reduce((n, s) => n + s.end - s.start, 0)
  // Un clip de justo MAX_SECONDS no puede pasarse por redondear a fotogramas (29.97 fps).
  const duration = seconds <= MAX_SECONDS + 0.001 ? Math.min(at, Math.floor(MAX_SECONDS * info.fps + 1e-6) / info.fps) : at
  return { segments, duration, seconds }
}

/** Pasa las palabras al tiempo del clip final y descarta las que caen en un tramo eliminado. */
export function visibleWords(clip: Pick<Clip, 'start' | 'words'>, segments: Segment[]): Word[] {
  return segments.flatMap(({ start, end, at }) =>
    clip.words
      .map((w) => ({ ...w, start: w.start - clip.start, end: w.end - clip.start }))
      .filter((w) => (w.start + w.end) / 2 >= start && (w.start + w.end) / 2 < end)
      .map((w) => ({ ...w, start: Math.max(w.start, start) - start + at, end: Math.min(w.end, end) - start + at })))
}

/** Expresion de ffmpeg que cambia de valor al empezar cada plano. */
export function stepExpr(starts: number[], values: number[]): string {
  return values.slice(1).reduce((expr, v, i) => `if(lt(t,${starts[i + 1].toFixed(4)}),${expr},${v})`, String(values[0]))
}

/** Compone cada plano por separado y los une; el resultado es [base]. */
export function layoutFilters(info: Source, segments: Segment[]): string[] {
  const n = segments.length
  const filters = [`[0:v]fps=${info.fpsArg},split=${n}${segments.map((_, i) => `[s${i}]`).join('')}`]
  segments.forEach(({ shot, start, end }, i) => {
    filters.push(`[s${i}]trim=start=${start.toFixed(4)}:end=${end.toFixed(4)},setpts=PTS-STARTPTS[t${i}]`)
    filters.push(...shotFilters(info, shot, segments[i - 1]?.shot, i))
  })
  filters.push(`${segments.map((_, i) => `[o${i}]`).join('')}concat=n=${n}:v=1:a=0[base]`)
  return filters
}

/** Audio de los mismos tramos, con microfundidos para que los saltos no chasqueen; el resultado es [sound]. */
export function audioFilters(segments: Segment[]): string[] {
  const n = segments.length
  return [
    `[0:a:0]asplit=${n}${segments.map((_, i) => `[as${i}]`).join('')}`,
    ...segments.map(({ start, end, at }, i) => {
      const length = (segments[i + 1]?.at ?? at + end - start) - at
      const jumpIn = i > 0 && start - segments[i - 1].end > 0.001
      const jumpOut = i + 1 < n && segments[i + 1].start - end > 0.001
      const fades = `${jumpIn ? ',afade=t=in:d=0.015' : ''}${jumpOut ? `,afade=t=out:st=${Math.max(0, length - 0.015).toFixed(4)}:d=0.015` : ''}`
      return `[as${i}]atrim=start=${start.toFixed(4)}:duration=${length.toFixed(4)},asetpts=PTS-STARTPTS${fades}[ao${i}]`
    }),
    `${segments.map((_, i) => `[ao${i}]`).join('')}concat=n=${n}:v=0:a=1[sound]`,
  ]
}

/** Ventana mas cerrada alrededor de `focusX` (o del centro) sin salir de la zona; arriba queda menos margen que abajo. */
export function zoomRect(r: Rect, zoom = 1, focusX = r.x + r.w / 2): Rect {
  if (zoom <= 1) return r
  const w = r.w / zoom
  const h = r.h / zoom
  return { x: Math.min(r.x + r.w - w, Math.max(r.x, focusX - w / 2)), y: r.y + (r.h - h) * PUNCH_ANCHOR, w, h }
}

function shotFilters(info: Source, shot: VisibleShot, previous: VisibleShot | undefined, i: number): string[] {
  if (shot.layout === 'crop') {
    const zoom = shot.zoom ?? 1
    const full = Math.min(info.width, even((info.height * WIDTH) / HEIGHT))
    const w = zoom > 1 ? even(full / zoom) : full
    const h = Math.min(info.height, even((w * HEIGHT) / WIDTH))
    const x = (s: { focusX: number }) => Math.round(Math.min(info.width - w, Math.max(0, s.focusX * info.width - w / 2)))
    const to = x(shot)
    // Con `pan`, la camara se desliza desde el foco anterior en vez de saltar.
    const from = shot.pan && previous?.layout === 'crop' ? x(previous) : to
    const expr = from === to ? to : `${from}+(${to - from})*min(1,t/${PAN_SECONDS})`
    return [`[t${i}]crop=${w}:${h}:x='${expr}':y=${zoom > 1 ? `(ih-oh)*${PUNCH_ANCHOR}` : '(ih-oh)/2'},scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1[o${i}]`]
  }
  const background = `scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=14,eq=brightness=-0.15,scale=${WIDTH}:${HEIGHT},setsar=1`
  const contain = (h: number) => `scale=${WIDTH}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1`
  if (shot.layout === 'fit') {
    return [
      `[t${i}]split[bg${i}][fg${i}]`,
      `[bg${i}]${background}[b${i}]`,
      `[fg${i}]${cropRect(info, shot.content)},${contain(FIT_BOTTOM)}[f${i}]`,
      `[b${i}][f${i}]overlay=(W-w)/2:${FIT_BOTTOM}-h[o${i}]`,
    ]
  }
  const { cam, contentTop, contentHeight } = splitGeometry(info, shot.content)
  return [
    `[t${i}]split=3[bg${i}][c${i}][k${i}]`,
    `[bg${i}]${background}[b${i}]`,
    // La persona llena su panel; si sobra alto se recorta mas por abajo que por la cabeza.
    `[c${i}]${cropRect(info, zoomRect(shot.cam, shot.zoom, shot.zoomX))},scale=${WIDTH}:${cam}:force_original_aspect_ratio=increase:flags=lanczos,crop=${WIDTH}:${cam}:(iw-ow)/2:(ih-oh)*0.3,setsar=1[p${i}]`,
    `[k${i}]${cropRect(info, shot.content)},${contain(contentHeight)}[q${i}]`,
    `[b${i}][p${i}]overlay=0:0[r${i}]`,
    `[r${i}][q${i}]overlay=(W-w)/2:${contentTop}+(${contentHeight}-h)/2[o${i}]`,
  ]
}

export function cropRect(info: Pick<Source, 'width' | 'height'>, r: Rect): string {
  const w = Math.max(2, Math.floor((r.w * info.width) / 2) * 2)
  const h = Math.max(2, Math.floor((r.h * info.height) / 2) * 2)
  const x = Math.min(info.width - w, Math.round(r.x * info.width))
  const y = Math.min(info.height - h, Math.round(r.y * info.height))
  return `crop=${w}:${h}:${x}:${y}`
}
