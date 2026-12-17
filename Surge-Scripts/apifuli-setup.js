/*
 * One-time APIFULI login helper for Surge iOS.
 * Fill in EMAIL and PASSWORD locally, run once, then blank both fields.
 * This script does not print the credentials or attempt CAPTCHA bypass.
 */
var EMAIL = "";
var PASSWORD = "";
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

function messageOf(body) {
  if (!body || typeof body !== "object") return "";
  var data = unwrap(body);
  return String(body.message || body.msg || body.error ||
                 (data && (data.message || data.msg || data.error)) || "");
}

function successful(result) {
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

function run() {
  if (!EMAIL || !PASSWORD) {
    finish("APIFULI 初始化未完成", "请在 apifuli-setup.js 顶部填写账号邮箱和密码，再手动运行一次。");
    return;
  }

  $httpClient.post({
    url: BASE_URL + "/api/v1/auth/login",
    timeout: REQUEST_TIMEOUT,
    headers: { "Accept": "application/json", "Content-Type": "application/json" },
    body: { email: String(EMAIL).trim(), password: String(PASSWORD) }
  }, function(error, response, data) {
    var result = {
      error: error ? String(error) : null,
      response: response || null,
      body: parseJson(typeof data === "string" ? data : ""),
      text: typeof data === "string" ? data : ""
    };
    if (!successful(result)) {
      var detail = messageOf(result.body) ||
        (result.response ? "HTTP " + result.response.status : result.error);
      var lower = String(detail || "").toLowerCase();
      if (lower.indexOf("captcha") >= 0 || lower.indexOf("turnstile") >= 0 ||
          lower.indexOf("human verification") >= 0) {
        finish("APIFULI 需要人工验证", "登录要求人机验证，脚本不会绕过。请先在网页完成验证。");
      } else {
        finish("APIFULI 登录失败", detail || "请检查网络或账号信息。");
      }
      return;
    }

    var payload = unwrap(result.body);
    var access = payload && String(payload.access_token || payload.accessToken || "");
    var refresh = payload && String(payload.refresh_token || payload.refreshToken || "");
    if (!access) {
      finish("APIFULI 登录失败", "登录响应没有访问令牌，未保存任何凭据。");
      return;
    }

    var saved = $persistentStore.write(JSON.stringify({
      access: access,
      refresh: refresh
    }), AUTH_KEY);
    if (saved !== true) {
      finish("APIFULI 保存失败", "Surge 未能保存登录令牌。请检查持久化存储后重试。");
      return;
    }
    finish("APIFULI 初始化完成", "登录令牌已保存。请立即清空此脚本中的邮箱和密码，再开启每日签到模块。");
  });
}

run();
