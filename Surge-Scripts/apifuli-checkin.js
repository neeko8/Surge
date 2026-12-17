/*
 * APIFULI daily check-in for Surge iOS.
 * Credentials are loaded from Surge persistent storage.
 * No secrets are printed to logs or notifications.
 */
var BASE_URL = "https://apifuli.com";
var AUTH_KEY = "apifuli_auth_v1";
var REQUEST_TIMEOUT = 15;

function finish(title, message) {
  try {
    console.log(title + ": " + message);
    $notification.post(title, "APIFULI", message);
  } catch (e) {
    console.log(title + ": " + message);
  }
  $done();
}

function parseJson(text) {
  if (typeof text !== "string" || !text.length) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

function unwrap(body) {
  var current = body;
  var i;
  for (i = 0; i < 3; i++) {
    if (current && typeof current === "object" && current.data && typeof current.data === "object") {
      current = current.data;
    } else {
      break;
    }
  }
  return current;
}

function businessOk(result) {
  if (!result || result.error || !result.response) return false;
  var status = Number(result.response.status || 0);
  if (status < 200 || status >= 300) return false;
  var body = result.body;
  if (!body || typeof body !== "object") return false;
  var keys = ["code", "status"];
  var i;
  for (i = 0; i < keys.length; i++) {
    var value = body[keys[i]];
    if (typeof value === "number" && value !== 0 && value !== 200) return false;
  }
  if (typeof body.code === "string" && body.code.trim() !== "" &&
      body.code.trim() !== "0" && body.code.trim() !== "200") return false;
  if (body.success === false) return false;
  return true;
}

function messageOf(body) {
  if (!body || typeof body !== "object") return "";
  var data = unwrap(body);
  return String(body.message || body.msg || body.error ||
                 (data && (data.message || data.msg || data.error)) || "");
}

function reasonOf(body) {
  if (!body || typeof body !== "object") return "";
  var data = unwrap(body);
  return String(body.reason || (data && data.reason) || "");
}

function isAuthFailure(result) {
  if (!result) return false;
  var status = result.response ? Number(result.response.status || 0) : 0;
  if (status === 401 || status === 403) return true;
  var text = (messageOf(result.body) + " " + String(result.body && result.body.code || "")).toLowerCase();
  return text.indexOf("unauthorized") >= 0 ||
         text.indexOf("not logged") >= 0 ||
         text.indexOf("token expired") >= 0 ||
         text.indexOf("invalid token") >= 0;
}

function request(method, path, token, body, callback) {
  var options = {
    url: BASE_URL + path,
    timeout: REQUEST_TIMEOUT,
    headers: { "Accept": "application/json" }
  };
  if (token) options.headers.Authorization = "Bearer " + token;
  if (body !== undefined) {
    options.body = body;
    options.headers["Content-Type"] = "application/json";
  }

  $httpClient[method.toLowerCase()](options, function(error, response, data) {
    callback({
      error: error ? String(error) : null,
      response: response || null,
      body: parseJson(typeof data === "string" ? data : ""),
      text: typeof data === "string" ? data : ""
    });
  });
}

function loadAuth() {
  var raw = $persistentStore.read(AUTH_KEY);
  if (!raw) return null;
  try {
    var auth = JSON.parse(raw);
    if (auth && typeof auth.access === "string" && auth.access.length) return auth;
  } catch (e) {}
  return null;
}

function saveAuth(auth) {
  return $persistentStore.write(JSON.stringify(auth), AUTH_KEY) === true;
}

function refreshAuth(auth, callback) {
  if (!auth || !auth.refresh) {
    callback("登录令牌已失效，请重新运行 APIFULI 初始化登录。", null);
    return;
  }
  request("POST", "/api/v1/auth/refresh", null, { refresh_token: auth.refresh }, function(result) {
    if (!businessOk(result)) {
      var detail = messageOf(result.body) || (result.response ? "HTTP " + result.response.status : result.error);
      callback("刷新登录令牌失败，请重新运行初始化登录。" + (detail ? " " + detail : ""), null);
      return;
    }
    var data = unwrap(result.body);
    var access = data && String(data.access_token || data.accessToken || "");
    var refresh = data && String(data.refresh_token || data.refreshToken || auth.refresh);
    if (!access) {
      callback("刷新接口没有返回访问令牌，请重新运行初始化登录。", null);
      return;
    }
    var updated = { access: access, refresh: refresh };
    if (!saveAuth(updated)) {
      callback("无法保存刷新后的令牌。请检查 Surge 的持久化存储。", null);
      return;
    }
    callback(null, updated);
  });
}

function statusPath() {
  var beijingDate = new Date(Date.now() + 8 * 60 * 60 * 1000);
  var year = beijingDate.getUTCFullYear();
  var month = ("0" + (beijingDate.getUTCMonth() + 1)).slice(-2);
  return "/api/v1/redeem/checkin?month=" + year + "-" + month + "&page=1&page_size=1";
}

function readStatus(auth, mayRefresh, callback) {
  request("GET", statusPath(), auth.access, undefined, function(result) {
    if (isAuthFailure(result) && mayRefresh) {
      refreshAuth(auth, function(error, updated) {
        if (error) {
          callback(error, null, null);
          return;
        }
        readStatus(updated, false, callback);
      });
      return;
    }
    if (!businessOk(result)) {
      var detail = messageOf(result.body) || (result.response ? "HTTP " + result.response.status : result.error);
      callback("读取签到状态失败。" + (detail ? " " + detail : ""), null, auth);
      return;
    }
    var data = unwrap(result.body);
    var valid = data &&
      typeof data.enabled === "boolean" &&
      typeof data.checked_in === "boolean" &&
      Array.isArray(data.rewards) &&
      typeof data.streak_day === "number" &&
      typeof data.date === "string";
    if (!valid) {
      callback("签到状态响应格式与预期不符，已停止，未提交签到。", null, auth);
      return;
    }
    callback(null, data, auth);
  });
}

function finishFromStatus(data) {
  if (data.checked_in) {
    finish("APIFULI 已签到", "今天已经完成签到。");
    return true;
  }
  if (!data.enabled) {
    finish("APIFULI 签到未开启", "站点当前没有开放签到。");
    return true;
  }
  return false;
}

function submitCheckin(auth, callback) {
  request("POST", "/api/v1/redeem/checkin", auth.access, {}, callback);
}

function reportPostFailure(auth, result) {
  var duplicate = reasonOf(result.body) === "CHECKIN_ALREADY_DONE";
  if (duplicate) {
    finish("APIFULI 已签到", "站点返回今天已经签到。");
    return;
  }
  var text = messageOf(result.body);
  var low = text.toLowerCase();
  if (low.indexOf("captcha") >= 0 || low.indexOf("turnstile") >= 0 ||
      low.indexOf("human verification") >= 0) {
    finish("APIFULI 需要人工验证", "站点要求人机验证，模块不会尝试绕过。请打开网页完成验证。");
    return;
  }

  readStatus(auth, true, function(statusError, data) {
    if (!statusError && data && data.checked_in) {
      finish("APIFULI 已签到", "签到请求已提交，状态确认今天已完成。");
      return;
    }
    var detail = text || (result.response ? "HTTP " + result.response.status : result.error) || "未知错误";
    finish("APIFULI 签到未确认", detail + "。请查看 Surge 脚本日志或网页状态。");
  });
}

function run() {
  var auth = loadAuth();
  if (!auth) {
    finish("APIFULI 尚未初始化", "请先运行 APIFULI 初始化登录脚本。");
    return;
  }

  readStatus(auth, true, function(error, data, currentAuth) {
    if (error) {
      finish("APIFULI 状态检查失败", error);
      return;
    }
    if (finishFromStatus(data)) return;

    submitCheckin(currentAuth, function(result) {
      if (businessOk(result)) {
        var responseData = unwrap(result.body);
        var reward = responseData &&
          (responseData.quota_awarded !== undefined ? responseData.quota_awarded :
           responseData.quota !== undefined ? responseData.quota :
           responseData.reward_amount);
        var suffix = reward !== undefined && reward !== null ? " 获得额度 " + reward + "。" : "。";
        finish("APIFULI 签到成功", "签到已提交并收到成功响应。" + suffix);
        return;
      }
      reportPostFailure(currentAuth, result);
    });
  });
}

run();
