/*
 * Import APIFULI browser login tokens into Surge on this device.
 * Paste the token JSON locally, run once, then clear TOKEN_JSON.
 * This script never prints token values or sends them anywhere except APIFULI.
 */
var TOKEN_JSON = "";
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
      body: parseJson(typeof data === "string" ? data : "")
    });
  });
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

function beijingMonth() {
  var date = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return date.getUTCFullYear() + "-" + ("0" + (date.getUTCMonth() + 1)).slice(-2);
}

function validateStatus(auth, callback) {
  var path = "/api/v1/redeem/checkin?month=" + beijingMonth() + "&page=1&page_size=1";
  request("GET", path, auth.access, undefined, function(result) {
    if (!businessOk(result)) {
      callback(result, null);
      return;
    }
    var data = unwrap(result.body);
    var valid = data &&
      typeof data.enabled === "boolean" &&
      typeof data.checked_in === "boolean" &&
      Array.isArray(data.rewards) &&
      typeof data.streak_day === "number" &&
      typeof data.date === "string";
    callback(null, valid ? auth : null, valid);
  });
}

function saveAuth(auth) {
  return $persistentStore.write(JSON.stringify(auth), AUTH_KEY) === true;
}

function importTokens() {
  var parsed = parseJson(String(TOKEN_JSON || "").trim());
  if (!parsed || typeof parsed !== "object") {
    finish("APIFULI 初始化未完成", "请将网页中的 auth_token 与 refresh_token 组成的 JSON 粘贴到 apifuli-setup.js 顶部 TOKEN_JSON。不要把令牌发到聊天中。");
    return;
  }

  var access = String(parsed.access_token || parsed.accessToken || parsed.auth_token || "").trim();
  var refresh = String(parsed.refresh_token || parsed.refreshToken || "").trim();
  if (!access) {
    finish("APIFULI 初始化未完成", "令牌 JSON 中没有 access_token 或 auth_token。未保存任何内容。");
    return;
  }

  var auth = { access: access, refresh: refresh };
  validateStatus(auth, function(error, validAuth, valid) {
    if (error) {
      if (isAuthFailure(error)) {
        finish("APIFULI 令牌无效", "网页访问令牌未通过接口验证。请重新登录网站并复制当前令牌。未保存令牌。");
      } else {
        var detail = messageOf(error.body) || (error.response ? "HTTP " + error.response.status : error.error);
        finish("APIFULI 验证失败", "无法确认令牌或读取签到状态。" + (detail ? " " + detail : "") + " 未保存令牌。");
      }
      return;
    }
    if (!valid || !validAuth) {
      finish("APIFULI 验证失败", "签到状态响应格式与预期不符，未保存令牌。");
      return;
    }
    if (!saveAuth(validAuth)) {
      finish("APIFULI 保存失败", "Surge 未能保存网页登录令牌。请检查持久化存储后重试。");
      return;
    }
    finish("APIFULI 初始化完成", "网页登录令牌已验证并保存。请清空 TOKEN_JSON，再运行一次手动签到测试。");
  });
}

importTokens();
