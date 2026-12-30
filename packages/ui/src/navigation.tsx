export interface TabLink {
  href: string;
  label: string;
  current: boolean;
}

/** Tabs are links: each has its own URL, so back, bookmarks and a session loss all behave. */
export function TabLinks({ label, items, page = false }: { label: string; items: readonly TabLink[]; page?: boolean }) {
  return (
    <nav aria-label={label}>
      <ul className="wg-tabs">
        {items.map((item) => (
          <li key={item.href}>
            <a href={item.href} aria-current={item.current ? (page ? 'page' : 'true') : undefined}>{item.label}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
