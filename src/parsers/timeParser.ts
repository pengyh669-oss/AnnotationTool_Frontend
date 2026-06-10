export function parseTimeToSeconds(time: string | null): number | null {
  if (!time) return null

  const parts = time.split(':').map(part => Number(part.trim()))

  if (parts.some(Number.isNaN)) return null

  if (parts.length === 2) {
    const [minutes, seconds] = parts
    if (minutes < 0) return null
    if (seconds < 0 || seconds >= 60) return null
    return minutes * 60 + seconds
  }

  if (parts.length === 3) {
    const [hours, minutes, seconds] = parts
    if (hours < 0) return null
    if (minutes < 0 || minutes >= 60) return null
    if (seconds < 0 || seconds >= 60) return null
    return hours * 3600 + minutes * 60 + seconds
  }

  return null
}

export function parseTimepointCodeToSeconds(timepoint: number): number | null {
  if (!Number.isFinite(timepoint) || timepoint < 0) return null

  const minutes = Math.floor(timepoint / 100)
  const seconds = timepoint % 100

  if (seconds < 0 || seconds >= 60) return null

  return minutes * 60 + seconds
}

export function formatTimepointCode(timepoint: number): string {
  if (!Number.isFinite(timepoint) || timepoint < 0) return String(timepoint)

  const minutes = Math.floor(timepoint / 100)
  const seconds = timepoint % 100

  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
