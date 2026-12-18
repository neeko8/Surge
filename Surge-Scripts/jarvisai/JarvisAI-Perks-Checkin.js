// JarvisAI daily check-in template for Surge.
// The status endpoint and bodyless check-in POST are confirmed from the supplied HAR.

var SITE = "https://jarvisai.to";
var STATUS_URL = SITE + "/perks/api/status";
var CHECKIN_URL = SITE + "/perks/api/checkin";
var STATUS_DONE_PATH = "checkin.done";
var STORE_TOKEN = "jarvisai_perks_bearer_token";
var STORE_DONE_DAY = "jarvisai_perks_checkin_done_day";
var STORE_ATTEMPT_DAY = "jarvisai_perks_checkin_attempt_day";
var TIMEOUT_SECONDS = 12;
var finished = false;
var notifyOnCheckin = true;

function finish(message, result) {
  if (finished) return;
  finished = true;
  if (message) console.log("[JarvisAI] " + message);
  if (message && notifyOnCheckin) {
    var title = result === "success" ? "签到成功" : result === "info" ? "签到状态" : "签到失败";
    try {
      $notification.post("JarvisAI 每日签到", title, message);
    } catch (notificationError) {
      console.log("[JarvisAI] 无法发送签到通知。请检查 Surge 的通知权限");
    }
  }
  $done();
}

function parseArguments(raw) {
  var result = {};
  String(raw || "").split(";").forEach(function (item) {
    var pos = item.indexOf("=");
    if (pos <= 0) return;
    result[item.slice(0, pos).trim()] = item.slice(pos + 1).trim();
  });
  return result;
}

function localDayKey() {
  var d = new Date();
  var month = ("0" + (d.getMonth() + 1)).slice(-2);
  var day = ("0" + d.getDate()).slice(-2);
  return String(d.getFullYear()) + "-" + month + "-" + day;
}

function readStore(key) {
  try { return $persistentStore.read(key) || ""; } catch (e) { return ""; }
}

function writeStore(value, key) {
  try { return $persistentStore.write(value, key) === true; } catch (e) { return false; }
}

function parseJson(text) {
  if (typeof text !== "string" || !text.length) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

function getPath(object, path) {
  var current = object;
  var parts = String(path || "").split(".");
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i] || current === null || typeof current !== "object" || !(parts[i] in current)) {
      return { found: false };
    }
    current = current[parts[i]];
  }
  return { found: true, value: current };
}

function statusRequest(token, callback) {
  $httpClient.get({
    url: STATUS_URL,
    headers: {
      "Accept": "application/json",
      "Authorization": "Bearer " + token
    },
    timeout: TIMEOUT_SECONDS
  }, function (error, response, body) {
    if (error || !response || response.status < 200 || response.status >= 300) {
      callback(null, "状态查询失败" + (response ? "（HTTP " + response.status + "）" : ""));
      return;
    }
    var data = parseJson(body);
    if (!data) {
      callback(null, "状态响应不是有效 JSON");
      return;
    }
    var done = getPath(data, STATUS_DONE_PATH);
    if (!done.found || typeof done.value !== "boolean") {
      callback(null, "未找到布尔状态字段 " + STATUS_DONE_PATH);
      return;
    }
    callback(done.value, null);
  });
}

function verifyAfterPost(token, today) {
  statusRequest(token, function (isDone, error) {
    if (!error && isDone === true) {
      writeStore(today, STORE_DONE_DAY);
      finish("签到状态已确认完成", "success");
      return;
    }
    finish("提交后未能确认签到状态。为避免重复提交，今天不会重试", "failure");
  });
}

function run() {
  var args = parseArguments(typeof $argument === "undefined" ? "" : $argument);
  notifyOnCheckin = String(args.notify_on_checkin || "true").toLowerCase() !== "false";
  var token = String(readStore(STORE_TOKEN) || args.access_token || "").replace(/^Bearer\s+/i, "").trim();
  var today = localDayKey();

  if (!token || /^(PASTE_|REPLACE_|YOUR_)/i.test(token)) {
    finish("尚未保存签到凭证。未发送请求", "failure");
    return;
  }
  if (/\s/.test(token)) {
    finish("签到凭证格式不正确。未发送请求", "failure");
    return;
  }

  statusRequest(token, function (isDone, error) {
    if (error) {
      finish(error + "。未发送签到请求", "failure");
      return;
    }

    if (isDone === true) {
      writeStore(today, STORE_DONE_DAY);
      finish("今天已经签到，跳过提交", "success");
      return;
    }

    if (readStore(STORE_DONE_DAY) === today) {
      finish("今天已记录完成，跳过提交", "success");
      return;
    }
    if (readStore(STORE_ATTEMPT_DAY) === today) {
      finish("今天已有一次提交尝试，跳过以避免重复请求", "info");
      return;
    }
    // Record before sending so a timeout cannot cause another POST today.
    if (!writeStore(today, STORE_ATTEMPT_DAY)) {
      finish("无法保存每日提交保护。未提交签到", "failure");
      return;
    }

    var postOptions = {
      url: CHECKIN_URL,
      headers: {
        "Accept": "*/*",
        "Authorization": "Bearer " + token,
        "Origin": SITE,
        "Referer": SITE + "/perks/"
      },
      timeout: TIMEOUT_SECONDS
    };

    $httpClient.post(postOptions, function (postError, response) {
      if (postError || !response || response.status < 200 || response.status >= 300) {
        finish("签到提交未确认" + (response ? "（HTTP " + response.status + "）" : "") + "。今天不会重试", "failure");
        return;
      }
      verifyAfterPost(token, today);
    });
  });
}

try {
  run();
} catch (error) {
  finish("签到脚本遇到错误。未记录或输出任何令牌", "failure");
}
