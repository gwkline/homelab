# fetch-pinned

Install pinned binaries from the repository with Node 24 and `bun install --frozen-lockfile`:

```sh
node tools/fetch-pinned/src/main.ts install ci-tools --bindir "$HOME/.local/bin"
```

`ci-tools` is for Linux x86-64; the container targets also support Linux arm64. Update the version and recorded SHA-256 digests together in `src/pins.ts`. Rust uses the caller's `CARGO_HOME` and `RUSTUP_HOME`; agent npm packages use npm's global prefix, and Docker plugins use the system Docker CLI plugin directory.

The seven image consumers already have Node in the installer stage: the ops image installs it with apk, and Hermes uses the same private Node runtime it ships for skills-sync. No Lane C5 installer is needed to bootstrap Node. Host bootstrap scripts are independent and remain unchanged.
