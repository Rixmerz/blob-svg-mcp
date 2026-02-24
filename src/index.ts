#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";

// --- Seeded PRNG (mulberry32) ---

function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Blob geometry ---

interface Point {
  x: number;
  y: number;
}

/**
 * Generate blob outline using summed sinusoidal harmonics.
 * Each harmonic adds a smooth oscillation to the radius at a different frequency,
 * producing naturally round, organic shapes without sharp corners.
 *
 * complexity = number of harmonics (more = more detailed wobble)
 * randomness = amplitude of the wobble (0 = perfect circle, 1 = very blobby)
 * samplePoints = how many points to sample along the outline (more = smoother path)
 */
function generateBlobPoints(
  cx: number,
  cy: number,
  radius: number,
  complexity: number,
  randomness: number,
  rand: () => number,
  samplePoints: number = 36
): Point[] {
  // Build harmonics: each has a frequency, amplitude, and phase
  const numHarmonics = Math.max(2, Math.min(12, complexity));
  const harmonics: { freq: number; amp: number; phase: number }[] = [];
  for (let h = 0; h < numHarmonics; h++) {
    const freq = h + 2; // frequencies 2, 3, 4, ...
    // Amplitude decays with frequency so high-freq harmonics add detail, not spikes
    const amp = (randomness * radius * (0.5 / (h + 1))) * (0.5 + rand() * 0.5);
    const phase = rand() * Math.PI * 2;
    harmonics.push({ freq, amp, phase });
  }

  // Sample points along the full circle
  const points: Point[] = [];
  const step = (Math.PI * 2) / samplePoints;
  for (let i = 0; i < samplePoints; i++) {
    const angle = step * i;
    let r = radius;
    for (const h of harmonics) {
      r += Math.sin(angle * h.freq + h.phase) * h.amp;
    }
    points.push({
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
    });
  }

  return points;
}

function pointsToSmoothPath(points: Point[]): string {
  const n = points.length;
  if (n < 3) return "";

  // Catmull-Rom to cubic bezier with tension factor 1/4 for rounder curves
  const tension = 4;
  const parts: string[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];

    const cp1x = p1.x + (p2.x - p0.x) / tension;
    const cp1y = p1.y + (p2.y - p0.y) / tension;
    const cp2x = p2.x - (p3.x - p1.x) / tension;
    const cp2y = p2.y - (p3.y - p1.y) / tension;

    if (i === 0) {
      parts.push(`M ${round(p1.x)} ${round(p1.y)}`);
    }
    parts.push(
      `C ${round(cp1x)} ${round(cp1y)}, ${round(cp2x)} ${round(cp2y)}, ${round(p2.x)} ${round(p2.y)}`
    );
  }

  parts.push("Z");
  return parts.join(" ");
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

// --- SVG builders ---

interface BlobOptions {
  size: number;
  complexity: number;
  color: string;
  opacity: number;
  seed: number;
  stroke?: string;
  strokeWidth?: number;
  randomness?: number;
}

function generateBlobPath(opts: BlobOptions): string {
  const rand = mulberry32(opts.seed);
  const cx = opts.size / 2;
  const cy = opts.size / 2;
  const radius = opts.size * 0.35;
  const complexity = Math.max(2, Math.min(12, opts.complexity));
  const randomness = opts.randomness ?? 0.5;

  const points = generateBlobPoints(cx, cy, radius, complexity, randomness, rand);
  return pointsToSmoothPath(points);
}

function generateBlobSvg(opts: BlobOptions): string {
  const path = generateBlobPath(opts);

  const strokeAttr = opts.stroke
    ? ` stroke="${opts.stroke}" stroke-width="${opts.strokeWidth ?? 2}"`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${opts.size} ${opts.size}" width="${opts.size}" height="${opts.size}">`,
    `  <path d="${path}" fill="${opts.color}" fill-opacity="${opts.opacity}"${strokeAttr}/>`,
    `</svg>`,
  ].join("\n");
}

interface BlobSetOptions {
  count: number;
  canvasWidth: number;
  canvasHeight: number;
  colors: string[];
  minSize: number;
  maxSize: number;
  complexity: number;
  opacity: number;
  seed: number;
  randomness?: number;
}

