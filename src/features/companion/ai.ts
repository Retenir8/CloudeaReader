import type { Anchor, Rect } from "../reading-tools/anchors";
export type Action = "ask" | "translate" | "explain" | "analyze";
export type Scope = "selection" | "viewport" | "nearby";
export type Preview = {
  id: string;
  endpoint: string;
  model: string;
  system: string;
  prompt: string;
  maxOutput: number;
  image:
    (ImageInput & { width: number; height: number; sha256: string }) | null;
};
export type SkillId =
  | "academicTranslation"
  | "contextMeaning"
  | "sentenceStructure"
  | "formulaExplanation"
  | "figureReading"
  | "methodAnalysis"
  | "paragraphSummary"
  | "criticalReading";
export type Skill = {
  id: SkillId;
  title: string;
  tier: "light" | "deep";
  image: boolean;
};
export type ImageInput = { dataUrl: string; pageIndex: number; region: Rect };
export type ImageFeed = { image: ImageInput; anchor?: Anchor };
export type SkillResult = {
  skill: SkillId;
  title: string;
  sections: {
    label: string;
    value: string | string[] | Record<string, string | string[]>[];
  }[];
  syntax: { start: number; end: number; role: string }[];
  structured: boolean;
  visualAccess: "image" | "captionOnly" | null;
};
export type Citation = { label: string; anchor: Anchor };
export type Sentence = {
  originalSentence: string;
  translation: string;
  mainStructure: string;
  explanation: string;
  components: { text: string; role: string; explanation: string }[];
};
export type Turn = {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
  missing: boolean;
  analysis: Sentence | null;
  skill?: SkillResult | null;
};

export type AiEvent =
  | { type: "started" }
  | { type: "delta"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | {
      type: "completed";
      turn: Turn;
      saved: boolean;
    }
  | { type: "cancelled" }
  | { type: "error"; error: { message: string } };
