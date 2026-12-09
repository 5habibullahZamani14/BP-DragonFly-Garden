import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GardenAtmosphere } from "@/components/garden/GardenAtmosphere";

const getDuration = (particle: HTMLElement) => {
  const match = particle.style.animation.match(/(\d+(?:\.\d+)?)s/);
  if (!match) throw new Error("Fall animation duration was not set.");
  return Number(match[1]);
};

const getTwirlDuration = (particle: HTMLElement) => {
  const twirl = particle.querySelector<HTMLElement>(".garden-particle__twirl");
  if (!twirl) throw new Error("Particle twirl animation was not set.");
  const match = twirl.style.animation.match(/(\d+(?:\.\d+)?)s/);
  if (!match) throw new Error("Particle twirl duration was not set.");
  return Number(match[1]);
};

const getSwayDuration = (particle: HTMLElement) => {
  const sway = particle.firstElementChild;
  if (!(sway instanceof HTMLElement)) throw new Error("Flower sway animation was not set.");
  const match = sway.style.animation.match(/(\d+(?:\.\d+)?)s/);
  if (!match) throw new Error("Flower sway duration was not set.");
  return Number(match[1]);
};

const getDelay = (particle: HTMLElement) => {
  const match = particle.style.animation.match(/linear\s+(-?\d+(?:\.\d+)?)s/);
  if (!match) throw new Error("Fall animation delay was not set.");
  return Number(match[1]);
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("GardenAtmosphere", () => {
  it("uses every SVG motif and 36–45 second falls", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { container } = render(<GardenAtmosphere />);
    const leaves = Array.from(container.querySelectorAll<HTMLElement>(".garden-particle--leaf"));
    const flowers = Array.from(container.querySelectorAll<HTMLElement>(".garden-particle--flower"));
    const particles = [...leaves, ...flowers];
    const ratePerMinute = particles.reduce((total, particle) => total + 60 / getDuration(particle), 0);
    const leafDesigns = leaves.map((leaf) => leaf.querySelector("svg")?.getAttribute("data-design"));
    const flowerDesigns = flowers.map((flower) => flower.querySelector("svg")?.getAttribute("data-design"));

    expect(leaves).toHaveLength(4);
    expect(flowers).toHaveLength(6);
    expect(leafDesigns).toEqual(expect.arrayContaining(["classic", "autumn"]));
    expect(flowerDesigns).toEqual(expect.arrayContaining(["daisy", "rosette", "cherry-blossom", "white-blossom"]));
    expect(particles.every((particle) => getDuration(particle) >= 36)).toBe(true);
    expect(particles.every((particle) => getDuration(particle) <= 45)).toBe(true);
    expect(particles.every((particle) => getDelay(particle) >= 0)).toBe(true);
    expect(ratePerMinute).toBeCloseTo(60 * 10 / 40.5, 6);
    expect(container.querySelectorAll(".garden-particle svg")).toHaveLength(10);
  });

  it("slows particle twirls and flower sways to one-fifth their previous speed", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { container } = render(<GardenAtmosphere />);
    const leaves = Array.from(container.querySelectorAll<HTMLElement>(".garden-particle--leaf"));
    const flowers = Array.from(container.querySelectorAll<HTMLElement>(".garden-particle--flower"));
    const previousFallDuration = (24 + 0.5 * 12) / 0.85;

    expect(getTwirlDuration(leaves[0])).toBeCloseTo(previousFallDuration * 360 * 5 / 1350, 6);
    flowers.forEach((flower, index) => {
      const previousSpinDuration = 10 + (index % 5) * 2;
      const previousTwirlSpeed = 1000 / previousFallDuration + 360 / previousSpinDuration;
      expect(getTwirlDuration(flower)).toBeCloseTo(360 * 5 / previousTwirlSpeed, 6);
      expect(getSwayDuration(flower)).toBe((6 + (index % 4) * 2) * 5);
    });
  });

  it("places the subtle blue blur above the particles", () => {
    const { container } = render(<GardenAtmosphere />);
    const atmosphere = container.querySelector('[aria-hidden="true"]');
    const overlay = container.querySelector<HTMLElement>(".garden-atmosphere-blue-glass");

    expect(overlay?.style.backdropFilter).toBe("blur(0.85px)");
    expect(overlay).toBe(atmosphere?.lastElementChild);
  });

  it("renders the SVG artwork in a warm palette", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { container } = render(<GardenAtmosphere />);
    const paintElements = Array.from(
      container.querySelectorAll<SVGElement>(".garden-particle svg [fill], .garden-particle svg [stroke]"),
    );
    const colors = paintElements
      .flatMap((element) => ["fill", "stroke"].map((attribute) => element.getAttribute(attribute)))
      .filter((color): color is string => color !== null && color.startsWith("#"));

    expect(colors.length).toBeGreaterThan(0);
    expect(colors.every((color) => {
      const rgb = Number.parseInt(color.slice(1), 16);
      const red = (rgb >> 16) & 0xff;
      const green = (rgb >> 8) & 0xff;
      const blue = rgb & 0xff;
      return red >= green && green >= blue;
    })).toBe(true);
  });

  it("keeps the decorative fall particles disabled for staff views", () => {
    const { container } = render(<GardenAtmosphere disableEffects />);
    const atmosphere = container.querySelector('[aria-hidden="true"]');

    expect(container.querySelectorAll(".garden-particle")).toHaveLength(0);
    expect(container.querySelector(".garden-atmosphere-blue-glass")).not.toBeInTheDocument();
    expect(atmosphere).toHaveClass("garden-atmosphere--static");
  });

  it("keeps randomized particle size and fall-speed ratios below three", () => {
    const randomValues = [0, 0.2, 0.4, 0.6, 0.8];
    let randomIndex = 0;
    vi.spyOn(Math, "random").mockImplementation(() => {
      const value = randomValues[randomIndex % randomValues.length];
      randomIndex += 1;
      return value;
    });

    const { container } = render(<GardenAtmosphere />);
    const particles = Array.from(container.querySelectorAll<HTMLElement>(".garden-particle"));
    const durations = particles.map(getDuration);
    const sizes = particles.map((particle) =>
      Number.parseFloat(particle.querySelector("svg")?.getAttribute("width") ?? "NaN"),
    );
    const speedRatio = Math.max(...durations) / Math.min(...durations);
    const sizeRatio = Math.max(...sizes) / Math.min(...sizes);

    expect(speedRatio).toBeLessThanOrEqual(3);
    expect(sizeRatio).toBeLessThanOrEqual(3);
    expect(new Set(durations).size).toBeGreaterThan(1);
    expect(new Set(sizes).size).toBeGreaterThan(1);
  });
});