function generateBlobSet(opts: BlobSetOptions): string {
  const rand = mulberry32(opts.seed);
  const blobs: string[] = [];

  for (let i = 0; i < opts.count; i++) {
    const blobSeed = Math.floor(rand() * 2147483647);
    const blobRand = mulberry32(blobSeed);
    const size = opts.minSize + blobRand() * (opts.maxSize - opts.minSize);
    // Spread blobs across the canvas with some overflow allowed at edges
    const margin = size * 0.3;
    const cx = -margin + blobRand() * (opts.canvasWidth + margin * 2);
    const cy = -margin + blobRand() * (opts.canvasHeight + margin * 2);
    const color = opts.colors[Math.floor(blobRand() * opts.colors.length)];
    const complexity = Math.max(2, Math.min(12, opts.complexity));
    const randomness = opts.randomness ?? 0.5;
    const radius = size * 0.35;

    const points = generateBlobPoints(cx, cy, radius, complexity, randomness, blobRand);
    const path = pointsToSmoothPath(points);

    blobs.push(
      `  <path d="${path}" fill="${color}" fill-opacity="${opts.opacity}"/>`
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${opts.canvasWidth} ${opts.canvasHeight}" width="${opts.canvasWidth}" height="${opts.canvasHeight}">`,
    ...blobs,
    `</svg>`,
  ].join("\n");
}

// --- Gradient blob ---

interface GradientBlobOptions extends BlobOptions {
  gradientColors: string[];
  gradientAngle?: number;
}

function generateGradientBlobSvg(opts: GradientBlobOptions): string {
  const path = generateBlobPath(opts);
  const angle = opts.gradientAngle ?? 0;
  const rad = (angle * Math.PI) / 180;
  const x1 = round(50 - Math.cos(rad) * 50);
  const y1 = round(50 - Math.sin(rad) * 50);
  const x2 = round(50 + Math.cos(rad) * 50);
  const y2 = round(50 + Math.sin(rad) * 50);

  const stops = opts.gradientColors
    .map((c, i) => {
      const offset = opts.gradientColors.length === 1
        ? 0
        : (i / (opts.gradientColors.length - 1)) * 100;
      return `    <stop offset="${offset}%" stop-color="${c}"/>`;
    })
    .join("\n");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${opts.size} ${opts.size}" width="${opts.size}" height="${opts.size}">`,
    `  <defs>`,
    `    <linearGradient id="bg" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">`,
    stops,
    `    </linearGradient>`,
    `  </defs>`,
    `  <path d="${path}" fill="url(#bg)" fill-opacity="${opts.opacity}"/>`,
    `</svg>`,
  ].join("\n");
}

// --- Argument validation ---

interface GenerateBlobArgs {
  size?: number;
  complexity?: number;
  color?: string;
  opacity?: number;
  seed?: number;
  stroke?: string;
  stroke_width?: number;
  randomness?: number;
}

interface GenerateBlobSetArgs {
  count?: number;
  canvas_width?: number;
  canvas_height?: number;
  colors?: string[];
  min_size?: number;
  max_size?: number;
  complexity?: number;
  opacity?: number;
  seed?: number;
  randomness?: number;
}

interface GenerateGradientBlobArgs {
  size?: number;
  complexity?: number;
  gradient_colors?: string[];
  gradient_angle?: number;
  opacity?: number;
  seed?: number;
  randomness?: number;
}

interface GeneratePathArgs {
  size?: number;
  complexity?: number;
  seed?: number;
  randomness?: number;
}

function isValidBlobArgs(args: unknown): args is GenerateBlobArgs {
  if (typeof args !== "object" || args === null) return false;
  const a = args as Record<string, unknown>;
  if (a.size !== undefined && typeof a.size !== "number") return false;
  if (a.complexity !== undefined && typeof a.complexity !== "number") return false;
  if (a.color !== undefined && typeof a.color !== "string") return false;
  if (a.opacity !== undefined && typeof a.opacity !== "number") return false;
  if (a.seed !== undefined && typeof a.seed !== "number") return false;
  return true;
}

