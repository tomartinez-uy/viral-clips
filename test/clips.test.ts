import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { folder, folderName, openFolder, recordRendered } from '../scripts/folder.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupWords, heatPeaks, parseJson3, snap } from '../scripts/transcript.ts'
import { pickTrack } from '../scripts/fetch.ts'
import { normalizeClip, replaceWord } from '../scripts/plan.ts'
import { captionFrames, displayText } from '../scripts/draw.ts'
import { CAPTION_HEIGHT, captionCenter, layoutFilters, SAFE, splitGeometry, timeline, visibleWords } from '../scripts/layout.ts'
import { context, pickCuts } from '../scripts/inspect.ts'
import type { Shot, VisibleShot } from '../scripts/types.ts'
import { pool, slugify, toSeconds } from '../scripts/util.ts'
import { mergeWords, parseWhisper } from '../scripts/whisper.ts'

const auto = {
  events: [
    { tStartMs: 0, dDurationMs: 9000 },
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'hola' }, { utf8: ' a', tOffsetMs: 400 }, { utf8: ' todos', tOffsetMs: 600 }] },
    { tStartMs: 2500, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: '[M\u00fasica]' }] },
    { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: '>> qu\u00e9' }, { utf8: ' [ __ ]', tOffsetMs: 300 }] },
  ],
}
const words = 'uno dos tres. cuatro cinco seis siete ocho nueve'.split(' ').map((text, i) => ({ text, start: 10 + i, end: 10.6 + i }))

test('subtitulos automaticos: tiempo por palabra, sin ruido', () => {
  const w = parseJson3(auto)
  assert.deepEqual(w.map((x) => x.text), ['hola', 'a', 'todos', 'qu\u00e9', '****'])
  assert.equal(w[1].start, 1.4)
  assert.ok(w[1].end <= w[2].start)
  assert.ok(w.every((x) => x.end > x.start))
})

test('subtitulos manuales: reparte la frase por longitud', () => {
  const w = parseJson3({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'aaaa\nbbbbbb' }] }] })
  assert.deepEqual(w, [{ text: 'aaaa', start: 0, end: 0.4 }, { text: 'bbbbbb', start: 0.4, end: 1 }])
})

test('subtitulos manuales: ignora acotaciones como (Risas)', () => {
  const w = parseJson3({ events: [{ tStartMs: 0, dDurationMs: 900, segs: [{ utf8: '(Risas)' }] }, { tStartMs: 1000, dDurationMs: 900, segs: [{ utf8: 'sigue (casi) igual' }] }] })
  assert.deepEqual(w.map((x) => x.text), ['sigue', '(casi)', 'igual'])
})

test('snap no corta palabras ni invade las vecinas', () => {
  const c = snap(words, 12.2, 14.4)
  assert.deepEqual(c.words.map((w) => w.text), ['tres.', 'cuatro', 'cinco'])
  assert.ok(c.start >= 11.6 && c.start <= 12)
  assert.ok(c.end >= 14.6 && c.end < 15)
})

test('groupWords corta en puntuacion, pausa y tamaño', () => {
  const tight = words.map((w, i) => ({ ...w, start: i * 0.3, end: i * 0.3 + 0.3 }))
  assert.deepEqual(groupWords(tight).map((g) => g.words.map((w) => w.text).join(' ')), ['uno dos tres.', 'cuatro cinco seis siete', 'ocho nueve'])
  const paused = [tight[0], { ...tight[1], start: 2, end: 2.3 }]
  assert.equal(groupWords(paused).length, 2)
})

test('pickTrack no confunde una traduccion con el original', () => {
  assert.deepEqual(pickTrack({ language: 'es', automatic_captions: { en: [], 'es-orig': [], es: [] }, subtitles: { es: [] } }), { key: 'es-orig', auto: true })
  assert.equal(pickTrack({ language: null, automatic_captions: {}, subtitles: { ar: [], es: [] } }), undefined)
  assert.deepEqual(pickTrack({ language: null, automatic_captions: {}, subtitles: { ar: [], es: [] } }, 'es'), { key: 'es', auto: false })
  assert.deepEqual(pickTrack({ language: null, automatic_captions: {}, subtitles: { es: [], live_chat: [] } }), { key: 'es', auto: false })
  assert.equal(pickTrack({ language: 'es', automatic_captions: {}, subtitles: { en: [] } }), undefined)
})

const video = { words, duration: 30 }
const cam = { x: 0, y: 0.3, w: 0.23, h: 0.4 }

