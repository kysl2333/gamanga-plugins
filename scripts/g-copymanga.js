// 拷贝漫画（CopyManga）V4.1 Gamanga 原生完全版插件
// 设计约束：
// 1. 搜索 / 发现 / 详情 / 章节取图全程仅走内嵌浏览器单一会话（统一 Chromium TLS 指纹与 Cookie），
//    绝不使用无 Cookie 裸 HTTP 抓网页或连撞多镜像，避免触发站点风控封禁。
// 2. 全面接入 Gamanga 原生能力：Bento 三页签发现页、标准网页登录闭环、forceRefresh 缓存穿透、
//    select/input/switch/callback 设置项、独立静态图 CDN 限速桶与 onImageLoad 回退重试。
// 3. 封面图走宿主 coverRefererRequired 零开销自动附加 Referer，不定义 onThumbnailLoad 以避免
//    发现列表大量封面排队占用 QuickJS 单线程互斥锁。
// 4. 完整继承历史防错经验：卷/话/番外分组智能重排（支持中文与小数编号）、解密 JSON 递归收图、
//    DOM 懒加载少页截断检测与风控页 Guard 即时熔断。

class CopyMangaSource extends ComicSource {
  name = "G-拷贝漫画";
  key = "g-copymanga";
  version = "4.3.0";
  minAppVersion = "1.0.0";
  url = "https://www.copy5000.com";

