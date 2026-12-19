---
name: epoint-chat-desktop · Desktop Todo Widget
description: Precision dual-mode desktop Operate instrument for rapid OA and chat-workbench todo triage in a 380×640px floating surface.
surface: oa-widget (?view=oa-widget)
mode: operate
shadcn:
  base: radix
  style: mira
  styleRationale: "Picked mira (radix + lucide): purpose-built for dense 26–32px desktop Operate controls, tight vertical rhythm, and hairline-first separation on a 380×640px floating window."
  iconLibrary: lucide
colors:
  paper-canvas: "#F4F3EF"
  paper-card: "#FFFFFF"
  paper-toolbar: "#EBE9E3"
  paper-hover: "#E6E3DC"
  paper-border: "#DFDDD5"
  paper-border-strong: "#CCC8BE"
  carbon-ink: "#16181D"
  graphite-ink: "#474D57"
  pewter-ink: "#5C626E"
  carbon-primary: "#1F242D"
  carbon-primary-hover: "#2F3642"
  carbon-on-primary: "#FAF9F6"
  focus-cobalt-light: "#2557D6"
  vermilion-light: "#B92B22"
  vermilion-soft-light: "#FCECEB"
  vermilion-border-light: "#F3C4C0"
  amber-light: "#9A5508"
  amber-soft-light: "#FEF4E5"
  amber-border-light: "#F2D6A7"
  cobalt-light: "#234FB8"
  cobalt-soft-light: "#EDF2FE"
  cobalt-border-light: "#C6D6FB"
  pine-light: "#176B41"
  pine-soft-light: "#E9F6EF"
  pine-border-light: "#B7E2CA"
  slate-canvas: "#101217"
  slate-card: "#171A22"
  slate-toolbar: "#1D212B"
  slate-popover: "#1E222D"
  slate-hover: "#252A36"
  slate-border: "#272C38"
  slate-border-strong: "#353C4C"
  alabaster-ink: "#EDF0F5"
  cool-pewter-ink: "#B0B7C5"
  brushed-slate-ink: "#8B93A4"
  alabaster-primary: "#E8ECF3"
  alabaster-primary-hover: "#FFFFFF"
  alabaster-on-primary: "#12151B"
  focus-cobalt-dark: "#6B94FF"
  vermilion-dark: "#F8766D"
  vermilion-soft-dark: "#2C191B"
  vermilion-border-dark: "#582B2E"
  amber-dark: "#F2AC49"
  amber-soft-dark: "#2A2215"
  amber-border-dark: "#544020"
  cobalt-dark: "#7AA0FF"
  cobalt-soft-dark: "#192235"
  cobalt-border-dark: "#2E416B"
  pine-dark: "#48C784"
  pine-soft-dark: "#152820"
  pine-border-dark: "#254F3C"
typography:
  widget-title:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  widget-tab:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0em"
  widget-section:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0.02em"
  widget-card-title:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.005em"
  widget-body:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "11.5px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  widget-meta:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.35
    letterSpacing: "0em"
  widget-badge:
    fontFamily: "\"PingFang SC\", \"HarmonyOS Sans SC\", \"Microsoft YaHei UI\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "10.5px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.01em"
  widget-mono:
    fontFamily: "\"JetBrains Mono\", \"Cascadia Mono\", ui-monospace, \"SFMono-Regular\", Consolas, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0em"
    fontFeature: "\"tnum\" 1, \"lnum\" 1"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  pill: "9999px"
spacing:
  2xs: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  2xl: "16px"
components:
  shell-light:
    backgroundColor: "{colors.paper-canvas}"
    textColor: "{colors.carbon-ink}"
    rounded: "{rounded.2xl}"
  shell-dark:
    backgroundColor: "{colors.slate-canvas}"
    textColor: "{colors.alabaster-ink}"
    rounded: "{rounded.2xl}"
  header-bar:
    backgroundColor: "{colors.paper-toolbar}"
    textColor: "{colors.carbon-ink}"
    height: "44px"
    padding: "0 10px"
  header-bar-dark:
    backgroundColor: "{colors.slate-toolbar}"
    textColor: "{colors.alabaster-ink}"
    height: "44px"
    padding: "0 10px"
  segmented-track:
    backgroundColor: "{colors.paper-toolbar}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "3px"
  segmented-track-dark:
    backgroundColor: "{colors.slate-toolbar}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "3px"
  todo-card:
    backgroundColor: "{colors.paper-card}"
    textColor: "{colors.carbon-ink}"
    rounded: "{rounded.xl}"
    padding: "10px 12px"
  todo-card-dark:
    backgroundColor: "{colors.slate-card}"
    textColor: "{colors.alabaster-ink}"
    rounded: "{rounded.xl}"
    padding: "10px 12px"
  button-primary:
    backgroundColor: "{colors.carbon-primary}"
    textColor: "{colors.carbon-on-primary}"
    typography: "{typography.widget-meta}"
    rounded: "{rounded.md}"
    height: "26px"
    padding: "0 10px"
  button-primary-hover:
    backgroundColor: "{colors.carbon-primary-hover}"
  button-outline:
    backgroundColor: "{colors.paper-card}"
    textColor: "{colors.carbon-ink}"
    typography: "{typography.widget-meta}"
    rounded: "{rounded.md}"
    height: "26px"
    padding: "0 8px"
  button-icon:
    backgroundColor: "transparent"
    textColor: "{colors.graphite-ink}"
    rounded: "{rounded.md}"
    size: "28px"
  badge-pill:
    typography: "{typography.widget-badge}"
    rounded: "{rounded.pill}"
    height: "20px"
    padding: "0 7px"
---

# Design System: Desktop Todo Widget (`epoint-chat-desktop`)

## Overview

**Creative North Star: "The Precision Dispatch Instrument"**

The desktop todo widget (`?view=oa-widget`) lives at the edge of an engineer's Windows workstation—floating at `380×640px` (down to `320×420px`) beside an IDE, terminal, and browser. It is glanced at forty times a day in two-second bursts to answer two questions: *What needs my immediate decision?* and *Can I clear it in one click without context-switching?* Because this is a pure **Operate** surface, every pixel earns its place through quiet legibility, disciplined typography, and immediate tactile affordance rather than visual ornament.

Rather than choosing light or dark arbitrarily, the instrument honors real workstation lighting through two deliberately authored material worlds that share one unified geometry: **Warm Paper & Carbon Ink** in Light mode (warm alabaster stone canvas `#F4F3EF`, crisp rag-white cards `#FFFFFF`, carbon ink `#16181D`, whisper-thin hairlines) and **Machined Slate HUD** in Dark mode (deep matte slate ground `#101217`, stepped machined cards `#171A22`, crisp `1px` borders with micro top-edge specular highlight, calm warm-white ink `#EDF0F5`). Color stays strictly **Restrained**: neutral architectural chrome steps back so the four semantic signals—Vermilion P0/Urgent, Burnished Amber P1/Actionable, Refined Cobalt P2/Active, and Pine Green Done/Ready—read in a fraction of a second.

This document governs **ONLY** the standalone desktop widget (`src/features/oa/OaWidgetApp.tsx` and its dedicated subcomponents) while laying down a clean `shadcn/ui` foundation (`base: radix`, `style: mira`, `iconLibrary: lucide`) for future adoption. All main-window views (`WorkbenchView`, `OaView`, `MessagesView`, `ReportsView`, `AuditView`, `SettingsView`, `TitleBar`, `NavRail`, `CommandPalette`) remain visually untouched through strict CSS token coexistence with `src/styles/tokens.css`.

### Critique of Current Widget (Anti-Reference: `src/features/oa/OaWidgetApp.tsx`)

The redesign explicitly eliminates six concrete structural and craft defects in the incumbent `OaWidgetApp.tsx`:

