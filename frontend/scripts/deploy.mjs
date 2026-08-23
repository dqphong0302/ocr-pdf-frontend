import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const frontendRoot = fileURLToPath(new URL('..', import.meta.url))
const distRoot = path.join(frontendRoot, 'dist')
const deployRoot = path.dirname(frontendRoot)
const sourceAssets = path.join(distRoot, 'assets')
const targetAssets = path.join(deployRoot, 'assets')

await rm(targetAssets, { recursive: true, force: true })
await mkdir(targetAssets, { recursive: true })
await cp(sourceAssets, targetAssets, { recursive: true })

for (const name of await readdir(distRoot)) {
  if (name === 'assets') continue
  await cp(path.join(distRoot, name), path.join(deployRoot, name), { recursive: true })
}

console.log(`Deployed ${distRoot} -> ${deployRoot}`)
