export function safeText(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "�").replaceAll("\t", "    ");
}

export function inline(text: string): string {
  return safeText(text).replaceAll("\n", " ");
}

const style = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
export const accent = style("36;1");
export const dim = style("2");
export const thinking = style("35");
export const owner = style("32");
export const warning = style("33");
