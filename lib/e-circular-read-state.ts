export function getFirstUnreadCircular<T extends { id: string }>(
  circulars: readonly T[],
  readCircularIds: readonly string[],
  readStateAvailable = true,
): T | null {
  if (!readStateAvailable) return null
  const readIds = new Set(readCircularIds)
  return circulars.find((circular) => !readIds.has(circular.id)) || null
}
