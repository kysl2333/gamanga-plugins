// nhentai Gamanga 原生完全版插件
// 设计约束：
// 1. 直接对接官方 /api/v2/ JSON API，不抓取 HTML；无浏览器依赖。
// 2. /api/v2/search 不接受空 query（会返回 HTTP 400），"全部语言"场景使用 query=pages:>0。
// 3. 正文图片透传原生 width/height，并配备 i1 → i3 CDN 失败单次回退。
// 4. 封面仅需 Referer：不定义 onThumbnailLoad，由 coverRefererRequired=true 让宿主零开销自动附头。

class NhentaiSource extends ComicSource {
  name = "G-nhentai";
  key = "g-nhentai";
  version = "1.0.1";
  minAppVersion = "1.0.0";
  url = "https://nhentai.net";

  settings = {
    preferJapaneseTitle: {
      title: "优先显示日文/中文原标题",
      type: "switch",
      default: true,
      description: "开启时优先展示 japanese 标题，否则优先展示 english 标题。",
    },
    clearCache: {
      title: "缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "清空内存中的画廊详情缓存。",
      callback: () => {
        this._detailCache.clear();
        return "已清空 G-nhentai 内存缓存";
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
    matchDomainHints: ["nhentai.net"],
    browserAllowedDomains: ["nhentai.net"],
    mangaUrlTemplate: "/g/{id}/",
    searchUrlTemplate: "/search/?q={keyword}",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 60 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 10, refillPerSec: 6, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _ALLOWED_LANGS = new Set(["all", "chinese", "japanese", "english"]);
  static _ALLOWED_SORTS = new Set(["date", "popular", "popular-today", "popular-week", "popular-month"]);

  _detailCache = new Map();

  _resolveOrigin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "");
    return /^https?:\/\/[^\s/]+/i.test(custom)
      ? custom.replace(/^(https?:\/\/[^/]+).*$/i, "$1")
      : this.url;
  }

  _preferJapanese() {
    const raw = this.loadSetting("preferJapaneseTitle");
    if (raw === false || raw === "false" || raw === "0") return false;
    return true;
  }

  _pickTitle(item) {
    if (!item) return "";
    const prefJp = this._preferJapanese();
    if (item.title && typeof item.title === "object") {
      return String(
        prefJp
          ? (item.title.japanese || item.title.english || item.title.pretty || item.id)
          : (item.title.english || item.title.pretty || item.title.japanese || item.id),
      ).trim();
    }
    return String(
      prefJp
        ? (item.japanese_title || item.english_title || item.id)
        : (item.english_title || item.japanese_title || item.id),
    ).trim();
  }

  _mediaUrl(host, path) {
    const p = String(path || "").trim().replace(/^\/+/, "");
    if (!p) return "";
    return host + p;
  }

  async _apiJson(path) {
    const origin = this._resolveOrigin();
    const res = await Network.get(origin + path, {
      Accept: "application/json",
      Referer: origin + "/",
    });
    const status = Number((res && res.status) || 0);
    if (status === 404) return null;
    if (status === 429) {
      const retryAfter = Number((res && res.headers && (res.headers["retry-after"] || res.headers["Retry-After"])) || 15);
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(120, Math.ceil(retryAfter)) : 15;
      if (typeof Guard !== "undefined" && Guard.report) Guard.report("short", waitSec);
      throw new Error("nhentai 请求过于频繁（HTTP 429），请 " + waitSec + " 秒后重试");
    }
    if (status < 200 || status >= 300) {
      throw new Error("nhentai API 请求失败（HTTP " + status + "）：" + path);
    }
    try {
      return JSON.parse(String((res && res.body) || "{}"));
    } catch (_e) {
      throw new Error("nhentai API 返回非 JSON 响应");
    }
  }

  _mapListItem(item) {
    if (!item || !item.id) return null;
    const thumbPath =
      typeof item.thumbnail === "string"
        ? item.thumbnail
        : (item.thumbnail && item.thumbnail.path ? item.thumbnail.path : (item.cover && item.cover.path ? item.cover.path : ""));
    const cover = this._mediaUrl("https://t1.nhentai.net/", thumbPath);
    const pages = Number(item.num_pages || 0);
    return new Comic({
      id: String(item.id),
      title: this._pickTitle(item),
      cover: cover,
      subTitle: pages > 0 ? pages + "P" : "",
    });
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最新上传",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const data = await this._apiJson("/api/v2/galleries?page=" + p);
          const arr = data && Array.isArray(data.result) ? data.result : [];
          const comics = arr.map((it) => this._mapListItem(it)).filter(Boolean);
          const numPages = Number((data && data.num_pages) || p);
          return { comics: comics, hasMore: p < numPages && comics.length > 0, maxPage: Math.max(p, numPages) };
        },
      },
      {
        id: "popular",
        title: "当前热门",
        supportsPagination: false,
        load: async () => {
          const data = await this._apiJson("/api/v2/galleries/popular");
          const arr = Array.isArray(data) ? data : (data && Array.isArray(data.result) ? data.result : []);
          const comics = arr.map((it) => this._mapListItem(it)).filter(Boolean);
          return { comics: comics, hasMore: false, maxPage: 1 };
        },
      },
      {
        id: "browse",
        title: "语言与榜单",
        supportsPagination: true,
        filters: [
          {
            key: "lang",
            label: "语言",
            default: "chinese",
            options: [
              { value: "chinese", label: "中文" },
              { value: "japanese", label: "日语" },
              { value: "english", label: "英语" },
              { value: "all", label: "全部" },
            ],
          },
          {
            key: "sort",
            label: "排序",
            default: "date",
            options: [
              { value: "date", label: "最新" },
              { value: "popular", label: "总热门" },
              { value: "popular-today", label: "今日热门" },
              { value: "popular-week", label: "本周热门" },
              { value: "popular-month", label: "本月热门" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const rawL = String((filters && filters.lang) || "chinese").trim();
          const rawS = String((filters && filters.sort) || "date").trim();
          const lang = NhentaiSource._ALLOWED_LANGS.has(rawL) ? rawL : "chinese";
          const sort = NhentaiSource._ALLOWED_SORTS.has(rawS) ? rawS : "date";
          // v2 search 不接受空 query，全部语言场景用 pages:>0
          const query = lang === "all" ? "pages:>0" : "language:" + lang;
          const data = await this._apiJson(
            "/api/v2/search?query=" + encodeURIComponent(query) + "&sort=" + sort + "&page=" + p,
          );
          const arr = data && Array.isArray(data.result) ? data.result : [];
          const comics = arr.map((it) => this._mapListItem(it)).filter(Boolean);
          const numPages = Number((data && data.num_pages) || p);
          return { comics: comics, hasMore: p < numPages && comics.length > 0, maxPage: Math.max(p, numPages) };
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
          { value: "date", label: "最新" },
          { value: "popular", label: "总热门" },
          { value: "popular-month", label: "本月热门" },
          { value: "popular-week", label: "本周热门" },
          { value: "popular-today", label: "今日热门" },
        ],
        default: "date",
      },
    ],
    load: async (keyword, options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };
      const sortRaw = Array.isArray(options) && options[0] ? String(options[0]).trim() : "date";
      const sort = NhentaiSource._ALLOWED_SORTS.has(sortRaw) ? sortRaw : "date";

      const idM = /^#?(\d+)$/.exec(kw);
      const comics = [];
      const [direct, data] = await Promise.all([
        idM && p === 1 ? this._apiJson("/api/v2/galleries/" + idM[1]).catch(() => null) : Promise.resolve(null),
        this._apiJson("/api/v2/search?query=" + encodeURIComponent(kw) + "&sort=" + sort + "&page=" + p),
      ]);
      const mappedDirect = this._mapListItem(direct);
      if (mappedDirect) comics.push(mappedDirect);

      const arr = data && Array.isArray(data.result) ? data.result : [];
      const seen = Object.create(null);
      for (let i = 0; i < comics.length; i++) seen[comics[i].id] = 1;
      for (let i = 0; i < arr.length; i++) {
        const c = this._mapListItem(arr[i]);
        if (c && !seen[c.id]) {
          seen[c.id] = 1;
          comics.push(c);
        }
      }
      const numPages = Number((data && data.num_pages) || p);
      const hasMore = p < numPages && arr.length > 0;
      return { comics: comics, hasMore: hasMore, maxPage: hasMore ? Math.max(p, numPages) : p };
    },
  };