1. **Notched `border-l-[3px]` stripe on rounded cards (`OaWidgetApp.tsx:338`)** — Combining a 1px full border with a 3px colored left border on `rounded-lg` produces notched corner artifacts and dated template-alert aesthetics. Redesigned cards abolish one-sided bars in favor of full-perimeter hairline borders, subtle semantic surface tinting for urgent items only, and vertically aligned leading signal badges.
2. **Raw Unicode emojis substituting for UI iconography (`OaWidgetApp.tsx:394,485,564`)** — `⏰`, `⚡`, and `🛡` render with Windows Segoe UI Emoji polychrome styles that break stroke weight, baseline alignment, and visual restraint alongside Lucide icons. Every icon must come from `lucide-react` at uniform `1.75` stroke weight.
3. **Metadata badge soup & unprioritized prose walls (`OaWidgetApp.tsx:345-414`)** — Up to five competing rectangular tags wrap haphazardly above the title, followed by unclamped `研判：` and `行动：` blocks that inflate single cards to 200px+ height on a 380px viewport. The redesign compresses metadata into a strict two-anchor rhythm and clamps body copy cleanly to two lines.
4. **Unstyled native `<select>` & misaligned control heights (`OaWidgetApp.tsx:242,260,421,435,598`)** — Native `<select>` breaks dark-mode dropdown rendering in Electron and risks clipping; interactive controls mix `20px`, `22px`, `24px`, and `26px` heights indiscriminately. All controls standardize onto a tight `26px`/`28px`/`32px` density ladder with portaled Radix `Select` and `Tooltip`.
5. **Overcrowded drag header & single-domain blind spot (`OaWidgetApp.tsx:213-290`)** — Title, two pills, sync icon, a three-label text mode bar (`置顶`/`贴边`/`贴层`), open-main, and close all compete on one row and collide at `320px` minimum width. There is no light/dark toggle, and users cannot triage Workbench chat todos (`listTodos`) without opening the full app.
6. **Incomplete Operate-mode states (`OaWidgetApp.tsx:304-314`)** — Loading displays plain centered text (`正在加载 OA 待办…`) instead of layout-matched skeletons; errors lack dismissal; keyboard `focus-visible` rings are absent; and card lists rely on `space-y-*` margins instead of disciplined flex gaps.

### Key Characteristics

- **Dual-Domain Triage**: Top segmented switcher (`OA` | `消息事项`) with live background-synced tabular counts and `localStorage` persistence.
- **Tactile Material Dual-Mode**: Warm Paper & Carbon Ink (Light) and Machined Slate HUD (Dark), synced with `html.dark` plus a persisted one-click header toggle.
- **Operate-Grade Density**: `mira`-calibrated `26px–32px` control heights, `tabular-nums` on every counter/DDL/round, zero horizontal overflow down to `320×420px`.
- **Portaled Overlays Only**: Radix `Select` and `Tooltip` escape `overflow-hidden` and `ScrollArea` boundaries cleanly—never clipped inside cards or drawers.
- **Zero Main-Window Regression**: Additive CSS variables and isolated widget styling guarantee 100% compatibility with existing `--bg-*` / `--text-*` / `--border-*` views.

---

## Colors

Restrained architectural neutrals step back into two layered neutral tiers (canvas vs. toolbar/track) so high-legibility semantic signals carry priority and triage state without visual fatigue. Every text/surface pair below is mathematically verified at **>= 5.05:1 WCAG AA contrast** (exceeding the 4.5:1 floor).

### Light Mode — "Warm Paper & Carbon Ink" (`:root`)

| Role | Descriptive Name | Value | shadcn / Custom Token | Verified Contrast | Usage Context |
| --- | --- | --- | --- | --- | --- |
| Canvas / Page Floor | Warm Alabaster Paper | `#F4F3EF` | `--background` | — | Main feed canvas inside the floating widget shell |
| Card Surface | Crisp Rag White | `#FFFFFF` | `--card`, `--popover` | — | Individual OA / message todo cards and portaled menus |
| Second Neutral Layer | Warm Limestone | `#EBE9E3` | `--secondary`, `--muted`, `--widget-toolbar` | — | Header bar, segmented tab track, bottom drawer dock |
| Interactive Hover Wash | Soft Stone Hover | `#E6E3DC` | `--accent` | — | Ghost button hover, menu item highlight, drawer header hover |
| Primary Ink | Carbon Ink | `#16181D` | `--foreground`, `--card-foreground`, `--popover-foreground` | `17.76:1` on Card / `15.99:1` on Canvas | Card titles, widget title, active tab label |
| Secondary Ink | Graphite Slate | `#474D57` | `--widget-ink-secondary`, `--secondary-foreground`, `--accent-foreground` | `8.51:1` on Card / `7.67:1` on Canvas | AI summary, action summary, secondary buttons |
| Muted Ink | Pewter Ink | `#5C626E` | `--muted-foreground` | `6.13:1` on Card / `5.52:1` on Canvas / `5.05:1` on Toolbar | Sender, timestamps, inactive tabs, helper text |
| Structural Border | Warm Hairline | `#DFDDD5` | `--border`, `--input` | — | Card borders, section dividers, input/select borders |
| Shell / Hover Border | Machined Edge | `#CCC8BE` | `--widget-border-strong` | — | Outer floating window bezel, hovered card border |
| Primary Action Fill | Carbon Graphite | `#1F242D` | `--primary` | `14.79:1` with `#FAF9F6` | Primary CTA buttons (e.g. empty-state sync, rescue CTA) |
| Primary Action Hover | Deep Slate Press | `#2F3642` | `--primary-active` | — | Hover/active state for primary buttons |
| On Primary | Alabaster White | `#FAF9F6` | `--primary-foreground` | `14.79:1` on `#1F242D` | Label/icon on primary fill |
| Focus Ring | Precision Cobalt | `#2557D6` | `--ring` | `6.15:1` on Card / `5.54:1` on Canvas | Keyboard `:focus-visible` outline and field focus ring |
| Signal P0 / Urgent | Vermilion Crimson | `#B92B22` / `#FCECEB` / `#F3C4C0` | `--signal-p0` / `--signal-p0-soft` / `--signal-p0-border` (`--destructive`) | `5.34:1` on Soft / `6.12:1` on Card | P0 urgent badge, overdue DDL, error alert, destructive confirm |
| Signal P1 / Actionable | Burnished Amber | `#9A5508` / `#FEF4E5` / `#F2D6A7` | `--signal-p1` / `--signal-p1-soft` / `--signal-p1-border` | `5.25:1` on Soft / `5.71:1` on Card | P1 badge, `待发追问`, `疑似解决`, `邮件已读·持续追踪`, urgent DDL (<3h), Dry-Run |
| Signal P2 / Active | Refined Cobalt | `#234FB8` / `#EDF2FE` / `#C6D6FB` | `--signal-p2` / `--signal-p2-soft` / `--signal-p2-border` | `6.50:1` on Soft / `7.29:1` on Card | P2 badge, `排查中`, `等回复`, `已合并 N 条` chip |
| Signal Done / Ready | Pine Green | `#176B41` / `#E9F6EF` / `#B7E2CA` | `--signal-done` / `--signal-done-soft` / `--signal-done-border` | `5.88:1` on Soft / `6.53:1` on Card | `结论就绪`, live status dot, complete action accent, `真实执行` |

### Dark Mode — "Machined Slate HUD" (`html.dark` / `.dark`)

