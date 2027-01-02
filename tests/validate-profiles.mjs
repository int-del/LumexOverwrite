import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { buildRouter, routerConfig, runOverride, ROUTER_FILE } from '../tools/build-router.mjs'

const root = path.resolve(import.meta.dirname, '..')
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/minimal-profile.json'), 'utf8'))
const scripts = ['FlLumex_Override.js', 'Lumex/Lumex.js', 'Lumex/Lumex_active.js', 'Stash_Override.js']
// Lumex_active.js 也给标准 mihomo(Mihomo Party)用:标准内核遇到不认识的组类型会让整份配置加载失败,
// LumexCore 专属类型只能经 lumex-type 声明(见 LumexCore adapter/outboundgroup/parser.go)。
const STANDARD_GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance'])

// RFC-031(2026-10-18 DNS 泄漏复盘)守住的不变量，只查仍在维护的 Lumex 两份脚本与 Lumex.yaml:
// 1. 按 IP 匹配的规则必须带 no-resolve——否则落到它的域名都要先在本地解析，国外域名因此被国内 DoH 看到;
// 2. 同一 DNS 条目里的多个上游是并发查询(不是主备),国内外 DoH 不能混在一条;默认上游不能是国内 DoH;fallback 不再用;
// 3. 节点域名解析(proxy-server-nameserver)不能走明文 DNS,否则运营商能看到机场域名。
const LEAK_GUARDED = new Set(['Lumex/Lumex.js', 'Lumex/Lumex_active.js'])
const IP_RULE = /^(GEOIP|IP-CIDR6?|IP-SUFFIX|IP-ASN),/i
const IP_SUBRULE = /\((GEOIP|IP-CIDR6?|IP-SUFFIX|IP-ASN),/i
const DOMESTIC_DNS = /alidns|doh\.pub|dnspod|223\.[56]\.[56]\.[56]|119\.29\.29\.29|1\.12\.12\.12|120\.53\.53\.53|114\.114\.11[45]\.11[45]/i
const FOREIGN_DNS = /\b1\.[01]\.[01]\.1\b|8\.8\.[48]\.[48]|cloudflare-dns|dns\.google|quad9|9\.9\.9\.9/i

function ipRulesWithoutNoResolve(rules) {
  // Array.from:output 来自 vm 沙箱，沙箱里的数组原型不同，deepEqual 会把两个空数组判成不等
  return Array.from(rules, String).filter((rule) => {
    if (IP_RULE.test(rule)) return !rule.split(',').map((part) => part.trim()).includes('no-resolve')
    if (/^(AND|OR|NOT),/i.test(rule) && IP_SUBRULE.test(rule)) return !/no-resolve/i.test(rule)
    return false
  })
}

function assertClaudeIsolation(label, profile) {
  const group = profile['proxy-groups'].find(g => g.name === 'Claude')
  assert.equal(group['strict-gate-on-pin'], true, label + ' must enforce pinned gates')
  const trace = group.urls.find(g => g.url === 'https://claude.ai/cdn-cgi/trace')
  assert.equal(trace['recheck-interval'], 300)
  assert.equal(trace['on-mismatch'], 'reject')
  const policy = profile.dns['nameserver-policy']
  const keys = Object.keys(policy)
  const ads = keys.indexOf('geosite:category-ads-all')
  const upstreams = ['https://1.1.1.1/dns-query#Claude', 'https://8.8.8.8/dns-query#Claude']
  assert(keys.indexOf('geosite:anthropic') >= 0 && keys.indexOf('geosite:anthropic') < ads)
  assert.deepEqual([...policy['geosite:anthropic']], upstreams)
  for (const key of keys) {
    assert(JSON.stringify(key).length <= 1024, label + ' YAML DNS policy key exceeds 1024 characters')
  }
  const protectedDomains = profile['protected-rules'].filter(rule =>
    /^DOMAIN(?:-SUFFIX)?,[^,]+,Claude$/.test(rule))
  assert(protectedDomains.length >= 113, label + ' Claude protected domain count fell')
  for (const rule of protectedDomains) {
    const [type, host] = rule.split(',')
    const pattern = (type === 'DOMAIN-SUFFIX' ? '+.' : '') + host
    const matches = keys.filter(key => key.split(',').includes(pattern))
    assert.equal(matches.length, 1, label + ' missing or duplicate DNS binding for ' + rule)
    assert(keys.indexOf(matches[0]) < ads, label + ' late DNS binding for ' + rule)
    assert.deepEqual([...policy[matches[0]]], upstreams, label + ' DNS route for ' + rule)
  }
  assert.equal(group['strict-gate-per-node'], true)
  assert.equal(group['strict-gate-close-on-mismatch'], true)
  const hosts = [
    '+.anthropic.com', '+.anthropic.dev', '+.claude.ai', '+.claude.com', '+.claudeusercontent.com',
    '+.claudemcpclient.com', '+.claudemcpcontent.com', '+.claude.app', '+.claude.dev', '+.claude.new',
    '+.claude.site', '+.clau.de', '+.ant.dev', '+.anthropic.team', '+.antspace.dev', '+.chatbotclaude.com',
    '+.claudeacademy.com', '+.claudepages.dev', '+.claudestudio.com', 'o1158394.ingest.us.sentry.io',
    'servd-anthropic-website.b-cdn.net', 'http-intake.logs.us5.datadoghq.com', '+.hcaptcha.com',
    '+.challenges.cloudflare.com', '+.segment.io', '+.segment.com'
  ]
  for (const host of hosts) {
    const key = keys.find(k => k.split(',').includes(host))
    assert(key && keys.indexOf(key) < ads, label + ' missing early DNS protection for ' + host)
    assert.deepEqual([...policy[key]], upstreams)
    const rule = (host.startsWith('+.') ? 'DOMAIN-SUFFIX,' + host.slice(2) : 'DOMAIN,' + host) + ',Claude'
    assert(profile.rules.includes(rule) && profile['protected-rules'].includes(rule), label + ' missing ' + rule)
  }
  assert(profile.rules.indexOf('DOMAIN,o1158394.ingest.us.sentry.io,Claude') < profile.rules.indexOf('GEOSITE,category-ads-all,REJECT'))
}

function assertDnsLeakGuards(label, dns, { requireIpDoh = false } = {}) {
  const list = (value) => (Array.isArray(value) ? value : [value]).map(String)
  assert(dns && typeof dns === 'object', `${label}: dns required`)
  assert(!dns.fallback?.length, `${label}: dns.fallback must stay removed (main nameserver is queried first)`)
  assert(!dns['fallback-filter'], `${label}: dns.fallback-filter must stay removed`)
  const main = list(dns.nameserver ?? [])
  assert(main.length > 0 && !main.some((s) => DOMESTIC_DNS.test(s)), `${label}: default nameserver must not be domestic`)
  for (const [key, value] of Object.entries(dns['nameserver-policy'] ?? {})) {
    const servers = list(value)
    assert(
      !(servers.some((s) => FOREIGN_DNS.test(s)) && servers.some((s) => DOMESTIC_DNS.test(s))),
      `${label}: nameserver-policy ${key} mixes foreign and domestic DoH (queried concurrently)`
    )
    if (requireIpDoh) {
      for (const s of servers) {
        if (s.startsWith('https://')) {
          assert(/^https:\/\/\d+\.\d+\.\d+\.\d+\//.test(s), `${label}: nameserver-policy ${key} must use IP-based DoH (no hostname bootstrap): ${s}`)
        }
      }
    }
  }
  for (const server of list(dns['proxy-server-nameserver'] ?? [])) {
    assert(/^(https|tls|quic):\/\//.test(server), `${label}: proxy-server-nameserver must be encrypted: ${server}`)
  }
  for (const pattern of list(dns['fake-ip-filter'] ?? [])) {
    assert(!/\bstun\b/i.test(pattern), `${label}: fake-ip-filter must not bypass STUN domains (returns real IPv4 that can escape split-route TUN): ${pattern}`)
  }
}

// EMBY 视频流量大,倍率高于 2 的节点按倍数扣套餐流量:V4.34 / Clash v1.10 起排除(用户要求,2 倍本身保留;
// V4.33 / v1.09 只排除 10 倍)。倍率写法各家不同,PC 与手机共用这组样例:接在节点名后面,高于 2 的必须排除,其余必须保留。
const EMBY_MULTIPLIER_OUT = ['×10', 'x10', '10x', '-10倍率', '10.0x', '×3', '[Max]×3', '2.5x', 'x2.5', '×2.05', '3倍', '[倍率:3]', '倍率3.0', '×100', '2.50X', '12x']
const EMBY_MULTIPLIER_KEEP = ['2.00x', '×2', 'x2.0', '2倍', '2x', '×1.5', '1.99x', '×1.0', '×0.5', '×0.1', '0.10x', '-0.01倍率', '-0.1倍率', '0.5倍率', '1倍', 'HK-10']

// 自建只放洛杉矶。真实节点名取自 2026-11-09 的组合机场。
function assertEmbyMembers(emby) {
  const anyMatch = (patterns, node) => patterns.split('`').some((p) => new RegExp(p, 'u').test(node))
  const keeps = (node) =>
    (!emby.filter || anyMatch(emby.filter, node)) && !(emby['exclude-filter'] && anyMatch(emby['exclude-filter'], node))
  const out = [
    'Navenix· 🇭🇰香港｜三网牛逼优化×10',
    'Navenix· 🇹🇼台湾｜三网牛逼优化×10',
    'Navenix· 🇺🇸美国｜三网牛逼优化×10',
    'Navenix· 🇭🇰香港｜SBV6｜三网优化×3',
    '微斯·🇭🇰HK-06[Max]×3',
    '自建·台北1·Reality',
    '自建·台北2·Reality',
    ...EMBY_MULTIPLIER_OUT.map((tag) => `某机场·🇭🇰香港 ${tag}`)
  ]
  const keep = [
    'Navenix· 🇭🇰香港01｜三网优化×0.5',
    'Navenix· 🇲🇴澳门01｜移动优化×0.1',
    'Sntp· 🇭🇰 HK09 2.00x',
    'Sntp· 🇨🇳 TW05 2.00x',
    'Sntp· 🇨🇳 TW01 0.20x',
    '一分·🇺🇸美国1号-0.01倍率',
    '一分·🇭🇰香港HKBN',
    '微斯·🇭🇰HK-10 · 备用入口',
    '星链·USVS1倍-iplc',
    '自建·洛杉矶·Reality',
    ...EMBY_MULTIPLIER_KEEP.map((tag) => `某机场·🇭🇰香港 ${tag}`)
  ]
  for (const node of out) assert(!keeps(node), `Lumex_active.js: EMBY must exclude ${node}`)
  for (const node of keep) assert(keeps(node), `Lumex_active.js: EMBY must keep ${node}`)
}

// V4.35(用户要求):ChatGPT 与 Claude 用同一组台湾出口;Google 组删除、并入 Gemini;VS Code 整进程走自动选择。
// V4.36(用户要求):Google、Gemini、YouTube 合并到 Gemini 组(YouTube 组删除);Gemini 用附近地区 + 美国,按名字排除
// 星链、一分(11-09 实测 Google 判中国或要人机验证的主要是这两家),其余返中返港等新内核用 Google 自己判定的国家过滤。
function assertAiGroupsAndRules(groups, rules) {
  const byName = Object.fromEntries(groups.map((group) => [group.name, group]))
  // V4.91:ShardX.js 已合入主脚本，Gemini / ChatGPT / Claude / Muse 四组统一仅用六条 ShardX 中转，
  //   无跨国自动回退；四组详细边界由 assertPrivateRelays 统一校验。
  const re = (pattern) => (pattern.startsWith('(?i)') ? new RegExp(pattern.slice(4), 'iu') : new RegExp(pattern, 'u'))
  // V4.63:ChatGPT 主健康检查测会话接口(2 字节),不测首页(每次约 150 KB)。
  assert.equal(byName.ChatGPT.urls[0].url, 'https://chatgpt.com/api/auth/session', 'Lumex_active.js: ChatGPT health check must use the light session endpoint')
  assert.equal(byName.ChatGPT.url, byName.ChatGPT.urls[0].url, 'Lumex_active.js: ChatGPT url must match its first health check')
  // V4.84:Gemini 主健康检查测 generate_204，避免 6 路中转高频整页 GET 把出口刷进 Google /sorry/
  assert.equal(byName.Gemini.urls[0].url, 'https://www.gstatic.com/generate_204', 'Lumex_active.js: Gemini primary health check must use generate_204 (V4.84)')
  assert.equal(byName.Gemini.url, byName.Gemini.urls[0].url, 'Lumex_active.js: Gemini url must match its first health check')
  // V4.68:手动选择组「地区一致」——Apple 与 Claude 判的地区一致的出口,只给全局模式手动挑
  {
    const group = byName['地区一致']
    assert(group && group.type === 'select' && group['empty-fallback'] === 'REJECT', 'Lumex_active.js: 地区一致 must be a select group that rejects when empty')
    assert.deepEqual([].concat(group.use), ['组合机场'], 'Lumex_active.js: 地区一致 picks from 组合机场')
    const member = (node) => re(group.filter).test(node) && !(group['exclude-filter'] && re(group['exclude-filter']).test(node))
    for (const node of ['悦·🇺🇸美国2', '悦·🇺🇸美国家宽2💎', 'Matcha·🇺🇸美国US 03', 'Matcha·🇹🇼台湾TW 04', '自建·台北2·Reality', '自建·洛杉矶·Reality']) {
      assert(member(node), `Lumex_active.js: 地区一致 must keep ${node}`)
    }
    for (const node of ['Matcha·🇹🇼台湾TW 01', 'Matcha·🇹🇼台湾TW 02', '悦·🇺🇸美国1', '自建·台北2·SS', '中转·香港-Matcha·🇹🇼台湾TW 03']) {
      assert(!member(node), `Lumex_active.js: 地区一致 must exclude ${node}`)
    }
    assert(!rules.some((rule) => rule.split(',').map((part) => part.trim()).includes('地区一致')), 'Lumex_active.js: no rule may point at 地区一致 (global mode only)')
  }
  assert(!byName.Google, 'Lumex_active.js: Google group was merged into Gemini (V4.35)')
  assert(!byName.YouTube, 'Lumex_active.js: YouTube group was merged into Gemini (V4.36)')
  // Cloudflare 国别判据抓不到 Google 判中国的节点、还误伤 Navenix 台湾(V4.36 去掉);不能再加回来
  assert(!(byName.Gemini.urls || []).some((entry) => /cdn-cgi\/trace/.test(entry.url)), 'Lumex_active.js: Gemini must not gate on Cloudflare trace')
  // V4.37:解锁判据用 Google 自己判定的国家(Gemini 首页三字母码)。V4.38 起严格模式(用户要求):评分模式的结论存盘、
  // 跨重启沿用且不分判据,装机后在位者 13 分钟没按新判据测过;严格模式重启后首个连接当场测
  const gates = (byName.Gemini.urls || []).filter((entry, i) => i >= 1 && entry['expected-body'])
  assert.equal(gates.length, 1, 'Lumex_active.js: Gemini needs exactly one Google-country gate')
  const [gate] = gates
  assert.equal(gate['expected-status'], '200', 'Lumex_active.js: Gemini gate must fail on the captcha redirect (302)')
  assert.equal(gate['on-mismatch'], 'reject', 'Lumex_active.js: Gemini gate is strict (V4.38)')
  assert.equal(gate['recheck-interval'], 7200, 'Lumex_active.js: Gemini gate recheck-interval must be 2h (V4.98)')
  assert.equal(gate['mismatch-backoff'], 7200, 'Lumex_active.js: Gemini gate mismatch-backoff must be 2h (V4.98)')
  const gateRe = new RegExp(gate['expected-body'], 'u')
  for (const code of ['TWN', 'JPN', 'KOR', 'SGP', 'USA']) assert(gateRe.test(`x,2,1,200,"${code}"y`), `Lumex_active.js: Gemini gate must accept ${code}`)
  // V4.77:后七个不在 Gemini 官方支持名单里
  for (const code of ['CHN', 'HKG', 'MAC', 'IRN', 'RUS', 'BLR', 'CUB', 'PRK', 'SYR', 'AFG']) assert(!gateRe.test(`x,2,1,200,"${code}"y`), `Lumex_active.js: Gemini gate must reject ${code}`)
  // V4.39 / V4.91:每个 AI 组按该服务自己的判定。Claude/ChatGPT 均走 ShardX 美国出口，严格判据。
  const strictGateOf = (name) => (byName[name].urls || []).filter((entry, i) => i >= 1 && entry['expected-body'])
  for (const [name, host] of [['ChatGPT', 'chatgpt.com'], ['Claude', 'claude.ai']]) {
    const [g, ...rest] = strictGateOf(name)
    // V4.56 / V4.57:Claude 另有家宽判据与风险判据;V4.77:ChatGPT 另有一条低风险家宽判据。都排在地区判据之后(见 assertClaudeResidentialGate)。
    assert(g && rest.length === (name === 'Claude' ? 2 : 1), `Lumex_active.js: ${name} needs exactly one exit-region gate, first`)
    assert.equal(g.url, `https://${host}/cdn-cgi/trace`, `Lumex_active.js: ${name} gate must use ${host}'s own Cloudflare trace`)
    assert.equal(g['on-mismatch'], 'reject', `Lumex_active.js: ${name} gate must be strict`)
    const traceRe = new RegExp(g['expected-body'].replace(/^\(\?m\)/, ''), 'mu')
    if (name === 'Claude') {
      assert(traceRe.test('fl=1\nip=65.86.231.62\nloc=US\ntls=TLSv1.3\n') && !traceRe.test('fl=1\nip=65.86.231.63\nloc=US\n') && !traceRe.test('fl=1\nip=65.86.231.62\nloc=TW\n'), 'Lumex_active.js: Claude gate must require ip=65.86.231.62 and loc=US')
    } else {
      assert(traceRe.test('fl=1\nloc=US\ntls=TLSv1.3\n') && !traceRe.test('fl=1\nloc=HK\n'), 'Lumex_active.js: ChatGPT gate must require loc=US')
    }
  }
  // V4.40:Muse 按 Meta 自己的判定(Instagram 首页 PolarisSiteData 的 country_code),必须 US、严格;不用登录页(按次数限频)
  {
    const [g, ...rest] = strictGateOf('Muse')
    assert(g && !rest.length, 'Lumex_active.js: Muse needs exactly one exit-region gate')
    assert.equal(g.url, 'https://www.instagram.com/', 'Lumex_active.js: Muse gate must use the Instagram home page (login page is rate-limited)')
    assert.equal(g['expected-status'], '200', 'Lumex_active.js: Muse gate must fail on redirects')
    // V4.42:内核 6a31fab0 起探测走 h2,Instagram 首页不再 302,恢复严格
    assert.equal(g['on-mismatch'], 'reject', 'Lumex_active.js: Muse gate must be strict')
    const metaRe = new RegExp(g['expected-body'], 'u')
    const page = (cc) => `x"PolarisSiteData",[],{"country_code":"${cc}","device_id":"A"}y`
    assert(metaRe.test(page('US')), 'Lumex_active.js: Muse gate must accept Meta US')
    for (const cc of ['CN', 'RU', 'ZM', 'HK']) assert(!metaRe.test(page(cc)), `Lumex_active.js: Muse gate must reject Meta ${cc}`)
  }
  const BUILTIN = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])
  const OPTIONS = new Set(['no-resolve', 'src'])
  for (const rule of rules) {
    const target = rule.split(',').map((part) => part.trim()).filter((part) => !OPTIONS.has(part)).at(-1)
    assert(BUILTIN.has(target) || byName[target], `Lumex_active.js: rule target not defined: ${rule}`)
  }
  const at = (rule) => rules.indexOf(rule)
  assert(at('GEOSITE,youtube,Gemini') >= 0 && at('GEOSITE,google,Gemini') >= 0, 'Lumex_active.js: YouTube and Google must go through Gemini')
  assert(at('PROCESS-NAME,Code.exe,自动选择') >= 0, 'Lumex_active.js: VS Code must go through 自动选择')
  // V4.50(用户要求):Cursor 组删除,Cursor 走 ChatGPT 组的台湾出口。不能落到自动选择:Cursor 按出口 IP 套用模型厂商的
  // 地区限制,香港出口会丢掉 Claude/GPT 模型。
  assert(!byName.Cursor, 'Lumex_active.js: Cursor group was merged into ChatGPT (V4.50)')
  const cursorRules = ['DOMAIN-SUFFIX,cursor.com', 'DOMAIN-SUFFIX,withcursor.com', 'DOMAIN-SUFFIX,cursor.sh', 'DOMAIN,api.cursor.sh', 'DOMAIN,api2.cursor.sh', 'DOMAIN,www.cursor.com', 'PROCESS-NAME,cursor.exe', 'PROCESS-NAME,Cursor.exe']
  for (const rule of cursorRules) {
    const i = at(`${rule},ChatGPT`)
    assert(i >= 0 && i < at('MATCH,自动选择'), `Lumex_active.js: ${rule} must go through ChatGPT`)
  }
  for (const rule of rules.filter((r) => /cursor/i.test(r))) assert(rule.endsWith(',ChatGPT'), `Lumex_active.js: Cursor rule must target ChatGPT: ${rule}`)
}

// 跳板组承载自建 SS2022:为空时必须 REJECT(回落直连会从家里直接过墙)。2026-11 悦通改名、三毛停用，
// 写死全名的两个跳板组被滤空、中转全断，所以这里用改名前后两种格式的节点名核对成员边界。
// mihomo 的 filter / exclude-filter 用 ` 分隔多条，任一条命中即算;引擎是 regexp2,这里的写法在 JS u 模式下语义一致。
// V4.57 删除美国(用户要求):落地都在台湾 / 洛杉矶,经美国去台湾的中转大多不通、比经香港慢。
const JUMP_REGIONS = ['台湾', '香港', '日本', '韩国', '新加坡']

function assertJumpGroups(groups) {
  const anyMatch = (patterns, node) => patterns.split('`').some((p) => new RegExp(p, 'u').test(node))
  const keeps = (group, node) =>
    (!group.filter || anyMatch(group.filter, node)) && !(group['exclude-filter'] && anyMatch(group['exclude-filter'], node))
  const jumps = groups.filter((group) => group.name.startsWith('跳板·'))
  assert.deepEqual(
    [...jumps].map((group) => group.name).sort(),
    ['跳板·台北2', ...JUMP_REGIONS.map((region) => `跳板·${region}`)].sort(),
    'Lumex_active.js: jump groups must be one per region plus 跳板·台北2'
  )
  for (const group of jumps) assert.equal(group['empty-fallback'], 'REJECT', `Lumex_active.js: ${group.name} must REJECT when empty`)
  const regional = jumps.filter((group) => group.name !== '跳板·台北2')
  // 每个样例只能进它自己的地区。样例取自真实节点名,含改名前后两种格式、旗子不对的(🇨🇳TW)和带「｜HK｜」线路标记的。
  // V4.92:Matcha·台湾TW 01~04 与 悦·台湾2 / 台湾家宽2💎 已不再作中转落地，放回 跳板·台湾(实测 65~87ms 低丢包)。
  // V5.02(RFC-041 P0-12):toconect 已耗尽(97.4%)，临时排除出跳板组与自动选择，续费后恢复。
  const samples = {
    台湾: ['微斯·🇨🇳TW-01 · 备用入口', 'Sntp· 🇨🇳 TW02', 'Navenix· 🇹🇼台湾02｜HK｜三网优化', '悦·🇹🇼台湾1', '悦·🇹🇼台湾2', '悦·🇹🇼台湾家宽2💎', 'Matcha·🇹🇼台湾TW 01', 'Matcha·🇹🇼台湾TW 03', '多宝·🇨🇳台湾01-AnyTLS'],
    香港: [
      '悦·🇭🇰香港家宽2💎', '悦·🇭🇰香港2', '悦·🇭🇰香港2 · A', '悦·悦 · 🇭🇰 香港家宽2💎', '微斯·🇭🇰HK-01 · 备用入口',
      '微斯·🇭🇰HK-05[Residential] · 备用入口', '🇭🇰 HK03', '星链·HK香港02', '星链·HK高速-香港03', 'Navenix· 🇭🇰香港02｜HK｜三网优化×0.5',
      'Matcha·🇭🇰HK Telecom 01'
    ],
    日本: ['悦·🇯🇵日本AI解锁1💎', '微斯·🇯🇵JP-02 · 备用入口', 'Navenix· 🇯🇵日本01｜HK｜三网优化', '悦·保底 JP', 'Matcha·🇯🇵JP Tokyo 01'],
    韩国: ['悦·🇰🇷韩国2', '微斯·🇰🇷KR-02 · 备用入口', 'Navenix· 🇰🇷韩国01｜HK｜三网优化'],
    新加坡: ['悦·🇸🇬新加坡1', '🇸🇬 SG02', '星链·sg新加坡02-中转', '微斯·🇸🇬SG-04[SG.GS] · 备用入口', '悦·保底 SG']
  }
  for (const [region, nodes] of Object.entries(samples)) {
    for (const node of nodes) {
      const hit = [...regional].filter((group) => keeps(group, node)).map((group) => group.name)
      assert.deepEqual(hit, [`跳板·${region}`], `Lumex_active.js: ${node} must only be in 跳板·${region}, got ${hit}`)
    }
  }
  // 远区、自建、勿跑大流量与仍当落地的节点不当跳板;澳门带「｜HK｜」标记也不算香港。
  for (const node of [
    '多宝·🇨🇳台湾-住宅1', '多宝·🇨🇳台湾-住宅2',
    '自建·台北1·Reality', '自建·台北2·Reality', '自建·洛杉矶·Reality', '一分·日本勿跑大流量', '一分·香港勿跑大流量',
    // V5.01:一分屏蔽高端口出站(43675/31625 静默断流)，排除出地区跳板组(与手机 Clash 对齐)
    '一分·🇭🇰香港HKBN', '一分·🇹🇼台湾', '一分·🇯🇵AWS日本1号', '一分·🇸🇬新加坡1号',
    // V5.02(RFC-041 P0-12):toconect 已耗尽，临时排除出跳板组
    'toconect·🇹🇼 台湾家宽1 x2 · 中转2', 'toconect·🇭🇰 香港（gomami）3 Hy2 x2.5', 'toconect·🇯🇵 东京premium2 x2', 'toconect·🇰🇷 韩国家宽2 x2 · 中转2', 'toconect·🇸🇬 新加坡premium4 Hy2 x2',
    '微斯·🇲🇴MO-01 · 备用入口', 'Navenix· 🇲🇴澳门01｜HK｜三网优化×0.5', 'Navenix· 🇬🇧英国01｜HK｜三网优化×0.5', '星链·SHKG-测试',
    // V4.57:没有美国跳板了,美国节点不进任何跳板组(「｜HK｜」线路标记也不算香港)。
    '星链·US拉斯维加斯01-IPLC', '星链·LAX-洛杉矶3', '微斯·🇺🇸US-02 · 备用入口', 'Navenix· 🇺🇸美国02｜HK｜三网优化', '悦·保底 US'
  ]) {
    const hit = [...regional].filter((group) => keeps(group, node)).map((group) => group.name)
    assert.deepEqual(hit, [], `Lumex_active.js: ${node} must not be a jump, got ${hit}`)
  }
  // V4.52:台北1 停用,地区组改测 gstatic(与跳板·台北2 相同)。不能再指向单台落地:那台一停,全组在测速里判死。
  for (const group of regional) {
    assert.equal(group.url, 'https://www.gstatic.com/generate_204', `Lumex_active.js: ${group.name} must test gstatic (${group.url})`)
    assert.equal(group['score-based'], true, `Lumex_active.js: ${group.name} must pick by delay`)
    assert.equal(group.type, 'fallback', `Lumex_active.js: ${group.name} must be fallback`)
  }
  // 跳板组排在一起,台北2 在最后。
  const names = [...groups].map((group) => group.name)
  const first = names.indexOf(`跳板·${JUMP_REGIONS[0]}`)
  assert.deepEqual(names.slice(first, first + jumps.length), [...JUMP_REGIONS.map((region) => `跳板·${region}`), '跳板·台北2'], 'Lumex_active.js: jump groups must stay together')
}

// V4.91:Muse 组仅收六条 ShardX 美国宾州中转(不再收机场散节点或台湾节点)。
function assertMuseLandingOnly(groups) {
  const muse = groups.find((group) => group.name === 'Muse')
  assert(muse, 'Lumex_active.js: Muse group required')
  const keeps = (node) => new RegExp(muse.filter, 'u').test(node)
  for (const node of ['中转·台湾-ShardX·美国·宾州', '中转·香港-ShardX·美国·宾州', '中转·日本-ShardX·美国·宾州', '中转·韩国-ShardX·美国·宾州', '中转·新加坡-ShardX·美国·宾州', '中转·台北2-ShardX·美国·宾州']) {
    assert(keeps(node), `Lumex_active.js: Muse must keep ${node}`)
  }
  for (const node of ['ShardX·美国·宾州', '中转·美国-自建·台北1·SS', '中转·香港-自建·洛杉矶·SS', '微斯·🇺🇸US-01 · 备用入口', '自建·台北1·Reality']) {
    assert(!keeps(node), `Lumex_active.js: Muse must exclude ${node}`)
  }
}

// V4.49:悦通订阅固定从台北2 拉。成员换路径不换出口:只收台北2 直连和以台北2 为落地的中转;
// 拿台北2 当跳板的中转出口在别处,裸 SS2022 会从家里直接过墙,悦通节点会随拉取失败消失,都不能进。
function assertSubscriptionFetch(groups, providers, rules, listeners) {
  const group = groups.find((g) => g.name === '订阅拉取')
  assert(group, 'Lumex_active.js: 订阅拉取 group required')
  assert.equal(group.type, 'fallback', 'Lumex_active.js: 订阅拉取 must switch automatically')
  assert.equal(group['score-based'], true, 'Lumex_active.js: 订阅拉取 must pick by delay')
  assert.equal(group['empty-fallback'], 'REJECT', 'Lumex_active.js: 订阅拉取 must REJECT when empty')
  for (const name of group.use) assert(providers[name], `Lumex_active.js: 订阅拉取 uses missing provider ${name}`)
  const viaJumps = JUMP_REGIONS.map((region) => `自建台北2SS经${region}`)
  assert.deepEqual([...group.use].sort(), ['组合机场', ...viaJumps].sort(), 'Lumex_active.js: 订阅拉取 must use 组合机场 plus every 台北2 relay')
  const keeps = (node) => new RegExp(group.filter, 'u').test(node)
  for (const node of ['自建·台北2·Reality', ...JUMP_REGIONS.map((region) => `中转·${region}-自建·台北2·SS`)]) {
    assert(keeps(node), `Lumex_active.js: 订阅拉取 must keep ${node}`)
  }
  for (const node of ['自建·台北2·SS', '中转·台北2-自建·台北1·SS', '中转·台北2-Matcha·🇹🇼TW Chunghwa 01', '自建·台北1·Reality', '中转·香港-自建·台北1·SS', '悦·🇭🇰香港1']) {
    assert(!keeps(node), `Lumex_active.js: 订阅拉取 must exclude ${node}`)
  }
  const at = rules.indexOf('DOMAIN,sso.yuetoto.com,订阅拉取')
  assert(at >= 0 && at < rules.indexOf('MATCH,自动选择'), 'Lumex_active.js: 悦通 subscription host must go through 订阅拉取')
  // V4.51(用户要求):Sub-Store 默认代理指向本机入口「订阅入口」,所有机场(含以后新加的)都走订阅拉取。
  const entrances = (listeners || []).filter((l) => l.name === '订阅入口')
  assert.equal(entrances.length, 1, 'Lumex_active.js: exactly one 订阅入口 listener required')
  const [entrance] = entrances
  assert.equal(entrance.type, 'http', 'Lumex_active.js: 订阅入口 must be an http proxy (Sub-Store only takes http/socks5 URLs)')
  assert.equal(entrance.listen, '127.0.0.1', 'Lumex_active.js: 订阅入口 must listen on loopback only')
  assert.equal(entrance.port, 7894, 'Lumex_active.js: 订阅入口 port is what Sub-Store default proxy points at')
  // 写了 proxy / rule 会跳过主规则:本地订阅 127.0.0.1:38324 会被送去台北2
  assert(!('proxy' in entrance) && !('rule' in entrance), 'Lumex_active.js: 订阅入口 must go through the main rules')
  const entry = rules.indexOf('IN-NAME,订阅入口,订阅拉取')
  assert(entry > rules.indexOf('IP-CIDR,127.0.0.0/8,DIRECT,no-resolve') && rules.indexOf('IP-CIDR,127.0.0.0/8,DIRECT,no-resolve') >= 0, 'Lumex_active.js: 订阅入口 rule must come after loopback DIRECT')
  // 之前只能是局域网 / 回环直连与 BoundaryAI 内网域名,不能有会截走机场域名的规则(如 yfjc.xyz 直连)
  for (const rule of rules.slice(0, entry)) {
    assert(/^(IP-CIDR,[^,]+,DIRECT,no-resolve|GEOIP,PRIVATE,DIRECT,no-resolve|DOMAIN-SUFFIX,boundaryai\.(com|cn),DIRECT)$/.test(rule), `Lumex_active.js: rule before 订阅入口 may capture airports: ${rule}`)
  }
}

// V4.53 / V4.54:阿里、京东有一批域名(风控 ynuf.aliapp.org、淘宝统计 mmstat.com 等)不在 GEOSITE,cn 里。
// TCP 要和购物页面同出口(国内)且排在去广告之后;浏览器 UDP(STUN)按国内目的地拒绝。
// 京东设备指纹 gia.jd.com 在广告列表里:规则与 DNS 都要在去广告之前放行(直连解析跟随 nameserver-policy,取第一条命中)。
function assertShoppingRiskControl(rules, dns) {
  const ads = rules.indexOf('GEOSITE,category-ads-all,REJECT')
  assert(ads >= 0, 'Lumex_active.js: ad blocking rule expected')
  for (const site of ['alibaba', 'jd']) {
    const at = rules.indexOf(`GEOSITE,${site},国内`)
    assert(at > ads && at < rules.indexOf('GEOSITE,geolocation-!cn,自动选择') && at < rules.indexOf('MATCH,自动选择'), `Lumex_active.js: GEOSITE,${site} must go through 国内 after ad blocking and before the proxy fallbacks`)
  }
  const browserUdp = rules.filter((rule) => rule.startsWith('AND,((NETWORK,UDP),') && rule.includes('PROCESS-NAME,msedge.exe'))
  assert.equal(browserUdp.length, 2, 'Lumex_active.js: expected the two browser UDP rules (domestic REJECT, rest 自动选择)')
  const [reject, rest] = browserUdp
  assert(reject.endsWith(',REJECT') && reject.includes('(GEOSITE,alibaba)') && reject.includes('(GEOSITE,jd)'), 'Lumex_active.js: browser UDP to alibaba / jd must be rejected as domestic')
  assert(rest.endsWith(',自动选择') && rules.indexOf(reject) < rules.indexOf(rest), 'Lumex_active.js: browser UDP REJECT must precede the 自动选择 rule')
  assert(rules.indexOf(rest) < rules.indexOf('GEOSITE,alibaba,国内'), 'Lumex_active.js: browser UDP rules must stay ahead of the alibaba TCP rule')
  const gia = rules.indexOf('DOMAIN,gia.jd.com,国内')
  assert(gia >= 0 && gia < ads, 'Lumex_active.js: gia.jd.com must be allowed before ad blocking')
  const policy = Object.keys(dns['nameserver-policy'] ?? {})
  assert(policy.includes('gia.jd.com') && policy.indexOf('gia.jd.com') < policy.indexOf('geosite:category-ads-all'), 'Lumex_active.js: gia.jd.com DNS must precede the ad rcode entry')
  assert(DOMESTIC_DNS.test(String(dns['nameserver-policy']['gia.jd.com'])), 'Lumex_active.js: gia.jd.com must resolve via domestic DoH')
}

// V4.66:BoundaryAI 内网域名公网查不到(NXDOMAIN),靠 hosts 解析到局域网。boundaryai.cn 只在内网用，通配兜底到 nginx 主入口，
// 以后新加的子域名不用再改脚本;已知站点保留精确条目(优先于通配);boundaryai.com 可能有公网站点，不能通配。
function assertBoundaryHosts(hosts, dns, rules) {
  const table = hosts ?? {}
  const lan = /^192\.168\.\d+\.\d+$/
  assert(lan.test(String(table['+.boundaryai.cn'])), 'Lumex_active.js: +.boundaryai.cn must fall back to an intranet address (V4.66)')
  for (const host of ['software.boundaryai.cn', 'skillhub.boundaryai.cn', 'pola.boundaryai.com']) {
    assert(lan.test(String(table[host])), `Lumex_active.js: ${host} must resolve to an intranet address`)
  }
  assert(!Object.keys(table).some((key) => /^[+*.]+\.?boundaryai\.com$/.test(key)), 'Lumex_active.js: boundaryai.com must not be wildcarded (may have public sites)')
  assert.notEqual(dns['use-hosts'], false, 'Lumex_active.js: dns.use-hosts must stay on for the intranet hosts')
  assert(rules.includes('DOMAIN-SUFFIX,boundaryai.cn,DIRECT'), 'Lumex_active.js: boundaryai.cn must go DIRECT')
}

// V4.65:oracle.com 在 geosite:cn 里走直连，只问阿里时会碰上阿里一阵一阵的 SERVFAIL(Oracle 控制台打不开)。
// 要同时问两家国内 DoH(并发，SERVFAIL 算失败、另一家顶上),且排在 geosite:cn 之前、去广告之后(取第一条命中)。
function assertOracleDomesticDns(dns) {
  const table = dns['nameserver-policy'] ?? {}
  const policy = Object.keys(table)
  const at = policy.indexOf('+.oracle.com')
  assert(at >= 0, 'Lumex_active.js: +.oracle.com nameserver-policy entry expected')
  assert(at < policy.indexOf('geosite:cn'), 'Lumex_active.js: +.oracle.com DNS must precede geosite:cn (first match wins)')
  assert(at > policy.indexOf('geosite:category-ads-all'), 'Lumex_active.js: ad rcode entry must stay ahead of +.oracle.com')
  const servers = (Array.isArray(table['+.oracle.com']) ? table['+.oracle.com'] : [table['+.oracle.com']]).map(String)
  assert(servers.some((s) => /1\.12\.12\.12/.test(s)) && servers.some((s) => /223\.5\.5\.5/.test(s)), 'Lumex_active.js: +.oracle.com must ask both Tencent IP-DoH (1.12.12.12) and Ali IP-DoH (223.5.5.5)')
  assert(servers.every((s) => DOMESTIC_DNS.test(s)), 'Lumex_active.js: +.oracle.com must resolve via domestic DoH only')
}

// V5.02 / Clash v1.32(RFC-041 P0-02 方案 A):撤出美亚购物与 awswaf.com 全局国内直连，统一走自动选择，
// 防止海外 AWS WAF 站点暴露中国家宽 IP 并触发与宿主站点的出口分歧。
function assertAmazonAndAwsWafProxy(relative, rules, adsRule, foreignRule) {
  const ads = rules.indexOf(adsRule)
  const foreign = rules.indexOf(foreignRule)
  assert(ads >= 0 && foreign >= 0, `${relative}: ${adsRule} and ${foreignRule} expected`)
  for (const suffix of ['aws.amazon.com', 'awswaf.com']) {
    const at = rules.indexOf(`DOMAIN-SUFFIX,${suffix},自动选择`)
    assert(at > ads && at < foreign, `${relative}: DOMAIN-SUFFIX,${suffix} must go through 自动选择 after ad blocking and before ${foreignRule}`)
    assert(!rules.some((rule) => rule.startsWith(`DOMAIN-SUFFIX,${suffix},`) && !rule.endsWith(',自动选择')), `${relative}: ${suffix} must not be routed to 国内/DIRECT`)
  }
  for (const suffix of ['amazon.com', 'media-amazon.com', 'ssl-images-amazon.com', 'images-amazon.com', 'payments-amazon.com']) {
    assert(!rules.some((rule) => rule === `DOMAIN-SUFFIX,${suffix},国内` || rule === `DOMAIN-SUFFIX,${suffix},DIRECT`), `${relative}: ${suffix} must not be forced DIRECT (RFC-041 方案 A)`)
  }
}

// V5.02 / Clash v1.32(RFC-041 P0-01):校验被 category-ads-all 涵盖的业务/风控/注册域必须排在去广告之前，
// 且在 PC/Router DNS nameserver-policy 中排在 geosite:category-ads-all 之前走海外 DoH。
function assertAdsBypassBeforeBlock(relative, rules, adsRule, dns) {
  const ads = rules.indexOf(adsRule)
  assert(ads >= 0, `${relative}: ${adsRule} expected`)
  for (const rule of [
    'DOMAIN,gia.jd.com,国内',
    'DOMAIN-SUFFIX,segment.io,Claude',
    'DOMAIN-SUFFIX,segment.com,Claude',
    'DOMAIN,o33249.ingest.us.sentry.io,ChatGPT',
    'DOMAIN,o33249.ingest.sentry.io,ChatGPT',
    'DOMAIN,browser-intake-datadoghq.com,ChatGPT',
    'DOMAIN,graph.instagram.com,Muse',
    'DOMAIN,graph-fallback.instagram.com,Muse'
  ]) {
    const at = rules.indexOf(rule)
    assert(at >= 0 && at < ads, `${relative}: ${rule} must precede ${adsRule} to avoid category-ads-all shadowing`)
  }
  if (dns) {
    const table = dns['nameserver-policy'] ?? {}
    const keys = Object.keys(table)
    const adIdx = keys.indexOf('geosite:category-ads-all')
    if (adIdx >= 0) {
      for (const key of [
        '+.segment.io,+.segment.com',
        'o33249.ingest.us.sentry.io,o33249.ingest.sentry.io,browser-intake-datadoghq.com',
        'graph.instagram.com,graph-fallback.instagram.com'
      ]) {
        const at = keys.indexOf(key)
        assert(at >= 0 && at < adIdx, `${relative}: DNS policy ${key} must precede geosite:category-ads-all`)
        const servers = [].concat(table[key]).map(String)
        assert(servers.every((s) => FOREIGN_DNS.test(s)), `${relative}: DNS policy ${key} must use foreign DoH`)
      }
    }
    const cnIdx = keys.indexOf('geosite:cn')
    if (cnIdx >= 0) {
      for (const key of ['auth.gfx.ms', '+.bambulab.cn', '+.bambulab.com', '+.bambulab.co', '+.bilibili.com', '+.qq.com']) {
        const at = keys.indexOf(key)
        assert(at >= 0 && at < cnIdx, `${relative}: DNS policy ${key} must precede geosite:cn (first match wins)`)
      }
    }
  }
}

// V4.70 / Clash v1.19:Claude 的附属域名与 claude.ai 同一出口。这些域名也在 geolocation-!cn、ai-chat 等大分类里,
// 必须排在它们前面;官方分类(GEOSITE,anthropic / RULE-SET,anthropic)只作兜底,逐条规则不能省(安装包自带的 geosite 较旧)。
const CLAUDE_COMPANION_RULES = [
  'DOMAIN-SUFFIX,claudeusercontent.com,Claude',
  'DOMAIN-SUFFIX,claudemcpcontent.com,Claude',
  'DOMAIN-SUFFIX,claudemcpclient.com,Claude',
  'DOMAIN-SUFFIX,claude.site,Claude',
  'DOMAIN-SUFFIX,claude.app,Claude',
  'DOMAIN-SUFFIX,claude.new,Claude',
  'DOMAIN-SUFFIX,claude.dev,Claude',
  'DOMAIN-SUFFIX,clau.de,Claude',
  'DOMAIN-SUFFIX,anthropic.dev,Claude',
  'DOMAIN,browser-intake-us5-datadoghq.com,Claude',
  'DOMAIN,http-intake.logs.us5.datadoghq.com,Claude',
  'DOMAIN-SUFFIX,intercom-sheets.com,Claude',
]
// V4.71 / Clash v1.20:语音通话直接连 IP,地址段要排在所有按 UDP 端口 / 浏览器进程分流的规则之前(拦 QUIC 的除外)。
// 末尾的 MATCH,REJECT 不能省:节点不支持 UDP 时内核会跳过 MATCH,自动选择,规则用完就直连。
const CLAUDE_ADDRESS_RULES = [
  'IP-CIDR,160.79.104.0/23,Claude,no-resolve',
  'IP-CIDR,153.61.224.0/22,Claude,no-resolve',
  'IP-CIDR6,2607:6bc0::/48,Claude,no-resolve',
  // V4.72 / Clash v1.21 / V5.02:语音的媒体服务器在 Google 云 us-east5(12-25 实测),取自 www.gstatic.com/ipranges/cloud.json，V5.02 收紧为仅 UDP
  ...[
    '8.231.32.0/20',
    '8.234.3.0/24',
    '8.234.4.0/22',
    '8.234.32.0/19',
    '8.237.160.0/19',
    '34.1.16.0/20',
    '34.4.102.0/23',
    '34.113.0.0/16',
    '34.127.160.0/20',
    '34.144.176.0/20',
    '34.152.112.0/20',
    '34.153.16.0/20',
    '34.157.32.0/22',
    '34.157.160.0/22',
    '34.162.0.0/16',
    '34.183.184.0/21',
    '34.184.184.0/21',
    '34.186.224.0/19',
    '136.79.128.0/17',
    '136.83.0.0/18',
  ].map((range) => `AND,((NETWORK,UDP),(IP-CIDR,${range},no-resolve)),Claude`),
]
function assertClaudeByAddressAndUdpBackstop(relative, rules, { requireDomainUdp = false, udpDomainTag = 'GEOSITE,anthropic' } = {}) {
  const udpToProxy = rules.findIndex((rule) => rule.startsWith('AND,((NETWORK,UDP),') && rule.endsWith(',自动选择'))
  assert(udpToProxy >= 0, `${relative}: UDP rule to 自动选择 expected`)
  if (requireDomainUdp) {
    const claudeDomainUdp = rules.findIndex((rule) => rule.startsWith('AND,((NETWORK,UDP),') && rule.endsWith(',Claude'))
    assert(claudeDomainUdp >= 0 && claudeDomainUdp < udpToProxy, `${relative}: Claude domain UDP rule must precede UDP rules to 自动选择`)
    for (const token of ['DOMAIN-SUFFIX,claude.ai', 'DOMAIN-SUFFIX,claude.com', 'DOMAIN-SUFFIX,anthropic.com', 'DOMAIN-SUFFIX,claudeusercontent.com', 'DOMAIN-SUFFIX,grok.com', 'DOMAIN-SUFFIX,x.ai', udpDomainTag]) {
      assert(rules[claudeDomainUdp].includes(token), `${relative}: Claude domain UDP rule must include ${token}`)
    }
  }
  for (const rule of CLAUDE_ADDRESS_RULES) {
    const at = rules.indexOf(rule)
    assert(at >= 0 && at < udpToProxy, `${relative}: ${rule} must precede the UDP rules to 自动选择`)
  }
  assert.equal(Array.from(rules).slice(-2).join(' | '), 'MATCH,自动选择 | MATCH,REJECT', `${relative}: MATCH,REJECT must back up MATCH,自动选择 for nodes without UDP`)
}
function assertClaudeCompanions(relative, rules, category, catchAlls) {
  const fallback = rules.indexOf(category)
  assert(fallback >= 0, `${relative}: ${category} expected`)
  for (const rule of CLAUDE_COMPANION_RULES) {
    const at = rules.indexOf(rule)
    assert(at >= 0 && at < fallback, `${relative}: ${rule} must precede ${category}`)
  }
  for (const rule of catchAlls) {
    const at = rules.indexOf(rule)
    assert(at >= 0 && fallback < at, `${relative}: ${category} must precede ${rule}`)
  }
}

// V4.55 / V4.94 / Clash v1.26:Outlook 邮箱、手机 Outlook 与微软账号登录/MFA/人机校验全链路走 Claude 组,
// 必须排在兜底规则(电脑 GEOSITE,microsoft / 手机 cn-site & MATCH)之前;
// live.com 整个后缀不能进来(OneDrive 文件走 storage.live.com)。Gmail 留在 google → Gemini。
function assertOutlookViaClaude(relative, rules, fallbackRule) {
  const fallback = rules.indexOf(fallbackRule)
  assert(fallback >= 0, `${relative}: ${fallbackRule} fallback expected`)
  for (const rule of [
    'DOMAIN-SUFFIX,outlook.com,Claude',
    'DOMAIN-SUFFIX,outlook.office.com,Claude',
    'DOMAIN-SUFFIX,outlook.office365.com,Claude',
    'DOMAIN-SUFFIX,outlook.live.com,Claude',
    'DOMAIN-SUFFIX,outlook.live.net,Claude',
    'DOMAIN-SUFFIX,outlook.cloud.microsoft,Claude',
    'DOMAIN-SUFFIX,outlookmobile.com,Claude',
    'DOMAIN-SUFFIX,acompli.net,Claude',
    'DOMAIN-SUFFIX,hotmail.com,Claude',
    'DOMAIN,smtp.office365.com,Claude',
    'DOMAIN,substrate.office.com,Claude',
    'DOMAIN,attachments.office.net,Claude',
    'DOMAIN,notification.m365.svc.cloud.microsoft,Claude',
    'DOMAIN,checkout.office.com,Claude',
    'DOMAIN-SUFFIX,delve.office.com,Claude',
    'DOMAIN,ecs.office.com,Claude',
    'DOMAIN,content.lifecycle.office.net,Claude',
    'DOMAIN,titles.prod.mos.microsoft.com,Claude',
    'DOMAIN,cspv2.core.microsoft,Claude',
    'DOMAIN,graph.microsoft.com,Claude',
    'DOMAIN,login.live.com,Claude',
    'DOMAIN,login.microsoft.com,Claude',
    'DOMAIN-SUFFIX,microsoftonline.com,Claude',
    'DOMAIN-SUFFIX,microsoftonline-p.com,Claude',
    'DOMAIN-SUFFIX,auth.microsoft.com,Claude',
    'DOMAIN-SUFFIX,msftidentity.com,Claude',
    'DOMAIN,login.windows.net,Claude',
    'DOMAIN,account.live.com,Claude',
    'DOMAIN,account.microsoft.com,Claude',
    'DOMAIN,signup.live.com,Claude',
    'DOMAIN-SUFFIX,hip.live.com,Claude',
    'DOMAIN,fpt.live.com,Claude',
    'DOMAIN,fpt.microsoft.com,Claude',
    'DOMAIN,dfp.microsoft.com,Claude',
    'DOMAIN,api.account.microsoft.com,Claude',
    'DOMAIN,myaccount.microsoft.com,Claude',
    'DOMAIN,mysignins.microsoft.com,Claude',
    'DOMAIN,c.live.com,Claude',
    'DOMAIN-SUFFIX,msauth.net,Claude',
    'DOMAIN-SUFFIX,msftauth.net,Claude',
    'DOMAIN-SUFFIX,msauthimages.net,Claude',
    'DOMAIN-SUFFIX,msftauthimages.net,Claude',
    'DOMAIN-SUFFIX,phonefactor.net,Claude',
    'DOMAIN,auth.gfx.ms,Claude',
  ]) {
    const at = rules.indexOf(rule)
    assert(at >= 0 && at < fallback, `${relative}: ${rule} must precede ${fallbackRule}`)
  }
  assert(!rules.some((rule) => /^DOMAIN-SUFFIX,live\.com,/.test(rule)), `${relative}: live.com must not be routed as a whole suffix`)
  assert(!rules.some((rule) => /gmail|mail\.google/i.test(rule) && rule.endsWith(',Claude')), `${relative}: Gmail must stay on the Gemini group`)
}

// V4.96 / Clash v1.28:Apple / App Store 三端干净全直连校验:
// 1. 17.0.0.0/8 必须直连(带 no-resolve)且排在 STUN / 浏览器 UDP 代理规则之前;
// 2. App Store / Apple Store 基础域(apple.com / icloud.com / mzstatic.com / apple 分类)必须直连且排在兜底规则之前;
// 3. 不再常驻代理 TestFlight / Apple Intelligence(gspe1-ssl) / Apple TV+ / Apple News，避免国行设备地区割裂与地图偏移;
// 4. 电脑与路由器 DNS nameserver-policy 中 geosite:apple 与 +.apple.com 走国内 DoH，无多余 Apple 国外 DoH 条目。
function assertAppleStoreRouting(relative, rules, { appleFallbackRule, afterDirectRule, dns }) {
  const cidr17 = rules.indexOf('IP-CIDR,17.0.0.0/8,DIRECT,no-resolve')
  assert(cidr17 >= 0, `${relative}: IP-CIDR,17.0.0.0/8,DIRECT,no-resolve required`)
  const firstUdpProxy = rules.findIndex((rule) => rule.startsWith('AND,((NETWORK,UDP),') && rule.endsWith(',自动选择'))
  assert(firstUdpProxy >= 0 && cidr17 < firstUdpProxy, `${relative}: 17.0.0.0/8 DIRECT must precede UDP-to-自动选择 rules`)

  const directRules = ['DOMAIN-SUFFIX,apple.com,DIRECT', 'DOMAIN-SUFFIX,icloud.com,DIRECT', 'DOMAIN-SUFFIX,mzstatic.com,DIRECT', appleFallbackRule]
  const directIndices = directRules.map((rule) => {
    const idx = rules.indexOf(rule)
    assert(idx >= 0, `${relative}: ${rule} required`)
    return idx
  })
  // V5.05:appleid.apple.com / idmsa.apple.com 为 iCloud/App Store 主认证域，禁止拆走代理以免国区 Apple ID 跨洲分裂
  for (const authHost of ['appleid.apple.com', 'idmsa.apple.com', 'appleid.cdn-apple.com']) {
    assert(!rules.some((rule) => rule.includes(authHost)), `${relative}: ${authHost} must stay clean DIRECT via apple.com (V5.05 revert)`)
  }
  const lastDirect = Math.max(...directIndices)
  const afterDirect = rules.indexOf(afterDirectRule)
  assert(afterDirect >= 0 && lastDirect < afterDirect, `${relative}: Apple DIRECT rules must precede ${afterDirectRule}`)

  for (const forbidden of [
    'testflight.apple.com',
    'beta.itunes.apple.com',
    'gspe1-ssl.ls.apple.com',
    'apple-relay.apple.com',
    'apple-intelligence',
    'apple-tvplus',
    'tv.apple.com',
    'apple.news',
  ]) {
    assert(!rules.some((rule) => rule.includes(forbidden)), `${relative}: ${forbidden} must not have a permanent proxy rule (V4.96 clean DIRECT)`)
  }

  if (dns) {
    const table = dns['nameserver-policy'] ?? {}
    for (const key of ['geosite:apple', '+.apple.com', '+.icloud.com', '+.mzstatic.com']) {
      assert(table[key], `${relative}: DNS policy ${key} required`)
      assert([].concat(table[key]).every((s) => DOMESTIC_DNS.test(String(s))), `${relative}: DNS policy ${key} must use domestic DoH`)
    }
    for (const removed of [
      'testflight.apple.com,beta.itunes.apple.com',
      'geosite:apple-intelligence',
      'geosite:apple-tvplus',
      '+.apple.news,news-edge.apple.com,news-client.apple.com',
    ]) {
      assert(!(removed in table), `${relative}: DNS policy ${removed} must be removed (V4.96 clean DIRECT)`)
    }
  }
}

// 中转 = 每个地区 × 每个落地,加经台北2 的一条(V4.52 删掉台北1 前是两条)。前缀和前置跳板必须对应,否则中转走错跳板或进错组。
function assertRelayMatrix(providers) {
  // V4.48:悦·台湾家宽2(代理集名前半「台湾家宽」)注释掉了——悦通 11-17 起不在组合机场里。恢复时把它加回下面两处。
  const expected = new Map([
    ['Matcha台湾家宽经台北2', '台北2'],
    // V4.56:Claude 专用落地,也经台北2。V4.62 删掉悦台湾家宽(出口 IP 轮换)。
    ['多宝台湾住宅经台北2', '台北2'],
    // V4.73:厚道只配这两条,少让机场看到来源地址。V4.74:经台湾换成经日本(跳板·台湾成员太少、不稳)。
    ['厚道台湾家宽经日本', '日本'],
    ['厚道台湾家宽经新加坡', '新加坡'],
    // V4.91:ShardX 合并进主脚本，经 6 个跳板中转。
    ['ShardX美国经台北2', '台北2']
  ])
  for (const region of JUMP_REGIONS) {
    for (const landing of ['Matcha台湾家宽', '自建台北2SS', '自建洛杉矶SS', '多宝台湾住宅', 'ShardX美国']) {
      if (landing === 'Matcha台湾家宽' && region === '台湾') continue
      expected.set(`${landing}经${region}`, region)
    }
  }
  const relays = Object.entries(providers).filter(([, provider]) => provider.override?.['dialer-proxy'])
  assert.deepEqual(relays.map(([name]) => name).sort(), [...expected.keys()].sort(), 'Lumex_active.js: relay providers must be region x landing')
  for (const [name, provider] of relays) {
    const region = expected.get(name)
    assert.equal(provider.override['dialer-proxy'], `跳板·${region}`, `Lumex_active.js: relay ${name} jump`)
    assert.equal(provider.override['additional-prefix'], `中转·${region}-`, `Lumex_active.js: relay ${name} prefix`)
  }
}

// V4.73:厚道整家不进组合机场(精品线路不能大量下载,也不当跳板),只由三个专用代理集取台湾家宽的「稳定」。
// 名字取自 12-25 的订阅,去掉【精品】等标记、加「厚道·」前缀后的样子(Sub-Store 与路由器同一套改名)。
function assertHoudaoOnlyForAi(providers, groups) {
  const combined = providers['组合机场']
  const inCombined = (node) => new RegExp(combined.filter.replace(/^\(\?i\)/, ''), 'iu').test(node) && !new RegExp(combined['exclude-filter'], 'u').test(node)
  const target = '厚道·🇹🇼台湾家宽01 · 稳定'
  const others = ['厚道·🇹🇼台湾家宽01 · 加速', '厚道·🇯🇵日本家宽01 ×5', '厚道·🇺🇸美国家宽中转01 ×5', '厚道·v4🇯🇵东京02', '厚道·v6🇸🇬新加坡10 · 稳定', '厚道·单日超百G专用02 · 稳定', '厚道·ℹ️ 新开通账号：部分线路开通 7 天后开放']
  for (const node of [target, ...others]) assert(!inCombined(node), `Lumex_active.js: 组合机场 must exclude ${node}`)
  for (const node of ['Matcha·🇹🇼台湾TW 01', '悦·🇺🇸美国家宽1💎', '自建·台北2·Reality']) assert(inCombined(node), `Lumex_active.js: 组合机场 must keep ${node}`)
  const names = ['厚道台湾家宽直连', '厚道台湾家宽经日本', '厚道台湾家宽经新加坡']
  assert.deepEqual(Object.keys(providers).filter((name) => name.startsWith('厚道')).sort(), [...names].sort(), 'Lumex_active.js: 厚道 providers')
  for (const name of names) {
    const provider = providers[name]
    assert(provider.type === 'file' && provider.path === combined.path, `Lumex_active.js: ${name} must read the 组合机场 file`)
    const filter = new RegExp(provider.filter, 'u')
    assert(filter.test(target), `Lumex_active.js: ${name} must keep ${target}`)
    for (const node of [...others, '悦·🇹🇼台湾家宽2💎']) assert(!filter.test(node), `Lumex_active.js: ${name} must exclude ${node}`)
  }
  assert.equal(providers['厚道台湾家宽直连'].override, undefined, 'Lumex_active.js: 厚道台湾家宽直连 must have no jump')
  for (const group of groups) {
    for (const name of names) assert(!([].concat(group.use || []).includes(name)), `Lumex_active.js: V4.91 AI groups moved to ShardX only, ${group.name} must not use ${name}`)
  }
}

// V4.56(RFC-028 §16) / V4.91:Claude 与 ChatGPT 的解锁判据与出口信息校验。
function assertClaudeResidentialGate(groups) {
  const byName = Object.fromEntries(groups.map((group) => [group.name, group]))
  const claude = byName.Claude
  const gates = (claude.urls || []).filter((entry, i) => i >= 1 && entry['expected-body'])
  assert.equal(gates.length, 3, 'Lumex_active.js: Claude needs the region, residential and risk gates')
  const [region, home, risk] = gates
  assert(/cdn-cgi\/trace/.test(region.url), 'Lumex_active.js: the region gate must come first (its observation feeds the UI badge)')
  // V4.57 取值(RFC-028 §17):内核用 regexp2,(?m) 写在正则里;JS 去掉前缀改用 m 标志,语义一致。
  const observeRe = (pattern) => new RegExp(pattern.replace(/^\(\?m\)/, ''), pattern.startsWith('(?m)') ? 'mu' : 'u')
  const observed = (observe, body) =>
    Object.keys(observe).sort().map((label) => [label, observeRe(observe[label]).exec(body)?.[1]]).filter(([, v]) => v).map(([l, v]) => `${l}=${v}`).join(' ')
  assert.equal(observed(region.observe, 'fl=1\nh=claude.ai\nip=65.86.231.62\nts=1\ncolo=IAD\nloc=US\ntls=TLSv1.3\n'), 'colo=IAD ip=65.86.231.62 loc=US',
    'Lumex_active.js: the region gate observes colo, ip and loc')
  // 公开仓库只能写占位,不能出现密钥
  assert.equal(home.url, 'https://sg.ipapi.is/?key={secret:ipapi}', 'Lumex_active.js: residential gate must use sg.ipapi.is with the {secret:ipapi} placeholder')
  assert.equal(home['on-mismatch'], 'reject', 'Lumex_active.js: residential gate is strict')
  assert.equal(home['expected-status'], '200', 'Lumex_active.js: residential gate expects 200')
  assert.equal(home['unavailable-status'], '403/429', 'Lumex_active.js: 403 / 429 mean the source is unavailable, not a mismatch')
  assert.equal(home['mismatch-fallback'], undefined, 'Lumex_active.js: V4.91 ShardX Claude must not cross-country fallback')
  const ipapi = (fields, ip = '65.86.231.62') => `{\n  "ip": "${ip}",\n  "rir": "ARIN",\n  "is_bogon": false,\n  "is_mobile": false,\n${fields}\n}`
  const company = (type) => `  "company": {\n    "name": "x",\n    "abuser_score": "0.0004 (Very Low)",\n    "domain": "x",\n    "type": "${type}",\n    "network": "x",\n    "netname": "x"\n  },`
  const flags = ({ dc = true, vpn = false, proxy = false, abuser = false } = {}) =>
    `  "is_datacenter": ${dc},\n  "is_tor": false,\n  "is_proxy": ${proxy},\n  "is_vpn": ${vpn},\n  "is_abuser": ${abuser},`
  const homeRe = new RegExp(home['expected-body'], 'u')
  assert(homeRe.test(ipapi(`${flags()}\n${company('isp')}`)), 'Lumex_active.js: ShardX 65.86.231.62 isp answer must pass')
  for (const [why, body] of [
    ['wrong ip', ipapi(`${flags({ dc: false })}\n${company('isp')}`, '65.86.231.63')],
    ['hosting company', ipapi(`${flags()}\n${company('hosting')}`)],
    ['vpn', ipapi(`${flags({ vpn: true })}\n${company('isp')}`)],
    ['proxy', ipapi(`${flags({ proxy: true })}\n${company('isp')}`)],
    ['abuser', ipapi(`${flags({ abuser: true })}\n${company('isp')}`)],
    ['short anonymous answer', '{"ip": "65.86.231.62", "company": "x"}']
  ]) {
    assert(!homeRe.test(body), `Lumex_active.js: residential gate must reject ${why}`)
  }
  assert.equal(observed(home.observe, ipapi(`${flags({ dc: false })}\n${company('isp')}\n  "asn": {\n    "type": "hosting"\n  },`)), 'datacenter=false type=isp',
    'Lumex_active.js: the residential gate observes the company type (not the ASN type) and the datacenter flag')
  assert.equal(observed(home.observe, ipapi(`${flags({ dc: true })}\n${company('hosting')}`)), 'datacenter=true type=hosting', 'Lumex_active.js: hosting and the datacenter flag are observed')
  const backup = home.backup
  assert(backup && backup.url === 'https://my.ippure.com/v1/info' && backup['unavailable-status'] === '403/429', 'Lumex_active.js: residential gate needs the ippure backup')
  const pureRe = new RegExp(backup['expected-body'], 'u')
  const pure = (residential, score) =>
    `{\n  "ip": "x",\n  "asn": 3462,\n${score === undefined ? '' : `  "fraudScore": ${score},\n`}  "isResidential": ${residential},\n  "isBroadcast": false\n}`
  // V4.57:备用只判家宽,风险交给风险判据。
  for (const score of [1, 9, 30, 57]) assert(pureRe.test(pure(true, score)), `Lumex_active.js: ippure backup judges residential only (fraudScore ${score})`)
  assert(!pureRe.test(pure(false, 5)), 'Lumex_active.js: ippure backup must reject isResidential=false')
  assert.equal(observed(backup.observe, pure(true, 7)), 'residential=true risk=7', 'Lumex_active.js: the ippure backup observes residential and risk')

  assert(risk, 'Lumex_active.js: Claude needs the risk gate')
  assert.equal(risk.url, backup.url, 'Lumex_active.js: the risk gate shares the ippure URL with the residential backup')
  assert.equal(risk['expected-status'], backup['expected-status'], 'Lumex_active.js: same expected-status, or the kernel cannot share the request')
  assert.equal(risk['on-mismatch'], 'reject', 'Lumex_active.js: the risk gate is strict')
  assert.equal(risk['on-unavailable'], undefined, 'Lumex_active.js: no risk score, no pass (V4.61): an unavailable ippure must not count as a pass')
  assert.equal(risk['unavailable-status'], '403/429', 'Lumex_active.js: 403 / 429 pause ippure instead of failing nodes')
  assert.equal(risk['mismatch-fallback'], undefined, 'Lumex_active.js: V4.91 ShardX Claude risk gate must not fallback')
  const riskRe = new RegExp(risk['expected-body'], 'u')
  for (const score of [0, 1, 5, 9]) assert(riskRe.test(pure(true, score)), `Lumex_active.js: the risk gate must pass fraudScore ${score}`)
  assert(!riskRe.test(pure(true, undefined)), 'Lumex_active.js: an answer without fraudScore is a mismatch (V4.61)')
  assert(!riskRe.test('<html>busy</html>'), 'Lumex_active.js: a non-JSON answer is a mismatch')
  for (const score of [10, 11, 12, 14, 15, 40, 57, 99, 100, 150]) assert(!riskRe.test(pure(true, score)), `Lumex_active.js: the risk gate must reject fraudScore ${score}`)
  assert.equal(observed(risk.observe, pure(true, 12)), 'risk=12', 'Lumex_active.js: the risk gate observes the score')

  // V4.77 / V4.91 ChatGPT:低风险家宽且严格不回退。
  {
    const [where, low, ...rest] = byName.ChatGPT.urls.filter((entry, i) => i >= 1 && entry['expected-body'])
    assert(low && !rest.length, 'Lumex_active.js: ChatGPT needs the region gate and one low-risk residential gate')
    assert.deepEqual({ ...where.observe }, { ...region.observe }, 'Lumex_active.js: ChatGPT region gate observes the same fields as Claude')
    assert.equal(low.url, risk.url, 'Lumex_active.js: ChatGPT low-risk gate asks ippure, not the shared ipapi.is quota')
    assert.equal(low.backup, undefined, 'Lumex_active.js: ChatGPT low-risk gate has no backup that would use the ipapi.is quota')
    assert.equal(low['on-mismatch'], 'reject', 'Lumex_active.js: ChatGPT low-risk gate is strict')
    assert.equal(low['unavailable-status'], '403/429', 'Lumex_active.js: ChatGPT low-risk gate treats 403/429 as unavailable')
    assert.equal(low['mismatch-fallback'], undefined, 'Lumex_active.js: V4.91 ShardX ChatGPT must not fallback')
    const lowRe = new RegExp(low['expected-body'], 'u')
    for (const [isp, score, want] of [[true, 0, true], [true, 9, true], [true, 10, false], [true, 40, false], [false, 3, false], [true, undefined, false]]) {
      assert.equal(lowRe.test(pure(isp, score)), want, `Lumex_active.js: ChatGPT low-risk gate on isResidential=${isp} fraudScore=${score}`)
    }
    assert.equal(observed(low.observe, pure(true, 6)), 'residential=true risk=6', 'Lumex_active.js: ChatGPT low-risk gate observes both fields')
  }

  // V4.76 出口信息(RFC-028 §20):ChatGPT、Gemini、Muse 三组单独查,不进 urls、不带任何判定用的项;Claude 组由判据给出,不另写。
  assert.deepEqual([...groups].filter((group) => group['exit-info']).map((group) => group.name).sort(), ['ChatGPT', 'Gemini', 'Muse'],
    'Lumex_active.js: exactly these groups show exit info')
  // V4.78(RFC-028 §21.3):只有 Gemini 把风险分算进得分;Claude、ChatGPT 靠判据,Muse 只显示。
  assert.deepEqual([...groups].filter((group) => 'exit-info-risk-weight' in group).map((group) => [group.name, group['exit-info-risk-weight']]), [['Gemini', 20]],
    'Lumex_active.js: only Gemini scores by exit risk')
  for (const name of ['ChatGPT', 'Gemini', 'Muse']) {
    const [kind, score, ...rest] = byName[name]['exit-info']
    assert.equal(rest.length, 0, `Lumex_active.js: ${name} exit-info has two lookups`)
    for (const source of [kind, kind.backup, score]) {
      for (const key of ['expected-body', 'on-mismatch', 'mismatch-fallback', 'weight']) assert.equal(source[key], undefined, `Lumex_active.js: ${name} exit-info must not judge (${key})`)
      assert.equal(source['unavailable-status'], '403/429', `Lumex_active.js: ${name} exit-info pauses a source that is over quota`)
    }
    // 和 Claude 组判据同一个网址、同样的取法,两边显示的才是同一回事;网址相同内核才能共用请求。
    assert.equal(kind.url, home.url, `Lumex_active.js: ${name} exit-info asks the same source as the residential gate`)
    assert.deepEqual({ ...kind.observe }, { ...home.observe }, `Lumex_active.js: ${name} exit-info reads the same fields as the residential gate`)
    assert.equal(kind.backup.url, backup.url, `Lumex_active.js: ${name} exit-info has the same backup`)
    assert.equal(kind.backup.observe.residential, backup.observe.residential, `Lumex_active.js: ${name} backup reads the same field`)
    assert.equal(kind.backup.observe.risk, undefined, `Lumex_active.js: ${name} risk belongs to the second lookup`)
    assert.equal(score.url, risk.url, `Lumex_active.js: ${name} exit-info asks the same source as the risk gate`)
    assert.equal(score.observe.risk, risk.observe.risk, `Lumex_active.js: ${name} reads the same score`)
    assert.equal(observed(score.observe, pure(true, 7)), 'risk=7', `Lumex_active.js: ${name} an IPv4 exit has a score`)
    assert.equal(observed(score.observe, '{\n  "ip": "2001:db8::1",\n  "asn": 3462\n}'), 'v6=:', `Lumex_active.js: ${name} an IPv6 exit is marked`)
    assert.equal(observed(score.observe, '{\n  "ip": "192.0.2.1",\n  "asn": 3462\n}'), '', `Lumex_active.js: ${name} an IPv4 exit is not marked IPv6`)
    const thirdParty = byName[name].urls.filter((entry) => /ippure|ipapi/.test(entry.url)).length
    assert.equal(thirdParty, name === 'ChatGPT' ? 1 : 0, `Lumex_active.js: ${name} must not gate on third-party scores (V4.77: except ChatGPT)`)
  }
}

// 中转代理集只读组合机场下载好的文件，不能各自下载:每多一个 HTTP 代理集，Sub-Store 缓存过期时就把所有机场多请求一遍
// (2026-11-08 一轮 10 次下载里微斯 5 次回 304)。
function assertRelayProviders(providers, groups) {
  const combined = providers['组合机场']
  assert(combined, 'Lumex_active.js: 组合机场 provider required')
  assert.equal(combined.type, 'http', 'Lumex_active.js: 组合机场 must be the only provider that downloads')
  const relays = Object.entries(providers).filter(([, provider]) => provider.override?.['dialer-proxy'])
  assert(relays.length > 0, 'Lumex_active.js: relay providers missing')
  const groupNames = new Set(groups.map((group) => group.name))
  for (const [name, provider] of relays) {
    assert.equal(provider.type, 'file', `Lumex_active.js: relay ${name} must read a local file`)
    const expectedPath = name.startsWith('ShardX美国经') ? './proxy_providers/shardx-us-pa.yaml' : combined.path
    assert.equal(provider.path, expectedPath, `Lumex_active.js: relay ${name} must read ${expectedPath}`)
    assert.equal(provider.url, undefined, `Lumex_active.js: relay ${name} must not download`)
    assert(provider.filter, `Lumex_active.js: relay ${name} needs a filter`)
    assert(groupNames.has(provider.override['dialer-proxy']), `Lumex_active.js: relay ${name} jump group not found`)
  }
}

for (const relative of scripts) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8')
  const logs = []
  const context = vm.createContext({
    console: { log: (...args) => logs.push(args.join(' ')), info: () => {}, warn: () => {}, error: () => {} }
  })
  const output = vm.runInContext(`${source}\n;main(${JSON.stringify(fixture)})`, context, {
    timeout: 5000,
    filename: relative
  })
  assert(output && typeof output === 'object' && !Array.isArray(output), `${relative}: output must be an object`)
  assert(Array.isArray(output['proxy-groups']) && output['proxy-groups'].length > 0, `${relative}: proxy-groups required`)
  assert(Array.isArray(output.rules) && output.rules.length > 0, `${relative}: rules required`)
  const names = output['proxy-groups'].map((group) => group.name)
  assert.equal(new Set(names).size, names.length, `${relative}: duplicate proxy-group names`)
  assert(!output['proxy-groups'].some((group) => group.type === 'smart'), `${relative}: type smart is forbidden`)
  if (relative === 'Lumex/Lumex_active.js') {
    const emby = output['proxy-groups'].find((group) => group.name === 'EMBY')
    assert(emby, 'Lumex_active.js: EMBY group required')
    assert.equal(emby.type, 'url-test', 'Lumex_active.js: EMBY must stay url-test for stock mihomo')
    assert.equal(emby['lumex-type'], 'media-balance', 'Lumex_active.js: EMBY must request media-balance via lumex-type')
    for (const group of output['proxy-groups']) {
      assert(
        STANDARD_GROUP_TYPES.has(group.type),
        `Lumex_active.js: group ${group.name} uses non-mihomo type ${group.type}; declare it via lumex-type`
      )
    }
    assert.equal(emby['media-mode'], 'active', 'Lumex_active.js: EMBY must explicitly select active mode')
    assert.equal(emby['media-racing-ms'], 250, 'Lumex_active.js: EMBY racing delay must be 250ms')
    assertEmbyMembers(emby)
    assertJumpGroups(output['proxy-groups'])
    assertRelayProviders(output['proxy-providers'], output['proxy-groups'])
    assertRelayMatrix(output['proxy-providers'])
    assertHoudaoOnlyForAi(output['proxy-providers'], output['proxy-groups'])
    assertMuseLandingOnly(output['proxy-groups'])
    assertSubscriptionFetch(output['proxy-groups'], output['proxy-providers'], output.rules, output.listeners)
    assertAiGroupsAndRules(output['proxy-groups'], output.rules)
    assertClaudeResidentialGate(output['proxy-groups'])
    // V4.64(用户要求):用代理集的组一律代理集为空时拒绝。内核默认回落直连(groupbase.go),节点列表加载出来是空的时
    // 流量会从家里 IP 直接出去;自动选择是 MATCH 的去处。只有写死 proxies 的组(国内:DIRECT / 自动选择)不在此列。
    for (const group of output['proxy-groups']) {
      if (!Array.isArray(group.use) || !group.use.length) continue
      assert.equal(group['empty-fallback'], 'REJECT', `Lumex_active.js: ${group.name} must REJECT when its providers are empty (V4.64)`)
    }
    assertShoppingRiskControl(output.rules, output.dns)
    assertOracleDomesticDns(output.dns)
    assertAdsBypassBeforeBlock(relative, output.rules, 'GEOSITE,category-ads-all,REJECT', output.dns)
    assertAmazonAndAwsWafProxy(relative, output.rules, 'GEOSITE,category-ads-all,REJECT', 'GEOSITE,geolocation-!cn,自动选择')
    assertOutlookViaClaude(relative, output.rules, 'GEOSITE,microsoft,自动选择')
    assertAppleStoreRouting(relative, output.rules, { appleFallbackRule: 'GEOSITE,apple,DIRECT', afterDirectRule: 'PROCESS-NAME,Code.exe,自动选择', dns: output.dns })
    assertClaudeByAddressAndUdpBackstop(relative, output.rules, { requireDomainUdp: true })
    // V5.02/V5.04:顶层 ipv6: false、Steam/Epic 下载 CDN 先于进程规则、DoT/DoQ 853 拦截、闲置代理集 lazy: true、protected-rules 排序与一致校验
    assert.equal(output.ipv6, false, 'Lumex_active.js: top-level ipv6 must be explicitly false (RFC-041 P1-06)')
    assert(output.rules.includes('DST-PORT,853,REJECT'), 'Lumex_active.js: DST-PORT,853,REJECT required to block DoT/DoQ bypass (V5.04 P0-06)')
    assert(output.rules.includes('AND,((NETWORK,UDP),(DST-PORT,8443)),REJECT'), 'Lumex_active.js: UDP/8443 QUIC REJECT required (V5.04)')
    assert(output.dns['fake-ip-filter'].includes('+.alidns.com') && output.dns['fake-ip-filter'].includes('doh.pub'), 'Lumex_active.js: fake-ip-filter must exempt alidns/doh.pub to prevent dual-core FakeIP loop')
    assert(!output.dns['fake-ip-filter'].includes('time.*.com') && !output.dns['fake-ip-filter'].includes('time.*.gov'), 'Lumex_active.js: fake-ip-filter must not wildcard time.*.com / time.*.gov')
    assert(output.dns['direct-nameserver'].every((s) => /^https:\/\/\d+\.\d+\.\d+\.\d+\//.test(s)), 'Lumex_active.js: direct-nameserver must use IP-based DoH to avoid UDP/53 bootstrap loop')
    const steamProc = output.rules.indexOf('PROCESS-NAME,Steam.exe,自动选择')
    for (const cdn of ['DOMAIN-SUFFIX,steamserver.net,DIRECT', 'DOMAIN-SUFFIX,steamcontent.com,DIRECT', 'DOMAIN-SUFFIX,steamstatic.com,DIRECT', 'DOMAIN,fastly-download.epicgames.com,DIRECT']) {
      const idx = output.rules.indexOf(cdn)
      assert(idx >= 0 && idx < steamProc, `Lumex_active.js: ${cdn} must precede Steam.exe`)
    }
    assert(!output.rules.includes('DOMAIN-SUFFIX,epicgames.com,DIRECT'), 'Lumex_active.js: broad DOMAIN-SUFFIX,epicgames.com,DIRECT must be narrowed to download CDNs (V5.04 P1-3)')
    for (const unused of Object.keys(output['proxy-providers']).filter((n) => /^(多宝台湾住宅|厚道台湾家宽|Matcha台湾家宽经|自建洛杉矶SS经)/.test(n))) {
      assert.equal(output['proxy-providers'][unused]['health-check']?.lazy, true, `Lumex_active.js: unused provider ${unused} must set health-check.lazy: true`)
    }
    const autoGroup = output['proxy-groups'].find((g) => g.name === '自动选择')
    assert.deepEqual([...autoGroup.use], ['组合机场'], 'Lumex_active.js: 自动选择 must only use 组合机场 (V5.07 stop 2-hop relay probe storms)')
    const tgGroup = output['proxy-groups'].find((g) => g.name === 'Telegram')
    assert.deepEqual([...tgGroup.use], ['组合机场'], 'Lumex_active.js: Telegram must only use 组合机场 (V5.07 stop 2-hop relay probe storms)')
    assert(output.rules.includes('PROCESS-NAME-REGEX,^agy\\.exe(\\.old\\.[0-9a-f]+)?$,Gemini'), 'Lumex_active.js: agy.exe.old.* regex fallback required (V5.07)')
    assert(new RegExp(autoGroup['exclude-filter'], 'u').test('toconect·🇭🇰 香港（gomami）2 x2.5'), 'Lumex_active.js: 自动选择 must temporarily exclude toconect')
    assertClaudeIsolation(relative, output)
    assert(Array.isArray(output['protected-rules']) && output['protected-rules'].length >= 100, 'Lumex_active.js: protected-rules must cover all four AI groups and shared domains')
    const groupSet = new Set(names)
    for (const target of ['Claude', 'ChatGPT', 'Gemini', 'Muse']) {
      assert(output['protected-rules'].some((r) => r.endsWith(`,${target}`)), `Lumex_active.js: protected-rules must protect ${target}`)
    }
    // V5.04(P0-01):所有 PROCESS-NAME 保护规则必须排在所有域名/IP 规则之后，且受保护进程对 GitHub/Bing/学术的规则必须排在自动选择规则之前
    let seenProtectedProcess = false
    for (const r of output['protected-rules']) {
      const target = r.split(',').filter((p) => p !== 'no-resolve').at(-1)
      assert(groupSet.has(target), `Lumex_active.js: protected-rules target not defined: ${r}`)
      if (r.startsWith('PROCESS-NAME,')) {
        seenProtectedProcess = true
      } else {
        assert(!seenProtectedProcess, `Lumex_active.js: protected-rules domain/IP rule must precede all PROCESS-NAME rules: ${r}`)
      }
    }
    const bingIdx = output.rules.indexOf('DOMAIN-SUFFIX,bing.com,自动选择')
    const ghIdx = output.rules.indexOf('GEOSITE,github,自动选择')
    const scholarGoogleIdx = output.rules.indexOf('DOMAIN-SUFFIX,scholar.google.com,Gemini')
    assert(scholarGoogleIdx >= 0, 'Lumex_active.js: scholar.google.com must route to Gemini before protected-process scholar rules')
    for (const procToken of ['PROCESS-NAME,claude.exe', 'PROCESS-NAME,codex.exe', 'PROCESS-NAME,agy.exe', 'PROCESS-NAME,language_server_windows_x64.exe', 'PROCESS-NAME,Muse.Root.exe']) {
      const guardIdx = output.rules.findIndex((r) => r.startsWith('AND,') && r.includes(procToken) && r.includes('GEOSITE,github'))
      assert(guardIdx >= 0 && guardIdx < bingIdx && guardIdx < ghIdx, `Lumex_active.js: ${procToken} GitHub/Bing/Scholar rule must precede bing.com and github 自动选择`)
      assert(scholarGoogleIdx < guardIdx, `Lumex_active.js: scholar.google.com must precede ${procToken} category-scholar-!cn rule to prevent ErrPolicyReject`)
    }
    for (const vsasset of ['DOMAIN,anthropic.gallery.vsassets.io,Claude', 'DOMAIN,anthropic.gallerycdn.vsassets.io,Claude']) {
      assert(output.rules.includes(vsasset) && output['protected-rules'].includes(vsasset), `Lumex_active.js: ${vsasset} must appear in both rules and protected-rules`)
    }
    assert(output.rules.includes('AND,((DOMAIN-SUFFIX,webpubsub.azure.com),(DOMAIN-KEYWORD,chatgpt-async-webps)),ChatGPT'), 'Lumex_active.js: ChatGPT webpubsub async WS rule required')
    for (const lk of ['chatgpt.livekit.cloud', 'host.livekit.cloud', 'turn.livekit.cloud']) {
      assert(output.rules.includes(`DOMAIN-SUFFIX,${lk},ChatGPT`) && output['protected-rules'].includes(`DOMAIN-SUFFIX,${lk},ChatGPT`), `Lumex_active.js: ${lk} must be protected in ChatGPT`)
    }
    assert(output.dns['fake-ip-filter'].includes('+.lan') && output.dns['fake-ip-filter'].includes('+.local'), 'Lumex_active.js: fake-ip-filter must use +.lan / +.local')
    assert(output.sniffer['skip-domain'].includes('+.lan') && output.sniffer['skip-domain'].includes('+.local'), 'Lumex_active.js: sniffer skip-domain must use +.lan / +.local')
    const policyKeys = Object.keys(output.dns['nameserver-policy'])
    const googleCnKeyIdx = policyKeys.findIndex((k) => k.includes('googleapis.cn') && k.includes('gstatic.cn'))
    assert(googleCnKeyIdx >= 0 && googleCnKeyIdx < policyKeys.indexOf('geosite:cn'), 'Lumex_active.js: googleapis.cn/gstatic.cn DNS policy must precede geosite:cn')
    for (const procRule of ['PROCESS-NAME,Weixin.exe,DIRECT', 'PROCESS-NAME,git-remote-https.exe,自动选择', 'PROCESS-NAME,language_server_windows_x64.exe,Gemini']) {
      assert(output.rules.includes(procRule), `Lumex_active.js: ${procRule} required`)
    }
    assert(output['protected-rules'].includes('PROCESS-NAME,language_server_windows_x64.exe,Gemini'), 'Lumex_active.js: language_server_windows_x64.exe must be in protected-rules')
    for (const domain of ['x.ai', 'x.com', 'twitter.com', 'twimg.com', 'cardinalcommerce.com', 'paypal.com', 'braintree-api.com', 'auth0.com', 'okta.com', 'workos.com', 'clerk.com', 'featuregates.org', 'launchdarkly.com']) {
      assert(output.rules.includes(`DOMAIN-SUFFIX,${domain},Claude`), `Lumex_active.js: ${domain} must route to Claude`)
    }
    assert(output.rules.includes('DOMAIN,t.co,Claude'), 'Lumex_active.js: t.co must route to Claude')
    for (const domain of ['cursorapi.com', 'cursor-cdn.com', 'anysphere.co', 'anysphere.inc']) {
      assert(output.rules.includes(`DOMAIN-SUFFIX,${domain},ChatGPT`), `Lumex_active.js: ${domain} must route to ChatGPT`)
    }
    assert(!output['proxy-groups'].some(({ name }) => /Copilot/.test(name)), 'Lumex_active.js: Copilot groups were merged into 自动选择 (V4.75)')
    assertClaudeCompanions(relative, output.rules, 'GEOSITE,anthropic,Claude', ['GEOSITE,github,自动选择', 'PROCESS-NAME,Code.exe,自动选择', 'GEOSITE,geolocation-!cn,自动选择', 'MATCH,自动选择'])
    assertBoundaryHosts(output.hosts, output.dns, output.rules)
    // main() 里那行日志是确认客户端有没有拉到新版的手段,V4.28~V4.31 都漏改过,一直显示 V4.27。
    const headerVersion = /版本: (V[\d.]+)/.exec(source)?.[1]
    const loggedVersion = /加载脚本 (V[\d.]+)/.exec(logs.join('\n'))?.[1]
    assert(headerVersion, 'Lumex_active.js: header version missing')
    assert.equal(loggedVersion, headerVersion, 'Lumex_active.js: console.log version must match the header')
  }
  if (LEAK_GUARDED.has(relative)) {
    assert.deepEqual(ipRulesWithoutNoResolve(output.rules), [], `${relative}: IP rules must carry no-resolve`)
    assertDnsLeakGuards(relative, output.dns, { requireIpDoh: relative === 'Lumex/Lumex_active.js' })
  }
  console.log(`[profile-test] ${relative}: OK (${output['proxy-groups'].length} groups)`)
}

// Lumex.yaml 是同一套配置的 YAML 版。仓库不装 YAML 解析库，按行检查规则与 DNS 的关键字段。
{
  const relative = 'Lumex/Lumex.yaml'
  const text = fs.readFileSync(path.join(root, relative), 'utf8')
  const lines = text.split(/\r?\n/)
  const rules = lines
    .map((line) => line.match(/^\s*-\s*((?:GEOIP|IP-CIDR6?|IP-SUFFIX|IP-ASN),.*)$/i)?.[1])
    .filter(Boolean)
    .map((rule) => rule.replace(/\s+#.*$/, ''))
  assert.deepEqual(ipRulesWithoutNoResolve(rules), [], `${relative}: IP rules must carry no-resolve`)
  assert(!/^ {2}fallback(-filter)?:/m.test(text), `${relative}: dns.fallback must stay removed`)
  // 公开仓库只放占位符
  const subscription = lines.slice(lines.indexOf('proxy-providers:')).find((line) => /^ {4}url:/.test(line))
  assert(subscription?.includes('https://example.invalid/'), `${relative}: subscription url must stay a placeholder`)
  const block = (key) => {
    const start = lines.findIndex((line) => line === `  ${key}:`)
    if (start < 0) return []
    const items = []
    for (const line of lines.slice(start + 1)) {
      const m = line.match(/^ {4}- (.+)$/)
      if (!m) break
      items.push(m[1].trim())
    }
    return items
  }
  assertDnsLeakGuards(relative, {
    nameserver: block('nameserver'),
    'proxy-server-nameserver': block('proxy-server-nameserver')
  })
  console.log(`[profile-test] ${relative}: OK (dns + ${rules.length} IP rules)`)
}

// 两份手机配置共用的节点边界。组为空时 Stash 会静默走 DIRECT，filter 写错还可能放进不该走的节点，所以用代表性节点名核对。
// 悦的名字 2026-11 起没有「 · A/B」后缀(Sub-Store 规范成「悦·🇯🇵日本1」);withLegacy 再按旧后缀各核对一遍。
const IOS_NODES = {
  hk: '悦·🇭🇰香港家宽2💎',
  hkFast: '微斯·🇭🇰HK-01 · 备用入口',
  jp: '悦·🇯🇵日本1',
  jpAi: '悦·🇯🇵日本AI解锁1💎',
  sgAi: '悦·🇸🇬新加坡AI解锁1💎',
  tw: '悦·🇹🇼台湾2',
  twFast: '微斯·🇨🇳TW-01 · 备用入口',
  kr: '悦·🇰🇷韩国1',
  us: '悦·🇺🇸美国1',
  usFast: '微斯·🇺🇸US-01 · 备用入口',
  oneHk: '一分·🇭🇰香港HKBN',
  oneJp: '一分·🇯🇵日本专线-0.1倍率',
  claude: '自建·台北2·Reality'
}
const withLegacy = (node) => (node.startsWith('悦·') ? [node, `${node} · A`, `${node} · B`] : [node])
const testAll = (re, node) => withLegacy(node).every((n) => re.test(n))
const testNone = (re, node) => withLegacy(node).every((n) => !re.test(n))
// 这些节点绝不能进代理集:裸 SS 会让 SS2022 从手机直接过墙，其余是公告或用不了的节点
const IOS_PROVIDER_EXCLUDED = ['自建·台北1·SS', '自建·台北2·SS', '自建·洛杉矶·SS', '悦·剩余流量：无限', '悦·套餐到期：长期有效', '一分·剩余流量：737.62 GB', '微斯·距离下次重置剩余：6 天', '三毛·流量已耗尽！', '星链·ipv6-高速-德州', '微斯·🇭🇰HK-06[Max]×3', '微斯·🇭🇰HK-01']
const IOS_EXPECTED_MEMBERS = {
  自动选择: { in: ['hk', 'hkFast', 'jp', 'tw', 'twFast', 'oneHk', 'oneJp'], out: ['us', 'usFast', 'claude'] },
  EMBY: { in: ['hk', 'tw', 'kr', 'oneHk'], out: ['hkFast', 'jp', 'jpAi', 'oneJp', 'claude'] },
  YouTube: { in: ['hk', 'tw', 'kr', 'oneHk'], out: ['hkFast', 'twFast', 'usFast', 'claude'] },
  Gemini: { in: ['jpAi', 'sgAi', 'us', 'usFast', 'twFast'], out: ['hk', 'hkFast', 'oneHk', 'oneJp', 'claude'] },
  ChatGPT: { in: ['jpAi', 'sgAi', 'us', 'usFast', 'twFast'], out: ['hk', 'hkFast', 'oneHk', 'oneJp', 'claude'] },
  Claude: { in: ['claude'], out: ['hk', 'tw', 'us', 'usFast'] },
  Muse: { in: ['us', 'usFast'], out: ['hk', 'jp', 'tw', 'twFast', 'claude'] }
}

// IosStash/Stash.stoverride 是手机在用的覆写。v2.12 曾带着指向不存在的组的规则放了 8 个月,这里按行守住:
{
  const relative = 'IosStash/Stash.stoverride'
  const raw = fs.readFileSync(path.join(root, relative), 'utf8')
  assert(!raw.startsWith('\uFEFF'), `${relative}: must not have BOM`)
  assert(!raw.includes('\uFFFD'), `${relative}: contains U+FFFD`)
  const lines = raw.split(/\r?\n/)
  const sectionStart = (key) => lines.findIndex((line) => line.startsWith(`${key}:`))
  const section = (key) => {
    const start = sectionStart(key)
    assert(start >= 0, `${relative}: ${key} required`)
    const end = lines.findIndex((line, i) => i > start && /^\S/.test(line) && !line.startsWith('#'))
    return lines.slice(start + 1, end < 0 ? lines.length : end)
  }
  for (const key of ['dns', 'proxy-groups', 'rules']) {
    assert(lines[sectionStart(key)].includes('#!replace'), `${relative}: ${key} must be #!replace`)
  }

  // 只查配置项，不查注释:注释里需要解释为什么不用它们
  const body = lines.filter((line) => !/^\s*#/.test(line)).join('\n')
  // 文档没有这些字段(多是从 mihomo 抄来的);PROCESS-* 在 iOS 上被忽略;pre-matching / arguments 还只在 3.7 Beta
  const forbidden = /^\s*(sniffer|tcp-concurrent|prefer-ipv6|bind-address|allow-lan|respect-rules|enhanced-mode|health-check|exclude-filter|empty-fallback|include-all|arguments|arguments-version|fallback|fallback-filter):|PROCESS-NAME|PROCESS-PATH|pre-matching/m
  assert(!forbidden.test(body), `${relative}: unsupported field: ${body.match(forbidden)?.[0]}`)

  // 规则目标必须是已定义的组
  const groupLines = section('proxy-groups')
  const groups = []
  for (const line of groupLines) {
    const name = line.match(/^ {2}- name:\s*(.+?)\s*$/)?.[1]
    if (name) groups.push({ name, fields: [] })
    else if (groups.length && line.trim() && !line.trim().startsWith('#')) groups.at(-1).fields.push(line.trim())
  }
  const groupNames = new Set(groups.map((group) => group.name))
  assert.equal(groupNames.size, groups.length, `${relative}: duplicate proxy-group names`)
  const rules = section('rules')
    .map((line) => line.match(/^\s*-\s*(.+?)(?:\s+#.*)?$/)?.[1])
    .filter(Boolean)
  const OPTIONS = new Set(['no-resolve', 'no-track'])
  const BUILTIN = new Set(['DIRECT', 'REJECT', 'REJECT-DROP'])
  const targetOf = (rule) => rule.split(',').map((part) => part.trim()).filter((part) => !OPTIONS.has(part)).at(-1)
  for (const rule of rules) {
    const target = targetOf(rule)
    assert(BUILTIN.has(target) || groupNames.has(target), `${relative}: rule target not defined: ${rule}`)
  }
  assert.deepEqual(ipRulesWithoutNoResolve(rules), [], `${relative}: IP rules must carry no-resolve`)
  assert(rules.at(-1).startsWith('MATCH,'), `${relative}: last rule must be MATCH`)
  const firstGeosite = rules.findIndex((rule) => rule.includes('GEOSITE,'))
  assert(
    rules.findIndex((rule) => rule === 'DOMAIN-SUFFIX,github.com,自动选择') < firstGeosite,
    `${relative}: github.com must come before GEOSITE rules (GEOSITE data is first fetched from it)`
  )

  // 公开仓库不写订阅地址
  const provider = section('proxy-providers')
  assert(!provider.some((line) => /^\s*url:/.test(line)), `${relative}: subscription url must stay out of this public repo`)
  assert(provider.some((line) => /^\s*benchmark-url:\s*http:\/\//.test(line)), `${relative}: benchmark-url must be plain HTTP`)

  // 组为空时 Stash 会静默走 DIRECT，所以 filter 只用正向白名单，并用代表性节点名核对边界。
  const filterOf = (lines_) => {
    const value = lines_.map((line) => line.match(/^\s*filter:\s*"(.+)"\s*$/)?.[1]).find(Boolean)
    assert(value, `${relative}: filter required`)
    assert(!value.includes('(?'), `${relative}: filter must not use lookaround: ${value}`)
    return new RegExp(value, 'u')
  }
  const providerFilter = filterOf(provider)
  for (const node of IOS_PROVIDER_EXCLUDED) {
    assert(testNone(providerFilter, node),`${relative}: provider filter must exclude ${node}`)
  }
  for (const node of Object.values(IOS_NODES)) assert(testAll(providerFilter, node),`${relative}: provider filter must keep ${node}`)
  for (const group of groups) {
    const field = (key) => group.fields.find((line) => line.startsWith(`${key}:`))?.split('#')[0].slice(key.length + 1).trim()
    assert(!group.fields.some((line) => /^url:/.test(line)), `${relative}: ${group.name} must not set url (benchmark is per proxy)`)
    if (field('type') === 'select') {
      assert.equal(field('interval'), '-1', `${relative}: select group ${group.name} must not test recursively`)
      continue
    }
    assert.equal(field('type'), 'url-test', `${relative}: ${group.name} unexpected type`)
    assert.equal(field('lazy'), 'true', `${relative}: ${group.name} must be lazy`)
    assert.equal(field('interval'), '600', `${relative}: ${group.name} must share one interval so tests run together`)
    const filter = filterOf(group.fields)
    const expected = IOS_EXPECTED_MEMBERS[group.name]
    assert(expected, `${relative}: add ${group.name} to IOS_EXPECTED_MEMBERS`)
    for (const key of expected.in) assert(testAll(filter, IOS_NODES[key]),`${relative}: ${group.name} must keep ${IOS_NODES[key]}`)
    for (const key of expected.out) assert(testNone(filter, IOS_NODES[key]),`${relative}: ${group.name} must exclude ${IOS_NODES[key]}`)
  }
  console.log(`[profile-test] ${relative}: OK (${groups.length} groups, ${rules.length} rules)`)
}

// IosClash/Clash.yaml 是同一套分流的 mihomo 版。mihomo 按代理集测速，且规则语法与 Stash 不同，单独核对。
{
  const relative = 'IosClash/Clash.yaml'
  // v1.13:Clash 版去掉一分,改收多宝香港 hkt(两个出口各一)、Navenix 香港 01~03 的 ×0.5 与 HKT 两条入口、Matcha 东京 01/02;Stash 版不变
  // v1.14:Matcha 改名「🇯🇵JP Tokyo 01/02」→「🇯🇵日本JP 01~04」,四个都收(分不出原来那两个)
  const CLASH_NODES = {
    ...IOS_NODES,
    oneTw: '一分·🇹🇼台湾',
    duobaoHk: '多宝·🇭🇰香港02-hkt',
    duobaoHk2: '多宝·🇭🇰香港04-hkt',
    navenixHk: 'Navenix· 🇭🇰香港01｜三网优化×0.5',
    navenixHkNoSpace: 'Navenix·🇭🇰香港02｜三网优化×0.5',
    navenixHkt: 'Navenix· 🇭🇰香港03｜HKT｜移联优化',
    matchaHk1: 'Matcha·🇭🇰香港HK 01',
    matchaTw1: 'Matcha·🇹🇼台湾TW 01',
    matchaTw2: 'Matcha·🇹🇼台湾TW 02',
    matchaJp: 'Matcha·🇯🇵日本JP 01',
    matchaJp4: 'Matcha·🇯🇵日本JP 04',
    tocoHk: 'toconect·🇭🇰 香港（gomami）3 Hy2 x2.5',
    tocoTw: 'toconect·🇹🇼 台湾家宽1 x2 · 中转2',
    tocoJp: 'toconect·🇯🇵 东京premium2 x2',
    tocoJpCheap: 'toconect·🇯🇵 日本狗屎无优化2',
    tocoKr: 'toconect·🇰🇷 韩国家宽2 x2 · 中转2'
  }
  const CLASH_HK_ADDED = ['duobaoHk', 'duobaoHk2', 'navenixHk', 'navenixHkNoSpace', 'navenixHkt']
  const CLASH_TOCO_ADDED = ['matchaHk1', 'matchaTw1', 'matchaTw2']
  const CLASH_TOCO_EXCLUDED = ['tocoHk', 'tocoTw', 'tocoJp', 'tocoJpCheap', 'tocoKr']
  const CLASH_EXPECTED_MEMBERS = {
    ...IOS_EXPECTED_MEMBERS,
    自动选择: { in: ['hk', 'hkFast', 'jp', 'tw', 'twFast', ...CLASH_HK_ADDED, ...CLASH_TOCO_ADDED, 'matchaJp', 'matchaJp4'], out: ['us', 'usFast', 'claude', 'oneHk', 'oneJp', 'oneTw', ...CLASH_TOCO_EXCLUDED] },
    EMBY: { in: ['hk', 'tw', 'kr', ...CLASH_HK_ADDED], out: ['hkFast', 'jp', 'jpAi', 'oneHk', 'oneJp', 'oneTw', 'matchaJp', 'claude', ...CLASH_TOCO_ADDED, ...CLASH_TOCO_EXCLUDED] }
  }
  // 同一出口的其他名字、别的入口、高倍率/高丢包与没挑中的节点都不进；v1.32 临时排除已耗尽的 toconect；v1.35 放行 Matcha·🇹🇼台湾TW 01~02(03 仍不进组合机场)
  const CLASH_PROVIDER_EXCLUDED = ['多宝·🇭🇰香港01-hkt', '多宝·🇭🇰香港hkt1-原生', '多宝·🇨🇳台湾-专线', 'Navenix· 🇭🇰香港01｜GCP｜三网', 'Navenix· 🇭🇰香港04｜三网优化×0.5', 'Navenix· 🇭🇰香港｜SBV6｜三网优化×3', 'Navenix· 🇹🇼台湾01｜HKT｜移联优化', 'Matcha·🇭🇰HK Telecom 01', 'Matcha·🇹🇼TW Chunghwa 01', 'Matcha·🇯🇵JP Tokyo 01', 'Matcha·🇯🇵日本JP 05', 'Matcha·🇭🇰香港HK 02', 'Matcha·🇹🇼台湾TW 03', 'Matcha·🇸🇬新加坡SG 01', '一分·🇭🇰香港家宽专线', 'toconect·🇭🇰 香港（gomami）2 x2.5', 'toconect·🇭🇰 香港（gomami）3 Hy2 x2.5', 'toconect·🇹🇼 台湾家宽1 x2 · 中转2', 'toconect·🇯🇵 东京premium2 x2', 'toconect·🇰🇷 韩国家宽2 x2 · 中转2', 'toconect·🇸🇬 新加坡premium4 Hy2 x2', 'toconect·🇦🇶 南极洲1 x2 · 中转1']
  const raw = fs.readFileSync(path.join(root, relative), 'utf8')
  assert(!raw.startsWith('\uFEFF'), `${relative}: must not have BOM`)
  assert(!raw.includes('\uFFFD'), `${relative}: contains U+FFFD`)
  const lines = raw.split(/\r?\n/)
  const section = (key) => {
    const start = lines.findIndex((line) => line.startsWith(`${key}:`))
    assert(start >= 0, `${relative}: ${key} required`)
    const end = lines.findIndex((line, i) => i > start && /^\S/.test(line) && !line.startsWith('#'))
    return lines.slice(start + 1, end < 0 ? lines.length : end)
  }

  const body = lines.filter((line) => !/^\s*#/.test(line)).join('\n')
  // PROTOCOL / no-track 是 Stash 语法，mihomo 不认识的规则类型会让整份配置加载失败;GEOSITE / GEOIP 改用 MRS 规则集;iOS 没有进程规则
  const forbidden = /^\s*-\s*(PROTOCOL|GEOSITE|GEOIP|PROCESS-NAME|PROCESS-PATH),|no-track|\(PROTOCOL,|\(GEOSITE,|\(GEOIP,|#!replace|^\s*(fallback|fallback-filter|benchmark-url|benchmark-timeout):/m
  assert(!forbidden.test(body), `${relative}: unsupported field: ${body.match(forbidden)?.[0]}`)
  assert(/^disable-keep-alive: true/m.test(body), `${relative}: keep-alive must stay off on mobile`)
  // 嗅探只给纯 IP 连接用：force-dns-mapping 或 force-domain 会让 fake-ip 连接也等首包，改目标会改变实际连接
  assert(/^ {2}parse-pure-ip: true/m.test(body) && /^ {2}override-destination: false/m.test(body), `${relative}: sniffer must only classify pure-IP connections`)
  assert(!/^ {2}(force-dns-mapping: true|force-domain:)/m.test(body), `${relative}: sniffer must not touch fake-ip connections`)

  // 公开仓库只放占位符
  const provider = section('proxy-providers')
  const urls = provider.map((line) => line.match(/^\s*url:\s*"?([^"\s]+)/)?.[1]).filter(Boolean)
  // v1.14(RFC-038):四个代理集都读路由器发布的同一份 Phone.yaml,路由器生成私有副本时替换这个占位符
  const placeholder = 'https://example.invalid/replace-with-phone-yaml-url'
  const gstatic = 'http://www.gstatic.com/generate_204'
  // v1.32(RFC-041 P0-04):四大 AI 组统一对齐 ShardX，移除 7 个零引用代理集，保留 6 个代理集(组合机场 + 4×ShardX + 地区一致节点)
  assert.deepEqual(urls, Array.from({ length: 6 }, () => [placeholder, gstatic]).flat(), `${relative}: subscription urls must stay placeholders`)
  // 按两格缩进的名字切开各代理集
  const providers = {}
  for (const line of provider) {
    const name = line.match(/^ {2}([^\s#][^:]*):\s*$/)?.[1]
    if (name) providers[name] = []
    else if (Object.keys(providers).length && line.trim() && !line.trim().startsWith('#')) providers[Object.keys(providers).at(-1)].push(line)
  }
  const SHARDX_RELAYS = { ShardX美国经香港: '香港', ShardX美国经台湾: '台湾', ShardX美国经日本: '日本', ShardX美国经韩国: '韩国' }
  assert.deepEqual(Object.keys(providers), ['组合机场', ...Object.keys(SHARDX_RELAYS), '地区一致节点'], `${relative}: unexpected providers`)
  for (const [name, body] of Object.entries(providers)) {
    assert(body.some((line) => /^ {4}type: http$/.test(line)), `${relative}: ${name} must be http (Clash for iOS loads file providers empty)`)
    assert(body.some((line) => /^ {6}lazy: true/.test(line)), `${relative}: ${name} health-check must be lazy`)
    // 同一份 Phone.yaml 里有「<落地> ✓<组名>」判据副本,只归「已验证」;其余代理集不排除就会被名单(如 ^悦·🇭🇰)一起收进去
    // 「已验证」与 Matcha 中转本来就按 ✓ 取(v1.15),不能排除
    const excludesVerified = body.some((line) => /^ {4}exclude-filter: "✓"/.test(line))
    const selectsVerified = body.some((line) => /^ {4}filter: ".*✓/.test(line))
    if (selectsVerified) assert(!excludesVerified, `${relative}: ${name} must keep ✓ copies`)
    else assert(excludesVerified, `${relative}: ${name} must exclude ✓ copies (exclude-filter: "✓")`)
  }

  const groups = []
  for (const line of section('proxy-groups')) {
    const name = line.match(/^ {2}- name:\s*(.+?)\s*$/)?.[1]
    if (name) groups.push({ name, fields: [] })
    else if (groups.length && line.trim() && !line.trim().startsWith('#')) groups.at(-1).fields.push(line.trim())
  }
  const groupNames = new Set(groups.map((group) => group.name))
  assert.equal(groupNames.size, groups.length, `${relative}: duplicate proxy-group names`)
  const ruleSets = new Set(section('rule-providers').map((line) => line.match(/^ {2}([\w-]+):\s*$/)?.[1]).filter(Boolean))
  const rules = section('rules')
    .map((line) => line.match(/^\s*-\s*(.+?)(?:\s+#.*)?$/)?.[1])
    .filter(Boolean)
  for (const rule of rules) {
    const target = rule.split(',').map((part) => part.trim()).filter((part) => part !== 'no-resolve').at(-1)
    assert(['DIRECT', 'REJECT'].includes(target) || groupNames.has(target), `${relative}: rule target not defined: ${rule}`)
    for (const [, name] of rule.matchAll(/RULE-SET,([\w-]+)/g)) {
      assert(ruleSets.has(name), `${relative}: rule-set not defined: ${rule}`)
    }
    if (/^IP-CIDR|RULE-SET,cn-ip/.test(rule)) assert(rule.includes('no-resolve'), `${relative}: IP rule must carry no-resolve: ${rule}`)
  }
  for (const name of ruleSets) {
    assert(rules.some((rule) => rule.includes(`RULE-SET,${name}`)), `${relative}: rule-set never used: ${name}`)
  }
  assert(rules.at(-1).startsWith('MATCH,'), `${relative}: last rule must be MATCH`)
  // 网页不需要权限就能让 WebRTC 打 STUN：这些端口不能直连，国内 STUN 也一样，所以要排在国内规则前面;节点不支持 UDP 时内核跳过代理规则，靠下一条拒绝
  assert(rules.includes('DST-PORT,853,REJECT'), `${relative}: DST-PORT,853,REJECT required to block DoT/DoQ bypass`)
  const stunPorts = 'DST-PORT,123/3478-3497/5349/19302-19309'
  const stun = rules.indexOf(`AND,((NETWORK,UDP),(${stunPorts})),自动选择`)
  assert(stun >= 0, `${relative}: STUN ports must go through a proxy`)
  assert.equal(rules[stun + 1], `AND,((NETWORK,UDP),(${stunPorts})),REJECT`, `${relative}: STUN must be rejected when the proxy has no UDP`)
  assert(stun < rules.findIndex((rule) => rule.startsWith('RULE-SET,cn-site,')), `${relative}: STUN rule must come before the domestic rules`)
  const domesticNtp = rules.findIndex((rule) => rule.includes('ntp.aliyun.com') && rule.endsWith(',DIRECT'))
  assert(domesticNtp >= 0 && domesticNtp < stun, `${relative}: explicit domestic NTP allowlist must precede UDP/123 STUN`)
  assert(!rules.some((rule) => rule === 'DST-PORT,123,DIRECT' || (/DST-PORT,[^)]*\b(3478|5349|19302)\b/.test(rule) && rule.endsWith(',DIRECT'))), `${relative}: blanket STUN ports must not go direct`)
  // ipv6: false 时内核清掉隧道的 IPv6 地址，隧道不接管 IPv6;App 只拿 IPv4 解析结果靠 dns.ipv6
  assert(/^ipv6: true/m.test(body), `${relative}: the tunnel must take over IPv6`)
  assert(/^dns:\n(?: .*\n)*? {2}ipv6: false/m.test(body), `${relative}: dns.ipv6 must stay off`)
  assert(/^ {2}respect-rules: true/m.test(body), `${relative}: dns.respect-rules must be enabled (v1.32)`)
  assert(/^ {2}direct-nameserver:/m.test(body), `${relative}: dns.direct-nameserver required (v1.32)`)
  assert(/^ {4}"\+\.lan,\+\.local,\+\.home\.arpa": system$/m.test(body), `${relative}: .lan/.local/.home.arpa must resolve via system`)
  assertClaudeByAddressAndUdpBackstop(relative, rules, { requireDomainUdp: true, udpDomainTag: 'RULE-SET,anthropic' })
  assertAdsBypassBeforeBlock(relative, rules, 'RULE-SET,ads,REJECT')
  assertAmazonAndAwsWafProxy(relative, rules, 'RULE-SET,ads,REJECT', 'MATCH,自动选择')
  assertClaudeCompanions(relative, rules, 'RULE-SET,anthropic,Claude', ['RULE-SET,google,Gemini', 'RULE-SET,ai-chat,Gemini', 'MATCH,自动选择'])
  assertOutlookViaClaude(relative, rules, 'MATCH,自动选择')
  assertAppleStoreRouting(relative, rules, { appleFallbackRule: 'RULE-SET,apple,DIRECT', afterDirectRule: 'MATCH,自动选择' })
  assert(!groupNames.has('YouTube'), `${relative}: YouTube group merged into Gemini (v1.32)`)
  const youtube = rules.indexOf('RULE-SET,youtube,Gemini')
  assert(youtube >= 0 && youtube < rules.findIndex((rule) => rule.startsWith('RULE-SET,google,')), `${relative}: youtube must target Gemini and come before google`)
  const aiChatIdx = rules.indexOf('RULE-SET,ai-chat,Gemini')
  for (const copilot of ['DOMAIN-SUFFIX,githubcopilot.com,自动选择', 'DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com,自动选择', 'DOMAIN-SUFFIX,copilot.microsoft.com,自动选择']) {
    const idx = rules.indexOf(copilot)
    assert(idx >= 0 && idx < aiChatIdx, `${relative}: ${copilot} must precede RULE-SET,ai-chat,Gemini`)
  }
  assert(rules.includes('AND,((DOMAIN-SUFFIX,webpubsub.azure.com),(DOMAIN-KEYWORD,chatgpt-async-webps)),ChatGPT'), `${relative}: ChatGPT webpubsub async WS rule required`)
  assert(rules.includes('DOMAIN,ohttp-relay-safebrowsing-chrome.google.fastly-edge.com,Gemini'), `${relative}: Chrome ohttp-relay rule required`)
  assert(!/https:\/\/(dns\.alidns\.com|doh\.pub)/.test(body), `${relative}: must use IP-based DoH (no hostname DoH)`)
  assert(rules.includes('RULE-SET,alibaba,国内') && rules.includes('RULE-SET,jd,国内'), `${relative}: alibaba and jd rule-sets required`)
  // v1.35(对齐 V5.08/V5.09):补齐 9 条 Claude 附属/风控域(前置到 ads 之前)及专属 #Claude DoH 绑定
  const adsRuleIdx = rules.indexOf('RULE-SET,ads,REJECT')
  for (const r of [
    'DOMAIN-SUFFIX,ant.dev,Claude',
    'DOMAIN-SUFFIX,anthropic.team,Claude',
    'DOMAIN-SUFFIX,antspace.dev,Claude',
    'DOMAIN-SUFFIX,chatbotclaude.com,Claude',
    'DOMAIN-SUFFIX,claudeacademy.com,Claude',
    'DOMAIN-SUFFIX,claudepages.dev,Claude',
    'DOMAIN-SUFFIX,claudestudio.com,Claude',
    'DOMAIN,o1158394.ingest.us.sentry.io,Claude',
    'DOMAIN,servd-anthropic-website.b-cdn.net,Claude'
  ]) {
    const idx = rules.indexOf(r)
    assert(idx >= 0 && idx < adsRuleIdx, `${relative}: ${r} must precede RULE-SET,ads,REJECT`)
  }
  assert(rules.includes('DOMAIN-SUFFIX,platform.claude.com,Claude'), `${relative}: platform.claude.com must route via Claude`)
  assert(body.includes('"rule-set:anthropic":\n      - https://1.1.1.1/dns-query#Claude\n      - https://8.8.8.8/dns-query#Claude'), `${relative}: rule-set:anthropic must bind #Claude DoH`)
  assert(body.includes('"+.segment.io,+.segment.com":\n      - https://1.1.1.1/dns-query#Claude\n      - https://8.8.8.8/dns-query#Claude'), `${relative}: segment domains must bind #Claude DoH`)
  assert(body.includes('"auth.gfx.ms":\n      - https://1.1.1.1/dns-query#Claude\n      - https://8.8.8.8/dns-query#Claude'), `${relative}: auth.gfx.ms must bind #Claude DoH`)
  for (const host of ['+.claude.ai', '+.anthropic.com', '+.hcaptcha.com', '+.challenges.cloudflare.com', '+.stripe.com', '+.outlook.com', 'o1158394.ingest.us.sentry.io', 'servd-anthropic-website.b-cdn.net']) {
    assert(body.includes(host) && /https:\/\/1\.1\.1\.1\/dns-query#Claude/.test(body), `${relative}: nameserver-policy must include ${host} with #Claude DoH`)
  }
  assert(/^ {2}cache-algorithm: arc$/m.test(body), `${relative}: dns.cache-algorithm: arc required (v1.35)`)
  const adsDnsIdx = body.indexOf('"rule-set:ads": rcode://success')
  const googleCnDnsIdx = body.indexOf('"googleapis.cn,gstatic.cn,google.cn":')
  const appleDnsIdx = body.indexOf('"rule-set:apple": https://223.5.5.5/dns-query')
  const cnDnsIdx = body.indexOf('"rule-set:cn-site": https://223.5.5.5/dns-query')
  assert(adsDnsIdx > body.indexOf('"auth.gfx.ms":'), `${relative}: rule-set:ads rcode://success must follow Claude/auth allowlists`)
  assert(googleCnDnsIdx > adsDnsIdx && cnDnsIdx > googleCnDnsIdx, `${relative}: googleapis.cn must precede rule-set:cn-site in nameserver-policy`)
  assert(appleDnsIdx > 0 && cnDnsIdx > 0, `${relative}: rule-set:apple and rule-set:cn-site domestic DoH required (v1.35)`)
  for (const host of ['"+.boundaryai.cn": 192.168.1.200', 'gms.boundaryai.cn: 120.79.148.9', 'software.boundaryai.cn: 192.168.1.67']) {
    assert(body.includes(host), `${relative}: hosts must include ${host}`)
  }

  const filterOf = (fields) => {
    const value = fields.map((line) => line.match(/^\s*filter:\s*"(.+)"\s*$/)?.[1]).find(Boolean)
    assert(value, `${relative}: filter required`)
    return new RegExp(value, 'u')
  }
  const providerFilter = filterOf(provider)
  for (const node of IOS_PROVIDER_EXCLUDED) assert(testNone(providerFilter, node),`${relative}: provider filter must exclude ${node}`)
  // Clash 版不收新加坡，Stash 版不变
  for (const node of [IOS_NODES.sgAi, '微斯·🇸🇬SG-01 · 备用入口', '悦·🇸🇬新加坡2','一分·🇸🇬新加坡专线']) {
    assert(testNone(providerFilter, node),`${relative}: provider filter must exclude ${node}`)
  }
  // v1.12 / v1.32:组合机场只给 自动选择 / EMBY 和跳板用
  for (const key of ['hk', 'hkFast', 'jp', 'tw', 'twFast', 'kr', ...CLASH_HK_ADDED, ...CLASH_TOCO_ADDED, 'matchaJp', 'claude']) {
    assert(testAll(providerFilter, CLASH_NODES[key]), `${relative}: provider filter must keep ${CLASH_NODES[key]}`)
  }
  for (const key of ['us', 'usFast', 'jpAi', 'oneHk', 'oneJp', 'oneTw', ...CLASH_TOCO_EXCLUDED]) assert(testNone(providerFilter, CLASH_NODES[key]), `${relative}: provider filter must drop ${CLASH_NODES[key]}`)
  for (const node of CLASH_PROVIDER_EXCLUDED) assert(!providerFilter.test(node), `${relative}: provider filter must exclude ${node}`)
  const groupField = (group, key) => group.fields.find((line) => line.startsWith(`${key}:`))?.split('#')[0].slice(key.length + 1).trim()
  // v1.24 / v1.32:ShardX·美国·宾州 经四个跳板的中转,只收路由器判据通过的 ✓<组名> 副本
  const AI_GROUPS = ['Gemini', 'ChatGPT', 'Claude', 'Muse']
  const shardxRelayNodes = {}
  for (const g of AI_GROUPS) shardxRelayNodes[g] = []
  for (const [name, region] of Object.entries(SHARDX_RELAYS)) {
    const body = providers[name].map((line) => line.trim())
    const filter = new RegExp(body.find((line) => line.startsWith('filter:')).match(/"(.+)"/)[1], 'u')
    for (const g of AI_GROUPS) {
      assert(filter.test(`ShardX·美国·宾州 ✓${g}`), `${relative}: ${name} must keep ShardX·美国·宾州 ✓${g}`)
      shardxRelayNodes[g].push(`中转·${region}-ShardX·美国·宾州 ✓${g}`)
    }
    for (const node of ['ShardX·美国·宾州', 'ShardX·美国·宾州 ✓自动选择', 'Matcha·🇹🇼台湾TW 01 ✓Claude', '中转·香港-ShardX·美国·宾州 ✓Claude']) {
      assert(!filter.test(node), `${relative}: ${name} must exclude ${node}`)
    }
    assert(body.includes(`dialer-proxy: 跳板·${region}`), `${relative}: ${name} must dial through 跳板·${region}`)
    assert(body.includes(`additional-prefix: "中转·${region}-"`), `${relative}: ${name} prefix must name its jump`)
  }
  const allShardxRelayNodes = Object.values(shardxRelayNodes).flat()
  const JUMPS = {
    '跳板·香港': { in: ['微斯·🇭🇰HK-01 · 备用入口', '微斯·🇭🇰HK-04[Residential] · 备用入口', '悦·🇭🇰香港1', '悦·🇭🇰香港2', 'Matcha·🇭🇰香港HK 01'], out: ['一分·🇭🇰香港HKBN', '悦·🇭🇰香港家宽1💎', '悦·🇭🇰香港家宽2💎', '微斯·🇨🇳TW-01 · 备用入口', '悦·🇹🇼台湾2', 'toconect·🇭🇰 香港（gomami）2 x2.5', 'toconect·🇭🇰 香港（gomami）3 Hy2 x2.5'] },
    '跳板·台湾': { in: ['微斯·🇨🇳TW-01 · 备用入口', '微斯·🇨🇳TW-02[Residential] · 备用入口', '悦·🇹🇼台湾2', 'Matcha·🇹🇼台湾TW 01', 'Matcha·🇹🇼台湾TW 02'], out: ['一分·🇹🇼台湾', '悦·🇹🇼台湾家宽2💎', '微斯·🇭🇰HK-01 · 备用入口', 'Matcha·🇹🇼台湾TW 03', 'toconect·🇹🇼 台湾家宽1 x2 · 中转2'] },
    '跳板·日本': { in: ['悦·🇯🇵日本1', '悦·🇯🇵日本2', 'Matcha·🇯🇵日本JP 01', 'Matcha·🇯🇵日本JP 04'], out: ['一分·🇯🇵AWS日本1号', '悦·🇯🇵日本家宽2💎', '悦·🇯🇵日本AI解锁1💎', '悦·🇰🇷韩国1', 'toconect·🇯🇵 东京premium2 x2', 'toconect·🇯🇵 日本狗屎无优化2'] },
    '跳板·韩国': { in: ['微斯·🇰🇷KR-01 · 备用入口', '悦·🇰🇷韩国1', '悦·🇰🇷韩国2'], out: ['三毛·韩国', '悦·🇰🇷韩国家宽2💎', '悦·🇯🇵日本1', 'toconect·🇰🇷 韩国家宽1 x2 · 中转1'] }
  }
  for (const [name, expected] of Object.entries(JUMPS)) {
    const jump = groups.find((group) => group.name === name)
    assert(jump, `${relative}: ${name} required`)
    assert.equal(groupField(jump, 'type'), 'url-test', `${relative}: ${name} unexpected type`)
    assert.equal(groupField(jump, 'empty-fallback'), 'REJECT', `${relative}: ${name} must not fall back to direct when empty`)
    assert(!jump.fields.some((line) => /^(url|interval|lazy):/.test(line)), `${relative}: ${name} must leave testing to the provider`)
    assert(jump.fields.includes('- 组合机场') && !jump.fields.some((line) => /^- ShardX/.test(line)), `${relative}: ${name} must pick from 组合机场 only`)
    const filter = filterOf(jump.fields)
    for (const node of expected.in) {
      assert(testAll(filter, node), `${relative}: ${name} must keep ${node}`)
      assert(testAll(providerFilter, node), `${relative}: provider filter must keep jump ${node}`)
    }
    for (const node of [...expected.out, '自建·台北1·Reality', '自建·台北2·SS', ...allShardxRelayNodes, 'ShardX·美国·宾州']) assert(testNone(filter, node), `${relative}: ${name} must exclude ${node}`)
  }
  // v1.32(RFC-041 P0-04):四大 AI 组(Gemini / ChatGPT / Claude / Muse)全部对齐 PC/路由器，仅用四条 ShardX·美国·宾州中转
  for (const name of AI_GROUPS) {
    const group = groups.find((g) => g.name === name)
    assert(group, `${relative}: ${name} required`)
    assert.equal(groupField(group, 'type'), 'url-test', `${relative}: ${name} must be a single url-test`)
    assert.equal(groupField(group, 'empty-fallback'), 'REJECT', `${relative}: ${name} must not fall back to direct`)
    assert(!group.fields.some((line) => /^(url|interval|lazy|exclude-filter|proxies):/.test(line)), `${relative}: ${name} must leave testing to the provider and take no fixed members`)
    const used = group.fields.filter((line) => /^- /.test(line)).map((line) => line.slice(2).trim())
    assert.deepEqual([...used].sort(), Object.keys(SHARDX_RELAYS).sort(), `${relative}: ${name} uses mismatch`)
    const filter = filterOf(group.fields)
    for (const node of shardxRelayNodes[name]) assert(filter.test(node), `${relative}: ${name} must keep ${node}`)
    for (const node of [
      `Matcha·🇹🇼台湾TW 01 ✓${name}`,
      `自建·台北2·Reality ✓${name}`,
      '自建·台北2·Reality',
      '自建·台北2·SS',
      '中转·香港-自建·洛杉矶·SS',
      'Matcha·🇹🇼台湾TW 01',
      'ShardX·美国·宾州',
      ...AI_GROUPS.filter((o) => o !== name).flatMap((o) => shardxRelayNodes[o])
    ]) assert(!filter.test(node), `${relative}: ${name} must exclude ${node}`)
    assert(!groups.some((g) => g.name.startsWith(`${name}·`)), `${relative}: ${name} must have no tier groups`)
  }
  // v1.16:手动选择组「地区一致」——Apple 与 Claude 判的地区一致的出口(12-15 实测),不挂规则
  {
    const body = providers['地区一致节点'].map((line) => line.trim())
    const filter = new RegExp(body.find((line) => line.startsWith('filter:')).match(/"(.+)"/)[1], 'u')
    const keep = ['悦·🇺🇸美国2', '悦·🇺🇸美国AI解锁2💎', '悦·🇺🇸美国专属2💎', '悦·🇺🇸美国家宽2💎', 'Matcha·🇺🇸美国US 01', 'Matcha·🇺🇸美国US 04', 'Matcha·🇹🇼台湾TW 03', 'Matcha·🇹🇼台湾TW 04', '自建·台北2·Reality', '自建·洛杉矶·Reality']
    const drop = ['Matcha·🇹🇼台湾TW 01', 'Matcha·🇹🇼台湾TW 02', '悦·🇺🇸美国1', '悦·🇺🇸美国家宽1💎', '自建·台北2·SS', 'Matcha·🇺🇸美国US 01 ✓Gemini', '中转·香港-自建·台北2·SS', 'Matcha·🇺🇸美国US 05']
    for (const node of keep) assert(filter.test(node), `${relative}: 地区一致节点 must keep ${node}`)
    for (const node of drop) assert(!filter.test(node) || /✓/.test(node), `${relative}: 地区一致节点 must exclude ${node}`)
    const group = groups.find((g) => g.name === '地区一致')
    assert(group, `${relative}: 地区一致 required`)
    assert.equal(groupField(group, 'type'), 'select', `${relative}: 地区一致 is picked by hand`)
    assert.equal(groupField(group, 'empty-fallback'), 'REJECT', `${relative}: 地区一致 must reject when empty`)
    assert.deepEqual(group.fields.filter((line) => /^- /.test(line)), ['- 地区一致节点'], `${relative}: 地区一致 must only use its provider`)
    assert(!rules.some((rule) => rule.split(',').map((part) => part.trim()).includes('地区一致')), `${relative}: no rule may point at 地区一致 (global mode only)`)
  }
  for (const group of groups) {
    const field = (key) => groupField(group, key)
    if (field('type') === 'select') continue
    if (group.name in JUMPS || AI_GROUPS.includes(group.name)) continue
    // v1.32(RFC-041 P1-02):所有使用代理集的组(含 自动选择 / EMBY)都必须设 empty-fallback: REJECT
    assert.equal(field('empty-fallback'), 'REJECT', `${relative}: ${group.name} must set empty-fallback: REJECT`)
    // 其余组只从组合机场取:不用中转代理集,不收中转节点、裸 SS 和 ✓ 节点
    const groupFilter = filterOf(group.fields)
    for (const name of Object.keys(SHARDX_RELAYS)) {
      assert(!group.fields.includes(`- ${name}`), `${relative}: ${group.name} must not use ${name}`)
    }
    for (const node of [...allShardxRelayNodes, 'ShardX·美国·宾州', '自建·台北1·SS', '自建·台北2·SS', '微斯·🇯🇵JP-02 · 备用入口 ✓Gemini']) {
      assert(!groupFilter.test(node), `${relative}: ${group.name} must exclude ${node}`)
    }
    assert.equal(field('type'), 'url-test', `${relative}: ${group.name} unexpected type`)
    // 组上写 url 会给代理集多注册一个测速任务，整个代理集多测一轮
    assert(!group.fields.some((line) => /^(url|interval|lazy):/.test(line)), `${relative}: ${group.name} must leave testing to the provider`)
    const filter = filterOf(group.fields)
    const expected = CLASH_EXPECTED_MEMBERS[group.name]
    assert(expected, `${relative}: add ${group.name} to CLASH_EXPECTED_MEMBERS`)
    for (const key of expected.in.filter((key) => key !== 'sgAi')) assert(testAll(filter, CLASH_NODES[key]),`${relative}: ${group.name} must keep ${CLASH_NODES[key]}`)
    // 自建的边界与 Stash 版不同：除 EMBY、Muse 外都收台北两台
    for (const key of expected.out.filter((key) => key !== 'claude')) assert(testNone(filter, CLASH_NODES[key]),`${relative}: ${group.name} must exclude ${CLASH_NODES[key]}`)
    const keepsSelfHosted = !['EMBY', 'Muse'].includes(group.name)
    for (const node of ['自建·台北1·Reality', '自建·台北2·Reality']) {
      assert.equal(filter.test(node), keepsSelfHosted, `${relative}: ${group.name} ${keepsSelfHosted ? 'must keep' : 'must exclude'} ${node}`)
    }
    // 洛杉矶不是台湾出口，只有 Claude 不收(与 PC V4.27 一致，PC 的 Claude 也只收台湾)
    const keepsLosAngeles = group.name !== 'Claude'
    assert(providerFilter.test('自建·洛杉矶·Reality'), `${relative}: provider filter must keep 自建·洛杉矶·Reality`)
    assert.equal(filter.test('自建·洛杉矶·Reality'), keepsLosAngeles, `${relative}: ${group.name} ${keepsLosAngeles ? 'must keep' : 'must exclude'} 自建·洛杉矶·Reality`)
    assert(!filter.test('自建·洛杉矶·SS'), `${relative}: ${group.name} must exclude 自建·洛杉矶·SS`)
    // 台湾家宽的名字不带「台湾[12]」，普通台湾节点的写法匹配不到它，曾因此不属于任何组
    const keepsTaiwanHome = group.name !== 'Muse'
    for (const node of ['悦·🇹🇼台湾家宽1💎 · A', '悦·🇹🇼台湾家宽2💎 · B']) {
      assert(testAll(providerFilter, node),`${relative}: provider filter must keep ${node}`)
      assert.equal(filter.test(node), keepsTaiwanHome, `${relative}: ${group.name} ${keepsTaiwanHome ? 'must keep' : 'must exclude'} ${node}`)
    }
    if (['Gemini', 'ChatGPT', 'Claude', 'Muse'].includes(group.name)) {
      assert.equal(field('empty-fallback'), 'REJECT', `${relative}: ${group.name} must not fall back to direct when empty`)
    }
    // 倍率高于 2 的节点按倍数扣流量(v1.10,与 PC V4.34 同步;2 倍本身保留)。白名单里的机场现在没有高倍率节点,
    // 这里按白名单内的名字假设它们出现,样例与 PC 共用
    if (group.name === 'EMBY') {
      const exclude = group.fields.map((line) => line.match(/^exclude-filter:\s*'(.+)'\s*$/)?.[1]).find(Boolean)
      assert(exclude, `${relative}: EMBY must exclude nodes above 2x`)
      const ex = new RegExp(exclude, 'u')
      for (const node of EMBY_MULTIPLIER_OUT.flatMap((tag) => [`悦·🇭🇰香港 ${tag}`, `悦·🇹🇼台湾家宽1💎${tag}`])) {
        assert(filter.test(node) && ex.test(node), `${relative}: EMBY must exclude ${node}`)
      }
      // v1.13 的 Navenix ×0.5 入口、HKT 入口(不标倍率)与多宝 hkt 都要留下
      for (const node of ['悦·🇭🇰香港家宽2💎', CLASH_NODES.navenixHk, CLASH_NODES.navenixHkt, CLASH_NODES.duobaoHk, '自建·洛杉矶·Reality', ...EMBY_MULTIPLIER_KEEP.map((tag) => `悦·🇭🇰香港 ${tag}`)]) {
        assert(!ex.test(node), `${relative}: EMBY exclude-filter must not drop ${node}`)
      }
    }
  }
  console.log(`[profile-test] ${relative}: OK (${groups.length} groups, ${rules.length} rules, ${ruleSets.size} rule-sets)`)
}

function assertPrivateRelays(profile) {
  const regions = ['台湾', '香港', '日本', '韩国', '新加坡', '台北2']
  const providers = regions.map(region => 'ShardX美国经' + region)
  const targets = ['Claude', 'ChatGPT', 'Gemini', 'Muse']
  const groups = new Map(profile['proxy-groups'].map(group => [group.name, group]))
  for (const [i, key] of providers.entries()) {
    const p = profile['proxy-providers'][key]
    const jump = '跳板·' + regions[i]
    assert.equal(p.type, 'file')
    assert.equal(p.path, './proxy_providers/shardx-us-pa.yaml')
    assert.equal(p.filter, '^ShardX·美国·宾州$')
    assert.deepEqual(p.override, { 'dialer-proxy': jump, 'additional-prefix': '中转·' + regions[i] + '-' })
    assert.equal(groups.get(jump)['empty-fallback'], 'REJECT')
    assert.deepEqual(groups.get(jump).use, ['组合机场'])
    for (const field of ['url', 'payload', 'password', 'username', 'server', 'port']) assert(!(field in p))
  }
  for (const [name, group] of groups) {
    if (!targets.includes(name)) {
      assert(!group.use?.some(key => providers.includes(key)), name)
      continue
    }
    assert.deepEqual(group.use, providers)
    assert.equal(group.timeout, 15000)
    assert.equal(group['empty-fallback'], 'REJECT')
    assert(!group.proxies && !group['include-all'] && !group['include-all-providers'] && !group['include-all-proxies'])
    assert(!group.urls.some(check => 'mismatch-fallback' in check))
    assert(!group['exclude-filter'] && !group['exclude-type'])
    const filter = new RegExp(group.filter, 'u')
    for (const region of regions) assert(filter.test('中转·' + region + '-ShardX·美国·宾州'))
    for (const node of ['DIRECT', 'ShardX·美国·宾州', '中转·香港-自建·台北2·SS']) assert(!filter.test(node))
  }
  const claude = groups.get('Claude').urls
  const trace = claude.find(check => check.url.endsWith('/cdn-cgi/trace'))
  const isp = claude.find(check => check.url.startsWith('https://sg.ipapi.is/'))
  const risk = claude.find(check => check.url.includes('ippure.com'))
  for (const check of [trace, isp, risk]) assert.equal(check['on-mismatch'], 'reject')
  const matchesTrace = new RegExp(trace['expected-body'].replace('(?m)', ''), 'm')
  assert(matchesTrace.test('ip=65.86.231.62\ncolo=IAD\nloc=US\n'))
  assert(!matchesTrace.test('ip=65.86.231.63\nloc=US\n'))
  assert(!matchesTrace.test('ip=65.86.231.62\nloc=TW\n'))
  const match = new RegExp(isp['expected-body'])
  const sample = { ip: '65.86.231.62', is_datacenter: true, is_proxy: false, is_vpn: false, is_abuser: false, company: { type: 'isp' } }
  assert(match.test(JSON.stringify(sample)))
  for (const patch of [{ ip: '65.86.231.63' }, { is_proxy: true }, { is_vpn: true }, { is_abuser: true }, { company: { type: 'hosting' } }]) {
    assert(!match.test(JSON.stringify({ ...sample, ...patch })))
  }
  assert(!new RegExp(risk['expected-body']).test('{"fraudScore":10}'))
  assert.equal(groups.get('ChatGPT').urls.find(check => check.url.endsWith('/cdn-cgi/trace'))['expected-body'], '(?m)^loc=US$')
}

// 路由器的规则文件(RFC-038 §7):由电脑的覆写生成,路由器的内核自己来取。忘了重新生成,路由器就会停在旧规则上。
{
  const relative = 'Lumex/Router.yaml'
  const source = fs.readFileSync(path.join(root, 'Lumex/Lumex_active.js'), 'utf8')
  assert.equal(fs.readFileSync(ROUTER_FILE, 'utf8').replaceAll('\r\n', '\n'), buildRouter(source), `${relative}: out of date, run npm run build:router`)

  const router = routerConfig(source)
  assertPrivateRelays(router)
  const pc = runOverride(source)
  assertPrivateRelays(pc)
  assert(!fs.existsSync(path.join(root, 'Lumex/ShardX.js')), 'Lumex/ShardX.js was merged into Lumex_active.js (V4.91)')
  const groups = new Map(router['proxy-groups'].map((group) => [group.name, group]))
  const targets = new Set([...groups.keys(), 'DIRECT', 'REJECT', 'REJECT-DROP'])
  for (const rule of router.rules) {
    const target = rule.split(',').filter((part) => part !== 'no-resolve').at(-1)
    assert(targets.has(target), `${relative}: rule points to a group the router does not have: ${rule}`)
    assert(!/PROCESS-|IN-NAME|EMBY/.test(rule), `${relative}: PC-only rule leaked: ${rule}`)
  }
  assert.deepEqual(ipRulesWithoutNoResolve(router.rules), [], `${relative}: IP rules must be no-resolve`)
  assertClaudeIsolation(relative, router)
  assertDnsLeakGuards(relative, router.dns, { requireIpDoh: true })
  assertAppleStoreRouting(relative, router.rules, { appleFallbackRule: 'GEOSITE,apple,DIRECT', afterDirectRule: 'GEOSITE,microsoft,自动选择', dns: router.dns })
  assertClaudeByAddressAndUdpBackstop(relative, router.rules, { requireDomainUdp: true })
  assert(!('listen' in router.dns), `${relative}: the DNS listen address belongs to the router`)
  for (const group of groups.values()) {
    for (const name of [].concat(group.use ?? [])) {
      assert(name in router['proxy-providers'], `${relative}: ${group.name} uses a missing provider ${name}`)
    }
    for (const name of group.proxies ?? []) {
      assert(targets.has(name), `${relative}: ${group.name} lists a missing group ${name}`)
    }
    assert.equal(group.mode === 'coordinator', group.type === 'url-test', `${relative}: ${group.name} coordinator mark`)
  }
  // 自家节点最先;WebRTC 探测归自动选择(含 UDP/123),排在 Claude 的语音地址段后面、国内规则前面;路由器 FakeIP 独立网段
  assert.equal(router.dns['fake-ip-range'], '198.19.0.1/16', `${relative}: router must use isolated 198.19.0.1/16 fake-ip-range (RFC-041 P0-05)`)
  assert.equal(pc.dns['fake-ip-range'], '198.18.0.1/16', 'Lumex_active.js: PC must stay on 198.18.0.1/16 fake-ip-range')
  assert(Array.isArray(router['protected-rules']) && router['protected-rules'].length >= 40, `${relative}: router must include protected-rules (RFC-041 B1)`)
  for (const rule of router['protected-rules']) {
    const target = rule.split(',').filter((part) => part !== 'no-resolve').at(-1)
    assert(groups.has(target), `${relative}: protected-rules target not found: ${rule}`)
    assert(!/PROCESS-/.test(rule), `${relative}: PC-only process rule leaked into router protected-rules: ${rule}`)
    assert(!/gstatic\.com/i.test(rule), `${relative}: router protected-rules must not block follow probe host www.gstatic.com: ${rule}`)
  }
  for (const target of ['Claude', 'ChatGPT', 'Gemini', 'Muse']) {
    assert(router['protected-rules'].some((r) => r.endsWith(`,${target}`)), `${relative}: router protected-rules must cover ${target}`)
  }
  const at = (text) => router.rules.findIndex((rule) => rule.includes(text))
  assert.equal(at('NODE-SERVER,self,DIRECT'), 0, `${relative}: own nodes must be matched first`)
  assert(at('bambulab.com') >= 0 && at('bambulab.com') < at('123/3478-3497/5349'), `${relative}: bambulab UDP DIRECT must precede STUN (V5.04 P1-1)`)
  assert(at('ntp.aliyun.com') > at('bambulab.com') && at('ntp.aliyun.com') < at('123/3478-3497/5349'), `${relative}: domestic NTP DIRECT allowlist must precede STUN`)
  assert(at('123/3478-3497/5349') > at('IP-CIDR,136.83.0.0/18,no-resolve)),Claude') && at('123/3478-3497/5349') < at('DOMAIN,gia.jd.com,国内'), `${relative}: STUN rule position`)
  assert(!router.rules.includes('DST-PORT,123,DIRECT'), `${relative}: router must not keep DST-PORT,123,DIRECT after adding UDP/123 STUN`)
  console.log(`[profile-test] ${relative}: OK (${groups.size} groups, ${router.rules.length} rules)`)
}