test('normalizeClip valida la entrada', () => {
  const plan = { format: 'standard' }
  assert.equal(normalizeClip({ start: '0:12', end: 15, title: '¡Qu\u00e9 año!' }, 0, video, plan).name, '01-que-ano')
  assert.throws(() => normalizeClip({ start: 15, end: 12 }, 0, video, plan), /mayor/)
  assert.throws(() => normalizeClip({ start: 12, end: 15, focusX: 640 }, 0, video, plan), /focusX/)
  assert.throws(() => normalizeClip({ start: 12, end: 15, layout: 'zoom' }, 0, video, plan), /layout/)
  assert.throws(() => normalizeClip({ start: 12, end: 15 }, 0, video, {}), /format/)
  assert.throws(() => normalizeClip({ start: 12, end: 15, layout: 'split', cam: { ...cam, x: 0.9 } }, 0, video, plan), /cam debe ser/)
})

test('los subtitulos no pueden salir de la zona segura', () => {
  const at = (captionY: number) => () => normalizeClip({ start: 12, end: 15, captionY }, 0, video, { format: 'standard' })
  assert.throws(at(0.72), /interfaz/)
  assert.throws(at(0.1), /interfaz/)
  assert.doesNotThrow(at(0.3))
})

test('reaccion: no admite planos sin la persona', () => {
  const clip = (extra: object) => () => normalizeClip({ start: 12, end: 15, ...extra }, 0, video, { format: 'reaction' })
  assert.throws(clip({}), /cam/)
  assert.throws(clip({ cam, shots: [{}, { from: 13, layout: 'fit' }] }), /siempre/)
  assert.throws(clip({ shots: [{ layout: 'crop' }] }), /focusX/)
  assert.doesNotThrow(clip({ shots: [{ layout: 'fit', content: { x: 0.2, y: 0, w: 0.6, h: 1 } }] }))
  assert.deepEqual(clip({ cam, shots: [{}, { from: 13, layout: 'crop', focusX: 0.4 }] })().shots.map((s) => s.layout), ['split', 'crop'])
})

test('split: persona, subtitulos y pantalla no se superponen y quedan en zona segura', () => {
  const info = { width: 1920, height: 1080, fps: 30, fpsArg: '30' }
  for (const content of [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0.25, y: 0, w: 0.5, h: 1 }, { x: 0, y: 0.3, w: 1, h: 0.4 }]) {
    const shot: VisibleShot = { from: 0, layout: 'split', cam, content }
    const g = splitGeometry(info, content)
    const caption = captionCenter(info, shot)
    const bottom = caption + CAPTION_HEIGHT / 2
    assert.ok(g.cam >= 576)
    assert.ok(bottom <= g.contentTop && bottom <= SAFE.bottom)
    assert.ok(caption - CAPTION_HEIGHT / 2 >= g.cam)
  }
})

test('captionFrames emite un fotograma por cada instante del clip', () => {
  const clip = { start: 10, end: 11, words: words.slice(0, 1) }
  const frames = [...captionFrames(clip, 25)]
  assert.equal(frames.length, 25)
  assert.ok(frames[5].some((b) => b))
})

test('encuadre: un tramo por plano, con paneo y seguro ante videos verticales', () => {
  const info = { width: 1920, height: 1080, fps: 25, fpsArg: '25/1' }
  const crop = { layout: 'crop' as const, captionY: 0.5, pan: false }
  const shots: Shot[] = [{ from: 10, ...crop, focusX: 0 }, { from: 12, ...crop, focusX: 1 }, { from: 14, ...crop, focusX: 0, pan: true }]
  const filters = (source: typeof info, list: Shot[]) => layoutFilters(source, timeline(source, { start: 10, end: 16, shots: list }).segments).join(';')
  const graph = filters(info, shots)
  assert.match(graph, /trim=start=0\.0000:end=1\.9800/)
  assert.match(graph, /trim=start=1\.9800:end=3\.9800/)
  assert.match(graph, /crop=608:1080:x='1312'/)
  assert.match(graph, /x='1312\+\(-1312\)\*min\(1,t\/0\.8\)'/)
  assert.match(graph, /concat=n=3/)
  assert.match(filters({ ...info, width: 1080, height: 1920 }, [shots[0]]), /crop=1080:1920:x='0'/)
})

