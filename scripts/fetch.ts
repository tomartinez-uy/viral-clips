import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { openFolder, type Folder } from './folder.ts'
import { clock, run } from './util.ts'
import type { Json3, Video, Word, YtInfo } from './types.ts'
import { heatPeaks, parseJson3, toLines } from './transcript.ts'
import { isCensored, mergeWords, transcribe, whisperReady } from './whisper.ts'

interface FetchOptions { out?: string; lang?: string; height?: number; cookies?: string }

export async function fetchVideo(url: string, { out, lang, height = 1080, cookies }: FetchOptions): Promise<{ folder: Folder; meta: Omit<Video, 'words'> }> {
  const auth = cookies ? ['--cookies-from-browser', cookies] : []
  console.error('Leyendo metadatos…')
  const { stdout } = await run('yt-dlp', ['-J', '--no-playlist', '--no-warnings', ...auth, '--', url])
  const info = JSON.parse(stdout) as YtInfo
  if (info._type === 'playlist') throw new Error('Pasa la URL de un video, no de una lista o canal.')
  if (info.is_live) throw new Error('El video esta en directo; espera a que termine.')

  const track = pickTrack(info, lang)
  if (!track) {
    const auto = Object.keys(info.automatic_captions ?? {}).filter((k) => k.endsWith('-orig'))
    throw new Error(
      `No encuentro subtitulos en el idioma ${lang ?? info.language ?? 'original (YouTube no lo indica)'} para "${info.title}". ` +
        `Manuales: ${Object.keys(info.subtitles ?? {}).join(', ') || 'ninguno'}. Automaticos: ${auto.join(', ') || 'ninguno'}. ` +
        'Si alguno coincide con el idioma hablado, repite con --lang <codigo>.',
    )
  }
  const folder = await openFolder(info, out)
  const dir = folder.work
  console.error(`Descargando subtitulos (${track.key}, ${track.auto ? 'automaticos' : 'manuales'})…`)
  for (const f of await readdir(dir)) if (f.startsWith('subs.')) await rm(path.join(dir, f))
  await run('yt-dlp', [
    '--no-playlist', '--skip-download', track.auto ? '--write-auto-subs' : '--write-subs',
    '--sub-langs', track.key, '--sub-format', 'json3', '-o', path.join(dir, 'subs.%(ext)s'), ...auth, '--', url,
  ])
  const subs = (await readdir(dir)).find((f) => f.startsWith('subs.') && f.endsWith('.json3'))
  if (!subs) throw new Error('yt-dlp no devolvio los subtitulos (YouTube puede estar limitando peticiones). Reintenta en unos minutos.')
  const youtube = parseJson3(JSON.parse(await readFile(path.join(dir, subs), 'utf8')) as Json3)
  if (!youtube.length) throw new Error('Los subtitulos estan vacios.')

  const meta = {
    id: info.id, title: info.title, channel: info.channel, url: info.webpage_url, duration: info.duration,
    language: track.key.replace(/-orig$/, ''), wordTimings: track.auto,
  }
  const download = async () => {
    if (existsSync(folder.source)) return
    console.error('Descargando video…')
    const tmp = path.join(dir, 'download.mp4')
    await run('yt-dlp', [
      '--no-playlist', '--newline', '--progress-delta', '5', '-N', '4', '-f', 'bv*+ba/b', '-S', `lang,res:${height},vcodec:h264,acodec:m4a`,
      '--merge-output-format', 'mp4', '--remux-video', 'mp4', '-o', tmp, ...auth, '--', url,
    ], { inherit: true })
    await rename(tmp, folder.source)
  }
  const text = async () => {
    const words = await complete(youtube, folder, meta.language, ['--no-playlist', '--no-warnings', '-S', 'lang', ...auth], url)
    await writeFile(folder.video, JSON.stringify({ ...meta, words }))
    await writeFile(folder.transcript, transcriptText(meta, info, words))
    console.log(`Transcripcion lista (ya se puede leer): ${folder.transcript}`)
  }
  // La transcripcion no espera al video: se pueden elegir los momentos mientras se descarga.
  await rm(folder.transcript, { force: true })
  await Promise.all([download(), text()])
  return { folder, meta }
}