| Role | Descriptive Name | Value | shadcn / Custom Token | Verified Contrast | Usage Context |
| --- | --- | --- | --- | --- | --- |
| Canvas / Page Floor | Deep Matte Slate | `#101217` | `--background` | — | Main feed canvas inside dark floating shell |
| Card Surface | Machined Slate | `#171A22` | `--card` | — | Individual OA / message todo cards (+5% tonal step over ground) |
| Second Neutral Layer | Anodized Panel | `#1D212B` | `--secondary`, `--muted`, `--widget-toolbar` | — | Header bar, segmented tab track, bottom drawer dock |
| Popover / Menu | Elevated Slate Menu | `#1E222D` | `--popover` | — | Portaled Radix Select dropdowns & Tooltip surfaces |
| Interactive Hover Wash | Subtle Slate Lift | `#252A36` | `--accent` | — | Ghost button hover, menu item highlight, drawer header hover |
| Primary Ink | Warm Alabaster Ink | `#EDF0F5` | `--foreground`, `--card-foreground`, `--popover-foreground` | `15.23:1` on Card / `16.40:1` on Canvas | Card titles, widget title, active tab label |
| Secondary Ink | Cool Pewter | `#B0B7C5` | `--widget-ink-secondary`, `--secondary-foreground`, `--accent-foreground` | `8.64:1` on Card / `9.30:1` on Canvas | AI summary, action summary, secondary buttons |
| Muted Ink | Brushed Slate | `#8B93A4` | `--muted-foreground` | `5.64:1` on Card / `6.07:1` on Canvas / `5.22:1` on Toolbar | Sender, timestamps, inactive tabs, helper text |
| Structural Border | Anodized Hairline | `#272C38` | `--border`, `--input` | — | Card borders, section dividers, input/select borders (~8.5% white lift) |
| Shell / Hover Border | Machined Chamfer | `#353C4C` | `--widget-border-strong` | — | Outer floating window bezel, hovered card border |
| Top Specular Edge | Micro Bevel Highlight | `rgba(255, 255, 255, 0.055)` | `--widget-specular` | — | `inset 0 1px 0` subtle top edge on dark cards and shell |
| Primary Action Fill | Instrument Key Light | `#E8ECF3` | `--primary` | `15.43:1` with `#12151B` | Primary CTA buttons |
| Primary Action Hover | Pure Instrument Press | `#FFFFFF` | `--primary-active` | — | Hover/active state for primary buttons |
| On Primary | Deep Carbon | `#12151B` | `--primary-foreground` | `15.43:1` on `#E8ECF3` | Label/icon on primary fill |
| Focus Ring | Luminous Cobalt | `#6B94FF` | `--ring` | `6.05:1` on Card / `6.52:1` on Canvas | Keyboard `:focus-visible` outline and field focus ring |
| Signal P0 / Urgent | Warm Coral Vermilion | `#F8766D` / `#2C191B` / `#582B2E` | `--signal-p0` / `--signal-p0-soft` / `--signal-p0-border` (`--destructive`) | `6.18:1` on Soft / `6.46:1` on Card | P0 urgent badge, overdue DDL, error alert |
| Signal P1 / Actionable | Warm Ochre Amber | `#F2AC49` / `#2A2215` / `#544020` | `--signal-p1` / `--signal-p1-soft` / `--signal-p1-border` | `8.05:1` on Soft / `8.92:1` on Card | P1 badge, `待发追问`, `疑似解决`, `邮件已读·持续追踪`, urgent DDL |
| Signal P2 / Active | Soft Cobalt | `#7AA0FF` / `#192235` / `#2E416B` | `--signal-p2` / `--signal-p2-soft` / `--signal-p2-border` | `6.28:1` on Soft / `6.87:1` on Card | P2 badge, `排查中`, `等回复`, `已合并 N 条` |
| Signal Done / Ready | Pine Emerald | `#48C784` / `#152820` / `#254F3C` | `--signal-done` / `--signal-done-soft` / `--signal-done-border` | `7.21:1` on Soft / `8.10:1` on Card | `结论就绪`, live status dot, complete action accent, `真实执行` |

### Token Coexistence Architecture (Main App Protection)

The existing application depends on legacy variables in `src/styles/tokens.css` (`--bg-base`, `--bg-surface`, `--bg-elevated`, `--bg-hover`, `--border-subtle`, `--border-strong`, `--text-primary`, `--text-secondary`, `--text-muted`, `--brand`, `--brand-soft`, `--success`, `--success-soft`, `--warning`, `--warning-soft`, `--danger`, `--danger-soft`) across `WorkbenchView`, `OaView`, `SettingsView`, `TitleBar`, and `NavRail`.

**Implementation Contract for `src/styles/tokens.css` + `src/styles/widget-theme.css`:**

1. **Leave every legacy variable in `src/styles/tokens.css` completely untouched.** Do not rename, alter, or delete any `--bg-*`, `--text-*`, `--border-*`, `--brand*`, `--success*`, `--warning*`, or `--danger*` definition.
2. **Create `src/styles/widget-theme.css`** and import it at the bottom of `src/styles/tokens.css` (`@import "./widget-theme.css";`). Inside `widget-theme.css`:
   - Declare `@custom-variant dark (&:is(.dark *));` so Tailwind v4 `dark:` variants match the repo's existing `html.dark` class (`src/index.html:2`, `src/stores/appStore.ts:57`).
   - Define all shadcn semantic tokens (`--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--primary`, `--primary-foreground`, `--primary-active`, `--secondary`, `--secondary-foreground`, `--muted`, `--muted-foreground`, `--accent`, `--accent-foreground`, `--destructive`, `--destructive-foreground`, `--border`, `--input`, `--ring`) plus custom widget semantic tokens (`--signal-p0*`, `--signal-p1*`, `--signal-p2*`, `--signal-done*`, `--widget-toolbar`, `--widget-ink-secondary`, `--widget-border-strong`, `--widget-specular`) inside `:root` and `html.dark` (or `.dark`).
   - Register them in `@theme inline` (`--color-background: var(--background)`, `--color-signal-p0: var(--signal-p0)`, etc.) so shadcn components consume them cleanly via standard Tailwind classes (`bg-card`, `text-foreground`, `border-border`, `text-signal-p0`, `bg-signal-p0-soft`).
   - **Never** add global `@layer base { body { background: var(--background); } }` overrides that would alter the main window's `--bg-base` background or font sizing. Apply widget canvas colors explicitly on the `OaWidgetApp` shell container (`bg-background text-foreground`).
3. **Widget Theme Sync & Persistence**:
   - `src/index.html` ships with `<html lang="zh-CN" class="dark">`.
   - On mount, `OaWidgetApp` reads `localStorage.getItem('oa-widget-theme')` (`'light' | 'dark'`). If stored, immediately sync `document.documentElement.classList.toggle('dark', stored === 'dark')`; if unset, inherit current `html.dark` state.
   - Clicking the header theme button flips `'light' <-> 'dark'`, toggles `html.dark`, and writes `localStorage.setItem('oa-widget-theme', next)`.

### Named Rules

- **The One-Signal Hierarchy Rule.** A single card may show at most one primary semantic signal tint on its perimeter/surface (reserved exclusively for P0 urgent or `待我拍板` actionable states); all other items rest on neutral `--card` with semantic color confined to compact badges.
- **The Zero-Leak Coexistence Rule.** New shadcn and widget tokens live strictly in the `--background`/`--foreground`/`--signal-*`/`--widget-*` namespaces; legacy `--bg-*`/`--text-*`/`--border-*` tokens remain frozen so main-window views exhibit zero visual drift.
- **The No-Gray-on-Tint Rule.** On any tinted semantic pill or alert banner (`--signal-*-soft`), foreground text and icons must use that signal's paired ink token (`--signal-*`), never neutral muted gray.

---

## Typography

**UI Sans Stack:** `"PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", system-ui, -apple-system, sans-serif` — Single-family CJK-optimized UI sans engineered for crisp Windows ClearType and macOS subpixel rendering at 11px–13px with zero webfont blocking or offline Electron network dependency.

**Numeric / Monospace Stack:** `"JetBrains Mono", "Cascadia Mono", ui-monospace, "SFMono-Regular", Consolas, monospace` — Used strictly for data readouts (counts, DDL countdowns, timestamps, investigation round indicators `R2`), never as decorative chrome.

### Type Scale & `@utility type-widget-*` Contract

