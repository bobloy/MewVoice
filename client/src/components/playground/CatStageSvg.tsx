/**
 * 100% original hand-drawn-style SVG cat stage for the MewVoice Cat Playground.
 * Responds to all 9 MewVoice actions + Idle, live Web Audio RMS lip-sync,
 * blinking, singing note pitch, and procedural cat coats/traits.
 */

import { useId } from 'react';
import type { VoiceAction } from '@/types/voicepack';
import type { CatTraits } from '@/lib/playground/catTraits';
import './playground.css';

export type CatStageAction = 'Idle' | VoiceAction;

interface CatStageSvgProps {
  traits: CatTraits;
  action: CatStageAction;
  /** 0..1 audio-driven mouth opening level */
  mouthOpen: number;
  /** Periodic idle eye blink */
  isBlinking: boolean;
  /** Current singing note semitone offset (drives head tilt & note height) */
  singNoteSemitone: number | null;
  /** Triggered when the user clicks/pets the cat directly on stage */
  onPetCat?: () => void;
}

function getStageBodyClass(action: CatStageAction): string {
  switch (action) {
    case 'Happy':
      return 'mew-cat-hop';
    case 'Hit':
      return 'mew-cat-shake';
    case 'Purr':
      return 'mew-cat-purr';
    case 'Sing':
      return 'mew-cat-sing';
    case 'Death':
      return '';
    default:
      return 'mew-cat-breathe';
  }
}

function getEarRotation(action: CatStageAction): number {
  switch (action) {
    case 'Angry':
    case 'Hiss':
      return 24;
    case 'Hit':
      return 20;
    case 'Sad':
    case 'Death':
      return 16;
    case 'Happy':
    case 'Sing':
      return -4;
    default:
      return 0;
  }
}

function getHeadTransform(action: CatStageAction, singNoteSemitone: number | null, mouthOpen: number): string {
  switch (action) {
    case 'Death':
      return 'translate(14, 34) rotate(26, 180, 148)';
    case 'Sad':
      return 'translate(0, 7) rotate(-4, 180, 148)';
    case 'Angry':
      return 'translate(0, 5) rotate(2, 180, 148)';
    case 'Hiss':
      return 'translate(-2, -3) rotate(-3, 180, 148)';
    case 'Purr':
      return 'translate(0, 6)';
    case 'Happy':
      return 'translate(0, -4)';
    case 'Sing': {
      const pitchLift = singNoteSemitone !== null ? Math.max(-6, Math.min(12, singNoteSemitone)) : 4;
      const tilt = -2 - (pitchLift / 12) * 7 - mouthOpen * 3;
      const liftY = -2 - (pitchLift / 12) * 4;
      return `translate(0, ${liftY.toFixed(1)}) rotate(${tilt.toFixed(1)}, 180, 148)`;
    }
    default:
      return mouthOpen > 0.15 ? `translate(0, ${(-mouthOpen * 2.5).toFixed(1)})` : '';
  }
}

function getNoteColor(semitone: number | null): string {
  if (semitone === null) return '#E8C56E';
  if (semitone >= 9) return '#F2A365';
  if (semitone >= 5) return '#E8C56E';
  if (semitone >= 2) return '#9CC78A';
  return '#85B8D9';
}

