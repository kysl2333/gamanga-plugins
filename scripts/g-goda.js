// Goda 漫画（包子系）V2 Gamanga 原生完全版插件
// 设计约束：
// 1. 搜索 / 发现 / 详情 / 章节列表走原生高速 HTTP，仅章节取图调用受控隐藏浏览器让站点自解加密图，
//    读取 #chapcontent img[data-path]/[data-src]（未解密出图时返回 null 继续轮询，绝不把空数组当结果）。
// 2. 换域名重试仅针对连接类失败，且每次重试的 Referer 必须动态跟随当前请求镜像域名，避免外链 403。
// 3. 搜索严格走路径式 /s/{kw}（旧式 ?q= 会被服务端忽略并返回默认列表）。
// 4. 章节 order 偶尔为小数（如 240.1/270.1）：全部章节都有有限数值 order 时按浮点升序，
//    只要有任意章节缺失 order 则整表信任数组原始顺序，绝不混排。
// 5. 不定义 onThumbnailLoad：coverRefererRequired=true 让宿主零开销自动附 Referer，避免封面排队进 JS 引擎。

class GodaSource extends ComicSource {
  name = "G-Goda漫画";
  key = "g-goda";
  version = "2.0.0";
  minAppVersion = "1.0.0";
  url = "https://m.g-mh.org";

