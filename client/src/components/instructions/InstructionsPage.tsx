import {
  VOICE_ACTIONS,
  CORE_ACTIONS,
  ACTION_DESCRIPTIONS,
  ACTION_RECOMMENDED_CLIPS,
  AUDIO_REQUIREMENTS,
} from '@/types/voicepack';

export function InstructionsPage() {
  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* What is this */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-3">What is this?</h2>
        <p className="text-mew-muted leading-relaxed">
          MewVoice lets you make custom cat voices for{' '}
          <span className="text-mew-text font-medium">Mewgenics</span>.
        </p>
        <p className="text-mew-muted leading-relaxed mt-3">
          Each cat uses a voice pack made of short clips for meowing, taking hits,
          purring, and more. Record or upload your audio here and MewVoice converts
          it to the format the game expects and packs it into a ZIP.
        </p>
      </section>

      {/* How it works */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-4">How it works</h2>
        <ol className="space-y-3 text-mew-muted list-decimal list-inside">
          <li>
            <span className="text-mew-text font-medium">Name your pack:</span>{' '}
            pick a name and gender, plus a short description if you want.
          </li>
          <li>
            <span className="text-mew-text font-medium">Add clips:</span>{' '}
            record with your mic or upload audio files. Progress saves automatically.
          </li>
          <li>
            <span className="text-mew-text font-medium">Preview:</span> click the
            dice button to hear random pitch shifts like the game uses.
          </li>
          <li>
            <span className="text-mew-text font-medium">Build:</span> once every
            required action has at least one clip, click Build to convert, trim,
            normalize, and zip your pack.
          </li>
          <li>
            <span className="text-mew-text font-medium">Download:</span> grab the
            generated ZIP file.
          </li>
          <li>
            <span className="text-mew-text font-medium">Publish (optional):</span>{' '}
            share it in the community library (requires Steam login).
          </li>
          <li>
            <span className="text-mew-text font-medium">Browse &amp; preview:</span>{' '}
            on <span className="text-mew-text font-medium">Browse Packs</span>, click
            a pack&apos;s play button for a random clip, click any category pill to
            audition that action, or click an active sort tab a second time to reverse
            the sort order.
          </li>
          <li>
            <span className="text-mew-text font-medium">Install:</span> use
            MewVoice Desktop (Windows &amp; Linux / Steam Deck) or extract manually
            (details below).
          </li>
        </ol>
      </section>

      {/* Voice actions */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-2">Voice actions</h2>
        <p className="text-mew-muted text-sm mb-4">
          Based on all 186 built-in voice packs in the game files. Six actions
          are required. Three are optional.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-mew-muted border-b border-mew-border/30">
                <th className="pb-2 pr-4">Action</th>
                <th className="pb-2 pr-4">Description</th>
                <th className="pb-2 pr-4 text-center">Recommended</th>
                <th className="pb-2 pr-4 text-center">Game range</th>
                <th className="pb-2 text-center">Required</th>
              </tr>
            </thead>
            <tbody>
              {VOICE_ACTIONS.map((action) => {
                const rec = ACTION_RECOMMENDED_CLIPS[action];
                const isCore = CORE_ACTIONS.includes(action);
                return (
                  <tr
                    key={action}
                    className="border-b border-mew-border/10 text-mew-muted"
                  >
                    <td className="py-2 pr-4 text-mew-text font-medium whitespace-nowrap">
                      {action}
                    </td>
                    <td className="py-2 pr-4 text-xs leading-snug">
                      {ACTION_DESCRIPTIONS[action]}
                    </td>
                    <td className="py-2 pr-4 text-center text-mew-text">
                      {rec.recommended}
                    </td>
                    <td className="py-2 pr-4 text-center">
                      {rec.gameMin}–{rec.gameMax}
                    </td>
                    <td className="py-2 text-center">
                      {isCore ? (
                        <span className="text-mew-accent font-medium">Yes</span>
                      ) : (
                        <span className="text-mew-muted">No</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Audio format */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-3">Audio format</h2>
        <p className="text-mew-muted text-sm mb-4">
          Record in any format your browser supports (usually WebM), or upload
          WAV, MP3, OGG, etc.
        </p>

        <ul className="space-y-1 text-mew-muted text-sm">
          <li>
            <span className="text-mew-text">Format:</span> WAV (uncompressed)
          </li>
          <li>
            <span className="text-mew-text">Sample rate:</span>{' '}
            {AUDIO_REQUIREMENTS.sampleRate.toLocaleString()} Hz
          </li>
          <li>
            <span className="text-mew-text">Channels:</span> Mono
          </li>
          <li>
            <span className="text-mew-text">Bit depth:</span>{' '}
            {AUDIO_REQUIREMENTS.bitDepth}-bit
          </li>
          <li>
            <span className="text-mew-text">Max clip length:</span>{' '}
            {AUDIO_REQUIREMENTS.maxDurationSec}s
          </li>
          <li>Silence trimmed automatically</li>
          <li>Normalized to -16 LUFS</li>
        </ul>

        <p className="text-mew-muted text-xs mt-4">
          Files are converted automatically when you build.
        </p>
      </section>

      {/* Recording tips */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-3">Recording tips</h2>
        <ul className="space-y-2 text-mew-muted text-sm list-disc list-inside">
          <li>Keep clips short. Most are under 1.5 seconds.</li>
          <li>
            Record multiple variations. Four per action is a good baseline.
          </li>
          <li>
            The game applies random pitch shifts on playback.
          </li>
          <li>A quiet room helps.</li>
          <li>
            Gender limits which cats can use the pack. Male voices go to male cats, female to female.
          </li>
          <li>
            <span className="text-mew-text font-medium">Sing clips</span> are not
            melodies. They are short meows the game repeats at different pitches.
            Keep them under ~0.7s. If you skip Sing, the game uses your first
            Normal clip instead.
          </li>
        </ul>
      </section>

      {/* Installation */}
      <section className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        <h2 className="text-2xl font-bold mb-3">Installing voice packs</h2>

        <p className="text-mew-muted text-sm mb-4">
          Voice packs are installed using the{' '}
          <span className="text-mew-text font-medium">MewVoice Desktop</span> app,
          which manages your packs and registers them with{' '}
          <a
            href="https://www.nexusmods.com/mewgenics/mods/1"
            target="_blank"
            rel="noopener noreferrer"
            className="text-mew-accent hover:underline"
          >
            Mewtator
          </a>
          .
        </p>

        <h3 className="text-lg font-bold mt-4 mb-2">Setup</h3>
        <ol className="space-y-3 text-mew-muted text-sm list-decimal list-inside mb-4">
          <li>
            <span className="text-mew-text font-medium">Install Mewtator:</span>{' '}
            follow the instructions on the{' '}
            <a
              href="https://www.nexusmods.com/mewgenics/mods/1"
              target="_blank"
              rel="noopener noreferrer"
              className="text-mew-accent hover:underline"
            >
              Nexus Mods page
            </a>{' '}
            to set up the mod loader.
          </li>
          <li>
            <span className="text-mew-text font-medium">Download MewVoice Desktop:</span>{' '}
            grab the latest release from{' '}
            <a
              href="https://github.com/bobloy/MewVoice/releases"
              target="_blank"
              rel="noopener noreferrer"
              className="text-mew-accent hover:underline"
            >
              GitHub Releases
            </a>{' '}
            or{' '}
            <a
              href="https://www.nexusmods.com/mewgenics/mods/76"
              target="_blank"
              rel="noopener noreferrer"
              className="text-mew-accent hover:underline"
            >
              NexusMods
            </a>
            .
          </li>
          <li>
            <span className="text-mew-text font-medium">Set your mods folder:</span>{' '}
            open <span className="text-mew-text font-medium">Settings</span> and click{' '}
            <span className="text-mew-text font-medium">Auto-Detect</span>, or{' '}
            <span className="text-mew-text font-medium">Browse</span> to your Mewtator{' '}
            <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">mods</code>{' '}
            folder (or your Mewgenics{' '}
            <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">mods</code>{' '}
            folder on v1.2+).
          </li>
        </ol>

        <h3 className="text-lg font-bold mt-4 mb-2">Mewgenics v1.2+ compatibility</h3>
        <p className="text-mew-muted text-sm mb-3 leading-relaxed">
          Mewgenics v1.2+ requires a{' '}
          <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">modinfo.gon</code>{' '}
          manifest in every mod folder. Both packs built on{' '}
          <span className="text-mew-text font-medium">mewvoice.com</span> and{' '}
          <span className="text-mew-text font-medium">MewVoice Desktop</span> generate{' '}
          <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">
            requires_version [1.0 1.1 1.2]
          </code>{' '}
          automatically without overwriting custom edits. If you prefer launching
          v1.2+ without Mewtator, point MewVoice Desktop at your game&apos;s{' '}
          <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">mods</code>{' '}
          folder and add{' '}
          <code className="bg-mew-bg rounded px-1.5 py-0.5 text-xs font-mono">
            -modpaths 1 &quot;mods/MewVoice&quot;
          </code>{' '}
          to Steam Launch Options.
        </p>

        <h3 className="text-lg font-bold mt-4 mb-2">Installing packs</h3>
        <ol className="space-y-3 text-mew-muted text-sm list-decimal list-inside mb-4">
          <li>
            <span className="text-mew-text font-medium">Install a pack:</span>{' '}
            install published packs directly from{' '}
            <span className="text-mew-text font-medium">Browse Library</span> in the
            desktop app, or import a downloaded ZIP.
          </li>
          <li>
            <span className="text-mew-text font-medium">Enable and adjust:</span>{' '}
            toggle packs on or off, set spawn weights, and mute base game voices.
          </li>
          <li>
            <span className="text-mew-text font-medium">Regenerate and play:</span>{' '}
            apply your patch (or enable Auto-Sync in Settings) and launch the game.
          </li>
        </ol>

        <div className="mt-4 bg-mew-accent/10 rounded-lg p-4 border border-mew-accent/30">
          <p className="text-mew-accent text-sm font-medium mb-1">Why a desktop app?</p>
          <p className="text-mew-muted text-xs leading-relaxed">
            The game reads one merged patch file listing all active voice packs and
            their spawn weights. MewVoice Desktop updates that{' '}
            <code className="font-mono">catgen.gon.patch</code> file automatically
            when you add packs, change weights, or mute base voices, without touching
            base game files.
          </p>
        </div>
      </section>
    </div>
  );
}
