#!/usr/bin/env bash
# Part of the EAS `eas-build-post-install` hook: let an app build succeed when no
# crash service is configured to receive its source maps and debug files.
#
# The @sentry/react-native Gradle and Xcode steps upload DURING a release build and
# fail it when the upload fails. eas-upload-sourcemaps.sh runs only after the build
# and cannot help. SENTRY_DISABLE_AUTO_UPLOAD=true is their own switch, and they
# accept only the literal word "true".
#
# It is set only when nothing at all is configured. With one of the three names set
# somebody meant to upload, and with an address in EXPO_PUBLIC_SENTRY_DSN the app
# does report crashes. A mistake must then still fail the build instead of
# shipping an app whose crash reports cannot be read. The word "none", as in the
# beta profiles, is no address. A choice already made in
# SENTRY_DISABLE_AUTO_UPLOAD is left as it is.
#
# `set-env` is EAS's own command for passing a variable on to the later build steps.
# It exists only there, so nothing happens outside an EAS build.

set -euo pipefail

[ "${EAS_BUILD:-}" = "true" ] || exit 0
[ -z "${SENTRY_DISABLE_AUTO_UPLOAD:-}" ] || exit 0
[ -z "${SENTRY_AUTH_TOKEN:-}${SENTRY_ORG:-}${SENTRY_PROJECT:-}" ] || exit 0
case "${EXPO_PUBLIC_SENTRY_DSN:-}" in
  *://*)
    echo "[eas-configure-sentry] This app reports crashes, but SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT are missing."
    echo "[eas-configure-sentry] The upload stays on, so a release build fails at it. Set the three as EAS secrets."
    exit 0 ;;
esac

set-env SENTRY_DISABLE_AUTO_UPLOAD true
echo "[eas-configure-sentry] No crash service is configured: source maps and debug files will NOT be uploaded."
echo "[eas-configure-sentry] Set SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT as EAS secrets to upload them."
