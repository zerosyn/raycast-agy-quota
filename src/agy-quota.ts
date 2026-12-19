import { spawn, spawnSync } from "child_process";
import { existsSync } from "fs";
import { homedir } from "os";
import path from "path";

export type DisplayMode = "used" | "remaining";
export type WindowType = "weekly" | "5h" | "both";
export type GaugeSeverity =
  "critical" | "warning" | "normal" | "info" | "unknown";

export interface AgyQuotaBucket {
  id: string;
  name: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
  disabled?: boolean;
}

export interface AgyQuotaGroup {
  name: string;
  description?: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyUsageData {
  fetchedAt: number;
  description?: string;
  groups: AgyQuotaGroup[];
}

export interface GaugeItem {
  id: string;
  title: string;
  subtitle?: string;
  value: string;
  fraction?: number;
  icon?: "clock";
  severity: GaugeSeverity;
  tooltip: string;
}

export interface FetchAgyUsageOptions {
  agyPath?: string;
  proxyUrl?: string;
  timeoutMs?: number;
  isolateKeychain?: boolean;
}

interface RawAgyUsageOutput {
  status?: string;
  error?: string;
  command?: {
    name?: string;
    data?: {
      description?: string;
      groups?: unknown;
    };
  };
}

const DEFAULT_TIMEOUT_MS = 30_000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_NO_PROXY = ["localhost", "127.0.0.1", "::1"];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function parseDateMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

export function resolveAgyBinary(customPath?: string): string {
  const trimmed = customPath?.trim();
  if (trimmed) {
    if (trimmed === "~") return homedir();
    if (trimmed.startsWith("~/")) return path.join(homedir(), trimmed.slice(2));
    return trimmed;
  }

  const candidates = [
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    path.join(homedir(), ".local/bin/agy"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return "agy";
}

function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function formatProxyAddress(
  host: string | undefined,
  port: string | undefined,
  defaultScheme: "http" | "socks5",
): string | null {
  const cleanHost = host?.trim();
  const cleanPort = port?.trim();
  if (!cleanHost || !cleanPort) return null;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(cleanHost)) {
    const withoutSlash = cleanHost.replace(/\/+$/, "");
    if (/:\d+$/.test(withoutSlash)) return withoutSlash;
    return `${withoutSlash}:${cleanPort}`;
  }

  const formattedHost =
    cleanHost.includes(":") && !cleanHost.startsWith("[")
      ? `[${cleanHost}]`
      : cleanHost;
  return `${defaultScheme}://${formattedHost}:${cleanPort}`;
}

function normalizeExceptionEntry(rawEntry: string): string | null {
  const trimmed = rawEntry.trim();
  if (!trimmed || (trimmed.startsWith("<") && trimmed.endsWith(">"))) {
    return null;
  }
  const normalized = trimmed.startsWith("*.") ? trimmed.slice(1) : trimmed;
  if (normalized.includes("*")) {
    return null;
  }
  return normalized;
}

export function parseScutilProxyOutput(output: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const noProxySet = new Set<string>(DEFAULT_NO_PROXY);
  let inExceptionsArray = false;

  for (const line of output.split(/\r?\n/)) {
    if (inExceptionsArray) {
      if (/^\s*\}/.test(line)) {
        inExceptionsArray = false;
        continue;
      }
      const itemMatch = line.match(/^\s*\d+\s*:\s*(.+?)\s*$/);
      if (itemMatch) {
        const entry = normalizeExceptionEntry(itemMatch[1]);
        if (entry) noProxySet.add(entry);
      }
      continue;
    }

    if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) {
      inExceptionsArray = true;
      continue;
    }

    const kvMatch = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (kvMatch) {
      const [, key, value] = kvMatch;
      if (!value.startsWith("<")) {
        fields[key] = value;
      }
    }
  }

  const result: Record<string, string> = {};

  if (fields.HTTPEnable === "1") {
    const httpUrl = formatProxyAddress(
      fields.HTTPProxy,
      fields.HTTPPort,
      "http",
    );
    if (httpUrl) {
      result.HTTP_PROXY = httpUrl;
      result.http_proxy = httpUrl;
    }
  }

