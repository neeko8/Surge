// Surge iOS 5.9+ · 云时代电竞
let title = "云时代电竞";
const page = typeof $response !== "undefined";
const source = page ? "微信页面" : "定时查询";
const prefix = "ysd71917_config_";
const config = typeof $argument === "string" ? $argument.trim() : "1|all|1|1|both";
const settings = config.split("|");
// Older modules pass five fields and expect new-seat alerts only.
const [zones, seats, minText, intervalText, mode, notifyMode = "new"] = settings;
const minimum = Number(minText);
const minutes = Number(intervalText);
const zoneIds = ["6293","6294","6295","6296","6297","6298","6299","6301"];

function selection(input, limit) {
    if (input === "all") return null;
    const values = new Set();
    for (const part of input.split("+")) {
        const match = /^(?:PC)?(\d{1,3})(?:-(?:PC)?(\d{1,3}))?$/i.exec(part);
        if (!match) throw new Error("请用 + 分隔编号，例如 1+3-5");
        const start = Number(match[1]);
        const end = Number(match[2] || match[1]);
        if (start < 1 || end < start || end > limit) throw new Error("编号范围应为 1–" + limit);
        for (let n = start; n <= end; n++) values.add(n);
    }
    return values;
}
let wantedZones, wantedSeats;
const read = key => $persistentStore.read(prefix + key);
const save = (key, value) => $persistentStore.write(value, prefix + key);
const notify = (subtitle, text) => $notification.post(title, subtitle, text);
const referrer = "https://chain36226.tmwanba.com/release210/#/select-seat-new?num=6&phone=&showSelectSeat=1&sss=0&hours=0";
const url = "https://chain36226.tmwanba.com/dingzuo/item?referrer=" + encodeURIComponent(referrer);

function failure(reason, restricted) {
    const key = page ? "pageError" : "timerError";
    if (read(key) !== reason) {
        const delay = Math.max(minutes, restricted ? 30 : 5);
        const next = page ? "请在微信内核对订座页。" :
            "约 " + delay + " 分钟后重试。";
        notify(source + "未获取座位", reason + "。" + next);
    }
    save(key, reason);
    if (!page) save("retry", String(Date.now() + (restricted ? 30 : 5) * 60000));
}

// 仅显示标准化分类和短数字代码，避免把服务端返回的个人信息显示在锁屏上。
function describeError(result) {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
        return "HTTP 200 · JSON 顶层格式异常";
    }
    const code = String(result.code);
    const label = /^-?\d{1,6}$/.test(code) ? "code=" + code :
        result.code == null ? "缺少 code" : "非数字业务码";
    const message = String(result.msg || result.message || "");
    let reason = "业务请求未成功";
    if (/未登录|请登录|请先登录|重新登录|登录失效|登录过期|登录已过期|登陆失效|未登陆|请先登陆|not logged in|login required/i.test(message)) {
        reason = "服务端提示需要登录，微信刷新不会同步登录态";
    } else if (/微信中打开|微信内打开|微信客户端/.test(message)) {
        reason = "服务端要求在微信内打开";
    } else if (/授权|权限|鉴权|unauthorized|forbidden/i.test(message)) {
        reason = "服务端提示授权或权限问题";
    } else if (/频繁|限流|too many requests/i.test(message)) {
        reason = "服务端提示请求过于频繁";
    } else if (/参数|门店|商户/.test(message)) {
        reason = "服务端提示参数或门店问题";
    } else if (code === "0") {
        reason = "data 不是区域列表";
    }
    return "HTTP 200 · " + label + " · " + reason;
}

