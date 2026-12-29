// 从电脑的覆写脚本生成路由器用的规则文件 Lumex/Router.yaml(RFC-038 §7)。
//
// 路由器上的内核每小时来取这一份,与它本机的 config.yaml 合并后换上,所以分流只需要在 Lumex_active.js 里改一次。
// 改完覆写跑 `npm run build:router`;忘了跑,`npm test` 会失败。
//
// 路由器和电脑不同的地方都在 buildRouter 里。密钥、控制端口、TUN、机场清单这些只属于那台路由器的东西
// 不在这里,也不能放进来:内核看到不认识的项会整份拒绝(LumexCore component/follow)。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'

const root = path.resolve(import.meta.dirname, '..')
const SOURCE = path.join(root, 'Lumex/Lumex_active.js')
export const ROUTER_FILE = path.join(root, 'Lumex/Router.yaml')

// 与 LumexCore component/follow 的 allowedKeys 一致(d69cd65a+ 支持 protected-rules)
const KEYS = [
  'log-level', 'tcp-concurrent', 'unified-delay', 'global-ua', 'keep-alive-idle', 'keep-alive-interval',
  'find-process-mode', 'profile', 'geo-auto-update', 'geo-update-interval',
  'dns', 'hosts', 'sniffer', 'proxy-providers', 'proxy-groups', 'rule-providers', 'rules', 'protected-rules'
]
// 只属于电脑或那台路由器,由路由器本机的 config.yaml 决定
const LOCAL_KEYS = [
  'ipv6', 'allow-lan', 'bind-address', 'external-controller', 'skip-auth-prefixes', 'geox-url', 'tun', 'listeners'
]
// EMBY 只在电脑上看
const DROPPED_GROUPS = ['EMBY']
// 机场由路由器自己逐家拉取,合并写进这个文件(RFC-038 §3.6)
const AIRPORT_PROVIDER = '组合机场'
// 浏览器的 WebRTC 探测走 UDP,要跟网页同一个出口(RFC-040 A / RFC-041 / V5.04:补齐 UDP/123 与 5349 STUNS)。电脑上按进程识别浏览器,路由器看不到进程,按端口
const STUN = 'AND,((NETWORK,UDP),(DST-PORT,123/3478-3497/5349/19302-19309))'
// V5.04(P1-1):保留明确国内 NTP 校时 UDP/123 直连白名单，排在 STUN 之前避免路由器与内网设备校时走海外代理
const DOMESTIC_NTP = 'AND,((NETWORK,UDP),(DST-PORT,123),(OR,((DOMAIN,ntp.aliyun.com),(DOMAIN,ntp.tencent.com),(DOMAIN,time1.cloud.tencent.com),(DOMAIN,cn.pool.ntp.org),(DOMAIN,ntp.ntsc.ac.cn),(DOMAIN-SUFFIX,edu.cn))))'
// 路由器使用独立 FakeIP 网段(RFC-041 P0-05)，与 PC 端 198.18.0.1/16 错开，避免 SMHNR 并发抢答导致双端 FakeIP 冲突
const ROUTER_FAKE_IP_RANGE = '198.19.0.1/16'

export function runOverride(source, profile = {}) {
  const context = { console: { log() {}, warn() {}, error() {} } }
  vm.createContext(context)
  vm.runInContext(`${source}\n;globalThis.__main = main`, context, { timeout: 5000 })
  return JSON.parse(JSON.stringify(context.__main(profile)))
}

function routerGroups(groups) {
  return groups
    .filter((group) => !DROPPED_GROUPS.includes(group.name))
    .map((group) =>
      // 电脑上由界面按名单加这两项(nodeProfileGroups);路由器没有界面,写在文件里。
      // 新增的智能组还要在路由器启动脚本的 LUMEX_PROFILE_SELECT_CANARY 里登记,否则内核会退回上一版并报出来
      group.type === 'url-test' ? { ...group, 'routing-owner': 'nodeprofile', mode: 'coordinator' } : group
    )
}

