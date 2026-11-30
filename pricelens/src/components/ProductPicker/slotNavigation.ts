export const SLOT_MIN_WIDTH = 280;

export function slotCapacity(input: { availableWidth: number; gap: number; minSlideWidth?: number; maxCapacity?: number }): number {
  const { availableWidth, gap, minSlideWidth = SLOT_MIN_WIDTH, maxCapacity = 3 } = input;
  if (availableWidth <= 0) return 1;
  return Math.max(1, Math.min(Math.max(1, Math.floor(maxCapacity)), Math.floor((availableWidth + gap) / (minSlideWidth + gap) + 0.01)));
}

export function normalizeSlotOffset(offset: number, count: number, capacity: number): number {
  const max = Math.max(0, count - capacity);
  return Math.min(max, Math.max(0, Math.floor(offset)));
}
