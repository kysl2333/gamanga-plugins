// MangaDex（官方 API v5）Gamanga 原生完全版插件
/**
 * MangaDex 专用插件（Gamanga Native Edition）
 * 基于 MangaDex Official API v5：零浏览器直连、多语言分组归并、Data Saver 省流与限流退避。
 */
class MangaDexDedicatedSource extends ComicSource {
    name = "G-MangaDex";
    key = "g-mangadex";
    version = "1.0.0";
    minAppVersion = "1.0.0";
    url = "https://mangadex.org";

    apiBase = "https://api.mangadex.org";
    uploadsBase = "https://uploads.mangadex.org";
    ua = "Gamanga-MangaDex-Plugin/1.0.0";

    settings = {
        chapterLanguages: {
            title: "章节显示语言",
            type: "select",
            options: [
                { value: "all", text: "全部语言（按国家/语言分组）" },
                { value: "zh,zh-hk", text: "仅中文（简中 + 繁中）" },
                { value: "zh", text: "仅简体中文 (CN)" },
                { value: "zh-hk", text: "仅繁體中文 (TW/HK)" },
                { value: "en", text: "仅 English (EN)" },
                { value: "ja", text: "仅 日本語 (JP)" },
                { value: "zh,zh-hk,en,ja", text: "中 / 英 / 日" },
            ],
            default: "all",
        },
        imageQuality: {
            title: "阅读/下载画质",
            type: "select",
            options: [
                { value: "data", text: "原图无损（Data）" },
                { value: "data-saver", text: "省流压缩（Data Saver，加载更快）" },
            ],
            default: "data",
        },
        contentRating: {
            title: "内容分级范围",
            type: "select",
            options: [
                { value: "safe,suggestive", text: "常规（Safe + Suggestive）" },
                { value: "safe", text: "仅全年龄（Safe）" },
                { value: "safe,suggestive,erotica", text: "包含 Erotica" },
                { value: "safe,suggestive,erotica,pornographic", text: "全部分级（含 NSFW）" },
            ],
            default: "safe,suggestive",
        },
        coverSize: {
            title: "列表封面清晰度",
            type: "select",
            options: [
                { value: "256", text: "极速缩略（256px）" },
                { value: "512", text: "高清封面（512px）" },
            ],
            default: "256",
        },
    };

    langLabels = {
        "zh": "简体中文 (CN)",
        "zh-hk": "繁體中文 (TW/HK)",
        "zh-ro": "中文拼音 (ZH-RO)",
        "en": "English (EN)",
        "ja": "日本語 (JP)",
        "ja-ro": "Romaji (JA-RO)",
        "ko": "한국어 (KR)",
        "es": "Español (ES)",
        "es-la": "Español LA (ES-LA)",
        "fr": "Français (FR)",
        "de": "Deutsch (DE)",
        "ru": "Русский (RU)",
        "pt-br": "Português BR (PT-BR)",
        "id": "Bahasa Indonesia (ID)",
        "vi": "Tiếng Việt (VI)",
        "th": "ภาษาไทย (TH)",
    };

    langPriority = ["zh", "zh-hk", "en", "ja", "ko"];

    _apiHeaders() {
        return {
            "Accept": "application/json",
            "User-Agent": this.ua,
        };
    }

    async _apiGet(path, params) {
        const base = (this.loadSetting("base_url") || this.apiBase).replace(/\/+$/, "");
        const query = [];
        if (params) {
            for (const [k, v] of Object.entries(params)) {
                if (v === null || v === undefined || v === "") continue;
                if (Array.isArray(v)) {
                    for (const item of v) {
                        if (item !== null && item !== undefined && item !== "") {
                            query.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
                        }
                    }
                } else {
                    query.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
                }
            }
        }
        const url = query.length > 0 ? `${base}${path}?${query.join("&")}` : `${base}${path}`;

        // 遇到 429 限流时最多退避重试 2 次
        for (let attempt = 0; attempt < 3; attempt++) {
            const res = await Network.get(url, this._apiHeaders());
            if (res.status === 429 && attempt < 2) {
                const retryAfter = parseInt((res.headers && (res.headers["retry-after"] || res.headers["Retry-After"])) || "1", 10);
                const waitMs = Math.min(Math.max(isNaN(retryAfter) ? 1000 : retryAfter * 1000, 800), 4000);
                await new Promise((r) => setTimeout(r, waitMs));
                continue;
            }
            if (res.status < 200 || res.status >= 300) {
                throw new Error(`MangaDex API 请求失败（HTTP ${res.status}）`);
            }
            return JSON.parse(res.body);
        }
        throw new Error("MangaDex API 触发限流，请稍后重试");
    }

