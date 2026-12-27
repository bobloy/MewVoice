import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PlaygroundPanel from '@/components/panels/PlaygroundPanel';
import { VOICE_ACTIONS } from '@/lib/playground/actions';
import type { InstalledVoicePack } from '@/types/manager';

describe('Desktop PlaygroundPanel UI', () => {
  const samplePack: InstalledVoicePack = {
    id: 'alley_cat',
    name: 'Alley Cat',
    folderName: 'alley_cat',
    gonFileName: 'alley_cat.gon',
    author: 'Tester',
    gender: 'male',
    description: '',
    isEnabled: true,
    frequency: 1,
    isBasePack: false,
    installedAt: '',
    clipCounts: { Normal: 3, Hit: 2 },
  };

  it('renders the original SVG cat, all 9 voice actions, pitch slider, and Sing Studio', () => {
    render(
      <PlaygroundPanel
        packs={[samplePack]}
        modRoot="C:/Mods"
        selection={{ kind: 'demo' }}
        onSelect={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenLibrary={vi.fn()}
      />,
    );

    expect(screen.getByRole('img')).toBeInTheDocument();
    for (const action of VOICE_ACTIONS) {
      expect(screen.getByTitle(new RegExp(`^Play ${action} \\(`))).toBeInTheDocument();
    }
    expect(screen.getByLabelText(/voice pitch/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sing a tune/i })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /choose singing melody/i })).toBeInTheDocument();
  });

  it('allows cycling coat palette and switching to an installed pack', () => {
    const onSelect = vi.fn();
    render(
      <PlaygroundPanel
        packs={[samplePack]}
        modRoot="C:/Mods"
        selection={{ kind: 'demo' }}
        onSelect={onSelect}
        onOpenSettings={vi.fn()}
        onOpenLibrary={vi.fn()}
      />,
    );

    const coatBtn = screen.getByRole('button', { name: /^Coat:/ });
    const initialLabel = coatBtn.textContent;
    fireEvent.click(coatBtn);
    expect(coatBtn.textContent).not.toBe(initialLabel);

    const packSelect = screen.getByLabelText(/choose voice pack to test/i);
    fireEvent.change(packSelect, { target: { value: 'installed:alley_cat' } });
    expect(onSelect).toHaveBeenCalledWith({ kind: 'installed', packId: 'alley_cat' });
  });
});
