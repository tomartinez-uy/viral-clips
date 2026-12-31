import type { Folder } from './folder.ts'

export interface Word { text: string; start: number; end: number }
export interface Line { start: number; end: number; text: string }
export interface WordGroup { words: Word[]; start: number; end: number }

/** Contenido de video.json. */
export interface Video {
  id: string
  title: string
  channel: string
  url: string
  duration: number
  language: string
  /** false con subtitulos manuales: el tiempo por palabra es aproximado. */
  wordTimings: boolean
  words: Word[]
}

export type Time = number | string
/** `reaction`: alguien comenta lo que ve o juega en pantalla; debe verse siempre. */
export type Format = 'standard' | 'reaction'
/** Zona del fotograma original, en fracciones de 0 a 1. */
export interface Rect { x: number; y: number; w: number; h: number }

/** Contenido de clips.json, tal como se escribe a mano: sin validar. */
export interface PlanInput {
  format?: string
  clips: ClipInput[]
  replacements?: Record<string, string>
  style?: Style
}
export interface ClipInput {
  format?: string
  title?: string
  /** Texto y hashtags del post; solo lo usa `publish`. */
  description?: string
  start: Time
  end: Time
  /** Mensaje del chat o voz sintetica que da contexto: nunca se corta. `false`: el clip no depende de ninguno. */
  message?: { from: Time; to: Time } | false
  layout?: string
  focusX?: number
  captionY?: number
  cam?: Rect
  content?: Rect
  shots?: ShotInput[]
  /** Tramos del video original que no se tocan al recortar pausas (pausas comicas, reacciones mudas). */
  keep?: { from: Time; to: Time }[]
  /** false: no recorta las pausas muertas de este clip. */
  pauses?: boolean
  /** Corte seco a un plano mas cerrado durante el tramo; `scale` de 1.05 a 1.3 (1.15 por defecto); `focusX`, donde esta la cara. */
  punch?: { from: Time; to: Time; scale?: number; focusX?: number }[]
}
export interface ShotInput {
  from?: Time
  layout?: string
  focusX?: number
  captionY?: number
  pan?: boolean
  cam?: Rect
  content?: Rect
}
export interface Style { accent?: string; uppercase?: boolean; captionY?: number }

/** Clip validado y ajustado a palabras completas. */
export interface Clip {
  number: number
  /** Numero con dos cifras: "01". */
  id: string
  name: string
  title: string
  start: number
  end: number
  words: Word[]
  shots: Shot[]
  /** undefined: nadie indico si el clip depende de un mensaje. */
  message?: Span | false
  keep: Span[]
  pauses: boolean
  punch: Punch[]
}
export interface Span { start: number; end: number }
export interface Punch extends Span { scale: number; focusX?: number }
/** `zoom` (1.05-1.3) solo lo ponen los punch: el plano se cierra durante ese tramo. */
export type Shot = { from: number } & (
  | { layout: 'crop'; focusX: number; captionY: number; pan: boolean; zoom?: number }
  | { layout: 'fit'; content: Rect }
  | { layout: 'cut' }
  | { layout: 'split'; cam: Rect; content: Rect; zoom?: number; zoomX?: number }
)
/** Plano que se ve en el clip final (todos menos `cut`). */
export type VisibleShot = Exclude<Shot, { layout: 'cut' }>

export interface Plan {
  video: Video
  clips: Clip[]
  style: Style
  folder: Folder
  /** Todos los clips de clips.json, aunque --only elija algunos. */
  numbers: number[]
}

export interface MediaInfo {
  width: number
  height: number
  fps: number
  fpsArg: string
  hasAudio: boolean
  duration: number
}

/** Subtitulos json3 de YouTube. */
export interface Json3 {
  events?: { tStartMs?: number; dDurationMs?: number; aAppend?: number; segs?: { utf8?: string; tOffsetMs?: number }[] }[]
}

/** Salida de `whisper-cli -ojf`; tiempos en milisegundos. */
export interface WhisperJson {
  transcription: { text: string; tokens: { text: string; p: number; offsets: { from: number; to: number } }[] }[]
}

/** Campos de `yt-dlp -J` que usamos. */
export interface YtInfo {
  _type?: string
  id: string
  title: string
  channel: string
  webpage_url: string
  duration: number
  is_live?: boolean
  language?: string | null
  subtitles?: Record<string, unknown>
  automatic_captions?: Record<string, unknown>
  chapters?: { start_time: number; title: string }[] | null
  heatmap?: Heat[] | null
}
export interface Heat { start_time: number; end_time: number; value: number }
