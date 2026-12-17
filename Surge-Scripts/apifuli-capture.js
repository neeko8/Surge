/*
 * Captures APIFULI access and refresh tokens from successful browser auth responses.
 * The response body is handled locally and token values are never logged.
 */
var AUTH_KEY = "apifuli_auth_v1";

function finish() {
  $done({});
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

function responseOk(body) {
  if (!body || typeof body !== "object") return false;
  if (body.success === false) return false;
  var value = body.code;
  if (typeof value === "number" && value !== 0 && value !== 200) return false;
  if (typeof value === "string" && value.trim() !== "" &&
      value.trim() !== "0" && value.trim() !== "200") return false;
  var data = unwrap(body);
  value = data && data.code;
  if (typeof value === "number" && value !== 0 && value !== 200) return false;
  if (typeof value === "string" && value.trim() !== "" &&
      value.trim() !== "0" && value.trim() !== "200") return false;
  return true;
}

function readSaved() {
  var raw = $persistentStore.read(AUTH_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function capture() {
  var status = Number($response.status || 0);
  if (status < 200 || status >= 300) {
    finish();
    return;
  }

  var body = parseJson($response.body);
  if (!responseOk(body)) {
    finish();
    return;
  }

  var data = unwrap(body);
  var access = data && String(data.access_token || data.accessToken || data.auth_token || data.token || "");
  if (!access) {
    console.log("APIFULI 登录响应中没有可用令牌，未保存。");
    finish();
    return;
  }

  var path = String($request && $request.url || "");
  var isRefresh = path.indexOf("/api/v1/auth/refresh") >= 0;
  var previous = readSaved();
  var refresh = data && String(data.refresh_token || data.refreshToken || "");
  if (!refresh && isRefresh && previous && previous.refresh) refresh = previous.refresh;

  var saved = $persistentStore.write(JSON.stringify({
    access: access,
    refresh: refresh
  }), AUTH_KEY);
  if (saved === true) {
    console.log("APIFULI 网页登录令牌已在本机更新。");
    if (!isRefresh) {
      try { $notification.post("APIFULI 登录态已保存", "APIFULI", "已自动保存网页登录令牌，可以运行一次手动签到测试。"); } catch (e) {}
    }
  } else {
    console.log("APIFULI 登录令牌保存失败，请检查 Surge 持久化存储。");
  }
  finish();
}

try {
  capture();
} catch (e) {
  console.log("APIFULI 登录响应处理失败，未更改登录令牌。");
  finish();
}