function routerRules(rules, listeners) {
  const listenerNames = listeners.map((listener) => listener.name)
  const target = (rule) => rule.split(',').filter((part) => part !== 'no-resolve').at(-1)
  const kept = rules.filter(
    (rule) =>
      !/PROCESS-(NAME|PATH)/.test(rule) &&
      !DROPPED_GROUPS.includes(target(rule)) &&
      !listenerNames.some((name) => rule.startsWith(`IN-NAME,${name},`))
  )
  // 语音通话的媒体服务器也用这些端口,必须先归 Claude(兼容裸 IP-CIDR 与收紧为 UDP 的 AND+IP-CIDR)
  const lastClaude = kept.findLastIndex(
    (rule) => /^IP-CIDR6?,.*,Claude,no-resolve$/.test(rule) || /^AND,\(\(NETWORK,UDP\),\(IP-CIDR6?,.*,no-resolve\)\),Claude$/.test(rule)
  )
  if (lastClaude < 0) throw new Error('找不到 Claude 的地址段规则,不知道 STUN 规则该放哪')
  // 家里别的设备上的代理软件连自家节点,不能再走一遍代理(RFC-040 D)
  // 路由器 STUN 已覆盖 UDP/123，不再保留尾部 DST-PORT,123,DIRECT，避免语义歧义；
  // V5.04(P1-1):将国内 NTP 白名单与 STUN 插在 bambulab UDP DIRECT 之后(若存在)，防止劫持拓竹相机 WebRTC/TURN
  const withoutDirect123 = kept.filter((rule) => rule !== 'DST-PORT,123,DIRECT')
  const bambuUdp = withoutDirect123.findLastIndex((rule) => rule.startsWith('AND,((NETWORK,UDP),') && rule.includes('bambulab.com') && rule.endsWith(',DIRECT'))
  const lastClaudeAfter = withoutDirect123.findLastIndex(
    (rule) => /^IP-CIDR6?,.*,Claude,no-resolve$/.test(rule) || /^AND,\(\(NETWORK,UDP\),\(IP-CIDR6?,.*,no-resolve\)\),Claude$/.test(rule)
  )
  const insertAt = bambuUdp > lastClaudeAfter ? bambuUdp : lastClaudeAfter
  return ['NODE-SERVER,self,DIRECT', ...withoutDirect123.toSpliced(insertAt + 1, 0, `${DOMESTIC_NTP},DIRECT`, `${STUN},自动选择`, `${STUN},REJECT`)]
}

export function routerConfig(source) {
  const pc = runOverride(source)
  const unknown = Object.keys(pc).filter((key) => !KEYS.includes(key) && !LOCAL_KEYS.includes(key))
  if (unknown.length) throw new Error(`覆写里多了新的项,先定它归谁: ${unknown.join(', ')}`)

  const router = Object.fromEntries(KEYS.filter((key) => key in pc).map((key) => [key, pc[key]]))
  router['find-process-mode'] = 'off'
  router.dns = { ...router.dns, 'fake-ip-range': ROUTER_FAKE_IP_RANGE }
  delete router.dns.listen
  const { url, interval, ...airports } = router['proxy-providers'][AIRPORT_PROVIDER]
  router['proxy-providers'][AIRPORT_PROVIDER] = { ...airports, type: 'file' }
  router['proxy-groups'] = routerGroups(pc['proxy-groups'])
  router.rules = routerRules(pc.rules, pc.listeners ?? [])
  if (Array.isArray(pc['protected-rules'])) {
    const targetOf = (rule) => rule.split(',').filter((part) => part !== 'no-resolve').at(-1)
    // V5.06:路由器无 PROCESS-NAME 保护规则，且 component/follow 硬编码经 follow.proxy(自动选择) 探活
    // https://www.gstatic.com/generate_204；若把 gstatic.com 放进路由器 protected-rules 会触发 ErrPolicyReject 导致每次换规则必回滚。
    const routerExcludedProtected = new Set(['DOMAIN-SUFFIX,gstatic.com,Gemini', 'DOMAIN-SUFFIX,gstatic.cn,Gemini'])
    router['protected-rules'] = pc['protected-rules'].filter(
      (rule) => !/PROCESS-(NAME|PATH)/.test(rule) && !DROPPED_GROUPS.includes(targetOf(rule)) && !routerExcludedProtected.has(rule)
    )
  }
  return router
}

export function buildRouter(source) {
  const version = /^\/\/ 版本: (V[\d.]+)/m.exec(source)?.[1]
  if (!version) throw new Error('覆写脚本里没有版本号')
  // 内核从第一行方括号里取版本号;只有注释不同时不会重载
  return `# Lumex 路由器规则 [${version}]。由 tools/build-router.mjs 从 Lumex_active.js 生成,不要手改。\n${toYaml(routerConfig(source))}`
}

const scalar = (value) => JSON.stringify(value)
const keyText = (key) => (/^[a-z][a-z0-9-]*$/i.test(key) ? key : scalar(key))
const isBranch = (value) => value !== null && typeof value === 'object' && Object.keys(value).length > 0

/** 块状 YAML,每条规则占一行,方便看 diff。JSON 的字符串、数字、空列表和空表本身就是合法的 YAML。 */
export function toYaml(value, indent = '') {
  const lines = Array.isArray(value)
    ? value.map((item) => (isBranch(item) ? `- ${toYaml(item, `${indent}  `).trimStart()}` : `- ${scalar(item)}\n`))
    : Object.entries(value).map(([key, item]) =>
        isBranch(item) ? `${keyText(key)}:\n${toYaml(item, `${indent}  `)}` : `${keyText(key)}: ${scalar(item)}\n`
      )
  return lines.map((line) => indent + line).join('')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  fs.writeFileSync(ROUTER_FILE, buildRouter(fs.readFileSync(SOURCE, 'utf8')))
  console.log(`[build-router] ${path.relative(root, ROUTER_FILE)}`)
}