Do **not** define custom font-size tokens under `@theme { --text-*: ... }`, because `tailwind-merge` (`cn()`) treats unrecognized `text-*` utilities as color classes and strips adjacent `text-muted-foreground` classes. Define every typography role as an explicit Tailwind v4 `@utility type-widget-*` in `src/styles/widget-theme.css`. All sizes are **fixed** (never fluid `clamp()`) with a tight Operate scale ratio (`~1.08–1.14`) suited for a 380px floating pane.

| Utility | Size | Weight | Line Height | Tracking | Extra Properties | Purpose |
| --- | --- | --- | --- | --- | --- | --- |
| `type-widget-title` | `13px` | `600` | `1.3` | `-0.01em` | — | Top drag header title (`OA 待办小工具`) |
| `type-widget-tab` | `12px` | `600` | `1.25` | `0em` | — | Segmented category triggers (`OA`, `消息事项`) |
| `type-widget-section` | `11px` | `600` | `1.3` | `0.02em` | — | Group section headers (`P0 紧急必办`, `待我拍板`, drawer titles) |
| `type-widget-card-title` | `12.5px` | `600` | `1.4` | `-0.005em` | `line-clamp-2` | OA message title & Workbench todo title |
| `type-widget-body` | `11.5px` | `400` | `1.5` | `0em` | `line-clamp-2` | Triage action summary / AI problem summary |
| `type-widget-meta` | `11px` | `400` | `1.35` | `0em` | — | Sender, conversation source, action button labels, empty-state hint |
| `type-widget-badge` | `10.5px` | `600` | `1.2` | `0.01em` | — | Priority pills, investigation status badges, project/type tags |
| `type-widget-mono` | `10.5px` | `500` | `1.2` | `0em` | `font-family: var(--font-mono); font-variant-numeric: tabular-nums;` | Counts (`3/12`), DDL countdown (`剩 45 分钟`), timestamps (`12-18 14:20`), round chips (`R2`) |

### Named Rules

- **The Tabular Discipline Rule.** Every number that updates or aligns vertically—tab counts, section counts, merged counts (`已合并 N 条`), DDL countdowns, relative times (`12m`, `2h`), timestamps, and investigation rounds—must carry `tabular-nums` (`type-widget-mono` or `tabular-nums` class) so live refreshes never cause horizontal jitter.
- **The Two-Line Ceiling Rule.** Card titles and triage/problem summaries are strictly clamped at 2 lines (`line-clamp-2`) inside the 380px feed, with full text revealed via Radix `Tooltip` on hover/focus rather than letting verbose subjects swallow the viewport.

---

## Layout

### Floating Window Geometry (`electron/main/oa-widget.ts` & `core/oa/widget-bounds.js`)

- **Default Bounds:** `380 × 640px` (`WIDGET_DEFAULT_BOUNDS`), positioned top-right of primary work area (`16px` inset).
- **Hard Minimum Size:** `320 × 420px` (`WIDGET_MIN_SIZE` in `core/oa/widget-bounds.js`; verify zero clipping and zero horizontal overflow at both `320×420`, `320×440`, and `380×640`).
- **Window Shell:** Frameless (`frame: false`), transparent (`transparent: true`, `backgroundColor: '#00000000'`), native shadow enabled (`hasShadow: true`), three window modes (`pin`, `dock`, `desktop`).
- **Outer Gutter:** Root wrapper keeps `h-screen w-screen p-1.5 bg-transparent` (`6px` breathing inset) so the inner `16px`-rounded instrument shell displays a clean outer hairline and never clips against the transparent window edge.

### Five-Zone Vertical Topology

```text
┌─────────────────────────────────────────────────────┐  <- Outer Shell (rounded-2xl / 16px, 1px --widget-border-strong)
│ [●] OA 待办小工具      [↻] [📌|◫|🖥] [☀/☾] [↗] [×] │  Zone 1: Drag Header (44px, --widget-toolbar, .app-drag)
├─────────────────────────────────────────────────────┤
│  ┌──────────────────────┬────────────────────────┐  │  Zone 2: Dual Category Segmented Bar (40px, px-2.5 py-1)
│  │  OA           [2/7]  │  消息事项       [3/8]  │  │          (Radix TabsList, h-8 / 32px)
│  └──────────────────────┴────────────────────────┘  │
├─────────────────────────────────────────────────────┤
│  [!] Error message ...                         [×]  │  Zone 3: Conditional Dismissible Error Strip (30px)
├─────────────────────────────────────────────────────┤
│  ● P0 紧急必办  2                                   │  Zone 4: Scrollable Priority / Status Feed
│  ┌───────────────────────────────────────────────┐  │          (flex-1 min-h-0, Radix ScrollArea)
│  │ [P0] [待办通知] [已合并 3 条]      [⏱ 剩42分] │  │          Padding: px-2.5 py-2.5
│  │ 审批标题（最多两行清晰展示）                   │  │          Section gap: 14px (gap-3.5)
│  │ 发件人 · 12-18 14:15  [邮件已读·持续追踪]      │  │          Card gap: 8px (gap-2)
│  │ 一行到两行精炼行动建议，去除重复标签噪声        │  │
│  │ ───────────────────────────────────────────── │  │
│  │ [↗ 打开原 OA]          [P0 ▾] [✓ 完成] [忽略] │  │
│  └───────────────────────────────────────────────┘  │
├─────────────────────────────────────────────────────┤
│  ⚡ 已自动办理  (2)                             [▸] │  Zone 5: Contextual Footer Dock
│  ─────────────────────────────────────────────────  │          OA tab: Dual Collapsible Drawers (36px each collapsed,
│  🛡 已自动过滤  (9)                             [▸] │                  mutual-exclusion max-h-40 when expanded)
└─────────────────────────────────────────────────────┘          消息事项 tab: 28px Status Footer + Workbench shortcut
```

### Spacing & Control Height Alignment Ladder

All vertical stacks use `flex flex-col gap-*` (**never** `space-y-*`). Horizontal control groups align to three strict heights so sibling controls never stair-step:

| Control Tier | Height | Padding / Size | Used By |
| --- | --- | --- | --- |
| **Toolbar Header** | `44px` (`h-11`) | `px-2.5` (`10px`) | Top draggable title bar (`.app-drag`) |
| **Segmented Switcher** | `32px` track / `26px` trigger | `p-[3px]` track, `px-2.5` trigger | Top `OA` / `消息事项` Radix `Tabs` |
| **Header Icon Controls** | `28px` (`size-7`) | Icon `size-3.5` (`14px`) | Sync, Theme Toggle, Open Main, Hide |
| **Header Mode Segmented Pill** | `28px` track / `22px` trigger | `size-[22px]` icon triggers (`p-0.5` track) | `pin` / `dock` / `desktop` mode buttons (icon-only + Radix Tooltip so 320px width never crowds) |
| **Card Action Controls** | `26px` (`h-[26px]`) | `px-2` (`8px`), icon `size-3` (`12px`) | `打开原 OA`, `打开工单`, Priority `SelectTrigger`, `完成`, `忽略` |
| **Compact Badges / Chips** | `20px` (`h-5`) | `px-1.5` (`6px`), icon `size-2.5` (`10px`) | Priority pills, status badges, project/type tags, DDL chips, merged count |
| **Drawer Triggers / Footer** | `36px` (`h-9`) drawer / `28px` (`h-7`) status bar | `px-3` (`12px`) | `已自动办理`, `已自动过滤`, Message tab status footer |

### Minimum-Width (`320px`) Compression Guarantee

- Header title (`OA 待办小工具`) sits in `flex-1 min-w-0 truncate`—at `320px`, the 6 compact right-side controls occupy `~176px`, leaving `~110px` clean room for the live dot + title with zero overlap or wrap.
- Card Row 1 badges use `flex items-center gap-1 flex-wrap` with the right-side DDL/time chip anchored via `ml-auto shrink-0` so long titles or extra badges never push the DDL off-screen.
- Card Action Bar uses `flex items-center justify-between gap-1.5` with `shrink-0` on every button; combined button widths at `320px` (`~258px` inside `284px` inner card width) leave safe margin with zero horizontal scrollbar.