    _ratings() {
        const raw = this.loadSetting("contentRating") || "safe,suggestive";
        return raw.split(",").map((s) => s.trim()).filter(Boolean);
    }

    _pickLocalized(obj, fallback = "") {
        if (!obj || typeof obj !== "object") return fallback;
        for (const key of ["zh", "zh-hk", "en", "ja-ro", "ja"]) {
            if (obj[key] && String(obj[key]).trim()) return String(obj[key]).trim();
        }
        const first = Object.values(obj).find((v) => v && String(v).trim());
        return first ? String(first).trim() : fallback;
    }

    _coverUrl(manga, preferSize) {
        const rel = (manga.relationships || []).find((r) => r.type === "cover_art" && r.attributes && r.attributes.fileName);
        if (!rel) return "";
        const size = preferSize || (this.loadSetting("coverSize") || "256");
        const suffix = size === "512" ? ".512.jpg" : ".256.jpg";
        return `${this.uploadsBase}/covers/${manga.id}/${rel.attributes.fileName}${suffix}`;
    }

    _toComic(manga) {
        const attr = manga.attributes || {};
        const title = this._pickLocalized(attr.title, manga.id);
        const authors = (manga.relationships || [])
            .filter((r) => (r.type === "author" || r.type === "artist") && r.attributes && r.attributes.name)
            .map((r) => r.attributes.name);
        const tags = (attr.tags || [])
            .map((t) => this._pickLocalized(t.attributes && t.attributes.name))
            .filter(Boolean)
            .slice(0, 6);
        const statusMap = { ongoing: "连载中", completed: "已完结", hiatus: "休刊", cancelled: "已取消" };
        const status = statusMap[attr.status] || attr.status || "";
        return new Comic({
            id: manga.id,
            title,
            subTitle: authors[0] || status,
            cover: this._coverUrl(manga),
            tags,
            description: this._pickLocalized(attr.description, ""),
        });
    }

    explore = [
        {
            title: "热门排行",
            type: "multiPageComicList",
            load: async (page) => {
                const limit = 24;
                const offset = Math.max(0, (page - 1) * limit);
                const data = await this._apiGet("/manga", {
                    limit,
                    offset,
                    "includes[]": ["cover_art", "author"],
                    "contentRating[]": this._ratings(),
                    "order[followedCount]": "desc",
                    hasAvailableChapters: "true",
                });
                const comics = (data.data || []).map((m) => this._toComic(m));
                const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
                return { comics, maxPage };
            },
        },
        {
            title: "最近更新",
            type: "multiPageComicList",
            load: async (page) => {
                const limit = 24;
                const offset = Math.max(0, (page - 1) * limit);
                const data = await this._apiGet("/manga", {
                    limit,
                    offset,
                    "includes[]": ["cover_art", "author"],
                    "contentRating[]": this._ratings(),
                    "order[latestUploadedChapter]": "desc",
                    hasAvailableChapters: "true",
                });
                const comics = (data.data || []).map((m) => this._toComic(m));
                const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
                return { comics, maxPage };
            },
        },
        {
            title: "高分佳作",
            type: "multiPageComicList",
            load: async (page) => {
                const limit = 24;
                const offset = Math.max(0, (page - 1) * limit);
                const data = await this._apiGet("/manga", {
                    limit,
                    offset,
                    "includes[]": ["cover_art", "author"],
                    "contentRating[]": this._ratings(),
                    "order[rating]": "desc",
                    hasAvailableChapters: "true",
                });
                const comics = (data.data || []).map((m) => this._toComic(m));
                const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
                return { comics, maxPage };
            },
        },
        {
            title: "中文热门",
            type: "multiPageComicList",
            load: async (page) => {
                const limit = 24;
                const offset = Math.max(0, (page - 1) * limit);
                const data = await this._apiGet("/manga", {
                    limit,
                    offset,
                    "includes[]": ["cover_art", "author"],
                    "contentRating[]": this._ratings(),
                    "availableTranslatedLanguage[]": ["zh", "zh-hk"],
                    "order[followedCount]": "desc",
                });
                const comics = (data.data || []).map((m) => this._toComic(m));
                const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
                return { comics, maxPage };
            },
        },
    ];

