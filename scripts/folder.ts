import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Video } from './types.ts'
import { slugify } from './util.ts'

export const ROOT = 'viral-clips'

/**
 * Carpeta de un video:
 *   clips/      resultado final
 *   clips.json  momentos y encuadre elegidos
 *   work/       descargas, transcripcion y laminas; `fetch` puede regenerar lo descargado
 */
export function folder(dir: string) {
  const work = path.join(dir, 'work')
  return {
    dir,
    clips: path.join(dir, 'clips'),
    plan: path.join(dir, 'clips.json'),
    work,
    source: path.join(work, 'source.mp4'),
    video: path.join(work, 'video.json'),
    transcript: path.join(work, 'transcript.txt'),
    inspect: path.join(work, 'inspect'),
    review: path.join(work, 'review'),
    rendered: path.join(work, 'rendered.json'),
  }
}
export type Folder = ReturnType<typeof folder>

/** "canal-titulo-id": se reconoce de un vistazo y el id evita choques entre videos. */
export function folderName({ id, title, channel }: Pick<Video, 'id' | 'title' | 'channel'>): string {
  const owner = shorten(slugify(channel ?? ''), 20)
  const name = shorten(slugify(title ?? ''), 40)
  // Muchos titulos ya incluyen el nombre del canal.
  return [...(`-${name}-`.includes(`-${owner}-`) ? [] : [owner]), name, id].join('-')
}

/** Acorta sin partir palabras. */
function shorten(slug: string, max: number): string {
  if (slug.length <= max) return slug
  const cut = slug.slice(0, max + 1)
  return cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : slug.slice(0, max)
}

/** Elige la carpeta de un video y reutiliza la que ya exista aunque haya cambiado el titulo. */
export async function openFolder(info: Pick<Video, 'id' | 'title' | 'channel'>, out?: string, root = ROOT): Promise<Folder> {
  let dir = path.resolve(out ?? path.join(root, folderName(info)))
  if (!out) {
    const names = await readdir(root).catch((): string[] => [])
    const old = path.resolve(root, info.id)
    const existing = names.find((n) => n.endsWith(`-${info.id}`) && existsSync(folder(path.resolve(root, n)).work))
    if (existing) dir = path.resolve(root, existing)
    else if (names.includes(info.id) && !existsSync(dir)) await rename(old, dir)
  }
  const f = folder(dir)
  await migrate(f)
  await mkdir(f.work, { recursive: true })
  return f
}

/** Pasa a work/ los archivos internos de carpetas creadas con la estructura anterior. */
export async function migrate(f: Folder): Promise<void> {
  if (existsSync(f.work) || !existsSync(path.join(f.dir, 'video.json'))) return
  await mkdir(f.work)
  for (const name of await readdir(f.dir)) {
    const internal = ['source.mp4', 'download.mp4', 'video.json', 'transcript.txt'].includes(name) || /^subs\..*json3$/.test(name)
    if (internal) await rename(path.join(f.dir, name), path.join(f.work, name))
  }
  // Las laminas antiguas usan otros nombres; se guardan aparte para no mezclarlas con las nuevas.
  for (const name of ['inspect', 'review']) {
    if (existsSync(path.join(f.dir, name))) await rename(path.join(f.dir, name), path.join(f.work, `${name}-old`))
  }
}

/**
 * Anota los clips generados y borra los que quedaron obsoletos al cambiar el titulo o quitar un clip.
 * Solo toca archivos que genero la propia skill.
 */
export async function recordRendered(f: Folder, done: { number: number; name: string }[], planned: number[]): Promise<void> {
  const previous = JSON.parse(await readFile(f.rendered, 'utf8').catch(() => '{}')) as Record<string, string>
  const current: Record<string, string> = { ...previous, ...Object.fromEntries(done.map((c) => [c.number, `${c.name}.mp4`])) }
  for (const number of Object.keys(current)) if (!planned.includes(Number(number))) delete current[number]
  const keep = new Set(Object.values(current))
  for (const file of Object.values(previous)) {
    if (!keep.has(file)) await rm(path.join(f.clips, path.basename(file)), { force: true })
  }
  await writeFile(f.rendered, JSON.stringify(current, null, 2))
}