---

## Elevation & Depth

Elevation follows a **Single-Declaration Depth** discipline: outer floating window separation uses a tight multi-layer drop shadow (for contrast over arbitrary Windows desktops), while internal feed hierarchy uses tonal stepping and crisp `1px` hairlines—never wide blurry SaaS shadows stacked under borders.

### Shadow Vocabulary (`@theme` in `src/styles/widget-theme.css`)

```css
@theme {
  --shadow-xs: 0 0 #0000;
  --shadow-card-light: 0 1px 2px rgba(22, 24, 29, 0.04);
  --shadow-card-dark: inset 0 1px 0 rgba(255, 255, 255, 0.055);
  --shadow-popover: 0 4px 16px rgba(16, 18, 23, 0.14), 0 1px 3px rgba(16, 18, 23, 0.08);
  --shadow-popover-dark: 0 8px 24px rgba(0, 0, 0, 0.48), 0 1px 2px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  --shadow-shell-light: 0 10px 30px rgba(22, 24, 29, 0.14), 0 2px 6px rgba(22, 24, 29, 0.08);
  --shadow-shell-dark: 0 14px 36px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.06);
}
```

### Named Rules

- **The Single-Declaration Depth Rule.** Feed cards never combine a 1px border with a wide soft ambient shadow. Light cards pair crisp `#FFFFFF` fill + `1px solid var(--border)` + whisper grounding (`0 1px 2px rgba(22,24,29,0.04)`); Dark cards pair `#171A22` fill + `1px solid var(--border)` + micro top specular (`inset 0 1px 0 rgba(255,255,255,0.055)`).
- **The Zero-Glow Dark Rule.** Dark mode must never use colored outer box-shadow halos, neon glows, or decorative backdrop-blur frost over opaque surfaces.

---

## Shapes

### Pinned Radius Scale (`@theme inline`)

Replace default shadcn radius multipliers with explicit pinned tokens in `@theme inline` so every component hits its exact machined curvature:

```css
@theme inline {
  --radius-sm: 4px;     /* Micro accents, internal indicators */
  --radius-md: 6px;     /* Card action buttons (26px), icon buttons (28px), select items */
  --radius-lg: 8px;     /* Segmented tab track, active tab pill, drawer log items, alert bar */
  --radius-xl: 12px;    /* Todo cards (OA & 消息事项), portaled Select/Popover panels */
  --radius-2xl: 16px;   /* Outer floating desktop widget shell */
  --radius-4xl: 9999px; /* Semantic pills, live count badges, status dots */
}
```

### Named Rules

- **The No-Notched-Stripe Rule.** Never place a thick one-sided vertical bar (`border-l-[3px]`, inset left shadow, or left pseudo-element stripe) onto a rounded card. Express urgency via full-perimeter semantic border (`--signal-p0-border`), ultra-subtle tinted surface wash (`--signal-p0-soft` at 40% mix on P0 cards only), and vertically aligned leading signal badges.
- **The Concentric Nesting Rule.** Inner radii step down cleanly from outer containers: `16px` shell -> `12px` card -> `6px` card action controls; `8px` segmented track (`p-[3px]`) -> `6px` active tab trigger.

---

## Components

### shadcn/ui Setup & Component Inventory

**Toolchain Prerequisites (Builder Worker):**
- Configure `@/*` -> `./src/*` path alias in `tsconfig.web.json` and `renderer.resolve.alias` in `electron.vite.config.ts`.
- Create `src/lib/utils.ts` exporting `cn(...inputs: ClassValue[])` using existing `clsx` and `tailwind-merge`.
- Initialize `components.json` with `style: "mira"`, `base: "radix"`, `iconLibrary: "lucide"`, `tailwind.css: "src/styles/tokens.css"`, `rsc: false`.

**Exact Components to Install (`src/components/ui/` — 10 core primitives):**

| Component | Radix Primitive | Customization & Role in Widget |
| --- | --- | --- |
| `button.tsx` | `@radix-ui/react-slot` | Add compact `xs` (`h-[26px] px-2 text-[11px] rounded-md gap-1`) and `icon-xs` (`size-7 rounded-md`) sizes to `cva`. Keep `default`, `outline`, `secondary`, `ghost`, `destructive`, `link`. |
| `badge.tsx` | — | Add semantic variants: `p0` (`bg-signal-p0-soft text-signal-p0 border-signal-p0-border`), `p1` (`bg-signal-p1-soft text-signal-p1 border-signal-p1-border`), `p2` (`bg-signal-p2-soft text-signal-p2 border-signal-p2-border`), `done` (`bg-signal-done-soft text-signal-done border-signal-done-border`), `neutral` (`bg-secondary text-muted-foreground border-transparent`). Height `h-5`, `rounded-full` (`rounded-4xl`) for status/counts or `rounded-sm` (`4px`) for project/type metadata tags. |
| `tabs.tsx` | `@radix-ui/react-tabs` | Compact segmented `TabsList` (`h-8 p-[3px] rounded-lg bg-secondary border border-border/60 w-full grid grid-cols-2`), `TabsTrigger` (`h-[26px] rounded-md type-widget-tab data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs`). |
| `card.tsx` | — | Compact instrument card (`rounded-xl border border-border bg-card text-card-foreground shadow-card-light dark:shadow-card-dark transition-colors`). Remove default `py-6 gap-6` web padding in favor of widget-composed `p-2.5`–`p-3` (`10px 12px`). |
| `scroll-area.tsx` | `@radix-ui/react-scroll-area` | Replaces raw `overflow-y-auto` on the main feed and drawer lists; thin 5px translucent thumb matching `--widget-border-strong`, never shifts layout width. |
| `collapsible.tsx` | `@radix-ui/react-collapsible` | Powers bottom `已自动办理` and `已自动过滤` drawers with accessible `aria-expanded` state and smooth reveal. |
| `select.tsx` | `@radix-ui/react-select` | Replaces native `<select>` for OA priority (`P0` / `P1` / `P2`). Trigger sized to `h-[26px] px-2 text-[11px] rounded-md gap-1`; `SelectContent` renders in `SelectPrimitive.Portal` with `shadow-popover dark:shadow-popover-dark` so it **never** clips inside `ScrollArea` or card bounds. |
| `tooltip.tsx` | `@radix-ui/react-tooltip` | Wrap `OaWidgetApp` root in `<TooltipProvider delayDuration={350}>`. Portaled `TooltipContent` explains icon-only header controls (`置顶悬浮`, `贴边自动隐藏`, `常规桌面贴层`, `切换浅色/深色主题`, `同步并研判` / `扫描消息待办`, `打开主面板`, `隐藏小工具`) and full clamped titles. |
| `separator.tsx` | `@radix-ui/react-separator` | Subtle `1px` `bg-border` hairline inside cards (between body and action bar) and between header/drawer zones. |
| `skeleton.tsx` | — | Structured loading placeholders mimicking exact card proportions (`bg-secondary/80 rounded-md animate-pulse`). |

**Composition Rules (Non-Negotiable):**
- Always compose classes with `cn()`.
- Always use `flex flex-col gap-*` instead of `space-y-*`.
- Use `size-*` (`size-3`, `size-3.5`, `size-7`) for square icons and icon buttons.
- Use `data-icon="inline-start"` / `data-icon="inline-end"` on icons inside `Button` and `Badge` for automatic spacing without manual margins.
- Replace every raw colored `<span>` pill with `<Badge variant="...">`.

---

### Signature Composed Components

#### 1. Top Drag Header (`WidgetHeader`)

