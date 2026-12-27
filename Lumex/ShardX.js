// 在 Lumex_active.js 后执行。路由器构建时自动应用，电脑可单独启用此覆写。
// 工作目录的 proxy_providers/shardx-us-pa.yaml 只放一个名叫 ShardX·美国·宾州 的 SOCKS5 节点。
// 在私有文件中设置 dialer-proxy: REJECT，由下面六个代理集分别指定真正的跳板。
// 账号、密码与端口只保存在设备上。出口 65.86.231.62 是 Claude 机房判据的唯一例外。
function main(config) {
  const groups = config["proxy-groups"];
  const providers = config["proxy-providers"];
  const regions = ["台湾", "香港", "日本", "韩国", "新加坡", "台北2"];
  const uses = regions.map(function (region) {
    const name = "跳板·" + region;
    const jump = groups.find(g => g.name === name);
    if (!jump || jump.type !== "fallback" || jump["empty-fallback"] !== "REJECT" ||
        (jump.proxies || []).length || (jump.use || []).join() !== "组合机场" ||
        jump["include-all"] || jump["include-all-providers"] || jump["include-all-proxies"]) {
      throw new Error(name + " 缺失或跳板来源已改变");
    }
    const key = "ShardX美国经" + region;
    providers[key] = {
      type: "file",
      path: "./proxy_providers/shardx-us-pa.yaml",
      filter: "^ShardX·美国·宾州$",
      override: { "dialer-proxy": name, "additional-prefix": "中转·" + region + "-" },
      "health-check": {
        enable: true, url: "https://www.gstatic.com/generate_204",
        interval: 240, "expected-status": "204", hierarchical: true,
        "hierarchical-timeout": 3000, "hierarchical-fail-streak": 2, "hierarchical-jitter": 80
      },
      "adaptive-heavy": true
    };
    return key;
  });
  for (const name of ["Gemini", "ChatGPT", "Claude", "Muse"]) {
    const group = groups.find(g => g.name === name);
    if (!group || group.type !== "url-test") throw new Error(name + " 组缺失或类型改变");
    for (const key of ["proxies", "include-all", "include-all-providers", "include-all-proxies", "exclude-filter", "exclude-type"]) {
      delete group[key];
    }
    group.use = uses.slice();
    group.filter = "^中转·(" + regions.join("|") + ")-ShardX·美国·宾州$";
    group["empty-fallback"] = "REJECT";
    // 组级时限包含通过跳板建连和读取服务判据正文的时间。
    group.timeout = 15000;
    for (const check of group.urls || []) {
      delete check["mismatch-fallback"];
    }
    if (name === "Claude" || name === "ChatGPT") {
      const trace = group.urls.find(check => check.url.endsWith("/cdn-cgi/trace"));
      if (!trace || trace["on-mismatch"] !== "reject") throw new Error(name + " 缺少出口检查");
      trace["expected-body"] = name === "Claude"
        ? "(?m)^ip=65[.]86[.]231[.]62\\r?$[\\s\\S]*?^loc=US\\r?$"
        : "(?m)^loc=US$";
    }
    if (name === "Claude") {
      const isp = group.urls.find(check => check.url.startsWith("https://sg.ipapi.is/"));
      const original = '(?=[\\s\\S]*"is_datacenter":\\s*false)';
      const exact = '(?=[\\s\\S]*"ip":\\s*"65[.]86[.]231[.]62")';
      if (!isp || isp["on-mismatch"] !== "reject" ||
          !(isp["expected-body"].includes(original) || isp["expected-body"].includes(exact))) {
        throw new Error("Claude 的 ISP 判据已改变，请检查出口例外");
      }
      // 仍要求 ISP、非 VPN、非代理、无滥用及个位数风险分。
      isp["expected-body"] = isp["expected-body"].replace(original, exact);
    }
  }
  return config;
}
