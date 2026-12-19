/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  namespace Widgets {
    export type QuotaUsage = ExtensionPreferences & {
  /** Display Mode - Show percentage used or percentage remaining for each quota bucket */
  "displayMode": "used" | "remaining",
  /** Quota Window - Which quota window to display in the widget rings */
  "windowType": "weekly" | "5h" | "both",
  /** agy CLI Path - Optional custom path to the agy binary (auto-detected if empty) */
  "agyPath": string,
  /** Proxy URL - Optional proxy URL (e.g. http://127.0.0.1:7890). Auto-detects macOS System Proxy if empty */
  "proxyUrl": string,
  /** Isolate Keychain - Prevent agy CLI from writing to the shared macOS Keychain token used by Antigravity Desktop */
  "isolateKeychain": boolean
}
  }
}


