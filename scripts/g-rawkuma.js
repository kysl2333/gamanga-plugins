// Rawkuma Gamanga 原生插件
// CONSTRAINT:
// 1. 纯 HTTP 直连 rawkuma.net /api/v1/* JSON 接口，无需启动浏览器。
// 2. 服务端 /api/v1/series 的 genre 参数仅接受单个 slug 字符串（重复参数 400、逗号拼接返回 0），故筛选器采用单选。
// 3. 服务端 /api/v1/series/{slug}/chapters 的 limit 上限为 200（500 返回 400），长篇需按 totalPages 分页拉全。
// 4. 封面不定义 onThumbnailLoad，由 coverRefererRequired=true 让宿主零开销自动附 Referer。

const RAWKUMA_GENRE_LIST = [
  { slug: "fantasy", zh: "奇幻", en: "Fantasy" },
  { slug: "comedy", zh: "喜剧", en: "Comedy" },
  { slug: "romance", zh: "恋爱", en: "Romance" },
  { slug: "drama", zh: "剧情", en: "Drama" },
  { slug: "action", zh: "动作", en: "Action" },
  { slug: "seinen", zh: "青年", en: "Seinen" },
  { slug: "shounen", zh: "少年", en: "Shounen" },
  { slug: "slice-of-life", zh: "日常", en: "Slice of Life" },
  { slug: "adventure", zh: "冒险", en: "Adventure" },
  { slug: "school-life", zh: "校园", en: "School Life" },
  { slug: "supernatural", zh: "超自然", en: "Supernatural" },
  { slug: "ecchi", zh: "福利", en: "Ecchi" },
  { slug: "harem", zh: "后宫", en: "Harem" },
  { slug: "shoujo", zh: "少女", en: "Shoujo" },
  { slug: "mystery", zh: "悬疑推理", en: "Mystery" },
  { slug: "mature", zh: "成熟", en: "Mature" },
  { slug: "sci-fi", zh: "科幻", en: "Sci-Fi" },
  { slug: "josei", zh: "女性向", en: "Josei" },
  { slug: "psychological", zh: "心理", en: "Psychological" },
  { slug: "adult", zh: "成人", en: "Adult" },
  { slug: "horror", zh: "恐怖", en: "Horror" },
  { slug: "historical", zh: "历史", en: "Historical" },
  { slug: "tragedy", zh: "悲剧", en: "Tragedy" },
  { slug: "sports", zh: "体育竞技", en: "Sports" },
  { slug: "gender-bender", zh: "性转", en: "Gender Bender" },
  { slug: "isekai", zh: "异世界", en: "Isekai" },
  { slug: "shoujo-ai", zh: "轻百合", en: "Shoujo Ai" },
  { slug: "yuri", zh: "百合", en: "Yuri" },
  { slug: "oneshot", zh: "短篇", en: "Oneshot" },
  { slug: "martial-arts", zh: "武侠格斗", en: "Martial Arts" },
  { slug: "smut", zh: "情色", en: "Smut" },
  { slug: "mecha", zh: "机甲", en: "Mecha" },
  { slug: "thriller", zh: "惊悚", en: "Thriller" },
  { slug: "shounen-ai", zh: "轻耽美", en: "Shounen Ai" },
  { slug: "adaptions", zh: "改编", en: "Adaptions" },
  { slug: "shotacon", zh: "正太", en: "Shotacon" },
  { slug: "yaoi", zh: "耽美", en: "Yaoi" },
  { slug: "crime", zh: "犯罪", en: "Crime" },
  { slug: "lolicon", zh: "萝莉", en: "Lolicon" },
  { slug: "game", zh: "游戏", en: "Game" },
  { slug: "girls-love", zh: "百合", en: "Girls' Love" },
  { slug: "magic", zh: "魔法", en: "Magic" },
  { slug: "hentai", zh: "成人向", en: "Hentai" },
  { slug: "police", zh: "警匪", en: "Police" },
  { slug: "animals", zh: "动物", en: "Animals" },
  { slug: "philosophical", zh: "哲学", en: "Philosophical" },
  { slug: "cooking", zh: "美食料理", en: "Cooking" },
  { slug: "demons", zh: "恶魔", en: "Demons" },
];

