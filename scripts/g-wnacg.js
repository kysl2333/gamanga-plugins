// 紳士漫畫（WNACG）Gamanga 原生完全版插件
// 设计约束：
// 1. 全链路纯 HTTP，零浏览器依赖，严格按 li.gallary_item 与 .paginator 主容器提取，避免杂项链接混入。
// 2. 正文图片取自 /photos-gallery-aid-{id}.html（携带 photos-slide-aid Referer），过滤尾部 /themes/ 收藏提示图。
// 3. 封面仅需 Referer：不定义 onThumbnailLoad，由 coverRefererRequired=true 让宿主零开销自动附头。

class WnacgSource extends ComicSource {
  name = "G-紳士漫畫";
  key = "g-wnacg";
  version = "1.0.1";
  minAppVersion = "1.0.0";
  url = "https://www.wnacg.com";

  settings = {
    mirror: {
      title: "站点镜像",
      type: "select",
      default: "https://www.wnacg.com",
      options: [
        { value: "https://www.wnacg.com", text: "wnacg.com（主站）" },
        { value: "https://www.wnacg.ru", text: "wnacg.ru（备用）" },
      ],
      description: "若已在上方填写自定义主站地址（baseUrl），将优先使用自定义地址。",
    },
    clearCache: {
      title: "缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "清空内存中的列表与详情缓存。",
      callback: () => {
        this._listCache.clear();
        this._detailCache.clear();
        return "已清空 G-紳士漫畫 内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["wnacg.com", "wnacg.ru"],
    browserAllowedDomains: ["wnacg.com", "wnacg.ru"],
    mangaUrlTemplate: "/photos-index-aid-{id}.html",
    searchUrlTemplate: "/search/?q={keyword}&f=_all&s=create_time_DESC&syn=yes",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 60 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 10, refillPerSec: 6, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _CATEGORIES = [
    { value: "5", label: "同人誌" },
    { value: "1", label: "同人誌 · 漢化" },
    { value: "12", label: "同人誌 · 日語" },
    { value: "6", label: "單行本" },
    { value: "9", label: "單行本 · 漢化" },
    { value: "13", label: "單行本 · 日語" },
    { value: "7", label: "雜誌&短篇" },
    { value: "10", label: "雜誌&短篇 · 漢化" },
    { value: "14", label: "雜誌&短篇 · 日語" },
  ];

  static _ALLOWED_CATES = new Set(["5", "1", "12", "6", "9", "13", "7", "10", "14"]);

  _listCache = new Map();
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
      this.url
    );
  }

  _stripTags(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&#039;/gi, "'")
      .replace(/&#(\d+);/g, (_m, n) => {
        const code = parseInt(n, 10);
        return code >= 32 && code <= 1114111 ? String.fromCodePoint(code) : "";
      })
      .replace(/\s+/g, " ")
      .trim();
  }

