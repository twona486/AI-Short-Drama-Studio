import { app, ipcMain, nativeImage, net } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  ESRGAN_BATCH_SIZE, supportsEsrgan, type EsrganBatch, type EsrganReply
} from '../src/services/ffmpeg/realEsrganOptions'

const run = promisify(execFile)
const release = 'v0.2.5.0'
const maxFrameBytes = 12 * 1024 * 1024
const platform = process.platform
const windows = platform === 'win32'
const executable = `realesrgan-ncnn-vulkan${windows ? '.exe' : ''}`
const archive = windows ? 'windows' : 'macos'
const archiveBytes = windows ? 45474481 : 51817124
const archiveSha256 = windows
  ? 'abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d'
  : 'e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a'
const model = 'realesrgan-x4plus'

async function install(signal: AbortSignal) {
  const parent = path.join(app.getPath('userData'), 'tools')
  const root = path.join(parent, `real-esrgan-${release}`)
  const expected = [
    executable, `models/${model}.bin`, `models/${model}.param`, ...(windows ? ['vcomp140.dll'] : [])
  ]
  if ((await Promise.all(expected.map((name) => fs.stat(path.join(root, name)).catch(() => null))))
    .every((stat) => stat?.isFile() && stat.size > 0)) return root

  await fs.mkdir(parent, { recursive: true })
  const staging = await fs.mkdtemp(path.join(parent, 'real-esrgan-install-'))
  try {
    const response = await net.fetch(
      `https://github.com/xinntao/Real-ESRGAN/releases/download/${release}/realesrgan-ncnn-vulkan-20220424-${archive}.zip`,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) }
    )
    if (!response.ok || !response.body) throw new Error('Real-ESRGAN download failed')
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if (size > archiveBytes) throw new Error('Real-ESRGAN archive exceeded expected size')
      chunks.push(Buffer.from(chunk))
    }
    const zip = Buffer.concat(chunks)
    if (size !== archiveBytes || createHash('sha256').update(zip).digest('hex') !== archiveSha256) {
      throw new Error('Real-ESRGAN archive checksum mismatch')
    }
    const zipPath = path.join(staging, 'release.zip')
    const output = path.join(staging, 'tool')
    await fs.writeFile(zipPath, zip)
    await fs.mkdir(output)
    const tar = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
    await run(tar, ['-xf', zipPath, '-C', output, ...expected], { signal, windowsHide: true })
    if (!windows) await fs.chmod(path.join(output, executable), 0o755)
    signal.throwIfAborted()
    await fs.rm(root, { recursive: true, force: true })
    await fs.rename(output, root)
    return root
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
  }
}

function validBatch(batch: EsrganBatch | undefined) {
  return batch && /^[\da-f-]{36}$/i.test(batch.id) &&
    Array.isArray(batch.frames) && batch.frames.length >= 1 && batch.frames.length <= ESRGAN_BATCH_SIZE &&
    batch.frames.every((frame) => frame instanceof Uint8Array && frame.byteLength > 0 && frame.byteLength <= maxFrameBytes) &&
    [batch.width, batch.height].every((size) => Number.isInteger(size) && size >= 2 && size <= 4096)
}

export function registerRealEsrgan() {
  let active: { id: string; sender: number; controller: AbortController } | undefined
  ipcMain.on('desktop:cancelEsrgan', ({ sender }, id: string) => {
    if (active?.id === id && active.sender === sender.id) active.controller.abort()
  })

  ipcMain.handle('desktop:esrganBatch', async ({ sender }, batch: EsrganBatch): Promise<EsrganReply> => {
    if (!supportsEsrgan(platform)) return { error: 'unsupported' }
    if (!validBatch(batch)) return { error: 'processingFailed' }
    if (active) return { error: 'busy' }

    const controller = new AbortController()
    const { signal } = controller
    const abort = () => controller.abort()
    active = { id: batch.id, sender: sender.id, controller }
    sender.once('destroyed', abort)
    let tmp: string | undefined
    let installed = false
    try {
      const root = await install(signal)
      installed = true
      signal.throwIfAborted()
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-flow-esrgan-'))
      const input = path.join(tmp, 'in')
      const output = path.join(tmp, 'out')
      await fs.mkdir(input)
      await fs.mkdir(output)
      const names = batch.frames.map((_, i) => `frame-${i}`)
      await Promise.all(names.map((name, i) => fs.writeFile(path.join(input, `${name}.png`), batch.frames[i])))
      signal.throwIfAborted()
      await run(path.join(root, executable), [
        '-i', input, '-o', output, '-m', path.join(root, 'models'), '-n', model,
        '-s', '4', '-f', 'png', '-j', '1:1:1'
      ], { signal, cwd: root, windowsHide: true, timeout: 300_000 })
      const frames: Uint8Array[] = []
      for (const name of names) {
        signal.throwIfAborted()
        const image = nativeImage.createFromPath(path.join(output, `${name}.png`))
        if (image.isEmpty()) throw new Error('Real-ESRGAN did not produce a frame')
        const { width, height } = image.getSize()
        const fit = Math.min(batch.width / width, batch.height / height)
        const resized = image.resize({
          width: Math.max(2, Math.round(width * fit / 2) * 2),
          height: Math.max(2, Math.round(height * fit / 2) * 2),
          quality: 'best'
        })
        frames.push(resized.toJPEG(97))
      }
      return { frames }
    } catch (error) {
      if (signal.aborted) return { error: 'cancelled' }
      console.error('[real-esrgan]', error)
      return { error: installed ? 'processingFailed' : 'downloadFailed' }
    } finally {
      sender.removeListener('destroyed', abort)
      try {
        if (tmp) await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      } finally {
        active = undefined
      }
    }
  })
}