  settings = {
    mirror: {
      title: "站点镜像",
      type: "select",
      default: "https://m.g-mh.org",
      options: [
        { value: "https://m.g-mh.org", text: "m.g-mh.org（推荐，跳转更少）" },
        { value: "https://godamh.com", text: "godamh.com（备用）" },
        { value: "https://baozimh.org", text: "baozimh.org（备用）" },
      ],
      description: "若上方填写了自定义主站地址（baseUrl），将优先使用自定义地址。若切换镜像后封面加载失败，请在 baseUrl 中填入同一镜像域名。",
    },
    apiBase: {
      title: "章节 API 地址",
      type: "input",
      default: "https://v2.apikk.top",
      validator: "^https?://[^\\s/]+.*$",
      description: "与站点域名解耦的共用接口地址，仅在官方切换 API 域名时修改。",
    },
    cdnLine1: {
      title: "图床线路 1（默认）",
      type: "input",
      default: "https://c-nd3-1.6wm.top",
      validator: "^https?://[^\\s/]+.*$",
      description: "对应章节 info.images.line 非 2 时的相对路径图床前缀。",
    },
    cdnLine2: {
      title: "图床线路 2（备用）",
      type: "input",
      default: "https://c-nd2-1.6wm.top",
      validator: "^https?://[^\\s/]+.*$",
      description: "对应章节 info.images.line === 2 时的相对路径图床前缀。",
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
        return "已清空 Goda 漫画插件内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: true,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["m.g-mh.org", "g-mh.org", "godamh.com", "baozimh.org", "manhuascans.org"],
    browserAllowedDomains: ["m.g-mh.org", "g-mh.org", "godamh.com", "baozimh.org", "manhuascans.org"],
    mangaUrlTemplate: "/manga/{id}",
    searchUrlTemplate: "/s/{keyword}",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 60 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 10, refillPerSec: 6, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _DEFAULT_MIRRORS = [
    "https://m.g-mh.org",
    "https://godamh.com",
    "https://baozimh.org",
  ];
  static _DEFAULT_API = "https://v2.apikk.top";
  static _DEFAULT_CDN1 = "https://c-nd3-1.6wm.top";
  static _DEFAULT_CDN2 = "https://c-nd2-1.6wm.top";
  static _SEARCH_PAGE_SIZE = 20;

  _discoverCache = new Map();
  _searchCache = new Map();
  _detailCache = new Map();

  _normalizeOrigin(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().replace(/\/+$/, "");
    return /^https?:\/\/[^\s/]+/i.test(trimmed)
      ? trimmed.replace(/^(https?:\/\/[^/]+).*$/i, "$1")
      : "";
  }

  _resolveOrigin() {
    return (
      this._normalizeOrigin(this.loadSetting("baseUrl")) ||
      this._normalizeOrigin(this.loadSetting("mirror")) ||
      GodaSource._DEFAULT_MIRRORS[0]
    );
  }

  _resolveApiBase() {
    return this._normalizeOrigin(this.loadSetting("apiBase")) || GodaSource._DEFAULT_API;
  }

  _resolveCdnHost(line) {
    if (Number(line) === 2) {
      return this._normalizeOrigin(this.loadSetting("cdnLine2")) || GodaSource._DEFAULT_CDN2;
    }
    return this._normalizeOrigin(this.loadSetting("cdnLine1")) || GodaSource._DEFAULT_CDN1;
  }

  _siteBases() {
    const primary = this._resolveOrigin();
    const out = [primary];
    for (const m of GodaSource._DEFAULT_MIRRORS) {
      if (out.indexOf(m) === -1) out.push(m);
    }
    return out;
  }

    _cacheGet(map, key, ttlMs) {
    const entry = map.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > ttlMs) {
      map.delete(key);
      return null;
    }
    map.delete(key);
    map.set(key, entry);
    return entry.value;
  }

  _cacheSet(map, key, value, maxSize) {
    if (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, { ts: Date.now(), value: value });
  }

  _isConnectionError(err) {
    const msg = String((err && err.message) || err || "").toLowerCase();
    return (
      msg.indexOf("timeout") !== -1 ||
      msg.indexOf("timed out") !== -1 ||
      msg.indexOf("connect") !== -1 ||
      msg.indexOf("dns") !== -1 ||
      msg.indexOf("unknownhost") !== -1 ||
      msg.indexOf("unresolved") !== -1 ||
      msg.indexOf("handshake") !== -1 ||
      msg.indexOf("network") !== -1 ||
      msg.indexOf("econn") !== -1
    );
  }

  async _fetchSiteHtml(path) {
    const bases = this._siteBases();
    let lastErr = null;
    for (let i = 0; i < bases.length; i++) {
      const site = bases[i];
      const url = site + path;
      try {
        const res = await Network.get(url, {
          Referer: site + "/",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        });
        const status = Number((res && res.status) || 0);
        if (status >= 200 && status < 300) {
          return { html: String((res && res.body) || ""), origin: site };
        }
        const httpErr = new Error("Goda 请求失败（HTTP " + status + "）：" + path);
        httpErr._httpStatus = status;
        throw httpErr;
      } catch (err) {
        lastErr = err;
        if (err && err._httpStatus) throw err;
        if (!this._isConnectionError(err) || i === bases.length - 1) throw err;
      }
    }
    throw lastErr || new Error("Goda 所有站点镜像均不可达");
  }

  async _fetchApiJson(path) {
    const apiBase = this._resolveApiBase();
    const origin = this._resolveOrigin();
    const res = await Network.get(apiBase + path, {
      Referer: origin + "/",
      Accept: "application/json,text/plain,*/*",
    });
    const status = Number((res && res.status) || 0);
    if (status < 200 || status >= 300) {
      throw new Error("Goda 接口请求失败（HTTP " + status + "）：" + path);
    }
    const raw = String((res && res.body) || "");
    try {
      return JSON.parse(raw);
    } catch (_e) {
      throw new Error("Goda 接口返回非 JSON 内容：" + path);
    }
  }

  _stripTags(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  _absUrl(raw, origin) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return "https:" + s;
    if (s.startsWith("/")) return origin + s;
    return origin + "/" + s;
  }

  _safeHttpUrl(raw, origin) {
    const abs = this._absUrl(raw, origin);
    return /^https?:\/\//i.test(abs) ? abs : "";
  }

  _parseCards(html, origin) {
    const src = String(html || "");
    const seen = new Set();
    const out = [];
    const push = (slugRaw, titleRaw, coverRaw) => {
      const slug = String(slugRaw || "").trim();
      const title = this._stripTags(titleRaw);
      if (!slug || !title || seen.has(slug)) return;
      seen.add(slug);
      out.push(
        new Comic({
          id: slug,
          title: title,
          cover: this._safeHttpUrl(coverRaw, origin),
        }),
      );
    };

    if (typeof HtmlDocument !== "undefined") {
      try {
        const doc = new HtmlDocument(src);
        const anchors = doc.querySelectorAll('a[href^="/manga/"]');
        for (let i = 0; i < anchors.length; i++) {
          const a = anchors[i];
          const href = String((a.attributes && a.attributes["href"]) || "");
          const m = /^\/manga\/([^/?#]+)\/?$/.exec(href);
          if (!m) continue;
          const h3 = a.querySelector("h3.cardtitle") || a.querySelector("h3");
          if (!h3) continue;
          const img = a.querySelector("img");
          const cover = img
            ? img.attributes["data-src"] || img.attributes["src"] || ""
            : "";
          let slug = m[1];
          try {
            slug = decodeURIComponent(m[1]);
          } catch (_de) {}
          push(slug, h3.text, cover);
        }
      } catch (_e) {
        // 回退至正则提取
      }
    }

    if (out.length === 0) {
      const chunks = src.split(/<\/a>/i);
      for (let i = 0; i < chunks.length; i++) {
        const block = chunks[i];
        const hrefM = /<a[^>]*href="\/manga\/([^"/?#]+)\/?"/i.exec(block);
        if (!hrefM) continue;
        const h3M = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
        if (!h3M) continue;
        const imgM = /<img[^>]*\b(?:data-src|src)="([^"]*)"/i.exec(block);
        let slug = hrefM[1];
        try {
          slug = decodeURIComponent(hrefM[1]);
        } catch (_de) {}
        push(slug, h3M[1], imgM ? imgM[1] : "");
      }
    }
    return out;
  }

  _classifyGroup(title) {
    const t = String(title || "").trim();
    if (/单行本|單行本|全一册|全一冊|第\s*[0-9一二三四五六七八九十百千万.]+\s*卷|\bvol(?:ume)?\.?\s*\d+/i.test(t)) {
      return "单行本";
    }
    if (/番外|特别篇|特別篇|外传|外傳|附录|附錄|特典|后记|後記|短篇|extra|special|omake|oneshot/i.test(t)) {
      return "番外";
    }
    return "连载";
  }

  _mapChapters(rawList, mid) {
    if (!Array.isArray(rawList)) return [];
    const parsed = [];
    let allHaveOrder = true;

    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== "object") continue;
      const attrs = item.attributes && typeof item.attributes === "object" ? item.attributes : null;
      if (!attrs) continue;
      const cid = item.id !== undefined && item.id !== null ? String(item.id).trim() : "";
      const slug = attrs.slug !== undefined && attrs.slug !== null ? String(attrs.slug).trim() : "";
      if (!cid || !slug) continue;

      const rawTitle = attrs.title !== undefined && attrs.title !== null ? String(attrs.title).trim() : "";
      const title = rawTitle || "第 " + (i + 1) + " 话";
      const rawOrder = attrs.order;
      const orderNum = rawOrder !== undefined && rawOrder !== null &&
          typeof rawOrder !== "boolean" && String(rawOrder).trim() !== ""
        ? Number(rawOrder)
        : NaN;
      const validOrder = Number.isFinite(orderNum) ? orderNum : null;
      if (validOrder === null) allHaveOrder = false;

      parsed.push({
        id: mid + "|" + cid + "|" + slug,
        name: title,
        group: this._classifyGroup(title),
        _order: validOrder,
        _pos: i,
      });
    }

