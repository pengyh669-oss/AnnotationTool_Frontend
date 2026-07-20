import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve } from 'node:path'

const requiredFiles = [
  'vendor/ffmpeg/ffmpeg.exe',
  'vendor/ffmpeg/ffprobe.exe',
  'vendor/ffmpeg/LICENSE-GPL-3.0.txt',
  'vendor/ffmpeg/README.md',
]

for (const relativePath of requiredFiles) {
  const path = resolve(relativePath)
  await access(path, constants.R_OK)
  const info = await stat(path)
  if (!info.isFile() || info.size === 0) throw new Error(`FFmpeg 资源无效：${relativePath}`)
}

console.log('FFmpeg/ffprobe 打包资源检查通过')
