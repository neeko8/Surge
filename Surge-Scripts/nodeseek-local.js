
/**
 * NodeSeek 本地手动签到工具
 *
 * 兼容 V2 / V3 / V3.1
 * 无需配置模块、Cron 或 argument
 * 直接在 Surge 本地运行
 */

// ==========================================
// 用户配置：只需要修改这里
// ==========================================

// 留空：所有账号签到
// 单个用户名："yema"
// 多个用户名："yema,Alice,Bob"

const USERNAME = "";

// false：固定签到
// true ：随机签到

const RANDOM = false;

// ==========================================
// 以下代码无需修改
// ==========================================

const CONFIG = {
    TITLE: "NodeSeek 手动签到",

    AUTH_KEY: "minis_nodeseek_v2_auth_uid_map",
    LOCK_KEY: "minis_nodeseek_v2_lock",

    ORIGIN: "https://www.nodeseek.com",
    PAGE: "https://www.nodeseek.com/board",

    BOARD_URL:
        "https://www.nodeseek.com/api/attendance/board?page=1",

    SIGN_URL:
        "https://www.nodeseek.com/api/attendance?random=" +
        RANDOM,

    ACCOUNT_DELAY: 3000,
    HTTP_TIMEOUT: 12,
    REQUEST_TIMEOUT: 15000,
    TASK_TIMEOUT: 110000,
    LOCK_TTL: 180000
};

const START_TIME = Date.now();

const DEADLINE =
    START_TIME + CONFIG.TASK_TIMEOUT;

let taskLock = null;

// ==========================================
// 1. 公共工具
// ==========================================

function log(message) {

    console.log(
        "[NodeSeek][" +
        new Date().toLocaleTimeString() +
        "] " + message
    );
}

function sleep(ms) {

    return new Promise(resolve =>
        setTimeout(resolve, ms)
    );
}

function remainingTime() {

    return Math.max(
        0,
        DEADLINE - Date.now()
    );
}

function dayCN() {

    return new Date(
        Date.now() + 8 * 3600000
    ).toISOString().slice(0, 10);
}

function isObject(value) {

    return value !== null &&
        typeof value === "object" &&
        !Array.isArray(value);
}

function has(obj, key) {

    return Object.prototype.hasOwnProperty.call(
        obj,
        key
    );
}

// ==========================================
// 2. 读取本地存储
// ==========================================

function readStore(key) {

    const raw = $persistentStore.read(key);

    if (
        raw === null ||
        raw === undefined ||
        raw === ""
    ) {
        return Object.create(null);
    }

    let data;

    try {
        data = JSON.parse(raw);
    } catch (error) {
        throw new Error("本地存储数据损坏");
    }

    if (!isObject(data)) {
        throw new Error("本地存储结构异常");
    }

    return data;
}

function writeStore(key, value) {

    const success = $persistentStore.write(
        JSON.stringify(value),
        key
    );

    if (success !== true) {
        throw new Error("本地存储写入失败");
    }
}

// ==========================================
// 3. 读取需要签到的账号
// ==========================================

function loadAccounts() {

    const stored = readStore(CONFIG.AUTH_KEY);

    const accounts = Object.keys(stored)
        .map(key => stored[key])
        .filter(isObject);

    if (!accounts.length) {
        throw new Error("本地暂无保存的账号");
    }

    // 支持中英文逗号、分号及换行
    const usernames = [...new Set(
        USERNAME
            .split(/[,，;；\r\n]+/)
            .map(name => name.trim())
            .filter(Boolean)
    )];

    // 用户名留空：所有账号
    if (!usernames.length) {

        return {
            accounts: accounts,
            messages: []
        };
    }

    const selected = [];
    const messages = [];

    for (const name of usernames) {

        const matched = accounts.filter(
            account => account.name === name
        );

        if (matched.length === 0) {

            messages.push(
                name + " ：未找到账号"
            );

        } else if (matched.length > 1) {

            messages.push(
                name + " ：存在同名账号，已跳过"
            );

        } else {

            selected.push(matched[0]);
        }
    }

    return {
        accounts: selected,
        messages: messages
    };
}

