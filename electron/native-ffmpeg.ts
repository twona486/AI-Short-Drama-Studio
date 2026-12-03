import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, appendFile, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { IpcMain, WebContents } from 'electron'

const shellFreeExec = promisify(execFile)
const chunkSize = 8 * 1024 * 1024
const mediaFormats = 'mov,matroska,webm,wav,mp3,aac,ogg,flac,image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,avi,mpegts'
const fileName = /^(?:(?:clip_\d+(?:_[a-z]+)*|silence|bgm|music_\d+|cap_\d+|concated|with_bgm|with_music|final|with_caption)\.(?:mp4|webm|mov|wav|mp3|png|jpg|webp|gif)|esrgan-frame-\d{7}\.(?:png|jpg)|list\.txt)$/
const stagedFileName = /^(?:(?:clip_\d+(?:_in|(?:_finished)?_speech)|silence|bgm|music_\d+|cap_\d+)\.[a-z0-9]+|esrgan-frame-\d{7}\.jpg|list\.txt)$/
const concatList = /^file 'clip_\d+(?:_finished|_vo|_fade)?\.mp4'(?:\nfile 'clip_\d+(?:_finished|_vo|_fade)?\.mp4')*$/
const framePattern = /^esrgan-frame-%07d\.(?:png|jpg)$/
const number = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i
const filters = /^(?:setpts|scale|pad|setsar|fps|format|fade|volume|aresample|aformat|anull|atempo|atrim|apad|asetpts|afade|adelay|amix|alimiter|overlay)(?:=|$)/
const cropFilter = /^crop=[1-9]\d*:[1-9]\d*:\(iw-ow\)\/2:\(ih-oh\)\*(?:0\.\d{6}|1\.000000)$/
// The full-frame compositor has one input/output and only fixed, file-free operations.
const preservedFrameFilter = /^(?:setpts=\d+\.\d{4}\*PTS,)?split\[bg\]\[fg\];\[bg\]scale=([1-9]\d*):([1-9]\d*):force_original_aspect_ratio=increase,crop=\1:\2,boxblur=20:2\[blur\];\[fg\]scale=\1:\2:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos\[subject\];\[blur\]\[subject\]overlay=\(W-w\)\/2:\(H-h\)\/2,setsar=1,fps=[1-9]\d*(?:\.\d+)?,format=yuv420p$/
const flags = new Set(['-y', '-shortest', '-an'])
const values: Record<string, RegExp> = {
  '-loop': /^1$/, '-stream_loop': /^-1$/, '-framerate': number,
  '-ss': number, '-t': number, '-ar': /^44100$/, '-ac': /^2$/,
  '-c': /^copy$/, '-c:v': /^(copy|libx264|libvpx-vp9|png)$/, '-c:a': /^(copy|aac|libopus)$/,
  '-b:a': /^(128|192)k$/, '-b:v': /^1M$/, '-preset': /^ultrafast$/, '-crf': number,
  '-pix_fmt': /^yuv420p$/, '-fflags': /^\+genpts$/, '-movflags': /^\+faststart$/,
  '-avoid_negative_ts': /^make_zero$/, '-map': /^(?:\d+:[av](?::\d+)?\??|\[(?:a|vout)\])$/,
  '-frames:v': number, '-compression_level': /^1$/, '-threads': /^1$/
}