const RAWKUMA_GENRE_LABEL_MAP = (() => {
  const map = Object.create(null);
  for (let i = 0; i < RAWKUMA_GENRE_LIST.length; i++) {
    const g = RAWKUMA_GENRE_LIST[i];
    const label = `${g.zh} / ${g.en}`;
    map[g.slug] = label;
    map[g.en.toLowerCase()] = label;
  }
  map["post-apocalyptic"] = "末世 / Post-Apocalyptic";
  return map;
})();

const RAWKUMA_GENRE_OPTIONS = [
  { value: "", label: "全部题材 / All" },
  ...RAWKUMA_GENRE_LIST.map((g) => ({
    value: g.slug,
    label: `${g.zh} / ${g.en}`,
  })),
];

const RAWKUMA_TYPE_MAP = {
  manga: "日漫 / Manga",
  manhwa: "韩漫 / Manhwa",
  manhua: "国漫 / Manhua",
};

const RAWKUMA_TYPE_OPTIONS = [
  { value: "all", label: "全部类型 / All" },
  { value: "manga", label: "日漫 / Manga" },
  { value: "manhwa", label: "韩漫 / Manhwa" },
  { value: "manhua", label: "国漫 / Manhua" },
];

const RAWKUMA_STATUS_MAP = {
  ongoing: "连载中 / Ongoing",
  completed: "已完结 / Completed",
  hiatus: "休刊中 / Hiatus",
};

const RAWKUMA_STATUS_OPTIONS = [
  { value: "all", label: "全部状态 / All" },
  { value: "ongoing", label: "连载中 / Ongoing" },
  { value: "completed", label: "已完结 / Completed" },
  { value: "hiatus", label: "休刊中 / Hiatus" },
];

const RAWKUMA_SORT_OPTIONS = [
  { value: "updated", label: "最近更新 / Newest" },
  { value: "daily", label: "今日热门 / Daily" },
  { value: "weekly", label: "本周热门 / Weekly" },
  { value: "monthly", label: "本月热门 / Monthly" },
  { value: "views", label: "历史总榜 / Most Viewed" },
  { value: "rating", label: "高分排行 / Top Rated" },
  { value: "created", label: "最新入库 / Added" },
  { value: "oldest", label: "最早入库 / Oldest" },
  { value: "title", label: "标题排序 / Title A-Z" },
];

const RAWKUMA_RANK_OPTIONS = [
  { value: "daily", label: "今日热门 / Daily" },
  { value: "weekly", label: "本周热门 / Weekly" },
  { value: "monthly", label: "本月热门 / Monthly" },
  { value: "views", label: "历史总榜 / Most Viewed" },
  { value: "rating", label: "高分排行 / Top Rated" },
];

const RAWKUMA_COMPLETED_SORT_OPTIONS = [
  { value: "views", label: "历史总榜 / Most Viewed" },
  { value: "rating", label: "高分排行 / Top Rated" },
  { value: "updated", label: "最近更新 / Newest" },
  { value: "created", label: "最新入库 / Added" },
];

