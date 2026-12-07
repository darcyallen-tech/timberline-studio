/** Material box after a MOSS Prompt Rewriter pass. Pure: no React, no generation. */

/** Rock Extra details are appended to Material. Other presets leave the extra field unused. */
export function foldMaterialExtra(subject: string, extra: string, presetKey: string): string {
  const b = subject.trim();
  const x = extra.trim();
  if (presetKey !== 'rock' || !x) return b;
  return b.endsWith('.') ? `${b} ${/[.!?]$/.test(x) ? x : `${x}.`}` : `${b}, ${x}`;
}

export type MaterialRewrite = {
  subject: string;
  extra: string;
  /** Extra details were already inside the prompt the rewriter saw, so they are cleared. */
  clearedExtra: boolean;
};

/**
 * Put a non-empty rewritten caption into Material.
 * Extra details that were folded into that prompt are cleared so the next
 * generation does not append them again. An empty caption changes nothing.
 * The Prompt Rewriter checkbox is not part of this result.
 */
export function materialAfterRewrite(input: {
  rewrittenPrompt: string;
  subject: string;
  extra: string;
  presetKey: string;
}): MaterialRewrite | null {
  const caption = (input.rewrittenPrompt ?? '').trim();
  if (!caption) return null;
  const extra = input.extra ?? '';
  const folded = extra.trim().length > 0
    && input.presetKey === 'rock'
    && foldMaterialExtra(input.subject, extra, input.presetKey) !== input.subject.trim();
  return { subject: caption, extra: folded ? '' : extra, clearedExtra: folded };
}

/**
 * Prompt actually sent after a rewrite, while Material still holds that caption.
 * Camera tags and foliage framing are not glued on. Those suffixes are a different
 * embed-cache key than the `(caption, enhancer=false)` handoff, so the next batch
 * would reload Qwen even though the user did not edit the text.
 * Returns null when the caption was edited, or when rock Extra details were typed back in.
 */
export function verbatimRewrittenPrompt(input: {
  subject: string;
  extra: string;
  presetKey: string;
  caption: string | null | undefined;
}): string | null {
  const caption = (input.caption ?? '').trim();
  if (!caption) return null;
  const subject = (input.subject ?? '').trim().replace(/\s+/g, ' ');
  if (subject !== caption.trim().replace(/\s+/g, ' ')) return null;
  if (input.presetKey === 'rock' && (input.extra ?? '').trim()) return null;
  return caption;
}
