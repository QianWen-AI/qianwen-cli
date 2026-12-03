import React from 'react';
import { Box, Text } from 'ink';
import { theme, colors } from './theme.js';
import { visibleWidth, truncateByDisplayWidth, wrapText } from './textWrap.js';
import { useTerminalSize } from './useTerminalSize.js';

export interface SectionProps {
  title: string;
  subtitle?: string; // e.g., "Pro · ¥50/mo"
  children: React.ReactNode;
  footer?: string; // e.g., "5 models with free tier"
  /** Keep an opted-in static summary complete at narrow widths. */
  wrapFooter?: boolean;
  paddingLeft?: number;
  borderStyle?: 'single' | 'double';
  titleDivider?: string;
  /**
   * Cap the section's display width and truncate title/footer to fit.
   * Only interactive full-screen consumers pass this (wrapped lines break
   * Ink's frame erasure there); one-shot static rendering stays untouched.
   */
  maxWidth?: number;
}

/**
 * Section component for grouping related content with a title bar.
 * Used by usage summary (Free Tier, Token Plan, Pay-as-you-go sections).
 *
 * Renders:
 *   ── Title ─────────────────────────────────────────────────────
 *   [children]
 *   ──────────────────────────────────────────────────────────────
 *   footer
 */
export function Section({
  title,
  subtitle,
  children,
  footer,
  wrapFooter = false,
  paddingLeft = 2,
  borderStyle = 'single',
  titleDivider,
  maxWidth,
}: SectionProps) {
  const { columns } = useTerminalSize();
  const effectiveColumns = maxWidth != null ? Math.min(columns, maxWidth) : columns;
  const sectionWidth = effectiveColumns - paddingLeft;
  const border = titleDivider ?? (borderStyle === 'double' ? '═' : '─');

  const rawTitle = subtitle ? `${title}  ${theme.symbols.dot}  ${subtitle}` : title;
  // Reserve one column for the mandatory trailing dash so the line never wraps.
  const titlePart =
    maxWidth != null ? truncateByDisplayWidth(rawTitle, Math.max(1, sectionWidth - 1)) : rawTitle;
  const titleLen = visibleWidth(titlePart);
  const dashesAfter = Math.max(0, sectionWidth - titleLen);
  const footerText =
    footer != null && maxWidth != null && !wrapFooter
      ? truncateByDisplayWidth(footer, Math.max(1, sectionWidth))
      : footer;

  return (
    <Box flexDirection="column" paddingLeft={paddingLeft}>
      {/* Single Text (nested spans) with truncate-end: during a resize Ink
          re-renders the stale strings at the new, narrower layout width before
          React recomputes them — a two-Text row would fold/overflow, spiking
          output height into Ink's clearTerminal (\x1b[3J) path. Steady-state
          this is a no-op (title+dashes are sized to fit by construction). */}
      <Text wrap="truncate-end">
        <Text bold color={colors.brand}>
          {titlePart}
        </Text>
        <Text color={colors.border}>{border.repeat(Math.max(1, dashesAfter))}</Text>
      </Text>

      {/* Content */}
      <Box flexDirection="column">{children}</Box>

      {/* Footer separator */}
      {footer && (
        <Text color={colors.border} wrap="truncate-end">
          {border.repeat(Math.max(0, sectionWidth))}
        </Text>
      )}

      {/* Footer text */}
      {footer && (
        <Box flexDirection="column">
          {(wrapFooter ? wrapText(footer!, Math.max(1, sectionWidth)) : [footerText]).map(
            (line, index) => (
              <Text key={index} color={colors.muted} wrap="truncate-end">
                {line}
              </Text>
            ),
          )}
        </Box>
      )}
    </Box>
  );
}
