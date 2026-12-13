export function displayName(title: string | undefined | null, id: string) {
  if (!title) return undefined;
  const normalized = title.replace(/[\s\p{Cc}\p{Cs}\p{Bidi_Control}]+/gu, " ").trim();
  if (!normalized || normalized === id) return undefined;
  let name = "";
  for (const char of normalized) {
    if (name.length + char.length > 256) break;
    name += char;
  }
  return name.trimEnd();
}

export const machineLabel = (name: string | null | undefined) =>
  name ? `machine ${name}` : "Linked machine";