// ==========================================
// 4. 签到执行锁
// ==========================================

function acquireLock() {

    const old = readStore(CONFIG.LOCK_KEY);

    const now = Date.now();

    if (
        old.owner &&
        Number(old.until) > now
    ) {

        throw new Error(
            "已有签到任务正在运行，本次跳过"
        );
    }

    const lock = {
        owner:
            "manual-" +
            now + "-" +
            Math.random().toString(36).slice(2),

        until: now + CONFIG.LOCK_TTL
    };

    writeStore(CONFIG.LOCK_KEY, lock);

    const current = readStore(CONFIG.LOCK_KEY);

    if (current.owner !== lock.owner) {

        throw new Error("获取签到执行锁失败");
    }

    return lock;
}

function checkLock() {

    const current = readStore(CONFIG.LOCK_KEY);

    if (
        !taskLock ||
        current.owner !== taskLock.owner ||
        Number(current.until) <= Date.now()
    ) {

        throw new Error(
            "执行锁已失效，停止发送请求"
        );
    }
}

function releaseLock() {

    if (!taskLock) return;

    const current = readStore(CONFIG.LOCK_KEY);

    if (current.owner === taskLock.owner) {

        writeStore(CONFIG.LOCK_KEY, {
            owner: "",
            until: 0
        });
    }

    taskLock = null;
}

// ==========================================
// 5. 检查 Cookie 和 User-Agent
// ==========================================

function validateAccount(account) {

    if (
        typeof account.cookie !== "string" ||
        !account.cookie.trim() ||
        /[\r\n\x00]/.test(account.cookie)
    ) {

        throw new Error("Cookie 格式无效");
    }

    if (
        typeof account.ua !== "string" ||
        !account.ua.trim() ||
        /[\r\n\x00]/.test(account.ua)
    ) {

        throw new Error("User-Agent 缺失或无效");
    }
}

// ==========================================
// 6. HTTP 请求
// ==========================================

function request(account, method, url, today) {

    return new Promise((resolve, reject) => {

        try {

            checkLock();

            if (dayCN() !== today) {
                throw new Error(
                    "北京时间日期已变化"
                );
            }

            if (remainingTime() <= 1000) {
                throw new Error(
                    "任务剩余时间不足"
                );
            }

        } catch (error) {

            reject(error);
            return;
        }

        let finished = false;

        const timeout = Math.min(
            CONFIG.REQUEST_TIMEOUT,
            remainingTime()
        );

        const timer = setTimeout(() => {

            complete(
                new Error(
                    method +
                    " 请求超时，结果未确认"
                )
            );

        }, timeout);

        function complete(error, result) {

            if (finished) return;

            finished = true;

            clearTimeout(timer);

            if (error) {

                reject(error);

            } else {

                resolve(result);
            }
        }

        const options = {

            url: url,

            headers: {
                "Cookie": account.cookie,
                "User-Agent": account.ua,
                "Origin": CONFIG.ORIGIN,
                "Referer": CONFIG.PAGE,
                "Accept": "application/json"
            },

            timeout: Math.min(
                CONFIG.HTTP_TIMEOUT,
                Math.max(
                    1,
                    Math.floor(timeout / 1000)
                )
            ),

            "auto-redirect": false,
            "auto-cookie": false
        };

        log(
            account.name +
            "：" + method + " " + url
        );

        try {

            const fn =
                $httpClient[method.toLowerCase()];

            fn.call(
                $httpClient,
                options,

                (error, response, body) => {

                    if (finished) return;

                    try {

                        checkLock();

                        if (error) {

                            throw new Error(
                                method + " 网络请求失败"
                            );
                        }

                        const status = Number(
                            response &&
                            (
                                response.status ||
                                response.statusCode
                            )
                        );

                        log(
                            account.name +
                            "：HTTP " + status
                        );

                        complete(null, {
                            status: status,
                            body: body
                        });

                    } catch (error) {

                        complete(error);
                    }
                }
            );

        } catch (error) {

            complete(
                new Error("无法发送 HTTP 请求")
            );
        }
    });
}

