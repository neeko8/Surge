/* NodeSeek 鸡腿签到 v1.1.0-multi — Surge JavaScriptCore.
 * Local-only cron + multi-account board-response capture. No interactive sign-in entry.
 * No redirects, POST retries, raw response logging or remote notifications.
 */
(function () {
  'use strict';
  var ORIGIN = 'https://www.nodeseek.com';
  var PAGE = ORIGIN + '/board';
  var BOARD = ORIGIN + '/api/attendance/board?page=1';
  var API = ORIGIN + '/api/attendance?random=false';
  var KEY = {
    auth: 'minis_nodeseek_v1_auth',
    state: 'minis_nodeseek_v1_state',
    daily: 'minis_nodeseek_v1_daily',
    lock: 'minis_nodeseek_v1_lock'
  };
  var completed = false;
  var cfg = null;
  var inRequest = typeof $request !== 'undefined';
  var DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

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
    if (p.length < 6) throw failure('bad_config', '模块参数不完整，请检查模块编辑页');
    var c = {
      mode: p[0],
      auto: bool(p[1].trim(), '开启自动签到'),
      capture: bool(p[2].trim(), '开启Cookie抓取'),
      time: p[3].trim().replace(/\s+/g, ' '),
      notifyFail: bool(p[4].trim(), '开启失败通知'),
      manual: p.slice(5).join('|').trim()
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
    return {
      cookie: cookie,
      tag: fingerprint((stable.length ? stable : parts).slice().sort().join(';'))
    };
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
  function normalizeAuthStore(raw) {
    var map = {};
    if (!raw || typeof raw !== 'object') return map;
    if (raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
      Object.keys(raw.accounts).forEach(function (k) {
        var item = raw.accounts[k];
        if (item && typeof item.cookie === 'string') {
          var t = item.tag || k;
          map[t] = {
            cookie: item.cookie,
            tag: t,
            ua: uaSafe(item.ua) ? item.ua : DEFAULT_UA,
            at: item.at || 0
          };
        }
      });
      return map;
    }
    if (typeof raw.cookie === 'string') {
      try {
        var info = cookieInfo(raw.cookie);
        map[info.tag] = {
          cookie: info.cookie,
          tag: raw.tag || info.tag,
          ua: uaSafe(raw.ua) ? raw.ua : DEFAULT_UA,
          at: raw.at || 0
        };
      } catch (_) {}
    }
    return map;
  }
  function authListFor(c) {
    var savedMap = normalizeAuthStore(read(KEY.auth));
    var list = [];
    var seen = {};

    if (c.manual) {
      var lines = c.manual.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      for (var i = 0; i < lines.length; i++) {
        var manual = cookieInfo(lines[i]);
        if (seen[manual.tag]) continue;
        seen[manual.tag] = true;
        var matched = savedMap[manual.tag];
        manual.ua = matched && uaSafe(matched.ua) ? matched.ua : DEFAULT_UA;
        manual.source = '手动参数';
        manual.label = '手动#' + (list.length + 1) + ' (' + manual.tag.slice(0, 6) + ')';
        list.push(manual);
      }
    }

    var savedKeys = Object.keys(savedMap).sort(function (k1, k2) {
      return (savedMap[k1].at || 0) - (savedMap[k2].at || 0);
    });
    for (var j = 0; j < savedKeys.length; j++) {
      var item = savedMap[savedKeys[j]];
      if (seen[item.tag]) continue;
      seen[item.tag] = true;
      list.push({
        cookie: item.cookie,
        tag: item.tag,
        ua: uaSafe(item.ua) ? item.ua : DEFAULT_UA,
        source: '自动抓取',
        label: '账号#' + (list.length + 1) + ' (' + item.tag.slice(0, 6) + ')'
      });
    }

    if (!list.length) {
      throw failure('no_cookie', '尚无 Cookie：请开启抓取并登录访问 NodeSeek，或手动填写 Cookie');
    }
    return list;
  }
  function dayCN() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function announce(body) {
    try { $notification.post('NodeSeek 鸡腿签到', '', body, {'url': PAGE}); } catch (_) {}
  }
  function notifyResult(result) {
    var prefix = result.label ? '[' + result.label + '] ' : '';
    if (result.status === 'success') {
      announce(prefix + '签到成功' + (result.gain == null ? '' : '，获得 ' + result.gain + ' 个鸡腿'));
    } else if (result.status === 'failed' && notifyFailureEnabled()) {
      announce(prefix + '签到失败\n' + result.message);
    }
  }
  function stateFor(a) {
    var s = read(KEY.state);
    if (!s || typeof s !== 'object') return null;
    if (s.accounts && typeof s.accounts === 'object' && !Array.isArray(s.accounts)) {
      return s.accounts[a.tag] || null;
    }
    return s.tag === a.tag ? s : null;
  }
  function saveAccountState(a, item) {
    var s = read(KEY.state);
    var map = {};
    if (s && typeof s === 'object') {
      if (s.accounts && typeof s.accounts === 'object' && !Array.isArray(s.accounts)) {
        Object.keys(s.accounts).forEach(function (k) { map[k] = s.accounts[k]; });
      } else if (s.tag) {
        map[s.tag] = s;
      }
    }
    map[a.tag] = item;
    return write(KEY.state, {updatedAt: Date.now(), accounts: map});
  }
  function capture(c) {
    if (!c.capture) return {status: 'capture_disabled'};
    var r = $request;
    if (!r || !/^https:\/\/www\.nodeseek\.com\/api\/attendance\/board\?page=[1-9]\d*$/i.test(String(r.url || '')) ||
        !/^GET$/i.test(String(r.method || ''))) return {status: 'capture_ignored'};
    if (typeof $response === 'undefined' || !$response) return {status: 'capture_ignored'};
    try {
      boardState({status: Number($response.status || $response.statusCode), body: $response.body});
    } catch (_) { return {status: 'capture_ignored'}; }
    var a;
    try { a = cookieInfo(header(r.headers, 'cookie')); } catch (_) { return {status: 'capture_ignored'}; }
    var ua = header(r.headers, 'user-agent');
    if (!uaSafe(ua)) return {status: 'capture_ignored'};

    var map = normalizeAuthStore(read(KEY.auth));
    var old = map[a.tag] || null;
    var isNewAccount = !old;
    var changed = !old || old.cookie !== a.cookie || old.ua !== ua;
    if (!changed) return {status: 'capture_unchanged'};

    map[a.tag] = {cookie: a.cookie, tag: a.tag, ua: ua, at: Date.now()};
    var total = Object.keys(map).length;
    if (!write(KEY.auth, {updatedAt: Date.now(), accounts: map})) {
      if (c.notifyFail) announce('Cookie 抓取失败\nSurge 本地存储写入失败');
      return {status: 'capture_failed'};
    }
    if (isNewAccount) {
      announce('已新增保存 Cookie（当前共 ' + total + ' 个账号）\n' +
        (c.manual ? '当前优先使用手动 Cookie；清空手动参数后使用抓取值' : '将在设定时间依次自动签到'));
    } else {
      announce('已更新账号 Cookie（' + a.tag.slice(0, 6) + '，当前共 ' + total + ' 个账号）');
    }
    return {status: 'captured', count: total};
  }
  function acquire(accountCount) {
    var old = read(KEY.lock), now = Date.now();
    if (old && Number.isFinite(old.until) && old.until > now && old.until < now + 300000) return null;
    var n = Math.max(1, Number(accountCount) || 1);
    var ttl = Math.min(240000, 55000 + Math.max(0, n - 1) * 20000);
    var guard = {owner: now + '-' + Math.random().toString(36).slice(2), until: now + ttl};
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
    if (x && x.owner === guard.owner) write(KEY.lock, {owner: '', until: 0});
  }
  function sameAuth(a) {
    if (!cfg) return false;
    if (a.source === '手动参数') {
      try {
        return authListFor(cfg).some(function (x) {
          return x.source === '手动参数' && x.tag === a.tag && x.cookie === a.cookie;
        });
      } catch (_) { return false; }
    }
    var map = normalizeAuthStore(read(KEY.auth));
    var cur = map[a.tag];
    return !!(cur && cur.tag === a.tag && cur.cookie === a.cookie);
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
          headers: {
            'Cookie': a.cookie,
            'User-Agent': a.ua,
            'Origin': ORIGIN,
            'Referer': PAGE,
            'Accept': 'application/json'
          },
          timeout: 12,
          'auto-redirect': false,
          'auto-cookie': false
        };
        var fn = $httpClient[String(method || 'GET').toLowerCase()];
        if (typeof fn !== 'function') return finish(failure('api_unavailable', 'Surge HTTP API 不支持 ' + method));
        fn.call($httpClient, options, function (error, response, data) {
          if (settled || completed) return;
          if (!owns(guard)) return finish(failure('lock_lost', '执行锁已失效；结果未确认，请打开网站查看'));
          if (!sameAuth(a)) return finish(failure('account_changed', 'Cookie 已变更；旧登录态请求结果未记入当前状态，请打开网站确认'));
          if (error) return finish(failure('network_error', '网络请求失败；结果未确认，请先打开网站查看，未自动重试'));
          finish(null, {status: Number(response && (response.status || response.statusCode)), body: data});
        });
      } catch (_) { finish(failure('network_error', '无法发送网络请求，未自动重试')); }
    });
  }
  function parseJSON(r) {
    if (r.status >= 300 && r.status < 400) throw failure('redirect', '接口发生跳转，已停止；请登录 NodeSeek 后重新抓取 Cookie');
    if (r.status === 401) throw failure('unauthorized', '登录态失效，请重新登录并抓取 Cookie');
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
      throw failure('unauthorized', '登录态无效或需要网站验证，请重新登录并抓取 Cookie');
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
    if (j.record === null) return {status: 'unclaimed'};
    if (j.record && typeof j.record === 'object' && !Array.isArray(j.record)) {
      var gain = typeof j.record.gain === 'number' && Number.isFinite(j.record.gain) && j.record.gain >= 0 ? j.record.gain : null;
      return {status: 'already', message: '今日已签到', gain: gain};
    }
    throw failure('unknown_response', '状态接口返回了无法识别的签到记录，未发送签到请求');
  }
  function attendanceResult(r) {
    var j = parseJSON(r);
    if (j.success === true && !Object.prototype.hasOwnProperty.call(j, 'error') && !Object.prototype.hasOwnProperty.call(j, 'errors')) return;
    if (j.success === false) throw failure('business_failed', '网站拒绝了签到请求，请打开 NodeSeek 查看详细原因，未自动重试');
    throw failure('unknown_response', '签到接口返回结构无法确认，未自动重试');
  }
  function wasAttempted(daily, tag, today) {
    return !!(daily && daily.day === today && daily.accounts && Object.prototype.hasOwnProperty.call(daily.accounts, tag));
  }
  function markAttempted(tag, today) {
    var daily = read(KEY.daily);
    var accounts = {};
    if (daily && daily.day === today) {
      if (daily.accounts && typeof daily.accounts === 'object') {
        Object.keys(daily.accounts).forEach(function (k) { accounts[k] = daily.accounts[k]; });
      }
      if (typeof daily.tag === 'string') accounts[daily.tag] = daily.at || Date.now();
    }
    accounts[tag] = Date.now();
    if (!write(KEY.daily, {day: today, tag: tag, at: Date.now(), accounts: accounts})) {
      throw failure('storage_failed', '无法保存每日执行记录，未发送签到请求');
    }
  }
  async function signOne(a, guard, today) {
    var result;
    try {
      var prev = stateFor(a);
      if (prev && prev.day === today && (prev.status === 'success' || prev.status === 'already')) {
        return {status: 'cached', message: '今日已签到，未发送请求', label: a.label, tag: a.tag};
      }
      var daily = read(KEY.daily);
      if (wasAttempted(daily, a.tag, today)) {
        return {status: 'skipped', message: '今日已自动执行过一次，不重复请求', label: a.label, tag: a.tag};
      }
      daily = read(KEY.daily);
      if (wasAttempted(daily, a.tag, today)) {
        return {status: 'skipped', message: '今日已自动执行过一次，不重复请求', label: a.label, tag: a.tag};
      }
      markAttempted(a.tag, today);
      if (!owns(guard)) throw failure('lock_lost', '执行锁已失效，未发送签到请求');

      result = boardState(await request(a, guard, 'GET', BOARD));
      if (result.status === 'unclaimed') {
        attendanceResult(await request(a, guard, 'POST', API));
        var verified = boardState(await request(a, guard, 'GET', BOARD));
        if (verified.status !== 'already') {
          throw failure('unconfirmed', '签到后未查到今日签到记录；结果未确认，请打开网站查看，未自动重试');
        }
        result = {status: 'success', message: '签到成功', gain: verified.gain};
      }
    } catch (e) {
      result = {
        status: 'failed',
        code: e && e.nsCode || 'internal_error',
        message: e && e.nsCode ? e.message : '脚本执行异常，请查看模块设置，未自动重试'
      };
    }

    result.at = Date.now();
    result.day = today;
    result.mode = 'auto';
    result.tag = a.tag;
    result.label = a.label;

    if (sameAuth(a)) {
      if (!saveAccountState(a, result)) {
        result = {
          status: 'failed',
          code: 'storage_failed',
          message: '签到结果无法保存；请打开网站核实，勿立即重复签到',
          at: Date.now(),
          day: today,
          mode: 'auto',
          tag: a.tag,
          label: a.label
        };
      }
    }
    notifyResult(result);
    return result;
  }
  async function sign(c) {
    if (!c.auto) return {status: 'disabled', message: '自动签到已关闭'};
    var today = dayCN();
    var list = authListFor(c);
    var guard = acquire(list.length);
    if (!guard) return {status: 'busy', message: '已有签到正在执行，请稍后查看结果'};

    try {
      var results = [];
      for (var i = 0; i < list.length; i++) {
        if (!owns(guard)) {
          results.push({
            status: 'failed',
            code: 'lock_lost',
            message: '执行锁已失效，未发送签到请求',
            label: list[i].label,
            tag: list[i].tag
          });
          break;
        }
        results.push(await signOne(list[i], guard, today));
        if (i < list.length - 1) await sleep(1200);
      }
      return {
        status: 'completed',
        day: today,
        total: list.length,
        results: results
      };
    } finally {
      release(guard);
    }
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
      if (!inRequest) notifyResult(r);
      end(r);
    }
  }
  main();
})();