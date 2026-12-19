import {
  Action,
  ActionPanel,
  Cache,
  Color,
  Icon,
  Widget,
  getPreferenceValues,
  open,
} from "@raycast/api";
import { existsSync } from "fs";
import { homedir } from "os";
import path from "path";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AgyUsageData,
  DisplayMode,
  GaugeSeverity,
  WindowType,
  buildGaugeItems,
  deserializeUsageCache,
  fetchAgyUsage,
  serializeUsageCache,
} from "../agy-quota";

interface QuotaWidgetPreferences {
  displayMode?: DisplayMode;
  windowType?: WindowType;
  agyPath?: string;
  proxyUrl?: string;
  isolateKeychain?: boolean;
}

const CACHE_KEY = "agy-quota-widget-v1";
const cache = new Cache();

function getSeverityColor(severity: GaugeSeverity): Color {
  switch (severity) {
    case "critical":
      return Color.Red;
    case "warning":
      return Color.Orange;
    case "normal":
      return Color.Green;
    case "info":
      return Color.Blue;
    default:
      return Color.SecondaryText;
  }
}

async function openAntigravityApp(): Promise<void> {
  const appPaths = [
    "/Applications/Antigravity.app",
    path.join(homedir(), "Applications/Antigravity.app"),
  ];

  for (const appPath of appPaths) {
    if (existsSync(appPath)) {
      await open(appPath);
      return;
    }
  }

  await open("antigravity://");
}

export default function QuotaUsageWidget() {
  const prefs = getPreferenceValues<QuotaWidgetPreferences>();
  const displayMode: DisplayMode =
    prefs.displayMode === "remaining" ? "remaining" : "used";
  const windowType: WindowType =
    prefs.windowType === "5h" || prefs.windowType === "both"
      ? prefs.windowType
      : "weekly";
  const isolateKeychain = prefs.isolateKeychain !== false;

  const [data, setData] = useState<AgyUsageData | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshUsage = useCallback(async () => {
    setIsLoading(true);
    try {
      const fresh = await fetchAgyUsage({
        agyPath: prefs.agyPath,
        proxyUrl: prefs.proxyUrl,
        isolateKeychain,
      });
      cache.set(CACHE_KEY, serializeUsageCache(fresh));
      setData(fresh);
      setIsStale(false);
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cached = deserializeUsageCache(cache.get(CACHE_KEY));
      if (cached) {
        setData(cached);
        setIsStale(true);
        setError(null);
      } else {
        setData(null);
        setIsStale(false);
        setError(message);
      }
    } finally {
      setIsLoading(false);
    }
  }, [prefs.agyPath, prefs.proxyUrl, isolateKeychain]);

  useEffect(() => {
    refreshUsage();
  }, [refreshUsage]);

  const items = useMemo(() => {
    if (!data) return [];
    return buildGaugeItems(data, { displayMode, windowType, isStale });
  }, [data, displayMode, windowType, isStale]);

  const actions = (
    <ActionPanel>
      <Action
        title="Refresh Usage"
        icon={Icon.ArrowClockwise}
        onAction={refreshUsage}
      />
      <Action
        title="Open Antigravity"
        icon={Icon.AppWindow}
        onAction={openAntigravityApp}
      />
    </ActionPanel>
  );

  return (
    <Widget.Gauges
      isLoading={isLoading}
      variant={Widget.Gauges.Variant.Ring}
      actions={actions}
    >
      {error ? (
        <Widget.EmptyState title="Unable to Load Quota" subtitle={error} />
      ) : (
        <Widget.EmptyState
          title="No Quota Data"
          subtitle="Sign in via agy CLI to view quota"
        />
      )}
      {items.map((item) => {
        const color = getSeverityColor(item.severity);
        return (
          <Widget.Gauges.Item
            key={item.id}
            id={item.id}
            title={item.title}
            subtitle={item.subtitle}
            value={item.value}
            fraction={item.fraction}
            icon={
              item.icon === "clock"
                ? { source: Icon.Clock, tintColor: color }
                : undefined
            }
            color={color}
            isStale={isStale}
            tooltip={item.tooltip}
            actions={actions}
          />
        );
      })}
    </Widget.Gauges>
  );
}
