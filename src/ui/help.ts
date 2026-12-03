import type { Help } from 'commander';
import { padEndVisible, visibleWidth, wrapText } from './textWrap.js';

const HELP_DESCRIPTION_GAP = 4;
const MAX_HELP_WIDTH = 80;
const HELP_RIGHT_MARGIN = 1;
const MIN_DESCRIPTION_WIDTH = 24;

/** Resolve a help width that cannot cross the current terminal's right edge. */
export function resolveHelpWidth(helper: Help): number {
  const requestedWidth = helper.helpWidth;
  const configuredWidth =
    typeof requestedWidth === 'number' && Number.isFinite(requestedWidth) && requestedWidth > 0
      ? Math.min(Math.floor(requestedWidth), MAX_HELP_WIDTH)
      : MAX_HELP_WIDTH;
  const terminalWidth = process.stdout.columns;
  if (!Number.isFinite(terminalWidth) || terminalWidth <= HELP_RIGHT_MARGIN) {
    return configuredWidth;
  }
  return Math.max(1, Math.min(configuredWidth, Math.floor(terminalWidth) - HELP_RIGHT_MARGIN));
}

/** Wrap free-form help text while keeping every physical line inside the help indent. */
export function formatHelpParagraph(
  text: string,
  leadingIndent: string,
  helpWidth: number,
): string[] {
  const contentWidth = Math.max(1, helpWidth - visibleWidth(leadingIndent));
  return wrapText(text, contentWidth).map((line) => (line ? `${leadingIndent}${line}` : ''));
}

/** Align descriptions beside names; scoped commands may opt into narrow-screen stacking. */
export function formatHelpEntry(
  name: string,
  nameWidth: number,
  description: string,
  leadingIndent: string,
  helpWidth: number,
  styleName: (value: string) => string = (value) => value,
  stackInNarrowTerminals = false,
): string[] {
  const paddedName = padEndVisible(name, nameWidth + HELP_DESCRIPTION_GAP);
  const descriptionColumn = visibleWidth(leadingIndent) + visibleWidth(paddedName);
  const longestWordWidth = Math.max(0, ...description.split(/\s+/).map(visibleWidth));
  if (
    stackInNarrowTerminals &&
    helpWidth - descriptionColumn < Math.max(MIN_DESCRIPTION_WIDTH, longestWordWidth + 2)
  ) {
    // Give long identifiers enough space to remain copyable in narrow help.
    const nameIndent = name.match(/^\s*/)?.[0] ?? '';
    return [
      ...formatHelpParagraph(name, leadingIndent, helpWidth).map(styleName),
      ...formatHelpParagraph(description, `${leadingIndent}${nameIndent}  `, helpWidth),
    ];
  }
  const descriptionLines = wrapText(description, Math.max(1, helpWidth - descriptionColumn));
  return descriptionLines.map((line, index) =>
    index === 0
      ? `${leadingIndent}${styleName(paddedName)}${line}`
      : `${' '.repeat(descriptionColumn)}${line}`,
  );
}

/** Keep short enums compact; give long identifiers and large lists their own lines. */
export function formatAllowedValuesHelp(values: readonly string[]): string {
  if (values.length === 0) return '';
  const compact = `Allowed values: ${values.join(', ')}`;
  if (values.every((value) => visibleWidth(value) <= 16) && visibleWidth(compact) <= 60) {
    return compact;
  }
  return `Allowed values:\n${values.map((value) => `  ${value}`).join('\n')}`;
}
