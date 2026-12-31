#!/usr/bin/env node
import { parseArgs } from 'node:util'
import path from 'node:path'
import type { Rect } from './types.ts'
import { run } from './util.ts'

const HELP = `Uso:
  cli.ts doctor                      comprueba las dependencias
  cli.ts fetch <url> [opciones]      descarga video y transcripcion
      --out <carpeta>                 por defecto ./viral-clips/<canal>-<titulo>-<id>
      --lang <codigo>                 idioma de los subtitulos (por defecto, el original)
      --height <px>                   resolucion maxima (1080)
      --cookies-from-browser <nav>    para videos que piden iniciar sesion
  cli.ts inspect <carpeta> [--only 1,3]   laminas de los planos de clips.json
      --zoom x,y,w,h                  amplia una zona (0-1) para medir bordes, p. ej. 0,0.5,0.3,0.4
  cli.ts render <carpeta> [--only 1,3]    genera los clips de clips.json
  cli.ts publish <carpeta> --only 1,3     muestra lo que se publicaria en TikTok, o el estado de lo enviado
      --confirm                       publica de verdad
      --draft                         envia borradores a la bandeja de TikTok
      --account <usuario>             si hay varias cuentas conectadas`

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' }, lang: { type: 'string' }, height: { type: 'string' }, only: { type: 'string' }, zoom: { type: 'string' },
      account: { type: 'string' }, draft: { type: 'boolean' }, confirm: { type: 'boolean' },
      'cookies-from-browser': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, target] = positionals
  if (values.help || !command) return console.log(HELP)
  if (command === 'doctor') return doctor()
  if (!['fetch', 'inspect', 'render', 'publish'].includes(command) || !target) throw new Error(HELP)

  if (command === 'fetch') {
    const height = Number(values.height ?? 1080)
    if (!Number.isInteger(height) || height < 144) throw new Error('--height debe ser un numero de pixeles, p. ej. 1080')
    const { fetchVideo } = await import('./fetch.ts')
    const { folder, meta } = await fetchVideo(target, { out: values.out, lang: values.lang, height, cookies: values['cookies-from-browser'] })
    return console.log(`Listo: "${meta.title}"\nCarpeta: ${folder.dir}\nTranscripcion: ${folder.transcript}`)
  }
  const dir = path.resolve(target)
  const only = values.only?.split(',').map(Number)
  if (command === 'publish') {
    const { apiKey, zernio } = await import('./zernio.ts')
    const { publish } = await import('./publish.ts')
    return publish(dir, zernio(await apiKey()), { only, account: values.account, draft: values.draft, confirm: values.confirm })
  }
  const { loadPlan } = await import('./plan.ts')
  const plan = await loadPlan(dir, only, command === 'inspect')
  if (command === 'inspect') return (await import('./inspect.ts')).inspect(plan, parseZoom(values.zoom))
  return (await import('./render.ts')).render(plan)
}

function parseZoom(value?: string): Rect | undefined {
  if (value === undefined) return undefined
  const [x, y, w, h] = value.split(',').map(Number)
  if (![x, y, w, h].every((n) => n >= 0 && n <= 1) || !w || !h || x + w > 1.001 || y + h > 1.001) {
    throw new Error('--zoom debe ser x,y,w,h en fracciones de 0 a 1, p. ej. 0,0.5,0.3,0.4')
  }
  return { x, y, w, h }
}

async function doctor() {
  let ok = true
  const check = async (name: string, fn: () => unknown) => {
    try {
      console.log(`✓ ${name}: ${await fn()}`)
    } catch (e) {
      ok = false
      console.log(`✗ ${name}: ${(e as Error).message.split('\n')[0]}`)
    }
  }
  await check('node', () => process.version)
  await check('ffmpeg', async () => (await run('ffmpeg', ['-version'])).stdout.split(' ')[2])
  await check('ffprobe', async () => (await run('ffprobe', ['-version'])).stdout.split(' ')[2])
  await check('yt-dlp', async () => (await run('yt-dlp', ['--version'])).stdout.trim())
  await check('canvas y fuente', async () => (await import('./draw.ts')) && 'ok')
  try {
    console.log(`✓ whisper: ${await (await import('./whisper.ts')).whisperReady()}`)
  } catch (e) {
    console.log(`- whisper (opcional; sin el, las palabrotas quedan como ****): ${(e as Error).message}`)
  }
  if (!ok) {
    console.log('\nFalta algo. macOS: brew install ffmpeg yt-dlp · Dependencias de Node: npm install en la carpeta de la skill')
    process.exitCode = 1
  }
}

main().catch((e: Error) => {
  console.error(e.message)
  process.exitCode = 1
})
