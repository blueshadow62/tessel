# 차곡 / Tessel Design System (`DESIGN.md`)

Single Source of Truth for the **차곡 (Chagok) / Tessel** desktop & web UI.

## 1. Selected Design Profile
- **Profile C — Productivity & Team Collaboration Software (Microsoft Fluent 2 + Atlassian Design System)**
- Single-system policy: Do not mix conflicting layout/radius/density presets from other profiles.

## 2. Layout Grid & Breakpoints
| Breakpoint | Viewport Width | Grid Columns | Gutter | Margin | Drawer Behavior |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Compact (Mobile)** | `< 600px` | `4` | `12px` (`--space-150`) | `16px` (`--space-200`) | Closed by default; fixed slide-over overlay |
| **Medium (Tablet)** | `600px–839px` | `8` | `16px` (`--space-200`) | `24px` (`--space-300`) | Closed by default; fixed slide-over overlay |
| **Expanded** | `840px–1199px` | `12` | `20px` (`--space-250`) | `24px` (`--space-300`) | Closed by default; overlay below `1024px`, docks `300px` at `>= 1024px` when opened |
| **Large (Desktop)** | `>= 1200px` | `12` | `24px` (`--space-300`) | `32px` (`--space-400`) | Closed by default; docks as a `300px` right inspector/AI panel when opened |

## 3. Hard Token Constraints
- **Spacing**: `0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64px` via `var(--space-*)` only.
- **Typography**: `12, 13, 14, 16, 20, 24, 32px` via `var(--font-size-*)` only. Body `>= 14px`, zero micro-text `< 12px`.
- **Hierarchy**: `Display (32px) > H1 (24px) > H2 (20px) > H3 (16px) >= Body (14px) >= Caption (12px)`.
- **Border Radius**: `0, 4, 8, 12, 9999px` via `var(--radius-*)` only (`--radius-card: 12px`, `--radius-control: 8px`).
- **Control Heights**: Desktop toolbar `32px` (`--control-height-sm`), default `36px` (`--control-height-md`), Mobile `< 600px` mandatory `44px` (`--control-height-lg`).
- **WCAG 2.2 Accessibility & Contrast (SC 1.4.3 / 1.4.11 / 2.5.8)**:
  - Normal text `>= 4.5:1` (`--color-text-muted: #596370`), Large text & UI borders `>= 3.0:1` (`--color-border-control: #768396`).
  - Hit targets `>= 44×44px` on mobile, `>= 32×32px` on desktop, `>= 8px` (`--space-100`) gap between adjacent controls.
  - Honor `@media (prefers-reduced-motion: reduce)` and `min-height` for 200% text scaling.
- **Brand & Semantic Colors**:
  - Primary Brand: Indigo `#5046E5` (`--color-brand-primary`), Soft `#EEEDFD`
  - Paid Makeup Accent: Hermes Orange `#F37021` (decorative/border) & AA-compliant fill `#C2410C` (`5.18:1` on white), Soft `#FFF7ED`
  - Unpaid Makeup: Sky Blue `#0284C7` (`--color-info-text`), Soft `#E0F2FE`
  - Swap Candidate: Emerald `#15803D` (`--color-success-text`), Soft `#DCFCE7`
  - Changed Lesson: Amber `#B45309` (`--color-warning-text`), Soft `#FEF3C7`
  - Cancelled (Slashed): Subtle diagonal hatching (`#F8FAFC` / `#DBE1EA`)
- **Themes** (`<html data-theme>`, stored in `localStorage` as `tessel.theme`): `light` (default `:root`), `dark` (calm slate), `invert` (monochrome on `#000000`).
  - Themes override color/shadow tokens in `tokens.css` only; components never branch on the theme. `--color-text-inverse` is the text color on filled controls in every theme.
  - `invert` separates cell states by shape: hatching = cancelled, two bars = paid, one bar = unpaid, corner = changed, ring + fill = swap.
  - Theme blocks live inside `@media screen`, so A4 print always uses the light palette.
- **RTL Support**: Use CSS Logical Properties (`margin-inline`, `padding-inline`, `border-inline-start`, `inset-inline-end`) so Arabic (`dir="rtl"`) mirrors cleanly.
