import { LinkButton } from './controls';

export interface QrDownload {
  label: string;
  href: string;
  filename: string;
}

/** The only light surface of the app. Rendered for links alone: a computed row has nothing to encode. */
export function QrIsland({ preview, alt, downloads }: { preview: string; alt: string; downloads: readonly QrDownload[] }) {
  return (
    <div className="wg-qr">
      {/* A plain img: the code has to reach the screen pixel for pixel. */}
      <img src={preview} alt={alt} width={176} height={176} />
      <ul className="wg-qr-downloads">
        {downloads.map(({ label, href, filename }) => (
          <li key={label}><LinkButton href={href} download={filename}>{label}</LinkButton></li>
        ))}
      </ul>
    </div>
  );
}
