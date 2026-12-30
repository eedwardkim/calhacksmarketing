'use client';

import type { Density } from '@waggle/ui';
import { Check, Section } from '@waggle/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { densityCookie } from '../../shell/density';

const CHOICES: readonly { value: Density; label: string }[] = [
  { value: 'comfortable', label: 'Comfortable (42 px rows, default)' },
  { value: 'compact', label: 'Compact (34 px rows)' },
];

export function DisplayTab({ density }: { density: Density }) {
  const router = useRouter();
  const [chosen, setChosen] = useState(density);

  function choose(value: Density) {
    document.cookie = densityCookie(value);
    setChosen(value);
    router.refresh(); // the server reads the cookie and renders the frame
  }

  return (
    <Section title="Display density">
      <fieldset className="settings-group">
        <legend className="wg-legend">Row height of tables</legend>
        {CHOICES.map(({ value, label }) => (
          <Check key={value} type="radio" name="density" value={value} checked={chosen === value} onChange={() => choose(value)}>{label}</Check>
        ))}
      </fieldset>
      <p className="wg-secondary">Display density applies to this browser only; server-synced presets are not available yet.</p>
    </Section>
  );
}
