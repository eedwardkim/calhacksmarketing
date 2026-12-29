/** What a visitor gets, without scripts: dev-mode scripts embed absolute source paths of this checkout. */
export function visibleHtml(html: string): string {
  return html.replace(/<script\b[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<link\b[^>]*>/g, '');
}