- **Character:** Calm anodized instrument bezel—clear identity on the left, tight precision tool cluster on the right, never wraps at `320px`.
- **Layout:** `h-11 shrink-0 px-2.5 border-b border-border bg-widget-toolbar flex items-center justify-between gap-2 app-drag`.
- **Left Cluster (`flex items-center gap-1.5 min-w-0`):**
  - Live indicator dot: `size-2 rounded-full bg-signal-done shrink-0` (switches to `bg-signal-p0` only if `error` is active).
  - Title: `<span className="type-widget-title truncate">OA 待办小工具</span>` (preserves exact string required by `selftest-oa-m5.mjs`).
- **Right Cluster (`flex items-center gap-1 shrink-0 app-no-drag`):**
  - **Contextual Sync Button** (`Button variant="ghost" size="icon-xs"`): `RefreshCw` (`size-3.5`, `animate-spin` when busy). In **OA** tab runs `oaSync({ force: true })` + `oaTriage({ limit: 50 })` + reload; in **消息事项** tab runs `scanTodos({ immediate: true })` + reload. Tooltip adapts to active tab (`同步并研判 OA` / `扫描消息待办`).
  - **Mode Switcher (`pin` | `dock` | `desktop`)**: Compact `h-7 p-0.5 rounded-md bg-background/70 border border-border flex items-center gap-0.5`. Three `size-[22px]` icon triggers (`Pin`, `PanelRight`, `Monitor` at `size-3`), active mode takes `bg-card text-foreground shadow-xs border border-border/60`, inactive takes `text-muted-foreground hover:text-foreground`. Full Chinese mode descriptions (`置顶悬浮`, `贴边自动隐藏`, `常规桌面贴层`) live in `TooltipContent` and `aria-label`.
  - **Theme Toggle** (`Button variant="ghost" size="icon-xs"`): Renders `Sun` in dark mode / `Moon` in light mode (`size-3.5`), toggles `html.dark` and persists `oa-widget-theme` in `localStorage`.
  - **Open Main Window** (`Button variant="ghost" size="icon-xs"`): `ExternalLink` (`size-3.5`). Calls `oaWidget.openMain` with `{ tab: activeTab === 'workbench' ? 'workbench' : 'oa' }`.
  - **Hide Widget** (`Button variant="ghost" size="icon-xs"`): `X` (`size-3.5`, muted default, foreground on hover). Calls `oaWidget.hide`.

#### 2. Dual Category Segmented Bar (`WidgetCategoryTabs`)

- **Character:** Authoritative two-lane dispatch switch anchored directly beneath the header, persisted in `localStorage` (`oa-widget-tab`: `'oa' | 'workbench'`).
- **Container:** `shrink-0 px-2.5 py-1.5 border-b border-border bg-background`.
- **Tabs Triggers (2 equal columns):**
  - **Tab 1 — `OA`**: Label `OA` + compact tabular pill:
    - If `P0 > 0`: renders crimson dot + `P0 {p0Count}` or highlights count pill with `bg-signal-p0-soft text-signal-p0` alongside active total (`{oaActiveCount}`), tooltip explains `P0 紧急 {p0Count} · 未读 {unreadCount} / 待办 {oaActiveCount}`.
    - If `P0 === 0`: subtle neutral tabular count pill (`{oaActiveCount}`).
  - **Tab 2 — `消息事项`**: Label `消息事项` + compact tabular pill:
    - If `actionableCount > 0`: amber-tinted tabular pill `{actionableCount}/{todoCount}` (`bg-signal-p1-soft text-signal-p1`), tooltip explains `待我拍板 {actionableCount} / 活跃事项 {todoCount}`.
    - If `actionableCount === 0`: neutral tabular pill `{todoCount}`.
- **Simultaneous Live Sync:** On mount, widget fetches both OA (`oaListMessages`, `oaListAutoLogs`) and Workbench (`listTodos({ status: 'open', limit: 150 })`) in parallel, and subscribes to both event families (`oa:updated`, `oa:remind`, `oa:p0_alert`, `oaWidget:state` AND `item:updated`, `invest:concluded`, `invest:round`, `invest:stopped`, `invest:timeout`, `sync:progress`) so both tab badges stay accurate even on the inactive tab.

#### 3. OA Priority Card (`OaTodoCard`)

- **Section Grouping:** Renders non-empty sections in strict order: `P0 紧急必办` (`--signal-p0`), `P1 重要关注` (`--signal-p1`), `P2 一般提醒` (`--signal-p2`). Each section header is a clean single row (`flex items-center gap-1.5 px-0.5 mb-1.5`): `size-1.5 rounded-full` semantic dot + `type-widget-section` label + `type-widget-mono text-muted-foreground` count.
- **Card Surface:** `rounded-xl border p-2.5 flex flex-col gap-2 transition-colors`.
  - **P0 cards:** `bg-card border-signal-p0-border` with an ultra-subtle `bg-signal-p0-soft/25` top-surface distinction (no notched `border-l-[3px]`!). Hover strengthens border to `--signal-p0` at 55% alpha.
  - **P1 / P2 cards:** `bg-card border-border hover:border-widget-border-strong`.
- **Card Anatomy (4 compact rows):**
  1. **Signal Header (`flex items-center gap-1 flex-wrap`):**
     - Priority `<Badge variant="p0|p1|p2">` (`P0` / `P1` / `P2` — concise pill inside card since section already states full label).
     - Category/Type tag: `<Badge variant="neutral" className="rounded-sm">{msg.typeName || '未分类'}</Badge>`.
     - Template-folded count (if `Number(msg.collapsedCount || 0) > 0`): `<Badge variant="p2" className="tabular-nums">已合并 {Number(msg.collapsedCount)} 条</Badge>` (preserves exact `selftest-oa-m5.mjs` substring `'已合并 '`).
     - Right-aligned DDL chip (`ml-auto shrink-0`, if `formatDdl(msg.ddlAt, now)`): `<Badge variant={ddl.overdue ? 'p0' : ddl.urgent ? 'p1' : 'neutral'} className="type-widget-mono gap-1">` with Lucide `AlertCircle` (overdue) or `Clock` (`size-2.5`, NEVER `⏰`) + `{ddl.text}`.
  2. **Title & Origin (`flex flex-col gap-0.5`):**
     - `<div className="type-widget-card-title text-foreground line-clamp-2">{msg.title}</div>` (with `Tooltip` when truncated).
     - Origin line (`flex items-center gap-1.5 min-w-0`): `<span className="type-widget-meta text-muted-foreground truncate">{msg.fromUser || '未知发件人'}</span>` + `<span className="text-muted-foreground/50">·</span>` + `<span className="type-widget-mono text-muted-foreground shrink-0">{fmtOaShortTime(msg.sendTime)}</span>` + optional inline `<Badge variant="p1" className="ml-auto shrink-0">邮件已读·持续追踪</Badge>` when `isMailReadTracking(msg)` is true.
  3. **Clean Progressive Triage Summary (conditional):**
     - Eliminates repetitive `研判：` / `行动：` raw prefixes.
     - Displays `msg.actionSummary || msg.reason` as a crisp 2-line clamped block (`type-widget-body text-widget-ink-secondary line-clamp-2`). When `msg.actionSummary` is shown and `msg.reason` provides additional context, surface `msg.reason` inside a subtle `Tooltip` or compact info trigger (`Info` icon `size-3`) so the card stays scannable in 2 seconds.
  4. **Inline Action Bar (`pt-2 border-t border-border/70 flex items-center justify-between gap-1.5`):**
     - Left: `<Button variant="outline" size="xs" disabled={!msg.linkUrl}>` with `Link2` (`size-3`) + `打开原 OA`.
     - Right (`flex items-center gap-1 shrink-0`):
       - Priority switcher: Radix `<Select value={String(msg.priority || 'P2')}>` (`SelectTrigger` `h-[26px] w-[58px] px-2 type-widget-mono`, `SelectContent` portaled with `P0`, `P1`, `P2` items + semantic color dots).
       - Complete: `<Button variant="ghost" size="xs" className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done">` with `Check` (`size-3`) + `完成`.
       - Ignore: `<Button variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground">` + `忽略`.

