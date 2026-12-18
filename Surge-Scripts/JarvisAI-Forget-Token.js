// Remove the locally saved JarvisAI Bearer credential from Surge storage.
var STORE_TOKEN = "jarvisai_perks_bearer_token";

try {
  $persistentStore.write(null, STORE_TOKEN);
  console.log("[JarvisAI] 本地保存的令牌已删除");
} catch (error) {
  console.log("[JarvisAI] 删除本地令牌失败");
}

$done();