    category = {
        title: "受众与原作语言",
        parts: [
            {
                name: "受众分类",
                type: "fixed",
                categories: ["少年 (Shounen)", "青年 (Seinen)", "少女 (Shoujo)", "女性 (Josei)", "日漫 (JP)", "韩漫 (KR)", "国漫 (CN)"],
                itemType: "category",
                categoryParams: ["demo:shounen", "demo:seinen", "demo:shoujo", "demo:josei", "orig:ja", "orig:ko", "orig:zh"],
            },
        ],
    };

    categoryComics = {
        load: async (category, param, options, page) => {
            const limit = 24;
            const offset = Math.max(0, (page - 1) * limit);
            const params = {
                limit,
                offset,
                "includes[]": ["cover_art", "author"],
                "contentRating[]": this._ratings(),
                "order[followedCount]": options && options[0] === "latest" ? undefined : "desc",
                "order[latestUploadedChapter]": options && options[0] === "latest" ? "desc" : undefined,
                hasAvailableChapters: "true",
            };
            if (param && param.startsWith("demo:")) {
                params["publicationDemographic[]"] = [param.slice(5)];
            } else if (param && param.startsWith("orig:")) {
                params["originalLanguage[]"] = [param.slice(5)];
            }
            const data = await this._apiGet("/manga", params);
            const comics = (data.data || []).map((m) => this._toComic(m));
            const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
            return { comics, maxPage };
        },
        optionList: [
            {
                options: ["popular-按人气", "latest-按更新"],
            },
        ],
    };

    search = {
        load: async (keyword, options, page) => {
            const limit = 24;
            const offset = Math.max(0, (page - 1) * limit);
            const params = {
                title: keyword,
                limit,
                offset,
                "includes[]": ["cover_art", "author"],
                "contentRating[]": this._ratings(),
                "order[relevance]": "desc",
            };
            if (options && options[0] && options[0] !== "all") {
                params["availableTranslatedLanguage[]"] = options[0].split(",");
            }
            const data = await this._apiGet("/manga", params);
            const comics = (data.data || []).map((m) => this._toComic(m));
            const maxPage = Math.min(Math.ceil((data.total || 0) / limit) || 1, 100);
            return { comics, maxPage };
        },
        optionList: [
            {
                label: "译文语言",
                options: ["all-全部语言", "zh,zh-hk-仅中文", "en-仅英文", "ja-仅日文"],
            },
        ],
    };

