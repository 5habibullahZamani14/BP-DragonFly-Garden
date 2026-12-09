/*
 * GardenAtmosphere.tsx — Decorative background animations and brand mark.
 *
 * This file exports two components:
 *
 *   GardenAtmosphere — The full-screen animated background layer. It renders
 *     soft moving ink washes, glowing blobs, drifting leaves, and falling flowers.
 *     All elements are purely decorative, marked aria-hidden, and use
 *     pointer-events: none so they never interfere with interaction.
 *     The leaf and flower arrays are generated once on mount (in useEffect)
 *     with randomised positions, speeds, and sizes. I store them in state
 *     rather than computing them at render time so they stay stable across
 *     re-renders without causing layout thrash.
 *     The disableEffects prop lets staff views (payment, manager)
 *     opt out of the particle animations — the glow blobs still show but
 *     the moving elements are suppressed for a cleaner working interface.
 *
 *   DragonflyMark — A small dragonfly image used as a brand icon throughout
 *     the app (navigation headers, loading states). It is marked aria-hidden
 *     because it is always accompanied by visible text labelling the context.
 */

import { useEffect, useState, type CSSProperties } from "react";

const LEAF_DESIGNS = ["classic", "autumn"] as const;
const FLOWER_DESIGNS = ["daisy", "rosette", "cherry-blossom", "white-blossom"] as const;
const LEAF_PARTICLE_COUNT = 4;
const FLOWER_PARTICLE_COUNT = 6;
const MIN_FALL_DURATION_SECONDS = 36;
const FALL_DURATION_RANGE_SECONDS = 9;
const PREVIOUS_MIN_FALL_DURATION_SECONDS = 24;
const PREVIOUS_FALL_DURATION_RANGE_SECONDS = 12;
const PREVIOUS_FALL_SPEED_FACTOR = 0.85;
const TWIRL_SLOWDOWN_FACTOR = 5;

type LeafParticle = {
  id: number;
  left: number;
  delay: number;
  dur: number;
  twirlDuration: number;
  size: number;
  design: (typeof LEAF_DESIGNS)[number];
};

type FlowerParticle = {
  id: number;
  left: number;
  delay: number;
  dur: number;
  twirlDuration: number;
  swayDuration: number;
  size: number;
  sway: number;
  design: (typeof FLOWER_DESIGNS)[number];
};

