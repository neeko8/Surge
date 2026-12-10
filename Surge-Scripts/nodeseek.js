/* NodeSeek 鸡腿签到 多账号UID版 — Surge JavaScriptCore.
 * - 监听设置页 /api/account/getInfo/<uid>（需含 signature=1 与 phone=1），按 member_id + member_name 保存多账号 Cookie
 * - 支持随机签到开关（random=true/false）与手动多账号配置（备注名=Cookie|||备注名2=Cookie2）
 * - 保留防跳转、不重放失败 POST、按北京时间去重、串行执行防风控与汇总通知
 */
(function () {
  'use strict';
  var ORIGIN = 'https://www.nodeseek.com';
  var PAGE = ORIGIN + '/board';
  var BOARD = ORIGIN + '/api/attendance/board?page=1';
  var KEY = {
    auth: 'minis_nodeseek_v2_auth_uid_map',
    state: 'minis_nodeseek_v2_state_uid_map',
    daily: 'minis_nodeseek_v2_daily',
    lock: 'minis_nodeseek_v2_lock'
  };
  var completed = false;
  var cfg = null;
  var inRequest = typeof $request !== 'undefined';
  var DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

  function attendanceUrl(c) {
    return ORIGIN + '/api/attendance?random=' + (c && c.random ? 'true' : 'false');
  }
  function end(result) {
    if (completed) return;
    completed = true;
    $done(inRequest ? {} : (result || {}));
  }
  function read(key) {
    try { var s = $persistentStore.read(key); return s ? JSON.parse(s) : null; }
    catch (_) { return null; }
  }
  function write(key, value) {
    try { return $persistentStore.write(JSON.stringify(value), key) === true; }
    catch (_) { return false; }
  }
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function failure(code, text) {
    var e = new Error(text); e.nsCode = code; return e;
  }
  function bool(value, name) {
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw failure('bad_config', name + '仅支持 true 或 false');
  }
  function parseArgs() {
    var p = String(typeof $argument === 'string' ? $argument : '').split('|');
    if (p.length < 7) throw failure('bad_config', '模块参数不完整，请检查模块编辑页');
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
      throw failure('bad_config', '签到执行时间须为每日一次，例如 0 8 * * * 或 30 7 * * *');
    }
    if (c.mode !== 'auto' && c.mode !== 'capture') {
      throw failure('bad_config', '脚本入口无效，请重新安装本模块');
    }
    if (c.manual === '-' || c.manual === '""') c.manual = '';
    return c;
  }
  function notifyFailureEnabled() {
    if (cfg) return cfg.notifyFail;
    var p = String(typeof $argument === 'string' ? $argument : '').split('|');
    return String(p[4] || '').trim() !== 'false';
  }
  function header(headers, name) {
    if (!headers || typeof headers !== 'object') return '';
    if (Array.isArray(headers)) {
      return headers.filter(function (h) { return h && String(h.field).toLowerCase() === name; })
        .map(function (h) { return String(h.value); }).join('; ');
    }
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === name) {
        return Array.isArray(headers[keys[i]]) ? headers[keys[i]].join('; ') : String(headers[keys[i]] || '');
      }
    }
    return '';
  }
  function cookieInfo(raw) {
    var cookie = typeof raw === 'string' ? raw.trim().replace(/^cookie\s*:\s*/i, '') : '';
    if (!cookie || cookie.length > 16384 || /[\r\n\x00]/.test(cookie)) {
      throw failure('bad_cookie', 'Cookie 格式无效：请填写完整单行 Cookie');
    }
    var parts = cookie.split(';').map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length || parts.some(function (p) { return !/^[^=;,\s]+=[^;\r\n]*$/.test(p); }) ||
        !parts.some(function (p) { return p.indexOf('=') < p.length - 1; })) {
      throw failure('bad_cookie', 'Cookie 格式无效：请填写完整 Cookie 请求头内容');
    }
    var stable = parts.filter(function (p) { return /^(?:smac|session)=.+$/.test(p); });
    return { cookie: cookie, tag: fingerprint((stable.length ? stable : parts).slice().sort().join(';')) };
  }
  function fingerprint(s) {
    var a = 2166136261, b = 5381;
    for (var i = 0; i < s.length; i++) {
      a = Math.imul(a ^ s.charCodeAt(i), 16777619) >>> 0;
      b = ((b * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return a.toString(16) + '-' + b.toString(16) + '-' + s.length;
  }
  function uaSafe(ua) {
    return typeof ua === 'string' && ua.length > 0 && ua.length <= 1024 && !/[\r\n\x00]/.test(ua);
  }
  function getAuthMap() {
    var m = read(KEY.auth);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  }
  function getStateMap() {
    var m = read(KEY.state);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  }
  function parseManualEntry(entry, idx) {
    var alias = '';
    var rawCookie = entry;
    var eqIdx = entry.indexOf('=');
    var semiIdx = entry.indexOf(';');
    if (eqIdx > 0 && (semiIdx === -1 || eqIdx < semiIdx)) {
      var prefix = entry.slice(0, eqIdx).trim();
      if (/[^\x00-\x7F]/.test(prefix) || !/^(?:smac|session|cf_clearance|__cf_bm|_ga|_gid)$/i.test(prefix)) {
        alias = prefix;
        rawCookie = entry.slice(eqIdx + 1).trim();
      }
    }
    var info = cookieInfo(rawCookie);
    var key = alias ? ('manual_' + alias) : ('manual_' + info.tag);
    return {
      key: key,
      name: alias || ('手动#' + idx),
      uid: '',
      cookie: info.cookie,
      tag: info.tag
    };
  }
  function accountsFor(c) {
    var map = getAuthMap();
    var list = [];
    var seen = {};

    if (c.manual) {
      var rawList = c.manual.split('|||').map(function (s) { return s.trim(); }).filter(Boolean);
      for (var i = 0; i < rawList.length; i++) {
        var mAcc = parseManualEntry(rawList[i], i + 1);
        if (seen[mAcc.key]) continue;
        seen[mAcc.key] = true;
        var matchedUa = DEFAULT_UA;
        Object.keys(map).forEach(function (k) {
          if (map[k] && map[k].tag === mAcc.tag && uaSafe(map[k].ua)) matchedUa = map[k].ua;
        });
        mAcc.ua = matchedUa;
        list.push(mAcc);
      }
      if (list.length) return list;
    }

    var keys = Object.keys(map);
    for (var j = 0; j < keys.length; j++) {
      var item = map[keys[j]];
      if (!item || typeof item.cookie !== 'string') continue;
      var a = cookieInfo(item.cookie);
      var key = item.key || keys[j];
      if (seen[key]) continue;
      seen[key] = true;
      list.push({
        key: key,
        name: item.name || ('账号#' + (list.length + 1)),
        uid: item.uid || '',
        cookie: a.cookie,
        tag: a.tag,
        ua: uaSafe(item.ua) ? item.ua : DEFAULT_UA
      });
    }

    if (!list.length) {
      throw failure('no_cookie', '尚无 Cookie：请开启抓取并访问个人设置页，或手动填写 Cookie');
    }
    return list;
  }
  function dayCN() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
  function announce(body) {
    try { $notification.post('NodeSeek 鸡腿签到', '', body, { 'url': PAGE }); } catch (_) {}
  }
  function stateFor(accKey) {
    var m = getStateMap();
    return m[accKey] || null;
  }
  function saveState(accKey, res) {
    var m = getStateMap();
    m[accKey] = res;
    return write(KEY.state, m);
  }
  function isSettingsGetInfoUrl(url) {
    var u = String(url || '');
    if (!/^https:\/\/www\.nodeseek\.com\/api\/account\/getInfo\/\d+\?/i.test(u)) return false;
    return /(?:^|[?&])signature=1(?:&|$)/.test(u) && /(?:^|[?&])phone=1(?:&|$)/.test(u);
  }
  function capture(c) {
    if (!c.capture) return { status: 'capture_disabled' };
    var r = $request;
    if (!r || !isSettingsGetInfoUrl(r.url) || !/^GET$/i.test(String(r.method || ''))) {
      return { status: 'capture_ignored' };
    }
    if (typeof $response === 'undefined' || !$response) return { status: 'capture_ignored' };

    var respStatus = Number($response.status || $response.statusCode);
    if (!(respStatus >= 200 && respStatus < 300)) return { status: 'capture_ignored' };

    var j;
    try {
      j = typeof $response.body === 'string' ? JSON.parse($response.body) : null;
    } catch (_) { return { status: 'capture_ignored' }; }
    if (!j || j.success !== true || !j.detail || typeof j.detail !== 'object') {
      return { status: 'capture_ignored' };
    }

    var uid = j.detail.member_id != null ? String(j.detail.member_id).trim() : '';
    var name = j.detail.member_name != null ? String(j.detail.member_name).trim() : '';
    if (!uid) return { status: 'capture_ignored' };

    var rawCookie = header(r.headers, 'cookie');
    if (!rawCookie) return { status: 'capture_ignored' };
    var a;
    try { a = cookieInfo(rawCookie); } catch (_) { return { status: 'capture_ignored' }; }
    var ua = header(r.headers, 'user-agent');
    if (!uaSafe(ua)) return { status: 'capture_ignored' };

    var accKey = 'uid_' + uid;
    var displayName = name || ('UID:' + uid);
    var map = getAuthMap();
    var old = map[accKey];
    var isNew = !old;
    if (!isNew && old.cookie === a.cookie && old.ua === ua && old.name === displayName) {
      return { status: 'capture_unchanged' };
    }

    map[accKey] = {
      key: accKey,
      uid: uid,
      name: displayName,
      cookie: a.cookie,
      tag: a.tag,
      ua: ua,
      at: Date.now()
    };
    if (!write(KEY.auth, map)) {
      if (c.notifyFail) announce('Cookie 抓取失败\nSurge 本地存储写入失败');
      return { status: 'capture_failed' };
    }
    var countNow = Object.keys(map).length;
    announce((isNew ? '已收录新账号：' : '已更新账号：') + displayName + '（UID: ' + uid + '）\n当前共保存 ' + countNow + ' 个账号');
    return { status: 'captured' };
  }
  function acquire() {
    var old = read(KEY.lock), now = Date.now();
    if (old && Number.isFinite(old.until) && old.until > now && old.until < now + 180000) return null;
    var guard = { owner: now + '-' + Math.random().toString(36).slice(2), until: now + 180000 };
    if (!write(KEY.lock, guard)) throw failure('storage_failed', 'Surge 本地存储不可写，未发送签到请求');
    var check = read(KEY.lock);
    return check && check.owner === guard.owner ? guard : null;
  }
  function owns(guard) {
    var x = read(KEY.lock);
    return x && x.owner === guard.owner && x.until > Date.now();
  }
  function release(guard) {
    if (!guard) return;
    var x = read(KEY.lock);
    if (x && x.owner === guard.owner) write(KEY.lock, { owner: '', until: 0 });
  }
  function request(a, guard, method, url) {
    return new Promise(function (resolve, reject) {
      var settled = false, timer;
      function finish(err, data) {
        if (settled || completed) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) reject(err); else resolve(data);
      }
      timer = setTimeout(function () { finish(failure('network_timeout', '请求超时；结果未确认，请先打开网站查看，未自动重试')); }, 15000);
      try {
        var options = {
          url: url,
          headers: { 'Cookie': a.cookie, 'User-Agent': a.ua, 'Origin': ORIGIN, 'Referer': PAGE, 'Accept': 'application/json' },
          timeout: 12,
          'auto-redirect': false,
          'auto-cookie': false
        };
        var fn = $httpClient[String(method || 'GET').toLowerCase()];
        if (typeof fn !== 'function') return finish(failure('api_unavailable', 'Surge HTTP API 不支持 ' + method));
        fn.call($httpClient, options, function (error, response, data) {
          if (settled || completed) return;
          if (!owns(guard)) return finish(failure('lock_lost', '执行锁已失效；结果未确认，请打开网站查看'));
          if (error) return finish(failure('network_error', '网络请求失败；结果未确认，请先打开网站查看，未自动重试'));
          finish(null, { status: Number(response && (response.status || response.statusCode)), body: data });
        });
      } catch (_) { finish(failure('network_error', '无法发送网络请求，未自动重试')); }
    });
  }
  function parseJSON(r) {
    if (r.status >= 300 && r.status < 400) throw failure('redirect', '接口发生跳转，已停止；请重新登录并访问设置页抓取 Cookie');
    if (r.status === 401) throw failure('unauthorized', '登录态失效，请重新登录并访问设置页抓取 Cookie');
    if (r.status === 403) throw failure('forbidden', '请求被拒绝或需网站验证，请在浏览器完成验证后重新抓取 Cookie');
    if (r.status === 429) throw failure('rate_limited', '请求过于频繁，请稍后手动处理，未自动重试');
    if (!(r.status >= 200 && r.status < 300)) throw failure('http_error', '接口返回 HTTP ' + (Number.isFinite(r.status) ? r.status : '未知') + '，未自动重试');
    var j;
    try { j = typeof r.body === 'string' ? JSON.parse(r.body) : null; } catch (_) {}
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw failure('unknown_response', '接口未返回有效 JSON；可能需要网站验证，结果未确认');
    return j;
  }
  function boardState(r) {
    var j = parseJSON(r), msg = typeof j.message === 'string' ? j.message : '';
    if (/wrong page|未登录|尚未登录|请先登录|登录(?:已)?(?:失效|过期)|not\s+logged\s+in|unauthori[sz]ed|forbidden/i.test(msg)) {
      throw failure('unauthorized', '登录态无效或需要网站验证，请重新登录并访问设置页抓取 Cookie');
    }
    if (Object.prototype.hasOwnProperty.call(j, 'error') || Object.prototype.hasOwnProperty.call(j, 'errors') ||
        (Object.prototype.hasOwnProperty.call(j, 'success') && typeof j.success !== 'boolean') ||
        (Object.prototype.hasOwnProperty.call(j, 'code') && j.code !== 0 && j.code !== 200)) {
      throw failure('unknown_response', '状态接口含错误或未知标记，未发送签到请求');
    }
    if (j.success === false) {
      throw failure('board_failed', '无法读取今日签到状态，请打开 NodeSeek 查看，未发送签到请求');
    }
    if (/\berror\b|\bfail(?:ed|ure)?\b|拒绝|异常|错误|denied|expired|login\s+required/i.test(msg)) {
      throw failure('board_failed', '状态接口报告错误，未发送签到请求');
    }
    if (!Object.prototype.hasOwnProperty.call(j, 'record')) throw failure('unknown_response', '状态接口缺少签到记录，未发送签到请求');
    if (j.record === null) return { status: 'unclaimed' };
    if (j.record && typeof j.record === 'object' && !Array.isArray(j.record)) {
      var gain = typeof j.record.gain === 'number' && Number.isFinite(j.record.gain) && j.record.gain >= 0 ? j.record.gain : null;
      return { status: 'already', message: '今日已签到', gain: gain };
    }
    throw failure('unknown_response', '状态接口返回了无法识别的签到记录，未发送签到请求');
  }
  function attendanceResult(r) {
    var j = parseJSON(r);
    if (j.success === true && !Object.prototype.hasOwnProperty.call(j, 'error') && !Object.prototype.hasOwnProperty.call(j, 'errors')) return;
    if (j.success === false) throw failure('business_failed', '网站拒绝了签到请求，请打开 NodeSeek 查看详细原因，未自动重试');
    throw failure('unknown_response', '签到接口返回结构无法确认，未自动重试');
  }
  function wasAttempted(daily, accKey, today) {
    return !!(daily && daily.day === today && daily.accounts && Object.prototype.hasOwnProperty.call(daily.accounts, accKey));
  }
  function markAttempted(today, accKey) {
    var daily = read(KEY.daily);
    var accounts = {};
    if (daily && daily.day === today && daily.accounts && typeof daily.accounts === 'object') {
      Object.keys(daily.accounts).forEach(function (k) { accounts[k] = daily.accounts[k]; });
    }
    accounts[accKey] = Date.now();
    return write(KEY.daily, { day: today, at: Date.now(), accounts: accounts });
  }
  async function signOne(a, guard, today, c) {
    var prev = stateFor(a.key);
    if (prev && prev.day === today && (prev.status === 'success' || prev.status === 'already')) {
      return { status: 'cached', message: '今日已签到，未发送请求', gain: prev.gain };
    }
    var daily = read(KEY.daily);
    if (wasAttempted(daily, a.key, today)) {
      return { status: 'skipped', message: '今日已自动执行过一次，不重复请求' };
    }
    if (!markAttempted(today, a.key)) {
      throw failure('storage_failed', '无法保存每日执行记录，未发送签到请求');
    }
    if (!owns(guard)) throw failure('lock_lost', '执行锁已失效，未发送签到请求');

    var res = boardState(await request(a, guard, 'GET', BOARD));
    if (res.status === 'unclaimed') {
      attendanceResult(await request(a, guard, 'POST', attendanceUrl(c)));
      var verified = boardState(await request(a, guard, 'GET', BOARD));
      if (verified.status !== 'already') {
        throw failure('unconfirmed', '签到后未查到今日签到记录；结果未确认，请打开网站查看，未自动重试');
      }
      res = { status: 'success', message: '签到成功', gain: verified.gain };
    }
    return res;
  }
  async function sign(c) {
    if (!c.auto) return { status: 'disabled', message: '自动签到已关闭' };
    var today = dayCN();
    var accounts = accountsFor(c);
    var guard = acquire();
    if (!guard) return { status: 'busy', message: '已有签到正在执行，请稍后查看结果' };

    var lines = [];
    var hasFailure = false;
    var hasNewSuccess = false;

    try {
      for (var i = 0; i < accounts.length; i++) {
        var acc = accounts[i];
        var label = acc.uid ? (acc.name + '(' + acc.uid + ')') : acc.name;
        var itemRes;
        try {
          itemRes = await signOne(acc, guard, today, c);
        } catch (e) {
          itemRes = {
            status: 'failed',
            code: e && e.nsCode || 'internal_error',
            message: e && e.nsCode ? e.message : '脚本执行异常，请查看模块设置，未自动重试'
          };
        }
        itemRes.at = Date.now();
        itemRes.day = today;
        itemRes.mode = 'auto';
        itemRes.key = acc.key;
        saveState(acc.key, itemRes);

        if (itemRes.status === 'success') {
          hasNewSuccess = true;
          lines.push(label + ': 成功' + (itemRes.gain == null ? '' : ' +' + itemRes.gain));
        } else if (itemRes.status === 'already' || itemRes.status === 'cached') {
          lines.push(label + ': 今日已签到' + (itemRes.gain == null ? '' : ' (' + itemRes.gain + ')'));
        } else if (itemRes.status === 'skipped') {
          lines.push(label + ': 今日已执行过');
        } else {
          hasFailure = true;
          lines.push(label + ': 失败 - ' + itemRes.message);
        }

        if (i < accounts.length - 1) await sleep(3000);
      }
    } finally {
      release(guard);
    }

    if (hasNewSuccess || (hasFailure && notifyFailureEnabled())) {
      announce(lines.join('\n'));
    }
    return { status: hasFailure ? 'partial_or_failed' : 'ok', details: lines };
  }
  async function main() {
    try {
      cfg = parseArgs();
      if (cfg.mode === 'capture') {
        if (inRequest) capture(cfg);
        return end();
      }
      if (inRequest) return end();
      end(await sign(cfg));
    } catch (e) {
      var r = {
        status: 'failed',
        code: e && e.nsCode || 'internal_error',
        message: e && e.nsCode ? e.message : '脚本执行异常，请检查模块设置'
      };
      if (!inRequest && notifyFailureEnabled()) announce('签到失败\n' + r.message);
      end(r);
    }
  }
  main();
})();