function isValidBlobSetArgs(args: unknown): args is GenerateBlobSetArgs {
  if (typeof args !== "object" || args === null) return false;
  const a = args as Record<string, unknown>;
  if (a.count !== undefined && typeof a.count !== "number") return false;
  if (a.colors !== undefined && !Array.isArray(a.colors)) return false;
  return true;
}

function isValidGradientBlobArgs(args: unknown): args is GenerateGradientBlobArgs {
  if (typeof args !== "object" || args === null) return false;
  const a = args as Record<string, unknown>;
  if (a.gradient_colors !== undefined && !Array.isArray(a.gradient_colors)) return false;
  return true;
}

function isValidPathArgs(args: unknown): args is GeneratePathArgs {
  if (typeof args !== "object" || args === null) return false;
  return true;
}

// --- MCP Server ---

class BlobSvgServer {
  private server: Server;

  constructor() {
    this.server = new Server(
      { name: "blob-svg-mcp", version: "0.1.0" },
      { capabilities: { tools: {} } }
    );

    this.setupToolHandlers();

    this.server.onerror = (error) => console.error("[blob-svg-mcp]", error);
    process.on("SIGINT", async () => {
      await this.server.close();
      process.exit(0);
    });
  }

  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "generate_blob",
          description:
            "Generate a single blob shape as a complete SVG. Returns an organic, rounded shape with customizable size, color, complexity, and randomness.",
          inputSchema: {
            type: "object" as const,
            properties: {
              size: {
                type: "number",
                description: "Width and height of the SVG in pixels (default: 200)",
              },
              complexity: {
                type: "number",
                description:
                  "Number of control points (3-20). More points = more detailed shape (default: 6)",
              },
              color: {
                type: "string",
                description: 'Fill color, any CSS color value (default: "#6366f1")',
              },
              opacity: {
                type: "number",
                description: "Fill opacity from 0 to 1 (default: 1)",
              },
              seed: {
                type: "number",
                description:
                  "Integer seed for reproducible shapes. Same seed = same shape (default: random)",
              },
              stroke: {
                type: "string",
                description: "Optional stroke color",
              },
              stroke_width: {
                type: "number",
                description: "Stroke width in pixels (default: 2)",
              },
              randomness: {
                type: "number",
                description:
                  "How much the radius varies (0 = circle, 1 = very irregular). Default: 0.5",
              },
            },
          },
        },
        {
          name: "generate_blob_set",
          description:
            "Generate multiple blobs scattered on a canvas. Useful for backgrounds, hero sections, and decorative compositions.",
          inputSchema: {
            type: "object" as const,
            properties: {
              count: {
                type: "number",
                description: "Number of blobs to generate (default: 12)",
              },
              canvas_width: {
                type: "number",
                description: "Canvas width in pixels (default: 800)",
              },
              canvas_height: {
                type: "number",
                description: "Canvas height in pixels (default: 600)",
              },
              colors: {
                type: "array",
                items: { type: "string" },
                description:
                  'Array of CSS colors to pick from (default: ["#6366f1", "#8b5cf6", "#a78bfa", "#c4b5fd"])',
              },
              min_size: {
                type: "number",
                description: "Minimum blob size in pixels (default: 80)",
              },
              max_size: {
                type: "number",
                description: "Maximum blob size in pixels (default: 250)",
              },
              complexity: {
                type: "number",
                description: "Number of control points per blob (default: 6)",
              },
              opacity: {
                type: "number",
                description: "Fill opacity 0-1 (default: 0.6)",
              },
              seed: {
                type: "number",
                description: "Seed for reproducible compositions (default: random)",
              },
              randomness: {
                type: "number",
                description: "Radius variation 0-1 (default: 0.5)",
              },
            },
          },
        },
        {
          name: "generate_gradient_blob",
          description:
            "Generate a blob filled with a linear gradient. Great for modern UI elements and hero illustrations.",
          inputSchema: {
            type: "object" as const,
            properties: {
              size: {
                type: "number",
                description: "Width and height of the SVG in pixels (default: 200)",
              },
              complexity: {
                type: "number",
                description: "Number of control points 3-20 (default: 6)",
              },
              gradient_colors: {
                type: "array",
                items: { type: "string" },
                description:
                  'Gradient stop colors (default: ["#6366f1", "#ec4899"])',
              },
              gradient_angle: {
                type: "number",
                description: "Gradient angle in degrees (default: 0 = left to right)",
              },
              opacity: {
                type: "number",
                description: "Fill opacity 0-1 (default: 1)",
              },
              seed: {
                type: "number",
                description: "Seed for reproducible shapes (default: random)",
              },
              randomness: {
                type: "number",
                description: "Radius variation 0-1 (default: 0.5)",
              },
            },
          },
        },
        {
          name: "generate_blob_path",
          description:
            "Generate only the SVG path data string (the d attribute). Useful when you want to embed the blob in your own SVG or use it programmatically.",
          inputSchema: {
            type: "object" as const,
            properties: {
              size: {
                type: "number",
                description: "Coordinate space size (default: 200)",
              },
              complexity: {
                type: "number",
                description: "Number of control points 3-20 (default: 6)",
              },
              seed: {
                type: "number",
                description: "Seed for reproducible paths (default: random)",
              },
              randomness: {
                type: "number",
                description: "Radius variation 0-1 (default: 0.5)",
              },
            },
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      switch (name) {
        case "generate_blob":
          return this.handleGenerateBlob(args);
        case "generate_blob_set":
          return this.handleGenerateBlobSet(args);
        case "generate_gradient_blob":
          return this.handleGenerateGradientBlob(args);
        case "generate_blob_path":
          return this.handleGenerateBlobPath(args);
        default:
          throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
      }
    });
  }

  private async handleGenerateBlob(args: unknown) {
    if (!isValidBlobArgs(args)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid arguments for generate_blob");
    }

    const opts: BlobOptions = {
      size: args.size ?? 200,
      complexity: args.complexity ?? 6,
      color: args.color ?? "#6366f1",
      opacity: args.opacity ?? 1,
      seed: args.seed ?? Date.now(),
      stroke: args.stroke,
      strokeWidth: args.stroke_width,
      randomness: args.randomness,
    };

    const svg = generateBlobSvg(opts);
    return {
      content: [{ type: "text" as const, text: svg }],
    };
  }

  private async handleGenerateBlobSet(args: unknown) {
    if (!isValidBlobSetArgs(args)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid arguments for generate_blob_set");
    }

    const opts: BlobSetOptions = {
      count: args.count ?? 12,
      canvasWidth: args.canvas_width ?? 800,
      canvasHeight: args.canvas_height ?? 600,
      colors: args.colors ?? ["#6366f1", "#8b5cf6", "#a78bfa", "#c4b5fd"],
      minSize: args.min_size ?? 80,
      maxSize: args.max_size ?? 250,
      complexity: args.complexity ?? 6,
      opacity: args.opacity ?? 0.6,
      seed: args.seed ?? Date.now(),
      randomness: args.randomness,
    };

    const svg = generateBlobSet(opts);
    return {
      content: [{ type: "text" as const, text: svg }],
    };
  }

  private async handleGenerateGradientBlob(args: unknown) {
    if (!isValidGradientBlobArgs(args)) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid arguments for generate_gradient_blob"
      );
    }

    const opts: GradientBlobOptions = {
      size: args.size ?? 200,
      complexity: args.complexity ?? 6,
      color: "",
      opacity: args.opacity ?? 1,
      seed: args.seed ?? Date.now(),
      randomness: args.randomness,
      gradientColors: args.gradient_colors ?? ["#6366f1", "#ec4899"],
      gradientAngle: args.gradient_angle,
    };

    const svg = generateGradientBlobSvg(opts);
    return {
      content: [{ type: "text" as const, text: svg }],
    };
  }

  private async handleGenerateBlobPath(args: unknown) {
    if (!isValidPathArgs(args)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid arguments for generate_blob_path");
    }

    const a = args as GeneratePathArgs;
    const opts: BlobOptions = {
      size: a.size ?? 200,
      complexity: a.complexity ?? 6,
      color: "",
      opacity: 1,
      seed: a.seed ?? Date.now(),
      randomness: a.randomness,
    };

    const path = generateBlobPath(opts);
    return {
      content: [{ type: "text" as const, text: path }],
    };
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error("blob-svg-mcp server running on stdio");
  }
}

const server = new BlobSvgServer();
server.run().catch(console.error);
