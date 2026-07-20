import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

const MANAGED_FOLDERS = ['projects', 'pending', 'audio-library', 'peaks'] as const

export type DevelopmentStorageMigration = {
  migrated: boolean
  projects: number
  pending: number
  files: number
  skipped: number
}

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function copyFileVerified(source: string, destination: string) {
  ensureDirectory(dirname(destination))
  copyFileSync(source, destination)
  if (statSync(source).size !== statSync(destination).size) {
    throw new Error(`Storage migration verification failed: ${basename(source)}`)
  }
}

function copyReadableTree(
  source: string,
  destination: string,
  result: DevelopmentStorageMigration,
) {
  let entries
  try {
    entries = readdirSync(source, { withFileTypes: true })
  } catch {
    result.skipped += 1
    return
  }

  ensureDirectory(destination)
  for (const entry of entries) {
    const sourceEntry = join(source, entry.name)
    const destinationEntry = join(destination, entry.name)
    if (entry.isDirectory()) {
      copyReadableTree(sourceEntry, destinationEntry, result)
      continue
    }
    if (!entry.isFile()) {
      result.skipped += 1
      continue
    }
    try {
      copyFileVerified(sourceEntry, destinationEntry)
      result.files += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EACCES' || (error as NodeJS.ErrnoException).code === 'EPERM') {
        result.skipped += 1
        continue
      }
      throw error
    }
  }
}

function hasReadableMetadata(directory: string) {
  try {
    JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8'))
    return true
  } catch {
    return false
  }
}

function copyMetadataDirectories(
  sourceRoot: string,
  destinationRoot: string,
  result: DevelopmentStorageMigration,
  kind: 'projects' | 'pending',
) {
  if (!existsSync(sourceRoot)) return
  let entries
  try {
    entries = readdirSync(sourceRoot, { withFileTypes: true })
  } catch {
    result.skipped += 1
    return
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const source = join(sourceRoot, entry.name)
    if (!hasReadableMetadata(source)) {
      result.skipped += 1
      continue
    }
    copyReadableTree(source, join(destinationRoot, entry.name), result)
    if (kind === 'projects') {
      ensureDirectory(join(destinationRoot, entry.name, 'revisions'))
      ensureDirectory(join(destinationRoot, entry.name, 'exports'))
    }
    result[kind] += 1
  }
}

function ensureProjectWorkingDirectories(targetRoot: string) {
  const projectsRoot = join(targetRoot, 'projects')
  if (!existsSync(projectsRoot)) return
  let entries
  try {
    entries = readdirSync(projectsRoot, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const projectRoot = join(projectsRoot, entry.name)
    if (!hasReadableMetadata(projectRoot)) continue
    ensureDirectory(join(projectRoot, 'revisions'))
    ensureDirectory(join(projectRoot, 'exports'))
  }
}

export function migrateDevelopmentStorage(
  legacyRoot: string,
  targetRoot: string,
  legacyConfigPath: string,
  targetConfigPath: string,
): DevelopmentStorageMigration {
  const result: DevelopmentStorageMigration = {
    migrated: false,
    projects: 0,
    pending: 0,
    files: 0,
    skipped: 0,
  }

  ensureDirectory(dirname(targetConfigPath))
  if (!existsSync(targetConfigPath) && existsSync(legacyConfigPath)) {
    const temporaryConfig = `${targetConfigPath}.tmp`
    rmSync(temporaryConfig, { force: true })
    copyFileVerified(legacyConfigPath, temporaryConfig)
    renameSync(temporaryConfig, targetConfigPath)
  }

  if (existsSync(targetRoot)) {
    ensureProjectWorkingDirectories(targetRoot)
    return result
  }
  if (!existsSync(legacyRoot)) return result

  const temporaryRoot = `${targetRoot}.migrating`
  rmSync(temporaryRoot, { recursive: true, force: true })
  ensureDirectory(temporaryRoot)
  try {
    for (const folder of MANAGED_FOLDERS) ensureDirectory(join(temporaryRoot, folder))
    copyMetadataDirectories(
      join(legacyRoot, 'projects'),
      join(temporaryRoot, 'projects'),
      result,
      'projects',
    )
    copyMetadataDirectories(
      join(legacyRoot, 'pending'),
      join(temporaryRoot, 'pending'),
      result,
      'pending',
    )
    copyReadableTree(join(legacyRoot, 'audio-library'), join(temporaryRoot, 'audio-library'), result)
    copyReadableTree(join(legacyRoot, 'peaks'), join(temporaryRoot, 'peaks'), result)
    renameSync(temporaryRoot, targetRoot)
    ensureProjectWorkingDirectories(targetRoot)
    result.migrated = true
    return result
  } catch (error) {
    rmSync(temporaryRoot, { recursive: true, force: true })
    throw error
  }
}