function validFilterGraph(graph: string) {
  // Only the filters emitted by the export pipeline are permitted. None opens files.
  if (!/^[\w=+*.:,';()[\]/?|-]+$/.test(graph)) return false
  if (preservedFrameFilter.test(graph)) return true
  const duckWindow = String.raw`clip\(min\(\(t-\(-?\d+\.\d{3}\)\)\/0\.12,\(\d+\.\d{3}-t\)\/0\.24\),0,1\)`
  const musicVolume = new RegExp(String.raw`volume='(\d+(?:\.\d+)?(?:e-\d+)?)(?:\*\(1-0\.45\*clip\(${duckWindow}(?:\+${duckWindow})*,0,1\)\))?':eval=frame`, 'g')
  const withoutExpressions = graph
    .replace(/'between\(t,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\)'/g, '1')
    .replace(musicVolume, 'volume=$1')
  return withoutExpressions.split(/[,;]/).every((filter) => {
    const body = filter.replace(/^(?:\[[\w:]+\])+/, '')
    return cropFilter.test(body) || filters.test(body) && !body.includes("'")
  })
}

export function nativeArgs(args: unknown): string[] {
  if (!Array.isArray(args) || args.length < 3 || !args.every((arg) => typeof arg === 'string')) {
    throw new Error('Invalid export command')
  }
  const musicInput = args[2]
  if (args.length === 10 && typeof musicInput === 'string' && /^music_\d+\./.test(musicInput) &&
      fileName.test(musicInput) &&
      args.join('\n') === ['-nostats', '-i', musicInput, '-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-'].join('\n')) {
    return ['-hide_banner', '-nostdin', '-nostats', '-protocol_whitelist', 'file',
      '-format_whitelist', mediaFormats, '-threads', '2', ...args.slice(1)]
  }
  const output = args.at(-1)!
  if ((!fileName.test(output) && !framePattern.test(output)) || output === 'list.txt') {
    throw new Error('Invalid export output')
  }
  const result = ['-hide_banner', '-nostdin', '-y', '-filter_threads', '2', '-filter_complex_threads', '2']
  let concat = false
  for (let index = 0; index < args.length - 1; index++) {
    const option = args[index]
    if (flags.has(option)) {
      result.push(option)
      continue
    }
    const value = args[++index]
    if (index >= args.length - 1) throw new Error('Missing export option value')
    if (option === '-f' && value === 'concat' && args[index + 1] === '-safe' &&
        args[index + 2] === '0' && args[index + 3] === '-i' && args[index + 4] === 'list.txt') {
      concat = true
      index += 2
      continue
    }
    if (option === '-i') {
      if (concat ? value !== 'list.txt' : value === 'list.txt' || (!fileName.test(value) && !framePattern.test(value))) {
        throw new Error('Invalid export input')
      }
      result.push('-protocol_whitelist', 'file')
      if (/^cap_\d+\.png$/.test(value)) {
        // Use the PNG demuxer directly and avoid repeating the full whitelist for every caption.
        result.push('-f', 'png_pipe')
      } else {
        result.push('-format_whitelist', concat ? `concat,${mediaFormats}` : mediaFormats)
        if (concat) result.push('-f', 'concat', '-safe', '1')
      }
      // Limit CPU and memory per decoder when the graph opens many caption PNGs.
      result.push('-threads', '2', '-i', value)
      concat = false
      continue
    }
    const allowed = option === '-vf' || option === '-af' || option === '-filter_complex'
      ? validFilterGraph(value)
      : Object.hasOwn(values, option) && values[option].test(value)
    if (!allowed) throw new Error(`Unsupported export option: ${option}`)
    result.push(option, value)
  }
  if (!result.includes('-threads', result.lastIndexOf('-i') + 1)) result.push('-threads', '4')
  return [...result, output]
}

async function findBinary() {
  const windows = process.platform === 'win32'
  const paths = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    ...(windows ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'FFmpeg', 'bin')]
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/opt/local/bin'])
  ]
  for (const dir of new Set(paths.filter((dir) => path.isAbsolute(dir)))) {
    const candidate = path.join(dir, windows ? 'ffmpeg.exe' : 'ffmpeg')
    try {
      await access(candidate, constants.X_OK)
      const { stdout } = await shellFreeExec(candidate, ['-hide_banner', '-encoders'], { timeout: 4000, windowsHide: true })
      if (['libx264', 'aac', 'libvpx-vp9', 'libopus'].every((encoder) => new RegExp(`\\s${encoder}\\s`).test(stdout))) {
        return candidate
      }
    } catch {
      // The executable may be missing, broken or for a different architecture.
    }
  }
  return null
}

interface Session {
  dir: string
  binary: string
  pending?: Promise<number>
  controller: AbortController
  cleanup?: Promise<void>
}

