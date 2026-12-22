/** The parts of expo-constants that identify an installed build. */
interface BuildConstants {
  expoConfig?: { version?: string; ios?: { bundleIdentifier?: string }; android?: { package?: string } } | null;
  platform?: { ios?: { buildNumber?: string | null } } | null;
}

/**
 * The release name Sentry's native SDK would have supplied: app id, version
 * and build. Android exposes no installed build number here, and the ones in
 * app.json can be out of date because EAS assigns them remotely. Leave it out
 * there instead of naming the wrong build.
 */
export function sentryRelease(constants: BuildConstants, os: string): { release?: string; dist?: string } {
  const config = constants.expoConfig;
  const id = os === 'ios' ? config?.ios?.bundleIdentifier : os === 'android' ? config?.android?.package : undefined;
  if (!id || !config?.version) return {};
  const build = os === 'ios' ? constants.platform?.ios?.buildNumber : undefined;
  return build ? { release: `${id}@${config.version}+${build}`, dist: build } : { release: `${id}@${config.version}` };
}
