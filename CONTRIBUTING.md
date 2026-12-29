# Contributing to ONO

For bugs, include the ONO version, macOS version, processor, reproduction steps and expected result. Use synthetic data. Report sensitive problems [privately](SECURITY.md). For larger features, describe the use case before starting work.

1. Follow the [build instructions](README.md#build-from-source). Keep the change focused and include a regression test when possible.
2. Run `npm test`, `npm run typecheck` and `npm run build`. After building, `npm run check:api-models` exercises the worker without paid calls. `npm run check:security` runs a hidden Electron check with temporary data and mock Keychain.
3. Describe what changed, how to verify it and any checks you could not run. Use disposable profiles and synthetic credentials. Never submit keys, personal paths, private browser content or signing files.

Submit only work you have permission to share under the [project license](docs/licensing.md). Preserve third-party notices and explain new dependencies. Please follow the [code of conduct](CODE_OF_CONDUCT.md).
