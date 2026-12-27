// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// The Settings menu's row controls, as ONE lazy chunk: the menu mounts them
// only while it is open, so nothing on the boot path needs them. Reached
// through `settingsRow` (SettingsMenu), never imported statically.
export { AlertSettings } from "./AlertSettings";
export { AutoSaveSetting } from "./AutoSaveSetting";
export { FontPicker } from "./FontPicker";
export { LintPicker } from "./LintPicker";
export { ModeToggle } from "./ModeToggle";
export { SettingsLinks } from "./SettingsLinks";
export { SurfacesPanel } from "./SurfacesPanel";
export { ThemePicker } from "./ThemePicker";
export { TerminalSettings } from "./TerminalSettings";
export { TransparencySettings } from "./TransparencySettings";
