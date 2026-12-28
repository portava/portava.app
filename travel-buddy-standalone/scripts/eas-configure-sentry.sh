#!/usr/bin/env bash
set -euo pipefail

# The native plugin invokes sentry-cli during Gradle/Xcode, before the
# success hook can report a missing configuration. Only skip the optional
# upload on completely unconfigured EAS workers. Preserve explicit settings,
# org-scoped tokens and failures for projects that configured uploads.
if [[ "${EAS_BUILD:-}" == true && -z "${SENTRY_DISABLE_AUTO_UPLOAD:-}" &&
      -z "${SENTRY_AUTH_TOKEN:-}" && -z "${SENTRY_ORG:-}" && -z "${SENTRY_PROJECT:-}" ]]; then
  echo "[sentry] No upload configuration. Native debug files and source maps will not be uploaded."
  set-env SENTRY_DISABLE_AUTO_UPLOAD true
fi