export function registerNativeFFmpeg(ipc: IpcMain) {
  const sessions = new Map<WebContents, Session>()
  const starting = new Set<WebContents>()
  let quitting = false
  const close = (sender: WebContents) => {
    const job = sessions.get(sender)
    if (!job) return
    return job.cleanup ??= (async () => {
      job.controller.abort()
      await job.pending?.catch(() => {})
      try {
        await rm(job.dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
      } finally {
        sessions.delete(sender)
      }
    })()
  }
  const session = (sender: WebContents) => {
    const job = sessions.get(sender)
    if (!job || job.controller.signal.aborted) throw new Error('Export session is closed')
    return job
  }
  const file = (job: Session, name: string) => {
    if (!fileName.test(name)) throw new Error('Invalid export file name')
    return path.join(job.dir, name)
  }

  ipc.handle('export:start', async ({ sender }) => {
    if (starting.has(sender) || sessions.has(sender)) throw new Error('An export is already running')
    starting.add(sender)
    try {
      const binary = process.env.DRAMA_FLOW_DISABLE_NATIVE_FFMPEG === '1' ? null : await findBinary()
      if (!binary || quitting || sender.isDestroyed()) return false
      let dir: string
      try {
        dir = await mkdtemp(path.join(tmpdir(), 'drama-flow-export-'))
      } catch {
        return false
      }
      const controller = new AbortController()
      sessions.set(sender, { binary, dir, controller })
      const destroy = () => { void close(sender)?.catch(console.error) }
      sender.once('destroyed', destroy)
      sender.once('render-process-gone', destroy)
      controller.signal.addEventListener('abort', () => {
        sender.removeListener('destroyed', destroy)
        sender.removeListener('render-process-gone', destroy)
      }, { once: true })
      if (quitting || sender.isDestroyed()) await close(sender)
      return !controller.signal.aborted
    } finally {
      starting.delete(sender)
    }
  })
  ipc.handle('export:close', ({ sender }) => close(sender))
  ipc.handle('export:cancel', ({ sender }) => sessions.get(sender)?.controller.abort())
  ipc.handle('export:write', async ({ sender }, name: string, bytes: ArrayBuffer, append: boolean) => {
    const job = session(sender)
    const target = file(job, name)
    if (!stagedFileName.test(name) || !(bytes instanceof ArrayBuffer) || bytes.byteLength > chunkSize) {
      throw new Error('Invalid export data')
    }
    const data = Buffer.from(bytes)
    if (name === 'list.txt' && (append || !concatList.test(data.toString()))) {
      throw new Error('Invalid export concat list')
    }
    if (append) await appendFile(target, data)
    else await writeFile(target, data)
  })
  ipc.handle('export:read', async ({ sender }, name: string, offset: number) => {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid export read offset')
    const handle = await open(file(session(sender), name), 'r')
    try {
      const chunk = new Uint8Array(chunkSize)
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
      return chunk.buffer.slice(0, bytesRead)
    } finally {
      await handle.close()
    }
  })
  ipc.handle('export:delete', ({ sender }, name: string) => rm(file(session(sender), name), { force: true }))
  ipc.handle('export:list', ({ sender }) => readdir(session(sender).dir))
  ipc.handle('export:exec', async ({ sender }, args: unknown) => {
    const job = session(sender)
    if (job.pending) throw new Error('FFmpeg is already running')
    const command = nativeArgs(args)
    const child = spawn(job.binary, command, {
      cwd: job.dir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true
    })
    const kill = () => child.kill('SIGKILL')
    job.controller.signal.addEventListener('abort', kill, { once: true })
    job.pending = new Promise<number>((resolve, reject) => {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (!sender.isDestroyed()) sender.send('export:log', chunk.slice(-1600))
      })
      child.once('error', reject)
      child.once('close', (code) => resolve(code ?? -1))
    })
    try {
      return await job.pending
    } finally {
      job.pending = undefined
      job.controller.signal.removeEventListener('abort', kill)
    }
  })
  return () => {
    quitting = true
    if (sessions.size) return Promise.allSettled([...sessions.keys()].map(close))
  }
}
