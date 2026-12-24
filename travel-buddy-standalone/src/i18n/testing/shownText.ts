/**
 * For component tests: the text an element shows, however many pieces it is made of. `Seen by: {name}` may be one
 * child or two, and a sentence may hold elements; none of that is what a test about its wording is about.
 */
export function shownText(element: { props: Record<string, unknown> }): string {
  const read = (child: unknown): string => {
    if (Array.isArray(child)) return child.map(read).join('');
    if (typeof child === 'string' || typeof child === 'number') return String(child);
    return child !== null && typeof child === 'object' && 'props' in child ? read((child as { props: { children?: unknown } }).props.children) : '';
  };
  return read(element.props.children);
}
