const QUERY_MAP = {
  all: "프로야구",
  kbo: "KBO",
  fa: "프로야구 FA",
  foreign: "프로야구 외국인 선수",
  두산: "두산 베어스",
  LG: "LG 트윈스",
  키움: "키움 히어로즈",
  SSG: "SSG 랜더스",
  KT: "KT 위즈",
  삼성: "삼성 라이온즈",
  롯데: "롯데 자이언츠",
  한화: "한화 이글스",
  NC: "NC 다이노스",
  KIA: "KIA 타이거즈",
};

const TITLE_DICE_DUP = 0.62;
const CACHE_TTL_SEC = 180;

function hashId(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function normTitle(s) {
  return String(s || "")
    .replace(/\(종합\)|\(속보\)|\[속보\]|\[종합\]/g, "")
    .replace(/[^0-9A-Za-z가-힣]/g, "")
    .toLowerCase();
}

function bigrams(s) {
  const n = normTitle(s);
  const out = new Set();
  if (n.length < 2) {
    if (n) out.add(n);
    return out;
  }
  for (let i = 0; i < n.length - 1; i++) {
    out.add(n.slice(i, i + 2));
  }
  return out;
}

function dice(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  return (2 * inter) / (a.size + b.size);
}

function kstISO(tsSec) {
  const d = new Date((tsSec + 9 * 3600) * 1000);
  return d.toISOString().slice(0, 19) + "+09:00";
}

function decodeHtml(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function extractArticles(html, key, nowSec) {
  const re = /href="(https?:\/\/(?:m\.)?sports(?:\.news)?\.naver\.com\/(?:kbaseball|baseball)\/article\/\d+\/\d+|https?:\/\/n\.news\.naver\.com\/mnews\/article\/\d+\/\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  const seen = new Set();
  const raw = [];
  let m;

  while ((m = re.exec(html)) !== null) {
    const link = m[1].split("?")[0];
    if (seen.has(link)) continue;
    const title = decodeHtml(
      m[2]
        .replace(/<[^>]*>/g, " ")
        .replace(/새 창 열림/g, "")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (title.length < 8) continue;
    seen.add(link);
    raw.push({
      id: hashId(`${title}|${link}`),
      title,
      link,
      source: "네이버 스포츠",
      published: kstISO(nowSec),
      ts: nowSec,
      q: key,
      dups: 0,
    });
  }

  // 제목 2-gram Dice 유사도 중복 묶기 (클라이언트 로직과 동일 기준)
  const clusters = [];
  for (const it of raw) {
    const bg = bigrams(it.title);
    let hit = null;
    for (const c of clusters) {
      if (dice(c._bg, bg) >= TITLE_DICE_DUP) {
        hit = c;
        break;
      }
    }
    if (hit) {
      hit.dups = (hit.dups || 0) + 1;
    } else {
      clusters.push({ ...it, _bg: bg });
    }
  }

  return clusters.map(({ _bg, ...rest }) => rest);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/kbo") {
      const key = url.searchParams.get("key") || "all";
      const q = QUERY_MAP[key] || QUERY_MAP.all;
      const cacheKey = new Request(`https://cache.local/kbo?key=${encodeURIComponent(key)}`);
      const cache = caches.default;

      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const target = `https://search.naver.com/search.naver?where=news&query=${encodeURIComponent(q)}&sort=1`;
      let upstream;
      try {
        upstream = await fetch(target, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept-Language": "ko-KR,ko;q=0.9",
          },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: `upstream fetch error: ${err.message}`, items: [] }),
          {
            status: 502,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          }
        );
      }

      if (!upstream.ok) {
        return new Response(
          JSON.stringify({ error: `upstream HTTP ${upstream.status}`, items: [] }),
          {
            status: 502,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          }
        );
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const html = await upstream.text();
      const items = extractArticles(html, key, nowSec);

      const res = new Response(
        JSON.stringify({
          key,
          fetchedAt: kstISO(nowSec),
          count: items.length,
          items,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": `public, max-age=60, s-maxage=${CACHE_TTL_SEC}`,
          },
        }
      );

      if (items.length > 0) {
        ctx.waitUntil(cache.put(cacheKey, res.clone()));
      }
      return res;
    }

    return env.ASSETS.fetch(request);
  },
};