/** Agrega lo que YouTube oculto u omitio. Si no se puede transcribir en local, sigue con lo de YouTube. */
async function complete(youtube: Word[], folder: Folder, language: string, options: string[], url: string): Promise<Word[]> {
  const audio = path.join(folder.work, 'audio.tmp')
  try {
    await whisperReady()
    const local = existsSync(folder.source)
    if (!local) await run('yt-dlp', [...options, '-f', 'ba/b', '-o', audio, '--', url])
    console.error('Transcribiendo el audio en local…')
    const words = mergeWords(youtube, await transcribe(local ? folder.source : audio, language, folder.work))
    const [before, after] = [youtube, words].map((list) => list.filter(isCensored).length)
    console.error(`Palabras ocultas por YouTube: ${before}; recuperadas: ${before - after}`)
    return words
  } catch (e) {
    console.error(`AVISO: sin transcripcion local, YouTube oculta ${youtube.filter(isCensored).length} palabras (****) y omite algunas voces. Motivo: ${(e as Error).message}`)
    return youtube
  } finally {
    await rm(audio, { force: true })
  }
}

/** Prefiere el automatico del idioma original: es el unico con tiempo real por palabra. */
export function pickTrack(
  info: Pick<YtInfo, 'language' | 'subtitles' | 'automatic_captions'>,
  lang?: string,
): { key: string; auto: boolean } | undefined {
  const auto = info.automatic_captions ?? {}
  const manual = Object.fromEntries(Object.entries(info.subtitles ?? {}).filter(([k]) => k !== 'live_chat'))
  const wanted = lang ?? info.language
  const base = (code?: string | null) => code?.split('-')[0]
  const origs = Object.keys(auto).filter((k) => k.endsWith('-orig'))
  const orig = origs.find((k) => k === `${wanted}-orig`) ?? origs.find((k) => base(k) === base(wanted)) ?? (lang ? undefined : origs[0])
  if (orig) return { key: orig, auto: true }
  const own = Object.keys(manual).find((k) => k === wanted) ?? Object.keys(manual).find((k) => base(k) === base(wanted))
  if (own) return { key: own, auto: false }
  if (wanted && auto[wanted]) return { key: wanted, auto: true }
  // Idioma desconocido: solo es seguro si hay una unica pista. Con varias podria ser una traduccion.
  const keys = Object.keys(manual)
  return !wanted && keys.length === 1 ? { key: keys[0], auto: false } : undefined
}

function transcriptText(meta: Omit<Video, 'words'>, info: YtInfo, words: Video['words']): string {
  const peaks = heatPeaks(info.heatmap)
  const head = [
    `# ${meta.title}`,
    `Canal: ${meta.channel} · Duracion: ${clock(meta.duration)} (${meta.duration}s) · Idioma: ${meta.language}`,
    meta.wordTimings ? '' : 'Aviso: subtitulos manuales; el tiempo de cada palabra es aproximado.',
    info.chapters?.length ? `\n## Capitulos\n${info.chapters.map((c) => `[${c.start_time.toFixed(1)}] ${c.title}`).join('\n')}` : '',
    peaks.length
      ? `\n## Lo mas reproducido (0-1)\n${peaks.map((p) => `${p.start.toFixed(0)}-${p.end.toFixed(0)}s: ${p.value.toFixed(2)}`).join('\n')}`
      : '\n(Sin datos de "lo mas reproducido")',
    '\n## Transcripcion [inicio-fin en segundos]',
  ].filter(Boolean)
  return [...head, ...toLines(words).map((l) => `[${l.start.toFixed(1)}-${l.end.toFixed(1)}] ${l.text}`)].join('\n') + '\n'
}
