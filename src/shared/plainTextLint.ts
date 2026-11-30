const FILE_PATH_RE = /(?:^|[\s「『(（])(?:[\w./-]+\.(?:tsx?|jsx?|css|scss|html|json|py|go|rs|vue|svelte)\b|(?:src|web|packages|components|pages)\/[\w./-]+)/i;
const TECH_TOKEN_RE = /\b(?:z-index|flex-shrink|flex-grow|white-space|nowrap|overflow-[xy]?|padding-(?:inline|block|left|right|top|bottom)|margin-(?:inline|block)|display:\s*\w+|grid-template|border-radius|useState|useEffect|className|props\.)\b|`[^`]+`/i;

export interface PlainTextLintInput {
  title: string;
  plain_summary?: string | null;
  checklist?: string[];
}

export function lintPlainJapanese(input: PlainTextLintInput): string[] {
  const warnings: string[] = [];
  const texts = [input.title, input.plain_summary ?? '', ...(input.checklist ?? [])].join('\n');

  if (input.title.trim().length > 40) {
    warnings.push('title is over 40 chars — shorten so it scans at a glance on mobile');
  }
  if (FILE_PATH_RE.test(texts)) {
    warnings.push('contains file path — move file/component names to meta and describe what changed visually in plain Japanese');
  }
  if (TECH_TOKEN_RE.test(texts)) {
    warnings.push('contains technical CSS/code terms — rewrite in beginner-friendly plain Japanese for quick visual review');
  }
  if (input.plain_summary && input.plain_summary.trim().length > 160) {
    warnings.push('plain_summary is over 160 chars — keep to 1-2 short plain-Japanese sentences');
  }

  return warnings;
}
