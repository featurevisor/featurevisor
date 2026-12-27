/** The release of the CLI that is running, as datafiles record it, or "unknown". */
export function getFeaturevisorVersion(): string {
  try {
    const cliPackage = require(require.resolve("@featurevisor/cli/package.json"));

    return cliPackage.version;
    // eslint-disable-next-line
  } catch (error) {
    return "unknown";
  }
}
