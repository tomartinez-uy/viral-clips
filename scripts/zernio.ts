import { run } from './util.ts'

const API = 'https://api.zernio.com/v2'
/** Donde se guarda la clave en el llavero de macOS. */
const KEYCHAIN = ['-a', 'viral-clips', '-s', 'zernio-api-key']

export interface Account { id: string; platform: string; username: string; status: string; needsReconnection?: boolean }
export interface PostBody {
  content?: string
  mediaItems: { type: 'video'; url: string }[]
  platforms: { platform: 'tiktok'; accountId: string; platformOptions: Record<string, unknown> }[]
  publishNow: true
}
export interface Post {
  id: string
  warnings?: string[]
  platforms: {
    status: string
    platformPostUrl?: string | null
    error?: unknown
    publicPostUnconfirmed?: boolean
    deferral?: { reason?: string; estimatedPublishAt?: string | null } | null
  }[]
}

/** Respuesta de error de la API. `status` permite saber si la peticion fue rechazada o quedo en duda. */
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
  /** La API rechazo la peticion sin crear nada. Los demas fallos dejan la duda. */
  get rejected(): boolean {
    return this.status >= 400 && this.status < 500 && ![408, 409, 429].includes(this.status)
  }
}

export async function apiKey(): Promise<string> {
  const env = process.env.ZERNIO_API_KEY?.trim()
  if (env) return env
  const saved = await run('security', ['find-generic-password', ...KEYCHAIN, '-w']).catch(() => undefined)
  if (saved?.stdout.trim()) return saved.stdout.trim()
  throw new Error(`Falta la clave de Zernio. Guardala en el llavero (la pide sin mostrarla):\n  security add-generic-password -U ${KEYCHAIN.join(' ')} -w\no define ZERNIO_API_KEY.`)
}

export type Zernio = ReturnType<typeof zernio>

export function zernio(key: string, send: typeof fetch = fetch) {
  async function call<T>(method: 'GET' | 'POST', route: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const res = await send(API + route, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    })
    const text = await res.text()
    if (!res.ok) throw new ApiError(res.status, `Zernio respondio ${res.status}: ${errorMessage(text)}`)
    return JSON.parse(text) as T
  }

  return {
    accounts: async () => (await call<{ data: Account[] }>('GET', '/accounts?platform=tiktok')).data.filter((a) => a.platform === 'tiktok'),
    limits: (accountId: string) => call<{ canPostMore?: boolean }>('GET', `/accounts/${accountId}/publishing-limits?mediaType=video`),
    post: (id: string) => call<Post>('GET', `/posts/${id}`),
    createPost: (body: PostBody, idempotencyKey: string) => call<Post>('POST', '/posts', body, idempotencyKey),
    /** Sube el archivo y devuelve la URL que se usa en el post. */
    async upload(filename: string, bytes: Uint8Array<ArrayBuffer>, idempotencyKey: string): Promise<string> {
      const contentType = 'video/mp4'
      const upload = await call<{ id: string; uploadUrl: string }>('POST', '/media/uploads', { filename, contentType, size: bytes.length }, idempotencyKey)
      // La URL ya va firmada: aqui no se envia la clave.
      const put = await send(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes, signal: AbortSignal.timeout(600_000) })
      if (!put.ok) throw new Error(`La subida de ${filename} fallo (${put.status}).`)
      return (await call<{ url: string }>('POST', `/media/uploads/${upload.id}/complete`)).url
    },
  }
}

function errorMessage(text: string): string {
  try {
    const { error } = JSON.parse(text) as { error: { code: string; message: string } }
    return `${error.message} (${error.code})`
  } catch {
    return text.slice(0, 300)
  }
}
