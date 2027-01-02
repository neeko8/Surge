/*
 * tmwanba 空余座位监控（Surge）
 *
 * 工作方式：
 * 1. http-request 脚本在微信打开选座页时捕获 chain 登录 Cookie 与订座接口地址；
 * 2. http-response 脚本用页面本身的返回刷新一次基线；
 * 3. cron 脚本定时查询，只在监控范围内新增空位时通知；
 * 4. generic 脚本给 Surge 面板提供当前空位。
 *
 * Cookie 只保存在 Surge 的 $persistentStore 中，不会写进模块文件。
 */

var AUTH_KEY = "tmwanba_seat_monitor_auth_v1";
var STATE_KEY = "tmwanba_seat_monitor_state_v1";
var doneCalled = false;

function finish(result) {
  if (doneCalled) return;
  doneCalled = true;
  if (typeof result === "undefined") $done();
  else $done(result);
}

function now() {
  return Date.now();
}

function parseArgument() {
  var raw = typeof $argument !== "undefined" && $argument ? String($argument) : "";
  var out = {};
  raw.split("&").forEach(function (pair) {
    if (!pair) return;
    var idx = pair.indexOf("=");
    if (idx < 0) out[pair] = "";
    else out[pair.slice(0, idx)] = decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, " "));
  });
  return out;
}

var ARG = parseArgument();
var AREA_BY_NUMBER = {
  "0": "all",
  "1": "氧化物2K425Hz竞技区",
  "2": "OLED2K500Hz五人包",
  "3": "卓威600Hz五人包",
  "4": "三人包",
  "5": "双人包",
  "6": "豪华双人包",
  "7": "豪华单人包",
  "8": "单人包"
};

var CONFIG = {
  // watch_areas 可以填编号（例如 5|8）、完整区域名或简称。
  areas: splitList(ARG.areas || "all").map(function (area) {
    return AREA_BY_NUMBER[area] || area;
  }),
  seats: splitList(ARG.seats || "0")
    .map(function (s) { return s.toUpperCase(); })
    .filter(function (s) { return s !== "0" && s !== "ALL"; }),
  // Surge cron 每 30 秒触发一次脚本；这里再按参数节流，
  // 所以可以填 30、60、90、180 等任意不小于 30 的秒数。
  interval: Math.min(3600, Math.max(30, parseInt(ARG.interval || "30", 10) || 30)),
  minFree: (function () {
    var value = parseInt(ARG.minFree, 10);
    return isNaN(value) ? 1 : Math.max(0, value);
  })(),
  quiet: String(ARG.quiet || "").trim(),
  // 通知模式：每次 = 每次查询都通知当前全部空位；新增 = 只通知新空出的座位。
  notifyMode: /^(新增|new)$/i.test(String(ARG.mode || "每次").trim()) ? "new" : "every",
  notify: String(ARG.notify || "true").toLowerCase() !== "false"
};

function splitList(value) {
  return String(value || "")
    .split(/[|，,、;；]/)
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
}