    if (allHaveOrder && parsed.length > 1) {
      parsed.sort((a, b) => a._order - b._order || a._pos - b._pos);
    }

    return parsed.map((ch) => ({
      id: ch.id,
      name: ch.name,
      group: ch.group,
    }));
  }

  async _loadDiscoverList(path, page) {
    const p = Math.max(1, Number(page || 1));
    const cacheKey = this._resolveOrigin() + "|" + path;
    const cached = this._cacheGet(this._discoverCache, cacheKey, 120000);
    if (cached) return cached;

    const { html, origin } = await this._fetchSiteHtml(path);
    const comics = this._parseCards(html, origin);
    const hasNextLink =
      html.indexOf("/page/" + (p + 1)) !== -1 || comics.length >= 18;
    const res = {
      comics: comics,
      hasMore: comics.length > 0 && hasNextLink,
      maxPage: comics.length > 0 && hasNextLink ? p + 1 : p,
    };
    if (comics.length > 0) this._cacheSet(this._discoverCache, cacheKey, res, 40);
    return res;
  }

  discover = {
    tabs: [
      {
        id: "hots",
        title: "人气热门",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1 ? "/hots" : "/hots/page/" + p;
          return this._loadDiscoverList(path, p);
        },
      },
      {
        id: "dayup",
        title: "今日更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1 ? "/dayup" : "/dayup/page/" + p;
          return this._loadDiscoverList(path, p);
        },
      },
      {
        id: "genre",
        title: "地区分类",
        supportsPagination: true,
        filters: [
          {
            key: "genre",
            label: "地区",
            default: "jp",
            options: [
              { value: "jp", label: "日漫" },
              { value: "kr", label: "韩漫" },
              { value: "cn", label: "国漫" },
              { value: "ou-mei", label: "欧美" },
              { value: "qita", label: "其他" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const rawGenre = String((filters && filters.genre) || "jp").trim();
          const allowed = new Set(["jp", "kr", "cn", "ou-mei", "qita"]);
          const genre = allowed.has(rawGenre) ? rawGenre : "jp";
          const path = p === 1
            ? "/manga-genre/" + genre
            : "/manga-genre/" + genre + "/page/" + p;
          return this._loadDiscoverList(path, p);
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };

      const cacheKey = this._resolveOrigin() + "|" + kw;
      let all = this._cacheGet(this._searchCache, cacheKey, 120000);
      if (!all) {
        // 站点搜索必须走路径式 /s/{kw}，?q= 会被服务端忽略
        const { html, origin } = await this._fetchSiteHtml("/s/" + encodeURIComponent(kw));
        all = this._parseCards(html, origin);
        this._cacheSet(this._searchCache, cacheKey, all, 30);
      }

      const size = GodaSource._SEARCH_PAGE_SIZE;
      const start = (p - 1) * size;
      const slice = all.slice(start, start + size);
      const hasMore = start + size < all.length;
      return {
        comics: slice,
        hasMore: hasMore,
        maxPage: Math.max(1, Math.ceil(all.length / size)),
      };
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const slug = String(id || "").trim();
      if (!slug) throw new Error("Goda 漫画 ID 为空");
      const cacheKey = this._resolveOrigin() + "|" + slug;
      if (!forceRefresh) {
        const cached = this._cacheGet(this._detailCache, cacheKey, 300000);
        if (cached) return cached;
      }

      const { html, origin } = await this._fetchSiteHtml("/manga/" + encodeURIComponent(slug));
      const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
      if (!h1Match) {
        throw new Error("未在 Goda 详情页找到标题，站点可能改版或作品不存在：" + slug);
      }
      const rawH1 = h1Match[1];
      const beforeSpan = rawH1.split(/<span/i)[0];
      const title = this._stripTags(beforeSpan) || this._stripTags(rawH1);

      const ogMatch = /property="og:image"\s+content="([^"]+)"/i.exec(html) ||
        /content="([^"]+)"\s+property="og:image"/i.exec(html);
      const cover = ogMatch ? this._safeHttpUrl(ogMatch[1], origin) : "";

      const authorMatch = /\/manga-author\/[^"]*"[^>]*>\s*<span>\s*([^<]+?)\s*<\/span>/i.exec(html);
      const author = authorMatch ? this._stripTags(authorMatch[1]) : "";

      const statusMatch = /(連載中|已完結|連載|完結)/.exec(html);
      const status = statusMatch ? statusMatch[1] : "";

      const descMatch =
        /<p\s+class="[^"]*line-clamp-4[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(html) ||
        /<meta\s+name="description"\s+content="([^"]*)"/i.exec(html);
      const description = descMatch ? this._stripTags(descMatch[1]) : "";

      const tags = [];
      const tagRe = /\/manga-tag\/[^"]*"[^>]*>\s*<span[^>]*>\s*#?\s*([^<]+?)\s*<\/span>/gi;
      let tm;
      while ((tm = tagRe.exec(html)) !== null) {
        const t = this._stripTags(tm[1]);
        if (t && tags.indexOf(t) === -1) tags.push(t);
      }

      const midMatch =
        /id="allchapters"[^>]*data-mid="(\d+)"/i.exec(html) ||
        /data-mid="(\d+)"/i.exec(html);
      let chapters = [];
      if (midMatch) {
        const mid = midMatch[1];
        const json = await this._fetchApiJson("/api/manga/get?mid=" + encodeURIComponent(mid) + "&mode=all");
        const list = json && json.data && Array.isArray(json.data.chapters) ? json.data.chapters : [];
        chapters = this._mapChapters(list, mid);
      }

      const details = new ComicDetails({
        id: slug,
        title: title,
        cover: cover,
        author: author,
        status: status,
        description: description,
        tags: tags,
        chapters: chapters,
      });
      this._cacheSet(this._detailCache, cacheKey, details, 40);
      return details;
    },

    loadEp: async (_comicId, epId) => {
      const parts = String(epId || "").split("|");
      const mid = (parts[0] || "").trim();
      const cid = (parts[1] || "").trim();
      const chapterSlug = (parts[2] || "").trim();
      if (!mid || !cid || !chapterSlug) {
        throw new Error("Goda 章节 ID 格式异常：" + String(epId || ""));
      }

      const info = await this._fetchApiJson(
        "/api/v2/chapter/getinfo?m=" + encodeURIComponent(mid) + "&c=" + encodeURIComponent(cid),
      );
      const chapter = info && info.data && info.data.info ? info.data.info : null;
      const mangaSlug = chapter && chapter.slug ? String(chapter.slug).trim() : "";
      if (!mangaSlug) {
        throw new Error("Goda 未返回有效的漫画 slug（m=" + mid + ", c=" + cid + "）");
      }
      const line = chapter && chapter.images && chapter.images.line !== undefined
        ? Number(chapter.images.line)
        : 1;
      const cdnHost = this._resolveCdnHost(line);
      const origin = this._resolveOrigin();
      const pageUrl =
        origin + "/manga/" + encodeURIComponent(mangaSlug) + "/" + encodeURIComponent(chapterSlug);

      const jsExpr = `
        (function(){
          var imgs = Array.prototype.slice.call(
            document.querySelectorAll('#chapcontent img[data-path], #chapcontent img[data-src]')
          );
          var out = [];
          for (var i = 0; i < imgs.length; i++) {
            var v = imgs[i].getAttribute('data-path') || imgs[i].getAttribute('data-src') || '';
            v = v.trim();
            if (v) out.push(v);
          }
          return out.length > 0 ? out : null;
        })()
      `;

      const rawPaths = await Browser.eval(pageUrl, jsExpr, {
        timeoutMs: 45000,
        settleMs: 800,
        stableRoundsRequired: 2,
        lane: 1,
        reusePage: true,
      });
      if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
        throw new Error("Goda 章节图片解密超时或为空（可点「用浏览器查看」确认页面状态）");
      }

      const images = [];
      for (let i = 0; i < rawPaths.length; i++) {
        const p = String(rawPaths[i] || "").trim();
        if (!p || /^(?:data|blob|javascript|file):/i.test(p)) continue;
        let full = p;
        if (p.startsWith("//")) full = "https:" + p;
        else if (!/^https?:\/\//i.test(p)) full = cdnHost + (p.startsWith("/") ? p : "/" + p);
        if (/^https?:\/\//i.test(full)) images.push(full);
      }
      if (images.length === 0) {
        throw new Error("Goda 章节未解析到有效图片地址");
      }
      return { images: images };
    },

    onImageLoad: async (url) => {
      const origin = this._resolveOrigin();
      return new ImageLoadingConfig({
        url: url,
        headers: {
          Referer: origin + "/",
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      });
    },
  };
}
