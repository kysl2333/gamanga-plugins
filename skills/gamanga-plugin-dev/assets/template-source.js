// 示例原生插件骨架（可作为新插件起点，使用前请替换元信息与解析逻辑）

class TemplateSource extends ComicSource {
  name = "模板漫画";
  key = "template_source";
  version = "1.0.0";
  minAppVersion = "1.0.0";
  url = "https://example.com";

  capabilities = {
    requiresBrowser: false,
    strictGuard: true,
    coverRefererRequired: true,
    downloadSupported: true,
    matchDomainHints: ["example.com"],
    browserAllowedDomains: ["example.com"],
    mangaUrlTemplate: "/comic/{id}",
    searchUrlTemplate: "/search?q={keyword}",
  };

  _origin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "");
    return /^https?:\/\//i.test(custom) ? custom : this.url;
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最近更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const origin = this._origin();
          const res = await Network.get(`${origin}/list?page=${p}`, {
            Referer: `${origin}/`,
          });
          if (res.status !== 200) throw new Error(`请求失败: HTTP ${res.status}`);
          const doc = new HtmlDocument(res.body);
          const comics = doc.querySelectorAll(".comic-item").map((el) => {
            const a = el.querySelector("a");
            const img = el.querySelector("img");
            const href = a ? String(a.attributes["href"] || "") : "";
            const id = href.split("/").filter(Boolean).pop() || "";
            return new Comic({
              id,
              title: a ? a.text.trim() : "",
              cover: img ? (img.attributes["data-src"] || img.attributes["src"] || "") : "",
            });
          }).filter((c) => c.id && c.title);
          return { comics, hasMore: comics.length >= 20, maxPage: comics.length >= 20 ? p + 1 : p };
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const p = Math.max(1, Number(page || 1));
      const origin = this._origin();
      const res = await Network.get(
        `${origin}/search?q=${encodeURIComponent(keyword)}&page=${p}`,
        { Referer: `${origin}/` },
      );
      if (res.status !== 200) throw new Error(`搜索失败: HTTP ${res.status}`);
      return { comics: [], hasMore: false, maxPage: p };
    },
  };

  comic = {
    loadInfo: async (id, _forceRefresh) => {
      return new ComicDetails({
        id,
        title: id,
        cover: "",
        chapters: [],
      });
    },
    loadEp: async (_comicId, _epId) => {
      // 若接口返回图片像素尺寸，建议返回 { url, width, height, referer?, headers? }（1..65536 成对正整数）
      return { images: [] };
    },
    // 封面仅需 Referer 时不要定义 onThumbnailLoad（coverRefererRequired=true 由宿主零开销自动附头）
    onImageLoad: async (url) => new ImageLoadingConfig({
      url,
      headers: { Referer: `${this._origin()}/` },
    }),
  };
}
