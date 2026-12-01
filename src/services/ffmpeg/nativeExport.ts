import type { FFmpeg } from '@ffmpeg/ffmpeg'

export const EXPORT_CHUNK_SIZE = 8 * 1024 * 1024

export interface NativeExportBridge {
  start: () => Promise<boolean>
  close: () => Promise<void>
  cancel: () => Promise<void>
  write: (name: string, data: ArrayBuffer, append: boolean) => Promise<void>
  read: (name: string, offset: number) => Promise<ArrayBuffer>
  delete: (name: string) => Promise<void>
  list: () => Promise<string[]>
  exec: (args: string[]) => Promise<number>
  onLog: (callback: (message: string) => void) => () => void
}

type FileOperations = Pick<FFmpeg, 'exec' | 'readFile' | 'writeFile' | 'deleteFile' | 'listDir'>
export type ExportFFmpeg = FileOperations & {
  writeBlob?: (name: string, blob: Blob) => Promise<void>
  readBlob?: (name: string, mime: string) => Promise<Blob>
  watchLog: (callback: (message: string) => void) => () => void
  dispose: () => Promise<void> | void
}

export async function startNativeExport(signal?: AbortSignal): Promise<ExportFFmpeg | null> {
  const api = window.desktop?.nativeExport
  if (!api || !await api.start()) return null
  const bridge = api
  const cancel = () => { void bridge.cancel().catch(console.error) }
  const dispose = () => {
    signal?.removeEventListener('abort', cancel)
    return bridge.close()
  }
  if (signal?.aborted) {
    await dispose()
    signal.throwIfAborted()
  }
  signal?.addEventListener('abort', cancel, { once: true })

  async function writeBlob(name: string, blob: Blob) {
    for (let offset = 0; offset < blob.size || offset === 0; offset += EXPORT_CHUNK_SIZE) {
      signal?.throwIfAborted()
      const chunk = await blob.slice(offset, offset + EXPORT_CHUNK_SIZE).arrayBuffer()
      signal?.throwIfAborted()
      await bridge.write(name, chunk, offset > 0)
    }
  }

  async function readBlob(name: string, mime: string) {
    const chunks: ArrayBuffer[] = []
    for (let offset = 0; ; offset += EXPORT_CHUNK_SIZE) {
      signal?.throwIfAborted()
      const chunk = await bridge.read(name, offset)
      chunks.push(chunk)
      if (chunk.byteLength < EXPORT_CHUNK_SIZE) break
    }
    return new Blob(chunks, { type: mime })
  }

  return {
    writeBlob,
    readBlob,
    writeFile: async (name, data) => {
      await writeBlob(name, typeof data === 'string' ? new Blob([data]) : new Blob([new Uint8Array(data)]))
      return true
    },
    readFile: async (name) => new Uint8Array(await (await readBlob(name, '')).arrayBuffer()),
    deleteFile: async (name) => { await bridge.delete(name); return true },
    listDir: async () => (await bridge.list()).map((name) => ({ name, isDir: false })),
    exec: async (args) => {
      signal?.throwIfAborted()
      const code = await bridge.exec(args)
      signal?.throwIfAborted()
      return code
    },
    watchLog: bridge.onLog,
    dispose
  }
}