test('cut elimina el tramo de la imagen y de los subtitulos', () => {
  const crop = { layout: 'crop' as const, captionY: 0.5, pan: false, focusX: 0.5 }
  const shots: Shot[] = [{ from: 10, ...crop }, { from: 12, layout: 'cut' }, { from: 14, ...crop }]
  const { segments, duration } = timeline({ fps: 25 }, { start: 10, end: 16, shots })
  assert.equal(duration, 4)
  assert.deepEqual(segments.map((s) => s.at), [0, 2])
  const kept = visibleWords({ start: 10, words }, segments)
  assert.deepEqual(kept.map((w) => w.text), ['uno', 'dos', 'cinco', 'seis'])
  assert.ok(Math.abs(kept[2].start - 2.02) < 0.001)
})

test('utilidades', () => {
  assert.deepEqual(['yo."', '“¿qu\u00e9', 'espera...', '3.5,'].map((t) => displayText(t, true)), ['YO', '¿QU\u00c9', 'ESPERA...', '3.5'])
  assert.equal(toSeconds('1:02:03.5'), 3723.5)
  assert.throws(() => toSeconds('abc'))
  assert.equal(slugify('¿Por qu\u00e9? Ñand\u00fa'), 'por-que-nandu')
  assert.equal(replaceWord('«cloud,', { Cloud: 'Claude' }), '«Claude,')
  assert.deepEqual(heatPeaks(undefined), [])
})

test('pickCuts detecta cortes oscuros y agrupa fundidos', () => {
  const at = (scores: number[]) => scores.map((score, i) => ({ t: i * 0.2, score }))
  assert.deepEqual(pickCuts(at([0, 0.01, 0.01, 0.01, 0.09, 0.01]), 0), [0.8])
  assert.deepEqual(pickCuts(at([0, 0.04, 0.05, 0.06, 0.07, 0.06]), 0), [])
  assert.equal(pickCuts(at([0, 0, 0, 0.9, 0.8, 0]), 0).length, 1)
})

const info = { id: 'g08CA0bV-i4', title: 'NT MOMO \u2764', channel: 'Bananirou' }

test('carpeta: nombre legible y estable aunque cambie el titulo', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'clips-'))
  assert.equal(folderName(info), 'bananirou-nt-momo-g08CA0bV-i4')
  assert.equal(folderName({ id: 'abc', channel: 'Vanix44', title: 'Vanix44 Reacciona al SET-UP de Rubius para GTA 6' }), 'vanix44-reacciona-al-set-up-de-rubius-abc')
  const first = await openFolder(info, undefined, root)
  assert.equal((await openFolder({ ...info, title: 'Otro' }, undefined, root)).dir, first.dir)
  assert.equal((await readdir(root)).length, 1)
})

test('carpeta: convierte la estructura anterior sin perder archivos', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'clips-'))
  const old = path.join(root, info.id)
  await mkdir(path.join(old, 'clips'), { recursive: true })
  await mkdir(path.join(old, 'review'))
  for (const f of ['video.json', 'source.mp4', 'clips.json', 'subs.es-orig.json3', 'notas.txt', 'clips/01-a.mp4', 'review/01-a.jpg']) await writeFile(path.join(old, f), f)
  const f = await openFolder(info, undefined, root)
  assert.deepEqual((await readdir(f.dir)).sort(), ['clips', 'clips.json', 'notas.txt', 'work'])
  assert.deepEqual((await readdir(f.work)).sort(), ['review-old', 'source.mp4', 'subs.es-orig.json3', 'video.json'])
  assert.ok(existsSync(path.join(f.clips, '01-a.mp4')))
})

test('clips obsoletos: borra solo los que genero la skill', async () => {
  const f = folder(await mkdtemp(path.join(tmpdir(), 'clips-')))
  await mkdir(f.clips)
  await mkdir(f.work)
  for (const n of ['01-a.mp4', '02-b.mp4', '01-mio.mp4']) await writeFile(path.join(f.clips, n), '')
  await recordRendered(f, [{ number: 1, name: '01-a' }, { number: 2, name: '02-b' }], [1, 2])
  await writeFile(path.join(f.clips, '01-nuevo.mp4'), '')
  await recordRendered(f, [{ number: 1, name: '01-nuevo' }], [1])
  assert.deepEqual((await readdir(f.clips)).sort(), ['01-mio.mp4', '01-nuevo.mp4'])
})

const say = (text: string, start: number, step = 0.4) => text.split(' ').map((t, i) => ({ text: t, start: start + i * step, end: start + (i + 1) * step - 0.05 }))
const textOf = (list: { text: string }[]) => list.map((w) => w.text).join(' ')

