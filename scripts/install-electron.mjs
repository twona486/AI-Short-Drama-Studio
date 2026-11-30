import { existsSync } from 'node:fs'

const installer = new URL('../node_modules/electron/install.js', import.meta.url)

// Electron 43은 바이너리를 별도로 내려받으며, 개발 의존성을 생략하면 설치할 필요가 없다.
if (existsSync(installer) && !process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  await import(installer.href)
}