  _absUrl(raw, origin) {
    const s = String(raw || "").trim();
    if (!s || /^(?:data|blob|javascript|file):/i.test(s)) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return "https:" + s;
    if (s.startsWith("/")) return origin + s;
    return origin + "/" + s;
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
    if (map.has(key)) map.delete(key);
    map.set(key, { ts: Date.now(), value: value });
    while (map.size > maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  async _fetchHtml(path, referer) {
    const origin = this._resolveOrigin();
    const res = await Network.get(origin + path, {
      Referer: referer || origin + "/",
      Accept: "text/html,application/xhtml+xml,text/plain,*/*",
    });
    const status = Number((res && res.status) || 0);
    if (status < 200 || status >= 300) {
      throw new Error("紳士漫畫 请求失败（HTTP " + status + "）：" + path);
    }
    return { html: String((res && res.body) || ""), origin: origin };
  }

  _parseList(html, origin, page) {
    const src = String(html || "");
    const seen = Object.create(null);
    const comics = [];
    const itemRe = /<li[^>]*class="[^"]*gallary_item[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = itemRe.exec(src)) !== null) {
      const block = m[1];
      const idM = /photos-index-aid-(\d+)\.html/i.exec(block);
      if (!idM) continue;
      const aid = idM[1];
      if (seen[aid]) continue;

      const titleM =
        /class="title"[^>]*>\s*<a[^>]*title="([^"]+)"/i.exec(block) ||
        /class="title"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(block) ||
        /<a[^>]*photos-index-aid-\d+\.html[^>]*title="([^"]+)"/i.exec(block);
      const title = titleM ? this._stripTags(titleM[1]) : "";
      if (!title) continue;

      const imgM = /<img[^>]+(?:data-src|src)="([^"]+)"/i.exec(block);
      const cover = imgM ? this._absUrl(imgM[1], origin) : "";
      const infoM = /class="info_col"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      const subTitle = infoM ? this._stripTags(infoM[1]).slice(0, 64) : "";

      seen[aid] = 1;
      comics.push(new Comic({
        id: aid,
        title: title,
        cover: cover,
        subTitle: subTitle,
      }));
    }

    const nextM = /class="next"[^>]*>\s*<a\b[^>]*href="([^"]+)"/i.exec(src);
    const hasMore = Boolean(nextM && comics.length > 0);
    return {
      comics: comics,
      hasMore: hasMore,
      maxPage: hasMore ? page + 1 : page,
    };
  }

  async _loadListPage(path, page) {
    const p = Math.max(1, Number(page || 1));
    const cacheKey = this._resolveOrigin() + "|" + path;
    const cached = this._cacheGet(this._listCache, cacheKey, 120000);
    if (cached) return cached;
    const { html, origin } = await this._fetchHtml(path);
    const res = this._parseList(html, origin, p);
    if (res.comics.length > 0) this._cacheSet(this._listCache, cacheKey, res, 40);
    return res;
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最新更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1 ? "/albums.html" : "/albums-index-page-" + p + ".html";
          return this._loadListPage(path, p);
        },
      },
      {
        id: "ranking",
        title: "收藏排行",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1
            ? "/albums-favorite_ranking.html"
            : "/albums-favorite_ranking-page-" + p + ".html";
          return this._loadListPage(path, p);
        },
      },
      {
        id: "category",
        title: "分类浏览",
        supportsPagination: true,
        filters: [
          {
            key: "cate",
            label: "分类",
            default: "1",
            options: WnacgSource._CATEGORIES,
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const raw = String((filters && filters.cate) || "1").trim();
          const cate = WnacgSource._ALLOWED_CATES.has(raw) ? raw : "1";
          const path = p === 1
            ? "/albums-index-cate-" + cate + ".html"
            : "/albums-index-page-" + p + "-cate-" + cate + ".html";
          return this._loadListPage(path, p);
        },
      },
    ],
  };

  search = {
    optionList: [
      {
        label: "排序",
        type: "select",
        options: [
          { value: "create_time_DESC", label: "最新发布" },
          { value: "create_time_ASC", label: "最早发布" },
        ],
        default: "create_time_DESC",
      },
    ],
    load: async (keyword, options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };
      const sortRaw = Array.isArray(options) && options[0] ? String(options[0]).trim() : "create_time_DESC";
      const sort = sortRaw === "create_time_ASC" ? "create_time_ASC" : "create_time_DESC";
      const path =
        "/search/?q=" + encodeURIComponent(kw) +
        "&f=_all&s=" + sort +
        "&syn=yes&p=" + p;
      return this._loadListPage(path, p);
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const aid = String(id || "").trim().replace(/\D+/g, "");
      if (!aid) throw new Error("紳士漫畫 作品 ID 无效");
      const origin = this._resolveOrigin();
      const cacheKey = origin + "|" + aid;
      if (!forceRefresh) {
        const cached = this._cacheGet(this._detailCache, cacheKey, 300000);
        if (cached) return cached;
      }

      const { html } = await this._fetchHtml("/photos-index-aid-" + aid + ".html");
      const titleM = /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(html);
      const title = titleM ? this._stripTags(titleM[1]) : ("wnacg " + aid);

      const coverM =
        /class="asTBcell uwthumb"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"/i.exec(html) ||
        /<div[^>]*class="[^"]*uwthumb[^"]*"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"/i.exec(html);
      const cover = coverM ? this._absUrl(coverM[1], origin) : "";

      const infoM = /class="asTBcell uwconn"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i.exec(html);
      const infoBlock = infoM ? infoM[1] : "";
      const cateM = /<label[^>]*>\s*分類[：:]\s*([^<]+)<\/label>/i.exec(infoBlock);
      const pagesM = /<label[^>]*>\s*頁數[：:]\s*([^<]+)<\/label>/i.exec(infoBlock);
      const descM = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(infoBlock);
      const descParts = [];
      if (cateM) descParts.push("分类：" + this._stripTags(cateM[1]));
      if (pagesM) descParts.push("页数：" + this._stripTags(pagesM[1]));
      if (descM) {
        const d = this._stripTags(descM[1]);
        if (d) descParts.push(d);
      }

      const tags = [];
      const seenTags = Object.create(null);
      const tagRe = /class="tagshow"[^>]*>([^<]+)</gi;
      let tm;
      while ((tm = tagRe.exec(html)) !== null) {
        const t = this._stripTags(tm[1]);
        if (t && !seenTags[t]) {
          seenTags[t] = 1;
          tags.push(t);
        }
      }

      const authorM = /class="asTBcell uwuinfo"[^>]*>[\s\S]*?<p[^>]*>([^<]+)<\/p>/i.exec(html);
      const author = authorM ? this._stripTags(authorM[1]) : "";

      const details = new ComicDetails({
        id: aid,
        title: title,
        cover: cover,
        author: author,
        description: descParts.join("\n"),
        tags: tags,
        chapters: null,
      });
      this._cacheSet(this._detailCache, cacheKey, details, 40);
      return details;
    },

    loadEp: async (comicId) => {
      const aid = String(comicId || "").trim().replace(/\D+/g, "");
      if (!aid) throw new Error("紳士漫畫 作品 ID 无效");
      const origin = this._resolveOrigin();
      const { html } = await this._fetchHtml(
        "/photos-gallery-aid-" + aid + ".html",
        origin + "/photos-slide-aid-" + aid + ".html",
      );

      const urlRe = /url\s*:\s*fast_img_host\s*\+\s*\\?["']([^"'\\]+)\\?["']/gi;
      const images = [];
      const seen = Object.create(null);
      const referer = origin + "/";
      let m;
      while ((m = urlRe.exec(html)) !== null) {
        const raw = String(m[1] || "").trim();
        if (!raw || raw.indexOf("/themes/") >= 0) continue;
        const abs = this._absUrl(raw, origin);
        if (!/^https?:\/\//i.test(abs) || seen[abs]) continue;
        seen[abs] = 1;
        images.push({
          url: abs,
          referer: referer,
          headers: { Referer: referer },
        });
      }
      if (images.length === 0) {
        throw new Error("紳士漫畫 未解析到正文图片（作品可能已失效或站点结构变更）");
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