class GRawkuma extends ComicSource {
  name = "G-Rawkuma";
  key = "g-rawkuma";
  version = "1.0.0";
  minAppVersion = "1.0.0";
  url = "https://rawkuma.net";

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 2,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["rawkuma.net", "rawkuma.com", "cdn.rawkuma.com"],
    browserAllowedDomains: ["rawkuma.net"],
    mangaUrlTemplate: "/series/{id}",
    searchUrlTemplate: "/library?q={keyword}",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 80 },
      cover: { capacity: 16, refillPerSec: 8, minJitterMs: 0, maxJitterMs: 20 },
      image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 40 },
    },
  };

  settings = {
    titleLanguage: {
      title: "标题显示偏好",
      type: "select",
      options: [
        { value: "default", text: "默认（英文 / 罗马音标题）" },
        { value: "ja", text: "优先日文原名（详情页生效）" },
      ],
      default: "default",
    },
    clearCache: {
      title: "详情缓存",
      type: "callback",
      buttonText: "清理缓存",
      callback: () => {
        if (this._infoCache) this._infoCache.clear();
        return "已清理 G-Rawkuma 缓存";
      },
    },
  };

  init() {
    this._infoCache = new Map();
  }

  _origin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "");
    return /^https?:\/\//i.test(custom) ? custom : this.url;
  }

  _headers() {
    const origin = this._origin();
    return {
      Accept: "application/json, text/plain, */*",
      Referer: `${origin}/`,
    };
  }

  _formatGenre(raw) {
    if (!raw) return "";
    const key = typeof raw === "string"
      ? raw.trim().toLowerCase()
      : String(raw.slug || raw.name || "").trim().toLowerCase();
    if (!key) return "";
    if (RAWKUMA_GENRE_LABEL_MAP[key]) return RAWKUMA_GENRE_LABEL_MAP[key];
    const fallback = typeof raw === "string" ? raw.trim() : String(raw.name || raw.slug || "").trim();
    return fallback;
  }

  _formatStatus(raw) {
    const key = String(raw || "").trim().toLowerCase();
    return RAWKUMA_STATUS_MAP[key] || (key ? key : "");
  }

  _formatType(raw) {
    const key = String(raw || "").trim().toLowerCase();
    return RAWKUMA_TYPE_MAP[key] || (key ? key : "");
  }

  _resolveSortParams(sortChoice) {
    const s = String(sortChoice || "updated").trim().toLowerCase();
    if (s === "oldest") return { sort: "created", order: "asc" };
    if (s === "title") return { sort: "title", order: "asc" };
    if (
      s === "updated" ||
      s === "created" ||
      s === "views" ||
      s === "rating" ||
      s === "daily" ||
      s === "weekly" ||
      s === "monthly"
    ) {
      return { sort: s, order: "desc" };
    }
    return { sort: "updated", order: "desc" };
  }

  _buildQuery(params) {
    const parts = [];
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "") continue;
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
    return parts.length ? `?${parts.join("&")}` : "";
  }

  async _apiGet(path, params) {
    const url = `${this._origin()}${path}${params ? this._buildQuery(params) : ""}`;
    const res = await Network.get(url, this._headers());
    if (res.status === 429) {
      const retryAfter = Number((res.headers && (res.headers["retry-after"] || res.headers["Retry-After"])) || 15);
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(120, Math.ceil(retryAfter)) : 15;
      if (typeof Guard !== "undefined" && Guard.report) Guard.report("short", waitSec);
      throw new Error(`Rawkuma 请求过于频繁（HTTP 429），请 ${waitSec} 秒后重试`);
    }
    if (res.status === 403 || res.status === 503) {
      if (typeof Guard !== "undefined" && Guard.report) Guard.report("short", 30);
      throw new Error(`Rawkuma 暂时受限（HTTP ${res.status}），请稍后重试`);
    }
    if (res.status !== 200) {
      throw new Error(`Rawkuma 接口请求失败：HTTP ${res.status}`);
    }
    let json;
    try {
      json = JSON.parse(res.body);
    } catch (_) {
      throw new Error("Rawkuma 返回内容解析失败");
    }
    if (!json || json.status === "ERROR") {
      throw new Error(`Rawkuma 接口错误：${(json && json.message) || "未知错误"}`);
    }
    return json;
  }

  _absUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return `https:${s}`;
    if (s.startsWith("/")) return `${this._origin()}${s}`;
    return `${this._origin()}/${s}`;
  }

  _mapSeriesItem(item) {
    if (!item || !item.slug) return null;
    const latest = Array.isArray(item.latestChapters) && item.latestChapters.length > 0
      ? item.latestChapters[0]
      : null;
    const subParts = [];
    if (latest && latest.number !== undefined && latest.number !== null) {
      subParts.push(`第${latest.number}话`);
    }
    const statusLabel = this._formatStatus(item.status);
    if (statusLabel) subParts.push(statusLabel.split(" / ")[0]);
    const ratingNum = Number(item.rating);
    if (Number.isFinite(ratingNum) && ratingNum > 0) {
      subParts.push(`★${ratingNum.toFixed(1)}`);
    }

    const tags = [];
    if (Array.isArray(item.genres)) {
      for (let i = 0; i < item.genres.length && tags.length < 4; i++) {
        const g = this._formatGenre(item.genres[i]);
        if (g) tags.push(g);
      }
    }

    return new Comic({
      id: String(item.slug),
      title: String(item.title || item.slug).trim(),
      cover: this._absUrl(item.coverUrl),
      subTitle: subParts.join(" · "),
      tags,
    });
  }

  async _querySeries(opts, page, limit = 24) {
    const p = Math.max(1, Number(page || 1));
    const { sort, order } = this._resolveSortParams(opts.sort);
    const params = {
      page: p,
      limit,
      sort,
      order,
    };
    if (opts.q) params.q = opts.q;
    if (opts.genre) params.genre = opts.genre;
    if (opts.type && opts.type !== "all") params.type = opts.type;
    if (opts.status && opts.status !== "all") params.status = opts.status;

    const json = await this._apiGet("/api/v1/series", params);
    const list = Array.isArray(json.data) ? json.data : [];
    const comics = [];
    for (let i = 0; i < list.length; i++) {
      const c = this._mapSeriesItem(list[i]);
      if (c) comics.push(c);
    }
    const pag = json.pagination || {};
    const totalPages = Math.max(p, Number(pag.totalPages || 0) || (list.length >= limit ? p + 1 : p));
    const hasMore = pag.totalPages ? p < Number(pag.totalPages) : list.length >= limit;
    return {
      comics,
      hasMore: hasMore && comics.length > 0,
      maxPage: hasMore ? totalPages : p,
    };
  }

  discover = {
    tabs: [
      {
        id: "home",
        title: "首页精选",
        supportsPagination: false,
        load: async () => {
          const [dailyRes, weeklyRes, latestRes, topRes] = await Promise.all([
            this._querySeries({ sort: "daily" }, 1, 12),
            this._querySeries({ sort: "weekly" }, 1, 12),
            this._querySeries({ sort: "updated" }, 1, 18),
            this._querySeries({ sort: "views" }, 1, 12),
          ]);
          return {
            sections: [
              {
                id: "daily_hot",
                title: "今日热门 / Popular Today",
                layout: "featured",
                comics: dailyRes.comics,
              },
              {
                id: "weekly_hot",
                title: "本周热门 / Weekly Top",
                layout: "row",
                comics: weeklyRes.comics,
              },
              {
                id: "latest_update",
                title: "最新更新 / Latest Updates",
                layout: "grid",
                comics: latestRes.comics,
              },
              {
                id: "all_time_top",
                title: "历史总榜 / All Time Top",
                layout: "row",
                comics: topRes.comics,
              },
            ],
            hasMore: false,
            maxPage: 1,
          };
        },
      },
      {
        id: "library",
        title: "全库筛选",
        supportsPagination: true,
        filters: [
          {
            key: "sort",
            label: "排序",
            default: "updated",
            options: RAWKUMA_SORT_OPTIONS,
          },
          {
            key: "genre",
            label: "题材",
            default: "",
            options: RAWKUMA_GENRE_OPTIONS,
          },
          {
            key: "status",
            label: "状态",
            default: "all",
            options: RAWKUMA_STATUS_OPTIONS,
          },
          {
            key: "type",
            label: "类型",
            default: "all",
            options: RAWKUMA_TYPE_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const f = filters || {};
          return this._querySeries(
            {
              sort: f.sort || "updated",
              genre: f.genre || "",
              status: f.status || "all",
              type: f.type || "all",
            },
            page,
            24,
          );
        },
      },
      {
        id: "popular",
        title: "热门榜单",
        supportsPagination: true,
        filters: [
          {
            key: "period",
            label: "榜单",
            default: "daily",
            options: RAWKUMA_RANK_OPTIONS,
          },
          {
            key: "type",
            label: "类型",
            default: "all",
            options: RAWKUMA_TYPE_OPTIONS,
          },
          {
            key: "status",
            label: "状态",
            default: "all",
            options: RAWKUMA_STATUS_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const f = filters || {};
          return this._querySeries(
            {
              sort: f.period || "daily",
              type: f.type || "all",
              status: f.status || "all",
            },
            page,
            24,
          );
        },
      },
      {
        id: "latest",
        title: "最新更新",
        supportsPagination: true,
        filters: [
          {
            key: "type",
            label: "类型",
            default: "all",
            options: RAWKUMA_TYPE_OPTIONS,
          },
          {
            key: "status",
            label: "状态",
            default: "all",
            options: RAWKUMA_STATUS_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const f = filters || {};
          return this._querySeries(
            {
              sort: "updated",
              type: f.type || "all",
              status: f.status || "all",
            },
            page,
            24,
          );
        },
      },
      {
        id: "completed",
        title: "完结佳作",
        supportsPagination: true,
        filters: [
          {
            key: "sort",
            label: "排序",
            default: "views",
            options: RAWKUMA_COMPLETED_SORT_OPTIONS,
          },
          {
            key: "genre",
            label: "题材",
            default: "",
            options: RAWKUMA_GENRE_OPTIONS,
          },
          {
            key: "type",
            label: "类型",
            default: "all",
            options: RAWKUMA_TYPE_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const f = filters || {};
          return this._querySeries(
            {
              sort: f.sort || "views",
              genre: f.genre || "",
              type: f.type || "all",
              status: "completed",
            },
            page,
            24,
          );
        },
      },
    ],
  };

  search = {
    optionList: [
      {
        label: "排序",
        type: "select",
        options: RAWKUMA_SORT_OPTIONS,
        default: "updated",
      },
      {
        label: "题材",
        type: "select",
        options: RAWKUMA_GENRE_OPTIONS,
        default: "",
      },
      {
        label: "状态",
        type: "select",
        options: RAWKUMA_STATUS_OPTIONS,
        default: "all",
      },
      {
        label: "类型",
        type: "select",
        options: RAWKUMA_TYPE_OPTIONS,
        default: "all",
      },
    ],
    load: async (keyword, options, page) => {
      const kw = String(keyword || "").trim();
      const sortVal = (Array.isArray(options) && options[0]) || "updated";
      const genreVal = (Array.isArray(options) && options[1]) || "";
      const statusVal = (Array.isArray(options) && options[2]) || "all";
      const typeVal = (Array.isArray(options) && options[3]) || "all";
      return this._querySeries(
        {
          q: kw,
          sort: sortVal,
          genre: genreVal,
          status: statusVal,
          type: typeVal,
        },
        page,
        24,
      );
    },
  };

  _pickDetailTitle(data) {
    const baseTitle = String((data && data.title) || (data && data.slug) || "").trim();
    const pref = String(this.loadSetting("titleLanguage") || "default");
    if (pref === "ja" && data && Array.isArray(data.altTitles)) {
      for (let i = 0; i < data.altTitles.length; i++) {
        const alt = String(data.altTitles[i] || "").trim();
        if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(alt)) return alt;
      }
    }
    return baseTitle;
  }

  _extractNames(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    const seen = Object.create(null);
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      const name = typeof item === "string"
        ? item.trim()
        : String((item && item.name) || "").trim();
      if (name && !seen[name]) {
        seen[name] = 1;
        out.push(name);
      }
    }
    return out;
  }

  async _fetchAllChapters(slug) {
    const pageLimit = 200;
    const first = await this._apiGet(`/api/v1/series/${encodeURIComponent(slug)}/chapters`, {
      limit: pageLimit,
      page: 1,
    });
    const all = Array.isArray(first.data) ? first.data.slice() : [];
    const totalPages = Math.min(30, Number((first.pagination && first.pagination.totalPages) || 1));

    if (totalPages > 1) {
      const pages = [];
      for (let p = 2; p <= totalPages; p++) pages.push(p);
      const batchSize = 4;
      for (let i = 0; i < pages.length; i += batchSize) {
        const batch = pages.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map((p) =>
            this._apiGet(`/api/v1/series/${encodeURIComponent(slug)}/chapters`, {
              limit: pageLimit,
              page: p,
            }),
          ),
        );
        for (let j = 0; j < results.length; j++) {
          const rows = results[j] && Array.isArray(results[j].data) ? results[j].data : [];
          for (let k = 0; k < rows.length; k++) all.push(rows[k]);
        }
      }
    }

    const dedup = new Map();
    for (let i = 0; i < all.length; i++) {
      const ch = all[i];
      if (!ch || ch.number === undefined || ch.number === null) continue;
      const numStr = String(ch.number).trim();
      if (!numStr || dedup.has(numStr)) continue;
      dedup.set(numStr, ch);
    }

    const sorted = Array.from(dedup.values()).sort((a, b) => {
      const na = Number(a.number);
      const nb = Number(b.number);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return String(a.number).localeCompare(String(b.number));
    });

    return sorted.map((ch) => {
      const numStr = String(ch.number).trim();
      const chTitle = String(ch.title || "").trim();
      const name = chTitle ? `第${numStr}话 · ${chTitle}` : `第${numStr}话`;
      return {
        id: numStr,
        name,
        group: "生肉连载",
      };
    });
  }

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const slug = String(id || "").trim().replace(/^\/+|\/+$/g, "");
      if (!slug) throw new Error("Rawkuma 作品标识无效");

      const cacheKey = `${this._origin()}|${this.loadSetting("titleLanguage") || "default"}|${slug}`;
      if (!forceRefresh && this._infoCache) {
        const hit = this._infoCache.get(cacheKey);
        if (hit && Date.now() - hit.ts < 300000) return hit.value;
      }

      const [detailJson, chapters] = await Promise.all([
        this._apiGet(`/api/v1/series/${encodeURIComponent(slug)}`),
        this._fetchAllChapters(slug),
      ]);
      const data = detailJson && detailJson.data;
      if (!data || !data.slug) throw new Error(`Rawkuma 未找到作品：${slug}`);

      const authors = this._extractNames(data.authors);
      const artists = this._extractNames(data.artists);
      for (let i = 0; i < artists.length; i++) {
        if (!authors.includes(artists[i])) authors.push(artists[i]);
      }

      const tags = [];
      const seenTags = Object.create(null);
      const pushTag = (t) => {
        if (t && !seenTags[t]) {
          seenTags[t] = 1;
          tags.push(t);
        }
      };

      pushTag(this._formatType(data.type));
      if (Array.isArray(data.genres)) {
        for (let i = 0; i < data.genres.length; i++) {
          pushTag(this._formatGenre(data.genres[i]));
        }
      }

      const descParts = [];
      const altTitles = Array.isArray(data.altTitles)
        ? data.altTitles.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      const mainTitle = this._pickDetailTitle(data);
      const extraTitles = altTitles.filter((t) => t !== mainTitle);
      if (data.title && data.title !== mainTitle && !extraTitles.includes(data.title)) {
        extraTitles.unshift(data.title);
      }
      if (extraTitles.length > 0) {
        descParts.push(`别名：${extraTitles.slice(0, 4).join(" / ")}`);
      }
      const metaBits = [];
      if (data.releasedYear) metaBits.push(`年份：${data.releasedYear}`);
      const ratingNum = Number(data.rating);
      if (Number.isFinite(ratingNum) && ratingNum > 0) metaBits.push(`评分：${ratingNum.toFixed(2)}`);
      if (data.serialization) metaBits.push(`连载杂志：${data.serialization}`);
      if (metaBits.length > 0) descParts.push(metaBits.join(" · "));

      const synopsis = String(data.synopsis || "").replace(/\r\n/g, "\n").trim();
      if (synopsis) descParts.push(synopsis);

      const details = new ComicDetails({
        id: String(data.slug),
        title: mainTitle,
        cover: this._absUrl(data.coverUrl),
        author: authors.join(" / "),
        status: this._formatStatus(data.status),
        description: descParts.join("\n\n"),
        tags,
        chapters,
      });

      if (this._infoCache) {
        if (this._infoCache.size >= 40) {
          const oldest = this._infoCache.keys().next().value;
          if (oldest !== undefined) this._infoCache.delete(oldest);
        }
        this._infoCache.set(cacheKey, { ts: Date.now(), value: details });
      }
      return details;
    },

    loadEp: async (comicId, epId) => {
      const slug = String(comicId || "").trim().replace(/^\/+|\/+$/g, "");
      const num = String(epId || "").trim();
      if (!slug || !num) throw new Error("Rawkuma 章节参数无效");

      const json = await this._apiGet(
        `/api/v1/series/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(num)}`,
      );
      const data = json && json.data;
      const rawImages = data && Array.isArray(data.images) ? data.images.slice() : [];
      rawImages.sort((a, b) => Number((a && a.imageIndex) || 0) - Number((b && b.imageIndex) || 0));

      const images = [];
      for (let i = 0; i < rawImages.length; i++) {
        const img = rawImages[i];
        const url = this._absUrl(typeof img === "string" ? img : (img && img.url));
        if (!/^https?:\/\//i.test(url)) continue;
        const w = Number(img && img.width);
        const h = Number(img && img.height);
        if (
          Number.isInteger(w) &&
          Number.isInteger(h) &&
          w >= 1 &&
          w <= 65536 &&
          h >= 1 &&
          h <= 65536
        ) {
          images.push({ url, width: w, height: h });
        } else {
          images.push(url);
        }
      }

      if (images.length === 0) {
        throw new Error("Rawkuma 该章节暂无可用图片");
      }
      return { images };
    },

    onImageLoad: async (url) =>
      new ImageLoadingConfig({
        url,
        headers: {
          Referer: `${this._origin()}/`,
        },
      }),
  };
}