  if (fields.HTTPSEnable === "1") {
    const httpsUrl = formatProxyAddress(
      fields.HTTPSProxy,
      fields.HTTPSPort,
      "http",
    );
    if (httpsUrl) {
      result.HTTPS_PROXY = httpsUrl;
      result.https_proxy = httpsUrl;
    }
  }

  if (fields.SOCKSEnable === "1") {
    const socksUrl = formatProxyAddress(
      fields.SOCKSProxy,
      fields.SOCKSPort,
      "socks5",
    );
    if (socksUrl) {
      result.ALL_PROXY = socksUrl;
      result.all_proxy = socksUrl;
      if (!result.HTTP_PROXY) {
        result.HTTP_PROXY = socksUrl;
        result.http_proxy = socksUrl;
      }
      if (!result.HTTPS_PROXY) {
        result.HTTPS_PROXY = socksUrl;
        result.https_proxy = socksUrl;
      }
    }
  }

  if (Object.keys(result).length > 0) {
    const noProxy = Array.from(noProxySet).join(",");
    result.NO_PROXY = noProxy;
    result.no_proxy = noProxy;
  }

  return result;
}

function detectMacOsProxyEnv(): Record<string, string> {
  if (process.platform !== "darwin") return {};
  try {
    const res = spawnSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (res.status === 0 && res.stdout) {
      return parseScutilProxyOutput(res.stdout);
    }
  } catch {
    // Ignore scutil detection errors and fall back to default env.
  }
  return {};
}

export function resolveProxyEnv(
  baseEnv: NodeJS.ProcessEnv,
  customProxyUrl?: string,
): Record<string, string> {
  const custom = customProxyUrl ? normalizeProxyUrl(customProxyUrl) : "";
  if (custom) {
    const env: Record<string, string> = {
      HTTP_PROXY: custom,
      http_proxy: custom,
      HTTPS_PROXY: custom,
      https_proxy: custom,
      ALL_PROXY: custom,
      all_proxy: custom,
    };
    if (!baseEnv.NO_PROXY && !baseEnv.no_proxy) {
      const noProxy = DEFAULT_NO_PROXY.join(",");
      env.NO_PROXY = noProxy;
      env.no_proxy = noProxy;
    }
    return env;
  }

  const proxyKeys = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
  ];
  if (proxyKeys.some((key) => Boolean(baseEnv[key]?.trim()))) {
    return {};
  }

  const detected = detectMacOsProxyEnv();
  if (baseEnv.NO_PROXY) delete detected.NO_PROXY;
  if (baseEnv.no_proxy) delete detected.no_proxy;
  return detected;
}

export function buildAugmentedEnv(
  options: { proxyUrl?: string; isolateKeychain?: boolean } = {},
): NodeJS.ProcessEnv {
  const extraPaths = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(homedir(), ".local/bin"),
    "/usr/bin",
    "/bin",
  ];
  const existing = process.env.PATH
    ? process.env.PATH.split(path.delimiter)
    : [];
  const merged = Array.from(
    new Set([...extraPaths, ...existing].filter(Boolean)),
  );
  const proxyEnv = resolveProxyEnv(process.env, options.proxyUrl);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...proxyEnv,
    PATH: merged.join(path.delimiter),
  };
  if (options.isolateKeychain !== false) {
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "true";
  } else {
    delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE;
  }
  return env;
}

function isValidBucket(raw: unknown): raw is AgyQuotaBucket {
  if (!raw || typeof raw !== "object") return false;
  const record = raw as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.name === "string";
}

function isValidGroup(raw: unknown): raw is AgyQuotaGroup {
  if (!raw || typeof raw !== "object") return false;
  const record = raw as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    Array.isArray(record.buckets) &&
    record.buckets.every(isValidBucket)
  );
}

function extractCliError(
  output: string,
  isolateKeychain = true,
): string | null {
  if (/Authentication required|Please sign in/i.test(output)) {
    if (isolateKeychain) {
      return "Not signed in to agy file token storage. Run 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy login' in Terminal (or disable Isolate Keychain in widget preferences).";
    }
    return "Not signed in to agy. Run 'agy login' in Terminal to sign in.";
  }
  if (/GEMINI_API_KEY|AI Studio/i.test(output)) {
    return "Quota is unavailable when using GEMINI_API_KEY.";
  }
  return null;
}

