import { ORDERED_PROVIDERS, PROVIDER_PRIORITY_ORDER } from "./providers.js";
import { buildEmbedUrl } from "./embedBuilder.js";

const QUALITY_SCORE = {
  "1080p": 100,
  "720–1080p": 88,
  "1080p on some titles": 82,
  "720–802p": 76,
  "720p": 70,
  "536p movie / 720p TV": 56,
  "480–720p": 54,
  "480p movie / 720p TV": 50,
  "Click Play required": 35
};

function scoreProvider(provider, probe) {
  if (!probe || !probe.ok) return -1000;
  // Never auto-pick servers that reject sandboxed frames when popup protection is always on
  if (!provider.sandboxCompatible || probe.sandboxBlocked) return -500;
  const idx = PROVIDER_PRIORITY_ORDER.indexOf(provider.id);
  const priorityIndex = idx >= 0 ? idx : PROVIDER_PRIORITY_ORDER.length;
  const priorityPoints = (PROVIDER_PRIORITY_ORDER.length - priorityIndex) * 40;
  const qualityPoints = (QUALITY_SCORE[provider.quality] ?? 60) * 0.25;
  const speedBonus = Math.max(0, 15 - Math.floor((probe.latencyMs || 1500) / 600));
  const clickPenalty = provider.requiresClick ? -35 : 0;
  const startupPenalty = provider.id === "naafiri" ? -25 : 0;
  return priorityPoints + qualityPoints + speedBonus + clickPenalty + startupPenalty;
}

async function browserFallbackProbe(targets) {
  const checks = targets.map(async ({ id, url }) => {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    try {
      await fetch(url.split("#")[0], {
        method: "HEAD",
        mode: "no-cors",
        signal: controller.signal
      });
      clearTimeout(timer);
      return {
        id,
        ok: true,
        status: 0,
        latencyMs: Math.round(performance.now() - start),
        redirectedOffsite: false,
        sandboxBlocked: false,
        reason: "reachable"
      };
    } catch {
      clearTimeout(timer);
      return {
        id,
        ok: false,
        status: 0,
        latencyMs: 9999,
        redirectedOffsite: false,
        sandboxBlocked: false,
        reason: "unreachable"
      };
    }
  });
  return Promise.all(checks);
}

/**
 * Checks all 13 provider embed URLs for the given movie/episode and returns
 * per-provider health diagnostics plus the highest-scoring recommended server.
 */
export async function probeAllProviders(type, tmdbId, season = 1, episode = 1, preferPopupSafe = true) {
  const targets = ORDERED_PROVIDERS.map((provider) => ({
    id: provider.id,
    url: buildEmbedUrl(provider, type, tmdbId, season, episode)
  }));

  let rawResults = [];
  if (window.__APP_CONFIG__?.hasProbeApi) {
    try {
      const res = await fetch("/api/providers/probe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": window.__APP_CONFIG__?.csrfToken || ""
        },
        body: JSON.stringify({ targets })
      });
      if (res.ok) {
        const data = await res.json();
        rawResults = Array.isArray(data?.results) ? data.results : [];
      }
    } catch {
      rawResults = [];
    }
  }

  if (!rawResults.length) {
    rawResults = await browserFallbackProbe(targets);
  }

  const byId = {};
  rawResults.forEach((r) => {
    if (r?.id) byId[r.id] = r;
  });

  let bestProvider = null;
  let bestScore = 0;
  ORDERED_PROVIDERS.forEach((provider) => {
    const probe = byId[provider.id];
    const score = scoreProvider(provider, probe, preferPopupSafe);
    if (probe) probe.score = score;
    if (probe?.ok && score > bestScore) {
      bestScore = score;
      bestProvider = provider;
    }
  });

  const safeFallback = ORDERED_PROVIDERS.find((p) => p.sandboxCompatible) || ORDERED_PROVIDERS[0];
  return {
    byId,
    bestId: bestProvider?.id || safeFallback.id,
    checkedCount: targets.length,
    onlineCount: Object.values(byId).filter((r) => r.ok).length
  };
}