#### 4. Message Todo Card (`WorkbenchTodoCard`) — 「消息事项」 Tab

- **Data Source:** `invoke<TodoItem[] | { items?: TodoItem[] }>('listTodos', { status: 'open', limit: 150 })` (same contract as `src/stores/workbenchStore.ts:175`).
- **Smart 3-Tier Grouping (Tailored for 380px Scanning):**
  1. **待我拍板** (`--signal-p1` dot): `item.investStatus === 'concluded' || item.investStatus === 'pending_send' || Boolean(item.suspectedResolvedAt)` (exact `isActionable()` semantics from `WorkbenchView.tsx:44-50`).
  2. **置顶与排查中** (`--signal-p2` dot): Not in Tier 1, and `Boolean(item.pinned) || item.investStatus === 'investigating' || item.investStatus === 'awaiting_reply'`.
  3. **其他待办** (`--muted-foreground` dot): Remaining open items.
  - Sorting within each tier: `pinned` first -> earliest non-zero `dueAt` -> latest `lastActivityAt` desc.
- **Status Badge Mapping (Real `TodoItem` Fields):**
  - `investStatus === 'concluded'` -> `<Badge variant="done">结论就绪</Badge>`
  - `investStatus === 'pending_send'` -> `<Badge variant="p1">待发追问</Badge>`
  - `Boolean(suspectedResolvedAt)` (when not `concluded`/`pending_send`) -> `<Badge variant="p1">疑似解决</Badge>`
  - `investStatus === 'investigating'` -> `<Badge variant="p2">排查中{round ? \` R${round}\` : ''}</Badge>`
  - `investStatus === 'awaiting_reply'` -> `<Badge variant="p2">等回复</Badge>`
  - `investStatus === 'stopped'` -> `<Badge variant="neutral">已停止</Badge>`
  - Fallback (no `investStatus`): priority badge (`high`/`P0` -> `p0`, `medium`/`P1` -> `p1`, otherwise `neutral` category tag).
- **Card Surface:** `rounded-xl border p-2.5 flex flex-col gap-2 transition-colors`. Items in **待我拍板** use subtle `border-signal-p1-border` (or `border-signal-done-border` when `concluded`) so decision-ready cards stand out cleanly without harsh borders; others use `border-border hover:border-widget-border-strong`.
- **Card Anatomy (4 compact rows):**
  1. **Status & Time Header (`flex items-center gap-1 flex-wrap`):**
     - Leading `Pin` icon (`size-3 text-signal-p1 shrink-0`) if `item.pinned`.
     - Primary status `<Badge>` (from mapping above).
     - Project chip (if `item.projectName || item.project || item.projectId`): `<Badge variant="neutral" className="rounded-sm max-w-[120px] truncate">{projectLabel}</Badge>`.
     - Right-aligned deadline or activity time (`ml-auto shrink-0`): if `item.dueAt > 0`, show `formatDdl(item.dueAt, now)` chip (`Clock` + `type-widget-mono`); otherwise show `relTime(item.lastActivityAt)` (`type-widget-mono text-muted-foreground`).
  2. **Title & AI Summary (`flex flex-col gap-1`):**
     - `<div className="type-widget-card-title text-foreground line-clamp-2">{item.title}</div>`
     - If `item.summary`: `<div className="type-widget-body text-widget-ink-secondary line-clamp-2">{item.summary}</div>`
  3. **Chat Source Row (`flex items-center gap-1.5 min-w-0 text-muted-foreground`):**
     - Conversation type icon: `User` (`size-3 shrink-0`, `私聊`) when `Number(item.conversationType) === 1`, or `Users` (`size-3 shrink-0`, `群组`) when `Number(item.conversationType) === 3`.
     - `<span className="type-widget-meta truncate">{item.conversationTitle || '未命名会话'}</span>`
     - Optional merged message count (if `Number(item.sourceCount || 0) > 1`): `<span className="type-widget-mono shrink-0 text-muted-foreground/80">· {item.sourceCount}条</span>`.
     - If `item.dueAt > 0` took the top-right slot, append `relTime(item.lastActivityAt)` at the right end of this row.
  4. **Inline Action Bar (`pt-2 border-t border-border/70 flex items-center justify-between gap-1.5`):**
     - Left: `<Button variant="outline" size="xs">` with `ExternalLink` (`size-3`) + **「打开工单」** -> invokes `invoke('oaWidget.openMain', { tab: 'workbench', todoId: item.id })`.
     - Right (`flex items-center gap-1 shrink-0`):
       - **「完成」**: `<Button variant="ghost" size="xs" className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done">` (`Check` `size-3`) -> invokes `invoke('completeTodo', { todoId: item.id })` + refreshes list.
       - **「忽略」**: `<Button variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground">` -> invokes `invoke('dismissTodo', { todoId: item.id, scope: 'todo' })` + refreshes list.

#### 5. Compact Bottom Drawers (`OaBottomDrawers`) & Message Status Footer

- **OA Tab — Dual Collapsible Dock:**
  - Container: `shrink-0 border-t border-border bg-widget-toolbar`.
  - **Mutual-exclusion behavior:** Expanding `已自动办理` collapses `已自动过滤` and vice versa, guaranteeing the main OA feed never gets squeezed off-screen at `420px` minimum height.
  - **Drawer 1 — `已自动办理`:** Trigger `h-9 w-full px-3 flex items-center justify-between hover:bg-accent transition-colors`: Lucide `Zap` (`size-3.5 text-signal-p1`) + `type-widget-section` `"已自动办理"` + tabular count `<Badge variant="neutral" className="type-widget-mono">{autoTotal || autoLogs.length}</Badge>` + animated `ChevronRight`/`ChevronDown` (`size-3.5 text-muted-foreground`). Expanded content sits inside `<ScrollArea className="max-h-40">` with compact `rounded-lg border border-border bg-card p-2 flex flex-col gap-1` log cards displaying `<Badge variant={dryRun ? 'p1' : 'done'}>{dryRun ? 'Dry-Run 演练' : '真实执行'}</Badge>`, status `<Badge>`, `fmtOaShortTime(log.createdAt)`, `log.messageTitle || log.messageGuid`, optional `log.reason`, and `原文链接` ghost link button.
  - **Drawer 2 — `已自动过滤`:** Trigger `h-9 w-full px-3 flex items-center justify-between hover:bg-accent transition-colors`: Lucide `Shield` (`size-3.5 text-muted-foreground`) + `type-widget-section text-widget-ink-secondary` `"已自动过滤"` + tabular count pill + chevron. Expanded items show `msg.title`, `fmtOaShortTime(msg.sendTime)`, `msg.fromUser · msg.reason || '已过滤'`, and `<Button variant="outline" size="xs">` `"捞回并记住"` calling `oaUpdateVerdict` with `{ messageGuid, action: 'rescue', remember: true }`.
- **消息事项 Tab — Status Footer:**
  - Single compact bar (`h-7 shrink-0 px-3 border-t border-border bg-widget-toolbar flex items-center justify-between`): Left shows live summary (`共 {total} 项 · 待拍板 {actionable}` in `type-widget-mono text-muted-foreground`); Right shows subtle text action `打开排查工作台` (`ExternalLink` `size-3`) invoking `oaWidget.openMain({ tab: 'workbench' })`.

---

## States, Motion & Micro-Interactions

### Required Surface States

