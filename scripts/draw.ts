import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas'
import { fileURLToPath } from 'node:url'
import type { Clip, Style } from './types.ts'
import { CAPTION_HEIGHT, TEXT_WIDTH, WIDTH } from './layout.ts'
import { groupWords } from './transcript.ts'

interface Token { text: string; i: number }
interface PlacedToken extends Token { x: number; w: number }
interface TextLine { words: PlacedToken[]; width: number }

const FONT = 'ViralClips'
for (const subset of ['latin', 'latin-ext', 'cyrillic']) {
  const file = fileURLToPath(import.meta.resolve(`@fontsource/montserrat/files/montserrat-${subset}-900-normal.woff2`))
  if (!GlobalFonts.registerFromPath(file, FONT)) throw new Error(`No pude cargar la fuente ${file}`)
}
// Las fuentes del sistema cubren lo que Montserrat no trae (CJK, arabe, emoji).
export const font = (size: number) => `900 ${size}px ${FONT}, "Arial Unicode MS", "Noto Sans CJK SC", sans-serif`

export const STRIP = 240 // franja transparente donde se dibujan los subtitulos; incluye sombra y animacion
const CAPTION_SIZE = Math.floor((CAPTION_HEIGHT - 14) / 2 / 1.15)

export function wrap(ctx: SKRSContext2D, tokens: Token[], maxWidth: number): TextLine[] {
  const space = ctx.measureText(' ').width
  const lines: TextLine[] = []
  let line: TextLine | undefined
  for (const token of tokens) {
    const w = ctx.measureText(token.text).width
    if (!line || line.width + space + w > maxWidth) {
      line = { words: [], width: 0 }
      lines.push(line)
    }
    const x = line.words.length ? line.width + space : 0
    line.words.push({ ...token, x, w })
    line.width = x + w
  }
  return lines
}

/** Reduce el cuerpo hasta que el texto quepa en ancho y numero de lineas. */
function fit(ctx: SKRSContext2D, tokens: Token[], size: number, maxWidth: number, maxLines: number): { size: number; lines: TextLine[] } {
  for (; ; size -= 4) {
    ctx.font = font(size)
    const lines = wrap(ctx, tokens, maxWidth)
    if ((lines.length <= maxLines && lines.every((l) => l.width <= maxWidth)) || size <= 28) return { size, lines: balance(ctx, tokens, lines, maxWidth) }
  }
}

/** Estrecha el margen mientras no aumenten las lineas, para no dejar una palabra suelta. */
function balance(ctx: SKRSContext2D, tokens: Token[], lines: TextLine[], maxWidth: number): TextLine[] {
  for (let width = maxWidth - 20; width > 0; width -= 20) {
    const tighter = wrap(ctx, tokens, width)
    if (tighter.length > lines.length || tighter.some((l) => l.width > width)) break
    lines = tighter
  }
  return lines
}

/** En pantalla sobran las comillas y la puntuacion final; ¿? ¡! … si aportan. */
export function displayText(text: string, uppercase: boolean): string {
  const bare = text.replace(/["“”«»]/g, '').replace(/(?<!\.)[.,;:]$/, '') || text
  return uppercase ? bare.toLocaleUpperCase() : bare
}

function drawCaption(texts: string[], active: number, scale: number, accent: string): Buffer {
  const canvas = createCanvas(WIDTH, STRIP)
  const ctx = canvas.getContext('2d')
  const { size, lines } = fit(ctx, texts.map((text, i) => ({ text, i })), CAPTION_SIZE, TEXT_WIDTH - CAPTION_SIZE * 0.2, 2)
  ctx.translate(WIDTH / 2, STRIP / 2)
  ctx.scale(scale, scale)
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  const each = (paint: (w: PlacedToken, x: number, y: number) => void) => lines.forEach((line, row) => {
    const y = (row - (lines.length - 1) / 2) * size * 1.15
    for (const w of line.words) paint(w, w.x - line.width / 2, y)
  })
  ctx.strokeStyle = '#000'
  ctx.lineWidth = size * 0.2
  ctx.shadowColor = 'rgba(0,0,0,.55)'
  ctx.shadowBlur = 16
  ctx.shadowOffsetY = 6
  each((w, x, y) => ctx.strokeText(w.text, x, y))
  ctx.shadowColor = 'transparent'
  each((w, x, y) => {
    ctx.fillStyle = w.i === active ? accent : '#fff'
    ctx.fillText(w.text, x, y)
  })
  return Buffer.from(ctx.getImageData(0, 0, WIDTH, STRIP).data.buffer)
}

/** Genera un fotograma RGBA por cada fotograma del clip; reutiliza los que no cambian. */
export function* captionFrames(
  clip: Pick<Clip, 'start' | 'end' | 'words'>, fps: number, { accent = '#FFE600', uppercase = true }: Style = {},
): Generator<Buffer> {
  const blank = Buffer.alloc(WIDTH * STRIP * 4)
  const groups = groupWords(clip.words)
  const total = Math.ceil((clip.end - clip.start) * fps)
  let index = 0
  let key = ''
  let frame: Buffer = blank
  for (let n = 0; n < total; n++) {
    const t = clip.start + n / fps
    while (index < groups.length && t >= groups[index].end) index++
    const group = groups[index]
    if (!group || t < group.start) {
      key = ''
      yield blank
      continue
    }
    const age = Math.floor((t - group.start) * fps + 1e-6)
    const scale = [0.86, 1.05][age] ?? 1
    const active = group.words.findLastIndex((w) => t >= w.start)
    const nextKey = `${index}/${active}/${scale}`
    if (nextKey !== key) {
      key = nextKey
      frame = drawCaption(group.words.map((w) => displayText(w.text, uppercase)), active, scale, accent)
    }
    yield frame
  }
}