export function parseAgyUsageOutput(
  stdout: string,
  nowMs = Date.now(),
  isolateKeychain = true,
): AgyUsageData {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error("agy returned empty output.");
  }

  const cliErr = extractCliError(trimmed, isolateKeychain);
  if (cliErr) {
    throw new Error(cliErr);
  }

  let parsed: RawAgyUsageOutput;
  try {
    parsed = JSON.parse(trimmed) as RawAgyUsageOutput;
  } catch {
    throw new Error("Failed to parse JSON output from agy.");
  }

  if (parsed.status && parsed.status !== "SUCCESS") {
    throw new Error(parsed.error || `agy returned status ${parsed.status}.`);
  }

  const groupsRaw = parsed.command?.data?.groups;
  if (!Array.isArray(groupsRaw) || groupsRaw.length === 0) {
    throw new Error("No quota groups found in agy output.");
  }

  const groups = groupsRaw.filter(isValidGroup);
  if (groups.length === 0) {
    throw new Error("Invalid quota group format in agy output.");
  }

  return {
    fetchedAt: nowMs,
    description: parsed.command?.data?.description,
    groups,
  };
}

function isUnsupportedUsageSubcommandError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /unknown (?:sub)?command|flags provided but not defined|Usage of antigravity:/i.test(
      err.message,
    )
  );
}

