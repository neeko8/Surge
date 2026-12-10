
/**
 * NodeSeek V3.1 双时段补签版
 *
 * 兼容 V2 / V3 本地存储及模块参数
 *
 * 1. UID 多账号管理
 * 2. Cookie 自动抓取及更新
 * 3. 固定签到 / 随机签到
 * 4. 支持每天两个 Cron 时间点
 * 5. 成功不重签，查询失败可补签
 * 6. POST 结果不明时仅查询状态
 * 7. 每天最多两次网络签到流程
 * 8. 每次自动任务均发送通知
 * 9. 通知仅显示用户名及奖励
 */

(function () {
    'use strict';

    // ==================================================
    // 1. 全局配置
    // ==================================================

    const CONFIG = {
        VERSION: '3.1',

        ORIGIN: 'https://www.nodeseek.com',
        PAGE: 'https://www.nodeseek.com/board',
        BOARD: 'https://www.nodeseek.com/api/attendance/board?page=1',

        PREFIX: 'minis_nodeseek_v2_',

        // 每个账号每日最大网络流程次数
        MAX_DAILY_ATTEMPTS: 2,

        // Surge timeout=120，内部预留10秒
        TASK_TIMEOUT: 110000,

        HTTP_TIMEOUT: 12,
        REQUEST_TIMEOUT: 15000,

        ACCOUNT_DELAY: 3000,
        LOCK_TTL: 180000,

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
    const DEADLINE = START_TIME + CONFIG.TASK_TIMEOUT;

    const IS_HTTP = typeof $request !== 'undefined';

    let ended = false;
    let cfg = null;


    // ==================================================
    // 2. 公共工具
    // ==================================================

    function has(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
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
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function dayCN() {
        return new Date(
            Date.now() + 8 * 3600000
        ).toISOString().slice(0, 10);
    }

    function elapsed() {
        return ((Date.now() - START_TIME) / 1000).toFixed(1);
    }

    function remainingTime() {
        return Math.max(0, DEADLINE - Date.now());
    }


    // ==================================================
    // 3. 日志及通知
    // ==================================================

    function log(message, level = 'INFO') {
        console.log(
            '[NodeSeek]' +
            '[' + new Date().toLocaleTimeString() + ']' +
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
                { url: CONFIG.PAGE }
            );
        } catch (error) {
            log('通知发送异常', 'ERROR');
        }
    }

    function finish(result) {
        if (ended) return;

        ended = true;

        $done(IS_HTTP ? {} : result || {});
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

            if (
                raw === null ||
                raw === undefined ||
                raw === ''
            ) {
                return null;
            }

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
                log('本地存储写入失败：' + key, 'ERROR');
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
    // 5. 模块参数及 Cron 表达式
    // ==================================================

    function parseBoolean(value, label) {
        if (value === 'true') return true;
        if (value === 'false') return false;

        throw createError(
            'bad_config',
            label + '仅支持 true 或 false'
        );
    }

    /**
     * 支持每天一个或两个执行时间
     *
     * 15 8 * * *
     * 15 8,20 * * *
     * 15,45 8 * * *
     */
    function validateCron(expression) {

        const fields = expression
            .trim()
            .replace(/\s+/g, ' ')
            .split(' ');

        if (
            fields.length !== 5 ||
            fields[2] !== '*' ||
            fields[3] !== '*' ||
            fields[4] !== '*'
        ) {
            throw createError(
                'bad_cron',
                'Cron 须为每日固定时间'
            );
        }

        function parseField(value, max) {

            if (!/^\d{1,2}(?:,\d{1,2})?$/.test(value)) {
                throw createError(
                    'bad_cron',
                    'Cron 时间字段格式错误'
                );
            }

            const numbers = value.split(',').map(Number);

            if (
                numbers.some(n =>
                    !Number.isInteger(n) || n < 0 || n > max
                ) ||
                new Set(numbers).size !== numbers.length
            ) {
                throw createError(
                    'bad_cron',
                    'Cron 时间超出范围或存在重复值'
                );
            }

            return numbers;
        }

        const minutes = parseField(fields[0], 59);
        const hours = parseField(fields[1], 23);

        const count = minutes.length * hours.length;

        if (count < 1 || count > 2) {
            throw createError(
                'bad_cron',
                '每天只允许设置一个或两个执行时间'
            );
        }

        return {
            expression: fields.join(' '),
            count: count
        };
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

            time: args[3].trim().replace(/\s+/g, ' '),

            notifyFail: parseBoolean(
                args[4].trim(),
                '开启失败通知'
            ),

            random: parseBoolean(
                args[5].trim(),
                '随机签到'
            ),

            manual: args.slice(6).join('|').trim()
        };

        // V3.1：支持两个 Cron 时间点
        const cron = validateCron(c.time);

        c.time = cron.expression;
        c.cronCount = cron.count;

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
    // 6. Cookie 工具
    // ==================================================

    function validUA(value) {
        return typeof value === 'string' &&
            value.length > 0 &&
            value.length <= 1024 &&
            !/[\r\n\x00]/.test(value);
    }

    function getHeader(headers, name) {

        if (!headers || typeof headers !== 'object') {
            return '';
        }

        name = name.toLowerCase();

        if (Array.isArray(headers)) {
            return headers
                .filter(item =>
                    item &&
                    String(item.field).toLowerCase() === name
                )
                .map(item => String(item.value))
                .join('; ');
        }

        const key = Object.keys(headers).find(
            item => item.toLowerCase() === name
        );

        if (!key) return '';

        return Array.isArray(headers[key])
            ? headers[key].join('; ')
            : String(headers[key] || '');
    }

    // 保持原 Cookie 指纹计算方式
    function fingerprint(value) {

        let x = 2166136261;
        let y = 5381;

        for (let i = 0; i < value.length; i++) {

            const code = value.charCodeAt(i);

            x = Math.imul(x ^ code, 16777619) >>> 0;
            y = ((y * 33) ^ code) >>> 0;
        }

        return x.toString(16) +
            '-' +
            y.toString(16) +
            '-' +
            value.length;
    }

    function parseCookie(raw) {

        const cookie = typeof raw === 'string'
            ? raw.trim().replace(/^cookie\s*:\s*/i, '')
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
            item => !/^[^=;,\s]+=[^;\r\n]*$/.test(item)
        );

        const hasValue = parts.some(
            item => item.indexOf('=') < item.length - 1
        );

        if (!parts.length || invalid || !hasValue) {
            throw createError(
                'bad_cookie',
                'Cookie 内容无效'
            );
        }

        const stable = parts.filter(
            item => /^(?:session|smac)=.+$/.test(item)
        );

        const source = (stable.length ? stable : parts)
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
            if (seen[account.key]) return;

            seen[account.key] = true;
            accounts.push(account);
        }

        // 手动 Cookie 优先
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

                if (eq > 0 && (semi < 0 || eq < semi)) {

                    const first = item.slice(0, eq).trim();

                    const knownCookie =
                        /^(?:smac|session|cf_clearance|__cf_bm|_ga|_gid|pjwt|hmti_|colorscheme)$/i
                            .test(first);

                    if (!knownCookie) {
                        alias = first;
                        raw = item.slice(eq + 1).trim();
                    }
                }

                const name = alias || '手动#' + (index + 1);

                try {

                    const value = parseCookie(raw);

                    let ua = CONFIG.FALLBACK_UA;

                    Object.keys(stored).forEach(key => {

                        const a = stored[key];

                        if (
                            a &&
                            a.tag === value.tag &&
                            validUA(a.ua)
                        ) {
                            ua = a.ua;
                        }
                    });

                    add({
                        key: 'manual_' + (alias || value.tag),
                        name: name,
                        uid: '',
                        cookie: value.cookie,
                        tag: value.tag,
                        ua: ua
                    });

                } catch (error) {

                    add({
                        key: 'manual_' + (alias || 'invalid_' + index),
                        name: name,
                        uid: '',
                        invalid: true,
                        error: failureResult(error, 'Cookie 格式无效')
                    });
                }
            });

            if (accounts.length) {
                log('使用手动 Cookie，共 ' + accounts.length + ' 个账号');
                return accounts;
            }
        }

        // 自动抓取账号
        Object.keys(stored).forEach(key => {

            const a = stored[key];

            if (!isObject(a)) return;

            const base = {
                key: a.key || key,
                name: a.name || '账号#' + (accounts.length + 1),
                uid: a.uid || '',
                ua: validUA(a.ua) ? a.ua : CONFIG.FALLBACK_UA
            };

            try {

                const value = parseCookie(a.cookie);

                add({
                    ...base,
                    cookie: value.cookie,
                    tag: value.tag
                });

            } catch (error) {

                add({
                    ...base,
                    invalid: true,
                    error: failureResult(error, 'Cookie 格式无效')
                });
            }
        });

        if (!accounts.length) {
            throw createError(
                'no_cookie',
                '尚无 Cookie，请访问个人设置页重新抓取'
            );
        }

        log('读取本地账号，共 ' + accounts.length + ' 个');

        return accounts;
    }


    // ==================================================
    // 8. Cookie 自动抓取
    // ==================================================

    function capture(c) {

        if (!c.capture) return;

        const request = $request;
        const url = String(request && request.url || '');

        const match = url.match(
            /^https:\/\/www\.nodeseek\.com\/api\/account\/getInfo\/(\d+)\?/i
        );

        if (
            !request ||
            !/^GET$/i.test(String(request.method || '')) ||
            !match ||
            !/(?:[?&])signature=1(?:&|$)/.test(url) ||
            !/(?:[?&])phone=1(?:&|$)/.test(url)
        ) {
            return;
        }

        if (typeof $response === 'undefined' || !$response) {
            return;
        }

        const status = Number(
            $response.status || $response.statusCode
        );

        if (!(status >= 200 && status < 300)) return;

        let body;

        try {
            body = JSON.parse($response.body);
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

        const uid = body.detail.member_id == null
            ? ''
            : String(body.detail.member_id).trim();

        const name = body.detail.member_name == null
            ? ''
            : String(body.detail.member_name).trim();

        if (!uid || match[1] !== uid) return;

        const raw = getHeader(request.headers, 'cookie');
        const ua = getHeader(request.headers, 'user-agent');

        if (!raw || !validUA(ua)) return;

        let value;

        try {
            value = parseCookie(raw);
        } catch (error) {
            log('抓取到无效 Cookie', 'WARN');
            return;
        }

        const key = 'uid_' + uid;
        const accounts = Store.map(KEYS.AUTH);
        const previous = accounts[key];

        const username = name || 'UID:' + uid;

        if (
            previous &&
            previous.cookie === value.cookie &&
            previous.ua === ua &&
            previous.name === username
        ) {
            log(username + '：Cookie 未变化');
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

        if (!Store.write(KEYS.AUTH, accounts)) {
            throw createError(
                'storage_failed',
                'Cookie 保存失败'
            );
        }

        notify(
            (previous ? '已更新账号：' : '已收录账号：') +
            username +
            '\n当前共保存 ' +
            Object.keys(accounts).length +
            ' 个账号'
        );
    }


    // ==================================================
    // 9. 任务执行锁
    // ==================================================

    const Lock = {

        acquire() {

            const now = Date.now();
            const old = Store.map(KEYS.LOCK);

            if (
                Number.isFinite(old.until) &&
                old.until > now
            ) {

                if (old.until > now + CONFIG.LOCK_TTL) {
                    throw createError(
                        'lock_invalid',
                        '本地执行锁时间异常'
                    );
                }

                return null;
            }

            const lock = {
                owner:
                    now + '-' +
                    Math.random().toString(36).slice(2),

                until: now + CONFIG.LOCK_TTL
            };

            if (!Store.write(KEYS.LOCK, lock)) {
                throw createError(
                    'storage_failed',
                    '无法写入任务执行锁'
                );
            }

            const check = Store.map(KEYS.LOCK);

            return check.owner === lock.owner
                ? lock
                : null;
        },

        owns(lock) {

            const current = Store.map(KEYS.LOCK);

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

                const current = Store.map(KEYS.LOCK);

                if (current.owner !== lock.owner) {
                    return true;
                }

                return Store.write(KEYS.LOCK, {
                    owner: '',
                    until: 0
                });

            } catch (error) {

                log('执行锁释放异常', 'WARN');
                return false;
            }
        }
    };


    // ==================================================
    // 10. HTTP 请求封装
    // ==================================================

    function httpRequest(account, lock, method, url, today) {

        return new Promise((resolve, reject) => {

            try {

                Lock.assert(lock);

                if (dayCN() !== today) {
                    throw createError(
                        'day_changed',
                        '北京时间日期已变化，停止本次请求'
                    );
                }

                if (remainingTime() <= 1000) {
                    throw createError(
                        'task_timeout',
                        '任务剩余时间不足'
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

                complete(createError(
                    'network_timeout',
                    method + ' 请求超时，结果未确认'
                ));

            }, timeout);

            function complete(error, data) {

                if (finished || ended) return;

                finished = true;
                clearTimeout(timer);

                if (error) {
                    reject(error);
                } else {
                    resolve(data);
                }
            }

            try {

                const fn = $httpClient[method.toLowerCase()];

                if (typeof fn !== 'function') {

                    complete(createError(
                        'api_unavailable',
                        'Surge 不支持该 HTTP 方法'
                    ));

                    return;
                }

                log(account.name + '：' + method + ' ' + url);

                fn.call($httpClient, {

                    url: url,

                    headers: {
                        Cookie: account.cookie,
                        'User-Agent': account.ua,
                        Origin: CONFIG.ORIGIN,
                        Referer: CONFIG.PAGE,
                        Accept: 'application/json'
                    },

                    timeout: Math.min(
                        CONFIG.HTTP_TIMEOUT,
                        Math.max(1, Math.floor(timeout / 1000))
                    ),

                    'auto-redirect': false,
                    'auto-cookie': false

                }, (error, response, body) => {

                    if (finished || ended) return;

                    try {

                        Lock.assert(lock);

                        if (error) {

                            complete(createError(
                                'network_error',
                                method + ' 网络请求失败'
                            ));

                            return;
                        }

                        const status = Number(
                            response &&
                            (response.status || response.statusCode)
                        );

                        log(account.name + '：HTTP ' + status);

                        complete(null, {
                            status: status,
                            body: body
                        });

                    } catch (error) {
                        complete(error);
                    }
                });

            } catch (error) {

                complete(createError(
                    'network_error',
                    '无法发送网络请求'
                ));
            }
        });
    }


    // ==================================================
    // 11. 响应解析
    // ==================================================

    function parseResponse(response) {

        const status = response.status;

        if (status >= 300 && status < 400) {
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
                    '请求频率受限'
                );
        }

        if (!(status >= 200 && status < 300)) {
            throw createError(
                'http_error',
                'HTTP ' + (
                    Number.isFinite(status)
                        ? status
                        : '未知'
                )
            );
        }

        let json;

        try {
            json = JSON.parse(response.body);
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

    function parseAttendance(response) {

        const json = parseResponse(response);

        const message = typeof json.message === 'string'
            ? json.message
            : '';

        if (
            /wrong page|未登录|尚未登录|请先登录|登录(?:已)?(?:失效|过期)|not\s+logged\s+in|unauthori[sz]ed|forbidden/i
                .test(message)
        ) {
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

        // 尚未签到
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

        const json = parseResponse(response);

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
                '网站拒绝签到请求'
            );
        }

        throw createError(
            'unknown_response',
            '签到响应无法确认'
        );
    }


    // ==================================================
    // 12. 每日执行记录管理（V3.1核心修改）
    // ==================================================

    /**
     * 保留原来的 accounts 时间戳结构
     *
     * 新增 meta 字段：
     *
     * attempts：今日网络流程次数
     * postPossible：是否已经准备发送或发送过POST
     *
     * 旧版记录没有meta时，按一次执行、
     * POST结果未知进行保守处理。
     */

    const Daily = {

        snapshot(today) {

            const data = Store.map(KEYS.DAILY);

            if (data.day !== today) {
                return {
                    day: today,
                    accounts: Object.create(null),
                    meta: Object.create(null)
                };
            }

            if (!isObject(data.accounts)) {
                throw createError(
                    'storage_corrupted',
                    '每日执行记录结构异常'
                );
            }

            if (
                has(data, 'meta') &&
                !isObject(data.meta)
            ) {
                throw createError(
                    'storage_corrupted',
                    '每日补签记录结构异常'
                );
            }

            return {
                day: today,

                accounts: Object.assign(
                    Object.create(null),
                    data.accounts
                ),

                meta: Object.assign(
                    Object.create(null),
                    data.meta || {}
                )
            };
        },

        entry(data, key) {

            if (has(data.meta, key)) {

                const item = data.meta[key];

                if (
                    !has(data.accounts, key) ||
                    !isObject(item) ||
                    !Number.isInteger(item.attempts) ||
                    item.attempts < 1 ||
                    typeof item.postPossible !== 'boolean'
                ) {
                    throw createError(
                        'storage_corrupted',
                        '账号每日执行记录损坏'
                    );
                }

                return item;
            }

            // 兼容 V2、V3 旧版每日记录
            if (has(data.accounts, key)) {
                return {
                    attempts: 1,
                    postPossible: true,
                    legacy: true
                };
            }

            return {
                attempts: 0,
                postPossible: false
            };
        },

        get(key, today) {

            return this.entry(
                this.snapshot(today),
                key
            );
        },

        save(data) {

            data.at = Date.now();

            if (!Store.write(KEYS.DAILY, data)) {
                throw createError(
                    'storage_failed',
                    '每日执行记录保存失败'
                );
            }
        },

        // 开始一次新的网络流程
        begin(key, today) {

            const data = this.snapshot(today);
            const previous = this.entry(data, key);

            if (
                previous.attempts >=
                CONFIG.MAX_DAILY_ATTEMPTS
            ) {
                throw createError(
                    'daily_limit',
                    '今日已达到最大执行次数'
                );
            }

            if (!has(data.accounts, key)) {
                data.accounts[key] = Date.now();
            }

            const current = {
                attempts: previous.attempts + 1,
                postPossible: previous.postPossible,
                lastAttemptAt: Date.now()
            };

            data.meta[key] = current;

            this.save(data);

            return current;
        },

        // 发送POST前先持久化标记
        markPost(key, today) {

            const data = this.snapshot(today);
            const previous = this.entry(data, key);

            if (previous.attempts < 1) {
                throw createError(
                    'daily_invalid',
                    '尚未建立每日执行记录'
                );
            }

            if (previous.postPossible) {
                throw createError(
                    'post_already_attempted',
                    '今日已经尝试发送签到请求'
                );
            }

            data.meta[key] = {
                ...previous,
                postPossible: true,
                postAt: Date.now()
            };

            // 必须保存成功才允许发送POST
            this.save(data);
        }
    };


    // ==================================================
    // 13. 签到状态管理
    // ==================================================

    const State = {

        get(key) {
            const states = Store.map(KEYS.STATE);
            return states[key] || null;
        },

        isSigned(state, today) {

            return !!(
                state &&
                state.day === today &&
                /^(success|already|cached)$/.test(state.status)
            );
        },

        save(key, result, today) {

            // 不覆盖真实签到结果
            if (
                result.status === 'skipped' ||
                result.status === 'cached' ||
                result.status === 'deferred'
            ) {
                return true;
            }

            try {

                const states = Store.map(KEYS.STATE);

                states[key] = {
                    ...result,
                    key: key,
                    day: today,
                    mode: 'auto',
                    at: Date.now()
                };

                return Store.write(KEYS.STATE, states);

            } catch (error) {

                log('签到状态保存异常', 'ERROR');
                return false;
            }
        }
    };


    // ==================================================
    // 14. 单账号签到（双时段补签）
    // ==================================================

    async function signOne(account, lock, today, c) {

        const previous = State.get(account.key);

        // ----------------------------------------------
        // 14.1 已签到：不发送任何网络请求
        // ----------------------------------------------

        if (State.isSigned(previous, today)) {

            return {
                status: 'cached',
                message: '今日已签到',
                gain: previous.gain
            };
        }

        const daily = Daily.get(account.key, today);

        // ----------------------------------------------
        // 14.2 检查最大执行次数
        // ----------------------------------------------

        if (
            daily.attempts >=
            CONFIG.MAX_DAILY_ATTEMPTS
        ) {

            let message = '今日已达到最大执行次数';

            if (
                previous &&
                previous.day === today &&
                previous.status === 'failed'
            ) {
                message += '，最近失败：' + previous.message;
            }

            return {
                status: 'skipped',
                message: message
            };
        }

        // ----------------------------------------------
        // 14.3 检查 Cookie
        // ----------------------------------------------

        if (account.invalid) {

            return account.error || {
                status: 'failed',
                code: 'bad_cookie',
                message: 'Cookie 格式无效'
            };
        }

        // ----------------------------------------------
        // 14.4 判断本次是否仅查询状态
        // ----------------------------------------------

        const queryOnly = daily.postPossible;

        // 仅查询需要一个请求
        // 正常签到最多需要三个请求
        const budget = queryOnly
            ? CONFIG.REQUEST_TIMEOUT
            : CONFIG.REQUEST_TIMEOUT * 3;

        if (
            remainingTime() < budget ||
            dayCN() !== today
        ) {
            return {
                status: 'deferred',
                message: '本次未执行，任务时间不足或日期变化'
            };
        }

        Lock.assert(lock);

        // ----------------------------------------------
        // 14.5 记录本次网络流程
        // ----------------------------------------------

        const attempt = Daily.begin(
            account.key,
            today
        );

        log(
            account.name +
            '：今日第 ' +
            attempt.attempts +
            '/' +
            CONFIG.MAX_DAILY_ATTEMPTS +
            ' 次网络流程'
        );

        // ----------------------------------------------
        // 14.6 GET 查询签到状态
        // ----------------------------------------------

        log(account.name + '：查询签到状态');

        const state = parseAttendance(
            await httpRequest(
                account,
                lock,
                'GET',
                CONFIG.BOARD,
                today
            )
        );

        // 服务器确认已签到
        if (state.status === 'already') {

            log(account.name + '：服务器确认已签到');

            return state;
        }

        // ----------------------------------------------
        // 14.7 如果此前可能发送过POST
        // 仅查询，不重复提交
        // ----------------------------------------------

        if (queryOnly) {

            return {
                status: 'failed',
                code: 'post_unconfirmed',

                message:
                    '此前已尝试签到，但未查到签到记录，' +
                    '请手动确认'
            };
        }

        // ----------------------------------------------
        // 14.8 POST前再次检查
        // ----------------------------------------------

        Lock.assert(lock);

        if (dayCN() !== today) {
            throw createError(
                'day_changed',
                '日期已变化，取消本次签到'
            );
        }

        if (
            remainingTime() <
            CONFIG.REQUEST_TIMEOUT * 2
        ) {
            throw createError(
                'task_timeout',
                '剩余时间不足，未发送签到请求'
            );
        }

        // 先保存POST标记，再发送网络请求
        Daily.markPost(account.key, today);

        // ----------------------------------------------
        // 14.9 执行签到
        // ----------------------------------------------

        log(
            account.name + '：执行' +
            (c.random ? '随机签到' : '固定签到')
        );

        const signURL =
            CONFIG.ORIGIN +
            '/api/attendance?random=' +
            (c.random ? 'true' : 'false');

        verifyPost(
            await httpRequest(
                account,
                lock,
                'POST',
                signURL,
                today
            )
        );

        // ----------------------------------------------
        // 14.10 GET 验证签到结果
        // ----------------------------------------------

        log(account.name + '：验证签到结果');

        const verified = parseAttendance(
            await httpRequest(
                account,
                lock,
                'GET',
                CONFIG.BOARD,
                today
            )
        );

        if (verified.status !== 'already') {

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
    // 15. 通知文案格式
    // ==================================================

    function formatResult(account, result) {

        // 只显示用户名，不显示UID
        const prefix = account.name + ' ：';

        // 奖励格式为 +5，而不是 (+5)
        const gain = result.gain != null
            ? ' +' + result.gain
            : '';

        let text;

        switch (result.status) {

            case 'success':

                text = prefix + '签到成功' + gain;
                break;

            case 'already':
            case 'cached':

                text = prefix + '今日已签到' + gain;
                break;

            case 'skipped':
            case 'deferred':

                text = prefix + result.message;
                break;

            default:

                text = prefix +
                    '签到失败 - ' +
                    (result.message || '未知错误');

                break;
        }

        if (result.storageWarning) {
            text += '（状态保存失败）';
        }

        return text;
    }


    // ==================================================
    // 16. 多账号签到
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

            for (let i = 0; i < accounts.length; i++) {

                const account = accounts[i];

                log(
                    '处理账号 ' +
                    (i + 1) + '/' +
                    accounts.length +
                    '：' + account.name
                );

                let result;

                // 单账号异常隔离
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
                        '脚本执行异常'
                    );
                }

                // 保存签到状态
                if (!State.save(account.key, result, today)) {

                    result.storageWarning = true;

                    log(
                        account.name + '：状态保存失败',
                        'WARN'
                    );
                }

                // 汇总统计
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

                const line = formatResult(account, result);

                details.push(line);

                log(
                    line,
                    result.status === 'failed'
                        ? 'ERROR'
                        : 'INFO'
                );

                // 多账号之间间隔3秒
                if (
                    i + 1 < accounts.length &&
                    remainingTime() >
                    CONFIG.ACCOUNT_DELAY + 1000
                ) {
                    await sleep(CONFIG.ACCOUNT_DELAY);
                }
            }

        } finally {

            lockReleased = Lock.release(lock);
        }

        if (!lockReleased) {
            details.push('警告：执行锁释放失败');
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
    // 17. 汇总通知
    // ==================================================

    function buildNotification(result) {

        const lines = [];

        if (
            Array.isArray(result.details) &&
            result.details.length
        ) {

            lines.push(...result.details);

        } else {

            lines.push(
                result.message || '任务执行完成'
            );
        }

        if (result.status === 'failed') {
            lines.unshift('签到失败');
        }

        lines.push(
            '\n运行耗时：' +
            elapsed() +
            ' 秒'
        );

        return lines.join('\n');
    }


    // ==================================================
    // 18. 主函数
    // ==================================================

    async function main() {

        let result;

        try {

            cfg = parseArguments();

            // Cookie 抓取入口
            if (IS_HTTP) {

                if (cfg.mode === 'capture') {
                    capture(cfg);
                }

                return finish();
            }

            // 自动签到入口
            if (cfg.mode !== 'auto') {
                throw createError(
                    'bad_config',
                    '当前不是自动签到入口'
                );
            }

            log(
                'V' + CONFIG.VERSION +
                ' 自动签到任务启动'
            );

            log('北京时间日期：' + dayCN());
            log('Cron 表达式：' + cfg.time);
            log('每日计划触发：' + cfg.cronCount + ' 次');

            log(
                '签到模式：' +
                (cfg.random ? '随机签到' : '固定签到')
            );

            result = await signAll(cfg);

        } catch (error) {

            result = failureResult(
                error,
                '脚本执行异常，请检查模块设置'
            );

            log(result.message, 'ERROR');

            // Cookie抓取失败仍遵循失败通知开关
            if (IS_HTTP) {

                if (cfg && cfg.notifyFail) {
                    notify(
                        'Cookie 抓取失败\n' +
                        result.message
                    );
                }

                return finish();
            }
        }

        // 所有自动签到结果均发送通知
        if (!IS_HTTP) {

            notify(
                buildNotification(result)
            );
        }

        log('任务结束，耗时 ' + elapsed() + ' 秒');

        finish(result);
    }

    main();

})();
