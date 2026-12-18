// Save the Bearer credential from the site's status request on this device.
// The matching request rule is restricted to jarvisai.to/perks/api/status.
var STORE_TOKEN = "jarvisai_perks_bearer_token";

function finish() {
  $done({});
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
      $persistentStore.write(match[1], STORE_TOKEN);
    }
    finish();
  }
} catch (error) {
  finish();
}