export function CatStageSvg({
  traits,
  action,
  mouthOpen,
  isBlinking,
  singNoteSemitone,
  onPetCat,
}: CatStageSvgProps) {
  const uid = useId().replace(/:/g, '');
  const bodyClipId = `cat-body-clip-${uid}`;
  const headClipId = `cat-head-clip-${uid}`;
  const spotlightId = `stage-spot-${uid}`;

  const { coat, pattern, ears, eyeStyle, eyeColor, eyeColorRight, accessory, tailStyle, chonk } = traits;
  const earRot = getEarRotation(action);
  const headTransform = getHeadTransform(action, singNoteSemitone, mouthOpen);
  const bodyAnimClass = getStageBodyClass(action);
  const isFierce = action === 'Angry' || action === 'Hiss';
  const tailClass = isFierce ? 'mew-cat-tail-fast' : action === 'Death' || action === 'Sad' ? '' : 'mew-cat-tail';
  const showBlush = action === 'Happy' || action === 'Purr' || action === 'Sing';

  // Ensure expressive animation even if Web Audio analyser reads 0 (e.g., very quiet clip or jsdom)
  const clampedMouth = Math.max(0, Math.min(1, mouthOpen));
  const openAmount =
    action === 'Idle' || action === 'Purr'
      ? clampedMouth * 0.4
      : Math.max(clampedMouth, action === 'Sing' ? 0.35 : 0.25);

  const noteColor = getNoteColor(singNoteSemitone);
  const noteOffsetY = singNoteSemitone !== null ? Math.max(-16, Math.min(12, -singNoteSemitone * 1.1)) : 0;

  return (
    <div className="relative select-none">
      <svg
        viewBox="0 0 360 280"
        role="img"
        aria-label={`${traits.name} the ${coat.label} cat — ${action}`}
        onClick={onPetCat}
        className={`w-full max-w-[380px] mx-auto block rounded-xl border border-mew-border/20 bg-mew-bg/80 ${
          onPetCat ? 'cursor-pointer' : ''
        }`}
      >
        <defs>
          <radialGradient id={spotlightId} cx="50%" cy="42%" r="58%">
            <stop offset="0%" stopColor={action === 'Sing' ? '#4F4334' : '#3C3530'} stopOpacity="0.95" />
            <stop offset="65%" stopColor="#26221F" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#191614" stopOpacity="1" />
          </radialGradient>

          <clipPath id={bodyClipId}>
            <path d="M 128 228 C 118 190 132 146 180 144 C 228 146 242 190 232 228 C 216 239 144 239 128 228 Z" />
          </clipPath>

          <clipPath id={headClipId}>
            <path d="M 122 118 C 120 82 146 66 180 66 C 214 66 240 82 238 118 C 238 148 214 162 180 162 C 146 162 122 148 122 118 Z" />
          </clipPath>
        </defs>

        {/* Cozy studio backdrop */}
        <rect x="0" y="0" width="360" height="280" fill={`url(#${spotlightId})`} />

        {/* Soft overhead stage beam */}
        <polygon
          points="128,0 232,0 296,260 64,260"
          fill={action === 'Sing' ? '#E5A65E' : '#C4B8A9'}
          opacity={action === 'Sing' ? 0.11 : 0.045}
        />

        {/* Floor horizon line */}
        <line x1="20" y1="224" x2="340" y2="224" stroke="#C4B8A9" strokeOpacity="0.1" strokeWidth="1.5" />

        {/* Woven stage rug */}
        <ellipse cx="180" cy="236" rx="116" ry="26" fill="#3B332D" stroke="#5C6349" strokeOpacity="0.45" strokeWidth="2" />
        <ellipse
          cx="180"
          cy="236"
          rx="96"
          ry="18"
          fill="none"
          stroke="#C47A4A"
          strokeOpacity="0.3"
          strokeWidth="1.5"
          strokeDasharray="6 5"
        />

        {/* Singing spotlight pulse ring on floor */}
        {action === 'Sing' && (
          <ellipse
            cx="180"
            cy="232"
            rx="84"
            ry="18"
            fill="none"
            stroke={noteColor}
            strokeWidth="2.5"
            className="mew-cat-pulse-ring"
          />
        )}

        {/* Ground contact shadow */}
        <ellipse
          cx="180"
          cy="234"
          rx={action === 'Death' ? 70 : action === 'Happy' ? 46 : 56}
          ry="11"
          fill="#120F0D"
          opacity="0.52"
        />

        {/* Whole cat character group */}
        <g className={bodyAnimClass}>
          {/* Tail (behind body) */}
          <g
            className={tailClass}
            transform={action === 'Death' || action === 'Sad' ? 'rotate(24, 222, 206)' : undefined}
          >
            {tailStyle === 'curled' && (
              <path
                d="M 222 208 C 258 206 274 176 262 156 C 254 142 238 148 242 162"
                fill="none"
                stroke={coat.outline}
                strokeWidth={isFierce ? 22 : 18}
                strokeLinecap="round"
              />
            )}
            {tailStyle === 'curled' && (
              <path
                d="M 222 208 C 258 206 274 176 262 156 C 254 142 238 148 242 162"
                fill="none"
                stroke={pattern === 'calico' && coat.secondary ? coat.secondary : coat.body}
                strokeWidth={isFierce ? 15 : 12}
                strokeLinecap="round"
              />
            )}

            {tailStyle === 'fluffy' && (
              <>
                <path
                  d="M 222 208 C 260 202 282 166 266 142 C 256 128 238 134 242 152 C 246 168 236 184 220 192 Z"
                  fill={coat.body}
                  stroke={coat.outline}
                  strokeWidth="3.2"
                  strokeLinejoin="round"
                />
                <circle cx="262" cy="146" r="6" fill={coat.belly} opacity="0.6" />
              </>
            )}

            {tailStyle === 'swishy' && (
              <>
                <path
                  d="M 222 206 C 250 198 256 164 274 150 C 284 142 292 148 286 158"
                  fill="none"
                  stroke={coat.outline}
                  strokeWidth={isFierce ? 20 : 16}
                  strokeLinecap="round"
                />
                <path
                  d="M 222 206 C 250 198 256 164 274 150 C 284 142 292 148 286 158"
                  fill="none"
                  stroke={coat.body}
                  strokeWidth={isFierce ? 13 : 10}
                  strokeLinecap="round"
                />
              </>
            )}

            {/* Tail stripes for tabby */}
            {pattern === 'tabby' && tailStyle !== 'fluffy' && (
              <g stroke={coat.pattern} strokeWidth="3" strokeLinecap="round">
                <line x1="244" y1="196" x2="250" y2="202" />
                <line x1="258" y1="176" x2="266" y2="180" />
              </g>
            )}
          </g>

          {/* Body group with subtle chonk scale & Death slump */}
          <g
            transform={
              action === 'Death'
                ? `translate(180, 218) rotate(18) scale(${chonk}, 0.92) translate(-180, -218)`
                : `translate(180, 200) scale(${chonk}, 1) translate(-180, -200)`
            }
          >
            {/* Hiss puffed shoulder spikes behind torso */}
            {action === 'Hiss' && (
              <path
                d="M 122 184 L 111 176 L 124 168 L 115 157 L 132 154 M 238 184 L 249 176 L 236 168 L 245 157 L 228 154"
                fill={coat.body}
                stroke={coat.outline}
                strokeWidth="3"
                strokeLinejoin="round"
              />
            )}

            {/* Base seated torso */}
            <path
              d="M 128 228 C 118 190 132 146 180 144 C 228 146 242 190 232 228 C 216 239 144 239 128 228 Z"
              fill={coat.body}
            />

            {/* Clipped body markings */}
            <g clipPath={`url(#${bodyClipId})`}>
              {pattern === 'tabby' && (
                <g stroke={coat.pattern} strokeWidth="6" strokeLinecap="round" opacity="0.72">
                  <path d="M 120 172 Q 140 176 146 170" fill="none" />
                  <path d="M 118 192 Q 139 196 147 190" fill="none" />
                  <path d="M 122 212 Q 140 214 146 210" fill="none" />
                  <path d="M 240 172 Q 220 176 214 170" fill="none" />
                  <path d="M 242 192 Q 221 196 213 190" fill="none" />
                  <path d="M 238 212 Q 220 214 214 210" fill="none" />
                </g>
              )}

              {pattern === 'spots' && (
                <g fill={coat.pattern} opacity="0.78">
                  <ellipse cx="142" cy="182" rx="16" ry="12" transform="rotate(-14, 142, 182)" />
                  <ellipse cx="222" cy="196" rx="18" ry="13" transform="rotate(16, 222, 196)" />
                  <circle cx="212" cy="166" r="10" />
                </g>
              )}

              {pattern === 'calico' && (
                <>
                  <ellipse cx="140" cy="184" rx="26" ry="22" fill={coat.pattern} />
                  <ellipse cx="224" cy="198" rx="25" ry="20" fill={coat.secondary || '#433D39'} />
                </>
              )}

              {/* Belly / chest patch */}
              {pattern === 'tuxedo' ? (
                <path d="M 156 146 L 180 216 L 204 146 Z" fill={coat.belly} />
              ) : (
                <ellipse cx="180" cy="198" rx="28" ry="30" fill={coat.belly} opacity="0.86" />
              )}
            </g>

            {/* Torso outline */}
            <path
              d="M 128 228 C 118 190 132 146 180 144 C 228 146 242 190 232 228 C 216 239 144 239 128 228 Z"
              fill="none"
              stroke={coat.outline}
              strokeWidth="3.2"
              strokeLinejoin="round"
            />

            {/* Front paws */}
            <g transform={action === 'Happy' ? 'translate(0, -6)' : undefined}>
              <ellipse
                cx="155"
                cy="227"
                rx="15"
                ry="10"
                fill={pattern === 'tuxedo' ? coat.belly : coat.body}
                stroke={coat.outline}
                strokeWidth="3"
              />
              <line x1="150" y1="227" x2="150" y2="235" stroke={coat.outline} strokeWidth="2" strokeLinecap="round" />
              <line x1="158" y1="227" x2="158" y2="235" stroke={coat.outline} strokeWidth="2" strokeLinecap="round" />

              {/* Right paw lifts dramatically when singing! */}
              <g transform={action === 'Sing' ? 'translate(8, -22) rotate(-26, 205, 227)' : undefined}>
                <ellipse
                  cx="205"
                  cy="227"
                  rx="15"
                  ry="10"
                  fill={pattern === 'tuxedo' ? coat.belly : coat.body}
                  stroke={coat.outline}
                  strokeWidth="3"
                />
                <line x1="201" y1="227" x2="201" y2="235" stroke={coat.outline} strokeWidth="2" strokeLinecap="round" />
                <line x1="209" y1="227" x2="209" y2="235" stroke={coat.outline} strokeWidth="2" strokeLinecap="round" />
              </g>
            </g>

            {/* Neck accessories */}
            {accessory === 'collar' && (
              <g>
                <path
                  d="M 146 154 Q 180 170 214 154"
                  fill="none"
                  stroke="#B84A39"
                  strokeWidth="7"
                  strokeLinecap="round"
                />
                <path
                  d="M 146 154 Q 180 170 214 154"
                  fill="none"
                  stroke={coat.outline}
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <circle cx="180" cy="167" r="6.5" fill="#E6B84C" stroke={coat.outline} strokeWidth="2.2" />
                <line x1="176" y1="169" x2="184" y2="169" stroke={coat.outline} strokeWidth="1.6" />
              </g>
            )}

            {accessory === 'bowtie' && (
              <g transform="translate(180, 162)">
                <path
                  d="M -2 0 L -18 -9 L -18 9 Z M 2 0 L 18 -9 L 18 9 Z"
                  fill="#C4524A"
                  stroke={coat.outline}
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
                <circle cx="0" cy="0" r="4.5" fill="#E0756B" stroke={coat.outline} strokeWidth="2.2" />
              </g>
            )}

            {accessory === 'bandana' && (
              <path
                d="M 144 154 Q 180 165 216 154 L 180 189 Z"
                fill="#5C6349"
                stroke={coat.outline}
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
            )}
          </g>

          {/* Articulated head group */}
          <g transform={headTransform}>
            {/* Left ear */}
            <g transform={`rotate(${-earRot}, 136, 84)`}>
              {ears === 'folded' ? (
                <>
                  <path
                    d="M 126 94 C 118 68 140 54 158 72 L 136 86 Z"
                    fill={coat.body}
                    stroke={coat.outline}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <path d="M 130 85 C 128 73 139 67 148 75 Z" fill={coat.earInner} />
                </>
              ) : (
                <>
                  <path
                    d="M 126 96 L 122 48 L 160 72 Z"
                    fill={pattern === 'calico' ? coat.pattern : coat.body}
                    stroke={coat.outline}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <path d="M 132 86 L 130 60 L 151 74 Z" fill={coat.earInner} />
                  {ears === 'tufted' && (
                    <path
                      d="M 122 48 L 116 37 M 122 48 L 127 38"
                      stroke={coat.outline}
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                  )}
                </>
              )}
            </g>

            {/* Right ear */}
            <g transform={`rotate(${earRot}, 224, 84)`}>
              {ears === 'folded' ? (
                <>
                  <path
                    d="M 234 94 C 242 68 220 54 202 72 L 224 86 Z"
                    fill={coat.body}
                    stroke={coat.outline}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <path d="M 230 85 C 232 73 221 67 212 75 Z" fill={coat.earInner} />
                </>
              ) : ears === 'notched' ? (
                <>
                  <path
                    d="M 234 96 L 236 74 L 228 69 L 237 64 L 238 48 L 200 72 Z"
                    fill={pattern === 'calico' && coat.secondary ? coat.secondary : coat.body}
                    stroke={coat.outline}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <path d="M 228 86 L 230 60 L 209 74 Z" fill={coat.earInner} />
                </>
              ) : (
                <>
                  <path
                    d="M 234 96 L 238 48 L 200 72 Z"
                    fill={pattern === 'calico' && coat.secondary ? coat.secondary : coat.body}
                    stroke={coat.outline}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <path d="M 228 86 L 230 60 L 209 74 Z" fill={coat.earInner} />
                  {ears === 'tufted' && (
                    <path
                      d="M 238 48 L 244 37 M 238 48 L 233 38"
                      stroke={coat.outline}
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                  )}
                </>
              )}
            </g>

            {/* Head base fill */}
            <path
              d="M 122 118 C 120 82 146 66 180 66 C 214 66 240 82 238 118 C 238 148 214 162 180 162 C 146 162 122 148 122 118 Z"
              fill={coat.body}
            />

            {/* Clipped head markings */}
            <g clipPath={`url(#${headClipId})`}>
              {pattern === 'tabby' && (
                <g stroke={coat.pattern} strokeWidth="4.2" strokeLinecap="round" opacity="0.78">
                  <line x1="180" y1="66" x2="180" y2="85" />
                  <line x1="168" y1="68" x2="171" y2="83" />
                  <line x1="192" y1="68" x2="189" y2="83" />
                  <line x1="122" y1="112" x2="136" y2="115" />
                  <line x1="122" y1="124" x2="136" y2="124" />
                  <line x1="238" y1="112" x2="224" y2="115" />
                  <line x1="238" y1="124" x2="224" y2="124" />
                </g>
              )}

              {pattern === 'tuxedo' && (
                <path
                  d="M 152 162 C 146 136 160 120 180 116 C 200 120 214 136 208 162 Z"
                  fill={coat.belly}
                />
              )}

              {pattern === 'spots' && (
                <circle cx="152" cy="108" r="21" fill={coat.pattern} opacity="0.72" />
              )}

              {pattern === 'calico' && (
                <>
                  <ellipse cx="144" cy="86" rx="28" ry="22" fill={coat.pattern} />
                  <ellipse cx="218" cy="92" rx="26" ry="24" fill={coat.secondary || '#433D39'} />
                </>
              )}
            </g>

            {/* Head outline */}
            <path
              d="M 122 118 C 120 82 146 66 180 66 C 214 66 240 82 238 118 C 238 148 214 162 180 162 C 146 162 122 148 122 118 Z"
              fill="none"
              stroke={coat.outline}
              strokeWidth="3.2"
              strokeLinejoin="round"
            />

            {/* Crown accessory on top of head */}
            {accessory === 'crown' && (
              <g transform="translate(180, 62) rotate(-6)">
                <path
                  d="M -18 6 L -20 -11 L -8 -2 L 0 -15 L 8 -2 L 20 -11 L 18 6 Z"
                  fill="#E8B84B"
                  stroke={coat.outline}
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
                <circle cx="0" cy="-1" r="2.2" fill="#C4524A" />
              </g>
            )}

            {/* Soft cheek blush */}
            {showBlush && (
              <g opacity="0.5">
                <ellipse cx="140" cy="126" rx="10" ry="5.5" fill="#E38B82" />
                <ellipse cx="220" cy="126" rx="10" ry="5.5" fill="#E38B82" />
              </g>
            )}

            {/* Eyes — 10 expressive action states */}
            <g>
              {action === 'Hit' ? (
                <g stroke={coat.outline} strokeWidth="3.6" strokeLinecap="round" fill="none">
                  <path d="M 146 105 L 160 112 L 146 119" />
                  <path d="M 214 105 L 200 112 L 214 119" />
                </g>
              ) : action === 'Happy' ? (
                <g stroke={coat.outline} strokeWidth="3.6" strokeLinecap="round" fill="none">
                  <path d="M 144 115 Q 156 101 168 115" />
                  <path d="M 192 115 Q 204 101 216 115" />
                </g>
              ) : action === 'Purr' ? (
                <g stroke={coat.outline} strokeWidth="3.4" strokeLinecap="round" fill="none">
                  <path d="M 145 113 Q 156 121 167 113" />
                  <path d="M 193 113 Q 204 121 215 113" />
                </g>
              ) : action === 'Death' ? (
                <g stroke={coat.outline} strokeWidth="3.5" strokeLinecap="round">
                  <line x1="147" y1="104" x2="165" y2="120" />
                  <line x1="165" y1="104" x2="147" y2="120" />
                  <line x1="195" y1="104" x2="213" y2="120" />
                  <line x1="213" y1="104" x2="195" y2="120" />
                </g>
              ) : action === 'Sing' ? (
                singNoteSemitone !== null && singNoteSemitone >= 7 ? (
                  /* High-note sparkling starry eyes */
                  <g>
                    <circle cx="156" cy="111" r="10.5" fill={eyeColor} stroke={coat.outline} strokeWidth="2.8" />
                    <circle cx="156" cy="111" r="5" fill="#171412" />
                    <circle cx="152.5" cy="107" r="3" fill="#FFF" />
                    <circle cx="160" cy="114" r="1.5" fill="#FFF" />

                    <circle cx="204" cy="111" r="10.5" fill={eyeColorRight} stroke={coat.outline} strokeWidth="2.8" />
                    <circle cx="204" cy="111" r="5" fill="#171412" />
                    <circle cx="200.5" cy="107" r="3" fill="#FFF" />
                    <circle cx="208" cy="114" r="1.5" fill="#FFF" />
                  </g>
                ) : (
                  /* Passionate arched closed singing eyes */
                  <g stroke={coat.outline} strokeWidth="3.4" strokeLinecap="round" fill="none">
                    <path d="M 144 114 Q 156 103 168 113" />
                    <path d="M 192 113 Q 204 103 216 114" />
                  </g>
                )
              ) : action === 'Idle' && isBlinking ? (
                <g stroke={coat.outline} strokeWidth="3.2" strokeLinecap="round" fill="none">
                  <path d="M 145 113 Q 156 117 167 113" />
                  <path d="M 193 113 Q 204 117 215 113" />
                </g>
              ) : (
                /* Open eyes: Idle, Normal, Angry, Hiss, Sad */
                <g>
                  {/* Left eye */}
                  <circle
                    cx="156"
                    cy="112"
                    r={action === 'Sad' || action === 'Hiss' || eyeStyle === 'wide' ? 11.5 : 10}
                    fill={eyeColor}
                    stroke={coat.outline}
                    strokeWidth="2.8"
                  />
                  {/* Right eye */}
                  <circle
                    cx="204"
                    cy="112"
                    r={action === 'Sad' || action === 'Hiss' || eyeStyle === 'wide' ? 11.5 : 10}
                    fill={eyeColorRight}
                    stroke={coat.outline}
                    strokeWidth="2.8"
                  />

                  {/* Pupils */}
                  {isFierce ? (
                    <>
                      <ellipse cx="156" cy="112" rx="2.6" ry="8" fill="#151210" />
                      <ellipse cx="204" cy="112" rx="2.6" ry="8" fill="#151210" />
                    </>
                  ) : (
                    <>
                      <ellipse
                        cx="156"
                        cy="112"
                        rx={action === 'Sad' ? 6.5 : eyeStyle === 'wide' ? 6.2 : 5}
                        ry={action === 'Sad' ? 7 : 6.4}
                        fill="#151210"
                      />
                      <ellipse
                        cx="204"
                        cy="112"
                        rx={action === 'Sad' ? 6.5 : eyeStyle === 'wide' ? 6.2 : 5}
                        ry={action === 'Sad' ? 7 : 6.4}
                        fill="#151210"
                      />
                    </>
                  )}

                  {/* Gloss highlights */}
                  <circle cx="152.5" cy="108" r={action === 'Sad' ? 3.5 : 2.6} fill="#FFF" />
                  <circle cx="200.5" cy="108" r={action === 'Sad' ? 3.5 : 2.6} fill="#FFF" />
                  {action === 'Sad' && (
                    <>
                      <circle cx="160" cy="116" r="1.8" fill="#D5EEFF" />
                      <circle cx="208" cy="116" r="1.8" fill="#D5EEFF" />
                    </>
                  )}

                  {/* Sleepy half-lids for Idle/Normal sleepy eye style */}
                  {eyeStyle === 'sleepy' && (action === 'Idle' || action === 'Normal') && (
                    <>
                      <path d="M 144 108 L 168 108 L 168 99 L 144 99 Z" fill={coat.body} />
                      <path d="M 192 108 L 216 108 L 216 99 L 192 99 Z" fill={coat.body} />
                      <line x1="145" y1="108" x2="167" y2="108" stroke={coat.outline} strokeWidth="2.8" strokeLinecap="round" />
                      <line x1="193" y1="108" x2="215" y2="108" stroke={coat.outline} strokeWidth="2.8" strokeLinecap="round" />
                    </>
                  )}

                  {/* Eyebrows for Angry / Hiss / Sad */}
                  {isFierce && (
                    <g stroke={coat.outline} strokeWidth="3.8" strokeLinecap="round">
                      <line x1="142" y1="97" x2="168" y2="105" />
                      <line x1="218" y1="97" x2="192" y2="105" />
                    </g>
                  )}
                  {action === 'Sad' && (
                    <g stroke={coat.outline} strokeWidth="3" strokeLinecap="round">
                      <line x1="143" y1="102" x2="166" y2="96" />
                      <line x1="217" y1="102" x2="194" y2="96" />
                    </g>
                  )}
                </g>
              )}
            </g>

            {/* Whiskers */}
            <g
              stroke={coat.outline}
              strokeWidth="2.1"
              strokeLinecap="round"
              opacity="0.78"
              transform={isFierce ? 'scale(1.06, 1) translate(-10, 0)' : undefined}
            >
              <line x1="104" y1="116" x2="130" y2="120" />
              <line x1="100" y1="127" x2="128" y2="127" />
              <line x1="106" y1="138" x2="130" y2="134" />
              <line x1="256" y1="116" x2="230" y2="120" />
              <line x1="260" y1="127" x2="232" y2="127" />
              <line x1="254" y1="138" x2="230" y2="134" />
            </g>

            {/* Nose */}
            <path
              d="M 174 122 Q 180 120 186 122 L 180 128 Z"
              fill={coat.nose}
              stroke={coat.outline}
              strokeWidth="2"
              strokeLinejoin="round"
            />

            {/* Mouth — live Web Audio RMS lip-sync */}
            <g>
              {action === 'Death' ? (
                <>
                  <path
                    d="M 168 138 Q 180 132 192 138"
                    fill="none"
                    stroke={coat.outline}
                    strokeWidth="2.8"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 177 136 C 176 151 189 154 190 139 Z"
                    fill="#E37E86"
                    stroke={coat.outline}
                    strokeWidth="2.3"
                    strokeLinejoin="round"
                  />
                  <line x1="183" y1="138" x2="183" y2="146" stroke={coat.outline} strokeWidth="1.4" />
                </>
              ) : openAmount < 0.08 ? (
                /* Classic relaxed :3 mouth */
                <path
                  d="M 168 134 Q 174 140 180 133 Q 186 140 192 134"
                  fill="none"
                  stroke={coat.outline}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
              ) : action === 'Sing' ? (
                /* Musical singing O mouth */
                <>
                  <ellipse
                    cx="180"
                    cy={138 + openAmount * 3}
                    rx={6.5 + openAmount * 5.5}
                    ry={6 + openAmount * 10}
                    fill="#4A1F24"
                    stroke={coat.outline}
                    strokeWidth="2.6"
                  />
                  <ellipse
                    cx="180"
                    cy={142 + openAmount * 7}
                    rx={4.5 + openAmount * 3}
                    ry={2.8 + openAmount * 2}
                    fill="#D96B78"
                  />
                </>
              ) : isFierce ? (
                /* Angry / Hiss open snarl with sharp fangs */
                <>
                  <path
                    d={`M 163 134 Q 180 128 197 134 Q 195 ${143 + openAmount * 14} 180 ${144 + openAmount * 14} Q 165 ${143 + openAmount * 14} 163 134 Z`}
                    fill="#4E1C22"
                    stroke={coat.outline}
                    strokeWidth="2.6"
                    strokeLinejoin="round"
                  />
                  {/* Upper fangs */}
                  <polygon points="168,133 171,141 174,133" fill="#FFF" stroke={coat.outline} strokeWidth="1.2" />
                  <polygon points="186,133 189,141 192,133" fill="#FFF" stroke={coat.outline} strokeWidth="1.2" />
                  {/* Inner tongue */}
                  <ellipse cx="180" cy={141 + openAmount * 8} rx="7" ry="3.5" fill="#D46674" />
                </>
              ) : action === 'Sad' ? (
                /* Trembling whimper frown */
                <ellipse
                  cx="180"
                  cy={140 + openAmount * 2}
                  rx={5.5 + openAmount * 3.5}
                  ry={4 + openAmount * 6.5}
                  fill="#4A1F24"
                  stroke={coat.outline}
                  strokeWidth="2.5"
                />
              ) : (
                /* Normal / Happy / Hit expressive meow mouth */
                <>
                  <path
                    d={`M 167 133 Q 174 137 180 132 Q 186 137 193 133 Q 192 ${141 + openAmount * 15} 180 ${142 + openAmount * 16} Q 168 ${141 + openAmount * 15} 167 133 Z`}
                    fill="#4F2026"
                    stroke={coat.outline}
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                  />
                  <ellipse
                    cx="180"
                    cy={139 + openAmount * 10}
                    rx={5 + openAmount * 3}
                    ry={2.6 + openAmount * 2.5}
                    fill="#DF7380"
                  />
                </>
              )}
            </g>
          </g>
        </g>

        {/* Action-specific particle overlays */}
        {action === 'Sing' && (
          <g fill={noteColor} fontWeight="700" fontFamily="serif">
            <text
              x="252"
              y={104 + noteOffsetY}
              fontSize="26"
              className="mew-cat-float-1"
            >
              ♪
            </text>
            <text
              x="92"
              y={114 + noteOffsetY * 0.8}
              fontSize="24"
              className="mew-cat-float-2"
            >
              ♫
            </text>
            <text
              x="236"
              y={74 + noteOffsetY * 1.2}
              fontSize="20"
              className="mew-cat-float-3"
            >
              ♩
            </text>
          </g>
        )}

        {action === 'Happy' && (
          <g>
            <path
              d="M 102 108 C 102 101 112 101 112 108 C 112 115 102 121 102 121 C 102 121 92 115 92 108 C 92 101 102 101 102 108 Z"
              fill="#E57A6B"
              className="mew-cat-float-1"
            />
            <path
              d="M 258 98 C 258 92 266 92 266 98 C 266 104 258 109 258 109 C 258 109 250 104 250 98 C 250 92 258 92 258 98 Z"
              fill="#E8B84B"
              className="mew-cat-float-2"
            />
            <path
              d="M 248 134 L 251 126 L 254 134 L 262 137 L 254 140 L 251 148 L 248 140 L 240 137 Z"
              fill="#F2D785"
              className="mew-cat-float-3"
            />
          </g>
        )}

        {action === 'Hit' && (
          <g>
            <g stroke="#F0B85A" strokeWidth="3" strokeLinecap="round">
              <line x1="88" y1="88" x2="104" y2="96" />
              <line x1="94" y1="70" x2="109" y2="82" />
              <line x1="272" y1="88" x2="256" y2="96" />
              <line x1="266" y1="70" x2="251" y2="82" />
            </g>
            <polygon
              points="146,44 149,52 157,52 151,57 153,65 146,60 139,65 141,57 135,52 143,52"
              fill="#F2C85B"
              className="mew-cat-float-1"
            />
            <polygon
              points="216,40 218,46 225,46 220,50 222,56 216,52 210,56 212,50 207,46 214,46"
              fill="#E8935A"
              className="mew-cat-float-2"
            />
          </g>
        )}

        {action === 'Angry' && (
          <g>
            {/* Comic anger cross-vein */}
            <g stroke="#E05A47" strokeWidth="3.2" strokeLinecap="round" fill="none">
              <path d="M 244 74 Q 250 80 244 86" />
              <path d="M 258 74 Q 252 80 258 86" />
              <path d="M 245 72 Q 251 78 257 72" />
              <path d="M 245 88 Q 251 82 257 88" />
            </g>
            <circle cx="104" cy="96" r="7" fill="#E8E0D4" opacity="0.55" className="mew-cat-float-1" />
            <circle cx="262" cy="108" r="6" fill="#E8E0D4" opacity="0.5" className="mew-cat-float-2" />
          </g>
        )}

        {action === 'Hiss' && (
          <g stroke="#E8E0D4" strokeWidth="2.6" strokeLinecap="round" opacity="0.78">
            <line x1="92" y1="126" x2="72" y2="122" />
            <line x1="94" y1="138" x2="70" y2="142" />
            <line x1="268" y1="126" x2="288" y2="122" />
            <line x1="266" y1="138" x2="290" y2="142" />
          </g>
        )}

        {action === 'Sad' && (
          <g>
            {/* Teardrops */}
            <path
              d="M 145 128 C 145 128 140 135 145 138 C 150 135 145 128 145 128 Z"
              fill="#7BB9E0"
              className="mew-cat-tear"
            />
            <path
              d="M 215 128 C 215 128 210 135 215 138 C 220 135 215 128 215 128 Z"
              fill="#7BB9E0"
              className="mew-cat-tear"
            />
            {/* Tiny rain cloud */}
            <path
              d="M 244 68 C 237 68 235 58 242 56 C 245 48 258 48 262 55 C 270 55 272 68 263 68 Z"
              fill="#7E8FA1"
              opacity="0.72"
            />
            <line x1="247" y1="74" x2="245" y2="82" stroke="#7BB9E0" strokeWidth="2" strokeLinecap="round" className="mew-cat-tear" />
            <line x1="258" y1="74" x2="256" y2="82" stroke="#7BB9E0" strokeWidth="2" strokeLinecap="round" className="mew-cat-tear" />
          </g>
        )}

        {action === 'Purr' && (
          <g stroke="#C47A4A" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity="0.72">
            <path d="M 96 146 Q 90 156 96 166" />
            <path d="M 86 142 Q 78 156 86 170" opacity="0.5" />
            <path d="M 264 146 Q 270 156 264 166" />
            <path d="M 274 142 Q 282 156 274 170" opacity="0.5" />
          </g>
        )}

        {action === 'Death' && (
          <g className="mew-cat-ghost">
            {/* Golden halo */}
            <ellipse cx="192" cy="64" rx="18" ry="5.5" fill="none" stroke="#F0C95C" strokeWidth="2.8" />
            {/* Tiny floating translucent cat spirit */}
            <path
              d="M 238 96 L 236 82 L 245 89 L 255 89 L 264 82 L 262 96 C 266 106 262 120 250 120 C 238 120 234 106 238 96 Z"
              fill="#E8E0D4"
              opacity="0.45"
            />
            <circle cx="246" cy="100" r="1.8" fill="#1C1917" opacity="0.65" />
            <circle cx="254" cy="100" r="1.8" fill="#1C1917" opacity="0.65" />
          </g>
        )}

        {action === 'Normal' && openAmount > 0.12 && (
          <g stroke="#C4B8A9" strokeWidth="2.4" strokeLinecap="round" fill="none" opacity="0.65">
            <path d="M 248 122 Q 256 128 248 136" />
            <path d="M 258 116 Q 268 128 258 142" opacity="0.45" />
          </g>
        )}
      </svg>
    </div>
  );
}
