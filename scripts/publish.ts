import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { folder } from './folder.ts'
import { clipName } from './plan.ts'
import type { PlanInput } from './types.ts'
import { ApiError, type Account, type Post, type PostBody, type Zernio } from './zernio.ts'

/** Limite de TikTok para la descripcion de un video. */
const MAX_DESCRIPTION = 2200
/** Zernio recuerda 24 h cada Idempotency-Key; despues, repetir el envio podria duplicar el post. */
const RESUME_MS = 23 * 3600_000

/** Entrada de published.json: evita publicar dos veces el mismo clip. */
export interface Published {
  number: number
  title: string
  file: string
  sha256: string
  account: string
  accountId: string
  draft: boolean
  /** `sending`: se pidio publicar y no se sabe si llego. `pending`: Zernio lo tiene y aun no termino. */
  status: 'sending' | 'pending' | 'published' | 'failed'
  at: string
  postId?: string
  url?: string
  error?: string
  /** Solo en `sending`: repetir lo mismo con la misma clave no crea un segundo post. */
  request?: { key: string; body: PostBody }
}

export interface PublishOptions {
  only?: number[]
  account?: string
  draft?: boolean
  /** Sin esto solo se muestra lo que se publicaria. */
  confirm?: boolean
  pollMs?: number
  waitMs?: number
}

interface Item { number: number; title: string; file: string; bytes: Buffer<ArrayBuffer>; sha256: string; description: string }

export async function publish(dir: string, api: Zernio, { only, account: wanted, draft = false, confirm = false, pollMs = 5000, waitMs = 240_000 }: PublishOptions): Promise<void> {
  const items = await loadItems(dir, only, draft)
  const store = await openHistory(path.join(dir, 'published.json'))
  const account = pickAccount(await api.accounts(), wanted)
  const mode = draft ? 'borrador en la bandeja de TikTok' : 'PUBLICO en el perfil'

  const errors: string[] = []
  const attempt = async (item: Item, task: () => Promise<unknown>) => {
    try {
      await task()
    } catch (e) {
      errors.push(`Clip ${item.number}: ${(e as Error).message}`)
    }
  }

  const waiting: { item: Item; entry: Published }[] = []
  const fresh: { item: Item; resume?: Published }[] = []
  for (const item of items) {
    const entry = store.find(item, account.id)
    if (!entry) fresh.push({ item })
    else if (entry.status === 'sending') {
      await attempt(item, async () => {
        checkResume(entry, draft)
        fresh.push({ item, resume: entry })
      })
    } else waiting.push({ item, entry })
  }

  if (!confirm) {
    // Consultar el estado de lo ya enviado no publica nada.
    for (const { item, entry } of waiting) await attempt(item, () => refresh(api, store, entry))
    if (fresh.length && (await api.limits(account.id)).canPostMore === false) errors.push(`TikTok no deja publicar ahora mismo en @${account.username}.`)
    for (const { item, entry } of waiting) console.log(report(item, entry))
    for (const { item, resume } of fresh) {
      const text = resume ? resume.request?.body.content : item.description
      console.log([
        `Clip ${item.number}: "${item.title}"${resume ? ' (envio a medias: se retoma tal como se pidio)' : ''}`,
        `  archivo: ${path.join(dir, 'clips', item.file)} (${(item.bytes.length / 1e6).toFixed(1)} MB)`,
        draft ? `  descripcion para pegar en TikTok: ${item.description || '(ninguna)'}` : `  descripcion: ${text}`,
      ].join('\n'))
    }
    if (fresh.length) console.log(`\nVISTA PREVIA: no se ha publicado nada. Destino: @${account.username}, ${mode}.\nCon la aprobacion del usuario, repite con --confirm.`)
  } else {
    for (const { item, resume } of fresh) {
      await attempt(item, async () => {
        console.log(`Clip ${item.number}: enviando a @${account.username} (${mode})...`)
        waiting.push({ item, entry: await submit(api, store, item, account, draft, resume) })
      })
    }
    const deadline = Date.now() + waitMs
    for (const { item, entry } of waiting) {
      await attempt(item, async () => {
        let held = await refresh(api, store, entry)
        while (entry.status === 'pending' && !held && Date.now() < deadline) {
          await sleep(pollMs)
          held = await refresh(api, store, entry)
        }
      })
      console.log(report(item, entry))
    }
  }
  const failed = waiting.filter((w) => w.entry.status === 'failed').map((w) => `Clip ${w.item.number}: TikTok no lo acepto. Corrige la causa y vuelve a publicarlo.`)
  if (errors.length || failed.length) throw new Error([...errors, ...failed].join('\n'))
}

