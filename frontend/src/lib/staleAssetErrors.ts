const staleAssetLoadPatterns = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /failed to load module script/i,
];

export const isStaleAssetLoadError = (message: string): boolean =>
  staleAssetLoadPatterns.some((pattern) => pattern.test(message));