function inspect(status, body) {
    if (status !== 200) {
        failure("HTTP " + status, status < 500);
        return;
    }
    let result;
    try {
        result = JSON.parse(body);
    } catch (error) {
        failure("HTTP 200 · 响应无法解析为 JSON", true);
        return;
    }
    if (!result || String(result.code) !== "0" || !Array.isArray(result.data)) {
        failure(describeError(result), true);
        return;
    }
    const areas = result.data.filter(row => row && wantedZones.has(zoneIds.indexOf(String(row.id)) + 1));
    const fields = ["on_machine", "off_machine", "subscribe_machine", "lineup_machine", "not_reserve"];
    if (areas.length !== wantedZones.size || new Set(areas.map(a => String(a.id))).size !== wantedZones.size ||
        !areas.every(area => fields.every(field => Array.isArray(area[field])))) {
        failure("区域或状态字段有变化", true);
        return;
    }
    title = "云时代电竞 · " + (areas.length === 1 ? areas[0].name : areas.length + " 个区域");
    const machines = new Set();
    const blocked = new Set();
    const idle = new Set();
    for (const area of areas) {
        for (const field of fields) {
            for (const id of area[field]) {
                if (typeof id !== "string" || !/^PC\d{3}$/.test(id)) {
                    failure("返回的机号格式异常", true);
                    return;
                }
                if (wantedSeats && !wantedSeats.has(Number(id.slice(2)))) continue;
                machines.add(id);
                (field === "off_machine" ? idle : blocked).add(id);
            }
        }
    }
    if (wantedSeats && machines.size !== wantedSeats.size) {
        failure("部分机号不在所选区域，请核对 zones 和 seats", true);
        return;
    }
    if (!machines.size || (notifyMode === "new" && machines.size < minimum)) {
        failure("所选机器总数小于 min_free，请核对设置", true);
        return;
    }
    const free = Array.from(idle).filter(id => !blocked.has(id)).sort();
    const previous = JSON.parse(read("free") || "[]");
    const added = free.filter(id => !previous.includes(id));
    const errorKey = page ? "pageError" : "timerError";
    const recovered = !!read(errorKey);
    const first = !read(page ? "pageOK" : "timerOK");
    save("free", JSON.stringify(free));
    save(page ? "pageOK" : "timerOK", "1");
    save(errorKey, "");
    if (!page) save("retry", "0");
    const threshold = notifyMode === "new" ? " · 提醒下限 " + minimum + " 台" : "";
    const summary = "空闲 " + free.length + "/" + machines.size + " 台" + threshold + "\n" + free.join("、");
    if (first || recovered || notifyMode === "always") {
        notify(source + (recovered ? "已恢复" : "成功"), summary);
    } else if (notifyMode === "change" && (added.length || free.length !== previous.length)) {
        const removed = previous.filter(id => !free.includes(id));
        const changes = [];
        if (added.length) changes.push("新增 " + added.join("、"));
        if (removed.length) changes.push("不再空闲 " + removed.join("、"));
        notify(changes.join(" · "), source + " · " + summary);
    } else if (notifyMode === "new" && free.length >= minimum && added.length) {
        notify("新空位 · " + added.join("、"), source + " · " + summary);
    }
}

function prepare() {
    const versionedConfig = "v2:" + config;
    if (read("config") !== versionedConfig) {
        for (const key of ["pageError","timerError","pageOK","timerOK","free","retry","lastMinute","bad"]) save(key, "");
        save("config", versionedConfig);
    }
    if (!["page","timer","both"].includes(mode) || ![5, 6].includes(settings.length))
        throw new Error("mode 请填 page、timer 或 both");
    if (!["always", "change", "new"].includes(notifyMode))
        throw new Error("notify_mode 请填 always、change 或 new");
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("minutes 请填 1–1440");
    if (!Number.isInteger(minimum) || minimum < 1 || minimum > 86) throw new Error("min_free 请填 1–86");
    wantedZones = selection(zones, 8) || new Set([1,2,3,4,5,6,7,8]);
    wantedSeats = selection(seats, 86);
    return page ? mode !== "timer" : mode !== "page";
}
let enabled = false;
try {
    enabled = prepare();
} catch (error) {
    if (!read("bad")) notify("模块配置有误", error.message);
    save("bad", "1");
}
const minute = Math.floor(Date.now() / 60000);
if (!enabled) {
    $done({});
} else if (page) {
    try {
        inspect(Number($response.status), $response.body);
    } finally {
        $done({});
    }
} else if (Number(read("retry")) > Date.now() || minute - Number(read("lastMinute") || 0) < minutes) {
    $done();
} else {
    save("lastMinute", String(minute));
    $httpClient.get({
        url,
        timeout: 10,
        headers: { Accept: "application/json", "Cache-Control": "no-cache" },
        "auto-redirect": false,
        "auto-cookie": false
    }, (error, response, body) => {
        try {
            if (error || !response) failure("网络请求失败", false);
            else inspect(Number(response.status), body);
        } finally {
            $done();
        }
    });
}
