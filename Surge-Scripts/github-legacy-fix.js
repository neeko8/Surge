// GitHub legacy Safari fix for Surge (http-response script)
// Injects polyfills for JavaScript/Web APIs that GitHub's frontend now
// assumes but Safari 16.x (iOS 16.6.1) does not provide, after GitHub
// removed its own compatibility polyfills on 2026-12-09.
//
// The injected <script> reuses the page's CSP nonce, so GitHub's
// Content-Security-Policy stays intact. Only if no nonce is found do we
// drop the CSP header for that one response.

var POLYFILL = [
  '(function(){',
  'try{var UA17="Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";Object.defineProperty(navigator,"userAgent",{get:function(){return UA17;}});Object.defineProperty(navigator,"appVersion",{get:function(){return UA17.slice(8);}});}catch(e){}',
  'function def(obj,name,fn){if(!(name in obj)){try{Object.defineProperty(obj,name,{value:fn,writable:true,configurable:true});}catch(e){obj[name]=fn;}}}',
  // Promise.withResolvers (Safari 17.4+)
  'def(Promise,"withResolvers",function(){var resolve,reject;var promise=new Promise(function(res,rej){resolve=res;reject=rej;});return{promise:promise,resolve:resolve,reject:reject};});',
  // Promise.try (Safari 18.2+)
  'def(Promise,"try",function(fn){var args=Array.prototype.slice.call(arguments,1);return new Promise(function(resolve){resolve(fn.apply(null,args));});});',
  // URL.canParse (Safari 17.0+) / URL.parse (Safari 18.0+)
  'def(URL,"canParse",function(url,base){try{new URL(url,base);return true;}catch(e){return false;}});',
  'def(URL,"parse",function(url,base){try{return new URL(url,base);}catch(e){return null;}});',
  // AbortSignal.any (Safari 17.4+) / AbortSignal.timeout
  'if(typeof AbortSignal!=="undefined"){',
  'def(AbortSignal,"any",function(signals){var c=new AbortController();var list=Array.prototype.slice.call(signals);for(var i=0;i<list.length;i++){if(list[i].aborted){c.abort(list[i].reason);return c.signal;}}list.forEach(function(s){s.addEventListener("abort",function(){c.abort(s.reason);},{once:true});});return c.signal;});',
  'def(AbortSignal,"timeout",function(ms){var c=new AbortController();setTimeout(function(){var e;try{e=new DOMException("The operation timed out.","TimeoutError");}catch(_){e=new Error("The operation timed out.");e.name="TimeoutError";}c.abort(e);},ms);return c.signal;});',
  '}',
  // String.prototype.isWellFormed / toWellFormed (Safari 17.0+)
  'function loneSurrogateAt(s,i){var c=s.charCodeAt(i);if(c>=0xD800&&c<=0xDBFF){var n=i+1<s.length?s.charCodeAt(i+1):0;return !(n>=0xDC00&&n<=0xDFFF);}return c>=0xDC00&&c<=0xDFFF;}',
  'def(String.prototype,"isWellFormed",function(){var s=String(this);for(var i=0;i<s.length;i++){if(loneSurrogateAt(s,i))return false;}return true;});',
  'def(String.prototype,"toWellFormed",function(){var s=String(this),out="";for(var i=0;i<s.length;i++){out+=loneSurrogateAt(s,i)?"\\uFFFD":s[i];}return out;});',
  // Array change-by-copy methods (Safari 16.0+, guarded anyway)
  'def(Array.prototype,"toSorted",function(cmp){return Array.prototype.slice.call(this).sort(cmp);});',
  'def(Array.prototype,"toReversed",function(){return Array.prototype.slice.call(this).reverse();});',
  'def(Array.prototype,"toSpliced",function(){var a=Array.prototype.slice.call(this);a.splice.apply(a,arguments);return a;});',
  'def(Array.prototype,"with",function(index,value){var a=Array.prototype.slice.call(this);var i=index<0?a.length+index:index;if(i<0||i>=a.length)throw new RangeError("Invalid index");a[i]=value;return a;});',
  'def(Array,"fromAsync",function(items,mapFn,thisArg){var arr=[];var it=items&&items[Symbol.asyncIterator]?items[Symbol.asyncIterator]():items[Symbol.iterator]();function step(){return Promise.resolve(it.next()).then(function(r){if(r.done)return arr;arr.push(mapFn?mapFn.call(thisArg,r.value,arr.length):r.value);return step();});}return step();});',
  // Object.groupBy / Map.groupBy (Safari 17.4+)
  'def(Object,"groupBy",function(items,cb){var out=Object.create(null);var i=0;for(var item of items){var k=cb(item,i++);if(!Object.prototype.hasOwnProperty.call(out,k))out[k]=[];out[k].push(item);}return out;});',
  'def(Map,"groupBy",function(items,cb){var out=new Map();var i=0;for(var item of items){var k=cb(item,i++);if(!out.has(k))out.set(k,[]);out.get(k).push(item);}return out;});',
  // Set methods (Safari 17.0+)
  'function toSet(o){if(o instanceof Set)return o;var s=new Set();if(o&&typeof o.keys==="function"){for(var v of o.keys())s.add(v);}else if(o){for(var v2 of o)s.add(v2);}return s;}',
  'def(Set.prototype,"union",function(o){var s=new Set(this);toSet(o).forEach(function(v){s.add(v);});return s;});',
  'def(Set.prototype,"intersection",function(o){var other=toSet(o),s=new Set();this.forEach(function(v){if(other.has(v))s.add(v);});return s;});',
  'def(Set.prototype,"difference",function(o){var other=toSet(o),s=new Set();this.forEach(function(v){if(!other.has(v))s.add(v);});return s;});',
  'def(Set.prototype,"symmetricDifference",function(o){var other=toSet(o),s=new Set();this.forEach(function(v){if(!other.has(v))s.add(v);});other.forEach(function(v){if(!this.has(v))s.add(v);}.bind(this));return s;});',
  'def(Set.prototype,"isSubsetOf",function(o){var other=toSet(o),ok=true;this.forEach(function(v){if(!other.has(v))ok=false;});return ok;});',
  'def(Set.prototype,"isSupersetOf",function(o){var self=this,ok=true;toSet(o).forEach(function(v){if(!self.has(v))ok=false;});return ok;});',
  'def(Set.prototype,"isDisjointFrom",function(o){var other=toSet(o),ok=true;this.forEach(function(v){if(other.has(v))ok=false;});return ok;});',
  // RegExp.escape (Safari 18.2+)
  'def(RegExp,"escape",function(s){return String(s).replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&");});',
  // Uint8Array hex/base64 helpers (Safari 17.0+/18.2+)
  'if(typeof Uint8Array!=="undefined"){',
  'def(Uint8Array.prototype,"toHex",function(){var out="";for(var i=0;i<this.length;i++)out+=this[i].toString(16).padStart(2,"0");return out;});',
  'def(Uint8Array,"fromHex",function(s){s=String(s);if(s.length%2)throw new SyntaxError("Invalid hex string");var out=new Uint8Array(s.length/2);for(var i=0;i<out.length;i++)out[i]=parseInt(s.substr(i*2,2),16);return out;});',
  'def(Uint8Array.prototype,"toBase64",function(){var bin="";for(var i=0;i<this.length;i+=0x8000){bin+=String.fromCharCode.apply(null,this.subarray(i,i+0x8000));}return btoa(bin);});',
  'def(Uint8Array,"fromBase64",function(s){var bin=atob(String(s));var out=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out;});',
  '}',
  // ArrayBuffer.prototype.transfer (Safari 17.4+)
  'if(typeof ArrayBuffer!=="undefined"){def(ArrayBuffer.prototype,"transfer",function(newLength){var len=newLength===undefined?this.byteLength:newLength;var out=new ArrayBuffer(len);new Uint8Array(out).set(new Uint8Array(this).subarray(0,Math.min(len,this.byteLength)));return out;});}',
  // --- extra Safari 17/18 APIs GitHub may assume ---
  'if(typeof URLSearchParams!=="undefined"&&!("size" in URLSearchParams.prototype)){try{Object.defineProperty(URLSearchParams.prototype,"size",{get:function(){var n=0;this.forEach(function(){n++;});return n;}});}catch(e){}}',
  'if(typeof window!=="undefined")def(window,"requestIdleCallback",function(cb){var start=Date.now();return setTimeout(function(){cb({didTimeout:false,timeRemaining:function(){return Math.max(0,50-(Date.now()-start));}});},1);});',
  'if(typeof window!=="undefined")def(window,"cancelIdleCallback",function(id){clearTimeout(id);});',
  'if(typeof navigator!=="undefined"){',
  'if(!navigator.userAgentData){try{Object.defineProperty(navigator,"userAgentData",{value:{brands:[{brand:"Safari",version:"17"}],mobile:true,platform:"iOS",getHighEntropyValues:function(){return Promise.resolve({architecture:"",bitness:"",brands:[],fullVersionList:[],mobile:true,model:"iPhone",platform:"iOS",platformVersion:"17.4.0",uaFullVersion:"17.4"});}}});}catch(e){}}',
  'if(!navigator.scheduling){try{Object.defineProperty(navigator,"scheduling",{value:{isInputPending:function(){return false;}}});}catch(e){}}',
  'if(!navigator.connection){try{Object.defineProperty(navigator,"connection",{value:{effectiveType:"4g",downlink:10,rtt:50,saveData:false,addEventListener:function(){},removeEventListener:function(){}}});}catch(e){}}',
  'if(!navigator.deviceMemory){try{Object.defineProperty(navigator,"deviceMemory",{value:4});}catch(e){}}',
  'if(!navigator.getBattery){try{Object.defineProperty(navigator,"getBattery",{value:function(){return Promise.resolve({charging:true,chargingTime:0,dischargingTime:Infinity,level:1,addEventListener:function(){},removeEventListener:function(){}});}});}catch(e){}}',
  '}',
  'if(typeof window!=="undefined")def(window,"ReportingObserver",function(cb){this.observe=function(){};this.disconnect=function(){};this.takeRecords=function(){return[];};});',
  'if(typeof HTMLElement!=="undefined"&&!("popover" in HTMLElement.prototype)){',
  'try{Object.defineProperty(HTMLElement.prototype,"popover",{get:function(){return this.getAttribute("popover");},set:function(v){if(v==null)this.removeAttribute("popover");else this.setAttribute("popover",v);}});}catch(e){}',
  'def(HTMLElement.prototype,"showPopover",function(){this.removeAttribute("hidden");this.dataset.popoverOpen="1";});',
  'def(HTMLElement.prototype,"hidePopover",function(){this.setAttribute("hidden","");delete this.dataset.popoverOpen;});',
  'def(HTMLElement.prototype,"togglePopover",function(force){var open=force!==undefined?force:!this.dataset.popoverOpen;if(open)this.showPopover();else this.hidePopover();return open;});',
  '}',
  'if(typeof Element!=="undefined"){def(Element.prototype,"setHTMLUnsafe",function(html){this.innerHTML=html;});}',
  'if(typeof ShadowRoot!=="undefined"){def(ShadowRoot.prototype,"setHTMLUnsafe",function(html){this.innerHTML=html;});}',
  'if(typeof Document!=="undefined"){def(Document,"parseHTMLUnsafe",function(html){return new DOMParser().parseFromString(html,"text/html");});}',
  'if(typeof window!=="undefined"&&!window.cookieStore){try{Object.defineProperty(window,"cookieStore",{value:{get:function(name){var m=document.cookie.match(new RegExp("(?:^|; )"+name+"=([^;]*)"));return Promise.resolve(m?{name:name,value:decodeURIComponent(m[1])}:null);},set:function(name,value){document.cookie=name+"="+encodeURIComponent(value)+"; path=/";return Promise.resolve();},delete:function(name){document.cookie=name+"=; path=/; max-age=0";return Promise.resolve();},getAll:function(){return Promise.resolve([]);},addEventListener:function(){},removeEventListener:function(){}}});}catch(e){}}',
  'if(typeof ArrayBuffer!=="undefined"){def(ArrayBuffer.prototype,"resize",function(newLength){var out=new ArrayBuffer(newLength);new Uint8Array(out).set(new Uint8Array(this).subarray(0,Math.min(newLength,this.byteLength)));return out;});if(!("detached" in ArrayBuffer.prototype)){try{Object.defineProperty(ArrayBuffer.prototype,"detached",{get:function(){return false;}});}catch(e){}}}',
  'if(typeof ReadableStream!=="undefined"&&ReadableStream.prototype&&!ReadableStream.prototype[Symbol.asyncIterator]){try{ReadableStream.prototype[Symbol.asyncIterator]=function(){var reader=this.getReader();return{next:function(){return reader.read();},return:function(){return reader.cancel().then(function(){return{done:true};});},[Symbol.asyncIterator]:function(){return this;}};};}catch(e){}}',
  'if(typeof Iterator==="undefined"){var IteratorCtor=function(){};IteratorCtor.from=function(obj){if(obj&&typeof obj.next==="function")return obj;if(obj&&obj[Symbol.iterator])return obj[Symbol.iterator]();throw new TypeError("Not iterable");};try{Object.defineProperty(window,"Iterator",{value:IteratorCtor,writable:true,configurable:true});}catch(e){}}',
  'try{var IP=Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));function iterWrap(gen){var o={next:function(){return gen.next();}};o[Symbol.iterator]=function(){return o;};Object.setPrototypeOf(o,IP);return o;}',
  'def(IP,"map",function(fn){var it=this,i=0;return iterWrap((function*(){for(var v of it)yield fn(v,i++);})());});',
  'def(IP,"filter",function(fn){var it=this,i=0;return iterWrap((function*(){for(var v of it){if(fn(v,i++))yield v;}})());});',
  'def(IP,"take",function(n){var it=this;return iterWrap((function*(){var i=0;for(var v of it){if(i++>=n)break;yield v;}})());});',
  'def(IP,"drop",function(n){var it=this;return iterWrap((function*(){var i=0;for(var v of it){if(i++<n)continue;yield v;}})());});',
  'def(IP,"flatMap",function(fn){var it=this,i=0;return iterWrap((function*(){for(var v of it)yield* fn(v,i++);})());});',
  'def(IP,"toArray",function(){return Array.from(this);});',
  'def(IP,"forEach",function(fn){var i=0;for(var v of this)fn(v,i++);});',
  'def(IP,"some",function(fn){var i=0;for(var v of this)if(fn(v,i++))return true;return false;});',
  'def(IP,"every",function(fn){var i=0;for(var v of this)if(!fn(v,i++))return false;return true;});',
  'def(IP,"find",function(fn){var i=0;for(var v of this)if(fn(v,i++))return v;return undefined;});',
  'def(IP,"reduce",function(fn,init){var acc=init,i=0,started=arguments.length>1;for(var v of this){if(!started){acc=v;started=true;i++;continue;}acc=fn(acc,v,i++);}if(!started)throw new TypeError("Reduce of empty iterator");return acc;});',
  '}catch(e){}',
  'def(Error,"isError",function(v){return v instanceof Error;});',
  'if(typeof Symbol!=="undefined"&&!Symbol.dispose){try{Object.defineProperty(Symbol,"dispose",{value:Symbol.for("Symbol.dispose")});Object.defineProperty(Symbol,"asyncDispose",{value:Symbol.for("Symbol.asyncDispose")});}catch(e){}}',
  '})();',
  '(function(){if(typeof window==="undefined")return;var errs=[];function push(m){m=String(m).slice(0,400);if(errs.indexOf(m)===-1)errs.push(m);show();}function show(){try{var d=document.getElementById("glf-debug");if(!d){d=document.createElement("div");d.id="glf-debug";d.style.cssText="position:fixed;top:0;left:0;right:0;z-index:999999;background:#b58900;color:#fff;font:12px/1.5 monospace;padding:6px 8px;word-break:break-all;max-height:50%;overflow:auto";d.onclick=function(){d.remove();};(document.body||document.documentElement).appendChild(d);}d.textContent="legacy-fix v9"+(errs.length?" | ERR: "+errs.join(" ;; "):" | no errors yet");}catch(e){}}window.addEventListener("error",function(e){push((e.message||"error")+" @"+(e.filename||"").split("/").pop()+":"+(e.lineno||""));},true);window.addEventListener("unhandledrejection",function(e){push("rejection: "+(e.reason&&e.reason.message?e.reason.message:String(e.reason)));});window.addEventListener("securitypolicyviolation",function(e){push("csp: "+e.violatedDirective+" "+(e.blockedURI||""));});["error","warn"].forEach(function(k){var orig=console[k];console[k]=function(){try{push(k+": "+Array.prototype.map.call(arguments,function(a){return a&&a.message?a.message:String(a);}).join(" "));}catch(e){}return orig.apply(console,arguments);};});if(window.fetch){var of=window.fetch;window.fetch=function(input){var url=typeof input==="string"?input:(input&&input.url)||"";return of.apply(this,arguments).then(function(r){if(r.status>=400)push("fetch "+r.status+" "+url.replace(/^https:\\/\\/[^/]+/,""));return r;},function(err){push("fetch fail "+url+" "+(err&&err.message));throw err;});};}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",show);}else{show();}setTimeout(show,3000);setTimeout(show,7000);})();',
].join('\n');