| State | Specification |
| --- | --- |
| **Loading** | Render 3 stacked card `Skeleton`s matching real card geometry (`rounded-xl border border-border bg-card p-2.5 flex flex-col gap-2`: pill row + 2 title bars + action footer bar). Never render a centered spinner or `"正在加载…"` plain text wall. |
| **Empty (OA Tab)** | Centered compact guidance block inside feed (`py-12 px-4 flex flex-col items-center text-center gap-2`): `CheckCircle2` (`size-6 text-muted-foreground/60`), title `当前暂无 OA 待办`, hint `开启 OA 消息归纳总开关后将按轮询间隔自动同步`, plus `<Button variant="outline" size="xs">立即同步并研判</Button>`. |
| **Empty (消息事项 Tab)** | Centered compact guidance block: `Inbox` (`size-6 text-muted-foreground/60`), title `当前暂无活跃消息事项`, hint `点击扫描从近期聊天记录中提取待办事项`, plus `<Button variant="outline" size="xs">立即扫描消息</Button>`. |
| **Error Banner** | Conditional top strip below category tabs (`px-2.5 py-1.5 bg-signal-p0-soft text-signal-p0 border-b border-signal-p0-border flex items-center gap-1.5`): `AlertTriangle` (`size-3.5 shrink-0`), truncated error text with full message in `Tooltip`, and `X` dismiss button (`size-5`) that clears `error`. |
| **Busy / In-Flight** | Per-card mutations (`done`, `ignored`, `setPriority`, `rescue`, `completeTodo`, `dismissTodo`) set `opacity-60 pointer-events-none` on **only** the acting card while disabling its controls; header sync spins `RefreshCw` without blocking card reading. |
| **Focus-Visible** | Unlayered rule for keyboard navigation so it cleanly beats utility resets: `outline: 2px solid var(--ring); outline-offset: 2px; --tw-ring-shadow: 0 0 #0000;` on buttons, tabs, and links; `ring-2 ring-ring/35 border-ring` on `SelectTrigger`. |

### Motion Discipline

- **Duration & Curve:** `150ms–180ms` `cubic-bezier(0.2, 0, 0, 1)` (crisp ease-out) on hover backgrounds, border shifts, tab active indicators, and drawer chevrons.
- **No Page-Load Choreography:** Feed cards mount immediately without staggered entrance delays—users open the widget to read in <300ms, never to watch animations.
- **No Gratuitous Bounce:** Zero spring overshoot, scale-popping buttons, or pulsing attention rings.
- **Reduced Motion:** Wrap all transitions cleanly under `@media (prefers-reduced-motion: reduce)` fallback to `0ms`.

---

## Do's and Don'ts & Verification Checklist

### Do:

- **Do** use `shadcn/ui` (`style: mira`, `base: radix`, `iconLibrary: lucide`) primitives (`Button`, `Badge`, `Tabs`, `Card`, `ScrollArea`, `Collapsible`, `Select`, `Tooltip`, `Separator`, `Skeleton`) for every interactive surface in the widget.
- **Do** preserve every legacy `--bg-*`, `--text-*`, `--border-*`, `--brand*`, `--success*`, `--warning*`, and `--danger*` variable in `src/styles/tokens.css` untouched so main-window views never regress.
- **Do** apply `tabular-nums` (`type-widget-mono`) on every count badge, DDL countdown, timestamp, and investigation round indicator.
- **Do** portal all floating menus and tooltips (`SelectPrimitive.Portal`, `TooltipPrimitive.Portal`) so nothing clips inside `overflow-hidden` shells or `ScrollArea`.
- **Do** wrap `OaWidgetApp` in `<TooltipProvider delayDuration={350}>` and provide tooltips for every icon-only button and clamped title.
- **Do** keep every card action control aligned to `26px` (`h-[26px]`) and every header icon button aligned to `28px` (`size-7`).
- **Do** use `flex flex-col gap-*` and `size-*` consistently across all widget components.
- **Do** use Lucide icons (`Clock`, `AlertCircle`, `Zap`, `Shield`, `Pin`, `User`, `Users`, `Sun`, `Moon`) at consistent `1.75` stroke weight.

### Don't:

- **Don't** use `border-l-[3px]` or any one-sided vertical colored bar on rounded cards.
- **Don't** ship raw Unicode emojis (`⏰`, `⚡`, `🛡`) as UI icons anywhere in the widget.
- **Don't** use native `<select>` for the priority switcher—always use portaled Radix `Select`.
- **Don't** register custom typography sizes under `@theme { --text-* }` (causes `cn()` collisions with `text-muted-foreground`); use `@utility type-widget-*`.
- **Don't** use `space-y-*` margins, neon dark-mode glows, gradient text, eyebrow kickers above section headers, or modal dialogs for inline triage actions.
- **Don't** allow horizontal overflow or header button wrapping at `320×420px` minimum window size.
- **Don't** introduce any credential access (`aes_token`, `document.cookie`, `setting_rong`) or unwhitelisted IPC calls in renderer files.

---

### Builder Integration Notes & Verification Checklist

The next implementation worker must verify every item below before completion:

1. **Main-Process Deep-Link Extension (`electron/main/ipc.ts`):**
   - Extend `'oaWidget.openMain'` (currently lines 380–393, which hardcodes `nav:openOa`) to accept optional `args?: { tab?: 'oa' | 'workbench'; todoId?: string; messageGuid?: string }`:
     - When `args?.tab === 'workbench'`: emit `nav:openTodo` with `{ todoId: String(args.todoId || '') }` (which `src/App.tsx:61-66` already handles; if `todoId` is empty, also handle switching tab to `'workbench'` in `App.tsx` or fall back cleanly).
     - Otherwise (default): emit `nav:openOa` with `{ messageGuid: String(args?.messageGuid || '') }` so existing OA behavior stays 100% backward compatible.
2. **Self-Test Compatibility (`scripts/selftest-oa-m5.mjs`):**
   - Retain all required literal strings in `src/features/oa/OaWidgetApp.tsx` (lines 195–219 of `selftest-oa-m5.mjs`): `'OA 待办小工具'`, `'groupByTemplate: true'`, `'已合并 '`, `'collapsedCount'`, `'邮件已读·持续追踪'`, `'P0 紧急必办'`, `'P1 重要关注'`, `'P2 一般提醒'`, `'已自动办理'`, `'已自动过滤'`, `'捞回并记住'`, `'rescue'`, `'oaUpdateVerdict'`, `'remember: true'`, `'Dry-Run'`, `'真实执行'`, `'oaWidget.setMode'`, `'oaWidget.openMain'`, `'oaWidget.hide'`, `'oa:updated'`, `'oa:remind'`, `'oa:p0_alert'`, `'app-drag'`, `'app-no-drag'`.
   - Update `allowedOps` in `scripts/selftest-oa-m5.mjs` (lines 309–332) to include the four existing workbench IPC whitelist operations used by the new 「消息事项」 tab: `'listTodos'`, `'scanTodos'`, `'completeTodo'`, `'dismissTodo'` (verify all four are already handled by `runtime.dispatch` in main process).
3. **Visual & Responsive Verification:**
   - Zero horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`) at both `380×640` and `320×420` (and `320×440`).
   - Toggle Light ("Warm Paper & Carbon Ink") and Dark ("Machined Slate HUD") in the widget header; confirm persistence across reload and contrast legibility on every badge, button, select popup, and tooltip.
   - Open priority `Select` on the bottom-most visible card inside the feed and verify the dropdown portals cleanly above the footer dock without clipping.
   - Open both tabs (`OA` and `消息事项`), verify live count updates when completing/ignoring items, and confirm mutual-exclusion collapse on `已自动办理` / `已自动过滤`.
   - Open the main window (`WorkbenchView`, `OaView`, `SettingsView`) in both Light and Dark mode and confirm **zero visual drift**.
4. **Build & Test Gates:**
   - `node scripts/run-selftests.mjs` passes all tests (0 failures).
   - `pnpm build` (main + preload + renderer) succeeds cleanly with zero TypeScript/Vite errors in widget and UI component files.
   - Confirm no real customer names, personal names, or credentials appear in source or documentation.
