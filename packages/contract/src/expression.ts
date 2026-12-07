// The nine faces of a mood (ADR-0093): a deployment's status, its drawings and
// the house's speech all name a face with one of them (ADR-0108).

export const EXPRESSIONS = ["neutral", "happy", "laughing", "surprised", "thinking", "worried", "sad", "sleepy", "angry"] as const;
export type Expression = typeof EXPRESSIONS[number];
