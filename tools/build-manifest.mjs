import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
fs.mkdirSync(dist, { recursive: true })

// 这份清单决定哪些产物受 sha256 完整性校验。漏登记不会报错,只会静默失去保护——
// Lumex/Lumex_active.js 就这样在清单外待了很久,而它恰恰是 GUI 实际拉取执行的那份。
const files = [
  'FlLumex_Override.js',
  'Lumex/Lumex.js',
  'Lumex/Lumex_active.js',
  'Lumex/Router.yaml',
  'Stash_Override.js',
  'Stash.stoverride',
  'IosStash/Stash.stoverride',
  'IosClash/Clash.yaml',
  'IosStash/Stash_Override.stoverride'
]
const artifacts = files.filter((file) => fs.existsSync(path.join(root, file))).map((file) => {
  const data = fs.readFileSync(path.join(root, file))
  return { path: file.replaceAll('\\', '/'), bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') }
})
const manifest = {
  schemaVersion: 'lumex.profile-manifest/v1',
  generatedAt: new Date().toISOString(),
  compatibility: { lumex: '>=1.9.6', lumexCore: '>=1.19.0', forbiddenCapabilities: ['mihomo-smart'] },
  artifacts
}
const encoded = `${JSON.stringify(manifest, null, 2)}\n`
fs.writeFileSync(path.join(dist, 'manifest.json'), encoded, 'utf8')

const privateKey = process.env.LUMEX_PROFILE_SIGNING_KEY_PEM
if (privateKey) {
  const signature = crypto.sign(null, Buffer.from(encoded), privateKey).toString('base64')
  fs.writeFileSync(path.join(dist, 'manifest.sig'), `${signature}\n`, 'utf8')
  console.log(`[manifest] signed ${artifacts.length} artifacts`)
} else {
  console.log(`[manifest] built ${artifacts.length} artifacts (unsigned; set LUMEX_PROFILE_SIGNING_KEY_PEM to sign)`)
}
