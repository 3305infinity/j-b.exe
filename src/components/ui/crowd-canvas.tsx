"use client";

import { gsap } from "gsap";
import * as React from "react";

/**
 * A crowd of people walking past, drawn on a canvas.
 *
 * Adapted from Skiper UI's Skiper39, which is itself a rebuild of
 * zadvorsky's CodePen; the figures are Open Peeps by Pablo Stanley, CC0.
 * The sprite sheet is served from `/public` rather than a third-party CDN,
 * so the page does not go blank the day someone else's bucket moves.
 *
 * ## Why a crowd, on this site
 *
 * It is the only honest illustration this product could have. A job board
 * is people — a few thousand of them walking past each other, most of
 * whom will never see most of the listings. Every other option was a
 * glowing abstract shape, which is what the page had and what made it
 * look generated.
 *
 * ## How it works
 *
 * One image, sliced into a grid of `rows × cols` figures. Each figure
 * walks the full width on a GSAP timeline at its own speed, bobbing on a
 * second timeline, and when it leaves the frame it is returned to a pool
 * and sent back in from a random edge at a random height. Nothing is
 * stored per frame, so this costs one `drawImage` per visible figure.
 *
 * Respects `prefers-reduced-motion`: the crowd is drawn once, standing
 * still, rather than removed — the illustration is the point, the walking
 * is the flourish.
 */

interface CrowdCanvasProps {
  /** Sprite sheet of figures, sliced into `rows × cols`. */
  src?: string;
  rows?: number;
  cols?: number;
  className?: string;
}

interface Peep {
  image: HTMLImageElement;
  rect: [number, number, number, number];
  width: number;
  height: number;
  x: number;
  y: number;
  anchorY: number;
  scaleX: number;
  walk: gsap.core.Timeline | null;
}

export function CrowdCanvas({
  src = "/crowd-peeps.png",
  rows = 15,
  cols = 7,
  className,
}: CrowdCanvasProps) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  React.useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const context = el.getContext("2d");
    if (!context) return;

    // Bound to locals so the null checks above survive into the hoisted
    // function declarations below, which do not inherit the narrowing.
    const canvas: HTMLCanvasElement = el;
    const ctx: CanvasRenderingContext2D = context;

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const randomRange = (min: number, max: number) =>
      min + Math.random() * (max - min);
    const takeRandom = <T,>(array: T[]): T =>
      array.splice((Math.random() * array.length) | 0, 1)[0];

    const stage = { width: 0, height: 0 };
    const all: Peep[] = [];
    const available: Peep[] = [];
    const crowd: Peep[] = [];

    const image = new Image();

    function createPeeps() {
      const { naturalWidth, naturalHeight } = image;
      const w = naturalWidth / rows;
      const h = naturalHeight / cols;

      for (let i = 0; i < rows * cols; i++) {
        all.push({
          image,
          rect: [(i % rows) * w, ((i / rows) | 0) * h, w, h],
          width: w,
          height: h,
          x: 0,
          y: 0,
          anchorY: 0,
          scaleX: 1,
          walk: null,
        });
      }
    }

    /** Places a figure off one edge, facing the way it will travel. */
    function reset(peep: Peep) {
      const rightward = Math.random() > 0.5;

      // Biased toward the back of the frame, so the crowd reads as deep
      // rather than as a single row of figures on a line.
      const offsetY = 100 - 250 * gsap.parseEase("power2.in")(Math.random());
      const startY = stage.height - peep.height + offsetY;

      const startX = rightward ? -peep.width : stage.width + peep.width;
      const endX = rightward ? stage.width : 0;

      peep.scaleX = rightward ? 1 : -1;
      peep.x = startX;
      peep.y = startY;
      peep.anchorY = startY;

      return { startY, endX };
    }

    function sendIn(): Peep {
      const peep = takeRandom(available);
      const { startY, endX } = reset(peep);

      const xDuration = 10;
      const yDuration = 0.25;

      const tl = gsap.timeline();
      tl.timeScale(randomRange(0.5, 1.5));
      tl.to(peep, { duration: xDuration, x: endX, ease: "none" }, 0);
      // The bob. Fast, small, and out of phase with every other figure
      // because each timeline has its own timeScale.
      tl.to(
        peep,
        {
          duration: yDuration,
          repeat: xDuration / yDuration,
          yoyo: true,
          y: startY - 10,
        },
        0,
      );

      tl.eventCallback("onComplete", () => {
        crowd.splice(crowd.indexOf(peep), 1);
        available.push(peep);
        sendIn();
      });

      peep.walk = tl;
      crowd.push(peep);
      // Painter's algorithm: figures further back are drawn first, so the
      // ones in front overlap them correctly.
      crowd.sort((a, b) => a.anchorY - b.anchorY);

      return peep;
    }

    function render() {
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.scale(dpr, dpr);

      for (const peep of crowd) {
        ctx.save();
        ctx.translate(peep.x, peep.y);
        ctx.scale(peep.scaleX, 1);
        ctx.drawImage(
          peep.image,
          ...peep.rect,
          0,
          0,
          peep.width,
          peep.height,
        );
        ctx.restore();
      }

      ctx.restore();
    }

    function resize() {
      const dpr = window.devicePixelRatio || 1;
      stage.width = canvas.clientWidth;
      stage.height = canvas.clientHeight;
      canvas.width = stage.width * dpr;
      canvas.height = stage.height * dpr;

      for (const peep of crowd) peep.walk?.kill();
      crowd.length = 0;
      available.length = 0;
      available.push(...all);

      while (available.length) {
        // Start each figure at a random point in its own walk, so the
        // crowd is already mid-stride on the first frame instead of
        // marching in from the edges together.
        sendIn().walk?.progress(Math.random());
      }

      if (reduced) render();
    }

    function init() {
      createPeeps();
      resize();
      if (reduced) {
        // Drawn once, standing still. The illustration is the point; the
        // walking is the flourish, and the flourish is what was opted out of.
        for (const peep of crowd) peep.walk?.pause();
        render();
        return;
      }
      gsap.ticker.add(render);
    }

    image.onload = init;
    image.src = src;

    window.addEventListener("resize", resize);

    return () => {
      window.removeEventListener("resize", resize);
      gsap.ticker.remove(render);
      for (const peep of crowd) peep.walk?.kill();
      crowd.length = 0;
      all.length = 0;
      available.length = 0;
      image.onload = null;
    };
  }, [src, rows, cols]);

  return <canvas ref={canvasRef} aria-hidden="true" className={className} />;
}

export default CrowdCanvas;
