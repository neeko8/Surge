// 糖心 Vlog — 海阔视界规则转 Surge (http-response 注入脚本)
// 作用: 在 Safari 打开 tangxinvlog.pro 时注入增强界面:
//   - 底部导航: 视频 / 博主 / 上一页 / 下一页
//   - 视频卡片两列网格排版
//   - 详情页提取 m3u8, 提供站内播放与复制地址
// 不收集、不上传任何数据; 只修改当前页面 HTML。

(function () {
  var body = ($response && $response.body) || '';
  var headers = ($response && $response.headers) || {};

  function headerValue(h, name) {
    if (Array.isArray(h)) {
      for (var i = 0; i < h.length; i++) {
        if (String(h[i].field).toLowerCase() === name) return h[i].value;
      }
      return '';
    }
    for (var k in h) {
      if (k.toLowerCase() === name) return h[k];
    }
    return '';
  }

  var ctype = String(headerValue(headers, 'content-type') || '');
  if (!body || ctype.indexOf('text/html') === -1 || body.indexOf('txv-bar') !== -1) {
    $done({});
    return;
  }

  // 去掉 CSP, 否则注入的内联脚本/样式可能被浏览器拦截 (仅本站)
  var newHeaders = {};
  if (Array.isArray(headers)) {
    newHeaders = headers.filter(function (h) {
      var f = String(h.field).toLowerCase();
      return f !== 'content-security-policy' && f !== 'content-security-policy-report-only';
    });
  } else {
    for (var key in headers) {
      var lk = key.toLowerCase();
      if (lk === 'content-security-policy' || lk === 'content-security-policy-report-only') continue;
      newHeaders[key] = headers[key];
    }
  }

  var inject = [
    '<style id="txv-style">',
    '#txv-bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:rgba(18,18,20,.92);backdrop-filter:blur(12px);font:15px -apple-system,system-ui,sans-serif}',
    '#txv-bar a,#txv-bar button{color:#fff;background:#ff6699;border:0;border-radius:999px;padding:8px 16px;text-decoration:none;font-size:15px;line-height:1}',
    '#txv-bar a.ghost,#txv-bar button.ghost{background:rgba(255,255,255,.16)}',
    '#txv-bar select{max-width:38vw;border-radius:999px;padding:7px 10px;border:0;font-size:14px}',
    'body{padding-bottom:76px!important}',
    '.txv-grid{display:grid!important;grid-template-columns:1fr 1fr!important;gap:12px!important;padding:12px!important}',
    '.txv-grid>a.video-card{display:block!important;width:auto!important;margin:0!important}',
    'a.video-card img{width:100%!important;height:auto!important;aspect-ratio:16/9;object-fit:cover;border-radius:10px}',
    '#txv-player{position:fixed;inset:0;z-index:2147483647;background:#000;display:flex;flex-direction:column}',
    '#txv-player video{flex:1;width:100%;min-height:0;background:#000}',
    '#txv-player .txv-close{align-self:flex-end;margin:calc(10px + env(safe-area-inset-top)) 12px 8px;color:#fff;background:rgba(255,255,255,.18);border:0;border-radius:999px;padding:8px 16px;font-size:15px}',
    '#txv-toast{position:fixed;left:50%;bottom:92px;transform:translateX(-50%);z-index:2147483647;background:rgba(0,0,0,.85);color:#fff;border-radius:999px;padding:9px 18px;font:14px -apple-system,system-ui,sans-serif;display:none}',
    '</style>',
    '<script>',
    '(function(){',
    'if(document.getElementById("txv-bar"))return;',
    'function toast(msg){var t=document.getElementById("txv-toast");if(!t){t=document.createElement("div");t.id="txv-toast";document.body.appendChild(t);}t.textContent=msg;t.style.display="block";setTimeout(function(){t.style.display="none";},2200);}',
    // ---- 防广告点击劫持 ----
    'function sameHost(u){try{return new URL(u,location.href).host===location.host;}catch(e){return false;}}',
    'document.querySelectorAll("a[href]").forEach(function(a){if(sameHost(a.href))a.dataset.txvHref=a.href;});',
    'var _open=window.open;window.open=function(u){if(u&&!sameHost(u)){toast("已拦截广告弹窗");return null;}return _open.apply(window,arguments);};',
    'function cleanOverlays(){var vw=window.innerWidth,vh=window.innerHeight;document.querySelectorAll("body>div,body>a,body>iframe,body>ins").forEach(function(el){if(el.id&&el.id.indexOf("txv-")===0)return;var cs=getComputedStyle(el);var r=el.getBoundingClientRect();var big=r.width>=vw*0.85&&r.height>=vh*0.85;var z=parseInt(cs.zIndex,10)||0;var invisible=parseFloat(cs.opacity)<0.15||cs.backgroundColor==="transparent"||cs.backgroundColor==="rgba(0, 0, 0, 0)";if(big&&z>=100&&(cs.position==="fixed"||cs.position==="absolute")&&invisible){el.remove();return;}if(el.tagName==="IFRAME"&&el.src&&!sameHost(el.src)&&(big||r.width===0||r.height===0))el.remove();});}',
    'function hideExternalLinks(){document.querySelectorAll("a[href]").forEach(function(a){if(a.closest&&a.closest("#txv-bar"))return;if(!sameHost(a.href))a.style.display="none";});}',
    'hideExternalLinks();cleanOverlays();var _n=0;var _timer=setInterval(function(){hideExternalLinks();cleanOverlays();if(++_n>=20)clearInterval(_timer);},500);',
    'if(window.MutationObserver){var _pending=false;new MutationObserver(function(){if(_pending)return;_pending=true;setTimeout(function(){_pending=false;cleanOverlays();},300);}).observe(document.body,{childList:true,subtree:false});}',
    'function cardUnder(x,y){if(!document.elementsFromPoint)return null;var stack=document.elementsFromPoint(x,y);for(var i=0;i<stack.length;i++){var c=stack[i].closest?stack[i].closest("a.video-card,a.artist-chip"):null;if(c)return c;}return null;}',
    'document.addEventListener("touchstart",function(e){if(e.target.closest&&e.target.closest("#txv-bar,#txv-player"))return;var t=e.touches&&e.touches[0];if(!t)return;var c=cardUnder(t.clientX,t.clientY);if(c&&!c.contains(e.target)){e.preventDefault();e.stopImmediatePropagation();}},{capture:true,passive:false});',
    'document.addEventListener("click",function(e){if(e.target.closest&&e.target.closest("#txv-bar,#txv-player"))return;var c=cardUnder(e.clientX,e.clientY);var linkEl=e.target.closest?e.target.closest("a[href]"):null;if(c&&(!linkEl||linkEl!==c)){e.preventDefault();e.stopImmediatePropagation();location.href=c.dataset.txvHref||c.href;return;}if(!linkEl)return;var dest=linkEl.dataset.txvHref||linkEl.href;if(sameHost(dest)){e.preventDefault();e.stopImmediatePropagation();location.href=dest;}else{e.preventDefault();e.stopImmediatePropagation();toast("已拦截广告跳转");}},true);',
    // 卡片网格: 给第一张卡片的父容器加网格类
    'var card=document.querySelector("a.video-card");',
    'if(card&&card.parentElement)card.parentElement.classList.add("txv-grid");',
    // 提取 m3u8 (与原海阔规则相同思路: 页面 HTML 里正则取地址, 这里做去重和反转义)
    'function findM3u8(){var html=document.documentElement.innerHTML.replace(/\\\\\\//g,"/").replace(/&amp;/g,"&");var m=html.match(/https?:\\/\\/[^\\s"\'<>]+\\.m3u8[^\\s"\'<>]*/g)||[];var seen={},out=[];m.forEach(function(u){u=u.replace(/["\')]+$/,"");if(!seen[u]){seen[u]=1;out.push(u);}});document.querySelectorAll("video,source").forEach(function(v){var s=v.currentSrc||v.src;if(s&&s.indexOf(".m3u8")!==-1&&!seen[s]){seen[s]=1;out.push(s);}});return out;}',
    'var list=findM3u8();',
    'var bar=document.createElement("div");bar.id="txv-bar";',
    'function link(text,href,ghost){var a=document.createElement("a");a.textContent=text;a.href=href;if(ghost)a.className="ghost";bar.appendChild(a);return a;}',
    'function btn(text,fn,ghost){var b=document.createElement("button");b.textContent=text;if(ghost)b.className="ghost";b.onclick=fn;bar.appendChild(b);return b;}',
    'link("视频","/videos/");',
    'link("博主","/");',
    // 翻页: /videos/ 为第 1 页, /videos/N/ 为第 N 页 (与原规则一致)
    'var pm=location.pathname.match(/^\\/videos\\/(\\d+)\\/?$/);',
    'var isList=location.pathname==="/videos/"||location.pathname==="/videos"||pm;',
    'if(isList){var page=pm?parseInt(pm[1],10):1;if(page>1)link("上一页",page-1===1?"/videos/":"/videos/"+(page-1)+"/",true);link("下一页","/videos/"+(page+1)+"/",true);}',
    'var sel=null;',
    'if(list.length>1){sel=document.createElement("select");list.forEach(function(u,i){var o=document.createElement("option");o.value=u;o.textContent="线路"+(i+1);sel.appendChild(o);});bar.appendChild(sel);}',
    'function current(){return sel?sel.value:list[0];}',
    'if(list.length){',
    'btn("播放",function(){var wrap=document.createElement("div");wrap.id="txv-player";var close=document.createElement("button");close.className="txv-close";close.textContent="关闭";close.onclick=function(){wrap.remove();};var v=document.createElement("video");v.controls=true;v.autoplay=true;v.playsInline=true;v.setAttribute("playsinline","");v.src=current();wrap.appendChild(close);wrap.appendChild(v);document.body.appendChild(wrap);v.play().catch(function(){});});',
    'btn("复制 m3u8",function(){var u=current();if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).then(function(){toast("已复制 m3u8 地址");},function(){fallbackCopy(u);});}else fallbackCopy(u);},true);',
    '}',
    'function fallbackCopy(u){var ta=document.createElement("textarea");ta.value=u;ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");toast("已复制 m3u8 地址");}catch(e){prompt("复制 m3u8 地址",u);}ta.remove();}',
    'document.body.appendChild(bar);',
    '})();',
    '<\/script>'
  ].join('\n');

  // 剥掉站点广告脚本 (popunder) 与统计脚本, 浏览器根本不会执行
  body = body.replace(/<script\b[^>]*\bsrc=["'][^"']*(?:\/ads\.js|googletagmanager\.com)[^"']*["'][^>]*>\s*<\/script>/gi, '');

  var newBody;
  if (body.indexOf('</body>') !== -1) {
    newBody = body.replace('</body>', inject + '\n</body>');
  } else if (body.indexOf('</html>') !== -1) {
    newBody = body.replace('</html>', inject + '\n</html>');
  } else {
    newBody = body + inject;
  }

  $done({ body: newBody, headers: newHeaders });
})();
