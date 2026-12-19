/** package.json sections whose entries count as dependencies. */
export const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/**
 * Names declared in a package.json's dependency sections, or null when the
 * text is not a JSON object. Sections that are not objects are ignored.
 */
export function dependencyNames(text: string): Set<string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const names = new Set<string>();
  for (const section of DEPENDENCY_SECTIONS) {
    const entries = (parsed as Record<string, unknown>)[section];
    if (
      typeof entries !== "object" ||
      entries === null ||
      Array.isArray(entries)
    ) {
      continue;
    }
    for (const name of Object.keys(entries)) names.add(name);
  }
  return names;
}
