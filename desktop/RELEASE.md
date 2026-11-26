# Distributing Relay for macOS

The ordinary `npm run package:macos` build has no updater or feed. The opt-in release build uses [Sparkle](https://sparkle-project.org/documentation/) and needs a separate HTTPS feed for each Node architecture. A release contains the app, its local Node runtime, the PTY binaries and the updater. Provider credentials and checkout data stay outside the package.

## Rehearse locally

Use macOS 14 or later, Swift build tools, a standalone Node distribution with its license and a built Relay workspace. Obtain the [Sparkle 2.11.1 binary release](https://github.com/sparkle-project/Sparkle/releases/tag/2.11.1) from the project. Set `RELAY_SPARKLE_ARCHIVE` to the absolute path of `Sparkle-2.11.1.tar.xz`. The build checks SHA-256 `d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98` on the same bytes it extracts.

```sh
npm run build
npm run package:macos -- --rehearse-release
node --test test/macos-release.test.mjs test/package-macos.test.mjs
```

The rehearsal compiles the native update menu, checks framework linkage and verifies a hardened, ad hoc signed temporary app. It ignores real channel and signing settings, uses an inert feed, and deletes the temporary app. The [release tests](../test/macos-release.test.mjs) simulate Apple and feed operations. They include the native rehearsal when the archive is configured.

## Prepare a signed build

Use a controlled release Mac. Configure a valid Developer ID Application certificate and a [notarytool Keychain profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow). Use Sparkle’s `generate_keys --account relay` once to set up an Ed25519 key in Keychain, back it up securely and keep the account stable. Use `generate_keys --account relay -p` to retrieve its public key. Never put the private key, Apple password or token into Relay or these variables.

| Environment variable | Required value |
| --- | --- |
| `RELAY_SPARKLE_ARCHIVE` | Same pinned archive as the rehearsal |
| `RELAY_SIGNING_IDENTITY` | Exact identity label including the ten-character team ID |
| `RELAY_NOTARY_PROFILE` | Keychain profile label |
| `RELAY_SPARKLE_ACCOUNT` | Sparkle Keychain account label, such as `relay` |
| `RELAY_UPDATE_PUBLIC_KEY` | Base64 Ed25519 public key for that account |
| `RELAY_BUILD_NUMBER` | Positive integer higher than every prior published build on the channel |
| `RELAY_UPDATE_FEED` | HTTPS URL ending in `/arm64/appcast.xml` or `/x64/appcast.xml` matching `node -p process.arch` |

**The following command submits the app and disk image to Apple for notarization.** Run it only when authorized to release. Choose an unused directory on the build machine.

```sh
npm run build
npm run package:macos -- --release /path/to/new-release-directory
```

The build signs nested binaries first. Only Node receives a JIT entitlement. It checks the compiled app, waits for Apple to accept both submissions, staples and validates both tickets, runs Gatekeeper assessments, and verifies the signed appcast and disk image before moving them into place. If Apple rejects a submission, inspect its ID with `xcrun notarytool log` using the same profile. A failed build leaves the published feed untouched.

## Publish and test

Publish the versioned DMG first and the generated `appcast.xml` last, both unchanged in the configured HTTPS directory. Keep old DMGs available for clients with cached feeds. Each feed advertises the latest complete build. Release hosting and publication are separate from this build. Follow [Sparkle’s publishing guidance](https://sparkle-project.org/documentation/publishing/) and [signature settings](https://sparkle-project.org/documentation/customization/) before any signing-key change. Relay requires a signed feed, its bundle identifier and a verified archive before extraction. It disables automatic key rotation.

On a clean Mac, install a previous signed build from the same channel. Check that the Relay menu offers **Check for Updates…** and that both automatic options start off. Try an explicit check, then enable **Automatically Check for Updates** and **Install Updates on Quit** for a subsequent update. Finish active work before quitting. Confirm the new build number, workspace recovery, one running local server and terminal access. Verify a modified feed and a modified DMG are refused on an isolated test channel. The local `--update` command refuses to replace signed distributions.

These live checks need actual signed releases and a hosted channel. Compiling a rehearsal alone cannot prove the end-to-end update.
