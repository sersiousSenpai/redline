// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { lazy, Suspense } from "react";
import type { ReactNode } from "react";
import type { InterceptionMode } from "../types";
import type { ThemeName } from "../theme/themes";
import type { FontName } from "../theme/fonts";
import type { LintName } from "../theme/lint";
import type { SoundConfig } from "../audio/beep";
import type { SettingsLinksProps } from "./SettingsLinks";
import { SettingsMenu, settingsRow } from "./SettingsMenu";

// The gear and everything behind it, mounted by the header: the classic Header
// top bars: the classic Header and the flow top bar each render this one
// component, so a Settings row added here shows in both.
//
// Settings BODIES, not the settings trigger. The gear stays static — it has
// to, it is chrome — but the panels behind it are two of the heaviest
// components in the app (the seat chart's model/effort matrix, the extension
// marketplace) and they are behind a click that most launches never make.
// `SettingsMenu` only mounts its rows while the menu is open, so `lazy` here
// means the chunk is fetched on the first open and never on boot.
const AgentSeats = lazy(() =>
  import("./AgentSeats").then((m) => ({ default: m.AgentSeats })),
);
const ExtensionsPanel = lazy(() =>
  import("./ExtensionsPanel").then((m) => ({ default: m.ExtensionsPanel })),
);
// The lighter rows (mode, theme, font, linting, notifications) share
// one chunk, warmed as the pointer reaches the gear.
const ModeToggle = settingsRow("ModeToggle");
const ThemePicker = settingsRow("ThemePicker");
const FontPicker = settingsRow("FontPicker");
const TerminalSettings = settingsRow("TerminalSettings");
const TransparencySettings = settingsRow("TransparencySettings");
const LintPicker = settingsRow("LintPicker");
const AlertSettings = settingsRow("AlertSettings");
const AutoSaveSetting = settingsRow("AutoSaveSetting");
const SettingsLinks = settingsRow("SettingsLinks");
const MemoryDot = lazy(() => import("./MemoryDot"));

export interface SettingsGearProps extends Omit<SettingsLinksProps, "go"> {
  theme: ThemeName;
  onThemeChange: (name: ThemeName) => void;
  font: FontName;
  onFontChange: (name: FontName) => void;
  lint: LintName;
  onLintChange: (name: LintName) => void;
  mode: InterceptionMode;
  onModeChange: (mode: InterceptionMode) => void;
  // Flash-on-intercept alert preferences (owned by App, persisted).
  flashEnabled: boolean;
  onFlashEnabledChange: (next: boolean) => void;
  flashColor: string;
  onFlashColorChange: (next: string) => void;
  flashSound: boolean;
  onFlashSoundChange: (next: boolean) => void;
  flashSoundConfig: SoundConfig;
  onFlashSoundConfigChange: (next: SoundConfig) => void;
  onFlashSoundPreview: (config: SoundConfig) => void;
  onFlashTest: () => void;
  /** The Surfaces row content for the settings menu (SurfacesPanel). */
  surfacesPanel: ReactNode;
  /** The flow top bar's bare gear (see SettingsMenu's `compact`). */
  compact?: boolean;
  triggerClassName?: string;
  icon?: ReactNode;
}

export function SettingsGear({
  onOpenIntegrationHooks,
  onOpenMemory,
  live,
  theme,
  onThemeChange,
  font,
  onFontChange,
  lint,
  onLintChange,
  mode,
  onModeChange,
  flashEnabled,
  onFlashEnabledChange,
  flashColor,
  onFlashColorChange,
  flashSound,
  onFlashSoundChange,
  flashSoundConfig,
  onFlashSoundConfigChange,
  onFlashSoundPreview,
  onFlashTest,
  surfacesPanel,
  compact,
  triggerClassName,
  icon,
}: SettingsGearProps) {
  return (
    <SettingsMenu
      compact={compact}
      triggerClassName={triggerClassName}
      icon={icon}
      terminal={<TerminalSettings />}
      transparency={<TransparencySettings />}
      autoSave={<AutoSaveSetting />}
      links={(go) => <SettingsLinks go={go} onOpenMemory={onOpenMemory} live={live} onOpenIntegrationHooks={onOpenIntegrationHooks} />}
      badge={onOpenMemory && <Suspense fallback={null}><MemoryDot /></Suspense>}
      mode={<ModeToggle mode={mode} onChange={onModeChange} />}
      theme={<ThemePicker theme={theme} onThemeChange={onThemeChange} />}
      font={<FontPicker font={font} onFontChange={onFontChange} />}
      lint={<LintPicker lint={lint} onLintChange={onLintChange} />}
      agents={
        <Suspense fallback={null}>
          <AgentSeats />
        </Suspense>
      }
      surfaces={surfacesPanel}
      extensions={
        <Suspense fallback={null}>
          <ExtensionsPanel />
        </Suspense>
      }
      notifications={
        <AlertSettings
          enabled={flashEnabled}
          onEnabledChange={onFlashEnabledChange}
          color={flashColor}
          onColorChange={onFlashColorChange}
          sound={flashSound}
          onSoundChange={onFlashSoundChange}
          soundConfig={flashSoundConfig}
          onSoundConfigChange={onFlashSoundConfigChange}
          onSoundPreview={onFlashSoundPreview}
          onTest={onFlashTest}
        />
      }
    />
  );
}