function readJSON(key) {
  try {
    var raw = $persistentStore.read(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function writeJSON(key, value) {
  return $persistentStore.write(JSON.stringify(value), key);
}

function headerValue(headers, name) {
  if (!headers) return "";
  var wanted = name.toLowerCase();
  for (var key in headers) {
    if (String(key).toLowerCase() === wanted) {
      var value = headers[key];
      return Array.isArray(value) ? value.join("; ") : String(value || "");
    }
  }
  return "";
}

function parseCookies(cookieHeader) {
  var out = {};
  String(cookieHeader || "").split(";").forEach(function (part) {
    var idx = part.indexOf("=");
    if (idx <= 0) return;
    var name = part.slice(0, idx).trim();
    var value = part.slice(idx + 1).trim();
    if (name) out[name] = value;
  });
  return out;
}

function buildCookie(cookies) {
  return Object.keys(cookies || {})
    .filter(function (name) { return cookies[name]; })
    .map(function (name) { return name + "=" + cookies[name]; })
    .join("; ");
}

function captureRequest() {
  var headers = $request.headers || {};
  if (headerValue(headers, "X-Seat-Monitor")) return finish();

  var cookies = parseCookies(headerValue(headers, "Cookie"));
  if (!cookies.chain) return finish();

  var oldAuth = readJSON(AUTH_KEY) || {};
  var keptCookies = {};
  if (cookies.chain) keptCookies.chain = cookies.chain;
  if (cookies["chain-id"]) keptCookies["chain-id"] = cookies["chain-id"];

  var isItemRequest = /\/dingzuo\/item(?:\?|$)/.test($request.url || "");
  var auth = {
    cookies: keptCookies,
    itemUrl: isItemRequest ? $request.url : (oldAuth.itemUrl || ""),
    referer: headerValue(headers, "Referer") || oldAuth.referer || "",
    userAgent: headerValue(headers, "User-Agent") || oldAuth.userAgent || "",
    capturedAt: oldAuth.capturedAt || now(),
    updatedAt: now()
  };

  var changed = !oldAuth.cookies || oldAuth.cookies.chain !== keptCookies.chain;
  if (changed) auth.capturedAt = now();
  writeJSON(AUTH_KEY, auth);

  if (changed) {
    var state = readJSON(STATE_KEY) || {};
    state.authExpiredNotifiedFor = "";
    state.noAuthNotified = false;
    writeJSON(STATE_KEY, state);
    if (CONFIG.notify) {
      $notification.post("座位监控", "登录态已保存", "之后会定时检查空余座位，登录失效时会提醒你。", { sound: false });
    }
  }
  finish();
}

function normalizeSeat(value) {
  return String(value || "").trim().toUpperCase();
}

function areaSelected(areaName, allAreaNames) {
  if (!CONFIG.areas.length) return true;
  var lowered = CONFIG.areas.map(function (a) { return a.toLowerCase(); });
  if (lowered.indexOf("all") >= 0 || CONFIG.areas.indexOf("全部") >= 0 || CONFIG.areas.indexOf("全部区域") >= 0) return true;

  // 先精确匹配，避免填“双人包”时把“豪华双人包”也算进来；
  // 没有任何区域精确命中时，才退回包含匹配，方便填“竞技”“五人”这类简称。
  var hasExact = CONFIG.areas.some(function (a) { return allAreaNames.indexOf(a) >= 0; });
  if (hasExact) return CONFIG.areas.indexOf(areaName) >= 0;
  return CONFIG.areas.some(function (a) { return areaName.indexOf(a) >= 0; });
}

function parseSeatData(payload) {
  if (!payload || String(payload.code) !== "0" || !Array.isArray(payload.data)) return null;

  var areaNames = payload.data.map(function (item) { return String(item.name || "未命名区域"); });
  var areas = [];
  var monitoredFree = [];
  var totalFree = 0;
  var totalSeats = 0;

  payload.data.forEach(function (item) {
    var area = String(item.name || "未命名区域");
    var blocked = {};
    ["subscribe_machine", "lineup_machine", "not_reserve"].forEach(function (field) {
      (item[field] || []).forEach(function (seat) { blocked[normalizeSeat(seat)] = true; });
    });

    var free = (item.off_machine || [])
      .map(normalizeSeat)
      .filter(function (seat) { return seat && !blocked[seat]; });
    var occupied = (item.on_machine || []).map(normalizeSeat).filter(Boolean);

    totalFree += free.length;
    totalSeats += free.length + occupied.length;
    areas.push({ name: area, free: free, occupiedCount: occupied.length });

    var selectedArea = areaSelected(area, areaNames);
    free.forEach(function (seat) {
      var selectedSeat = !CONFIG.seats.length || CONFIG.seats.indexOf(seat) >= 0;
      if (selectedArea && selectedSeat) monitoredFree.push({ area: area, seat: seat });
    });
  });

  var oftenSeats = [];
  if (payload.ext && Array.isArray(payload.ext.often_seats)) {
    oftenSeats = payload.ext.often_seats.map(normalizeSeat).filter(Boolean);
  }

  return {
    areas: areas,
    monitoredFree: monitoredFree,
    totalFree: totalFree,
    totalSeats: totalSeats,
    oftenSeats: oftenSeats,
    updatedAt: now()
  };
}

function seatKey(item) {
  return item.area + "|" + item.seat;
}

function parseQuietRange() {
  var match = CONFIG.quiet.match(/^(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?$/);
  if (!match) return null;
  return {
    start: Number(match[1]) * 60 + Number(match[2] || 0),
    end: Number(match[3]) * 60 + Number(match[4] || 0)
  };
}

function inQuietHours() {
  var range = parseQuietRange();
  if (!range) return false;
  var date = new Date();
  var minute = date.getHours() * 60 + date.getMinutes();
  if (range.start === range.end) return false;
  if (range.start < range.end) return minute >= range.start && minute < range.end;
  return minute >= range.start || minute < range.end;
}

function notifyNewSeats(newSeats, current) {
  if (!CONFIG.notify) return;
  // 通知阈值为 0 且为“每次”模式时，没有空位也通知。
  if (!newSeats.length && !(CONFIG.minFree === 0 && CONFIG.notifyMode === "every")) return;
  if (current.monitoredFree.length < CONFIG.minFree) return;

  var lines = newSeats.map(function (item) { return item.area + " " + item.seat; });
  if (!lines.length) lines = ["监控范围内暂无空位"];
  var subtitle = CONFIG.notifyMode === "every"
    ? "监控区域当前空位"
    : (CONFIG.seats.length ? "指定机位已空出" : "监控区域有新空位");
  $notification.post(
    "空余座位提醒",
    subtitle,
    lines.join("\n") + "\n当前监控范围空余 " + current.monitoredFree.length + " 台",
    { sound: true }
  );
}

function saveCurrent(current, shouldNotify) {
  var state = readJSON(STATE_KEY) || {};
  var previous = Array.isArray(state.monitoredFree) ? state.monitoredFree : null;
  var previousKeys = {};
  (previous || []).forEach(function (item) { previousKeys[seatKey(item)] = true; });

  var newSeats = previous === null ? [] : current.monitoredFree.filter(function (item) {
    return !previousKeys[seatKey(item)];
  });

  var pending = Array.isArray(state.pending) ? state.pending : [];
  if (shouldNotify && CONFIG.notifyMode === "every") {
    // 每次模式：每次定时查询都通知监控范围内当前全部空位，
    // 同一座位一直空着也会重复通知；免打扰期间只记录，结束后报当前空位。
    if (inQuietHours()) {
      pending = current.monitoredFree.slice();
    } else {
      notifyNewSeats(current.monitoredFree, current);
      pending = [];
    }
  } else if (shouldNotify && newSeats.length) {
    if (inQuietHours()) {
      var pendingKeys = {};
      pending.forEach(function (item) { pendingKeys[seatKey(item)] = true; });
      newSeats.forEach(function (item) {
        if (!pendingKeys[seatKey(item)]) pending.push(item);
      });
    } else {
      notifyNewSeats(newSeats, current);
    }
  }

  if (shouldNotify && CONFIG.notifyMode !== "every" && !inQuietHours() && pending.length) {
    var currentKeys = {};
    current.monitoredFree.forEach(function (item) { currentKeys[seatKey(item)] = true; });
    var stillFree = pending.filter(function (item) { return currentKeys[seatKey(item)]; });
    if (stillFree.length) notifyNewSeats(stillFree, current);
    pending = [];
  }

  state.areas = current.areas;
  state.monitoredFree = current.monitoredFree;
  state.totalFree = current.totalFree;
  state.totalSeats = current.totalSeats;
  state.oftenSeats = current.oftenSeats;
  state.updatedAt = current.updatedAt;
  state.lastCheckAt = current.updatedAt;
  state.lastError = "";
  state.failureCount = 0;
  state.pending = pending;
  writeJSON(STATE_KEY, state);
  return state;
}

function markAuthExpired(reason) {
  var auth = readJSON(AUTH_KEY) || {};
  var state = readJSON(STATE_KEY) || {};
  var marker = String(auth.capturedAt || auth.updatedAt || "unknown");
  state.lastError = reason || "登录已失效";
  state.lastErrorAt = now();
  if (CONFIG.notify && state.authExpiredNotifiedFor !== marker) {
    $notification.post(
      "座位监控",
      "登录已失效",
      "请打开一次微信选座页面，模块会自动刷新登录态。",
      { sound: true }
    );
    state.authExpiredNotifiedFor = marker;
  }
  writeJSON(STATE_KEY, state);
  return state;
}

function markNetworkError(reason) {
  var state = readJSON(STATE_KEY) || {};
  state.failureCount = Number(state.failureCount || 0) + 1;
  state.lastError = reason || "查询失败";
  state.lastErrorAt = now();
  if (CONFIG.notify && state.failureCount === 3) {
    $notification.post("座位监控", "连续查询失败", "已连续 3 次没查到座位状态，请检查网络或 Surge 是否正常运行。", { sound: false });
  }
  writeJSON(STATE_KEY, state);
  return state;
}

function updateAuthFromResponse(headers) {
  var setCookie = headerValue(headers, "Set-Cookie");
  if (!setCookie) return;
  var cookies = parseCookies(setCookie.replace(/,\s*(?=[A-Za-z0-9_-]+=)/g, "; "));
  if (!cookies.chain && !cookies["chain-id"]) return;
  var auth = readJSON(AUTH_KEY);
  if (!auth) return;
  auth.cookies = auth.cookies || {};
  if (cookies.chain) auth.cookies.chain = cookies.chain;
  if (cookies["chain-id"]) auth.cookies["chain-id"] = cookies["chain-id"];
  auth.updatedAt = now();
  writeJSON(AUTH_KEY, auth);
}

function fetchSeats(callback) {
  var auth = readJSON(AUTH_KEY);
  if (!auth || !auth.cookies || !auth.cookies.chain || !auth.itemUrl) {
    callback({ type: "no-auth", message: "还没有保存登录态" });
    return;
  }

  var headers = {
    "Accept": "application/json, text/javascript, */*; q=0.01",
    "X-Requested-With": "XMLHttpRequest",
    "X-Seat-Monitor": "1",
    "Cookie": buildCookie(auth.cookies)
  };
  if (auth.userAgent) headers["User-Agent"] = auth.userAgent;
  if (auth.referer) headers["Referer"] = auth.referer;

  $httpClient.get({
    url: auth.itemUrl,
    headers: headers,
    timeout: 10,
    "auto-cookie": false,
    "auto-redirect": false
  }, function (error, response, data) {
    if (error) {
      callback({ type: "network", message: String(error) });
      return;
    }
    updateAuthFromResponse(response && response.headers);
    var status = response ? Number(response.status || 0) : 0;
    if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
      callback({ type: "auth", message: "登录已失效（HTTP " + status + "）" });
      return;
    }
    if (status < 200 || status >= 300) {
      callback({ type: "network", message: "查询失败（HTTP " + status + "）" });
      return;
    }

    var payload;
    try {
      payload = JSON.parse(data || "");
    } catch (e) {
      callback({ type: "auth", message: "返回内容不是座位数据，登录可能已失效" });
      return;
    }

    var current = parseSeatData(payload);
    if (!current) {
      var msg = payload && payload.msg ? String(payload.msg) : "登录可能已失效";
      callback({ type: "auth", message: msg });
      return;
    }
    callback(null, current);
  });
}

function captureResponse() {
  var payload;
  try {
    payload = JSON.parse($response.body || "");
  } catch (e) {
    return finish();
  }
  var current = parseSeatData(payload);
  if (current) saveCurrent(current, false);
  else markAuthExpired(payload && payload.msg ? String(payload.msg) : "登录可能已失效");
  finish();
}

function runCron() {
  var state = readJSON(STATE_KEY) || {};
  var lastCheckAt = Number(state.lastCheckAt || 0);
  // cron 固定每 30 秒唤醒；未到用户设置的间隔就直接跳过。
  // 留 2 秒容差，避免 60 秒间隔时因为执行耗时被推迟到 90 秒。
  if (lastCheckAt && now() - lastCheckAt < CONFIG.interval * 1000 - 2000) {
    return finish();
  }
  state.lastCheckAt = now();
  writeJSON(STATE_KEY, state);

  fetchSeats(function (error, current) {
    if (error) {
      if (error.type === "no-auth") {
        var state = readJSON(STATE_KEY) || {};
        if (CONFIG.notify && !state.noAuthNotified) {
          $notification.post("座位监控", "还没有登录态", "请先在微信里打开一次选座页面。", { sound: false });
          state.noAuthNotified = true;
          writeJSON(STATE_KEY, state);
        }
      } else if (error.type === "auth") {
        markAuthExpired(error.message);
      } else {
        markNetworkError(error.message);
      }
      return finish();
    }
    saveCurrent(current, true);
    finish();
  });
}

function formatTime(timestamp) {
  if (!timestamp) return "未知";
  var d = new Date(timestamp);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function formatAge(timestamp) {
  if (!timestamp) return "未知";
  var minutes = Math.max(0, Math.floor((now() - timestamp) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分钟前";
  var hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + " 小时前";
  return Math.floor(hours / 24) + " 天前";
}

function panelResult(state, errorMessage) {
  var auth = readJSON(AUTH_KEY);
  if (!auth || !auth.cookies || !auth.cookies.chain) {
    return {
      title: "空余座位",
      content: "还没有登录态\n请先在微信里打开一次选座页面",
      style: "alert"
    };
  }
  if (!state || !Array.isArray(state.areas)) {
    return {
      title: "空余座位",
      content: (errorMessage || "还没有查询结果") + "\n登录态保存于 " + formatAge(auth.capturedAt),
      style: "alert"
    };
  }

  var areaNames = state.areas.map(function (a) { return a.name; });
  var lines = state.areas.map(function (area) {
    var mark = areaSelected(area.name, areaNames) ? "●" : "○";
    return mark + " " + area.name + "：" + area.free.length + " 台空余";
  });

  var monitoredSeats = (state.monitoredFree || []).map(function (item) { return item.seat; });
  var seatLine = monitoredSeats.length ? monitoredSeats.slice(0, 12).join("、") : "无";
  if (monitoredSeats.length > 12) seatLine += " 等 " + monitoredSeats.length + " 台";

  var content = lines.join("\n") +
    "\n监控范围空余：" + seatLine +
    "\n更新 " + formatTime(state.updatedAt) + "｜每 " + CONFIG.interval + " 秒查询｜登录态 " + formatAge(auth.capturedAt);
  if (errorMessage) content += "\n⚠ " + errorMessage;

  return {
    title: "空余座位 " + state.totalFree + " 台",
    content: content,
    style: errorMessage ? "alert" : (state.totalFree > 0 ? "good" : "info")
  };
}

function runPanel() {
  fetchSeats(function (error, current) {
    if (error) {
      var state = readJSON(STATE_KEY);
      var message = error.type === "auth" ? "登录可能已失效，请打开一次微信选座页" : error.message;
      if (error.type === "auth") state = markAuthExpired(error.message);
      return finish(panelResult(state, message));
    }
    var state = saveCurrent(current, false);
    finish(panelResult(state, ""));
  });
}

try {
  var type = typeof $script !== "undefined" && $script ? $script.type : "";
  if (type === "http-request") captureRequest();
  else if (type === "http-response") captureResponse();
  else if (type === "cron") runCron();
  else runPanel();
} catch (e) {
  console.log("tmwanba-seat-monitor error: " + (e && e.stack ? e.stack : e));
  if (typeof $script !== "undefined" && $script && $script.type === "generic") {
    finish({ title: "空余座位", content: "脚本运行出错，请查看 Surge 脚本日志", style: "error" });
  } else {
    finish();
  }
}
