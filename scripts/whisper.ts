import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { WhisperJson, Word } from './types.ts'
import { run } from './util.ts'

export const MODEL = process.env.WHISPER_MODEL ?? path.join(homedir(), '.cache', 'whisper', 'ggml-large-v3-turbo-q5_0.bin')
export const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin'

/** Texto que YouTube oculta con [ __ ]. */
export const CENSORED = '****'
export const isCensored = (word: Pick<Word, 'text'>) => word.text.includes(CENSORED)

export async function whisperReady(): Promise<string> {
  await run('whisper-cli', ['--help']).catch(() => {
    throw new Error('falta (macOS: brew install whisper.cpp)')
  })
  if (!existsSync(MODEL)) throw new Error(`falta el modelo. Descargalo: curl -L --create-dirs -o "${MODEL}" ${MODEL_URL}`)
  return 'ok'
}

/** Transcribe en local, sin censura, el audio de `media` (video o audio). */
export async function transcribe(media: string, language: string, workDir: string): Promise<Word[]> {
  const base = path.join(workDir, 'whisper')
  try {
    await run('ffmpeg', ['-v', 'error', '-y', '-i', media, '-vn', '-ar', '16000', '-ac', '1', `${base}.wav`])
    // Sin contexto previo (-mc 0): en audios largos evita que se quede repitiendo una frase.
    await run('whisper-cli', ['-m', MODEL, '-l', language.split('-')[0], '-f', `${base}.wav`, '-mc', '0', '-np', '-ojf', '-of', base])
    return parseWhisper(JSON.parse(await readFile(`${base}.json`, 'utf8')) as WhisperJson)
  } finally {
    await Promise.all(['wav', 'json'].map((ext) => rm(`${base}.${ext}`, { force: true })))
  }
}

/** Une los fragmentos de palabra de whisper. Descarta acotaciones como [Musica] y lo que transcribe con poca seguridad. */
export function parseWhisper(data: WhisperJson): Word[] {
  const words: Word[] = []
  for (const segment of data.transcription) {
    const tokens = segment.tokens.filter((t) => !/^\[_.*\]$/.test(t.text))
    const sure = tokens.reduce((n, t) => n + t.p, 0) / (tokens.length || 1)
    if (sure < 0.5 || /^\s*[[(*♪].*[\])*♪]\s*$/.test(segment.text)) continue
    if (INVENTED.test(segment.text)) continue
    const own: Word[] = []
    for (const { text, offsets } of tokens) {
      const last = own.at(-1)
      if (last && !text.startsWith(' ')) {
        last.text += text
        last.end = Math.max(last.end, offsets.to / 1000)
      } else own.push({ text: text.trim(), start: offsets.from / 1000, end: offsets.to / 1000 })
    }
    words.push(...own.filter((w) => /[\p{L}\p{N}]/u.test(w.text)))
  }
  return words
}

/** Frases que whisper inventa cuando solo hay musica o silencio. */
const INVENTED = /amara\.org|subt\u00edtulos (realizados|por|creados)|^\W*(suscr\u00edbete al canal|gracias por ver el video)\W*$/i

const key = (text: string) => text.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Misma palabra, o casi: cada transcripcion escribe los nombres y el argot a su manera. */
function similar(a: string, b: string): boolean {
  const [x, y] = [key(a), key(b)]
  return x === y || (x.length > 4 && y.length > 4 && x.slice(0, 4) === y.slice(0, 4))
}

/** Parejas [i, j] de palabras iguales, en orden y cercanas en el tiempo (subsecuencia comun mas larga). */
function align(a: Word[], b: Word[]): [number, number][] {
  const same = (i: number, j: number) => !isCensored(a[i]) && Math.abs(a[i].start - b[j].start) < 2 && similar(a[i].text, b[j].text)
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) best[i][j] = same(i, j) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1])
  }
  const pairs: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (same(i, j)) pairs.push([i++, j++])
    else if (best[i + 1][j] >= best[i][j + 1]) i++
    else j++
  }
  return pairs
}

