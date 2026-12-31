import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { pickAccount, publish, type Published } from '../scripts/publish.ts'
import { zernio, type PostBody } from '../scripts/zernio.ts'

const account = { id: 'acc', platform: 'tiktok', username: 'yo', status: 'connected' }

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-'))
  await mkdir(path.join(dir, 'clips'))
  await writeFile(path.join(dir, 'clips.json'), JSON.stringify({ clips: [
    { title: 'Uno', start: 0, end: 5, description: 'Primer clip #uno' }, { title: 'Dos', start: 5, end: 9 },
  ] }))
  await writeFile(path.join(dir, 'clips/01-uno.mp4'), 'video uno')
  await writeFile(path.join(dir, 'clips/02-dos.mp4'), 'video dos')

  const posts: { key: string; body: PostBody }[] = []
  const uploads: { auth: string | null; body: unknown }[] = []
  const state = {
    create: () => Response.json({ id: 'p1', platforms: [{ status: 'pending' }] }, { status: 202 }),
    leg: { status: 'published', platformPostUrl: 'https://tiktok.com/v/1' } as Record<string, unknown>,
  }
  const send = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    if (url.host === 'subida.test') {
      uploads.push({ auth: headers.get('authorization'), body: init.body })
      return new Response()
    }
    assert.equal(headers.get('authorization'), 'Bearer clave')
    const route = `${init.method} ${url.pathname.replace('/v2', '')}`
    if (route === 'GET /accounts') return Response.json({ data: [account] })
    if (route === 'GET /accounts/acc/publishing-limits') return Response.json({ canPostMore: true })
    if (route === 'POST /media/uploads') return Response.json({ id: 'u1', uploadUrl: 'https://subida.test/x' }, { status: 201 })
    if (route === 'POST /media/uploads/u1/complete') return Response.json({ url: 'https://media.test/uno.mp4' })
    if (route === 'GET /posts/p1') return Response.json({ id: 'p1', platforms: [state.leg] })
    if (route === 'POST /posts') {
      posts.push({ key: headers.get('idempotency-key')!, body: JSON.parse(init.body as string) })
      return state.create()
    }
    throw new Error(`peticion inesperada: ${route}`)
  }) as typeof fetch
  const history = async () => JSON.parse(await readFile(path.join(dir, 'published.json'), 'utf8')) as Published[]
  const go = (options: Parameters<typeof publish>[2]) => publish(dir, zernio('clave', send), { pollMs: 1, waitMs: 20, ...options })
  return { dir, posts, uploads, state, history, go }
}

test('publish: sin --confirm no sube ni publica nada', async () => {
  const t = await setup()
  await t.go({ only: [1] })
  assert.equal(t.posts.length + t.uploads.length, 0)
  assert.ok(!existsSync(path.join(t.dir, 'published.json')))
})

test('publish: publica lo elegido una sola vez y no envia la clave al almacen', async () => {
  const t = await setup()
  await t.go({ only: [1, 1], confirm: true })
  await t.go({ only: [1], confirm: true })
  assert.equal(t.posts.length, 1)
  assert.equal(t.posts[0].body.content, 'Primer clip #uno')
  assert.equal(t.posts[0].body.platforms[0].platformOptions.privacyLevel, 'PUBLIC_TO_EVERYONE')
  assert.equal(t.uploads.length, 1)
  assert.equal(t.uploads[0].auth, null)
  assert.equal(String(t.uploads[0].body), 'video uno')
  const [entry] = await t.history()
  assert.equal(entry.status, 'published')
  assert.equal(entry.url, 'https://tiktok.com/v/1')
})

test('publish: exige --only, clips existentes y descripcion antes de enviar', async () => {
  const t = await setup()
  await assert.rejects(t.go({ confirm: true }), /--only/)
  await assert.rejects(t.go({ only: [1, 9], confirm: true }), /no existe el clip 9/)
  await assert.rejects(t.go({ only: [1, 2], confirm: true }), /Clip 2: falta "description"/)
  assert.equal(t.uploads.length, 0)
})

test('publish: un corte de conexion se retoma con la misma peticion', async () => {
  const t = await setup()
  const ok = t.state.create
  t.state.create = () => { throw new DOMException('se agoto el tiempo', 'TimeoutError') }
  await assert.rejects(t.go({ only: [1], confirm: true }), /No se sabe si llego/)
  assert.equal((await t.history())[0].status, 'sending')
  await assert.rejects(t.go({ only: [1], confirm: true, draft: true }), /sin --draft/)
  t.state.create = ok
  await t.go({ only: [1], confirm: true })
  assert.equal(t.posts.length, 2)
  assert.deepEqual(t.posts[1], t.posts[0])
  assert.equal(t.uploads.length, 1)
  assert.equal((await t.history()).length, 1)
})

test('publish: un envio en duda de hace dias no se repite solo', async () => {
  const t = await setup()
  t.state.create = () => new Response('', { status: 502 })
  await assert.rejects(t.go({ only: [1], confirm: true }), /502/)
  const [entry] = await t.history()
  await writeFile(path.join(t.dir, 'published.json'), JSON.stringify([{ ...entry, at: '2020-01-01T00:00:00Z' }]))
  await assert.rejects(t.go({ only: [1], confirm: true }), /quedo en duda/)
  assert.equal(t.posts.length, 1)
})

test('publish: si Zernio lo rechaza se puede volver a intentar', async () => {
  const t = await setup()
  t.state.create = () => Response.json({ error: { code: 'invalid_field_value', message: 'mal' } }, { status: 400 })
  await assert.rejects(t.go({ only: [1], confirm: true }), /mal \(invalid_field_value\)/)
  assert.deepEqual(await t.history(), [])
})

test('publish: avisa si TikTok lo rechaza y permite repetir', async () => {
  const t = await setup()
  t.state.leg = { status: 'failed', error: 'video no valido' }
  await assert.rejects(t.go({ only: [1], confirm: true }), /no lo acepto/)
  assert.equal((await t.history())[0].error, 'video no valido')
  t.state.leg = { status: 'published' }
  await t.go({ only: [1], confirm: true })
  assert.equal(t.posts.length, 2)
  assert.notEqual(t.posts[0].key, t.posts[1].key)
})

test('publish: un post retenido por el limite diario queda pendiente', async () => {
  const t = await setup()
  t.state.leg = { status: 'pending', deferral: { reason: 'tiktok_daily_cap', estimatedPublishAt: '2027-01-02T10:00:00Z' } }
  await t.go({ only: [1], confirm: true, waitMs: 60_000, pollMs: 60_000 })
  const [entry] = await t.history()
  assert.equal(entry.status, 'pending')
  assert.match(entry.error!, /2027-01-02/)
})

test('publish: el borrador no necesita descripcion ni la envia', async () => {
  const t = await setup()
  await t.go({ only: [2], confirm: true, draft: true })
  assert.equal(t.posts[0].body.content, undefined)
  assert.equal(t.posts[0].body.platforms[0].platformOptions.draft, true)
  assert.equal(t.posts[0].body.platforms[0].platformOptions.privacyLevel, undefined)
})

test('pickAccount: nunca adivina entre varias cuentas', () => {
  const other = { ...account, id: 'b', username: 'Otra' }
  assert.equal(pickAccount([account]).id, 'acc')
  assert.equal(pickAccount([account, other], '@otra').id, 'b')
  assert.throws(() => pickAccount([account, other]), /--account/)
  assert.throws(() => pickAccount([account], 'nadie'), /@yo/)
  assert.throws(() => pickAccount([{ ...account, needsReconnection: true }]), /volver a conectar/)
})