async function loadItems(dir: string, only: number[] | undefined, draft: boolean): Promise<Item[]> {
  if (!only?.length) throw new Error('Indica que clips publicar con --only, p. ej. --only 1,4,7. Solo los que haya elegido el usuario.')
  const f = folder(dir)
  const { clips } = JSON.parse(await readFile(f.plan, 'utf8').catch(() => {
    throw new Error(`Falta clips.json en ${dir}.`)
  })) as PlanInput
  // Todo se valida antes de enviar el primero.
  return Promise.all([...new Set(only)].map(async (number) => {
    const clip = Number.isInteger(number) ? clips[number - 1] : undefined
    if (!clip) throw new Error(`--only: no existe el clip ${number} (hay ${clips.length}).`)
    const title = clip.title ?? `Clip ${number}`
    const file = `${clipName(number, title)}.mp4`
    const full = path.join(f.clips, file)
    if (!existsSync(full)) throw new Error(`Clip ${number}: falta ${full}. Ejecuta "render".`)
    const description = clip.description ?? ''
    if (typeof description !== 'string') throw new Error(`Clip ${number}: "description" debe ser un texto.`)
    if (!draft && !description.trim()) throw new Error(`Clip ${number}: falta "description" en clips.json (texto y hashtags del post).`)
    if (description.length > MAX_DESCRIPTION) throw new Error(`Clip ${number}: la descripcion tiene ${description.length} caracteres y TikTok admite ${MAX_DESCRIPTION}.`)
    const bytes = await readFile(full)
    return { number, title, file, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), description: description.trim() }
  }))
}

export function pickAccount(accounts: Account[], wanted?: string): Account {
  const name = wanted?.replace(/^@/, '').toLowerCase()
  const found = name ? accounts.filter((a) => a.username.toLowerCase() === name) : accounts
  const list = accounts.map((a) => `@${a.username}`).join(', ') || 'ninguna'
  if (!found.length) throw new Error(`No encuentro la cuenta de TikTok en Zernio (conectadas: ${list}). Conectala en https://zernio.com/dashboard`)
  if (found.length > 1) throw new Error(`Hay varias cuentas de TikTok: elige una con --account (${list}).`)
  if (found[0].status !== 'connected' || found[0].needsReconnection) throw new Error(`Hay que volver a conectar @${found[0].username} en https://zernio.com/dashboard`)
  return found[0]
}

type History = Awaited<ReturnType<typeof openHistory>>

async function openHistory(file: string) {
  // Un registro ilegible detiene todo: ignorarlo podria duplicar posts.
  const entries = existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as Published[]) : []
  return {
    find: (item: Item, accountId: string) =>
      entries.findLast((e) => e.accountId === accountId && e.status !== 'failed' && (e.file === item.file || e.sha256 === item.sha256)),
    add: (entry: Published) => void entries.push(entry),
    remove: (entry: Published) => void entries.splice(entries.indexOf(entry), 1),
    async save() {
      await writeFile(`${file}.part`, JSON.stringify(entries, null, 2))
      await rename(`${file}.part`, file)
    },
  }
}

function checkResume(entry: Published, draft: boolean): void {
  if (entry.draft !== draft) throw new Error(`quedo a medias un envio ${entry.draft ? 'como borrador: retomalo con' : 'en publico: retomalo sin'} --draft.`)
  if (Date.now() - Date.parse(entry.at) > RESUME_MS) {
    throw new Error('un envio anterior quedo en duda hace mas de 23 h. Mira en TikTok y en Zernio si se publico; si no, borra su entrada de published.json y repite.')
  }
}