const LeafIllustration = ({ design, id, size }: {
  design: (typeof LEAF_DESIGNS)[number];
  id: number;
  size: number;
}) => {
  const palettes = [
    { fill: "#F1D9B3", edge: "#D4A274", vein: "#FFF4E0" },
    { fill: "#E8BD8F", edge: "#C78F63", vein: "#FFEED7" },
    { fill: "#F4E7CB", edge: "#D8B486", vein: "#FFFAEC" },
    { fill: "#EAB58A", edge: "#C9875F", vein: "#FFF0DC" },
  ];
  const palette = palettes[id % palettes.length];

  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      data-design={design}
      aria-hidden="true"
      focusable="false"
      className="block opacity-90 drop-shadow-sm"
    >
      {design === "classic" ? (
        <>
          <path
            d="M17 8C8 10 5.9 16.17 3.82 21.34l1.89.66.95-2.3c.48.17.98.3 1.34.3C19 20 22 3 22 3c-1 2-8 2.25-13 3.25S2 11.5 2 13.5s1.75 3.75 1.75 3.75C7 8 17 8 17 8z"
            fill={palette.fill}
            stroke={palette.edge}
            strokeWidth="0.5"
            strokeLinejoin="round"
          />
          <path
            d="M4.7 21.2C9.4 14.8 15 9.2 21 4.1M10 15.2 7.8 12M13 11.9 10.4 9.1M8.8 17.2 6.1 16.1"
            fill="none"
            stroke={palette.vein}
            strokeWidth="0.65"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <path
            d="M12 2.2c2 2 3.5 2.9 6.4 1.8L17 8c2.8-.9 4.4.4 4.2 2.5l-4.1 1.8c2.6 1.8 2.5 3.8.4 5l-3.6-1.5L12 22l-1.9-6.2-3.6 1.5c-2.1-1.2-2.2-3.2.4-5l-4.1-1.8C2.6 8.4 4.2 7.1 7 8L5.6 4c2.9 1.1 4.4.2 6.4-1.8z"
            fill={palette.fill}
            stroke={palette.edge}
            strokeWidth="0.55"
            strokeLinejoin="round"
          />
          <path
            d="M12 21V6.4M12 14.2 7.2 10.8M12 14.2l4.8-3.4M12 10.5 9.2 7.3M12 10.5l2.8-3.2"
            fill="none"
            stroke={palette.vein}
            strokeWidth="0.7"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
};

const FlowerIllustration = ({ design, id, size }: {
  design: (typeof FLOWER_DESIGNS)[number];
  id: number;
  size: number;
}) => {
  const cream = ["#FFFDF6", "#FFF6E7", "#FFF9EF", "#FFF2DE"][id % 4];
  const paleCream = ["#F8EBD5", "#FFF0D8", "#F5E2C2", "#FFF5E5"][id % 4];
  const petalEdge = ["#E7D2B2", "#E9D0AC", "#E5C9A0", "#EAD6BA"][id % 4];
  const gold = ["#EAB86F", "#F0C982", "#E6AD68", "#F2D18D"][id % 4];
  const orange = ["#D9975E", "#E2A46B", "#CF8D59", "#E6AE73"][id % 4];

  return (
    <svg
      viewBox="0 0 40 40"
      width={size}
      height={size}
      data-design={design}
      aria-hidden="true"
      focusable="false"
      className="block opacity-90 drop-shadow-[0_2px_4px_rgba(80,60,30,0.25)]"
    >
      {design === "daisy" && (
        <g>
          {Array.from({ length: 5 }, (_, index) => {
            const degrees = index * 72;
            return (
              <ellipse
                key={degrees}
                cx="20"
                cy="12"
                rx="5.2"
                ry="8.5"
                transform={`rotate(${degrees} 20 20)`}
                fill={index % 2 === 0 ? cream : paleCream}
                stroke={petalEdge}
                strokeWidth="0.45"
              />
            );
          })}
          <circle cx="20" cy="20" r="3" fill={gold} />
          <circle cx="20" cy="20" r="1.3" fill={orange} />
        </g>
      )}
      {design === "rosette" && (
        <g>
          {Array.from({ length: 10 }, (_, index) => {
            const degrees = index * 36;
            return (
              <ellipse
                key={`outer-${degrees}`}
                cx="20"
                cy="11.5"
                rx="3.1"
                ry="7.2"
                transform={`rotate(${degrees} 20 20)`}
                fill={index % 2 === 0 ? paleCream : "#F2D4AE"}
                stroke={petalEdge}
                strokeWidth="0.4"
              />
            );
          })}
          {Array.from({ length: 8 }, (_, index) => {
            const degrees = index * 45 + 22.5;
            return (
              <ellipse
                key={`inner-${degrees}`}
                cx="20"
                cy="13.2"
                rx="2.3"
                ry="5.1"
                transform={`rotate(${degrees} 20 20)`}
                fill={cream}
                stroke={petalEdge}
                strokeWidth="0.35"
              />
            );
          })}
          <circle cx="20" cy="20" r="3.1" fill={gold} />
          <circle cx="20" cy="20" r="1.25" fill={orange} />
        </g>
      )}
      {design === "cherry-blossom" && (
        <g>
          {Array.from({ length: 5 }, (_, index) => {
            const degrees = index * 72;
            return (
              <path
                key={degrees}
                d="M20 20c-2.5-2.2-6.4-5.2-6.2-9 .1-3.6 3.8-4.2 6.2-.8 2.4-3.4 6.1-2.8 6.2.8.2 3.8-3.7 6.8-6.2 9z"
                transform={`rotate(${degrees} 20 20)`}
                fill={index % 2 === 0 ? cream : paleCream}
                stroke={petalEdge}
                strokeWidth="0.5"
                strokeLinejoin="round"
              />
            );
          })}
          <circle cx="20" cy="20" r="2.5" fill={gold} />
          {Array.from({ length: 5 }, (_, index) => {
            const degrees = index * 72;
            return (
              <circle
                key={degrees}
                cx="20"
                cy="16.5"
                r="0.65"
                transform={`rotate(${degrees} 20 20)`}
                fill={orange}
              />
            );
          })}
        </g>
      )}
      {design === "white-blossom" && (
        <g>
          {Array.from({ length: 8 }, (_, index) => {
            const degrees = index * 45;
            return (
              <ellipse
                key={degrees}
                cx="20"
                cy="12.2"
                rx="3.8"
                ry="7.2"
                transform={`rotate(${degrees} 20 20)`}
                fill={index % 2 === 0 ? "#FFFEFA" : cream}
                stroke={petalEdge}
                strokeWidth="0.45"
              />
            );
          })}
          <circle cx="20" cy="20" r="3.3" fill={gold} />
          <circle cx="20" cy="20" r="1.4" fill={orange} />
          <path
            d="M20 16.7v-2.1M17.8 17.7l-1.4-1.6M22.2 17.7l1.4-1.6M17.2 20h-2M22.8 20h2"
            fill="none"
            stroke={orange}
            strokeWidth="0.6"
            strokeLinecap="round"
          />
        </g>
      )}
    </svg>
  );
};

export const GardenAtmosphere = ({ disableEffects = false }: { disableEffects?: boolean }) => {
  const [leaves, setLeaves] = useState<LeafParticle[]>([]);
  const [flowers, setFlowers] = useState<FlowerParticle[]>([]);

  /* Generate random particle data once on mount. */
  useEffect(() => {
    if (disableEffects) return;

    const arr = Array.from({ length: LEAF_PARTICLE_COUNT }, (_, i) => {
      const previousFallDuration =
        (PREVIOUS_MIN_FALL_DURATION_SECONDS + Math.random() * PREVIOUS_FALL_DURATION_RANGE_SECONDS) /
        PREVIOUS_FALL_SPEED_FACTOR;
      const dur = MIN_FALL_DURATION_SECONDS + Math.random() * FALL_DURATION_RANGE_SECONDS;
      return {
        id: i,
        left: Math.random() * 100,
        delay: Math.random() * dur,
        dur,
        twirlDuration: (previousFallDuration * 360 * TWIRL_SLOWDOWN_FACTOR) / 1350,
        size: 14 + Math.random() * 14,
        design: LEAF_DESIGNS[(i + Math.floor(Math.random() * LEAF_DESIGNS.length)) % LEAF_DESIGNS.length],
      };
    });
    setLeaves(arr);

    const flowerArr = Array.from({ length: FLOWER_PARTICLE_COUNT }, (_, i) => {
      const previousFallDuration =
        (PREVIOUS_MIN_FALL_DURATION_SECONDS + Math.random() * PREVIOUS_FALL_DURATION_RANGE_SECONDS) /
        PREVIOUS_FALL_SPEED_FACTOR;
      const previousSpinDuration = 10 + (i % 5) * 2;
      const previousTwirlSpeed = 1000 / previousFallDuration + 360 / previousSpinDuration;
      const dur = MIN_FALL_DURATION_SECONDS + Math.random() * FALL_DURATION_RANGE_SECONDS;
      return {
        id: i,
        left: Math.random() * 100,
        delay: Math.random() * dur,
        dur,
        twirlDuration: (360 * TWIRL_SLOWDOWN_FACTOR) / previousTwirlSpeed,
        swayDuration: (6 + (i % 4) * 2) * TWIRL_SLOWDOWN_FACTOR,
        size: 14 + Math.random() * 14,
        sway: 4 + Math.random() * 8,
        design: FLOWER_DESIGNS[(i + Math.floor(Math.random() * FLOWER_DESIGNS.length)) % FLOWER_DESIGNS.length],
      };
    });
    setFlowers(flowerArr);
  }, [disableEffects]);

  return (
    <div
      className={`pointer-events-none fixed inset-0 z-0 overflow-hidden ${disableEffects ? "garden-atmosphere--static" : ""}`}
      aria-hidden="true"
    >
      {/* Warm sun-glow in the top-right corner — always visible. */}
      <div
        className="absolute -top-32 -right-32 h-80 w-80 rounded-full blur-3xl opacity-40"
        style={{ background: "radial-gradient(circle, hsl(38 90% 65%), transparent 70%)" }}
      />
      {/* Slowly drifting color washes add depth without competing with content. */}
      <div className="garden-ink-flow garden-ink-flow--jade" />
      <div className="garden-ink-flow garden-ink-flow--amber" />

      {/* Cool mossy glow in the bottom-left — always visible. */}
      <div
        className="absolute -bottom-40 -left-32 h-96 w-96 rounded-full blur-3xl opacity-30"
        style={{ background: "radial-gradient(circle, hsl(152 45% 30%), transparent 70%)" }}
      />

      {/* Drifting leaves — disabled for staff views. */}
      {!disableEffects && leaves.map((l) => (
        <div
          key={l.id}
          className="garden-particle garden-particle--leaf absolute -top-10"
          style={{
            left: `${l.left}%`,
            animation: `leaf-drift ${l.dur}s linear ${l.delay}s infinite`,
          }}
        >
          <div
            className="garden-particle__twirl"
            style={{ animation: `particle-twirl ${l.twirlDuration}s linear infinite` }}
          >
            <LeafIllustration design={l.design} id={l.id} size={l.size} />
          </div>
        </div>
      ))}

      {/* Falling flowers — disabled for staff views. */}
      {!disableEffects && flowers.map((f) => (
        <div
          key={`f-${f.id}`}
          className="garden-particle garden-particle--flower absolute -top-12"
          style={{
            left: `${f.left}%`,
            fontSize: f.size,
            animation: `flower-fall ${f.dur}s linear ${f.delay}s infinite`,
          }}
        >
          <div
            style={
              {
                animation: `flower-sway ${f.swayDuration}s ease-in-out infinite alternate`,
                ["--sway" as string]: `${f.sway}px`,
              } as CSSProperties
            }
          >
            <div
              className="garden-particle__twirl"
              style={{ animation: `particle-twirl ${f.twirlDuration}s linear infinite` }}
            >
              <FlowerIllustration design={f.design} id={f.id} size={f.size} />
            </div>
          </div>
        </div>
      ))}

      {!disableEffects && (
        <div
          className="garden-atmosphere-blue-glass absolute inset-0"
          style={{
            backdropFilter: "blur(0.85px)",
            backgroundColor: "rgba(70, 130, 240, 0.045)",
          }}
        />
      )}
    </div>
  );
};

import dragonflyTop from "@/assets/dragonfly-top.webp";

/*
 * DragonflyMark renders the top-down dragonfly PNG as a brand icon.
 * It is always aria-hidden because it appears alongside visible text
 * and has no standalone meaning that needs to be conveyed to screen readers.
 */
export const DragonflyMark = ({ className = "" }: { className?: string }) => (
  <img
    src={dragonflyTop}
    alt=""
    aria-hidden="true"
    className={`object-contain ${className}`}
    loading="lazy"
    decoding="async"
    draggable={false}
  />
);
