/* NodeSeek 鸡腿签到 - 手动测试专用本地脚本（Surge JavaScriptCore）
 * 用途：在 Surge「脚本」里手动点运行，读取已保存的 Cookie 发起签到测试。
 * 注意：此脚本仅用于手动测试，不走自动去重锁定；实际领奖结果以网站返回为准。
 */
(function () {
  'use strict';

  // ================= 可按需调整的测试开关 =================
  var USE_RANDOM = false;          // false = 固定奖励 (random=false)，true = 随机奖励 (random=true)
  var DELAY_MS = 2500;             // 多账号测试时每个账号间隔毫秒数
  var FALLBACK_COOKIE = '';        // 若本地存储里没有任何 Cookie，可临时填在这里测试（留空则仅读存储）
  // ==========================================================

  var ORIGIN = 'https://www.nodeseek.com';
  var PAGE = ORIGIN + '/board';
  var BOARD = ORIGIN + '/api/attendance/board?page=1';
  var API = ORIGIN + '/api/attendance?random=' + (USE_RANDOM ? 'true' : 'false');
  var DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';

  var KEY_MULTI_AUTH = 'minis_nodeseek_v1_auth_map';
  var KEY_SINGLE_AUTH = 'minis_nodeseek_v1_auth';

  function readJSON(key) {
    try {
      var raw = $persistentStore.read(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function notify(body) {
    try {
      $notification.post('NodeSeek 手动签到测试', '', body, { url: PAGE });
    } catch (_) {}
  }

  function fingerprint(s) {
    var a = 2166136261, b = 5381;
    for (var i = 0; i < s.length; i++) {
      a = Math.imul(a ^ s.charCodeAt(i), 16777619) >>> 0;
      b = ((b * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return a.toString(16) + '-' + b.toString(16) + '-' + s.length;
  }

  function normalizeCookie(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/^cookie\s*:\s*/i, '');
  }

  function loadAccounts() {
    var list = [];
    var seen = {};

    function addAccount(cookie, ua, label) {
      var c = normalizeCookie(cookie);
      if (!c) return;
      var tag = fingerprint(c);
      if (seen[tag]) return;
      seen[tag] = true;
      list.push({
        tag: tag,
        cookie: c,
        ua: (typeof ua === 'string' && ua.trim()) ? ua.trim() : DEFAULT_UA,
        label: label
      });
    }

    // 1. 优先读取多账号存储键
    var multiMap = readJSON(KEY_MULTI_AUTH);
    if (multiMap && typeof multiMap === 'object' && !Array.isArray(multiMap)) {
      var keys = Object.keys(multiMap);
      for (var i = 0; i < keys.length; i++) {
        var item = multiMap[keys[i]];
        if (item && item.cookie) {
          addAccount(item.cookie, item.ua, '多账号#' + (list.length + 1) + '(' + keys[i].slice(0, 6) + ')');
        }
      }
    }

    // 2. 兼容原版单账号存储键
    var single = readJSON(KEY_SINGLE_AUTH);
    if (single && typeof single === 'object' && single.cookie) {
      addAccount(single.cookie, single.ua, '单账号存储');
    }

    // 3. 若存储为空，尝试备用 Cookie
    if (!list.length && FALLBACK_COOKIE) {
      addAccount(FALLBACK_COOKIE, DEFAULT_UA, '脚本内置备用Cookie');
    }

    return list;
  }

  function httpReq(acc, method, url) {
    return new Promise(function (resolve, reject) {
      var opts = {
        url: url,
        headers: {
          'Cookie': acc.cookie,
          'User-Agent': acc.ua,
          'Origin': ORIGIN,
          'Referer': PAGE,
          'Accept': 'application/json'
        },
        timeout: 12,
        'auto-redirect': false,
        'auto-cookie': false
      };
      var fn = $httpClient[String(method || 'GET').toLowerCase()];
      if (typeof fn !== 'function') {
        return reject(new Error('不支持的请求方法: ' + method));
      }
      fn.call($httpClient, opts, function (err, resp, data) {
        if (err) return reject(new Error('网络错误: ' + String(err)));
        var status = Number(resp && (resp.status || resp.statusCode));
        resolve({ status: status, body: data });
      });
    });
  }

  function parseBody(resp) {
    if (resp.status >= 300 && resp.status < 400) {
      throw new Error('发生跳转(HTTP ' + resp.status + ')，可能需重新登录或过验证');
    }
    if (resp.status === 401) throw new Error('HTTP 401 未登录/Cookie 失效');
    if (resp.status === 403) throw new Error('HTTP 403 被拒绝/需网站验证');
    if (resp.status === 429) throw new Error('HTTP 429 请求过于频繁');
    if (!(resp.status >= 200 && resp.status < 300)) {
      throw new Error('HTTP ' + resp.status);
    }
    var json;
    try {
      json = typeof resp.body === 'string' ? JSON.parse(resp.body) : null;
    } catch (_) {
      json = null;
    }
    if (!json || typeof json !== 'object') {
      throw new Error('返回非有效 JSON（可能触发网页验证）');
    }
    return json;
  }

  async function testOne(acc) {
    // 1. 先查签到面板状态
    var boardJson = parseBody(await httpReq(acc, 'GET', BOARD));
    if (boardJson.success === false) {
      throw new Error(boardJson.message || '面板接口返回 success=false');
    }
    if (!Object.prototype.hasOwnProperty.call(boardJson, 'record')) {
      throw new Error('面板响应缺少 record 字段');
    }
    if (boardJson.record !== null && typeof boardJson.record === 'object') {
      var existingGain = typeof boardJson.record.gain === 'number' ? boardJson.record.gain : null;
      return '今日已签到' + (existingGain == null ? '' : '（+' + existingGain + ' 鸡腿）');
    }

    // 2. record 为 null，执行签到 POST
    var signJson = parseBody(await httpReq(acc, 'POST', API));
    if (signJson.success !== true) {
      throw new Error(signJson.message || '签到接口返回失败');
    }

    // 3. 再次 GET 核实
    var verifyJson = parseBody(await httpReq(acc, 'GET', BOARD));
    var gain = (verifyJson.record && typeof verifyJson.record.gain === 'number') ? verifyJson.record.gain : null;
    return '签到成功' + (gain == null ? '' : '（获得 ' + gain + ' 鸡腿）');
  }

  (async function run() {
    var accounts = loadAccounts();
    if (!accounts.length) {
      var emptyMsg = '未读取到任何已保存的 Cookie！\n请先开启抓取并访问 nodeseek.com/board，或在脚本顶部的 FALLBACK_COOKIE 中填入测试 Cookie。';
      console.log('[NS手动测试] ' + emptyMsg);
      notify(emptyMsg);
      return $done({});
    }

    var results = [];
    for (var i = 0; i < accounts.length; i++) {
      var acc = accounts[i];
      var line;
      try {
        var okText = await testOne(acc);
        line = acc.label + ': ' + okText;
      } catch (e) {
        line = acc.label + ': 失败 - ' + (e && e.message ? e.message : String(e));
      }
      console.log('[NS手动测试] ' + line);
      results.push(line);
      if (i < accounts.length - 1) await sleep(DELAY_MS);
    }

    var summary = '模式: ' + (USE_RANDOM ? '随机(random=true)' : '固定(random=false)') + '\n' + results.join('\n');
    notify(summary);
    $done({});
  })();
})();
