/* NodeSeek Cookie 抓取独立测试脚本 — Surge JavaScriptCore.
 * 仅用于测试通过个人设置页 /api/account/getInfo/<uid>?readme=1&signature=1&phone=1
 * 抓取并按 UID + 用户名保存 Cookie（不执行签到请求）。
 */
(function () {
  'use strict';
  var ORIGIN = 'https://www.nodeseek.com';
  var PAGE = ORIGIN + '/board';
  var AUTH_KEY = 'minis_nodeseek_v2_auth_uid_map';
  var completed = false;
  var inRequest = typeof $request !== 'undefined';

  function end(result) {
    if (completed) return;
    completed = true;
    $done(inRequest ? {} : (result || {}));
  }
  function readMap() {
    try {
      var s = $persistentStore.read(AUTH_KEY);
      var m = s ? JSON.parse(s) : null;
      return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
    } catch (_) {
      return {};
    }
  }
  function writeMap(map) {
    try {
      return $persistentStore.write(JSON.stringify(map), AUTH_KEY) === true;
    } catch (_) {
      return false;
    }
  }
  function announce(body) {
    try {
      $notification.post('NodeSeek Cookie 抓取测试', '', body, { url: PAGE });
    } catch (_) {}
  }
  function header(headers, name) {
    if (!headers || typeof headers !== 'object') return '';
    if (Array.isArray(headers)) {
      return headers
        .filter(function (h) { return h && String(h.field).toLowerCase() === name; })
        .map(function (h) { return String(h.value); })
        .join('; ');
    }
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === name) {
        return Array.isArray(headers[keys[i]]) ? headers[keys[i]].join('; ') : String(headers[keys[i]] || '');
      }
    }
    return '';
  }
  function sanitizeCookie(raw) {
    var cookie = typeof raw === 'string' ? raw.trim().replace(/^cookie\s*:\s*/i, '') : '';
    if (!cookie || cookie.length > 16384 || /[\r\n\x00]/.test(cookie)) return '';
    var parts = cookie.split(';').map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return '';
    if (parts.some(function (p) { return !/^[^=;,\s]+=[^;\r\n]*$/.test(p); })) return '';
    if (!parts.some(function (p) { return p.indexOf('=') < p.length - 1; })) return '';
    return cookie;
  }
  function sanitizeUA(ua) {
    return typeof ua === 'string' && ua.length > 0 && ua.length <= 1024 && !/[\r\n\x00]/.test(ua);
  }
  function isTargetUrl(url) {
    var u = String(url || '');
    if (!/^https:\/\/www\.nodeseek\.com\/api\/account\/getInfo\/\d+\?/i.test(u)) return false;
    return /(?:^|[?&])signature=1(?:&|$)/.test(u) && /(?:^|[?&])phone=1(?:&|$)/.test(u);
  }

  function runCapture() {
    if (!inRequest || typeof $request === 'undefined' || !$request) return;
    var req = $request;
    if (!isTargetUrl(req.url) || !/^GET$/i.test(String(req.method || ''))) return;
    if (typeof $response === 'undefined' || !$response) return;

    var status = Number($response.status || $response.statusCode);
    if (!(status >= 200 && status < 300)) return;

    var json;
    try {
      json = typeof $response.body === 'string' ? JSON.parse($response.body) : null;
    } catch (_) {
      return;
    }
    if (!json || json.success !== true || !json.detail || typeof json.detail !== 'object') return;

    var uid = json.detail.member_id != null ? String(json.detail.member_id).trim() : '';
    var name = json.detail.member_name != null ? String(json.detail.member_name).trim() : '';
    if (!uid) return;

    var cookie = sanitizeCookie(header(req.headers, 'cookie'));
    var ua = header(req.headers, 'user-agent');
    if (!cookie || !sanitizeUA(ua)) {
      announce('抓取失败\n未能从请求头提取有效 Cookie 或 User-Agent');
      return;
    }

    var accKey = 'uid_' + uid;
    var displayName = name || ('UID:' + uid);
    var map = readMap();
    var existed = !!map[accKey];

    map[accKey] = {
      key: accKey,
      uid: uid,
      name: displayName,
      cookie: cookie,
      ua: ua,
      updatedAt: new Date().toISOString()
    };

    if (!writeMap(map)) {
      announce('保存失败\n写入 Surge 本地存储失败');
      return;
    }

    var keys = Object.keys(map);
    var summary = keys.map(function (k) {
      var item = map[k];
      return '• ' + (item.name || k) + ' (UID: ' + (item.uid || '-') + ')';
    }).join('\n');

    announce(
      (existed ? '已更新账号：' : '已新增账号：') + displayName + '（UID: ' + uid + '）\n' +
      '当前已保存 ' + keys.length + ' 个账号：\n' + summary
    );
  }

  function main() {
    try {
      runCapture();
    } catch (err) {
      announce('抓取脚本异常\n' + (err && err.message ? err.message : String(err)));
    } finally {
      end();
    }
  }

  main();
})();
