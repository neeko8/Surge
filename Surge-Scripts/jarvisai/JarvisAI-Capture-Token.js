// Save the Bearer credential from the site's status request on this device.
// The matching request rule is restricted to jarvisai.to/perks/api/status.
var STORE_TOKEN = "jarvisai_perks_bearer_token";
var STORE_NOTICE_SENT = "jarvisai_perks_token_notice_sent";

function finish() {
  $done({});
}

function readStore(key) {
  try { return $persistentStore.read(key) || ""; } catch (e) { return ""; }
}

function writeStore(value, key) {
  try { return $persistentStore.write(value, key) === true; } catch (e) { return false; }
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

function getHeader(headers, targetName) {
  if (!headers) return "";
  var target = String(targetName).toLowerCase();
  if (Array.isArray(headers)) {
    for (var i = 0; i < headers.length; i++) {
      if (String(headers[i].field || headers[i].name || "").toLowerCase() === target) {
        return String(headers[i].value || "");
      }
    }
    return "";
  }
  for (var name in headers) {
    if (Object.prototype.hasOwnProperty.call(headers, name) && String(name).toLowerCase() === target) {
      return String(headers[name] || "");
    }
  }
  return "";
}

try {
  var args = parseArguments(typeof $argument === "undefined" ? "" : $argument);
  if (String(args.auto_capture_token || "").toLowerCase() !== "true") {
    finish();
  } else if (!$request || String($request.method || "").toUpperCase() !== "GET") {
    finish();
  } else {
    var authorization = getHeader($request.headers, "Authorization").trim();
    var match = authorization.match(/^Bearer\s+(\S+)$/i);
    if (match && match[1]) {
      // Store only the token value. Never log or notify with the credential.
      var previousToken = readStore(STORE_TOKEN);
      if (writeStore(match[1], STORE_TOKEN)) {
        var notifyEnabled = String(args.notify_on_capture || "true").toLowerCase() !== "false";
        if (match[1] !== previousToken) writeStore("false", STORE_NOTICE_SENT);
        var alreadyNotified = readStore(STORE_NOTICE_SENT) === "true";
        if (notifyEnabled && !alreadyNotified) {
          try {
            $notification.post("JarvisAI", "凭证已保存", "Bearer 凭证已保存到 Surge 本机存储。");
            writeStore("true", STORE_NOTICE_SENT);
          } catch (notificationError) {
            console.log("[JarvisAI] 凭证已保存，但通知未能发出。请检查 Surge 的通知权限");
          }
        }
      } else {
        console.log("[JarvisAI] 凭证保存失败");
      }
    } else {
      console.log("[JarvisAI] 已匹配状态请求，但请求中未找到 Bearer 凭证");
    }
    finish();
  }
} catch (error) {
  console.log("[JarvisAI] 凭证采集脚本运行失败");
  finish();
}
