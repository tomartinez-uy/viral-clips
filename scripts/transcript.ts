import type { Heat, Json3, Line, Word, WordGroup } from './types.ts'

/** Convierte los subtitulos json3 de YouTube en palabras {text, start, end} (segundos). */
export function parseJson3(data: Json3): Word[] {
  const words: Word[] = []
  for (const event of data.events ?? []) {
    if (!event.segs || event.aAppend) continue
    const base = event.tStartMs ?? 0
    const eventEnd = base + (event.dDurationMs ?? 0)
    // Los subtitulos automaticos traen un segmento por palabra; los manuales, la frase entera.
    const timed = event.segs.some((s) => s.tOffsetMs)
    const segs = timed ? event.segs : [{ utf8: event.segs.map((s) => s.utf8 ?? '').join('') }]
    segs.forEach((seg, i) => {
      const start = base + (seg.tOffsetMs ?? 0)
      const next = segs[i + 1]
      const limit = next ? base + (next.tOffsetMs ?? 0) : timed ? Infinity : eventEnd
      const tokens = clean(seg.utf8 ?? '').split(/\s+/).filter((t) => /[\p{L}\p{N}*]/u.test(t))
      const chars = tokens.reduce((n, t) => n + t.length, 0)
      const span = Math.min(limit - start, timed ? chars * 90 + 150 : Infinity)
      let at = start
      for (const text of tokens) {
        const length = (span * text.length) / chars
        words.push({ text, start: at / 1000, end: (at + length) / 1000 })
        at += length
      }
    })
  }
  words.sort((a, b) => a.start - b.start)
  words.forEach((w, i) => {
    const next = words[i + 1]
    if (next) w.end = Math.min(w.end, Math.max(next.start, w.start + 0.04))
    w.start = round(w.start)
    w.end = round(w.end)
  })
  return words
}

const round = (n: number) => Math.round(n * 1000) / 1000

function clean(text: string): string {
  return text
    .replace(/[​‎‏﻿]/g, '')
    .replace(/\[[\s ]*_+[\s ]*\]/g, '****') // palabrota censurada por YouTube
    .replace(/\[[^\]]*\]|♪|>>|^\s*\([^()]*\)\s*$/g, ' ') // [Musica], (Risas) a solas, cambio de hablante
}

/** Agrupa palabras en lineas legibles para elegir los cortes. */
export function toLines(words: Word[]): Line[] {
  const lines: Line[] = []
  let line: Word[] = []
  words.forEach((word, i) => {
    line.push(word)
    const next = words[i + 1]
    const pause = next ? next.start - word.end : Infinity
    const sentenceEnd = /[.?!…]["”»)]?$/.test(word.text)
    if (pause > 0.7 || (sentenceEnd && line.length >= 4) || line.length >= 18) {
      lines.push({ start: line[0].start, end: word.end, text: line.map((w) => w.text).join(' ') })
      line = []
    }
  })
  return lines
}

/** Ajusta el corte a palabras completas para no empezar ni acabar a media silaba. */
export function snap(words: Word[], start: number, end: number, duration = Infinity): { start: number; end: number; words: Word[] } {
  const near = (key: 'start' | 'end', t: number) => words.reduce((best, w, i) => (Math.abs(w[key] - t) < Math.abs(words[best][key] - t) ? i : best), 0)
  if (!words.length) return { start, end: Math.min(end, duration), words: [] }
  const first = near('start', start)
  const last = near('end', end)
  if (last < first) throw new Error(`No hay palabras entre ${start}s y ${end}s`)
  // Si el corte cae lejos de cualquier palabra (musica, silencio), se respeta el pedido.
  const snapStart = Math.abs(words[first].start - start) < 2
  const snapEnd = Math.abs(words[last].end - end) < 2
  const prevEnd = words[first - 1]?.end ?? 0
  const nextStart = words[last + 1]?.start ?? Infinity
  const from = snapStart ? Math.max(0, Math.min(words[first].start, Math.max(prevEnd, words[first].start - 0.15))) : start
  const to = snapEnd ? Math.max(words[last].end, Math.min(nextStart - 0.03, words[last].end + 0.4)) : end
  return {
    start: round(from),
    end: round(Math.min(to, duration)),
    words: words.filter((w) => w.start >= from - 0.001 && w.start < to - 0.01),
  }
}

/** Trocea en grupos cortos: lo que se lee de un vistazo en el movil. */
export function groupWords(words: Word[], { maxWords = 4, maxChars = 24 } = {}): WordGroup[] {
  const groups: Word[][] = []
  let group: Word[] = []
  words.forEach((word, i) => {
    group.push(word)
    const next = words[i + 1]
    const chars = group.reduce((n, w) => n + w.text.length + 1, 0)
    if (
      !next || group.length >= maxWords || chars + next.text.length > maxChars ||
      next.start - word.end > 0.5 || /[.?!…,;:]["”»)]?$/.test(word.text)
    ) {
      groups.push(group)
      group = []
    }
  })
  return groups.map((g, i) => {
    const next = groups[i + 1]
    const end = g[g.length - 1].end
    // Mantiene el texto en las pausas cortas para que no parpadee.
    return { words: g, start: g[0].start, end: next && next[0].start - end < 0.6 ? next[0].start : end + 0.25 }
  })
}

/** Picos de "lo mas reproducido": tramos locales por encima del resto. */
export function heatPeaks(heatmap: Heat[] | null | undefined, count = 8): { start: number; end: number; value: number }[] {
  if (!heatmap?.length) return []
  return heatmap
    .filter((h, i) => i > 1 && h.value >= (heatmap[i - 1]?.value ?? 0) && h.value >= (heatmap[i + 1]?.value ?? 0))
    .sort((a, b) => b.value - a.value)
    .slice(0, count)
    .map((h) => ({ start: h.start_time, end: h.end_time, value: h.value }))
}
