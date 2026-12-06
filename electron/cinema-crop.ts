import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { FaceBounds } from '../src/utils/cinemaCrop'

const detect = `
ObjC.import('Foundation')
ObjC.import('Vision')
function run(paths) {
  return JSON.stringify(paths.flatMap(path => {
    const request = $.VNDetectFaceRectanglesRequest.alloc.init
    const bodies = $.VNDetectHumanRectanglesRequest.alloc.init
    bodies.upperBodyOnly = false
    const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(path), $({}))
    if (!handler.performRequestsError($([request, bodies]), null)) return []
    const results = request.results
    const boxes = []
    for (let i = 0; i < results.count; i++) {
      const box = results.objectAtIndex(i).boundingBox
      boxes.push([1 - box.origin.y - box.size.height, 1 - box.origin.y])
    }
    for (let i = 0; i < bodies.results.count; i++) {
      const box = bodies.results.objectAtIndex(i).boundingBox
      boxes.push([1 - box.origin.y - box.size.height, 1 - box.origin.y, "body"])
    }
    return boxes
  }))
}
`

export async function detectCinemaFaces(frames: unknown): Promise<FaceBounds[]> {
  if (process.platform !== 'darwin' || !Array.isArray(frames) || !frames.length || frames.length > 3 ||
      frames.some(frame => !(frame instanceof Uint8Array) || frame.length < 3 || frame.length > 512 * 1024 ||
        frame[0] !== 0xff || frame[1] !== 0xd8 || frame[2] !== 0xff)) return []
  const dir = await mkdtemp(join(tmpdir(), 'drama-cinema-'))
  try {
    // 고정된 스크립트에 임시 파일명만 인수로 전달한다.
    const paths = await Promise.all(frames.map(async (frame, i) => {
      const path = join(dir, `frame-${i}.jpg`)
      await writeFile(path, frame)
      return path
    }))
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', detect, ...paths], {
      timeout: 5000, maxBuffer: 64 * 1024
    })
    return JSON.parse(stdout)
  } catch {
    return []
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
