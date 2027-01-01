// Lumex Party 专用配置文件覆写脚本
// 引用链接: https://raw.githubusercontent.com/int-del/LumexOverwrite/main/Lumex_active.js
// 加速链接: https://cdn.jsdelivr.net/gh/int-del/LumexOverwrite@main/Lumex_active.js
// 版本: V5.09-AntiCN  | 更新日期: 2027-01-01
// V5.09: Claude 逐线路验证，首次明确不符即断开，保护域名自动绑定同组 DNS。
// V5.08: Claude 固定节点同样检查出口，每 5 分钟复查，专属 DoH 与业务同组。
// V5.07(消除晚高峰二跳中转探针风暴 & agy 热更新改名兜底):
//   1. 自动选择与 Telegram 改为仅用 ["组合机场"]（对齐手机端），并将零引用的 Matcha台湾家宽经* / 自建洛杉矶SS经* 标 lazy: true，停止每 4 分钟空刷 6 个跳板；
//   2. 补 PROCESS-NAME-REGEX,^agy\.exe(\.old\.[0-9a-f]+)?$,Gemini，覆盖 Antigravity CLI 原地热更新改名窗口。
// (历史版本变更见 git log)
//
// ⚠️  内核依赖声明：本脚本中 adaptive-heavy / adaptive-mode / switch-cost-* /
//     hierarchical-* / bandit-mode 等参数为 LumexCore 定制内核专属扩展，
//     在标准 Lumex 内核下会被静默忽略，需配合 LumexCore 使用才能发挥完整效果。
//
// ⚠️  安全警告：config["secret"] 字段为示例占位值，请在本地替换为强密码，
//     切勿将真实密码提交到公开仓库，否则任何人均可访问你的代理控制 API。

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-unused-vars
  function main(config) {
  // 打印版本号，用于确认是否下载到了最新版
  // eslint-disable-next-line no-console
  console.log("✅ 加载脚本 V5.09-AntiCN (Claude 逐线路验证 / 异常断连 / 专属 DNS)...");

  // 关键修复：如果 config 为空，必须返回空对象 {} 而不是 null

  if (!config) {
    return {}; 
  }

  // 1. 基础设置优化
  config["ipv6"] = false; // V5.02(RFC-041 P1-06):显式关闭顶层 IPv6，防止脱离 GUI 默认值时内核内部 LookupIP 仍发 AAAA 查询
  config["log-level"] = "info"; // 恢复默认 info 日志
  config["tcp-concurrent"] = true;
  config["unified-delay"] = true; // 开启统一延迟，更准确
  config["global-ua"] = "chrome"; // 优化：全局伪装 UA，防止订阅或规则下载被墙/被拦截
  config["keep-alive-idle"] = 15; // 优化：空闲连接保持时间
  config["keep-alive-interval"] = 15; // 优化：空闲连接探测间隔
  config["allow-lan"] = true;
  config["bind-address"] = "*";
  // 开启本地控制面 API，供脚本压测与运行时观测使用
  config["external-controller"] = "127.0.0.1:9090";
  // ⚠️ 请在本地 Lumex.yaml 中手动设置 secret，此处不写入默认值以避免密码泄露至公开仓库。
  // config["secret"] = "YOUR_STRONG_PASSWORD_HERE";
  config["find-process-mode"] = "strict";
  config["profile"] = {
    "store-selected": true,
    "store-fake-ip": true // 优化：持久化 Fake-IP 缓存，重启后秒连
  };
  
  // 修复本地回环和 Google 连接问题
  config["skip-auth-prefixes"] = ["127.0.0.1/32", "::1/128"];
  
  // GeoData 优化
  config["geo-auto-update"] = true;
  config["geo-update-interval"] = 24;
  config["geox-url"] = {
    "geoip": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat",
    "geosite": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
    "mmdb": "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb"
  };

  // 2. DNS 设置(V4.12 防泄漏：国内域名国内解析，其余全部经代理解析)
  // GeoSite 的附属条目也写入 protected-rules，浏览器和无进程信息的路由器同样受保护。
  const claudeExtraSuffixes = [
    "ant.dev", "anthropic.team", "antspace.dev", "chatbotclaude.com",
    "claudeacademy.com", "claudepages.dev", "claudestudio.com"
  ];
  const claudeExtraHosts = ["o1158394.ingest.us.sentry.io", "servd-anthropic-website.b-cdn.net"];
  const claudeExtraRules = [
    ...claudeExtraSuffixes.map(host => "DOMAIN-SUFFIX," + host + ",Claude"),
    ...claudeExtraHosts.map(host => "DOMAIN," + host + ",Claude")
  ];
  const claudeDoH = ["https://1.1.1.1/dns-query#Claude", "https://8.8.8.8/dns-query#Claude"];
  config["dns"] = {
    "enable": true,
    "ipv6": false,
    "cache-algorithm": "arc", // 🚀 极限优化：启用 ARC 缓存算法，大幅提升 DNS 命中率和解析速度
    "cache-max-size": 16384, // 🚀 P1 优化：扩大缓存到 16384 条，大规模节点场景下提升命中率（默认 4096）
    "listen": "0.0.0.0:1053",
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "respect-rules": true,
    "use-hosts": true, // 下方 hosts 靠它生效(mihomo 默认也是 true，显式写出)；GUI 接管 DNS 时其模板为 false，会盖掉本项
    "default-nameserver": ["223.5.5.5", "119.29.29.29"], // 兜底 bootstrap（V5.05 起所有 DoH 上游均已改用 IP-DoH，正常不再触发 UDP/53 域名自举）
    // 节点域名解析：代理还没连上，只能直连国内。用 IP 直连的 DoH——原先是明文 UDP,运营商能看到每个机场域名。
    // 原 proxy-server-nameserver-policy(cloudflare/tencent/aliyun 后缀各指定 DNS)已删:960 个节点 0 个命中这些后缀，
    // 且 1.1.1.1 的 DoH 从家宽直连超时(2026-10-18 实测),改成加密反而会让命中的节点解析失败。
    // 只用阿里两个地址：腾讯 DoH 会对部分机场域名回空答案，而内核取最先回来的那份(空的也算),见 V4.30。
    "proxy-server-nameserver": ["https://223.5.5.5/dns-query", "https://223.6.6.6/dns-query"],
    "fake-ip-filter": [
      "+.lan", "+.local", "+.home.arpa", // 优化：用 +. 匹配多级局域网/mDNS 域名，防止本地设备发现被 Fake-IP 劫持
      "+.alidns.com", "doh.pub", "dot.pub", "dns.pub", // V5.04:防止双内核场景下路由器劫持 PC default-nameserver 返回 198.19.x.x FakeIP
      "+.msftconnecttest.com", "+.msftncsi.com",
      "+.ntp.org", "+.pool.ntp.org",
      "+.nintendo.net", "+.playstation.net", "+.xboxlive.com",
      "ntp.aliyun.com", "ntp.tencent.com", "cn.pool.ntp.org", "ntp.ntsc.ac.cn",
      "time.*.edu.cn", "time.apple.com", "time.*.apple.com", "time1.cloud.tencent.com",
      "+.bambulab.com", "+.bambulab.cn", "+.bambulab.co"
    ],
    // 默认上游：国外 DoH,respect-rules 下按规则走代理。没被下方 policy 认领的域名只有它们看得到。
    // fake-ip 下内核很少需要自己解析：只有直连出站(走 direct-nameserver)、fake-ip-filter 里的域名、
    // 以及不带 no-resolve 的 IP 规则(已全部补上，测试里有校验)才会触发。
    "nameserver": [
      "https://1.1.1.1/dns-query", // Cloudflare DoH
      "https://8.8.8.8/dns-query"  // Google DoH
    ],
    // 直连出站的解析走国内 IP-DoH(V5.04/V5.05:全量 IP-DoH 免 UDP/53 域名自举，彻底消除双核下被路由器劫持回 198.19.x.x 环路)，
    // follow-policy 让直连域名先按下方 policy(如 B 站走腾讯)。
    "direct-nameserver": ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"],
    "direct-nameserver-follow-policy": true,
    // ⚠️ 同一条里列多个上游是并发查询、取最先返回的(LumexCore dns/util.go batchExchange),不是主备:
    // 国外域名的条目里混进国内 DoH,每次都会被国内看到(V4.11 及以前的 geolocation-!cn 就是这样)。
    "nameserver-policy": {
      "auth.gfx.ms": claudeDoH.slice(),
      "geosite:anthropic": claudeDoH.slice(),
      // V4.54:京东设备指纹，规则里在去广告之前放行;直连解析按本表取第一条命中，必须排在广告那条前面，否则解析成空。
      "gia.jd.com": "https://223.5.5.5/dns-query",
      // V5.02/V5.04:segment / OpenAI Sentry / OpenAI Datadog / Instagram Graph 在 category-ads-all 中，必须排在广告 rcode 之前走海外 DoH。
      "+.segment.io,+.segment.com": claudeDoH.slice(),
      "o33249.ingest.us.sentry.io,o33249.ingest.sentry.io,browser-intake-datadoghq.com": ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"],
      "graph.instagram.com,graph-fallback.instagram.com": ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"],
      "geosite:category-ads-all": "rcode://success", // 🚀 极限优化：DNS 级别直接屏蔽广告，节省 CPU 和内存
      // 局域网名(.lan / home.arpa / 局域网反向解析 / 路由器管理域名)交给网卡 DNS,即路由器。内核会排除 TUN 自己的 DNS 地址。
      "geosite:private": "system",
      // V4.65:oracle.com 在 geosite 的 cn 分类里，走直连，原来只由阿里解析;阿里一阵一阵回 SERVFAIL(12-06 23:06 cloud /
      // download / container-registry 连续失败,Oracle 控制台打不开),同时问腾讯，任一家失败另一家顶上。必须排在 geosite:cn 之前。
      "+.oracle.com": ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"],
      // V5.04/V5.05:.ms TLD 与 google*.cn 在 geosite:cn 中，必须排在 geosite:cn 之前走海外 DoH。
      "googleapis.cn,gstatic.cn,google.cn": ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"],
      // V5.02/V5.04:bambulab / bilibili / qq 命中 geosite:cn，必须排在 geosite:cn 之前才能真正走腾讯 DoH。
      "+.bambulab.cn": "https://1.12.12.12/dns-query",
      "+.bambulab.com": "https://1.12.12.12/dns-query",
      "+.bambulab.co": "https://1.12.12.12/dns-query",
      "+.bilibili.com": "https://1.12.12.12/dns-query", // 优化：B站走腾讯 DNS 解析更准
      "+.qq.com": "https://1.12.12.12/dns-query", // 优化：腾讯系走腾讯 DNS
      "geosite:cn": "https://223.5.5.5/dns-query",
      // fake-ip-filter 里走直连的域名按直连口径国内解析：联网检测(规则 DOMAIN-SUFFIX → DIRECT)与国内/苹果 NTP 校时。
      "+.msftconnecttest.com,+.msftncsi.com": "https://223.5.5.5/dns-query",
      "+.ntp.org,ntp.aliyun.com,ntp.tencent.com,cn.pool.ntp.org,ntp.ntsc.ac.cn,time.*.edu.cn,time.apple.com,time.*.apple.com,time1.cloud.tencent.com": "https://223.5.5.5/dns-query",
      "geosite:apple": "https://223.5.5.5/dns-query",
      "+.icloud.com": "https://223.5.5.5/dns-query",
      "+.icloud-content.com": "https://223.5.5.5/dns-query",
      "+.mzstatic.com": "https://223.5.5.5/dns-query",
      "+.apple.com": "https://223.5.5.5/dns-query",
      "+.taobao.com": "https://223.5.5.5/dns-query", // 优化：阿里系走阿里 DNS
      "+.aliyun.com": "https://223.5.5.5/dns-query"
    }
  };

  // 2.1 hosts 直连解析：BoundaryAI 内网服务固定解析到局域网地址(并入已有 hosts，不覆盖)
  if (!config["hosts"] || typeof config["hosts"] !== "object") {
    config["hosts"] = {};
  }
  // V4.66:boundaryai.cn 的内网子域名(没单独列出的)一律兜底到 192.168.1.200
  //(内网 nginx 主入口，不认识的域名回 BoundaryDesk 默认页);精确条目优先于通配。
  // boundaryai.com 可能有公网站点，不做通配，逐个写。
  config["hosts"]["+.boundaryai.cn"] = "192.168.1.200";
  // 2026-12-10 修正:gms.boundaryai.cn 公网有解析(阿里云 120.79.148.9，是 EMGS 飞控地面维护软件的后端)，
  //   不能被上面 +.boundaryai.cn 通配劫到内网 .200(那台没有 /user/login 接口，会让 EMGS 登录报"系统异常")，精确写回公网 IP。
  config["hosts"]["gms.boundaryai.cn"] = "120.79.148.9";
  config["hosts"]["pola.boundaryai.com"] = "192.168.1.200";
  config["hosts"]["skillhub.boundaryai.cn"] = "192.168.1.67";
  config["hosts"]["software.boundaryai.cn"] = "192.168.1.67"; // V4.66

  // 3. Tun 模式
  config["tun"] = {
    "enable": true,
    "stack": "system", // 🔴 P0 修复：改为 system 栈，Windows 下性能最佳且兼容性更好
    "mtu": 1500, // 🔴 P0 修复：改为标准 MTU，避免公网环境巨型帧分片导致性能下降
    "auto-route": true,
    "auto-detect-interface": true,
    // 严格路由(Windows):拦截 TUN 以外的 53 端口——系统多网卡并发查询，会把明文 DNS 直接发给路由器 / 运营商;
    // TUN 没有 IPv6 地址时还拦掉内核以外的全部 IPv6。⚠️ Lumex GUI 的 TUN 设置会盖掉本段同名键，本项只对不接管 TUN
    // 的客户端生效;Lumex 里要在「TUN」页打开(GUI 2026-10-18 起 Windows 新装默认开，被盖掉时日志会报)。
    "strict-route": true,
    "endpoint-independent-nat": true,
    "dns-hijack": ["any:53"],
    // 🔴 P0 修复：strict-route+system 栈下排除 LAN 段，防止局域网流量被 TUN 捕获导致 ERR_EMPTY_RESPONSE
    "inet4-route-exclude-address": [
      "192.168.0.0/16",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "169.254.0.0/16"
    ]
  };

  // 4. Sniffer 设置
  config["sniffer"] = {
    "enable": true,
    "parse-pure-ip": true,
    "override-destination": true,
    "sniff": {
      "HTTP": { "ports": [80, 8080, 8880], "override-destination": true },
      "TLS": { "ports": [443, 8443] },
      "QUIC": { "ports": [443, 8443] } // 优化：开启 QUIC 嗅探，配合规则中的 QUIC REJECT 效果更好
    },
    "skip-domain": [
      "+.apple.com", // 优化：防止苹果推送服务断连
      "Mijia Cloud", // 优化：防止米家设备掉线
      "+.qq.com", // 优化：防止腾讯系游戏/语音因严格校验断连
      "+.music.tc.qq.com", // 优化：防止 QQ 音乐无损音质播放失败
      "+.aliyuncs.com", // 优化：防止阿里云盘等服务报错
      "+.lan", "+.local" // 优化：用 +. 匹配多级局域网/mDNS 域名，防止局域网特殊协议被误伤
    ]
  };

  // 5. Rule Providers (已废弃 - 全面转向 Geosite)
  // ❌ 移除所有外部规则源，消除网络依赖，大幅提升启动速度
  config["rule-providers"] = {}; 

  // 6. Proxy Providers (代理集)
  // 动态引入外部订阅链接，自动解析 base64 节点信息
  config["proxy-providers"] = {
    "组合机场": {
      "type": "http",
      "adaptive-heavy": true,
      "url": "http://127.0.0.1:38324/download/collection/%E7%BB%84%E5%90%88%E6%9C%BA%E5%9C%BA",
      "path": "./proxy_providers/组合机场.yaml",
      "interval": 86400, // 优化：将自动刷新降低到24小时一次，防止反复清空历史测速记录导致待测速
      // 排除 IPv6 节点:本配置 ipv6 为 false(见上方),IPv6-only 服务器连不上;2026-10-16 实测 13 个此类节点 10 轮全败,
      // 却每轮被所有组测满(RFC-027 C2)。改回 ipv6: true 时一并删除 ipv6 这一项。
      "filter": "(?i)^(?!.*(流量|到期|重置|官网|剩余|套餐|expire|traffic|reset|群组|频道|@|联系|网站|入群|关注|反馈|更新|ipv6)).*",
      // 合集里含自建台湾(Sub-Store 本地订阅「自建：台湾」并入本合集，随 Group.yaml 同步到 Gist;密钥只在本机 Sub-Store,
      //   本仓库公开不写):旧机 wap.ac 的「自建·台北1·Reality / HY2」和裸 SS2022「自建·台北1·SS」(10-21 前叫「自建·台北·…」;11-21 没续费停用,V4.52 已从 Sub-Store 删除),
      //   新机 ByteVirt 的「自建·台北2·Reality / HY2」和裸 SS2022「自建·台北2·SS」(10-22 起)。两台的 HY2 10-22 起注释掉。
      //   洛杉矶(搬瓦工)的「自建·洛杉矶·Reality」和裸 SS2022「自建·洛杉矶·SS」(11-02 起，V4.26)。
      //   2026-10-18 起按用户决定放给除 EMBY 外的所有组试效果——Reality / HY2 经本代理集直接可见(Gemini / ChatGPT /
      //   Cursor 的地区白名单为此加了「台北」,EMBY 组用 exclude-filter 排除);SS 只经下方中转代理集带跳板提供。
      //   ⚠️ 裸 SS 节点必须在这里排除：它不带跳板，进了自动选择等组会让 SS2022 从家里直接过墙，全加密流量会被识别，
      //   台北 IP 可能被封。这里按「自建·<机器>·SS」通配，不写死机器名(V4.18):新加机器的裸 SS 一进 Sub-Store 就被排除，
      //   不必先改覆写(SS 节点名保持这个格式，中间段不能含「·」);要让它经跳板可用，再在下方中转代理集表里加行。
      //   ⚠️ 旧机每月 1TB、超出整机限速 2Mbps(Claude 一起变慢到重置日);用量看 Sub-Store 订阅「自建：台湾」的流量条。
      //   节点名必须保持「自建·台北N·…」(Sub-Store 订阅里不要加改名操作),Claude 组 filter 按这个前缀认。
      //   厚道(V4.73)整家排除:只有台湾家宽可用,由下方专用代理集给 Claude / ChatGPT,别的组用不到它。
      "exclude-filter": "^自建·[^·]+·SS$|^厚道·",
      "health-check": {
        "enable": true,
        "hierarchical": true,
        "url": "https://www.gstatic.com/generate_204",
        "interval": 240, // 🎯 平衡点：240s 保持高频但避免过度采样，网络稳定时间充足
        "expected-status": "204" // 🚀 依赖 Lumex 1.18+ 内核功能：预期的 HTTP 状态码，防流量耗尽/被墙等假连通情况 (自动踢出跳转节点的防挂神器)
      }
    }
  };

  // ── 中转代理集 = 跳板 × 落地(V4.19 起按用户要求统一命名)──
  //   节点名「中转·<跳板>-<落地节点名>」(V4.21 起跳板与落地之间用「-」,一眼分开两段),代理集名「<落地>经<跳板>」,一眼看出走哪个跳板、在哪出口。
  //   跳板组:下方地区表里的「跳板·<地区>」(V4.32 起),加「跳板·台北2」(新台北机 Reality)。
  //   所有跳板组都必须 empty-fallback: REJECT——组为空时回落直连，会让 SS2022 从家里直接过墙。
  //   落地：自建裸 SS2022「自建·<机器>·SS」(Sub-Store 里只描述服务器，走哪个跳板是本机的选路策略，写在这里;
  //   组合机场按通配把所有裸 SS 排除了，它们只从下方的代理集出现)、台湾家宽2(VLESS)、Matcha 台湾家宽(SS,V4.43)。
  //   加落地机器就在落地表加一行，加地区就在地区表加一行(用户要代理集名写明机器，故按机器拆，不用通配)。
  //   除 EMBY 外的业务组和 Claude 组都用全部代理集(V4.20,用户要求，见下方 RELAY_USE)。
  // V4.31:所有中转共用组合机场下载好的文件，必须与上方组合机场的 path 逐字一致。中转不能自己下载:每个各拉一次合集，
  //   Sub-Store 缓存过期时会把所有机场多请求一遍。文件里保留裸 SS(组合机场的 exclude-filter 只在解析时生效，不改文件),
  //   下表的 filter 才取得到。新内容里没有某个落地时，运行中的中转保留原节点，但此时重启内核，它会消失到下次更新成功。
  const RELAY_SOURCE = "./proxy_providers/组合机场.yaml";
  // 地区表:[地区, 成员 filter]。国家码按 regexp2 写法,前后不能是字母(星链有「HK香港02」这种名字)。
  //   Navenix 的「｜HK｜」是线路标记,不是地区:「🇹🇼台湾02｜HK｜」归台湾,所以 HK 前后还要排除全角竖线。
  //   微斯、Sntp 的台湾节点旗子是 🇨🇳,要靠 TW 认。改名时同步测试里的样例。
  const JUMP_REGIONS = [
    ["台湾", "🇹🇼|台湾|(?<![A-Za-z])TW(?![A-Za-z])"],
    ["香港", "🇭🇰|香港|(?<![A-Za-z｜])HK(?![A-Za-z｜])"],
    ["日本", "🇯🇵|日本|(?<![A-Za-z])JP(?![A-Za-z])"],
    ["韩国", "🇰🇷|韩国|(?<![A-Za-z])KR(?![A-Za-z])"],
    ["新加坡", "🇸🇬|新加坡|(?<![A-Za-z])SG(?![A-Za-z])"]
    // V4.57 删除「美国」(用户要求):落地都在台湾 / 洛杉矶,经美国去台湾横跨太平洋一个来回。12-04 实测美国跳板的 10 条中转
    //   只通 4 条(Matcha 台湾 4 条、悦 2 条全不通),通的也比经香港慢;只有落到洛杉矶 SS 时比香港快约 30 ms。
    //   每条中转还让落地机场多看到一个来源地址(机场按来源地址估算在线设备数)。
  ];
  // 落地表:[代理集名前半, 落地节点 filter]
  //   台湾家宽2：只收 VLESS,「台湾家宽1」是 Hysteria2(UDP)，叠不到 VLESS 中转后面，实测全部失败。
  //   落地暂时不在订阅里没关系:它的中转代理集筛不出节点、加载失败,只是少几个候选。旧内核会因此让 9 个画像选路组
  //   停在 registryPending、协调器不接管(11-11 22:35~23:17 Gemini 被拒约 40 分钟,V4.44 曾为此暂去悦·台湾家宽2);
  //   LumexCore 44d700a3 起不再如此(RFC-028 §12),落地恢复后中转自动出现。需要 LumexCore 44d700a3 及以上。
  const RELAY_LANDINGS = [
    // V4.48 注释掉(用户要求):11-17 起组合机场里悦通一个节点都没有,它的 7 个中转代理集一直为空,每次开机都报
    //   doesn't match any proxy。悦通恢复时取消本行和下方「台湾家宽经台北2」那行的注释即可。AI 组的台湾出口(TW_AI_FILTER)
    //   V4.63 起不再收它:悦的台湾家宽是连接级轮换的家宽池(V4.62),恢复后要不要进 AI 组另定。
    // ["台湾家宽", "^悦·.*台湾家宽2"],
    // Matcha 台湾家宽(V4.43):两个 HiNet 动态家宽节点,入口就是出口本机,直连走的是家 → 台湾这段拥堵路径,当时只做中转。
    //   V4.46 起 AI 组的台湾出口也收它们的直连(实测 01 直连不比中转差),这里的中转照留。
    //   V4.56:Matcha 改名为「台湾TW 01~04」,01/02 仍是 HiNet 动态家宽,03/04 是 AWS 台北机房(名字分不出,Claude 组由家宽判据排除)。
    ["Matcha台湾家宽", "^Matcha·.*台湾TW"],
    // V4.52 删除「自建台北1SS」:台北1 没续费,11-21 起整台不通。
    ["自建台北2SS", "^自建·台北2·SS$"],
    ["自建洛杉矶SS", "^自建·洛杉矶·SS$"]
  ];
  // 每行：[代理集名, 落地节点 filter, 跳板组(dialer-proxy), 节点名前缀]
  // V4.92:不再生成 Matcha台湾家宽经台湾(避免经台湾转台湾自环)，从而安全放行 Matcha·台湾TW 01~04 进「跳板·台湾」。
  const RELAYS = [];
  JUMP_REGIONS.forEach(function(region) {
    RELAY_LANDINGS.forEach(function(landing) {
      if (landing[0] === "Matcha台湾家宽" && region[0] === "台湾") return;
      RELAYS.push([landing[0] + "经" + region[0], landing[1], "跳板·" + region[0], "中转·" + region[0] + "-"]);
    });
  });
  // 经台北2(不在地区表里):新机到台湾家宽2 A 入口 39ms、0 丢包,到旧机 0.6ms,出口仍是落地自己。台北2 不经台北2 自己转。
  // RELAYS.push(["台湾家宽经台北2", "^悦·.*台湾家宽2", "跳板·台北2", "中转·台北2-"]); // V4.48 注释,见落地表
  RELAYS.push(["Matcha台湾家宽经台北2", "^Matcha·.*台湾TW", "跳板·台北2", "中转·台北2-"]);
  // V4.52 删除「自建台北1SS经台北2」(台北1 已停用)。
  // 业务组和 Claude 组的 use:组合机场 + 上表全部中转代理集。各组用 .slice() 拿一份拷贝——共用同一个数组，
  //   导出 YAML 时可能变成锚点 / 别名(&ref / *ref)。
  const RELAY_USE = ["组合机场"].concat(RELAYS.map(function(r) { return r[0]; }));
  // V4.80:Gemini 组专用 use——不引入 Matcha台湾家宽经* 与 自建台北2SS经*(对 Google 判据常年 302 /sorry/),
  //   仅保留 组合机场 + 自建洛杉矶SS经*(美区中转)。
  const GEMINI_USE = ["组合机场"].concat(
    RELAYS.filter(function(r) { return r[0].indexOf("自建洛杉矶SS") === 0; }).map(function(r) { return r[0]; })
  );
  // V4.56:只给 AI 组台湾出口的落地(HiNet 动态家宽),不进 RELAY_USE——各业务组不需要它们,也不让它们多出几十个成员。
  //   V4.56~V4.62 只有 Claude 组用(当时叫 CLAUDE_*),V4.63 起 ChatGPT 组也用(见下方 TW_AI_FILTER)。
  //   多宝:只取「台湾-住宅1」「台湾-住宅2」(两个出口各一;台湾 01~06 与它们共用出口,不收)。
  //   V4.62 删除悦「台湾2」「台湾家宽2💎」(用户要求):12-04 实测这两个是连接级轮换的家宽池,3 分钟内各出现 3 个不同的 HiNet IP,
  //   Claude 看到的 IP 一直在变;风险分随分到的 IP 在 3~10 之间跳,判据测到的未必是流量用的那个 IP。
  //   Matcha 台湾TW 01/02、多宝住宅1/2 始终一个 IP。
  //   第三项(可省)= 只经这些跳板,不写就是全部地区加台北2。
  //   厚道台湾家宽(V4.73):只配两条中转,少让机场看到来源地址(条款:检测到共享账号会停用部分精品线路)。只收「稳定」(Reality),
  //   「加速」是 HY2(UDP),叠不到 VLESS 中转后面,直连也慢。
  const HOUDAO_TW = "^厚道·.*台湾家宽\\d+ · 稳定$";
  const TW_AI_RELAY_LANDINGS = [
    ["多宝台湾住宅", "^多宝·.*台湾-住宅"],
    ["厚道台湾家宽", HOUDAO_TW, ["日本", "新加坡"]]
  ];
  // 只给 AI 组的直连代理集(V4.73):[代理集名, 节点 filter]。整家被组合机场排除,直连也要单独取。
  const TW_AI_DIRECTS = [["厚道台湾家宽直连", HOUDAO_TW]];
  // V4.92:悦「台湾2」「台湾家宽2💎」不再作任何中转落地，清掉历史排除，放回「跳板·台湾」补强低延迟节点。
  const JUMP_EXTRA_EXCLUDE = [];
  const TW_AI_RELAYS = [];
  TW_AI_RELAY_LANDINGS.forEach(function(landing) {
    const via = function(jump) { return !landing[2] || landing[2].indexOf(jump) >= 0; };
    JUMP_REGIONS.forEach(function(region) {
      if (via(region[0])) TW_AI_RELAYS.push([landing[0] + "经" + region[0], landing[1], "跳板·" + region[0], "中转·" + region[0] + "-"]);
    });
    if (via("台北2")) TW_AI_RELAYS.push([landing[0] + "经台北2", landing[1], "跳板·台北2", "中转·台北2-"]);
  });
  // 出口信息(V4.76):机房 / 家宽与风险分,给 ChatGPT、Gemini、Muse 三组在界面上显示;Gemini 的风险分另外算进得分(V4.78),别的组不参与选路。每个出口一天查一次,结果各组共用,
  //   Claude 组的判据测到的也直接用。数据源与 Claude 组的家宽、风险判据相同,取值写法也相同;v6 = 出口是 IPv6,ippure 不给它打分。
  //   每次返回一份新的:几个组共用同一个对象,导出 YAML 时可能变成锚点 / 别名。
  const exitInfo = function() {
    return [
      {
        "url": "https://sg.ipapi.is/?key={secret:ipapi}",
        "expected-status": "200",
        "unavailable-status": "403/429",
        "observe": {
          "datacenter": "\"is_datacenter\":\\s*(true|false)",
          "type": "\"company\":\\s*\\{[^{}]*?\"type\":\\s*\"([a-z]+)\""
        },
        "backup": {
          "url": "https://my.ippure.com/v1/info",
          "expected-status": "200",
          "unavailable-status": "403/429",
          "observe": { "residential": "\"isResidential\":\\s*(true|false)" }
        }
      },
      {
        "url": "https://my.ippure.com/v1/info",
        "expected-status": "200",
        "unavailable-status": "403/429",
        "observe": {
          "risk": "\"fraudScore\":\\s*(\\d+)",
          "v6": "\"ip\":\\s*\"[^\":]*(:)"
        }
      }
    ];
  };
  // Claude、ChatGPT 两组的 use:业务组的全部代理集 + AI 组台湾出口专用的中转与直连代理集。
  const TW_AI_USE = RELAY_USE.concat(TW_AI_RELAYS.concat(TW_AI_DIRECTS).map(function(r) { return r[0]; }));
  const UNUSED_RELAY_SET = new Set(
    TW_AI_RELAYS.concat(TW_AI_DIRECTS)
      .map(function(r) { return r[0]; })
      .concat(RELAYS.filter(function(r) { return r[1] !== "^自建·台北2·SS$"; }).map(function(r) { return r[0]; }))
  );
  RELAYS.concat(TW_AI_RELAYS, TW_AI_DIRECTS).forEach(function(r) {
    const provider = {
      "type": "file",
      "path": RELAY_SOURCE,
      "filter": r[1],
      "health-check": {
        "enable": true,
        "url": "https://www.gstatic.com/generate_204",
        "interval": 240,
        "expected-status": "204"
      }
    };
    // V5.02/V5.07:多宝台湾住宅、厚道台湾家宽、Matcha台湾家宽经*、自建洛杉矶SS经* 当前零组引用，开 lazy: true 停止每 4 分钟后台空测刷爆跳板。
    if (UNUSED_RELAY_SET.has(r[0])) {
      provider["health-check"]["lazy"] = true;
    }
    if (r[2]) {
      provider["override"] = {
        "dialer-proxy": r[2], // 必须与下方跳板组的 name 逐字一致
        "additional-prefix": r[3]
      };
    }
    config["proxy-providers"][r[0]] = provider;
  });

  // V4.91:合并原 ShardX.js——工作目录 proxy_providers/shardx-us-pa.yaml 只放一个名叫 ShardX·美国·宾州 的 SOCKS5 节点
  //   (文件内设 dialer-proxy: REJECT，由下面六个代理集分别指定跳板；账号/密码/端口只保存在设备本地或机场页管理)。
  const SHARDX_REGIONS = ["台湾", "香港", "日本", "韩国", "新加坡", "台北2"];
  const SHARDX_USE = SHARDX_REGIONS.map(function(region) {
    const key = "ShardX美国经" + region;
    config["proxy-providers"][key] = {
      "type": "file",
      "path": "./proxy_providers/shardx-us-pa.yaml",
      "filter": "^ShardX·美国·宾州$",
      "override": {
        "dialer-proxy": "跳板·" + region,
        "additional-prefix": "中转·" + region + "-"
      },
      "health-check": {
        "enable": true,
        "url": "https://www.gstatic.com/generate_204",
        "interval": 240,
        "expected-status": "204"
      }
    };
    return key;
  });
  const SHARDX_FILTER = "^中转·(" + SHARDX_REGIONS.join("|") + ")-ShardX·美国·宾州$";

  // 全适应 active 全量接管：统一为所有 provider 注入可用重型参数
  if (config["proxy-providers"] && typeof config["proxy-providers"] === "object") {
    Object.keys(config["proxy-providers"]).forEach(function(name) {
      const provider = config["proxy-providers"][name];
      if (!provider || typeof provider !== "object") {
        return;
      }

      provider["adaptive-heavy"] = true;

      if (!provider["health-check"] || typeof provider["health-check"] !== "object") {
        provider["health-check"] = { "enable": true };
      }

      provider["health-check"]["enable"] = true;
      provider["health-check"]["hierarchical"] = true;

      // 保守默认值：只在未显式配置时补齐
      if (provider["health-check"]["hierarchical-timeout"] === undefined) {
        provider["health-check"]["hierarchical-timeout"] = 3000;
      }
      if (provider["health-check"]["hierarchical-jitter"] === undefined) {
        provider["health-check"]["hierarchical-jitter"] = 80;
      }
      if (provider["health-check"]["hierarchical-fail-streak"] === undefined) {
        provider["health-check"]["hierarchical-fail-streak"] = 2;
      }
    });
  }

  // ============================================================
  // proxy-groups 扁平化重构区
  // ============================================================

  // 跳板组图标：Material Design Icons「transit-connection-variant」(Apache-2.0)——起点经中间一站到终点。
  //   内联 SVG,GUI 原生支持(以 <svg 开头的 icon 直接渲染)，不依赖外部图床。颜色写 rgb() 而不是 #hex:
  //   GUI 把它拼成 data:image/svg+xml;utf8,… 的 URI,# 会被当成 URI 片段把后半截丢掉。
  const RELAY_ICON = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='rgb(30,136,229)' d='M18 11h-3.18C14.4 9.84 13.3 9 12 9s-2.4.84-2.82 2H6c-.33 0-2-.1-2-2V8c0-1.83 1.54-2 2-2h10.18C16.6 7.16 17.7 8 19 8a3 3 0 0 0 3-3a3 3 0 0 0-3-3c-1.3 0-2.4.84-2.82 2H6C4.39 4 2 5.06 2 8v1c0 2.94 2.39 4 4 4h3.18c.42 1.16 1.52 2 2.82 2s2.4-.84 2.82-2H18c.33 0 2 .1 2 2v1c0 1.83-1.54 2-2 2H7.82C7.4 16.84 6.3 16 5 16a3 3 0 0 0-3 3a3 3 0 0 0 3 3c1.3 0 2.4-.84 2.82-2H18c1.61 0 4-1.07 4-4v-1c0-2.93-2.39-4-4-4m1-7a1 1 0 0 1 1 1a1 1 0 0 1-1 1a1 1 0 0 1-1-1a1 1 0 0 1 1-1M5 20a1 1 0 0 1-1-1a1 1 0 0 1 1-1a1 1 0 0 1 1 1a1 1 0 0 1-1 1'/></svg>";

  // 地区跳板组:成员 = 组合机场里该地区的全部机场节点。中转只换「家 → 落地」这一段路，切换不改变出口 IP。
  //   测速打 gstatic,只测得到「家 → 跳板」。V4.29~V4.51 打的是台北1 自己的 /generate_204(测「家 → 跳板 → 台北」,能挑出挡
  //   非标准端口的机场节点,一分到那里 0/44),V4.52 台北1 停用后改回 gstatic:跳板挡不挡落地端口,由各中转在业务组里端到端测、
  //   拨号失败立刻换下一个(RFC-036)兜住。台北2 没有 204 端口。到各落地的路径仍由业务组端到端测。
  //   score-based 在存活成员里按本组测速记录挑延迟最低的(依赖 LumexCore 8c2ec45f);失败立刻按延迟顺序换下一个(RFC-036)。
  //   interval 写了也不起作用:测速周期跟代理集走(组合机场 240~360 秒,一轮约 160 秒),线上实际 6~10 分钟一轮。
  //   为空(订阅改名把成员全滤掉)时必须 REJECT:回落直连会让 SS2022 从家里直接过墙，全加密流量会被识别，IP 可能被封。
  //   仍排除：自建(用自建当跳板是「跳板·台北2」的事);名字带「勿跑大流量」的。倍率不管(用户定)。
  //   V4.47:落地表里的节点不当跳板(从 RELAY_LANDINGS 生成,加落地自动跟上)。跳板组收了落地本身时,「中转·台湾-Matcha·TW Chunghwa 01」
  //   会经 01 自己去连 01,服务器把连接断掉(日志「tw1.oh-node.top:443 经 Matcha·🇹🇼TW Chunghwa 01 的连接中途断开」,
  //   11-12 起每天 4~35 次)。代价是家宽不再给别的落地当入口:11-18 实测家宽 01 在跳板·台湾里只排第 5(中位 456ms,
  //   前面有 142/268/273ms 的),02 不通,几乎没有损失。
  //   V4.56:Claude 专用的落地(多宝住宅、悦台湾2 / 家宽2)同样不当跳板。V4.62 悦不再是落地,由 JUMP_EXTRA_EXCLUDE 照旧排除。
  //   V4.63 这些落地改叫 AI 组台湾出口的落地(TW_AI_RELAY_LANDINGS),Claude、ChatGPT 共用。
  // V4.92:Matcha·台湾TW 不再走「经台湾」中转(无自环风险)，从跳板排除表移出，放回「跳板·台湾」提供 65~77ms 低丢包 VLESS 跳板。
  // V5.01:排除「^一分·」当跳板(与手机 Clash 对齐)——实测一分屏蔽高端口出站(43675/31625 全静默断流)，但 gstatic:443 能过，
  //   导致跳板组反复选中一分撞死；排除仅限跳板组，自动选择 / EMBY 仍正常保留一分。
  // V5.02(RFC-041 P0-12):临时排除已耗尽(97.4%)的「^toconect·」，续费后从此表与自动选择 exclude-filter 移出即可恢复。
  const JUMP_EXCLUDE = ["^自建·", "^一分·", "^toconect·", "勿跑大流量"]
    .concat(RELAY_LANDINGS.filter(function(landing) { return landing[0] !== "Matcha台湾家宽"; }).concat(TW_AI_RELAY_LANDINGS).map(function(landing) { return landing[1]; }))
    .concat(JUMP_EXTRA_EXCLUDE).join("|");
  const JUMP_GROUPS = JUMP_REGIONS.map(function(region) {
    return {
      "name": "跳板·" + region[0],
      "type": "fallback",
      "icon": RELAY_ICON,
      "use": ["组合机场"],
      "filter": region[1],
      "exclude-filter": JUMP_EXCLUDE,
      "score-based": true,
      "url": "https://www.gstatic.com/generate_204", // V4.52:原为台北1 的 /generate_204,见上方说明
      "expected-status": "204",
      "interval": 120,
      "lazy": false,
      "empty-fallback": "REJECT"
    };
  });

  // AI 组的台湾出口(V4.35 起 Claude、ChatGPT 共用,用户要求;V4.63 起两组用同一套定义):
  //   落地:自建台北N(组合机场已排除裸 SS,直连只会进 Reality)、Matcha 台湾(01/02 HiNet 动态家宽,03/04 AWS 台北机房)、
  //   多宝台湾住宅1/2、厚道台湾家宽(V4.73,只收「稳定」),直连与中转(中转·<任一跳板>-<落地>)都收。出口全在台湾,不跨国跳 IP,也不会选中机场的高倍率节点。
  //   家宽与否由 Claude 组的家宽判据实测,不按名字认;ChatGPT 组只有地区判据,7 个出口按测速选。
  //   V4.56~V4.62 两组各有一套:Claude 用 CLAUDE_FILTER,ChatGPT 的 TW_AI_FILTER 还按 Matcha 改名前的「TW Chunghwa」认,
  //   Matcha 改名后 ChatGPT 只剩台北2 一个出口(6 个成员),台北2 一挂 ChatGPT 与 Cursor 一起断。V4.63 合成一套,改一处两组都跟上。
  //   代价:两组同时依赖这些出口，都不通时两个 AI 一起断，不会落到其他地区(empty-fallback REJECT)。
  const TW_AI_LANDING = "自建·台北\\d*·|Matcha·.*台湾TW|多宝·.*台湾-住宅|厚道·.*台湾家宽\\d+ · 稳定$";
  const TW_AI_FILTER = "^(" + TW_AI_LANDING + "|中转·[^·-]+-(" + TW_AI_LANDING + "))";
  // 兜底排除港/马来等落地，只看落地部分：中转节点跳过「中转·<跳板>-」再查(否则「中转·香港·…」会因跳板名被误杀)，
  //   其他节点查全名。自建节点名里不能出现「香港」/🇭🇰。
  const TW_AI_EXCLUDE = "^(?:中转·[^·-]+-|(?!中转·))(?=.*(三毛|一毛|一分|🇭🇰|香港|🇲🇾|马来|星链))";

  // 1. 定义扁平化的 Proxy Groups
  config["proxy-groups"] = [
    {
      "name": "自动选择",
      "type": "url-test",
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/Urltest.png",
      "use": ["组合机场"], // V5.07:日常浏览只用一跳组合机场(对齐手机端)，解绑 15 组历史二跳中转，消除晚高峰跳板探针风暴
      "empty-fallback": "REJECT", // V4.64:代理集为空时拒绝，不回落直连(兜底规则 MATCH 都走本组，回落直连等于所有境外流量从家里 IP 直接出去)
      "filter": "^(?!.*(俄罗斯|Russia|🇷🇺|(?<![A-Za-z])RU(?![A-Za-z])|朝鲜|北韩|North ?Korea|🇰🇵|(?<![A-Za-z])KP(?![A-Za-z])|古巴|Cuba|🇨🇺|(?<![A-Za-z])CU(?![A-Za-z]))).*", // 排除 RU/KP/CU；码位两侧禁字母，见文件头 Fix
      "exclude-filter": "^toconect·", // V5.02(RFC-041 P0-12):toconect 流量已耗尽，临时排除出自动选择，续费后删去本行即可恢复
      "url": "https://www.gstatic.com/generate_204", // 标准 Lumex 兼容字段（非 LumexCore 内核使用此值）
      "urls": [
        {
          "url": "https://www.gstatic.com/generate_204",
          "weight": 0.6,
          "expected-status": "204"
        },
        {
          "url": "https://cdn.jsdelivr.net/",
          "weight": 0.4,
          // 2026-10-16 内核 delay API 实测(HEAD):根路径返回 301,原清单 200 让正常节点全判失败(RFC-027 C1)
          "expected-status": "200/301/302"
        }
      ],
      "interval": 240, // 🎯 关键组基准周期
      "tolerance": 80, // 🎯 平衡容差：80ms 足以应对临界切换需求，但不易被抖动触发
      "lazy": true // 🎯 平衡模式：只在使用时测速，节省资源同时保证响应
    },
    {
      "name": "EMBY",
      // 🎬 SAGE-Media active（RFC-011）：QoE 门禁 + rendezvous 择优接管选路,
      //   会话粘滞保留(单会话单 IP,公益源风控友好),拨号失败秒切 standby。
      //   shadow 验证结论(2026-07-12):103/103 决策与哈希基线分歧,基线把主力服
      //   钉在越南1(首帧 26s/卡顿 154s 实测),遂授权接管。回滚 = 改回 "shadow"。
      // 🔀 type 写 url-test + lumex-type: media-balance,让本文件同时可给标准 mihomo(Mihomo Party)用:
      //   标准内核不认识 lumex-type、按 url-test 运行;LumexCore 按 media-balance 构造,media-* 照常生效。
      //   ⚠️ 依赖 LumexCore 支持 lumex-type 的版本;旧内核会静默退化成 url-test。回滚 = type 改回 "media-balance"。
      "type": "url-test",
      "lumex-type": "media-balance",
      "tolerance": 100, // 仅标准 mihomo 走 url-test 时生效;media-balance 不读该字段
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/Emby.png",
      "use": ["组合机场"], // 引入代理集
      "empty-fallback": "REJECT", // V4.64:代理集为空时拒绝，不回落直连(内核默认回落直连，流量会从家里 IP 直接出去)
      "filter": "^(?!.*(俄罗斯|Russia|🇷🇺|(?<![A-Za-z])RU(?![A-Za-z])|朝鲜|北韩|North ?Korea|🇰🇵|(?<![A-Za-z])KP(?![A-Za-z])|古巴|Cuba|🇨🇺|(?<![A-Za-z])CU(?![A-Za-z])|日本|Japan|🇯🇵|(?<![A-Za-z])JP(?![A-Za-z]))).*", // 额外排除日本节点
      // 不用自建台湾(VPS 每月 1TB):本组按站点哈希分配出口，分到自建的站点会长期走 VPS,视频几天就能吃光流量。
      //   V4.27 起按用户要求放行自建洛杉矶(每月 1000GB,24 日重置;1080p 约 2.25GB/小时，约 440 小时)。只放直连 Reality:
      //   本组只用组合机场，裸 SS 已在代理集排除，中转不进本组。
      // V4.34 起排除倍率高于 2 的节点(2 倍本身保留)。倍率数字 N:整数部分 ≥3,或 2.x 且小数里有非零位(2.5、2.05;2.00 不算)。
      //   写法:×N / xN(x 前不能是字母，不误伤 Navenix)、N x / N倍(N 前不能紧挨数字或小数点，不误伤 TW05 2.00x、0.10x)、倍率:N。
      "exclude-filter": "^自建·(?!洛杉矶·)|(?:×|(?<![A-Za-z])[xX])\\s*(?:(?:[3-9]|[1-9]\\d+)(?:\\.\\d+)?|2\\.\\d*[1-9]\\d*)(?!\\d)|(?<![\\d.])(?:(?:[3-9]|[1-9]\\d+)(?:\\.\\d+)?|2\\.\\d*[1-9]\\d*)\\s*(?:[xX×](?![A-Za-z])|倍)|倍率\\s*[:：]?\\s*(?:(?:[3-9]|[1-9]\\d+)(?:\\.\\d+)?|2\\.\\d*[1-9]\\d*)(?!\\d)",
      "url": "https://www.gstatic.com/generate_204", // 组内节点存活检查（media-balance 不支持多 URL 加权）
      "interval": 600, // 🎯 非关键业务：降低检测频率，减少不必要的连接
      "lazy": true, // 🎯 非关键业务：延迟测速，进一步节省开销
      "media-mode": "active", // off / shadow / canary / active；2026-07-12 起 active 接管
      "media-session-ttl-sec": 1800, // 空闲超时；播放活动自动续期，长片不会中途换出口
      "media-max-retrans-sample-rate": 0.05, // 门禁：重传采样率上限
      "media-load-bias": 1.0, // 活跃流降权指数（0-4，越大越均衡）
      "media-active-stream-min-age-sec": 10, // 连接存活≥10s 才计为活跃媒体流
      "media-racing-ms": 250, // 主节点 250ms 未建连时竞速 standby；0 禁用
      "media-qoe-future-primary": true // 缓存告急时把该会话"下一条"媒体连接预热到 standby；绝不关闭当前连接
    },
    {
      "name": "Gemini",
      "type": "url-test",
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/Google.png",
      "use": SHARDX_USE.slice(), // V4.91:合并 ShardX.js，仅用六条 ShardX 中转，不跨国回退
      "filter": SHARDX_FILTER,
      "empty-fallback": "REJECT", // 白名单滤空时显式失败，不回落直连（见文件头 Fix 说明）
      "timeout": 15000, // V4.83:组级时限包含通过跳板建连和读取服务判据正文的时间
      "url": "https://www.gstatic.com/generate_204", // 标准 Lumex 兼容字段（V4.84：避免 6 路中转高频无 Cookie 整页 GET 把出口刷进 Google /sorry/）
      // 🚀 多 URL 健康检查配置(RFC-027 C1 / RFC-028 §13.2 第 3 项,V4.84 改)
      //   1. www.gstatic.com/generate_204(主判据,期望 204)— 每轮健康检查测 Google 前端链路可达与 RTT，零反爬风险。
      //   2. gemini.google.com/(解锁判据,带 expected-body,V4.37)— Google 自己判定的出口国家:首页里的三字母码
      //      `,2,1,200,"TWN"`。中国、香港、澳门不符;被 302 到 www.google.com/sorry(Google 要人机验证)也不符。
      //      按同出口指纹去重每 30 分钟仅测 1 次(不符时退避 5~60 分钟),不再被 6 路全量健康检查高频叠打。
      //      一次约 140 KB(gzip,解压后约 880 KB,码在 776 KB 处)。依赖 LumexCore 46110ae8+(旧内核只读正文前 4 KB,读不到)。
      //      不用 Cloudflare trace:11-09 实测它抓不到 Google 判中国的星链等节点，还把 Google 判台湾的 Navenix 台湾节点当成香港。
      //      ⚠ 严格模式没有「全部失败就暂停」的保护:Google 改版去掉这个码，本组(Google 搜索、YouTube、Gemini)会全部被拒绝，
      //      日志 [SecondaryGate] 组进入拒绝状态 observed 里没有 google-country=。应急:删掉下一行 on-mismatch 后更新覆写。
      //   3. gemini.google.com/app(只保留地址,url-test 回退模式加权用)。
      "urls": [
        {
          "url": "https://www.gstatic.com/generate_204",
          "weight": 0.5,
          "expected-status": "204"
        },
        {
          "url": "https://gemini.google.com/",
          "weight": 0.2,
          "expected-status": "200",
          // Google 判中国/港澳、不支持的国家或要人机验证 → 不符。后七个(伊朗、俄罗斯、白俄罗斯、古巴、朝鲜、叙利亚、阿富汗)
          //   V4.77 加:不在官方支持名单里(support.google.com/gemini/answer/13575153,12-26 核对)。
          "expected-body": ",2,1,200,\"(?!CHN|HKG|MAC|IRN|RUS|BLR|CUB|PRK|SYR|AFG)[A-Z]{3}\"",
          // RFC-028 严格判据:不符的节点不得承载流量，换到已证明符合的节点，没有就拒绝连接(手动固定的节点放行)。
          "on-mismatch": "reject",
          // V4.98:通过后每 2 小时复查一次(有效期 6 小时),被 Google 302 /sorry/ 后退避上限 2 小时(不再按 15 分钟催测续期风控)。
          "recheck-interval": 7200,
          "mismatch-backoff": 7200
        },
        {
          "url": "https://gemini.google.com/app",
          "weight": 0.3,
          "expected-status": "200/301/302"
        }
      ],
      "exit-info": exitInfo(), // V4.76:出口是机房还是家宽、风险分多少(见 exitInfo 的说明)
      // V4.78(用户要求,RFC-028 §21.3):风险分低的优先。从 0~100 的选路得分里扣 20 × 风险分 / 100,没有分数(IPv6 出口等)按 50 分算;
      //   相差 25 分约抵 5 分得分,相当于延迟差 300 毫秒左右。只影响先用谁:Google 放不放行仍只看上面的判据。旧内核不认识,忽略。
      "exit-info-risk-weight": 20,
      "interval": 300, // 🎯 AI 核心业务：5 分钟周期保证即时性
      "tolerance": 60, // 🎯 敏感但稳定：60ms 应对实际网络条件
      "adaptive-cooldown-sec": 300, // V4.80:提高 url-test 回退模式冷却至 5 分钟，减少跨国切换(协调器路径由内核 10m 驻留控制)
      "adaptive-stage-cooldown-sec": 600,
      "switch-cost-base": 8.0, // V4.80:提高 url-test 回退模式基础切换成本，抑制轻微抖动切点
      "lazy": false // 🎯 关键业务：保持即时检测
    },
    {
      "name": "Claude",
      "strict-gate-on-pin": true,
      "strict-gate-per-node": true,
      "strict-gate-close-on-mismatch": true,
      "type": "url-test",
      "icon": "https://www.google.com/s2/favicons?domain=claude.ai&sz=128",
      // V4.91:合并 ShardX.js，仅用六条 ShardX 美国宾州中转(65.86.231.62)，不做跨国回退，防止美↔台跳 IP。
      "use": SHARDX_USE.slice(),
      "filter": SHARDX_FILTER,
      "empty-fallback": "REJECT", // 白名单滤空时显式失败，不回落直连（见文件头 Fix 说明）
      "timeout": 15000, // V4.83:组级时限包含通过跳板建连和读取服务判据正文的时间
      "url": "https://api.anthropic.com", // 标准 Lumex 兼容字段
      // 第 1 条是主判据(每轮健康检查都测，只看可达)；第 3 条带 expected-body，是解锁判据(RFC-027 R1)，
      //   只在换节点前与在位者复查时测。GUI「解锁判据生效」关闭时只记账，打开后不符的节点不会被换上、在位者明显不符时救援。
      "urls": [
        {
          "url": "https://api.anthropic.com",
          "weight": 0.6,
          // 2026-10-15 实测:根路径恒返回 404(API 只在 /v1/* 下),原清单让正常节点全判失败
          "expected-status": "200/301/302/307/308/404"
        },
        {
          "url": "https://claude.ai",
          "weight": 0.2,
          // 2026-10-15 实测:非浏览器请求被 Cloudflare 挑战页拦为 403,原清单让正常节点全判失败
          "expected-status": "200/301/302/307/308/403"
        },
        {
          // 只接受配置指定的 ShardX 美国出口。claude.ai 就在 Cloudflare 后面，trace 的 loc 是 Cloudflare
          //   按访问者 IP 判定的国家——也就是 Claude 那一侧看到的地区(数据中心位置是 colo 字段，不看)。
          //   切换中转时继续验证实际落地 IP 和国家。
          "url": "https://claude.ai/cdn-cgi/trace",
          "recheck-interval": 300,
          "weight": 0.2,
          "expected-status": "200",
          "expected-body": "(?m)^ip=65[.]86[.]231[.]62\\r?$[\\s\\S]*?^loc=US\\r?$", // V4.91:锁定 ShardX 独享出口 IP 且 loc=US
          // RFC-028 严格判据:不符的节点不得承载流量，固定节点也须通过本组全部严格判据。
          //   GUI「解锁判据生效」关闭时只记账。需要支持 on-mismatch 的 LumexCore;老内核与标准 mihomo 忽略本字段。
          //   必须排在家宽判据前面:都通过时观测值取第一条,界面徽章显示实际出口地区。
          "on-mismatch": "reject",
          // V4.57 取值(RFC-028 §17):观测值写成「colo=TPE ip=… loc=TW」,风险或家宽不符时地区照样接在后面,徽章仍显示地区。
          "observe": {
            "colo": "(?m)^colo=([A-Z]+)$",
            "ip": "(?m)^ip=(\\S+)$",
            "loc": "(?m)^loc=([A-Z]{2})$"
          }
        },
        {
          // V4.56 家宽判据(RFC-028 §16,严格):只有家宽出口能承载流量;没有合格的家宽时由兜底节点(台北2)承载,台北2 也不行才拒绝。
          //   ipapi.is:不是机房 / VPN / 代理 / 滥用者,且公司类型是运营商(isp)。12-03 实测 HiNet 动态家宽全部 isp,
          //   台北2(ByteVirt)与 Matcha 03/04(AWS)判机房。用分区服务器 sg.ipapi.is:api.ipapi.is 对机场共享出口在防火墙层封 IP。
          //   密钥只在 GUI「Collector / Adaptive → 内生画像 → 解锁判据密钥 · ipapi.is」里填,本仓库公开,只写占位 {secret:ipapi};
          //   没填时这个数据源算测不了,直接查备用。
          //   403 / 429 算「数据源测不了」不算不符:429(额度用完)整个数据源停到 UTC 零点,403(这个出口被封)只停这个出口 24 小时。
          "url": "https://sg.ipapi.is/?key={secret:ipapi}",
          "weight": 0.2,
          "expected-status": "200",
          "unavailable-status": "403/429",
          // V4.91:出口 65.86.231.62 是 Claude 机房判据的唯一例外；仍要求 ISP、非 VPN、非代理、无滥用及下方个位数风险分。
          "expected-body": "^(?=[\\s\\S]*\"ip\":\\s*\"65[.]86[.]231[.]62\")(?=[\\s\\S]*\"is_vpn\":\\s*false)(?=[\\s\\S]*\"is_proxy\":\\s*false)(?=[\\s\\S]*\"is_abuser\":\\s*false)(?=[\\s\\S]*\"company\":\\s*\\{[^{}]*\"type\":\\s*\"isp\")",
          "on-mismatch": "reject",
          // V4.57 取值:公司类型(isp / hosting / business …),徽章显示「家宽 / 机房 / 企业」。
          // V4.59 另取 is_datacenter:台北2、AWS 判机房,公司类型却是 business,徽章以机房标记为准显示「机房」。
          "observe": {
            "datacenter": "\"is_datacenter\":\\s*(true|false)",
            "type": "\"company\":\\s*\\{[^{}]*?\"type\":\\s*\"([a-z]+)\""
          },
          // 备用数据源:ipapi.is 测不了时改查。isResidential 实为「IP 属于运营商」。风险分 V4.57 起交给下一条风险判据。
          "backup": {
            "url": "https://my.ippure.com/v1/info",
            "expected-status": "200",
            "unavailable-status": "403/429",
            "expected-body": "\"isResidential\":\\s*true",
            "observe": {
              "residential": "\"isResidential\":\\s*(true|false)",
              "risk": "\"fraudScore\":\\s*(\\d+)"
            }
          }
        },
        {
          // V4.57 风险判据(RFC-028 §17,严格):ippure 按单个 IP 给的风险分 < 10 才算通过(用户定;V4.57 是 < 10,V4.58 改 15,
          //   V4.60 改回 10)。12-04 上午实测 Matcha 01/02 8/5、多宝住宅1/2 3/9、悦·台湾2 12、悦·台湾家宽2💎 10,台北2 40,AWS 49/57;
          //   11 点再测悦·台湾2 变成 3(动态家宽换了 IP)。分数在 10 上下的家宽会时进时出。ippure 对没有记录的 IP 按网段推断(官方 FAQ)。
          //   V4.61(用户要求)没有风险分不放行:回应里没有 fraudScore(ippure 对部分机房不给)算不符;ippure 查不了
          //   (连不上、超时、403 / 429、暂停中)这条判据「证明不了」,节点不用。家宽全都证明不了时由兜底节点台北2 承载
          //   (内核用例 TestStrictGateSourceOutageFallsBackToFallbackNode),有家宽重新测出通过就换回。
          //   兜底节点同家宽判据:台北2 自己 40 分或查不了,照样兜底。网址与家宽判据的备用相同:同一次测量里内核只请求一次。
          "url": "https://my.ippure.com/v1/info",
          "weight": 0.2,
          "expected-status": "200",
          "unavailable-status": "403/429",
          // 必须有 0~9 的 fraudScore 才通过(两位数及以上、没有分数都不符)。
          "expected-body": "\"fraudScore\":\\s*[0-9](?![0-9])",
          "on-mismatch": "reject",
          "observe": { "risk": "\"fraudScore\":\\s*(\\d+)" }
        }
      ],
      "interval": 300,
      "tolerance": 60,
      "adaptive-cooldown-sec": 60,
      "adaptive-stage-cooldown-sec": 300,
      "lazy": false
      // 🔬 RFC-022 canary 已回退（2026-08-09）：开启周期 scoped 健康检查后本组合格候选
      //   从 25 掉到 2/94，实际可用性有风险。not-fresh 确实降为 0（调度器工作正常），
      //   但暴露出更底层的问题：同一节点在三个 scoped 层级
      //   （plain / #scope=group / #scope=group&provider）上的 alive 互相矛盾，
      //   而 candidateProbeState 按时间取最新，判定随刷新顺序漂移；周期化只是加剧了漂移。
      //   查清该问题前不要重开 "scoped-health-check": true。
    },
    // —— 跳板组：只当前置跳板，不承载业务流量(规则不指向它们)，图标统一 RELAY_ICON。地区跳板组在本数组之后按地区表插到这里 ——
    {
      // 新台北机(ByteVirt,2026-10-21)当跳板：上方「Matcha台湾家宽经台北2」「台湾家宽经台北2」两个代理集的(V4.52 前还有「自建台北1SS经台北2」)
      //   override.dialer-proxy 指向本组(改名时同步)。家里到它 68ms,它到旧机 0.6ms、到台湾家宽2 A 入口 39ms。
      //   成员是它自己的 Reality / HY2(Sub-Store「自建：台湾」),score-based 挑延迟低的;晚高峰家里到台湾的 UDP 常整段不通
      //   (10-21 23:00 两台的 HY2 和机场台湾家宽1 同时全失败)，这时 HY2 测不通，自动用 Reality。
      //   测速打 gstatic:新机就在台北，到 gstatic 通基本等于它本身可用;不打旧机的 /generate_204,免得旧机挂了连带台湾家宽也不能用。
      //   为空(订阅改名把成员全滤掉)时必须 REJECT:回落直连会让旧机的 SS2022 从家里直接过墙，全加密流量会被识别。
      "name": "跳板·台北2",
      "type": "fallback",
      "icon": RELAY_ICON,
      "use": ["组合机场"],
      "filter": "^自建·台北2·(Reality|HY2)$",
      "score-based": true,
      "url": "https://www.gstatic.com/generate_204",
      "expected-status": "204",
      "interval": 120,
      "lazy": false,
      "empty-fallback": "REJECT"
    },
    // V4.50:Cursor 组已删除,Cursor 流量走下面的 ChatGPT 组(见文件头)。
    {
      "name": "ChatGPT",
      "type": "url-test",
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/OpenAI.png",
      // V4.91:合并 ShardX.js，仅用六条 ShardX 美国宾州中转，不做跨国回退。
      "use": SHARDX_USE.slice(),
      "filter": SHARDX_FILTER,
      "empty-fallback": "REJECT", // 白名单滤空时显式失败，不回落直连（见文件头 Fix 说明）
      "timeout": 15000, // V4.83:组级时限包含通过跳板建连和读取服务判据正文的时间
      "url": "https://chatgpt.com/api/auth/session", // 标准 Lumex 兼容字段(同下方第 1 条)
      "urls": [
        {
          // V4.63 原为 chatgpt.com 首页:健康检查读完整页,12-05 实测每次约 150 KB,成员扩到 48 个后估计每天多约 3 GB(中转在跳板、
          //   落地两家机场各算一次)。改测网页版加载时自己会请求的会话接口:未登录回 200「{}」(2 字节),不走 Cloudflare 缓存
          //   (cf-cache-status: DYNAMIC),同一站点、到 OpenAI 的服务。robots.txt 也小(1.4 KB),但可缓存一小时,未必到 OpenAI。
          "url": "https://chatgpt.com/api/auth/session",
          "weight": 0.7,
          // 2026-10-16 实测:健康检查发 HEAD,Cloudflare 对 HEAD 一律回 403(浏览器 GET 才是 200),原清单让正常节点
          // 全判失败。加 403 后该判据只表示「可达」(Cloudflare 挑战页也说明到了站点),地区判据见第 3 条(RFC-027 C1)
          "expected-status": "200/301/302/307/308/403"
        },
        {
          "url": "https://api.openai.com",
          "weight": 0.3,
          // 2026-10-16 实测:根路径 HEAD 返回 421,无鉴权的 API 路径返回 401(RFC-027 C1)
          "expected-status": "200/301/302/307/308/401/421"
        },
        {
          // V4.39 出口地区判据(用户要求每个 AI 组按该服务自己的判定):chatgpt.com 在 Cloudflare 后面，OpenAI 看到的国家就是
          //   这里 trace 的 loc(11-10 经本组实测 chatgpt.com 与 api.openai.com 都是 loc=TW、colo=TPE)。不用 Google 的判定:
          //   11-09 实测两家对 13% 的节点判得不同。本组只收台湾出口(TW_AI_FILTER),所以要求 TW,同 Claude 组。
          "url": "https://chatgpt.com/cdn-cgi/trace",
          "weight": 0.2,
          "expected-status": "200",
          "expected-body": "(?m)^loc=US$", // V4.91:ShardX 美国出口，不在美国 → 不符
          // RFC-028 严格判据(同 Claude 组):不符的节点不得承载流量，换到已证明符合的节点，没有就拒绝连接(手动固定的节点放行)。
          "on-mismatch": "reject",
          // V4.77 取值(同 Claude 组):下一条不符时地区照样接在后面,徽章仍显示地区。
          "observe": {
            "colo": "(?m)^colo=([A-Z]+)$",
            "ip": "(?m)^ip=(\\S+)$",
            "loc": "(?m)^loc=([A-Z]{2})$"
          }
        },
        {
          // V4.77 低风险家宽(RFC-028 §21,严格):ippure 判为运营商 IP 且风险分 0~9 才通过,没有分数也算不符;
          //   没有合格的家宽、或 ippure 查不了时由台北2 兜底,有家宽重新测出通过就换回。门槛改动时与 Claude 组的风险判据一起改。
          //   不像 Claude 组那样先问 ipapi.is:它每天 1000 次的额度由电脑和路由器共用,再加一组同样频率的就超了。
          "url": "https://my.ippure.com/v1/info",
          "weight": 0.2,
          "expected-status": "200",
          "unavailable-status": "403/429",
          "expected-body": "^(?=[\\s\\S]*\"isResidential\":\\s*true)(?=[\\s\\S]*\"fraudScore\":\\s*[0-9](?![0-9]))",
          "on-mismatch": "reject",
          "observe": {
            "residential": "\"isResidential\":\\s*(true|false)",
            "risk": "\"fraudScore\":\\s*(\\d+)"
          }
        }
      ],
      "exit-info": exitInfo(), // V4.76:只供界面显示;V4.77 起风险分由上面的判据测到,这里只补机房与公司类型
      "interval": 300, // 🎯 AI 核心业务
      "tolerance": 60,
      "adaptive-cooldown-sec": 60, // 🔥 AI 关键组
      "adaptive-stage-cooldown-sec": 300,
      "lazy": false // 🎯 关键业务：保持即时检测
    },
    {
      "name": "Muse",
      "type": "url-test",
      "icon": "https://www.google.com/s2/favicons?domain=muse.ai&sz=128",
      "use": SHARDX_USE.slice(), // V4.91:合并 ShardX.js，仅用六条 ShardX 美国宾州中转
      "filter": SHARDX_FILTER,
      "empty-fallback": "REJECT", // 白名单滤空时显式失败，不回落直连（见文件头 Fix 说明）
      "timeout": 15000, // V4.83:组级时限包含通过跳板建连和读取服务判据正文的时间
      "url": "https://muse.ai", // 标准 Lumex 兼容字段
      // 第 1 条是主判据(每轮健康检查都测，只看可达)；第 3 条带 expected-body，是解锁判据，只在换节点前与在位者复查时测(同 Claude 组)。
      "urls": [
        {
          "url": "https://muse.ai",
          "weight": 0.6,
          "expected-status": "200/301/302/307/308" // 2026-11-01 实测 HEAD 200
        },
        {
          "url": "https://agent.meta.ai", // 网页版登录中转(SSO broker)
          "weight": 0.2,
          "expected-status": "200/301/302/307/308" // 2026-11-01 实测 HEAD 302
        },
        {
          // 出口必须在 Meta 眼里是美国(V4.40,用户要求按服务自己的判定):Instagram 首页匿名 HTML 里的
          //   `"PolarisSiteData",[],{"country_code":"US"`,约 177 KB 处(整页约 500 KB,需 LumexCore 46110ae8+ 读完整正文)。
          //   11-10 实测 Muse 组 23 个节点:Meta 判美国只有 4 个(微斯 US-01/02、星链拉斯维加斯02、自建洛杉矶),判中国 14、
          //   俄罗斯 2、赞比亚 2,这 18 个 Cloudflare 全判美国——原先用 www.cloudflare.com trace 的判据全放行了。
          //   用首页不用登录页:登录页按请求次数限频(几次后一直 429),首页同一 IP 5 分钟 9 次都正常。不跟随跳转,被 302 也算不符。
          //   注意:11-01 查过,Meta 判美国时 Muse 也拦过人,出口在美国只是必要条件。工具 Tools/Google地区判定实测.cjs(GSIG_KEYS=cf,ig)。
          "url": "https://www.instagram.com/",
          "weight": 0.2,
          "expected-status": "200",
          "expected-body": "\"PolarisSiteData\",\\[\\],\\{\"country_code\":\"US\"", // Meta 判的不是美国 → 不符
          // RFC-028 严格判据(同 Claude 组):不符的节点不得承载流量，没有符合的就拒绝连接(手动固定的节点放行)。
          //   GUI「解锁判据生效」关闭时只记账。需要支持 on-mismatch 的 LumexCore;老内核与标准 mihomo 忽略本字段。
          //   必须配 LumexCore 6a31fab0+(探测走 h2):更早的内核用 http/1.1 请求,Instagram 一律 302 到登录页,Muse 会整组被拒(V4.41 的教训)。
          //   严格模式没有「全失败就暂停」的保护:Meta 不再把任何节点判成美国时,Muse 连同 facebook/instagram 都会连不上;
          //   应急:删掉下一行后更新覆写。
          "on-mismatch": "reject"
        }
      ],
      "exit-info": exitInfo(), // V4.76:只供界面显示(见 exitInfo 的说明)
      "interval": 300,
      "tolerance": 60,
      "adaptive-cooldown-sec": 60, // 🔥 AI 关键组
      "adaptive-stage-cooldown-sec": 300,
      "lazy": false
    },
    {
      "name": "Telegram",
      "type": "url-test",
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/Telegram.png",
      "use": ["组合机场"], // V5.07:Telegram 只用一跳组合机场(对齐手机端)，解绑 15 组历史二跳中转，消除晚高峰跳板探针风暴
      "empty-fallback": "REJECT", // V4.64:代理集为空时拒绝，不回落直连(内核默认回落直连，流量会从家里 IP 直接出去)
      "filter": "^(?!.*(俄罗斯|Russia|RU)).*",
      // 排除立陶宛防止假延迟？扁平化测速会自动剔除假延迟节点，故不再强制正则排除，靠测速说话
      "url": "https://api.telegram.org", // 标准 Lumex 兼容字段
      "urls": [
        {
          "url": "https://api.telegram.org",
          "weight": 0.6,
          "expected-status": "200/301/302/307/308"
        },
        {
          "url": "https://web.telegram.org",
          "weight": 0.4,
          "expected-status": "200/301/302/307/308"
        }
      ],
      "interval": 600, // 🎯 通讯工具：降低频率
      "tolerance": 80,
      "lazy": true // 🎯 非实时性业务：延迟测速
    },

    // 手动选择区
    {
      "name": "国内",
      "type": "select",
      "icon": "https://cdn.jsdelivr.net/gh/Orz-3/mini@master/Color/CN.png",
      "proxies": ["DIRECT", "自动选择"]
    },

    // 专用组:只被一条规则指向
    {
      // V4.49(用户要求):悦通订阅(sso.yuetoto.com,「悦通」「悦通备」两个订阅都在这)固定从台北2 出去拉。
      //   Sub-Store 是 Node.js 版,订阅只能填代理地址(7890),出口原来跟着 MATCH,自动选择 每次都变;下方规则把这个域名交给本组。
      //   成员:台北2 直连 Reality + 经各地区跳板的「中转·<地区>-自建·台北2·SS」,出口都是台北2 本机,
      //   score-based 在通的里挑延迟低的(11-19 直连 1157ms、经台湾/香港 110~121ms),换路径不换 IP。
      //   不收「中转·台北2-…」(拿台北2 当跳板,出口在别处)、裸「自建·台北2·SS」(SS2022 会从家里直接过墙)、
      //   悦通自己的节点(拉取失败一次悦通节点就从组合机场掉出去,组空了下次也拉不回来)。
      //   use 从中转表取,台北2 落地注释掉时这里跟着少,不会引用不存在的代理集。全不通时拒绝、不回落直连(用途就是出口 IP 不变)。
      // V4.51 起 Sub-Store 的所有请求都经「订阅入口」进本组(见 listeners),不再只是悦通。
      "name": "订阅拉取",
      "type": "fallback",
      "use": ["组合机场"].concat(RELAYS.filter(function(r) { return r[1] === "^自建·台北2·SS$"; }).map(function(r) { return r[0]; })),
      "filter": "^(自建·台北2·Reality|中转·[^·-]+-自建·台北2·SS)$",
      "score-based": true,
      "url": "https://www.gstatic.com/generate_204",
      "expected-status": "204",
      "interval": 120,
      "lazy": false,
      "empty-fallback": "REJECT"
    },
    {
      // V4.68(用户要求):全局模式手动挑,哪条规则都不指向它。成员见文件头 V4.68;为空时拒绝,不回落直连。
      "name": "地区一致",
      "type": "select",
      "use": ["组合机场"],
      "filter": "^(悦·🇺🇸美国(2|AI解锁2💎|专属2💎|家宽2💎)|Matcha·🇺🇸美国US 0[1-4]|Matcha·🇹🇼台湾TW 0[34]|自建·(台北2|洛杉矶)·Reality)$",
      "empty-fallback": "REJECT"
    }
    // V4.35 删除 Google 组、V4.36 删除 YouTube 组(用户要求):Google、Gemini、YouTube 合并到 Gemini 组，同一个 Google 账号走同一出口。
  ];

  // 地区跳板组插在 跳板·台北2 之前,界面上跳板组排在一起。
  const jumpInsertAt = config["proxy-groups"].map(function(group) { return group.name; }).indexOf("跳板·台北2");
  Array.prototype.splice.apply(config["proxy-groups"], [jumpInsertAt, 0].concat(JUMP_GROUPS));

  // V4.51(用户要求):Sub-Store 拉订阅的专用入口。Sub-Store「默认代理/策略」= http://127.0.0.1:7894,各订阅自己的代理留空,
  //   所有机场(含以后新加的)都从这里进来,由下方规则 IN-NAME,订阅入口,订阅拉取 交给「订阅拉取」(出口台北2)。
  //   不写 proxy 字段:它会跳过全部规则,本地订阅「自建：台湾」(127.0.0.1:38324)会被送去台北2 而失败;
  //   走规则时回环地址先命中 IP-CIDR,127.0.0.0/8,DIRECT。只监听本机。
  //   Sub-Store 的 Gist 同步、覆写文件下载、流量查询也用默认代理,同样从台北2 出去。
  config["listeners"] = (Array.isArray(config["listeners"]) ? config["listeners"] : []).filter(function(l) {
    return l && l.name !== "订阅入口";
  }).concat([{
    "name": "订阅入口",
    "type": "http",
    "listen": "127.0.0.1",
    "port": 7894
  }]);

  config["rules"] = [
    // 🔴 层级 0：BoundaryAI 内网域名直连(放在最前，优先于一切规则；hosts 见上方 2.1)
    "DOMAIN-SUFFIX,boundaryai.com,DIRECT",
    "DOMAIN-SUFFIX,boundaryai.cn,DIRECT",

    // ==========================================
    // 🔴 层级 1：最高优先级 - 本地与局域网 IP 直连
    // 作用: 防止局域网设备(NAS/打印机)和网关流量被代理劫持，避免内网死循环
    // ==========================================
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,224.0.0.0/4,DIRECT,no-resolve", // 优化：组播地址直连
    "IP-CIDR,255.255.255.255/32,DIRECT,no-resolve", // 优化：广播地址直连
    "GEOIP,PRIVATE,DIRECT,no-resolve",

    // 📥 V4.51:从「订阅入口」进来的(Sub-Store 拉订阅、同步 Gist)一律走订阅拉取。必须在上面的回环 / 局域网直连之后:
    //   本地订阅「自建：台湾」是 127.0.0.1:38324,要直连;也必须在 yfjc.xyz 直连等域名规则之前,否则一分会从家里拉。
    "IN-NAME,订阅入口,订阅拉取",

    // 🍎 V4.95:Apple 整段 IPv4 直连(APNs 5223 推送 / FaceTime STUN / 纯 IP 连接)，对齐手机配置;
    //   排在 QUIC 拦截、浏览器 WebRTC 与路由器 STUN 规则之前，防止家里苹果设备连路由器时漂到代理。
    "IP-CIDR,17.0.0.0/8,DIRECT,no-resolve",

    // ==========================================
    // 🟠 层级 2：绝对特权区 - 专有业务与内网域名强制分流
    // 作用: 抢在接下来的所有泛规则和重定向之前，让 Emby 此类特定需求分配好去向
    // ==========================================
    // 🎬 Emby 影音服务器分流 (要求剔除日本节点，故分走专有 EMBY 组)
    "DOMAIN,tv.ash.yt,EMBY", // AshEmby
    "DOMAIN,ask.ash.yt,EMBY", // Ask AshS
    "DOMAIN,emby.bangumi.ca,EMBY", // Nyamedia:公益
    "DOMAIN,1.eoos.lol,EMBY", // eoos
    "DOMAIN,v1.uhdnow.com,EMBY", // UHD
    "DOMAIN,emby-cm.hohai.eu.org,EMBY", // honhai:公费
    "DOMAIN,emby-npo.hohai.eu.org,EMBY", // hohai:公益
    "DOMAIN,us01.doudou.pet,EMBY", // Ryan:公益
    "DOMAIN-SUFFIX,startspoint.com,EMBY", // 起点公费A
    "DOMAIN-SUFFIX,mobaiemby.site,EMBY", // 墨云阁:公益30天保号
    "DOMAIN-SUFFIX,yue.to,EMBY", // 悦:stream.yue.to
    "DOMAIN-SUFFIX,28.al,EMBY", // 起点:公益2-30天保号

    // 📥 悦通订阅固定从台北2 拉(V4.49,见「订阅拉取」组)。V4.51 起 Sub-Store 走上方 IN-NAME,这条管其他来源(如 7890、浏览器)
    "DOMAIN,sso.yuetoto.com,订阅拉取",

    // 🏠 内网域名直连兜底保障
    "DOMAIN-SUFFIX,lan,DIRECT",
    "DOMAIN-SUFFIX,local,DIRECT",
    "DOMAIN-SUFFIX,home.arpa,DIRECT",
    "DOMAIN-SUFFIX,yfjc.xyz,DIRECT",

    // EMBY 直连服 (专门摘出，不走上面代理的)
    "DOMAIN-SUFFIX,xmsl.org,DIRECT", // 1111:公费
    "DOMAIN-SUFFIX,1huanlesap02.top,DIRECT", // 起点:Pro

    // 🛠️ Autodesk Fusion 360 云端心跳直连
    // Fusion 是云原生软件,许可核销/云文档同步/实时推送每分钟几十次 HTTPS 心跳,
    // 而它把所有 TLS 层失败(握手无响应、超时、连接中断)统一渲染成"服务器验证警告:
    // 无法验证安全证书",且"仍然信任"不落盘 —— 失败一次弹一次,所以体感极其频繁。
    // 2026-08-22 实测 api.aps.usa.autodesk.com,8s 门限各 20 次:
    //   自动选择(悦·🇭🇰香港2) 16/20 通过 avg 242ms;DIRECT 19/20 通过 avg 336ms
    // 代理路径慢的少但失败率高 4 倍。api.aps / accounts / *.prd.fusionapi / ase 直连均 200-420ms 稳定。
    // 例外:www.autodesk.com(纯官网)直连 ~950ms 且会超时,单独留在代理侧。
    "DOMAIN,www.autodesk.com,自动选择",
    "DOMAIN-SUFFIX,autodesk.com,DIRECT",
    "DOMAIN-SUFFIX,autodesk.io,DIRECT",
    "DOMAIN-SUFFIX,autodesk360.com,DIRECT",

    // 🎬 LumexEmby 播放器进程兜底:公益源常把播放 302 到未知媒体 CDN 域(如 media.asubaka.de),
    // 逐域维护规则跟不上;按进程把播放器的其余流量(拉流/图片/字幕)全部收进 EMBY 组,
    // media-balance 才能看到真实视频吞吐。直连服域名规则在上方,优先级不受影响。
    "PROCESS-NAME,LumexEmby.exe,EMBY",

    // 🖥️ 网易 UU 远程全部直连(V4.23):电脑连电脑走 UDP 串流 / 打洞，被下方「UDP 443 拒绝」和代理节点截走后
    // 一连上就掉线(手机连不受影响)。主控、被控、服务、守护四个进程都要放，被控端靠 GameViewerServer.exe 收发画面。
    "PROCESS-NAME,GameViewer.exe,DIRECT",
    "PROCESS-NAME,GameViewerServer.exe,DIRECT",
    "PROCESS-NAME,GameViewerService.exe,DIRECT",
    "PROCESS-NAME,GameViewerHealthd.exe,DIRECT",

    // ==========================================
    // 🟡 层级 3：系统底层修正与协议拦截
    // 作用: 修复 Windows 系统连通性状态，并强制拦截 UDP(QUIC) 以挽救测速和流媒体稳定性
    // ==========================================
    "DOMAIN,ipv6.msftconnecttest.com,REJECT",
    "DOMAIN,ipv6.msftncsi.com,REJECT",
    "DOMAIN-SUFFIX,msftconnecttest.com,DIRECT",
    "DOMAIN-SUFFIX,msftncsi.com,DIRECT",

    // 🛡️ 强制阻断 QUIC (UDP 443 / 8443) 与 DoT/DoQ (TCP/UDP 853)
    // 1. QUIC 回退 TCP 提升代理稳定性;
    // 2. V5.04(P0-06):阻断 853 端口防止系统私人 DNS / 应用直连 DoT/DoQ 绕过 FakeIP、域名分流与 protected-rules。
    "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT",
    "AND,((NETWORK,UDP),(DST-PORT,8443)),REJECT",
    "DST-PORT,853,REJECT",

    // Meta Muse / Meta 语音与 WebRTC UDP(V4.86/V4.88/V4.89):排在浏览器全局 WebRTC UDP 与路由器 STUN 规则之前，
    // 防止浏览器里 voice.museai.com、Messenger/Facebook 语音等非 443 UDP 流量被抢占到「自动选择」(UDP 443 仍由上方 QUIC 规则拦截)。
    "AND,((NETWORK,UDP),(OR,((DOMAIN-SUFFIX,muse.ai),(DOMAIN-SUFFIX,museai.com),(DOMAIN-SUFFIX,meta.ai),(DOMAIN-SUFFIX,meta.com),(DOMAIN-SUFFIX,metaaivm.com),(DOMAIN-SUFFIX,fbcdn.net),(DOMAIN-SUFFIX,facebook.com),(DOMAIN-SUFFIX,facebook.net),(DOMAIN-SUFFIX,fb.com),(DOMAIN-SUFFIX,fb.me),(DOMAIN-SUFFIX,fb.gg),(DOMAIN-SUFFIX,messenger.com),(DOMAIN-SUFFIX,m.me),(DOMAIN-SUFFIX,instagram.com),(DOMAIN-SUFFIX,threads.net),(DOMAIN-SUFFIX,threads.com),(DOMAIN-SUFFIX,oculus.com),(DOMAIN-SUFFIX,hatch.club),(DOMAIN-SUFFIX,ecto1.ai),(GEOSITE,facebook),(GEOSITE,instagram)))),Muse",
    // Google / YouTube 非 443 UDP(V4.87):排在浏览器全局 WebRTC UDP 与路由器 STUN 规则之前，
    // 防止浏览器 stun.l.google.com:19302、Google Meet / Gemini Live 语音 UDP 被抢占到「自动选择」。
    "AND,((NETWORK,UDP),(OR,((GEOSITE,google),(GEOSITE,youtube)))),Gemini",
    // OpenAI / ChatGPT 非 443 UDP(V4.90):排在浏览器全局 WebRTC UDP 与路由器 STUN 规则之前，
    // 防止浏览器 ChatGPT 语音 / Realtime 非 443 UDP 被抢占到「自动选择」(UDP 443 仍由上方 QUIC 规则拦截)。
    "AND,((NETWORK,UDP),(OR,((DOMAIN-SUFFIX,openai.com),(DOMAIN-SUFFIX,chatgpt.com),(GEOSITE,openai)))),ChatGPT",
    // V4.97 / V5.02 / V5.04: 防止浏览器 / 路由器下 Claude / Grok / X 远程浏览器与语音的非 443 UDP(如 WebRTC TURN)
    //   被下方通用浏览器 UDP 或路由器 STUN 规则抢占到「自动选择」(UDP 443 仍由上方 QUIC 规则拦截)。
    "AND,((NETWORK,UDP),(OR,((DOMAIN-SUFFIX,claude.ai),(DOMAIN-SUFFIX,claude.com),(DOMAIN-SUFFIX,anthropic.com),(DOMAIN-SUFFIX,claudeusercontent.com),(DOMAIN-SUFFIX,claudemcpcontent.com),(DOMAIN-SUFFIX,claudemcpclient.com),(DOMAIN-SUFFIX,claude.site),(DOMAIN-SUFFIX,claude.app),(DOMAIN-SUFFIX,claude.new),(DOMAIN-SUFFIX,claude.dev),(DOMAIN-SUFFIX,clau.de),(DOMAIN-SUFFIX,anthropic.dev),(DOMAIN-SUFFIX,grok.com),(DOMAIN-SUFFIX,x.ai),(DOMAIN-SUFFIX,x.com),(DOMAIN-SUFFIX,twitter.com),(DOMAIN-SUFFIX,twimg.com),(GEOSITE,anthropic)))),Claude",

    // Anthropic 官方接入地址段(V4.71):语音通话直接连 IP,没有域名可认。必须排在下面两条浏览器 UDP 规则之前,否则被带去「自动选择」。
    "IP-CIDR,160.79.104.0/23,Claude,no-resolve",
    "IP-CIDR,153.61.224.0/22,Claude,no-resolve",
    "IP-CIDR6,2607:6bc0::/48,Claude,no-resolve",
    // Claude 语音的媒体服务器:Google 云 us-east5(V4.72,V5.02 收紧为仅 UDP，避免无辜 TCP 业务被牵连进 Claude 组)。
    "AND,((NETWORK,UDP),(IP-CIDR,8.231.32.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,8.234.3.0/24,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,8.234.4.0/22,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,8.234.32.0/19,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,8.237.160.0/19,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.1.16.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.4.102.0/23,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.113.0.0/16,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.127.160.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.144.176.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.152.112.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.153.16.0/20,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.157.32.0/22,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.157.160.0/22,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.162.0.0/16,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.183.184.0/21,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.184.184.0/21,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,34.186.224.0/19,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,136.79.128.0/17,no-resolve)),Claude",
    "AND,((NETWORK,UDP),(IP-CIDR,136.83.0.0/18,no-resolve)),Claude",

    // V5.02(RFC-041 P1-04):浏览器访问 Bambu 打印机 WebRTC/云端直连，避免被下方浏览器国内 UDP REJECT 拦截。
    "AND,((NETWORK,UDP),(OR,((DOMAIN-SUFFIX,bambulab.com),(DOMAIN-SUFFIX,bambulab.cn),(DOMAIN-SUFFIX,bambulab.co)))),DIRECT",

    // 🛡️ 浏览器 WebRTC 不直连(V4.22 / V5.04 补入 msedgewebview2.exe):网页与内嵌 WebView2 可用国内 STUN 探出家宽真实出口。
    // 局域网规则在上方，投屏 / 局域网 P2P 不受影响。
    // alibaba / jd(V4.54,V4.53 只有 aliapp.org):阿里风控的 STUN(ph5.ynuf.aliapp.org)不在 GEOSITE,cn 里;按国内处理，不让它从代理节点探出境外 IP。
    "AND,((NETWORK,UDP),(OR,((PROCESS-NAME,chrome.exe),(PROCESS-NAME,msedge.exe),(PROCESS-NAME,msedgewebview2.exe),(PROCESS-NAME,brave.exe),(PROCESS-NAME,firefox.exe))),(OR,((GEOSITE,cn),(GEOIP,cn,no-resolve),(GEOSITE,alibaba),(GEOSITE,jd)))),REJECT",
    "AND,((NETWORK,UDP),(OR,((PROCESS-NAME,chrome.exe),(PROCESS-NAME,msedge.exe),(PROCESS-NAME,msedgewebview2.exe),(PROCESS-NAME,brave.exe),(PROCESS-NAME,firefox.exe)))),自动选择",

    // ==========================================
    // 🟢 层级 4：非刚需请求拦截 (去广告)
    // 作用: 大面积泛规则匹配之前，先打掉广告追踪平台的域名，节省带宽和算力
    // ==========================================
    // 广告与隐私拦截 (Geosite 替代 Rule-Set)
    // V4.54:京东设备指纹(登录 / 下单风控用)在广告列表里，先放行;DNS 那边 nameserver-policy 同样排在广告之前。
    "DOMAIN,gia.jd.com,国内",
    // Anthropic Sentry 同时命中广告分类，须与 DNS 一并前置。
    ...claudeExtraRules,
    // V5.02/V5.04:segment / OpenAI Sentry / OpenAI Datadog / Instagram Graph 均在 category-ads-all 内，必须排在去广告之前放行。
    "DOMAIN-SUFFIX,segment.io,Claude",
    "DOMAIN-SUFFIX,segment.com,Claude",
    "DOMAIN,o33249.ingest.us.sentry.io,ChatGPT",
    "DOMAIN,o33249.ingest.sentry.io,ChatGPT",
    "DOMAIN,browser-intake-datadoghq.com,ChatGPT",
    "DOMAIN,graph.instagram.com,Muse",
    "DOMAIN,graph-fallback.instagram.com,Muse",
    "GEOSITE,category-ads-all,REJECT",
    "DOMAIN-SUFFIX,tracking.miui.com,REJECT",

    // ==========================================
    // 🍎 层级 4.5：Apple / App Store 干净全直连 (V4.96，与手机 Clash v1.28 对齐)
    // 作用: App Store 下载/更新/登录、Apple Store 官网、iCloud、mzstatic 全部直连跑满国内 CDN，
    //       避免国行设备地区割裂与苹果地图高德底图偏移;排在 PROCESS-NAME 与 GEOSITE,microsoft 之前防止误抢。
    //       (V5.05 撤回 V5.04 对 appleid/idmsa 走 Claude 的改动：其为 iCloud/App Store 主认证域，走美区会引发国区 Apple ID 跨洲分裂。)
    // ==========================================
    "DOMAIN-SUFFIX,apple.com,DIRECT",
    "DOMAIN-SUFFIX,icloud.com,DIRECT",
    "DOMAIN-SUFFIX,mzstatic.com,DIRECT",
    "GEOSITE,apple,DIRECT",
    
    // ==========================================
    // 🔵 层级 5：核心 AI 服务精确保护
    // 作用: 防止被 `GEOSITE,google` 这类大包大揽的后缀接管，造成 AI 无法进入你指定的测速组
    // ==========================================
    // Grok / X(V5.02/V5.04:统一归 Claude 美区，含 t.co 短链，与 Arkose/Turnstile/Stripe 同出口)
    "DOMAIN-SUFFIX,grok.com,Claude",
    "DOMAIN-SUFFIX,x.ai,Claude",
    "DOMAIN-SUFFIX,x.com,Claude",
    "DOMAIN-SUFFIX,twitter.com,Claude",
    "DOMAIN-SUFFIX,twimg.com,Claude",
    "DOMAIN,t.co,Claude",

    // Google AI / Gemini (关键: opa-pa/proactivebackend)
    "DOMAIN-SUFFIX,gemini.google.com,Gemini",
    "DOMAIN-SUFFIX,bard.google.com,Gemini",
    "DOMAIN,gemini.google.com,Gemini", // 加强匹配
    "DOMAIN,bard.google.com,Gemini",   // 加强匹配
    "DOMAIN,generativelanguage.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,aiplatform.googleapis.com,Gemini", // 新增: Vertex AI 核心 API
    "DOMAIN,oauth2.googleapis.com,Gemini",           // 修复: 认证服务器走常规高可用节点，防止 Gemini 节点抖动导致授权失败
    "DOMAIN-SUFFIX,proactivebackend-pa.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,opa-pa.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,waa-pa.googleapis.com,Gemini", // 新增: Web & App Activity
    "DOMAIN-SUFFIX,cloudcode-pa.googleapis.com,Gemini", // Antigravity AI
    "DOMAIN-SUFFIX,daily-cloudcode-pa.googleapis.com,Gemini", // Antigravity AI
    "DOMAIN-SUFFIX,antigravity-unleash.goog,Gemini", // Antigravity AI
    "DOMAIN-KEYWORD,antigravity-auto-updater,Gemini", // Antigravity Updater
    "DOMAIN-SUFFIX,client-channel.google.com,Gemini",
    "DOMAIN-SUFFIX,assistant.google.com,Gemini",
    "DOMAIN-SUFFIX,ai.google.com,Gemini",
    "DOMAIN-SUFFIX,aistudio.google.com,Gemini",
    "DOMAIN-SUFFIX,makersuite.google.com,Gemini",
    "DOMAIN,ohttp-relay-safebrowsing-chrome.google.fastly-edge.com,Gemini", // 新增: Chrome 安全浏览中继也分流至 Gemini
    "DOMAIN-SUFFIX,googleapis.cn,Gemini", // Google 中国 CDN,涵盖全部 Google 服务;V4.35 删除 Google 组后直接走 Gemini(与 Google 账号同一出口)
    "DOMAIN-SUFFIX,gstatic.cn,Gemini", // V4.87:防止 Google 中国静态资源落入 GEOSITE,cn
    "DOMAIN-SUFFIX,deepmind.com,Gemini", // DeepMind 相关
    "DOMAIN-SUFFIX,deepmind.google,Gemini", // DeepMind 相关
    
    // OpenAI / ChatGPT
    "DOMAIN-SUFFIX,openai.com,ChatGPT",
    "DOMAIN-SUFFIX,chatgpt.com,ChatGPT",
    "DOMAIN-SUFFIX,oaistatic.com,ChatGPT",
    "DOMAIN-SUFFIX,oaiusercontent.com,ChatGPT",
    "DOMAIN-SUFFIX,sora.com,ChatGPT", // Sora 视频生成，独立域名补充
    "AND,((DOMAIN-SUFFIX,webpubsub.azure.com),(DOMAIN-KEYWORD,chatgpt-async-webps)),ChatGPT", // V5.05:绕过 GeoSite openai 正则笔误，防 ChatGPT 异步 WS 落入 microsoft 自动选择
    "DOMAIN-SUFFIX,chatgpt.livekit.cloud,ChatGPT", // V5.05:ChatGPT 语音 LiveKit
    "DOMAIN-SUFFIX,host.livekit.cloud,ChatGPT",
    "DOMAIN-SUFFIX,turn.livekit.cloud,ChatGPT",

    // Anthropic / Claude
    "DOMAIN-SUFFIX,anthropic.com,Claude",
    "DOMAIN-SUFFIX,claude.ai,Claude",
    "DOMAIN-SUFFIX,platform.claude.com,Claude", // 可能的未来域名，提前布局
    "DOMAIN-SUFFIX,claudeapi.com,Claude", // 可能的未来域名，提前布局
    "DOMAIN-SUFFIX,claudeapp.com,Claude", // 可能的未来域名，提前布局
    "DOMAIN-SUFFIX,claudepro.com,Claude", // 可能的未来域名，提前布局
    "DOMAIN-SUFFIX,claude.com,Claude", // 可能的未来域名，提前布局
    "DOMAIN-SUFFIX,mcp.exa.ai,Claude", // 可能的未来域名，提前布局
    // Fix: Claude 客户端实时推送/通知通道（Intercom），nexus-websocket-a.intercom.io 等
    "DOMAIN-SUFFIX,intercom.io,Claude",
    "DOMAIN-SUFFIX,intercomassets.com,Claude",
    "DOMAIN-SUFFIX,intercomcdn.com,Claude",
    // Fix: Anthropic 使用 Statsig / LaunchDarkly 做 A/B 测试和功能开关，Claude 客户端频繁请求
    "DOMAIN-SUFFIX,statsig.com,Claude",
    "DOMAIN-SUFFIX,statsigapi.net,Claude",
    "DOMAIN-SUFFIX,featuregates.org,Claude",
    "DOMAIN-SUFFIX,statsigcdn.com,Claude",
    "DOMAIN-SUFFIX,prodregistryv2.org,Claude",
    "DOMAIN-SUFFIX,launchdarkly.com,Claude",
    // Fix(V4.69): Claude 登录/人机验证(hCaptcha / Cloudflare Turnstile)与 claude.ai 绑定同一出口，
    // 避免验证请求落入「自动选择」导致验证 IP 与登录 IP 跨国不一致而触发门户/风控验证
    "DOMAIN-SUFFIX,hcaptcha.com,Claude",
    "DOMAIN-SUFFIX,challenges.cloudflare.com,Claude",
    "DOMAIN-SUFFIX,cloudflareinsights.com,Claude",
    // Fix(V4.99): Claude 网页打开即加载 Stripe Radar 反欺诈指纹(js.stripe.com / m.stripe.com / m.stripe.network)，
    // 与 claude.ai 绑定同一出口，避免主站美国家宽与 Stripe Radar 出口跨国割裂
    "DOMAIN-SUFFIX,stripe.com,Claude",
    "DOMAIN-SUFFIX,stripe.network,Claude",
    "DOMAIN-SUFFIX,stripecdn.com,Claude",
    // Fix(V5.00 / V5.02): Stripe Link、3DS2、PayPal、第三方 SSO 与人机挑战同走 Claude(四大 AI 组同为 ShardX 美国宾州，无跨组分裂)
    "DOMAIN-SUFFIX,link.com,Claude",
    "DOMAIN-SUFFIX,cardinalcommerce.com,Claude",
    "DOMAIN-SUFFIX,arcot.com,Claude",
    "DOMAIN-SUFFIX,adyen.com,Claude",
    "DOMAIN-SUFFIX,braintreegateway.com,Claude",
    "DOMAIN-SUFFIX,braintree-api.com,Claude",
    "DOMAIN-SUFFIX,paypal.com,Claude",
    "DOMAIN-SUFFIX,paypalobjects.com,Claude",
    "DOMAIN-SUFFIX,auth0.com,Claude",
    "DOMAIN-SUFFIX,okta.com,Claude",
    "DOMAIN-SUFFIX,oktacdn.com,Claude",
    "DOMAIN-SUFFIX,workos.com,Claude",
    "DOMAIN-SUFFIX,stytch.com,Claude",
    "DOMAIN-SUFFIX,clerk.com,Claude",
    "DOMAIN-SUFFIX,arkoselabs.com,Claude",
    "DOMAIN-SUFFIX,funcaptcha.com,Claude",
    // Fix(V4.70): Claude 附属域名与 claude.ai 同一出口,原来都落到「自动选择」
    "DOMAIN-SUFFIX,claudeusercontent.com,Claude", // Artifacts 与用户文件;bridge. 是浏览器扩展 / Office 插件的长连接
    "DOMAIN-SUFFIX,claudemcpcontent.com,Claude", // 连接器的交互小组件,子域名是随机生成的
    "DOMAIN-SUFFIX,claudemcpclient.com,Claude",
    "DOMAIN-SUFFIX,claude.site,Claude", // 公开分享的 Artifact
    "DOMAIN-SUFFIX,claude.app,Claude",
    "DOMAIN-SUFFIX,claude.new,Claude",
    "DOMAIN-SUFFIX,claude.dev,Claude",
    "DOMAIN-SUFFIX,clau.de,Claude",
    "DOMAIN-SUFFIX,anthropic.dev,Claude", // 桌面版程序里有,官方分类没收(V4.71)
    "DOMAIN,browser-intake-us5-datadoghq.com,Claude", // 网页版 / 桌面版错误上报
    "DOMAIN,http-intake.logs.us5.datadoghq.com,Claude", // Claude Code 运行统计(路由器没有进程规则,要按域名认)
    "DOMAIN-SUFFIX,intercom-sheets.com,Claude", // 客服窗口的内嵌页
    "GEOSITE,anthropic,Claude", // 官方域名分类,随 geosite.dat 更新;放在逐条规则之后兜底
    // VS Code 扩展市场里 Anthropic 发布者的元数据与 .vsix 下载（Claude Code 扩展更新），
    // 必须排在 PROCESS-NAME,Code.exe 之前，否则被 Code.exe 进程规则截走
    "DOMAIN,anthropic.gallery.vsassets.io,Claude",
    "DOMAIN,anthropic.gallerycdn.vsassets.io,Claude",

    // Outlook 邮箱 / 微软账号登录与安全验证(V4.55,V4.93/V4.94 按实机日志与 M365 官方端点清单深度补全):
    // 借 Claude 组固定出口，免得登录/MFA/收发信地区割裂;必须排在 GEOSITE,microsoft 之前。
    // 不收 live.com 整个后缀(OneDrive 文件走 storage.live.com,纯静态 CDN res.cdn.office.net 等也留自动选择)。Gmail 仍走 GEOSITE,google → Gemini。
    "DOMAIN-SUFFIX,outlook.com,Claude", // 含 smtp-mail / imap-mail / eas / *.protection.outlook.com
    "DOMAIN-SUFFIX,outlook.office.com,Claude",
    "DOMAIN-SUFFIX,outlook.office365.com,Claude",
    "DOMAIN-SUFFIX,outlook.live.com,Claude",
    "DOMAIN-SUFFIX,outlook.live.net,Claude", // 附件 attachment.outlook.live.net
    "DOMAIN-SUFFIX,outlook.cloud.microsoft,Claude",
    "DOMAIN-SUFFIX,outlookmobile.com,Claude", // V4.94:M365 id=95 手机 Outlook 同步
    "DOMAIN-SUFFIX,acompli.net,Claude", // V4.94:M365 id=95 手机 Outlook 后端云服务
    "DOMAIN-SUFFIX,hotmail.com,Claude",
    "DOMAIN,smtp.office365.com,Claude",
    "DOMAIN,substrate.office.com,Claude", // 新版 Outlook(olk.exe)的同步与搜索
    "DOMAIN,attachments.office.net,Claude", // V4.94:Outlook 附件预览与下载
    "DOMAIN,notification.m365.svc.cloud.microsoft,Claude", // V4.94:12-28 日志 opushutil.exe 推送通知
    "DOMAIN,checkout.office.com,Claude", // V4.93:Outlook 页内订阅检查(12-28 日志 7 次)
    "DOMAIN-SUFFIX,delve.office.com,Claude", // V4.93:Outlook 联系人/头像服务(loki / nam.loki)
    "DOMAIN,ecs.office.com,Claude", // V4.93:Outlook 前端配置开关下发
    "DOMAIN,content.lifecycle.office.net,Claude", // V4.94:Outlook 页面提示/生命周期内容
    "DOMAIN,titles.prod.mos.microsoft.com,Claude", // V4.94:Outlook 链接/应用卡片标题服务
    "DOMAIN,cspv2.core.microsoft,Claude", // V4.94:Outlook 前端安全策略服务
    "DOMAIN,graph.microsoft.com,Claude", // V4.94:M365 id=56 带账号 Token 的 Graph 元数据 API
    "DOMAIN,login.live.com,Claude",
    "DOMAIN,login.microsoft.com,Claude", // V4.93:登录跳转域(M365 id=56)
    "DOMAIN-SUFFIX,microsoftonline.com,Claude", // V4.94 扩自 login.microsoftonline.com(M365 id=56/59:含 ccs.login/device.login/passwordreset)
    "DOMAIN-SUFFIX,microsoftonline-p.com,Claude", // V4.94:M365 id=56/59 认证备用域
    "DOMAIN-SUFFIX,auth.microsoft.com,Claude", // V4.94:M365 id=56 认证域
    "DOMAIN-SUFFIX,msftidentity.com,Claude", // V4.94:M365 id=56 身份服务域
    "DOMAIN,login.windows.net,Claude", // V4.94:M365 id=56 兼容 OAuth 令牌端点
    "DOMAIN,account.live.com,Claude", // V4.93:微软账号安全/设置页(M365 id=97/116)
    "DOMAIN,account.microsoft.com,Claude", // V4.93:微软账号管理入口
    "DOMAIN,signup.live.com,Claude", // V4.94:M365 id=114 注册与安全验证
    "DOMAIN-SUFFIX,hip.live.com,Claude", // V4.94:M365 id=59 微软登录/改安全信息人机验证码域
    "DOMAIN,fpt.live.com,Claude", // V4.93:登录风控/设备指纹校验
    "DOMAIN,fpt.microsoft.com,Claude", // V5.02(RFC-041 P1-03):微软设备指纹风控域
    "DOMAIN,dfp.microsoft.com,Claude", // V5.02:微软设备指纹风控域
    "DOMAIN,api.account.microsoft.com,Claude", // V5.02:微软账号安全 API
    "DOMAIN,myaccount.microsoft.com,Claude", // V5.02:微软账号安全/登录页
    "DOMAIN,mysignins.microsoft.com,Claude", // V5.02:微软 MFA/登录活动页
    "DOMAIN,c.live.com,Claude", // V4.93:M365 id=114 账号会话辅助域
    "DOMAIN-SUFFIX,msauth.net,Claude", // V4.94:M365 id=59 鉴权脚本/iOS Authenticator Broker(V4.93 日志实锤仍在漏)
    "DOMAIN-SUFFIX,msftauth.net,Claude", // V4.94:M365 id=59 同上(acctcdn/aadcdn/amcdn)
    "DOMAIN-SUFFIX,msauthimages.net,Claude", // V4.94:M365 id=59 登录页品牌资源
    "DOMAIN-SUFFIX,msftauthimages.net,Claude", // V4.94:M365 id=59 登录页品牌资源
    "DOMAIN-SUFFIX,phonefactor.net,Claude", // V4.94:M365 id=59 MFA 短信/电话/验证器二次验证
    "DOMAIN,auth.gfx.ms,Claude", // V4.94:微软登录页静态脚本/MFA 组件

    // Meta Muse(只对美国开放，走美国出口的 Muse 组;域名取自 muse.ai 前端代码及 12-25~27 实机日志,V4.85 补全)
    "DOMAIN-SUFFIX,muse.ai,Muse", // 含 api.muse.ai / auth.muse.ai
    "DOMAIN-SUFFIX,museai.com,Muse", // production.museai.com / voice.museai.com
    "DOMAIN-SUFFIX,meta.ai,Muse", // agent.meta.ai / api.meta.ai / hatch-api.meta.ai
    "DOMAIN-SUFFIX,meta.com,Muse", // V4.85 扩自 auth.meta.com:覆盖 meta.graph.meta.com(Muse.Root.exe)、accountscenter.meta.com、www.meta.com
    "DOMAIN-SUFFIX,metaaivm.com,Muse", // V4.85:Muse 沙箱域 hatch.metaaivm.com(日志 18 次落入自动选择)
    "DOMAIN-SUFFIX,fbcdn.net,Muse", // 含网页版静态资源 nest-static.fbcdn.net(/v1/hatch-web/)、头像 scontent-*
    "DOMAIN-SUFFIX,fbsbx.com,Muse", // V4.85:lookaside.fbsbx.com 头像/附件跳转域
    "DOMAIN-SUFFIX,fbthirdpartypixel.com,Muse", // V4.85:Muse 页同期触发的 Meta 像素域
    "DOMAIN-SUFFIX,facebook.com,Muse", // 登录 Muse 时浏览器与 Muse.Root.exe 会连(graph.facebook.com)，地区须一致(V4.25)
    "DOMAIN-SUFFIX,facebook.net,Muse", // V4.88:Facebook SDK / 静态脚本域
    "DOMAIN-SUFFIX,fb.com,Muse", // V4.88:Facebook 短域与跳转
    "DOMAIN-SUFFIX,fb.me,Muse", // V4.88:Facebook 短链
    "DOMAIN-SUFFIX,fb.gg,Muse", // V4.88:Facebook Gaming / 短域
    "DOMAIN-SUFFIX,messenger.com,Muse", // V4.88:Messenger 网页与通话
    "DOMAIN-SUFFIX,m.me,Muse", // V4.88:Messenger 短链
    "DOMAIN-SUFFIX,instagram.com,Muse", // 同上
    "DOMAIN-SUFFIX,cdninstagram.com,Muse", // V4.85:Instagram 静态资源 scontent-*.cdninstagram.com
    "DOMAIN-SUFFIX,threads.net,Muse", // V4.88:Threads(Meta 账号体系)
    "DOMAIN-SUFFIX,threads.com,Muse", // V4.88:Threads 新主域
    "DOMAIN-SUFFIX,oculus.com,Muse", // V4.85:Meta 账号体系关联域
    "DOMAIN-SUFFIX,oculuscdn.com,Muse", // V4.85:Meta 账号头像/静态资源 scontent-*.oculuscdn.com
    "DOMAIN-SUFFIX,hatch.club,Muse", // 前端代码里列为生产域名(Muse 内部代号 hatch)
    "DOMAIN-SUFFIX,ecto1.ai,Muse", // 同上(hatch.ecto1.ai)
    "GEOSITE,facebook,Muse", // V4.89:长效兜底 Facebook/Meta 全部官方冷门子域(397 条，不含 WhatsApp)
    "GEOSITE,instagram,Muse", // V4.89:长效兜底 Instagram/Threads 全部官方子域(74 条)

    // AI 服务 - Rule Sets (已废弃，清理残留)
    "GEOSITE,openai,ChatGPT",

    // 修复 Bing 重定向循环：国内版 Bing 强制直连
    "DOMAIN,cn.bing.com,DIRECT",

    // Cursor 核心链路前置，避免被泛规则抢占。V4.50 起走 ChatGPT 组(台湾出口):Cursor 按出口 IP 套用模型厂商的
    //   地区限制,不能落到可能选中香港的自动选择。
    "DOMAIN-SUFFIX,cursor.com,ChatGPT",
    "DOMAIN-SUFFIX,withcursor.com,ChatGPT", // 历史品牌域名，防止重定向链路误分流
    "DOMAIN-SUFFIX,cursor.sh,ChatGPT",
    "DOMAIN-SUFFIX,cursorapi.com,ChatGPT", // V5.02(RFC-041 P1-03):Cursor API 域名补齐
    "DOMAIN-SUFFIX,cursor-cdn.com,ChatGPT", // V5.02:Cursor 静态资源 CDN 补齐
    "DOMAIN-SUFFIX,anysphere.co,ChatGPT", // V5.04:Cursor 母公司伴随域
    "DOMAIN-SUFFIX,anysphere.inc,ChatGPT",
    "DOMAIN,api.cursor.sh,ChatGPT",
    "DOMAIN,api2.cursor.sh,ChatGPT",
    "DOMAIN,www.cursor.com,ChatGPT", // 显式命中主页域名，便于日志排查
    
    // V5.05:scholar.google.com 同时在 category-scholar-!cn 与 protected-rules(google.com→Gemini)中，前置归 Gemini 避免非 Gemini 进程自阻断
    "DOMAIN-SUFFIX,scholar.google.com,Gemini",
    "DOMAIN-SUFFIX,scholar.google.cn,Gemini",

    // V5.02/V5.04/V5.05(P0-01):受保护桌面 AI 进程访问 GitHub / Copilot / 学术站 / Bing 时，必须归入各自受保护组，
    // 否则在 rules 命中 自动选择 而在 protected-rules 要求 AI 组，触发 ErrPolicyReject 自阻断！
    "AND,((PROCESS-NAME,claude.exe),(OR,((GEOSITE,github),(GEOSITE,category-scholar-!cn),(DOMAIN-SUFFIX,githubcopilot.com),(DOMAIN-SUFFIX,copilot.github.com),(DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com),(DOMAIN-SUFFIX,bing.com),(DOMAIN-SUFFIX,copilot.microsoft.com)))),Claude",
    "AND,((OR,((PROCESS-NAME,ChatGPT.exe),(PROCESS-NAME,codex.exe),(PROCESS-NAME,Cursor.exe),(PROCESS-NAME,cursor.exe))),(OR,((GEOSITE,github),(GEOSITE,category-scholar-!cn),(DOMAIN-SUFFIX,githubcopilot.com),(DOMAIN-SUFFIX,copilot.github.com),(DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com),(DOMAIN-SUFFIX,bing.com),(DOMAIN-SUFFIX,copilot.microsoft.com)))),ChatGPT",
    "AND,((OR,((PROCESS-NAME,Antigravity.exe),(PROCESS-NAME,agy.exe),(PROCESS-NAME,language_server_windows_x64.exe),(PROCESS-NAME,Gemini.exe))),(OR,((GEOSITE,github),(GEOSITE,category-scholar-!cn),(DOMAIN-SUFFIX,githubcopilot.com),(DOMAIN-SUFFIX,copilot.github.com),(DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com),(DOMAIN-SUFFIX,bing.com),(DOMAIN-SUFFIX,copilot.microsoft.com)))),Gemini",
    "AND,((PROCESS-NAME,Muse.Root.exe),(OR,((GEOSITE,github),(GEOSITE,category-scholar-!cn),(DOMAIN-SUFFIX,githubcopilot.com),(DOMAIN-SUFFIX,copilot.github.com),(DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com),(DOMAIN-SUFFIX,bing.com),(DOMAIN-SUFFIX,copilot.microsoft.com)))),Muse",

    // Bing / Copilot / GitHub 与 GitHub Copilot(V4.75 起走自动选择；排在上方受保护进程规则之后避免跨组自阻断)
    "DOMAIN-SUFFIX,bing.com,自动选择",
    "DOMAIN-SUFFIX,copilot.microsoft.com,自动选择",
    "DOMAIN-SUFFIX,copilot.github.com,自动选择",
    "DOMAIN-SUFFIX,copilot-proxy.githubusercontent.com,自动选择",
    "DOMAIN-SUFFIX,githubcopilot.com,自动选择",
    "DOMAIN,api.githubcopilot.com,自动选择",
    "GEOSITE,github,自动选择",
    
    // V4.36 起 Google、YouTube 都走 Gemini 组(用户要求合并)。google 分类本来就含 YouTube 域名(V4.34 及以前 YouTube 规则
    //   排在后面从没命中过),这条显式写出来，免得以后有人以为 YouTube 另有去处。
    "GEOSITE,youtube,Gemini",
    // AI 服务 - 兜底 (Gemini 通常包含在 Google Geosite 中，防止误伤优先放前面)。V4.35 删除 Google 组，其余 Google 流量直接走 Gemini,
    //   与 Gemini 用的 Google 账号同一出口(此前 Google 组也一直选 Gemini)。
    "GEOSITE,google,Gemini",
    
    // 强制 gemini.google.com 走 Gemini 策略组 (防止被 GEOSITE,google 抢占)
    // 虽然上面有了 DOMAIN-SUFFIX，但为了保险起见，显式声明 GEOSITE 规则顺序
    // 注意: 在 Lumex/Lumex 中，前面的规则优先级更高。
    // 我们已经在前面放置了 DOMAIN-SUFFIX 规则，理论上已经生效。
    // 问题可能出在 Gemini 策略组选到了香港/澳门节点。
    
    // 📚 学术网站 (国外) - 新增
    "GEOSITE,category-scholar-!cn,自动选择",

    // ==========================================
    // 🔵 层级 5：应用层进程精准分流 (仅适用于 Tun 模式或 PC 客户端)
    // 作用: 将软件本体请求固定死向某地，阻止一些软件自己各种探测导致分流混乱
    // ==========================================
    "DOMAIN-SUFFIX,1145145.com,DIRECT",
    // 进程 (Windows)
    "PROCESS-NAME,WeChat.exe,DIRECT",
    "PROCESS-NAME,Weixin.exe,DIRECT", // V5.05:微信 4.x 主进程名
    "PROCESS-NAME,WeChatAppEx.exe,DIRECT",
    "PROCESS-NAME,QQ.exe,DIRECT",
    "PROCESS-NAME,Telegram.exe,Telegram",
    "PROCESS-NAME,Discord.exe,自动选择",
    "PROCESS-NAME,Slack.exe,自动选择",
    "PROCESS-NAME,Zoom.exe,自动选择",
    // 强制 DIRECT 以保证 Bambu 局域网发现 (广播/组播) 正常工作，避免被误分流到代理
    "PROCESS-NAME,BambuStudio.exe,DIRECT",
    "PROCESS-NAME,bambu-studio.exe,DIRECT",
    "PROCESS-NAME,Thunder.exe,DIRECT",
    "PROCESS-NAME,DownloadSdk.exe,DIRECT",
    "PROCESS-NAME,baidunetdisk.exe,DIRECT",
    "PROCESS-NAME,BitComet.exe,DIRECT",
    "PROCESS-NAME,uTorrent.exe,DIRECT",
    "PROCESS-NAME,IDMan.exe,DIRECT",
    "PROCESS-NAME,git.exe,自动选择",
    "PROCESS-NAME,git-remote-https.exe,自动选择", // V5.05:Git for Windows HTTPS 实际联网子进程
    "PROCESS-NAME,git-remote-http.exe,自动选择",
    // V4.35 起 VS Code 其余流量走自动选择(原先整进程走 Gemini):11-09 晚 Gemini 组 543 条连接里 541 条是 VS Code,
    //   基本是微软插件市场、遥测、CDN。Gemini / Claude / Copilot / Codex 的 AI 域名前面都有单独规则，不受影响。
    "PROCESS-NAME,Code.exe,自动选择",
    "PROCESS-NAME,Code - Insiders.exe,自动选择",
    "PROCESS-NAME,Antigravity.exe,Gemini",
    "PROCESS-NAME,agy.exe,Gemini", // V4.87:Antigravity CLI/App 进程兜底走 Gemini 组
    "PROCESS-NAME-REGEX,^agy\\.exe(\\.old\\.[0-9a-f]+)?$,Gemini", // V5.07:覆盖 Antigravity CLI 原地热更新重命名为 agy.exe.old.<hash> 窗口
    "PROCESS-NAME,language_server_windows_x64.exe,Gemini", // V5.05:Antigravity Windows 语言服务后端进程
    "PROCESS-NAME,Gemini.exe,Gemini", // V4.87:Gemini 桌面客户端进程兜底走 Gemini 组
    "PROCESS-NAME,cursor.exe,ChatGPT",
    "PROCESS-NAME,Cursor.exe,ChatGPT",
    "PROCESS-NAME,claude.exe,Claude", // Fix: Claude 桌面端进程强制走 Claude 组
    "PROCESS-NAME,ChatGPT.exe,ChatGPT",
    "PROCESS-NAME,codex.exe,ChatGPT",
    "PROCESS-NAME,Muse.Root.exe,Muse", // V4.85:Meta Muse 桌面端进程兜底走 Muse 组
    "PROCESS-NAME,idea64.exe,自动选择",
    "PROCESS-NAME,pycharm64.exe,自动选择",
    // V5.02/V5.04:Steam / Epic 游戏下载 CDN 必须排在进程规则之前；Epic 仅直连下载 CDN，避免 accounts/store.epicgames.com 直连引发地区与人机分裂。
    "DOMAIN-SUFFIX,steamserver.net,DIRECT",
    "DOMAIN-SUFFIX,steamcontent.com,DIRECT",
    "DOMAIN-SUFFIX,steamstatic.com,DIRECT",
    "DOMAIN,fastly-download.epicgames.com,DIRECT",
    "DOMAIN,epicgames-download1.akamaized.net,DIRECT",
    "DOMAIN,download.epicgames.com,DIRECT",
    "DOMAIN,download2.epicgames.com,DIRECT",
    "DOMAIN,download3.epicgames.com,DIRECT",
    "DOMAIN,download4.epicgames.com,DIRECT",
    "PROCESS-NAME,Steam.exe,自动选择",
    "PROCESS-NAME,steamwebhelper.exe,自动选择",
    "PROCESS-NAME,EpicGamesLauncher.exe,自动选择",
    "PROCESS-NAME,Origin.exe,自动选择",
    "PROCESS-NAME,Uplay.exe,自动选择",
    "PROCESS-NAME,cloudmusic.exe,DIRECT",
    "PROCESS-NAME,QQMusic.exe,DIRECT", // 优化：增加 QQ 音乐直连

    // ==========================================
    // 🟣 层级 6：开发者生产力与应用大类 (泛匹配兜底)
    // 作用: 匹配 GitHub、各种应用市场以及没在上方命中的大型流媒体分类
    // ==========================================
    // 开发者/微软
    "DOMAIN-SUFFIX,stackoverflow.com,自动选择",
    "DOMAIN-SUFFIX,stackexchange.com,自动选择",
    "DOMAIN-SUFFIX,npmjs.com,自动选择",
    "DOMAIN-SUFFIX,pypi.org,自动选择",
    "DOMAIN-SUFFIX,docker.io,自动选择",
    "DOMAIN-SUFFIX,docker.com,自动选择", // 优化：增加 docker.com
    "DOMAIN-SUFFIX,windowsupdate.com,DIRECT",
    "DOMAIN-SUFFIX,update.microsoft.com,DIRECT",
    "DOMAIN-SUFFIX,delivery.mp.microsoft.com,DIRECT",
    "DOMAIN-SUFFIX,dl.delivery.mp.microsoft.com,DIRECT",
    "DOMAIN-SUFFIX,tlu.dl.delivery.mp.microsoft.com,DIRECT",
    "GEOSITE,microsoft,自动选择",

    // Bambu 云服务 & 打印机通信
    "DOMAIN-SUFFIX,bambulab.com,DIRECT",
    "DOMAIN-SUFFIX,bambulab.cn,DIRECT",
    "DOMAIN-SUFFIX,bambulab.co,DIRECT",
    // 社交
    "GEOSITE,tiktok,Gemini",
    // 🔴 Fix: Telegram 必须在 category-communication 之前，否则 GEOSITE,category-communication 包含 telegram 导致先命中自动选择
    "GEOSITE,telegram,Telegram",
    "GEOIP,telegram,Telegram,no-resolve", // 域名侧已由上面 PROCESS-NAME / GEOSITE,telegram 认领;这里只接 IP 直连的 MTProto
    "GEOSITE,category-communication,自动选择",

    // 测速与其他兜底
    "DOMAIN-SUFFIX,speedtest.net,DIRECT",
    "DOMAIN-SUFFIX,ookla.com,DIRECT",
    "DOMAIN-SUFFIX,fast.com,自动选择",
    "DST-PORT,123,DIRECT", // NTP
    "DST-PORT,137,DIRECT", // NetBIOS
    "DST-PORT,138,DIRECT", // NetBIOS
    "DST-PORT,139,DIRECT", // NetBIOS
    "DST-PORT,5353,DIRECT", // mDNS
    
    // ==========================================
    // ⚫ 层级 7：国家大洲归属判定及最终全球兜底 (终审法院)
    // 作用: 处理所有在上面六层里成了漏网之鱼的流量，如果是国内 IP/域名就直连，不然就代理
    // ==========================================
    // 最终匹配
    // V5.02(RFC-041 P0-02 方案 A):撤出 V4.67 美亚购物与 awswaf.com 全局国内直连，统一走自动选择，
    // 消除海外 AWS WAF 站点的中国家宽 IP 泄露与跨出口分歧；需要国内卡买美亚礼品卡时临时切直连即可。
    "DOMAIN-SUFFIX,aws.amazon.com,自动选择",
    "DOMAIN-SUFFIX,awswaf.com,自动选择",
    // V4.54:cn 分类不收阿里 / 京东的统计、广告、外国后缀域名(风控 ynuf.aliapp.org、淘宝统计 mmstat.com 等),
    //      出口和购物页面不一致就弹验证。整个分类走国内;排在去广告之后，广告照样拦。
    "GEOSITE,alibaba,国内",
    "GEOSITE,jd,国内",
    "GEOSITE,cn,国内",
    "GEOIP,cn,国内,no-resolve", // 🚀 极限优化：GEOIP 匹配时禁止解析域名，防止 DNS 泄漏和延迟
    "GEOSITE,geolocation-!cn,自动选择",
    "MATCH,自动选择",
    // 节点不支持 UDP 时上一条会被跳过,没有这条就落到内核缺省的直连(V4.71)
    "MATCH,REJECT"
  ];

  // V4.81 / V5.02 / V5.04(P0-01): 出站防意外直连保护(需 LumexCore >= 2d7b1481)
  // ⚠️ 排序硬不变量：所有 DOMAIN / DOMAIN-SUFFIX / IP-CIDR 必须排在全部 PROCESS-NAME 之前！
  //   内核 protectedTarget() 取首条命中；若 PROCESS-NAME 穿插在域名中间，或 rules 中共享域(Google/Auth/Payment/Statsig 等)未在下方声明，
  //   受保护进程访问这些跨组域名时会因 rules 目标 != protected-rules 目标触发 ErrPolicyReject 自阻断。
  config["protected-rules"] = [
    // 1. Claude / Anthropic / Grok / X / 风控、人机、支付、SSO 与微软/Apple 登录认证
    ...claudeExtraRules,
    "DOMAIN-SUFFIX,anthropic.com,Claude",
    "DOMAIN-SUFFIX,anthropic.dev,Claude",
    "DOMAIN-SUFFIX,claude.ai,Claude",
    "DOMAIN-SUFFIX,claude.com,Claude",
    "DOMAIN-SUFFIX,claudeapi.com,Claude",
    "DOMAIN-SUFFIX,claudeapp.com,Claude",
    "DOMAIN-SUFFIX,claudepro.com,Claude",
    "DOMAIN-SUFFIX,claudeusercontent.com,Claude",
    "DOMAIN-SUFFIX,claudemcpcontent.com,Claude",
    "DOMAIN-SUFFIX,claudemcpclient.com,Claude",
    "DOMAIN-SUFFIX,claude.site,Claude",
    "DOMAIN-SUFFIX,claude.app,Claude",
    "DOMAIN-SUFFIX,claude.new,Claude",
    "DOMAIN-SUFFIX,claude.dev,Claude",
    "DOMAIN-SUFFIX,clau.de,Claude",
    "DOMAIN-SUFFIX,mcp.exa.ai,Claude",
    "DOMAIN,browser-intake-us5-datadoghq.com,Claude",
    "DOMAIN,http-intake.logs.us5.datadoghq.com,Claude",
    "DOMAIN-SUFFIX,grok.com,Claude",
    "DOMAIN-SUFFIX,x.ai,Claude",
    "DOMAIN-SUFFIX,x.com,Claude",
    "DOMAIN-SUFFIX,twitter.com,Claude",
    "DOMAIN-SUFFIX,twimg.com,Claude",
    "DOMAIN,t.co,Claude",
    "DOMAIN-SUFFIX,intercom.io,Claude",
    "DOMAIN-SUFFIX,intercomassets.com,Claude",
    "DOMAIN-SUFFIX,intercomcdn.com,Claude",
    "DOMAIN-SUFFIX,intercom-sheets.com,Claude",
    "DOMAIN-SUFFIX,statsig.com,Claude",
    "DOMAIN-SUFFIX,statsigapi.net,Claude",
    "DOMAIN-SUFFIX,featuregates.org,Claude",
    "DOMAIN-SUFFIX,statsigcdn.com,Claude",
    "DOMAIN-SUFFIX,prodregistryv2.org,Claude",
    "DOMAIN-SUFFIX,launchdarkly.com,Claude",
    "DOMAIN-SUFFIX,hcaptcha.com,Claude",
    "DOMAIN-SUFFIX,challenges.cloudflare.com,Claude",
    "DOMAIN-SUFFIX,cloudflareinsights.com,Claude",
    "DOMAIN-SUFFIX,stripe.com,Claude",
    "DOMAIN-SUFFIX,stripe.network,Claude",
    "DOMAIN-SUFFIX,stripecdn.com,Claude",
    "DOMAIN-SUFFIX,link.com,Claude",
    "DOMAIN-SUFFIX,cardinalcommerce.com,Claude",
    "DOMAIN-SUFFIX,arcot.com,Claude",
    "DOMAIN-SUFFIX,adyen.com,Claude",
    "DOMAIN-SUFFIX,braintreegateway.com,Claude",
    "DOMAIN-SUFFIX,braintree-api.com,Claude",
    "DOMAIN-SUFFIX,paypal.com,Claude",
    "DOMAIN-SUFFIX,paypalobjects.com,Claude",
    "DOMAIN-SUFFIX,auth0.com,Claude",
    "DOMAIN-SUFFIX,okta.com,Claude",
    "DOMAIN-SUFFIX,oktacdn.com,Claude",
    "DOMAIN-SUFFIX,workos.com,Claude",
    "DOMAIN-SUFFIX,stytch.com,Claude",
    "DOMAIN-SUFFIX,clerk.com,Claude",
    "DOMAIN-SUFFIX,arkoselabs.com,Claude",
    "DOMAIN-SUFFIX,funcaptcha.com,Claude",
    "DOMAIN-SUFFIX,segment.io,Claude",
    "DOMAIN-SUFFIX,segment.com,Claude",
    "DOMAIN-SUFFIX,outlook.com,Claude",
    "DOMAIN-SUFFIX,outlook.live.com,Claude",
    "DOMAIN-SUFFIX,outlook.live.net,Claude",
    "DOMAIN-SUFFIX,outlook.office.com,Claude",
    "DOMAIN-SUFFIX,outlook.office365.com,Claude",
    "DOMAIN-SUFFIX,outlook.cloud.microsoft,Claude",
    "DOMAIN-SUFFIX,outlookmobile.com,Claude",
    "DOMAIN-SUFFIX,acompli.net,Claude",
    "DOMAIN-SUFFIX,hotmail.com,Claude",
    "DOMAIN,smtp.office365.com,Claude",
    "DOMAIN,substrate.office.com,Claude",
    "DOMAIN,attachments.office.net,Claude",
    "DOMAIN,notification.m365.svc.cloud.microsoft,Claude",
    "DOMAIN,checkout.office.com,Claude",
    "DOMAIN-SUFFIX,delve.office.com,Claude",
    "DOMAIN,ecs.office.com,Claude",
    "DOMAIN,content.lifecycle.office.net,Claude",
    "DOMAIN,titles.prod.mos.microsoft.com,Claude",
    "DOMAIN,cspv2.core.microsoft,Claude",
    "DOMAIN,graph.microsoft.com,Claude",
    "DOMAIN,login.live.com,Claude",
    "DOMAIN,login.microsoft.com,Claude",
    "DOMAIN-SUFFIX,microsoftonline.com,Claude",
    "DOMAIN-SUFFIX,microsoftonline-p.com,Claude",
    "DOMAIN-SUFFIX,auth.microsoft.com,Claude",
    "DOMAIN-SUFFIX,msftidentity.com,Claude",
    "DOMAIN,login.windows.net,Claude",
    "DOMAIN,account.live.com,Claude",
    "DOMAIN,account.microsoft.com,Claude",
    "DOMAIN,signup.live.com,Claude",
    "DOMAIN-SUFFIX,hip.live.com,Claude",
    "DOMAIN,fpt.live.com,Claude",
    "DOMAIN,fpt.microsoft.com,Claude",
    "DOMAIN,dfp.microsoft.com,Claude",
    "DOMAIN,api.account.microsoft.com,Claude",
    "DOMAIN,myaccount.microsoft.com,Claude",
    "DOMAIN,mysignins.microsoft.com,Claude",
    "DOMAIN,c.live.com,Claude",
    "DOMAIN-SUFFIX,msauth.net,Claude",
    "DOMAIN-SUFFIX,msftauth.net,Claude",
    "DOMAIN-SUFFIX,msauthimages.net,Claude",
    "DOMAIN-SUFFIX,msftauthimages.net,Claude",
    "DOMAIN-SUFFIX,phonefactor.net,Claude",
    "DOMAIN,auth.gfx.ms,Claude",
    "DOMAIN,anthropic.gallery.vsassets.io,Claude",
    "DOMAIN,anthropic.gallerycdn.vsassets.io,Claude",
    "IP-CIDR,160.79.104.0/23,Claude,no-resolve",
    "IP-CIDR,153.61.224.0/22,Claude,no-resolve",
    "IP-CIDR6,2607:6bc0::/48,Claude,no-resolve",
    // 2. OpenAI / ChatGPT / Cursor
    "DOMAIN-SUFFIX,openai.com,ChatGPT",
    "DOMAIN-SUFFIX,chatgpt.com,ChatGPT",
    "DOMAIN-SUFFIX,oaistatic.com,ChatGPT",
    "DOMAIN-SUFFIX,oaiusercontent.com,ChatGPT",
    "DOMAIN-SUFFIX,sora.com,ChatGPT",
    "DOMAIN-SUFFIX,chat.com,ChatGPT",
    "DOMAIN-SUFFIX,chatgpt.livekit.cloud,ChatGPT",
    "DOMAIN-SUFFIX,host.livekit.cloud,ChatGPT",
    "DOMAIN-SUFFIX,turn.livekit.cloud,ChatGPT",
    "DOMAIN,o33249.ingest.us.sentry.io,ChatGPT",
    "DOMAIN,o33249.ingest.sentry.io,ChatGPT",
    "DOMAIN,browser-intake-datadoghq.com,ChatGPT",
    "DOMAIN-SUFFIX,cursor.com,ChatGPT",
    "DOMAIN-SUFFIX,withcursor.com,ChatGPT",
    "DOMAIN-SUFFIX,cursor.sh,ChatGPT",
    "DOMAIN-SUFFIX,cursorapi.com,ChatGPT",
    "DOMAIN-SUFFIX,cursor-cdn.com,ChatGPT",
    "DOMAIN-SUFFIX,anysphere.co,ChatGPT",
    "DOMAIN-SUFFIX,anysphere.inc,ChatGPT",
    // 3. Gemini / Antigravity / Google 共享认证与资源域(避免非 Gemini 受保护进程命中 GEOSITE,google 触发跨组拒绝)
    "DOMAIN-SUFFIX,gemini.google.com,Gemini",
    "DOMAIN-SUFFIX,aistudio.google.com,Gemini",
    "DOMAIN,generativelanguage.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,aiplatform.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,cloudcode-pa.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,daily-cloudcode-pa.googleapis.com,Gemini",
    "DOMAIN-SUFFIX,antigravity-unleash.goog,Gemini",
    "DOMAIN-SUFFIX,deepmind.com,Gemini",
    "DOMAIN-SUFFIX,deepmind.google,Gemini",
    "DOMAIN-SUFFIX,google.com,Gemini",
    "DOMAIN-SUFFIX,google.cn,Gemini",
    "DOMAIN-SUFFIX,googleapis.com,Gemini",
    "DOMAIN-SUFFIX,googleapis.cn,Gemini",
    "DOMAIN-SUFFIX,gstatic.com,Gemini",
    "DOMAIN-SUFFIX,gstatic.cn,Gemini",
    "DOMAIN-SUFFIX,googleusercontent.com,Gemini",
    "DOMAIN-SUFFIX,gvt1.com,Gemini",
    "DOMAIN-SUFFIX,googlesource.com,Gemini",
    "DOMAIN-SUFFIX,golang.org,Gemini",
    "DOMAIN-SUFFIX,pkg.go.dev,Gemini",
    "DOMAIN-SUFFIX,ai.google.dev,Gemini",
    "DOMAIN-SUFFIX,youtube.com,Gemini",
    "DOMAIN-SUFFIX,youtu.be,Gemini",
    "DOMAIN-SUFFIX,ytimg.com,Gemini",
    "DOMAIN-SUFFIX,googlevideo.com,Gemini",
    "DOMAIN-SUFFIX,recaptcha.net,Gemini",
    // 4. Meta Muse / Facebook / Instagram / Threads
    "DOMAIN-SUFFIX,muse.ai,Muse",
    "DOMAIN-SUFFIX,museai.com,Muse",
    "DOMAIN-SUFFIX,meta.ai,Muse",
    "DOMAIN-SUFFIX,meta.com,Muse",
    "DOMAIN-SUFFIX,metaaivm.com,Muse",
    "DOMAIN-SUFFIX,facebook.com,Muse",
    "DOMAIN-SUFFIX,facebook.net,Muse",
    "DOMAIN-SUFFIX,fbcdn.net,Muse",
    "DOMAIN-SUFFIX,fb.com,Muse",
    "DOMAIN-SUFFIX,fb.me,Muse",
    "DOMAIN-SUFFIX,fb.gg,Muse",
    "DOMAIN-SUFFIX,messenger.com,Muse",
    "DOMAIN-SUFFIX,instagram.com,Muse",
    "DOMAIN-SUFFIX,cdninstagram.com,Muse",
    "DOMAIN-SUFFIX,threads.net,Muse",
    "DOMAIN-SUFFIX,threads.com,Muse",
    "DOMAIN-SUFFIX,oculus.com,Muse",
    "DOMAIN-SUFFIX,oculuscdn.com,Muse",
    "DOMAIN-SUFFIX,hatch.club,Muse",
    "DOMAIN-SUFFIX,ecto1.ai,Muse",
    // 5. 受保护进程兜底(必须全部排在所有域名/IP 规则之后，防止跨组自阻断)
    "PROCESS-NAME,claude.exe,Claude",
    "PROCESS-NAME,ChatGPT.exe,ChatGPT",
    "PROCESS-NAME,codex.exe,ChatGPT",
    "PROCESS-NAME,Cursor.exe,ChatGPT",
    "PROCESS-NAME,cursor.exe,ChatGPT",
    "PROCESS-NAME,Antigravity.exe,Gemini",
    "PROCESS-NAME,agy.exe,Gemini",
    "PROCESS-NAME,language_server_windows_x64.exe,Gemini",
    "PROCESS-NAME,Gemini.exe,Gemini",
    "PROCESS-NAME,Muse.Root.exe,Muse"
  ];

  // 全适应 active 全量接管：统一为 url-test / load-balance 注入重型参数
  if (config["proxy-groups"] && Array.isArray(config["proxy-groups"])) {
    config["proxy-groups"].forEach(function(group) {
      if (!group || !group.type) {
        return;
      }

      // 尽量全量启用：凡是支持 adaptive-heavy 的组都加上
      group["adaptive-heavy"] = true;

      if (group.type === "url-test") {
        group["adaptive-mode"] = "active";
        group["adaptive-auto"] = true;
        group["switch-cost-enabled"] = true;
        group["hierarchical-health-check"] = true;

        if (group["adaptive-observe-rounds"] === undefined) {
          group["adaptive-observe-rounds"] = 3;
        }
        if (group["adaptive-success-threshold"] === undefined) {
          group["adaptive-success-threshold"] = 55;
        }
        if (group["adaptive-failure-threshold"] === undefined) {
          group["adaptive-failure-threshold"] = 35;
        }
        if (group["adaptive-cooldown-sec"] === undefined) {
          group["adaptive-cooldown-sec"] = 180;
        }
        if (group["adaptive-stage-cooldown-sec"] === undefined) {
          group["adaptive-stage-cooldown-sec"] = 900;
        }

        if (group["switch-cost-base"] === undefined) {
          group["switch-cost-base"] = 3.0;
        }
        if (group["switch-cost-delay-factor"] === undefined) {
          group["switch-cost-delay-factor"] = 0.003;
        }

        if (group["hierarchical-timeout"] === undefined) {
          group["hierarchical-timeout"] = 3000;
        }
        if (group["hierarchical-jitter"] === undefined) {
          group["hierarchical-jitter"] = 80;
        }
        if (group["hierarchical-fail-streak"] === undefined) {
          group["hierarchical-fail-streak"] = 2;
        }
      }

      if (group.type === "load-balance") {
        group["bandit-mode"] = "active";
        group["bandit-auto"] = true;

        if (group["bandit-observe-rounds"] === undefined) {
          group["bandit-observe-rounds"] = 3;
        }
        if (group["bandit-success-threshold"] === undefined) {
          group["bandit-success-threshold"] = 55;
        }
        if (group["bandit-failure-threshold"] === undefined) {
          group["bandit-failure-threshold"] = 35;
        }
        if (group["bandit-cooldown-sec"] === undefined) {
          group["bandit-cooldown-sec"] = 180;
        }
        if (group["bandit-stage-cooldown-sec"] === undefined) {
          group["bandit-stage-cooldown-sec"] = 900;
        }
      }

      if (group.type === "fallback" && group["score-based"] === undefined) {
        group["score-based"] = true;
      }
    });
  }

  // 遍历所有节点，为没有设置指纹的节点添加默认指纹 (Lumex 1.18+ 弃用了全局 client-fingerprint)
  // 同时强制开启 UDP，防止部分机场节点配置遗漏导致游戏/语音不通
  if (config.proxies && Array.isArray(config.proxies)) {
    config.proxies.forEach(function(proxy) {
      if (proxy.type !== 'direct' && proxy.type !== 'reject') {
        proxy["client-fingerprint"] = proxy["client-fingerprint"] || "chrome";
        if (proxy["udp"] === undefined) {
          proxy["udp"] = true;
        }
      }
    });
  }

  // 按保护清单生成同组 DoH，精确域名不扩大到子域。保留前置的独立策略键。
  const policy = config.dns["nameserver-policy"];
  const dedicated = new Set(Object.keys(policy)
    .filter(key => Array.isArray(policy[key]) && policy[key].every(url => url.endsWith("#Claude")))
    .flatMap(key => key.split(",")));
  const domains = new Set();
  for (const rule of config["protected-rules"]) {
    const [type, host, target] = rule.split(",");
    if (target !== "Claude" || (type !== "DOMAIN" && type !== "DOMAIN-SUFFIX")) continue;
    const key = type === "DOMAIN" ? host : "+." + host;
    if (!dedicated.has(key)) domains.add(key);
  }
  if (domains.size) {
    // 优先于 GeoSite 广告及国内分类，防止受保护域名被其他解析策略截走。
    // YAML 隐式键最多 1024 个字符。按完整域名分段，给引号和转义留出空间。
    const early = {};
    let batch = "";
    for (const domain of domains) {
      if (batch && batch.length + domain.length + 1 > 800) {
        early[batch] = claudeDoH.slice();
        batch = "";
      }
      batch += (batch ? "," : "") + domain;
    }
    early[batch] = claudeDoH.slice();
    config.dns["nameserver-policy"] = { ...early, ...policy };
  }

  return config;
}
