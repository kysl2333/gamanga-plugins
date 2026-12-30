// Komiic V2 Gamanga 原生完全版插件
// 设计约束：
// 1. 全部数据走站点 GraphQL 接口 POST {origin}/api/query，默认域名 komiic.cc（旧 komiic.com 已停用）。
// 2. 登录页固定 /login（详情页弹窗登录存在站点侧异常），保持 requiresBrowser=false，由宿主自动隔离回灌 Cookie。
// 3. 服务端章节列表乱序且同时包含「话（chapter）」与「卷（book）」两套纯数字编号，
//    必须按 type 分组（单行本 → 连载 → 番外 → 其他）并在组内按浮点 serial 升序重排。
// 4. 图片防盗链必须携带 X-Image-Ticket（票据约 10 分钟过期，本地缓存 8 分钟、上限 24 章），
//    整章一次调用 imageTicketsByChapterId 避免 N+1 消耗每日图片配额。
// 5. 不定义 onThumbnailLoad：coverRefererRequired=true 让宿主零开销自动附 Referer。

class KomiicSource extends ComicSource {
  name = "G-Komiic";
  key = "g-komiic";
  version = "2.3.0";
  minAppVersion = "1.0.0";
  url = "https://komiic.cc";

  settings = {
    siteLine: {
      title: "站点线路",
      type: "select",
      default: "cn",
      options: [
        { value: "cn", text: "中国大陆加速线路（komiic.cc）" },
        { value: "intl", text: "主站 / 国际线路（komiic.com）" },
        { value: "custom", text: "自定义镜像地址" },
      ],
      description: "大陆用户推荐使用 komiic.cc 加速线路；若站点切换新镜像可选自定义。",
    },
    baseUrl: {
      title: "自定义主站地址",
      type: "input",
      default: "",
      description: "仅在「自定义镜像地址」线路或需覆盖主站时填写（例如 https://komiic.cc）。",
    },
    hBaseUrl: {
      title: "限制级分站地址（可选）",
      type: "input",
      default: "",
      description: "留空自动跟随当前线路（https://h.komiic.cc 或 https://h.komiic.com）；可手动指定大陆加速镜像。",
    },
    apiPath: {
      title: "GraphQL 接口路径",
      type: "input",
      default: "/api/query",
      validator: "^/.*",
      description: "一般保持默认 /api/query；仅在站点迁移接口路径时修改。",
    },
    includeAdult: {
      title: "搜索包含限制级分站（h.komiic）",
      type: "switch",
      default: false,
      description: "开启后搜索将同步查询限制级分站（h.komiic.cc / 对应镜像）并与主站结果合并。",
    },
    checkQuota: {
      title: "每日图片配额查询",
      type: "callback",
      buttonText: "查询配额",
      description: "调用 getImageLimit 查看当前账号或匿名 IP 的今日图片票据使用情况。",
      callback: async () => {
        try {
          const data = await this._gql(KomiicSource._IMAGE_LIMIT_QUERY, {});
          const obj = data && data.getImageLimit;
          if (!obj) return "接口未返回配额信息";
          const limit = Number(obj.limit);
          const usage = Number(obj.usage);
          const remain = Number.isFinite(limit) && Number.isFinite(usage) ? Math.max(0, limit - usage) : "?";
          return "Komiic 今日图片配额：已用 " + usage + " / " + limit + "（剩余 " + remain + "）";
        } catch (err) {
          return "配额查询失败：" + String((err && err.message) || err);
        }
      },
    },
    clearCache: {
      title: "缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "清空内存中的详情、列表与图片票据缓存（不会退出登录）。",
      callback: () => {
        this._detailCache.clear();
        this._chapterTicketCache.clear();
        this._urlTicketCache.clear();
        this._urlOriginCache.clear();
        return "已清空 Komiic 内存与票据缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 3,
    compactPrefetchOnly: true,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["komiic.cc", "h.komiic.cc", "komiic.com", "h.komiic.com"],
    browserAllowedDomains: ["komiic.cc", "h.komiic.cc", "komiic.com", "h.komiic.com"],
    mangaUrlTemplate: "/comic/{id}",
    searchUrlTemplate: "/search/{keyword}",
    loginUrl: "/login",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 60 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _DEFAULT_ORIGIN = "https://komiic.cc";
  static _INTL_ORIGIN = "https://komiic.com";
  static _PAGE_SIZE = 20;
  static _TICKET_TTL_MS = 480000;
  static _TICKET_MAX_CHAPTERS = 24;
  static _TICKET_MAX_URLS = 2400;

  static _FIELDS = "id title status year imageUrl authors{name} categories{name} description";

  static _HOT_QUERY =
    "query($limit:Int!,$offset:Int!,$orderBy:OrderBy!){hotComics(pagination:{limit:$limit,offset:$offset,orderBy:$orderBy,asc:false}){" +
    KomiicSource._FIELDS + "}}";

  static _RECENT_QUERY =
    "query($limit:Int!,$offset:Int!){recentUpdate(pagination:{limit:$limit,offset:$offset,orderBy:DATE_UPDATED,asc:false}){" +
    KomiicSource._FIELDS + "}}";

  static _BY_CAT_QUERY =
    "query($catId:[ID!]!,$limit:Int!,$offset:Int!,$orderBy:OrderBy!){comicByCategories(categoryId:$catId,pagination:{limit:$limit,offset:$offset,orderBy:$orderBy,asc:false}){" +
    KomiicSource._FIELDS + "}}";

  static _SEARCH_QUERY =
    "query($kw:String!,$limit:Int!,$offset:Int!,$adult:Boolean!){searchComics(pagination:{limit:$limit,offset:$offset,orderBy:DATE_UPDATED,asc:false},keyword:$kw,adult:$adult){" +
    KomiicSource._FIELDS + "}}";

  static _DETAIL_QUERY =
    "query($id:ID!){comicById(comicId:$id){" + KomiicSource._FIELDS + "}}";

  static _CHAPTERS_QUERY =
    "query($id:ID!){chaptersByComicId(comicId:$id){id serial type size}}";

  static _TICKETS_QUERY =
    "query($c:ID!){imageTicketsByChapterId(chapterId:$c){kid url ticket width height}}";

  static _IMAGE_LIMIT_QUERY = "query{getImageLimit{limit usage}}";

  static _CATEGORIES = [
    { value: "1", label: "愛情" },
    { value: "5", label: "搞笑" },
    { value: "97", label: "劇情" },
    { value: "58", label: "戲劇" },
    { value: "8", label: "冒險" },
    { value: "13", label: "格鬥" },
    { value: "64", label: "動作" },
    { value: "54", label: "戰鬥" },
    { value: "59", label: "生存" },
    { value: "35", label: "武俠" },
    { value: "11", label: "魔幻" },
    { value: "12", label: "魔法" },
    { value: "57", label: "黑暗奇幻" },
    { value: "17", label: "科幻" },
    { value: "36", label: "機戰" },
    { value: "277", label: "賽博龐克" },
    { value: "7", label: "懸疑" },
    { value: "23", label: "推理" },
    { value: "25", label: "偵探" },
    { value: "93", label: "犯罪" },
  ];

  _detailCache = new Map();
  _chapterTicketCache = new Map();
  _urlTicketCache = new Map();
  _urlOriginCache = new Map();

  _normalizeOrigin(raw) {
    const s = String(raw || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/[^\s/]+/i.test(s)) {
      return s.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
    }
    return "";
  }

  _resolveOrigin() {
    const line = String(this.loadSetting("siteLine") || "cn").trim();
    const custom = this._normalizeOrigin(this.loadSetting("baseUrl"));
    if (line === "custom") return custom || KomiicSource._DEFAULT_ORIGIN;
    if (line === "intl") return KomiicSource._INTL_ORIGIN;
    return custom || KomiicSource._DEFAULT_ORIGIN;
  }

  _resolveHOrigin() {
    const customH = this._normalizeOrigin(this.loadSetting("hBaseUrl"));
    if (customH) return customH;
    const main = this._resolveOrigin();
    const m = /^(https?:\/\/)([^/:?#]+)(.*)$/i.exec(main);
    if (!m) return "https://h.komiic.cc";
    const host = m[2].toLowerCase();
    if (host.startsWith("h.")) return main;
    const bare = host.startsWith("www.") ? host.slice(4) : host;
    return m[1] + "h." + bare + (m[3] || "");
  }

  _parseComicRoute(rawId) {
    const s = String(rawId || "").trim();
    if (s.startsWith("h:")) {
      return { isH: true, id: s.slice(2).trim(), origin: this._resolveHOrigin() };
    }
    return { isH: false, id: s, origin: this._resolveOrigin() };
  }

  _resolveApiPath() {
    const raw = String(this.loadSetting("apiPath") || "/api/query").trim();
    if (!raw) return "/api/query";
    return raw.startsWith("/") ? raw : "/" + raw;
  }

  _extractHost(rawUrl) {
    const m = /^https?:\/\/([^/:?#]+)/i.exec(String(rawUrl || "").trim());
    return m ? m[1].toLowerCase() : "";
  }

  _includeAdult() {
    const raw = this.loadSetting("includeAdult");
    return raw === true || raw === "true" || raw === "1";
  }

  _isQuotaMessage(msg) {
    const s = String(msg || "").toLowerCase();
    return (
      s.indexOf("limit") !== -1 ||
      s.indexOf("quota") !== -1 ||
      s.indexOf("exceeded") !== -1 ||
      s.indexOf("too many") !== -1 ||
      s.indexOf("配額") !== -1 ||
      s.indexOf("配额") !== -1 ||
      s.indexOf("上限") !== -1
    );
  }

  async _gql(query, variables, explicitOrigin) {
    const origin = explicitOrigin || this._resolveOrigin();
    const url = origin + this._resolveApiPath();
    const payload = JSON.stringify({ query: query, variables: variables || {} });
    const res = await Network.post(
      url,
      {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: origin,
        Referer: origin + "/",
      },
      payload,
    );
    const status = Number((res && res.status) || 0);
    if (status === 403 || status === 429) {
      throw new Error("Komiic 图片配额已达上限或访问受限（HTTP " + status + "），请先登录账号或等待明日重置");
    }
    if (status < 200 || status >= 300) {
      throw new Error("Komiic 接口请求失败（HTTP " + status + "）");
    }
    let root;
    try {
      root = JSON.parse(String((res && res.body) || "{}"));
    } catch (_e) {
      throw new Error("Komiic 接口返回非 JSON 响应");
    }
    if (root && Array.isArray(root.errors) && root.errors.length > 0) {
      const msg = String((root.errors[0] && root.errors[0].message) || "未知错误");
      if (this._isQuotaMessage(msg)) {
        throw new Error("Komiic 今日图片配额已耗尽（" + msg + "），请登录账号或等待明日重置");
      }
      throw new Error("Komiic 接口报错：" + msg);
    }
    if (!root || !root.data) {
      throw new Error("Komiic 响应缺少 data 字段");
    }
    return root.data;
  }

  _toComic(o, isH) {
    if (!o || typeof o !== "object") return null;
    const rawId = o.id !== undefined && o.id !== null ? String(o.id).trim() : "";
    const title = String(o.title || "").trim();
    if (!rawId || !title) return null;
    const id = isH ? "h:" + rawId : rawId;
    const authors = Array.isArray(o.authors)
      ? o.authors.map((a) => (a && a.name ? String(a.name).trim() : "")).filter(Boolean)
      : [];
    const cover = typeof o.imageUrl === "string" && /^https?:\/\//i.test(o.imageUrl.trim())
      ? o.imageUrl.trim()
      : "";
    const authorText = authors.join(" / ");
    const subTitle = isH ? (authorText ? authorText + " · H" : "限制级 (H)") : authorText;
    return new Comic({
      id: id,
      title: title,
      cover: cover,
      subTitle: subTitle,
    });
  }

  _serialValue(serial) {
    const s = String(serial || "").trim();
    if (!s) return Number.POSITIVE_INFINITY;
    const direct = Number(s);
    if (Number.isFinite(direct)) return direct;
    const m = /\d+(?:\.\d+)?/.exec(s);
    return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
  }

  _formatChapters(rawList) {
    if (!Array.isArray(rawList)) return [];
    const rankOf = { book: 0, chapter: 1, extra: 2, other: 3 };
    const groupOf = { book: "单行本", chapter: "连载", extra: "番外", other: "章节" };

    const items = [];
    for (let i = 0; i < rawList.length; i++) {
      const ch = rawList[i];
      if (!ch || typeof ch !== "object") continue;
      const id = ch.id !== undefined && ch.id !== null ? String(ch.id).trim() : "";
      if (!id) continue;
      const serial = ch.serial !== undefined && ch.serial !== null ? String(ch.serial).trim() : "?";
      const typeRaw = String(ch.type || "").trim().toLowerCase();
      let kind = "other";
      if (typeRaw === "book" || typeRaw === "volume") kind = "book";
      else if (typeRaw === "chapter") kind = "chapter";
      else if (
        typeRaw === "special" ||
        typeRaw === "extra" ||
        typeRaw === "omake" ||
        typeRaw === "oneshot"
      ) {
        kind = "extra";
      }

      let name = serial;
      if (/^\d+(?:\.\d+)?$/.test(serial)) {
        if (kind === "book") name = "第 " + serial + " 卷";
        else if (kind === "chapter") name = "第 " + serial + " 话";
      }
      items.push({
        id: id,
        name: name,
        group: groupOf[kind],
        _rank: rankOf[kind],
        _num: this._serialValue(serial),
        _serial: serial,
      });
    }

    items.sort((a, b) => {
      if (a._rank !== b._rank) return a._rank - b._rank;
      if (a._num !== b._num) return a._num - b._num;
      return a._serial.localeCompare(b._serial);
    });

    return items.map((item) => ({
      id: item.id,
      name: item.name,
      group: item.group,
    }));
  }

  _cacheUrlTicket(url, ticket, origin) {
    if (!url) return;
    if (origin) {
      if (this._urlOriginCache.has(url)) this._urlOriginCache.delete(url);
      else if (this._urlOriginCache.size >= KomiicSource._TICKET_MAX_URLS) {
        const oldest = this._urlOriginCache.keys().next().value;
        if (oldest !== undefined) this._urlOriginCache.delete(oldest);
      }
      this._urlOriginCache.set(url, origin);
    }
    if (!ticket) return;
    if (this._urlTicketCache.has(url)) this._urlTicketCache.delete(url);
    else if (this._urlTicketCache.size >= KomiicSource._TICKET_MAX_URLS) {
      const oldest = this._urlTicketCache.keys().next().value;
      if (oldest !== undefined) this._urlTicketCache.delete(oldest);
    }
    this._urlTicketCache.set(url, { ticket: ticket, ts: Date.now() });
  }

  _getCachedUrlTicket(url) {
    const entry = this._urlTicketCache.get(url);
    if (!entry) return "";
    if (Date.now() - entry.ts > KomiicSource._TICKET_TTL_MS) {
      this._urlTicketCache.delete(url);
      return "";
    }
    this._urlTicketCache.delete(url);
    this._urlTicketCache.set(url, entry);
    return entry.ticket;
  }

  _buildPageImages(entries, origin) {
    const referer = origin + "/";
    return entries.map((item) => {
      const headers = item.ticket
        ? { "X-Image-Ticket": item.ticket, Referer: referer }
        : { Referer: referer };
      const out = {
        url: item.url,
        referer: referer,
        headers: headers,
      };
      if (item.width > 0) out.width = item.width;
      if (item.height > 0) out.height = item.height;
      return out;
    });
  }

  // CONSTRAINT: 保持 requiresBrowser=false，不调用 Browser.getCookies；
  // 宿主 completeWebviewLoginByHost 会在调用 onLoginSuccess 前自动将白名单 Cookie 隔离回灌。
  account = {
    loginWithWebview: {
      url: "/login",
      onLoginSuccess: async () => {
        this._detailCache.clear();
        this._chapterTicketCache.clear();
        this._urlTicketCache.clear();
      },
    },
    logout: async () => {
      const origin = this._resolveOrigin();
      if (Network.deleteCookies) await Network.deleteCookies(origin);
      this._detailCache.clear();
      this._chapterTicketCache.clear();
      this._urlTicketCache.clear();
    },
  };

  discover = {
    tabs: [
      {
        id: "hot",
        title: "热门排行",
        supportsPagination: true,
        filters: [
          {
            key: "orderBy",
            label: "排序",
            default: "MONTH_VIEWS",
            options: [
              { value: "MONTH_VIEWS", label: "本月热门" },
              { value: "VIEWS", label: "总人气" },
              { value: "MONTH_FAVORITES", label: "本月收藏" },
              { value: "DATE_CREATED", label: "最新上架" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const limit = KomiicSource._PAGE_SIZE;
          const allowed = new Set(["MONTH_VIEWS", "VIEWS", "MONTH_FAVORITES", "DATE_CREATED"]);
          const rawOrder = String((filters && filters.orderBy) || "MONTH_VIEWS");
          const orderBy = allowed.has(rawOrder) ? rawOrder : "MONTH_VIEWS";
          const data = await this._gql(KomiicSource._HOT_QUERY, {
            limit: limit,
            offset: (p - 1) * limit,
            orderBy: orderBy,
          });
          const rawList = Array.isArray(data.hotComics) ? data.hotComics : [];
          const comics = rawList.map((o) => this._toComic(o)).filter(Boolean);
          const hasMore = rawList.length >= limit;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        },
      },
      {
        id: "recent",
        title: "最近更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const limit = KomiicSource._PAGE_SIZE;
          const data = await this._gql(KomiicSource._RECENT_QUERY, {
            limit: limit,
            offset: (p - 1) * limit,
          });
          const rawList = Array.isArray(data.recentUpdate) ? data.recentUpdate : [];
          const comics = rawList.map((o) => this._toComic(o)).filter(Boolean);
          const hasMore = rawList.length >= limit;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        },
      },
      {
        id: "category",
        title: "分类浏览",
        supportsPagination: true,
        filters: [
          {
            key: "catId",
            label: "分类",
            default: "1",
            options: KomiicSource._CATEGORIES,
          },
          {
            key: "orderBy",
            label: "排序",
            default: "DATE_UPDATED",
            options: [
              { value: "DATE_UPDATED", label: "最近更新" },
              { value: "VIEWS", label: "总人气" },
              { value: "FAVORITE_COUNT", label: "最多收藏" },
              { value: "MONTH_VIEWS", label: "本月热门" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const limit = KomiicSource._PAGE_SIZE;
          const catId = String((filters && filters.catId) || "1").trim() || "1";
          const allowed = new Set(["DATE_UPDATED", "VIEWS", "FAVORITE_COUNT", "MONTH_VIEWS"]);
          const rawOrder = String((filters && filters.orderBy) || "DATE_UPDATED");
          const orderBy = allowed.has(rawOrder) ? rawOrder : "DATE_UPDATED";
          const data = await this._gql(KomiicSource._BY_CAT_QUERY, {
            catId: [catId],
            limit: limit,
            offset: (p - 1) * limit,
            orderBy: orderBy,
          });
          const rawList = Array.isArray(data.comicByCategories) ? data.comicByCategories : [];
          const comics = rawList.map((o) => this._toComic(o, false)).filter(Boolean);
          const hasMore = rawList.length >= limit;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        },
      },
      {
        id: "h_site",
        title: "限制级 (H站)",
        supportsPagination: true,
        filters: [
          {
            key: "orderBy",
            label: "榜单",
            default: "MONTH_VIEWS",
            options: [
              { value: "MONTH_VIEWS", label: "本月热门" },
              { value: "RECENT", label: "最近更新" },
              { value: "VIEWS", label: "总人气" },
              { value: "MONTH_FAVORITES", label: "本月收藏" },
              { value: "DATE_CREATED", label: "最新上架" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const limit = KomiicSource._PAGE_SIZE;
          const hOrigin = this._resolveHOrigin();
          const rawOrder = String((filters && filters.orderBy) || "MONTH_VIEWS");
          let rawList;
          if (rawOrder === "RECENT") {
            const data = await this._gql(
              KomiicSource._RECENT_QUERY,
              { limit: limit, offset: (p - 1) * limit },
              hOrigin,
            );
            rawList = Array.isArray(data.recentUpdate) ? data.recentUpdate : [];
          } else {
            const allowed = new Set(["MONTH_VIEWS", "VIEWS", "MONTH_FAVORITES", "DATE_CREATED"]);
            const orderBy = allowed.has(rawOrder) ? rawOrder : "MONTH_VIEWS";
            const data = await this._gql(
              KomiicSource._HOT_QUERY,
              { limit: limit, offset: (p - 1) * limit, orderBy: orderBy },
              hOrigin,
            );
            rawList = Array.isArray(data.hotComics) ? data.hotComics : [];
          }
          const comics = rawList.map((o) => this._toComic(o, true)).filter(Boolean);
          const hasMore = rawList.length >= limit;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };
      const limit = KomiicSource._PAGE_SIZE;
      const includeAdult = this._includeAdult();
      const vars = {
        kw: kw,
        limit: limit,
        offset: (p - 1) * limit,
        adult: includeAdult,
      };
      if (!includeAdult) {
        const data = await this._gql(KomiicSource._SEARCH_QUERY, vars);
        const rawList = Array.isArray(data.searchComics) ? data.searchComics : [];
        const comics = rawList.map((o) => this._toComic(o, false)).filter(Boolean);
        const hasMore = rawList.length >= limit;
        return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
      }
      const hOrigin = this._resolveHOrigin();
      const [mainRes, hRes] = await Promise.all([
        this._gql(KomiicSource._SEARCH_QUERY, vars).catch(() => null),
        this._gql(KomiicSource._SEARCH_QUERY, vars, hOrigin).catch(() => null),
      ]);
      const mainRaw = mainRes && Array.isArray(mainRes.searchComics) ? mainRes.searchComics : [];
      const hRaw = hRes && Array.isArray(hRes.searchComics) ? hRes.searchComics : [];
      const comics = mainRaw
        .map((o) => this._toComic(o, false))
        .concat(hRaw.map((o) => this._toComic(o, true)))
        .filter(Boolean);
      const hasMore = mainRaw.length >= limit || hRaw.length >= limit;
      return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const route = this._parseComicRoute(id);
      if (!route.id) throw new Error("Komiic 漫画 ID 为空");
      const cacheKey = route.origin + "|" + route.id;
      if (!forceRefresh) {
        const cached = this._detailCache.get(cacheKey);
        if (cached && Date.now() - cached.ts <= 300000) return cached.value;
      }

      const [detailData, chaptersData] = await Promise.all([
        this._gql(KomiicSource._DETAIL_QUERY, { id: route.id }, route.origin),
        this._gql(KomiicSource._CHAPTERS_QUERY, { id: route.id }, route.origin),
      ]);
      const o = detailData && detailData.comicById;
      if (!o) throw new Error("Komiic 未找到该漫画信息：" + route.id);

      const authors = Array.isArray(o.authors)
        ? o.authors.map((a) => (a && a.name ? String(a.name).trim() : "")).filter(Boolean)
        : [];
      const tags = Array.isArray(o.categories)
        ? o.categories.map((c) => (c && c.name ? String(c.name).trim() : "")).filter(Boolean)
        : [];
      const chapters = this._formatChapters(chaptersData && chaptersData.chaptersByComicId);
      const cover = typeof o.imageUrl === "string" && /^https?:\/\//i.test(o.imageUrl.trim())
        ? o.imageUrl.trim()
        : "";

      const details = new ComicDetails({
        id: route.isH ? "h:" + route.id : route.id,
        title: String(o.title || route.id).trim(),
        cover: cover,
        author: authors.join(" / "),
        status: String(o.status || "").trim(),
        description: String(o.description || "").trim(),
        tags: tags,
        chapters: chapters,
      });

      if (this._detailCache.size >= 40) {
        const oldest = this._detailCache.keys().next().value;
        if (oldest !== undefined) this._detailCache.delete(oldest);
      }
      this._detailCache.set(cacheKey, { ts: Date.now(), value: details });
      return details;
    },

    loadEp: async (comicId, epId) => {
      const chapterId = String(epId || "").trim();
      if (!chapterId) throw new Error("Komiic 章节 ID 为空");
      const route = this._parseComicRoute(comicId);
      const origin = route.origin;
      const cacheKey = origin + "|" + chapterId;
      const cached = this._chapterTicketCache.get(cacheKey);
      if (cached && Date.now() - cached.ts <= KomiicSource._TICKET_TTL_MS) {
        this._chapterTicketCache.delete(cacheKey);
        this._chapterTicketCache.set(cacheKey, cached);
        return { images: this._buildPageImages(cached.entries, origin) };
      }

      const data = await this._gql(KomiicSource._TICKETS_QUERY, { c: chapterId }, origin);
      const rawList = Array.isArray(data.imageTicketsByChapterId)
        ? data.imageTicketsByChapterId
        : [];
      const entries = [];
      for (let i = 0; i < rawList.length; i++) {
        const item = rawList[i];
        const url = item && typeof item.url === "string" ? item.url.trim() : "";
        if (!/^https?:\/\//i.test(url)) continue;
        const ticket = item && typeof item.ticket === "string" ? item.ticket.trim() : "";
        const w = Number(item && item.width);
        const h = Number(item && item.height);
        const width = Number.isFinite(w) && w > 0 ? Math.round(w) : 0;
        const height = Number.isFinite(h) && h > 0 ? Math.round(h) : 0;
        entries.push({ url: url, ticket: ticket, width: width, height: height });
        this._cacheUrlTicket(url, ticket, origin);
      }
      if (entries.length === 0) {
        throw new Error("Komiic 未获取到章节图片（可能是配额耗尽或需要登录）");
      }

      if (this._chapterTicketCache.size >= KomiicSource._TICKET_MAX_CHAPTERS) {
        const oldest = this._chapterTicketCache.keys().next().value;
        if (oldest !== undefined) this._chapterTicketCache.delete(oldest);
      }
      this._chapterTicketCache.set(cacheKey, { ts: Date.now(), entries: entries });
      return { images: this._buildPageImages(entries, origin) };
    },

    onImageLoad: async (url) => {
      const origin = this._urlOriginCache.get(url) || this._resolveOrigin();
      const ticket = this._getCachedUrlTicket(url);
      const headers = ticket
        ? { "X-Image-Ticket": ticket, Referer: origin + "/" }
        : { Referer: origin + "/" };
      return new ImageLoadingConfig({ url: url, headers: headers });
    },
  };
}