  async _fetchGallery(gid, forceRefresh) {
    if (!forceRefresh) {
      const hit = this._detailCache.get(gid);
      if (hit && Date.now() - hit.ts < 300000) return hit.value;
    }
    const g = await this._apiJson("/api/v2/galleries/" + gid);
    if (!g) return null;
    if (this._detailCache.size >= 40) {
      const oldest = this._detailCache.keys().next().value;
      if (oldest !== undefined) this._detailCache.delete(oldest);
    }
    this._detailCache.set(gid, { ts: Date.now(), value: g });
    return g;
  }

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const gid = String(id || "").trim().replace(/\D+/g, "");
      if (!gid) throw new Error("nhentai 画廊 ID 无效");
      const g = await this._fetchGallery(gid, Boolean(forceRefresh));
      if (!g) throw new Error("nhentai 未找到画廊：" + gid);

      const artists = [];
      const groups = [];
      const tags = [];
      if (Array.isArray(g.tags)) {
        for (let i = 0; i < g.tags.length; i++) {
          const t = g.tags[i];
          if (!t || !t.name) continue;
          if (t.type === "artist") artists.push(String(t.name));
          else if (t.type === "group") groups.push(String(t.name));
          else tags.push(String(t.name));
        }
      }
      const coverPath = (g.cover && g.cover.path) || (g.thumbnail && g.thumbnail.path) || "";
      const cover = this._mediaUrl("https://t1.nhentai.net/", coverPath);
      const descParts = [];
      if (groups.length > 0) descParts.push("社团：" + groups.join(" / "));
      if (g.num_pages) descParts.push("页数：" + g.num_pages + "P");
      if (g.num_favorites) descParts.push("收藏：" + g.num_favorites);
      if (g.title && g.title.english && g.title.japanese) {
        descParts.push("译名：" + (this._preferJapanese() ? g.title.english : g.title.japanese));
      }