    comic = {
        loadInfo: async (id) => {
            const detailRes = await this._apiGet(`/manga/${encodeURIComponent(id)}`, {
                "includes[]": ["cover_art", "author", "artist"],
            });
            const manga = detailRes.data;
            const attr = manga.attributes || {};
            const title = this._pickLocalized(attr.title, id);
            const cover = this._coverUrl(manga, "512");
            const authors = (manga.relationships || [])
                .filter((r) => r.type === "author" && r.attributes && r.attributes.name)
                .map((r) => r.attributes.name);
            const artists = (manga.relationships || [])
                .filter((r) => r.type === "artist" && r.attributes && r.attributes.name)
                .map((r) => r.attributes.name);
            const tagNames = (attr.tags || [])
                .map((t) => this._pickLocalized(t.attributes && t.attributes.name))
                .filter(Boolean);

            // 分页拉取全部章节（最多拉取 2000 话，防止超长连载截断）
            const langSetting = this.loadSetting("chapterLanguages") || "all";
            const langFilter = langSetting === "all" ? null : langSetting.split(",").map((s) => s.trim()).filter(Boolean);
            const allChapters = [];
            let offset = 0;
            const pageLimit = 500;
            for (let page = 0; page < 4; page++) {
                const feedParams = {
                    limit: pageLimit,
                    offset,
                    "includes[]": ["scanlation_group"],
                    "contentRating[]": ["safe", "suggestive", "erotica", "pornographic"],
                    "order[volume]": "asc",
                    "order[chapter]": "asc",
                    includeEmptyPages: "0",
                    includeFuturePublishAt: "0",
                };
                if (langFilter && langFilter.length > 0) {
                    feedParams["translatedLanguage[]"] = langFilter;
                }
                const feed = await this._apiGet(`/manga/${encodeURIComponent(id)}/feed`, feedParams);
                const list = feed.data || [];
                allChapters.push(...list);
                offset += list.length;
                if (list.length < pageLimit || offset >= (feed.total || 0)) break;
            }

            // 按语言/国家归并分组：同一语言的所有章节（含多汉化组）归入同一个语言组
            const byLang = new Map();
            for (const ch of allChapters) {
                const ca = ch.attributes || {};
                // 跳过纯外链无图章节（如官方外跳链接）
                if (ca.externalUrl && (!ca.pages || ca.pages <= 0)) continue;
                const lang = (ca.translatedLanguage || "unknown").toLowerCase();
                if (!byLang.has(lang)) byLang.set(lang, []);
                byLang.get(lang).push(ch);
            }

            const sortedLangs = Array.from(byLang.keys()).sort((a, b) => {
                const ia = this.langPriority.indexOf(a);
                const ib = this.langPriority.indexOf(b);
                if (ia !== -1 && ib !== -1) return ia - ib;
                if (ia !== -1) return -1;
                if (ib !== -1) return 1;
                return a.localeCompare(b);
            });

            const groupedChapters = {};
            for (const lang of sortedLangs) {
                const groupLabel = this.langLabels[lang] || lang.toUpperCase();
                const map = {};
                const list = byLang.get(lang) || [];
                for (const ch of list) {
                    const ca = ch.attributes || {};
                    const volPart = ca.volume ? `Vol.${ca.volume} ` : "";
                    const chPart = ca.chapter ? `Ch.${ca.chapter}` : "Oneshot";
                    const titlePart = ca.title ? ` - ${ca.title}` : "";
                    const groupRel = (ch.relationships || []).find((r) => r.type === "scanlation_group" && r.attributes && r.attributes.name);
                    const groupSuffix = groupRel ? ` [${groupRel.attributes.name}]` : "";
                    map[ch.id] = `${volPart}${chPart}${titlePart}${groupSuffix}`.trim();
                }
                if (Object.keys(map).length > 0) {
                    groupedChapters[groupLabel] = map;
                }
            }

            const statusMap = { ongoing: "连载中", completed: "已完结", hiatus: "休刊", cancelled: "已取消" };
            const tagsObj = {
                "作者": authors.length > 0 ? authors : artists,
                "状态": [statusMap[attr.status] || attr.status || "未知"],
                "标签": tagNames,
            };

            return new ComicDetails({
                title,
                cover,
                description: this._pickLocalized(attr.description, ""),
                tags: tagsObj,
                chapters: groupedChapters,
                updateTime: attr.updatedAt ? String(attr.updatedAt).slice(0, 10) : "",
            });
        },

        loadEp: async (comicId, epId) => {
            const res = await this._apiGet(`/at-home/server/${encodeURIComponent(epId)}`);
            const baseUrl = (res.baseUrl || "").replace(/\/+$/, "");
            const ch = res.chapter || {};
            const hash = ch.hash || "";
            const quality = this.loadSetting("imageQuality") || "data";
            const useSaver = quality === "data-saver" && Array.isArray(ch.dataSaver) && ch.dataSaver.length > 0;
            const folder = useSaver ? "data-saver" : "data";
            const files = useSaver ? ch.dataSaver : (ch.data || []);
            if (!baseUrl || !hash || !Array.isArray(files) || files.length === 0) {
                throw new Error("该章节暂无可用图片（可能为外链章节或尚未同步完成）");
            }
            return {
                images: files.map((file) => `${baseUrl}/${folder}/${hash}/${file}`),
            };
        },

        onImageLoad: (url) => ({
            url,
            headers: {
                "User-Agent": this.ua,
                "Referer": "https://mangadex.org/",
            },
        }),

        onThumbnailLoad: (url) => ({
            url,
            headers: {
                "User-Agent": this.ua,
                "Referer": "https://mangadex.org/",
            },
        }),
    };
}