test('mergeWords pone la palabra que YouTube oculto y conserva el resto', () => {
  const youtube = say('a tu casa hijo de **** esto es por el momo', 10)
  const merged = mergeWords(youtube, say('A tu casa, hijo de puta. Esto es por el Momo.', 10.2))
  assert.equal(textOf(merged), 'a tu casa hijo de puta. esto es por el momo')
  assert.equal(merged[6].start, youtube[6].start)
  assert.ok(merged[5].start >= youtube[4].end && merged[5].end <= youtube[6].start + 0.001)
})

test('mergeWords no inventa ni pierde palabras si las versiones difieren', () => {
  const youtube = say('que es el **** o algo asi no me digas', 10)
  assert.equal(textOf(mergeWords(youtube, say('que es el puto no me digas', 10))), 'que es el puto o algo asi no me digas')
  assert.equal(textOf(mergeWords(youtube, [])), textOf(youtube))
})

test('mergeWords agrega el mensaje que YouTube no transcribio, sin repetir las palabras vecinas', () => {
  const youtube = [...say('a ver que dice', 10), ...say('mira lo que me pone', 16)]
  const local = [...say('a ver que dice', 10.3), ...say('hola crack saludos', 13), ...say('mira lo que me pone', 15.7)]
  assert.equal(textOf(mergeWords(youtube, local)), 'a ver que dice hola crack saludos mira lo que me pone')
})

test('parseWhisper une fragmentos y descarta ruido', () => {
  const token = (text: string, from: number, p = 0.9) => ({ text, p, offsets: { from, to: from + 100 } })
  const segment = (...tokens: ReturnType<typeof token>[]) => ({ text: tokens.map((t) => t.text).join(''), tokens })
  const out = parseWhisper({ transcription: [
    segment(token('[_BEG_]', 0), token(' pelo', 0), token('tudo', 100), token(',', 200), token(' vamos', 300)),
    segment(token(' [M\u00fasica]', 500)),
    segment(token(' Suscr\u00edbete al canal', 600)),
    segment(token(' eh', 700, 0.2)),
  ] })
  assert.deepEqual(out, [{ text: 'pelotudo,', start: 0, end: 0.3 }, { text: 'vamos', start: 0.3, end: 0.4 }])
})

test('message: el mensaje entra completo y ningun cut puede quitarlo', () => {
  const plan = { format: 'reaction' }
  const make = (extra: object) => () => normalizeClip({ start: 15, end: 18, cam, ...extra }, 0, video, plan)
  const clip = make({ message: { from: 12, to: 14 } })()
  assert.ok(clip.start <= 12)
  assert.equal(clip.words[0].text, 'tres.')
  // Mensaje solo en pantalla, lejos de cualquier palabra.
  assert.equal(make({ message: { from: 8.8, to: 14 } })().start, 8.8)
  const cutting = [{}, { from: 13, layout: 'cut' }, { from: 15 }]
  assert.throws(make({ message: { from: 12, to: 14 }, shots: cutting }), /no se corta/)
  assert.doesNotThrow(make({ start: 11, message: { from: 11, to: 12.9 }, shots: cutting }))
  assert.throws(make({ message: { from: 14, to: 12 } }), /mayor/)
  // Mientras se lee puede verse solo la pantalla; despues, no.
  assert.doesNotThrow(make({ message: { from: 12, to: 14 }, shots: [{ layout: 'fit' }, { from: 14 }] }))
  assert.throws(make({ message: { from: 12, to: 14 }, shots: [{}, { from: 16, layout: 'fit' }] }), /siempre/)
})

test('inspect muestra lo que queda fuera del corte', () => {
  const text = context({ start: 13, end: 15 }, words)
  assert.match(text, /uno dos tres\./)
  assert.match(text, /seis siete/)
  assert.match(text, /falta "message"/)
  assert.doesNotMatch(context({ start: 13, end: 15, message: false }, words), /falta/)
})

test('pool respeta el limite, el orden y termina todo aunque algo falle', async () => {
  let active = 0
  let most = 0
  const done: number[] = []
  const task = async (n: number) => {
    most = Math.max(most, ++active)
    await new Promise((r) => setTimeout(r, 5))
    active--
    if (n === 1) throw new Error('uno')
    done.push(n)
    return n * 2
  }
  assert.deepEqual(await pool([2, 3, 4, 5], 2, task), [4, 6, 8, 10])
  assert.equal(most, 2)
  await assert.rejects(pool([1, 6, 7], 2, task), /uno/)
  assert.ok(done.includes(7))
})
