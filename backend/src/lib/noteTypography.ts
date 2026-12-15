import { z } from "zod";

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const gap = z.number().int().min(0).max(120);
const heading = z.object({
  font: z.enum(["sans", "serif", "mono", "kai", "song", "hei", "fangsong"]),
  size: z.number().int().min(10).max(96),
  weight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)]),
  color, darkColor: color,
  top: gap, right: gap, bottom: gap, left: gap,
}).partial().strict();

export const noteTypographySchema = z.object({
  color, darkColor: color, paper: color, darkPaper: color,
  lineHeight: z.number().min(1).max(4),
  before: gap, after: gap,
  indent: z.boolean(),
  tabIndent: z.boolean(),
  headings: z.object({ h1: heading, h2: heading, h3: heading, h4: heading, h5: heading, h6: heading }).partial().strict(),
}).partial().strict();

export type NoteTypography = z.infer<typeof noteTypographySchema>;