(function () {
  try {
    var headers = $response.headers || {};
    var contentType = '';
    for (var k in headers) {
      if (k.toLowerCase() === 'content-type') contentType = String(headers[k]);
    }
    var body = $response.body;
    if ($response.status !== 200 || typeof body !== 'string' ||
        contentType.indexOf('text/html') === -1 ||
        body.indexOf('<head>') === -1 ||
        body.indexOf('github-legacy-fix') !== -1) {
      $done({});
      return;
    }

    // Reuse GitHub's CSP nonce so the injected script is allowed as-is.
    var nonceMatch = body.match(/nonce="([A-Za-z0-9+/=_-]+)"/);
    var nonce = nonceMatch ? nonceMatch[1] : null;
    var tag = '<script data-github-legacy-fix="1"' +
      (nonce ? ' nonce="' + nonce + '"' : '') + '>' + POLYFILL + '</' + 'script>';
    // Inject at the end of <head>: still before any deferred module
    // script runs, but after GitHub's importmap (Safari 16 may ignore
    // an importmap that is not the first script in the document).
    // Replacer function: the polyfill contains "$&", which a plain
    // replacement string would expand to the matched text.
    var newBody;
    var importmap = body.match(/<script type="importmap"[^>]*>[\s\S]*?<\/script>/);
    if (importmap) {
      var at = importmap.index + importmap[0].length;
      newBody = body.slice(0, at) + tag + body.slice(at);
    } else if (body.indexOf('</head>') !== -1) {
      newBody = body.replace('</head>', function () { return tag + '</head>'; });
    } else {
      newBody = body.replace('<head>', function () { return '<head>' + tag; });
    }

    var newHeaders = {};
    for (var key in headers) {
      var lower = key.toLowerCase();
      // Body changed and Surge hands us the decompressed body.
      if (lower === 'content-length' || lower === 'content-encoding' || lower === 'etag') continue;
      // Only drop CSP if we could not reuse a nonce.
      if (!nonce && lower === 'content-security-policy') continue;
      newHeaders[key] = headers[key];
    }
    $done({ headers: newHeaders, body: newBody });
  } catch (e) {
    // Never break the page because of the fix itself.
    $done({});
  }
})();