async function submit(api: Zernio, store: History, item: Item, account: Account, draft: boolean, resume?: Published): Promise<Published> {
  let entry = resume
  if (!entry) {
    const url = await api.upload(item.file, item.bytes, randomUUID())
    const body: PostBody = {
      // Un borrador de video no lleva descripcion: se pega en la app.
      ...(draft ? {} : { content: item.description }),
      mediaItems: [{ type: 'video', url }],
      platforms: [{
        platform: 'tiktok',
        accountId: account.id,
        // El usuario vio el clip y su descripcion y dio el visto bueno: es lo que significa --confirm.
        platformOptions: { ...(draft ? { draft: true } : { privacyLevel: 'PUBLIC_TO_EVERYONE' }), contentPreviewConfirmed: true, expressConsentGiven: true },
      }],
      publishNow: true,
    }
    const { number, title, file, sha256 } = item
    entry = { number, title, file, sha256, account: account.username, accountId: account.id, draft, status: 'sending', at: new Date().toISOString(), request: { key: randomUUID(), body } }
    // Se anota antes de enviar: si se corta la conexion, la proxima vez se retoma en lugar de duplicar.
    store.add(entry)
    await store.save()
  }
  if (!entry.request) throw new Error('published.json tiene un envio a medias sin sus datos.')
  try {
    const post = await api.createPost(entry.request.body, entry.request.key)
    entry.postId = post.id
    entry.status = 'pending'
    delete entry.request
    for (const warning of post.warnings ?? []) console.log(`  AVISO de Zernio: ${warning}`)
  } catch (e) {
    if (e instanceof ApiError && e.rejected) {
      store.remove(entry)
      await store.save()
      throw e
    }
    throw new Error(`${(e as Error).message}\n  No se sabe si llego a publicarse. Repite el mismo comando antes de 23 h: se retoma sin duplicar.`, { cause: e })
  }
  await store.save()
  return entry
}

/** Actualiza el registro con lo que dice Zernio. Devuelve true si el post esta en espera por el limite diario. */
async function refresh(api: Zernio, store: History, entry: Published): Promise<boolean> {
  const done = entry.status === 'published' && (entry.draft || entry.url)
  if (done || !entry.postId) return false
  const leg: Post['platforms'][number] | undefined = (await api.post(entry.postId)).platforms[0]
  if (!leg) return false
  delete entry.error
  if (leg.status === 'published') entry.status = 'published'
  if (leg.status === 'failed') entry.status = 'failed'
  if (leg.platformPostUrl) entry.url = leg.platformPostUrl
  if (leg.error) entry.error = typeof leg.error === 'string' ? leg.error : ((leg.error as { message?: string }).message ?? JSON.stringify(leg.error))
  const held = entry.status === 'pending' && !!leg.deferral
  if (held) entry.error = `En espera por el limite de TikTok; Zernio lo publicara solo${leg.deferral?.estimatedPublishAt ? ` hacia ${leg.deferral.estimatedPublishAt}` : ''}.`
  if (leg.publicPostUnconfirmed) entry.error = 'TikTok lo acepto, pero no consta que sea publico. Miralo en la app antes de repetir.'
  await store.save()
  return held
}

function report(item: Item, entry: Published): string {
  const state = {
    sending: 'envio en duda',
    pending: 'Zernio lo esta procesando; repite sin --confirm para ver el estado',
    failed: 'FALLO',
    published: entry.draft
      ? 'borrador entregado: abre TikTok > Bandeja > Notificaciones del sistema'
      : `publicado: ${entry.url ?? 'TikTok tarda unos minutos en dar el enlace; repite sin --confirm para verlo'}`,
  }[entry.status]
  return [
    `Clip ${item.number}: "${item.title}" en @${entry.account} (${entry.at.slice(0, 16)}Z): ${state}`,
    ...(entry.error ? [`  ${entry.error}`] : []),
    ...(entry.draft && entry.status === 'published' && item.description ? [`  descripcion para pegar: ${item.description}`] : []),
  ].join('\n')
}
