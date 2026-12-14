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
  /**
   * Tallest a figure may be, as a fraction of the canvas height.
   *
   * The sample this came from drew the figures at their natural sprite
   * size inside a 90vh canvas, where they look right. Dropped into a
   * 300px band they filled it edge to edge and were cropped at the top —
   * a wall of people, not a crowd walking past. Scaling to the canvas
   * keeps the composition whatever height it is given.
   */
  maxHeightRatio?: number;
  /**
   * Roughly how many pixels of width each figure gets.
   *
   * The sheet holds 105 people and the sample puts all of them on a
   * full-height canvas. Dropping that count into a band gives a scrum, and
   * a fixed count gives a scrum on a phone and an empty street on a
   * monitor. Deriving the count from the canvas width instead keeps the
   * spacing the same everywhere; the figures still overlap, because a
   * crowd does.
   */
  spacing?: number;
  /**
   * Called once the sprite sheet has decoded and the first frame is up,
   * or with `false` if the sheet could not be loaded at all.
   *
   * The sheet is ~370KB. Until it arrives the canvas is a blank rectangle
   * the height of the band, which on a slow connection looks like a piece
   * of the page that failed rather than one still arriving. The caller
   * uses this to say which it is — including the failure, so a broken
   * image does not leave a spinner running forever.
   */
  onReady?: (ok: boolean) => void;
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
  maxHeightRatio = 0.78,
  // 110 read as a thin scatter and the whole sheet read as a scrum; this
  // sits between them — figures overlap, which a crowd does, without
  // closing into a wall.
  spacing = 72,
  onReady,
  className,
}: CrowdCanvasProps) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  // Held in a ref so an inline callback from the caller does not count as
  // a dependency change and tear down the whole crowd on every render.
  const onReadyRef = React.useRef(onReady);
  // Updated in an effect, not during render: React may render a component
  // and throw the result away, and a ref written on that pass would keep
  // a callback from a render that never committed.
  React.useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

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

      // Only a slice of the sheet walks, sized to the canvas. Taken from
      // the front of the sheet rather than at random so the same figures
      // appear on every load — a crowd that reshuffles its cast on refresh
      // is distracting.
      const wanted = Math.min(
        rows * cols,
        Math.max(5, Math.round(canvas.clientWidth / spacing)),
      );

      for (let i = 0; i < wanted; i++) {
        all.push({
          image,
          rect: [(i % rows) * w, ((i / rows) | 0) * h, w, h],
          // Replaced on every resize once the stage height is known.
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

    /**
     * Fits the figures to the band.
     *
     * Each one keeps its own aspect ratio and gets a size between 72% and
     * 100% of the ceiling, so the crowd has near and far people in it
     * rather than a row of identical cut-outs.
     */
    function scalePeeps() {
      const { naturalWidth, naturalHeight } = image;
      const sheetW = naturalWidth / rows;
      const sheetH = naturalHeight / cols;
      const ceiling = stage.height * maxHeightRatio;

      for (const peep of all) {
        const scale = (ceiling / sheetH) * randomRange(0.72, 1);
        peep.height = sheetH * scale;
        peep.width = sheetW * scale;
      }
    }

    /** Places a figure off one edge, facing the way it will travel. */
    function reset(peep: Peep) {
      const rightward = Math.random() > 0.5;

      /*
       * Where the figure's feet land, as a fraction of the band height.
       *
       * Biased toward the back so the crowd reads as deep rather than as
       * one row on a line. Expressed as a fraction rather than the
       * sample's fixed ±250px, which only made sense at its 90vh canvas
       * and pushed everyone off the top of a 300px band.
       */
      const depth = gsap.parseEase("power2.in")(Math.random());
      const feet = stage.height * (1 - 0.18 * depth);
      const startY = feet - peep.height;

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

      // Sizes depend on the band height, so they are recomputed here
      // rather than once at load.
      scalePeeps();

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
        onReadyRef.current?.(true);
        return;
      }
      gsap.ticker.add(render);
      onReadyRef.current?.(true);
    }

    image.onload = init;
    // A missing or corrupt sheet is reported rather than swallowed, so the
    // caller can drop its placeholder instead of showing it forever.
    image.onerror = () => onReadyRef.current?.(false);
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
      image.onerror = null;
    };
  }, [src, rows, cols, maxHeightRatio, spacing]);

  return <canvas ref={canvasRef} aria-hidden="true" className={className} />;
}

export default CrowdCanvas;