/** Coloca las palabras de `texts` en [start, end], conservando sus tiempos si caben. */
function place(texts: Word[], start: number, end: number): Word[] {
  const fits = texts.every((w, i) => w.start >= start - 0.05 && w.end <= end + 0.05 && w.end - w.start > 0.03 && w.start >= (texts[i - 1]?.end ?? 0) - 0.01)
  const chars = texts.reduce((n, w) => n + w.text.length, 0)
  let at = start
  return texts.map((w) => {
    if (fits) return { ...w }
    const from = at
    at += ((end - start) * w.text.length) / chars
    return { text: w.text, start: Math.round(from * 1000) / 1000, end: Math.round(at * 1000) / 1000 }
  })
}

const AROUND = 8
const GAP = 1.2

/**
 * Completa los subtitulos de YouTube con la transcripcion local:
 * - pone la palabra real donde YouTube la oculto;
 * - agrega lo que YouTube no transcribio, como los mensajes leidos por una voz sintetica.
 * El resto queda igual: YouTube mide mejor el tiempo de cada palabra.
 */
export function mergeWords(youtube: Word[], local: Word[]): Word[] {
  const out: Word[] = []
  for (let i = 0; i < youtube.length; i++) {
    if (!isCensored(youtube[i])) {
      out.push(youtube[i])
      continue
    }
    const from = Math.max(0, i - AROUND)
    const a = youtube.slice(from, i + AROUND + 1)
    const b = local.filter((w) => w.start > a[0].start - 2 && w.start < a[a.length - 1].start + 2)
    const pairs = align(a, b)
    const before = pairs.findLast(([k]) => from + k < i)
    const after = pairs.find(([k]) => from + k > i)
    const first = before ? from + before[0] + 1 : -1
    const last = after ? from + after[0] - 1 : -1
    const found = before && after ? b.slice(before[1] + 1, after[1]) : []
    const size = last - first + 1
    if (!found.length || found.length < size - 1 || found.length > size + 3 || first < i - 4 || last > i + 4) {
      // Las dos versiones difieren demasiado: sirve solo la palabra pegada a una coincidencia.
      const only = before && first === i ? b[before[1] + 1] : after && last === i ? b[after[1] - 1] : undefined
      const taken = pairs.some(([, k]) => b[k] === only)
      out.push(only && !taken && Math.abs(only.start - youtube[i].start) < 1.5 ? { ...youtube[i], text: only.text } : youtube[i])
      continue
    }
    // Entre dos palabras que coinciden, la version local sustituye el tramo entero.
    while (out.length && out[out.length - 1].start >= youtube[first].start) out.pop()
    out.push(...place(found, youtube[first].start, Math.max(youtube[last].end, Math.min(youtube[last + 1].start, youtube[last].start + 0.6))))
    i = last
  }
  return fillGaps(out, local)
}

function fillGaps(words: Word[], local: Word[]): Word[] {
  const added = [-1, ...words.keys()].flatMap((i) => {
    const start = words[i]?.end ?? 0
    const end = words[i + 1]?.start ?? Infinity
    if (end - start < GAP) return []
    // Las palabras vecinas aparecen en las dos transcripciones con tiempos algo distintos: solo cuenta lo que queda entre ellas.
    const a = words.slice(Math.max(0, i + 1 - AROUND), i + 1 + AROUND)
    const b = local.filter((w) => w.start > start - 4 && w.start < end + 4)
    const pairs = align(a, b)
    const split = Math.min(AROUND, i + 1)
    const from = pairs.findLast(([k]) => k < split)?.[1] ?? -1
    const to = pairs.find(([k]) => k >= split)?.[1] ?? b.length
    const inside = b.slice(from + 1, to).filter((w) => w.start >= start + 0.05 && w.end <= end - 0.05 && w.end > w.start)
    return inside.length > 1 ? inside : []
  })
  return [...words, ...added].sort((x, y) => x.start - y.start)
}