// ==========================================
// 7. 解析 HTTP 响应
// ==========================================

function parseResponse(response) {

    const status = response.status;

    if (status === 401) {
        throw new Error("登录态失效，请重新登录");
    }

    if (status === 403) {
        throw new Error(
            "网站拒绝请求或需要安全验证"
        );
    }

    if (status === 429) {
        throw new Error("请求频率受限");
    }

    if (status >= 300 && status < 400) {
        throw new Error("接口发生跳转，请重新登录");
    }

    if (!(status >= 200 && status < 300)) {
        throw new Error("HTTP " + status);
    }

    let json;

    try {

        json = JSON.parse(response.body);

    } catch (error) {

        throw new Error("服务器未返回有效 JSON");
    }

    if (!isObject(json)) {

        throw new Error("服务器响应结构异常");
    }

    return json;
}

// ==========================================
// 8. 解析签到状态
// ==========================================

function parseAttendance(response) {

    const json = parseResponse(response);

    const message = String(json.message || "");

    if (
        /wrong page|未登录|尚未登录|请先登录|登录(?:已)?(?:失效|过期)|unauthorized|forbidden/i
            .test(message)
    ) {

        throw new Error("登录态失效或需要网站验证");
    }

    if (
        json.success === false ||
        has(json, "error") ||
        has(json, "errors") ||
        (
            has(json, "success") &&
            typeof json.success !== "boolean"
        ) ||
        (
            has(json, "code") &&
            json.code !== 0 &&
            json.code !== 200
        ) ||
        /\berror\b|\bfail(?:ed|ure)?\b|拒绝|异常|错误|denied|expired|login\s+required/i
            .test(message)
    ) {

        throw new Error("签到状态查询失败");
    }

    if (!has(json, "record")) {

        throw new Error("响应缺少签到记录");
    }

    // 今日尚未签到
    if (json.record === null) {

        return {
            signed: false,
            gain: null
        };
    }

    if (!isObject(json.record)) {

        throw new Error("签到记录格式异常");
    }

    const gain = json.record.gain;

    // 今日已经签到
    return {
        signed: true,

        gain:
            typeof gain === "number" &&
            Number.isFinite(gain) &&
            gain >= 0
                ? gain
                : null
    };
}

// ==========================================
// 9. 验证 POST 签到响应
// ==========================================

function verifyPost(response) {

    const json = parseResponse(response);

    if (
        json.success !== true ||
        has(json, "error") ||
        has(json, "errors")
    ) {

        throw new Error(
            "签到接口未确认成功"
        );
    }
}

// ==========================================
// 10. 单账号签到
// ==========================================

