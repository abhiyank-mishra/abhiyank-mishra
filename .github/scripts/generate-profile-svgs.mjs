import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USERNAME = process.env.GITHUB_USERNAME || "abhiyank-mishra";
const TOKEN = process.env.GITHUB_TOKEN;
const STREAK_OUT = process.env.STREAK_OUT || path.join("assets", "streak.svg");
const STATS_OUT = process.env.STATS_OUT || path.join("assets", "stats.svg");

async function graphql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "profile-svg-generator",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatShortDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

async function fetchProfileData(login) {
  const overview = await graphql(
    `query($login: String!) {
      user(login: $login) {
        followers { totalCount }
        pullRequests(states: [OPEN, CLOSED, MERGED]) { totalCount }
        contributionsCollection {
          contributionYears
          contributionCalendar {
            totalContributions
          }
        }
        repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
          totalCount
          nodes {
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name }
              }
            }
          }
        }
      }
    }`,
    { login }
  );

  const user = overview.user;
  const years = user.contributionsCollection.contributionYears || [];
  const dayMap = new Map();

  for (const year of years) {
    const colData = await graphql(
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            contributionCalendar {
              weeks {
                contributionDays {
                  date
                  contributionCount
                }
              }
            }
          }
        }
      }`,
      {
        login,
        from: `${year}-01-01T00:00:00Z`,
        to: `${year}-12-31T23:59:59Z`,
      }
    );

    const weeks =
      colData.user.contributionsCollection.contributionCalendar.weeks || [];
    for (const w of weeks) {
      for (const d of w.contributionDays) {
        dayMap.set(d.date, d.contributionCount);
      }
    }
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const days = [...dayMap.entries()]
    .filter(([date]) => date <= todayIso)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, count }));

  const langBytes = new Map();
  let totalStars = 0;
  for (const repo of user.repositories.nodes || []) {
    totalStars += repo.stargazerCount || 0;
    for (const edge of repo.languages?.edges || []) {
      const name = edge.node?.name;
      if (!name) continue;
      langBytes.set(name, (langBytes.get(name) || 0) + (edge.size || 0));
    }
  }

  const totalBytes = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
  const topLangs = [...langBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, bytes]) => ({
      name,
      pct: ((bytes / totalBytes) * 100).toFixed(1),
    }));

  const stats = computeStreak(days);
  const lastYearTotal =
    user.contributionsCollection.contributionCalendar.totalContributions ||
    days.slice(-365).reduce((sum, d) => sum + d.count, 0);

  return {
    streak: {
      ...stats,
      lastYearTotal,
    },
    metrics: {
      totalContributions: stats.total,
      lastYearTotal,
      publicRepos: user.repositories.totalCount || 0,
      totalStars,
      pullRequests: user.pullRequests.totalCount || 0,
      followers: user.followers.totalCount || 0,
      topLangs,
    },
  };
}

export function computeStreak(days) {
  let total = 0;
  let firstActive = null;

  let longest = 0;
  let longestStart = null;
  let longestEnd = null;

  let run = 0;
  let runStart = null;

  for (const d of days) {
    total += d.count;
    if (d.count > 0) {
      if (!firstActive) firstActive = d.date;
      if (run === 0) runStart = d.date;
      run += 1;
      if (run >= longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = d.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }

  let current = 0;
  let currentStart = null;
  let currentEnd = null;

  if (days.length > 0) {
    const lastIdx =
      days[days.length - 1].count > 0 ? days.length - 1 : days.length - 2;
    for (let i = lastIdx; i >= 0; i--) {
      if (days[i].count > 0) {
        if (!currentEnd) currentEnd = days[i].date;
        currentStart = days[i].date;
        current += 1;
      } else {
        break;
      }
    }
  }

  const todayDate = days.length
    ? days[days.length - 1].date
    : new Date().toISOString().slice(0, 10);
  const recent14 = days.slice(-14);

  return {
    total,
    totalRange: firstActive ? `${formatDate(firstActive)} - Present` : "Present",
    current,
    currentRange:
      current > 0
        ? currentStart === currentEnd
          ? formatShortDate(currentEnd)
          : `${formatShortDate(currentStart)} - ${formatShortDate(currentEnd)}`
        : formatShortDate(todayDate),
    longest,
    longestRange:
      longest > 0 ? `${formatDate(longestStart)} - ${formatDate(longestEnd)}` : "—",
    recent14,
  };
}

export function renderStreakSvg(stats) {
  const maxRecent = Math.max(1, ...stats.recent14.map((d) => d.count));
  const barWidth = 31;
  const gap = 10;
  const startX = 148;
  const baseBottomY = 252;
  const maxBarH = 26;

  const points = [];
  const barsSvg = stats.recent14
    .map((d, idx) => {
      const h = d.count === 0 ? 3 : Math.max(6, Math.round((d.count / maxRecent) * maxBarH));
      const x = startX + idx * (barWidth + gap);
      const y = baseBottomY - h;
      const cx = x + barWidth / 2;
      points.push(`${cx},${y - 4}`);
      const fill =
        d.count === 0 ? "#242424" : d.count >= maxRecent * 0.65 ? "#FFFFFF" : "#9E9E9E";
      const delay = (0.15 + idx * 0.04).toFixed(2);
      return `<rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="2" fill="${fill}">
      <animate attributeName="height" from="0" to="${h}" dur="0.45s" begin="${delay}s" fill="freeze"/>
      <animate attributeName="y" from="${baseBottomY}" to="${y}" dur="0.45s" begin="${delay}s" fill="freeze"/>
    </rect>`;
    })
    .join("\n    ");

  const ticksSvg = Array.from({ length: 36 }, (_, i) => {
    const angle = (i * 10 * Math.PI) / 180;
    const r1 = i % 3 === 0 ? 59 : 61;
    const r2 = 65;
    const x1 = (430 + r1 * Math.cos(angle)).toFixed(1);
    const y1 = (104 + r1 * Math.sin(angle)).toFixed(1);
    const x2 = (430 + r2 * Math.cos(angle)).toFixed(1);
    const y2 = (104 + r2 * Math.sin(angle)).toFixed(1);
    const stroke = i % 3 === 0 ? "#666666" : "#2D2D2D";
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="1.1"/>`;
  }).join("\n      ");

  const ratio =
    stats.current > 0
      ? Math.min(1, Math.max(0.18, stats.current / Math.max(stats.longest, 30)))
      : 0.16;
  const ringCircumference = 308;
  const targetOffset = Math.round(ringCircumference * (1 - ratio));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="276" viewBox="0 0 860 276" fill="none">
  <style>
    .sans { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace; }

    .dial-spin { transform-origin: 430px 104px; animation: spin 42s linear infinite; }
    .scanner-arc { transform-origin: 430px 104px; animation: spin 6s linear infinite; }
    .ring-fill {
      stroke-dasharray: ${ringCircumference};
      stroke-dashoffset: ${targetOffset};
      animation: drawArc 1.2s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .trend-line {
      stroke-dasharray: 820;
      stroke-dashoffset: 0;
      animation: drawTrend 1.4s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .flame { animation: pulse 2.2s ease-in-out infinite; }

    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes drawArc {
      from { stroke-dashoffset: ${ringCircumference}; }
      to   { stroke-dashoffset: ${targetOffset}; }
    }
    @keyframes drawTrend {
      from { stroke-dashoffset: 820; }
      to   { stroke-dashoffset: 0; }
    }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
  </style>

  <!-- Outer Frame -->
  <rect x="1" y="1" width="858" height="274" rx="16" fill="#050505" stroke="#242424" stroke-width="1.2"/>

  <!-- Header Strip -->
  <text x="24" y="27" class="mono" font-size="10" letter-spacing="2" fill="#8A8A8A">CHRONOGRAPH // STREAK ENGINE</text>
  <text x="836" y="27" text-anchor="end" class="mono" font-size="10" letter-spacing="1.6" fill="#D4D4D4">365D TOTAL: ${(stats.lastYearTotal || 0).toLocaleString("en-US")}</text>

  <!-- Left Recessed Card -->
  <g>
    <rect x="20" y="42" width="246" height="148" rx="12" fill="#0B0B0B" stroke="#222222" stroke-width="1"/>
    <text x="143" y="68" text-anchor="middle" class="mono" font-size="10.5" letter-spacing="1.8" fill="#8A8A8A">TOTAL CONTRIBUTIONS</text>
    <text x="143" y="118" text-anchor="middle" class="sans" font-size="40" font-weight="900" fill="#FFFFFF">${stats.total.toLocaleString("en-US")}</text>
    <text x="143" y="148" text-anchor="middle" class="mono" font-size="11" fill="#B5B5B5">${stats.totalRange}</text>
    <rect x="115" y="164" width="56" height="2" rx="1" fill="#3A3A3A"/>
  </g>

  <!-- Center Chronograph Dial -->
  <g>
    <g class="dial-spin">
      ${ticksSvg}
    </g>
    <circle class="scanner-arc" cx="430" cy="104" r="56" stroke="#FFFFFF" stroke-width="1.2" stroke-opacity="0.35" stroke-dasharray="26 326"/>
    <circle cx="430" cy="104" r="49" stroke="#1E1E1E" stroke-width="4.5"/>
    <circle class="ring-fill" cx="430" cy="104" r="49" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" transform="rotate(-90 430 104)"/>

    <circle cx="430" cy="54" r="10" fill="#050505"/>
    <path class="flame" d="M430 45C430 45 435 49.5 435 54C435 56.8 432.8 59 430 59C427.2 59 425 56.8 425 54C425 51.8 426.4 49.7 427.6 48.6C427.6 48.6 427.9 50.6 429.2 50.6C430.5 50.6 430 45 430 45Z" fill="#FFFFFF"/>

    <text x="430" y="115" text-anchor="middle" class="sans" font-size="36" font-weight="900" fill="#FFFFFF">${stats.current}</text>
    <text x="430" y="182" text-anchor="middle" class="mono" font-size="11" font-weight="700" letter-spacing="2" fill="#FFFFFF">CURRENT STREAK</text>
    <text x="430" y="198" text-anchor="middle" class="mono" font-size="10.5" fill="#8A8A8A">${stats.currentRange}</text>
  </g>

  <!-- Right Recessed Card -->
  <g>
    <rect x="594" y="42" width="246" height="148" rx="12" fill="#0B0B0B" stroke="#222222" stroke-width="1"/>
    <text x="717" y="68" text-anchor="middle" class="mono" font-size="10.5" letter-spacing="1.8" fill="#8A8A8A">LONGEST STREAK</text>
    <text x="717" y="118" text-anchor="middle" class="sans" font-size="40" font-weight="900" fill="#FFFFFF">${stats.longest}</text>
    <text x="717" y="148" text-anchor="middle" class="mono" font-size="11" fill="#B5B5B5">${stats.longestRange}</text>
    <rect x="689" y="164" width="56" height="2" rx="1" fill="#3A3A3A"/>
  </g>

  <!-- Bottom 14-Day Velocity Wave -->
  <line x1="20" y1="208" x2="840" y2="208" stroke="#181818" stroke-width="1"/>
  <text x="24" y="240" class="mono" font-size="10" letter-spacing="1.8" fill="#8A8A8A">14D PULSE</text>
  <g>
    ${barsSvg}
    <polyline class="trend-line" points="${points.join(" ")}" stroke="#FFFFFF" stroke-width="1.3" stroke-opacity="0.72" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </g>
  <text x="836" y="240" text-anchor="end" class="mono" font-size="10" letter-spacing="1.5" fill="#8A8A8A">GRAPHQL SYNC</text>
</svg>
`;
}

export function renderStatsSvg(metrics) {
  const shades = ["#FFFFFF", "#D4D4D4", "#999999", "#666666", "#3D3D3D"];
  const totalWidth = 376;

  let curX = 0;
  const masterSegments = metrics.topLangs
    .map((l, idx) => {
      const pctNum = Number(l.pct);
      const w =
        idx === metrics.topLangs.length - 1
          ? Math.max(8, totalWidth - curX)
          : Math.max(10, Math.round((pctNum / 100) * totalWidth));
      const x = curX;
      curX += w;
      return `<rect x="${x}" y="0" width="${Math.max(2, w - 2)}" height="8" rx="2" fill="${shades[idx]}"/>`;
    })
    .join("\n      ");

  const langRows = metrics.topLangs
    .map((l, idx) => {
      const y = idx * 24;
      const pctNum = Number(l.pct);
      const pctLabel = pctNum.toFixed(1);
      const barW = Math.min(180, Math.max(10, Math.round((pctNum / 100) * 180)));
      const delay = (0.15 + idx * 0.08).toFixed(2);
      return `<g transform="translate(0, ${y})">
        <circle cx="5" cy="7" r="3" fill="${shades[idx]}"/>
        <text x="16" y="11" class="mono" font-size="11" fill="#F0F0F0">${l.name}</text>
        <rect x="148" y="3" width="180" height="7" rx="3.5" fill="#161616"/>
        <rect x="148" y="3" width="${barW}" height="7" rx="3.5" fill="${shades[idx]}">
          <animate attributeName="width" from="0" to="${barW}" dur="0.65s" begin="${delay}s" fill="freeze"/>
        </rect>
        <text x="376" y="11" text-anchor="end" class="mono" font-size="10.5" fill="#A3A3A3">${pctLabel}%</text>
      </g>`;
    })
    .join("\n      ");

  const fourthLabel =
    metrics.pullRequests !== undefined ? "FOLLOWERS / PRS" : "FOLLOWERS";
  const fourthVal =
    metrics.pullRequests !== undefined
      ? `${metrics.followers} <tspan font-size="14" fill="#666666">/ ${metrics.pullRequests}</tspan>`
      : `${metrics.followers}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="228" viewBox="0 0 860 228" fill="none">
  <style>
    .sans { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace; }
  </style>

  <rect x="1" y="1" width="858" height="226" rx="16" fill="#050505" stroke="#242424" stroke-width="1.2"/>

  <!-- Left Half: System Metrics -->
  <g transform="translate(24, 24)">
    <text x="0" y="10" class="mono" font-size="10.5" letter-spacing="2" fill="#8A8A8A">SYSTEM METRICS // GITHUB</text>

    <g transform="translate(0, 26)">
      <rect x="0" y="0" width="186" height="68" rx="10" fill="#0B0B0B" stroke="#222222"/>
      <text x="16" y="24" class="mono" font-size="10" letter-spacing="1.4" fill="#8A8A8A">ALL-TIME COMMITS</text>
      <text x="16" y="52" class="sans" font-size="24" font-weight="800" fill="#FFFFFF">${metrics.totalContributions.toLocaleString("en-US")}</text>

      <rect x="198" y="0" width="186" height="68" rx="10" fill="#0B0B0B" stroke="#222222"/>
      <text x="214" y="24" class="mono" font-size="10" letter-spacing="1.4" fill="#8A8A8A">PUBLIC REPOS</text>
      <text x="214" y="52" class="sans" font-size="24" font-weight="800" fill="#FFFFFF">${metrics.publicRepos}</text>

      <rect x="0" y="80" width="186" height="68" rx="10" fill="#0B0B0B" stroke="#222222"/>
      <text x="16" y="104" class="mono" font-size="10" letter-spacing="1.4" fill="#8A8A8A">STARS EARNED</text>
      <text x="16" y="132" class="sans" font-size="24" font-weight="800" fill="#FFFFFF">${metrics.totalStars}</text>

      <rect x="198" y="80" width="186" height="68" rx="10" fill="#0B0B0B" stroke="#222222"/>
      <text x="214" y="104" class="mono" font-size="10" letter-spacing="1.4" fill="#8A8A8A">${fourthLabel}</text>
      <text x="214" y="132" class="sans" font-size="24" font-weight="800" fill="#FFFFFF">${fourthVal}</text>
    </g>
  </g>

  <!-- Center Divider -->
  <line x1="432" y1="24" x2="432" y2="204" stroke="#1C1C1C" stroke-width="1"/>

  <!-- Right Half: Language DNA -->
  <g transform="translate(458, 24)">
    <text x="0" y="10" class="mono" font-size="10.5" letter-spacing="2" fill="#8A8A8A">LANGUAGE DNA // BYTES</text>
    <text x="376" y="10" text-anchor="end" class="mono" font-size="10" fill="#737373">TOP ${metrics.topLangs.length}</text>

    <!-- Segmented Distribution Bar -->
    <g transform="translate(0, 26)">
      ${masterSegments}
    </g>

    <g transform="translate(0, 56)">
      ${langRows}
    </g>
  </g>
</svg>
`;
}

async function main() {
  if (!TOKEN) {
    console.error("Missing GITHUB_TOKEN environment variable.");
    process.exit(1);
  }
  const data = await fetchProfileData(USERNAME);
  fs.mkdirSync(path.dirname(STREAK_OUT), { recursive: true });
  fs.writeFileSync(STREAK_OUT, renderStreakSvg(data.streak), "utf8");
  fs.mkdirSync(path.dirname(STATS_OUT), { recursive: true });
  fs.writeFileSync(STATS_OUT, renderStatsSvg(data.metrics), "utf8");
  console.log("Generated streak & stats SVGs:", {
    total: data.streak.total,
    current: data.streak.current,
    longest: data.streak.longest,
    repos: data.metrics.publicRepos,
    stars: data.metrics.totalStars,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
