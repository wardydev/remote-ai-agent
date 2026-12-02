/** Telegram's HTML subset only. Model/source HTML is always escaped as data. */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Render a small Markdown subset; never trust HTML or links supplied by a model. */
export function telegramHtml(text: string): string {
  // Truncate input, never the generated tags/entities. Leave room for a suffix.
  const bounded = text.length > 3800 ? text.slice(0, 3750).replace(/[\uD800-\uDBFF]$/, '') + '\n… Lanjutan tersedia di Detail.' : text;
  // Telegram does not permit code entities inside bold/italic entities.
  const styled = (html: string, tag: 'b' | 'i'): string => html.split(/(<code>[\s\S]*?<\/code>)/g)
    .map((part, index) => index % 2 ? part : part ? `<${tag}>${part}</${tag}>` : '').join('');
  const inline = (value: string): string => value.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g).map(part => {
    if (part.startsWith('`') && part.endsWith('`')) return '<code>' + escapeTelegramHtml(part.slice(1, -1)) + '</code>';
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return styled(inline(part.slice(2, -2)), 'b');
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return styled(inline(part.slice(1, -1)), 'i');
    return escapeTelegramHtml(part);
  }).join('');
  return bounded.split(/(```[\s\S]*?(?:```|$))/g).map(part => {
    if (part.startsWith('```')) {
      const raw = part.slice(3).replace(/```$/, '');
      const body = raw.replace(/^[A-Za-z0-9_+.-]*\n/, '');
      return '<pre>' + escapeTelegramHtml(body) + '</pre>';
    }
    return part.split('\n').map(line => {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      if (heading) return styled(inline(heading[1]!), 'b');
      return inline(line.replace(/^\s*[*-]\s+/, '• '));
    }).join('\n');
  }).join('');
}