function runAgyCommand(
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  isolateKeychain: boolean,
): Promise<AgyUsageData> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let exited = false;
    let killTimer: NodeJS.Timeout | undefined;

    const finish = (err?: Error, data?: AgyUsageData) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else if (data) resolve(data);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (!exited) {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          if (!exited) {
            child.kill("SIGKILL");
          }
        }, 2000);
        killTimer.unref();
      }
      finish(
        new Error(
          "Timed out waiting for agy CLI. Check network or Proxy URL in widget preferences.",
        ),
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      exited = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (err.code === "ENOENT") {
        finish(
          new Error(
            "agy CLI not found. Install agy or set agyPath in widget preferences.",
          ),
        );
      } else {
        finish(new Error(`Failed to launch agy: ${err.message}`));
      }
    });

    child.on("close", (code) => {
      exited = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (timedOut || settled) return;

      const combined = `${stdout}\n${stderr}`.trim();
      const knownError = extractCliError(combined, isolateKeychain);
      if (knownError) {
        finish(new Error(knownError));
        return;
      }

      if (code === 2) {
        finish(new Error("Quota is unavailable when using GEMINI_API_KEY."));
        return;
      }

      if (code !== 0) {
        const detail =
          stderr.trim() || stdout.trim() || `exit code ${code ?? "unknown"}`;
        finish(new Error(`agy exited with error: ${detail}`));
        return;
      }

      try {
        const data = parseAgyUsageOutput(stdout, Date.now(), isolateKeychain);
        finish(undefined, data);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

export async function fetchAgyUsage(
  options: FetchAgyUsageOptions = {},
): Promise<AgyUsageData> {
  const binary = resolveAgyBinary(options.agyPath);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const isolateKeychain = options.isolateKeychain !== false;
  const env = buildAugmentedEnv({
    proxyUrl: options.proxyUrl,
    isolateKeychain,
  });

  try {
    return await runAgyCommand(
      binary,
      ["usage", "--json"],
      env,
      timeoutMs,
      isolateKeychain,
    );
  } catch (err) {
    if (isUnsupportedUsageSubcommandError(err)) {
      return await runAgyCommand(
        binary,
        ["-p", "/usage", "--output-format", "json"],
        env,
        timeoutMs,
        isolateKeychain,
      );
    }
    throw err;
  }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

function getShortGroupTitle(groupName: string): string {
  if (/gemini/i.test(groupName)) return "Gemini";
  if (/claude|gpt/i.test(groupName)) return "Claude & GPT";
  return groupName;
}

function getWindowLabel(windowName?: string): string {
  if (windowName === "weekly") return "Weekly";
  if (windowName === "5h") return "5h";
  return windowName || "Quota";
}

function selectBuckets(
  group: AgyQuotaGroup,
  windowType: WindowType,
): AgyQuotaBucket[] {
  if (group.buckets.length === 0) return [];
  if (windowType === "both") return group.buckets;

  const matched = group.buckets.find((bucket) => bucket.window === windowType);
  return [matched ?? group.buckets[0]];
}

function formatResetSubtitle(
  bucket: AgyQuotaBucket,
  remainingFraction: number | null,
  nowMs: number,
): string | undefined {
  const resetMs = parseDateMs(bucket.reset_time);
  if (resetMs !== null) {
    const diff = resetMs - nowMs;
    if (diff > 0) {
      const countdown = `Resets in ${formatDuration(diff)}`;
      return remainingFraction === 0 ? `Exhausted · ${countdown}` : countdown;
    }
    return "Reset pending";
  }
  if (remainingFraction === 0) return "Exhausted";
  return undefined;
}

function formatBucketTooltipLine(
  bucket: AgyQuotaBucket,
  displayMode: DisplayMode,
  nowMs: number,
): string {
  const windowLabel = getWindowLabel(bucket.window);
  if (bucket.disabled === true) {
    return `${windowLabel}: Disabled`;
  }

  if (
    typeof bucket.remaining_fraction !== "number" ||
    !Number.isFinite(bucket.remaining_fraction)
  ) {
    return `${windowLabel}: Unavailable`;
  }

  const remaining = clamp01(bucket.remaining_fraction);
  const usedPct = Math.round((1 - remaining) * 100);
  const leftPct = Math.round(remaining * 100);
  const usageText =
    displayMode === "used"
      ? `${usedPct}% used (${leftPct}% left)`
      : `${leftPct}% left (${usedPct}% used)`;

  const resetMs = parseDateMs(bucket.reset_time);
  if (resetMs !== null) {
    const diff = resetMs - nowMs;
    const resetInfo =
      diff > 0 ? `resets in ${formatDuration(diff)}` : "reset pending";
    return `${windowLabel}: ${usageText} · ${resetInfo}`;
  }

  return `${windowLabel}: ${usageText}`;
}

function buildTooltip(
  group: AgyQuotaGroup,
  data: AgyUsageData,
  displayMode: DisplayMode,
  isStale: boolean,
  nowMs: number,
): string {
  const lines: string[] = [];

  if (isStale) {
    const ageMs = Math.max(1000, nowMs - data.fetchedAt);
    lines.push(`Cached ${formatDuration(ageMs)} ago (refresh failed)`);
  }

  lines.push(group.name);
  for (const bucket of group.buckets) {
    lines.push(formatBucketTooltipLine(bucket, displayMode, nowMs));
  }

  return lines.join("\n");
}

function getSeverity(remainingFraction: number | null): GaugeSeverity {
  if (remainingFraction === null) return "unknown";
  if (remainingFraction <= 0.1) return "critical";
  if (remainingFraction <= 0.3) return "warning";
  return "normal";
}

function buildWeekRemainingItem(
  shortName: string,
  weeklyBucket: AgyQuotaBucket,
  baseTooltip: string,
  isStale: boolean,
  nowMs: number,
): GaugeItem {
  const resetMs = parseDateMs(weeklyBucket.reset_time);
  let value: string;
  let fraction: number | undefined;
  let severity: GaugeSeverity;
  let resetDetailLine: string;

  if (resetMs === null) {
    value = "N/A";
    fraction = undefined;
    severity = "unknown";
    resetDetailLine = "Week cycle reset: Unavailable";
  } else {
    const diff = resetMs - nowMs;
    if (diff <= 0) {
      value = "Resetting";
      fraction = 0;
      severity = "info";
      resetDetailLine = "Week cycle reset: Pending";
    } else {
      const formatted = formatDuration(diff);
      value = formatted;
      fraction = Number(clamp01(diff / WEEK_MS).toFixed(4));
      severity = "info";
      resetDetailLine = `Week cycle resets in ${formatted} (${new Date(resetMs).toLocaleString()})`;
    }
  }

  const lines = baseTooltip.split("\n");
  const tooltip = isStale
    ? [lines[0], resetDetailLine, ...lines.slice(1)].join("\n")
    : [resetDetailLine, ...lines].join("\n");

  return {
    id: `${weeklyBucket.id}-week-remaining`,
    title: `${shortName} · Week Cycle`,
    subtitle: `${shortName} · Week Left`,
    value,
    fraction,
    icon: "clock",
    severity,
    tooltip,
  };
}

export function buildGaugeItems(
  data: AgyUsageData,
  options: {
    displayMode: DisplayMode;
    windowType: WindowType;
    isStale?: boolean;
    nowMs?: number;
  },
): GaugeItem[] {
  const nowMs = options.nowMs ?? Date.now();
  const isStale = options.isStale ?? false;
  const items: GaugeItem[] = [];

  for (const group of data.groups) {
    const selectedBuckets = selectBuckets(group, options.windowType);
    const shortName = getShortGroupTitle(group.name);
    const tooltip = buildTooltip(
      group,
      data,
      options.displayMode,
      isStale,
      nowMs,
    );
    const weeklyBucket = group.buckets.find((b) => b.window === "weekly");
    const isWeeklyExhausted =
      weeklyBucket !== undefined &&
      weeklyBucket.disabled !== true &&
      typeof weeklyBucket.remaining_fraction === "number" &&
      weeklyBucket.remaining_fraction <= 0;

    for (const bucket of selectedBuckets) {
      const title =
        options.windowType === "both"
          ? `${shortName} · ${getWindowLabel(bucket.window)}`
          : shortName;

      if (bucket.disabled === true) {
        items.push({
          id: bucket.id,
          title,
          subtitle: isWeeklyExhausted ? "Weekly exhausted" : "Inactive",
          value: "Disabled",
          fraction: undefined,
          severity: "unknown",
          tooltip,
        });
        continue;
      }

      if (
        typeof bucket.remaining_fraction !== "number" ||
        !Number.isFinite(bucket.remaining_fraction)
      ) {
        items.push({
          id: bucket.id,
          title,
          subtitle: formatResetSubtitle(bucket, null, nowMs),
          value: "N/A",
          fraction: undefined,
          severity: "unknown",
          tooltip,
        });
        continue;
      }

      const remaining = clamp01(bucket.remaining_fraction);
      const used = Number((1 - remaining).toFixed(4));
      const remainingPct = Math.round(remaining * 100);
      const usedPct = Math.round(used * 100);
      const fraction = options.displayMode === "used" ? used : remaining;
      const value =
        options.displayMode === "used"
          ? `${usedPct}% used`
          : `${remainingPct}% left`;

      items.push({
        id: bucket.id,
        title,
        subtitle: formatResetSubtitle(bucket, remaining, nowMs),
        value,
        fraction,
        severity: getSeverity(remaining),
        tooltip,
      });
    }

    if (weeklyBucket) {
      items.push(
        buildWeekRemainingItem(
          shortName,
          weeklyBucket,
          tooltip,
          isStale,
          nowMs,
        ),
      );
    }
  }

  return items;
}

export function serializeUsageCache(data: AgyUsageData): string {
  return JSON.stringify(data);
}

export function deserializeUsageCache(
  raw: string | undefined,
  nowMs = Date.now(),
): AgyUsageData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgyUsageData>;
    if (
      typeof parsed.fetchedAt !== "number" ||
      !Number.isFinite(parsed.fetchedAt) ||
      nowMs - parsed.fetchedAt > CACHE_TTL_MS ||
      !Array.isArray(parsed.groups) ||
      parsed.groups.length === 0 ||
      !parsed.groups.every(isValidGroup)
    ) {
      return null;
    }

    return {
      fetchedAt: parsed.fetchedAt,
      description:
        typeof parsed.description === "string" ? parsed.description : undefined,
      groups: parsed.groups,
    };
  } catch {
    return null;
  }
}
