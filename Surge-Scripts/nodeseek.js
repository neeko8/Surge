
/*
 * NodeSeek 多账号签到（始终通知版）
 * 功能：
 * 1. UID 多账号 Cookie 管理
 * 2. 自动抓取和更新 Cookie
 * 3. 固定签到 / 随机签到
 * 4. 每日去重及执行锁
 * 5. 自动签到任务无论结果如何均发送通知
 */

(function () {
    'use strict';

    var origin = 'https://www.nodeseek.com';
    var page = origin + '/board';
    var board = origin + '/api/attendance/board?page=1';

    var prefix = 'minis_nodeseek_v2_';

    var keys = {
        auth: prefix + 'auth_uid_map',
        state: prefix + 'state_uid_map',
        daily: prefix + 'daily',
        lock: prefix + 'lock'
    };

    var fallbackUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

    var isHTTP = typeof $request !== 'undefined';
    var ended = false;
    var cfg;

    // ========================================
    // 1. 基础工具函数
    // ========================================

    function has(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function object(v) {
        return v !== null &&
            typeof v === 'object' &&
            !Array.isArray(v);
    }

    function error(code, msg) {
        var e = new Error(msg);
        e.nsCode = code;
        return e;
    }

    function read(key) {
        try {
            var raw = $persistentStore.read(key);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function write(key, val) {
        try {
            return $persistentStore.write(
                JSON.stringify(val),
                key
            ) === true;
        } catch (e) {
            return false;
        }
    }

    function map(key) {
        var value = read(key);
        return object(value) ? value : {};
    }

    function delay(ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    }

    function dayCN() {
        return new Date(
            Date.now() + 28800000
        ).toISOString().slice(0, 10);
    }

    function failureResult(e, fallback) {
        return {
            status: 'failed',
            code: e && e.nsCode || 'internal_error',
            message: e && e.nsCode
                ? e.message
                : fallback
        };
    }

    // 统一通知函数
    function notify(body) {
        console.log('[NodeSeek] ' + body);

        try {
            $notification.post(
                'NodeSeek 鸡腿签到',
                '',
                body,
                { url: page }
            );
        } catch (e) {
            console.log('[NodeSeek] 通知发送异常');
        }
    }

    function done(result) {
        if (ended) return;

        ended = true;

        $done(isHTTP ? {} : (result || {}));
    }

    // ========================================
    // 2. 模块参数解析
    // ========================================

    function bool(s, label) {
        if (s === 'true') return true;
        if (s === 'false') return false;

        throw error(
            'bad_config',
            label + '仅支持 true 或 false'
        );
    }

    function argumentsForRun() {

        var p = String(
            typeof $argument === 'string'
                ? $argument
                : ''
        ).split('|');

        if (p.length < 7) {
            throw error(
                'bad_config',
                '模块参数不完整，请检查模块编辑页'
            );
        }

        var c = {
            mode: p[0],
            auto: bool(p[1].trim(), '开启自动签到'),
            capture: bool(p[2].trim(), '开启Cookie抓取'),
            time: p[3].trim().replace(/\s+/g, ' '),
            notifyFail: bool(p[4].trim(), '开启失败通知'),
            random: bool(p[5].trim(), '随机签到'),
            manual: p.slice(6).join('|').trim()
        };

        if (!/^(?:[0-5]?\d) (?:[01]?\d|2[0-3]) \* \* \*$/.test(c.time)) {
            throw error(
                'bad_config',
                '签到执行时间须为每日一次，例如 15 8 * * *'
            );
        }

        if (c.mode !== 'auto' && c.mode !== 'capture') {
            throw error(
                'bad_config',
                '脚本入口无效'
            );
        }

        if (c.manual === '-' || c.manual === '""') {
            c.manual = '';
        }

        return c;
    }

    // ========================================
    // 3. Cookie 和 User-Agent 管理
    // ========================================

    function safeUA(s) {
        return typeof s === 'string' &&
            s.length > 0 &&
            s.length <= 1024 &&
            !/[\r\n\x00]/.test(s);
    }

    function getHeader(h, name) {

        if (!h || typeof h !== 'object') {
            return '';
        }

        if (Array.isArray(h)) {
            return h.filter(function (x) {
                return x &&
                    String(x.field).toLowerCase() === name;
            }).map(function (x) {
                return String(x.value);
            }).join('; ');
        }

        var k = Object.keys(h).filter(function (x) {
            return x.toLowerCase() === name;
        })[0];

        if (!k) return '';

        return Array.isArray(h[k])
            ? h[k].join('; ')
            : String(h[k] || '');
    }

    function cookieTag(s) {

        var x = 2166136261;
        var y = 5381;

        for (var n = 0; n < s.length; n++) {

            var code = s.charCodeAt(n);

            x = Math.imul(x ^ code, 16777619) >>> 0;
            y = ((y * 33) ^ code) >>> 0;
        }

        return x.toString(16) +
            '-' +
            y.toString(16) +
            '-' +
            s.length;
    }

    function credentials(raw) {

        var cookie = typeof raw === 'string'
            ? raw.trim().replace(/^cookie\s*:\s*/i, '')
            : '';

        if (
            !cookie ||
            cookie.length > 16384 ||
            /[\r\n\x00]/.test(cookie)
        ) {
            throw error(
                'bad_cookie',
                'Cookie 格式无效：请使用完整单行请求头'
            );
        }

        var parts = cookie.split(';').map(function (s) {
            return s.trim();
        }).filter(Boolean);

        if (
            !parts.length ||
            parts.some(function (s) {
                return !/^[^=;,\s]+=[^;\r\n]*$/.test(s);
            }) ||
            !parts.some(function (s) {
                return s.indexOf('=') < s.length - 1;
            })
        ) {
            throw error(
                'bad_cookie',
                'Cookie 内容无效'
            );
        }

        var stable = parts.filter(function (s) {
            return /^(?:smac|session)=.+$/.test(s);
        });

        return {
            cookie: cookie,
            tag: cookieTag(
                (stable.length ? stable : parts)
                    .slice()
                    .sort()
                    .join(';')
            )
        };
    }

    // ========================================
    // 4. 获取所有已保存账号
    // ========================================

    function savedAccounts(c) {

        var stored = map(keys.auth);
        var output = [];
        var seen = Object.create(null);

        // 手动 Cookie 优先
        if (c.manual) {

            c.manual.split('|||')
                .map(function (s) {
                    return s.trim();
                })
                .filter(Boolean)
                .forEach(function (s, i) {

                    var eq = s.indexOf('=');
                    var semi = s.indexOf(';');
                    var alias = '';
                    var raw = s;

                    if (
                        eq > 0 &&
                        (semi < 0 || eq < semi)
                    ) {

                        var first = s.slice(0, eq).trim();

                        if (!/^(?:smac|session|cf_clearance|__cf_bm|_ga|_gid|pjwt|hmti_|colorscheme)$/i.test(first)) {

                            alias = first;
                            raw = s.slice(eq + 1).trim();
                        }
                    }

                    var v = credentials(raw);
                    var key = 'manual_' + (alias || v.tag);

                    if (seen[key]) return;

                    seen[key] = true;

                    var ua = fallbackUA;

                    Object.keys(stored).forEach(function (k) {

                        if (
                            stored[k] &&
                            stored[k].tag === v.tag &&
                            safeUA(stored[k].ua)
                        ) {
                            ua = stored[k].ua;
                        }
                    });

                    output.push({
                        key: key,
                        name: alias || ('手动#' + (i + 1)),
                        uid: '',
                        cookie: v.cookie,
                        tag: v.tag,
                        ua: ua
                    });
                });

            if (output.length) return output;
        }

        // 读取自动保存的 UID 账号
        Object.keys(stored).forEach(function (k) {

            var a = stored[k];

            if (!a || typeof a.cookie !== 'string') {
                return;
            }

            var v = credentials(a.cookie);
            var key = a.key || k;

            if (seen[key]) return;

            seen[key] = true;

            output.push({
                key: key,
                name: a.name || ('账号#' + (output.length + 1)),
                uid: a.uid || '',
                cookie: v.cookie,
                tag: v.tag,
                ua: safeUA(a.ua) ? a.ua : fallbackUA
            });
        });

        if (!output.length) {
            throw error(
                'no_cookie',
                '尚无 Cookie：请访问个人设置页抓取 Cookie，或手动填写'
            );
        }

        return output;
    }

    // ========================================
    // 5. Cookie 自动抓取
    // ========================================

    function capture(c) {

        if (!c.capture) return;

        var r = $request;
        var u = String(r && r.url || '');

        if (
            !r ||
            !/^GET$/i.test(String(r.method || '')) ||
            !/^https:\/\/www\.nodeseek\.com\/api\/account\/getInfo\/\d+\?/i.test(u) ||
            !/(?:[?&])signature=1(?:&|$)/.test(u) ||
            !/(?:[?&])phone=1(?:&|$)/.test(u)
        ) {
            return;
        }

        if (
            typeof $response === 'undefined' ||
            !$response
        ) {
            return;
        }

        var code = Number(
            $response.status || $response.statusCode
        );

        if (!(code >= 200 && code < 300)) {
            return;
        }

        var body;

        try {
            body = JSON.parse($response.body);
        } catch (e) {
            return;
        }

        if (
            !body ||
            body.success !== true ||
            !object(body.detail)
        ) {
            return;
        }

        var uid = body.detail.member_id == null
            ? ''
            : String(body.detail.member_id).trim();

        var name = body.detail.member_name == null
            ? ''
            : String(body.detail.member_name).trim();

        if (!uid) return;

        var raw = getHeader(r.headers, 'cookie');
        var ua = getHeader(r.headers, 'user-agent');
        var v;

        if (!raw || !safeUA(ua)) return;

        try {
            v = credentials(raw);
        } catch (e) {
            return;
        }

        var key = 'uid_' + uid;
        var accounts = map(keys.auth);
        var previous = accounts[key];

        name = name || 'UID:' + uid;

        // Cookie 未发生变化，不重复通知
        if (
            previous &&
            previous.cookie === v.cookie &&
            previous.ua === ua &&
            previous.name === name
        ) {
            return;
        }

        accounts[key] = {
            key: key,
            uid: uid,
            name: name,
            cookie: v.cookie,
            tag: v.tag,
            ua: ua,
            at: Date.now()
        };

        if (!write(keys.auth, accounts)) {

            if (c.notifyFail) {
                notify(
                    'Cookie 抓取失败\n' +
                    'Surge 本地存储写入失败'
                );
            }

            return;
        }

        notify(
            (previous ? '已更新账号：' : '已收录新账号：') +
            name +
            '（UID: ' + uid + '）\n' +
            '当前共保存 ' +
            Object.keys(accounts).length +
            ' 个账号'
        );
    }

    // ========================================
    // 6. 签到执行锁
    // ========================================

    function acquire() {

        var now = Date.now();
        var old = read(keys.lock);

        if (
            old &&
            Number.isFinite(old.until) &&
            old.until > now &&
            old.until < now + 180000
        ) {
            return null;
        }

        var lock = {
            owner: now + '-' +
                Math.random().toString(36).slice(2),
            until: now + 180000
        };

        if (!write(keys.lock, lock)) {
            throw error(
                'storage_failed',
                '无法写入执行锁，未发送签到请求'
            );
        }

        var check = read(keys.lock);

        return check && check.owner === lock.owner
            ? lock
            : null;
    }

    function owns(lock) {

        var current = read(keys.lock);

        return current &&
            current.owner === lock.owner &&
            current.until > Date.now();
    }

    function release(lock) {

        var current = read(keys.lock);

        if (current && current.owner === lock.owner) {

            write(keys.lock, {
                owner: '',
                until: 0
            });
        }
    }

    // ========================================
    // 7. HTTP 网络请求
    // ========================================

    function request(account, lock, method, url) {

        return new Promise(function (resolve, reject) {

            var finished = false;

            var timer = setTimeout(function () {

                finish(error(
                    'network_timeout',
                    '请求超时，结果未确认，未自动重试'
                ));

            }, 15000);

            function finish(e, data) {

                if (finished || ended) return;

                finished = true;

                clearTimeout(timer);

                if (e) {
                    reject(e);
                } else {
                    resolve(data);
                }
            }

            try {

                var fn = $httpClient[method.toLowerCase()];

                if (typeof fn !== 'function') {

                    return finish(error(
                        'api_unavailable',
                        'Surge 不支持该 HTTP 方法'
                    ));
                }

                fn.call($httpClient, {

                    url: url,

                    headers: {
                        Cookie: account.cookie,
                        'User-Agent': account.ua,
                        Origin: origin,
                        Referer: page,
                        Accept: 'application/json'
                    },

                    timeout: 12,

                    'auto-redirect': false,
                    'auto-cookie': false

                }, function (err, response, body) {

                    if (finished || ended) return;

                    if (!owns(lock)) {

                        return finish(error(
                            'lock_lost',
                            '执行锁已失效，结果未确认'
                        ));
                    }

                    if (err) {

                        return finish(error(
                            'network_error',
                            '网络请求失败，结果未确认，未自动重试'
                        ));
                    }

                    finish(null, {
                        status: Number(
                            response &&
                            (response.status || response.statusCode)
                        ),
                        body: body
                    });
                });

            } catch (e) {

                finish(error(
                    'network_error',
                    '无法发送网络请求，未自动重试'
                ));
            }
        });
    }

    // ========================================
    // 8. 解析服务器响应
    // ========================================

    function jsonResponse(r) {

        var s = r.status;
        var j;

        if (s >= 300 && s < 400) {
            throw error(
                'redirect',
                '接口发生跳转，请重新登录并抓取 Cookie'
            );
        }

        if (s === 401) {
            throw error(
                'unauthorized',
                '登录态失效，请重新登录'
            );
        }

        if (s === 403) {
            throw error(
                'forbidden',
                '网站拒绝请求或要求验证，请在浏览器处理'
            );
        }

        if (s === 429) {
            throw error(
                'rate_limited',
                '请求频率受限，未自动重试'
            );
        }

        if (!(s >= 200 && s < 300)) {
            throw error(
                'http_error',
                'HTTP ' +
                (Number.isFinite(s) ? s : '未知') +
                '，未自动重试'
            );
        }

        try {
            j = JSON.parse(r.body);
        } catch (e) {}

        if (!object(j)) {
            throw error(
                'unknown_response',
                '接口未返回有效 JSON，结果未确认'
            );
        }

        return j;
    }

    function attendanceState(r) {

        var j = jsonResponse(r);

        var msg = typeof j.message === 'string'
            ? j.message
            : '';

        if (/wrong page|未登录|尚未登录|请先登录|登录(?:已)?(?:失效|过期)|not\s+logged\s+in|unauthori[sz]ed|forbidden/i.test(msg)) {

            throw error(
                'unauthorized',
                '登录态无效或需要网站验证，请重新登录并抓取 Cookie'
            );
        }

        if (
            has(j, 'error') ||
            has(j, 'errors') ||
            (has(j, 'success') && typeof j.success !== 'boolean') ||
            (has(j, 'code') && j.code !== 0 && j.code !== 200)
        ) {
            throw error(
                'unknown_response',
                '状态接口返回错误或未知标记，未发送签到请求'
            );
        }

        if (
            j.success === false ||
            /\berror\b|\bfail(?:ed|ure)?\b|拒绝|异常|错误|denied|expired|login\s+required/i.test(msg)
        ) {
            throw error(
                'board_failed',
                '无法读取签到状态，未发送签到请求'
            );
        }

        if (!has(j, 'record')) {
            throw error(
                'unknown_response',
                '状态接口缺少签到记录'
            );
        }

        if (j.record === null) {
            return {
                status: 'unclaimed'
            };
        }

        if (!object(j.record)) {
            throw error(
                'unknown_response',
                '无法识别签到记录'
            );
        }

        var g = j.record.gain;

        return {
            status: 'already',
            message: '今日已签到',
            gain: typeof g === 'number' &&
                Number.isFinite(g) &&
                g >= 0
                ? g
                : null
        };
    }

    function verifyPost(r) {

        var j = jsonResponse(r);

        if (
            j.success === true &&
            !has(j, 'error') &&
            !has(j, 'errors')
        ) {
            return;
        }

        if (j.success === false) {

            throw error(
                'business_failed',
                '网站拒绝签到请求，请在网站查看原因，未自动重试'
            );
        }

        throw error(
            'unknown_response',
            '签到响应无法确认，未自动重试'
        );
    }

    // ========================================
    // 9. 每日执行记录
    // ========================================

    function attempted(d, key, today) {

        return !!(
            d &&
            d.day === today &&
            d.accounts &&
            has(d.accounts, key)
        );
    }

    function mark(key, today) {

        var d = read(keys.daily);
        var entries = Object.create(null);

        if (
            d &&
            d.day === today &&
            object(d.accounts)
        ) {

            Object.keys(d.accounts).forEach(function (k) {
                entries[k] = d.accounts[k];
            });
        }

        entries[key] = Date.now();

        return write(keys.daily, {
            day: today,
            at: Date.now(),
            accounts: entries
        });
    }

    // ========================================
    // 10. 单账号签到
    // ========================================

    async function signOne(a, lock, today, c) {

        var previous = map(keys.state)[a.key];

        // 检查本地签到缓存
        if (
            previous &&
            previous.day === today &&
            /^(success|already|cached)$/.test(previous.status)
        ) {

            return {
                status: 'cached',
                message: '今日已签到，未发送请求',
                gain: previous.gain
            };
        }

        // 检查是否已经运行过
        if (attempted(read(keys.daily), a.key, today)) {

            return {
                status: 'skipped',
                message: '今日已自动执行过一次，不重复请求'
            };
        }

        // 保存每日执行记录
        if (!mark(a.key, today)) {

            throw error(
                'storage_failed',
                '无法保存每日执行记录，未发送签到请求'
            );
        }

        if (!owns(lock)) {

            throw error(
                'lock_lost',
                '执行锁已失效，未发送签到请求'
            );
        }

        // 第一步：查询签到状态
        console.log(
            '[NodeSeek] ' + a.name + '：查询签到状态'
        );

        var result = attendanceState(
            await request(a, lock, 'GET', board)
        );

        if (result.status !== 'unclaimed') {
            return result;
        }

        // 第二步：执行签到
        console.log(
            '[NodeSeek] ' + a.name + '：执行签到'
        );

        verifyPost(
            await request(
                a,
                lock,
                'POST',
                origin +
                '/api/attendance?random=' +
                (c.random ? 'true' : 'false')
            )
        );

        // 第三步：验证签到结果
        console.log(
            '[NodeSeek] ' + a.name + '：验证签到结果'
        );

        var check = attendanceState(
            await request(a, lock, 'GET', board)
        );

        if (check.status !== 'already') {

            throw error(
                'unconfirmed',
                '签到后未查到记录，结果未确认，未自动重试'
            );
        }

        return {
            status: 'success',
            message: '签到成功',
            gain: check.gain
        };
    }

    // ========================================
    // 11. 多账号签到
    // ========================================

    async function sign(c) {

        if (!c.auto) {

            return {
                status: 'disabled',
                message: '自动签到已关闭'
            };
        }

        var today = dayCN();
        var accounts = savedAccounts(c);
        var lock = acquire();

        if (!lock) {

            return {
                status: 'busy',
                message: '已有签到任务正在运行，本次跳过'
            };
        }

        var details = [];
        var failed = false;

        console.log(
            '[NodeSeek] 共读取 ' +
            accounts.length +
            ' 个账号'
        );

        try {

            for (var i = 0; i < accounts.length; i++) {

                var a = accounts[i];

                var label = a.uid
                    ? a.name + '(' + a.uid + ')'
                    : a.name;

                var result;

                console.log(
                    '[NodeSeek] 开始处理：' + label
                );

                try {

                    result = await signOne(
                        a,
                        lock,
                        today,
                        c
                    );

                } catch (e) {

                    result = failureResult(
                        e,
                        '脚本执行异常，未自动重试'
                    );
                }

                result.at = Date.now();
                result.day = today;
                result.mode = 'auto';
                result.key = a.key;

                // 重新读取状态，避免覆盖其他账号数据
                var states = map(keys.state);

                states[a.key] = result;

                write(keys.state, states);

                var gain = result.gain == null
                    ? ''
                    : ' (+' + result.gain + ')';

                if (result.status === 'success') {

                    details.push(
                        label + '：签到成功' + gain
                    );

                } else if (
                    result.status === 'already' ||
                    result.status === 'cached'
                ) {

                    details.push(
                        label + '：今日已签到' + gain
                    );

                } else if (result.status === 'skipped') {

                    details.push(
                        label + '：今日已执行过，未重复请求'
                    );

                } else {

                    failed = true;

                    details.push(
                        label + '：失败 - ' + result.message
                    );
                }

                // 多账号之间间隔3秒
                if (i + 1 < accounts.length) {
                    await delay(3000);
                }
            }

        } finally {

            release(lock);
        }

        return {
            status: failed ? 'partial_or_failed' : 'ok',
            details: details
        };
    }

    // ========================================
    // 12. 主函数：始终通知
    // ========================================

    async function main() {

        var result;

        try {

            cfg = argumentsForRun();

            // HTTP Cookie 抓取模式
            if (isHTTP) {

                if (cfg.mode === 'capture') {
                    capture(cfg);
                }

                return done();
            }

            // 自动签到模式
            if (cfg.mode !== 'auto') {

                throw error(
                    'bad_config',
                    '当前不是自动签到入口'
                );
            }

            console.log(
                '[NodeSeek] 自动任务启动：' +
                new Date().toLocaleString()
            );

            result = await sign(cfg);

        } catch (e) {

            result = failureResult(
                e,
                '脚本执行异常，请检查模块设置'
            );

            if (isHTTP) {
                return done();
            }
        }

        // ====================================
        // 核心修改：取消原有通知条件
        // 所有自动签到结果统一在这里发送通知
        // ====================================

        if (!isHTTP) {

            var message =
                Array.isArray(result.details) &&
                result.details.length

                    ? result.details.join('\n')

                    : (
                        result.message ||
                        '任务执行完成'
                    );

            if (result.status === 'failed') {

                message = '签到失败\n' + message;
            }

            // 无条件通知
            notify(message);
        }

        done(result);
    }

    main();

})();