async function signOne(account, today) {

    validateAccount(account);

    // 第一步：实时查询签到状态

    log(
        account.name +
        "：查询签到状态"
    );

    const state = parseAttendance(
        await request(
            account,
            "GET",
            CONFIG.BOARD_URL,
            today
        )
    );

    // 已经签到，不重复请求 POST
    if (state.signed) {

        return {
            status: "already",
            gain: state.gain
        };
    }

    // 为 POST 和后续验证预留时间
    if (
        remainingTime() <
        CONFIG.REQUEST_TIMEOUT * 2
    ) {

        return {
            status: "deferred",
            message: "任务剩余时间不足，未提交签到"
        };
    }

    // 第二步：执行签到

    log(
        account.name +
        "：执行" +
        (RANDOM ? "随机签到" : "固定签到")
    );

    try {

        verifyPost(
            await request(
                account,
                "POST",
                CONFIG.SIGN_URL,
                today
            )
        );

    } catch (error) {

        // POST 结果不明确时不自动重试
        // 避免重复提交

        return {
            status: "unconfirmed",
            message:
                error.message +
                "，请确认网站签到状态"
        };
    }

    // 第三步：验证实际签到结果

    log(
        account.name +
        "：验证签到结果"
    );

    try {

        const verified = parseAttendance(
            await request(
                account,
                "GET",
                CONFIG.BOARD_URL,
                today
            )
        );

        if (!verified.signed) {

            throw new Error(
                "未查询到签到记录"
            );
        }

        return {
            status: "success",
            gain: verified.gain
        };

    } catch (error) {

        return {
            status: "unconfirmed",
            message:
                "已提交签到，结果未确认：" +
                error.message
        };
    }
}

// ==========================================
// 11. 通知文案
// ==========================================

function formatResult(account, result) {

    const prefix =
        (account.name || "未知账号") + " ：";

    const gain = result.gain != null
        ? " +" + result.gain
        : "";

    switch (result.status) {

        case "success":

            return prefix +
                "签到成功" + gain;

        case "already":

            return prefix +
                "今日已签到" + gain;

        case "deferred":

            return prefix +
                result.message;

        case "unconfirmed":

            return prefix +
                "签到未确认 - " +
                result.message;

        default:

            return prefix +
                "签到失败 - " +
                (result.message || "未知错误");
    }
}

// ==========================================
// 12. 主任务：多账号签到
// ==========================================

async function main() {

    const lines = [];

    try {

        log("本地手动签到任务启动");

        log(
            "签到模式：" +
            (RANDOM ? "随机签到" : "固定签到")
        );

        const selected = loadAccounts();

        const accounts = selected.accounts;

        lines.push(...selected.messages);

        log(
            "本次签到账号数：" +
            accounts.length
        );

        if (accounts.length > 0) {

            // 防止与定时签到任务同时运行
            taskLock = acquireLock();

            const today = dayCN();

            for (
                let i = 0;
                i < accounts.length;
                i++
            ) {

                const account = accounts[i];

                let result;

                log(
                    "处理账号 " +
                    (i + 1) + "/" +
                    accounts.length +
                    "：" + account.name
                );

                if (
                    remainingTime() <
                    CONFIG.REQUEST_TIMEOUT
                ) {

                    result = {
                        status: "deferred",
                        message: "任务剩余时间不足，未执行"
                    };

                } else {

                    try {

                        result = await signOne(
                            account,
                            today
                        );

                    } catch (error) {

                        result = {
                            status: "failed",
                            message: error.message
                        };
                    }
                }

                const line = formatResult(
                    account,
                    result
                );

                lines.push(line);

                log(line);

                // 账号之间间隔3秒
                if (
                    i + 1 < accounts.length &&
                    remainingTime() >
                    CONFIG.ACCOUNT_DELAY + 1000
                ) {

                    await sleep(
                        CONFIG.ACCOUNT_DELAY
                    );
                }
            }
        }

    } catch (error) {

        lines.push(
            error.message || "脚本执行异常"
        );

    } finally {

        // 释放执行锁
        try {

            releaseLock();

        } catch (error) {

            lines.push("警告：执行锁释放失败");
        }

        // 计算执行时间
        const elapsed = (
            (Date.now() - START_TIME) / 1000
        ).toFixed(1);

        if (!lines.length) {

            lines.push("没有需要签到的账号");
        }

        lines.push(
            "\n运行耗时：" +
            elapsed +
            " 秒"
        );

        const message = lines.join("\n");

        log(message);

        // 无论成功或失败，均发送通知
        try {

            $notification.post(
                CONFIG.TITLE,
                "",
                message,
                { url: CONFIG.PAGE }
            );

        } finally {

            $done();
        }
    }
}

main();
