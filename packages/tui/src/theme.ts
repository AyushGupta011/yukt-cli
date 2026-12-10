/**
 * Centralized design tokens for the yukt-cli terminal UI.
 * Every TUI component should import from here instead of hardcoding colors,
 * border styles, icons, or spacing values.
 */

export const theme = {
  colors: {
    /** Primary brand accent (cyan) — used for active borders, highlights, branding */
    primary: '#06b6d4',
    /** Dimmed primary — used for less prominent primary elements */
    primaryDim: '#0891b2',
    /** Success state */
    success: '#22c55e',
    /** Error / destructive state */
    error: '#ef4444',
    /** Warning / attention state */
    warning: '#eab308',
    /** Default text color */
    text: 'white',
    /** Muted / secondary text */
    textDim: 'gray',
    /** Surface / card background */
    surface: '#1a1a1a',
    /** Default border color (muted) */
    border: '#374151',
    /** Accent border color (primary) */
    borderAccent: '#06b6d4',
  },

  border: {
    /** Unified border style across all components */
    style: 'round' as const,
  },

  icons: {
    running: '●',
    success: '✓',
    error: '✗',
    pending: '○',
    thinking: '❖',
    bar: '┃',
    separator: '│',
    dot: '·',
  },

  spacing: {
    /** Standard vertical margin between sections */
    sectionGap: 1,
    /** Standard horizontal padding inside bordered containers */
    containerPadX: 1,
  },
} as const;

/** Convenience type for theme-aware components */
export type Theme = typeof theme;