      return new ComicDetails({
        id: gid,
        title: this._pickTitle(g),
        cover: cover,
        author: artists.join(" / "),
        description: descParts.join("\n"),
        tags: tags,
        chapters: null,
      });
    },

    loadEp: async (comicId) => {
      const gid = String(comicId || "").trim().replace(/\D+/g, "");
      if (!gid) throw new Error("nhentai 画廊 ID 无效");
      const g = await this._fetchGallery(gid, false);
      const pages = g && Array.isArray(g.pages) ? g.pages : [];
      if (pages.length === 0) throw new Error("nhentai 未获取到画廊图片列表：" + gid);
      const referer = this._resolveOrigin() + "/";
      const images = [];
      for (let i = 0; i < pages.length; i++) {
        const pg = pages[i];
        const url = this._mediaUrl("https://i1.nhentai.net/", pg && pg.path);
        if (!url) continue;
        const out = {
          url: url,
          referer: referer,
          headers: { Referer: referer },
        };
        const w = Number(pg && pg.width);
        const h = Number(pg && pg.height);
        if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
          out.width = Math.round(w);
          out.height = Math.round(h);
        }
        images.push(out);
      }
      return { images: images };
    },

    onImageLoad: async (url) => {
      const referer = this._resolveOrigin() + "/";
      const fallbackUrl = String(url || "").replace(/^https:\/\/i1\.nhentai\.net\//i, "https://i3.nhentai.net/");
      return new ImageLoadingConfig({
        url: url,
        headers: { Referer: referer },
        onLoadFailed: () => new ImageLoadingConfig({
          url: fallbackUrl !== url ? fallbackUrl : url,
          headers: { Referer: referer },
        }),
      });
    },
  };
}