  settings = {
    mirror: {
      title: "常用站点镜像",
      type: "select",
      default: "https://www.copy5000.com",
      options: [
        { value: "https://www.copy5000.com", text: "copy5000.com（推荐）" },
        { value: "https://www.2026copy.com", text: "2026copy.com（备用）" },
        { value: "https://www.mangacopy.com", text: "mangacopy.com（主站）" },
      ],
      description: "若已在上方填写自定义主站地址（baseUrl），将优先使用自定义地址。若切换镜像后封面加载失败，请在 baseUrl 中填入同一镜像域名。",
    },
    aesKey: {
      title: "自定义 AES 解密密钥（可选）",
      type: "input",
      default: "",
      validator: "^(|.{16}|.{24}|.{32})$",
      description: "留空时自动在页面内扫描 16/24/32 位密钥；仅在站点改版导致自动解密失败时填写。",
    },
    strictPageCount: {
      title: "严格校验章节总页数",
      type: "switch",
      default: true,
      description: "DOM 滚动抓图未达到页面标注总页数时报错拦截，防止缺页章节进入缓存或下载完成态。",
    },
    clearCache: {
      title: "内存缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "立即清空本插件缓存的发现页、搜索结果与漫画详情。",
      callback: () => {
        this._discoverCache.clear();
        this._searchCache.clear();
        this._detailCache.clear();
        return "已清空拷贝漫画插件内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: true,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 2,
    detailAutoRefreshCooldownMs: 300000,
    compactPrefetchOnly: true,
    matchDomainHints: ["copy5000.com", "2026copy.com", "mangacopy.com"],
    browserAllowedDomains: ["copy5000.com", "2026copy.com", "mangacopy.com"],
    mangaUrlTemplate: "/comic/{id}",
    searchUrlTemplate: "/search?q={keyword}",
    loginUrl: "/login",
    navPacer: {
      minIntervalMs: 1500,
      jitterMaxMs: 600,
      windowMs: 60000,
      maxPerWindow: 16,
    },
    rateLimit: {
      api: { capacity: 3, refillPerSec: 1.2, minJitterMs: 80, maxJitterMs: 220 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  _defaultOrigin = "https://www.copy5000.com";
  _activeOrigin = "https://www.copy5000.com";
  _discoverCache = new Map();
  _searchCache = new Map();
  _detailCache = new Map();

  static _AUTH_COOKIE_KEYS = new Set([
    "token",
    "sessionid",
    "user_id",
    "userid",
    "username",
    "auth",
    "authorization",
    "copy_token",
    "access_token",
  ]);

  static _THEMES = [
    { value: "", label: "全部题材" },
    { value: "aiqing", label: "爱情" },
    { value: "huanlexiang", label: "欢乐向" },
    { value: "maoxian", label: "冒险" },
    { value: "qihuan", label: "奇幻" },
    { value: "baihe", label: "百合" },
    { value: "xiaoyuan", label: "校园" },
    { value: "kehuan", label: "科幻" },
    { value: "shenghuo", label: "生活" },
    { value: "gedou", label: "格斗" },
    { value: "qingxiaoshuo", label: "轻小说" },
    { value: "xuanyi", label: "悬疑" },
    { value: "zhiyu", label: "治愈" },
    { value: "gaoxiao", label: "搞笑" },
    { value: "rexue", label: "热血" },
    { value: "yishijie", label: "异世界" },
    { value: "zhichang", label: "职场" },
    { value: "meishi", label: "美食" },
    { value: "lishi", label: "历史" },
    { value: "hougong", label: "后宫" },
    { value: "zhentan", label: "侦探" },
    { value: "dushi", label: "都市" },
    { value: "chuanyue", label: "穿越" },
    { value: "jingsong", label: "惊悚" },
    { value: "wuxia", label: "武侠" },
  ];

  async init() {
    this._activeOrigin = this._resolveOrigin();
  }

  _normalizeOriginCandidate(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().replace(/\/+$/, "");
    return /^https?:\/\/[^\s/]+$/i.test(trimmed) || /^https?:\/\/[^\s/]+\//i.test(trimmed)
      ? trimmed.replace(/^(https?:\/\/[^/]+).*$/i, "$1")
      : "";
  }

  _resolveOrigin() {
    const custom = this._normalizeOriginCandidate(this.loadSetting("baseUrl"));
    if (custom) {
      this._activeOrigin = custom;
      return custom;
    }
    const mirror = this._normalizeOriginCandidate(this.loadSetting("mirror"));
    if (mirror) {
      this._activeOrigin = mirror;
      return mirror;
    }
    this._activeOrigin = this._defaultOrigin;
    return this._defaultOrigin;
  }

  _isStrictPageCountEnabled() {
    const raw = this.loadSetting("strictPageCount");
    if (raw === false || raw === "false" || raw === "0") return false;
    return true;
  }

  _extractHost(rawUrl) {
    const m = /^https?:\/\/([^/:?#]+)/i.exec(String(rawUrl || "").trim());
    return m ? m[1].toLowerCase() : "";
  }

  _isAllowedHost(host) {
    const h = String(host || "").toLowerCase().replace(/\.+$/, "");
    if (!h) return false;
    const activeHost = this._extractHost(this._resolveOrigin());
    const allowed = this.capabilities.matchDomainHints.slice();
    if (activeHost && allowed.indexOf(activeHost) < 0) allowed.push(activeHost);
    for (let i = 0; i < allowed.length; i++) {
      const domain = String(allowed[i] || "").toLowerCase().replace(/^\.+/, "");
      if (!domain) continue;
      if (h === domain || h.endsWith("." + domain)) return true;
    }
    return false;
  }

  _cacheGet(map, key, ttlMs) {
    const hit = map.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at >= ttlMs) {
      map.delete(key);
      return null;
    }
    map.delete(key);
    map.set(key, hit);
    return hit.value;
  }

  _cachePut(map, key, value, maxSize) {
    if (map.has(key)) map.delete(key);
    map.set(key, { at: Date.now(), value: value });
    while (map.size > maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  _normalizeCover(url, origin) {
    const u = String(url || "").trim();
    if (!u) return "";
    if (u.indexOf("//") === 0) return "https:" + u;
    if (u.indexOf("/") === 0) return (origin || this._activeOrigin) + u;
    return u;
  }

  _mapComicList(rawItems, origin) {
    if (!Array.isArray(rawItems)) return [];
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (!it) continue;
      const id = String(it.sourceId || it.id || "").trim();
      if (!id || seen[id]) continue;
      seen[id] = 1;
      const title = String(it.title || id).trim();
      const cover = this._normalizeCover(it.coverUrl || it.cover, origin);
      const subTitle = String(it.subTitle || it.author || "").trim();
      const description = String(it.description || "").trim();
      out.push(new Comic({
        id: id,
        title: title,
        cover: cover,
        subTitle: subTitle,
        description: description,
      }));
    }
    return out;
  }

  async _handleBlockedSignal(blocked) {
    if (!blocked || typeof blocked !== "string") return;
    const raw = blocked.trim().toLowerCase();
    if (raw === "long") {
      await Guard.report("long", 3600);
      throw new Error("拷贝漫画提示当前网络/账号受限（需等待约 1 小时或切换干净网络），已自动暂停请求");
    }
    if (raw.indexOf("short:") === 0) {
      const sec = Math.max(10, Math.min(600, Number(raw.slice(6)) || 60));
      await Guard.report("short", sec);
      throw new Error("拷贝漫画触发频率限制（约 " + sec + " 秒后恢复），已自动冷却");
    }
    await Guard.report("short", 60);
    throw new Error("拷贝漫画触发访问限制，已自动冷却，请稍后再试");
  }

  _blockHelperJs() {
    return `
      function gaCopyBlocked() {
        try {
          var t = (document.body && document.body.innerText || "").slice(0, 4000);
          if (!t) return null;
          if (
            t.indexOf("破解版") >= 0 ||
            t.indexOf("破解版本") >= 0 ||
            t.indexOf("限制會自動解除") >= 0 ||
            t.indexOf("限制会自动解除") >= 0 ||
            t.indexOf("等待1小時") >= 0 ||
            t.indexOf("等待1小时") >= 0
          ) {
            return "long";
          }
          var m = /Expected available in\\s+(\\d+)/i.exec(t);
          if (m) return "short:" + m[1];
        } catch (e) {}
        return null;
      }
    `;
  }

  _cardHelpersJs() {
    return `
      function gaTextOf(el) {
        return el ? (el.textContent || "").replace(/\\s+/g, " ").trim() : "";
      }
      function gaTitleOf(a) {
        var t = (a.getAttribute("title") || "").trim();
        if (t) return t;
        var img = a.querySelector("img");
        if (img) {
          var alt = (img.getAttribute("alt") || "").trim();
          if (alt) return alt;
        }
        var p = a.parentElement;
        for (var d = 0; d < 3 && p; d++, p = p.parentElement) {
          var h = p.querySelector("h1,h2,h3,h4,h5,h6,[class*=title],[class*=name],p.twoLines,p.oneLine");
          var ht = gaTextOf(h);
          if (ht && ht.length <= 64) return ht;
          var pt = gaTextOf(p);
          if (pt && pt.length <= 40) return pt;
        }
        return "";
      }
      function gaPickImgUrl(img) {
        if (!img) return "";
        var attrs = ["data-src", "data-original", "src"];
        var fallback = "";
        for (var k = 0; k < attrs.length; k++) {
          var v = (img.getAttribute(attrs[k]) || "").trim();
          if (!v || /^(?:data|blob|javascript):/i.test(v)) continue;
          if (!fallback) fallback = v;
          if (v.indexOf("/static/") < 0) return v;
        }
        return fallback;
      }
      function gaExtractCards(root, maxCount) {
        var out = [];
        var seen = Object.create(null);
        var as = (root || document).querySelectorAll('a[href*="/comic/"]');
        var limit = maxCount || 80;
        for (var i = 0; i < as.length && out.length < limit; i++) {
          var a = as[i];
          var href = a.getAttribute("href") || "";
          if (href.indexOf("/chapter/") >= 0) continue;
          var m = /\\/comic\\/([^\\/?#]+)/.exec(href);
          if (!m) continue;
          var pw = m[1];
          try { pw = decodeURIComponent(m[1]); } catch (_de) {}
          if (!pw || seen[pw]) continue;
          var title = gaTitleOf(a);
          var host = a.closest(".exemptComicItem,.ranking-all-box,.rankList-item,.comicList-item,li,.col-auto,.col-3,.col-4") || a.parentElement;
          var cover = gaPickImgUrl(a.querySelector("img"));
          if (!cover && host) cover = gaPickImgUrl(host.querySelector("img"));
          if (!title && !cover) continue;
          var author = "";
          if (host) {
            var ae = host.querySelector('a[href*="/author/"],[class*=author]');
            if (ae) author = gaTextOf(ae).slice(0, 48);
          }
          seen[pw] = 1;
          out.push({
            sourceId: pw,
            title: title || pw,
            coverUrl: cover || "",
            subTitle: author,
          });
        }
        return out;
      }
      function gaHasNextPage() {
        var pageAll = document.querySelector("ul.page-all");
        if (pageAll) {
          var activeItem = pageAll.querySelector("li.page-all-item.active");
          if (activeItem) {
            var nextEl = activeItem.nextElementSibling;
            while (nextEl) {
              if ((nextEl.className || "").indexOf("page-all-item") >= 0) return true;
              nextEl = nextEl.nextElementSibling;
            }
          }
          var nextLi = pageAll.querySelector("li.next");
          if (nextLi && !/disabled/i.test(nextLi.className || "")) {
            var nextA = nextLi.querySelector("a");
            var href = nextA ? (nextA.getAttribute("href") || "") : "";
            var offM = /[?&]offset=(\d+)/.exec(href);
            if (offM) {
              var curM = /[?&]offset=(\d+)/.exec(location.search || "");
              var curOff = curM ? parseInt(curM[1], 10) : 0;
              if (parseInt(offM[1], 10) > curOff) return true;
            } else if (nextA && activeItem) {
              var allItems = pageAll.querySelectorAll("li.page-all-item");
              if (allItems.length > 0 && allItems[allItems.length - 1] !== activeItem) return true;
            }
          }
          return false;
        }
        var links = document.querySelectorAll('a[rel="next"],.page-item:not(.disabled) a,.pagination a');
        for (var i = 0; i < links.length; i++) {
          var txt = gaTextOf(links[i]).toLowerCase();
          if (links[i].getAttribute("rel") === "next" || txt === "下一页" || txt === "下一頁" || txt === "next" || txt === "›" || txt === ">") {
            var li = links[i].closest(".page-item,li");
            if (li && /disabled/i.test(li.className || "")) continue;
            return true;
          }
        }
        return false;
      }
    `;
  }

  _isNavButtonName(name) {
    const t = String(name || "").trim();
    if (!t) return true;
    if (t.indexOf("開始閱讀") >= 0 || t.indexOf("开始阅读") >= 0) return true;
    return /^(開始|开始)?\s*(閱讀|阅读|继续阅读|繼續閱讀)$/.test(t);
  }

  _chapterKindOf(name) {
    const s = String(name || "").trim().toLowerCase();
    if (!s) return "unknown";
    if (/(番外|特別篇|特别篇|特典|extra|special|omake|bonus)/.test(s)) return "extra";
    if (/(单行本|單行本|第?\s*[0-9一二三四五六七八九十百千万〇零.]+\s*(卷|冊|册)|^vol\.?\s*[0-9]+|\bvolume\s*[0-9]+)/i.test(s)) {
      return "volume";
    }
    if (/(第?\s*[0-9一二三四五六七八九十百千万〇零.]+\s*(话|話|回|章|ch)|^[0-9]+(?:\.[0-9]+)?$|\bch(?:apter)?\.?\s*[0-9]+)/i.test(s)) {
      return "chapter";
    }
    return "unknown";
  }

  _inferGroupKind(groupHint) {
    const raw = String(groupHint || "").trim().toLowerCase();
    if (!raw) return "unknown";
    if (raw.indexOf("extra") >= 0 || raw.indexOf("special") >= 0 || raw.indexOf("番外") >= 0 ||
        raw.indexOf("特別篇") >= 0 || raw.indexOf("特别篇") >= 0 || raw.indexOf("特典") >= 0) {
      return "extra";
    }
    if (raw.indexOf("volume") >= 0 || raw.indexOf("tankobon") >= 0 || raw.indexOf("单行本") >= 0 ||
        raw.indexOf("單行本") >= 0 || raw.indexOf("book") >= 0) {
      return "volume";
    }
    if (raw.indexOf("chapter") >= 0 || raw.indexOf("话") >= 0 || raw.indexOf("話") >= 0 || raw.indexOf("连载") >= 0) {
      return "chapter";
    }
    return "unknown";
  }

  _parseChineseNumber(raw) {
    const digits = { "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "兩": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
    const units = { "十": 10, "百": 100, "千": 1000 };
    let total = 0;
    let section = 0;
    let number = 0;
    let matched = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw.charAt(i);
      if (Object.prototype.hasOwnProperty.call(digits, ch)) {
        number = number * 10 + digits[ch];
        matched = true;
      } else if (Object.prototype.hasOwnProperty.call(units, ch)) {
        section += (number === 0 ? 1 : number) * units[ch];
        number = 0;
        matched = true;
      } else if (ch === "万" || ch === "萬") {
        total += (section + number) * 10000;
        section = 0;
        number = 0;
        matched = true;
      }
    }
    return matched ? total + section + number : null;
  }

  _copyNumberOf(name) {
    const s = String(name || "").trim();
    if (!s) return null;
    const arabic = /([0-9]+(?:\.[0-9]+)?)/.exec(s);
    if (arabic) {
      const n = Number(arabic[1]);
      if (isFinite(n)) return n;
    }
    const cn = /([零〇一二两兩三四五六七八九十百千万萬]+)/.exec(s);
    if (cn) return this._parseChineseNumber(cn[1]);
    return null;
  }

  _kindSortRank(kind) {
    if (kind === "volume") return 0;
    if (kind === "chapter") return 1;
    if (kind === "unknown") return 2;
    if (kind === "extra") return 3;
    return 2;
  }

  _resolveChapterKind(name, groupKind) {
    const byName = this._chapterKindOf(name);
    if (groupKind === "unknown") return byName;
    if (groupKind === "extra" || groupKind === "volume") return groupKind;
    if (byName === "unknown") return groupKind;
    return byName;
  }

  _mergeAndOrderChapters(list) {
    if (!Array.isArray(list) || list.length === 0) {
      return { chapters: [], navOnlyCount: 0 };
    }
    const grouped = new Map();
    let navOnlyCount = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || !item.id) continue;
      const cid = String(item.id).trim();
      if (!cid) continue;
      const name = String(item.name || "").trim();
      const group = String(item.group || "").trim();
      if (!grouped.has(cid)) {
        grouped.set(cid, { order: i, pairs: [] });
      }
      grouped.get(cid).pairs.push({ name: name, group: group });
    }

    const realItems = [];
    grouped.forEach((entry, cid) => {
      const realPair = entry.pairs.find((p) => p.name && !this._isNavButtonName(p.name));
      if (!realPair) {
        navOnlyCount += 1;
        return;
      }
      let groupKind = "unknown";
      for (let i = 0; i < entry.pairs.length; i++) {
        const k = this._inferGroupKind(entry.pairs[i].group);
        if (k !== "unknown") {
          groupKind = k;
          break;
        }
      }
      const usableGroupKind = this._inferGroupKind(realPair.group) !== "unknown"
        ? this._inferGroupKind(realPair.group)
        : groupKind;
      const kind = this._resolveChapterKind(realPair.name, usableGroupKind);
      const groupLabel = usableGroupKind === "volume"
        ? "单行本"
        : (usableGroupKind === "extra"
            ? "番外"
            : (usableGroupKind === "chapter" ? "连载" : realPair.group));
      realItems.push({
        id: cid,
        name: realPair.name,
        group: groupLabel,
        _kind: kind,
        _num: this._copyNumberOf(realPair.name),
        _orig: entry.order,
      });
    });

    realItems.sort((a, b) => {
      const rankDiff = this._kindSortRank(a._kind) - this._kindSortRank(b._kind);
      if (rankDiff !== 0) return rankDiff;
      const na = a._num !== null ? a._num : Number.POSITIVE_INFINITY;
      const nb = b._num !== null ? b._num : Number.POSITIVE_INFINITY;
      if (na !== nb) return na - nb;
      return a._orig - b._orig;
    });

    return {
      chapters: realItems.map((it) => ({ id: it.id, name: it.name, group: it.group })),
      navOnlyCount: navOnlyCount,
    };
  }

  _extractDecryptedUrls(data) {
    const out = [];
    const seen = Object.create(null);
    const badSuffix = /\.(?:js|mjs|cjs|css|html?|json|xml|svg|ico)(?:[?#]|$)/i;
    const imgExt = /\.(?:jpe?g|png|webp|avif|jxl|gif|bmp)(?:[?#]|$)/i;
    const nonImgPagePath = /^https?:\/\/[^/]+\/(?:comic|author|search|rank|login|web|person|user|account|comics)(?:\/|[?#]|$)/i;
    const pushUrl = (raw) => {
      let u = String(raw || "").trim();
      if (!u) return;
      if (u.indexOf("//") === 0) u = "https:" + u;
      if (u.indexOf("http://") !== 0 && u.indexOf("https://") !== 0) return;
      if (u.indexOf("/static/") >= 0 || u.indexOf("/ads/") >= 0) return;
      if (badSuffix.test(u)) return;
      if (!imgExt.test(u) && nonImgPagePath.test(u)) return;
      if (!imgExt.test(u) && this._isAllowedHost(this._extractHost(u))) return;
      if (!seen[u]) {
        seen[u] = 1;
        out.push(u);
      }
    };
    const walk = (node, depth) => {
      if (node == null || depth > 16) return;
      if (typeof node === "string") {
        pushUrl(node);
        return;
      }
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (typeof node === "object") {
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) walk(node[keys[i]], depth + 1);
      }
    };
    walk(data, 0);
    return out;
  }

  account = {
    loginWithWebview: {
      url: "/login",
      checkStatus: async (url) => {
        const curUrl = String(url || "").trim();
        const host = this._extractHost(curUrl);
        if (!this._isAllowedHost(host)) return false;
        const lowerPath = curUrl.replace(/^https?:\/\/[^/]+/i, "").toLowerCase();
        if (lowerPath.indexOf("/login") === 0 || lowerPath.indexOf("/web/login") === 0) {
          return false;
        }
        if ((lowerPath.indexOf("/person") === 0 || lowerPath.indexOf("/user") === 0 || lowerPath.indexOf("/account") === 0) &&
            lowerPath.indexOf("/login") < 0) {
          return true;
        }
        try {
          const hostForCookies = this._extractHost(this._resolveOrigin());
          const cookies = hostForCookies ? await Browser.getCookies(hostForCookies) : null;
          if (cookies && typeof cookies === "object") {
            const keys = Object.keys(cookies);
            for (let i = 0; i < keys.length; i++) {
              const k = keys[i].toLowerCase();
              const v = String(cookies[keys[i]] || "").trim();
              if (v && CopyMangaSource._AUTH_COOKIE_KEYS.has(k)) {
                return true;
              }
            }
          }
        } catch (_) {}
        return false;
      },
      onLoginSuccess: async () => {
        this._detailCache.clear();
        this.saveData("logged_at", Date.now());
      },
    },
    logout: async () => {
      this._detailCache.clear();
      this.deleteData("logged_at");
    },
  };

  discover = {
    tabs: [
      {
        id: "home",
        title: "首页精选",
        subtitle: "来自站点首页的热门与最新分区",
        supportsPagination: false,
        load: async () => {
          const origin = this._resolveOrigin();
          const cacheKey = "home|" + origin;
          const cached = this._cacheGet(this._discoverCache, cacheKey, 15 * 60 * 1000);
          if (cached) return cached;

          const expr = `
            (function() {
              ${this._blockHelperJs()}
              ${this._cardHelpersJs()}
              var sections = [];
              var headings = document.querySelectorAll("h2,h3,h4,.index-title,.comic-title,.home-title");
              var seenTitle = {};
              for (var i = 0; i < headings.length && sections.length < 8; i++) {
                var h = headings[i];
                var title = gaTextOf(h).replace(/更多.*$/, "").trim();
                if (!title || title.length > 24 || seenTitle[title]) continue;
                var box = h.parentElement;
                var items = [];
                for (var d = 0; d < 4 && box; d++, box = box.parentElement) {
                  items = gaExtractCards(box, 18);
                  if (items.length >= 3) break;
                }
                if (items.length < 3) continue;
                seenTitle[title] = 1;
                sections.push({ title: title, items: items });
              }
              if (sections.length === 0) {
                var all = gaExtractCards(document, 36);
                if (all.length === 0) {
                  var blk = gaCopyBlocked();
                  if (blk) return { blocked: blk };
                  if (window.__gaHomeHref !== location.href) {
                    window.__gaHomeHref = location.href;
                    window.__gaHomeEmpty = 0;
                  }
                  window.__gaHomeEmpty = (window.__gaHomeEmpty || 0) + 1;
                  if (window.__gaHomeEmpty <= 8) return null;
                } else {
                  window.__gaHomeEmpty = 0;
                  sections.push({ title: "热门推荐", items: all.slice(0, 12) });
                  if (all.length > 12) {
                    sections.push({ title: "更多作品", items: all.slice(12, 30) });
                  }
                }
              }
              return { sections: sections };
            })()
          `;

          const probed = await Browser.eval(origin + "/", expr, {
            timeoutMs: 35000,
            settleMs: 1400,
            stableRoundsRequired: 2,
            evaluateOnce: false,
          });
          if (probed && probed.blocked) await this._handleBlockedSignal(probed.blocked);

          const rawSections = probed && Array.isArray(probed.sections) ? probed.sections : [];
          const sections = rawSections
            .map((sec, idx) => ({
              id: "home_" + idx,
              title: String(sec.title || ("推荐 " + (idx + 1))).trim(),
              layout: idx === 0 ? "featured" : "row",
              comics: this._mapComicList(sec.items, origin).slice(0, idx === 0 ? 8 : 18),
            }))
            .filter((sec) => sec.comics.length > 0);

          const res = { sections: sections, hasMore: false, maxPage: 1 };
          if (sections.length > 0) this._cachePut(this._discoverCache, cacheKey, res, 16);
          return res;
        },
      },
      {
        id: "library",
        title: "分类浏览",
        subtitle: "按排序、地区、状态与题材浏览作品",
        supportsPagination: true,
        filters: [
          {
            key: "ordering",
            label: "排序",
            default: "-popular",
            options: [
              { value: "-popular", label: "人气最高" },
              { value: "-datetime_updated", label: "最近更新" },
              { value: "popular", label: "人气升序" },
              { value: "datetime_updated", label: "更新升序" },
            ],
          },
          {
            key: "region",
            label: "地区",
            default: "",
            options: [
              { value: "", label: "全部" },
              { value: "0", label: "日漫" },
              { value: "1", label: "韩漫" },
              { value: "2", label: "美漫" },
            ],
          },
          {
            key: "status",
            label: "状态",
            default: "",
            options: [
              { value: "", label: "全部" },
              { value: "0", label: "连载中" },
              { value: "1", label: "已完结" },
              { value: "2", label: "短篇" },
            ],
          },
          {
            key: "theme",
            label: "题材",
            default: "",
            options: CopyMangaSource._THEMES,
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const f = filters && typeof filters === "object" ? filters : {};
          const ordering = String(f.ordering || "-popular").trim();
          const region = /^(0|1|2)$/.test(String(f.region || "").trim()) ? String(f.region).trim() : "";
          const status = /^(0|1|2)$/.test(String(f.status || "").trim()) ? String(f.status).trim() : "";
          const theme = String(f.theme || "").trim();
          const origin = this._resolveOrigin();
          const offset = (p - 1) * 50;
          const query = [];
          if (ordering) query.push("ordering=" + encodeURIComponent(ordering));
          if (region) query.push("region=" + encodeURIComponent(region));
          if (status) query.push("status=" + encodeURIComponent(status));
          if (theme) query.push("theme=" + encodeURIComponent(theme));
          if (offset > 0) query.push("offset=" + offset);
          query.push("limit=50");
          const targetUrl = origin + "/comics" + (query.length > 0 ? "?" + query.join("&") : "");
          const cacheKey = "lib|" + targetUrl;
          const cached = this._cacheGet(this._discoverCache, cacheKey, 10 * 60 * 1000);
          if (cached) return cached;

          const expr = `
            (function() {
              ${this._blockHelperJs()}
              ${this._cardHelpersJs()}
              var box = document.querySelector(".exemptComic-box");
              var items = box ? gaExtractCards(box, 60) : [];
              if (items.length === 0) {
                var blk = gaCopyBlocked();
                if (blk) return { blocked: blk };
                if (window.__gaLibHref !== location.href) {
                  window.__gaLibHref = location.href;
                  window.__gaLibEmpty = 0;
                }
                window.__gaLibEmpty = (window.__gaLibEmpty || 0) + 1;
                if (window.__gaLibEmpty <= 10) return null;
              } else {
                window.__gaLibEmpty = 0;
              }
              return { items: items, hasNext: gaHasNextPage() };
            })()
          `;

          const probed = await Browser.eval(targetUrl, expr, {
            timeoutMs: 30000,
            settleMs: 400,
            stableRoundsRequired: 1,
            evaluateOnce: false,
          });
          if (probed && probed.blocked) await this._handleBlockedSignal(probed.blocked);

          const comics = this._mapComicList(probed && probed.items, origin);
          const hasMore = Boolean(probed && probed.hasNext && comics.length > 0);
          const res = { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
          if (comics.length > 0) this._cachePut(this._discoverCache, cacheKey, res, 24);
          return res;
        },
      },
      {
        id: "rank",
        title: "排行榜",
        subtitle: "查看站点热度排行",
        supportsPagination: false,
        filters: [
          {
            key: "audience",
            label: "频道",
            default: "male",
            options: [
              { value: "male", label: "男频" },
              { value: "female", label: "女频" },
            ],
          },
          {
            key: "period",
            label: "周期",
            default: "day",
            options: [
              { value: "day", label: "日榜" },
              { value: "week", label: "周榜" },
              { value: "month", label: "月榜" },
              { value: "total", label: "总榜" },
            ],
          },
        ],
        load: async (_page, filters) => {
          const f = filters && typeof filters === "object" ? filters : {};
          const rawAud = String(f.audience || "male").trim();
          const rawPer = String(f.period || "day").trim();
          const audience = rawAud === "female" ? "female" : "male";
          const period = /^(day|week|month|total)$/.test(rawPer) ? rawPer : "day";
          const origin = this._resolveOrigin();
          const targetUrl = origin + "/rank?type=" + encodeURIComponent(audience) + "&table=" + encodeURIComponent(period);
          const cacheKey = "rank|" + targetUrl;
          const cached = this._cacheGet(this._discoverCache, cacheKey, 15 * 60 * 1000);
          if (cached) return cached;

          const expr = `
            (function() {
              ${this._blockHelperJs()}
              ${this._cardHelpersJs()}
              var listRoot = document.querySelector("ul.ranking-all");
              var cards = listRoot ? listRoot.querySelectorAll("li") : [];
              var items = [];
              var seen = Object.create(null);
              for (var i = 0; i < cards.length && items.length < 50; i++) {
                var li = cards[i];
                var box = li.querySelector(".ranking-all-box") || li;
                var link = box.querySelector('a[href*="/comic/"]');
                if (!link) continue;
                var href = link.getAttribute("href") || "";
                if (href.indexOf("/chapter/") >= 0) continue;
                var m = /\\/comic\\/([^\\/?#]+)/.exec(href);
                if (!m) continue;
                var pw = m[1];
                try { pw = decodeURIComponent(m[1]); } catch (_de) {}
                if (!pw || seen[pw]) continue;
                var titleEl = box.querySelector("p.threeLines,p.twoLines,p.oneLine");
                var title = titleEl ? (titleEl.getAttribute("title") || gaTextOf(titleEl)).trim() : gaTitleOf(link);
                var cover = gaPickImgUrl(box.querySelector("img"));
                if (!title && !cover) continue;
                var ae = box.querySelector('a[href*="/author/"]');
                var author = ae ? gaTextOf(ae).slice(0, 48) : "";
                seen[pw] = 1;
                items.push({
                  sourceId: pw,
                  title: title || pw,
                  coverUrl: cover || "",
                  subTitle: author,
                });
              }
              if (items.length === 0) {
                var blk = gaCopyBlocked();
                if (blk) return { blocked: blk };
                if (window.__gaRankHref !== location.href) {
                  window.__gaRankHref = location.href;
                  window.__gaRankEmpty = 0;
                }
                window.__gaRankEmpty = (window.__gaRankEmpty || 0) + 1;
                if (window.__gaRankEmpty <= 8) return null;
              } else {
                window.__gaRankEmpty = 0;
              }
              return { items: items };
            })()
          `;

          const probed = await Browser.eval(targetUrl, expr, {
            timeoutMs: 30000,
            settleMs: 350,
            stableRoundsRequired: 1,
            evaluateOnce: false,
          });
          if (probed && probed.blocked) await this._handleBlockedSignal(probed.blocked);

          const comics = this._mapComicList(probed && probed.items, origin);
          const res = { comics: comics, hasMore: false, maxPage: 1 };
          if (comics.length > 0) this._cachePut(this._discoverCache, cacheKey, res, 16);
          return res;
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || "").trim();
      if (!kw) return { comics: [], maxPage: 1 };
      const p = Math.max(1, Number(page || 1));
      const origin = this._resolveOrigin();
      const cacheKey = origin + "|" + p + "|" + kw;
      const cached = this._cacheGet(this._searchCache, cacheKey, 5 * 60 * 1000);
      if (cached) return cached;

      const targetUrl = origin + "/search?q=" + encodeURIComponent(kw) + (p > 1 ? "&page=" + p : "");
      const expr = `
        (function() {
          ${this._blockHelperJs()}
          ${this._cardHelpersJs()}
          var out = gaExtractCards(document, 60);
          if (out.length === 0) {
            var b = gaCopyBlocked();
            if (b) return { blocked: b };
            if (window.__gaSearchHref !== location.href) {
              window.__gaSearchHref = location.href;
              window.__gaSearchEmpty = 0;
            }
            window.__gaSearchEmpty = (window.__gaSearchEmpty || 0) + 1;
            if (window.__gaSearchEmpty <= 8) return null;
          } else {
            window.__gaSearchEmpty = 0;
          }
          return { items: out, hasNext: gaHasNextPage() };
        })()
      `;

      const probed = await Browser.eval(targetUrl, expr, {
        timeoutMs: 35000,
        settleMs: 1200,
        stableRoundsRequired: 3,
        evaluateOnce: false,
      });
      if (probed && probed.blocked) await this._handleBlockedSignal(probed.blocked);

      const comics = this._mapComicList(probed && probed.items, origin);
      const hasMore = Boolean(probed && probed.hasNext && comics.length > 0);
      const result = { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
      if (comics.length > 0) this._cachePut(this._searchCache, cacheKey, result, 24);
      return result;
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const pathWord = String(id || "").trim();
      if (!pathWord) throw new Error("缺少漫画 path_word");
      const origin = this._resolveOrigin();
      const cacheKey = origin + "|" + pathWord;
      if (!forceRefresh) {
        const cached = this._cacheGet(this._detailCache, cacheKey, 5 * 60 * 1000);
        if (cached) return cached;
      }

      const pageUrl = origin + "/comic/" + encodeURIComponent(pathWord);
      const expr = `
        (function() {
          ${this._blockHelperJs()}
          ${this._cardHelpersJs()}
          try { window.scrollTo(0, document.body.scrollHeight); } catch (e) {}
          try {
            var cand = document.querySelectorAll("a,button,span,div");
            for (var ci = 0; ci < cand.length && ci < 400; ci++) {
              var ct = (cand[ci].textContent || "").trim();
              if (ct.length <= 8 && (ct === "全部章节" || ct === "展开全部" || ct === "查看全部" || ct === "全部話" || ct === "全部话")) {
                cand[ci].click();
                break;
              }
            }
          } catch (e) {}
          var title = "";
          var h = document.querySelector("h6[title]");
          if (h) title = (h.getAttribute("title") || gaTextOf(h)).trim();
          if (!title) {
            var og = document.querySelector('meta[property="og:title"]');
            if (og) title = (og.getAttribute("content") || "").trim();
          }
          var cover = "";
          var imgs = document.querySelectorAll("img");
          for (var i = 0; i < imgs.length; i++) {
            var s = imgs[i].getAttribute("data-src") || imgs[i].getAttribute("src") || "";
            if (!s || s.indexOf("/static/") >= 0 || s.indexOf("data:") === 0) continue;
            cover = s;
            break;
          }
          var author = "";
          var ae = document.querySelector('a[href*="/author/"],[class*=author] a');
          if (ae) author = gaTextOf(ae);
          var descEl = document.querySelector(".comicParticulars-synopsis p.intro,.intro");
          var description = descEl ? gaTextOf(descEl) : "";
          var tags = [];
          var tagEls = document.querySelectorAll(".comicParticulars-tag a");
          for (var ti0 = 0; ti0 < tagEls.length; ti0++) {
            var tg = gaTextOf(tagEls[ti0]).replace(/^#/, "").trim();
            if (tg && tags.indexOf(tg) < 0) tags.push(tg);
          }
          var status = "";
          var stEls = document.querySelectorAll(".comicParticulars-right-txt");
          for (var si = 0; si < stEls.length; si++) {
            var st = gaTextOf(stEls[si]);
            if (st === "连载中" || st === "已完结" || st === "連載中" || st === "已完結") {
              status = st;
              break;
            }
          }
          var tabLabels = {};
          try {
            var tabs = document.querySelectorAll('[data-bs-target],[href^="#"],[aria-controls],.nav-tabs a,.nav-tabs button');
            for (var ti = 0; ti < tabs.length; ti++) {
              var target = tabs[ti].getAttribute("data-bs-target") || tabs[ti].getAttribute("aria-controls") || tabs[ti].getAttribute("href") || "";
              if (target.indexOf("#") === 0) target = target.substring(1);
              var lbl = gaTextOf(tabs[ti]);
              if (target && lbl) tabLabels[target] = lbl;
            }
          } catch (e) {}
          function groupHintOf(el) {
            try {
              var p = el.parentElement;
              for (var d = 0; d < 8 && p; d++, p = p.parentElement) {
                var cls = (p.className && typeof p.className === "string") ? p.className : "";
                var pid = p.getAttribute("id") || "";
                if (pid && tabLabels[pid]) return tabLabels[pid];
                if (cls.indexOf("tab-pane") >= 0 || /volume|tankobon|extra|default/i.test(pid)) {
                  if (pid) return pid;
                }
              }
            } catch (e) {}
            return "";
          }
          var out = [];
          var as = document.querySelectorAll('a[href*="/chapter/"]');
          for (var j = 0; j < as.length; j++) {
            var href = as[j].getAttribute("href") || "";
            var m = /\\/chapter\\/([0-9a-zA-Z-]+)/.exec(href);
            if (!m) continue;
            var name = (as[j].getAttribute("title") || gaTextOf(as[j]) || "").replace(/\\s+/g, " ").trim();
            if (!name) continue;
            out.push({ id: m[1], name: name, group: groupHintOf(as[j]) });
          }
          if (out.length === 0) {
            var b = gaCopyBlocked();
            if (b) return { blocked: b };
            if (window.__gaDetailHref !== location.href) {
              window.__gaDetailHref = location.href;
              window.__gaDetailEmpty = 0;
            }
            window.__gaDetailEmpty = (window.__gaDetailEmpty || 0) + 1;
            if (window.__gaDetailEmpty <= 10) return null;
          } else {
            window.__gaDetailEmpty = 0;
          }
          return {
            title: title,
            cover: cover,
            author: author,
            status: status,
            description: description,
            tags: tags,
            chapters: out,
          };
        })()
      `;

      const probed = await Browser.eval(pageUrl, expr, {
        timeoutMs: 35000,
        settleMs: 2500,
        stableRoundsRequired: 2,
        evaluateOnce: false,
      });
      if (probed && probed.blocked) await this._handleBlockedSignal(probed.blocked);

      const merged = this._mergeAndOrderChapters(probed && probed.chapters);
      if (merged.chapters.length === 0 && merged.navOnlyCount > 0) {
        throw new Error("未读取到真实章节目录（仅看到「开始阅读」入口），请在插件设置中登录账号后刷新重试");
      }

      const details = new ComicDetails({
        id: pathWord,
        title: (probed && probed.title) ? String(probed.title).trim() : pathWord,
        cover: this._normalizeCover(probed && probed.cover, origin),
        author: (probed && probed.author) ? String(probed.author).trim() : "",
        status: (probed && probed.status) ? String(probed.status).trim() : "",
        description: (probed && probed.description) ? String(probed.description).trim() : "",
        tags: (probed && Array.isArray(probed.tags)) ? probed.tags : [],
        chapters: merged.chapters,
      });

      if (merged.chapters.length > 0) {
        this._cachePut(this._detailCache, cacheKey, details, 40);
      }
      return details;
    },

    loadEp: async (comicId, epId) => {
      const pathWord = String(comicId || "").trim();
      const chapterUuid = String(epId || "").trim();
      if (!pathWord || !chapterUuid) throw new Error("缺少漫画或章节标识");

      const origin = this._resolveOrigin();
      const chapterUrl = origin + "/comic/" + encodeURIComponent(pathWord) + "/chapter/" + encodeURIComponent(chapterUuid);
      const customKeyRaw = this.loadSetting("aesKey");
      const customKey = (typeof customKeyRaw === "string" && (customKeyRaw.trim().length === 16 || customKeyRaw.trim().length === 24 || customKeyRaw.trim().length === 32))
        ? customKeyRaw.trim()
        : "";
      const strictCount = this._isStrictPageCountEnabled();

      // 阶段 1：页面内 Web Crypto 直接解密全局 contentKey（单次加载、无需滚动）
      const decryptExpr = `
        (async function() {
          ${this._blockHelperJs()}
          var enc = new TextEncoder();
          var customKey = ${JSON.stringify(customKey)};
          function pushUnique(arr, name, value) {
            for (var i = 0; i < arr.length; i++) {
              if (arr[i].value === value) return;
            }
            arr.push({ name: name, value: value });
          }
          for (var attempt = 0; attempt < 12; attempt++) {
            var blk = gaCopyBlocked();
            if (blk) return { ok: false, blocked: blk };
            var names = Object.getOwnPropertyNames(window);
            var cks = [];
            var keys = [];
            if (customKey) pushUnique(keys, "customKey", customKey);
            var dataEl = document.querySelector(".imageData[contentkey],.disData[contentkey]");
            if (dataEl) {
              var attrCk = (dataEl.getAttribute("contentkey") || "").trim();
              if (attrCk.length >= 48) pushUnique(cks, "dom:contentkey", attrCk);
            }
            var scan = Math.min(names.length, 1500);
            for (var i = 0; i < scan && cks.length < 6; i++) {
              var v;
              try { v = window[names[i]]; } catch (e) { continue; }
              if (typeof v !== "string" || v.length < 100) continue;
              if (/^[0-9a-zA-Z]{16}[0-9a-fA-F]{32,}$/.test(v)) pushUnique(cks, names[i], v);
            }
            for (var j = 0; j < scan && keys.length < 12; j++) {
              var v2;
              try { v2 = window[names[j]]; } catch (e) { continue; }
              if (typeof v2 !== "string") continue;
              if (v2.length === 16 || v2.length === 24 || v2.length === 32) pushUnique(keys, names[j], v2);
            }
            for (var a = 0; a < cks.length; a++) {
              var ck = cks[a].value;
              var ivPart = ck.substring(0, 16);
              var hexPart = ck.substring(16);
              if (hexPart.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hexPart)) continue;
              var bytes;
              try {
                bytes = new Uint8Array(hexPart.match(/../g).map(function(h) { return parseInt(h, 16); }));
              } catch (e) { continue; }
              for (var b = 0; b < keys.length; b++) {
                try {
                  var key = await crypto.subtle.importKey("raw", enc.encode(keys[b].value), { name: "AES-CBC" }, false, ["decrypt"]);
                  var plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv: enc.encode(ivPart) }, key, bytes);
                  var obj = JSON.parse(new TextDecoder().decode(plain));
                  return { ok: true, data: obj };
                } catch (e) {}
              }
            }
            if (attempt < 11) await new Promise(function(r) { setTimeout(r, 250); });
          }
          var bEnd = gaCopyBlocked();
          return bEnd ? { ok: false, blocked: bEnd } : { ok: false };
        })()
      `;

      try {
        const dec = await Browser.eval(chapterUrl, decryptExpr, {
          timeoutMs: 40000,
          evaluateOnce: true,
          settleMs: 1200,
          lane: 1,
        });
        if (dec && dec.blocked) await this._handleBlockedSignal(dec.blocked);
        if (dec && dec.ok && dec.data) {
          const urls = this._extractDecryptedUrls(dec.data);
          if (urls.length > 0) return { images: urls };
        }
      } catch (decErr) {
        const msg = String((decErr && decErr.message) || "");
        if (msg.indexOf("限制") >= 0 || msg.indexOf("受限") >= 0 || msg.indexOf("冷却") >= 0 ||
            msg.indexOf("暂停") >= 0 || msg.indexOf("频繁") >= 0) {
          throw decErr;
        }
      }

      // 阶段 2：复用同一已打开页面（reusePage: true）逐屏滚动抓 DOM
      const pagesDomExpr = `
        (function() {
          ${this._blockHelperJs()}
          function ok(s) {
            if (!s) return false;
            if (/^(?:data|blob|javascript|file):/i.test(s)) return false;
            if (s.indexOf("/static/") >= 0) return false;
            if (s.indexOf("/ads/") >= 0) return false;
            if (s.indexOf("mangafunb.fun/static") >= 0) return false;
            return true;
          }
          function add(out, s) {
            if (!ok(s)) return;
            if (s.indexOf("//") === 0) s = location.protocol + s;
            else if (s.indexOf("/") === 0) s = location.origin + s;
            if (!/^https?:\/\//i.test(s)) return;
            if (out.indexOf(s) < 0) out.push(s);
          }
          var out = [];
          var imgs = document.querySelectorAll("img");
          for (var i = 0; i < imgs.length; i++) {
            var bestSrc =
              imgs[i].getAttribute("data-src") ||
              imgs[i].getAttribute("data-original") ||
              imgs[i].getAttribute("src") ||
              "";
            add(out, bestSrc);
          }
          var ss = document.querySelectorAll("source[srcset],img[srcset]");
          for (var j = 0; j < ss.length; j++) {
            var v = (ss[j].getAttribute("srcset") || "").split(",")[0];
            if (v) add(out, v.trim().split(" ")[0]);
          }
          var bg = document.querySelectorAll('[style*="background-image"]');
          for (var k = 0; k < bg.length && k < 60; k++) {
            var m = /url\\(['"]?([^'")]+)['"]?\\)/.exec(bg[k].getAttribute("style") || "");
            if (m) add(out, m[1]);
          }
          var expectedTotal = 0;
          try {
            var countEl = document.querySelector('.comicCount,span[class*="comicCount"]');
            if (countEl) {
              var countTxt = (countEl.textContent || "").trim();
              var slashMatch = /\\/\\s*([0-9]+)/.exec(countTxt);
              var numMatches = countTxt.match(/[0-9]+/g);
              var rawTotal = slashMatch ? slashMatch[1] : (numMatches && numMatches.length > 0 ? numMatches[numMatches.length - 1] : "");
              var parsed = rawTotal ? parseInt(rawTotal, 10) : 0;
              if (parsed > 0 && parsed < 5000) expectedTotal = parsed;
            }
          } catch (e) {}
          try {
            var vh = window.innerHeight || 800;
            var cur = window.scrollY || window.pageYOffset || 0;
            var max = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0) - vh;
            var stepScreens = expectedTotal > 40 ? 3 : 2;
            var y = cur + vh * stepScreens;
            if (y > max) y = max;
            window.scrollTo(0, y);
            var boxes = document.querySelectorAll("div,section,main,article");
            for (var bi = 0; bi < boxes.length && bi < 200; bi++) {
              var el = boxes[bi];
              if (el.scrollHeight > el.clientHeight + 100 && el.scrollTop + el.clientHeight < el.scrollHeight - 4) {
                el.scrollTop = el.scrollTop + vh * stepScreens;
              }
            }
          } catch (e) {}
          if (out.length === 0) {
            var b = gaCopyBlocked();
            if (b) return { blocked: b };
            if (window.__gaPagesHref !== location.href) {
              window.__gaPagesHref = location.href;
              window.__gaEmptyPoll = 0;
            }
            window.__gaEmptyPoll = (window.__gaEmptyPoll || 0) + 1;
            if (window.__gaEmptyPoll <= 12) return null;
          } else {
            window.__gaEmptyPoll = 0;
          }
          return { urls: out, expectedTotal: expectedTotal };
        })()
      `;

      const domRes = await Browser.eval(chapterUrl, pagesDomExpr, {
        timeoutMs: 60000,
        evaluateOnce: false,
        stableRoundsRequired: 5,
        settleMs: 3000,
        lane: 1,
        reusePage: true,
      });
      if (domRes && domRes.blocked) await this._handleBlockedSignal(domRes.blocked);

      const urls = (domRes && Array.isArray(domRes.urls))
        ? domRes.urls.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u))
        : [];
      const expectedTotal = (domRes && Number(domRes.expectedTotal)) || 0;
      if (urls.length === 0) {
        throw new Error("未获取到本章图片（可点「用浏览器查看」确认页面状态或稍后重试）");
      }
      if (strictCount && expectedTotal > 0 && urls.length < expectedTotal) {
        throw new Error("本章图片未加载完整（已获取 " + urls.length + " / " + expectedTotal + " 页），已拒绝写入缓存，请稍后重试或用浏览器查看");
      }
      return { images: urls };
    },

    onImageLoad: async (url) => {
      const origin = this._resolveOrigin();
      const cfg = {
        url: url,
        headers: {
          "Referer": origin + "/",
          "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      };
      const fallbackOrigin = origin !== "https://www.2026copy.com"
        ? "https://www.2026copy.com"
        : "https://www.mangacopy.com";
      cfg.onLoadFailed = () => new ImageLoadingConfig({
        url: url,
        headers: {
          "Referer": fallbackOrigin + "/",
          "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      });
      return new ImageLoadingConfig(cfg);
    },
  };
}
