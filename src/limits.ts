/** How many items the app keeps, computes or lists at once. Change the numbers here only. */
export const LIMITS = {
  undoHistory: 60,
  swapResults: 35,
  swapSearchNodes: 400,
  briefNames: 3,
  substitutesShown: 6,
  swapChainsShown: 12,
  meetingSlotsShown: 10,
  teacherStatsShown: 25,
  recentChangesShown: 15,
  releasesShown: 5,
} as const;
