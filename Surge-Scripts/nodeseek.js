
/**
 * NodeSeek V3 多账号自动签到
 *
 * 功能：
 * - UID 多账号管理
 * - Cookie 自动抓取及更新
 * - 手动 Cookie 优先
 * - 固定签到 / 随机签到
 * - GET → POST → GET 签到验证
 * - 每日执行去重
 * - 任务执行锁
 * - 单账号异常隔离
 * - 任务超时控制
 * - 保留真实签到结果
 * - 自动签到始终通知
 * - 通知仅显示用户名
 */

(function () {
    'use strict';

    // ==================================================
    // 1. 全局配置
    // ==================================================

    const CONFIG = {
        VERSION: '3.0',
        ORIGIN: 'https://www.nodeseek.com',
        PAGE: 'https://www.nodeseek.com/board',
        BOARD: 'https://www.nodeseek.com/api/attendance/board?page=1',

        PREFIX: 'minis_nodeseek_v2_',

        // Surge 模块总超时为 120 秒
        // 内部预留 10 秒用于通知及退出
        TASK_TIMEOUT: 110000,

        // HTTP 请求超时
        HTTP_TIMEOUT: 12,
        REQUEST_TIMEOUT: 15000,

        // 多账号之间的执行间隔
        ACCOUNT_DELAY: 3000,

        // 执行锁有效时间
        LOCK_TTL: 180000,

        // 单账号最多执行三次 HTTP 请求
        ACCOUNT_BUDGET: 45000,

        FALLBACK_UA:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ' +
            'AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
    };

    const KEYS = {
        AUTH: CONFIG.PREFIX + 'auth_uid_map',
        STATE: CONFIG.PREFIX + 'state_uid_map',
        DAILY: CONFIG.PREFIX + 'daily',
        LOCK: CONFIG.PREFIX + 'lock'
    };

    const START_TIME = Date.now();

    const DEADLINE =
        START_TIME + CONFIG.TASK_TIMEOUT;

    const IS_HTTP =
        typeof $request !== 'undefined';

    let ended = false;
    let cfg = null;


    // ==================================================
    // 2. 公共工具函数
    // ==================================================

    function has(obj, key) {
        return Object.prototype.hasOwnProperty.call(
            obj,
            key
        );
    }

    function isObject(value) {
        return value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value);
    }

    function createError(code, message) {
        const error = new Error(message);
        error.nsCode = code;
        return error;
    }

    function failureResult(error, fallback) {
        return {
            status: 'failed',
            code: error && error.nsCode
                ? error.nsCode
                : 'internal_error',

            message: error && error.nsCode
                ? error.message
                : fallback || '脚本执行异常'
        };
    }

    function sleep(ms) {
        return new Promise(resolve => {
            setTimeout(resolve, ms);
        });
    }

    function dayCN() {
        return new Date(
            Date.now() + 8 * 3600000
        ).toISOString().slice(0, 10);
    }

    function elapsed() {
        return (
            (Date.now() - START_TIME) / 1000
        ).toFixed(1);
    }

    function remainingTime() {
        return Math.max(
            0,
            DEADLINE - Date.now()
        );
    }


    // ==================================================
    // 3. 日志及通知
    // ==================================================

    function log(message, level = 'INFO') {
        const time = new Date()
            .toLocaleTimeString();

        console.log(
            '[NodeSeek]' +
            '[' + time + ']' +
            '[' + level + '] ' +
            message
        );
    }

    function notify(message) {
        log('通知内容：\n' + message);

        try {
            $notification.post(
                'NodeSeek 鸡腿签到',
                '',
                message,
                {
                    url: CONFIG.PAGE
                }
            );
        } catch (error) {
            log('通知发送异常', 'ERROR');
        }
    }

    function finish(result) {
        if (ended) return;

        ended = true;

        $done(
            IS_HTTP
                ? {}
                : result || {}
        );
    }


    // ==================================================
    // 4. 持久化存储
    // ==================================================

    const Store = {

        read(key) {
            let raw;

            try {
                raw = $persistentStore.read(key);
            } catch (error) {
                throw createError(
                    'storage_read_failed',
                    '本地存储读取失败：' + key
                );
            }

            // 数据不存在
            if (
                raw === null ||
                raw === undefined ||
                raw === ''
            ) {
                return null;
            }

            // 数据损坏时不允许当作空数据处理
            try {
                return JSON.parse(raw);
            } catch (error) {
                throw createError(
                    'storage_corrupted',
                    '本地存储数据损坏：' + key
                );
            }
        },

        write(key, value) {
            try {
                return $persistentStore.write(
                    JSON.stringify(value),
                    key
                ) === true;
            } catch (error) {
                log(
                    '本地存储写入失败：' + key,
                    'ERROR'
                );

                return false;
            }
        },

        map(key) {
            const value = this.read(key);

            if (value === null) {
                return Object.create(null);
            }

            if (!isObject(value)) {
                throw createError(
                    'storage_corrupted',
                    '本地存储结构异常：' + key
                );
            }

            return Object.assign(
                Object.create(null),
                value
            );
        }
    };


    // ==================================================
    // 5. 模块参数解析
    // ==================================================

    function parseBoolean(value, label) {
        if (value === 'true') {
            return true;
        }

        if (value === 'false') {
            return false;
        }

        throw createError(
            'bad_config',
            label + '仅支持 true 或 false'
        );
    }

    function parseArguments() {

        const args = String(
            typeof $argument === 'string'
                ? $argument
                : ''
        ).split('|');

        if (args.length < 7) {
            throw createError(
                'bad_config',
                '模块参数不完整，请检查模块配置'
            );
        }

        const c = {
            mode: args[0],

            auto: parseBoolean(
                args[1].trim(),
                '开启自动签到'
            ),

            capture: parseBoolean(
                args[2].trim(),
                '开启Cookie抓取'
            ),

            time: args[3]
                .trim()
                .replace(/\s+/g, ' '),

            notifyFail: parseBoolean(
                args[4].trim(),
                '开启失败通知'
            ),

            random: parseBoolean(
                args[5].trim(),
                '随机签到'
            ),

            manual: args
                .slice(6)
                .join('|')
                .trim()
        };

        // 保留原版每日固定时间执行限制
        if (
            !/^(?:[0-5]?\d) (?:[01]?\d|2[0-3]) \* \* \*$/
                .test(c.time)
        ) {
            throw createError(
                'bad_config',
                '签到时间须为每日一次，例如 15 8 * * *'
            );
        }

        if (
            c.mode !== 'auto' &&
            c.mode !== 'capture'
        ) {
            throw createError(
                'bad_config',
                '脚本入口无效'
            );
        }

        if (
            c.manual === '-' ||
            c.manual === '""'
        ) {
            c.manual = '';
        }

        return c;
    }


    // ==================================================
    // 6. Cookie 及 User-Agent 工具
    // ==================================================

    function validUA(value) {
        return typeof value === 'string' &&
            value.length > 0 &&
            value.length <= 1024 &&
            !/[\r\n\x00]/.test(value);
    }

    function getHeader(headers, name) {

        if (
            !headers ||
            typeof headers !== 'object'
        ) {
            return '';
        }

        name = name.toLowerCase();

        if (Array.isArray(headers)) {

            return headers
                .filter(item =>
                    item &&
                    String(item.field)
                        .toLowerCase() === name
                )
                .map(item =>
                    String(item.value)
                )
                .join('; ');
        }

        const key = Object.keys(headers)
            .find(item =>
                item.toLowerCase() === name
            );

        if (!key) return '';

        return Array.isArray(headers[key])
            ? headers[key].join('; ')
            : String(headers[key] || '');
    }

    /**
     * 保留 V2 Cookie 指纹计算方式
     */
    function fingerprint(value) {

        let x = 2166136261;
        let y = 5381;

        for (
            let i = 0;
            i < value.length;
            i++
        ) {
            const code = value.charCodeAt(i);

            x = Math.imul(
                x ^ code,
                16777619
            ) >>> 0;

            y = (
                (y * 33) ^ code
            ) >>> 0;
        }

        return x.toString(16) +
            '-' +
            y.toString(16) +
            '-' +
            value.length;
    }

    function parseCookie(raw) {

        const cookie =
            typeof raw === 'string'
                ? raw.trim()
                    .replace(/^cookie\s*:\s*/i, '')
                : '';

        if (
            !cookie ||
            cookie.length > 16384 ||
            /[\r\n\x00]/.test(cookie)
        ) {
            throw createError(
                'bad_cookie',
                'Cookie 格式无效'
            );
        }

        const parts = cookie
            .split(';')
            .map(item => item.trim())
            .filter(Boolean);

        const invalid = parts.some(
            item =>
                !/^[^=;,\s]+=[^;\r\n]*$/
                    .test(item)
        );

        const hasValue = parts.some(
            item =>
                item.indexOf('=') <
                item.length - 1
        );

        if (
            !parts.length ||
            invalid ||
            !hasValue
        ) {
            throw createError(
                'bad_cookie',
                'Cookie 内容无效'
            );
        }

        // 优先使用 session、smac 计算指纹
        const stable = parts.filter(
            item =>
                /^(?:session|smac)=.+$/
                    .test(item)
        );

        const source = (
            stable.length
                ? stable
                : parts
        )
            .slice()
            .sort()
            .join(';');

        return {
            cookie: cookie,
            tag: fingerprint(source)
        };
    }


    // ==================================================
    // 7. 多账号管理
    // ==================================================

    function loadAccounts(c) {

        const stored = Store.map(KEYS.AUTH);

        const accounts = [];

        const seen = Object.create(null);

        function add(account) {

            if (seen[account.key]) {
                return;
            }

            seen[account.key] = true;

            accounts.push(account);
        }

        // ----------------------------------------------
        // 7.1 手动 Cookie 优先
        // ----------------------------------------------

        if (c.manual) {

            const items = c.manual
                .split('|||')
                .map(item => item.trim())
                .filter(Boolean);

            items.forEach((item, index) => {

                let alias = '';
                let raw = item;

                const eq = item.indexOf('=');
                const semi = item.indexOf(';');

                if (
                    eq > 0 &&
                    (semi < 0 || eq < semi)
                ) {

                    const first = item
                        .slice(0, eq)
                        .trim();

                    const knownCookie =
                        /^(?:smac|session|cf_clearance|__cf_bm|_ga|_gid|pjwt|hmti_|colorscheme)$/i
                            .test(first);

                    if (!knownCookie) {
                        alias = first;

                        raw = item
                            .slice(eq + 1)
                            .trim();
                    }
                }

                const name =
                    alias ||
                    '手动#' + (index + 1);

                try {

                    const value =
                        parseCookie(raw);

                    let ua = CONFIG.FALLBACK_UA;

                    // 尝试复用之前保存的 UA
                    Object.keys(stored)
                        .forEach(key => {

                            const account =
                                stored[key];

                            if (
                                account &&
                                account.tag === value.tag &&
                                validUA(account.ua)
                            ) {
                                ua = account.ua;
                            }
                        });

                    add({
                        key: 'manual_' +
                            (alias || value.tag),

                        name: name,
                        uid: '',
                        cookie: value.cookie,
                        tag: value.tag,
                        ua: ua
                    });

                } catch (error) {

                    // 单账号异常隔离
                    add({
                        key: 'manual_' +
                            (
                                alias ||
                                'invalid_' + index
                            ),

                        name: name,
                        uid: '',
                        invalid: true,

                        error: failureResult(
                            error,
                            'Cookie 格式无效'
                        )
                    });
                }
            });

            if (accounts.length) {

                log(
                    '使用手动 Cookie，共 ' +
                    accounts.length +
                    ' 个账号'
                );

                return accounts;
            }
        }

        // ----------------------------------------------
        // 7.2 读取本地 UID 账号
        // ----------------------------------------------

        Object.keys(stored).forEach(key => {

            const account = stored[key];

            if (!isObject(account)) {
                return;
            }

            const base = {
                key: account.key || key,

                name: account.name ||
                    (
                        '账号#' +
                        (accounts.length + 1)
                    ),

                uid: account.uid || '',

                ua: validUA(account.ua)
                    ? account.ua
                    : CONFIG.FALLBACK_UA
            };

            try {

                const value = parseCookie(
                    account.cookie
                );

                add({
                    ...base,
                    cookie: value.cookie,
                    tag: value.tag
                });

            } catch (error) {

                // 一个 Cookie 损坏，不影响其他账号
                add({
                    ...base,
                    invalid: true,

                    error: failureResult(
                        error,
                        'Cookie 格式无效'
                    )
                });
            }
        });

        if (!accounts.length) {
            throw createError(
                'no_cookie',
                '尚无 Cookie，请访问个人设置页重新抓取'
            );
        }

        log(
            '读取本地账号，共 ' +
            accounts.length +
            ' 个'
        );

        return accounts;
    }


    // ==================================================
    // 8. Cookie 自动抓取
    // ==================================================

    function capture(c) {

        if (!c.capture) {
            return;
        }

        const request = $request;

        const url = String(
            request && request.url || ''
        );

        const match = url.match(
            /^https:\/\/www\.nodeseek\.com\/api\/account\/getInfo\/(\d+)\?/i
        );

        if (
            !request ||
            !/^GET$/i.test(
                String(request.method || '')
            ) ||
            !match ||
            !/(?:[?&])signature=1(?:&|$)/
                .test(url) ||
            !/(?:[?&])phone=1(?:&|$)/
                .test(url)
        ) {
            return;
        }

        if (
            typeof $response === 'undefined' ||
            !$response
        ) {
            return;
        }

        const status = Number(
            $response.status ||
            $response.statusCode
        );

        if (
            status < 200 ||
            status >= 300 ||
            !Number.isFinite(status)
        ) {
            return;
        }

        let body;

        try {
            body = JSON.parse(
                $response.body
            );
        } catch (error) {
            return;
        }

        if (
            !body ||
            body.success !== true ||
            !isObject(body.detail)
        ) {
            return;
        }

        const uid =
            body.detail.member_id == null
                ? ''
                : String(
                    body.detail.member_id
                ).trim();

        const name =
            body.detail.member_name == null
                ? ''
                : String(
                    body.detail.member_name
                ).trim();

        if (!uid) return;

        // 检查 URL 中的 UID 与响应 UID 是否一致
        if (match[1] !== uid) {

            log(
                '抓取接口 UID 不一致，忽略本次抓取',
                'WARN'
            );

            return;
        }

        const raw = getHeader(
            request.headers,
            'cookie'
        );

        const ua = getHeader(
            request.headers,
            'user-agent'
        );

        if (
            !raw ||
            !validUA(ua)
        ) {
            return;
        }

        let value;

        try {
            value = parseCookie(raw);
        } catch (error) {
            log(
                '抓取到无效 Cookie',
                'WARN'
            );

            return;
        }

        const key = 'uid_' + uid;

        const accounts = Store.map(
            KEYS.AUTH
        );

        const previous = accounts[key];

        const username = name || 'UID:' + uid;

        // Cookie、UA、用户名均未变化
        // 不重复保存，不重复通知
        if (
            previous &&
            previous.cookie === value.cookie &&
            previous.ua === ua &&
            previous.name === username
        ) {
            log(
                username +
                '：Cookie 未变化'
            );

            return;
        }

        accounts[key] = {
            key: key,
            uid: uid,
            name: username,
            cookie: value.cookie,
            tag: value.tag,
            ua: ua,
            at: Date.now()
        };

        if (
            !Store.write(
                KEYS.AUTH,
                accounts
            )
        ) {
            throw createError(
                'storage_failed',
                'Cookie 保存失败'
            );
        }

        const action = previous
            ? '已更新账号：'
            : '已收录账号：';

        notify(
            action + username +
            '\n当前共保存 ' +
            Object.keys(accounts).length +
            ' 个账号'
        );
    }


    // ==================================================
    // 9. 执行锁管理
    // ==================================================

    const Lock = {

        acquire() {

            const now = Date.now();

            const old = Store.map(
                KEYS.LOCK
            );

            if (
                Number.isFinite(old.until) &&
                old.until > now
            ) {

                if (
                    old.until >
                    now + CONFIG.LOCK_TTL
                ) {
                    throw createError(
                        'lock_invalid',
                        '本地执行锁时间异常'
                    );
                }

                return null;
            }

            const lock = {
                owner:
                    now +
                    '-' +
                    Math.random()
                        .toString(36)
                        .slice(2),

                until:
                    now + CONFIG.LOCK_TTL
            };

            if (
                !Store.write(
                    KEYS.LOCK,
                    lock
                )
            ) {
                throw createError(
                    'storage_failed',
                    '无法写入任务执行锁'
                );
            }

            const check = Store.map(
                KEYS.LOCK
            );

            return check.owner === lock.owner
                ? lock
                : null;
        },

        owns(lock) {

            const current = Store.map(
                KEYS.LOCK
            );

            return current.owner === lock.owner &&
                Number.isFinite(current.until) &&
                current.until > Date.now();
        },

        assert(lock) {

            if (!this.owns(lock)) {
                throw createError(
                    'lock_lost',
                    '执行锁已失效，停止发送请求'
                );
            }
        },

        release(lock) {

            try {

                const current = Store.map(
                    KEYS.LOCK
                );

                if (
                    current.owner !== lock.owner
                ) {
                    return true;
                }

                const ok = Store.write(
                    KEYS.LOCK,
                    {
                        owner: '',
                        until: 0
                    }
                );

                if (!ok) {
                    log(
                        '执行锁释放失败',
                        'WARN'
                    );
                }

                return ok;

            } catch (error) {

                log(
                    '执行锁释放异常',
                    'WARN'
                );

                return false;
            }
        }
    };


    // ==================================================
    // 10. HTTP 请求封装
    // ==================================================

    function httpRequest(
        account,
        lock,
        method,
        url
    ) {

        return new Promise(
            (resolve, reject) => {

                // 所有请求发送前检查执行锁
                try {

                    Lock.assert(lock);

                    if (
                        remainingTime() <= 1000
                    ) {
                        throw createError(
                            'task_timeout',
                            '任务剩余时间不足，停止发送请求'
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

                const timer = setTimeout(
                    () => {

                        complete(
                            createError(
                                'network_timeout',
                                '请求超时，结果未确认，未自动重试'
                            )
                        );

                    },
                    timeout
                );

                function complete(error, data) {

                    if (
                        finished ||
                        ended
                    ) {
                        return;
                    }

                    finished = true;

                    clearTimeout(timer);

                    if (error) {
                        reject(error);
                    } else {
                        resolve(data);
                    }
                }

                try {

                    const fn =
                        $httpClient[
                            method.toLowerCase()
                        ];

                    if (
                        typeof fn !== 'function'
                    ) {

                        complete(
                            createError(
                                'api_unavailable',
                                'Surge 不支持该 HTTP 方法'
                            )
                        );

                        return;
                    }

                    log(
                        account.name +
                        '：' + method +
                        ' ' + url
                    );

                    fn.call(
                        $httpClient,
                        {
                            url: url,

                            headers: {
                                Cookie: account.cookie,

                                'User-Agent':
                                    account.ua,

                                Origin:
                                    CONFIG.ORIGIN,

                                Referer:
                                    CONFIG.PAGE,

                                Accept:
                                    'application/json'
                            },

                            timeout: Math.min(
                                CONFIG.HTTP_TIMEOUT,
                                Math.max(
                                    1,
                                    Math.floor(
                                        timeout / 1000
                                    )
                                )
                            ),

                            'auto-redirect': false,
                            'auto-cookie': false
                        },

                        (error, response, body) => {

                            if (
                                finished ||
                                ended
                            ) {
                                return;
                            }

                            try {

                                // 响应返回后再次检查锁
                                Lock.assert(lock);

                                if (error) {

                                    complete(
                                        createError(
                                            'network_error',
                                            '网络请求失败，未自动重试'
                                        )
                                    );

                                    return;
                                }

                                const status =
                                    Number(
                                        response &&
                                        (
                                            response.status ||
                                            response.statusCode
                                        )
                                    );

                                log(
                                    account.name +
                                    '：HTTP ' +
                                    status
                                );

                                complete(
                                    null,
                                    {
                                        status: status,
                                        body: body
                                    }
                                );

                            } catch (error) {
                                complete(error);
                            }
                        }
                    );

                } catch (error) {

                    complete(
                        createError(
                            'network_error',
                            '无法发送网络请求'
                        )
                    );
                }
            }
        );
    }


    // ==================================================
    // 11. HTTP 响应解析
    // ==================================================

    function parseResponse(response) {

        const status = response.status;

        if (
            status >= 300 &&
            status < 400
        ) {
            throw createError(
                'redirect',
                '接口发生跳转，请重新登录'
            );
        }

        switch (status) {

            case 401:
                throw createError(
                    'unauthorized',
                    '登录态失效，请重新登录'
                );

            case 403:
                throw createError(
                    'forbidden',
                    '网站拒绝请求或需要安全验证'
                );

            case 429:
                throw createError(
                    'rate_limited',
                    '请求频率受限，未自动重试'
                );
        }

        if (
            !Number.isFinite(status) ||
            status < 200 ||
            status >= 300
        ) {
            throw createError(
                'http_error',
                'HTTP ' +
                (
                    Number.isFinite(status)
                        ? status
                        : '未知'
                )
            );
        }

        let json;

        try {
            json = JSON.parse(
                response.body
            );
        } catch (error) {
            throw createError(
                'unknown_response',
                '接口未返回有效 JSON'
            );
        }

        if (!isObject(json)) {
            throw createError(
                'unknown_response',
                '接口响应结构异常'
            );
        }

        return json;
    }


    // ==================================================
    // 12. 签到状态解析
    // ==================================================

    function parseAttendance(response) {

        const json = parseResponse(
            response
        );

        const message =
            typeof json.message === 'string'
                ? json.message
                : '';

        const loginError =
            /wrong page|未登录|尚未登录|请先登录|登录(?:已)?(?:失效|过期)|not\s+logged\s+in|unauthori[sz]ed|forbidden/i
                .test(message);

        if (loginError) {
            throw createError(
                'unauthorized',
                '登录态失效或需要网站验证'
            );
        }

        if (
            has(json, 'error') ||
            has(json, 'errors') ||
            (
                has(json, 'success') &&
                typeof json.success !== 'boolean'
            ) ||
            (
                has(json, 'code') &&
                json.code !== 0 &&
                json.code !== 200
            )
        ) {
            throw createError(
                'unknown_response',
                '签到状态接口返回异常'
            );
        }

        if (
            json.success === false ||
            /\berror\b|\bfail(?:ed|ure)?\b|拒绝|异常|错误|denied|expired|login\s+required/i
                .test(message)
        ) {
            throw createError(
                'board_failed',
                '无法读取签到状态'
            );
        }

        if (!has(json, 'record')) {
            throw createError(
                'unknown_response',
                '签到接口缺少 record 字段'
            );
        }

        // 今日尚未签到
        if (json.record === null) {
            return {
                status: 'unclaimed'
            };
        }

        if (!isObject(json.record)) {
            throw createError(
                'unknown_response',
                '无法识别签到记录'
            );
        }

        const gain = json.record.gain;

        // 今日已经签到
        return {
            status: 'already',
            message: '今日已签到',

            gain:
                typeof gain === 'number' &&
                Number.isFinite(gain) &&
                gain >= 0
                    ? gain
                    : null
        };
    }

    function verifyPost(response) {

        const json = parseResponse(
            response
        );

        if (
            json.success === true &&
            !has(json, 'error') &&
            !has(json, 'errors')
        ) {
            return;
        }

        if (json.success === false) {
            throw createError(
                'business_failed',
                '网站拒绝签到请求，未自动重试'
            );
        }

        throw createError(
            'unknown_response',
            '签到响应无法确认，未自动重试'
        );
    }


    // ==================================================
    // 13. 每日执行记录管理
    // ==================================================

    const Daily = {

        read(today) {

            const data = Store.map(
                KEYS.DAILY
            );

            if (data.day !== today) {
                return Object.create(null);
            }

            if (!isObject(data.accounts)) {
                throw createError(
                    'storage_corrupted',
                    '每日执行记录结构异常'
                );
            }

            return Object.assign(
                Object.create(null),
                data.accounts
            );
        },

        attempted(key, today) {

            const accounts =
                this.read(today);

            return has(
                accounts,
                key
            );
        },

        mark(key, today) {

            const accounts =
                this.read(today);

            accounts[key] = Date.now();

            return Store.write(
                KEYS.DAILY,
                {
                    day: today,
                    at: Date.now(),
                    accounts: accounts
                }
            );
        }
    };


    // ==================================================
    // 14. 签到状态管理
    // ==================================================

    const State = {

        get(key) {

            const states = Store.map(
                KEYS.STATE
            );

            return states[key] || null;
        },

        isSigned(state, today) {

            return !!(
                state &&
                state.day === today &&
                /^(success|already|cached)$/
                    .test(state.status)
            );
        },

        save(key, result, today) {

            // 不允许 skipped、cached 覆盖真实结果
            // deferred 表示任务预算不足，尚未请求
            if (
                result.status === 'skipped' ||
                result.status === 'cached' ||
                result.status === 'deferred'
            ) {
                return true;
            }

            try {

                const states = Store.map(
                    KEYS.STATE
                );

                states[key] = {
                    ...result,
                    key: key,
                    day: today,
                    mode: 'auto',
                    at: Date.now()
                };

                return Store.write(
                    KEYS.STATE,
                    states
                );

            } catch (error) {

                log(
                    '签到状态保存异常',
                    'ERROR'
                );

                return false;
            }
        }
    };


    // ==================================================
    // 15. 单账号签到
    // ==================================================

    async function signOne(
        account,
        lock,
        today,
        c
    ) {

        const previous = State.get(
            account.key
        );

        // ----------------------------------------------
        // 15.1 检查已签到缓存
        // ----------------------------------------------

        if (
            State.isSigned(
                previous,
                today
            )
        ) {
            return {
                status: 'cached',
                message: '今日已签到',
                gain: previous.gain
            };
        }

        // ----------------------------------------------
        // 15.2 检查每日执行记录
        // ----------------------------------------------

        if (
            Daily.attempted(
                account.key,
                today
            )
        ) {

            let message = '今日已执行过';

            // 保留并显示首次失败原因
            if (
                previous &&
                previous.day === today &&
                previous.status === 'failed'
            ) {

                message =
                    '今日已执行过，首次失败：' +
                    previous.message;
            }

            return {
                status: 'skipped',
                message: message
            };
        }

        // ----------------------------------------------
        // 15.3 检查账号有效性
        // ----------------------------------------------

        if (account.invalid) {
            return account.error || {
                status: 'failed',
                code: 'bad_cookie',
                message: 'Cookie 格式无效'
            };
        }

        // ----------------------------------------------
        // 15.4 检查剩余任务预算
        // ----------------------------------------------

        if (
            remainingTime() <
            CONFIG.ACCOUNT_BUDGET
        ) {
            return {
                status: 'deferred',
                message: '任务剩余时间不足，本次未发送请求'
            };
        }

        Lock.assert(lock);

        // ----------------------------------------------
        // 15.5 写入每日执行记录
        // 保留原版不重复请求的策略
        // ----------------------------------------------

        if (
            !Daily.mark(
                account.key,
                today
            )
        ) {
            throw createError(
                'storage_failed',
                '无法写入每日执行记录'
            );
        }

        // ----------------------------------------------
        // 15.6 GET 查询签到状态
        // ----------------------------------------------

        log(
            account.name +
            '：查询签到状态'
        );

        const state = parseAttendance(
            await httpRequest(
                account,
                lock,
                'GET',
                CONFIG.BOARD
            )
        );

        if (
            state.status === 'already'
        ) {
            return state;
        }

        // ----------------------------------------------
        // 15.7 POST 执行签到
        // ----------------------------------------------

        log(
            account.name +
            '：执行' +
            (
                c.random
                    ? '随机签到'
                    : '固定签到'
            )
        );

        const signURL =
            CONFIG.ORIGIN +
            '/api/attendance?random=' +
            (
                c.random
                    ? 'true'
                    : 'false'
            );

        verifyPost(
            await httpRequest(
                account,
                lock,
                'POST',
                signURL
            )
        );

        // ----------------------------------------------
        // 15.8 GET 验证签到结果
        // ----------------------------------------------

        log(
            account.name +
            '：验证签到结果'
        );

        const verified = parseAttendance(
            await httpRequest(
                account,
                lock,
                'GET',
                CONFIG.BOARD
            )
        );

        if (
            verified.status !== 'already'
        ) {
            throw createError(
                'unconfirmed',
                '签到后未查到记录，结果未确认'
            );
        }

        return {
            status: 'success',
            message: '签到成功',
            gain: verified.gain
        };
    }


    // ==================================================
    // 16. 通知文案格式化
    // ==================================================

    function formatResult(
        account,
        result
    ) {

        // 通知只显示用户名，不显示 UID
        const name = account.name;

        // 奖励格式：+5
        // 不再显示为 (+5)
        const gain =
            result.gain != null
                ? ' +' + result.gain
                : '';

        const prefix =
            name + ' : ';

        let text;

        switch (result.status) {

            case 'success':

                text =
                    prefix +
                    '签到成功' +
                    gain+'🍗';

                break;

            case 'already':
            case 'cached':

                text =
                    prefix +
                    '今日已签到' +
                    gain+'🍗';

                break;

            case 'skipped':

                text =
                    prefix +
                    result.message;

                break;

            case 'deferred':

                text =
                    prefix +
                    '未执行，任务剩余时间不足';

                break;

            case 'failed':
            default:

                text =
                    prefix +
                    '签到失败 - ' +
                    (
                        result.message ||
                        '未知错误'
                    );

                break;
        }

        if (result.storageWarning) {
            text += '（状态保存失败）';
        }

        return text;
    }


    // ==================================================
    // 17. 多账号签到任务
    // ==================================================

    async function signAll(c) {

        if (!c.auto) {
            return {
                status: 'disabled',
                message: '自动签到已关闭'
            };
        }

        const today = dayCN();

        const accounts = loadAccounts(c);

        const lock = Lock.acquire();

        if (!lock) {
            return {
                status: 'busy',
                message: '已有签到任务正在运行，本次跳过'
            };
        }

        const details = [];

        const summary = {
            total: accounts.length,
            success: 0,
            already: 0,
            skipped: 0,
            failed: 0,
            deferred: 0
        };

        let lockReleased = true;

        try {

            for (
                let i = 0;
                i < accounts.length;
                i++
            ) {

                const account = accounts[i];

                log(
                    '处理账号 ' +
                    (i + 1) +
                    '/' +
                    accounts.length +
                    '：' +
                    account.name
                );

                let result;

                // --------------------------------------
                // 单个账号异常隔离
                // --------------------------------------

                try {

                    result = await signOne(
                        account,
                        lock,
                        today,
                        c
                    );

                } catch (error) {

                    result = failureResult(
                        error,
                        '脚本执行异常，未自动重试'
                    );
                }

                // --------------------------------------
                // 保存真实签到状态
                // --------------------------------------

                if (
                    !State.save(
                        account.key,
                        result,
                        today
                    )
                ) {

                    result.storageWarning = true;

                    log(
                        account.name +
                        '：签到状态保存失败',
                        'WARN'
                    );
                }

                // --------------------------------------
                // 统计任务结果
                // --------------------------------------

                switch (result.status) {

                    case 'success':
                        summary.success++;
                        break;

                    case 'already':
                    case 'cached':
                        summary.already++;
                        break;

                    case 'skipped':
                        summary.skipped++;
                        break;

                    case 'deferred':
                        summary.deferred++;
                        break;

                    default:
                        summary.failed++;
                        break;
                }

                const line = formatResult(
                    account,
                    result
                );

                details.push(line);

                log(
                    line,
                    result.status === 'failed'
                        ? 'ERROR'
                        : 'INFO'
                );

                // --------------------------------------
                // 账号之间间隔 3 秒
                // 剩余时间不足时不再额外等待
                // --------------------------------------

                if (
                    i + 1 < accounts.length &&
                    remainingTime() >
                    CONFIG.ACCOUNT_BUDGET +
                    CONFIG.ACCOUNT_DELAY
                ) {

                    await sleep(
                        CONFIG.ACCOUNT_DELAY
                    );
                }
            }

        } finally {

            lockReleased = Lock.release(
                lock
            );
        }

        if (!lockReleased) {
            details.push(
                '警告：执行锁释放失败'
            );
        }

        return {
            status:
                summary.failed > 0 ||
                summary.deferred > 0
                    ? 'partial_or_failed'
                    : 'ok',

            details: details,
            summary: summary
        };
    }


    // ==================================================
    // 18. 汇总通知
    // ==================================================

    function buildNotification(result) {

        const lines = [];

        if (
            Array.isArray(result.details) &&
            result.details.length
        ) {

            lines.push(
                ...result.details
            );

        } else {

            lines.push(
                result.message ||
                '任务执行完成'
            );
        }

        if (result.status === 'failed') {
            lines.unshift('签到失败');
        }

        // 通知底部显示执行耗时
        lines.push(
            '\n运行耗时：' +
            elapsed() +
            ' 秒'
        );

        return lines.join('\n');
    }


    // ==================================================
    // 19. 脚本入口
    // ==================================================

    async function main() {

        let result;

        try {

            cfg = parseArguments();

            // ------------------------------------------
            // HTTP 响应模式：Cookie 抓取
            // ------------------------------------------

            if (IS_HTTP) {

                if (
                    cfg.mode === 'capture'
                ) {
                    capture(cfg);
                }

                return finish();
            }

            // ------------------------------------------
            // Cron / 手动执行：自动签到
            // ------------------------------------------

            if (cfg.mode !== 'auto') {
                throw createError(
                    'bad_config',
                    '当前不是自动签到入口'
                );
            }

            log(
                'V' +
                CONFIG.VERSION +
                ' 自动签到任务启动'
            );

            log(
                '北京时间日期：' +
                dayCN()
            );

            log(
                '签到模式：' +
                (
                    cfg.random
                        ? '随机签到'
                        : '固定签到'
                )
            );

            result = await signAll(
                cfg
            );

        } catch (error) {

            result = failureResult(
                error,
                '脚本执行异常，请检查模块设置'
            );

            log(
                result.message,
                'ERROR'
            );

            // Cookie 抓取异常仍遵循失败通知开关
            if (IS_HTTP) {

                if (
                    cfg &&
                    cfg.notifyFail
                ) {

                    notify(
                        'Cookie 抓取失败\n' +
                        result.message
                    );
                }

                return finish();
            }
        }

        // ----------------------------------------------
        // 自动签到统一通知出口
        // 无论成功、失败、跳过或提前退出，均发送通知
        // ----------------------------------------------

        if (!IS_HTTP) {

            const message =
                buildNotification(
                    result
                );

            notify(message);
        }

        log(
            '任务结束，耗时 ' +
            elapsed() +
            ' 秒'
        );

        finish(result);
    }

    main();

})();
